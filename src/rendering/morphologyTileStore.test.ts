import { afterEach, describe, expect, it, vi } from 'vitest'
import { imagePixels, micrometers } from '../data/coords'
import { MorphologyTileStore } from './morphologyTileStore'
import type { MorphologyTileChannelSpec } from './morphologyTileStore'
import type { TileSource } from '../tiff/tileCache'

function spec(key: string, maxTiles = 24): MorphologyTileChannelSpec {
  return {
    key,
    cacheOptions: () => ({ maxTiles, decodeTile: vi.fn() }),
  }
}

describe('morphology tile store (plan 23-D11)', () => {
  it('gives canvases drawing the same channel one cache', () => {
    const store = new MorphologyTileStore()
    const [first] = store.use('a', [spec('dapi')])
    const [second] = store.use('b', [spec('dapi')])

    expect(second?.cache).toBe(first?.cache)
  })

  it('sizes a new channel by the channels it already holds', () => {
    const store = new MorphologyTileStore()
    const held: number[] = []
    const counted = (key: string): MorphologyTileChannelSpec => ({
      key,
      cacheOptions: (heldChannels) => {
        held.push(heldChannels)
        return { maxTiles: 24, decodeTile: vi.fn() }
      },
    })

    store.use('a', [counted('dapi'), counted('cd3')])

    expect(held).toEqual([0, 1])
  })

  it('drops a channel a canvas moves off once no canvas draws it', () => {
    const store = new MorphologyTileStore()
    const [dapi] = store.use('a', [spec('dapi')])
    store.use('b', [spec('dapi')])
    const clear = vi.spyOn(dapi!.cache, 'clear')

    store.use('a', [spec('cd3')])
    expect(clear).not.toHaveBeenCalled()

    store.use('b', [spec('cd3')])
    expect(clear).toHaveBeenCalledOnce()
    expect(store.use('c', [spec('dapi')])[0]?.cache).not.toBe(dapi?.cache)
  })

  it('keeps a channel whose canvases unmount, until another channel set', () => {
    const store = new MorphologyTileStore()
    const [dapi] = store.use('a', [spec('dapi')])
    const clear = vi.spyOn(dapi!.cache, 'clear')

    store.release('a')
    expect(store.use('b', [spec('dapi')])[0]?.cache).toBe(dapi?.cache)

    store.release('b')
    store.use('c', [spec('cd3')])
    expect(clear).toHaveBeenCalledOnce()
  })

  describe('replay (plan 28-D8)', () => {
    // A channel at time point `t`, holding `pixels` of decoded tiles.
    function planeSpec(t: number, group = 'dapi'): MorphologyTileChannelSpec {
      return { ...spec(`${group}#t=${t.toString()}`), replayGroup: group }
    }
    function holding(channel: { readonly cache: unknown } | undefined, pixels: number) {
      vi.spyOn(
        channel!.cache as { readyPixels: () => number },
        'readyPixels',
      ).mockReturnValue(pixels)
      return vi.spyOn(channel!.cache as { clear: () => void }, 'clear')
    }

    it('keeps a played plane for its group, and gives it back', () => {
      const store = new MorphologyTileStore()
      const [first] = store.use('a', [planeSpec(0)], { replayPixels: 100 })
      const clear = holding(first, 60)

      store.use('a', [planeSpec(1)], { replayPixels: 100 })

      expect(clear).not.toHaveBeenCalled()
      expect(store.use('a', [planeSpec(0)], { replayPixels: 100 })[0]).toBe(first)
    })

    it('drops the least recently drawn planes past the limit, closing their tiles', () => {
      const store = new MorphologyTileStore()
      const [first] = store.use('a', [planeSpec(0)], { replayPixels: 100 })
      const firstClear = holding(first, 60)
      const [second] = store.use('a', [planeSpec(1)], { replayPixels: 100 })
      const secondClear = holding(second, 60)

      store.use('a', [planeSpec(2)], { replayPixels: 100 })

      expect(firstClear).toHaveBeenCalledOnce()
      expect(secondClear).not.toHaveBeenCalled()
    })

    it('drops kept planes once no canvas draws their group', () => {
      const store = new MorphologyTileStore()
      const [first] = store.use('a', [planeSpec(0)], { replayPixels: 100 })
      const clear = holding(first, 10)

      store.use('a', [planeSpec(1)], { replayPixels: 100 })
      store.use('a', [planeSpec(1, 'cd3')], { replayPixels: 100 })

      expect(clear).toHaveBeenCalledOnce()
    })

    it('keeps nothing without a limit, and sizes new caches without kept ones', () => {
      const store = new MorphologyTileStore()
      const [first] = store.use('a', [planeSpec(0)])
      const clear = holding(first, 10)
      store.use('a', [planeSpec(1)])

      expect(clear).toHaveBeenCalledOnce()

      const held: number[] = []
      store.use('a', [planeSpec(2)], { replayPixels: 100 })
      store.use(
        'a',
        [
          {
            key: 'dapi#t=3',
            replayGroup: 'dapi',
            cacheOptions: (heldChannels) => {
              held.push(heldChannels)
              return { maxTiles: 24, decodeTile: vi.fn() }
            },
          },
        ],
        { replayPixels: 100 },
      )

      // Time point 2 is kept, and not counted.
      expect(held).toEqual([0])
    })
  })

  it('clears every channel when disposed', () => {
    const store = new MorphologyTileStore()
    const channels = store.use('a', [spec('dapi'), spec('cd3')])
    const clears = channels.map((channel) => vi.spyOn(channel.cache, 'clear'))

    store.dispose()

    for (const clear of clears) expect(clear).toHaveBeenCalledOnce()
  })

  it('decodes a flat image once for its canvases, and keeps the latest only', () => {
    const store = new MorphologyTileStore()
    const first = store.flatImage('https://example.test/hires.png')

    expect(store.flatImage('https://example.test/hires.png')).toBe(first)

    void store.flatImage('https://example.test/other.png')
    expect(store.flatImage('https://example.test/hires.png')).not.toBe(first)
  })

  it('names the address when the browser cannot decode a flat image (EXP-327)', async () => {
    // Chromium's decode() rejects so for a missing, blocked or damaged image.
    class FailingDecodeImage {
      crossOrigin = ''
      src = ''
      decode(): Promise<void> {
        return Promise.reject(new Error('The source image cannot be decoded.'))
      }
    }
    vi.stubGlobal('Image', FailingDecodeImage)

    try {
      await expect(
        new MorphologyTileStore().flatImage('https://example.test/hires.png'),
      ).rejects.toMatchObject({
        name: 'FlatImageLoadError',
        message:
          'Failed to load flat morphology image https://example.test/hires.png: The source image cannot be decoded.',
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('tile decode workers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // One 64 x 64 level of 16 x 16 uncompressed 8-bit tiles.
  const source: TileSource = {
    tileBounds: (_level, col, row) => ({
      minX: micrometers(col * 16),
      maxX: micrometers(col * 16 + 16),
      minY: micrometers(row * 16),
      maxY: micrometers(row * 16 + 16),
    }),
    tileSourceSize: () => ({ width: imagePixels(16), height: imagePixels(16) }),
    fetchTileBytes: async () => new Uint8Array(256),
    tileDecodeOptions: () => ({
      compression: 1,
      bitsPerSample: [8],
      samplesPerPixel: 1,
      tileWidth: 16,
      tileHeight: 16,
    }),
  }

  it('decodes every channel and plane with one pool of workers', async () => {
    let started = 0
    class CountingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: ((event: ErrorEvent) => void) | null = null
      constructor() {
        started += 1
      }
      postMessage(message: { readonly id: number }) {
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              id: message.id,
              ok: true,
              raster: {
                kind: 'samples',
                samples: new Uint8Array(16 * 16),
                width: 16,
                height: 16,
                lo: 0,
                hi: 1,
              },
            },
          } as MessageEvent)
        })
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', CountingWorker)
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8)
    const store = new MorphologyTileStore()
    // As MorphologyCanvas keys a channel: its image, at one plane.
    const draw = async (url: string) => {
      const [held] = store.use('canvas', [
        { key: `dapi:${url}`, cacheOptions: () => ({ maxTiles: 24 }) },
      ])
      const entries = await Promise.all(
        [0, 1, 2, 3].map((col) => held?.cache.request(source, 0, col, 0)),
      )
      expect(entries.every((entry) => entry?.state === 'ready')).toBe(true)
    }

    // Four tiles at once decode in parallel, one worker each.
    await draw('https://example.test/a.ome.zarr#t=0')
    expect(started).toBe(4)

    for (let t = 1; t <= 10; t += 1) {
      await draw(`https://example.test/a.ome.zarr#t=${t.toString()}`)
    }
    await draw('https://example.test/b.ome.tif')
    store.dispose()
    expect(started).toBe(4)
  })
})
