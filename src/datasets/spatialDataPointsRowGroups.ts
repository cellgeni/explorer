import type { BBox } from '../data/coords'
import type { TranscriptGridLevelMetadata } from '../data/transcriptOverlay'
import { sharedLoad, type SharedLoad } from '../utils/sharedLoad'
import type {
  SpatialDataPoints,
  SpatialDataPointsRowGroup,
  SpatialDataPointsSurvey,
} from './spatialDataPoints'
import { applyAffine, type Affine2D } from './spatialDataTransforms'

// A points element over the row limit, read by row group (plan 10):
// every part's footer records each row group's x and y range, so a view
// reads only the row groups it touches, up to the row limit. The footers
// carry no page index, so a row group is read whole.

// Row groups placed in µm.
export interface PlacedRowGroups {
  readonly rowGroups: readonly SpatialDataPointsRowGroup[]
  // minX, minY, maxX, maxY per row group, in µm.
  readonly bounds: Float64Array
}

export interface RowGroupsInView {
  readonly rowGroups: readonly SpatialDataPointsRowGroup[]
  readonly rows: number
}

// About this many estimate tiles along the longer side of the element.
const ESTIMATE_TILES_PER_SIDE = 128

// Each row group's range through the element's transformation: the box
// around its corners.
export function placeRowGroups(
  survey: SpatialDataPointsSurvey,
  affine: Affine2D,
): PlacedRowGroups {
  const bounds = new Float64Array(survey.rowGroups.length * 4)

  survey.rowGroups.forEach((group, index) => {
    const range = group.bounds

    if (range === null) {
      bounds.set([Infinity, Infinity, -Infinity, -Infinity], index * 4)
      return
    }

    const corners = [
      applyAffine(affine, range.minX, range.minY),
      applyAffine(affine, range.maxX, range.minY),
      applyAffine(affine, range.minX, range.maxY),
      applyAffine(affine, range.maxX, range.maxY),
    ]
    bounds.set(
      [
        Math.min(...corners.map((corner) => corner.x)),
        Math.min(...corners.map((corner) => corner.y)),
        Math.max(...corners.map((corner) => corner.x)),
        Math.max(...corners.map((corner) => corner.y)),
      ],
      index * 4,
    )
  })

  return { rowGroups: survey.rowGroups, bounds }
}

// The row groups whose range meets the box, and their rows.
export function rowGroupsInView(placed: PlacedRowGroups, bbox: BBox): RowGroupsInView {
  const rowGroups: SpatialDataPointsRowGroup[] = []
  let rows = 0

  placed.rowGroups.forEach((group, index) => {
    const offset = index * 4

    if (
      (placed.bounds[offset] ?? Infinity) <= bbox.maxX &&
      (placed.bounds[offset + 1] ?? Infinity) <= bbox.maxY &&
      (placed.bounds[offset + 2] ?? -Infinity) >= bbox.minX &&
      (placed.bounds[offset + 3] ?? -Infinity) >= bbox.minY
    ) {
      rowGroups.push(group)
      rows += group.rows
    }
  })

  return { rowGroups, rows }
}

// The visible-point estimate's counts, from the row groups' ranges: each row
// group's rows are spread over the tiles its range covers, by the area it
// covers in each. Like the Xenium estimate, it assumes even density within
// a range; it only chooses between density squares and exact points.
export function rowGroupGridCounts(placed: PlacedRowGroups): TranscriptGridLevelMetadata {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (let index = 0; index < placed.rowGroups.length; index += 1) {
    minX = Math.min(minX, placed.bounds[index * 4] ?? Infinity)
    minY = Math.min(minY, placed.bounds[index * 4 + 1] ?? Infinity)
    maxX = Math.max(maxX, placed.bounds[index * 4 + 2] ?? -Infinity)
    maxY = Math.max(maxY, placed.bounds[index * 4 + 3] ?? -Infinity)
  }

  const span = Math.max(maxX - minX, maxY - minY)
  const tile =
    Number.isFinite(span) && span > 0
      ? 2 ** Math.ceil(Math.log2(span / ESTIMATE_TILES_PER_SIDE))
      : 1
  const counts = new Map<string, number>()

  placed.rowGroups.forEach((group, index) => {
    const x0 = placed.bounds[index * 4] ?? Infinity
    const y0 = placed.bounds[index * 4 + 1] ?? Infinity
    const x1 = placed.bounds[index * 4 + 2] ?? -Infinity
    const y1 = placed.bounds[index * 4 + 3] ?? -Infinity

    if (!(x1 >= x0 && y1 >= y0)) {
      return
    }

    const area = (x1 - x0) * (y1 - y0)
    const firstCol = Math.floor(x0 / tile)
    const lastCol = Math.floor(x1 / tile)
    const firstRow = Math.floor(y0 / tile)
    const lastRow = Math.floor(y1 / tile)

    for (let row = firstRow; row <= lastRow; row += 1) {
      for (let col = firstCol; col <= lastCol; col += 1) {
        const share =
          area > 0
            ? ((Math.min(x1, (col + 1) * tile) - Math.max(x0, col * tile)) *
                (Math.min(y1, (row + 1) * tile) - Math.max(y0, row * tile))) /
              area
            : 1 / ((lastCol - firstCol + 1) * (lastRow - firstRow + 1))
        const key = `${col},${row}`
        counts.set(key, (counts.get(key) ?? 0) + group.rows * share)
      }
    }
  })

  const gridKeys: string[] = []
  const transcriptCounts: number[] = []

  // Shares stay fractional: a row group spread thinly over many tiles would
  // round to nothing.
  for (const [key, count] of counts) {
    if (count > 0) {
      gridKeys.push(key)
      transcriptCounts.push(count)
    }
  }

  return { level: 0, tileSizeMicrometers: tile, gridKeys, transcriptCounts }
}

export type RowGroupReader = (
  rowGroups: readonly SpatialDataPointsRowGroup[],
  signal: AbortSignal,
) => Promise<readonly SpatialDataPoints[]>

interface CachedRowGroup {
  readonly rows: number
  // The read that brings it, with its place in the read's result.
  readonly load: SharedLoad<readonly SpatialDataPoints[]>
  readonly index: number
  points: SpatialDataPoints | null
  used: number
}

// Row groups read for earlier views, kept up to `budgetRows` rows besides
// those the current view needs, least recently used dropped first. Views
// that ask for the same row groups at once share one read, which stops only
// once every caller has stopped waiting.
export class RowGroupPointsCache {
  private readonly entries = new Map<string, CachedRowGroup>()
  private clock = 0

  constructor(
    private readonly read: RowGroupReader,
    private readonly budgetRows: number,
  ) {}

  async points(
    rowGroups: readonly SpatialDataPointsRowGroup[],
    signal: AbortSignal | undefined,
  ): Promise<readonly SpatialDataPoints[]> {
    this.clock += 1
    const wanted = rowGroups.map((group) => [rowGroupKey(group), group] as const)
    const missing = wanted.filter(([key]) => {
      const entry = this.entries.get(key)
      return entry === undefined || (entry.points === null && entry.load.aborted)
    })

    if (missing.length > 0) {
      const groups = missing.map(([, group]) => group)
      const load = sharedLoad((loadSignal) => this.read(groups, loadSignal))

      missing.forEach(([key, group], index) => {
        this.entries.set(key, { rows: group.rows, load, index, points: null, used: 0 })
      })
      load.promise.then(
        (points) => {
          missing.forEach(([key], index) => {
            const entry = this.entries.get(key)

            if (entry?.load === load) {
              entry.points = points[index] ?? null
            }
          })
        },
        () => {
          missing.forEach(([key]) => {
            if (this.entries.get(key)?.load === load) {
              this.entries.delete(key)
            }
          })
        },
      )
    }

    const points = await Promise.all(
      wanted.map(async ([key]) => {
        const entry = this.entries.get(key)

        if (entry === undefined) {
          throw new Error('A row group left the cache while it was read.')
        }

        entry.used = this.clock
        const read = entry.points ?? (await entry.load.wait(signal))[entry.index]

        if (read === undefined) {
          throw new Error('A row group read returned no points.')
        }

        return read
      }),
    )

    this.evict(new Set(wanted.map(([key]) => key)))
    return points
  }

  clear(): void {
    this.entries.clear()
  }

  private evict(keep: ReadonlySet<string>): void {
    let rows = 0

    for (const [key, entry] of this.entries) {
      if (!keep.has(key) && entry.points !== null) {
        rows += entry.rows
      }
    }

    const oldest = [...this.entries.entries()]
      .filter(([key, entry]) => !keep.has(key) && entry.points !== null)
      .sort((left, right) => left[1].used - right[1].used)

    for (const [key, entry] of oldest) {
      if (rows <= this.budgetRows) {
        break
      }

      this.entries.delete(key)
      rows -= entry.rows
    }
  }
}

function rowGroupKey(group: SpatialDataPointsRowGroup): string {
  return `${group.part}:${group.index}`
}
