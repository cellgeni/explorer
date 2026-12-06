import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeTestPng, patternSamples } from '../test/rasterFixtures'
import { rasterDecodeHandler } from '../workers/rasterDecodeCore'
import type {
  RasterDecodeWorkerRequest,
  RasterDecodeWorkerResponse,
} from '../workers/rasterDecodeMessages'
import {
  rasterDecodeWorkerReader,
  type RasterDecodeWorkerLike,
} from './rasterDecodeWorker'

const URL = 'https://example.test/images/section.png'
const SAMPLES = patternSamples(600, 40, 3, 255)
const PNG = encodeTestPng({
  width: 600,
  height: 40,
  colorType: 2,
  bitDepth: 8,
  samples: SAMPLES,
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function pngFetch(status = 200): typeof fetch {
  return (async () =>
    new Response(status === 200 ? PNG.slice() : null, {
      status,
      headers: status === 200 ? { 'Content-Length': PNG.byteLength.toString() } : {},
    })) as typeof fetch
}

describe('rasterDecodeWorkerReader', () => {
  it('decodes in the worker, passing its progress on and its levels across', async () => {
    vi.stubGlobal('fetch', pngFetch())
    const worker = new FakeWorker()
    const progress: (readonly [number, number | undefined])[] = []

    const image = await rasterDecodeWorkerReader(() => worker)(URL, {
      onProgress: (received, total) => progress.push([received, total]),
    })

    expect(image).toMatchObject({
      format: 'png',
      width: 600,
      height: 40,
      samplesPerPixel: 3,
    })
    expect(image.levels.map((level) => level.width)).toEqual([600, 300])
    expect(Array.from(image.levels[0]?.data.subarray(0, 9) ?? [])).toEqual(
      SAMPLES.slice(0, 9),
    )
    expect(progress.at(-1)).toEqual([PNG.byteLength, PNG.byteLength])
    expect(worker.requests).toEqual([{ type: 'read', url: URL }])
    expect(worker.transferred).toBe(2)
    expect(worker.terminated).toBe(true)
  })

  it('reads through a custom fetcher on this thread', async () => {
    const worker = new FakeWorker()
    const image = await rasterDecodeWorkerReader(() => worker)(URL, {
      fetcher: pngFetch(),
    })

    expect(image.width).toBe(600)
    expect(worker.requests).toEqual([])
  })

  it('reads on this thread when the worker fails to run', async () => {
    vi.stubGlobal('fetch', pngFetch())
    const worker = new FakeWorker({ fail: true })
    const image = await rasterDecodeWorkerReader(() => worker)(URL)

    expect(image.height).toBe(40)
    expect(worker.terminated).toBe(true)
  })

  it('rejects with the error the worker reports', async () => {
    vi.stubGlobal('fetch', pngFetch(403))
    const worker = new FakeWorker()

    await expect(rasterDecodeWorkerReader(() => worker)(URL)).rejects.toMatchObject({
      name: 'RasterImageError',
      message: `The image ${URL} returned HTTP 403.`,
    })
  })
})

// Runs the worker's handler across a structured clone, as a real worker
// would. `fail` raises an error event instead.
class FakeWorker implements RasterDecodeWorkerLike {
  onmessage: ((event: MessageEvent<RasterDecodeWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly requests: RasterDecodeWorkerRequest[] = []
  transferred = 0
  terminated = false
  private readonly handle = rasterDecodeHandler((response, transfer) => {
    this.transferred += transfer.length
    const data = structuredClone(response, { transfer })
    queueMicrotask(() => {
      if (!this.terminated) {
        this.onmessage?.({ data } as MessageEvent<RasterDecodeWorkerResponse>)
      }
    })
  })

  constructor(private readonly options: { fail?: boolean } = {}) {}

  postMessage(message: RasterDecodeWorkerRequest): void {
    this.requests.push(message)
    const data = structuredClone(message)

    queueMicrotask(() => {
      if (this.options.fail === true) {
        this.onerror?.({ message: 'failed', preventDefault: () => {} } as ErrorEvent)
      } else {
        void this.handle(data)
      }
    })
  }

  terminate(): void {
    this.terminated = true
  }
}
