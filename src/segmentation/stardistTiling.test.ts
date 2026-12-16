import { describe, expect, it } from 'vitest'
import { stardistFixture, stardistFixtureCandidates } from '../test/stardistFixtures'
import {
  automaticTiles,
  axisTiles,
  padImage,
  predictCandidates,
  reflectIndex,
  type StardistTileOutput,
} from './stardistTiling'

describe('axisTiles', () => {
  const fixture = stardistFixture()

  it.each(fixture.tiling.map((entry) => [entry.size, entry.nTiles, entry]))(
    "gives csbdeep's tiles for %s px in %s tiles",
    (_size, _tiles, entry) => {
      expect(
        axisTiles(entry.size, entry.nTiles, entry.block, entry.overlapBlocks),
      ).toEqual(entry.tiles)
    },
  )
})

describe('padImage', () => {
  it('reflects at the end of each axis, as numpy.pad(mode="reflect")', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((index) => reflectIndex(index, 4))).toEqual([
      0, 1, 2, 3, 2, 1, 0,
    ])

    const values = Float32Array.from({ length: 3 * 5 }, (_, index) => index)
    const padded = padImage(values, 3, 5, 4)

    expect([padded.height, padded.width]).toEqual([4, 8])
    // Row 3 reflects row 1; columns 5, 6 and 7 reflect 3, 2 and 1.
    expect(Array.from(padded.data.subarray(24, 32))).toEqual([5, 6, 7, 8, 9, 8, 7, 6])
  })

  it('leaves an image that is a multiple already', () => {
    const values = new Float32Array(16 * 32)
    expect(padImage(values, 16, 32, 16).data).toBe(values)
  })
})

describe('automaticTiles', () => {
  it('adds a tile per 1,024 px each way', () => {
    expect(automaticTiles(1024, 1025, 1024)).toEqual([1, 2])
    expect(automaticTiles(3000, 10, 1024)).toEqual([3, 1])
  })
})

describe('predictCandidates', () => {
  const shape = { nRays: 32, grid: 2, divBy: 16, tileOverlap: 94 }

  it("finds the fixture's candidates from its network output, untiled", async () => {
    const fixture = stardistFixture()
    const run = (): Promise<StardistTileOutput> =>
      Promise.resolve({ prob: fixture.prob, dist: fixture.dist })
    const candidates = await predictCandidates(
      new Float32Array(fixture.height * fixture.width),
      fixture.height,
      fixture.width,
      shape,
      { probThreshold: fixture.floor, nTiles: [1, 1], run },
    )
    const expected = stardistFixtureCandidates(fixture, fixture.floor)

    expect(candidates.tiles).toBe(1)
    expect(candidates.prob).toEqual(expected.prob)
    expect(candidates.points).toEqual(expected.points)
    expect(candidates.dist).toEqual(expected.dist)
  })

  // A stand-in network whose output at a grid pixel depends only on the
  // input within 2 pixels of it, inside the tiles' overlap.
  const local = (tile: Float32Array, height: number, width: number) => {
    const gridHeight = height / 2
    const gridWidth = width / 2
    const prob = new Float32Array(gridHeight * gridWidth)
    const dist = new Float32Array(gridHeight * gridWidth * shape.nRays)

    for (let y = 0; y < gridHeight; y += 1) {
      for (let x = 0; x < gridWidth; x += 1) {
        let sum = 0

        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const yy = Math.min(height - 1, Math.max(0, 2 * y + dy))
            const xx = Math.min(width - 1, Math.max(0, 2 * x + dx))
            sum += tile[yy * width + xx] ?? 0
          }
        }

        const at = y * gridWidth + x
        prob[at] = sum / 25
        for (let k = 0; k < shape.nRays; k += 1) dist[at * shape.nRays + k] = sum / 5 + k
      }
    }

    return Promise.resolve({ prob, dist })
  }

  it('gives the untiled candidates from tiles, away from the padded border', async () => {
    const height = 600
    const width = 410
    const image = Float32Array.from(
      { length: height * width },
      (_, index) => Math.sin(index * 0.37) * 0.5 + 0.5,
    )
    const options = { probThreshold: 0.5, run: local }
    const whole = await predictCandidates(image, height, width, shape, {
      ...options,
      nTiles: [1, 1],
    })
    const progress: number[] = []
    const tiled = await predictCandidates(image, height, width, shape, {
      ...options,
      nTiles: [3, 2],
      onTile: (done, total) => progress.push(done / total),
    })
    const key = (points: Int32Array) =>
      Array.from(
        { length: points.length / 2 },
        (_, i) => `${points[2 * i]},${points[2 * i + 1]}`,
      )

    expect(tiled.tiles).toBe(6)
    expect(progress.at(-1)).toBe(1)
    expect(new Set(key(tiled.points))).toEqual(new Set(key(whole.points)))
  })
})
