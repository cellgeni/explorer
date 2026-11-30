import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  imagePixels,
  invertPlacement,
  micrometers,
  tilesForBboxOnAxes,
  unplaceFrameBbox,
  type BBox,
  type ImageFramePlacement,
} from './coords'
import {
  imagePlaneFromKey,
  imagePlaneKey,
  placedImageExtent,
  tilesForDataBbox,
  type ImagePyramidLoader,
} from './imagePyramid'

describe('imagePlaneKey', () => {
  it('names a plane by its z plane and time point, and a stage position after them', () => {
    expect(imagePlaneKey({ z: 3 })).toBe('3:')
    expect(imagePlaneKey({ t: 4 })).toBe(':4')
    expect(imagePlaneKey({ t: 4, p: 9 })).toBe(':4:9')
    expect(imagePlaneKey({ z: 0, t: 1, p: 0 })).toBe('0:1:0')
  })

  it('reads the planes it names', () => {
    for (const plane of [{ z: 3 }, { t: 4 }, { t: 4, p: 9 }, { z: 0, t: 1, p: 0 }, {}]) {
      expect(imagePlaneFromKey(imagePlaneKey(plane))).toEqual(plane)
    }
  })
})

describe('tiles and extent of an image placed in the dataset', () => {
  // A 1,000 × 1,000 µm frame in a 10 × 10 grid of 100 µm tiles, as a loader
  // with 1 µm pixels and 100 px tiles reports it.
  const axis = {
    origin: 0,
    imageExtent: 1000,
    micrometersPerPixel: 1,
    tileSize: 100,
    tileCount: 10,
  }
  const gridLoader = (
    placement?: ImageFramePlacement,
  ): Pick<
    ImagePyramidLoader,
    'placement' | 'tilesForBbox' | 'tileBounds' | 'units' | 'imageWidth' | 'imageHeight'
  > => ({
    ...(placement === undefined ? {} : { placement }),
    units: {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(1),
      origin: 'top-left',
      imageYAxis: 'down',
    },
    imageWidth: imagePixels(1000),
    imageHeight: imagePixels(1000),
    tilesForBbox: (_level, bbox) => tilesForBboxOnAxes(bbox, axis, axis),
    tileBounds: (_level, col, row) => ({
      minX: micrometers(col * 100),
      maxX: micrometers((col + 1) * 100),
      minY: micrometers(row * 100),
      maxY: micrometers((row + 1) * 100),
    }),
  })
  const bbox = (minX: number, maxX: number, minY: number, maxY: number): BBox => ({
    minX: micrometers(minX),
    maxX: micrometers(maxX),
    minY: micrometers(minY),
    maxY: micrometers(maxY),
  })
  const turn = (angle: number, c: number, f: number): ImageFramePlacement => ({
    a: Math.cos(angle),
    b: -Math.sin(angle),
    c: micrometers(c),
    d: Math.sin(angle),
    e: Math.cos(angle),
    f: micrometers(f),
  })

  it('asks an unplaced loader for the bbox as it is', () => {
    expect(tilesForDataBbox(gridLoader(), 0, bbox(150, 250, 0, 100))).toEqual([
      { col: 1, row: 0 },
      { col: 2, row: 0 },
    ])
  })

  it('maps the bbox into the frame of a flipped image', () => {
    // y' = 1,000 - y: the dataset's top is the frame's bottom.
    const flipped: ImageFramePlacement = {
      a: 1,
      b: 0,
      c: micrometers(0),
      d: 0,
      e: -1,
      f: micrometers(1000),
    }

    expect(tilesForDataBbox(gridLoader(flipped), 0, bbox(0, 100, 0, 100))).toEqual([
      { col: 0, row: 9 },
    ])
  })

  it('leaves out the tiles in the corners of a turned image’s frame bbox', () => {
    // A 45° turn about the origin; the view is a 100 µm square about the
    // middle of tile (5, 5), data (0, 778). Its frame bbox holds nine tiles,
    // but the view, a diamond in the frame, meets five.
    const placement = turn(Math.PI / 4, 0, 0)
    const view = bbox(-50, 50, 728, 828)
    const loader = gridLoader(placement)

    expect(loader.tilesForBbox(0, unplaceFrameBbox(placement, view))).toHaveLength(9)
    expect(tilesForDataBbox(loader, 0, view)).toEqual([
      { col: 5, row: 4 },
      { col: 4, row: 5 },
      { col: 5, row: 5 },
      { col: 6, row: 5 },
      { col: 5, row: 6 },
    ])
  })

  it('reads every tile under a turned view, with none missing at its edges', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.05, max: Math.PI / 2 - 0.05, noNaN: true }),
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: 0, max: 800, noNaN: true }),
        fc.double({ min: 20, max: 400, noNaN: true }),
        fc.double({ min: 20, max: 400, noNaN: true }),
        (angle, c, f, width, height) => {
          const placement = turn(angle, c, f)
          const view = bbox(
            c - width / 2,
            c + width / 2,
            f + 200 - height / 2,
            f + 200 + height / 2,
          )
          const read = new Set(
            tilesForDataBbox(gridLoader(placement), 0, view).map(
              (tile) => `${tile.col}:${tile.row}`,
            ),
          )
          const inverse = invertPlacement(placement)

          // Each point of the view that lies on the image is on a tile read.
          for (let i = 0; i <= 12; i += 1) {
            for (let j = 0; j <= 12; j += 1) {
              const x = view.minX + ((view.maxX - view.minX) * i) / 12
              const y = view.minY + ((view.maxY - view.minY) * j) / 12
              const frameX = inverse.a * x + inverse.b * y + inverse.c
              const frameY = inverse.d * x + inverse.e * y + inverse.f

              if (frameX > 0 && frameX < 1000 && frameY > 0 && frameY < 1000) {
                const key = `${Math.floor(frameX / 100)}:${Math.floor(frameY / 100)}`
                expect(read.has(key)).toBe(true)
              }
            }
          }
        },
      ),
    )
  })

  it('bounds a turned image by its placed corners', () => {
    // The 1,000 µm square turned by cos 0.6, sin 0.8 about (500, 0): its
    // corners are (500, 0), (1100, 800), (-300, 600) and (300, 1400).
    const placement: ImageFramePlacement = {
      a: 0.6,
      b: -0.8,
      c: micrometers(500),
      d: 0.8,
      e: 0.6,
      f: micrometers(0),
    }
    const extent = placedImageExtent(gridLoader(placement) as ImagePyramidLoader)

    expect(extent).toEqual(bbox(-300, 1100, 0, 1400))
  })
})
