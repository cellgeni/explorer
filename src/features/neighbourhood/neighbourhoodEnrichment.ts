import type { NeighbourGraph } from './neighbourSearch'

// Neighbourhood enrichment (plan 33-D5), as squidpy's `nhood_enrichment`
// defines it: for each pair of classes, the neighbour pairs from cells of
// one to cells of the other, counted both ways, so a pair within a class
// counts twice. The classes are then shuffled among the cells that have
// one, and the counts taken again; the z-score is the observed count less
// the shuffles' mean, over their standard deviation (ddof 0). A cell in
// no class takes no part; a cell in several counts in each, and keeps its
// classes together when shuffled.

export interface EnrichmentLabels {
  readonly classCount: number
  // Each row's first class, or -1.
  readonly first: Int32Array
  // Rows in more than one class: their further classes.
  readonly extra: ReadonlyMap<number, readonly number[]>
}

export interface EnrichmentResult {
  readonly classCount: number
  // K × K, row-major: [a * K + b] counts pairs from class a cells to class
  // b cells.
  readonly observed: Float64Array
  // The shuffles' mean and standard deviation.
  readonly expected: Float64Array
  readonly deviation: Float64Array
  // NaN where the shuffles never varied.
  readonly zScore: Float64Array
  // Cells per class.
  readonly classSizes: Uint32Array
  // Cells in some class, and in more than one.
  readonly labelledCells: number
  readonly repeatedCells: number
  readonly permutations: number
  readonly radius: number
  // Neighbour pairs among every cell with a position.
  readonly pairs: number
}

export interface EnrichmentOptions {
  readonly permutations: number
  readonly seed?: number
}

// Shuffles run in steps so a worker can report progress and take a cancel
// between them.
export class EnrichmentRun {
  readonly permutations: number
  readonly #graph: NeighbourGraph
  readonly #classCount: number
  readonly #observed: Float64Array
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
  readonly #mean: Float64Array
  readonly #squares: Float64Array
  readonly #random: () => number
  #done = 0

  constructor(
    graph: NeighbourGraph,
    labels: EnrichmentLabels,
    options: EnrichmentOptions,
  ) {
    const rowCount = graph.offsets.length - 1
    const classCount = labels.classCount
    this.permutations = Math.max(0, Math.floor(options.permutations))
    this.#graph = graph
    this.#classCount = classCount
    this.#random = mulberry32(options.seed ?? 1)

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
    for (let slot = 0; slot < labelled.length; slot += 1) this.#order[slot] = slot
    this.#counts = new Float64Array(classCount * classCount)
    this.#mean = new Float64Array(classCount * classCount)
    this.#squares = new Float64Array(classCount * classCount)

    this.#assign()
    this.#count()
    this.#observed = this.#counts.slice()
  }

  get done(): number {
    return this.#done
  }

  get finished(): boolean {
    return this.#done >= this.permutations
  }

  // Shuffles until `budgetMs` has passed (at least one), or all are done.
  step(budgetMs: number, now: () => number = () => performance.now()): void {
    const startedAt = now()
    while (!this.finished) {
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
      if (now() - startedAt >= budgetMs) return
    }
  }

  result(): EnrichmentResult {
    const cells = this.#classCount * this.#classCount
    const deviation = new Float64Array(cells)
    const zScore = new Float64Array(cells)
    for (let cell = 0; cell < cells; cell += 1) {
      const sd =
        this.#done === 0 ? Number.NaN : Math.sqrt((this.#squares[cell] ?? 0) / this.#done)
      deviation[cell] = sd
      zScore[cell] =
        sd > 0 ? ((this.#observed[cell] ?? 0) - (this.#mean[cell] ?? 0)) / sd : Number.NaN
    }
    return {
      classCount: this.#classCount,
      observed: this.#observed,
      expected:
        this.#done === 0 ? new Float64Array(cells).fill(Number.NaN) : this.#mean.slice(),
      deviation,
      zScore,
      classSizes: this.#classSizes,
      labelledCells: this.#labelledCells,
      repeatedCells: this.#repeatedCells,
      permutations: this.#done,
      radius: this.#graph.radius,
      pairs: this.#graph.pairs,
    }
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
