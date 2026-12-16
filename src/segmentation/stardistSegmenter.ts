import type {
  StardistWorkerRequest,
  StardistWorkerResponse,
} from '../workers/stardistMessages'
import { defaultModelStore, type ModelStore } from './modelStore'
import {
  STARDIST_CANDIDATE_FLOOR,
  STARDIST_MODEL,
  STARDIST_TILE_PIXELS,
} from './stardistSettings'
import { automaticTiles, type StardistCandidates } from './stardistTiling'

// StarDist in the browser (plan 46, D5, D7, D9): the network runs in a
// worker of its own on ONNX Runtime's WebAssembly backend, which downloads
// the model once, checks it and keeps it; each run returns the candidates
// above the floor, for the app's segmentation worker to suppress and draw.
// The worker is made when a run starts and ended to cancel one.

export interface StardistPrediction {
  readonly candidates: StardistCandidates
  readonly width: number
  readonly height: number
  readonly tiles: number
  readonly networkMs: number
}

export interface StardistPredictOptions {
  readonly signal?: AbortSignal
  readonly onDownload?: (loaded: number, total: number) => void
  readonly onTile?: (done: number, total: number) => void
  readonly onStatus?: (status: string) => void
  // The model could not be kept in this browser: it downloads again next
  // time.
  readonly onCacheError?: (message: string) => void
}

export interface StardistSegmenter {
  // Whether the model is kept in this browser, without reading it.
  isModelKept(): Promise<boolean>
  removeModel(): Promise<void>
  // Moves `input` (one normalised value per pixel) to the worker.
  predictCandidates(
    input: Float32Array,
    width: number,
    height: number,
    options: StardistPredictOptions,
  ): Promise<StardistPrediction>
  dispose(): void
}

export type StardistSegmenterFactory = () => StardistSegmenter

export interface StardistWorkerLike {
  postMessage(message: StardistWorkerRequest, transfer: Transferable[]): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<StardistWorkerResponse>) => void,
  ): void
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void
  terminate(): void
}

export interface StardistSegmenterOptions {
  readonly createWorker?: () => StardistWorkerLike
  readonly store?: () => ModelStore | null
}

function abortError(): DOMException {
  return new DOMException('The run was cancelled.', 'AbortError')
}

export function createStardistSegmenter({
  createWorker = createDefaultStardistWorker,
  store = defaultModelStore,
}: StardistSegmenterOptions = {}): StardistSegmenter {
  let worker: StardistWorkerLike | null = null
  // The prediction under way: its responses, and how it fails when the
  // worker fails or ends.
  let current: {
    readonly handle: (response: StardistWorkerResponse) => void
    readonly fail: (error: Error) => void
  } | null = null
  let nextId = 1

  const endWorker = () => {
    worker?.terminate()
    worker = null
  }
  const failCurrent = (error: Error) => {
    const running = current
    current = null
    running?.fail(error)
  }
  const workerFor = (): StardistWorkerLike => {
    if (worker !== null) return worker

    const made = createWorker()
    made.addEventListener('message', (event) => {
      current?.handle(event.data)
    })
    made.addEventListener('error', (event) => {
      endWorker()
      failCurrent(new Error(event.message || 'The StarDist worker failed.'))
    })
    worker = made
    return made
  }

  return {
    isModelKept: async () => (await store()?.has(STARDIST_MODEL.sha256)) ?? false,
    removeModel: async () => {
      await store()?.remove(STARDIST_MODEL.sha256)
    },
    predictCandidates: (input, width, height, options) => {
      if (options.signal?.aborted === true) return Promise.reject(abortError())

      // One prediction at a time: a new one ends the last.
      if (current !== null) {
        endWorker()
        failCurrent(abortError())
      }

      const nTiles = automaticTiles(height, width, STARDIST_TILE_PIXELS)
      const id = nextId
      nextId += 1

      return new Promise<StardistPrediction>((resolve, reject) => {
        const onAbort = () => {
          // ONNX Runtime cannot stop a tile part way: the worker ends, and
          // the next run makes another, reading the kept model.
          endWorker()
          failCurrent(abortError())
        }
        const settle = () => {
          current = null
          options.signal?.removeEventListener('abort', onAbort)
        }

        current = {
          fail: (error) => {
            settle()
            reject(error)
          },
          handle: (response) => {
            if (response.id !== id) return

            switch (response.type) {
              case 'download':
                options.onDownload?.(response.loaded, response.total)
                return
              case 'status':
                options.onStatus?.(response.status)
                return
              case 'tile':
                options.onTile?.(response.done, response.total)
                return
              case 'keep-error':
                options.onCacheError?.(response.message)
                return
              case 'candidates':
                settle()
                resolve({
                  candidates: {
                    prob: response.prob,
                    dist: response.dist,
                    points: response.points,
                  },
                  width,
                  height,
                  tiles: response.tiles,
                  networkMs: response.networkMs,
                })
                return
              case 'error':
                settle()
                reject(new Error(response.message))
                return
            }
          },
        }
        options.signal?.addEventListener('abort', onAbort, { once: true })
        workerFor().postMessage(
          {
            type: 'predict',
            id,
            image: input,
            width,
            height,
            nTiles,
            floor: STARDIST_CANDIDATE_FLOOR,
          },
          [input.buffer],
        )
      })
    },
    dispose: () => {
      endWorker()
      failCurrent(abortError())
    },
  }
}

function createDefaultStardistWorker(): StardistWorkerLike {
  return new Worker(new URL('../workers/stardist.worker.ts', import.meta.url), {
    type: 'module',
  }) as StardistWorkerLike
}
