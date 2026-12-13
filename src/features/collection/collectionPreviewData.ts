import { datasetFetch } from '../../data/datasetFetch'
import { micrometers, type BBox } from '../../data/coords'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'
import { H5adRangeOnlyError } from '../../datasets/h5adFormat'
import type { GeneExpressionBatch, Platform } from '../../datasets/spatialDataset'
import { cellAreaToRadiusMicrometers } from '../../rendering/deckLayerColors'
import { geneExpressionScores } from '../../rendering/geneExpressionRenderer'
import type { GeneExpressionScoreMode } from '../../rendering/deckLayerTypes'
import type {
  AnnotationLoader,
  DatasetOverviewLoader,
  DatasetRetainer,
  GeneExpressionLoader,
  SpatialDatasetDetector,
  SpatialDatasetLoader,
} from '../app-shell/appDependencies'
import { platformAdapterForPlatform } from '../app-shell/platformAdapter'
import { isAbortError, throwIfAborted } from '../../utils/abort'
import type { Annotation } from '../../data/annotation'
import {
  datasetFileAbsent,
  datasetFileUrl,
  datasetFileUrlFor,
} from '../../data/datasetFiles'
import { assertHttpRangeSupport } from '../../data/rangeSupport'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import type { GeneValuesReadEstimate } from '../../data/geneValues'
import { formatReadSize, plotReadDecision } from '../plots/plotsPanelModel'

// What a collection preview reads: every cell's position once per dataset,
// and the selected genes' scores per gene selection, the classes of the
// selected annotation set, or the values of a metadata track. Datasets open through
// the same per-URL caches as the main view, so a previewed dataset opens
// faster when chosen. The panels of sections shown side by side draw the
// same data.

export interface CollectionPreviewLoaders {
  readonly detectSpatialDataset: SpatialDatasetDetector
  readonly getSpatialDataset: SpatialDatasetLoader
  readonly loadDatasetOverview: DatasetOverviewLoader
  readonly loadGeneExpression: GeneExpressionLoader
  readonly loadAnnotations: AnnotationLoader
  // Keeps the datasets opened for a URL while a preview reads it.
  readonly retainDataset?: DatasetRetainer
  readonly fetchImpl?: typeof fetch
  // What a gene read of a Xenium run's cell_feature_matrix.h5 takes, for a
  // run without the Zarr matrix.
  readonly estimateH5GeneRead?: (url: string) => Promise<GeneValuesReadEstimate>
}

const estimateH5GeneReadLazy = async (url: string): Promise<GeneValuesReadEstimate> =>
  (await import('../../data/gex')).estimateCellFeatureMatrixH5GeneValues(url)

export interface PreviewBounds {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

export interface PreviewCells {
  // Interleaved x, y, in the dataset's coordinates.
  readonly positions: Float32Array
  // Each drawn cell's ID, or '' without one.
  readonly cellIds: readonly string[]
  readonly bounds: PreviewBounds
  // For cells placed in 3D (CellOverviewPoint.z): each cell's z.
  readonly depths?: PreviewDepths
  // Each cell's radius, from its area, when any cell has one (previewRadius).
  readonly radius?: PreviewRadius
  // Points keep their physical size at every zoom, as the main view draws
  // the dataset's platform (Visium spots; AppPlatformAdapter.trueSizePoints).
  readonly trueSize?: boolean
  // The size scale at the full view of the dataset's platform, as the main
  // view draws it (AppPlatformAdapter.pointSizeFullViewScale), so a panel
  // sizes its points by their own platform, not the open dataset's. Absent
  // for 1, which Xenium and most platforms have.
  readonly pointSizeFullViewScale?: number
}

// Radii in µm, as the main view sizes cells from their areas: one for every
// cell when they share it (Visium spots), else one per cell.
export type PreviewRadius = number | Float32Array

// A cell without an area: a point 10 µm across, like the smallest cell
// without one in the main view.
export const PREVIEW_CELL_RADIUS_MICROMETERS = 5

export interface PreviewDepths {
  readonly values: Float32Array
  readonly min: number
  readonly max: number
}

export interface PreviewScores {
  // Interleaved x, y of the scored cells, and each one's score.
  readonly positions: Float32Array
  readonly scores: Float32Array
  // Each scored cell's ID, for the outline of the cell a panel draws.
  readonly ids: readonly string[]
  readonly maxScore: number
  // The mean over every cell of the section, those with no expression
  // included, of the genes' summed expression (previewMeanExpression), which
  // orders the previews. Absent when the read does not give it.
  readonly meanExpression?: number
  // Each scored cell's z, for cells placed in 3D.
  readonly depths?: Float32Array
  // Each scored cell's radius, as PreviewCells.radius.
  readonly radius?: PreviewRadius
}

export interface PreviewClass {
  readonly id: string
  readonly label: string
  // The colour the dataset stores for the class, if any.
  readonly color?: string
  // Every cell of the class, drawn or not.
  readonly cellCount: number
}

export interface PreviewClasses {
  readonly classes: readonly PreviewClass[]
  // Each drawn cell's class, as an index into classes, or -1 for none. A
  // cell in several classes takes the first, as in the main view.
  readonly classOf: Int32Array
  // Each class's drawn cells, as indexes into the cells.
  readonly members: readonly Uint32Array[]
}

export interface PreviewValues {
  // Each drawn cell's value of the track, or NaN without one.
  readonly values: Float64Array
  // The cells with a value, and the lowest and highest of them (Infinity
  // and -Infinity without one).
  readonly count: number
  readonly min: number
  readonly max: number
}

// The metadata track cells are coloured by: the main view's, over one range
// in every section (CollectionPreviewStore.valueRange), so a colour means one
// value throughout. A section reads the track of the same ID; one without it
// draws its cells uncoloured.
export interface PreviewMetadataTrack {
  readonly id: string
  readonly label: string
  readonly min: number
  readonly max: number
}

// A track's values, as a dataset gives them.
export interface PreviewCellValue {
  readonly cellId: string
  readonly value: number
}

const shownClassOfCache = new WeakMap<
  PreviewClasses,
  { readonly key: string; readonly classOf: Int32Array }
>()

// Each drawn cell's class among those not hidden: the first class listing it
// that is shown, as the main view colours a cell, or -1. A cell in a hidden
// class and a shown one (the `All` set, overlapping labels) takes the shown
// one. With no class hidden, this is classOf itself.
export function shownClassOf(
  classes: PreviewClasses,
  hiddenIds: ReadonlySet<string>,
): Int32Array {
  const hidden = classes.classes.filter(({ id }) => hiddenIds.has(id))
  if (hidden.length === 0) return classes.classOf

  const key = hidden.map(({ id }) => id).join('\u0000')
  const cached = shownClassOfCache.get(classes)
  if (cached?.key === key) return cached.classOf

  const classOf = new Int32Array(classes.classOf.length).fill(-1)
  classes.classes.forEach(({ id }, classIndex) => {
    if (hiddenIds.has(id)) return
    for (const cell of classes.members[classIndex] ?? []) {
      if (classOf[cell] === -1) classOf[cell] = classIndex
    }
  })

  shownClassOfCache.set(classes, { key, classOf })
  return classOf
}

export interface PreviewSource {
  // `obsColumns` says the dataset's annotation sets or metadata tracks are
  // read too, or the main view has it open: an AnnData table is then opened
  // with its obs columns, and otherwise without them.
  readonly cells: (
    signal?: AbortSignal,
    options?: { readonly obsColumns?: boolean },
  ) => Promise<PreviewCells>
  // Scores for every cell. `matrix` is the AnnData expression matrix the genes
  // are read from, by path (/X by default): a dataset without it has no scores.
  // `open` says the main view has the dataset open, so a Xenium run's
  // cell_feature_matrix.h5, which the main view keeps, is read whatever its
  // size, and an AnnData table's genes are read from the table the main
  // view reads. An .h5ad read by range is not: the preview opens it apart
  // from the main view.
  readonly scores: (
    cells: PreviewCells,
    genes: readonly string[],
    scoreMode: GeneExpressionScoreMode,
    signal?: AbortSignal,
    matrix?: string,
    open?: boolean,
  ) => Promise<PreviewScores>
  // The classes of an annotation set, for the drawn cells.
  readonly classes: (
    cells: PreviewCells,
    groupId: string,
    signal?: AbortSignal,
  ) => Promise<PreviewClasses>
  // The values of a metadata track, for the drawn cells.
  readonly values: (
    cells: PreviewCells,
    trackId: string,
    signal?: AbortSignal,
  ) => Promise<PreviewValues>
}

export type PreviewUnavailable =
  // `image`: the dataset is an image, whose picture the preview draws instead
  // (collectionPreviewImage.ts).
  | { readonly reason: 'no-cells'; readonly image?: true }
  | { readonly reason: 'too-large'; readonly byteLength: number }
  // A large file whose host ignores Range requests, and says no size.
  | { readonly reason: 'no-range' }
  // An image whose pyramid has no level small enough for its picture.
  | { readonly reason: 'image-too-large' }

// A file a preview reads whole, such as a plain .h5ad up to 64 MiB, a
// MERSCOPE CSV or a Visium matrix, is read only up to this size; a larger one
// is left to be opened. A plain .h5ad over it is read by range instead, its
// /X sliced per request (CachedSpatialDatasetOptions.boundedRead), where its
// host answers Range requests.
export const PREVIEW_MAX_WHOLE_FILE_BYTES = 64 * 1024 * 1024

export class PreviewUnavailableError extends Error {
  readonly unavailable: PreviewUnavailable

  constructor(unavailable: PreviewUnavailable) {
    super(previewUnavailableMessage(unavailable))
    this.name = 'PreviewUnavailableError'
    this.unavailable = unavailable
  }
}

export function previewUnavailableMessage(unavailable: PreviewUnavailable): string {
  switch (unavailable.reason) {
    case 'no-cells':
      return 'No cells to preview'
    case 'too-large':
      return `${formatMegabytes(unavailable.byteLength)} file, read when opened`
    case 'no-range':
      return 'Large file whose host does not answer range requests, read when opened'
    case 'image-too-large':
      return 'Image has no level small enough to preview, read when opened'
  }
}

// The cells of a dataset are previewed, but not the colours its genes would
// give them: reading them would take more of its matrix than a preview reads.
export class PreviewScoresUnavailableError extends Error {
  readonly bytes: number

  constructor(bytes: number) {
    super(`Genes: ${formatReadSize(bytes)} to read, read when opened`)
    this.name = 'PreviewScoresUnavailableError'
    this.bytes = bytes
  }
}

// The cells of a dataset are previewed, but without the colours the genes of
// the matrix the main view reads would give them: it has no such matrix, or
// none of the genes in it. The dataset does not fall back to /X, as that would
// colour its cells by numbers of another kind than the others'.
export class PreviewMatrixUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PreviewMatrixUnavailableError'
  }
}

// Opens a dataset for previews. Xenium reads through the loaders the main
// view uses for it; the other platforms with cells through the dataset.
// Visium HD bins have no preview, and an image is previewed by its picture
// (PreviewUnavailable's `image`). A dataset the main view has
// open is read whatever its size. An AnnData table's cells and genes are read
// without its obs columns, in a table of their own, unless `obsColumns`
// (PreviewSource.cells); its classes and values from the table the main view
// opens.
export async function openPreviewSource(
  url: string,
  loaders: CollectionPreviewLoaders,
  signal?: AbortSignal,
  options: { readonly open?: boolean; readonly obsColumns?: boolean } = {},
): Promise<PreviewSource> {
  const detection = await loaders.detectSpatialDataset(url, {
    ...(signal === undefined ? {} : { signal }),
  })
  throwIfAborted(signal)
  const plan: PreviewReadPlan =
    options.open === true
      ? WHOLE_READS
      : await planWholeFileReads(detection, loaders.fetchImpl, signal)

  if (detection.platform === 'image') {
    throw new PreviewUnavailableError({ reason: 'no-cells', image: true })
  }

  if (detection.platform === 'visium-hd') {
    throw new PreviewUnavailableError({ reason: 'no-cells' })
  }

  if (detection.platform === 'xenium') {
    return {
      cells: async (cellSignal) =>
        previewCells(
          await loaders.loadDatasetOverview(url, {
            limit: null,
            ...(cellSignal === undefined ? {} : { signal: cellSignal }),
          }),
          cellSignal,
        ),
      scores: async (cells, genes, scoreMode, scoreSignal, matrix, open) => {
        // Xenium has one matrix, which is not an AnnData table's.
        if (matrix !== undefined && matrix !== DEFAULT_EXPRESSION_MATRIX) {
          throw new PreviewMatrixUnavailableError(`No ${matrix} in this dataset`)
        }

        // Without the Zarr matrix, a gene reads all of cell_feature_matrix.h5,
        // so the preview keeps to the Plots budget, as a CSR /X's does. The
        // open dataset's is the matrix the main view reads and keeps.
        if (
          options.open !== true &&
          open !== true &&
          datasetFileAbsent(detection.baseUrl, 'cellFeatureMatrix')
        ) {
          const estimate = await (loaders.estimateH5GeneRead ?? estimateH5GeneReadLazy)(
            datasetFileUrlFor(detection.baseUrl, 'cellFeatureMatrixH5'),
          )
          throwIfAborted(scoreSignal)

          if (
            estimate.kind === 'read' &&
            plotReadDecision(estimate.bytes, 0) !== 'read'
          ) {
            throw new PreviewScoresUnavailableError(estimate.bytes)
          }
        }

        return previewScores(
          cells,
          await loaders.loadGeneExpression(url, boundsBbox(cells.bounds), genes, {
            ...(scoreSignal === undefined ? {} : { signal: scoreSignal }),
          }),
          scoreMode,
          scoreSignal,
        )
      },
      classes: async (cells, groupId, classSignal) =>
        previewClasses(
          cells,
          await loaders.loadAnnotations(url, {
            groupId,
            ...(classSignal === undefined ? {} : { signal: classSignal }),
          }),
          classSignal,
        ),
      // Xenium has no metadata tracks of its own; imported ones belong to
      // the open dataset, which the main view gives (CollectionPreviewStore).
      values: async (cells, _trackId, valueSignal) =>
        previewValues(cells, [], valueSignal),
    }
  }

  // A section of a file is read with the file's obs columns, which split it.
  const canSkipObsColumns =
    options.open !== true &&
    detection.platform === 'h5ad' &&
    detection.section === undefined
  // Each read asks for the dataset again rather than keeping it, so a dataset
  // the cache has disposed is opened again (see datasetCache.ts).
  const dataset = (datasetSignal: AbortSignal | undefined, obsColumns: boolean) =>
    previewDataset(url, loaders, datasetSignal, plan, canSkipObsColumns && !obsColumns)
  const opened = await dataset(signal, options.obsColumns === true)
  throwIfAborted(signal)

  if (!hasMethod(opened, 'overview') || !hasMethod(opened, 'geneExpression')) {
    throw new PreviewUnavailableError({ reason: 'no-cells' })
  }

  const hasAnnotations = hasMethod(opened, 'annotations')
  const hasTracks =
    hasMethod(opened, 'metadataTracks') && hasMethod(opened, 'metadataTrackValues')

  return {
    cells: async (cellSignal, cellOptions) => {
      const opened = await dataset(cellSignal, cellOptions?.obsColumns === true)
      const [overview, points] = await Promise.all([
        opened.overview(cellSignal === undefined ? {} : { signal: cellSignal }),
        pointStyleOf(opened),
      ]).catch((error: unknown) => {
        // The host passed the Range probe but would not serve the file's
        // reads by range: opening it would download it whole.
        if (error instanceof H5adRangeOnlyError) {
          throw new PreviewUnavailableError({ reason: 'no-range' })
        }
        throw error
      })
      return previewCells(overview, cellSignal, points)
    },
    scores: async (cells, genes, scoreMode, scoreSignal, matrix, open) => {
      const opened = await dataset(scoreSignal, open === true)
      const matrixOptions = await previewMatrixOptions(opened, matrix, scoreSignal)
      // A matrix sliced per request may take far more than a preview reads
      // for one gene (a CSR /X, every value), so that is checked first.
      if (plan.boundedRead) {
        await requireAffordableGeneRead(opened, genes, scoreSignal, matrixOptions)
      }

      const batch = await opened.geneExpression(boundsBbox(cells.bounds), genes, {
        ...(scoreSignal === undefined ? {} : { signal: scoreSignal }),
        ...matrixOptions,
      })

      // raw/var, or a layer's genes, can lack what /X has.
      if (
        matrix !== undefined &&
        matrix !== DEFAULT_EXPRESSION_MATRIX &&
        batch.genes.length === 0
      ) {
        throw new PreviewMatrixUnavailableError(
          genes.length === 1
            ? `${genes[0] ?? 'The gene'} is not in ${matrix}`
            : `None of the genes is in ${matrix}`,
        )
      }

      return previewScores(cells, batch, scoreMode, scoreSignal)
    },
    // A dataset without annotations draws its cells without classes.
    classes: async (cells, groupId, classSignal) =>
      previewClasses(
        cells,
        hasAnnotations
          ? await (
              await dataset(classSignal, true)
            ).annotations({
              groupId,
              ...(classSignal === undefined ? {} : { signal: classSignal }),
            })
          : [],
        classSignal,
      ),
    // A dataset without the track draws its cells without values.
    values: async (cells, trackId, valueSignal) =>
      previewValues(
        cells,
        hasTracks
          ? await trackValues(await dataset(valueSignal, true), trackId, valueSignal)
          : [],
        valueSignal,
      ),
  }
}

// How the dataset at `url` is opened for its preview: a plain .h5ad over the
// whole-read size by range, in a cache entry of its own (planWholeFileReads).
// A panel's tools open it so too, so they never download a file whole that
// its preview would not. `open` as for openPreviewSource; `detection`, the
// dataset's detection where the caller has made it already.
export async function previewDatasetOptions(
  url: string,
  loaders: CollectionPreviewLoaders,
  signal?: AbortSignal,
  options: {
    readonly open?: boolean
    readonly detection?: SpatialDatasetDetection
  } = {},
): Promise<{
  readonly boundedRead?: true
  readonly detection?: SpatialDatasetDetection
}> {
  if (options.open === true) return {}

  const detection =
    options.detection ??
    (await loaders.detectSpatialDataset(url, {
      ...(signal === undefined ? {} : { signal }),
    }))
  throwIfAborted(signal)
  const plan = await planWholeFileReads(detection, loaders.fetchImpl, signal)

  return plan.boundedRead ? { boundedRead: true, detection: plan.detection } : {}
}

// The reads a preview makes of a dataset other than Xenium; openPreviewSource
// checks they are there.
interface PreviewDataset {
  overview(options?: {
    readonly signal?: AbortSignal
  }): Promise<readonly CellOverviewPoint[]>
  // Present on the AnnData datasets, whose matrix may be sliced per request.
  estimateGeneValuesRead?(
    genes: readonly string[],
    options?: { readonly matrix?: string },
  ): Promise<GeneValuesReadEstimate>
  // The AnnData matrices a gene read can name, as paths, where the dataset
  // has more than /X.
  expressionMatrices?(options?: {
    readonly signal?: AbortSignal
  }): Promise<readonly string[]>
  geneExpression(
    bbox: BBox,
    genes: readonly string[],
    options: { readonly signal?: AbortSignal; readonly matrix?: string },
  ): Promise<GeneExpressionBatch>
  annotations(options: {
    readonly groupId?: string
    readonly signal?: AbortSignal
  }): Promise<readonly Annotation<string>[]>
  metadataTracks(options?: {
    readonly signal?: AbortSignal
  }): Promise<readonly { readonly id: string }[]>
  metadataTrackValues(
    trackId: string,
    options: { readonly signal?: AbortSignal },
  ): Promise<readonly PreviewCellValue[]>
  meta?(): Promise<{ readonly platform: Platform }>
}

// The track's values, or none when the dataset has no track of that ID, as
// asking for a missing one is an error.
async function trackValues(
  dataset: PreviewDataset,
  trackId: string,
  signal: AbortSignal | undefined,
): Promise<readonly PreviewCellValue[]> {
  const tracks = await dataset.metadataTracks(signal === undefined ? {} : { signal })
  throwIfAborted(signal)
  if (!tracks.some((track) => track.id === trackId)) return []

  return dataset.metadataTrackValues(trackId, signal === undefined ? {} : { signal })
}

// How the main view would draw the dataset's points: at their physical size
// or not, and at what scale at the full view. A dataset that does not say its
// platform is drawn as Xenium is.
interface PointStyle {
  readonly trueSize: boolean
  readonly fullViewScale: number
}

const XENIUM_POINT_STYLE: PointStyle = { trueSize: false, fullViewScale: 1 }

async function pointStyleOf(dataset: PreviewDataset): Promise<PointStyle> {
  const meta = await dataset.meta?.()
  if (meta === undefined) return XENIUM_POINT_STYLE

  const adapter = platformAdapterForPlatform(meta.platform)
  return {
    trueSize: adapter.trueSizePoints,
    fullViewScale: adapter.pointSizeFullViewScale,
  }
}

async function previewDataset(
  url: string,
  loaders: CollectionPreviewLoaders,
  signal: AbortSignal | undefined,
  plan: PreviewReadPlan,
  skipObsColumns = false,
): Promise<PreviewDataset> {
  // A plain .h5ad over the whole-read size is opened as a preview needs it, in
  // a cache entry of its own (see CachedSpatialDatasetOptions.boundedRead), as
  // is a table without its obs columns.
  return (await loaders.getSpatialDataset(url, {
    ...(signal === undefined ? {} : { signal }),
    ...(plan.boundedRead ? { boundedRead: true, detection: plan.detection } : {}),
    ...(skipObsColumns ? { skipObsColumns: true } : {}),
  })) as unknown as PreviewDataset
}

// Throws PreviewScoresUnavailableError for a read of the genes over the
// Plots panel's budget (plotReadDecision), which a preview cannot ask about.
async function requireAffordableGeneRead(
  dataset: PreviewDataset,
  genes: readonly string[],
  signal: AbortSignal | undefined,
  matrixOptions: { readonly matrix?: string },
): Promise<void> {
  if (dataset.estimateGeneValuesRead === undefined) return

  const estimate =
    matrixOptions.matrix === undefined
      ? await dataset.estimateGeneValuesRead(genes)
      : await dataset.estimateGeneValuesRead(genes, matrixOptions)
  throwIfAborted(signal)

  if (estimate.kind === 'read' && plotReadDecision(estimate.bytes, 0) !== 'read') {
    throw new PreviewScoresUnavailableError(estimate.bytes)
  }
}

// The options that read the matrix the main view reads: none for /X. A dataset
// without that matrix throws PreviewMatrixUnavailableError.
async function previewMatrixOptions(
  dataset: PreviewDataset,
  matrix: string | undefined,
  signal: AbortSignal | undefined,
): Promise<{ readonly matrix?: string }> {
  if (matrix === undefined || matrix === DEFAULT_EXPRESSION_MATRIX) return {}

  const matrices = await dataset.expressionMatrices?.(
    signal === undefined ? {} : { signal },
  )
  throwIfAborted(signal)

  if (matrices === undefined || !matrices.includes(matrix)) {
    throw new PreviewMatrixUnavailableError(`No ${matrix} in this dataset`)
  }

  return { matrix }
}

function previewCells(
  cells: readonly CellOverviewPoint[],
  signal: AbortSignal | undefined,
  points: PointStyle = XENIUM_POINT_STYLE,
): PreviewCells {
  throwIfAborted(signal)

  if (cells.length === 0) {
    throw new PreviewUnavailableError({ reason: 'no-cells' })
  }

  // Every cell: a panel beside the main view draws them all when zoomed in.
  // The previews skip cells instead (PREVIEW_MAX_DRAWN_CELLS).
  const positions = new Float32Array(cells.length * 2)
  const cellIds = new Array<string>(cells.length)

  cells.forEach((cell, index) => {
    positions[index * 2] = cell.position.x
    positions[index * 2 + 1] = cell.position.y
    cellIds[index] = cell.cellId ?? ''
  })

  const bounds = previewBounds(positions)

  if (bounds === null) {
    throw new PreviewUnavailableError({ reason: 'no-cells' })
  }

  const depths = previewDepths(cells)
  const radius = previewRadius(cells.length, (index) => cells[index]?.cellArea)
  return {
    positions,
    cellIds,
    bounds,
    ...(depths === null ? {} : { depths }),
    ...(radius === undefined ? {} : { radius }),
    ...(points.trueSize ? { trueSize: true } : {}),
    ...(points.fullViewScale === 1
      ? {}
      : { pointSizeFullViewScale: points.fullViewScale }),
  }
}

// Each cell's radius in µm from its area, as cellAreaToRadiusMicrometers
// gives it in the main view, PREVIEW_CELL_RADIUS_MICROMETERS without one: a
// number when every cell has the same, so a Visium section stores none per
// spot; undefined when no cell has an area.
export function previewRadius(
  count: number,
  areaOf: (index: number) => number | undefined,
): PreviewRadius | undefined {
  let measured = false
  let shared = PREVIEW_CELL_RADIUS_MICROMETERS
  let radii: Float32Array | null = null

  for (let index = 0; index < count; index += 1) {
    const fromArea = cellAreaToRadiusMicrometers(areaOf(index))
    const radius = fromArea ?? PREVIEW_CELL_RADIUS_MICROMETERS
    if (fromArea !== undefined) measured = true

    if (index === 0) {
      shared = radius
    } else if (radii === null && radius !== shared) {
      radii = new Float32Array(count).fill(shared, 0, index)
    }
    if (radii !== null) radii[index] = radius
  }

  return measured ? (radii ?? shared) : undefined
}

// Every cell's z, when every cell has one and they are not all the same.
function previewDepths(cells: readonly CellOverviewPoint[]): PreviewDepths | null {
  const values = new Float32Array(cells.length)
  let min = Infinity
  let max = -Infinity

  for (let index = 0; index < cells.length; index += 1) {
    const z = cells[index]?.z
    if (z === undefined || !Number.isFinite(z)) return null

    values[index] = z
    min = Math.min(min, z)
    max = Math.max(max, z)
  }

  return max > min ? { values, min, max } : null
}

export function previewBounds(positions: Float32Array): PreviewBounds | null {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  for (let index = 0; index < positions.length; index += 2) {
    const x = positions[index] ?? Number.NaN
    const y = positions[index + 1] ?? Number.NaN
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  return Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null
}

// The bounds as a query box, a little larger so the cells on its edges, kept
// as float32, fall inside it.
function boundsBbox(bounds: PreviewBounds): BBox {
  const marginX = Math.max(Math.abs(bounds.maxX - bounds.minX) * 1e-3, 1e-3)
  const marginY = Math.max(Math.abs(bounds.maxY - bounds.minY) * 1e-3, 1e-3)

  return {
    minX: micrometers(bounds.minX - marginX),
    maxX: micrometers(bounds.maxX + marginX),
    minY: micrometers(bounds.minY - marginY),
    maxY: micrometers(bounds.maxY + marginY),
  }
}

function previewScores(
  cells: PreviewCells,
  batch: GeneExpressionBatch,
  scoreMode: GeneExpressionScoreMode,
  signal: AbortSignal | undefined,
): PreviewScores {
  throwIfAborted(signal)

  const scores = geneExpressionScores(
    batch.elements,
    batch.genes,
    scoreMode,
    batch.cellCount,
  )
  const positions = new Float32Array(batch.elements.length * 2)
  const values = new Float32Array(batch.elements.length)
  const ids = new Array<string>(batch.elements.length)
  const cellDepths = cells.depths?.values
  const cellIndex = cellDepths === undefined ? null : previewCellIndex(cells)
  const depths = cellIndex === null ? null : new Float32Array(batch.elements.length)
  let maxScore = 0

  batch.elements.forEach((element, index) => {
    const score = scores[index] ?? 0
    positions[index * 2] = element.position.x
    positions[index * 2 + 1] = element.position.y
    values[index] = score
    ids[index] = element.id
    // A stored NaN or infinity is no score, as in the main view.
    if (Number.isFinite(score)) maxScore = Math.max(maxScore, score)

    if (depths !== null) {
      const cell = cellIndex?.get(element.id)
      depths[index] = cell === undefined ? Number.NaN : (cellDepths?.[cell] ?? Number.NaN)
    }
  })

  const radius = previewRadius(
    batch.elements.length,
    (index) => batch.elements[index]?.cellArea,
  )
  const meanExpression = previewMeanExpression(batch, cells.cellIds.length)

  return {
    positions,
    scores: values,
    ids,
    maxScore,
    ...(meanExpression === undefined ? {} : { meanExpression }),
    ...(depths === null ? {} : { depths }),
    ...(radius === undefined ? {} : { radius }),
  }
}

// The mean of the genes' summed expression over every cell of the section, the
// cells with no expression included: the sum of the values over the cells the
// read covered. A reader may list only the cells with expression, or those and
// a sample of the others (`population`); the sum is the same either way, and
// `cellCount` says how many cells it covers. No mean is estimated where the
// read does not cover the section's cells: it gives no count, or fewer cells
// than the section lists (a limit on the read, a box that left some out). The
// mean is of the summed expression whatever the score mode, as a z-score's mean
// is 0 in every section, so the order does not change with the mode. A stored
// NaN or infinity is no value: its cell is left out of the sum and the count,
// as in the main view's z-score.
export function previewMeanExpression(
  batch: GeneExpressionBatch,
  sectionCellCount: number,
): number | undefined {
  // Without a count, only a batch that lists every cell says how many it read.
  const cellsRead =
    batch.cellCount ?? (batch.population === 'all' ? batch.elements.length : undefined)

  if (cellsRead !== sectionCellCount) {
    return undefined
  }

  // 'all' lists every cell it read; the others, no more than that.
  const listed = batch.elements.length

  if (listed > cellsRead || (batch.population === 'all' && listed < cellsRead)) {
    return undefined
  }

  let sum = 0
  let counted = cellsRead

  for (const { count } of batch.elements) {
    if (Number.isFinite(count)) {
      sum += count
    } else {
      counted -= 1
    }
  }

  const mean = counted > 0 ? sum / counted : Number.NaN
  return Number.isFinite(mean) ? mean : undefined
}

// Cell ID -> index in PreviewCells, built once per cells read.
const cellIndexCache = new WeakMap<PreviewCells, ReadonlyMap<string, number>>()

function previewCellIndex(cells: PreviewCells): ReadonlyMap<string, number> {
  const cached = cellIndexCache.get(cells)
  if (cached !== undefined) return cached

  const cellIndex = new Map<string, number>()
  cells.cellIds.forEach((cellId, index) => {
    if (cellId !== '') cellIndex.set(cellId, index)
  })
  cellIndexCache.set(cells, cellIndex)
  return cellIndex
}

function previewClasses(
  cells: PreviewCells,
  annotations: readonly Annotation<string>[],
  signal: AbortSignal | undefined,
): PreviewClasses {
  throwIfAborted(signal)

  const cellIndex = previewCellIndex(cells)
  const classOf = new Int32Array(cells.cellIds.length).fill(-1)
  const members = annotations.map((annotation, classIndex) => {
    const drawn: number[] = []
    for (const cellId of annotation.cellIds) {
      const index = cellIndex.get(cellId)
      if (index === undefined) continue
      drawn.push(index)
      if (classOf[index] === -1) classOf[index] = classIndex
    }
    return Uint32Array.from(drawn)
  })

  return {
    classes: annotations.map(({ id, label, color, cellIds }) => ({
      id,
      label,
      ...(color === undefined ? {} : { color }),
      cellCount: cellIds.length,
    })),
    classOf,
    members,
  }
}

// A track's values by drawn cell. A missing value (NaN, as AnnData stores
// one) or an infinite one is no value, as in the main view, and so is a cell
// the track does not list.
export function previewValues(
  cells: PreviewCells,
  values: readonly PreviewCellValue[],
  signal?: AbortSignal,
): PreviewValues {
  throwIfAborted(signal)

  const cellIndex = previewCellIndex(cells)
  const byCell = new Float64Array(cells.cellIds.length).fill(Number.NaN)

  for (const { cellId, value } of values) {
    const index = cellIndex.get(cellId)
    if (index === undefined || !Number.isFinite(value)) continue
    byCell[index] = value
  }

  let count = 0
  let min = Infinity
  let max = -Infinity

  for (const value of byCell) {
    if (Number.isNaN(value)) continue
    count += 1
    if (value < min) min = value
    if (value > max) max = value
  }

  return { values: byCell, count, min, max }
}

// How a dataset's files are read for a preview.
type PreviewReadPlan =
  | { readonly boundedRead: false }
  // A plain .h5ad over PREVIEW_MAX_WHOLE_FILE_BYTES, or of unknown size,
  // whose host answers Range requests.
  | { readonly boundedRead: true; readonly detection: SpatialDatasetDetection }

const WHOLE_READS: PreviewReadPlan = { boundedRead: false }

// A preview never downloads a large file whole for a thumbnail. A plain
// .h5ad is read whole up to PREVIEW_MAX_WHOLE_FILE_BYTES; a larger one, or
// one of unknown size, is read by range, which its host must answer, or the
// preview is refused. A MERSCOPE or CosMx CSV or a Visium matrix has no read by range,
// so one over the size is refused. A Zarr or Icechunk store is read by chunk,
// and a section is read with its file's other sections, in one read.
async function planWholeFileReads(
  detection: SpatialDatasetDetection,
  fetchImpl: typeof fetch | undefined,
  signal: AbortSignal | undefined,
): Promise<PreviewReadPlan> {
  const head = fetchImpl ?? datasetFetch

  if (detection.platform === 'merscope') {
    const { baseUrl, files } = detection
    await rejectLargeFiles(
      [files.cellByGene, files.cellMetadata].map((path) => datasetFileUrl(baseUrl, path)),
      head,
      signal,
    )
    return WHOLE_READS
  }

  if (detection.platform === 'cosmx') {
    const { baseUrl, files } = detection
    await rejectLargeFiles(
      [files.exprMat, files.metadata].map((path) => datasetFileUrl(baseUrl, path)),
      head,
      signal,
    )
    return WHOLE_READS
  }

  if (detection.platform === 'visium') {
    const { baseUrl, files } = detection
    await rejectLargeFiles([datasetFileUrl(baseUrl, files.filteredMatrix)], head, signal)
    return WHOLE_READS
  }

  if (
    detection.platform !== 'h5ad' ||
    detection.source !== undefined ||
    detection.section !== undefined
  ) {
    return WHOLE_READS
  }

  const byteLength = await declaredByteLength(detection.h5adUrl, head, signal)

  if (byteLength !== null && byteLength <= PREVIEW_MAX_WHOLE_FILE_BYTES) {
    return WHOLE_READS
  }

  try {
    await assertHttpRangeSupport(detection.h5adUrl, {
      label: 'H5AD file',
      ...(fetchImpl === undefined ? {} : { fetcher: fetchImpl }),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    if (isAbortError(error) || !isRangeUnsupportedError(error)) throw error

    // Opening it would download it whole.
    throw new PreviewUnavailableError(
      byteLength === null ? { reason: 'no-range' } : { reason: 'too-large', byteLength },
    )
  }

  return { boundedRead: true, detection }
}

// Whether the Range probe found the host does not honour Range (rather than
// the file missing or unreadable, which assertHttpRangeSupport words otherwise).
function isRangeUnsupportedError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('cannot be range-read')
}

// Refuses when a file the dataset reads whole is over the size.
async function rejectLargeFiles(
  urls: readonly string[],
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (const url of urls) {
    const byteLength = await declaredByteLength(url, fetchImpl, signal)

    if (byteLength !== null && byteLength > PREVIEW_MAX_WHOLE_FILE_BYTES) {
      throw new PreviewUnavailableError({ reason: 'too-large', byteLength })
    }
  }
}

// The file's Content-Length from a HEAD request, or null when the host does
// not say.
async function declaredByteLength(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<number | null> {
  const response = await fetchImpl(url, {
    method: 'HEAD',
    ...(signal === undefined ? {} : { signal }),
  }).catch((error: unknown) => {
    if (signal?.aborted === true) throw error
    return null
  })
  const byteLength = Number(response?.headers.get('content-length') ?? Number.NaN)

  return Number.isFinite(byteLength) ? byteLength : null
}

function hasMethod(value: unknown, name: string): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)[name] === 'function'
  )
}

// In MiB, the unit the 64 MiB limit is in (EXP-033).
function formatMegabytes(byteLength: number): string {
  return `${Math.round(byteLength / (1024 * 1024)).toLocaleString()} MiB`
}
