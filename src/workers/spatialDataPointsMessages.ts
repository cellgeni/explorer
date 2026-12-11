import type {
  SpatialDataPoints,
  SpatialDataPointsLayout,
} from '../datasets/spatialDataPoints'
import type { Affine2D } from '../datasets/spatialDataTransforms'
import type { WorkerErrorFields } from './workerError'

// A SpatialData points worker reads one points element, every Parquet part of
// it, and exits: it decodes the parts with hyparquet and sends the points back
// as transferred columns, sorted into their grid.

export type SpatialDataPointsPartSource =
  // Fetched by the worker; `byteLength` saves it a HEAD request.
  | { readonly kind: 'url'; readonly url: string; readonly byteLength?: number }
  // Read by the main thread and sent slice by slice: a part inside a zipped
  // store, or one fetched with a custom fetcher.
  | { readonly kind: 'slices'; readonly url: string; readonly byteLength: number }

export type SpatialDataPointsWorkerRequest =
  | {
      readonly type: 'read'
      readonly label: string
      readonly parts: readonly SpatialDataPointsPartSource[]
      readonly layout: SpatialDataPointsLayout
      readonly affine: Affine2D
      readonly rowLimit: number
    }
  | { readonly type: 'slice'; readonly id: number; readonly bytes: ArrayBuffer }
  | { readonly type: 'slice-error'; readonly id: number; readonly error: string }

export type SpatialDataPointsWorkerResponse =
  // Asks the main thread for bytes [start, end) of part `part`, a `slices`
  // source.
  | {
      readonly type: 'slice'
      readonly id: number
      readonly part: number
      readonly start: number
      readonly end: number
    }
  | { readonly type: 'points'; readonly points: SpatialDataPoints }
  | ({ readonly type: 'error' } & WorkerErrorFields)
