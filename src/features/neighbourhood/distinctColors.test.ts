import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  DISTINCT_COLOR_COUNT,
  distinctColoring,
  NO_DISTINCT_COLOR,
  type DistinctColoring,
} from './distinctColors'
import type { CellPositions } from './neighbourSearch'

// Points on a coarse grid, so ties and cells on one place are common, with
// some cells placed nowhere.
const pointArbitrary = fc.oneof(
  {
    weight: 9,
    arbitrary: fc.tuple(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 60 })),
  },
  { weight: 1, arbitrary: fc.constant([Number.NaN, 0] as const) },
)

function positionsOf(points: readonly (readonly [number, number])[]): CellPositions {
  return {
    xs: Float64Array.from(points, ([x]) => x),
    ys: Float64Array.from(points, ([, y]) => y),
  }
}

// Pairs of placed cells within the radius that share a colour.
function clashes(positions: CellPositions, coloring: DistinctColoring): string[] {
  const { xs, ys } = positions
  const found: string[] = []
  for (let i = 0; i < xs.length; i += 1) {
    for (let j = i + 1; j < xs.length; j += 1) {
      if (coloring.indices[i] === NO_DISTINCT_COLOR) continue
      const distance = Math.hypot(
        (xs[j] ?? 0) - (xs[i] ?? 0),
        (ys[j] ?? 0) - (ys[i] ?? 0),
      )
      if (distance <= coloring.radius && coloring.indices[i] === coloring.indices[j]) {
        found.push(`${i}-${j}`)
      }
    }
  }
  return found
}

// A hexagonal lattice of cells 10 apart, each moved by up to ±2 in x and y,
// as packed tissue is; a seeded generator keeps it the same every run.
function jitteredLattice(side: number): {
  readonly positions: CellPositions
  readonly touching: readonly (readonly [number, number])[]
} {
  let seed = 12_345
  const random = () => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0
    return seed / 2 ** 32
  }
  const xs = new Float64Array(side * side)
  const ys = new Float64Array(side * side)
  const touching: [number, number][] = []
  for (let row = 0; row < side * side; row += 1) {
    const column = row % side
    const line = Math.floor(row / side)
    xs[row] = column * 10 + (line % 2) * 5 + (random() - 0.5) * 4
    ys[row] = line * 8.66 + (random() - 0.5) * 4
    const shift = line % 2
    for (const [dx, dy] of [
      [1, 0],
      [shift - 1, 1],
      [shift, 1],
    ] as const) {
      const otherColumn = column + dx
      const otherLine = line + dy
      if (otherColumn >= 0 && otherColumn < side && otherLine < side) {
        touching.push([row, otherLine * side + otherColumn])
      }
    }
  }
  return { positions: { xs, ys }, touching }
}

describe('distinct colours (plan 43)', () => {
  it('gives cells within the radius different colours unless crowded', () => {
    fc.assert(
      fc.property(fc.array(pointArbitrary, { maxLength: 150 }), (points) => {
        const positions = positionsOf(points)
        const coloring = distinctColoring(positions)
        points.forEach(([x], row) => {
          if (Number.isNaN(x)) expect(coloring.indices[row]).toBe(NO_DISTINCT_COLOR)
          else expect(coloring.indices[row]).toBeLessThan(DISTINCT_COLOR_COUNT)
        })
        if (coloring.crowded === 0 && Number.isFinite(coloring.radius)) {
          expect(clashes(positions, coloring)).toEqual([])
        }
      }),
      { numRuns: 200 },
    )
  })

  it('gives touching cells of a packed tissue different colours, using every colour', () => {
    const { positions, touching } = jitteredLattice(60)
    const coloring = distinctColoring(positions)
    expect(coloring.crowded).toBe(0)
    expect(
      touching.filter(([a, b]) => coloring.indices[a] === coloring.indices[b]),
    ).toEqual([])
    // Varied, not a pattern of a few: every colour colours 5% or more.
    const counts = new Array<number>(DISTINCT_COLOR_COUNT).fill(0)
    for (const index of coloring.indices) counts[index] = (counts[index] ?? 0) + 1
    for (const count of counts) expect(count).toBeGreaterThan(0.05 * 3_600)
  })

  it('colours the same cells the same way every time', () => {
    const { positions } = jitteredLattice(20)
    expect(distinctColoring(positions)).toEqual(distinctColoring(positions))
  })

  it('reaches the sixth nearest cell and a quarter more', () => {
    // A square grid 2 apart: the fourth nearest is 2 away, the sixth √8.
    const points: [number, number][] = []
    for (let x = 0; x < 30; x += 1)
      for (let y = 0; y < 30; y += 1) points.push([x * 2, y * 2])
    expect(distinctColoring(positionsOf(points)).radius).toBeCloseTo(
      Math.sqrt(8) * 1.25,
      9,
    )
  })

  it('gives a crowded cell the colour whose nearest holder is farthest', () => {
    // Thirteen cells on one place, after a ring of spread cells.
    const points: [number, number][] = []
    for (let x = 0; x < 12; x += 1)
      for (let y = 0; y < 12; y += 1) points.push([x * 10, y * 10])
    for (let copy = 0; copy < 13; copy += 1) points.push([200, 200])
    const coloring = distinctColoring(positionsOf(points))
    expect(coloring.crowded).toBe(1)
    // The first of them is crowded: the twelve after it hold every colour at
    // distance 0, so it takes one of theirs.
    const stacked = Array.from(coloring.indices.slice(144))
    expect(new Set(stacked.slice(1)).size).toBe(DISTINCT_COLOR_COUNT)
  })

  it('gives every cell its own colour when there are fewer cells than the rank', () => {
    const coloring = distinctColoring(
      positionsOf([
        [0, 0],
        [1, 0],
        [0, 1],
        [40, 40],
      ]),
    )
    expect(new Set(coloring.indices).size).toBe(4)
    expect(coloring.radius).toBeGreaterThanOrEqual(Math.hypot(40, 40))
  })

  it('keeps each cell’s pick when there are too few cells apart, or too many pairs', () => {
    const single = distinctColoring(positionsOf([[1, 1]]))
    expect(single.radius).toBeNaN()
    expect(single.indices[0]).toBeLessThan(DISTINCT_COLOR_COUNT)

    const oneSpot = distinctColoring(
      positionsOf(Array.from({ length: 20 }, () => [3, 3] as const)),
    )
    expect(oneSpot.radius).toBeNaN()

    const { positions } = jitteredLattice(10)
    const overLimit = distinctColoring(positions, { pairLimit: 10 })
    expect(overLimit.overPairLimit).toBe(true)
    expect(overLimit.crowded).toBe(0)
    expect(
      Array.from(overLimit.indices).every((index) => index < DISTINCT_COLOR_COUNT),
    ).toBe(true)
  })
})
