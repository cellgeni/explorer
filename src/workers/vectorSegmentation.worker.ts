/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { acceptZipFolders } from '../data/zipFolder'
import { vectorSegmentationHandler } from './vectorSegmentationCore'
import type { VectorSegmentationWorkerRequest } from './vectorSegmentationMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
// And the zip folders whose files it may read (zipFolder.ts).
acceptZipFolders(workerScope)
const handle = vectorSegmentationHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<VectorSegmentationWorkerRequest>) => {
  handle(event.data)
}
