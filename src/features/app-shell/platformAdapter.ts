import { normalizeRoiSelection, type RoiSelection } from '../../data/roiSelection'
import type { TranscriptScan } from '../../data/transcriptScan'
import {
  isCellOutlineDataset,
  type CellOutlineRequest,
  type Platform,
  type SpatialElement,
} from '../../datasets/spatialDataset'
import { DATASET_READER_NAMES } from '../../datasets/datasetReader'
import type { VisiumHdBinSizeMicrometers } from '../../datasets/visiumHdDataset'
import type {
  CellBoundaryDatum,
  GridCellDatum,
  OverviewCellDatum,
} from '../../rendering/deckLayers'
import type { CellExpressionProfileSelection } from '../cells/cellExpressionProfileModel'
import type { BoundaryLoadState, DatasetLoadState } from '../dataset/datasetLoadModel'
import type { VisiumHdControlState } from '../dataset/visiumHdModel'
import type { RoiState } from '../roi/roiModel'
import { IDLE_VISIUM_HD_ROI_STATE, type VisiumHdRoiState } from '../roi/visiumHdRoiModel'
import type { AteraDataset } from '../../datasets/ateraDataset'
import type { TranscriptCapabilities } from '../../data/transcriptOverlay'
import type { ImportedSegmentation } from '../../datasets/importedSegmentation'
import { loadPerGeneCellTranscriptDistribution } from '../../data/datasetCellTranscripts'
import {
  loadPerGeneRegionTranscripts,
  loadPerGeneRoiTranscripts,
} from '../../data/roiTranscripts'
import type {
  BoundaryElementsLoader,
  CellTranscriptDistributionLoader,
  GeneExpressionLoader,
  RegionTranscriptsLoader,
  RoiTranscriptsLoader,
  SpatialDatasetLoader,
  TranscriptAggregateLoader,
  TranscriptCapabilitiesLoader,
  TranscriptViewportLoader,
} from './appDependencies'
import {
  isSpatialGeneExpressionDataset,
  isSpatialSegmentationDataset,
} from './visiumHdAppController'

export type AppPlatformKind =
  | 'xenium'
  | 'atera'
  | 'visium'
  | 'visium-hd'
  | 'merscope'
  | 'cosmx'
  | 'h5ad'
  | 'spatialdata'
  | 'image'
  | 'image-cells'

// The platform as the top bar's summary and the info drawer name it. An
// image's cells are a view of the image, not a reader of their own.
export const PLATFORM_NAMES: Readonly<Record<AppPlatformKind, string>> = {
  ...DATASET_READER_NAMES,
  'image-cells': 'Image with cells',
}

export interface AppPlatformLabels {
  readonly embeddingElementPlural: 'cells' | 'bins' | 'spots'
}

export interface AppPlatformCapabilities {
  // Cells, spots or bins to draw and colour; a plain image has none, so it
  // has no Cells section or Cell card (15.2-C).
  readonly cells: boolean
  // The Magic Lens tool and tab.
  readonly magicLens: boolean
  readonly annotations: boolean
  readonly geometricAnnotations: boolean
  readonly nucleusBoundaries: boolean
  readonly transcripts: boolean
  // Selected-cell transcript z histogram, read from transcripts.zarr.zip.
  readonly cellTranscriptDistribution: boolean
  // The Transcripts section's gene-only filter; per-gene outputs only hold genes.
  readonly transcriptGeneOnlyFilter: boolean
  // Transcripts carry a quality score (QV): the Min QV filter, the QV point
  // colour, and QV in transcript details. SpatialData points define none.
  readonly transcriptQualityScores: boolean
  // The Segmentation section: outlines imported from a label mask or polygon
  // file onto a plain image.
  readonly segmentationImport: boolean
  // Segment Region on the dataset's image (plan 45): an image source's, in
  // its Segmentation section, or a Xenium or Atera run's, in a Segmentation
  // section of its own, matched with the run's cells (D20, D21).
  readonly segmentRegion: boolean
}

export interface PlatformMagicLensAvailability {
  readonly loadEnabled: boolean
  readonly unavailableReason?: string
}

export interface AppPlatformAdapter {
  readonly kind: AppPlatformKind
  readonly labels: AppPlatformLabels
  readonly capabilities: AppPlatformCapabilities
  readonly pointSizeFullViewScale: number
  // Points with a physical size (Visium spots) keep it at every zoom instead
  // of being capped to a few screen pixels.
  readonly trueSizePoints: boolean
  featureLoadEnabled(loadState: DatasetLoadState): boolean
  effectiveTranscriptOverlay(showTranscriptOverlay: boolean): boolean
  // Whether cell outlines are read. Nuclei are read on their own while their
  // checkbox is on (capabilities.nucleusBoundaries).
  cellBoundaryLoadingEnabled(showCellBoundaries: boolean): boolean
  geneExpressionOverlayEnabled(spatialGridCellCount: number): boolean
  cellBoundaryHoverEnabled(showCellBoundaries: boolean): boolean
  magicLensAvailability(
    loadState: DatasetLoadState,
    spatialGridCellCount: number,
  ): PlatformMagicLensAvailability
  canDrawRoi(options: PlatformRoiDrawOptions): boolean
}

export interface PlatformRoiDrawOptions {
  readonly isDatasetPreparationPending: boolean
  readonly loadState: DatasetLoadState
  readonly spatialGridCellCount: number
  readonly visiumHdControlState: VisiumHdControlState
}

const XENIUM_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'xenium',
  labels: { embeddingElementPlural: 'cells' },
  capabilities: {
    cells: true,
    magicLens: true,
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: true,
    transcripts: true,
    cellTranscriptDistribution: true,
    transcriptGeneOnlyFilter: true,
    transcriptQualityScores: true,
    segmentationImport: false,
    segmentRegion: true,
  },
  pointSizeFullViewScale: 1,
  trueSizePoints: false,
  featureLoadEnabled: (loadState) => loadState.status === 'ready',
  effectiveTranscriptOverlay: (showTranscriptOverlay) => showTranscriptOverlay,
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => true,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState) => ({
    loadEnabled: loadState.status === 'ready',
  }),
  canDrawRoi: ({ isDatasetPreparationPending, loadState }) =>
    loadState.status === 'ready' && !isDatasetPreparationPending,
}

// Atera reads cells, genes, and annotations from the AnnData matrix like H5AD
// and SpatialData, draws boundaries from cells.zarr.zip, and reads transcripts
// per selected gene from binned_transcripts.zarr.zip and transcripts.zarr.zip.
const ATERA_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'atera',
  labels: { embeddingElementPlural: 'cells' },
  capabilities: {
    cells: true,
    magicLens: true,
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: true,
    transcripts: true,
    cellTranscriptDistribution: true,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: true,
    segmentationImport: false,
    segmentRegion: true,
  },
  pointSizeFullViewScale: 1,
  trueSizePoints: false,
  featureLoadEnabled: (loadState) => loadState.status === 'ready',
  effectiveTranscriptOverlay: (showTranscriptOverlay) => showTranscriptOverlay,
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => true,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState) => ({
    loadEnabled: loadState.status === 'ready',
  }),
  canDrawRoi: ({ loadState }) => loadState.status === 'ready',
}

const VISIUM_HD_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'visium-hd',
  labels: { embeddingElementPlural: 'bins' },
  capabilities: {
    cells: true,
    magicLens: true,
    // Space Ranger's clusterings of the 8 and 16 µm tiers.
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: true,
    transcripts: false,
    cellTranscriptDistribution: false,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: false,
    segmentationImport: false,
    segmentRegion: false,
  },
  pointSizeFullViewScale: 1,
  trueSizePoints: false,
  featureLoadEnabled: () => false,
  effectiveTranscriptOverlay: () => false,
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: (spatialGridCellCount) => spatialGridCellCount === 0,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState, spatialGridCellCount) => {
    const isReady = loadState.status === 'ready'

    return {
      loadEnabled: isReady && spatialGridCellCount > 0,
      ...(isReady && spatialGridCellCount === 0
        ? { unavailableReason: 'Bins pending' }
        : {}),
    }
  },
  canDrawRoi: ({ loadState, spatialGridCellCount, visiumHdControlState }) =>
    loadState.status === 'ready' &&
    spatialGridCellCount > 0 &&
    visiumHdControlState.status !== 'loading',
}

const H5AD_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'h5ad',
  labels: { embeddingElementPlural: 'cells' },
  capabilities: {
    cells: true,
    magicLens: true,
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: false,
    transcripts: false,
    cellTranscriptDistribution: false,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: false,
    segmentationImport: false,
    segmentRegion: false,
  },
  pointSizeFullViewScale: 0.5,
  trueSizePoints: false,
  featureLoadEnabled: (loadState) => loadState.status === 'ready',
  effectiveTranscriptOverlay: () => false,
  // Cell boundaries come from a label image a manifest or collection pairs
  // with the table; without one the dataset returns none.
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => true,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState) => ({
    loadEnabled: loadState.status === 'ready',
  }),
  canDrawRoi: ({ loadState }) => loadState.status === 'ready',
}

// Standard Visium spots come from an AnnData table, either an .h5ad with
// `uns/spatial` or Space Ranger output read into one. Spots are drawn at
// their 55 µm size; outlines come from `dataset.elements(bbox)`.
const VISIUM_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'visium',
  labels: { embeddingElementPlural: 'spots' },
  capabilities: {
    cells: true,
    magicLens: true,
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: false,
    transcripts: false,
    cellTranscriptDistribution: false,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: false,
    segmentationImport: false,
    segmentRegion: false,
  },
  pointSizeFullViewScale: 1,
  trueSizePoints: true,
  featureLoadEnabled: (loadState) => loadState.status === 'ready',
  effectiveTranscriptOverlay: () => false,
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => true,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState) => ({
    loadEnabled: loadState.status === 'ready',
  }),
  canDrawRoi: ({ loadState }) => loadState.status === 'ready',
}

// MERSCOPE cells, genes, and annotations come from an AnnData table built
// from cell_by_gene.csv and cell_metadata.csv. Boundaries are read whole from
// one Parquet file when first shown. Transcripts are on for a run with
// detected_transcripts.csv (MERSCOPE_TRANSCRIPTS_PLATFORM_ADAPTER).
const MERSCOPE_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'merscope',
  labels: { embeddingElementPlural: 'cells' },
  capabilities: {
    cells: true,
    magicLens: true,
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: false,
    transcripts: false,
    cellTranscriptDistribution: false,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: false,
    segmentationImport: false,
    segmentRegion: false,
  },
  pointSizeFullViewScale: 1,
  trueSizePoints: false,
  featureLoadEnabled: (loadState) => loadState.status === 'ready',
  effectiveTranscriptOverlay: () => false,
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => true,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState) => ({
    loadEnabled: loadState.status === 'ready',
  }),
  canDrawRoi: ({ loadState }) => loadState.status === 'ready',
}

// A run with detected_transcripts.csv: the dataset reads it whole. The file
// has no quality score and no gene-only calls.
const MERSCOPE_TRANSCRIPTS_PLATFORM_ADAPTER: AppPlatformAdapter = {
  ...MERSCOPE_PLATFORM_ADAPTER,
  capabilities: {
    ...MERSCOPE_PLATFORM_ADAPTER.capabilities,
    transcripts: true,
  },
  effectiveTranscriptOverlay: (showTranscriptOverlay) => showTranscriptOverlay,
}

// CosMx cells, genes, and annotations come from an AnnData table built from
// the exprMat and metadata flat files. Outlines are read whole from the
// polygons file when first shown; transcripts are not read.
const COSMX_PLATFORM_ADAPTER: AppPlatformAdapter = {
  ...MERSCOPE_PLATFORM_ADAPTER,
  kind: 'cosmx',
}

// Nuclei come from a nucleus shapes element (`nucleus_boundaries`); the
// checkbox shows only for stores that have one
// (`nucleusBoundaryControlsVisibleFor`). Cell outlines are read only while
// shown, so nuclei alone do not wait for the cell shapes. Transcripts are on
// for a store with a points element (SPATIALDATA_POINTS_PLATFORM_ADAPTER).
const SPATIALDATA_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'spatialdata',
  labels: { embeddingElementPlural: 'cells' },
  capabilities: {
    cells: true,
    magicLens: true,
    annotations: true,
    geometricAnnotations: true,
    nucleusBoundaries: true,
    transcripts: false,
    cellTranscriptDistribution: false,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: false,
    segmentationImport: false,
    segmentRegion: false,
  },
  pointSizeFullViewScale: 0.5,
  trueSizePoints: false,
  featureLoadEnabled: (loadState) => loadState.status === 'ready',
  effectiveTranscriptOverlay: () => false,
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => true,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: (loadState) => ({
    loadEnabled: loadState.status === 'ready',
  }),
  canDrawRoi: ({ loadState }) => loadState.status === 'ready',
}

// A store with a points element: the points are its transcripts, read whole
// by the dataset. They have no quality score and no gene-only calls.
const SPATIALDATA_POINTS_PLATFORM_ADAPTER: AppPlatformAdapter = {
  ...SPATIALDATA_PLATFORM_ADAPTER,
  capabilities: {
    ...SPATIALDATA_PLATFORM_ADAPTER.capabilities,
    transcripts: true,
  },
  effectiveTranscriptOverlay: (showTranscriptOverlay) => showTranscriptOverlay,
}

const IMAGE_PLATFORM_ADAPTER: AppPlatformAdapter = {
  kind: 'image',
  labels: { embeddingElementPlural: 'cells' },
  capabilities: {
    cells: false,
    magicLens: false,
    annotations: false,
    geometricAnnotations: true,
    nucleusBoundaries: false,
    transcripts: false,
    cellTranscriptDistribution: false,
    transcriptGeneOnlyFilter: false,
    transcriptQualityScores: false,
    segmentationImport: true,
    segmentRegion: true,
  },
  pointSizeFullViewScale: 1,
  trueSizePoints: false,
  featureLoadEnabled: () => false,
  effectiveTranscriptOverlay: () => false,
  // Outlines come from an imported segmentation; without one there are none
  // to count in view, so none are requested.
  cellBoundaryLoadingEnabled: (showCellBoundaries) => showCellBoundaries,
  geneExpressionOverlayEnabled: () => false,
  cellBoundaryHoverEnabled: (showCellBoundaries) => showCellBoundaries,
  magicLensAvailability: () => ({
    loadEnabled: false,
    unavailableReason: 'Unavailable for image-only sources',
  }),
  canDrawRoi: ({ loadState }) => loadState.status === 'ready',
}

// An image whose imported segmentation became its cells (plan 34): an
// AnnData table built in memory from the outlines and the channels measured
// under them, so cells, channels as genes and classes work as on MERSCOPE.
// The Segmentation section stays, to say what was measured and go back.
const IMAGE_CELLS_PLATFORM_ADAPTER: AppPlatformAdapter = {
  ...MERSCOPE_PLATFORM_ADAPTER,
  kind: 'image-cells',
  capabilities: {
    ...MERSCOPE_PLATFORM_ADAPTER.capabilities,
    segmentationImport: true,
    segmentRegion: true,
  },
}

const PLATFORM_ADAPTERS: Readonly<Record<Platform, AppPlatformAdapter>> = {
  xenium: XENIUM_PLATFORM_ADAPTER,
  atera: ATERA_PLATFORM_ADAPTER,
  visium: VISIUM_PLATFORM_ADAPTER,
  'visium-hd': VISIUM_HD_PLATFORM_ADAPTER,
  merscope: MERSCOPE_PLATFORM_ADAPTER,
  cosmx: COSMX_PLATFORM_ADAPTER,
  h5ad: H5AD_PLATFORM_ADAPTER,
  spatialdata: SPATIALDATA_PLATFORM_ADAPTER,
  image: IMAGE_PLATFORM_ADAPTER,
  'image-cells': IMAGE_CELLS_PLATFORM_ADAPTER,
}

// The committed dataset's platform decides from its commit on, while its
// load finishes too: the Xenium adapter in between offered Transcripts and
// Cells sections for an image or an H5AD file that vanished once it was ready.
// A failed or cancelled load clears the platform (clearUnreadyDataset).
// `datasetTranscripts` names the transcripts a dataset reads whole, when it
// has them: a SpatialData store's points element in its view, or a MERSCOPE
// run's detected_transcripts.csv.
export function appPlatformAdapterFor(
  loadState: DatasetLoadState,
  datasetPlatform: Platform | null,
  datasetTranscripts?: string,
): AppPlatformAdapter {
  if (
    datasetPlatform === null ||
    (loadState.status !== 'ready' && loadState.status !== 'loading')
  ) {
    return XENIUM_PLATFORM_ADAPTER
  }

  return platformAdapterWithTranscripts(datasetPlatform, datasetTranscripts)
}

// A platform's adapter, with transcripts on for a SpatialData store or a
// MERSCOPE run that names transcripts to read whole.
function platformAdapterWithTranscripts(
  platform: Platform,
  datasetTranscripts: string | undefined,
): AppPlatformAdapter {
  if (datasetTranscripts !== undefined && platform === 'spatialdata') {
    return SPATIALDATA_POINTS_PLATFORM_ADAPTER
  }

  if (datasetTranscripts !== undefined && platform === 'merscope') {
    return MERSCOPE_TRANSCRIPTS_PLATFORM_ADAPTER
  }

  return PLATFORM_ADAPTERS[platform]
}

// The adapter of a dataset's platform, whether or not it is the open one, as
// for a panel beside the main view.
export function platformAdapterForPlatform(platform: Platform): AppPlatformAdapter {
  return PLATFORM_ADAPTERS[platform]
}

// The adapter of a dataset that need not be the open one, for its
// transcripts beside the main view (a panel, a section of the 3D stack): its
// platform's, with transcripts on as appPlatformAdapterFor turns them on for
// the open dataset, for a SpatialData store with a points element in its
// view or a MERSCOPE run with detected_transcripts.csv. Neither is read to
// tell.
export async function loadDatasetPlatformAdapter(
  dataset: unknown,
  platform: Platform,
  options: { readonly signal?: AbortSignal } = {},
): Promise<AppPlatformAdapter> {
  if (
    (platform !== 'spatialdata' && platform !== 'merscope') ||
    !hasMethod(dataset, 'transcriptSourceName')
  ) {
    return PLATFORM_ADAPTERS[platform]
  }

  const name = await (dataset as TranscriptSourceNamed).transcriptSourceName(options)

  return platformAdapterWithTranscripts(platform, name ?? undefined)
}

// Why a dataset beside the main view has no transcripts to draw.
export function transcriptsUnavailableReason(adapter: AppPlatformAdapter): string {
  if (adapter.kind === 'spatialdata') {
    return 'its store has no points element in its coordinate system'
  }
  if (adapter.kind === 'merscope') return 'its run has no detected_transcripts.csv'

  return `${PLATFORM_NAMES[adapter.kind]} datasets have no transcripts to read`
}

// Whether a dataset of the platform draws its points at their physical size,
// for one drawn beside the open dataset (a collection panel).
export function trueSizePointsFor(platform: Platform): boolean {
  return PLATFORM_ADAPTERS[platform].trueSizePoints
}

// Whether the Cells section offers the `Nucleus boundaries` checkbox. A
// SpatialData store offers it only when it has a nucleus shapes element, and
// another dataset unless its metadata lists no nucleus segmentation
// (`nucleusSegmentation` false, useNucleusSegmentation), as for a Visium HD
// run without segmented outputs (C4).
export function nucleusBoundaryControlsVisibleFor(
  adapter: AppPlatformAdapter,
  spatialDataNuclei: string | undefined,
  nucleusSegmentation: boolean | undefined,
): boolean {
  return (
    adapter.capabilities.nucleusBoundaries &&
    (adapter.kind === 'spatialdata'
      ? spatialDataNuclei !== undefined
      : nucleusSegmentation !== false)
  )
}

export function isVisiumHdPlatform(adapter: AppPlatformAdapter): boolean {
  return adapter.kind === 'visium-hd'
}

export function isH5adPlatform(adapter: AppPlatformAdapter): boolean {
  return adapter.kind === 'h5ad'
}

// H5AD, Visium, SpatialData, Atera, MERSCOPE, CosMx and an image's cells read
// cells, genes, annotations, embeddings, and ROI queries from an AnnData table
// exposed by the spatial dataset.
export function isAnnDataPlatform(adapter: AppPlatformAdapter): boolean {
  return (
    adapter.kind === 'h5ad' ||
    adapter.kind === 'visium' ||
    adapter.kind === 'spatialdata' ||
    adapter.kind === 'atera' ||
    adapter.kind === 'merscope' ||
    adapter.kind === 'cosmx' ||
    adapter.kind === 'image-cells'
  )
}

// A Visium HD ROI holds bins of the tier drawn when it was drawn: the
// selected size, or the coarser tier drawn in its place zoomed out or while a
// switch loads. It stays while either is its tier.
export function activeVisiumHdRoiStateForPlatform(options: {
  readonly activeBinSize: VisiumHdBinSizeMicrometers | undefined
  readonly adapter: AppPlatformAdapter
  readonly drawnBinSize?: VisiumHdBinSizeMicrometers | undefined
  readonly loadState: DatasetLoadState
  readonly state: VisiumHdRoiState
}): VisiumHdRoiState {
  const { activeBinSize, adapter, drawnBinSize, loadState, state } = options

  if (
    adapter.kind !== 'visium-hd' ||
    loadState.status !== 'ready' ||
    state.status !== 'ready' ||
    state.url !== loadState.url ||
    (state.binSizeMicrometers !== activeBinSize &&
      (drawnBinSize === undefined || state.binSizeMicrometers !== drawnBinSize))
  ) {
    return IDLE_VISIUM_HD_ROI_STATE
  }

  return state
}

export function platformRoiElementIds(
  adapter: AppPlatformAdapter,
  roiState: RoiState,
  visiumHdRoiState: VisiumHdRoiState,
): readonly string[] {
  if (adapter.kind === 'image') {
    return []
  }

  if (adapter.kind === 'visium-hd') {
    return visiumHdRoiState.status === 'ready'
      ? visiumHdRoiState.bins.map((bin) => bin.barcode)
      : []
  }

  return roiState.status === 'ready' ? roiState.cells.map((cell) => cell.id) : []
}

export function platformRoiSelection(
  adapter: AppPlatformAdapter,
  roiState: RoiState,
  visiumHdRoiState: VisiumHdRoiState,
): RoiSelection | null {
  if (adapter.kind === 'image') {
    return null
  }

  if (adapter.kind === 'visium-hd') {
    return visiumHdRoiState.status === 'ready' ? visiumHdRoiState.selection : null
  }

  return roiState.status === 'idle' ? null : roiState.selection
}

export function platformSelectedEmbeddingElementId(
  adapter: AppPlatformAdapter,
  selectedCell: Pick<OverviewCellDatum, 'id'> | null,
  selectedGridCell: Pick<GridCellDatum, 'id'> | null,
): string | null {
  if (adapter.kind === 'image') {
    return null
  }

  return adapter.kind === 'visium-hd'
    ? (selectedGridCell?.id ?? null)
    : (selectedCell?.id ?? null)
}

export function platformAnalysisEmbeddingOptions(
  adapter: AppPlatformAdapter,
  activeBinSize: VisiumHdBinSizeMicrometers | undefined,
): { readonly visiumHdBinSizeMicrometers?: VisiumHdBinSizeMicrometers } {
  return adapter.kind === 'visium-hd' && activeBinSize !== undefined
    ? { visiumHdBinSizeMicrometers: activeBinSize }
    : {}
}

export function platformBoundarySurfaceReserved(
  adapter: AppPlatformAdapter,
  options: {
    readonly boundaryState: BoundaryLoadState
    readonly expressionBoundaryCount: number
    readonly showCellBoundaries: boolean
  },
): boolean {
  return (
    adapter.kind === 'visium-hd' &&
    options.showCellBoundaries &&
    options.boundaryState.status === 'loading'
  )
}

export function platformActiveBoundaryCell(
  adapter: AppPlatformAdapter,
  selectedBoundaryCell: CellBoundaryDatum | null,
  boundaryLayerData: readonly CellBoundaryDatum[],
): CellBoundaryDatum | null {
  if (adapter.kind !== 'visium-hd' || selectedBoundaryCell === null) {
    return null
  }

  return boundaryLayerData.find((cell) => cell.id === selectedBoundaryCell.id) ?? null
}

export function platformExpressionProfileSelection(
  adapter: AppPlatformAdapter,
  activeBoundaryCell: Pick<CellBoundaryDatum, 'id'> | null,
  activeGridCell: Pick<GridCellDatum, 'id'> | null,
): CellExpressionProfileSelection | null {
  if (adapter.kind !== 'visium-hd') {
    return null
  }

  if (activeBoundaryCell !== null) {
    return {
      id: activeBoundaryCell.id,
      kind: 'cell',
    }
  }

  if (activeGridCell !== null) {
    return {
      id: activeGridCell.id,
      kind: 'bin',
    }
  }

  return null
}

export function platformRoiCompleteHandler<Handler>(
  adapter: AppPlatformAdapter,
  handlers: {
    readonly image?: Handler
    readonly visiumHd: Handler
    readonly xenium: Handler
  },
): Handler {
  if (adapter.kind === 'visium-hd') {
    return handlers.visiumHd
  }

  if (adapter.kind === 'image' && handlers.image !== undefined) {
    return handlers.image
  }

  return handlers.xenium
}

export async function loadPlatformBoundaryElements(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadBoundaryElements: BoundaryElementsLoader
    // An image's imported segmentation, the only outlines an image has.
    readonly importedSegmentation?: ImportedSegmentation | null
  },
  ...args: Parameters<BoundaryElementsLoader>
): ReturnType<BoundaryElementsLoader> {
  const [baseUrl, bbox, options = {}] = args

  if (adapter.kind === 'image') {
    return dependencies.importedSegmentation === undefined ||
      dependencies.importedSegmentation === null
      ? { elements: [] }
      : dependencies.importedSegmentation.outlines(bbox, options)
  }

  if (
    adapter.kind !== 'h5ad' &&
    adapter.kind !== 'visium-hd' &&
    adapter.kind !== 'visium' &&
    adapter.kind !== 'spatialdata' &&
    adapter.kind !== 'atera' &&
    adapter.kind !== 'merscope' &&
    adapter.kind !== 'cosmx'
  ) {
    return dependencies.loadBoundaryElements(baseUrl, bbox, options)
  }

  const dataset = await dependencies.getSpatialDataset(baseUrl)
  const meta = await dataset.meta()

  if (!meta.capabilities.cellBoundaries) {
    return { elements: [] }
  }

  return options.plane === undefined
    ? dataset.elements(bbox)
    : dataset.elements(bbox, { plane: options.plane })
}

// Box reads in flight at once for a dataset without its own read for given
// cells.
const CELL_OUTLINE_BOX_READS = 3

// The outlines of a page of cells for the Cell Query pictures (plan 23-H):
// one read where the dataset has one for given cells (Xenium), otherwise the
// Cell card's box read around each cell, a few at a time.
export async function loadPlatformCellOutlines(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadBoundaryElements: BoundaryElementsLoader
  },
  baseUrl: string,
  cells: readonly CellOutlineRequest[],
  options: { readonly signal?: AbortSignal } = {},
): Promise<ReadonlyMap<string, SpatialElement>> {
  const found = new Map<string, SpatialElement>()

  if (adapter.kind === 'image' || cells.length === 0) {
    return found
  }

  const dataset = await dependencies.getSpatialDataset(baseUrl)
  const meta = await dataset.meta()

  if (!meta.capabilities.cellBoundaries) {
    return found
  }

  if (isCellOutlineDataset(dataset)) {
    for (const element of await dataset.cellOutlines(cells, options)) {
      found.set(String(element.id), element)
    }
    return found
  }

  let next = 0
  const readNext = async (): Promise<void> => {
    while (next < cells.length && options.signal?.aborted !== true) {
      const cell = cells[next]
      next += 1
      if (cell === undefined) continue
      const batch = await loadPlatformBoundaryElements(
        adapter,
        dependencies,
        baseUrl,
        cell.bbox,
        options,
      )
      const element = batch.elements.find((candidate) => candidate.id === cell.id)
      if (element !== undefined) found.set(cell.id, element)
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CELL_OUTLINE_BOX_READS, cells.length) }, readNext),
  )
  return found
}

export async function loadPlatformNucleusBoundaryElements(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
  },
  ...args: Parameters<BoundaryElementsLoader>
): ReturnType<BoundaryElementsLoader> {
  const [baseUrl, bbox] = args

  if (
    adapter.kind !== 'visium-hd' &&
    adapter.kind !== 'atera' &&
    adapter.kind !== 'xenium' &&
    adapter.kind !== 'spatialdata'
  ) {
    return { elements: [] }
  }

  const dataset = await dependencies.getSpatialDataset(baseUrl)
  const meta = await dataset.meta()
  const hasNucleusSegmentation =
    meta.segmentations?.some((segmentation) => segmentation.kind === 'nucleus') ?? false

  if (!hasNucleusSegmentation || !isSpatialSegmentationDataset(dataset)) {
    return { elements: [] }
  }

  return {
    elements: await dataset.segmentationElements('nucleus', bbox),
  }
}

export async function loadPlatformGeneExpression(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly activeBinSize: VisiumHdBinSizeMicrometers | undefined
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadGeneExpression: GeneExpressionLoader
  },
  ...args: Parameters<GeneExpressionLoader>
): ReturnType<GeneExpressionLoader> {
  const [baseUrl, bbox, genes, options = {}] = args
  const { visiumHdBinSizeMicrometers, overviewCells, ...geneExpressionOptions } = options

  if (adapter.kind === 'image') {
    return {
      genes,
      elements: [],
      population: 'all',
      maxCount: 0,
    }
  }

  if (adapter.kind === 'xenium') {
    return dependencies.loadGeneExpression(baseUrl, bbox, genes, {
      ...geneExpressionOptions,
      ...(overviewCells === undefined ? {} : { overviewCells }),
    })
  }

  const dataset = await dependencies.getSpatialDataset(baseUrl)

  if (!isSpatialGeneExpressionDataset(dataset)) {
    throw new Error('Loaded dataset does not expose selected-gene expression.')
  }

  const binSizeMicrometers = visiumHdBinSizeMicrometers ?? dependencies.activeBinSize

  return dataset.geneExpression(bbox, genes, {
    ...geneExpressionOptions,
    ...(adapter.kind === 'visium-hd' && binSizeMicrometers !== undefined
      ? { binSizeMicrometers }
      : {}),
  })
}

// A dataset that reads its own transcripts: Atera's per selected gene,
// SpatialData's from its points element, and MERSCOPE's from
// detected_transcripts.csv. Options a dataset has no use for (Min QV for
// SpatialData and MERSCOPE) are left unread.
interface TranscriptSourceNamed {
  transcriptSourceName(options?: {
    readonly signal?: AbortSignal
  }): Promise<string | null>
}

interface DatasetTranscriptSource {
  transcriptCapabilities(options?: {
    readonly signal?: AbortSignal
  }): Promise<TranscriptCapabilities>
  transcriptAggregates: AteraDataset['transcriptAggregates']
  transcriptViewport: AteraDataset['transcriptViewport']
}

// Whether the platform's transcripts come from the dataset rather than the
// Xenium transcript loaders.
function readsDatasetTranscripts(adapter: AppPlatformAdapter): boolean {
  return adapter.kind === 'atera' || readsWholeTranscripts(adapter)
}

// Whether the dataset holds its transcripts whole, all genes at once
// (SpatialData points, MERSCOPE's CSV), rather than per selected gene.
function readsWholeTranscripts(adapter: AppPlatformAdapter): boolean {
  return (
    (adapter.kind === 'spatialdata' || adapter.kind === 'merscope') &&
    adapter.capabilities.transcripts
  )
}

// Atera, SpatialData and MERSCOPE transcripts come from the dataset; every
// other platform keeps the Xenium transcript loaders.
export async function loadPlatformTranscriptCapabilities(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadTranscriptCapabilities: TranscriptCapabilitiesLoader
  },
  ...args: Parameters<TranscriptCapabilitiesLoader>
): ReturnType<TranscriptCapabilitiesLoader> {
  const [baseUrl, options = {}] = args

  if (!readsDatasetTranscripts(adapter)) {
    return dependencies.loadTranscriptCapabilities(baseUrl, options)
  }

  return (
    await datasetTranscriptSource(dependencies.getSpatialDataset, baseUrl)
  ).transcriptCapabilities(options.signal === undefined ? {} : { signal: options.signal })
}

export async function loadPlatformTranscriptAggregates(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadTranscriptAggregates: TranscriptAggregateLoader
  },
  ...args: Parameters<TranscriptAggregateLoader>
): ReturnType<TranscriptAggregateLoader> {
  const [baseUrl, bbox, options = {}] = args

  if (!readsDatasetTranscripts(adapter)) {
    return dependencies.loadTranscriptAggregates(baseUrl, bbox, options)
  }

  return (
    await datasetTranscriptSource(dependencies.getSpatialDataset, baseUrl)
  ).transcriptAggregates(bbox, {
    featureNames: options.featureNames ?? [],
    ...(options.maxBins === undefined ? {} : { maxBins: options.maxBins }),
    ...(options.minQv === undefined ? {} : { minQv: options.minQv }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
}

// Atera transcripts are all genes, so the gene-only filter does not apply;
// SpatialData points and MERSCOPE transcripts define no gene-only calls
// either.
export async function loadPlatformTranscriptViewport(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadTranscriptViewport: TranscriptViewportLoader
  },
  ...args: Parameters<TranscriptViewportLoader>
): ReturnType<TranscriptViewportLoader> {
  const [baseUrl, bbox, options = {}] = args

  if (!readsDatasetTranscripts(adapter)) {
    return dependencies.loadTranscriptViewport(baseUrl, bbox, options)
  }

  return (
    await datasetTranscriptSource(dependencies.getSpatialDataset, baseUrl)
  ).transcriptViewport(bbox, {
    featureNames: options.featureNames ?? [],
    ...(options.pointLimit === undefined ? {} : { pointLimit: options.pointLimit }),
    ...(options.groupLimit === undefined ? {} : { groupLimit: options.groupLimit }),
    ...(options.minQv === undefined ? {} : { minQv: options.minQv }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
}

// Atera exports the selected genes' transcripts from transcripts.zarr.zip,
// and SpatialData and MERSCOPE the transcripts in the selection, of the
// selected genes when there are any; the other AnnData platforms have no
// transcripts to export.
export async function loadPlatformRoiTranscripts(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadRoiTranscripts: RoiTranscriptsLoader
    readonly selectedGenes: readonly string[]
  },
  ...args: Parameters<RoiTranscriptsLoader>
): ReturnType<RoiTranscriptsLoader> {
  const [baseUrl, selection, options = {}] = args

  if (readsDatasetTranscripts(adapter)) {
    const dataset = await datasetTranscriptSource(dependencies.getSpatialDataset, baseUrl)

    return loadPerGeneRoiTranscripts(
      (bbox, readOptions) => dataset.transcriptViewport(bbox, readOptions),
      selection,
      {
        ...options,
        featureNames: dependencies.selectedGenes,
        allGenesWithoutSelection: readsWholeTranscripts(adapter),
      },
    )
  }

  if (!isAnnDataPlatform(adapter)) {
    return dependencies.loadRoiTranscripts(baseUrl, selection, options)
  }

  throw new Error(
    `${
      adapter.kind === 'merscope' || adapter.kind === 'cosmx'
        ? PLATFORM_NAMES[adapter.kind]
        : adapter.kind === 'visium'
          ? 'Visium'
          : 'H5AD and SpatialData'
    } datasets do not support ROI transcript export.`,
  )
}

// A selection's transcripts for its 3D view (plan 36): Atera's selected genes
// from transcripts.zarr.zip, SpatialData's points and MERSCOPE's transcripts
// (of the selected genes when there are any), Xenium's from
// transcripts.parquet.
export async function loadPlatformRegionTranscripts(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadRegionTranscripts: RegionTranscriptsLoader
  },
  ...args: Parameters<RegionTranscriptsLoader>
): ReturnType<RegionTranscriptsLoader> {
  const [baseUrl, selection, options = {}] = args

  if (readsDatasetTranscripts(adapter)) {
    const dataset = await datasetTranscriptSource(dependencies.getSpatialDataset, baseUrl)

    return loadPerGeneRegionTranscripts(
      (bbox, readOptions) => dataset.transcriptViewport(bbox, readOptions),
      selection,
      { ...options, allGenesWithoutSelection: readsWholeTranscripts(adapter) },
    )
  }

  if (adapter.kind === 'xenium') {
    return dependencies.loadRegionTranscripts(baseUrl, selection, options)
  }

  throw new Error(
    `${PLATFORM_NAMES[adapter.kind]} datasets have no transcripts to show in 3D.`,
  )
}

// Every gene's transcripts in a selection, scanned from the tiles it touches:
// Atera only, whose per-gene reads cannot give every gene (plan 36's
// follow-up).
export async function openPlatformRegionScan(
  adapter: AppPlatformAdapter,
  getSpatialDataset: SpatialDatasetLoader,
  baseUrl: string,
  selection: RoiSelection,
): Promise<TranscriptScan> {
  if (adapter.kind !== 'atera') {
    throw new Error(
      `${PLATFORM_NAMES[adapter.kind]} datasets read every gene without a scan.`,
    )
  }

  const dataset: unknown = await getSpatialDataset(baseUrl)

  if (!hasMethod(dataset, 'transcriptScan')) {
    throw new Error('Loaded dataset cannot scan its transcripts.')
  }

  return (dataset as Pick<AteraDataset, 'transcriptScan'>).transcriptScan(
    normalizeRoiSelection(selection),
  )
}

// Atera's cell histogram counts the selected genes inside the cell outline.
export async function loadPlatformCellTranscriptDistribution(
  adapter: AppPlatformAdapter,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadCellTranscriptDistribution: CellTranscriptDistributionLoader
    readonly selectedGenes: readonly string[]
  },
  ...args: Parameters<CellTranscriptDistributionLoader>
): ReturnType<CellTranscriptDistributionLoader> {
  const [baseUrl, cellId, options = {}] = args

  if (adapter.kind !== 'atera') {
    return dependencies.loadCellTranscriptDistribution(baseUrl, cellId, options)
  }

  const { boundaryPolygon } = options

  if (boundaryPolygon === undefined) {
    throw new Error('Atera cell transcript z distribution needs the cell outline.')
  }

  const dataset = await datasetTranscriptSource(dependencies.getSpatialDataset, baseUrl)

  return loadPerGeneCellTranscriptDistribution(
    (bbox, readOptions) => dataset.transcriptViewport(bbox, readOptions),
    {
      featureNames: dependencies.selectedGenes,
      boundaryPolygon,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.minQv === undefined ? {} : { minQv: options.minQv }),
      ...(options.binCount === undefined ? {} : { binCount: options.binCount }),
    },
  )
}

async function datasetTranscriptSource(
  getSpatialDataset: SpatialDatasetLoader,
  baseUrl: string,
): Promise<DatasetTranscriptSource> {
  const dataset: unknown = await getSpatialDataset(baseUrl)

  if (
    !hasMethod(dataset, 'transcriptCapabilities') ||
    !hasMethod(dataset, 'transcriptAggregates') ||
    !hasMethod(dataset, 'transcriptViewport')
  ) {
    throw new Error('Loaded dataset does not read its own transcripts.')
  }

  return dataset as DatasetTranscriptSource
}

function hasMethod(value: unknown, name: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)[name] === 'function'
  )
}
