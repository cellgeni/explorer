/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { visiumHdTablesHandler } from './visiumHdTablesCore'
import type { VisiumHdTablesWorkerRequest } from './visiumHdTablesMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = visiumHdTablesHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<VisiumHdTablesWorkerRequest>) => {
  void handle(event.data)
}
