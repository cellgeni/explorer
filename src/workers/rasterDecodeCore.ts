import { readRasterImage } from '../raster/rasterImage'
import type {
  RasterDecodeWorkerRequest,
  RasterDecodeWorkerResponse,
} from './rasterDecodeMessages'

export type RasterDecodeResponder = (
  response: RasterDecodeWorkerResponse,
  transfer: Transferable[],
) => void

// Progress is sent at most this often, in bytes received.
const PROGRESS_STEP_BYTES = 4 * 1024 * 1024

// Handles a worker's `read` request: progress messages, then the image with
// its levels' samples transferred, or an error.
export function rasterDecodeHandler(
  respond: RasterDecodeResponder,
): (request: RasterDecodeWorkerRequest) => Promise<void> {
  return (request) => {
    let reported = 0

    return readRasterImage(request.url, {
      ...(request.maxDecodedBytes === undefined
        ? {}
        : { maxDecodedBytes: request.maxDecodedBytes }),
      onProgress: (received, total) => {
        if (received === total || received - reported >= PROGRESS_STEP_BYTES) {
          reported = received
          respond(
            { type: 'progress', received, ...(total === undefined ? {} : { total }) },
            [],
          )
        }
      },
    }).then(
      (image) => {
        respond(
          { type: 'image', image },
          image.levels.map((level) => level.data.buffer),
        )
      },
      (cause: unknown) => {
        respond(
          {
            type: 'error',
            error: cause instanceof Error ? cause.message : String(cause),
            ...(cause instanceof Error && cause.name.length > 0
              ? { errorName: cause.name }
              : {}),
          },
          [],
        )
      },
    )
  }
}
