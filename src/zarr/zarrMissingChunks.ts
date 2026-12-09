import type { FallbackNotice } from '../data/fallbackNotice'

// A Zarr chunk the host did not return, which zarrita read as its array's fill
// value: a 404, or a 403 from a host that answers 403 for keys it does not
// have (createZarrFetchStore in src/zarr/zarrStores.ts).
export interface MissingZarrChunk {
  // The store's address, without a query.
  readonly store: string
  // The chunk's key in the store, without a leading slash.
  readonly key: string
  readonly status: 403 | 404
}

export interface MissingZarrChunks {
  // The first chunks found missing, in the order they were read.
  readonly chunks: readonly MissingZarrChunk[]
  // How many of them were refused (403) rather than not found (404).
  readonly refused: number
  // More chunks were missing than are kept.
  readonly truncated: boolean
  // When the list last changed.
  readonly updatedAt: number
  // The view's notice of refused chunks was dismissed.
  readonly refusedNoticeDismissed: boolean
}

const MAX_TRACKED_CHUNKS = 1_000
// Tiles found missing one after another while panning are announced together,
// so that their listeners render once rather than per tile.
const NOTIFY_DELAY_MS = 250
// Chunks named in the notice; the rest are counted.
const LISTED_CHUNKS = 8

const EMPTY: MissingZarrChunks = {
  chunks: [],
  refused: 0,
  truncated: false,
  updatedAt: 0,
  refusedNoticeDismissed: false,
}

let snapshot = EMPTY
let recorded: MissingZarrChunk[] = []
let refused = 0
let truncated = false
let dismissed = false
const seen = new Set<string>()
const listeners = new Set<() => void>()
let notifyTimer: ReturnType<typeof setTimeout> | null = null

// Chunks read as fill values since the open dataset started loading. Like the
// decode-worker status (zarrCodecWorkerStatus.ts), the list is kept for the
// page rather than in React state, since the stores that find missing chunks
// are deep in the readers; opening another dataset clears it.
export function missingZarrChunks(): MissingZarrChunks {
  return snapshot
}

export function subscribeMissingZarrChunks(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function recordMissingZarrChunk(chunk: MissingZarrChunk): void {
  const id = `${chunk.store}\n${chunk.key}`

  if (seen.has(id)) {
    return
  }

  if (seen.size >= MAX_TRACKED_CHUNKS) {
    if (!truncated) {
      truncated = true
      scheduleNotify()
    }
    return
  }

  seen.add(id)
  recorded.push(chunk)
  refused += chunk.status === 403 ? 1 : 0
  scheduleNotify()
}

export function clearMissingZarrChunks(): void {
  if (notifyTimer !== null) {
    clearTimeout(notifyTimer)
    notifyTimer = null
  }

  if (snapshot === EMPTY && seen.size === 0) {
    return
  }

  recorded = []
  refused = 0
  truncated = false
  dismissed = false
  seen.clear()
  snapshot = EMPTY
  notify()
}

export function dismissRefusedZarrChunksNotice(): void {
  dismissed = true
  snapshot = { ...snapshot, refusedNoticeDismissed: true }
  notify()
}

// Whether the view shows its notice of refused chunks.
export function showsRefusedZarrChunksNotice(missing: MissingZarrChunks): boolean {
  return missing.refused > 0 && !missing.refusedNoticeDismissed
}

export const REFUSED_ZARR_CHUNKS_NOTICE =
  "Some Zarr chunks were refused (HTTP 403) and were read as their arrays' fill value, since this host also refuses files it does not have. Data access notes under ⓘ list them."

// The Data access notes entry for the missing chunks, or null when none are.
export function missingZarrChunksNotice(
  missing: MissingZarrChunks,
): FallbackNotice | null {
  const count = missing.chunks.length

  if (count === 0) {
    return null
  }

  const read =
    count === 1 && !missing.truncated
      ? "1 Zarr chunk the host did not return was read as its array's fill value."
      : `${count.toLocaleString()}${missing.truncated ? '+' : ''} Zarr chunks the host did not return were read as their arrays' fill value.`
  const refusedPart =
    missing.refused === 0
      ? ''
      : ` ${refusedSubject(missing.refused, count)} refused with HTTP 403, which this host also answers for files it does not have.`

  return {
    source: 'Zarr chunks',
    message: `${read}${refusedPart}`,
    action:
      'Zarr writers leave out chunks that hold only the fill value, but an interrupted upload reads the same way. Diagnose Dataset checks the store.',
    detail: listedChunks(missing),
  }
}

function refusedSubject(refused: number, count: number): string {
  if (refused < count) {
    return `${refused.toLocaleString()} were`
  }

  return count === 1 ? 'It was' : 'All were'
}

// The first chunks, by store: "https://host/store.zarr: a/c/0, a/c/1, and 3 more".
function listedChunks(missing: MissingZarrChunks): string {
  const listed = missing.chunks.slice(0, LISTED_CHUNKS)
  const byStore = new Map<string, string[]>()

  for (const chunk of listed) {
    const keys = byStore.get(chunk.store) ?? []
    keys.push(chunk.key)
    byStore.set(chunk.store, keys)
  }

  const more = missing.chunks.length - listed.length
  const rest =
    more > 0 || missing.truncated
      ? `, and ${more.toLocaleString()}${missing.truncated ? '+' : ''} more`
      : ''

  return `${Array.from(byStore, ([store, keys]) => `${store}: ${keys.join(', ')}`).join('; ')}${rest}`
}

function scheduleNotify(): void {
  if (notifyTimer !== null) {
    return
  }

  notifyTimer = setTimeout(() => {
    notifyTimer = null
    snapshot = {
      chunks: recorded.slice(),
      refused,
      truncated,
      updatedAt: Date.now(),
      refusedNoticeDismissed: dismissed,
    }
    notify()
  }, NOTIFY_DELAY_MS)
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}
