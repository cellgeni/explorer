import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  EnrichmentRun,
  EnrichmentShuffler,
  enrichmentResult,
  mergeShuffleStats,
  mulberry32,
  neighbourhoodEnrichment,
  shuffleBlocks,
  type EnrichmentLabels,
  type ShuffleStats,
} from './neighbourhoodEnrichment'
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

function labelsOf(
  classes: readonly (readonly number[])[],
  classCount: number,
): EnrichmentLabels {
  const first = new Int32Array(classes.length).fill(-1)
  const extra = new Map<number, number[]>()
  classes.forEach((rowClasses, row) => {
    const unique = [...new Set(rowClasses)]
    if (unique.length === 0) return
    first[row] = unique[0] ?? -1
    if (unique.length > 1) extra.set(row, unique.slice(1))
  })
  return { classCount, first, extra }
}

// Every pair from each side, for every class of each cell.
function bruteCounts(
  graph: NeighbourGraph,
  classes: readonly (readonly number[])[],
  classCount: number,
): number[] {
  const counts = new Array<number>(classCount * classCount).fill(0)
  for (let row = 0; row + 1 < graph.offsets.length; row += 1) {
    for (
      let index = graph.offsets[row] ?? 0;
      index < (graph.offsets[row + 1] ?? 0);
      index += 1
    ) {
      const other = graph.neighbours[index] ?? 0
      for (const a of new Set(classes[row])) {
        for (const b of new Set(classes[other])) {
          counts[a * classCount + b] = (counts[a * classCount + b] ?? 0) + 1
          counts[b * classCount + a] = (counts[b * classCount + a] ?? 0) + 1
        }
      }
    }
  }
  return counts
}

describe('neighbourhood enrichment (plan 33-D5)', () => {
  it('counts pairs by class both ways, as squidpy does', () => {
    // A row of cells 1 apart: A A B C, and one cell in no class.
    const graph = graphOf(
      [
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
      ],
      1,
    )
    const result = neighbourhoodEnrichment(graph, labelsOf([[0], [0], [1], [2], []], 3), {
      permutations: 0,
    })
    // A–A once (counted twice), A–B once, B–C once; the last pair has no class.
    expect(Array.from(result.observed)).toEqual([2, 1, 0, 1, 0, 1, 0, 1, 0])
    expect(Array.from(result.classSizes)).toEqual([2, 1, 1])
    expect(result.labelledCells).toBe(4)
    expect(result.pairs).toBe(4)
    expect(result.permutations).toBe(0)
    expect(result.zScore.every(Number.isNaN)).toBe(true)
  })

  it('matches a count over every pair, with cells in several classes', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: fc.integer({ min: 0, max: 12 }),
            y: fc.integer({ min: 0, max: 12 }),
            classes: fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 3 }),
          }),
          { maxLength: 60 },
        ),
        // From 1: the app takes no radius of 0, and a radius of 0 makes
        // neighbourGraph build its finest grid, 16 million buckets, which
        // took this test past 5 s on CI. The graph's own test covers 0.
        fc.integer({ min: 1, max: 4 }),
        (cells, radius) => {
          const graph = graphOf(
            cells.map(({ x, y }) => [x, y] as const),
            radius,
          )
          const classes = cells.map((cell) => cell.classes)
          const result = neighbourhoodEnrichment(graph, labelsOf(classes, 4), {
            permutations: 3,
          })
          expect(Array.from(result.observed)).toEqual(bruteCounts(graph, classes, 4))
          expect(result.repeatedCells).toBe(
            classes.filter((rowClasses) => new Set(rowClasses).size > 1).length,
          )
        },
      ),
      { numRuns: 150 },
    )
  })

  it('keeps the class counts in every shuffle', () => {
    const random = mulberry32(7)
    const points = Array.from(
      { length: 300 },
      () => [random() * 30, random() * 30] as const,
    )
    const classes = points.map((_, row) => [row % 3])
    const graph = graphOf(points, 3)
    const run = new EnrichmentRun(graph, labelsOf(classes, 3), { permutations: 400 })
    run.step(Number.POSITIVE_INFINITY)
    const result = run.result()

    // Each class's pairs to any class sum to its cells' neighbours, so a
    // shuffle keeps the total.
    const total = (values: Float64Array) => values.reduce((sum, value) => sum + value, 0)
    expect(total(result.expected)).toBeCloseTo(total(result.observed), 6)

    // Under shuffling the mean is the exact expectation: for a ≠ b,
    // 2E · na · nb / (n (n − 1)); for a = b, 2E · na (na − 1) / (n (n − 1)).
    const n = 300
    const sizes = [100, 100, 100]
    for (let a = 0; a < 3; a += 1) {
      for (let b = 0; b < 3; b += 1) {
        const exact =
          (2 * graph.pairs * (sizes[a] ?? 0) * ((sizes[b] ?? 0) - (a === b ? 1 : 0))) /
          (n * (n - 1))
        const cell = a * 3 + b
        const standardError = (result.deviation[cell] ?? 0) / Math.sqrt(400)
        expect(Math.abs((result.expected[cell] ?? 0) - exact)).toBeLessThan(
          5 * standardError + 1e-9,
        )
      }
    }
  })

  it('finds classes that sit together and apart', () => {
    // Class 0 on the left half, class 1 on the right: each next to its own.
    const points: [number, number][] = []
    const classes: number[][] = []
    for (let x = 0; x < 20; x += 1) {
      for (let y = 0; y < 10; y += 1) {
        points.push([x, y])
        classes.push([x < 10 ? 0 : 1])
      }
    }
    const result = neighbourhoodEnrichment(graphOf(points, 1.5), labelsOf(classes, 2), {
      permutations: 200,
    })
    expect(result.zScore[0]).toBeGreaterThan(10)
    expect(result.zScore[3]).toBeGreaterThan(10)
    expect(result.zScore[1]).toBeLessThan(-10)
    expect(result.zScore[2]).toBe(result.zScore[1])
  })

  it('repeats a result for the same seed, and steps to the end', () => {
    const random = mulberry32(3)
    const points = Array.from(
      { length: 200 },
      () => [random() * 20, random() * 20] as const,
    )
    const labels = labelsOf(
      points.map((_, row) => (row % 5 === 0 ? [] : [row % 4])),
      4,
    )
    const graph = graphOf(points, 2)
    const once = neighbourhoodEnrichment(graph, labels, { permutations: 50, seed: 11 })
    const again = neighbourhoodEnrichment(graph, labels, { permutations: 50, seed: 11 })
    expect(Array.from(again.zScore)).toEqual(Array.from(once.zScore))

    const run = new EnrichmentRun(graph, labels, { permutations: 50, seed: 11 })
    let clock = 0
    const steps: number[] = []
    while (!run.finished) {
      run.step(10, () => (clock += 4))
      steps.push(run.done)
    }
    // Three shuffles a step: 4 ms each, stopping at 10 ms or more.
    expect(steps.slice(0, 3)).toEqual([3, 6, 9])
    expect(Array.from(run.result().zScore)).toEqual(Array.from(once.zScore))
  })

  it('gives the same matrix whichever worker runs each block (33-D11)', () => {
    const random = mulberry32(9)
    const points = Array.from(
      { length: 400 },
      () => [random() * 25, random() * 25] as const,
    )
    // Some cells in two classes, so the shuffles keep them together.
    const labels = labelsOf(
      points.map((_, row) => (row % 9 === 0 ? [row % 3, (row + 1) % 3] : [row % 3])),
      3,
    )
    const graph = graphOf(points, 2)
    const one = neighbourhoodEnrichment(graph, labels, { permutations: 35, seed: 4 })

    // Two workers' shufflers taking the blocks in turn, finishing out of
    // order; the blocks are merged in order.
    const blocks = shuffleBlocks(35)
    expect(blocks.map((block) => block.permutations)).toEqual([10, 10, 10, 5])
    const workers = [
      new EnrichmentShuffler(graph, labels),
      new EnrichmentShuffler(graph, labels),
    ]
    const stats = new Map<number, ShuffleStats>()
    for (const block of [...blocks].reverse()) {
      const worker = workers[block.index % 2]
      if (worker === undefined) throw new Error('Two workers')
      worker.startBlock(block, 4)
      worker.stepUntil(Number.POSITIVE_INFINITY)
      stats.set(block.index, worker.blockStats())
    }
    let merged: ShuffleStats | null = null
    for (const block of blocks) {
      const blockStats = stats.get(block.index)
      if (blockStats === undefined) throw new Error('Every block ran')
      merged = mergeShuffleStats(merged, blockStats)
    }
    const pooled = enrichmentResult(workers[0]?.counts() ?? one, graph, {
      kind: 'shuffles',
      stats: merged,
    })

    expect(pooled.permutations).toBe(35)
    expect(Array.from(pooled.zScore)).toEqual(Array.from(one.zScore))
    expect(Array.from(pooled.expected)).toEqual(Array.from(one.expected))
  })

  it('merges two runs of statistics as one', () => {
    const values = [3, 9, 4, 4, 10, 1, 7]
    const welford = (list: readonly number[]): ShuffleStats => {
      let mean = 0
      let squares = 0
      list.forEach((value, index) => {
        const delta = value - mean
        mean += delta / (index + 1)
        squares += delta * (value - mean)
      })
      return {
        permutations: list.length,
        mean: Float64Array.of(mean),
        squares: Float64Array.of(squares),
      }
    }
    const merged = mergeShuffleStats(
      welford(values.slice(0, 3)),
      welford(values.slice(3)),
    )
    const whole = welford(values)
    expect(merged.permutations).toBe(7)
    expect(merged.mean[0]).toBeCloseTo(whole.mean[0] ?? 0, 12)
    expect(merged.squares[0]).toBeCloseTo(whole.squares[0] ?? 0, 10)
    expect(mergeShuffleStats(null, whole)).toBe(whole)
  })
})
