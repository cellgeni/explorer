import {
  createIndexedDbByteRangeCache,
  type PersistentByteRangeCache,
} from './persistentByteRangeCache'

// Transcript scans of a selection (Atera's Read All Genes, plan 36) kept in
// IndexedDB between visits: a scan reads gigabytes over minutes and keeps
// only the selection's rows, so the same selection opened again after a
// reload shows them at once, and a scan stopped part-way goes on where it
// stopped. Each is kept whole, as what the scan packs (packedArrays.ts),
// under the file's address and version and the selection. The store is apart
// from the byte-range cache, so a scan does not push out what the 2D view
// keeps there, and has its own budget: a scan keeps at most 1,000,000 rows
// of 34 bytes.

export const TRANSCRIPT_SCAN_CACHE_NAME = 'cellgeni-transcript-scans'
export const TRANSCRIPT_SCAN_CACHE_MAX_BYTES = 256 * 1024 ** 2
const MAX_SCAN_BYTES = 64 * 1024 ** 2

export interface TranscriptScanKey {
  // The reader's name for what it keeps, such as `atera-scan`.
  readonly namespace: string
  readonly url: string
  // See byteRangeFileVersion.
  readonly version: string
  // The selection, as JSON.
  readonly selection: string
}

export interface TranscriptScanCache {
  read(key: TranscriptScanKey): Promise<ArrayBuffer | null>
  write(key: TranscriptScanKey, bytes: Uint8Array): Promise<void>
}

// Kept in the byte-range cache's kind of store, the selection in the
// namespace. Addresses with credentials and private buckets' are not kept,
// as there (persistsRangesOf).
export function createTranscriptScanCache(
  options: {
    readonly indexedDB?: IDBFactory
    readonly databaseName?: string
    readonly maxBytes?: number
  } = {},
): TranscriptScanCache | null {
  const store = createIndexedDbByteRangeCache({
    ...(options.indexedDB === undefined ? {} : { indexedDB: options.indexedDB }),
    databaseName: options.databaseName ?? TRANSCRIPT_SCAN_CACHE_NAME,
    maxBytes: options.maxBytes ?? TRANSCRIPT_SCAN_CACHE_MAX_BYTES,
    maxEntryBytes: MAX_SCAN_BYTES,
  })

  return store === null ? null : scansIn(store)
}

function scansIn(store: PersistentByteRangeCache): TranscriptScanCache {
  const rangeKey = (key: TranscriptScanKey) => ({
    namespace: `${key.namespace} ${key.selection}`,
    url: key.url,
    version: key.version,
    start: 0,
    end: 0,
  })

  return {
    read: (key) => store.read(rangeKey(key)),
    write: (key, bytes) => store.write(rangeKey(key), bytes),
  }
}

let defaultCache: TranscriptScanCache | null | undefined

// Opened on first use, so that opening a dataset opens no database.
export function defaultTranscriptScanCache(): TranscriptScanCache | null {
  defaultCache ??= createTranscriptScanCache()
  return defaultCache
}

// Deletes every kept scan, for Clear Saved Data. This page's connection
// closes for it (onversionchange); a tab of an older build blocks the
// deletion until it closes, which is not waited for.
export async function clearTranscriptScanCache(
  indexedDb: IDBFactory | undefined = globalThis.indexedDB,
  databaseName = TRANSCRIPT_SCAN_CACHE_NAME,
): Promise<void> {
  defaultCache = undefined
  if (indexedDb === undefined) return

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
