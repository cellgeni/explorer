/// <reference lib="webworker" />

import {
  distinctColoring,
  type DistinctColoring,
} from '../features/neighbourhood/distinctColors'
import type {
  DistinctColorsWorkerRequest,
  DistinctColorsWorkerResponse,
} from './distinctColorsMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const post = (response: DistinctColorsWorkerResponse, transfer: Transferable[] = []) => {
  workerScope.postMessage(response, transfer)
}

workerScope.onmessage = (event: MessageEvent<DistinctColorsWorkerRequest>) => {
  let coloring: DistinctColoring
  try {
    coloring = distinctColoring({ xs: event.data.xs, ys: event.data.ys })
  } catch (error) {
    post({ type: 'error', error: error instanceof Error ? error.message : String(error) })
    return
  }
  post({ type: 'done', coloring }, [coloring.indices.buffer])
}
