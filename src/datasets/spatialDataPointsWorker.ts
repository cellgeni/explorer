import { asyncBufferFromUrl } from 'hyparquet'
import type { AsyncBuffer } from 'hyparquet'
import { retryingFetch } from '../data/fetchRetry'
import { rangeReadsWithoutHttpCache } from '../data/rangeFetch'
import {
  readSpatialDataPoints,
  readSpatialDataPointsRowGroups,
  surveySpatialDataPoints,
  type SpatialDataPointsPart,
  type SpatialDataPointsReader,
  type SpatialDataPointsRowGroupReader,
  type SpatialDataPointsSurveyor,
} from './spatialDataPoints'
import { runWorkerOnce, type OneShotWorker } from '../workers/runWorkerOnce'
import type {
  SpatialDataPointsPartSource,
  SpatialDataPointsWorkerRequest,
  SpatialDataPointsWorkerResponse,
} from '../workers/spatialDataPointsMessages'

// Reads a SpatialData points element in a worker of its own, so decoding its
// Parquet parts and sorting the points stay off the main thread: the whole
// element, every part's footer, or some of its row groups. The worker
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
  workerFactory: SpatialDataPointsWorkerFactory | null = defaultWorkerFactory(),
): SpatialDataPointsReader {
  return async (options) => {
    if (workerFactory === null || options.compressors !== undefined) {
      return readSpatialDataPoints(options)
    }

    const { parts, files } = await partSources(options)

    return runInWorker(
      workerFactory(),
      {
        type: 'read',
        label: options.label,
        parts,
        layout: options.layout,
        affine: options.affine,
        rowLimit: options.rowLimit,
      },
      files,
      options.signal,
      () => readSpatialDataPoints({ ...options, parts: withFiles(options.parts, files) }),
      (response) => (response.type === 'points' ? response.points : undefined),
    )
  }
}

// Every part's footer, for an element over the row limit.
export function spatialDataPointsWorkerSurveyor(
  workerFactory: SpatialDataPointsWorkerFactory | null = defaultWorkerFactory(),
): SpatialDataPointsSurveyor {
  return async (options) => {
    if (workerFactory === null || options.compressors !== undefined) {
      return surveySpatialDataPoints(options)
    }

    const { parts, files } = await partSources(options)

    return runInWorker(
      workerFactory(),
      { type: 'survey', label: options.label, parts, layout: options.layout },
      files,
      options.signal,
      () =>
        surveySpatialDataPoints({ ...options, parts: withFiles(options.parts, files) }),
      (response) => (response.type === 'survey' ? response.survey : undefined),
    )
  }
}

// The row groups a view touches.
export function spatialDataPointsWorkerRowGroupReader(
  workerFactory: SpatialDataPointsWorkerFactory | null = defaultWorkerFactory(),
): SpatialDataPointsRowGroupReader {
  return async (options) => {
    if (workerFactory === null || options.compressors !== undefined) {
      return readSpatialDataPointsRowGroups(options)
    }

    const { parts, files } = await partSources(options)
    const wanted = new Set(options.rowGroups.map((group) => group.part))

    return runInWorker(
      workerFactory(),
      {
        type: 'read-row-groups',
        label: options.label,
        parts,
        layout: options.layout,
        affine: options.affine,
        footers: options.parts.map((_, part) =>
          wanted.has(part) ? (options.footers[part] ?? null) : null,
        ),
        rowGroups: options.rowGroups,
      },
      files,
      options.signal,
      () =>
        readSpatialDataPointsRowGroups({
          ...options,
          parts: withFiles(options.parts, files),
        }),
      (response) => (response.type === 'row-groups' ? response.points : undefined),
    )
  }
}

export const readSpatialDataPointsInWorker = spatialDataPointsWorkerReader()
export const surveySpatialDataPointsInWorker = spatialDataPointsWorkerSurveyor()
export const readSpatialDataPointsRowGroupsInWorker =
  spatialDataPointsWorkerRowGroupReader()

function defaultWorkerFactory(): SpatialDataPointsWorkerFactory | null {
  return typeof Worker === 'undefined' ? null : createDefaultSpatialDataPointsWorker
}

// The worker fetches plain URLs itself; parts inside a zipped store, or
// behind a custom fetcher, are read here and handed over slice by slice.
async function partSources(options: {
  readonly parts: readonly SpatialDataPointsPart[]
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}): Promise<{
  readonly parts: readonly SpatialDataPointsPartSource[]
  readonly files: readonly (AsyncBuffer | undefined)[]
}> {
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

  return { parts, files }
}

function withFiles(
  parts: readonly SpatialDataPointsPart[],
  files: readonly (AsyncBuffer | undefined)[],
): SpatialDataPointsPart[] {
  return parts.map((part, index) => {
    const file = files[index]
    return file === undefined ? part : { ...part, file }
  })
}

function runInWorker<Result>(
  worker: SpatialDataPointsWorkerLike,
  request: SpatialDataPointsWorkerRequest,
  files: readonly (AsyncBuffer | undefined)[],
  signal: AbortSignal | undefined,
  fallback: () => Promise<Result>,
  pick: (response: SpatialDataPointsWorkerResponse) => Result | undefined,
): Promise<Result> {
  return runWorkerOnce(worker, request, {
    signal,
    fallback,
    errorName: 'SpatialDataPointsWorkerError',
    onMessage: (response, send) => {
      if (response.type === 'slice') {
        const file = files[response.part]

        if (file !== undefined) {
          sendSlice(file, response.id, response.start, response.end, send)
        }

        return undefined
      }

      if (response.type === 'error') {
        return response
      }

      const value = pick(response)
      return value === undefined ? undefined : { value }
    },
  })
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
