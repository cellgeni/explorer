import { describe, expect, it, vi } from 'vitest'
import { TileDecodeWorkerPool } from './tileDecodePool'
import type {
  DecodeWorkerFactory,
  DecodeWorkerLike,
  TileDecodeWorkerPoolOptions,
} from './tileDecodePool'
import type { TileDecodeResponse, TileDecodeWorkerRequest } from './tileDecodeMessages'

class FakeWorker implements DecodeWorkerLike {
  onmessage: ((event: MessageEvent<TileDecodeResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly terminate = vi.fn()
  readonly posted: TileDecodeWorkerRequest[] = []
  readonly transfers: Transferable[][] = []

  postMessage(message: TileDecodeWorkerRequest, transfer: Transferable[]): void {
    this.posted.push(message)
    this.transfers.push(transfer)
  }

  resolve(response: TileDecodeResponse): void {
    this.onmessage?.(new MessageEvent('message', { data: response }))
  }
}

function makePool(options: Omit<TileDecodeWorkerPoolOptions, 'workerFactory'> = {}) {
  const workers: FakeWorker[] = []
  const workerFactory: DecodeWorkerFactory = () => {
    const worker = new FakeWorker()
    workers.push(worker)
    return worker
  }

  return {
    pool: new TileDecodeWorkerPool({ ...options, workerFactory }),
    workers,
  }
}

describe('TileDecodeWorkerPool', () => {
  it('dispatches decode requests and resolves transferred bitmaps', async () => {
    const { pool, workers } = makePool({ size: 1 })
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap
    const promise = pool.decode(new Uint8Array([1, 2, 3]), {
      bitsPerSample: [8],
      compression: 5,
      displayWindow: { lo: 0, hi: 100 },
      color: [80, 160, 240],
      alphaFromIntensity: true,
      samplesPerPixel: 1,
      tileHeight: 1,
      tileWidth: 2,
    })
    const posted = workers[0]?.posted[0]
    const request =
      posted !== undefined &&
      !('sampling' in posted) &&
      !('measure' in posted) &&
      !('stripRows' in posted) &&
      !('labelTrace' in posted) &&
      !('pixels' in posted)
        ? posted
        : undefined

    expect(request?.bitsPerSample).toEqual([8])
    expect(request?.compression).toBe(5)
    expect(request?.displayWindow).toEqual({ lo: 0, hi: 100 })
    expect(request?.color).toEqual([80, 160, 240])
    expect(request?.alphaFromIntensity).toBe(true)
    expect(request?.samplesPerPixel).toBe(1)
    expect(request?.tileHeight).toBe(1)
    expect(request?.tileWidth).toBe(2)
    expect(request?.bytes.byteLength).toBe(3)

    workers[0]?.resolve({
      id: request?.id ?? -1,
      ok: true,
      bitmap,
      width: 2,
      height: 1,
      lo: 0,
      hi: 100,
    })

    await expect(promise).resolves.toEqual({
      bitmap,
      width: 2,
      height: 1,
      lo: 0,
      hi: 100,
    })
  })

  it('creates workers lazily and reuses idle workers before scaling up', async () => {
    const { pool, workers } = makePool({ size: 3 })

    expect(workers).toHaveLength(0)

    const first = pool.decode(new Uint8Array([1]))
    expect(workers).toHaveLength(1)
    resolveLast(workers[0])
    await first

    const second = pool.decode(new Uint8Array([2]))
    expect(workers).toHaveLength(1)

    const third = pool.decode(new Uint8Array([3]))
    expect(workers).toHaveLength(2)

    resolveLast(workers[0])
    resolveLast(workers[1])
    await Promise.all([second, third])
  })

  it('decodes a tile into auto-contrast samples', async () => {
    const { pool, workers } = makePool({ size: 1 })
    const sampling = { startIndex: 3, stride: 2, width: 2, height: 1 }
    const promise = pool.sample(
      new Uint8Array([1, 2]),
      { compression: 1, bitsPerSample: [8], tileWidth: 2, tileHeight: 1 },
      sampling,
    )
    const request = workers[0]?.posted[0]

    expect(request).toMatchObject({ compression: 1, tileWidth: 2, sampling })
    expect(request?.bytes.byteLength).toBe(2)

    workers[0]?.resolve({
      id: request?.id ?? -1,
      ok: true,
      samples: Float64Array.from([2]),
      pixelCount: 2,
    })

    await expect(promise).resolves.toEqual({
      samples: Float64Array.from([2]),
      pixelCount: 2,
    })
  })

  it('decodes a tile into per-cell sums, transferring the cells', async () => {
    const { pool, workers } = makePool({ size: 1 })
    const cells = {
      x: Float32Array.from([1]),
      y: Float32Array.from([1]),
      radius: Float32Array.from([1]),
    }
    const promise = pool.measure(
      new Uint8Array([1, 2]),
      { compression: 1, bitsPerSample: [8], tileWidth: 2, tileHeight: 1 },
      { cells, width: 2, height: 1, threshold: 2, yScale: 2 },
    )
    const request = workers[0]?.posted[0]

    expect(request).toMatchObject({
      compression: 1,
      measure: { width: 2, height: 1, threshold: 2, yScale: 2 },
    })
    expect(workers[0]?.transfers[0]).toHaveLength(4)

    workers[0]?.resolve({
      id: request?.id ?? -1,
      ok: true,
      sum: Float64Array.from([3]),
      count: Uint32Array.from([2]),
      above: Uint32Array.from([1]),
    })

    await expect(promise).resolves.toEqual({
      sum: Float64Array.from([3]),
      count: Uint32Array.from([2]),
      above: Uint32Array.from([1]),
    })
  })

  it('decodes a band of TIFF strips into sample bytes', async () => {
    const { pool, workers } = makePool({ size: 1 })
    const options = {
      compression: 8,
      width: 2,
      rowBytes: 2,
      stripRows: [1, 1],
      stripByteLengths: [3, 4],
    }
    const promise = pool.decodeStripBand(new Uint8Array(7), options)
    const request = workers[0]?.posted[0]

    expect(request).toMatchObject(options)
    expect(request?.bytes.byteLength).toBe(7)

    workers[0]?.resolve({
      id: request?.id ?? -1,
      ok: true,
      band: Uint8Array.from([1, 2, 3, 4]).buffer,
    })

    await expect(promise).resolves.toEqual(Uint8Array.from([1, 2, 3, 4]))
  })

  it('decodes a tile into its pixels as stored, for a volume', async () => {
    const { pool, workers } = makePool({ size: 1 })
    const promise = pool.decodePixels(new Uint8Array([9, 8, 7]), {
      compression: 8,
      bitsPerSample: [16],
      tileWidth: 2,
      tileHeight: 1,
    })
    const request = workers[0]?.posted[0]

    expect(request).toMatchObject({
      pixels: true,
      compression: 8,
      bitsPerSample: [16],
      tileWidth: 2,
      tileHeight: 1,
    })
    expect(request?.bytes.byteLength).toBe(3)

    workers[0]?.resolve({
      id: request?.id ?? -1,
      ok: true,
      pixels: Uint16Array.from([400, 500]),
      width: 2,
      height: 1,
      samplesPerPixel: 1,
    })

    await expect(promise).resolves.toEqual({
      pixels: Uint16Array.from([400, 500]),
      width: 2,
      height: 1,
      samplesPerPixel: 1,
    })
  })

  it('rejects pending work when the pool terminates', async () => {
    const { pool, workers } = makePool({ size: 1 })
    const promise = pool.decode(new Uint8Array([1]))

    pool.terminate()

    await expect(promise).rejects.toThrow(/terminated/)
    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1)
  })

  it('ends a worker that fails and starts a new one for later requests', async () => {
    const { pool, workers } = makePool({ size: 2 })
    const first = pool.decode(new Uint8Array([1]))
    const second = pool.decode(new Uint8Array([2]))

    // A script that does not load reports one error with no message, and the
    // worker never answers again.
    workers[0]?.onerror?.(new ErrorEvent('error'))

    for (const request of [first, second]) {
      await expect(request).rejects.toMatchObject({
        name: 'WorkerStartError',
        message: expect.stringContaining(
          'The tile decode worker failed. It did not start',
        ) as unknown,
      })
    }
    expect(workers.map((worker) => worker.terminate.mock.calls.length)).toEqual([1, 1])

    const third = pool.decode(new Uint8Array([3]))
    expect(workers).toHaveLength(3)
    resolveLast(workers[2])
    await expect(third).resolves.toMatchObject({ width: 2, height: 1 })

    // A late error from an ended worker leaves the new one alone.
    workers[1]?.onerror?.(new ErrorEvent('error'))
    const fourth = pool.decode(new Uint8Array([4]))
    expect(workers).toHaveLength(3)
    resolveLast(workers[2])
    await expect(fourth).resolves.toMatchObject({ width: 2, height: 1 })
  })
})

function resolveLast(worker: FakeWorker | undefined): void {
  const request = worker?.posted.at(-1)

  if (worker === undefined || request === undefined) {
    throw new Error('Expected test worker request.')
  }

  worker.resolve({
    id: request.id,
    ok: true,
    bitmap: { close: vi.fn() } as unknown as ImageBitmap,
    width: 2,
    height: 1,
    lo: 0,
    hi: 100,
  })
}
