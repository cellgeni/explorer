/// <reference lib="webworker" />

import { plotStatsHandler } from './plotStatsCore'
import type { PlotStatsWorkerRequest } from './plotStatsMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const handle = plotStatsHandler((response, transfer = []) => {
  workerScope.postMessage(response, transfer)
})

workerScope.onmessage = (event: MessageEvent<PlotStatsWorkerRequest>) => {
  handle(event.data)
}
