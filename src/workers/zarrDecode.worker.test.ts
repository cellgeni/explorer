import { gzipSync } from 'node:zlib'
import { vlenUtf8Bytes } from '../test/zarrCodecFixtures'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ZarrChunkSource,
  ZarrChunkWindow,
  ZarrCodecChunkMeta,
  ZarrDecodeRequest,
  ZarrDecodeResponse,
} from './zarrDecodeMessages'
import { ZarrDecodePool, type ZarrDecodeWorkerLike } from './zarrDecodePool'

// The worker script (zarrDecode.worker.ts) behind the real pool, with each
// message delivered as its own task, as in a browser.
const scope: {
  onmessage: ((event: { data: ZarrDecodeRequest }) => void) | null
  postMessage: (response: ZarrDecodeResponse, transfer?: Transferable[]) => void
} = { onmessage: null, postMessage: () => undefined }

class ScriptWorker implements ZarrDecodeWorkerLike {
  onmessage: ((event: MessageEvent<ZarrDecodeResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null

  postMessage(message: ZarrDecodeRequest, transfer: Transferable[] = []): void {
    const buffers = transfer.filter(
      (item): item is ArrayBuffer => item instanceof ArrayBuffer,
    )
    const cloned = structuredClone(message, { transfer: buffers })
    setTimeout(() => scope.onmessage?.({ data: cloned }), 0)
  }

  terminate(): void {}
}

const worker = new ScriptWorker()

// Starts the worker script over, with an empty chunk cache: the script keeps
// its cache in module state and reads `self` once, as it loads.
async function loadWorkerScript(): Promise<void> {
  vi.resetModules()
  vi.stubGlobal('self', scope)
  await import('./zarrDecode.worker')
}

beforeAll(async () => {
  await loadWorkerScript()
  scope.postMessage = (response) => {
    setTimeout(() => {
      worker.onmessage?.({ data: response } as MessageEvent<ZarrDecodeResponse>)
    }, 0)
  }
})

describe('Zarr decode worker', () => {
  it('answers a chunk that fails to decode with its error, without loading it again', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    let loads = 0
    const render = () =>
      pool.renderTile({
        cacheKey: 'image/0/0,0,2',
        source: {
          metadataKey: '.zarray',
          metadata: {
            zarr_format: 2,
            shape: [2, 4, 6],
            chunks: [2, 4, 6],
            dtype: '<u2',
            // A codec zarrita does not know: the decode fails at once, before
            // the request to draw the tile reaches the worker.
            compressor: { id: 'no-such-codec' },
            fill_value: 0,
            order: 'C',
            filters: null,
            dimension_separator: '/',
          },
          chunkKey: '0/0/2',
          coords: [0, 0, 2],
        },
        loadBytes: async () => {
          loads += 1
          return Uint8Array.from([1, 2, 3, 4, 5])
        },
        window: { xAxis: 2, yAxis: 1, x0: 0, y0: 0, width: 2, height: 2, fixedAxes: [] },
        render: {},
      })

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(render()).rejects.toThrow(/no-such-codec/)
    }

    expect(loads).toBe(1)
  })

  it("traces the labels of the window's plane in a chunk of several (plan 28-D9)", async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    // Two time points of 2 x 2 pixels: label 1 at the first, 7 at the second.
    const chunk = Int32Array.from([1, 1, 1, 0, 7, 0, 7, 7])
    const trace = await pool.traceLabels({
      source: {
        metadataKey: '.zarray',
        metadata: {
          zarr_format: 2,
          shape: [2, 2, 2],
          chunks: [2, 2, 2],
          dtype: '<i4',
          compressor: null,
          fill_value: 0,
          order: 'C',
          filters: null,
          dimension_separator: '/',
        },
        chunkKey: '0/0/0',
        coords: [0, 0, 0],
      },
      bytes: new Uint8Array(chunk.buffer),
      window: {
        xAxis: 2,
        yAxis: 1,
        x0: 0,
        y0: 0,
        width: 2,
        height: 2,
        fixedAxes: [{ axis: 0, index: 1 }],
      },
      levelX0: 0,
      levelY0: 0,
      levelWidth: 2,
    })

    expect(Array.from(trace.labels)).toEqual([7])
    expect(Array.from(trace.pixelCounts)).toEqual([3])
  })

  it("packs the labels of the window's plane as ids", async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    // As above: label 1 at the first time point, 7 at the second.
    const chunk = Int32Array.from([1, 1, 1, 0, 7, 0, 7, 7])
    const ids = await pool.labelIds({
      source: {
        metadataKey: '.zarray',
        metadata: {
          zarr_format: 2,
          shape: [2, 2, 2],
          chunks: [2, 2, 2],
          dtype: '<i4',
          compressor: null,
          fill_value: 0,
          order: 'C',
          filters: null,
          dimension_separator: '/',
        },
        chunkKey: '0/0/0',
        coords: [0, 0, 0],
      },
      bytes: new Uint8Array(chunk.buffer),
      window: {
        xAxis: 2,
        yAxis: 1,
        x0: 0,
        y0: 0,
        width: 2,
        height: 2,
        fixedAxes: [{ axis: 0, index: 1 }],
      },
    })

    expect(Array.from(ids.labels)).toEqual([7])
    expect(Array.from(ids.slots)).toEqual([1, 0, 1, 1])
  })
})

// The top-left 2 x 2 pixels of a chunk of rows by columns, and every pixel
// of them sampled.
const CORNER: ZarrChunkWindow = {
  xAxis: 2,
  yAxis: 1,
  x0: 0,
  y0: 0,
  width: 2,
  height: 2,
  fixedAxes: [],
}
const EVERY_PIXEL = { startIndex: 0, stride: 1, width: 2, height: 2 }

// One chunk, as the array's only chunk. `compressor` is a codec zarrita does
// not know when a test wants the chunk to fail to decode.
function chunkSource(
  dtype: string,
  shape: number[],
  fillValue = 0,
  compressor: object | null = null,
): ZarrChunkSource {
  return {
    metadataKey: '.zarray',
    metadata: {
      zarr_format: 2,
      shape,
      chunks: shape,
      dtype,
      compressor,
      fill_value: fillValue,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    },
    chunkKey: '0/0/0',
    coords: [0, 0, 0],
  }
}

// A one-channel u1 chunk of `mib` MiB that the store leaves out, so that it
// decodes to `fillValue` throughout.
function filledSource(mib: number, fillValue: number): ZarrChunkSource {
  return chunkSource('|u1', [1, 1024, mib * 1024], fillValue)
}

// Sends one request straight to the worker script, as the pool does, and
// resolves with its response. Requests go in the order they are made.
function ask(message: ZarrDecodeRequest): Promise<ZarrDecodeResponse> {
  return new Promise((resolve) => {
    worker.onmessage = (event) => resolve(event.data)
    worker.postMessage(message)
  })
}

// Hands the worker script all of the messages in one task, so that none has
// finished decoding when the next arrives. Resolves with the responses to the
// requests among them (a put-chunk has none), in the order they were sent.
function deliverTogether(messages: ZarrDecodeRequest[]): Promise<ZarrDecodeResponse[]> {
  const ids = messages.flatMap((message) =>
    message.type === 'put-chunk' ? [] : [message.id],
  )
  const responses = new Map<number, ZarrDecodeResponse>()

  return new Promise((resolve) => {
    const finish = () => resolve(ids.flatMap((id) => responses.get(id) ?? []))
    worker.onmessage = (event) => {
      responses.set(event.data.id, event.data)

      if (responses.size === ids.length) {
        finish()
      }
    }

    for (const message of messages) {
      scope.onmessage?.({ data: message })
    }

    if (ids.length === 0) {
      finish()
    }
  })
}

// Reads a 2 x 2 window of a chunk through the pool, counting how often the
// pool loads each chunk's bytes: once per chunk it places in a worker. The
// store leaves the chunk out unless `bytes` are given.
function chunkReader(pool: ZarrDecodePool) {
  const loads = new Map<string, number>()
  const read = async (cacheKey: string, source: ZarrChunkSource, bytes?: Uint8Array) => {
    const tile = await pool.sampleTile({
      cacheKey,
      source,
      loadBytes: async () => {
        loads.set(cacheKey, (loads.get(cacheKey) ?? 0) + 1)
        return bytes
      },
      window: CORNER,
      sampling: EVERY_PIXEL,
    })
    return Array.from(tile.samples)
  }
  return { loads, read }
}

describe('Zarr decode worker chunk cache', () => {
  beforeEach(loadWorkerScript)
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('decodes a chunk once for all the tiles drawn from it', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    let loads = 0
    // Rows of six columns holding their own index.
    const values = Uint16Array.from({ length: 4 * 6 }, (_value, index) => index)
    const sample = (x0: number, y0: number) =>
      pool.sampleTile({
        cacheKey: 'image/0/0,0,0',
        source: chunkSource('<u2', [1, 4, 6]),
        loadBytes: async () => {
          loads += 1
          return new Uint8Array(values.buffer)
        },
        window: { ...CORNER, x0, y0 },
        sampling: EVERY_PIXEL,
      })
    const posted = vi.spyOn(scope, 'postMessage')

    const first = await sample(0, 0)
    const second = await sample(4, 2)

    expect(Array.from(first.samples)).toEqual([0, 1, 6, 7])
    expect(Array.from(second.samples)).toEqual([16, 17, 22, 23])
    expect(first.pixelCount).toBe(4)
    expect(loads).toBe(1)

    // The samples' buffer moves to the main thread rather than being copied.
    const [response, transfer] = posted.mock.calls[0] ?? []
    expect(response?.type).toBe('samples')
    expect(transfer).toHaveLength(1)
    expect(transfer?.[0]).toBe(
      response?.type === 'samples' ? response.samples.buffer : undefined,
    )
    posted.mockRestore()
  })

  it('decodes a chunk the store leaves out to its fill value', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const { loads, read } = chunkReader(pool)

    expect(await read('missing/0/0,0,0', chunkSource('<u2', [1, 4, 6], 9))).toEqual([
      9, 9, 9, 9,
    ])
    expect(loads.get('missing/0/0,0,0')).toBe(1)
  })

  it('draws a tile from a cached chunk and hands over its bitmap', async () => {
    class FakeImageData {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    }
    const bitmap = { close: () => undefined }
    const createImageBitmap = vi.fn<(image: FakeImageData) => Promise<typeof bitmap>>(
      async () => bitmap,
    )
    vi.stubGlobal('ImageData', FakeImageData)
    vi.stubGlobal('createImageBitmap', createImageBitmap)
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    let loads = 0
    const values = Uint16Array.from({ length: 4 * 6 }, (_value, index) => index)
    const render = (y0: number) =>
      pool.renderTile({
        cacheKey: 'image/0/0,0,0',
        source: chunkSource('<u2', [1, 4, 6]),
        loadBytes: async () => {
          loads += 1
          return new Uint8Array(values.buffer)
        },
        window: { ...CORNER, x0: 2, y0 },
        render: { displayWindow: { lo: 0, hi: 15 }, color: [255, 0, 0] },
      })
    const posted = vi.spyOn(scope, 'postMessage')

    const tile = await render(1)
    await render(2)

    expect(tile).toMatchObject({ bitmap, width: 2, height: 2, lo: 0, hi: 15 })
    // Pixels 8, 9, 14 and 15 of the chunk, over a window of 0 to 15, in red.
    const [image] = createImageBitmap.mock.calls[0] ?? []
    expect(image).toBeInstanceOf(FakeImageData)
    expect([image?.width, image?.height]).toEqual([2, 2])
    expect(Array.from(image?.data ?? [])).toEqual([
      ...[136, 0, 0, 255],
      ...[153, 0, 0, 255],
      ...[238, 0, 0, 255],
      ...[255, 0, 0, 255],
    ])
    expect(loads).toBe(1)
    expect(createImageBitmap).toHaveBeenCalledTimes(2)
    // The bitmap is transferred, not cloned.
    expect(posted.mock.calls[0]?.[1]).toEqual([bitmap])
    posted.mockRestore()
  })

  it('answers a tile that cannot be turned into a bitmap with the reason', async () => {
    // A rejection that is not an Error, as a failed image decode can be.
    vi.stubGlobal('ImageData', class {})
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject('the bitmap is too large')),
    )
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })

    await expect(
      pool.renderTile({
        cacheKey: 'image/0/0,0,0',
        source: chunkSource('<u2', [1, 4, 6], 3),
        loadBytes: async () => undefined,
        window: CORNER,
        render: {},
      }),
    ).rejects.toThrow('the bitmap is too large')
  })

  it('answers a window that cannot be read with the reason, and keeps the chunk', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    let loads = 0
    const request = {
      cacheKey: 'labels/0/0,0,0',
      // 64-bit integers decode to BigInt64Array, which tiles cannot show.
      source: chunkSource('<i8', [1, 4, 6]),
      loadBytes: async () => {
        loads += 1
        return new Uint8Array(4 * 6 * 8)
      },
      window: CORNER,
    }

    await expect(pool.sampleTile({ ...request, sampling: EVERY_PIXEL })).rejects.toThrow(
      /Unsupported OME-Zarr image dtype/,
    )
    await expect(pool.renderTile({ ...request, render: {} })).rejects.toThrow(
      /Unsupported OME-Zarr image dtype/,
    )
    expect(loads).toBe(1)
  })

  it('answers a request for a chunk it does not hold with a miss', async () => {
    const sampling = { type: 'sample-tile', cacheKey: 'absent', window: CORNER } as const
    const render = { type: 'render-tile', cacheKey: 'absent', window: CORNER } as const

    expect(await ask({ ...sampling, id: 41, sampling: EVERY_PIXEL })).toEqual({
      type: 'miss',
      id: 41,
    })
    expect(await ask({ ...render, id: 42, render: {} })).toEqual({
      type: 'miss',
      id: 42,
    })

    // Once the chunk is put, the same request is answered.
    worker.postMessage({
      type: 'put-chunk',
      cacheKey: 'absent',
      source: chunkSource('<u2', [1, 4, 6], 5),
      bytes: null,
    })
    const response = await ask({ ...sampling, id: 43, sampling: EVERY_PIXEL })
    expect(response).toMatchObject({ type: 'samples', id: 43, pixelCount: 4 })
    expect(Array.from(response.type === 'samples' ? response.samples : [])).toEqual([
      5, 5, 5, 5,
    ])
  })

  it('shares one decode between requests that arrive while it runs', async () => {
    const zarr = await import('zarrita')
    const opened = vi.spyOn(zarr.open, 'v2')
    const window = { ...CORNER, width: 2, height: 1 }
    const sampling = { startIndex: 0, stride: 1, width: 2, height: 1 }

    const responses = await deliverTogether([
      {
        type: 'put-chunk',
        cacheKey: 'busy',
        source: chunkSource('<u2', [1, 4, 6], 7),
        bytes: null,
      },
      { type: 'sample-tile', id: 1, cacheKey: 'busy', window, sampling },
      { type: 'sample-tile', id: 2, cacheKey: 'busy', window, sampling },
      { type: 'sample-tile', id: 3, cacheKey: 'busy', window, sampling },
    ])

    // None was told the chunk was missing, and the chunk was decoded once.
    expect(responses.map((response) => response.type)).toEqual([
      'samples',
      'samples',
      'samples',
    ])
    expect(opened).toHaveBeenCalledTimes(1)
    opened.mockRestore()
  })

  it('evicts the least recently used chunk when the cache is over its budget', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const { loads, read } = chunkReader(pool)
    // Three chunks of 48 MiB do not fit in the worker's 128 MiB: two do.
    const [a, b, c] = ['a', 'b', 'c'].map((key) => `${key}/0/0,0,0`) as [
      string,
      string,
      string,
    ]

    await read(a, filledSource(48, 1))
    await read(b, filledSource(48, 2))
    // Reading `a` again makes `b` the oldest.
    await read(a, filledSource(48, 1))
    await read(c, filledSource(48, 3))

    // `b` went, and only `b`: the cache was back under budget after that.
    expect(await read(a, filledSource(48, 1))).toEqual([1, 1, 1, 1])
    expect(await read(c, filledSource(48, 3))).toEqual([3, 3, 3, 3])
    expect([loads.get(a), loads.get(c)]).toEqual([1, 1])
    // The pool loaded `b` again when the worker answered a miss, and the
    // reloaded chunk is the right one.
    expect(await read(b, filledSource(48, 2))).toEqual([2, 2, 2, 2])
    expect(loads.get(b)).toBe(2)
  })

  it('keeps a chunk larger than the cache while it is the only one', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const { loads, read } = chunkReader(pool)
    const large = 'large/0/0,0,0'
    const small = 'small/0/0,0,0'

    await read(large, filledSource(144, 4))
    await read(large, filledSource(144, 4))
    expect(loads.get(large)).toBe(1)

    // Another chunk arrives, and the one that does not fit goes.
    await read(small, chunkSource('|u1', [1, 4, 4], 6))
    expect(await read(small, chunkSource('|u1', [1, 4, 4], 6))).toEqual([6, 6, 6, 6])
    expect(loads.get(small)).toBe(1)
    expect(await read(large, filledSource(144, 4))).toEqual([4, 4, 4, 4])
    expect(loads.get(large)).toBe(2)
  })

  it('counts the bytes of a chunk that is put again once', async () => {
    const put = (fillValue: number, mib: number) =>
      worker.postMessage({
        type: 'put-chunk',
        cacheKey: 'again',
        source: filledSource(mib, fillValue),
        bytes: null,
      })
    const sample = (id: number, cacheKey: string) =>
      ask({
        type: 'sample-tile',
        id,
        cacheKey,
        window: CORNER,
        sampling: EVERY_PIXEL,
      })
    const samplesOf = (response: ZarrDecodeResponse) =>
      response.type === 'samples' ? Array.from(response.samples) : response.type

    put(1, 80)
    expect(samplesOf(await sample(1, 'again'))).toEqual([1, 1, 1, 1])
    // The second put replaces the first: later requests get its chunk.
    put(2, 80)
    expect(samplesOf(await sample(2, 'again'))).toEqual([2, 2, 2, 2])

    // 80 MiB held, and 40 MiB more: 120 MiB fit in the 128 MiB. Counting the
    // replaced chunk too would make 200 MiB and evict the one put again.
    worker.postMessage({
      type: 'put-chunk',
      cacheKey: 'other',
      source: filledSource(40, 3),
      bytes: null,
    })
    expect(samplesOf(await sample(3, 'other'))).toEqual([3, 3, 3, 3])
    expect(samplesOf(await sample(4, 'again'))).toEqual([2, 2, 2, 2])
  })

  it('does not count a chunk replaced before its decode finished', async () => {
    const put = (source: ZarrChunkSource): ZarrDecodeRequest => ({
      type: 'put-chunk',
      cacheKey: 'replaced',
      source,
      bytes: null,
    })
    const sample = (id: number, cacheKey: string) =>
      ask({
        type: 'sample-tile',
        id,
        cacheKey,
        window: CORNER,
        sampling: EVERY_PIXEL,
      })

    // Both puts arrive before either decode ends, so the 80 MiB chunk's
    // decode ends for an entry that is no longer in the cache.
    await deliverTogether([
      put(filledSource(80, 1)),
      put(chunkSource('|u1', [1, 4, 4], 5)),
    ])
    worker.postMessage({
      type: 'put-chunk',
      cacheKey: 'next',
      source: filledSource(80, 3),
      bytes: null,
    })
    expect(await sample(1, 'next')).toMatchObject({ type: 'samples' })

    // Counting the 80 MiB that was dropped would make 160 MiB held and evict
    // the small chunk, which is the one that was kept.
    const response = await sample(2, 'replaced')
    expect(response.type).toBe('samples')
    expect(Array.from(response.type === 'samples' ? response.samples : [])).toEqual([
      5, 5, 5, 5,
    ])
  })

  it('keeps a chunk that fails to decode when it evicts others', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const { loads, read } = chunkReader(pool)
    const broken = 'broken/0/0,0,0'
    const brokenSource = chunkSource('<u2', [1, 4, 6], 0, { id: 'no-such-codec' })
    const bytes = Uint8Array.from([1, 2, 3, 4, 5])
    const a = 'a/0/0,0,0'
    const b = 'b/0/0,0,0'

    // The oldest chunk fails, holding no bytes; then two of 80 MiB.
    await expect(read(broken, brokenSource, bytes)).rejects.toThrow(/no-such-codec/)
    await read(a, filledSource(80, 1))
    await read(b, filledSource(80, 2))

    // `a` went to make room, not the chunk that holds nothing: it still
    // answers with its error, and was not loaded again.
    await expect(read(broken, brokenSource, bytes)).rejects.toThrow(/no-such-codec/)
    expect(loads.get(broken)).toBe(1)
    expect(await read(b, filledSource(80, 2))).toEqual([2, 2, 2, 2])
    expect(loads.get(b)).toBe(1)
    expect(await read(a, filledSource(80, 1))).toEqual([1, 1, 1, 1])
    expect(loads.get(a)).toBe(2)
  })

  it('holds a chunk of strings, which has no byte size, through eviction', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const { loads, read } = chunkReader(pool)
    const strings = 'strings/0/0,0,0'
    const stringsSource: ZarrChunkSource = {
      metadataKey: '.zarray',
      metadata: {
        zarr_format: 2,
        shape: [4],
        chunks: [4],
        dtype: '|O',
        compressor: null,
        fill_value: null,
        order: 'C',
        filters: [{ id: 'vlen-utf8' }],
        dimension_separator: '/',
      },
      chunkKey: '0',
      coords: [0],
    }
    const bytes = vlenUtf8Bytes(['a', 'b', 'c', 'd'])

    // Strings decode to a plain array, which has no byteLength to count; a
    // window of it cannot be drawn, but the chunk is cached all the same.
    await expect(read(strings, stringsSource, bytes)).rejects.toThrow(
      /Unsupported OME-Zarr image dtype/,
    )
    await read('a/0/0,0,0', filledSource(80, 1))
    await read('b/0/0,0,0', filledSource(80, 2))

    await expect(read(strings, stringsSource, bytes)).rejects.toThrow(
      /Unsupported OME-Zarr image dtype/,
    )
    expect(loads.get(strings)).toBe(1)
    expect(await read('a/0/0,0,0', filledSource(80, 1))).toEqual([1, 1, 1, 1])
    expect(loads.get('a/0/0,0,0')).toBe(2)
  })

  it('answers a label trace for a chunk that fails to decode with its error', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })

    await expect(
      pool.traceLabels({
        source: chunkSource('<i4', [1, 2, 2], 0, { id: 'no-such-codec' }),
        bytes: Uint8Array.from([1, 2, 3]),
        window: CORNER,
        levelX0: 0,
        levelY0: 0,
        levelWidth: 2,
      }),
    ).rejects.toThrow(/no-such-codec/)
  })

  it('sums the cells of a chunk it is sent', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    // Four rows of four columns holding their own index.
    const values = Uint16Array.from({ length: 16 }, (_value, index) => index)

    const sums = await pool.measureChunk({
      source: chunkSource('<u2', [1, 4, 4]),
      bytes: new Uint8Array(values.buffer),
      window: { ...CORNER, width: 4, height: 4 },
      measure: {
        // A disc of radius 1.2 around the centre takes pixels 5, 6, 9 and 10;
        // one of radius 0.6 in the top right corner takes pixel 3.
        cells: {
          x: Float32Array.of(2, 3.5),
          y: Float32Array.of(2, 0.5),
          radius: Float32Array.of(1.2, 0.6),
        },
        width: 4,
        height: 4,
        threshold: 6,
        yScale: 1,
      },
    })

    expect(Array.from(sums.sum)).toEqual([30, 3])
    expect(Array.from(sums.count)).toEqual([4, 1])
    expect(Array.from(sums.above)).toEqual([3, 0])
  })

  it('leaves the cached chunks alone when it measures one', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const { loads, read } = chunkReader(pool)
    const canvas = 'canvas/0/0,0,0'

    await read(canvas, filledSource(80, 1))
    // A chunk of 80 MiB the store leaves out: measured as its fill value, 3.
    const sums = await pool.measureChunk({
      source: filledSource(80, 3),
      bytes: undefined,
      window: { ...CORNER, width: 4, height: 4 },
      measure: {
        cells: {
          x: Float32Array.of(2),
          y: Float32Array.of(2),
          radius: Float32Array.of(1.2),
        },
        width: 4,
        height: 4,
        threshold: 3,
        yScale: 1,
      },
    })

    expect([Array.from(sums.sum), Array.from(sums.above)]).toEqual([[12], [4]])
    // Kept as well, the two would be 160 MiB and push the canvas's chunk out.
    expect(await read(canvas, filledSource(80, 1))).toEqual([1, 1, 1, 1])
    expect(loads.get(canvas)).toBe(1)
  })

  it('answers a chunk to measure that fails to decode with its error', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })

    await expect(
      pool.measureChunk({
        source: chunkSource('<u2', [1, 4, 4], 0, { id: 'no-such-codec' }),
        bytes: Uint8Array.from([1, 2, 3]),
        window: { ...CORNER, width: 4, height: 4 },
        measure: {
          cells: {
            x: Float32Array.of(2),
            y: Float32Array.of(2),
            radius: Float32Array.of(1),
          },
          width: 4,
          height: 4,
          threshold: 0,
          yScale: 1,
        },
      }),
    ).rejects.toThrow(/no-such-codec/)
  })

  it('runs a codec step and answers an unknown codec with its error', async () => {
    const pool = new ZarrDecodePool({ size: 1, workerFactory: () => worker })
    const meta: ZarrCodecChunkMeta = {
      dataType: 'v2:object',
      shape: [3],
      codecs: [],
      fillValue: null,
    }

    const decoded = await pool.decodeCodec(
      { name: 'numcodecs.gzip', configuration: { level: 1 }, meta },
      new Uint8Array(gzipSync(Uint8Array.from([4, 5, 6]))),
    )
    expect(Array.from(decoded as Uint8Array)).toEqual([4, 5, 6])

    await expect(
      pool.decodeCodec(
        { name: 'numcodecs.unknown', configuration: {}, meta },
        new Uint8Array(1),
      ),
    ).rejects.toThrow('numcodecs.unknown')
  })
})
