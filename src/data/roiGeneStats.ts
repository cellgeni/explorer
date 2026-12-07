import { aggregateGex, gexFromCellFeatureMatrixH5 } from './gex'
import { datasetFileAbsent, datasetFileLabelFor, datasetFileUrlFor } from './datasetFiles'
import { assertHttpRangeSupport } from './rangeSupport'
import { cachedXeniumDataset } from './xeniumDatasetCache'
import { notifyFallback, type FallbackNotifier } from './fallbackNotice'
import type { CellId } from './cellid'
import type { DatasetRangeValidator } from './datasetOverview'
import type { CellFeatureMatrixReadOptions, GexResult } from './gex'
import { isAbortError, throwIfAborted } from '../utils/abort'
import type { DatasetCell } from '../datasets/spatialDataset'

export const ROI_GENE_STATS_CELL_LIMIT = 10_000
export const ROI_GENE_STATS_GENE_LIMIT = 10

export interface RoiGeneStat {
  readonly gene: string
  readonly count: number
  readonly detectedCells: number
  readonly percentCells: number
  readonly meanPerCell: number
  readonly percentTotal: number
}

export interface RoiGeneStats {
  readonly genes: readonly RoiGeneStat[]
  readonly cellCount: number
  readonly sampledCellCount: number
  readonly totalCount: number
  readonly hitCellLimit: boolean
}

export type RoiGeneStatsSampleStrategy = 'stratified' | 'head'
export type RoiGeneStatsH5Fallback = 'always' | 'range-read'

interface RoiGeneStatsDataset {
  matrix(
    ids: readonly CellId[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<GexResult>
  matrixForCells?(cells: readonly DatasetCell[]): Promise<GexResult>
  transcriptsForCellIds?(cellIds: readonly CellId[], minQv?: number): Promise<GexResult>
}

export interface LoadDatasetRoiGeneStatsOptions {
  readonly getDataset?: (
    baseUrl: string,
  ) => RoiGeneStatsDataset | Promise<RoiGeneStatsDataset>
  readonly validateRangeSupport?: DatasetRangeValidator
  readonly signal?: AbortSignal
  readonly cellLimit?: number
  readonly geneLimit?: number
  readonly sampleStrategy?: RoiGeneStatsSampleStrategy
  // When the Zarr matrix cannot serve the cells, cell_feature_matrix.h5 is
  // read by range (about 14 MB for the first cells of the 433 MB Xenium demo
  // file), or whole from a host that ignores Range. 'range-read' falls back
  // only after a Range probe of the H5 file, so reads nobody asked for, such
  // as the viewport warm-up, never download the whole file.
  readonly h5Fallback?: RoiGeneStatsH5Fallback
  readonly allowTranscriptFallback?: boolean
  readonly onFallback?: FallbackNotifier
  readonly readH5Matrix?: (
    url: string,
    cellIds: readonly CellId[],
    options?: CellFeatureMatrixReadOptions,
  ) => Promise<GexResult>
}

export async function loadDatasetRoiGeneStats(
  baseUrl: string,
  cells: readonly DatasetCell[],
  options: LoadDatasetRoiGeneStatsOptions = {},
): Promise<RoiGeneStats> {
  const sampledCells = roiGeneStatsCells(cells, options)

  if (sampledCells.length === 0) {
    return emptyRoiGeneStats(cells.length)
  }

  const dataset =
    options.getDataset === undefined
      ? await cachedXeniumDataset(baseUrl)
      : await options.getDataset(baseUrl)
  throwIfAborted(options.signal)

  const sampledCellIds = sampledCells.map((cell) => cell.id)
  const matrix = await loadRoiGeneStatsMatrix(baseUrl, dataset, sampledCells, {
    validateRangeSupport: options.validateRangeSupport ?? assertHttpRangeSupport,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    h5Fallback: options.h5Fallback ?? 'always',
    allowTranscriptFallback: options.allowTranscriptFallback ?? false,
    onFallback: options.onFallback,
    readH5Matrix: options.readH5Matrix ?? gexFromCellFeatureMatrixH5,
  })
  throwIfAborted(options.signal)

  return summarizeRoiGeneExpression(matrix, {
    cellCount: cells.length,
    sampledCellIds,
    geneLimit: normalizeLimit(options.geneLimit, ROI_GENE_STATS_GENE_LIMIT),
  })
}

export function summarizeRoiGeneExpression<ElementId extends string = CellId>(
  matrix: GexResult<ElementId>,
  options: {
    readonly cellCount: number
    readonly sampledCellIds: readonly ElementId[]
    readonly geneLimit?: number
  },
): RoiGeneStats {
  const sampledCellCount = options.sampledCellIds.length
  const geneLimit = normalizeLimit(options.geneLimit, ROI_GENE_STATS_GENE_LIMIT)

  if (sampledCellCount === 0) {
    return emptyRoiGeneStats(options.cellCount)
  }

  const detectedCellCounts = new Map<string, number>()

  for (const cellId of options.sampledCellIds) {
    const cell = matrix.cells.get(cellId)

    if (cell === undefined) {
      continue
    }

    for (let index = 0; index < cell.geneNames.length; index += 1) {
      const gene = cell.geneNames[index]
      const count = cell.counts[index]

      if (gene === undefined || count === undefined || count <= 0) {
        continue
      }

      detectedCellCounts.set(gene, (detectedCellCounts.get(gene) ?? 0) + 1)
    }
  }

  const aggregatedGenes = aggregateGex(matrix.cells)
  let totalCount = 0

  for (const gene of aggregatedGenes) {
    totalCount += gene.count
  }

  return {
    genes: aggregatedGenes.slice(0, geneLimit).map(({ gene, count }) => ({
      gene,
      count,
      detectedCells: detectedCellCounts.get(gene) ?? 0,
      percentCells: ((detectedCellCounts.get(gene) ?? 0) / sampledCellCount) * 100,
      meanPerCell: count / sampledCellCount,
      percentTotal: totalCount === 0 ? 0 : (count / totalCount) * 100,
    })),
    cellCount: options.cellCount,
    sampledCellCount,
    totalCount,
    hitCellLimit: sampledCellCount < options.cellCount,
  }
}

async function loadRoiGeneStatsMatrix(
  baseUrl: string,
  dataset: RoiGeneStatsDataset,
  cells: readonly DatasetCell[],
  options: {
    readonly validateRangeSupport: DatasetRangeValidator
    readonly signal?: AbortSignal
    readonly h5Fallback: RoiGeneStatsH5Fallback
    readonly allowTranscriptFallback: boolean
    readonly onFallback: FallbackNotifier | undefined
    readonly readH5Matrix: (
      url: string,
      cellIds: readonly CellId[],
      options?: CellFeatureMatrixReadOptions,
    ) => Promise<GexResult>
  },
): Promise<GexResult> {
  let matrixError: unknown
  const cellIds = cells.map((cell) => cell.id)
  // Where the manifest declares the Zarr matrix absent, cell_feature_matrix.h5
  // is the matrix, so it is read with no notice.
  const zarrAbsent = datasetFileAbsent(baseUrl, 'cellFeatureMatrix')

  try {
    if (zarrAbsent) {
      throw declaredAbsentError(baseUrl, 'cellFeatureMatrix')
    }

    const [matrix] = await Promise.all([
      dataset.matrixForCells === undefined
        ? dataset.matrix(
            cellIds,
            options.signal === undefined ? {} : { signal: options.signal },
          )
        : dataset.matrixForCells(cells),
      options
        .validateRangeSupport(datasetFileUrlFor(baseUrl, 'cellFeatureMatrix'), {
          label: datasetFileLabelFor(baseUrl, 'cellFeatureMatrix'),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
        .then(() => {
          throwIfAborted(options.signal)
        }),
    ])

    return matrix
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }

    if (options.h5Fallback === 'range-read') {
      await assertH5RangeRead(baseUrl, error, options)
    }

    matrixError = error

    // No switch to an H5 the manifest declares absent.
    if (!zarrAbsent && !datasetFileAbsent(baseUrl, 'cellFeatureMatrixH5')) {
      notifyFallback(options.onFallback, {
        source: 'ROI genes',
        message:
          'ROI gene stats could not use the native Zarr cell-feature matrix, so the app switched to cell_feature_matrix.h5.',
        action:
          'ROI gene summaries can continue, but the H5 compatibility path may be slower.',
        detail: error instanceof Error ? error.message : String(error),
        coalesceKey: `roi-genes-h5:${baseUrl}`,
      })
    }
  }

  try {
    if (datasetFileAbsent(baseUrl, 'cellFeatureMatrixH5')) {
      throw declaredAbsentError(baseUrl, 'cellFeatureMatrixH5')
    }

    return await options.readH5Matrix(
      datasetFileUrlFor(baseUrl, 'cellFeatureMatrixH5'),
      cellIds,
      options.signal === undefined ? {} : { signal: options.signal },
    )
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }

    if (
      !options.allowTranscriptFallback ||
      dataset.transcriptsForCellIds === undefined ||
      datasetFileAbsent(baseUrl, 'transcripts')
    ) {
      throw unsupportedRoiGeneStatsError(matrixError, error)
    }

    notifyFallback(options.onFallback, {
      source: 'ROI genes',
      message:
        'ROI gene stats could not use the Zarr or H5 cell-feature matrix, so the app switched to transcript aggregation.',
      action:
        'This fallback is intended for explicit compatibility paths and may be slower than matrix-backed summaries.',
      detail: error instanceof Error ? error.message : String(error),
      coalesceKey: `roi-genes-transcripts:${baseUrl}`,
    })
  }

  await options.validateRangeSupport(datasetFileUrlFor(baseUrl, 'transcripts'), {
    label: datasetFileLabelFor(baseUrl, 'transcripts'),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)

  return dataset.transcriptsForCellIds(cellIds)
}

// The H5 worker reads a whole file from a host that answers Range with 200,
// so the probe's 206 is what keeps a 'range-read' fallback to range reads.
async function assertH5RangeRead(
  baseUrl: string,
  zarrCause: unknown,
  options: {
    readonly validateRangeSupport: DatasetRangeValidator
    readonly signal?: AbortSignal
  },
): Promise<void> {
  try {
    if (datasetFileAbsent(baseUrl, 'cellFeatureMatrixH5')) {
      throw declaredAbsentError(baseUrl, 'cellFeatureMatrixH5')
    }

    await options.validateRangeSupport(
      datasetFileUrlFor(baseUrl, 'cellFeatureMatrixH5'),
      {
        label: datasetFileLabelFor(baseUrl, 'cellFeatureMatrixH5'),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }

    throw new RoiGeneStatsH5FallbackSkippedError(zarrCause, error)
  }

  throwIfAborted(options.signal)
}

// The cells ROI gene stats read, on every platform: up to `cellLimit`
// (10,000 by default), an even sample of a larger selection, or its first
// cells with the 'head' strategy.
export function roiGeneStatsCells(
  cells: readonly DatasetCell[],
  options: {
    readonly cellLimit?: number
    readonly sampleStrategy?: RoiGeneStatsSampleStrategy
  } = {},
): readonly DatasetCell[] {
  const cellLimit = normalizeLimit(options.cellLimit, ROI_GENE_STATS_CELL_LIMIT)
  const strategy = options.sampleStrategy ?? 'stratified'

  if (cells.length <= cellLimit) {
    return cells
  }

  if (strategy === 'head') {
    return cells.slice(0, cellLimit)
  }

  const sampledCells: DatasetCell[] = []
  const stride = cells.length / cellLimit

  for (let index = 0; index < cellLimit; index += 1) {
    const cell = cells[Math.floor(index * stride)]

    if (cell !== undefined) {
      sampledCells.push(cell)
    }
  }

  return sampledCells
}

function emptyRoiGeneStats(cellCount: number): RoiGeneStats {
  return {
    genes: [],
    cellCount,
    sampledCellCount: 0,
    totalCount: 0,
    hitCellLimit: false,
  }
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.max(1, Math.floor(value))
}

// The Zarr matrix could not serve the cells, and a 'range-read' fallback found
// that cell_feature_matrix.h5 cannot be range-read.
export class RoiGeneStatsH5FallbackSkippedError extends Error {
  constructor(zarrCause: unknown, h5Cause: unknown) {
    super(
      'The native Zarr cell-feature matrix could not serve these cells, and cell_feature_matrix.h5 cannot be range-read, so this read does not fall back to it.',
      { cause: { zarr: zarrCause, h5: h5Cause } },
    )
    this.name = 'RoiGeneStatsH5FallbackSkippedError'
  }
}

function unsupportedRoiGeneStatsError(zarrCause: unknown, h5Cause: unknown): Error {
  const message =
    'ROI gene stats need native CSC arrays in cell_feature_matrix.zarr.zip or a readable cell_feature_matrix.h5 fallback. ' +
    'The available matrix sources could not provide per-cell sparse counts, and transcripts.parquet is too large for the interactive ROI gene panel.'
  const error = new Error(message, {
    cause: { zarr: zarrCause, h5: h5Cause },
  })
  error.name = 'UnsupportedRoiGeneStatsMatrixError'
  return error
}

// A file the dataset manifest declares absent, which is not asked for.
function declaredAbsentError(
  baseUrl: string,
  role: 'cellFeatureMatrix' | 'cellFeatureMatrixH5',
): Error {
  return new Error(
    `The dataset manifest declares ${datasetFileLabelFor(baseUrl, role)} absent.`,
  )
}
