import { datasetFetch } from '../data/datasetFetch'
import { S3AccessError } from '../data/s3Access'
import {
  collectionImageFor,
  collectionStoreCoordinateSystemFor,
  datasetFileUrl,
  datasetImageFor,
  datasetManifestFor,
  setDatasetManifest,
} from '../data/datasetFiles'
import {
  folderListingFor,
  folderListingMissing,
  readFolderListing,
  setFolderListing,
} from '../data/folderListing'
import {
  fetchHead,
  isKnownFile,
  likelyMissingFileError,
  noteExpectedFile,
  noteReadableResponse,
} from '../data/hostResponses'
import { responseValidator } from '../data/persistentByteRangeCache'
import { readZipDirectory, ZIP_METHOD_STORED } from '../data/zipArchive'
import {
  registerZipFolder,
  withZipFolders,
  zipFolderFor,
  zipFolderRoot,
} from '../data/zipFolder'
import {
  CosmxRunChoiceError,
  DatasetAddressCredentialsError,
  DatasetAddressError,
  DatasetDetectionError,
  DatasetReaderError,
  PROBE_HIDDEN_ERROR,
  PROBE_NO_RESPONSE,
  PROBE_NOT_LISTED,
  datasetDetectionError,
  isTimedOutProbe,
  isWebAddress,
  UnsupportedZipError,
} from './datasetDetectionError'
import { parseAnnDataSectionUrl, type AnnDataSectionRef } from './annDataSections'
import { icechunkCompanionFileUrl, isIcechunkUrl } from '../zarr/icechunkUrl'
import { omeZarrImageRootUrl } from '../zarr/omeZarrLoader'
import { isOmeZarrImageUrl } from '../zarr/omeZarrUrl'
import { urlFileName } from '../data/urlFileName'
import { isNd2Url } from '../nd2/nd2Url'
import { isCziUrl } from '../czi/cziUrl'
import { isLifUrl } from '../lif/lifUrl'
import { isJpegUrl, isPngUrl, sniffRasterKind } from '../raster/rasterUrl'
import { isBdvHdf5CandidateUrl, isBdvUrl } from '../bdv/bdvUrl'
import { isZarrZipUrl } from '../zarr/zarrZipUrl'
import { isQptiffUrl } from '../tiff/qptiff'
import { isSvsUrl } from '../tiff/svs'
import { sniffTiffKind, type ReadSniffRange } from '../tiff/tiffSniff'
import { folderFileUrl } from '../utils/folderUrl'
import {
  DATASET_MANIFEST_FILE,
  DatasetManifestError,
  VISIUM_HD_MANIFEST_SEGMENTED_OUTPUTS,
  isDatasetManifestUrl,
  looksLikeDatasetManifest,
  manifestZchunkStoreUrl,
  parseDatasetManifest,
  resolveManifestPath,
  type CosmxDatasetManifest,
  type DatasetImageAttachment,
  type DatasetManifest,
  type DatasetManifestFile,
  type H5adDatasetManifest,
  type MerscopeDatasetManifest,
  type VisiumDatasetManifest,
  type VisiumHdDatasetManifest,
  type VisiumHdManifestSegmentedOutput,
  XENIUM_MANIFEST_FILE_DEFAULTS,
} from './datasetManifest'
import {
  isMexMatrixPath,
  mexSiblingPath,
  VISIUM_ANALYSIS_FILE_CANDIDATES,
  VISIUM_FILE_DEFAULTS,
  VISIUM_FULLRES_IMAGE_FILE,
  VISIUM_LEGACY_TISSUE_POSITIONS,
  VISIUM_MEX_FILE_DEFAULTS,
  VISIUM_MEX_LIST_FILES,
  VISIUM_OPTIONAL_FILES,
  type VisiumAnalysisFileKey,
} from './visiumFormat'
import { MERSCOPE_FILE_DEFAULTS } from './merscopeFormat'
import { cosmxFileFromName, cosmxFileName, type CosmxFileRole } from './cosmxFiles'
import { isSpatialDataRootMetadata } from './spatialDataCatalog'
import { ATERA_EXPERIMENT_FILE, ATERA_FILE_DEFAULTS } from './ateraFormat'
import { visiumHdRequiredBinPaths } from './visiumHdStrategy'
import { DatasetCache, retainDataset } from './datasetCache'
import { DATASET_READER_NAMES, type DatasetReader } from './datasetReader'
import type { CellId } from '../data/cellid'
import type { VisiumHdSegmentedOutputPaths } from './visiumHdSegmentationModel'
import type { SpatialDataset, SpatialElementId } from './spatialDataset'
import type { VisiumHdBinDescriptor, VisiumHdBinSizeMicrometers } from './visiumHdDataset'
import type {
  AnnDataH5adDataset,
  AnnDataVisiumView,
  H5adLoadProgressReporter,
} from './h5adDataset'
import type { SpatialDataSelection } from './spatialDataDataset'
import type { SegmentedImageView } from './segmentedImageModel'
import { FetchTimeoutError, fetchWithRetry } from '../data/fetchRetry'
import { hasUrlUserinfo } from '../utils/urlCredentials'
import {
  isS3Address,
  resolveS3Path,
  s3AddressProblem,
  s3SourceOf,
} from '../utils/s3Address'

export type AnySpatialDataset = SpatialDataset<CellId> | SpatialDataset<SpatialElementId>

export type SpatialDatasetDetection =
  | {
      readonly platform: 'xenium'
      readonly baseUrl: string
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'atera'
      readonly baseUrl: string
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'h5ad'
      readonly baseUrl: string
      // An .h5ad file, or a store holding AnnData: with `source: 'icechunk'`
      // an Icechunk repository, with `source: 'zarr'` a Zarr store.
      readonly h5adUrl: string
      readonly source?: 'icechunk' | 'zarr'
      // The .h5ad file's size from detection's HEAD, so that reading it need
      // not ask again.
      readonly byteLength?: number
      // One section of the file (see annDataSections.ts): `baseUrl` is the
      // section's URL, and the file's dataset, opened from `fileUrl`, reads it.
      readonly section?: {
        readonly fileUrl: string
        readonly column: string
        readonly value: string
      }
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'spatialdata'
      readonly baseUrl: string
      readonly spatialDataUrl: string
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'image'
      readonly baseUrl: string
      readonly imageUrl: string
      readonly imageKind?:
        | 'tiff'
        | 'qptiff'
        | 'svs'
        | 'ndpi'
        | 'nd2'
        | 'czi'
        | 'lif'
        | 'bdv'
        | 'png'
        | 'jpeg'
        | 'ome-zarr'
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'visium'
      readonly baseUrl: string
      readonly files: VisiumDetectedFiles
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'merscope'
      readonly baseUrl: string
      readonly files: MerscopeDetectedFiles
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'cosmx'
      readonly baseUrl: string
      readonly files: CosmxDetectedFiles
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'visium-hd'
      readonly baseUrl: string
      readonly bins: readonly VisiumHdBinDescriptor[]
      readonly segmentedScalefactorsPath?: string
      readonly segmentedOutputs?: VisiumHdSegmentedOutputPaths
      readonly manifest?: DatasetManifest
      readonly checked: readonly DatasetProbeResult[]
    }
  | {
      readonly platform: 'unknown'
      readonly baseUrl: string
      readonly checked: readonly DatasetProbeResult[]
    }

// Standard Visium files, as paths relative to the dataset (or manifest) root
// or absolute URLs.
export interface VisiumDetectedFiles {
  readonly tissuePositions: string
  readonly scalefactors: string
  // An .h5, or a MEX matrix.mtx when `filteredMatrixMex` is set.
  readonly filteredMatrix: string
  readonly filteredMatrixMex?: VisiumMexListPaths
  readonly hiresImage?: string
  readonly lowresImage?: string
  // The full-resolution microscope image, which only a manifest names.
  readonly fullresImage?: string
  // Analysis files a manifest names; others are searched for.
  readonly analysis?: Readonly<Partial<Record<VisiumAnalysisFileKey, string>>>
}

// The barcode and feature lists of a MEX matrix.
export interface VisiumMexListPaths {
  readonly barcodes: string
  readonly features: string
}

// MERSCOPE files, as paths relative to the dataset (or manifest) root or
// absolute URLs.
export interface MerscopeDetectedFiles {
  readonly cellByGene: string
  readonly cellMetadata: string
  readonly cellBoundaries?: string
  // From the boundary probe's Content-Length, when the host sent one.
  readonly cellBoundariesByteLength?: number
  readonly detectedTranscripts?: string
  // From the transcripts probe's Content-Length, when the host sent one.
  readonly detectedTranscriptsByteLength?: number
  // The MERSCOPE Vizualizer zip, which holds the image pyramids.
  readonly vzg?: string
}

// One CosMx run's flat files, as paths relative to the dataset (or manifest)
// root or absolute URLs.
export interface CosmxDetectedFiles {
  readonly exprMat: string
  readonly metadata: string
  readonly polygons?: string
  // From the polygons probe's Content-Length, when the host sent one.
  readonly polygonsByteLength?: number
  readonly fovPositions?: string
}

export interface DatasetProbeResult {
  readonly path: string
  readonly url: string
  readonly ok: boolean
  readonly status?: number
  readonly error?: string
  // The HEAD response's Content-Length, when asked for and present, and its
  // ETag or Last-Modified with it.
  readonly byteLength?: number
  readonly validator?: string
}

export interface DetectSpatialDatasetOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  // The reader chosen for the address, in place of detection
  // (detectWithReader).
  readonly reader?: DatasetReader
}

export interface CreateSpatialDatasetOptions extends DetectSpatialDatasetOptions {
  // A reader's steps, for the loading list and the activity log: the
  // AnnData-based readers' and Visium HD's.
  readonly onH5adLoadProgress?: H5adLoadProgressReporter
  // The detection the load already made, used instead of probing the
  // dataset again when it is of this URL (EXP-024). It is passed with each
  // load, so it never outlives one.
  readonly detection?: SpatialDatasetDetection
  // The SpatialData view to open, in place of the one set for the URL.
  readonly spatialDataSelection?: SpatialDataSelection
  // An image's cells view to open (plan 34-D1); the image alone without.
  readonly imageCellsView?: SegmentedImageView
  // For a preview: see CachedSpatialDatasetOptions.boundedRead.
  readonly boundedRead?: boolean
  // For a preview: see CachedSpatialDatasetOptions.skipObsColumns.
  readonly skipObsColumns?: boolean
}

export interface CachedSpatialDatasetOptions {
  readonly onH5adLoadProgress?: H5adLoadProgressReporter
  readonly detection?: SpatialDatasetDetection
  // The view to open, in place of the one set for the URL: a load's, which
  // is set for the URL once it replaces the dataset on screen (EXP-002).
  readonly spatialDataSelection?: SpatialDataSelection
  readonly visiumView?: AnnDataVisiumView
  // An image's cells view (plan 34-D1), or null for the image alone, in
  // place of the one set for the URL.
  readonly imageCellsView?: SegmentedImageView | null
  // Opens a plain .h5ad file for a preview (collectionPreviewData.ts): its
  // /X is sliced per request by range rather than read whole at load, so
  // opening it reads only what a preview needs. Kept apart in the cache from
  // the dataset the main view opens, which keeps its worker-held /X. For
  // other datasets it changes nothing, so callers set it only for a plain
  // .h5ad file.
  readonly boundedRead?: boolean
  // Opens an AnnData table for a preview without its obs columns
  // (H5adDatasetOptions.skipObsColumns), kept apart in the cache as
  // boundedRead is. A Burnside section's 37 columns were 7 MiB and 180
  // requests of a preview's reads. Callers set it only for an AnnData table
  // that is not a section of a file.
  readonly skipObsColumns?: boolean
  // The caller's cancel. Opening the dataset stops once every caller has
  // cancelled.
  readonly signal?: AbortSignal
}

const VISIUM_HD_BINS: readonly {
  readonly size: VisiumHdBinSizeMicrometers
  readonly outputPath: string
}[] = [
  { size: 2, outputPath: 'binned_outputs/square_002um' },
  { size: 8, outputPath: 'binned_outputs/square_008um' },
  { size: 16, outputPath: 'binned_outputs/square_016um' },
]

// The 8 µm tier's positions file, probed with the Zarr metadata, so that a
// Visium HD run's tiers are probed next rather than after the Visium and
// MERSCOPE probes (R4 lead 5). Its HEAD serves the tier probe too. Xenium and
// Atera folders, found before, make no extra request (plan 18, D8).
const VISIUM_HD_MARKER_PATH = visiumHdBinDescriptor(
  8,
  'binned_outputs/square_008um',
).tissuePositionsPath

const VISIUM_HD_SEGMENTED_OUTPUT_PROBES = [
  {
    key: 'scalefactorsPath',
    path: 'segmented_outputs/spatial/scalefactors_json.json',
  },
  {
    key: 'filteredFeatureCellMatrixH5Path',
    path: 'segmented_outputs/filtered_feature_cell_matrix.h5',
  },
  {
    key: 'rawFeatureCellMatrixH5Path',
    path: 'segmented_outputs/raw_feature_cell_matrix.h5',
  },
  {
    key: 'cellSegmentationsGeojsonPath',
    path: 'segmented_outputs/cell_segmentations.geojson',
  },
  {
    key: 'nucleusSegmentationsGeojsonPath',
    path: 'segmented_outputs/nucleus_segmentations.geojson',
  },
  {
    key: 'nucleusInstanceMaskTiffPath',
    path: 'segmented_outputs/nucleus_instance_mask.tiff',
  },
  {
    key: 'graphclustAnnotatedCellSegmentationsGeojsonPath',
    path: 'segmented_outputs/graphclust_annotated_cell_segmentations.geojson',
  },
  {
    key: 'graphclustAnnotatedNucleusSegmentationsGeojsonPath',
    path: 'segmented_outputs/graphclust_annotated_nucleus_segmentations.geojson',
  },
] as const satisfies readonly {
  readonly key: keyof VisiumHdSegmentedOutputPaths
  readonly path: string
}[]

// Besides the datasets in use, the few opened last are kept for reopening.
const MAX_INACTIVE_SPATIAL_DATASETS = 2
const spatialDatasetCache = new DatasetCache<AnySpatialDataset>(
  MAX_INACTIVE_SPATIAL_DATASETS,
)
// Coordinate system, image, and unit choices per SpatialData store URL, and
// the Visium library and off-tissue spots per AnnData URL: the view on
// screen. Kept here so every caller that only knows the URL gets the
// matching instance. A load sets its view once it replaces the dataset on
// screen, so the view on screen keeps answering until then.
const spatialDataSelections = new Map<string, SpatialDataSelection>()
const visiumViews = new Map<string, AnnDataVisiumView>()
// The segmentation and level an image's cells are measured from (plan 34-D1),
// per image URL, while its cells view is on screen.
const imageCellsViews = new Map<string, SegmentedImageView>()

export function setSpatialDataSelection(
  baseUrl: string,
  selection: SpatialDataSelection | undefined,
): void {
  const key = normalizeBaseUrl(baseUrl)

  if (selection === undefined || Object.keys(selection).length === 0) {
    spatialDataSelections.delete(key)
  } else {
    spatialDataSelections.set(key, selection)
  }

  // Drop instances built for other selections so their tables, label
  // traces, and chunk caches can be released.
  const shown = `\nspatialData=${JSON.stringify(spatialDataSelectionFor(key))}\n`
  spatialDatasetCache.delete(
    (cacheKey) => cacheKey.startsWith(`${key}\n`) && !cacheKey.includes(shown),
  )
}

// The cells view on screen for an image, or undefined for the image alone.
// Instances of other cells views are dropped, with their tables; the image
// alone is kept, as it holds little.
export function setImageCellsView(
  baseUrl: string,
  view: SegmentedImageView | undefined,
): void {
  const key = normalizeBaseUrl(baseUrl)

  if (view === undefined) {
    imageCellsViews.delete(key)
  } else {
    imageCellsViews.set(key, view)
  }

  const shown = `\ncells=${imageCellsViewKey(view)}`
  spatialDatasetCache.delete(
    (cacheKey) =>
      cacheKey.startsWith(`${key}\n`) &&
      !cacheKey.includes('\ncells=\n') &&
      !cacheKey.endsWith('\ncells=') &&
      !cacheKey.includes(`${shown}\n`) &&
      !cacheKey.endsWith(shown),
  )
}

export function imageCellsViewFor(baseUrl: string): SegmentedImageView | undefined {
  return imageCellsViews.get(normalizeBaseUrl(baseUrl))
}

// A picked file has no URL to tell it apart, so each gets a number.
const pickedFileKeys = new WeakMap<Blob, number>()
let nextPickedFileKey = 1

function imageCellsViewKey(view: SegmentedImageView | undefined): string {
  if (view === undefined) return ''
  const { segmentation } = view
  let file = 0

  if (segmentation.file !== undefined) {
    file = pickedFileKeys.get(segmentation.file) ?? nextPickedFileKey++
    pickedFileKeys.set(segmentation.file, file)
  }

  return JSON.stringify([
    segmentation.url,
    segmentation.format,
    segmentation.coordinates,
    file,
    view.level ?? null,
  ])
}

// A Visium view is placed on the file's one read, so the instances of other
// views are kept.
export function setVisiumView(
  baseUrl: string,
  view: AnnDataVisiumView | undefined,
): void {
  const key = normalizeBaseUrl(baseUrl)

  if (view === undefined || Object.keys(view).length === 0) {
    visiumViews.delete(key)
  } else {
    visiumViews.set(key, view)
  }
}

export function visiumViewFor(baseUrl: string): AnnDataVisiumView {
  return visiumViews.get(normalizeBaseUrl(baseUrl)) ?? {}
}

// The viewer's selection (`selection`, else the one set for the URL), else
// the dataset manifest's `options`, with the coordinate system a collection
// entry names over them. A manifest or collection only sets the starting
// view: any selection made since replaces it whole, because images and units
// belong to one coordinate system.
export function spatialDataSelectionFor(
  baseUrl: string,
  selection?: SpatialDataSelection,
): SpatialDataSelection {
  const key = normalizeBaseUrl(baseUrl)
  const chosen = selection ?? spatialDataSelections.get(key)

  if (chosen !== undefined && Object.keys(chosen).length > 0) {
    return chosen
  }

  const manifest = datasetManifestFor(key)
  const manifestOptions = manifest?.platform === 'spatialdata' ? manifest.options : {}
  const coordinateSystem = collectionStoreCoordinateSystemFor(key)

  return coordinateSystem === undefined
    ? manifestOptions
    : { ...manifestOptions, coordinateSystem }
}
const DATASET_PROBE_TIMEOUT_MS = 15_000
// The folder index only saves requests, so a slow one is not waited for long.
const FOLDER_LISTING_TIMEOUT_MS = 5_000
// Probe error for a file the folder's index page does not list.
const NOT_LISTED = PROBE_NOT_LISTED

export async function detectSpatialDataset(
  baseUrl: string,
  options: DetectSpatialDatasetOptions = {},
): Promise<SpatialDatasetDetection> {
  // An S3 address arrives here as its HTTPS address (s3Address.ts); one still
  // written as s3:// could not be turned into one, and says why.
  if (isS3Address(baseUrl)) {
    throw s3AddressProblem(baseUrl)
  }

  // Before any request: an address without its https:// would otherwise be
  // requested from this page's host, or fail as a network error.
  if (!isWebAddress(baseUrl)) {
    throw new DatasetAddressError(baseUrl)
  }

  if (hasUrlUserinfo(baseUrl)) {
    throw new DatasetAddressCredentialsError(baseUrl)
  }

  const normalizedBaseUrl = normalizeBaseUrl(baseUrl)

  try {
    const detection = await detectSpatialDatasetLayout(
      normalizedBaseUrl,
      options,
      // A trailing slash names a folder, which is not a file to read the
      // first bytes of.
      !/\/$/.test(baseUrl.split(/[?#]/)[0] ?? baseUrl),
    )
    // A cancelled detection leaves the last one's registrations (EXP-206).
    options.signal?.throwIfAborted()
    setDatasetManifest(
      normalizedBaseUrl,
      detection.platform === 'unknown' ? undefined : detection.manifest,
    )
    const previous = datasetDetections.get(normalizedBaseUrl)

    // The same address opened with another reader: instances the other one
    // built are not reused.
    if (previous !== undefined && previous.platform !== detection.platform) {
      spatialDatasetCache.delete((key) => key.startsWith(`${normalizedBaseUrl}\n`))
    }

    if (detection.platform === 'unknown') {
      datasetDetections.delete(normalizedBaseUrl)
    } else {
      datasetDetections.set(normalizedBaseUrl, detection)
    }

    return detection
  } catch (error) {
    // A probe that failed because the caller aborted can surface as another
    // error, such as a manifest file that "is not readable".
    options.signal?.throwIfAborted()

    if (error instanceof DatasetManifestError) {
      setDatasetManifest(normalizedBaseUrl, undefined)
      datasetDetections.delete(normalizedBaseUrl)
    }

    throw error
  }
}

// The last detection of each URL that found a dataset. A dataset opened
// without a detection, such as by a Xenium load's first boundary read or a
// collection preview, takes it rather than probing the folder again
// (EXP-204). A later detection of the URL replaces it.
const datasetDetections = new Map<string, SpatialDatasetDetection>()

// For tests.
export function clearDatasetDetections(): void {
  datasetDetections.clear()
}

async function detectSpatialDatasetLayout(
  normalizedBaseUrl: string,
  options: DetectSpatialDatasetOptions,
  // Whether the address may be a file whose name hides its format, which
  // detection then reads the first bytes of (sniffImageFile).
  mayBeFile = false,
): Promise<SpatialDatasetDetection> {
  const checked: DatasetProbeResult[] = []
  const section = parseAnnDataSectionUrl(normalizedBaseUrl)

  if (section !== null) {
    return detectAnnDataSection(normalizedBaseUrl, section, options)
  }

  if (options.reader !== undefined) {
    return detectWithReader(normalizedBaseUrl, options.reader, options, checked)
  }

  if (isDatasetManifestUrl(normalizedBaseUrl)) {
    const manifest = await readDatasetManifest(
      normalizedBaseUrl,
      'required',
      options,
      checked,
    )
    await registerManifestRoot(manifest, options)

    return detectFromManifest(normalizedBaseUrl, manifest, options, checked)
  }

  if (isH5adUrl(normalizedBaseUrl)) {
    // Labelled with the file the address names, which detection errors
    // repeat (ISS-039).
    const h5adProbe = await probeDirectDatasetUrl(
      normalizedBaseUrl,
      urlFileName(normalizedBaseUrl),
      options,
      { byteLength: true, named: true },
    )
    checked.push(h5adProbe)

    return h5adProbe.ok
      ? {
          platform: 'h5ad',
          baseUrl: normalizedBaseUrl,
          h5adUrl: normalizedBaseUrl,
          ...(h5adProbe.byteLength === undefined
            ? {}
            : { byteLength: h5adProbe.byteLength }),
          checked,
        }
      : {
          platform: 'unknown',
          baseUrl: normalizedBaseUrl,
          checked,
        }
  }

  if (isIcechunkUrl(normalizedBaseUrl)) {
    return detectIcechunkRepository(normalizedBaseUrl, options, checked)
  }

  if (isZarrZipUrl(normalizedBaseUrl)) {
    return detectZarrZip(normalizedBaseUrl, options, checked)
  }

  const cosmxFile = cosmxFileFromName(urlFileName(normalizedBaseUrl))

  if (cosmxFile !== null) {
    return detectCosmxRunFromFile(normalizedBaseUrl, cosmxFile, options, checked)
  }

  if (isZarrImageOnlyUrl(normalizedBaseUrl)) {
    const zarrRootUrl = omeZarrImageRootUrl(normalizedBaseUrl)
    const probes = await Promise.all(
      zarrMetadataProbePaths(normalizedBaseUrl).map((path) =>
        probeDatasetPath(zarrRootUrl, path, options),
      ),
    )
    checked.push(...probes)

    const rootContent = await probeZarrRootContent(zarrRootUrl, probes, options)

    if (rootContent !== null) {
      checked.push(rootContent.probe)
      return zarrStoreDetection(
        normalizedBaseUrl,
        zarrRootUrl,
        rootContent.content,
        checked,
      )
    }

    return probes.some((probe) => probe.ok)
      ? {
          platform: 'image',
          baseUrl: normalizedBaseUrl,
          imageUrl: normalizedBaseUrl,
          imageKind: 'ome-zarr',
          checked,
        }
      : {
          platform: 'unknown',
          baseUrl: normalizedBaseUrl,
          checked,
        }
  }

  if (isImageOnlyUrl(normalizedBaseUrl)) {
    const imageProbe = await probeDirectDatasetUrl(
      normalizedBaseUrl,
      imagePathLabel(normalizedBaseUrl),
      options,
      { named: true },
    )
    checked.push(imageProbe)

    return imageProbe.ok
      ? {
          platform: 'image',
          baseUrl: normalizedBaseUrl,
          imageUrl: normalizedBaseUrl,
          imageKind: imageFileKind(normalizedBaseUrl),
          checked,
        }
      : {
          platform: 'unknown',
          baseUrl: normalizedBaseUrl,
          checked,
        }
  }

  // An .h5 that is a BigDataViewer HDF5 file opens as an image; any other
  // (a 10x feature-barcode matrix) is detected as before.
  if (isBdvHdf5CandidateUrl(normalizedBaseUrl)) {
    const bdv = await detectBdvHdf5(normalizedBaseUrl, options, checked)

    if (bdv !== undefined) {
      return bdv
    }
  }

  await registerFolderListing(normalizedBaseUrl, options)

  const manifestUrl = manifestUrlIn(normalizedBaseUrl)
  const [readManifest, xeniumManifest, ateraManifest] = await Promise.all([
    readDatasetManifest(manifestUrl, 'optional', options, checked),
    probeDatasetPath(normalizedBaseUrl, 'experiment.xenium', options),
    probeDatasetPath(normalizedBaseUrl, ATERA_EXPERIMENT_FILE, options),
  ])
  // A manifest read that got no answer does not show the folder has none: one
  // an earlier detection of this folder found still holds (EXP-205).
  const manifest =
    readManifest ??
    (manifestUnanswered(checked.find((probe) => probe.url === manifestUrl))
      ? datasetManifestFor(normalizedBaseUrl)
      : undefined)

  if (manifest !== undefined) {
    if (normalizeBaseUrl(manifest.rootUrl) !== normalizedBaseUrl) {
      await registerManifestRoot(manifest, options)
    }

    return detectFromManifest(normalizedBaseUrl, manifest, options, checked)
  }

  checked.push(xeniumManifest)

  if (xeniumManifest.ok) {
    return {
      platform: 'xenium',
      baseUrl: normalizedBaseUrl,
      checked,
    }
  }

  checked.push(ateraManifest)

  if (ateraManifest.ok) {
    return {
      platform: 'atera',
      baseUrl: normalizedBaseUrl,
      checked,
    }
  }

  // A host that answered none of the first requests in time will not answer
  // the later stages either, each of which would wait out its own timeout.
  if (checked.every(isTimedOutProbe)) {
    return { platform: 'unknown', baseUrl: normalizedBaseUrl, checked }
  }

  // CosMx flat files carry the run's name, so a folder is known as a run only
  // by its index page; this makes no request without one.
  const listedCosmx = listedCosmxRun(normalizedBaseUrl)

  if (listedCosmx !== null) {
    return detectCosmxRun(normalizedBaseUrl, listedCosmx, options, checked)
  }

  // The 8 µm tier's positions file is probed alongside the Zarr metadata.
  const [zarrMetadataProbes, visiumHdMarker] = await Promise.all([
    probeZarrMetadata(normalizedBaseUrl, options),
    probeDatasetPath(normalizedBaseUrl, VISIUM_HD_MARKER_PATH, options, {
      byteLength: true,
    }),
  ])
  checked.push(...zarrMetadataProbes)
  const zarrMetadataProbe = zarrMetadataProbes.find((probe) => probe.ok)
  const rootContent = await probeZarrRootContent(
    normalizedBaseUrl,
    zarrMetadataProbes,
    options,
  )

  if (rootContent !== null) {
    checked.push(rootContent.probe)
    return zarrStoreDetection(
      normalizedBaseUrl,
      normalizedBaseUrl,
      rootContent.content,
      checked,
    )
  }

  if (zarrMetadataProbe !== undefined) {
    return {
      platform: 'image',
      baseUrl: normalizedBaseUrl,
      imageUrl: joinUrl(normalizedBaseUrl, zarrMetadataProbe.path),
      imageKind: 'ome-zarr',
      checked,
    }
  }

  // A folder with the 8 µm tier's positions file is looked at for Visium HD
  // before the Visium and MERSCOPE probes. When no tier is complete,
  // detection goes on, and the probes made here are listed where the Visium
  // HD probes are.
  const earlyVisiumHd = visiumHdMarker.ok
    ? await probeVisiumHdOutputs(normalizedBaseUrl, options, [visiumHdMarker])
    : undefined

  if (earlyVisiumHd !== undefined && earlyVisiumHd.bins.length > 0) {
    checked.push(...earlyVisiumHd.probes)
    return visiumHdDetection(
      normalizedBaseUrl,
      earlyVisiumHd.bins,
      earlyVisiumHd.segmentedOutputs,
      undefined,
      checked,
    )
  }

  // Standard Visium and MERSCOPE are probed together, after the Xenium,
  // Atera, and Zarr probes, so those datasets make no extra requests.
  const [visiumFiles, merscopeProbes] = await Promise.all([
    probeVisiumOutputs(normalizedBaseUrl, options, checked),
    probeMerscopeOutputs(normalizedBaseUrl, options),
  ])

  if (visiumFiles !== null) {
    return {
      platform: 'visium',
      baseUrl: normalizedBaseUrl,
      files: visiumFiles,
      checked,
    }
  }

  checked.push(...merscopeProbes.probes)

  if (merscopeProbes.files !== null) {
    return {
      platform: 'merscope',
      baseUrl: normalizedBaseUrl,
      files: merscopeProbes.files,
      checked,
    }
  }

  const {
    bins,
    segmentedOutputs,
    probes: visiumHdProbes,
  } = earlyVisiumHd ??
  (await probeVisiumHdOutputs(normalizedBaseUrl, options, [visiumHdMarker]))
  checked.push(...visiumHdProbes)

  if (bins.length > 0) {
    return visiumHdDetection(
      normalizedBaseUrl,
      bins,
      segmentedOutputs,
      undefined,
      checked,
    )
  }

  // An AnnData store written before anndata 0.8, or a SpatialData store from
  // early spatialdata, has no root metadata the Zarr probes find, so a folder
  // that is nothing else is looked at for an obs dataframe or consolidated
  // metadata after the platforms above (a `.zarr` folder was looked at with
  // the Zarr probes).
  const legacyStore = isZarrStoreUrl(normalizedBaseUrl)
    ? null
    : await probeLegacyZarrRoot(normalizedBaseUrl, options)

  if (legacyStore !== null) {
    checked.push(legacyStore.probe)
    return zarrStoreDetection(
      normalizedBaseUrl,
      normalizedBaseUrl,
      legacyStore.content,
      checked,
    )
  }

  // Last, so no dataset above makes the request: a file whose name does not
  // say what it is, unless the folder's index page shows the address is a
  // folder.
  const image =
    mayBeFile && folderListingFor(normalizedBaseUrl) === undefined
      ? await sniffImageFile(normalizedBaseUrl, options, checked)
      : null

  if (image !== null) {
    return image
  }

  return {
    platform: 'unknown',
    baseUrl: normalizedBaseUrl,
    checked,
  }
}

// A PNG or JPEG that detection knew by its first bytes rather than its name.
function isSniffedRaster(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'image' }>,
): boolean {
  return (
    (detection.imageKind === 'png' || detection.imageKind === 'jpeg') &&
    !isPngUrl(detection.imageUrl) &&
    !isJpegUrl(detection.imageUrl)
  )
}

// A TIFF header and the 4 bytes after it, which hold a PNG's 8-byte
// signature and a JPEG's start-of-image marker too.
const SNIFF_HEADER_BYTES = 12

// Reads the first bytes of an address that matched no dataset layout, in case
// it is an image saved without a name that says so: a PNG or JPEG by its
// signature, an NDPI slide, or another TIFF (which the loader tells apart, an
// SVS or QPTIFF by their descriptions). The probe joins `checked` only when
// an image is found, so an address that is not one is reported as before.
async function sniffImageFile(
  url: string,
  options: DetectSpatialDatasetOptions,
  checked: readonly DatasetProbeResult[],
): Promise<SpatialDatasetDetection | null> {
  // The fragment names a view of the file (`#ifd=N`), not the file.
  const fileUrl = url.split('#')[0] ?? url
  const fetcher = options.fetcher ?? datasetFetch
  const read: ReadSniffRange = async (start, length) => {
    const response = await fetchWithTimeout(
      fetcher,
      fileUrl,
      { headers: { Range: `bytes=${start}-${start + length - 1}` } },
      options.signal,
      DATASET_PROBE_TIMEOUT_MS,
    )

    noteReadableResponse(fileUrl, response.status)

    // A host that ignores Range answers 200 with the whole file, which is
    // not read.
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }

    return new Uint8Array(await response.arrayBuffer()).subarray(0, length)
  }

  try {
    // The header read serves the raster check and the TIFF's first read.
    const header = await read(0, SNIFF_HEADER_BYTES)

    if (header === null) {
      return null
    }

    const kind =
      sniffRasterKind(header) ??
      (await sniffTiffKind((start, length) =>
        start === 0 && length <= header.length
          ? Promise.resolve(header.subarray(0, length))
          : read(start, length),
      ))

    return kind === null
      ? null
      : {
          platform: 'image',
          baseUrl: url,
          imageUrl: url,
          imageKind: kind,
          checked: [
            ...checked,
            { path: imagePathLabel(url), url: fileUrl, ok: true, status: 206 },
          ],
        }
  } catch {
    // A read that failed leaves detection as it would be without the read.
    options.signal?.throwIfAborted()
    return null
  }
}

// A reader chosen for the address (the reader menu on the address field, or
// `reader=` in a link) in place of detection. Only that platform's files are
// looked for, under their standard names, and no dataset manifest is read, so
// a folder whose manifest or files route it elsewhere opens as chosen, and a
// file whose name hides its format opens as the chosen kind. When the files
// are not there the address is unknown, as an undetected one is, with the
// probes this reader made. A zip or Icechunk repository is still routed by
// what it holds, and refused when that is another platform.
async function detectWithReader(
  url: string,
  reader: DatasetReader,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const unknown: SpatialDatasetDetection = { platform: 'unknown', baseUrl: url, checked }
  const name = DATASET_READER_NAMES[reader]

  if (isDatasetManifestUrl(url)) {
    throw new DatasetReaderError(
      `${url} is a dataset manifest, which names its own platform, so the ${name} reader does not open it. Choose Detect automatically in the reader menu.`,
    )
  }

  if (isIcechunkUrl(url) || isZarrZipUrl(url)) {
    if (reader === 'xenium' && isZarrZipUrl(url)) {
      throw new UnsupportedZipError(
        `The Xenium reader cannot open a zip (${url}): only Atera runs are read from one. Unzip the run and host its folder.`,
      )
    }

    const detection = isIcechunkUrl(url)
      ? await detectIcechunkRepository(url, options, checked)
      : await detectZarrZip(url, options, checked)

    if (detection.platform !== 'unknown' && detection.platform !== reader) {
      throw new DatasetReaderError(
        `The ${name} reader cannot open ${url}: it holds ${detection.platform === 'image' ? 'an image' : `${DATASET_READER_NAMES[detection.platform]} data`}. Choose that reader, or Detect automatically.`,
      )
    }

    return detection
  }

  if (reader === 'h5ad' || reader === 'spatialdata' || reader === 'image') {
    return detectFileWithReader(url, reader, options, checked)
  }

  if (reader === 'cosmx') {
    const file = cosmxFileFromName(urlFileName(url))

    if (file !== null) {
      return detectCosmxRunFromFile(url, file, options, checked)
    }

    await registerFolderListing(url, options)
    const listed = listedCosmxRun(url)
    return listed === null ? unknown : detectCosmxRun(url, listed, options, checked)
  }

  await registerFolderListing(url, options)

  if (reader === 'xenium' || reader === 'atera') {
    const probe = await probeDatasetPath(
      url,
      reader === 'xenium' ? 'experiment.xenium' : ATERA_EXPERIMENT_FILE,
      options,
    )
    checked.push(probe)
    return probe.ok ? { platform: reader, baseUrl: url, checked } : unknown
  }

  if (reader === 'visium') {
    const files = await probeVisiumOutputs(url, options, checked)
    return files === null ? unknown : { platform: 'visium', baseUrl: url, files, checked }
  }

  if (reader === 'merscope') {
    const { files, probes } = await probeMerscopeOutputs(url, options)
    checked.push(...probes)
    return files === null
      ? unknown
      : { platform: 'merscope', baseUrl: url, files, checked }
  }

  const { bins, segmentedOutputs, probes } = await probeVisiumHdOutputs(url, options)
  checked.push(...probes)

  return bins.length === 0
    ? unknown
    : visiumHdDetection(url, bins, segmentedOutputs, undefined, checked)
}

// A BigDataViewer HDF5 file, told by its groups (or the XML beside it); the
// dataset opened to tell is kept for the image. Undefined for any other
// file, or one that does not answer.
async function detectBdvHdf5(
  url: string,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection | undefined> {
  const probe = await probeDirectDatasetUrl(url, imagePathLabel(url), options, {
    named: true,
  })

  if (!probe.ok) {
    return undefined
  }

  const { isBdvHdf5File } = await import('../bdv/bdvLoader')
  const bdv = await isBdvHdf5File(
    url,
    options.signal,
    options.fetcher === undefined ? {} : { fetcher: options.fetcher },
  )

  if (!bdv) {
    return undefined
  }

  checked.push(probe)
  return { platform: 'image', baseUrl: url, imageUrl: url, imageKind: 'bdv', checked }
}

// The readers of one file or store. A Zarr group (`zarr.json` or `.zgroup`)
// opens as AnnData Zarr or a SpatialData store, and one with OME-Zarr
// metadata (`zarr.json` or `.zattrs`) as an image, whatever its root
// attributes say; anything else that answers opens as an .h5ad file or a
// TIFF image.
async function detectFileWithReader(
  url: string,
  reader: 'h5ad' | 'spatialdata' | 'image',
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const unknown: SpatialDatasetDetection = { platform: 'unknown', baseUrl: url, checked }
  const storeUrl = normalizeBaseUrl(omeZarrImageRootUrl(url))
  const zarrMetadata = async (
    paths: readonly string[],
  ): Promise<DatasetProbeResult | undefined> => {
    const probes = await Promise.all(
      paths.map((path) => probeDatasetPath(storeUrl, path, options)),
    )
    checked.push(...probes)
    return probes.find((probe) => probe.ok)
  }
  const zarrGroup = () => zarrMetadata(['zarr.json', '.zgroup'])
  const file = async (): Promise<boolean> => {
    const probe = await probeDirectDatasetUrl(url, imagePathLabel(url), options, {
      named: true,
    })
    checked.push(probe)
    return probe.ok
  }

  if (reader === 'spatialdata') {
    return (await zarrGroup()) === undefined
      ? unknown
      : { platform: 'spatialdata', baseUrl: url, spatialDataUrl: storeUrl, checked }
  }

  if (reader === 'h5ad') {
    if (!isH5adUrl(url) && (await zarrGroup()) !== undefined) {
      return { platform: 'h5ad', baseUrl: url, h5adUrl: url, source: 'zarr', checked }
    }

    return (await file())
      ? { platform: 'h5ad', baseUrl: url, h5adUrl: url, checked }
      : unknown
  }

  if (!isImageFileUrl(url) && !isBdvHdf5CandidateUrl(url)) {
    const group = await zarrMetadata(['zarr.json', '.zattrs'])

    if (group !== undefined) {
      // An OME-Zarr image is opened by a URL that names Zarr (openImagePyramid),
      // so a store whose name does not is opened by its metadata document.
      return {
        platform: 'image',
        baseUrl: url,
        imageUrl: isOmeZarrImageUrl(url) ? url : joinUrl(storeUrl, group.path),
        imageKind: 'ome-zarr',
        checked,
      }
    }
  }

  return (await file())
    ? {
        platform: 'image',
        baseUrl: url,
        imageUrl: url,
        imageKind: imageFileKind(url),
        checked,
      }
    : unknown
}

// Routes an Icechunk repository by what its root group holds. Throws when the
// repository cannot be read or holds none of them, since an Icechunk URL names
// nothing else to fall back to. The dataset reuses the opened repository.
async function detectIcechunkRepository(
  url: string,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const { openIcechunkRepository } = await import('../zarr/icechunkStore')
  const repository = await openIcechunkRepository(url, {
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    virtualChunkUrl: icechunkCompanionFileUrl(url),
  })
  const content = icechunkRepositoryContent(repository)

  if (content === null) {
    throw new Error(
      `The Icechunk repository at ${url} holds no AnnData, SpatialData, or OME-Zarr image at its root.`,
    )
  }

  checked.push({ path: `Icechunk repository (${content})`, url, ok: true })

  if (content === 'AnnData') {
    return { platform: 'h5ad', baseUrl: url, h5adUrl: url, source: 'icechunk', checked }
  }

  if (content === 'SpatialData') {
    return { platform: 'spatialdata', baseUrl: url, spatialDataUrl: url, checked }
  }

  return {
    platform: 'image',
    baseUrl: url,
    imageUrl: url,
    imageKind: 'ome-zarr',
    checked,
  }
}

// Routes a zipped Zarr store: SpatialData, AnnData or an OME-Zarr image. A zip
// with no Zarr store may be a zipped Atera run folder; anything else throws,
// since a file URL has no folder to probe further.
async function detectZarrZip(
  url: string,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const zipProbe = await probeDirectDatasetUrl(url, 'store.zip', options, { named: true })
  checked.push(zipProbe)

  if (!zipProbe.ok) {
    return { platform: 'unknown', baseUrl: url, checked }
  }

  // A zip that an earlier detection registered as a run folder is not opened
  // as a Zarr store again.
  if (zipFolderFor(url) !== undefined) {
    return detectZippedRun(url, '', options, checked)
  }

  const { openZippedZarrStore, ZarrZipRootError } = await import('../zarr/zarrZipStore')
  let zip: Awaited<ReturnType<typeof openZippedZarrStore>>

  try {
    zip = await openZippedZarrStore(
      url,
      options.fetcher === undefined ? {} : { fetcher: options.fetcher },
    )
  } catch (error) {
    if (error instanceof ZarrZipRootError && error.stores === 'none') {
      return detectZippedRun(url, error.message, options, checked)
    }

    throw error
  }
  const rootPath = zip.entry('zarr.json') === undefined ? '.zattrs' : 'zarr.json'
  const rootBytes = await zip.store.get(`/${rootPath}`)
  const rootMetadata =
    rootBytes === undefined ? null : jsonOrNull(new TextDecoder().decode(rootBytes))
  const rootAttributes =
    objectOrNull(objectOrNull(rootMetadata)?.attributes) ??
    objectOrNull(rootMetadata) ??
    {}
  // Some writers leave the root attributes out. A zip lists its files, so a
  // root holding SpatialData element groups is recognised without them.
  const elementGroups = rootSpatialDataElementGroups(
    (path) => zip.entry(path) !== undefined,
    rootAttributes,
  )
  const rootLabel = `${zip.root}${rootPath}`

  if (isSpatialDataRootMetadata(rootMetadata)) {
    checked.push({ path: `${rootLabel} in the zip (SpatialData)`, url, ok: true })
    return { platform: 'spatialdata', baseUrl: url, spatialDataUrl: url, checked }
  }

  if (elementGroups.length > 0) {
    checked.push({
      path: `${zip.root || '/'} in the zip (SpatialData ${elementGroups.join(', ')})`,
      url,
      ok: true,
    })
    return { platform: 'spatialdata', baseUrl: url, spatialDataUrl: url, checked }
  }

  if (isOmeZarrImageRootAttributes(rootAttributes)) {
    checked.push({ path: `${rootLabel} in the zip (OME-Zarr image)`, url, ok: true })
    return {
      platform: 'image',
      baseUrl: url,
      imageUrl: url,
      imageKind: 'ome-zarr',
      checked,
    }
  }

  const annData = await zippedAnnDataRoot(zip, rootAttributes, rootLabel)

  if (annData !== null) {
    checked.push({ path: `${annData} in the zip (AnnData)`, url, ok: true })
    return { platform: 'h5ad', baseUrl: url, h5adUrl: url, source: 'zarr', checked }
  }

  throw new UnsupportedZipError(
    `The zip at ${url} holds a Zarr store (${rootLabel}) that is neither SpatialData, AnnData nor an OME-Zarr image. Only those are read from a zip; unzip other stores and host them as folders.`,
  )
}

// The metadata that makes a zipped store AnnData: its root attributes, or,
// for a store written before anndata 0.8, which has none, an obs dataframe.
async function zippedAnnDataRoot(
  zip: Awaited<
    ReturnType<(typeof import('../zarr/zarrZipStore'))['openZippedZarrStore']>
  >,
  rootAttributes: Readonly<Record<string, unknown>>,
  rootLabel: string,
): Promise<string | null> {
  if (rootAttributes['encoding-type'] === 'anndata') {
    return rootLabel
  }

  if (Object.keys(rootAttributes).length > 0 || zip.entry('obs/.zattrs') === undefined) {
    return null
  }

  const bytes = await zip.store.get('/obs/.zattrs')
  const attrs =
    bytes === undefined ? null : objectOrNull(jsonOrNull(new TextDecoder().decode(bytes)))

  return attrs?.['encoding-type'] === 'dataframe' ? `${zip.root}obs/.zattrs` : null
}

// An Atera or Xenium run folder zipped whole, such as `<run>_outs.zip`, with
// experiment.spatial or experiment.xenium at the top of the zip or in a
// folder inside it. The zip is registered as a folder, so the run's files are
// read in place under `<zip url>/`, workers' reads too (zipFolder.ts). A
// Xenium run's manifest in the zip is read as a folder's is.
async function detectZippedRun(
  url: string,
  noStoreMessage: string,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const run = await registerZippedRunFolder(url, options)

  if (run === undefined) {
    throw new UnsupportedZipError(
      `${noStoreMessage} Nor does it hold an Atera run (${ATERA_EXPERIMENT_FILE}) or a Xenium run (experiment.xenium). A zip can hold a SpatialData or AnnData Zarr store, an OME-Zarr image, or an Atera or Xenium run folder.`,
    )
  }

  if (run.platform === 'atera') {
    checked.push({
      path: `${run.root}${ATERA_EXPERIMENT_FILE} in the zip (Atera run)`,
      url,
      ok: true,
    })
    return { platform: 'atera', baseUrl: url, checked }
  }

  checked.push({
    path: `${run.root}experiment.xenium in the zip (Xenium run)`,
    url,
    ok: true,
  })

  const manifest = await readDatasetManifest(
    manifestUrlIn(url),
    'optional',
    { ...options, fetcher: withZipFolders(options.fetcher ?? datasetFetch) },
    checked,
  )

  return manifest === undefined
    ? { platform: 'xenium', baseUrl: url, checked }
    : detectFromManifest(url, manifest, options, checked)
}

// Files of a zipped run read in parts, which a zip can hold only stored:
// compressed, they are refused here rather than failing later.
const ZIPPED_RUN_PARTLY_READ_FILES = {
  atera: [ATERA_FILE_DEFAULTS.cellFeatureMatrix],
  xenium: [
    XENIUM_MANIFEST_FILE_DEFAULTS.cells,
    XENIUM_MANIFEST_FILE_DEFAULTS.cellFeatureMatrixH5,
  ],
} as const

// Reads the zip's directory and, when it holds an Atera or Xenium run,
// registers it as the run's folder. A zip registered before is kept until the
// page reloads, as opened zip stores are.
async function registerZippedRunFolder(
  url: string,
  options: DetectSpatialDatasetOptions,
): Promise<{ readonly platform: 'atera' | 'xenium'; readonly root: string } | undefined> {
  const registered = zipFolderFor(url)

  if (registered !== undefined) {
    // The same zip under a new query, such as a refreshed presigned URL, is
    // read with the new one from now on.
    if (registered.url !== url) {
      registerZipFolder({ ...registered, url }, options.fetcher)
    }

    return {
      platform: registered.directory.entries.has(
        `${registered.root}${ATERA_EXPERIMENT_FILE}`,
      )
        ? 'atera'
        : 'xenium',
      root: registered.root,
    }
  }

  const directory = await readZipDirectory(url, {
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  const atera = zipFolderRoot(directory.entries.keys(), ATERA_EXPERIMENT_FILE)
  const xenium =
    atera === undefined
      ? zipFolderRoot(directory.entries.keys(), 'experiment.xenium')
      : undefined
  const run =
    atera !== undefined
      ? ({ platform: 'atera', root: atera } as const)
      : xenium !== undefined
        ? ({ platform: 'xenium', root: xenium } as const)
        : undefined

  if (run === undefined) {
    return undefined
  }

  for (const file of ZIPPED_RUN_PARTLY_READ_FILES[run.platform]) {
    const entry = directory.entries.get(`${run.root}${file}`)

    if (entry !== undefined && entry.method !== ZIP_METHOD_STORED) {
      throw new Error(
        `The zip at ${url} holds ${run.platform === 'atera' ? 'an Atera' : 'a Xenium'} run, but ${file} is compressed in it, so it cannot be read in parts. Zip the run folder without compression (zip -0 -r) or host it unzipped.`,
      )
    }
  }

  registerZipFolder({ url, root: run.root, directory }, options.fetcher)
  return run
}

const SPATIALDATA_ELEMENT_GROUPS = [
  'images',
  'labels',
  'points',
  'shapes',
  'tables',
] as const

// The SpatialData element groups at a Zarr root whose attributes do not make
// it an OME-Zarr image or AnnData; `hasKey` tells whether the store holds a
// key, such as `images/.zgroup`.
function rootSpatialDataElementGroups(
  hasKey: (path: string) => boolean,
  rootAttributes: Readonly<Record<string, unknown>>,
): readonly string[] {
  if (
    'multiscales' in rootAttributes ||
    'ome' in rootAttributes ||
    'encoding-type' in rootAttributes
  ) {
    return []
  }

  return SPATIALDATA_ELEMENT_GROUPS.filter(
    (kind) => hasKey(`${kind}/.zgroup`) || hasKey(`${kind}/zarr.json`),
  )
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function icechunkRepositoryContent(repository: {
  readonly nodes: readonly { readonly path: string; readonly kind: string }[]
  readonly rootAttributes: Readonly<Record<string, unknown>>
}): 'AnnData' | 'SpatialData' | 'OME-Zarr image' | null {
  const attrs = repository.rootAttributes
  const isRootGroup = (name: string) =>
    repository.nodes.some((node) => node.path === name && node.kind === 'group')

  if (isSpatialDataRootMetadata({ attributes: attrs })) {
    return 'SpatialData'
  }

  // Older AnnData files have no root `encoding-type`.
  if (
    attrs['encoding-type'] === 'anndata' ||
    (isRootGroup('obs') && isRootGroup('var'))
  ) {
    return 'AnnData'
  }

  return isOmeZarrImageRootAttributes(attrs) ? 'OME-Zarr image' : null
}

// An OME-Zarr image root: multiscales in v0.4 (`multiscales`) or v0.5
// (`ome.multiscales`) attributes, or a bioformats2raw series container.
function isOmeZarrImageRootAttributes(attrs: Readonly<Record<string, unknown>>): boolean {
  const ome = objectOrNull(attrs.ome)

  return (
    Array.isArray(attrs.multiscales) ||
    (ome !== null && ('multiscales' in ome || 'bioformats2raw.layout' in ome)) ||
    'bioformats2raw.layout' in attrs
  )
}

// Reads a dataset manifest. 'required' (a manifest URL was entered) throws on
// any failure; 'optional' (probing a folder) treats a missing, unreadable, or
// non-manifest document as no manifest, but still reports an invalid one.
async function readDatasetManifest(
  url: string,
  mode: 'required',
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<DatasetManifest>
async function readDatasetManifest(
  url: string,
  mode: 'optional',
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<DatasetManifest | undefined>
async function readDatasetManifest(
  url: string,
  mode: 'required' | 'optional',
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<DatasetManifest | undefined> {
  const path = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? url
  const notListedIn = folderListingMissing(url)

  if (notListedIn !== undefined) {
    checked.push({ path, url, ok: false, error: NOT_LISTED })

    if (mode === 'required') {
      throw new DatasetManifestError(
        url,
        `is not in the folder listing of ${notListedIn.folderUrl}.`,
      )
    }

    return undefined
  }

  let response: Response

  try {
    response = await fetchWithTimeout(
      options.fetcher ?? datasetFetch,
      url,
      { cache: 'no-cache' },
      options.signal,
      DATASET_PROBE_TIMEOUT_MS,
    )
  } catch (cause) {
    const error = probeError(url, cause)

    if (options.signal?.aborted === true || isCredentialRefusal(cause)) {
      throw cause
    }

    checked.push({ path, url, ok: false, error })

    if (mode === 'required') {
      throw new DatasetManifestError(url, `could not be fetched (${error}).`, { cause })
    }

    return undefined
  }

  noteReadableResponse(url, response.status)

  if (!response.ok) {
    checked.push({ path, url, ok: false, status: response.status })

    if (mode === 'required') {
      throw new DatasetManifestError(url, `could not be read (HTTP ${response.status}).`)
    }

    return undefined
  }

  let text: string

  try {
    text = await response.text()
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause)

    if (options.signal?.aborted === true) {
      throw cause
    }

    checked.push({ path, url, ok: false, status: response.status, error })

    if (mode === 'required') {
      throw new DatasetManifestError(url, `could not be read (${error}).`, { cause })
    }

    return undefined
  }

  checked.push({ path, url, ok: true, status: response.status })
  let json: unknown

  try {
    json = JSON.parse(text)
  } catch (cause) {
    // A page a host answers for any path is not a manifest, but a document
    // that opens as a JSON object is one with a syntax error (EXP-208).
    if (mode === 'required' || text.trimStart().startsWith('{')) {
      throw new DatasetManifestError(url, 'is not valid JSON.', { cause })
    }

    return undefined
  }

  if (mode === 'optional' && !looksLikeDatasetManifest(json)) {
    return undefined
  }

  return parseDatasetManifest(json, url)
}

// A manifest read that neither found the file nor showed it absent: no
// response, a timeout, a body that broke off, or a status such as 5xx or 429.
function manifestUnanswered(probe: DatasetProbeResult | undefined): boolean {
  return (
    probe !== undefined &&
    !probe.ok &&
    probe.error !== NOT_LISTED &&
    probe.status !== 403 &&
    probe.status !== 404 &&
    probe.status !== 410
  )
}

async function detectFromManifest(
  baseUrl: string,
  manifest: DatasetManifest,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  if (manifest.platform === 'xenium') {
    return { platform: 'xenium', baseUrl, manifest, checked }
  }

  if (manifest.platform === 'atera') {
    return { platform: 'atera', baseUrl, manifest, checked }
  }

  if (manifest.platform === 'h5ad') {
    const table = await detectManifestAnnData(manifest, options, checked)
    return { platform: 'h5ad', baseUrl, ...table, manifest, checked }
  }

  if (manifest.platform === 'spatialdata') {
    return {
      platform: 'spatialdata',
      baseUrl,
      spatialDataUrl: normalizeBaseUrl(omeZarrImageRootUrl(manifest.files.store.url)),
      manifest,
      checked,
    }
  }

  if (manifest.platform === 'image') {
    const imageUrl = manifest.files.image.url

    return {
      platform: 'image',
      baseUrl,
      imageUrl,
      imageKind:
        isOmeZarrImageUrl(imageUrl) || isIcechunkUrl(imageUrl) || isZarrZipUrl(imageUrl)
          ? 'ome-zarr'
          : imageFileKind(imageUrl),
      manifest,
      checked,
    }
  }

  if (manifest.platform === 'visium') {
    return detectVisiumFromManifest(baseUrl, manifest, options, checked)
  }

  if (manifest.platform === 'merscope') {
    return detectMerscopeFromManifest(baseUrl, manifest, options, checked)
  }

  if (manifest.platform === 'cosmx') {
    return detectCosmxFromManifest(baseUrl, manifest, options, checked)
  }

  return detectVisiumHdFromManifest(baseUrl, manifest, options, checked)
}

// `files.h5ad` names an .h5ad file, which must answer HEAD, or an AnnData Zarr
// store or Icechunk repository, whose root must hold AnnData.
async function detectManifestAnnData(
  manifest: H5adDatasetManifest,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<{ readonly h5adUrl: string; readonly source?: 'icechunk' | 'zarr' }> {
  const { path, url } = manifest.files.h5ad
  const invalid = (problem: string, cause?: unknown) =>
    new DatasetManifestError(
      manifest.url,
      `"files.h5ad" (${url}) ${problem}.`,
      cause === undefined ? undefined : { cause },
    )

  if (isIcechunkUrl(url) || isZarrZipUrl(url)) {
    const icechunk = isIcechunkUrl(url)
    let detection: SpatialDatasetDetection

    try {
      detection = icechunk
        ? await detectIcechunkRepository(url, options, checked)
        : await detectZarrZip(url, options, checked)
    } catch (error) {
      if (options.signal?.aborted === true) throw error
      throw invalid(
        `is not a readable ${icechunk ? 'Icechunk repository' : 'zipped AnnData Zarr store'} (${error instanceof Error ? error.message : String(error)})`,
        error,
      )
    }

    if (detection.platform === 'unknown') {
      const probe = checked.at(-1)
      throw invalid(
        `is not readable${probe === undefined ? '' : ` (${probeFailure(probe)})`}`,
      )
    }

    if (detection.platform !== 'h5ad') {
      throw invalid(
        `holds ${
          detection.platform === 'spatialdata'
            ? 'SpatialData'
            : detection.platform === 'atera'
              ? 'an Atera run'
              : 'an image'
        }, not AnnData`,
      )
    }

    return { h5adUrl: url, source: icechunk ? 'icechunk' : 'zarr' }
  }

  if (!isH5adUrl(url)) {
    const probes = await probeZarrMetadata(url, options)
    checked.push(...probes)
    const root = await probeZarrRootContent(url, probes, options)

    if (root?.content === 'AnnData') {
      checked.push(root.probe)
      return { h5adUrl: url, source: 'zarr' }
    }

    if (root?.content === 'SpatialData') {
      throw invalid('is a SpatialData store; use platform "spatialdata"')
    }

    if (probes.some((probe) => probe.ok)) {
      throw invalid('is a Zarr store without AnnData at its root')
    }
    // No Zarr metadata: an .h5ad file under another name.
  }

  const probe = await probeDirectDatasetUrl(url, path, options, { named: true })
  checked.push(probe)

  if (!probe.ok) {
    // Nor a store written before anndata 0.8, which has no root metadata.
    const legacy = isH5adUrl(url) ? null : await probeLegacyAnnDataRoot(url, options)

    if (legacy !== null) {
      checked.push(legacy.probe)
      return { h5adUrl: url, source: 'zarr' }
    }

    throw invalid(`is not readable (${probeFailure(probe)})`)
  }

  return { h5adUrl: url }
}

// Standard Visium output: positions (Space Ranger 2.0+ or 1.x name), scale
// factors, and the filtered matrix are required; tissue images are optional.
// Without the .h5, the MEX folder is probed, only once the other required
// files are found.
async function probeVisiumOutputs(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<VisiumDetectedFiles | null> {
  const paths = [
    VISIUM_FILE_DEFAULTS.tissuePositions,
    VISIUM_LEGACY_TISSUE_POSITIONS,
    VISIUM_FILE_DEFAULTS.scalefactors,
    VISIUM_FILE_DEFAULTS.filteredMatrix,
    VISIUM_FILE_DEFAULTS.hiresImage,
    VISIUM_FILE_DEFAULTS.lowresImage,
  ]
  const probes = await Promise.all(
    paths.map((path) => probeDatasetPath(rootUrl, path, options)),
  )
  checked.push(...probes)
  const found = (path: string) => probes.some((probe) => probe.path === path && probe.ok)
  const tissuePositions = [
    VISIUM_FILE_DEFAULTS.tissuePositions,
    VISIUM_LEGACY_TISSUE_POSITIONS,
  ].find(found)

  if (tissuePositions === undefined || !found(VISIUM_FILE_DEFAULTS.scalefactors)) {
    return null
  }

  const matrix = found(VISIUM_FILE_DEFAULTS.filteredMatrix)
    ? { filteredMatrix: VISIUM_FILE_DEFAULTS.filteredMatrix }
    : await probeVisiumMexFolder(rootUrl, options, checked)

  if (matrix === null) {
    return null
  }

  return {
    tissuePositions,
    scalefactors: VISIUM_FILE_DEFAULTS.scalefactors,
    ...matrix,
    ...(found(VISIUM_FILE_DEFAULTS.hiresImage)
      ? { hiresImage: VISIUM_FILE_DEFAULTS.hiresImage }
      : {}),
    ...(found(VISIUM_FILE_DEFAULTS.lowresImage)
      ? { lowresImage: VISIUM_FILE_DEFAULTS.lowresImage }
      : {}),
  }
}

async function probeVisiumMexFolder(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<Pick<VisiumDetectedFiles, 'filteredMatrix' | 'filteredMatrixMex'> | null> {
  const paths = Object.values(VISIUM_MEX_FILE_DEFAULTS)
  const probes = await Promise.all(
    paths.map((path) => probeDatasetPath(rootUrl, path, options)),
  )
  checked.push(...probes)

  return probes.every((probe) => probe.ok)
    ? {
        filteredMatrix: VISIUM_MEX_FILE_DEFAULTS.filteredMatrix,
        filteredMatrixMex: {
          barcodes: VISIUM_MEX_FILE_DEFAULTS.filteredMatrixBarcodes,
          features: VISIUM_MEX_FILE_DEFAULTS.filteredMatrixFeatures,
        },
      }
    : null
}

// Files the manifest names must exist; the others fall back to the Space
// Ranger names, and a missing tissue image is left out.
async function detectVisiumFromManifest(
  baseUrl: string,
  manifest: VisiumDatasetManifest,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const { files, rootUrl } = manifest
  // `named`: the manifest names the file.
  const probe = async (path: string, named = false) => {
    const result = await probeDirectDatasetUrl(
      resolveManifestPath(rootUrl, path, manifest.s3),
      path,
      options,
      { named },
    )
    checked.push(result)
    return result
  }
  const requireFile = async (
    role: 'tissuePositions' | 'scalefactors' | 'filteredMatrix',
    fallbacks: readonly string[],
  ): Promise<string> => {
    const named = files[role]?.path

    for (const path of named === undefined ? fallbacks : [named]) {
      const result = await probe(path, named !== undefined)

      if (result.ok) {
        return path
      }

      if (named !== undefined) {
        throw new DatasetManifestError(
          manifest.url,
          `"files.${role}" (${result.url}) is not readable (${probeFailure(result)}).`,
        )
      }
    }

    throw new DatasetManifestError(
      manifest.url,
      `no ${fallbacks.join(' or ')} under ${rootUrl}. Name the file in "files.${role}".`,
    )
  }
  const optionalImage = async (
    role: 'hiresImage' | 'lowresImage',
  ): Promise<string | undefined> => {
    if (manifest.absent?.includes(role) === true) {
      return undefined
    }

    const named = files[role]?.path
    const result = await probe(named ?? VISIUM_FILE_DEFAULTS[role], named !== undefined)

    if (!result.ok && named !== undefined) {
      throw new DatasetManifestError(
        manifest.url,
        `"files.${role}" (${result.url}) is not readable (${probeFailure(result)}).`,
      )
    }

    return result.ok ? (named ?? VISIUM_FILE_DEFAULTS[role]) : undefined
  }
  // A named list file must exist; otherwise the list named like the matrix
  // (features.tsv, then Cell Ranger 2's genes.tsv) is used.
  const mexList = async (
    role: (typeof VISIUM_MEX_LIST_FILES)[number],
    matrixPath: string,
  ): Promise<string> => {
    const named = files[role]?.path
    const candidates =
      named !== undefined
        ? [named]
        : (role === 'filteredMatrixBarcodes'
            ? [mexSiblingPath(matrixPath, 'barcodes')]
            : [
                mexSiblingPath(matrixPath, 'features'),
                mexSiblingPath(matrixPath, 'genes'),
              ]
          ).filter((path): path is string => path !== null)

    if (candidates.length === 0) {
      throw new DatasetManifestError(
        manifest.url,
        `"files.filteredMatrix" (${matrixPath}) is not named like matrix.mtx. Name its list in "files.${role}".`,
      )
    }

    for (const path of candidates) {
      const result = await probe(path, named !== undefined)

      if (result.ok) {
        return path
      }

      if (named !== undefined) {
        throw new DatasetManifestError(
          manifest.url,
          `"files.${role}" (${result.url}) is not readable (${probeFailure(result)}).`,
        )
      }
    }

    throw new DatasetManifestError(
      manifest.url,
      `no ${candidates.join(' or ')} under ${rootUrl}. Name the file in "files.${role}".`,
    )
  }
  const mexFiles = async (
    matrixPath: string,
  ): Promise<Pick<VisiumDetectedFiles, 'filteredMatrix' | 'filteredMatrixMex'>> => {
    const [barcodes, features] = await Promise.all([
      mexList('filteredMatrixBarcodes', matrixPath),
      mexList('filteredMatrixFeatures', matrixPath),
    ])
    return { filteredMatrix: matrixPath, filteredMatrixMex: { barcodes, features } }
  }
  // A matrix is MEX when it is a .mtx file or the manifest names its lists.
  // Without a name, the .h5 is tried, then the MEX folder.
  const filteredMatrixFiles = async (): Promise<
    Pick<VisiumDetectedFiles, 'filteredMatrix' | 'filteredMatrixMex'>
  > => {
    const listsNamed = VISIUM_MEX_LIST_FILES.some((role) => files[role] !== undefined)
    const filteredMatrix = await requireFile('filteredMatrix', [
      ...(listsNamed ? [] : [VISIUM_FILE_DEFAULTS.filteredMatrix]),
      VISIUM_MEX_FILE_DEFAULTS.filteredMatrix,
    ])

    return listsNamed || isMexMatrixPath(filteredMatrix)
      ? mexFiles(filteredMatrix)
      : { filteredMatrix }
  }
  // Named only by a manifest, and then it must be readable.
  const fullresImage = async (): Promise<string | undefined> => {
    const named = files[VISIUM_FULLRES_IMAGE_FILE]?.path

    if (named === undefined) {
      return undefined
    }

    const result = await probe(named, true)

    if (!result.ok) {
      throw new DatasetManifestError(
        manifest.url,
        `"files.${VISIUM_FULLRES_IMAGE_FILE}" (${result.url}) is not readable (${probeFailure(result)}).`,
      )
    }

    return named
  }
  const [
    tissuePositions,
    scalefactors,
    matrixFiles,
    hiresImage,
    lowresImage,
    fullresImagePath,
  ] = await Promise.all([
    requireFile('tissuePositions', [
      VISIUM_FILE_DEFAULTS.tissuePositions,
      VISIUM_LEGACY_TISSUE_POSITIONS,
    ]),
    requireFile('scalefactors', [VISIUM_FILE_DEFAULTS.scalefactors]),
    filteredMatrixFiles(),
    optionalImage('hiresImage'),
    optionalImage('lowresImage'),
    fullresImage(),
  ])
  const analysis: Partial<Record<VisiumAnalysisFileKey, string>> = {}

  for (const key of VISIUM_OPTIONAL_FILES) {
    const path = files[key]?.path

    if (path !== undefined) {
      analysis[key] = path
    }
  }

  return {
    platform: 'visium',
    baseUrl,
    files: {
      tissuePositions,
      scalefactors,
      ...matrixFiles,
      ...(hiresImage === undefined ? {} : { hiresImage }),
      ...(lowresImage === undefined ? {} : { lowresImage }),
      ...(fullresImagePath === undefined ? {} : { fullresImage: fullresImagePath }),
      ...(Object.keys(analysis).length === 0 ? {} : { analysis }),
    },
    manifest,
    checked,
  }
}

// MERSCOPE output: cell_by_gene.csv and cell_metadata.csv are required; the
// boundary and transcript files are optional.
async function probeMerscopeOutputs(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<{
  readonly files: MerscopeDetectedFiles | null
  readonly probes: readonly DatasetProbeResult[]
}> {
  const optionalProbe = (path: string) =>
    probeDirectDatasetUrl(joinUrl(rootUrl, path), path, options, { byteLength: true })
  const [cellByGene, cellMetadata, cellBoundaries, detectedTranscripts] =
    await Promise.all([
      probeDatasetPath(rootUrl, MERSCOPE_FILE_DEFAULTS.cellByGene, options),
      probeDatasetPath(rootUrl, MERSCOPE_FILE_DEFAULTS.cellMetadata, options),
      optionalProbe(MERSCOPE_FILE_DEFAULTS.cellBoundaries),
      optionalProbe(MERSCOPE_FILE_DEFAULTS.detectedTranscripts),
    ])

  return {
    files:
      cellByGene.ok && cellMetadata.ok
        ? {
            cellByGene: cellByGene.path,
            cellMetadata: cellMetadata.path,
            ...merscopeBoundaryFile(cellBoundaries),
            ...merscopeTranscriptsFile(detectedTranscripts),
            ...listedVzgFile(rootUrl),
          }
        : null,
    probes: [cellByGene, cellMetadata, cellBoundaries, detectedTranscripts],
  }
}

// Files the manifest names must exist; the others fall back to the
// instrument's names, and missing boundaries and transcripts are left out.
async function detectMerscopeFromManifest(
  baseUrl: string,
  manifest: MerscopeDatasetManifest,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const { files, rootUrl } = manifest
  const probe = async (role: keyof typeof MERSCOPE_FILE_DEFAULTS) => {
    const named = files[role]?.path
    const path = named ?? MERSCOPE_FILE_DEFAULTS[role]
    const result = await probeDirectDatasetUrl(
      resolveManifestPath(rootUrl, path, manifest.s3),
      path,
      options,
      {
        byteLength: role === 'cellBoundaries' || role === 'detectedTranscripts',
        named: named !== undefined,
      },
    )
    checked.push(result)

    if (!result.ok && named !== undefined) {
      throw new DatasetManifestError(
        manifest.url,
        `"files.${role}" (${result.url}) is not readable (${probeFailure(result)}).`,
      )
    }

    return result
  }
  const absent = manifest.absent ?? []
  const [cellByGene, cellMetadata, cellBoundaries, detectedTranscripts] =
    await Promise.all([
      probe('cellByGene'),
      probe('cellMetadata'),
      absent.includes('cellBoundaries') ? undefined : probe('cellBoundaries'),
      absent.includes('detectedTranscripts') ? undefined : probe('detectedTranscripts'),
    ])
  const namedVzg = files.vzg

  if (namedVzg !== undefined) {
    const result = await probeDirectDatasetUrl(namedVzg.url, namedVzg.path, options, {
      named: true,
    })
    checked.push(result)

    if (!result.ok) {
      throw new DatasetManifestError(
        manifest.url,
        `"files.vzg" (${result.url}) is not readable (${probeFailure(result)}).`,
      )
    }
  }

  for (const [role, result] of [
    ['cellByGene', cellByGene],
    ['cellMetadata', cellMetadata],
  ] as const) {
    if (!result.ok) {
      throw new DatasetManifestError(
        manifest.url,
        `no ${MERSCOPE_FILE_DEFAULTS[role]} under ${rootUrl}. Name the file in "files.${role}".`,
      )
    }
  }

  return {
    platform: 'merscope',
    baseUrl,
    files: {
      cellByGene: cellByGene.path,
      cellMetadata: cellMetadata.path,
      ...(cellBoundaries === undefined ? {} : merscopeBoundaryFile(cellBoundaries)),
      ...(detectedTranscripts === undefined
        ? {}
        : merscopeTranscriptsFile(detectedTranscripts)),
      ...(namedVzg !== undefined
        ? { vzg: namedVzg.path }
        : absent.includes('vzg')
          ? {}
          : listedVzgFile(rootUrl)),
    },
    manifest,
    checked,
  }
}

// The run's .vzg, when the folder's index page lists exactly one. Its name
// carries the run and region, so it cannot be probed for.
function listedVzgFile(rootUrl: string): Pick<MerscopeDetectedFiles, 'vzg'> {
  const names = Array.from(folderListingFor(rootUrl)?.names ?? []).filter((name) =>
    /\.vzg$/i.test(name),
  )

  return names.length === 1 && names[0] !== undefined ? { vzg: names[0] } : {}
}

function merscopeBoundaryFile(
  probe: DatasetProbeResult,
): Pick<MerscopeDetectedFiles, 'cellBoundaries' | 'cellBoundariesByteLength'> {
  return probe.ok
    ? {
        cellBoundaries: probe.path,
        ...(probe.byteLength === undefined
          ? {}
          : { cellBoundariesByteLength: probe.byteLength }),
      }
    : {}
}

function merscopeTranscriptsFile(
  probe: DatasetProbeResult,
): Pick<MerscopeDetectedFiles, 'detectedTranscripts' | 'detectedTranscriptsByteLength'> {
  return probe.ok
    ? {
        detectedTranscripts: probe.path,
        ...(probe.byteLength === undefined
          ? {}
          : { detectedTranscriptsByteLength: probe.byteLength }),
      }
    : {}
}

// A CosMx run opened by one of its flat files: the others are found beside it
// under the same prefix, through the folder's index page when it has one.
async function detectCosmxRunFromFile(
  fileUrl: string,
  file: { readonly prefix: string; readonly gzip: boolean },
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  await registerFolderListing(new URL('./', fileUrl).toString(), options)

  return detectCosmxRun(
    fileUrl,
    {
      ...file,
      // Siblings keep the file's query, which a host may grant access by.
      fileUrl: (name) => siblingFileUrl(fileUrl, name),
    },
    options,
    checked,
  )
}

interface CosmxRunLocation {
  readonly prefix: string
  readonly gzip: boolean
  // A flat file's path or URL by name.
  readonly fileUrl: (name: string) => string
}

// The one run a folder's index page lists; null without a listing or a
// listed count matrix. Several runs are refused with their names.
function listedCosmxRun(folderUrl: string): CosmxRunLocation | null {
  const runs = new Map<string, boolean>()

  for (const name of folderListingFor(folderUrl)?.names ?? []) {
    const file = cosmxFileFromName(name)

    if (file?.role === 'exprMat' && !runs.has(file.prefix)) {
      runs.set(file.prefix, file.gzip)
    }
  }

  if (runs.size > 1) {
    const prefixes = Array.from(runs.keys()).sort()
    const first = prefixes[0] ?? ''
    throw new CosmxRunChoiceError(
      folderUrl,
      prefixes,
      joinUrl(folderUrl, cosmxFileName(first, 'exprMat', runs.get(first) ?? false)),
    )
  }

  const [entry] = runs

  return entry === undefined
    ? null
    : { prefix: entry[0], gzip: entry[1], fileUrl: (name) => name }
}

// The count matrix and metadata must answer; the polygons and FOV positions
// are used when they do. Each is looked for as the run's other files are
// written (gzipped or not), then the other way.
async function detectCosmxRun(
  baseUrl: string,
  run: CosmxRunLocation,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const probe = async (role: CosmxFileRole): Promise<DatasetProbeResult> => {
    let result: DatasetProbeResult | undefined

    for (const gzip of [run.gzip, !run.gzip]) {
      const name = cosmxFileName(run.prefix, role, gzip)
      const url = datasetFileUrl(baseUrl, run.fileUrl(name))
      result = listedAsFolderOnly(url, name)
        ? { path: run.fileUrl(name), url, ok: false, error: 'Listed as a folder' }
        : await probeDirectDatasetUrl(url, run.fileUrl(name), options, {
            byteLength: role === 'polygons',
          })
      checked.push(result)

      if (result.ok) {
        break
      }
    }

    return result as DatasetProbeResult
  }
  const [exprMat, metadata, polygons, fovPositions] = await Promise.all([
    probe('exprMat'),
    probe('metadata'),
    probe('polygons'),
    probe('fovPositions'),
  ])

  if (!exprMat.ok || !metadata.ok) {
    return { platform: 'unknown', baseUrl, checked }
  }

  return {
    platform: 'cosmx',
    baseUrl,
    files: {
      exprMat: exprMat.path,
      metadata: metadata.path,
      ...cosmxPolygonsFile(polygons),
      ...(fovPositions.ok ? { fovPositions: fovPositions.path } : {}),
    },
    checked,
  }
}

// Named files must exist. The polygons and FOV positions, unless named or
// declared absent, are looked for beside the count matrix under its prefix.
async function detectCosmxFromManifest(
  baseUrl: string,
  manifest: CosmxDatasetManifest,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const { files } = manifest
  const absent = manifest.absent ?? []
  const named = async (role: CosmxFileRole, file: DatasetManifestFile) => {
    const result = await probeDirectDatasetUrl(file.url, file.path, options, {
      byteLength: role === 'polygons',
    })
    checked.push(result)

    if (!result.ok) {
      throw new DatasetManifestError(
        manifest.url,
        `"files.${role}" (${result.url}) is not readable (${probeFailure(result)}).`,
      )
    }

    return result
  }
  const exprMatFile = files.exprMat
  const metadataFile = files.metadata

  if (exprMatFile === undefined || metadataFile === undefined) {
    throw new DatasetManifestError(
      manifest.url,
      '"files.exprMat" and "files.metadata" are required for platform "cosmx".',
    )
  }

  const run = cosmxFileFromName(urlFileName(exprMatFile.url))
  const optional = async (
    role: 'polygons' | 'fovPositions',
  ): Promise<DatasetProbeResult | undefined> => {
    const file = files[role]

    if (file !== undefined) {
      return named(role, file)
    }

    if (absent.includes(role) || run === null) {
      return undefined
    }

    for (const gzip of [run.gzip, !run.gzip]) {
      const name = cosmxFileName(run.prefix, role, gzip)
      const path = siblingFilePath(exprMatFile.path, name)
      const url = resolveManifestPath(manifest.rootUrl, path, manifest.s3)

      if (listedAsFolderOnly(url, name)) {
        continue
      }

      const result = await probeDirectDatasetUrl(url, path, options, {
        byteLength: role === 'polygons',
      })
      checked.push(result)

      if (result.ok) {
        return result
      }
    }

    return undefined
  }
  const [exprMat, metadata, polygons, fovPositions] = await Promise.all([
    named('exprMat', exprMatFile),
    named('metadata', metadataFile),
    optional('polygons'),
    optional('fovPositions'),
  ])

  return {
    platform: 'cosmx',
    baseUrl,
    files: {
      exprMat: exprMat.path,
      metadata: metadata.path,
      ...(polygons === undefined ? {} : cosmxPolygonsFile(polygons)),
      ...(fovPositions?.ok === true ? { fovPositions: fovPositions.path } : {}),
    },
    manifest,
    checked,
  }
}

// Whether the index page of the file's folder lists `name` as a subfolder
// only: S-BSST1483 serves one run's polygons file as an empty folder, whose
// address redirects to an index page.
function listedAsFolderOnly(url: string, name: string): boolean {
  const names = folderListingFor(new URL('./', url).toString())?.names
  return names !== undefined && names.has(`${name}/`) && !names.has(name)
}

function cosmxPolygonsFile(
  probe: DatasetProbeResult,
): Pick<CosmxDetectedFiles, 'polygons' | 'polygonsByteLength'> {
  return probe.ok
    ? {
        polygons: probe.path,
        ...(probe.byteLength === undefined
          ? {}
          : { polygonsByteLength: probe.byteLength }),
      }
    : {}
}

// The file `name` in the folder of the file at `url`, with its query. A
// Zenodo file is the segment before `/content`.
function siblingFileUrl(url: string, name: string): string {
  const sibling = new URL(url)
  const encoded = encodeURIComponent(name)
  sibling.pathname = /\/content\/?$/.test(sibling.pathname)
    ? sibling.pathname.replace(/[^/]+\/content\/?$/, `${encoded}/content`)
    : sibling.pathname.replace(/[^/]*$/, encoded)
  return sibling.toString()
}

// A manifest path's sibling, as written: relative paths stay relative.
function siblingFilePath(path: string, name: string): string {
  return /^[a-z][a-z\d+.-]*:/i.test(path)
    ? siblingFileUrl(path, name)
    : path.replace(/[^/]*$/, name)
}

// Bin and segmented-output paths stay relative to the manifest root (or
// absolute), so labels match the manifest; readers resolve them through
// datasetFileUrl.
async function detectVisiumHdFromManifest(
  baseUrl: string,
  manifest: VisiumHdDatasetManifest,
  options: DetectSpatialDatasetOptions,
  checked: DatasetProbeResult[],
): Promise<SpatialDatasetDetection> {
  const { rootUrl } = manifest
  // Probed alongside the bins, and listed after them.
  const segmentedProbe =
    manifest.segmentedOutputs === undefined
      ? probeVisiumHdSegmentedOutputs(rootUrl, options)
      : undefined
  // A bin error is thrown first; the probe's own error then goes unread.
  segmentedProbe?.catch(() => undefined)
  let bins: VisiumHdBinDescriptor[]

  if (manifest.bins === undefined) {
    const probed = await probeVisiumHdBins(rootUrl, options, [])
    checked.push(...probed.probes)
    bins = probed.bins

    if (bins.length === 0) {
      throw new DatasetManifestError(
        manifest.url,
        `no complete binned_outputs/square_*um tier was found under ${rootUrl}. List the bins in "files.bins".`,
      )
    }
  } else {
    bins = await Promise.all(
      manifest.bins.map(async (bin) => {
        const descriptor = visiumHdBinDescriptor(bin.size, bin.path, {
          ...(bin.tissuePositions === undefined
            ? {}
            : { tissuePositionsPath: bin.tissuePositions }),
          ...(bin.scalefactors === undefined
            ? {}
            : { scalefactorsPath: bin.scalefactors }),
          ...(bin.filteredMatrix === undefined
            ? {}
            : { filteredMatrixH5Path: bin.filteredMatrix }),
        })
        const probes = await Promise.all(
          visiumHdRequiredBinPaths(descriptor).map((path) =>
            probeDirectDatasetUrl(
              resolveManifestPath(rootUrl, path, manifest.s3),
              path,
              options,
              {
                byteLength: path === descriptor.tissuePositionsPath,
              },
            ),
          ),
        )
        checked.push(...probes)
        const missing = probes.find((probe) => !probe.ok)

        if (missing !== undefined) {
          throw new DatasetManifestError(
            manifest.url,
            `the ${bin.size} µm bin is missing ${missing.path} (${probeFailure(missing)}).`,
          )
        }

        return withTissuePositionsHead(descriptor, probes)
      }),
    )
    bins.sort((left, right) => left.binSizeMicrometers - right.binSizeMicrometers)
  }

  let segmentedOutputs: VisiumHdSegmentedOutputPaths

  if (manifest.segmentedOutputs === undefined) {
    const segmented = await (segmentedProbe ??
      probeVisiumHdSegmentedOutputs(rootUrl, options))
    checked.push(...segmented.probes)
    segmentedOutputs = segmented.outputs
  } else {
    segmentedOutputs = segmentedOutputPathsFromManifest(manifest.segmentedOutputs)
  }

  return visiumHdDetection(baseUrl, bins, segmentedOutputs, manifest, checked)
}

function visiumHdDetection(
  baseUrl: string,
  bins: readonly VisiumHdBinDescriptor[],
  segmentedOutputs: VisiumHdSegmentedOutputPaths,
  manifest: DatasetManifest | undefined,
  checked: readonly DatasetProbeResult[],
): SpatialDatasetDetection {
  return {
    platform: 'visium-hd',
    baseUrl,
    bins,
    ...(segmentedOutputs.scalefactorsPath === undefined
      ? {}
      : { segmentedScalefactorsPath: segmentedOutputs.scalefactorsPath }),
    ...(hasSegmentedOutputPaths(segmentedOutputs) ? { segmentedOutputs } : {}),
    ...(manifest === undefined ? {} : { manifest }),
    checked,
  }
}

// Standard Space Ranger tiers under `rootUrl` that have positions (for 2 µm,
// filtered barcodes), scalefactors, and a filtered matrix. Every tier is
// probed at once; a tier at a time took a round of requests each (O11 in the
// optimization pass). The probes come back a tier at a time, in that order.
// `made` holds probes already sent, which are not sent again.
async function probeVisiumHdBins(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
  made: readonly DatasetProbeResult[],
): Promise<{
  readonly bins: VisiumHdBinDescriptor[]
  readonly probes: DatasetProbeResult[]
}> {
  const tiers = await Promise.all(
    VISIUM_HD_BINS.map(async (bin) => {
      const descriptor = visiumHdBinDescriptor(bin.size, bin.outputPath)
      const probes = await Promise.all(
        visiumHdRequiredBinPaths(descriptor).map(
          (path) =>
            made.find((probe) => probe.path === path) ??
            probeDatasetPath(rootUrl, path, options, {
              byteLength: path === descriptor.tissuePositionsPath,
            }),
        ),
      )
      return { descriptor: withTissuePositionsHead(descriptor, probes), probes }
    }),
  )

  return {
    bins: tiers
      .filter((tier) => tier.probes.every((probe) => probe.ok))
      .map((tier) => tier.descriptor),
    probes: tiers.flatMap((tier) => tier.probes),
  }
}

// The bins and the segmented outputs, probed together; their probes are
// listed bins first. `made` holds probes already sent.
async function probeVisiumHdOutputs(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
  made: readonly DatasetProbeResult[] = [],
): Promise<{
  readonly bins: VisiumHdBinDescriptor[]
  readonly segmentedOutputs: VisiumHdSegmentedOutputPaths
  readonly probes: readonly DatasetProbeResult[]
}> {
  const [bins, segmented] = await Promise.all([
    probeVisiumHdBins(rootUrl, options, made),
    probeVisiumHdSegmentedOutputs(rootUrl, options),
  ])
  return {
    bins: bins.bins,
    segmentedOutputs: segmented.outputs,
    probes: [...bins.probes, ...segmented.probes],
  }
}

// The bin with its positions file's size and validator from detection's HEAD,
// so that reading the file need not send another (R4 lead 5). The 2 µm tier's
// positions are not probed.
function withTissuePositionsHead(
  descriptor: VisiumHdBinDescriptor,
  probes: readonly DatasetProbeResult[],
): VisiumHdBinDescriptor {
  const probe = probes.find(({ path }) => path === descriptor.tissuePositionsPath)

  return probe?.byteLength === undefined
    ? descriptor
    : {
        ...descriptor,
        tissuePositionsHead: {
          byteLength: probe.byteLength,
          ...(probe.validator === undefined ? {} : { validator: probe.validator }),
        },
      }
}

function visiumHdBinDescriptor(
  binSizeMicrometers: VisiumHdBinSizeMicrometers,
  outputPath: string,
  overrides: Partial<
    Pick<
      VisiumHdBinDescriptor,
      'tissuePositionsPath' | 'scalefactorsPath' | 'filteredMatrixH5Path'
    >
  > = {},
): VisiumHdBinDescriptor {
  return {
    binSizeMicrometers,
    outputPath,
    tissuePositionsPath:
      overrides.tissuePositionsPath ?? `${outputPath}/spatial/tissue_positions.parquet`,
    scalefactorsPath:
      overrides.scalefactorsPath ?? `${outputPath}/spatial/scalefactors_json.json`,
    filteredMatrixH5Path:
      overrides.filteredMatrixH5Path ?? `${outputPath}/filtered_feature_bc_matrix.h5`,
  }
}

async function probeVisiumHdSegmentedOutputs(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<{
  readonly outputs: VisiumHdSegmentedOutputPaths
  readonly probes: DatasetProbeResult[]
}> {
  const probes = await Promise.all(
    VISIUM_HD_SEGMENTED_OUTPUT_PROBES.map((probe) =>
      probeDatasetPath(rootUrl, probe.path, options),
    ),
  )
  return { outputs: segmentedOutputPathsFromProbes(probes), probes }
}

function segmentedOutputPathsFromManifest(
  outputs: Readonly<Partial<Record<VisiumHdManifestSegmentedOutput, string>>>,
): VisiumHdSegmentedOutputPaths {
  const paths: Partial<Record<keyof VisiumHdSegmentedOutputPaths, string>> = {}

  for (const [key, path] of Object.entries(outputs)) {
    if (path !== undefined && key in VISIUM_HD_MANIFEST_SEGMENTED_OUTPUTS) {
      paths[
        VISIUM_HD_MANIFEST_SEGMENTED_OUTPUTS[key as VisiumHdManifestSegmentedOutput]
      ] = path
    }
  }

  return paths
}

function probeFailure(probe: DatasetProbeResult): string {
  return probe.status === undefined
    ? (probe.error ?? 'request failed')
    : `HTTP ${probe.status}`
}

// A section is detected as its file is, then read through the file's dataset.
async function detectAnnDataSection(
  url: string,
  { fileUrl, column, value }: AnnDataSectionRef,
  options: DetectSpatialDatasetOptions,
): Promise<SpatialDatasetDetection> {
  if (value === null) {
    throw new DatasetDetectionError(
      'unsupported',
      `#obs.${column} names this file split into sections by obs column "${column}": open it as a collection (collection= in the address), or name one section with #obs.${column}=<value>.`,
      [],
    )
  }

  const file = await detectSpatialDatasetLayout(normalizeBaseUrl(fileUrl), options)

  if (file.platform === 'unknown') {
    return { ...file, baseUrl: url }
  }

  if (file.platform !== 'h5ad') {
    throw new DatasetDetectionError(
      'unsupported',
      `#obs.${column}=${value} names a section of an AnnData table, but this file opens as ${file.platform}, which has no obs columns.`,
      file.checked,
    )
  }

  return {
    ...file,
    baseUrl: url,
    section: { fileUrl: file.baseUrl, column, value },
  }
}

export async function createSpatialDataset(
  baseUrl: string,
  options: CreateSpatialDatasetOptions = {},
): Promise<AnySpatialDataset> {
  const detection =
    detectionOf(baseUrl, options.detection) ??
    detectionOf(baseUrl, datasetDetections.get(normalizeBaseUrl(baseUrl))) ??
    (await detectSpatialDataset(baseUrl, options))

  if (detection.platform === 'xenium') {
    const { XeniumDataset } = await import('./xeniumDataset')
    return new XeniumDataset({ baseUrl: detection.baseUrl })
  }

  if (detection.platform === 'atera') {
    const { AteraDataset } = await import('./ateraDataset')
    const manifest =
      detection.manifest?.platform === 'atera' ? detection.manifest : undefined
    const files = Object.fromEntries(
      Object.entries(manifest?.files ?? {}).map(([role, file]) => [role, file.url]),
    )

    // Relative paths, including those in experiment.spatial, resolve against
    // the manifest root, as datasetFileUrl does for the other platforms.
    return new AteraDataset({
      baseUrl: manifest?.rootUrl ?? detection.baseUrl,
      files,
      ...(manifest?.absent === undefined ? {} : { absent: manifest.absent }),
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'h5ad') {
    const { AnnDataH5adDataset } = await import('./h5adDataset')
    const image = datasetImageFor(detection.baseUrl)

    const coordinateKey =
      detection.manifest?.platform === 'h5ad'
        ? detection.manifest.options.coordinateKey
        : undefined

    return new AnnDataH5adDataset({
      url: detection.h5adUrl,
      ...(coordinateKey === undefined ? {} : { coordinateKey }),
      ...(image === undefined
        ? {}
        : {
            image: {
              ...(image.url === undefined ? {} : { url: image.url }),
              coordinates: image.coordinates,
              ...(image.labels === undefined ? {} : { labelsUrl: image.labels.url }),
              ...(image.labelsFormat === undefined
                ? {}
                : { labelsFormat: image.labelsFormat }),
              ...(image.labelsCoordinates === undefined
                ? {}
                : { labelsCoordinates: image.labelsCoordinates }),
              ...(image.labelColumn === undefined
                ? {}
                : { labelColumn: image.labelColumn }),
            },
          }),
      ...(detection.source === 'icechunk' ? { icechunk: true } : {}),
      ...(detection.source === 'zarr' ? { zarr: true } : {}),
      ...(detection.byteLength === undefined ? {} : { byteLength: detection.byteLength }),
      ...(detection.section === undefined
        ? {}
        : { section: sectionSource(detection.section, options) }),
      // A file read by range slices /X per request from 0 bytes up, and is
      // never downloaded whole.
      ...(options.boundedRead === true &&
      detection.source === undefined &&
      detection.section === undefined
        ? { rangeMatrixMaxBytes: 0, rangeOnly: true }
        : {}),
      ...(options.skipObsColumns === true && detection.section === undefined
        ? { skipObsColumns: true }
        : {}),
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'spatialdata') {
    const { SpatialDataDataset } = await import('./spatialDataDataset')
    return new SpatialDataDataset({
      ...spatialDataSelectionFor(baseUrl, options.spatialDataSelection),
      url: detection.spatialDataUrl,
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'image' && options.imageCellsView !== undefined) {
    const { SegmentedImageDataset } = await import('./segmentedImageDataset')
    const zchunkStoreUrl = manifestZchunkStoreUrl(detection.manifest)

    return new SegmentedImageDataset({
      imageUrl: detection.imageUrl,
      view: options.imageCellsView,
      ...(zchunkStoreUrl === undefined ? {} : { zchunkStoreUrl }),
      ...(isSniffedRaster(detection) ? { raster: true } : {}),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'image') {
    const { ImageOnlyDataset } = await import('./imageOnlyDataset')
    const zchunkStoreUrl = manifestZchunkStoreUrl(detection.manifest)

    return new ImageOnlyDataset({
      imageUrl: detection.imageUrl,
      ...(zchunkStoreUrl === undefined ? {} : { zchunkStoreUrl }),
      ...(isSniffedRaster(detection) ? { raster: true } : {}),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'visium') {
    const { createVisiumDataset } = await import('./visiumDataset')
    const { files } = detection
    const fileUrl = (path: string) => datasetFileUrl(detection.baseUrl, path)
    const analysis: Partial<Record<VisiumAnalysisFileKey, readonly string[]>> = {}

    // None for a file the manifest declares absent.
    const absent =
      detection.manifest?.platform === 'visium' ? detection.manifest.absent : []

    for (const key of VISIUM_OPTIONAL_FILES) {
      const named = files.analysis?.[key]
      analysis[key] = (
        absent?.includes(key) === true
          ? []
          : named === undefined
            ? VISIUM_ANALYSIS_FILE_CANDIDATES[key]
            : [named]
      ).map(fileUrl)
    }

    return createVisiumDataset({
      baseUrl: detection.baseUrl,
      files: {
        tissuePositions: [fileUrl(files.tissuePositions)],
        scalefactors: fileUrl(files.scalefactors),
        filteredMatrix: fileUrl(files.filteredMatrix),
        ...(files.filteredMatrixMex === undefined
          ? {}
          : {
              filteredMatrixMex: {
                barcodes: fileUrl(files.filteredMatrixMex.barcodes),
                features: fileUrl(files.filteredMatrixMex.features),
              },
            }),
        images: {
          ...(files.hiresImage === undefined ? {} : { hires: fileUrl(files.hiresImage) }),
          ...(files.lowresImage === undefined
            ? {}
            : { lowres: fileUrl(files.lowresImage) }),
          ...(files.fullresImage === undefined
            ? {}
            : { fullres: fileUrl(files.fullresImage) }),
        },
        analysis,
      },
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'merscope') {
    const { MerscopeDataset } = await import('./merscopeDataset')
    const { files } = detection
    const fileUrl = (path: string) => datasetFileUrl(detection.baseUrl, path)

    return new MerscopeDataset({
      baseUrl: detection.baseUrl,
      files: {
        cellByGene: fileUrl(files.cellByGene),
        cellMetadata: fileUrl(files.cellMetadata),
        ...(files.cellBoundaries === undefined
          ? {}
          : { cellBoundaries: fileUrl(files.cellBoundaries) }),
        ...(files.detectedTranscripts === undefined
          ? {}
          : { detectedTranscripts: fileUrl(files.detectedTranscripts) }),
        ...(files.vzg === undefined ? {} : { vzg: fileUrl(files.vzg) }),
      },
      ...(files.cellBoundariesByteLength === undefined
        ? {}
        : { cellBoundariesByteLength: files.cellBoundariesByteLength }),
      ...(files.detectedTranscriptsByteLength === undefined
        ? {}
        : { detectedTranscriptsByteLength: files.detectedTranscriptsByteLength }),
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'cosmx') {
    const { CosmxDataset } = await import('./cosmxDataset')
    const { files } = detection
    const fileUrl = (path: string) => datasetFileUrl(detection.baseUrl, path)
    const micronsPerPixel =
      detection.manifest?.platform === 'cosmx'
        ? detection.manifest.options.micronsPerPixel
        : undefined

    return new CosmxDataset({
      baseUrl: detection.baseUrl,
      files: {
        exprMat: fileUrl(files.exprMat),
        metadata: fileUrl(files.metadata),
        ...(files.polygons === undefined ? {} : { polygons: fileUrl(files.polygons) }),
        ...(files.fovPositions === undefined
          ? {}
          : { fovPositions: fileUrl(files.fovPositions) }),
      },
      ...(files.polygonsByteLength === undefined
        ? {}
        : { polygonsByteLength: files.polygonsByteLength }),
      ...(micronsPerPixel === undefined ? {} : { micronsPerPixel }),
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
    })
  }

  if (detection.platform === 'visium-hd') {
    const { VisiumHdDataset } = await import('./visiumHdDataset')
    const manifest =
      detection.manifest?.platform === 'visium-hd' ? detection.manifest : undefined
    const featureSlice = manifest?.files.featureSlice
    const defaultBinSize = manifest?.options.binSize

    return new VisiumHdDataset({
      baseUrl: detection.baseUrl,
      bins: detection.bins,
      ...(options.onH5adLoadProgress === undefined
        ? {}
        : { onProgress: options.onH5adLoadProgress }),
      ...(featureSlice === undefined ? {} : { featureSliceH5Path: featureSlice.path }),
      ...(defaultBinSize === undefined
        ? {}
        : { defaultBinSizeMicrometers: defaultBinSize }),
      ...(detection.segmentedOutputs === undefined
        ? {}
        : { segmentedOutputs: detection.segmentedOutputs }),
    })
  }

  throw datasetDetectionError(detection.checked, detection.baseUrl)
}

// A section reads its file through the file's cached dataset, so the file's
// sections, and the file opened on its own, share one read. The file is
// retained while a section holds it.
function sectionSource(
  { fileUrl, column, value }: { fileUrl: string; column: string; value: string },
  options: CreateSpatialDatasetOptions,
) {
  return {
    column,
    value,
    holdFile: (signal: AbortSignal) => {
      const release = retainDataset(fileUrl)
      return {
        dataset: cachedSpatialDataset(fileUrl, {
          ...(options.onH5adLoadProgress === undefined
            ? {}
            : { onH5adLoadProgress: options.onH5adLoadProgress }),
          signal,
        }),
        release,
      }
    },
  }
}

export function cachedSpatialDataset(
  baseUrl: string,
  options: CachedSpatialDatasetOptions = {},
): Promise<AnySpatialDataset> {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl)
  const spatialDataSelection = spatialDataSelectionFor(
    normalizedBaseUrl,
    options.spatialDataSelection,
  )
  const visiumView = options.visiumView ?? visiumViewFor(normalizedBaseUrl)
  const imageCellsView =
    options.imageCellsView === undefined
      ? imageCellsViewFor(normalizedBaseUrl)
      : (options.imageCellsView ?? undefined)
  const cacheKey = spatialDatasetCacheKey(
    normalizedBaseUrl,
    spatialDataSelection,
    collectionImageFor(normalizedBaseUrl),
    options.boundedRead === true,
    imageCellsView,
    options.skipObsColumns === true,
  )
  const dataset = spatialDatasetCache.get(
    cacheKey,
    normalizedBaseUrl,
    (signal) =>
      createSpatialDataset(normalizedBaseUrl, {
        ...(options.onH5adLoadProgress === undefined
          ? {}
          : { onH5adLoadProgress: options.onH5adLoadProgress }),
        ...(options.detection === undefined ? {} : { detection: options.detection }),
        ...(options.boundedRead === true ? { boundedRead: true } : {}),
        ...(options.skipObsColumns === true ? { skipObsColumns: true } : {}),
        ...(imageCellsView === undefined ? {} : { imageCellsView }),
        spatialDataSelection,
        signal,
      }),
    options.signal,
  )

  return Object.keys(visiumView).length === 0
    ? dataset
    : dataset.then((opened) =>
        hasVisiumViews(opened) ? opened.visiumViewDataset(visiumView) : opened,
      )
}

function hasVisiumViews(
  dataset: AnySpatialDataset,
): dataset is AnySpatialDataset & Pick<AnnDataH5adDataset, 'visiumViewDataset'> {
  return typeof (dataset as Partial<AnnDataH5adDataset>).visiumViewDataset === 'function'
}

async function probeDatasetPath(
  baseUrl: string,
  path: string,
  options: DetectSpatialDatasetOptions,
  record: { readonly byteLength?: boolean } = {},
): Promise<DatasetProbeResult> {
  const url = joinUrl(baseUrl, path)
  return probeDirectDatasetUrl(url, path, options, record)
}

async function probeDirectDatasetUrl(
  url: string,
  path: string,
  options: DetectSpatialDatasetOptions,
  {
    byteLength: withByteLength = false,
    named = false,
  }: {
    // Records the response's Content-Length.
    readonly byteLength?: boolean
    // The user or a manifest named the file, so it should be there.
    readonly named?: boolean
  } = {},
): Promise<DatasetProbeResult> {
  if (folderListingMissing(url) !== undefined) {
    return { path, url, ok: false, error: NOT_LISTED }
  }

  if (named) {
    noteExpectedFile(url)
  }

  try {
    const fetcher = options.fetcher ?? datasetFetch
    const response = await fetchWithTimeout(
      (input, init) => fetchHead(fetcher, String(input), init),
      url,
      {},
      options.signal,
      DATASET_PROBE_TIMEOUT_MS,
      // A file that should be there, or is known to be, is asked for again
      // after a failed fetch, which is then most likely a refused or dropped
      // connection. Other probes look for files that may not be there.
      named || isKnownFile(url) ? 2 : 1,
    )
    noteReadableResponse(url, response.status)
    const byteLength = Number(response.headers.get('Content-Length') ?? Number.NaN)
    const validator = responseValidator(response.headers)

    return {
      path,
      url,
      ok: response.ok,
      status: response.status,
      ...(withByteLength && response.ok && Number.isFinite(byteLength) && byteLength > 0
        ? { byteLength, ...(validator === undefined ? {} : { validator }) }
        : {}),
    }
  } catch (cause) {
    if (options.signal?.aborted === true || isCredentialRefusal(cause)) {
      throw cause
    }

    return { path, url, ok: false, error: probeError(url, cause) }
  }
}

// A private bucket refused the credentials it was read with, or they have
// ended: every other read would be refused too, so detection stops and says
// so, rather than counting the file as missing (ISS-041).
function isCredentialRefusal(cause: unknown): boolean {
  return cause instanceof S3AccessError && cause.needsCredentials
}

// A failed fetch on a host that hides its error responses is a likely missing
// file, which detection counts as not found.
function probeError(url: string, cause: unknown): string {
  if (likelyMissingFileError(url, url, cause) !== undefined) return PROBE_HIDDEN_ERROR

  const message = cause instanceof Error ? cause.message : String(cause)
  // The browser's own words for a fetch with no response say nothing more
  // (ISS-136).
  return BROWSER_FETCH_FAILURE.test(message) ? PROBE_NO_RESPONSE : message
}

// A fetch that got no response, as Chromium, Firefox, WebKit and Node word it.
const BROWSER_FETCH_FAILURE =
  /^(?:failed to fetch|networkerror when attempting to fetch resource\.?|load failed|fetch failed)$/i

// A Zarr group is a SpatialData store when its root attributes carry
// `spatialdata_attrs`; plain OME-Zarr images do not.
type ZarrStoreContent = 'SpatialData' | 'AnnData'

// Reads the root metadata the probes found and names the store's content when
// it is SpatialData or AnnData. Other Zarr roots are taken as OME-Zarr images.
// AnnData before 0.8 and early spatialdata wrote no root attributes, so a
// store without them is looked at by probeLegacyZarrRoot: one whose root
// `.zattrs` is there but empty, or any at a `.zarr` URL. Folder detection
// looks for one that answered neither probe last.
async function probeZarrRootContent(
  rootUrl: string,
  metadataProbes: readonly DatasetProbeResult[],
  options: DetectSpatialDatasetOptions,
): Promise<{
  readonly content: ZarrStoreContent
  readonly probe: DatasetProbeResult
} | null> {
  let rootAttributes = false

  for (const probe of metadataProbes) {
    if (!probe.ok) {
      continue
    }

    const url = joinUrl(rootUrl, probe.path)

    try {
      const response = await fetchWithTimeout(
        options.fetcher ?? datasetFetch,
        url,
        {},
        options.signal,
        DATASET_PROBE_TIMEOUT_MS,
      )

      noteReadableResponse(url, response.status)
      const metadata: unknown = response.ok ? await response.json() : null
      const content = metadata === null ? null : zarrStoreContent(metadata)

      if (content !== null) {
        return {
          content,
          probe: {
            path: `${probe.path} (${content})`,
            url,
            ok: true,
            status: response.status,
          },
        }
      }

      rootAttributes ||=
        probe.path !== '.zattrs' || Object.keys(objectOrNull(metadata) ?? {}).length > 0
    } catch {
      // Unreadable or non-JSON metadata names no content.
    }
  }

  return rootAttributes ||
    (!metadataProbes.some((probe) => probe.ok) && !isZarrStoreUrl(rootUrl))
    ? null
    : probeLegacyZarrRoot(rootUrl, options)
}

function isZarrStoreUrl(url: string): boolean {
  return /\.zarr\/*$/i.test(new URL(url).pathname)
}

// A Zarr store without root attributes: AnnData by its obs dataframe, else
// SpatialData by the element groups its consolidated metadata lists.
async function probeLegacyZarrRoot(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<{
  readonly content: ZarrStoreContent
  readonly probe: DatasetProbeResult
} | null> {
  return (
    (await probeLegacyAnnDataRoot(rootUrl, options)) ??
    probeLegacySpatialDataRoot(rootUrl, options)
  )
}

async function probeLegacyAnnDataRoot(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<{
  readonly content: ZarrStoreContent
  readonly probe: DatasetProbeResult
} | null> {
  const path = 'obs/.zattrs'
  const url = joinUrl(rootUrl, path)

  // A folder listing without obs/ shows there is none.
  if (folderListingMissing(url) !== undefined) {
    return null
  }

  try {
    const response = await fetchWithTimeout(
      options.fetcher ?? datasetFetch,
      url,
      {},
      options.signal,
      DATASET_PROBE_TIMEOUT_MS,
    )

    noteReadableResponse(url, response.status)
    const attrs = response.ok ? objectOrNull(await response.json()) : null

    return attrs?.['encoding-type'] === 'dataframe'
      ? {
          content: 'AnnData',
          probe: { path: `${path} (AnnData)`, url, ok: true, status: response.status },
        }
      : null
  } catch {
    return null
  }
}

// spatialdata before its root `spatialdata_attrs` wrote only a `.zgroup` at
// the root. The SpatialData reader needs consolidated metadata, whose keys
// show the element groups, as a zip's entries do (detectZarrZip).
async function probeLegacySpatialDataRoot(
  rootUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<{
  readonly content: ZarrStoreContent
  readonly probe: DatasetProbeResult
} | null> {
  // A folder listing without any element group shows there is none.
  if (
    SPATIALDATA_ELEMENT_GROUPS.every(
      (kind) => folderListingMissing(joinUrl(rootUrl, `${kind}/.zgroup`)) !== undefined,
    )
  ) {
    return null
  }

  const found = await Promise.all(
    ['zmetadata', '.zmetadata'].map(async (path) => {
      const url = joinUrl(rootUrl, path)

      if (folderListingMissing(url) !== undefined) {
        return null
      }

      try {
        const response = await fetchWithTimeout(
          options.fetcher ?? datasetFetch,
          url,
          {},
          options.signal,
          DATASET_PROBE_TIMEOUT_MS,
        )

        noteReadableResponse(url, response.status)
        const consolidated = response.ok ? objectOrNull(await response.json()) : null
        const metadata =
          consolidated?.zarr_consolidated_format === 1
            ? objectOrNull(consolidated.metadata)
            : null
        const groups =
          metadata === null
            ? []
            : rootSpatialDataElementGroups(
                (key) => key in metadata,
                objectOrNull(metadata['.zattrs']) ?? {},
              )

        return groups.length === 0
          ? null
          : {
              content: 'SpatialData' as const,
              probe: {
                path: `${path} (SpatialData ${groups.join(', ')})`,
                url,
                ok: true,
                status: response.status,
              },
            }
      } catch {
        return null
      }
    }),
  )

  return found.find((entry) => entry !== null) ?? null
}

// `metadata` is a v3 zarr.json or a v2 .zattrs.
function zarrStoreContent(metadata: unknown): ZarrStoreContent | null {
  if (isSpatialDataRootMetadata(metadata)) {
    return 'SpatialData'
  }

  const attrs = objectOrNull(objectOrNull(metadata)?.attributes) ?? objectOrNull(metadata)
  return attrs?.['encoding-type'] === 'anndata' ? 'AnnData' : null
}

function zarrStoreDetection(
  baseUrl: string,
  storeUrl: string,
  content: ZarrStoreContent,
  checked: readonly DatasetProbeResult[],
): SpatialDatasetDetection {
  return content === 'SpatialData'
    ? { platform: 'spatialdata', baseUrl, spatialDataUrl: storeUrl, checked }
    : { platform: 'h5ad', baseUrl, h5adUrl: storeUrl, source: 'zarr', checked }
}

// A detection request: a probe that goes `timeoutMs` without bytes, its body
// included, has timed out (fetchWithRetry, O7). Probes are sent once, so a
// host without CORS is reported as soon as it fails, unless the caller asks
// for more `attempts`, which a failed fetch may use but a timeout does not.
async function fetchWithTimeout(
  fetcher: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  attempts = 1,
): Promise<Response> {
  const sent = signal === undefined ? init : { ...init, signal }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetcher(input, sent)
  }

  try {
    return await fetchWithRetry(input, sent, {
      fetcher,
      idleTimeoutMs: timeoutMs,
      attempts,
      retryAfterTimeout: false,
    })
  } catch (error) {
    if (error instanceof FetchTimeoutError) {
      throw new Error(`Request timed out after ${timeoutMs.toLocaleString()} ms.`, {
        cause: error,
      })
    }

    throw error
  }
}

// Reads and registers the folder's index page, so detection and the readers
// skip the files it does not list. Clears the folder's listing when the host
// serves none.
// A manifest's root is a folder, or a zipped Atera or Xenium run read as one.
async function registerManifestRoot(
  manifest: DatasetManifest,
  options: DetectSpatialDatasetOptions,
): Promise<void> {
  if (!isZarrZipUrl(manifest.rootUrl)) {
    await registerFolderListing(manifest.rootUrl, options)
    return
  }

  const run =
    manifest.platform === 'atera' || manifest.platform === 'xenium'
      ? await registerZippedRunFolder(manifest.rootUrl, options)
      : undefined

  if (run?.platform !== manifest.platform) {
    throw new DatasetManifestError(
      manifest.url,
      `"root" is a zip (${manifest.rootUrl}), which can only be the root of an "atera" or "xenium" manifest whose zip holds that run (${ATERA_EXPERIMENT_FILE} or experiment.xenium).`,
    )
  }
}

async function registerFolderListing(
  folderUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<void> {
  const fetcher = options.fetcher ?? datasetFetch
  const listing = await readFolderListing(folderUrl, {
    fetcher: (input, init) =>
      fetchWithTimeout(
        fetcher,
        input,
        init ?? {},
        options.signal,
        FOLDER_LISTING_TIMEOUT_MS,
      ),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  setFolderListing(folderUrl, listing)
}

// A detection made for `baseUrl`, registered as detectSpatialDataset would
// register it; undefined for one of another URL.
function detectionOf(
  baseUrl: string,
  detection: SpatialDatasetDetection | undefined,
): SpatialDatasetDetection | undefined {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl)

  if (
    detection === undefined ||
    normalizeBaseUrl(detection.baseUrl) !== normalizedBaseUrl
  ) {
    return undefined
  }

  setDatasetManifest(
    normalizedBaseUrl,
    detection.platform === 'unknown' ? undefined : detection.manifest,
  )
  return detection
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

// Detection probes the folder as given, not through a manifest registered by
// an earlier detection of the same URL.
function joinUrl(baseUrl: string, path: string): string {
  return folderFileUrl(baseUrl, path)
}

// The manifest a folder may hold. In a folder opened by an S3 address it is
// remembered as that address's file, so its paths resolve inside the bucket.
function manifestUrlIn(baseUrl: string): string {
  const s3 = s3SourceOf(baseUrl)
  return s3 === undefined
    ? joinUrl(baseUrl, DATASET_MANIFEST_FILE)
    : resolveS3Path(s3, DATASET_MANIFEST_FILE).url
}

function isH5adUrl(url: string): boolean {
  return /\.h5ad(?:$|[?#])/i.test(url)
}

export function isImageOnlyUrl(url: string): boolean {
  return isImageFileUrl(url) || isZarrImageOnlyUrl(url)
}

// A single image file: a TIFF (or a variant of it), an ND2, a CZI, a LIF, a
// BigDataViewer dataset's XML, a PNG or a JPEG, a query or hash allowed, or
// Zenodo's `/content` after the file name.
function isImageFileUrl(url: string): boolean {
  return (
    /\.(?:(?:ome\.)?tiff?|qptiff?|svs|ndpi)(?:\/content)?(?:$|[?#])/i.test(url) ||
    isNd2Url(url) ||
    isCziUrl(url) ||
    isLifUrl(url) ||
    isBdvUrl(url) ||
    isPngUrl(url) ||
    isJpegUrl(url)
  )
}

function imageFileKind(
  url: string,
): 'tiff' | 'qptiff' | 'svs' | 'ndpi' | 'nd2' | 'czi' | 'lif' | 'bdv' | 'png' | 'jpeg' {
  if (isNd2Url(url)) {
    return 'nd2'
  }

  if (isCziUrl(url)) {
    return 'czi'
  }

  if (isLifUrl(url)) {
    return 'lif'
  }

  if (isBdvUrl(url) || isBdvHdf5CandidateUrl(url)) {
    return 'bdv'
  }

  if (isPngUrl(url)) {
    return 'png'
  }

  if (isJpegUrl(url)) {
    return 'jpeg'
  }

  if (isQptiffUrl(url)) {
    return 'qptiff'
  }

  if (isSvsUrl(url)) {
    return 'svs'
  }

  return /\.ndpi(?:\/content)?(?:$|[?#])/i.test(url) ? 'ndpi' : 'tiff'
}

function isZarrImageOnlyUrl(url: string): boolean {
  return isOmeZarrImageUrl(url)
}

function zarrMetadataProbePaths(url: string): readonly string[] {
  const pathname = new URL(url).pathname

  if (/\/zarr\.json$/i.test(pathname)) {
    return ['zarr.json']
  }

  if (/\/\.zattrs$/i.test(pathname)) {
    return ['.zattrs']
  }

  return ['zarr.json', '.zattrs']
}

async function probeZarrMetadata(
  baseUrl: string,
  options: DetectSpatialDatasetOptions,
): Promise<readonly DatasetProbeResult[]> {
  return Promise.all(
    zarrMetadataProbePaths(baseUrl).map((path) =>
      probeDatasetPath(baseUrl, path, options),
    ),
  )
}

function imagePathLabel(url: string): string {
  return urlFileName(url)
}

function segmentedOutputPathsFromProbes(
  probes: readonly DatasetProbeResult[],
): VisiumHdSegmentedOutputPaths {
  const paths: Partial<Record<keyof VisiumHdSegmentedOutputPaths, string>> = {}

  for (const probe of probes) {
    if (!probe.ok) {
      continue
    }

    const descriptor = VISIUM_HD_SEGMENTED_OUTPUT_PROBES.find(
      (candidate) => candidate.path === probe.path,
    )

    if (descriptor !== undefined) {
      paths[descriptor.key] = probe.path
    }
  }

  return paths
}

function hasSegmentedOutputPaths(paths: VisiumHdSegmentedOutputPaths): boolean {
  return Object.values(paths).some((path) => path !== undefined)
}

function spatialDatasetCacheKey(
  baseUrl: string,
  spatialDataSelection: SpatialDataSelection | undefined,
  image: DatasetImageAttachment | undefined,
  boundedRead = false,
  imageCellsView?: SegmentedImageView,
  skipObsColumns = false,
): string {
  return `${baseUrl}\nspatialData=${JSON.stringify(spatialDataSelection ?? {})}\nimage=${image === undefined ? '' : `${image.url ?? ''} ${image.coordinates} ${image.labels?.url ?? ''} ${image.labelsFormat ?? ''} ${image.labelsCoordinates ?? ''} ${image.labelColumn ?? ''}`}\ncells=${imageCellsViewKey(imageCellsView)}${boundedRead ? '\nboundedRead' : ''}${skipObsColumns ? '\nskipObsColumns' : ''}`
}
