import { datasetFetch } from './datasetFetch'
import { hasUrlCredentials } from '../utils/urlCredentials'
import { isPrivateS3Address } from './s3Access'
import { byteRangeFileVersion, responseValidator } from './persistentByteRangeCache'

// Channel means measured under a segmentation's cells (plan 34-D11), kept in
// IndexedDB between visits: one entry a channel, keyed by the image's and the
// segmentation's URLs and file versions, the level and the channel, so the
// same link opens again without reading a tile. Each entry's values are kept
// apart from its size and last use, so the least recently used are found
// without reading any values, and dropped once the store is over its budget.

export const CELL_MEASUREMENT_CACHE_NAME = 'cellgeni-cell-measurements'
export const CELL_MEASUREMENT_CACHE_VERSION = 1
export const CELL_MEASUREMENT_CACHE_MAX_BYTES = 512 * 1024 ** 2

const VALUES_STORE_NAME = 'measurement-values'
const ENTRIES_STORE_NAME = 'measurement-entries'
const LAST_USED_INDEX_NAME = 'lastUsed'

export interface CellMeasurementCache {
  read(key: string): Promise<Float32Array | null>
  write(key: string, values: Float32Array): Promise<void>
}

export interface CellMeasurementKey {
  readonly imageUrl: string
  readonly imageVersion: string
  readonly segmentationUrl: string
  readonly segmentationVersion: string
  readonly cellCount: number
  readonly level: number
  readonly channelId: string
}

export function cellMeasurementKey(key: CellMeasurementKey): string {
  return [
    key.imageUrl,
    key.imageVersion,
    key.segmentationUrl,
    key.segmentationVersion,
    key.cellCount,
    key.level,
    key.channelId,
  ].join('\n')
}

// A file's version as the byte-range cache names it (its size and ETag or
// Last-Modified), from a HEAD; null when the host gives neither or refuses
// HEAD, and for an address with credentials or a private bucket's
// (s3Access.ts), whose measurements are not kept.
export async function fileVersion(
  url: string,
  options: { readonly fetcher?: typeof fetch; readonly signal?: AbortSignal } = {},
): Promise<string | null> {
  if (hasUrlCredentials(url) || isPrivateS3Address(url)) return null
  const fetcher = options.fetcher ?? datasetFetch

  try {
    const response = await fetcher(url, {
      method: 'HEAD',
      cache: 'no-store',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (!response.ok) return null
    const length = response.headers.get('content-length')
    const version = byteRangeFileVersion(
      length === null ? null : Number(length),
      responseValidator(response.headers),
    )
    return version === '' ? null : version
  } catch {
    options.signal?.throwIfAborted()
    return null
  }
}

// A picked file's version: its size and when it was last changed.
export function pickedFileVersion(file: Blob): string {
  const modified = 'lastModified' in file ? (file as File).lastModified : 0
  return `${file.size.toString()} ${modified.toString()}`
}

let defaultCache: CellMeasurementCache | null | undefined

export function defaultCellMeasurementCache(): CellMeasurementCache | null {
  if (defaultCache === undefined) {
    const indexedDb = globalThis.indexedDB as IDBFactory | undefined
    defaultCache =
      indexedDb === undefined
        ? null
        : createCellMeasurementCache({ indexedDB: indexedDb })
  }

  return defaultCache
}

// Deletes every kept measurement, for Clear Saved Data. A tab of an older
// build blocks the deletion until it closes, which is not waited for.
export async function clearCellMeasurementCache(
  indexedDb: IDBFactory | undefined = globalThis.indexedDB,
  databaseName = CELL_MEASUREMENT_CACHE_NAME,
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

export interface CellMeasurementCacheOptions {
  readonly indexedDB: IDBFactory
  readonly databaseName?: string
  readonly maxBytes?: number
  readonly now?: () => number
}

interface EntryRecord {
  readonly id: string
  readonly byteLength: number
  readonly lastUsed: number
}

interface ValuesRecord {
  readonly id: string
  readonly values: ArrayBuffer
}

export function createCellMeasurementCache(
  options: CellMeasurementCacheOptions,
): CellMeasurementCache {
  const databaseName = options.databaseName ?? CELL_MEASUREMENT_CACHE_NAME
  const maxBytes = options.maxBytes ?? CELL_MEASUREMENT_CACHE_MAX_BYTES
  const now = options.now ?? (() => Date.now())
  let database: Promise<IDBDatabase> | null = null
  // Opened once; a failed open is tried again by the next call.
  const open = (): Promise<IDBDatabase> => {
    if (database === null) {
      const opening = openDatabase(options.indexedDB, databaseName)
      database = opening
      opening.catch(() => {
        if (database === opening) database = null
      })
    }
    return database
  }

  return {
    async read(key) {
      try {
        const db = await open()
        const transaction = db.transaction(
          [VALUES_STORE_NAME, ENTRIES_STORE_NAME],
          'readwrite',
        )
        const record = await request<ValuesRecord | undefined>(
          transaction.objectStore(VALUES_STORE_NAME).get(key),
        )
        if (record === undefined) return null
        transaction.objectStore(ENTRIES_STORE_NAME).put({
          id: key,
          byteLength: record.values.byteLength,
          lastUsed: now(),
        } satisfies EntryRecord)
        await done(transaction)
        return new Float32Array(record.values)
      } catch {
        return null
      }
    },

    async write(key, values) {
      if (values.byteLength > maxBytes) return

      try {
        const db = await open()
        const transaction = db.transaction(
          [VALUES_STORE_NAME, ENTRIES_STORE_NAME],
          'readwrite',
        )
        const entries = transaction.objectStore(ENTRIES_STORE_NAME)
        const stored = await request<EntryRecord[]>(entries.getAll())
        let total =
          values.byteLength +
          stored.reduce(
            (sum, entry) => sum + (entry.id === key ? 0 : entry.byteLength),
            0,
          )

        // The least recently used go first.
        for (const entry of [...stored].sort(
          (left, right) => left.lastUsed - right.lastUsed,
        )) {
          if (total <= maxBytes) break
          if (entry.id === key) continue
          entries.delete(entry.id)
          transaction.objectStore(VALUES_STORE_NAME).delete(entry.id)
          total -= entry.byteLength
        }

        const copy = values.slice().buffer
        transaction
          .objectStore(VALUES_STORE_NAME)
          .put({ id: key, values: copy } satisfies ValuesRecord)
        entries.put({
          id: key,
          byteLength: copy.byteLength,
          lastUsed: now(),
        } satisfies EntryRecord)
        await done(transaction)
      } catch {
        // A full or blocked store keeps nothing; the measurement stands.
      }
    },
  }
}

function openDatabase(indexedDb: IDBFactory, databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDb.open(databaseName, CELL_MEASUREMENT_CACHE_VERSION)
    let blocked = false

    opening.onupgradeneeded = () => {
      const db = opening.result
      for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name)
      db.createObjectStore(VALUES_STORE_NAME, { keyPath: 'id' })
      db.createObjectStore(ENTRIES_STORE_NAME, { keyPath: 'id' }).createIndex(
        LAST_USED_INDEX_NAME,
        'lastUsed',
      )
    }
    // A tab still open at an older version holds up the upgrade until it
    // closes. Go without the store rather than wait.
    opening.onblocked = () => {
      blocked = true
      reject(new Error(`${databaseName} is open at an older version in another tab.`))
    }
    opening.onsuccess = () => {
      const db = opening.result
      if (blocked) {
        db.close()
        return
      }
      db.onversionchange = () => {
        db.close()
      }
      resolve(db)
    }
    opening.onerror = () => {
      reject(opening.error ?? new Error(`Unable to open ${databaseName}.`))
    }
  })
}

function request<T>(pending: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    pending.onsuccess = () => {
      resolve(pending.result as T)
    }
    pending.onerror = () => {
      reject(pending.error ?? new Error('IndexedDB request failed.'))
    }
  })
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve()
    }
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'))
    }
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction aborted.'))
    }
  })
}
