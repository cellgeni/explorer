import { describe, expect, it } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { regionLevels } from './regionLevels'
import { readLevelSamples, readRegionPixels, type RegionLoader } from './regionPixels'

// An 8 x 8 image at 0.5 µm/px in 4 x 4 tiles: level 0 is 2 x 2 tiles, level
// 1 one tile at 1 µm/px. A pixel's value is x + 10 y at its level, + 100 at
// level 1.
const TILE = 4

function loader(): RegionLoader {
  const pixelSize = (level: number) => 0.5 * 2 ** level
  const tiles = (level: number) =>
    level === 0
      ? [
          { col: 0, row: 0 },
          { col: 1, row: 0 },
          { col: 0, row: 1 },
          { col: 1, row: 1 },
        ]
      : [{ col: 0, row: 0 }]
  const tileBounds = (level: number, col: number, row: number): BBox => {
    const size = TILE * pixelSize(level)
    return {
      minX: micrometers(col * size),
      minY: micrometers(row * size),
      maxX: micrometers((col + 1) * size),
      maxY: micrometers((row + 1) * size),
    }
  }

  return {
    units: { micrometersPerPixel: micrometers(0.5) },
    numLevels: 2,
    tileBounds,
    tileSourceSize: () => ({ width: TILE, height: TILE }),
    tilesForLevel: tiles,
    tilesForBbox: (level: number, bbox: BBox) =>
      tiles(level).filter(({ col, row }) => {
        const bounds = tileBounds(level, col, row)
        return (
          bounds.minX <= bbox.maxX &&
          bounds.maxX > bbox.minX &&
          bounds.minY <= bbox.maxY &&
          bounds.maxY > bbox.minY
        )
      }),
    loadTilePixels: (level: number, col: number, row: number) =>
      Promise.resolve({
        width: TILE,
        height: TILE,
        pixels: Float32Array.from({ length: TILE * TILE }, (_unused, index) => {
          const x = col * TILE + (index % TILE)
          const y = row * TILE + Math.floor(index / TILE)
          return x + 10 * y + 100 * level
        }),
      }),
  } as unknown as RegionLoader
}

const ONE_SAMPLE = [{ key: 'a', sample: 0 }]

describe('regionLevels', () => {
  it("gives each level's size in pixels and its pixel size", () => {
    expect(regionLevels(loader())).toMatchObject([
      { level: 0, width: 8, height: 8, micrometersPerPixelX: 0.5 },
      { level: 1, width: 4, height: 4, micrometersPerPixelX: 1 },
    ])
  })
})

describe('readRegionPixels', () => {
  it('reads a box across tiles, row by row', async () => {
    const [level0] = regionLevels(loader())
    const pixels = await readRegionPixels(
      [{ loader: loader(), samples: ONE_SAMPLE }],
      level0 ?? (undefined as never),
      { x0: 3, y0: 2, x1: 6, y1: 5 },
    )

    expect([...(pixels.get('a') ?? [])]).toEqual([23, 24, 25, 33, 34, 35, 43, 44, 45])
  })

  it('reads a coarser level', async () => {
    const [, level1] = regionLevels(loader())
    const pixels = await readRegionPixels(
      [{ loader: loader(), samples: ONE_SAMPLE }],
      level1 ?? (undefined as never),
      { x0: 1, y0: 1, x1: 3, y1: 2 },
    )

    expect([...(pixels.get('a') ?? [])]).toEqual([111, 112])
  })

  it('refuses a sample the tiles do not hold', async () => {
    const [level0] = regionLevels(loader())

    await expect(
      readRegionPixels(
        [{ loader: loader(), samples: [{ key: 'green', sample: 1 }] }],
        level0 ?? (undefined as never),
        { x0: 0, y0: 0, x1: 2, y1: 2 },
      ),
    ).rejects.toThrow("The image's tiles hold 1 samples a pixel, not 2.")
  })
})

describe('readLevelSamples', () => {
  it("takes the coarsest level's tiles for normalisation", async () => {
    const samples = await readLevelSamples(
      [{ loader: loader(), samples: ONE_SAMPLE }],
      regionLevels(loader()),
    )

    expect(samples.get('a')).toHaveLength(16)
    expect(Math.min(...(samples.get('a') ?? []))).toBe(100)
  })
})
