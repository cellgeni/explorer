import { isZipFolderFileUrl } from '../data/zipFolder'
import { runWorkerOnce, type OneShotWorker } from '../workers/runWorkerOnce'
import type {
  RasterDecodeWorkerRequest,
  RasterDecodeWorkerResponse,
} from '../workers/rasterDecodeMessages'
import {
  readRasterImage,
  type RasterImage,
  type ReadRasterImageOptions,
} from './rasterImage'

// Reads a PNG or JPEG in a worker of its own, so fetching a file of a few
// hundred MB, decoding it and averaging its levels stay off the main thread.
// The worker exits once it has answered; an abort terminates it.

export type RasterDecodeWorkerLike = OneShotWorker<
  RasterDecodeWorkerRequest,
  RasterDecodeWorkerResponse
>

export type RasterDecodeWorkerFactory = () => RasterDecodeWorkerLike

export type RasterImageReader = (
  url: string,
  options?: ReadRasterImageOptions,
) => Promise<RasterImage>

// Reads on this thread where there is no Worker (Vitest's jsdom), with a
// custom fetcher, for a file the page answers from a zip folder, and when
// the worker fails to run.
export function rasterDecodeWorkerReader(
  workerFactory: RasterDecodeWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultRasterDecodeWorker,
): RasterImageReader {
  return (url, options = {}) =>
    workerFactory === null ||
    options.fetcher !== undefined ||
    options.browserDecoder !== undefined ||
    isZipFolderFileUrl(url)
      ? readRasterImage(url, options)
      : runWorkerOnce(
          workerFactory(),
          {
            type: 'read',
            url,
            ...(options.maxDecodedBytes === undefined
              ? {}
              : { maxDecodedBytes: options.maxDecodedBytes }),
          },
          {
            signal: options.signal,
            fallback: () => readRasterImage(url, options),
            errorName: 'RasterImageError',
            onMessage: (response) => {
              if (response.type === 'progress') {
                options.onProgress?.(response.received, response.total)
                return undefined
              }

              return response.type === 'image' ? { value: response.image } : response
            },
          },
        )
}

export const readRasterImageInWorker = rasterDecodeWorkerReader()

function createDefaultRasterDecodeWorker(): RasterDecodeWorkerLike {
  return new Worker(new URL('../workers/rasterDecode.worker.ts', import.meta.url), {
    type: 'module',
  })
}
