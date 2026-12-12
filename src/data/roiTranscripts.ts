import { datasetFetch } from './datasetFetch'
import { datasetFileAbsent, datasetFileLabelFor, datasetFileUrlFor } from './datasetFiles'
import { releaseWithDatasets } from './datasetResources'
import { isListedAsMissing } from './folderListing'
import { fetchHead } from './hostResponses'
import { assertHttpRangeSupport } from './rangeSupport'
import { normalizeRoiSelection, roiSelectionContains } from './roiSelection'
import { loadTranscriptZarrViewport } from './transcriptZarr'
import { cachedXeniumTranscriptDataset } from './xeniumDatasetCache'
import type { BBox, DataPoint } from './coords'
import type { DatasetRangeValidator } from './datasetOverview'
import type { RoiSelectionInput } from './roiSelection'
import {
  transcriptRowsOverBudgetMessage,
  type TranscriptPoint,
  type TranscriptRegionResult,
  type TranscriptViewportResult,
} from './transcriptOverlay'
import type { XeniumDataset } from '../datasets/xeniumDataset'
import { throwIfAborted } from '../utils/abort'
import type { DatasetTranscript } from '../datasets/spatialDataset'

export const ROI_TRANSCRIPT_EXPORT_LIMIT = 100_000
const DEFAULT_ROI_TRANSCRIPT_MIN_QV = 20

export interface LoadDatasetRoiTranscriptsOptions {
  readonly getDataset?: (baseUrl: string) => XeniumDataset | Promise<XeniumDataset>
  readonly validateRangeSupport?: DatasetRangeValidator
  readonly signal?: AbortSignal
  readonly limit?: number
  readonly minQv?: number
}

export async function loadDatasetRoiTranscripts(
  baseUrl: string,
  selectionInput: RoiSelectionInput,
  options: LoadDatasetRoiTranscriptsOptions = {},
): Promise<readonly DatasetTranscript[]> {
  const validateRangeSupport = options.validateRangeSupport ?? assertHttpRangeSupport

  await validateRangeSupport(datasetFileUrlFor(baseUrl, 'transcripts'), {
    label: datasetFileLabelFor(baseUrl, 'transcripts'),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)

  const dataset =
    options.getDataset === undefined
      ? await cachedXeniumTranscriptDataset(baseUrl)
      : await options.getDataset(baseUrl)
  throwIfAborted(options.signal)

  const selection = normalizeRoiSelection(selectionInput)
  const queryOptions = {
    limit: options.limit ?? ROI_TRANSCRIPT_EXPORT_LIMIT,
    minQv: options.minQv ?? DEFAULT_ROI_TRANSCRIPT_MIN_QV,
  }
  const transcripts =
    selection.kind === 'box'
      ? await dataset.transcriptsInBbox(selection.bbox, queryOptions)
      : await dataset.transcriptsForSelection(selection, queryOptions)
  throwIfAborted(options.signal)

  return transcripts
}

export interface LoadRegionTranscriptsOptions {
  readonly signal?: AbortSignal
  readonly pointLimit?: number
  readonly minQv?: number
  readonly geneOnly?: boolean
  // The genes to read; empty or left out reads every gene where the dataset
  // can (Xenium).
  readonly featureNames?: readonly string[]
}

export const ZARR_REGION_CELLS_UNAVAILABLE =
  "This run has no transcripts.parquet, so the transcripts come from transcripts.zarr.zip, which holds no cells: each one's cell is not known."

// Whether each run has transcripts.parquet, by its address.
const transcriptsParquetAbsence = new Map<string, Promise<boolean>>()
releaseWithDatasets(transcriptsParquetAbsence)

// The transcripts in a selection with each one's cell and z, for its 3D view
// (plan 36), from transcripts.parquet. A run without it has them read from
// transcripts.zarr.zip, which holds each one's z but no cell, and says so.
export async function loadDatasetRegionTranscripts(
  baseUrl: string,
  selectionInput: RoiSelectionInput,
  options: LoadRegionTranscriptsOptions &
    Pick<LoadDatasetRoiTranscriptsOptions, 'getDataset' | 'validateRangeSupport'> & {
      // For the HEAD that tells whether transcripts.parquet is there.
      readonly fetcher?: typeof fetch
    } = {},
): Promise<TranscriptRegionResult> {
  const validateRangeSupport = options.validateRangeSupport ?? assertHttpRangeSupport

  if (await transcriptsParquetAbsent(baseUrl, options)) {
    return loadZarrRegionTranscripts(baseUrl, selectionInput, {
      ...options,
      validateRangeSupport,
    })
  }

  await validateRangeSupport(datasetFileUrlFor(baseUrl, 'transcripts'), {
    label: datasetFileLabelFor(baseUrl, 'transcripts'),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)

  const dataset =
    options.getDataset === undefined
      ? await cachedXeniumTranscriptDataset(baseUrl)
      : await options.getDataset(baseUrl)
  throwIfAborted(options.signal)

  const result = await dataset.transcriptsInRegion(
    normalizeRoiSelection(selectionInput),
    {
      pointLimit: options.pointLimit ?? ROI_TRANSCRIPT_EXPORT_LIMIT,
      minQv: options.minQv ?? DEFAULT_ROI_TRANSCRIPT_MIN_QV,
      geneOnly: options.geneOnly ?? true,
      featureNames: options.featureNames ?? [],
    },
  )
  throwIfAborted(options.signal)

  return result
}

// Whether a run has no transcripts.parquet: its manifest says so, its
// folder's listing leaves it out, or a HEAD for it is answered 404 or 403 (a
// bucket's answer for a missing key). Any other answer, or none, keeps the
// Parquet read, which says what went wrong; so does a run whose manifest
// declares transcripts.zarr.zip absent too.
async function transcriptsParquetAbsent(
  baseUrl: string,
  options: { readonly fetcher?: typeof fetch; readonly signal?: AbortSignal },
): Promise<boolean> {
  if (datasetFileAbsent(baseUrl, 'transcriptsZarr')) return false
  if (datasetFileAbsent(baseUrl, 'transcripts')) return true

  const url = datasetFileUrlFor(baseUrl, 'transcripts')
  if (isListedAsMissing(url)) return true

  let absence = transcriptsParquetAbsence.get(url)
  if (absence === undefined) {
    absence = fetchHead(options.fetcher ?? datasetFetch, url).then(
      (response) => {
        response.body?.cancel().catch(() => undefined)
        return response.status === 404 || response.status === 403
      },
      () => false,
    )
    transcriptsParquetAbsence.set(url, absence)
  }

  const absent = await absence
  throwIfAborted(options.signal)
  return absent
}

async function loadZarrRegionTranscripts(
  baseUrl: string,
  selectionInput: RoiSelectionInput,
  options: LoadRegionTranscriptsOptions & {
    readonly validateRangeSupport: DatasetRangeValidator
  },
): Promise<TranscriptRegionResult> {
  const url = datasetFileUrlFor(baseUrl, 'transcriptsZarr')
  const signal = options.signal === undefined ? {} : { signal: options.signal }

  await options.validateRangeSupport(url, {
    label: datasetFileLabelFor(baseUrl, 'transcriptsZarr'),
    ...signal,
  })
  throwIfAborted(options.signal)

  const selection = normalizeRoiSelection(selectionInput)
  const result = await loadTranscriptZarrViewport(url, selection.bbox, {
    pointLimit: options.pointLimit ?? ROI_TRANSCRIPT_EXPORT_LIMIT,
    groupLimit: 1,
    minQv: options.minQv ?? DEFAULT_ROI_TRANSCRIPT_MIN_QV,
    geneOnly: options.geneOnly ?? true,
    featureNames: options.featureNames ?? [],
    ...(selection.kind === 'box'
      ? {}
      : { contains: (point: DataPoint) => roiSelectionContains(selection, point) }),
    ...signal,
  })
  throwIfAborted(options.signal)

  return {
    points: result.points,
    hitPointLimit: result.hitPointLimit,
    cellsUnavailable: ZARR_REGION_CELLS_UNAVAILABLE,
  }
}

// Reads the named genes' transcripts in a box, as Atera's per-gene reader
// does (`AteraDataset.transcriptViewport`).
export type PerGeneTranscriptReader = (
  bbox: BBox,
  options: {
    readonly featureNames: readonly string[]
    readonly pointLimit: number
    readonly groupLimit: number
    readonly minQv: number
    readonly contains?: (point: DataPoint) => boolean
    readonly signal?: AbortSignal
  },
) => Promise<TranscriptViewportResult>

export interface LoadPerGeneRoiTranscriptsOptions {
  readonly featureNames: readonly string[]
  readonly signal?: AbortSignal
  readonly limit?: number
  readonly minQv?: number
  // Reads every gene when none is selected, for a reader that holds every
  // transcript (SpatialData points) rather than reading them per gene.
  readonly allGenesWithoutSelection?: boolean
}

// ROI transcripts from a dataset that reads its own transcripts. Atera stores
// them per gene, so only the selected genes are exported: every gene would
// mean reading every row of each tile the ROI touches.
export async function loadPerGeneRoiTranscripts(
  readTranscripts: PerGeneTranscriptReader,
  selectionInput: RoiSelectionInput,
  options: LoadPerGeneRoiTranscriptsOptions,
): Promise<readonly DatasetTranscript[]> {
  if (options.featureNames.length === 0 && options.allGenesWithoutSelection !== true) {
    throw new Error(
      'Select genes to export their transcripts. This dataset stores transcripts by gene, so the export covers the selected genes.',
    )
  }

  const selection = normalizeRoiSelection(selectionInput)
  const result = await readTranscripts(selection.bbox, {
    featureNames: options.featureNames,
    pointLimit: options.limit ?? ROI_TRANSCRIPT_EXPORT_LIMIT,
    groupLimit: 1,
    minQv: options.minQv ?? DEFAULT_ROI_TRANSCRIPT_MIN_QV,
    ...(selection.kind === 'box'
      ? {}
      : { contains: (point: DataPoint) => roiSelectionContains(selection, point) }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)

  if (result.rowOverBudget !== undefined) {
    throw new Error(transcriptRowsOverBudgetMessage(result.rowOverBudget))
  }

  return result.points.map(datasetTranscriptFromPoint)
}

// A selection's transcripts from a dataset that reads its own transcripts for
// its 3D view (plan 36): Atera's selected genes only, as its export.
export async function loadPerGeneRegionTranscripts(
  readTranscripts: PerGeneTranscriptReader,
  selectionInput: RoiSelectionInput,
  options: LoadRegionTranscriptsOptions & { readonly allGenesWithoutSelection?: boolean },
): Promise<TranscriptRegionResult> {
  const featureNames = options.featureNames ?? []

  if (featureNames.length === 0 && options.allGenesWithoutSelection !== true) {
    throw new Error(
      'Select genes to see their transcripts in 3D. This dataset stores transcripts by gene, so the view shows the selected genes.',
    )
  }

  const selection = normalizeRoiSelection(selectionInput)
  const result = await readTranscripts(selection.bbox, {
    featureNames,
    pointLimit: options.pointLimit ?? ROI_TRANSCRIPT_EXPORT_LIMIT,
    groupLimit: 1,
    minQv: options.minQv ?? DEFAULT_ROI_TRANSCRIPT_MIN_QV,
    ...(selection.kind === 'box'
      ? {}
      : { contains: (point: DataPoint) => roiSelectionContains(selection, point) }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)

  if (result.rowOverBudget !== undefined) {
    throw new Error(transcriptRowsOverBudgetMessage(result.rowOverBudget))
  }

  return { points: result.points, hitPointLimit: result.hitPointLimit }
}

function datasetTranscriptFromPoint(point: TranscriptPoint): DatasetTranscript {
  return {
    cellId: point.cellId,
    featureName: point.featureName,
    position: point.position,
    zLocation: point.zLocation,
    qv: point.qv,
    overlapsNucleus: point.overlapsNucleus,
    isGene: point.isGene,
  }
}
