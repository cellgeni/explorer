/// <reference lib="webworker" />

import { neighbourhoodHandler } from './neighbourhoodCore'
import type { NeighbourhoodWorkerRequest } from './neighbourhoodMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const handle = neighbourhoodHandler((response) => {
  workerScope.postMessage(response)
})

workerScope.onmessage = (event: MessageEvent<NeighbourhoodWorkerRequest>) => {
  handle(event.data)
}
