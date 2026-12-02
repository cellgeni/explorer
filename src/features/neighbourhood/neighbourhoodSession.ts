import { workerTally } from '../../data/memoryTelemetry'
import { neighbourhoodHandler } from '../../workers/neighbourhoodCore'
import type {
  NeighbourhoodOutcome,
  NeighbourhoodProgress,
  NeighbourhoodRunRequest,
  NeighbourhoodWorkerRequest,
  NeighbourhoodWorkerResponse,
} from '../../workers/neighbourhoodMessages'
import type { CellPositions } from './neighbourSearch'

// The session's worker, for the memory table (O20).
const neighbourhoodWorkers = workerTally('Neighbourhoods')

// The Plots panel's link to its neighbourhood worker (plan 33-D9): one per
// dataset, given the cells once. Without a Worker (Vitest's jsdom), or once
// the worker fails, the same handler runs on this thread, given the cells
// again; runs waiting on the worker start again there.

export interface NeighbourhoodSession {
  setCells(ids: readonly string[], positions: CellPositions): void
  // Rejects with an AbortError when cancelled, replaced or disposed.
  run(
    request: NeighbourhoodRunRequest,
    onProgress: (progress: NeighbourhoodProgress) => void,
    signal?: AbortSignal,
  ): Promise<NeighbourhoodOutcome>
  dispose(): void
}

export interface NeighbourhoodWorkerLike {
  onmessage: ((event: MessageEvent<NeighbourhoodWorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: NeighbourhoodWorkerRequest): void
  terminate(): void
}

export type NeighbourhoodWorkerFactory = () => NeighbourhoodWorkerLike

interface PendingRun {
  readonly request: NeighbourhoodRunRequest
  readonly onProgress: (progress: NeighbourhoodProgress) => void
  readonly resolve: (outcome: NeighbourhoodOutcome) => void
  readonly reject: (error: Error) => void
}

export function createNeighbourhoodSession(
  workerFactory: NeighbourhoodWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultNeighbourhoodWorker,
): NeighbourhoodSession {
  let disposed = false
  let nextId = 0
  const pending = new Map<number, PendingRun>()
  let cells: NeighbourhoodWorkerRequest | null = null
  let worker = workerFactory === null ? null : startWorker(workerFactory)
  // On this thread: answers wait a task, as a worker's would.
  let local = worker === null ? localHandler() : null

  function startWorker(
    factory: NeighbourhoodWorkerFactory,
  ): NeighbourhoodWorkerLike | null {
    try {
      const started = factory()
      neighbourhoodWorkers.add(started)
      started.onmessage = (event) => {
        handleResponse(event.data)
      }
      started.onerror = (event) => {
        event.preventDefault()
        fallBackToThisThread()
      }
      return started
    } catch {
      return null
    }
  }

  function localHandler(): (request: NeighbourhoodWorkerRequest) => void {
    return neighbourhoodHandler((response) => {
      setTimeout(() => {
        handleResponse(response)
      }, 0)
    })
  }

  function handleResponse(response: NeighbourhoodWorkerResponse): void {
    const run = pending.get(response.id)
    if (run === undefined) return
    switch (response.type) {
      case 'progress':
        run.onProgress(response.progress)
        return
      case 'done':
        pending.delete(response.id)
        run.resolve(response.outcome)
        return
      case 'error':
        pending.delete(response.id)
        run.reject(new Error(response.error))
    }
  }

  function post(message: NeighbourhoodWorkerRequest): void {
    if (worker !== null) worker.postMessage(message)
    else local?.(message)
  }

  function fallBackToThisThread(): void {
    if (worker === null || disposed) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    neighbourhoodWorkers.delete(worker)
    worker = null
    local = localHandler()
    if (cells !== null) local(cells)
    for (const [id, run] of pending) local({ type: 'run', id, ...run.request })
  }

  return {
    setCells(ids, positions) {
      cells = { type: 'cells', ids, xs: positions.xs, ys: positions.ys }
      for (const run of pending.values()) run.reject(abortError())
      pending.clear()
      post(cells)
    },
    run(request, onProgress, signal) {
      return new Promise((resolve, reject) => {
        if (disposed || signal?.aborted === true) {
          reject(abortError())
          return
        }
        // One run at a time: a new one replaces the last.
        for (const run of pending.values()) run.reject(abortError())
        pending.clear()
        const id = nextId
        nextId += 1
        pending.set(id, { request, onProgress, resolve, reject })
        signal?.addEventListener(
          'abort',
          () => {
            const run = pending.get(id)
            if (run === undefined) return
            pending.delete(id)
            post({ type: 'cancel', id })
            run.reject(abortError())
          },
          { once: true },
        )
        post({ type: 'run', id, ...request })
      })
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (worker !== null) {
        worker.onmessage = null
        worker.onerror = null
        worker.terminate()
        neighbourhoodWorkers.delete(worker)
        worker = null
      }
      local = null
      cells = null
      for (const run of pending.values()) run.reject(abortError())
      pending.clear()
    },
  }
}

function abortError(): DOMException {
  return new DOMException('Neighbourhood run stopped', 'AbortError')
}

function createDefaultNeighbourhoodWorker(): NeighbourhoodWorkerLike {
  return new Worker(new URL('../../workers/neighbourhood.worker.ts', import.meta.url), {
    type: 'module',
  })
}
