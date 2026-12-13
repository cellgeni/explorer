import { workerTally } from '../../data/memoryTelemetry'
import { neighbourhoodHandler } from '../../workers/neighbourhoodCore'
import type {
  NeighbourhoodOutcome,
  NeighbourhoodProgress,
  NeighbourhoodRunRequest,
  NeighbourhoodWorkerRequest,
  NeighbourhoodWorkerResponse,
} from '../../workers/neighbourhoodMessages'
import type { ShuffleWorkerStart } from '../../workers/neighbourhoodShuffleMessages'
import type { CellPositions } from './neighbourSearch'

// The session's workers, for the memory table (O20).
const neighbourhoodWorkers = workerTally('Neighbourhoods')
const shuffleWorkers = workerTally('Neighbourhood shuffles')

// The Plots panel's link to its neighbourhood worker (plan 33-D9): one per
// dataset, given the cells once. Without a Worker (Vitest's jsdom), or once
// the worker fails, the same handler runs on this thread, given the cells
// again; runs waiting on the worker start again there.
//
// The first run with shuffles starts its shuffle workers (33-D11), as many
// as it allows and the device has cores to spare, and gives the
// neighbourhood worker a port to each; they end with the session.

export interface NeighbourhoodSession {
  setCells(ids: readonly string[], positions: CellPositions): void
  // Rejects with an AbortError when cancelled, replaced or disposed.
  // `onPreview` takes the exact values while the shuffles run (33-D12).
  run(
    request: NeighbourhoodRunRequest,
    onProgress: (progress: NeighbourhoodProgress) => void,
    signal?: AbortSignal,
    onPreview?: (outcome: NeighbourhoodOutcome) => void,
  ): Promise<NeighbourhoodOutcome>
  dispose(): void
}

export interface NeighbourhoodWorkerLike {
  onmessage: ((event: MessageEvent<NeighbourhoodWorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: NeighbourhoodWorkerRequest, transfer?: Transferable[]): void
  terminate(): void
}

export type NeighbourhoodWorkerFactory = () => NeighbourhoodWorkerLike

export interface ShuffleWorkerLike {
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: ShuffleWorkerStart, transfer: Transferable[]): void
  terminate(): void
}

export interface ShuffleWorkerOptions {
  readonly factory: () => ShuffleWorkerLike
  // Cores the device reports; the page keeps one.
  readonly cores: number
}

interface PendingRun {
  readonly request: NeighbourhoodRunRequest
  readonly onProgress: (progress: NeighbourhoodProgress) => void
  readonly onPreview: ((outcome: NeighbourhoodOutcome) => void) | undefined
  readonly resolve: (outcome: NeighbourhoodOutcome) => void
  readonly reject: (error: Error) => void
}

export function createNeighbourhoodSession(
  workerFactory: NeighbourhoodWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultNeighbourhoodWorker,
  shuffleOptions: ShuffleWorkerOptions | null = typeof Worker === 'undefined' ||
  typeof MessageChannel === 'undefined'
    ? null
    : {
        factory: createDefaultShuffleWorker,
        cores: typeof navigator === 'undefined' ? 1 : navigator.hardwareConcurrency,
      },
): NeighbourhoodSession {
  let disposed = false
  let nextId = 0
  const pending = new Map<number, PendingRun>()
  let cells: NeighbourhoodWorkerRequest | null = null
  // The shuffle workers, once a run has wanted them.
  let shufflers: ShuffleWorkerLike[] | null = null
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
      case 'preview':
        run.onPreview?.(response.outcome)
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

  // Starts the shuffle workers a run allows, once, while the neighbourhood
  // worker runs in its own thread.
  function startShufflers(request: NeighbourhoodRunRequest): void {
    if (shufflers !== null || worker === null || shuffleOptions === null) return
    if (request.permutations <= 0) return
    const count = Math.min(
      Math.floor(request.shuffleWorkers),
      Math.max(1, Math.floor(shuffleOptions.cores) - 1),
    )
    shufflers = []
    if (count < 2) return
    const ports: MessagePort[] = []
    try {
      for (let index = 0; index < count; index += 1) {
        const started = shuffleOptions.factory()
        const channel = new MessageChannel()
        started.postMessage({ type: 'port', port: channel.port1 }, [channel.port1])
        started.onerror = (event) => {
          event.preventDefault()
          started.onerror = null
          started.terminate()
          shuffleWorkers.delete(started)
          post({ type: 'helper-failed', helper: index })
        }
        shuffleWorkers.add(started)
        shufflers.push(started)
        ports.push(channel.port2)
      }
    } catch {
      // Workers that could not start leave the ones that did.
    }
    if (ports.length >= 2) worker.postMessage({ type: 'helpers', ports }, ports)
    else stopShufflers()
  }

  function stopShufflers(): void {
    for (const started of shufflers ?? []) {
      started.onerror = null
      started.terminate()
      shuffleWorkers.delete(started)
    }
    shufflers = null
  }

  function fallBackToThisThread(): void {
    if (worker === null || disposed) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    neighbourhoodWorkers.delete(worker)
    worker = null
    stopShufflers()
    // Without the neighbourhood worker the shuffles run on this thread.
    shufflers = []
    local = localHandler()
    if (cells !== null) local(cells)
    for (const [id, run] of pending) local({ type: 'run', id, ...run.request })
  }

  return {
    setCells(ids, positions) {
      cells = {
        type: 'cells',
        ids,
        xs: positions.xs,
        ys: positions.ys,
        radii: positions.radii ?? null,
      }
      for (const run of pending.values()) run.reject(abortError())
      pending.clear()
      post(cells)
    },
    run(request, onProgress, signal, onPreview) {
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
        pending.set(id, { request, onProgress, onPreview, resolve, reject })
        startShufflers(request)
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
      stopShufflers()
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

function createDefaultShuffleWorker(): ShuffleWorkerLike {
  return new Worker(
    new URL('../../workers/neighbourhoodShuffle.worker.ts', import.meta.url),
    { type: 'module' },
  )
}
