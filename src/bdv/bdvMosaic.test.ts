import { describe, expect, it } from 'vitest'
import { bdvMosaicLevel, bdvTileChunks, bdvTilePlacement } from './bdvMosaic'

const shift = (x: number, y: number, z = 0, scaleZ = 1) => [
  1,
  0,
  0,
  x,
  0,
  1,
  0,
  y,
  0,
  0,
  scaleZ,
  z,
]

describe('bdvTilePlacement', () => {
  it('places tiles by their shifts from the first corner, rounded, in z too', () => {
    // As the OMERO BDV test's registrations: a grid of positions at depths
    // 4.5 planes apart.
    const placement = bdvTilePlacement(
      new Map([
        [0, shift(29_242.126437, 22_907.011494, 2117.0061)],
        [1, shift(29_242.126437, 24_750.210728, 2117.0062)],
        [2, shift(31_085.32567, 24_750.210728, 2121.5067)],
      ]),
    )

    expect([...(placement?.offsets ?? [])]).toEqual([
      [0, { x: 0, y: 0, z: 0 }],
      [1, { x: 0, y: 1843, z: 0 }],
      [2, { x: 1843, y: 1843, z: 5 }],
    ])
  })

  it('divides each shift by its axis’s scale', () => {
    const placement = bdvTilePlacement(
      new Map([
        [0, [2, 0, 0, 10, 0, 2, 0, 20, 0, 0, 7, 3]],
        [1, [2, 0, 0, 50, 0, 2, 0, 20, 0, 0, 7, 17]],
      ]),
    )

    expect(placement?.offsets.get(1)).toEqual({ x: 20, y: 0, z: 2 })
  })

  it('leaves tiles that are turned, scaled apart or unregistered', () => {
    const turned = [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]

    expect(
      bdvTilePlacement(
        new Map([
          [0, shift(0, 0)],
          [1, turned],
        ]),
      ),
    ).toBeUndefined()
    expect(
      bdvTilePlacement(
        new Map([
          [0, shift(0, 0)],
          [1, [1.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]],
        ]),
      ),
    ).toBeUndefined()
    expect(
      bdvTilePlacement(
        new Map([
          [0, shift(0, 0)],
          [1, undefined],
        ]),
      ),
    ).toBeUndefined()
  })
})

describe('bdvMosaicLevel', () => {
  it('scales each corner by the level, and boxes the tiles', () => {
    const level = bdvMosaicLevel({
      offsets: new Map([
        [0, { x: 0, y: 0, z: 0 }],
        [1, { x: 1843, y: 5, z: 9 }],
      ]),
      tileShape: [5, 512, 512],
      factors: [4, 4, 1],
    })

    expect(level.offsets.get(1)).toEqual({ x: 461, y: 1, z: 9 })
    expect(level.shape).toEqual([14, 513, 973])
  })
})

describe('bdvTileChunks', () => {
  it('lists the tile’s file chunks under a window, from the window’s corner', () => {
    // A 20 × 20 tile at (30, 10) in chunks of 8; the window is x 32–48,
    // y 0–16, of one plane.
    const chunks = bdvTileChunks({
      offset: { x: 30, y: 10, z: 0 },
      tileShape: [1, 20, 20],
      fileChunk: [1, 8, 8],
      origin: [0, 0, 32],
      size: [1, 16, 16],
    })

    expect(chunks).toEqual([
      { chunk: [0, 0, 0], start: [0, 10, -2] },
      { chunk: [0, 0, 1], start: [0, 10, 6] },
      { chunk: [0, 0, 2], start: [0, 10, 14] },
    ])
    expect(
      bdvTileChunks({
        offset: { x: 30, y: 10, z: 0 },
        tileShape: [1, 20, 20],
        fileChunk: [1, 8, 8],
        origin: [0, 0, 0],
        size: [1, 8, 16],
      }),
    ).toEqual([])
  })
})
