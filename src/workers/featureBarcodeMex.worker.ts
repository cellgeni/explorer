/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { featureBarcodeMexHandler } from './featureBarcodeMexCore'
import type { FeatureBarcodeMexWorkerRequest } from './featureBarcodeMexMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = featureBarcodeMexHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<FeatureBarcodeMexWorkerRequest>) => {
  void handle(event.data)
}
