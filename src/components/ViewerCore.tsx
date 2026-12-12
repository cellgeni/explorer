import { DeckGL } from '@deck.gl/react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { removeDeckFromTabOrder } from './deckTabOrder'
import { ReleasingDeck } from './releasingDeck'
import type { LinkedViewChannel } from './linkedView'
import { LabelRasterCanvas } from './LabelRasterCanvas'
import { MorphologyCanvas } from './MorphologyCanvas'
import { visibleMorphologyChannels } from './morphologyCanvasChannels'
import { screenshotLayerOptions } from '../features/screenshot/screenshotDeck'
import { useSingleKeyShortcuts } from '../features/shell/singleKeyShortcuts'
import {
  screenshotMeasurement,
  screenshotSelectionPaths,
} from '../features/screenshot/screenshotOverlay'
import {
  SCREENSHOT_DEFAULT_TILE_REQUESTS,
  screenshotFrame,
} from '../features/screenshot/screenshotPlan'
import type { ScreenshotRunner } from '../features/screenshot/screenshotRunner'
import type { ScreenshotSnapshot } from '../features/screenshot/screenshotRun'
import { LoadingIndicator, type LoadingTaskSummary } from './AppStatusPanels'
import { CloseIcon, FitIcon, IconButton, MinusIcon, PlusIcon } from './ui'
import { useKeepFocus } from './ui/useKeepFocus'
import { useEscapeHidesTip } from './ui/useEscapeHidesTip'
import { hoverCardsKey } from './viewerHoverModel'
import { ViewerLegend } from './ViewerLegend'
import { ViewerSelectionOverlay } from './ViewerSelectionOverlay'
import { ViewerMinimap } from './ViewerMinimap'
import { ViewerAxes } from './ViewerAxes'
import { viewerAxesModel } from './viewerAxesModel'
import { cloneLayers, noWebgl2Notice, useDeckDeviceLoss } from './useDeckDeviceLoss'
import { useCellPointColors } from './useCellPointColors'
import { outlineGeometryForPixels, useOutlineDetail } from './useOutlineDetail'
import {
  minimapDrawsImage,
  minimapIndexPoints,
  minimapLayout,
  minimapPoints,
} from './viewerMinimapModel'
import {
  selectionOverlayModel,
  type ViewerSelectionHighlight,
} from './viewerSelectionModel'
import type { ViewerLegendSection } from './viewerLegendTypes'
import type { LegendPlacement } from './viewerLegendPlacement'
import {
  CellBoundaryHoverTooltip,
  GridCellHoverTooltip,
  OverviewCellHoverTooltip,
  TranscriptHoverTooltip,
} from './viewerHoverTooltips'
import {
  cellForDeckCoordinate,
  isCellBoundaryDatum,
  isGridCellDatum,
  isOverviewCellDatum,
  isTranscriptAggregateDatum,
  isTranscriptPointDatum,
  nucleusIdsByCellId,
  nucleusOrdinal,
  pickedNucleusBoundary,
  pickedSegmentationPreview,
} from './viewerPicking'
import { MagicLensOverlay } from './viewerMagicLensOverlay'
import { magicLensOverlayModel } from './viewerMagicLensModel'
import {
  bboxFromCircle,
  equivalentViewState,
  equivalentViewportSize,
  formatMouseCoordinate,
  mergeInitialViewState,
  normaliseViewState,
  pointerEventToDataPoint,
  viewStateFromKeyboardEvent,
  ZOOM_STEP,
  viewStateKey,
  type MouseCoordinate,
} from './viewerNavigation'
import {
  createGridCellRenderLods,
  isRenderLodGridCell,
  selectGridCellsForRenderLod,
} from './viewerGridCellIndex'
import {
  countGridCellsInBbox,
  EMPTY_GRID_CELL_COLUMNS,
  gridCellCenterXAt,
  gridCellCenterYAt,
  gridCellIndicesInBbox,
  gridCellTileIndex,
  type GridCellColumns,
} from '../rendering/gridCellColumns'
import {
  createGridCellStyler,
  gridCellRenderSelection,
  packGridCellCenters,
  packGridCellColors,
  packGridCells,
} from '../rendering/gridCellRenderer'
import {
  dataPointsToBbox,
  dataPointsToPathOverlay,
  hasMinimumPointStep,
  roiBboxToScreenRect,
  roiSelectionFromBox,
  roiSelectionToScreenPath,
  roiSelectionFromLasso,
  type RoiDraft,
} from './viewerRoiInteraction'
import type { RoiEdit } from './viewerRoiEditing'
import { useRoiEditing } from './useRoiEditing'
import { MeasurementOverlay, type MeasurementState } from './viewerMeasurementOverlay'
import { announce } from './ui/announce'
import { readViewportMessage, viewportErrorTexts } from './viewerStatus'
import {
  createCellBoundaryLayerGeometry,
  createCellBoundaryLayerStyle,
  createOverviewLayers,
  expressingElementsByScore,
  spatialOverviewView,
} from '../rendering/deckLayers'
import {
  FIT_FALLBACK_VIEWPORT,
  FIT_PADDING_PIXELS,
  extentKey,
  fitExtentViewState,
  overviewFitExtent,
  viewStateForBbox,
  type DeckExtent,
} from '../rendering/overviewViewState'
import {
  DEFAULT_OVERVIEW_RENDER_CELL_LIMIT,
  estimateOverviewCellCountInBbox,
  overviewCellsExtentBbox,
} from '../rendering/cellAggregation'
import {
  cellPointFilterValues,
  cellPointRanks,
  cellPointSampleFraction,
  packCellPointGeometry,
} from '../rendering/cellPointStyle'
import {
  EMPTY_PYTHON_OVERLAY,
  hidePythonCells,
  pythonCellHidden,
  type PythonOverlay,
} from '../rendering/pythonOverlay'
import { pythonHighlightDraws } from '../rendering/pythonHighlightLayer'
import {
  countOverviewCellsInBbox,
  overviewCellIndexFor,
  overviewCellIndicesNear,
} from '../rendering/overviewCellIndex'
import { morphologyViewportBbox } from '../rendering/morphologyCanvas'
import { createLabelRasterColorizer } from '../rendering/labelRasterColors'
import {
  snappedViewportClipKey,
  viewportClipBboxFromKey,
} from '../rendering/viewportClip'
import {
  annotationMembership,
  createElementObservationColorizer,
} from '../rendering/cellStyling'
import { scaleFromZoom } from '../data/coords'
import type { Color, PickingInfo, ViewStateChangeParameters } from '@deck.gl/core'
import type { BBox } from '../data/coords'
import type { RoiSelection } from '../data/roiSelection'
import type { CssViewportSize } from '../rendering/morphologyCanvas'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import {
  dismissRefusedZarrChunksNotice,
  missingZarrChunks,
  REFUSED_ZARR_CHUNKS_NOTICE,
  showsRefusedZarrChunksNotice,
  subscribeMissingZarrChunks,
} from '../zarr/zarrMissingChunks'
import type {
  FlatMorphologyCanvasImage,
  MorphologyCanvasChannel,
} from './MorphologyCanvas'
import type {
  CellBoundaryDatum,
  GeometricAnnotationDatum,
  GridCellDatum,
  OverviewCellDatum,
  TranscriptAggregateDatum,
  TranscriptPointDatum,
} from '../rendering/deckLayers'
import type { OverviewLayerOptions, OverviewViewState } from '../rendering/deckLayers'
import {
  DEFAULT_CELL_BOUNDARY_OPACITY,
  DEFAULT_CELL_FILL_OPACITY,
} from '../rendering/layerOpacity'
import type {
  AnnotationColorStyle,
  CellMetadataColorStyle,
  ObservationColorMode,
} from '../rendering/cellStyling'
import {
  DEFAULT_MICROMETERS_PER_PIXEL,
  formatMeasurementDistance,
  measurementDistanceMicrometers,
  measurementOverlayModel,
  placeMeasurementEnd,
  releaseMeasurement,
  scaleBarModel,
  viewCentreDataPoint,
  type MeasurementPlacement,
  type ScaleBarModel,
  type ScreenPoint,
} from './viewerMeasurements'
import {
  gridCellAtPoint,
  KEYBOARD_PICK_RADIUS_PIXELS,
  KEYBOARD_TRANSCRIPT_RADIUS_PIXELS,
  transcriptAtPoint,
  nearestOverviewCell,
} from './viewerKeyboardPick'
import type {
  InitialViewStateOverride,
  RoiDrawMode,
  ViewerCellBoundaryHoverDetail,
  ViewerCoordinateUnit,
  ViewerCoreProps,
  ViewerFocusRequest,
  ViewerGridCellHoverDetail,
  ViewerLabelRaster,
  ViewerLoadStatus,
  ViewerMagicLensDetail,
  ViewerMagicLensStatus,
  ViewerMagicLensSummary,
  ViewerOverviewCellHoverDetail,
  ViewerRoiRedraw,
  ViewerSelectionOutline,
  ViewerTranscriptHoverDetail,
  ViewerViewportDetail,
  ViewerImageFrame,
} from './viewerCoreTypes'
export type {
  InitialViewStateOverride,
  RoiDrawMode,
  ViewerCellBoundaryHoverDetail,
  ViewerCoordinateUnit,
  ViewerCoreProps,
  ViewerFocusRequest,
  ViewerGridCellHoverDetail,
  ViewerLabelRaster,
  ViewerLoadStatus,
  ViewerMagicLensDetail,
  ViewerMagicLensGeneSummary,
  ViewerMagicLensStatus,
  ViewerMagicLensSummary,
  ViewerOverviewCellHoverDetail,
  ViewerRoiRedraw,
  ViewerSelectionOutline,
  ViewerTranscriptHoverDetail,
  ViewerViewportDetail,
  ViewerImageFrame,
} from './viewerCoreTypes'

const OVERVIEW_CELL_CLIP_MIN_ZOOM = -2.25
const STABLE_OVERVIEW_RENDER_CLIP_ZOOM_DELTA = 3
const GRID_CELL_FULL_RENDER_LIMIT = 1_000_000
const CELL_POINT_LAYER_ID = 'cells-overview-scatter'

interface OverviewCellLookup {
  get(id: string): OverviewCellDatum | undefined
}
// How long the view keeps still before it stops counting as moving.
const VIEW_SETTLE_DELAY_MS = 200
// @deck.gl/react redraws every layer after each render of <DeckGL>, even when
// its props are unchanged. Skip those renders so ROI drags, the cursor readout,
// and hover tooltips do not redraw every cell on each pointer move.
const MemoDeckGL = memo(DeckGL) as typeof DeckGL
// deck.gl picks what is under the pointer on pointerdown, synchronously, and
// mjolnir.js drops a click whose pointerup comes more than 250 ms after its
// pointerdown, pick included. Under software WebGL (headless Chromium) the
// pick alone takes about that long on the Visium HD grid, so clicks on bins
// were often lost. A browser click has no time limit, and neither has this.
const DECK_EVENT_RECOGNIZER_OPTIONS = { click: { time: Infinity } }

const EMPTY_ANNOTATION_STYLE_COLORS: readonly AnnotationColorStyle[] = []
const EMPTY_OVERVIEW_CELLS: readonly OverviewCellDatum[] = []
const EMPTY_GEOMETRIC_ANNOTATIONS: readonly GeometricAnnotationDatum[] = []
const EMPTY_SELECTION_OUTLINES: readonly ViewerSelectionOutline[] = []
const NO_MINIMAP_POINTS: readonly (readonly [number, number])[] = []
const EMPTY_LEGEND_SECTIONS: readonly ViewerLegendSection[] = []
// Defaults for omitted props are constants, so a parent re-render that leaves
// them out does not hand deck.gl new layers.
const EMPTY_BOUNDARIES: readonly CellBoundaryDatum[] = []
const EMPTY_TRANSCRIPT_BINS: NonNullable<ViewerCoreProps['transcriptAggregateBins']> = []
const EMPTY_TRANSCRIPT_POINTS: NonNullable<ViewerCoreProps['transcriptPoints']> = []
const EMPTY_IMAGE_CHANNELS: NonNullable<ViewerCoreProps['imageChannels']> = []
const EMPTY_LOADING_TASKS: readonly LoadingTaskSummary[] = []

export function ViewerCore({
  cells = EMPTY_OVERVIEW_CELLS,
  fitCells,
  expressionElements = EMPTY_OVERVIEW_CELLS,
  geneExpressionActive = false,
  geneExpressionOverlayEnabled = true,
  boundaries = EMPTY_BOUNDARIES,
  nucleusBoundaries = EMPTY_BOUNDARIES,
  segmentationPreview = EMPTY_BOUNDARIES,
  segmentationPreviewOpacity = 1,
  cellBoundaryHoverEnabled = false,
  labelRaster = null,
  hoverTooltipsEnabled = true,
  keyboardFocusable = true,
  overviewCellSourceLabel = 'Xenium',
  gridCells = EMPTY_GRID_CELL_COLUMNS,
  fitGridCells,
  fitImageExtent = null,
  transcriptAggregateBins = EMPTY_TRANSCRIPT_BINS,
  transcriptPoints = EMPTY_TRANSCRIPT_POINTS,
  geometricAnnotations = EMPTY_GEOMETRIC_ANNOTATIONS,
  imageLoader = null,
  imageChannels = EMPTY_IMAGE_CHANNELS,
  imageFrame = null,
  flatImage = null,
  imageOpacity = 1,
  cellLayersVisible = true,
  cellFillOpacity = DEFAULT_CELL_FILL_OPACITY,
  cellBoundaryOpacity = DEFAULT_CELL_BOUNDARY_OPACITY,
  cellPointScale = 1,
  pointSizeFullViewScale = 1,
  trueSizePoints = false,
  simplifyOutlines = true,
  cellPointPickable = true,
  transcriptOpacity = 1,
  transcriptPointSize = 2,
  observationColorMode = 'transcript-count',
  annotationStyleColors = EMPTY_ANNOTATION_STYLE_COLORS,
  cellMetadataTrack = null,
  loadingTasks = EMPTY_LOADING_TASKS,
  onCancelLoadingTask,
  legendSections = EMPTY_LEGEND_SECTIONS,
  legend = true,
  legendMovable = true,
  showZoomLevel = false,
  selectionHighlight = null,
  onClearSelection,
  onLegendCategoryVisibilityChange,
  onLegendShowMore,
  pythonOverlay = EMPTY_PYTHON_OVERLAY,
  onLegendPythonClear,
  coordinateUnit = 'um',
  measurementEnabled = false,
  measurementUnit = 'um',
  measurementResetKey = 0,
  micrometersPerPixel = DEFAULT_MICROMETERS_PER_PIXEL,
  physicalUnitLabel = 'µm',
  status = 'idle',
  imageStatus = 'idle',
  boundaryStatus = 'idle',
  errorMessage,
  imageErrorMessage,
  boundaryErrorMessage,
  roiMode = 'idle',
  roiBbox = null,
  roiSelection = null,
  selectionOutlines = EMPTY_SELECTION_OUTLINES,
  roiRedraw = null,
  magicLensActive = false,
  magicLensRadiusMicrometers = 80,
  magicLensStatus = 'idle',
  magicLensSummary = null,
  initialViewStateOverride,
  viewResetKey,
  focusRequest = null,
  linkedView = null,
  navigationControls = false,
  minimap = false,
  axes = false,
  scaleBar = true,
  fitRequestKey = 0,
  screenshot = null,
  overviewRenderCellLimit,
  movingOverviewRenderCellLimit,
  clipOverviewCellsToViewport = true,
  maxConcurrentTileRequests,
  tileCacheMaxTiles,
  onImageTileError,
  onTileCacheEviction,
  onViewportChange,
  onCellClick,
  onPointPick,
  onCellBoundaryClick,
  onGridCellClick,
  onTranscriptHover,
  onTranscriptClick,
  onRoiComplete,
  onRoiEdit,
  onMagicLensMove,
  onMagicLensLeave,
}: ViewerCoreProps) {
  const viewFitCells = fitCells ?? cells
  const viewFitGridCells = fitGridCells ?? gridCells
  const fitExtent = useMemo(
    () => overviewFitExtent(viewFitCells, viewFitGridCells, fitImageExtent),
    [fitImageExtent, viewFitCells, viewFitGridCells],
  )
  // Without an image the minimap shows where the cells (or bins) are.
  const minimapImageless = !minimapDrawsImage(imageLoader, imageChannels, flatImage)
  const minimapDots = useMemo(
    () =>
      !minimap || !minimapImageless
        ? NO_MINIMAP_POINTS
        : viewFitCells.length > 0
          ? minimapPoints(viewFitCells, (cell) => [
              cell.position[0] ?? 0,
              cell.position[1] ?? 0,
            ])
          : minimapIndexPoints(viewFitGridCells.length, (index) => [
              gridCellCenterXAt(viewFitGridCells, index),
              -gridCellCenterYAt(viewFitGridCells, index),
            ]),
    [minimap, minimapImageless, viewFitCells, viewFitGridCells],
  )
  const resetKey =
    viewResetKey === undefined
      ? `${extentKey(fitExtent)}|${
          initialViewStateOverride === undefined
            ? 'fit'
            : viewStateKey(
                mergeInitialViewState(
                  fitExtentViewState(fitExtent),
                  initialViewStateOverride,
                ),
              )
        }`
      : String(viewResetKey)

  return (
    <ViewerSurface
      cells={cells}
      expressionElements={expressionElements}
      geneExpressionActive={geneExpressionActive}
      geneExpressionOverlayEnabled={geneExpressionOverlayEnabled}
      boundaries={boundaries}
      nucleusBoundaries={nucleusBoundaries}
      segmentationPreview={segmentationPreview}
      segmentationPreviewOpacity={segmentationPreviewOpacity}
      cellBoundaryHoverEnabled={cellBoundaryHoverEnabled}
      labelRaster={labelRaster}
      hoverTooltipsEnabled={hoverTooltipsEnabled}
      keyboardFocusable={keyboardFocusable}
      overviewCellSourceLabel={overviewCellSourceLabel}
      gridCells={gridCells}
      viewportCountGridCells={viewFitGridCells}
      transcriptAggregateBins={transcriptAggregateBins}
      transcriptPoints={transcriptPoints}
      geometricAnnotations={geometricAnnotations}
      imageLoader={imageLoader}
      imageChannels={imageChannels}
      imageFrame={imageFrame}
      flatImage={flatImage}
      imageOpacity={imageOpacity}
      cellLayersVisible={cellLayersVisible}
      cellFillOpacity={cellFillOpacity}
      cellBoundaryOpacity={cellBoundaryOpacity}
      cellPointScale={cellPointScale}
      pointSizeFullViewScale={pointSizeFullViewScale}
      trueSizePoints={trueSizePoints}
      simplifyOutlines={simplifyOutlines}
      cellPointPickable={cellPointPickable}
      transcriptOpacity={transcriptOpacity}
      transcriptPointSize={transcriptPointSize}
      observationColorMode={observationColorMode}
      annotationStyleColors={annotationStyleColors}
      cellMetadataTrack={cellMetadataTrack}
      loadingTasks={loadingTasks}
      {...(onCancelLoadingTask === undefined ? {} : { onCancelLoadingTask })}
      legendSections={legend ? legendSections : EMPTY_LEGEND_SECTIONS}
      screenshotLegendSections={legendSections}
      legendMovable={legendMovable}
      showZoomLevel={showZoomLevel}
      selectionHighlight={selectionHighlight}
      {...(onClearSelection === undefined ? {} : { onClearSelection })}
      {...(onLegendCategoryVisibilityChange === undefined
        ? {}
        : { onLegendCategoryVisibilityChange })}
      {...(onLegendShowMore === undefined ? {} : { onLegendShowMore })}
      pythonOverlay={pythonOverlay}
      {...(onLegendPythonClear === undefined ? {} : { onLegendPythonClear })}
      coordinateUnit={coordinateUnit}
      measurementEnabled={measurementEnabled}
      measurementUnit={measurementUnit}
      measurementResetKey={measurementResetKey}
      micrometersPerPixel={micrometersPerPixel}
      physicalUnitLabel={physicalUnitLabel}
      fitExtent={fitExtent}
      initialViewStateOverride={initialViewStateOverride}
      viewResetKey={resetKey}
      focusRequest={focusRequest}
      linkedView={linkedView}
      navigationControls={navigationControls}
      minimap={minimap}
      axes={axes}
      scaleBar={scaleBar}
      minimapPoints={minimapDots}
      fitRequestKey={fitRequestKey}
      screenshot={screenshot}
      {...(overviewRenderCellLimit === undefined ? {} : { overviewRenderCellLimit })}
      {...(movingOverviewRenderCellLimit === undefined
        ? {}
        : { movingOverviewRenderCellLimit })}
      clipOverviewCellsToViewport={clipOverviewCellsToViewport}
      {...(maxConcurrentTileRequests === undefined ? {} : { maxConcurrentTileRequests })}
      {...(tileCacheMaxTiles === undefined ? {} : { tileCacheMaxTiles })}
      status={status}
      imageStatus={imageStatus}
      boundaryStatus={boundaryStatus}
      {...(errorMessage === undefined ? {} : { errorMessage })}
      {...(imageErrorMessage === undefined ? {} : { imageErrorMessage })}
      {...(boundaryErrorMessage === undefined ? {} : { boundaryErrorMessage })}
      roiMode={roiMode}
      roiBbox={roiBbox}
      roiSelection={roiSelection}
      selectionOutlines={selectionOutlines}
      roiRedraw={roiRedraw}
      magicLensActive={magicLensActive}
      magicLensRadiusMicrometers={magicLensRadiusMicrometers}
      magicLensStatus={magicLensStatus}
      magicLensSummary={magicLensSummary}
      {...(onImageTileError === undefined ? {} : { onImageTileError })}
      {...(onTileCacheEviction === undefined ? {} : { onTileCacheEviction })}
      {...(onViewportChange === undefined ? {} : { onViewportChange })}
      {...(onCellClick === undefined ? {} : { onCellClick })}
      onPointPick={onPointPick}
      {...(onCellBoundaryClick === undefined ? {} : { onCellBoundaryClick })}
      {...(onGridCellClick === undefined ? {} : { onGridCellClick })}
      {...(onTranscriptHover === undefined ? {} : { onTranscriptHover })}
      {...(onTranscriptClick === undefined ? {} : { onTranscriptClick })}
      {...(onRoiComplete === undefined ? {} : { onRoiComplete })}
      {...(onRoiEdit === undefined ? {} : { onRoiEdit })}
      {...(onMagicLensMove === undefined ? {} : { onMagicLensMove })}
      {...(onMagicLensLeave === undefined ? {} : { onMagicLensLeave })}
    />
  )
}

interface ViewerSurfaceProps {
  readonly cells: readonly OverviewCellDatum[]
  readonly expressionElements: readonly OverviewCellDatum[]
  readonly geneExpressionActive: boolean
  readonly geneExpressionOverlayEnabled: boolean
  readonly boundaries: readonly CellBoundaryDatum[]
  readonly nucleusBoundaries: readonly CellBoundaryDatum[]
  readonly segmentationPreview: readonly CellBoundaryDatum[]
  readonly segmentationPreviewOpacity: number
  readonly cellBoundaryHoverEnabled: boolean
  readonly labelRaster: ViewerLabelRaster | null
  readonly hoverTooltipsEnabled: boolean
  readonly keyboardFocusable: boolean
  readonly overviewCellSourceLabel: string
  readonly gridCells: GridCellColumns
  readonly viewportCountGridCells: GridCellColumns
  readonly transcriptAggregateBins: readonly TranscriptAggregateDatum[]
  readonly transcriptPoints: readonly TranscriptPointDatum[]
  readonly geometricAnnotations: readonly GeometricAnnotationDatum[]
  readonly imageLoader: ImagePyramidLoader | null
  readonly imageChannels: readonly MorphologyCanvasChannel[]
  readonly imageFrame: ViewerImageFrame | null
  readonly flatImage: FlatMorphologyCanvasImage | null
  readonly imageOpacity: number
  readonly cellLayersVisible: boolean
  readonly cellFillOpacity: number
  readonly cellBoundaryOpacity: number
  readonly cellPointScale: number
  readonly pointSizeFullViewScale: number
  readonly trueSizePoints: boolean
  readonly simplifyOutlines: boolean
  readonly cellPointPickable: boolean
  readonly transcriptOpacity: number
  readonly transcriptPointSize: number
  readonly observationColorMode: ObservationColorMode
  readonly annotationStyleColors: readonly AnnotationColorStyle[]
  readonly cellMetadataTrack: CellMetadataColorStyle | null
  readonly loadingTasks: readonly LoadingTaskSummary[]
  readonly onCancelLoadingTask?: (id: string) => void
  readonly legendSections: readonly ViewerLegendSection[]
  // The legend's sections whether or not Settings shows it, for screenshots.
  readonly screenshotLegendSections: readonly ViewerLegendSection[]
  readonly legendMovable: boolean
  readonly showZoomLevel: boolean
  readonly selectionHighlight: ViewerSelectionHighlight | null
  readonly onClearSelection?: () => void
  readonly onLegendCategoryVisibilityChange?: (
    id: string,
    visible: boolean,
    sectionId: string,
  ) => void
  readonly onLegendShowMore?: (sectionId: string) => void
  readonly pythonOverlay: PythonOverlay
  readonly onLegendPythonClear?: (itemId: string) => void
  readonly coordinateUnit: ViewerCoordinateUnit
  readonly measurementEnabled: boolean
  readonly measurementUnit: ViewerCoordinateUnit
  readonly measurementResetKey: number
  readonly micrometersPerPixel: number
  readonly physicalUnitLabel: string
  readonly fitExtent: DeckExtent | null
  readonly initialViewStateOverride: InitialViewStateOverride | undefined
  readonly viewResetKey: string
  readonly linkedView: LinkedViewChannel | null
  readonly focusRequest: ViewerFocusRequest | null
  readonly navigationControls: boolean
  readonly minimap: boolean
  readonly axes: boolean
  readonly scaleBar: boolean
  readonly minimapPoints: readonly (readonly [number, number])[]
  readonly fitRequestKey: number
  readonly screenshot: ScreenshotRunner | null
  readonly overviewRenderCellLimit?: number | null
  readonly movingOverviewRenderCellLimit?: number
  readonly clipOverviewCellsToViewport: boolean
  readonly maxConcurrentTileRequests?: number
  readonly tileCacheMaxTiles?: number
  readonly status: ViewerLoadStatus
  readonly imageStatus: ViewerLoadStatus
  readonly boundaryStatus: ViewerLoadStatus
  readonly errorMessage?: string
  readonly imageErrorMessage?: string
  readonly boundaryErrorMessage?: string
  readonly roiMode: RoiDrawMode
  readonly roiBbox: BBox | null
  readonly roiSelection: RoiSelection | null
  readonly selectionOutlines: readonly ViewerSelectionOutline[]
  readonly roiRedraw: ViewerRoiRedraw | null
  readonly magicLensActive: boolean
  readonly magicLensRadiusMicrometers: number
  readonly magicLensStatus: ViewerMagicLensStatus
  readonly magicLensSummary: ViewerMagicLensSummary | null
  readonly onImageTileError?: (error: Error) => void
  readonly onTileCacheEviction?: (evictedTileCount: number) => void
  readonly onViewportChange?: (detail: ViewerViewportDetail) => void
  readonly onCellClick?: (cell: OverviewCellDatum) => void
  readonly onPointPick?:
    ((point: { readonly x: number; readonly y: number }) => void) | undefined
  readonly onCellBoundaryClick?: (boundary: CellBoundaryDatum) => void
  readonly onGridCellClick?: (cell: GridCellDatum) => void
  readonly onTranscriptHover?: (detail: ViewerTranscriptHoverDetail | null) => void
  readonly onTranscriptClick?: (detail: ViewerTranscriptHoverDetail) => void
  readonly onRoiComplete?: (selection: RoiSelection) => void
  readonly onRoiEdit?: (selection: RoiSelection, edit: RoiEdit) => void
  readonly onMagicLensMove?: (detail: ViewerMagicLensDetail) => void
  readonly onMagicLensLeave?: () => void
}

function ViewerSurface({
  cells,
  expressionElements,
  geneExpressionActive,
  geneExpressionOverlayEnabled,
  boundaries,
  nucleusBoundaries,
  segmentationPreview,
  segmentationPreviewOpacity,
  cellBoundaryHoverEnabled,
  labelRaster,
  hoverTooltipsEnabled,
  keyboardFocusable,
  overviewCellSourceLabel,
  gridCells,
  viewportCountGridCells,
  transcriptAggregateBins,
  transcriptPoints,
  geometricAnnotations,
  imageLoader,
  imageChannels,
  imageFrame,
  flatImage,
  imageOpacity,
  cellLayersVisible,
  cellFillOpacity,
  cellBoundaryOpacity,
  cellPointScale,
  pointSizeFullViewScale,
  trueSizePoints,
  simplifyOutlines,
  cellPointPickable,
  transcriptOpacity,
  transcriptPointSize,
  observationColorMode,
  annotationStyleColors,
  cellMetadataTrack,
  loadingTasks,
  onCancelLoadingTask,
  legendSections,
  screenshotLegendSections,
  legendMovable,
  showZoomLevel,
  selectionHighlight,
  onClearSelection,
  onLegendCategoryVisibilityChange,
  onLegendShowMore,
  pythonOverlay,
  onLegendPythonClear,
  coordinateUnit,
  measurementEnabled,
  measurementUnit,
  measurementResetKey,
  micrometersPerPixel,
  physicalUnitLabel,
  fitExtent,
  initialViewStateOverride,
  viewResetKey,
  focusRequest,
  linkedView,
  navigationControls,
  minimap,
  axes,
  scaleBar,
  minimapPoints: minimapDots,
  fitRequestKey,
  screenshot,
  overviewRenderCellLimit,
  movingOverviewRenderCellLimit,
  clipOverviewCellsToViewport,
  maxConcurrentTileRequests,
  tileCacheMaxTiles,
  status,
  imageStatus,
  boundaryStatus,
  errorMessage,
  imageErrorMessage,
  boundaryErrorMessage,
  roiMode,
  roiBbox,
  roiSelection,
  selectionOutlines,
  roiRedraw,
  magicLensActive,
  magicLensRadiusMicrometers,
  magicLensStatus,
  magicLensSummary,
  onImageTileError,
  onTileCacheEviction,
  onViewportChange,
  onCellClick,
  onPointPick,
  onCellBoundaryClick,
  onGridCellClick,
  onTranscriptHover,
  onTranscriptClick,
  onRoiComplete,
  onRoiEdit,
  onMagicLensMove,
  onMagicLensLeave,
}: ViewerSurfaceProps) {
  const frameRef = useRef<HTMLDivElement>(null)
  // Where the legend was moved to, kept while it is hidden or has nothing to
  // show, and on narrow screens, which keep it in the stack.
  const [legendPlacement, setLegendPlacement] = useState<LegendPlacement | null>(null)
  // Dismiss takes its banner away; focus goes to the view.
  const keepFocusOnDismiss = useKeepFocus(() => frameRef.current)
  const keyboardHelpId = useId()
  const [viewport, setViewport] = useState<CssViewportSize>({
    width: 0,
    height: 0,
  })
  const viewportMeasured = viewport.width > 0 && viewport.height > 0
  // Fit uses the measured canvas (F18). Level of detail keeps measuring zoom
  // from the 720 px fit, so cells draw the same at a given scale as before.
  const fittedViewState = useMemo(
    () =>
      viewportMeasured
        ? fitExtentViewState(fitExtent, viewport, FIT_PADDING_PIXELS)
        : fitExtentViewState(fitExtent),
    [fitExtent, viewport, viewportMeasured],
  )
  const fittedViewZoom = useMemo(() => fitExtentViewState(fitExtent).zoom, [fitExtent])
  const initialViewState = useMemo(
    () => mergeInitialViewState(fittedViewState, initialViewStateOverride),
    [fittedViewState, initialViewStateOverride],
  )
  const [viewState, setViewState] = useState<OverviewViewState>(initialViewState)
  const [roiDraft, setRoiDraft] = useState<RoiDraft | null>(null)
  // A half-drawn shape belongs to the tool that started it.
  const [roiDraftMode, setRoiDraftMode] = useState(roiMode)
  if (roiDraftMode !== roiMode) {
    setRoiDraftMode(roiMode)
    setRoiDraft(null)
  }
  const [measurementState, setMeasurementState] = useState<MeasurementState>(() => ({
    resetKey: measurementResetKey,
    draft: null,
    line: null,
  }))
  // So does a half-drawn measurement: Esc turns Measure off mid-drag, and the
  // release is not seen, so turning it on again would bring the line back.
  const [measurementDraftEnabled, setMeasurementDraftEnabled] =
    useState(measurementEnabled)
  if (measurementDraftEnabled !== measurementEnabled) {
    setMeasurementDraftEnabled(measurementEnabled)
    setMeasurementState((currentState) =>
      currentState.draft === null ? currentState : { ...currentState, draft: null },
    )
  }
  const [mouseCoordinate, setMouseCoordinate] = useState<MouseCoordinate | null>(null)
  const [magicLensScreen, setMagicLensScreen] = useState<ScreenPoint | null>(null)
  const [transcriptHover, setTranscriptHover] =
    useState<ViewerTranscriptHoverDetail | null>(null)
  const [gridCellHover, setGridCellHover] = useState<ViewerGridCellHoverDetail | null>(
    null,
  )
  const [cellBoundaryHover, setCellBoundaryHover] =
    useState<ViewerCellBoundaryHoverDetail | null>(null)
  const [cellHover, setCellHover] = useState<ViewerOverviewCellHoverDetail | null>(null)
  // Escape hides the hover cards until the pointer reaches another item
  // (WCAG 1.4.13, a11y-ui review ISS-081).
  const cardsShown = !magicLensActive && hoverTooltipsEnabled
  const hoverKey = hoverCardsKey({
    transcript: transcriptHover,
    cell: cardsShown ? cellHover : null,
    gridCell: cardsShown ? gridCellHover : null,
    boundary: cardsShown ? cellBoundaryHover : null,
  })
  const [dismissedHoverKey, setDismissedHoverKey] = useState<string | null>(null)
  if (dismissedHoverKey !== null && dismissedHoverKey !== hoverKey) {
    setDismissedHoverKey(null)
  }
  const hoverCardsHidden = hoverKey !== null && hoverKey === dismissedHoverKey
  useEscapeHidesTip(hoverKey !== null && !hoverCardsHidden, () => {
    setDismissedHoverKey(hoverKey)
  })
  const pendingMouseCoordinateRef = useRef<MouseCoordinate | null>(null)
  const mouseCoordinateFrameRef = useRef<number | null>(null)
  // The first measurement of the canvas fits again, so a view set up before
  // it (against the 720 px fallback) fills the real canvas.
  const effectiveResetKey = `${viewResetKey}|${viewportMeasured ? 'measured' : 'unmeasured'}`
  const lastAppliedViewResetKeyRef = useRef(effectiveResetKey)
  const lastAppliedFocusRequestKeyRef = useRef<number | null>(null)
  const lastAppliedFitRequestKeyRef = useRef(fitRequestKey)
  const cellExtentBbox = useMemo(() => overviewCellsExtentBbox(cells), [cells])
  useEffect(() => {
    if (lastAppliedViewResetKeyRef.current === effectiveResetKey) {
      return
    }

    lastAppliedViewResetKeyRef.current = effectiveResetKey
    setViewState((currentViewState) =>
      equivalentViewState(currentViewState, initialViewState)
        ? currentViewState
        : initialViewState,
    )
  }, [effectiveResetKey, initialViewState])
  // The tooltip names F only while single-key shortcuts are on (Settings).
  const fitKey = useSingleKeyShortcuts() ? ' (F)' : ''
  const fitView = useCallback(() => {
    setViewState((currentViewState) =>
      equivalentViewState(currentViewState, fittedViewState)
        ? currentViewState
        : fittedViewState,
    )
  }, [fittedViewState])
  useEffect(() => {
    if (lastAppliedFitRequestKeyRef.current === fitRequestKey) {
      return
    }

    lastAppliedFitRequestKeyRef.current = fitRequestKey
    fitView()
  }, [fitRequestKey, fitView])
  const zoomBy = useCallback((delta: number) => {
    setViewState((currentViewState) => ({
      ...currentViewState,
      zoom: Math.min(
        currentViewState.maxZoom,
        Math.max(currentViewState.minZoom, currentViewState.zoom + delta),
      ),
    }))
  }, [])
  useEffect(() => {
    if (
      focusRequest === null ||
      lastAppliedFocusRequestKeyRef.current === focusRequest.key
    ) {
      return
    }

    lastAppliedFocusRequestKeyRef.current = focusRequest.key
    setViewState((currentViewState) => {
      const nextViewState: OverviewViewState =
        'bbox' in focusRequest
          ? viewStateForBbox(
              focusRequest.bbox,
              viewportMeasured ? viewport : FIT_FALLBACK_VIEWPORT,
              currentViewState,
            )
          : {
              ...currentViewState,
              target: [
                focusRequest.target[0],
                focusRequest.target[1],
                focusRequest.target[2],
              ],
            }

      return equivalentViewState(currentViewState, nextViewState)
        ? currentViewState
        : nextViewState
    })
  }, [focusRequest, viewport, viewportMeasured])
  // Registered sections shown beside this one follow its view, and it
  // follows theirs. Published in a layout effect, so the panels move in the
  // same frame.
  const linkedViewSource = useId()
  useLayoutEffect(() => {
    linkedView?.publish(
      { target: [viewState.target[0], viewState.target[1]], zoom: viewState.zoom },
      linkedViewSource,
    )
  }, [linkedView, linkedViewSource, viewState])
  useEffect(() => {
    if (linkedView === null) return

    return linkedView.subscribe(() => {
      const view = linkedView.getView()
      if (view === null || linkedView.source === linkedViewSource) return

      // Exactly the view given, not one within equivalentViewState's
      // half-pixel tolerance, so the panels line up.
      setViewState((currentViewState) => {
        const zoom = Math.min(
          currentViewState.maxZoom,
          Math.max(currentViewState.minZoom, view.zoom),
        )

        return currentViewState.target[0] === view.target[0] &&
          currentViewState.target[1] === view.target[1] &&
          currentViewState.zoom === zoom
          ? currentViewState
          : {
              ...currentViewState,
              target: [view.target[0], view.target[1], currentViewState.target[2]],
              zoom,
            }
      })
    })
  }, [linkedView, linkedViewSource])
  const viewportBbox = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) {
      return null
    }

    return morphologyViewportBbox(viewState, viewport)
  }, [viewState, viewport])
  // The minimap (15.4-D): the fitted extent, and moving the view to a point.
  const minimapView = useMemo(
    () => (minimap ? minimapLayout(fitExtent) : null),
    [fitExtent, minimap],
  )
  const handleMinimapNavigate = useCallback((target: readonly [number, number]) => {
    setViewState((currentViewState) => ({
      ...currentViewState,
      target: [target[0], target[1], currentViewState.target[2] ?? 0],
    }))
  }, [])
  const renderGridCellLods = useMemo(
    () => createGridCellRenderLods(gridCells),
    [gridCells],
  )
  const renderLodGridCells = useMemo(
    () => selectGridCellsForRenderLod(renderGridCellLods, viewState.zoom),
    [renderGridCellLods, viewState.zoom],
  )
  const viewportCountGridCellIndex = useMemo(
    () => gridCellTileIndex(viewportCountGridCells),
    [viewportCountGridCells],
  )
  // Grids up to GRID_CELL_FULL_RENDER_LIMIT bins are drawn whole and the GPU
  // culls bins off screen. Larger ones (exact 2 µm bins) are clipped to a
  // snapped box around the view, which only changes every half view of panning.
  const gridCellClipKey =
    renderLodGridCells.length <= GRID_CELL_FULL_RENDER_LIMIT || viewportBbox === null
      ? null
      : snappedViewportClipKey(viewportBbox)
  const renderGridCells = useMemo(
    () =>
      gridCellRenderSelection(
        renderLodGridCells,
        gridCellClipKey === null
          ? null
          : gridCellIndicesInBbox(
              gridCellTileIndex(renderLodGridCells),
              viewportClipBboxFromKey(gridCellClipKey),
            ),
      ),
    [gridCellClipKey, renderLodGridCells],
  )
  // Every overview cell stays on the GPU. Panning only changes how many of them
  // the GPU draws: cells are sampled by a fixed rank down to the render limit,
  // counted against the cells in view once the view is zoomed in.
  const overviewCellIndex = useMemo(() => overviewCellIndexFor(cells), [cells])
  const clipsCellsToViewport =
    viewportBbox !== null && viewState.zoom > OVERVIEW_CELL_CLIP_MIN_ZOOM
  const visibleCellCount = useMemo(
    () =>
      clipsCellsToViewport && viewportBbox !== null
        ? countOverviewCellsInBbox(overviewCellIndex, viewportBbox)
        : cells.length,
    [cells.length, clipsCellsToViewport, overviewCellIndex, viewportBbox],
  )
  // Without a render limit (AnnData embeddings) every cell draws, so each
  // frame of a pan or zoom would rasterise all of them. They sample down to
  // the moving limit until the view keeps still: deck.gl's own interaction
  // state ends with each wheel event, and keyboard and minimap moves have none.
  const movingRenderCellLimit =
    overviewRenderCellLimit === null &&
    movingOverviewRenderCellLimit !== undefined &&
    cells.length > movingOverviewRenderCellLimit
      ? movingOverviewRenderCellLimit
      : null
  const [settledViewState, setSettledViewState] = useState(viewState)
  useEffect(() => {
    if (movingRenderCellLimit === null || settledViewState === viewState) {
      return
    }

    const timeout = window.setTimeout(() => {
      setSettledViewState(viewState)
    }, VIEW_SETTLE_DELAY_MS)

    return () => {
      window.clearTimeout(timeout)
    }
  }, [movingRenderCellLimit, settledViewState, viewState])
  const renderCellLimit =
    movingRenderCellLimit !== null && settledViewState !== viewState
      ? movingRenderCellLimit
      : overviewRenderCellLimit
  const shouldClipRenderCells =
    clipOverviewCellsToViewport ||
    (renderCellLimit !== null &&
      viewState.zoom - fittedViewZoom >= STABLE_OVERVIEW_RENDER_CLIP_ZOOM_DELTA)
  const cellPointSample = cellPointSampleFraction(
    renderCellLimit === null
      ? null
      : (renderCellLimit ?? DEFAULT_OVERVIEW_RENDER_CELL_LIMIT),
    shouldClipRenderCells ? visibleCellCount : cells.length,
  )
  // The cell points the full view draws once the view keeps still, which
  // sizes them, so they keep their size while a moving view samples them.
  const fullViewCellPointCount =
    overviewRenderCellLimit === null
      ? cells.length
      : Math.min(
          cells.length,
          overviewRenderCellLimit ?? DEFAULT_OVERVIEW_RENDER_CELL_LIMIT,
        )
  const {
    cellIndexById,
    cellPointColors,
    cellPointStyler,
    geneExpressionPointStyleIndex,
    pythonLayers,
  } = useCellPointColors({
    cells,
    observationColorMode,
    annotationStyleColors,
    cellMetadataTrack,
    expressionElements,
    geneExpressionActive,
    pythonOverlay,
  })
  const cellPointRankValues = useMemo(() => cellPointRanks(cells.length), [cells.length])
  const cellPointGeometry = useMemo(() => packCellPointGeometry(cells), [cells])
  // Bins take an annotation or metadata colour by their barcode, as cells do
  // by their ID; gene expression colours over it. Only the drawn bins are
  // packed for the GPU, and a bin becomes an object only when it is picked.
  const gridCellStyler = useMemo(
    () =>
      createGridCellStyler({
        observationColor: createElementObservationColorizer(observationColorMode, {
          annotations: annotationStyleColors,
          metadataTrack: cellMetadataTrack,
        }),
        expressionIndex: geneExpressionPointStyleIndex,
        styleUnmatchedCells: geneExpressionActive,
      }),
    [
      annotationStyleColors,
      cellMetadataTrack,
      geneExpressionActive,
      geneExpressionPointStyleIndex,
      observationColorMode,
    ],
  )
  const gridCellCenters = useMemo(
    () => packGridCellCenters(renderGridCells),
    [renderGridCells],
  )
  const gridCellColors = useMemo(
    () => packGridCellColors(renderGridCells, gridCellStyler),
    [gridCellStyler, renderGridCells],
  )
  const gridCellPacking = useMemo(
    () => packGridCells(renderGridCells, gridCellCenters, gridCellColors, gridCellStyler),
    [gridCellCenters, gridCellColors, gridCellStyler, renderGridCells],
  )
  // The overlay draws every expressing cell at every zoom, highest scores last
  // so they stay on top where cells overlap zoomed out. Cells scoring zero are
  // left to the cell points, which already colour them. The list only changes
  // with the data, not with zoom or pan.
  const allGeneExpressionOverlayElements = useMemo(
    () =>
      geneExpressionOverlayEnabled
        ? expressingElementsByScore(expressionElements)
        : EMPTY_OVERVIEW_CELLS,
    [expressionElements, geneExpressionOverlayEnabled],
  )
  const cellById = useMemo<OverviewCellLookup>(
    () => ({
      get: (id) => {
        const index = cellIndexById.get(id)
        return index === undefined ? undefined : cells[index]
      },
    }),
    [cellIndexById, cells],
  )
  // The class names a hover shows, from the walk the colours made (EXP-326).
  const annotationClasses = useMemo(
    () => annotationMembership(annotationStyleColors),
    [annotationStyleColors],
  )
  const nucleusIdsByCell = useMemo(
    () => nucleusIdsByCellId(nucleusBoundaries),
    [nucleusBoundaries],
  )
  const cellBoundaryFillEnabled =
    (observationColorMode === 'annotations' && annotationStyleColors.length > 0) ||
    (observationColorMode === 'metadata' && cellMetadataTrack !== null) ||
    observationColorMode === 'distinct' ||
    geneExpressionActive ||
    pythonLayers.colors !== null
  // Built when the outlines change; an expression batch, a colour mode or the
  // fill turning on or off only colours it (O4).
  const readBoundaryGeometry = useMemo(
    () => createCellBoundaryLayerGeometry(boundaries),
    [boundaries],
  )
  const readNucleusGeometry = useMemo(
    () => createCellBoundaryLayerGeometry(nucleusBoundaries),
    [nucleusBoundaries],
  )
  const segmentationPreviewGeometry = useMemo(
    () =>
      segmentationPreview.length === 0
        ? undefined
        : createCellBoundaryLayerGeometry(segmentationPreview),
    [segmentationPreview],
  )
  // Large sets as drawn: simplified to the screen when zoomed out. Their
  // colours and picks are keyed by the outlines' IDs, which every level of a
  // set shares, so a new level colours nothing again.
  const boundaryLayerGeometry = useOutlineDetail(
    readBoundaryGeometry,
    viewState.zoom,
    simplifyOutlines,
  )
  const nucleusLayerGeometry = useOutlineDetail(
    readNucleusGeometry,
    viewState.zoom,
    simplifyOutlines,
  )
  const boundaryCellIds = boundaryLayerGeometry.boundaryCellIds
  const cellPointFilter = useMemo(() => {
    const outlinedCellIndices: number[] = []

    for (const cellId of boundaryCellIds) {
      const index = cellIndexById.get(cellId)

      if (index !== undefined) {
        outlinedCellIndices.push(index)
      }
    }

    return hidePythonCells(
      cellPointFilterValues(cellPointRankValues, outlinedCellIndices),
      pythonLayers,
    )
  }, [boundaryCellIds, cellIndexById, cellPointRankValues, pythonLayers])
  // Python's colour layers colour every cell, so expression draws over none;
  // cells show() hides lose their expression points too.
  const geneExpressionOverlayElements = useMemo(() => {
    if (pythonLayers.colors !== null) return EMPTY_OVERVIEW_CELLS
    if (pythonLayers.hidden === null) return allGeneExpressionOverlayElements
    return allGeneExpressionOverlayElements.filter(
      (element) => !pythonCellHidden(pythonLayers, cellIndexById.get(element.id)),
    )
  }, [allGeneExpressionOverlayElements, cellIndexById, pythonLayers])
  const pythonHighlights = useMemo(
    () => pythonHighlightDraws(pythonLayers, cellPointGeometry),
    [cellPointGeometry, pythonLayers],
  )
  // Whether a picked cell, outline or nucleus belongs to a hidden cell.
  const pickedHiddenCell = useCallback(
    (cellId: string | undefined) =>
      pythonLayers.hidden !== null &&
      cellId !== undefined &&
      pythonCellHidden(pythonLayers, cellIndexById.get(cellId)),
    [cellIndexById, pythonLayers],
  )
  const cellPointPacking = useMemo(
    () => ({
      geometry: cellPointGeometry,
      colors: cellPointColors,
      filterValues: cellPointFilter,
      sampleFraction: cellPointSample,
    }),
    [cellPointColors, cellPointFilter, cellPointGeometry, cellPointSample],
  )
  // Python's layers win over the colour mode, and hide a cell's outline and
  // raster pixels with it.
  const cellColorOverride = useMemo(
    () =>
      pythonLayers.colors === null && pythonLayers.hidden === null
        ? undefined
        : (cellId: string): Color | 'hidden' | undefined => {
            const index = cellIndexById.get(cellId)
            if (index === undefined) return undefined
            if (pythonCellHidden(pythonLayers, index)) return 'hidden'
            if (pythonLayers.colors === null) return undefined
            const offset = index * 4
            return [
              cellPointColors[offset] ?? 0,
              cellPointColors[offset + 1] ?? 0,
              cellPointColors[offset + 2] ?? 0,
              cellPointColors[offset + 3] ?? 0,
            ]
          },
    [cellIndexById, cellPointColors, pythonLayers],
  )
  // A labels raster paints each label in its cell's colour: the colour its
  // point has (as an outline's fill does when cells are coloured), or one of
  // its own for a label without a row. A new colouring only paints again.
  const labelRasterColorizer = useMemo(
    () =>
      createLabelRasterColorizer({
        cellColor: (cellId) => {
          const cell = cellById.get(cellId)

          return cell === undefined ? undefined : cellPointStyler.fillColor(cell)
        },
        ...(cellColorOverride === undefined ? {} : { cellOverride: cellColorOverride }),
      }),
    [cellById, cellColorOverride, cellPointStyler],
  )
  // An outline is coloured as its cell's point, and an expressing cell's by its
  // expression whether the outlines fill or not.
  const boundaryLayerStyle = useMemo(
    () =>
      createCellBoundaryLayerStyle(
        { boundaryCellIds },
        {
          ...(cellBoundaryFillEnabled
            ? {
                cellColor: (cellId: string) => {
                  const cell = cellById.get(cellId)

                  return cell === undefined ? undefined : cellPointStyler.fillColor(cell)
                },
              }
            : {}),
          expressionByElementId: geneExpressionPointStyleIndex.expressionByElementId,
          // Python's layers win over both, and hide outlines with their cells.
          ...(cellColorOverride === undefined ? {} : { cellOverride: cellColorOverride }),
        },
      ),
    [
      boundaryCellIds,
      cellBoundaryFillEnabled,
      cellById,
      cellColorOverride,
      cellPointStyler,
      geneExpressionPointStyleIndex,
    ],
  )
  const cellBoundaryOutlinesDrawn = labelRaster?.outlines !== false
  const overviewLayerOptions = useMemo<OverviewLayerOptions>(
    () => ({
      cellsVisible: cellLayersVisible,
      cellFillOpacity,
      cellBoundaryOpacity,
      cellPointPickable,
      cellBoundaryFillEnabled,
      cellBoundaryOutlinesDrawn,
      cellBoundaryPickable: cellBoundaryHoverEnabled,
      nucleusBoundaries,
      nucleusBoundaryGeometry: nucleusLayerGeometry,
      gridCells: gridCellPacking,
      cellBoundaryGeometry: boundaryLayerGeometry,
      cellBoundaryStyle: boundaryLayerStyle,
      geneExpressionActive,
      geneExpressionOverlayElements,
      transcriptAggregateBins,
      transcriptPoints,
      geometricAnnotations,
      transcriptOpacity,
      transcriptPointSize,
      pointSizeZoomDelta: viewState.zoom - fittedViewZoom,
      pointSizeFullViewScale,
      pointSizeCellCount: fullViewCellPointCount,
      trueSizePoints,
      cellPointScale,
      cellPointPacking,
      pythonHighlights,
      ...(segmentationPreviewGeometry === undefined
        ? {}
        : { segmentationPreviewGeometry, segmentationPreviewOpacity }),
    }),
    [
      segmentationPreviewGeometry,
      segmentationPreviewOpacity,
      cellBoundaryOpacity,
      cellLayersVisible,
      cellPointPickable,
      cellFillOpacity,
      cellBoundaryFillEnabled,
      cellBoundaryHoverEnabled,
      cellBoundaryOutlinesDrawn,
      boundaryLayerGeometry,
      boundaryLayerStyle,
      nucleusBoundaries,
      nucleusLayerGeometry,
      cellPointPacking,
      gridCellPacking,
      geneExpressionActive,
      geneExpressionOverlayElements,
      geometricAnnotations,
      transcriptAggregateBins,
      transcriptOpacity,
      transcriptPointSize,
      transcriptPoints,
      pointSizeFullViewScale,
      fullViewCellPointCount,
      trueSizePoints,
      cellPointScale,
      pythonHighlights,
      viewState.zoom,
      fittedViewZoom,
    ],
  )
  const layers = useMemo(
    () => createOverviewLayers(cells, boundaries, overviewLayerOptions),
    [boundaries, cells, overviewLayerOptions],
  )
  // A lost WebGL context draws the view again on a new canvas (EXP-325), with
  // new layers: deck.gl cannot reuse a layer its old Deck finalized.
  const deviceLoss = useDeckDeviceLoss()
  const deckGeneration = deviceLoss.generation
  const deckLayers = useMemo(
    () => (deckGeneration === 0 ? layers : cloneLayers(layers)),
    [deckGeneration, layers],
  )
  const hasCells = cells.length > 0
  const hasGridCells = gridCells.length > 0
  const hasViewportCountGridCells = viewportCountGridCells.length > 0
  const hasBoundaries = boundaries.length > 0
  const hasNucleusBoundaries = nucleusBoundaries.length > 0
  const hasImage = imageLoader !== null || imageChannels.length > 0 || flatImage !== null
  const hasGeometricAnnotations = geometricAnnotations.length > 0
  const hasSpatialData =
    hasCells ||
    hasGridCells ||
    hasBoundaries ||
    hasNucleusBoundaries ||
    hasImage ||
    hasGeometricAnnotations
  const canTrackMouseCoordinates = hasSpatialData || hasImage
  const visibleGridCellCount = useMemo(
    () =>
      viewportBbox === null
        ? viewportCountGridCells.length
        : countGridCellsInBbox(viewportCountGridCellIndex, viewportBbox),
    [viewportBbox, viewportCountGridCells.length, viewportCountGridCellIndex],
  )
  const estimatedViewportCellCount = useMemo(() => {
    if (!hasCells && hasViewportCountGridCells) {
      return visibleGridCellCount
    }

    if (!hasCells && !hasGridCells && hasBoundaries) {
      return boundaries.length
    }

    if (!hasCells && !hasGridCells && !hasBoundaries && hasNucleusBoundaries) {
      return nucleusBoundaries.length
    }

    if (viewportBbox === null) {
      return cells.length
    }

    if (viewState.zoom > OVERVIEW_CELL_CLIP_MIN_ZOOM) {
      return visibleCellCount
    }

    return estimateOverviewCellCountInBbox(cells, viewportBbox, {
      extentBbox: cellExtentBbox,
    })
  }, [
    cellExtentBbox,
    boundaries.length,
    cells,
    hasBoundaries,
    hasCells,
    hasGridCells,
    hasNucleusBoundaries,
    hasViewportCountGridCells,
    nucleusBoundaries.length,
    viewState.zoom,
    viewportBbox,
    visibleCellCount,
    visibleGridCellCount,
  ])
  const cardRoiSelection = useMemo<RoiSelection | null>(
    () => roiSelection ?? (roiBbox === null ? null : { kind: 'box', bbox: roiBbox }),
    [roiBbox, roiSelection],
  )
  // With Pan on, the card's selection has handles to move and resize it.
  const roiEditing = useRoiEditing({
    selection: cardRoiSelection,
    enabled:
      onRoiEdit !== undefined &&
      roiMode === 'idle' &&
      !measurementEnabled &&
      !magicLensActive &&
      onPointPick === undefined,
    viewState,
    viewport,
    onEdit: onRoiEdit,
  })
  const displayedRoiSelection = roiEditing.selection
  const roiScreenRect = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) {
      return null
    }

    const boxDraft = roiDraft?.kind === 'box' ? roiDraft : null

    return boxDraft === null
      ? roiBboxToScreenRect(
          displayedRoiSelection?.kind === 'box' ? displayedRoiSelection.bbox : null,
          viewState,
          viewport,
        )
      : roiBboxToScreenRect(
          dataPointsToBbox(boxDraft.start, boxDraft.current),
          viewState,
          viewport,
        )
  }, [displayedRoiSelection, roiDraft, viewState, viewport])
  const roiPathOverlay = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) {
      return null
    }

    const lassoDraft = roiDraft?.kind === 'lasso' ? roiDraft : null

    if (lassoDraft !== null) {
      return dataPointsToPathOverlay(
        [...lassoDraft.points, lassoDraft.current],
        viewState,
        viewport,
        true,
      )
    }

    if (displayedRoiSelection?.kind === 'lasso') {
      return dataPointsToPathOverlay(
        displayedRoiSelection.points,
        viewState,
        viewport,
        false,
      )
    }

    return null
  }, [displayedRoiSelection, roiDraft, viewState, viewport])
  // Saved selections other than the card's, dashed in their colours
  // (15.4-A). The card's own takes its colour from the active outline.
  const savedSelectionPaths = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return []

    return selectionOutlines.flatMap((outline) => {
      if (outline.active) return []
      const d = roiSelectionToScreenPath(outline.selection, viewState, viewport)
      return d === null ? [] : [{ id: outline.id, color: outline.color, d }]
    })
  }, [selectionOutlines, viewState, viewport])
  // A shape being drawn has the overlay colour, or after Redraw the colour of
  // the selection it will replace.
  const activeSelectionColor =
    roiDraft === null
      ? selectionOutlines.find((outline) => outline.active)?.color
      : roiRedraw?.color
  const activeSelectionStyle =
    activeSelectionColor === undefined
      ? undefined
      : ({ '--selection-color': activeSelectionColor } as CSSProperties)
  const magicLensOverlay = useMemo(
    () =>
      magicLensActive && magicLensScreen !== null
        ? magicLensOverlayModel(
            magicLensScreen,
            magicLensRadiusMicrometers,
            viewState,
            viewport,
            magicLensStatus,
            magicLensSummary,
          )
        : null,
    [
      magicLensActive,
      magicLensRadiusMicrometers,
      magicLensScreen,
      magicLensStatus,
      magicLensSummary,
      viewState,
      viewport,
    ],
  )
  const activeMeasurementDraft =
    measurementEnabled && measurementState.resetKey === measurementResetKey
      ? measurementState.draft
      : null
  const activeMeasurementLine =
    measurementState.resetKey === measurementResetKey ? measurementState.line : null
  const activeToolHint = toolHintText({
    roiMode,
    redrawName: roiRedraw?.name ?? null,
    measurementEnabled,
    magicLensActive,
    pickingPoint: onPointPick !== undefined,
  })
  const selectionOverlay = useMemo(
    () => selectionOverlayModel(selectionHighlight, viewState, viewport),
    [selectionHighlight, viewState, viewport],
  )
  const measurementOverlay = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) {
      return null
    }

    const activeMeasurement =
      activeMeasurementDraft === null
        ? activeMeasurementLine === null
          ? null
          : {
              start: activeMeasurementLine.start,
              end: activeMeasurementLine.end,
              isDraft: false,
            }
        : {
            start: activeMeasurementDraft.start,
            // An end placed by Enter draws to the view's centre (ISS-104).
            end:
              activeMeasurementDraft.placedBy === 'key'
                ? viewCentreDataPoint(viewState)
                : activeMeasurementDraft.current,
            isDraft: true,
          }

    return activeMeasurement === null
      ? null
      : measurementOverlayModel(
          activeMeasurement,
          viewState,
          viewport,
          measurementUnit,
          micrometersPerPixel,
          physicalUnitLabel,
        )
  }, [
    activeMeasurementDraft,
    activeMeasurementLine,
    measurementUnit,
    micrometersPerPixel,
    physicalUnitLabel,
    viewState,
    viewport,
  ])
  const loadingTaskIds = useMemo(
    () => new Set(loadingTasks.map((task) => task.id)),
    [loadingTasks],
  )
  // The error message last dismissed; the Issues card keeps the error, and a
  // different error is shown again. Once no load has that error (a retry,
  // another dataset), the same text later is a new failure and is shown too.
  const [dismissedViewportError, setDismissedViewportError] = useState<string | null>(
    null,
  )
  const viewportErrorMessages = {
    ...(errorMessage === undefined ? {} : { errorMessage }),
    ...(imageErrorMessage === undefined ? {} : { imageErrorMessage }),
    ...(boundaryErrorMessage === undefined ? {} : { boundaryErrorMessage }),
  }
  if (
    dismissedViewportError !== null &&
    !viewportErrorTexts(
      status,
      imageStatus,
      boundaryStatus,
      viewportErrorMessages,
    ).includes(dismissedViewportError)
  ) {
    setDismissedViewportError(null)
  }
  const readMessage = readViewportMessage(
    status,
    imageStatus,
    boundaryStatus,
    viewportErrorMessages,
    loadingTaskIds,
  )
  const viewportMessage =
    readMessage?.kind === 'error' && readMessage.text === dismissedViewportError
      ? null
      : readMessage
  // Chunks of a host that refuses missing files were read as empty (403 as
  // missing, src/zarr/zarrStores.ts); dismissed until another dataset opens.
  const refusedChunksShown = useSyncExternalStore(subscribeMissingZarrChunks, () =>
    showsRefusedZarrChunksNotice(missingZarrChunks()),
  )
  const mouseCoordinateText =
    !canTrackMouseCoordinates || mouseCoordinate === null
      ? null
      : formatMouseCoordinate(
          mouseCoordinate,
          coordinateUnit,
          micrometersPerPixel,
          physicalUnitLabel,
        )
  const zoomLevelText = formatViewportZoom(viewState.zoom)
  const navigationShown = navigationControls && canTrackMouseCoordinates
  const axesModel = useMemo(
    () =>
      !axes || !canTrackMouseCoordinates
        ? null
        : viewerAxesModel(
            viewState,
            viewport,
            coordinateUnit,
            micrometersPerPixel,
            physicalUnitLabel,
          ),
    [
      axes,
      canTrackMouseCoordinates,
      coordinateUnit,
      micrometersPerPixel,
      physicalUnitLabel,
      viewState,
      viewport,
    ],
  )
  const scaleBarView = useMemo(
    () =>
      !scaleBar ||
      !canTrackMouseCoordinates ||
      viewport.width <= 0 ||
      viewport.height <= 0
        ? null
        : scaleBarModel(
            viewState,
            viewport,
            coordinateUnit,
            micrometersPerPixel,
            physicalUnitLabel,
          ),
    [
      canTrackMouseCoordinates,
      coordinateUnit,
      micrometersPerPixel,
      physicalUnitLabel,
      scaleBar,
      viewState,
      viewport,
    ],
  )
  // Screenshots (plan 27): the view as it is when one is taken, built only
  // then. The runner never changes, so connecting it redraws nothing.
  const viewChangedAtRef = useRef(0)
  useEffect(() => {
    viewChangedAtRef.current = performance.now()
  }, [viewState])
  const activeSelectionOutlineColor = selectionOutlines.find(
    (outline) => outline.active,
  )?.color
  const screenshotSnapshotRef = useRef<() => ScreenshotSnapshot | null>(() => null)
  useLayoutEffect(() => {
    screenshotSnapshotRef.current = () => {
      if (!viewportMeasured || !canTrackMouseCoordinates) return null
      const frame = screenshotFrame(viewport)
      const placed = frameRef.current?.getBoundingClientRect()

      return {
        ...(placed === undefined ? {} : { origin: { x: placed.left, y: placed.top } }),
        viewState,
        viewport: frame,
        image: {
          channels: visibleMorphologyChannels(imageLoader, imageChannels),
          flatImage,
          opacity: imageOpacity,
        },
        layers: hasSpatialData
          ? (scale) =>
              createOverviewLayers(
                cells,
                boundaries,
                screenshotLayerOptions({
                  ...overviewLayerOptions,
                  cellBoundaryGeometry: outlineGeometryForPixels(
                    readBoundaryGeometry,
                    boundaryLayerGeometry,
                    viewState.zoom,
                    scale,
                  ),
                  nucleusBoundaryGeometry: outlineGeometryForPixels(
                    readNucleusGeometry,
                    nucleusLayerGeometry,
                    viewState.zoom,
                    scale,
                  ),
                }),
              )
          : null,
        overlays: {
          scaleBar: scaleBarModel(
            viewState,
            frame,
            coordinateUnit,
            micrometersPerPixel,
            physicalUnitLabel,
          ),
          axes: viewerAxesModel(
            viewState,
            frame,
            coordinateUnit,
            micrometersPerPixel,
            physicalUnitLabel,
          ),
          legend: screenshotLegendSections,
          selections: screenshotSelectionPaths(
            selectionOutlines,
            displayedRoiSelection,
            activeSelectionOutlineColor ?? null,
            viewState,
            frame,
          ),
          measurement: screenshotMeasurement(
            activeMeasurementLine,
            viewState,
            frame,
            measurementUnit,
            micrometersPerPixel,
            physicalUnitLabel,
          ),
        },
        cells: hasCells
          ? {
              inView: visibleCellCount,
              onScreen: Math.min(
                visibleCellCount,
                Math.round(visibleCellCount * cellPointSample),
              ),
            }
          : null,
        unitLabel: physicalUnitLabel,
        maxConcurrentTileRequests:
          maxConcurrentTileRequests ?? SCREENSHOT_DEFAULT_TILE_REQUESTS,
        viewChangedAt: viewChangedAtRef.current,
      }
    }
  })
  useEffect(
    () => screenshot?.connect(() => screenshotSnapshotRef.current()),
    [screenshot],
  )
  const flushMouseCoordinate = useCallback(() => {
    mouseCoordinateFrameRef.current = null
    setMouseCoordinate(pendingMouseCoordinateRef.current)
  }, [])
  const scheduleMouseCoordinate = useCallback(
    (coordinate: MouseCoordinate | null) => {
      pendingMouseCoordinateRef.current = coordinate

      if (typeof window.requestAnimationFrame !== 'function') {
        setMouseCoordinate(coordinate)
        return
      }

      if (mouseCoordinateFrameRef.current === null) {
        mouseCoordinateFrameRef.current =
          window.requestAnimationFrame(flushMouseCoordinate)
      }
    },
    [flushMouseCoordinate],
  )
  const clearMouseCoordinate = useCallback(() => {
    pendingMouseCoordinateRef.current = null

    if (mouseCoordinateFrameRef.current !== null) {
      window.cancelAnimationFrame(mouseCoordinateFrameRef.current)
      mouseCoordinateFrameRef.current = null
    }

    setMouseCoordinate(null)
  }, [])

  const handleViewStateChange = useCallback(
    ({ viewState: nextViewState }: ViewStateChangeParameters) => {
      const normalizedViewState = normaliseViewState(nextViewState)

      setViewState((currentViewState) =>
        equivalentViewState(currentViewState, normalizedViewState)
          ? currentViewState
          : normalizedViewState,
      )
    },
    [],
  )
  // A finished line's length is said, as its label is drawn over the canvas
  // only (a11y-ui review ISS-104).
  const applyMeasurementPlacement = useCallback(
    (placement: MeasurementPlacement) => {
      setMeasurementState({ resetKey: measurementResetKey, ...placement })
      if (placement.line === null) return

      const distance = formatMeasurementDistance(
        measurementDistanceMicrometers(placement.line),
        measurementUnit,
        micrometersPerPixel,
        physicalUnitLabel,
      )
      announce(`Measured ${distance}.`)
    },
    [measurementResetKey, measurementUnit, micrometersPerPixel, physicalUnitLabel],
  )
  const handleKeyboardNavigation = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        event.key === 'Escape' &&
        activeToolHint === null &&
        selectionHighlight !== null &&
        onClearSelection
      ) {
        event.preventDefault()
        onClearSelection()
        return
      }

      if (!canTrackMouseCoordinates) {
        return
      }

      // Enter does what a click at the crosshair would (15.5-D): with Box
      // selection it selects the view, with Measure it places an end of the
      // line (ISS-104), otherwise it opens the bin or cell nearest the centre.
      if (event.key === 'Enter') {
        if (measurementEnabled) {
          event.preventDefault()
          const placement = placeMeasurementEnd(
            activeMeasurementDraft,
            viewCentreDataPoint(viewState),
            viewState,
            'key',
          )
          applyMeasurementPlacement(placement)
          if (placement.line === null) {
            announce(
              activeMeasurementDraft === null
                ? 'First end placed. Move the view to the other end and press Enter.'
                : 'Move the view to the other end, then press Enter.',
            )
          }
          return
        }

        if (roiMode === 'box') {
          if (viewportBbox !== null && onRoiComplete !== undefined) {
            event.preventDefault()
            onRoiComplete({ kind: 'box', bbox: viewportBbox })
          }
          return
        }

        if (activeToolHint !== null) return

        const [x = 0, deckY = 0] = viewState.target
        const scale = scaleFromZoom(viewState.zoom)
        if (event.shiftKey) {
          event.preventDefault()
          const picked = transcriptAtPoint(
            transcriptPoints,
            transcriptAggregateBins,
            x,
            deckY,
            KEYBOARD_TRANSCRIPT_RADIUS_PIXELS / scale,
          )
          if (picked === null) {
            announce('No transcript at the centre of the view.')
          } else {
            onTranscriptClick?.({
              ...picked,
              screen: { x: viewport.width / 2, y: viewport.height / 2 },
            })
          }
          return
        }

        // Hidden cells and bins cannot be picked (15.2-C).
        if (!cellLayersVisible) return

        const reach = KEYBOARD_PICK_RADIUS_PIXELS / scale
        const bin = gridCellAtPoint(renderLodGridCells, x, -deckY)

        if (bin !== null && onGridCellClick !== undefined) {
          event.preventDefault()
          onGridCellClick(bin)
          return
        }

        const cell = nearestOverviewCell(
          overviewCellIndex,
          cells,
          x,
          -deckY,
          reach,
          pythonLayers.hidden === null
            ? undefined
            : (index) => pythonCellHidden(pythonLayers, index),
        )

        if (cell !== null && onCellClick !== undefined) {
          event.preventDefault()
          onCellClick(cell)
          return
        }
        // Said, as the miss is not seen (a11y-ui review ISS-080).
        if (onCellClick !== undefined || onGridCellClick !== undefined) {
          announce(
            'Nothing at the centre of the view. Pan with the arrow keys, or zoom out with minus.',
          )
        }
        return
      }

      const nextViewState = viewStateFromKeyboardEvent(event, viewState, initialViewState)

      if (nextViewState === null) {
        return
      }

      event.preventDefault()
      setViewState((currentViewState) =>
        equivalentViewState(currentViewState, nextViewState)
          ? currentViewState
          : nextViewState,
      )
    },
    [
      activeMeasurementDraft,
      applyMeasurementPlacement,
      canTrackMouseCoordinates,
      cellLayersVisible,
      cells,
      initialViewState,
      activeToolHint,
      measurementEnabled,
      onCellClick,
      onClearSelection,
      onGridCellClick,
      onRoiComplete,
      onTranscriptClick,
      overviewCellIndex,
      pythonLayers,
      renderLodGridCells,
      roiMode,
      selectionHighlight,
      transcriptAggregateBins,
      transcriptPoints,
      viewState,
      viewport,
      viewportBbox,
    ],
  )
  const handleDeckClick = useCallback(
    (pickedInfo: {
      readonly object?: unknown
      readonly coordinate?: readonly number[]
      readonly x?: number
      readonly y?: number
    }) => {
      // Cells Python hides are not picked (29-D7).
      const info = pickedHiddenCell(pickedCellId(pickedInfo))
        ? { ...pickedInfo, object: undefined }
        : pickedInfo

      if (onPointPick !== undefined) {
        const [x, deckY] = info.coordinate ?? []
        if (x !== undefined && deckY !== undefined) onPointPick({ x, y: -deckY })
        return
      }

      if (isTranscriptPointDatum(info.object)) {
        onTranscriptClick?.({
          transcript: info.object,
          screen: {
            x: info.x ?? 0,
            y: info.y ?? 0,
          },
        })
        return
      }

      if (isTranscriptAggregateDatum(info.object)) {
        onTranscriptClick?.({
          aggregate: info.object,
          screen: {
            x: info.x ?? 0,
            y: info.y ?? 0,
          },
        })
        return
      }

      if (isGridCellDatum(info.object)) {
        if (isRenderLodGridCell(info.object)) {
          return
        }

        onGridCellClick?.(info.object)
        return
      }

      if (isOverviewCellDatum(info.object) && onCellClick !== undefined) {
        onCellClick(info.object)
        return
      }

      // A preview's cell is not one of the dataset's cells.
      if (pickedSegmentationPreview(info) !== null) {
        return
      }

      const nucleus = pickedNucleusBoundary(info)

      if (nucleus !== null) {
        // A nucleus selects its cell: the cell itself, else its outline. One
        // whose cell is neither drawn falls through to the coordinate lookup.
        const cellId = nucleus.cellId
        const cell = cellId === undefined ? undefined : cellById.get(cellId)

        if (cell !== undefined && onCellClick !== undefined) {
          onCellClick(cell)
          return
        }

        const boundary =
          cellId === undefined
            ? undefined
            : boundaries.find((candidate) => candidate.id === cellId)

        if (boundary !== undefined && onCellBoundaryClick !== undefined) {
          onCellBoundaryClick(boundary)
          return
        }
      } else if (isCellBoundaryDatum(info.object)) {
        const cell = cellById.get(info.object.id)

        if (cell !== undefined && onCellClick !== undefined) {
          onCellClick(cell)
          return
        }

        onCellBoundaryClick?.(info.object)
        return
      }

      // A click deck.gl picked nothing for looks the cell up by place, unless
      // the cells are hidden.
      if (onCellClick === undefined || !cellLayersVisible) {
        return
      }

      const [x, deckY] = info.coordinate ?? []
      const nearbyCells =
        x === undefined || deckY === undefined
          ? []
          : overviewCellIndicesNear(overviewCellIndex, x, -deckY).flatMap((index) => {
              const cell = cells[index]
              return cell === undefined || pythonCellHidden(pythonLayers, index)
                ? []
                : [cell]
            })
      const coordinateCell = cellForDeckCoordinate(
        info.coordinate,
        pythonLayers.hidden === null
          ? boundaries
          : boundaries.filter((boundary) => !pickedHiddenCell(boundary.id)),
        nearbyCells,
        cellById,
      )

      if (coordinateCell !== null) {
        onCellClick(coordinateCell)
      }
    },
    [
      boundaries,
      cellById,
      cellLayersVisible,
      onCellBoundaryClick,
      onCellClick,
      cells,
      onGridCellClick,
      onPointPick,
      onTranscriptClick,
      overviewCellIndex,
      pickedHiddenCell,
      pythonLayers,
    ],
  )
  const handleDeckHover = useCallback(
    (pickedInfo: PickingInfo<unknown>) => {
      const info = pickedHiddenCell(pickedCellId(pickedInfo))
        ? { ...pickedInfo, object: undefined }
        : pickedInfo

      if (isTranscriptPointDatum(info.object)) {
        const detail = {
          transcript: info.object,
          screen: {
            x: info.x,
            y: info.y,
          },
        }
        setTranscriptHover(detail)
        setGridCellHover(null)
        setCellBoundaryHover(null)
        setCellHover(null)
        onTranscriptHover?.(detail)
        return
      }

      if (isTranscriptAggregateDatum(info.object)) {
        const detail = {
          aggregate: info.object,
          screen: {
            x: info.x,
            y: info.y,
          },
        }
        setTranscriptHover(detail)
        setGridCellHover(null)
        setCellBoundaryHover(null)
        setCellHover(null)
        onTranscriptHover?.(detail)
        return
      }

      if (isGridCellDatum(info.object)) {
        setTranscriptHover((current) => {
          if (current !== null) {
            onTranscriptHover?.(null)
          }

          return null
        })
        setCellHover(null)
        if (
          isRenderLodGridCell(info.object) ||
          magicLensActive ||
          !hoverTooltipsEnabled
        ) {
          setGridCellHover(null)
          setCellBoundaryHover(null)
          return
        }

        const annotationLabels = annotationClasses.labelsOf(info.object.id)
        setGridCellHover({
          cell: info.object,
          ...(annotationLabels === undefined ? {} : { annotationLabels }),
          screen: {
            x: info.x,
            y: info.y,
          },
        })
        setCellBoundaryHover(null)
        return
      }

      const hoveredPreview = pickedSegmentationPreview(info)

      if (hoveredPreview !== null) {
        setTranscriptHover((current) => {
          if (current !== null) {
            onTranscriptHover?.(null)
          }

          return null
        })
        setGridCellHover(null)
        setCellHover(null)
        setCellBoundaryHover(
          magicLensActive || !hoverTooltipsEnabled
            ? null
            : { boundary: hoveredPreview, screen: { x: info.x, y: info.y } },
        )
        return
      }

      const hoveredNucleus = pickedNucleusBoundary(info)

      if (hoveredNucleus !== null) {
        const cell =
          hoveredNucleus.cellId === undefined
            ? undefined
            : cellById.get(hoveredNucleus.cellId)

        setTranscriptHover((current) => {
          if (current !== null) {
            onTranscriptHover?.(null)
          }

          return null
        })
        setGridCellHover(null)
        setCellHover(null)

        if (magicLensActive || !hoverTooltipsEnabled) {
          setCellBoundaryHover(null)
          return
        }

        setCellBoundaryHover({
          boundary: hoveredNucleus,
          nucleus: nucleusOrdinal(hoveredNucleus, nucleusIdsByCell),
          ...(cell === undefined ? {} : { cell }),
          screen: {
            x: info.x,
            y: info.y,
          },
        })
        return
      }

      if (cellBoundaryHoverEnabled && isCellBoundaryDatum(info.object)) {
        const boundary = info.object
        const expressionElement = geneExpressionPointStyleIndex.expressionByElementId.get(
          boundary.id,
        )
        const expressionCount =
          expressionElement?.expressionCount ?? boundary.expressionCount
        const expressionGenes =
          expressionElement?.expressionGenes ?? boundary.expressionGenes
        const annotationLabels = annotationClasses.labelsOf(boundary.id)
        const cell = cellById.get(boundary.id)

        setTranscriptHover((current) => {
          if (current !== null) {
            onTranscriptHover?.(null)
          }

          return null
        })
        setGridCellHover(null)
        setCellHover(null)

        if (magicLensActive || !hoverTooltipsEnabled) {
          setCellBoundaryHover(null)
          return
        }

        setCellBoundaryHover({
          boundary,
          ...(cell === undefined ? {} : { cell }),
          ...(annotationLabels === undefined ? {} : { annotationLabels }),
          ...(expressionCount === undefined ? {} : { expressionCount }),
          ...(expressionGenes === undefined ? {} : { expressionGenes }),
          screen: {
            x: info.x,
            y: info.y,
          },
        })
        return
      }

      if (isOverviewCellDatum(info.object)) {
        const annotationLabels = annotationClasses.labelsOf(info.object.id)

        setTranscriptHover((current) => {
          if (current !== null) {
            onTranscriptHover?.(null)
          }

          return null
        })
        setGridCellHover(null)
        setCellBoundaryHover(null)

        if (magicLensActive || !hoverTooltipsEnabled) {
          setCellHover(null)
          return
        }

        setCellHover({
          // The point layer holds unstyled cells; hover shows them styled.
          cell:
            info.layer?.id === CELL_POINT_LAYER_ID
              ? cellPointStyler.styledCell(info.object)
              : info.object,
          ...(annotationLabels === undefined ? {} : { annotationLabels }),
          screen: {
            x: info.x,
            y: info.y,
          },
        })
        return
      }

      setTranscriptHover((current) => {
        if (current !== null) {
          onTranscriptHover?.(null)
        }

        return null
      })
      setGridCellHover(null)
      setCellBoundaryHover(null)
      setCellHover(null)
    },
    [
      annotationClasses,
      cellBoundaryHoverEnabled,
      cellById,
      cellPointStyler,
      geneExpressionPointStyleIndex,
      hoverTooltipsEnabled,
      magicLensActive,
      nucleusIdsByCell,
      onTranscriptHover,
      pickedHiddenCell,
    ],
  )
  // Without it deck.gl gets onHover null, not no onHover: deck.gl merges
  // props, so a left-out handler would stay, still showing the tooltips
  // Settings turned off.
  const deckHoverEnabled =
    hoverTooltipsEnabled ||
    transcriptPoints.length > 0 ||
    transcriptAggregateBins.length > 0
  const handleMouseCoordinatePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!canTrackMouseCoordinates || viewport.width <= 0 || viewport.height <= 0) {
        return
      }

      const point = pointerEventToDataPoint(event, viewState, viewport)
      scheduleMouseCoordinate({
        xMicrometers: point.x,
        yMicrometers: point.y,
      })

      if (magicLensActive && roiMode === 'idle' && !measurementEnabled) {
        setGridCellHover((current) => (current === null ? current : null))
        setCellBoundaryHover((current) => (current === null ? current : null))
        setCellHover((current) => (current === null ? current : null))
        const rect = event.currentTarget.getBoundingClientRect()
        const screen = {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        }

        setMagicLensScreen(screen)
        onMagicLensMove?.({
          center: point,
          radiusMicrometers: magicLensRadiusMicrometers,
          bbox: bboxFromCircle(point, magicLensRadiusMicrometers),
          screen,
        })
      }
    },
    [
      canTrackMouseCoordinates,
      magicLensActive,
      magicLensRadiusMicrometers,
      measurementEnabled,
      onMagicLensMove,
      roiMode,
      scheduleMouseCoordinate,
      viewState,
      viewport,
    ],
  )
  const handlePointerLeave = useCallback(() => {
    clearMouseCoordinate()
    setMagicLensScreen(null)
    setTranscriptHover(null)
    setGridCellHover(null)
    setCellBoundaryHover(null)
    setCellHover(null)
    onTranscriptHover?.(null)
    onMagicLensLeave?.()
  }, [clearMouseCoordinate, onMagicLensLeave, onTranscriptHover])
  const handleRoiPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      // The primary button only: a right press opens the context menu, and
      // its release may never reach the page.
      if (
        roiMode === 'idle' ||
        event.button !== 0 ||
        viewport.width <= 0 ||
        viewport.height <= 0
      ) {
        return
      }

      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      const point = pointerEventToDataPoint(event, viewState, viewport)
      setRoiDraft(
        roiMode === 'box'
          ? { kind: 'box', start: point, current: point }
          : { kind: 'lasso', points: [point], current: point },
      )
    },
    [roiMode, viewState, viewport],
  )
  const handleRoiPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (roiDraft === null || viewport.width <= 0 || viewport.height <= 0) {
        return
      }

      event.preventDefault()
      const point = pointerEventToDataPoint(event, viewState, viewport)
      const minPointStep = 4 / scaleFromZoom(viewState.zoom)

      setRoiDraft((currentDraft) => {
        if (currentDraft === null) {
          return null
        }

        if (currentDraft.kind === 'box') {
          return { ...currentDraft, current: point }
        }

        const previousPoint =
          currentDraft.points[currentDraft.points.length - 1] ?? currentDraft.current
        const points = hasMinimumPointStep(previousPoint, point, minPointStep)
          ? [...currentDraft.points, point]
          : currentDraft.points

        return { ...currentDraft, points, current: point }
      })
    },
    [roiDraft, viewState, viewport],
  )
  const handleRoiPointerCancel = useCallback(() => {
    setRoiDraft(null)
  }, [])
  const handleRoiPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (roiDraft === null || viewport.width <= 0 || viewport.height <= 0) {
        return
      }

      event.preventDefault()
      const point = pointerEventToDataPoint(event, viewState, viewport)
      const selection =
        roiDraft.kind === 'box'
          ? roiSelectionFromBox(roiDraft.start, point)
          : roiSelectionFromLasso(
              [...roiDraft.points, point],
              1 / scaleFromZoom(viewState.zoom),
            )

      setRoiDraft(null)

      if (selection !== null && onRoiComplete !== undefined) {
        onRoiComplete(selection)
      }
    },
    [onRoiComplete, roiDraft, viewState, viewport],
  )
  const handleMeasurementPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (
        !measurementEnabled ||
        !canTrackMouseCoordinates ||
        event.button !== 0 ||
        viewport.width <= 0 ||
        viewport.height <= 0
      ) {
        return
      }

      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      const point = pointerEventToDataPoint(event, viewState, viewport)
      applyMeasurementPlacement(
        placeMeasurementEnd(activeMeasurementDraft, point, viewState),
      )
    },
    [
      activeMeasurementDraft,
      applyMeasurementPlacement,
      canTrackMouseCoordinates,
      measurementEnabled,
      viewState,
      viewport,
    ],
  )
  const handleMeasurementPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (
        activeMeasurementDraft === null ||
        activeMeasurementDraft.placedBy === 'key' ||
        viewport.width <= 0 ||
        viewport.height <= 0
      ) {
        return
      }

      event.preventDefault()
      const point = pointerEventToDataPoint(event, viewState, viewport)
      setMeasurementState((currentState) =>
        currentState.resetKey !== measurementResetKey || currentState.draft === null
          ? currentState
          : {
              ...currentState,
              draft: { ...currentState.draft, current: point },
            },
      )
    },
    [activeMeasurementDraft, measurementResetKey, viewState, viewport],
  )
  const handleMeasurementPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (viewport.width <= 0 || viewport.height <= 0) return

      const point = pointerEventToDataPoint(event, viewState, viewport)
      const placement = releaseMeasurement(activeMeasurementDraft, point, viewState)
      if (placement === null) return

      event.preventDefault()
      applyMeasurementPlacement(placement)
    },
    [activeMeasurementDraft, applyMeasurementPlacement, viewState, viewport],
  )
  const handleMeasurementPointerCancel = useCallback(() => {
    setMeasurementState((currentState) =>
      currentState.resetKey !== measurementResetKey
        ? currentState
        : { ...currentState, draft: null },
    )
  }, [measurementResetKey])

  useEffect(() => {
    const frame = frameRef.current

    if (frame === null) {
      return
    }

    const updateViewport = () => {
      const rect = frame.getBoundingClientRect()
      const nextViewport = {
        width: rect.width || frame.clientWidth,
        height: rect.height || frame.clientHeight,
      }

      setViewport((currentViewport) =>
        equivalentViewportSize(currentViewport, nextViewport)
          ? currentViewport
          : nextViewport,
      )
    }

    updateViewport()
    window.addEventListener('resize', updateViewport)

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateViewport)
    observer?.observe(frame)

    return () => {
      window.removeEventListener('resize', updateViewport)
      observer?.disconnect()
    }
  }, [])

  useEffect(() => {
    return () => {
      if (mouseCoordinateFrameRef.current !== null) {
        window.cancelAnimationFrame(mouseCoordinateFrameRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (onViewportChange === undefined || !hasSpatialData || viewportBbox === null) {
      return
    }

    const timeout = window.setTimeout(() => {
      onViewportChange({
        bbox: viewportBbox,
        visibleCellCount: estimatedViewportCellCount,
        viewState,
      })
    }, 180)

    return () => {
      window.clearTimeout(timeout)
    }
  }, [
    estimatedViewportCellCount,
    hasSpatialData,
    onViewportChange,
    viewState,
    viewportBbox,
  ])

  return (
    <>
      <div
        ref={frameRef}
        className={[
          'viewport-frame',
          magicLensActive ? 'is-magic-lens-active' : '',
          activeToolHint !== null && !magicLensActive ? 'is-drawing' : '',
          measurementEnabled ? 'is-measuring-distance' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        role="img"
        aria-label="Spatial viewer canvas area"
        aria-describedby={keyboardHelpId}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight + - Home Enter Shift+Enter"
        tabIndex={keyboardFocusable ? 0 : -1}
        onKeyDown={handleKeyboardNavigation}
        onPointerMove={handleMouseCoordinatePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        <p id={keyboardHelpId} className="visually-hidden">
          Use arrow keys to pan, plus or minus to zoom, and Home to reset the spatial
          view. Enter opens the cell at the centre of the view, or with Box selection
          selects the whole view; Shift+Enter opens the transcript there. With Measure on,
          Enter places each end of a line at the centre of the view; a click places each
          end, or drag across the view.
        </p>
        {!hasImage ? <div className="viewport-grid" aria-hidden="true" /> : null}
        <span className="viewer-keyboard-crosshair" aria-hidden="true" />
        <MorphologyCanvas
          channels={imageChannels}
          flatImage={flatImage}
          loader={imageLoader}
          opacity={imageOpacity}
          viewState={viewState}
          {...(imageFrame === null
            ? {}
            : {
                ...(imageFrame.frame === undefined ? {} : { frame: imageFrame.frame }),
                ...(imageFrame.fallbackMs === undefined
                  ? {}
                  : { frameFallbackMs: imageFrame.fallbackMs }),
                ...(imageFrame.outlinesPlane === undefined
                  ? {}
                  : { outlinesPlane: imageFrame.outlinesPlane }),
                onFrameShown: imageFrame.onShown,
                prefetchPlanes: imageFrame.prefetchPlanes,
              })}
          {...(maxConcurrentTileRequests === undefined
            ? {}
            : { maxConcurrentTileRequests })}
          {...(tileCacheMaxTiles === undefined ? {} : { tileCacheMaxTiles })}
          {...(onImageTileError === undefined ? {} : { onTileError: onImageTileError })}
          {...(onTileCacheEviction === undefined ? {} : { onTileCacheEviction })}
        />
        {labelRaster === null || !cellLayersVisible ? null : (
          <LabelRasterCanvas
            source={labelRaster.source}
            colorizer={labelRasterColorizer}
            opacity={cellFillOpacity}
            viewState={viewState}
            {...(labelRaster.plane === undefined ? {} : { plane: labelRaster.plane })}
            {...(labelRaster.onStatus === undefined
              ? {}
              : { onStatus: labelRaster.onStatus })}
            {...(labelRaster.onError === undefined
              ? {}
              : { onError: labelRaster.onError })}
          />
        )}
        {hasSpatialData ? (
          <div className="deckgl-host" aria-hidden="true">
            <MemoDeckGL
              key={deckGeneration}
              Deck={ReleasingDeck}
              onDeviceInitialized={deviceLoss.onDeviceInitialized}
              onError={deviceLoss.onError}
              views={spatialOverviewView}
              viewState={viewState}
              onViewStateChange={handleViewStateChange}
              onClick={handleDeckClick}
              eventRecognizerOptions={DECK_EVENT_RECOGNIZER_OPTIONS}
              onHover={deckHoverEnabled ? handleDeckHover : null}
              controller
              layers={deckLayers}
              onLoad={removeDeckFromTabOrder}
            />
          </div>
        ) : null}
        <div
          className={`roi-draw-layer${roiMode !== 'idle' ? ' active' : ''}`}
          aria-hidden="true"
          onPointerDown={handleRoiPointerDown}
          onPointerMove={handleRoiPointerMove}
          onPointerUp={handleRoiPointerUp}
          onPointerCancel={handleRoiPointerCancel}
        >
          {savedSelectionPaths.length === 0 ? null : (
            <svg className="roi-path-svg" focusable="false" aria-hidden="true">
              {savedSelectionPaths.map((path) => (
                <g key={path.id}>
                  <path className="roi-path-casing" d={path.d} />
                  <path
                    className="roi-saved-path"
                    d={path.d}
                    style={{ '--selection-color': path.color } as CSSProperties}
                  />
                </g>
              ))}
            </svg>
          )}
          {roiPathOverlay === null ? null : (
            <svg className="roi-path-svg" focusable="false" aria-hidden="true">
              <path className="roi-path-casing" d={roiPathOverlay.d} />
              <path
                className={`roi-lasso-path${roiPathOverlay.isDraft ? ' is-draft' : ''}`}
                d={roiPathOverlay.d}
                style={activeSelectionStyle}
              />
            </svg>
          )}
          {roiScreenRect === null ? null : (
            <span
              className="roi-rectangle"
              style={{
                ...activeSelectionStyle,
                left: roiScreenRect.left,
                top: roiScreenRect.top,
                width: roiScreenRect.width,
                height: roiScreenRect.height,
              }}
            />
          )}
        </div>
        <div
          className={`measurement-draw-layer${measurementEnabled ? ' active' : ''}`}
          aria-hidden="true"
          onPointerDown={handleMeasurementPointerDown}
          onPointerMove={handleMeasurementPointerMove}
          onPointerUp={handleMeasurementPointerUp}
          onPointerCancel={handleMeasurementPointerCancel}
        >
          {measurementOverlay === null ? null : (
            <MeasurementOverlay model={measurementOverlay} />
          )}
        </div>
        {selectionOverlay === null ? null : (
          <ViewerSelectionOverlay model={selectionOverlay} />
        )}
        {magicLensOverlay === null ? null : (
          <MagicLensOverlay
            model={magicLensOverlay}
            status={magicLensStatus}
            summary={magicLensSummary}
          />
        )}
        {transcriptHover === null || hoverCardsHidden ? null : (
          <TranscriptHoverTooltip
            detail={transcriptHover}
            unitLabel={physicalUnitLabel}
          />
        )}
        {cellHover === null || !cardsShown || hoverCardsHidden ? null : (
          <OverviewCellHoverTooltip
            detail={cellHover}
            sourceLabel={overviewCellSourceLabel}
            unitLabel={physicalUnitLabel}
          />
        )}
        {gridCellHover === null || !cardsShown || hoverCardsHidden ? null : (
          <GridCellHoverTooltip detail={gridCellHover} unitLabel={physicalUnitLabel} />
        )}
        {cellBoundaryHover === null || !cardsShown || hoverCardsHidden ? null : (
          <CellBoundaryHoverTooltip
            detail={cellBoundaryHover}
            sourceLabel={overviewCellSourceLabel}
            unitLabel={physicalUnitLabel}
          />
        )}
        {!hasSpatialData && status === 'idle' ? (
          <div className="viewport-empty-state" aria-hidden="true">
            Please load a dataset
          </div>
        ) : null}
        {!canTrackMouseCoordinates ? null : (
          <div className="viewport-bottom-center-readout">
            {showZoomLevel ? (
              <p
                className="viewport-zoom-readout"
                aria-label={`Zoom level ${zoomLevelText}`}
              >
                Zoom {zoomLevelText}
              </p>
            ) : null}
            {mouseCoordinateText === null ? null : (
              <p
                className="viewport-coordinate-readout"
                aria-label={`Mouse coordinates ${mouseCoordinateText}`}
              >
                {mouseCoordinateText}
              </p>
            )}
          </div>
        )}
        {axesModel === null ? null : <ViewerAxes model={axesModel} />}
        {scaleBarView === null ? null : <ScaleBar model={scaleBarView} />}
      </div>
      {/* Outside the frame, whose role is img: the move grip and two corners
          are buttons (a11y-ui review ISS-061). */}
      {roiEditing.handles.length === 0 ? null : (
        <div
          className={`roi-edit-layer${roiEditing.dragging ? ' is-dragging' : ''}`}
          style={activeSelectionStyle}
          onPointerDown={roiEditing.onPointerDown}
          onPointerMove={roiEditing.onPointerMove}
          onPointerUp={roiEditing.onPointerUp}
          onPointerCancel={roiEditing.onPointerCancel}
        >
          {roiEditing.handles.map((handle) =>
            handle.label === null ? (
              <span
                key={handle.id}
                className={`roi-handle roi-handle-${handle.handle.kind}`}
                data-roi-handle={handle.id}
                title={handle.title}
                style={{ left: handle.x, top: handle.y, cursor: handle.cursor }}
                aria-hidden="true"
              />
            ) : (
              <button
                key={handle.id}
                type="button"
                className={`roi-handle roi-handle-${handle.handle.kind}`}
                data-roi-handle={handle.id}
                title={handle.title}
                aria-label={handle.label}
                aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
                style={{ left: handle.x, top: handle.y, cursor: handle.cursor }}
                onKeyDown={roiEditing.onHandleKeyDown}
              />
            ),
          )}
        </div>
      )}
      {/* Outside the frame, whose role is img: these have controls. */}
      {minimapView !== null && canTrackMouseCoordinates ? (
        <ViewerMinimap
          layout={minimapView}
          imageLoader={imageLoader}
          imageChannels={imageChannels}
          imageFrame={imageFrame?.frame}
          flatImage={flatImage}
          points={minimapDots}
          viewBbox={viewportBbox}
          onNavigate={handleMinimapNavigate}
          navigationBelow={navigationShown}
          scaleBarBelow={scaleBarView !== null}
        />
      ) : null}
      {navigationShown ? (
        <div
          className={`viewport-navigation${scaleBarView === null ? ' without-scale-bar' : ''}`}
          role="group"
          aria-label="Zoom"
        >
          <IconButton
            title="Zoom out (−)"
            icon={<MinusIcon />}
            onClick={() => {
              zoomBy(-ZOOM_STEP)
            }}
          />
          <IconButton
            title="Zoom in (+)"
            icon={<PlusIcon />}
            onClick={() => {
              zoomBy(ZOOM_STEP)
            }}
          />
          <IconButton
            title={`Fit to view${fitKey}`}
            icon={<FitIcon />}
            onClick={fitView}
          />
        </div>
      ) : null}
      {activeToolHint === null ? null : (
        <p className="viewport-tool-hint" role="status">
          {activeToolHint}
        </p>
      )}
      {legendSections.length === 0 &&
      loadingTasks.length === 0 &&
      viewportMessage === null &&
      deviceLoss.notice === null &&
      !refusedChunksShown ? null : (
        // Over the whole view, so a legend moved out of the stack is placed
        // in the view.
        <div className="viewport-notification-layer">
          <div className="viewport-notification-stack">
            <ViewerLegend
              sections={legendSections}
              onCategoryVisibilityChange={onLegendCategoryVisibilityChange}
              onShowMore={onLegendShowMore}
              onPythonClear={onLegendPythonClear}
              placement={legendMovable ? legendPlacement : null}
              onPlacementChange={legendMovable ? setLegendPlacement : undefined}
            />
            {loadingTasks.length === 0 &&
            viewportMessage === null &&
            deviceLoss.notice === null &&
            !refusedChunksShown ? null : (
              // Above the legend, which stays put as loads come and go
              // (a11y-ui review ISS-157).
              <div className="viewport-notices">
                <LoadingIndicator tasks={loadingTasks} onCancel={onCancelLoadingTask} />
                {viewportMessage === null ? null : viewportMessage.kind === 'error' ? (
                  <div className="viewport-message viewport-message-error">
                    <p aria-live="assertive">{viewportMessage.text}</p>
                    <IconButton
                      title="Dismiss"
                      icon={<CloseIcon />}
                      onClick={() => {
                        keepFocusOnDismiss()
                        setDismissedViewportError(viewportMessage.text)
                      }}
                    />
                  </div>
                ) : (
                  <p className="viewport-message" aria-live="polite">
                    {viewportMessage.text}
                  </p>
                )}
                {deviceLoss.notice === null ? null : (
                  <div
                    className={`viewport-message ${deviceLoss.notice === 'redrawn' ? 'viewport-message-notice' : 'viewport-message-error'}`}
                  >
                    <p role="status">{DEVICE_LOSS_NOTICES[deviceLoss.notice]}</p>
                    <IconButton
                      title="Dismiss"
                      icon={<CloseIcon />}
                      onClick={deviceLoss.dismissNotice}
                    />
                  </div>
                )}
                {refusedChunksShown ? (
                  <div className="viewport-message viewport-message-notice">
                    <p role="status">{REFUSED_ZARR_CHUNKS_NOTICE}</p>
                    <IconButton
                      title="Dismiss"
                      icon={<CloseIcon />}
                      onClick={() => {
                        keepFocusOnDismiss()
                        dismissRefusedZarrChunksNotice()
                      }}
                    />
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}

const DEVICE_LOSS_NOTICES = {
  redrawn:
    'Drawing was interrupted (the GPU was reset, or too many tabs are using it), so the view was drawn again.',
  stopped:
    'Drawing keeps being interrupted (the GPU was reset, or too many tabs are using it). Reload the page to draw the cells again.',
  unavailable: noWebgl2Notice('The cells'),
} as const

// What the active tool does, shown at the top of the canvas so it is clear a
// tool is on and how to leave it.
function toolHintText({
  roiMode,
  redrawName,
  measurementEnabled,
  magicLensActive,
  pickingPoint,
}: {
  readonly roiMode: RoiDrawMode
  readonly redrawName: string | null
  readonly measurementEnabled: boolean
  readonly magicLensActive: boolean
  readonly pickingPoint: boolean
}): string | null {
  if (pickingPoint) return 'Click the map to write that point into the Python prompt.'
  if (roiMode !== 'idle' && redrawName !== null) {
    return `Drag a ${roiMode === 'box' ? 'box' : 'lasso'} to redraw ${redrawName}. Esc cancels.`
  }
  if (roiMode === 'box') return 'Drag to draw a box. Esc cancels.'
  if (roiMode === 'lasso') return 'Drag to draw a lasso. Esc cancels.'
  if (measurementEnabled) {
    return 'Click each end or drag to measure; Enter places an end at the centre. Esc stops measuring.'
  }
  if (magicLensActive) return 'Move over the map to read the lens. Esc turns it off.'
  return null
}

function formatViewportZoom(zoom: number): string {
  return Number.isFinite(zoom) ? zoom.toFixed(2) : '0.00'
}

function ScaleBar({ model }: { readonly model: ScaleBarModel }) {
  return (
    // An image, so its name is read (a label on a plain div is not; a11y-ui
    // review ISS-054).
    <div
      className="viewport-scale-bar"
      role="img"
      aria-label={`Scale bar ${model.label}`}
    >
      <span className="viewport-scale-bar-label">{model.label}</span>
      <span
        className="viewport-scale-bar-track"
        style={{ width: model.widthPixels }}
        aria-hidden="true"
      />
    </div>
  )
}

// The cell a pick lands on: a cell point, a cell outline, or a nucleus's
// cell.
function pickedCellId(info: {
  readonly layer?: { readonly id: string } | null
  readonly object?: unknown
}): string | undefined {
  if (pickedSegmentationPreview(info) !== null) {
    return undefined
  }

  const nucleus = pickedNucleusBoundary(info)

  if (nucleus !== null) {
    return nucleus.cellId
  }

  return isOverviewCellDatum(info.object) || isCellBoundaryDatum(info.object)
    ? info.object.id
    : undefined
}
