import {
  readMerscopeTranscripts,
  type MerscopeTranscriptsReader,
} from './merscopeTranscripts'
import { runWorkerOnce, type OneShotWorker } from '../workers/runWorkerOnce'
import type {
  MerscopeTranscriptsWorkerRequest,
  MerscopeTranscriptsWorkerResponse,
} from '../workers/merscopeTranscriptsMessages'

// Reads MERSCOPE transcripts in a worker of its own: streaming, parsing and
// sorting up to 300 MB of CSV stay off the main thread. The worker exits once
// it has answered; an abort terminates it.

export type MerscopeTranscriptsWorkerLike = OneShotWorker<
  MerscopeTranscriptsWorkerRequest,
  MerscopeTranscriptsWorkerResponse
>

export type MerscopeTranscriptsWorkerFactory = () => MerscopeTranscriptsWorkerLike

// Reads on this thread where there is no Worker (Vitest's jsdom), with a
// custom fetcher, and when the worker fails to run.
export function merscopeTranscriptsWorkerReader(
  workerFactory: MerscopeTranscriptsWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultMerscopeTranscriptsWorker,
): MerscopeTranscriptsReader {
  return (options) =>
    workerFactory === null || options.fetcher !== undefined
      ? readMerscopeTranscripts(options)
      : runWorkerOnce(
          workerFactory(),
          {
            type: 'read',
            url: options.url,
            ...(options.byteLength === undefined
              ? {}
              : { byteLength: options.byteLength }),
            ...(options.rowLimit === undefined ? {} : { rowLimit: options.rowLimit }),
          },
          {
            signal: options.signal,
            fallback: () => readMerscopeTranscripts(options),
            errorName: 'MerscopeTranscriptsWorkerError',
            onMessage: (response) => {
              if (response.type === 'progress') {
                options.onProgress?.(response.message)
                return undefined
              }

              return response.type === 'points' ? { value: response.points } : response
            },
          },
        )
}

export const readMerscopeTranscriptsInWorker = merscopeTranscriptsWorkerReader()

function createDefaultMerscopeTranscriptsWorker(): MerscopeTranscriptsWorkerLike {
  return new Worker(
    new URL('../workers/merscopeTranscripts.worker.ts', import.meta.url),
    {
      type: 'module',
    },
  )
}
