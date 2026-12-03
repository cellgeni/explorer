/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { vectorSegmentationHandler } from './vectorSegmentationCore'
import type { VectorSegmentationWorkerRequest } from './vectorSegmentationMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = vectorSegmentationHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<VectorSegmentationWorkerRequest>) => {
  handle(event.data)
}
