import { datasetFetch } from '../data/datasetFetch'
import { H5AD_MAX_FILE_BYTES, H5adRangeOnlyError } from './h5adFormat'
import { ReferenceStore } from '@zarrita/storage'
import { unversionedS3Url } from '../utils/s3Address'
import * as zarr from 'zarrita'
import {
  IcechunkRepositoryUnavailableError,
  openIcechunkRepository,
  type IcechunkRepository,
} from '../zarr/icechunkStore'
import { icechunkCompanionFileUrl } from '../zarr/icechunkUrl'
import type { AnnDataZarrWalkRequest, OpenedAnnDataZarrStore } from './annDataZarrStore'
import { storeWithSignal, ZarrChunkUnavailableError } from '../zarr/zarrStores'
import { getWholeArray } from '../zarr/zarrWholeArray'
import { isZarrZipUrl } from '../zarr/zarrZipUrl'
import {
  dataToImagePixel,
  imagePixelToData,
  micrometers,
  micrometersPerPixelY,
  type BBox,
  type DataPoint,
  type ImagePixelFrame,
} from '../data/coords'
import type { CellFeatureMatrixReadOptions, GexResult } from '../data/gex'
import {
  DEFAULT_EXPRESSION_MATRIX,
  expressionMatrixLayerName,
  isExpressionMatrixPath,
  layerExpressionMatrix,
  RAW_EXPRESSION_MATRIX,
} from '../data/expressionMatrix'
import {
  normalizeRoiSelection,
  roiSelectionContains,
  type RoiSelection,
  type RoiSelectionInput,
} from '../data/roiSelection'
import {
  openH5WorkerFile,
  openH5WorkerFileFromUrl,
  type H5WorkerFactory,
  type H5WorkerFile,
} from '../data/h5WorkerFile'
import { createAsyncLimiter } from '../utils/asyncLimiter'
import { mapWithConcurrency } from '../utils/mapWithConcurrency'
import { slug } from '../utils/slug'
import type {
  ContinuousCellMetadataTrack,
  ContinuousCellMetadataValue,
} from '../data/customAnnotations'
import type { CellMetadata } from '../data/cellMetadata'
import type { CellOverviewPoint } from '../data/hyparquetCells'
import { fetchHead } from '../data/hostResponses'
import { urlFileName } from '../data/urlFileName'
import {
  columnSlicesReadBytes,
  csrReadBytes,
  denseChunksReadBytes,
  geneValuesFromColumnSlices,
  geneValuesFromCsc,
  geneValuesFromCsr,
  geneValuesFromCsrBatches,
  geneValuesFromDense,
  geneValuesFromDenseChunks,
  type ChunkReadDenseMatrix,
  type GeneValuesRead,
  type GeneValuesReadEstimate,
  type RangeReadSparseMatrix,
} from '../data/geneValues'
import {
  H5_RANGE_UNSUPPORTED_ERROR,
  type H5FileRangeStats,
  type H5TreeGroup,
} from '../workers/h5FileMessages'
import {
  imagePlaneKey,
  type ImagePyramidLoader,
  type ImagePyramidOpener,
  type ImagePyramidPlane,
} from '../data/imagePyramid'
import type { DatasetImageCoordinates } from './datasetManifest'
import type { LabelLevelGeometry, LabelOutlineReader } from './spatialDataLabels'
import {
  AnnDataLabelPolygons,
  matchPolygonCells,
  polygonPlacementWarning,
  type PolygonCellCandidate,
} from './annDataLabelPolygons'
import {
  attachedLabelsFormat,
  isLabelSegmentationFormat,
  type LabelSegmentationFormat,
  type SegmentationFormat,
} from './segmentationSource'
import { instanceIdString, type SpatialDataShapes } from './spatialDataShapes'
import type { VectorSegmentationReader } from './vectorSegmentationWorker'
import { LABEL_OUTLINE_MAX_PIXELS } from './spatialDataLabelTrace'
import {
  analysisEmbeddingLabel,
  type AnalysisEmbedding,
  type AnalysisEmbeddingKind,
  type AnalysisEmbeddingOption,
  type AnalysisEmbeddingPoint,
} from '../data/analysisEmbeddings'
import { CsrRowSums, sumCsrRows } from '../data/csrRowSums'
import {
  float64Column,
  numericReader,
  plainNumbers,
  type NumericArrayLike,
} from '../data/numericArray'
import type {
  AnnDataMemoryColumn,
  AnnDataMemoryTable,
  AnnDataMemoryUns,
} from './annDataMemory'
import type {
  DatasetMeta,
  ElementBatch,
  ElementReadOptions,
  GeneExpressionBatch,
  GeneExpressionElement,
  ImageSource,
  MatrixReadOptions,
  SpatialDataset,
  SpatialElement,
  SpatialElementId,
  DatasetCell,
} from './spatialDataset'
import { normalizeSampleStride } from './xeniumDatasetRows'
import {
  isSectionColumnName,
  SECTION_COLUMN_NAMES,
  type AnnDataSectionColumn,
} from './annDataSections'
import {
  encodeImageArrayAsBmp,
  parseVisiumScalefactors,
  resolveVisiumUnits,
  visiumImageScalefactor,
  visiumSpotRing,
  VISIUM_SPOT_AREA_SQUARE_MICROMETERS,
  VISIUM_SPOT_DIAMETER_MICROMETERS,
  type VisiumImageKind,
  type VisiumLatticeSample,
  type VisiumScalefactors,
  type VisiumUnits,
} from './visiumFormat'
import { fetcherWithSignal, throwIfAborted } from '../utils/abort'
import { sharedLoadSlot, waitForSharedLoad, type SharedLoad } from '../utils/sharedLoad'
import {
  isIdLikeAnnotationGroup,
  type Annotation,
  type AnnotationGroupOption,
  type LoadDatasetAnnotationsOptions,
} from '../data/annotation'
import { fetchWithRetry } from '../data/fetchRetry'
import type { LoadStepReporter } from '../data/loadProgress'

export interface AnnDataH5adDatasetOptions {
  readonly url: string
  // The obsm key holding the cells' coordinates, from a dataset manifest, in
  // place of the first of H5AD_COORDINATE_KEYS the table has.
  readonly coordinateKey?: string
  readonly fetcher?: typeof fetch
  readonly onProgress?: H5adLoadProgressReporter
  // Reads AnnData from a group inside an already-open Zarr store (for example
  // a SpatialData table) instead of fetching an .h5ad file.
  readonly zarrSource?: AnnDataZarrSource
  // Builds AnnData in memory (for example from Space Ranger output) instead of
  // fetching an .h5ad file.
  readonly memorySource?: AnnDataMemorySource
  // `url` is an Icechunk repository holding AnnData, such as one written with
  // `adata.write_zarr(session.store)`, instead of an .h5ad file.
  readonly icechunk?: boolean
  // `url` is a Zarr store holding AnnData, as `adata.write_zarr` writes it,
  // instead of an .h5ad file.
  readonly zarr?: boolean
  // The .h5ad file's size, when detection's HEAD gave it, so that the read
  // does not send another.
  readonly byteLength?: number
  // Visium tissue images hosted as files next to the table. They replace
  // `uns/spatial/<library>/images`.
  readonly visiumImageUrls?: Readonly<Partial<Record<VisiumImageKind, string>>>
  // The most decoded chunk bytes one cell's all-gene profile may read from a
  // dense Zarr /X. Defaults to DENSE_ZARR_CELL_PROFILE_MAX_BYTES.
  readonly denseCellProfileMaxBytes?: number
  // An image shown under the cells, such as one a dataset collection pairs
  // with the table. Not used for a Visium table, which has its own image.
  readonly image?: AnnDataAttachedImage
  // Opens `image`; defaults to the generic image opener.
  readonly openImage?: ImagePyramidOpener
  // Opens `image.labelsUrl` when it is a label mask; defaults to the OME-Zarr
  // or TIFF label reader.
  readonly openLabels?: AnnDataLabelsOpener
  // Reads `image.labelsUrl` when it is polygons; defaults to the imported
  // segmentation reader, in a worker.
  readonly readLabelPolygons?: VectorSegmentationReader
  // Starts the H5 file worker that reads an .h5ad by range; for tests.
  readonly h5WorkerFactory?: H5WorkerFactory
  // An .h5ad read by range reads /X whole at load up to this many decoded
  // bytes, and slices it per request above. Defaults to whole for a file
  // within the 300 MiB limit, else H5AD_RANGE_MATRIX_MAX_BYTES.
  readonly rangeMatrixMaxBytes?: number
  // Reads an .h5ad only by range, never downloading it whole: a host that
  // does not answer range requests fails the read with H5adRangeOnlyError.
  // For collection previews, which read whole only files they have sized.
  readonly rangeOnly?: boolean
  // Opens the table without reading its obs columns, so it has no annotation
  // sets or metadata tracks: for a collection preview, which draws its cells
  // coloured by genes. A Visium table, placed by its obs columns, reads them.
  readonly skipObsColumns?: boolean
  // Opens one section of a file holding several, rather than the whole file:
  // `url` is the file's.
  readonly section?: AnnDataSectionSource
  // The Visium library shown, and whether spots off the tissue are placed;
  // by default the first library without them.
  readonly visiumView?: AnnDataVisiumView
}

// One section of an AnnData file holding several, such as registered serial
// sections combined in one: the rows whose obs `column` holds `value`. Its
// sections share one read of the file, by the file's own dataset.
export interface AnnDataSectionSource {
  readonly column: string
  readonly value: string
  // Opens the file's dataset and keeps it until `release` is called. The
  // opening stops when `signal` aborts, unless another caller waits on it.
  readonly holdFile: (signal: AbortSignal) => AnnDataSectionFileHold
}

export interface AnnDataSectionFileHold {
  readonly dataset: Promise<unknown>
  readonly release: () => void
}

// A value of an obs column that splits a file into sections.
export interface AnnDataSection {
  readonly value: string
  readonly cellCount: number
  // The section's depth, when all its cells share one: a numeric obs column
  // named `z` or `z_…` (`z_um`), else a third obsm `spatial` column. In the
  // units of the obsm coordinates.
  readonly z?: number
}

// What cell boundaries need from a label image's reader. Outlines come back
// in its level-0 pixels. `pixelSize` is what the file records of their size,
// which places a mask that has no image to cover.
export type AnnDataLabelsReader = Pick<
  LabelOutlineReader<LabelLevelGeometry>,
  'levels' | 'outlines'
> &
  Partial<
    Pick<
      LabelOutlineReader<LabelLevelGeometry>,
      'followsPlanes' | 'planeNotice' | 'pixelSize'
    >
  >

export type AnnDataLabelsOpener = (
  url: string,
  format: LabelSegmentationFormat,
) => Promise<AnnDataLabelsReader>

export interface AnnDataAttachedImage {
  // OME-Zarr, OME-TIFF or another image the generic opener reads. Without
  // one, only `labelsUrl` is attached.
  readonly url?: string
  // With 'image-pixels', the obsm coordinates are the image's full-resolution
  // pixels and are scaled to micrometres by its pixel size. Micrometres
  // without an image.
  readonly coordinates: DatasetImageCoordinates
  // A segmentation drawn as cell boundaries: a label mask covering the image
  // (OME-Zarr or TIFF), or polygons (Parquet, GeoJSON, WKT). Without an image,
  // polygons in micrometres, or a mask that records its own pixel size.
  readonly labelsUrl?: string
  // The labels' format; by default as the name tells, else OME-Zarr.
  readonly labelsFormat?: SegmentationFormat
  // What polygon coordinates are in; `coordinates` by default. A mask is
  // placed over the image whatever its size.
  readonly labelsCoordinates?: DatasetImageCoordinates
  // The obs column holding each cell's label value, or its polygon's ID.
  // Without it, the SpatialData instance key in `uns/spatialdata_attrs`, else
  // the obs names: label 12 outlines the cell named "12". Polygons take
  // whichever of these, or of the columns named like IDs, names most of them.
  readonly labelColumn?: string
}

// Label value -> cell id, or why a named label column gives none.
interface H5adLabelCells {
  readonly byLabel: ReadonlyMap<number, string>
  readonly error?: string
}

export type H5adLoadProgressReporter = LoadStepReporter

// Why gene reads are slow, and what would make them fast (geneReadNote).
export interface GeneReadNote {
  readonly message: string
  readonly action: string
}

// A var column the gene search can match besides the gene names.
export interface GeneSearchColumn {
  // The var key it is read from.
  readonly key: string
  // Whether it is the var index.
  readonly index: boolean
}

// The var columns the gene search can match, and the one it matches (null for
// none).
export interface GeneSearchColumns {
  readonly columns: readonly GeneSearchColumn[]
  readonly column: string | null
}

export interface AnnDataMemorySource {
  readonly label: string
  // Stops reading when `signal` aborts.
  load(
    onProgress?: H5adLoadProgressReporter,
    signal?: AbortSignal,
  ): Promise<AnnDataMemoryTable>
}

// Standard Visium layout found in `uns/spatial/<library>`. Coordinates are
// converted from full-resolution pixels to micrometres with `units`.
export interface AnnDataVisiumSummary {
  readonly libraryId: string
  readonly libraryIds: readonly string[]
  // Spots shown: the library's rows under tissue.
  readonly spotCount: number
  // The library's rows with obs `in_tissue` 0 (CELLxGENE keeps every array
  // spot); hidden unless `showOffTissue`.
  readonly offTissueSpotCount: number
  readonly showOffTissue: boolean
  readonly spotDiameterMicrometers: number
  readonly units: VisiumUnits
  readonly scalefactors: VisiumScalefactors
  readonly images: readonly VisiumImageKind[]
  // From `uns/spatial/<library>/metadata`, as scanpy copies them from the
  // Space Ranger matrix.
  readonly chemistry?: string
  readonly softwareVersion?: string
}

// Which library to show and whether to show spots off the tissue.
export interface AnnDataVisiumView {
  readonly libraryId?: string
  readonly showOffTissue?: boolean
}

export interface AnnDataZarrSource {
  readonly store: zarr.Readable
  readonly zarrFormat: 2 | 3
  readonly path: string
  readonly nodes: readonly AnnDataZarrNode[]
  readonly label?: string
  readonly resolveCoordinates?: AnnDataCoordinateResolver
  // Replaces read errors with a source-specific explanation, for example an
  // incomplete SpatialData store.
  readonly describeError?: (error: unknown) => unknown
  readonly onReady?: () => void
}

export interface AnnDataZarrNode {
  readonly path: string
  readonly kind: 'array' | 'group'
}

export interface AnnDataObsAccess {
  readonly cellIds: readonly string[]
  readonly columnNames: readonly string[]
  readObsColumn(key: string): Promise<readonly (string | number | null)[] | null>
  // As readObsColumn, but a 64-bit integer column keeps exact bigints, which
  // numbers would round above 2^53: for joining on an instance key.
  readObsInstanceIds(
    key: string,
  ): Promise<readonly (string | number | bigint | null)[] | null>
  readObsmPoints(): Promise<readonly { readonly x: number; readonly y: number }[] | null>
}

// Returns one coordinate per obs row. Rows that cannot be placed use NaN and
// are left out of spatial queries.
export type AnnDataCoordinateResolver = (
  obs: AnnDataObsAccess,
  signal?: AbortSignal,
) => Promise<readonly DataPoint[] | null>

interface H5adCache {
  readonly url: string
  readonly cellIds: readonly string[]
  readonly geneNames: readonly string[]
  readonly geneAliases: ReadonlyMap<string, string>
  readonly geneSearchColumns: GeneSearchColumns
  readonly coordinates: readonly DataPoint[]
  // The obsm key of a UMAP, t-SNE or PCA the coordinates come from, which has
  // no length unit; null for spatial coordinates (DatasetMeta).
  readonly coordinateEmbedding: string | null
  // Each row's z, in the units of its coordinates, from a third column of
  // obsm `spatial`; null for cells in a plane.
  readonly depths: Float32Array | null
  readonly root: H5GroupLike
  readonly embeddingOptions: readonly AnalysisEmbeddingOption[]
  readonly categoricalTracks: readonly H5adCategoricalTrack[]
  readonly continuousTracks: readonly H5adContinuousTrack[]
  readonly matrix: H5adMatrix
  // The file's other matrices, opened when first asked for.
  readonly layers: H5adLayers
  readonly extent: BBox
  // The Visium placement for the current view; `visiumSource` holds what any
  // view needs.
  readonly visium: H5adVisiumLayout | null
  readonly visiumSource: H5adVisiumSource | null
  // Ends the H5 file worker the arrays are read from, for a file read in one.
  readonly close?: (() => void) | undefined
  // For a section (see withSection): which of the file's rows are its rows.
  // The matrix and obsm are the file's, so they are read by the file's rows.
  readonly section?: H5adSectionRows
}

interface H5adSectionRows {
  // The file's row of each of the section's rows, ascending.
  readonly rows: Uint32Array
  // The file's cell IDs, by which obsm is read.
  readonly fileCellIds: readonly string[]
}

interface H5adCoordinateEmbedding {
  readonly embedding: AnalysisEmbedding
  // The third column of a spatial matrix; see obsmDepths.
  readonly depths: Float32Array | null
}

interface H5adVisiumSource {
  readonly libraries: readonly H5adVisiumLibrary[]
  readonly defaultLibraryId: string
  // obsm `spatial`, in full-resolution pixels.
  readonly pixels: readonly { readonly x: number; readonly y: number }[]
  // Each row's library from an obs library column; null without one.
  readonly rowLibraries: readonly (string | null)[] | null
  // That column's name, by which the table splits into its libraries.
  readonly libraryColumn: string | null
  readonly inTissue: Float64Array | null
  readonly arrayRows: Float64Array | null
  readonly arrayCols: Float64Array | null
}

interface H5adVisiumLibrary {
  readonly id: string
  readonly scalefactors: VisiumScalefactors
  readonly imagePaths: Readonly<Partial<Record<VisiumImageKind, string>>>
  readonly chemistry?: string
  readonly softwareVersion?: string
}

interface H5adVisiumLayout {
  readonly summary: Omit<AnnDataVisiumSummary, 'images'>
  // `uns/spatial/<library>/images/<kind>` datasets.
  readonly imagePaths: Readonly<Partial<Record<VisiumImageKind, string>>>
}

interface H5adCategoricalTrack {
  readonly id: string
  readonly label: string
  // For a plain string column, counted only up to DISTINCT_LABEL_COUNT_LIMIT.
  readonly categoryCount: number
  readonly values: H5adLabels
}

// A label column as it was read, read by row with `labelAt`: a categorical
// column's codes and categories, or a plain string column's strings. Neither
// is expanded into a label per row up front.
type H5adLabels =
  | {
      readonly kind: 'codes'
      readonly codes: NumericArrayLike
      readonly categories: readonly string[]
      // One `#rrggbb` per category, when the store keeps them; null for a
      // category the store gives no usable colour.
      readonly colors?: readonly (string | null)[]
    }
  | { readonly kind: 'strings'; readonly strings: readonly string[] }

interface H5adContinuousTrack {
  readonly id: string
  readonly label: string
  // As read when that is a Float64Array, else a copy: a number array per
  // column took 80 ms and more on a load of 20 columns of a million cells
  // (O15).
  readonly values: Float64Array
  readonly min: number
  readonly max: number
}

type H5adMatrix =
  | {
      readonly kind: 'dense'
      readonly values: NumericArrayLike
      readonly rows: number
      readonly cols: number
    }
  | {
      readonly kind: 'csr'
      readonly data: NumericArrayLike
      readonly indices: NumericArrayLike
      readonly indptr: NumericArrayLike
      readonly rows: number
      readonly cols: number
    }
  | {
      readonly kind: 'csc'
      readonly data: NumericArrayLike
      readonly indices: NumericArrayLike
      readonly indptr: NumericArrayLike
      readonly rows: number
      readonly cols: number
    }
  | {
      readonly kind: 'dense-zarr'
      readonly values: H5adZarrArray
      readonly rows: number
      readonly cols: number
    }
  | {
      readonly kind: 'dense-h5'
      readonly values: H5adWorkerArraySource
      readonly rows: number
      readonly cols: number
    }
  | {
      readonly kind: 'csr-lazy'
      readonly data: H5adVectorReader
      readonly indices: H5adVectorReader
      readonly indptr: NumericArrayLike
      readonly rows: number
      readonly cols: number
    }
  | {
      readonly kind: 'csc-lazy'
      readonly data: H5adVectorReader
      readonly indices: H5adVectorReader
      readonly indptr: NumericArrayLike
      readonly rows: number
      readonly cols: number
    }
  // A CSR /X held whole by the H5 file worker that reads the file (O17).
  // Rows are read as slices of its arrays, and a gene's counts and values are
  // scanned there, off the main thread.
  | {
      readonly kind: 'csr-worker'
      readonly data: H5adVectorReader
      readonly indices: H5adVectorReader
      readonly indptr: NumericArrayLike
      readonly rows: number
      readonly cols: number
      readonly file: H5WorkerFile
      readonly dataPath: string
    }

// The matrices besides /X, by path: each of /layers/<name>, then /raw/X. Each
// is opened when first read, and kept; a section shares its file's.
interface H5adLayers {
  paths(): Promise<readonly string[]>
  matrix(path: string): Promise<H5adLayerMatrix>
}

interface H5adLayerMatrix {
  readonly matrix: H5adMatrix
  // Its columns' genes: var's for /X and a layer, raw/var's for /raw/X.
  readonly geneNames: readonly string[]
  // Another name for some genes (the var index when a column names them),
  // as `geneAliases` of the table.
  readonly geneAliases: ReadonlyMap<string, string>
  readonly path: string
}

// Which matrix a read takes. `matrix` is a path (/X, /raw/X, /layers/<name>).
// `layer` names one as the Python console does: a layer's name, or "raw" for
// raw/X. Without either, /X.
export interface H5adMatrixChoice {
  readonly matrix?: string | undefined
  readonly layer?: string | undefined
}

// A 1-D numeric array read in slices when asked: a Zarr array, or a dataset of
// an .h5ad file read by range in an H5 file worker.
interface H5adVectorReader {
  // Bytes per decoded element.
  readonly itemSize: number
  slice(start: number, end: number, signal?: AbortSignal): Promise<NumericArrayLike>
}

interface H5AttributeLike {
  readonly value: unknown
}

interface H5EntityLike {
  readonly attrs?: Readonly<Record<string, H5AttributeLike>>
}

interface H5DatasetLike extends H5EntityLike {
  readonly shape: readonly number[] | null
  readonly value: unknown
  readonly source?: H5adArraySource
}

interface H5GroupLike extends H5EntityLike {
  keys(): string[]
  get(path: string): unknown
}

type H5adArraySource = H5adZarrArraySource | H5adWorkerArraySource

interface H5adZarrArraySource {
  readonly kind: 'zarr'
  readonly array: H5adZarrArray
}

// A dataset of an .h5ad file open in an H5 file worker.
interface H5adWorkerArraySource {
  readonly kind: 'h5-worker'
  readonly file: H5WorkerFile
  readonly path: string
  // Bytes per decoded element.
  readonly itemSize: number | null
}

type H5adZarrArray = zarr.Array<zarr.DataType, zarr.Readable>

const DEFAULT_H5AD_UNITS = {
  dataUnit: 'micrometer',
  imageUnit: 'pixel',
  micrometersPerPixel: micrometers(1),
  origin: 'top-left',
  imageYAxis: 'down',
} as const

const H5AD_COORDINATE_KEYS = [
  'X_spatial',
  'spatial',
  'X_umap',
  'umap',
  'X_tsne',
  'X_tSNE',
  'tsne',
  'X_pca',
] as const

// The coordinate matrices whose third column, when there is one, places
// cells in 3D. A third UMAP or PCA column is not a depth.
const H5AD_SPATIAL_KEYS: ReadonlySet<string> = new Set(['X_spatial', 'spatial'])

// An obsm key naming a UMAP, t-SNE or PCA (`X_umap`, `tsne`,
// `X_pca_harmony`), whose coordinates have no length unit. Any other key a
// table is placed by is taken as spatial.
function isUnitlessEmbeddingKey(key: string): boolean {
  return /^(x_)?(umap|tsne|pca)/i.test(key)
}

// The obsm key a manifest names for a table's coordinates, by the table's
// URL: the read paths that build its cache are given only the URL, as
// readers look up relocated files by it (datasetFiles.ts).
const coordinateKeys = new Map<string, string>()

const H5AD_EMBEDDING_DISPLAY_KEYS = [
  'X_umap',
  'umap',
  'X_tsne',
  'X_tSNE',
  'tsne',
  'X_pca',
  'X_spatial',
  'spatial',
] as const

// The tissue images `uns/spatial/<library>/images` is read for. A
// full-resolution array there (CELLxGENE writes one) is not read: it would be
// encoded whole.
const VISIUM_IMAGE_KINDS: readonly VisiumImageKind[] = ['hires', 'lowres']
// The tissue images offered, the first present shown by default; the
// full-resolution image only when a manifest names it.
const VISIUM_TISSUE_IMAGE_KINDS: readonly VisiumImageKind[] = [
  'hires',
  'lowres',
  'fullres',
]
// Obs columns that name each row's library in multi-sample Visium AnnData.
const VISIUM_LIBRARY_COLUMNS = ['library_id', 'library', 'sample']

// The groups an .h5ad file's tree walk visits. Layers, raw, the pairwise
// matrices and uns other than the Visium layout, a SpatialData table's
// instance key and scanpy's category colours are never read, and in a file
// read by range each object visited can cost a request.
const H5AD_TREE_PATHS = [
  'X',
  'obs',
  'var',
  'obsm',
  'uns/spatial',
  'uns/spatialdata_attrs',
  'uns/*_colors',
]
// Files up to this size are downloaded whole. Reading one by range takes about
// 15 to 25 round trips, mostly to object headers spread through the file: from
// the UK the 14 MB and 48 MB gallery files would load slower by range, while
// the 226 MB Visium heart is ready in 8.8 s, against 16 to 27 s to download.
const H5AD_RANGE_MIN_FILE_BYTES = 64 * 1024 * 1024
// A file over the size limit read by range reads its /X whole at load only up
// to this many decoded bytes, and otherwise slices it per request.
const H5AD_RANGE_MATRIX_MAX_BYTES = 300 * 1024 * 1024
const H5AD_REFERENCE_FETCH_CONCURRENCY = 6
const CSR_LAZY_BATCH_MAX_VALUES = 4_000_000
const CSR_LAZY_BATCH_MAX_GAP_VALUES = 262_144
// The most decoded bytes of a dense /X one worker read returns.
const DENSE_H5_READ_MAX_BYTES = 16 * 1024 * 1024
// A gene read of every cell over this many decoded bytes is slow enough for
// the Log to say why (geneReadNote): the size the Plots panel asks before.
// The 12 Burnside human Xenium sections, CSR Zarr, read 24 to 197 MiB each.
export const SLOW_GENE_READ_BYTES = 32 * 1024 * 1024
// zarr's default chunks for a 125,955 x 12,963 float32 /X are 1,969 x 406, so
// one cell's genes are in 32 chunks holding 98 MiB of values. Chunked by gene
// as 125,955 x 10, one cell's genes are in all 1,297 chunks: 6.1 GiB.
const DENSE_ZARR_CELL_PROFILE_MAX_BYTES = 256 * 1024 * 1024
// String obs columns with more distinct values than this are counted as this
// plus one. The annotation list sets apart columns of more than 500.
const DISTINCT_LABEL_COUNT_LIMIT = 10_000
// Labels compared one by one before a Set (DistinctLabels).
const FEW_DISTINCT_LABELS = 16

// What the schema diagnostics (src/data/annDataDiagnostics.ts) report of this
// reader's rules, so they state them rather than repeat them.
export {
  DENSE_ZARR_CELL_PROFILE_MAX_BYTES,
  H5AD_COORDINATE_KEYS,
  H5AD_EMBEDDING_DISPLAY_KEYS,
  H5AD_RANGE_MATRIX_MAX_BYTES,
  H5AD_RANGE_MIN_FILE_BYTES,
  H5AD_TREE_PATHS,
  isObsmEmbeddingDataset,
}

export class H5adFileSizeLimitExceededError extends Error {
  readonly url: string
  readonly byteLength: number
  readonly maxBytes: number

  constructor(url: string, byteLength: number, maxBytes = H5AD_MAX_FILE_BYTES) {
    super(
      `H5AD file is ${formatByteCount(
        byteLength,
      )}, exceeding the browser load limit of ${formatByteCount(maxBytes)}.`,
    )
    this.name = 'H5adFileSizeLimitExceededError'
    this.url = url
    this.byteLength = byteLength
    this.maxBytes = maxBytes
  }
}

export class H5adReferenceFileUnavailableError extends Error {
  readonly url: string
  readonly referenceUrl: string
  readonly repositoryUrl: string
  readonly byteLength: number
  readonly maxBytes: number

  constructor(
    url: string,
    referenceUrl: string,
    repositoryUrl: string,
    byteLength: number,
    maxBytes = H5AD_MAX_FILE_BYTES,
  ) {
    super(
      `H5AD file is ${formatByteCount(
        byteLength,
      )}, exceeding the browser load limit of ${formatByteCount(
        maxBytes,
      )}, and no readable kerchunk reference file was found at ${referenceUrl}, nor an Icechunk repository at ${repositoryUrl}.`,
    )
    this.name = 'H5adReferenceFileUnavailableError'
    this.url = url
    this.referenceUrl = referenceUrl
    this.repositoryUrl = repositoryUrl
    this.byteLength = byteLength
    this.maxBytes = maxBytes
  }
}

export class H5adAllGeneCscMatrixUnsupportedError extends Error {
  readonly rowCount: number
  readonly geneCount: number

  constructor(rowCount: number, geneCount: number) {
    super(
      `H5AD CSC matrices read lazily (by range or through a reference) cannot load all genes for selected cells without scanning the whole expression matrix (${rowCount.toLocaleString()} cells x ${geneCount.toLocaleString()} genes).`,
    )
    this.name = 'H5adAllGeneCscMatrixUnsupportedError'
    this.rowCount = rowCount
    this.geneCount = geneCount
  }
}

// An all-gene read (selected-cell profile, ROI gene stats) of a dense Zarr /X
// whose chunks put one cell's genes in more bytes than the budget, such as /X
// chunked by gene: chunks of every cell by a few genes.
export class H5adDenseCellProfileOverBudgetError extends Error {
  readonly rowCount: number
  readonly geneCount: number
  readonly chunkShape: readonly [number, number]
  // The chunks one cell's genes are in, and their decoded bytes.
  readonly chunkCount: number
  readonly byteLength: number
  readonly maxBytes: number
  // More chunks across the genes than across the cells.
  readonly chunkedByGene: boolean

  constructor(options: {
    readonly rowCount: number
    readonly geneCount: number
    readonly chunkShape: readonly [number, number]
    readonly chunkCount: number
    readonly byteLength: number
    readonly maxBytes: number
  }) {
    const [chunkRows, chunkCols] = options.chunkShape
    const chunkedByGene =
      Math.ceil(options.geneCount / chunkCols) > Math.ceil(options.rowCount / chunkRows)
    super(
      `AnnData dense /X is ${chunkedByGene ? 'chunked by gene, in' : 'stored in'} chunks of ${countLabel(
        chunkRows,
        'cell',
      )} x ${countLabel(chunkCols, 'gene')}, so one cell's profile would read ${countLabel(
        options.chunkCount,
        'chunk',
      )} holding ${formatByteCount(options.byteLength)} of values, over the ${formatByteCount(
        options.maxBytes,
      )} limit.`,
    )
    this.name = 'H5adDenseCellProfileOverBudgetError'
    this.rowCount = options.rowCount
    this.geneCount = options.geneCount
    this.chunkShape = options.chunkShape
    this.chunkCount = options.chunkCount
    this.byteLength = options.byteLength
    this.maxBytes = options.maxBytes
    this.chunkedByGene = chunkedByGene
  }
}

export class AnnDataH5adDataset implements SpatialDataset<SpatialElementId> {
  readonly url: string
  private readonly options: AnnDataH5adDatasetOptions
  private readonly fetcher: typeof fetch
  private readonly onProgress: H5adLoadProgressReporter | undefined
  private readonly zarrSource: AnnDataZarrSource | undefined
  private readonly memorySource: AnnDataMemorySource | undefined
  // The fetcher passed in, which detection opened the repository or store
  // with too; undefined for the global fetch.
  private readonly storeFetcher: typeof fetch | undefined
  private readonly icechunk: boolean
  private readonly zarrStore: boolean
  private readonly visiumImageUrls: Readonly<Partial<Record<VisiumImageKind, string>>>
  private readonly denseCellProfileMaxBytes: number
  private readonly h5WorkerFactory: H5WorkerFactory | undefined
  private readonly rangeMatrixMaxBytes: number | undefined
  private readonly rangeOnly: boolean
  private readonly skipObsColumns: boolean
  private readonly section: AnnDataSectionSource | undefined
  // While this section's base is read from, or held: ends its hold on the
  // file's dataset.
  private releaseSectionFile: (() => void) | null = null
  // The file's first read, shared by every caller: cancelled only once they
  // have all cancelled, such as when the load that opened the dataset is.
  private readonly baseLoad = sharedLoadSlot((signal) => this.readBaseCache(signal))
  // The base cache placed for `visiumView`.
  private readonly placedLoad = sharedLoadSlot((signal) => this.readPlacedCache(signal))
  private readonly visiumView: AnnDataVisiumView
  // The dataset that reads the file, for one showing another Visium view of
  // it; null for that dataset itself.
  private viewOf: AnnDataH5adDataset | null = null
  // The datasets showing other Visium views of this file, by view key.
  private readonly visiumViews = new Map<string, AnnDataH5adDataset>()
  private spotElementsPromise: Promise<readonly VisiumSpotEntry[]> | null = null
  // The overview built from a cache, kept while that cache is current:
  // building it again for every caller cost 0.6–1.4 s each on a 598,222-cell
  // table.
  private overviewPoints: {
    readonly cache: H5adCache
    readonly points: readonly CellOverviewPoint[]
  } | null = null
  // The caches of the other matrices, by the cache they were made from.
  private readonly matrixCaches = new WeakMap<
    H5adCache,
    Map<string, Promise<H5adCache>>
  >()
  // Per library and image kind.
  private readonly tissueImageUrls = new Map<string, Promise<string>>()
  // The full-resolution image, opened once.
  private fullresImagePromise: Promise<ImageSource> | null = null
  readonly attachedImage: AnnDataAttachedImage | undefined
  private readonly openImage: ImagePyramidOpener | undefined
  private attachedImageLoaderPromise: Promise<ImagePyramidLoader> | null = null
  // Set with the loader when the image is placed by its SpatialData store's
  // transformation: opens its channels the same way, and gives where its
  // pixels sit, which a label mask covering the image follows.
  private attachedChannelOpener: ImagePyramidOpener | undefined
  private attachedPixelFrame: ImagePixelFrame | undefined
  private readonly openLabels: AnnDataLabelsOpener | undefined
  private labelsReaderPromise: Promise<AnnDataLabelsReader> | null = null
  private readonly readLabelPolygons: VectorSegmentationReader | undefined
  // Polygon labels, read once, and matched to cells per placed cache.
  private labelShapesPromise: Promise<SpatialDataShapes> | null = null
  private readonly labelPolygonsByCache = new WeakMap<
    H5adCache,
    Promise<AnnDataLabelPolygons>
  >()
  // Label value -> cell id, per placed cache.
  private readonly labelCellIds = new WeakMap<H5adCache, Promise<H5adLabelCells>>()
  // Cell elements for cached label rings, so unchanged cells keep the same
  // objects across viewport requests.
  private readonly labelElementsByRing = new WeakMap<
    Float64Array,
    SpatialElement<SpatialElementId>
  >()

  constructor(options: AnnDataH5adDatasetOptions) {
    this.url = options.url
    this.options = options
    if (options.coordinateKey === undefined) {
      coordinateKeys.delete(options.url)
    } else {
      coordinateKeys.set(options.url, options.coordinateKey)
    }
    this.fetcher = options.fetcher ?? datasetFetch
    this.onProgress = options.onProgress
    this.zarrSource = options.zarrSource
    this.memorySource = options.memorySource
    this.icechunk = options.icechunk === true
    this.zarrStore = options.zarr === true
    this.storeFetcher = options.fetcher
    this.visiumImageUrls = options.visiumImageUrls ?? {}
    this.denseCellProfileMaxBytes =
      options.denseCellProfileMaxBytes ?? DENSE_ZARR_CELL_PROFILE_MAX_BYTES
    this.h5WorkerFactory = options.h5WorkerFactory
    this.rangeMatrixMaxBytes = options.rangeMatrixMaxBytes
    this.rangeOnly = options.rangeOnly === true
    this.skipObsColumns = options.skipObsColumns === true
    this.section = options.section
    this.attachedImage = options.image
    this.openImage = options.openImage
    this.openLabels = options.openLabels
    this.readLabelPolygons = options.readLabelPolygons
    this.visiumView = options.visiumView ?? {}
  }

  async meta(): Promise<DatasetMeta> {
    const cache = await this.cache()
    const visium = cache.visium?.summary
    const imageLoader =
      visium === undefined ? await this.attachedImageLoaderOrNull() : null
    const labelsFormat = this.labelsFormat()

    return {
      platform: visium === undefined ? 'h5ad' : 'visium',
      units:
        visium !== undefined
          ? {
              ...DEFAULT_H5AD_UNITS,
              micrometersPerPixel: micrometers(visium.units.micrometersPerPixel),
            }
          : (imageLoader?.units ?? DEFAULT_H5AD_UNITS),
      extent: cache.extent,
      ...(cache.coordinateEmbedding === null
        ? {}
        : { coordinateEmbedding: cache.coordinateEmbedding }),
      capabilities: {
        // A label column that gives no cells is reported when boundaries
        // load, so it is not mistaken for a table without labels. Polygons
        // are matched to cells once read, when boundaries first load.
        cellBoundaries:
          visium !== undefined ||
          (labelsFormat !== undefined &&
            (!isLabelSegmentationFormat(labelsFormat) ||
              (await this.labelCellsFor(cache).then(
                ({ byLabel, error }) => byLabel.size > 0 || error !== undefined,
              )))),
      },
    }
  }

  // Visium spot outlines, or outlines from the attached labels, traced from a
  // mask or read as polygons; other AnnData has no element geometry.
  async elements(
    bbox?: BBox,
    options: ElementReadOptions = {},
  ): Promise<ElementBatch<SpatialElementId>> {
    const cache = await this.cache()

    if (cache.visium === null) {
      const format = this.labelsFormat()

      if (bbox === undefined || format === undefined) {
        return { elements: [] }
      }

      return isLabelSegmentationFormat(format)
        ? this.labelElements(cache, bbox, options.plane ?? {}, format)
        : { elements: (await this.labelPolygonsFor(cache)).elements(bbox) }
    }

    const spots = await this.spotElements()
    const radius = cache.visium.summary.spotDiameterMicrometers / 2

    return {
      elements:
        bbox === undefined
          ? spots.map((spot) => spot.element)
          : spots
              .filter(
                (spot) =>
                  spot.center.x + radius >= bbox.minX &&
                  spot.center.x - radius <= bbox.maxX &&
                  spot.center.y + radius >= bbox.minY &&
                  spot.center.y - radius <= bbox.maxY,
              )
              .map((spot) => spot.element),
    }
  }

  // The dataset showing a Visium library, and off-tissue spots or not: this
  // one for its own view, else one kept per view. Each places the spots of
  // one read of the file, this dataset's, so a view never changes in place
  // and the file is not read again.
  visiumViewDataset(view: AnnDataVisiumView): AnnDataH5adDataset {
    if (this.viewOf !== null) {
      return this.viewOf.visiumViewDataset(view)
    }

    const key = visiumViewKey(view)

    if (key === visiumViewKey(this.visiumView)) {
      return this
    }

    const known = this.visiumViews.get(key)

    if (known !== undefined) {
      return known
    }

    const dataset = new AnnDataH5adDataset({ ...this.options, visiumView: view })
    dataset.viewOf = this
    this.visiumViews.set(key, dataset)
    return dataset
  }

  // Standard Visium layout read from `uns/spatial`, or null for other AnnData.
  async visiumSummary(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<AnnDataVisiumSummary | null> {
    const visium = (await this.cache(options.signal)).visium

    return visium === null
      ? null
      : { ...visium.summary, images: this.visiumImageKinds(visium) }
  }

  async overview(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly CellOverviewPoint[]> {
    const cache = await this.cache(options.signal)

    if (this.overviewPoints?.cache === cache) {
      return this.overviewPoints.points
    }

    const spotArea = visiumSpotArea(cache)
    const points: CellOverviewPoint[] = []

    cache.cellIds.forEach((cellId, index) => {
      const position = cache.coordinates[index]

      if (position === undefined || !isFinitePoint(position)) {
        return
      }

      const z = cache.depths?.[index]

      points.push({
        cellId: cellId as never,
        position,
        ...(z === undefined ? {} : { z }),
        transcriptCount: 0,
        ...(spotArea === undefined ? {} : { cellArea: spotArea }),
        // Read from the obs columns when shown: an object per cell holding
        // every column took seconds on large tables.
        readMetadata: () => h5adCellMetadata(cache, index),
      })
    })

    this.overviewPoints = { cache, points }
    return points
  }

  // Every gene of the cells in `ids`: those of /X, or of the matrix `matrix`
  // names (a path, as `expressionMatrices` lists them).
  async matrix(
    ids: readonly SpatialElementId[],
    options: MatrixReadOptions = {},
  ): Promise<GexResult<SpatialElementId>> {
    const cache = await this.cacheForMatrix(options.matrix)
    throwIfAborted(options.signal)
    return h5adMatrixForCells(
      cache,
      ids,
      cache.geneNames,
      this.denseCellProfileMaxBytes,
      options.signal,
    )
  }

  async geneExpression(
    bbox: BBox,
    genes: readonly string[],
    options: CellFeatureMatrixReadOptions & {
      readonly limit?: number
      readonly sampleStride?: number
      // The matrix to read, as `matrix` of `expressionMatrices`; /X without
      // one. The batch then lists only the genes the matrix has.
      readonly matrix?: string | undefined
    } = {},
  ): Promise<GeneExpressionBatch> {
    const cache = await this.cacheForMatrix(options.matrix)
    throwIfAborted(options.signal)
    const selectedRows = h5adRowsInSelection(cache, { kind: 'box', bbox }, options.limit)
    const counts = await h5adExpressionCounts(
      cache,
      selectedRows,
      genes,
      this.denseCellProfileMaxBytes,
      options.signal,
    )
    // A sample keeps every cell with expression and every Nth cell without.
    const sampleStride = normalizeSampleStride(options.sampleStride)
    const spotArea = visiumSpotArea(cache)
    const elements: GeneExpressionElement[] = []
    let zeroCellIndex = 0

    selectedRows.forEach((row, index) => {
      const count = counts[index] ?? 0

      if (count === 0) {
        zeroCellIndex += 1

        if ((zeroCellIndex - 1) % sampleStride !== 0) {
          return
        }
      }

      elements.push({
        id: cache.cellIds[row] as SpatialElementId,
        position: cache.coordinates[row] as DataPoint,
        count,
        ...(spotArea === undefined ? {} : { cellArea: spotArea }),
      })
    })

    let maxCount = 0

    for (const element of elements) {
      maxCount = Math.max(maxCount, element.count)
    }

    return {
      elements,
      // A gene the chosen matrix lacks is left out, not counted as zero.
      genes:
        options.matrix === undefined
          ? genes
          : genes.filter((gene) => h5adColumnsByGene(cache.geneNames).has(gene)),
      population: sampleStride > 1 ? 'sampled' : 'all',
      cellCount: selectedRows.length,
      maxCount,
    }
  }

  // Each matrix row's cell ID, for the Plots panel's groups (plan 22-B).
  async geneValuesRowIds(): Promise<readonly string[]> {
    return (await this.cache()).cellIds
  }

  // What reading genes would fetch (22-D7): nothing for a matrix held in
  // memory; for one read over HTTP, the values the layout makes a read take.
  // `matrix` names the matrix by path; `layer` reads layers/<layer>, or raw/X
  // for "raw" (plan 29).
  async estimateGeneValuesRead(
    genes: readonly string[],
    options: H5adMatrixChoice = {},
  ): Promise<GeneValuesReadEstimate> {
    const { matrix, geneNames } = await h5adMatrixFor(await this.cache(), options)
    return h5adGeneValuesEstimate(matrix, geneColumns(geneNames, genes).cols)
  }

  // Why colouring every cell by a gene is slow, for the data access notes:
  // null unless /X is read by range a cell at a time and one gene reads over
  // `minBytes`.
  async geneReadNote(
    options: { readonly signal?: AbortSignal; readonly minBytes?: number } = {},
  ): Promise<GeneReadNote | null> {
    return h5adGeneReadNote(
      await this.cache(options.signal),
      options.minBytes ?? SLOW_GENE_READ_BYTES,
    )
  }

  // Each gene's value in every cell (22-A). One scan of a CSR matrix reads
  // every gene asked for.
  async geneValues(
    genes: readonly string[],
    options: H5adMatrixChoice & { readonly signal?: AbortSignal | undefined } = {},
  ): Promise<readonly GeneValuesRead[]> {
    const cache = await this.cache()
    const { matrix, geneNames, label } = await h5adMatrixFor(cache, options)
    throwIfAborted(options.signal)
    const { found, cols } = geneColumns(geneNames, genes)
    const columns =
      found.length === 0 ? [] : await h5adGeneValues(matrix, cols, options.signal)
    const byGene = new Map(found.map((gene, index) => [gene, columns[index]]))
    const { section } = cache

    return genes.map((gene) => {
      const column = byGene.get(gene)
      return column === undefined
        ? { gene, error: `${gene} is not in ${label}.` }
        : {
            gene,
            ...(section === undefined ? column : sectionGeneValues(column, section)),
          }
    })
  }

  // The layers and raw the Python console can name.
  async geneValuesLayers(): Promise<readonly string[]> {
    return (await (await this.cache()).layers.paths()).map(consoleLayerName)
  }

  // The matrices the table's gene numbers can be read from, as paths: /X,
  // each /layers/<name>, then /raw/X. A file read through a kerchunk
  // reference may leave out the layers and raw; a walked AnnData Zarr store
  // is walked for them here, not at load.
  async expressionMatrices(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    const cache = await this.cache(options.signal)
    return [DEFAULT_EXPRESSION_MATRIX, ...(await cache.layers.paths())]
  }

  // The genes a matrix has, and each one's other name: the table's for /X
  // and a layer, raw/var's for /raw/X. A matrix is read when first asked for.
  async expressionGenes(
    matrix: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<{
    readonly genes: readonly string[]
    readonly aliases: ReadonlyMap<string, string>
  }> {
    const { geneNames, geneAliases } = await h5adMatrixAt(
      await this.cache(options.signal),
      matrix,
    )
    options.signal?.throwIfAborted()
    return { genes: geneNames, aliases: geneAliases }
  }

  async annotationGroups(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly AnnotationGroupOption[]> {
    const cache = await this.cache(options.signal)

    const ids = h5adAnnotationGroupIds(cache.categoricalTracks)

    return cache.categoricalTracks.map((track, index) => ({
      id: ids[index] ?? '',
      label: track.label,
      groupingName: track.id,
      groupCount: track.categoryCount,
    }))
  }

  async annotations(
    options: LoadDatasetAnnotationsOptions = {},
  ): Promise<readonly Annotation<SpatialElementId>[]> {
    throwIfAborted(options.signal)
    const cache = await this.cache()
    throwIfAborted(options.signal)
    const groupIds = h5adAnnotationGroupIds(cache.categoricalTracks)
    const annotations: Annotation<SpatialElementId>[] = []

    for (const [trackIndex, track] of cache.categoricalTracks.entries()) {
      const groupId = groupIds[trackIndex] ?? ''

      if (
        options.groupId !== undefined &&
        options.groupId !== 'all' &&
        groupId !== options.groupId
      ) {
        continue
      }

      // "All" leaves out the columns that name cells, which the set picker
      // lists apart: each would be one class per cell (a Census file's
      // observation_joinid). Picked by name, one still loads.
      if (
        (options.groupId === undefined || options.groupId === 'all') &&
        isIdLikeAnnotationGroup({ label: track.label, groupCount: track.categoryCount })
      ) {
        continue
      }

      // A categorical column's classes come in its categories' order, as
      // scanpy colours them, so they keep their colours in every dataset with
      // the same categories. Classes without cells are left out below.
      const cellIdsByLabel = new Map<string, string[]>(
        track.values.kind === 'codes'
          ? track.values.categories.map((category) => [category, []])
          : [],
      )
      const colorByLabel = new Map<string, string>()

      if (track.values.kind === 'codes' && track.values.colors !== undefined) {
        const { categories, colors } = track.values
        categories.forEach((category, index) => {
          const color = colors[index]
          if (color !== undefined && color !== null) colorByLabel.set(category, color)
        })
      }

      for (let index = 0; index < cache.cellIds.length; index += 1) {
        const label = labelAt(track.values, index)
        const cellId = cache.cellIds[index]

        if (label === null || cellId === undefined) {
          continue
        }

        const cellIds = cellIdsByLabel.get(label) ?? []
        cellIds.push(cellId)
        cellIdsByLabel.set(label, cellIds)
      }

      const labels = [...cellIdsByLabel.keys()]
      const classIds = uniqueSlugIds(labels.map((label) => `${groupId}:${slug(label)}`))

      for (const [labelIndex, label] of labels.entries()) {
        const cellIds = cellIdsByLabel.get(label) ?? []
        if (cellIds.length === 0) continue
        const color = colorByLabel.get(label)
        annotations.push({
          id: classIds[labelIndex] ?? '',
          label: `${track.label}: ${label}`,
          cellIds,
          ...(color === undefined ? {} : { color }),
        })
      }
    }

    return annotations
  }

  // Values stay `null` here: one object per cell per column is too much to build
  // for every column at load. `metadataTrackValues` builds one column on demand.
  async metadataTracks(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly ContinuousCellMetadataTrack[]> {
    const cache = await this.cache(options.signal)
    const ids = h5adMetadataTrackIds(cache.continuousTracks)

    return cache.continuousTracks.map((track, index) => ({
      id: ids[index] ?? '',
      label: track.label,
      values: null,
      ...(cache.visium === null
        ? { cellCount: track.values.length, min: track.min, max: track.max }
        : placedTrackSummary(cache, track)),
    }))
  }

  async metadataTrackValues(
    trackId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly ContinuousCellMetadataValue[]> {
    throwIfAborted(options.signal)
    const cache = await this.cache()
    throwIfAborted(options.signal)
    const track =
      cache.continuousTracks[
        h5adMetadataTrackIds(cache.continuousTracks).indexOf(trackId)
      ]

    if (track === undefined) {
      throw new Error(`H5AD metadata track ${trackId} does not exist.`)
    }

    return Array.from(track.values, (value, index) => ({
      cellId: cache.cellIds[index] as never,
      value,
    }))
  }

  async embeddings(
    options: {
      readonly kind?: AnalysisEmbeddingKind
      readonly signal?: AbortSignal
    } = {},
  ): Promise<readonly AnalysisEmbedding[]> {
    throwIfAborted(options.signal)
    const cache = await this.cache()
    throwIfAborted(options.signal)

    const optionsToLoad =
      options.kind === undefined
        ? cache.embeddingOptions
        : cache.embeddingOptions.filter((embedding) => embedding.kind === options.kind)
    const embeddings: AnalysisEmbedding[] = []

    for (const embeddingOption of optionsToLoad) {
      throwIfAborted(options.signal)
      const { section } = cache
      embeddings.push(
        await readObsmEmbeddingFromRoot(
          cache.root,
          embeddingOption.kind,
          section?.fileCellIds ?? cache.cellIds,
          section?.rows,
        ),
      )
    }

    return embeddings
  }

  async embeddingOptions(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly AnalysisEmbeddingOption[]> {
    const cache = await this.cache(options.signal)
    return cache.embeddingOptions
  }

  async genePanel(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    const cache = await this.cache(options.signal)
    return cache.geneNames
  }

  // Gene name to var index name, for genes listed by a symbol column.
  async geneAliases(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, string>> {
    const cache = await this.cache(options.signal)
    return cache.geneAliases
  }

  // The var columns the gene search can match besides the gene names, and
  // the one `geneAliases` holds.
  async geneSearchColumns(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<GeneSearchColumns> {
    const cache = await this.cache(options.signal)
    return cache.geneSearchColumns
  }

  // Gene name to its value in one of `geneSearchColumns`, for the genes whose
  // value is set and differs from the name.
  async geneSearchAliases(
    column: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, string>> {
    const cache = await this.cache(options.signal)

    if (column === cache.geneSearchColumns.column) {
      return cache.geneAliases
    }

    if (!cache.geneSearchColumns.columns.some(({ key }) => key === column)) {
      throw new Error(`/var/${column} is not a text column of the gene table.`)
    }

    const values = await readGeneNameColumn(
      expectGroup(cache.root.get('/var'), '/var'),
      column,
    )
    options.signal?.throwIfAborted()

    if (values === null || values.length !== cache.geneNames.length) {
      throw new Error(`/var/${column} does not hold one value per gene.`)
    }

    return geneAliasesByName(cache.geneNames, values)
  }

  // Every obs row's id in matrix row order, including rows without
  // coordinates (which `overview` leaves out).
  async cellIds(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    const cache = await this.cache(options.signal)
    return cache.cellIds
  }

  // A numeric obs column by row, or null when the table has none by that
  // name.
  async numericObsColumn(
    key: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<Float64Array | null> {
    const cache = await this.cache(options.signal)
    return cache.continuousTracks.find((track) => track.id === key)?.values ?? null
  }

  // The obs columns that split the table into sections, with how many each
  // gives, the likeliest first (see SECTION_COLUMN_NAMES): label columns with
  // from 2 to MAX_SECTIONS values, and number columns named like a section
  // column with as many distinct finite values, as anndata stores whole-number
  // IDs (EXP-041). A Visium table splits only into its libraries, by its
  // library column.
  async sectionColumns(): Promise<readonly AnnDataSectionColumn[]> {
    const base = await this.baseCache()

    if (base.visiumSource !== null) {
      const column = base.visiumSource.libraryColumn
      const sectionCount = column === null ? 0 : (visiumLibraryGroups(base)?.length ?? 0)

      return column !== null && sectionCount >= 2 && sectionCount <= MAX_SECTIONS
        ? [{ column, sectionCount, library: true }]
        : []
    }

    const labels = base.categoricalTracks.map((track) => ({
      column: track.id,
      sectionCount: usedLabelCount(track, MAX_SECTIONS),
    }))
    const numbers = base.continuousTracks
      .filter((track) => isSectionColumnName(track.id))
      .map((track) => ({
        column: track.id,
        sectionCount: distinctFiniteCount(track.values, MAX_SECTIONS),
      }))
    const rank = (column: string) => {
      const index = SECTION_COLUMN_NAMES.indexOf(column.toLowerCase())
      return index === -1 ? SECTION_COLUMN_NAMES.length : index
    }

    return [...labels, ...numbers]
      .filter(({ sectionCount }) => sectionCount >= 2 && sectionCount <= MAX_SECTIONS)
      .sort((first, second) => rank(first.column) - rank(second.column))
  }

  // The sections an obs column splits the table into, in the column's order:
  // a categorical's categories, numbers ascending, else as first seen.
  async sections(column: string): Promise<readonly AnnDataSection[]> {
    const base = await this.baseCache()
    const groups =
      base.visiumSource === null
        ? sectionGroups(base, column)
        : visiumLibraryGroups(base, column)

    if (groups === null) {
      throw new Error(`obs has no column "${column}" to split into sections.`)
    }

    if (groups.length > MAX_SECTIONS) {
      throw new Error(
        `obs column "${column}" has ${groups.length.toLocaleString()} values; a table splits into up to ${MAX_SECTIONS.toLocaleString()} sections.`,
      )
    }

    return groups.map(({ value, rows }) => {
      const z = sectionDepth(base, rows)

      return { value, cellCount: rows.length, ...(z === undefined ? {} : { z }) }
    })
  }

  async cells(
    selection: RoiSelectionInput,
    options: { readonly limit?: number } = {},
  ): Promise<readonly DatasetCell[]> {
    const cache = await this.cache()

    return h5adCellsInSelection(cache, normalizeRoiSelection(selection), options.limit)
  }

  // The Visium tissue image, high-res when present, else low-res; otherwise
  // the attached image.
  async image(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ImageSource | null> {
    const visium = (await this.cache(options.signal)).visium

    if (visium === null) {
      return this.attachedImage?.url === undefined
        ? null
        : {
            kind: 'pyramid',
            loader: await this.attachedImageLoader(),
            ...(this.attachedChannelOpener === undefined
              ? {}
              : { openChannelLoader: this.attachedChannelOpener }),
          }
    }

    const kind = this.visiumImageKinds(visium)[0]
    return kind === undefined ? null : this.tissueImage(kind)
  }

  // Opened once; a failed open is tried again by the next caller.
  private attachedImageLoader(): Promise<ImagePyramidLoader> {
    const image = this.attachedImage
    const url = image?.url

    if (image === undefined || url === undefined) {
      return Promise.reject(new Error('This AnnData dataset has no attached image.'))
    }

    if (this.attachedImageLoaderPromise === null) {
      const promise = (async () => {
        if (this.openImage !== undefined) {
          return this.openImage(url)
        }

        // An image group of a SpatialData store is placed by the store's
        // transformation; any other image opens as it is.
        const { openAttachedImage } = await import('./attachedImage')
        const opened = await openAttachedImage(url, {
          inImagePixels:
            image.coordinates === 'image-pixels' ||
            image.labelsCoordinates === 'image-pixels',
          ...(this.storeFetcher === undefined ? {} : { fetcher: this.storeFetcher }),
          ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
        })
        this.attachedChannelOpener = opened.openChannelLoader
        this.attachedPixelFrame = opened.pixelFrame
        return opened.loader
      })()
      this.attachedImageLoaderPromise = promise
      promise.catch(() => {
        if (this.attachedImageLoaderPromise === promise) {
          this.attachedImageLoaderPromise = null
        }
      })
    }

    return this.attachedImageLoaderPromise
  }

  private async attachedImageLoaderOrNull(): Promise<ImagePyramidLoader | null> {
    if (this.attachedImage?.url === undefined) {
      return null
    }

    try {
      return await this.attachedImageLoader()
    } catch {
      return null
    }
  }

  // The attached labels' format, or undefined without labels.
  private labelsFormat(): SegmentationFormat | undefined {
    const image = this.attachedImage

    return image?.labelsUrl === undefined
      ? undefined
      : attachedLabelsFormat(image.labelsUrl, image.labelsFormat)
  }

  private labelsReader(format: LabelSegmentationFormat): Promise<AnnDataLabelsReader> {
    const url = this.attachedImage?.labelsUrl

    if (url === undefined) {
      return Promise.reject(new Error('This AnnData dataset has no attached labels.'))
    }

    if (this.labelsReaderPromise === null) {
      const open = this.openLabels ?? openAttachedLabelMask
      const promise = (async () => open(url, format))()
      this.labelsReaderPromise = promise
      promise.catch(() => {
        if (this.labelsReaderPromise === promise) {
          this.labelsReaderPromise = null
        }
      })
    }

    return this.labelsReaderPromise
  }

  // Each cell's label value comes from `labelColumn`. Without it, as for a
  // SpatialData table: the instance key the table records, else the shortest
  // obs column named like `cell_labels`, whichever holds whole numbers for
  // most rows; else the obs names, as in Vitessce. A SpatialData Xenium table
  // can name its rows 0, 1, ..., keep labels 1, 2, ... in `cell_labels`, and
  // have the cell barcode as its instance key.
  private labelCellsFor(cache: H5adCache): Promise<H5adLabelCells> {
    let cells = this.labelCellIds.get(cache)

    if (cells === undefined) {
      cells = this.resolveLabelCells(cache)
      this.labelCellIds.set(cache, cells)
    }

    return cells
  }

  private async resolveLabelCells(cache: H5adCache): Promise<H5adLabelCells> {
    const named = this.attachedImage?.labelColumn

    if (named !== undefined) {
      const values = obsLabelValues(cache, named)

      if (values === null) {
        return { byLabel: new Map(), error: `obs has no column "${named}"` }
      }

      const byLabel = cellIdsByLabel(cache, values)

      return byLabel.size === 0
        ? { byLabel, error: `obs column "${named}" holds no whole-number labels` }
        : { byLabel }
    }

    const instanceKey = await readSpatialDataInstanceKey(cache.root)
    const candidates = [
      ...(instanceKey === undefined ? [] : [instanceKey]),
      ...[...cache.continuousTracks, ...cache.categoricalTracks]
        .map((track) => track.id)
        .filter((name) => name !== instanceKey && LABEL_COLUMN_PATTERN.test(name))
        .sort((left, right) => left.length - right.length),
    ]

    for (const column of candidates) {
      const values = obsLabelValues(cache, column)

      if (
        values !== null &&
        values.filter((value) => value !== null).length > values.length / 2
      ) {
        this.onProgress?.(
          `Attached labels matched by obs column ${column}${
            column === instanceKey ? ", the table's SpatialData instance key" : ''
          }`,
        )
        return { byLabel: cellIdsByLabel(cache, values) }
      }
    }

    const byLabel = cellIdsByLabel(cache, cache.cellIds.map(wholeNumberOrNull))

    if (byLabel.size === 0) {
      this.onProgress?.(
        'Attached labels not used: no obs names are label numbers, so no cell matches a label; name the obs column that holds them',
      )
    }

    return { byLabel }
  }

  // Outlines of the labelled cells in `bbox`. The label image covers the
  // attached image, so its pixels are scaled to the image's extent. Without an
  // image, they are scaled by the pixel size the mask records.
  private async labelElements(
    cache: H5adCache,
    bbox: BBox,
    plane: ImagePyramidPlane,
    format: LabelSegmentationFormat,
  ): Promise<ElementBatch<SpatialElementId>> {
    const { byLabel: cellIds, error } = await this.labelCellsFor(cache)

    if (error !== undefined) {
      throw new Error(`The attached labels match no cells: ${error}.`)
    }

    if (cellIds.size === 0) {
      return { elements: [] }
    }

    const [reader, image] = await Promise.all([
      this.labelsReader(format),
      this.attachedImage?.url === undefined ? null : this.attachedImageLoader(),
    ])
    const labels = reader.levels[0]

    if (labels === undefined || labels.width === 0 || labels.height === 0) {
      return { elements: [] }
    }

    const placement =
      image === null
        ? scaledMaskPlacement(recordedMaskPixelSize(reader))
        : this.attachedPixelFrame === undefined
          ? scaledMaskPlacement({
              x: (image.units.micrometersPerPixel * image.imageWidth) / labels.width,
              y: (micrometersPerPixelY(image.units) * image.imageHeight) / labels.height,
            })
          : framedMaskPlacement(this.attachedPixelFrame, image, labels)
    const outlines = await reader.outlines(placement.pixelBounds(bbox), {
      maxPixels: LABEL_OUTLINE_MAX_PIXELS,
      include: (label) => cellIds.has(label),
      plane,
    })
    const notice = reader.followsPlanes === true ? reader.planeNotice?.(plane) : undefined
    const elements = outlines.flatMap((outline) => {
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
        ring.push(placement.point(outline.ring[index] ?? 0, outline.ring[index + 1] ?? 0))
      }

      const element: SpatialElement<SpatialElementId> = {
        id: cellId as SpatialElementId,
        geometry: { kind: 'polygon', rings: [ring] },
      }
      this.labelElementsByRing.set(outline.ring, element)
      return [element]
    })

    return {
      elements,
      ...(reader.followsPlanes === true ? { plane: imagePlaneKey(plane) } : {}),
      ...(notice === undefined ? {} : { planeNotice: notice }),
    }
  }

  // The attached polygons with their cells, once read. A failed read or a
  // file that matches no cells is tried again at the next boundary load.
  private labelPolygonsFor(cache: H5adCache): Promise<AnnDataLabelPolygons> {
    let polygons = this.labelPolygonsByCache.get(cache)

    if (polygons === undefined) {
      const promise = this.resolveLabelPolygons(cache)
      this.labelPolygonsByCache.set(cache, promise)
      promise.catch(() => {
        if (this.labelPolygonsByCache.get(cache) === promise) {
          this.labelPolygonsByCache.delete(cache)
        }
      })
      polygons = promise
    }

    return polygons
  }

  // Each polygon outlines the cell its ID names: by `labelColumn`, else by
  // whichever of the obs names, the SpatialData instance key and the columns
  // named like labels or IDs names the most polygons.
  private async resolveLabelPolygons(cache: H5adCache): Promise<AnnDataLabelPolygons> {
    const named = this.attachedImage?.labelColumn
    let candidates: PolygonCellCandidate[]

    if (named === undefined) {
      const instanceKey = await readSpatialDataInstanceKey(cache.root)
      const columns = [
        ...(instanceKey === undefined ? [] : [instanceKey]),
        ...[...cache.continuousTracks, ...cache.categoricalTracks]
          .map((track) => track.id)
          .filter(
            (name) =>
              name !== instanceKey &&
              (LABEL_COLUMN_PATTERN.test(name) ||
                POLYGON_ID_COLUMN_NAMES.has(name.toLowerCase())),
          ),
      ]
      candidates = [
        { values: cache.cellIds },
        ...columns.flatMap((column) => {
          const values = obsIdValues(cache, column)
          return values === null ? [] : [{ column, values }]
        }),
      ]
    } else {
      const values = obsIdValues(cache, named)

      if (values === null) {
        throw new Error(
          `The attached labels match no cells: obs has no column "${named}".`,
        )
      }

      candidates = [{ column: named, values }]
    }

    const shapes = await this.labelShapes()
    const match = matchPolygonCells(shapes, cache.cellIds, candidates)

    if (match === null) {
      const example = shapes.ids[0]

      throw new Error(
        `The attached labels match no cells: ${
          example === undefined
            ? 'the file holds no polygons'
            : named === undefined
              ? `neither the obs names nor an obs column named like labels or IDs holds the polygon IDs, such as ${JSON.stringify(example)}; name the obs column that does in labelColumn`
              : `obs column "${named}" holds none of the polygon IDs, such as ${JSON.stringify(example)}`
        }.`,
      )
    }

    const { column } = match.candidate
    this.onProgress?.(
      `Attached labels: ${match.count.toLocaleString()} of ${shapes.ids.length.toLocaleString()} polygons matched to cells by ${
        column === undefined ? 'obs names' : `obs column ${column}`
      }`,
    )
    return new AnnDataLabelPolygons(shapes, match.cellIds)
  }

  // The attached polygons in micrometres, read once: in the image's pixels,
  // they are scaled by its pixel size. Polygons in micrometres need no image,
  // which only checks where they land.
  private labelShapes(): Promise<SpatialDataShapes> {
    if (this.labelShapesPromise === null) {
      const promise = this.readLabelShapes()
      this.labelShapesPromise = promise
      promise.catch(() => {
        if (this.labelShapesPromise === promise) {
          this.labelShapesPromise = null
        }
      })
    }

    return this.labelShapesPromise
  }

  private async readLabelShapes(): Promise<SpatialDataShapes> {
    const image = this.attachedImage
    const format = this.labelsFormat()

    if (
      image?.labelsUrl === undefined ||
      format === undefined ||
      isLabelSegmentationFormat(format)
    ) {
      throw new Error('This AnnData dataset has no attached label polygons.')
    }

    const inPixels = (image.labelsCoordinates ?? image.coordinates) === 'image-pixels'
    // Pixel coordinates cannot be placed without the image, so a failure to
    // open it fails the read. For micrometres the image only gives the
    // placement warning, and its failure leaves the polygons as read.
    const pixelLoader = inPixels ? await this.attachedImageLoader() : null
    const read =
      this.readLabelPolygons ??
      (await import('./vectorSegmentationWorker')).readVectorSegmentationInWorker
    const shapes = await read({
      file: { kind: 'url', url: image.labelsUrl },
      format,
      micrometersPerUnit: pixelLoader?.units.micrometersPerPixel ?? 1,
      ...(pixelLoader === null
        ? {}
        : { yMicrometersPerUnit: micrometersPerPixelY(pixelLoader.units) }),
    })
    const warn = (loader: ImagePyramidLoader) => {
      const warning = polygonPlacementWarning(
        shapes,
        {
          width: loader.imageWidth * loader.units.micrometersPerPixel,
          height: loader.imageHeight * micrometersPerPixelY(loader.units),
        },
        inPixels,
      )

      if (warning !== undefined) {
        this.onProgress?.(warning)
      }
    }

    if (pixelLoader !== null) {
      warn(pixelLoader)
    } else {
      // Polygons in micrometres are not held up by the image, which may
      // still be opening; the check is made when it has.
      void this.attachedImageLoaderOrNull().then((loader) => {
        if (loader !== null) warn(loader)
      })
    }

    return shapes
  }

  // Micrometres per coordinate unit along x and y: the attached image's pixel
  // width and height when the coordinates are its pixels, else 1. An image
  // that cannot be opened leaves the coordinates as they are; image() reports
  // the failure.
  private async coordinateScale(): Promise<CoordinateScale> {
    if (this.attachedImage?.coordinates !== 'image-pixels') {
      return UNIT_COORDINATE_SCALE
    }

    const loader = await this.attachedImageLoaderOrNull()

    if (loader === null) {
      this.onProgress?.(
        'Attached image could not be opened, so cell coordinates are read as micrometres',
      )
      return UNIT_COORDINATE_SCALE
    }

    return { x: loader.units.micrometersPerPixel, y: micrometersPerPixelY(loader.units) }
  }

  // A Visium tissue image placed with its `tissue_<kind>_scalef`. Images held
  // in `uns` are encoded once into an object URL.
  async tissueImage(kind: VisiumImageKind): Promise<ImageSource | null> {
    const cache = await this.cache()
    const visium = cache.visium

    const scaleFactor =
      visium === null || !this.visiumImageKinds(visium).includes(kind)
        ? undefined
        : visiumImageScalefactor(visium.summary.scalefactors, kind)

    if (visium === null || scaleFactor === undefined) {
      return null
    }

    const hostedUrl = this.visiumImageUrls[kind]

    if (kind === 'fullres') {
      return hostedUrl === undefined
        ? null
        : this.fullresImage(hostedUrl, visium.summary.units.micrometersPerPixel)
    }

    // GEO publishes Space Ranger images gzipped (`*.png.gz`); the browser
    // only draws them once decompressed.
    if (hostedUrl !== undefined && isGzipUrl(hostedUrl)) {
      return {
        kind: 'flat',
        url: await this.cachedImageUrl(visium.summary.libraryId, kind, () =>
          readGunzippedImageUrl(hostedUrl, this.fetcher),
        ),
        scaleFactor,
      }
    }

    if (hostedUrl !== undefined) {
      return { kind: 'flat', url: hostedUrl, scaleFactor }
    }

    const path = visium.imagePaths[kind]

    if (path === undefined) {
      return null
    }

    const dataset = expectDataset(cache.root.get(path), path)
    const shape = dataset.shape ?? []
    const url = await this.cachedImageUrl(visium.summary.libraryId, kind, async () => {
      const value = await readDatasetValue(dataset)
      this.onProgress?.(`Visium ${kind} image: encoding ${shape.join(' x ')} array`)
      const bytes = encodeImageArrayAsBmp(readNumericArray(value, path), shape)
      return URL.createObjectURL(new Blob([bytes], { type: 'image/bmp' }))
    })
    const [height, width] = shape

    return {
      kind: 'flat',
      url,
      scaleFactor,
      ...(height === undefined || width === undefined ? {} : { size: [width, height] }),
    }
  }

  // The full-resolution microscope image, a pyramid image in the spots' own
  // pixels: placed at the dataset's micrometres per pixel from the top-left,
  // whatever pixel size the file states, as the spot coordinates are its
  // pixels. Only TIFF images take that placement; another format is refused
  // rather than drawn at its own scale. Shared by every Visium view of the
  // file.
  private fullresImage(url: string, micrometersPerPixel: number): Promise<ImageSource> {
    if (this.viewOf !== null) {
      return this.viewOf.fullresImage(url, micrometersPerPixel)
    }

    if (this.fullresImagePromise === null) {
      const promise = (async (): Promise<ImageSource> => {
        const openImage =
          this.openImage ?? (await import('../data/morphologyImage')).openImagePyramid
        const options = { micrometersPerPixel }
        const loader = await openImage(url, undefined, undefined, options)

        if (
          Math.abs(loader.units.micrometersPerPixel - micrometersPerPixel) >
          micrometersPerPixel * 1e-9
        ) {
          throw new Error(
            `The full-resolution image ${urlFileName(url)} is not a TIFF, so it cannot be placed in the spots' pixels; give a TIFF or OME-TIFF.`,
          )
        }

        return {
          kind: 'pyramid',
          loader,
          openChannelLoader: (channelUrl, signal, onFallback) =>
            openImage(channelUrl, signal, onFallback, options),
        }
      })()

      this.fullresImagePromise = promise
      promise.catch(() => {
        if (this.fullresImagePromise === promise) {
          this.fullresImagePromise = null
        }
      })
    }

    return this.fullresImagePromise
  }

  // Object URLs are made once per image, shared by every Visium view of the
  // file, and revoked when the dataset that reads the file is disposed.
  private cachedImageUrl(
    libraryId: string,
    kind: VisiumImageKind,
    create: () => Promise<string>,
  ): Promise<string> {
    if (this.viewOf !== null) {
      return this.viewOf.cachedImageUrl(libraryId, kind, create)
    }

    const key = `${libraryId}/${kind}`
    const existing = this.tissueImageUrls.get(key)

    if (existing !== undefined) {
      return existing
    }

    const urlPromise = create()
    this.tissueImageUrls.set(key, urlPromise)
    urlPromise.catch(() => {
      this.tissueImageUrls.delete(key)
    })
    return urlPromise
  }

  // Images that can be placed: hosted or in `uns`, with a scale factor (the
  // full-resolution image's is 1).
  private visiumImageKinds(visium: H5adVisiumLayout): readonly VisiumImageKind[] {
    return VISIUM_TISSUE_IMAGE_KINDS.filter(
      (kind) =>
        visiumImageScalefactor(visium.summary.scalefactors, kind) !== undefined &&
        (this.visiumImageUrls[kind] !== undefined ||
          visium.imagePaths[kind] !== undefined),
    )
  }

  private spotElements(): Promise<readonly VisiumSpotEntry[]> {
    if (this.spotElementsPromise === null) {
      this.spotElementsPromise = this.cache().then((cache) => {
        const diameter =
          cache.visium?.summary.spotDiameterMicrometers ??
          VISIUM_SPOT_DIAMETER_MICROMETERS
        const spots: VisiumSpotEntry[] = []

        cache.cellIds.forEach((id, index) => {
          const center = cache.coordinates[index]

          if (center === undefined || !isFinitePoint(center)) {
            return
          }

          spots.push({
            center,
            element: {
              id,
              geometry: { kind: 'polygon', rings: [visiumSpotRing(center, diameter)] },
            },
          })
        })

        return spots
      })
      this.spotElementsPromise.catch(() => {
        this.spotElementsPromise = null
      })
    }

    return this.spotElementsPromise
  }

  // Ends the H5 file worker and drops the arrays read; a later read opens
  // the file again. A dataset showing another Visium view drops its
  // placement only, as the file is read by the dataset it views.
  dispose(): void {
    for (const view of this.visiumViews.values()) {
      view.dispose()
    }

    for (const url of this.tissueImageUrls.values()) {
      void url.then(revokeBlobUrl, () => undefined)
    }

    this.tissueImageUrls.clear()

    const base = this.baseLoad.promise
    this.baseLoad.clear()
    this.placedLoad.clear()
    this.spotElementsPromise = null
    this.overviewPoints = null
    // A section's arrays are the file's, which its own dataset closes.
    this.releaseSectionFile?.()
    this.releaseSectionFile = null
    void base?.then((cache) => cache.close?.()).catch(() => undefined)
  }

  private cache(signal?: AbortSignal): Promise<H5adCache> {
    return this.placedLoad.wait(signal)
  }

  // The cache with the matrix and genes at `path` in place of /X's, so the
  // reads of /X's cells and genes read that matrix instead. Kept per cache
  // and path: a read of a layer or raw is the first time it is opened.
  private async cacheForMatrix(
    path: string | undefined,
    signal?: AbortSignal,
  ): Promise<H5adCache> {
    const cache = await this.cache(signal)

    if (path === undefined || path === DEFAULT_EXPRESSION_MATRIX) {
      return cache
    }

    let byPath = this.matrixCaches.get(cache)

    if (byPath === undefined) {
      byPath = new Map()
      this.matrixCaches.set(cache, byPath)
    }

    let derived = byPath.get(path)

    if (derived === undefined) {
      const kept = byPath
      derived = h5adMatrixAt(cache, path).then(({ matrix, geneNames, geneAliases }) => ({
        ...cache,
        matrix,
        geneNames,
        geneAliases,
      }))
      kept.set(path, derived)
      derived.catch(() => {
        kept.delete(path)
      })
    }

    return derived
  }

  private async readPlacedCache(signal: AbortSignal): Promise<H5adCache> {
    const view = this.visiumView
    const base = await this.baseCache(signal)

    return base.visiumSource === null
      ? withCoordinateScale(base, await this.coordinateScale())
      : withVisiumView(base, view)
  }

  private baseCache(signal?: AbortSignal): Promise<H5adCache> {
    return this.viewOf === null
      ? this.baseLoad.wait(signal)
      : this.viewOf.baseCache(signal)
  }

  private readBaseCache(signal: AbortSignal): Promise<H5adCache> {
    if (this.section !== undefined) {
      return this.sectionBaseCache(this.section, signal)
    }

    return this.memorySource !== undefined
      ? readAnnDataMemory(this.url, this.memorySource, this.onProgress, signal)
      : this.icechunk
        ? readAnnDataIcechunk(
            this.url,
            this.storeFetcher,
            this.onProgress,
            signal,
            this.skipObsColumns,
          )
        : this.zarrStore
          ? readAnnDataZarrStore(
              this.url,
              this.storeFetcher,
              this.onProgress,
              signal,
              this.skipObsColumns,
            )
          : this.zarrSource === undefined
            ? readH5ad(this.url, {
                fetcher: this.fetcher,
                // A custom fetcher, as tests pass, keeps the download on
                // this thread.
                byRange: this.storeFetcher === undefined,
                ...(this.h5WorkerFactory === undefined
                  ? {}
                  : { workerFactory: this.h5WorkerFactory }),
                ...(this.rangeMatrixMaxBytes === undefined
                  ? {}
                  : { rangeMatrixMaxBytes: this.rangeMatrixMaxBytes }),
                ...(this.rangeOnly ? { rangeOnly: true } : {}),
                ...(this.skipObsColumns ? { skipObsColumns: true } : {}),
                ...(this.options.byteLength === undefined
                  ? {}
                  : { byteLength: this.options.byteLength }),
                ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
                signal,
              })
            : readAnnDataZarr(this.url, this.zarrSource, this.onProgress, signal)
  }

  // The section's rows of the file's base, read by the file's dataset, which
  // is held until this section is disposed.
  private async sectionBaseCache(
    section: AnnDataSectionSource,
    signal: AbortSignal,
  ): Promise<H5adCache> {
    const hold = section.holdFile(signal)
    this.releaseSectionFile?.()
    this.releaseSectionFile = hold.release

    try {
      const dataset = await hold.dataset

      if (!(dataset instanceof AnnDataH5adDataset)) {
        throw new Error(
          `${this.url} is not AnnData, so it has no obs column "${section.column}" to take a section from.`,
        )
      }

      return withSection(await dataset.baseCache(signal), section.column, section.value)
    } catch (error) {
      if (this.releaseSectionFile === hold.release) {
        this.releaseSectionFile = null
        hold.release()
      }

      throw error
    }
  }
}

// A column's label values by row: whole numbers, else null. Null when obs
// has no such column.
function obsLabelValues(
  cache: H5adCache,
  column: string,
): readonly (number | null)[] | null {
  const numeric = cache.continuousTracks.find((track) => track.id === column)

  if (numeric !== undefined) {
    return Array.from(numeric.values, (value) =>
      Number.isInteger(value) && value >= 0 ? value : null,
    )
  }

  const text = cache.categoricalTracks.find((track) => track.id === column)

  return text === undefined
    ? null
    : cache.cellIds.map((_cellId, row) => wholeNumberOrNull(labelAt(text.values, row)))
}

function cellIdsByLabel(
  cache: H5adCache,
  labels: readonly (number | null)[],
): ReadonlyMap<number, string> {
  const byLabel = new Map<number, string>()

  labels.forEach((label, row) => {
    const cellId = cache.cellIds[row]

    if (label !== null && cellId !== undefined) {
      byLabel.set(label, cellId)
    }
  })

  return byLabel
}

function wholeNumberOrNull(value: string | null): number | null {
  return value !== null && /^\d+$/.test(value) ? Number(value) : null
}

// A column's values by row as polygon IDs: text as it is, and numbers as the
// polygon readers write numeric IDs. Null when obs has no such column.
function obsIdValues(
  cache: H5adCache,
  column: string,
): readonly (string | null)[] | null {
  const numeric = cache.continuousTracks.find((track) => track.id === column)

  if (numeric !== undefined) {
    return Array.from(numeric.values, instanceIdString)
  }

  const text = cache.categoricalTracks.find((track) => track.id === column)

  return text === undefined
    ? null
    : cache.cellIds.map((_cellId, row) => labelAt(text.values, row))
}

// A label mask: OME-Zarr (including a bioformats2raw store), TIFF or NumPy,
// read in its own pixels.
async function openAttachedLabelMask(
  url: string,
  format: LabelSegmentationFormat,
): Promise<AnnDataLabelsReader> {
  if (format === 'label-npy') {
    return (await import('./npyLabels')).openNpyLabels({ url })
  }

  if (format === 'label-tiff') {
    const [{ openTiffLabelLoader, tiffLabelOutlineReader }, { IDENTITY_AFFINE }] =
      await Promise.all([import('./tiffLabels'), import('./spatialDataTransforms')])
    return tiffLabelOutlineReader(await openTiffLabelLoader(url), IDENTITY_AFFINE)
  }

  return (await import('./spatialDataLabels')).openOmeZarrLabels(url)
}

// Where a label mask's level-0 pixels sit in micrometres: each pixel corner,
// and a view in micrometres as a window of pixels.
interface MaskPlacement {
  readonly point: (x: number, y: number) => DataPoint
  readonly pixelBounds: (bbox: BBox) => {
    readonly minX: number
    readonly maxX: number
    readonly minY: number
    readonly maxY: number
  }
}

// From the data origin, by the size of a pixel.
function scaledMaskPlacement(scale: {
  readonly x: number
  readonly y: number
}): MaskPlacement {
  return {
    point: (x, y) => ({ x: micrometers(x * scale.x), y: micrometers(y * scale.y) }),
    pixelBounds: (bbox) => ({
      minX: bbox.minX / scale.x,
      maxX: bbox.maxX / scale.x,
      minY: bbox.minY / scale.y,
      maxY: bbox.maxY / scale.y,
    }),
  }
}

// Covering an image placed by `frame`, its corner, flips and axis swaps
// included: the mask's pixels are stretched to the image's.
function framedMaskPlacement(
  frame: ImagePixelFrame,
  image: { readonly imageWidth: number; readonly imageHeight: number },
  labels: { readonly width: number; readonly height: number },
): MaskPlacement {
  const imageX = image.imageWidth / labels.width
  const imageY = image.imageHeight / labels.height

  return {
    point: (x, y) => imagePixelToData(frame, x * imageX, y * imageY),
    pixelBounds: (bbox) => {
      const corners = [
        { x: bbox.minX, y: bbox.minY },
        { x: bbox.maxX, y: bbox.minY },
        { x: bbox.minX, y: bbox.maxY },
        { x: bbox.maxX, y: bbox.maxY },
      ].map(({ x, y }) =>
        dataToImagePixel(frame, { x: micrometers(x), y: micrometers(y) }),
      )
      const xs = corners.map((corner) => corner.x / imageX)
      const ys = corners.map((corner) => corner.y / imageY)

      return {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
      }
    },
  }
}

// Micrometres per level-0 pixel of a label mask placed without an image, from
// the pixel size its file records. A file that records none is not given one.
function recordedMaskPixelSize(reader: AnnDataLabelsReader): {
  readonly x: number
  readonly y: number
} {
  const size = reader.pixelSize

  if (size?.recorded === true) {
    return size
  }

  throw new Error(
    `The attached label mask records no pixel size (${size?.reason ?? 'its reader reports none'}), so it needs an "image" to be placed on.`,
  )
}

// Obs columns SpatialData tables commonly keep label values in.
const LABEL_COLUMN_PATTERN = /label/i
// Obs columns that may hold the polygon IDs of attached polygon labels, as
// the polygon readers find IDs (lower case).
const POLYGON_ID_COLUMN_NAMES = new Set([
  'cell_id',
  'cellid',
  'cell',
  'entityid',
  'id',
  'object_id',
  'objectid',
  'instance_id',
  'barcode',
])

// The obs column a SpatialData table links to its elements: `instance_key` in
// the table's attributes (spatialdata 0.2 and later), or in
// `uns/spatialdata_attrs` (earlier).
async function readSpatialDataInstanceKey(
  root: H5GroupLike,
): Promise<string | undefined> {
  const fromAttributes = readStringAttribute(root, 'instance_key')

  if (fromAttributes !== undefined && fromAttributes !== '') {
    return fromAttributes
  }

  try {
    const attrs = root.get('/uns/spatialdata_attrs')

    if (!isGroup(attrs)) {
      return undefined
    }

    const key = (await readScalarRecord(attrs)).instance_key
    return typeof key === 'string' && key !== '' ? key : undefined
  } catch {
    return undefined
  }
}

interface CoordinateScale {
  readonly x: number
  readonly y: number
}

const UNIT_COORDINATE_SCALE: CoordinateScale = { x: 1, y: 1 }

// Depths in image pixels are scaled by the pixel width.
function withCoordinateScale(base: H5adCache, scale: CoordinateScale): H5adCache {
  if (scale.x === 1 && scale.y === 1) {
    return base
  }

  const coordinates = base.coordinates.map((point) =>
    isFinitePoint(point)
      ? { x: micrometers(point.x * scale.x), y: micrometers(point.y * scale.y) }
      : point,
  )
  const depths = base.depths?.map((z) => z * scale.x) ?? null

  return { ...base, coordinates, depths, extent: bboxForPoints(coordinates) }
}

function visiumViewKey(view: AnnDataVisiumView): string {
  return `${view.libraryId ?? ''}\n${view.showOffTissue === true ? 'off-tissue' : ''}`
}

function withVisiumView(base: H5adCache, view: AnnDataVisiumView): H5adCache {
  if (base.visiumSource === null) {
    return base
  }

  const { layout, coordinates } = placeVisiumView(base.visiumSource, view)
  return { ...base, coordinates, extent: bboxForPoints(coordinates), visium: layout }
}

// A table splits into at most as many sections as a collection lists
// (MAX_COLLECTION_DATASETS).
const MAX_SECTIONS = 500
// A numeric obs column holding each cell's section depth: `z`, `z_um`,
// `z_position`.
const SECTION_DEPTH_COLUMN = /^z(?:_|$)/i

interface H5adSectionGroup {
  readonly value: string
  // Ascending.
  readonly rows: Uint32Array
}

// The rows of one section of a table holding several: those whose obs
// `column` holds `value`. obsm and the matrix stay the file's, read by the
// file's rows (`section.rows`); the H5 file worker is the file's to close.
function withSection(base: H5adCache, column: string, value: string): H5adCache {
  const groups =
    base.visiumSource === null
      ? sectionGroups(base, column)
      : visiumLibraryGroups(base, column)

  if (groups === null) {
    throw new Error(`obs has no column "${column}" to take a section from.`)
  }

  const rows = groups.find((group) => group.value === value)?.rows

  if (rows === undefined) {
    throw new Error(`obs column "${column}" has no cells with the value "${value}".`)
  }

  const coordinates = pickRows(base.coordinates, rows)
  const visiumSource = base.visiumSource

  return {
    ...base,
    visiumSource:
      visiumSource === null ? null : visiumLibrarySection(visiumSource, value, rows),
    cellIds: pickRows(base.cellIds, rows),
    coordinates,
    depths: sectionDepths(base.depths, rows, sectionDepth(base, rows)),
    categoricalTracks: base.categoricalTracks.map((track) => {
      const values = pickLabels(track.values, rows)
      return { ...track, values, categoryCount: distinctLabelCount(values, rows.length) }
    }),
    continuousTracks: base.continuousTracks.map((track) => {
      const values = pickNumbers(track.values, rows)
      return { ...track, values, ...finiteRange(values) }
    }),
    extent: bboxForPoints(coordinates),
    close: undefined,
    section: { rows, fileCellIds: base.cellIds },
  }
}

// A Visium table's sections: the rows of each library, by its library column,
// in the column's order. Throws for another column, as spots of several
// libraries have no one image to sit on; null when the table has no library
// column, or `column` is not in obs.
function visiumLibraryGroups(
  cache: H5adCache,
  column?: string,
): readonly H5adSectionGroup[] | null {
  const source = cache.visiumSource
  const libraryColumn = source?.libraryColumn ?? null

  if (source === null || libraryColumn === null) {
    if (column !== undefined && sectionGroups(cache, column) !== null) {
      throw new Error(
        'This Visium table has no obs column naming the uns/spatial library of each spot, so it cannot be split into sections. Open the file itself and choose a library under Image.',
      )
    }

    return null
  }

  if (column !== undefined && column !== libraryColumn) {
    if (sectionGroups(cache, column) === null) return null

    throw new Error(
      `A Visium table splits into its libraries, by obs column "${libraryColumn}", not by "${column}".`,
    )
  }

  const libraries = new Set(source.libraries.map(({ id }) => id))
  return (sectionGroups(cache, libraryColumn) ?? []).filter(({ value }) =>
    libraries.has(value),
  )
}

// The Visium placement of one library's rows: only that library, and each
// row-indexed array narrowed to the section's rows.
function visiumLibrarySection(
  source: H5adVisiumSource,
  libraryId: string,
  rows: Uint32Array,
): H5adVisiumSource {
  const pick = (values: Float64Array | null) =>
    values === null ? null : pickNumbers(values, rows)

  return {
    ...source,
    libraries: source.libraries.filter(({ id }) => id === libraryId),
    defaultLibraryId: libraryId,
    pixels: pickRows(source.pixels, rows),
    rowLibraries:
      source.rowLibraries === null ? null : pickRows(source.rowLibraries, rows),
    inTissue: pick(source.inTissue),
    arrayRows: pick(source.arrayRows),
    arrayCols: pick(source.arrayCols),
  }
}

// The rows of each value of an obs label or number column, in the column's
// order: a categorical's categories, numbers ascending, else as first seen.
// Null when obs has no such column.
// Distinct finite values, counted up to one past `limit`.
function distinctFiniteCount(values: Float64Array, limit: number): number {
  const seen = new Set<number>()

  for (const value of values) {
    if (!Number.isFinite(value)) continue
    seen.add(value)
    if (seen.size > limit) break
  }

  return seen.size
}

function sectionGroups(
  cache: H5adCache,
  column: string,
): readonly H5adSectionGroup[] | null {
  const labels = cache.categoricalTracks.find((track) => track.id === column)?.values
  const numbers =
    labels === undefined
      ? cache.continuousTracks.find((track) => track.id === column)?.values
      : undefined

  if (labels === undefined && numbers === undefined) {
    return null
  }

  const rowsByValue = new Map<string, number[]>()

  for (let row = 0; row < cache.cellIds.length; row += 1) {
    const number = numbers?.[row]
    const value =
      labels !== undefined
        ? labelAt(labels, row)
        : number === undefined || !Number.isFinite(number)
          ? null
          : String(number)

    if (value === null) continue

    const rows = rowsByValue.get(value)

    if (rows === undefined) {
      rowsByValue.set(value, [row])
    } else {
      rows.push(row)
    }
  }

  const groups = [...rowsByValue].map(([value, rows]) => ({
    value,
    rows: Uint32Array.from(rows),
  }))

  if (labels?.kind === 'codes') {
    const order = new Map(labels.categories.map((category, index) => [category, index]))
    groups.sort(
      (first, second) => (order.get(first.value) ?? 0) - (order.get(second.value) ?? 0),
    )
  } else if (numbers !== undefined) {
    groups.sort((first, second) => Number(first.value) - Number(second.value))
  }

  return groups
}

function pickRows<T>(values: ArrayLike<T>, rows: Uint32Array): T[] {
  return Array.from(rows, (row) => values[row] as T)
}

function pickNumbers(values: Float64Array, rows: Uint32Array): Float64Array {
  return Float64Array.from(rows, (row) => values[row] ?? Number.NaN)
}

function pickLabels(labels: H5adLabels, rows: Uint32Array): H5adLabels {
  return labels.kind === 'codes'
    ? {
        ...labels,
        codes: Int32Array.from(rows, (row) =>
          Math.trunc(numericValue(labels.codes, row)),
        ),
      }
    : { kind: 'strings', strings: pickRows(labels.strings, rows) }
}

function distinctLabelCount(labels: H5adLabels, rowCount: number): number {
  const seen = new DistinctLabels()

  for (let row = 0; row < rowCount && seen.size < DISTINCT_LABEL_COUNT_LIMIT; row += 1) {
    const label = labelAt(labels, row)
    if (label !== null) seen.add(label)
  }

  return seen.size
}

function finiteRange(values: Float64Array): {
  readonly min: number
  readonly max: number
} {
  let min = Infinity
  let max = -Infinity

  for (const value of values) {
    if (!Number.isFinite(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }

  return min <= max ? { min, max } : { min: 0, max: 0 }
}

// A section's depth: the value its rows share in a numeric obs column named
// `z` or `z_…`, else in the table's third obsm column. Undefined when they
// share neither.
function sectionDepth(base: H5adCache, rows: Uint32Array): number | undefined {
  const depthTrack = base.continuousTracks.find((track) =>
    SECTION_DEPTH_COLUMN.test(track.id),
  )

  return (
    (depthTrack === undefined ? undefined : sharedValue(depthTrack.values, rows)) ??
    (base.depths === null ? undefined : sharedValue(base.depths, rows))
  )
}

// A section's own depths, or null when its cells share one: a section of
// registered serial sections lies in a plane, at the depth the collection
// gives it. Cells with depths of their own keep them relative to the
// section's depth (`sectionZ`), which the stack adds back, so a cell is drawn
// at the z it has in the table.
function sectionDepths(
  depths: Float32Array | null,
  rows: Uint32Array,
  sectionZ: number | undefined,
): Float32Array | null {
  if (depths === null || sharedValue(depths, rows) !== undefined) return null

  const offset = sectionZ ?? 0

  return Float32Array.from(rows, (row) => (depths[row] ?? Number.NaN) - offset)
}

// The value every row holds, if they hold one.
function sharedValue(values: ArrayLike<number>, rows: Uint32Array): number | undefined {
  const first = rows.length === 0 ? undefined : values[rows[0] ?? 0]

  if (first === undefined || !Number.isFinite(first)) {
    return undefined
  }

  for (const row of rows) {
    if (values[row] !== first) return undefined
  }

  return first
}

// A section's gene values, from the file's: its rows by the section's own
// numbering.
function sectionGeneValues<
  Values extends { readonly rows: Uint32Array; readonly values: Float32Array },
>(column: Values, section: H5adSectionRows): Values {
  const sectionRow = sectionRowIndex(section)
  let count = 0

  for (const row of column.rows) {
    if ((sectionRow[row] ?? -1) >= 0) count += 1
  }

  const rows = new Uint32Array(count)
  const values = new Float32Array(count)
  let next = 0

  column.rows.forEach((row, index) => {
    const own = sectionRow[row] ?? -1
    if (own < 0) return

    rows[next] = own
    values[next] = column.values[index] ?? 0
    next += 1
  })

  return { ...column, rows, values }
}

const sectionRowIndexes = new WeakMap<H5adSectionRows, Int32Array>()

// The section's row of each of the file's rows, or -1.
function sectionRowIndex(section: H5adSectionRows): Int32Array {
  let index = sectionRowIndexes.get(section)

  if (index === undefined) {
    const rowIndex = new Int32Array(section.fileCellIds.length).fill(-1)
    section.rows.forEach((row, own) => {
      rowIndex[row] = own
    })
    index = rowIndex
    sectionRowIndexes.set(section, index)
  }

  return index
}

interface VisiumSpotEntry {
  readonly center: DataPoint
  readonly element: SpatialElement<SpatialElementId>
}

function isGzipUrl(url: string): boolean {
  try {
    return /\.gz$/i.test(new URL(url).pathname)
  } catch {
    return false
  }
}

async function readGunzippedImageUrl(
  url: string,
  fetcher: typeof fetch,
): Promise<string> {
  const response = await fetcher(url)

  if (!response.ok || response.body === null) {
    throw new Error(`Visium tissue image ${url} returned HTTP ${response.status}.`)
  }

  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser does not support gzip decompression.')
  }

  const blob = await new Response(
    response.body.pipeThrough(new DecompressionStream('gzip')),
  ).blob()
  const type = /\.jpe?g\.gz$/i.test(new URL(url).pathname) ? 'image/jpeg' : 'image/png'
  return URL.createObjectURL(new Blob([blob], { type }))
}

// Tissue images are hosted URLs or object URLs this reader made.
function revokeBlobUrl(url: string): void {
  if (url.startsWith('blob:')) {
    URL.revokeObjectURL(url)
  }
}

// Distinct labels the rows use, up to `limit + 1`: a categorical column can
// declare categories that no row holds after a subset.
function usedLabelCount(track: H5adCategoricalTrack, limit: number): number {
  if (track.values.kind !== 'codes') {
    return track.categoryCount
  }

  const { codes, categories } = track.values
  const seen = new Uint8Array(categories.length)
  let count = 0

  for (let row = 0; row < codes.length && count < categories.length; row += 1) {
    const code = Number(codes[row])

    if (code >= 0 && code < categories.length && seen[code] === 0) {
      seen[code] = 1
      count += 1

      if (count > limit) {
        break
      }
    }
  }

  return count
}

function visiumSpotArea(cache: H5adCache): number | undefined {
  const diameter = cache.visium?.summary.spotDiameterMicrometers

  return diameter === undefined
    ? undefined
    : diameter === VISIUM_SPOT_DIAMETER_MICROMETERS
      ? VISIUM_SPOT_AREA_SQUARE_MICROMETERS
      : Math.PI * (diameter / 2) ** 2
}

interface ReadH5adOptions {
  readonly fetcher: typeof fetch
  // Read the file by range in an H5 file worker when its host answers range
  // requests, rather than download it whole.
  readonly byRange: boolean
  readonly workerFactory?: H5WorkerFactory
  readonly rangeMatrixMaxBytes?: number
  // See H5adDatasetOptions.rangeOnly.
  readonly rangeOnly?: boolean
  // See H5adDatasetOptions.skipObsColumns.
  readonly skipObsColumns?: boolean
  // The file's size, already known: no HEAD is sent for it.
  readonly byteLength?: number
  readonly onProgress?: H5adLoadProgressReporter
  // Cancels the read: its requests, and the H5 file worker reading the file.
  readonly signal?: AbortSignal
}

// Small files are downloaded whole, and larger ones read by range. A companion
// reference is used only for a file over the size limit that cannot be read by
// range: its host does not answer range requests, or this is a custom fetcher.
// Below the limit, such a file is downloaded whole.
async function readH5ad(url: string, options: ReadH5adOptions): Promise<H5adCache> {
  const { onProgress, signal } = options
  const fetcher =
    signal === undefined ? options.fetcher : fetcherWithSignal(options.fetcher, signal)
  const declaredByteLength =
    options.byteLength ?? (await readH5adSize(url, fetcher, onProgress, signal))
  const overSizeLimit =
    declaredByteLength !== null && declaredByteLength > H5AD_MAX_FILE_BYTES

  if (options.rangeOnly === true && !options.byRange) {
    throw new H5adRangeOnlyError()
  }

  if (
    options.byRange &&
    (options.rangeOnly === true ||
      declaredByteLength === null ||
      declaredByteLength > H5AD_RANGE_MIN_FILE_BYTES)
  ) {
    reportH5adProgress(
      onProgress,
      declaredByteLength === null
        ? 'H5AD size check unavailable; reading by range'
        : `H5AD file is ${formatByteCount(declaredByteLength)}; reading by range`,
    )
    const cache = await readH5adByRange(url, options, declaredByteLength)

    if (cache !== null) {
      return cache
    }

    if (options.rangeOnly === true) {
      throw new H5adRangeOnlyError()
    }

    reportH5adProgress(
      onProgress,
      overSizeLimit
        ? 'H5AD host does not answer range requests'
        : 'H5AD host does not answer range requests; downloading the whole file',
    )
  }

  if (overSizeLimit) {
    reportH5adProgress(
      onProgress,
      `H5AD file is ${formatByteCount(
        declaredByteLength,
      )}, above the ${formatByteCount(H5AD_MAX_FILE_BYTES)} browser limit`,
    )
    return readH5adReferenceOrThrow(url, fetcher, declaredByteLength, onProgress)
  }

  if (declaredByteLength === null) {
    reportH5adProgress(
      onProgress,
      `H5AD size check unavailable; loading with ${formatByteCount(
        H5AD_MAX_FILE_BYTES,
      )} guard`,
    )
  } else {
    reportH5adProgress(
      onProgress,
      `H5AD file is ${formatByteCount(declaredByteLength)}; loading directly`,
    )
  }

  const response = await fetchH5adFile(url, fetcher)

  if (!response.ok) {
    throw new Error(`H5AD file returned HTTP ${response.status}.`)
  }

  let bytes: Uint8Array

  try {
    bytes = await readH5adResponseBytes(url, response)
  } catch (error) {
    if (error instanceof H5adFileSizeLimitExceededError) {
      reportH5adProgress(
        onProgress,
        `H5AD stream exceeded ${formatByteCount(
          H5AD_MAX_FILE_BYTES,
        )}; looking for companion reference`,
      )
      // The host ignored range requests, or this is a custom fetcher.
      return readH5adReferenceOrThrow(url, fetcher, error.byteLength, onProgress)
    }

    throw error
  }

  reportH5adProgress(onProgress, 'H5AD file loaded; opening AnnData arrays')

  // The worker stays open for reads after load (embeddings, tissue images)
  // and ends when the dataset is disposed or no longer referenced.
  const file = await openH5WorkerFile(bytes, {
    tree: true,
    treePaths: H5AD_TREE_PATHS,
    ...(options.workerFactory === undefined
      ? {}
      : { workerFactory: options.workerFactory }),
    ...(signal === undefined ? {} : { signal }),
  })
  const stopClosing = closeWhenAborted(file, signal)

  try {
    return {
      ...(await readH5adCacheFromGroup(
        url,
        hydrateH5WorkerGroup(file),
        undefined,
        undefined,
        {
          layerSource: { openPaths: h5WorkerPathOpener(file) },
          ...(options.skipObsColumns === true ? { skipObsColumns: true } : {}),
        },
      )),
      close: () => file.close(),
    }
  } catch (error) {
    file.close()
    throwIfAborted(signal)
    throw error
  } finally {
    stopClosing()
  }
}

// Opens the file in an H5 file worker that reads it by range, so only the
// groups the viewer reads are fetched, not tissue images, raw or layers. /X is
// read whole at load, as from a downloaded file, unless the file is over the
// size limit and /X decodes to more than H5AD_RANGE_MATRIX_MAX_BYTES; then it
// is sliced per request. Null when the host does not answer range requests.
async function readH5adByRange(
  url: string,
  options: ReadH5adOptions,
  byteLength: number | null,
): Promise<H5adCache | null> {
  const { onProgress, signal } = options
  let file: H5WorkerFile

  try {
    file = await openH5WorkerFileFromUrl(url, 'H5AD file', {
      tree: true,
      treePaths: H5AD_TREE_PATHS,
      rangeOnly: true,
      ...(byteLength === null ? {} : { byteLength }),
      ...(options.workerFactory === undefined
        ? {}
        : { workerFactory: options.workerFactory }),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    if (error instanceof Error && error.name === H5_RANGE_UNSUPPORTED_ERROR) {
      return null
    }

    throw error
  }

  const stopClosing = closeWhenAborted(file, signal)

  try {
    reportH5adProgress(
      onProgress,
      `H5AD file opened by range (${rangeReadLabel(file.range)}); reading AnnData arrays`,
    )
    const size = file.range?.size ?? 0
    const lazyMatrixAboveBytes =
      options.rangeMatrixMaxBytes ??
      (size > H5AD_MAX_FILE_BYTES ? H5AD_RANGE_MATRIX_MAX_BYTES : undefined)
    const cache = await readH5adCacheFromGroup(
      url,
      hydrateH5WorkerGroup(file),
      undefined,
      undefined,
      {
        ...(lazyMatrixAboveBytes === undefined ? {} : { lazyMatrixAboveBytes }),
        // Read whole, a layer would be fetched before its estimate.
        lazyLayerAboveBytes: 0,
        layerSource: { openPaths: h5WorkerPathOpener(file) },
        ...(options.skipObsColumns === true ? { skipObsColumns: true } : {}),
      },
    )
    reportH5adProgress(
      onProgress,
      `H5AD arrays read by range (${rangeReadLabel(await file.rangeStats())})${
        isMatrixInMemory(cache.matrix) ? '' : '; /X is read by range when needed'
      }`,
    )
    return { ...cache, close: () => file.close() }
  } catch (error) {
    file.close()
    throwIfAborted(signal)
    throw error
  } finally {
    stopClosing()
  }
}

// Ends the H5 file worker when `signal` aborts, which stops the read under
// way there, as the worker's reads block. Returns what stops listening.
function closeWhenAborted(
  file: H5WorkerFile,
  signal: AbortSignal | undefined,
): () => void {
  if (signal === undefined) {
    return () => undefined
  }

  const close = () => {
    file.close()
  }
  signal.addEventListener('abort', close, { once: true })
  return () => {
    signal.removeEventListener('abort', close)
  }
}

// A file within the first range request is read whole in it.
function rangeReadLabel(stats: H5FileRangeStats | null): string {
  return stats === null
    ? 'all in the first request'
    : `${formatByteCount(stats.fetchedBytes)} of ${formatByteCount(
        stats.size,
      )} in ${countLabel(stats.requests, 'range request')}`
}

function isMatrixInMemory(matrix: H5adMatrix): boolean {
  return (
    matrix.kind === 'dense' ||
    matrix.kind === 'csr' ||
    matrix.kind === 'csc' ||
    matrix.kind === 'csr-worker'
  )
}

// Walks the paths in the worker, which the open's tree left out.
function h5WorkerPathOpener(file: H5WorkerFile): H5adPathOpener {
  return async (paths) => hydrateH5WorkerGroup(file, await file.readTree(paths))
}

function hydrateH5WorkerGroup(
  file: H5WorkerFile,
  group: H5TreeGroup | null = file.tree,
  path = '',
): HydratedH5adGroup {
  if (group === null) {
    throw new Error('The H5 file worker returned no tree for the H5AD file.')
  }

  const children = new Map<string, unknown>()

  for (const [name, node] of group.children) {
    const childPath = `${path}/${name}`

    if (node.kind === 'group') {
      children.set(name, hydrateH5WorkerGroup(file, node, childPath))
      continue
    }

    const dataset: H5DatasetLike = {
      attrs: h5AttrsFromRecord(Object.fromEntries(node.attrs)),
      shape: node.shape,
      value: undefined,
      source: { kind: 'h5-worker', file, path: childPath, itemSize: node.itemSize },
    }
    children.set(name, dataset)
  }

  return new HydratedH5adGroup(
    h5AttrsFromRecord(Object.fromEntries(group.attrs)),
    children,
  )
}

async function readH5adReferenceOrThrow(
  url: string,
  fetcher: typeof fetch,
  byteLength: number,
  onProgress: H5adLoadProgressReporter | undefined,
): Promise<H5adCache> {
  const referenceUrl = h5adReferenceUrl(url)
  reportH5adProgress(onProgress, `Looking for H5AD reference ${referenceUrl}`)
  const reference = await openH5adReference(url, fetcher, () => {
    reportH5adProgress(onProgress, `Loading H5AD reference ${referenceUrl}`)
  })

  if (reference === null) {
    return readH5adIcechunkOrThrow(url, fetcher, referenceUrl, byteLength, onProgress)
  }

  reportH5adProgress(onProgress, 'H5AD reference loaded; opening referenced arrays')
  const root = await hydrateZarrAnnDataGroup(
    { store: reference.store, zarrFormat: 2, rootPath: '' },
    reference.index,
    '',
  )
  const cache = await readH5adCacheFromGroup(url, root)
  reportH5adProgress(
    onProgress,
    `H5AD reference ready: ${cache.cellIds.length.toLocaleString()} cells, ${cache.geneNames.length.toLocaleString()} genes`,
  )
  return cache
}

export interface OpenedH5adReference {
  readonly referenceUrl: string
  // A Zarr v2 store whose chunks are byte ranges of the H5AD URL.
  readonly store: ReferenceStore
  readonly index: H5adReferenceIndex
}

// The H5AD's Kerchunk reference, `<h5ad URL>.json`, opened as the reader opens
// it; diagnostics read through it too. Null when the host answers it with no
// file. `onLoading` runs once the file answers, before its body is read.
export async function openH5adReference(
  url: string,
  fetcher: typeof fetch,
  onLoading?: () => void,
): Promise<OpenedH5adReference | null> {
  const referenceUrl = h5adReferenceUrl(url)
  const response = await fetchH5adReferenceFile(referenceUrl, fetcher).catch(() => null)

  if (response?.ok !== true) {
    return null
  }

  onLoading?.()
  const spec = h5adReferenceSpecWithTarget(
    objectRecord(await response.json(), 'H5AD reference spec'),
    url,
  )

  return {
    referenceUrl,
    store: ReferenceStore.fromSpec(h5adReferenceStoreSpec(spec), {
      fetch: referenceStoreFetch(fetcher),
    }),
    index: h5adReferenceIndexFromSpec(spec),
  }
}

// The H5AD's companion Icechunk repository: virtual references to the H5AD's
// chunks, as VirtualiZarr writes them. Like the JSON reference, chunks are read
// from the H5AD URL whatever location the repository stores.
async function readH5adIcechunkOrThrow(
  url: string,
  fetcher: typeof fetch,
  referenceUrl: string,
  byteLength: number,
  onProgress: H5adLoadProgressReporter | undefined,
): Promise<H5adCache> {
  const repositoryUrl = h5adIcechunkUrl(url)
  reportH5adProgress(onProgress, `Looking for H5AD Icechunk repository ${repositoryUrl}`)
  let repository: IcechunkRepository

  try {
    repository = await openIcechunkRepository(repositoryUrl, {
      fetcher,
      virtualChunkUrl: url,
    })
  } catch (error) {
    if (error instanceof IcechunkRepositoryUnavailableError && !error.found) {
      throw new H5adReferenceFileUnavailableError(
        url,
        referenceUrl,
        repositoryUrl,
        byteLength,
      )
    }

    throw error
  }

  return readH5adCacheFromIcechunk(
    url,
    repository,
    'H5AD Icechunk repository',
    onProgress,
  )
}

async function readAnnDataIcechunk(
  url: string,
  fetcher: typeof fetch | undefined,
  onProgress: H5adLoadProgressReporter | undefined,
  signal: AbortSignal,
  skipObsColumns: boolean,
): Promise<H5adCache> {
  reportH5adProgress(onProgress, `Opening Icechunk repository ${url}`)
  // The repository is shared with detection, which opened it with the same
  // fetcher, so the signal goes with the reads instead.
  const repository = await openIcechunkRepository(url, {
    ...(fetcher === undefined ? {} : { fetcher }),
    virtualChunkUrl: icechunkCompanionFileUrl(url),
    signal,
  })
  return readH5adCacheFromIcechunk(
    url,
    repository,
    'Icechunk AnnData',
    onProgress,
    signal,
    skipObsColumns,
  )
}

async function readAnnDataZarrStore(
  url: string,
  fetcher: typeof fetch | undefined,
  onProgress: H5adLoadProgressReporter | undefined,
  signal: AbortSignal,
  skipObsColumns: boolean,
): Promise<H5adCache> {
  reportH5adProgress(onProgress, `Opening AnnData Zarr store ${url}`)
  const { openAnnDataZarrStore } = await import('./annDataZarrStore')
  // The store is this read's, and is kept for later reads, which the signal
  // no longer stops once the read has finished. A zipped store is shared with
  // detection, which opened it with the same fetcher, and its reads take no
  // signal.
  const opened = await openAnnDataZarrStore(url, {
    ...(isZarrZipUrl(url)
      ? fetcher === undefined
        ? {}
        : { fetcher }
      : {
          fetcher: fetcherWithSignal(fetcher ?? datasetFetch, signal),
        }),
    obsmKeys: Array.from(
      new Set([
        ...(coordinateKeys.has(url) ? [coordinateKeys.get(url) ?? ''] : []),
        ...H5AD_COORDINATE_KEYS,
        ...H5AD_EMBEDDING_DISPLAY_KEYS,
      ]),
    ),
  })
  throwIfAborted(signal)
  const nodes = opened.store.contents()
  reportH5adProgress(
    onProgress,
    opened.metadata === 'consolidated'
      ? `AnnData Zarr store opened from consolidated metadata: ${nodes.length.toLocaleString()} groups and arrays`
      : `AnnData Zarr store has no consolidated metadata; read ${nodes.length.toLocaleString()} groups and arrays ${
          opened.listing === null
            ? `(no folder listing, so only obsm ${H5AD_COORDINATE_KEYS.join(', ')} were looked for)`
            : `(obsm named by the ${opened.listing})`
        }`,
  )
  const location = { store: opened.store, zarrFormat: opened.zarrFormat, rootPath: '' }
  const root = await hydrateZarrAnnDataGroup(
    location,
    annDataIndexFromNodes(nodes, ''),
    '',
  )
  const cache = await readH5adCacheFromGroup(url, root, undefined, undefined, {
    // A walked store has no layers or raw yet; with consolidated metadata the
    // root holds them.
    ...(opened.metadata === 'walked'
      ? { layerSource: walkedZarrLayerSource(opened, location) }
      : {}),
    ...(skipObsColumns ? { skipObsColumns: true } : {}),
  })
  reportH5adProgress(
    onProgress,
    `AnnData Zarr store ready: ${cache.cellIds.length.toLocaleString()} cells, ${cache.geneNames.length.toLocaleString()} genes`,
  )
  return cache
}

// The layers and raw of a store whose metadata was walked at open, which left
// them out: each is walked when asked for, the names (`layers` and `raw/X`
// alone) when the table lists its matrices, and a matrix's arrays when it is
// read.
function walkedZarrLayerSource(
  opened: OpenedAnnDataZarrStore,
  location: ZarrAnnDataLocation,
): H5adLayerSource {
  const open = async (
    requests: readonly AnnDataZarrWalkRequest[],
  ): Promise<H5GroupLike> => {
    await opened.walkMore(requests)
    return hydrateZarrAnnDataPaths(
      location,
      annDataIndexFromNodes(opened.store.contents(), ''),
      requests.map(({ path }) => path),
    )
  }

  return {
    openNames: () => open([{ path: 'layers' }, { path: 'raw/X', shallow: true }]),
    openPaths: (paths) => open(paths.map((path) => ({ path }))),
  }
}

async function readH5adCacheFromIcechunk(
  url: string,
  repository: IcechunkRepository,
  label: string,
  onProgress: H5adLoadProgressReporter | undefined,
  signal?: AbortSignal,
  skipObsColumns = false,
): Promise<H5adCache> {
  reportH5adProgress(
    onProgress,
    `${label} opened: ${repository.nodes.length.toLocaleString()} groups and arrays`,
  )
  repository.prefetchManifests(
    repository.nodes
      .filter(
        (node) =>
          node.kind === 'array' &&
          isReadAtAnnDataLoad(node.path) &&
          !(skipObsColumns && isObsColumnPath(node.path)),
      )
      .map((node) => node.path),
  )
  const root = await hydrateZarrAnnDataGroup(
    {
      store:
        signal === undefined
          ? repository.store
          : storeWithSignal(repository.store, signal),
      zarrFormat: 3,
      rootPath: '',
    },
    annDataIndexFromNodes(repository.nodes, ''),
    '',
  )
  const cache = await readH5adCacheFromGroup(
    url,
    root,
    undefined,
    undefined,
    skipObsColumns ? { skipObsColumns: true } : {},
  )
  reportH5adProgress(
    onProgress,
    `${label} ready: ${cache.cellIds.length.toLocaleString()} cells, ${cache.geneNames.length.toLocaleString()} genes`,
  )
  return cache
}

// Arrays read before the dataset is ready: obs, var, obsm, uns (scale factors
// and tissue images), and a sparse /X's indptr. The rest of /X, layers, raw,
// and the pairwise matrices are read later or never.
function isReadAtAnnDataLoad(path: string): boolean {
  const [group] = path.split('/')
  return (
    path === 'X/indptr' ||
    group === 'obs' ||
    group === 'var' ||
    group === 'obsm' ||
    group === 'uns'
  )
}

// An obs column's array, which a table opened without its obs columns does
// not read: any under obs/ but the index.
function isObsColumnPath(path: string): boolean {
  return path.startsWith('obs/') && !path.startsWith('obs/_index')
}

async function readAnnDataZarr(
  url: string,
  source: AnnDataZarrSource,
  onProgress: H5adLoadProgressReporter | undefined,
  signal: AbortSignal,
): Promise<H5adCache> {
  const label = source.label ?? 'AnnData table'
  const rootPath = normalizeZarrPath(source.path)
  reportH5adProgress(onProgress, `Opening ${label} arrays`)

  try {
    // The store is shared with the source's other reads, so the signal goes
    // with this table's.
    const root = await hydrateZarrAnnDataGroup(
      {
        store: storeWithSignal(source.store, signal),
        zarrFormat: source.zarrFormat,
        rootPath,
      },
      annDataIndexFromNodes(source.nodes, rootPath),
      '',
    )
    const cache = await readH5adCacheFromGroup(
      url,
      root,
      source.resolveCoordinates,
      (key, error) => {
        reportH5adProgress(
          onProgress,
          `${label}: skipped obs column ${key}. ${error.message}`,
        )
      },
      { visiumLayout: false, signal },
    )
    reportH5adProgress(
      onProgress,
      `${label} ready: ${cache.cellIds.length.toLocaleString()} observations, ${cache.geneNames.length.toLocaleString()} genes`,
    )
    source.onReady?.()
    return cache
  } catch (error) {
    throwIfAborted(signal)
    throw source.describeError?.(error) ?? error
  }
}

async function readAnnDataMemory(
  url: string,
  source: AnnDataMemorySource,
  onProgress: H5adLoadProgressReporter | undefined,
  signal: AbortSignal,
): Promise<H5adCache> {
  const table = await source.load(onProgress, signal)
  const cache = await readH5adCacheFromGroup(url, annDataGroupFromMemory(table))
  reportH5adProgress(
    onProgress,
    `${source.label} ready: ${cache.cellIds.length.toLocaleString()} observations, ${cache.geneNames.length.toLocaleString()} genes`,
  )
  return cache
}

// The same group tree an .h5ad file opens to, built from plain arrays.
function annDataGroupFromMemory(table: AnnDataMemoryTable): H5GroupLike {
  const rows = table.obsNames.length
  const obsm: Record<string, H5DatasetLike> = {}

  for (const [key, matrix] of Object.entries(table.obsm)) {
    obsm[key] = memoryDataset(matrix.values, [rows, matrix.columns])
  }

  return memoryGroup(
    {},
    {
      obs: memoryDataframe(table.obsNames, table.obs),
      var: memoryDataframe(table.varNames, table.var ?? []),
      X:
        table.X.kind === 'dense'
          ? memoryDataset(table.X.values, [rows, table.varNames.length])
          : memoryGroup(
              { 'encoding-type': 'csr_matrix', shape: [rows, table.varNames.length] },
              {
                data: memoryDataset(table.X.data),
                indices: memoryDataset(table.X.indices),
                indptr: memoryDataset(table.X.indptr),
              },
            ),
      obsm: memoryGroup({}, obsm),
      uns: memoryUnsGroup(table.uns ?? {}),
    },
  )
}

function memoryGroup(
  attrs: Readonly<Record<string, unknown>>,
  children: Readonly<Record<string, unknown>>,
): HydratedH5adGroup {
  return new HydratedH5adGroup(
    h5AttrsFromRecord(attrs),
    new Map(Object.entries(children)),
  )
}

function memoryDataset(
  value: NumericArrayLike | readonly string[] | number | string,
  shape: readonly number[] = typeof value === 'object' ? [value.length] : [],
): H5DatasetLike {
  return { shape, value }
}

function memoryDataframe(
  index: readonly string[],
  columns: readonly AnnDataMemoryColumn[],
): HydratedH5adGroup {
  const children: Record<string, unknown> = { _index: memoryDataset(index) }

  for (const column of columns) {
    children[column.name] =
      column.kind === 'categorical'
        ? memoryGroup(
            { 'encoding-type': 'categorical' },
            {
              codes: memoryDataset(column.codes),
              categories: memoryDataset(column.categories),
            },
          )
        : memoryDataset(column.values)
  }

  return memoryGroup(
    { _index: '_index', 'column-order': columns.map((column) => column.name) },
    children,
  )
}

function memoryUnsGroup(uns: AnnDataMemoryUns): HydratedH5adGroup {
  const children: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(uns)) {
    children[key] = isMemoryUnsGroup(value) ? memoryUnsGroup(value) : memoryDataset(value)
  }

  return memoryGroup({}, children)
}

// A nested group, not a value: numbers, strings and arrays are datasets.
function isMemoryUnsGroup(value: AnnDataMemoryUns[string]): value is AnnDataMemoryUns {
  return typeof value === 'object' && !isNumericArray(value) && !Array.isArray(value)
}

// Finds the standard Visium layout scanpy and squidpy write: obsm `spatial`
// in full-resolution pixels, and `uns/spatial/<library>` with `scalefactors`
// and `images`. Everything a placement needs is read once, so the library
// and off-tissue choice can change without reading the file again.
async function readVisiumSource(
  file: H5GroupLike,
  embedding: AnalysisEmbedding,
  tracks: {
    readonly categoricalTracks: readonly H5adCategoricalTrack[]
    readonly continuousTracks: readonly H5adContinuousTrack[]
  },
): Promise<H5adVisiumSource | null> {
  if (embedding.kind !== 'spatial' && embedding.kind !== 'X_spatial') {
    return null
  }

  const spatial = file.get('/uns/spatial')

  if (!isGroup(spatial)) {
    return null
  }

  const libraryIds = spatial.keys().filter((key) => {
    const library = spatial.get(key)
    return (
      isGroup(library) &&
      (isGroup(library.get('scalefactors')) || isGroup(library.get('images')))
    )
  })

  if (libraryIds.length === 0) {
    return null
  }

  const libraries = await Promise.all(
    libraryIds.map((id) => readVisiumLibrary(spatial, id)),
  )
  // With several libraries, an obs column says which rows belong to each: one
  // named like a library column that names a library, else one that names
  // only libraries, as `spaceranger_id` can.
  const libraryColumn =
    libraryIds.length > 1
      ? visiumLibraryColumn(tracks.categoricalTracks, libraryIds)
      : null
  const libraryLabels = libraryColumn?.labels
  const continuous = (id: string) =>
    tracks.continuousTracks.find((track) => track.id === id)?.values ?? null
  const inTissue = continuous('in_tissue')

  return {
    libraries,
    defaultLibraryId:
      libraryIds.find(
        (id) => libraryLabels === undefined || libraryLabels.includes(id),
      ) ?? libraryIds[0]!,
    pixels: embedding.points,
    rowLibraries: libraryLabels ?? null,
    libraryColumn: libraryColumn?.id ?? null,
    // Unless no row is under tissue, in which case the column is ignored.
    inTissue: inTissue?.some((value) => value !== 0) === true ? inTissue : null,
    arrayRows: continuous('array_row'),
    arrayCols: continuous('array_col'),
  }
}

function visiumLibraryColumn(
  tracks: readonly H5adCategoricalTrack[],
  libraryIds: readonly string[],
): { readonly id: string; readonly labels: readonly (string | null)[] } | null {
  const libraries = new Set(libraryIds)
  const named = tracks.filter((track) => VISIUM_LIBRARY_COLUMNS.includes(track.id))
  const others = tracks.filter((track) => !VISIUM_LIBRARY_COLUMNS.includes(track.id))

  for (const track of named) {
    const labels = labelsByRow(track.values)
    if (labels.some((value) => value !== null && libraries.has(value))) {
      return { id: track.id, labels }
    }
  }

  for (const track of others) {
    const labels = labelsByRow(track.values)
    if (
      labels.some((value) => value !== null) &&
      labels.every((value) => value === null || libraries.has(value))
    ) {
      return { id: track.id, labels }
    }
  }

  return null
}

async function readVisiumLibrary(
  spatial: H5GroupLike,
  id: string,
): Promise<H5adVisiumLibrary> {
  const library = expectGroup(spatial.get(id), `/uns/spatial/${id}`)
  const scalefactorGroup = library.get('scalefactors')
  const metadataGroup = library.get('metadata')
  const metadata = isGroup(metadataGroup) ? await readScalarRecord(metadataGroup) : {}
  const imageGroup = library.get('images')
  const imagePaths: Partial<Record<VisiumImageKind, string>> = {}

  if (isGroup(imageGroup)) {
    for (const kind of VISIUM_IMAGE_KINDS) {
      const image = imageGroup.get(kind)
      const dimensions = isDataset(image) ? (image.shape?.length ?? 0) : 0

      if (dimensions === 2 || dimensions === 3) {
        imagePaths[kind] = `/uns/spatial/${id}/images/${kind}`
      }
    }
  }

  return {
    id,
    scalefactors: isGroup(scalefactorGroup)
      ? parseVisiumScalefactors(await readScalarRecord(scalefactorGroup))
      : {},
    imagePaths,
    ...stringEntry('chemistry', metadata.chemistry_description),
    ...stringEntry('softwareVersion', metadata.software_version),
  }
}

// Places one library's spots in micrometres. Rows of other libraries, and
// spots off the tissue unless `showOffTissue`, are left unplaced. The scale is
// fitted on the whole library, off-tissue spots included.
function placeVisiumView(
  source: H5adVisiumSource,
  view: AnnDataVisiumView,
): { readonly layout: H5adVisiumLayout; readonly coordinates: readonly DataPoint[] } {
  const library =
    source.libraries.find((candidate) => candidate.id === view.libraryId) ??
    source.libraries.find((candidate) => candidate.id === source.defaultLibraryId) ??
    source.libraries[0]!
  const { rowLibraries, inTissue, arrayRows, arrayCols } = source
  const inLibrary = (row: number) =>
    rowLibraries === null || rowLibraries[row] === library.id
  const lattice: VisiumLatticeSample[] | null =
    arrayRows === null || arrayCols === null ? null : []
  const centers: { x: number; y: number }[] = []
  let offTissueSpotCount = 0

  source.pixels.forEach((point, row) => {
    if (!inLibrary(row)) {
      return
    }

    centers.push(point)
    offTissueSpotCount += inTissue?.[row] === 0 ? 1 : 0
    lattice?.push({
      row: arrayRows?.[row] ?? Number.NaN,
      col: arrayCols?.[row] ?? Number.NaN,
      x: point.x,
      y: point.y,
    })
  })

  const showOffTissue = view.showOffTissue === true && offTissueSpotCount > 0
  const units = resolveVisiumUnits({
    scalefactors: library.scalefactors,
    lattice,
    centers,
  })
  const scale = units.micrometersPerPixel
  let spotCount = 0
  const coordinates = source.pixels.map((point, row) => {
    if (!inLibrary(row) || (!showOffTissue && inTissue?.[row] === 0)) {
      return UNPLACED_H5AD_POINT
    }

    spotCount += 1
    return { x: micrometers(point.x * scale), y: micrometers(point.y * scale) }
  })

  return {
    layout: {
      summary: {
        libraryId: library.id,
        libraryIds: source.libraries.map((candidate) => candidate.id),
        spotCount,
        offTissueSpotCount,
        showOffTissue,
        spotDiameterMicrometers: VISIUM_SPOT_DIAMETER_MICROMETERS,
        units,
        scalefactors: library.scalefactors,
        ...(library.chemistry === undefined ? {} : { chemistry: library.chemistry }),
        ...(library.softwareVersion === undefined
          ? {}
          : { softwareVersion: library.softwareVersion }),
      },
      imagePaths: library.imagePaths,
    },
    coordinates,
  }
}

function stringEntry<Key extends string>(
  key: Key,
  value: unknown,
): Partial<Record<Key, string>> {
  return typeof value === 'string' && value.trim().length > 0
    ? ({ [key]: value.trim() } as Partial<Record<Key, string>>)
    : {}
}

// Scalar datasets in a group, such as `uns/spatial/<library>/scalefactors`.
async function readScalarRecord(
  group: H5GroupLike,
): Promise<Readonly<Record<string, number | string>>> {
  const record: Record<string, number | string> = {}

  for (const key of group.keys()) {
    const dataset = group.get(key)

    if (!isDataset(dataset)) {
      continue
    }

    const value = await readDatasetValue(dataset)

    if (typeof value === 'number' || typeof value === 'string') {
      record[key] = value
    } else if (typeof value === 'bigint') {
      record[key] = Number(value)
    } else if (isNumericArray(value) && value.length > 0) {
      record[key] = numericValue(value, 0)
    }
  }

  return record
}

const UNPLACED_H5AD_POINT: DataPoint = {
  x: Number.NaN as DataPoint['x'],
  y: Number.NaN as DataPoint['y'],
}

function reportH5adProgress(
  onProgress: H5adLoadProgressReporter | undefined,
  message: string,
): void {
  onProgress?.(message)
}

// Tables inside a SpatialData or Atera store are placed by their store, so
// only .h5ad files and in-memory tables look for the Visium layout.
async function readH5adCacheFromGroup(
  url: string,
  file: H5GroupLike,
  resolveCoordinates?: AnnDataCoordinateResolver,
  onUnreadableColumn?: (key: string, error: ZarrChunkUnavailableError) => void,
  options: {
    readonly visiumLayout?: boolean
    // See `readMatrix`.
    readonly lazyMatrixAboveBytes?: number
    // As lazyMatrixAboveBytes, for layers and raw/X.
    readonly lazyLayerAboveBytes?: number
    // See `H5adLayerSource`.
    readonly layerSource?: H5adLayerSource
    // Passed to `resolveCoordinates`.
    readonly signal?: AbortSignal
    // See H5adDatasetOptions.skipObsColumns.
    readonly skipObsColumns?: boolean
  } = {},
): Promise<H5adCache> {
  const obs = expectGroup(file.get('/obs'), '/obs')
  const varGroup = expectGroup(file.get('/var'), '/var')
  // Reads that do not wait on each other start together, and are awaited in
  // the order they were read in before, so the same failure is reported
  // (O11 in the optimization pass). From a Zarr store each is a request.
  const varNamesRead = startedRead(readGeneNames(varGroup))
  const cellIds = uniqueNames(
    (await readDataframeIndex(obs, 'obs')).map((id, index) =>
      id.length === 0 ? `obs-${index}` : id,
    ),
    'obs',
  )
  const varNames = await varNamesRead
  const geneNames = uniqueNames(varNames.names, 'var')
  const embeddingOptions = readObsmEmbeddingOptions(file, cellIds.length)
  // Tables placed by their store take no manifest key.
  const coordinateKey =
    resolveCoordinates === undefined ? coordinateKeys.get(url) : undefined
  const uns = file.get('/uns')
  // A Visium table's spots are placed by its obs columns (readVisiumSource).
  const skipObsColumns =
    options.skipObsColumns === true &&
    (options.visiumLayout === false || !isGroup(file.get('/uns/spatial')))
  const observationTracksRead = startedRead(
    skipObsColumns
      ? Promise.resolve(NO_OBSERVATION_TRACKS)
      : readObservationTracks(
          obs,
          isGroup(uns) ? uns : null,
          cellIds.length,
          onUnreadableColumn,
        ),
  )
  const resolvedCoordinates =
    resolveCoordinates === undefined
      ? null
      : await resolveCoordinates(
          {
            cellIds,
            columnNames: obs
              .keys()
              .filter((key) => key !== '_index' && !key.startsWith('__')),
            readObsColumn: (key) => readObsColumnValues(obs, key, cellIds.length),
            readObsInstanceIds: (key) =>
              readObsColumnValues(obs, key, cellIds.length, { exactIntegers: true }),
            readObsmPoints: async () => {
              const coordinates = await readOverviewCoordinateEmbedding(
                file,
                embeddingOptions,
                cellIds,
                coordinateKey,
              ).catch(() => null)
              return coordinates?.embedding.points ?? null
            },
          },
          options.signal,
        )
  const obsmCoordinates =
    resolvedCoordinates === null
      ? await readOverviewCoordinateEmbedding(
          file,
          embeddingOptions,
          cellIds,
          coordinateKey,
        )
      : null
  const coordinateEmbedding = obsmCoordinates?.embedding ?? null
  const observationTracks = await observationTracksRead
  const visiumSource =
    coordinateEmbedding === null || options.visiumLayout === false
      ? null
      : await readVisiumSource(file, coordinateEmbedding, observationTracks)
  const visiumPlacement = visiumSource === null ? null : placeVisiumView(visiumSource, {})
  const coordinates =
    resolvedCoordinates ??
    visiumPlacement?.coordinates ??
    (coordinateEmbedding === null ? [] : embeddingToCoordinates(coordinateEmbedding))
  const matrix = await readMatrix(file, cellIds.length, geneNames.length, {
    ...(options.lazyMatrixAboveBytes === undefined
      ? {}
      : { lazyAboveBytes: options.lazyMatrixAboveBytes }),
  })

  return {
    url,
    cellIds,
    geneNames,
    geneAliases:
      varNames.indexNames === null
        ? new Map()
        : geneAliasesByName(geneNames, varNames.indexNames),
    geneSearchColumns: geneSearchColumnsOf(varGroup, varNames, geneNames.length),
    coordinates,
    coordinateEmbedding:
      resolvedCoordinates === null &&
      visiumPlacement === null &&
      coordinateEmbedding !== null &&
      isUnitlessEmbeddingKey(coordinateEmbedding.kind)
        ? coordinateEmbedding.kind
        : null,
    // Visium spots are placed on their slide, in 2D.
    depths: visiumPlacement === null ? (obsmCoordinates?.depths ?? null) : null,
    root: file,
    embeddingOptions,
    categoricalTracks: observationTracks.categoricalTracks,
    continuousTracks: observationTracks.continuousTracks,
    matrix,
    layers: createH5adLayers({
      source: options.layerSource ?? { openPaths: async () => file },
      rows: cellIds.length,
      geneNames,
      geneAliases:
        varNames.indexNames === null
          ? new Map()
          : geneAliasesByName(geneNames, varNames.indexNames),
      lazyAboveBytes: options.lazyLayerAboveBytes,
    }),
    extent: bboxForPoints(coordinates),
    visium: visiumPlacement?.layout ?? null,
    visiumSource,
  }
}

// The file's groups with these paths below the root, for a file whose load
// left them out: an H5 file worker's tree is walked only where the viewer
// reads. Zarr and in-memory tables hold every path already.
type H5adPathOpener = (paths: readonly string[]) => Promise<H5GroupLike>

// Where the layers and raw/X are looked for. `openNames` returns a root with
// `layers` and `raw/X` as far as telling what they are takes, and `openPaths`
// one with these paths whole. A source with every node known, or an H5 file
// worker that reads a path's tree in one request, needs only `openPaths`.
interface H5adLayerSource {
  readonly openPaths: H5adPathOpener
  readonly openNames?: () => Promise<H5GroupLike>
}

function createH5adLayers(options: {
  readonly source: H5adLayerSource
  readonly rows: number
  readonly geneNames: readonly string[]
  readonly geneAliases: ReadonlyMap<string, string>
  readonly lazyAboveBytes: number | undefined
}): H5adLayers {
  const { source, rows, lazyAboveBytes } = options
  let paths: Promise<readonly string[]> | null = null
  const matrices = new Map<string, Promise<H5adLayerMatrix>>()

  const readPaths = (): Promise<readonly string[]> => {
    paths ??= (source.openNames?.() ?? source.openPaths(['layers', 'raw/X']))
      .then(h5adMatrixPaths)
      .catch((error: unknown) => {
        paths = null
        throw error
      })
    return paths
  }

  const openMatrix = async (path: string): Promise<H5adLayerMatrix> => {
    const known = await readPaths()

    if (!known.includes(path)) {
      throw new Error(
        known.length === 0
          ? `The table has no ${path}: it has no layers or raw/X.`
          : `The table has no ${path}. It has ${known.join(', ')}.`,
      )
    }

    if (path === RAW_EXPRESSION_MATRIX) {
      const group = await source.openPaths(['raw/X', 'raw/var'])
      const rawVar = group.get('/raw/var')
      // raw keeps the genes from before filtering, so its own var names them.
      const named = isGroup(rawVar) ? await readGeneNames(rawVar) : null
      const geneNames =
        named === null ? options.geneNames : uniqueNames(named.names, 'raw/var')

      return {
        matrix: await readMatrix(group, rows, geneNames.length, { path, lazyAboveBytes }),
        geneNames,
        geneAliases:
          named === null
            ? options.geneAliases
            : named.indexNames === null
              ? new Map()
              : geneAliasesByName(geneNames, named.indexNames),
        path,
      }
    }

    const group = await source.openPaths([path.slice(1)])

    return {
      matrix: await readMatrix(group, rows, options.geneNames.length, {
        path,
        lazyAboveBytes,
      }),
      geneNames: options.geneNames,
      geneAliases: options.geneAliases,
      path,
    }
  }

  return {
    paths: readPaths,
    matrix: (path) => {
      let matrix = matrices.get(path)

      if (matrix === undefined) {
        matrix = openMatrix(path).catch((error: unknown) => {
          matrices.delete(path)
          throw error
        })
        matrices.set(path, matrix)
      }

      return matrix
    },
  }
}

// The paths of the matrices under layers, then /raw/X when it is there. Other
// entries, such as a 1-D array, are left out.
function h5adMatrixPaths(root: H5GroupLike): readonly string[] {
  const layers = root.get('/layers')
  const names = isGroup(layers)
    ? layers.keys().filter((name) => isH5adMatrixNode(layers.get(name)))
    : []
  const paths = names.map(layerExpressionMatrix)

  return isH5adMatrixNode(root.get('/raw/X')) ? [...paths, RAW_EXPRESSION_MATRIX] : paths
}

function isH5adMatrixNode(node: unknown): boolean {
  if (isDataset(node)) return node.shape?.length === 2

  const encoding = isGroup(node) ? readStringAttribute(node, 'encoding-type') : undefined
  return encoding === 'csr_matrix' || encoding === 'csc_matrix'
}

// What the Python console calls raw/X; a layer it names by its own name.
const RAW_LAYER = 'raw'

function consoleLayerName(path: string): string {
  return expressionMatrixLayerName(path) ?? RAW_LAYER
}

// The matrix at `path`: /X, /raw/X or /layers/<name>.
async function h5adMatrixAt(cache: H5adCache, path: string): Promise<H5adLayerMatrix> {
  if (!isExpressionMatrixPath(path)) {
    throw new Error(`${path} is not an expression matrix path.`)
  }

  return path === DEFAULT_EXPRESSION_MATRIX
    ? {
        matrix: cache.matrix,
        geneNames: cache.geneNames,
        geneAliases: cache.geneAliases,
        path,
      }
    : cache.layers.matrix(path)
}

// The matrix a read names, and how a gene error names it: its path, or for
// the console's `layer` the words it has always used.
async function h5adMatrixFor(
  cache: H5adCache,
  choice: H5adMatrixChoice,
): Promise<H5adLayerMatrix & { readonly label: string }> {
  if (choice.matrix !== undefined) {
    const matrix = await h5adMatrixAt(cache, choice.matrix)
    return { ...matrix, label: matrix.path }
  }

  const { layer } = choice

  if (layer === undefined) {
    return {
      ...(await h5adMatrixAt(cache, DEFAULT_EXPRESSION_MATRIX)),
      label: 'the expression matrix',
    }
  }

  const path = layer === RAW_LAYER ? RAW_EXPRESSION_MATRIX : layerExpressionMatrix(layer)
  const known = await cache.layers.paths()

  if (!known.includes(path)) {
    const names = known.map(consoleLayerName)

    throw new Error(
      names.length === 0
        ? `The table has no layer "${layer}": it has no layers or raw.`
        : `The table has no layer "${layer}". It has ${names.map((name) => `"${name}"`).join(', ')}.`,
    )
  }

  return {
    ...(await cache.layers.matrix(path)),
    label: layer === RAW_LAYER ? 'raw/X' : `layer "${layer}"`,
  }
}

class HydratedH5adGroup implements H5GroupLike {
  readonly attrs?: Readonly<Record<string, H5AttributeLike>>
  readonly children: ReadonlyMap<string, unknown>

  constructor(
    attrs: Readonly<Record<string, H5AttributeLike>>,
    children: ReadonlyMap<string, unknown>,
  ) {
    this.attrs = attrs
    this.children = children
  }

  keys(): string[] {
    return Array.from(this.children.keys())
  }

  get(path: string): unknown {
    const parts = normalizeH5Path(path)

    if (parts.length === 0) {
      return this
    }

    return hydratedH5adGroupGet(this, parts)
  }
}

function hydratedH5adGroupGet(
  group: HydratedH5adGroup,
  parts: readonly string[],
): unknown {
  let current: unknown = group

  for (const part of parts) {
    if (!isGroup(current)) {
      return undefined
    }

    current =
      current instanceof HydratedH5adGroup
        ? current.children.get(part)
        : current.get(part)
  }

  return current
}

export interface H5adReferenceIndex {
  readonly nodeKinds: ReadonlyMap<string, 'array' | 'group'>
  readonly childrenByPath: ReadonlyMap<string, readonly string[]>
}

interface ZarrAnnDataLocation {
  readonly store: zarr.Readable
  readonly zarrFormat: 2 | 3
  readonly rootPath: string
}

function zarrAnnDataNodeLocation(
  location: ZarrAnnDataLocation,
  path: string,
): zarr.Location<zarr.Readable> {
  const fullPath = joinZarrPath(location.rootPath, path)
  // resolve() parses the path as a URL, which trims the trailing spaces of a
  // name such as the obs column 'Norm. Sample Stage  '. Percent-encoded
  // segments survive and are decoded back to their names.
  return fullPath === ''
    ? zarr.root(location.store)
    : zarr
        .root(location.store)
        .resolve(fullPath.split('/').map(encodeURIComponent).join('/'))
}

async function hydrateZarrAnnDataGroup(
  location: ZarrAnnDataLocation,
  index: H5adReferenceIndex,
  path: string,
): Promise<H5GroupLike> {
  const nodeLocation = zarrAnnDataNodeLocation(location, path)
  const group =
    location.zarrFormat === 3
      ? await zarr.open.v3(nodeLocation, { kind: 'group' })
      : await zarr.open.v2(nodeLocation, { kind: 'group' })
  const children = new Map<string, unknown>()

  for (const childName of index.childrenByPath.get(path) ?? []) {
    const childPath = joinZarrPath(path, childName)
    const childKind = index.nodeKinds.get(childPath)

    if (childKind === 'group') {
      children.set(childName, await hydrateZarrAnnDataGroup(location, index, childPath))
      continue
    }

    if (childKind === 'array') {
      const dataset = await hydrateZarrAnnDataDataset(location, childPath).catch(
        (error: unknown) => {
          // uns holds analysis results the viewer mostly ignores, such as
          // scanpy's rank_genes_groups record arrays, whose structured dtype
          // zarrita cannot open. Such arrays are left out rather than failing
          // the table.
          if (childPath.startsWith('uns/')) {
            return null
          }

          throw error
        },
      )

      if (dataset !== null) {
        children.set(childName, dataset)
      }
    }
  }

  return new HydratedH5adGroup(h5AttrsFromRecord(group.attrs), children)
}

// A root group holding only these paths, each opened from the nodes the index
// knows: the groups between them and the root are made plain, with no
// attributes. A path the store does not have is left out.
async function hydrateZarrAnnDataPaths(
  location: ZarrAnnDataLocation,
  index: H5adReferenceIndex,
  paths: readonly string[],
): Promise<H5GroupLike> {
  const root = new Map<string, unknown>()
  const parents = new Map<string, Map<string, unknown>>()

  for (const path of paths) {
    const kind = index.nodeKinds.get(path)

    if (kind === undefined) continue

    const node =
      kind === 'group'
        ? await hydrateZarrAnnDataGroup(location, index, path)
        : await hydrateZarrAnnDataDataset(location, path)
    const parts = path.split('/')
    const name = parts.pop() ?? path
    let children = root
    let parentPath = ''

    for (const part of parts) {
      parentPath = parentPath === '' ? part : `${parentPath}/${part}`
      let next = parents.get(parentPath)

      if (next === undefined) {
        next = new Map()
        parents.set(parentPath, next)
        children.set(part, new HydratedH5adGroup({}, next))
      }

      children = next
    }

    children.set(name, node)
  }

  return new HydratedH5adGroup({}, root)
}

async function hydrateZarrAnnDataDataset(
  location: ZarrAnnDataLocation,
  path: string,
): Promise<H5DatasetLike> {
  const nodeLocation = zarrAnnDataNodeLocation(location, path)
  const array: H5adZarrArray =
    location.zarrFormat === 3
      ? await zarr.open.v3(nodeLocation, { kind: 'array' })
      : await zarr.open.v2(nodeLocation, { kind: 'array' })
  const source = { kind: 'zarr', array } as const

  return {
    attrs: h5AttrsFromRecord(array.attrs),
    shape: array.shape,
    value: undefined,
    source,
  }
}

function h5adReferenceIndexFromSpec(spec: unknown): H5adReferenceIndex {
  const refs = objectRecord(objectRecord(spec, 'H5AD reference spec').refs, 'refs')
  const nodeKinds = new Map<string, 'array' | 'group'>()
  const childrenByPath = new Map<string, Set<string>>()

  for (const rawKey of Object.keys(refs)) {
    const key = rawKey.replace(/^\/+/, '')
    const metadataMatch = /^(.*?)(?:\/)?\.(zarray|zgroup)$/.exec(key)

    if (metadataMatch === null) {
      continue
    }

    const path = normalizeZarrPath(metadataMatch[1] ?? '')
    const kind = metadataMatch[2] === 'zarray' ? 'array' : 'group'
    nodeKinds.set(path, kind)

    if (path === '') {
      continue
    }

    const parts = path.split('/')
    const childName = parts.at(-1)

    if (childName === undefined) {
      continue
    }

    const parentPath = parts.slice(0, -1).join('/')
    const children = childrenByPath.get(parentPath) ?? new Set<string>()
    children.add(childName)
    childrenByPath.set(parentPath, children)
  }

  return {
    nodeKinds,
    childrenByPath: new Map(
      Array.from(childrenByPath, ([path, children]) => [
        path,
        Array.from(children).sort((left, right) => left.localeCompare(right)),
      ]),
    ),
  }
}

function annDataIndexFromNodes(
  nodes: readonly AnnDataZarrNode[],
  rootPath: string,
): H5adReferenceIndex {
  const nodeKinds = new Map<string, 'array' | 'group'>()
  const childrenByPath = new Map<string, Set<string>>()
  const prefix = rootPath === '' ? '' : `${rootPath}/`

  for (const node of nodes) {
    const fullPath = normalizeZarrPath(node.path)

    if (prefix !== '' && !fullPath.startsWith(prefix)) {
      continue
    }

    const path = fullPath.slice(prefix.length)

    if (path === '') {
      continue
    }

    nodeKinds.set(path, node.kind)
    const parts = path.split('/')
    const childName = parts.at(-1)

    if (childName === undefined) {
      continue
    }

    const parentPath = parts.slice(0, -1).join('/')
    const children = childrenByPath.get(parentPath) ?? new Set<string>()
    children.add(childName)
    childrenByPath.set(parentPath, children)
  }

  return {
    nodeKinds,
    childrenByPath: new Map(
      Array.from(childrenByPath, ([path, children]) => [
        path,
        Array.from(children).sort((left, right) => left.localeCompare(right)),
      ]),
    ),
  }
}

function h5adReferenceSpecWithTarget(
  spec: Record<string, unknown>,
  targetUrl: string,
): Record<string, unknown> {
  const refs = objectRecord(spec.refs, 'refs')
  const targetedRefs: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(refs)) {
    targetedRefs[key] = h5adReferenceEntryWithTarget(value, targetUrl)
  }

  return { ...spec, refs: targetedRefs }
}

// ReferenceStore looks a key up by its request URL's pathname, which is
// percent-encoded, so a key with a space (an obs column such as
// "Cancer Epithelial") would never be found. Store each key in that form.
function h5adReferenceStoreSpec(spec: Record<string, unknown>): Record<string, unknown> {
  const refs = objectRecord(spec.refs, 'refs')
  const storeRefs: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(refs)) {
    storeRefs[referenceStoreKey(key)] = value
  }

  return { ...spec, refs: storeRefs }
}

function referenceStoreKey(key: string): string {
  return new URL(key.replace(/^\/+/, ''), 'https://ref.invalid/').pathname.slice(1)
}

function h5adReferenceEntryWithTarget(value: unknown, targetUrl: string): unknown {
  if (!Array.isArray(value)) {
    return value
  }

  if (value.length !== 1 && value.length !== 3) {
    return value
  }

  return typeof value[0] === 'string' || value[0] === null
    ? [targetUrl, ...value.slice(1)]
    : value
}

function h5AttrsFromRecord(
  attrs: Readonly<Record<string, unknown>>,
): Readonly<Record<string, H5AttributeLike>> {
  const h5Attrs: Record<string, H5AttributeLike> = {}

  for (const [key, value] of Object.entries(attrs)) {
    h5Attrs[key] = { value }
  }

  return h5Attrs
}

function normalizeH5Path(path: string): readonly string[] {
  return path
    .replace(/^\/+/, '')
    .split('/')
    .filter((part) => part.length > 0)
}

function normalizeZarrPath(path: string): string {
  return path.replace(/^\/+|\/+$/g, '')
}

function joinZarrPath(parent: string, child: string): string {
  return parent.length === 0 ? child : `${parent}/${child}`
}

export function h5adReferenceUrl(url: string): string {
  return h5adSiblingUrl(url, '.json')
}

function h5adIcechunkUrl(url: string): string {
  return h5adSiblingUrl(url, '.icechunk')
}

// The H5AD URL's path plus `suffix`, keeping its query string (a presigned
// URL's), but not the version an S3 address names: the companion has its own.
function h5adSiblingUrl(url: string, suffix: string): string {
  try {
    const parsed = new URL(unversionedS3Url(url))
    parsed.pathname = `${parsed.pathname}${suffix}`
    return parsed.toString()
  } catch {
    return `${url}${suffix}`
  }
}

function referenceStoreFetch(
  fetcher: typeof fetch,
): (request: Request) => Promise<Response> {
  const limit = createAsyncLimiter(H5AD_REFERENCE_FETCH_CONCURRENCY)

  return (request: Request) =>
    limit(() => {
      const resolvedUrl = ReferenceStore.resolveUri(request.url)
      const resolvedRequest =
        resolvedUrl === request.url ? request : new Request(resolvedUrl, request)
      return fetchWithRetry(resolvedRequest, undefined, { fetcher })
    })
}

function objectRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }

  throw new Error(`Expected ${label} to be an object.`)
}

async function readDataframeIndex(
  group: H5GroupLike,
  label: string,
): Promise<readonly string[]> {
  return (await readDataframeIndexColumn(group, label)).values
}

// The dataframe's index, and the key it is stored under.
async function readDataframeIndexColumn(
  group: H5GroupLike,
  label: string,
): Promise<{ readonly key: string; readonly values: readonly string[] }> {
  const indexKey = readStringAttribute(group, '_index')
  const candidateKeys = [
    indexKey,
    '_index',
    'index',
    `${label}_names`,
    label === 'obs' ? 'cell_id' : 'gene_ids',
  ].filter((key): key is string => key !== undefined)

  for (const key of candidateKeys) {
    const entity = group.get(key)

    if (isDataset(entity)) {
      return {
        key,
        values: readStringArray(await readDatasetValue(entity), `/${label}/${key}`),
      }
    }

    if (isNullableArrayGroup(entity)) {
      return {
        key,
        values: readStringArray(
          await readNullableArray(entity, `/${label}/${key}`),
          `/${label}/${key}`,
        ),
      }
    }
  }

  throw new Error(`H5AD /${label} dataframe does not expose a readable index column.`)
}

// The first gene-name column with one value per gene and at least one
// non-empty value replaces the var index; `indexNames` is then the index,
// otherwise null, and `column` names the column. Categorical columns
// (CELLxGENE stores `feature_name` that way) are decoded, and missing codes
// become empty names, which `uniqueNames` replaces with `var-N`.
async function readGeneNames(varGroup: H5GroupLike): Promise<{
  readonly names: readonly string[]
  readonly indexNames: readonly string[] | null
  readonly indexKey: string
  readonly column: string | null
}> {
  const index = await readDataframeIndexColumn(varGroup, 'var')

  for (const key of ['gene_symbols', 'gene_symbol', 'feature_name', 'name']) {
    const values = await readGeneNameColumn(varGroup, key)

    if (
      values !== null &&
      values.length === index.values.length &&
      values.some((value) => value !== '')
    ) {
      return { names: values, indexNames: index.values, indexKey: index.key, column: key }
    }
  }

  return { names: index.values, indexNames: null, indexKey: index.key, column: null }
}

// The var columns the gene search can match besides the names: the index,
// when a column names the genes, then each column that holds text (by its
// AnnData encoding, or for older files without one, any but a Zarr number
// array), in the group's order. Only metadata is read. The index is matched
// by default, as `geneAliases` holds it.
function geneSearchColumnsOf(
  varGroup: H5GroupLike,
  names: { readonly indexKey: string; readonly column: string | null },
  geneCount: number,
): GeneSearchColumns {
  const columns: GeneSearchColumn[] =
    names.column === null ? [] : [{ key: names.indexKey, index: true }]
  const categories = varGroup.get('__categories')

  for (const key of varGroup.keys()) {
    if (key === names.indexKey || key === names.column || key.startsWith('__')) {
      continue
    }

    if (
      isVarTextColumn(
        varGroup.get(key),
        geneCount,
        isGroup(categories) && isDataset(categories.get(key)),
      )
    ) {
      columns.push({ key, index: false })
    }
  }

  return { columns, column: names.column === null ? null : names.indexKey }
}

function isVarTextColumn(
  entity: unknown,
  geneCount: number,
  hasCategories: boolean,
): boolean {
  if (isCategoricalGroup(entity)) {
    return true
  }

  if (isGroup(entity)) {
    return readStringAttribute(entity, 'encoding-type') === 'nullable-string-array'
  }

  if (
    !isDataset(entity) ||
    (entity.shape !== null &&
      (entity.shape.length !== 1 || entity.shape[0] !== geneCount))
  ) {
    return false
  }

  if (hasCategories) {
    return true
  }

  const encodingType = readStringAttribute(entity, 'encoding-type')

  if (encodingType !== undefined) {
    return encodingType === 'string-array'
  }

  if (isZarrDataset(entity)) {
    return !/^(u?int\d+|float\d+|bool)$/.test(entity.source.array.dtype)
  }

  return entity.value === undefined || !isNumericArray(entity.value)
}

async function readGeneNameColumn(
  varGroup: H5GroupLike,
  key: string,
): Promise<readonly string[] | null> {
  const entity = varGroup.get(key)

  if (isCategoricalGroup(entity)) {
    const { codes, categories } = await readCategoricalGroup(entity, `/var/${key}`)
    return Array.from(
      { length: codes.length },
      (_value, index) => categoricalLabel(codes, categories, index) ?? '',
    )
  }

  if (isNullableArrayGroup(entity)) {
    return readStringArray(await readNullableArray(entity, `/var/${key}`), `/var/${key}`)
  }

  if (!isDataset(entity)) {
    return null
  }

  const value = await readDatasetValue(entity)
  const categories = await readDataframeCategories(varGroup, key, 'var')

  if (categories !== null && isNumericArray(value)) {
    return Array.from(
      { length: value.length },
      (_item, index) => categoricalLabel(value, categories, index) ?? '',
    )
  }

  return readStringArray(value, `/var/${key}`)
}

// Var index names for the genes whose display name differs, so a gene listed
// by symbol can still be found by its Ensembl ID.
function geneAliasesByName(
  geneNames: readonly string[],
  indexNames: readonly string[],
): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>()

  geneNames.forEach((name, index) => {
    const alias = indexNames[index]?.trim() ?? ''

    if (alias !== '' && alias !== name) {
      aliases.set(name, alias)
    }
  })

  return aliases
}

function readObsmEmbeddingOptions(
  file: H5GroupLike,
  cellCount: number,
): readonly AnalysisEmbeddingOption[] {
  const obsm = expectGroup(file.get('/obsm'), '/obsm')
  const embeddings: AnalysisEmbeddingOption[] = []

  for (const key of obsm.keys()) {
    const dataset = obsm.get(key)

    if (!isDataset(dataset)) {
      continue
    }

    if (!isObsmEmbeddingDataset(key, dataset, cellCount)) {
      continue
    }

    embeddings.push({
      kind: key,
      label: analysisEmbeddingLabel(key),
      sourcePath: `/obsm/${key}`,
    })
  }

  return embeddings.sort(compareH5adEmbeddings)
}

// AnnData names embeddings `X_<name>` (scanpy, CELLxGENE); other writers use
// bare `spatial`, `umap`, `tsne` or `pca`. Other obsm matrices hold per-cell
// values, such as cell2location's cell-type abundances, not coordinates.
function isObsmEmbeddingDataset(
  key: string,
  dataset: H5DatasetLike,
  cellCount: number,
): boolean {
  if (!/^X_/i.test(key) && !/^(?:spatial|umap|tsne|pca)$/i.test(key)) {
    return false
  }

  const shape = dataset.shape

  if (shape === null || shape.length !== 2) {
    return false
  }

  const rows = readShapeDimension(shape, 0, `/obsm/${key}`)
  const cols = readShapeDimension(shape, 1, `/obsm/${key}`)

  return rows === cellCount && cols >= 2
}

async function readObsmEmbeddingFromRoot(
  file: H5GroupLike,
  key: string,
  cellIds: readonly string[],
  rows?: Uint32Array,
): Promise<AnalysisEmbedding> {
  return readObsmEmbedding(
    key,
    expectDataset(file.get(`/obsm/${key}`), `/obsm/${key}`),
    cellIds,
    rows,
  )
}

// An obsm matrix's first two columns as an embedding of the cells it places,
// those of `rows` when given: a row whose x or y is NaN or infinite is a cell
// the matrix leaves out, as CELLxGENE files hold NaN for spots off the tissue.
async function readObsmEmbedding(
  key: string,
  dataset: H5DatasetLike,
  cellIds: readonly string[],
  rows?: Uint32Array,
): Promise<AnalysisEmbedding> {
  const { values, cols } = await readObsmMatrix(key, dataset, cellIds.length)
  const points: AnalysisEmbeddingPoint[] = []
  const addRow = (row: number) => {
    const x = numericValue(values, row * cols)
    const y = numericValue(values, row * cols + 1)

    if (Number.isFinite(x) && Number.isFinite(y)) {
      points.push({ id: cellIds[row]!, x, y })
    }
  }

  if (rows === undefined) {
    for (let row = 0; row < cellIds.length; row += 1) addRow(row)
  } else {
    for (const row of rows) addRow(row)
  }

  if (points.length === 0) {
    throw new Error(`H5AD /obsm/${key} places no cells: every x or y is NaN or infinite.`)
  }

  return {
    kind: key,
    label: analysisEmbeddingLabel(key),
    sourcePath: `/obsm/${key}`,
    points,
  }
}

// An obsm matrix's first two columns as an embedding and, for a spatial one
// with a third column, each cell's z: cells placed in 3D.
// With `spatial`, a third column is a depth whatever the key.
async function readObsmCoordinates(
  key: string,
  dataset: H5DatasetLike,
  cellIds: readonly string[],
  options: { readonly spatial?: boolean } = {},
): Promise<H5adCoordinateEmbedding> {
  const { values, rows, cols } = await readObsmMatrix(key, dataset, cellIds.length)

  const points = cellIds.map((cellId, row) => {
    const x = numericValue(values, row * cols)
    const y = numericValue(values, row * cols + 1)

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`H5AD /obsm/${key} contains non-finite coordinates.`)
    }

    return { id: cellId, x, y }
  })

  return {
    embedding: {
      kind: key,
      label: analysisEmbeddingLabel(key),
      sourcePath: `/obsm/${key}`,
      points,
    },
    depths:
      cols >= 3 && (options.spatial === true || H5AD_SPATIAL_KEYS.has(key))
        ? obsmDepths(values, rows, cols)
        : null,
  }
}

// An obsm matrix with a row per cell and at least two columns, row-major.
async function readObsmMatrix(
  key: string,
  dataset: H5DatasetLike,
  cellCount: number,
): Promise<{
  readonly values: NumericArrayLike
  readonly rows: number
  readonly cols: number
}> {
  const shape = dataset.shape

  if (shape === null || shape.length !== 2) {
    throw new Error(`H5AD /obsm/${key} is not a 2D matrix.`)
  }

  const rows = readShapeDimension(shape, 0, `/obsm/${key}`)
  const cols = readShapeDimension(shape, 1, `/obsm/${key}`)

  if (rows !== cellCount || cols < 2) {
    throw new Error(`H5AD /obsm/${key} does not match the cell count.`)
  }

  const values = readNumericArray(await readDatasetValue(dataset), `/obsm/${key}`)

  if (values.length < rows * cols) {
    throw new Error(`H5AD /obsm/${key} is shorter than its declared shape.`)
  }

  return { values, rows, cols }
}

// The third column, or null when any value is not finite or all are the
// same, as when a writer pads 2D coordinates with a column of zeros.
function obsmDepths(
  values: NumericArrayLike,
  rows: number,
  cols: number,
): Float32Array | null {
  const depths = new Float32Array(rows)
  let min = Infinity
  let max = -Infinity

  for (let row = 0; row < rows; row += 1) {
    const z = numericValue(values, row * cols + 2)
    if (!Number.isFinite(z)) return null

    depths[row] = z
    min = Math.min(min, z)
    max = Math.max(max, z)
  }

  return max > min ? depths : null
}

// The manifest's `coordinateKey`, else the first of H5AD_COORDINATE_KEYS the
// table has.
async function readOverviewCoordinateEmbedding(
  file: H5GroupLike,
  embeddings: readonly AnalysisEmbeddingOption[],
  cellIds: readonly string[],
  coordinateKey?: string,
): Promise<H5adCoordinateEmbedding> {
  // Any matrix, not only one named as an embedding.
  if (coordinateKey !== undefined) {
    const obsm = expectGroup(file.get('/obsm'), '/obsm')
    const dataset = obsm.keys().includes(coordinateKey)
      ? obsm.get(coordinateKey)
      : undefined

    if (!isDataset(dataset)) {
      throw new Error(
        `H5AD file has no 2D coordinate matrix at /obsm/${coordinateKey}, which the dataset manifest names as options.coordinateKey.`,
      )
    }

    return readObsmCoordinates(coordinateKey, dataset, cellIds, { spatial: true })
  }

  for (const key of H5AD_COORDINATE_KEYS) {
    const embedding = embeddings.find((candidate) => candidate.kind === key)

    if (embedding !== undefined) {
      return readObsmCoordinates(
        embedding.kind,
        expectDataset(file.get(`/obsm/${embedding.kind}`), `/obsm/${embedding.kind}`),
        cellIds,
      )
    }
  }

  throw new Error(
    `H5AD file needs a 2D coordinate matrix at one of ${H5AD_COORDINATE_KEYS.map(
      (key) => `/obsm/${key}`,
    ).join(', ')}.`,
  )
}

function embeddingToCoordinates(embedding: AnalysisEmbedding): readonly DataPoint[] {
  return embedding.points.map((point) => ({
    x: micrometers(point.x),
    y: micrometers(point.y),
  }))
}

function compareH5adEmbeddings(
  left: AnalysisEmbeddingOption,
  right: AnalysisEmbeddingOption,
): number {
  const leftRank = h5adEmbeddingDisplayRank(left.kind)
  const rightRank = h5adEmbeddingDisplayRank(right.kind)

  if (leftRank !== rightRank) {
    return leftRank - rightRank
  }

  return left.kind.localeCompare(right.kind)
}

function h5adEmbeddingDisplayRank(kind: string): number {
  const index = H5AD_EMBEDDING_DISPLAY_KEYS.findIndex((key) => key === kind)
  return index < 0 ? H5AD_EMBEDDING_DISPLAY_KEYS.length : index
}

// Obs columns read at once. From a Zarr store a categorical column is two
// requests, and Chromium sends six at a time to an HTTP/1.1 host.
const OBS_COLUMN_READ_CONCURRENCY = 4

const NO_OBSERVATION_TRACKS = {
  categoricalTracks: [],
  continuousTracks: [],
} as const

async function readObservationTracks(
  obs: H5GroupLike,
  // For scanpy's category colours; null when the table has no uns.
  uns: H5GroupLike | null,
  rowCount: number,
  onUnreadableColumn?: (key: string, error: ZarrChunkUnavailableError) => void,
): Promise<{
  readonly categoricalTracks: readonly H5adCategoricalTrack[]
  readonly continuousTracks: readonly H5adContinuousTrack[]
}> {
  const indexKey = readStringAttribute(obs, '_index')
  const columnOrder = readStringArrayAttribute(obs, 'column-order')
  const keys =
    columnOrder.length > 0
      ? columnOrder
      : obs
          .keys()
          .filter((key) => key !== indexKey && key !== '_index' && !key.startsWith('__'))
  // A few columns at a time, kept in the file's order.
  const tracks = await mapWithConcurrency(keys, OBS_COLUMN_READ_CONCURRENCY, (key) =>
    readObservationTrack(obs, uns, key, indexKey, rowCount, onUnreadableColumn),
  )

  return {
    categoricalTracks: tracks.filter(
      (track): track is H5adCategoricalTrack =>
        track !== null && 'categoryCount' in track,
    ),
    continuousTracks: tracks.filter(
      (track): track is H5adContinuousTrack =>
        track !== null && !('categoryCount' in track),
    ),
  }
}

// One obs column's track, or null when it has none.
async function readObservationTrack(
  obs: H5GroupLike,
  uns: H5GroupLike | null,
  key: string,
  indexKey: string | undefined,
  rowCount: number,
  onUnreadableColumn?: (key: string, error: ZarrChunkUnavailableError) => void,
): Promise<H5adCategoricalTrack | H5adContinuousTrack | null> {
  try {
    const entity = obs.get(key)

    if (entity === null || entity === undefined || key === indexKey) {
      return null
    }

    if (isCategoricalGroup(entity)) {
      // Read alongside the codes: from a Zarr store each is a request.
      const unsColorsRead = startedRead(readUnsColorStrings(uns, key))
      const { codes, categories } = await readCategoricalGroup(entity, `/obs/${key}`)

      if (codes.length !== rowCount) {
        return null
      }

      const colors =
        (await readCategoryColors(entity, `/obs/${key}`, categories.length)) ??
        unsCategoryColors(await unsColorsRead, categories.length)
      return {
        id: key,
        label: key,
        categoryCount: categories.length,
        values: {
          kind: 'codes',
          codes,
          categories,
          ...(colors === null ? {} : { colors }),
        },
      }
    }

    let entityValue: unknown

    if (isNullableArrayGroup(entity)) {
      const values = await readNullableArray(entity, `/obs/${key}`)

      if (values.length !== rowCount) {
        return null
      }

      entityValue = values
    } else {
      if (!isDataset(entity)) {
        return null
      }

      const shape = entity.shape

      if (shape === null || readShapeDimension(shape, 0, `/obs/${key}`) !== rowCount) {
        return null
      }

      const valueRead = startedRead(readDatasetValue(entity))
      const categories = await readDataframeCategories(obs, key)
      entityValue = await valueRead

      if (categories !== null && isNumericArray(entityValue)) {
        const codes = readNumericArray(entityValue, `/obs/${key}`)

        return {
          id: key,
          label: key,
          categoryCount: categories.length,
          values: { kind: 'codes', codes, categories },
        }
      }
    }

    if (isNumericArray(entityValue)) {
      const values = float64Column(readNumericArray(entityValue, `/obs/${key}`))
      // A loop, not Math.min(...values): spreading a column of more than
      // about 120,000 cells overflows the call stack.
      let min = Number.POSITIVE_INFINITY
      let max = Number.NEGATIVE_INFINITY

      for (const value of values) {
        if (Number.isFinite(value)) {
          min = Math.min(min, value)
          max = Math.max(max, value)
        }
      }

      return min > max ? null : { id: key, label: key, values, min, max }
    }

    const labels = readStringArray(entityValue, `/obs/${key}`)

    return labels.length === rowCount
      ? {
          id: key,
          label: key,
          categoryCount: countUniqueLabels(labels),
          values: { kind: 'strings', strings: labels },
        }
      : null
  } catch (error) {
    // Optional columns with unreadable chunks are skipped when the caller
    // can report them; other failures still fail the load.
    if (
      onUnreadableColumn === undefined ||
      !(error instanceof ZarrChunkUnavailableError)
    ) {
      throw error
    }

    onUnreadableColumn(key, error)
    return null
  }
}

// A read started now and awaited later, after reads started before it: until
// then a failure is held for that await rather than reported as unhandled.
function startedRead<T>(read: Promise<T>): Promise<T> {
  read.catch(() => undefined)
  return read
}

// The file's size from a HEAD, or null when the host gives none.
async function readH5adSize(
  url: string,
  fetcher: typeof fetch,
  onProgress: H5adLoadProgressReporter | undefined,
  signal: AbortSignal | undefined,
): Promise<number | null> {
  reportH5adProgress(onProgress, 'H5AD size check started')
  const headResponse = await fetchH5adHead(url, fetcher).catch(() => null)
  throwIfAborted(signal)
  return headResponse?.ok === true ? readContentLength(headResponse.headers) : null
}

// The file's size, its whole bytes, and its reference file are read through
// fetchWithRetry (O7): an attempt ends after 30 s with no bytes, its body
// included, and is tried again, three attempts in all.
async function fetchH5adHead(url: string, fetcher: typeof fetch): Promise<Response> {
  return fetchWithRetry(
    url,
    {},
    { fetcher: (input, init) => fetchHead(fetcher, String(input), init) },
  )
}

async function fetchH5adFile(url: string, fetcher: typeof fetch): Promise<Response> {
  return fetchWithRetry(url, {}, { fetcher })
}

async function fetchH5adReferenceFile(
  url: string,
  fetcher: typeof fetch,
): Promise<Response> {
  return fetchWithRetry(url, {}, { fetcher })
}

async function readH5adResponseBytes(
  url: string,
  response: Response,
): Promise<Uint8Array> {
  const declaredByteLength = readContentLength(response.headers)

  if (declaredByteLength !== null) {
    throwIfH5adFileTooLarge(url, declaredByteLength)
  }

  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    throwIfH5adFileTooLarge(url, bytes.byteLength)
    return bytes
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let byteLength = 0

  while (true) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    byteLength += value.byteLength

    if (byteLength > H5AD_MAX_FILE_BYTES) {
      try {
        await reader.cancel()
      } catch {
        // The size-limit error is more useful than a stream cleanup failure.
      }

      throw new H5adFileSizeLimitExceededError(url, byteLength)
    }

    chunks.push(value)
  }

  const bytes = new Uint8Array(byteLength)
  let offset = 0

  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  return bytes
}

function readContentLength(headers: Headers): number | null {
  const value = headers.get('content-length')

  if (value === null) {
    return null
  }

  const byteLength = Number(value)
  return Number.isFinite(byteLength) && byteLength >= 0 ? byteLength : null
}

function throwIfH5adFileTooLarge(url: string, byteLength: number): void {
  if (byteLength > H5AD_MAX_FILE_BYTES) {
    throw new H5adFileSizeLimitExceededError(url, byteLength)
  }
}

function countLabel(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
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

  return `${byteLength.toLocaleString()} B`
}

async function readDataframeCategories(
  dataframe: H5GroupLike,
  key: string,
  label: 'obs' | 'var' = 'obs',
): Promise<readonly string[] | null> {
  const categoryGroup = dataframe.get('__categories')

  if (!isGroup(categoryGroup)) {
    return null
  }

  const categoryDataset = categoryGroup.get(key)

  if (!isDataset(categoryDataset)) {
    return null
  }

  const categories = readCategoryLabels(
    await readDatasetValue(categoryDataset),
    `/${label}/__categories/${key}`,
  )
  return categories.length === 0 ? null : categories
}

// An AnnData categorical column: a group with integer `codes` and its
// `categories`.
async function readCategoricalGroup(
  group: H5GroupLike,
  path: string,
): Promise<{
  readonly codes: NumericArrayLike
  readonly categories: readonly string[]
}> {
  const codesDataset = expectDataset(group.get('codes'), `${path}/codes`)
  const categoriesRead = startedRead(
    readDatasetValue(expectDataset(group.get('categories'), `${path}/categories`)),
  )
  const codes = readNumericArray(await readDatasetValue(codesDataset), `${path}/codes`)
  const categories = readCategoryLabels(await categoriesRead, `${path}/categories`)

  return { codes, categories }
}

// Atera stores each category's colour beside a categorical column's codes, in
// `color`, as 0xRRGGBBAA integers (int32). Alpha is dropped. Null when the
// column has no colours, or not one per category.
async function readCategoryColors(
  group: H5GroupLike,
  path: string,
  categoryCount: number,
): Promise<readonly string[] | null> {
  const entity = group.get('color')

  if (
    !isDataset(entity) ||
    entity.shape === null ||
    entity.shape.length !== 1 ||
    readShapeDimension(entity.shape, 0, `${path}/color`) !== categoryCount
  ) {
    return null
  }

  const value = await readDatasetValue(entity)

  if (!isNumericArray(value)) {
    return null
  }

  const colors = readNumericArray(value, `${path}/color`)

  return Array.from(
    { length: categoryCount },
    (_value, index) =>
      `#${((numericValue(colors, index) >>> 8) & 0xffffff).toString(16).padStart(6, '0')}`,
  )
}

// scanpy keeps a categorical obs column's colours in `uns/<column>_colors`,
// one string per category in the categories' order. Null without one; a
// colour array that cannot be read is not the column's failure.
async function readUnsColorStrings(
  uns: H5GroupLike | null,
  key: string,
): Promise<readonly string[] | null> {
  const entity = uns?.get(`${key}_colors`)

  if (!isDataset(entity) || entity.shape === null || entity.shape.length !== 1) {
    return null
  }

  try {
    const value = await readDatasetValue(entity)
    return isStringArrayLike(value) ? Array.from(value) : null
  } catch {
    return null
  }
}

// The colours scanpy draws the categories in: null when there are fewer than
// categories, which scanpy replaces with its default palette; extra colours
// go unused, as in scanpy. Hex colours are taken, alpha dropped; a colour
// named another way (a matplotlib name) gives its category none, so the
// viewer's palette colours it.
function unsCategoryColors(
  colors: readonly string[] | null,
  categoryCount: number,
): readonly (string | null)[] | null {
  if (colors === null || colors.length < categoryCount) {
    return null
  }

  const hexColors = colors.slice(0, categoryCount).map((color) => {
    const hex = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color.trim())?.[1]
    return hex === undefined ? null : `#${hex.toLowerCase()}`
  })

  return hexColors.some((color) => color !== null) ? hexColors : null
}

// An AnnData nullable array: a group with `values` and a boolean `mask` that is
// true where a value is missing. anndata 0.13 with pandas 3 writes every string
// index and non-categorical string column this way. Masked entries read as the
// missing values of plain arrays, empty strings and NaN.
async function readNullableArray(
  group: H5GroupLike,
  path: string,
): Promise<readonly string[] | Float64Array> {
  const valuesDataset = expectDataset(group.get('values'), `${path}/values`)
  const maskRead = startedRead(
    readDatasetValue(expectDataset(group.get('mask'), `${path}/mask`)),
  )
  const values = await readDatasetValue(valuesDataset)
  const mask = readNumericArray(await maskRead, `${path}/mask`)
  const isMasked = (index: number) => numericValue(mask, index) !== 0

  if (isNumericArray(values)) {
    return Float64Array.from({ length: values.length }, (_value, index) =>
      isMasked(index) ? Number.NaN : numericValue(values, index),
    )
  }

  return readStringArray(values, `${path}/values`).map((value, index) =>
    isMasked(index) ? '' : value,
  )
}

// Negative codes mark missing values.
function categoricalLabel(
  codes: NumericArrayLike,
  categories: readonly string[],
  index: number,
): string | null {
  const code = Math.trunc(numericValue(codes, index))
  return code < 0 ? null : (categories[code] ?? null)
}

// A row's label, or null where it is missing: a negative code, or an empty
// string.
function labelAt(labels: H5adLabels, row: number): string | null {
  if (labels.kind === 'codes') {
    return categoricalLabel(labels.codes, labels.categories, row)
  }

  const label = labels.strings[row]
  return label === undefined || label.length === 0 ? null : label
}

// Every row's label, for the few readers that need the whole column.
function labelsByRow(labels: H5adLabels): readonly (string | null)[] {
  const rowCount = labels.kind === 'codes' ? labels.codes.length : labels.strings.length
  return Array.from({ length: rowCount }, (_value, row) => labelAt(labels, row))
}

async function readObsColumnValues(
  obs: H5GroupLike,
  key: string,
  rowCount: number,
): Promise<readonly (string | number | null)[] | null>
async function readObsColumnValues(
  obs: H5GroupLike,
  key: string,
  rowCount: number,
  options: { readonly exactIntegers: true },
): Promise<readonly (string | number | bigint | null)[] | null>
async function readObsColumnValues(
  obs: H5GroupLike,
  key: string,
  rowCount: number,
  options: { readonly exactIntegers?: boolean } = {},
): Promise<readonly (string | number | bigint | null)[] | null> {
  const entity = obs.get(key)

  if (isCategoricalGroup(entity)) {
    const { codes, categories } = await readCategoricalGroup(entity, `/obs/${key}`)

    return codes.length === rowCount
      ? Array.from({ length: rowCount }, (_value, index) =>
          categoricalLabel(codes, categories, index),
        )
      : null
  }

  const value = isNullableArrayGroup(entity)
    ? await readNullableArray(entity, `/obs/${key}`)
    : isDataset(entity)
      ? await readDatasetValue(entity)
      : null

  if (
    options.exactIntegers === true &&
    (value instanceof BigInt64Array || value instanceof BigUint64Array)
  ) {
    return value.length === rowCount ? Array.from(value) : null
  }

  if (isNumericArray(value)) {
    return value.length === rowCount ? numericArrayToNumbers(value) : null
  }

  if (isStringArrayLike(value)) {
    const strings = Array.from(value)
    return strings.length === rowCount ? strings : null
  }

  return null
}

// A Zarr /X (reference, Icechunk, AnnData Zarr) is sliced per request. One in
// an H5 file worker is read whole, unless its arrays decode to more than
// `lazyAboveBytes`; then it too is sliced per request. `path` reads another
// matrix of the file's shape, as a layer.
async function readMatrix(
  file: H5GroupLike,
  rows: number,
  cols: number,
  options: { readonly lazyAboveBytes?: number | undefined; readonly path?: string } = {},
): Promise<H5adMatrix> {
  const path = options.path ?? '/X'
  const x = file.get(path)
  const readLazily = (...datasets: readonly H5DatasetLike[]) => {
    const { lazyAboveBytes } = options
    let bytes = 0

    for (const dataset of datasets) {
      const datasetBytes = h5WorkerDatasetBytes(dataset)

      if (datasetBytes === null) {
        return false
      }

      bytes += datasetBytes
    }

    return lazyAboveBytes !== undefined && bytes > lazyAboveBytes
  }

  if (isDataset(x)) {
    const shape = x.shape

    if (
      shape === null ||
      readShapeDimension(shape, 0, path) !== rows ||
      readShapeDimension(shape, 1, path) !== cols
    ) {
      throw new Error(`H5AD ${path} dense matrix shape does not match obs x var.`)
    }

    if (isZarrDataset(x)) {
      return {
        kind: 'dense-zarr',
        values: x.source.array,
        rows,
        cols,
      }
    }

    if (x.source?.kind === 'h5-worker' && readLazily(x)) {
      return { kind: 'dense-h5', values: x.source, rows, cols }
    }

    return {
      kind: 'dense',
      values: readNumericArray(await readDatasetValue(x), path),
      rows,
      cols,
    }
  }

  const group = expectGroup(x, path)
  const encodingType = readStringAttribute(group, 'encoding-type')
  const shape = readShapeAttribute(group, 'shape')
  const matrixRows = readShapeDimension(shape, 0, `${path}.attrs.shape`)
  const matrixCols = readShapeDimension(shape, 1, `${path}.attrs.shape`)

  if (matrixRows !== rows || matrixCols !== cols) {
    throw new Error(`H5AD ${path} sparse matrix shape does not match obs x var.`)
  }

  const data = expectDataset(group.get('data'), `${path}/data`)
  const indices = expectDataset(group.get('indices'), `${path}/indices`)
  const indptrDataset = expectDataset(group.get('indptr'), `${path}/indptr`)
  const indptr = readNumericArray(await readDatasetValue(indptrDataset), `${path}/indptr`)

  if (isZarrDataset(data) || isZarrDataset(indices)) {
    if (!isZarrDataset(data) || !isZarrDataset(indices)) {
      throw new Error(
        `H5AD ${path} sparse reference arrays must expose data and indices.`,
      )
    }

    const matrix = {
      data: zarrVectorReader(data.source.array),
      indices: zarrVectorReader(indices.source.array),
      indptr,
      rows,
      cols,
    }

    return encodingType === 'csc_matrix'
      ? { kind: 'csc-lazy', ...matrix }
      : { kind: 'csr-lazy', ...matrix }
  }

  if (
    data.source?.kind === 'h5-worker' &&
    indices.source?.kind === 'h5-worker' &&
    readLazily(data, indices)
  ) {
    const matrix = {
      data: h5WorkerVectorReader(data.source, `${path}/data`),
      indices: h5WorkerVectorReader(indices.source, `${path}/indices`),
      indptr,
      rows,
      cols,
    }

    return encodingType === 'csc_matrix'
      ? { kind: 'csc-lazy', ...matrix }
      : { kind: 'csr-lazy', ...matrix }
  }

  // CSR /X in an H5 file worker stays there, so the page never holds it and
  // a gene's scan runs there (O17). CSC needs no scan: a gene is a slice.
  if (
    encodingType !== 'csc_matrix' &&
    data.source?.kind === 'h5-worker' &&
    indices.source?.kind === 'h5-worker' &&
    indptrDataset.source?.kind === 'h5-worker' &&
    data.source.file === indices.source.file &&
    data.source.file === indptrDataset.source.file
  ) {
    await data.source.file.keepCsr({
      data: data.source.path,
      indices: indices.source.path,
      indptr: indptrDataset.source.path,
    })

    return {
      kind: 'csr-worker',
      data: h5WorkerVectorReader(data.source, `${path}/data`),
      indices: h5WorkerVectorReader(indices.source, `${path}/indices`),
      indptr,
      rows,
      cols,
      file: data.source.file,
      dataPath: data.source.path,
    }
  }

  const matrix = {
    data: readNumericArray(await readDatasetValue(data), `${path}/data`),
    indices: readNumericArray(await readDatasetValue(indices), `${path}/indices`),
    indptr,
    rows,
    cols,
  }

  if (encodingType === 'csc_matrix') {
    return { kind: 'csc', ...matrix }
  }

  return { kind: 'csr', ...matrix }
}

// The matrix columns of the genes found, by first match.
function geneColumns(
  geneNames: readonly string[],
  genes: readonly string[],
): { readonly found: readonly string[]; readonly cols: readonly number[] } {
  const colByGene = new Map<string, number>()
  geneNames.forEach((gene, col) => {
    if (!colByGene.has(gene)) colByGene.set(gene, col)
  })
  const found = genes.filter((gene) => colByGene.has(gene))

  return { found, cols: found.map((gene) => colByGene.get(gene) ?? -1) }
}

function h5adGeneValues(
  matrix: H5adMatrix,
  cols: readonly number[],
  signal: AbortSignal | undefined,
) {
  const options = { signal }

  switch (matrix.kind) {
    case 'csr':
      return geneValuesFromCsr(matrix, cols, options)
    case 'csc':
      return geneValuesFromCsc(matrix, cols, options)
    case 'dense':
      return geneValuesFromDense(matrix, cols, options)
    case 'csr-lazy':
      return geneValuesFromCsrBatches(rangeReadMatrix(matrix, signal), cols, options)
    case 'csr-worker':
      return matrix.file.csrGeneValues(matrix.dataPath, cols, matrix.cols, signal)
    case 'csc-lazy':
      return geneValuesFromColumnSlices(rangeReadMatrix(matrix, signal), cols, {
        ...options,
        concurrency: H5AD_REFERENCE_FETCH_CONCURRENCY,
      })
    case 'dense-h5':
      // The worker answers one read at a time.
      return geneValuesFromDenseChunks(denseH5RowBands(matrix, signal), cols, {
        ...options,
        concurrency: 1,
      })
    case 'dense-zarr':
      return geneValuesFromDenseChunks(
        {
          rows: matrix.rows,
          cols: matrix.cols,
          chunkShape: denseZarrChunkShape(matrix),
          readChunk: async (rowChunk, colChunk) => {
            const chunk = await matrix.values.getChunk([rowChunk, colChunk])
            return {
              values: readNumericArray(zarrChunkValue(chunk), matrix.values.path),
              stride: chunk.stride,
            }
          },
        },
        cols,
        { ...options, concurrency: H5AD_REFERENCE_FETCH_CONCURRENCY },
      )
  }
}

function h5adGeneValuesEstimate(
  matrix: H5adMatrix,
  cols: readonly number[],
): GeneValuesReadEstimate {
  switch (matrix.kind) {
    case 'csr':
    case 'csc':
    case 'dense':
    case 'csr-worker':
      return { kind: 'read', bytes: 0 }
    case 'csr-lazy':
      return {
        kind: 'read',
        bytes: cols.length === 0 ? 0 : csrReadBytes(matrix, sparseValueBytes(matrix)),
        detail: 'The matrix is stored by cell (CSR), so any gene reads all of it.',
      }
    case 'dense-h5':
      // Every band, whole; the last is not padded as a Zarr edge chunk is.
      return {
        kind: 'read',
        bytes: cols.some((col) => col >= 0 && col < matrix.cols)
          ? matrix.rows * matrix.cols * (matrix.values.itemSize ?? 8)
          : 0,
        detail:
          'The matrix is dense and read in bands of whole cells, so any gene reads all of it.',
      }
    case 'csc-lazy':
      return {
        kind: 'read',
        bytes: columnSlicesReadBytes(matrix, cols, sparseValueBytes(matrix)),
        detail: 'The matrix is stored by gene (CSC), so each gene is one slice.',
      }
    case 'dense-zarr': {
      const chunkShape = denseZarrChunkShape(matrix)
      return {
        kind: 'read',
        bytes: denseChunksReadBytes(
          { rows: matrix.rows, cols: matrix.cols, chunkShape },
          cols,
          zarrDataTypeByteSize(matrix.values.dtype),
        ),
        detail: `The matrix is dense, in chunks of ${chunkShape[0].toLocaleString()} cells by ${chunkShape[1].toLocaleString()} genes: each gene reads every chunk that holds it.`,
      }
    }
  }
}

// See geneReadNote. The rows are those a gene read of the whole view takes:
// the placed cells (a Visium view's library, a section's rows). A matrix
// read by range a cell at a time reads every value of those cells for each
// gene: their CSR rows, or their dense rows in bands.
function h5adGeneReadNote(cache: H5adCache, minBytes: number): GeneReadNote | null {
  const { matrix } = cache

  if (matrix.kind !== 'csr-lazy' && matrix.kind !== 'dense-h5') {
    return null
  }

  let rowCount = 0
  let values = 0

  cache.coordinates.forEach((position, row) => {
    if (!isFinitePoint(position)) return

    rowCount += 1

    if (matrix.kind === 'csr-lazy') {
      const fileRow = cache.section?.rows[row] ?? row
      values +=
        numericValue(matrix.indptr, fileRow + 1) - numericValue(matrix.indptr, fileRow)
    }
  })

  const bytes =
    matrix.kind === 'csr-lazy'
      ? values * sparseValueBytes(matrix)
      : rowCount * matrix.cols * (matrix.values.itemSize ?? 8)

  if (rowCount === 0 || bytes <= minBytes) {
    return null
  }

  const layout =
    matrix.kind === 'csr-lazy'
      ? 'stored by cell (CSR)'
      : 'dense and read in bands of whole cells'

  return {
    message: `Gene reads are slow: /X is ${layout}, so each gene over all ${countLabel(
      rowCount,
      cache.visium === null ? 'cell' : 'spot',
    )} reads ${formatByteCount(bytes)} of values (uncompressed).`,
    action:
      'Store /X by gene (CSC) to read each gene as one slice. ROI gene stats then cannot read every gene of the selected cells.',
  }
}

function rangeReadMatrix(
  matrix: Extract<H5adMatrix, { readonly kind: 'csr-lazy' | 'csc-lazy' }>,
  signal: AbortSignal | undefined,
): RangeReadSparseMatrix {
  return {
    indptr: matrix.indptr,
    rows: matrix.rows,
    cols: matrix.cols,
    readValues: async (start, end) => {
      const [indices, data] = await Promise.all([
        matrix.indices.slice(start, end, signal),
        matrix.data.slice(start, end, signal),
      ])
      return { indices, data }
    },
  }
}

// A stored value's bytes and its index's.
function sparseValueBytes(
  matrix: Extract<H5adMatrix, { readonly kind: 'csr-lazy' | 'csc-lazy' }>,
): number {
  return matrix.data.itemSize + matrix.indices.itemSize
}

// A dense /X read by range as bands of whole rows, each up to
// DENSE_H5_READ_MAX_BYTES. Its chunking is not known, and a row-major
// matrix keeps a gene's values one row apart, so reading a gene's column would
// fetch about as much.
function denseH5RowBands(
  matrix: Extract<H5adMatrix, { readonly kind: 'dense-h5' }>,
  signal: AbortSignal | undefined,
): ChunkReadDenseMatrix {
  const rowBytes = matrix.cols * (matrix.values.itemSize ?? 8)
  const bandRows = Math.max(1, Math.floor(DENSE_H5_READ_MAX_BYTES / rowBytes))

  return {
    rows: matrix.rows,
    cols: matrix.cols,
    chunkShape: [bandRows, matrix.cols],
    readChunk: async (rowChunk) => {
      const firstRow = rowChunk * bandRows
      const values = await matrix.values.file.read(matrix.values.path, {
        slice: [[firstRow, Math.min(firstRow + bandRows, matrix.rows)], null],
        ...(signal === undefined ? {} : { signal }),
      })
      return { values: readNumericArray(values, '/X'), stride: [matrix.cols, 1] }
    },
  }
}

async function h5adMatrixForCells(
  cache: H5adCache,
  ids: readonly SpatialElementId[],
  genes: readonly string[],
  denseCellProfileMaxBytes: number,
  signal?: AbortSignal,
): Promise<GexResult<SpatialElementId>> {
  const { rowByCellId, colByGeneName } = h5adLookups(cache)
  const requestedCols = genes
    .map((gene) => colByGeneName.get(gene))
    .filter((col): col is number => col !== undefined)
  const requestedGenes = requestedCols.map((col) => cache.geneNames[col] ?? '')
  const requestedRows = ids
    .map((id) => {
      const row = rowByCellId.get(id)
      return row === undefined ? null : { id, row }
    })
    .filter(
      (target): target is { readonly id: SpatialElementId; readonly row: number } =>
        target !== null,
    )

  if (requestedRows.length === 0) {
    return {
      geneNames: requestedGenes,
      cells: new Map(),
    }
  }

  if (requestedCols.length === 0) {
    return {
      geneNames: requestedGenes,
      cells: emptyH5adCells(requestedRows),
    }
  }

  const includeZeroCounts = genes.length === 1
  const cells = await h5adMatrixCellsForRows(
    cache.matrix,
    requestedRows,
    requestedCols,
    cache.geneNames,
    includeZeroCounts,
    denseCellProfileMaxBytes,
    signal,
  )

  return {
    geneNames: requestedGenes,
    cells,
  }
}

// The file's row of each cell ID, and the column of each gene name, as
// h5adMatrixForCells reads them: kept per table rather than built for each
// read, a Map of every cell in each (O15).
// The rows are kept by the cell IDs they were made from, which the caches of
// the table's other matrices share, so each does not build its own.
const h5adRowLookups = new WeakMap<
  readonly string[],
  {
    readonly section: H5adSectionRows | undefined
    readonly rowByCellId: ReadonlyMap<string, number>
  }
>()

function h5adLookups(cache: H5adCache): {
  readonly rowByCellId: ReadonlyMap<string, number>
  readonly colByGeneName: ReadonlyMap<string, number>
} {
  let rows = h5adRowLookups.get(cache.cellIds)

  if (rows === undefined || rows.section !== cache.section) {
    const rowByCellId = new Map<string, number>()
    cache.cellIds.forEach((cellId, row) => {
      rowByCellId.set(cellId, cache.section?.rows[row] ?? row)
    })
    rows = { section: cache.section, rowByCellId }
    h5adRowLookups.set(cache.cellIds, rows)
  }

  return {
    rowByCellId: rows.rowByCellId,
    colByGeneName: h5adColumnsByGene(cache.geneNames),
  }
}

// Each gene name's column; a repeated name keeps its last.
const h5adColumnsByGeneNames = new WeakMap<
  readonly string[],
  ReadonlyMap<string, number>
>()

function h5adColumnsByGene(geneNames: readonly string[]): ReadonlyMap<string, number> {
  let colByGeneName = h5adColumnsByGeneNames.get(geneNames)

  if (colByGeneName === undefined) {
    const columns = new Map<string, number>()
    geneNames.forEach((geneName, col) => {
      columns.set(geneName, col)
    })
    colByGeneName = columns
    h5adColumnsByGeneNames.set(geneNames, colByGeneName)
  }

  return colByGeneName
}

// Each selected table row's expression of `genes`, summed in the order asked,
// as the counts of h5adMatrixForCells add up: a column stored twice in a row
// keeps its last value, and zeros add nothing. A CSR matrix, in memory or read
// by range, and a dense one in memory are read row by row into the sums, with
// no ID lookups and no object per cell; on a million cells those took 0.6 s
// (O15). Other layouts read through h5adMatrixCellsForRows.
async function h5adExpressionCounts(
  cache: H5adCache,
  rows: readonly number[],
  genes: readonly string[],
  denseCellProfileMaxBytes: number,
  signal: AbortSignal | undefined,
): Promise<Float64Array> {
  const colByGeneName = h5adColumnsByGene(cache.geneNames)
  const requestedCols = genes
    .map((gene) => colByGeneName.get(gene))
    .filter((col): col is number => col !== undefined)
  const { matrix } = cache

  if (rows.length === 0 || requestedCols.length === 0) {
    return new Float64Array(rows.length)
  }

  const fileRows = rows.map((row) => cache.section?.rows[row] ?? row)
  // All genes: the per-cell path adds each cell's stored genes in column
  // order, which the sums here do not keep.
  const sums =
    requestedCols.length < matrix.cols ? CsrRowSums.of(requestedCols, matrix.cols) : null

  if (sums !== null && matrix.kind === 'csr') {
    return sumCsrRows(matrix, fileRows, sums)
  }

  if (sums !== null && matrix.kind === 'csr-worker') {
    return matrix.file.csrRowSums(
      matrix.dataPath,
      Int32Array.from(fileRows),
      requestedCols,
      matrix.cols,
      signal,
    )
  }

  if (sums !== null && matrix.kind === 'csr-lazy') {
    const batches = csrLazyRowBatches(matrix.indptr, fileRows)

    if (
      hasKeptCsrLazyRowSums(matrix, requestedCols) ||
      csrLazyBatchValues(batches) >= CSR_LAZY_WHOLE_READ_SHARE * csrLazyValues(matrix)
    ) {
      const all = await keptCsrLazyRowSums(matrix, requestedCols, signal)
      return Float64Array.from(fileRows, (row) => all[row] ?? 0)
    }

    return csrLazyRowSums(matrix, batches, rows.length, sums, signal)
  }

  const counts = new Float64Array(rows.length)

  if (sums !== null && matrix.kind === 'dense') {
    const value = numericReader(matrix.values)

    fileRows.forEach((row, slot) => {
      let sum = 0

      for (const col of requestedCols) {
        sum += value(row * matrix.cols + col)
      }

      counts[slot] = sum
    })
    return counts
  }

  const ids = rows.map((row) => cache.cellIds[row] as SpatialElementId)
  const cells = await h5adMatrixCellsForRows(
    matrix,
    fileRows.map((row, slot) => ({ id: ids[slot] as SpatialElementId, row })),
    requestedCols,
    cache.geneNames,
    genes.length === 1,
    denseCellProfileMaxBytes,
    signal,
  )

  ids.forEach((id, slot) => {
    counts[slot] = cells.get(id)?.counts.reduce((sum, value) => sum + value, 0) ?? 0
  })
  return counts
}

async function h5adMatrixCellsForRows(
  matrix: H5adMatrix,
  rows: readonly { readonly id: SpatialElementId; readonly row: number }[],
  requestedCols: readonly number[],
  geneNames: readonly string[],
  includeZeroCounts: boolean,
  denseCellProfileMaxBytes: number,
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<SpatialElementId, { geneNames: string[]; counts: number[] }>> {
  const cells = new Map<SpatialElementId, { geneNames: string[]; counts: number[] }>()
  const allGenesRequested = requestedCols.length === matrix.cols
  const sparseOptions = {
    requestedColSet: allGenesRequested ? null : new Set(requestedCols),
    countsByColumn: new Map<number, number>(),
    includeZeroCounts,
  }

  if (matrix.kind === 'dense') {
    for (const { id, row } of rows) {
      cells.set(
        id,
        denseRowCell(matrix.values, row, matrix.cols, requestedCols, geneNames, {
          includeZeroCounts,
        }),
      )
    }

    return cells
  }

  if (matrix.kind === 'dense-zarr') {
    if (allGenesRequested) {
      throwIfDenseCellProfileOverBudget(matrix, denseCellProfileMaxBytes)
    }

    return denseZarrCellsFromChunks(matrix, rows, requestedCols, geneNames, {
      allGenesRequested,
      includeZeroCounts,
      signal,
    })
  }

  if (matrix.kind === 'dense-h5') {
    return denseH5CellsFromRows(matrix, rows, requestedCols, geneNames, {
      includeZeroCounts,
      signal,
    })
  }

  if (matrix.kind === 'csr') {
    for (const { id, row } of rows) {
      const start = Math.trunc(numericValue(matrix.indptr, row))
      const end = Math.trunc(numericValue(matrix.indptr, row + 1))
      cells.set(
        id,
        sparseVectorCell(
          matrix.indices,
          matrix.data,
          start,
          end,
          requestedCols,
          geneNames,
          sparseOptions,
        ),
      )
    }

    return cells
  }

  if (matrix.kind === 'csr-lazy' || matrix.kind === 'csr-worker') {
    for (const batch of csrLazyRowBatches(
      matrix.indptr,
      rows.map(({ row }) => row),
    )) {
      throwIfAborted(signal)
      const [indices, data] =
        batch.end > batch.start
          ? await Promise.all([
              matrix.indices.slice(batch.start, batch.end, signal),
              matrix.data.slice(batch.start, batch.end, signal),
            ])
          : [[], []]

      for (const { slot, start, end } of batch.rows) {
        cells.set(
          rows[slot]?.id as SpatialElementId,
          sparseVectorCell(
            indices,
            data,
            start - batch.start,
            end - batch.start,
            requestedCols,
            geneNames,
            sparseOptions,
          ),
        )
      }
    }

    return cells
  }

  if (matrix.kind === 'csc-lazy' && allGenesRequested) {
    throw new H5adAllGeneCscMatrixUnsupportedError(matrix.rows, matrix.cols)
  }

  return h5adMatrixCellsFromColumns(
    matrix,
    rows,
    requestedCols,
    geneNames,
    includeZeroCounts,
    signal,
  )
}

interface CsrLazyRowBatch {
  readonly start: number
  readonly end: number
  // Each row's place in the rows asked for, and its values' range.
  readonly rows: readonly {
    readonly slot: number
    readonly start: number
    readonly end: number
  }[]
}

// Each batch's rows' sums, by their slot among `rowCount` rows asked for.
async function csrLazyRowSums(
  matrix: Extract<H5adMatrix, { readonly kind: 'csr-lazy' }>,
  batches: readonly CsrLazyRowBatch[],
  rowCount: number,
  sums: CsrRowSums,
  signal: AbortSignal | undefined,
): Promise<Float64Array> {
  const counts = new Float64Array(rowCount)

  for (const batch of batches) {
    throwIfAborted(signal)
    const [indices, data] =
      batch.end > batch.start
        ? await Promise.all([
            matrix.indices.slice(batch.start, batch.end, signal),
            matrix.data.slice(batch.start, batch.end, signal),
          ])
        : [[], []]
    const batchIndices = plainNumbers(indices)
    const batchData = plainNumbers(data)

    for (const span of batch.rows) {
      counts[span.slot] = sums.row(
        batchIndices,
        batchData,
        span.start - batch.start,
        span.end - batch.start,
      )
    }
  }

  return counts
}

// A read of a CSR matrix sliced per request whose rows hold this share of
// its values reads every row, and keeps each row's sums for the genes: a
// collection preview of the open dataset, then the main view's next read
// of every cell, use them rather than reading the matrix again. Its slices
// skip the store's chunk cache and the HTTP cache, so each read of a
// Burnside section downloaded its whole 12 MiB /X (2026-12-08).
const CSR_LAZY_WHOLE_READ_SHARE = 0.9
// The gene selections whose sums a matrix keeps, the latest last: a
// million cells' take 8 MB each.
const CSR_LAZY_KEPT_ROW_SUMS = 4

const csrLazyKeptRowSums = new WeakMap<
  Extract<H5adMatrix, { readonly kind: 'csr-lazy' }>,
  Map<string, SharedLoad<Float64Array>>
>()

function hasKeptCsrLazyRowSums(
  matrix: Extract<H5adMatrix, { readonly kind: 'csr-lazy' }>,
  requestedCols: readonly number[],
): boolean {
  const kept = csrLazyKeptRowSums.get(matrix)?.get(requestedCols.join(','))
  return kept !== undefined && !kept.aborted
}

// Every row's sums of the requested columns, read once per matrix and
// selection however many callers ask.
function keptCsrLazyRowSums(
  matrix: Extract<H5adMatrix, { readonly kind: 'csr-lazy' }>,
  requestedCols: readonly number[],
  signal: AbortSignal | undefined,
): Promise<Float64Array> {
  let kept = csrLazyKeptRowSums.get(matrix)

  if (kept === undefined) {
    kept = new Map()
    csrLazyKeptRowSums.set(matrix, kept)
  }

  const key = requestedCols.join(',')
  const entry = kept.get(key)

  // The latest selection goes last, and the oldest beyond the limit goes.
  if (entry !== undefined) {
    kept.delete(key)
    kept.set(key, entry)
  }

  const result = waitForSharedLoad(
    kept,
    key,
    async (loadSignal) => {
      const sums = CsrRowSums.of(requestedCols, matrix.cols)

      if (sums === null) {
        throw new Error('Requested genes lie outside the matrix.')
      }

      const rows = Array.from({ length: matrix.rows }, (_, row) => row)
      return csrLazyRowSums(
        matrix,
        csrLazyRowBatches(matrix.indptr, rows),
        rows.length,
        sums,
        loadSignal,
      )
    },
    signal,
  )

  for (const oldest of kept.keys()) {
    if (kept.size <= CSR_LAZY_KEPT_ROW_SUMS) break
    kept.delete(oldest)
  }

  return result
}

// The values the batches' reads take.
function csrLazyBatchValues(batches: readonly CsrLazyRowBatch[]): number {
  let values = 0

  for (const batch of batches) values += batch.end - batch.start

  return values
}

// The values a CSR matrix stores.
function csrLazyValues(
  matrix: Extract<H5adMatrix, { readonly kind: 'csr-lazy' }>,
): number {
  return matrix.rows === 0
    ? 0
    : Math.trunc(numericValue(matrix.indptr, matrix.rows)) -
        Math.trunc(numericValue(matrix.indptr, 0))
}

// Groups CSR rows into contiguous value ranges so nearby rows share one read
// instead of re-reading the same chunks row by row.
function csrLazyRowBatches(
  indptr: NumericArrayLike,
  rows: readonly number[],
): readonly CsrLazyRowBatch[] {
  const spans = rows
    .map((row, slot) => ({
      slot,
      start: Math.trunc(numericValue(indptr, row)),
      end: Math.trunc(numericValue(indptr, row + 1)),
    }))
    .sort((left, right) => left.start - right.start)
  const batches: CsrLazyRowBatch[] = []
  let current: {
    start: number
    end: number
    rows: { slot: number; start: number; end: number }[]
  } | null = null

  for (const span of spans) {
    if (
      current !== null &&
      span.start - current.end <= CSR_LAZY_BATCH_MAX_GAP_VALUES &&
      Math.max(current.end, span.end) - current.start <= CSR_LAZY_BATCH_MAX_VALUES
    ) {
      current.end = Math.max(current.end, span.end)
      current.rows.push(span)
      continue
    }

    if (current !== null) {
      batches.push(current)
    }

    current = { start: span.start, end: span.end, rows: [span] }
  }

  if (current !== null) {
    batches.push(current)
  }

  return batches
}

// Refuses an all-gene read when the chunks that hold one cell's genes decode
// to more than `maxBytes`.
function throwIfDenseCellProfileOverBudget(
  matrix: Extract<H5adMatrix, { readonly kind: 'dense-zarr' }>,
  maxBytes: number,
): void {
  const chunkShape = denseZarrChunkShape(matrix)
  const [chunkRows, chunkCols] = chunkShape
  const chunkCount = Math.ceil(matrix.cols / chunkCols)
  const byteLength =
    chunkCount * chunkRows * chunkCols * zarrDataTypeByteSize(matrix.values.dtype)

  if (byteLength > maxBytes) {
    throw new H5adDenseCellProfileOverBudgetError({
      rowCount: matrix.rows,
      geneCount: matrix.cols,
      chunkShape,
      chunkCount,
      byteLength,
      maxBytes,
    })
  }
}

function denseZarrChunkShape(
  matrix: Extract<H5adMatrix, { readonly kind: 'dense-zarr' }>,
): [number, number] {
  const [chunkRows = matrix.rows, chunkCols = matrix.cols] = matrix.values.chunks
  return [Math.max(1, chunkRows), Math.max(1, chunkCols)]
}

// Bytes per value: 'float32' is 4, 'bool' and 'uint8' are 1.
export function zarrDataTypeByteSize(dataType: string): number {
  const bits = /(\d+)$/.exec(dataType)?.[1]
  return bits === undefined
    ? dataType === 'bool'
      ? 1
      : 8
    : Math.max(1, Number(bits) / 8)
}

// Reads each chunk that holds a requested row and column once, for all the
// requested rows together, and keeps only their values: rows that share a
// chunk share its read, and only the chunks being read are held decoded.
async function denseZarrCellsFromChunks(
  matrix: Extract<H5adMatrix, { readonly kind: 'dense-zarr' }>,
  rows: readonly { readonly id: SpatialElementId; readonly row: number }[],
  requestedCols: readonly number[],
  geneNames: readonly string[],
  options: {
    readonly allGenesRequested: boolean
    readonly includeZeroCounts: boolean
    readonly signal: AbortSignal | undefined
  },
): Promise<ReadonlyMap<SpatialElementId, { geneNames: string[]; counts: number[] }>> {
  const array = matrix.values
  const [chunkRows, chunkCols] = denseZarrChunkShape(matrix)
  // Non-zero values by column, so a cell's all-gene profile keeps only its
  // detected genes.
  const countsByCell = new Map<SpatialElementId, Map<number, number>>()
  const targets = rows.map(({ id, row }) => {
    const counts = countsByCell.get(id) ?? new Map<number, number>()
    countsByCell.set(id, counts)
    return { row, counts }
  })
  const rowsByChunk = groupByChunk(targets, ({ row }) => row, chunkRows)
  const colsByChunk = groupByChunk(requestedCols, (col) => col, chunkCols)
  const chunkReads = Array.from(rowsByChunk).flatMap(([rowChunk, chunkRowTargets]) =>
    Array.from(colsByChunk, ([colChunk, chunkColTargets]) => ({
      rowChunk,
      colChunk,
      chunkRowTargets,
      chunkColTargets,
    })),
  )

  await mapWithConcurrency(
    chunkReads,
    H5AD_REFERENCE_FETCH_CONCURRENCY,
    async ({ rowChunk, colChunk, chunkRowTargets, chunkColTargets }) => {
      throwIfAborted(options.signal)
      const chunk = await array.getChunk(
        [rowChunk, colChunk],
        options.signal === undefined ? undefined : { signal: options.signal },
      )
      const values = readNumericArray(zarrChunkValue(chunk), array.path)
      const [rowStride = chunkCols, colStride = 1] = chunk.stride

      for (const { row, counts } of chunkRowTargets) {
        const rowOffset = (row - rowChunk * chunkRows) * rowStride

        for (const col of chunkColTargets) {
          const value = numericValue(
            values,
            rowOffset + (col - colChunk * chunkCols) * colStride,
          )

          if (value !== 0) {
            counts.set(col, value)
          }
        }
      }
    },
  )

  const cells = new Map<SpatialElementId, { geneNames: string[]; counts: number[] }>()

  for (const [id, counts] of countsByCell) {
    // A cell's detected genes, in column order, rather than every gene.
    const outputCols =
      options.allGenesRequested && !options.includeZeroCounts
        ? Array.from(counts.keys()).sort((left, right) => left - right)
        : requestedCols
    cells.set(
      id,
      cellFromCountsByColumn(counts, outputCols, geneNames, {
        includeZeroCounts: options.includeZeroCounts,
      }),
    )
  }

  return cells
}

// Items by the index of the chunk that holds them.
function groupByChunk<Item>(
  items: readonly Item[],
  index: (item: Item) => number,
  chunkSize: number,
): ReadonlyMap<number, readonly Item[]> {
  const groups = new Map<number, Item[]>()

  for (const item of items) {
    const chunk = Math.floor(index(item) / chunkSize)
    const group = groups.get(chunk)

    if (group === undefined) {
      groups.set(chunk, [item])
    } else {
      group.push(item)
    }
  }

  return groups
}

async function h5adMatrixCellsFromColumns(
  matrix: Extract<H5adMatrix, { readonly kind: 'csc' | 'csc-lazy' }>,
  rows: readonly { readonly id: SpatialElementId; readonly row: number }[],
  requestedCols: readonly number[],
  geneNames: readonly string[],
  includeZeroCounts: boolean,
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<SpatialElementId, { geneNames: string[]; counts: number[] }>> {
  const rowByIndex = new Map<number, SpatialElementId>()
  const valuesByCell = new Map<SpatialElementId, Map<number, number>>()

  for (const { id, row } of rows) {
    rowByIndex.set(row, id)
    valuesByCell.set(id, new Map())
  }

  for (const col of requestedCols) {
    const start = Math.trunc(numericValue(matrix.indptr, col))
    const end = Math.trunc(numericValue(matrix.indptr, col + 1))

    if (start >= end) {
      continue
    }

    throwIfAborted(signal)
    const [indices, data] =
      matrix.kind === 'csc-lazy'
        ? await Promise.all([
            matrix.indices.slice(start, end, signal),
            matrix.data.slice(start, end, signal),
          ])
        : [matrix.indices, matrix.data]
    const offset = matrix.kind === 'csc-lazy' ? 0 : start

    for (let index = offset; index < offset + (end - start); index += 1) {
      const row = Math.trunc(numericValue(indices, index))
      const id = rowByIndex.get(row)

      if (id === undefined) {
        continue
      }

      valuesByCell.get(id)?.set(col, numericValue(data, index))
    }
  }

  const cells = new Map<SpatialElementId, { geneNames: string[]; counts: number[] }>()

  for (const { id } of rows) {
    cells.set(
      id,
      cellFromCountsByColumn(
        valuesByCell.get(id) ?? new Map(),
        requestedCols,
        geneNames,
        {
          includeZeroCounts,
        },
      ),
    )
  }

  return cells
}

// Rows of a dense /X read by range, as hyperslabs across the requested genes'
// columns. Each read takes the sorted rows that fit in DENSE_H5_READ_MAX_BYTES
// from its first, rows between them included, so nearby rows share a read.
async function denseH5CellsFromRows(
  matrix: Extract<H5adMatrix, { readonly kind: 'dense-h5' }>,
  rows: readonly { readonly id: SpatialElementId; readonly row: number }[],
  requestedCols: readonly number[],
  geneNames: readonly string[],
  options: {
    readonly includeZeroCounts: boolean
    readonly signal: AbortSignal | undefined
  },
): Promise<ReadonlyMap<SpatialElementId, { geneNames: string[]; counts: number[] }>> {
  const cells = new Map<SpatialElementId, { geneNames: string[]; counts: number[] }>()
  let firstCol = matrix.cols
  let lastCol = -1

  for (const col of requestedCols) {
    firstCol = Math.min(firstCol, col)
    lastCol = Math.max(lastCol, col)
  }

  const width = lastCol + 1 - firstCol
  const rowBytes = width * (matrix.values.itemSize ?? 8)
  const rowsPerRead = Math.max(1, Math.floor(DENSE_H5_READ_MAX_BYTES / rowBytes))
  const sorted = [...rows].sort((left, right) => left.row - right.row)
  let index = 0

  while (index < sorted.length) {
    throwIfAborted(options.signal)
    const firstRow = sorted[index]?.row ?? 0
    let end = index + 1

    while (end < sorted.length && (sorted[end]?.row ?? 0) - firstRow < rowsPerRead) {
      end += 1
    }

    const lastRow = sorted[end - 1]?.row ?? firstRow
    const values = readNumericArray(
      await matrix.values.file.read(matrix.values.path, {
        slice: [
          [firstRow, lastRow + 1],
          [firstCol, lastCol + 1],
        ],
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      }),
      '/X',
    )

    for (const { id, row } of sorted.slice(index, end)) {
      const countsByColumn = new Map<number, number>()
      const rowStart = (row - firstRow) * width - firstCol

      for (const col of requestedCols) {
        countsByColumn.set(col, numericValue(values, rowStart + col))
      }

      cells.set(
        id,
        cellFromCountsByColumn(countsByColumn, requestedCols, geneNames, options),
      )
    }

    index = end
  }

  return cells
}

function denseRowCell(
  values: NumericArrayLike,
  row: number,
  cols: number,
  requestedCols: readonly number[],
  geneNames: readonly string[],
  options: { readonly includeZeroCounts: boolean },
): { geneNames: string[]; counts: number[] } {
  const countsByColumn = new Map<number, number>()

  for (const col of requestedCols) {
    countsByColumn.set(col, numericValue(values, row * cols + col))
  }

  return cellFromCountsByColumn(countsByColumn, requestedCols, geneNames, options)
}

// One cell's genes from its CSR row. `requestedColSet` is null when every
// gene is asked for; `countsByColumn` is a Map reused from cell to cell, so a
// read of many cells makes no Set or Map per cell (O15).
function sparseVectorCell(
  indices: NumericArrayLike,
  data: NumericArrayLike,
  start: number,
  end: number,
  requestedCols: readonly number[],
  geneNames: readonly string[],
  options: {
    readonly requestedColSet: ReadonlySet<number> | null
    readonly countsByColumn: Map<number, number>
    readonly includeZeroCounts: boolean
  },
): { geneNames: string[]; counts: number[] } {
  const { requestedColSet, countsByColumn } = options
  countsByColumn.clear()

  for (let index = start; index < end; index += 1) {
    const col = Math.trunc(numericValue(indices, index))

    if (requestedColSet !== null && !requestedColSet.has(col)) {
      continue
    }

    countsByColumn.set(col, numericValue(data, index))
  }

  const outputCols =
    requestedColSet === null
      ? Array.from(countsByColumn.keys()).sort((left, right) => left - right)
      : requestedCols

  return cellFromCountsByColumn(countsByColumn, outputCols, geneNames, {
    includeZeroCounts: options.includeZeroCounts,
  })
}

function cellFromCountsByColumn(
  countsByColumn: ReadonlyMap<number, number>,
  outputCols: readonly number[],
  geneNames: readonly string[],
  options: { readonly includeZeroCounts: boolean },
): { geneNames: string[]; counts: number[] } {
  const cellGeneNames: string[] = []
  const counts: number[] = []

  for (const col of outputCols) {
    const count = countsByColumn.get(col) ?? 0

    // Scaled or centred matrices store negative values, which count too.
    if (count === 0 && !options.includeZeroCounts) {
      continue
    }

    cellGeneNames.push(geneNames[col] ?? `var-${col}`)
    counts.push(count)
  }

  return { geneNames: cellGeneNames, counts }
}

function emptyH5adCells(
  rows: readonly { readonly id: SpatialElementId }[],
): ReadonlyMap<SpatialElementId, { geneNames: string[]; counts: number[] }> {
  return new Map(rows.map(({ id }) => [id, { geneNames: [], counts: [] }]))
}

// The table rows of the cells in a selection, in row order, up to `limit`.
// The limit counts cells inside the selection, so a lasso is tested before a
// cell counts towards it.
function h5adRowsInSelection(
  cache: H5adCache,
  selection: RoiSelection,
  limit: number | undefined,
): readonly number[] {
  const rows: number[] = []
  const maxCells = limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, limit)

  for (let index = 0; index < cache.cellIds.length; index += 1) {
    const position = cache.coordinates[index]
    const id = cache.cellIds[index]

    if (position === undefined || id === undefined || !isFinitePoint(position)) {
      continue
    }

    if (!roiSelectionContains(selection, position)) {
      continue
    }

    rows.push(index)

    if (rows.length >= maxCells) {
      break
    }
  }

  return rows
}

function h5adCellsInSelection(
  cache: H5adCache,
  selection: RoiSelection,
  limit: number | undefined,
): readonly DatasetCell[] {
  return h5adRowsInSelection(cache, selection, limit).map((row) => ({
    id: cache.cellIds[row] as never,
    position: cache.coordinates[row] as DataPoint,
  }))
}

function h5adCellMetadata(cache: H5adCache, row: number): CellMetadata {
  const metadata: Record<string, string | number | boolean> = {}

  for (const track of cache.categoricalTracks) {
    const value = labelAt(track.values, row)

    if (value !== null) {
      metadata[track.label] = value
    }
  }

  for (const track of cache.continuousTracks) {
    const value = track.values[row]

    if (value !== undefined && Number.isFinite(value)) {
      metadata[track.label] = value
    }
  }

  return metadata
}

// Set, class and track IDs are slugs of their names, which share links and
// collections keep. Names that slug alike (`Cell Type` and `cell_type`,
// `CD4+ T` and `CD4- T`, or any two in a script other than Latin) are told
// apart by a `-2`, `-3`, … on the later ones; the first keeps the plain slug.
export function uniqueSlugIds(bases: readonly string[]): string[] {
  const names = new Set(bases)
  const used = new Set<string>()

  return bases.map((base) => {
    let id = base

    // A suffixed ID that is another name's own slug is left for that name.
    for (let suffix = 2; used.has(id) || (id !== base && names.has(id)); suffix += 1) {
      id = `${base}-${suffix.toString()}`
    }

    used.add(id)
    return id
  })
}

const groupIdsByTracks = new WeakMap<readonly H5adCategoricalTrack[], readonly string[]>()
const trackIdsByTracks = new WeakMap<readonly H5adContinuousTrack[], readonly string[]>()

function h5adAnnotationGroupIds(
  tracks: readonly H5adCategoricalTrack[],
): readonly string[] {
  let ids = groupIdsByTracks.get(tracks)

  if (ids === undefined) {
    ids = uniqueSlugIds(tracks.map((track) => `analysis:${slug(track.label)}`))
    groupIdsByTracks.set(tracks, ids)
  }

  return ids
}

function h5adMetadataTrackIds(tracks: readonly H5adContinuousTrack[]): readonly string[] {
  let ids = trackIdsByTracks.get(tracks)

  if (ids === undefined) {
    ids = uniqueSlugIds(tracks.map((track) => `h5ad:${slug(track.id)}`))
    trackIdsByTracks.set(tracks, ids)
  }

  return ids
}

// A Visium track's count and range over the spots on the map. Spots off the
// tissue, while hidden, and other libraries' spots are not placed, and label
// counts leave them out too; a Census file has 4,992 rows for 370 placed
// spots. A track with no placed values keeps the whole column's range.
function placedTrackSummary(
  cache: H5adCache,
  track: H5adContinuousTrack,
): { readonly cellCount: number; readonly min: number; readonly max: number } {
  let cellCount = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  track.values.forEach((value, index) => {
    const position = cache.coordinates[index]

    if (!Number.isFinite(value) || position === undefined || !isFinitePoint(position)) {
      return
    }

    cellCount += 1
    min = Math.min(min, value)
    max = Math.max(max, value)
  })

  return cellCount === 0
    ? { cellCount, min: track.min, max: track.max }
    : { cellCount, min, max }
}

// Distinct non-empty labels, counted up to `limit`; a column with more
// reports limit + 1. Counting stops there because such a column identifies
// cells (cell IDs, barcodes) rather than grouping them, and a Set of every
// value cost 1.7 s for 598,222 cell IDs during a load.
function countUniqueLabels(
  labels: readonly string[],
  limit = DISTINCT_LABEL_COUNT_LIMIT,
): number {
  const values = new DistinctLabels()

  for (const label of labels) {
    if (label.length > 0) {
      values.add(label)

      if (values.size > limit) {
        break
      }
    }
  }

  return values.size
}

// Distinct labels, each compared first with the few already seen. A Set hashes
// a string the first time it is used as a key: on the 460-plex's 598,222
// segmentation methods, all one of two values, those hashes took 0.9 s of the
// load, against 14 ms of comparisons (O15).
class DistinctLabels {
  readonly #few: string[] = []
  readonly #more = new Set<string>()

  get size(): number {
    return this.#few.length + this.#more.size
  }

  add(label: string): void {
    if (this.#few.includes(label)) {
      return
    }

    if (this.#few.length < FEW_DISTINCT_LABELS) {
      this.#few.push(label)
    } else {
      this.#more.add(label)
    }
  }
}

function bboxForPoints(points: readonly DataPoint[]): BBox {
  if (points.length === 0) {
    return {
      minX: micrometers(0),
      maxX: micrometers(1),
      minY: micrometers(0),
      maxY: micrometers(1),
    }
  }

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const point of points) {
    if (!isFinitePoint(point)) {
      continue
    }

    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }

  if (!Number.isFinite(minX)) {
    return bboxForPoints([])
  }

  return {
    minX: micrometers(minX),
    maxX: micrometers(maxX),
    minY: micrometers(minY),
    maxY: micrometers(maxY),
  }
}

function isFinitePoint(point: DataPoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
}

function uniqueNames(
  names: readonly string[],
  fallbackPrefix: string,
): readonly string[] {
  const bases = names.map((name, index) =>
    name.trim() === '' ? `${fallbackPrefix}-${index}` : name.trim(),
  )
  // A suffix skips names stored elsewhere in the list, so c0, c0, c0-2 gives
  // c0, c0-3, c0-2 rather than two c0-2s.
  const stored = new Set(bases)

  if (stored.size === bases.length) {
    return bases
  }

  const used = new Set<string>()
  const nextSuffix = new Map<string, number>()

  return bases.map((base) => {
    if (!used.has(base)) {
      used.add(base)
      return base
    }

    let suffix = nextSuffix.get(base) ?? 2
    while (stored.has(`${base}-${suffix}`) || used.has(`${base}-${suffix}`)) {
      suffix += 1
    }
    nextSuffix.set(base, suffix + 1)
    const name = `${base}-${suffix}`
    used.add(name)

    return name
  })
}

function readStringAttribute(group: H5EntityLike, name: string): string | undefined {
  const value = group.attrs?.[name]?.value

  return typeof value === 'string' ? value : undefined
}

function readStringArrayAttribute(group: H5EntityLike, name: string): readonly string[] {
  const value = group.attrs?.[name]?.value

  if (value === undefined) {
    return []
  }

  return readStringArray(value, `attrs.${name}`)
}

function readShapeAttribute(group: H5EntityLike, name: string): readonly number[] {
  const value = group.attrs?.[name]?.value

  if (value === undefined) {
    throw new Error(`Expected H5AD ${name} attribute to be present.`)
  }

  return Array.from(readNumericArray(value, `attrs.${name}`), Number)
}

function readStringArray(value: unknown, label: string): readonly string[] {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value
  }

  if (isStringArrayLike(value)) {
    return Array.from(value)
  }

  throw new Error(`Expected H5AD ${label} to contain strings.`)
}

function readCategoryLabels(value: unknown, label: string): readonly string[] {
  if (isNumericArray(value)) {
    return Array.from({ length: value.length }, (_item, index) =>
      String(numericValue(value, index)),
    )
  }

  return readStringArray(value, label)
}

function readNumericArray(value: unknown, label: string): NumericArrayLike {
  if (isNumericArray(value)) {
    return value
  }

  throw new Error(`Expected H5AD ${label} to contain numeric values.`)
}

async function readDatasetValue(dataset: H5DatasetLike): Promise<unknown> {
  if (dataset.value !== undefined) {
    return dataset.value
  }

  if (isZarrDataset(dataset)) {
    const array = dataset.source.array
    return zarrChunkValue(
      array.shape.length >= 2
        ? await getWholeArray(array)
        : await zarr.get(array, fullArraySelection(array)),
    )
  }

  if (dataset.source?.kind === 'h5-worker') {
    return dataset.source.file.read(dataset.source.path)
  }

  return dataset.value
}

function isNumericArray(value: unknown): value is NumericArrayLike {
  return (
    (Array.isArray(value) && value.every((item) => typeof item === 'number')) ||
    value instanceof Int8Array ||
    value instanceof Uint8Array ||
    value instanceof Int16Array ||
    value instanceof Uint16Array ||
    value instanceof Int32Array ||
    value instanceof Uint32Array ||
    value instanceof Float32Array ||
    value instanceof Float64Array ||
    value instanceof BigInt64Array ||
    value instanceof BigUint64Array
  )
}

function numericValue(values: NumericArrayLike, index: number): number {
  const value = values[index]
  return typeof value === 'bigint' ? Number(value) : Number(value ?? 0)
}

function numericArrayToNumbers(values: NumericArrayLike): readonly number[] {
  const numbers: number[] = []

  for (let index = 0; index < values.length; index += 1) {
    numbers.push(numericValue(values, index))
  }

  return numbers
}

function fullArraySelection(array: H5adZarrArray): null[] {
  return Array.from({ length: array.shape.length }, () => null)
}

// Zarr boolean arrays read as 0/1 bytes, as h5wasm returns them, so boolean
// columns load as numeric tracks on every backend.
function zarrChunkValue(value: unknown): unknown {
  const data =
    typeof value === 'object' && value !== null && 'data' in value
      ? (value as { readonly data?: unknown }).data
      : undefined

  if (data instanceof zarr.BoolArray) {
    return new Uint8Array(data.buffer, data.byteOffset, data.length)
  }

  if (
    typeof value === 'object' &&
    value !== null &&
    'data' in value &&
    isZarrChunkData((value as { readonly data?: unknown }).data)
  ) {
    return (value as { readonly data: unknown }).data
  }

  return value
}

function zarrVectorReader(array: H5adZarrArray): H5adVectorReader {
  return {
    itemSize: zarrDataTypeByteSize(array.dtype),
    slice: (start, end) => zarrNumericVector(array, start, end),
  }
}

function h5WorkerVectorReader(
  source: H5adWorkerArraySource,
  label: string,
): H5adVectorReader {
  return {
    itemSize: source.itemSize ?? 8,
    async slice(start, end, signal) {
      if (start >= end) {
        return []
      }

      const value = await source.file.read(source.path, {
        slice: [[start, end]],
        ...(signal === undefined ? {} : { signal }),
      })
      return readNumericArray(value, label)
    },
  }
}

// The decoded size of a dataset in an H5 file worker; null for other datasets.
function h5WorkerDatasetBytes(dataset: H5DatasetLike): number | null {
  if (dataset.source?.kind !== 'h5-worker' || dataset.shape === null) {
    return null
  }

  return (
    dataset.shape.reduce((product, size) => product * size, 1) *
    (dataset.source.itemSize ?? 8)
  )
}

async function zarrNumericVector(
  array: H5adZarrArray,
  start: number,
  end: number,
): Promise<NumericArrayLike> {
  if (start >= end) {
    return []
  }

  const value = zarrChunkValue(await zarr.get(array, [zarr.slice(start, end, 1)]))
  return readNumericArray(value, array.path)
}

function isZarrChunkData(value: unknown): boolean {
  return isNumericArray(value) || isStringArrayLike(value)
}

function isStringArrayLike(value: unknown): value is Iterable<string> {
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string')
  }

  if (typeof value !== 'object' || value === null || !(Symbol.iterator in value)) {
    return false
  }

  const preview = Array.from(value as Iterable<unknown>)
  return preview.every((item) => typeof item === 'string')
}

function readShapeDimension(
  shape: readonly number[],
  index: number,
  label: string,
): number {
  const value = shape[index]

  if (value === undefined || !Number.isInteger(value) || value < 0) {
    throw new Error(`Expected H5AD ${label} shape[${index}] to be valid.`)
  }

  return value
}

function isDataset(value: unknown): value is H5DatasetLike {
  return (
    typeof value === 'object' && value !== null && 'shape' in value && 'value' in value
  )
}

function isZarrDataset(value: H5DatasetLike): value is H5DatasetLike & {
  readonly source: H5adZarrArraySource
} {
  return value.source?.kind === 'zarr'
}

function isGroup(value: unknown): value is H5GroupLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'keys' in value &&
    typeof (value as { readonly keys?: unknown }).keys === 'function' &&
    'get' in value &&
    typeof (value as { readonly get?: unknown }).get === 'function'
  )
}

function isCategoricalGroup(value: unknown): value is H5GroupLike {
  return (
    isGroup(value) &&
    value.get('codes') !== null &&
    value.get('codes') !== undefined &&
    value.get('categories') !== null &&
    value.get('categories') !== undefined
  )
}

function isNullableArrayGroup(value: unknown): value is H5GroupLike {
  if (!isGroup(value)) {
    return false
  }

  const encodingType = readStringAttribute(value, 'encoding-type')
  return (
    encodingType === 'nullable-string-array' ||
    encodingType === 'nullable-integer' ||
    encodingType === 'nullable-boolean'
  )
}

function expectDataset(value: unknown, label: string): H5DatasetLike {
  if (!isDataset(value)) {
    throw new Error(`Expected H5AD ${label} to be a dataset.`)
  }

  return value
}

function expectGroup(value: unknown, label: string): H5GroupLike {
  if (!isGroup(value)) {
    throw new Error(`Expected H5AD ${label} to be a group.`)
  }

  return value
}
