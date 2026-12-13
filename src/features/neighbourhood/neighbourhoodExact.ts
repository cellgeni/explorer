import type { EnrichmentLabels } from './neighbourhoodEnrichment'
import type { NeighbourGraph } from './neighbourSearch'

// The exact expectation and variance of the neighbourhood counts under
// shuffling (plan 33-D12): join-count statistics, without shuffling. The
// count for classes a and b is T = Σ w_ij [class(i) = a][class(j) = b] over
// ordered pairs of distinct labelled cells, w the neighbour pairs among
// them; shuffling deals the class labels out again among the same cells,
// so each ordered k-tuple of cells takes a given k classes with the
// hypergeometric probability of drawing them without replacement.
//
// E[T] = S0 · P(a, b), and E[T²] sums over pairs of pairs: the same pair
// (S0 of them), the same pair reversed (S0), pairs sharing one cell
// (4 · P2, where P2 = Σ d_i (d_i − 1)) and pairs of four distinct cells
// (S0² − 2 S0 − 4 P2). S0 = Σ d_i counts each pair both ways, and d_i is a
// cell's neighbours among the labelled cells.
//
// Only where each cell is in one class: a cell in several keeps its classes
// together when shuffled, which these sums do not cover, so such a set
// takes the shuffles alone.

export interface ExactEnrichment {
  readonly expected: Float64Array
  readonly deviation: Float64Array
}

export function exactEnrichment(
  graph: NeighbourGraph,
  labels: EnrichmentLabels,
): ExactEnrichment | null {
  if (labels.extra.size > 0) return null
  const classCount = labels.classCount
  const rowCount = graph.offsets.length - 1
  const first = labels.first
  const sizes = new Array<number>(classCount).fill(0)
  let n = 0
  for (let row = 0; row < rowCount; row += 1) {
    const a = first[row] ?? -1
    if (a < 0) continue
    sizes[a] = (sizes[a] ?? 0) + 1
    n += 1
  }

  // Each labelled cell's labelled neighbours.
  const degrees = new Uint32Array(rowCount)
  for (let row = 0; row < rowCount; row += 1) {
    if ((first[row] ?? -1) < 0) continue
    const to = graph.offsets[row + 1] ?? 0
    for (let index = graph.offsets[row] ?? 0; index < to; index += 1) {
      const other = graph.neighbours[index] ?? 0
      if ((first[other] ?? -1) < 0) continue
      degrees[row] = (degrees[row] ?? 0) + 1
      degrees[other] = (degrees[other] ?? 0) + 1
    }
  }
  let s0 = 0
  let p2 = 0
  for (const degree of degrees) {
    s0 += degree
    p2 += degree * (degree - 1)
  }

  const cells = classCount * classCount
  const expected = new Float64Array(cells)
  const deviation = new Float64Array(cells)
  for (let a = 0; a < classCount; a += 1) {
    for (let b = 0; b < classCount; b += 1) {
      const moments = joinCountMoments(n, sizes[a] ?? 0, sizes[b] ?? 0, a === b, s0, p2)
      expected[a * classCount + b] = moments.mean
      deviation[a * classCount + b] = Math.sqrt(Math.max(0, moments.variance))
    }
  }
  return { expected, deviation }
}

// The mean and variance of one class pair's count, from the cells in some
// class (n), the two classes' sizes, and the graph's S0 and P2.
export function joinCountMoments(
  n: number,
  na: number,
  nb: number,
  same: boolean,
  s0: number,
  p2: number,
): { readonly mean: number; readonly variance: number } {
  if (n < 2 || s0 === 0) return { mean: 0, variance: 0 }
  // Numerators of the probabilities that 2, 3 and 4 distinct cells take the
  // classes in turn, over (n)_2, (n)_3 and (n)_4: for the same class
  // (na)_k; for two, na nb, then na nb (nb − 1) + na (na − 1) nb (the two
  // ways three cells can share one), then (na)_2 (nb)_2.
  const pair = same ? na * (na - 1) : na * nb
  const mean = (s0 * pair) / (n * (n - 1))
  if (n < 4) {
    // Too few cells for the exact sums' common denominator; small enough
    // for floating point.
    const triple = same
      ? 4 * na * (na - 1) * (na - 2)
      : na * nb * (nb - 1) + na * (na - 1) * nb
    const quadruple = same
      ? na * (na - 1) * (na - 2) * (na - 3)
      : na * (na - 1) * nb * (nb - 1)
    const disjoint = s0 * s0 - 2 * s0 - 4 * p2
    const square =
      ((same ? 2 : 1) * s0 * pair) / (n * (n - 1)) +
      (n >= 3 && p2 > 0 ? (p2 * triple) / (n * (n - 1) * (n - 2)) : 0) +
      (disjoint > 0 ? (disjoint * quadruple) / (n * (n - 1) * (n - 2) * (n - 3)) : 0)
    return { mean, variance: square - mean * mean }
  }

  // Exactly, as the variance is a small difference of large terms: over
  // (n)_2 (n)_4, which (n)_2, (n)_3, (n)_4 and (n)_2² all divide into.
  const N = BigInt(n)
  const A = BigInt(na)
  const B = BigInt(nb)
  const S0 = BigInt(s0)
  const P2 = BigInt(p2)
  const n2 = N * (N - 1n)
  const n4 = n2 * (N - 2n) * (N - 3n)
  const pairBig = same ? A * (A - 1n) : A * B
  const tripleBig = same
    ? 4n * A * (A - 1n) * (A - 2n)
    : A * B * (B - 1n) + A * (A - 1n) * B
  const quadrupleBig = same
    ? A * (A - 1n) * (A - 2n) * (A - 3n)
    : A * (A - 1n) * B * (B - 1n)
  const disjoint = S0 * S0 - 2n * S0 - 4n * P2
  const numerator =
    (same ? 2n : 1n) * S0 * pairBig * n4 +
    P2 * tripleBig * n2 * (N - 3n) +
    disjoint * quadrupleBig * n2 -
    S0 * S0 * pairBig * pairBig * (N - 2n) * (N - 3n)
  return { mean, variance: bigRatio(numerator, n2 * n4) }
}

// numerator / denominator as a number, keeping its significant digits when
// both are past what a number holds exactly.
function bigRatio(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0
  const scale = 10n ** 18n
  const whole = (numerator * scale) / denominator
  return Number(whole) / 1e18
}
