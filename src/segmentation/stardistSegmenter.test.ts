import { describe, expect, it, vi } from 'vitest'
import type {
  StardistWorkerRequest,
  StardistWorkerResponse,
} from '../workers/stardistMessages'
import type { ModelStore } from './modelStore'
import { createStardistSegmenter, type StardistWorkerLike } from './stardistSegmenter'
import { STARDIST_CANDIDATE_FLOOR, STARDIST_MODEL } from './stardistSettings'

// StarDist's runner (plan 46, D5, D8, D9) with a fake worker: the request
// it sends, the progress it passes on, and Cancel ending the worker.

class FakeWorker implements StardistWorkerLike {
  readonly requests: StardistWorkerRequest[] = []
  readonly transfers: Transferable[][] = []
  terminated = false
  private readonly messageListeners: ((
    event: MessageEvent<StardistWorkerResponse>,
  ) => void)[] = []
  private readonly errorListeners: ((event: ErrorEvent) => void)[] = []

  postMessage(message: StardistWorkerRequest, transfer: Transferable[]) {
    this.requests.push(message)
    this.transfers.push(transfer)
  }

  addEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: MessageEvent<StardistWorkerResponse>) => void)
      | ((event: ErrorEvent) => void),
  ) {
    if (type === 'message') {
      this.messageListeners.push(
        listener as (event: MessageEvent<StardistWorkerResponse>) => void,
      )
    } else {
      this.errorListeners.push(listener as (event: ErrorEvent) => void)
    }
  }

  terminate() {
    this.terminated = true
  }

  answer(response: StardistWorkerResponse) {
    for (const listener of this.messageListeners) {
      listener({ data: response } as MessageEvent<StardistWorkerResponse>)
    }
  }

  fail(message: string) {
    for (const listener of this.errorListeners) {
      listener({ message } as ErrorEvent)
    }
  }
}

function setup(store: ModelStore | null = null) {
  const workers: FakeWorker[] = []
  const segmenter = createStardistSegmenter({
    createWorker: () => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
    store: () => store,
  })
  return { segmenter, workers }
}

function candidates(id: number): StardistWorkerResponse {
  return {
    type: 'candidates',
    id,
    prob: Float32Array.from([0.9]),
    dist: new Float32Array(STARDIST_MODEL.nRays).fill(3),
    points: Int32Array.from([10, 20]),
    tiles: 6,
    networkMs: 1200,
  }
}

describe('createStardistSegmenter', () => {
  it('moves the input to the worker with its tiles and the floor', async () => {
    const { segmenter, workers } = setup()
    const input = new Float32Array(1500 * 2100)
    const onDownload = vi.fn()
    const onTile = vi.fn()
    const onCacheError = vi.fn()

    const prediction = segmenter.predictCandidates(input, 2100, 1500, {
      onDownload,
      onTile,
      onCacheError,
    })
    const worker = workers[0]!
    const request = worker.requests[0]!

    expect(request).toMatchObject({
      type: 'predict',
      width: 2100,
      height: 1500,
      // One tile per 1,024 pixels each way (D8).
      nTiles: [2, 3],
      floor: STARDIST_CANDIDATE_FLOOR,
    })
    expect(worker.transfers[0]).toEqual([input.buffer])

    worker.answer({ type: 'download', id: request.id, loaded: 10, total: 20 })
    worker.answer({ type: 'keep-error', id: request.id, message: 'Quota' })
    worker.answer({ type: 'tile', id: request.id, done: 1, total: 6 })
    // Another prediction's answers are not this one's.
    worker.answer({ type: 'tile', id: request.id + 1, done: 5, total: 6 })
    worker.answer(candidates(request.id))

    await expect(prediction).resolves.toMatchObject({
      width: 2100,
      height: 1500,
      tiles: 6,
      networkMs: 1200,
    })
    expect(onDownload).toHaveBeenCalledWith(10, 20)
    expect(onCacheError).toHaveBeenCalledWith('Quota')
    expect(onTile.mock.calls).toEqual([[1, 6]])
  })

  it('ends the worker on Cancel, and starts another for the next run', async () => {
    const { segmenter, workers } = setup()
    const controller = new AbortController()

    const cancelled = segmenter.predictCandidates(new Float32Array(16), 4, 4, {
      signal: controller.signal,
    })
    controller.abort()

    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(workers[0]?.terminated).toBe(true)

    const next = segmenter.predictCandidates(new Float32Array(16), 4, 4, {})
    const worker = workers[1]!
    worker.answer(candidates(worker.requests[0]!.id))
    await expect(next).resolves.toMatchObject({ tiles: 6 })
  })

  it("says the worker's error, and what the network failed with", async () => {
    const { segmenter, workers } = setup()

    const crashed = segmenter.predictCandidates(new Float32Array(16), 4, 4, {})
    workers[0]?.fail('RangeError: out of memory')
    await expect(crashed).rejects.toThrow('RangeError: out of memory')

    const failed = segmenter.predictCandidates(new Float32Array(16), 4, 4, {})
    const worker = workers[1]!
    worker.answer({
      type: 'error',
      id: worker.requests[0]!.id,
      message: 'The downloaded StarDist model is not the pinned one',
    })
    await expect(failed).rejects.toThrow('not the pinned one')
  })

  it('tells and removes the kept model by its SHA-256', async () => {
    const store: ModelStore = {
      read: () => Promise.resolve(null),
      write: () => Promise.resolve(),
      has: vi.fn((sha256: string) => Promise.resolve(sha256 === STARDIST_MODEL.sha256)),
      remove: vi.fn(() => Promise.resolve()),
    }
    const { segmenter } = setup(store)

    await expect(segmenter.isModelKept()).resolves.toBe(true)
    await segmenter.removeModel()
    expect(store.remove).toHaveBeenCalledWith(STARDIST_MODEL.sha256)
    // Without IndexedDB nothing is kept.
    await expect(setup(null).segmenter.isModelKept()).resolves.toBe(false)
  })
})
