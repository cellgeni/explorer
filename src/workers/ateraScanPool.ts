import { workerFailureError } from './workerStartError'
import type {
  AteraScanColumn,
  AteraScanPositions,
  AteraScanRequest,
  AteraScanResponse,
} from './ateraScanMessages'

// Workers for one Atera transcript scan: each run goes to the worker with
// the fewest in flight. The scan terminates them when it stops, so they hold
// no memory between scans.

export interface AteraScanWorkerLike {
  onmessage: ((event: MessageEvent<AteraScanResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: AteraScanRequest, transfer: Transferable[]): void
  terminate(): void
}

export type AteraScanWorkerFactory = () => AteraScanWorkerLike

type Payload<Kind extends AteraScanRequest['kind']> = Omit<
  Extract<AteraScanRequest, { kind: Kind }>,
  'id'
>

interface Pending {
  readonly resolve: (response: AteraScanResponse) => void
  readonly reject: (error: Error) => void
  readonly worker: number
}

export class AteraScanPool {
  private readonly workers: AteraScanWorkerLike[] = []
  private readonly inFlight: number[] = []
  private readonly pending = new Map<number, Pending>()
  private nextId = 1

  constructor(
    private readonly size: number = defaultScanWorkerCount(),
    private readonly factory: AteraScanWorkerFactory = createScanWorker,
  ) {}

  async positions(request: Payload<'positions'>): Promise<AteraScanPositions> {
    const response = await this.post({ ...request, kind: 'positions' }, [request.bytes])
    if (!response.ok || response.kind !== 'positions') {
      throw new Error('The transcript scan worker did not return positions.')
    }
    return response
  }

  async values(request: Payload<'values'>): Promise<readonly AteraScanColumn[]> {
    // The rows are the scan's own, so they are copied rather than moved.
    const rows = request.rows.slice()
    const response = await this.post({ ...request, rows, kind: 'values' }, [
      request.bytes,
      rows.buffer,
    ])
    if (!response.ok || response.kind !== 'values') {
      throw new Error('The transcript scan worker did not return values.')
    }
    return response.columns
  }

  terminate(): void {
    const error = new Error('The transcript scan stopped.')
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    for (const worker of this.workers) worker.terminate()
    this.workers.splice(0)
    this.inFlight.splice(0)
  }

  private post(
    request: Payload<'positions'> | Payload<'values'>,
    transfer: Transferable[],
  ): Promise<AteraScanResponse> {
    const id = this.nextId
    this.nextId += 1
    const index = this.leastBusyWorker()
    const worker = this.workers[index]

    if (worker === undefined) {
      return Promise.reject(new Error('No transcript scan worker is available.'))
    }

    return new Promise<AteraScanResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, worker: index })
      this.inFlight[index] = (this.inFlight[index] ?? 0) + 1

      try {
        worker.postMessage({ ...request, id } as AteraScanRequest, transfer)
      } catch (cause) {
        this.settle(id)
        reject(cause instanceof Error ? cause : new Error(String(cause)))
      }
    }).then((response) => {
      if (!response.ok) throw new Error(response.error)
      return response
    })
  }

  private leastBusyWorker(): number {
    const idle = this.inFlight.findIndex((count) => count === 0)

    if (idle >= 0) return idle
    if (this.workers.length < this.size) return this.startWorker()

    let best = 0
    this.inFlight.forEach((count, index) => {
      if (count < (this.inFlight[best] ?? Number.POSITIVE_INFINITY)) best = index
    })
    return best
  }

  private startWorker(): number {
    const index = this.workers.length
    const worker = this.factory()

    worker.onmessage = (event) => {
      const pending = this.settle(event.data.id)
      pending?.resolve(event.data)
    }
    worker.onerror = (event) => {
      event.preventDefault()
      const error = workerFailureError(
        event.message,
        'The transcript scan worker failed.',
      )
      for (const [id, pending] of this.pending) {
        if (pending.worker === index) {
          this.settle(id)
          pending.reject(error)
        }
      }
    }
    this.workers.push(worker)
    this.inFlight.push(0)
    return index
  }

  private settle(id: number): Pending | undefined {
    const pending = this.pending.get(id)
    if (pending === undefined) return undefined
    this.pending.delete(id)
    this.inFlight[pending.worker] = Math.max(0, (this.inFlight[pending.worker] ?? 1) - 1)
    return pending
  }
}

// Decoding keeps up with the network on a few cores.
function defaultScanWorkerCount(): number {
  const cores = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency || 4
  return Math.max(1, Math.min(4, cores - 1))
}

function createScanWorker(): AteraScanWorkerLike {
  return new Worker(new URL('./ateraScan.worker.ts', import.meta.url), {
    type: 'module',
    name: 'atera-transcript-scan',
  }) as unknown as AteraScanWorkerLike
}
