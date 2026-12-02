import { datasetFileLabelFor, datasetFileUrlFor } from './datasetFiles'
import { assertHttpRangeSupport } from './rangeSupport'
import type { BBox } from './coords'
import type { RoiSelectionInput } from './roiSelection'
import { cachedXeniumDataset } from './xeniumDatasetCache'
import type { DatasetRangeValidator } from './datasetOverview'
import type { XeniumDataset } from '../datasets/xeniumDataset'
import type { XeniumOverviewCells } from '../datasets/xeniumDatasetReaders'
import { throwIfAborted } from '../utils/abort'
import type { DatasetCell } from '../datasets/spatialDataset'

export const ROI_CELL_EXPORT_LIMIT = 50_000

// An ROI's cells, marked when the reader stopped at its limit with more
// inside. Readers that return every cell, as the AnnData platforms do, leave
// it unmarked however many there are.
export type RoiCells = readonly DatasetCell[] & { readonly stoppedAtLimit?: true }

export function roiCellsStoppedAtLimit(cells: RoiCells): boolean {
  return cells.stoppedAtLimit === true
}

// The first `limit` of `cells`, read with a limit one higher: one more cell
// means the ROI holds more than were kept.
export function roiCellsWithin(cells: readonly DatasetCell[], limit: number): RoiCells {
  return cells.length > limit
    ? Object.assign(cells.slice(0, limit), { stoppedAtLimit: true as const })
    : cells
}

export interface LoadDatasetRoiCellsOptions {
  readonly getDataset?: (baseUrl: string) => XeniumDataset | Promise<XeniumDataset>
  readonly validateRangeSupport?: DatasetRangeValidator
  readonly signal?: AbortSignal
  readonly limit?: number
  // The open dataset's overview, which holds the file's cells already.
  readonly overviewCells?: XeniumOverviewCells
}

// One Xenium cell's row, with every column cells.parquet has (the nucleus
// count and segmentation method a selection's read leaves out), by its ID
// within `bbox`; null when it is not there. A panel's cell card reads it.
export async function loadDatasetCellRow(
  baseUrl: string,
  cellId: string,
  bbox: BBox,
  options: Pick<LoadDatasetRoiCellsOptions, 'getDataset' | 'signal'> = {},
): Promise<DatasetCell | null> {
  const dataset =
    options.getDataset === undefined
      ? await cachedXeniumDataset(baseUrl)
      : await options.getDataset(baseUrl)
  throwIfAborted(options.signal)

  const cell = await dataset.cellRow(cellId, bbox)
  throwIfAborted(options.signal)
  return cell
}

export async function loadDatasetRoiCells(
  baseUrl: string,
  selection: RoiSelectionInput,
  options: LoadDatasetRoiCellsOptions = {},
): Promise<RoiCells> {
  const validateRangeSupport = options.validateRangeSupport ?? assertHttpRangeSupport
  const { overviewCells } = options

  if (overviewCells === undefined) {
    await validateRangeSupport(datasetFileUrlFor(baseUrl, 'cells'), {
      label: datasetFileLabelFor(baseUrl, 'cells'),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    throwIfAborted(options.signal)
  }

  const dataset =
    options.getDataset === undefined
      ? await cachedXeniumDataset(baseUrl)
      : await options.getDataset(baseUrl)
  throwIfAborted(options.signal)

  const limit = options.limit ?? ROI_CELL_EXPORT_LIMIT
  const cells = await dataset.cells(selection, {
    limit: limit + 1,
    ...(overviewCells === undefined ? {} : { overviewCells }),
  })
  throwIfAborted(options.signal)

  return roiCellsWithin(cells, limit)
}
