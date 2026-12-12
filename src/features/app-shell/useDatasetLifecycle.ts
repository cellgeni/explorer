import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from 'react'
import type {
  RoiDrawMode,
  ViewerMagicLensDetail,
  ViewerTranscriptHoverDetail,
  ViewerViewportDetail,
} from '../../components/ViewerCore'
import { flushSync } from 'react-dom'
import type { FlatMorphologyCanvasImage } from '../../components/MorphologyCanvas'
import {
  ALL_ANNOTATION_GROUP_ID,
  NO_ANNOTATION_GROUP_ID,
} from '../../data/datasetAnnotations'
import type { WarmDatasetForRoiResult } from '../../data/datasetWarmup'
import type { LoadStepReporter } from '../../data/loadProgress'
import {
  collectionChannelSetsFor,
  collectionChannelSettingsFor,
  collectionCustomImagesFor,
  collectionImageFor,
  collectionSegmentFor,
  datasetFileUrl,
  datasetImageFor,
  xeniumMorphologyAbsent,
} from '../../data/datasetFiles'
import type { GeneExpressionDetailMode } from '../../data/geneExpressionLod'
import {
  morphologyImageFromPyramidLoader,
  sameMorphologyChannels,
  withUnitsPending,
  type MorphologyImage,
  type MorphologyImageChannel,
} from '../../data/morphologyImage'
import { type RoiSelection } from '../../data/roiSelection'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import { s3SettingsFromLink, type ShareableState } from '../../data/shareableState'
import { toolFromLink } from '../shell/shellLinkModel'
import {
  datasetManifestAbout,
  manifestDefaultsNotShared,
  manifestDefaultsToShareableState,
  manifestOpening,
  type ManifestOpening,
  imageDatasetChannelIds,
  resolveMorphologyChannelSelection,
  type DatasetManifestAbout,
} from '../dataset/datasetManifestModel'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import { normalizeTranscriptExactPointLimit } from '../../data/transcriptOverlay'
import { telemetryEvent, type TelemetryEvent } from '../../data/telemetry'
import type { FallbackNotifier } from '../../data/fallbackNotice'
import type {
  DatasetMeta,
  GeneExpressionBatch,
  ImageSource,
  Platform,
  SpatialElement,
} from '../../datasets/spatialDataset'
import type { SpatialDataSummary } from '../../datasets/spatialDataDataset'
import type {
  AnalysisEmbeddingKind,
  AnalysisEmbeddingOption,
} from '../../data/analysisEmbeddings'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import { normalizeCellPointScale } from '../../rendering/cellPointStyle'
import type { ObservationColorMode } from '../../rendering/cellStyling'
import {
  DEFAULT_GENE_EXPRESSION_SCORE_MODE,
  overviewCellsToLayerData,
  type GridCellDatum,
  type GeneExpressionColorScale,
  type GeneExpressionScoreMode,
  type OverviewCellDatum,
  type TranscriptDensityColorScale,
  type TranscriptPointColorMode,
} from '../../rendering/deckLayers'
import {
  IDLE_CELL_DETAIL_STATE,
  IDLE_CELL_TRANSCRIPT_DISTRIBUTION_STATE,
  type CellDetailState,
  type CellTranscriptDistributionState,
} from '../cells/cellDetailModel'
import {
  IDLE_ANALYSIS_EMBEDDING_STATE,
  analysisEmbeddingOptionsReady,
  type AnalysisEmbeddingState,
} from '../analysis/analysisEmbeddingModel'
import {
  IDLE_ANNOTATION_GROUP_STATE,
  IDLE_ANNOTATION_STATE,
  annotationGroupLoadFailed,
  annotationGroupLoadReady,
  annotationGroupLoadStarted,
  defaultAnnotationGroupId,
  type AnnotationGroupState,
  type AnnotationState,
} from '../annotations/annotationModel'
import type {
  ExpressionMatrixGenes,
  GeneExpressionScaleDomain,
  GeneExpressionState,
  GenePanelState,
} from '../genes/geneControlsModel'
import {
  EMPTY_GENE_EXPRESSION_SCALE_DOMAIN,
  IDLE_GENE_EXPRESSION_STATE,
  IDLE_GENE_PANEL_STATE,
  genePanelLoadFailed,
  genePanelLoadReady,
  genePanelLoadStarted,
  genePanelMatricesListed,
  genePanelWithMatrix,
  parseGeneExpressionColorScale,
  parseGeneExpressionDetailMode,
  parseGeneExpressionScoreMode,
  parseGeneSetsLink,
  type SavedGeneSet,
} from '../genes/geneControlsModel'
import {
  mergeChannelSetDefaults,
  parseChannelSetsLink,
  unmatchedChannelSetChannels,
  type ChannelSet,
} from '../morphology/channelSets'
import {
  channelsToAutoContrastOnLoad,
  createMorphologyChannelSettings,
  defaultEnabledChannelIds,
  mergeMorphologyChannelDefaults,
  unmatchedMorphologyChannelDefaults,
  type MorphologyChannelColors,
  type MorphologyChannelDefaults,
  type MorphologyChannelSetting,
} from '../morphology/morphologyChannels'
import type {
  CustomMorphologyLayer,
  CustomMorphologyLayerLoadState,
} from '../morphology/customMorphologyLayers'
import {
  IDLE_CUSTOM_MORPHOLOGY_LAYER_LOAD_STATE,
  customImagesToOpen,
  type CustomImagesToOpen,
} from '../morphology/customMorphologyLayers'
import { IDLE_MAGIC_LENS_STATE, type MagicLensState } from '../roi/magicLensModel'
import {
  IDLE_ROI_GENE_STATS_STATE,
  IDLE_ROI_GENE_VIEWPORT_WARMUP_STATE,
  IDLE_ROI_STATE,
  IDLE_ROI_TRANSCRIPT_EXPORT_STATE,
  type RoiGeneStatsState,
  type RoiGeneViewportWarmupState,
  type RoiState,
  type RoiTranscriptExportState,
} from '../roi/roiModel'
import { parseGeneSetColorsLink } from '../transcripts/transcriptGeneLegendModel'
import {
  IDLE_TRANSCRIPT_CAPABILITY_STATE,
  IDLE_TRANSCRIPT_LAYER_STATE,
  parseTranscriptDensityColorScale,
  parseTranscriptPointColorMode,
  type TranscriptCapabilityState,
  type TranscriptLayerState,
} from '../transcripts/transcriptLayerModel'
import type {
  AnnotationGroupLoader,
  DatasetOverviewLoader,
  SpatialDatasetDetector,
  SpatialDatasetLoader,
  DatasetWarmupLoader,
  GenePanelLoader,
  MorphologyImageLoader,
} from './appDependencies'
import {
  abortActiveRequest,
  clearTimeoutRef,
  formatElapsed,
  invalidateLatestRequest,
  isAbortError,
  readTimestamp,
  shortDatasetLabel,
  startLatestRequest,
  type DatasetLoadProgress,
  type DebugLogAppendOptions,
} from './appRuntimeModel'
import { orbitCameraFromLink, type OrbitCamera } from '../../components/orbitCamera'
import { regionViewFromLink, type RegionView } from '../region3d/regionViewLink'
import { parseObservationColorMode, sharedObservationColorMode } from './appShellModel'
import {
  IDLE_BOUNDARY_LOAD_STATE,
  IDLE_CELL_FEATURE_MATRIX_CAPABILITY_STATE,
  IDLE_DATASET_DIAGNOSTICS_STATE,
  IDLE_DATASET_LOAD_STATE,
  IDLE_DATASET_WARMUP_STATE,
  IDLE_MORPHOLOGY_LOAD_STATE,
  cellFeatureMatrixCapabilityReady,
  datasetLoadFailed,
  datasetLoadReady,
  datasetLoadStarted,
  datasetWarmupFailed,
  datasetWarmupReady,
  datasetWarmupStarted,
  morphologyLoadFailed,
  morphologyLoadReady,
  morphologyLoadStarted,
  type BoundaryLoadState,
  type CellFeatureMatrixCapabilityState,
  type DatasetDiagnosticsState,
  type DatasetLoadState,
  type DatasetWarmupState,
  type MorphologyLoadState,
} from '../dataset/datasetLoadModel'
import {
  IDLE_VISIUM_HD_CONTROL_STATE,
  visiumHdControlStateFromOverview,
  type VisiumHdControlState,
} from '../dataset/visiumHdModel'
import {
  IDLE_SPATIALDATA_CONTROL_STATE,
  spatialDataControlReady,
  spatialDataSelectionFromShareable,
  spatialDataViewLogLine,
  type SpatialDataControlState,
} from '../dataset/spatialDataModel'
import {
  IDLE_VISIUM_CONTROL_STATE,
  visiumControlReady,
  visiumImageForLoad,
  visiumUnitsNeedNotice,
  visiumViewFromShareable,
  type VisiumControlState,
  type VisiumSource,
} from '../dataset/visiumModel'
import {
  setImageCellsView,
  setSpatialDataSelection,
  setVisiumView,
  spatialDataSelectionFor,
} from '../../datasets/datasetFactory'
import {
  DATASET_READER_NAMES,
  parseDatasetReader,
  type DatasetReader,
} from '../../datasets/datasetReader'
import { datasetDetectionError } from '../../datasets/datasetDetectionError'
import { DatasetIsCollectionError } from '../../datasets/datasetManifest'
import type {
  AnnDataVisiumSummary,
  GeneReadNote,
  GeneSearchColumns,
} from '../../datasets/h5adDataset'
import type { SpatialDataSelection } from '../../datasets/spatialDataDataset'
import { formatVisiumUnits, type VisiumImageKind } from '../../datasets/visiumFormat'
import { MERSCOPE_BOUNDARIES_AUTOLOAD_MAX_BYTES } from '../../datasets/merscopeFormat'
import { urlFileName } from '../../data/urlFileName'
import { COSMX_BOUNDARIES_AUTOLOAD_MAX_BYTES } from '../../datasets/cosmxFiles'
import type { CosmxSummary } from '../../datasets/cosmxDataset'
import type {
  MerscopeImageChoice,
  MerscopeImageOptions,
  MerscopeImageReadOptions,
  MerscopeSummary,
} from '../../datasets/merscopeDataset'
import {
  formatMerscopeImageSize,
  IDLE_MERSCOPE_IMAGE_STATE,
  merscopeImageByteLength,
  merscopeImageControlReady,
  merscopeImageForLoad,
  type MerscopeImageControlState,
} from '../dataset/merscopeImageModel'
import {
  ateraImageControlReady,
  IDLE_ATERA_IMAGE_STATE,
  parseAteraImageChoice,
  type AteraImageControlState,
} from '../dataset/ateraImageModel'
import {
  createStructuredLoadError,
  readErrorMessage,
  withChosenReader,
  type StructuredLoadError,
} from '../errors/loadErrorModel'
import {
  flatMorphologyImageFromSource,
  isVisiumHdOverviewDataset,
} from './useVisiumHdBinWorkflow'
import { visiumHdOverviewToGridCellColumns } from './visiumHdGridLayerData'
import {
  EMPTY_GRID_CELL_COLUMNS,
  type GridCellColumns,
} from '../../rendering/gridCellColumns'
import { parseGeneScaleRange, type GeneScaleRange } from '../genes/geneScaleRange'
import { displayAddress, readableAddress, type S3Settings } from '../../utils/s3Address'
import { parseCellView } from '../sections/cellsSectionModel'
import { parseImageView } from '../sections/imageSectionModel'
import type { AnnotationGroupOption } from '../../data/annotation'
import {
  IDLE_IMAGE_CELLS_STATE,
  imageCellsProgress,
  type ImageCellsState,
} from '../segmentation/imageCellsState'
import type {
  CellMeasurementProgress,
  SegmentedImageSummary,
  SegmentedImageView,
} from '../../datasets/segmentedImageModel'

type Setter<T> = Dispatch<SetStateAction<T>>

// The 3D view's plane stride (`Planes`), for the dataset it was chosen on.
export interface DatasetPlaneStride {
  readonly datasetUrl: string | null
  readonly stride: number
}

// A selection's 3D view's camera and settings, for the dataset (plan 36).
export interface DatasetRegionView {
  readonly datasetUrl: string | null
  readonly view: RegionView
}

// The image's 3D view's camera, for the dataset it was moved on (plan 9).
export interface DatasetVolumeCamera {
  readonly datasetUrl: string | null
  readonly camera: OrbitCamera
}

interface MutableRef<T> {
  current: T
}

interface QueueAutoContrastOptions {
  readonly requestId?: number
  readonly signal?: AbortSignal
}

type QueueAutoContrast = (
  channels: readonly MorphologyImageChannel[],
  options?: QueueAutoContrastOptions,
) => void

// A load's reads of the dataset it opens stop when the load is cancelled,
// unless another part of the viewer waits on them too.
interface LoadReadOptions {
  readonly signal?: AbortSignal
}

interface H5adLifecycleDataset {
  overview(options?: LoadReadOptions): Promise<readonly CellOverviewPoint[]>
  genePanel(options?: LoadReadOptions): Promise<readonly string[]>
  geneAliases?(options?: LoadReadOptions): Promise<ReadonlyMap<string, string>>
  geneSearchColumns?(options?: LoadReadOptions): Promise<GeneSearchColumns>
  // The expression matrices a table's gene numbers can be read from, as
  // paths (AnnData tables), and one matrix's genes.
  expressionMatrices?(options?: LoadReadOptions): Promise<readonly string[]>
  expressionGenes?(
    matrix: string,
    options?: LoadReadOptions,
  ): Promise<ExpressionMatrixGenes>
  annotationGroups(options?: LoadReadOptions): Promise<readonly AnnotationGroupOption[]>
  embeddingOptions(options?: LoadReadOptions): Promise<readonly AnalysisEmbeddingOption[]>
  metadataTracks(
    options?: LoadReadOptions,
  ): Promise<readonly ContinuousCellMetadataTrack[]>
  // Why colouring by a gene is slow, from the matrix's layout.
  geneReadNote?(options?: LoadReadOptions): Promise<GeneReadNote | null>
}

interface SpatialDataSummaryDataset {
  summary(options?: LoadReadOptions): Promise<SpatialDataSummary>
}

interface MerscopeSummaryDataset {
  summary(options?: LoadReadOptions): Promise<MerscopeSummary>
}

interface CosmxSummaryDataset {
  summary(options?: LoadReadOptions): Promise<CosmxSummary>
}

interface MerscopeImageDataset {
  imageOptions(): Promise<MerscopeImageOptions | null>
  imageSource(
    choice: MerscopeImageChoice,
    options?: MerscopeImageReadOptions,
  ): Promise<ImageSource>
}

// What a dataset opens with: a shared link's state. Its annotationColors are
// the colours a link changed, or, for a collection dataset, every class
// colour kept from the one before.
export type DatasetOpeningState = ShareableState

// A change of the dataset on screen's view (Visium library or off-tissue
// spots; SpatialData table, coordinate system or image; Atera or MERSCOPE
// image) reloads its URL with the view it asks for. The load holds the view
// and sets it for the URL when it replaces the view on screen, so until then
// the view on screen, its link and its reads stay as they are. A reload
// cancelled or failed before then is dropped with its view (15.1-F).
export interface DatasetViewChange {
  // What the reload opens with in place of a link's state: the Visium
  // library and image, or the Atera or MERSCOPE image, and what carries over.
  readonly shareableState?: DatasetOpeningState
  // The SpatialData table, coordinate system, image and units to open.
  readonly spatialDataSelection?: SpatialDataSelection
  // An image's cells view to open (plan 34-D1), or null for the image alone.
  readonly imageCellsView?: SegmentedImageView | null
  // Puts the change's control back on the view on screen.
  readonly restoreControl: () => void
}

// `reader` is the one chosen for the address in place of detection; a view
// change keeps the reader of the dataset on screen.
export type StartDatasetLoad = (
  datasetUrl: string,
  loadImage: boolean,
  viewChange?: DatasetViewChange,
  reader?: DatasetReader | null,
) => Promise<void>

export interface VisiumLifecycleDataset extends H5adLifecycleDataset {
  meta(): Promise<DatasetMeta>
  visiumSummary(options?: LoadReadOptions): Promise<AnnDataVisiumSummary | null>
  tissueImage(kind: VisiumImageKind): Promise<ImageSource | null>
}

interface AteraMorphologyDataset {
  morphologyUrl(): Promise<string | null>
  morphology3dUrl(): Promise<string | null>
}

interface UseDatasetLifecycleCallbacks {
  readonly appendDebugEvent: (message: string, options?: DebugLogAppendOptions) => void
  readonly appendFallbackNotice: FallbackNotifier
  // A load commits: the dataset it opens replaces the one on screen.
  readonly onBeforeDatasetLoad?: (datasetUrl: string) => void
  // The dataset address turned out to be a dataset collection, read at
  // `collectionUrl`. Without this the load fails, saying to open it with
  // collection=; with it the load is dropped as Cancel drops it, reporting
  // nothing, for the page to open the collection instead.
  readonly onDatasetIsCollection?: (collectionUrl: string, datasetUrl: string) => void
  readonly queueAutoContrast: QueueAutoContrast
  readonly recordTelemetry: (event: TelemetryEvent) => void
}

interface UseDatasetLifecycleControls {
  // A dataset is ready on screen, so a new load keeps it until the new one
  // is ready (15.1-F).
  readonly isDatasetLoaded: boolean
  // A load with nothing on screen is under way, for Cancel (15.3-D).
  readonly isDatasetLoading: boolean
  // The link's dataset waits while this is true, such as while the link's
  // collection, which can pair an image with it, is read.
  readonly initialDatasetLoadHeld?: boolean
}

interface UseDatasetLifecycleInitialState {
  readonly initialShareableState: ShareableState
}

interface UseDatasetLifecycleLoaders {
  readonly detectSpatialDataset: SpatialDatasetDetector
  readonly getSpatialDataset: SpatialDatasetLoader
  readonly loadAnnotationGroups: AnnotationGroupLoader
  readonly loadDatasetOverview: DatasetOverviewLoader
  readonly loadGenePanel: GenePanelLoader
  readonly loadMorphologyImage: MorphologyImageLoader
  readonly warmDatasetForRoi: DatasetWarmupLoader
}

interface UseDatasetLifecycleRefs {
  readonly analysisEmbeddingAbortRef: MutableRef<AbortController | null>
  readonly analysisEmbeddingRequestIdRef: MutableRef<number>
  readonly autoContrastChannelIdsRef: MutableRef<Set<string>>
  readonly boundaryAbortRef: MutableRef<AbortController | null>
  readonly boundaryRequestIdRef: MutableRef<number>
  readonly boundaryViewportKeyRef: MutableRef<string | null>
  readonly nucleusBoundaryAbortRef?: MutableRef<AbortController | null>
  readonly nucleusBoundaryRequestIdRef?: MutableRef<number>
  readonly nucleusBoundaryViewportKeyRef?: MutableRef<string | null>
  readonly cellDetailAbortRef: MutableRef<AbortController | null>
  readonly cellDetailRequestIdRef: MutableRef<number>
  readonly cellFeatureMatrixCapabilityKeyRef: MutableRef<string | null>
  readonly cellTranscriptDistributionAbortRef: MutableRef<AbortController | null>
  readonly cellTranscriptDistributionRequestIdRef: MutableRef<number>
  readonly customMorphologyLayerAbortRef: MutableRef<AbortController | null>
  readonly customMorphologyLayerRequestIdRef: MutableRef<number>
  readonly datasetAbortRef: MutableRef<AbortController | null>
  readonly datasetWarmupAbortRef: MutableRef<AbortController | null>
  readonly diagnosticsAbortRef: MutableRef<AbortController | null>
  readonly didApplyInitialDatasetUrlRef: MutableRef<boolean>
  readonly geneExpressionAbortRef: MutableRef<AbortController | null>
  readonly geneExpressionRequestIdRef: MutableRef<number>
  readonly geneExpressionViewportKeyRef: MutableRef<string | null>
  readonly initialShareableStateRef: MutableRef<DatasetOpeningState | null>
  readonly initialSharedRoiSelectionRef: MutableRef<RoiSelection | null>
  readonly initialShouldLoadMorphologyRef: MutableRef<boolean>
  readonly lastViewportDetailRef: MutableRef<ViewerViewportDetail | null>
  readonly loadRequestIdRef: MutableRef<number>
  readonly magicLensAbortRef: MutableRef<AbortController | null>
  readonly magicLensDebounceRef: MutableRef<number | null>
  readonly magicLensLastDetailRef: MutableRef<ViewerMagicLensDetail | null>
  readonly magicLensLastQueryKeyRef: MutableRef<string | null>
  readonly magicLensRequestIdRef: MutableRef<number>
  readonly roiAbortRef: MutableRef<AbortController | null>
  readonly roiGeneViewportWarmupAbortRef: MutableRef<AbortController | null>
  readonly roiGeneViewportWarmupKeyRef: MutableRef<string | null>
  readonly roiGeneViewportWarmupTimeoutRef: MutableRef<number | null>
  readonly roiRequestIdRef: MutableRef<number>
  readonly roiTranscriptExportAbortRef: MutableRef<AbortController | null>
  readonly roiTranscriptExportRequestIdRef: MutableRef<number>
  readonly startDatasetLoadRef: MutableRef<StartDatasetLoad | null>
  readonly transcriptAbortRef: MutableRef<AbortController | null>
  readonly transcriptCapabilityAbortRef: MutableRef<AbortController | null>
  readonly transcriptCapabilityRequestIdRef: MutableRef<number>
  readonly transcriptRequestIdRef: MutableRef<number>
  readonly transcriptViewportKeyRef: MutableRef<string | null>
  // Visium HD bin-size and LOD reads, which have no abort controller.
  readonly visiumHdBinRequestIdRef: MutableRef<number>
}

interface UseDatasetLifecycleSetters {
  readonly setAnalysisEmbeddingState: Setter<AnalysisEmbeddingState<StructuredLoadError>>
  readonly setAnnotationColors: Setter<Readonly<Record<string, string>>>
  readonly setAnnotationGroupState: Setter<AnnotationGroupState<StructuredLoadError>>
  readonly setAnnotationState: Setter<AnnotationState<StructuredLoadError>>
  readonly setHiddenAnnotationIds: Setter<readonly string[]>
  readonly setHiddenAnnotationSetIds: Setter<readonly string[]>
  readonly setCellMetadataTracks: Setter<readonly ContinuousCellMetadataTrack[]>
  readonly setSelectedCellMetadataTrackId: Setter<string | null>
  // Applied only from dataset manifest defaults.
  readonly setCellBoundaryOpacity?: Setter<number>
  readonly setCellFillOpacity?: Setter<number>
  readonly setImageLayerOpacity?: Setter<number>
  readonly setShowTranscriptOverlay?: Setter<boolean>
  // From manifest defaults and from a link's state, such as a collection's.
  readonly setCellPointScale?: Setter<number>
  // The dataset the 3D view is open for, which shows it once its image is a
  // z-stack.
  readonly setVolumeViewDatasetUrl?: Setter<string | null>
  // The plane stride its 3D view reads the stack at (`Planes`).
  readonly setVolumePlaneStride?: Setter<DatasetPlaneStride | null>
  readonly setVolumeCamera?: Setter<DatasetVolumeCamera | null>
  readonly setRegionView?: Setter<DatasetRegionView | null>
  // The dataset the 3D view of cells is open for, which shows it once its
  // cells are placed in 3D.
  readonly setCellViewDatasetUrl?: Setter<string | null>
  // The dataset the selection's 3D view (plan 36) is open for.
  readonly setRegionViewDatasetUrl?: Setter<string | null>
  // Whether the dataset's channels are drawn in their loaded tiles' window
  // while they are auto-contrasted: from its link, else its manifest.
  readonly setProvisionalContrast?: Setter<boolean>
  // What the info drawer shows about a dataset with a manifest.
  readonly setDatasetAbout?: Setter<DatasetManifestAbout | null>
  // The manifest's defaults, which the dataset's links leave out.
  readonly setDatasetManifestDefaults?: Setter<ShareableState>
  // The custom image layers the dataset opens with: a link's, else its
  // manifest's.
  readonly setCustomImagesToOpen?: Setter<CustomImagesToOpen | null>
  // The camera and annotation set the dataset's manifest opens it with,
  // where a link for it names neither.
  readonly setManifestOpening?: (opening: ManifestOpening | null) => void
  readonly setAutoContrastChannelIds: Setter<readonly string[]>
  readonly setBoundaryElements: Setter<readonly SpatialElement[]>
  readonly setNucleusBoundaryElements?: Setter<readonly SpatialElement[]>
  readonly setBoundaryState: Setter<BoundaryLoadState<StructuredLoadError>>
  readonly setNucleusBoundaryState?: Setter<BoundaryLoadState<StructuredLoadError>>
  readonly setCellDetailState: Setter<CellDetailState<StructuredLoadError>>
  readonly setCellFeatureMatrixCapabilityState: Setter<CellFeatureMatrixCapabilityState>
  readonly setCellTranscriptDistributionState: Setter<
    CellTranscriptDistributionState<StructuredLoadError>
  >
  readonly setCurrentViewportDetail: Setter<ViewerViewportDetail | null>
  readonly setCustomMorphologyLayerState: Setter<
    CustomMorphologyLayerLoadState<StructuredLoadError>
  >
  readonly setCustomMorphologyLayers: Setter<readonly CustomMorphologyLayer[]>
  readonly setCustomImageLayerOpacities: Setter<Readonly<Record<string, number>>>
  readonly setDatasetUrl: (datasetUrl: string) => void
  // The address field's reader menu.
  readonly setDatasetReader?: (reader: DatasetReader | null) => void
  // The S3 endpoint settings beside the address field.
  readonly setS3Settings?: (settings: S3Settings) => void
  readonly setDatasetPlatform: Setter<Platform | null>
  readonly setDatasetWarmupState: Setter<DatasetWarmupState>
  readonly setDiagnosticsState: Setter<DatasetDiagnosticsState<StructuredLoadError>>
  readonly setGeneExpressionBatch: Setter<GeneExpressionBatch | null>
  readonly setGeneExpressionColorScale: Setter<GeneExpressionColorScale>
  readonly setGeneExpressionDetailMode: Setter<GeneExpressionDetailMode>
  readonly setGeneExpressionScaleDomain: Setter<GeneExpressionScaleDomain>
  readonly setGeneExpressionScaleRange: Setter<GeneScaleRange>
  readonly setGeneExpressionScoreMode: Setter<GeneExpressionScoreMode>
  readonly setGeneExpressionState: Setter<GeneExpressionState<StructuredLoadError>>
  readonly setGenePanelState: Setter<GenePanelState<StructuredLoadError>>
  readonly setHoveredTranscript: Setter<ViewerTranscriptHoverDetail | null>
  readonly setLoadState: Setter<DatasetLoadState<StructuredLoadError>>
  readonly setPendingDatasetLoadState: Setter<DatasetLoadState<StructuredLoadError>>
  // The load's current step, for the loading list.
  readonly setDatasetLoadProgress?: Setter<DatasetLoadProgress | null>
  readonly setMagicLensActive: Setter<boolean>
  readonly setMagicLensState: Setter<MagicLensState<StructuredLoadError>>
  readonly setManualTranscriptExactRequestKey: Setter<string | null>
  readonly setMeasurementEnabled: Setter<boolean>
  readonly setMeasurementResetKey: Setter<number>
  readonly setFlatMorphologyImage: Setter<FlatMorphologyCanvasImage | null>
  readonly setMorphologyChannelSettings: Setter<readonly MorphologyChannelSetting[]>
  readonly setMorphologyImage: Setter<MorphologyImage | null>
  readonly setMorphologyState: Setter<MorphologyLoadState<StructuredLoadError>>
  readonly setObservationColorMode: Setter<ObservationColorMode>
  readonly setOverviewCells: Setter<readonly OverviewCellDatum[]>
  readonly setPinnedTranscript: Setter<ViewerTranscriptHoverDetail | null>
  readonly setRoiGeneStatsState: Setter<RoiGeneStatsState<StructuredLoadError>>
  readonly setRoiGeneViewportWarmupState: Setter<RoiGeneViewportWarmupState>
  readonly setRoiMode: Setter<RoiDrawMode>
  readonly setRoiName: Setter<string>
  readonly setRoiState: Setter<RoiState<StructuredLoadError>>
  readonly setRoiTranscriptExportState: Setter<
    RoiTranscriptExportState<StructuredLoadError>
  >
  readonly setSelectedAnnotationGroupId: Setter<string>
  readonly setSelectedCell: Setter<OverviewCellDatum | null>
  readonly setSelectedGridCell: Setter<GridCellDatum | null>
  readonly setSelectedEmbeddingKind: Setter<AnalysisEmbeddingKind>
  readonly setSavedGeneSets: Setter<readonly SavedGeneSet[]>
  // Point color › Gene set's edited set colours, which go with the sets
  // (plan 5.1, D3).
  readonly setTranscriptGeneSetColors?: Setter<Readonly<Record<string, string>>>
  // The image's channel sets (plan 44), from the link or the manifest and
  // collection.
  readonly setSavedChannelSets?: Setter<readonly ChannelSet[]>
  // Segment Region's settings (plan 45, M2), from the link or the manifest
  // or collection.
  readonly setLinkedSegmentSettings?: Setter<string | null>
  readonly setSelectedGenes: Setter<readonly string[]>
  readonly setShowCellBoundaries: Setter<boolean>
  readonly setShowNucleusBoundaries: Setter<boolean>
  readonly setSpatialGridCells: Setter<GridCellColumns>
  readonly setTranscriptCapabilityState: Setter<
    TranscriptCapabilityState<StructuredLoadError>
  >
  readonly setTranscriptDensityColorScale: Setter<TranscriptDensityColorScale>
  readonly setTranscriptExactPointLimit: Setter<number>
  readonly setTranscriptLayerState: Setter<TranscriptLayerState<StructuredLoadError>>
  readonly setTranscriptPointColorMode: Setter<TranscriptPointColorMode>
  readonly setVisiumHdControlState: Setter<VisiumHdControlState>
  readonly setSpatialDataControlState: Setter<SpatialDataControlState>
  readonly setVisiumControlState: Setter<VisiumControlState>
  readonly setMerscopeImageState: Setter<MerscopeImageControlState>
  // The run's detected_transcripts.csv, or null.
  readonly setMerscopeTranscripts: Setter<string | null>
  readonly setAteraImageState: Setter<AteraImageControlState>
  // An image's cells view: its measurement's progress, then its summary.
  readonly setImageCellsState?: Setter<ImageCellsState>
}

// One dataset load (15.1-F). Until it commits, the dataset on screen stays,
// with its requests, state and view; what the load would set is queued.
// Committing makes its controller the dataset's (datasetAbortRef) and gives
// it a new loadRequestIdRef value, which other workflows use to tell stale
// results.
interface PendingDatasetLoad {
  readonly url: string
  readonly controller: AbortController
  datasetRequestId: number | null
  readonly queued: (() => void)[]
  // Set the views the load opens for its URL, first thing when it commits,
  // so reads by URL alone go to them from then on (EXP-002).
  readonly views: (() => void)[]
  // The change of the view on screen this load makes, if any. It is
  // dropped with the load if the load is cancelled or fails first.
  readonly viewChange: DatasetViewChange | undefined
  // The reader chosen for the address, or null for detection.
  readonly reader: DatasetReader | null
}

interface UseDatasetLifecycleOptions {
  readonly callbacks: UseDatasetLifecycleCallbacks
  readonly controls: UseDatasetLifecycleControls
  readonly initialState: UseDatasetLifecycleInitialState
  readonly loaders: UseDatasetLifecycleLoaders
  readonly refs: UseDatasetLifecycleRefs
  readonly setters: UseDatasetLifecycleSetters
}

interface UseDatasetLifecycleResult {
  // Cancel in the loading list (15.3-D). A load that would replace the
  // dataset on screen is dropped and that dataset stays; a load with nothing
  // on screen goes back to no dataset.
  readonly cancelDatasetLoad: () => void
  // Closes the dataset on screen, and any being opened in its place, as a
  // failed load that `error` explains: the start screen shows it. For a
  // dataset whose bucket credentials were disconnected or replaced
  // (s3AccessCleanup.ts).
  readonly closeDataset: (url: string, error: Error) => void
  readonly handleDatasetSubmit: (event: FormEvent<HTMLFormElement>) => void
  // The reader the dataset on screen was opened with, or null when it was
  // detected: the link's reader=.
  readonly openDatasetReader: DatasetReader | null
}

export function useDatasetLifecycle({
  callbacks: {
    appendDebugEvent,
    appendFallbackNotice,
    onBeforeDatasetLoad,
    onDatasetIsCollection,
    queueAutoContrast,
    recordTelemetry,
  },
  controls: { isDatasetLoaded, isDatasetLoading, initialDatasetLoadHeld = false },
  initialState: { initialShareableState },
  loaders: {
    detectSpatialDataset,
    getSpatialDataset,
    loadAnnotationGroups,
    loadDatasetOverview,
    loadGenePanel,
    loadMorphologyImage,
    warmDatasetForRoi,
  },
  refs: {
    analysisEmbeddingAbortRef,
    analysisEmbeddingRequestIdRef,
    autoContrastChannelIdsRef,
    boundaryAbortRef,
    boundaryRequestIdRef,
    boundaryViewportKeyRef,
    cellDetailAbortRef,
    cellDetailRequestIdRef,
    cellFeatureMatrixCapabilityKeyRef,
    cellTranscriptDistributionAbortRef,
    cellTranscriptDistributionRequestIdRef,
    customMorphologyLayerAbortRef,
    customMorphologyLayerRequestIdRef,
    datasetAbortRef,
    datasetWarmupAbortRef,
    diagnosticsAbortRef,
    didApplyInitialDatasetUrlRef,
    geneExpressionAbortRef,
    geneExpressionRequestIdRef,
    geneExpressionViewportKeyRef,
    initialShareableStateRef,
    initialSharedRoiSelectionRef,
    initialShouldLoadMorphologyRef,
    lastViewportDetailRef,
    loadRequestIdRef,
    magicLensAbortRef,
    magicLensDebounceRef,
    magicLensLastDetailRef,
    magicLensLastQueryKeyRef,
    magicLensRequestIdRef,
    nucleusBoundaryAbortRef,
    nucleusBoundaryRequestIdRef,
    nucleusBoundaryViewportKeyRef,
    roiAbortRef,
    roiGeneViewportWarmupAbortRef,
    roiGeneViewportWarmupKeyRef,
    roiGeneViewportWarmupTimeoutRef,
    roiRequestIdRef,
    roiTranscriptExportAbortRef,
    roiTranscriptExportRequestIdRef,
    startDatasetLoadRef,
    transcriptAbortRef,
    transcriptCapabilityAbortRef,
    transcriptCapabilityRequestIdRef,
    transcriptRequestIdRef,
    transcriptViewportKeyRef,
    visiumHdBinRequestIdRef,
  },
  setters: {
    setAnalysisEmbeddingState,
    setAnnotationColors,
    setAnnotationGroupState,
    setAnnotationState,
    setHiddenAnnotationIds,
    setHiddenAnnotationSetIds,
    setCellMetadataTracks,
    setSelectedCellMetadataTrackId,
    setCellBoundaryOpacity,
    setCellFillOpacity,
    setCellPointScale,
    setVolumeViewDatasetUrl,
    setVolumePlaneStride,
    setVolumeCamera,
    setRegionView,
    setCellViewDatasetUrl,
    setRegionViewDatasetUrl,
    setImageLayerOpacity,
    setShowTranscriptOverlay,
    setProvisionalContrast,
    setDatasetAbout,
    setDatasetManifestDefaults,
    setCustomImagesToOpen,
    setManifestOpening,
    setAutoContrastChannelIds,
    setBoundaryElements,
    setNucleusBoundaryElements,
    setNucleusBoundaryState,
    setBoundaryState,
    setCellDetailState,
    setCellFeatureMatrixCapabilityState,
    setCellTranscriptDistributionState,
    setCurrentViewportDetail,
    setCustomMorphologyLayerState,
    setCustomMorphologyLayers,
    setCustomImageLayerOpacities,
    setDatasetUrl,
    setDatasetReader,
    setS3Settings,
    setDatasetPlatform,
    setDatasetWarmupState,
    setDiagnosticsState,
    setGeneExpressionBatch,
    setGeneExpressionColorScale,
    setGeneExpressionDetailMode,
    setGeneExpressionScaleDomain,
    setGeneExpressionScaleRange,
    setGeneExpressionScoreMode,
    setGeneExpressionState,
    setGenePanelState,
    setHoveredTranscript,
    setLoadState,
    setPendingDatasetLoadState,
    setDatasetLoadProgress,
    setMagicLensActive,
    setMagicLensState,
    setManualTranscriptExactRequestKey,
    setMeasurementEnabled,
    setMeasurementResetKey,
    setFlatMorphologyImage,
    setMorphologyChannelSettings,
    setMorphologyImage,
    setMorphologyState,
    setObservationColorMode,
    setOverviewCells,
    setPinnedTranscript,
    setRoiGeneStatsState,
    setRoiGeneViewportWarmupState,
    setRoiMode,
    setRoiName,
    setRoiState,
    setRoiTranscriptExportState,
    setSelectedAnnotationGroupId,
    setSelectedCell,
    setSelectedGridCell,
    setSelectedEmbeddingKind,
    setSavedGeneSets,
    setTranscriptGeneSetColors,
    setSavedChannelSets,
    setLinkedSegmentSettings,
    setSelectedGenes,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    setSpatialGridCells,
    setTranscriptCapabilityState,
    setTranscriptDensityColorScale,
    setTranscriptExactPointLimit,
    setTranscriptLayerState,
    setTranscriptPointColorMode,
    setVisiumHdControlState,
    setSpatialDataControlState,
    setVisiumControlState,
    setMerscopeImageState,
    setMerscopeTranscripts,
    setAteraImageState,
    setImageCellsState,
  },
}: UseDatasetLifecycleOptions): UseDatasetLifecycleResult {
  const datasetWarmupRequestIdRef = useRef(0)
  // The load that has not replaced the dataset on screen yet (15.1-F).
  const pendingLoadRef = useRef<PendingDatasetLoad | null>(null)
  // The last load started, pending or committed.
  const latestLoadRef = useRef<PendingDatasetLoad | null>(null)
  // The reader of the dataset on screen, set when a load replaces it.
  const [openDatasetReader, setOpenDatasetReader] = useState<DatasetReader | null>(null)
  const openDatasetReaderRef = useRef<DatasetReader | null>(null)
  // Sets the step of the load under way. A dataset is cached with the
  // reporter it was first opened with, so readers report through this,
  // which reaches whichever load is under way.
  const datasetStepRef = useRef<((step: string) => void) | null>(null)
  const reportDatasetStep: LoadStepReporter = (...step) => {
    appendDebugEvent(...step)
    datasetStepRef.current?.(step[0])
  }

  useEffect(() => {
    if (didApplyInitialDatasetUrlRef.current) {
      return
    }

    didApplyInitialDatasetUrlRef.current = true
    // Before the link's dataset and collection are read: S3 addresses they
    // list read with the link's settings, as the address field does.
    setS3Settings?.(s3SettingsFromLink(initialShareableState))

    if (
      initialShareableState.datasetUrl !== undefined &&
      initialShareableState.datasetUrl.trim() !== ''
    ) {
      setDatasetUrl(displayAddress(initialShareableState.datasetUrl.trim()))
      setDatasetReader?.(parseDatasetReader(initialShareableState.datasetReader))
    }
  }, [
    didApplyInitialDatasetUrlRef,
    initialShareableState,
    setDatasetReader,
    setDatasetUrl,
    setS3Settings,
  ])

  useEffect(() => {
    return () => {
      pendingLoadRef.current?.controller.abort()
      abortActiveRequest(datasetAbortRef)
      abortActiveRequest(datasetWarmupAbortRef)
      abortActiveRequest(diagnosticsAbortRef)
      abortActiveRequest(analysisEmbeddingAbortRef)
      abortActiveRequest(boundaryAbortRef)
      if (nucleusBoundaryAbortRef !== undefined) {
        abortActiveRequest(nucleusBoundaryAbortRef)
      }
      abortActiveRequest(geneExpressionAbortRef)
      abortActiveRequest(roiAbortRef)
      abortActiveRequest(roiTranscriptExportAbortRef)
      abortActiveRequest(transcriptCapabilityAbortRef)
      abortActiveRequest(transcriptAbortRef)
      abortActiveRequest(roiGeneViewportWarmupAbortRef)
      abortActiveRequest(magicLensAbortRef)
      abortActiveRequest(cellDetailAbortRef)
      abortActiveRequest(cellTranscriptDistributionAbortRef)
      abortActiveRequest(customMorphologyLayerAbortRef)
      clearTimeoutRef(magicLensDebounceRef)
      clearTimeoutRef(roiGeneViewportWarmupTimeoutRef)
    }
  }, [
    analysisEmbeddingAbortRef,
    boundaryAbortRef,
    cellDetailAbortRef,
    cellTranscriptDistributionAbortRef,
    datasetAbortRef,
    datasetWarmupAbortRef,
    diagnosticsAbortRef,
    geneExpressionAbortRef,
    magicLensAbortRef,
    magicLensDebounceRef,
    nucleusBoundaryAbortRef,
    roiAbortRef,
    roiGeneViewportWarmupAbortRef,
    roiGeneViewportWarmupTimeoutRef,
    roiTranscriptExportAbortRef,
    customMorphologyLayerAbortRef,
    transcriptAbortRef,
    transcriptCapabilityAbortRef,
  ])

  function startDatasetWarmup(requestedUrl: string, requestId: number) {
    const request = startLatestRequest({
      abortRef: datasetWarmupAbortRef,
      requestIdRef: datasetWarmupRequestIdRef,
    })
    const warmupStartedAt = readTimestamp()
    setDatasetWarmupState(datasetWarmupStarted(requestedUrl))
    appendDebugEvent('Dataset prep started')
    const applyCellFeatureMatrixCapability = (result: WarmDatasetForRoiResult | void) => {
      const capability = result?.cellFeatureMatrix

      if (
        capability === undefined ||
        capability === null ||
        loadRequestIdRef.current !== requestId ||
        !request.isCurrent() ||
        request.signal.aborted
      ) {
        return
      }

      const capabilityKey = `${requestedUrl}:${capability.hasCellMajorCsc}`

      if (cellFeatureMatrixCapabilityKeyRef.current === capabilityKey) {
        return
      }

      cellFeatureMatrixCapabilityKeyRef.current = capabilityKey
      setCellFeatureMatrixCapabilityState(
        cellFeatureMatrixCapabilityReady(requestedUrl, capability.hasCellMajorCsc),
      )

      if (!capability.hasCellMajorCsc) {
        appendDebugEvent(
          'Cell-feature matrix is not CSC; ROI gene stats will use H5 fallback when needed',
          { coalesceKey: 'cell-feature-matrix-csc' },
        )
      }
    }

    void warmDatasetForRoi(requestedUrl, {
      signal: request.signal,
      onCellFeatureMatrixCapability: (capability) => {
        applyCellFeatureMatrixCapability({ cellFeatureMatrix: capability })
      },
    })
      .then((result) => {
        if (
          loadRequestIdRef.current !== requestId ||
          !request.isCurrent() ||
          request.signal.aborted
        ) {
          return
        }

        applyCellFeatureMatrixCapability(result)
        setDatasetWarmupState(datasetWarmupReady(requestedUrl))
        appendDebugEvent(`Dataset prep ready (${formatElapsed(warmupStartedAt)})`)
      })
      .catch((error) => {
        if (
          isAbortError(error) ||
          loadRequestIdRef.current !== requestId ||
          !request.isCurrent() ||
          request.signal.aborted
        ) {
          return
        }

        setDatasetWarmupState(datasetWarmupFailed(requestedUrl))
        appendDebugEvent(`Dataset prep incomplete (${formatElapsed(warmupStartedAt)})`)
      })
      .finally(() => {
        request.complete()
      })
  }

  // Dataset manifest defaults that are not set per platform during the load.
  // Boundary toggles and image channels are applied with the platform's own
  // defaults instead.
  function applyManifestDefaults(defaults: ShareableState) {
    // Already the mode the manifest's genes imply (manifestDefaultsToShareableState),
    // and left out when the link names one.
    const observationColorMode = parseObservationColorMode(defaults.observationColorMode)
    const geneExpressionColorScale = parseGeneExpressionColorScale(
      defaults.geneExpressionColorScale,
    )
    const geneExpressionScoreMode = parseGeneExpressionScoreMode(
      defaults.geneExpressionScoreMode,
    )
    const geneExpressionScaleRange = parseGeneScaleRange(
      defaults.geneExpressionScaleRange,
    )

    if (defaults.selectedGenes !== undefined) {
      setSelectedGenes(defaults.selectedGenes)
    }

    if (observationColorMode !== undefined) {
      setObservationColorMode(observationColorMode)
    }

    if (geneExpressionColorScale !== undefined) {
      setGeneExpressionColorScale(geneExpressionColorScale)
    }

    // Like the colours, kept when the next dataset's manifest sets no range.
    if (geneExpressionScaleRange !== undefined) {
      setGeneExpressionScaleRange(geneExpressionScaleRange)
    }

    if (geneExpressionScoreMode !== undefined) {
      setGeneExpressionScoreMode(geneExpressionScoreMode)
    }

    if (defaults.imageOpacity !== undefined) {
      setImageLayerOpacity?.(defaults.imageOpacity)
    }

    if (defaults.cellFillOpacity !== undefined) {
      setCellFillOpacity?.(defaults.cellFillOpacity)
    }

    if (defaults.cellBoundaryOpacity !== undefined) {
      setCellBoundaryOpacity?.(defaults.cellBoundaryOpacity)
    }

    if (defaults.cellPointScale !== undefined) {
      setCellPointScale?.(defaults.cellPointScale)
    }

    if (defaults.transcriptOverlay !== undefined) {
      setShowTranscriptOverlay?.(defaults.transcriptOverlay)
    }
  }

  async function startDatasetLoad(
    datasetUrl: string,
    loadImage: boolean,
    viewChange?: DatasetViewChange,
    requestedReader: DatasetReader | null = null,
  ) {
    // An S3 address is read at its HTTPS address, with the settings beside
    // the address field; links write it as the S3 address again.
    const requestedUrl = readableAddress(datasetUrl.trim())
    const reader =
      viewChange === undefined ? requestedReader : openDatasetReaderRef.current

    if (requestedUrl !== '') {
      const loadStartedAt = readTimestamp()
      const sharedState = viewChange?.shareableState ?? initialShareableStateRef.current
      const shouldRestoreSharedState =
        sharedState?.datasetUrl !== undefined &&
        sharedState.datasetUrl.trim() === requestedUrl
      const sharedSelectedGenes = shouldRestoreSharedState
        ? (sharedState.selectedGenes ?? [])
        : []
      const sharedSpatialDataSelection = shouldRestoreSharedState
        ? spatialDataSelectionFromShareable(sharedState)
        : {}
      // Opened in place of the one set for the URL, and set for it on commit.
      const spatialDataSelection =
        viewChange?.spatialDataSelection ??
        (Object.keys(sharedSpatialDataSelection).length > 0
          ? sharedSpatialDataSelection
          : undefined)
      if (!shouldRestoreSharedState) {
        initialShareableStateRef.current = null
      }
      appendDebugEvent(`Loading dataset ${shortDatasetLabel(requestedUrl)}`)
      setDatasetLoadProgress?.({
        url: requestedUrl,
        startedAt: loadStartedAt,
        step:
          reader === null
            ? 'Detecting the format'
            : `Checking the ${DATASET_READER_NAMES[reader]} files`,
      })
      const replacedLoad = pendingLoadRef.current
      replacedLoad?.controller.abort()
      // A view change this load replaces never opens, so its control goes
      // back to the view on screen, unless this load is itself a view change,
      // which puts the control back if it fails.
      if (replacedLoad !== null && viewChange === undefined) {
        dropPendingLoad(replacedLoad)
      }
      const load: PendingDatasetLoad = {
        url: requestedUrl,
        controller: new AbortController(),
        datasetRequestId: null,
        queued: [],
        views: [],
        viewChange,
        reader,
      }
      pendingLoadRef.current = load
      latestLoadRef.current = load
      const signal = load.controller.signal
      // Current while pending until another load starts, and once committed
      // until another load commits.
      const isCurrentDatasetLoad = () =>
        !signal.aborted &&
        (load.datasetRequestId === null
          ? pendingLoadRef.current === load
          : loadRequestIdRef.current === load.datasetRequestId)
      const showStep = (step: string) => {
        if (isCurrentDatasetLoad()) {
          setDatasetLoadProgress?.((current) =>
            current?.url === requestedUrl && current.startedAt === loadStartedAt
              ? { ...current, step }
              : current,
          )
        }
      }
      datasetStepRef.current = showStep
      const whenCommitted = (update: () => void) => {
        if (load.datasetRequestId === null) {
          load.queued.push(update)
        } else {
          update()
        }
      }
      const committedRequestId = () => load.datasetRequestId ?? loadRequestIdRef.current
      // Sets a view this load opens for its URL, once the load commits.
      const showViewWhenCommitted = (show: () => void) => {
        if (load.datasetRequestId === null) {
          load.views.push(show)
        } else {
          show()
        }
      }
      // Notices about this dataset; committing clears the old dataset's.
      const notifyFallbackWhenCommitted: FallbackNotifier = (notice) => {
        whenCommitted(() => {
          appendFallbackNotice(notice)
        })
      }
      // The channel sets the dataset opens with, once its manifest is read.
      let openingChannelSets: readonly ChannelSet[] = []
      // Channel settings and set channels that name no channel of the image,
      // such as a misspelt name, are listed in the log.
      const logUnmatchedChannelDefaults = (
        image: MorphologyImage,
        defaults: MorphologyChannelDefaults | undefined,
      ) => {
        const unmatched = unmatchedMorphologyChannelDefaults(
          image.channelLoaders,
          defaults,
        )

        if (unmatched.length > 0) {
          appendDebugEvent(
            `Channel settings that name no channel of the image: ${unmatched.join(', ')}`,
          )
        }

        const unmatchedSetChannels = unmatchedChannelSetChannels(
          image.channelLoaders,
          openingChannelSets,
        )

        if (unmatchedSetChannels.length > 0) {
          appendDebugEvent(
            `Channel sets that name no channel of the image: ${unmatchedSetChannels.join('; ')}`,
          )
        }
      }
      // A SpatialData store that estimates its units from its shapes shows
      // its image at one micrometre per unit first. The placed image then
      // takes its place and keeps its channel settings (plan 10).
      let provisionalImage: MorphologyImage | null = null
      let placedImageLoaded = false
      const loadMorphologyInBackground = (
        load: () => Promise<MorphologyImage | null>,
        options: {
          readonly channelSelection?: readonly string[]
          // Start with up to MAX_DEFAULT_ENABLED_CHANNELS channels on rather
          // than only the first.
          readonly enableFirstChannelsByDefault?: boolean
          readonly skipNativeRgbAutoContrast?: boolean
          readonly channelDefaults?: MorphologyChannelDefaults
          readonly channelColors?: MorphologyChannelColors
          // The image shown until the placed one loads, which reports any
          // error instead.
          readonly provisional?: boolean
        } = {},
      ) => {
        const provisional = options.provisional === true

        void load()
          .then((image) => {
            if (!isCurrentDatasetLoad()) {
              return
            }

            if (!provisional) {
              placedImageLoaded = true
            } else if (image === null || placedImageLoaded) {
              return
            }

            // A SpatialData image opens alongside the cells, so it can be
            // ready while another dataset is still on screen; it is shown
            // once this load replaces that one.
            whenCommitted(() => {
              if (provisional) {
                // The placed image loaded while this one waited to be shown.
                if (placedImageLoaded) {
                  return
                }

                provisionalImage = image
              } else if (provisionalImage !== null) {
                const shown = provisionalImage
                provisionalImage = null

                if (image !== null && sameMorphologyChannels(shown, image)) {
                  setMorphologyImage(image)
                  setMorphologyState(morphologyLoadReady(image.url))
                  appendDebugEvent('Morphology image placed at the dataset units')
                  return
                }

                setMorphologyImage(null)
              }

              if (image === null) {
                setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
                return
              }

              const defaultChannelIds =
                options.enableFirstChannelsByDefault === true
                  ? defaultEnabledChannelIds(image.channelLoaders)
                  : undefined
              const enabledChannelIds =
                options.channelSelection === undefined
                  ? defaultChannelIds
                  : resolveMorphologyChannelSelection(
                      image.channelLoaders,
                      options.channelSelection,
                      defaultChannelIds,
                    )
              const channelSettings = createMorphologyChannelSettings(image, {
                ...(enabledChannelIds === undefined ? {} : { enabledChannelIds }),
                ...(options.channelDefaults === undefined
                  ? {}
                  : { channelDefaults: options.channelDefaults }),
                ...(options.channelColors === undefined
                  ? {}
                  : { channelColors: options.channelColors }),
              })
              logUnmatchedChannelDefaults(image, options.channelDefaults)

              setMorphologyImage(image)
              setMorphologyChannelSettings((current) =>
                mergeMorphologyChannelSettings({
                  baseChannelIds: image.channelLoaders.map((channel) => channel.info.id),
                  currentSettings: current,
                  nextBaseSettings: channelSettings,
                }),
              )
              setMorphologyState(morphologyLoadReady(image.url))
              appendDebugEvent(
                provisional
                  ? 'Morphology image ready at 1 µm per unit until the units are known'
                  : 'Morphology image ready',
              )

              // Stretching R, G, and B independently shifts colour in brightfield
              // (H&E) images, so native RGB keeps its full 0-255 window.
              if (
                options.skipNativeRgbAutoContrast === true &&
                isNativeRgbMorphologyImage(image)
              ) {
                return
              }

              queueAutoContrast(
                channelsToAutoContrastOnLoad(image.channelLoaders, channelSettings),
                { requestId: committedRequestId(), signal },
              )
            })
          })
          .catch((error) => {
            if (provisional || isAbortError(error)) {
              return
            }

            placedImageLoaded = true

            if (!isCurrentDatasetLoad()) {
              return
            }

            whenCommitted(() => {
              if (provisionalImage !== null) {
                provisionalImage = null
                setMorphologyImage(null)
              }

              setMorphologyState(
                morphologyLoadFailed(
                  requestedUrl,
                  createStructuredLoadError('Morphology image', error),
                ),
              )
            })
            appendDebugEvent('Morphology image failed')
          })
      }
      // Replaces the dataset on screen with this load: cancels the old
      // dataset's requests, clears its state, then applies what this load
      // queued.
      const commit = () => {
        if (load.datasetRequestId !== null) {
          return
        }

        datasetAbortRef.current?.abort()
        datasetAbortRef.current = load.controller
        loadRequestIdRef.current += 1
        load.datasetRequestId = loadRequestIdRef.current
        pendingLoadRef.current = null
        openDatasetReaderRef.current = load.reader
        setOpenDatasetReader(load.reader)
        for (const show of load.views.splice(0)) {
          show()
        }
        const clearOpenDataset = () => {
          setPendingDatasetLoadState(IDLE_DATASET_LOAD_STATE)
          onBeforeDatasetLoad?.(requestedUrl)
          invalidateLatestRequest({
            abortRef: datasetWarmupAbortRef,
            requestIdRef: datasetWarmupRequestIdRef,
          })
          abortActiveRequest(diagnosticsAbortRef)
          invalidateLatestRequest({
            abortRef: analysisEmbeddingAbortRef,
            requestIdRef: analysisEmbeddingRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: boundaryAbortRef,
            requestIdRef: boundaryRequestIdRef,
          })
          if (
            nucleusBoundaryAbortRef !== undefined &&
            nucleusBoundaryRequestIdRef !== undefined
          ) {
            invalidateLatestRequest({
              abortRef: nucleusBoundaryAbortRef,
              requestIdRef: nucleusBoundaryRequestIdRef,
            })
          }
          invalidateLatestRequest({
            abortRef: geneExpressionAbortRef,
            requestIdRef: geneExpressionRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: roiAbortRef,
            requestIdRef: roiRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: roiTranscriptExportAbortRef,
            requestIdRef: roiTranscriptExportRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: transcriptCapabilityAbortRef,
            requestIdRef: transcriptCapabilityRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: transcriptAbortRef,
            requestIdRef: transcriptRequestIdRef,
          })
          abortActiveRequest(roiGeneViewportWarmupAbortRef)
          invalidateLatestRequest({
            abortRef: magicLensAbortRef,
            requestIdRef: magicLensRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: cellDetailAbortRef,
            requestIdRef: cellDetailRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: cellTranscriptDistributionAbortRef,
            requestIdRef: cellTranscriptDistributionRequestIdRef,
          })
          invalidateLatestRequest({
            abortRef: customMorphologyLayerAbortRef,
            requestIdRef: customMorphologyLayerRequestIdRef,
          })
          // A bin or LOD read for the old dataset must not land on this one.
          visiumHdBinRequestIdRef.current += 1
          clearTimeoutRef(magicLensDebounceRef)
          clearTimeoutRef(roiGeneViewportWarmupTimeoutRef)
          roiGeneViewportWarmupKeyRef.current = null

          setDatasetPlatform(null)
          setDatasetAbout?.(null)
          setDatasetManifestDefaults?.({})
          setCustomImagesToOpen?.(null)
          setManifestOpening?.(null)
          setVisiumHdControlState(IDLE_VISIUM_HD_CONTROL_STATE)
          setSpatialDataControlState(IDLE_SPATIALDATA_CONTROL_STATE)
          setVisiumControlState(IDLE_VISIUM_CONTROL_STATE)
          setMerscopeImageState(IDLE_MERSCOPE_IMAGE_STATE)
          setMerscopeTranscripts(null)
          setAteraImageState(IDLE_ATERA_IMAGE_STATE)
          setImageCellsState?.(IDLE_IMAGE_CELLS_STATE)
          setDatasetWarmupState(IDLE_DATASET_WARMUP_STATE)
          setCellFeatureMatrixCapabilityState(IDLE_CELL_FEATURE_MATRIX_CAPABILITY_STATE)
          cellFeatureMatrixCapabilityKeyRef.current = null
          setOverviewCells([])
          setSpatialGridCells(EMPTY_GRID_CELL_COLUMNS)
          setGeneExpressionBatch(null)
          setGeneExpressionScaleDomain(EMPTY_GENE_EXPRESSION_SCALE_DOMAIN)
          setMorphologyImage(null)
          setFlatMorphologyImage(null)
          setCustomMorphologyLayers([])
          setCustomImageLayerOpacities({})
          setCustomMorphologyLayerState(IDLE_CUSTOM_MORPHOLOGY_LAYER_LOAD_STATE)
          setMorphologyChannelSettings([])
          autoContrastChannelIdsRef.current.clear()
          setAutoContrastChannelIds([])
          setBoundaryElements([])
          setNucleusBoundaryElements?.([])
          setHoveredTranscript(null)
          setPinnedTranscript(null)
          setManualTranscriptExactRequestKey(null)
          setAnnotationColors(
            shouldRestoreSharedState ? (sharedState?.annotationColors ?? {}) : {},
          )
          setHiddenAnnotationIds([])
          setHiddenAnnotationSetIds([])
          setCellMetadataTracks([])
          setSelectedCellMetadataTrackId(
            shouldRestoreSharedState ? (sharedState?.cellMetadataTrackId ?? null) : null,
          )
          setAnnotationGroupState(IDLE_ANNOTATION_GROUP_STATE)
          setSelectedAnnotationGroupId(ALL_ANNOTATION_GROUP_ID)
          setAnalysisEmbeddingState(IDLE_ANALYSIS_EMBEDDING_STATE)
          setSelectedEmbeddingKind('umap')
          setObservationColorMode(
            shouldRestoreSharedState
              ? (sharedObservationColorMode({
                  linkVersion: sharedState?.linkVersion,
                  observationColorMode: sharedState?.observationColorMode,
                  selectedGenes: sharedSelectedGenes,
                }) ?? 'transcript-count')
              : 'transcript-count',
          )
          setGeneExpressionScoreMode(
            shouldRestoreSharedState
              ? (parseGeneExpressionScoreMode(sharedState?.geneExpressionScoreMode) ??
                  DEFAULT_GENE_EXPRESSION_SCORE_MODE)
              : DEFAULT_GENE_EXPRESSION_SCORE_MODE,
          )
          setGeneExpressionDetailMode(
            shouldRestoreSharedState
              ? (parseGeneExpressionDetailMode(sharedState?.geneExpressionDetailMode) ??
                  'auto')
              : 'auto',
          )
          // A link's colours and limit win; otherwise the current ones stay,
          // including any changed while this load was pending.
          setGeneExpressionColorScale(
            (current) =>
              (shouldRestoreSharedState
                ? parseGeneExpressionColorScale(sharedState?.geneExpressionColorScale)
                : undefined) ?? current,
          )
          setGeneExpressionScaleRange(
            (current) =>
              (shouldRestoreSharedState
                ? parseGeneScaleRange(sharedState?.geneExpressionScaleRange)
                : undefined) ?? current,
          )
          setTranscriptDensityColorScale(
            (current) =>
              (shouldRestoreSharedState
                ? parseTranscriptDensityColorScale(
                    sharedState?.transcriptDensityColorScale,
                  )
                : undefined) ?? current,
          )
          setTranscriptPointColorMode(
            (current) =>
              (shouldRestoreSharedState
                ? parseTranscriptPointColorMode(sharedState?.transcriptPointColorMode)
                : undefined) ?? current,
          )
          setTranscriptExactPointLimit((current) =>
            shouldRestoreSharedState &&
            sharedState?.transcriptExactPointLimit !== undefined
              ? normalizeTranscriptExactPointLimit(sharedState.transcriptExactPointLimit)
              : current,
          )
          // Such as a collection's default for the first dataset it opens.
          setCellPointScale?.((current) =>
            shouldRestoreSharedState && sharedState?.cellPointScale !== undefined
              ? normalizeCellPointScale(sharedState.cellPointScale)
              : current,
          )
          setSelectedGenes(sharedSelectedGenes)
          const sharedGeneSets = shouldRestoreSharedState
            ? parseGeneSetsLink(sharedState?.geneSets)
            : []
          setSavedGeneSets(sharedGeneSets)
          setTranscriptGeneSetColors?.(
            shouldRestoreSharedState
              ? parseGeneSetColorsLink(sharedState?.geneSetColors, sharedGeneSets)
              : {},
          )
          // The load's own, from the link or the manifest, are queued.
          setSavedChannelSets?.([])
          setLinkedSegmentSettings?.(null)
          // A shared link's box, lasso or measure tool stays on (15.2-H).
          const sharedTool =
            shouldRestoreSharedState && sharedState !== null
              ? toolFromLink(sharedState)
              : 'pan'
          setRoiMode(sharedTool === 'box' || sharedTool === 'lasso' ? sharedTool : 'idle')
          setMeasurementEnabled(sharedTool === 'measure')
          setMeasurementResetKey((current) => current + 1)
          setRoiName('ROI 1')
          setRoiState(IDLE_ROI_STATE)
          setRoiGeneStatsState(IDLE_ROI_GENE_STATS_STATE)
          setRoiGeneViewportWarmupState(IDLE_ROI_GENE_VIEWPORT_WARMUP_STATE)
          setRoiTranscriptExportState(IDLE_ROI_TRANSCRIPT_EXPORT_STATE)
          setTranscriptCapabilityState(IDLE_TRANSCRIPT_CAPABILITY_STATE)
          setTranscriptLayerState(IDLE_TRANSCRIPT_LAYER_STATE)
          setMagicLensState(IDLE_MAGIC_LENS_STATE)
          setCellDetailState(IDLE_CELL_DETAIL_STATE)
          setCellTranscriptDistributionState(IDLE_CELL_TRANSCRIPT_DISTRIBUTION_STATE)
          // tool=magic-lens, or lens=1 in a version 1 link.
          setMagicLensActive(sharedTool === 'magic-lens')
          setSelectedCell(null)
          setSelectedGridCell(null)
          setCurrentViewportDetail(null)
          setLoadState(datasetLoadStarted(requestedUrl))
          setMorphologyState(
            loadImage ? morphologyLoadStarted(requestedUrl) : IDLE_MORPHOLOGY_LOAD_STATE,
          )
          setDiagnosticsState(IDLE_DATASET_DIAGNOSTICS_STATE)
          setBoundaryState(IDLE_BOUNDARY_LOAD_STATE)
          setNucleusBoundaryState?.(IDLE_BOUNDARY_LOAD_STATE)
          setGenePanelState(IDLE_GENE_PANEL_STATE)
          setAnnotationState(IDLE_ANNOTATION_STATE)
          setGeneExpressionState(IDLE_GENE_EXPRESSION_STATE)
          magicLensLastDetailRef.current = null
          magicLensLastQueryKeyRef.current = null
          boundaryViewportKeyRef.current = null
          if (nucleusBoundaryViewportKeyRef !== undefined) {
            nucleusBoundaryViewportKeyRef.current = null
          }
          geneExpressionViewportKeyRef.current = null
          transcriptViewportKeyRef.current = null
          lastViewportDetailRef.current = null
          initialSharedRoiSelectionRef.current = shouldRestoreSharedState
            ? (sharedState?.roiSelection ?? null)
            : null
        }

        // Replacing a dataset on screen renders the cleared state first, as a
        // load from nothing does, so effects keyed on the dataset's status
        // and URL see them change, even when the same URL reloads (a Visium
        // library switch).
        if (isDatasetLoaded) {
          flushSync(clearOpenDataset)
        } else {
          clearOpenDataset()
        }

        for (const update of load.queued.splice(0)) {
          update()
        }
      }

      setDatasetUrl(displayAddress(requestedUrl))
      setDatasetReader?.(reader)

      if (isDatasetLoaded) {
        setPendingDatasetLoadState(datasetLoadStarted(requestedUrl))
      } else {
        setPendingDatasetLoadState(IDLE_DATASET_LOAD_STATE)
        commit()
      }

      try {
        const detection = await detectSpatialDataset(requestedUrl, {
          signal,
          ...(reader === null ? {} : { reader }),
        })

        if (!isCurrentDatasetLoad()) {
          return
        }

        if (detection.platform !== 'unknown') {
          showStep(
            detection.platform === 'image'
              ? 'Opening the image'
              : `Opening ${DATASET_READER_NAMES[detection.platform]} dataset`,
          )
        }

        // Dataset manifest defaults sit under a shared link for this dataset:
        // fields the link sets win, the rest come from the manifest. Custom
        // image layers a collection lists for the dataset replace the
        // manifest's.
        const manifest = detection.platform === 'unknown' ? undefined : detection.manifest
        const collectionCustomImages = collectionCustomImagesFor(detection.baseUrl)
        // A collection's channel sets join the manifest's (plan 44); its
        // Segment Region settings replace the manifest's (plan 45, M2).
        const channelSets = mergeChannelSetDefaults(
          manifest?.defaults?.channelSets,
          collectionChannelSetsFor(detection.baseUrl),
        )
        const collectionSegment = collectionSegmentFor(detection.baseUrl)
        const manifestDefaults = manifestDefaultsToShareableState(
          collectionCustomImages === undefined &&
            channelSets === manifest?.defaults?.channelSets &&
            collectionSegment === undefined
            ? manifest?.defaults
            : {
                ...manifest?.defaults,
                ...(collectionCustomImages === undefined
                  ? {}
                  : { customImages: collectionCustomImages }),
                ...(channelSets === undefined ? {} : { channelSets }),
                ...(collectionSegment === undefined
                  ? {}
                  : { segment: collectionSegment }),
              },
        )
        whenCommitted(() => {
          setDatasetAbout?.(datasetManifestAbout(manifest))
          setDatasetManifestDefaults?.(manifestDefaults.state)
        })
        const restoreState: ShareableState = {
          ...manifestDefaults.state,
          ...(shouldRestoreSharedState ? sharedState : {}),
        }
        openingChannelSets = parseChannelSetsLink(restoreState.channelSets)
        const channelSetsToOpen = openingChannelSets
        const segmentSettings = restoreState.segment ?? null
        whenCommitted(() => {
          setSavedChannelSets?.(channelSetsToOpen)
          setLinkedSegmentSettings?.(segmentSettings)
        })
        const customImages = customImagesToOpen(
          manifestDefaults.state,
          shouldRestoreSharedState ? sharedState : null,
        )

        if (customImages.length > 0) {
          whenCommitted(() => {
            setCustomImagesToOpen?.({ datasetUrl: requestedUrl, images: customImages })
          })
        }

        // The colours and windows the manifest and collection set, with the
        // link's colours, which it writes only where they differ, over them.
        const channelDefaults = mergeMorphologyChannelDefaults(
          manifest?.defaults?.channelSettings,
          collectionChannelSettingsFor(detection.baseUrl),
        )
        const channelColors = restoreState.morphologyChannelColors
        const channelDisplay = {
          ...(channelDefaults === undefined ? {} : { channelDefaults }),
          ...(channelColors === undefined ? {} : { channelColors }),
        }
        const channelOptions = {
          ...(restoreState.morphologyEnabledChannelIds === undefined
            ? {}
            : { channelSelection: restoreState.morphologyEnabledChannelIds }),
          ...channelDisplay,
        }
        const restoredPlane = {
          ...(restoreState.morphologyZPlane === undefined
            ? {}
            : { zPlane: restoreState.morphologyZPlane }),
          ...(restoreState.morphologyTimePoint === undefined
            ? {}
            : { timePoint: restoreState.morphologyTimePoint }),
          ...(restoreState.morphologyPosition === undefined
            ? {}
            : { position: restoreState.morphologyPosition }),
        }
        // Each dataset's own: off unless its link or manifest turns it on.
        const provisionalContrast = restoreState.provisionalContrast === true

        whenCommitted(() => {
          setProvisionalContrast?.(provisionalContrast)
        })

        const restoredImageView = parseImageView(restoreState.imageView)

        if (restoredImageView !== undefined) {
          whenCommitted(() => {
            setVolumeViewDatasetUrl?.(restoredImageView === '3d' ? requestedUrl : null)
          })
        }

        // The camera the link's 3D view was left at; one that cannot be
        // read opens the fitted view.
        const restoredCamera = orbitCameraFromLink(restoreState.imageCamera)

        whenCommitted(() => {
          setVolumeCamera?.(
            restoredCamera === null
              ? null
              : { datasetUrl: requestedUrl, camera: restoredCamera },
          )
        })

        // A stride the stack is too shallow for reads every plane
        // (planMorphologyVolumes).
        const restoredPlaneStride = restoreState.imagePlaneStride

        if (restoredPlaneStride !== undefined) {
          whenCommitted(() => {
            setVolumePlaneStride?.({
              datasetUrl: requestedUrl,
              stride: restoredPlaneStride,
            })
          })
        }

        const restoredCellView = parseCellView(restoreState.cellView)

        if (restoredCellView !== undefined) {
          whenCommitted(() => {
            setCellViewDatasetUrl?.(restoredCellView === '3d' ? requestedUrl : null)
          })
        }

        // The selection's transcripts in 3D, once its selection is restored,
        // at the link's camera and settings.
        if (restoreState.roiView !== undefined) {
          const restoredRoiView = restoreState.roiView

          whenCommitted(() => {
            setRegionViewDatasetUrl?.(restoredRoiView === '3d' ? requestedUrl : null)
          })
        }

        const restoredRegionView = regionViewFromLink(restoreState)

        whenCommitted(() => {
          setRegionView?.({ datasetUrl: requestedUrl, view: restoredRegionView })
        })

        if (manifest !== undefined) {
          appendDebugEvent(
            `Using dataset manifest ${shortDatasetLabel(manifest.url)}${
              manifest.name === undefined ? '' : ` (${manifest.name})`
            }`,
          )
          const notShared = manifestDefaultsNotShared(
            manifestDefaults.state,
            shouldRestoreSharedState ? sharedState : null,
          )
          whenCommitted(() => {
            applyManifestDefaults(notShared)
            setManifestOpening?.(manifestOpening(requestedUrl, notShared))
          })
        }

        for (const ignored of manifestDefaults.ignored) {
          notifyFallbackWhenCommitted({
            source: 'Dataset overview',
            message: `The dataset manifest's ${ignored}, so the viewer default is used.`,
            action: 'Use one of the values listed in the dataset manifest documentation.',
            coalesceKey: `manifest-default:${requestedUrl}:${ignored}`,
          })
        }

        // An image, or labels alone, that a collection or the dataset's H5AD
        // manifest pairs with this dataset. Only AnnData tables without an
        // image of their own take one.
        const attachedImage = datasetImageFor(detection.baseUrl)
        const attachedImageSource =
          collectionImageFor(detection.baseUrl) === undefined
            ? 'dataset manifest'
            : 'collection'
        const notifyAttachedImageUnused = (reason: string) => {
          if (attachedImage === undefined) return

          // Labels alone are named in the field "labels", and the image
          // otherwise.
          const field = attachedImage.url === undefined ? 'labels' : 'image'
          const fileUrl = attachedImage.url ?? attachedImage.labels?.url ?? ''

          notifyFallbackWhenCommitted({
            source: 'Morphology image',
            message: `The ${attachedImageSource} pairs ${shortDatasetLabel(fileUrl)} with this dataset, but ${reason}, so it is not shown.`,
            action: `Remove "${field}" from the ${attachedImageSource === 'collection' ? 'collection entry' : 'dataset manifest'}, or name the AnnData table instead.`,
            coalesceKey: `attached-image-unused:${requestedUrl}`,
          })
        }

        if (detection.platform !== 'h5ad' && detection.platform !== 'unknown') {
          notifyAttachedImageUnused('only AnnData datasets take an image this way')
        }

        // A dataset's pyramid image, loaded in the background.
        // `provisional` reads a SpatialData store's image at one micrometre
        // per unit instead, shown until the placed one loads.
        const loadPyramidImageInBackground = (
          dataset: {
            image(options?: LoadReadOptions): Promise<ImageSource | null>
            provisionalImage?(options?: LoadReadOptions): Promise<ImageSource | null>
          },
          { provisional = false }: { readonly provisional?: boolean } = {},
        ) => {
          loadMorphologyInBackground(
            async () => {
              const imageSource = provisional
                ? ((await dataset.provisionalImage?.({ signal })) ?? null)
                : await dataset.image({ signal })

              if (imageSource?.kind !== 'pyramid') {
                return null
              }

              const image = await morphologyImageFromPyramidLoader(
                imageSource.loader.url,
                imageSource.loader,
                {
                  onFallback: notifyFallbackWhenCommitted,
                  signal,
                  ...(imageSource.openChannelLoader === undefined
                    ? {}
                    : { openImage: imageSource.openChannelLoader }),
                  ...restoredPlane,
                },
              )

              return provisional ? withUnitsPending(image) : image
            },
            {
              ...channelOptions,
              enableFirstChannelsByDefault: true,
              skipNativeRgbAutoContrast: true,
              ...(provisional ? { provisional } : {}),
            },
          )
        }

        const loadAnnDataOverview = async (
          dataset: unknown,
          label:
            | 'H5AD'
            | 'Visium'
            | 'SpatialData'
            | 'Atera'
            | 'MERSCOPE'
            | 'CosMx'
            | 'Image cells',
        ): Promise<boolean> => {
          if (!isH5adLifecycleDataset(dataset)) {
            throw new Error(`Detected ${label} dataset does not expose AnnData readers.`)
          }

          const annDataset: H5adLifecycleDataset = dataset
          // The layers and raw are looked for beside the load, which does not
          // wait for them (listing can take requests of its own); only a link
          // that names a matrix does, below. Without any, /X alone is read.
          const matricesRead =
            annDataset.expressionMatrices?.({ signal }).then(
              (listed): readonly string[] | null => listed,
              (error: unknown) => {
                if (!isAbortError(error)) {
                  appendDebugEvent(
                    `Expression matrices not listed: ${error instanceof Error ? error.message : String(error)}`,
                  )
                }

                return null
              },
            ) ?? null
          const [
            cells,
            genes,
            geneAliases,
            geneSearchColumns,
            annotationGroups,
            embeddingOptions,
            metadataTracks,
            geneReadNote,
          ] = await Promise.all([
            annDataset.overview({ signal }),
            annDataset.genePanel({ signal }),
            annDataset.geneAliases?.({ signal }),
            annDataset.geneSearchColumns?.({ signal }),
            annDataset.annotationGroups({ signal }),
            annDataset.embeddingOptions({ signal }),
            annDataset.metadataTracks({ signal }),
            // A note that cannot be made does not stop the load.
            annDataset.geneReadNote?.({ signal }).catch(() => null) ?? null,
          ])
          // The matrix a link names is opened now, so the genes listed, and
          // the first colours, are its own.
          const wantedMatrix = shouldRestoreSharedState
            ? restoreState.expressionMatrix
            : undefined
          const matrices =
            wantedMatrix === undefined || wantedMatrix === DEFAULT_EXPRESSION_MATRIX
              ? null
              : await matricesRead
          const chosen = await readChosenExpressionMatrix(
            annDataset,
            wantedMatrix,
            matrices,
            signal,
          )

          if (!isCurrentDatasetLoad()) {
            return false
          }

          const coalescePrefix = label.toLowerCase()
          const elementNoun = label === 'Visium' ? 'spots' : 'cells'
          commit()
          setOverviewCells(overviewCellsToLayerData(cells))
          const tablePanel = genePanelLoadReady(
            requestedUrl,
            genes,
            geneAliases,
            geneSearchColumns,
            matrices ?? undefined,
          )
          // Listed later, the choice is added to the panel as it is by then.
          if (matrices === null) {
            void matricesRead?.then((listed) => {
              if (listed !== null && isCurrentDatasetLoad()) {
                setGenePanelState((current) =>
                  genePanelMatricesListed(current, requestedUrl, listed),
                )
              }
            })
          }
          setGenePanelState(
            chosen === null || 'unavailable' in chosen
              ? tablePanel
              : genePanelWithMatrix(tablePanel, chosen.matrix, chosen.read),
          )
          if (chosen !== null && 'matrix' in chosen) {
            appendDebugEvent(`Expression matrix ${chosen.matrix} chosen by the link`)
          } else if (chosen !== null) {
            notifyFallbackWhenCommitted({
              source: 'Gene expression',
              message: `The matrix chosen was ${wantedMatrix ?? 'another'}, but ${chosen.unavailable}, so /X is used.`,
              action: 'Pick another matrix under Gene selection.',
              coalesceKey: `expression-matrix:${requestedUrl}`,
            })
          }
          setAnnotationGroupState(
            annotationGroupLoadReady(requestedUrl, annotationGroups),
          )
          // Atera picks graphclust, or the first set, as Xenium does
          // (15.1-I); other AnnData datasets start with None.
          setSelectedAnnotationGroupId(
            label === 'Atera'
              ? (defaultAnnotationGroupId(annotationGroups) ?? NO_ANNOTATION_GROUP_ID)
              : NO_ANNOTATION_GROUP_ID,
          )
          setCellMetadataTracks(metadataTracks)
          if (embeddingOptions.length > 0) {
            setAnalysisEmbeddingState(
              analysisEmbeddingOptionsReady(requestedUrl, embeddingOptions),
            )
            setSelectedEmbeddingKind(embeddingOptions[0]?.kind ?? 'umap')
          }
          initialShareableStateRef.current = null
          setLoadState(datasetLoadReady(requestedUrl, cells.length))
          appendDebugEvent(
            `${label} ready: ${cells.length.toLocaleString()} ${elementNoun}, ${genes.length.toLocaleString()} genes in ${formatElapsed(
              loadStartedAt,
            )}`,
          )
          appendDebugEvent(
            `${label} annotation sets ready: ${annotationGroups.length.toLocaleString()} groups`,
            { coalesceKey: `${coalescePrefix}-annotation-groups` },
          )
          appendDebugEvent(
            `${label} embeddings ready: ${embeddingOptions.length.toLocaleString()} obsm views`,
            { coalesceKey: `${coalescePrefix}-embedding-options` },
          )
          appendDebugEvent(
            `${label} metadata tracks ready: ${metadataTracks.length.toLocaleString()} numeric obs columns`,
            { coalesceKey: `${coalescePrefix}-metadata-tracks` },
          )
          // In the data access notes until the next load, and in the Log.
          if (geneReadNote !== null) {
            notifyFallbackWhenCommitted({
              source: 'Gene expression',
              ...geneReadNote,
              coalesceKey: `gene-read:${requestedUrl}`,
            })
          }
          recordTelemetry(
            telemetryEvent('dataset.load', 'success', {
              startedAt: loadStartedAt,
              detail: `${cells.length.toLocaleString()} ${label} ${elementNoun}`,
            }),
          )
          return true
        }

        // Standard Visium spots from an AnnData table, with the tissue image
        // loaded in the background once the spots are drawn.
        const loadVisiumOverview = async (
          dataset: VisiumLifecycleDataset,
          source: VisiumSource,
          summary: AnnDataVisiumSummary,
        ): Promise<void> => {
          const image = loadImage
            ? visiumImageForLoad(summary.images, restoreState.visiumImage)
            : null
          appendDebugEvent(
            `Visium library ${summary.libraryId}: ${summary.spotCount.toLocaleString()} spots${
              summary.offTissueSpotCount > 0
                ? ` (${summary.offTissueSpotCount.toLocaleString()} off tissue ${
                    summary.showOffTissue ? 'included' : 'hidden'
                  })`
                : ''
            }; ${formatVisiumUnits(summary.units)}${
              summary.libraryIds.length > 1
                ? `; ${(summary.libraryIds.length - 1).toLocaleString()} other libraries not shown`
                : ''
            }`,
          )

          if (visiumUnitsNeedNotice(summary.units)) {
            notifyFallbackWhenCommitted({
              source: 'Dataset overview',
              message: `Visium micrometres per pixel is ${formatVisiumUnits(summary.units)}.`,
              action:
                'Distances and the scale bar are approximate. Include array_row and array_col in obs, or microns_per_pixel in the scale factors.',
              coalesceKey: `visium-units:${requestedUrl}`,
            })
          }

          whenCommitted(() => {
            setVisiumControlState(visiumControlReady(source, summary, image))
          })

          if (!(await loadAnnDataOverview(dataset, 'Visium'))) {
            return
          }

          if (image === null) {
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            return
          }

          setMorphologyState(morphologyLoadStarted(requestedUrl))

          // The full-resolution image is a pyramid image, opened as other
          // datasets' images are; the others are flat pictures.
          if (image === 'fullres') {
            loadPyramidImageInBackground({
              image: () => dataset.tissueImage('fullres'),
            })
            return
          }

          void Promise.all([dataset.tissueImage(image), dataset.meta()])
            .then(([imageSource, meta]) => {
              if (!isCurrentDatasetLoad()) {
                return
              }

              const flatImage = flatMorphologyImageFromSource(imageSource, meta)

              if (flatImage === null) {
                setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
                return
              }

              setFlatMorphologyImage(flatImage)
              setMorphologyState(morphologyLoadReady(flatImage.url))
              appendDebugEvent(`Visium ${image} tissue image ready`)
            })
            .catch((error: unknown) => {
              if (isAbortError(error) || !isCurrentDatasetLoad()) {
                return
              }

              setMorphologyState(
                morphologyLoadFailed(
                  requestedUrl,
                  createStructuredLoadError('Morphology image', error),
                ),
              )
              appendDebugEvent('Visium tissue image failed')
            })
        }

        if (detection.platform === 'h5ad') {
          whenCommitted(() => {
            setDatasetPlatform('h5ad')
            setShowCellBoundaries(
              attachedImage?.labels === undefined
                ? false
                : (restoreState.showCellBoundaries ?? true),
            )
            setShowNucleusBoundaries(false)
            if (attachedImage?.url === undefined || !loadImage) {
              setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            }
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          const visiumView = visiumViewFromShareable(restoreState)
          showViewWhenCommitted(() => {
            setVisiumView(requestedUrl, visiumView)
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            visiumView,
            signal,
          })
          // An .h5ad with `uns/spatial` is standard Visium; the file has to be
          // read to know.
          const visium = isVisiumLifecycleDataset(dataset)
            ? await dataset.visiumSummary({ signal })
            : null

          if (!isCurrentDatasetLoad()) {
            return
          }

          if (visium !== null && isVisiumLifecycleDataset(dataset)) {
            notifyAttachedImageUnused('it is a Visium table, shown over its own image')
            whenCommitted(() => {
              setDatasetPlatform('visium')
              setShowCellBoundaries(restoreState.showCellBoundaries ?? false)
            })
            await loadVisiumOverview(dataset, 'h5ad', visium)
            return
          }

          if (
            !(await loadAnnDataOverview(dataset, 'H5AD')) ||
            attachedImage === undefined ||
            !loadImage
          ) {
            return
          }

          // Labels alone have no image to load.
          if (attachedImage.url === undefined) {
            if (attachedImage.labels !== undefined) {
              appendDebugEvent(
                `Cell boundaries from the ${attachedImageSource}: ${shortDatasetLabel(attachedImage.labels.url)}, without an image`,
              )
            }

            return
          }

          appendDebugEvent(
            `Image from the ${attachedImageSource}: ${shortDatasetLabel(attachedImage.url)}${
              attachedImage.coordinates === 'image-pixels'
                ? ', cell coordinates in its pixels'
                : ''
            }${
              attachedImage.labels === undefined
                ? ''
                : `; cell boundaries from ${shortDatasetLabel(attachedImage.labels.url)}`
            }`,
          )
          loadPyramidImageInBackground(dataset)
          return
        }

        if (detection.platform === 'visium') {
          whenCommitted(() => {
            setDatasetPlatform('visium')
            setShowCellBoundaries(restoreState.showCellBoundaries ?? false)
            setShowNucleusBoundaries(false)
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          const visiumView = visiumViewFromShareable(restoreState)
          showViewWhenCommitted(() => {
            setVisiumView(requestedUrl, visiumView)
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            visiumView,
            signal,
          })

          if (!isVisiumLifecycleDataset(dataset)) {
            throw new Error('Detected Visium dataset does not expose spots.')
          }

          const visium = await dataset.visiumSummary({ signal })

          if (!isCurrentDatasetLoad()) {
            return
          }

          if (visium === null) {
            throw new Error('Visium output has no spot layout.')
          }

          await loadVisiumOverview(dataset, 'space-ranger', visium)
          return
        }

        if (detection.platform === 'spatialdata') {
          whenCommitted(() => {
            setDatasetPlatform('spatialdata')
            setShowCellBoundaries(restoreState.showCellBoundaries ?? true)
            setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          if (spatialDataSelection !== undefined) {
            showViewWhenCommitted(() => {
              setSpatialDataSelection(requestedUrl, spatialDataSelection)
            })
          }
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            ...(spatialDataSelection === undefined ? {} : { spatialDataSelection }),
            signal,
          })

          if (!isCurrentDatasetLoad()) {
            return
          }

          // The image needs only the store's metadata and units, not the
          // shapes that place the table's rows, so it opens alongside them.
          // Units estimated from those shapes come with the rows, so until
          // then the image is shown at one micrometre per unit.
          if (loadImage) {
            loadPyramidImageInBackground(dataset, { provisional: true })
            loadPyramidImageInBackground(dataset)
          }

          if (isSpatialDataSummaryDataset(dataset)) {
            const summary = await dataset.summary({ signal })

            // The summary can read the table; another load may have
            // replaced this one meanwhile.
            if (!isCurrentDatasetLoad()) {
              return
            }

            const selection = spatialDataSelectionFor(
              detection.baseUrl,
              spatialDataSelection,
            )
            whenCommitted(() => {
              setSpatialDataControlState(spatialDataControlReady(summary, selection))
            })
            appendDebugEvent(spatialDataViewLogLine(summary))

            // A link, manifest or collection can name a coordinate system the
            // store lacks, and a section would then be shown out of its
            // registration.
            if (
              selection.coordinateSystem !== undefined &&
              selection.coordinateSystem !== summary.coordinateSystem
            ) {
              notifyFallbackWhenCommitted({
                source: 'SpatialData view',
                message: `The store has no coordinate system ${selection.coordinateSystem}, so it opened in ${summary.coordinateSystem}.`,
                action: `Name one of its coordinate systems (${summary.coordinateSystems.join(', ')}), or choose one in View options.`,
                coalesceKey: `spatialdata-coordinate-system:${requestedUrl}`,
              })
            }
          }

          if (!(await loadAnnDataOverview(dataset, 'SpatialData'))) {
            return
          }

          if (!loadImage) {
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
          }

          return
        }

        if (detection.platform === 'atera') {
          whenCommitted(() => {
            setDatasetPlatform('atera')
            setShowCellBoundaries(restoreState.showCellBoundaries ?? true)
            setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            signal,
          })

          if (!(await loadAnnDataOverview(dataset, 'Atera'))) {
            return
          }

          if (!isAteraMorphologyDataset(dataset)) {
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            return
          }

          // The 2D image unless the link asks for the 3D DAPI stack (or there
          // is no 2D image). The choice is offered when there are both.
          const [morphologyUrl, morphology3dUrl] = await Promise.all([
            dataset.morphologyUrl(),
            dataset.morphology3dUrl(),
          ])

          if (!isCurrentDatasetLoad()) {
            return
          }

          const imageChoice =
            morphology3dUrl !== null &&
            (morphologyUrl === null ||
              parseAteraImageChoice(restoreState.ateraImage) === '3d')
              ? '3d'
              : '2d'
          const imageUrl = imageChoice === '3d' ? morphology3dUrl : morphologyUrl

          if (morphologyUrl !== null && morphology3dUrl !== null) {
            whenCommitted(() => {
              setAteraImageState(ateraImageControlReady(imageChoice))
            })
          }

          if (!loadImage) {
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            return
          }

          // morphology_2d is a multi-file OME-TIFF like Xenium's
          // morphology_focus, so it opens through the same loader; the 3D
          // stack is one OME-TIFF with an IFD per plane, which gets the
          // `Z plane` control.
          loadMorphologyInBackground(
            async () =>
              imageUrl === null
                ? null
                : loadMorphologyImage(requestedUrl, {
                    candidates: [imageUrl],
                    signal,
                    onFallback: notifyFallbackWhenCommitted,
                    ...restoredPlane,
                    // A manifest's sidecar covers the 2D channel files only.
                    ...(imageChoice === '3d' ? { zchunkStoreUrl: null } : {}),
                  }),
            channelOptions,
          )
          return
        }

        if (detection.platform === 'merscope') {
          const { cellBoundaries, cellBoundariesByteLength, detectedTranscripts } =
            detection.files
          // Boundaries are read whole, so a large file waits until they are
          // turned on. A size the host did not send counts as small.
          const boundariesTooLarge =
            cellBoundariesByteLength !== undefined &&
            cellBoundariesByteLength > MERSCOPE_BOUNDARIES_AUTOLOAD_MAX_BYTES
          whenCommitted(() => {
            setDatasetPlatform('merscope')
            // Its Transcripts section reads the file when first opened.
            setMerscopeTranscripts(
              detectedTranscripts === undefined
                ? null
                : urlFileName(datasetFileUrl(detection.baseUrl, detectedTranscripts)),
            )
            setShowCellBoundaries(
              restoreState.showCellBoundaries ??
                (cellBoundaries !== undefined && !boundariesTooLarge),
            )
            setShowNucleusBoundaries(false)
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            signal,
          })

          if (!(await loadAnnDataOverview(dataset, 'MERSCOPE'))) {
            return
          }

          if (!isMerscopeSummaryDataset(dataset)) {
            return
          }

          const summary = await dataset.summary({ signal })

          if (!isCurrentDatasetLoad()) {
            return
          }

          appendDebugEvent(
            `MERSCOPE table: ${summary.cellCount.toLocaleString()} cells, ${summary.geneCount.toLocaleString()} genes${
              summary.blankColumnCount > 0
                ? `; ${summary.blankColumnCount.toLocaleString()} Blank columns summed into blank_count`
                : ''
            }${
              summary.emptyColumns.length > 0
                ? `; empty columns left out: ${summary.emptyColumns.join(', ')}`
                : ''
            }; boundaries ${
              summary.cellBoundaries === null
                ? 'not found'
                : `${summary.cellBoundaries.fileName}${
                    summary.cellBoundaries.byteLength === undefined
                      ? ''
                      : ` (${formatMegabytes(summary.cellBoundaries.byteLength)})`
                  }`
            }`,
          )

          const unmatched = summary.countsOnlyCells + summary.metadataOnlyCells

          if (unmatched > 0) {
            notifyFallbackWhenCommitted({
              source: 'Dataset overview',
              message: `${unmatched.toLocaleString()} MERSCOPE cells are in only one of the two cell tables and are not shown.`,
              detail: `${summary.countsOnlyCells.toLocaleString()} only in the cell-by-gene counts, ${summary.metadataOnlyCells.toLocaleString()} only in the cell metadata.`,
              coalesceKey: `merscope-unmatched:${requestedUrl}`,
            })
          }

          if (
            boundariesTooLarge &&
            summary.cellBoundaries !== null &&
            restoreState.showCellBoundaries === undefined
          ) {
            notifyFallbackWhenCommitted({
              source: 'Cell boundaries',
              message: `${summary.cellBoundaries.fileName} is ${formatMegabytes(
                cellBoundariesByteLength,
              )} and is read whole, so cell boundaries start off.`,
              action: 'Turn on Cell boundaries to download it.',
              coalesceKey: `merscope-boundaries-size:${requestedUrl}`,
            })
          }

          if (!isMerscopeImageDataset(dataset)) {
            return
          }

          const imageOptions = await dataset.imageOptions().catch((error: unknown) => {
            if (isAbortError(error)) {
              throw error
            }

            notifyFallbackWhenCommitted({
              source: 'Morphology image',
              message: `The MERSCOPE .vzg image file could not be read: ${readErrorMessage(error)}`,
              action: 'Cells and boundaries are shown without an image.',
              coalesceKey: `merscope-vzg:${requestedUrl}`,
            })
            return null
          })

          if (!isCurrentDatasetLoad() || imageOptions === null) {
            return
          }

          // One stain and plane at a time, each read whole from the .vzg. A
          // large default waits to be chosen in the Image section.
          const { choice, deferred } = loadImage
            ? merscopeImageForLoad(imageOptions, restoreState.merscopeImage)
            : { choice: null, deferred: false }
          whenCommitted(() => {
            setMerscopeImageState(merscopeImageControlReady(imageOptions, choice))
          })

          if (deferred) {
            const { stain, z } = imageOptions.defaultChoice
            notifyFallbackWhenCommitted({
              source: 'Morphology image',
              message: `The ${stain} z${z} image is ${formatMerscopeImageSize(
                merscopeImageByteLength(imageOptions, imageOptions.defaultChoice) ?? 0,
              )} in ${imageOptions.fileName} and is read whole, so it is not loaded yet.`,
              action: 'Choose a stain in the Image section to load it.',
              coalesceKey: `merscope-image-size:${requestedUrl}`,
            })
          }

          if (choice === null) {
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            return
          }

          const label = `${choice.stain} z${choice.z}`
          const total = merscopeImageByteLength(imageOptions, choice) ?? 0
          setMorphologyState(morphologyLoadStarted(requestedUrl))
          appendDebugEvent(
            `MERSCOPE ${label} image loading from ${imageOptions.fileName} (${formatMerscopeImageSize(total)})`,
          )
          loadMorphologyInBackground(async () => {
            const imageSource = await dataset.imageSource(choice, {
              signal,
              onFallback: notifyFallbackWhenCommitted,
              onProgress: (received, size) => {
                appendDebugEvent(
                  `MERSCOPE ${label} image: ${formatMerscopeImageSize(received)} of ${formatMerscopeImageSize(size)}`,
                  { coalesceKey: `merscope-image-progress:${requestedUrl}` },
                )
              },
            })

            if (imageSource.kind !== 'pyramid') {
              return null
            }

            return morphologyImageFromPyramidLoader(
              imageSource.loader.url,
              imageSource.loader,
              {
                onFallback: notifyFallbackWhenCommitted,
                signal,
                ...(imageSource.openChannelLoader === undefined
                  ? {}
                  : { openImage: imageSource.openChannelLoader }),
              },
            )
          }, channelDisplay)
          return
        }

        if (detection.platform === 'cosmx') {
          const { polygons, polygonsByteLength } = detection.files
          // Outlines are read whole, so a large polygons file waits until
          // they are turned on. A size the host did not send counts as small.
          const polygonsTooLarge =
            polygonsByteLength !== undefined &&
            polygonsByteLength > COSMX_BOUNDARIES_AUTOLOAD_MAX_BYTES
          whenCommitted(() => {
            setDatasetPlatform('cosmx')
            setShowCellBoundaries(
              restoreState.showCellBoundaries ??
                (polygons !== undefined && !polygonsTooLarge),
            )
            setShowNucleusBoundaries(false)
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            signal,
          })

          if (!(await loadAnnDataOverview(dataset, 'CosMx'))) {
            return
          }

          if (!isCosmxSummaryDataset(dataset)) {
            return
          }

          const summary = await dataset.summary({ signal })

          if (!isCurrentDatasetLoad()) {
            return
          }

          const controls = summary.negativeProbeColumns + summary.systemControlColumns
          appendDebugEvent(
            `CosMx table: ${summary.cellCount.toLocaleString()} cells, ${summary.geneCount.toLocaleString()} targets in ${summary.fovCount.toLocaleString()} FOVs${
              controls > 0
                ? `; ${controls.toLocaleString()} control columns summed per cell`
                : ''
            }${
              summary.emptyColumns.length > 0
                ? `; empty columns left out: ${summary.emptyColumns.join(', ')}`
                : ''
            }; ${
              summary.pixelSize.source === 'unknown'
                ? 'pixel size unknown'
                : `${summary.pixelSize.micronsPerPixel.toPrecision(5)} µm per pixel (${summary.pixelSize.source === 'manifest' ? 'manifest' : 'FOV positions'})`
            }; polygons ${
              summary.polygons === null
                ? 'not found'
                : `${summary.polygons.fileName}${
                    summary.polygons.byteLength === undefined
                      ? ''
                      : ` (${formatMegabytes(summary.polygons.byteLength)})`
                  }`
            }`,
          )

          if (summary.pixelSize.source === 'unknown') {
            notifyFallbackWhenCommitted({
              source: 'Dataset overview',
              message:
                'These CosMx files do not record a pixel size, so positions and distances are in pixels, shown as µm.',
              action:
                'Open the run through a manifest with "options.micronsPerPixel" set to the instrument\'s pixel size (in its ReadMe) to show micrometres.',
              coalesceKey: `cosmx-pixel-size:${requestedUrl}`,
            })
          }

          const unmatched = summary.countsOnlyCells + summary.metadataOnlyCells

          if (unmatched > 0) {
            notifyFallbackWhenCommitted({
              source: 'Dataset overview',
              message: `${unmatched.toLocaleString()} CosMx cells are in only one of the count matrix and the cell metadata and are not shown.`,
              detail: `${summary.countsOnlyCells.toLocaleString()} only in the count matrix, ${summary.metadataOnlyCells.toLocaleString()} only in the cell metadata.`,
              coalesceKey: `cosmx-unmatched:${requestedUrl}`,
            })
          }

          if (
            polygonsTooLarge &&
            summary.polygons !== null &&
            restoreState.showCellBoundaries === undefined
          ) {
            notifyFallbackWhenCommitted({
              source: 'Cell boundaries',
              message: `${summary.polygons.fileName} is ${formatMegabytes(
                polygonsByteLength,
              )} and is read whole, so cell boundaries start off.`,
              action: 'Turn on Cell boundaries to download it.',
              coalesceKey: `cosmx-boundaries-size:${requestedUrl}`,
            })
          }

          return
        }

        const imageCellsView =
          detection.platform === 'image'
            ? (viewChange?.imageCellsView ?? undefined)
            : undefined

        if (detection.platform === 'image') {
          // Reads by the image's URL go to this view once it is on screen.
          showViewWhenCommitted(() => {
            setImageCellsView(requestedUrl, imageCellsView)
          })
        }

        if (detection.platform === 'image' && imageCellsView !== undefined) {
          whenCommitted(() => {
            setDatasetPlatform('image-cells')
            // The outlines were what the image showed; they stay on as cells.
            setShowCellBoundaries(true)
            setShowNucleusBoundaries(false)
            setGenePanelState(genePanelLoadStarted(requestedUrl))
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            imageCellsView,
            signal,
          })

          if (!isCurrentDatasetLoad()) {
            return
          }

          // The section and the loading list follow the measurement while the
          // image view stays on screen (34-D8).
          const unfollow = isSegmentedImageLifecycleDataset(dataset)
            ? dataset.followMeasurement((progress) => {
                if (isCurrentDatasetLoad()) {
                  setImageCellsState?.((state) =>
                    imageCellsProgress(state, requestedUrl, progress),
                  )
                }
              })
            : () => undefined

          try {
            if (loadImage) {
              loadPyramidImageInBackground(dataset)
            }

            if (!(await loadAnnDataOverview(dataset, 'Image cells'))) {
              return
            }

            if (isSegmentedImageLifecycleDataset(dataset)) {
              const summary = await dataset.summary({ signal })

              if (isCurrentDatasetLoad()) {
                setImageCellsState?.({
                  status: 'ready',
                  url: requestedUrl,
                  view: imageCellsView,
                  summary,
                })
              }
            }
          } finally {
            unfollow()
          }

          if (!loadImage) {
            setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
          }

          return
        }

        if (detection.platform === 'image') {
          whenCommitted(() => {
            setDatasetPlatform('image')
            setShowCellBoundaries(false)
            setShowNucleusBoundaries(false)
            setMorphologyState(morphologyLoadStarted(detection.imageUrl))
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            detection,
            signal,
            onH5adLoadProgress: reportDatasetStep,
          })
          const [meta, imageSource] = await Promise.all([dataset.meta(), dataset.image()])

          if (!isCurrentDatasetLoad()) {
            return
          }

          for (const notice of dataset.imageNotices?.() ?? []) {
            notifyFallbackWhenCommitted(notice)
          }

          if (imageSource?.kind !== 'pyramid') {
            throw new Error('Image-only sources must expose a tiled TIFF pyramid.')
          }

          const image = await morphologyImageFromPyramidLoader(
            detection.imageUrl,
            imageSource.loader,
            {
              onFallback: notifyFallbackWhenCommitted,
              signal,
              ...(imageSource.openChannelLoader === undefined
                ? {}
                : { openImage: imageSource.openChannelLoader }),
              ...restoredPlane,
            },
          )

          if (!isCurrentDatasetLoad()) {
            return
          }

          const enabledChannelIds = imageDatasetChannelIds(
            image.channelLoaders,
            restoreState.morphologyEnabledChannelIds,
          )
          const channelSettings = createMorphologyChannelSettings(image, {
            ...(enabledChannelIds === undefined ? {} : { enabledChannelIds }),
            ...channelDisplay,
          })

          commit()
          logUnmatchedChannelDefaults(image, channelDefaults)
          setMorphologyImage(image)
          setMorphologyChannelSettings((current) =>
            mergeMorphologyChannelSettings({
              baseChannelIds: image.channelLoaders.map((channel) => channel.info.id),
              currentSettings: current,
              nextBaseSettings: channelSettings,
            }),
          )
          queueAutoContrast(
            channelsToAutoContrastOnLoad(image.channelLoaders, channelSettings),
            { requestId: committedRequestId(), signal },
          )
          setMorphologyState(morphologyLoadReady(detection.imageUrl))
          initialShareableStateRef.current = null
          setLoadState(datasetLoadReady(requestedUrl, 0))
          appendDebugEvent(
            `Image ready: ${Math.round(
              meta.extent.maxX - meta.extent.minX,
            ).toLocaleString()} x ${Math.round(
              meta.extent.maxY - meta.extent.minY,
            ).toLocaleString()} µm in ${formatElapsed(loadStartedAt)}`,
          )
          recordTelemetry(
            telemetryEvent('dataset.load', 'success', {
              startedAt: loadStartedAt,
              detail: 'image-only source',
            }),
          )
          return
        }

        if (detection.platform === 'visium-hd') {
          whenCommitted(() => {
            setDatasetPlatform('visium-hd')
            setShowCellBoundaries(restoreState.showCellBoundaries ?? false)
            setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
          })
          const dataset = await getSpatialDataset(detection.baseUrl, {
            onH5adLoadProgress: reportDatasetStep,
            detection,
            signal,
          })

          if (!isVisiumHdOverviewDataset(dataset)) {
            throw new Error('Detected Visium HD dataset does not expose binned outputs.')
          }

          if (dataset.genePanel !== undefined) {
            whenCommitted(() => {
              setGenePanelState(genePanelLoadStarted(requestedUrl))
            })
            void dataset
              .genePanel(undefined, { signal })
              .then((genes) => {
                if (!isCurrentDatasetLoad()) {
                  return
                }

                whenCommitted(() => {
                  setGenePanelState(genePanelLoadReady(requestedUrl, genes))
                })
                appendDebugEvent(
                  `Visium HD gene panel ready: ${genes.length.toLocaleString()} genes`,
                )
              })
              .catch((error) => {
                if (isAbortError(error)) {
                  return
                }

                if (!isCurrentDatasetLoad()) {
                  return
                }

                whenCommitted(() => {
                  setGenePanelState(
                    genePanelLoadFailed(
                      requestedUrl,
                      createStructuredLoadError('Gene panel', error),
                    ),
                  )
                })
                appendDebugEvent('Visium HD gene panel failed')
              })
          }

          const [overview, meta] = await Promise.all([
            dataset.readBinnedOverview(undefined, { signal }),
            dataset.meta(),
          ])

          if (!isCurrentDatasetLoad()) {
            return
          }

          commit()
          setSpatialGridCells(visiumHdOverviewToGridCellColumns(overview))
          setVisiumHdControlState(
            visiumHdControlStateFromOverview(
              requestedUrl,
              detection.bins.map((bin) => bin.binSizeMicrometers),
              overview,
            ),
          )
          initialShareableStateRef.current = null
          setLoadState(datasetLoadReady(requestedUrl, overview.gridCells.ids.length))
          appendDebugEvent(
            `Visium HD ready: ${overview.gridCells.ids.length.toLocaleString()} ${overview.binSizeMicrometers} µm bins in ${formatElapsed(
              loadStartedAt,
            )}`,
          )
          recordTelemetry(
            telemetryEvent('dataset.load', 'success', {
              startedAt: loadStartedAt,
              detail: `${overview.gridCells.ids.length.toLocaleString()} Visium HD bins`,
            }),
          )

          if (loadImage) {
            void dataset
              .image(undefined, { onFallback: notifyFallbackWhenCommitted })
              .then((imageSource) => {
                if (!isCurrentDatasetLoad()) {
                  return
                }

                const flatImage = flatMorphologyImageFromSource(imageSource, meta)

                if (flatImage === null) {
                  setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
                  return
                }

                setFlatMorphologyImage(flatImage)
                setMorphologyState(morphologyLoadReady(flatImage.url))
                appendDebugEvent('Visium HD tissue image ready')
              })
              .catch((error) => {
                if (isAbortError(error)) {
                  return
                }

                if (!isCurrentDatasetLoad()) {
                  return
                }

                setMorphologyState(
                  morphologyLoadFailed(
                    requestedUrl,
                    createStructuredLoadError('Morphology image', error),
                  ),
                )
                appendDebugEvent('Visium HD tissue image failed')
              })
          }

          return
        }

        if (detection.platform === 'unknown') {
          throw datasetDetectionError(detection.checked, detection.baseUrl)
        }

        whenCommitted(() => {
          setDatasetPlatform('xenium')
          setShowCellBoundaries(restoreState.showCellBoundaries ?? true)
          setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
          setAnnotationGroupState(annotationGroupLoadStarted(requestedUrl))
          setGenePanelState(genePanelLoadStarted(requestedUrl))
          startDatasetWarmup(requestedUrl, committedRequestId())
        })

        void loadGenePanel(requestedUrl, {
          signal,
          onFallback: notifyFallbackWhenCommitted,
        })
          .then((genes) => {
            if (!isCurrentDatasetLoad()) {
              return
            }

            whenCommitted(() => {
              setGenePanelState(genePanelLoadReady(requestedUrl, genes))
            })
            appendDebugEvent(`Gene panel ready: ${genes.length.toLocaleString()} genes`)
          })
          .catch((error) => {
            if (isAbortError(error)) {
              return
            }

            if (!isCurrentDatasetLoad()) {
              return
            }

            whenCommitted(() => {
              setGenePanelState(
                genePanelLoadFailed(
                  requestedUrl,
                  createStructuredLoadError('Gene panel', error),
                ),
              )
            })
            appendDebugEvent('Gene panel failed')
          })

        void loadAnnotationGroups(requestedUrl, { signal })
          .then((groups) => {
            if (!isCurrentDatasetLoad()) {
              return
            }

            whenCommitted(() => {
              setAnnotationGroupState(annotationGroupLoadReady(requestedUrl, groups))
              setSelectedAnnotationGroupId(
                defaultAnnotationGroupId(groups) ?? ALL_ANNOTATION_GROUP_ID,
              )
            })
            appendDebugEvent(
              `Annotation sets ready: ${groups.length.toLocaleString()} groups`,
            )
          })
          .catch((error) => {
            if (isAbortError(error)) {
              return
            }

            if (!isCurrentDatasetLoad()) {
              return
            }

            whenCommitted(() => {
              setAnnotationGroupState(
                annotationGroupLoadFailed(
                  requestedUrl,
                  createStructuredLoadError('Annotations', error),
                ),
              )
            })
            appendDebugEvent('Annotation sets failed')
          })

        const cells = await loadDatasetOverview(requestedUrl, {
          includeCellIds: true,
          limit: null,
          signal,
          onFallback: notifyFallbackWhenCommitted,
          onProgress: (...step) => {
            appendDebugEvent(...step)
            showStep(step[0])
          },
        })

        if (!isCurrentDatasetLoad()) {
          return
        }

        commit()
        setOverviewCells(overviewCellsToLayerData(cells))
        initialShareableStateRef.current = null
        setLoadState(datasetLoadReady(requestedUrl, cells.length))
        appendDebugEvent(
          `Dataset ready: ${cells.length.toLocaleString()} cells in ${formatElapsed(
            loadStartedAt,
          )}`,
        )
        recordTelemetry(
          telemetryEvent('dataset.load', 'success', {
            startedAt: loadStartedAt,
            detail: `${cells.length.toLocaleString()} cells`,
          }),
        )

        if (!loadImage) {
          return
        }

        // A run whose manifest declares it has no image shows none.
        loadMorphologyInBackground(
          async () =>
            xeniumMorphologyAbsent(requestedUrl)
              ? null
              : loadMorphologyImage(requestedUrl, {
                  signal,
                  onFallback: notifyFallbackWhenCommitted,
                  ...restoredPlane,
                }),
          channelOptions,
        )
      } catch (error) {
        if (isAbortError(error)) {
          return
        }

        if (!isCurrentDatasetLoad()) {
          return
        }

        if (
          error instanceof DatasetIsCollectionError &&
          onDatasetIsCollection !== undefined
        ) {
          // Dropped as Cancel drops it: nothing stays loading, and a dataset
          // on screen stays until the collection's first one replaces it.
          dropLoadAsCollection(load)
          appendDebugEvent(
            `${shortDatasetLabel(requestedUrl)} is a dataset collection; opening it as one`,
          )
          onDatasetIsCollection(error.manifestUrl, requestedUrl)
          return
        }

        const structuredError = createStructuredLoadError('Dataset overview', error, {
          url: requestedUrl,
        })
        const loadError =
          load.reader === null
            ? structuredError
            : withChosenReader(structuredError, DATASET_READER_NAMES[load.reader])
        // Reads the load started in the background (gene panel, annotation
        // sets) stop, so none lands after the failure.
        load.controller.abort()

        // The dataset on screen stays; the failed load is reported instead.
        if (load.datasetRequestId === null) {
          pendingLoadRef.current = null
          dropPendingLoad(load)
          setPendingDatasetLoadState(datasetLoadFailed(requestedUrl, loadError))
          appendDebugEvent('Dataset load failed; the open dataset stays')
          recordTelemetry(
            telemetryEvent('dataset.load', 'failure', {
              startedAt: loadStartedAt,
              detail: readErrorMessage(error),
            }),
          )
          return
        }

        clearUnreadyDataset(datasetLoadFailed(requestedUrl, loadError))
        appendDebugEvent('Dataset load failed')
        recordTelemetry(
          telemetryEvent('dataset.load', 'failure', {
            startedAt: loadStartedAt,
            detail: readErrorMessage(error),
          }),
        )
      }
    }
  }

  // Clears what a committed load set before its ready point, when it fails
  // or is cancelled.
  function clearUnreadyDataset(nextLoadState: DatasetLoadState<StructuredLoadError>) {
    setLoadState(nextLoadState)
    setDatasetPlatform(null)
    setVisiumHdControlState(IDLE_VISIUM_HD_CONTROL_STATE)
    setSpatialDataControlState(IDLE_SPATIALDATA_CONTROL_STATE)
    setVisiumControlState(IDLE_VISIUM_CONTROL_STATE)
    setMerscopeImageState(IDLE_MERSCOPE_IMAGE_STATE)
    setMerscopeTranscripts(null)
    setSpatialGridCells(EMPTY_GRID_CELL_COLUMNS)
    setFlatMorphologyImage(null)
    initialShareableStateRef.current = null
    invalidateLatestRequest({
      abortRef: datasetWarmupAbortRef,
      requestIdRef: datasetWarmupRequestIdRef,
    })
    setDatasetWarmupState(IDLE_DATASET_WARMUP_STATE)
    setCellFeatureMatrixCapabilityState(IDLE_CELL_FEATURE_MATRIX_CAPABILITY_STATE)
    cellFeatureMatrixCapabilityKeyRef.current = null
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    setGenePanelState(IDLE_GENE_PANEL_STATE)
    setAnnotationGroupState(IDLE_ANNOTATION_GROUP_STATE)
    setTranscriptCapabilityState(IDLE_TRANSCRIPT_CAPABILITY_STATE)
    setTranscriptLayerState(IDLE_TRANSCRIPT_LAYER_STATE)
  }

  // A load dropped before it commits leaves the view on screen as it was,
  // so only the control that asked for its change is put back.
  function dropPendingLoad(load: PendingDatasetLoad) {
    load.viewChange?.restoreControl()
  }

  // Drops a load that has not replaced the dataset on screen, which stays.
  function dropPendingDatasetLoad(pending: PendingDatasetLoad) {
    pending.controller.abort()
    pendingLoadRef.current = null
    dropPendingLoad(pending)
    setPendingDatasetLoadState(IDLE_DATASET_LOAD_STATE)
  }

  // Drops a load that replaced the dataset on screen, and is still loading.
  function dropCommittedDatasetLoad(latest: PendingDatasetLoad) {
    // A committed load's controller is the dataset's (datasetAbortRef).
    latest.controller.abort()
    abortActiveRequest(datasetAbortRef)
    clearUnreadyDataset(IDLE_DATASET_LOAD_STATE)
    setDatasetAbout?.(null)
    setDatasetManifestDefaults?.({})
  }

  function dropLoadAsCollection(load: PendingDatasetLoad) {
    if (load.datasetRequestId === null) {
      dropPendingDatasetLoad(load)
    } else {
      dropCommittedDatasetLoad(load)
    }
  }

  function cancelDatasetLoad() {
    const pending = pendingLoadRef.current

    if (pending !== null) {
      dropPendingDatasetLoad(pending)
      appendDebugEvent(
        `Cancelled loading ${shortDatasetLabel(pending.url)}; the open dataset stays`,
      )
      return
    }

    const latest = latestLoadRef.current

    if (!isDatasetLoading || latest === null || latest.controller.signal.aborted) {
      return
    }

    dropCommittedDatasetLoad(latest)
    appendDebugEvent(`Cancelled loading ${shortDatasetLabel(latest.url)}`)
  }

  function closeDataset(url: string, error: Error) {
    const pending = pendingLoadRef.current

    if (pending !== null) {
      dropPendingDatasetLoad(pending)
    }

    latestLoadRef.current?.controller.abort()
    abortActiveRequest(datasetAbortRef)
    clearUnreadyDataset(
      datasetLoadFailed(
        url,
        createStructuredLoadError('Dataset overview', error, { url }),
      ),
    )
    setDatasetAbout?.(null)
    setDatasetManifestDefaults?.({})
    appendDebugEvent(`Closed ${shortDatasetLabel(url)}: ${error.message}`)
  }

  // A form's submit handler returns nothing; the load reports its own
  // failures, as for the other callers.
  function handleDatasetSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    const formData = new FormData(event.currentTarget)
    const datasetUrl = formData.get('datasetUrl')
    const loadImage = formData.get('loadMorphologyImage') === 'on'
    const reader = parseDatasetReader(formData.get('datasetReader'))

    if (typeof datasetUrl === 'string') {
      void startDatasetLoad(datasetUrl, loadImage, undefined, reader)
    }
  }

  // In the commit, so a control the commit shows starts a load that knows
  // what is open: a passive effect can run after a click on that control.
  useLayoutEffect(() => {
    startDatasetLoadRef.current = startDatasetLoad
  })

  // The link's dataset loads once. A collection opened in place holds the
  // load again while it is read, and letting go must not start it a second
  // time.
  const initialDatasetLoadStartedRef = useRef(false)

  useEffect(() => {
    const initialDatasetUrl = initialShareableState.datasetUrl?.trim()

    if (
      initialDatasetUrl === undefined ||
      initialDatasetUrl === '' ||
      initialDatasetLoadHeld ||
      initialDatasetLoadStartedRef.current
    ) {
      return
    }

    const timeout = window.setTimeout(() => {
      initialDatasetLoadStartedRef.current = true
      void startDatasetLoadRef.current?.(
        initialDatasetUrl,
        initialShouldLoadMorphologyRef.current,
        undefined,
        parseDatasetReader(initialShareableState.datasetReader),
      )
    }, 0)

    return () => {
      window.clearTimeout(timeout)
    }
  }, [
    initialDatasetLoadHeld,
    initialShareableState.datasetReader,
    initialShareableState.datasetUrl,
    initialShouldLoadMorphologyRef,
    startDatasetLoadRef,
  ])

  return { cancelDatasetLoad, closeDataset, handleDatasetSubmit, openDatasetReader }
}

export function mergeMorphologyChannelSettings(options: {
  readonly baseChannelIds: readonly string[]
  readonly currentSettings: readonly MorphologyChannelSetting[]
  readonly nextBaseSettings: readonly MorphologyChannelSetting[]
}): readonly MorphologyChannelSetting[] {
  const baseChannelIds = new Set(options.baseChannelIds)
  const preservedSettings = options.currentSettings.filter(
    (setting) => !baseChannelIds.has(setting.id),
  )

  return [...options.nextBaseSettings, ...preservedSettings]
}

// The matrix a link reads, with its genes, or why it cannot be: this table has
// no such matrix, or reading it failed. Null for /X, which is read at load.
type ChosenExpressionMatrix =
  | { readonly matrix: string; readonly read: ExpressionMatrixGenes }
  | { readonly unavailable: string }

async function readChosenExpressionMatrix(
  dataset: H5adLifecycleDataset,
  wanted: string | undefined,
  matrices: readonly string[] | null,
  signal: AbortSignal,
): Promise<ChosenExpressionMatrix | null> {
  if (wanted === undefined || wanted === DEFAULT_EXPRESSION_MATRIX) {
    return null
  }

  if (
    matrices === null ||
    !matrices.includes(wanted) ||
    dataset.expressionGenes === undefined
  ) {
    return { unavailable: `this table has no ${wanted}` }
  }

  try {
    return { matrix: wanted, read: await dataset.expressionGenes(wanted, { signal }) }
  } catch (error) {
    if (isAbortError(error)) throw error

    return {
      unavailable: `${wanted} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

interface SegmentedImageLifecycleDataset {
  followMeasurement(listener: (progress: CellMeasurementProgress) => void): () => void
  summary(options?: LoadReadOptions): Promise<SegmentedImageSummary>
}

function isSegmentedImageLifecycleDataset(
  dataset: unknown,
): dataset is SegmentedImageLifecycleDataset {
  return hasFunction(dataset, 'followMeasurement') && hasFunction(dataset, 'summary')
}

function isH5adLifecycleDataset(dataset: unknown): dataset is H5adLifecycleDataset {
  return (
    hasFunction(dataset, 'overview') &&
    hasFunction(dataset, 'genePanel') &&
    hasFunction(dataset, 'annotationGroups') &&
    hasFunction(dataset, 'embeddingOptions') &&
    hasFunction(dataset, 'metadataTracks')
  )
}

function isNativeRgbMorphologyImage(image: MorphologyImage): boolean {
  return (
    image.channelLoaders.length === 3 &&
    image.channelLoaders.every((channel) => channel.info.alphaFromIntensity === false)
  )
}

function isAteraMorphologyDataset(dataset: unknown): dataset is AteraMorphologyDataset {
  return hasFunction(dataset, 'morphologyUrl')
}

export function isVisiumLifecycleDataset(
  dataset: unknown,
): dataset is VisiumLifecycleDataset {
  return (
    isH5adLifecycleDataset(dataset) &&
    hasFunction(dataset, 'meta') &&
    hasFunction(dataset, 'visiumSummary') &&
    hasFunction(dataset, 'tissueImage')
  )
}

function isSpatialDataSummaryDataset(
  dataset: unknown,
): dataset is SpatialDataSummaryDataset {
  return hasFunction(dataset, 'summary')
}

function isMerscopeSummaryDataset(dataset: unknown): dataset is MerscopeSummaryDataset {
  return hasFunction(dataset, 'summary')
}

function isCosmxSummaryDataset(dataset: unknown): dataset is CosmxSummaryDataset {
  return hasFunction(dataset, 'summary')
}

function isMerscopeImageDataset(dataset: unknown): dataset is MerscopeImageDataset {
  return hasFunction(dataset, 'imageOptions') && hasFunction(dataset, 'imageSource')
}

function formatMegabytes(byteLength: number): string {
  return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`
}

function hasFunction<T extends string>(
  value: unknown,
  key: T,
): value is Record<T, (...args: never[]) => unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    key in value &&
    typeof (value as Record<T, unknown>)[key] === 'function'
  )
}
