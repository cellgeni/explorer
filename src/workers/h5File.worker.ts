/// <reference lib="webworker" />

import { acceptS3Access } from '../data/s3Access'
import { acceptZipFolders } from '../data/zipFolder'
import { createH5FileHandler } from './h5FileCore'
import type { H5FileWorkerRequest } from './h5FileMessages'
import { createFileReaderSyncRead, createRemoteRangeRead } from './h5RangeFile'

const workerScope = self as DedicatedWorkerGlobalScope
// The page's signing port for private buckets, before any request.
acceptS3Access(workerScope)
// And the zip folders whose files it may read (zipFolder.ts).
acceptZipFolders(workerScope)
const handler = createH5FileHandler(
  (response, transfer) => {
    workerScope.postMessage(response, transfer)
  },
  {
    createRangeRead: (url, label) => createRemoteRangeRead(url, label),
    createFileRead: (file) => createFileReaderSyncRead(file),
  },
)

workerScope.onmessage = (event: MessageEvent<H5FileWorkerRequest>) => {
  void handler.handle(event.data)
}
