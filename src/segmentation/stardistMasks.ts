import ClipperLib from 'clipper-lib'
import type { StardistCandidates } from './stardistTiling'

// StarDist's non-maximum suppression and polygons drawn as labels (plan 46,
// D4, D7): a TypeScript port of Neurodesk's port of StarDist 0.9.1
// (`non_maximum_suppression_sparse`, `c_non_max_suppression_inds` with
// Clipper 6.4.2, `polygons_to_label`), in
// `packages/stardist/src/stardist.js` of neurodesk/webapps. BSD-3: see
// stardist.LICENSE beside this file. The arithmetic is float32 where
// StarDist's C++ is, so the same polygons survive.

const f32 = Math.fround

// clipper-lib's point constructor, which its types declare as an interface.
const IntPoint = (
  ClipperLib as unknown as {
    readonly IntPoint: new (x: number, y: number) => ClipperLib.IntPoint
  }
).IntPoint

// np.argsort(prob)[::-1]: probability descending; equal ones by index
// descending, the reverse of a stable sort.
export function descendingOrder(prob: ArrayLike<number>): number[] {
  const order = Array.from({ length: prob.length }, (_, index) => index)
  order.sort((a, b) => (prob[b] ?? 0) - (prob[a] ?? 0) || b - a)
  return order
}

type Path = ClipperLib.IntPoint[]

// area_from_path in stardist2d.cpp: float accumulation of the integer
// shoelace terms.
function pathArea(path: readonly ClipperLib.IntPoint[]): number {
  let area = 0
  const n = path.length

  for (let index = 0; index < n; index += 1) {
    const a = path[index]
    const b = path[(index + 1) % n]

    if (a === undefined || b === undefined) continue
    area = f32(area + f32(a.X * b.Y - a.Y * b.X))
  }

  return f32(0.5 * Math.abs(area))
}

// c_non_max_suppression_inds (stardist2d.cpp) with use_bbox and use_kdtree:
// polygon i suppresses a later polygon j when their intersection over the
// smaller area exceeds the threshold. `dist` (n × nRays) and `points` (n ×
// 2, row then column) are in descending probability order; returns the
// indices that survive, in that order.
export function suppress(
  dist: Float32Array,
  points: Int32Array,
  nRays: number,
  threshold: number,
): number[] {
  const n = points.length / 2
  const angle = f32((2 * Math.PI) / nRays)
  const paths: Path[] = new Array<Path>(n)
  const areas = new Float32Array(n)
  const bbox = new Float32Array(4 * n)
  const radius = new Float32Array(n)
  let maxRadius = 0

  for (let i = 0; i < n; i += 1) {
    const py = f32(points[2 * i] ?? 0)
    const px = f32(points[2 * i + 1] ?? 0)
    const path: Path = []
    let outer = 0
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity

    for (let k = 0; k < nRays; k += 1) {
      const d = dist[i * nRays + k] ?? 0
      const phi = f32(angle * k)
      const y = f32(py + f32(d * f32(Math.sin(phi))))
      const x = f32(px + f32(d * f32(Math.cos(phi))))
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
      path.push(new IntPoint(Math.trunc(x), Math.trunc(y)))
      outer = Math.max(d, outer)
    }

    bbox[4 * i] = minX
    bbox[4 * i + 1] = maxX
    bbox[4 * i + 2] = minY
    bbox[4 * i + 3] = maxY
    radius[i] = outer
    maxRadius = Math.max(maxRadius, outer)
    paths[i] = path
    areas[i] = pathArea(path)
  }

  // A uniform grid stands in for nanoflann's kd-tree: both list the
  // candidates whose centre lies within (max radius + own radius) of
  // polygon i, which is all the loop below may touch.
  const cell = Math.max(1, 2 * maxRadius)
  let columns = 1

  for (let i = 0; i < n; i += 1) {
    columns = Math.max(columns, Math.floor((points[2 * i + 1] ?? 0) / cell) + 1)
  }

  const cells = new Map<number, number[]>()
  const cellOf = (gy: number, gx: number) => gy * columns + gx

  for (let i = 0; i < n; i += 1) {
    const key = cellOf(
      Math.floor((points[2 * i] ?? 0) / cell),
      Math.floor((points[2 * i + 1] ?? 0) / cell),
    )
    const members = cells.get(key)

    if (members === undefined) cells.set(key, [i])
    else members.push(i)
  }

  const suppressed = new Uint8Array(n)
  const limit = f32(threshold)
  const clipper = new ClipperLib.Clipper()
  const solution: ClipperLib.Paths = []

  const intersectionArea = (a: Path, b: Path): number => {
    clipper.Clear()
    solution.length = 0
    clipper.AddPath(a, ClipperLib.PolyType.ptClip, true)
    clipper.AddPath(b, ClipperLib.PolyType.ptSubject, true)
    clipper.Execute(
      ClipperLib.ClipType.ctIntersection,
      solution,
      ClipperLib.PolyFillType.pftNonZero,
      ClipperLib.PolyFillType.pftNonZero,
    )
    let area = 0
    for (const path of solution) area = f32(area + pathArea(path))
    return area
  }

  for (let i = 0; i < n - 1; i += 1) {
    if (suppressed[i] === 1) continue

    const pathI = paths[i] ?? []
    const reach = f32(maxRadius + (radius[i] ?? 0))
    const reach2 = f32(reach * reach)
    const iy = points[2 * i] ?? 0
    const ix = points[2 * i + 1] ?? 0
    const cy = Math.floor(iy / cell)
    const cx = Math.floor(ix / cell)
    const span = Math.ceil(reach / cell)

    for (let gy = Math.max(0, cy - span); gy <= cy + span; gy += 1) {
      for (
        let gx = Math.max(0, cx - span);
        gx <= Math.min(columns - 1, cx + span);
        gx += 1
      ) {
        const members = cells.get(cellOf(gy, gx))

        if (members === undefined) continue

        for (const j of members) {
          if (j <= i || suppressed[j] === 1) continue

          const dy = f32(iy - (points[2 * j] ?? 0))
          const dx = f32(ix - (points[2 * j + 1] ?? 0))

          if (!(f32(f32(dy * dy) + f32(dx * dx)) < reach2)) continue

          if (!(
            (bbox[4 * j] ?? 0) <= (bbox[4 * i + 1] ?? 0) &&
            (bbox[4 * i] ?? 0) <= (bbox[4 * j + 1] ?? 0) &&
            (bbox[4 * j + 2] ?? 0) <= (bbox[4 * i + 3] ?? 0) &&
            (bbox[4 * i + 2] ?? 0) <= (bbox[4 * j + 3] ?? 0)
          )) {
            continue
          }

          const inter = intersectionArea(pathI, paths[j] ?? [])
          const overlap = f32(
            inter / Math.min((areas[i] ?? 0) + 1e-10, (areas[j] ?? 0) + 1e-10),
          )

          if (overlap > limit) suppressed[j] = 1
        }
      }
    }
  }

  const kept: number[] = []
  for (let i = 0; i < n; i += 1) if (suppressed[i] !== 1) kept.push(i)
  return kept
}

// dist_to_coord: float32 polygon vertices, rows then columns, for each
// polygon: coord[(2 i) nRays + k] is row k, coord[(2 i + 1) nRays + k]
// column k.
export function polygonCoordinates(
  dist: Float32Array,
  points: Int32Array,
  nRays: number,
): Float32Array {
  const n = points.length / 2
  const step = (2 * Math.PI) / nRays
  const sin = Array.from({ length: nRays }, (_, k) => Math.sin(k * step))
  const cos = Array.from({ length: nRays }, (_, k) => Math.cos(k * step))
  const coord = new Float32Array(n * 2 * nRays)

  for (let i = 0; i < n; i += 1) {
    const py = points[2 * i] ?? 0
    const px = points[2 * i + 1] ?? 0

    for (let k = 0; k < nRays; k += 1) {
      const d = dist[i * nRays + k] ?? 0
      coord[2 * i * nRays + k] = f32(f32(d * (sin[k] ?? 0)) + py)
      coord[(2 * i + 1) * nRays + k] = f32(f32(d * (cos[k] ?? 0)) + px)
    }
  }

  return coord
}

// skimage.measure.points_in_poly's test (O'Rourke), as skimage.draw.polygon
// uses it: true inside, on an edge or at a vertex.
function pointInPolygon(
  xs: Float64Array,
  ys: Float64Array,
  x: number,
  y: number,
): boolean {
  const n = xs.length
  let x1 = (xs[n - 1] ?? 0) - x
  let y1 = (ys[n - 1] ?? 0) - y
  let right = 0
  let left = 0

  for (let index = 0; index < n; index += 1) {
    const x0 = (xs[index] ?? 0) - x
    const y0 = (ys[index] ?? 0) - y

    if (-1e-12 < x0 && x0 < 1e-12 && -1e-12 < y0 && y0 < 1e-12) return true
    if (y0 > 0 !== y1 > 0 && (x0 * y1 - x1 * y0) / (y1 - y0) > 0) right += 1
    if (y0 < 0 !== y1 < 0 && (x0 * y1 - x1 * y0) / (y1 - y0) < 0) left += 1
    x1 = x0
    y1 = y0
  }

  return (right & 1) !== (left & 1) || (right & 1) === 1
}

// polygons_to_label: each polygon drawn with skimage.draw.polygon in
// ascending (stable) order of probability, so a more probable polygon wins
// where two overlap. Polygon i gets label i + 1.
export function renderLabels(
  coord: Float32Array,
  prob: ArrayLike<number>,
  nRays: number,
  height: number,
  width: number,
): Uint32Array {
  const labels = new Uint32Array(height * width)
  const order = Array.from({ length: prob.length }, (_, index) => index).sort(
    (a, b) => (prob[a] ?? 0) - (prob[b] ?? 0) || a - b,
  )

  for (const i of order) {
    const rows = Float64Array.from(coord.subarray(2 * i * nRays, (2 * i + 1) * nRays))
    const cols = Float64Array.from(
      coord.subarray((2 * i + 1) * nRays, (2 * i + 2) * nRays),
    )
    let minRow = Infinity
    let maxRow = -Infinity
    let minCol = Infinity
    let maxCol = -Infinity

    for (let k = 0; k < nRays; k += 1) {
      minRow = Math.min(minRow, rows[k] ?? 0)
      maxRow = Math.max(maxRow, rows[k] ?? 0)
      minCol = Math.min(minCol, cols[k] ?? 0)
      maxCol = Math.max(maxCol, cols[k] ?? 0)
    }

    const r0 = Math.trunc(Math.max(0, minRow))
    const r1 = Math.min(height - 1, Math.ceil(maxRow))
    const c0 = Math.trunc(Math.max(0, minCol))
    const c1 = Math.min(width - 1, Math.ceil(maxCol))

    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        if (pointInPolygon(cols, rows, c, r)) labels[r * width + c] = i + 1
      }
    }
  }

  return labels
}

export interface StardistLabels {
  // Label i + 1 is the i-th most probable polygon kept; 0 is background.
  readonly labels: Uint32Array
  // Polygons kept, some of which more probable ones may cover whole.
  readonly count: number
  // Candidates above the probability threshold.
  readonly candidates: number
}

// StarDist2D._instances_from_prediction on kept candidates: those above the
// probability threshold, in their order, suppressed and drawn (plan 46,
// D7). The candidates may have been kept at a lower threshold: filtering
// them keeps the order the network gave them.
export function stardistLabels(
  candidates: StardistCandidates,
  probThreshold: number,
  nmsThreshold: number,
  nRays: number,
  height: number,
  width: number,
): StardistLabels {
  const threshold = f32(probThreshold)
  const above: number[] = []

  candidates.prob.forEach((p, index) => {
    if (p > threshold) above.push(index)
  })

  const prob = Float32Array.from(above, (index) => candidates.prob[index] ?? 0)
  const order = descendingOrder(prob).map((index) => above[index] ?? 0)
  const sortedDist = new Float32Array(order.length * nRays)
  const sortedPoints = new Int32Array(order.length * 2)

  order.forEach((from, to) => {
    sortedDist.set(candidates.dist.subarray(from * nRays, (from + 1) * nRays), to * nRays)
    sortedPoints.set(candidates.points.subarray(2 * from, 2 * from + 2), 2 * to)
  })

  const kept = suppress(sortedDist, sortedPoints, nRays, nmsThreshold)
  const keptDist = new Float32Array(kept.length * nRays)
  const keptPoints = new Int32Array(kept.length * 2)
  const keptProb = new Float32Array(kept.length)

  kept.forEach((from, to) => {
    keptDist.set(sortedDist.subarray(from * nRays, (from + 1) * nRays), to * nRays)
    keptPoints.set(sortedPoints.subarray(2 * from, 2 * from + 2), 2 * to)
    keptProb[to] = candidates.prob[order[from] ?? 0] ?? 0
  })

  const coord = polygonCoordinates(keptDist, keptPoints, nRays)

  return {
    labels: renderLabels(coord, keptProb, nRays, height, width),
    count: kept.length,
    candidates: above.length,
  }
}
