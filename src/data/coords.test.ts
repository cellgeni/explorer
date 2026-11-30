import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  dataToImagePixel,
  dataToScreen,
  imagePixelToData,
  imagePixels,
  imagePixelsToMicrometers,
  invertPlacement,
  isAxisAlignedPlacement,
  micrometers,
  micrometersToImagePixels,
  placeFrameBbox,
  placeFramePoint,
  placedBoundsMeetBbox,
  screenPixels,
  screenToData,
  tileBounds,
  tilesForBbox,
  unplaceFrameBbox,
  unplaceFramePoint,
  viewportBbox,
} from './coords'
import type {
  BBox,
  ImageFramePlacement,
  OrthographicViewState,
  TileGrid,
  UnitsDescriptor,
  ViewportSize,
} from './coords'

const xeniumUnits: UnitsDescriptor = {
  dataUnit: 'micrometer',
  imageUnit: 'pixel',
  micrometersPerPixel: micrometers(0.2125),
  origin: 'top-left',
  imageYAxis: 'down',
}

describe('coordinate conversions', () => {
  it('round-trips screen and data coordinates with the POC orthographic transform', () => {
    const viewState: OrthographicViewState = {
      target: [micrometers(100), micrometers(200), 0],
      zoom: 1,
    }
    const viewport: ViewportSize = {
      width: screenPixels(400),
      height: screenPixels(200),
    }
    const dataPoint = { x: micrometers(120), y: micrometers(180) }
    const screenPoint = dataToScreen(dataPoint, viewState, viewport)

    expect(screenPoint).toEqual({ x: screenPixels(240), y: screenPixels(140) })
    expect(screenToData(screenPoint, viewState, viewport)).toEqual(dataPoint)
  })

  it('computes a sorted viewport bbox in data coordinates', () => {
    const viewState: OrthographicViewState = {
      target: [micrometers(100), micrometers(200), 0],
      zoom: 1,
    }
    const viewport: ViewportSize = {
      width: screenPixels(400),
      height: screenPixels(200),
    }

    expect(viewportBbox(viewState, viewport)).toEqual({
      minX: micrometers(0),
      maxX: micrometers(200),
      minY: micrometers(150),
      maxY: micrometers(250),
    })
  })

  it('converts Xenium micrometers to image pixels via dataset units', () => {
    expect(micrometersToImagePixels(micrometers(2.125), xeniumUnits)).toBe(
      imagePixels(10),
    )
    expect(imagePixelsToMicrometers(imagePixels(10), xeniumUnits)).toBe(
      micrometers(2.125),
    )
  })
})

describe('tile math', () => {
  const oneToOneUnits: UnitsDescriptor = {
    dataUnit: 'micrometer',
    imageUnit: 'pixel',
    micrometersPerPixel: micrometers(1),
    origin: 'top-left',
    imageYAxis: 'down',
  }
  const grid: TileGrid = {
    imageWidth: imagePixels(250),
    imageHeight: imagePixels(180),
    tileWidth: imagePixels(100),
    tileHeight: imagePixels(80),
  }

  it('computes clamped tile bounds in data coordinates', () => {
    expect(tileBounds(0, 2, 2, grid, oneToOneUnits)).toEqual({
      minX: micrometers(200),
      maxX: micrometers(250),
      minY: micrometers(160),
      maxY: micrometers(180),
    })
  })

  it('lists tile indices overlapping a bbox', () => {
    const bbox: BBox = {
      minX: micrometers(90),
      maxX: micrometers(210),
      minY: micrometers(70),
      maxY: micrometers(170),
    }

    expect(tilesForBbox(0, bbox, grid, oneToOneUnits)).toEqual([
      { col: 0, row: 0 },
      { col: 1, row: 0 },
      { col: 2, row: 0 },
      { col: 0, row: 1 },
      { col: 1, row: 1 },
      { col: 2, row: 1 },
      { col: 0, row: 2 },
      { col: 1, row: 2 },
      { col: 2, row: 2 },
    ])
  })

  it('lists no tiles for a bbox that misses the image', () => {
    // Left of the image: the grid's column 0 of rows 0 to 2 before 2026-11-16.
    expect(
      tilesForBbox(
        0,
        {
          minX: micrometers(-500),
          maxX: micrometers(-100),
          minY: micrometers(0),
          maxY: micrometers(200),
        },
        grid,
        oneToOneUnits,
      ),
    ).toEqual([])
    // Past the right edge, in the unused part of the last column's tiles,
    // which tileBounds clips to x 200–250: { col: 2, row: 0 } before.
    expect(
      tilesForBbox(
        0,
        {
          minX: micrometers(260),
          maxX: micrometers(280),
          minY: micrometers(0),
          maxY: micrometers(50),
        },
        grid,
        oneToOneUnits,
      ),
    ).toEqual([])
    // Touching the left edge.
    expect(
      tilesForBbox(
        0,
        {
          minX: micrometers(-50),
          maxX: micrometers(0),
          minY: micrometers(0),
          maxY: micrometers(50),
        },
        grid,
        oneToOneUnits,
      ),
    ).toEqual([])
  })

  it('lists the edge tiles a bbox reaches from off the image', () => {
    expect(
      tilesForBbox(
        0,
        {
          minX: micrometers(-500),
          maxX: micrometers(10),
          minY: micrometers(170),
          maxY: micrometers(400),
        },
        grid,
        oneToOneUnits,
      ),
    ).toEqual([{ col: 0, row: 2 }])
    expect(
      tilesForBbox(
        0,
        {
          minX: micrometers(240),
          maxX: micrometers(280),
          minY: micrometers(-50),
          maxY: micrometers(10),
        },
        grid,
        oneToOneUnits,
      ),
    ).toEqual([{ col: 2, row: 0 }])
  })

  it('measures a coarser level without a full-resolution size from its own pixels', () => {
    // Level 1 of the 250 × 180 px grid spans 500 × 360 µm.
    expect(tileBounds(1, 2, 2, grid, oneToOneUnits)).toEqual({
      minX: micrometers(400),
      maxX: micrometers(500),
      minY: micrometers(320),
      maxY: micrometers(360),
    })
    expect(
      tilesForBbox(
        1,
        {
          minX: micrometers(450),
          maxX: micrometers(600),
          minY: micrometers(340),
          maxY: micrometers(400),
        },
        grid,
        oneToOneUnits,
      ),
    ).toEqual([{ col: 2, row: 2 }])
  })
})

describe('image frame placement', () => {
  const frame: BBox = {
    minX: micrometers(0),
    maxX: micrometers(40),
    minY: micrometers(0),
    maxY: micrometers(20),
  }

  it('places a frame bbox flipped or with swapped axes', () => {
    // x' = y + 100, y' = -x + 220: axes swapped, then y flipped.
    const swapped: ImageFramePlacement = {
      a: 0,
      b: 1,
      c: micrometers(100),
      d: -1,
      e: 0,
      f: micrometers(220),
    }
    const flipped: ImageFramePlacement = {
      a: -1,
      b: 0,
      c: micrometers(50),
      d: 0,
      e: 1,
      f: micrometers(0),
    }

    expect(placeFrameBbox(swapped, frame)).toEqual({
      minX: 100,
      maxX: 120,
      minY: 180,
      maxY: 220,
    })
    expect(placeFrameBbox(flipped, frame)).toEqual({
      minX: 10,
      maxX: 50,
      minY: 0,
      maxY: 20,
    })
    expect(unplaceFrameBbox(swapped, placeFrameBbox(swapped, frame))).toEqual(frame)
    expect(unplaceFrameBbox(flipped, placeFrameBbox(flipped, frame))).toEqual(frame)
  })

  describe('of a turned image', () => {
    // A turn with cos 0.8 and sin 0.6 (36.87°), then a translation:
    // x' = 0.8 x - 0.6 y + 100, y' = 0.6 x + 0.8 y + 50.
    const turned: ImageFramePlacement = {
      a: 0.8,
      b: -0.6,
      c: micrometers(100),
      d: 0.6,
      e: 0.8,
      f: micrometers(50),
    }
    // A shear as well: the y axis leans toward x by half its length.
    const sheared: ImageFramePlacement = {
      a: 1,
      b: 0.5,
      c: micrometers(-20),
      d: 0,
      e: 1,
      f: micrometers(30),
    }
    const axisAligned = (a: number, b: number, d: number, e: number) =>
      isAxisAlignedPlacement({ a, b, c: micrometers(0), d, e, f: micrometers(0) })

    it('tells a turn or shear from flips and swaps', () => {
      expect(isAxisAlignedPlacement(turned)).toBe(false)
      expect(isAxisAlignedPlacement(sheared)).toBe(false)
      expect(axisAligned(0, 1, -1, 0)).toBe(true)
      expect(axisAligned(-1, 0, 0, 1)).toBe(true)
      expect(axisAligned(1, 0, 0, 1)).toBe(true)
    })

    it('places the four corners of a frame bbox and bounds them', () => {
      // (0, 0), (40, 0), (0, 20) and (40, 20) land at (100, 50), (132, 74),
      // (88, 66) and (120, 90).
      expect(placeFramePoint(turned, 40, 20)).toEqual({ x: 120, y: 90 })
      expect(placeFrameBbox(turned, frame)).toEqual({
        minX: 88,
        maxX: 132,
        minY: 50,
        maxY: 90,
      })
    })

    it('takes a point back to the frame with the placement’s inverse', () => {
      const inverse = invertPlacement(turned)

      // A turn's inverse is its transpose, which a shear's is not.
      expect(inverse.a).toBeCloseTo(0.8)
      expect(inverse.b).toBeCloseTo(0.6)
      expect(inverse.d).toBeCloseTo(-0.6)
      expect(inverse.e).toBeCloseTo(0.8)
      expect(unplaceFramePoint(turned, 120, 90).x).toBeCloseTo(40)
      expect(unplaceFramePoint(turned, 120, 90).y).toBeCloseTo(20)
      // (25, 50) is at (25 + 0.5 · 50 − 20, 50 + 30).
      expect(unplaceFramePoint(sheared, 30, 80).x).toBeCloseTo(25)
      expect(unplaceFramePoint(sheared, 30, 80).y).toBeCloseTo(50)
    })

    it('refuses an inverse for a placement that collapses the frame', () => {
      expect(() =>
        invertPlacement({
          a: 1,
          b: 2,
          c: micrometers(0),
          d: 2,
          e: 4,
          f: micrometers(0),
        }),
      ).toThrow('cannot be undone')
    })

    it('round-trips points, and the frame bbox around a view holds their frame points', () => {
      const bounded = fc.double({ min: -1e4, max: 1e4, noNaN: true })
      const placements = fc
        .record({
          angle: fc.double({ min: -Math.PI, max: Math.PI, noNaN: true }),
          shear: fc.double({ min: -0.5, max: 0.5, noNaN: true }),
          flip: fc.boolean(),
          c: bounded,
          f: bounded,
        })
        .map(({ angle, shear, flip, c, f }): ImageFramePlacement => ({
          // A turn, a shear along x, and maybe a flip of the y axis.
          a: Math.cos(angle),
          b: (Math.cos(angle) * shear - Math.sin(angle)) * (flip ? -1 : 1),
          c: micrometers(c),
          d: Math.sin(angle),
          e: (Math.sin(angle) * shear + Math.cos(angle)) * (flip ? -1 : 1),
          f: micrometers(f),
        }))

      fc.assert(
        fc.property(placements, bounded, bounded, (placement, x, y) => {
          const placed = placeFramePoint(placement, x, y)
          const back = unplaceFramePoint(placement, placed.x, placed.y)

          expect(back.x).toBeCloseTo(x, 6)
          expect(back.y).toBeCloseTo(y, 6)

          const view: BBox = {
            minX: micrometers(placed.x - 5),
            maxX: micrometers(placed.x + 5),
            minY: micrometers(placed.y - 5),
            maxY: micrometers(placed.y + 5),
          }
          const around = unplaceFrameBbox(placement, view)

          expect(x).toBeGreaterThanOrEqual(around.minX - 1e-6)
          expect(x).toBeLessThanOrEqual(around.maxX + 1e-6)
          expect(y).toBeGreaterThanOrEqual(around.minY - 1e-6)
          expect(y).toBeLessThanOrEqual(around.maxY + 1e-6)
        }),
      )
    })

    it('meets the tiles under a bbox, not those in the corners of its frame bbox', () => {
      // A 45° turn about the origin: x' = (x - y) / √2, y' = (x + y) / √2.
      const diagonal: ImageFramePlacement = {
        a: Math.SQRT1_2,
        b: -Math.SQRT1_2,
        c: micrometers(0),
        d: Math.SQRT1_2,
        e: Math.SQRT1_2,
        f: micrometers(0),
      }
      const tile = (col: number, row: number): BBox => ({
        minX: micrometers(col * 100),
        maxX: micrometers((col + 1) * 100),
        minY: micrometers(row * 100),
        maxY: micrometers((row + 1) * 100),
      })
      // A 100 µm square about frame (550, 550), the middle of tile (5, 5):
      // data (0, 778). In the frame it is a diamond with 71 µm half-diagonals.
      const view: BBox = {
        minX: micrometers(-50),
        maxX: micrometers(50),
        minY: micrometers(728),
        maxY: micrometers(828),
      }

      // The diamond's frame bbox, 479 to 621, reaches tiles 4 to 6 in both
      // directions: nine tiles.
      const around = unplaceFrameBbox(diagonal, view)

      expect([around.minX, around.minY].map(Math.round)).toEqual([479, 479])
      expect([around.maxX, around.maxY].map(Math.round)).toEqual([621, 621])
      const meeting: number[][] = []

      for (let row = 4; row <= 6; row += 1) {
        for (let col = 4; col <= 6; col += 1) {
          if (placedBoundsMeetBbox(diagonal, tile(col, row), view)) {
            meeting.push([col, row])
          }
        }
      }

      // Its corner tiles are 100 µm from its centre along both axes, past the
      // diamond's reach.
      expect(meeting).toEqual([
        [5, 4],
        [4, 5],
        [5, 5],
        [6, 5],
        [5, 6],
      ])
    })

    it('does not count a bbox that only touches a tile', () => {
      // `frame` placed by `turned` reaches furthest right at (132, 74).
      const touching: BBox = {
        minX: micrometers(132),
        maxX: micrometers(200),
        minY: micrometers(0),
        maxY: micrometers(200),
      }

      expect(placedBoundsMeetBbox(turned, frame, touching)).toBe(false)
      expect(
        placedBoundsMeetBbox(turned, frame, { ...touching, minX: micrometers(131.9) }),
      ).toBe(true)
    })
  })
})

describe('image pixel frames', () => {
  it('places pixels by origin, pixel size and placement, and back', () => {
    // Axes swapped, then y flipped: x' = y + 100, y' = -x + 220.
    const frame = {
      originX: 10,
      originY: 20,
      micrometersPerPixelX: 0.5,
      micrometersPerPixelY: 2,
      placement: {
        a: 0,
        b: 1,
        c: micrometers(100),
        d: -1,
        e: 0,
        f: micrometers(220),
      },
    }
    const point = imagePixelToData(frame, 4, 3)

    // Frame point (12, 26).
    expect(point).toEqual({ x: 126, y: 208 })
    expect(dataToImagePixel(frame, point)).toEqual({ x: 4, y: 3 })
    // A turned placement maps pixels to data and back too, with its true
    // inverse: a transpose is the inverse of a flip or a swap only.
    const turned = {
      originX: 0,
      originY: 0,
      micrometersPerPixelX: 2,
      micrometersPerPixelY: 2,
      placement: {
        a: 0.8,
        b: -0.6,
        c: micrometers(100),
        d: 0.6,
        e: 0.8,
        f: micrometers(50),
      },
    }
    // Pixel (10, 5) is frame (20, 10): data (0.8 · 20 − 0.6 · 10 + 100,
    // 0.6 · 20 + 0.8 · 10 + 50).
    const turnedPoint = imagePixelToData(turned, 10, 5)

    expect(turnedPoint.x).toBeCloseTo(110)
    expect(turnedPoint.y).toBeCloseTo(70)
    expect(dataToImagePixel(turned, turnedPoint).x).toBeCloseTo(10)
    expect(dataToImagePixel(turned, turnedPoint).y).toBeCloseTo(5)
    expect(
      dataToImagePixel(
        {
          originX: 0,
          originY: 0,
          micrometersPerPixelX: 0.25,
          micrometersPerPixelY: 0.25,
        },
        { x: micrometers(1), y: micrometers(2) },
      ),
    ).toEqual({ x: 4, y: 8 })
  })
})
