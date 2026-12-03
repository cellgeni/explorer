/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { handleCellsOverviewRequest } from './cellsOverviewCore'
import type { CellsOverviewWorkerRequest } from './cellsOverviewMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)

workerScope.onmessage = (event: MessageEvent<CellsOverviewWorkerRequest>) => {
  void handleCellsOverviewRequest(event.data, (response, transfer) => {
    workerScope.postMessage(response, transfer)
  })
}
