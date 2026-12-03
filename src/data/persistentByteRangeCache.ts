import { isPrivateS3Address } from './s3Access'
import { datasetFetch } from './datasetFetch'
import { throwIfAborted } from '../utils/abort'
import { fetchWithRetry } from './fetchRetry'
import { readRangeReply } from './hostResponses'
import { hasUrlCredentials } from '../utils/urlCredentials'
export const DEFAULT_BYTE_RANGE_CACHE_NAME = 'cellgeni-byte-range-cache'
// Version 4 (S2) keeps no ranges of addresses that carry credentials and
// deletes those version 3 kept; other ranges stay.
export const DEFAULT_BYTE_RANGE_CACHE_VERSION = 4
export const DEFAULT_BYTE_RANGE_CACHE_MAX_BYTES = 256 * 1024 * 1024
export const DEFAULT_BYTE_RANGE_CACHE_MAX_ENTRIES = 20_000
export const DEFAULT_BYTE_RANGE_CACHE_MAX_ENTRY_BYTES = 8 * 1024 * 1024
export const DEFAULT_PARQUET_FOOTER_CACHE_BYTES = 512 * 1024
export const PARQUET_FOOTER_CACHE_NAMESPACE = 'parquet-footer'
export const TIFF_TILE_CACHE_NAMESPACE = 'tiff-tile'
export const ZARR_ZIP_CACHE_NAMESPACE = 'zarr-zip'
export const ZARR_RANGE_CACHE_NAMESPACE = 'zarr-range'

// Each range's bytes, its size and last access, and the cache's totals live in
// separate stores, so a write can check the limits and pick the least recently
// used ranges without reading any cached bytes.
const BYTES_STORE_NAME = 'range-bytes'
const ENTRIES_STORE_NAME = 'range-entries'
const TOTALS_STORE_NAME = 'range-totals'
const BYTE_RANGE_STORE_NAMES = [BYTES_STORE_NAME, ENTRIES_STORE_NAME, TOTALS_STORE_NAME]
const LAST_ACCESSED_INDEX_NAME = 'lastAccessed'
const TOTALS_KEY = 'totals'

export interface ByteRangeCacheKey {
  readonly namespace: string
  readonly url: string
  // The version of the file the range was read from (see
  // byteRangeFileVersion), so a file overwritten at the same URL misses the
  // ranges cached from the one before.
  readonly version: string
  readonly start: number
  readonly end: number
}

export interface PersistentByteRangeCache {
  read(key: ByteRangeCacheKey): Promise<ArrayBuffer | null>
  write(key: ByteRangeCacheKey, bytes: Uint8Array | ArrayBuffer): Promise<void>
}

export interface IndexedDbByteRangeCacheOptions {
  readonly indexedDB?: IDBFactory
  readonly databaseName?: string
  readonly version?: number
  readonly maxBytes?: number
  readonly maxEntries?: number
  readonly maxEntryBytes?: number
  readonly now?: () => number
}

interface ByteRangeBytesRecord {
  readonly id: string
  readonly bytes: ArrayBuffer
}

interface ByteRangeEntryRecord {
  readonly id: string
  readonly byteLength: number
  readonly lastAccessed: number
}

interface ByteRangeTotals {
  readonly entries: number
  readonly bytes: number
}

export interface FetchByteRangeWithCacheOptions {
  readonly cache?: PersistentByteRangeCache | null
  readonly namespace: string
  readonly url: string
  // From byteRangeFileVersion. Empty when the file's version is unknown, and
  // its ranges are then cached by URL alone.
  readonly version: string
  readonly start: number
  readonly end: number
  readonly signal?: AbortSignal
  readonly fetchRange: (signal?: AbortSignal) => Promise<Uint8Array>
  // False reads the cache but does not add what it fetches. True by default.
  readonly write?: boolean
  // The file's size, when known: a range reaching past the end of the file
  // returns the bytes up to it.
  readonly fileByteLength?: number
}

export interface AsyncByteSource {
  readonly byteLength: number
  slice(start: number, end?: number): ArrayBuffer | Promise<ArrayBuffer>
}

export interface CacheFooterByteRangesOptions {
  readonly cache?: PersistentByteRangeCache | null
  readonly namespace?: string
  readonly url: string
  // The validator of a response already made for the file (see
  // fetchKeepingValidator); with the file's size it versions the ranges.
  readonly validator?: string | undefined
  readonly footerByteLength?: number
  readonly maxEntryBytes?: number
  // Footer ranges are then fetched here with cache: 'no-store' rather than
  // through `file`. Chromium's HTTP cache lets one Range request to a URL
  // through at a time and can cut short a range two reads ask for at once, as
  // the warm-up's footer read and the reader's do.
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}

let defaultCache: PersistentByteRangeCache | null | undefined

export function defaultPersistentByteRangeCache(): PersistentByteRangeCache | null {
  if (defaultCache !== undefined) {
    return defaultCache
  }

  defaultCache = createIndexedDbByteRangeCache()
  return defaultCache
}

// Deletes every cached range, for Clear Saved Data. This page's connection
// closes for it (onversionchange); readers holding the old cache then read
// from the network, and the next default cache opens a new database. A tab of
// an older build blocks the deletion until it closes, which is not waited for.
export async function clearPersistentByteRangeCache(
  indexedDb: IDBFactory | undefined = globalThis.indexedDB,
  databaseName = DEFAULT_BYTE_RANGE_CACHE_NAME,
): Promise<void> {
  defaultCache = undefined

  if (indexedDb === undefined) {
    return
  }

  await new Promise<void>((resolve, reject) => {
    const request = indexedDb.deleteDatabase(databaseName)
    request.onsuccess = () => {
      resolve()
    }
    request.onblocked = () => {
      resolve()
    }
    request.onerror = () => {
      reject(request.error ?? new Error(`Unable to delete ${databaseName}.`))
    }
  })
}

export function createIndexedDbByteRangeCache(
  options: IndexedDbByteRangeCacheOptions = {},
): PersistentByteRangeCache | null {
  const indexedDb = options.indexedDB ?? globalThis.indexedDB

  if (indexedDb === undefined) {
    return null
  }

  return new IndexedDbByteRangeCache(indexedDb, options)
}

export async function fetchByteRangeWithCache(
  options: FetchByteRangeWithCacheOptions,
): Promise<Uint8Array> {
  throwIfAborted(options.signal)

  const expectedByteLength = Math.max(
    0,
    Math.min(options.end, options.fileByteLength ?? options.end) - options.start,
  )
  const cached = await readCachedBytes(options)

  // A cached range of another length was kept short by a version before
  // 2026-11; it is read again.
  if (cached !== null && cached.byteLength === expectedByteLength) {
    throwIfAborted(options.signal)
    return new Uint8Array(cached)
  }

  const bytes = await options.fetchRange(options.signal)
  throwIfAborted(options.signal)

  // A host, proxy or browser cache can end a range's body early. Kept, the
  // short bytes would be served to every later load of the file.
  if (bytes.byteLength !== expectedByteLength) {
    throw new Error(
      `${options.url} returned ${bytes.byteLength} bytes for bytes ${options.start}-${options.end - 1} (${expectedByteLength} expected).`,
    )
  }

  writeCachedBytes(options, bytes)

  return bytes
}

export function cacheFooterByteRanges<T extends AsyncByteSource>(
  file: T,
  options: CacheFooterByteRangesOptions,
): T {
  const namespace = options.namespace ?? PARQUET_FOOTER_CACHE_NAMESPACE
  const footerByteLength = options.footerByteLength ?? DEFAULT_PARQUET_FOOTER_CACHE_BYTES
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_BYTE_RANGE_CACHE_MAX_ENTRY_BYTES
  const cache = options.cache
  const version = byteRangeFileVersion(file.byteLength, options.validator)

  if (cache === null || cache === undefined) {
    return file
  }

  return {
    ...file,
    byteLength: file.byteLength,
    async slice(start: number, end = file.byteLength): Promise<ArrayBuffer> {
      if (
        !shouldCacheFooterRange({
          byteLength: file.byteLength,
          end,
          footerByteLength,
          maxEntryBytes,
          start,
        })
      ) {
        return file.slice(start, end)
      }

      const bytes = await fetchByteRangeWithCache({
        cache,
        namespace,
        url: options.url,
        version,
        start,
        end,
        fileByteLength: file.byteLength,
        fetchRange: async () =>
          options.fetcher === undefined
            ? new Uint8Array(await file.slice(start, end))
            : fetchUncachedRange(
                options.url,
                options.fetcher,
                start,
                end,
                file.byteLength,
                options.signal,
              ),
      })

      return copyToArrayBuffer(bytes)
    },
  } as T
}

// The bytes of a range, read only if the host answers 206 with the range asked
// for (readRangeReply): a host that ignores Range sends the whole file, which
// is cancelled rather than read to the end, unless it is no larger than the
// range, from the file's start, and so is the range.
async function fetchUncachedRange(
  url: string,
  fetcher: typeof fetch,
  start: number,
  end: number,
  fileByteLength: number,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const response = await fetcher(url, {
    cache: 'no-store',
    headers: { Range: `bytes=${start}-${end - 1}` },
    ...(signal === undefined ? {} : { signal }),
  })

  return readRangeReply(response, { url, start, end, fileByteLength })
}

// Ranges of a signed address, or one with a user name or password, are not
// kept in IndexedDB (S2): the key would hold the credentials, and the bytes
// are ones that only the credentials' holder may read. Their readers keep
// their own in-memory caches. Stripping the signature from the key instead
// would serve one access's bytes to another. Nor are a private bucket's
// (s3Access.ts), read with this tab's credentials: neither kept nor answered
// from a copy read earlier without them.
export function persistsRangesOf(url: string): boolean {
  return !hasUrlCredentials(url) && !isPrivateS3Address(url)
}

export function byteRangeCacheRecordId(key: ByteRangeCacheKey): string {
  return `${key.namespace}\n${key.url}\n${key.version}\n${key.start}\n${key.end}`
}

// Identifies the version of a file that ranges are read from: its size and,
// when known, its validator (see responseValidator). Readers take both from
// responses they already make, never a request of their own. Empty when
// neither is known, so its ranges are cached by URL alone and can go stale if
// the file is overwritten in place.
export function byteRangeFileVersion(
  size: number | null | undefined,
  validator?: string,
): string {
  const sizePart =
    size !== null && size !== undefined && Number.isSafeInteger(size) && size >= 0
      ? String(size)
      : ''

  return validator === undefined ? sizePart : `${sizePart} ${validator}`
}

// A response's ETag, or its Last-Modified date when it has none. Undefined
// when it has neither or CORS hides them: Last-Modified is always readable
// cross-origin, but ETag only when the server exposes it.
export function responseValidator(headers: Headers): string | undefined {
  for (const name of ['etag', 'last-modified']) {
    const value = headers.get(name)

    if (value !== null && value !== '') {
      return value
    }
  }

  return undefined
}

// Wraps a fetch to keep the validator of its first successful response, such
// as the HEAD a Parquet reader makes for the file's size.
export function fetchKeepingValidator(fetcher: typeof fetch = datasetFetch): {
  readonly fetch: typeof fetch
  validator(): string | undefined
} {
  let validator: string | undefined
  let seen = false

  return {
    fetch: async (input, init) => {
      const response = await fetchWithRetry(input, init, { fetcher })

      if (!seen && response.ok) {
        seen = true
        validator = responseValidator(response.headers)
      }

      return response
    },
    validator: () => validator,
  }
}

class IndexedDbByteRangeCache implements PersistentByteRangeCache {
  private readonly databaseName: string
  private readonly dbPromise: Promise<IDBDatabase>
  private readonly maxBytes: number
  private readonly maxEntries: number
  private readonly maxEntryBytes: number
  private readonly now: () => number

  constructor(indexedDb: IDBFactory, options: IndexedDbByteRangeCacheOptions) {
    this.databaseName = options.databaseName ?? DEFAULT_BYTE_RANGE_CACHE_NAME
    this.maxBytes = options.maxBytes ?? DEFAULT_BYTE_RANGE_CACHE_MAX_BYTES
    this.maxEntries = options.maxEntries ?? DEFAULT_BYTE_RANGE_CACHE_MAX_ENTRIES
    this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_BYTE_RANGE_CACHE_MAX_ENTRY_BYTES
    this.now = options.now ?? Date.now
    this.dbPromise = openByteRangeDatabase(
      indexedDb,
      this.databaseName,
      options.version ?? DEFAULT_BYTE_RANGE_CACHE_VERSION,
    )
  }

  async read(key: ByteRangeCacheKey): Promise<ArrayBuffer | null> {
    if (!persistsRangesOf(key.url)) {
      return null
    }

    const db = await this.dbPromise
    const id = byteRangeCacheRecordId(key)
    const transaction = db.transaction(BYTES_STORE_NAME, 'readonly')
    const record = await requestToPromise<ByteRangeBytesRecord | undefined>(
      transaction.objectStore(BYTES_STORE_NAME).get(id),
    )
    await transactionDone(transaction)

    if (record === undefined) {
      return null
    }

    void this.touch(id).catch(noop)
    return copyToArrayBuffer(record.bytes)
  }

  // Stores the range and evicts the least recently used ones over the limits in
  // one transaction, so tabs writing at the same time keep the totals right.
  async write(key: ByteRangeCacheKey, bytes: Uint8Array | ArrayBuffer): Promise<void> {
    const byteLength = bytes.byteLength

    if (
      byteLength <= 0 ||
      byteLength > this.maxEntryBytes ||
      !persistsRangesOf(key.url)
    ) {
      return
    }

    const db = await this.dbPromise
    const id = byteRangeCacheRecordId(key)
    const transaction = db.transaction(BYTE_RANGE_STORE_NAMES, 'readwrite')
    const entries = transaction.objectStore(ENTRIES_STORE_NAME)
    const totalsStore = transaction.objectStore(TOTALS_STORE_NAME)
    const bytesRecord: ByteRangeBytesRecord = { id, bytes: copyToArrayBuffer(bytes) }
    const entry: ByteRangeEntryRecord = { id, byteLength, lastAccessed: this.now() }

    transaction.objectStore(BYTES_STORE_NAME).put(bytesRecord)
    const [totals, replaced] = await Promise.all([
      requestToPromise<ByteRangeTotals | undefined>(totalsStore.get(TOTALS_KEY)),
      requestToPromise<ByteRangeEntryRecord | undefined>(entries.get(id)),
    ])
    entries.put(entry)
    totalsStore.put(
      await this.evictOverLimits(transaction, {
        entries: (totals?.entries ?? 0) + (replaced === undefined ? 1 : 0),
        bytes: (totals?.bytes ?? 0) - (replaced?.byteLength ?? 0) + byteLength,
      }),
      TOTALS_KEY,
    )
    await transactionDone(transaction)
  }

  private async touch(id: string): Promise<void> {
    const db = await this.dbPromise
    const transaction = db.transaction(ENTRIES_STORE_NAME, 'readwrite')
    const lastAccessed = this.now()
    const request = transaction.objectStore(ENTRIES_STORE_NAME).openCursor(id)

    request.onsuccess = () => {
      const cursor = request.result

      // A range evicted since it was read stays evicted.
      if (cursor !== null) {
        cursor.update({ ...(cursor.value as ByteRangeEntryRecord), lastAccessed })
      }
    }
    await transactionDone(transaction)
  }

  // Deletes ranges oldest access first until the totals are within the limits,
  // reading only the small entry records, and returns the new totals.
  private async evictOverLimits(
    transaction: IDBTransaction,
    totals: ByteRangeTotals,
  ): Promise<ByteRangeTotals> {
    let { entries, bytes } = totals

    if (entries <= this.maxEntries && bytes <= this.maxBytes) {
      return totals
    }

    const bytesStore = transaction.objectStore(BYTES_STORE_NAME)
    const request = transaction
      .objectStore(ENTRIES_STORE_NAME)
      .index(LAST_ACCESSED_INDEX_NAME)
      .openCursor()
    let cursor = await requestToPromise(request)

    while (cursor !== null && (entries > this.maxEntries || bytes > this.maxBytes)) {
      const entry = cursor.value as ByteRangeEntryRecord

      bytesStore.delete(entry.id)
      cursor.delete()
      entries -= 1
      bytes -= entry.byteLength
      cursor.continue()
      cursor = await requestToPromise(request)
    }

    // Every range was deleted, so the totals are zero whatever they said.
    return cursor === null ? { entries: 0, bytes: 0 } : { entries, bytes }
  }
}

async function readCachedBytes(
  options: FetchByteRangeWithCacheOptions,
): Promise<ArrayBuffer | null> {
  if (options.cache === null || options.cache === undefined) {
    return null
  }

  try {
    return await options.cache.read(cacheKeyFromOptions(options))
  } catch {
    return null
  }
}

function writeCachedBytes(
  options: FetchByteRangeWithCacheOptions,
  bytes: Uint8Array,
): void {
  if (options.cache === null || options.cache === undefined || options.write === false) {
    return
  }

  void options.cache.write(cacheKeyFromOptions(options), bytes).catch(noop)
}

function cacheKeyFromOptions(options: FetchByteRangeWithCacheOptions): ByteRangeCacheKey {
  return {
    namespace: options.namespace,
    url: options.url,
    version: options.version,
    start: options.start,
    end: options.end,
  }
}

function shouldCacheFooterRange(options: {
  readonly byteLength: number
  readonly start: number
  readonly end: number
  readonly footerByteLength: number
  readonly maxEntryBytes: number
}): boolean {
  const length = options.end - options.start
  const footerStart = Math.max(0, options.byteLength - options.footerByteLength)

  return (
    Number.isFinite(length) &&
    length > 0 &&
    length <= options.maxEntryBytes &&
    options.end >= footerStart &&
    options.start < options.byteLength
  )
}

async function openByteRangeDatabase(
  indexedDb: IDBFactory,
  databaseName: string,
  version: number,
): Promise<IDBDatabase> {
  return await new Promise((resolve, reject) => {
    const request = indexedDb.open(databaseName, version)
    let blocked = false

    request.onupgradeneeded = (event) => {
      const db = request.result
      const upgrade = request.transaction

      // Version 3 had the same stores; only its ranges of addresses with
      // credentials are deleted.
      if (
        event.oldVersion === 3 &&
        upgrade !== null &&
        BYTE_RANGE_STORE_NAMES.every((name) => db.objectStoreNames.contains(name))
      ) {
        deleteRangesWithCredentials(upgrade)
        return
      }

      // Older versions' ranges are dropped, not migrated. Version 1 kept each
      // range's size and last access next to its bytes in one `byte-ranges`
      // store, so sizes could only be read with the bytes. Version 2 keyed
      // ranges without the file's version, so a range could be from a file
      // since overwritten at its URL.
      for (const name of Array.from(db.objectStoreNames)) {
        db.deleteObjectStore(name)
      }

      db.createObjectStore(BYTES_STORE_NAME, { keyPath: 'id' })
      db.createObjectStore(ENTRIES_STORE_NAME, { keyPath: 'id' }).createIndex(
        LAST_ACCESSED_INDEX_NAME,
        'lastAccessed',
      )
      db.createObjectStore(TOTALS_STORE_NAME)
    }
    // A tab still open at an older version holds up the upgrade until it
    // closes. Go without the cache rather than wait.
    request.onblocked = () => {
      blocked = true
      reject(new Error(`${databaseName} is open at an older version in another tab.`))
    }
    request.onsuccess = () => {
      const db = request.result

      if (blocked) {
        db.close()
        return
      }

      // Let a newer version open in another tab upgrade the database.
      db.onversionchange = () => {
        db.close()
      }
      resolve(db)
    }
    request.onerror = () => {
      reject(request.error ?? new Error(`Unable to open ${databaseName}.`))
    }
  })
}

// Deletes the ranges whose key holds an address with credentials, in the
// upgrade's transaction, and takes them off the totals.
function deleteRangesWithCredentials(transaction: IDBTransaction): void {
  const bytesStore = transaction.objectStore(BYTES_STORE_NAME)
  const totalsStore = transaction.objectStore(TOTALS_STORE_NAME)
  const cursorRequest = transaction.objectStore(ENTRIES_STORE_NAME).openCursor()
  let entries = 0
  let bytes = 0

  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result

    if (cursor === null) {
      if (entries === 0) return

      const totalsRequest = totalsStore.get(TOTALS_KEY)
      totalsRequest.onsuccess = () => {
        const totals = totalsRequest.result as ByteRangeTotals | undefined
        totalsStore.put(
          {
            entries: Math.max(0, (totals?.entries ?? 0) - entries),
            bytes: Math.max(0, (totals?.bytes ?? 0) - bytes),
          },
          TOTALS_KEY,
        )
      }
      return
    }

    const entry = cursor.value as ByteRangeEntryRecord
    // The record id is namespace, URL, version, start and end, one per line.
    const url = entry.id.split('\n')[1] ?? ''

    if (hasUrlCredentials(url)) {
      bytesStore.delete(entry.id)
      cursor.delete()
      entries += 1
      bytes += entry.byteLength
    }

    cursor.continue()
  }
}

async function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return await new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB request failed.'))
    }
  })
}

async function transactionDone(transaction: IDBTransaction): Promise<void> {
  return await new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve()
    }
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction aborted.'))
    }
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'))
    }
  })
}

function copyToArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  const source =
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes, 0, bytes.byteLength)
  const copy = new Uint8Array(source.byteLength)

  copy.set(source)
  return copy.buffer
}

function noop(): void {}
