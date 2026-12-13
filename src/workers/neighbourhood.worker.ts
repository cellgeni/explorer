/// <reference lib="webworker" />

import { neighbourhoodHandler } from './neighbourhoodCore'
import type { NeighbourhoodWorkerRequest } from './neighbourhoodMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const handle = neighbourhoodHandler(
  (response) => {
    workerScope.postMessage(response)
  },
  {
    // The pairs are shared with the shuffle workers where the page is
    // cross-origin isolated, and copied to each where not (plan 33-D11).
    sharedMemory:
      typeof SharedArrayBuffer !== 'undefined' && workerScope.crossOriginIsolated,
  },
)

workerScope.onmessage = (event: MessageEvent<NeighbourhoodWorkerRequest>) => {
  handle(event.data)
}
