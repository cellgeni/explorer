/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { merscopeTranscriptsHandler } from './merscopeTranscriptsCore'
import type { MerscopeTranscriptsWorkerRequest } from './merscopeTranscriptsMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = merscopeTranscriptsHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<MerscopeTranscriptsWorkerRequest>) => {
  void handle(event.data)
}
