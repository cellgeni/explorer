/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { spatialDataShapesHandler } from './spatialDataShapesCore'
import type { SpatialDataShapesWorkerRequest } from './spatialDataShapesMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = spatialDataShapesHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<SpatialDataShapesWorkerRequest>) => {
  handle(event.data)
}
