import { datasetFetch } from './datasetFetch'
import {
  ANNDATA_LAYER_PROBE_MAX,
  type AnnDataDiagnosticRow,
  type RequestUse,
} from './annDataDiagnostics'
import {
  annDataObsmKeys,
  countingFetcher,
  h5adSchemaRows,
  icechunkSchemaRows,
  zarrSchemaRows,
} from './annDataSchemaSources'
import {
  EMBEDDING_CANDIDATES,
  analysisEmbeddingLabel,
  visiumHdEmbeddingCandidates,
} from './analysisEmbeddings'
import {
  datasetFileAbsent,
  datasetFileLabelFor,
  datasetFileUrl,
  datasetFileUrlFor,
  xeniumManifestFileFor,
  xeniumMorphologyAbsent,
} from './datasetFiles'
import type { OpenedAnnDataZarrStore } from '../datasets/annDataZarrStore'
import type { H5WorkerFactory } from './h5WorkerFile'
import { fetchHead, likelyMissingFileError, noteReadableResponse } from './hostResponses'
import { morphologyImagePathsFromExperiment } from './morphologyImage'
import { assertHttpRangeSupportUncached } from './rangeSupport'
import {
  detectSpatialDataset,
  spatialDataSelectionFor,
  type SpatialDatasetDetection,
} from '../datasets/datasetFactory'
import type { Platform } from '../datasets/spatialDataset'
import { datasetDetectionError } from '../datasets/datasetDetectionError'
import {
  DatasetManifestError,
  manifestFileAbsent,
  type DatasetFileRole,
  type DatasetManifest,
  type DatasetManifestAbsentFile,
} from '../datasets/datasetManifest'
import type { VisiumHdSegmentedOutputPaths } from '../datasets/visiumHdSegmentationModel'
import {
  VISIUM_ANALYSIS_FILE_CANDIDATES,
  VISIUM_MATRIX_MAX_BYTES,
} from '../datasets/visiumFormat'
import {
  openSpatialDataStore,
  readSpatialDataCatalog,
  selectSpatialDataView,
  type SpatialDataCatalog,
  type SpatialDataElement,
  type SpatialDataStore,
  type SpatialDataView,
} from '../datasets/spatialDataCatalog'
import { MERSCOPE_CSV_MAX_BYTES } from '../datasets/merscopeFormat'
import {
  COSMX_CSV_MAX_BYTES,
  COSMX_TRANSCRIPTS_SUFFIX,
  cosmxFileFromName,
} from '../datasets/cosmxFiles'
import { urlFileName } from './urlFileName'
import { H5AD_MAX_FILE_BYTES } from '../datasets/h5adFormat'
import { visiumHdFilteredBarcodesPath } from '../datasets/visiumHdStrategy'
import type { ZippedZarrStore } from '../zarr/zarrZipStore'
import { isIcechunkUrl } from '../zarr/icechunkUrl'
import { createZarrFolderLister, type ZarrFolderLister } from '../zarr/zarrFolderLister'
import { isBdvHdf5CandidateUrl } from '../bdv/bdvUrl'
import type { IcechunkRepository } from '../zarr/icechunkStore'
import { fetcherWithSignal, isAbortError } from '../utils/abort'
import {
  isStringArrayMetadata,
  zarrChunkCount,
  zarrChunkKeys,
  zarrChunkKeysAt,
} from '../zarr/zarrStores'
import type {
  VisiumHdBinDescriptor,
  VisiumHdBinSizeMicrometers,
} from '../datasets/visiumHdDataset'
import type { RangeSupportFetcher } from './rangeSupport'
import {
  ATERA_FILE_DEFAULTS,
  parseAteraExperiment,
  type AteraExperiment,
  type AteraFileRole,
} from '../datasets/ateraFormat'

export type DatasetDiagnosticStatus = 'pass' | 'warning' | 'fail'
export type DatasetDiagnosticPlatform = Platform | 'unknown'

export interface DatasetDiagnosticCheck {
  readonly id: string
  readonly label: string
  readonly url: string
  readonly required: boolean
  readonly status: DatasetDiagnosticStatus
  readonly message: string
  readonly durationMs: number
}

export interface DatasetDiagnosticsReport {
  readonly baseUrl: string
  readonly platform: DatasetDiagnosticPlatform
  readonly startedAt: string
  readonly completedAt: string
  readonly checks: readonly DatasetDiagnosticCheck[]
}

export interface DatasetDiagnosticsOptions {
  readonly fetcher?: RangeSupportFetcher
  readonly signal?: AbortSignal
  readonly visiumHdBinSizeMicrometers?: VisiumHdBinSizeMicrometers
  readonly rangeValidator?: (
    url: string,
    options: {
      readonly fetcher?: RangeSupportFetcher
      readonly label?: string
      readonly signal?: AbortSignal
    },
  ) => Promise<void>
  readonly detectDataset?: (
    baseUrl: string,
    options: {
      readonly fetcher?: RangeSupportFetcher
      readonly signal?: AbortSignal
    },
  ) => Promise<SpatialDatasetDetection>
  // Starts the H5 file worker that reads an .h5ad by range; for tests.
  readonly h5WorkerFactory?: H5WorkerFactory
}

interface DatasetRoleFile {
  readonly id: string
  readonly label: string
  readonly role: DatasetFileRole
}

const XENIUM_REQUIRED_RANGE_FILES: readonly DatasetRoleFile[] = [
  { id: 'cells-parquet', label: 'Overview cells', role: 'cells' },
]

const XENIUM_OPTIONAL_RANGE_FILES: readonly DatasetRoleFile[] = [
  { id: 'cell-boundaries', label: 'Cell boundaries', role: 'cellBoundaries' },
  { id: 'nucleus-boundaries', label: 'Nucleus boundaries', role: 'nucleusBoundaries' },
  { id: 'transcripts', label: 'Transcripts', role: 'transcripts' },
  { id: 'transcripts-zarr', label: 'Transcript native LOD', role: 'transcriptsZarr' },
  { id: 'feature-matrix', label: 'Feature matrix', role: 'cellFeatureMatrix' },
  // ROI gene statistics fall back to it when the Zarr matrix cannot be read,
  // and all expression is read from it when the manifest declares that absent.
  { id: 'feature-matrix-h5', label: 'Feature matrix H5', role: 'cellFeatureMatrixH5' },
  // Cluster groups for the Annotations section.
  { id: 'analysis', label: 'Analysis clusters', role: 'analysis' },
]

// Read whole; without it the gene list comes from transcripts.zarr.zip, or
// from cell_feature_matrix.h5 when the manifest declares that absent too.
const XENIUM_GENE_PANEL_FILE: DatasetRoleFile = {
  id: 'gene-panel',
  label: 'Gene panel',
  role: 'genePanel',
}

const VISIUM_HD_ROOT_RANGE_FILES: readonly DatasetRoleFile[] = [
  { id: 'visium-hd-feature-slice', label: 'Feature Slice H5', role: 'featureSlice' },
  {
    id: 'visium-hd-barcode-mappings',
    label: 'Barcode mappings',
    role: 'barcodeMappings',
  },
]

const VISIUM_HD_SEGMENTED_READABLE_FILES = [
  {
    id: 'visium-hd-segmented-scalefactors',
    label: 'Visium HD segmented scalefactors',
    path: 'segmented_outputs/spatial/scalefactors_json.json',
    output: 'scalefactorsPath',
  },
] as const satisfies readonly VisiumHdSegmentedFile[]

// Often tens of MB, so checked with HEAD; the reader also sizes them with HEAD
// before streaming them.
const VISIUM_HD_SEGMENTED_HEAD_FILES = [
  {
    id: 'visium-hd-cell-segmentations',
    label: 'Visium HD cell segmentations GeoJSON',
    path: 'segmented_outputs/cell_segmentations.geojson',
    output: 'cellSegmentationsGeojsonPath',
  },
  {
    id: 'visium-hd-nucleus-segmentations',
    label: 'Visium HD nucleus segmentations GeoJSON',
    path: 'segmented_outputs/nucleus_segmentations.geojson',
    output: 'nucleusSegmentationsGeojsonPath',
  },
  {
    id: 'visium-hd-graphclust-cell-segmentations',
    label: 'Visium HD graphclust cell segmentations GeoJSON',
    path: 'segmented_outputs/graphclust_annotated_cell_segmentations.geojson',
    output: 'graphclustAnnotatedCellSegmentationsGeojsonPath',
  },
  {
    id: 'visium-hd-graphclust-nucleus-segmentations',
    label: 'Visium HD graphclust nucleus segmentations GeoJSON',
    path: 'segmented_outputs/graphclust_annotated_nucleus_segmentations.geojson',
    output: 'graphclustAnnotatedNucleusSegmentationsGeojsonPath',
  },
] as const satisfies readonly VisiumHdSegmentedFile[]

const VISIUM_HD_SEGMENTED_RANGE_FILES = [
  {
    id: 'visium-hd-filtered-feature-cell-matrix',
    label: 'Visium HD filtered feature-cell matrix',
    path: 'segmented_outputs/filtered_feature_cell_matrix.h5',
    output: 'filteredFeatureCellMatrixH5Path',
  },
  {
    id: 'visium-hd-raw-feature-cell-matrix',
    label: 'Visium HD raw feature-cell matrix',
    path: 'segmented_outputs/raw_feature_cell_matrix.h5',
    output: 'rawFeatureCellMatrixH5Path',
  },
  {
    id: 'visium-hd-nucleus-instance-mask',
    label: 'Visium HD nucleus instance mask',
    path: 'segmented_outputs/nucleus_instance_mask.tiff',
    output: 'nucleusInstanceMaskTiffPath',
  },
] as const satisfies readonly VisiumHdSegmentedFile[]

interface VisiumHdSegmentedFile {
  readonly id: string
  readonly label: string
  readonly path: string
  readonly output: keyof VisiumHdSegmentedOutputPaths
}

export async function runDatasetDiagnostics(
  baseUrl: string,
  options: DatasetDiagnosticsOptions = {},
): Promise<DatasetDiagnosticsReport> {
  const startedAt = new Date()
  const checks: DatasetDiagnosticCheck[] = []
  const detectionStartedAt = Date.now()
  let detection: SpatialDatasetDetection

  try {
    detection = await (options.detectDataset ?? detectSpatialDataset)(baseUrl, {
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    // Checked by name, so diagnostics do not load the Icechunk reader.
    const icechunkError =
      error instanceof Error && error.name === 'IcechunkRepositoryUnavailableError'
        ? (error as Error & { readonly url: string })
        : null

    if (!(error instanceof DatasetManifestError) && icechunkError === null) {
      throw error
    }

    checks.push(
      error instanceof DatasetManifestError
        ? diagnosticCheck({
            id: 'dataset-manifest',
            label: 'Dataset manifest',
            url: error.manifestUrl,
            required: true,
            status: 'fail',
            message: error.message,
            startedAt: detectionStartedAt,
          })
        : diagnosticCheck({
            id: 'icechunk-repository',
            label: 'Icechunk repository',
            url: icechunkError?.url ?? baseUrl,
            required: true,
            status: 'fail',
            message: icechunkError?.message ?? '',
            startedAt: detectionStartedAt,
          }),
    )

    return {
      baseUrl,
      platform: 'unknown',
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  checks.push(detectionDiagnosticCheck(detection, detectionStartedAt))

  if (detection.platform !== 'unknown' && detection.manifest !== undefined) {
    checks.push(manifestDiagnosticCheck(detection.manifest, detectionStartedAt))
  }

  if (detection.platform === 'visium-hd') {
    checks.push(...(await runVisiumHdDiagnostics(detection, options)))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'visium') {
    checks.push(...(await runVisiumDiagnostics(detection, options)))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'cosmx') {
    checks.push(...(await runCosmxDiagnostics(detection, options)))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'merscope') {
    checks.push(...(await runMerscopeDiagnostics(detection, options)))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'h5ad') {
    const table: AnnDataTableContext = {
      coordinateKey:
        detection.manifest?.platform === 'h5ad'
          ? detection.manifest.options.coordinateKey
          : undefined,
      byteLength: detection.byteLength,
    }

    checks.push(
      ...(detection.source === 'icechunk'
        ? await checkIcechunkAnnData(detection.h5adUrl, table, options)
        : detection.source === 'zarr'
          ? await checkZarrAnnData(detection.h5adUrl, table, options)
          : await checkH5adWithSchema(detection.h5adUrl, table, options)),
    )

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'atera') {
    checks.push(...(await runAteraDiagnostics(detection, options)))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'image') {
    checks.push(await checkImage(detection, options))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'spatialdata') {
    checks.push(...(await runSpatialDataDiagnostics(detection, options)))

    return {
      baseUrl,
      platform: detection.platform,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  if (detection.platform === 'unknown') {
    return {
      baseUrl,
      platform: 'unknown',
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      checks,
    }
  }

  // With a dataset manifest, experiment.xenium only supplies the pixel size
  // and, when the manifest names no image, the morphology image paths.
  const experiment = await checkManifest(
    baseUrl,
    detection.manifest === undefined,
    options,
  )
  checks.push(experiment.check)

  for (const file of XENIUM_REQUIRED_RANGE_FILES) {
    checks.push(await checkRangeFile(baseUrl, roleFile(baseUrl, file), true, options))
  }

  for (const file of XENIUM_OPTIONAL_RANGE_FILES) {
    checks.push(
      datasetFileAbsent(baseUrl, file.role)
        ? declaredAbsentCheck(roleFile(baseUrl, file))
        : await checkRangeFile(baseUrl, roleFile(baseUrl, file), false, options),
    )
  }

  checks.push(
    datasetFileAbsent(baseUrl, XENIUM_GENE_PANEL_FILE.role)
      ? declaredAbsentCheck(roleFile(baseUrl, XENIUM_GENE_PANEL_FILE))
      : await checkReadableFile(
          baseUrl,
          roleFile(baseUrl, XENIUM_GENE_PANEL_FILE),
          false,
          options,
        ),
  )
  checks.push(...(await checkXeniumEmbeddings(baseUrl, options)))
  checks.push(await checkXeniumMorphologyImage(baseUrl, experiment.json, options))

  return {
    baseUrl,
    platform: detection.platform,
    startedAt: startedAt.toISOString(),
    completedAt: new Date().toISOString(),
    checks,
  }
}

export function summarizeDatasetDiagnostics(report: DatasetDiagnosticsReport): string {
  const failed = report.checks.filter((check) => check.status === 'fail').length
  const warnings = report.checks.filter((check) => check.status === 'warning').length

  const warningText = `${warnings} warning${warnings === 1 ? '' : 's'}`

  if (failed > 0) {
    return `${failed} failed, ${warningText}`
  }

  if (warnings > 0) {
    return warningText
  }

  return 'All checks passed'
}

function roleFile(
  baseUrl: string,
  file: DatasetRoleFile,
): { readonly id: string; readonly label: string; readonly path: string } {
  return { id: file.id, label: file.label, path: datasetFileUrlFor(baseUrl, file.role) }
}

function manifestDiagnosticCheck(
  manifest: DatasetManifest,
  startedAt: number,
): DatasetDiagnosticCheck {
  return diagnosticCheck({
    id: 'dataset-manifest',
    label: 'Dataset manifest',
    url: manifest.url,
    required: true,
    status: 'pass',
    message:
      manifest.name === undefined
        ? `Valid ${manifest.platform} manifest`
        : `Valid ${manifest.platform} manifest: ${manifest.name}`,
    startedAt,
  })
}

// Checks experiment.xenium and returns its JSON, which names the morphology
// images; `json` is undefined when it cannot be read.
async function checkManifest(
  baseUrl: string,
  required: boolean,
  options: DatasetDiagnosticsOptions,
): Promise<{ readonly check: DatasetDiagnosticCheck; readonly json: unknown }> {
  const url = datasetFileUrlFor(baseUrl, 'experiment')

  if (datasetFileAbsent(baseUrl, 'experiment')) {
    return {
      check: declaredAbsentCheck({
        id: 'experiment-manifest',
        label: 'Experiment manifest',
        path: url,
      }),
      json: undefined,
    }
  }

  const startedAt = Date.now()
  const check = (status: DatasetDiagnosticStatus, message: string) =>
    diagnosticCheck({
      id: 'experiment-manifest',
      label: 'Experiment manifest',
      url,
      required,
      status,
      message,
      startedAt,
    })
  const failed = required ? 'fail' : 'warning'

  try {
    const response = await getForCheck(url, 'Experiment manifest', options)

    if (!response.ok) {
      discardBody(response)
      return { check: check(failed, `HTTP ${response.status}`), json: undefined }
    }

    let json: unknown

    try {
      json = await response.json()
    } catch (cause) {
      return {
        check: check(failed, `Not valid JSON: ${errorMessage(cause)}`),
        json: undefined,
      }
    }

    return { check: check('pass', 'Readable'), json }
  } catch (cause) {
    return { check: check(failed, errorMessage(cause)), json: undefined }
  }
}

// The projections the Analysis section loads: the manifest's `umap` or
// `tsne` file, else the first standard path that exists. The CSVs are read
// whole, so HEAD shows whether they can be fetched without downloading them.
async function checkXeniumEmbeddings(
  baseUrl: string,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const checks: DatasetDiagnosticCheck[] = []

  for (const kind of ['umap', 'tsne'] as const) {
    const id = `${kind}-projection`
    const label = `${analysisEmbeddingLabel(kind)} projection`

    if (datasetFileAbsent(baseUrl, kind)) {
      checks.push(declaredAbsentCheck({ id, label, path: baseUrl }))
      continue
    }

    const named = xeniumManifestFileFor(baseUrl, kind)
    const paths =
      named === undefined
        ? EMBEDDING_CANDIDATES.filter((candidate) => candidate.kind === kind).map(
            (candidate) => candidate.path,
          )
        : [named.url]

    checks.push(
      await checkFirstFile(baseUrl, { id, label }, paths, options, checkHeadFile),
    )
  }

  return checks
}

type FileCheck = (
  baseUrl: string,
  file: { readonly id: string; readonly label: string; readonly path: string },
  required: boolean,
  options: DatasetDiagnosticsOptions,
) => Promise<DatasetDiagnosticCheck>

// The first of `paths` that `checkFile` can read, as the viewer loads the
// first that exists. When none can, the first path's failure, naming the
// others. Optional.
async function checkFirstFile(
  baseUrl: string,
  file: { readonly id: string; readonly label: string },
  paths: readonly string[],
  options: DatasetDiagnosticsOptions,
  checkFile: FileCheck,
): Promise<DatasetDiagnosticCheck> {
  const startedAt = Date.now()
  let firstFailure: DatasetDiagnosticCheck | undefined

  for (const path of paths) {
    const check = await checkFile(baseUrl, { ...file, path }, false, options)

    if (check.status === 'pass') {
      return check
    }

    firstFailure ??= check
  }

  return diagnosticCheck({
    id: file.id,
    label: file.label,
    url: firstFailure?.url ?? baseUrl,
    required: false,
    status: 'warning',
    message:
      paths.length > 1
        ? `${firstFailure?.message ?? 'Not found'}; ${paths.slice(1).join(', ')} also could not be read`
        : (firstFailure?.message ?? 'Not found'),
    startedAt,
  })
}

// The image the viewer opens (loadMorphologyImage): the manifest's, else the
// first image experiment.xenium names that can be read. Paths the folder
// listing leaves out fail their Range probe without a request, as the viewer
// skips them.
async function checkXeniumMorphologyImage(
  baseUrl: string,
  experiment: unknown,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  const id = 'morphology'
  const label = 'Morphology image'
  const startedAt = Date.now()
  const named = xeniumManifestFileFor(baseUrl, 'morphology')

  if (xeniumMorphologyAbsent(baseUrl)) {
    return declaredAbsentCheck({ id, label, path: baseUrl })
  }
  const candidates =
    named !== undefined
      ? [named.url]
      : experiment === undefined
        ? []
        : morphologyImagePathsFromExperiment(experiment)

  if (candidates.length === 0) {
    const experimentFile = datasetFileLabelFor(baseUrl, 'experiment')

    return diagnosticCheck({
      id,
      label,
      url: datasetFileUrlFor(baseUrl, 'experiment'),
      required: false,
      status: 'warning',
      message:
        experiment === undefined
          ? `${experimentFile} could not be read, so the viewer has no image path.`
          : `${experimentFile} names no OME-TIFF morphology image.`,
      startedAt,
    })
  }

  const failures: { readonly path: string; readonly check: DatasetDiagnosticCheck }[] = []

  for (const path of candidates) {
    const check = await checkRangeFile(baseUrl, { id, label, path }, false, options)

    if (check.status !== 'pass') {
      failures.push({ path, check })
      continue
    }

    const firstFailure = failures[0]

    return firstFailure === undefined
      ? check
      : diagnosticCheck({
          id,
          label,
          url: check.url,
          required: false,
          status: 'warning',
          message: `Byte-range readable. The viewer opens this image because ${failures
            .map((failure) => failure.path)
            .join(', ')}, named first in ${datasetFileLabelFor(
            baseUrl,
            'experiment',
          )}, could not be read: ${firstFailure.check.message}`,
          startedAt,
        })
  }

  // The viewer reports the preferred image's failure.
  const [first, ...rest] = failures

  return diagnosticCheck({
    id,
    label,
    url: first?.check.url ?? baseUrl,
    required: false,
    status: 'warning',
    message:
      rest.length === 0
        ? (first?.check.message ?? 'Not found')
        : `${first?.check.message ?? 'Not found'}; ${rest
            .map((failure) => failure.path)
            .join(', ')} also could not be read`,
    startedAt,
  })
}

const ATERA_RANGE_FILES: readonly {
  readonly role: Exclude<AteraFileRole, 'experiment'>
  readonly label: string
  readonly required: boolean
}[] = [
  { role: 'cellFeatureMatrix', label: 'Cell-feature matrix', required: true },
  { role: 'cscCellFeatureMatrix', label: 'CSC cell-feature matrix', required: true },
  { role: 'cells', label: 'Cell segmentation', required: true },
  // Only the Transcripts section reads these.
  { role: 'binnedTranscripts', label: 'Binned transcripts', required: false },
  { role: 'transcripts', label: 'Transcripts', required: false },
]

// File locations follow the viewer: the dataset manifest, then
// experiment.spatial's `explorer_files`, then the standard names.
async function runAteraDiagnostics(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'atera' }>,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const manifestFiles =
    detection.manifest?.platform === 'atera' ? detection.manifest.files : {}
  const fileUrl = (role: AteraFileRole, experiment: AteraExperiment | null): string =>
    manifestFiles[role]?.url ??
    datasetFileUrl(
      detection.baseUrl,
      experiment?.files[role] ?? ATERA_FILE_DEFAULTS[role],
    )
  const experimentUrl = fileUrl('experiment', null)
  const checks: DatasetDiagnosticCheck[] = []
  const absent = (key: DatasetManifestAbsentFile) =>
    manifestFileAbsent(detection.manifest, key)
  // Read as one that names no files where the manifest declares it absent,
  // as the reader does.
  const experimentCheck = absent('experiment')
    ? {
        check: declaredAbsentCheck({
          id: 'experiment-manifest',
          label: 'Experiment manifest',
          path: experimentUrl,
        }),
        experiment: null,
      }
    : await checkAteraExperiment(experimentUrl, detection.manifest !== undefined, options)
  const { experiment } = experimentCheck
  checks.push(experimentCheck.check)

  for (const file of ATERA_RANGE_FILES) {
    checks.push(
      (file.role === 'transcripts' || file.role === 'binnedTranscripts') &&
        absent(file.role)
        ? declaredAbsentCheck({
            id: file.role,
            label: file.label,
            path: fileUrl(file.role, experiment),
          })
        : await checkDirectRangeFile(
            fileUrl(file.role, experiment),
            file.role,
            file.label,
            file.required,
            options,
          ),
    )
  }

  const morphologyUrl =
    manifestFiles.morphology?.url ??
    (experiment?.morphologyPath === undefined
      ? undefined
      : datasetFileUrl(detection.baseUrl, experiment.morphologyPath))

  if (manifestFiles.morphology === undefined && absent('morphology')) {
    checks.push(
      declaredAbsentCheck({
        id: 'morphology',
        label: 'Morphology image',
        path: detection.baseUrl,
      }),
    )
  } else if (morphologyUrl !== undefined) {
    checks.push(
      await checkDirectRangeFile(
        morphologyUrl,
        'morphology',
        'Morphology image',
        false,
        options,
      ),
    )
  }

  return checks
}

// experiment.spatial, and the run it describes when it can be read.
async function checkAteraExperiment(
  experimentUrl: string,
  hasDatasetManifest: boolean,
  options: DatasetDiagnosticsOptions,
): Promise<{
  readonly check: DatasetDiagnosticCheck
  readonly experiment: AteraExperiment | null
}> {
  const startedAt = Date.now()

  try {
    const response = await getForCheck(experimentUrl, 'Experiment manifest', options)

    // With a dataset manifest the run's files are named there, and the
    // reader reads a missing experiment.spatial as one that names none.
    if (hasDatasetManifest && (response.status === 404 || response.status === 403)) {
      discardBody(response)
      return {
        check: diagnosticCheck({
          id: 'experiment-manifest',
          label: 'Experiment manifest',
          url: experimentUrl,
          required: false,
          status: 'warning',
          message: `HTTP ${response.status}; the dataset manifest names the run's files`,
          startedAt,
        }),
        experiment: null,
      }
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const experiment = parseAteraExperiment(await response.json())
    return {
      check: diagnosticCheck({
        id: 'experiment-manifest',
        label: 'Experiment manifest',
        url: experimentUrl,
        required: true,
        status: 'pass',
        message:
          [
            experiment.panelName,
            experiment.cellCount === undefined
              ? undefined
              : `${experiment.cellCount.toLocaleString()} cells`,
            experiment.micrometersPerPixel === undefined
              ? undefined
              : `${experiment.micrometersPerPixel} µm/px`,
          ]
            .filter((part) => part !== undefined)
            .join('; ') || 'Readable',
        startedAt,
      }),
      experiment,
    }
  } catch (cause) {
    return {
      check: diagnosticCheck({
        id: 'experiment-manifest',
        label: 'Experiment manifest',
        url: experimentUrl,
        required: true,
        status: 'fail',
        message: errorMessage(cause),
        startedAt,
      }),
      experiment: null,
    }
  }
}

async function runSpatialDataDiagnostics(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'spatialdata' }>,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const url = detection.spatialDataUrl
  const startedAt = Date.now()
  let store: SpatialDataStore
  let zip: ZippedZarrStore | undefined
  let catalog: SpatialDataCatalog
  let view: SpatialDataView

  try {
    const opened = await openSpatialDataStore(url, {
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    })
    store = opened.store
    zip = opened.zip
    catalog = await readSpatialDataCatalog(store, opened.zarrFormat)
    // The coordinate system and image the viewer loads, so the checks cover
    // the elements on screen.
    view = selectSpatialDataView(catalog, spatialDataSelectionFor(detection.baseUrl))
  } catch (cause) {
    return [
      diagnosticCheck({
        id: 'spatialdata-metadata',
        label: 'SpatialData metadata',
        url,
        required: true,
        status: 'fail',
        message: errorMessage(cause),
        startedAt,
      }),
    ]
  }

  const checks: DatasetDiagnosticCheck[] = [
    diagnosticCheck({
      id: 'spatialdata-metadata',
      label: 'SpatialData metadata',
      url,
      required: true,
      status: 'pass',
      message: `${
        zip === undefined
          ? ''
          : `Zip with ${zip.fileCount.toLocaleString()} files${zip.root === '' ? '' : ` under ${zip.root}`}. `
      }Coordinate system ${view.coordinateSystem}; image ${
        view.image?.element.name ?? 'none'
      }; table ${view.table?.name ?? 'none'}`,
      startedAt,
    }),
  ]
  // A zip lists every file, so chunks are checked against its directory
  // instead of with a request each, and every chunk is checked. An Icechunk
  // repository keeps chunks where its manifests say, not at their keys, so
  // fewer are read through its store.
  const icechunk = zip === undefined && isIcechunkUrl(url)
  const probe: ChunkProber =
    zip !== undefined
      ? (targets) => Promise.resolve(zipChunkProbes(zip, targets))
      : icechunk
        ? (targets) => storeChunkProbes(store, targets)
        : (targets) => probeChunks(url, targets, options)
  const everyChunk = zip !== undefined
  // Over HTTP, a host that lists the store's folders has every table chunk
  // checked against them.
  const list =
    zip === undefined && !icechunk
      ? folderListingChunkLister(createZarrFolderLister(url, options.fetcher))
      : null
  const maxTableChunks = everyChunk
    ? Infinity
    : icechunk
      ? SPATIALDATA_MAX_STORE_CHECKED_CHUNKS
      : SPATIALDATA_MAX_CHECKED_CHUNKS

  if (view.table === undefined) {
    checks.push(
      diagnosticCheck({
        id: 'spatialdata-table',
        label: 'SpatialData table',
        url,
        required: false,
        status: 'warning',
        message: 'No AnnData table; cells, genes, and annotations are unavailable.',
        startedAt: Date.now(),
      }),
    )
  }

  if (view.table !== undefined) {
    checks.push(
      await checkSpatialDataTableChunks(url, store, catalog, view, probe, {
        maxChunks: maxTableChunks,
        list,
      }),
    )
  }

  if (view.image !== undefined) {
    checks.push(
      await checkSpatialDataRasterChunks(url, store, view.image.element, probe, {
        everyChunk,
        list,
      }),
    )
  }

  // Outlines of a labels region are traced from its chunks.
  for (const entry of view.regionLabels) {
    checks.push(
      await checkSpatialDataRasterChunks(url, store, entry.element, probe, {
        everyChunk,
        list,
      }),
    )
  }

  const checkShapes = async (element: SpatialDataElement, required: boolean) => {
    const file = {
      id: `spatialdata-shapes-${element.name}`,
      label: `SpatialData shapes ${element.name}`,
      path: `${element.path}/shapes.parquet`,
    }

    return zip === undefined
      ? checkRangeFile(url, file, required, options)
      : checkZipParquetFile(url, zip, file, required)
  }

  for (const entry of view.regionShapes) {
    checks.push(await checkShapes(entry.element, true))
  }

  // Region circles (for example Xenium cell_circles) are drawn as the first
  // polygon companion (cell_boundaries) instead. Region polygons are drawn
  // themselves, so the companion is optional.
  const companion =
    view.regionShapes.length > 0 ? view.boundaryCandidates[0]?.element : undefined

  if (companion !== undefined) {
    checks.push(await checkShapes(companion, false))
  }

  // The nucleus layer is optional.
  const nuclei = view.nucleusCandidates[0]?.element

  if (nuclei !== undefined) {
    checks.push(await checkShapes(nuclei, false))
  }

  // Nucleus labels are the nucleus layer when there are no nucleus shapes.
  const nucleusLabels =
    nuclei === undefined ? view.nucleusLabelCandidates[0]?.element : undefined

  if (nucleusLabels !== undefined) {
    checks.push(
      await checkSpatialDataRasterChunks(url, store, nucleusLabels, probe, {
        everyChunk,
        list,
      }),
    )
  }

  return checks
}

const SPATIALDATA_MAX_CHECKED_CHUNKS = 2_000
// Chunks read whole through an Icechunk repository's store.
const SPATIALDATA_MAX_STORE_CHECKED_CHUNKS = 200
const SPATIALDATA_CHUNK_CHECK_CONCURRENCY = 8

interface ChunkProbe {
  readonly key: string
  // HTTP status, a failed request, or not in the host's folder listing.
  readonly status: number | 'error' | 'unlisted'
  readonly stringArray: boolean
}

interface ChunkTarget {
  readonly key: string
  readonly stringArray: boolean
}

type ChunkProber = (targets: readonly ChunkTarget[]) => Promise<readonly ChunkProbe[]>
// Which chunks a host's folder listings hold, or null when it lists none of
// their folders, or more folders than a check may list.
type ChunkLister = (
  targets: readonly ChunkTarget[],
) => Promise<readonly ChunkProbe[] | null>

// Missing rather than unreadable: absent from a zip or a listing, or a 404.
function chunkMissing(probe: ChunkProbe): boolean {
  return probe.status === 404 || probe.status === 'unlisted'
}

// A requested chunk's answer over its listing, except a 403 for a chunk the
// listing lacks: a bucket that refuses keys it does not hold (as Sanger's
// do) answers so for a missing chunk.
function listedOrRead(listed: ChunkProbe, read: ChunkProbe | undefined): ChunkProbe {
  return read === undefined || (read.status === 403 && listed.status === 'unlisted')
    ? listed
    : read
}

// Zarr reads absent chunks as fill values, so an interrupted upload loads
// without errors but with empty columns. Each table chunk is probed to find
// them, up to `maxChunks`: those of string arrays first, since the viewer
// cannot read a table with one of them missing, then the numeric arrays'.
async function checkSpatialDataTableChunks(
  url: string,
  store: SpatialDataStore,
  catalog: SpatialDataCatalog,
  view: SpatialDataView,
  probe: ChunkProber,
  options: { readonly maxChunks: number; readonly list?: ChunkLister | null },
): Promise<DatasetDiagnosticCheck> {
  const { maxChunks } = options
  const startedAt = Date.now()
  const tablePath = view.table?.path ?? ''
  const arrays: {
    readonly path: string
    readonly metadata: Record<string, unknown>
    readonly stringArray: boolean
  }[] = []

  for (const node of catalog.nodes) {
    if (node.kind !== 'array' || !node.path.startsWith(`${tablePath}/`)) {
      continue
    }

    const metadata = await readZarrArrayMetadata(store, node.path)

    if (metadata !== null) {
      arrays.push({
        path: node.path,
        metadata,
        stringArray: isStringArrayMetadata(metadata),
      })
    }
  }

  const ordered = [
    ...arrays.filter((array) => array.stringArray),
    ...arrays.filter((array) => !array.stringArray),
  ]
  const total = ordered.reduce((sum, array) => sum + zarrChunkCount(array.metadata), 0)
  const checked = sampleTableChunks(ordered, maxChunks)
  // A host that lists the arrays' folders shows every chunk that is there;
  // the sample is still requested, since a listed chunk can be unreadable
  // (a bucket answers 403 for one uploaded but not yet public).
  const listed =
    options.list == null ? null : await options.list(sampleTableChunks(ordered, Infinity))
  const read = await probe(checked)
  const readByKey = new Map(read.map((chunk) => [chunk.key, chunk]))
  const probes =
    listed === null
      ? read
      : listed.map((chunk) => listedOrRead(chunk, readByKey.get(chunk.key)))
  const failed = probes.filter((probe) => probe.status !== 200 && probe.status !== 206)
  const blocking = failed.filter((probe) => !chunkMissing(probe) || probe.stringArray)
  const scope =
    listed !== null && checked.length < total
      ? `${total.toLocaleString()} listed (${checked.length.toLocaleString()} of them requested)`
      : checked.length < total
        ? `${checked.length.toLocaleString()} sampled of ${total.toLocaleString()}`
        : checked.length.toLocaleString()

  return diagnosticCheck({
    id: 'spatialdata-table-chunks',
    label: `SpatialData table ${view.table?.name ?? ''} chunks`,
    url: datasetFileUrl(url, tablePath),
    required: true,
    status: failed.length === 0 ? 'pass' : blocking.length > 0 ? 'fail' : 'warning',
    message:
      failed.length === 0
        ? `All ${scope} table chunks readable`
        : `${failed.length.toLocaleString()} of ${scope} table chunks missing or unreadable: ${describeChunkProbes(failed)}${
            blocking.length === 0
              ? '. Numeric chunks read as fill values; this is only expected when the writer skipped empty chunks.'
              : ''
          }`,
    startedAt,
  })
}

// Every chunk when there are at most `maxChunks`. Otherwise the first and last
// chunk of every array, then the string arrays' other chunks, then the rest
// spread evenly over the numeric arrays' other chunks, so a missing run of
// chunks shows wherever an upload stopped (string arrays first, as above).
function sampleTableChunks(
  arrays: readonly {
    readonly path: string
    readonly metadata: Record<string, unknown>
    readonly stringArray: boolean
  }[],
  maxChunks: number,
): ChunkTarget[] {
  const counts = arrays.map((array) => zarrChunkCount(array.metadata))
  const total = counts.reduce((sum, count) => sum + count, 0)
  const picked = arrays.map((): number[] => [])

  if (total <= maxChunks) {
    counts.forEach((count, index) => {
      picked[index] = Array.from({ length: count }, (_unused, flat) => flat)
    })
  } else {
    let left = maxChunks
    const pick = (index: number, flat: number) => {
      const places = picked[index]
      if (left <= 0 || places === undefined || places.includes(flat)) return
      places.push(flat)
      left -= 1
    }

    counts.forEach((count, index) => {
      if (count > 0) pick(index, 0)
      if (count > 1) pick(index, count - 1)
    })
    arrays.forEach((array, index) => {
      const count = counts[index] ?? 0
      for (let flat = 1; array.stringArray && flat < count - 1 && left > 0; flat += 1) {
        pick(index, flat)
      }
    })

    // Between each numeric array's first and last chunk, in proportion to
    // its chunks, at even steps.
    const inner = counts.map((count, index) =>
      arrays[index]?.stringArray === true ? 0 : Math.max(0, count - 2),
    )
    const innerTotal = inner.reduce((sum, count) => sum + count, 0)
    const share = left

    inner.forEach((count, index) => {
      const taken = innerTotal === 0 ? 0 : Math.floor((share * count) / innerTotal)
      for (let step = 0; step < taken; step += 1) {
        pick(index, 1 + Math.floor(((step + 0.5) * count) / taken))
      }
    })
  }

  return arrays.flatMap(({ path, metadata, stringArray }, index) =>
    zarrChunkKeysAt(
      metadata,
      [...(picked[index] ?? [])].sort((a, b) => a - b),
    ).map((chunkKey) => ({ key: `${path}/${chunkKey}`, stringArray })),
  )
}

// The first chunk of an image's or labels element's coarsest level, or with
// `everyChunk` (a zip, checked against its directory) every chunk of every
// level. A host that lists the levels' folders (`list`) has every chunk of
// every level checked against the listings, or of the coarsest level when
// the finer ones have too many folders, and the first chunk requested.
async function checkSpatialDataRasterChunks(
  url: string,
  store: SpatialDataStore,
  element: SpatialDataElement,
  probe: ChunkProber,
  options: { readonly everyChunk: boolean; readonly list?: ChunkLister | null },
): Promise<DatasetDiagnosticCheck> {
  const startedAt = Date.now()
  const isImage = element.kind === 'images'
  const multiscales =
    element.attrs.multiscales ?? recordValue(element.attrs.ome)?.multiscales
  const datasets = Array.isArray(multiscales)
    ? recordValue(multiscales[0])?.datasets
    : undefined
  const levelPaths = (Array.isArray(datasets) ? datasets : [])
    .map((dataset) => recordValue(dataset)?.path)
    .filter((path): path is string => typeof path === 'string')
    .map((path) => `${element.path}/${path}`)
  const targetsAt = async (levels: readonly string[], every: boolean) => {
    const targets: ChunkTarget[] = []

    for (const levelPath of levels) {
      const metadata = await readZarrArrayMetadata(store, levelPath)
      const chunkKeys =
        metadata === null ? [] : zarrChunkKeys(metadata, every ? {} : { limit: 1 })

      for (const chunkKey of chunkKeys) {
        targets.push({ key: `${levelPath}/${chunkKey}`, stringArray: false })
      }
    }

    return targets
  }
  const coarsest = levelPaths.slice(-1)
  const firstTargets = await targetsAt(coarsest, false)
  const id = isImage ? 'spatialdata-image-chunk' : `spatialdata-labels-${element.name}`
  const label = `SpatialData ${isImage ? 'image' : 'labels'} ${element.name}`
  const firstTarget = firstTargets[0]

  if (firstTarget === undefined) {
    return diagnosticCheck({
      id,
      label,
      url,
      required: false,
      status: 'warning',
      message: `${isImage ? 'Image' : 'Labels'} multiscale metadata could not be read.`,
      startedAt,
    })
  }

  let listed: {
    readonly levels: readonly string[]
    readonly targets: ChunkTarget[]
  } | null = null
  let probes: readonly ChunkProbe[] | null = null

  if (options.everyChunk) {
    listed = { levels: levelPaths, targets: await targetsAt(levelPaths, true) }
    probes = await probe(listed.targets)
  } else if (options.list != null) {
    for (const levels of levelPaths.length > 1 ? [levelPaths, coarsest] : [coarsest]) {
      const targets = await targetsAt(levels, true)
      const present = await options.list(targets)

      if (present !== null) {
        // The first chunk is requested too: a listed chunk can be unreadable.
        const [read] = await probe([firstTarget])
        listed = { levels, targets }
        probes = present.map((chunk) =>
          listedOrRead(
            chunk,
            read !== undefined && chunk.key === read.key ? read : undefined,
          ),
        )
        break
      }
    }
  }

  if (listed === null || probes === null) {
    const read = await probe(firstTargets)
    const failed = read.filter((chunk) => chunk.status !== 200 && chunk.status !== 206)

    return diagnosticCheck({
      id,
      label,
      url: datasetFileUrl(url, firstTarget.key),
      required: false,
      status:
        failed.length === 0 ? 'pass' : failed.every(chunkMissing) ? 'warning' : 'fail',
      message:
        failed.length === 0
          ? 'Coarsest level chunk readable'
          : `Coarsest level chunk ${describeChunkProbes(failed)}`,
      startedAt,
    })
  }

  const failed = probes.filter((chunk) => chunk.status !== 200 && chunk.status !== 206)
  const status =
    failed.length === 0 ? 'pass' : failed.every(chunkMissing) ? 'warning' : 'fail'
  // Writers such as zarr-python 3 skip chunks that hold only the fill value,
  // so finer levels of an image often lack the chunks over empty background.
  // That is only expected when the coarsest level, which covers the same
  // area, is complete.
  const coarsestPrefix = `${coarsest[0] ?? ''}/`
  const coarsestComplete = failed.every((chunk) => !chunk.key.startsWith(coarsestPrefix))
  const { levels, targets } = listed
  const levelScope =
    levels.length === levelPaths.length
      ? `${levels.length.toLocaleString()} level${levels.length === 1 ? '' : 's'}`
      : `the coarsest of ${levelPaths.length.toLocaleString()} levels`
  const scope = `${targets.length.toLocaleString()} chunks in ${levelScope}`
  const where = options.everyChunk ? 'in the zip' : 'listed'

  return diagnosticCheck({
    id,
    label,
    url: datasetFileUrl(url, element.path),
    required: false,
    status: status === 'warning' && coarsestComplete ? 'pass' : status,
    message:
      failed.length === 0
        ? `All ${scope} ${where}${options.everyChunk ? '' : ', the first readable'}`
        : status === 'warning' && coarsestComplete
          ? `${(targets.length - failed.length).toLocaleString()} of ${scope} ${where}. The other ${failed.length.toLocaleString()}, all in finer levels, read as empty, as when the writer skips empty chunks: ${describeChunkProbes(failed)}`
          : `${failed.length.toLocaleString()} of ${scope} ${options.everyChunk ? 'missing from the zip' : 'missing or unreadable'}: ${describeChunkProbes(failed)}`,
    startedAt,
  })
}

// Folders a check may list, at one request per folder of up to 20,000 names
// (MAX_S3_LISTING_PAGES pages), before it samples instead.
const SPATIALDATA_MAX_LISTED_FOLDERS = 400

// Chunks checked against the folder listings of a host that lists its
// folders (an S3 bucket that allows ListObjectsV2, or index pages), a
// request per folder: every chunk of a table, where a HEAD each would be too
// many. A folder is listed once for all checks.
function folderListingChunkLister(lister: ZarrFolderLister): ChunkLister {
  const listings = new Map<string, Promise<ReadonlySet<string> | null>>()
  const namesIn = (folder: string) => {
    let names = listings.get(folder)

    if (names === undefined) {
      names = lister.list(folder).then(
        (entries) =>
          entries === null || entries.truncated === true
            ? null
            : new Set(entries.files.map((file) => file.name)),
        () => null,
      )
      listings.set(folder, names)
    }

    return names
  }
  const split = (key: string) => {
    const slash = key.lastIndexOf('/')
    return slash < 0
      ? { folder: '', name: key }
      : { folder: key.slice(0, slash), name: key.slice(slash + 1) }
  }

  return async (targets) => {
    const folders = [...new Set(targets.map((target) => split(target.key).folder))]

    if (folders.length > SPATIALDATA_MAX_LISTED_FOLDERS) {
      return null
    }

    const names = new Map<string, ReadonlySet<string> | null>()
    let next = 0
    const worker = async () => {
      while (next < folders.length) {
        const folder = folders[next] ?? ''
        next += 1
        names.set(folder, await namesIn(folder))
      }
    }

    await Promise.all(
      Array.from({ length: SPATIALDATA_CHUNK_CHECK_CONCURRENCY }, () => worker()),
    )

    if ([...names.values()].some((listed) => listed === null)) {
      return null
    }

    return targets.map((target) => {
      const { folder, name } = split(target.key)
      return {
        ...target,
        status: names.get(folder)?.has(name) === true ? 200 : 'unlisted',
      }
    })
  }
}

function zipChunkProbes(
  zip: ZippedZarrStore,
  targets: readonly ChunkTarget[],
): readonly ChunkProbe[] {
  return targets.map((target) => ({
    ...target,
    status: zip.entry(target.key) === undefined ? 404 : 200,
  }))
}

// A Parquet file inside a zip: present, and for a stored entry, its footer
// readable by range. A compressed entry is read whole when it is loaded.
async function checkZipParquetFile(
  url: string,
  zip: ZippedZarrStore,
  file: { readonly id: string; readonly label: string; readonly path: string },
  required: boolean,
): Promise<DatasetDiagnosticCheck> {
  const startedAt = Date.now()
  const fileUrl = datasetFileUrl(url, file.path)
  const entry = zip.entry(file.path)
  const check = (ok: boolean, message: string) =>
    diagnosticCheck({
      id: file.id,
      label: file.label,
      url: fileUrl,
      required,
      status: ok ? 'pass' : required ? 'fail' : 'warning',
      message,
      startedAt,
    })

  if (entry === undefined) {
    return check(false, `${file.path} is missing from the zip`)
  }

  if (entry.compressed) {
    return check(
      true,
      `In the zip, compressed: read whole (${(entry.size / (1024 * 1024)).toFixed(1)} MB) when loaded`,
    )
  }

  try {
    const footer = await zip.file(file.path)?.slice(entry.size - 4, entry.size)
    const magic = footer === undefined ? '' : new TextDecoder().decode(footer)

    return magic === 'PAR1'
      ? check(true, 'In the zip, stored: byte-range readable')
      : check(false, `${file.path} in the zip is not a Parquet file`)
  } catch (cause) {
    return check(false, errorMessage(cause))
  }
}

async function probeChunks(
  url: string,
  targets: readonly ChunkTarget[],
  options: DatasetDiagnosticsOptions,
): Promise<readonly ChunkProbe[]> {
  const results: ChunkProbe[] = new Array<ChunkProbe>(targets.length)
  let next = 0

  const worker = async () => {
    while (next < targets.length) {
      const index = next
      next += 1
      const target = targets[index]

      if (target === undefined) {
        continue
      }

      try {
        const response = await fetchHead(
          options.fetcher ?? datasetFetch,
          datasetFileUrl(url, target.key),
          options.signal === undefined ? {} : { signal: options.signal },
        )
        results[index] = { ...target, status: response.status }
      } catch {
        results[index] = { ...target, status: 'error' }
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(SPATIALDATA_CHUNK_CHECK_CONCURRENCY, targets.length) },
      worker,
    ),
  )
  return results
}

// Chunks read through a store that does not keep them at their keys (an
// Icechunk repository): an absent numeric chunk reads as nothing, an absent
// string-array chunk throws, as for the viewer.
async function storeChunkProbes(
  store: SpatialDataStore,
  targets: readonly ChunkTarget[],
): Promise<readonly ChunkProbe[]> {
  const results: ChunkProbe[] = []

  for (const target of targets) {
    try {
      const bytes = await store.get(`/${target.key}`)
      results.push({ ...target, status: bytes === undefined ? 404 : 200 })
    } catch (cause) {
      results.push({
        ...target,
        status:
          cause instanceof Error && cause.name === 'ZarrChunkUnavailableError'
            ? 404
            : 'error',
      })
    }
  }

  return results
}

function describeChunkProbes(probes: readonly ChunkProbe[]): string {
  const shown = probes
    .slice(0, 4)
    .map((probe) =>
      probe.status === 'error'
        ? `${probe.key} (request failed)`
        : probe.status === 'unlisted'
          ? `${probe.key} (not in the listing)`
          : `${probe.key} (HTTP ${probe.status})`,
    )
    .join(', ')

  return probes.length > 4
    ? `${shown}, and ${(probes.length - 4).toLocaleString()} more`
    : shown
}

async function readZarrArrayMetadata(
  store: SpatialDataStore,
  path: string,
): Promise<Record<string, unknown> | null> {
  for (const key of [`/${path}/.zarray`, `/${path}/zarr.json`] as const) {
    const bytes = await store.get(key)

    if (bytes !== undefined) {
      return recordValue(JSON.parse(new TextDecoder().decode(bytes)))
    }
  }

  return null
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

// Standard Visium files are read whole, so no Range support is needed. The
// matrix and images are checked with HEAD to avoid downloading them.
async function runVisiumDiagnostics(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'visium' }>,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const { baseUrl, files } = detection
  const checks: DatasetDiagnosticCheck[] = [
    await checkReadableFile(
      baseUrl,
      {
        id: 'visium-positions',
        label: 'Visium tissue positions',
        path: files.tissuePositions,
      },
      true,
      options,
    ),
    await checkReadableFile(
      baseUrl,
      {
        id: 'visium-scalefactors',
        label: 'Visium scale factors',
        path: files.scalefactors,
      },
      true,
      options,
    ),
    await checkHeadFile(
      baseUrl,
      {
        id: 'visium-matrix',
        label:
          files.filteredMatrixMex === undefined
            ? 'Visium filtered matrix'
            : 'Visium filtered matrix (MEX)',
        path: files.filteredMatrix,
      },
      true,
      options,
      VISIUM_MATRIX_MAX_BYTES,
    ),
  ]

  if (files.filteredMatrixMex !== undefined) {
    checks.push(
      await checkHeadFile(
        baseUrl,
        {
          id: 'visium-matrix-barcodes',
          label: 'Visium matrix barcodes',
          path: files.filteredMatrixMex.barcodes,
        },
        true,
        options,
      ),
      await checkHeadFile(
        baseUrl,
        {
          id: 'visium-matrix-features',
          label: 'Visium matrix features',
          path: files.filteredMatrixMex.features,
        },
        true,
        options,
      ),
    )
  }
  const images = [
    {
      id: 'visium-tissue-hires',
      label: 'Visium high-res tissue image',
      path: files.hiresImage,
      role: 'hiresImage',
    },
    {
      id: 'visium-tissue-lowres',
      label: 'Visium low-res tissue image',
      path: files.lowresImage,
      role: 'lowresImage',
    },
  ] as const

  const absent = (key: DatasetManifestAbsentFile) =>
    manifestFileAbsent(detection.manifest, key)

  for (const image of images) {
    checks.push(
      image.path === undefined && absent(image.role)
        ? declaredAbsentCheck({ ...image, path: baseUrl })
        : image.path === undefined
          ? diagnosticCheck({
              id: image.id,
              label: image.label,
              url: baseUrl,
              required: false,
              status: 'warning',
              message: 'Not found',
              startedAt: Date.now(),
            })
          : await checkHeadFile(baseUrl, { ...image, path: image.path }, false, options),
    )
  }

  // A full-resolution image a manifest names is read by range, as the
  // viewer reads its tiles.
  if (files.fullresImage !== undefined) {
    checks.push(
      await checkDirectRangeFile(
        datasetFileUrl(baseUrl, files.fullresImage),
        'visium-tissue-fullres',
        'Visium full-resolution image',
        false,
        options,
      ),
    )
  }

  // The viewer reads the first candidate that answers (readAnalysisFiles).
  for (const key of ['clusters', 'umap'] as const) {
    const named = files.analysis?.[key]
    const file = {
      id: `visium-${key}`,
      label:
        key === 'clusters' ? 'Visium graph-based clusters' : 'Visium UMAP projection',
    }

    checks.push(
      absent(key)
        ? declaredAbsentCheck({ ...file, path: baseUrl })
        : await checkFirstFile(
            baseUrl,
            file,
            named === undefined ? VISIUM_ANALYSIS_FILE_CANDIDATES[key] : [named],
            options,
            checkReadableFile,
          ),
    )
  }

  return checks
}

// HEAD, reporting the size; fails a file over `maxBytes`.
// MERSCOPE tables, boundaries and transcripts are read whole, so they need
// no Range support; HEAD checks avoid downloading them. The .vzg is read by
// range. The raw mosaics are listed when present, as the viewer does not
// read them yet.
async function runMerscopeDiagnostics(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'merscope' }>,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const { baseUrl, files } = detection
  const absent = (key: DatasetManifestAbsentFile) =>
    manifestFileAbsent(detection.manifest, key)
  const [counts, metadata, boundaries, transcripts, vzg, mosaics] = await Promise.all([
    checkHeadFile(
      baseUrl,
      {
        id: 'merscope-cell-by-gene',
        label: 'MERSCOPE cell-by-gene counts',
        path: files.cellByGene,
      },
      true,
      options,
      MERSCOPE_CSV_MAX_BYTES,
    ),
    checkHeadFile(
      baseUrl,
      {
        id: 'merscope-cell-metadata',
        label: 'MERSCOPE cell metadata',
        path: files.cellMetadata,
      },
      true,
      options,
      MERSCOPE_CSV_MAX_BYTES,
    ),
    files.cellBoundaries === undefined && absent('cellBoundaries')
      ? declaredAbsentCheck({
          id: 'merscope-cell-boundaries',
          label: 'MERSCOPE cell boundaries',
          path: baseUrl,
        })
      : files.cellBoundaries === undefined
        ? Promise.resolve(
            diagnosticCheck({
              id: 'merscope-cell-boundaries',
              label: 'MERSCOPE cell boundaries',
              url: baseUrl,
              required: false,
              status: 'warning',
              message: 'Not found',
              startedAt: Date.now(),
            }),
          )
        : checkHeadFile(
            baseUrl,
            {
              id: 'merscope-cell-boundaries',
              label: 'MERSCOPE cell boundaries',
              path: files.cellBoundaries,
            },
            false,
            options,
          ),
    files.detectedTranscripts === undefined && absent('detectedTranscripts')
      ? declaredAbsentCheck({
          id: 'merscope-transcripts',
          label: 'MERSCOPE transcripts',
          path: baseUrl,
        })
      : files.detectedTranscripts === undefined
        ? Promise.resolve(
            diagnosticCheck({
              id: 'merscope-transcripts',
              label: 'MERSCOPE transcripts',
              url: baseUrl,
              required: false,
              status: 'warning',
              message: 'Not found',
              startedAt: Date.now(),
            }),
          )
        : checkHeadFile(
            baseUrl,
            {
              id: 'merscope-transcripts',
              label: 'MERSCOPE transcripts',
              path: files.detectedTranscripts,
            },
            false,
            options,
            MERSCOPE_CSV_MAX_BYTES,
          ),
    files.vzg === undefined && absent('vzg')
      ? declaredAbsentCheck({
          id: 'merscope-vzg',
          label: 'MERSCOPE .vzg images',
          path: baseUrl,
        })
      : files.vzg === undefined
        ? Promise.resolve(
            diagnosticCheck({
              id: 'merscope-vzg',
              label: 'MERSCOPE .vzg images',
              url: baseUrl,
              required: false,
              status: 'warning',
              message: 'Not found; name it in the manifest (files.vzg) to show images',
              startedAt: Date.now(),
            }),
          )
        : checkDirectRangeFile(
            datasetFileUrl(baseUrl, files.vzg),
            'merscope-vzg',
            'MERSCOPE .vzg images',
            false,
            options,
          ),
    checkHeadFile(
      baseUrl,
      {
        id: 'merscope-images',
        label: 'MERSCOPE mosaic images',
        path: 'images/manifest.json',
      },
      false,
      options,
    ),
  ])

  return [
    counts,
    metadata,
    boundaries,
    transcripts,
    vzg,
    ...(mosaics.status === 'pass'
      ? [{ ...mosaics, message: `${mosaics.message}; not shown yet` }]
      : []),
  ]
}

// CosMx flat files are streamed whole, so they need no Range support; HEAD
// checks avoid downloading them. The transcripts are listed when present
// beside the count matrix, as the viewer does not read them yet.
async function runCosmxDiagnostics(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'cosmx' }>,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const { baseUrl, files } = detection
  const optionalFile = (
    id: string,
    label: string,
    path: string | undefined,
  ): Promise<DatasetDiagnosticCheck> =>
    path === undefined
      ? Promise.resolve(
          diagnosticCheck({
            id,
            label,
            url: baseUrl,
            required: false,
            status: 'warning',
            message: 'Not found',
            startedAt: Date.now(),
          }),
        )
      : checkHeadFile(baseUrl, { id, label, path }, false, options)
  const run = cosmxFileFromName(urlFileName(datasetFileUrl(baseUrl, files.exprMat)))
  const transcriptsPath =
    run === null
      ? undefined
      : files.exprMat.replace(
          /[^/]*$/,
          `${run.prefix}${COSMX_TRANSCRIPTS_SUFFIX}${run.gzip ? '.gz' : ''}`,
        )
  const [exprMat, metadata, polygons, fovPositions, transcripts] = await Promise.all([
    checkHeadFile(
      baseUrl,
      { id: 'cosmx-expr-mat', label: 'CosMx count matrix', path: files.exprMat },
      true,
      options,
      COSMX_CSV_MAX_BYTES,
    ),
    checkHeadFile(
      baseUrl,
      { id: 'cosmx-metadata', label: 'CosMx cell metadata', path: files.metadata },
      true,
      options,
      COSMX_CSV_MAX_BYTES,
    ),
    optionalFile('cosmx-polygons', 'CosMx cell polygons', files.polygons),
    optionalFile('cosmx-fov-positions', 'CosMx FOV positions', files.fovPositions),
    transcriptsPath === undefined || /[?#]/.test(files.exprMat)
      ? null
      : checkHeadFile(
          baseUrl,
          { id: 'cosmx-transcripts', label: 'CosMx transcripts', path: transcriptsPath },
          false,
          options,
        ),
  ])

  return [
    exprMat,
    metadata,
    polygons,
    fovPositions,
    ...(transcripts?.status === 'pass'
      ? [{ ...transcripts, message: `${transcripts.message}; not shown yet` }]
      : []),
  ]
}

// A gzip file's inflated size from its trailer (ISIZE, the size modulo 2^32),
// read with a suffix Range request; undefined when the host does not answer it.
async function gzipInflatedSize(
  url: string,
  options: DatasetDiagnosticsOptions,
): Promise<number | undefined> {
  try {
    const response = await (options.fetcher ?? datasetFetch)(url, {
      headers: { Range: 'bytes=-4' },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })

    if (response.status !== 206) {
      discardBody(response)
      return undefined
    }

    const bytes = new Uint8Array(await response.arrayBuffer())
    return bytes.byteLength === 4
      ? new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
      : undefined
  } catch {
    return undefined
  }
}

// An .h5ad file read by range, or, on a host that does not answer Range
// requests, downloaded whole when it is no larger than the reader allows.
async function checkH5adFile(
  url: string,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  const range = await checkDirectRangeFile(url, 'h5ad-file', 'H5AD file', true, options)

  if (range.status === 'pass') {
    return range
  }

  let length: number | null

  try {
    const response = await fetchHead(
      options.fetcher ?? datasetFetch,
      url,
      options.signal === undefined ? {} : { signal: options.signal },
    )

    if (!response.ok) {
      return range
    }

    const declared = Number(response.headers.get('Content-Length'))
    length = Number.isFinite(declared) && declared > 0 ? declared : null
  } catch {
    return range
  }

  if (length !== null && length > H5AD_MAX_FILE_BYTES) {
    return range
  }

  return {
    ...range,
    status: 'warning',
    message: `${range.message} Files up to ${(H5AD_MAX_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB are downloaded whole, so this one ${
      length === null
        ? 'loads if it is no larger'
        : `(${(length / (1024 * 1024)).toFixed(1)} MB) loads`
    }.`,
  }
}

// What detection and the dataset manifest say of an AnnData table, for the
// schema checks.
interface AnnDataTableContext {
  // The obsm key the manifest names for the coordinates.
  readonly coordinateKey: string | undefined
  // The .h5ad file's size from detection's HEAD.
  readonly byteLength: number | undefined
}

// The file check and, once the host answers Range requests, the schema checks:
// they read the schema by range, which on a host without it would download the
// file.
async function checkH5adWithSchema(
  url: string,
  table: AnnDataTableContext,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const file = await checkH5adFile(url, options)

  if (file.status === 'fail') {
    const reference = await checkH5adReference(url, options)

    if (reference === null) {
      return [file]
    }

    return reference.status === 'pass'
      ? [
          {
            ...file,
            status: 'warning',
            message: `${file.message} It is read through its reference instead.`,
          },
          reference,
        ]
      : [file, reference]
  }

  if (file.status !== 'pass') {
    return [file]
  }

  return [
    file,
    ...(await annDataSchemaChecks(url, () =>
      h5adSchemaRows(url, {
        coordinateKey: table.coordinateKey,
        byteLength: table.byteLength,
        h5WorkerFactory: options.h5WorkerFactory,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      }),
    )),
  ]
}

// An .h5ad file the reader cannot read by range, and does not download whole,
// is read through its `.h5ad.json` Kerchunk reference (plan 7). Reading the
// first chunk of `/X` through it is a Range request to the file, so a host
// that sends the bytes but hides Content-Range passes here. Null when there is
// no reference; the schema rows, which read by range, are not run over it.
async function checkH5adReference(
  url: string,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck | null> {
  const startedAt = Date.now()
  const [{ h5adReferenceUrl, openH5adReference }, zarr] = await Promise.all([
    import('../datasets/h5adDataset'),
    import('zarrita'),
  ])
  const referenceUrl = h5adReferenceUrl(url)
  const fetcher = options.fetcher ?? datasetFetch
  const check = (status: 'pass' | 'fail', message: string) =>
    diagnosticCheck({
      id: 'h5ad-reference',
      label: 'H5AD reference',
      url: referenceUrl,
      required: true,
      status,
      message,
      startedAt,
    })

  try {
    const reference = await openH5adReference(
      url,
      options.signal === undefined ? fetcher : fetcherWithSignal(fetcher, options.signal),
    )
    options.signal?.throwIfAborted()

    if (reference === null) {
      return null
    }

    const matrixPath =
      reference.index.nodeKinds.get('X/data') === 'array' ? 'X/data' : 'X'
    const matrix = await zarr.open.v2(zarr.root(reference.store).resolve(matrixPath), {
      kind: 'array',
    })
    await matrix.getChunk(
      matrix.shape.map(() => 0),
      options.signal === undefined ? undefined : { signal: options.signal },
    )

    return check(
      'pass',
      `${reference.index.nodeKinds.size.toLocaleString()} groups and arrays; read the first chunk of /${matrixPath} from the H5AD file`,
    )
  } catch (cause) {
    if (isAbortError(cause)) {
      throw cause
    }

    return check('fail', errorMessage(cause))
  }
}

// The schema rows, as checks of the dataset at `url`. Failing to run them is a
// row of its own, not a failed report.
async function annDataSchemaChecks(
  url: string,
  run: () => Promise<readonly AnnDataDiagnosticRow[]>,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const startedAt = Date.now()

  try {
    return (await run()).map((row) => ({ ...row, url }))
  } catch (cause) {
    if (isAbortError(cause)) {
      throw cause
    }

    return [
      diagnosticCheck({
        id: 'anndata-schema',
        label: 'AnnData schema',
        url,
        required: false,
        status: 'warning',
        message: `Not checked: ${errorMessage(cause)}`,
        startedAt,
      }),
    ]
  }
}

async function checkHeadFile(
  baseUrl: string,
  file: { readonly id: string; readonly label: string; readonly path: string },
  required: boolean,
  options: DatasetDiagnosticsOptions,
  maxBytes?: number,
): Promise<DatasetDiagnosticCheck> {
  const url = datasetFileUrl(baseUrl, file.path)
  const startedAt = Date.now()

  try {
    let response: Response

    try {
      response = await fetchHead(
        options.fetcher ?? datasetFetch,
        url,
        options.signal === undefined ? {} : { signal: options.signal },
      )
    } catch (cause) {
      // A host that hides its error responses (EBI FTP) makes a missing file
      // look like a network failure.
      throw likelyMissingFileError(file.label, url, cause) ?? cause
    }

    noteReadableResponse(url, response.status)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const length = Number(response.headers.get('Content-Length'))
    const size =
      Number.isFinite(length) && length > 0
        ? `${(length / (1024 * 1024)).toFixed(1)} MB`
        : null
    const limit = (maxBytes ?? 0) / (1024 * 1024)
    const overLimit = (message: string) =>
      diagnosticCheck({
        id: file.id,
        label: file.label,
        url,
        required,
        status: required ? 'fail' : 'warning',
        message: `${message} above the ${limit.toFixed(0)} MB browser load limit`,
        startedAt,
      })

    if (maxBytes !== undefined && Number.isFinite(length) && length > maxBytes) {
      return overLimit(`${size ?? ''} is`)
    }

    // The readers check a gzipped file's inflated size, from its trailer.
    const gzipped = maxBytes !== undefined && /\.gz$/i.test(new URL(url).pathname)
    const inflated = gzipped ? await gzipInflatedSize(url, options) : undefined

    if (maxBytes !== undefined && inflated !== undefined && inflated > maxBytes) {
      return overLimit(
        `${size ?? 'The file'} gzipped inflates to ${(inflated / (1024 * 1024)).toFixed(1)} MB,`,
      )
    }

    return diagnosticCheck({
      id: file.id,
      label: file.label,
      url,
      required,
      status: 'pass',
      message:
        size === null
          ? maxBytes === undefined
            ? 'Readable'
            : 'Readable; size unknown, so the limit is checked as it loads'
          : gzipped && inflated === undefined
            ? `Readable (${size} gzipped); the size it inflates to is checked as it loads`
            : `Readable (${size})`,
      startedAt,
    })
  } catch (cause) {
    return diagnosticCheck({
      id: file.id,
      label: file.label,
      url,
      required,
      status: required ? 'fail' : 'warning',
      message: errorMessage(cause),
      startedAt,
    })
  }
}

async function runVisiumHdDiagnostics(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }>,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const checks: DatasetDiagnosticCheck[] = []
  const selectedBin = selectedVisiumHdBin(detection, options.visiumHdBinSizeMicrometers)

  if (selectedBin.status === 'missing') {
    checks.push(
      diagnosticCheck({
        id: `visium-hd-${options.visiumHdBinSizeMicrometers}um-selected-bin`,
        label: `Visium HD ${options.visiumHdBinSizeMicrometers}um selected mode`,
        url: detection.baseUrl,
        required: true,
        status: 'fail',
        message: 'Selected binned output was not detected.',
        startedAt: Date.now(),
      }),
    )
  }

  for (const bin of selectedBin.bins) {
    const suffix = `${bin.binSizeMicrometers}um`

    // 2 µm bins come from the filtered barcodes, checked below.
    if (bin.binSizeMicrometers !== 2) {
      checks.push(
        await checkRangeFile(
          detection.baseUrl,
          {
            id: `visium-hd-${suffix}-positions`,
            label: `Visium HD ${suffix} positions`,
            path: bin.tissuePositionsPath,
          },
          true,
          options,
        ),
      )
    }
    checks.push(
      await checkReadableFile(
        detection.baseUrl,
        {
          id: `visium-hd-${suffix}-scalefactors`,
          label: `Visium HD ${suffix} scalefactors`,
          path: bin.scalefactorsPath,
        },
        true,
        options,
      ),
    )
    checks.push(
      await checkRangeFile(
        detection.baseUrl,
        {
          id: `visium-hd-${suffix}-matrix`,
          label: `Visium HD ${suffix} filtered matrix`,
          path: bin.filteredMatrixH5Path,
        },
        true,
        options,
      ),
    )
    // The gene list (readVisiumHdFeatureGenePanel) and, for 2 µm, the bins
    // themselves (readVisiumHdFilteredMatrixBarcodes) are read whole from
    // these, so HEAD shows whether they can be fetched.
    checks.push(
      await checkHeadFile(
        detection.baseUrl,
        {
          id: `visium-hd-${suffix}-features`,
          label: `Visium HD ${suffix} features`,
          path: `${bin.outputPath}/filtered_feature_bc_matrix/features.tsv.gz`,
        },
        true,
        options,
      ),
    )

    if (bin.binSizeMicrometers === 2) {
      checks.push(
        await checkHeadFile(
          detection.baseUrl,
          {
            id: `visium-hd-${suffix}-barcodes`,
            label: `Visium HD ${suffix} barcodes`,
            path: visiumHdFilteredBarcodesPath(bin.outputPath),
          },
          true,
          options,
        ),
      )
    }

    checks.push(
      ...(await checkVisiumHdTissueImages(detection.baseUrl, bin, suffix, options)),
    )
    // The paths loadDatasetAnalysisEmbeddings searches, the tier's then the
    // root's. The CSV is read whole, so HEAD is enough.
    checks.push(
      await checkFirstFile(
        detection.baseUrl,
        {
          id: `visium-hd-${suffix}-umap-projection`,
          label: `Visium HD ${suffix} UMAP projection`,
        },
        visiumHdEmbeddingCandidates(bin.outputPath)
          .filter((candidate) => candidate.kind === 'umap')
          .map((candidate) => candidate.path),
        options,
        checkHeadFile,
      ),
    )
  }

  // With no 8 or 16 µm tier, the 2 µm bins are placed by feature_slice.h5's
  // spot transform, so the dataset cannot be drawn without it.
  const featureSliceRequired = !detection.bins.some((bin) => bin.binSizeMicrometers !== 2)

  for (const file of VISIUM_HD_ROOT_RANGE_FILES) {
    checks.push(
      await checkRangeFile(
        detection.baseUrl,
        roleFile(detection.baseUrl, file),
        featureSliceRequired && file.role === 'featureSlice',
        options,
      ),
    )
  }

  if (hasSegmentedOutputSignal(detection)) {
    for (const file of VISIUM_HD_SEGMENTED_READABLE_FILES) {
      checks.push(
        await checkReadableFile(
          detection.baseUrl,
          segmentedFile(detection, file),
          false,
          options,
        ),
      )
    }

    for (const file of VISIUM_HD_SEGMENTED_HEAD_FILES) {
      checks.push(
        await checkHeadFile(
          detection.baseUrl,
          segmentedFile(detection, file),
          false,
          options,
        ),
      )
    }

    for (const file of VISIUM_HD_SEGMENTED_RANGE_FILES) {
      checks.push(
        await checkRangeFile(
          detection.baseUrl,
          segmentedFile(detection, file),
          false,
          options,
        ),
      )
    }
  }

  return checks
}

// The viewer shows the high-res tissue image, else the low-res one, so each is
// optional but a tier with neither fails. Browsers load the PNGs whole, so
// HEAD is enough.
async function checkVisiumHdTissueImages(
  baseUrl: string,
  bin: VisiumHdBinDescriptor,
  suffix: string,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const startedAt = Date.now()
  const hires = await checkHeadFile(
    baseUrl,
    {
      id: `visium-hd-${suffix}-tissue-hires`,
      label: `Visium HD ${suffix} high-res tissue image`,
      path: `${bin.outputPath}/spatial/tissue_hires_image.png`,
    },
    false,
    options,
  )
  const lowres = await checkHeadFile(
    baseUrl,
    {
      id: `visium-hd-${suffix}-tissue-lowres`,
      label: `Visium HD ${suffix} low-res tissue image`,
      path: `${bin.outputPath}/spatial/tissue_lowres_image.png`,
    },
    false,
    options,
  )

  if (hires.status === 'pass') {
    return [hires, lowres]
  }

  if (lowres.status === 'pass') {
    return [
      {
        ...hires,
        message: `${hires.message}. The viewer shows the low-res image instead.`,
      },
      lowres,
    ]
  }

  return [
    hires,
    lowres,
    diagnosticCheck({
      id: `visium-hd-${suffix}-tissue-image`,
      label: `Visium HD ${suffix} tissue image`,
      url: hires.url,
      required: true,
      status: 'fail',
      message: 'Neither the high-res nor the low-res tissue image can be read.',
      startedAt,
    }),
  ]
}

// The detected path (from the manifest or the probe), else the standard one.
function segmentedFile(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }>,
  file: VisiumHdSegmentedFile,
): { readonly id: string; readonly label: string; readonly path: string } {
  return {
    id: file.id,
    label: file.label,
    path: detection.segmentedOutputs?.[file.output] ?? file.path,
  }
}

function hasSegmentedOutputSignal(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }>,
): boolean {
  return (
    detection.segmentedScalefactorsPath !== undefined ||
    detection.segmentedOutputs !== undefined
  )
}

function selectedVisiumHdBin(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }>,
  binSizeMicrometers: VisiumHdBinSizeMicrometers | undefined,
):
  | { readonly status: 'all'; readonly bins: readonly VisiumHdBinDescriptor[] }
  | { readonly status: 'selected'; readonly bins: readonly VisiumHdBinDescriptor[] }
  | { readonly status: 'missing'; readonly bins: readonly [] } {
  if (binSizeMicrometers === undefined) {
    return { status: 'all', bins: detection.bins }
  }

  const selectedBin = detection.bins.find(
    (bin) => bin.binSizeMicrometers === binSizeMicrometers,
  )

  return selectedBin === undefined
    ? { status: 'missing', bins: [] }
    : { status: 'selected', bins: [selectedBin] }
}

async function checkRangeFile(
  baseUrl: string,
  file: { readonly id: string; readonly label: string; readonly path: string },
  required: boolean,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  const url = datasetFileUrl(baseUrl, file.path)
  const startedAt = Date.now()

  try {
    await (options.rangeValidator ?? assertHttpRangeSupportUncached)(url, {
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      label: file.label,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })

    return diagnosticCheck({
      id: file.id,
      label: file.label,
      url,
      required,
      status: 'pass',
      message: 'Byte-range readable',
      startedAt,
    })
  } catch (cause) {
    return diagnosticCheck({
      id: file.id,
      label: file.label,
      url,
      required,
      status: required ? 'fail' : 'warning',
      message: errorMessage(cause),
      startedAt,
    })
  }
}

async function checkDirectRangeFile(
  url: string,
  id: string,
  label: string,
  required: boolean,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  const startedAt = Date.now()

  try {
    await (options.rangeValidator ?? assertHttpRangeSupportUncached)(url, {
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      label,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })

    return diagnosticCheck({
      id,
      label,
      url,
      required,
      status: 'pass',
      message: 'Byte-range readable',
      startedAt,
    })
  } catch (cause) {
    return diagnosticCheck({
      id,
      label,
      url,
      required,
      status: required ? 'fail' : 'warning',
      message: errorMessage(cause),
      startedAt,
    })
  }
}

const IMAGE_KIND_LABELS = {
  tiff: 'TIFF image',
  qptiff: 'QPTIFF image',
  svs: 'SVS slide',
  ndpi: 'NDPI slide',
  nd2: 'ND2 image',
  czi: 'CZI image',
  lif: 'LIF image',
  png: 'PNG image',
  jpeg: 'JPEG image',
  bdv: 'BigDataViewer dataset',
  'ome-zarr': 'OME-Zarr image',
} as const

// An image-only dataset: a TIFF, ND2, CZI or LIF is read by byte ranges, as its tiles are; a
// BigDataViewer dataset's HDF5 file is, after its XML names it; a PNG or JPEG
// is read whole, so it only needs to answer; an OME-Zarr image's multiscale
// metadata is read as the viewer opens it.
async function checkImage(
  detection: Extract<SpatialDatasetDetection, { readonly platform: 'image' }>,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  const label = IMAGE_KIND_LABELS[detection.imageKind ?? 'tiff']

  if (detection.imageKind === 'bdv') {
    return checkBdvDataset(detection.imageUrl, label, options)
  }

  if (detection.imageKind === 'png' || detection.imageKind === 'jpeg') {
    return checkHeadFile(
      detection.imageUrl,
      { id: 'image-file', label, path: detection.imageUrl },
      true,
      options,
    )
  }

  if (detection.imageKind !== 'ome-zarr') {
    return checkDirectRangeFile(detection.imageUrl, 'image-file', label, true, options)
  }

  const startedAt = Date.now()
  try {
    const { openOmeZarrMultiscaleGroup } = await import('../zarr/omeZarrLoader')
    await openOmeZarrMultiscaleGroup(detection.imageUrl, {
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })

    return diagnosticCheck({
      id: 'image-file',
      label,
      url: detection.imageUrl,
      required: true,
      status: 'pass',
      message: 'Multiscale image metadata readable',
      startedAt,
    })
  } catch (cause) {
    return diagnosticCheck({
      id: 'image-file',
      label,
      url: detection.imageUrl,
      required: true,
      status: 'fail',
      message: errorMessage(cause),
      startedAt,
    })
  }
}

// A BigDataViewer dataset: its XML is read for the HDF5 file it names, which
// is checked for byte ranges; one opened by its HDF5 file is checked directly.
async function checkBdvDataset(
  url: string,
  label: string,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  if (isBdvHdf5CandidateUrl(url)) {
    return checkDirectRangeFile(
      url,
      'image-file',
      'BigDataViewer HDF5 file',
      true,
      options,
    )
  }

  const startedAt = Date.now()
  let hdf5Url: string

  try {
    const response = await getForCheck(url, label, options)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status.toString()} for the dataset's XML.`)
    }

    const [{ decodeBdvXmlText, parseBdvXml }, { bdvMainFileUrl }] = await Promise.all([
      import('../bdv/bdvXml'),
      import('../bdv/bdvDataset'),
    ])
    const spim = parseBdvXml(
      decodeBdvXmlText(new Uint8Array(await response.arrayBuffer())),
    )
    hdf5Url = bdvMainFileUrl(url, spim)
  } catch (cause) {
    return diagnosticCheck({
      id: 'image-file',
      label,
      url,
      required: true,
      status: 'fail',
      message: errorMessage(cause),
      startedAt,
    })
  }

  return checkDirectRangeFile(
    hdf5Url,
    'image-file',
    hdf5Url.endsWith('/attributes.json')
      ? 'BigDataViewer N5 folder'
      : hdf5Url.endsWith('/.zattrs')
        ? 'BigDataViewer OME-Zarr image'
        : 'BigDataViewer HDF5 file',
    true,
    options,
  )
}

// A GET for a check. On a host that hides its error responses (EBI FTP), a
// missing file looks like a network failure; it is reported as most likely
// missing, as the HEAD and Range checks report it.
async function getForCheck(
  url: string,
  label: string,
  options: DatasetDiagnosticsOptions,
): Promise<Response> {
  let response: Response

  try {
    response = await (options.fetcher ?? datasetFetch)(url, {
      method: 'GET',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (cause) {
    throw likelyMissingFileError(label, url, cause) ?? cause
  }

  noteReadableResponse(url, response.status)
  return response
}

// GET for small files read whole. Only the status is used, so the body is
// cancelled rather than downloaded.
async function checkReadableFile(
  baseUrl: string,
  file: { readonly id: string; readonly label: string; readonly path: string },
  required: boolean,
  options: DatasetDiagnosticsOptions,
): Promise<DatasetDiagnosticCheck> {
  const url = datasetFileUrl(baseUrl, file.path)
  const startedAt = Date.now()

  try {
    const response = await getForCheck(url, file.label, options)
    discardBody(response)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    return diagnosticCheck({
      id: file.id,
      label: file.label,
      url,
      required,
      status: 'pass',
      message: 'Readable',
      startedAt,
    })
  } catch (cause) {
    return diagnosticCheck({
      id: file.id,
      label: file.label,
      url,
      required,
      status: required ? 'fail' : 'warning',
      message: errorMessage(cause),
      startedAt,
    })
  }
}

// Reads the first chunk of `/X`, which for virtual references is a Range
// request to the referenced file, so a host without CORS or Range shows here.
// The schema checks follow it.
async function checkIcechunkAnnData(
  url: string,
  table: AnnDataTableContext,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const startedAt = Date.now()
  const id = 'icechunk-repository'
  const label = 'Icechunk repository'
  let repository: IcechunkRepository | undefined

  try {
    const [{ openIcechunkRepository }, { icechunkCompanionFileUrl }, zarr] =
      await Promise.all([
        import('../zarr/icechunkStore'),
        import('../zarr/icechunkUrl'),
        import('zarrita'),
      ])
    repository = await openIcechunkRepository(url, {
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      virtualChunkUrl: icechunkCompanionFileUrl(url),
    })
    const matrixPath = repository.nodes.some(
      (node) => node.path === 'X/data' && node.kind === 'array',
    )
      ? 'X/data'
      : 'X'
    const matrix = await zarr.open.v3(zarr.root(repository.store).resolve(matrixPath), {
      kind: 'array',
    })
    await matrix.getChunk(
      matrix.shape.map(() => 0),
      options.signal === undefined ? undefined : { signal: options.signal },
    )

    return [
      diagnosticCheck({
        id,
        label,
        url,
        required: true,
        status: 'pass',
        message: `${repository.nodes.length.toLocaleString()} groups and arrays; read the first chunk of /${matrixPath}`,
        startedAt,
      }),
      ...(await icechunkSchemaChecks(url, repository, table)),
    ]
  } catch (cause) {
    // The snapshot holds the metadata even where a chunk's file is out of
    // reach, and shows what is wrong with the table.
    const schema =
      repository === undefined ? [] : await icechunkSchemaChecks(url, repository, table)

    return [
      diagnosticCheck({
        id,
        label,
        url,
        required: true,
        status: 'fail',
        message: errorMessage(cause),
        startedAt,
      }),
      ...schema,
    ]
  }
}

function icechunkSchemaChecks(
  url: string,
  repository: IcechunkRepository,
  table: AnnDataTableContext,
): Promise<readonly DatasetDiagnosticCheck[]> {
  return annDataSchemaChecks(url, () =>
    icechunkSchemaRows(repository, { coordinateKey: table.coordinateKey }),
  )
}

// Opens the store as the viewer does and reads the first chunk of `/X`, then
// the schema checks, which count the requests the open made.
async function checkZarrAnnData(
  url: string,
  table: AnnDataTableContext,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  const startedAt = Date.now()
  const id = 'anndata-zarr-store'
  const label = 'AnnData Zarr store'
  const use = { requests: 0, bytes: 0 }
  const counted = countingFetcher(options.fetcher ?? datasetFetch, use)
  const fetcher =
    options.signal === undefined ? counted : fetcherWithSignal(counted, options.signal)
  let opened: OpenedAnnDataZarrStore | undefined
  let open: RequestUse | undefined

  try {
    const [{ openAnnDataZarrStore }, zarr] = await Promise.all([
      import('../datasets/annDataZarrStore'),
      import('zarrita'),
    ])
    opened = await openAnnDataZarrStore(url, {
      fetcher,
      obsmKeys: await annDataObsmKeys(table.coordinateKey),
    })
    open = { requests: use.requests, bytes: use.bytes }
    const { store, zarrFormat, metadata } = opened
    const nodes = store.contents()
    const matrixPath = nodes.some(
      (node) => node.path === '/X/data' && node.kind === 'array',
    )
      ? 'X/data'
      : 'X'
    const location = zarr.root(store).resolve(matrixPath)
    const matrix =
      zarrFormat === 3
        ? await zarr.open.v3(location, { kind: 'array' })
        : await zarr.open.v2(location, { kind: 'array' })
    await matrix.getChunk(
      matrix.shape.map(() => 0),
      options.signal === undefined ? undefined : { signal: options.signal },
    )

    return [
      diagnosticCheck({
        id,
        label,
        url,
        required: true,
        status: 'pass',
        message: `${nodes.length.toLocaleString()} groups and arrays (${
          metadata === 'consolidated'
            ? 'consolidated metadata'
            : 'no consolidated metadata'
        }); read the first chunk of /${matrixPath}`,
        startedAt,
      }),
      ...(await zarrSchemaChecks(url, opened, open, fetcher, use, table, options)),
    ]
  } catch (cause) {
    // The store's metadata is read even where its first chunk is not, and
    // shows what is wrong with it.
    const schema =
      opened === undefined || open === undefined
        ? []
        : await zarrSchemaChecks(url, opened, open, fetcher, use, table, options)

    return [
      diagnosticCheck({
        id,
        label,
        url,
        required: true,
        status: 'fail',
        message: errorMessage(cause),
        startedAt,
      }),
      ...schema,
    ]
  }
}

function zarrSchemaChecks(
  url: string,
  opened: OpenedAnnDataZarrStore,
  open: RequestUse,
  fetcher: typeof fetch,
  use: { readonly requests: number; readonly bytes: number },
  table: AnnDataTableContext,
  options: DatasetDiagnosticsOptions,
): Promise<readonly DatasetDiagnosticCheck[]> {
  return annDataSchemaChecks(url, async () => {
    // A zipped store's directory names its layers and raw, which are walked
    // through it: the probe by name reads the host, not inside the zip.
    if (opened.metadata === 'walked' && opened.listing === 'zip directory') {
      await opened.walkMore([
        { path: 'layers' },
        { path: 'raw', shallow: true },
        { path: 'raw/X' },
        { path: 'raw/var' },
      ])
      // Then each layer's arrays, up to as many as a listing is probed for.
      const layers = opened.store
        .contents()
        .map((node) => node.path.replace(/^\/+/, ''))
        .filter((path) => /^layers\/[^/]+$/.test(path))
      await opened.walkMore(
        layers.slice(0, ANNDATA_LAYER_PROBE_MAX).map((path) => ({ path })),
      )
    }

    return zarrSchemaRows({
      url,
      store: opened.store,
      zarrFormat: opened.zarrFormat,
      metadata: opened.metadata,
      listing: opened.listing,
      fetcher,
      use,
      open,
      coordinateKey: table.coordinateKey,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  })
}

// A file the dataset manifest declares absent passes without a request: the
// viewer neither looks for it nor expects it.
function declaredAbsentCheck(file: {
  readonly id: string
  readonly label: string
  readonly path: string
}): DatasetDiagnosticCheck {
  return diagnosticCheck({
    id: file.id,
    label: file.label,
    url: file.path,
    required: false,
    status: 'pass',
    message: 'Declared absent in the dataset manifest, so not looked for',
    startedAt: Date.now(),
  })
}

function diagnosticCheck(options: {
  readonly id: string
  readonly label: string
  readonly url: string
  readonly required: boolean
  readonly status: DatasetDiagnosticStatus
  readonly message: string
  readonly startedAt: number
}): DatasetDiagnosticCheck {
  return {
    id: options.id,
    label: options.label,
    url: options.url,
    required: options.required,
    status: options.status,
    message: options.message,
    durationMs: Math.max(0, Date.now() - options.startedAt),
  }
}

function detectionDiagnosticCheck(
  detection: SpatialDatasetDetection,
  startedAt: number,
): DatasetDiagnosticCheck {
  const label = 'Dataset layout'

  // Why detection found nothing, as a failed load says it: no file found,
  // no response, an error status, or files that are no layout the app reads.
  if (detection.platform === 'unknown') {
    return diagnosticCheck({
      id: 'dataset-layout',
      label,
      url: detection.baseUrl,
      required: true,
      status: 'fail',
      message: datasetDetectionError(detection.checked, detection.baseUrl).message,
      startedAt,
    })
  }

  return diagnosticCheck({
    id: 'dataset-layout',
    label,
    url: detection.baseUrl,
    required: true,
    status: 'pass',
    message:
      detection.platform === 'visium-hd'
        ? `Detected Visium HD (${detection.bins
            .map((bin) => `${bin.binSizeMicrometers} µm`)
            .join(', ')})`
        : detection.platform === 'visium'
          ? 'Detected Visium (Space Ranger)'
          : detection.platform === 'h5ad'
            ? detection.source === 'zarr'
              ? 'Detected AnnData Zarr store'
              : detection.source === 'icechunk'
                ? 'Detected AnnData Icechunk repository'
                : 'Detected H5AD'
            : detection.platform === 'spatialdata'
              ? 'Detected SpatialData'
              : detection.platform === 'atera'
                ? 'Detected Atera'
                : detection.platform === 'merscope'
                  ? 'Detected MERSCOPE'
                  : detection.platform === 'cosmx'
                    ? 'Detected CosMx'
                    : detection.platform === 'image'
                      ? `Detected ${IMAGE_KIND_LABELS[detection.imageKind ?? 'tiff']}`
                      : 'Detected Xenium',
    startedAt,
  })
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

// Stops downloading a body that will not be read. Cancelling rejects only
// when the download has already failed, which does not change the check.
function discardBody(response: Response): void {
  response.body?.cancel().catch(() => undefined)
}
