import {
  medianNeighbourDistance,
  neighbourGraph,
  type CellPositions,
} from './neighbourSearch'

// Distinct colours (plan 43): each cell takes one of DISTINCT_COLOR_COUNT
// colours that no cell near it has, so neighbouring cells can be told apart.
// Cells are near when their centres are at most NEIGHBOUR_REACH times the
// median distance from a cell to its NEIGHBOUR_RANK-th nearest apart. Each
// cell prefers a colour its row picks, so
// the colours look varied rather than a few repeated in a pattern, and takes
// another only when a neighbour has that one.

export const DISTINCT_COLOR_COUNT = 12
// No colour index: a cell without a position.
export const NO_DISTINCT_COLOR = 255
// Packed cells touch about six others, so the sixth nearest is about as far
// as a touching cell is; a little farther takes in the touching cells a
// cell's shape or size puts farther away.
export const NEIGHBOUR_RANK = 6
export const NEIGHBOUR_REACH = 1.25
// Pairs held at most; past it each cell keeps the colour its row picks
// (8 bytes a pair while counting and storing).
export const DISTINCT_PAIR_LIMIT = 40_000_000

export interface DistinctColoring {
  // A colour index per row, or NO_DISTINCT_COLOR.
  readonly indices: Uint8Array
  // Centres at most this far apart have different colours, in the positions'
  // unit; NaN when no two cells are apart.
  readonly radius: number
  // Cells whose neighbours had every colour: each took the colour whose
  // nearest neighbour having it is farthest.
  readonly crowded: number
  // Over the pair limit: the colours are the rows' picks, which neighbours
  // may share.
  readonly overPairLimit: boolean
}

export interface DistinctColoringOptions {
  readonly pairLimit?: number
  readonly neighbourRank?: number
  readonly neighbourReach?: number
}

export function distinctColoring(
  positions: CellPositions,
  {
    pairLimit = DISTINCT_PAIR_LIMIT,
    neighbourRank = NEIGHBOUR_RANK,
    neighbourReach = NEIGHBOUR_REACH,
  }: DistinctColoringOptions = {},
): DistinctColoring {
  const { xs, ys } = positions
  const count = xs.length
  const indices = new Uint8Array(count).fill(NO_DISTINCT_COLOR)
  let placed = 0
  for (let row = 0; row < count; row += 1) {
    if (Number.isFinite(xs[row]) && Number.isFinite(ys[row])) {
      indices[row] = preferredColor(row)
      placed += 1
    }
  }

  // With fewer cells than the rank, the farthest other cell is the reach, so
  // every cell is every other's neighbour.
  const rank = Math.min(neighbourRank, placed - 1)
  const radius =
    rank < 1 ? Number.NaN : medianNeighbourDistance(positions, rank) * neighbourReach
  // Too few cells apart to say: each keeps its pick.
  if (!Number.isFinite(radius)) {
    return { indices, radius: Number.NaN, crowded: 0, overPairLimit: false }
  }

  const graph = neighbourGraph(positions, radius, pairLimit)
  if ('over' in graph) {
    return { indices, radius, crowded: 0, overPairLimit: true }
  }

  // Rows are coloured last to first, so the rows each lists (those after it)
  // are coloured already.
  const { offsets, neighbours } = graph
  const nearestOfColor = new Float64Array(DISTINCT_COLOR_COUNT)
  let crowded = 0

  for (let row = count - 1; row >= 0; row -= 1) {
    if (indices[row] === NO_DISTINCT_COLOR) continue
    const from = offsets[row] ?? 0
    const to = offsets[row + 1] ?? 0
    let used = 0
    for (let at = from; at < to; at += 1) {
      used |= 1 << (indices[neighbours[at] ?? 0] ?? 0)
    }

    const preferred = indices[row] ?? 0
    if ((used & (1 << preferred)) === 0) continue

    const free = DISTINCT_COLOR_COUNT - popCount(used)
    if (free > 0) {
      // The free colours in turn from the row's pick, chosen by its hash,
      // so neighbours displaced from one colour spread over the others.
      let skip = rowHash(row ^ 0x5bd1e995) % free
      for (let step = 1; step <= DISTINCT_COLOR_COUNT; step += 1) {
        const color = (preferred + step) % DISTINCT_COLOR_COUNT
        if ((used & (1 << color)) !== 0) continue
        if (skip === 0) {
          indices[row] = color
          break
        }
        skip -= 1
      }
      continue
    }

    crowded += 1
    nearestOfColor.fill(Number.POSITIVE_INFINITY)
    const x = xs[row] ?? 0
    const y = ys[row] ?? 0
    for (let at = from; at < to; at += 1) {
      const other = neighbours[at] ?? 0
      const color = indices[other] ?? 0
      const dx = (xs[other] ?? 0) - x
      const dy = (ys[other] ?? 0) - y
      const squared = dx * dx + dy * dy
      if (squared < (nearestOfColor[color] ?? 0)) nearestOfColor[color] = squared
    }
    let farthest = preferred
    for (let color = 0; color < DISTINCT_COLOR_COUNT; color += 1) {
      if ((nearestOfColor[color] ?? 0) > (nearestOfColor[farthest] ?? 0)) {
        farthest = color
      }
    }
    indices[row] = farthest
  }

  return { indices, radius, crowded, overPairLimit: false }
}

// The colour a row picks: the same for the row in every run.
function preferredColor(row: number): number {
  return rowHash(row) % DISTINCT_COLOR_COUNT
}

// A 32-bit integer hash (lowbias32), spreading consecutive rows.
function rowHash(value: number): number {
  let hash = value >>> 0
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x7feb352d)
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x846ca68b)
  hash ^= hash >>> 16
  return hash >>> 0
}

function popCount(bits: number): number {
  let count = 0
  for (let rest = bits; rest !== 0; rest &= rest - 1) count += 1
  return count
}
