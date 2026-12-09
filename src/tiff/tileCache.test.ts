import { describe, expect, it, vi } from 'vitest'
import { imagePixels, micrometers } from '../data/coords'
import { onTileRasterRelease, type TileRaster } from '../data/tileRaster'
import { TILE_RETRY_DELAYS_MS, TileCache } from './tileCache'
import type { BBox } from '../data/coords'
import type { TileSource } from './tileCache'

const bounds: BBox = {
  minX: micrometers(0),
  maxX: micrometers(10),
  minY: micrometers(0),
  maxY: micrometers(10),
}

class FakeTileSource implements TileSource {
  readonly fetches: string[] = []

  tileBounds(): BBox {
    return bounds
  }

  tileSourceSize() {
    return { width: imagePixels(2), height: imagePixels(1) }
  }

  async fetchTileBytes(level: number, col: number, row: number): Promise<Uint8Array> {
    this.fetches.push(`${level}:${col}:${row}`)
    return new Uint8Array([1, 2, 3])
  }
}

class MetadataTileSource extends FakeTileSource {
  tileDecodeOptions() {
    return {
      bitsPerSample: [8],
      compression: 5,
      planarConfiguration: 1,
      predictor: 1,
      samplesPerPixel: 1,
      tileHeight: 1,
      tileWidth: 2,
    }
  }
}

describe('TileCache', () => {
  it('passes fetch options on, without upcoming tiles it already holds', async () => {
    const source = new FakeTileSource()
    const fetchTileBytes = vi.spyOn(source, 'fetchTileBytes')
    const cache = new TileCache({ decodeTile: readyDecode })
    const onSharedRead = vi.fn()

    await cache.request(source, 0, 1, 0)
    await cache.request(source, 0, 0, 0, undefined, {
      upcoming: [
        { col: 1, row: 0 },
        { col: 2, row: 0 },
      ],
      onSharedRead,
    })

    expect(fetchTileBytes).toHaveBeenLastCalledWith(0, 0, 0, undefined, {
      upcoming: [{ col: 2, row: 0 }],
      onSharedRead,
    })
  })

  it('loads, caches, and returns ready tiles as decoded', async () => {
    const source = new FakeTileSource()
    const raster = samplesRaster(0, 100)
    const decodeTile = vi.fn(async () => raster)
    const cache = new TileCache({ decodeTile })

    await expect(cache.request(source, 0, 1, 2)).resolves.toMatchObject({
      state: 'ready',
    })
    await cache.request(source, 0, 1, 2)

    expect(source.fetches).toEqual(['0:1:2'])
    // Nothing of how the tile is shown reaches the decoder (B1).
    expect(decodeTile).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), {})
    expect(cache.readyTiles(bounds)).toEqual([
      {
        id: '0:1:2',
        level: 0,
        raster,
        bounds,
        sourceWidth: imagePixels(2),
        sourceHeight: imagePixels(1),
      },
    ])
    expect(cache.readyPixels()).toBe(2)
    expect(cache.heldTiles()).toEqual({ tiles: 1, bytes: 4 })
    cache.clear()
    expect(cache.readyPixels()).toBe(0)
  })

  it('forwards loader-specific tile decode metadata to the decoder', async () => {
    const source = new MetadataTileSource()
    const decodeTile = vi.fn(readyDecode)
    const cache = new TileCache({ decodeTile })

    await cache.request(source, 0, 1, 2)

    expect(decodeTile).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), {
      bitsPerSample: [8],
      compression: 5,
      planarConfiguration: 1,
      predictor: 1,
      samplesPerPixel: 1,
      tileHeight: 1,
      tileWidth: 2,
    })
  })

  it('reads a decoded tile from a loader that decodes its own', async () => {
    const raster = samplesRaster(0, 1)
    const decodeTile = vi.fn(readyDecode)
    const signal = new AbortController().signal
    const source = Object.assign(new FakeTileSource(), {
      loadTile: vi.fn(async () => raster),
    })
    const cache = new TileCache({ decodeTile })

    await cache.request(source, 3, 1, 2, signal)

    expect(source.loadTile).toHaveBeenCalledWith(3, 1, 2, signal)
    expect(decodeTile).not.toHaveBeenCalled()
    expect(cache.get(3, 1, 2)).toMatchObject({ state: 'ready', raster })
  })

  it('releases its rasters when cleared, and decodes again after', async () => {
    const source = new FakeTileSource()
    const first = bitmapRaster()
    const rasters: TileRaster[] = [first, samplesRaster(0, 1)]
    const decodeTile = vi.fn(async () => {
      const raster = rasters.shift()
      if (raster === undefined) throw new Error('No test raster available.')
      return raster
    })
    const cache = new TileCache({ decodeTile })

    await cache.request(source, 0, 0, 0)
    const released = await releasedDuring(async () => {
      cache.clear()
    })
    await cache.request(source, 0, 0, 0)

    expect(released).toEqual([first])
    expect(first.bitmap.close).toHaveBeenCalledOnce()
    expect(decodeTile).toHaveBeenCalledTimes(2)
  })

  it('decodes tiles requested together at once, in the first decoded tile window', async () => {
    const source = new FakeTileSource()
    const decodes: ((raster: TileRaster) => void)[] = []
    const decodeTile = vi.fn(
      () =>
        new Promise<TileRaster>((resolve) => {
          decodes.push(resolve)
        }),
    )
    const cache = new TileCache({ decodeTile })

    // A single-level image's first view: the tiles load together, and stay
    // in the cache for every later zoom.
    const requests = [
      cache.request(source, 0, 0, 0),
      cache.request(source, 0, 1, 0),
      cache.request(source, 0, 0, 1),
    ]
    // A decode needs no window, so none waits for another's.
    await vi.waitFor(() => {
      expect(decodes).toHaveLength(3)
    })
    expect(cache.autoWindow).toBeUndefined()

    decodes[1]?.(samplesRaster(0, 60_000))
    decodes[0]?.(samplesRaster(0, 30_000))
    decodes[2]?.(samplesRaster(5, 10))

    await expect(Promise.all(requests)).resolves.toEqual([
      expect.objectContaining({ state: 'ready' }),
      expect.objectContaining({ state: 'ready' }),
      expect.objectContaining({ state: 'ready' }),
    ])
    // Every tile is drawn in the first tile's window, rather than each in
    // its own (a tile without the image's bright lines drew twice as bright).
    expect(cache.autoWindow).toEqual({ lo: 0, hi: 60_000 })
  })

  it('takes its window from a tile of samples only, and forgets it when cleared', async () => {
    const source = new FakeTileSource()
    const rasters: TileRaster[] = [
      bitmapRaster(),
      { kind: 'empty', width: 2, height: 1 },
      samplesRaster(10, 20),
    ]
    const cache = new TileCache({
      decodeTile: async () => {
        const raster = rasters.shift()
        if (raster === undefined) throw new Error('No test raster available.')
        return raster
      },
    })

    await cache.request(source, 0, 0, 0)
    await cache.request(source, 0, 1, 0)
    expect(cache.autoWindow).toBeUndefined()

    await cache.request(source, 0, 2, 0)
    expect(cache.autoWindow).toEqual({ lo: 10, hi: 20 })

    cache.clear()
    expect(cache.autoWindow).toBeUndefined()
  })

  // provisionalContrast: a first tile of background must not set the window
  // the tissue tiles after it are drawn in.
  it('widens the loaded tiles window as tiles of samples are decoded', async () => {
    const source = new FakeTileSource()
    const rasters: TileRaster[] = [
      samplesRaster(100, 140),
      bitmapRaster(),
      samplesRaster(120, 9_000),
      samplesRaster(0, 600),
      samplesRaster(50, 700),
    ]
    const cache = new TileCache({
      decodeTile: async () => {
        const raster = rasters.shift()
        if (raster === undefined) throw new Error('No test raster available.')
        return raster
      },
    })

    expect(cache.loadedWindow).toBeUndefined()
    await cache.request(source, 0, 0, 0)
    expect(cache.loadedWindow).toEqual({ lo: 100, hi: 140 })
    await cache.request(source, 0, 1, 0)
    await cache.request(source, 0, 2, 0)
    expect(cache.loadedWindow).toEqual({ lo: 100, hi: 9_000 })
    await cache.request(source, 0, 3, 0)
    await cache.request(source, 0, 4, 0)
    expect(cache.loadedWindow).toEqual({ lo: 0, hi: 9_000 })
    // The first tile's window stays the window of a channel without one.
    expect(cache.autoWindow).toEqual({ lo: 100, hi: 140 })

    cache.clear()
    expect(cache.loadedWindow).toBeUndefined()
  })

  it('lets the next tile set the window when the first decode fails', async () => {
    const source = new FakeTileSource()
    let failFirst: (error: Error) => void = () => {}
    let decodes = 0
    const decodeTile = vi.fn(() => {
      decodes += 1

      return decodes === 1
        ? new Promise<never>((_resolve, reject) => {
            failFirst = reject
          })
        : Promise.resolve(samplesRaster(10, 20))
    })
    const cache = new TileCache({ decodeTile })

    const first = cache.request(source, 0, 0, 0)
    const second = cache.request(source, 0, 1, 0)
    await expect(second).resolves.toMatchObject({ state: 'ready' })
    failFirst(new Error('decode failed'))

    await expect(first).resolves.toMatchObject({ state: 'error' })
    expect(cache.autoWindow).toEqual({ lo: 10, hi: 20 })
  })

  it('filters ready tiles by active pyramid level', async () => {
    const source = new FakeTileSource()
    const lowLevel = samplesRaster(0, 1)
    const highLevel = samplesRaster(0, 1)
    const rasters = [lowLevel, highLevel]
    const cache = new TileCache({
      decodeTile: async () => {
        const raster = rasters.shift()
        if (raster === undefined) throw new Error('No test raster available.')
        return raster
      },
    })

    await cache.request(source, 4, 0, 0)
    await cache.request(source, 2, 0, 0)

    expect(cache.readyTiles(bounds, 2)).toEqual([
      expect.objectContaining({ id: '2:0:0', level: 2, raster: highLevel }),
    ])
    expect(cache.readyTiles(bounds, 4)).toEqual([
      expect.objectContaining({ id: '4:0:0', level: 4, raster: lowLevel }),
    ])
  })

  it('evicts and releases the least recently used ready tiles', async () => {
    const source = new FakeTileSource()
    const first = bitmapRaster()
    const second = bitmapRaster()
    const rasters: TileRaster[] = [first, second]
    const cache = new TileCache({
      maxTiles: 1,
      decodeTile: async () => {
        const raster = rasters.shift()
        if (raster === undefined) throw new Error('No test raster available.')
        return raster
      },
    })

    const released = await releasedDuring(async () => {
      await cache.request(source, 0, 0, 0)
      await cache.request(source, 0, 1, 0)
    })

    expect(released).toEqual([first])
    expect(first.bitmap.close).toHaveBeenCalledTimes(1)
    expect(second.bitmap.close).not.toHaveBeenCalled()
  })

  it('reports a tile load error through the cache callback once its retries are spent', async () => {
    vi.useFakeTimers()
    try {
      const source = new FakeTileSource()
      const onError = vi.fn()
      const cache = new TileCache({
        decodeTile: async () => {
          throw new Error('decode failed')
        },
        onError,
      })

      for (const delay of TILE_RETRY_DELAYS_MS) {
        await expect(cache.request(source, 0, 1, 2)).resolves.toMatchObject({
          state: 'error',
          error: new Error('decode failed'),
          retryAt: Date.now() + delay,
        })
        expect(onError).not.toHaveBeenCalled()
        vi.advanceTimersByTime(delay)
      }

      const last = await cache.request(source, 0, 1, 2)
      expect(last).toMatchObject({ state: 'error', failures: 4 })
      expect(last).not.toHaveProperty('retryAt')
      expect(onError).toHaveBeenCalledOnce()
      expect(onError.mock.calls[0]?.[0].message).toBe('decode failed')

      // Spent: later requests keep the error and read nothing.
      vi.advanceTimersByTime(60_000)
      await expect(cache.request(source, 0, 1, 2)).resolves.toBe(last)
      expect(source.fetches).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads a failed tile again once its back-off has passed (EXP-296)', async () => {
    vi.useFakeTimers()
    try {
      const source = new FlakyTileSource(1)
      const onError = vi.fn()
      const cache = new TileCache({ decodeTile: readyDecode, onError })

      const failed = await cache.request(source, 0, 0, 0)
      expect(failed).toMatchObject({ state: 'error', failures: 1 })

      // Within the back-off the error stands and nothing is read.
      vi.advanceTimersByTime((TILE_RETRY_DELAYS_MS[0] ?? 0) - 1)
      await expect(cache.request(source, 0, 0, 0)).resolves.toBe(failed)
      expect(source.reads).toBe(1)

      vi.advanceTimersByTime(1)
      await expect(cache.request(source, 0, 0, 0)).resolves.toMatchObject({
        state: 'ready',
      })
      expect(source.reads).toBe(2)
      expect(onError).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  // a11y-ui review ISS-130: a slow read is not evicted by the reads that
  // finish around it, so it is not thrown away when it comes.
  it('keeps a tile still being read, and evicts the others around it', async () => {
    let finishRead: (bytes: Uint8Array) => void = () => {}
    const source = new FakeTileSource()
    source.fetchTileBytes = (level, col, row) => {
      source.fetches.push(`${level}:${col}:${row}`)
      return level === 0 && col === 0
        ? new Promise((resolve) => {
            finishRead = resolve
          })
        : Promise.resolve(new Uint8Array([1, 2, 3]))
    }
    const cache = new TileCache({ maxTiles: 2, decodeTile: readyDecode })

    const slow = cache.request(source, 0, 0, 0)
    for (let col = 1; col <= 4; col += 1) await cache.request(source, 0, col, 0)
    expect(cache.get(0, 0, 0)).toMatchObject({ state: 'loading' })
    expect(cache.get(0, 1, 0)).toBeUndefined()
    expect(cache.get(0, 4, 0)).toMatchObject({ state: 'ready' })

    finishRead(new Uint8Array([1, 2, 3]))
    await expect(slow).resolves.toMatchObject({ state: 'ready' })
    expect(cache.get(0, 0, 0)).toMatchObject({ state: 'ready' })
    expect(cache.heldTiles().tiles).toBe(2)
  })

  // A fetch can fail with a network error rather than an abort once it is
  // cancelled (Chromium does for Responses built from a stream).
  it.each([
    ['an abort', abortError],
    ['a network error', () => new TypeError('Failed to fetch')],
  ])(
    'drops aborted loading tiles that fail with %s without reporting a cache error',
    async (_, cancelError) => {
      const source = new AbortableTileSource(cancelError)
      const onError = vi.fn()
      const cache = new TileCache({ onError })
      const abortController = new AbortController()
      const promise = cache.request(source, 0, 1, 2, abortController.signal)

      expect(cache.get(0, 1, 2)).toMatchObject({ state: 'loading' })

      abortController.abort()

      await expect(promise).resolves.toMatchObject({
        state: 'error',
        error: expect.objectContaining({ name: 'AbortError' }),
      })
      expect(cache.get(0, 1, 2)).toBeUndefined()
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it('releases a decoded tile when it is aborted after decode', async () => {
    const source = new FakeTileSource()
    const raster = bitmapRaster()
    const abortController = new AbortController()
    const cache = new TileCache({
      decodeTile: async () => {
        abortController.abort()
        return raster
      },
    })

    const released = await releasedDuring(async () => {
      await expect(
        cache.request(source, 0, 1, 2, abortController.signal),
      ).resolves.toMatchObject({
        state: 'error',
        error: expect.objectContaining({ name: 'AbortError' }),
      })
    })

    expect(released).toEqual([raster])
    expect(raster.bitmap.close).toHaveBeenCalledOnce()
    expect(cache.get(0, 1, 2)).toBeUndefined()
  })
})

// Fails its first `failures` reads with a network error.
class FlakyTileSource extends FakeTileSource {
  reads = 0

  constructor(private readonly failures: number) {
    super()
  }

  override async fetchTileBytes(level: number, col: number, row: number) {
    this.reads += 1
    if (this.reads <= this.failures) throw new TypeError('Failed to fetch')
    return super.fetchTileBytes(level, col, row)
  }
}

async function readyDecode(): Promise<TileRaster> {
  return samplesRaster(0, 1)
}

// A decoded tile of 2 x 1 samples whose own window is lo to hi.
function samplesRaster(lo: number, hi: number): TileRaster {
  return { kind: 'samples', samples: new Uint16Array(2), width: 2, height: 1, lo, hi }
}

function bitmapRaster(): TileRaster & { readonly kind: 'bitmap' } {
  return {
    kind: 'bitmap',
    bitmap: { close: vi.fn() } as unknown as ImageBitmap,
    width: 2,
    height: 1,
  }
}

// The rasters released while `run` runs.
async function releasedDuring(run: () => Promise<void>): Promise<TileRaster[]> {
  const released: TileRaster[] = []
  const stop = onTileRasterRelease((raster) => released.push(raster))

  try {
    await run()
  } finally {
    stop()
  }

  return released
}

class AbortableTileSource extends FakeTileSource {
  constructor(private readonly cancelError: () => Error = abortError) {
    super()
  }

  override async fetchTileBytes(
    _level: number,
    _col: number,
    _row: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError())
        return
      }

      const timeout = window.setTimeout(() => resolve(new Uint8Array([1, 2, 3])), 10_000)

      signal?.addEventListener(
        'abort',
        () => {
          window.clearTimeout(timeout)
          reject(this.cancelError())
        },
        { once: true },
      )
    })
  }
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}
