import { readCellsOverviewInWorker } from './cellsOverviewWorker'
import { isCellsParquetDecodeError } from './hyparquetCells'
import { datasetFileLabelFor, datasetFileUrlFor } from './datasetFiles'
import { assertHttpRangeSupport } from './rangeSupport'
import { notifyFallback, type FallbackNotifier } from './fallbackNotice'
import { rowProgressText, type LoadStepReporter } from './loadProgress'
import type { CellOverviewPoint, ReadCellsOverviewOptions } from './hyparquetCells'
import type { ReadCellsOverviewWithDuckDbOptions } from './duckdbCells'
import type { AssertHttpRangeSupportOptions } from './rangeSupport'
import { throwIfAborted } from '../utils/abort'

export const DEFAULT_OVERVIEW_CELL_LIMIT = 50_000

export type CellsOverviewReader = (
  options: ReadCellsOverviewOptions,
) => Promise<readonly CellOverviewPoint[]>

export type DatasetRangeValidator = (
  url: string,
  options?: AssertHttpRangeSupportOptions,
) => Promise<void>

export interface LoadDatasetOverviewOptions {
  readonly limit?: number | null
  readonly includeCellIds?: boolean
  readonly readCells?: CellsOverviewReader
  readonly readFallbackCells?: CellsOverviewReader
  readonly validateRangeSupport?: DatasetRangeValidator
  readonly onFallback?: FallbackNotifier
  // The read's steps, for the loading list and the activity log.
  readonly onProgress?: LoadStepReporter
  readonly signal?: AbortSignal
}

export async function loadDatasetOverview(
  baseUrl: string,
  options: LoadDatasetOverviewOptions = {},
): Promise<readonly CellOverviewPoint[]> {
  const readCells = options.readCells ?? readCellsOverviewInWorker
  const validateRangeSupport = options.validateRangeSupport ?? assertHttpRangeSupport
  const url = cellsParquetUrl(baseUrl)
  const limit =
    options.limit === null ? undefined : (options.limit ?? DEFAULT_OVERVIEW_CELL_LIMIT)
  const label = datasetFileLabelFor(baseUrl, 'cells')
  const { onProgress } = options
  const readingKey = { coalesceKey: `dataset-overview-read:${url}` }

  onProgress?.(`Checking ${label}`)
  await validateRangeSupport(url, {
    label,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })

  onProgress?.(`Reading ${label}`, readingKey)
  const readOptions: ReadCellsOverviewOptions = {
    url,
    ...(options.includeCellIds === undefined
      ? {}
      : { includeCellIds: options.includeCellIds }),
    ...(limit === undefined ? {} : { limit }),
    ...(options.onFallback === undefined ? {} : { onFallback: options.onFallback }),
    ...(onProgress === undefined
      ? {}
      : {
          onRowsRead: (rowsRead: number, rows: number) => {
            onProgress(
              `Reading ${label}: ${rowProgressText(rowsRead, rows)} cells`,
              readingKey,
            )
          },
        }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }

  try {
    return await readCells(readOptions)
  } catch (error) {
    if (!isCellsParquetDecodeError(error)) {
      throw error
    }

    throwIfAborted(options.signal)

    const readFallbackCells = options.readFallbackCells ?? readCellsOverviewWithDuckDb
    notifyFallback(options.onFallback, {
      source: 'Dataset overview',
      message:
        'The browser Parquet reader could not decode cells.parquet, so the app switched to the DuckDB-WASM overview reader.',
      action: 'The dataset can still load, but the first overview read may be slower.',
      detail: error instanceof Error ? error.message : String(error),
      coalesceKey: `dataset-overview-duckdb:${url}`,
    })
    onProgress?.(`Reading ${label} with DuckDB`)
    return readFallbackCells(readOptions)
  }
}

export function cellsParquetUrl(baseUrl: string): string {
  return datasetFileUrlFor(baseUrl, 'cells')
}

async function readCellsOverviewWithDuckDb(
  options: ReadCellsOverviewWithDuckDbOptions,
): Promise<readonly CellOverviewPoint[]> {
  const duckDbCells = await import('./duckdbCells')
  return duckDbCells.readCellsOverviewWithDuckDb(options)
}
