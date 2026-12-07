// Neighbour searches over cell centres (plan 33-D1, D2): the distance from
// every cell to the nearest other cell of a set of targets, through a static
// k-d tree over the targets, and the pairs of cells within a radius of each
// other, through a bucket grid as wide as the radius. Positions are the
// overview's, in the dataset's length unit; a cell without a finite
// position takes no part. Both run in workers: the Cell Query worker for
// distances, the neighbourhood worker for the enrichment's pairs.

export interface CellPositions {
  readonly xs: Float64Array
  readonly ys: Float64Array
}

// Targets per leaf of the tree.
const LEAF_SIZE = 8

interface NearestTree {
  // Target rows, reordered so each node's targets are a run.
  readonly rows: Uint32Array
  // Per node: its run of `rows`, the box around its targets, and for a
  // branch its two children; -1 for a leaf.
  readonly start: Uint32Array
  readonly end: Uint32Array
  readonly minX: Float64Array
  readonly maxX: Float64Array
  readonly minY: Float64Array
  readonly maxY: Float64Array
  readonly left: Int32Array
  readonly right: Int32Array
}

// The distance from each row to the nearest target that is not the row
// itself; NaN where there is none, or the row has no position.
export function nearestTargetDistances(
  positions: CellPositions,
  isTarget: (row: number) => boolean,
): Float64Array {
  const { xs, ys } = positions
  const count = xs.length
  const distances = new Float64Array(count).fill(Number.NaN)
  const targets: number[] = []
  for (let row = 0; row < count; row += 1) {
    if (isTarget(row) && hasPosition(xs, ys, row)) targets.push(row)
  }
  if (targets.length === 0) return distances

  const tree = buildNearestTree(xs, ys, Uint32Array.from(targets))
  const stackNodes = new Int32Array(128)
  const stackBounds = new Float64Array(128)

  for (let row = 0; row < count; row += 1) {
    if (!hasPosition(xs, ys, row)) continue
    const squared = nearestSquared(
      tree,
      xs,
      ys,
      xs[row] ?? 0,
      ys[row] ?? 0,
      row,
      stackNodes,
      stackBounds,
    )
    if (squared !== Number.POSITIVE_INFINITY) distances[row] = Math.sqrt(squared)
  }

  return distances
}

// The median distance from a cell to its `k`th nearest cell at another place,
// over up to `sampleSize` cells spread evenly through the rows. NaN when no
// sampled cell has `k` others apart from it.
export function medianNeighbourDistance(
  positions: CellPositions,
  k: number,
  sampleSize = 4_096,
): number {
  const { xs, ys } = positions
  const positioned: number[] = []
  for (let row = 0; row < xs.length; row += 1) {
    if (hasPosition(xs, ys, row)) positioned.push(row)
  }
  if (positioned.length <= k) return Number.NaN

  const tree = buildNearestTree(xs, ys, Uint32Array.from(positioned))
  const stackNodes = new Int32Array(128)
  const stackBounds = new Float64Array(128)
  const best = new Float64Array(k)
  const step = Math.max(1, positioned.length / sampleSize)
  const distances: number[] = []

  for (let at = 0; at < positioned.length; at += step) {
    const row = positioned[Math.floor(at)] ?? 0
    const squared = kthNearestSquared(
      tree,
      xs,
      ys,
      xs[row] ?? 0,
      ys[row] ?? 0,
      best,
      stackNodes,
      stackBounds,
    )
    if (squared !== Number.POSITIVE_INFINITY) distances.push(Math.sqrt(squared))
  }
  if (distances.length === 0) return Number.NaN

  distances.sort((a, b) => a - b)
  return distances[Math.floor(distances.length / 2)] ?? Number.NaN
}

function hasPosition(xs: Float64Array, ys: Float64Array, row: number): boolean {
  return Number.isFinite(xs[row]) && Number.isFinite(ys[row])
}

function buildNearestTree(
  xs: Float64Array,
  ys: Float64Array,
  rows: Uint32Array,
): NearestTree {
  // A median split halves a run, so the tree has under 4n / LEAF_SIZE nodes.
  const capacity = Math.max(1, Math.ceil((4 * rows.length) / LEAF_SIZE) + 1)
  const tree: NearestTree = {
    rows,
    start: new Uint32Array(capacity),
    end: new Uint32Array(capacity),
    minX: new Float64Array(capacity),
    maxX: new Float64Array(capacity),
    minY: new Float64Array(capacity),
    maxY: new Float64Array(capacity),
    left: new Int32Array(capacity).fill(-1),
    right: new Int32Array(capacity).fill(-1),
  }
  let nodeCount = 0

  const build = (from: number, to: number): number => {
    const node = nodeCount
    nodeCount += 1
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let index = from; index < to; index += 1) {
      const row = rows[index] ?? 0
      const x = xs[row] ?? 0
      const y = ys[row] ?? 0
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    tree.start[node] = from
    tree.end[node] = to
    tree.minX[node] = minX
    tree.maxX[node] = maxX
    tree.minY[node] = minY
    tree.maxY[node] = maxY
    // A leaf when small, or when every target is at one point.
    if (to - from <= LEAF_SIZE || (maxX === minX && maxY === minY)) return node

    const coordinates = maxX - minX >= maxY - minY ? xs : ys
    const middle = (from + to) >>> 1
    selectNth(rows, coordinates, from, to, middle)
    tree.left[node] = build(from, middle)
    tree.right[node] = build(middle, to)
    return node
  }

  build(0, rows.length)
  return tree
}

// Reorders rows[from, to) so the one at `nth` is where a sort by the
// coordinate would put it, with none greater before it and none less after
// (Hoare's partition, which copes with many equal coordinates).
function selectNth(
  rows: Uint32Array,
  coordinates: Float64Array,
  from: number,
  to: number,
  nth: number,
): void {
  let low = from
  let high = to - 1

  while (high > low) {
    const middle = (low + high) >>> 1
    const pivot = medianOfThree(
      coordinates[rows[low] ?? 0] ?? 0,
      coordinates[rows[middle] ?? 0] ?? 0,
      coordinates[rows[high] ?? 0] ?? 0,
    )
    let i = low
    let j = high
    while (i <= j) {
      while ((coordinates[rows[i] ?? 0] ?? 0) < pivot) i += 1
      while ((coordinates[rows[j] ?? 0] ?? 0) > pivot) j -= 1
      if (i <= j) {
        const swap = rows[i] ?? 0
        rows[i] = rows[j] ?? 0
        rows[j] = swap
        i += 1
        j -= 1
      }
    }
    if (nth <= j) high = j
    else if (nth >= i) low = i
    else return
  }
}

function medianOfThree(a: number, b: number, c: number): number {
  return a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b
}

// The squared distance from (x, y) to the nearest target other than
// `exclude`, or Infinity. Nodes are skipped when their box is no nearer
// than the best so far.
function nearestSquared(
  tree: NearestTree,
  xs: Float64Array,
  ys: Float64Array,
  x: number,
  y: number,
  exclude: number,
  stackNodes: Int32Array,
  stackBounds: Float64Array,
): number {
  let best = Number.POSITIVE_INFINITY
  stackNodes[0] = 0
  stackBounds[0] = boxSquared(tree, 0, x, y)
  let depth = 1

  while (depth > 0) {
    depth -= 1
    const node = stackNodes[depth] ?? 0
    if ((stackBounds[depth] ?? 0) >= best) continue

    const leftChild = tree.left[node] ?? -1
    if (leftChild < 0) {
      const to = tree.end[node] ?? 0
      for (let index = tree.start[node] ?? 0; index < to; index += 1) {
        const row = tree.rows[index] ?? 0
        if (row === exclude) continue
        const dx = (xs[row] ?? 0) - x
        const dy = (ys[row] ?? 0) - y
        const squared = dx * dx + dy * dy
        if (squared < best) best = squared
      }
      continue
    }

    const rightChild = tree.right[node] ?? -1
    const leftBound = boxSquared(tree, leftChild, x, y)
    const rightBound = boxSquared(tree, rightChild, x, y)
    // The farther child first, so the nearer is searched first and
    // narrows `best`.
    const nearLeft = leftBound <= rightBound
    const far = nearLeft ? rightChild : leftChild
    const farBound = nearLeft ? rightBound : leftBound
    if (farBound < best) {
      stackNodes[depth] = far
      stackBounds[depth] = farBound
      depth += 1
    }
    stackNodes[depth] = nearLeft ? leftChild : rightChild
    stackBounds[depth] = nearLeft ? leftBound : rightBound
    depth += 1
  }

  return best
}

// The squared distance from (x, y) to the `best.length`th nearest target at
// another place, or Infinity when there are fewer. Targets at (x, y) itself,
// the row's own and any on top of it, are not counted. `best` holds the
// nearest found so far, in order.
function kthNearestSquared(
  tree: NearestTree,
  xs: Float64Array,
  ys: Float64Array,
  x: number,
  y: number,
  best: Float64Array,
  stackNodes: Int32Array,
  stackBounds: Float64Array,
): number {
  const last = best.length - 1
  best.fill(Number.POSITIVE_INFINITY)
  stackNodes[0] = 0
  stackBounds[0] = boxSquared(tree, 0, x, y)
  let depth = 1

  while (depth > 0) {
    depth -= 1
    const node = stackNodes[depth] ?? 0
    if ((stackBounds[depth] ?? 0) >= (best[last] ?? 0)) continue

    const leftChild = tree.left[node] ?? -1
    if (leftChild < 0) {
      const to = tree.end[node] ?? 0
      for (let index = tree.start[node] ?? 0; index < to; index += 1) {
        const row = tree.rows[index] ?? 0
        const dx = (xs[row] ?? 0) - x
        const dy = (ys[row] ?? 0) - y
        const squared = dx * dx + dy * dy
        if (squared === 0 || squared >= (best[last] ?? 0)) continue
        let at = last
        while (at > 0 && (best[at - 1] ?? 0) > squared) {
          best[at] = best[at - 1] ?? 0
          at -= 1
        }
        best[at] = squared
      }
      continue
    }

    const rightChild = tree.right[node] ?? -1
    const leftBound = boxSquared(tree, leftChild, x, y)
    const rightBound = boxSquared(tree, rightChild, x, y)
    const nearLeft = leftBound <= rightBound
    const far = nearLeft ? rightChild : leftChild
    const farBound = nearLeft ? rightBound : leftBound
    if (farBound < (best[last] ?? 0)) {
      stackNodes[depth] = far
      stackBounds[depth] = farBound
      depth += 1
    }
    stackNodes[depth] = nearLeft ? leftChild : rightChild
    stackBounds[depth] = nearLeft ? leftBound : rightBound
    depth += 1
  }

  return best[last] ?? Number.POSITIVE_INFINITY
}

// The squared distance from (x, y) to a node's box; 0 inside it.
function boxSquared(tree: NearestTree, node: number, x: number, y: number): number {
  const minX = tree.minX[node] ?? 0
  const maxX = tree.maxX[node] ?? 0
  const minY = tree.minY[node] ?? 0
  const maxY = tree.maxY[node] ?? 0
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0
  return dx * dx + dy * dy
}

// Cells within `radius` of each other (centres at most `radius` apart), as
// adjacency lists holding each pair once: row i lists the rows j > i near
// it, in neighbours[offsets[i] .. offsets[i + 1]].
export interface NeighbourGraph {
  readonly radius: number
  readonly offsets: Uint32Array
  readonly neighbours: Uint32Array
  readonly pairs: number
}

// Buckets the grid may have; past this they grow wider than the radius.
const MAX_GRID_BUCKETS = 16_000_000

// The graph, or the number of pairs when it is over `pairLimit` (33-D8): the
// pairs are counted before any is stored.
export function neighbourGraph(
  positions: CellPositions,
  radius: number,
  pairLimit = Number.POSITIVE_INFINITY,
): NeighbourGraph | { readonly over: true; readonly pairs: number } {
  const { xs, ys } = positions
  const count = xs.length
  const offsets = new Uint32Array(count + 1)
  const grid = bucketGrid(xs, ys, radius)
  const squaredRadius = radius * radius

  // Pass 1 counts each row's pairs; pass 2 stores them.
  const visit = (store: Uint32Array | null) => {
    let pairs = 0
    for (let row = 0; row < count; row += 1) {
      if (!hasPosition(xs, ys, row)) continue
      const x = xs[row] ?? 0
      const y = ys[row] ?? 0
      const column = Math.floor((x - grid.minX) / grid.size)
      const gridRow = Math.floor((y - grid.minY) / grid.size)
      let cursor = store === null ? 0 : (offsets[row] ?? 0)
      let found = 0
      for (let dy = -1; dy <= 1; dy += 1) {
        const r = gridRow + dy
        if (r < 0 || r >= grid.rows) continue
        for (let dx = -1; dx <= 1; dx += 1) {
          const c = column + dx
          if (c < 0 || c >= grid.columns) continue
          const bucket = r * grid.columns + c
          const to = grid.starts[bucket + 1] ?? 0
          for (let index = grid.starts[bucket] ?? 0; index < to; index += 1) {
            const other = grid.order[index] ?? 0
            if (other <= row) continue
            const ox = (xs[other] ?? 0) - x
            const oy = (ys[other] ?? 0) - y
            if (ox * ox + oy * oy > squaredRadius) continue
            if (store === null) {
              found += 1
            } else {
              store[cursor] = other
              cursor += 1
            }
          }
        }
      }
      if (store === null) {
        offsets[row + 1] = found
        pairs += found
      }
    }
    return pairs
  }

  const pairs = visit(null)
  if (pairs > pairLimit) return { over: true, pairs }
  for (let row = 0; row < count; row += 1) {
    offsets[row + 1] = (offsets[row + 1] ?? 0) + (offsets[row] ?? 0)
  }
  const neighbours = new Uint32Array(pairs)
  visit(neighbours)
  return { radius, offsets, neighbours, pairs }
}

interface BucketGrid {
  readonly minX: number
  readonly minY: number
  readonly size: number
  readonly columns: number
  readonly rows: number
  // Rows in bucket b are order[starts[b] .. starts[b + 1]].
  readonly starts: Uint32Array
  readonly order: Uint32Array
}

// Buckets at least `radius` wide, so a cell's neighbours are in its own
// bucket and the eight around it.
function bucketGrid(xs: Float64Array, ys: Float64Array, radius: number): BucketGrid {
  const count = xs.length
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let row = 0; row < count; row += 1) {
    if (!hasPosition(xs, ys, row)) continue
    const x = xs[row] ?? 0
    const y = ys[row] ?? 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  if (minX > maxX) {
    minX = 0
    minY = 0
    maxX = 0
    maxY = 0
  }

  const width = maxX - minX
  const height = maxY - minY
  const size = Math.max(
    radius,
    Math.sqrt((width * height) / MAX_GRID_BUCKETS),
    width / 4_000,
    height / 4_000,
    1e-9,
  )
  const columns = Math.floor(width / size) + 1
  const rows = Math.floor(height / size) + 1
  const starts = new Uint32Array(columns * rows + 1)
  const bucketOf = new Int32Array(count).fill(-1)

  for (let row = 0; row < count; row += 1) {
    if (!hasPosition(xs, ys, row)) continue
    const bucket =
      Math.floor(((ys[row] ?? 0) - minY) / size) * columns +
      Math.floor(((xs[row] ?? 0) - minX) / size)
    bucketOf[row] = bucket
    starts[bucket + 1] = (starts[bucket + 1] ?? 0) + 1
  }
  for (let bucket = 0; bucket < columns * rows; bucket += 1) {
    starts[bucket + 1] = (starts[bucket + 1] ?? 0) + (starts[bucket] ?? 0)
  }
  const cursor = starts.slice(0, columns * rows)
  const order = new Uint32Array(starts[columns * rows] ?? 0)
  for (let row = 0; row < count; row += 1) {
    const bucket = bucketOf[row] ?? -1
    if (bucket < 0) continue
    const at = cursor[bucket] ?? 0
    order[at] = row
    cursor[bucket] = at + 1
  }

  return { minX, minY, size, columns, rows, starts, order }
}
