import {
  addFetchNetworkListener,
  FETCH_IDLE_TIMEOUT_MS,
  FETCH_STALL_NOTICE_MS,
  hasAskedOrigin,
  originBytesReceivedAt,
  type FetchNetworkEvent,
  type FetchRetry,
} from './fetchRetry'

// What the loading list says the reads are waiting on: a host that has sent
// nothing for 10 s to a read waiting on it, or else a retry of the past 10 s.
//
// The page hears its workers' reads, and the app's other tabs', on one
// channel (fetchRetry.ts). Only hosts the page has asked itself are named,
// which leaves out most of the other tabs' hosts; another tab's read from the
// same host can still be named, but the host has then sent nothing to any of
// them.
export type FetchNotice =
  | { readonly kind: 'waiting'; readonly host: string; readonly seconds: number }
  | {
      readonly kind: 'retrying'
      readonly host: string
      readonly attempt: number
      readonly attempts: number
      readonly reason: string
    }

// How long a retry stays in the list.
export const FETCH_RETRY_NOTICE_MS = 10_000
// A stall whose host has been quiet this long is from a realm that has gone,
// such as a worker that was closed: its read would have timed out and said so.
const STALL_EXPIRY_MS = FETCH_IDLE_TIMEOUT_MS + 10_000
const TICK_MS = 1_000

interface Stall {
  readonly origin: string
  readonly since: number
}

const stalls = new Map<string, Stall>()
const listeners = new Set<() => void>()
let lastRetry: { readonly retry: FetchRetry; readonly at: number } | null = null
let notice: FetchNotice | null = null
let stopListening: (() => void) | null = null
let ticker: ReturnType<typeof setInterval> | null = null

// For useSyncExternalStore. Events are heard while something subscribes, and
// forgotten when nothing does.
export function subscribeFetchNotice(listener: () => void): () => void {
  listeners.add(listener)
  stopListening ??= addFetchNetworkListener(onNetworkEvent)

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopListening?.()
      stopListening = null
      stalls.clear()
      lastRetry = null
      notice = null
      updateTicker()
    }
  }
}

export function fetchNotice(): FetchNotice | null {
  return notice
}

function onNetworkEvent(event: FetchNetworkEvent): void {
  if (event.kind === 'stalled') {
    if (hasAskedOrigin(event.origin)) {
      stalls.set(event.read, { origin: event.origin, since: event.since })
    }
  } else if (event.kind === 'resumed') {
    stalls.delete(event.read)
  } else {
    const origin = originOf(event.retry.url)

    if (origin !== undefined && hasAskedOrigin(origin)) {
      lastRetry = { retry: event.retry, at: event.at }
    }
  }

  update()
}

function update(): void {
  const now = Date.now()
  let waiting: { readonly origin: string; readonly quietMs: number } | null = null

  for (const [read, stall] of stalls) {
    const quietMs = now - Math.max(stall.since, originBytesReceivedAt(stall.origin) ?? 0)

    if (quietMs > STALL_EXPIRY_MS) {
      stalls.delete(read)
    } else if (
      quietMs >= FETCH_STALL_NOTICE_MS &&
      (waiting === null || quietMs > waiting.quietMs)
    ) {
      waiting = { origin: stall.origin, quietMs }
    }
  }

  if (lastRetry !== null && now - lastRetry.at >= FETCH_RETRY_NOTICE_MS) {
    lastRetry = null
  }

  const next: FetchNotice | null =
    waiting !== null
      ? {
          kind: 'waiting',
          host: hostOf(waiting.origin),
          seconds: Math.floor(waiting.quietMs / 1_000),
        }
      : lastRetry !== null
        ? {
            kind: 'retrying',
            host: hostOf(lastRetry.retry.url),
            attempt: lastRetry.retry.attempt,
            attempts: lastRetry.retry.attempts,
            reason: lastRetry.retry.reason,
          }
        : null

  updateTicker()
  if (!sameNotice(notice, next)) {
    notice = next
    for (const listener of listeners) {
      listener()
    }
  }
}

// Ticks while a stall or retry is held: the seconds count up, a stall shows
// once its host has been quiet long enough, and a retry goes.
function updateTicker(): void {
  const needed = listeners.size > 0 && (stalls.size > 0 || lastRetry !== null)

  if (needed && ticker === null) {
    ticker = setInterval(update, TICK_MS)
  } else if (!needed && ticker !== null) {
    clearInterval(ticker)
    ticker = null
  }
}

function sameNotice(a: FetchNotice | null, b: FetchNotice | null): boolean {
  if (a === null || b === null) {
    return a === b
  }

  if (a.kind === 'waiting' && b.kind === 'waiting') {
    return a.host === b.host && a.seconds === b.seconds
  }

  if (a.kind === 'retrying' && b.kind === 'retrying') {
    return (
      a.host === b.host &&
      a.attempt === b.attempt &&
      a.attempts === b.attempts &&
      a.reason === b.reason
    )
  }

  return false
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
