import { datasetFetch } from './datasetFetch'
import { ZipFileStore } from '@zarrita/storage'
import * as zarr from 'zarrita'
import { cellIdToInt, intToCellId, transcriptCellId } from './cellid'
import { cachedZipFileStoreFromUrl } from '../zarr/cachedZipStore'
import { getWholeArray } from '../zarr/zarrWholeArray'
import { geneExpressionStageTiming } from './geneExpressionTiming'
import { closeSharedFile, releaseWithDatasets } from './datasetResources'
import { coalesceCellMajorRanges, emptyCellsFor } from './featureBarcodeMatrixH5'
import { createGeneFeatureIndex } from './geneFeatures'
import { fetchHead } from './hostResponses'
import { selectionToSql } from './gexSelection'
import {
  columnSlicesReadBytes,
  geneValuesFromColumnSlices,
  type GeneValuesRead,
  type GeneValuesReadEstimate,
  type GeneValuesRowIds,
} from './geneValues'
import { mapWithConcurrency } from '../utils/mapWithConcurrency'
import { waitForSharedLoad, type SharedLoad } from '../utils/sharedLoad'
import {
  dropSharedH5WorkerFile,
  h5TreeNodeAt,
  openH5WorkerFileFromUrl,
  type H5WorkerFile,
} from './h5WorkerFile'
import type { CellId } from './cellid'
import type { CellFeatureMatrixReadOptions, GexCell, GexResult } from './gexTypes'
import type {
  Selection,
  SqlFragment,
  SqlParameter,
  TranscriptScope,
} from './gexSelection'
import type { Array as ZarrArray, DataType, Group as ZarrGroup } from 'zarrita'
import { isAbortError, throwIfAborted } from '../utils/abort'

export type { CellFeatureMatrixReadOptions, GexCell, GexResult } from './gexTypes'
export type {
  CircleSelection,
  PolygonSelection,
  Selection,
  SqlFragment,
  SqlParameter,
  TranscriptScope,
} from './gexSelection'
export { selectionToSql } from './gexSelection'
export { createGeneFeatureIndex, isGeneFeature } from './geneFeatures'
export { gexFromCellMajorSparseArrays, type H5FileLike } from './featureBarcodeMatrixH5'

export interface AggregatedGene {
  readonly gene: string
  readonly count: number
}

export interface CellFeatureMatrixZarrCapability {
  readonly url: string
  readonly hasCellMajorCsc: boolean
  readonly cellCount: number
  readonly featureCount: number
}

interface ZarrMatrixCache {
  readonly cellFeatures: ZarrGroup<ZipFileStore>
  readonly geneNames: readonly string[]
  readonly featureTypes: readonly string[]
  readonly geneFeatureIndices: ReadonlySet<number>
  readonly filteredGeneNames: readonly string[]
  readonly cellIdArray: ZarrArray<DataType, ZipFileStore>
  readonly nCells: number
  readonly cellIdStride: number
  readonly cscIndptrArray?: ZarrArray<DataType, ZipFileStore>
  readonly cscIndicesArray?: ZarrArray<DataType, ZipFileStore>
  readonly cscDataArray?: ZarrArray<DataType, ZipFileStore>
}

interface ZarrMatrixCellIdCache extends ZarrMatrixCache {
  readonly cellIdRows: ReadonlyMap<CellId, number>
}

export interface CellFeatureMatrixRowTarget {
  readonly id: CellId
  readonly row: number
}

export interface ArrowTableLike {
  toArray(): readonly Record<string, unknown>[]
  // Arrow tables expose typed column vectors.
  getChild?(name: string): { toArray(): ArrayLike<number> | BigInt64Array } | null
}

export interface DuckDbPreparedStatementLike {
  query(...params: SqlParameter[]): Promise<ArrowTableLike>
}

export interface TranscriptDuckDbConnection {
  prepare(sql: string): Promise<DuckDbPreparedStatementLike>
}

const CELL_MAJOR_RANGE_FETCH_CONCURRENCY = 8
const CELL_MAJOR_INDPTR_COALESCE_GAP = 4_096
const CELL_MAJOR_INDPTR_MAX_SPAN = 100_000
const CELL_MAJOR_INDPTR_FETCH_CONCURRENCY = 8
const CELL_MAJOR_FULL_INDPTR_TARGET_THRESHOLD = 64
const CELL_MAJOR_FULL_INDPTR_MAX_LENGTH = 6_000_000
const CELL_MAJOR_ROI_WARMUP_ROW_COUNT = 128
const SELECTED_GENE_CELL_MAJOR_CELL_THRESHOLD = 2_000
const SELECTED_GENE_CELL_MAJOR_GENE_THRESHOLD = 32
// Each matrix file stays open in its worker while a dataset that reads it is
// held, read by range, so its barcodes are read once and a chunk read once is
// not fetched again. These caches are released with their datasets (O19).
const h5MatrixCache = new Map<string, SharedLoad<H5WorkerFile>>()
const zarrMatrixCache = new Map<string, Promise<ZarrMatrixCache>>()
const zarrMatrixCellIdCache = new Map<string, Promise<ZarrMatrixCellIdCache>>()
const zarrMatrixCellIdDataCache = new Map<string, Promise<Uint32Array>>()
const featureMajorMatrixCache = new Map<string, Promise<FeatureMajorMatrix>>()
const h5MatrixFeaturesCache = new Map<string, Promise<H5MatrixFeatures>>()
// Matrix files whose arrays their worker keeps, or is reading to keep (see
// h5MatrixGeneColumns): a read asked for meanwhile waits for that one.
const keptH5Matrices = new WeakSet<H5WorkerFile>()
releaseWithDatasets(h5MatrixCache, closeSharedFile)
releaseWithDatasets(zarrMatrixCache)
releaseWithDatasets(zarrMatrixCellIdCache)
releaseWithDatasets(zarrMatrixCellIdDataCache)
releaseWithDatasets(featureMajorMatrixCache)
releaseWithDatasets(h5MatrixFeaturesCache)
interface CellMajorIndptrCacheEntry {
  readonly promise: Promise<Uint32Array>
  state: 'pending' | 'ready'
}

const zarrCellMajorIndptrCache = new WeakMap<
  ZarrArray<DataType, ZipFileStore>,
  CellMajorIndptrCacheEntry
>()
export async function warmCellFeatureMatrixZarr(
  url: string,
): Promise<CellFeatureMatrixZarrCapability> {
  return zarrMatrixCapability(url, await loadZarrMatrixMetadata(url))
}

export async function warmCellFeatureMatrixZarrRoiStats(url: string): Promise<void> {
  const matrix = await loadZarrMatrixMetadata(url)

  if (!hasCellMajorCsc(matrix)) {
    return
  }

  await loadFullCellMajorIndptr(matrix.cscIndptrArray)
  await gexFromCellFeatureMatrixZarrTargets(
    matrix,
    warmupCellFeatureMatrixRowTargets(matrix.nCells, CELL_MAJOR_ROI_WARMUP_ROW_COUNT),
    [],
  )
}

export async function warmCellFeatureMatrixZarrCellIdIndex(url: string): Promise<void> {
  await loadZarrMatrixWithCellIds(url)
}

export function clearCellFeatureMatrixZarrCache(retainUrl?: string): void {
  for (const url of zarrMatrixCache.keys()) {
    if (url !== retainUrl) {
      zarrMatrixCache.delete(url)
    }
  }

  for (const url of zarrMatrixCellIdCache.keys()) {
    if (url !== retainUrl) {
      zarrMatrixCellIdCache.delete(url)
    }
  }

  for (const url of featureMajorMatrixCache.keys()) {
    if (url !== retainUrl) {
      featureMajorMatrixCache.delete(url)
    }
  }
}

export function aggregateGex<ElementId extends string = CellId>(
  cells: ReadonlyMap<ElementId, GexCell>,
): readonly AggregatedGene[] {
  const totals = new Map<string, number>()

  for (const cell of cells.values()) {
    for (let index = 0; index < cell.geneNames.length; index += 1) {
      const gene = cell.geneNames[index]
      const count = cell.counts[index]

      if (gene === undefined || count === undefined) {
        continue
      }

      totals.set(gene, (totals.get(gene) ?? 0) + count)
    }
  }

  return [...totals.entries()]
    .map(([gene, count]) => ({ gene, count }))
    .sort((a, b) => b.count - a.count)
}

export class FullFileMatrixBudgetExceededError extends Error {
  override readonly name = 'FullFileMatrixBudgetExceededError'

  constructor(
    readonly url: string,
    readonly byteLength: number,
    readonly maxBytes: number,
  ) {
    super(
      `Feature-barcode H5 matrix is ${formatByteCount(
        byteLength,
      )}, exceeding the interactive full-file budget of ${formatByteCount(maxBytes)}.`,
    )
  }
}

export async function gexFromTranscriptsParquet(
  conn: TranscriptDuckDbConnection,
  url: string,
  selection: Selection,
  scope: TranscriptScope = 'spatial',
  cellIds: readonly CellId[] = [],
  minQv = 20,
): Promise<GexResult> {
  if (scope === 'cells-only' && cellIds.length === 0) {
    return {
      geneNames: [],
      cells: emptyCellsFor(cellIds),
    }
  }

  const where =
    scope === 'cells-only'
      ? cellIdWhereClause(cellIds)
      : selectionToSql(selection, 'x_location', 'y_location', 'FLOAT')

  const stmt = await conn.prepare(`
SELECT cell_id,
       feature_name AS gene,
       COUNT(*) AS count
FROM read_parquet( ? )
WHERE ${where.sql}
  AND qv >= ?
  AND is_gene = true
GROUP BY cell_id, feature_name
ORDER BY cell_id, count DESC
`)
  const result = await stmt.query(url, ...where.params, minQv)
  const rows = result.toArray().map(parseTranscriptRow)
  const cells = new Map<CellId, { geneNames: string[]; counts: number[] }>()

  for (const row of rows) {
    if (row.cellId === null) {
      continue
    }

    const existing = cells.get(row.cellId) ?? { geneNames: [], counts: [] }
    existing.geneNames.push(row.gene)
    existing.counts.push(row.count)
    cells.set(row.cellId, existing)
  }

  return {
    geneNames: [...new Set(rows.map((row) => row.gene))].sort(),
    cells,
  }
}

function cellIdWhereClause(cellIds: readonly CellId[]): SqlFragment {
  return {
    sql: `cell_id IN (${cellIds.map(() => '?').join(', ')})`,
    params: cellIds.map((cellId) => String(cellId)),
  }
}

export async function gexFromCellFeatureMatrixZarr(
  url: string,
  cellIds: readonly CellId[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<GexResult> {
  const indexStartedAt = Date.now()
  const matrix = await loadZarrMatrixWithCellIds(url)
  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-cell-id-index',
      'Matrix cell-id index',
      indexStartedAt,
      `${matrix.cellIdRows.size.toLocaleString()} rows`,
    ),
  )

  const targets = cellIds
    .map((cellId) => ({ id: cellId, row: matrix.cellIdRows.get(cellId) ?? -1 }))
    .filter((target) => target.row >= 0)
    .sort((a, b) => a.row - b.row)

  return gexFromCellFeatureMatrixZarrTargets(matrix, targets, cellIds, options)
}

export async function gexFromCellFeatureMatrixZarrRows(
  url: string,
  targets: readonly CellFeatureMatrixRowTarget[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<GexResult> {
  const matrix = await loadZarrMatrixMetadata(url)
  const rowTargets = targets
    .filter((target) => target.row >= 0 && target.row < matrix.nCells)
    .sort((a, b) => a.row - b.row)

  return gexFromCellFeatureMatrixZarrTargets(
    matrix,
    rowTargets,
    targets.map((target) => target.id),
    options,
  )
}

async function gexFromCellFeatureMatrixZarrTargets(
  matrix: ZarrMatrixCache,
  targets: readonly CellFeatureMatrixRowTarget[],
  cellIds: readonly CellId[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<GexResult> {
  if (targets.length === 0) {
    return {
      geneNames: matrix.filteredGeneNames,
      cells: emptyCellsFor(cellIds),
    }
  }

  if (!hasCellMajorCsc(matrix)) {
    throw new Error(
      'cell_feature_matrix.zarr.zip does not expose cell-major csc/indptr, csc/indices, and csc/data arrays.',
    )
  }

  const indicesArray =
    matrix.cscIndicesArray ??
    (await zarr.open(matrix.cellFeatures.resolve('csc/indices'), {
      kind: 'array',
    }))
  const dataArray =
    matrix.cscDataArray ??
    (await zarr.open(matrix.cellFeatures.resolve('csc/data'), {
      kind: 'array',
    }))
  const cells = new Map<CellId, { geneNames: string[]; counts: number[] }>()
  const indptrStartedAt = Date.now()
  const ranges = await zarrCellMajorSparseRanges(matrix.cscIndptrArray, targets, cells)
  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-cell-major-indptr',
      'Matrix row pointer ranges',
      indptrStartedAt,
      `${targets.length.toLocaleString()} targets, ${ranges.length.toLocaleString()} non-empty rows`,
    ),
  )
  const rangeGroups = coalesceCellMajorRanges(ranges)

  const sparseStartedAt = Date.now()
  await mapWithConcurrency(
    rangeGroups,
    CELL_MAJOR_RANGE_FETCH_CONCURRENCY,
    async (rangeGroup) => {
      const [indicesChunk, dataChunk] = await Promise.all([
        zarr.get(indicesArray, [zarr.slice(rangeGroup.start, rangeGroup.end)]),
        zarr.get(dataArray, [zarr.slice(rangeGroup.start, rangeGroup.end)]),
      ])
      const indices = expectUint16Array(indicesChunk.data, 'cell_features/csc/indices')
      const data = expectUint32Array(dataChunk.data, 'cell_features/csc/data')

      for (const target of rangeGroup.targets) {
        const start = target.start - rangeGroup.start
        const end = target.end - rangeGroup.start
        const sparseGenes: string[] = []
        const sparseCounts: number[] = []

        for (let cursor = start; cursor < end; cursor += 1) {
          const featureIndex = indices[cursor]
          const count = data[cursor]

          if (
            featureIndex === undefined ||
            count === undefined ||
            !matrix.geneFeatureIndices.has(featureIndex)
          ) {
            continue
          }

          sparseGenes.push(matrix.geneNames[featureIndex] ?? `feature_${featureIndex}`)
          sparseCounts.push(Number(count))
        }

        cells.set(target.id, { geneNames: sparseGenes, counts: sparseCounts })
      }
    },
  )
  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-cell-major-ranges',
      'Matrix sparse value ranges',
      sparseStartedAt,
      `${rangeGroups.length.toLocaleString()} range groups`,
    ),
  )

  for (const cellId of cellIds) {
    if (!cells.has(cellId)) {
      cells.set(cellId, { geneNames: [], counts: [] })
    }
  }

  return {
    geneNames: matrix.filteredGeneNames,
    cells,
  }
}

export async function gexFromCellFeatureMatrixH5(
  url: string,
  cellIds: readonly CellId[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<GexResult> {
  return gexFromFeatureBarcodeMatrixH5(url, cellIds, options)
}

export async function gexFromFeatureBarcodeMatrixH5<ElementId extends string>(
  url: string,
  elementIds: readonly ElementId[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<GexResult<ElementId>> {
  if (elementIds.length === 0) {
    return {
      geneNames: [],
      cells: emptyCellsFor(elementIds),
    }
  }

  const startedAt = Date.now()
  const file = await loadH5Matrix(url, options)
  throwIfAborted(options.signal)
  let result: GexResult<ElementId>

  try {
    result = await file.matrixCells(elementIds, options.signal)
  } catch (error) {
    if (!isAbortError(error)) {
      dropSharedH5WorkerFile(h5MatrixCache, url, file)
    }

    throw error
  }

  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-cell-major-ranges',
      'Feature-barcode H5 range read',
      startedAt,
      `${elementIds.length.toLocaleString()} elements`,
    ),
  )
  return result
}

export async function gexFromCellFeatureMatrixZarrSelectedGenes(
  url: string,
  cellIds: readonly CellId[],
  genes: readonly string[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<GexResult> {
  const selectedGenes = normalizeSelectedGeneList(genes)

  if (cellIds.length === 0 || selectedGenes.length === 0) {
    return {
      geneNames: selectedGenes,
      cells: emptyCellsFor(cellIds),
    }
  }

  const indexStartedAt = Date.now()
  const matrix = await loadZarrMatrixWithCellIds(url)
  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-cell-id-index',
      'Matrix cell-id index',
      indexStartedAt,
      `${matrix.cellIdRows.size.toLocaleString()} rows`,
    ),
  )

  if (
    hasCellMajorCsc(matrix) &&
    shouldUseCellMajorSelectedGeneRead(cellIds, selectedGenes)
  ) {
    const targets = cellIds
      .map((cellId) => ({ id: cellId, row: matrix.cellIdRows.get(cellId) ?? -1 }))
      .filter((target) => target.row >= 0)
      .sort((a, b) => a.row - b.row)

    return gexFromCellFeatureMatrixZarrTargets(matrix, targets, cellIds, options)
  }

  try {
    const featureMajorStartedAt = Date.now()
    const result = await gexFromFeatureMajorCellFeatureMatrix(
      matrix,
      cellIds,
      selectedGenes,
    )
    options.onStageTiming?.(
      geneExpressionStageTiming(
        'matrix-feature-major-selected-genes',
        'Matrix selected-gene columns',
        featureMajorStartedAt,
        `${selectedGenes.length.toLocaleString()} genes, ${cellIds.length.toLocaleString()} cells`,
      ),
    )
    return result
  } catch (error) {
    if (hasCellMajorCsc(matrix) && isZarrNotFoundError(error)) {
      const targets = cellIds
        .map((cellId) => ({ id: cellId, row: matrix.cellIdRows.get(cellId) ?? -1 }))
        .filter((target) => target.row >= 0)
        .sort((a, b) => a.row - b.row)

      return gexFromCellFeatureMatrixZarrTargets(matrix, targets, cellIds, options)
    }

    throw error
  }
}

export interface SelectedGeneFeatureRows {
  readonly gene: string
  // Matrix rows of the cells expressing the gene, with their counts.
  readonly rows: Uint32Array
  readonly counts: Uint32Array
}

export interface SelectedGeneMatrixRows {
  readonly nCells: number
  readonly features: readonly SelectedGeneFeatureRows[]
  cellIdForRow(row: number): CellId
}

// Lists the cells expressing the selected genes straight from the
// feature-major arrays, without mapping every cell id to its row. Returns null
// when the matrix has no feature-major arrays or the gene list is large enough
// that cell-major reads are used instead.
export async function selectedGeneRowsFromCellFeatureMatrixZarr(
  url: string,
  genes: readonly string[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<SelectedGeneMatrixRows | null> {
  const selectedGenes = normalizeSelectedGeneList(genes)

  if (
    selectedGenes.length === 0 ||
    selectedGenes.length > SELECTED_GENE_CELL_MAJOR_GENE_THRESHOLD
  ) {
    return null
  }

  const startedAt = Date.now()
  const matrix = await loadZarrMatrixMetadata(url)
  const selectedFeatures = selectedFeatureRows(
    matrix.geneNames,
    matrix.geneFeatureIndices,
    selectedGenes,
  )
  // The cell IDs are read alongside the features. They are kept per matrix
  // for its other readers, so a read made for a matrix without
  // feature-major arrays is not wasted.
  const cellIdDataRead = loadZarrMatrixCellIdData(url)
  cellIdDataRead.catch(() => undefined)
  let features: readonly SelectedGeneFeatureRows[]

  try {
    features = await readFeatureMajorRows(matrix, selectedFeatures)
  } catch (error) {
    if (isZarrNotFoundError(error)) {
      return null
    }

    throw error
  }

  const cellIdData = await cellIdDataRead
  const stride = matrix.cellIdStride
  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-feature-major-selected-genes',
      'Matrix selected-gene rows',
      startedAt,
      `${selectedGenes.length.toLocaleString()} genes, ${features
        .reduce((total, feature) => total + feature.rows.length, 0)
        .toLocaleString()} entries`,
    ),
  )

  return {
    nCells: matrix.nCells,
    features,
    cellIdForRow: (row) =>
      intToCellId(cellIdData[row * stride] ?? 0, cellIdData[row * stride + 1] ?? 0),
  }
}

// The feature-major arrays with their pointers read, for the Plots panel
// (plan 22-A): each gene is one slice of `indices` and `data`.
interface FeatureMajorMatrix {
  readonly metadata: ZarrMatrixCache
  readonly indptr: Uint32Array
  readonly indices: ZarrArray<DataType, ZipFileStore>
  readonly data: ZarrArray<DataType, ZipFileStore>
  // Gene features by lower-case name, as the gene list matches them.
  readonly featureByGene: ReadonlyMap<string, number>
}

// A row's cell index and its count, both uint32.
const FEATURE_MAJOR_VALUE_BYTES = 8
const FEATURE_MAJOR_READ_CONCURRENCY = 4

function loadFeatureMajorMatrix(url: string): Promise<FeatureMajorMatrix> {
  const cached = featureMajorMatrixCache.get(url)

  if (cached !== undefined) {
    return cached
  }

  const promise = loadFeatureMajorMatrixUncached(url).catch((error: unknown) => {
    if (featureMajorMatrixCache.get(url) === promise) {
      featureMajorMatrixCache.delete(url)
    }

    throw error
  })

  featureMajorMatrixCache.set(url, promise)
  return promise
}

async function loadFeatureMajorMatrixUncached(url: string): Promise<FeatureMajorMatrix> {
  const metadata = await loadZarrMatrixMetadata(url)
  const [indptrArray, indices, data] = await Promise.all(
    ['indptr', 'indices', 'data'].map((name) =>
      zarr.open(metadata.cellFeatures.resolve(name), { kind: 'array' }),
    ),
  )

  if (indptrArray === undefined || indices === undefined || data === undefined) {
    throw new Error('cell_features has no feature-major arrays.')
  }

  const featureByGene = new Map<string, number>()
  metadata.geneNames.forEach((gene, index) => {
    const key = gene.toLowerCase()
    if (metadata.geneFeatureIndices.has(index) && !featureByGene.has(key)) {
      featureByGene.set(key, index)
    }
  })

  return {
    metadata,
    indptr: expectUint32Array(
      (await zarr.get(indptrArray, [null])).data,
      'cell_features/indptr',
    ),
    indices,
    data,
    featureByGene,
  }
}

// Each matrix row's cell ID, as the matrix stores it; the plot worker makes
// them text.
export async function cellFeatureMatrixRowIds(url: string): Promise<GeneValuesRowIds> {
  const [metadata, pairs] = await Promise.all([
    loadZarrMatrixMetadata(url),
    loadZarrMatrixCellIdData(url),
  ])

  return {
    kind: 'xenium',
    pairs,
    stride: metadata.cellIdStride,
    count: metadata.nCells,
  }
}

export async function estimateCellFeatureMatrixGeneValues(
  url: string,
  genes: readonly string[],
): Promise<GeneValuesReadEstimate> {
  const matrix = await loadFeatureMajorMatrix(url)
  const features = genes.flatMap((gene) => {
    const feature = matrix.featureByGene.get(gene.toLowerCase())
    return feature === undefined ? [] : [feature]
  })

  return {
    kind: 'read',
    bytes: columnSlicesReadBytes(
      { indptr: matrix.indptr, cols: matrix.metadata.geneNames.length },
      features,
      FEATURE_MAJOR_VALUE_BYTES,
    ),
    detail: 'The matrix is stored by gene as well as by cell, so each gene is one slice.',
  }
}

// Each gene's count in every cell, by matrix row, from the feature-major
// arrays.
export async function geneValuesFromCellFeatureMatrixZarr(
  url: string,
  genes: readonly string[],
  options: { readonly signal?: AbortSignal } = {},
): Promise<readonly GeneValuesRead[]> {
  const matrix = await loadFeatureMajorMatrix(url)
  throwIfAborted(options.signal)
  const features = genes.map((gene) => matrix.featureByGene.get(gene.toLowerCase()))
  const found = features.filter((feature) => feature !== undefined)
  const columns = await geneValuesFromColumnSlices(
    {
      indptr: matrix.indptr,
      rows: matrix.metadata.nCells,
      cols: matrix.metadata.geneNames.length,
      readValues: async (start, end) => {
        const [indices, data] = await Promise.all([
          zarr.get(matrix.indices, [zarr.slice(start, end)]),
          zarr.get(matrix.data, [zarr.slice(start, end)]),
        ])
        return {
          indices: expectUint32Array(indices.data, 'cell_features/indices'),
          data: expectUint32Array(data.data, 'cell_features/data'),
        }
      },
    },
    found,
    { signal: options.signal, concurrency: FEATURE_MAJOR_READ_CONCURRENCY },
  )
  // One column per ask, in order: two spellings of one gene get arrays of
  // their own, which the Plots session transfers one by one.
  let next = 0

  return genes.map((gene, index) => {
    const column = features[index] === undefined ? undefined : columns[next++]
    return column === undefined
      ? { gene, error: `${gene} is not a gene in the expression matrix.` }
      : { gene, ...column }
  })
}

// A Xenium run whose manifest declares cell_feature_matrix.zarr.zip absent
// reads expression from cell_feature_matrix.h5 alone. Its matrix is stored
// by cell, so a gene is a scan of every value: the H5 worker keeps the
// arrays once read, as it keeps an H5AD's CSR /X (O17), and scans there.
const H5_MATRIX_CSR_PATHS = {
  data: '/matrix/data',
  indices: '/matrix/indices',
  indptr: '/matrix/indptr',
} as const

interface H5MatrixFeatures {
  readonly featureCount: number
  // The gene features' names, sorted, as the gene list shows them.
  readonly geneNames: readonly string[]
  // Gene features by lower-case name, the first of a name, as the gene list
  // matches them.
  readonly featureByGene: ReadonlyMap<
    string,
    { readonly gene: string; readonly index: number }
  >
  // Each matrix row's cell ID.
  readonly barcodes: readonly string[]
}

export async function cellFeatureMatrixH5GeneNames(
  url: string,
): Promise<readonly string[]> {
  return (await loadH5MatrixFeatures(url)).geneNames
}

// The cells expressing the selected genes, by matrix row, for the gene
// overlay. A gene not in the matrix is left out.
export async function selectedGeneRowsFromCellFeatureMatrixH5(
  url: string,
  genes: readonly string[],
  options: CellFeatureMatrixReadOptions = {},
): Promise<SelectedGeneMatrixRows | null> {
  const selectedGenes = normalizeSelectedGeneList(genes)

  if (selectedGenes.length === 0) {
    return null
  }

  const startedAt = Date.now()
  const matrix = await loadH5MatrixFeatures(url)
  throwIfAborted(options.signal)
  const selectedFeatures = [
    ...new Map(
      selectedGenes.flatMap((gene) => {
        const feature = matrix.featureByGene.get(gene.toLowerCase())
        return feature === undefined ? [] : [[feature.index, feature] as const]
      }),
    ).values(),
  ]
  const columns = await h5MatrixGeneColumns(
    url,
    selectedFeatures.map((feature) => feature.index),
    matrix.featureCount,
    options.signal,
  )
  const features = selectedFeatures.map((feature, index) => {
    const column = columns[index]
    return {
      gene: feature.gene,
      rows: column?.rows ?? new Uint32Array(0),
      counts: Uint32Array.from(column?.values ?? []),
    }
  })
  options.onStageTiming?.(
    geneExpressionStageTiming(
      'matrix-feature-major-selected-genes',
      'Feature-barcode H5 selected-gene scan',
      startedAt,
      `${selectedGenes.length.toLocaleString()} genes, ${features
        .reduce((total, feature) => total + feature.rows.length, 0)
        .toLocaleString()} entries`,
    ),
  )

  return {
    nCells: matrix.barcodes.length,
    features,
    cellIdForRow: (row) => (matrix.barcodes[row] ?? '') as CellId,
  }
}

export async function cellFeatureMatrixH5RowIds(url: string): Promise<GeneValuesRowIds> {
  return (await loadH5MatrixFeatures(url)).barcodes
}

// Every value and index until the worker keeps the matrix, then nothing.
export async function estimateCellFeatureMatrixH5GeneValues(
  url: string,
): Promise<GeneValuesReadEstimate> {
  const file = await loadH5Matrix(url, {})

  if (keptH5Matrices.has(file)) {
    return { kind: 'read', bytes: 0 }
  }

  const tree = await file.readTree([
    H5_MATRIX_CSR_PATHS.data,
    H5_MATRIX_CSR_PATHS.indices,
  ])
  const [data, indices] = [H5_MATRIX_CSR_PATHS.data, H5_MATRIX_CSR_PATHS.indices].map(
    (path) => {
      const node = h5TreeNodeAt(tree, path)

      if (node?.kind !== 'dataset' || node.shape === null || node.itemSize === null) {
        throw new Error(`Expected ${path} to be an HDF5 dataset.`)
      }

      return { values: node.shape[0] ?? 0, itemSize: node.itemSize }
    },
  ) as [{ values: number; itemSize: number }, { values: number; itemSize: number }]

  return {
    kind: 'read',
    bytes: data.values * data.itemSize + indices.values * indices.itemSize,
    detail:
      'The matrix is stored by cell (CSR), so the first gene reads all of it; later genes read nothing.',
  }
}

// Each gene's count in every cell, by matrix row, for the Plots panel.
export async function geneValuesFromCellFeatureMatrixH5(
  url: string,
  genes: readonly string[],
  options: { readonly signal?: AbortSignal } = {},
): Promise<readonly GeneValuesRead[]> {
  const matrix = await loadH5MatrixFeatures(url)
  throwIfAborted(options.signal)
  const features = genes.map(
    (gene) => matrix.featureByGene.get(gene.toLowerCase())?.index,
  )
  const columns = await h5MatrixGeneColumns(
    url,
    features.filter((feature) => feature !== undefined),
    matrix.featureCount,
    options.signal,
  )
  let next = 0

  return genes.map((gene, index) => {
    const column = features[index] === undefined ? undefined : columns[next++]
    return column === undefined
      ? { gene, error: `${gene} is not a gene in the expression matrix.` }
      : { gene, ...column }
  })
}

// Each feature's stored values by row, scanned in the worker that keeps the
// matrix.
async function h5MatrixGeneColumns(
  url: string,
  features: readonly number[],
  featureCount: number,
  signal: AbortSignal | undefined,
): Promise<readonly { readonly rows: Uint32Array; readonly values: Float32Array }[]> {
  if (features.length === 0) {
    return []
  }

  const file = await loadH5Matrix(url, signal === undefined ? {} : { signal })

  try {
    // Marked again once kept, in case another read's cancel cleared it.
    keptH5Matrices.add(file)
    await file.keepCsr(H5_MATRIX_CSR_PATHS, signal)
    keptH5Matrices.add(file)
    return await file.csrGeneValues(
      H5_MATRIX_CSR_PATHS.data,
      features,
      featureCount,
      signal,
    )
  } catch (error) {
    keptH5Matrices.delete(file)

    if (!isAbortError(error)) {
      dropSharedH5WorkerFile(h5MatrixCache, url, file)
    }

    throw error
  }
}

function loadH5MatrixFeatures(url: string): Promise<H5MatrixFeatures> {
  const cached = h5MatrixFeaturesCache.get(url)

  if (cached !== undefined) {
    return cached
  }

  const promise = loadH5MatrixFeaturesUncached(url).catch((error: unknown) => {
    if (h5MatrixFeaturesCache.get(url) === promise) {
      h5MatrixFeaturesCache.delete(url)
    }

    throw error
  })

  h5MatrixFeaturesCache.set(url, promise)
  return promise
}

async function loadH5MatrixFeaturesUncached(url: string): Promise<H5MatrixFeatures> {
  const file = await loadH5Matrix(url, {})
  const [names, featureTypes, barcodes] = (await Promise.all(
    ['/matrix/features/name', '/matrix/features/feature_type', '/matrix/barcodes'].map(
      async (path) => expectStringArray(await file.read(path), path),
    ),
  )) as [readonly string[], readonly string[], readonly string[]]
  const geneFeatureIndices = createGeneFeatureIndex(names, featureTypes)
  const featureByGene = new Map<string, { gene: string; index: number }>()

  names.forEach((gene, index) => {
    const key = gene.toLowerCase()

    if (geneFeatureIndices.has(index) && !featureByGene.has(key)) {
      featureByGene.set(key, { gene, index })
    }
  })

  return {
    featureCount: names.length,
    geneNames: [
      ...new Set(names.filter((_, index) => geneFeatureIndices.has(index))),
    ].sort((a, b) => a.localeCompare(b)),
    featureByGene,
    barcodes,
  }
}

function shouldUseCellMajorSelectedGeneRead(
  cellIds: readonly CellId[],
  selectedGenes: readonly string[],
): boolean {
  return (
    cellIds.length <= SELECTED_GENE_CELL_MAJOR_CELL_THRESHOLD ||
    selectedGenes.length > SELECTED_GENE_CELL_MAJOR_GENE_THRESHOLD
  )
}

export function gexFromFeatureMajorSparseArrays(options: {
  readonly cellIds: readonly CellId[]
  readonly selectedGenes: readonly string[]
  readonly geneNames: readonly string[]
  readonly featureTypes: readonly string[]
  readonly cellIdData: Uint32Array
  readonly cellIdStride: number
  readonly indptr: Uint32Array
  readonly indices: Uint32Array
  readonly data: Uint32Array
}): GexResult {
  const geneFeatureIndices = createGeneFeatureIndex(
    options.geneNames,
    options.featureTypes,
  )
  const selectedFeatures = selectedFeatureRows(
    options.geneNames,
    geneFeatureIndices,
    options.selectedGenes,
  )
  const cells = emptyMutableCellsFor(options.cellIds)

  if (selectedFeatures.length === 0) {
    return {
      geneNames: [],
      cells,
    }
  }

  const targetRows = targetRowsByCellId(
    options.cellIds,
    options.cellIdData,
    options.cellIdStride,
  )

  for (const feature of selectedFeatures) {
    const start = Number(options.indptr[feature.index] ?? 0)
    const end = Number(options.indptr[feature.index + 1] ?? start)

    for (let cursor = start; cursor < end; cursor += 1) {
      const cellRow = options.indices[cursor]
      const count = options.data[cursor]

      if (cellRow === undefined || count === undefined) {
        continue
      }

      const cellId = targetRows.get(cellRow)

      if (cellId === undefined) {
        continue
      }

      const cell = cells.get(cellId)

      if (cell === undefined) {
        continue
      }

      cell.geneNames.push(feature.gene)
      cell.counts.push(Number(count))
    }
  }

  return {
    geneNames: selectedFeatures.map((feature) => feature.gene),
    cells,
  }
}

interface TranscriptRow {
  readonly cellId: CellId | null
  readonly gene: string
  readonly count: number
}

function parseTranscriptRow(row: Record<string, unknown>): TranscriptRow {
  const cellId = row.cell_id
  const gene = row.gene
  const count = row.count

  if (cellId !== null && typeof cellId !== 'string') {
    throw new Error(`Expected transcript row cell_id to be a string or null.`)
  }

  if (typeof gene !== 'string') {
    throw new Error(`Expected transcript row gene to be a string.`)
  }

  if (typeof count !== 'number' && typeof count !== 'bigint') {
    throw new Error(`Expected transcript row count to be numeric.`)
  }

  return {
    cellId: transcriptCellId(cellId),
    gene,
    count: Number(count),
  }
}

function emptyMutableCellsFor<ElementId extends string>(
  cellIds: readonly ElementId[],
): Map<ElementId, { geneNames: string[]; counts: number[] }> {
  return new Map(cellIds.map((cellId) => [cellId, { geneNames: [], counts: [] }]))
}

function loadZarrMatrixMetadata(url: string): Promise<ZarrMatrixCache> {
  const cached = zarrMatrixCache.get(url)

  if (cached !== undefined) {
    return cached
  }

  const promise = loadZarrMatrixUncached(url).catch((error: unknown) => {
    if (zarrMatrixCache.get(url) === promise) {
      zarrMatrixCache.delete(url)
    }

    throw error
  })

  zarrMatrixCache.set(url, promise)
  return promise
}

async function loadZarrMatrixUncached(url: string): Promise<ZarrMatrixCache> {
  const store = cachedZipFileStoreFromUrl(url)
  const root = await zarr.open(store, { kind: 'group' })
  const cellFeatures = await zarr.open(root.resolve('cell_features'), { kind: 'group' })
  const attrs = cellFeatures.attrs
  const geneNames = readStringArrayAttribute(attrs, 'feature_keys')
  const featureTypes = readStringArrayAttribute(attrs, 'feature_types')
  const geneFeatureIndices = createGeneFeatureIndex(geneNames, featureTypes)
  const filteredGeneNames = geneNames.filter((_, index) => geneFeatureIndices.has(index))
  // Opened together: from the zip each is a round trip or two, and a missing
  // one is found in the zip's directory without a request (O11).
  const [cellIdArray, cscIndptrArray, cscIndices, cscData] = await Promise.all([
    zarr.open(cellFeatures.resolve('cell_id'), { kind: 'array' }),
    openZarrArrayOrNull(cellFeatures, 'csc/indptr'),
    openZarrArrayOrNull(cellFeatures, 'csc/indices'),
    openZarrArrayOrNull(cellFeatures, 'csc/data'),
  ])
  const nCells = expectShapeDimension(cellIdArray.shape, 0, 'cell_features/cell_id')
  const cellIdStride = cellIdArray.shape[1] ?? 2
  const [cscIndicesArray, cscDataArray] =
    cscIndptrArray === null ? [null, null] : [cscIndices, cscData]

  return {
    cellFeatures,
    geneNames,
    featureTypes,
    geneFeatureIndices,
    filteredGeneNames,
    cellIdArray,
    nCells,
    cellIdStride,
    ...(cscIndptrArray === null ? {} : { cscIndptrArray }),
    ...(cscIndicesArray === null ? {} : { cscIndicesArray }),
    ...(cscDataArray === null ? {} : { cscDataArray }),
  }
}

function zarrMatrixCapability(
  url: string,
  matrix: ZarrMatrixCache,
): CellFeatureMatrixZarrCapability {
  return {
    url,
    hasCellMajorCsc: hasCellMajorCsc(matrix),
    cellCount: matrix.nCells,
    featureCount: matrix.geneNames.length,
  }
}

function hasCellMajorCsc(matrix: ZarrMatrixCache): matrix is ZarrMatrixCache & {
  readonly cscIndptrArray: ZarrArray<DataType, ZipFileStore>
  readonly cscIndicesArray: ZarrArray<DataType, ZipFileStore>
  readonly cscDataArray: ZarrArray<DataType, ZipFileStore>
} {
  return (
    matrix.cscIndptrArray !== undefined &&
    matrix.cscIndicesArray !== undefined &&
    matrix.cscDataArray !== undefined
  )
}

function loadZarrMatrixWithCellIds(url: string): Promise<ZarrMatrixCellIdCache> {
  const cached = zarrMatrixCellIdCache.get(url)

  if (cached !== undefined) {
    return cached
  }

  const promise = loadZarrMatrixWithCellIdsUncached(url).catch((error: unknown) => {
    if (zarrMatrixCellIdCache.get(url) === promise) {
      zarrMatrixCellIdCache.delete(url)
    }

    throw error
  })

  zarrMatrixCellIdCache.set(url, promise)
  return promise
}

async function loadZarrMatrixWithCellIdsUncached(
  url: string,
): Promise<ZarrMatrixCellIdCache> {
  const matrix = await loadZarrMatrixMetadata(url)
  const cellIdData = await loadZarrMatrixCellIdData(url)
  const cellIdRows = cellIdRowsFromCellIdData(
    cellIdData,
    matrix.nCells,
    matrix.cellIdStride,
  )

  return {
    ...matrix,
    cellIdRows,
  }
}

function loadZarrMatrixCellIdData(url: string): Promise<Uint32Array> {
  const cached = zarrMatrixCellIdDataCache.get(url)

  if (cached !== undefined) {
    return cached
  }

  const promise = loadZarrMatrixMetadata(url)
    .then(async (matrix) =>
      expectUint32Array(
        (await getWholeArray(matrix.cellIdArray)).data,
        'cell_features/cell_id',
      ),
    )
    .catch((error: unknown) => {
      if (zarrMatrixCellIdDataCache.get(url) === promise) {
        zarrMatrixCellIdDataCache.delete(url)
      }

      throw error
    })

  zarrMatrixCellIdDataCache.set(url, promise)
  return promise
}

async function gexFromFeatureMajorCellFeatureMatrix(
  matrix: ZarrMatrixCellIdCache,
  cellIds: readonly CellId[],
  selectedGenes: readonly string[],
): Promise<GexResult> {
  const selectedFeatures = selectedFeatureRows(
    matrix.geneNames,
    matrix.geneFeatureIndices,
    selectedGenes,
  )

  if (selectedFeatures.length === 0) {
    return {
      geneNames: [],
      cells: emptyCellsFor(cellIds),
    }
  }

  const targetRows = targetRowsFromCellIdRows(cellIds, matrix.cellIdRows)
  const cells = emptyMutableCellsFor(cellIds)

  if (targetRows.size === 0) {
    return {
      geneNames: selectedFeatures.map((feature) => feature.gene),
      cells,
    }
  }

  for (const feature of await readFeatureMajorRows(matrix, selectedFeatures)) {
    appendFeatureMajorCounts(
      cells,
      targetRows,
      feature.gene,
      feature.rows,
      feature.counts,
    )
  }

  return {
    geneNames: selectedFeatures.map((feature) => feature.gene),
    cells,
  }
}

// Reads each feature's expressing cell rows and counts from the
// feature-major arrays. From the zipped store each read is two round trips,
// the entry's local header and then its bytes, so the reads that do not wait
// on each other go together (O11 in the optimization pass): the three
// arrays' metadata, then every feature's pointers in one read, then each
// feature's indices and data. Features are still read one at a time, since
// neighbouring genes often share a chunk, which the byte-range cache then
// holds for the next.
async function readFeatureMajorRows(
  matrix: ZarrMatrixCache,
  features: readonly { readonly gene: string; readonly index: number }[],
): Promise<readonly SelectedGeneFeatureRows[]> {
  const [indptrArray, indicesArray, dataArray] = await Promise.all(
    (['indptr', 'indices', 'data'] as const).map((name) =>
      zarr.open(matrix.cellFeatures.resolve(name), { kind: 'array' }),
    ),
  )

  if (
    indptrArray === undefined ||
    indicesArray === undefined ||
    dataArray === undefined ||
    features.length === 0
  ) {
    return []
  }

  const firstIndex = Math.min(...features.map((feature) => feature.index))
  const lastIndex = Math.max(...features.map((feature) => feature.index))
  const pointers = expectUint32Array(
    (await zarr.get(indptrArray, [zarr.slice(firstIndex, lastIndex + 2)])).data,
    `cell_features/indptr features ${firstIndex}-${lastIndex}`,
  )
  const rows: SelectedGeneFeatureRows[] = []

  for (const feature of features) {
    const start = Number(pointers[feature.index - firstIndex] ?? 0)
    const end = Number(pointers[feature.index - firstIndex + 1] ?? start)

    if (end <= start) {
      rows.push({
        gene: feature.gene,
        rows: new Uint32Array(0),
        counts: new Uint32Array(0),
      })
      continue
    }

    const [indices, data] = await Promise.all([
      zarr.get(indicesArray, [zarr.slice(start, end)]),
      zarr.get(dataArray, [zarr.slice(start, end)]),
    ])
    rows.push({
      gene: feature.gene,
      rows: expectUint32Array(
        indices.data,
        `cell_features/indices feature ${feature.index}`,
      ),
      counts: expectUint32Array(data.data, `cell_features/data feature ${feature.index}`),
    })
  }

  return rows
}

async function openZarrArrayOrNull(
  group: ZarrGroup<ZipFileStore>,
  path: string,
): Promise<ZarrArray<DataType, ZipFileStore> | null> {
  try {
    return await zarr.open(group.resolve(path), { kind: 'array' })
  } catch (error) {
    if (isZarrNotFoundError(error)) {
      return null
    }

    throw error
  }
}

function appendFeatureMajorCounts(
  cells: Map<CellId, { geneNames: string[]; counts: number[] }>,
  targetRows: ReadonlyMap<number, CellId>,
  gene: string,
  indices: Uint32Array,
  data: Uint32Array,
): void {
  for (let cursor = 0; cursor < indices.length; cursor += 1) {
    const cellRow = indices[cursor]
    const count = data[cursor]

    if (cellRow === undefined || count === undefined) {
      continue
    }

    const cellId = targetRows.get(cellRow)

    if (cellId === undefined) {
      continue
    }

    const cell = cells.get(cellId)

    if (cell === undefined) {
      continue
    }

    cell.geneNames.push(gene)
    cell.counts.push(Number(count))
  }
}

function targetRowsByCellId(
  cellIds: readonly CellId[],
  cellIdData: Uint32Array,
  stride: number,
): ReadonlyMap<number, CellId> {
  const requestedCellRows = new Map<string, CellId>()

  for (const cellId of cellIds) {
    const { prefix, suffix } = cellIdToInt(cellId)
    requestedCellRows.set(`${prefix}:${suffix}`, cellId)
  }

  const targetRows = new Map<number, CellId>()
  const cellCount = Math.floor(cellIdData.length / stride)

  for (let row = 0; row < cellCount; row += 1) {
    const prefix = cellIdData[row * stride]
    const suffix = cellIdData[row * stride + 1]

    if (prefix === undefined || suffix === undefined) {
      continue
    }

    const cellId = requestedCellRows.get(`${prefix}:${suffix}`)

    if (cellId !== undefined) {
      targetRows.set(row, cellId)
    }
  }

  return targetRows
}

function cellIdRowsFromCellIdData(
  cellIdData: Uint32Array,
  nCells: number,
  stride: number,
): ReadonlyMap<CellId, number> {
  const cellIdRows = new Map<CellId, number>()

  for (let row = 0; row < nCells; row += 1) {
    const prefix = cellIdData[row * stride]
    const suffix = cellIdData[row * stride + 1]

    if (prefix === undefined || suffix === undefined) {
      throw new Error(`cell_features/cell_id row ${row} is incomplete.`)
    }

    cellIdRows.set(intToCellId(prefix, suffix), row)
  }

  return cellIdRows
}

function targetRowsFromCellIdRows(
  cellIds: readonly CellId[],
  cellIdRows: ReadonlyMap<CellId, number>,
): ReadonlyMap<number, CellId> {
  const targetRows = new Map<number, CellId>()

  for (const cellId of cellIds) {
    const row = cellIdRows.get(cellId)

    if (row !== undefined) {
      targetRows.set(row, cellId)
    }
  }

  return targetRows
}

function selectedFeatureRows(
  geneNames: readonly string[],
  geneFeatureIndices: ReadonlySet<number>,
  selectedGenes: readonly string[],
): readonly { readonly gene: string; readonly index: number }[] {
  const geneNameToIndex = new Map<string, { gene: string; index: number }>()

  for (let index = 0; index < geneNames.length; index += 1) {
    const gene = geneNames[index]

    const key = gene?.toLowerCase()

    // The first feature of a name, as Plots and the gene list read it.
    if (
      gene !== undefined &&
      key !== undefined &&
      geneFeatureIndices.has(index) &&
      !geneNameToIndex.has(key)
    ) {
      geneNameToIndex.set(key, { gene, index })
    }
  }

  const selectedFeatures: { gene: string; index: number }[] = []
  const seenFeatureIndices = new Set<number>()

  for (const gene of selectedGenes) {
    const feature = geneNameToIndex.get(gene.toLowerCase())

    if (feature === undefined || seenFeatureIndices.has(feature.index)) {
      continue
    }

    selectedFeatures.push(feature)
    seenFeatureIndices.add(feature.index)
  }

  return selectedFeatures
}

function normalizeSelectedGeneList(genes: readonly string[]): readonly string[] {
  const selectedGenes: string[] = []
  const seenGenes = new Set<string>()

  for (const gene of genes) {
    const normalizedGene = gene.trim()
    const key = normalizedGene.toLowerCase()

    if (normalizedGene.length === 0 || seenGenes.has(key)) {
      continue
    }

    selectedGenes.push(normalizedGene)
    seenGenes.add(key)
  }

  return selectedGenes
}

function loadH5Matrix(
  url: string,
  options: CellFeatureMatrixReadOptions,
): Promise<H5WorkerFile> {
  // Shared by every caller and cancelled only when they all cancel (15.5-E).
  return waitForSharedLoad(
    h5MatrixCache,
    url,
    (signal) => loadH5MatrixUncached(url, { ...options, signal }),
    options.signal,
  )
}

async function zarrCellMajorSparseRanges(
  indptrArray: ZarrArray<DataType, ZipFileStore>,
  targets: readonly CellFeatureMatrixRowTarget[],
  cells: Map<CellId, { geneNames: string[]; counts: number[] }>,
): Promise<
  readonly {
    readonly id: CellId
    readonly start: number
    readonly end: number
  }[]
> {
  if (
    hasReadyFullCellMajorIndptr(indptrArray) ||
    shouldUseFullCellMajorIndptr(indptrArray, targets)
  ) {
    const indptr = await loadFullCellMajorIndptr(indptrArray)

    return zarrCellMajorSparseRangesFromIndptr(indptr, targets, cells)
  }

  const groups = coalesceIndptrTargetRanges(targets)
  const rangesByGroup: {
    readonly id: CellId
    readonly start: number
    readonly end: number
  }[][] = []

  await mapWithConcurrency(
    groups.map((group, index) => ({ group, index })),
    CELL_MAJOR_INDPTR_FETCH_CONCURRENCY,
    async ({ group, index }) => {
      const indptr = expectUint32Array(
        (await zarr.get(indptrArray, [zarr.slice(group.start, group.end)])).data,
        'cell_features/csc/indptr',
      )
      const groupRanges: {
        readonly id: CellId
        readonly start: number
        readonly end: number
      }[] = []

      for (const target of group.targets) {
        const localRow = target.row - group.start
        const start = Number(indptr[localRow] ?? 0)
        const end = Number(indptr[localRow + 1] ?? start)

        if (end <= start) {
          cells.set(target.id, { geneNames: [], counts: [] })
          continue
        }

        groupRanges.push({ id: target.id, start, end })
      }

      rangesByGroup[index] = groupRanges
    },
  )

  return rangesByGroup.flat().sort((left, right) => left.start - right.start)
}

function shouldUseFullCellMajorIndptr(
  indptrArray: ZarrArray<DataType, ZipFileStore>,
  targets: readonly CellFeatureMatrixRowTarget[],
): boolean {
  const indptrLength = indptrArray.shape[0] ?? 0

  return (
    targets.length >= CELL_MAJOR_FULL_INDPTR_TARGET_THRESHOLD &&
    indptrLength > 0 &&
    indptrLength <= CELL_MAJOR_FULL_INDPTR_MAX_LENGTH
  )
}

function hasReadyFullCellMajorIndptr(
  indptrArray: ZarrArray<DataType, ZipFileStore>,
): boolean {
  return zarrCellMajorIndptrCache.get(indptrArray)?.state === 'ready'
}

function loadFullCellMajorIndptr(
  indptrArray: ZarrArray<DataType, ZipFileStore>,
): Promise<Uint32Array> {
  const cached = zarrCellMajorIndptrCache.get(indptrArray)

  if (cached !== undefined) {
    return cached.promise
  }

  const entry: CellMajorIndptrCacheEntry = {
    state: 'pending',
    promise: zarr
      .get(indptrArray, [null])
      .then((chunk) => {
        const indptr = expectUint32Array(chunk.data, 'cell_features/csc/indptr')
        entry.state = 'ready'
        return indptr
      })
      .catch((error: unknown) => {
        if (zarrCellMajorIndptrCache.get(indptrArray) === entry) {
          zarrCellMajorIndptrCache.delete(indptrArray)
        }

        throw error
      }),
  }

  zarrCellMajorIndptrCache.set(indptrArray, entry)
  return entry.promise
}

function zarrCellMajorSparseRangesFromIndptr(
  indptr: Uint32Array,
  targets: readonly CellFeatureMatrixRowTarget[],
  cells: Map<CellId, { geneNames: string[]; counts: number[] }>,
): readonly {
  readonly id: CellId
  readonly start: number
  readonly end: number
}[] {
  const ranges: {
    readonly id: CellId
    readonly start: number
    readonly end: number
  }[] = []

  for (const target of targets) {
    const start = Number(indptr[target.row] ?? 0)
    const end = Number(indptr[target.row + 1] ?? start)

    if (end <= start) {
      cells.set(target.id, { geneNames: [], counts: [] })
      continue
    }

    ranges.push({ id: target.id, start, end })
  }

  return ranges.sort((left, right) => left.start - right.start)
}

function coalesceIndptrTargetRanges(
  targets: readonly CellFeatureMatrixRowTarget[],
): readonly {
  readonly start: number
  readonly end: number
  readonly targets: readonly CellFeatureMatrixRowTarget[]
}[] {
  const groups: {
    start: number
    end: number
    targets: CellFeatureMatrixRowTarget[]
  }[] = []

  for (const target of targets) {
    const start = target.row
    const end = target.row + 2
    const current = groups[groups.length - 1]

    if (
      current !== undefined &&
      start <= current.end + CELL_MAJOR_INDPTR_COALESCE_GAP &&
      end - current.start <= CELL_MAJOR_INDPTR_MAX_SPAN
    ) {
      current.end = Math.max(current.end, end)
      current.targets.push(target)
      continue
    }

    groups.push({
      start,
      end,
      targets: [target],
    })
  }

  return groups
}

function warmupCellFeatureMatrixRowTargets(
  nCells: number,
  count: number,
): readonly CellFeatureMatrixRowTarget[] {
  const targetCount = Math.min(Math.max(0, Math.floor(count)), nCells)

  if (targetCount === 0) {
    return []
  }

  if (targetCount === 1) {
    return [{ id: intToCellId(0, 1), row: 0 }]
  }

  const maxRow = nCells - 1

  return Array.from({ length: targetCount }, (_value, index) => ({
    id: intToCellId(0, index + 1),
    row: Math.floor((index * maxRow) / (targetCount - 1)),
  }))
}

async function loadH5MatrixUncached(
  url: string,
  options: CellFeatureMatrixReadOptions,
): Promise<H5WorkerFile> {
  if (options.maxFullFileBytes !== undefined) {
    await assertFullFileReadWithinBudget(url, options.maxFullFileBytes, options.signal)
  }

  throwIfAborted(options.signal)

  // Read by range in the worker: the barcodes, indptr and the requested cells'
  // chunks, about 20 MB for an ROI of the 433 MB Xenium demo file
  // (2026-11-15). Hosts without range support send the file whole, which once
  // held the main thread for about 250 ms when joined there (2026-11-13).
  return openH5WorkerFileFromUrl(url, 'cell_feature_matrix.h5', {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
}

async function assertFullFileReadWithinBudget(
  url: string,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new RangeError(`Full-file matrix byte budget must be non-negative.`)
  }

  const response = await fetchHead(
    datasetFetch,
    url,
    signal === undefined ? {} : { signal },
  )

  if (!response.ok) {
    throw new Error(`cell_feature_matrix.h5 HEAD returned HTTP ${response.status}.`)
  }

  const contentLength = response.headers.get('content-length')

  if (contentLength === null) {
    throw new Error(
      'Feature-barcode H5 matrix size is not exposed through Content-Length, so the interactive full-file read budget cannot be verified.',
    )
  }

  const byteLength = Number(contentLength)

  if (!Number.isFinite(byteLength) || byteLength < 0) {
    throw new Error(
      `Feature-barcode H5 matrix returned invalid Content-Length ${contentLength}.`,
    )
  }

  if (byteLength > maxBytes) {
    throw new FullFileMatrixBudgetExceededError(url, byteLength, maxBytes)
  }
}

function formatByteCount(byteLength: number): string {
  if (byteLength >= 1024 * 1024 * 1024) {
    return `${(byteLength / (1024 * 1024 * 1024)).toFixed(1)} GB`
  }

  if (byteLength >= 1024 * 1024) {
    return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`
  }

  if (byteLength >= 1024) {
    return `${(byteLength / 1024).toFixed(1)} KB`
  }

  return `${byteLength.toLocaleString()} bytes`
}

function isZarrNotFoundError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  return (
    error.name === 'NotFoundError' || error.message.toLowerCase().includes('not found')
  )
}

function readStringArrayAttribute(
  attrs: Readonly<Record<string, unknown>>,
  key: string,
): readonly string[] {
  const value = attrs[key]

  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`Expected Zarr attribute ${key} to be a string array.`)
  }

  return value
}

function expectShapeDimension(
  shape: readonly number[],
  index: number,
  label: string,
): number {
  const value = shape[index]

  if (value === undefined || !Number.isInteger(value) || value < 0) {
    throw new Error(`Expected ${label} shape[${index}] to be a non-negative integer.`)
  }

  return value
}

function expectUint16Array(value: unknown, label: string): Uint16Array {
  if (!(value instanceof Uint16Array)) {
    throw new Error(`Expected ${label} to be a Uint16Array.`)
  }

  return value
}

function expectStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`Expected ${label} to be a string array.`)
  }

  return value
}

function expectUint32Array(value: unknown, label: string): Uint32Array {
  if (!(value instanceof Uint32Array)) {
    throw new Error(`Expected ${label} to be a Uint32Array.`)
  }

  return value
}
