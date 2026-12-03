/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { csvTablesHandler } from './csvTablesCore'
import type { CsvTablesWorkerRequest } from './csvTablesMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
const handle = csvTablesHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<CsvTablesWorkerRequest>) => {
  handle(event.data)
}
