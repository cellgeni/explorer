import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  cellRadius,
  medianNeighbourDistance,
  nearestTargetDistances,
  neighbourGraph,
  type CellPositions,
} from './neighbourSearch'

// Points on a coarse grid, so ties and equal coordinates are common, with
// some cells placed nowhere.
const pointArbitrary = fc.oneof(
  {
    weight: 9,
    arbitrary: fc.tuple(fc.integer({ min: 0, max: 40 }), fc.integer({ min: 0, max: 40 })),
  },
  { weight: 1, arbitrary: fc.constant([Number.NaN, 0] as const) },
)

function positionsOf(points: readonly (readonly [number, number])[]): CellPositions {
  return {
    xs: Float64Array.from(points, ([x]) => x / 2),
    ys: Float64Array.from(points, ([, y]) => y / 2),
  }
}

function bruteNearest(positions: CellPositions, targets: ReadonlySet<number>): number[] {
  const { xs, ys } = positions
  return Array.from(xs, (x, row) => {
    const y = ys[row] ?? 0
    if (!Number.isFinite(x) || !Number.isFinite(y)) return Number.NaN
    let best = Number.POSITIVE_INFINITY
    for (const target of targets) {
      const tx = xs[target] ?? 0
      const ty = ys[target] ?? 0
      if (target === row || !Number.isFinite(tx) || !Number.isFinite(ty)) continue
      best = Math.min(best, Math.hypot(tx - x, ty - y))
    }
    return best === Number.POSITIVE_INFINITY ? Number.NaN : best
  })
}

function brutePairs(positions: CellPositions, radius: number): string[] {
  const { xs, ys } = positions
  const pairs: string[] = []
  const placed = (row: number) => Number.isFinite(xs[row]) && Number.isFinite(ys[row])
  for (let i = 0; i < xs.length; i += 1) {
    for (let j = i + 1; j < xs.length; j += 1) {
      if (!placed(i) || !placed(j)) continue
      const dx = (xs[j] ?? 0) - (xs[i] ?? 0)
      const dy = (ys[j] ?? 0) - (ys[i] ?? 0)
      if (dx * dx + dy * dy <= radius * radius) pairs.push(`${i}-${j}`)
    }
  }
  return pairs.sort()
}

function graphPairs(graph: { offsets: Uint32Array; neighbours: Uint32Array }): string[] {
  const pairs: string[] = []
  for (let row = 0; row + 1 < graph.offsets.length; row += 1) {
    for (
      let index = graph.offsets[row] ?? 0;
      index < (graph.offsets[row + 1] ?? 0);
      index += 1
    ) {
      pairs.push(`${row}-${graph.neighbours[index] ?? 0}`)
    }
  }
  return pairs.sort()
}

describe('nearest target distances (plan 33-D2)', () => {
  it('equal a search of every target, never counting the cell itself', () => {
    fc.assert(
      fc.property(
        fc.array(pointArbitrary, { maxLength: 120 }),
        fc.array(fc.boolean(), { maxLength: 120 }),
        (points, chosen) => {
          const positions = positionsOf(points)
          const targets = new Set(
            points.flatMap((_, row) => (chosen[row] === true ? [row] : [])),
          )
          const distances = nearestTargetDistances(positions, (row) => targets.has(row))
          const expected = bruteNearest(positions, targets)
          expect(distances).toHaveLength(points.length)
          expected.forEach((value, row) => {
            if (Number.isNaN(value)) expect(distances[row]).toBeNaN()
            else expect(distances[row]).toBeCloseTo(value, 9)
          })
        },
      ),
      { numRuns: 200 },
    )
  })

  it('gives no distance without another target', () => {
    const positions = positionsOf([
      [0, 0],
      [4, 0],
    ])
    expect(Array.from(nearestTargetDistances(positions, () => false))).toEqual([
      Number.NaN,
      Number.NaN,
    ])
    // The only target has no other target, and the other cell is 2 away.
    expect(Array.from(nearestTargetDistances(positions, (row) => row === 0))).toEqual([
      Number.NaN,
      2,
    ])
  })

  it('copes with every target at one point', () => {
    const points = Array.from({ length: 50 }, () => [6, 6] as const)
    const positions = positionsOf([...points, [0, 6]])
    const distances = nearestTargetDistances(positions, (row) => row < 50)
    expect(distances[0]).toBe(0)
    expect(distances[50]).toBe(3)
  })

  it('finds targets far from clustered queries', () => {
    const xs = new Float64Array(2_000)
    const ys = new Float64Array(2_000)
    for (let row = 0; row < 2_000; row += 1) {
      xs[row] = row < 1_000 ? (row % 40) * 0.5 : 10_000 + (row % 40)
      ys[row] = row < 1_000 ? Math.floor(row / 40) * 0.5 : 10_000
    }
    const distances = nearestTargetDistances({ xs, ys }, (row) => row >= 1_000)
    expect(distances[0]).toBeCloseTo(Math.hypot(10_000, 10_000), 6)
  })
})

describe('neighbour graph (plan 33-D1)', () => {
  function expectEveryPair(positions: CellPositions, radius: number) {
    const graph = neighbourGraph(positions, radius)
    if ('over' in graph) throw new Error('No limit was set')
    expect(graphPairs(graph)).toEqual(brutePairs(positions, radius))
    expect(graph.pairs).toBe(graph.neighbours.length)
  }

  it('lists every pair within the radius once, the edge included', () => {
    fc.assert(
      fc.property(
        fc.array(pointArbitrary, { maxLength: 90 }),
        // From 0.5: a radius of 0 has a test of its own, below.
        fc.integer({ min: 1, max: 12 }),
        (points, radiusSteps) => {
          expectEveryPair(positionsOf(points), radiusSteps / 2)
        },
      ),
      { numRuns: 200 },
    )
  })

  it('pairs only the cells at one point at a radius of 0', () => {
    // A radius of 0 builds the finest grid: 16 million buckets, about 20 ms
    // a graph here and over 100 ms on CI. Twenty of them in the test above
    // took it to 3.5 s of CI's 5 s, so this takes a few. Each has some
    // cells again, so there are cells at one point to pair.
    fc.assert(
      fc.property(
        fc
          .array(pointArbitrary, { minLength: 1, maxLength: 90 })
          .chain((points) =>
            fc
              .shuffledSubarray(points, { minLength: 1 })
              .map((again) => [...points, ...again]),
          ),
        (points) => {
          expectEveryPair(positionsOf(points), 0)
        },
      ),
      { numRuns: 5 },
    )
  })

  it('counts the pairs over a limit without storing them', () => {
    const positions = positionsOf([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ])
    expect(neighbourGraph(positions, 1, 4)).toEqual({ over: true, pairs: 5 })
    const graph = neighbourGraph(positions, 1, 5)
    expect('over' in graph).toBe(false)
  })
})

// Discs of 0 to 3 units across, some cells with no area.
const radiusArbitrary = fc.oneof(
  { weight: 8, arbitrary: fc.integer({ min: 0, max: 6 }).map((half) => half / 4) },
  { weight: 1, arbitrary: fc.constant(Number.NaN) },
)

function withRadii(
  positions: CellPositions,
  radii: readonly number[],
): Required<CellPositions> {
  return {
    ...positions,
    radii: Float64Array.from(positions.xs, (_, row) => radii[row] ?? Number.NaN),
  }
}

function hasDisc(positions: Required<CellPositions>, row: number): boolean {
  return (
    Number.isFinite(positions.xs[row]) &&
    Number.isFinite(positions.ys[row]) &&
    Number.isFinite(positions.radii[row])
  )
}

function edgeGap(positions: Required<CellPositions>, i: number, j: number): number {
  const { xs, ys, radii } = positions
  return (
    Math.hypot((xs[j] ?? 0) - (xs[i] ?? 0), (ys[j] ?? 0) - (ys[i] ?? 0)) -
    (radii[i] ?? 0) -
    (radii[j] ?? 0)
  )
}

describe('distances between edges (plan 33-D13)', () => {
  it("takes a disc of a cell's area", () => {
    expect(cellRadius(Math.PI * 4)).toBeCloseTo(2, 12)
    expect(cellRadius(0)).toBeNaN()
    expect(cellRadius(undefined)).toBeNaN()
    expect(cellRadius(Number.NaN)).toBeNaN()
  })

  it('equal a search of every target, 0 where the discs overlap', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(pointArbitrary, radiusArbitrary, fc.boolean()), {
          maxLength: 100,
        }),
        (cells) => {
          const positions = withRadii(
            positionsOf(cells.map(([point]) => point)),
            cells.map(([, radius]) => radius),
          )
          const targets = new Set(
            cells.flatMap(([, , target], row) => (target ? [row] : [])),
          )
          const distances = nearestTargetDistances(
            positions,
            (row) => targets.has(row),
            'edges',
          )
          cells.forEach((_, row) => {
            let best = Number.POSITIVE_INFINITY
            if (hasDisc(positions, row)) {
              for (const target of targets) {
                if (target === row || !hasDisc(positions, target)) continue
                best = Math.min(best, Math.max(0, edgeGap(positions, row, target)))
              }
            }
            const expected = best === Number.POSITIVE_INFINITY ? Number.NaN : best
            if (Number.isNaN(expected)) expect(distances[row]).toBeNaN()
            else expect(distances[row]).toBeCloseTo(expected, 9)
          })
        },
      ),
      { numRuns: 200 },
    )
  })

  it('pair cells whose edges are within the radius', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(pointArbitrary, radiusArbitrary), { maxLength: 100 }),
        fc.integer({ min: 0, max: 8 }).map((quarter) => quarter / 4),
        (cells, radius) => {
          const positions = withRadii(
            positionsOf(cells.map(([point]) => point)),
            cells.map(([, cellRadiusValue]) => cellRadiusValue),
          )
          const graph = neighbourGraph(positions, radius, Infinity, 'edges')
          if ('over' in graph) throw new Error('No limit was set')
          const expected: string[] = []
          for (let i = 0; i < cells.length; i += 1) {
            for (let j = i + 1; j < cells.length; j += 1) {
              if (!hasDisc(positions, i) || !hasDisc(positions, j)) continue
              if (edgeGap(positions, i, j) <= radius + 1e-12) expected.push(`${i}-${j}`)
            }
          }
          expect(graphPairs(graph)).toEqual(expected.sort())
          expect(graph.measure).toBe('edges')
        },
      ),
      { numRuns: 200 },
    )
  })

  it('finds the pairs of a few large cells among many small ones', () => {
    // Small cells, and every fiftieth one far larger: past the 99th
    // percentile, so the large cells search on their own.
    const random = (() => {
      let state = 7
      return () => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
        return state / 2_147_483_648
      }
    })()
    const count = 2_000
    const positions: Required<CellPositions> = {
      xs: Float64Array.from({ length: count }, () => random() * 200),
      ys: Float64Array.from({ length: count }, () => random() * 200),
      radii: Float64Array.from({ length: count }, (_, row) =>
        row % 50 === 0 ? 4 + random() * 8 : 0.5 + random(),
      ),
    }
    for (const radius of [0.5, 3]) {
      const graph = neighbourGraph(positions, radius, Infinity, 'edges')
      if ('over' in graph) throw new Error('No limit was set')
      const expected: string[] = []
      for (let i = 0; i < count; i += 1) {
        for (let j = i + 1; j < count; j += 1) {
          if (edgeGap(positions, i, j) <= radius) expected.push(`${i}-${j}`)
        }
      }
      expect(graphPairs(graph)).toEqual(expected.sort())
    }
  })

  it('leaves out every cell without an area', () => {
    const positions = positionsOf([
      [0, 0],
      [2, 0],
    ])
    expect(Array.from(nearestTargetDistances(positions, () => true, 'edges'))).toEqual([
      Number.NaN,
      Number.NaN,
    ])
    const graph = neighbourGraph(positions, 10, Infinity, 'edges')
    expect('over' in graph ? -1 : graph.pairs).toBe(0)
  })
})

describe('median neighbour distance (plan 43)', () => {
  // The kth distance from each placed cell to cells at other places.
  function bruteMedian(positions: CellPositions, k: number): number {
    const { xs, ys } = positions
    const kth: number[] = []
    for (let row = 0; row < xs.length; row += 1) {
      const x = xs[row] ?? 0
      const y = ys[row] ?? 0
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      const distances: number[] = []
      for (let other = 0; other < xs.length; other += 1) {
        const distance = Math.hypot((xs[other] ?? 0) - x, (ys[other] ?? 0) - y)
        if (distance > 0 && Number.isFinite(distance)) distances.push(distance)
      }
      distances.sort((a, b) => a - b)
      const distance = distances[k - 1]
      if (distance !== undefined) kth.push(distance)
    }
    kth.sort((a, b) => a - b)
    return kth[Math.floor(kth.length / 2)] ?? Number.NaN
  }

  it('equals the median over every cell when every cell is sampled', () => {
    fc.assert(
      fc.property(
        fc.array(pointArbitrary, { maxLength: 90 }),
        fc.integer({ min: 1, max: 8 }),
        (points, k) => {
          const positions = positionsOf(points)
          const expected = bruteMedian(positions, k)
          const found = medianNeighbourDistance(positions, k, 1_000)
          if (Number.isNaN(expected)) expect(found).toBeNaN()
          else expect(found).toBeCloseTo(expected, 9)
        },
      ),
      { numRuns: 200 },
    )
  })

  it('samples evenly through the rows', () => {
    // Two halves: cells 1 apart, then cells 3 apart. 64 samples are 32 of
    // each, and the median is the upper middle; 63 are 32 and 31.
    const xs = new Float64Array(20_000)
    const ys = new Float64Array(20_000)
    for (let row = 0; row < 20_000; row += 1) {
      xs[row] = row < 10_000 ? row % 100 : 1_000 + (row % 100) * 3
      ys[row] =
        row < 10_000 ? Math.floor(row / 100) : Math.floor((row - 10_000) / 100) * 3
    }
    expect(medianNeighbourDistance({ xs, ys }, 1, 64)).toBe(3)
    expect(medianNeighbourDistance({ xs, ys }, 1, 63)).toBe(1)
  })
})
