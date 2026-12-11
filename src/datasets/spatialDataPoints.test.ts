import { describe, expect, it } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { estimateTranscriptZarrViewportCount } from '../data/transcriptZarr'
import {
  readSpatialDataPoints,
  readSpatialDataPointsRowGroups,
  spatialDataPointsLayout,
  surveySpatialDataPoints,
  type SpatialDataPoints,
} from './spatialDataPoints'
import {
  spatialDataPointsDensity,
  spatialDataPointsGridCounts,
  spatialDataPointsViewport,
} from './spatialDataPointsQuery'
import { IDENTITY_AFFINE } from './spatialDataTransforms'
import { spatialDataPointsFixtureParts } from '../test/spatialDataPointsFixtures'

const FOLDER = 'https://example.test/sample.zarr/points/transcripts/points.parquet'
const LAYOUT = { x: 'x', y: 'y', featureKey: 'gene', instanceKey: 'cell' }

describe('spatialDataPointsLayout', () => {
  it('reads the axes and the keys spatialdata_attrs names', () => {
    expect(
      spatialDataPointsLayout(
        {
          axes: ['x', 'y', 'z'],
          spatialdata_attrs: { feature_key: 'gene', instance_key: 'cell' },
        },
        'points/transcripts',
      ),
    ).toEqual({ x: 'x', y: 'y', z: 'z', featureKey: 'gene', instanceKey: 'cell' })
  })

  it('takes axes as objects, and x and y when none are listed', () => {
    expect(
      spatialDataPointsLayout(
        { axes: [{ name: 'x' }, { name: 'y' }], spatialdata_attrs: {} },
        'points/transcripts',
      ),
    ).toEqual({ x: 'x', y: 'y' })
    expect(spatialDataPointsLayout({}, 'points/transcripts')).toEqual({ x: 'x', y: 'y' })
  })

  it('rejects points without x and y axes', () => {
    expect(() => spatialDataPointsLayout({ axes: ['x', 'z'] }, 'points/p')).toThrow(
      'points/p has axes x, z; points need x and y.',
    )
  })
})

describe('readSpatialDataPoints', () => {
  it('reads every part through the affine, leaving out rows without x or y', async () => {
    const points = await read({
      layout: { ...LAYOUT, z: 'z' },
      // x' = 2x + 100, y' = 2y + 10.
      affine: { a: 2, b: 0, c: 100, d: 0, e: 2, f: 10 },
    })

    expect(points.count).toBe(6)
    expect(points.skippedRows).toBe(1)
    expect(points.featureNames).toEqual(['Actb', 'Gad1', 'Sst', '(missing)'])
    expect(points.instanceNames).toEqual(['10', '11', '12'])
    expect(byRow(points)).toEqual([
      { row: 0, x: 102, y: 12, z: 0.5, feature: 'Actb', instance: '10' },
      { row: 1, x: 104, y: 16, z: 1.5, feature: 'Gad1', instance: '10' },
      { row: 3, x: 116, y: 28, z: 2.5, feature: 'Sst', instance: null },
      { row: 4, x: 118, y: 28, z: 3, feature: 'Actb', instance: '11' },
      { row: 5, x: 200, y: 90, z: 4, feature: 'Gad1', instance: '12' },
      { row: 6, x: 100, y: 10, z: Number.NaN, feature: '(missing)', instance: '12' },
    ])
  })

  it('keeps the points in grid order, each cell holding its own', async () => {
    const points = await read()
    const { grid } = points

    expect(grid.starts.at(-1)).toBe(points.count)

    for (let cell = 0; cell < grid.columnCount * grid.rowCount; cell += 1) {
      const col = (cell % grid.columnCount) + grid.col0
      const row = Math.floor(cell / grid.columnCount) + grid.row0

      for (
        let index = grid.starts[cell] ?? 0;
        index < (grid.starts[cell + 1] ?? 0);
        index += 1
      ) {
        expect(Math.floor((points.x[index] ?? 0) / grid.cellSize)).toBe(col)
        expect(Math.floor((points.y[index] ?? 0) / grid.cellSize)).toBe(row)
      }
    }
  })

  it('names the one feature after the element without a feature key', async () => {
    const points = await read({ layout: { x: 'x', y: 'y' } })

    expect(points.featureNames).toEqual(['transcripts'])
    expect(points.instances).toBeUndefined()
  })

  it('stops at the row limit', async () => {
    await expect(read({ rowLimit: 5 })).rejects.toThrow(
      'points/transcripts has 7 points. Points are read whole, up to 5, so these are not shown.',
    )
  })

  it('names a column the metadata declares and the files lack', async () => {
    await expect(
      read({ layout: { ...LAYOUT, featureKey: 'feature_name' } }),
    ).rejects.toThrow(
      'points/transcripts has no column feature_name in its Parquet files, though its metadata names it.',
    )
  })
})

describe('surveySpatialDataPoints', () => {
  it("lists every part's row groups with the x and y range they record", async () => {
    const survey = await surveySpatialDataPoints({
      label: 'points/transcripts',
      parts: spatialDataPointsFixtureParts(FOLDER, 'points_row_groups.parquet'),
      layout: LAYOUT,
    })

    expect(survey.rows).toBe(7)
    expect(survey.footers).toHaveLength(2)
    expect(
      survey.rowGroups.map((group) => ({
        ...group,
        // Row 6's x is written as -0.
        bounds:
          group.bounds === null
            ? null
            : Object.fromEntries(
                Object.entries(group.bounds).map(([key, value]) => [key, value + 0]),
              ),
      })),
    ).toEqual([
      {
        part: 0,
        index: 0,
        rowStart: 0,
        rows: 2,
        tableRowStart: 0,
        bounds: { minX: 1, minY: 1, maxX: 2, maxY: 3 },
      },
      // Row 2 has no x, so the range is row 3's alone.
      {
        part: 0,
        index: 1,
        rowStart: 2,
        rows: 2,
        tableRowStart: 2,
        bounds: { minX: 8, minY: 5, maxX: 8, maxY: 9 },
      },
      {
        part: 1,
        index: 0,
        rowStart: 0,
        rows: 2,
        tableRowStart: 4,
        bounds: { minX: 9, minY: 9, maxX: 50, maxY: 40 },
      },
      {
        part: 1,
        index: 1,
        rowStart: 2,
        rows: 1,
        tableRowStart: 6,
        bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      },
    ])
  })

  it('gives no range for a row group written without statistics', async () => {
    const survey = await surveySpatialDataPoints({
      label: 'points/transcripts',
      parts: spatialDataPointsFixtureParts(FOLDER, 'points_no_statistics.parquet'),
      layout: LAYOUT,
    })

    expect(survey.rowGroups).toMatchObject([{ rows: 7, bounds: null }])
  })
})

describe('readSpatialDataPointsRowGroups', () => {
  it('reads only the row groups asked for, numbering rows across the parts', async () => {
    const parts = spatialDataPointsFixtureParts(FOLDER, 'points_row_groups.parquet')
    const survey = await surveySpatialDataPoints({
      label: 'points/transcripts',
      parts,
      layout: LAYOUT,
    })

    const read = await readSpatialDataPointsRowGroups({
      label: 'points/transcripts',
      parts,
      layout: LAYOUT,
      affine: { a: 2, b: 0, c: 100, d: 0, e: 2, f: 10 },
      footers: survey.footers,
      rowGroups: survey.rowGroups.slice(1, 3),
    })

    expect(read).toHaveLength(2)
    expect(read[0]?.skippedRows).toBe(1)
    expect(byRow(read[0] as SpatialDataPoints)).toEqual([
      { row: 3, x: 116, y: 28, z: undefined, feature: 'Sst', instance: null },
    ])
    expect(byRow(read[1] as SpatialDataPoints)).toEqual([
      { row: 4, x: 118, y: 28, z: undefined, feature: 'Actb', instance: '11' },
      { row: 5, x: 200, y: 90, z: undefined, feature: 'Gad1', instance: '12' },
    ])
  })
})

describe('SpatialData points queries', () => {
  it('reads several sets of points together, counting features by name', async () => {
    const parts = spatialDataPointsFixtureParts(FOLDER, 'points_row_groups.parquet')
    const survey = await surveySpatialDataPoints({
      label: 'points/transcripts',
      parts,
      layout: LAYOUT,
    })
    const sets = await readSpatialDataPointsRowGroups({
      label: 'points/transcripts',
      parts,
      layout: LAYOUT,
      affine: IDENTITY_AFFINE,
      footers: survey.footers,
      rowGroups: survey.rowGroups,
    })
    const box = bbox(0, 0, 60, 60)

    const viewport = spatialDataPointsViewport(sets, box, {
      featureNames: [],
      pointLimit: 100,
      groupLimit: 10,
    })
    expect(viewport.points.map((point) => point.id).sort()).toEqual([
      '0',
      '1',
      '3',
      '4',
      '5',
      '6',
    ])
    expect(viewport.groups).toEqual([
      { featureName: 'Actb', fovName: null, count: 2 },
      { featureName: 'Gad1', fovName: null, count: 2 },
      { featureName: '(missing)', fovName: null, count: 1 },
      { featureName: 'Sst', fovName: null, count: 1 },
    ])
    // The limit counts across the sets.
    expect(
      spatialDataPointsViewport(sets, box, {
        featureNames: ['gad1'],
        pointLimit: 1,
        groupLimit: 10,
      }),
    ).toMatchObject({ hitPointLimit: true, points: [{ featureName: 'Gad1' }] })
    expect(
      spatialDataPointsDensity(sets, box, {
        featureNames: ['Actb'],
        maxBins: 1,
        sourceFile: 'points/transcripts',
      }),
    ).toMatchObject({ visibleTranscriptCount: 2, bins: [{ count: 2 }] })
  })

  it('lists the points in a box, of the named features', async () => {
    const points = await read()
    const box = bbox(0, 0, 10, 10)

    const all = spatialDataPointsViewport(points, box, {
      featureNames: [],
      pointLimit: 100,
      groupLimit: 10,
    })
    expect(all.points.map((point) => point.id).sort()).toEqual(['0', '1', '3', '4', '6'])
    expect(all.groups).toEqual([
      { featureName: 'Actb', fovName: null, count: 2 },
      { featureName: '(missing)', fovName: null, count: 1 },
      { featureName: 'Gad1', fovName: null, count: 1 },
      { featureName: 'Sst', fovName: null, count: 1 },
    ])
    expect(all.hitPointLimit).toBe(false)

    const actb = spatialDataPointsViewport(points, box, {
      featureNames: ['ACTB'],
      pointLimit: 100,
      groupLimit: 10,
    })
    expect(actb.points.map((point) => point.id).sort()).toEqual(['0', '4'])
    expect(actb.points.find((point) => point.id === '0')).toEqual({
      id: '0',
      cellId: '10',
      cellAssignment: 'known',
      featureName: 'Actb',
      fovName: null,
      position: { x: 1, y: 1 },
      qv: Number.NaN,
    })

    // Neither a name that is no feature nor a lasso that leaves none out.
    expect(
      spatialDataPointsViewport(points, box, {
        featureNames: ['Snap25'],
        pointLimit: 100,
        groupLimit: 10,
      }).points,
    ).toEqual([])
    expect(
      spatialDataPointsViewport(points, box, {
        featureNames: [],
        pointLimit: 100,
        groupLimit: 10,
        contains: (point) => point.x > 5,
      }).points.map((point) => point.id),
    ).toEqual(expect.arrayContaining(['3', '4']))
  })

  it('says when the box holds more points than the limit', async () => {
    const points = await read()
    const result = spatialDataPointsViewport(points, bbox(0, 0, 100, 100), {
      featureNames: [],
      pointLimit: 2,
      groupLimit: 10,
    })

    expect(result.points).toHaveLength(2)
    expect(result.hitPointLimit).toBe(true)
  })

  it('marks points outside every instance as unassigned', async () => {
    const points = await read()
    const [sst] = spatialDataPointsViewport(points, bbox(0, 0, 100, 100), {
      featureNames: ['Sst'],
      pointLimit: 10,
      groupLimit: 10,
    }).points

    expect(sst).toMatchObject({ cellId: null, cellAssignment: 'unassigned' })
  })

  it('counts the points in squares of a power-of-two side', async () => {
    const points = await read()
    const result = spatialDataPointsDensity(points, bbox(0, 0, 64, 64), {
      featureNames: [],
      maxBins: 16,
      sourceFile: 'points/transcripts',
    })

    // 64 × 64 over 16 squares: 16-unit squares.
    expect(result.level.gridSizeMicrometers).toBe(16)
    expect(result.bins.map((bin) => [bin.binX, bin.binY, bin.count])).toEqual([
      [0, 0, 5],
      [3, 2, 1],
    ])
    expect(result.bins[0]?.featureGroups).toBeUndefined()
    expect(result.visibleTranscriptCount).toBe(6)
    expect(result.selectedFeatureNames).toEqual([])
    expect(result.sourceFile).toBe('points/transcripts')

    const gad1 = spatialDataPointsDensity(points, bbox(0, 0, 64, 64), {
      featureNames: ['Gad1'],
      maxBins: 16,
      sourceFile: 'points/transcripts',
    })
    expect(gad1.bins.map((bin) => [bin.binX, bin.binY, bin.count])).toEqual([
      [0, 0, 1],
      [3, 2, 1],
    ])
    expect(gad1.bins[0]?.featureGroups).toEqual([
      { featureName: 'Gad1', count: 1, position: { x: 2, y: 3 } },
    ])
    expect(gad1.selectedFeatureNames).toEqual(['Gad1'])
  })

  it('gives grid counts that estimate the points in a box', async () => {
    const points = await read()
    const counts = spatialDataPointsGridCounts(points)

    expect(counts.transcriptCounts.reduce((sum, count) => sum + count, 0)).toBe(6)
    expect(estimateTranscriptZarrViewportCount(counts, bbox(-1, -1, 60, 60))).toBe(6)
  })
})

async function read(
  options: Partial<Parameters<typeof readSpatialDataPoints>[0]> = {},
): Promise<SpatialDataPoints> {
  return readSpatialDataPoints({
    label: 'points/transcripts',
    parts: spatialDataPointsFixtureParts(FOLDER),
    layout: LAYOUT,
    affine: IDENTITY_AFFINE,
    rowLimit: 100,
    ...options,
  })
}

function byRow(points: SpatialDataPoints) {
  return Array.from({ length: points.count }, (_, index) => {
    const instance = points.instances?.[index] ?? -1

    return {
      row: points.tableRows[index],
      x: points.x[index],
      y: points.y[index],
      z: points.z?.[index],
      feature: points.featureNames[points.features[index] ?? 0],
      instance: instance < 0 ? null : points.instanceNames?.[instance],
    }
  }).sort((left, right) => (left.row ?? 0) - (right.row ?? 0))
}

function bbox(minX: number, minY: number, maxX: number, maxY: number): BBox {
  return {
    minX: micrometers(minX),
    minY: micrometers(minY),
    maxX: micrometers(maxX),
    maxY: micrometers(maxY),
  }
}
