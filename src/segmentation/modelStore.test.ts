import { createHash } from 'node:crypto'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import {
  clearModelStore,
  createModelStore,
  fetchModel,
  loadModel,
  sha256Hex,
  type ModelStore,
  type PinnedModel,
} from './modelStore'

// The model store (plan 46, D9): a model is downloaded, checked against its
// pinned size and SHA-256, kept by its SHA-256 and read back.

const BYTES = Uint8Array.from({ length: 1000 }, (_unused, index) => index % 256)
const MODEL: PinnedModel = {
  name: 'StarDist',
  url: 'https://models.test/stardist.onnx',
  bytes: BYTES.length,
  sha256: createHash('sha256').update(BYTES).digest('hex'),
}

// A response that streams `bytes` in chunks of 300.
function streamed(bytes: Uint8Array): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let start = 0; start < bytes.length; start += 300) {
          controller.enqueue(bytes.slice(start, start + 300))
        }
        controller.close()
      },
    }),
  )
}

function fetcherOf(bytes: Uint8Array = BYTES) {
  return vi.fn<typeof fetch>(() => Promise.resolve(streamed(bytes)))
}

describe('sha256Hex', () => {
  it('gives the hex SHA-256 of the bytes', async () => {
    await expect(sha256Hex(BYTES.slice().buffer)).resolves.toBe(MODEL.sha256)
  })
})

describe('fetchModel', () => {
  it('streams the model with its progress, and checks it', async () => {
    const onProgress = vi.fn()
    const bytes = await fetchModel(MODEL, { fetcher: fetcherOf(), onProgress })

    expect(new Uint8Array(bytes)).toEqual(BYTES)
    expect(onProgress.mock.calls).toEqual([
      [300, 1000],
      [600, 1000],
      [900, 1000],
      [1000, 1000],
    ])
  })

  it('refuses a model of another size or SHA-256', async () => {
    await expect(
      fetchModel(MODEL, { fetcher: fetcherOf(BYTES.slice(0, 999)) }),
    ).rejects.toThrow('has 999 bytes, not the pinned 1,000')
    await expect(
      fetchModel(MODEL, { fetcher: fetcherOf(new Uint8Array(1001)) }),
    ).rejects.toThrow('not the pinned 1,000')

    const changed = BYTES.slice()
    changed[5] = 0
    await expect(fetchModel(MODEL, { fetcher: fetcherOf(changed) })).rejects.toThrow(
      'is not the pinned one',
    )
  })

  it('names the host and its answer when the download fails', async () => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('', { status: 404, statusText: 'Not Found' })),
    )

    await expect(fetchModel(MODEL, { fetcher })).rejects.toThrow(
      'StarDist could not be downloaded: models.test answered 404 Not Found.',
    )
  })
})

describe('loadModel', () => {
  it('downloads once, then reads the kept copy', async () => {
    const store = createModelStore(new FakeIDBFactory())
    const fetcher = fetcherOf()

    expect(await store.has(MODEL.sha256)).toBe(false)
    expect(new Uint8Array(await loadModel(MODEL, store, { fetcher }))).toEqual(BYTES)
    expect(await store.has(MODEL.sha256)).toBe(true)
    expect(new Uint8Array(await loadModel(MODEL, store, { fetcher }))).toEqual(BYTES)
    expect(fetcher).toHaveBeenCalledTimes(1)

    await store.remove(MODEL.sha256)
    expect(await store.has(MODEL.sha256)).toBe(false)
  })

  it('downloads again over a kept copy that no longer matches', async () => {
    const store = createModelStore(new FakeIDBFactory())
    await store.write(MODEL.sha256, new Uint8Array(1000).buffer)
    const fetcher = fetcherOf()

    expect(new Uint8Array(await loadModel(MODEL, store, { fetcher }))).toEqual(BYTES)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(
      new Uint8Array((await store.read(MODEL.sha256)) ?? new ArrayBuffer(0)),
    ).toEqual(BYTES)
  })

  it('says when the model cannot be kept, and runs it all the same', async () => {
    const failing: ModelStore = {
      read: () => Promise.resolve(null),
      write: () => Promise.reject(new Error('QuotaExceededError')),
      has: () => Promise.resolve(false),
      remove: () => Promise.resolve(),
    }
    const onKeepError = vi.fn()

    await loadModel(MODEL, failing, { fetcher: fetcherOf(), onKeepError })
    await loadModel(MODEL, null, { fetcher: fetcherOf(), onKeepError })

    expect(onKeepError.mock.calls).toEqual([
      ['QuotaExceededError'],
      ['this browser offers no IndexedDB here.'],
    ])
  })
})

describe('clearModelStore', () => {
  it('deletes every kept model', async () => {
    const indexedDb = new FakeIDBFactory()
    const store = createModelStore(indexedDb)
    await store.write(MODEL.sha256, BYTES.slice().buffer)

    await clearModelStore(indexedDb)

    expect(await createModelStore(indexedDb).has(MODEL.sha256)).toBe(false)
  })
})
