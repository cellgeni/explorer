import type { Color, OrbitViewState, PickingInfo } from '@deck.gl/core'
import { DeckGL } from '@deck.gl/react'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { removeDeckFromTabOrder } from '../../components/deckTabOrder'
import { OrbitAxes } from '../../components/OrbitAxes'
import { viewAlongAxis, type OrbitAxisName } from '../../components/orbitAxesModel'
import { handleOrbitKey, orbitCanvasProps } from '../../components/orbitKeyboard'
import { PointerTooltip } from '../../components/PointerTooltip'
import { ReleasingDeck } from '../../components/releasingDeck'
import {
  Button,
  CloseIcon,
  FitIcon,
  IconButton,
  Segmented,
  Select,
  Slider,
  Switch,
} from '../../components/ui'
import { useEscapeHiddenTip } from '../../components/ui/useEscapeHidesTip'
import { noWebgl2Notice, useDeckWebgl2 } from '../../components/useDeckDeviceLoss'
import { TranscriptHoverTooltip } from '../../components/viewerHoverTooltips'
import { VolumeViewerHint } from '../../components/VolumeViewerHint'
import { orbitCameraOf, orbitViewStateOf } from '../../components/orbitCamera'
import { OPENING_REGION_VIEW, regionViewLink, type RegionView } from './regionViewLink'
import type { TranscriptPoint } from '../../data/transcriptOverlay'
import { transcriptFeatureColor } from '../../rendering/transcriptColors'
import { transcriptPointsToLayerData } from '../../rendering/transcriptRenderer'
import type {
  ScreenshotCoverSource,
  ScreenshotRunner,
} from '../screenshot/screenshotRunner'
import {
  FLAT_REGION_VIEW,
  REGION_VIEW,
  regionLayers,
  regionPick,
  type RegionLayerInput,
  type RegionPick,
} from './regionTranscriptsLayers'
import {
  fittedRegionViewState,
  MAX_REGION_DEPTH_SCALE_LOG2,
  MIN_REGION_DEPTH_SCALE_LOG2,
  openingRegionDepthScaleLog2,
  packRegionTranscripts,
  REGION_CELL_PALETTE,
  regionCellBoxes,
  regionCellKey,
  regionCellPaletteIndices,
  regionCells,
  regionExtent,
  regionFrame,
  regionGeneLegend,
  regionLimitText,
  regionNucleusOverlapCount,
  regionNucleusPaths,
  regionNucleusRings,
  regionOutlinePaths,
  regionOutlineRings,
  regionOutlines,
  regionSummaryText,
  UNASSIGNED_COLOR,
  type RegionColorBy,
  type RegionStyle,
} from './regionTranscriptsModel'
import {
  DEFAULT_REGION_TOP_GENE_COUNT,
  geneNames,
  REGION_TOP_GENE_COUNTS,
  regionTopGeneColors,
  regionTopGenes,
  regionTopGenesPrompt,
  regionTopGenesText,
  type RegionGeneRanking,
  type RegionTopGenes,
} from './regionTopGenes'
import {
  regionScanButtonTitle,
  regionScanProgress,
  regionScanStarted,
  regionScanText,
} from './regionScanModel'
import { useRegionScan, type RegionScanView } from './useRegionScan'
import type { TranscriptScanState } from '../../data/transcriptScan'
import { formatBytes } from '../store-structure/storeStructureModel'
import {
  useRegionTranscripts,
  type RegionOutlinesState,
  type RegionReadRequest,
  type RegionTranscriptLoaders,
  type RegionTranscriptsState,
} from './useRegionTranscripts'

// A selection's transcripts in 3D (plan 36), over the 2D view, which stays
// mounted underneath so leaving 3D returns to the same place: each transcript
// at its own z, the cells' outlines as columns, coloured by gene or by cell.

export interface RegionTranscriptsViewerProps {
  readonly loaders: RegionTranscriptLoaders
  readonly request: RegionReadRequest
  // The 2D view's gene colours and the genes hidden in its legend.
  readonly geneColor?: ((featureName: string) => Color) | undefined
  readonly hiddenGenes?: ReadonlySet<string> | undefined
  // The Transcripts section's opacity (0 to 1) and point size (pixels).
  readonly opacity: number
  readonly pointSize: number
  // Settings › Hover tooltips; transcript tooltips show regardless, as in 2D.
  readonly hoverTooltips: boolean
  readonly unitLabel: string
  // True where transcripts are read per gene (Atera): only the selected
  // genes are shown, which the view says. With none selected it offers the
  // selection's most abundant genes, ranked as the Selection card's Genes tab
  // ranks them.
  readonly perGene: boolean
  readonly geneRanking?: RegionGeneRanking | undefined
  readonly screenshot?: ScreenshotRunner | null
  // The camera and settings it opens with, and where it tells of new ones
  // once the view rests (roiCamera= and roi3d=).
  readonly initialView?: RegionView
  readonly onViewChange?: (view: RegionView) => void
  // A click on a cell's transcript or outline opens its Cell card, as in 2D.
  readonly onOpenCell?: (cellId: string) => void
  // Whether the dataset has nuclei to draw (Nuclei is offered); the loaders'
  // loadNucleusOutlines reads them.
  readonly hasNuclei?: boolean
  readonly onClose: () => void
}

interface RegionHover {
  readonly pick: RegionPick
  readonly x: number
  readonly y: number
  // The picked layer and object, which Escape hides the tip for.
  readonly key: string
}

// @deck.gl/react redraws every layer after each render of <DeckGL>, even
// when its props are unchanged: skip those, so a hover tooltip does not
// redraw the points on each pointer move.
const MemoDeckGL = memo(DeckGL) as typeof DeckGL
const DEFAULT_SIZE = { width: 800, height: 600 }
const PICKING_RADIUS_PIXELS = 6
const POINTER_HINTS = ['Click a transcript or outline to focus its cell']
const OPEN_CELL_HINTS = [
  'Click a transcript or outline to focus its cell and open its card',
]
// The view is told once it has rested this long, as the stack's is.
const VIEW_REPORT_DELAY_MS = 180
const NO_HIDDEN_GENES: ReadonlySet<string> = new Set()
const LOADING_RANKING: RegionGeneRanking = { status: 'loading' }
const TOP_GENE_COUNT_OPTIONS = REGION_TOP_GENE_COUNTS.map((count) => ({
  value: String(count),
  label: count.toLocaleString(),
}))
const MAX_LEGEND_GENES = 4
const COLOR_BY_OPTIONS = [
  {
    value: 'cell',
    label: 'Cell',
    title:
      'Colour each transcript by the cell it is assigned to, and each outline by its cell; unassigned transcripts are grey',
  },
  {
    value: 'gene',
    label: 'Gene',
    title: 'Colour each transcript by its gene, as the 2D view does',
  },
] as const
// While the transcripts' cells are not known (a Xenium run without
// transcripts.parquet), they are coloured by gene.
const COLOR_BY_OPTIONS_WITHOUT_CELLS = COLOR_BY_OPTIONS.map((option) =>
  option.value === 'cell'
    ? {
        ...option,
        disabled: true,
        title: "This run's transcripts have no cells to colour them by",
      }
    : option,
)

export function RegionTranscriptsViewer({
  loaders,
  request,
  geneColor = transcriptFeatureColor,
  hiddenGenes = NO_HIDDEN_GENES,
  opacity,
  pointSize,
  hoverTooltips,
  unitLabel,
  perGene,
  geneRanking = LOADING_RANKING,
  screenshot = null,
  initialView = OPENING_REGION_VIEW,
  onViewChange,
  onOpenCell,
  hasNuclei = false,
  onClose,
}: RegionTranscriptsViewerProps) {
  const opening = initialView.settings
  // How many of the selection's most abundant genes to show while none is
  // selected; null until asked for. It lasts while the view is open.
  const [topGeneCount, setTopGeneCount] = useState<number | null>(opening.topGeneCount)
  const needsGenes = perGene && request.featureNames.length === 0
  // Read All Genes: every gene in the selection, scanned from the tiles it
  // touches, the top genes read first. Once done it holds every gene, so the
  // per-gene read stops.
  const scan = useRegionScan(
    loaders.openScan ?? null,
    request.url,
    request.selection,
    perGene,
  )
  const scanState = scan.view.status === 'ready' ? scan.view.state : null
  const scanStarted = scanState !== null && regionScanStarted(scanState)
  const scanComplete = scanState?.complete === true
  const selectionKey = JSON.stringify(request.selection)
  // The selection Read All Genes was last pressed for.
  const [scanAskedFor, setScanAskedFor] = useState<string | null>(null)
  // Once a scan is asked for, the top genes stay those of the first ranking
  // ready: the Selection card refines its counts later, and reading new top
  // genes would take bandwidth from the scan. Kept while rendering, as
  // React's "adjusting state" pattern does.
  const [scanRanking, setScanRanking] = useState<{
    readonly key: string
    readonly ranking: RegionGeneRanking
  } | null>(null)
  if (
    (scanStarted || scanAskedFor === selectionKey) &&
    geneRanking.status === 'ready' &&
    scanRanking?.key !== selectionKey
  ) {
    setScanRanking({ key: selectionKey, ranking: geneRanking })
  }
  const shownRanking =
    scanRanking?.key === selectionKey ? scanRanking.ranking : geneRanking
  const topGenes = useMemo(
    () =>
      needsGenes && topGeneCount !== null
        ? regionTopGenes(shownRanking, topGeneCount)
        : null,
    [needsGenes, shownRanking, topGeneCount],
  )
  const readRequest = useMemo(
    (): RegionReadRequest =>
      topGenes === null ? request : { ...request, featureNames: topGenes.names },
    [request, topGenes],
  )
  const [scanAsks, setScanAsks] = useState(0)
  const scanAsksStartedRef = useRef(0)
  const offersNuclei = hasNuclei && loaders.loadNucleusOutlines != null
  const [showNuclei, setShowNuclei] = useState(opening.showNuclei)
  const read = useRegionTranscripts(
    loaders,
    readRequest,
    !scanComplete && (!needsGenes || topGenes !== null),
    offersNuclei && showNuclei,
  )
  const readLoading = read.transcripts.status === 'loading'
  const startScan = scan.start
  // The scan waits for the top genes, so they show while it runs.
  useEffect(() => {
    if (scanAsks === scanAsksStartedRef.current || readLoading) return
    scanAsksStartedRef.current = scanAsks
    startScan()
  }, [readLoading, scanAsks, startScan])
  const readAllGenes = () => {
    if (needsGenes && topGeneCount === null) {
      setTopGeneCount(DEFAULT_REGION_TOP_GENE_COUNT)
    }
    setScanAskedFor(selectionKey)
    setScanAsks((asks) => asks + 1)
  }
  const shownGeneColor = useMemo(() => {
    if (topGenes === null) return geneColor
    const colors = regionTopGeneColors(topGenes.names)
    return (featureName: string) => colors.get(featureName) ?? geneColor(featureName)
  }, [geneColor, topGenes])
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasHostRef = useRef<HTMLDivElement>(null)
  const keysId = useId()
  const webgl2 = useDeckWebgl2()
  // The canvas's size, and how much of its left the cards cover.
  const [size, setSize] = useState<{
    readonly width: number
    readonly height: number
    readonly leftInset: number
  } | null>(null)
  const [viewState, setViewState] = useState<OrbitViewState | null>(() =>
    initialView.camera === null ? null : orbitViewStateOf(initialView.camera),
  )
  const [depthScaleLog2, setDepthScaleLog2] = useState<number | null>(
    opening.depthScaleLog2,
  )
  const [colorBy, setColorBy] = useState<RegionColorBy>(opening.colorBy)
  const [showBoundaries, setShowBoundaries] = useState(opening.showBoundaries)
  const [showUnassigned, setShowUnassigned] = useState(opening.showUnassigned)
  const [perspective, setPerspective] = useState(opening.perspective)
  // The view the link keeps, once it rests and only when it changes.
  const shownView = useMemo(
    (): RegionView => ({
      camera: viewState === null ? null : orbitCameraOf(viewState),
      settings: {
        colorBy,
        depthScaleLog2,
        topGeneCount,
        showBoundaries,
        showNuclei,
        showUnassigned,
        perspective,
      },
    }),
    [
      colorBy,
      depthScaleLog2,
      perspective,
      showBoundaries,
      showNuclei,
      showUnassigned,
      topGeneCount,
      viewState,
    ],
  )
  const reportedViewRef = useRef(JSON.stringify(regionViewLink(initialView)))
  useEffect(() => {
    if (onViewChange === undefined) return

    const key = JSON.stringify(regionViewLink(shownView))
    if (key === reportedViewRef.current) return

    const timer = setTimeout(() => {
      reportedViewRef.current = key
      onViewChange(shownView)
    }, VIEW_REPORT_DELAY_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [onViewChange, shownView])
  const view = perspective ? REGION_VIEW : FLAT_REGION_VIEW
  // The focused cell by ID, for the read it was chosen in.
  const [focused, setFocused] = useState<{
    readonly key: string
    readonly cellId: string
  } | null>(null)
  const [hover, setHover] = useState<RegionHover | null>(null)
  const handleDeckLoad = useCallback(() => {
    removeDeckFromTabOrder(canvasHostRef.current)
  }, [])

  const { selection } = request
  const result = read.transcripts.status === 'ready' ? read.transcripts.result : null
  const { minQv, geneOnly, featureNames } = request
  // The scan's rows: every gene once it is done (the selected ones, if any);
  // until then the genes it has placed other than the top genes, which the
  // per-gene read has whole.
  const scanPoints = useMemo(() => {
    if (scan.view.status !== 'ready' || !scanStarted) return null
    if (!scanComplete && !needsGenes) return null

    return scan.view.scan.points({
      minQv,
      geneOnly,
      ...(scanComplete
        ? featureNames.length > 0
          ? { includeGenes: new Set(featureNames) }
          : {}
        : { excludeGenes: new Set(topGenes?.names ?? []) }),
    })
  }, [
    featureNames,
    geneOnly,
    minQv,
    needsGenes,
    scan.view,
    scanComplete,
    scanStarted,
    topGenes,
  ])
  const points = useMemo((): readonly TranscriptPoint[] => {
    const readPoints = result?.points ?? NO_POINTS
    if (scanPoints === null) return readPoints
    if (scanComplete || readPoints.length === 0) return scanPoints
    return readPoints.concat(scanPoints)
  }, [result, scanComplete, scanPoints])
  const elements = read.outlines.status === 'ready' ? read.outlines.elements : null
  const rings = useMemo(
    () => (elements === null ? [] : regionOutlineRings(elements, selection, points)),
    [elements, points, selection],
  )
  const cells = useMemo(
    () =>
      regionCells(
        points,
        rings.map((ring) => ring.cellId),
      ),
    [points, rings],
  )
  const outlines = useMemo(() => regionOutlines(rings, cells), [cells, rings])
  const nucleusElements = read.nuclei.status === 'ready' ? read.nuclei.elements : null
  const nuclei = useMemo(
    () =>
      nucleusElements === null
        ? []
        : regionOutlines(regionNucleusRings(nucleusElements, cells), cells),
    [cells, nucleusElements],
  )
  const frame = useMemo(() => regionFrame(selection, points), [points, selection])
  const cellPalette = useMemo(
    () => regionCellPaletteIndices(cells, regionCellBoxes(cells, points, outlines)),
    [cells, outlines, points],
  )
  const cellKey = useMemo(() => regionCellKey(cells, cellPalette), [cellPalette, cells])
  const focusCellId = focused?.key === read.key ? focused.cellId : null
  const focus = focusCellId === null ? null : (cells.slotById.get(focusCellId) ?? null)
  const cellsUnavailable = result?.cellsUnavailable !== undefined
  const shownColorBy: RegionColorBy = cellsUnavailable ? 'gene' : colorBy
  const style = useMemo(
    (): RegionStyle => ({
      colorBy: shownColorBy,
      cellPalette,
      geneColor: shownGeneColor,
      hiddenGenes,
      // With no cells known, none is unassigned.
      showUnassigned: showUnassigned || cellsUnavailable,
      focus,
      opacity,
    }),
    [
      cellPalette,
      cellsUnavailable,
      focus,
      hiddenGenes,
      opacity,
      shownColorBy,
      shownGeneColor,
      showUnassigned,
    ],
  )
  const transcripts = useMemo(
    () => packRegionTranscripts(points, cells, frame, style),
    [cells, frame, points, style],
  )
  const outlinePaths = useMemo(
    () => (showBoundaries ? regionOutlinePaths(outlines, frame, style) : null),
    [frame, outlines, showBoundaries, style],
  )
  const nucleusPaths = useMemo(
    () => (offersNuclei && showNuclei ? regionNucleusPaths(nuclei, frame, style) : null),
    [frame, nuclei, offersNuclei, showNuclei, style],
  )
  const layerInput = useMemo(
    (): RegionLayerInput => ({
      transcripts,
      outlines: outlinePaths,
      nuclei: nucleusPaths,
      pointSize,
    }),
    [nucleusPaths, outlinePaths, pointSize, transcripts],
  )
  const shownDepthScaleLog2 = depthScaleLog2 ?? openingRegionDepthScaleLog2(frame)
  const depthScale = 2 ** shownDepthScaleLog2
  const createLayers = useCallback(
    () => regionLayers(layerInput, depthScale),
    [depthScale, layerInput],
  )
  const layers = useMemo(() => createLayers(), [createLayers])
  const extent = useMemo(() => regionExtent(frame, depthScale), [depthScale, frame])
  // The same object while nothing moves, so a screenshot knows when it last
  // moved.
  const shownViewState = useMemo(
    () =>
      viewState ??
      fittedRegionViewState(extent, size ?? DEFAULT_SIZE, size?.leftInset ?? 0),
    [extent, size, viewState],
  )
  const lookAlong = (name: OrbitAxisName) => {
    setViewState(viewAlongAxis(shownViewState, name))
  }
  const focusCell = useCallback(
    (cellId: string | null) => {
      setFocused((previous) =>
        cellId === null || (previous?.key === read.key && previous.cellId === cellId)
          ? null
          : { key: read.key, cellId },
      )
    },
    [read.key],
  )
  const handleHover = useCallback(
    (info: PickingInfo) => {
      const pick = regionPick(info, layerInput)
      setHover(
        pick === null
          ? null
          : {
              pick,
              x: info.x,
              y: info.y,
              key: `${info.layer?.id ?? ''}:${info.index.toString()}`,
            },
      )
    },
    [layerInput],
  )
  // Escape hides the tip until the pointer reaches another item.
  const hoverHidden = useEscapeHiddenTip(hover?.key ?? null)
  const handleClick = useCallback(
    (info: PickingInfo) => {
      const pick = regionPick(info, layerInput)

      const cellId =
        pick === null
          ? null
          : pick.kind === 'transcript'
            ? (points[pick.index]?.cellId ?? null)
            : pick.kind === 'nucleus'
              ? (nuclei[pick.nucleus]?.cellId ?? null)
              : (outlines[pick.outline]?.cellId ?? null)

      if (pick === null) {
        focusCell(null)
      } else if (cellId !== null) {
        focusCell(cellId)
        onOpenCell?.(cellId)
      }
    },
    [focusCell, layerInput, nuclei, onOpenCell, outlines, points],
  )
  const handleViewStateChange = useCallback(
    ({ viewState: next }: { readonly viewState: unknown }) => {
      setViewState(next as OrbitViewState)
    },
    [],
  )

  useEffect(() => {
    const element = containerRef.current

    if (element === null || typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
          leftInset: cardsLeftInset(element),
        })
      }
    })

    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])

  const geneLegend = useMemo(
    () => (shownColorBy === 'gene' ? regionGeneLegend(points, style) : []),
    [points, shownColorBy, style],
  )
  const focusCount = focus === null ? null : (cells.transcriptCounts[focus] ?? 0)
  const statusLines = regionStatusLines({
    read,
    points,
    cells,
    frame,
    request,
    perGene,
    topGenes,
    scan: scanState,
    outlineCount: outlines.length,
    nucleusCount: nuclei.length,
  })

  // Screenshots draw the view as it is when one is taken. The runner never
  // changes, so connecting it redraws nothing.
  const viewChangedAtRef = useRef(0)
  useEffect(() => {
    viewChangedAtRef.current = performance.now()
  }, [shownViewState])
  const screenshotSourceRef = useRef<ScreenshotCoverSource>(() => null)
  useLayoutEffect(() => {
    screenshotSourceRef.current = () => {
      const element = canvasHostRef.current
      if (element === null) return null
      const placed = element.getBoundingClientRect()
      if (placed.width <= 0 || placed.height <= 0) return null
      const drawn = transcripts.front.length + transcripts.faint.length

      return {
        orbit: { view, viewState: shownViewState },
        viewport: { width: placed.width, height: placed.height },
        origin: { x: placed.left, y: placed.top },
        layers: createLayers,
        overlays: { scaleBar: null, axes: null, legend: [], selections: [] },
        label: '3D view',
        description: [
          "3D view of the selection's transcripts",
          `${drawn.toLocaleString('en')} ${drawn === 1 ? 'transcript' : 'transcripts'}`,
          `coloured by ${shownColorBy}`,
          ...(focusCellId === null ? [] : [`cell ${focusCellId} in front`]),
          `depth ${formatDepthScale(depthScale)}`,
          ...(perspective ? [] : ['orthographic']),
        ].join(', '),
        loading:
          read.transcripts.status === 'loading' ||
          read.outlines.status === 'loading' ||
          read.nuclei.status === 'loading',
        covers: 'main',
        viewChangedAt: viewChangedAtRef.current,
      }
    }
  })
  useEffect(
    () => screenshot?.connectCover(() => screenshotSourceRef.current()),
    [screenshot],
  )

  return (
    <section
      className="volume-viewer region-viewer"
      aria-label="3D view of the selection"
      ref={containerRef}
      onPointerLeave={() => {
        setHover(null)
      }}
    >
      <div
        className="volume-viewer-canvas"
        ref={canvasHostRef}
        {...orbitCanvasProps('3D selection canvas area', keysId)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && focusCellId !== null) {
            event.preventDefault()
            event.stopPropagation()
            focusCell(null)
            return
          }

          handleOrbitKey(
            event,
            () => {
              setViewState(null)
            },
            lookAlong,
          )
        }}
      >
        <MemoDeckGL
          Deck={ReleasingDeck}
          views={view}
          viewState={shownViewState}
          onViewStateChange={handleViewStateChange}
          onHover={handleHover}
          onClick={handleClick}
          pickingRadius={PICKING_RADIUS_PIXELS}
          controller
          layers={layers}
          onLoad={handleDeckLoad}
          onDeviceInitialized={webgl2.onDeviceInitialized}
          onError={webgl2.onError}
        />
      </div>
      <OrbitAxes
        rotationX={shownViewState.rotationX ?? 0}
        rotationOrbit={shownViewState.rotationOrbit ?? 0}
        onLookAlong={lookAlong}
      />
      <div
        className="volume-viewer-toolbar"
        role="group"
        aria-label="3D selection settings"
      >
        <Segmented
          title="What colours the transcripts"
          label="Colour by"
          value={shownColorBy}
          options={cellsUnavailable ? COLOR_BY_OPTIONS_WITHOUT_CELLS : COLOR_BY_OPTIONS}
          onChange={setColorBy}
        />
        {scanState !== null &&
        !scanComplete &&
        (scanStarted || (needsGenes && topGeneCount !== null)) ? (
          <RegionScanControl
            state={scanState}
            waiting={scanAsks > 0 && readLoading && !scanStarted}
            onStart={readAllGenes}
            onCancel={scan.cancel}
          />
        ) : null}
        {needsGenes && topGeneCount !== null && !scanComplete ? (
          <Select
            title="How many of the selection's most abundant genes to show, while no gene is selected"
            label="Top genes"
            value={String(topGeneCount)}
            options={TOP_GENE_COUNT_OPTIONS}
            onChange={(value) => {
              setTopGeneCount(Number(value))
            }}
            className="region-viewer-top-genes"
          />
        ) : null}
        <Slider
          className="volume-viewer-depth"
          title="Stretch or flatten the transcripts along z; ×1 is their true depth"
          label="Depth"
          min={MIN_REGION_DEPTH_SCALE_LOG2}
          max={MAX_REGION_DEPTH_SCALE_LOG2}
          step={1}
          value={shownDepthScaleLog2}
          formatValue={(value) => formatDepthScale(2 ** value)}
          onChange={setDepthScaleLog2}
        />
        {loaders.loadOutlines === null ? null : (
          <Switch
            title="Draw each cell's outline at the bottom and the top of the transcripts' depth"
            label="Boundaries"
            checked={showBoundaries}
            onChange={setShowBoundaries}
          />
        )}
        {offersNuclei ? (
          <Switch
            title="Draw each cell's nucleus, as its outline is drawn, to see which transcripts lie over it"
            label="Nuclei"
            checked={showNuclei}
            onChange={setShowNuclei}
          />
        ) : null}
        <Switch
          title={
            cellsUnavailable
              ? "This run's transcripts have no cells, so none is unassigned"
              : 'Show the transcripts that are not assigned to a cell'
          }
          label="Unassigned"
          checked={showUnassigned || cellsUnavailable}
          disabled={cellsUnavailable}
          onChange={setShowUnassigned}
        />
        <Switch
          title="Draw nearer things larger. Off draws every depth at one scale, so that from above each outline's rings line up and a transcript is over the part of the cell it is in"
          label="Perspective"
          checked={perspective}
          onChange={setPerspective}
        />
        {shownColorBy === 'gene' && geneLegend.length > 0 ? (
          <p
            className="section-stack-summary section-stack-transcripts"
            title="The genes drawn, most transcripts first, each in its colour"
          >
            {geneLegend.slice(0, MAX_LEGEND_GENES).map((gene) => (
              <span className="section-stack-transcript-gene" key={gene.name}>
                <Swatch color={gene.color} />
                {gene.name}
              </span>
            ))}
            {geneLegend.length > MAX_LEGEND_GENES
              ? ` +${(geneLegend.length - MAX_LEGEND_GENES).toLocaleString()}`
              : null}
          </p>
        ) : null}
        {shownColorBy === 'cell' &&
        (result !== null || scanPoints !== null) &&
        cells.unassignedCount > 0 ? (
          <p
            className="section-stack-summary section-stack-transcripts"
            title="Each cell has its own colour, which its neighbours do not share where the palette allows"
          >
            <span className="section-stack-transcript-gene">
              <Swatch color={UNASSIGNED_COLOR} />
              Unassigned
            </span>
            <span className="section-stack-transcript-gene">
              {REGION_CELL_PALETTE.slice(0, 4).map((color) => (
                <Swatch color={color} key={color.join()} />
              ))}
              A cell each
            </span>
          </p>
        ) : null}
        {shownColorBy === 'cell' && cellKey.items.length > 0 ? (
          <div className="section-stack-classes">
            <span className="section-stack-scale-genes">Cells</span>
            {/* Each cell's colour by its ID; pressing one shows it in front,
                as clicking it in the view does (a11y-ui review ISS-109). */}
            <ul aria-label="Cells by colour">
              {cellKey.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="region-viewer-cell"
                    title={
                      focusCellId === item.id
                        ? 'Show every cell again'
                        : `Show cell ${item.id} in front`
                    }
                    aria-pressed={focusCellId === item.id}
                    onClick={() => {
                      focusCell(item.id)
                    }}
                  >
                    <Swatch color={item.color} />
                    <span className="section-stack-class-label">{item.id}</span>
                    <span className="section-stack-class-count">
                      {item.transcripts.toLocaleString()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {cellKey.more === 0 ? null : (
              <span className="section-stack-class-count">
                {`+${plural(cellKey.more, 'cell', 'cells')} with fewer transcripts`}
              </span>
            )}
          </div>
        ) : null}
        {focusCellId === null ? null : (
          <div className="region-viewer-focus">
            <p className="section-stack-summary" aria-live="polite">
              <span className="region-viewer-focus-cell">Cell {focusCellId}</span>:{' '}
              {plural(focusCount ?? 0, 'transcript', 'transcripts')} in view
            </p>
            <IconButton
              title="Show every cell again (Escape)"
              icon={<CloseIcon />}
              onClick={() => {
                focusCell(null)
              }}
            />
          </div>
        )}
        <div className="volume-viewer-actions">
          <IconButton
            title="Reset the 3D view"
            icon={<FitIcon />}
            onClick={() => {
              setViewState(null)
            }}
          />
          <Button title="Return to the 2D view" onClick={onClose}>
            2D View
          </Button>
        </div>
      </div>
      <div className="volume-viewer-status">
        {needsGenes && topGenes === null && !scanStarted ? (
          <TopGenesPrompt
            ranking={geneRanking}
            asked={topGeneCount !== null}
            scan={scan.view}
            onReadAll={readAllGenes}
            onShow={() => {
              setTopGeneCount(DEFAULT_REGION_TOP_GENE_COUNT)
            }}
          />
        ) : null}
        {statusLines.map((line) => (
          <p
            className={
              line.error ? 'viewport-message viewport-message-error' : 'viewport-message'
            }
            key={line.text}
            aria-live={line.error ? 'assertive' : 'polite'}
          >
            {line.text}
          </p>
        ))}
        {webgl2.unavailable ? (
          <p className="viewport-message viewport-message-error" role="status">
            {noWebgl2Notice('The transcripts')}
          </p>
        ) : null}
      </div>
      {hover === null || hoverHidden ? null : (
        <RegionHoverTooltip
          hover={hover}
          points={points}
          outlines={outlines}
          nuclei={nuclei}
          cells={cells}
          geneColor={shownGeneColor}
          hoverTooltips={hoverTooltips}
          unitLabel={unitLabel}
        />
      )}
      <VolumeViewerHint
        keysId={keysId}
        pointerHints={onOpenCell === undefined ? POINTER_HINTS : OPEN_CELL_HINTS}
      />
    </section>
  )
}

const NO_POINTS: readonly TranscriptPoint[] = []

// How much of the view's left the cards cover (the Selection card stays open
// beside the view), so the region is fitted right of them.
function cardsLeftInset(container: HTMLElement): number {
  const cards = container.ownerDocument.querySelector('.shell-card-stack')
  if (cards === null) return 0

  const view = container.getBoundingClientRect()
  const covered = cards.getBoundingClientRect()

  return covered.width > 0 &&
    covered.height > 0 &&
    covered.left < view.left + view.width / 2
    ? Math.max(0, covered.right - view.left)
    : 0
}

function Swatch({ color }: { readonly color: Color }) {
  return (
    <span
      className="section-stack-transcript-swatch"
      style={{ background: `rgb(${color.slice(0, 3).join(',')})` }}
      aria-hidden="true"
    />
  )
}

// A transcript shows the 2D view's tooltip; an outline names its cell and
// counts its transcripts in view, and a nucleus also those its source marks
// as over it (Settings › Hover tooltips applies to both).
function RegionHoverTooltip({
  hover,
  points,
  outlines,
  nuclei,
  cells,
  geneColor,
  hoverTooltips,
  unitLabel,
}: {
  readonly hover: RegionHover
  readonly points: readonly TranscriptPoint[]
  readonly outlines: ReturnType<typeof regionOutlines>
  readonly nuclei: ReturnType<typeof regionOutlines>
  readonly cells: ReturnType<typeof regionCells>
  readonly geneColor: (featureName: string) => Color
  readonly hoverTooltips: boolean
  readonly unitLabel: string
}) {
  const screen = { x: hover.x, y: hover.y }

  if (hover.pick.kind === 'transcript') {
    const point = points[hover.pick.index]
    const [transcript] =
      point === undefined
        ? []
        : transcriptPointsToLayerData([point], 'feature', { featureColor: geneColor })

    return transcript === undefined ? null : (
      <TranscriptHoverTooltip detail={{ transcript, screen }} unitLabel={unitLabel} />
    )
  }

  const nucleus = hover.pick.kind === 'nucleus'
  const outline = nucleus ? nuclei[hover.pick.nucleus] : outlines[hover.pick.outline]
  if (outline === undefined || !hoverTooltips) return null
  const count = cells.transcriptCounts[outline.cell] ?? 0
  const overNucleus = nucleus
    ? regionNucleusOverlapCount(points, cells, outline.cell)
    : null

  return (
    <PointerTooltip x={screen.x} y={screen.y} className="linked-section-tooltip">
      <p>
        {nucleus ? 'Nucleus of cell' : 'Cell'} {outline.cellId}
      </p>
      <p>{plural(count, 'transcript', 'transcripts')} in view</p>
      {overNucleus === null ? null : (
        <p>{overNucleus.toLocaleString()} over the nucleus</p>
      )}
    </PointerTooltip>
  )
}

interface StatusLine {
  readonly text: string
  readonly error: boolean
}

// What the view says under its canvas: what it read, what it could not.
function regionStatusLines({
  read,
  points,
  cells,
  frame,
  request,
  perGene,
  topGenes,
  scan,
  outlineCount,
  nucleusCount,
}: {
  readonly read: ReturnType<typeof useRegionTranscripts>
  readonly points: readonly TranscriptPoint[]
  readonly cells: ReturnType<typeof regionCells>
  readonly frame: ReturnType<typeof regionFrame>
  readonly request: RegionReadRequest
  readonly perGene: boolean
  readonly topGenes: RegionTopGenes | null
  readonly scan: TranscriptScanState | null
  readonly outlineCount: number
  readonly nucleusCount: number
}): readonly StatusLine[] {
  const lines: StatusLine[] = []
  const { transcripts } = read
  const scanStarted = scan !== null && regionScanStarted(scan)
  // Part-way through a scan the QV and cells of some transcripts are not
  // read, so only the count is said.
  const summary =
    scanStarted && !scan.complete
      ? `${points.length.toLocaleString()} ${points.length === 1 ? 'transcript' : 'transcripts'} drawn so far.`
      : regionSummaryText(points, cells, frame, request.minQv, {
          cellsKnown:
            transcripts.status !== 'ready' ||
            transcripts.result.cellsUnavailable === undefined,
        })

  if (transcripts.status === 'idle') {
    // The genes prompt says why, unless a scan holds the transcripts.
    if (scanStarted) {
      lines.push({ text: summary, error: false })
      if (scan.complete && request.featureNames.length > 0) {
        lines.push({
          text: `Only the selected genes: ${geneNames(request.featureNames)}.`,
          error: false,
        })
      }
    }
  } else if (transcripts.status === 'loading') {
    lines.push({ text: "Reading the selection's transcripts…", error: false })
  } else if (transcripts.status === 'error') {
    lines.push({ text: transcripts.message, error: true })
  } else {
    lines.push({ text: summary, error: false })

    if (transcripts.result.hitPointLimit) {
      lines.push({
        text: regionLimitText(
          request.pointLimit,
          transcripts.result.sampled === true
            ? { regionCount: transcripts.result.regionCount }
            : undefined,
        ),
        error: false,
      })
    }

    if (transcripts.result.cellsUnavailable !== undefined) {
      lines.push({
        text: `${transcripts.result.cellsUnavailable} They are coloured by gene.`,
        error: false,
      })
    }

    if (perGene && request.featureNames.length > 0) {
      lines.push({
        text: `The selected genes only, as this dataset stores transcripts by gene: ${geneNames(request.featureNames)}.`,
        error: false,
      })
    } else if (topGenes !== null && !scanStarted) {
      lines.push({ text: regionTopGenesText(topGenes), error: false })
    }
  }

  const scanText = scan === null ? null : regionScanText(scan)
  if (scanText !== null) {
    lines.push({ text: scanText, error: scan?.error !== null })
  }

  const outlineLine = outlineStatus(
    read.outlines,
    outlineCount,
    transcripts.status,
    read.nuclei.status === 'over-limit',
  )
  if (outlineLine !== null) lines.push(outlineLine)

  const nucleusLine = nucleusStatus(read.nuclei, nucleusCount, outlineCount)
  if (nucleusLine !== null) lines.push(nucleusLine)

  return lines
}

// The cell outlines' line says when both are over the limit.
function nucleusStatus(
  nuclei: RegionOutlinesState,
  nucleusCount: number,
  outlineCount: number,
): StatusLine | null {
  switch (nuclei.status) {
    case 'none':
    case 'over-limit':
      return null
    case 'loading':
      return { text: 'Reading nucleus outlines…', error: false }
    case 'error':
      return {
        text: `Nucleus outlines could not be read: ${nuclei.message}`,
        error: true,
      }
    case 'ready':
      return nucleusCount === 0 && outlineCount > 0
        ? { text: "No nuclei for the selection's cells.", error: false }
        : null
  }
}

function outlineStatus(
  outlines: RegionOutlinesState,
  outlineCount: number,
  transcripts: RegionTranscriptsState['status'],
  nucleiOverLimit: boolean,
): StatusLine | null {
  switch (outlines.status) {
    case 'none':
      return null
    case 'loading':
      return { text: 'Reading cell outlines…', error: false }
    case 'error':
      return { text: `Cell outlines could not be read: ${outlines.message}`, error: true }
    case 'over-limit':
      return {
        text: `${nucleiOverLimit ? 'Cell and nucleus outlines' : 'Cell outlines'} are not drawn: the selection holds ${
          outlines.count === null ? 'more' : outlines.count.toLocaleString()
        } cells, over the Boundary limit of ${outlines.limit.toLocaleString()}. Draw a smaller region, or raise the limit in Settings.`,
        error: false,
      }
    case 'ready':
      return transcripts === 'ready' && outlineCount === 0
        ? { text: 'No cell outlines in the selection.', error: false }
        : null
  }
}

// With no gene selected on a per-gene dataset: what the view needs, and a
// button to show the selection's most abundant genes once they are counted.
// Once asked, it waits for the counts of each selection shown.
function TopGenesPrompt({
  ranking,
  asked,
  scan,
  onShow,
  onReadAll,
}: {
  readonly ranking: RegionGeneRanking
  readonly asked: boolean
  readonly scan: RegionScanView
  readonly onShow: () => void
  readonly onReadAll: () => void
}) {
  const offered = !asked && ranking.status !== 'unavailable' && !isEmptyRanking(ranking)
  const text =
    asked && ranking.status === 'loading'
      ? "Counting the selection's genes to show its most abundant…"
      : regionTopGenesPrompt(ranking)

  return (
    <div className="viewport-message viewport-message-notice region-viewer-genes">
      <p aria-live="polite">{text}</p>
      {offered ? (
        <Button
          title={
            ranking.status === 'ready'
              ? `Read the ${DEFAULT_REGION_TOP_GENE_COUNT.toLocaleString()} genes most abundant in the selection's cells, as the Selection card's Genes tab ranks them`
              : "Waiting for the Selection card to count the selection's genes"
          }
          disabled={ranking.status !== 'ready'}
          onClick={onShow}
        >
          Show the top {DEFAULT_REGION_TOP_GENE_COUNT.toLocaleString()} genes
        </Button>
      ) : null}
      {!asked && scan.status === 'ready' ? (
        <Button title={regionScanButtonTitle(scan.state)} onClick={onReadAll}>
          Read All Genes ({formatBytes(scan.state.bytesTotal)})
        </Button>
      ) : null}
    </div>
  )
}

// Read All Genes in the toolbar: its cost, then how far it is with Cancel,
// then Continue Reading once stopped. A scan over its row limit cannot go on.
function RegionScanControl({
  state,
  waiting,
  onStart,
  onCancel,
}: {
  readonly state: TranscriptScanState
  // Asked for, and waiting for the top genes to be read first.
  readonly waiting: boolean
  readonly onStart: () => void
  readonly onCancel: () => void
}) {
  if (waiting) {
    return (
      <p className="section-stack-summary" aria-live="polite">
        Reading all genes after the top genes…
      </p>
    )
  }

  if (state.running) {
    return (
      <div className="region-viewer-focus">
        <p className="section-stack-summary" aria-live="polite">
          Reading all genes: {regionScanProgress(state)}
        </p>
        <Button title="Stop reading; the transcripts read so far stay" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    )
  }

  if (state.overLimit) return null

  const started = regionScanStarted(state)

  return (
    <Button title={regionScanButtonTitle(state)} onClick={onStart}>
      {started
        ? `Continue Reading (${formatBytes(Math.max(0, state.bytesTotal - state.bytesDone))})`
        : `Read All Genes (${formatBytes(state.bytesTotal)})`}
    </Button>
  )
}

function isEmptyRanking(ranking: RegionGeneRanking): boolean {
  return ranking.status === 'ready' && ranking.genes.length === 0
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

function formatDepthScale(scale: number): string {
  return `×${Number(scale.toFixed(2)).toString()}`
}
