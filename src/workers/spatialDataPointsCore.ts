import type { AsyncBuffer } from 'hyparquet'
import {
  readSpatialDataPoints,
  spatialDataPointsTransferables,
} from '../datasets/spatialDataPoints'
import type {
  SpatialDataPointsWorkerRequest,
  SpatialDataPointsWorkerResponse,
} from './spatialDataPointsMessages'

export type SpatialDataPointsResponder = (
  response: SpatialDataPointsWorkerResponse,
  transfer: Transferable[],
) => void

// Handles one worker's messages: a `read` request, then the slices it asks
// the main thread for.
export function spatialDataPointsHandler(
  respond: SpatialDataPointsResponder,
): (request: SpatialDataPointsWorkerRequest) => void {
  const pending = new Map<
    number,
    {
      readonly resolve: (bytes: ArrayBuffer) => void
      readonly reject: (error: Error) => void
    }
  >()
  let nextSliceId = 0

  const slices = (part: number, byteLength: number): AsyncBuffer => ({
    byteLength,
    slice: (start, end = byteLength) =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        const id = nextSliceId
        nextSliceId += 1
        pending.set(id, { resolve, reject })
        respond({ type: 'slice', id, part, start, end }, [])
      }),
  })

  return (request) => {
    if (request.type === 'slice' || request.type === 'slice-error') {
      const slice = pending.get(request.id)
      pending.delete(request.id)

      if (request.type === 'slice') {
        slice?.resolve(request.bytes)
      } else {
        slice?.reject(new Error(request.error))
      }

      return
    }

    readSpatialDataPoints({
      label: request.label,
      parts: request.parts.map((source, index) =>
        source.kind === 'slices'
          ? { url: source.url, file: slices(index, source.byteLength) }
          : {
              url: source.url,
              ...(source.byteLength === undefined
                ? {}
                : { byteLength: source.byteLength }),
            },
      ),
      layout: request.layout,
      affine: request.affine,
      rowLimit: request.rowLimit,
    }).then(
      (points) => {
        respond({ type: 'points', points }, spatialDataPointsTransferables(points))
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
