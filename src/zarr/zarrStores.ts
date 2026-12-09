import * as zarr from 'zarrita'
import { fetchWithRetry } from '../data/fetchRetry'
import { LiveInstances, registerMemoryReporter } from '../data/memoryTelemetry'
import type { PersistentByteRangeCache } from '../data/persistentByteRangeCache'
import { sharedLoad, sharedLoadSlot, type SharedLoad } from '../utils/sharedLoad'
import { recordMissingZarrChunk } from './zarrMissingChunks'
import { ZarrRangeCache } from './zarrRangeCache'

export type ConsolidatedZarrStore = Required<zarr.AsyncReadable> & {
  contents(): { path: string; kind: 'array' | 'group' }[]
  // Chunk keys the host reported as absent. Zarr reads them as the array fill
  // value, which hides incomplete uploads.
  missingChunkKeys(): readonly string[]
}

// A chunk the host refused (403), on a host that does not refuse missing keys
// too, or, for arrays that cannot be represented by a fill value such as
// variable-length strings, did not return.
export class ZarrChunkUnavailableError extends Error {
  readonly key: string
  readonly status: number

  constructor(key: string, status: number, detail: string) {
    super(
      `Zarr chunk ${key.replace(/^\/+/, '')} could not be read (HTTP ${status}). ${detail}`,
    )
    this.name = 'ZarrChunkUnavailableError'
    this.key = key
    this.status = status
  }
}

// `store`, reading every key with `signal` too, so cancelling a read of many
// arrays, such as a table's first read, stops them all. A read's own signal
// still applies. Once the read has finished, a signal it never aborted leaves
// the store's later reads as they were.
export function storeWithSignal(
  store: zarr.Readable,
  signal: AbortSignal,
): zarr.AsyncReadable {
  const withSignal = (options: zarr.GetOptions | undefined): zarr.GetOptions => ({
    ...options,
    signal:
      options?.signal === undefined ? signal : AbortSignal.any([options.signal, signal]),
  })

  return {
    get: async (key, options) => store.get(key, withSignal(options)),
    ...(store.getRange === undefined
      ? {}
      : {
          getRange: async (key, range, options) =>
            store.getRange?.(key, range, withSignal(options)),
        }),
  }
}

// A request's key in the store whose root path is `rootPath`.
function storeKey(requestUrl: string, rootPath: string): string {
  const pathname = new URL(requestUrl).pathname
  return pathname.startsWith(rootPath) ? pathname.slice(rootPath.length) : pathname
}

const MAX_TRACKED_MISSING_CHUNKS = 1_000

export interface ConsolidatedZarrMetadata {
  readonly knownMetadata: ReadonlyMap<string, unknown>
  readonly zarrFormat: 2 | 3
}

// Probed in order of preference: v3 `zarr.json` with `consolidated_metadata`,
// then the v2 `zmetadata` / `.zmetadata` conventions.
const CONSOLIDATED_METADATA_KEYS = [
  { key: '/zarr.json', zarrFormat: 3 },
  { key: '/zmetadata', zarrFormat: 2 },
  { key: '/.zmetadata', zarrFormat: 2 },
] as const

// A key under the store root that no store has, to ask the host what it
// answers for a missing key. It is shaped like a chunk key rather than a
// dotfile, which some servers refuse whether or not it exists.
const ABSENT_KEY = '/explorer-absent-key-check/0'

// Object stores that deny listing (for example S3 buckets without public
// ListBucket) return 403 instead of 404 for missing keys. zarrita probes
// optional metadata such as `zarr.json` and per-array `.zattrs`, and FetchStore
// only treats 404 as missing, so metadata 403s are remapped to 404. The first
// chunk 403 asks the host for a key that cannot exist: when that is refused
// too, refused chunks are read as missing (the fill value), like 404s;
// otherwise they surface as ZarrChunkUnavailableError. Chunks read as missing
// are recorded for the Data access notes (zarrMissingChunks.ts).
export function createZarrFetchStore(
  url: string,
  options: {
    readonly fetcher?: typeof fetch
    // Keeps range reads (sharded chunks and shard indexes) across loads.
    readonly rangeCache?: PersistentByteRangeCache | null
  } = {},
): zarr.FetchStore {
  const fetcher = options.fetcher
  const rootPath = new URL(url).pathname.replace(/\/+$/, '')
  const storeAddress = `${new URL(url).origin}${rootPath}`
  const rangeCache =
    options.rangeCache === undefined || options.rangeCache === null
      ? null
      : new ZarrRangeCache(options.rangeCache)
  // What the host answers for a missing key, asked once (null: no answer).
  const absentKeyStatus = sharedLoadSlot((signal) =>
    readAbsentKeyStatus(url, fetcher, signal),
  )
  const recordMissing = (request: Request, status: 403 | 404) => {
    recordMissingZarrChunk({
      store: storeAddress,
      key: storeKey(request.url, rootPath).replace(/^\/+/, ''),
      status,
    })
  }

  const send = async (request: Request): Promise<Response> => {
    // Range reads (sharded chunks and shard indexes) skip Chromium's HTTP
    // cache, as TIFF tiles do. Two Range requests for the same bytes of a
    // file at once, such as the 2D and 3D views reading one chunk, can get
    // a truncated body from it, and Range requests to one file otherwise
    // wait for each other.
    const range = request.headers.get('Range')
    const sent = range === null ? request : new Request(request, { cache: 'no-store' })
    const response = await fetchWithRetry(
      sent,
      undefined,
      fetcher === undefined ? {} : { fetcher },
    )

    // zarrita takes a 200 as the range asked for, so a host that ignores
    // Range would hand it a whole shard as its index or one inner chunk.
    if (range !== null && response.status === 200) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(
        `Zarr chunk ${storeKey(request.url, rootPath).replace(/^\/+/, '')} cannot be range-read. Expected HTTP 206 for Range: ${range}, received HTTP 200. Configure the host to honor byte-range GET requests for ${url}.`,
      )
    }

    const isMetadata = isZarrMetadataKey(new URL(request.url).pathname)

    if (response.status === 404) {
      if (!isMetadata) {
        recordMissing(request, 404)
      }

      return response
    }

    if (response.status !== 403) {
      return response
    }

    if (isMetadata) {
      return new Response(null, { status: 404, statusText: 'Not Found' })
    }

    await response.body?.cancel().catch(() => undefined)
    const absentStatus = await absentKeyStatus.wait(request.signal)

    if (absentStatus === 403) {
      recordMissing(request, 403)
      return new Response(null, { status: 404, statusText: 'Not Found' })
    }

    throw new ZarrChunkUnavailableError(
      storeKey(request.url, rootPath),
      403,
      absentStatus === 404
        ? 'The host answers 404 for files it does not have, so the object is there but not publicly readable.'
        : 'The object is missing or not publicly readable.',
    )
  }

  // A range read goes to the host, or to the range cache first.
  const readRange = (request: Request): Promise<Response> =>
    rangeCache === null ? send(request) : rangeCache.fetchRange(request, send)
  const sharedRanges = new Map<string, SharedLoad<SharedRangeReply>>()

  return new NameSafeFetchStore(url, {
    async fetch(request: Request) {
      if (request.method === 'GET' && request.headers.has('Range')) {
        return sharedRangeRead(sharedRanges, request, readRange)
      }

      if (rangeCache === null) {
        return send(request)
      }

      if (request.method === 'HEAD') {
        const response = await send(request)
        rangeCache.noteHead(request.url, response)
        return response
      }

      return rangeCache.fetchRange(request, send)
    },
  })
}

// The status the host answers for a key under the store root that does not
// exist, or null when it gives none (a network failure, such as an error
// response without CORS headers). The key is resolved as zarrita resolves
// chunk keys, with the store address's query.
async function readAbsentKeyStatus(
  url: string,
  fetcher: typeof fetch | undefined,
  signal: AbortSignal,
): Promise<number | null> {
  const address = new URL(url)
  address.pathname = `${address.pathname.replace(/\/+$/, '')}${ABSENT_KEY}`

  try {
    const response = await fetchWithRetry(
      new Request(address, { signal }),
      undefined,
      fetcher === undefined ? {} : { fetcher },
    )

    await response.body?.cancel().catch(() => undefined)
    return response.status
  } catch (error) {
    if (signal.aborted) {
      throw error
    }

    return null
  }
}

// What a range read answered, to hand to each reader that asked for it.
interface SharedRangeReply {
  readonly status: number
  readonly statusText: string
  readonly bytes: Uint8Array | null
}

// A range read that readers of one store ask for together is made once: the
// table reader and the reader that links the table's rows to a SpatialData
// element both read an array's inner chunk, and the range cache has nothing to
// give the second until the first has ended (a store with no cache gives it
// nothing at all). The read runs under a signal of its own, which aborts when
// every reader of it has, so that one reader's abort does not fail the others,
// and each reader gets bytes of its own, since zarrita's codecs change a
// chunk's bytes in place. A read is shared only while it is in flight.
async function sharedRangeRead(
  reads: Map<string, SharedLoad<SharedRangeReply>>,
  request: Request,
  read: (request: Request) => Promise<Response>,
): Promise<Response> {
  const key = `${request.url}\n${request.headers.get('Range')}`
  let load = reads.get(key)

  if (load === undefined || load.aborted) {
    const started = sharedLoad(async (signal): Promise<SharedRangeReply> => {
      const response = await read(new Request(request, { signal }))

      return {
        status: response.status,
        statusText: response.statusText,
        bytes:
          response.body === null ? null : new Uint8Array(await response.arrayBuffer()),
      }
    })
    const forget = () => {
      if (reads.get(key) === started) {
        reads.delete(key)
      }
    }

    started.promise.then(forget, forget)
    reads.set(key, started)
    load = started
  }

  const { status, statusText, bytes } = await load.wait(request.signal)

  // Response takes bytes over an ArrayBuffer, which slice() gives.
  return new Response(bytes === null ? null : bytes.slice(), { status, statusText })
}

// zarrita's FetchStore resolves a key as a URL, so in a node's name '%' would
// read as an escape, '#' start a fragment and '?' a query. Keys are names, so
// those three are escaped; the rest is left to the URL as before.
class NameSafeFetchStore extends zarr.FetchStore {
  override get(key: zarr.AbsolutePath, options?: RequestInit) {
    return super.get(urlSafeStoreKey(key), options)
  }

  override getRange(
    key: zarr.AbsolutePath,
    range: zarr.RangeQuery,
    options?: RequestInit,
  ) {
    return super.getRange(urlSafeStoreKey(key), range, options)
  }
}

// A store key or folder path with '%', '#' and '?' escaped, to append to a URL.
export function urlSafeStoreKey<Key extends string>(key: Key): Key {
  return key.replace(/[%#?]/g, (character) => encodeURIComponent(character)) as Key
}

// Reads consolidated metadata from the store root, or returns null when none
// of the known layouts is present. All layouts are requested at once so a
// store without consolidated metadata costs a single round trip.
export async function readConsolidatedZarrMetadata(
  store: zarr.AsyncReadable,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ConsolidatedZarrMetadata | null> {
  const results = await Promise.all(
    CONSOLIDATED_METADATA_KEYS.map(async (attempt) => {
      try {
        const bytes = await store.get(
          attempt.key,
          options.signal === undefined ? undefined : { signal: options.signal },
        )

        if (bytes === undefined) {
          return null
        }

        const json = jsonFromBytes(bytes)
        return attempt.zarrFormat === 3
          ? consolidatedV3Metadata(json)
          : consolidatedV2Metadata(json)
      } catch (error) {
        // HTML error pages from proxies surface as JSON parse errors and other
        // failures (for example 403s on non-metadata-named keys) mean "try
        // the next layout".
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }

        return null
      }
    }),
  )

  for (const [index, knownMetadata] of results.entries()) {
    const attempt = CONSOLIDATED_METADATA_KEYS[index]

    if (knownMetadata !== null && attempt !== undefined) {
      return { knownMetadata, zarrFormat: attempt.zarrFormat }
    }
  }

  return null
}

// Serves Zarr metadata from consolidated metadata and answers absent metadata
// keys (for example optional `.zattrs`) locally, so opening arrays needs no
// per-array metadata requests.
export function consolidatedZarrStore(
  base: zarr.AsyncReadable,
  knownMetadata: ReadonlyMap<string, unknown>,
  options: {
    readonly chunkCacheMaxBytes?: number
    // Limits the chunk cache to some keys, for example table arrays whose
    // readers re-request the same chunks.
    readonly cacheChunk?: (key: string) => boolean
  } = {},
): ConsolidatedZarrStore {
  const encoder = new TextEncoder()
  const chunkCache =
    options.chunkCacheMaxBytes === undefined
      ? undefined
      : new ByteLimitedCache(options.chunkCacheMaxBytes)

  const missingChunks = new Set<string>()

  return {
    async get(key, getOptions) {
      if (knownMetadata.has(key)) {
        return encoder.encode(JSON.stringify(knownMetadata.get(key)))
      }

      if (isZarrMetadataKey(key)) {
        return undefined
      }

      const cache = options.cacheChunk?.(key) === false ? undefined : chunkCache
      const cached = cache?.get(key)

      // The cache keeps its own copy and hands out copies: zarrita's bytes
      // codec swaps a big-endian chunk's bytes in place.
      if (cached !== undefined) {
        return cached.slice()
      }

      const bytes = await base.get(key, getOptions)

      if (bytes !== undefined) {
        cache?.set(key, bytes.slice())
        return bytes
      }

      if (missingChunks.size < MAX_TRACKED_MISSING_CHUNKS) {
        missingChunks.add(key)
      }

      if (isStringArrayMetadata(arrayMetadataForChunkKey(knownMetadata, key))) {
        throw new ZarrChunkUnavailableError(
          key,
          404,
          'String arrays have no fill value, so the store is incomplete.',
        )
      }

      return undefined
    },
    async getRange(key, range, getOptions) {
      if (base.getRange === undefined) {
        throw new Error('Zarr store does not support range requests.')
      }

      return base.getRange(key, range, getOptions)
    },
    contents() {
      const contents: { path: string; kind: 'array' | 'group' }[] = []

      for (const [key, value] of knownMetadata) {
        const parts = key.split('/')
        const fileName = parts.pop()
        const path = parts.join('/') || '/'

        if (fileName === '.zarray') {
          contents.push({ path, kind: 'array' })
        } else if (fileName === '.zgroup') {
          contents.push({ path, kind: 'group' })
        } else if (fileName === 'zarr.json') {
          const nodeType = recordOrNull(value)?.node_type
          contents.push({ path, kind: nodeType === 'array' ? 'array' : 'group' })
        }
      }

      return contents
    },
    missingChunkKeys() {
      return Array.from(missingChunks, (key) => key.replace(/^\/+/, ''))
    },
  }
}

// Finds the metadata of the array that owns a chunk key, for example
// `/table/obs/name/0` -> `/table/obs/name/.zarray`.
function arrayMetadataForChunkKey(
  knownMetadata: ReadonlyMap<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const parts = key.split('/')

  for (let end = parts.length - 1; end > 0; end -= 1) {
    const prefix = parts.slice(0, end).join('/')
    const v2 = recordOrNull(knownMetadata.get(`${prefix}/.zarray`))

    if (v2 !== null) {
      return v2
    }

    const v3 = recordOrNull(knownMetadata.get(`${prefix}/zarr.json`))

    if (v3 !== null) {
      return v3.node_type === 'array' ? v3 : null
    }
  }

  return null
}

export function isStringArrayMetadata(metadata: Record<string, unknown> | null): boolean {
  if (metadata === null) {
    return false
  }

  const dtype = metadata.dtype ?? metadata.data_type
  return (
    dtype === '|O' ||
    dtype === 'string' ||
    dtype === 'str' ||
    dtype === 'vlen-utf8' ||
    dtype === 'variable_length_utf8'
  )
}

export function isZarrMetadataKey(key: string): boolean {
  return /(?:^|\/)(?:\.zarray|\.zgroup|\.zattrs|\.zmetadata|zmetadata|zarr\.json)$/.test(
    key,
  )
}

// Every store's chunk cache, for the memory table (O20).
const liveChunkCaches = new LiveInstances<ByteLimitedCache>()
registerMemoryReporter('Zarr chunks', () => {
  let entries = 0
  let bytes = 0

  for (const cache of liveChunkCaches) {
    entries += cache.size
    bytes += cache.heldBytes
  }

  return { entries, workers: 0, bytes }
})

class ByteLimitedCache {
  private readonly entries = new Map<string, Uint8Array>()
  private readonly maxBytes: number
  private byteLength = 0

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes
    liveChunkCaches.add(this)
  }

  get size(): number {
    return this.entries.size
  }

  get heldBytes(): number {
    return this.byteLength
  }

  get(key: string): Uint8Array | undefined {
    const value = this.entries.get(key)

    if (value !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, value)
    }

    return value
  }

  set(key: string, value: Uint8Array): void {
    if (value.byteLength > this.maxBytes) {
      return
    }

    const previous = this.entries.get(key)

    if (previous !== undefined) {
      this.byteLength -= previous.byteLength
      this.entries.delete(key)
    }

    this.entries.set(key, value)
    this.byteLength += value.byteLength

    for (const [oldestKey, oldestValue] of this.entries) {
      if (this.byteLength <= this.maxBytes) {
        break
      }

      this.entries.delete(oldestKey)
      this.byteLength -= oldestValue.byteLength
    }
  }
}

function consolidatedV2Metadata(value: unknown): Map<string, unknown> | null {
  const record = recordOrNull(value)
  const metadata = recordOrNull(record?.metadata)

  if (record?.zarr_consolidated_format !== 1 || metadata === null) {
    return null
  }

  return new Map(Object.entries(metadata).map(([key, entry]) => [`/${key}`, entry]))
}

function consolidatedV3Metadata(value: unknown): Map<string, unknown> | null {
  const record = recordOrNull(value)
  const metadata = recordOrNull(recordOrNull(record?.consolidated_metadata)?.metadata)

  if (record?.zarr_format !== 3 || record.node_type !== 'group' || metadata === null) {
    return null
  }

  const known = new Map<string, unknown>([
    [
      '/zarr.json',
      { zarr_format: 3, node_type: 'group', attributes: record.attributes ?? {} },
    ],
  ])

  for (const [path, entry] of Object.entries(metadata)) {
    known.set(`/${path.replace(/^\/+/, '')}/zarr.json`, entry)
  }

  return known
}

// Chunk keys of a v2 `.zarray` or v3 `zarr.json` array, relative to the array
// path, in row-major chunk order.
export function zarrChunkKeys(
  metadata: Record<string, unknown>,
  options: { readonly limit?: number } = {},
): readonly string[] {
  const counts = chunkCounts(metadata)

  if (counts === null) {
    return []
  }

  const total = counts.reduce((product, count) => product * count, 1)
  const limit = Math.min(total, options.limit ?? total)
  const keys: string[] = []

  for (let flat = 0; flat < limit; flat += 1) {
    keys.push(zarrChunkKey(metadata, chunkCoords(counts, flat)))
  }

  return keys
}

// Keys of the chunks at these places in that order (row-major, as
// `zarrChunkKeys` lists them); places outside the array are left out.
export function zarrChunkKeysAt(
  metadata: Record<string, unknown>,
  places: readonly number[],
): readonly string[] {
  const counts = chunkCounts(metadata)

  if (counts === null) {
    return []
  }

  const total = counts.reduce((product, count) => product * count, 1)

  return places
    .filter((flat) => Number.isInteger(flat) && flat >= 0 && flat < total)
    .map((flat) => zarrChunkKey(metadata, chunkCoords(counts, flat)))
}

function chunkCoords(counts: readonly number[], flat: number): number[] {
  const coords: number[] = []
  let rest = flat

  for (let axis = counts.length - 1; axis >= 0; axis -= 1) {
    const count = counts[axis] ?? 1
    coords.unshift(rest % count)
    rest = Math.floor(rest / count)
  }

  return coords
}

// How many chunks an array has, from its shape and chunk shape.
export function zarrChunkCount(metadata: Record<string, unknown>): number {
  return chunkCounts(metadata)?.reduce((product, count) => product * count, 1) ?? 0
}

function chunkCounts(metadata: Record<string, unknown>): readonly number[] | null {
  const shape = numberList(metadata.shape)
  const chunks = chunkShape(metadata)

  return shape === null || chunks === null || shape.length !== chunks.length
    ? null
    : shape.map((size, index) => Math.ceil(size / (chunks[index] ?? size)))
}

// Key of one chunk relative to the array path, following the array's chunk
// key encoding.
export function zarrChunkKey(
  metadata: Record<string, unknown>,
  coords: readonly number[],
): string {
  const keyEncoding = recordOrNull(metadata.chunk_key_encoding)
  const isV3 = metadata.zarr_format === 3
  const v2Style = !isV3 || keyEncoding?.name === 'v2'
  const configuredSeparator = recordOrNull(keyEncoding?.configuration)?.separator
  const separator =
    typeof configuredSeparator === 'string'
      ? configuredSeparator
      : isV3
        ? v2Style
          ? '.'
          : '/'
        : metadata.dimension_separator === '/'
          ? '/'
          : '.'

  if (coords.length === 0) {
    return v2Style ? '0' : 'c'
  }

  return `${v2Style ? '' : `c${separator}`}${coords.join(separator)}`
}

export interface ZarrArrayMetadata {
  readonly metadataKey: '.zarray' | 'zarr.json'
  readonly metadata: Record<string, unknown>
}

const arrayMetadataCache = new WeakMap<object, Promise<ZarrArrayMetadata | null>>()

// Raw metadata of an opened array, for decoding its chunks elsewhere (for
// example in a worker). Null for sharded arrays, whose chunks are not
// standalone objects, and when the metadata cannot be read.
export async function zarrArrayMetadata(
  array: zarr.Array<zarr.DataType, zarr.Readable>,
): Promise<ZarrArrayMetadata | null> {
  const stored = await zarrStoredArrayMetadata(array)

  return stored === null ||
    (stored.metadataKey === 'zarr.json' && isShardedMetadata(stored.metadata))
    ? null
    : stored
}

// Raw metadata of an opened array as stored, sharded or not; null when it
// cannot be read.
export function zarrStoredArrayMetadata(
  array: zarr.Array<zarr.DataType, zarr.Readable>,
): Promise<ZarrArrayMetadata | null> {
  const cached = arrayMetadataCache.get(array)

  if (cached !== undefined) {
    return cached
  }

  const promise = (async (): Promise<ZarrArrayMetadata | null> => {
    const path = array.path === '/' ? '' : array.path

    for (const metadataKey of ['.zarray', 'zarr.json'] as const) {
      const bytes = await array.store.get(`${path}/${metadataKey}`)

      if (bytes === undefined) {
        continue
      }

      const metadata = recordOrNull(jsonFromBytes(bytes))
      return metadata === null ? null : { metadataKey, metadata }
    }

    return null
  })().catch(() => null)
  arrayMetadataCache.set(array, promise)
  return promise
}

export function isShardedMetadata(metadata: Record<string, unknown>): boolean {
  return (
    Array.isArray(metadata.codecs) &&
    metadata.codecs.some((codec) => recordOrNull(codec)?.name === 'sharding_indexed')
  )
}

function chunkShape(metadata: Record<string, unknown>): readonly number[] | null {
  const v3Grid = recordOrNull(recordOrNull(metadata.chunk_grid)?.configuration)
  return numberList(v3Grid?.chunk_shape ?? metadata.chunks)
}

function numberList(value: unknown): readonly number[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'number')
    ? (value as number[])
    : null
}

function jsonFromBytes(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes))
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
