import type { AsyncBuffer } from 'hyparquet'
import {
  readSpatialDataPoints,
  readSpatialDataPointsRowGroups,
  spatialDataPointsTransferables,
  surveySpatialDataPoints,
  type SpatialDataPointsPart,
} from '../datasets/spatialDataPoints'
import type {
  SpatialDataPointsWorkerRequest,
  SpatialDataPointsWorkerResponse,
} from './spatialDataPointsMessages'
import { workerErrorFields } from './workerError'

export type SpatialDataPointsResponder = (
  response: SpatialDataPointsWorkerResponse,
  transfer: Transferable[],
) => void

// Handles one worker's messages: a `read`, `survey` or `read-row-groups`
// request, then the slices it asks the main thread for.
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

    const parts = request.parts.map((source, index): SpatialDataPointsPart =>
      source.kind === 'slices'
        ? { url: source.url, file: slices(index, source.byteLength) }
        : {
            url: source.url,
            ...(source.byteLength === undefined ? {} : { byteLength: source.byteLength }),
          },
    )
    const failed = (cause: unknown) => {
      respond({ type: 'error', ...workerErrorFields(cause) }, [])
    }

    if (request.type === 'survey') {
      surveySpatialDataPoints({
        label: request.label,
        parts,
        layout: request.layout,
      }).then((survey) => {
        respond({ type: 'survey', survey }, [])
      }, failed)
      return
    }

    if (request.type === 'read-row-groups') {
      readSpatialDataPointsRowGroups({
        label: request.label,
        parts,
        layout: request.layout,
        affine: request.affine,
        footers: request.footers.map((footer) => footer ?? undefined),
        rowGroups: request.rowGroups,
      }).then((points) => {
        respond(
          { type: 'row-groups', points },
          points.flatMap((group) => spatialDataPointsTransferables(group)),
        )
      }, failed)
      return
    }

    readSpatialDataPoints({
      label: request.label,
      parts,
      layout: request.layout,
      affine: request.affine,
      rowLimit: request.rowLimit,
    }).then((points) => {
      respond({ type: 'points', points }, spatialDataPointsTransferables(points))
    }, failed)
  }
}
