import type { FileMetaData } from 'hyparquet'
import type {
  SpatialDataPoints,
  SpatialDataPointsLayout,
  SpatialDataPointsRowGroup,
  SpatialDataPointsSurvey,
} from '../datasets/spatialDataPoints'
import type { Affine2D } from '../datasets/spatialDataTransforms'
import type { WorkerErrorFields } from './workerError'

// A SpatialData points worker reads one points element and exits: every
// Parquet part of it (`read`), sending the points back as transferred
// columns sorted into their grid; every part's footer (`survey`), for an
// element over the row limit; or some row groups of it (`read-row-groups`),
// those a view touches.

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
  | {
      readonly type: 'survey'
      readonly label: string
      readonly parts: readonly SpatialDataPointsPartSource[]
      readonly layout: SpatialDataPointsLayout
    }
  | {
      readonly type: 'read-row-groups'
      readonly label: string
      readonly parts: readonly SpatialDataPointsPartSource[]
      readonly layout: SpatialDataPointsLayout
      readonly affine: Affine2D
      // By part; null for the parts no row group asked for is in.
      readonly footers: readonly (FileMetaData | null)[]
      readonly rowGroups: readonly SpatialDataPointsRowGroup[]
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
  | { readonly type: 'survey'; readonly survey: SpatialDataPointsSurvey }
  | { readonly type: 'row-groups'; readonly points: readonly SpatialDataPoints[] }
  | ({ readonly type: 'error' } & WorkerErrorFields)
