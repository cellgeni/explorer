/// <reference lib="webworker" />

import { cosmxTableHandler } from './cosmxTableCore'
import type { CosmxTableWorkerRequest } from './cosmxTableMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const handle = cosmxTableHandler((response, transfer) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<CosmxTableWorkerRequest>) => {
  void handle(event.data)
}
