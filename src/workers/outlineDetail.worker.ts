/// <reference lib="webworker" />

import { outlineDetailHandler } from './outlineDetailCore'
import type { OutlineDetailWorkerRequest } from './outlineDetailMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const handle = outlineDetailHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<OutlineDetailWorkerRequest>) => {
  handle(event.data)
}
