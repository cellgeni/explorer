/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { zipEntryHandler } from './zipEntryCore'
import type { ZipEntryWorkerRequest } from './zipEntryMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = zipEntryHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<ZipEntryWorkerRequest>) => {
  void handle(event.data)
}
