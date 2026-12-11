/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { acceptZipFolders } from '../data/zipFolder'
import { handleCellsOverviewRequest } from './cellsOverviewCore'
import type { CellsOverviewWorkerRequest } from './cellsOverviewMessages'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
// And the zip folders whose files it may read (zipFolder.ts).
acceptZipFolders(workerScope)

workerScope.onmessage = (event: MessageEvent<CellsOverviewWorkerRequest>) => {
  void handleCellsOverviewRequest(event.data, (response, transfer) => {
    workerScope.postMessage(response, transfer)
  })
}
