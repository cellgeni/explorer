import { describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { estimateTranscriptZarrViewportCount } from '../data/transcriptZarr'
import type {
  SpatialDataPoints,
  SpatialDataPointsRowGroup,
  SpatialDataPointsSurvey,
} from './spatialDataPoints'
import {
  placeRowGroups,
  rowGroupGridCounts,
  rowGroupsInView,
  RowGroupPointsCache,
  type RowGroupReader,
} from './spatialDataPointsRowGroups'
import { IDENTITY_AFFINE } from './spatialDataTransforms'

// Four row groups of 1,000 rows over a 200 × 200 square, one per quadrant.
const SURVEY: SpatialDataPointsSurvey = {
  footers: [],
  rows: 4_000,
  rowGroups: [
    group(0, 0, { minX: 0, minY: 0, maxX: 100, maxY: 100 }),
    group(0, 1, { minX: 100, minY: 0, maxX: 200, maxY: 100 }),
    group(1, 0, { minX: 0, minY: 100, maxX: 100, maxY: 200 }),
    group(1, 1, { minX: 100, minY: 100, maxX: 200, maxY: 200 }),
  ],
}

describe('row groups placed in µm', () => {
  it('places each range through the affine, around its turned corners', () => {
    // x' = 2y + 10, y' = -x: a quarter turn and a scale.
    const placed = placeRowGroups(SURVEY, { a: 0, b: 2, c: 10, d: -1, e: 0, f: 0 })

    expect(Array.from(placed.bounds.subarray(0, 4))).toEqual([10, -100, 210, 0])
    expect(Array.from(placed.bounds.subarray(12, 16))).toEqual([210, -200, 410, -100])
  })

  it('lists the row groups a box meets, and their rows', () => {
    const placed = placeRowGroups(SURVEY, IDENTITY_AFFINE)

    expect(rowGroupsInView(placed, bbox(10, 10, 50, 50))).toEqual({
      rowGroups: [SURVEY.rowGroups[0]],
      rows: 1_000,
    })
    expect(rowGroupsInView(placed, bbox(90, 90, 110, 110)).rows).toBe(4_000)
    expect(rowGroupsInView(placed, bbox(300, 300, 400, 400)).rowGroups).toEqual([])
  })

  it('spreads each row group over the estimate tiles its range covers', () => {
    const placed = placeRowGroups(SURVEY, IDENTITY_AFFINE)
    const counts = rowGroupGridCounts(placed)

    // 200 µm over 128 tiles: 2 µm tiles.
    expect(counts.tileSizeMicrometers).toBe(2)
    expect(counts.transcriptCounts.reduce((sum, count) => sum + count, 0)).toBeCloseTo(
      4_000,
      -2,
    )
    // A 20 µm square of one quadrant holds about 4% of its rows.
    expect(estimateTranscriptZarrViewportCount(counts, bbox(20, 20, 40, 40))).toBeCloseTo(
      40,
      -1,
    )
  })
})

describe('RowGroupPointsCache', () => {
  it('reads only the row groups it lacks, and shares a read between callers', async () => {
    const read = reader()
    const cache = new RowGroupPointsCache(read, 10_000)
    const [first, second] = SURVEY.rowGroups

    const [a, b] = await Promise.all([
      cache.points([first!], undefined),
      cache.points([first!, second!], undefined),
    ])

    expect(a).toHaveLength(1)
    expect(b).toHaveLength(2)
    expect(b[0]).toBe(a[0])
    expect(read.mock.calls.map(([groups]) => groups.map((g) => g.index))).toEqual([
      [0],
      [1],
    ])

    await cache.points([second!, first!], undefined)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('drops the least recently used row groups past its budget, keeping the view', async () => {
    const read = reader()
    // Room for two row groups besides the view's.
    const cache = new RowGroupPointsCache(read, 2_000)
    const [g0, g1, g2, g3] = SURVEY.rowGroups

    await cache.points([g0!], undefined)
    await cache.points([g1!], undefined)
    await cache.points([g2!], undefined)
    await cache.points([g3!], undefined)
    read.mockClear()

    // g0 was dropped, g1 to g3 kept.
    await cache.points([g1!, g2!, g3!], undefined)
    expect(read).not.toHaveBeenCalled()
    await cache.points([g0!], undefined)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads again after every caller cancelled, and forgets a failed read', async () => {
    let fail = true
    const read = vi.fn<RowGroupReader>(
      (groups, signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })

          if (fail) {
            fail = false
            reject(new Error('HTTP 503'))
          } else {
            setTimeout(() => {
              resolve(groups.map(() => points()))
            }, 0)
          }
        }),
    )
    const cache = new RowGroupPointsCache(read, 10_000)
    const [g0] = SURVEY.rowGroups

    await expect(cache.points([g0!], undefined)).rejects.toThrow('HTTP 503')

    const controller = new AbortController()
    const cancelled = cache.points([g0!], controller.signal)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })

    await expect(cache.points([g0!], undefined)).resolves.toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(3)
  })
})

function group(
  part: number,
  index: number,
  bounds: NonNullable<SpatialDataPointsRowGroup['bounds']>,
): SpatialDataPointsRowGroup {
  return {
    part,
    index,
    rowStart: index * 1_000,
    rows: 1_000,
    tableRowStart: part * 2_000 + index * 1_000,
    bounds,
  }
}

function reader() {
  return vi.fn<RowGroupReader>(async (groups) => groups.map(() => points()))
}

function points(): SpatialDataPoints {
  return {
    count: 0,
    x: new Float32Array(0),
    y: new Float32Array(0),
    tableRows: new Uint32Array(0),
    features: new Uint32Array(0),
    featureNames: [],
    grid: {
      cellSize: 1,
      col0: 0,
      row0: 0,
      columnCount: 1,
      rowCount: 1,
      starts: new Uint32Array(2),
    },
    skippedRows: 0,
  }
}

function bbox(minX: number, minY: number, maxX: number, maxY: number): BBox {
  return {
    minX: micrometers(minX),
    minY: micrometers(minY),
    maxX: micrometers(maxX),
    maxY: micrometers(maxY),
  }
}
