// Models Segment Region downloads, kept in the browser by their SHA-256
// (plan 46, D9; decision 4.13): fetched once from their pinned address,
// checked, then read from IndexedDB. Cellpose-SAM keeps its own in
// cellpose-js's cache (plan 45, D10); this store holds StarDist's.

export const MODEL_STORE_NAME = 'soe-segmentation-models'
const MODEL_STORE_VERSION = 1
const MODELS = 'models'

export interface PinnedModel {
  readonly name: string
  readonly url: string
  readonly bytes: number
  readonly sha256: string
}

export interface ModelStore {
  // The kept bytes, or null when they are not kept or cannot be read.
  read(sha256: string): Promise<ArrayBuffer | null>
  write(sha256: string, bytes: ArrayBuffer): Promise<void>
  has(sha256: string): Promise<boolean>
  remove(sha256: string): Promise<void>
}

interface ModelRecord {
  readonly sha256: string
  readonly bytes: ArrayBuffer
}

export function createModelStore(
  indexedDb: IDBFactory,
  databaseName = MODEL_STORE_NAME,
): ModelStore {
  let database: Promise<IDBDatabase> | null = null
  // Opened once; a failed open is tried again by the next call.
  const open = (): Promise<IDBDatabase> => {
    if (database === null) {
      const opening = openDatabase(indexedDb, databaseName)
      database = opening
      opening.catch(() => {
        if (database === opening) database = null
      })
    }
    return database
  }
  const store = async (mode: IDBTransactionMode) =>
    (await open()).transaction(MODELS, mode).objectStore(MODELS)

  return {
    async read(sha256) {
      try {
        const record = await request<ModelRecord | undefined>(
          (await store('readonly')).get(sha256),
        )
        return record?.bytes ?? null
      } catch {
        return null
      }
    },
    async write(sha256, bytes) {
      await request(
        (await store('readwrite')).put({ sha256, bytes } satisfies ModelRecord),
      )
    },
    async has(sha256) {
      const key = await request<IDBValidKey | undefined>(
        (await store('readonly')).getKey(sha256),
      )
      return key !== undefined
    },
    async remove(sha256) {
      await request((await store('readwrite')).delete(sha256))
    },
  }
}

let defaultStore: ModelStore | null | undefined

export function defaultModelStore(): ModelStore | null {
  if (defaultStore === undefined) {
    const indexedDb = globalThis.indexedDB as IDBFactory | undefined
    defaultStore = indexedDb === undefined ? null : createModelStore(indexedDb)
  }

  return defaultStore
}

// Deletes every kept model, for Clear Saved Data. A tab of an older build
// blocks the deletion until it closes, which is not waited for.
export async function clearModelStore(
  indexedDb: IDBFactory | undefined = globalThis.indexedDB,
  databaseName = MODEL_STORE_NAME,
): Promise<void> {
  defaultStore = undefined
  if (indexedDb === undefined) return

  await new Promise<void>((resolve, reject) => {
    const deleting = indexedDb.deleteDatabase(databaseName)
    deleting.onsuccess = () => {
      resolve()
    }
    deleting.onblocked = () => {
      resolve()
    }
    deleting.onerror = () => {
      reject(deleting.error ?? new Error(`Unable to delete ${databaseName}.`))
    }
  })
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  // Web Crypto is offered only to secure contexts (https, or localhost).
  if ((globalThis.crypto as Crypto | undefined)?.subtle === undefined) {
    throw new Error(
      'The model cannot be checked: this browser offers no Web Crypto here. Open the viewer over https.',
    )
  }

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface FetchModelOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  readonly onProgress?: (loaded: number, total: number) => void
}

// The model's bytes from its address, checked against its size and SHA-256.
export async function fetchModel(
  model: PinnedModel,
  { fetcher = fetch, signal, onProgress }: FetchModelOptions = {},
): Promise<ArrayBuffer> {
  const response = await fetcher(model.url, signal === undefined ? {} : { signal })

  if (!response.ok) {
    throw new Error(
      `${model.name} could not be downloaded: ${new URL(model.url).host} answered ${response.status.toString()}${response.statusText === '' ? '' : ` ${response.statusText}`}.`,
    )
  }

  const bytes = new Uint8Array(model.bytes)
  let loaded = 0
  const reader = response.body?.getReader()

  if (reader === undefined) {
    const whole = new Uint8Array(await response.arrayBuffer())
    if (whole.length !== model.bytes) throw sizeError(model, whole.length)
    bytes.set(whole)
    loaded = whole.length
  } else {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) break
      if (loaded + value.length > model.bytes) {
        await reader.cancel()
        throw sizeError(model, loaded + value.length)
      }

      bytes.set(value, loaded)
      loaded += value.length
      onProgress?.(loaded, model.bytes)
    }
  }

  if (loaded !== model.bytes) throw sizeError(model, loaded)

  const sha256 = await sha256Hex(bytes.buffer)

  if (sha256 !== model.sha256) {
    throw new Error(
      `The downloaded ${model.name} model is not the pinned one: its SHA-256 is ${sha256}, not ${model.sha256}.`,
    )
  }

  return bytes.buffer
}

function sizeError(model: PinnedModel, received: number): Error {
  return new Error(
    `The downloaded ${model.name} model has ${received.toLocaleString()} bytes, not the pinned ${model.bytes.toLocaleString()}.`,
  )
}

export interface LoadModelOptions extends FetchModelOptions {
  // The model was downloaded but could not be kept: it downloads again next
  // time.
  readonly onKeepError?: (message: string) => void
}

// The kept model, or the model downloaded, checked and kept. A kept copy
// that no longer matches its SHA-256 is downloaded again.
export async function loadModel(
  model: PinnedModel,
  store: ModelStore | null,
  options: LoadModelOptions = {},
): Promise<ArrayBuffer> {
  const kept = await store?.read(model.sha256)

  if (kept !== null && kept !== undefined) {
    if ((await sha256Hex(kept)) === model.sha256) return kept
    await store?.remove(model.sha256).catch(() => undefined)
  }

  const bytes = await fetchModel(model, options)

  if (store === null) {
    options.onKeepError?.('this browser offers no IndexedDB here.')
  } else {
    try {
      await store.write(model.sha256, bytes)
    } catch (cause) {
      options.onKeepError?.(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return bytes
}

function openDatabase(indexedDb: IDBFactory, databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDb.open(databaseName, MODEL_STORE_VERSION)
    let blocked = false

    opening.onupgradeneeded = () => {
      const db = opening.result
      for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name)
      db.createObjectStore(MODELS, { keyPath: 'sha256' })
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
