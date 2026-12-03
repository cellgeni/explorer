/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { spatialDataPointsHandler } from './spatialDataPointsCore'
import type { SpatialDataPointsWorkerRequest } from './spatialDataPointsMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = spatialDataPointsHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<SpatialDataPointsWorkerRequest>) => {
  handle(event.data)
}
