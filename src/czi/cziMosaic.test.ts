import { describe, expect, it } from 'vitest'
import type { CziDirectoryEntry } from './cziFormat'
import type { CziImageLayout, CziTile } from './cziLayout'
import { averageCoveredSquares, cziMosaic, cziMosaicPieces } from './cziMosaic'

function tile(
  x: number,
  y: number,
  width: number,
  height: number,
  ratio = 1,
  name = '',
): CziTile {
  return {
    frame: {
      entry: { filePosition: name.length } as unknown as CziDirectoryEntry,
      width,
      height,
    },
    ratio,
    x,
    y,
  }
}

function layout(tiles: Record<string, readonly CziTile[]>): CziImageLayout {
  return { tiles: new Map(Object.entries(tiles)) } as unknown as CziImageLayout
}

describe('cziMosaic', () => {
  it('boxes each scene’s full-resolution tiles, and shows every scene at the largest', () => {
    const mosaic = cziMosaic(
      layout({
        '0:0:0:0': [tile(-1000, 200, 300, 200), tile(-750, 350, 300, 200)],
        '0:0:0:1': [tile(5000, 5000, 100, 600), tile(4000, 4000, 900, 900, 3)],
      }),
      512,
    )

    expect([mosaic.width, mosaic.height]).toEqual([550, 600])
    expect([...mosaic.origins]).toEqual([
      [0, { left: -1000, top: 200 }],
      [1, { left: 5000, top: 5000 }],
    ])
  })

  it('takes the ratios the copies have, then doubles until a level fits in a tile', () => {
    const levels = (tiles: readonly CziTile[]) =>
      cziMosaic(layout({ '0:0:0:0': tiles }), 512).levels.map((level) => [
        level.ratio,
        level.width,
        level.height,
      ])

    // No copies: halvings of the mosaic.
    expect(levels([tile(0, 0, 2000, 900)])).toEqual([
      [1, 2000, 900],
      [2, 1000, 450],
      [4, 500, 225],
    ])
    // Copies at 3 and 9, then 18.
    expect(
      levels([tile(0, 0, 6000, 900), tile(0, 0, 2000, 300, 3), tile(0, 0, 667, 100, 9)]),
    ).toEqual([
      [1, 6000, 900],
      [3, 2000, 300],
      [9, 667, 100],
      [18, 334, 50],
    ])
    // Copies past the first that fits in a tile are left out.
    expect(
      levels([
        tile(0, 0, 6000, 900),
        tile(0, 0, 667, 100, 9),
        tile(0, 0, 167, 25, 36),
        tile(0, 0, 84, 13, 72),
      ]),
    ).toEqual([
      [1, 6000, 900],
      [9, 667, 100],
      [36, 167, 25],
    ])
  })
})

describe('cziMosaicPieces', () => {
  const origin = { left: 100, top: 50 }

  it('cuts each tile under the window in drawing order, at its coordinates', () => {
    const tiles = [tile(100, 50, 40, 30, 1, 'a'), tile(130, 50, 40, 30, 1, 'bb')]
    const { ratio, factor, pieces } = cziMosaicPieces({
      tiles,
      ratio: 1,
      origin,
      window: { left: 20, top: 10, width: 40, height: 10 },
    })

    expect([ratio, factor]).toEqual([1, 1])
    expect(pieces).toMatchObject([
      { sourceLeft: 20, sourceTop: 10, left: 0, top: 0, width: 20, height: 10 },
      { sourceLeft: 0, sourceTop: 10, left: 10, top: 0, width: 30, height: 10 },
    ])
    expect(pieces.map((piece) => piece.tile)).toEqual(tiles)
  })

  it('cuts a level from the copies of its ratio, or of the largest that divides it', () => {
    const full = tile(100, 50, 400, 400)
    const half = tile(100, 50, 200, 200, 2)
    const window = { left: 0, top: 0, width: 50, height: 50 }

    expect(cziMosaicPieces({ tiles: [full, half], ratio: 2, origin, window })).toEqual({
      ratio: 2,
      factor: 1,
      pieces: [
        {
          tile: half,
          sourceLeft: 0,
          sourceTop: 0,
          left: 0,
          top: 0,
          width: 50,
          height: 50,
        },
      ],
    })
    expect(
      cziMosaicPieces({ tiles: [full, half], ratio: 8, origin, window }),
    ).toMatchObject({ ratio: 2, factor: 4, pieces: [{ tile: half, width: 200 }] })
    expect(cziMosaicPieces({ tiles: [full], ratio: 4, origin, window })).toMatchObject({
      ratio: 1,
      factor: 4,
      pieces: [{ tile: full, width: 200, height: 200 }],
    })
  })

  it('places a copy at its coordinates over its ratio, rounded', () => {
    const copy = tile(105, 50, 100, 100, 2)

    expect(
      cziMosaicPieces({
        tiles: [copy],
        ratio: 2,
        origin,
        window: { left: 0, top: 0, width: 10, height: 10 },
      }).pieces[0],
    ).toMatchObject({ sourceLeft: 0, left: 3, width: 7 })
  })
})

describe('averageCoveredSquares', () => {
  it('averages each square over the pixels a tile covered, and leaves the rest', () => {
    // 4 × 2 grey, factor 2: the left square half covered, the right not.
    const source = Uint8Array.from([10, 0, 7, 7, 30, 0, 7, 7])
    const covered = Uint8Array.from([1, 0, 0, 0, 1, 0, 0, 0])
    const target = Uint8Array.from([99, 99])

    averageCoveredSquares({
      source,
      covered,
      width: 4,
      height: 2,
      factor: 2,
      samplesPerPixel: 1,
      sampleBytes: 1,
      target,
      targetWidth: 2,
    })

    expect(Array.from(target)).toEqual([20, 99])
  })

  it('averages each sample of 16-bit colour pixels, little-endian', () => {
    const source = new Uint8Array(2 * 1 * 6)
    const view = new DataView(source.buffer)

    ;[1000, 2000, 65_535, 3000, 4000, 65_534].forEach((value, index) => {
      view.setUint16(index * 2, value, true)
    })

    const target = new Uint8Array(6)

    averageCoveredSquares({
      source,
      covered: Uint8Array.from([1, 1]),
      width: 2,
      height: 1,
      factor: 2,
      samplesPerPixel: 3,
      sampleBytes: 2,
      target,
      targetWidth: 1,
    })

    const out = new DataView(target.buffer)
    expect([0, 1, 2].map((sample) => out.getUint16(sample * 2, true))).toEqual([
      2000, 3000, 65_535,
    ])
  })
})
