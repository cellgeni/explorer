import { cosmxTableTransferables } from '../datasets/cosmxFormat'
import { readCosmxPolygons, readCosmxTable } from '../datasets/cosmxTableReader'
import { spatialDataShapesTransferables } from '../datasets/spatialDataShapes'
import type {
  CosmxTableWorkerRequest,
  CosmxTableWorkerResponse,
} from './cosmxTableMessages'
import { workerErrorFields } from './workerError'

export type CosmxTableResponder = (
  response: CosmxTableWorkerResponse,
  transfer: Transferable[],
) => void

// Handles a worker's request: progress messages, then the table or outlines,
// or an error.
export function cosmxTableHandler(
  respond: CosmxTableResponder,
): (request: CosmxTableWorkerRequest) => Promise<void> {
  const onProgress = (message: string) => {
    respond({ type: 'progress', message }, [])
  }

  return (request) => {
    const read: Promise<void> =
      request.type === 'table'
        ? readCosmxTable({
            files: request.files,
            ...(request.micronsPerPixel === undefined
              ? {}
              : { micronsPerPixel: request.micronsPerPixel }),
            onProgress,
          }).then((table) => {
            respond({ type: 'table', table }, cosmxTableTransferables(table))
          })
        : readCosmxPolygons({
            url: request.url,
            micronsPerPixel: request.micronsPerPixel,
            onProgress,
          }).then((shapes) => {
            respond({ type: 'shapes', shapes }, spatialDataShapesTransferables(shapes))
          })

    return read.catch((cause: unknown) => {
      respond(
        {
          type: 'error',
          ...workerErrorFields(cause),
        },
        [],
      )
    })
  }
}
