import type { ExactEnrichment } from './neighbourhoodExact'
import type { NeighbourGraph, NeighbourMeasure } from './neighbourSearch'

export type { NeighbourMeasure } from './neighbourSearch'

// Neighbourhood enrichment (plan 33-D5), as squidpy's `nhood_enrichment`
// defines it: for each pair of classes, the neighbour pairs from cells of
// one to cells of the other, counted both ways, so a pair within a class
// counts twice. The classes are then shuffled among the cells that have
// one, and the counts taken again; the z-score is the observed count less
// the shuffles' mean, over their standard deviation (ddof 0). A cell in
// no class takes no part; a cell in several counts in each, and keeps its
// classes together when shuffled.
//
// The shuffles run in blocks (33-D11), each seeded from the run's seed and
// its own index and started from the cells' own order, so a block gives the
// same counts whichever worker runs it. Blocks' statistics are merged in
// block order, so any number of workers gives the same matrix.

export interface EnrichmentLabels {
  readonly classCount: number
  // Each row's first class, or -1.
  readonly first: Int32Array
  // Rows in more than one class: their further classes.
  readonly extra: ReadonlyMap<number, readonly number[]>
}

// What the z-scores are measured against: the shuffles' mean and spread,
// or the exact expectation and variance under shuffling (33-D12).
export type EnrichmentBasis = 'shuffles' | 'exact'

export interface EnrichmentResult {
  readonly classCount: number
  // K × K, row-major: [a * K + b] counts pairs from class a cells to class
  // b cells.
  readonly observed: Float64Array
  // The expected count and its standard deviation, from the basis.
  readonly expected: Float64Array
  readonly deviation: Float64Array
  // NaN where the count cannot vary.
  readonly zScore: Float64Array
  readonly basis: EnrichmentBasis
  // Cells per class.
  readonly classSizes: Uint32Array
  // Cells in some class, and in more than one.
  readonly labelledCells: number
  readonly repeatedCells: number
  readonly permutations: number
  readonly radius: number
  readonly measure: NeighbourMeasure
  // Neighbour pairs among every cell with a position.
  readonly pairs: number
}

export interface EnrichmentOptions {
  readonly permutations: number
  readonly seed?: number
}

// Shuffles per block: about 0.6 s on the Xenium demo, so a worker of a pool
// asks for its next block often enough to share the last ones out.
export const SHUFFLES_PER_BLOCK = 10

export interface ShuffleBlock {
  readonly index: number
  readonly permutations: number
}

// The blocks that make up `permutations` shuffles, in order.
export function shuffleBlocks(permutations: number): ShuffleBlock[] {
  const total = Math.max(0, Math.floor(permutations))
  const blocks: ShuffleBlock[] = []
  for (let start = 0; start < total; start += SHUFFLES_PER_BLOCK) {
    blocks.push({
      index: blocks.length,
      permutations: Math.min(SHUFFLES_PER_BLOCK, total - start),
    })
  }
  return blocks
}

// A block's seed, from the run's seed and the block's index.
export function blockSeed(seed: number, index: number): number {
  return (Math.imul(seed >>> 0, 0x9e3779b1) + Math.imul(index + 1, 0x85ebca6b)) >>> 0
}

// The shuffles' running statistics, per pair of classes: how many, their
// mean, and the sum of squared differences from it (Welford's M2).
export interface ShuffleStats {
  readonly permutations: number
  readonly mean: Float64Array
  readonly squares: Float64Array
}

// One set of statistics from two (Chan, Golub and LeVeque's pairwise
// update), `later` after `earlier`.
export function mergeShuffleStats(
  earlier: ShuffleStats | null,
  later: ShuffleStats,
): ShuffleStats {
  if (earlier === null || earlier.permutations === 0) return later
  if (later.permutations === 0) return earlier
  const n = earlier.permutations + later.permutations
  const mean = new Float64Array(later.mean.length)
  const squares = new Float64Array(later.mean.length)
  for (let cell = 0; cell < mean.length; cell += 1) {
    const a = earlier.mean[cell] ?? 0
    const delta = (later.mean[cell] ?? 0) - a
    mean[cell] = a + (delta * later.permutations) / n
    squares[cell] =
      (earlier.squares[cell] ?? 0) +
      (later.squares[cell] ?? 0) +
      (delta * delta * earlier.permutations * later.permutations) / n
  }
  return { permutations: n, mean, squares }
}

// The counts that every result shares, whatever its basis.
export interface EnrichmentCounts {
  readonly classCount: number
  readonly observed: Float64Array
  readonly classSizes: Uint32Array
  readonly labelledCells: number
  readonly repeatedCells: number
}

// A result from the observed counts and a basis: the shuffles' statistics,
// or the exact expectation where there are no shuffles.
export function enrichmentResult(
  counts: EnrichmentCounts,
  graph: Pick<NeighbourGraph, 'radius' | 'measure' | 'pairs'>,
  basis:
    | { readonly kind: 'shuffles'; readonly stats: ShuffleStats | null }
    | { readonly kind: 'exact'; readonly exact: ExactEnrichment },
): EnrichmentResult {
  const cells = counts.classCount * counts.classCount
  const expected = new Float64Array(cells).fill(Number.NaN)
  const deviation = new Float64Array(cells).fill(Number.NaN)
  let permutations = 0
  if (basis.kind === 'exact') {
    expected.set(basis.exact.expected)
    deviation.set(basis.exact.deviation)
  } else if (basis.stats !== null && basis.stats.permutations > 0) {
    permutations = basis.stats.permutations
    for (let cell = 0; cell < cells; cell += 1) {
      expected[cell] = basis.stats.mean[cell] ?? Number.NaN
      deviation[cell] = Math.sqrt((basis.stats.squares[cell] ?? 0) / permutations)
    }
  }
  const zScore = new Float64Array(cells)
  for (let cell = 0; cell < cells; cell += 1) {
    const sd = deviation[cell] ?? Number.NaN
    zScore[cell] =
      sd > 0 ? ((counts.observed[cell] ?? 0) - (expected[cell] ?? 0)) / sd : Number.NaN
  }
  return {
    ...counts,
    expected,
    deviation,
    zScore,
    basis: basis.kind,
    permutations,
    radius: graph.radius,
    measure: graph.measure,
    pairs: graph.pairs,
  }
}

// Counts the pairs by class for the cells' own classes, then for blocks of
// shuffles of them. A worker of a pool holds one, and runs the blocks it
// is given in steps.
export class EnrichmentShuffler {
  readonly #graph: NeighbourGraph
  readonly #classCount: number
  readonly #classSizes: Uint32Array
  readonly #labelledCells: number
  readonly #repeatedCells: number
  // Rows with a class, and each one's classes as a slot to shuffle.
  readonly #labelledRows: Uint32Array
  readonly #slotFirst: Int32Array
  // Slot s's further classes are extraClasses[extraStart[s] .. extraStart[s + 1]].
  readonly #extraStart: Uint32Array
  readonly #extraClasses: Int32Array
  readonly #hasExtra: boolean
  // The shuffle: each row's class and slot (for further classes).
  readonly #rowFirst: Int32Array
  readonly #rowSlot: Int32Array
  readonly #order: Uint32Array
  readonly #counts: Float64Array
  #observed: Float64Array | null = null
  // The block under way.
  #random: () => number = mulberry32(1)
  #blockPermutations = 0
  #done = 0
  #mean: Float64Array
  #squares: Float64Array

  constructor(graph: NeighbourGraph, labels: EnrichmentLabels) {
    const rowCount = graph.offsets.length - 1
    const classCount = labels.classCount
    this.#graph = graph
    this.#classCount = classCount

    const labelled: number[] = []
    for (let row = 0; row < rowCount; row += 1) {
      if ((labels.first[row] ?? -1) >= 0) labelled.push(row)
    }
    this.#labelledRows = Uint32Array.from(labelled)
    this.#labelledCells = labelled.length
    this.#slotFirst = new Int32Array(labelled.length)
    this.#extraStart = new Uint32Array(labelled.length + 1)
    const extraClasses: number[] = []
    this.#classSizes = new Uint32Array(classCount)
    let repeated = 0
    labelled.forEach((row, slot) => {
      const first = labels.first[row] ?? -1
      this.#slotFirst[slot] = first
      this.#classSizes[first] = (this.#classSizes[first] ?? 0) + 1
      const more = labels.extra.get(row)
      if (more !== undefined && more.length > 0) {
        repeated += 1
        for (const classIndex of more) {
          extraClasses.push(classIndex)
          this.#classSizes[classIndex] = (this.#classSizes[classIndex] ?? 0) + 1
        }
      }
      this.#extraStart[slot + 1] = extraClasses.length
    })
    this.#extraClasses = Int32Array.from(extraClasses)
    this.#hasExtra = repeated > 0
    this.#repeatedCells = repeated

    this.#rowFirst = new Int32Array(rowCount).fill(-1)
    this.#rowSlot = new Int32Array(rowCount).fill(-1)
    this.#order = new Uint32Array(labelled.length)
    this.#counts = new Float64Array(classCount * classCount)
    this.#mean = new Float64Array(classCount * classCount)
    this.#squares = new Float64Array(classCount * classCount)
  }

  // The observed counts and the class sizes, counted on first use.
  counts(): EnrichmentCounts {
    if (this.#observed === null) {
      this.#resetOrder()
      this.#assign()
      this.#count()
      this.#observed = this.#counts.slice()
    }
    return {
      classCount: this.#classCount,
      observed: this.#observed,
      classSizes: this.#classSizes,
      labelledCells: this.#labelledCells,
      repeatedCells: this.#repeatedCells,
    }
  }

  // Starts a block from the cells' own order, with the block's seed.
  startBlock(block: ShuffleBlock, seed: number): void {
    this.#resetOrder()
    this.#random = mulberry32(blockSeed(seed, block.index))
    this.#blockPermutations = Math.max(0, Math.floor(block.permutations))
    this.#done = 0
    this.#mean = new Float64Array(this.#classCount * this.#classCount)
    this.#squares = new Float64Array(this.#classCount * this.#classCount)
  }

  get blockDone(): number {
    return this.#done
  }

  get blockFinished(): boolean {
    return this.#done >= this.#blockPermutations
  }

  // Shuffles until `deadline` (at least one), or until the block is done;
  // true when the deadline has passed.
  stepUntil(deadline: number, now: () => number = () => performance.now()): boolean {
    while (!this.blockFinished) {
      this.#shuffle()
      this.#assign()
      this.#count()
      this.#done += 1
      // Welford's running mean and sum of squares.
      const n = this.#done
      for (let cell = 0; cell < this.#counts.length; cell += 1) {
        const value = this.#counts[cell] ?? 0
        const mean = this.#mean[cell] ?? 0
        const delta = value - mean
        const next = mean + delta / n
        this.#mean[cell] = next
        this.#squares[cell] = (this.#squares[cell] ?? 0) + delta * (value - next)
      }
      if (now() >= deadline) return true
    }
    return false
  }

  blockStats(): ShuffleStats {
    return {
      permutations: this.#done,
      mean: this.#mean.slice(),
      squares: this.#squares.slice(),
    }
  }

  #resetOrder(): void {
    for (let slot = 0; slot < this.#order.length; slot += 1) this.#order[slot] = slot
  }

  // Fisher–Yates over the slots.
  #shuffle(): void {
    const order = this.#order
    for (let index = order.length - 1; index > 0; index -= 1) {
      const other = Math.floor(this.#random() * (index + 1))
      const swap = order[index] ?? 0
      order[index] = order[other] ?? 0
      order[other] = swap
    }
  }

  // Each labelled row takes the classes of its slot in the shuffle.
  #assign(): void {
    const rows = this.#labelledRows
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index] ?? 0
      const slot = this.#order[index] ?? 0
      this.#rowFirst[row] = this.#slotFirst[slot] ?? -1
      if (this.#hasExtra) {
        this.#rowSlot[row] =
          (this.#extraStart[slot + 1] ?? 0) > (this.#extraStart[slot] ?? 0) ? slot : -1
      }
    }
  }

  // Pairs by class, each pair counted once, then both ways.
  #count(): void {
    const classCount = this.#classCount
    const counts = this.#counts
    const { offsets, neighbours } = this.#graph
    const first = this.#rowFirst
    const rowCount = offsets.length - 1
    counts.fill(0)

    if (!this.#hasExtra) {
      for (let row = 0; row < rowCount; row += 1) {
        const a = first[row] ?? -1
        if (a < 0) continue
        const base = a * classCount
        const to = offsets[row + 1] ?? 0
        for (let index = offsets[row] ?? 0; index < to; index += 1) {
          const b = first[neighbours[index] ?? 0] ?? -1
          if (b >= 0) counts[base + b] = (counts[base + b] ?? 0) + 1
        }
      }
    } else {
      const slots = this.#rowSlot
      for (let row = 0; row < rowCount; row += 1) {
        if ((first[row] ?? -1) < 0) continue
        const to = offsets[row + 1] ?? 0
        for (let index = offsets[row] ?? 0; index < to; index += 1) {
          const other = neighbours[index] ?? 0
          if ((first[other] ?? -1) < 0) continue
          this.#countPair(
            first[row] ?? 0,
            slots[row] ?? -1,
            first[other] ?? 0,
            slots[other] ?? -1,
          )
        }
      }
    }

    // Both ways: [a][b] + [b][a].
    for (let a = 0; a < classCount; a += 1) {
      for (let b = a; b < classCount; b += 1) {
        const ab = a * classCount + b
        const ba = b * classCount + a
        const total = (counts[ab] ?? 0) + (counts[ba] ?? 0)
        counts[ab] = total
        counts[ba] = total
      }
    }
  }

  #countPair(aFirst: number, aSlot: number, bFirst: number, bSlot: number): void {
    const classCount = this.#classCount
    const counts = this.#counts
    const starts = this.#extraStart
    const extras = this.#extraClasses
    const aFrom = aSlot < 0 ? 0 : (starts[aSlot] ?? 0)
    const aTo = aSlot < 0 ? 0 : (starts[aSlot + 1] ?? 0)
    const bFrom = bSlot < 0 ? 0 : (starts[bSlot] ?? 0)
    const bTo = bSlot < 0 ? 0 : (starts[bSlot + 1] ?? 0)
    // The first class, then the further ones (index aFrom - 1 is the first).
    for (let i = aFrom - 1; i < aTo; i += 1) {
      const a = i < aFrom ? aFirst : (extras[i] ?? 0)
      for (let j = bFrom - 1; j < bTo; j += 1) {
        const b = j < bFrom ? bFirst : (extras[j] ?? 0)
        const cell = a * classCount + b
        counts[cell] = (counts[cell] ?? 0) + 1
      }
    }
  }
}

// Every block on this thread, in order, in steps: a worker without a pool
// runs one, as do tests.
export class EnrichmentRun {
  readonly permutations: number
  readonly #graph: NeighbourGraph
  readonly #seed: number
  readonly #shuffler: EnrichmentShuffler
  readonly #blocks: readonly ShuffleBlock[]
  #block = 0
  #stats: ShuffleStats | null = null

  constructor(
    graph: NeighbourGraph,
    labels: EnrichmentLabels,
    options: EnrichmentOptions,
  ) {
    this.#graph = graph
    this.#seed = options.seed ?? 1
    this.#shuffler = new EnrichmentShuffler(graph, labels)
    this.#shuffler.counts()
    this.#blocks = shuffleBlocks(options.permutations)
    this.permutations = this.#blocks.reduce((sum, block) => sum + block.permutations, 0)
    const first = this.#blocks[0]
    if (first !== undefined) this.#shuffler.startBlock(first, this.#seed)
  }

  get done(): number {
    return (this.#stats?.permutations ?? 0) + this.#shuffler.blockDone
  }

  get finished(): boolean {
    return this.#block >= this.#blocks.length
  }

  // Shuffles until `budgetMs` has passed (at least one), or all are done.
  step(budgetMs: number, now: () => number = () => performance.now()): void {
    const deadline = now() + budgetMs
    while (!this.finished) {
      const timeUp = this.#shuffler.stepUntil(deadline, now)
      if (this.#shuffler.blockFinished) {
        this.#stats = mergeShuffleStats(this.#stats, this.#shuffler.blockStats())
        this.#block += 1
        const next = this.#blocks[this.#block]
        if (next !== undefined) this.#shuffler.startBlock(next, this.#seed)
      }
      if (timeUp) return
    }
  }

  counts(): EnrichmentCounts {
    return this.#shuffler.counts()
  }

  result(): EnrichmentResult {
    return enrichmentResult(this.#shuffler.counts(), this.#graph, {
      kind: 'shuffles',
      stats: this.#stats,
    })
  }
}

// Every shuffle at once, for tests and small datasets.
export function neighbourhoodEnrichment(
  graph: NeighbourGraph,
  labels: EnrichmentLabels,
  options: EnrichmentOptions,
): EnrichmentResult {
  const run = new EnrichmentRun(graph, labels, options)
  while (!run.finished) run.step(Number.POSITIVE_INFINITY)
  return run.result()
}

// A small seeded generator, so the same inputs shuffle the same way and a
// result can be repeated.
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}
