import { describe, expect, it, vi } from 'vitest'
import {
  dataToScreen,
  imagePixels,
  micrometers,
  placeFramePoint,
  screenPixels,
  type ImageFramePlacement,
} from '../data/coords'
import {
  drawMorphologyTileChannels,
  drawFlatImage,
  morphologyViewportBbox,
  selectCenteredTiles,
  tileSmoothingQuality,
} from './morphologyCanvas'
import type { TileRaster } from '../data/tileRaster'
import type { ReadyTile } from '../tiff/tileCache'
import type { OverviewViewState } from './deckLayers'
import type { MorphologyChannelTileBatch } from './morphologyTiles'

const viewState: OverviewViewState = {
  target: [100, -200, 0],
  zoom: 0,
  minZoom: -10,
  maxZoom: 10,
}

describe('morphology canvas projection', () => {
  it('converts deck.gl viewport state into raw Xenium image coordinates', () => {
    expect(morphologyViewportBbox(viewState, { width: 200, height: 100 })).toEqual({
      minX: micrometers(0),
      maxX: micrometers(200),
      minY: micrometers(150),
      maxY: micrometers(250),
    })
  })

  it('draws raw image tiles in the negated deck.gl y coordinate space', () => {
    const image = {} as ImageBitmap
    const drawImage = vi.fn()
    const context = {
      clearRect: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D
    const tile: ReadyTile = {
      id: '0:0:0',
      level: 0,
      raster: bitmapRaster(image),
      bounds: {
        minX: micrometers(80),
        maxX: micrometers(120),
        minY: micrometers(180),
        maxY: micrometers(220),
      },
      sourceWidth: imagePixels(40),
      sourceHeight: imagePixels(40),
    }

    drawMorphologyTileChannels(context, [white([tile])], viewState, {
      width: 200,
      height: 100,
    })

    expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 40, 40, 80, 30, 40, 40)
  })

  it('draws a placed tile with its axes swapped and flipped', () => {
    const image = {} as ImageBitmap
    const calls: unknown[][] = []
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push([name, ...args])
      }
    const context = {
      clearRect: vi.fn(),
      drawImage: record('drawImage'),
      save: record('save'),
      restore: record('restore'),
      translate: record('translate'),
      transform: record('transform'),
    } as unknown as CanvasRenderingContext2D
    const tile: ReadyTile = {
      id: '0:0:0',
      level: 0,
      raster: bitmapRaster(image),
      // A 40 x 20 frame bbox, placed at x 100-120, y 180-220.
      bounds: {
        minX: micrometers(0),
        maxX: micrometers(40),
        minY: micrometers(0),
        maxY: micrometers(20),
      },
      sourceWidth: imagePixels(40),
      sourceHeight: imagePixels(20),
    }

    drawMorphologyTileChannels(
      context,
      [
        {
          color: [255, 255, 255],
          opacity: 1,
          alphaFromIntensity: true,
          tiles: [tile],
          placement: {
            a: 0,
            b: 1,
            c: micrometers(100),
            d: -1,
            e: 0,
            f: micrometers(220),
          },
        },
      ],
      viewState,
      { width: 200, height: 100 },
    )

    // The tile's top-left source pixel lands at the target's bottom-left
    // corner (100, 70): (-20, -10) turned by [0 1; -1 0] is (-10, 20).
    expect(calls).toEqual([
      ['save'],
      ['translate', 110, 50],
      ['transform', 0, -1, 1, 0, 0, 0],
      ['drawImage', image, 0, 0, 40, 20, -20, -10, 40, 20],
      ['restore'],
    ])
  })

  describe('of a turned image', () => {
    // A turn with cos 0.8 and sin 0.6, then a translation to (100, 150).
    const turned: ImageFramePlacement = {
      a: 0.8,
      b: -0.6,
      c: micrometers(100),
      d: 0.6,
      e: 0.8,
      f: micrometers(150),
    }
    const frameTile = (
      minX: number,
      minY: number,
      maxX = minX + 40,
      maxY = minY + 20,
    ): ReadyTile => ({
      id: '0:0:0',
      level: 0,
      raster: bitmapRaster({} as ImageBitmap),
      bounds: {
        minX: micrometers(minX),
        maxX: micrometers(maxX),
        minY: micrometers(minY),
        maxY: micrometers(maxY),
      },
      sourceWidth: imagePixels(maxX - minX),
      sourceHeight: imagePixels(maxY - minY),
    })
    // The context's calls, with the colour a batch is drawn in saying whether
    // tiles are drawn over each other: white is source-over, others add.
    function recordingContext() {
      const calls: unknown[][] = []
      const record =
        (name: string) =>
        (...args: unknown[]) => {
          calls.push([name, ...args])
        }
      const context = {
        clearRect: vi.fn(),
        drawImage: record('drawImage'),
        save: record('save'),
        restore: record('restore'),
        transform: record('transform'),
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
      } as unknown as CanvasRenderingContext2D

      return { calls, context }
    }
    const batch = (
      tile: ReadyTile,
      options: {
        readonly color?: readonly [number, number, number]
        opacity?: number
      } = {},
    ) => ({
      color: options.color ?? ([255, 0, 0] as const),
      opacity: options.opacity ?? 1,
      alphaFromIntensity: true,
      tiles: [tile],
      placement: turned,
    })

    it('draws a tile through one transform from its own corner', () => {
      const { calls, context } = recordingContext()

      drawMorphologyTileChannels(context, [batch(frameTile(0, 0))], viewState, {
        width: 200,
        height: 100,
      })

      // The view is x 0-200 and y 150-250 at 1 screen px per µm, so a data
      // point (x, y) is at screen (x, y - 150). The tile's corner (0, 0) is
      // data (100, 150): screen (100, 0). The frame's x axis runs along
      // (0.8, 0.6) and its y axis along (-0.6, 0.8).
      expect(calls).toEqual([
        ['save'],
        ['transform', 0.8, 0.6, -0.6, 0.8, 100, 0],
        ['drawImage', expect.anything(), 0, 0, 40, 20, 0, 0, 40, 20],
        ['restore'],
      ])
    })

    it('lands the tile’s corners where the placement and the view put them', () => {
      const { calls, context } = recordingContext()
      const view: OverviewViewState = {
        target: [143.7, -212.3, 0],
        zoom: 1.4,
        minZoom: -10,
        maxZoom: 10,
      }
      const viewport = { width: 300, height: 200 }
      const tile = frameTile(30, 10, 94, 70)

      drawMorphologyTileChannels(context, [batch(tile)], view, viewport)

      const transform = calls.find(([name]) => name === 'transform')?.slice(1) as number[]
      const draw = calls.find(([name]) => name === 'drawImage')?.slice(6) as number[]
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = transform
      const [x = 0, y = 0, width = 0, height = 0] = draw
      // A point of the drawn rectangle on the canvas.
      const onCanvas = (px: number, py: number) => ({
        x: a * px + c * py + e,
        y: b * px + d * py + f,
      })
      // The same frame point placed in the dataset and projected by the view;
      // deck.gl's y is the dataset's negated.
      const projected = (frameX: number, frameY: number) => {
        const placed = placeFramePoint(turned, frameX, frameY)

        return dataToScreen(
          { x: placed.x, y: micrometers(-placed.y) },
          {
            target: [micrometers(view.target[0]), micrometers(view.target[1]), 0],
            zoom: view.zoom,
          },
          { width: screenPixels(viewport.width), height: screenPixels(viewport.height) },
        )
      }

      // The rectangle is in the tile's own frame, from its corner.
      expect([x, y, width, height]).toEqual([0, 0, 64, 60])
      for (const [px, py, frameX, frameY] of [
        [0, 0, 30, 10],
        [64, 0, 94, 10],
        [0, 60, 30, 70],
        [64, 60, 94, 70],
      ] as const) {
        expect(onCanvas(px, py).x).toBeCloseTo(projected(frameX, frameY).x, 6)
        expect(onCanvas(px, py).y).toBeCloseTo(projected(frameX, frameY).y, 6)
      }
    })

    it('reaches half a pixel past its edges only where opaque tiles are drawn over each other', () => {
      const opaque = recordingContext()
      const translucent = recordingContext()
      const white = [255, 255, 255] as const
      const size = { width: 200, height: 100 }

      drawMorphologyTileChannels(
        opaque.context,
        [batch(frameTile(0, 0), { color: white })],
        viewState,
        size,
      )
      drawMorphologyTileChannels(
        translucent.context,
        [batch(frameTile(0, 0), { color: white, opacity: 0.5 })],
        viewState,
        size,
      )

      // At 1 px per µm and one device pixel per CSS pixel.
      expect(opaque.calls[2]).toEqual([
        'drawImage',
        expect.anything(),
        0,
        0,
        40,
        20,
        -0.5,
        -0.5,
        41,
        21,
      ])
      expect(translucent.calls[2]).toEqual([
        'drawImage',
        expect.anything(),
        0,
        0,
        40,
        20,
        0,
        0,
        40,
        20,
      ])
    })

    it('skips a tile that lies wholly off the canvas', () => {
      const { calls, context } = recordingContext()

      // Frame (1000, 1000) is data (500, 1550), far below the view.
      drawMorphologyTileChannels(context, [batch(frameTile(1000, 1000))], viewState, {
        width: 200,
        height: 100,
      })

      expect(calls).toEqual([])
    })

    it('draws a tile that crosses the edge of the canvas', () => {
      const { calls, context } = recordingContext()

      // The tile's corners are data (84, 138), (116, 162), (72, 154) and
      // (104, 178): it starts above the view's top edge, y = 150.
      drawMorphologyTileChannels(context, [batch(frameTile(-20, 0))], viewState, {
        width: 200,
        height: 100,
      })

      expect(calls.map(([name]) => name)).toEqual([
        'save',
        'transform',
        'drawImage',
        'restore',
      ])
    })
  })

  it('snaps tile edges to whole pixels so neighbouring tiles meet', () => {
    const drawImage = vi.fn()
    const context = {
      clearRect: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D
    const tile = (col: number): ReadyTile => ({
      id: `0:${col}:0`,
      level: 0,
      raster: bitmapRaster({} as ImageBitmap),
      bounds: {
        minX: micrometers(col * 10),
        maxX: micrometers((col + 1) * 10),
        minY: micrometers(0),
        maxY: micrometers(10),
      },
      sourceWidth: imagePixels(10),
      sourceHeight: imagePixels(10),
    })

    drawMorphologyTileChannels(
      context,
      [white([tile(0), tile(1)])],
      { target: [10.3, -5, 0], zoom: Math.log2(1.37), minZoom: -10, maxZoom: 10 },
      { width: 100, height: 100 },
    )

    const [first, second] = drawImage.mock.calls.map((call) => call.slice(5) as number[])
    expect(first?.every(Number.isInteger)).toBe(true)
    expect(second?.every(Number.isInteger)).toBe(true)
    expect((first?.[0] ?? 0) + (first?.[2] ?? 0)).toBe(second?.[0])
  })

  it('crops padded partial tiles to their real source dimensions', () => {
    const image = {} as ImageBitmap
    const drawImage = vi.fn()
    const context = {
      clearRect: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D
    const tile: ReadyTile = {
      id: '8:0:0',
      level: 8,
      raster: bitmapRaster(image),
      bounds: {
        minX: micrometers(0),
        maxX: micrometers(10900),
        minY: micrometers(0),
        maxY: micrometers(18700),
      },
      sourceWidth: imagePixels(200),
      sourceHeight: imagePixels(345),
    }

    drawMorphologyTileChannels(
      context,
      [white([tile])],
      {
        target: [5450, -9350, 0],
        zoom: -5,
        minZoom: -10,
        maxZoom: 10,
      },
      { width: 400, height: 700 },
    )

    expect(drawImage).toHaveBeenCalledWith(
      image,
      0,
      0,
      200,
      345,
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    )
  })

  it('filters tiles drawn at under half their size through mipmaps', () => {
    const qualities: ImageSmoothingQuality[] = []
    const context = {
      clearRect: vi.fn(),
      imageSmoothingQuality: 'low',
      drawImage: vi.fn(function (this: CanvasRenderingContext2D) {
        qualities.push(this.imageSmoothingQuality)
      }),
    } as unknown as CanvasRenderingContext2D
    // A single-level image's 256 px tile in the minimap (about 7 px), then
    // one at the main view's scale.
    const tile = (maxX: number): ReadyTile => ({
      id: `0:0:${maxX}`,
      level: 0,
      raster: bitmapRaster({} as ImageBitmap),
      bounds: {
        minX: micrometers(0),
        maxX: micrometers(maxX),
        minY: micrometers(0),
        maxY: micrometers(maxX),
      },
      sourceWidth: imagePixels(256),
      sourceHeight: imagePixels(256),
    })

    drawMorphologyTileChannels(context, [white([tile(7), tile(200)])], viewState, {
      width: 200,
      height: 100,
    })

    expect(qualities).toEqual(['high', 'low'])
  })

  it('counts device pixels when choosing tile smoothing', () => {
    const tile = { sourceWidth: imagePixels(256), sourceHeight: imagePixels(256) }

    expect(tileSmoothingQuality(tile, { width: 256, height: 256 })).toBe('low')
    expect(tileSmoothingQuality(tile, { width: 129, height: 129 })).toBe('low')
    expect(tileSmoothingQuality(tile, { width: 256, height: 127 })).toBe('high')
    expect(tileSmoothingQuality(tile, { width: 65, height: 65 }, 2)).toBe('low')
    expect(tileSmoothingQuality(tile, { width: 63, height: 63 }, 2)).toBe('high')
  })

  it('draws flat downsampled images in full-resolution micrometer coordinates', () => {
    const image = {} as CanvasImageSource
    const drawImage = vi.fn()
    const context = {
      clearRect: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D

    drawFlatImage(
      context,
      {
        image,
        size: [200, 100],
        scaleFactor: 0.5,
        micrometersPerPixel: 1,
      },
      {
        target: [100, -100, 0],
        zoom: 0,
        minZoom: -10,
        maxZoom: 10,
      },
      { width: 200, height: 200 },
    )

    expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 200, 100, 0, 0, 400, 200)
  })

  it('selects center-nearest tiles before viewport edge tiles', () => {
    const tiles = [0, 1, 2, 3, 4].map((col) => ({ col, row: 0 }))
    const selected = selectCenteredTiles(
      tiles,
      3,
      {
        minX: micrometers(0),
        maxX: micrometers(50),
        minY: micrometers(0),
        maxY: micrometers(10),
      },
      (tile) => ({
        minX: micrometers(tile.col * 10),
        maxX: micrometers((tile.col + 1) * 10),
        minY: micrometers(0),
        maxY: micrometers(10),
      }),
    )

    expect(selected).toEqual([
      { col: 2, row: 0 },
      { col: 1, row: 0 },
      { col: 3, row: 0 },
    ])
  })

  it('keeps all selected tiles center-prioritized even when under the cap', () => {
    const tiles = [0, 1, 2].map((col) => ({ col, row: 0 }))

    expect(
      selectCenteredTiles(
        tiles,
        3,
        {
          minX: micrometers(0),
          maxX: micrometers(30),
          minY: micrometers(0),
          maxY: micrometers(10),
        },
        (tile) => ({
          minX: micrometers(tile.col * 10),
          maxX: micrometers((tile.col + 1) * 10),
          minY: micrometers(0),
          maxY: micrometers(10),
        }),
      ),
    ).toEqual([
      { col: 1, row: 0 },
      { col: 0, row: 0 },
      { col: 2, row: 0 },
    ])
  })
})

function bitmapRaster(bitmap: ImageBitmap): TileRaster {
  return { kind: 'bitmap', bitmap, width: 1, height: 1 }
}

// One white channel's tiles, as an RGB image draws.
function white(tiles: readonly ReadyTile[]): MorphologyChannelTileBatch {
  return { color: [255, 255, 255], opacity: 1, alphaFromIntensity: true, tiles }
}
