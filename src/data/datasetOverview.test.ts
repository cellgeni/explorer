import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_OVERVIEW_CELL_LIMIT,
  cellsParquetUrl,
  loadDatasetOverview,
} from './datasetOverview'
import { CellsParquetDecodeError } from './hyparquetCells'
import { micrometers } from './coords'
import type { ReadCellsOverviewOptions } from './hyparquetCells'

describe('dataset overview loader', () => {
  it('builds the cells.parquet URL from a dataset base URL', () => {
    expect(cellsParquetUrl('https://example.test/xenium/')).toBe(
      'https://example.test/xenium/cells.parquet',
    )
  })

  it('validates Range support before reading cells.parquet', async () => {
    const validateRangeSupport = vi.fn(async () => undefined)
    const readCells = vi.fn(async () => [])

    await loadDatasetOverview('https://example.test/xenium/', {
      readCells,
      validateRangeSupport,
    })

    expect(validateRangeSupport).toHaveBeenCalledWith(
      'https://example.test/xenium/cells.parquet',
      { label: 'cells.parquet' },
    )
    expect(readCells).toHaveBeenCalled()
  })

  it('uses the default first-paint cell limit', async () => {
    const calls: ReadCellsOverviewOptions[] = []

    await loadDatasetOverview('https://example.test/xenium/', {
      readCells: async (options) => {
        calls.push(options)
        return []
      },
      validateRangeSupport: async () => undefined,
    })

    expect(calls).toEqual([
      {
        url: 'https://example.test/xenium/cells.parquet',
        limit: DEFAULT_OVERVIEW_CELL_LIMIT,
      },
    ])
  })

  it('omits the row limit when all overview cells are requested', async () => {
    const calls: ReadCellsOverviewOptions[] = []

    await loadDatasetOverview('https://example.test/xenium/', {
      limit: null,
      readCells: async (options) => {
        calls.push(options)
        return []
      },
      validateRangeSupport: async () => undefined,
    })

    expect(calls).toEqual([
      {
        url: 'https://example.test/xenium/cells.parquet',
      },
    ])
  })

  it('passes through the optimized no-cell-id overview option', async () => {
    const calls: ReadCellsOverviewOptions[] = []

    await loadDatasetOverview('https://example.test/xenium/', {
      includeCellIds: false,
      limit: null,
      readCells: async (options) => {
        calls.push(options)
        return []
      },
      validateRangeSupport: async () => undefined,
    })

    expect(calls).toEqual([
      {
        url: 'https://example.test/xenium/cells.parquet',
        includeCellIds: false,
      },
    ])
  })

  it('reports its steps: the range check, then the cells read, whose lines replace each other in the log', async () => {
    const onProgress = vi.fn()

    await loadDatasetOverview('https://example.test/xenium/', {
      limit: null,
      onProgress,
      validateRangeSupport: async () => {
        expect(onProgress.mock.calls).toEqual([['Checking cells.parquet']])
      },
      readCells: async (options) => {
        options.onRowsRead?.(0, 1_414_155)
        options.onRowsRead?.(707_078, 1_414_155)
        return []
      },
    })

    const reading = {
      coalesceKey: 'dataset-overview-read:https://example.test/xenium/cells.parquet',
    }
    expect(onProgress.mock.calls).toEqual([
      ['Checking cells.parquet'],
      ['Reading cells.parquet', reading],
      ['Reading cells.parquet: 0% of 1,414,155 cells', reading],
      ['Reading cells.parquet: 50% of 1,414,155 cells', reading],
    ])
  })

  it('falls back to DuckDB-compatible overview reads after a parquet decode failure', async () => {
    const onFallback = vi.fn()
    const readCells = vi.fn(async () => {
      throw new CellsParquetDecodeError('Unable to decode cells.parquet.')
    })
    const readFallbackCells = vi.fn(async () => [
      {
        position: { x: micrometers(1), y: micrometers(2) },
        transcriptCount: 3,
        cellArea: 4,
      },
    ])

    await expect(
      loadDatasetOverview('https://example.test/xenium/', {
        includeCellIds: false,
        limit: null,
        readCells,
        readFallbackCells,
        onFallback,
        validateRangeSupport: async () => undefined,
      }),
    ).resolves.toEqual([
      {
        position: { x: micrometers(1), y: micrometers(2) },
        transcriptCount: 3,
        cellArea: 4,
      },
    ])

    expect(readFallbackCells).toHaveBeenCalledWith({
      url: 'https://example.test/xenium/cells.parquet',
      includeCellIds: false,
      onFallback,
    })
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'Dataset overview',
        message: expect.stringContaining('switched to the DuckDB-WASM overview reader'),
        coalesceKey: 'dataset-overview-duckdb:https://example.test/xenium/cells.parquet',
      }),
    )
  })
})
