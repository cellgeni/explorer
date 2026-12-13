/// <reference lib="webworker" />

import { shuffleHelperHandler } from './neighbourhoodShuffleCore'
import type {
  ShuffleHelperRequest,
  ShuffleWorkerStart,
} from './neighbourhoodShuffleMessages'

// A shuffle worker of a neighbourhood worker's pool (plan 33-D11): the page
// starts it and gives it a port, whose other end the neighbourhood worker
// holds.
const workerScope = self as DedicatedWorkerGlobalScope

workerScope.onmessage = (event: MessageEvent<ShuffleWorkerStart>) => {
  if (event.data.type !== 'port') return
  const { port } = event.data
  const handle = shuffleHelperHandler((response, transfer) => {
    port.postMessage(response, transfer ?? [])
  })
  port.onmessage = (message: MessageEvent<ShuffleHelperRequest>) => {
    handle(message.data)
  }
}
