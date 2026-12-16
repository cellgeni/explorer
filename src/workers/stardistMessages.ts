// The StarDist worker (plan 46, D5): downloads or reads the model, runs the
// network on a region's input tile by tile, and returns the candidates above
// a probability floor (D7). One prediction at a time; the main thread ends
// the worker to cancel one.

export interface StardistPredictRequest {
  readonly type: 'predict'
  readonly id: number
  // The normalised input, one value per pixel, moved to the worker.
  readonly image: Float32Array
  readonly width: number
  readonly height: number
  // Tiles along rows and columns (D8).
  readonly nTiles: readonly [number, number]
  // Candidates at or below this probability are not kept.
  readonly floor: number
}

export type StardistWorkerRequest = StardistPredictRequest

export type StardistWorkerResponse =
  | {
      readonly type: 'download'
      readonly id: number
      readonly loaded: number
      readonly total: number
    }
  | { readonly type: 'status'; readonly id: number; readonly status: string }
  | {
      readonly type: 'tile'
      readonly id: number
      readonly done: number
      readonly total: number
    }
  // The model was downloaded but not kept, so it downloads again next time.
  | { readonly type: 'keep-error'; readonly id: number; readonly message: string }
  | {
      readonly type: 'candidates'
      readonly id: number
      readonly prob: Float32Array
      readonly dist: Float32Array
      readonly points: Int32Array
      readonly tiles: number
      // The network's time, from the session's start to the last tile.
      readonly networkMs: number
    }
  | { readonly type: 'error'; readonly id: number; readonly message: string }
