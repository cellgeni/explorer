import { afterEach, describe, expect, it, vi } from 'vitest'
import { cosmxWorkerReaders, type CosmxTableWorkerLike } from './cosmxTableWorker'
import { cosmxTableHandler } from '../workers/cosmxTableCore'
import type {
  CosmxTableWorkerRequest,
  CosmxTableWorkerResponse,
} from '../workers/cosmxTableMessages'
import {
  COSMX_ROOT,
  LEGACY_RUN,
  cosmxFetcher,
  cosmxRunFiles,
} from '../test/cosmxFixtures'

const FILES = {
  exprMat: `${COSMX_ROOT}/run_exprMat_file.csv`,
  metadata: `${COSMX_ROOT}/run_metadata_file.csv`,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cosmxWorkerReaders', () => {
  it('reads the table and the outlines in workers, passing their progress on', async () => {
    vi.stubGlobal('fetch', cosmxFetcher(cosmxRunFiles('run', LEGACY_RUN)))
    const workers: FakeWorker[] = []
    const readers = cosmxWorkerReaders(() => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    })
    const progress: string[] = []

    const table = await readers.table({
      files: FILES,
      micronsPerPixel: 0.5,
      onProgress: (message) => progress.push(message),
    })
    const shapes = await readers.polygons({
      url: `${COSMX_ROOT}/run-polygons.csv`,
      micronsPerPixel: 0.5,
    })

    expect(table.ids).toEqual(['1_1', '2_1', '1_2'])
    expect(Array.from(table.spatial.subarray(0, 2))).toEqual([55, -110])
    expect(shapes.ids).toHaveLength(4)
    expect(workers.map((worker) => worker.requests)).toEqual([
      [{ type: 'table', files: FILES, micronsPerPixel: 0.5 }],
      [{ type: 'polygons', url: `${COSMX_ROOT}/run-polygons.csv`, micronsPerPixel: 0.5 }],
    ])
    expect(progress).toContain(
      'CosMx tables parsed: 3 cells × 2 targets (+2 controls); 0.5 µm per pixel (manifest)',
    )
    expect(workers.every((worker) => worker.terminated)).toBe(true)
  })

  it('reads through a custom fetcher on this thread', async () => {
    const worker = new FakeWorker()
    const table = await cosmxWorkerReaders(() => worker).table({
      files: FILES,
      fetcher: cosmxFetcher(cosmxRunFiles('run', LEGACY_RUN)),
    })

    expect(table.genes).toEqual(['GENE_A', 'GENE_B'])
    expect(worker.requests).toEqual([])
  })

  it('reads on this thread when the worker fails to run', async () => {
    vi.stubGlobal('fetch', cosmxFetcher(cosmxRunFiles('run', LEGACY_RUN)))
    const worker = new FakeWorker({ fail: true })

    const table = await cosmxWorkerReaders(() => worker).table({ files: FILES })

    expect(table.ids).toHaveLength(3)
    expect(worker.terminated).toBe(true)
  })

  it('rejects with the error the worker reports', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
    const worker = new FakeWorker()

    await expect(
      cosmxWorkerReaders(() => worker).table({ files: FILES }),
    ).rejects.toThrow('run_exprMat_file.csv returned HTTP 404.')
    expect(worker.terminated).toBe(true)
  })

  it('terminates the worker on abort', async () => {
    const worker = new FakeWorker({ silent: true })
    const controller = new AbortController()
    const read = cosmxWorkerReaders(() => worker).polygons({
      url: `${COSMX_ROOT}/run-polygons.csv`,
      micronsPerPixel: 1,
      signal: controller.signal,
    })

    controller.abort()

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminated).toBe(true)
  })
})

// Runs the worker's handler across a structured clone, as a real worker
// would. `fail` raises an error event instead; `silent` never answers.
class FakeWorker implements CosmxTableWorkerLike {
  onmessage: ((event: MessageEvent<CosmxTableWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly requests: CosmxTableWorkerRequest[] = []
  terminated = false
  private readonly handle = cosmxTableHandler((response, transfer) => {
    const data = structuredClone(response, { transfer })
    queueMicrotask(() => {
      if (!this.terminated) {
        this.onmessage?.({ data } as MessageEvent<CosmxTableWorkerResponse>)
      }
    })
  })

  constructor(private readonly options: { fail?: boolean; silent?: boolean } = {}) {}

  postMessage(message: CosmxTableWorkerRequest): void {
    this.requests.push(message)
    const data = structuredClone(message)

    queueMicrotask(() => {
      if (this.options.fail === true) {
        this.onerror?.({ message: 'failed', preventDefault: () => {} } as ErrorEvent)
      } else if (this.options.silent !== true) {
        void this.handle(data)
      }
    })
  }

  terminate(): void {
    this.terminated = true
  }
}
