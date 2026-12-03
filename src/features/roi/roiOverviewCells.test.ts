import { parquetReadObjects } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox, type DataPoint } from '../../data/coords'
import { cellsOverviewFromColumns } from '../../data/hyparquetCells'
import { roiSelectionContains, type RoiSelection } from '../../data/roiSelection'
import { overviewCellsToLayerData } from '../../rendering/cellPointRenderer'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import {
  asyncBufferFromBytes,
  rangeFetcher,
  xeniumCellsFixtureBytes,
  XENIUM_CELLS_FIXTURE_ROWS,
} from '../../test/xeniumCellsFixtures'
import { handleCellsOverviewRequest } from '../../workers/cellsOverviewCore'
import { xeniumOverviewCells } from './roiOverviewCells'

// Overview cells as overviewCellsToLayerData makes them: y drawn as -y.
function cell(
  id: string,
  x: number,
  y: number,
  extra: Partial<OverviewCellDatum> = {},
): OverviewCellDatum {
  return {
    id,
    position: [x, -y, 0],
    radiusPixels: 1,
    fillColor: [0, 0, 0, 255],
    transcriptCount: 10,
    ...extra,
  }
}

const bbox: BBox = {
  minX: micrometers(0),
  maxX: micrometers(10),
  minY: micrometers(0),
  maxY: micrometers(10),
}

function point(x: number, y: number): DataPoint {
  return { x: micrometers(x), y: micrometers(y) }
}

function cellsIn(
  cells: readonly OverviewCellDatum[],
  selection: RoiSelection,
  limit: number | null = null,
) {
  const overview = xeniumOverviewCells(cells)

  if (overview === null) {
    throw new Error('Expected an overview with cell IDs.')
  }

  return Array.from(overview.rowsInSelection(selection, limit), (row) =>
    overview.cellAtRow(row),
  )
}

describe('xeniumOverviewCells', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists the cells in a box, edges included, in row order with their rows', () => {
    const cells = [
      cell('a', 5, 5, { cellArea: 30 }),
      cell('outside', 11, 5),
      cell('edge', 10, 0, { transcriptCount: 3 }),
      cell('no-area', 0, 10),
    ]

    expect(cellsIn(cells, { kind: 'box', bbox })).toEqual([
      {
        id: 'a',
        position: { x: 5, y: 5 },
        transcriptCount: 10,
        cellArea: 30,
        cellFeatureMatrixRow: 0,
      },
      {
        id: 'edge',
        position: { x: 10, y: 0 },
        transcriptCount: 3,
        cellFeatureMatrixRow: 2,
      },
      {
        id: 'no-area',
        position: { x: 0, y: 10 },
        transcriptCount: 10,
        cellFeatureMatrixRow: 3,
      },
    ])
  })

  it('keeps the first cells in row order up to the limit', () => {
    const cells = [cell('a', 1, 1), cell('b', 2, 2), cell('c', 3, 3)]

    expect(cellsIn(cells, { kind: 'box', bbox }, 2).map((found) => found.id)).toEqual([
      'a',
      'b',
    ])
  })

  it('selects a lasso by the even-odd rule, as roiSelectionContains does', () => {
    // A bow tie: two lobes, crossing at (5, 5), whose box covers every cell.
    const lasso: RoiSelection = {
      kind: 'lasso',
      bbox,
      points: [point(0, 0), point(10, 10), point(10, 0), point(0, 10)],
    }
    const cells = Array.from({ length: 121 }, (_value, index) =>
      cell(`cell-${index}`, (index % 11) + 0.25, Math.floor(index / 11) + 0.5),
    )
    const inside = cellsIn(cells, lasso).map((found) => found.id)

    expect(inside.length).toBeGreaterThan(0)
    expect(inside.length).toBeLessThan(cells.length / 2)
    expect(inside).toEqual(
      cells
        .filter((candidate) =>
          roiSelectionContains(
            lasso,
            point(candidate.position[0] ?? 0, -(candidate.position[1] ?? 0)),
          ),
        )
        .map((candidate) => candidate.id),
    )
  })

  it('gives nothing for an overview without cell IDs, which only the file has', () => {
    const cells = [cell('overview-cell-0', 1, 1), cell('overview-cell-1', 2, 2)]

    expect(xeniumOverviewCells(cells)).toBeNull()
  })

  // Selections and the gene overlay join an overview cell to the matrix by its
  // index, so the index must be the cell's row in cells.parquet, row groups
  // and all, as the overview worker reads it.
  it("gives each cell's row in cells.parquet as its index", async () => {
    const bytes = xeniumCellsFixtureBytes('cells.parquet')
    vi.stubGlobal('fetch', rangeFetcher(bytes))
    let columns: Parameters<typeof cellsOverviewFromColumns>[0] | null = null

    await handleCellsOverviewRequest(
      { url: 'https://example.test/xenium/cells.parquet', includeCellIds: true },
      (response) => {
        if ('progress' in response) return
        if (!response.ok) throw new Error(response.error)
        columns = response.columns
      },
    )

    if (columns === null) {
      throw new Error('The overview worker did not answer.')
    }

    const overview = xeniumOverviewCells(
      overviewCellsToLayerData(cellsOverviewFromColumns(columns)),
    )
    const fileRows = await parquetReadObjects({
      file: asyncBufferFromBytes(bytes),
      compressors,
      columns: ['cell_id', 'x_centroid', 'y_centroid', 'transcript_counts', 'cell_area'],
    })
    const everywhere: BBox = {
      minX: micrometers(-1e9),
      maxX: micrometers(1e9),
      minY: micrometers(-1e9),
      maxY: micrometers(1e9),
    }

    expect(fileRows).toHaveLength(XENIUM_CELLS_FIXTURE_ROWS)
    expect(
      Array.from(
        overview?.rowsInSelection({ kind: 'box', bbox: everywhere }, null) ?? [],
      ),
    ).toEqual(fileRows.map((_row, index) => index))
    fileRows.forEach((row, index) => {
      expect(overview?.cellAtRow(index)).toEqual({
        id: row.cell_id,
        position: { x: row.x_centroid, y: row.y_centroid },
        transcriptCount: Number(row.transcript_counts),
        ...(row.cell_area === null ? {} : { cellArea: row.cell_area }),
        cellFeatureMatrixRow: index,
      })
    })
  })
})
