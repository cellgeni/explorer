import { readMerscopeTranscripts } from '../datasets/merscopeTranscripts'
import { spatialDataPointsTransferables } from '../datasets/spatialDataPoints'
import type {
  MerscopeTranscriptsWorkerRequest,
  MerscopeTranscriptsWorkerResponse,
} from './merscopeTranscriptsMessages'
import { workerErrorFields } from './workerError'

export type MerscopeTranscriptsResponder = (
  response: MerscopeTranscriptsWorkerResponse,
  transfer: Transferable[],
) => void

// Handles a worker's `read` request: progress messages, then the points or an
// error.
export function merscopeTranscriptsHandler(
  respond: MerscopeTranscriptsResponder,
): (request: MerscopeTranscriptsWorkerRequest) => Promise<void> {
  return (request) =>
    readMerscopeTranscripts({
      url: request.url,
      ...(request.byteLength === undefined ? {} : { byteLength: request.byteLength }),
      ...(request.rowLimit === undefined ? {} : { rowLimit: request.rowLimit }),
      onProgress: (message) => {
        respond({ type: 'progress', message }, [])
      },
    }).then(
      (points) => {
        respond({ type: 'points', points }, spatialDataPointsTransferables(points))
      },
      (cause: unknown) => {
        respond({ type: 'error', ...workerErrorFields(cause) }, [])
      },
    )
}
