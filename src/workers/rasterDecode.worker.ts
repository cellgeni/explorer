/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { rasterDecodeHandler } from './rasterDecodeCore'
import type { RasterDecodeWorkerRequest } from './rasterDecodeMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = rasterDecodeHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<RasterDecodeWorkerRequest>) => {
  void handle(event.data)
}
