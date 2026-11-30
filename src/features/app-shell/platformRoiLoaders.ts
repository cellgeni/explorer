import type { GexResult } from '../../data/gex'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import { roiGeneStatsCells, summarizeRoiGeneExpression } from '../../data/roiGeneStats'
import type { DatasetCell, SpatialElementId } from '../../datasets/spatialDataset'
import type {
  RoiCellsLoader,
  RoiGeneStatsLoader,
  SpatialDatasetLoader,
} from './appDependencies'
import { isAnnDataPlatform, type AppPlatformAdapter } from './platformAdapter'

// The cells inside a selection, and the genes of given cells, as a platform
// reads them: Xenium through its own loaders, the AnnData platforms through
// the opened dataset's table. The main view reads its open dataset's this
// way, and a panel beside it its section's (plan 30).

interface AnnDataRoiDataset {
  cells(
    selection: Parameters<RoiCellsLoader>[1],
    options?: { readonly limit?: number },
  ): Promise<readonly DatasetCell[]>
}

interface AnnDataExpressionDataset {
  matrix(
    ids: readonly SpatialElementId[],
    options?: { readonly matrix?: string; readonly signal?: AbortSignal },
  ): Promise<GexResult<SpatialElementId>>
}

export async function loadPlatformRoiCells(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadRoiCells: RoiCellsLoader
  },
  ...args: Parameters<RoiCellsLoader>
): ReturnType<RoiCellsLoader> {
  const [baseUrl, selection, options = {}] = args

  if (!isAnnDataPlatform(adapter)) {
    return dependencies.loadRoiCells(baseUrl, selection, options)
  }

  const dataset = await dependencies.getSpatialDataset(baseUrl)

  if (!hasFunction<AnnDataRoiDataset>(dataset, 'cells')) {
    throw new Error('Loaded H5AD dataset does not expose ROI cell lookup.')
  }

  const table: AnnDataRoiDataset = dataset
  return table.cells(selection, {
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  })
}

// `matrix` is the AnnData matrix the gene colours are read from, by path, so
// a cell's and a selection's gene numbers come from it too.
export async function loadPlatformRoiGeneStats(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadRoiGeneStats: RoiGeneStatsLoader
    readonly matrix: string
  },
  ...args: Parameters<RoiGeneStatsLoader>
): ReturnType<RoiGeneStatsLoader> {
  const [baseUrl, cells, options = {}] = args

  if (!isAnnDataPlatform(adapter)) {
    return dependencies.loadRoiGeneStats(baseUrl, cells, options)
  }

  const dataset = await dependencies.getSpatialDataset(baseUrl)

  if (!hasFunction<AnnDataExpressionDataset>(dataset, 'matrix')) {
    throw new Error('Loaded H5AD dataset does not expose expression matrix reads.')
  }

  // The table's own matrix read, not SpatialDataset's (Visium HD's takes a
  // bin size).
  const table: AnnDataExpressionDataset = dataset
  const sampledCells = roiGeneStatsCells(cells, options)
  const sampledCellIds = sampledCells.map((cell) => cell.id as SpatialElementId)
  const matrix = await table.matrix(sampledCellIds, {
    ...(dependencies.matrix === DEFAULT_EXPRESSION_MATRIX
      ? {}
      : { matrix: dependencies.matrix }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })

  return summarizeRoiGeneExpression(matrix, {
    cellCount: cells.length,
    sampledCellIds,
    ...(options.geneLimit === undefined ? {} : { geneLimit: options.geneLimit }),
  })
}

function hasFunction<Shape>(value: unknown, name: keyof Shape): value is Shape {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<PropertyKey, unknown>)[name] === 'function'
  )
}
