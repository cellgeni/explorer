import type { CosmxTable } from '../datasets/cosmxFormat'
import type { CosmxTableFiles } from '../datasets/cosmxTableReader'
import type { SpatialDataShapes } from '../datasets/spatialDataShapes'
import type { WorkerErrorFields } from './workerError'

// A CosMx worker makes one read and exits: a run's count matrix and cell
// metadata, streamed, parsed into columns and joined; or its polygons file as
// cell outlines. Arrays are transferred back.

export type CosmxTableWorkerRequest =
  | {
      readonly type: 'table'
      readonly files: CosmxTableFiles
      readonly micronsPerPixel?: number
    }
  | {
      readonly type: 'polygons'
      readonly url: string
      readonly micronsPerPixel: number
    }

export type CosmxTableWorkerResponse =
  | { readonly type: 'progress'; readonly message: string }
  | { readonly type: 'table'; readonly table: CosmxTable }
  | { readonly type: 'shapes'; readonly shapes: SpatialDataShapes }
  | ({ readonly type: 'error' } & WorkerErrorFields)
