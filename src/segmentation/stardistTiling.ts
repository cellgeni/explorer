// StarDist's padding, tiling and candidates (plan 46, D4, D7, D8): a
// TypeScript port of Neurodesk's port of StarDist 0.9.1
// (`_predict_sparse_generator`) and CSBDeep 0.8.1 (`Tiling`), in
// `packages/stardist/src/stardist.js` of neurodesk/webapps. BSD-3: see
// stardist.LICENSE beside this file. Every function names the Python it
// reproduces; src/test/fixtures/stardist/ holds that Python's results.

export interface StardistShape {
  readonly nRays: number
  readonly grid: number
  readonly divBy: number
  readonly tileOverlap: number
}

// The network's output for one tile: probability at each grid pixel
// (height / grid × width / grid) and nRays distances per grid pixel.
export interface StardistTileOutput {
  readonly prob: ArrayLike<number>
  readonly dist: ArrayLike<number>
}

// Candidates in the order the tiles found them: prob[i], dist[i * nRays ..],
// points[2 i] row and [2 i + 1] column, in the image's pixels.
export interface StardistCandidates {
  readonly prob: Float32Array
  readonly dist: Float32Array
  readonly points: Int32Array
}

const f32 = Math.fround

// numpy.pad(x, (0, pad), mode="reflect"): the index read for position i of
// an axis of n.
export function reflectIndex(index: number, n: number): number {
  if (n === 1) return 0

  const period = 2 * (n - 1)
  const k = index % period

  return k < n ? k : period - k
}

// StarDistPadAndCropResizer.before: one channel reflect-padded at the end of
// each axis to a multiple of divBy.
export function padImage(
  data: Float32Array,
  height: number,
  width: number,
  divBy: number,
): { readonly data: Float32Array; readonly height: number; readonly width: number } {
  const paddedHeight = height + ((divBy - (height % divBy)) % divBy)
  const paddedWidth = width + ((divBy - (width % divBy)) % divBy)

  if (paddedHeight === height && paddedWidth === width) return { data, height, width }

  const out = new Float32Array(paddedHeight * paddedWidth)

  for (let y = 0; y < paddedHeight; y += 1) {
    const row = reflectIndex(y, height) * width

    for (let x = 0; x < paddedWidth; x += 1) {
      out[y * paddedWidth + x] = data[row + reflectIndex(x, width)] ?? 0
    }
  }

  return { data: out, height: paddedHeight, width: paddedWidth }
}

interface Tile {
  readonly read: readonly [number, number]
  readonly write: readonly [number, number]
  readonly atEnd: boolean
}

// csbdeep's Tile: one tile of `size` blocks after `previous` along an axis
// of n blocks.
function nextTile(n: number, size: number, overlap: number, previous: Tile | null): Tile {
  let tileSize = size
  let tileOverlap = overlap

  if (n < tileSize) {
    tileSize = n
    tileOverlap = 0
  }

  let read: [number, number]

  if (previous === null) {
    read = [0, tileSize]
  } else {
    let start = previous.read[1] - 2 * tileOverlap
    let stop = start + tileSize
    const shift = Math.min(0, n - stop)
    start += shift
    stop += shift
    read = [start, stop]
  }

  const atEnd = read[1] === n
  let write: [number, number]

  if (previous === null) write = atEnd ? [0, n] : [0, tileSize - tileOverlap]
  else if (atEnd) write = [previous.write[1], n]
  else write = [previous.write[1], previous.write[1] + tileSize - 2 * tileOverlap]

  return { read, write, atEnd }
}

function tiling(n: number, size: number, overlap: number): Tile[] {
  const tiles = [nextTile(n, size, overlap, null)]
  let last = tiles[0]

  while (last !== undefined && !last.atEnd) {
    last = nextTile(n, size, overlap, last)
    tiles.push(last)
  }

  return tiles
}

export interface AxisTile {
  // Input pixels the tile reads.
  readonly read: readonly [number, number]
  // Output pixels it writes.
  readonly write: readonly [number, number]
  // The part of the tile that is written: from start to stop, a negative
  // stop counting from the end, null to the end.
  readonly crop: readonly [number, number | null]
}

// csbdeep's Tiling.for_n_tiles(n, nTiles, overlap).slice_generator(block):
// the tiles of an axis of `size` pixels, in pixels.
export function axisTiles(
  size: number,
  nTiles: number,
  block: number,
  overlapBlocks: number,
): readonly AxisTile[] {
  const n = size / block
  const smallest = 2 * overlapBlocks + 1
  let tileSize = smallest

  while (tiling(n, tileSize, overlapBlocks).length > nTiles) tileSize += 1

  let chosen = tiling(n, tileSize, overlapBlocks)

  if (tileSize !== smallest) {
    const smaller = tiling(n, tileSize - 1, overlapBlocks)

    if (Math.abs(smaller.length - nTiles) <= Math.abs(chosen.length - nTiles)) {
      chosen = smaller
    }
  }

  return chosen.map(({ read, write }) => {
    const r: [number, number] = [read[0] * block, read[1] * block]
    const w: [number, number] = [write[0] * block, write[1] * block]
    const stop = w[1] - r[1]

    return { read: r, write: w, crop: [w[0] - r[0], stop < 0 ? stop : null] }
  })
}

// One tile per `tilePixels` of each axis, as Neurodesk's automatic tiling
// (plan 46, D8): [rows, columns].
export function automaticTiles(
  height: number,
  width: number,
  tilePixels: number,
): readonly [number, number] {
  return [
    Math.max(1, Math.ceil(height / tilePixels)),
    Math.max(1, Math.ceil(width / tilePixels)),
  ]
}

function cropRange(axis: AxisTile, tileSize: number, grid: number): [number, number] {
  const start = axis.crop[0] / grid
  const stop = axis.crop[1] === null ? tileSize / grid : (tileSize + axis.crop[1]) / grid

  return [start, stop]
}

export interface PredictCandidatesOptions {
  // Candidates at or below this probability are not kept.
  readonly probThreshold: number
  // Tiles along rows and columns.
  readonly nTiles: readonly [number, number]
  // The network on one tile of tileHeight × tileWidth input pixels.
  readonly run: (
    tile: Float32Array,
    tileHeight: number,
    tileWidth: number,
  ) => Promise<StardistTileOutput>
  readonly onTile?: (done: number, total: number) => void
}

// StarDist2D._predict_sparse_generator: the network on the padded image,
// tiled as csbdeep tiles it; the grid pixels whose probability exceeds the
// threshold, not within b = 2 grid pixels of the padded image's border, and
// inside the image, with distances of at least 1e-3.
export async function predictCandidates(
  image: Float32Array,
  height: number,
  width: number,
  shape: StardistShape,
  options: PredictCandidatesOptions,
): Promise<StardistCandidates & { readonly tiles: number }> {
  const { grid, divBy, nRays } = shape
  const padded = padImage(image, height, width, divBy)
  const overlapBlocks = Math.ceil(shape.tileOverlap / divBy)
  const tilesY = axisTiles(padded.height, options.nTiles[0], divBy, overlapBlocks)
  const tilesX = axisTiles(padded.width, options.nTiles[1], divBy, overlapBlocks)
  const gridHeight = padded.height / grid
  const gridWidth = padded.width / grid
  const threshold = f32(options.probThreshold)
  const minimum = f32(1e-3)
  const prob: number[] = []
  const dist: number[] = []
  const points: number[] = []
  const total = tilesY.length * tilesX.length
  let done = 0

  for (const ty of tilesY) {
    for (const tx of tilesX) {
      const tileHeight = ty.read[1] - ty.read[0]
      const tileWidth = tx.read[1] - tx.read[0]
      const input = new Float32Array(tileHeight * tileWidth)

      for (let y = 0; y < tileHeight; y += 1) {
        const from = (ty.read[0] + y) * padded.width + tx.read[0]
        input.set(padded.data.subarray(from, from + tileWidth), y * tileWidth)
      }

      const output = await options.run(input, tileHeight, tileWidth)
      const outWidth = tileWidth / grid
      const sliceY = cropRange(ty, tileHeight, grid)
      const sliceX = cropRange(tx, tileWidth, grid)
      const dstY = [ty.write[0] / grid, ty.write[1] / grid] as const
      const dstX = [tx.write[0] / grid, tx.write[1] / grid] as const
      // _ind_prob_thresh with b only on the sides at the padded image's
      // border.
      const b = 2
      const y0 = sliceY[0] + (dstY[0] === 0 ? b : 0)
      const y1 = sliceY[1] - (dstY[1] === gridHeight ? b : 0)
      const x0 = sliceX[0] + (dstX[0] === 0 ? b : 0)
      const x1 = sliceX[1] - (dstX[1] === gridWidth ? b : 0)

      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const at = y * outWidth + x
          const p = output.prob[at] ?? 0

          if (!(p > threshold)) continue

          const py = (dstY[0] + y - sliceY[0]) * grid
          const px = (dstX[0] + x - sliceX[0]) * grid

          // StarDistPadAndCropResizer.filter_points: inside the image.
          if (py >= height || px >= width) continue

          prob.push(p)
          points.push(py, px)

          for (let k = 0; k < nRays; k += 1) {
            dist.push(Math.max(minimum, output.dist[at * nRays + k] ?? 0))
          }
        }
      }

      done += 1
      options.onTile?.(done, total)
    }
  }

  return {
    prob: Float32Array.from(prob),
    dist: Float32Array.from(dist),
    points: Int32Array.from(points),
    tiles: total,
  }
}
