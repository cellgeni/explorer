import {
  createIndexedDbByteRangeCache,
  type PersistentByteRangeCache,
} from './persistentByteRangeCache'

// The planes of a z-stack averaged down for the 3D view, kept in IndexedDB
// between visits, for stacks with no reduced levels of their own (CZI): a
// volume of one is made from every plane read whole, which can take minutes.
// Each plane is kept on its own, so a read that was stopped keeps the planes
// it finished, and a read of every few planes keeps those for a later read
// of every plane. The store is apart from the byte-range cache, so a stack
// does not push out what the 2D view keeps there, and has its own budget:
// the 3D view holds at most 64 Mi voxels (128 MiB of 16-bit samples).

export const VOLUME_PLANE_CACHE_NAME = 'cellgeni-volume-planes'
export const VOLUME_PLANE_CACHE_MAX_BYTES = 512 * 1024 ** 2

export interface VolumePlaneKey {
  // The reader's name for what it keeps, such as `czi-plane`.
  readonly namespace: string
  readonly url: string
  // See byteRangeFileVersion.
  readonly version: string
  // Where the plane's data starts in the file: a CZI subblock's position.
  readonly plane: number
  // Each voxel averages a square this many pixels a side.
  readonly factor: number
}

export interface VolumePlaneCache {
  read(key: VolumePlaneKey): Promise<ArrayBuffer | null>
  write(key: VolumePlaneKey, bytes: Uint8Array): Promise<void>
}

// Kept in the byte-range cache's kind of store, with the plane's position as
// the range's start and the factor as its end. Addresses with credentials and
// private buckets' are not kept, as there (persistsRangesOf).
export function createVolumePlaneCache(
  options: {
    readonly indexedDB?: IDBFactory
    readonly databaseName?: string
    readonly maxBytes?: number
  } = {},
): VolumePlaneCache | null {
  const store = createIndexedDbByteRangeCache({
    ...(options.indexedDB === undefined ? {} : { indexedDB: options.indexedDB }),
    databaseName: options.databaseName ?? VOLUME_PLANE_CACHE_NAME,
    maxBytes: options.maxBytes ?? VOLUME_PLANE_CACHE_MAX_BYTES,
  })

  return store === null ? null : volumePlanesIn(store)
}

function volumePlanesIn(store: PersistentByteRangeCache): VolumePlaneCache {
  const rangeKey = (key: VolumePlaneKey) => ({
    namespace: key.namespace,
    url: key.url,
    version: key.version,
    start: key.plane,
    end: key.factor,
  })

  return {
    read: (key) => store.read(rangeKey(key)),
    write: (key, bytes) => store.write(rangeKey(key), bytes),
  }
}

let defaultCache: VolumePlaneCache | null | undefined

// Opened on first use, so that opening a file opens no database.
export function defaultVolumePlaneCache(): VolumePlaneCache | null {
  defaultCache ??= createVolumePlaneCache()
  return defaultCache
}

// Deletes every kept plane, for Clear Saved Data. This page's connection
// closes for it (onversionchange); a tab of an older build blocks the
// deletion until it closes, which is not waited for.
export async function clearVolumePlaneCache(
  indexedDb: IDBFactory | undefined = globalThis.indexedDB,
  databaseName = VOLUME_PLANE_CACHE_NAME,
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
