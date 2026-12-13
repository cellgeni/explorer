import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  mulberry32,
  neighbourhoodEnrichment,
  type EnrichmentLabels,
} from './neighbourhoodEnrichment'
import { exactEnrichment, joinCountMoments } from './neighbourhoodExact'
import { neighbourGraph, type NeighbourGraph } from './neighbourSearch'

function graphOf(points: readonly (readonly [number, number])[], radius: number) {
  const graph = neighbourGraph(
    {
      xs: Float64Array.from(points, ([x]) => x),
      ys: Float64Array.from(points, ([, y]) => y),
    },
    radius,
  )
  if ('over' in graph) throw new Error('No limit was set')
  return graph
}

function labelsOf(classes: readonly number[], classCount: number): EnrichmentLabels {
  return { classCount, first: Int32Array.from(classes), extra: new Map() }
}

// Each class pair's count for one labelling, both ways.
function counts(graph: NeighbourGraph, classes: readonly number[], k: number): number[] {
  const result = new Array<number>(k * k).fill(0)
  for (let row = 0; row + 1 < graph.offsets.length; row += 1) {
    for (
      let index = graph.offsets[row] ?? 0;
      index < (graph.offsets[row + 1] ?? 0);
      index += 1
    ) {
      const a = classes[row] ?? -1
      const b = classes[graph.neighbours[index] ?? 0] ?? -1
      if (a < 0 || b < 0) continue
      result[a * k + b] = (result[a * k + b] ?? 0) + 1
      result[b * k + a] = (result[b * k + a] ?? 0) + 1
    }
  }
  return result
}

// The mean and variance of each count over every order of the labels among
// the labelled cells.
function everyShuffle(graph: NeighbourGraph, classes: readonly number[], k: number) {
  const rows = classes.flatMap((a, row) => (a >= 0 ? [row] : []))
  const labels = rows.map((row) => classes[row] ?? -1)
  const sums = new Array<number>(k * k).fill(0)
  const squares = new Array<number>(k * k).fill(0)
  let total = 0
  const permute = (at: number) => {
    if (at === labels.length) {
      const dealt = [...classes]
      rows.forEach((row, index) => {
        dealt[row] = labels[index] ?? -1
      })
      counts(graph, dealt, k).forEach((value, cell) => {
        sums[cell] = (sums[cell] ?? 0) + value
        squares[cell] = (squares[cell] ?? 0) + value * value
      })
      total += 1
      return
    }
    for (let swap = at; swap < labels.length; swap += 1) {
      ;[labels[at], labels[swap]] = [labels[swap] ?? -1, labels[at] ?? -1]
      permute(at + 1)
      ;[labels[at], labels[swap]] = [labels[swap] ?? -1, labels[at] ?? -1]
    }
  }
  permute(0)
  return sums.map((sum, cell) => {
    const mean = sum / total
    return { mean, variance: (squares[cell] ?? 0) / total - mean * mean }
  })
}

describe('exact neighbourhood enrichment (plan 33-D12)', () => {
  it('gives the mean and variance over every shuffle', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: fc.integer({ min: 0, max: 4 }),
            y: fc.integer({ min: 0, max: 4 }),
            // -1: in no class.
            a: fc.integer({ min: -1, max: 2 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.integer({ min: 1, max: 2 }),
        (cells, radius) => {
          fc.pre(cells.filter((cell) => cell.a >= 0).length <= 7)
          const graph = graphOf(
            cells.map(({ x, y }) => [x, y] as const),
            radius,
          )
          const classes = cells.map((cell) => cell.a)
          const exact = exactEnrichment(graph, labelsOf(classes, 3))
          if (exact === null) throw new Error('Every cell is in one class')
          everyShuffle(graph, classes, 3).forEach(({ mean, variance }, cell) => {
            expect(exact.expected[cell]).toBeCloseTo(mean, 9)
            expect(exact.deviation[cell]).toBeCloseTo(Math.sqrt(Math.max(0, variance)), 6)
          })
        },
      ),
      { numRuns: 60 },
    )
  })

  it('leaves cells in several classes to the shuffles', () => {
    const graph = graphOf(
      [
        [0, 0],
        [1, 0],
      ],
      1,
    )
    expect(
      exactEnrichment(graph, {
        classCount: 2,
        first: Int32Array.from([0, 1]),
        extra: new Map([[0, [1]]]),
      }),
    ).toBeNull()
  })

  it('agrees with many shuffles on a slide of cells', () => {
    const random = mulberry32(5)
    const points = Array.from(
      { length: 2_000 },
      () => [random() * 100, random() * 100] as const,
    )
    // Three classes in three bands, and some cells in none.
    const classes = points.map(([x], row) => (row % 7 === 0 ? -1 : Math.floor(x / 34)))
    const graph = graphOf(points, 4)
    const labels = labelsOf(classes, 3)
    const exact = exactEnrichment(graph, labels)
    if (exact === null) throw new Error('Every cell is in one class')
    const shuffled = neighbourhoodEnrichment(graph, labels, { permutations: 1_000 })
    for (let cell = 0; cell < 9; cell += 1) {
      const sd = exact.deviation[cell] ?? 0
      // The shuffles' mean is within a few standard errors, and their
      // spread within 10%.
      expect(
        Math.abs((shuffled.expected[cell] ?? 0) - (exact.expected[cell] ?? 0)),
      ).toBeLessThan((5 * sd) / Math.sqrt(1_000) + 1e-9)
      expect(Math.abs((shuffled.deviation[cell] ?? 0) / sd - 1)).toBeLessThan(0.1)
    }
  })

  it('keeps the variance of a large slide', () => {
    // 1.4 million cells in 25 classes and 29 million pairs, as on the Xenium
    // demo: the terms reach 10^26, and their difference is still the
    // variance.
    const n = 1_413_249
    const s0 = 28_897_458
    const p2 = 28_897_458 * 20
    const { mean, variance } = joinCountMoments(n, 54_939, 61_000, false, s0, p2)
    expect(mean).toBeCloseTo((s0 * 54_939 * 61_000) / (n * (n - 1)), 3)
    expect(variance).toBeGreaterThan(0)
    expect(variance).toBeLessThan(mean * 20)
    // The same with the cells doubled: the variance doubles too, near
    // enough.
    const twice = joinCountMoments(2 * n, 2 * 54_939, 2 * 61_000, false, 2 * s0, 2 * p2)
    expect(twice.variance / variance).toBeCloseTo(2, 2)
  })
})
