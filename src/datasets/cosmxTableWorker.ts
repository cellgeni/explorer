import {
  readCosmxPolygons,
  readCosmxTable,
  type CosmxPolygonsReader,
  type CosmxTableReader,
} from './cosmxTableReader'
import { runWorkerOnce, type OneShotWorker } from '../workers/runWorkerOnce'
import type {
  CosmxTableWorkerRequest,
  CosmxTableWorkerResponse,
} from '../workers/cosmxTableMessages'

// Reads CosMx flat files in a worker of its own: streaming, gunzipping and
// parsing CSVs of up to a GB stay off the main thread. The worker exits once
// it has answered; an abort terminates it.

export type CosmxTableWorkerLike = OneShotWorker<
  CosmxTableWorkerRequest,
  CosmxTableWorkerResponse
>

export type CosmxTableWorkerFactory = () => CosmxTableWorkerLike

export interface CosmxReaders {
  readonly table: CosmxTableReader
  readonly polygons: CosmxPolygonsReader
}

// Reads on this thread where there is no Worker (Vitest's jsdom), with a
// custom fetcher, and when the worker fails to run.
export function cosmxWorkerReaders(
  workerFactory: CosmxTableWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultCosmxTableWorker,
): CosmxReaders {
  return {
    table: (options) =>
      workerFactory === null || options.fetcher !== undefined
        ? readCosmxTable(options)
        : runWorkerOnce(
            workerFactory(),
            {
              type: 'table',
              files: options.files,
              ...(options.micronsPerPixel === undefined
                ? {}
                : { micronsPerPixel: options.micronsPerPixel }),
            },
            {
              signal: options.signal,
              fallback: () => readCosmxTable(options),
              errorName: 'CosmxTableWorkerError',
              onMessage: (response) => {
                if (response.type === 'progress') {
                  options.onProgress?.(response.message)
                  return undefined
                }

                return response.type === 'table'
                  ? { value: response.table }
                  : response.type === 'error'
                    ? response
                    : { error: 'The CosMx worker answered with outlines.' }
              },
            },
          ),
    polygons: (options) =>
      workerFactory === null || options.fetcher !== undefined
        ? readCosmxPolygons(options)
        : runWorkerOnce(
            workerFactory(),
            {
              type: 'polygons',
              url: options.url,
              micronsPerPixel: options.micronsPerPixel,
            },
            {
              signal: options.signal,
              fallback: () => readCosmxPolygons(options),
              errorName: 'CosmxTableWorkerError',
              onMessage: (response) => {
                if (response.type === 'progress') {
                  options.onProgress?.(response.message)
                  return undefined
                }

                return response.type === 'shapes'
                  ? { value: response.shapes }
                  : response.type === 'error'
                    ? response
                    : { error: 'The CosMx worker answered with a table.' }
              },
            },
          ),
  }
}

export const cosmxReadersInWorker = cosmxWorkerReaders()

function createDefaultCosmxTableWorker(): CosmxTableWorkerLike {
  return new Worker(new URL('../workers/cosmxTable.worker.ts', import.meta.url), {
    type: 'module',
  })
}
