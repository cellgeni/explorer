// How a CZI's subblocks make an image: its channels (C), z planes (Z), time
// points (T) and scenes (S), the subblock that holds each plane at full
// resolution, and every subblock of each plane: a mosaic's tiles, and a
// pyramid's reduced copies (stored smaller than they span), which a mosaic
// is drawn from (plan 39, M3).
import { CziFormatError, type CziDirectoryEntry } from './cziFormat'

// Dimensions read as image axes; X and Y place a subblock, M numbers a
// mosaic's tiles.
const AXES = ['C', 'Z', 'T', 'S'] as const
const PLACEMENT = new Set(['X', 'Y', 'M'])

export interface CziFrame {
  readonly entry: CziDirectoryEntry
  // Stored pixels.
  readonly width: number
  readonly height: number
}

// A subblock of a plane, as a mosaic draws it.
export interface CziTile {
  readonly frame: CziFrame
  // Full-resolution pixels across for each stored one: 1 at full
  // resolution, 2, 3, 4… for a pyramid's reduced copies.
  readonly ratio: number
  // Where it starts, in full-resolution pixels of the file's coordinates.
  readonly x: number
  readonly y: number
}

export interface CziImageLayout {
  // Each axis's coordinates, ascending; a plane's index on an axis is the
  // position of its coordinate here.
  readonly channels: readonly number[]
  readonly zPlanes: readonly number[]
  readonly timePoints: readonly number[]
  readonly scenes: readonly number[]
  // The largest frame: frames are drawn from the top left.
  readonly width: number
  readonly height: number
  // The pixel type code of each channel, by index.
  readonly pixelTypes: readonly number[]
  // By cziFrameKey of the plane's indices.
  readonly frames: ReadonlyMap<string, CziFrame>
  // Each plane's subblocks by cziFrameKey, in the order they are drawn: by
  // their mosaic index (M), a later one over an earlier one, then as the
  // directory lists them. Reduced copies whose ratio is not a whole number,
  // or differs in x and y, are left out.
  readonly tiles: ReadonlyMap<string, readonly CziTile[]>
  // Whether any plane has reduced copies.
  readonly reducedCopies: boolean
  // The most full-resolution subblocks one plane has: more than one for a
  // mosaic.
  readonly tilesPerPlane: number
  // Other dimensions (phase, rotation, illumination, view, block) with more
  // than one coordinate: only their first is read.
  readonly firstOnly: readonly { readonly dimension: string; readonly count: number }[]
}

export interface CziPlaneIndex {
  readonly c: number
  readonly z: number
  readonly t: number
  readonly s: number
}

export function cziFrameKey(plane: CziPlaneIndex): string {
  return `${plane.c.toString()}:${plane.z.toString()}:${plane.t.toString()}:${plane.s.toString()}`
}

export function cziImageLayout(entries: readonly CziDirectoryEntry[]): CziImageLayout {
  const fullResolution = entries.filter((entry) => {
    const x = entry.dimensions.get('X')
    const y = entry.dimensions.get('Y')

    return (
      x !== undefined &&
      y !== undefined &&
      x.storedSize === x.size &&
      y.storedSize === y.size &&
      x.size > 0 &&
      y.size > 0
    )
  })

  if (fullResolution.length === 0) {
    throw new CziFormatError('The CZI file has no full-resolution image subblocks.')
  }

  const firstOnly: { dimension: string; count: number }[] = []
  let kept = fullResolution

  for (const dimension of otherDimensions(fullResolution)) {
    const values = distinctStarts(kept, dimension)
    const [first] = values

    if (values.length > 1 && first !== undefined) {
      firstOnly.push({ dimension, count: values.length })
      kept = kept.filter((entry) => start(entry, dimension) === first)
    }
  }

  // The coordinate the image keeps on each other dimension.
  const otherStarts = new Map(
    otherDimensions(entries).map((dimension) => [
      dimension,
      distinctStarts(kept, dimension)[0] ?? 0,
    ]),
  )
  const [channels, zPlanes, timePoints, scenes] = AXES.map((axis) =>
    distinctStarts(kept, axis),
  ) as [number[], number[], number[], number[]]
  const indexes = [channels, zPlanes, timePoints, scenes].map(
    (values) => new Map(values.map((value, index) => [value, index])),
  ) as [
    Map<number, number>,
    Map<number, number>,
    Map<number, number>,
    Map<number, number>,
  ]
  const frames = new Map<string, CziFrame>()
  const tiles = new Map<string, { tile: CziTile; m: number; index: number }[]>()
  const counts = new Map<string, number>()
  const pixelTypes = new Map<number, number>()
  let width = 0
  let height = 0

  for (const entry of kept) {
    const plane = {
      c: indexes[0].get(start(entry, 'C')) ?? 0,
      z: indexes[1].get(start(entry, 'Z')) ?? 0,
      t: indexes[2].get(start(entry, 'T')) ?? 0,
      s: indexes[3].get(start(entry, 'S')) ?? 0,
    }
    const key = cziFrameKey(plane)
    const frame = {
      entry,
      width: entry.dimensions.get('X')?.storedSize ?? 0,
      height: entry.dimensions.get('Y')?.storedSize ?? 0,
    }
    const pixelType = pixelTypes.get(plane.c)

    if (pixelType !== undefined && pixelType !== entry.pixelType) {
      throw new CziFormatError(
        `The CZI channel ${(plane.c + 1).toString()} stores planes of more than one pixel type.`,
      )
    }

    pixelTypes.set(plane.c, entry.pixelType)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    frames.set(key, frame)
    width = Math.max(width, frame.width)
    height = Math.max(height, frame.height)
  }

  for (const [index, entry] of entries.entries()) {
    const plane = planeOf(entry, indexes)
    const ratio = reducedRatio(entry)
    const pixelType = plane === undefined ? undefined : pixelTypes.get(plane.c)

    // A copy of a plane, or of another dimension's coordinate, the image
    // does not have is left out, as is one of another pixel type.
    if (
      plane === undefined ||
      ratio === undefined ||
      pixelType !== entry.pixelType ||
      [...otherStarts].some(([dimension, value]) => start(entry, dimension) !== value)
    ) {
      continue
    }

    const key = cziFrameKey(plane)
    const list = tiles.get(key) ?? []

    list.push({
      tile: {
        frame: {
          entry,
          width: entry.dimensions.get('X')?.storedSize ?? 0,
          height: entry.dimensions.get('Y')?.storedSize ?? 0,
        },
        ratio,
        x: start(entry, 'X'),
        y: start(entry, 'Y'),
      },
      m: entry.dimensions.get('M')?.start ?? -1,
      index,
    })
    tiles.set(key, list)
  }

  return {
    channels,
    zPlanes,
    timePoints,
    scenes,
    width,
    height,
    pixelTypes: channels.map((_value, index) => pixelTypes.get(index) ?? 0),
    frames,
    tiles: new Map(
      [...tiles].map(([key, list]) => [
        key,
        list.sort((a, b) => a.m - b.m || a.index - b.index).map(({ tile }) => tile),
      ]),
    ),
    reducedCopies: [...tiles.values()].some((list) =>
      list.some(({ tile }) => tile.ratio > 1),
    ),
    tilesPerPlane: Math.max(...counts.values()),
    firstOnly,
  }
}

// The plane a subblock belongs to, by its coordinates' places on the image's
// axes; undefined when the image has no such coordinate.
function planeOf(
  entry: CziDirectoryEntry,
  indexes: readonly [
    ReadonlyMap<number, number>,
    ReadonlyMap<number, number>,
    ReadonlyMap<number, number>,
    ReadonlyMap<number, number>,
  ],
): CziPlaneIndex | undefined {
  const [c, z, t, s] = AXES.map((axis, axisIndex) =>
    indexes[axisIndex]?.get(start(entry, axis)),
  )

  return c === undefined || z === undefined || t === undefined || s === undefined
    ? undefined
    : { c, z, t, s }
}

// How many full-resolution pixels each stored one spans: 1 at full
// resolution; undefined for an empty subblock, or a copy whose ratio is
// not a whole number or differs in x and y.
function reducedRatio(entry: CziDirectoryEntry): number | undefined {
  const x = entry.dimensions.get('X')
  const y = entry.dimensions.get('Y')

  if (
    x === undefined ||
    y === undefined ||
    x.storedSize <= 0 ||
    y.storedSize <= 0 ||
    x.size <= 0 ||
    y.size <= 0
  ) {
    return undefined
  }

  const ratio = Math.round(x.size / x.storedSize)
  const close = (size: number, stored: number) =>
    Math.abs(size / stored - ratio) <= ratio * 0.01

  return ratio >= 1 && close(x.size, x.storedSize) && close(y.size, y.storedSize)
    ? ratio
    : undefined
}

function otherDimensions(entries: readonly CziDirectoryEntry[]): string[] {
  const names = new Set<string>()

  for (const entry of entries) {
    for (const name of entry.dimensions.keys()) {
      if (!PLACEMENT.has(name) && !(AXES as readonly string[]).includes(name)) {
        names.add(name)
      }
    }
  }

  return [...names].sort()
}

// A subblock missing a dimension sits at its 0.
function start(entry: CziDirectoryEntry, dimension: string): number {
  return entry.dimensions.get(dimension)?.start ?? 0
}

function distinctStarts(
  entries: readonly CziDirectoryEntry[],
  dimension: string,
): number[] {
  return [...new Set(entries.map((entry) => start(entry, dimension)))].sort(
    (a, b) => a - b,
  )
}
