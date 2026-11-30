import { describe, expect, it } from 'vitest'
import { imagePixels, micrometers, type BBox } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import {
  flatImageExtent,
  flatImageLevels,
  planStackImageLevels,
  STACK_IMAGE_MAX_SIDE,
  STACK_IMAGE_PIXEL_BUDGET,
  stackImageBounds,
  stackImageLevels,
  stackImageViewState,
  type StackImageLevel,
} from './stackImageModel'

// 8192 × 4096 pixels of 0.5 µm at level 0, then halved three times, in tiles
// of 512 pixels.
function loader(
  placement?: ImagePyramidLoader['placement'],
): Parameters<typeof stackImageLevels>[0] {
  const perPixel = (level: number) => 0.5 * 2 ** level
  const width = (level: number) => Math.ceil(8192 / 2 ** level)
  const height = (level: number) => Math.ceil(4096 / 2 ** level)

  return {
    numLevels: 4,
    imageWidth: imagePixels(8192),
    imageHeight: imagePixels(4096),
    units: { micrometersPerPixel: micrometers(0.5) },
    ...(placement === undefined ? {} : { placement }),
    tileBounds: (level: number) => ({
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(Math.min(4096, 512 * perPixel(level))),
      maxY: micrometers(Math.min(2048, 512 * perPixel(level))),
    }),
    tileSourceSize: (level: number) => ({
      width: imagePixels(Math.min(512, width(level))),
      height: imagePixels(Math.min(512, height(level))),
    }),
  } as unknown as Parameters<typeof stackImageLevels>[0]
}

function level(index: number, width: number, height: number): StackImageLevel {
  return { level: index, width, height }
}

// A pyramid halved from a size: 8192 × 4096 is 33.5, 8.4, 2.1 and 0.5 megapixels.
const PYRAMID = [
  level(0, 8192, 4096),
  level(1, 4096, 2048),
  level(2, 2048, 1024),
  level(3, 1024, 512),
]

describe('stackImageLevels', () => {
  it('sizes each level in its own pixels, finest first, without listing tiles', () => {
    expect(stackImageLevels(loader())).toEqual(PYRAMID)
  })

  it('trades the sides of an image whose axes are swapped in the dataset', () => {
    const swapped = { a: 0, b: 1, c: micrometers(0), d: 1, e: 0, f: micrometers(0) }

    expect(stackImageLevels(loader(swapped))[1]).toEqual(level(1, 2048, 4096))
  })
})

describe('planStackImageLevels', () => {
  it('draws one image from the finest level within the budget and the texture side', () => {
    const [chosen] = planStackImageLevels([PYRAMID])

    // 8192 × 4096 is over both; 4096 × 2048 is 8.4 megapixels of 16.
    expect(chosen).toEqual(level(1, 4096, 2048))
    expect(STACK_IMAGE_PIXEL_BUDGET).toBe(16 * 1024 * 1024)
    expect(STACK_IMAGE_MAX_SIDE).toBe(4096)
  })

  it('takes coarser levels as more sections share the budget', () => {
    const levelsFor = (count: number) =>
      planStackImageLevels(Array.from({ length: count }, () => PYRAMID)).map(
        (chosen) => chosen?.level,
      )

    expect(levelsFor(1)).toEqual([1])
    // Two of 8.4 megapixels fit 16.
    expect(levelsFor(2)).toEqual([1, 1])
    // Seven take 2.3 megapixels each: 2048 × 1024.
    expect(levelsFor(7)).toEqual([2, 2, 2, 2, 2, 2, 2])
    // Fifty take 0.3 each: nothing but the coarsest is left, and it is too large.
    expect(levelsFor(50)).toEqual(Array.from({ length: 50 }, () => undefined))
  })

  it('never goes over the budget in all', () => {
    const chosen = planStackImageLevels(
      Array.from({ length: 5 }, () => PYRAMID),
      { pixelBudget: 6_000_000 },
    )
    const total = chosen.reduce(
      (sum, one) => sum + (one === null ? 0 : one.width * one.height),
      0,
    )

    expect(total).toBeLessThanOrEqual(6_000_000)
    expect(chosen.every((one) => one?.level === 3)).toBe(true)
  })

  it('lets a small image take what it needs, leaving the rest to the others', () => {
    const small = [level(0, 1024, 1024)]
    const options = { pixelBudget: 10_000_000, maxSide: 8192 }
    const [first, second] = planStackImageLevels([PYRAMID, small], options)

    // An equal share is 5 megapixels, which would give 2048 × 1024; the small
    // image uses 1, so the large one has 9: 4096 × 2048.
    expect(second).toEqual(small[0])
    expect(first).toEqual(level(1, 4096, 2048))
  })

  it('leaves sections with no image, or no level that fits, out of the share', () => {
    const huge = [level(0, 40_000, 40_000)]
    const chosen = planStackImageLevels([null, [], huge, PYRAMID])

    expect(chosen).toEqual([null, null, null, level(1, 4096, 2048)])
  })

  it('respects a texture side lower than the budget would allow', () => {
    const [chosen] = planStackImageLevels([PYRAMID], { maxSide: 2048 })

    expect(chosen).toEqual(level(2, 2048, 1024))
  })
})

describe('a plane’s place', () => {
  const extent: BBox = {
    minX: micrometers(100),
    maxX: micrometers(300),
    minY: micrometers(50),
    maxY: micrometers(250),
  }

  it('lies where the cells do, with y negated as theirs are', () => {
    expect(stackImageBounds(extent)).toEqual([100, -250, 300, -50])
  })

  it('is drawn by a view that fits the extent to the canvas', () => {
    expect(stackImageViewState(extent, 400, 400)).toMatchObject({
      target: [200, -150, 0],
      zoom: 1,
    })
    // The side that fills its canvas last sets the scale.
    expect(stackImageViewState(extent, 800, 400).zoom).toBe(1)
  })
})

describe('flat images', () => {
  it('halves down to a pixel, so any budget finds a level', () => {
    expect(flatImageLevels(5, 3).map(({ width, height }) => [width, height])).toEqual([
      [5, 3],
      [3, 2],
      [2, 1],
      [1, 1],
    ])
  })

  it('lies from the origin, at the scale factor of its pixels', () => {
    const extent = flatImageExtent({
      size: [2000, 1000],
      scaleFactor: 0.5,
      micrometersPerPixel: 0.25,
    })

    expect(extent).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 500 })
  })
})
