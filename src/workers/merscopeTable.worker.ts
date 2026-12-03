/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { merscopeTableHandler } from './merscopeTableCore'
import type { MerscopeTableWorkerRequest } from './merscopeTableMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = merscopeTableHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<MerscopeTableWorkerRequest>) => {
  void handle(event.data)
}
