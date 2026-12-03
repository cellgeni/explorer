import { asyncBufferFromUrl } from 'hyparquet'
import type { AsyncBuffer } from 'hyparquet'
import { retryingFetch } from '../data/fetchRetry'
import { rangeReadsWithoutHttpCache } from '../data/rangeFetch'
import {
  readSpatialDataPoints,
  type ReadSpatialDataPointsOptions,
  type SpatialDataPoints,
  type SpatialDataPointsReader,
} from './spatialDataPoints'
import { runWorkerOnce, type OneShotWorker } from '../workers/runWorkerOnce'
import type {
  SpatialDataPointsPartSource,
  SpatialDataPointsWorkerRequest,
  SpatialDataPointsWorkerResponse,
} from '../workers/spatialDataPointsMessages'

// Reads a SpatialData points element in a worker of its own, so decoding its
// Parquet parts and sorting the points stay off the main thread. The worker
// fetches plain URLs itself; parts inside a zipped store, or behind a custom
// fetcher, are read here and handed over slice by slice. The worker exits
// once it has answered; an abort terminates it.

export type SpatialDataPointsWorkerLike = OneShotWorker<
  SpatialDataPointsWorkerRequest,
  SpatialDataPointsWorkerResponse
>

export type SpatialDataPointsWorkerFactory = () => SpatialDataPointsWorkerLike

// Reads on this thread where there is no Worker (Vitest's jsdom), when
// compressors are given, and when the worker fails to run.
export function spatialDataPointsWorkerReader(
  workerFactory: SpatialDataPointsWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultSpatialDataPointsWorker,
): SpatialDataPointsReader {
  return async (options) => {
    if (workerFactory === null || options.compressors !== undefined) {
      return readSpatialDataPoints(options)
    }

    const files = await Promise.all(
      options.parts.map(
        async (part): Promise<AsyncBuffer | undefined> =>
          part.file ??
          (options.fetcher === undefined
            ? undefined
            : asyncBufferFromUrl({
                url: part.url,
                ...(part.byteLength === undefined ? {} : { byteLength: part.byteLength }),
                fetch: rangeReadsWithoutHttpCache(
                  retryingFetch({ fetcher: options.fetcher }),
                ),
                ...(options.signal === undefined
                  ? {}
                  : { requestInit: { signal: options.signal } }),
              })),
      ),
    )
    const parts = options.parts.map((part, index): SpatialDataPointsPartSource => {
      const file = files[index]

      return file === undefined
        ? {
            kind: 'url',
            url: part.url,
            ...(part.byteLength === undefined ? {} : { byteLength: part.byteLength }),
          }
        : { kind: 'slices', url: part.url, byteLength: file.byteLength }
    })

    return readInWorker(workerFactory(), parts, files, options)
  }
}

export const readSpatialDataPointsInWorker = spatialDataPointsWorkerReader()

function readInWorker(
  worker: SpatialDataPointsWorkerLike,
  parts: readonly SpatialDataPointsPartSource[],
  files: readonly (AsyncBuffer | undefined)[],
  options: ReadSpatialDataPointsOptions,
): Promise<SpatialDataPoints> {
  return runWorkerOnce(
    worker,
    {
      type: 'read',
      label: options.label,
      parts,
      layout: options.layout,
      affine: options.affine,
      rowLimit: options.rowLimit,
    },
    {
      signal: options.signal,
      fallback: () =>
        readSpatialDataPoints({
          ...options,
          parts: options.parts.map((part, index) => {
            const file = files[index]
            return file === undefined ? part : { ...part, file }
          }),
        }),
      errorName: 'SpatialDataPointsWorkerError',
      onMessage: (response, send) => {
        if (response.type === 'slice') {
          const file = files[response.part]

          if (file !== undefined) {
            sendSlice(file, response.id, response.start, response.end, send)
          }

          return undefined
        }

        return response.type === 'points' ? { value: response.points } : response
      },
    },
  )
}

// Zipped entries and fetched ranges come back in buffers of their own, so each
// slice is transferred rather than copied.
function sendSlice(
  file: AsyncBuffer,
  id: number,
  start: number,
  end: number,
  send: (message: SpatialDataPointsWorkerRequest, transfer?: Transferable[]) => void,
): void {
  Promise.resolve()
    .then(() => file.slice(start, end))
    .then(
      (bytes) => send({ type: 'slice', id, bytes }, [bytes]),
      (cause: unknown) =>
        send({
          type: 'slice-error',
          id,
          error: cause instanceof Error ? cause.message : String(cause),
        }),
    )
}

function createDefaultSpatialDataPointsWorker(): SpatialDataPointsWorkerLike {
  return new Worker(new URL('../workers/spatialDataPoints.worker.ts', import.meta.url), {
    type: 'module',
  })
}
