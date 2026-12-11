import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  merscopeTranscriptsWorkerReader,
  type MerscopeTranscriptsWorkerLike,
} from './merscopeTranscriptsWorker'
import { merscopeTranscriptsHandler } from '../workers/merscopeTranscriptsCore'
import type {
  MerscopeTranscriptsWorkerRequest,
  MerscopeTranscriptsWorkerResponse,
} from '../workers/merscopeTranscriptsMessages'
import { merscopeFixtureBytes } from '../test/merscopeFixtures'

const URL_ = 'https://example.test/region_0/detected_transcripts.csv'

afterEach(() => {
  vi.unstubAllGlobals()
})

function fixtureFetcher(): typeof fetch {
  return (async () =>
    new Response(
      merscopeFixtureBytes('detected_transcripts.csv').slice(),
    )) as typeof fetch
}

describe('merscopeTranscriptsWorkerReader', () => {
  it('reads the transcripts in the worker and passes its progress on', async () => {
    vi.stubGlobal('fetch', fixtureFetcher())
    const worker = new FakeWorker()
    const progress: string[] = []

    const points = await merscopeTranscriptsWorkerReader(() => worker)({
      url: URL_,
      byteLength: 1_000,
      onProgress: (message) => progress.push(message),
    })

    expect(points.count).toBe(8)
    expect(points.featureNames).toEqual(['GENE_A', 'GENE_B', 'GENE_C', 'Blank-0'])
    expect(worker.requests).toEqual([{ type: 'read', url: URL_, byteLength: 1_000 }])
    expect(progress).toEqual([
      'MERSCOPE detected_transcripts.csv read: 8 transcripts of 4 genes (0.0 MB)',
    ])
    expect(worker.terminated).toBe(true)
  })

  it('reads through a custom fetcher on this thread', async () => {
    const worker = new FakeWorker()
    const points = await merscopeTranscriptsWorkerReader(() => worker)({
      url: URL_,
      fetcher: fixtureFetcher(),
    })

    expect(points.count).toBe(8)
    expect(worker.requests).toEqual([])
  })

  it('reads on this thread when the worker fails to run', async () => {
    vi.stubGlobal('fetch', fixtureFetcher())
    const worker = new FakeWorker({ fail: true })

    const points = await merscopeTranscriptsWorkerReader(() => worker)({ url: URL_ })

    expect(points.count).toBe(8)
    expect(worker.terminated).toBe(true)
  })

  it('rejects with the error the worker reports, and terminates it on abort', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }))

    await expect(
      merscopeTranscriptsWorkerReader(() => new FakeWorker())({ url: URL_ }),
    ).rejects.toThrow('detected_transcripts.csv returned HTTP 403.')

    const worker = new FakeWorker({ silent: true })
    const controller = new AbortController()
    const read = merscopeTranscriptsWorkerReader(() => worker)({
      url: URL_,
      signal: controller.signal,
    })
    controller.abort()

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminated).toBe(true)
  })
})

// Runs the worker's handler across a structured clone, as a real worker
// would. `fail` raises an error event instead; `silent` never answers.
class FakeWorker implements MerscopeTranscriptsWorkerLike {
  onmessage: ((event: MessageEvent<MerscopeTranscriptsWorkerResponse>) => void) | null =
    null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly requests: MerscopeTranscriptsWorkerRequest[] = []
  terminated = false
  private readonly handle = merscopeTranscriptsHandler((response, transfer) => {
    const data = structuredClone(response, { transfer })
    queueMicrotask(() => {
      if (!this.terminated) {
        this.onmessage?.({ data } as MessageEvent<MerscopeTranscriptsWorkerResponse>)
      }
    })
  })

  constructor(private readonly options: { fail?: boolean; silent?: boolean } = {}) {}

  postMessage(message: MerscopeTranscriptsWorkerRequest): void {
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
