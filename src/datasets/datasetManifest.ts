// Dataset manifest (`explorer.json`): an optional JSON file that tells the
// viewer which platform a dataset is, where each file lives, and how to show
// it on first load. Without one, the viewer detects the platform from the
// standard file names (see datasetFactory.ts). The format is described in
// docs/dataset-manifest.md and public/schemas/explorer-manifest.v1.json.

import { isIcechunkUrl } from '../zarr/icechunkUrl'
import {
  activeS3Settings,
  isS3Address,
  normalizeS3Settings,
  parseS3Address,
  resolveS3Address,
  resolveS3Path,
  s3ParentOf,
  s3SourceOf,
  type S3Settings,
} from '../utils/s3Address'
import {
  isSegmentationFormat,
  SEGMENTATION_FORMATS,
  segmentationFormatFromName,
  type SegmentationCoordinates,
  type SegmentationFormat,
  type SegmentationSource,
} from './segmentationSource'
import { isOmeZarrImageUrl } from '../zarr/omeZarrUrl'
import { isZarrZipUrl } from '../zarr/zarrZipUrl'
import {
  ATERA_FILE_DEFAULTS,
  ATERA_OPTIONAL_FILES,
  type AteraFileRole,
} from './ateraFormat'
import { COSMX_FILE_SUFFIXES, type CosmxFileRole } from './cosmxFiles'
import {
  MERSCOPE_FILE_DEFAULTS,
  MERSCOPE_OPTIONAL_FILES,
  type MerscopeFileRole,
  type MerscopeOptionalFile,
} from './merscopeFormat'
import {
  VISIUM_FILE_DEFAULTS,
  VISIUM_FULLRES_IMAGE_FILE,
  VISIUM_MEX_LIST_FILES,
  VISIUM_OPTIONAL_FILES,
  type VisiumAnalysisFileKey,
  type VisiumFileRole,
  type VisiumMexListFile,
} from './visiumFormat'

export const DATASET_MANIFEST_FILE = 'explorer.json'
export const DATASET_MANIFEST_VERSION = 1

export const DATASET_MANIFEST_PLATFORMS = [
  'xenium',
  'atera',
  'visium',
  'visium-hd',
  'merscope',
  'cosmx',
  'h5ad',
  'spatialdata',
  'image',
] as const

export type DatasetManifestPlatform = (typeof DATASET_MANIFEST_PLATFORMS)[number]

// Xenium files a manifest can relocate, with the standard XOA name the viewer
// uses when the manifest leaves one out.
export const XENIUM_MANIFEST_FILE_DEFAULTS = {
  experiment: 'experiment.xenium',
  cells: 'cells.parquet',
  cellBoundaries: 'cell_boundaries.parquet',
  nucleusBoundaries: 'nucleus_boundaries.parquet',
  transcripts: 'transcripts.parquet',
  transcriptsZarr: 'transcripts.zarr.zip',
  cellFeatureMatrix: 'cell_feature_matrix.zarr.zip',
  cellFeatureMatrixH5: 'cell_feature_matrix.h5',
  analysis: 'analysis.zarr.zip',
  genePanel: 'gene_panel.json',
} as const

// Xenium files without a single standard name: the morphology image comes from
// experiment.xenium, its `.zchunkstore` sidecar is looked for next to it, and
// projections are searched under analysis/.
export const XENIUM_MANIFEST_OPTIONAL_FILES = [
  'morphology',
  'morphologyZchunkstore',
  'umap',
  'tsne',
] as const

export const IMAGE_MANIFEST_FILES = ['image', 'zchunkstore', 'segmentation'] as const

// Optional files a manifest can declare absent with null, so the viewer
// neither looks for them at their standard names nor offers what they hold.
// The files a dataset cannot open without are not among them.
export const XENIUM_MANIFEST_ABSENT_FILES = [
  'experiment',
  'cellBoundaries',
  'nucleusBoundaries',
  'transcripts',
  'transcriptsZarr',
  'cellFeatureMatrix',
  'cellFeatureMatrixH5',
  'analysis',
  'genePanel',
  ...XENIUM_MANIFEST_OPTIONAL_FILES,
] as const

export const ATERA_MANIFEST_ABSENT_FILES = [
  'experiment',
  'transcripts',
  'binnedTranscripts',
  ...ATERA_OPTIONAL_FILES,
] as const

export const VISIUM_MANIFEST_ABSENT_FILES = [
  'hiresImage',
  'lowresImage',
  ...VISIUM_OPTIONAL_FILES,
] as const

export const MERSCOPE_MANIFEST_ABSENT_FILES = [
  'cellBoundaries',
  'detectedTranscripts',
  ...MERSCOPE_OPTIONAL_FILES,
] as const

// CosMx flat files carry the run's name, so the count matrix and metadata
// have no standard name: a manifest names them, and the others are looked for
// beside the count matrix under the same prefix.
export const COSMX_MANIFEST_REQUIRED_FILES = ['exprMat', 'metadata'] as const
export const COSMX_MANIFEST_ABSENT_FILES = ['polygons', 'fovPositions'] as const

export type DatasetManifestAbsentFile =
  | (typeof XENIUM_MANIFEST_ABSENT_FILES)[number]
  | (typeof ATERA_MANIFEST_ABSENT_FILES)[number]
  | (typeof VISIUM_MANIFEST_ABSENT_FILES)[number]
  | (typeof MERSCOPE_MANIFEST_ABSENT_FILES)[number]
  | (typeof COSMX_MANIFEST_ABSENT_FILES)[number]

export const VISIUM_HD_MANIFEST_FILE_DEFAULTS = {
  featureSlice: 'feature_slice.h5',
  barcodeMappings: 'barcode_mappings.parquet',
} as const

export const VISIUM_HD_MANIFEST_SEGMENTED_OUTPUTS = {
  scalefactors: 'scalefactorsPath',
  filteredMatrix: 'filteredFeatureCellMatrixH5Path',
  rawMatrix: 'rawFeatureCellMatrixH5Path',
  cellSegmentations: 'cellSegmentationsGeojsonPath',
  nucleusSegmentations: 'nucleusSegmentationsGeojsonPath',
  nucleusInstanceMask: 'nucleusInstanceMaskTiffPath',
  graphclustCellSegmentations: 'graphclustAnnotatedCellSegmentationsGeojsonPath',
  graphclustNucleusSegmentations: 'graphclustAnnotatedNucleusSegmentationsGeojsonPath',
} as const

export const VISIUM_HD_MANIFEST_BIN_SIZES = [2, 8, 16] as const

export type XeniumManifestFileRole = keyof typeof XENIUM_MANIFEST_FILE_DEFAULTS
export type VisiumHdManifestFileRole = keyof typeof VISIUM_HD_MANIFEST_FILE_DEFAULTS
// Files the readers ask for by role. A manifest maps a role to another path;
// otherwise the default name is used.
export type DatasetFileRole = XeniumManifestFileRole | VisiumHdManifestFileRole
export type VisiumHdManifestSegmentedOutput =
  keyof typeof VISIUM_HD_MANIFEST_SEGMENTED_OUTPUTS

export const DATASET_FILE_DEFAULTS: Readonly<Record<DatasetFileRole, string>> = {
  ...XENIUM_MANIFEST_FILE_DEFAULTS,
  ...VISIUM_HD_MANIFEST_FILE_DEFAULTS,
}

// Display settings applied when the dataset first loads. Values in a shared
// URL take precedence. Enumerated values are checked when they are applied,
// against the same lists the controls use.
export interface DatasetManifestDefaults {
  readonly genes?: readonly string[]
  readonly colorCellsBy?: string
  readonly geneColorScale?: string
  // The Gene scale's range, [min, max]; null leaves that end on Auto. max may
  // be a percentile of each dataset's scores above 0, such as "p95".
  readonly geneRange?: readonly [number | null, number | string | null]
  readonly geneScoreMode?: string
  readonly cellBoundaries?: boolean
  readonly nucleusBoundaries?: boolean
  readonly channels?: readonly string[]
  readonly imageOpacity?: number
  readonly cellFillOpacity?: number
  readonly cellBoundaryOpacity?: number
  // The Cell point size multiplier; snapped to the slider's steps.
  readonly cellPointScale?: number
  readonly transcripts?: boolean
  // Draws each image channel being auto-contrasted in a window from its tiles
  // loaded so far, rather than its pixel type's whole range, until
  // auto-contrast gives it one.
  readonly provisionalContrast?: boolean
  // `3d` opens an OME-Zarr z-stack in the 3D view.
  readonly imageView?: string
  // The 3D view's `Rendering`: `mip` (Max intensity) or `translucent`.
  readonly imageRendering?: string
  // `3d` opens cells placed in 3D in the 3D view.
  readonly cellView?: string
  // The annotation set to load and select: its ID as a link's `groups=`
  // writes it, or its name as the Annotations section lists it.
  readonly annotationSet?: string
  // The camera the dataset opens at: the point at the centre, in the
  // dataset's coordinates (y down), and the zoom, as a link's `view=` has it.
  readonly view?: DatasetManifestView
  // Images opened as custom image layers, in order, as a link's
  // `customImageUrl` list opens them.
  readonly customImages?: readonly DatasetManifestCustomImage[]
  // Image channels' colours and contrast windows, by channel name (any case)
  // or ID.
  readonly channelSettings?: Readonly<Record<string, DatasetManifestChannelSetting>>
  // Named groups of image channels, by channel name (any case) or ID, in the
  // order written (plan 44).
  readonly channelSets?: readonly DatasetManifestChannelSet[]
  // The settings Segment Region opens with (plan 45, M2).
  readonly segment?: DatasetManifestSegment
}

// Segment Region's inputs, by channel name (any case) or ID, with `@red`,
// `@green` or `@blue` for an RGB channel's sample, and the values the group
// opens with. Nothing is run.
export interface DatasetManifestSegment {
  // The model the group opens with (plan 46, D13); Cellpose-SAM without it.
  readonly model?: 'cellpose-sam' | 'stardist'
  readonly inputs?: readonly DatasetManifestSegmentInput[]
  readonly level?: number
  readonly diameter?: number
  // Each channel's normalisation, [low, high], by channel as the inputs name it.
  readonly normalisation?: Readonly<Record<string, readonly [number, number]>>
  readonly flowThreshold?: number
  readonly cellprobThreshold?: number
  readonly minSize?: number
  readonly niter?: number
  // StarDist's prob_thresh and nms_thresh.
  readonly probThreshold?: number
  readonly nmsThreshold?: number
}

export interface DatasetManifestSegmentInput {
  readonly channels: readonly string[]
  readonly merge?: 'max' | 'sum'
}

export interface DatasetManifestView {
  readonly center: readonly [number, number]
  readonly zoom: number
}

// A custom image layer the dataset opens with, and its opacity.
export interface DatasetManifestCustomImage extends DatasetManifestFile {
  readonly opacity?: number
}

export interface DatasetManifestChannelSet {
  readonly name: string
  readonly channels: readonly string[]
}

export interface DatasetManifestChannelSetting {
  readonly color?: readonly [number, number, number]
  // The contrast window, [min, max], in the image's pixel values. A channel
  // with one is not auto-contrasted.
  readonly contrast?: readonly [number, number]
}

// Where the data comes from, shown in the info drawer so viewers can find,
// cite, and check the licence of the original deposit.
export interface DatasetManifestSource {
  readonly repository?: string
  readonly accession?: string
  readonly url?: string
  readonly license?: string
  readonly citation?: string
}

// Whether the manifest gives the file as null: not there, so not looked for.
export function manifestFileAbsent(
  manifest: DatasetManifest | undefined,
  key: DatasetManifestAbsentFile | DatasetFileRole,
): boolean {
  if (manifest === undefined || !('absent' in manifest)) {
    return false
  }

  const absent: readonly string[] | undefined = manifest.absent
  return absent?.includes(key) === true
}

// A manifest file entry: the path as written, and the URL it resolves to.
export interface DatasetManifestFile {
  readonly path: string
  readonly url: string
}

export interface VisiumHdManifestBin {
  readonly size: (typeof VISIUM_HD_MANIFEST_BIN_SIZES)[number]
  readonly path: string
  readonly tissuePositions?: string
  readonly scalefactors?: string
  readonly filteredMatrix?: string
}

interface DatasetManifestBase {
  readonly url: string
  // Base URL for relative paths: the manifest's folder, or `root`.
  readonly rootUrl: string
  // The endpoint settings of its absolute S3 addresses, from `s3` (plan 37).
  readonly s3?: S3Settings
  readonly name?: string
  readonly description?: string
  readonly source?: DatasetManifestSource
  readonly defaults?: DatasetManifestDefaults
}

export interface XeniumDatasetManifest extends DatasetManifestBase {
  readonly platform: 'xenium'
  readonly files: Readonly<
    Partial<
      Record<
        XeniumManifestFileRole | (typeof XENIUM_MANIFEST_OPTIONAL_FILES)[number],
        DatasetManifestFile
      >
    >
  >
  // Files the manifest gives as null: not there, so not looked for.
  readonly absent?: readonly (typeof XENIUM_MANIFEST_ABSENT_FILES)[number][]
}

// Atera files use their own roles: the bundle shares few names with Xenium
// output, and the ones it shares (experiment, cells) are different files.
export interface AteraDatasetManifest extends DatasetManifestBase {
  readonly platform: 'atera'
  readonly files: Readonly<
    Partial<
      Record<AteraFileRole | (typeof ATERA_OPTIONAL_FILES)[number], DatasetManifestFile>
    >
  >
  readonly absent?: readonly (typeof ATERA_MANIFEST_ABSENT_FILES)[number][]
}

// Standard Visium (v1/v2) Space Ranger output. Analysis files have no single
// standard name; without an entry the Space Ranger 1.x and 2.0+ paths are
// tried.
export interface VisiumDatasetManifest extends DatasetManifestBase {
  readonly platform: 'visium'
  readonly files: Readonly<
    Partial<
      Record<
        | VisiumFileRole
        | VisiumMexListFile
        | VisiumAnalysisFileKey
        | typeof VISIUM_FULLRES_IMAGE_FILE,
        DatasetManifestFile
      >
    >
  >
  readonly absent?: readonly (typeof VISIUM_MANIFEST_ABSENT_FILES)[number][]
}

export interface VisiumHdDatasetManifest extends DatasetManifestBase {
  readonly platform: 'visium-hd'
  readonly files: Readonly<Partial<Record<VisiumHdManifestFileRole, DatasetManifestFile>>>
  // Paths are as written, relative to `rootUrl` unless absolute.
  readonly bins?: readonly VisiumHdManifestBin[]
  readonly segmentedOutputs?: Readonly<
    Partial<Record<VisiumHdManifestSegmentedOutput, string>>
  >
  readonly options: {
    readonly binSize?: (typeof VISIUM_HD_MANIFEST_BIN_SIZES)[number]
  }
}

// Vizgen MERSCOPE region output. Files without an entry use the instrument's
// names; vpt re-segmentation and GEO deposits name theirs.
export interface MerscopeDatasetManifest extends DatasetManifestBase {
  readonly platform: 'merscope'
  readonly files: Readonly<
    Partial<Record<MerscopeFileRole | MerscopeOptionalFile, DatasetManifestFile>>
  >
  readonly absent?: readonly (typeof MERSCOPE_MANIFEST_ABSENT_FILES)[number][]
}

// NanoString / Bruker CosMx flat files of one run. `micronsPerPixel` scales
// the global pixel coordinates when the FOV positions do not record it (the
// legacy export), and overrides them when they do.
export interface CosmxDatasetManifest extends DatasetManifestBase {
  readonly platform: 'cosmx'
  readonly files: Readonly<Partial<Record<CosmxFileRole, DatasetManifestFile>>>
  readonly absent?: readonly (typeof COSMX_MANIFEST_ABSENT_FILES)[number][]
  readonly options: {
    readonly micronsPerPixel?: number
  }
}

// How an AnnData table's cell coordinates relate to its image: micrometres,
// as the viewer reads AnnData coordinates, or the image's full-resolution
// pixels, as WebAtlas writes `obsm/X_spatial`.
export const DATASET_IMAGE_COORDINATES = ['micrometers', 'image-pixels'] as const

export type DatasetImageCoordinates = (typeof DATASET_IMAGE_COORDINATES)[number]

// An image shown under an AnnData dataset's cells, and the segmentation drawn
// as their boundaries, named by an H5AD manifest or a collection entry. A
// segmentation may be named without an image, when it needs none to be placed.
export interface DatasetImageAttachment {
  // The image as written, and resolved. Absent when only labels are named.
  readonly path?: string
  readonly url?: string
  // Micrometres without an image.
  readonly coordinates: DatasetImageCoordinates
  // A segmentation drawn as cell boundaries: a label mask covering the image
  // (OME-Zarr or TIFF), or polygons (Parquet, GeoJSON, WKT). Without an image,
  // polygons in micrometres, or a mask that records its own pixel size.
  readonly labels?: DatasetManifestFile
  // The format of `labels` when its name does not tell it.
  readonly labelsFormat?: SegmentationFormat
  // What polygon coordinates are in; the cells' `coordinates` by default.
  readonly labelsCoordinates?: DatasetImageCoordinates
  // The obs column holding each cell's label value, or its polygon's ID.
  // Without it, the SpatialData instance key the table records, else the obs
  // names (for polygons, whichever matches most).
  readonly labelColumn?: string
}

export const H5AD_MANIFEST_FILES = ['h5ad', 'image', 'labels'] as const

export const H5AD_MANIFEST_OPTIONS = [
  'coordinateKey',
  'coordinates',
  'labelsFormat',
  'labelsCoordinates',
  'labelColumn',
] as const

export interface H5adDatasetManifest extends DatasetManifestBase {
  readonly platform: 'h5ad'
  readonly files: {
    // An .h5ad file, an AnnData Zarr store or an Icechunk repository.
    readonly h5ad: DatasetManifestFile
    readonly image?: DatasetManifestFile
    readonly labels?: DatasetManifestFile
  }
  readonly options: {
    // The obsm key holding the cells' coordinates, in place of the first of
    // the standard keys the table has.
    readonly coordinateKey?: string
    readonly coordinates?: DatasetImageCoordinates
    readonly labelsFormat?: SegmentationFormat
    readonly labelsCoordinates?: DatasetImageCoordinates
    readonly labelColumn?: string
  }
}

export interface SpatialDataDatasetManifest extends DatasetManifestBase {
  readonly platform: 'spatialdata'
  readonly files: { readonly store: DatasetManifestFile }
  readonly options: {
    readonly table?: string
    readonly coordinateSystem?: string
    readonly image?: string
    readonly micrometersPerUnit?: number
    readonly cellShapes?: string
  }
}

export interface ImageDatasetManifest extends DatasetManifestBase {
  readonly platform: 'image'
  readonly files: {
    readonly image: DatasetManifestFile
    readonly zchunkstore?: DatasetManifestFile
    // A segmentation to show over the image (plan 25): a label mask or
    // polygon file.
    readonly segmentation?: DatasetManifestFile
  }
  readonly options?: {
    // The segmentation's format when its name does not tell it.
    readonly segmentationFormat?: SegmentationFormat
    // What its polygon coordinates are in; image pixels by default.
    readonly segmentationCoordinates?: SegmentationCoordinates
  }
}

export type DatasetManifest =
  | XeniumDatasetManifest
  | AteraDatasetManifest
  | VisiumDatasetManifest
  | VisiumHdDatasetManifest
  | MerscopeDatasetManifest
  | CosmxDatasetManifest
  | H5adDatasetManifest
  | SpatialDataDatasetManifest
  | ImageDatasetManifest

export class DatasetManifestError extends Error {
  readonly manifestUrl: string

  constructor(manifestUrl: string, message: string, options?: ErrorOptions) {
    super(`${manifestLabel(manifestUrl)}: ${message}`, options)
    this.name = 'DatasetManifestError'
    this.manifestUrl = manifestUrl
  }
}

// A dataset collection (datasetCollection.ts) read as a dataset manifest: a
// `.json` address, or a folder whose `explorer.json` is one. The viewer opens
// `manifestUrl` as a collection instead; the message is for other readers.
// The name stays DatasetManifestError's, which error reports go by.
export class DatasetIsCollectionError extends DatasetManifestError {
  constructor(manifestUrl: string) {
    super(
      manifestUrl,
      'this is a dataset collection; open it with collection= in the address instead of dataset=.',
    )
  }
}

// True when a URL names a manifest directly rather than a dataset folder.
// Zarr metadata documents also end in `.json` but are handled as Zarr.
export function isDatasetManifestUrl(url: string): boolean {
  let pathname: string

  try {
    pathname = new URL(url).pathname
  } catch {
    return false
  }

  return /\.json$/i.test(pathname) && !/(?:^|\/)zarr\.json$/i.test(pathname)
}

// A document found by probing a folder counts as a manifest when it is a JSON
// object that declares a platform or version. Hosts that answer every path
// with an HTML page or `{}` are then treated as having no manifest.
export function looksLikeDatasetManifest(json: unknown): boolean {
  return isRecord(json) && ('platform' in json || 'version' in json)
}

export function parseDatasetManifest(
  json: unknown,
  manifestUrl: string,
): DatasetManifest {
  const fail = (message: string): never => {
    throw new DatasetManifestError(manifestUrl, message)
  }

  if (!isRecord(json)) {
    return fail('expected a JSON object.')
  }

  // A collection (datasetCollection.ts) lists datasets instead of describing
  // one, and is opened with `collection=`.
  if ('datasets' in json && !('platform' in json)) {
    throw new DatasetIsCollectionError(manifestUrl)
  }

  // Before the field check: a newer version's fields are unknown here, and
  // the version is what the author can act on (EXP-215).
  if (json.version !== DATASET_MANIFEST_VERSION) {
    return fail(
      json.version === undefined
        ? `"version" is required; use ${DATASET_MANIFEST_VERSION}.`
        : `"version" ${JSON.stringify(json.version)} is not supported; this viewer reads version ${DATASET_MANIFEST_VERSION}.`,
    )
  }

  checkKeys(json, DATASET_MANIFEST_TOP_LEVEL_KEYS, '', fail)

  const platform = json.platform

  if (!isDatasetManifestPlatform(platform)) {
    return fail(
      `"platform" must be one of ${DATASET_MANIFEST_PLATFORMS.map((value) => `"${value}"`).join(', ')}.`,
    )
  }

  // The manifest's folder keeps the manifest address's query: a host that
  // grants the folder by query (an Azure SAS token) wants it on every file.
  const manifestFolderUrl = `${parentUrl(manifestUrl)}${new URL(manifestUrl).search}`
  const s3 = parseManifestS3Settings(json.s3, fail)
  const root = optionalPath(json, 'root', '', fail)
  const rootUrl =
    root === undefined
      ? manifestFolderUrl
      : trimTrailingSlashes(resolve(manifestFolderUrl, root, s3))
  const name = optionalString(json, 'name', '', fail)
  const description = optionalString(json, 'description', '', fail)
  const source = parseSource(json.source, fail)
  const defaults = parseDefaults(json.defaults, rootUrl, fail, s3)
  const base: DatasetManifestBase = {
    url: manifestUrl,
    rootUrl,
    ...(s3 === undefined ? {} : { s3 }),
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(source === undefined ? {} : { source }),
    ...(defaults === undefined ? {} : { defaults }),
  }
  const files = optionalRecord(json, 'files', '', fail) ?? {}
  const options = optionalRecord(json, 'options', '', fail)
  const file = (key: string): DatasetManifestFile | undefined => {
    const path = optionalPath(files, key, 'files.', fail)
    return path === undefined ? undefined : { path, url: resolve(rootUrl, path, s3) }
  }
  const requiredFile = (key: string): DatasetManifestFile =>
    file(key) ?? fail(`"files.${key}" is required for platform "${platform}".`)
  // The named files, and the ones given as null (absent), which must be
  // among those the platform can do without.
  const filesAndAbsent = <Absent extends string>(
    absentAllowed: readonly Absent[],
  ): {
    readonly entries: Partial<Record<string, DatasetManifestFile>>
    readonly absent?: readonly Absent[]
  } => {
    const entries: Partial<Record<string, DatasetManifestFile>> = {}
    const absent: Absent[] = []

    for (const key of Object.keys(files)) {
      if (files[key] !== null) {
        entries[key] = file(key)
      } else if (absentAllowed.some((allowed) => allowed === key)) {
        absent.push(key as Absent)
      } else {
        fail(
          `"files.${key}" cannot be null: platform "${platform}" needs it. Leave it out to use the standard name.`,
        )
      }
    }

    return absent.length === 0 ? { entries } : { entries, absent }
  }

  if (platform === 'xenium') {
    rejectOptions(options, platform, fail)
    checkKeys(
      files,
      [...Object.keys(XENIUM_MANIFEST_FILE_DEFAULTS), ...XENIUM_MANIFEST_OPTIONAL_FILES],
      'files.',
      fail,
    )
    const { entries, absent } = filesAndAbsent(XENIUM_MANIFEST_ABSENT_FILES)

    // Expression comes from one matrix or the other.
    if (
      absent?.includes('cellFeatureMatrix') === true &&
      absent.includes('cellFeatureMatrixH5')
    ) {
      fail(
        '"files.cellFeatureMatrix" and "files.cellFeatureMatrixH5" cannot both be null: expression is read from one of them.',
      )
    }

    // The gene list comes from gene_panel.json, transcripts.zarr.zip or,
    // without both, cell_feature_matrix.h5.
    if (
      absent?.includes('genePanel') === true &&
      absent.includes('transcriptsZarr') &&
      absent.includes('cellFeatureMatrixH5')
    ) {
      fail(
        '"files.genePanel", "files.transcriptsZarr" and "files.cellFeatureMatrixH5" cannot all be null: the gene list is read from one of them.',
      )
    }

    return {
      ...base,
      platform,
      files: entries,
      ...(absent === undefined ? {} : { absent }),
    }
  }

  if (platform === 'atera') {
    rejectOptions(options, platform, fail)
    checkKeys(
      files,
      [...Object.keys(ATERA_FILE_DEFAULTS), ...ATERA_OPTIONAL_FILES],
      'files.',
      fail,
    )
    const { entries, absent } = filesAndAbsent(ATERA_MANIFEST_ABSENT_FILES)

    return {
      ...base,
      platform,
      files: entries,
      ...(absent === undefined ? {} : { absent }),
    }
  }

  if (platform === 'visium') {
    rejectOptions(options, platform, fail)
    checkKeys(
      files,
      [
        ...Object.keys(VISIUM_FILE_DEFAULTS),
        ...VISIUM_MEX_LIST_FILES,
        ...VISIUM_OPTIONAL_FILES,
        VISIUM_FULLRES_IMAGE_FILE,
      ],
      'files.',
      fail,
    )
    const { entries, absent } = filesAndAbsent(VISIUM_MANIFEST_ABSENT_FILES)

    return {
      ...base,
      platform,
      files: entries,
      ...(absent === undefined ? {} : { absent }),
    }
  }

  if (platform === 'merscope') {
    rejectOptions(options, platform, fail)
    checkKeys(
      files,
      [...Object.keys(MERSCOPE_FILE_DEFAULTS), ...MERSCOPE_OPTIONAL_FILES],
      'files.',
      fail,
    )
    const { entries, absent } = filesAndAbsent(MERSCOPE_MANIFEST_ABSENT_FILES)

    return {
      ...base,
      platform,
      files: entries,
      ...(absent === undefined ? {} : { absent }),
    }
  }

  if (platform === 'cosmx') {
    checkKeys(files, Object.keys(COSMX_FILE_SUFFIXES), 'files.', fail)

    for (const key of COSMX_MANIFEST_REQUIRED_FILES) {
      requiredFile(key)
    }

    const { entries, absent } = filesAndAbsent(COSMX_MANIFEST_ABSENT_FILES)
    const parsedOptions: { micronsPerPixel?: number } = {}

    if (options !== undefined) {
      checkKeys(options, ['micronsPerPixel'], 'options.', fail)

      if (options.micronsPerPixel !== undefined) {
        if (!isPositiveNumber(options.micronsPerPixel)) {
          fail('"options.micronsPerPixel" must be a positive number.')
        }

        parsedOptions.micronsPerPixel = options.micronsPerPixel as number
      }
    }

    return {
      ...base,
      platform,
      files: entries,
      ...(absent === undefined ? {} : { absent }),
      options: parsedOptions,
    }
  }

  if (platform === 'visium-hd') {
    checkKeys(
      files,
      [...Object.keys(VISIUM_HD_MANIFEST_FILE_DEFAULTS), 'bins', 'segmentedOutputs'],
      'files.',
      fail,
    )
    const entries: Partial<Record<string, DatasetManifestFile>> = {}

    for (const key of Object.keys(VISIUM_HD_MANIFEST_FILE_DEFAULTS)) {
      const entry = file(key)

      if (entry !== undefined) {
        entries[key] = entry
      }
    }

    const bins = parseVisiumHdBins(files.bins, fail)
    const segmentedOutputs = parseVisiumHdSegmentedOutputs(files.segmentedOutputs, fail)
    const parsedOptions: { binSize?: VisiumHdManifestBin['size'] } = {}

    if (options !== undefined) {
      checkKeys(options, ['binSize'], 'options.', fail)

      if (options.binSize !== undefined) {
        parsedOptions.binSize = parseBinSize(options.binSize, 'options.binSize', fail)
      }
    }

    if (
      parsedOptions.binSize !== undefined &&
      bins !== undefined &&
      !bins.some((bin) => bin.size === parsedOptions.binSize)
    ) {
      fail(`"options.binSize" ${parsedOptions.binSize} is not one of the listed bins.`)
    }

    return {
      ...base,
      platform,
      files: entries,
      ...(bins === undefined ? {} : { bins }),
      ...(segmentedOutputs === undefined ? {} : { segmentedOutputs }),
      options: parsedOptions,
    }
  }

  if (platform === 'h5ad') {
    checkKeys(files, H5AD_MANIFEST_FILES, 'files.', fail)

    if (options !== undefined) {
      checkKeys(options, H5AD_MANIFEST_OPTIONS, 'options.', fail)
    }

    const h5ad = requiredFile('h5ad')
    const coordinateKey =
      options === undefined
        ? undefined
        : optionalString(options, 'coordinateKey', 'options.', fail)
    const attachment = parseImageAttachment(
      {
        image: optionalPath(files, 'image', 'files.', fail),
        labels: optionalPath(files, 'labels', 'files.', fail),
        coordinates: options?.coordinates,
        labelsFormat: options?.labelsFormat,
        labelsCoordinates: options?.labelsCoordinates,
        labelColumn:
          options === undefined
            ? undefined
            : optionalString(options, 'labelColumn', 'options.', fail),
      },
      {
        image: 'files.image',
        labels: 'files.labels',
        coordinates: 'options.coordinates',
        labelsFormat: 'options.labelsFormat',
        labelsCoordinates: 'options.labelsCoordinates',
        labelColumn: 'options.labelColumn',
      },
      rootUrl,
      fail,
      s3,
    )

    return {
      ...base,
      platform,
      files: {
        h5ad,
        ...(attachment?.path === undefined || attachment.url === undefined
          ? {}
          : { image: { path: attachment.path, url: attachment.url } }),
        ...(attachment?.labels === undefined ? {} : { labels: attachment.labels }),
      },
      options: {
        ...(coordinateKey === undefined ? {} : { coordinateKey }),
        ...(attachment === undefined || options?.coordinates === undefined
          ? {}
          : { coordinates: attachment.coordinates }),
        ...(attachment?.labelsFormat === undefined
          ? {}
          : { labelsFormat: attachment.labelsFormat }),
        ...(attachment?.labelsCoordinates === undefined
          ? {}
          : { labelsCoordinates: attachment.labelsCoordinates }),
        ...(attachment?.labelColumn === undefined
          ? {}
          : { labelColumn: attachment.labelColumn }),
      },
    }
  }

  if (platform === 'image') {
    checkKeys(files, IMAGE_MANIFEST_FILES, 'files.', fail)
    const image = requiredFile('image')
    const zchunkstore = file('zchunkstore')
    const segmentation = file('segmentation')
    const imageOptions: {
      segmentationFormat?: SegmentationFormat
      segmentationCoordinates?: SegmentationCoordinates
    } = {}

    if (options !== undefined) {
      checkKeys(
        options,
        ['segmentationFormat', 'segmentationCoordinates'],
        'options.',
        fail,
      )
      const format = optionalString(options, 'segmentationFormat', 'options.', fail)
      const coordinates = optionalString(
        options,
        'segmentationCoordinates',
        'options.',
        fail,
      )

      if (format !== undefined) {
        if (isSegmentationFormat(format)) {
          imageOptions.segmentationFormat = format
        } else {
          fail(
            `"options.segmentationFormat" must be one of ${SEGMENTATION_FORMATS.map((value) => `"${value}"`).join(', ')}.`,
          )
        }
      }

      if (coordinates !== undefined) {
        if (coordinates === 'pixels' || coordinates === 'micrometers') {
          imageOptions.segmentationCoordinates = coordinates
        } else {
          fail('"options.segmentationCoordinates" must be "pixels" or "micrometers".')
        }
      }

      if (segmentation === undefined && Object.keys(imageOptions).length > 0) {
        fail(
          '"options.segmentationFormat" and "options.segmentationCoordinates" need "files.segmentation".',
        )
      }
    }

    if (
      segmentation !== undefined &&
      imageOptions.segmentationFormat === undefined &&
      segmentationFormatFromName(segmentation.url) === null
    ) {
      fail(
        '"files.segmentation" has no recognised extension; set "options.segmentationFormat".',
      )
    }

    if (
      zchunkstore !== undefined &&
      (isOmeZarrImageUrl(image.url) ||
        isIcechunkUrl(image.url) ||
        isZarrZipUrl(image.url))
    ) {
      fail(
        '"files.zchunkstore" is only for TIFF images; remove it for an OME-Zarr image.',
      )
    }

    return {
      ...base,
      platform,
      files: {
        image,
        ...(zchunkstore === undefined ? {} : { zchunkstore }),
        ...(segmentation === undefined ? {} : { segmentation }),
      },
      ...(Object.keys(imageOptions).length === 0 ? {} : { options: imageOptions }),
    }
  }

  checkKeys(files, ['store'], 'files.', fail)
  const parsedOptions: {
    table?: string
    coordinateSystem?: string
    image?: string
    micrometersPerUnit?: number
    cellShapes?: string
  } = {}

  if (options !== undefined) {
    checkKeys(
      options,
      ['table', 'coordinateSystem', 'image', 'micrometersPerUnit', 'cellShapes'],
      'options.',
      fail,
    )
    const table = optionalString(options, 'table', 'options.', fail)
    const coordinateSystem = optionalString(options, 'coordinateSystem', 'options.', fail)
    const image = optionalString(options, 'image', 'options.', fail)
    const cellShapes = optionalString(options, 'cellShapes', 'options.', fail)

    if (table !== undefined) {
      parsedOptions.table = table
    }

    if (coordinateSystem !== undefined) {
      parsedOptions.coordinateSystem = coordinateSystem
    }

    if (image !== undefined) {
      parsedOptions.image = image
    }

    if (cellShapes !== undefined) {
      parsedOptions.cellShapes = cellShapes
    }

    if (options.micrometersPerUnit !== undefined) {
      if (!isPositiveNumber(options.micrometersPerUnit)) {
        fail('"options.micrometersPerUnit" must be a positive number.')
      }

      parsedOptions.micrometersPerUnit = options.micrometersPerUnit as number
    }
  }

  return {
    ...base,
    platform,
    files: { store: requiredFile('store') },
    options: parsedOptions,
  }
}

// An image, labels and coordinates read from `fields`; `names` say where each
// is written, for errors. Coordinates in image pixels need an image, which
// gives the pixel size; labels may stand without one, since polygons in
// micrometres need none and a mask may record its own pixel size. The labels'
// own settings need labels.
export function parseImageAttachment(
  fields: {
    readonly image: string | undefined
    readonly labels: string | undefined
    readonly coordinates: unknown
    readonly labelsFormat: unknown
    readonly labelsCoordinates: unknown
    readonly labelColumn: string | undefined
  },
  names: {
    readonly image: string
    readonly labels: string
    readonly coordinates: string
    readonly labelsFormat: string
    readonly labelsCoordinates: string
    readonly labelColumn: string
  },
  rootUrl: string,
  fail: Fail,
  s3?: S3Settings,
): DatasetImageAttachment | undefined {
  const { image, labels, coordinates, labelsFormat, labelsCoordinates, labelColumn } =
    fields
  const withoutLabels = (
    [
      [labelsFormat, names.labelsFormat],
      [labelsCoordinates, names.labelsCoordinates],
      [labelColumn, names.labelColumn],
    ] as const
  ).find(([value]) => value !== undefined)?.[1]

  if (withoutLabels !== undefined && labels === undefined) {
    return fail(`"${withoutLabels}" needs "${names.labels}".`)
  }

  for (const [value, name] of [
    [coordinates, names.coordinates],
    [labelsCoordinates, names.labelsCoordinates],
  ] as const) {
    if (
      value !== undefined &&
      !DATASET_IMAGE_COORDINATES.includes(value as DatasetImageCoordinates)
    ) {
      return fail(
        `"${name}" must be one of ${DATASET_IMAGE_COORDINATES.map((option) => `"${option}"`).join(', ')}.`,
      )
    }
  }

  if (
    labelsFormat !== undefined &&
    (typeof labelsFormat !== 'string' || !isSegmentationFormat(labelsFormat))
  ) {
    return fail(
      `"${names.labelsFormat}" must be one of ${SEGMENTATION_FORMATS.map((option) => `"${option}"`).join(', ')}.`,
    )
  }

  const labelFields = {
    ...(labels === undefined
      ? {}
      : { labels: { path: labels, url: resolve(rootUrl, labels, s3) } }),
    ...(labelsFormat === undefined
      ? {}
      : { labelsFormat: labelsFormat as SegmentationFormat }),
    ...(labelsCoordinates === undefined
      ? {}
      : { labelsCoordinates: labelsCoordinates as DatasetImageCoordinates }),
    ...(labelColumn === undefined ? {} : { labelColumn }),
  }

  if (image === undefined) {
    const inPixels =
      coordinates === 'image-pixels'
        ? names.coordinates
        : labelsCoordinates === 'image-pixels'
          ? names.labelsCoordinates
          : undefined

    if (inPixels !== undefined) {
      return fail(`"${inPixels}" needs "${names.image}".`)
    }

    return labels === undefined
      ? undefined
      : { coordinates: 'micrometers', ...labelFields }
  }

  return {
    path: image,
    url: resolve(rootUrl, image, s3),
    coordinates: (coordinates as DatasetImageCoordinates | undefined) ?? 'micrometers',
    ...labelFields,
  }
}

// The image, or the labels alone, that an H5AD manifest pairs with its table.
export function manifestImageAttachment(
  manifest: DatasetManifest | undefined,
): DatasetImageAttachment | undefined {
  if (manifest?.platform !== 'h5ad') {
    return undefined
  }

  const { image, labels } = manifest.files

  if (image === undefined && labels === undefined) {
    return undefined
  }

  const { coordinates, labelsFormat, labelsCoordinates, labelColumn } = manifest.options

  return {
    ...image,
    coordinates: coordinates ?? 'micrometers',
    ...(labels === undefined ? {} : { labels }),
    ...(labelsFormat === undefined ? {} : { labelsFormat }),
    ...(labelsCoordinates === undefined ? {} : { labelsCoordinates }),
    ...(labelColumn === undefined ? {} : { labelColumn }),
  }
}

// The `.zchunkstore` sidecar a manifest names for the dataset's TIFF image.
export function manifestZchunkStoreUrl(
  manifest: DatasetManifest | undefined,
): string | undefined {
  if (manifest?.platform === 'xenium' || manifest?.platform === 'atera') {
    return manifest.files.morphologyZchunkstore?.url
  }

  if (manifest?.platform === 'image') {
    return manifest.files.zchunkstore?.url
  }

  return undefined
}

// The segmentation an image manifest names, to import over the image.
export function manifestSegmentationSource(
  manifest: DatasetManifest | undefined,
): SegmentationSource | undefined {
  const url =
    manifest?.platform === 'image' ? manifest.files.segmentation?.url : undefined

  if (manifest?.platform !== 'image' || url === undefined) {
    return undefined
  }

  const format = manifest.options?.segmentationFormat ?? segmentationFormatFromName(url)

  return format === null
    ? undefined
    : {
        url,
        format,
        coordinates: manifest.options?.segmentationCoordinates ?? 'pixels',
      }
}

// Resolve a manifest path against a base URL. Absolute URLs pass through.
// `s3`: the manifest's or collection's own endpoint settings, for an absolute
// S3 address.
export function resolveManifestPath(
  baseUrl: string,
  path: string,
  s3?: S3Settings,
): string {
  return resolve(baseUrl, path, s3)
}

export function isAbsoluteUrl(path: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(path)
}

export const DATASET_MANIFEST_TOP_LEVEL_KEYS = [
  '$schema',
  'version',
  'platform',
  'name',
  'description',
  'source',
  'root',
  's3',
  'files',
  'options',
  'defaults',
] as const

export const DATASET_MANIFEST_SOURCE_KEYS = [
  'repository',
  'accession',
  'url',
  'license',
  'citation',
] as const

const DEFAULT_STRING_LIST_KEYS = ['genes', 'channels'] as const
const DEFAULT_STRING_KEYS = [
  'colorCellsBy',
  'geneColorScale',
  'geneScoreMode',
  'imageView',
  'imageRendering',
  'cellView',
  'annotationSet',
] as const
const DEFAULT_BOOLEAN_KEYS = [
  'cellBoundaries',
  'nucleusBoundaries',
  'transcripts',
  'provisionalContrast',
] as const
const DEFAULT_OPACITY_KEYS = [
  'imageOpacity',
  'cellFillOpacity',
  'cellBoundaryOpacity',
] as const

const DEFAULT_POSITIVE_NUMBER_KEYS = ['cellPointScale'] as const

export const DATASET_MANIFEST_DEFAULT_KEYS = [
  ...DEFAULT_STRING_LIST_KEYS,
  ...DEFAULT_STRING_KEYS,
  ...DEFAULT_BOOLEAN_KEYS,
  ...DEFAULT_OPACITY_KEYS,
  ...DEFAULT_POSITIVE_NUMBER_KEYS,
  'geneRange',
  'customImages',
  'channelSettings',
  'channelSets',
  'segment',
  'view',
] as const

export const DATASET_MANIFEST_SEGMENT_KEYS = [
  'model',
  'inputs',
  'level',
  'diameter',
  'normalisation',
  'flowThreshold',
  'cellprobThreshold',
  'minSize',
  'niter',
  'probThreshold',
  'nmsThreshold',
] as const

export const DATASET_MANIFEST_SEGMENT_INPUT_KEYS = ['channels', 'merge'] as const

export const DATASET_MANIFEST_VIEW_KEYS = ['center', 'zoom'] as const

export const DATASET_MANIFEST_CUSTOM_IMAGE_KEYS = ['url', 'opacity'] as const

export const DATASET_MANIFEST_CHANNEL_SETTING_KEYS = ['color', 'contrast'] as const

// The field checks below are shared with the collection parser
// (datasetCollection.ts), so both formats report errors the same way.
export type Fail = (message: string) => never

export function parseSource(
  value: unknown,
  fail: Fail,
): DatasetManifestSource | undefined {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    return fail('"source" must be an object.')
  }

  checkKeys(value, DATASET_MANIFEST_SOURCE_KEYS, 'source.', fail)
  const source: Partial<Record<(typeof DATASET_MANIFEST_SOURCE_KEYS)[number], string>> =
    {}

  for (const key of DATASET_MANIFEST_SOURCE_KEYS) {
    const entry = optionalString(value, key, 'source.', fail)

    if (entry !== undefined) {
      source[key] = entry
    }
  }

  if (source.url !== undefined && !/^https?:\/\/[^/]/i.test(source.url)) {
    fail('"source.url" must be an http(s) URL.')
  }

  return source
}

// `baseUrl` and `s3` resolve the paths of `customImages`.
export function parseDefaults(
  value: unknown,
  baseUrl: string,
  fail: Fail,
  s3?: S3Settings,
): DatasetManifestDefaults | undefined {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    return fail('"defaults" must be an object.')
  }

  checkKeys(value, DATASET_MANIFEST_DEFAULT_KEYS, 'defaults.', fail)
  const defaults: Record<string, unknown> = {}

  for (const key of DEFAULT_STRING_LIST_KEYS) {
    const entry = value[key]

    if (entry === undefined) {
      continue
    }

    if (
      !Array.isArray(entry) ||
      !entry.every((item) => typeof item === 'string' && item.trim() !== '')
    ) {
      fail(`"defaults.${key}" must be an array of non-empty strings.`)
    }

    defaults[key] = (entry as readonly string[]).map((item) => item.trim())
  }

  for (const key of DEFAULT_STRING_KEYS) {
    const entry = optionalString(value, key, 'defaults.', fail)

    if (entry !== undefined) {
      defaults[key] = entry
    }
  }

  for (const key of DEFAULT_BOOLEAN_KEYS) {
    const entry = value[key]

    if (entry === undefined) {
      continue
    }

    if (typeof entry !== 'boolean') {
      fail(`"defaults.${key}" must be true or false.`)
    }

    defaults[key] = entry
  }

  for (const key of DEFAULT_OPACITY_KEYS) {
    const entry = value[key]

    if (entry === undefined) {
      continue
    }

    if (!isOpacity(entry)) {
      fail(`"defaults.${key}" must be a number from 0 to 1.`)
    }

    defaults[key] = entry
  }

  for (const key of DEFAULT_POSITIVE_NUMBER_KEYS) {
    const entry = value[key]

    if (entry === undefined) {
      continue
    }

    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry <= 0) {
      fail(`"defaults.${key}" must be a number above 0.`)
    }

    defaults[key] = entry
  }

  if (value.geneRange !== undefined) {
    defaults.geneRange = parseGeneRange(value.geneRange, fail)
  }

  if (value.customImages !== undefined) {
    defaults.customImages = parseCustomImages(
      value.customImages,
      'defaults.customImages',
      baseUrl,
      fail,
      s3,
    )
  }

  if (value.channelSettings !== undefined) {
    defaults.channelSettings = parseChannelSettings(value.channelSettings, fail)
  }

  if (value.channelSets !== undefined) {
    defaults.channelSets = parseChannelSets(value.channelSets, fail)
  }

  if (value.segment !== undefined) {
    defaults.segment = parseSegment(value.segment, fail)
  }

  if (value.view !== undefined) {
    defaults.view = parseView(value.view, fail)
  }

  return defaults as DatasetManifestDefaults
}

function parseView(value: unknown, fail: Fail): DatasetManifestView {
  if (!isRecord(value)) {
    return fail('"defaults.view" must be an object with "center" and "zoom".')
  }

  checkKeys(value, DATASET_MANIFEST_VIEW_KEYS, 'defaults.view.', fail)
  const { center, zoom } = value

  if (
    !Array.isArray(center) ||
    center.length !== 2 ||
    !center.every(
      (coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate),
    )
  ) {
    return fail('"defaults.view.center" must be [x, y], two finite numbers.')
  }

  if (typeof zoom !== 'number' || !Number.isFinite(zoom)) {
    return fail('"defaults.view.zoom" must be a finite number.')
  }

  return { center: [center[0] as number, center[1] as number], zoom }
}

function isOpacity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

// A manifest's `defaults.customImages`, or a collection entry's
// `customImages`, named `field` in errors.
export function parseCustomImages(
  value: unknown,
  field: string,
  baseUrl: string,
  fail: Fail,
  s3?: S3Settings,
): readonly DatasetManifestCustomImage[] {
  if (!Array.isArray(value)) {
    return fail(`"${field}" must be an array of objects with a "url".`)
  }

  const urls = new Set<string>()

  return value.map((entry: unknown, index) => {
    const name = `${field}[${index}]`

    if (!isRecord(entry)) {
      return fail(`"${name}" must be an object with a "url".`)
    }

    checkKeys(entry, DATASET_MANIFEST_CUSTOM_IMAGE_KEYS, `${name}.`, fail)
    const path = optionalPath(entry, 'url', `${name}.`, fail)

    if (path === undefined) {
      return fail(`"${name}.url" is required.`)
    }

    const url = resolve(baseUrl, path, s3)

    // The viewer opens an image once, so a second entry would be dropped.
    if (urls.has(url)) {
      return fail(`"${name}.url" names an image an earlier entry names: ${path}.`)
    }

    urls.add(url)

    if (entry.opacity !== undefined && !isOpacity(entry.opacity)) {
      fail(`"${name}.opacity" must be a number from 0 to 1.`)
    }

    return {
      path,
      url,
      ...(entry.opacity === undefined ? {} : { opacity: entry.opacity as number }),
    }
  })
}

// "#5890FF", or "5890FF" as OME-Zarr omero metadata writes colours.
const CHANNEL_COLOR_PATTERN = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i

function parseChannelSettings(
  value: unknown,
  fail: Fail,
): Readonly<Record<string, DatasetManifestChannelSetting>> {
  if (!isRecord(value)) {
    return fail('"defaults.channelSettings" must be an object of channel names or IDs.')
  }

  const settings: Record<string, DatasetManifestChannelSetting> = {}
  const names = new Set<string>()

  for (const [rawName, entry] of Object.entries(value)) {
    const name = rawName.trim()
    const field = `defaults.channelSettings.${rawName}`

    if (name === '') {
      fail('"defaults.channelSettings" names a channel with a blank name.')
    }

    if (names.has(name.toLowerCase())) {
      fail(`"defaults.channelSettings" names the channel "${name}" more than once.`)
    }

    names.add(name.toLowerCase())

    if (!isRecord(entry)) {
      fail(`"${field}" must be an object.`)
    }

    const record = entry as Record<string, unknown>
    checkKeys(record, DATASET_MANIFEST_CHANNEL_SETTING_KEYS, `${field}.`, fail)
    const color =
      typeof record.color === 'string'
        ? CHANNEL_COLOR_PATTERN.exec(record.color.trim())
        : null

    if (record.color !== undefined && color === null) {
      fail(`"${field}.color" must be a hex colour, such as "#5890FF".`)
    }

    const contrast = record.contrast

    if (
      contrast !== undefined &&
      (!Array.isArray(contrast) ||
        contrast.length !== 2 ||
        !contrast.every((end) => typeof end === 'number' && Number.isFinite(end)) ||
        (contrast[1] as number) <= (contrast[0] as number))
    ) {
      fail(
        `"${field}.contrast" must be [min, max] in the image's pixel values, with max above min.`,
      )
    }

    settings[name] = {
      ...(color === null
        ? {}
        : {
            color: [
              Number.parseInt(color[1] as string, 16),
              Number.parseInt(color[2] as string, 16),
              Number.parseInt(color[3] as string, 16),
            ],
          }),
      ...(contrast === undefined
        ? {}
        : { contrast: [contrast[0], contrast[1]] as [number, number] }),
    }
  }

  return settings
}

// `{ "Immune": ["CD3", "CD8"] }`: each set's channels by name or ID, in the
// order the object lists the sets.
function parseChannelSets(
  value: unknown,
  fail: Fail,
): readonly DatasetManifestChannelSet[] {
  if (!isRecord(value)) {
    return fail(
      '"defaults.channelSets" must be an object of set names, each a list of channel names or IDs.',
    )
  }

  const sets: DatasetManifestChannelSet[] = []
  const names = new Set<string>()

  for (const [rawName, entry] of Object.entries(value)) {
    const name = rawName.trim()

    if (name === '') {
      fail('"defaults.channelSets" names a set with a blank name.')
    }

    if (names.has(name.toLowerCase())) {
      fail(`"defaults.channelSets" names the set "${name}" more than once.`)
    }

    names.add(name.toLowerCase())

    if (
      !Array.isArray(entry) ||
      entry.length === 0 ||
      !entry.every((channel) => typeof channel === 'string' && channel.trim() !== '')
    ) {
      fail(`"defaults.channelSets.${rawName}" must be a list of channel names or IDs.`)
    }

    sets.push({
      name,
      channels: (entry as readonly string[]).map((channel) => channel.trim()),
    })
  }

  return sets
}

function parseSegment(value: unknown, fail: Fail): DatasetManifestSegment {
  const field = 'defaults.segment'

  if (!isRecord(value)) {
    return fail(`"${field}" must be an object.`)
  }

  checkKeys(value, DATASET_MANIFEST_SEGMENT_KEYS, `${field}.`, fail)
  const segment: {
    -readonly [Key in keyof DatasetManifestSegment]: DatasetManifestSegment[Key]
  } = {}

  if (value.model !== undefined) {
    if (value.model !== 'cellpose-sam' && value.model !== 'stardist') {
      fail(`"${field}.model" must be "cellpose-sam" or "stardist".`)
    }
    segment.model = value.model as 'cellpose-sam' | 'stardist'
  }

  if (value.inputs !== undefined) {
    if (
      !Array.isArray(value.inputs) ||
      value.inputs.length === 0 ||
      value.inputs.length > 3
    ) {
      fail(`"${field}.inputs" must be a list of one to three inputs.`)
    }

    segment.inputs = (value.inputs as readonly unknown[]).map((input, index) => {
      const inputField = `${field}.inputs[${index.toString()}]`

      if (!isRecord(input)) {
        return fail(`"${inputField}" must be an object with "channels".`)
      }

      checkKeys(input, DATASET_MANIFEST_SEGMENT_INPUT_KEYS, `${inputField}.`, fail)
      const channels = input.channels

      if (
        !Array.isArray(channels) ||
        channels.length === 0 ||
        !channels.every((channel) => typeof channel === 'string' && channel.trim() !== '')
      ) {
        fail(`"${inputField}.channels" must be a list of channel names or IDs.`)
      }

      if (input.merge !== undefined && input.merge !== 'max' && input.merge !== 'sum') {
        fail(`"${inputField}.merge" must be "max" or "sum".`)
      }

      return {
        channels: (channels as readonly string[]).map((channel) => channel.trim()),
        ...(input.merge === undefined ? {} : { merge: input.merge as 'max' | 'sum' }),
      }
    })
  }

  const number = (
    key:
      | 'level'
      | 'diameter'
      | 'flowThreshold'
      | 'cellprobThreshold'
      | 'minSize'
      | 'niter'
      | 'probThreshold'
      | 'nmsThreshold',
    valid: (value: number) => boolean,
    expected: string,
  ) => {
    const entry = value[key]

    if (entry === undefined) return
    if (typeof entry !== 'number' || !Number.isFinite(entry) || !valid(entry)) {
      fail(`"${field}.${key}" must be ${expected}.`)
    }
    segment[key] = entry as number
  }

  number('level', (level) => Number.isInteger(level) && level >= 0, 'a level: 0 or more')
  number('diameter', (diameter) => diameter > 0, 'a diameter in pixels above 0')
  number('flowThreshold', (threshold) => threshold >= 0, 'a number, 0 or more')
  number(
    'cellprobThreshold',
    (threshold) => Math.abs(threshold) <= 6,
    'a number from -6 to 6',
  )
  number(
    'minSize',
    (size) => Number.isInteger(size) && size >= 0,
    'a whole number, 0 or more',
  )
  number(
    'niter',
    (niter) => Number.isInteger(niter) && niter >= 1,
    'a whole number, 1 or more',
  )
  number(
    'probThreshold',
    (threshold) => threshold >= 0.1 && threshold <= 0.99,
    'a number from 0.1 to 0.99',
  )
  number(
    'nmsThreshold',
    (threshold) => threshold >= 0.01 && threshold <= 0.99,
    'a number from 0.01 to 0.99',
  )

  if (value.normalisation !== undefined) {
    if (!isRecord(value.normalisation)) {
      fail(`"${field}.normalisation" must be an object of channels, each [low, high].`)
    }

    const normalisation: Record<string, readonly [number, number]> = {}

    for (const [rawName, bounds] of Object.entries(
      value.normalisation as Readonly<Record<string, unknown>>,
    )) {
      if (
        rawName.trim() === '' ||
        !Array.isArray(bounds) ||
        bounds.length !== 2 ||
        !bounds.every((bound) => typeof bound === 'number' && Number.isFinite(bound))
      ) {
        fail(`"${field}.normalisation.${rawName}" must be [low, high].`)
      }

      normalisation[rawName.trim()] = [bounds[0] as number, bounds[1] as number]
    }

    segment.normalisation = normalisation
  }

  return segment
}

// "p95": above 0, up to 100, as the viewer's links write it.
const GENE_RANGE_PERCENTILE_PATTERN = /^p(\d+(?:\.\d+)?)$/

function parseGeneRange(
  value: unknown,
  fail: Fail,
): readonly [number | null, number | string | null] {
  const isScore = (end: unknown): end is number | null =>
    end === null || (typeof end === 'number' && Number.isFinite(end))
  const isPercentile = (end: unknown): end is string => {
    if (typeof end !== 'string') return false
    const percentile = Number(GENE_RANGE_PERCENTILE_PATTERN.exec(end)?.[1])
    return percentile > 0 && percentile <= 100
  }

  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !isScore(value[0]) ||
    !(isScore(value[1]) || isPercentile(value[1])) ||
    // An Auto bottom is 0.
    (typeof value[1] === 'number' && value[1] <= (value[0] ?? 0))
  ) {
    return fail(
      '"defaults.geneRange" must be [min, max]: numbers, or null for an Auto end, with max above min (above 0 when min is null). max may also be a percentile of the scores above 0, from "p1" to "p100", such as "p95".',
    )
  }

  return [value[0], value[1]]
}

function parseVisiumHdBins(
  value: unknown,
  fail: Fail,
): readonly VisiumHdManifestBin[] | undefined {
  if (value === undefined) {
    return undefined
  }

  if (!Array.isArray(value) || value.length === 0) {
    return fail('"files.bins" must be a non-empty array.')
  }

  const seen = new Set<number>()

  return value.map((entry: unknown, index) => {
    const prefix = `files.bins[${index}].`

    if (!isRecord(entry)) {
      return fail(`"files.bins[${index}]" must be an object.`)
    }

    checkKeys(
      entry,
      ['size', 'path', 'tissuePositions', 'scalefactors', 'filteredMatrix'],
      prefix,
      fail,
    )
    const size = parseBinSize(entry.size, `${prefix}size`, fail)

    if (seen.has(size)) {
      fail(`"files.bins" lists the ${size} µm bin more than once.`)
    }

    seen.add(size)
    const path =
      optionalPath(entry, 'path', prefix, fail) ?? fail(`"${prefix}path" is required.`)
    const tissuePositions = optionalPath(entry, 'tissuePositions', prefix, fail)
    const scalefactors = optionalPath(entry, 'scalefactors', prefix, fail)
    const filteredMatrix = optionalPath(entry, 'filteredMatrix', prefix, fail)

    return {
      size,
      path,
      ...(tissuePositions === undefined ? {} : { tissuePositions }),
      ...(scalefactors === undefined ? {} : { scalefactors }),
      ...(filteredMatrix === undefined ? {} : { filteredMatrix }),
    }
  })
}

function parseVisiumHdSegmentedOutputs(
  value: unknown,
  fail: Fail,
): Readonly<Partial<Record<VisiumHdManifestSegmentedOutput, string>>> | undefined {
  if (value === undefined) {
    return undefined
  }

  // Declared absent: none, so none are looked for.
  if (value === null) {
    return {}
  }

  if (!isRecord(value)) {
    return fail('"files.segmentedOutputs" must be an object or null.')
  }

  const keys = Object.keys(VISIUM_HD_MANIFEST_SEGMENTED_OUTPUTS)
  checkKeys(value, keys, 'files.segmentedOutputs.', fail)
  const outputs: Partial<Record<string, string>> = {}

  for (const key of keys) {
    const path = optionalPath(value, key, 'files.segmentedOutputs.', fail)

    if (path !== undefined) {
      outputs[key] = path
    }
  }

  return outputs
}

function parseBinSize(
  value: unknown,
  label: string,
  fail: Fail,
): VisiumHdManifestBin['size'] {
  if (!VISIUM_HD_MANIFEST_BIN_SIZES.some((size) => size === value)) {
    return fail(`"${label}" must be one of ${VISIUM_HD_MANIFEST_BIN_SIZES.join(', ')}.`)
  }

  return value as VisiumHdManifestBin['size']
}

function rejectOptions(
  options: Readonly<Record<string, unknown>> | undefined,
  platform: DatasetManifestPlatform,
  fail: Fail,
): void {
  if (options !== undefined && Object.keys(options).length > 0) {
    fail(`"options" is not used for platform "${platform}".`)
  }
}

export function checkKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  prefix: string,
  fail: Fail,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      fail(
        `unknown field "${prefix}${key}". Expected one of: ${allowed
          .filter((candidate) => !candidate.startsWith('$'))
          .join(', ')}.`,
      )
    }
  }
}

export function optionalString(
  record: Readonly<Record<string, unknown>>,
  key: string,
  prefix: string,
  fail: Fail,
): string | undefined {
  const value = record[key]

  if (value === undefined) {
    return undefined
  }

  if (typeof value !== 'string' || value.trim() === '') {
    return fail(`"${prefix}${key}" must be a non-empty string.`)
  }

  return value.trim()
}

export function optionalPath(
  record: Readonly<Record<string, unknown>>,
  key: string,
  prefix: string,
  fail: Fail,
): string | undefined {
  const value = optionalString(record, key, prefix, fail)

  if (value === undefined) {
    return undefined
  }

  // The URL parser drops tabs and line breaks, so "da\tta:" would pass the
  // scheme check below as a relative path and then read as "data:".
  if (hasControlCharacter(value)) {
    return fail(
      `"${prefix}${key}" must not contain control characters such as tabs or line breaks.`,
    )
  }

  if (isS3Address(value)) {
    try {
      parseS3Address(value)
    } catch (error) {
      return fail(
        `"${prefix}${key}": ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    return value
  }

  if (isAbsoluteUrl(value) && !/^https?:\/\//i.test(value)) {
    return fail(
      `"${prefix}${key}" must be a relative path, an http(s) URL or an S3 address.`,
    )
  }

  if (!isParsableUrl(value)) {
    return fail(`"${prefix}${key}" is not a valid URL or path.`)
  }

  const relative = value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  // "./run:1/a" keeps its "./": without it, "run:" reads as a scheme.
  return !isAbsoluteUrl(value) && isAbsoluteUrl(relative) ? `./${relative}` : relative
}

export const DATASET_MANIFEST_S3_KEYS = ['endpoint', 'region', 'style'] as const

// A manifest's or collection's `s3`: the endpoint settings of its absolute S3
// addresses, as a link's `s3Endpoint=`, `s3Region=` and `s3Style=` give them.
export function parseManifestS3Settings(
  value: unknown,
  fail: Fail,
): S3Settings | undefined {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    return fail('"s3" must be an object.')
  }

  checkKeys(value, DATASET_MANIFEST_S3_KEYS, 's3.', fail)
  const endpoint = optionalString(value, 'endpoint', 's3.', fail)
  const region = optionalString(value, 'region', 's3.', fail)
  const style = value.style

  if (style !== undefined && style !== 'virtual' && style !== 'path') {
    return fail('"s3.style" must be "virtual" or "path".')
  }

  try {
    return normalizeS3Settings({
      ...(endpoint === undefined ? {} : { endpoint }),
      ...(region === undefined ? {} : { region }),
      ...(style === undefined ? {} : { style }),
    })
  } catch (error) {
    return fail(`"s3": ${error instanceof Error ? error.message : String(error)}`)
  }
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)

    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }

  return false
}

// A URL, or a path that resolves to one against any http(s) folder.
function isParsableUrl(value: string): boolean {
  try {
    new URL(value, 'https://placeholder.invalid/folder/')
    return true
  } catch {
    return false
  }
}

function optionalRecord(
  record: Readonly<Record<string, unknown>>,
  key: string,
  prefix: string,
  fail: Fail,
): Readonly<Record<string, unknown>> | undefined {
  const value = record[key]

  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    return fail(`"${prefix}${key}" must be an object.`)
  }

  return value
}

// Relative paths resolve inside the base folder. A query on the base, such as
// a token that grants the folder, is kept on the files it resolves. In a
// folder opened by an S3 address (`s3://bucket/key`), a path resolves as the
// S3 address it stands for, inside the bucket. An absolute S3 address takes
// the file's own settings (`s3`), else the folder's, else the link's. Either
// is read at its HTTPS address, which links write as the S3 address again.
function resolve(baseUrl: string, path: string, s3?: S3Settings): string {
  const s3Base = s3SourceOf(baseUrl)

  if (isS3Address(path)) {
    return resolveS3Address(path, s3 ?? s3Base?.settings ?? activeS3Settings()).url
  }

  if (isAbsoluteUrl(path)) {
    return path
  }

  if (s3Base !== undefined) {
    return resolveS3Path(s3Base, path).url
  }

  const folder = new URL(baseUrl)
  const query = folder.search
  folder.search = ''
  folder.hash = ''
  folder.pathname = `${trimTrailingSlashes(folder.pathname)}/`
  const resolved = new URL(path, folder)

  if (resolved.search === '' && resolved.origin === folder.origin) {
    resolved.search = query
  }

  return resolved.toString()
}

export function parentUrl(url: string): string {
  const s3 = s3SourceOf(url)

  if (s3 !== undefined) {
    return s3ParentOf(s3).url
  }

  const parsed = new URL(url)
  parsed.hash = ''
  parsed.search = ''
  parsed.pathname = parsed.pathname.replace(/\/[^/]*$/, '')
  return trimTrailingSlashes(parsed.toString())
}

export function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

function manifestLabel(url: string): string {
  try {
    return (
      new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? DATASET_MANIFEST_FILE
    )
  } catch {
    return DATASET_MANIFEST_FILE
  }
}

function isDatasetManifestPlatform(value: unknown): value is DatasetManifestPlatform {
  return DATASET_MANIFEST_PLATFORMS.some((platform) => platform === value)
}

function isPositiveNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
