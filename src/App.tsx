import { forgetEndedS3Access } from './data/s3AccessCleanup'
import { S3AccessError } from './data/s3Access'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import {
  ViewerCore,
  type RoiDrawMode,
  type ViewerTranscriptHoverDetail,
} from './components/ViewerCore'
import type { LegendCategoryVisibilityChange } from './components/ViewerLegend'
import { spatialDataSelectionFor } from './datasets/datasetFactory'
import { parseDatasetReader, type DatasetReader } from './datasets/datasetReader'
import type { SpatialDataSelection } from './datasets/spatialDataDataset'
import {
  spatialDataControlLoading,
  spatialDataControlRestored,
  spatialDataSelectionToShareable,
} from './features/dataset/spatialDataModel'
import { visiumSelectionToShareable } from './features/dataset/visiumModel'
import { visiumHdActiveBinSize } from './features/dataset/visiumHdModel'
import { merscopeImageSelectionToShareable } from './features/dataset/merscopeImageModel'
import { useMerscopeImageWorkflow } from './features/app-shell/useMerscopeImageWorkflow'
import {
  isVisiumHdAnnotationDataset,
  useVisiumHdAnnotationSetsWorkflow,
} from './features/app-shell/useVisiumHdAnnotationSetsWorkflow'
import { ateraImageSelectionToShareable } from './features/dataset/ateraImageModel'
import { useAteraImageWorkflow } from './features/app-shell/useAteraImageWorkflow'
import { useTranscriptWorkflow } from './features/transcripts/useTranscriptWorkflow'
import { useGeneExpressionLayerTelemetry } from './features/genes/useGeneExpressionLayerTelemetry'
import { DEFAULT_EXPRESSION_MATRIX } from './data/expressionMatrix'
import {
  useExpressionMatrix,
  type ExpressionGenesLoader,
} from './features/genes/useExpressionMatrix'
import {
  useGeneSearchColumn,
  type GeneSearchAliasesLoader,
} from './features/genes/useGeneSearchColumn'
import {
  useVisiumHdExpressionProjectionWorkflow,
  type VisiumHdExpressionProjectionState,
} from './features/genes/useVisiumHdExpressionProjectionWorkflow'
import { projectedBoundaryCellCount } from './features/genes/visiumHdExpressionProjection'
import { useAnnotationsSectionModel } from './features/sections/annotationsSectionModel'
import { useCellsSectionModel } from './features/sections/cellsSectionModel'
import {
  collectionAboutFor,
  datasetImageSize,
  useDatasetInfoModel,
} from './features/sections/datasetInfoModel'
import { useImageSectionModel } from './features/sections/imageSectionModel'
import { useTranscriptsSectionModel } from './features/sections/transcriptsSectionModel'
import { useViewSettingsModel } from './features/sections/viewSettingsModel'
import { useLayerPanelModel, type LayerReveal } from './features/shell/layerPanelModel'
import { useImportedSegmentation } from './features/segmentation/useImportedSegmentation'
import { useRunSegmentation } from './features/segmentation/useRunSegmentation'
import { useSegmentRegion } from './features/segmentation/useSegmentRegion'
import {
  IDLE_IMAGE_CELLS_STATE,
  imageCellsLoadingDetail,
  imageCellsMeasuring,
  withCellsLevel,
  type ImageCellsState,
} from './features/segmentation/imageCellsState'
import { useImageCellsModel } from './features/segmentation/useImageCellsModel'
import type { SegmentedImageView } from './datasets/segmentedImageModel'
import type { MorphologyImageChannel } from './data/morphologyImage'
import {
  DEFAULT_SEGMENTATION_OUTLINE_COLOR,
  useSegmentationSectionModel,
} from './features/sections/segmentationSectionModel'
import type { SegmentationPlacement } from './datasets/importedSegmentation'
import {
  segmentationDisplayName,
  segmentationLinkFor,
  segmentationLinkRefusal,
  segmentationSourceFromLink,
  type SegmentationSource,
} from './datasets/segmentationSource'
import { manifestSegmentationSource } from './datasets/datasetManifest'
import { datasetManifestFor } from './data/datasetFiles'
import { addFetchRetryListener, describeFetchRetry } from './data/fetchRetry'
import { lazyIdLookup } from './data/lazyIdLookup'
import { ShellLayout } from './features/shell/ShellLayout'
import { useTopBarModel } from './features/shell/topBarModel'
import {
  ScreenshotRunner,
  screenshotStageText,
} from './features/screenshot/screenshotRunner'
import {
  screenshotFileInfo,
  type ScreenshotModel,
} from './features/screenshot/screenshotModel'
import { useToolShortcuts } from './features/shell/useToolShortcuts'
import { useNarrowScreen } from './features/shell/useNarrowScreen'
import { useCardStackModel } from './features/cards/cardModels'
import { useEmbeddingModel } from './features/sections/embeddingModel'
import type { PlotKind } from './features/plots/plotModel'
import { parsePlotKind, plotDatasetSets } from './features/plots/plotsPanelModel'
import {
  collectionFileStem,
  collectionPlotDatasets,
} from './features/plots/collectionPlotsModel'
import { usePlotsModel } from './features/plots/usePlotsModel'
import type { CellQueryCondition } from './features/query/cellQuery'
import type { CellQueryPictureImage } from './features/query/CellPicture'
import type { CellQueryImageChannel } from './features/query/cellQueryImage'
import {
  formatCellQueryLink,
  overviewFieldsWithValues,
  parseCellQueryLink,
} from './features/query/cellQueryModel'
import { useCellQueryModel } from './features/query/useCellQueryModel'
import { CellColumnReader } from './features/query/cellColumnReader'
import { pythonLegendSection } from './features/python/pythonLegend'
import type { StackPythonSource } from './features/collection/stackPythonLayers'
import { composePythonOverlay, withHighlightLayer } from './rendering/pythonOverlay'
import { largestFirst, type ViewerLegendSection } from './components/viewerLegendTypes'
import { usePythonConsole } from './features/python/usePythonConsole'
import { openPlotsSource } from './features/plots/usePlotsWorkflow'
import {
  availableLayerSections,
  cardForLink,
  cardFromLink,
  closeUnavailableWindows,
  hiddenLayersForLink,
  defaultExpandedSections,
  panelsForLink,
  panelsFromLink,
  withShellLink,
  type ShellPanelAvailability,
  type ShellPanelState,
} from './features/shell/shellLinkModel'
import {
  parseObservationColorMode,
  readDebugModeFromLocation,
  readShareableStateFromLocation,
} from './features/app-shell/appShellModel'
import { DatasetLoadToast } from './features/app-shell/DatasetLoadToast'
import { UndoToast } from './features/app-shell/UndoToast'
import {
  useUndoableRemovals,
  type AnnotationSnapshot,
} from './features/app-shell/useUndoableRemovals'
import { useUndoToast } from './features/app-shell/useUndoToast'
import { StartScreen } from './features/start/StartScreen'
import { LazyStoreStructureDrawer } from './features/store-structure/LazyStoreStructureDrawer'
import { useStoreStructure } from './features/store-structure/useStoreStructure'
import {
  CollectionBar,
  type CollectionBarAnnotations,
} from './features/collection/CollectionBar'
import {
  collectionContrastForLink,
  collectionContrastFromLink,
  collectionOrderForLink,
  collectionOrderFromLink,
  collectionPreviewSizeForLink,
  collectionPreviewSizeFromLink,
  collectionSwitchOpening,
  collectionViewForLink,
  collectionEntryLabel,
  collectionViewFromLink,
  DEFAULT_COLLECTION_PREVIEW_SIZE,
  DEFAULT_COLLECTION_VIEW,
  readAllCollectionPreviews,
  writeReadAllCollectionPreviews,
  type CollectionDatasetOpening,
  type CollectionOrder,
  type CollectionView,
} from './features/collection/collectionModel'
import { useDatasetCollection } from './features/collection/useDatasetCollection'
import type { PreviewMetadataTrack } from './features/collection/collectionPreviewData'
import {
  mainPreviewChannels,
  openPreviewImage,
  type PreviewContrast,
  type PreviewImageChannelsRequest,
} from './features/collection/collectionPreviewImage'
import type { OpenTrackValues } from './features/collection/collectionPreviewStore'
import {
  LinkedSections,
  MainSectionHeader,
  type LinkedSectionsColoring,
} from './features/collection/LinkedSections'
import type { LinkedSectionsScreenshot } from './features/collection/panelScreenshot'
import { SectionStackViewer } from './features/collection/SectionStackViewer'
import { RegionTranscriptsViewer } from './features/region3d/RegionTranscriptsViewer'
import { regionGeneRanking } from './features/region3d/regionTopGenes'
import type {
  RegionReadRequest,
  RegionTranscriptLoaders,
} from './features/region3d/useRegionTranscripts'
import { sectionSplitLink } from './features/collection/sectionSplitModel'
import { useSectionColumns } from './features/collection/useSectionColumns'
import {
  OPENING_STACK_VIEW,
  stackSections,
  stackViewFromLink,
  stackViewLink,
  type StackSection,
  type StackView,
} from './features/collection/sectionStackModel'
import {
  type PanelPatch,
  compareBoundariesForLink,
  compareNucleiForLink,
  comparePlanesForLink,
  compareAnnotationSetsForLink,
  compareRoisForLink,
  compareToolsForLink,
  compareTranscriptsForLink,
  compareChannelsForLink,
  compareImagesForLink,
  compareLinksForLink,
  comparePanelsFromLink,
  panelsAfterOpening,
  shownPanels,
  toggledPanels,
  MAX_LINKED_SECTIONS,
  withOwnPanel,
  withoutPanel,
  withPanel,
  type ComparePanel,
  type PanelLink,
  type ResolvedPanel,
} from './features/collection/linkedSectionsModel'
import type { PanelBoundaryLoaders } from './features/collection/panelBoundaries'
import type { StackTranscriptLoaders } from './features/collection/useStackTranscripts'
import { loadPanelImage, type PanelImage } from './features/collection/panelImage'
import type {
  MainImageChannels,
  PanelImageLoaders,
} from './features/collection/usePanelImage'
import {
  useCollectionPreviewStore,
  useOpenDatasetPreviewStore,
  usePreviewHold,
} from './features/collection/useCollectionPreviews'
import { LinkedViewChannel, type LinkedViewState } from './components/linkedView'
import type { ManifestOpening } from './features/dataset/datasetManifestModel'
import { DEFAULT_MICROMETERS_PER_PIXEL } from './components/viewerMeasurements'
import type {
  InitialViewStateOverride,
  ViewerImageFrame,
} from './components/viewerCoreTypes'
import {
  collectionEntryFor,
  sameDatasetUrl,
  type DatasetCollectionEntry,
} from './datasets/datasetCollection'
import type { DatasetLibraryModel } from './features/start/datasetLibraryModel'
import { EXAMPLES_INDEX_URL } from './features/start/examplesIndex'
import { isS3Address, type S3Settings } from './utils/s3Address'
import { useRecentDatasets } from './features/start/recentDatasets'
import { useExamplesIndex } from './features/start/useExamplesIndex'
import { datasetDisplayName, documentTitle } from './features/app-shell/documentTitle'
import { fieldTakesEscape } from './components/ui/textEntry'
import { focusSpatialView } from './features/app-shell/spatialViewFocus'
import {
  GEOJSON_SHAPES_LEGEND_ID,
  TRANSCRIPT_GENE_LEGEND_ID,
  viewerLegendSections,
} from './features/app-shell/viewerLegendModel'
import { viewerSelectionHighlight } from './features/app-shell/viewerSelectionHighlight'
import { changedMorphologyChannelColors } from './features/morphology/morphologyChannels'
import { colorModeAfterGeneChange } from './features/genes/geneColorModeModel'
import {
  distinctColorsCopy,
  useDistinctCellColors,
} from './features/neighbourhood/useDistinctCellColors'
import type {
  CellMetadataColorStyle,
  ObservationColorMode,
} from './rendering/cellStyling'
import {
  activeVisiumHdRoiStateForPlatform,
  appPlatformAdapterFor,
  isAnnDataPlatform,
  isVisiumHdPlatform,
  loadPlatformBoundaryElements,
  loadPlatformCellOutlines,
  loadPlatformCellTranscriptDistribution,
  loadDatasetPlatformAdapter,
  loadPlatformGeneExpression,
  loadPlatformNucleusBoundaryElements,
  loadPlatformRegionTranscripts,
  openPlatformRegionScan,
  loadPlatformRoiTranscripts,
  loadPlatformTranscriptAggregates,
  loadPlatformTranscriptCapabilities,
  loadPlatformTranscriptViewport,
  nucleusBoundaryControlsVisibleFor,
  PLATFORM_NAMES,
  platformAdapterForPlatform,
  platformAnalysisEmbeddingOptions,
  platformActiveBoundaryCell,
  platformBoundarySurfaceReserved,
  platformExpressionProfileSelection,
  platformRoiElementIds,
  platformRoiSelection,
  platformSelectedEmbeddingElementId,
  transcriptsUnavailableReason,
} from './features/app-shell/platformAdapter'
import {
  resolveAppDependencies,
  type AnalysisEmbeddingsLoader,
  type AnnotationLoader,
  type AppProps,
  type BoundaryElementsLoader,
  type CellOutlinesLoader,
  type CustomMorphologyLayerLoader,
  type CellTranscriptDistributionLoader,
  type GeneExpressionLoader,
  type RoiCellsLoader,
  type RoiGeneStatsLoader,
  type RoiTranscriptsLoader,
  type TranscriptAggregateLoader,
  type TranscriptCapabilitiesLoader,
  type TranscriptViewportLoader,
} from './features/app-shell/appDependencies'
import { useViewerLayerData } from './features/app-shell/useViewerLayerData'
import {
  useDatasetLifecycle,
  type DatasetOpeningState,
  type DatasetPlaneStride,
  type DatasetVolumeCamera,
  type DatasetVolumeRenderMode,
  type DatasetRegionView,
  type StartDatasetLoad,
} from './features/app-shell/useDatasetLifecycle'
import { DEFAULT_VOLUME_RENDER_MODE } from './components/volumeViewerModel'
import type { VolumeRenderMode } from './rendering/volumeLayer'
import { useAppDomainState } from './features/app-shell/useAppDomainState'
import { useVisiumControlsWorkflow } from './features/app-shell/useVisiumControlsWorkflow'
import { useLabelRaster } from './features/app-shell/useLabelRaster'
import { useNucleusSegmentation } from './features/app-shell/useNucleusSegmentation'
import { useCoordinateEmbedding } from './features/app-shell/useCoordinateEmbedding'
import {
  outlinesDrawn,
  rasterDrawn,
  type CellBoundaryDraw,
} from './features/sections/labelRasterModel'
import type { LabelRasterStatus } from './rendering/labelRasterRenderer'
import { xeniumOverviewCells } from './features/roi/roiOverviewCells'
import { useVisiumHdBinWorkflow } from './features/app-shell/useVisiumHdBinWorkflow'
import { useVisiumHdGridLodWorkflow } from './features/app-shell/useVisiumHdGridLodWorkflow'
import { useVisiumHdExpressionProfileWorkflow } from './features/app-shell/useVisiumHdExpressionProfileWorkflow'
import { useViewportDataWorkflow } from './features/app-shell/useViewportDataWorkflow'
import { useShareableUrlHash } from './features/app-shell/useShareableUrlHash'
import { formatMappingRowsScope } from './features/app-shell/visiumHdAppController'
import { gridCellLayerBinSize } from './features/app-shell/visiumHdGridLayerData'
import {
  appendFallbackNoticeEntry,
  appendDebugLogEntry,
  createLoadingTasks,
  isCancellableLoadingTaskId,
  createFallbackNoticeEntry,
  createDebugLogEntry,
  downloadTextFile,
  invalidateLatestRequest,
  shortDatasetLabel,
  type CancellableLoadingTaskId,
  type DatasetLoadProgress,
  type DebugLogAppendOptions,
} from './features/app-shell/appRuntimeModel'
import {
  TRANSCRIPT_EXACT_MANUAL_LOAD_RATIO,
  transcriptDensityContentForRendering,
  transcriptPointsForRendering,
  transcriptStatusCopy,
} from './features/transcripts/transcriptLayerModel'
import { cellDetailStatusCopy } from './features/cells/cellDetailModel'
import {
  IDLE_CELL_EXPRESSION_PROFILE_STATE,
  cellExpressionProfileMatchesSelection,
} from './features/cells/cellExpressionProfileModel'
import type { CellGeneExpressionStatus } from './features/cells/cellGeneExpressionStatus'
import { useCellDetailWorkflow } from './features/cells/useCellDetailWorkflow'
import { useGridCellAssignmentWorkflow } from './features/cells/useGridCellAssignmentWorkflow'
import { useSelectedGridCellScore } from './features/cells/useSelectedGridCellScore'
import {
  analysisEmbeddingCleared,
  analysisEmbeddingStatusCopy,
} from './features/analysis/analysisEmbeddingModel'
import { useAnalysisEmbeddingWorkflow } from './features/analysis/useAnalysisEmbeddingWorkflow'
import { useMorphologyWorkflow } from './features/morphology/useMorphologyWorkflow'
import { useMorphologyPlaneWorkflow } from './features/morphology/useMorphologyPlaneWorkflow'
import {
  morphologyImageFrame,
  morphologyImagePlane,
  ShownMorphologyFrame,
} from './features/morphology/morphologyFrame'
import { useTimePointPlayback } from './features/morphology/useTimePointPlayback'
import { morphologyTimePointDescription } from './features/morphology/morphologyTimePoint'
import { plotFileName } from './features/plots/plotExport'
import { orbitCameraLink, type OrbitCamera } from './components/orbitCamera'
import {
  neighbourhoodSettingsFromLink,
  neighbourhoodSettingsLink,
} from './features/plots/neighbourhoodSettings'
import {
  OPENING_REGION_VIEW,
  regionViewLink,
  type RegionView,
} from './features/region3d/regionViewLink'
import { useChannelSets } from './features/morphology/useChannelSets'
import { formatChannelSetsLink } from './features/morphology/channelSets'
import { MorphologyVolumeView } from './features/morphology/MorphologyVolumeView'
import { morphologyVolumeLevels } from './features/morphology/useMorphologyVolumeWorkflow'
import type { VolumeOverlaySources } from './features/morphology/volumeOverlaySources'
import {
  customMorphologyLayerChannels,
  customMorphologyLayerLinkTimePoint,
  customMorphologyLayerLinkZPlane,
  type CustomImagesToOpen,
  type DatasetImageLayerChoice,
} from './features/morphology/customMorphologyLayers'
import { useCustomLayerPlaneWorkflow } from './features/morphology/useCustomLayerPlaneWorkflow'
import { useCustomMorphologyLayerWorkflow } from './features/morphology/useCustomMorphologyLayerWorkflow'
import { loadDatasetImageLayer } from './features/morphology/datasetImageLayers'
import { useCustomImagesToOpen } from './features/morphology/useCustomImagesToOpen'
import {
  formatMagicLensRadius,
  magicLensRadiusScale,
  magicLensScopeLabel,
  magicLensStatusCopy,
} from './features/roi/magicLensModel'
import { useMagicLensWorkflow } from './features/roi/useMagicLensWorkflow'
import { useVisiumHdMagicLensSummary } from './features/roi/useVisiumHdMagicLensSummary'
import { useRoiWorkflow } from './features/roi/useRoiWorkflow'
import { useSelectionList } from './features/roi/useSelectionList'
import { formatGeneSetColorsLink } from './features/transcripts/transcriptGeneLegendModel'
import { useTranscriptGeneLegend } from './features/transcripts/useTranscriptGeneLegend'
import { useTranscriptHover } from './features/transcripts/useTranscriptHover'
import {
  selectionDatasetKey,
  selectionDisplayName,
  selectionOutlines,
  selectionsAsGeometricAnnotations,
  type SavedSelection,
} from './features/roi/selectionListModel'
import { referenceSampleIndices } from './features/roi/roiEnrichmentModel'
import { useVisiumHdRoiWorkflow } from './features/roi/useVisiumHdRoiWorkflow'
import {
  loadPlatformRoiCells,
  loadPlatformRoiGeneStats,
} from './features/app-shell/platformRoiLoaders'
import { panelToolLoaders } from './features/collection/panelTools'
import {
  roiGeneDatasetWarmupKey,
  roiGeneStatsStatusCopy,
  roiStatusCopy,
  defaultRoiName,
  summarizeRoiCells,
} from './features/roi/roiModel'
import { geneExpressionZScoreCells } from './data/geneExpressionLod'
import {
  gridCellDatumDeckCenter,
  summarizeVisiumHdRoiBins,
  visiumHdRoiStatusCopy,
} from './features/roi/visiumHdRoiModel'
import { useDatasetDiagnosticsWorkflow } from './features/diagnostics/useDatasetDiagnosticsWorkflow'
import {
  annotationLabelsForCell,
  annotationStatusCopy,
  changedAnnotationColors,
  compactHiddenAnnotationIds,
  filterAnnotationsByVisibleClasses,
  filterAnnotationsByVisibleSets,
  annotationGroupIdNamed,
  linkAnnotationGroupId,
  placedAnnotationCellCount,
  type AnnotationState,
} from './features/annotations/annotationModel'
import { decodeShapesLink } from './features/annotations/geometricAnnotationLink'
import {
  geometricAnnotationFromRoiSelection,
  geometricAnnotationsEmptyMessage,
  geometricAnnotationsImportFailedMessage,
  geometricAnnotationClasses,
  geometricAnnotationsSkippedMessage,
  geometricAnnotationsToGeoJson,
  parseGeometricAnnotationsGeoJson,
  type GeoJsonCoordinateUnit,
  removeGeometricAnnotation,
  updateGeometricAnnotationColor,
  updateGeometricAnnotationVisibility,
  updateGeometricAnnotationsVisibility,
} from './features/annotations/geometricAnnotationModel'
import { useAnnotationWorkflow } from './features/annotations/useAnnotationWorkflow'
import { useShapesLink } from './features/annotations/useShapesLink'
import {
  useCellMetadataTrackValues,
  type CellMetadataTrackValuesLoader,
} from './features/annotations/useCellMetadataTrackValues'
import {
  EMPTY_GENE_EXPRESSION_SCALE_DOMAIN,
  expressionMatrixLabel,
  expressionMatrixOf,
  geneExpressionBatchScaleKey,
  geneExpressionScaleDomainWith,
  geneExpressionScaleSource,
  genePanelMissingGenes,
  IDLE_GENE_EXPRESSION_STATE,
  type GeneExpressionState,
  geneExpressionModeLabel,
  geneExpressionStatusCopy,
  genePanelStatusCopy,
  formatGeneSetsLink,
} from './features/genes/geneControlsModel'
import {
  formatGeneScaleRange,
  geneScalePercentile,
} from './features/genes/geneScaleRange'
import {
  collectStructuredLoadErrors,
  createStructuredLoadError,
  formatStructuredError,
  type StructuredLoadError,
} from './features/errors/loadErrorModel'
import {
  IDLE_BOUNDARY_LOAD_STATE,
  IDLE_DATASET_LOAD_STATE,
  morphologyLoadFailed,
  viewerBoundaryLoadState,
} from './features/dataset/datasetLoadModel'
import type { TranscriptFeatureFilterMode } from './data/transcriptOverlay'
import type { RoiSelection } from './data/roiSelection'
import { detectPerformanceBudget, type PerformanceBudget } from './data/performanceBudget'
import { imagePixelFrame, placedImageExtent } from './data/imagePyramid'
import { parseShareableState, type ShareableState } from './data/shareableState'
import {
  appendTelemetryEvent,
  telemetryEvent,
  type TelemetryEvent,
} from './data/telemetry'
import type { FallbackNotice } from './data/fallbackNotice'
import { clearMissingZarrChunks } from './zarr/zarrMissingChunks'
import { normalizeLayerOpacity } from './rendering/layerOpacity'
import {
  createGeneExpressionElementStyleIndex,
  geometricAnnotationsToLayerData,
  geneExpressionScoreSpread,
  nonFiniteScoreCount,
  styleCellBoundaryByGeneExpression,
  styleGridCellByGeneExpression,
  unscoredGridCell,
} from './rendering/deckLayers'
import { annotationPaletteColor } from './rendering/annotationPalette'
import { useViewerStore } from './store/viewerStore'
import type { MorphologyImage } from './data/morphologyImage'
import {
  micrometers,
  micrometersPerPixelY,
  scaledImagePixelFrame,
  type BBox,
} from './data/coords'
import { MICROMETERS } from './data/units'
import type { CellId } from './data/cellid'
import { slug } from './utils/slug'
import type {
  GeneExpressionBatch,
  SpatialElement,
  DatasetCell,
} from './datasets/spatialDataset'
import type { AnalysisEmbedding } from './data/analysisEmbeddings'
import type { ContinuousCellMetadataValue } from './data/customAnnotations'
import type {
  GeneExpressionScoreMode,
  GeometricAnnotationDatum,
} from './rendering/deckLayers'
import type {
  CellBoundaryDatum,
  GridCellDatum,
  OverviewCellDatum,
} from './rendering/deckLayers'
import {
  EMPTY_GRID_CELL_COLUMNS,
  gridCellAt,
  gridCellById,
} from './rendering/gridCellColumns'
import type {
  ViewerLabelRaster,
  ViewerMagicLensDetail,
  ViewerMagicLensStatus,
  ViewerRoiRedraw,
  ViewerViewportDetail,
} from './components/ViewerCore'
import type { RoiEdit } from './components/viewerRoiEditing'
import type { Annotation } from './data/annotation'

const EMPTY_CELL_BOUNDARY_DATA: readonly CellBoundaryDatum[] = []
const EMPTY_SPATIAL_ELEMENTS: readonly SpatialElement[] = []
const EMPTY_GENE_EXPRESSION_ELEMENTS: readonly OverviewCellDatum[] = []
const EMPTY_ANNOTATIONS: readonly Annotation[] = []
const EMPTY_GROUPS: readonly { readonly id: string; readonly label: string }[] = []
const EMPTY_GENE_NAMES: readonly string[] = []
const NO_MORPHOLOGY_CHANNELS: readonly MorphologyImageChannel[] = []
const NO_DATASET_IMAGE_LAYERS: readonly DatasetImageLayerChoice[] = []

export type {
  AnalysisEmbeddingsLoader,
  AnnotationGroupLoader,
  AnnotationLoader,
  AutoChannelContrastLoader,
  AppDependencies,
  AppDependencyOverrides,
  BoundaryElementsLoader,
  CellTranscriptDistributionLoader,
  DatasetDiagnosticsRunner,
  DatasetOverviewLoader,
  DatasetWarmupLoader,
  GeneExpressionLoader,
  GenePanelLoader,
  MorphologyImageLoader,
  CustomMorphologyLayerLoader,
  RoiCellsLoader,
  RegionTranscriptsLoader,
  RoiGeneStatsLoader,
  RoiTranscriptsLoader,
  SpatialDatasetDetector,
  SpatialDatasetLoader,
  TranscriptAggregateLoader,
  TranscriptCapabilitiesLoader,
  TranscriptViewportLoader,
} from './features/app-shell/appDependencies'

// Shapes passed while the Annotations section hides them (15.2-C).
const NO_GEOMETRY_LAYERS: readonly GeometricAnnotationDatum[] = []
// The rings of Cell Query's matches: the selections' amber (a11y-ui review
// ISS-144).
const CELL_QUERY_RING_COLOR = [240, 200, 75] as const
// Previews show the tissue only unless cells are coloured by genes.
const NO_PREVIEW_GENES: readonly string[] = []
// Genes for per-gene transcript reads on platforms that do not have them.
const NO_PER_GENE_TRANSCRIPT_GENES: readonly string[] = []

// The number fields the Cell color modes need (cellFieldsWithValues).
const CELL_COLOUR_FIELDS: readonly ('transcriptCount' | 'cellArea')[] = [
  'transcriptCount',
  'cellArea',
]

export function App({ dependencies }: AppProps = {}) {
  const {
    dataset: {
      detectSpatialDataset,
      getSpatialDataset,
      loadCollection,
      loadDatasetOverview,
      loadExamplesIndex,
      loadGenePanel,
      retainDataset,
      warmDatasetForRoi,
    },
    morphology: {
      cellposeUnsupportedReason,
      computeAutoChannelContrast,
      createCellposeSegmenter,
      createStardistSegmenter,
      loadCustomMorphologyLayer,
      loadMorphologyImage,
    },
    spatialElements: { loadBoundaryElements },
    annotations: { loadAnnotationGroups, loadAnnotations },
    analysis: { loadAnalysisEmbeddings },
    roi: {
      loadRoiCells,
      loadRoiGeneStats,
      loadRoiTranscripts,
      loadRegionTranscripts,
      loadCellRow,
    },
    transcripts: {
      loadCellTranscriptDistribution,
      loadTranscriptAggregates,
      loadTranscriptCapabilities,
      loadTranscriptViewport,
    },
    genes: { loadGeneExpression },
    diagnostics: {
      readParquetRows,
      readParquetStructure,
      readStoreStructure,
      runDatasetDiagnostics,
    },
  } = resolveAppDependencies(dependencies)

  // An old link's tab opens as panels, a tool or a card (15.2-H).
  const [initialShareableState] = useState<ShareableState>(() =>
    withShellLink(readShareableStateFromLocation()),
  )
  const [performanceBudget] = useState<PerformanceBudget>(() => detectPerformanceBudget())
  const [debugMode, setDebugMode] = useState(readDebugModeFromLocation)
  const [shellPanels, setShellPanels] = useState<ShellPanelState>(() =>
    panelsFromLink(initialShareableState),
  )
  // The neighbourhood matrix's Radius, Shuffles and Value (plan 33), in the
  // link as nbhd= while it is the plot.
  const [neighbourhoodSettings, setNeighbourhoodSettings] = useState(() =>
    neighbourhoodSettingsFromLink(initialShareableState.neighbourhood),
  )
  const [plotKind, setPlotKind] = useState<PlotKind>(() =>
    parsePlotKind(initialShareableState.plot),
  )
  // The Plots panel's Group by, in the link as groupBy= once a set is
  // chosen (plan 33).
  const [plotGroupBy, setPlotGroupBy] = useState<string | null>(
    () => initialShareableState.plotGroupBy ?? null,
  )
  // The Cell Query window's conditions, kept in the link (plan 23-D9).
  const [queryConditions, setQueryConditions] = useState<readonly CellQueryCondition[]>(
    () => parseCellQueryLink(initialShareableState.query),
  )
  // The dataset load's current step, for the loading list.
  const [datasetLoadProgress, setDatasetLoadProgress] =
    useState<DatasetLoadProgress | null>(null)
  const [collectionView, setCollectionView] = useState<CollectionView>(() =>
    collectionViewFromLink(initialShareableState),
  )
  const [collectionOrder, setCollectionOrder] = useState<CollectionOrder>(() =>
    collectionOrderFromLink(initialShareableState),
  )
  const [collectionContrast, setCollectionContrast] = useState<PreviewContrast>(() =>
    collectionContrastFromLink(initialShareableState),
  )
  const [collectionPreviewSize, setCollectionPreviewSize] = useState(() =>
    collectionPreviewSizeFromLink(initialShareableState),
  )
  // Not in the link: see readAllCollectionPreviews.
  const [collectionPreviewsReadAll, setCollectionPreviewsReadAll] = useState(() =>
    readAllCollectionPreviews(),
  )
  // Sections of the collection shown beside the open dataset (compare=), each
  // linked to the main view or not (compareLink=), and the view the linked
  // ones share with it.
  const [comparePanels, setComparePanels] = useState<readonly ComparePanel[]>(() =>
    comparePanelsFromLink(
      initialShareableState.compareUrls,
      initialShareableState.compareLinks,
      initialShareableState.compareImages,
      initialShareableState.compareChannels,
      initialShareableState.compareBoundaries,
      {
        nuclei: initialShareableState.compareNuclei,
        transcripts: initialShareableState.compareTranscripts,
        planes: initialShareableState.comparePlanes,
        annotationSets: initialShareableState.compareAnnotationSets,
        tools: initialShareableState.compareTools,
        selections: initialShareableState.compareRois,
      },
    ),
  )
  // Where each unlinked panel has moved to, for the address, by its link:
  // its view once it rests.
  const [panelViewReports, setPanelViewReports] = useState<
    ReadonlyMap<PanelLink, LinkedViewState | null>
  >(() => new Map())
  const [linkedViewChannel] = useState(() => new LinkedViewChannel())
  // The collection whose open dataset's serial sections are stacked in 3D
  // over the views (sectionView=3d), so the stack closes with it.
  const [sectionStackCollectionUrl, setSectionStackCollectionUrl] = useState(() =>
    initialShareableState.sectionView === '3d'
      ? (initialShareableState.collectionUrl ?? null)
      : null,
  )
  // The stack's camera, Depth and sections shown, which the link keeps: the
  // link's, for the stack of its dataset's coordinate system, until a stack
  // reports its own. Kept while the stack is closed, so it opens again as
  // it was.
  const [sectionStackView, setSectionStackView] = useState<{
    // The coordinate system it belongs to; null for the link's.
    readonly stack: string | null
    readonly linkDatasetUrl: string | null
    readonly view: StackView
  }>(() => ({
    stack: null,
    linkDatasetUrl: initialShareableState.datasetUrl ?? null,
    view:
      initialShareableState.sectionView === '3d'
        ? stackViewFromLink(initialShareableState)
        : OPENING_STACK_VIEW,
  }))
  // The view kept when a registered section opens in place of another, for
  // that opening only.
  const [carriedView, setCarriedView] = useState<{
    readonly url: string
    readonly view: InitialViewStateOverride
  } | null>(null)
  // What an opened collection entry brings (the sections beside it, the view
  // it keeps, whether the 3D stack closes), applied when its load commits:
  // until then, and for good if it fails or is cancelled, the open dataset
  // keeps its own.
  // The view an image keeps when its cells view opens or closes (34-D1):
  // the same image, so the same place.
  const viewChangeViewRef = useRef<{
    readonly url: string
    readonly view: InitialViewStateOverride
  } | null>(null)
  const pendingCollectionLayoutRef = useRef<{
    readonly url: string
    readonly carriedView: {
      readonly url: string
      readonly view: InitialViewStateOverride
    } | null
    readonly panels: readonly ComparePanel[]
    readonly closesStack: boolean
  } | null>(null)

  const datasetUrl = useViewerStore((state) => state.datasetUrl)
  const datasetReader = useViewerStore((state) => state.datasetReader)
  // Screenshots of the spatial view (plan 27), one at a time.
  const [screenshotRunner] = useState(() => new ScreenshotRunner())
  const screenshotState = useSyncExternalStore(
    screenshotRunner.subscribe,
    screenshotRunner.getState,
  )
  const setDatasetUrl = useViewerStore((state) => state.setDatasetUrl)
  const setDatasetReader = useViewerStore((state) => state.setDatasetReader)
  const s3Settings = useViewerStore((state) => state.s3Settings)
  const setS3Settings = useViewerStore((state) => state.setS3Settings)
  const appState = useAppDomainState({ initialShareableState, performanceBudget })
  const {
    annotations: {
      annotationColors,
      annotationGroupState,
      annotationImportUrl,
      annotationState,
      cellMetadataTracks,
      geometricAnnotationImportMessage,
      geometricAnnotations,
      hiddenAnnotationIds,
      hiddenAnnotationSetIds,
      selectedAnnotationGroupId,
      selectedCellMetadataTrackId,
      setAnnotationColors,
      setAnnotationGroupState,
      setAnnotationImportUrl,
      setAnnotationState,
      setCellMetadataTracks,
      setGeometricAnnotationImportMessage,
      setGeometricAnnotations,
      setHiddenAnnotationIds,
      setHiddenAnnotationSetIds,
      setSelectedAnnotationGroupId,
      setSelectedCellMetadataTrackId,
    },
    analysis: {
      analysisEmbeddingState,
      selectedEmbeddingKind,
      setAnalysisEmbeddingState,
      setSelectedEmbeddingKind,
    },
    cells: {
      cellDetailState,
      cellTranscriptDistributionState,
      setCellDetailState,
      setCellTranscriptDistributionState,
    },
    dataset: {
      boundaryState,
      nucleusBoundaryState,
      cellFeatureMatrixCapabilityState,
      datasetAbout,
      datasetManifestDefaults,
      datasetPlatform,
      datasetWarmupState,
      diagnosticsState,
      loadState,
      morphologyState,
      pendingDatasetLoadState,
      setBoundaryState,
      setNucleusBoundaryState,
      setCellFeatureMatrixCapabilityState,
      setDatasetAbout,
      setDatasetManifestDefaults,
      setDatasetPlatform,
      setDatasetWarmupState,
      setDiagnosticsState,
      setLoadState,
      setMorphologyState,
      setPendingDatasetLoadState,
    },
    genes: {
      geneExpressionBatch,
      geneExpressionColorScale,
      geneExpressionDetailMode,
      geneExpressionScaleDomain,
      geneExpressionScaleRange,
      geneExpressionScoreMode,
      geneExpressionState,
      genePanelState,
      savedGeneSets,
      selectedGenes,
      setGeneExpressionBatch,
      setGeneExpressionColorScale,
      setGeneExpressionDetailMode,
      setGeneExpressionScaleDomain,
      setGeneExpressionScaleRange,
      setGeneExpressionScoreMode,
      setGeneExpressionState,
      setGenePanelState,
      setSavedGeneSets,
      setSelectedGenes,
    },
    layers: {
      boundaryCellLimit,
      cellBoundaryOpacity,
      cellFillOpacity,
      cellPointScale,
      coordinateUnit,
      imageLayerOpacity,
      layerVisibility,
      measurementEnabled,
      measurementResetKey,
      measurementUnit,
      observationColorMode,
      simplifyOutlines,
      setBoundaryCellLimit,
      setSimplifyOutlines,
      setCellBoundaryOpacity,
      setCellFillOpacity,
      setCellPointScale,
      setCoordinateUnit,
      setImageLayerOpacity,
      setLayerVisibility,
      setMeasurementEnabled,
      setMeasurementResetKey,
      setMeasurementUnit,
      setObservationColorMode,
      setShowCellBoundaries,
      setShowAxes,
      setShowHoverTooltips,
      setShowLegend,
      setShowMinimap,
      setShowNavigation,
      setShowNucleusBoundaries,
      setShowScaleBar,
      showAxes,
      showCellBoundaries,
      showHoverTooltips,
      showLegend,
      showMinimap,
      showNavigation,
      showNucleusBoundaries,
      showScaleBar,
    },
    magicLens: {
      magicLensActive,
      magicLensRadiusMicrometers,
      magicLensScope,
      magicLensState,
      setMagicLensActive,
      setMagicLensRadiusMicrometers,
      setMagicLensScope,
      setMagicLensState,
    },
    morphology: {
      autoContrastChannelIds,
      boundaryElements,
      customImageLayerOpacities,
      customMorphologyLayerState,
      customMorphologyLayers,
      flatMorphologyImage,
      linkedSegmentSettings,
      morphologyChannelSettings,
      morphologyImage,
      nucleusBoundaryElements,
      provisionalContrast,
      savedChannelSets,
      setAutoContrastChannelIds,
      setBoundaryElements,
      setCustomImageLayerOpacities,
      setCustomMorphologyLayerState,
      setCustomMorphologyLayers,
      setFlatMorphologyImage,
      setLinkedSegmentSettings,
      setMorphologyChannelSettings,
      setMorphologyImage,
      setNucleusBoundaryElements,
      setProvisionalContrast,
      setSavedChannelSets,
      setShouldLoadMorphology,
      shouldLoadMorphology,
    },
    roi: {
      roiGeneStatsState,
      roiGeneViewportWarmupState,
      roiMode,
      roiName,
      roiReferenceState,
      roiState,
      roiTranscriptExportState,
      setRoiGeneStatsState,
      setRoiGeneViewportWarmupState,
      setRoiMode,
      setRoiName,
      setRoiReferenceState,
      setRoiState,
      setRoiTranscriptExportState,
      setVisiumHdRoiState,
      visiumHdRoiState,
    },
    runtime: {
      debugLog,
      fallbackNotices,
      setDebugLog,
      setFallbackNotices,
      setTelemetryEvents,
      telemetryEvents,
    },
    selection: {
      currentViewportDetail,
      selectedBoundaryCell,
      selectedCell,
      selectedGridCell,
      setCurrentViewportDetail,
      setSelectedBoundaryCell,
      setSelectedCell,
      setSelectedGridCell,
      setShareableViewState,
      setSpatialFocusRequest,
      shareableViewState,
      spatialFocusRequest,
    },
    transcripts: {
      hiddenTranscriptGeneSets,
      hiddenTranscriptGenes,
      hoveredTranscript,
      manualTranscriptExactRequestKey,
      pinnedTranscript,
      setHiddenTranscriptGeneSets,
      setHiddenTranscriptGenes,
      setHoveredTranscript,
      setManualTranscriptExactRequestKey,
      setPinnedTranscript,
      setShowTranscriptOverlay,
      setTranscriptCapabilityState,
      setTranscriptDensityColorScale,
      setTranscriptDetailMode,
      setTranscriptExactPointLimit,
      setTranscriptFeatureFilterMode,
      setTranscriptGeneColors,
      setTranscriptGeneOnly,
      setTranscriptGeneSetColors,
      setTranscriptLayerState,
      setTranscriptMinQv,
      setTranscriptOpacity,
      setTranscriptPointColorMode,
      setTranscriptPointSize,
      showTranscriptOverlay,
      transcriptCapabilityState,
      transcriptDensityColorScale,
      transcriptDetailMode,
      transcriptExactPointLimit,
      transcriptFeatureFilterMode,
      transcriptGeneColors,
      transcriptGeneOnly,
      transcriptGeneSetColors,
      transcriptLayerState,
      transcriptMinQv,
      transcriptOpacity,
      transcriptPointColorMode,
      transcriptPointSize,
    },
    spatialData: { setSpatialDataControlState, spatialDataControlState },
    visium: { setVisiumControlState, visiumControlState },
    merscope: {
      merscopeImageState,
      merscopeTranscripts,
      setMerscopeImageState,
      setMerscopeTranscripts,
    },
    atera: { ateraImageState, setAteraImageState },
    visiumHd: {
      gridCellAssignmentState,
      overviewCells,
      setGridCellAssignmentState,
      setOverviewCells,
      setSpatialGridCells,
      setVisiumHdControlState,
      setVisiumHdExpressionProfileState,
      spatialGridCells,
      visiumHdControlState,
      visiumHdExpressionProfileState,
    },
    tools: { activeTool, setActiveTool },
  } = appState
  const effectiveTranscriptFeatureFilterMode: TranscriptFeatureFilterMode =
    selectedGenes.length === 0 ? 'all' : transcriptFeatureFilterMode
  const loadRequestId = useRef(0)
  const visiumHdBinRequestId = useRef(0)
  const analysisEmbeddingRequestId = useRef(0)
  const boundaryRequestId = useRef(0)
  const nucleusBoundaryRequestId = useRef(0)
  const geneExpressionRequestId = useRef(0)
  const roiRequestId = useRef(0)
  const roiTranscriptExportRequestId = useRef(0)
  const transcriptCapabilityRequestId = useRef(0)
  const transcriptRequestId = useRef(0)
  const magicLensRequestId = useRef(0)
  const cellDetailRequestId = useRef(0)
  const gridCellAssignmentRequestId = useRef(0)
  const visiumHdExpressionProfileRequestId = useRef(0)
  const cellTranscriptDistributionRequestId = useRef(0)
  const magicLensDebounceRef = useRef<number | null>(null)
  const magicLensLastDetailRef = useRef<ViewerMagicLensDetail | null>(null)
  const magicLensLastQueryKeyRef = useRef<string | null>(null)
  const debugLogIdRef = useRef(0)
  const fallbackNoticeIdRef = useRef(0)
  const datasetAbortRef = useRef<AbortController | null>(null)
  const datasetWarmupAbortRef = useRef<AbortController | null>(null)
  const diagnosticsAbortRef = useRef<AbortController | null>(null)
  const { handleTranscriptHover, latestTranscriptHoverRef } =
    useTranscriptHover(setHoveredTranscript)
  const analysisEmbeddingAbortRef = useRef<AbortController | null>(null)
  const boundaryAbortRef = useRef<AbortController | null>(null)
  const nucleusBoundaryAbortRef = useRef<AbortController | null>(null)
  const geneExpressionAbortRef = useRef<AbortController | null>(null)
  const roiAbortRef = useRef<AbortController | null>(null)
  const roiTranscriptExportAbortRef = useRef<AbortController | null>(null)
  const transcriptCapabilityAbortRef = useRef<AbortController | null>(null)
  const transcriptAbortRef = useRef<AbortController | null>(null)
  const roiGeneViewportWarmupAbortRef = useRef<AbortController | null>(null)
  const roiGeneViewportWarmupTimeoutRef = useRef<number | null>(null)
  const roiGeneViewportWarmupKeyRef = useRef<string | null>(null)
  const cellFeatureMatrixCapabilityKeyRef = useRef<string | null>(null)
  const spatialFocusRequestIdRef = useRef(0)
  const magicLensAbortRef = useRef<AbortController | null>(null)
  const cellDetailAbortRef = useRef<AbortController | null>(null)
  const gridCellAssignmentAbortRef = useRef<AbortController | null>(null)
  const visiumHdExpressionProfileAbortRef = useRef<AbortController | null>(null)
  const cellTranscriptDistributionAbortRef = useRef<AbortController | null>(null)
  const customMorphologyLayerAbortRef = useRef<AbortController | null>(null)
  const autoContrastChannelIdsRef = useRef<Set<string>>(new Set())
  const customMorphologyLayerIdRef = useRef(0)
  const customMorphologyLayerRequestIdRef = useRef(0)
  const roiIdRef = useRef(0)
  const geometricAnnotationIdRef = useRef(0)
  const boundaryViewportKeyRef = useRef<string | null>(null)
  const nucleusBoundaryViewportKeyRef = useRef<string | null>(null)
  const geneExpressionViewportKeyRef = useRef<string | null>(null)
  const geneExpressionLayerTimingKeyRef = useRef<string | null>(null)
  const transcriptViewportKeyRef = useRef<string | null>(null)
  const lastViewportDetailRef = useRef<ViewerViewportDetail | null>(null)
  const initialShareableStateRef = useRef<DatasetOpeningState | null>(
    initialShareableState,
  )
  const initialAnnotationImportUrlRef = useRef(
    initialShareableState.annotationUrl?.trim() || null,
  )
  // Annotation sets a link names (groups=), or the set a collection dataset
  // keeps, loaded once that dataset is ready.
  const pendingAnnotationGroupsRef = useRef<PendingAnnotationGroups | null>(
    initialShareableState.annotationGroupIds === undefined
      ? null
      : pendingAnnotationGroupsFor(initialShareableState),
  )
  // The link's set while it loads, which the link's annotationUrl= import
  // waits for.
  const linkAnnotationSetLoadRef = useRef<Promise<void> | null>(null)
  const initialSharedRoiSelectionRef = useRef<RoiSelection | null>(
    initialShareableState.roiSelection ?? null,
  )
  // The colour mode to go back to when the last class is removed.
  const colorModeBeforeAnnotationsRef = useRef<ObservationColorMode>('transcript-count')
  // The colour mode to go back to when the last gene is removed.
  const colorModeBeforeGenesRef = useRef<ObservationColorMode>(
    nonGeneColorMode(
      parseObservationColorMode(initialShareableState.observationColorMode),
    ),
  )
  const didApplyInitialDatasetUrlRef = useRef(false)
  const startDatasetLoadRef = useRef<StartDatasetLoad | null>(null)
  // A link's custom image layers for its dataset, else the manifest's, set
  // when the dataset's load commits.
  const [customImagesToOpen, setCustomImagesToOpen] = useState<CustomImagesToOpen | null>(
    null,
  )
  // The camera and annotation set the loading dataset's manifest opens it
  // with, where a link for it names neither (set when its load commits).
  const [manifestOpening, setManifestOpening] = useState<ManifestOpening | null>(null)
  const initialShouldLoadMorphologyRef = useRef(shouldLoadMorphology)
  const isLoading =
    loadState.status === 'loading' || pendingDatasetLoadState.status === 'loading'
  const loadedDatasetUrl = loadState.status === 'ready' ? loadState.url : null
  // The manifest's annotation set loads as a link's does, once its dataset
  // lists its sets.
  const handleManifestOpening = useCallback(
    (opening: ManifestOpening | null) => {
      setManifestOpening(opening)

      if (opening?.annotationSet !== undefined) {
        pendingAnnotationGroupsRef.current = {
          datasetUrl: opening.datasetUrl,
          openUrl: loadedDatasetUrl,
          groupIds: [opening.annotationSet],
          annotationColors: undefined,
          hiddenAnnotationIds: undefined,
          shownAnnotationIds: undefined,
          hiddenAnnotationSetIds: undefined,
          switchColorMode: false,
          namedBy: 'dataset manifest',
        }
      }
    },
    [loadedDatasetUrl],
  )
  // The dataset shown, and one being opened in its place, stay open however
  // many others the collection previews open.
  const shownDatasetUrl = loadState.status === 'idle' ? null : loadState.url
  const openingDatasetUrl =
    pendingDatasetLoadState.status === 'loading' ? pendingDatasetLoadState.url : null
  useEffect(() => {
    if (shownDatasetUrl === null) return
    return retainDataset(shownDatasetUrl)
  }, [retainDataset, shownDatasetUrl])
  useEffect(() => {
    if (openingDatasetUrl === null) return
    return retainDataset(openingDatasetUrl)
  }, [openingDatasetUrl, retainDataset])
  const linkNamesDataset = (initialShareableState.datasetUrl?.trim() ?? '') !== ''
  // Until the dataset the link names has opened, failed or been cancelled, or
  // another is opening, the address keeps the link (useShareableUrlHash).
  const [linkOpeningStage, setLinkOpeningStage] = useState<
    'waiting' | 'loading' | 'done'
  >(linkNamesDataset ? 'waiting' : 'done')
  if (linkOpeningStage !== 'done') {
    const nextStage =
      loadState.status === 'ready' ||
      loadState.status === 'error' ||
      (loadState.status === 'loading' &&
        loadState.url.trim() !== initialShareableState.datasetUrl?.trim()) ||
      (loadState.status === 'idle' && linkOpeningStage === 'loading')
        ? 'done'
        : loadState.status === 'loading'
          ? 'loading'
          : linkOpeningStage
    if (nextStage !== linkOpeningStage) setLinkOpeningStage(nextStage)
  }
  // Set below, where the functions that open datasets are defined.
  const openCollectionDatasetRef = useRef<
    ((url: string, opening: CollectionDatasetOpening) => void) | null
  >(null)
  const datasetCollection = useDatasetCollection({
    initialUrl: initialShareableState.collectionUrl,
    linkOpensDataset: linkNamesDataset,
    loadCollection,
    loadedDatasetUrl,
    onOpenDataset: (url, opening) => {
      openCollectionDatasetRef.current?.(url, opening)
    },
  })
  const collectionEntry =
    datasetCollection.state.status === 'ready'
      ? collectionEntryFor(datasetCollection.state.collection, loadedDatasetUrl)
      : undefined
  const loadedDatasetName = datasetDisplayName(
    loadedDatasetUrl,
    datasetAbout?.name ?? collectionEntry?.name,
  )
  // Beside its collection's sections, the open dataset is named by its
  // collection label, as they are, on screen and in a screenshot (a11y-ui
  // review ISS-143).
  const mainSectionName =
    collectionEntry === undefined
      ? loadedDatasetName
      : collectionEntryLabel(collectionEntry)
  const readyCollection =
    datasetCollection.state.status === 'ready' ? datasetCollection.state.collection : null
  // A collection's dataset being opened is named by its collection label, as
  // the bar and its panels name it, not by its file (a11y-ui review ISS-102).
  const collectionLabelFor = (url: string | null): string | undefined => {
    const entry =
      readyCollection === null || url === null
        ? undefined
        : collectionEntryFor(readyCollection, url)
    return entry === undefined ? undefined : collectionEntryLabel(entry)
  }
  const readyCollectionAbout = useMemo(
    () => collectionAboutFor(readyCollection),
    [readyCollection],
  )
  // The open dataset as its own panels name it without a collection.
  const ownPanelEntry = useMemo(
    (): DatasetCollectionEntry | null =>
      loadedDatasetUrl === null
        ? null
        : {
            path: loadedDatasetUrl,
            url: loadedDatasetUrl,
            ...(loadedDatasetName === null ? {} : { name: loadedDatasetName }),
          },
    [loadedDatasetName, loadedDatasetUrl],
  )
  const linkedSections = useMemo(
    () => shownPanels(readyCollection, loadedDatasetUrl, comparePanels, ownPanelEntry),
    [comparePanels, loadedDatasetUrl, ownPanelEntry, readyCollection],
  )
  const linkedSectionEntries = useMemo(
    () => linkedSections.map(({ entry }) => entry),
    [linkedSections],
  )
  const handlePanelViewReport = useCallback(
    (link: PanelLink, view: LinkedViewState | null) => {
      setPanelViewReports((current) => {
        const next = new Map(current)
        // Only the links of panels still shown are kept.
        for (const key of next.keys()) {
          if (!linkedSections.some((item) => item.panel.link === key)) next.delete(key)
        }
        return next.set(link, view)
      })
    },
    [linkedSections],
  )
  const handlePanelChange = useCallback(
    (panel: ResolvedPanel, patch: PanelPatch) => {
      setComparePanels(withPanel(linkedSections, panel, patch))
    },
    [linkedSections],
  )
  // The main view's image, for the open dataset's own panels, which show it
  // rather than read it again (plan 30-D8). A ref, so a new plane or image
  // does not reload every panel's.
  const mainPanelImageRef = useRef<{
    readonly url: string | null
    readonly image: PanelImage | null
  }>({ url: null, image: null })
  useEffect(() => {
    mainPanelImageRef.current = {
      url: loadedDatasetUrl,
      image:
        morphologyImage !== null
          ? {
              kind: 'pyramid',
              image: morphologyImage,
              enabledChannelIds: undefined,
              autoContrast: false,
            }
          : flatMorphologyImage !== null
            ? { kind: 'flat', image: flatMorphologyImage }
            : null,
    }
  }, [flatMorphologyImage, loadedDatasetUrl, morphologyImage])
  // A panel reads its section's image as the main view would (plan 30-D4).
  const panelImageLoaders = useMemo(
    (): PanelImageLoaders => ({
      loadPanelImage: (url, signal) => {
        const main = mainPanelImageRef.current

        return main.url !== null && main.image !== null && sameDatasetUrl(url, main.url)
          ? Promise.resolve(main.image)
          : loadPanelImage(
              url,
              { detectSpatialDataset, getSpatialDataset, loadMorphologyImage },
              signal,
            )
      },
      retainDataset,
      computeAutoChannelContrast,
    }),
    [
      computeAutoChannelContrast,
      detectSpatialDataset,
      getSpatialDataset,
      loadMorphologyImage,
      retainDataset,
    ],
  )
  // A panel reads its section's outlines as the main view reads its own
  // (plan 30-D9).
  const panelBoundaryLoaders = useMemo(
    (): PanelBoundaryLoaders => ({
      hasCellBoundaries: async (url, signal) => {
        const dataset = await getSpatialDataset(url, { signal })
        const meta = await dataset.meta()

        return meta.capabilities.cellBoundaries
      },
      loadBoundaryElements: async (url, bbox, options) => {
        const dataset = await getSpatialDataset(
          url,
          options?.signal === undefined ? {} : { signal: options.signal },
        )
        const meta = await dataset.meta()

        return loadPlatformBoundaryElements(
          platformAdapterForPlatform(meta.platform),
          { getSpatialDataset, loadBoundaryElements },
          url,
          bbox,
          options,
        )
      },
      retainDataset,
      hasNucleusBoundaries: async (url, signal) => {
        const dataset = await getSpatialDataset(url, { signal })
        const meta = await dataset.meta()

        return (
          platformAdapterForPlatform(meta.platform).capabilities.nucleusBoundaries &&
          (meta.segmentations?.some((segmentation) => segmentation.kind === 'nucleus') ??
            false)
        )
      },
      loadNucleusBoundaryElements: async (url, bbox, options) => {
        const dataset = await getSpatialDataset(
          url,
          options?.signal === undefined ? {} : { signal: options.signal },
        )
        const meta = await dataset.meta()

        return loadPlatformNucleusBoundaryElements(
          platformAdapterForPlatform(meta.platform),
          { getSpatialDataset },
          url,
          bbox,
          options,
        )
      },
    }),
    [getSpatialDataset, loadBoundaryElements, retainDataset],
  )
  // The stack and the panels read a section's transcripts as the main view
  // reads its own, for the datasets that have them: Xenium, Atera, a MERSCOPE
  // run with detected_transcripts.csv and a SpatialData store with a points
  // element. The last two hold theirs whole, read with the first points
  // asked for, so they are not read to tell and their tiles' counts are not
  // known.
  const stackTranscriptLoaders = useMemo(
    (): StackTranscriptLoaders => ({
      transcriptSupport: async (url, signal) => {
        const dataset = await getSpatialDataset(url, { signal })
        const meta = await dataset.meta()
        const adapter = await loadDatasetPlatformAdapter(dataset, meta.platform, {
          signal,
        })

        if (!adapter.capabilities.transcripts) {
          return { available: false, reason: transcriptsUnavailableReason(adapter) }
        }
        if (adapter.kind === 'spatialdata' || adapter.kind === 'merscope') {
          return { available: true }
        }

        const capabilities = await loadPlatformTranscriptCapabilities(
          adapter,
          { getSpatialDataset, loadTranscriptCapabilities },
          url,
          { signal },
        )

        return capabilities.nativeZarr || capabilities.rawParquet
          ? {
              available: true,
              ...(capabilities.nativeZarrGridCounts === undefined
                ? {}
                : { gridCounts: capabilities.nativeZarrGridCounts }),
            }
          : { available: false, reason: 'its transcript files cannot be read' }
      },
      loadTranscripts: async (url, bbox, options) => {
        const dataset = await getSpatialDataset(url, { signal: options.signal })
        const meta = await dataset.meta()

        return loadPlatformTranscriptViewport(
          await loadDatasetPlatformAdapter(dataset, meta.platform, {
            signal: options.signal,
          }),
          { getSpatialDataset, loadTranscriptViewport },
          url,
          bbox,
          options,
        )
      },
      retainDataset,
    }),
    [
      getSpatialDataset,
      loadTranscriptCapabilities,
      loadTranscriptViewport,
      retainDataset,
    ],
  )
  const mainImageChannels = useMemo(
    (): MainImageChannels | null =>
      morphologyImage === null
        ? null
        : {
            channels: morphologyImage.channelLoaders,
            settings: morphologyChannelSettings,
          },
    [morphologyChannelSettings, morphologyImage],
  )
  // The panels as they are now: an unlinked one at the view it has moved to.
  const currentPanels = linkedSections.map((shown) => {
    const { panel } = shown

    return panel.link.linked || !panelViewReports.has(panel.link)
      ? shown
      : {
          ...shown,
          panel: {
            ...panel,
            link: {
              linked: false as const,
              view: panelViewReports.get(panel.link) ?? null,
            },
          },
        }
  })
  const stackedSections = useMemo(
    () => stackSections(readyCollection, loadedDatasetUrl),
    [loadedDatasetUrl, readyCollection],
  )
  const openCollectionUrl =
    datasetCollection.state.status === 'idle' ? null : datasetCollection.state.url
  const sectionStackOpen =
    sectionStackCollectionUrl !== null && sectionStackCollectionUrl === openCollectionUrl
  const sectionStackShown = sectionStackOpen && stackedSections.length > 0
  const stackKey = stackedSections[0]?.entry.coordinateSystem ?? null
  const stackView =
    stackKey !== null &&
    (sectionStackView.stack ??
      (readyCollection === null
        ? undefined
        : collectionEntryFor(readyCollection, sectionStackView.linkDatasetUrl)
            ?.coordinateSystem)) === stackKey
      ? sectionStackView.view
      : OPENING_STACK_VIEW
  const handleStackViewChange = useCallback(
    (view: StackView) => {
      setSectionStackView((current) => ({ ...current, stack: stackKey, view }))
    },
    [stackKey],
  )
  // Until the collection is read and its dataset open, the link's
  // sectionView= stays as it was, like compare=.
  const linkSectionView =
    sectionStackOpen &&
    (readyCollection === null || loadedDatasetUrl === null || stackedSections.length > 0)
      ? '3d'
      : undefined
  // Until its dataset is open, and the collection read if there is one, the
  // link's compare= stays as it was.
  const panelsSettled =
    loadedDatasetUrl !== null && datasetCollection.state.status !== 'loading'
  const linkPanels = currentPanels.map(({ panel }) => panel)
  const linkCompareUrls = panelsSettled
    ? linkPanels.map((panel) => panel.url)
    : comparePanels.map((panel) => panel.url)
  const linkCompareLinks = panelsSettled
    ? compareLinksForLink(readyCollection, loadedDatasetUrl, linkPanels)
    : initialShareableState.compareLinks
  const linkCompareImages = panelsSettled
    ? compareImagesForLink(linkPanels)
    : initialShareableState.compareImages
  const linkCompareChannels = panelsSettled
    ? compareChannelsForLink(linkPanels)
    : initialShareableState.compareChannels
  const linkCompareBoundaries = panelsSettled
    ? compareBoundariesForLink(linkPanels)
    : initialShareableState.compareBoundaries
  const linkCompareNuclei = panelsSettled
    ? compareNucleiForLink(linkPanels)
    : initialShareableState.compareNuclei
  const linkCompareTranscripts = panelsSettled
    ? compareTranscriptsForLink(linkPanels)
    : initialShareableState.compareTranscripts
  const linkComparePlanes = panelsSettled
    ? comparePlanesForLink(linkPanels)
    : initialShareableState.comparePlanes
  const linkCompareAnnotationSets = panelsSettled
    ? compareAnnotationSetsForLink(linkPanels)
    : initialShareableState.compareAnnotationSets
  const linkCompareTools = panelsSettled
    ? compareToolsForLink(linkPanels)
    : initialShareableState.compareTools
  const linkCompareRois = panelsSettled
    ? compareRoisForLink(linkPanels)
    : initialShareableState.compareRois
  // A link's view is for the dataset it names. Once another dataset loads,
  // datasets open fitted to their extent again.
  const [linkViewApplies, setLinkViewApplies] = useState(
    initialShareableState.viewState !== undefined,
  )
  if (
    linkViewApplies &&
    loadedDatasetUrl !== null &&
    loadedDatasetUrl !== initialShareableState.datasetUrl?.trim()
  ) {
    setLinkViewApplies(false)
  }
  // It opens that dataset once: a later load of it (a view change, or Load
  // Dataset again) opens as any load does.
  const [linkViewOpened, setLinkViewOpened] = useState(false)
  if (linkViewApplies && !linkViewOpened && loadState.status === 'ready') {
    setLinkViewOpened(true)
  }
  useEffect(() => {
    document.title = documentTitle(loadedDatasetName)
  }, [loadedDatasetName])
  const platformAdapter = appPlatformAdapterFor(
    loadState,
    datasetPlatform,
    datasetPlatform === 'merscope'
      ? (merscopeTranscripts ?? undefined)
      : spatialDataControlState.status === 'idle'
        ? undefined
        : spatialDataControlState.points,
  )
  // Points without a quality score (SpatialData) are coloured by feature
  // while Point color is on QV.
  const effectiveTranscriptPointColorMode =
    platformAdapter.capabilities.transcriptQualityScores ||
    transcriptPointColorMode !== 'quality'
      ? transcriptPointColorMode
      : 'feature'
  const nucleusSegmentation = useNucleusSegmentation(
    loadState.status === 'ready' ? loadState.url : null,
    platformAdapter.kind,
    getSpatialDataset,
  )
  // A UMAP, t-SNE or PCA drawn as the main view has no length unit: lengths
  // are in "units" and the Magic Lens is sized by the embedding.
  const coordinateEmbedding = useCoordinateEmbedding(
    loadState.status === 'ready' ? loadState.url : null,
    platformAdapter.kind,
    getSpatialDataset,
  )
  // The data's length unit: "units" for a SpatialData dataset whose units
  // are unknown (EXP-052) or not yet estimated (its image shown at one
  // micrometre per unit meanwhile, plan 10) and for a UMAP, t-SNE or PCA
  // drawn as the main view, else µm.
  const dataUnitLabel =
    coordinateEmbedding !== null ||
    morphologyImage?.unitsPending === true ||
    (spatialDataControlState.status !== 'idle' &&
      spatialDataControlState.units.source === 'unknown')
      ? 'units'
      : MICROMETERS
  const lensRadiusScale = magicLensRadiusScale(coordinateEmbedding?.extent ?? null)
  // SpatialData cells outlined from a labels element can be drawn as a raster
  // too. The choice is kept for the dataset it was made on, and is not in the
  // link.
  const labelRasterSource = useLabelRaster(
    loadedDatasetUrl,
    loadState,
    platformAdapter.kind,
    getSpatialDataset,
  )
  const [cellBoundaryDrawChoice, setCellBoundaryDrawChoice] = useState<{
    readonly url: string | null
    readonly draw: CellBoundaryDraw
  }>({ url: null, draw: 'outlines' })
  const [labelRasterStatus, setLabelRasterStatus] = useState<LabelRasterStatus | null>(
    null,
  )
  const cellBoundaryDraw: CellBoundaryDraw =
    labelRasterSource !== null && cellBoundaryDrawChoice.url === loadedDatasetUrl
      ? cellBoundaryDrawChoice.draw
      : 'outlines'
  // An image's imported segmentation draws in its own colour (plan 25).
  const [segmentationOutlineColor, setSegmentationOutlineColor] = useState(
    DEFAULT_SEGMENTATION_OUTLINE_COLOR,
  )
  // Its own opacity: the outlines are all there is to see of it.
  const [segmentationOutlineOpacity, setSegmentationOutlineOpacity] = useState(1)
  const segmentationLineColor = useMemo(
    () =>
      platformAdapter.kind === 'image'
        ? hexOutlineColor(segmentationOutlineColor)
        : undefined,
    [platformAdapter.kind, segmentationOutlineColor],
  )
  // The sections open until someone opens or closes one.
  const defaultPanelIds = useMemo(
    () => defaultExpandedSections(platformAdapter.capabilities.cells),
    [platformAdapter.capabilities.cells],
  )
  // The sections and windows the open dataset has. The Plots window (plan
  // 22) reads each gene across every cell, and Cell Query (plan 23) lists
  // overview cells; Visium HD has no matrix it reads by gene across every
  // bin, and its bins are not overview cells, so it has neither.
  const shellPanelAvailability = useMemo<ShellPanelAvailability>(
    () => ({
      sections: availableLayerSections(platformAdapter.capabilities),
      embedding: platformAdapter.capabilities.cells,
      plots:
        platformAdapter.capabilities.cells &&
        platformAdapter.capabilities.annotations &&
        platformAdapter.kind !== 'visium-hd',
      query: platformAdapter.capabilities.cells && platformAdapter.kind !== 'visium-hd',
      // The Python console (plan 29) reads the cells Cell Query does.
      python: platformAdapter.capabilities.cells && platformAdapter.kind !== 'visium-hd',
    }),
    [platformAdapter.capabilities, platformAdapter.kind],
  )
  // A window the open dataset lacks closes, so a dataset opened later does
  // not open it (EXP-277).
  if (loadState.status === 'ready') {
    const withAvailableWindows = closeUnavailableWindows(
      shellPanels,
      shellPanelAvailability,
    )
    if (withAvailableWindows !== shellPanels) setShellPanels(withAvailableWindows)
  }
  const openPanelIds = useMemo(
    () =>
      panelsForLink(shellPanels, defaultPanelIds, shellPanelAvailability) ??
      defaultPanelIds,
    [defaultPanelIds, shellPanelAvailability, shellPanels],
  )
  // The start screen (plan 15.3-A) shows until a load starts,
  // unless the link names a dataset or a collection that opens one, and again
  // when a load fails with nothing else open.
  const [datasetLoadStarted, setDatasetLoadStarted] = useState(false)
  if (!datasetLoadStarted && loadState.status !== 'idle') setDatasetLoadStarted(true)
  const linkOpensDataset =
    linkNamesDataset ||
    datasetCollection.state.status === 'loading' ||
    datasetCollection.state.status === 'ready'
  const showStartScreen =
    loadState.status === 'error' ||
    (loadState.status === 'idle' && !(linkOpensDataset && !datasetLoadStarted))
  const examplesIndex = useExamplesIndex({ loadIndex: loadExamplesIndex })
  const narrowScreen = useNarrowScreen()
  // Browse Store's drawer, opened from the dataset field (any of its forms).
  const storeStructure = useStoreStructure({
    read: readStoreStructure,
    readParquet: readParquetStructure,
    readParquetRows,
  })
  // Undo after a removal (15.3-C); another dataset ends the offer.
  const undoToast = useUndoToast()
  const { dismiss: dismissUndo, offerUndo } = undoToast
  useEffect(() => {
    dismissUndo()
  }, [dismissUndo, loadedDatasetUrl])
  const recentDatasets = useRecentDatasets()
  const { add: addRecentDataset } = recentDatasets
  const isVisiumHdDataset = isVisiumHdPlatform(platformAdapter)
  const platformFeatureLoadEnabled = platformAdapter.featureLoadEnabled(loadState)
  // The matrix the gene numbers are read from, and its path to name them by
  // where the table offers a choice.
  const expressionMatrix = expressionMatrixOf(genePanelState)
  const expressionMatrixPath = expressionMatrixLabel(genePanelState)
  // The selected genes the matrix has, which are the ones read and coloured.
  const readGenes = useMemo(() => {
    const missing = genePanelMissingGenes(genePanelState, selectedGenes)
    return missing.length === 0
      ? selectedGenes
      : selectedGenes.filter((gene) => !missing.includes(gene))
  }, [genePanelState, selectedGenes])
  // What the gene scale has seen belongs to the matrix it was read from.
  const geneExpressionScaleDatasetUrl = geneExpressionScaleSource(
    loadState.status === 'ready' ? loadState.url : datasetUrl,
    expressionMatrix,
  )
  const selectedCellMetadataTrack = useMemo(
    () =>
      cellMetadataTracks.find((track) => track.id === selectedCellMetadataTrackId) ??
      cellMetadataTracks[0] ??
      null,
    [cellMetadataTracks, selectedCellMetadataTrackId],
  )
  const selectedCellMetadataColorStyle = useMemo((): CellMetadataColorStyle | null => {
    const track = selectedCellMetadataTrack
    if (track === null) return null
    // A track held by row (plan 33-D4) is coloured by row; its list is made
    // only if something reads it.
    const { rows } = track
    if (rows !== undefined) {
      return {
        id: track.id,
        min: track.min,
        max: track.max,
        rows,
        get values() {
          return track.values ?? []
        },
      }
    }
    const values = track.values

    return values === null ? null : { ...track, values }
  }, [selectedCellMetadataTrack])
  const diagnosticsVisiumHdBinSize =
    visiumHdControlState.status === 'idle'
      ? undefined
      : visiumHdControlState.selectedBinSize
  const activeVisiumHdBinSize = visiumHdActiveBinSize(visiumHdControlState)
  const visiumHdBarcodeMappingRowBudget: number | undefined = undefined
  const activeVisiumHdRoiState = activeVisiumHdRoiStateForPlatform({
    activeBinSize: activeVisiumHdBinSize,
    adapter: platformAdapter,
    drawnBinSize: gridCellLayerBinSize(spatialGridCells) ?? undefined,
    loadState,
    state: visiumHdRoiState,
  })
  const hiddenAnnotationSetIdSet = useMemo(
    () => new Set(hiddenAnnotationSetIds),
    [hiddenAnnotationSetIds],
  )
  const hiddenAnnotationIdSet = useMemo(
    () => new Set(hiddenAnnotationIds),
    [hiddenAnnotationIds],
  )
  // A set's eye is open. Its classes may all be unchecked.
  const annotationSetShown = useMemo(
    () =>
      annotationState.status === 'ready' &&
      filterAnnotationsByVisibleSets(
        annotationState.annotations,
        hiddenAnnotationSetIdSet,
      ).length > 0,
    [annotationState, hiddenAnnotationSetIdSet],
  )
  // Every loaded class, for the exports that list each cell's classes.
  const readyAnnotations = useMemo(
    () => (annotationState.status === 'ready' ? annotationState.annotations : []),
    [annotationState],
  )
  const visibleAnnotationState = useMemo<AnnotationState<StructuredLoadError>>(
    () =>
      annotationState.status === 'ready'
        ? {
            ...annotationState,
            annotations: filterAnnotationsByVisibleClasses(
              filterAnnotationsByVisibleSets(
                annotationState.annotations,
                hiddenAnnotationSetIdSet,
              ),
              hiddenAnnotationIdSet,
            ),
          }
        : annotationState,
    [annotationState, hiddenAnnotationIdSet, hiddenAnnotationSetIdSet],
  )
  const appendDebugEvent = useCallback(
    (message: string, options: DebugLogAppendOptions = {}) => {
      debugLogIdRef.current += 1
      const entry = createDebugLogEntry(debugLogIdRef.current, message, options)

      setDebugLog((current) => appendDebugLogEntry(current, entry))
    },
    [setDebugLog],
  )
  // Reads tried again after a timeout or a failed request (O7). Reads in
  // workers are tried again there, out of this log.
  useEffect(
    () =>
      addFetchRetryListener((retry) => {
        appendDebugEvent(describeFetchRetry(retry), {
          coalesceKey: `fetch-retry:${retry.url}`,
        })
      }),
    [appendDebugEvent],
  )
  // Named groups of image channels, for the Image section and the panels
  // (plan 44).
  const channelSets = useChannelSets({
    sets: savedChannelSets,
    setSets: setSavedChannelSets,
    log: appendDebugEvent,
    offerUndo,
  })
  const morphologyChannels = useMemo(
    () => [
      ...(morphologyImage?.channelLoaders ?? []),
      ...customMorphologyLayerChannels(customMorphologyLayers),
    ],
    [customMorphologyLayers, morphologyImage],
  )
  // The Image section's checkbox hides the dataset image and custom layers.
  const renderedImageOpacity = layerVisibility.image ? imageLayerOpacity : 0
  const morphologyChannelOpacities = useMemo(() => {
    const opacities = new Map<string, number>()

    for (const channel of morphologyImage?.channelLoaders ?? []) {
      opacities.set(channel.info.id, renderedImageOpacity)
    }

    for (const layer of customMorphologyLayers) {
      const opacity = layerVisibility.image
        ? normalizeLayerOpacity(customImageLayerOpacities[layer.image.url] ?? 1)
        : 0

      for (const channel of layer.channels) {
        opacities.set(channel.info.id, opacity)
      }
    }

    return opacities
  }, [
    customImageLayerOpacities,
    customMorphologyLayers,
    layerVisibility.image,
    morphologyImage,
    renderedImageOpacity,
  ])
  const baseMorphologyChannelIds = useMemo(
    () =>
      new Set((morphologyImage?.channelLoaders ?? []).map((channel) => channel.info.id)),
    [morphologyImage],
  )
  const visibleCellBoundaryElements = showCellBoundaries
    ? boundaryElements
    : EMPTY_SPATIAL_ELEMENTS
  const visiumHdExpressionProjectionState = useVisiumHdExpressionProjectionWorkflow({
    callbacks: { appendDebugEvent },
    controls: {
      isVisiumHdDataset,
      rowBudget: visiumHdBarcodeMappingRowBudget,
      selectedBinSize: activeVisiumHdBinSize,
    },
    data: {
      boundaryElements: visibleCellBoundaryElements,
      geneExpressionBatch,
      loadState,
    },
    loaders: { getSpatialDataset },
  })
  // The transcript gene legend (15.4-C): each gene's colour and eye, or each
  // saved gene set's with Point color on Gene set.
  const transcriptGenes = useTranscriptGeneLegend({
    appendDebugEvent,
    colorMode: effectiveTranscriptPointColorMode,
    colors: transcriptGeneColors,
    densityColorScale: transcriptDensityColorScale,
    filterMode: effectiveTranscriptFeatureFilterMode,
    geneSets: savedGeneSets,
    geneSetColors: transcriptGeneSetColors,
    hiddenGenes: hiddenTranscriptGenes,
    hiddenGeneSets: hiddenTranscriptGeneSets,
    layerState: transcriptLayerState,
    overlayShown: platformAdapter.effectiveTranscriptOverlay(showTranscriptOverlay),
    selectedGenes,
    setColors: setTranscriptGeneColors,
    setGeneSetColors: setTranscriptGeneSetColors,
    setHiddenGenes: setHiddenTranscriptGenes,
    setHiddenGeneSets: setHiddenTranscriptGeneSets,
  })
  // Hidden genes and sets belong to the dataset. Gene colours are kept; set
  // colours go with the sets, which a load sets from the link or clears.
  useEffect(() => {
    setHiddenTranscriptGenes([])
    setHiddenTranscriptGeneSets([])
  }, [loadedDatasetUrl, setHiddenTranscriptGeneSets, setHiddenTranscriptGenes])
  // Cell color › Distinct (plan 43): the overview's cells coloured apart.
  const distinctColors = useDistinctCellColors({
    enabled: observationColorMode === 'distinct',
    cells: overviewCells,
    unitLabel: dataUnitLabel,
    appendDebugEvent,
  })
  const {
    activeCellMetadataTrack,
    annotationStyleColors,
    boundaryLayerData,
    geneExpressionLayerDataDurationMs,
    geneExpressionRestyleDurationMs,
    geneExpressionAutoScaleMax,
    geneExpressionHighestScore,
    geneExpressionScaleKey,
    geneExpressionScaleMax,
    geneExpressionScaleMin,
    morphologyCanvasChannels,
    morphologyMicrometersPerPixel,
    nucleusBoundaryLayerData,
    overviewExtent,
    styledGeneExpressionElements,
    styledOverviewCells,
    transcriptDensityScaleLabels,
    transcriptDensityScaleMax,
    transcriptLayerAggregateBins,
    transcriptLayerPoints,
    viewerObservationColorMode,
    visibleTranscriptEstimate,
  } = useViewerLayerData({
    annotations: {
      annotationColors,
      annotationState: visibleAnnotationState,
      annotationSetShown,
    },
    boundaries: {
      boundaryElements,
      boundaryLineColor: segmentationLineColor,
      nucleusBoundaryElements,
    },
    cells: {
      cellMetadataTrack: selectedCellMetadataColorStyle,
      currentViewportBbox: currentViewportDetail?.bbox ?? null,
      distinctColorIndices:
        distinctColors.status === 'ready' ? distinctColors.coloring.indices : null,
      gridCells: spatialGridCells,
      observationColorMode,
      overviewCells,
    },
    geneExpression: {
      geneExpressionBatch,
      geneExpressionColorScale,
      geneExpressionScaleDatasetUrl,
      geneExpressionScaleDomain,
      geneExpressionScaleRange,
      geneExpressionScoreMode,
      selectedGenes,
    },
    morphology: {
      autoContrastChannelIds,
      morphologyChannelSettings,
      morphologyChannelOpacities,
      morphologyChannels,
      morphologyImage,
      provisionalContrast,
    },
    transcripts: {
      hiddenTranscriptGenes: transcriptGenes.hiddenGenes,
      transcriptCapabilityState,
      transcriptDensityColorScale,
      transcriptGeneColor: transcriptGenes.featureColor,
      transcriptGeneGroup: transcriptGenes.featureGroup,
      transcriptGeneOnly,
      transcriptLayerState,
      transcriptMinQv,
      transcriptPointColorMode: effectiveTranscriptPointColorMode,
    },
  })
  // Gene expression colours cells only when it is the colour mode (D2), so
  // loading clusters with genes selected shows the clusters.
  const isGeneExpressionColorMode = observationColorMode === 'gene-expression'
  const viewerGeneExpressionElements = isGeneExpressionColorMode
    ? styledGeneExpressionElements
    : EMPTY_GENE_EXPRESSION_ELEMENTS
  const geneExpressionColorsReady =
    isGeneExpressionColorMode && geneExpressionState.status === 'ready'
  // The outlines as read: the viewer colours them itself, so an expression
  // batch copies none of them (O4).
  const visibleBoundaryLayerData = showCellBoundaries
    ? boundaryLayerData
    : EMPTY_CELL_BOUNDARY_DATA
  const viewerBoundaryState = viewerBoundaryLoadState(boundaryState, nucleusBoundaryState)
  const visibleNucleusBoundaryLayerData = showNucleusBoundaries
    ? nucleusBoundaryLayerData
    : EMPTY_CELL_BOUNDARY_DATA
  const isVisiumHdBoundarySurfaceReserved = platformBoundarySurfaceReserved(
    platformAdapter,
    {
      boundaryState,
      expressionBoundaryCount: visibleBoundaryLayerData.length,
      showCellBoundaries,
    },
  )
  // Bins are styled where they are used: the viewer the ones it draws, and the
  // Bin card and an ROI their own. Restyling every bin for each expression
  // batch copied 3.4 million objects at 2 µm and ran the tab out of memory.
  const gridCellExpressionStyleIndex = useMemo(
    () => createGeneExpressionElementStyleIndex(viewerGeneExpressionElements),
    [viewerGeneExpressionElements],
  )
  const styleGridCell = useCallback(
    (cell: GridCellDatum) =>
      styleGridCellByGeneExpression(
        cell,
        gridCellExpressionStyleIndex,
        geneExpressionColorsReady,
      ),
    [geneExpressionColorsReady, gridCellExpressionStyleIndex],
  )
  const viewerGridCells = isVisiumHdBoundarySurfaceReserved
    ? EMPTY_GRID_CELL_COLUMNS
    : spatialGridCells
  const geneExpressionOverlayEnabled = platformAdapter.geneExpressionOverlayEnabled(
    spatialGridCells.length,
  )
  const activeSelectedBoundaryCell = useMemo(() => {
    const drawnCell = platformActiveBoundaryCell(
      platformAdapter,
      selectedBoundaryCell,
      visibleBoundaryLayerData,
    )
    const cell =
      drawnCell === null
        ? null
        : styleCellBoundaryByGeneExpression(
            drawnCell,
            gridCellExpressionStyleIndex.expressionByElementId,
          )

    // Expression is read by bins, which no segmented cell's ID matches, so a
    // cell's selected-gene score is its share of its bins' counts (EXP-254).
    if (
      cell === null ||
      cell.expressionCount !== undefined ||
      visiumHdExpressionProjectionState.status !== 'ready'
    ) {
      return cell
    }

    const expressionCount = projectedBoundaryCellCount(
      visiumHdExpressionProjectionState.batch,
      cell.id,
    )
    return expressionCount === undefined ? cell : { ...cell, expressionCount }
  }, [
    gridCellExpressionStyleIndex,
    platformAdapter,
    selectedBoundaryCell,
    visibleBoundaryLayerData,
    visiumHdExpressionProjectionState,
  ])
  const viewerMicrometersPerPixel =
    morphologyMicrometersPerPixel ?? flatMorphologyImage?.micrometersPerPixel
  // GeoJSON pixel coordinates are the image's full-resolution pixels, as
  // QuPath writes them.
  const geometricAnnotationPixelFrame = useCallback(
    () =>
      morphologyImage === null
        ? scaledImagePixelFrame(viewerMicrometersPerPixel ?? 1)
        : imagePixelFrame(morphologyImage.loader),
    [morphologyImage, viewerMicrometersPerPixel],
  )
  const geometricAnnotationLayerData = useMemo(
    () => geometricAnnotationsToLayerData(geometricAnnotations),
    [geometricAnnotations],
  )
  // The shapes by name and colour, for the legend (a11y-ui review ISS-112).
  const geometricShapeClasses = useMemo(
    () => geometricAnnotationClasses(geometricAnnotations),
    [geometricAnnotations],
  )
  // An image shown before a load's cells (a SpatialData image opens
  // alongside the table) is fitted until the cells arrive and are fitted.
  const fitsLoadingImage =
    loadState.status === 'loading' &&
    overviewCells.length === 0 &&
    spatialGridCells.length === 0 &&
    morphologyImage !== null
  const imageFitExtent = useMemo(
    () =>
      platformAdapter.kind === 'image' || platformAdapter.kind === 'image-cells'
        ? imageFitExtentFromMorphologyImage(morphologyImage)
        : fitsLoadingImage && morphologyImage !== null
          ? placedImageExtent(morphologyImage.loader)
          : null,
    [fitsLoadingImage, morphologyImage, platformAdapter.kind],
  )
  const viewerImageStatus =
    customMorphologyLayerState.status === 'error' ||
    (customMorphologyLayerState.status === 'loading' &&
      morphologyState.status !== 'loading')
      ? customMorphologyLayerState.status
      : morphologyState.status
  const viewerImageError =
    customMorphologyLayerState.status === 'error'
      ? customMorphologyLayerState.error
      : morphologyState.status === 'error'
        ? morphologyState.error
        : null
  const viewerViewResetKey =
    loadState.status === 'idle'
      ? 'idle'
      : `${loadState.status}:${loadState.url}${fitsLoadingImage ? ':image' : ''}`
  const viewerOverviewRenderCellLimit = isAnnDataPlatform(platformAdapter)
    ? null
    : performanceBudget.overviewRenderCellLimit
  const geneOptions = useMemo(
    () => (genePanelState.status === 'ready' ? genePanelState.genes : []),
    [genePanelState],
  )
  const genePanelCopy = genePanelStatusCopy(genePanelState)
  const annotationCopy = annotationStatusCopy(annotationState)
  const annotationGroupOptions =
    annotationGroupState.status === 'ready' ? annotationGroupState.groups : []
  // Built on first use: the load reads none of it (optimization pass, O5).
  const overviewCellById = useMemo(
    () =>
      lazyIdLookup(
        overviewCells,
        (cell) => cell.id,
        (cell) => cell,
      ),
    [overviewCells],
  )
  // Visium spots off the tissue are not placed while hidden, so annotation
  // counts, in the panel and the legend, leave them out (15.1-I, 15.5-E).
  const annotationPlacedCellIds =
    visiumControlState.status !== 'idle' &&
    visiumControlState.summary.offTissueSpotCount > 0 &&
    !visiumControlState.summary.showOffTissue
      ? overviewCellById
      : null
  const legendAnnotations = useMemo(() => {
    if (annotationState.status !== 'ready') return null

    const annotations = filterAnnotationsByVisibleSets(
      annotationState.annotations,
      hiddenAnnotationSetIdSet,
    )
    const groupLabel =
      annotationGroupState.status === 'ready'
        ? annotationGroupState.groups.find(
            (group) => group.id === selectedAnnotationGroupId,
          )?.label
        : undefined
    const setLabel =
      groupLabel !== undefined &&
      annotations.every((annotation) => annotation.label.startsWith(`${groupLabel}: `))
        ? groupLabel
        : null

    return {
      setLabel,
      items: largestFirst(
        annotations.map((annotation, index) => ({
          id: annotation.id,
          label: annotation.label,
          color: annotationColors[annotation.id] ?? annotationPaletteColor(index),
          count: placedAnnotationCellCount(annotation, annotationPlacedCellIds),
        })),
      ),
      hiddenIds: hiddenAnnotationIdSet,
    }
  }, [
    annotationColors,
    annotationGroupState,
    annotationPlacedCellIds,
    annotationState,
    hiddenAnnotationIdSet,
    hiddenAnnotationSetIdSet,
    selectedAnnotationGroupId,
  ])
  const legendCellAreaMax = useMemo(() => {
    if (observationColorMode !== 'cell-area') return null

    let max: number | null = null
    for (const cell of overviewCells) {
      if (cell.cellArea !== undefined && Number.isFinite(cell.cellArea)) {
        max = Math.max(max ?? 0, cell.cellArea)
      }
    }
    return max
  }, [observationColorMode, overviewCells])
  // No cell with a transcript count above 0, as in an AnnData table, whose
  // cells hold 0 in its place: the legend says what to choose instead
  // (a11y-ui review ISS-147).
  const legendHasTranscriptCounts = useMemo(
    () =>
      observationColorMode !== 'transcript-count' ||
      overviewCells.length === 0 ||
      overviewCells.some((cell) => (cell.transcriptCount ?? 0) > 0),
    [observationColorMode, overviewCells],
  )
  const scoredSelectedGridCell = useMemo(() => {
    if (selectedGridCell === null) {
      return null
    }

    // Scored by the latest batch, not the one the bin was clicked in.
    const cell = styleGridCell(unscoredGridCell(selectedGridCell))

    if (
      isVisiumHdDataset &&
      selectedGenes.length > 0 &&
      geneExpressionState.status === 'ready' &&
      cell.expressionCount === undefined
    ) {
      // Bins carry their scores only while they are coloured by gene
      // expression, so in another colour mode the card finds the bin in the
      // batch. The batch lists only bins expressing a selected gene, so a bin
      // missing from it scores 0, as the map colours it.
      const expression = styledGeneExpressionElements.find(
        (element) => element.id === cell.id,
      )

      return {
        ...cell,
        expressionCount: expression?.expressionCount ?? 0,
        expressionGenes: expression?.expressionGenes ?? selectedGenes,
      }
    }

    return cell
  }, [
    geneExpressionState.status,
    isVisiumHdDataset,
    selectedGenes,
    selectedGridCell,
    styleGridCell,
    styledGeneExpressionElements,
  ])
  const { cell: activeSelectedGridCell, outsideRead: selectedGridCellOutsideRead } =
    useSelectedGridCellScore({
      selected: selectedGridCell,
      scored: scoredSelectedGridCell,
      readBox: isVisiumHdDataset ? geneExpressionBatch?.bbox : undefined,
      selectedGenes,
    })
  const activeVisiumHdExpressionProfileSelection = useMemo(
    () =>
      platformExpressionProfileSelection(
        platformAdapter,
        activeSelectedBoundaryCell,
        activeSelectedGridCell,
      ),
    [activeSelectedBoundaryCell, activeSelectedGridCell, platformAdapter],
  )
  const activeVisiumHdExpressionProfileState = cellExpressionProfileMatchesSelection(
    visiumHdExpressionProfileState,
    activeVisiumHdExpressionProfileSelection,
  )
    ? visiumHdExpressionProfileState
    : IDLE_CELL_EXPRESSION_PROFILE_STATE
  const activeEmbedding = useMemo(
    () =>
      analysisEmbeddingState.status === 'ready'
        ? (analysisEmbeddingState.embeddings.find(
            (embedding) => embedding.kind === selectedEmbeddingKind,
          ) ??
          analysisEmbeddingState.embeddings[0] ??
          null)
        : null,
    [analysisEmbeddingState, selectedEmbeddingKind],
  )
  const roiCellIds = useMemo(
    () => platformRoiElementIds(platformAdapter, roiState, activeVisiumHdRoiState),
    [activeVisiumHdRoiState, platformAdapter, roiState],
  )
  const selectedEmbeddingElementId = platformSelectedEmbeddingElementId(
    platformAdapter,
    selectedCell,
    activeSelectedGridCell,
  )
  const embeddingElementLabel = platformAdapter.labels.embeddingElementPlural
  const embeddingCopy = useMemo(
    () =>
      analysisEmbeddingStatusCopy(
        analysisEmbeddingState,
        activeEmbedding,
        roiCellIds,
        selectedEmbeddingElementId,
        embeddingElementLabel,
      ),
    [
      activeEmbedding,
      analysisEmbeddingState,
      embeddingElementLabel,
      roiCellIds,
      selectedEmbeddingElementId,
    ],
  )
  const cellDetailCopy = cellDetailStatusCopy(cellDetailState, selectedCell)
  const selectedCellAnnotationLabels = useMemo(
    () =>
      selectedCell === null
        ? []
        : annotationLabelsForCell(visibleAnnotationState, selectedCell.id),
    [selectedCell, visibleAnnotationState],
  )
  const selectedGeneExpressionStatus = useMemo(
    () => selectionGeneExpressionStatus(selectedGenes, geneExpressionState),
    [geneExpressionState, selectedGenes],
  )
  const selectedGridCellExpressionStatus =
    activeSelectedGridCell !== null &&
    activeSelectedGridCell.expressionCount === undefined
      ? selectedGridCellOutsideRead && geneExpressionState.status === 'ready'
        ? {
            status: 'unavailable' as const,
            message:
              'This bin is outside the area read for the view. Pan back to it to score it.',
          }
        : selectedGeneExpressionStatus
      : undefined
  const selectedBoundaryCellExpressionStatus = useMemo(
    () =>
      activeSelectedBoundaryCell === null ||
      activeSelectedBoundaryCell.expressionCount !== undefined
        ? undefined
        : boundarySelectionGeneExpressionStatus(
            selectedGeneExpressionStatus,
            geneExpressionState,
            visiumHdExpressionProjectionState,
          ),
    [
      activeSelectedBoundaryCell,
      geneExpressionState,
      selectedGeneExpressionStatus,
      visiumHdExpressionProjectionState,
    ],
  )
  const { clearVisiumHdExpressionProfileState, handleLoadVisiumHdExpressionProfile } =
    useVisiumHdExpressionProfileWorkflow({
      callbacks: { appendDebugEvent },
      controls: {
        activeBinSize: activeVisiumHdBinSize,
        isVisiumHdDataset,
      },
      data: {
        activeSelection: activeVisiumHdExpressionProfileSelection,
        loadState,
        selectedGridCell: activeSelectedGridCell,
      },
      loaders: { getSpatialDataset },
      refs: {
        abortRef: visiumHdExpressionProfileAbortRef,
        requestIdRef: visiumHdExpressionProfileRequestId,
      },
      setters: { setExpressionProfileState: setVisiumHdExpressionProfileState },
    })
  const handleAnnotationSetVisibilityChange = useCallback(
    (setId: string, visible: boolean) => {
      setHiddenAnnotationSetIds((current) => {
        if (visible) {
          return current.filter((hiddenSetId) => hiddenSetId !== setId)
        }

        return current.includes(setId) ? current : [...current, setId]
      })
    },
    [setHiddenAnnotationSetIds],
  )
  // A class's eye. With `only` (Alt- or Shift-click, or Enter), only that
  // class shows, or every class again when it is the only one shown.
  const handleAnnotationVisibilityChange = useCallback(
    (annotationId: string, visible: boolean, only = false) => {
      if (only) {
        if (annotationState.status !== 'ready') return

        const others = annotationState.annotations
          .map((annotation) => annotation.id)
          .filter((id) => id !== annotationId)
        setHiddenAnnotationIds((current) =>
          !current.includes(annotationId) && others.every((id) => current.includes(id))
            ? []
            : others,
        )
        return
      }

      setHiddenAnnotationIds((current) => {
        if (visible) {
          return current.filter(
            (hiddenAnnotationId) => hiddenAnnotationId !== annotationId,
          )
        }

        return current.includes(annotationId) ? current : [...current, annotationId]
      })
    },
    [annotationState, setHiddenAnnotationIds],
  )
  // A set's "all classes" checkbox: shows or hides every class at once.
  const handleAnnotationsVisibilityChange = useCallback(
    (annotationIds: readonly string[], visible: boolean) => {
      const ids = new Set(annotationIds)
      setHiddenAnnotationIds((current) => {
        const others = current.filter((id) => !ids.has(id))
        return visible ? others : [...others, ...annotationIds]
      })
    },
    [setHiddenAnnotationIds],
  )
  // The legend's eyes: transcript genes, or annotation classes.
  const { onVisibilityChange: setTranscriptGeneVisible } = transcriptGenes.model
  const handleLegendCategoryVisibilityChange =
    useCallback<LegendCategoryVisibilityChange>(
      (id, visible, sectionId, only) => {
        if (sectionId === TRANSCRIPT_GENE_LEGEND_ID) setTranscriptGeneVisible(id, visible)
        else if (sectionId === GEOJSON_SHAPES_LEGEND_ID) {
          const shapeClass = geometricShapeClasses.find((item) => item.id === id)
          if (shapeClass !== undefined) {
            setGeometricAnnotations((current) =>
              updateGeometricAnnotationsVisibility(
                current,
                shapeClass.featureIds,
                visible,
              ),
            )
          }
        } else handleAnnotationVisibilityChange(id, visible, only)
      },
      [
        geometricShapeClasses,
        handleAnnotationVisibilityChange,
        setGeometricAnnotations,
        setTranscriptGeneVisible,
      ],
    )
  // The legend's "+N more in …" opens that list in the layer panel.
  const [layerReveal, setLayerReveal] = useState<LayerReveal | null>(null)
  const handleLegendShowMore = useCallback((sectionId: string) => {
    setLayerReveal((current) => ({
      ...(sectionId === TRANSCRIPT_GENE_LEGEND_ID
        ? { section: 'transcripts' as const, anchor: null }
        : { section: 'cells' as const, anchor: 'clusters' as const }),
      key: (current?.key ?? 0) + 1,
    }))
  }, [])
  const focusSpatialViewOnCell = useCallback(
    (cell: OverviewCellDatum) => {
      spatialFocusRequestIdRef.current += 1
      setSpatialFocusRequest({
        key: spatialFocusRequestIdRef.current,
        target: [cell.position[0] ?? 0, cell.position[1] ?? 0, cell.position[2] ?? 0],
      })
    },
    [setSpatialFocusRequest],
  )
  // The cards' Go To buttons (plan 15.2-E).
  const zoomToBbox = useCallback(
    (bbox: BBox) => {
      spatialFocusRequestIdRef.current += 1
      setSpatialFocusRequest({ key: spatialFocusRequestIdRef.current, bbox })
    },
    [setSpatialFocusRequest],
  )
  const focusSpatialViewOnGridCell = useCallback(
    (cell: GridCellDatum) => {
      spatialFocusRequestIdRef.current += 1
      setSpatialFocusRequest({
        key: spatialFocusRequestIdRef.current,
        target: gridCellDatumDeckCenter(cell),
      })
    },
    [setSpatialFocusRequest],
  )
  const geneExpressionCopy = geneExpressionStatusCopy(
    geneExpressionState,
    embeddingElementLabel,
  )
  const roiCopy = roiStatusCopy(roiState, roiMode)
  const visiumHdRoiCopy = visiumHdRoiStatusCopy(activeVisiumHdRoiState, roiMode)
  const roiGeneStatsCopy = roiGeneStatsStatusCopy(roiGeneStatsState)
  const analysisHeaderCopy =
    geneExpressionState.status === 'loading'
      ? geneExpressionModeLabel(geneExpressionState.mode, embeddingElementLabel)
      : genePanelCopy
  const annotationHeaderCopy =
    annotationGroupState.status === 'loading' ? 'Loading sets' : annotationCopy
  const roiGeneViewportWarmupRequiredKey =
    loadState.status === 'ready' ? roiGeneDatasetWarmupKey(loadState.url) : null
  const isRoiGeneViewportWarmupLoading =
    roiGeneViewportWarmupRequiredKey !== null &&
    !isVisiumHdDataset &&
    roiGeneViewportWarmupState.status === 'loading' &&
    roiGeneViewportWarmupState.key === roiGeneViewportWarmupRequiredKey
  const isDatasetPreparationPending =
    loadState.status === 'ready' && datasetWarmupState.status === 'loading'
  const canDrawRoi = platformAdapter.canDrawRoi({
    isDatasetPreparationPending,
    loadState,
    spatialGridCellCount: spatialGridCells.length,
    visiumHdControlState,
  })
  const roiHeaderCopy = isDatasetPreparationPending
    ? 'Preparing'
    : roiGeneStatsState.status === 'loading'
      ? 'Querying genes'
      : roiTranscriptExportState.status === 'loading'
        ? 'Exporting'
        : isRoiGeneViewportWarmupLoading
          ? 'Preparing genes'
          : roiCopy
  const isRoiTabLoading =
    roiState.status === 'loading' ||
    roiGeneStatsState.status === 'loading' ||
    roiTranscriptExportState.status === 'loading' ||
    isRoiGeneViewportWarmupLoading
  const roiSummary = useMemo(
    () => (roiState.status === 'ready' ? summarizeRoiCells(roiState.cells) : null),
    [roiState],
  )
  const visiumHdRoiSummary = useMemo(
    () =>
      activeVisiumHdRoiState.status === 'ready'
        ? summarizeVisiumHdRoiBins(activeVisiumHdRoiState.bins)
        : null,
    [activeVisiumHdRoiState],
  )
  const activeRoiSelection = platformRoiSelection(
    platformAdapter,
    roiState,
    activeVisiumHdRoiState,
  )
  const effectiveShowTranscriptOverlay =
    platformAdapter.effectiveTranscriptOverlay(showTranscriptOverlay)
  const transcriptDensityContent = useMemo(
    () => transcriptDensityContentForRendering(transcriptLayerState),
    [transcriptLayerState],
  )
  const geneExpressionZScoreCellsShown =
    geneExpressionState.status === 'ready'
      ? geneExpressionZScoreCells(geneExpressionState.mode)
      : undefined
  const geneExpressionNonFiniteCount = useMemo(
    () =>
      nonFiniteScoreCount(
        styledGeneExpressionElements.map((element) => element.expressionCount),
      ),
    [styledGeneExpressionElements],
  )
  const cellMetadataNonFiniteCount = useMemo(
    () =>
      // A track held by row lists only its finite values (plan 33-D4).
      activeCellMetadataTrack === null || activeCellMetadataTrack.rows !== undefined
        ? 0
        : nonFiniteScoreCount(activeCellMetadataTrack.values.map(({ value }) => value)),
    [activeCellMetadataTrack],
  )
  const legendSections = useMemo(
    () =>
      viewerLegendSections({
        cellsVisible: layerVisibility.cells,
        cellNoun: {
          singular: platformAdapter.labels.embeddingElementPlural.replace(/s$/, ''),
          plural: platformAdapter.labels.embeddingElementPlural,
        },
        colorMode: observationColorMode,
        genes: {
          names: readGenes,
          scoreMode: geneExpressionScoreMode,
          colorScale: geneExpressionColorScale,
          scaleMin: geneExpressionScaleMin,
          scaleMax: geneExpressionScaleMax,
          highest: geneExpressionHighestScore,
          status:
            geneExpressionState.status === 'ready'
              ? 'ready'
              : geneExpressionState.status === 'error' ||
                  geneExpressionState.status === 'waiting'
                ? 'unavailable'
                : 'loading',
          ...(geneExpressionZScoreCellsShown === undefined
            ? {}
            : { zScoreCells: geneExpressionZScoreCellsShown }),
          nonFiniteCount: geneExpressionNonFiniteCount,
          ...(expressionMatrixPath === undefined ? {} : { matrix: expressionMatrixPath }),
        },
        annotations: legendAnnotations,
        shapes: geometricShapeClasses,
        metadataTrack:
          activeCellMetadataTrack === null || selectedCellMetadataTrack === null
            ? null
            : {
                label: selectedCellMetadataTrack.label,
                min: activeCellMetadataTrack.min,
                max: activeCellMetadataTrack.max,
                nonFiniteCount: cellMetadataNonFiniteCount,
              },
        cellAreaMax: legendCellAreaMax,
        hasTranscriptCounts: legendHasTranscriptCounts,
        transcripts: {
          density:
            effectiveShowTranscriptOverlay &&
            transcriptDensityContent !== null &&
            !transcriptGenes.markersShown
              ? {
                  colorScale: transcriptDensityColorScale,
                  labels: transcriptDensityScaleLabels,
                  content: transcriptDensityContent,
                  lengthUnit: dataUnitLabel,
                }
              : null,
          // Loaded points, not drawn ones: hiding every gene in view keeps
          // the legend, so they can be shown again.
          pointColorMode:
            effectiveShowTranscriptOverlay &&
            transcriptPointsForRendering(transcriptLayerState).length > 0
              ? effectiveTranscriptPointColorMode
              : null,
          genes: transcriptGenes.legend,
        },
      }),
    [
      activeCellMetadataTrack,
      cellMetadataNonFiniteCount,
      dataUnitLabel,
      effectiveShowTranscriptOverlay,
      expressionMatrixPath,
      layerVisibility.cells,
      geneExpressionColorScale,
      geneExpressionHighestScore,
      geneExpressionScaleMax,
      geneExpressionScaleMin,
      geneExpressionScoreMode,
      geneExpressionState.status,
      geneExpressionZScoreCellsShown,
      geneExpressionNonFiniteCount,
      geometricShapeClasses,
      legendAnnotations,
      legendCellAreaMax,
      legendHasTranscriptCounts,
      observationColorMode,
      platformAdapter.labels.embeddingElementPlural,
      readGenes,
      selectedCellMetadataTrack,
      transcriptDensityColorScale,
      transcriptDensityContent,
      transcriptDensityScaleLabels,
      transcriptGenes.legend,
      transcriptGenes.markersShown,
      transcriptLayerState,
      effectiveTranscriptPointColorMode,
    ],
  )
  const magicLensAvailability = platformAdapter.magicLensAvailability(
    loadState,
    spatialGridCells.length,
  )
  const magicLensLoadEnabled = magicLensAvailability.loadEnabled
  // While the link's dataset opens its image, the link's channels and plane
  // stay in it.
  const linkImageOpening =
    morphologyState.status === 'loading' &&
    shownDatasetUrl !== null &&
    shownDatasetUrl.trim() === initialShareableState.datasetUrl?.trim()
  const shareableMorphologyEnabledChannelIds = useMemo(() => {
    if (baseMorphologyChannelIds.size > 0 && morphologyChannelSettings.length > 0) {
      return morphologyChannelSettings
        .filter((setting) => setting.enabled && baseMorphologyChannelIds.has(setting.id))
        .map((setting) => setting.id)
    }

    return linkImageOpening
      ? initialShareableState.morphologyEnabledChannelIds
      : undefined
  }, [
    initialShareableState.morphologyEnabledChannelIds,
    baseMorphologyChannelIds,
    linkImageOpening,
    morphologyChannelSettings,
  ])
  // The channel colours changed from those the image opened with; the link's
  // own while its image opens.
  const shareableMorphologyChannelColors = useMemo(() => {
    if (morphologyImage !== null && morphologyChannelSettings.length > 0) {
      const changed = changedMorphologyChannelColors(
        morphologyImage.channelLoaders,
        morphologyChannelSettings,
      )

      return Object.keys(changed).length === 0 ? undefined : changed
    }

    return linkImageOpening ? initialShareableState.morphologyChannelColors : undefined
  }, [
    initialShareableState.morphologyChannelColors,
    linkImageOpening,
    morphologyChannelSettings,
    morphologyImage,
  ])
  const shareableMorphologyZPlane =
    morphologyImage?.zStack?.zPlane ??
    (morphologyImage === null && linkImageOpening
      ? initialShareableState.morphologyZPlane
      : undefined)
  const shareableMorphologyPosition =
    morphologyImage?.positions?.position ??
    (morphologyImage === null && linkImageOpening
      ? initialShareableState.morphologyPosition
      : undefined)
  const magicLensIsCursorActive =
    magicLensScope === 'cursor' && magicLensActive && magicLensLoadEnabled
  const magicLensCanScan =
    magicLensLoadEnabled &&
    magicLensState.status !== 'loading' &&
    (magicLensScope === 'cursor'
      ? true
      : magicLensScope === 'roi'
        ? activeRoiSelection !== null
        : currentViewportDetail !== null)
  const magicLensViewerSummary =
    magicLensState.status === 'ready' || magicLensState.status === 'loading'
      ? magicLensState.status === 'ready'
        ? magicLensState.summary
        : null
      : magicLensState.status === 'error'
        ? null
        : null
  const magicLensViewerStatus: ViewerMagicLensStatus =
    magicLensState.status === 'loading'
      ? 'loading'
      : magicLensState.status === 'ready'
        ? 'ready'
        : magicLensState.status === 'error'
          ? 'error'
          : 'idle'
  const magicLensCopy = magicLensStatusCopy(
    magicLensState,
    magicLensScope,
    loadState.status,
    magicLensCanScan,
    magicLensActive,
    magicLensAvailability.unavailableReason,
  )
  const transcriptCopy = transcriptStatusCopy(
    transcriptCapabilityState,
    transcriptLayerState,
    effectiveShowTranscriptOverlay,
  )
  const appendFallbackNotice = useCallback(
    (notice: FallbackNotice) => {
      fallbackNoticeIdRef.current += 1
      const entry = createFallbackNoticeEntry(fallbackNoticeIdRef.current, notice)

      setFallbackNotices((current) => appendFallbackNoticeEntry(current, entry))
      appendDebugEvent(`Fallback: ${notice.source}: ${notice.message}`, {
        ...(notice.coalesceKey === undefined ? {} : { coalesceKey: notice.coalesceKey }),
      })
    },
    [appendDebugEvent, setFallbackNotices],
  )
  const recordTelemetry = useCallback(
    (event: TelemetryEvent) => {
      setTelemetryEvents((current) =>
        appendTelemetryEvent(current, event, performanceBudget.telemetryEventLimit),
      )
    },
    [performanceBudget.telemetryEventLimit, setTelemetryEvents],
  )
  const handleTileCacheEviction = useCallback(
    (evictedTileCount: number) => {
      recordTelemetry(
        telemetryEvent('tile-cache.eviction', 'info', {
          detail: `${evictedTileCount.toLocaleString()} tiles`,
        }),
      )
    },
    [recordTelemetry],
  )
  useGeneExpressionLayerTelemetry({
    callbacks: {
      appendDebugEvent,
      recordTelemetry,
    },
    data: {
      geneExpressionBatch,
      geneExpressionState,
    },
    refs: {
      timingKeyRef: geneExpressionLayerTimingKeyRef,
    },
    timings: {
      geneExpressionLayerDataDurationMs,
      geneExpressionRestyleDurationMs,
    },
  })
  const activeErrors = useMemo(
    () =>
      collectStructuredLoadErrors([
        loadState,
        pendingDatasetLoadState,
        diagnosticsState,
        morphologyState,
        customMorphologyLayerState,
        boundaryState,
        nucleusBoundaryState,
        genePanelState,
        annotationState,
        annotationGroupState,
        analysisEmbeddingState,
        roiState,
        roiGeneStatsState,
        roiTranscriptExportState,
        geneExpressionState,
        transcriptCapabilityState,
        transcriptLayerState,
        magicLensState,
        cellDetailState,
        cellTranscriptDistributionState,
        activeVisiumHdExpressionProfileState,
      ]),
    [
      annotationState,
      annotationGroupState,
      analysisEmbeddingState,
      boundaryState,
      cellDetailState,
      cellTranscriptDistributionState,
      activeVisiumHdExpressionProfileState,
      diagnosticsState,
      geneExpressionState,
      genePanelState,
      loadState,
      nucleusBoundaryState,
      magicLensState,
      morphologyState,
      customMorphologyLayerState,
      pendingDatasetLoadState,
      roiState,
      roiGeneStatsState,
      roiTranscriptExportState,
      transcriptCapabilityState,
      transcriptLayerState,
    ],
  )
  const {
    handleCancelDatasetDiagnostics,
    handleDownloadDiagnostics,
    handleRunDatasetDiagnostics,
  } = useDatasetDiagnosticsWorkflow({
    callbacks: {
      appendDebugEvent,
      recordTelemetry,
    },
    controls: {
      ...(diagnosticsVisiumHdBinSize === undefined
        ? {}
        : { visiumHdBinSizeMicrometers: diagnosticsVisiumHdBinSize }),
    },
    dump: {
      openPanels: openPanelIds,
      activeErrors,
      boundaryCellLimit,
      coordinateUnit,
      datasetUrl,
      debugLog,
      diagnosticsState,
      geneExpressionBatch,
      geneExpressionColorScale,
      geneExpressionDetailMode,
      geneExpressionScoreMode,
      geneExpressionState,
      hoveredTranscript,
      loadState,
      manualTranscriptExactRequestKey,
      measurementEnabled,
      measurementUnit,
      observationColorMode,
      performanceBudget,
      pinnedTranscript,
      selectedGenes,
      shareableViewState,
      shouldLoadMorphology,
      showTranscriptOverlay: effectiveShowTranscriptOverlay,
      telemetryEvents,
      transcriptCapabilityState,
      transcriptDensityColorScale,
      transcriptDetailMode,
      transcriptExactManualLoadRatio: TRANSCRIPT_EXACT_MANUAL_LOAD_RATIO,
      transcriptExactPointLimit,
      transcriptFeatureFilterMode: effectiveTranscriptFeatureFilterMode,
      transcriptGeneOnly,
      transcriptLayerState,
      transcriptMinQv,
      transcriptOpacity,
      transcriptPointColorMode,
      transcriptPointSize,
    },
    loaders: { runDatasetDiagnostics },
    refs: { diagnosticsAbortRef, latestTranscriptHoverRef },
    setters: { setDiagnosticsState },
  })
  const handleImageTileError = useCallback(
    (error: Error) => {
      setMorphologyState((current) => {
        if (current.status !== 'ready') {
          return current
        }

        return morphologyLoadFailed(
          current.url,
          createStructuredLoadError('Image tiles', error),
        )
      })
    },
    [setMorphologyState],
  )
  // The percentile the Gene scale's top follows, read as each batch loads. A
  // ref, so a new percentile does not restart the expression loads that hold
  // rememberGeneExpressionScaleMax.
  const geneScaleTopPercentile = geneScalePercentile(geneExpressionScaleRange)
  const geneScalePercentileRef = useRef(geneScaleTopPercentile)
  useEffect(() => {
    geneScalePercentileRef.current = geneScaleTopPercentile
  }, [geneScaleTopPercentile])
  const rememberGeneExpressionScaleMax = useCallback(
    (key: string, batch: GeneExpressionBatch, scoreMode: GeneExpressionScoreMode) => {
      const percentile = geneScalePercentileRef.current
      const spread = geneExpressionScoreSpread(
        batch.elements,
        batch.genes,
        scoreMode,
        percentile,
        batch.cellCount,
      )

      if (spread.highest <= 0) {
        return
      }

      const batchKey = geneExpressionBatchScaleKey(key, batch)
      setGeneExpressionScaleDomain((current) =>
        geneExpressionScaleDomainWith(current, batchKey, percentile, spread),
      )
    },
    [setGeneExpressionScaleDomain],
  )
  const resetGeneExpressionSelectionState = useCallback(() => {
    invalidateLatestRequest({
      abortRef: geneExpressionAbortRef,
      requestIdRef: geneExpressionRequestId,
    })
    geneExpressionViewportKeyRef.current = null
    setGeneExpressionBatch(null)
    setGeneExpressionScaleDomain(EMPTY_GENE_EXPRESSION_SCALE_DOMAIN)
    setGeneExpressionState(IDLE_GENE_EXPRESSION_STATE)
  }, [setGeneExpressionBatch, setGeneExpressionScaleDomain, setGeneExpressionState])
  const loadActiveAnnotations = useCallback<AnnotationLoader>(
    async (...args) => {
      const [baseUrl, options = {}] = args

      if (isAnnDataPlatform(platformAdapter)) {
        const dataset = await getSpatialDataset(baseUrl)

        if (!isH5adAnnotationDataset(dataset)) {
          throw new Error('Loaded H5AD dataset does not expose annotations.')
        }

        return dataset.annotations({
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.groupId === undefined ? {} : { groupId: options.groupId }),
        })
      }

      if (platformAdapter.kind === 'visium-hd') {
        const dataset = await getSpatialDataset(baseUrl)

        if (!isVisiumHdAnnotationDataset(dataset)) {
          throw new Error('Loaded Visium HD dataset does not expose annotations.')
        }

        // A set's id names its tier; "All" reads the active tier's sets.
        // Bin barcodes stand in for cell IDs.
        return (await dataset.annotations({
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.groupId === undefined ? {} : { groupId: options.groupId }),
          ...(activeVisiumHdBinSize === undefined
            ? {}
            : { binSizeMicrometers: activeVisiumHdBinSize }),
        })) as readonly Annotation[]
      }

      return loadAnnotations(baseUrl, options)
    },
    [activeVisiumHdBinSize, getSpatialDataset, loadAnnotations, platformAdapter],
  )
  // Only AnnData tracks arrive without values; imported CSV/JSON tracks carry them.
  const loadActiveCellMetadataTrackValues = useCallback<CellMetadataTrackValuesLoader>(
    async (baseUrl, trackId, options = {}) => {
      const dataset = await getSpatialDataset(baseUrl)

      if (!isH5adMetadataTrackDataset(dataset)) {
        throw new Error('Loaded dataset does not expose metadata track values.')
      }

      return dataset.metadataTrackValues(trackId, options)
    },
    [getSpatialDataset],
  )
  const loadActiveGeneSearchAliases = useCallback<GeneSearchAliasesLoader>(
    async (baseUrl, column, options = {}) => {
      const dataset = await getSpatialDataset(baseUrl)

      if (!isH5adGeneSearchDataset(dataset)) {
        throw new Error('Loaded dataset does not expose its gene table columns.')
      }

      return dataset.geneSearchAliases(column, options)
    },
    [getSpatialDataset],
  )
  const setGeneSearchColumn = useGeneSearchColumn({
    appendDebugEvent,
    genePanelState,
    loadGeneSearchAliases: loadActiveGeneSearchAliases,
    setGenePanelState,
  })
  const loadActiveExpressionGenes = useCallback<ExpressionGenesLoader>(
    async (baseUrl, matrix, options = {}) => {
      const dataset = await getSpatialDataset(baseUrl)

      if (!isH5adExpressionGenesDataset(dataset)) {
        throw new Error('Loaded dataset does not expose its expression matrices.')
      }

      return dataset.expressionGenes(matrix, options)
    },
    [getSpatialDataset],
  )
  // A matrix read replaces what was read from the last one.
  const setExpressionMatrix = useExpressionMatrix({
    appendDebugEvent,
    genePanelState,
    loadExpressionGenes: loadActiveExpressionGenes,
    setGenePanelState,
    onMatrixChange: resetGeneExpressionSelectionState,
  })
  const loadActiveAnalysisEmbeddings = useCallback<AnalysisEmbeddingsLoader>(
    async (...args) => {
      const [baseUrl, options = {}] = args

      if (isAnnDataPlatform(platformAdapter)) {
        const dataset = await getSpatialDataset(baseUrl)

        if (!isH5adEmbeddingDataset(dataset)) {
          throw new Error('Loaded H5AD dataset does not expose embeddings.')
        }

        return dataset.embeddings({
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.kind === undefined ? {} : { kind: options.kind }),
        })
      }

      return loadAnalysisEmbeddings(baseUrl, {
        ...options,
        ...platformAnalysisEmbeddingOptions(platformAdapter, activeVisiumHdBinSize),
      })
    },
    [activeVisiumHdBinSize, getSpatialDataset, loadAnalysisEmbeddings, platformAdapter],
  )
  const segmentationPlacement = useMemo<SegmentationPlacement | null>(() => {
    const loader = morphologyImage?.loader

    return platformAdapter.kind !== 'image' || loader === undefined
      ? null
      : {
          micrometersPerPixel: loader.units.micrometersPerPixel,
          ...(loader.units.yMicrometersPerPixel === undefined
            ? {}
            : { yMicrometersPerPixel: loader.units.yMicrometersPerPixel }),
          imageWidth: loader.imageWidth,
          imageHeight: loader.imageHeight,
          ...(morphologyImage?.zStack === undefined
            ? {}
            : { imageZPlanes: morphologyImage.zStack.sizeZ }),
        }
  }, [morphologyImage, platformAdapter.kind])
  const handleSegmentationReady = useCallback(() => {
    setShowCellBoundaries(true)
  }, [setShowCellBoundaries])
  const importedSegmentation = useImportedSegmentation({
    datasetUrl: platformAdapter.kind === 'image' ? loadedDatasetUrl : null,
    placement: segmentationPlacement,
    appendDebugEvent,
    onReady: handleSegmentationReady,
  })
  // The image's cells view (plan 34): measuring, then what was measured.
  const [imageCellsState, setImageCellsState] =
    useState<ImageCellsState>(IDLE_IMAGE_CELLS_STATE)
  // A new or removed segmentation reads its outlines again: the last
  // request's area no longer stands for what is drawn. Declared before the
  // viewport workflow, whose replay of the view then asks afresh.
  const boundarySegmentation = importedSegmentation.segmentation
  const boundarySegmentationRef = useRef(boundarySegmentation)

  useEffect(() => {
    if (boundarySegmentationRef.current === boundarySegmentation) {
      return
    }

    boundarySegmentationRef.current = boundarySegmentation
    invalidateLatestRequest({
      abortRef: boundaryAbortRef,
      requestIdRef: boundaryRequestId,
    })
    boundaryViewportKeyRef.current = null
    setBoundaryElements((current) => (current.length === 0 ? current : []))
    setBoundaryState(IDLE_BOUNDARY_LOAD_STATE)
  }, [boundarySegmentation, setBoundaryElements, setBoundaryState])
  const loadActiveBoundaryElements = useCallback<BoundaryElementsLoader>(
    (...args) =>
      loadPlatformBoundaryElements(
        platformAdapter,
        {
          getSpatialDataset,
          loadBoundaryElements,
          importedSegmentation: importedSegmentation.segmentation,
        },
        ...args,
      ),
    [
      getSpatialDataset,
      importedSegmentation.segmentation,
      loadBoundaryElements,
      platformAdapter,
    ],
  )
  const loadActiveCellOutlines = useCallback<CellOutlinesLoader>(
    (...args) =>
      loadPlatformCellOutlines(
        platformAdapter,
        { getSpatialDataset, loadBoundaryElements },
        ...args,
      ),
    [getSpatialDataset, loadBoundaryElements, platformAdapter],
  )
  const loadActiveNucleusBoundaryElements = useCallback<BoundaryElementsLoader>(
    (...args) =>
      loadPlatformNucleusBoundaryElements(
        platformAdapter,
        { getSpatialDataset },
        ...args,
      ),
    [getSpatialDataset, platformAdapter],
  )
  // The open Xenium dataset's overview: every row of cells.parquet, from
  // which selections, the Magic Lens and the gene overlay take their cells
  // rather than from DuckDB (B3).
  const readyXeniumUrl =
    platformAdapter.kind === 'xenium' && loadState.status === 'ready'
      ? loadState.url
      : null
  const openXeniumOverviewCells = useMemo(
    () => (readyXeniumUrl === null ? null : xeniumOverviewCells(overviewCells)),
    [overviewCells, readyXeniumUrl],
  )
  const overviewCellsFor = useCallback(
    (baseUrl: string) =>
      openXeniumOverviewCells !== null &&
      readyXeniumUrl !== null &&
      sameDatasetUrl(baseUrl, readyXeniumUrl)
        ? { overviewCells: openXeniumOverviewCells }
        : {},
    [openXeniumOverviewCells, readyXeniumUrl],
  )
  const loadActiveGeneExpression = useCallback<GeneExpressionLoader>(
    (baseUrl, bbox, genes, options = {}) =>
      loadPlatformGeneExpression(
        platformAdapter,
        {
          activeBinSize: activeVisiumHdBinSize,
          getSpatialDataset,
          loadGeneExpression,
        },
        baseUrl,
        bbox,
        genes,
        {
          ...options,
          // A source with one matrix is not asked for one.
          ...(expressionMatrix === DEFAULT_EXPRESSION_MATRIX
            ? {}
            : { matrix: expressionMatrix }),
          ...overviewCellsFor(baseUrl),
        },
      ),
    [
      activeVisiumHdBinSize,
      expressionMatrix,
      getSpatialDataset,
      loadGeneExpression,
      overviewCellsFor,
      platformAdapter,
    ],
  )
  const loadActiveTranscriptCapabilities = useCallback<TranscriptCapabilitiesLoader>(
    (...args) =>
      loadPlatformTranscriptCapabilities(
        platformAdapter,
        { getSpatialDataset, loadTranscriptCapabilities },
        ...args,
      ),
    [getSpatialDataset, loadTranscriptCapabilities, platformAdapter],
  )
  const loadActiveTranscriptAggregates = useCallback<TranscriptAggregateLoader>(
    (...args) =>
      loadPlatformTranscriptAggregates(
        platformAdapter,
        { getSpatialDataset, loadTranscriptAggregates },
        ...args,
      ),
    [getSpatialDataset, loadTranscriptAggregates, platformAdapter],
  )
  const loadActiveTranscriptViewport = useCallback<TranscriptViewportLoader>(
    (...args) =>
      loadPlatformTranscriptViewport(
        platformAdapter,
        { getSpatialDataset, loadTranscriptViewport },
        ...args,
      ),
    [getSpatialDataset, loadTranscriptViewport, platformAdapter],
  )
  const loadActiveRoiCells = useCallback<RoiCellsLoader>(
    (baseUrl, selection, options = {}) =>
      loadPlatformRoiCells(
        platformAdapter,
        { getSpatialDataset, loadRoiCells },
        baseUrl,
        selection,
        { ...options, ...overviewCellsFor(baseUrl) },
      ),
    [getSpatialDataset, loadRoiCells, overviewCellsFor, platformAdapter],
  )
  const loadActiveRoiGeneStats = useCallback<RoiGeneStatsLoader>(
    (...args) =>
      loadPlatformRoiGeneStats(
        platformAdapter,
        { getSpatialDataset, loadRoiGeneStats, matrix: expressionMatrix },
        ...args,
      ),
    [expressionMatrix, getSpatialDataset, loadRoiGeneStats, platformAdapter],
  )
  // Atera reads transcripts per gene, so its ROI export and cell histogram
  // follow the selected genes; other platforms' loaders do not change with
  // them.
  const perGeneTranscriptGenes =
    platformAdapter.kind === 'atera' ? selectedGenes : NO_PER_GENE_TRANSCRIPT_GENES
  const loadActiveRoiTranscripts = useCallback<RoiTranscriptsLoader>(
    (...args) =>
      loadPlatformRoiTranscripts(
        platformAdapter,
        {
          getSpatialDataset,
          loadRoiTranscripts,
          selectedGenes: perGeneTranscriptGenes,
        },
        ...args,
      ),
    [getSpatialDataset, loadRoiTranscripts, perGeneTranscriptGenes, platformAdapter],
  )
  const loadActiveCellTranscriptDistribution =
    useCallback<CellTranscriptDistributionLoader>(
      (...args) =>
        loadPlatformCellTranscriptDistribution(
          platformAdapter,
          {
            getSpatialDataset,
            loadCellTranscriptDistribution,
            selectedGenes: perGeneTranscriptGenes,
          },
          ...args,
        ),
      [
        getSpatialDataset,
        loadCellTranscriptDistribution,
        perGeneTranscriptGenes,
        platformAdapter,
      ],
    )
  const loadVisiumHdMagicLensSummary = useVisiumHdMagicLensSummary({
    controls: {
      selectedBinSize: activeVisiumHdBinSize,
    },
    data: {
      geneExpressionBatch,
      gridCells: spatialGridCells,
      loadState,
      selectedGenes,
    },
    loaders: {
      getSpatialDataset,
      loadGeneExpression: loadActiveGeneExpression,
    },
  })
  useEffect(() => {
    if (observationColorMode !== 'gene-expression') {
      colorModeBeforeGenesRef.current = observationColorMode
    }
    if (observationColorMode !== 'annotations') {
      colorModeBeforeAnnotationsRef.current = observationColorMode
    }
  }, [observationColorMode])
  // The mode to go back to when the last class goes, as removing the last
  // gene goes back to the mode before the genes (a11y-ui review ISS-148);
  // null where that mode has nothing left to show.
  const colorModeBeforeAnnotations = useCallback((): ObservationColorMode | null => {
    const before = colorModeBeforeAnnotationsRef.current
    return before === 'gene-expression' && selectedGenes.length === 0 ? null : before
  }, [selectedGenes.length])
  const toggleGene = useCallback(
    (gene: string) => {
      const isSelected = selectedGenes.includes(gene)
      const nextGenes = isSelected
        ? selectedGenes.filter((selectedGene) => selectedGene !== gene)
        : [...selectedGenes, gene].sort((a, b) => a.localeCompare(b))

      appendDebugEvent(isSelected ? `Cleared gene ${gene}` : `Highlight gene ${gene}`)
      resetGeneExpressionSelectionState()
      setManualTranscriptExactRequestKey(null)
      setSelectedGenes(nextGenes)
      setObservationColorMode((mode) =>
        colorModeAfterGeneChange(mode, colorModeBeforeGenesRef.current, {
          added: !isSelected,
          geneCount: nextGenes.length,
        }),
      )
    },
    [
      appendDebugEvent,
      resetGeneExpressionSelectionState,
      selectedGenes,
      setManualTranscriptExactRequestKey,
      setObservationColorMode,
      setSelectedGenes,
    ],
  )
  // A gene in the Selection card colours the cells by it alone (15.4-B).
  const showGene = useCallback(
    (gene: string) => {
      appendDebugEvent(`Colour by gene ${gene}`)
      if (selectedGenes.length !== 1 || selectedGenes[0] !== gene) {
        resetGeneExpressionSelectionState()
        setManualTranscriptExactRequestKey(null)
        setSelectedGenes([gene])
      }
      setObservationColorMode('gene-expression')
    },
    [
      appendDebugEvent,
      resetGeneExpressionSelectionState,
      selectedGenes,
      setManualTranscriptExactRequestKey,
      setObservationColorMode,
      setSelectedGenes,
    ],
  )
  const handlePinTranscript = useCallback(
    (detail: ViewerTranscriptHoverDetail) => {
      setPinnedTranscript(detail)
      appendDebugEvent(
        detail.transcript === undefined
          ? 'Pinned transcript density bin'
          : `Pinned transcript ${detail.transcript.transcriptId ?? detail.transcript.id}`,
        { coalesceKey: 'transcript-pin' },
      )
    },
    [appendDebugEvent, setPinnedTranscript],
  )
  const {
    requestedZPlane: requestedMorphologyZPlane,
    requestedTimePoint: requestedMorphologyTimePoint,
    requestedPosition: requestedMorphologyPosition,
    selectMorphologyZPlane,
    selectMorphologyTimePoint,
    selectMorphologyPosition,
  } = useMorphologyPlaneWorkflow({
    callbacks: { appendDebugEvent },
    data: { morphologyImage },
    refs: { loadRequestIdRef: loadRequestId },
    setters: { setMorphologyImage, setMorphologyState },
  })
  // The 3D view of an OME-Zarr z-stack, over the 2D view, kept open for the
  // dataset it was opened on: another dataset opens in 2D.
  const [volumeViewDatasetUrl, setVolumeViewDatasetUrl] = useState<string | null>(null)
  const volumeViewAvailable = useMemo(
    () => morphologyVolumeLevels(morphologyImage).length > 0,
    [morphologyImage],
  )
  const volumeViewShown =
    volumeViewAvailable &&
    volumeViewDatasetUrl !== null &&
    volumeViewDatasetUrl === loadedDatasetUrl
  // The 3D view's `Planes` (a stack read at every few planes), kept for
  // the dataset it was chosen on across 2D and 3D, and in the link
  // (planeStride=): another dataset reads every plane.
  const [volumePlaneStride, setVolumePlaneStride] = useState<DatasetPlaneStride | null>(
    null,
  )
  const shownVolumePlaneStride =
    volumePlaneStride !== null && volumePlaneStride.datasetUrl === loadedDatasetUrl
      ? volumePlaneStride.stride
      : 1
  const changeVolumePlaneStride = useCallback(
    (stride: number) => {
      setVolumePlaneStride({ datasetUrl: loadedDatasetUrl, stride })
    },
    [loadedDatasetUrl],
  )
  // The 3D view's camera, kept for the dataset it was moved on across 2D
  // and 3D, and in the link while the view is shown (imageCamera=, plan 9).
  const [volumeCamera, setVolumeCamera] = useState<DatasetVolumeCamera | null>(null)
  const shownVolumeCamera =
    volumeCamera !== null && volumeCamera.datasetUrl === loadedDatasetUrl
      ? volumeCamera.camera
      : null
  const changeVolumeCamera = useCallback(
    (camera: OrbitCamera | null) => {
      setVolumeCamera(camera === null ? null : { datasetUrl: loadedDatasetUrl, camera })
    },
    [loadedDatasetUrl],
  )
  // The 3D view's `Rendering`, kept for the dataset it was chosen on across
  // 2D and 3D, and in the link (imageRendering=): another dataset opens with
  // its link's, collection's or manifest's, else Max intensity.
  const [volumeRenderMode, setVolumeRenderMode] =
    useState<DatasetVolumeRenderMode | null>(null)
  const shownVolumeRenderMode =
    volumeRenderMode !== null && volumeRenderMode.datasetUrl === loadedDatasetUrl
      ? volumeRenderMode.mode
      : DEFAULT_VOLUME_RENDER_MODE
  const changeVolumeRenderMode = useCallback(
    (mode: VolumeRenderMode) => {
      setVolumeRenderMode({ datasetUrl: loadedDatasetUrl, mode })
    },
    [loadedDatasetUrl],
  )
  // The dataset image's plane, and the plane the canvas shows while the next
  // one loads (plan 28-D6).
  const morphologyFrame = useMemo(
    () => morphologyImageFrame(morphologyImage),
    [morphologyImage],
  )
  const [shownMorphologyFrame] = useState(() => new ShownMorphologyFrame())
  // The plane the 3D view draws, which the plane controls follow in 3D: the
  // 2D canvas under it shows a new time point before its volume is read
  // (28-D11).
  const [shownVolumeFrame] = useState(() => new ShownMorphologyFrame())
  // Play (plan 28-G), stopped by the 3D view, a screenshot or a plane that
  // fails to open.
  const timePointPlayback = useTimePointPlayback({
    image: morphologyImage,
    shownFrame: shownMorphologyFrame,
    enabled:
      !volumeViewShown &&
      screenshotState.status !== 'running' &&
      morphologyState.status !== 'error',
    prefetchCount: performanceBudget.timePointPrefetch,
    selectTimePoint: selectMorphologyTimePoint,
  })
  // The plane of the cell outlines drawn, while they follow the image's
  // plane (28-D9): a new plane waits for its outlines too.
  const imageOutlinesPlane =
    layerVisibility.cells &&
    platformAdapter.cellBoundaryLoadingEnabled(showCellBoundaries) &&
    (boundaryState.status === 'loading' || boundaryState.status === 'ready')
      ? boundaryState.plane
      : undefined
  const viewerImageFrame = useMemo<ViewerImageFrame>(
    () => ({
      frame: morphologyFrame,
      // Play waits for each time point however long it takes (28-D6).
      ...(timePointPlayback.playing ? { fallbackMs: Infinity } : {}),
      onShown: shownMorphologyFrame.show,
      prefetchPlanes: timePointPlayback.prefetchPlanes,
      ...(imageOutlinesPlane === undefined ? {} : { outlinesPlane: imageOutlinesPlane }),
    }),
    [
      imageOutlinesPlane,
      morphologyFrame,
      shownMorphologyFrame,
      timePointPlayback.playing,
      timePointPlayback.prefetchPlanes,
    ],
  )
  // While Play runs the link keeps the time point it started from (28-D12).
  const shareableMorphologyTimePoint =
    timePointPlayback.startTimePoint ??
    morphologyImage?.timeSeries?.timePoint ??
    (morphologyImage === null && linkImageOpening
      ? initialShareableState.morphologyTimePoint
      : undefined)
  // The cells' labels drawn as a raster, at the image's plane when the labels
  // follow it. The outlines are read all the same, so the cells can be hovered.
  const labelRasterDrawn =
    labelRasterSource !== null && showCellBoundaries && rasterDrawn(cellBoundaryDraw)
  const viewerLabelRaster = useMemo<ViewerLabelRaster | null>(() => {
    if (labelRasterSource === null || !labelRasterDrawn) {
      return null
    }

    const plane =
      morphologyImage === null ||
      (morphologyImage.zStack === undefined && morphologyImage.timeSeries === undefined)
        ? undefined
        : morphologyImagePlane(morphologyImage)

    return {
      source: labelRasterSource,
      outlines: outlinesDrawn(cellBoundaryDraw),
      ...(plane === undefined ? {} : { plane }),
      onStatus: setLabelRasterStatus,
      onError: (error) => {
        appendDebugEvent(`Label raster could not be read: ${error.message}`)
      },
    }
  }, [
    appendDebugEvent,
    cellBoundaryDraw,
    labelRasterDrawn,
    labelRasterSource,
    morphologyImage,
  ])
  const { handleViewportChange } = useViewportDataWorkflow({
    callbacks: {
      appendDebugEvent,
      recordTelemetry,
      rememberGeneExpressionScaleMax,
    },
    controls: {
      boundaryCellLimit,
      cellBoundaryLoadingEnabled:
        platformAdapter.cellBoundaryLoadingEnabled(showCellBoundaries),
      geneExpressionDetailMode,
      geneExpressionMatrix: expressionMatrix,
      geneExpressionScaleKey,
      geneExpressionScoreMode,
      ...(activeVisiumHdBinSize === undefined
        ? {}
        : { visiumHdBinSizeMicrometers: activeVisiumHdBinSize }),
      viewportCellCount:
        platformAdapter.kind === 'image'
          ? importedSegmentation.viewportCellCount
          : undefined,
      boundaryPlane:
        morphologyImage === null ||
        (morphologyImage.zStack === undefined && morphologyImage.timeSeries === undefined)
          ? undefined
          : morphologyImagePlane(morphologyImage),
      boundaryPrefetchPlanes: timePointPlayback.prefetchPlanes,
    },
    data: {
      loadState,
      overviewExtent,
      selectedGenes,
    },
    loaders: {
      boundaryElements: loadActiveBoundaryElements,
      ...(platformAdapter.capabilities.nucleusBoundaries && showNucleusBoundaries
        ? { nucleusBoundaryElements: loadActiveNucleusBoundaryElements }
        : {}),
      geneExpression: loadActiveGeneExpression,
    },
    requests: {
      boundary: {
        abortRef: boundaryAbortRef,
        requestIdRef: boundaryRequestId,
        boundaryViewportKeyRef,
      },
      nucleusBoundary: {
        abortRef: nucleusBoundaryAbortRef,
        requestIdRef: nucleusBoundaryRequestId,
        boundaryViewportKeyRef: nucleusBoundaryViewportKeyRef,
      },
      geneExpression: {
        abortRef: geneExpressionAbortRef,
        requestIdRef: geneExpressionRequestId,
        geneExpressionViewportKeyRef,
      },
      lastViewportDetailRef,
    },
    setters: {
      setBoundaryElements,
      setNucleusBoundaryElements,
      setNucleusBoundaryState,
      setBoundaryState,
      setCurrentViewportDetail,
      setGeneExpressionBatch,
      setGeneExpressionState,
      setShareableViewState,
    },
  })

  const { cancelTranscriptLoad, transcriptLoadProgress } = useTranscriptWorkflow({
    callbacks: {
      appendDebugEvent,
      appendFallbackNotice,
    },
    controls: {
      transcriptControlsOpen: openPanelIds.includes('transcripts'),
      effectiveTranscriptFeatureFilterMode,
      manualTranscriptExactRequestKey,
      showTranscriptOverlay: effectiveShowTranscriptOverlay,
      transcriptDetailMode,
      transcriptExactPointLimit,
      transcriptGeneOnly,
      transcriptMinQv,
      visibleTranscriptEstimate,
    },
    data: {
      currentViewportDetail,
      loadState,
      overviewCells,
      selectedGenes,
      transcriptCapabilityState,
    },
    loaders: {
      loadTranscriptAggregates: loadActiveTranscriptAggregates,
      loadTranscriptCapabilities: loadActiveTranscriptCapabilities,
      loadTranscriptViewport: loadActiveTranscriptViewport,
    },
    refs: {
      loadRequestIdRef: loadRequestId,
      transcriptAbortRef,
      transcriptCapabilityAbortRef,
      transcriptCapabilityRequestIdRef: transcriptCapabilityRequestId,
      transcriptRequestIdRef: transcriptRequestId,
      transcriptViewportKeyRef,
    },
    setters: {
      setManualTranscriptExactRequestKey,
      setTranscriptCapabilityState,
      setTranscriptLayerState,
    },
  })
  const datasetLoadingName = collectionLabelFor(
    pendingDatasetLoadState.status === 'loading'
      ? pendingDatasetLoadState.url
      : loadState.status === 'loading'
        ? loadState.url
        : null,
  )
  // Built after the transcript workflow, which reports exact-read progress.
  const loadingTasks = useMemo(
    () =>
      createLoadingTasks({
        analysisEmbeddingState,
        annotationGroupState,
        annotationState,
        autoContrastChannelCount: autoContrastChannelIds.length,
        boundaryState,
        nucleusBoundaryState,
        cellDetailState,
        cellTranscriptDistributionState,
        visiumHdExpressionProfileState: activeVisiumHdExpressionProfileState,
        datasetWarmupState,
        diagnosticsState,
        geneExpressionState,
        geneExpressionLoadingLabel:
          geneExpressionState.status === 'loading'
            ? geneExpressionModeLabel(geneExpressionState.mode, embeddingElementLabel)
            : undefined,
        visiumHdExpressionProjectionState,
        genePanelState,
        isRoiGeneViewportWarmupLoading,
        // The dataset load in progress, whether or not it replaces one.
        loadState:
          pendingDatasetLoadState.status === 'loading'
            ? pendingDatasetLoadState
            : loadState,
        datasetLoadProgress,
        datasetLoadingName,
        magicLensState,
        magicLensLoadingScopeLabel:
          magicLensState.status === 'loading'
            ? magicLensScopeLabel(magicLensState.scope)
            : undefined,
        morphologyState,
        customMorphologyLayerState,
        roiGeneStatsState,
        roiState,
        roiTranscriptExportState,
        transcriptCapabilityState,
        transcriptLayerState,
        transcriptLoadProgress,
        cellMeasurementLoading: imageCellsLoadingDetail(imageCellsState),
        segmentationLoading:
          importedSegmentation.state.status === 'loading'
            ? importedSegmentation.state.shapeCount === undefined
              ? {}
              : {
                  detail: `${importedSegmentation.state.shapeCount.toLocaleString()} outlines`,
                }
            : undefined,
        screenshotLoading:
          screenshotState.status === 'running'
            ? {
                detail: screenshotStageText(screenshotState.progress),
                progress:
                  screenshotState.progress === null
                    ? undefined
                    : screenshotState.progress.done /
                      Math.max(1, screenshotState.progress.total),
              }
            : undefined,
        boundariesAreSegmentation: platformAdapter.kind === 'image',
      }),
    [
      screenshotState,
      imageCellsState,
      importedSegmentation.state,
      platformAdapter.kind,
      analysisEmbeddingState,
      annotationGroupState,
      annotationState,
      autoContrastChannelIds.length,
      boundaryState,
      cellDetailState,
      cellTranscriptDistributionState,
      activeVisiumHdExpressionProfileState,
      datasetLoadProgress,
      datasetLoadingName,
      datasetWarmupState,
      diagnosticsState,
      embeddingElementLabel,
      geneExpressionState,
      genePanelState,
      visiumHdExpressionProjectionState,
      isRoiGeneViewportWarmupLoading,
      loadState,
      magicLensState,
      morphologyState,
      customMorphologyLayerState,
      nucleusBoundaryState,
      pendingDatasetLoadState,
      roiGeneStatsState,
      roiState,
      roiTranscriptExportState,
      transcriptCapabilityState,
      transcriptLayerState,
      transcriptLoadProgress,
    ],
  )
  const loadingAreas = useMemo(
    () => new Set(loadingTasks.map((task) => task.area)),
    [loadingTasks],
  )

  const { cancelCellDetails } = useCellDetailWorkflow({
    callbacks: {
      appendDebugEvent,
      appendFallbackNotice,
    },
    data: {
      cellDetailState,
      loadState,
      selectedCell,
      transcriptDistributionEnabled:
        platformAdapter.capabilities.cellTranscriptDistribution,
    },
    loaders: {
      loadBoundaryElements: loadActiveBoundaryElements,
      loadCellTranscriptDistribution: loadActiveCellTranscriptDistribution,
      loadRoiGeneStats: loadActiveRoiGeneStats,
    },
    refs: {
      cellDetailAbortRef,
      cellDetailRequestIdRef: cellDetailRequestId,
      cellTranscriptDistributionAbortRef,
      cellTranscriptDistributionRequestIdRef: cellTranscriptDistributionRequestId,
    },
    setters: {
      setCellDetailState,
      setCellTranscriptDistributionState,
    },
  })
  useGridCellAssignmentWorkflow({
    callbacks: { appendDebugEvent },
    controls: {
      isVisiumHdDataset,
      rowBudget: visiumHdBarcodeMappingRowBudget,
      selectedBinSize: activeVisiumHdBinSize,
    },
    data: {
      loadState,
      selectedGridCell,
    },
    loaders: { getSpatialDataset },
    refs: {
      gridCellAssignmentAbortRef,
      gridCellAssignmentRequestIdRef: gridCellAssignmentRequestId,
    },
    setters: { setGridCellAssignmentState },
  })

  // The reference sample for enriched genes (15.4-B): runs of consecutive
  // cells spread through the overview, which is in matrix row order. On
  // Xenium the index is the cell-feature matrix row.
  const roiReferenceCells = useMemo<readonly DatasetCell[]>(() => {
    const withRows = platformAdapter.kind === 'xenium'
    return referenceSampleIndices(overviewCells.length).flatMap((index) => {
      const cell = overviewCells[index]
      if (cell === undefined) return []
      return [
        {
          // Overview IDs are the dataset's own: Xenium cell IDs, or obs
          // names, which the AnnData readers take as they are.
          id: cell.id as CellId,
          position: {
            x: micrometers(cell.position[0] ?? 0),
            y: micrometers(-(cell.position[1] ?? 0)),
          },
          ...(withRows ? { cellFeatureMatrixRow: index } : {}),
        },
      ]
    })
  }, [overviewCells, platformAdapter.kind])
  const roiReferenceBins = useMemo(
    () =>
      referenceSampleIndices(spatialGridCells.length).map((index) =>
        gridCellAt(spatialGridCells, index),
      ),
    [spatialGridCells],
  )
  const {
    handleCancelRoiCells,
    handleCancelRoiGenes,
    handleClearRoi,
    handleExportRoiCells,
    handleExportRoiGeoJson,
    handleExportRoiTranscripts,
    handleRoiComplete,
  } = useRoiWorkflow({
    callbacks: {
      appendDebugEvent,
      appendFallbackNotice,
    },
    controls: {
      currentViewportDetail,
      enabled: platformAdapter.kind !== 'visium-hd',
      magicLensScope,
      viewportGeneWarmupEnabled: !isAnnDataPlatform(platformAdapter),
      roiName,
      referenceCells: roiReferenceCells,
    },
    data: {
      annotations: readyAnnotations,
      loadState,
      micrometres: dataUnitLabel === MICROMETERS,
      roiState,
    },
    loaders: {
      loadRoiCells: loadActiveRoiCells,
      loadRoiGeneStats: loadActiveRoiGeneStats,
      loadRoiTranscripts: loadActiveRoiTranscripts,
    },
    refs: {
      magicLensAbortRef,
      magicLensDebounceRef,
      magicLensLastDetailRef,
      magicLensLastQueryKeyRef,
      magicLensRequestIdRef: magicLensRequestId,
      roiAbortRef,
      roiGeneViewportWarmupAbortRef,
      roiGeneViewportWarmupKeyRef,
      roiGeneViewportWarmupTimeoutRef,
      roiIdRef,
      roiRequestIdRef: roiRequestId,
      roiTranscriptExportAbortRef,
      roiTranscriptExportRequestIdRef: roiTranscriptExportRequestId,
    },
    setters: {
      setMagicLensState,
      setRoiGeneStatsState,
      setRoiGeneViewportWarmupState,
      setRoiMode,
      setRoiName,
      setRoiReferenceState,
      setRoiState,
      setRoiTranscriptExportState,
    },
  })
  // Another expression matrix gives the selection other gene numbers, so it
  // runs again, as when it was drawn.
  const roiGenesMatrixRef = useRef(expressionMatrix)
  useEffect(() => {
    if (roiGenesMatrixRef.current === expressionMatrix) return

    roiGenesMatrixRef.current = expressionMatrix

    if (roiState.status === 'ready' && platformAdapter.kind !== 'visium-hd') {
      handleRoiComplete(roiState.selection)
    }
  }, [expressionMatrix, handleRoiComplete, platformAdapter.kind, roiState])
  const {
    clearVisiumHdRoiState,
    handleClearActiveRoi,
    handleExportVisiumHdRoiBarcodes,
    handleExportVisiumHdRoiGeoJson,
    handleVisiumHdRoiComplete,
  } = useVisiumHdRoiWorkflow({
    callbacks: {
      appendDebugEvent,
      clearRoi: handleClearRoi,
    },
    controls: {
      activeBinSize: activeVisiumHdBinSize,
      isVisiumHdDataset,
      roiName,
    },
    data: {
      activeRoiState: activeVisiumHdRoiState,
      gridCells: spatialGridCells,
      styleGridCell,
      loadState,
      referenceBins: roiReferenceBins,
    },
    loaders: {
      getSpatialDataset,
    },
    refs: {
      roiGeneAbortRef: roiAbortRef,
      roiGeneRequestIdRef: roiRequestId,
      roiIdRef,
    },
    setters: {
      setRoiGeneStatsState,
      setRoiMode,
      setRoiName,
      setRoiReferenceState,
      setVisiumHdRoiState,
    },
  })
  // The collection opened in place of what was on screen, for the address
  // (useShareableUrlHash).
  const [collectionOpened, setCollectionOpened] = useState<{
    readonly url: string
    readonly replacesDatasetUrl: string | null
  } | null>(null)
  const openCollectionInPlace = datasetCollection.open
  // Opens a collection as its link would, without reloading the page: the
  // collection open before goes with what it set up (the sections beside, the
  // 3D stack, the bar's view), and the address becomes the new link.
  // `replacesDatasetUrl` is the dataset address that turned out to be it.
  const openCollection = useCallback(
    (collectionUrl: string, replacesDatasetUrl: string | null = null) => {
      const url = collectionUrl.trim()
      if (url === '') return

      pendingCollectionLayoutRef.current = null
      setCarriedView(null)
      setComparePanels([])
      setSectionStackCollectionUrl(null)
      setSectionStackView({ stack: null, linkDatasetUrl: null, view: OPENING_STACK_VIEW })
      setCollectionView(DEFAULT_COLLECTION_VIEW)
      setCollectionPreviewSize(DEFAULT_COLLECTION_PREVIEW_SIZE)
      setCollectionOrder('collection')
      setCollectionContrast('own')
      // The start screen stays away while it is read, as for a link's.
      setDatasetLoadStarted(false)
      setCollectionOpened({ url, replacesDatasetUrl })
      openCollectionInPlace(url)
    },
    [openCollectionInPlace],
  )
  // A dataset address that turned out to be a collection opens as one.
  const handleDatasetIsCollection = useCallback(
    (collectionUrl: string, datasetUrl: string) => {
      openCollection(collectionUrl, datasetUrl)
    },
    [openCollection],
  )
  const handleBeforeDatasetLoad = useCallback(
    (datasetUrl: string) => {
      clearVisiumHdRoiState()
      clearVisiumHdExpressionProfileState()
      // The lifecycle clears the selected cell and bin; an outline picked
      // without an overview point (segmentations) goes too.
      setSelectedBoundaryCell(null)
      if (linkViewOpened) {
        setLinkViewApplies(false)
      }
      // The opened collection entry's layout; any other load carries no view.
      const layout = pendingCollectionLayoutRef.current
      pendingCollectionLayoutRef.current = null
      if (layout?.url === datasetUrl) {
        setCarriedView(layout.carriedView)
        setComparePanels(layout.panels)
        if (layout.closesStack) {
          setSectionStackCollectionUrl(null)
        }
      } else {
        const kept = viewChangeViewRef.current
        viewChangeViewRef.current = null
        setCarriedView(kept?.url === datasetUrl ? kept : null)
        // The open dataset's own panels go with it.
        if (loadedDatasetUrl !== null && !sameDatasetUrl(datasetUrl, loadedDatasetUrl)) {
          setComparePanels((current) =>
            current.filter((panel) => !sameDatasetUrl(panel.url, loadedDatasetUrl)),
          )
        }
      }
      setGeometricAnnotations([])
      setGeometricAnnotationImportMessage(null)
      setFallbackNotices([])
      clearMissingZarrChunks()
    },
    [
      clearVisiumHdExpressionProfileState,
      clearVisiumHdRoiState,
      linkViewOpened,
      loadedDatasetUrl,
      setComparePanels,
      setFallbackNotices,
      setGeometricAnnotationImportMessage,
      setGeometricAnnotations,
      setSelectedBoundaryCell,
    ],
  )
  const handleBeforeVisiumHdBinSizeChange = useCallback(() => {
    clearVisiumHdRoiState()
    clearVisiumHdExpressionProfileState()
    // A tier's projection names that tier's bins, so it goes with the tier,
    // and a read for it that has not finished is dropped.
    invalidateLatestRequest({
      abortRef: analysisEmbeddingAbortRef,
      requestIdRef: analysisEmbeddingRequestId,
    })
    setAnalysisEmbeddingState(analysisEmbeddingCleared)
  }, [
    clearVisiumHdExpressionProfileState,
    clearVisiumHdRoiState,
    setAnalysisEmbeddingState,
  ])

  const {
    annotationImportError,
    annotationImportNotice,
    handleAnnotationColorChange,
    handleAnnotationGroupChange,
    handleClearAnnotations,
    handleExportAnnotations,
    handleImportAnnotationUrl,
    handleImportAnnotations,
    handleLoadAnnotations,
    linkedAnnotationUrl,
    handleRemoveCellMetadataTrack,
    handleRemoveAnnotation,
    handleSaveRoiAnnotation,
    handleSaveQueryAnnotation,
    handleSaveCellMetadataTrack,
    loadAnnotationGroup,
  } = useAnnotationWorkflow({
    callbacks: { appendDebugEvent },
    data: {
      colorModeBeforeAnnotations,
      annotationState,
      cellMetadataTracks,
      datasetCellIds: overviewCellById,
      datasetUrl,
      loadState,
      roiName,
      roiState,
      selectedAnnotationGroupId,
    },
    loaders: { loadAnnotations: loadActiveAnnotations },
    refs: {
      datasetAbortRef,
      loadRequestIdRef: loadRequestId,
      roiIdRef,
    },
    setters: {
      setAnnotationColors,
      setAnnotationState,
      setCellMetadataTracks,
      setHiddenAnnotationIds,
      setHiddenAnnotationSetIds,
      setObservationColorMode,
      setSelectedAnnotationGroupId,
      setSelectedCellMetadataTrackId,
    },
  })
  useVisiumHdAnnotationSetsWorkflow({
    appendDebugEvent,
    activeBinSize: activeVisiumHdBinSize,
    annotationState,
    getSpatialDataset,
    hiddenAnnotationIds,
    isVisiumHdDataset,
    loadAnnotationGroup,
    loadState,
    setAnnotationGroupState,
    setAnnotationState,
    setSelectedAnnotationGroupId,
  })
  useCellMetadataTrackValues({
    callbacks: { appendDebugEvent },
    data: { loadState, observationColorMode, selectedCellMetadataTrack },
    loaders: { loadCellMetadataTrackValues: loadActiveCellMetadataTrackValues },
    refs: { datasetAbortRef, loadRequestIdRef: loadRequestId },
    setters: { setCellMetadataTracks },
  })
  const handleImportGeometricAnnotations = useCallback(
    async (file: File | null, unit: GeoJsonCoordinateUnit) => {
      if (file === null) {
        return
      }

      try {
        geometricAnnotationIdRef.current += 1
        const { annotations: imported, skipped } = parseGeometricAnnotationsGeoJson(
          await file.text(),
          {
            defaultCoordinateUnit: unit,
            pixelFrame: geometricAnnotationPixelFrame(),
            idPrefix: `geojson:${geometricAnnotationIdRef.current}`,
          },
        )

        if (imported.length === 0) {
          setGeometricAnnotationImportMessage({
            tone: 'error',
            text: geometricAnnotationsEmptyMessage(file.name, skipped),
          })
          appendDebugEvent('GeoJSON annotations empty')
          return
        }

        const skippedMessage = geometricAnnotationsSkippedMessage(
          file.name,
          imported.length,
          skipped,
        )
        setGeometricAnnotationImportMessage(
          skippedMessage === null ? null : { tone: 'notice', text: skippedMessage },
        )
        setGeometricAnnotations((current) => [...imported, ...current])
        appendDebugEvent(
          `GeoJSON annotations imported: ${imported.length.toLocaleString()} shapes`,
        )
      } catch (error) {
        setGeometricAnnotationImportMessage({
          tone: 'error',
          text: geometricAnnotationsImportFailedMessage(file.name, error),
        })
        appendDebugEvent('GeoJSON annotation import failed')
      }
    },
    [
      appendDebugEvent,
      geometricAnnotationPixelFrame,
      setGeometricAnnotationImportMessage,
      setGeometricAnnotations,
    ],
  )
  const handleExportGeometricAnnotations = useCallback(
    (unit: GeoJsonCoordinateUnit, selections: readonly SavedSelection[]) => {
      if (geometricAnnotations.length === 0 && selections.length === 0) {
        return
      }

      // `{dataset}-geometric-annotations.geojson`, named as the other
      // exports are (a11y-ui review F12).
      downloadTextFile(
        plotFileName(loadedDatasetUrl ?? '', 'geometric-annotations', null, 'geojson'),
        geometricAnnotationsToGeoJson(
          [...selectionsAsGeometricAnnotations(selections), ...geometricAnnotations],
          {
            coordinateUnit: unit,
            pixelFrame: geometricAnnotationPixelFrame(),
          },
        ),
        'application/geo+json;charset=utf-8',
      )
      appendDebugEvent(
        `GeoJSON annotations exported: ${selections.length.toLocaleString()} selections and ${geometricAnnotations.length.toLocaleString()} shapes in ${unit}s`,
      )
    },
    [
      appendDebugEvent,
      geometricAnnotationPixelFrame,
      geometricAnnotations,
      loadedDatasetUrl,
    ],
  )
  const handleClearGeometricAnnotations = useCallback(() => {
    if (geometricAnnotations.length === 0) {
      return
    }

    setGeometricAnnotations([])
    appendDebugEvent('Cleared GeoJSON annotations')
  }, [appendDebugEvent, geometricAnnotations.length, setGeometricAnnotations])
  const handleGeometricAnnotationColorChange = useCallback(
    (annotationId: string, color: string) => {
      setGeometricAnnotations((current) =>
        updateGeometricAnnotationColor(current, annotationId, color),
      )
      appendDebugEvent(`GeoJSON annotation color ${annotationId}`, {
        coalesceKey: `geometric-annotation-color:${annotationId}`,
      })
    },
    [appendDebugEvent, setGeometricAnnotations],
  )
  const handleGeometricAnnotationVisibilityChange = useCallback(
    (annotationId: string, visible: boolean) => {
      setGeometricAnnotations((current) =>
        updateGeometricAnnotationVisibility(current, annotationId, visible),
      )
    },
    [setGeometricAnnotations],
  )
  const handleRemoveGeometricAnnotation = useCallback(
    (annotationId: string) => {
      setGeometricAnnotations((current) =>
        removeGeometricAnnotation(current, annotationId),
      )
      appendDebugEvent(`Removed GeoJSON annotation ${annotationId}`)
    },
    [appendDebugEvent, setGeometricAnnotations],
  )
  const handleImageRoiComplete = useCallback(
    (selection: RoiSelection) => {
      if (loadState.status !== 'ready') {
        return
      }

      geometricAnnotationIdRef.current += 1
      const name = roiName.trim() || defaultRoiName(geometricAnnotationIdRef.current)
      const id = `geometry:${geometricAnnotationIdRef.current}:${slug(name) || 'shape'}`
      const feature = geometricAnnotationFromRoiSelection({
        id,
        label: name,
        color: annotationPaletteColor(geometricAnnotations.length),
        selection,
      })

      setGeometricAnnotations((current) => [feature, ...current])
      setRoiMode('idle')
      setRoiName(defaultRoiName(geometricAnnotationIdRef.current + 1))
      appendDebugEvent(`Saved geometric annotation ${name}`)
    },
    [
      appendDebugEvent,
      geometricAnnotations.length,
      loadState.status,
      roiName,
      setGeometricAnnotations,
      setRoiMode,
      setRoiName,
    ],
  )
  // The link's import runs after its set loads, with the handler current then.
  const handleImportAnnotationUrlRef = useRef(handleImportAnnotationUrl)
  useEffect(() => {
    handleImportAnnotationUrlRef.current = handleImportAnnotationUrl
  })
  useEffect(() => {
    const pending = pendingAnnotationGroupsRef.current

    if (pending === null || loadedDatasetUrl === null) {
      return
    }

    // Only the dataset they were kept for takes the sets; the dataset open
    // when they were kept may still be showing until it loads.
    if (loadedDatasetUrl !== pending.datasetUrl) {
      if (loadedDatasetUrl !== pending.openUrl) {
        pendingAnnotationGroupsRef.current = null
      }
      return
    }

    if (
      annotationGroupState.status !== 'ready' ||
      annotationGroupState.url !== loadedDatasetUrl
    ) {
      return
    }

    pendingAnnotationGroupsRef.current = null
    const groupId =
      pending.namedBy === undefined
        ? linkAnnotationGroupId(pending.groupIds, annotationGroupState.groups)
        : annotationGroupIdNamed(pending.groupIds, annotationGroupState.groups)

    if (groupId === undefined && pending.namedBy !== undefined) {
      appendFallbackNotice({
        source: 'Dataset overview',
        message: `The ${pending.namedBy}'s defaults.annotationSet "${pending.groupIds[0] ?? ''}" matches no annotation set, so none is selected.`,
        action: "Use an annotation set's name or ID as the Annotation set list shows it.",
        coalesceKey: `manifest-default:${pending.datasetUrl}:annotationSet`,
      })
    }

    if (groupId !== undefined) {
      setSelectedAnnotationGroupId(groupId)
      // The commit already applied the link's colour mode; a version 2 link
      // leaves out the default one. A hand-written link with no version and
      // no cellColor= colours cells by the set, as choosing it would.
      // The classes the link hides stay hidden once the set loads.
      const load = loadAnnotationGroup(groupId, {
        switchColorMode: pending.switchColorMode,
        annotationColors: pending.annotationColors,
        hiddenAnnotationIds: pending.hiddenAnnotationIds,
        shownAnnotationIds: pending.shownAnnotationIds,
        hiddenAnnotationSetIds: pending.hiddenAnnotationSetIds,
      })
      linkAnnotationSetLoadRef.current = load
      void load.then(() => {
        if (linkAnnotationSetLoadRef.current === load) {
          linkAnnotationSetLoadRef.current = null
        }
      })
    }
  }, [
    annotationGroupState,
    appendFallbackNotice,
    loadAnnotationGroup,
    loadedDatasetUrl,
    setSelectedAnnotationGroupId,
  ])
  // Declared after the effect above, which starts the link's set first.
  useEffect(() => {
    if (loadedDatasetUrl === null) {
      return
    }

    const initialAnnotationUrl = initialAnnotationImportUrlRef.current

    if (initialAnnotationUrl === null) {
      return
    }

    // The labels are the link's dataset's: another dataset, opened after
    // the link's failed or was cancelled, does not take them.
    const initialDatasetUrl = initialShareableState.datasetUrl?.trim()

    if (
      initialDatasetUrl !== undefined &&
      initialDatasetUrl !== '' &&
      initialDatasetUrl !== loadedDatasetUrl
    ) {
      return
    }

    // Loading a set replaces the labels shown, so an import that finished
    // first was lost. The link's labels were made with the set loaded
    // first, so its import waits for the set: while the dataset lists its
    // sets, and then while the set loads.
    if (
      pendingAnnotationGroupsRef.current?.datasetUrl === loadedDatasetUrl &&
      annotationGroupState.status === 'loading'
    ) {
      return
    }

    initialAnnotationImportUrlRef.current = null
    const requestId = loadRequestId.current
    const importLinkAnnotations = () => {
      // Another dataset was opened while the set loaded.
      if (loadRequestId.current !== requestId) {
        return
      }

      // As for the link's sets: the commit applied the link's colour mode,
      // which a version 2 link leaves out when it is the default.
      void handleImportAnnotationUrlRef
        .current(initialAnnotationUrl, {
          hiddenAnnotationIds: initialShareableState.hiddenAnnotationIds,
          shownAnnotationIds: initialShareableState.shownAnnotationIds,
          hiddenAnnotationSetIds: initialShareableState.hiddenAnnotationSetIds,
          switchColorMode:
            initialShareableState.linkVersion === undefined &&
            initialShareableState.observationColorMode === undefined,
        })
        .then((imported) => {
          if (imported) {
            setAnnotationImportUrl(initialAnnotationUrl)
          }
        })
    }
    const setLoad = linkAnnotationSetLoadRef.current

    if (setLoad === null) {
      importLinkAnnotations()
    } else {
      void setLoad.then(importLinkAnnotations)
    }
  }, [
    annotationGroupState.status,
    initialShareableState.datasetUrl,
    initialShareableState.hiddenAnnotationIds,
    initialShareableState.hiddenAnnotationSetIds,
    initialShareableState.linkVersion,
    initialShareableState.observationColorMode,
    initialShareableState.shownAnnotationIds,
    loadRequestId,
    loadedDatasetUrl,
    setAnnotationImportUrl,
  ])

  const {
    handleCancelAnalysisEmbeddings,
    handleEmbeddingCellSelect,
    handleLoadAnalysisEmbeddings,
  } = useAnalysisEmbeddingWorkflow({
    callbacks: {
      appendDebugEvent,
      appendFallbackNotice,
      onSelectedCellFocus: focusSpatialViewOnCell,
    },
    data: {
      analysisEmbeddingState,
      loadState,
      overviewCellById,
      selectedEmbeddingKind,
    },
    loaders: {
      loadAnalysisEmbeddings: loadActiveAnalysisEmbeddings,
    },
    refs: {
      analysisEmbeddingAbortRef,
      analysisEmbeddingRequestIdRef: analysisEmbeddingRequestId,
    },
    setters: {
      setAnalysisEmbeddingState,
      setSelectedCell,
      setSelectedEmbeddingKind,
    },
  })
  const handleEmbeddingElementSelect = useCallback(
    (elementId: string) => {
      if (!isVisiumHdDataset) {
        setSelectedGridCell(null)
        setSelectedBoundaryCell(null)
        handleEmbeddingCellSelect(elementId)
        return
      }

      const gridCell = gridCellById(spatialGridCells, elementId)

      if (gridCell === undefined) {
        return
      }

      setSelectedCell(null)
      setSelectedBoundaryCell(null)
      clearVisiumHdExpressionProfileState()
      setSelectedGridCell(gridCell)
      focusSpatialViewOnGridCell(gridCell)
    },
    [
      clearVisiumHdExpressionProfileState,
      focusSpatialViewOnGridCell,
      handleEmbeddingCellSelect,
      isVisiumHdDataset,
      setSelectedBoundaryCell,
      setSelectedCell,
      setSelectedGridCell,
      spatialGridCells,
    ],
  )
  // Stable viewer click handlers keep the deck props unchanged across App
  // renders, so unrelated state changes do not redraw every cell.
  const handleViewerCellClick = useCallback(
    (cell: OverviewCellDatum) => {
      clearVisiumHdExpressionProfileState()
      setSelectedGridCell(null)
      setSelectedBoundaryCell(null)
      setSelectedCell(cell)
    },
    [
      clearVisiumHdExpressionProfileState,
      setSelectedBoundaryCell,
      setSelectedCell,
      setSelectedGridCell,
    ],
  )
  // A cell clicked in the selection's 3D view opens its card, as a click in
  // 2D does; a cell the overview does not hold opens nothing.
  const handleRegionCellOpen = useCallback(
    (cellId: string) => {
      const cell = overviewCellById.get(cellId)
      if (cell !== undefined) handleViewerCellClick(cell)
    },
    [handleViewerCellClick, overviewCellById],
  )
  const handleViewerCellBoundaryClick = useCallback(
    (cell: CellBoundaryDatum) => {
      clearVisiumHdExpressionProfileState()
      setSelectedCell(null)
      setSelectedGridCell(null)
      setSelectedBoundaryCell(cell)
    },
    [
      clearVisiumHdExpressionProfileState,
      setSelectedBoundaryCell,
      setSelectedCell,
      setSelectedGridCell,
    ],
  )
  const handleViewerGridCellClick = useCallback(
    (cell: GridCellDatum) => {
      clearVisiumHdExpressionProfileState()
      setSelectedCell(null)
      setSelectedBoundaryCell(null)
      setSelectedGridCell(cell)
    },
    [
      clearVisiumHdExpressionProfileState,
      setSelectedBoundaryCell,
      setSelectedCell,
      setSelectedGridCell,
    ],
  )

  const handleClearSelection = useCallback(() => {
    clearVisiumHdExpressionProfileState()
    setSelectedCell(null)
    setSelectedBoundaryCell(null)
    setSelectedGridCell(null)
  }, [
    clearVisiumHdExpressionProfileState,
    setSelectedBoundaryCell,
    setSelectedCell,
    setSelectedGridCell,
  ])
  // The selected cell's nuclei drawn in the view, for the Cell card.
  const selectedCellNuclei = useMemo(() => {
    const cellId = activeSelectedBoundaryCell?.id ?? selectedCell?.id

    return cellId === undefined || visibleNucleusBoundaryLayerData.length === 0
      ? EMPTY_CELL_BOUNDARY_DATA
      : visibleNucleusBoundaryLayerData.filter((nucleus) => nucleus.cellId === cellId)
  }, [activeSelectedBoundaryCell, selectedCell, visibleNucleusBoundaryLayerData])
  const drawnBoundaryById = useMemo(
    () => new Map(visibleBoundaryLayerData.map((boundary) => [boundary.id, boundary])),
    [visibleBoundaryLayerData],
  )
  const selectionHighlight = useMemo(
    () =>
      viewerSelectionHighlight({
        selectedCell,
        selectedBoundaryCell,
        selectedGridCell,
        drawnBoundaries: drawnBoundaryById,
      }),
    [drawnBoundaryById, selectedBoundaryCell, selectedCell, selectedGridCell],
  )

  const {
    handleCancelMagicLens,
    handleMagicLensClear,
    handleMagicLensCursorActiveChange,
    handleMagicLensLeave,
    handleMagicLensMove,
    handleMagicLensRadiusChange,
    handleMagicLensScopeChange,
    handleMagicLensSummarise,
  } = useMagicLensWorkflow({
    callbacks: {
      appendDebugEvent,
      appendFallbackNotice,
    },
    controls: {
      magicLensActive,
      magicLensScope,
    },
    data: {
      activeRoiSelection,
      currentViewportDetail,
      elementPlural: platformAdapter.labels.embeddingElementPlural,
      loadState,
      selectedGenes,
    },
    loaders: {
      loadRoiCells: loadActiveRoiCells,
      loadRoiGeneStats: loadActiveRoiGeneStats,
      ...(platformAdapter.kind === 'visium-hd'
        ? { loadMagicLensSummary: loadVisiumHdMagicLensSummary }
        : {}),
    },
    refs: {
      magicLensAbortRef,
      magicLensDebounceRef,
      magicLensLastDetailRef,
      magicLensLastQueryKeyRef,
      magicLensRequestIdRef: magicLensRequestId,
    },
    setters: {
      setMagicLensActive,
      setMagicLensRadiusMicrometers,
      setMagicLensScope,
      setMagicLensState,
      setMeasurementResetKey,
    },
  })
  const returnToPan = useCallback(() => {
    if (activeTool === 'magic-lens') handleMagicLensLeave()
    setActiveTool('pan')
    appendDebugEvent('Tool: Pan')
  }, [activeTool, appendDebugEvent, handleMagicLensLeave, setActiveTool])
  // Esc anywhere but a text field leaves the active tool for Pan (D8),
  // unless it closed a popover, the drawer or a tooltip.
  useEffect(() => {
    if (activeTool === 'pan') return

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        fieldTakesEscape(event.target)
      ) {
        return
      }
      returnToPan()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [activeTool, returnToPan])
  const handleRoiModeChange = useCallback(
    (nextMode: RoiDrawMode) => {
      // Starting a shape clears the measurement line, and leaves the Magic
      // Lens, as Pan and Measure do: its scan stops and its card goes.
      if (nextMode !== 'idle') {
        setMeasurementResetKey((current) => current + 1)
        if (activeTool === 'magic-lens') handleMagicLensLeave()
      }

      setRoiMode(nextMode)
      appendDebugEvent(
        platformAdapter.kind === 'image'
          ? nextMode === 'idle'
            ? 'Geometry draw cancelled'
            : nextMode === 'box'
              ? 'Geometry box mode enabled'
              : 'Geometry lasso mode enabled'
          : nextMode === 'idle'
            ? 'ROI draw cancelled'
            : nextMode === 'box'
              ? 'ROI draw mode enabled'
              : 'ROI lasso mode enabled',
      )
    },
    [
      activeTool,
      appendDebugEvent,
      handleMagicLensLeave,
      platformAdapter.kind,
      setMeasurementResetKey,
      setRoiMode,
    ],
  )

  const { handleAutoContrast, queueAutoContrast, updateMorphologyChannel } =
    useMorphologyWorkflow({
      callbacks: { appendDebugEvent },
      loaders: { computeAutoChannelContrast },
      refs: {
        autoContrastChannelIdsRef,
        datasetAbortRef,
        loadRequestIdRef: loadRequestId,
      },
      setters: {
        setAutoContrastChannelIds,
        setMorphologyChannelSettings,
        setMorphologyState,
      },
    })
  // The 3D view of cells placed in 3D (a third spatial coordinate), over the
  // 2D view like the image's, and kept open the same way. One 3D view shows
  // at a time.
  const [cellViewDatasetUrl, setCellViewDatasetUrl] = useState<string | null>(null)
  const cellViewAvailable = useMemo(
    () => overviewCells.some((cell) => cell.z !== undefined),
    [overviewCells],
  )
  const cellViewShown =
    cellViewAvailable &&
    cellViewDatasetUrl !== null &&
    cellViewDatasetUrl === loadedDatasetUrl &&
    !volumeViewShown &&
    !sectionStackShown
  // The selection's transcripts in 3D (plan 36), over the 2D view as the
  // others are, for whichever selection is active while it is open for the
  // dataset.
  const [regionViewDatasetUrl, setRegionViewDatasetUrl] = useState<string | null>(null)
  // That view's camera and settings, for the dataset, across closing and
  // opening it, and in the link while it is shown (roiCamera=, roi3d=).
  const [regionView, setRegionView] = useState<DatasetRegionView | null>(null)
  const shownRegionView =
    regionView !== null && regionView.datasetUrl === loadedDatasetUrl
      ? regionView.view
      : OPENING_REGION_VIEW
  const changeRegionView = useCallback(
    (view: RegionView) => {
      setRegionView({ datasetUrl: loadedDatasetUrl, view })
    },
    [loadedDatasetUrl],
  )
  const regionViewAvailable = platformAdapter.capabilities.transcripts
  const regionViewShown =
    regionViewAvailable &&
    regionViewDatasetUrl !== null &&
    regionViewDatasetUrl === loadedDatasetUrl &&
    roiState.status !== 'idle' &&
    !volumeViewShown &&
    !cellViewShown &&
    !sectionStackShown
  const setVolumeViewOpen = useCallback(
    (open: boolean) => {
      setVolumeViewDatasetUrl(open ? loadedDatasetUrl : null)

      if (open) {
        setCellViewDatasetUrl(null)
        setRegionViewDatasetUrl(null)
      }
    },
    [loadedDatasetUrl, setCellViewDatasetUrl, setRegionViewDatasetUrl],
  )
  const setCellViewOpen = useCallback(
    (open: boolean) => {
      setCellViewDatasetUrl(open ? loadedDatasetUrl : null)

      if (open) {
        setVolumeViewDatasetUrl(null)
        setSectionStackCollectionUrl(null)
        setRegionViewDatasetUrl(null)
      }
    },
    [loadedDatasetUrl, setCellViewDatasetUrl, setRegionViewDatasetUrl],
  )
  const setRegionViewOpen = useCallback(
    (open: boolean) => {
      setRegionViewDatasetUrl(open ? loadedDatasetUrl : null)

      if (open) {
        setVolumeViewDatasetUrl(null)
        setCellViewDatasetUrl(null)
        setSectionStackCollectionUrl(null)
      }
    },
    [loadedDatasetUrl, setCellViewDatasetUrl, setRegionViewDatasetUrl],
  )
  // The view reads its selection's transcripts as Export Transcripts does,
  // and its cells' outlines and nuclei as the 2D view does.
  const regionTranscriptLoaders = useMemo(
    (): RegionTranscriptLoaders => ({
      loadTranscripts: (url, selection, options) =>
        loadPlatformRegionTranscripts(
          platformAdapter,
          { getSpatialDataset, loadRegionTranscripts },
          url,
          selection,
          options,
        ),
      openScan:
        platformAdapter.kind === 'atera'
          ? (url, selection) =>
              openPlatformRegionScan(platformAdapter, getSpatialDataset, url, selection)
          : null,
      loadOutlines: async (url, bbox, options) => {
        const dataset = await getSpatialDataset(url, { signal: options.signal })
        const meta = await dataset.meta()

        return meta.capabilities.cellBoundaries
          ? loadActiveBoundaryElements(url, bbox, options)
          : null
      },
      loadNucleusOutlines: platformAdapter.capabilities.nucleusBoundaries
        ? async (url, bbox, options) =>
            (await loadActiveNucleusBoundaryElements(url, bbox, options)).elements
        : null,
    }),
    [
      getSpatialDataset,
      loadActiveBoundaryElements,
      loadActiveNucleusBoundaryElements,
      loadRegionTranscripts,
      platformAdapter,
    ],
  )
  // The Transcripts section's settings: Atera reads the selected genes, and
  // Xenium too when the Feature filter is on Selected genes.
  const regionViewGenes =
    platformAdapter.kind === 'atera' ||
    effectiveTranscriptFeatureFilterMode === 'selected'
      ? selectedGenes
      : NO_PER_GENE_TRANSCRIPT_GENES
  const regionViewSelection = roiState.status === 'idle' ? null : roiState.selection
  const regionViewCellCount = roiState.status === 'ready' ? roiState.cells.length : null
  const regionViewRequest = useMemo(
    (): RegionReadRequest | null =>
      loadedDatasetUrl === null || regionViewSelection === null
        ? null
        : {
            url: loadedDatasetUrl,
            selection: regionViewSelection,
            pointLimit: transcriptExactPointLimit,
            minQv: transcriptMinQv,
            geneOnly: transcriptGeneOnly,
            featureNames: regionViewGenes,
            boundaryCellLimit,
            selectionCellCount: regionViewCellCount,
          },
    [
      boundaryCellLimit,
      loadedDatasetUrl,
      regionViewCellCount,
      regionViewGenes,
      regionViewSelection,
      transcriptExactPointLimit,
      transcriptGeneOnly,
      transcriptMinQv,
    ],
  )
  // Atera's view offers the selection's most abundant genes while none is
  // selected, as the Selection card's Genes tab ranks them.
  const regionViewGeneRanking = useMemo(
    () => regionGeneRanking(roiGeneStatsState, geneOptions),
    [geneOptions, roiGeneStatsState],
  )
  // Deleting or closing the selection shown closes the view, so a selection
  // drawn later opens in 2D.
  const [regionViewWasShown, setRegionViewWasShown] = useState(false)
  if (regionViewWasShown !== regionViewShown) {
    setRegionViewWasShown(regionViewShown)
    if (!regionViewShown && roiState.status === 'idle') setRegionViewDatasetUrl(null)
  }
  // In the link while shown, and while the dataset the link opened it for
  // loads.
  const shareableRoiView =
    regionViewShown ||
    (regionViewDatasetUrl !== null &&
      regionViewDatasetUrl === datasetUrl &&
      loadState.status !== 'ready')
      ? '3d'
      : undefined
  const shareableCellView = cellViewAvailable ? (cellViewShown ? '3d' : '2d') : undefined
  // In the link while the image can be shown in 3D; while the image opens, a
  // 3D view the link or manifest asked for stays in it.
  const shareableImageView = volumeViewAvailable
    ? volumeViewShown
      ? '3d'
      : '2d'
    : morphologyImage === null &&
        morphologyState.status === 'loading' &&
        volumeViewDatasetUrl !== null &&
        volumeViewDatasetUrl === datasetUrl
      ? '3d'
      : undefined
  // In the link while the image is a stack the 3D view can read at every few
  // planes; while the image opens, the stride the link asked for stays in it.
  const shareableImagePlaneStride =
    morphologyImage !== null
      ? volumeViewAvailable && morphologyImage.loader.volumePlaneStrides === true
        ? shownVolumePlaneStride
        : undefined
      : morphologyState.status === 'loading' &&
          volumePlaneStride !== null &&
          volumePlaneStride.datasetUrl === datasetUrl
        ? volumePlaneStride.stride
        : undefined
  // In the link while the image can be shown in 3D; while the image opens,
  // the Rendering the link or manifest asked for stays in it.
  const shareableImageRendering = volumeViewAvailable
    ? shownVolumeRenderMode
    : morphologyImage === null &&
        morphologyState.status === 'loading' &&
        volumeRenderMode !== null &&
        volumeRenderMode.datasetUrl === datasetUrl
      ? volumeRenderMode.mode
      : undefined
  // A layer naming another image of the open store opens placed by the
  // store's transformations (SpatialData).
  const loadCustomLayerImage = useCallback<CustomMorphologyLayerLoader>(
    (url, options) =>
      loadDatasetImageLayer(url, options, {
        dataset: async () =>
          loadedDatasetUrl === null || datasetPlatform !== 'spatialdata'
            ? null
            : getSpatialDataset(loadedDatasetUrl),
        loadCustomMorphologyLayer,
        onPlaced: (url) => {
          appendDebugEvent(
            `Custom layer ${shortDatasetLabel(url)} placed by the store's transformations`,
          )
        },
      }),
    [
      appendDebugEvent,
      datasetPlatform,
      getSpatialDataset,
      loadCustomMorphologyLayer,
      loadedDatasetUrl,
    ],
  )
  const { handleLoadCustomLayer, handleRemoveCustomLayer } =
    useCustomMorphologyLayerWorkflow({
      callbacks: {
        appendDebugEvent,
        appendFallbackNotice,
      },
      data: {
        customLayers: customMorphologyLayers,
      },
      loaders: { loadCustomMorphologyLayer: loadCustomLayerImage },
      refs: {
        customLayerAbortRef: customMorphologyLayerAbortRef,
        customLayerIdRef: customMorphologyLayerIdRef,
        customLayerRequestIdRef: customMorphologyLayerRequestIdRef,
        loadRequestIdRef: loadRequestId,
      },
      setters: {
        setCustomLayerLoadState: setCustomMorphologyLayerState,
        setCustomLayers: setCustomMorphologyLayers,
        setMorphologyChannelSettings,
      },
    })
  const {
    requestedZPlanes: requestedCustomLayerZPlanes,
    selectCustomLayerZPlane,
    requestedTimePoints: requestedCustomLayerTimePoints,
    selectCustomLayerTimePoint,
  } = useCustomLayerPlaneWorkflow({
    callbacks: { appendDebugEvent },
    data: { customLayers: customMorphologyLayers },
    refs: { loadRequestIdRef: loadRequestId },
    setters: {
      setCustomLayers: setCustomMorphologyLayers,
      setCustomLayerLoadState: setCustomMorphologyLayerState,
    },
  })
  const handleCustomImageLayerOpacityChange = useCallback(
    (imageUrl: string, opacity: number) => {
      setCustomImageLayerOpacities((current) => ({
        ...current,
        [imageUrl]: normalizeLayerOpacity(opacity),
      }))
    },
    [setCustomImageLayerOpacities],
  )
  const handleRemoveCustomImageLayer = useCallback(
    (layerId: string) => {
      const layer = customMorphologyLayers.find((candidate) => candidate.id === layerId)
      handleRemoveCustomLayer(layerId)

      if (layer === undefined) {
        return
      }

      setCustomImageLayerOpacities((current) => {
        const remaining = { ...current }
        delete remaining[layer.image.url]
        return remaining
      })
    },
    [customMorphologyLayers, handleRemoveCustomLayer, setCustomImageLayerOpacities],
  )

  const customImagesStillToOpen = useCustomImagesToOpen({
    request: customImagesToOpen,
    loadedDatasetUrl,
    loadRequestIdRef: loadRequestId,
    loadCustomLayer: handleLoadCustomLayer,
    setLayerOpacity: handleCustomImageLayerOpacityChange,
  })
  // The link lists the layers open, then those still opening, so a link
  // copied while they open names them all.
  const customImageLayersForLink = useMemo(() => {
    const open = customMorphologyLayers.map((layer) => ({
      url: layer.image.url,
      opacity: normalizeLayerOpacity(customImageLayerOpacities[layer.image.url] ?? 1),
      zPlane: customMorphologyLayerLinkZPlane(layer),
      timePoint: customMorphologyLayerLinkTimePoint(layer),
    }))
    const opening = customImagesStillToOpen
      .filter((image) => !open.some((layer) => layer.url === image.url))
      .map((image) => ({
        url: image.url,
        opacity: image.opacity ?? 1,
        zPlane: image.zPlane ?? null,
        timePoint: image.timePoint ?? null,
      }))

    return [...open, ...opening]
  }, [customImageLayerOpacities, customImagesStillToOpen, customMorphologyLayers])
  const customImageUrls = useMemo(
    () => customImageLayersForLink.map((layer) => layer.url),
    [customImageLayersForLink],
  )
  const customImageOpacities = useMemo(() => {
    const opacities = customImageLayersForLink.map((layer) => layer.opacity)

    return opacities.some((opacity) => opacity !== 1) ? opacities : undefined
  }, [customImageLayersForLink])
  // Written only while a layer is off the plane or time point its image
  // opens on.
  const customImageZPlanes = useMemo(() => {
    const planes = customImageLayersForLink.map((layer) => layer.zPlane)

    return planes.some((plane) => plane !== null) ? planes : undefined
  }, [customImageLayersForLink])
  const customImageTimePoints = useMemo(() => {
    const timePoints = customImageLayersForLink.map((layer) => layer.timePoint)

    return timePoints.some((timePoint) => timePoint !== null) ? timePoints : undefined
  }, [customImageLayersForLink])

  // A segmentation the link names opens over the link's image; otherwise one
  // the image's manifest names (plan 25). Each image is offered one once.
  const initialSegmentationLinkRef = useRef(
    initialShareableState.segmentationUrl === undefined
      ? null
      : {
          url: initialShareableState.segmentationUrl,
          format: initialShareableState.segmentationFormat,
          units: initialShareableState.segmentationUnits,
        },
  )
  const segmentationOfferedForRef = useRef<string | null>(null)
  const loadImportedSegmentation = importedSegmentation.load

  useEffect(() => {
    if (
      platformAdapter.kind !== 'image' ||
      loadedDatasetUrl === null ||
      segmentationOfferedForRef.current === loadedDatasetUrl
    ) {
      return
    }

    segmentationOfferedForRef.current = loadedDatasetUrl
    const link = initialSegmentationLinkRef.current
    initialSegmentationLinkRef.current = null
    const initialDatasetUrl = initialShareableState.datasetUrl?.trim()
    const linkApplies =
      link !== null &&
      (initialDatasetUrl === undefined ||
        initialDatasetUrl === '' ||
        initialDatasetUrl === loadedDatasetUrl)
    const source = linkApplies
      ? segmentationSourceFromLink(link)
      : (manifestSegmentationSource(datasetManifestFor(loadedDatasetUrl)) ?? null)

    if (source !== null) {
      loadImportedSegmentation(source)
    } else if (linkApplies) {
      appendDebugEvent(
        segmentationLinkRefusal(link) ??
          `Segmentation skipped: the format of ${link.url} cannot be told from its name.`,
        { coalesceKey: 'segmentation' },
      )
    }
  }, [
    appendDebugEvent,
    initialShareableState.datasetUrl,
    loadImportedSegmentation,
    loadedDatasetUrl,
    platformAdapter.kind,
  ])

  const datasetLifecycle = useDatasetLifecycle({
    callbacks: {
      appendDebugEvent,
      appendFallbackNotice,
      onBeforeDatasetLoad: handleBeforeDatasetLoad,
      onDatasetIsCollection: handleDatasetIsCollection,
      queueAutoContrast,
      recordTelemetry,
    },
    controls: {
      isDatasetLoaded: loadState.status === 'ready',
      isDatasetLoading: loadState.status === 'loading',
      // A link naming a dataset and its collection loads the dataset once the
      // collection is read, so the image the collection pairs with it shows.
      initialDatasetLoadHeld: datasetCollection.state.status === 'loading',
    },
    initialState: {
      initialShareableState,
    },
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
      analysisEmbeddingRequestIdRef: analysisEmbeddingRequestId,
      autoContrastChannelIdsRef,
      boundaryAbortRef,
      boundaryRequestIdRef: boundaryRequestId,
      boundaryViewportKeyRef,
      nucleusBoundaryAbortRef,
      nucleusBoundaryRequestIdRef: nucleusBoundaryRequestId,
      nucleusBoundaryViewportKeyRef,
      cellDetailAbortRef,
      cellDetailRequestIdRef: cellDetailRequestId,
      cellFeatureMatrixCapabilityKeyRef,
      cellTranscriptDistributionAbortRef,
      cellTranscriptDistributionRequestIdRef: cellTranscriptDistributionRequestId,
      customMorphologyLayerAbortRef,
      customMorphologyLayerRequestIdRef,
      datasetAbortRef,
      datasetWarmupAbortRef,
      diagnosticsAbortRef,
      didApplyInitialDatasetUrlRef,
      geneExpressionAbortRef,
      geneExpressionRequestIdRef: geneExpressionRequestId,
      geneExpressionViewportKeyRef,
      initialShareableStateRef,
      initialSharedRoiSelectionRef,
      initialShouldLoadMorphologyRef,
      lastViewportDetailRef,
      loadRequestIdRef: loadRequestId,
      magicLensAbortRef,
      magicLensDebounceRef,
      magicLensLastDetailRef,
      magicLensLastQueryKeyRef,
      magicLensRequestIdRef: magicLensRequestId,
      roiAbortRef,
      roiGeneViewportWarmupAbortRef,
      roiGeneViewportWarmupKeyRef,
      roiGeneViewportWarmupTimeoutRef,
      roiRequestIdRef: roiRequestId,
      roiTranscriptExportAbortRef,
      roiTranscriptExportRequestIdRef: roiTranscriptExportRequestId,
      startDatasetLoadRef,
      transcriptAbortRef,
      transcriptCapabilityAbortRef,
      transcriptCapabilityRequestIdRef: transcriptCapabilityRequestId,
      transcriptRequestIdRef: transcriptRequestId,
      transcriptViewportKeyRef,
      visiumHdBinRequestIdRef: visiumHdBinRequestId,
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
      setVolumeRenderMode,
      setRegionView,
      setCellViewDatasetUrl,
      setRegionViewDatasetUrl,
      setImageLayerOpacity,
      setShowTranscriptOverlay,
      setProvisionalContrast,
      setDatasetAbout,
      setDatasetManifestDefaults,
      setCustomImagesToOpen,
      setManifestOpening: handleManifestOpening,
      setAutoContrastChannelIds,
      setBoundaryElements,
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
      setNucleusBoundaryElements,
      setNucleusBoundaryState,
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
  })
  const { cancelDatasetLoad, closeDataset, handleDatasetSubmit, openDatasetReader } =
    datasetLifecycle
  const keepViewForViewChange = useCallback(
    (url: string) => {
      const view = linkedViewChannel.getView()
      viewChangeViewRef.current =
        view === null
          ? null
          : {
              url,
              view: { target: [view.target[0], view.target[1], 0], zoom: view.zoom },
            }
    },
    [linkedViewChannel],
  )
  // Measuring the image's outlines into cells opens its cells view (34-D1,
  // D8); the image and its outlines stay until it is ready.
  const handleMeasureCells = useCallback(
    (view: SegmentedImageView) => {
      const url = loadedDatasetUrl

      if (url === null) return

      setImageCellsState(imageCellsMeasuring(url, view))
      keepViewForViewChange(url)
      appendDebugEvent(
        `Measuring cells: ${segmentationDisplayName(view.segmentation)}${
          view.level === undefined ? '' : ` at level ${view.level.toString()}`
        }`,
      )
      void startDatasetLoadRef.current?.(url, shouldLoadMorphology, {
        shareableState: { ...parseShareableState(window.location.hash), datasetUrl: url },
        imageCellsView: view,
        restoreControl: () => {
          setImageCellsState(IDLE_IMAGE_CELLS_STATE)
        },
      })
    },
    [appendDebugEvent, keepViewForViewChange, loadedDatasetUrl, shouldLoadMorphology],
  )
  // Back to the image alone, whose segmentation is read again.
  const reopenSegmentationRef = useRef<SegmentationSource | null>(null)
  const handleImageCellsOff = useCallback(() => {
    if (imageCellsState.status !== 'ready') return

    const { url, view } = imageCellsState
    reopenSegmentationRef.current = view.segmentation
    keepViewForViewChange(url)
    appendDebugEvent('Image only: cells dropped')
    void startDatasetLoadRef.current?.(url, shouldLoadMorphology, {
      shareableState: { ...parseShareableState(window.location.hash), datasetUrl: url },
      imageCellsView: null,
      restoreControl: () => {
        reopenSegmentationRef.current = null
      },
    })
  }, [appendDebugEvent, imageCellsState, keepViewForViewChange, shouldLoadMorphology])

  useEffect(() => {
    const source = reopenSegmentationRef.current

    if (
      source === null ||
      platformAdapter.kind !== 'image' ||
      loadedDatasetUrl === null
    ) {
      return
    }

    reopenSegmentationRef.current = null
    importedSegmentation.load(source)
  }, [importedSegmentation, loadedDatasetUrl, platformAdapter.kind])

  // A link's `cells=` measures its segmentation once the image has read it
  // (34-D9).
  const [linkCellsLevel, setLinkCellsLevel] = useState<number | null>(
    initialShareableState.segmentationCellsLevel ?? null,
  )
  const linkSegmentationUrl = initialShareableState.segmentationUrl
  const linkCellsLevelForView =
    linkCellsLevel !== null &&
    loadedDatasetUrl !== null &&
    loadedDatasetUrl === initialShareableState.datasetUrl?.trim() &&
    importedSegmentation.segmentation?.source.url === linkSegmentationUrl
      ? linkCellsLevel
      : null
  const handleLinkCellsLevelUsed = useCallback(() => {
    setLinkCellsLevel(null)
  }, [])
  // Each dataset that opens goes first in Recent, with the reader it was
  // opened with.
  useEffect(() => {
    if (loadedDatasetUrl === null || loadedDatasetName === null) return
    addRecentDataset({
      url: loadedDatasetUrl,
      name: loadedDatasetName,
      platform: platformAdapter.kind,
      ...(openDatasetReader === null ? {} : { reader: openDatasetReader }),
    })
  }, [
    addRecentDataset,
    loadedDatasetName,
    loadedDatasetUrl,
    openDatasetReader,
    platformAdapter.kind,
  ])
  // Cancel in the loading list (15.3-D). ViewerCore gets one stable
  // callback, so deck.gl never sees a new prop; it calls the latest
  // handlers, and only for a task still in the list.
  const cancelLoadingTaskRef = useRef<(id: string) => void>(() => undefined)
  useEffect(() => {
    const cancelTask: Record<CancellableLoadingTaskId, () => void> = {
      dataset: cancelDatasetLoad,
      'dataset-diagnostics': handleCancelDatasetDiagnostics,
      'transcript-overlay': cancelTranscriptLoad,
      'magic-lens': handleCancelMagicLens,
      embeddings: handleCancelAnalysisEmbeddings,
      'cell-details': cancelCellDetails,
      'cell-transcripts': cancelCellDetails,
      'roi-cells': handleCancelRoiCells,
      'roi-genes': handleCancelRoiGenes,
      screenshot: () => {
        screenshotRunner.cancel()
      },
      'cell-measurement': cancelDatasetLoad,
    }

    cancelLoadingTaskRef.current = (id) => {
      if (
        isCancellableLoadingTaskId(id) &&
        loadingTasks.some((task) => task.id === id && task.cancellable === true)
      ) {
        cancelTask[id]()
      }
    }
  })
  const handleCancelLoadingTask = useCallback((id: string) => {
    cancelLoadingTaskRef.current(id)
  }, [])

  const handleSpatialDataSelectionChange = useCallback(
    (selection: SpatialDataSelection) => {
      // The open dataset, not the address box, which may hold a failed one.
      const viewUrl = loadedDatasetUrl ?? datasetUrl
      const shownSelection = spatialDataSelectionFor(viewUrl)
      setSpatialDataControlState((state) => spatialDataControlLoading(state, selection))
      appendDebugEvent(
        `SpatialData view change: ${[
          selection.table === undefined ? null : `table ${selection.table}`,
          selection.coordinateSystem === undefined
            ? null
            : `coordinate system ${selection.coordinateSystem}`,
          selection.image === undefined ? null : `image ${selection.image}`,
          selection.cellShapes === undefined
            ? null
            : `cells from shapes ${selection.cellShapes}`,
          selection.micrometersPerUnit === undefined
            ? 'estimated units'
            : `${selection.micrometersPerUnit.toString()} µm per unit`,
        ]
          .filter((part) => part !== null)
          .join(', ')}`,
      )
      void startDatasetLoadRef.current?.(viewUrl, shouldLoadMorphology, {
        spatialDataSelection: selection,
        restoreControl: () => {
          setSpatialDataControlState((state) =>
            spatialDataControlRestored(state, shownSelection),
          )
        },
      })
    },
    [
      appendDebugEvent,
      datasetUrl,
      loadedDatasetUrl,
      setSpatialDataControlState,
      shouldLoadMorphology,
    ],
  )
  const { handleVisiumImageChange, handleVisiumViewChange } = useVisiumControlsWorkflow({
    appendDebugEvent,
    datasetUrl: loadState.status === 'idle' ? null : loadState.url,
    getSpatialDataset,
    setFlatMorphologyImage,
    setMorphologyState,
    setVisiumControlState,
    shouldLoadMorphology,
    startDatasetLoadRef,
    visiumControlState,
  })
  const { handleMerscopeImageChange } = useMerscopeImageWorkflow({
    appendDebugEvent,
    datasetUrl: loadState.status === 'idle' ? null : loadState.url,
    merscopeImageState,
    setMerscopeImageState,
    shouldLoadMorphology,
    startDatasetLoadRef,
  })
  const { handleAteraImageChange } = useAteraImageWorkflow({
    appendDebugEvent,
    ateraImageState,
    datasetUrl: loadState.status === 'idle' ? null : loadState.url,
    setAteraImageState,
    startDatasetLoadRef,
  })
  const { handleVisiumHdBinSizeChange } = useVisiumHdBinWorkflow({
    callbacks: {
      appendDebugEvent,
      onBeforeBinSizeChange: handleBeforeVisiumHdBinSizeChange,
      onFallback: appendFallbackNotice,
    },
    controls: {
      currentViewportDetail,
      shouldLoadMorphology,
      visiumHdControlState,
    },
    data: {
      flatMorphologyImage,
      loadedDatasetUrl,
    },
    loaders: {
      getSpatialDataset,
    },
    refs: {
      geneExpressionAbortRef,
      geneExpressionRequestIdRef: geneExpressionRequestId,
      geneExpressionViewportKeyRef,
      visiumHdBinRequestIdRef: visiumHdBinRequestId,
    },
    setters: {
      setFlatMorphologyImage,
      setGeneExpressionBatch,
      setGeneExpressionScaleDomain,
      setGeneExpressionState,
      setGenePanelState,
      setLoadState,
      setMorphologyState,
      setSelectedGridCell,
      setSpatialGridCells,
      setVisiumHdControlState,
    },
  })

  useVisiumHdGridLodWorkflow({
    callbacks: { appendDebugEvent },
    controls: { visiumHdControlState },
    data: {
      currentViewportDetail,
      loadedDatasetUrl,
      spatialGridCells,
    },
    loaders: { getSpatialDataset },
    refs: { visiumHdBinRequestIdRef: visiumHdBinRequestId },
    setters: {
      setLoadState,
      setSpatialGridCells,
      setVisiumHdControlState,
    },
  })

  // The loaded annotation set for the link. Until one loads, a link for its
  // own dataset keeps the sets it was opened with; once the dataset's sets
  // are listed and none of them matches, or another dataset loads, it drops
  // them. Memoised so the link is not rescheduled on every render.
  const loadedAnnotationGroupId =
    annotationState.status === 'ready' ? annotationState.groupId : undefined
  const [linkAnnotationGroupIds, setLinkAnnotationGroupIds] = useState(
    initialShareableState.annotationGroupIds ?? null,
  )
  if (
    linkAnnotationGroupIds !== null &&
    loadedDatasetUrl !== null &&
    (loadedDatasetUrl !== initialShareableState.datasetUrl?.trim() ||
      (annotationState.status === 'ready' && annotationState.url === loadedDatasetUrl) ||
      (annotationGroupState.status === 'ready' &&
        annotationGroupState.url === loadedDatasetUrl &&
        linkAnnotationGroupId(linkAnnotationGroupIds, annotationGroupState.groups) ===
          undefined))
  ) {
    setLinkAnnotationGroupIds(null)
  }
  const sharedAnnotationGroupIds = useMemo(
    () =>
      loadedAnnotationGroupId === undefined
        ? (linkAnnotationGroupIds ?? undefined)
        : [loadedAnnotationGroupId],
    [linkAnnotationGroupIds, loadedAnnotationGroupId],
  )
  // Hidden classes and sets: until the link's set loads, the link keeps the
  // ones it was opened with, as it keeps its sets.
  // A set with most classes hidden is written by the classes shown.
  const compactedHiddenAnnotationIds = useMemo(
    () =>
      compactHiddenAnnotationIds(
        annotationState.status === 'ready' ? annotationState.annotations : [],
        hiddenAnnotationIds,
      ),
    [annotationState, hiddenAnnotationIds],
  )
  const linkHiddenClassesPending =
    linkAnnotationGroupIds !== null &&
    (initialShareableState.hiddenAnnotationIds !== undefined ||
      initialShareableState.shownAnnotationIds !== undefined)
  const sharedHiddenAnnotationIds = linkHiddenClassesPending
    ? (initialShareableState.hiddenAnnotationIds ?? [])
    : compactedHiddenAnnotationIds.hidden
  const sharedShownAnnotationIds = linkHiddenClassesPending
    ? (initialShareableState.shownAnnotationIds ?? [])
    : compactedHiddenAnnotationIds.shown
  const sharedHiddenAnnotationSetIds =
    linkAnnotationGroupIds === null
      ? hiddenAnnotationSetIds
      : (initialShareableState.hiddenAnnotationSetIds ?? hiddenAnnotationSetIds)
  // Class colours: those changed from the ones the set's classes open with,
  // and until the link's set loads, the link's own.
  const linkClassColorsPending =
    linkAnnotationGroupIds !== null &&
    initialShareableState.annotationColors !== undefined
  const sharedAnnotationColors = useMemo(
    () =>
      linkClassColorsPending
        ? initialShareableState.annotationColors
        : changedAnnotationColors(
            annotationState.status === 'ready' ? annotationState.annotations : [],
            annotationColors,
          ),
    [
      annotationColors,
      annotationState,
      initialShareableState.annotationColors,
      linkClassColorsPending,
    ],
  )
  const sharedPanels = useMemo(
    () => panelsForLink(shellPanels, defaultPanelIds, shellPanelAvailability),
    [defaultPanelIds, shellPanelAvailability, shellPanels],
  )
  const sharedHiddenLayers = useMemo(
    () => hiddenLayersForLink(layerVisibility),
    [layerVisibility],
  )
  // A link's `card=` selects that cell, bin or boundary once it is loaded
  // for the link's dataset. Another selection, or another dataset, drops it.
  const linkedCardRef = useRef(cardFromLink(initialShareableState))
  useEffect(() => {
    const card = linkedCardRef.current
    if (card === null || loadedDatasetUrl === null) return

    if (
      loadedDatasetUrl !== initialShareableState.datasetUrl?.trim() ||
      selectedCell !== null ||
      selectedGridCell !== null ||
      selectedBoundaryCell !== null
    ) {
      linkedCardRef.current = null
      return
    }

    if (card.kind === 'cell') {
      if (overviewCells.length === 0) return
      linkedCardRef.current = null
      const cell = overviewCells.find((candidate) => candidate.id === card.id)
      if (cell !== undefined) handleViewerCellClick(cell)
      return
    }

    // Bins and boundaries load with the view, which the link also restores.
    if (card.kind === 'bin') {
      const bin = gridCellById(spatialGridCells, card.id)
      if (bin === undefined) return
      linkedCardRef.current = null
      handleViewerGridCellClick(bin)
      return
    }

    const boundary = drawnBoundaryById.get(card.id)
    if (boundary === undefined) return
    linkedCardRef.current = null
    handleViewerCellBoundaryClick(boundary)
  }, [
    drawnBoundaryById,
    handleViewerCellBoundaryClick,
    handleViewerCellClick,
    handleViewerGridCellClick,
    initialShareableState.datasetUrl,
    loadedDatasetUrl,
    overviewCells,
    selectedBoundaryCell,
    selectedCell,
    selectedGridCell,
    spatialGridCells,
  ])
  // After the link's dataset opens, the link keeps its card and ROI until they
  // are applied: a bin or outline once it loads in view, the ROI once ROI
  // queries can run (after dataset preparation). Another selection, or
  // another dataset, drops them, as linkedCardRef and useSelectionList do.
  const linkDatasetLoaded =
    loadedDatasetUrl === null
      ? null
      : loadedDatasetUrl === initialShareableState.datasetUrl?.trim()
  const [linkCardPending, setLinkCardPending] = useState(
    () => cardFromLink(initialShareableState) !== null,
  )
  if (
    linkCardPending &&
    (selectedCell !== null ||
      selectedGridCell !== null ||
      selectedBoundaryCell !== null ||
      linkDatasetLoaded === false ||
      (linkDatasetLoaded === true &&
        cardFromLink(initialShareableState)?.kind === 'cell' &&
        overviewCells.length > 0))
  ) {
    setLinkCardPending(false)
  }
  const [linkRoiPending, setLinkRoiPending] = useState(
    () => initialShareableState.roiSelection !== undefined,
  )
  // The link's shapes are read once the dataset it names is ready, in the
  // frame the load set (a load clears the shapes of the one before), and the
  // link keeps them until then. Another dataset opening drops them, and so
  // does a link that names none. Once read, the link still keeps its own
  // value until the shapes link has one for the shapes now (compressing them
  // again takes a moment), so the address and Copy Link never drop it in
  // between. Shapes changed after that are left out while theirs is made.
  const shapesLink = useShapesLink(geometricAnnotations)
  const [linkShapesPending, setLinkShapesPending] = useState(
    () => initialShareableState.shapes !== undefined && linkNamesDataset,
  )
  if (linkShapesPending && linkDatasetLoaded === false) {
    setLinkShapesPending(false)
  }
  const [linkShapesHeld, setLinkShapesHeld] = useState(false)
  if (linkShapesHeld && !shapesLink.pending) {
    setLinkShapesHeld(false)
  }
  const linkShapes = initialShareableState.shapes
  const linkShapesReady = linkDatasetLoaded === true && loadState.status === 'ready'
  useEffect(() => {
    if (!linkShapesPending || linkShapes === undefined || !linkShapesReady) return

    let cancelled = false
    void decodeShapesLink(linkShapes).then(({ shapes, message }) => {
      if (cancelled) return

      setLinkShapesPending(false)
      setLinkShapesHeld(true)
      setGeometricAnnotations((current) => [...shapes, ...current])
      setGeometricAnnotationImportMessage(message)
      appendDebugEvent(
        message === null
          ? `Shapes from the link: ${shapes.length.toLocaleString()}`
          : `Shapes from the link: ${shapes.length.toLocaleString()}. ${message.text}`,
      )
    })

    return () => {
      cancelled = true
    }
  }, [
    appendDebugEvent,
    linkShapes,
    linkShapesPending,
    linkShapesReady,
    setGeometricAnnotationImportMessage,
    setGeometricAnnotations,
  ])
  // While a collection opened in place is read and its first dataset opens,
  // the address keeps the link written for it, as it does for a link's
  // dataset: the state shown is still the one it replaces.
  const collectionOpening =
    collectionOpened !== null &&
    datasetCollection.state.status !== 'idle' &&
    datasetCollection.state.url === collectionOpened.url &&
    (datasetCollection.state.status === 'loading' ||
      (datasetCollection.state.status === 'ready' && isLoading))
  // Saved selections (15.4-A): drawing adds one, and the Selection card
  // shows the active one. They belong to the dataset and its frame: the
  // Visium library, or the SpatialData coordinate system and scale.
  const selectionList = useSelectionList({
    datasetKey: selectionDatasetKey(loadedDatasetUrl, {
      ...(visiumControlState.status === 'idle'
        ? {}
        : { visiumLibrary: visiumControlState.summary.libraryId }),
      ...(spatialDataControlState.status === 'idle'
        ? {}
        : {
            spatialDataFrame: `${spatialDataControlState.coordinateSystem}@${spatialDataControlState.units.micrometersPerUnit}`,
          }),
    }),
    enabled: platformAdapter.kind !== 'image',
    canRun: canDrawRoi,
    activeSelection: activeRoiSelection,
    initialSharedSelectionRef: initialSharedRoiSelectionRef,
    runSelection: isVisiumHdDataset ? handleVisiumHdRoiComplete : handleRoiComplete,
    clearActiveSelection: handleClearActiveRoi,
    setRoiName,
    offerUndo,
    appendDebugEvent,
    zoomToBbox,
    drawing: roiMode !== 'idle',
    setDrawMode: handleRoiModeChange,
  })
  const segmentRegionChannelIds = useMemo(
    () =>
      new Set(
        morphologyChannelSettings
          .filter((setting) => setting.enabled)
          .map((setting) => setting.id),
      ),
    [morphologyChannelSettings],
  )
  // A region is the view, a selection (newest first) or a GeoJSON shape;
  // images draw shapes rather than selections.
  const segmentRegionShapes = useMemo(
    () => [
      ...[...selectionsAsGeometricAnnotations(selectionList.selections)].reverse(),
      ...geometricAnnotations,
    ],
    [geometricAnnotations, selectionList.selections],
  )
  // A Xenium or Atera run's cells and nuclei, to match a preview of its image
  // with (plan 45, D21).
  const runSegmentation = useRunSegmentation({
    datasetUrl:
      platformAdapter.capabilities.segmentRegion &&
      !platformAdapter.capabilities.segmentationImport &&
      loadState.status === 'ready'
        ? loadState.url
        : null,
    nuclei: nucleusBoundaryControlsVisibleFor(
      platformAdapter,
      spatialDataControlState.status === 'idle'
        ? undefined
        : spatialDataControlState.nuclei,
      nucleusSegmentation,
    ),
    limit: boundaryCellLimit,
    cells: overviewCells,
    loadCells: loadActiveBoundaryElements,
    loadNuclei: loadActiveNucleusBoundaryElements,
  })
  const segmentRegion = useSegmentRegion({
    image: platformAdapter.capabilities.segmentRegion ? morphologyImage : null,
    enabledChannelIds: segmentRegionChannelIds,
    shapes: segmentRegionShapes,
    viewport: currentViewportDetail?.bbox ?? null,
    hasImportedSegmentation: importedSegmentation.state.status !== 'idle',
    onUseAsSegmentation: platformAdapter.capabilities.segmentationImport
      ? importedSegmentation.load
      : null,
    runSegmentation,
    createSegmenter: createCellposeSegmenter,
    unsupportedReason: cellposeUnsupportedReason,
    createStardistSegmenter,
    appendDebugEvent,
    linkSettings: linkedSegmentSettings,
  })
  const currentShareUrl = useShareableUrlHash({
    linkOpening: linkOpeningStage !== 'done' || collectionOpening,
    collectionOpened,
    dataset: {
      annotationUrl: linkedAnnotationUrl ?? '',
      customImageOpacities,
      customImageUrls,
      customImageZPlanes,
      customImageTimePoints,
      segmentation:
        platformAdapter.kind === 'image-cells' && imageCellsState.status === 'ready'
          ? withCellsLevel(
              segmentationLinkFor(imageCellsState.view.segmentation),
              imageCellsState.summary.level,
            )
          : segmentationLinkFor(
              importedSegmentation.state.status === 'idle'
                ? null
                : importedSegmentation.state.source,
            ),
      ...(datasetCollection.state.status === 'idle'
        ? {}
        : {
            collectionUrl: datasetCollection.state.url,
            collectionView: collectionViewForLink(collectionView),
            collectionOrder: collectionOrderForLink(collectionOrder),
            collectionContrast: collectionContrastForLink(collectionContrast),
            collectionPreviewSize: collectionPreviewSizeForLink(collectionPreviewSize),
            sectionView: linkSectionView,
            // Until the stack is shown, the link's view, as sectionView=.
            ...(linkSectionView === undefined
              ? {}
              : sectionStackShown
                ? stackViewLink(stackView)
                : {
                    sectionCamera: initialShareableState.sectionCamera,
                    sectionDepth: initialShareableState.sectionDepth,
                    sectionRange: initialShareableState.sectionRange,
                  }),
          }),
      // The panels beside the main view: sections of the collection, or the
      // open dataset's image again, with or without one.
      compareUrls: linkCompareUrls,
      compareLinks: linkCompareLinks,
      compareImages: linkCompareImages,
      compareChannels: linkCompareChannels,
      compareBoundaries: linkCompareBoundaries,
      compareNuclei: linkCompareNuclei,
      compareTranscripts: linkCompareTranscripts,
      comparePlanes: linkComparePlanes,
      compareAnnotationSets: linkCompareAnnotationSets,
      compareTools: linkCompareTools,
      compareRois: linkCompareRois,
      // The loaded dataset, not the address box: until a load finishes the
      // link keeps the dataset it was opened with (15.1-L), and its reader.
      datasetUrl: loadedDatasetUrl ?? initialShareableState.datasetUrl ?? '',
      datasetReader:
        loadedDatasetUrl === null
          ? (parseDatasetReader(initialShareableState.datasetReader) ?? undefined)
          : (openDatasetReader ?? undefined),
      // A value equal to the manifest's default is left out; one the user set
      // back to the app default is kept, so the manifest does not replace it.
      datasetDefaults: datasetManifestDefaults,
      annotationGroupIds: sharedAnnotationGroupIds,
      // Until the link's are read, and compressed again, the link keeps the
      // shapes it was opened with.
      shapes: linkShapesPending || linkShapesHeld ? linkShapes : shapesLink.value,
      annotationColors: sharedAnnotationColors,
      hiddenAnnotationIds: sharedHiddenAnnotationIds,
      shownAnnotationIds: sharedShownAnnotationIds,
      hiddenAnnotationSetIds: sharedHiddenAnnotationSetIds,
      spatialDataSelection: spatialDataSelectionToShareable(spatialDataControlState),
      visiumSelection: visiumSelectionToShareable(visiumControlState),
      merscopeSelection: merscopeImageSelectionToShareable(merscopeImageState),
      ateraSelection: ateraImageSelectionToShareable(ateraImageState),
    },
    genes: {
      geneExpressionColorScale,
      geneExpressionDetailMode,
      geneExpressionScaleRange: formatGeneScaleRange(geneExpressionScaleRange),
      geneExpressionScoreMode,
      geneSets: formatGeneSetsLink(savedGeneSets),
      geneSetColors: formatGeneSetColorsLink(savedGeneSets, transcriptGeneSetColors),
      ...(expressionMatrix === DEFAULT_EXPRESSION_MATRIX ? {} : { expressionMatrix }),
      selectedGenes,
    },
    layers: {
      boundaryCellLimit,
      deviceBoundaryCellLimit: performanceBudget.boundaryCellLimit,
      simplifyOutlines,
      cellBoundaryOpacity,
      cellFillOpacity,
      cellPointScale,
      cellMetadataTrackId:
        observationColorMode === 'metadata'
          ? (selectedCellMetadataTrack?.id ?? null)
          : null,
      coordinateUnit,
      imageOpacity: imageLayerOpacity,
      measurementUnit,
      morphologyEnabledChannelIds: shareableMorphologyEnabledChannelIds,
      morphologyChannelColors: shareableMorphologyChannelColors,
      channelSets: formatChannelSetsLink(savedChannelSets),
      segment: segmentRegion.link ?? undefined,
      morphologyZPlane: shareableMorphologyZPlane,
      morphologyTimePoint: shareableMorphologyTimePoint,
      morphologyPosition: shareableMorphologyPosition,
      imageView: shareableImageView,
      // While the selection's 3D view is shown; while it opens, the link's.
      ...(shareableRoiView !== '3d'
        ? {}
        : regionViewShown
          ? regionViewLink(shownRegionView)
          : {
              roiCamera: initialShareableState.roiCamera,
              roi3d: initialShareableState.roi3d,
            }),
      // While the 3D view is shown; while the image opens, the link's.
      imageCamera:
        shareableImageView !== '3d'
          ? undefined
          : volumeViewShown
            ? shownVolumeCamera === null
              ? undefined
              : orbitCameraLink(shownVolumeCamera)
            : initialShareableState.imageCamera,
      imagePlaneStride: shareableImagePlaneStride,
      imageRendering: shareableImageRendering,
      cellView: shareableCellView,
      roiView: shareableRoiView,
      provisionalContrast,
      observationColorMode,
      shouldLoadMorphology,
      showCellBoundaries,
      showNucleusBoundaries,
      showHoverTooltips,
      showMinimap,
      showAxes,
      showLegend,
      showNavigation,
      showScaleBar,
    },
    magicLens: {
      magicLensRadiusMicrometers,
      magicLensScope,
    },
    transcripts: {
      showTranscriptOverlay,
      transcriptDensityColorScale,
      transcriptDetailMode,
      transcriptExactPointLimit,
      // The chosen filter, not the one in effect: with no genes selected the
      // filter shows All features, but the link should still say Selected
      // genes (the default, so left out) and apply it once genes are chosen.
      transcriptFeatureFilterMode,
      transcriptGeneOnly,
      transcriptMinQv,
      transcriptOpacity,
      transcriptPointColorMode,
      transcriptPointSize,
    },
    view: {
      activeRoiSelection:
        activeRoiSelection ??
        (linkRoiPending ? (initialShareableState.roiSelection ?? null) : null),
      shareableViewState,
      panels: sharedPanels,
      card:
        cardForLink({
          cellId: selectedCell?.id,
          binId: selectedGridCell?.id,
          boundaryId: selectedBoundaryCell?.id,
        }) ?? (linkCardPending ? initialShareableState.card : undefined),
      tool: activeTool,
      plot: plotKind,
      neighbourhood:
        plotKind === 'neighbourhood'
          ? neighbourhoodSettingsLink(neighbourhoodSettings)
          : undefined,
      plotGroupBy: plotGroupBy ?? undefined,
      query: formatCellQueryLink(queryConditions),
      hiddenLayers: sharedHiddenLayers,
    },
  })

  const restoreAnnotationSnapshot = useCallback(
    (snapshot: AnnotationSnapshot) => {
      setAnnotationState(snapshot.annotationState)
      setAnnotationColors(snapshot.annotationColors)
      setHiddenAnnotationIds(snapshot.hiddenAnnotationIds)
      setHiddenAnnotationSetIds(snapshot.hiddenAnnotationSetIds)
      setCellMetadataTracks(snapshot.cellMetadataTracks)
      setSelectedCellMetadataTrackId(snapshot.selectedCellMetadataTrackId)
      setObservationColorMode(snapshot.observationColorMode)
    },
    [
      setAnnotationColors,
      setAnnotationState,
      setCellMetadataTracks,
      setHiddenAnnotationIds,
      setHiddenAnnotationSetIds,
      setObservationColorMode,
      setSelectedCellMetadataTrackId,
    ],
  )
  // The link's ROI is applied once it is in the list (as "Shared ROI", or as
  // the saved selection with its outline), which a drawn one also ends.
  // Image datasets take no selections.
  if (
    linkRoiPending &&
    (selectionList.selections.length > 0 ||
      linkDatasetLoaded === false ||
      (linkDatasetLoaded === true && platformAdapter.kind === 'image'))
  ) {
    setLinkRoiPending(false)
  }
  const viewerSelectionOutlines = useMemo(
    () =>
      selectionOutlines(
        selectionList.selections,
        selectionList.activeId,
        layerVisibility.annotations,
      ),
    [layerVisibility.annotations, selectionList.activeId, selectionList.selections],
  )
  const {
    activeId: activeSelectionId,
    onDelete: deleteSelection,
    onRename: renameSelection,
    onRedraw: redrawSelection,
    onReshape: reshapeSelection,
    redrawId: redrawSelectionId,
  } = selectionList
  const handleSelectionNameChange = useCallback(
    (name: string) => {
      if (activeSelectionId === null) setRoiName(name)
      else renameSelection(activeSelectionId, name)
    },
    [activeSelectionId, renameSelection, setRoiName],
  )
  const deleteActiveSelection = useCallback(() => {
    if (activeSelectionId !== null) deleteSelection(activeSelectionId)
  }, [activeSelectionId, deleteSelection])
  // The card's selection, moved or resized with its handles, or redrawn.
  const handleRoiEdit = useCallback(
    (selection: RoiSelection, edit: RoiEdit) => {
      if (activeSelectionId === null) return
      reshapeSelection(
        activeSelectionId,
        selection,
        edit === 'move' ? 'moved' : 'resized',
      )
    },
    [activeSelectionId, reshapeSelection],
  )
  const activeSelectionRedraw = useMemo(
    () =>
      activeSelectionId === null
        ? null
        : {
            pressed: redrawSelectionId === activeSelectionId,
            onRedraw: () => {
              redrawSelection(activeSelectionId)
            },
          },
    [activeSelectionId, redrawSelection, redrawSelectionId],
  )
  const viewerRoiRedraw = useMemo<ViewerRoiRedraw | null>(() => {
    const saved = selectionList.selections.find(
      (selection) => selection.id === redrawSelectionId,
    )
    return saved === undefined
      ? null
      : { name: selectionDisplayName(saved), color: saved.color }
  }, [redrawSelectionId, selectionList.selections])
  // Removals that offer Undo (15.3-C).
  const undoable = useUndoableRemovals({
    offerUndo,
    appendDebugEvent,
    annotations: {
      annotationState,
      annotationColors,
      hiddenAnnotationIds,
      hiddenAnnotationSetIds,
      cellMetadataTracks,
      selectedCellMetadataTrackId,
      observationColorMode,
      restore: restoreAnnotationSnapshot,
      onRemove: handleRemoveAnnotation,
      onRemoveTrack: handleRemoveCellMetadataTrack,
      onClear: handleClearAnnotations,
    },
    shapes: {
      shapes: geometricAnnotations,
      restore: setGeometricAnnotations,
      onRemove: handleRemoveGeometricAnnotation,
      onClear: handleClearGeometricAnnotations,
    },
  })

  // A failed label import keeps the labels, so its error is listed apart.
  const issueErrors = useMemo(
    () =>
      annotationImportError === null
        ? activeErrors
        : [...activeErrors, annotationImportError],
    [activeErrors, annotationImportError],
  )

  // The section models (plan 15.2-A): the layer panel, info
  // drawer and top bar take these instead of separate props.
  const datasetInfo = useDatasetInfoModel({
    activeErrors: issueErrors,
    appendDebugEvent,
    boundaryCellLimit,
    cellFeatureMatrixCapabilityState,
    datasetAbout,
    collectionAbout: readyCollectionAbout,
    datasetImageLoader: morphologyImage?.loader ?? null,
    datasetFactsInput:
      loadState.status === 'ready'
        ? {
            platform: platformAdapter.kind,
            url: loadState.url,
            elementNoun: platformAdapter.labels.embeddingElementPlural,
            elementCount: loadState.cellCount,
            geneCount:
              genePanelState.status === 'ready' ? genePanelState.genes.length : null,
            channelCount: morphologyImage?.channelLoaders.length ?? 0,
            zPlaneCount: morphologyImage?.zStack?.sizeZ ?? 1,
            timePointCount: morphologyImage?.timeSeries?.sizeT ?? 1,
            positionCount: morphologyImage?.positions?.sizeP ?? 1,
            ...(morphologyImage?.positions?.noun === undefined
              ? {}
              : { positionPlural: morphologyImage.positions.noun.plural }),
            imageLoading: morphologyState.status === 'loading',
            hasFlatImage: flatMorphologyImage !== null,
            imageSize: datasetImageSize(
              morphologyImage?.loader ?? null,
              flatMorphologyImage,
            ),
            micrometersPerPixel: viewerMicrometersPerPixel,
          }
        : null,
    datasetUrl,
    datasetReader,
    debugLog,
    debugMode,
    diagnosticsState,
    fallbackNotices,
    handleBrowseStructure: storeStructure.browse,
    handleBrowseFolder: storeStructure.browseFolder,
    handleBrowseLocalFile: storeStructure.browseLocalFile,
    handleDatasetSubmit,
    handleDownloadDiagnostics,
    handleRunDatasetDiagnostics,
    handleSpatialDataSelectionChange,
    handleVisiumHdBinSizeChange,
    handleVisiumImageChange,
    handleVisiumViewChange,
    isDatasetLoaded: loadState.status === 'ready',
    isLoading,
    isVisiumHdDataset,
    performanceBudget,
    setBoundaryCellLimit,
    setSimplifyOutlines,
    setDatasetUrl,
    setDatasetReader,
    s3Settings,
    setS3Settings,
    setDebugLog,
    setShouldLoadMorphology,
    shareUrl: currentShareUrl,
    shapesLinkNotice: shapesLink.notice,
    imageOpen: morphologyImage !== null,
    shouldLoadMorphology,
    simplifyOutlines,
    spatialDataControlState,
    visiumControlState,
    visiumHdControlState,
    merscopeImageState,
    handleMerscopeImageChange,
    ateraImageState,
    handleAteraImageChange,
  })
  // An example collection or a section split opens in place. A load in flight
  // is dropped first: its dataset is not the collection's, and finishing
  // would read as the dataset the user opened while the collection is read.
  const cancelDatasetLoadRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    cancelDatasetLoadRef.current = cancelDatasetLoad
  })
  // Credentials for a private bucket disconnected or replaced (plan 37, M2):
  // what was read with them is dropped, and the dataset and compare panels
  // read from that bucket close, the start screen saying why.
  const closeDatasetRef = useRef(closeDataset)
  useLayoutEffect(() => {
    closeDatasetRef.current = closeDataset
  })
  // A load that failed left no dataset open: its address is only the last
  // attempt, which nothing closes (a11y-ui review ISS-052).
  const datasetUrlsOnScreenRef = useRef<readonly string[]>([])
  const openDatasetUrl = loadState.status === 'error' ? null : shownDatasetUrl
  useLayoutEffect(() => {
    datasetUrlsOnScreenRef.current = [openDatasetUrl, openingDatasetUrl].filter(
      (url): url is string => url !== null,
    )
  })
  useEffect(
    () =>
      forgetEndedS3Access((ended) => {
        setComparePanels((current) => {
          const kept = current.filter((panel) => !ended.reads(panel.url))
          return kept.length === current.length ? current : kept
        })

        const closing = datasetUrlsOnScreenRef.current.find(ended.reads)

        if (closing !== undefined) {
          closeDatasetRef.current(
            closing,
            new S3AccessError(
              `The credentials for ${ended.label} were disconnected or replaced, so its dataset was closed. Give credentials for it and load it again.`,
              { bucketLabel: ended.label, needsCredentials: true },
            ),
          )
        }
      }),
    [],
  )
  const handleOpenCollection = useCallback(
    (collectionUrl: string) => {
      cancelDatasetLoadRef.current?.()
      openCollection(collectionUrl)
    },
    [openCollection],
  )
  // An example or recent dataset opens in place, like Load Dataset, a recent
  // one with the reader it was opened with.
  const handleOpenDataset = useCallback(
    (url: string, reader: DatasetReader | null = null, s3?: S3Settings) => {
      // A recent S3 address reopens with the settings it was read with.
      if (isS3Address(url)) {
        setS3Settings(s3 ?? {})
      }
      setDatasetUrl(url)
      void startDatasetLoadRef.current?.(url, shouldLoadMorphology, undefined, reader)
    },
    [setDatasetUrl, setS3Settings, shouldLoadMorphology],
  )
  // An entry of Browse Folder's listing loads like Load Dataset, an S3 one with
  // the settings it was listed with, and the drawer closes to show it.
  const { close: closeStoreStructure } = storeStructure
  const handleLoadFromFolder = useCallback(
    (address: string, s3?: S3Settings) => {
      closeStoreStructure()
      handleOpenDataset(address, null, s3)
    },
    [closeStoreStructure, handleOpenDataset],
  )
  // A dataset of the open collection, restoring what its opening carries the
  // way a shared link's state is restored.
  const handleOpenCollectionDataset = useCallback(
    (url: string, opening: CollectionDatasetOpening) => {
      for (const ignored of opening.ignored) {
        appendDebugEvent(`The collection's ${ignored}, so the viewer default is used.`)
      }

      // The channel sets carry over from another section of the collection,
      // those saved or removed by hand too, as a link's sets open (plan 44).
      const carriedChannelSets =
        collectionEntry !== undefined && opening.linkState.channelSets === undefined
          ? { channelSets: formatChannelSetsLink(savedChannelSets) }
          : {}
      const linkState = { ...opening.linkState, ...carriedChannelSets, datasetUrl: url }
      initialShareableStateRef.current = {
        ...linkState,
        ...(opening.annotationColors === undefined
          ? {}
          : { annotationColors: opening.annotationColors }),
      }
      pendingAnnotationGroupsRef.current =
        opening.annotationSet !== undefined
          ? {
              ...pendingAnnotationGroupsFor(linkState, loadedDatasetUrl),
              groupIds: [opening.annotationSet],
              namedBy: 'collection',
            }
          : linkState.annotationGroupIds === undefined
            ? null
            : pendingAnnotationGroupsFor(linkState, loadedDatasetUrl)
      handleOpenDataset(url)
    },
    [
      appendDebugEvent,
      collectionEntry,
      handleOpenDataset,
      loadedDatasetUrl,
      savedChannelSets,
    ],
  )
  // In the commit, like startDatasetLoadRef, so a section opened from a
  // control the commit shows sees the dataset that is open.
  useLayoutEffect(() => {
    openCollectionDatasetRef.current = handleOpenCollectionDataset
  })
  const collectionPreviewLoaders = useMemo(
    () => ({
      detectSpatialDataset,
      getSpatialDataset,
      loadDatasetOverview,
      loadGeneExpression,
      loadAnnotations,
      retainDataset,
    }),
    [
      detectSpatialDataset,
      getSpatialDataset,
      loadAnnotations,
      loadDatasetOverview,
      loadGeneExpression,
      retainDataset,
    ],
  )
  // The bar's picture of a dataset that is an image: the image it opens
  // with, read as a panel reads it, apart from the main view's.
  const readCollectionPreviewImage = useCallback(
    (url: string, signal: AbortSignal) =>
      openPreviewImage(
        url,
        {
          loadPanelImage: (imageUrl, imageSignal) =>
            loadPanelImage(
              imageUrl,
              { detectSpatialDataset, getSpatialDataset, loadMorphologyImage },
              imageSignal,
            ),
          computeAutoChannelContrast,
        },
        signal,
      ),
    [
      computeAutoChannelContrast,
      detectSpatialDataset,
      getSpatialDataset,
      loadMorphologyImage,
    ],
  )
  // The pictures show the main view's image channels, in each image's own
  // windows or the main view's.
  const collectionImageChannels = useMemo(
    (): PreviewImageChannelsRequest => ({
      main:
        mainImageChannels === null
          ? null
          : mainPreviewChannels(mainImageChannels.channels, mainImageChannels.settings),
      contrast: collectionContrast,
    }),
    [collectionContrast, mainImageChannels],
  )
  // Previews take the loaded annotation set while cells are coloured by it.
  const collectionPreviewAnnotations = useMemo((): CollectionBarAnnotations | null => {
    if (
      observationColorMode !== 'annotations' ||
      loadedAnnotationGroupId === undefined ||
      !annotationSetShown
    ) {
      return null
    }

    return {
      groupId: loadedAnnotationGroupId,
      label:
        (annotationGroupState.status === 'ready'
          ? annotationGroupState.groups.find(
              (group) => group.id === loadedAnnotationGroupId,
            )?.label
          : undefined) ?? 'Annotations',
      colors: annotationColors,
      hiddenIds: hiddenAnnotationIdSet,
    }
  }, [
    annotationColors,
    annotationGroupState,
    annotationSetShown,
    hiddenAnnotationIdSet,
    loadedAnnotationGroupId,
    observationColorMode,
  ])
  // Previews take the main view's metadata track, and its range, while cells
  // are coloured by it.
  const previewTrack =
    observationColorMode === 'metadata' ? selectedCellMetadataTrack : null
  const previewTrackId = previewTrack?.id ?? null
  const previewTrackLabel = previewTrack?.label ?? ''
  const previewTrackMin = previewTrack?.min ?? 0
  const previewTrackMax = previewTrack?.max ?? 0
  const previewTrackValues = previewTrack?.values ?? null
  const collectionPreviewMetadata = useMemo(
    (): PreviewMetadataTrack | null =>
      previewTrackId === null
        ? null
        : {
            id: previewTrackId,
            label: previewTrackLabel,
            min: previewTrackMin,
            max: previewTrackMax,
          },
    [previewTrackId, previewTrackLabel, previewTrackMax, previewTrackMin],
  )
  // The open dataset's values of the track, as the main view has read or
  // imported them, for its own preview and 3D view.
  const openTrackValues = useCallback(
    (url: string | null | undefined): OpenTrackValues | null =>
      previewTrackId === null || url === null || url === undefined
        ? null
        : { url, trackId: previewTrackId, values: previewTrackValues },
    [previewTrackId, previewTrackValues],
  )
  const collectionOpenTrack = useMemo(
    () => openTrackValues(collectionEntry?.url),
    [collectionEntry?.url, openTrackValues],
  )
  const collectionPreviewGenes =
    observationColorMode === 'gene-expression' ? selectedGenes : NO_PREVIEW_GENES
  const previewsHeld = usePreviewHold(loadingTasks)
  // Read by the bar's previews and by the sections shown side by side.
  const collectionPreviewStore = useCollectionPreviewStore({
    collection: readyCollection,
    openUrl: collectionEntry?.url ?? null,
    readImage: readCollectionPreviewImage,
    imageChannels: collectionImageChannels,
    loaders: collectionPreviewLoaders,
    genes: collectionPreviewGenes,
    matrix: expressionMatrix,
    scoreMode: geneExpressionScoreMode,
    annotationGroupId: collectionPreviewAnnotations?.groupId ?? null,
    metadataTrackId: collectionPreviewMetadata?.id ?? null,
    openTrack: collectionOpenTrack,
    paused: previewsHeld,
  })
  // How the sections beside the open dataset, and those stacked in 3D, colour
  // their cells: as the main view does.
  const sectionColoring = useMemo(
    (): LinkedSectionsColoring => ({
      genes: collectionPreviewGenes,
      colorScale: geneExpressionColorScale,
      scaleRange: geneExpressionScaleRange,
      annotations: collectionPreviewAnnotations,
      metadata: collectionPreviewMetadata,
    }),
    [
      collectionPreviewAnnotations,
      collectionPreviewGenes,
      collectionPreviewMetadata,
      geneExpressionColorScale,
      geneExpressionScaleRange,
    ],
  )
  // The stacked sections are read whether in the bar or not, like those
  // shown beside the open dataset.
  const linkedSectionsKey = [
    ...new Set([
      ...linkedSections.map(({ entry }) => entry.url),
      ...(sectionStackShown ? stackedSections.map(({ entry }) => entry.url) : []),
    ]),
  ].join('\n')
  useEffect(() => {
    collectionPreviewStore?.setLinked(
      linkedSectionsKey === '' ? [] : linkedSectionsKey.split('\n'),
    )
  }, [collectionPreviewStore, linkedSectionsKey])
  // The open dataset's cells in the 3D view, read as a section's are, from
  // the dataset the main view has open.
  const cellViewOpenTrack = useMemo(
    () => openTrackValues(loadedDatasetUrl),
    [loadedDatasetUrl, openTrackValues],
  )
  // The open dataset's cells for its own panels, without a collection, whose
  // store reads them otherwise.
  // What a panel's selection, Magic Lens and clicked cell read from its
  // section: the main view's reads, of the section's own dataset, opened as
  // its preview opens it, with genes from the matrix the main view colours by.
  const panelToolReaders = useMemo(
    () =>
      panelToolLoaders(collectionPreviewLoaders, {
        getSpatialDataset,
        loadRoiCells,
        loadRoiGeneStats,
        loadCellRow,
        loadCellTranscriptDistribution,
        matrix: expressionMatrix,
        openUrl: loadedDatasetUrl,
      }),
    [
      collectionPreviewLoaders,
      expressionMatrix,
      getSpatialDataset,
      loadCellRow,
      loadCellTranscriptDistribution,
      loadRoiCells,
      loadRoiGeneStats,
      loadedDatasetUrl,
    ],
  )
  const ownPanelsStore = useOpenDatasetPreviewStore({
    url: readyCollection === null && linkedSections.length > 0 ? loadedDatasetUrl : null,
    loaders: collectionPreviewLoaders,
    genes: collectionPreviewGenes,
    matrix: expressionMatrix,
    scoreMode: geneExpressionScoreMode,
    annotationGroupId: collectionPreviewAnnotations?.groupId ?? null,
    metadataTrackId: collectionPreviewMetadata?.id ?? null,
    openTrack: cellViewOpenTrack,
    paused: isLoading,
  })
  // The main view's own colours of its cells for the 3D cell view, under the
  // Cell color modes a preview cannot read (plan 24, 43): a cell keeps its
  // colour from one view to the other.
  const cellViewCellColors = useMemo(
    () =>
      cellViewShown &&
      (observationColorMode === 'transcript-count' ||
        observationColorMode === 'cell-area' ||
        observationColorMode === 'distinct')
        ? new Map(styledOverviewCells.map((cell) => [cell.id, cell.fillColor]))
        : null,
    [cellViewShown, observationColorMode, styledOverviewCells],
  )
  const cellViewStore = useOpenDatasetPreviewStore({
    url: cellViewShown ? loadedDatasetUrl : null,
    loaders: collectionPreviewLoaders,
    genes: collectionPreviewGenes,
    matrix: expressionMatrix,
    scoreMode: geneExpressionScoreMode,
    annotationGroupId: collectionPreviewAnnotations?.groupId ?? null,
    metadataTrackId: collectionPreviewMetadata?.id ?? null,
    openTrack: cellViewOpenTrack,
    paused: isLoading,
  })
  const cellViewSections = useMemo(
    (): readonly StackSection[] =>
      cellViewDatasetUrl === null
        ? []
        : [
            {
              entry: {
                path: cellViewDatasetUrl,
                url: cellViewDatasetUrl,
                ...(loadedDatasetName === null ? {} : { name: loadedDatasetName }),
              },
              z: 0,
            },
          ],
    [cellViewDatasetUrl, loadedDatasetName],
  )
  // Opens a dataset of the collection, keeping the genes and colouring. A
  // section registered to the open one keeps the view; another section of the
  // collection keeps the sections shown beside it; opening one of those swaps
  // it with the open dataset.
  // With `centred`, the dataset opens in 2D on that view, as from the stack.
  const handleSelectCollectionEntry = (
    entry: DatasetCollectionEntry,
    centred: LinkedViewState | null = null,
  ) => {
    const { panels, view: keptView } = panelsAfterOpening(
      readyCollection,
      loadedDatasetUrl,
      currentPanels,
      entry.url,
      linkedViewChannel.getView(),
    )
    const view = centred ?? keptView

    pendingCollectionLayoutRef.current = {
      url: entry.url,
      carriedView:
        view === null
          ? null
          : {
              url: entry.url,
              view: { target: [view.target[0], view.target[1], 0], zoom: view.zoom },
            },
      panels,
      // A section of another stack keeps the 3D view; any other dataset
      // opens in 2D.
      closesStack:
        centred !== null || stackSections(readyCollection, entry.url).length === 0,
    }
    handleOpenCollectionDataset(
      entry.url,
      collectionSwitchOpening({
        selectedGenes,
        expressionMatrix,
        observationColorMode,
        geneExpressionScoreMode,
        annotationGroupId: loadedAnnotationGroupId ?? null,
        hiddenAnnotationIds,
        hiddenAnnotationSetIds,
        annotationColors,
        cellMetadataTrackId: selectedCellMetadataTrack?.id ?? null,
      }),
    )
  }
  // A section clicked in the stack opens in the 2D view, centred where it
  // was clicked at the main view's zoom. The open one is centred in place.
  const handleOpenStackSection = (
    section: StackSection,
    point: readonly [number, number],
  ) => {
    const zoom = linkedViewChannel.getView()?.zoom
    const centred: LinkedViewState | null =
      zoom === undefined ? null : { target: [point[0], -point[1]], zoom }

    if (
      loadedDatasetUrl !== null &&
      sameDatasetUrl(section.entry.url, loadedDatasetUrl)
    ) {
      setSectionStackCollectionUrl(null)
      if (centred !== null) linkedViewChannel.publish(centred, 'section-stack')
      return
    }

    if (centred === null) setSectionStackCollectionUrl(null)
    handleSelectCollectionEntry(section.entry, centred)
  }
  const datasetLibrary = useMemo(
    (): DatasetLibraryModel => ({
      examples: examplesIndex.state,
      examplesIndexUrl: EXAMPLES_INDEX_URL,
      onLoadExamples: examplesIndex.load,
      onRetryExamples: examplesIndex.retry,
      recent: recentDatasets.recent,
      onRemoveRecent: recentDatasets.remove,
      onOpen: handleOpenDataset,
      onOpenCollection: handleOpenCollection,
    }),
    [
      examplesIndex.load,
      examplesIndex.retry,
      examplesIndex.state,
      handleOpenCollection,
      handleOpenDataset,
      recentDatasets.recent,
      recentDatasets.remove,
    ],
  )
  const imageSection = useImageSectionModel({
    appendDebugEvent,
    autoContrastChannelIds,
    customLayerLoadState: customMorphologyLayerState,
    customLayerOpacities: customImageLayerOpacities,
    customLayers: customMorphologyLayers,
    datasetImageLayers:
      spatialDataControlState.status === 'idle'
        ? NO_DATASET_IMAGE_LAYERS
        : spatialDataControlState.imageLayers,
    handleAutoContrast,
    handleLoadCustomLayer,
    handleRemoveCustomLayer: handleRemoveCustomImageLayer,
    imageLayerOpacity,
    loadEnabled: loadState.status === 'ready',
    morphologyChannelSettings,
    morphologyChannels,
    morphologyZStack: morphologyImage?.zStack,
    requestedMorphologyZPlane,
    selectMorphologyZPlane,
    requestedCustomLayerZPlanes,
    selectCustomLayerZPlane,
    requestedCustomLayerTimePoints,
    selectCustomLayerTimePoint,
    morphologyTimeSeries: morphologyImage?.timeSeries,
    requestedMorphologyTimePoint,
    selectMorphologyTimePoint,
    morphologyPositions: morphologyImage?.positions,
    requestedMorphologyPosition,
    selectMorphologyPosition,
    // Another image of the file opens in place of the dataset, which keeps
    // its manifest's settings only when the dataset is the file itself.
    morphologyImageChoices:
      morphologyImage?.loader.imageChoices !== undefined &&
      loadedDatasetUrl !== null &&
      sameDatasetUrl(loadedDatasetUrl, morphologyImage.loader.url)
        ? morphologyImage.loader.imageChoices
        : undefined,
    imageChoicesDisabled: isLoading,
    openImageChoice: handleOpenDataset,
    morphologyFrame,
    shownMorphologyFrame: volumeViewShown ? shownVolumeFrame : shownMorphologyFrame,
    timePointPlayback,
    setCustomLayerOpacity: handleCustomImageLayerOpacityChange,
    setImageLayerOpacity,
    updateMorphologyChannel,
    volumeViewAvailable,
    volumeViewOpen: volumeViewShown,
    setVolumeViewOpen,
    beside:
      loadedDatasetUrl === null ||
      (morphologyImage === null && flatMorphologyImage === null)
        ? null
        : {
            shown: linkedSections.filter(({ entry }) =>
              sameDatasetUrl(entry.url, loadedDatasetUrl),
            ).length,
            full: linkedSections.length >= MAX_LINKED_SECTIONS,
            onShow: () => {
              setComparePanels(withOwnPanel(linkedSections, loadedDatasetUrl))
              appendDebugEvent('Image shown beside the main view')
            },
          },
    channelSets,
  })
  // Cell color offers Transcript count and Cell area only for cells that have
  // them; both until the overview is read (and for Visium HD bins).
  const cellFieldsWithValues = useMemo(
    () =>
      overviewCells.length === 0
        ? undefined
        : overviewFieldsWithValues(overviewCells, CELL_COLOUR_FIELDS),
    [overviewCells],
  )
  const cellsSection = useCellsSectionModel({
    analysisHeaderCopy,
    appendDebugEvent,
    offerUndo,
    cellBoundaryOpacity,
    cellFillOpacity,
    cellPointScale,
    cellLayerControlsVisible: platformAdapter.capabilities.cells,
    cellViewAvailable,
    cellViewOpen: cellViewShown,
    setCellViewOpen,
    cellMetadataTracks,
    geneExpressionBatch,
    geneExpressionColorScale,
    geneExpressionCopy,
    geneExpressionDetailMode,
    geneExpressionScaleDatasetUrl,
    geneExpressionScaleMin,
    geneExpressionScaleMax,
    geneExpressionAutoScaleMax,
    geneExpressionHighestScore,
    geneExpressionScaleRange,
    geneExpressionScoreMode,
    geneExpressionState,
    geneOptions,
    genePanelState,
    hasAnnotationColors:
      annotationState.status === 'ready' && annotationState.annotations.length > 0,
    ...(cellFieldsWithValues === undefined ? {} : { cellFieldsWithValues }),
    // Two cells or more, with places: Visium HD bins are a grid and not here.
    offersDistinct: overviewCells.length > 1,
    distinctCopy: distinctColorsCopy(distinctColors, dataUnitLabel),
    nucleusBoundaryControlsVisible: nucleusBoundaryControlsVisibleFor(
      platformAdapter,
      spatialDataControlState.status === 'idle'
        ? undefined
        : spatialDataControlState.nuclei,
      nucleusSegmentation,
    ),
    labelRaster:
      labelRasterSource === null
        ? null
        : {
            draw: cellBoundaryDraw,
            onDrawChange: (draw) => {
              setCellBoundaryDrawChoice({ url: loadedDatasetUrl, draw })
              appendDebugEvent(
                draw === 'outlines'
                  ? 'Cell boundaries drawn as outlines'
                  : draw === 'raster'
                    ? 'Cell boundaries drawn as a raster'
                    : 'Cell boundaries drawn as a raster and outlines',
              )
            },
            status: labelRasterDrawn ? labelRasterStatus : null,
          },
    observationColorMode,
    rememberGeneExpressionScaleMax,
    resetGeneExpressionSelectionState,
    savedGeneSets,
    selectedCellMetadataTrackId: selectedCellMetadataTrack?.id ?? null,
    selectedGenes,
    setCellBoundaryOpacity,
    setCellFillOpacity,
    setCellPointScale,
    setGeneExpressionColorScale,
    setGeneExpressionDetailMode,
    setGeneExpressionScaleDomain,
    setGeneExpressionScaleRange,
    setGeneExpressionScoreMode,
    setGeneSearchColumn,
    setExpressionMatrix,
    setManualTranscriptExactRequestKey,
    setObservationColorMode,
    setSavedGeneSets,
    setSelectedCellMetadataTrackId,
    setSelectedGenes,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    showCellBoundaries,
    showNucleusBoundaries,
    toggleGene,
    transcriptViewportKeyRef,
  })
  const imageCellsModel = useImageCellsModel({
    platformKind: platformAdapter.kind,
    segmentation: importedSegmentation.segmentation,
    imageLoader: morphologyImage?.loader ?? null,
    channels: morphologyImage?.channelLoaders ?? NO_MORPHOLOGY_CHANNELS,
    state: imageCellsState,
    onMeasure: handleMeasureCells,
    onCancelMeasuring: cancelDatasetLoad,
    onImageOnly: handleImageCellsOff,
    linkLevel: linkCellsLevelForView,
    onLinkLevelUsed: handleLinkCellsLevelUsed,
  })
  const segmentationSection = useSegmentationSectionModel({
    cells: imageCellsModel,
    segmentRegion: segmentRegion.model,
    appendDebugEvent,
    boundaryCellLimit,
    boundaryState,
    controller: importedSegmentation,
    currentViewport: currentViewportDetail,
    outlineColor: segmentationOutlineColor,
    outlineOpacity: segmentationOutlineOpacity,
    setOutlineColor: setSegmentationOutlineColor,
    setOutlineOpacity: setSegmentationOutlineOpacity,
    setShowOutlines: setShowCellBoundaries,
    showOutlines: showCellBoundaries,
  })
  const transcriptsSection = useTranscriptsSectionModel({
    appendDebugEvent,
    effectiveTranscriptFeatureFilterMode,
    geneLegend: transcriptGenes.model,
    geneOnlyFilterEnabled: platformAdapter.capabilities.transcriptGeneOnlyFilter,
    qualityScores: platformAdapter.capabilities.transcriptQualityScores,
    geneOptions,
    genePanelState,
    handlePinTranscript,
    hoveredTranscript,
    loadEnabled: platformFeatureLoadEnabled,
    pinnedTranscript,
    resetGeneExpressionSelectionState,
    selectedGenes,
    setManualTranscriptExactRequestKey,
    setPinnedTranscript,
    setSelectedGenes,
    setShowTranscriptOverlay,
    setTranscriptDensityColorScale,
    setTranscriptDetailMode,
    setTranscriptExactPointLimit,
    setTranscriptFeatureFilterMode,
    setTranscriptGeneOnly,
    setTranscriptMinQv,
    setTranscriptOpacity,
    setTranscriptPointColorMode,
    setTranscriptPointSize,
    showTranscriptOverlay: effectiveShowTranscriptOverlay,
    toggleGene,
    transcriptCapabilityState,
    transcriptCopy,
    transcriptDensityColorScale,
    transcriptDensityScaleLabels,
    transcriptDensityScaleMax,
    transcriptDetailMode,
    transcriptExactPointLimit,
    transcriptGeneOnly,
    transcriptLayerState,
    transcriptMinQv,
    transcriptOpacity,
    transcriptPointColorMode: effectiveTranscriptPointColorMode,
    transcriptPointSize,
    transcriptViewportKeyRef,
    visibleTranscriptEstimate,
  })
  // The `Open N Sections` link: an AnnData table's section columns.
  const sectionColumns = useSectionColumns({
    datasetUrl: loadState.status === 'ready' ? loadedDatasetUrl : null,
    enabled:
      (datasetPlatform === 'h5ad' || datasetPlatform === 'visium') &&
      readyCollection === null,
    getSpatialDataset,
  })
  const annotationsSection = useAnnotationsSectionModel({
    annotationColors,
    annotationGroupOptions,
    annotationGroupState,
    annotationHeaderCopy,
    annotationImportError,
    annotationImportNotice,
    annotationImportUrl,
    annotationPlacedCellIds,
    annotationState,
    cellMetadataTracks,
    elementNoun: embeddingElementLabel,
    geometricAnnotationDefaultUnit:
      platformAdapter.kind === 'image' || platformAdapter.kind === 'image-cells'
        ? 'pixel'
        : 'micrometer',
    geometricAnnotationImportMessage,
    geometricAnnotationLinkNotice: shapesLink.notice,
    geometricAnnotationPixelsAvailable:
      morphologyImage !== null || flatMorphologyImage !== null,
    geometricAnnotations,
    geometricAnnotationsEnabled:
      platformAdapter.capabilities.geometricAnnotations && loadState.status === 'ready',
    handleAnnotationColorChange,
    handleAnnotationGroupChange,
    handleAnnotationSetVisibilityChange,
    handleAnnotationVisibilityChange,
    handleAnnotationsVisibilityChange,
    handleClearAnnotations: undoable.handleClearAnnotations,
    handleClearGeometricAnnotations: undoable.handleClearShapes,
    handleExportAnnotations,
    handleExportGeometricAnnotations,
    handleGeometricAnnotationColorChange,
    handleGeometricAnnotationVisibilityChange,
    handleImportAnnotationUrl,
    handleImportAnnotations,
    handleImportGeometricAnnotations,
    handleLoadAnnotations,
    handleRemoveAnnotation: undoable.handleRemoveAnnotation,
    handleRemoveCellMetadataTrack: undoable.handleRemoveCellMetadataTrack,
    handleRemoveGeometricAnnotation: undoable.handleRemoveShape,
    hiddenAnnotationIds,
    hiddenAnnotationSetIds,
    loadEnabled: platformAdapter.capabilities.annotations && loadState.status === 'ready',
    onOpenSections: handleOpenCollection,
    sectionSplit: sectionSplitLink({
      datasetUrl: loadState.status === 'ready' ? loadedDatasetUrl : null,
      platform: datasetPlatform,
      sectionColumns,
      inCollection: readyCollection !== null,
      pathname: window.location.pathname,
    }),
    selectedAnnotationGroupId,
    selectionList,
    selectionsAvailable: platformAdapter.kind !== 'image',
    setAnnotationImportUrl,
  })
  const viewSettings = useViewSettingsModel({
    appendDebugEvent,
    coordinateUnit,
    handleMagicLensLeave,
    measurementEnabled,
    measurementUnit,
    setCoordinateUnit,
    setMeasurementEnabled,
    setMeasurementResetKey,
    setMeasurementUnit,
    setShowAxes,
    setShowHoverTooltips,
    setShowLegend,
    setShowMinimap,
    setShowNavigation,
    setShowScaleBar,
    showAxes,
    showHoverTooltips,
    showLegend,
    showMinimap,
    showNavigation,
    showScaleBar,
  })
  const loadingDatasetUrl =
    pendingDatasetLoadState.status === 'loading'
      ? pendingDatasetLoadState.url
      : loadState.status === 'loading'
        ? loadState.url
        : null
  // Changing dataset cancels a screenshot of the last one (27-D12).
  useEffect(
    () => () => {
      screenshotRunner.cancel()
    },
    [loadedDatasetUrl, screenshotRunner],
  )
  const screenshotModel = useMemo<ScreenshotModel | null>(
    () =>
      loadedDatasetUrl === null
        ? null
        : {
            runner: screenshotRunner,
            available: true,
            include: {
              scaleBar: showScaleBar,
              legend: showLegend,
              axes: showAxes,
              selections: true,
              measurement: true,
              names: true,
            },
            expressionSampled:
              geneExpressionState.status === 'ready' &&
              (geneExpressionState.mode === 'sampled' ||
                geneExpressionState.mode === 'overview-sampled'),
            transcriptsAsDensity: transcriptLayerAggregateBins.length > 0,
            loadingLabels: loadingTasks
              .filter((task) => task.id !== 'screenshot')
              .map((task) => task.label),
            file: screenshotFileInfo(
              loadedDatasetUrl,
              morphologyImage?.zStack === undefined
                ? null
                : morphologyImage.zStack.zPlane + 1,
              morphologyImage?.timeSeries === undefined
                ? null
                : morphologyTimePointDescription(
                    morphologyImage.timeSeries,
                    morphologyImage.timeSeries.timePoint,
                  ),
              mainSectionName,
              sectionStackShown && readyCollection !== null
                ? collectionFileStem(readyCollection.url, readyCollection.name)
                : null,
            ),
          },
    [
      geneExpressionState,
      loadedDatasetUrl,
      loadingTasks,
      mainSectionName,
      morphologyImage,
      readyCollection,
      sectionStackShown,
      screenshotRunner,
      showAxes,
      showLegend,
      showScaleBar,
      transcriptLayerAggregateBins.length,
    ],
  )
  const topBar = useTopBarModel({
    activeTool,
    appendDebugEvent,
    canDrawRoi,
    channelCount: morphologyChannels.length,
    datasetName: loadedDatasetName,
    debugMode,
    elementCount: loadState.status === 'ready' ? loadState.cellCount : 0,
    elementNoun: platformAdapter.labels.embeddingElementPlural,
    geneCount: genePanelState.status === 'ready' ? genePanelState.genes.length : null,
    loadingDatasetName:
      loadingDatasetUrl === null
        ? null
        : (collectionLabelFor(loadingDatasetUrl) ??
          datasetDisplayName(loadingDatasetUrl, undefined) ??
          loadingDatasetUrl),
    magicLensAvailable: platformAdapter.capabilities.magicLens,
    magicLensCanSummariseView:
      currentViewportDetail !== null && magicLensState.status !== 'loading',
    magicLensEnabled: magicLensLoadEnabled,
    magicLensRadiusMicrometers,
    magicLensFormatRadius: (radius: number) =>
      formatMagicLensRadius(radius, lensRadiusScale, coordinateEmbedding !== null),
    magicLensReason: magicLensAvailability.unavailableReason,
    magicLensScope,
    onMagicLensCursorActiveChange: handleMagicLensCursorActiveChange,
    onMagicLensRadiusChange: handleMagicLensRadiusChange,
    onMagicLensScopeChange: handleMagicLensScopeChange,
    onMagicLensSummariseView: () => {
      handleMagicLensSummarise('viewport')
    },
    onMeasureEnabledChange: viewSettings.measure.onEnabledChange,
    onReturnToPan: returnToPan,
    onRoiModeChange: handleRoiModeChange,
    platform: platformAdapter.kind,
    screenshot: screenshotModel,
    setDebugMode,
  })
  const [fitRequestKey, setFitRequestKey] = useState(0)
  useToolShortcuts(true, topBar.tools.onSelect, () => {
    setFitRequestKey((current) => current + 1)
  })
  const layerPanel = useLayerPanelModel({
    annotations: annotationsSection,
    appendDebugEvent,
    capabilities: platformAdapter.capabilities,
    cells: cellsSection,
    elementNoun: platformAdapter.labels.embeddingElementPlural,
    image: imageSection,
    imageAvailable: morphologyImage !== null || flatMorphologyImage !== null,
    layerVisibility,
    loadingAreas,
    segmentation: platformAdapter.capabilities.segmentationImport
      ? segmentationSection
      : null,
    segmentRegion: segmentRegion.model,
    setLayerVisibility,
    transcripts: transcriptsSection,
  })

  const embedding = useEmbeddingModel({
    activeEmbedding,
    analysisEmbeddingState,
    annotationStyles: annotationStyleColors,
    appendDebugEvent,
    copy: embeddingCopy,
    datasetReady: loadState.status === 'ready',
    datasetUrl: loadedDatasetUrl,
    elementLabel: embeddingElementLabel,
    onLoad: handleLoadAnalysisEmbeddings,
    onSelectElement: handleEmbeddingElementSelect,
    roiElementIds: roiCellIds,
    selectedElementId: isVisiumHdDataset
      ? (activeSelectedGridCell?.id ?? null)
      : (selectedCell?.id ?? null),
    selectedKind: selectedEmbeddingKind,
    setSelectedKind: setSelectedEmbeddingKind,
  })

  // The Plots panel (plan 22): the selected genes by the classes of a set,
  // with the active selection as an extra group.
  const activeSavedSelection = selectionList.active
  const plotsSelection = useMemo(
    () =>
      activeSavedSelection === null || roiCellIds.length === 0
        ? null
        : {
            name: activeSavedSelection.name,
            color: activeSavedSelection.color,
            cellIds: roiCellIds,
            hitCellLimit: roiState.status === 'ready' && roiState.hitCellLimit,
          },
    [activeSavedSelection, roiCellIds, roiState],
  )
  const plotsAvailable = shellPanelAvailability.plots
  const plotsDatasetSets = useMemo(
    () =>
      plotDatasetSets(
        annotationGroupState.status === 'ready' ? annotationGroupState.groups : [],
        loadedAnnotationGroupId,
      ),
    [annotationGroupState, loadedAnnotationGroupId],
  )
  // Group by › Datasets: the open collection's datasets.
  const plotsCollectionDatasets = useMemo(
    () => (readyCollection === null ? [] : collectionPlotDatasets(readyCollection)),
    [readyCollection],
  )
  // Distances between cells (plan 33) need cells placed in space, not by a
  // UMAP.
  const neighbourhoodUnit = coordinateEmbedding === null ? dataUnitLabel : null
  // Plots' gate joins Cell Query's conditions in place of those on its
  // genes, and opens the window (plan 35-D9).
  const handleQueryGateConditions = useCallback(
    (conditions: readonly CellQueryCondition[], replacing: readonly string[]) => {
      setQueryConditions((current) => [
        ...current.filter((condition) => !replacing.includes(condition.columnId)),
        ...conditions,
      ])
      setShellPanels((current) => ({ ...current, queryOpen: true }))
    },
    [],
  )
  const plots = usePlotsModel({
    open: shellPanels.plotsOpen,
    plotKind,
    onPlotKindChange: setPlotKind,
    groupBy: plotGroupBy,
    onGroupByChange: setPlotGroupBy,
    neighbourhoodSettings,
    onNeighbourhoodSettingsChange: setNeighbourhoodSettings,
    available: plotsAvailable,
    datasetUrl: loadedDatasetUrl,
    datasetReady: loadState.status === 'ready',
    platformLabel: PLATFORM_NAMES[platformAdapter.kind],
    getSpatialDataset,
    annotations:
      annotationState.status === 'ready'
        ? annotationState.annotations
        : EMPTY_ANNOTATIONS,
    visibleClasses: annotationStyleColors,
    selection: plotsSelection,
    savedSelections: selectionList.selections,
    loadSelectionCells: loadActiveRoiCells,
    datasetSets: plotsDatasetSets,
    loadSetAnnotations: loadActiveAnnotations,
    selectedGenes,
    expressionMatrix,
    matrixLabel: expressionMatrixPath,
    colorScale: geneExpressionColorScale,
    elementNoun: platformAdapter.labels.embeddingElementPlural,
    appendDebugEvent,
    collectionDatasets: plotsCollectionDatasets,
    collectionLoaders: collectionPreviewLoaders,
    collectionFileStem:
      readyCollection === null
        ? null
        : collectionFileStem(readyCollection.url, readyCollection.name),
    cells: overviewCells,
    neighbourhoodUnit,
    neighbourhoodLimits: {
      pairLimit: performanceBudget.neighbourPairLimit,
      maxPermutations: performanceBudget.neighbourPermutationLimit,
      shuffleWorkers: performanceBudget.neighbourShuffleWorkers,
      shufflePairBudget: performanceBudget.neighbourShufflePairBudget,
    },
    onSaveClass: handleSaveQueryAnnotation,
    onQueryConditions: handleQueryGateConditions,
  })

  // The Cell Query window (plan 23): the cells matching conditions on their
  // columns, in a table.
  const queryAvailable = shellPanelAvailability.query
  // Pictures take the canvas's channels, colours and contrast (plan
  // 23-D10), whether or not the canvas shows the image now.
  const cellQueryPictureImage = useMemo<CellQueryPictureImage | null>(() => {
    const loader = morphologyImage?.loader ?? null
    if (
      loader === null &&
      morphologyCanvasChannels.length === 0 &&
      flatMorphologyImage === null
    ) {
      return null
    }
    return {
      loader,
      channels: morphologyCanvasChannels.map((channel) => ({ ...channel, opacity: 1 })),
      flatImage: flatMorphologyImage,
    }
  }, [flatMorphologyImage, morphologyCanvasChannels, morphologyImage])
  // The image's channels for its columns (plan 26), named, with
  // auto-contrast's threshold.
  const cellQueryImageChannels = useMemo<readonly CellQueryImageChannel[]>(
    () =>
      morphologyChannels.map((channel) => {
        const histogram = morphologyChannelSettings.find(
          (setting) => setting.id === channel.info.id,
        )?.histogram
        return {
          id: channel.info.id,
          name: channel.info.name,
          loader: channel.loader,
          rgb:
            (channel.info.samplesPerPixel ?? 1) > 1 ||
            channel.info.alphaFromIntensity === false,
          ...(histogram === undefined ? {} : { histogram }),
        }
      }),
    [morphologyChannelSettings, morphologyChannels],
  )
  // The dataset's expression matrix by gene, for Cell Query's gene columns
  // (plan 35) and the Python console's `cells.gene`.
  const geneSourcePlatformLabel = PLATFORM_NAMES[platformAdapter.kind]
  const openGeneValuesSource = useCallback(
    async (url: string) => {
      const opened = await openPlotsSource(
        getSpatialDataset,
        url,
        geneSourcePlatformLabel,
      )
      return opened.kind === 'ready' ? opened.source : null
    },
    [geneSourcePlatformLabel, getSpatialDataset],
  )
  // Every gene the dataset lists, which a gene condition may name; null
  // while they load.
  const cellQueryGeneNames =
    genePanelState.status === 'loading'
      ? null
      : genePanelState.status === 'ready'
        ? genePanelState.genes
        : EMPTY_GENE_NAMES
  // Cell Query's columns, read once for it and the Python console. Cell
  // Query's model gives it the loaders.
  const [cellColumnReader] = useState(() => new CellColumnReader())
  useEffect(
    () => () => {
      cellColumnReader.dispose()
    },
    [cellColumnReader],
  )
  const cellQuery = useCellQueryModel({
    open: shellPanels.queryOpen,
    available: queryAvailable,
    datasetUrl: loadedDatasetUrl,
    datasetReady: loadState.status === 'ready',
    cells: overviewCells,
    elementNoun: platformAdapter.labels.embeddingElementPlural,
    annotations:
      annotationState.status === 'ready'
        ? annotationState.annotations
        : EMPTY_ANNOTATIONS,
    datasetSets: plotsDatasetSets,
    annotationGroups:
      annotationGroupState.status === 'ready'
        ? annotationGroupState.groups
        : EMPTY_GROUPS,
    loadSetAnnotations: loadActiveAnnotations,
    savedSelections: selectionList.selections,
    loadSelectionCells: loadActiveRoiCells,
    metadataTracks: cellMetadataTracks,
    loadMetadataTrackValues: loadActiveCellMetadataTrackValues,
    genes: readGenes,
    geneNames: cellQueryGeneNames,
    openGeneSource: openGeneValuesSource,
    expressionMatrix,
    conditions: queryConditions,
    onConditionsChange: setQueryConditions,
    offerUndo,
    selectedCellId: selectedCell?.id ?? null,
    onSelectCell: handleEmbeddingCellSelect,
    onSaveClass: handleSaveQueryAnnotation,
    pictureImage: cellQueryPictureImage,
    loadCellOutlines: loadActiveCellOutlines,
    imageChannels: cellQueryImageChannels,
    imageZPlane: morphologyImage?.zStack?.zPlane ?? null,
    imageTimePoint: morphologyImage?.timeSeries?.timePoint ?? null,
    imagePlaying: timePointPlayback.playing,
    neighbourhoodUnit,
    onSaveTrack: handleSaveCellMetadataTrack,
    appendDebugEvent,
    columnReader: cellColumnReader,
  })

  // The Python console (plan 29): the cells Cell Query reads, as NumPy
  // arrays, answered from the dataset as it stands when Python asks.
  const pythonAvailable = shellPanelAvailability.python && loadState.status === 'ready'
  const pythonView = useCallback(() => {
    const detail = lastViewportDetailRef.current
    if (detail === null) return null
    const { minX, minY, maxX, maxY } = detail.bbox
    return {
      center: [(minX + maxX) / 2, (minY + maxY) / 2] as const,
      bounds: [minX, minY, maxX, maxY] as const,
    }
  }, [])
  const pythonConsole = usePythonConsole({
    available: pythonAvailable,
    datasetUrl: loadedDatasetUrl,
    datasetName: loadedDatasetName ?? loadedDatasetUrl ?? '',
    cells: overviewCells,
    elementNoun: platformAdapter.labels.embeddingElementPlural,
    annotations:
      annotationState.status === 'ready'
        ? annotationState.annotations
        : EMPTY_ANNOTATIONS,
    datasetSets: plotsDatasetSets,
    metadataTracks: cellMetadataTracks,
    columnReader: cellColumnReader,
    geneNames: geneOptions,
    openGeneSource: openGeneValuesSource,
    savedSelections: selectionList.selections,
    currentSelection: activeRoiSelection,
    features: geometricAnnotations,
    view: pythonView,
    selectedCellId: selectedCell?.id ?? null,
  })
  // Python's layers in the 3D cell view, matched to its cells by ID.
  const pythonRowById = useMemo(
    () =>
      lazyIdLookup(
        overviewCells,
        (cell) => cell.id,
        (_, index) => index,
      ),
    [overviewCells],
  )
  const cellViewPython = useMemo((): StackPythonSource | null => {
    const composed = composePythonOverlay(pythonConsole.overlay, overviewCells.length)
    if (
      composed.colors === null &&
      composed.hidden === null &&
      composed.highlights.length === 0
    ) {
      return null
    }
    return {
      composed,
      names: [...new Set(pythonConsole.overlay.layers.map((layer) => layer.name))],
      rowOf: (cellId) => pythonRowById.get(cellId),
    }
  }, [overviewCells.length, pythonConsole.overlay, pythonRowById])
  // Python's layers head the legend: they colour over the rest (29-D8).
  const canvasLegendSections = useMemo(() => {
    const plural = platformAdapter.labels.embeddingElementPlural
    const section = layerVisibility.cells
      ? pythonLegendSection(pythonConsole.overlay, overviewCells.length, {
          singular: plural.replace(/s$/, ''),
          plural,
        })
      : null
    // What the rings are, while Cell Query rings its matches (a11y-ui review
    // ISS-144).
    const matches: ViewerLegendSection[] =
      cellQuery.mapRows === null || !layerVisibility.cells
        ? []
        : [
            {
              kind: 'note',
              id: 'cell-query-matches',
              text: `Ringed: the ${cellQuery.mapRows.length.toLocaleString()} ${plural} Cell Query matches.`,
              printed: true,
            },
          ]
    return [...matches, ...(section === null ? [] : [section]), ...legendSections]
  }, [
    cellQuery.mapRows,
    layerVisibility.cells,
    legendSections,
    overviewCells.length,
    platformAdapter.labels.embeddingElementPlural,
    pythonConsole.overlay,
  ])
  // The map's Python layers, with Cell Query's matches ringed over them.
  const mapPythonOverlay = useMemo(
    () =>
      cellQuery.mapRows === null
        ? pythonConsole.overlay
        : withHighlightLayer(
            pythonConsole.overlay,
            {
              kind: 'highlight',
              name: 'Cell Query matches',
              rows: cellQuery.mapRows,
              color: CELL_QUERY_RING_COLOR,
            },
            overviewCells.length,
          ),
    [cellQuery.mapRows, overviewCells.length, pythonConsole.overlay],
  )

  // The cards (plan 15.2-D): Selection, Cell, Transcript and
  // Magic Lens.
  const elementPlural = platformAdapter.labels.embeddingElementPlural
  const selectionLensInput = {
    available: platformAdapter.capabilities.magicLens,
    enabled: magicLensLoadEnabled && activeRoiSelection !== null,
    label: platformAdapter.capabilities.transcripts ? 'Transcripts' : 'Expression',
    state: magicLensState,
    onRun: () => {
      handleMagicLensSummarise('roi')
    },
  }
  const selectionGenesInput = {
    copy: roiGeneStatsCopy,
    state: roiGeneStatsState,
    reference: roiReferenceState,
    selectedGenes,
    onShowGene: showGene,
    matrixLabel: expressionMatrixPath,
  }
  const cards = useCardStackModel({
    unitLabel: dataUnitLabel,
    selection:
      platformAdapter.kind === 'image'
        ? {
            variant: 'geometry',
            drawing: roiMode === 'idle' ? null : roiMode,
            name: roiName,
            nameDisabled: loadState.status !== 'ready',
            onClose: returnToPan,
            onNameChange: setRoiName,
            shapeCount: geometricAnnotations.length,
          }
        : isVisiumHdDataset
          ? {
              variant: 'bins',
              genes: selectionGenesInput,
              lens: selectionLensInput,
              name: roiName,
              nameDisabled: loadState.status !== 'ready',
              onClose: selectionList.onCloseActive,
              onDelete: deleteActiveSelection,
              onExportBarcodes: handleExportVisiumHdRoiBarcodes,
              onExportGeoJson: handleExportVisiumHdRoiGeoJson,
              onNameChange: handleSelectionNameChange,
              redraw: activeSelectionRedraw,
              roiState: activeVisiumHdRoiState,
              status: visiumHdRoiCopy,
              summary: visiumHdRoiSummary,
            }
          : {
              variant: 'cells',
              elementNoun: {
                singular: elementPlural.replace(/s$/, ''),
                plural: elementPlural,
              },
              genes: selectionGenesInput,
              lens: selectionLensInput,
              loading: isRoiTabLoading,
              name: roiName,
              nameDisabled: !platformFeatureLoadEnabled,
              onClose: selectionList.onCloseActive,
              onDelete: deleteActiveSelection,
              onExportCells: handleExportRoiCells,
              onExportGeoJson: handleExportRoiGeoJson,
              // Only where transcripts are read: Xenium and Atera.
              onExportTranscripts: platformAdapter.capabilities.transcripts
                ? handleExportRoiTranscripts
                : null,
              onNameChange: handleSelectionNameChange,
              onSave: handleSaveRoiAnnotation,
              // The selection's transcripts in 3D (plan 36), likewise.
              onView3d: regionViewAvailable
                ? () => {
                    setRegionViewOpen(true)
                  }
                : null,
              redraw: activeSelectionRedraw,
              roiState,
              status: roiHeaderCopy,
              summary: roiSummary,
              transcriptExportState: roiTranscriptExportState,
            },
    cell: {
      cell: {
        selected: selectedCell,
        title: platformAdapter.kind === 'visium' ? 'Spot' : 'Cell',
        status: cellDetailCopy,
        annotationLabels: selectedCellAnnotationLabels,
        state: cellDetailState,
        distributionState: cellTranscriptDistributionState,
        distributionVisible: platformAdapter.capabilities.cellTranscriptDistribution,
        variant: isAnnDataPlatform(platformAdapter) ? 'observations' : 'default',
        matrixLabel: expressionMatrixPath,
      },
      boundary: {
        selected: activeSelectedBoundaryCell,
        expressionStatus: selectedBoundaryCellExpressionStatus,
      },
      gridCell: {
        selected: activeSelectedGridCell,
        assignmentState: gridCellAssignmentState,
        expressionStatus: selectedGridCellExpressionStatus,
      },
      profile: {
        state: activeVisiumHdExpressionProfileState,
        onLoad: handleLoadVisiumHdExpressionProfile,
      },
      nuclei: selectedCellNuclei,
      onClose: handleClearSelection,
    },
    transcript: platformAdapter.capabilities.transcripts
      ? {
          capabilityState: transcriptCapabilityState,
          onClose: transcriptsSection.onClearPinnedTranscript,
          pinned: pinnedTranscript,
        }
      : null,
    magicLens: platformAdapter.capabilities.magicLens
      ? {
          cursorActive: magicLensIsCursorActive,
          onClose: handleMagicLensClear,
          state: magicLensState,
          status: magicLensCopy,
        }
      : null,
    zoomToBbox,
  })

  // The view to open the loaded dataset with: one carried from the registered
  // section it replaced, else the link's, else its manifest's.
  const viewerInitialView =
    carriedView !== null &&
    loadState.status !== 'idle' &&
    loadState.url === carriedView.url
      ? carriedView.view
      : linkViewApplies
        ? initialShareableState.viewState
        : loadState.status !== 'idle' && loadState.url === manifestOpening?.datasetUrl
          ? manifestOpening.view
          : undefined
  // The panels beside the main view are drawn in its screenshots, with
  // scale bars where they share its units.
  const panelScreenshot = useMemo(
    (): LinkedSectionsScreenshot => ({
      runner: screenshotRunner,
      units: {
        unit: coordinateUnit,
        micrometersPerPixel: viewerMicrometersPerPixel ?? DEFAULT_MICROMETERS_PER_PIXEL,
        label: dataUnitLabel,
      },
      coordinateSystem: collectionEntry?.coordinateSystem ?? null,
      maxConcurrentTileRequests: performanceBudget.maxConcurrentTileRequests,
    }),
    [
      collectionEntry?.coordinateSystem,
      coordinateUnit,
      dataUnitLabel,
      performanceBudget.maxConcurrentTileRequests,
      screenshotRunner,
      viewerMicrometersPerPixel,
    ],
  )
  // The cell tooltips' name for where the cells come from.
  const overviewCellSourceLabel =
    platformAdapter.kind === 'h5ad'
      ? 'H5AD'
      : platformAdapter.kind === 'visium'
        ? 'Visium'
        : platformAdapter.kind === 'spatialdata'
          ? 'SpatialData'
          : platformAdapter.kind === 'atera' ||
              platformAdapter.kind === 'merscope' ||
              platformAdapter.kind === 'cosmx'
            ? PLATFORM_NAMES[platformAdapter.kind]
            : 'Xenium'
  // What the 3D view draws with the volume: the main view's cells, as it
  // colours them, and the transcripts it has read for its region.
  const volumeOverlay = useMemo(
    (): VolumeOverlaySources => ({
      cellsVisible: layerVisibility.cells,
      cells: styledOverviewCells,
      observationColorMode: viewerObservationColorMode,
      annotationStyleColors,
      cellMetadataTrack: activeCellMetadataTrack,
      expressionElements: viewerGeneExpressionElements,
      geneExpressionActive: geneExpressionColorsReady,
      pythonOverlay: pythonConsole.overlay,
      cellFillOpacity,
      cellPointScale,
      trueSizePoints: platformAdapter.trueSizePoints,
      cellRenderLimit: viewerOverviewRenderCellLimit,
      sourceLabel: overviewCellSourceLabel,
      transcriptsVisible: effectiveShowTranscriptOverlay,
      transcriptPoints: transcriptLayerPoints,
      transcriptLayerState,
      transcriptMinQv,
      transcriptOpacity,
      transcriptPointSize,
      hoverTooltips: showHoverTooltips,
      unitLabel: dataUnitLabel,
      onCellClick: handleViewerCellClick,
      onTranscriptHover: handleTranscriptHover,
      onTranscriptClick: handlePinTranscript,
    }),
    [
      activeCellMetadataTrack,
      annotationStyleColors,
      cellFillOpacity,
      cellPointScale,
      dataUnitLabel,
      effectiveShowTranscriptOverlay,
      geneExpressionColorsReady,
      handlePinTranscript,
      handleTranscriptHover,
      handleViewerCellClick,
      layerVisibility.cells,
      overviewCellSourceLabel,
      platformAdapter.trueSizePoints,
      pythonConsole.overlay,
      showHoverTooltips,
      styledOverviewCells,
      transcriptLayerPoints,
      transcriptLayerState,
      transcriptMinQv,
      transcriptOpacity,
      transcriptPointSize,
      viewerGeneExpressionElements,
      viewerObservationColorMode,
      viewerOverviewRenderCellLimit,
    ],
  )
  const viewerTileCount = 1 + linkedSections.length
  // What covers the 2D view leaves it out of the Tab order and of reach
  // (EXP-317): the start screen, the section stack and the expanded
  // collection grid cover every tile, a 3D view the main one. Under 860 px
  // a window spans the view, which then is no Tab stop but can still be
  // dragged where it shows.
  const viewerTilesCovered =
    showStartScreen ||
    sectionStackShown ||
    (collectionView === 'grid' && datasetCollection.state.status === 'ready')
  const viewerCoreCovered = volumeViewShown || cellViewShown || regionViewShown
  const narrowWindowShown =
    narrowScreen &&
    ((shellPanelAvailability.embedding && shellPanels.embeddingOpen) ||
      (plotsAvailable && shellPanels.plotsOpen) ||
      (queryAvailable && shellPanels.queryOpen))
  const viewerRegion = (
    <section className="viewer-region" aria-labelledby="viewer-heading">
      <h2 id="viewer-heading" className="visually-hidden" tabIndex={-1}>
        Spatial View
      </h2>

      <div
        className="viewer-tiles"
        inert={viewerTilesCovered}
        style={
          {
            '--viewer-tile-columns': viewerTileCount === 4 ? 2 : viewerTileCount,
          } as CSSProperties
        }
      >
        <div className="viewer-tile viewer-main-tile">
          <div className="viewer-core-layer" inert={viewerCoreCovered}>
            <ViewerCore
              keyboardFocusable={!narrowWindowShown}
              cells={styledOverviewCells}
              expressionElements={viewerGeneExpressionElements}
              geneExpressionActive={geneExpressionColorsReady}
              geneExpressionOverlayEnabled={geneExpressionOverlayEnabled}
              boundaries={visibleBoundaryLayerData}
              nucleusBoundaries={visibleNucleusBoundaryLayerData}
              segmentationPreview={segmentRegion.previewBoundaries}
              labelRaster={viewerLabelRaster}
              simplifyOutlines={simplifyOutlines}
              cellBoundaryHoverEnabled={platformAdapter.cellBoundaryHoverEnabled(
                showCellBoundaries,
              )}
              hoverTooltipsEnabled={showHoverTooltips}
              overviewCellSourceLabel={overviewCellSourceLabel}
              gridCells={viewerGridCells}
              fitGridCells={spatialGridCells}
              fitImageExtent={imageFitExtent}
              transcriptAggregateBins={transcriptLayerAggregateBins}
              transcriptPoints={transcriptLayerPoints}
              geometricAnnotations={
                layerVisibility.annotations
                  ? geometricAnnotationLayerData
                  : NO_GEOMETRY_LAYERS
              }
              imageLoader={morphologyImage?.loader ?? null}
              imageChannels={morphologyCanvasChannels}
              imageFrame={viewerImageFrame}
              flatImage={flatMorphologyImage}
              imageOpacity={
                morphologyCanvasChannels.length === 0 ? renderedImageOpacity : 1
              }
              cellLayersVisible={layerVisibility.cells}
              cellFillOpacity={cellFillOpacity}
              cellPointScale={cellPointScale}
              cellBoundaryOpacity={
                // H5AD points have no outline unless the table has label boundaries.
                platformAdapter.kind === 'h5ad' && !showCellBoundaries
                  ? 0
                  : platformAdapter.kind === 'image'
                    ? segmentationOutlineOpacity
                    : cellBoundaryOpacity
              }
              pointSizeFullViewScale={platformAdapter.pointSizeFullViewScale}
              trueSizePoints={platformAdapter.trueSizePoints}
              transcriptOpacity={transcriptOpacity}
              transcriptPointSize={transcriptPointSize}
              observationColorMode={viewerObservationColorMode}
              annotationStyleColors={annotationStyleColors}
              cellMetadataTrack={activeCellMetadataTrack}
              loadingTasks={loadingTasks}
              onCancelLoadingTask={handleCancelLoadingTask}
              legendSections={canvasLegendSections}
              legend={showLegend}
              legendMovable={!narrowScreen}
              showZoomLevel={debugMode}
              selectionHighlight={selectionHighlight}
              onClearSelection={handleClearSelection}
              onLegendCategoryVisibilityChange={handleLegendCategoryVisibilityChange}
              onLegendShowMore={handleLegendShowMore}
              pythonOverlay={mapPythonOverlay}
              onLegendPythonClear={pythonConsole.clearLegendItem}
              coordinateUnit={coordinateUnit}
              measurementEnabled={measurementEnabled}
              measurementUnit={measurementUnit}
              measurementResetKey={measurementResetKey}
              status={loadState.status}
              imageStatus={viewerImageStatus}
              boundaryStatus={viewerBoundaryState.status}
              overviewRenderCellLimit={viewerOverviewRenderCellLimit}
              movingOverviewRenderCellLimit={performanceBudget.overviewRenderCellLimit}
              clipOverviewCellsToViewport={!isAnnDataPlatform(platformAdapter)}
              maxConcurrentTileRequests={performanceBudget.maxConcurrentTileRequests}
              tileCacheMaxTiles={performanceBudget.tileCacheMaxTiles}
              roiMode={roiMode}
              roiSelection={activeRoiSelection}
              selectionOutlines={viewerSelectionOutlines}
              roiRedraw={viewerRoiRedraw}
              magicLensActive={magicLensIsCursorActive}
              magicLensRadiusMicrometers={magicLensRadiusMicrometers * lensRadiusScale}
              magicLensStatus={magicLensViewerStatus}
              magicLensSummary={magicLensViewerSummary}
              viewResetKey={viewerViewResetKey}
              focusRequest={spatialFocusRequest}
              navigationControls={showNavigation}
              minimap={showMinimap}
              axes={showAxes}
              scaleBar={showScaleBar}
              fitRequestKey={fitRequestKey}
              screenshot={screenshotRunner}
              onImageTileError={handleImageTileError}
              onTileCacheEviction={handleTileCacheEviction}
              onViewportChange={handleViewportChange}
              onTranscriptHover={handleTranscriptHover}
              onTranscriptClick={handlePinTranscript}
              onCellClick={handleViewerCellClick}
              onPointPick={pythonConsole.onPointPick}
              onCellBoundaryClick={handleViewerCellBoundaryClick}
              onGridCellClick={handleViewerGridCellClick}
              onRoiComplete={
                platformAdapter.kind === 'image'
                  ? handleImageRoiComplete
                  : selectionList.onDrawn
              }
              {...(platformAdapter.kind === 'image' || activeSelectionId === null
                ? {}
                : { onRoiEdit: handleRoiEdit })}
              onMagicLensMove={handleMagicLensMove}
              onMagicLensLeave={handleMagicLensLeave}
              linkedView={linkedViewChannel}
              {...(viewerInitialView === undefined
                ? {}
                : { initialViewStateOverride: viewerInitialView })}
              {...(loadState.status === 'error'
                ? { errorMessage: formatStructuredError(loadState.error) }
                : {})}
              {...(viewerImageError === null
                ? {}
                : { imageErrorMessage: formatStructuredError(viewerImageError) })}
              {...(viewerMicrometersPerPixel === undefined
                ? {}
                : {
                    micrometersPerPixel: viewerMicrometersPerPixel,
                  })}
              physicalUnitLabel={dataUnitLabel}
              {...(viewerBoundaryState.status === 'error'
                ? {
                    boundaryErrorMessage: formatStructuredError(
                      viewerBoundaryState.error,
                    ),
                  }
                : {})}
            />
          </div>
          {volumeViewShown ? (
            <MorphologyVolumeView
              image={morphologyImage}
              settings={morphologyChannelSettings}
              layers={customMorphologyLayers}
              channelOpacities={morphologyChannelOpacities}
              shownFrame={shownVolumeFrame}
              overlay={volumeOverlay}
              planeStride={shownVolumePlaneStride}
              onPlaneStrideChange={changeVolumePlaneStride}
              camera={shownVolumeCamera}
              onCameraChange={changeVolumeCamera}
              renderMode={shownVolumeRenderMode}
              onRenderModeChange={changeVolumeRenderMode}
              screenshot={screenshotRunner}
              onClose={() => {
                setVolumeViewOpen(false)
              }}
            />
          ) : null}
          {cellViewShown ? (
            <SectionStackViewer
              key={cellViewDatasetUrl}
              mode="cells"
              sections={cellViewSections}
              store={cellViewStore}
              coloring={sectionColoring}
              cellPointScale={cellPointScale}
              hoverTooltips={showHoverTooltips}
              python={cellViewPython}
              cellColors={cellViewCellColors}
              screenshot={screenshotRunner}
              onClose={() => {
                setCellViewOpen(false)
              }}
            />
          ) : null}
          {regionViewShown && regionViewRequest !== null ? (
            <RegionTranscriptsViewer
              key={loadedDatasetUrl}
              loaders={regionTranscriptLoaders}
              request={regionViewRequest}
              geneColor={transcriptGenes.featureColor}
              hiddenGenes={transcriptGenes.hiddenGenes}
              opacity={transcriptOpacity}
              pointSize={transcriptPointSize}
              hoverTooltips={showHoverTooltips}
              unitLabel={dataUnitLabel}
              perGene={platformAdapter.kind === 'atera'}
              geneRanking={regionViewGeneRanking}
              screenshot={screenshotRunner}
              initialView={shownRegionView}
              onViewChange={changeRegionView}
              onOpenCell={handleRegionCellOpen}
              hasNuclei={nucleusBoundaryControlsVisibleFor(
                platformAdapter,
                spatialDataControlState.status === 'idle'
                  ? undefined
                  : spatialDataControlState.nuclei,
                nucleusSegmentation,
              )}
              onClose={() => {
                setRegionViewOpen(false)
              }}
            />
          ) : null}
          {linkedSections.length === 0 ? null : (
            <MainSectionHeader
              name={mainSectionName}
              fullName={loadedDatasetName}
              image={
                morphologyImage === null && flatMorphologyImage === null
                  ? null
                  : (layerPanel.sections.find((section) => section.id === 'image') ??
                    null)
              }
            />
          )}
        </div>
        {linkedSections.length === 0 ? null : (
          <LinkedSections
            panels={linkedSections}
            store={readyCollection === null ? ownPanelsStore : collectionPreviewStore}
            channel={linkedViewChannel}
            openUrl={loadedDatasetUrl}
            coloring={sectionColoring}
            cellPointScale={cellPointScale}
            imageOpacity={imageLayerOpacity}
            hoverTooltips={showHoverTooltips}
            onOpen={handleSelectCollectionEntry}
            onClose={(panel) => {
              setComparePanels(withoutPanel(linkedSections, panel))
            }}
            onLinkChange={(panel, link) => {
              setComparePanels(withPanel(linkedSections, panel, { link }))
            }}
            onViewReport={handlePanelViewReport}
            onPanelChange={handlePanelChange}
            imageLoaders={panelImageLoaders}
            mainChannels={mainImageChannels}
            boundaryLoaders={panelBoundaryLoaders}
            transcriptLoaders={stackTranscriptLoaders}
            transcriptPointLimit={transcriptExactPointLimit}
            boundaryCellLimit={boundaryCellLimit}
            cellFillOpacity={cellFillOpacity}
            cellBoundaryOpacity={cellBoundaryOpacity}
            simplifyOutlines={simplifyOutlines}
            screenshot={panelScreenshot}
            annotationSets={annotationGroupOptions}
            toolLoaders={panelToolReaders}
            lensRadius={magicLensRadiusMicrometers}
            onShowGene={showGene}
            matrixLabel={expressionMatrixPath}
            unitLabel={dataUnitLabel}
            channelSets={channelSets}
          />
        )}
      </div>
      {sectionStackShown ? (
        <SectionStackViewer
          key={stackedSections[0]?.entry.coordinateSystem}
          sections={stackedSections}
          store={collectionPreviewStore}
          coloring={sectionColoring}
          cellPointScale={cellPointScale}
          hoverTooltips={showHoverTooltips}
          screenshot={screenshotRunner}
          initialView={stackView}
          onViewChange={handleStackViewChange}
          onOpenSection={handleOpenStackSection}
          imageLoaders={panelImageLoaders}
          mainChannels={mainImageChannels}
          boundaryLoaders={panelBoundaryLoaders}
          boundaryCellLimit={boundaryCellLimit}
          cellBoundaryOpacity={cellBoundaryOpacity}
          transcriptLoaders={stackTranscriptLoaders}
          transcriptPointLimit={transcriptExactPointLimit}
          onClose={() => {
            setSectionStackCollectionUrl(null)
          }}
        />
      ) : null}
      {showStartScreen ? (
        <StartScreen
          open={datasetInfo.open}
          library={datasetLibrary}
          error={loadState.status === 'error' ? loadState.error : null}
        />
      ) : null}
      <div className="viewer-toasts">
        {pendingDatasetLoadState.status === 'error' ? (
          <DatasetLoadToast
            failedUrl={pendingDatasetLoadState.url}
            error={pendingDatasetLoadState.error}
            openDatasetName={loadedDatasetName}
            onDismiss={() => {
              setPendingDatasetLoadState(IDLE_DATASET_LOAD_STATE)
              // Focus goes back to the dataset name, where the load started,
              // not to the page as the toast goes (a11y-ui review ISS-038).
              document.querySelector<HTMLElement>('.shell-dataset-name')?.focus()
            }}
          />
        ) : null}
        <UndoToast store={undoToast} />
      </div>
    </section>
  )
  const skipLink = (
    <a
      className="skip-link"
      href="#viewer-heading"
      onClick={(event) => {
        event.preventDefault()
        focusSpatialView(document)
      }}
    >
      Skip To Spatial View
    </a>
  )

  // The top bar is the page's banner and the body its main landmark
  // (ShellLayout; a11y-ui review ISS-048).
  return (
    <div className="app-shell">
      {skipLink}
      <ShellLayout
        topBar={topBar}
        info={datasetInfo}
        library={datasetLibrary}
        settings={viewSettings}
        layerPanel={layerPanel}
        layersInactive={showStartScreen}
        image={imageSection}
        cells={cellsSection}
        transcripts={transcriptsSection}
        annotations={annotationsSection}
        segmentation={
          platformAdapter.capabilities.segmentationImport ? segmentationSection : null
        }
        segmentRegion={
          platformAdapter.capabilities.segmentationImport ? null : segmentRegion.model
        }
        cards={cards}
        embedding={shellPanelAvailability.embedding ? embedding : null}
        plots={plotsAvailable ? plots : null}
        query={queryAvailable ? cellQuery : null}
        python={pythonConsole.model}
        panels={shellPanels}
        onPanelsChange={setShellPanels}
        layerReveal={layerReveal}
        storeStructure={
          <LazyStoreStructureDrawer
            store={storeStructure}
            onLoad={handleLoadFromFolder}
          />
        }
        collection={
          datasetCollection.state.status === 'idle' ? null : (
            <CollectionBar
              state={datasetCollection.state}
              loadedUrl={loadedDatasetUrl}
              // The dataset being loaded, not what the address field holds.
              pendingUrl={loadingDatasetUrl}
              onSelect={handleSelectCollectionEntry}
              onClose={datasetCollection.close}
              view={collectionView}
              onViewChange={setCollectionView}
              order={{ value: collectionOrder, onChange: setCollectionOrder }}
              contrast={{ value: collectionContrast, onChange: setCollectionContrast }}
              previewSize={{
                value: collectionPreviewSize,
                onChange: setCollectionPreviewSize,
              }}
              previewReading={{
                all: collectionPreviewsReadAll,
                onChange: (all) => {
                  setCollectionPreviewsReadAll(all)
                  writeReadAllCollectionPreviews(all)
                },
              }}
              previews={{
                store: collectionPreviewStore,
                genes: collectionPreviewGenes,
                colorScale: geneExpressionColorScale,
                scaleRange: geneExpressionScaleRange,
                annotations: collectionPreviewAnnotations,
                metadata: collectionPreviewMetadata,
              }}
              beside={{
                shown: linkedSectionEntries,
                onToggle: (entry) => {
                  setComparePanels(
                    toggledPanels(
                      readyCollection,
                      loadedDatasetUrl,
                      linkedSections,
                      entry,
                      {
                        image: layerVisibility.image && morphologyImage !== null,
                        boundaries: showCellBoundaries,
                        nuclei:
                          platformAdapter.capabilities.nucleusBoundaries &&
                          showNucleusBoundaries,
                      },
                    ),
                  )
                },
              }}
              {...(stackedSections.length === 0
                ? {}
                : {
                    stack: {
                      sectionCount: stackedSections.length,
                      shown: sectionStackShown,
                      onToggle: () => {
                        setSectionStackCollectionUrl(
                          sectionStackShown ? null : openCollectionUrl,
                        )
                        if (!sectionStackShown) {
                          setCellViewDatasetUrl(null)
                          setRegionViewDatasetUrl(null)
                        }
                      },
                    },
                  })}
            />
          )
        }
      >
        {viewerRegion}
      </ShellLayout>
    </div>
  )
}

function selectionGeneExpressionStatus(
  selectedGenes: readonly string[],
  state: GeneExpressionState<StructuredLoadError>,
): CellGeneExpressionStatus {
  if (selectedGenes.length === 0) {
    return {
      status: 'idle',
      message: 'Select a gene or gene set to load expression.',
    }
  }

  if (state.status === 'loading') {
    return {
      status: 'loading',
      message: 'Loading selected-gene expression.',
    }
  }

  if (state.status === 'waiting') {
    return {
      status: 'unavailable',
      message: state.message,
    }
  }

  if (state.status === 'error') {
    return {
      status: 'error',
      message: formatStructuredError(state.error),
    }
  }

  if (state.status === 'ready') {
    return {
      status: 'unavailable',
      message:
        'Selected-gene expression is loaded, but no expression value matched this selection.',
    }
  }

  return {
    status: 'idle',
    message: 'Expression will load after the spatial view is ready.',
  }
}

function boundarySelectionGeneExpressionStatus(
  baseStatus: CellGeneExpressionStatus,
  geneExpressionState: GeneExpressionState<StructuredLoadError>,
  projectionState: VisiumHdExpressionProjectionState,
): CellGeneExpressionStatus {
  if (geneExpressionState.status !== 'ready') {
    return baseStatus
  }

  if (projectionState.status === 'loading') {
    return {
      status: 'loading',
      message: `Projecting selected-gene expression onto ${projectionState.boundaryCellCount.toLocaleString()} cells using ${formatMappingRowsScope(
        projectionState.rowBudget,
      )}.`,
    }
  }

  if (projectionState.status === 'unavailable') {
    return {
      status: 'unavailable',
      message: projectionState.reason,
    }
  }

  if (projectionState.status === 'error') {
    return {
      status: 'error',
      message: formatStructuredError(projectionState.error),
    }
  }

  if (projectionState.status === 'ready') {
    return {
      status: 'unavailable',
      message:
        'Selected-gene expression was projected, but no expression value matched this cell.',
    }
  }

  return {
    status: 'unavailable',
    message: 'Selected-gene bin expression is loaded. Cell projection is pending.',
  }
}

interface H5adAnnotationDataset {
  annotations(options?: {
    readonly groupId?: string
    readonly signal?: AbortSignal
  }): Promise<readonly Annotation[]>
}

interface H5adEmbeddingDataset {
  embeddings(options?: {
    readonly kind?: string
    readonly signal?: AbortSignal
  }): Promise<readonly AnalysisEmbedding[]>
}

interface H5adMetadataTrackDataset {
  metadataTrackValues(
    trackId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly ContinuousCellMetadataValue[]>
}

interface H5adGeneSearchDataset {
  geneSearchAliases(
    column: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ReadonlyMap<string, string>>
}

interface H5adExpressionGenesDataset {
  expressionGenes(
    matrix: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{
    readonly genes: readonly string[]
    readonly aliases: ReadonlyMap<string, string>
  }>
}

function isH5adAnnotationDataset(dataset: unknown): dataset is H5adAnnotationDataset {
  return hasFunction(dataset, 'annotations')
}

function isH5adEmbeddingDataset(dataset: unknown): dataset is H5adEmbeddingDataset {
  return hasFunction(dataset, 'embeddings')
}

function isH5adMetadataTrackDataset(
  dataset: unknown,
): dataset is H5adMetadataTrackDataset {
  return hasFunction(dataset, 'metadataTrackValues')
}

function isH5adGeneSearchDataset(dataset: unknown): dataset is H5adGeneSearchDataset {
  return hasFunction(dataset, 'geneSearchAliases')
}

function isH5adExpressionGenesDataset(
  dataset: unknown,
): dataset is H5adExpressionGenesDataset {
  return hasFunction(dataset, 'expressionGenes')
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

function imageFitExtentFromMorphologyImage(image: MorphologyImage | null): BBox | null {
  if (image === null) {
    return null
  }

  const loader = image.loader

  return {
    minX: micrometers(0),
    maxX: micrometers(loader.imageWidth * loader.units.micrometersPerPixel),
    minY: micrometers(0),
    maxY: micrometers(loader.imageHeight * micrometersPerPixelY(loader.units)),
  }
}

function nonGeneColorMode(mode: ObservationColorMode | undefined): ObservationColorMode {
  return mode === undefined || mode === 'gene-expression' ? 'transcript-count' : mode
}

interface PendingAnnotationGroups {
  readonly datasetUrl: string
  // The dataset open when the sets were kept, shown until the next one loads.
  readonly openUrl: string | null
  readonly groupIds: readonly string[]
  // A link's class colours (classColors=), which the set's classes take in
  // place of the ones they open with.
  readonly annotationColors: Readonly<Record<string, string>> | undefined
  readonly hiddenAnnotationIds: readonly string[] | undefined
  readonly shownAnnotationIds: readonly string[] | undefined
  readonly hiddenAnnotationSetIds: readonly string[] | undefined
  readonly switchColorMode: boolean
  // A dataset manifest's or collection's `defaults.annotationSet`, which
  // names the set by its ID or its label.
  readonly namedBy?: 'dataset manifest' | 'collection'
}

function pendingAnnotationGroupsFor(
  state: ShareableState,
  openUrl: string | null = null,
): PendingAnnotationGroups {
  return {
    datasetUrl: state.datasetUrl?.trim() ?? '',
    openUrl,
    groupIds: state.annotationGroupIds ?? [],
    annotationColors: state.annotationColors,
    hiddenAnnotationIds: state.hiddenAnnotationIds,
    shownAnnotationIds: state.shownAnnotationIds,
    hiddenAnnotationSetIds: state.hiddenAnnotationSetIds,
    switchColorMode:
      state.linkVersion === undefined && state.observationColorMode === undefined,
  }
}

// `#rrggbb` as an outline colour, a little translucent like the default
// outline.
function hexOutlineColor(hex: string): [number, number, number, number] {
  const value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : DEFAULT_SEGMENTATION_OUTLINE_COLOR

  return [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
    230,
  ]
}
