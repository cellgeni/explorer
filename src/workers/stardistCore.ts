import { loadModel, type ModelStore, type PinnedModel } from '../segmentation/modelStore'
import { STARDIST_MODEL } from '../segmentation/stardistSettings'
import {
  predictCandidates,
  type StardistTileOutput,
} from '../segmentation/stardistTiling'
import type { StardistWorkerRequest, StardistWorkerResponse } from './stardistMessages'

// The StarDist worker's work, apart from ONNX Runtime and messaging so it
// can be tested with a stand-in network.

export interface StardistSession {
  // The network on one tile of height × width input pixels, one channel.
  run(tile: Float32Array, height: number, width: number): Promise<StardistTileOutput>
}

export interface StardistRuntime {
  createSession(model: ArrayBuffer): Promise<StardistSession>
}

export interface StardistHandlerOptions {
  readonly runtime: StardistRuntime
  readonly store: ModelStore | null
  // The file downloaded: StarDist's, or a test's own.
  readonly weights?: PinnedModel
  readonly fetcher?: typeof fetch
  readonly now?: () => number
}

type Post = (response: StardistWorkerResponse, transfer?: Transferable[]) => void

// Handles predictions one after another; the session is made once, with the
// first.
export function stardistHandler(
  post: Post,
  {
    runtime,
    store,
    weights = STARDIST_MODEL,
    fetcher,
    now = () => performance.now(),
  }: StardistHandlerOptions,
): (request: StardistWorkerRequest) => Promise<void> {
  let session: Promise<StardistSession> | null = null

  return async (request) => {
    const { id } = request

    try {
      if (session === null) {
        const loading = (async () => {
          const model = await loadModel(weights, store, {
            ...(fetcher === undefined ? {} : { fetcher }),
            onProgress: (loaded, total) => {
              post({ type: 'download', id, loaded, total })
            },
            onKeepError: (message) => {
              post({ type: 'keep-error', id, message })
            },
          })
          post({ type: 'status', id, status: `Starting ${STARDIST_MODEL.name}` })
          return runtime.createSession(model)
        })()
        session = loading
        // A failed download or start is tried again by the next request.
        loading.catch(() => {
          if (session === loading) session = null
        })
      }

      const network = await session
      const started = now()
      const candidates = await predictCandidates(
        request.image,
        request.height,
        request.width,
        STARDIST_MODEL,
        {
          probThreshold: request.floor,
          nTiles: request.nTiles,
          run: (tile, height, width) => network.run(tile, height, width),
          onTile: (done, total) => {
            post({ type: 'tile', id, done, total })
          },
        },
      )

      post(
        {
          type: 'candidates',
          id,
          prob: candidates.prob,
          dist: candidates.dist,
          points: candidates.points,
          tiles: candidates.tiles,
          networkMs: now() - started,
        },
        [candidates.prob.buffer, candidates.dist.buffer, candidates.points.buffer],
      )
    } catch (cause) {
      post({
        type: 'error',
        id,
        message: cause instanceof Error ? cause.message : String(cause),
      })
    }
  }
}
