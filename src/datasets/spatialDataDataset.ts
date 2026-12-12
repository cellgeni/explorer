import { datasetFetch } from '../data/datasetFetch'
import * as zarr from 'zarrita'
import {
  micrometers,
  type BBox,
  type DataPoint,
  type UnitsDescriptor,
} from '../data/coords'
import type { CellFeatureMatrixReadOptions, GexResult } from '../data/gex'
import type {
  GeneValuesRead,
  GeneValuesReadEstimate,
  GeneValuesRowIds,
} from '../data/geneValues'
import type { RoiSelectionInput } from '../data/roiSelection'
import type {
  ContinuousCellMetadataTrack,
  ContinuousCellMetadataValue,
} from '../data/customAnnotations'
import type { CellOverviewPoint } from '../data/hyparquetCells'
import type { AnalysisEmbedding, AnalysisEmbeddingKind } from '../data/analysisEmbeddings'
import type { AnalysisEmbeddingOption } from '../data/analysisEmbeddings'
import {
  imagePlaneKey,
  placedImageExtent,
  type ImagePyramidLoader,
  type ImagePyramidPlane,
} from '../data/imagePyramid'
import { datasetFileUrl } from '../data/datasetFiles'
import { fetchHead } from '../data/hostResponses'
import { isParquetFileName } from '../data/parquetStructure'
import type {
  TranscriptAggregateResult,
  TranscriptCapabilities,
  TranscriptGridLevelMetadata,
  TranscriptRowsOverBudget,
  TranscriptViewportResult,
} from '../data/transcriptOverlay'
import { createZarrFolderLister } from '../zarr/zarrFolderLister'
import {
  openOmeZarrImageWithOptions,
  type OmeZarrPlanarTransform,
} from '../zarr/omeZarrLoader'
import {
  AnnDataH5adDataset,
  type AnnDataObsAccess,
  type GeneReadNote,
  type GeneSearchColumns,
  type H5adLoadProgressReporter,
  type H5adMatrixChoice,
} from './h5adDataset'
import type { ZippedZarrStore } from '../zarr/zarrZipStore'
import { sharedLoadSlot } from '../utils/sharedLoad'
import { throwIfAborted } from '../utils/abort'
import {
  describeMissingChunks,
  openSpatialDataStore,
  readSpatialDataCatalog,
  selectSpatialDataView,
  SpatialDataIncompleteStoreError,
  type SpatialDataCatalog,
  type SpatialDataPlacedElement,
  type SpatialDataStore,
  type SpatialDataView,
} from './spatialDataCatalog'
import {
  instanceIdString,
  SHAPE_CIRCLE,
  SHAPE_POLYGON,
  type SpatialDataShapes,
  type SpatialDataShapesReader,
} from './spatialDataShapes'
import { shapePolygonGeometry } from './shapeElementGeometry'
import { readSpatialDataShapesInWorker } from './spatialDataShapesWorker'
import {
  SPATIALDATA_POINTS_ROW_LIMIT,
  spatialDataPointsLayout,
  type SpatialDataPoints,
  type SpatialDataPointsPart,
  type SpatialDataPointsReader,
  type SpatialDataPointsRowGroupReader,
  type SpatialDataPointsSurveyor,
} from './spatialDataPoints'
import {
  DEFAULT_TRANSCRIPT_GROUP_LIMIT,
  DEFAULT_TRANSCRIPT_MAX_BINS,
  DEFAULT_TRANSCRIPT_POINT_LIMIT,
  spatialDataPointsDensity,
  spatialDataPointsGridCounts,
  spatialDataPointsViewport,
} from './spatialDataPointsQuery'
import {
  placeRowGroups,
  rowGroupGridCounts,
  rowGroupsInView,
  RowGroupPointsCache,
  type PlacedRowGroups,
} from './spatialDataPointsRowGroups'
import {
  readSpatialDataPointsInWorker,
  readSpatialDataPointsRowGroupsInWorker,
  surveySpatialDataPointsInWorker,
} from './spatialDataPointsWorker'
import {
  affineScale,
  affineTurn,
  applyAffine,
  planarTransformFromAffine,
  scaleAffine,
  type Affine2D,
  type AffineTurn,
} from './spatialDataTransforms'
import type { LabelRasterDataset, LabelRasterSource } from './labelRaster'
import { SpatialDataLabelsReader } from './spatialDataLabels'
import {
  labelCentroid,
  labelCentroidLevel,
  readLabelCentroids,
  type LabelCentroids,
} from './spatialDataLabelCentroids'
import { SpatialDataLabelRasterRegion } from './spatialDataLabelRaster'
import { LABEL_OUTLINE_MAX_PIXELS } from './spatialDataLabelTrace'
import {
  NucleusLabelsLayer,
  sameLabelGrid,
  type NucleusLabelCells,
} from './spatialDataNucleusLabels'
import {
  declaredSpatialDataUnits,
  estimateUnitsFromAreas,
  estimateUnitsFromVisiumHdBins,
  estimateUnitsFromVisiumSpots,
  formatSpatialDataUnits,
  overrideSpatialDataUnits,
  UNKNOWN_SPATIALDATA_UNITS,
  XENIUM_MORPHOLOGY_IMAGES,
  xeniumPixelSizeUnits,
  type SpatialDataUnits,
} from './spatialDataUnits'
import { ZarrChunkUnavailableError } from '../zarr/zarrStores'
import type {
  DatasetMeta,
  ElementBatch,
  ElementGeometry,
  ElementReadOptions,
  GeneExpressionBatch,
  ImageSource,
  MatrixReadOptions,
  SegmentationInfo,
  SpatialDataset,
  SpatialElement,
  SpatialElementId,
  SpatialElementMetadata,
  DatasetCell,
} from './spatialDataset'
import type {
  Annotation,
  AnnotationGroupOption,
  LoadDatasetAnnotationsOptions,
} from '../data/annotation'

export interface SpatialDataImageRequest {
  // Element URL; per-channel requests carry an OME-Zarr `#c=N` selection.
  readonly url: string
  readonly location: zarr.Location<zarr.Readable>
  readonly transform: OmeZarrPlanarTransform
  readonly signal?: AbortSignal
}

export type SpatialDataImageOpener = (
  request: SpatialDataImageRequest,
) => Promise<ImagePyramidLoader>

export interface SpatialDataLabelsRequest {
  readonly store: SpatialDataStore
  readonly zarrFormat: 2 | 3
  readonly path: string
  readonly attrs: Readonly<Record<string, unknown>>
  // Element coordinates -> coordinate-system units.
  readonly affine: Affine2D
}

export type SpatialDataLabelsOpener = (
  request: SpatialDataLabelsRequest,
) => Promise<SpatialDataLabelsReader>

// Which coordinate system, image, and unit scale a store is shown with.
export interface SpatialDataSelection {
  readonly table?: string
  readonly coordinateSystem?: string
  readonly image?: string
  readonly micrometersPerUnit?: number
  // A shapes element that places the rows of a table annotating labels, in
  // place of the labels (matched by the table's instance ids to its index).
  readonly cellShapes?: string
}

export interface SpatialDataDatasetOptions extends SpatialDataSelection {
  readonly url: string
  readonly fetcher?: typeof fetch
  readonly onProgress?: H5adLoadProgressReporter
  readonly readShapes?: SpatialDataShapesReader
  readonly readPoints?: SpatialDataPointsReader
  readonly surveyPoints?: SpatialDataPointsSurveyor
  readonly readPointRowGroups?: SpatialDataPointsRowGroupReader
  // Most points a points element may hold to be read whole, and most rows
  // one view of a larger element reads; SPATIALDATA_POINTS_ROW_LIMIT by
  // default.
  readonly pointsRowLimit?: number
  readonly openImage?: SpatialDataImageOpener
  readonly openLabels?: SpatialDataLabelsOpener
}

export interface SpatialDataImageLayer {
  readonly name: string
  readonly url: string
}

export interface SpatialDataSummary {
  readonly coordinateSystem: string
  readonly coordinateSystems: readonly string[]
  readonly image?: string
  // Set when the image's affine rotates or shears it by more than flips and
  // axis swaps do; it is then drawn turned, in place.
  readonly imageTurn?: AffineTurn
  readonly images: readonly string[]
  // The coordinate system's other images, which imageLayer() opens over the
  // shown one at their element's URL.
  readonly imageLayers: readonly SpatialDataImageLayer[]
  readonly table?: string
  readonly tables: readonly string[]
  readonly regions: readonly string[]
  // For a table that annotates labels: those labels, the shapes elements that
  // can place its rows instead, and the one chosen.
  readonly cellLabels: readonly string[]
  readonly cellShapesOptions: readonly string[]
  readonly cellShapes?: string
  readonly boundaries?: string
  // The shapes element drawn as the nucleus layer.
  readonly nuclei?: string
  // The points element shown as transcripts.
  readonly points?: string
  readonly skippedElements: readonly string[]
  readonly units: SpatialDataUnits
}

interface SpatialDataState {
  readonly store: SpatialDataStore
  readonly zarrFormat: 2 | 3
  // Set for a zipped store; its Parquet files are read from the zip.
  readonly zip?: ZippedZarrStore
  readonly catalog: SpatialDataCatalog
  readonly view: SpatialDataView
  readonly table: AnnDataH5adDataset | null
  // Units known without reading data: a user override or declared axis units.
  readonly staticUnits: SpatialDataUnits | null
}

type BoundarySource =
  | { readonly kind: 'shapes'; readonly entries: readonly [SpatialDataPlacedElement] }
  // Every labels region with rows, such as one labels element per field of
  // view annotated by one table.
  | { readonly kind: 'labels'; readonly entries: readonly SpatialDataPlacedElement[] }

// Per-row placement in coordinate-system units, before unit scaling.
type RawPlacement =
  | { readonly kind: 'shape'; readonly shapes: SpatialDataShapes; readonly index: number }
  | { readonly kind: 'point'; readonly x: number; readonly y: number }
  | null

// A region element's shapes, matched to table rows by instance id.
interface RegionShapes {
  readonly shapes: SpatialDataShapes
  readonly lookup: ShapeLookup
  // Table cell id per shape, set when a row is placed on the shape.
  readonly cellIds: (string | undefined)[]
}

// Table rows placed on region shapes, kept for the boundary layer.
interface RegionRows {
  readonly cellIds: readonly string[]
  readonly placements: readonly RawPlacement[]
  // µm per coordinate-system unit.
  readonly scale: number
}

// The elements a boundary index built for the last viewport request, by
// outline; the next request reuses those still in view, so they keep the
// same objects. Only outlines in view are kept: building every outline at
// once costs gigabytes for large segmentations.
interface ViewportElements {
  readonly index: BoundaryIndex
  readonly byCell: ReadonlyMap<number, SpatialElement>
}

const NUCLEUS_METADATA: SpatialElementMetadata = { segmentation: { kind: 'nucleus' } }

// Shapes drawn as cell boundaries, with the factor that takes their
// coordinates to µm.
interface ScaledShapes {
  readonly shapes: SpatialDataShapes
  readonly scale: number
}

// Cell or nucleus outlines for a boundary layer; elements are built only for
// the outlines a viewport request returns.
interface BoundaryIndex {
  readonly ids: readonly string[]
  // Cell i's outline is shape shapeIndexes[i] of sources[sourceIndexes[i]].
  readonly sources: readonly ScaledShapes[]
  readonly sourceIndexes: Uint16Array
  readonly shapeIndexes: Uint32Array
  // minX, minY, maxX, maxY per cell, in µm.
  readonly bounds: Float64Array
  // The table cell each nucleus belongs to; absent for cell outlines and for
  // nuclei that match no table row.
  readonly cellIds?: readonly string[]
}

const DEFAULT_SPATIALDATA_UNITS: UnitsDescriptor = {
  dataUnit: 'micrometer',
  imageUnit: 'pixel',
  micrometersPerPixel: micrometers(1),
  origin: 'top-left',
  imageYAxis: 'down',
}

// A points element read whole, with the counts behind its visible-point
// estimate.
// The points element: read whole, or, over the row limit, read by the row
// groups each view touches (plan 10).
type PointsLayer =
  | {
      readonly kind: 'whole'
      readonly label: string
      readonly points: SpatialDataPoints
      readonly gridCounts: TranscriptGridLevelMetadata
    }
  | {
      readonly kind: 'row-groups'
      readonly label: string
      readonly placed: PlacedRowGroups
      readonly cache: RowGroupPointsCache
      readonly gridCounts: TranscriptGridLevelMetadata
    }

// The points a view reads, or why it reads none.
type PointsInView =
  | { readonly points: SpatialDataPoints | readonly SpatialDataPoints[] }
  | { readonly overBudget: TranscriptRowsOverBudget }

export interface SpatialDataTranscriptViewportOptions {
  readonly featureNames: readonly string[]
  readonly pointLimit?: number
  readonly groupLimit?: number
  readonly contains?: (point: DataPoint) => boolean
  readonly signal?: AbortSignal
}

export interface SpatialDataTranscriptAggregateOptions {
  readonly featureNames: readonly string[]
  readonly maxBins?: number
  readonly signal?: AbortSignal
}

const CIRCLE_BOUNDARY_SEGMENTS = 32
// Parts of a points element probed at once where the host lists no folders.
const POINTS_PART_PROBE_CONCURRENCY = 6
const AREA_COLUMNS = ['cell_area', 'area'] as const
const LABEL_COLUMN_PATTERN = /label/i

export class SpatialDataDataset
  implements SpatialDataset<SpatialElementId>, LabelRasterDataset
{
  readonly url: string
  private readonly fetcher: typeof fetch
  // The fetcher passed in, so an Icechunk repository that detection opened
  // with it is reused; undefined for the global fetch.
  private readonly storeFetcher: typeof fetch | undefined
  private readonly onProgress: H5adLoadProgressReporter | undefined
  private readonly selection: SpatialDataSelection
  private readonly readShapes: SpatialDataShapesReader
  private readonly readPoints: SpatialDataPointsReader
  private readonly surveyPoints: SpatialDataPointsSurveyor
  private readonly readPointRowGroups: SpatialDataPointsRowGroupReader
  private readonly pointsRowLimit: number
  private readonly openImage: SpatialDataImageOpener
  private readonly openLabels: SpatialDataLabelsOpener
  private statePromise: Promise<SpatialDataState> | null = null
  private presetUnitsPromise: Promise<SpatialDataUnits | null> | null = null
  // Placing the image can read the table for its units, so the image is
  // opened under the signal of the callers waiting on it (see sharedLoad).
  private readonly imageLoad = sharedLoadSlot((signal) => this.openImageLoader(signal))
  // The points element, read once transcripts are first asked for.
  private readonly pointsLoad = sharedLoadSlot((signal) => this.readPointsLayer(signal))
  private boundaryIndexPromise: Promise<BoundaryIndex> | null = null
  private nucleusIndexPromise: Promise<BoundaryIndex> | null = null
  private nucleusLabelsPromise: Promise<NucleusLabelsLayer> | null = null
  private readonly labelReaders = new Map<string, Promise<SpatialDataLabelsReader>>()
  // Cell elements for cached label rings, so unchanged cells keep the same
  // objects across viewport requests.
  private readonly labelElementsByRing = new WeakMap<Float64Array, SpatialElement>()
  // Cell and nucleus elements of the last viewport request.
  private shapeElements: ViewportElements | null = null
  private nucleusElements: ViewportElements | null = null
  // Filled while the table resolves row coordinates.
  private regionShapes: ReadonlyMap<string, RegionShapes> = new Map()
  private regionRows: RegionRows | null = null
  private regionShapesArePolygons = false
  private readonly labelCellIdsByRegion = new Map<string, Map<number, string>>()
  private resolvedUnits: SpatialDataUnits | null = null

  constructor(options: SpatialDataDatasetOptions) {
    this.url = options.url.replace(/\/+$/, '')
    this.fetcher = options.fetcher ?? datasetFetch
    this.storeFetcher = options.fetcher
    this.onProgress = options.onProgress
    this.selection = {
      ...(options.table === undefined ? {} : { table: options.table }),
      ...(options.coordinateSystem === undefined
        ? {}
        : { coordinateSystem: options.coordinateSystem }),
      ...(options.image === undefined ? {} : { image: options.image }),
      ...(options.micrometersPerUnit === undefined
        ? {}
        : { micrometersPerUnit: options.micrometersPerUnit }),
      ...(options.cellShapes === undefined ? {} : { cellShapes: options.cellShapes }),
    }
    this.readShapes = options.readShapes ?? readSpatialDataShapesInWorker
    this.readPoints = options.readPoints ?? readSpatialDataPointsInWorker
    this.surveyPoints = options.surveyPoints ?? surveySpatialDataPointsInWorker
    this.readPointRowGroups =
      options.readPointRowGroups ?? readSpatialDataPointsRowGroupsInWorker
    this.pointsRowLimit = options.pointsRowLimit ?? SPATIALDATA_POINTS_ROW_LIMIT
    this.openLabels =
      options.openLabels ??
      ((request) =>
        SpatialDataLabelsReader.open(
          request.store,
          request.zarrFormat,
          request.path,
          request.attrs,
          request.affine,
        ))
    this.openImage =
      options.openImage ??
      ((request) =>
        openOmeZarrImageWithOptions(request.url, {
          planarTransform: request.transform,
          location: request.location,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        }))
  }

  async summary(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<SpatialDataSummary> {
    const { view } = await this.state()
    const [boundaries, units] = await Promise.all([
      this.boundarySource(options),
      this.units(options),
    ])

    const imageTurn = view.image === undefined ? null : affineTurn(view.image.affine)

    return {
      coordinateSystem: view.coordinateSystem,
      coordinateSystems: view.coordinateSystems,
      ...(view.image === undefined ? {} : { image: view.image.element.name }),
      ...(imageTurn === null ? {} : { imageTurn }),
      images: view.images.map((entry) => entry.element.name),
      imageLayers: view.images
        .filter((entry) => entry !== view.image)
        .map((entry) => ({
          name: entry.element.name,
          url: this.elementUrl(entry.element.path),
        })),
      ...(view.table === undefined ? {} : { table: view.table.name }),
      tables: view.tables.map((table) => table.name),
      regions: [...view.regionShapes, ...view.regionLabels].map(
        (entry) => entry.element.name,
      ),
      cellLabels: view.annotatedLabels.map((entry) => entry.element.name),
      cellShapesOptions: view.cellShapesCandidates.map((entry) => entry.element.name),
      ...(view.cellShapes === undefined
        ? {}
        : { cellShapes: view.cellShapes.element.name }),
      ...(boundaries === null
        ? {}
        : {
            boundaries: boundaries.entries.map((entry) => entry.element.name).join(', '),
          }),
      ...(nucleusSource(view) === undefined
        ? {}
        : { nuclei: nucleusSource(view)?.entry.element.name ?? '' }),
      ...(view.points === undefined ? {} : { points: view.points.element.name }),
      skippedElements: view.skippedElements.map(
        (element) => `${element.kind}/${element.name}`,
      ),
      units,
    }
  }

  // Micrometers per coordinate-system unit. Estimating it may read the table.
  async units(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<SpatialDataUnits> {
    const preset = await this.presetUnits()

    if (preset !== null) {
      return preset
    }

    const { table } = await this.state()

    // Reading the table places its rows, which resolves the units.
    if (table !== null) {
      await table.cellIds(options)
    }

    return this.resolvedUnits ?? UNKNOWN_SPATIALDATA_UNITS
  }

  // Drops what the dataset read, its table's arrays included (O19). Its
  // stores, TIFF files and matrix workers are kept per file and released once
  // no dataset that reads them is held (datasetResources.ts). A later read
  // opens what it needs again.
  dispose(): void {
    const state = this.statePromise
    this.statePromise = null
    void state?.then(
      (read) => read.table?.dispose(),
      () => undefined,
    )
    this.presetUnitsPromise = null
    this.imageLoad.clear()
    this.pointsLoad.clear()
    this.boundaryIndexPromise = null
    this.nucleusIndexPromise = null
    this.nucleusLabelsPromise = null
    this.labelReaders.clear()
    this.shapeElements = null
    this.nucleusElements = null
    this.regionShapes = new Map()
    this.regionRows = null
    this.labelCellIdsByRegion.clear()
  }

  async meta(): Promise<DatasetMeta> {
    const { table, view } = await this.state()
    const [loader, tableMeta, boundaries] = await Promise.all([
      // Boundary loading reads meta() first, so an image that cannot be
      // opened counts as none here instead of blocking outlines. Its error
      // still reaches the morphology layer through image().
      this.imageLoader().catch(() => null),
      table === null ? null : table.meta(),
      this.boundarySource(),
    ])
    const nuclei = nucleusSource(view)
    const extents: BBox[] = []

    if (tableMeta !== null) {
      extents.push(tableMeta.extent)
    }

    if (loader !== null) {
      extents.push(placedImageExtent(loader))
    }

    return {
      platform: 'spatialdata',
      units: loader?.units ?? DEFAULT_SPATIALDATA_UNITS,
      extent: unionBboxes(extents),
      capabilities: { cellBoundaries: boundaries !== null },
      ...(boundaries === null && nuclei === undefined
        ? {}
        : {
            segmentations: [
              ...(boundaries === null
                ? []
                : [segmentationInfo('cell', boundaries.kind, boundaries.entries)]),
              ...(nuclei === undefined
                ? []
                : [segmentationInfo('nucleus', nuclei.kind, [nuclei.entry])]),
            ],
          }),
      ...(loader === null
        ? {}
        : {
            channels: loader.channels.map((channel) => ({
              id: channel.id,
              index: channel.index,
              name: channel.name,
              color: channel.color,
              contrast: channel.contrast,
            })),
          }),
    }
  }

  async elements(
    bbox: BBox,
    options: ElementReadOptions = {},
  ): Promise<ElementBatch<SpatialElementId>> {
    const source = await this.boundarySource()

    if (source?.kind === 'labels') {
      const plane = options.plane ?? {}
      const regions = await Promise.all(
        source.entries.map((entry) => this.labelElements(entry, bbox, plane)),
      )
      const readers = await Promise.all(
        source.entries.map((entry) => this.labelsReader(entry)),
      )
      const following = readers.filter((reader) => reader.followsPlanes)
      const notice = following
        .map((reader) => reader.planeNotice(plane))
        .find((text) => text !== undefined)

      return {
        elements: regions.flat(),
        ...(following.length === 0 ? {} : { plane: imagePlaneKey(plane) }),
        ...(notice === undefined ? {} : { planeNotice: notice }),
      }
    }

    this.shapeElements = viewportElements(
      await this.boundaryIndex(),
      bbox,
      this.shapeElements,
    )
    return { elements: Array.from(this.shapeElements.byCell.values()) }
  }

  // Cell outlines, or nucleus outlines from a nucleus shapes element such as
  // spatialdata-io's Xenium `nucleus_boundaries` (plan 10, known gaps).
  async segmentationElements(
    kind: 'cell' | 'nucleus',
    bbox: BBox,
  ): Promise<readonly SpatialElement[]> {
    if (kind === 'cell') {
      return (await this.elements(bbox)).elements
    }

    if (nucleusSource((await this.state()).view)?.kind === 'labels') {
      return (await this.nucleusLabels()).outlines(bbox)
    }

    this.nucleusElements = viewportElements(
      await this.nucleusIndex(),
      bbox,
      this.nucleusElements,
      NUCLEUS_METADATA,
    )
    return Array.from(this.nucleusElements.byCell.values())
  }

  // The labels elements the table annotates, to draw as a raster; null when
  // cells are outlined from shapes or there is no table.
  async labelRaster(): Promise<LabelRasterSource | null> {
    const source = await this.boundarySource()

    if (source?.kind !== 'labels') {
      return null
    }

    const { micrometersPerUnit } = await this.units()

    return {
      regions: await Promise.all(
        source.entries.map(
          async (entry) =>
            new SpatialDataLabelRasterRegion(
              entry.element.name,
              await this.labelsReader(entry),
              micrometersPerUnit,
              this.labelCellIdsByRegion.get(entry.element.name) ?? new Map(),
            ),
        ),
      ),
    }
  }

  async overview(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly CellOverviewPoint[]> {
    return (await this.tableOrNull())?.overview(options) ?? []
  }

  async matrix(
    ids: readonly SpatialElementId[],
    options: MatrixReadOptions = {},
  ): Promise<GexResult<SpatialElementId>> {
    const table = await this.tableOrNull()

    return table === null
      ? {
          geneNames: [],
          cells: new Map(ids.map((id) => [id, { geneNames: [], counts: [] }])),
        }
      : table.matrix(ids, options)
  }

  async geneExpression(
    bbox: BBox,
    genes: readonly string[],
    options: CellFeatureMatrixReadOptions & {
      readonly limit?: number
      readonly sampleStride?: number
      readonly matrix?: string | undefined
    } = {},
  ): Promise<GeneExpressionBatch> {
    const table = await this.tableOrNull()

    return table === null
      ? { elements: [], genes, population: 'all', maxCount: 0 }
      : table.geneExpression(bbox, genes, options)
  }

  // The Plots panel reads the table's matrix (plan 22-A).
  async geneValuesRowIds(): Promise<GeneValuesRowIds> {
    return (await this.tableOrNull())?.geneValuesRowIds() ?? []
  }

  async estimateGeneValuesRead(
    genes: readonly string[],
    options: H5adMatrixChoice = {},
  ): Promise<GeneValuesReadEstimate> {
    const table = await this.tableOrNull()

    return table === null
      ? {
          kind: 'unavailable',
          reason: 'Plots read the expression matrix of a table, and this store has none.',
        }
      : table.estimateGeneValuesRead(genes, options)
  }

  // Why colouring by a gene is slow, from the table's /X (see
  // AnnDataH5adDataset.geneReadNote).
  async geneReadNote(
    options: { readonly signal?: AbortSignal; readonly minBytes?: number } = {},
  ): Promise<GeneReadNote | null> {
    return (await this.tableOrNull())?.geneReadNote(options) ?? null
  }

  async geneValues(
    genes: readonly string[],
    options: H5adMatrixChoice & { readonly signal?: AbortSignal | undefined } = {},
  ): Promise<readonly GeneValuesRead[]> {
    const table = await this.tableOrNull()

    return table === null
      ? genes.map((gene) => ({ gene, error: 'This store has no table.' }))
      : table.geneValues(genes, options)
  }

  // The table's layers, and raw.
  async geneValuesLayers(): Promise<readonly string[]> {
    return (await this.tableOrNull())?.geneValuesLayers() ?? []
  }

  // The matrices the table's gene numbers can be read from, as paths.
  async expressionMatrices(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    return (await this.tableOrNull())?.expressionMatrices(options) ?? []
  }

  async expressionGenes(
    matrix: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<{
    readonly genes: readonly string[]
    readonly aliases: ReadonlyMap<string, string>
  }> {
    const table = await this.tableOrNull()

    if (table === null) {
      throw new Error(`The SpatialData store has no table, so no ${matrix}.`)
    }

    return table.expressionGenes(matrix, options)
  }

  async annotationGroups(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly AnnotationGroupOption[]> {
    return (await this.tableOrNull())?.annotationGroups(options) ?? []
  }

  async annotations(
    options: LoadDatasetAnnotationsOptions = {},
  ): Promise<readonly Annotation<SpatialElementId>[]> {
    return (await this.tableOrNull())?.annotations(options) ?? []
  }

  async metadataTracks(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly ContinuousCellMetadataTrack[]> {
    return (await this.tableOrNull())?.metadataTracks(options) ?? []
  }

  async metadataTrackValues(
    trackId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly ContinuousCellMetadataValue[]> {
    const table = await this.tableOrNull()

    if (table === null) {
      throw new Error(`SpatialData metadata track ${trackId} has no table.`)
    }

    return table.metadataTrackValues(trackId, options)
  }

  async embeddings(
    options: {
      readonly kind?: AnalysisEmbeddingKind
      readonly signal?: AbortSignal
    } = {},
  ): Promise<readonly AnalysisEmbedding[]> {
    return (await this.tableOrNull())?.embeddings(options) ?? []
  }

  async embeddingOptions(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly AnalysisEmbeddingOption[]> {
    return (await this.tableOrNull())?.embeddingOptions(options) ?? []
  }

  async genePanel(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    return (await this.tableOrNull())?.genePanel(options) ?? []
  }

  async geneAliases(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, string>> {
    return (await this.tableOrNull())?.geneAliases(options) ?? new Map()
  }

  async geneSearchColumns(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<GeneSearchColumns> {
    return (
      (await this.tableOrNull())?.geneSearchColumns(options) ?? {
        columns: [],
        column: null,
      }
    )
  }

  async geneSearchAliases(
    column: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, string>> {
    const table = await this.tableOrNull()

    if (table === null) {
      throw new Error('The SpatialData store has no table to search.')
    }

    return table.geneSearchAliases(column, options)
  }

  async cells(
    selection: RoiSelectionInput,
    options: { readonly limit?: number } = {},
  ): Promise<readonly DatasetCell[]> {
    return (await this.tableOrNull())?.cells(selection, options) ?? []
  }

  // Placing the image can read the table, for its units.
  async image(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ImageSource | null> {
    const loader = await this.imageLoader(options.signal)
    const { store, view } = await this.state()
    const image = view.image

    if (loader === null || image === undefined) {
      return null
    }

    const { micrometersPerUnit } = await this.units(options)

    return {
      kind: 'pyramid',
      loader,
      openChannelLoader: (url, signal) =>
        this.openImage({
          url,
          location: zarr.root(store).resolve(image.element.path),
          transform: planarTransformFromAffine(
            scaleAffine(image.affine, micrometersPerUnit),
          ),
          ...(signal === undefined ? {} : { signal }),
        }),
    }
  }

  // Another image of the view's coordinate system, named by its element's
  // URL (summary().imageLayers), placed by its own transformation as the
  // shown image is, for an image layer over it. Null for any other URL: an
  // image of another coordinate system cannot be placed in this one.
  async imageLayer(
    url: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ImageSource | null> {
    const { store, view } = await this.state()
    const wanted = comparableUrl(url)
    const entry = view.images.find(
      (candidate) => comparableUrl(this.elementUrl(candidate.element.path)) === wanted,
    )

    if (entry === undefined) {
      return null
    }

    const { micrometersPerUnit } = await this.units(options)
    const transform = planarTransformFromAffine(
      scaleAffine(entry.affine, micrometersPerUnit),
    )
    const open = (imageUrl: string, signal?: AbortSignal) =>
      this.openImage({
        url: imageUrl,
        location: zarr.root(store).resolve(entry.element.path),
        transform,
        ...(signal === undefined ? {} : { signal }),
      })

    return {
      kind: 'pyramid',
      loader: await open(this.elementUrl(entry.element.path), options.signal),
      openChannelLoader: open,
    }
  }

  // The image at one micrometre per coordinate-system unit, while the units
  // are still to be estimated from the shapes that place the table's rows:
  // shown before them, then replaced by image() (plan 10). Null when the
  // units are known without the shapes, or already estimated, since image()
  // then answers as soon.
  async provisionalImage(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ImageSource | null> {
    const { store, view, table } = await this.state()
    const image = view.image

    if (
      image === undefined ||
      table === null ||
      this.resolvedUnits !== null ||
      (await this.presetUnits()) !== null
    ) {
      return null
    }

    const transform = planarTransformFromAffine(image.affine)
    const open = (url: string, signal?: AbortSignal) =>
      this.openImage({
        url,
        location: zarr.root(store).resolve(image.element.path),
        transform,
        ...(signal === undefined ? {} : { signal }),
      })

    return {
      kind: 'pyramid',
      loader: await open(this.elementUrl(image.element.path), options.signal),
      openChannelLoader: open,
    }
  }

  // The points element shown as transcripts, from the store's metadata
  // without reading it; null for a store without one in its view.
  async transcriptSourceName(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<string | null> {
    options.signal?.throwIfAborted()
    const { view } = await this.state()

    return view.points?.element.name ?? null
  }

  // Transcripts come from the view's points element, read on the first call:
  // whole, or by the row groups each view touches when it has more points
  // than the row limit. A store without one has none.
  async transcriptCapabilities(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<TranscriptCapabilities> {
    const layer = await this.pointsLoad.wait(options.signal)

    if (layer === null) {
      const { view } = await this.state()
      return {
        rawParquet: false,
        nativeZarr: false,
        rawParquetError: `The store has no points element in coordinate system ${view.coordinateSystem}.`,
      }
    }

    // Exact points and density squares both come from the points read. Over
    // the row limit the estimate's counts come from the row groups' ranges.
    return {
      rawParquet: true,
      nativeZarr: true,
      nativeZarrGridCounts: layer.gridCounts,
      pointsElement: layer.label,
    }
  }

  async transcriptViewport(
    bbox: BBox,
    options: SpatialDataTranscriptViewportOptions,
  ): Promise<TranscriptViewportResult> {
    const layer = await this.pointsLoad.wait(options.signal)

    if (layer === null) {
      return { points: [], groups: [], hitPointLimit: false }
    }

    const view = await this.pointsInView(layer, bbox, options.signal)

    return 'overBudget' in view
      ? { points: [], groups: [], hitPointLimit: true, rowOverBudget: view.overBudget }
      : spatialDataPointsViewport(view.points, bbox, {
          featureNames: options.featureNames,
          pointLimit: options.pointLimit ?? DEFAULT_TRANSCRIPT_POINT_LIMIT,
          groupLimit: options.groupLimit ?? DEFAULT_TRANSCRIPT_GROUP_LIMIT,
          ...(options.contains === undefined ? {} : { contains: options.contains }),
        })
  }

  async transcriptAggregates(
    bbox: BBox,
    options: SpatialDataTranscriptAggregateOptions,
  ): Promise<TranscriptAggregateResult> {
    const layer = await this.pointsLoad.wait(options.signal)

    if (layer === null) {
      throw new Error('The store has no points element to show as transcripts.')
    }

    const view = await this.pointsInView(layer, bbox, options.signal)

    return 'overBudget' in view
      ? {
          bins: [],
          level: { level: 0, gridSizeMicrometers: 1, gridKeys: [], transcriptCounts: [] },
          source: 'native-zarr',
          selectedFeatureNames: options.featureNames,
          sourceFile: layer.label,
          rowOverBudget: view.overBudget,
        }
      : spatialDataPointsDensity(view.points, bbox, {
          featureNames: options.featureNames,
          maxBins: options.maxBins ?? DEFAULT_TRANSCRIPT_MAX_BINS,
          sourceFile: layer.label,
        })
  }

  // The points read whole, or the row groups the box touches when they hold
  // no more than the row limit.
  private async pointsInView(
    layer: PointsLayer,
    bbox: BBox,
    signal: AbortSignal | undefined,
  ): Promise<PointsInView> {
    if (layer.kind === 'whole') {
      return { points: layer.points }
    }

    const view = rowGroupsInView(layer.placed, bbox)

    if (view.rows > this.pointsRowLimit) {
      return {
        overBudget: {
          rowCount: view.rows,
          rowGroupCount: view.rowGroups.length,
          rowLimit: this.pointsRowLimit,
          sourceFile: layer.label,
        },
      }
    }

    return { points: await layer.cache.points(view.rowGroups, signal) }
  }

  imageUrl(): Promise<string | null> {
    return this.state().then(({ view }) =>
      view.image === undefined ? null : this.elementUrl(view.image.element.path),
    )
  }

  private async tableOrNull(): Promise<AnnDataH5adDataset | null> {
    return (await this.state()).table
  }

  private state(): Promise<SpatialDataState> {
    if (this.statePromise === null) {
      this.statePromise = this.readState().catch((error: unknown) => {
        this.statePromise = null
        throw error
      })
    }

    return this.statePromise
  }

  private async readState(): Promise<SpatialDataState> {
    this.onProgress?.('SpatialData metadata loading')
    const { store, zarrFormat, zip } = await openSpatialDataStore(
      this.url,
      this.storeFetcher === undefined ? {} : { fetcher: this.storeFetcher },
    )
    const catalog = await readSpatialDataCatalog(store, zarrFormat)
    const view = selectSpatialDataView(catalog, {
      ...(this.selection.table === undefined ? {} : { table: this.selection.table }),
      ...(this.selection.coordinateSystem === undefined
        ? {}
        : { coordinateSystem: this.selection.coordinateSystem }),
      ...(this.selection.image === undefined ? {} : { image: this.selection.image }),
      ...(this.selection.cellShapes === undefined
        ? {}
        : { cellShapes: this.selection.cellShapes }),
    })
    const staticUnits =
      (this.selection.micrometersPerUnit === undefined
        ? null
        : overrideSpatialDataUnits(this.selection.micrometersPerUnit)) ??
      declaredSpatialDataUnits(
        catalog.elements
          .filter((element) => element.kind !== 'tables')
          .map((element) => element.attrs),
        view.coordinateSystem,
      )
    this.onProgress?.(
      `SpatialData metadata loaded: ${catalog.elements.length.toLocaleString()} elements, coordinate system ${view.coordinateSystem}`,
    )
    const tableInfo = view.table
    const table =
      tableInfo === undefined
        ? null
        : new AnnDataH5adDataset({
            url: `${this.url}#${tableInfo.path}`,
            fetcher: this.fetcher,
            ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
            zarrSource: {
              store,
              zarrFormat,
              path: tableInfo.path,
              nodes: catalog.nodes,
              label: `SpatialData table ${tableInfo.name}`,
              resolveCoordinates: (obs, signal) =>
                this.resolveTableCoordinates(view, obs, signal),
              describeError: (error) =>
                this.describeTableError(store, tableInfo.path, error),
              onReady: () => this.reportMissingTableChunks(store, tableInfo.path),
            },
          })

    return {
      store,
      zarrFormat,
      ...(zip === undefined ? {} : { zip }),
      catalog,
      view,
      table,
      staticUnits,
    }
  }

  // Units known before the table's rows are placed: the override or declared
  // axis units, else the pixel size a spatialdata-io Xenium table keeps. The
  // image opens with them, so it need not wait for the region shapes.
  private presetUnits(): Promise<SpatialDataUnits | null> {
    if (this.presetUnitsPromise === null) {
      this.presetUnitsPromise = this.readPresetUnits().catch((error: unknown) => {
        this.presetUnitsPromise = null
        throw error
      })
    }

    return this.presetUnitsPromise
  }

  private async readPresetUnits(): Promise<SpatialDataUnits | null> {
    const { store, catalog, view, staticUnits } = await this.state()
    const table = view.table
    const morphology = view.images.find((entry) =>
      XENIUM_MORPHOLOGY_IMAGES.includes(entry.element.name),
    )
    const path = table === undefined ? '' : `${table.path}/uns/xenium/pixel_size`

    if (
      staticUnits !== null ||
      table === undefined ||
      morphology === undefined ||
      !catalog.nodes.some((node) => node.kind === 'array' && node.path === path)
    ) {
      return staticUnits
    }

    const pixelSize = await readNumericScalar(store, path).catch((error: unknown) => {
      this.onProgress?.(
        `SpatialData table ${table.name}: ${path} unreadable, estimating units instead. ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return null
    })

    return pixelSize === null
      ? null
      : xeniumPixelSizeUnits(pixelSize, affineScale(morphology.affine), table.name)
  }

  private describeTableError(
    store: SpatialDataStore,
    tablePath: string,
    error: unknown,
  ): unknown {
    const missing = missingChunksUnder(store, tablePath)

    return missing.length === 0 || error instanceof ZarrChunkUnavailableError
      ? error
      : new SpatialDataIncompleteStoreError(this.url, missing, error)
  }

  // Absent numeric chunks read as zeros; flag them so silently empty columns
  // or coordinates are visible in the log.
  private reportMissingTableChunks(store: SpatialDataStore, tablePath: string): void {
    const missing = missingChunksUnder(store, tablePath)

    if (missing.length > 0) {
      this.onProgress?.(
        `SpatialData table read missing chunks as fill values; the store may be incomplete: ${describeMissingChunks(missing)}`,
      )
    }
  }

  private async resolveTableCoordinates(
    view: SpatialDataView,
    obs: AnnDataObsAccess,
    signal: AbortSignal | undefined,
  ): Promise<readonly DataPoint[] | null> {
    const table = view.table

    if (
      table === undefined ||
      (view.regionShapes.length === 0 && view.regionLabels.length === 0)
    ) {
      // The table does not annotate an element placed in this coordinate
      // system; fall back to raw obsm coordinates.
      this.resolvedUnits = (await this.presetUnits()) ?? UNKNOWN_SPATIALDATA_UNITS
      return null
    }

    const [staticUnits, instances, regions, obsmPoints, shapesByRegion] =
      await Promise.all([
        this.presetUnits(),
        table.instanceKey === undefined
          ? Promise.resolve(null)
          : obs.readObsInstanceIds(table.instanceKey),
        table.regionKey === undefined
          ? Promise.resolve(null)
          : obs.readObsColumn(table.regionKey).catch((error: unknown) => {
              // A single-region table does not need its region column.
              if (
                table.regions.length !== 1 ||
                !(error instanceof ZarrChunkUnavailableError)
              ) {
                throw error
              }

              this.onProgress?.(
                `SpatialData table ${table.name}: region column unreadable, using ${table.regions[0] ?? ''}. ${error.message}`,
              )
              return null
            }),
        view.regionLabels.length > 0 ? obs.readObsmPoints() : Promise.resolve(null),
        this.loadRegionShapes(view.regionShapes, signal),
      ])
    const labelValues =
      view.regionLabels.length > 0
        ? await readLabelValues(obs, instances, table.instanceKey)
        : null
    // Without obsm coordinates, rows sit at their labels' centroids.
    const centroidsByRegion =
      view.regionLabels.length > 0 && obsmPoints === null
        ? await this.labelCentroids(view.regionLabels, signal)
        : null
    const defaultRegion = table.regions.length === 1 ? table.regions[0] : undefined
    const labelAffines = new Map(
      view.regionLabels.map((entry) => [entry.element.name, entry.affine]),
    )
    const labelRowsByRegion = new Map<string, Map<number, number>>()
    const placements: RawPlacement[] = []
    // Element coordinates of the rows placed in labels regions.
    const labelPoints: ({ readonly x: number; readonly y: number } | undefined)[] = []

    obs.cellIds.forEach((cellId, row) => {
      const instanceId =
        instances === null ? cellId : instanceIdString(instances[row] ?? null)
      const regionValue = regions?.[row]
      const region = typeof regionValue === 'string' ? regionValue : defaultRegion
      const regionShapes =
        region === undefined
          ? undefined
          : shapesByRegion.get(view.shapesForRegion.get(region) ?? region)
      const index =
        instanceId === null || regionShapes === undefined
          ? -1
          : regionShapes.lookup.indexOf(instanceId)

      if (regionShapes !== undefined && index >= 0) {
        regionShapes.cellIds[index] = cellId
        placements.push({ kind: 'shape', shapes: regionShapes.shapes, index })
        return
      }

      const labelAffine = region === undefined ? undefined : labelAffines.get(region)

      if (labelAffine === undefined || region === undefined) {
        placements.push(null)
        return
      }

      const label = labelValues?.[row]

      if (label !== undefined && label !== null) {
        const rows = labelRowsByRegion.get(region) ?? new Map<number, number>()
        rows.set(label, row)
        labelRowsByRegion.set(region, rows)
      }

      const centroids = centroidsByRegion?.get(region)
      const point =
        obsmPoints?.[row] ??
        (label === undefined || label === null || centroids === undefined
          ? undefined
          : labelCentroid(centroids, label))
      labelPoints[row] = point
      placements.push(
        point === undefined
          ? null
          : { kind: 'point', ...applyAffine(labelAffine, point.x, point.y) },
      )
    })

    for (const [region, rows] of labelRowsByRegion) {
      this.labelCellIdsByRegion.set(
        region,
        new Map(
          Array.from(rows, ([label, row]) => [label, obs.cellIds[row] ?? String(row)]),
        ),
      )
    }

    const units =
      staticUnits ??
      (await this.estimateUnits({
        view,
        obs,
        placements,
        shapesByRegion,
        labelPoints,
        labelRowsByRegion,
      })) ??
      UNKNOWN_SPATIALDATA_UNITS
    this.resolvedUnits = units
    const scale = units.micrometersPerUnit
    const coordinates: DataPoint[] = placements.map((placement) => {
      if (placement === null) {
        return UNPLACED_POINT
      }

      if (placement.kind === 'point') {
        return dataPoint(placement.x * scale, placement.y * scale)
      }

      const { centroids } = placement.shapes
      return dataPoint(
        (centroids[placement.index * 2] ?? Number.NaN) * scale,
        (centroids[placement.index * 2 + 1] ?? Number.NaN) * scale,
      )
    })
    this.regionShapes = shapesByRegion
    this.regionRows = { cellIds: obs.cellIds, placements, scale }
    this.regionShapesArePolygons =
      placements.some((placement) => placement?.kind === 'shape') &&
      placements.every(
        (placement) =>
          placement?.kind !== 'shape' ||
          placement.shapes.kinds[placement.index] === SHAPE_POLYGON,
      )
    const placedRows = coordinates.filter((point) => Number.isFinite(point.x)).length
    this.onProgress?.(
      `SpatialData placed ${placedRows.toLocaleString()} of ${coordinates.length.toLocaleString()} table rows in ${view.coordinateSystem}`,
    )
    this.onProgress?.(`SpatialData units: ${formatSpatialDataUnits(units)}`)

    if (placedRows === 0) {
      const placedBy = [...view.regionShapes, ...view.regionLabels]
        .map((entry) => entry.element.name)
        .join(', ')
      throw new Error(
        `SpatialData table ${table.name} rows did not match any ${placedBy} instances in coordinate system ${view.coordinateSystem}.`,
      )
    }

    return coordinates
  }

  private async estimateUnits(context: {
    readonly view: SpatialDataView
    readonly obs: AnnDataObsAccess
    readonly placements: readonly RawPlacement[]
    readonly shapesByRegion: ReadonlyMap<string, RegionShapes>
    // Element coordinates of rows placed in labels regions, by row.
    readonly labelPoints: readonly (
      { readonly x: number; readonly y: number } | undefined
    )[]
    readonly labelRowsByRegion: ReadonlyMap<string, ReadonlyMap<number, number>>
  }): Promise<SpatialDataUnits | null> {
    const { view, obs, placements } = context

    for (const entry of view.regionShapes) {
      const areas = context.shapesByRegion.get(entry.element.name)?.shapes.areas
      const estimate = estimateUnitsFromVisiumHdBins(
        entry.element.name,
        Array.from(areas?.subarray(0, 2_000) ?? []),
      )

      if (estimate !== null) {
        return estimate
      }
    }

    const areaColumn = AREA_COLUMNS.find((name) => obs.columnNames.includes(name))
    const areas = areaColumn === undefined ? null : await obs.readObsColumn(areaColumn)

    if (areaColumn !== undefined && areas !== null) {
      const polygonPairs = placements.flatMap((placement, row) =>
        placement?.kind === 'shape' &&
        placement.shapes.kinds[placement.index] === SHAPE_POLYGON
          ? [
              {
                micrometersSquared: numericOrNaN(areas[row]),
                unitsSquared: placement.shapes.areas[placement.index] ?? Number.NaN,
              },
            ]
          : [],
      )
      const fromPolygons = estimateUnitsFromAreas(
        polygonPairs,
        `${areaColumn} vs segmentation polygons`,
      )

      if (fromPolygons !== null) {
        return fromPolygons
      }

      for (const entry of view.regionLabels) {
        const rows = context.labelRowsByRegion.get(entry.element.name)

        if (rows === undefined || rows.size === 0) {
          continue
        }

        const pairs = await this.labelAreaPairs(entry, rows, context.labelPoints, areas)
        const fromLabels = estimateUnitsFromAreas(
          pairs,
          `${areaColumn} vs ${entry.element.name} label pixels`,
        )

        if (fromLabels !== null) {
          return fromLabels
        }
      }
    }

    if (obs.columnNames.includes('array_row') && obs.columnNames.includes('array_col')) {
      const centers = placements.flatMap((placement) =>
        placement?.kind === 'shape' &&
        placement.shapes.kinds[placement.index] === SHAPE_CIRCLE
          ? [
              {
                x: placement.shapes.centroids[placement.index * 2] ?? Number.NaN,
                y: placement.shapes.centroids[placement.index * 2 + 1] ?? Number.NaN,
              },
            ]
          : [],
      )
      return estimateUnitsFromVisiumSpots(centers)
    }

    return null
  }

  // Pixel counts of labels in the chunk holding most rows, paired with the
  // rows' areas in µm². Cells cut by the chunk edge are outliers that the
  // median ignores.
  private async labelAreaPairs(
    entry: SpatialDataPlacedElement,
    rowsByLabel: ReadonlyMap<number, number>,
    points: readonly ({ readonly x: number; readonly y: number } | undefined)[],
    areas: readonly (string | number | null)[],
  ): Promise<
    readonly { readonly micrometersSquared: number; readonly unitsSquared: number }[]
  > {
    const reader = await this.labelsReader(entry)
    const counts = new Map<string, { col: number; row: number; count: number }>()

    for (const point of points) {
      const chunk = point === undefined ? null : reader.chunkAtElementPoint(0, point)

      if (chunk === null) {
        continue
      }

      const key = `${chunk.col.toString()}/${chunk.row.toString()}`
      const entryCount = counts.get(key) ?? { ...chunk, count: 0 }
      entryCount.count += 1
      counts.set(key, entryCount)
    }

    const busiest = Array.from(counts.values()).sort(
      (left, right) => right.count - left.count,
    )[0]

    if (busiest === undefined) {
      return []
    }

    this.onProgress?.(`SpatialData labels ${entry.element.name}: measuring cell areas`)
    const trace = await reader.trace(0, busiest.col, busiest.row)
    const pixelArea = reader.pixelArea(0)

    return Array.from(trace.labels, (label, index) => {
      const row = rowsByLabel.get(label)
      const count = trace.pixelCounts[index] ?? 0
      return {
        micrometersSquared: row === undefined ? Number.NaN : numericOrNaN(areas[row]),
        unitsSquared: count * pixelArea,
      }
    })
  }

  private async loadRegionShapes(
    regions: readonly SpatialDataPlacedElement[],
    signal: AbortSignal | undefined,
  ): Promise<ReadonlyMap<string, RegionShapes>> {
    const entries = await Promise.all(
      regions.map(async (entry) => {
        const shapes = await this.readElementShapes(entry, entry.affine, signal)
        const regionShapes: RegionShapes = {
          shapes,
          lookup: new ShapeLookup(shapes.ids),
          cellIds: new Array<string | undefined>(shapes.ids.length),
        }
        return [entry.element.name, regionShapes] as const
      }),
    )

    return new Map(entries)
  }

  private async readElementShapes(
    entry: SpatialDataPlacedElement,
    affine: Affine2D,
    signal?: AbortSignal,
  ): Promise<SpatialDataShapes> {
    this.onProgress?.(`SpatialData shapes ${entry.element.name} loading`)
    const path = `${entry.element.path}/shapes.parquet`
    const { zip } = await this.state()
    const file = zip?.file(path)

    if (file === null) {
      throw new Error(
        `SpatialData shapes ${entry.element.name}: ${path} is missing from the zip.`,
      )
    }

    const shapes = await this.readShapes({
      url: this.elementUrl(path),
      ...(file === undefined ? {} : { file }),
      affine,
      ...(this.storeFetcher === undefined ? {} : { fetcher: this.storeFetcher }),
      ...(signal === undefined ? {} : { signal }),
    })
    this.onProgress?.(
      `SpatialData shapes ${entry.element.name} ready: ${shapes.ids.length.toLocaleString()} geometries`,
    )
    return shapes
  }

  // Each labels region's label centroids, for a table without obsm
  // coordinates (spatialDataLabelCentroids.ts).
  private async labelCentroids(
    regions: readonly SpatialDataPlacedElement[],
    signal: AbortSignal | undefined,
  ): Promise<ReadonlyMap<string, LabelCentroids>> {
    const entries = await Promise.all(
      regions.map(async (entry) => {
        const reader = await this.labelsReader(entry)
        const level = labelCentroidLevel(reader.levels)
        const meta = reader.levels[level]
        const started = performance.now()
        this.onProgress?.(
          `SpatialData labels ${entry.element.name}: no obsm coordinates, reading label centroids at level ${level.toString()}${
            meta === undefined
              ? ''
              : ` (${meta.width.toLocaleString()} × ${meta.height.toLocaleString()} pixels)`
          }`,
        )
        const centroids = await readLabelCentroids(
          reader,
          signal === undefined ? {} : { signal },
        )
        this.onProgress?.(
          `SpatialData labels ${entry.element.name}: ${centroids.indexOf.size.toLocaleString()} label centroids from ${centroids.chunks.toLocaleString()} chunks in ${((performance.now() - started) / 1000).toFixed(1)} s`,
        )
        return [entry.element.name, centroids] as const
      }),
    )

    return new Map(entries)
  }

  private labelsReader(
    entry: SpatialDataPlacedElement,
  ): Promise<SpatialDataLabelsReader> {
    const existing = this.labelReaders.get(entry.element.name)

    if (existing !== undefined) {
      return existing
    }

    const promise = this.state()
      .then(({ store, zarrFormat }) =>
        this.openLabels({
          store,
          zarrFormat,
          path: entry.element.path,
          attrs: entry.element.attrs,
          affine: entry.affine,
        }),
      )
      .catch((error: unknown) => {
        this.labelReaders.delete(entry.element.name)
        throw error
      })
    this.labelReaders.set(entry.element.name, promise)
    return promise
  }

  private async labelElements(
    entry: SpatialDataPlacedElement,
    bbox: BBox,
    plane: ImagePyramidPlane,
  ): Promise<readonly SpatialElement[]> {
    const cellIds = this.labelCellIdsByRegion.get(entry.element.name)

    if (cellIds === undefined || cellIds.size === 0) {
      return []
    }

    const [{ micrometersPerUnit: scale }, reader] = await Promise.all([
      this.units(),
      this.labelsReader(entry),
    ])
    const outlines = await reader.outlines(
      {
        minX: bbox.minX / scale,
        maxX: bbox.maxX / scale,
        minY: bbox.minY / scale,
        maxY: bbox.maxY / scale,
      },
      {
        maxPixels: LABEL_OUTLINE_MAX_PIXELS,
        include: (label) => cellIds.has(label),
        plane,
      },
    )

    return outlines.flatMap((outline) => {
      const cached = this.labelElementsByRing.get(outline.ring)

      if (cached !== undefined) {
        return [cached]
      }

      const cellId = cellIds.get(outline.label)

      if (cellId === undefined) {
        return []
      }

      const ring: DataPoint[] = []

      for (let index = 0; index < outline.ring.length; index += 2) {
        ring.push(
          dataPoint(
            (outline.ring[index] ?? 0) * scale,
            (outline.ring[index + 1] ?? 0) * scale,
          ),
        )
      }

      const element: SpatialElement = {
        id: cellId,
        geometry: { kind: 'polygon', rings: [ring] },
      }
      this.labelElementsByRing.set(outline.ring, element)
      return [element]
    })
  }

  private async boundarySource(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<BoundarySource | null> {
    const { view, table } = await this.state()

    if (
      table === null ||
      (view.regionShapes.length === 0 && view.regionLabels.length === 0)
    ) {
      return null
    }

    // Placing the table's rows records which labels and shapes they use.
    await table.cellIds(options)

    if (view.regionShapes.length === 0) {
      const entries = view.regionLabels.filter(
        (candidate) =>
          (this.labelCellIdsByRegion.get(candidate.element.name)?.size ?? 0) > 0,
      )
      return entries.length === 0 ? null : { kind: 'labels', entries }
    }

    // Region circles (for example Xenium cell_circles) are replaced by a
    // polygon companion that shares their index when one is available.
    const entry =
      this.regionShapesArePolygons || view.boundaryCandidates.length === 0
        ? view.regionShapes[0]
        : (view.boundaryCandidates[0] ?? view.regionShapes[0])

    return entry === undefined ? null : { kind: 'shapes', entries: [entry] }
  }

  private boundaryIndex(): Promise<BoundaryIndex> {
    if (this.boundaryIndexPromise === null) {
      this.boundaryIndexPromise = this.readBoundaryIndex().catch((error: unknown) => {
        this.boundaryIndexPromise = null
        throw error
      })
    }

    return this.boundaryIndexPromise
  }

  private async readBoundaryIndex(): Promise<BoundaryIndex> {
    const { view } = await this.state()
    const source = await this.boundarySource()

    if (source?.kind !== 'shapes') {
      return boundaryIndexOf([], [], [], [])
    }

    const [boundary] = source.entries

    if (view.regionShapes.some((entry) => entry.element === boundary.element)) {
      return this.regionBoundaryIndex()
    }

    const { micrometersPerUnit } = await this.units()
    const companion = await this.readElementShapes(
      boundary,
      scaleAffine(boundary.affine, micrometersPerUnit),
    )

    // Fall back to region geometry when the companion does not share the
    // region index.
    return this.companionBoundaryIndex(companion) ?? this.regionBoundaryIndex()
  }

  private nucleusLabels(): Promise<NucleusLabelsLayer> {
    this.nucleusLabelsPromise ??= this.openNucleusLabels().catch((error: unknown) => {
      this.nucleusLabelsPromise = null
      throw error
    })

    return this.nucleusLabelsPromise
  }

  // The nucleus labels, linked to the table's cells where a cell labels region
  // shares their pixel grid. Otherwise the activity log says why they have no
  // cell link, and they are drawn as outlines without one.
  private async openNucleusLabels(): Promise<NucleusLabelsLayer> {
    const { view, table } = await this.state()
    const entry = view.nucleusLabelCandidates[0]

    if (entry === undefined) {
      throw new Error('SpatialData store has no nucleus labels element.')
    }

    const name = entry.element.name
    // Placing the table's rows records which labels are which cells.
    await table?.cellIds()
    const [{ micrometersPerUnit }, reader] = await Promise.all([
      this.units(),
      this.labelsReader(entry),
    ])
    let cells: NucleusLabelCells | undefined
    let linkedThrough = ''
    let unlinked =
      view.table === undefined
        ? 'the store has no table'
        : `table ${view.table.name} annotates no labels element`

    for (const region of view.regionLabels) {
      const cellIds = this.labelCellIdsByRegion.get(region.element.name)

      if (cellIds === undefined || cellIds.size === 0) {
        continue
      }

      const regionReader = await this.labelsReader(region)

      if (sameLabelGrid(reader, regionReader)) {
        cells = { reader: regionReader, cellIds }
        linkedThrough = region.element.name
        break
      }

      unlinked = `its pixel grid differs from that of the cell labels ${region.element.name}, so they cannot be compared pixel by pixel`
    }

    this.onProgress?.(
      cells === undefined
        ? `SpatialData labels ${name}: not linked to table cells (${unlinked}); drawing every nucleus without a cell link`
        : `SpatialData labels ${name}: nuclei are linked to cells by the cell label ${linkedThrough} under their pixels`,
    )

    return new NucleusLabelsLayer({
      name,
      reader,
      micrometersPerUnit,
      cells,
      onProgress: this.onProgress,
    })
  }

  private nucleusIndex(): Promise<BoundaryIndex> {
    if (this.nucleusIndexPromise === null) {
      this.nucleusIndexPromise = this.readNucleusIndex().catch((error: unknown) => {
        this.nucleusIndexPromise = null
        throw error
      })
    }

    return this.nucleusIndexPromise
  }

  // Nuclei are matched to table rows through the region shapes that share
  // their index or, without region shapes, by the table's cell ids. A cell's first nucleus keeps
  // its id and later ones get `<id>#nucleus-N`, as on Xenium. Nuclei that
  // match no row are left out, unless none match.
  private async readNucleusIndex(): Promise<BoundaryIndex> {
    const { view, table } = await this.state()
    const entry = view.nucleusCandidates[0]

    if (entry === undefined) {
      return boundaryIndexOf([], [], [], [])
    }

    const tableCellIds = table === null ? [] : await table.cellIds()
    const { micrometersPerUnit } = await this.units()
    const shapes = await this.readElementShapes(
      entry,
      scaleAffine(entry.affine, micrometersPerUnit),
    )
    const regions = Array.from(this.regionShapes.values())
    const tableLookup = new ShapeLookup(tableCellIds)
    const nucleusCounts = new Map<string, number>()
    const ids: string[] = []
    const cellIds: string[] = []
    const shapeIndexes: number[] = []

    regions.forEach((region) => {
      region.lookup.rewind()
    })
    // Without region shapes (a labels region, or none) a nucleus id is
    // looked up among the table's cell ids.
    const cellIdOf = (instanceId: string): string | undefined => {
      if (regions.length === 0) {
        return tableLookup.indexOf(instanceId) >= 0 ? instanceId : undefined
      }

      for (const region of regions) {
        const cellId = region.cellIds[region.lookup.indexOf(instanceId)]

        if (cellId !== undefined) {
          return cellId
        }
      }

      return undefined
    }

    shapes.ids.forEach((instanceId, index) => {
      const cellId = cellIdOf(instanceId)

      if (cellId === undefined) {
        return
      }

      const count = (nucleusCounts.get(cellId) ?? 0) + 1
      nucleusCounts.set(cellId, count)
      ids.push(count === 1 ? cellId : `${cellId}#nucleus-${count.toString()}`)
      cellIds.push(cellId)
      shapeIndexes.push(index)
    })

    if (ids.length === 0 && shapes.ids.length > 0) {
      this.onProgress?.(
        `SpatialData shapes ${entry.element.name}: no nucleus matches a row of table ${view.table?.name ?? ''}; drawing every nucleus`,
      )
      return boundaryIndexOf(
        shapes.ids.map((id) => `${entry.element.name}#${id}`),
        [{ shapes, scale: 1 }],
        shapes.ids.map(() => 0),
        shapes.ids.map((_id, index) => index),
      )
    }

    this.onProgress?.(
      `SpatialData shapes ${entry.element.name}: ${ids.length.toLocaleString()} of ${shapes.ids.length.toLocaleString()} nuclei match table rows`,
    )
    return {
      ...boundaryIndexOf(
        ids,
        [{ shapes, scale: 1 }],
        shapeIndexes.map(() => 0),
        shapeIndexes,
      ),
      cellIds,
    }
  }

  private regionBoundaryIndex(): BoundaryIndex {
    const rows = this.regionRows
    const ids: string[] = []
    const sources: ScaledShapes[] = []
    const sourceIndexes: number[] = []
    const shapeIndexes: number[] = []

    rows?.placements.forEach((placement, row) => {
      if (placement?.kind !== 'shape') {
        return
      }

      let source = sources.findIndex((entry) => entry.shapes === placement.shapes)

      if (source < 0) {
        source = sources.length
        sources.push({ shapes: placement.shapes, scale: rows.scale })
      }

      ids.push(rows.cellIds[row] ?? String(row))
      sourceIndexes.push(source)
      shapeIndexes.push(placement.index)
    })

    return boundaryIndexOf(ids, sources, sourceIndexes, shapeIndexes)
  }

  // Companion shapes (already in µm) matched to table cells through the
  // region shapes that share their index, or null when none match.
  private companionBoundaryIndex(shapes: SpatialDataShapes): BoundaryIndex | null {
    const regions = Array.from(this.regionShapes.values())
    const ids: string[] = []
    const shapeIndexes: number[] = []

    regions.forEach((region) => {
      region.lookup.rewind()
    })
    shapes.ids.forEach((instanceId, index) => {
      for (const region of regions) {
        const cellId = region.cellIds[region.lookup.indexOf(instanceId)]

        if (cellId !== undefined) {
          ids.push(cellId)
          shapeIndexes.push(index)
          return
        }
      }
    })

    return ids.length === 0
      ? null
      : boundaryIndexOf(
          ids,
          [{ shapes, scale: 1 }],
          shapeIndexes.map(() => 0),
          shapeIndexes,
        )
  }

  private imageLoader(signal?: AbortSignal): Promise<ImagePyramidLoader | null> {
    return this.imageLoad.wait(signal)
  }

  private async openImageLoader(signal: AbortSignal): Promise<ImagePyramidLoader | null> {
    const { store, view } = await this.state()
    const image = view.image

    if (image === undefined) {
      return null
    }

    const { micrometersPerUnit } = await this.units({ signal })

    return this.openImage({
      url: this.elementUrl(image.element.path),
      location: zarr.root(store).resolve(image.element.path),
      transform: planarTransformFromAffine(scaleAffine(image.affine, micrometersPerUnit)),
      signal,
    })
  }

  private async readPointsLayer(signal: AbortSignal): Promise<PointsLayer | null> {
    const { view } = await this.state()
    const entry = view.points

    if (entry === undefined) {
      return null
    }

    const label = entry.element.path
    const layout = spatialDataPointsLayout(entry.element.attrs, label)
    const [{ micrometersPerUnit }, parts] = await Promise.all([
      this.units({ signal }),
      this.pointsParts(entry, signal),
    ])
    const affine = scaleAffine(entry.affine, micrometersPerUnit)
    const fetcher = this.storeFetcher === undefined ? {} : { fetcher: this.storeFetcher }
    let points: SpatialDataPoints

    try {
      points = await this.readPoints({
        label,
        parts,
        layout,
        affine,
        rowLimit: this.pointsRowLimit,
        ...fetcher,
        signal,
      })
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'SpatialDataPointsLimitError') {
        throw error
      }

      // Too many to read whole: read every footer, and each view's row
      // groups by the x and y ranges they record.
      const survey = await this.surveyPoints({ label, parts, layout, ...fetcher, signal })
      const unbounded = survey.rowGroups.filter((group) => group.bounds === null).length

      if (unbounded > 0) {
        throw new Error(
          `${label} has ${survey.rows.toLocaleString()} points, more than the ${this.pointsRowLimit.toLocaleString()} read whole, and ${unbounded.toLocaleString()} of its ${survey.rowGroups.length.toLocaleString()} row groups record no x and y range, so they cannot be read by view.`,
          { cause: error },
        )
      }

      const placed = placeRowGroups(survey, affine)

      return {
        kind: 'row-groups',
        label,
        placed,
        gridCounts: rowGroupGridCounts(placed),
        cache: new RowGroupPointsCache(
          (rowGroups, readSignal) =>
            this.readPointRowGroups({
              label,
              parts,
              layout,
              affine,
              footers: survey.footers,
              rowGroups,
              ...fetcher,
              signal: readSignal,
            }),
          this.pointsRowLimit,
        ),
      }
    }

    return {
      kind: 'whole',
      label,
      points,
      gridCounts: spatialDataPointsGridCounts(points),
    }
  }

  // The Parquet files of a points element. spatialdata writes it with Dask,
  // as a folder `points.parquet` of parts named part.0.parquet, part.1.parquet
  // and on. They are found in a zip's directory, in the host's folder listing,
  // or, on hosts that list no folders, by asking for those names in turn until
  // one is missing; a single `points.parquet` file is read when there are no
  // parts.
  private async pointsParts(
    entry: SpatialDataPlacedElement,
    signal: AbortSignal,
  ): Promise<readonly SpatialDataPointsPart[]> {
    const folder = `${entry.element.path}/points.parquet`
    const { zip } = await this.state()

    if (zip !== undefined) {
      const prefix = `${folder}/`
      const paths = sortedParts(
        zip
          .paths()
          .filter((path) => path.startsWith(prefix))
          .map((path) => path.slice(prefix.length)),
      ).map((name) => `${prefix}${name}`)
      const files = (paths.length === 0 ? [folder] : paths).flatMap((path) => {
        const file = zip.file(path)
        return file === null ? [] : [{ url: this.elementUrl(path), file }]
      })

      if (files.length === 0) {
        throw new Error(
          `SpatialData points ${entry.element.name}: ${folder} is missing from the zip.`,
        )
      }

      return files
    }

    const listed = await createZarrFolderLister(this.url, this.storeFetcher).list(folder)
    throwIfAborted(signal)
    const listedParts = sortedParts(listed?.files.map((file) => file.name) ?? [])

    if (listed !== null && listedParts.length > 0) {
      const sizes = new Map(listed.files.map((file) => [file.name, file.size]))

      return listedParts.map((name) => {
        const size = sizes.get(name)
        return {
          url: this.elementUrl(`${folder}/${name}`),
          ...(size === undefined ? {} : { byteLength: size }),
        }
      })
    }

    const parts: SpatialDataPointsPart[] = []

    for (let first = 0; ; first += POINTS_PART_PROBE_CONCURRENCY) {
      const probed = await Promise.all(
        Array.from({ length: POINTS_PART_PROBE_CONCURRENCY }, (_, offset) =>
          this.probePointsFile(`${folder}/part.${first + offset}.parquet`, signal),
        ),
      )
      const missing = probed.findIndex((part) => part === null)
      parts.push(
        ...probed
          .slice(0, missing < 0 ? probed.length : missing)
          .filter((part): part is SpatialDataPointsPart => part !== null),
      )

      if (missing >= 0) {
        break
      }
    }

    if (parts.length > 0) {
      return parts
    }

    const single = await this.probePointsFile(folder, signal)

    if (single === null) {
      throw new Error(
        `SpatialData points ${entry.element.name}: neither ${folder}/part.0.parquet nor ${folder} could be read.`,
      )
    }

    return [single]
  }

  // The file with its size, or null when the host does not serve it: a
  // bucket that denies listing answers 403 for a missing key, and a host
  // without CORS headers on errors fails the request.
  private async probePointsFile(
    path: string,
    signal: AbortSignal,
  ): Promise<SpatialDataPointsPart | null> {
    const url = this.elementUrl(path)
    let response: Response

    try {
      response = await fetchHead(this.fetcher, url, { signal })
    } catch (cause) {
      if (signal.aborted) {
        throw cause
      }

      return null
    }

    if (!response.ok) {
      return null
    }

    const size = Number(response.headers.get('Content-Length') ?? Number.NaN)
    return Number.isFinite(size) && size > 0 ? { url, byteLength: size } : { url }
  }

  private elementUrl(path: string): string {
    return datasetFileUrl(this.url, path)
  }
}

const UNPLACED_POINT: DataPoint = {
  x: Number.NaN as DataPoint['x'],
  y: Number.NaN as DataPoint['y'],
}

// A URL as the custom layer form normalizes it, without the trailing slash
// a group's address may be written with.
function comparableUrl(url: string): string {
  let normalized = url.trim()

  try {
    normalized = new URL(normalized).toString()
  } catch {
    // Compared as written.
  }

  return normalized.replace(/\/+$/, '')
}

// The Parquet parts among a folder's file names: names that start with `.`
// or `_` (Dask's _metadata) are not parts. Numbers sort as numbers, so
// part.2 comes before part.10.
function sortedParts(names: readonly string[]): readonly string[] {
  return names
    .filter(
      (name) =>
        !name.includes('/') &&
        !name.startsWith('.') &&
        !name.startsWith('_') &&
        isParquetFileName(name),
    )
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
}

function dataPoint(x: number, y: number): DataPoint {
  return Number.isFinite(x) && Number.isFinite(y)
    ? { x: micrometers(x), y: micrometers(y) }
    : UNPLACED_POINT
}

function missingChunksUnder(store: SpatialDataStore, path: string): readonly string[] {
  const prefix = `${path.replace(/^\/+|\/+$/g, '')}/`
  return store.missingChunkKeys().filter((key) => key.startsWith(prefix))
}

// Integer label ids per table row: the instance column when it holds the
// label values (the SpatialData convention), otherwise an integer obs column
// named like `cell_labels`.
async function readLabelValues(
  obs: AnnDataObsAccess,
  instances: readonly (string | number | bigint | null)[] | null,
  instanceKey: string | undefined,
): Promise<readonly (number | null)[] | null> {
  const asLabels = (values: readonly (string | number | bigint | null)[] | null) => {
    if (values === null) {
      return null
    }

    const labels = values.map((value) =>
      typeof value === 'number' && Number.isInteger(value)
        ? value
        : typeof value === 'bigint' && Number.isSafeInteger(Number(value))
          ? Number(value)
          : null,
    )
    const present = labels.filter((value) => value !== null).length
    return present > values.length / 2 ? labels : null
  }
  const fromInstances = asLabels(instances)

  if (fromInstances !== null) {
    return fromInstances
  }

  const candidates = obs.columnNames
    .filter((name) => name !== instanceKey && LABEL_COLUMN_PATTERN.test(name))
    .sort((left, right) => left.length - right.length)

  for (const name of candidates) {
    const labels = asLabels(await obs.readObsColumn(name))

    if (labels !== null) {
      return labels
    }
  }

  return null
}

// A 0-d numeric array, such as an AnnData `uns` value.
async function readNumericScalar(
  store: SpatialDataStore,
  path: string,
): Promise<number | null> {
  const array = await zarr.open(zarr.root(store).resolve(path), { kind: 'array' })
  const value: unknown = await zarr.get(array)
  const first =
    typeof value === 'object' && value !== null && 'data' in value
      ? (value.data as ArrayLike<unknown>)[0]
      : value

  return typeof first === 'number'
    ? first
    : typeof first === 'bigint'
      ? Number(first)
      : null
}

function numericOrNaN(value: string | number | null | undefined): number {
  return typeof value === 'number' ? value : Number.NaN
}

function boundaryIndexOf(
  ids: readonly string[],
  sources: readonly ScaledShapes[],
  sourceIndexes: readonly number[],
  shapeIndexes: readonly number[],
): BoundaryIndex {
  const bounds = new Float64Array(ids.length * 4)

  shapeIndexes.forEach((shapeIndex, cell) => {
    const source = sources[sourceIndexes[cell] ?? 0]

    for (let corner = 0; corner < 4 && source !== undefined; corner += 1) {
      bounds[cell * 4 + corner] =
        (source.shapes.bounds[shapeIndex * 4 + corner] ?? 0) * source.scale
    }
  })

  return {
    ids,
    sources,
    sourceIndexes: Uint16Array.from(sourceIndexes),
    shapeIndexes: Uint32Array.from(shapeIndexes),
    bounds,
  }
}

// The outlines of `index` whose bounds meet `bbox`, keeping the element
// objects of outlines still in view from the previous request.
function viewportElements(
  index: BoundaryIndex,
  bbox: BBox,
  previous: ViewportElements | null,
  metadata?: SpatialElementMetadata,
): ViewportElements {
  const { bounds } = index
  const previousByCell = previous?.index === index ? previous.byCell : new Map()
  const byCell = new Map<number, SpatialElement>()

  for (let cell = 0; cell < index.ids.length; cell += 1) {
    const offset = cell * 4

    if (
      (bounds[offset] ?? 0) > bbox.maxX ||
      (bounds[offset + 1] ?? 0) > bbox.maxY ||
      (bounds[offset + 2] ?? 0) < bbox.minX ||
      (bounds[offset + 3] ?? 0) < bbox.minY
    ) {
      continue
    }

    byCell.set(cell, previousByCell.get(cell) ?? boundaryElement(index, cell, metadata))
  }

  return { index, byCell }
}

function boundaryElement(
  index: BoundaryIndex,
  cell: number,
  metadata?: SpatialElementMetadata,
): SpatialElement {
  const source = index.sources[index.sourceIndexes[cell] ?? 0]
  const cellId = index.cellIds?.[cell]
  const elementMetadata =
    cellId === undefined
      ? metadata
      : {
          ...metadata,
          segmentation: { ...(metadata?.segmentation ?? { kind: 'nucleus' }), cellId },
        }

  return {
    id: index.ids[cell] ?? String(cell),
    geometry: outlineGeometry(source, index.shapeIndexes[cell] ?? 0),
    ...(elementMetadata === undefined ? {} : { metadata: elementMetadata }),
  }
}

// The nucleus layer: nucleus shapes, which link to cells by their index, else
// a nucleus labels element, which links to cells by their pixels.
function nucleusSource(view: SpatialDataView):
  | {
      readonly kind: 'shapes' | 'labels'
      readonly entry: SpatialDataPlacedElement
    }
  | undefined {
  const shapes = view.nucleusCandidates[0]

  if (shapes !== undefined) {
    return { kind: 'shapes', entry: shapes }
  }

  const labels = view.nucleusLabelCandidates[0]
  return labels === undefined ? undefined : { kind: 'labels', entry: labels }
}

function segmentationInfo(
  kind: 'cell' | 'nucleus',
  sourceKind: 'shapes' | 'labels',
  entries: readonly SpatialDataPlacedElement[],
): SegmentationInfo {
  const names = entries.map((entry) => entry.element.name).join(', ')

  return {
    id: kind,
    kind,
    label: `${kind === 'cell' ? 'Cell' : 'Nucleus'} boundaries (${names})`,
    sourceKind: sourceKind === 'shapes' ? 'parquet' : 'zarr',
    path: entries
      .map((entry) =>
        sourceKind === 'shapes'
          ? `${entry.element.path}/shapes.parquet`
          : entry.element.path,
      )
      .join(', '),
  }
}

// A shape's outline in µm: a polygon's rings and parts, or a circle as a
// 32-segment polygon.
function outlineGeometry(
  source: ScaledShapes | undefined,
  index: number,
): ElementGeometry {
  if (source === undefined) {
    return { kind: 'polygon', rings: [[]] }
  }

  return source.shapes.kinds[index] === SHAPE_POLYGON
    ? shapePolygonGeometry(source.shapes, index, source.scale)
    : { kind: 'polygon', rings: [circlePoints(source, index)] }
}

function circlePoints({ shapes, scale }: ScaledShapes, index: number): DataPoint[] {
  const points: DataPoint[] = []
  const x = (shapes.centroids[index * 2] ?? 0) * scale
  const y = (shapes.centroids[index * 2 + 1] ?? 0) * scale
  const radius = (shapes.radii[index] ?? 0) * scale

  for (let segment = 0; segment < CIRCLE_BOUNDARY_SEGMENTS; segment += 1) {
    const angle = (2 * Math.PI * segment) / CIRCLE_BOUNDARY_SEGMENTS
    points.push(dataPoint(x + radius * Math.cos(angle), y + radius * Math.sin(angle)))
  }

  return points
}

// Finds shapes by instance id. Tables usually list rows in the order of their
// shapes, so the shape after the last one found is tried first, and the id
// index (a Map as large as the element) is built only when that misses.
class ShapeLookup {
  private next = 0
  private byId: Map<string, number> | null = null

  constructor(private readonly ids: readonly string[]) {}

  // The shape's index, or -1.
  indexOf(id: string): number {
    let index = this.ids[this.next] === id ? this.next : -1

    if (index < 0) {
      this.byId ??= indexById(this.ids)
      index = this.byId.get(id) ?? -1
    }

    if (index >= 0) {
      this.next = index + 1
    }

    return index
  }

  // Starts the next lookups from the first shape again.
  rewind(): void {
    this.next = 0
  }
}

function indexById(ids: readonly string[]): Map<string, number> {
  const byId = new Map<string, number>()
  ids.forEach((id, index) => {
    byId.set(id, index)
  })
  return byId
}

function unionBboxes(boxes: readonly BBox[]): BBox {
  if (boxes.length === 0) {
    return {
      minX: micrometers(0),
      maxX: micrometers(1),
      minY: micrometers(0),
      maxY: micrometers(1),
    }
  }

  return {
    minX: micrometers(Math.min(...boxes.map((box) => box.minX))),
    maxX: micrometers(Math.max(...boxes.map((box) => box.maxX))),
    minY: micrometers(Math.min(...boxes.map((box) => box.minY))),
    maxY: micrometers(Math.max(...boxes.map((box) => box.maxY))),
  }
}
