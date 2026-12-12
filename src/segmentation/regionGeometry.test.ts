import { describe, expect, it } from 'vitest'
import { micrometers, scaledImagePixelFrame, type DataPoint } from '../data/coords'
import {
  dataRingToImagePixels,
  imageRingToData,
  levelRect,
  pointInRing,
  regionImageRect,
  ringToImagePixels,
  type RegionLevel,
} from './regionGeometry'

function point(x: number, y: number): DataPoint {
  return { x: micrometers(x), y: micrometers(y) }
}

const LEVEL_1: RegionLevel = {
  level: 1,
  width: 50,
  height: 40,
  scaleX: 2,
  scaleY: 2,
  micrometersPerPixelX: 1,
  micrometersPerPixelY: 1,
}

describe('regionImageRect', () => {
  const frame = scaledImagePixelFrame(0.5)

  it('boxes the points in full-resolution pixels, cut to the image', () => {
    expect(regionImageRect(frame, [point(1.2, 2.1), point(10.6, -4)], 100, 80)).toEqual({
      x0: 2,
      y0: 0,
      x1: 22,
      y1: 5,
    })
  })

  it('gives null for points off the image', () => {
    expect(regionImageRect(frame, [point(-10, -10), point(-5, -5)], 100, 80)).toBeNull()
    expect(regionImageRect(frame, [], 100, 80)).toBeNull()
  })
})

describe('levelRect', () => {
  it('grows the box to whole pixels of the level', () => {
    expect(levelRect({ x0: 3, y0: 4, x1: 9, y1: 9 }, LEVEL_1)).toEqual({
      x0: 1,
      y0: 2,
      x1: 5,
      y1: 5,
    })
  })

  it('cuts the box to the level', () => {
    expect(levelRect({ x0: 0, y0: 0, x1: 200, y1: 200 }, LEVEL_1)).toEqual({
      x0: 0,
      y0: 0,
      x1: 50,
      y1: 40,
    })
  })
})

describe('rings', () => {
  it("places a ring traced in the region's level pixels in the image and the dataset", () => {
    const image = ringToImagePixels(
      [0, 0, 2, 0, 2, 1],
      { x0: 10, y0: 5, x1: 20, y1: 15 },
      LEVEL_1,
    )

    expect([...image]).toEqual([20, 10, 24, 10, 24, 12])
    expect(imageRingToData(image, scaledImagePixelFrame(0.5))).toEqual([
      point(10, 5),
      point(12, 5),
      point(12, 6),
    ])
  })

  it('turns dataset points into full-resolution pixels', () => {
    expect([
      ...dataRingToImagePixels([point(1, 2)], scaledImagePixelFrame(0.25)),
    ]).toEqual([4, 8])
  })
})

describe('pointInRing', () => {
  const square = [0, 0, 4, 0, 4, 4, 0, 4]

  it('tells inside from outside', () => {
    expect(pointInRing(2, 2, square)).toBe(true)
    expect(pointInRing(5, 2, square)).toBe(false)
    expect(pointInRing(-1, -1, square)).toBe(false)
  })
})
