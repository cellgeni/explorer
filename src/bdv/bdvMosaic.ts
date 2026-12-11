// BigDataViewer tiles placed by their registrations (plan 38, M2): when the
// views of an image differ by tile, and each tile's registration only scales
// and shifts it (as BigStitcher's calibration, grid and stitching transforms
// do), the tiles are one image, each at its shift in x, y and z over its
// scale (in its own voxels), rounded, a later tile over an earlier one. The
// OMERO BDV test's 15 tiles are a 2 × 2 grid at five depths, 4.5 planes
// apart. Registrations that turn or shear a tile (a rotated angle) leave the
// tiles one at a time.

export interface BdvTileOffset {
  readonly x: number
  readonly y: number
  readonly z: number
}

export interface BdvTilePlacement {
  // Each setup's corner from the mosaic's, in full-resolution voxels.
  readonly offsets: ReadonlyMap<number, BdvTileOffset>
}

// How far a registration's terms may be from a pure scale and shift, as a
// share of its scale.
const TOLERANCE = 1e-6

// Where each setup sits, from its registration (a 3 × 4 affine, row by row);
// undefined when one is missing, turns or shears its tile, or scales an axis
// differently from the others.
export function bdvTilePlacement(
  registrations: ReadonlyMap<number, readonly number[] | undefined>,
): BdvTilePlacement | undefined {
  const placed: { setup: number; x: number; y: number; z: number }[] = []
  let scales: readonly [number, number, number] | undefined

  for (const [setup, affine] of registrations) {
    if (affine?.length !== 12) {
      return undefined
    }

    const [
      a = 0,
      b = 0,
      c = 0,
      tx = 0,
      d = 0,
      e = 0,
      f = 0,
      ty = 0,
      g = 0,
      h = 0,
      i = 0,
      tz = 0,
    ] = affine
    const scale = Math.max(Math.abs(a), Math.abs(e), Math.abs(i))

    const own = [a, e, i] as const

    if (
      !(a > 0 && e > 0 && i > 0) ||
      [b, c, d, f, g, h].some((term) => Math.abs(term) > scale * TOLERANCE) ||
      (scales !== undefined &&
        own.some(
          (value, axis) =>
            Math.abs(value - (scales?.[axis] ?? value)) > value * TOLERANCE,
        ))
    ) {
      return undefined
    }

    scales ??= own
    placed.push({ setup, x: tx / a, y: ty / e, z: tz / i })
  }

  if (placed.length === 0) {
    return undefined
  }

  const minX = Math.min(...placed.map((tile) => tile.x))
  const minY = Math.min(...placed.map((tile) => tile.y))
  const minZ = Math.min(...placed.map((tile) => tile.z))

  return {
    offsets: new Map(
      placed.map((tile) => [
        tile.setup,
        {
          x: Math.round(tile.x - minX),
          y: Math.round(tile.y - minY),
          z: Math.round(tile.z - minZ),
        },
      ]),
    ),
  }
}

// A level of the mosaic: each tile's corner at the level (its offset over the
// level's downsampling, rounded), and the box they cover with the tile's
// size at the level, z, y, x.
export function bdvMosaicLevel(options: {
  readonly offsets: ReadonlyMap<number, BdvTileOffset>
  readonly tileShape: readonly [number, number, number]
  readonly factors: readonly [number, number, number]
}): {
  readonly shape: readonly [number, number, number]
  readonly offsets: ReadonlyMap<number, BdvTileOffset>
} {
  const [depth, height, width] = options.tileShape
  const offsets = new Map(
    [...options.offsets].map(([setup, offset]) => [
      setup,
      {
        x: Math.round(offset.x / options.factors[0]),
        y: Math.round(offset.y / options.factors[1]),
        z: Math.round(offset.z / options.factors[2]),
      },
    ]),
  )
  const corners = [...offsets.values()]

  return {
    shape: [
      Math.max(depth, ...corners.map((corner) => corner.z + depth)),
      Math.max(height, ...corners.map((corner) => corner.y + height)),
      Math.max(width, ...corners.map((corner) => corner.x + width)),
    ],
    offsets,
  }
}

// The file chunks of a tile under a window of the mosaic (z, y, x origin and
// size), and where each starts from the window's origin.
export function bdvTileChunks(options: {
  readonly offset: BdvTileOffset
  readonly tileShape: readonly [number, number, number]
  readonly fileChunk: readonly [number, number, number]
  readonly origin: readonly [number, number, number]
  readonly size: readonly [number, number, number]
}): readonly {
  readonly chunk: readonly [number, number, number]
  readonly start: readonly [number, number, number]
}[] {
  const { offset, tileShape, fileChunk, origin, size } = options
  const shift = [offset.z, offset.y, offset.x] as const
  const ranges = [0, 1, 2].map((axis) => {
    const start = (origin[axis] ?? 0) - (shift[axis] ?? 0)
    const end = Math.min(start + (size[axis] ?? 0), tileShape[axis] ?? 0)
    const first = Math.max(0, start)
    const chunk = fileChunk[axis] ?? 1

    return end <= first
      ? ([0, 0] as const)
      : ([Math.floor(first / chunk), Math.floor((end - 1) / chunk) + 1] as const)
  })
  const [zRange = [0, 0], yRange = [0, 0], xRange = [0, 0]] = ranges
  const chunks: {
    chunk: readonly [number, number, number]
    start: readonly [number, number, number]
  }[] = []

  for (let z = zRange[0]; z < zRange[1]; z += 1) {
    for (let y = yRange[0]; y < yRange[1]; y += 1) {
      for (let x = xRange[0]; x < xRange[1]; x += 1) {
        chunks.push({
          chunk: [z, y, x],
          start: [
            z * fileChunk[0] + offset.z - origin[0],
            y * fileChunk[1] + offset.y - origin[1],
            x * fileChunk[2] + offset.x - origin[2],
          ],
        })
      }
    }
  }

  return chunks
}
