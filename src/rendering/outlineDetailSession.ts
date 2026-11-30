import { workerTally } from '../data/memoryTelemetry'
import type {
  OutlineDetailWorkerRequest,
  OutlineDetailWorkerResponse,
} from '../workers/outlineDetailMessages'
import {
  simplifiedOutlineRings,
  type OutlineRings,
  type OutlineRingsWithTriangles,
} from './outlineDetail'

// The session's worker, for the memory table (O20).
const outlineDetailWorkers = workerTally('Outline detail')

// Simplifies outline sets off the main thread: one worker for the page, which
// keeps each set's rings from its first request until it is released, so a
// zoom sends only a tolerance. Without a Worker (Vitest's jsdom), or once the
// worker fails, rings are simplified on this thread.

export interface OutlineDetailSession {
  simplify(rings: OutlineRings, tolerance: number): Promise<OutlineRingsWithTriangles>
  // The worker forgets the set; a later request sends it again.
  release(rings: OutlineRings): void
  dispose(): void
}

export interface OutlineDetailWorkerLike {
  onmessage: ((event: MessageEvent<OutlineDetailWorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: OutlineDetailWorkerRequest, transfer?: Transferable[]): void
  terminate(): void
}

export type OutlineDetailWorkerFactory = () => OutlineDetailWorkerLike

interface PendingRequest {
  readonly rings: OutlineRings
  readonly tolerance: number
  readonly resolve: (rings: OutlineRingsWithTriangles) => void
  readonly reject: (error: Error) => void
}

export function createOutlineDetailSession(
  workerFactory: OutlineDetailWorkerFactory | null = typeof Worker === 'undefined'
    ? null
    : createDefaultOutlineDetailWorker,
): OutlineDetailSession {
  let worker: OutlineDetailWorkerLike | null = null
  let failed = workerFactory === null
  let disposed = false
  let nextId = 0
  let nextKey = 0
  const pending = new Map<number, PendingRequest>()
  // A key per set by its positions buffer, and the sets the worker holds.
  const keys = new WeakMap<Float32Array, number>()
  const sent = new Set<number>()

  function startedWorker(): OutlineDetailWorkerLike | null {
    if (worker !== null || failed || workerFactory === null) return worker

    try {
      const started = workerFactory()
      outlineDetailWorkers.add(started)
      started.onmessage = (event) => {
        handleResponse(event.data)
      }
      started.onerror = (event) => {
        event.preventDefault()
        fallBackToThisThread()
      }
      worker = started
    } catch {
      failed = true
    }

    return worker
  }

  function handleResponse(response: OutlineDetailWorkerResponse): void {
    const request = pending.get(response.id)
    if (request === undefined) return
    pending.delete(response.id)

    if (response.type === 'error') {
      request.reject(new Error(response.error))
    } else {
      request.resolve({
        positions: response.positions,
        startIndices: response.startIndices,
        indices: response.indices,
      })
    }
  }

  function stopWorker(): void {
    if (worker === null) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    outlineDetailWorkers.delete(worker)
    worker = null
    sent.clear()
  }

  function fallBackToThisThread(): void {
    if (disposed) return
    failed = true
    stopWorker()
    const requests = [...pending.values()]
    pending.clear()
    for (const request of requests) runOnThisThread(request)
  }

  function runOnThisThread(request: PendingRequest): void {
    try {
      request.resolve(simplifiedOutlineRings(request.rings, request.tolerance))
    } catch (cause) {
      request.reject(cause instanceof Error ? cause : new Error(String(cause)))
    }
  }

  function keyFor(rings: OutlineRings): number {
    let key = keys.get(rings.positions)

    if (key === undefined) {
      key = nextKey
      nextKey += 1
      keys.set(rings.positions, key)
    }

    return key
  }

  return {
    simplify(rings, tolerance) {
      return new Promise((resolve, reject) => {
        const request = { rings, tolerance, resolve, reject }

        if (disposed) {
          reject(new DOMException('Outline detail closed', 'AbortError'))
          return
        }

        const target = startedWorker()

        if (target === null) {
          runOnThisThread(request)
          return
        }

        const key = keyFor(rings)

        if (!sent.has(key)) {
          // A copy, transferred: the set stays drawn here, and the copy is
          // not serialised (82 ms for 250,000 demo outlines when cloned).
          const positions = rings.positions.slice()
          const startIndices = rings.startIndices.slice()
          const groups =
            rings.groups === undefined
              ? undefined
              : {
                  ringStarts: rings.groups.ringStarts.slice(),
                  holes: rings.groups.holes.slice(),
                }
          target.postMessage(
            {
              type: 'rings',
              key,
              positions,
              startIndices,
              ...(groups === undefined ? {} : { groups }),
            },
            [
              positions.buffer,
              startIndices.buffer,
              ...(groups === undefined
                ? []
                : [groups.ringStarts.buffer, groups.holes.buffer]),
            ],
          )
          sent.add(key)
        }

        const id = nextId
        nextId += 1
        pending.set(id, request)
        target.postMessage({ type: 'simplify', id, key, tolerance })
      })
    },
    release(rings) {
      const key = keys.get(rings.positions)
      if (key === undefined || !sent.has(key)) return
      sent.delete(key)
      worker?.postMessage({ type: 'release', key })
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopWorker()
      for (const request of pending.values()) {
        request.reject(new DOMException('Outline detail closed', 'AbortError'))
      }
      pending.clear()
    },
  }
}

let sharedSession: OutlineDetailSession | null = null

// The page's session, started with its first request.
export function sharedOutlineDetailSession(): OutlineDetailSession {
  sharedSession ??= createOutlineDetailSession()
  return sharedSession
}

function createDefaultOutlineDetailWorker(): OutlineDetailWorkerLike {
  return new Worker(new URL('../workers/outlineDetail.worker.ts', import.meta.url), {
    type: 'module',
  })
}
