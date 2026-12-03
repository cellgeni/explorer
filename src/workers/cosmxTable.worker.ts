/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { cosmxTableHandler } from './cosmxTableCore'
import type { CosmxTableWorkerRequest } from './cosmxTableMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = cosmxTableHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<CosmxTableWorkerRequest>) => {
  void handle(event.data)
}
