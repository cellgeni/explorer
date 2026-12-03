import { compressors } from 'hyparquet-compressors'
import { describe, expect, it } from 'vitest'
import { readParquetColumns } from './parquetColumns'
import {
  asyncBufferFromBytes,
  xeniumCellsFixtureBytes,
  XENIUM_CELLS_FIXTURE_ROWS,
} from '../test/xeniumCellsFixtures'

describe('readParquetColumns', () => {
  it('reports the rows decoded, from none once the footer is read to all of them', async () => {
    const reports: [number, number][] = []

    await readParquetColumns({
      file: asyncBufferFromBytes(xeniumCellsFixtureBytes('cells.parquet')),
      compressors,
      columns: ['x_centroid', 'y_centroid', 'no_such_column'],
      onRowsRead: (rowsRead, rows) => {
        reports.push([rowsRead, rows])
      },
    })

    expect(reports[0]).toEqual([0, XENIUM_CELLS_FIXTURE_ROWS])
    expect(reports.at(-1)).toEqual([XENIUM_CELLS_FIXTURE_ROWS, XENIUM_CELLS_FIXTURE_ROWS])
    // Never backwards.
    expect(reports.map(([rowsRead]) => rowsRead)).toEqual(
      reports.map(([rowsRead]) => rowsRead).sort((a, b) => a - b),
    )
  })

  it('counts only the rows asked for, though a page holds more', async () => {
    const reports: [number, number][] = []
    const columns = await readParquetColumns({
      file: asyncBufferFromBytes(xeniumCellsFixtureBytes('cells.parquet')),
      compressors,
      columns: ['x_centroid'],
      rowEnd: 4,
      onRowsRead: (rowsRead, rows) => {
        reports.push([rowsRead, rows])
      },
    })

    expect(columns.x_centroid).toHaveLength(4)
    expect(reports.at(-1)).toEqual([4, 4])
  })
})
