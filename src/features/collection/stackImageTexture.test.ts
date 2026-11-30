import { describe, expect, it, vi } from 'vitest'
import type { MorphologyCanvasChannel } from '../../components/MorphologyCanvas'
import { imagePixels, micrometers, type BBox, type TileIndex } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import { composeStackImage } from './stackImageTexture'

// A 400 × 400 µm image of 100 µm tiles at level 0 (4 × 4 of them) and 200 µm
// tiles at level 1 (2 × 2), each tile 100 pixels.
function fakeLoader(gate?: Promise<void>) {
  const reads: string[] = []
  const size = (level: number) => 100 * 2 ** level
  const loader = {
    url: 'https://example.test/dapi.ome.tif',
    channels: [{ id: 'dapi', name: 'DAPI' }],
    bestLevel: () => 1,
    tilesForBbox: (level: number, bbox: BBox): readonly TileIndex[] => {
      const tiles: TileIndex[] = []
      const count = 4 / 2 ** level
      for (let row = 0; row < count; row += 1) {
        for (let col = 0; col < count; col += 1) {
          if (
            col * size(level) < bbox.maxX &&
            (col + 1) * size(level) > bbox.minX &&
            row * size(level) < bbox.maxY &&
            (row + 1) * size(level) > bbox.minY
          ) {
            tiles.push({ col, row })
          }
        }
      }
      return tiles
    },
    tileBounds: (level: number, col: number, row: number): BBox => ({
      minX: micrometers(col * size(level)),
      maxX: micrometers((col + 1) * size(level)),
      minY: micrometers(row * size(level)),
      maxY: micrometers((row + 1) * size(level)),
    }),
    tileSourceSize: () => ({ width: imagePixels(100), height: imagePixels(100) }),
    loadTile: vi.fn(async (level: number, col: number, row: number) => {
      reads.push(`${level.toString()}:${col.toString()}:${row.toString()}`)
      await gate
      return {
        bitmap: {
          key: `${level}:${col}:${row}`,
          close: vi.fn(),
        } as unknown as ImageBitmap,
        width: 100,
        height: 100,
        lo: 0,
        hi: 255,
      }
    }),
  }

  return { loader: loader as unknown as ImagePyramidLoader, reads }
}

const EXTENT: BBox = {
  minX: micrometers(0),
  maxX: micrometers(400),
  minY: micrometers(0),
  maxY: micrometers(400),
}

function channel(loader: ImagePyramidLoader): MorphologyCanvasChannel {
  return {
    id: 'dapi',
    loader,
    enabled: true,
    color: [0, 0, 255],
    contrast: { lo: 0, hi: 255 },
  }
}

// A canvas that records each image drawn on it, as [x, y, width, height].
function fakeCanvas() {
  const draws: (readonly number[])[] = []
  const context = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingQuality: 'low',
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn((_image: unknown, ...args: number[]) => {
      draws.push(args.slice(-4))
    }),
  }
  const canvas = { width: 0, height: 0, getContext: () => context }

  return { canvas: canvas as unknown as HTMLCanvasElement, draws }
}

describe('composeStackImage', () => {
  it('draws the tiles of the level it is given on a canvas of that level’s size', async () => {
    const { loader, reads } = fakeLoader()
    const { canvas, draws } = fakeCanvas()

    const plane = await composeStackImage(
      { channels: [channel(loader)], flatImage: null, opacity: 1 },
      EXTENT,
      { level: 1, width: 200, height: 200 },
      { signal: new AbortController().signal, createCanvas: () => canvas },
    )

    // The level's own tiles, not those the view's zoom would pick.
    expect(reads.sort()).toEqual(['1:0:0', '1:0:1', '1:1:0', '1:1:1'])
    expect([canvas.width, canvas.height]).toEqual([200, 200])
    // Each of 200 µm is 100 pixels of the canvas, side by side.
    expect(draws.map((draw) => [...draw]).sort()).toEqual([
      [0, 0, 100, 100],
      [0, 100, 100, 100],
      [100, 0, 100, 100],
      [100, 100, 100, 100],
    ])
    expect(plane.image).toBe(canvas)
    expect(plane.level).toEqual({ level: 1, width: 200, height: 200 })
    // Over the image's extent, y negated as the cells' are.
    expect(plane.bounds.map((value) => value + 0)).toEqual([0, -400, 400, 0])
  })

  it('draws a finer level one pixel to a pixel', async () => {
    const { loader, reads } = fakeLoader()
    const { canvas, draws } = fakeCanvas()

    await composeStackImage(
      { channels: [channel(loader)], flatImage: null, opacity: 1 },
      EXTENT,
      { level: 0, width: 400, height: 400 },
      { signal: new AbortController().signal, createCanvas: () => canvas },
    )

    expect(reads).toHaveLength(16)
    expect(draws).toHaveLength(16)
    expect(draws.every(([, , width, height]) => width === 100 && height === 100)).toBe(
      true,
    )
  })

  it('draws a flat image scaled to the canvas, once decoded', async () => {
    const { canvas, draws } = fakeCanvas()
    const image = { width: 2000, height: 1000 } as unknown as HTMLImageElement
    const loadFlatImage = vi.fn(() =>
      Promise.resolve({ image, naturalSize: [2000, 1000] as const }),
    )
    // 2000 × 1000 pixels at 0.5 of full resolution and 0.25 µm each: 1000 ×
    // 500 µm.
    const extent: BBox = {
      minX: micrometers(0),
      maxX: micrometers(1000),
      minY: micrometers(0),
      maxY: micrometers(500),
    }

    const plane = await composeStackImage(
      {
        channels: [],
        flatImage: {
          url: 'https://example.test/hires.png',
          size: [2000, 1000],
          scaleFactor: 0.5,
          micrometersPerPixel: 0.25,
        },
        opacity: 1,
      },
      extent,
      { level: 2, width: 500, height: 250 },
      { signal: new AbortController().signal, createCanvas: () => canvas, loadFlatImage },
    )

    expect(loadFlatImage).toHaveBeenCalledWith('https://example.test/hires.png')
    expect(draws).toEqual([[0, 0, 500, 250]])
    expect(plane.bounds.map((value) => value + 0)).toEqual([0, -500, 1000, 0])
  })

  it('draws one plane at a time, so many sections do not read every image at once', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = fakeLoader(gate)
    const second = fakeLoader()
    const level = { level: 1, width: 200, height: 200 }
    const options = () => ({
      signal: new AbortController().signal,
      createCanvas: () => fakeCanvas().canvas,
    })

    const drawing = [
      composeStackImage(
        { channels: [channel(first.loader)], flatImage: null, opacity: 1 },
        EXTENT,
        level,
        options(),
      ),
      composeStackImage(
        { channels: [channel(second.loader)], flatImage: null, opacity: 1 },
        EXTENT,
        level,
        options(),
      ),
    ]
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(first.reads.length).toBeGreaterThan(0)
    expect(second.reads).toEqual([])

    release()
    await Promise.all(drawing)
    expect(second.reads).toHaveLength(4)
  })

  it('stops, reading nothing, when it is cancelled while it waits its turn', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = fakeLoader(gate)
    const waiting = fakeLoader()
    const level = { level: 1, width: 200, height: 200 }
    const controller = new AbortController()

    const running = composeStackImage(
      { channels: [channel(first.loader)], flatImage: null, opacity: 1 },
      EXTENT,
      level,
      { signal: new AbortController().signal, createCanvas: () => fakeCanvas().canvas },
    )
    const cancelled = composeStackImage(
      { channels: [channel(waiting.loader)], flatImage: null, opacity: 1 },
      EXTENT,
      level,
      { signal: controller.signal, createCanvas: () => fakeCanvas().canvas },
    )
    controller.abort()
    release()

    await running
    await expect(cancelled).rejects.toThrow()
    expect(waiting.reads).toEqual([])
  })
})
