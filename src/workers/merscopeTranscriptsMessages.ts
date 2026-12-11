import type { SpatialDataPoints } from '../datasets/spatialDataPoints'
import type { WorkerErrorFields } from './workerError'

// A MERSCOPE transcripts worker reads one region's detected_transcripts.csv
// and exits: it streams the file, keeps the named columns, sorts the points
// into their grid, and sends them back with their arrays transferred.

export interface MerscopeTranscriptsWorkerRequest {
  readonly type: 'read'
  readonly url: string
  readonly byteLength?: number
  readonly rowLimit?: number
}

export type MerscopeTranscriptsWorkerResponse =
  | { readonly type: 'progress'; readonly message: string }
  | { readonly type: 'points'; readonly points: SpatialDataPoints }
  | ({ readonly type: 'error' } & WorkerErrorFields)
