import type {
  BBox,
  DataPoint,
  DataVector,
  Micrometers,
  UnitsDescriptor,
} from '../data/coords'
import type { FallbackNotice } from '../data/fallbackNotice'
import type { GexResult, Selection, TranscriptScope } from '../data/gex'
import type {
  GeneExpressionStageTiming,
  GeneExpressionStageTimingHandler,
} from '../data/geneExpressionTiming'
import type { AnalysisAnnotationQueryOptions } from '../data/analysisAnnotations'
import type { Annotation } from '../data/annotation'
import type { CellId } from '../data/cellid'
import type {
  ImagePyramidLoader,
  ImagePyramidOpener,
  ImagePyramidPlane,
} from '../data/imagePyramid'

export type Platform =
  | 'xenium'
  | 'atera'
  | 'visium'
  | 'visium-hd'
  | 'merscope'
  | 'cosmx'
  | 'h5ad'
  | 'spatialdata'
  | 'image'
  // An image with cells from its imported segmentation (plan 34): a view of
  // an `image` dataset, never detected.
  | 'image-cells'
export type SpatialElementId = string

export interface SpatialGridBasis {
  readonly origin: DataPoint
  readonly rowStep: DataVector
  readonly colStep: DataVector
}

export interface SpatialGrid {
  readonly id: string
  readonly binSizeMicrometers: Micrometers
  readonly basis: SpatialGridBasis
  readonly bounds?: {
    readonly minRow: number
    readonly maxRow: number
    readonly minCol: number
    readonly maxCol: number
  }
}

export type ElementGeometry =
  | {
      readonly kind: 'polygon'
      // One polygon's rings: the outer ring, then its holes.
      readonly rings: readonly (readonly DataPoint[])[]
      // Only for a polygon with holes or several parts (a SpatialData shape),
      // and only drawn when set: every part as its rings, the outer ring
      // first and then its holes, the largest part first. `rings` is then
      // the first part.
      readonly parts?: readonly (readonly (readonly DataPoint[])[])[]
    }
  | {
      readonly kind: 'circle'
      readonly center: DataPoint
      readonly diameter: Micrometers
    }
  | { readonly kind: 'square'; readonly origin: DataPoint; readonly size: Micrometers }
  | {
      readonly kind: 'grid-cell'
      readonly gridId: string
      readonly row: number
      readonly col: number
    }

export interface SpatialElement<ElementId extends SpatialElementId = SpatialElementId> {
  readonly id: ElementId
  readonly geometry: ElementGeometry
  readonly metadata?: SpatialElementMetadata
}

export interface SpatialElementMetadata {
  readonly segmentation?: SpatialElementSegmentationMetadata
}

export interface SpatialElementSegmentationMetadata {
  readonly kind: 'cell' | 'nucleus'
  // The cell a nucleus belongs to, when the source links them.
  readonly cellId?: string
  readonly annotation?: SpatialElementSegmentationAnnotation
}

export interface SpatialElementSegmentationAnnotation {
  readonly label?: string
  readonly color?: string
  readonly fillColor?: string
  readonly lineColor?: string
}

export interface GridCellBatch<ElementId extends SpatialElementId = SpatialElementId> {
  readonly kind: 'grid-cells'
  readonly gridId: string
  readonly ids: readonly ElementId[]
  readonly rows: Int32Array
  readonly cols: Int32Array
}

export interface ElementBatch<ElementId extends SpatialElementId = SpatialElementId> {
  readonly elements: readonly SpatialElement<ElementId>[]
  readonly gridCells?: readonly GridCellBatch<ElementId>[]
  // Set when the box holds more outlines than can be drawn, so none are
  // returned until the view zooms in; `count` is how many, when known.
  readonly overLimit?: { readonly count?: number }
  // For outlines that follow the image's z plane and time point (plan
  // 28-D9), the plane they were read at, as `imagePlaneKey` names it.
  readonly plane?: string
  // Says when the outlines have fewer planes than the image, so the last is
  // shown.
  readonly planeNotice?: string
}

export interface ElementReadOptions {
  // The dataset image's plane, for label outlines that follow it.
  readonly plane?: ImagePyramidPlane
}

// For the readers whose matrix() takes them (AnnData tables, and SpatialData
// through its table).
export interface MatrixReadOptions {
  // Stops the read where the reader can, as when another cell is chosen.
  readonly signal?: AbortSignal
  // The matrix to read, a path as `expressionMatrices` lists them (an AnnData
  // layer or raw/X); /X when left out.
  readonly matrix?: string | undefined
}

export interface ChannelInfo {
  readonly id: string
  readonly index?: number
  readonly name: string
  readonly color?: readonly [number, number, number]
  readonly contrast?: {
    readonly min: number
    readonly max: number
  }
  readonly fileName?: string
  readonly purpose?: string
}

export interface SegmentationInfo {
  readonly id: string
  readonly kind: 'cell' | 'nucleus'
  readonly label: string
  readonly sourceKind: 'geojson' | 'tiff' | 'zarr' | 'npy' | 'parquet' | 'csv'
  readonly path: string
  readonly annotated?: boolean
}

export interface DatasetMeta {
  readonly platform: Platform
  readonly units: UnitsDescriptor
  readonly extent: BBox
  // The obsm key of the UMAP, t-SNE or PCA the cells are placed by, when the
  // table has no spatial coordinates or a manifest names one: lengths in it
  // have no unit. Left out for spatial coordinates.
  readonly coordinateEmbedding?: string
  // What the app offers is decided by the platform's adapter
  // (appPlatformAdapterFor); the one thing a dataset says for itself is
  // whether it has cell outlines to read.
  readonly capabilities: {
    readonly cellBoundaries: boolean
  }
  readonly channels?: readonly ChannelInfo[]
  readonly grids?: readonly SpatialGrid[]
  readonly segmentations?: readonly SegmentationInfo[]
}

export type ImageSource =
  | {
      readonly kind: 'pyramid'
      readonly loader: ImagePyramidLoader
      // Re-opens per-channel loaders (`#c=N` selection URLs or channel files)
      // with the same placement and sidecar as `loader`; defaults to the
      // generic image opener.
      readonly openChannelLoader?: ImagePyramidOpener
    }
  | {
      readonly kind: 'flat'
      readonly url: string
      readonly scaleFactor: number
      readonly size?: readonly [number, number]
    }

export interface GeneExpressionElement {
  readonly id: string
  readonly position: DataPoint
  readonly count: number
  readonly transcriptCount?: number
  readonly cellArea?: number
  readonly binSizeMicrometers?: number
  readonly nucleusCount?: number
  readonly segmentationMethod?: string
}

export interface GeneExpressionGeneCount {
  readonly gene: string
  readonly count: number
}

export type GeneExpressionPopulation = 'all' | 'expressing' | 'sampled'

export interface GeneExpressionBatch {
  readonly elements: readonly GeneExpressionElement[]
  readonly genes: readonly string[]
  // Which of the cells read `elements` lists: 'all' every one, zeros included;
  // 'expressing' only those with expression (`cellCount` is how many were
  // read); 'sampled' those with expression plus every Nth one without. A batch
  // that read no cells is 'all'.
  readonly population: GeneExpressionPopulation
  // How many cells or bins the batch was read for. Readers may leave out some
  // or all of those without expression; a z-score counts them as 0. Without
  // it, `elements` holds every cell read.
  readonly cellCount?: number
  readonly geneCounts?: readonly GeneExpressionGeneCount[]
  readonly maxCount: number
  readonly timing?: GeneExpressionBatchTiming
  // The box the viewer read the batch for (readers leave it out): a cell or
  // bin outside it was not read, so its score is not in the batch.
  readonly bbox?: BBox
}

export interface GeneExpressionBatchTiming {
  readonly viewportCellsMs: number
  readonly matrixReadMs: number
  readonly scoreCellsMs: number
  readonly totalMs: number
  readonly stageTimings?: readonly GeneExpressionStageTiming[]
  readonly stageSummary?: string
}

export interface GeneExpressionQueryOptions {
  // Most cells (or bins) to read from the box; without one, every cell in it.
  readonly limit?: number
  // Keeps every Nth cell without expression; cells with expression are always
  // kept. A reader that lists only cells with expression ('expressing') has
  // nothing to thin, so it reads every cell.
  readonly sampleStride?: number
  readonly signal?: AbortSignal
  readonly onStageTiming?: GeneExpressionStageTimingHandler
}

// A cell, spot or bin as a reader lists it.
export interface DatasetCell {
  readonly id: CellId
  readonly position: DataPoint
  readonly transcriptCount?: number
  readonly cellArea?: number
  readonly nucleusCount?: number
  readonly segmentationMethod?: string
  readonly cellFeatureMatrixRow?: number
}

// A transcript as a reader lists it.
export interface DatasetTranscript {
  readonly cellId: CellId | null
  readonly featureName: string
  readonly position: DataPoint
  readonly zLocation: number | undefined
  readonly qv: number
  readonly overlapsNucleus: boolean | undefined
  readonly isGene: boolean | undefined
}

// A cell whose outline is wanted (plan 23-H): its ID, its row in the
// dataset's overview, by which a dataset can find where it stores the
// outline, and a box around it for the reads that look by position.
export interface CellOutlineRequest {
  readonly id: string
  readonly overviewRow: number
  readonly bbox: BBox
}

// A dataset that reads the outlines of given cells at once, rather than
// those in a box. Cells it leaves out have none.
export interface CellOutlineDataset {
  cellOutlines(
    cells: readonly CellOutlineRequest[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly SpatialElement[]>
}

export function isCellOutlineDataset(dataset: unknown): dataset is CellOutlineDataset {
  return (
    typeof dataset === 'object' &&
    dataset !== null &&
    typeof (dataset as Partial<CellOutlineDataset>).cellOutlines === 'function'
  )
}

export interface SpatialDataset<ElementId extends SpatialElementId = SpatialElementId> {
  meta(): Promise<DatasetMeta>
  elements(bbox: BBox, options?: ElementReadOptions): Promise<ElementBatch<ElementId>>
  matrix(ids: readonly ElementId[]): Promise<GexResult<ElementId>>
  annotations(
    options?: AnalysisAnnotationQueryOptions,
  ): Promise<readonly Annotation<ElementId>[]>
  image(): Promise<ImageSource | null>
  // What opening the image noted, such as a pixel size it assumed, once
  // image() has answered: for an image the dataset opens before any viewer
  // asks, so that there is no one to tell at the time.
  imageNotices?(): readonly FallbackNotice[]
  // Another of the dataset's images at `url`, placed as the dataset places
  // it, for an image layer over the view; null when `url` names none of them.
  imageLayer?(
    url: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ImageSource | null>
  transcripts?(
    selection: Selection,
    scope: TranscriptScope,
    minQv: number,
  ): Promise<GexResult<ElementId>>
  // Ends the workers the dataset started, once the viewer has stopped using
  // it (see datasetCache.ts).
  dispose?(): void
}
