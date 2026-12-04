// How a CZI's subblocks make an image: its channels (C), z planes (Z), time
// points (T) and scenes (S), and the subblock that holds each plane at full
// resolution. A pyramid's reduced copies (stored smaller than they span) are
// left out. A plane held by more than one full-resolution subblock is a
// mosaic, which the loader refuses for now (plan 39).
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

  return {
    channels,
    zPlanes,
    timePoints,
    scenes,
    width,
    height,
    pixelTypes: channels.map((_value, index) => pixelTypes.get(index) ?? 0),
    frames,
    tilesPerPlane: Math.max(...counts.values()),
    firstOnly,
  }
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
