import type { Color } from '@deck.gl/core'
import type { InteractionState, Layer, OrbitViewState, PickingInfo } from '@deck.gl/core'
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
  useSyncExternalStore,
} from 'react'
import { removeDeckFromTabOrder } from '../../components/deckTabOrder'
import { PointerTooltip } from '../../components/PointerTooltip'
import { ReleasingDeck } from '../../components/releasingDeck'
import {
  Button,
  Disclosure,
  FitIcon,
  IconButton,
  Slider,
  Switch,
} from '../../components/ui'
import { useEscapeHiddenTip } from '../../components/ui/useEscapeHidesTip'
import { fittedVolumeViewState } from '../../components/volumeViewerModel'
import { OrbitAxes } from '../../components/OrbitAxes'
import { viewAlongAxis, type OrbitAxisName } from '../../components/orbitAxesModel'
import { handleOrbitKey, orbitCanvasProps } from '../../components/orbitKeyboard'
import { VolumeViewerHint } from '../../components/VolumeViewerHint'
import { noWebgl2Notice, useDeckWebgl2 } from '../../components/useDeckDeviceLoss'
import { TRANSCRIPT_EXACT_RENDER_LIMIT } from '../../data/transcriptOverlay'
import { BOUNDARY_VIEWPORT_CELL_LIMIT } from '../../rendering/boundaryViewport'
import { metadataScaleGradient } from '../../rendering/cellStyling'
import { geneExpressionScaleGradient } from '../../rendering/deckLayerColors'
import { DEFAULT_CELL_BOUNDARY_OPACITY } from '../../rendering/layerOpacity'
import { metadataValueText } from '../annotations/annotationModel'
import { formatGeneScaleValue } from '../genes/geneControlsModel'
import {
  formatPercentile,
  geneScaleBounds,
  geneScalePercentile,
  geneScoreSpread,
} from '../genes/geneScaleRange'
import { collectionEntryLabel } from './collectionModel'
import type { PreviewBounds, PreviewScores } from './collectionPreviewData'
import type { CollectionPreviewStore, PreviewEntry } from './collectionPreviewStore'
import type { LinkedSectionsColoring } from './LinkedSections'
import { sectionOverlay } from './linkedSectionLayers'
import type { PanelBoundaryLoaders } from './panelBoundaries'
import { stackImageOrder } from './stackImageOrder'
import { sectionFootprint } from './stackFootprint'
import {
  stackBoundaryShare,
  stackDetailStatus,
  stackImagePlan,
  stackTranscriptLegend,
  type StackDetailSection,
} from './stackDetailModel'
import { DEFAULT_STACK_IMAGE_OPACITY } from './stackImageModel'
import { StackSectionData, type StackSectionReport } from './StackSectionData'
import { stackTranscriptBudgets, stackTranscriptShare } from './stackTranscriptsModel'
import type { StackTranscriptLoaders } from './useStackTranscripts'
import type { MainImageChannels, PanelImageLoaders } from './usePanelImage'
import { useFocusHandOff } from './useFocusHandOff'
import { stackPythonLayers, type StackPythonSource } from './stackPythonLayers'
import { stackLegendSections } from './stackScreenshot'
import type {
  ScreenshotCoverSource,
  ScreenshotRunner,
} from '../screenshot/screenshotRunner'
import {
  contextPointCount,
  MOVING_CONTEXT_POINT_LIMIT,
  SECTION_STACK_VIEW,
  sectionStackLayers,
  stackPick,
  stackPickDepth,
  stackPickPosition,
  stackCellColors,
  stackPickText,
  type StackSectionInput,
} from './sectionStackLayers'
import {
  cellViewStatus,
  MAX_STACK_DEPTH_SCALE_LOG2,
  MIN_STACK_DEPTH_SCALE_LOG2,
  OPENING_STACK_VIEW,
  openingStackDepthScaleLog2,
  sectionDepthRange,
  sectionModelMatrix,
  shownSections,
  STACK_DEPTH_SCALE_STEP_LOG2,
  stackBounds,
  stackDepths,
  stackFrame,
  stackStatus,
  stackViewLink,
  type StackCamera,
  type StackDepthRange,
  type StackSection,
  type StackView,
} from './sectionStackModel'

// Serial sections stacked in 3D, over the views: each section's cells from
// its collection preview, at its depth, coloured as the main view colours
// cells. Closing it returns to the views underneath, which stay mounted.
// With mode 'cells', the one section is the open dataset, whose cells have
// their own depths (a third spatial coordinate). A screenshot draws it in
// place of what it covers: the main view (cells) or every viewer (sections).

interface SectionStackViewerProps {
  // Shallowest first.
  readonly sections: readonly StackSection[]
  readonly mode?: 'sections' | 'cells'
  readonly store: CollectionPreviewStore | null
  readonly coloring: LinkedSectionsColoring
  readonly cellPointScale: number
  // Settings › Hover tooltips.
  readonly hoverTooltips: boolean
  // The Python console's layers, for the open dataset's cells (mode
  // 'cells'); null or left out when it has drawn none.
  readonly python?: StackPythonSource | null
  // The main view's own colours of the open dataset's cells, by cell ID,
  // under the Cell color modes a preview cannot read: transcript count, cell
  // area and Distinct (mode 'cells', plan 24, 43).
  readonly cellColors?: ReadonlyMap<string, Color> | null
  // Takes screenshots of the views (plan 27): the stack connects its own.
  readonly screenshot?: ScreenshotRunner | null
  // The camera, Depth and sections shown that it opens with.
  readonly initialView?: StackView
  // Each change to them once it rests, for the link.
  readonly onViewChange?: (view: StackView) => void
  // Opens the section clicked, at the point clicked in its dataset's
  // coordinates (mode 'sections').
  readonly onOpenSection?: (
    section: StackSection,
    point: readonly [number, number],
  ) => void
  // What a section draws beside its cells (mode 'sections'): its image as a
  // plane at its depth, the outlines of the cells in view, and the selected
  // genes' transcripts in view. The stack offers each control only with its
  // loaders.
  readonly imageLoaders?: PanelImageLoaders | null
  // The main view's image channels, whose colours and windows a section's
  // image starts from, as a panel's does.
  readonly mainChannels?: MainImageChannels | null
  readonly boundaryLoaders?: PanelBoundaryLoaders | null
  // Settings › Boundary limit, shared by the sections shown, and the main
  // view's Boundary opacity.
  readonly boundaryCellLimit?: number
  readonly cellBoundaryOpacity?: number
  readonly transcriptLoaders?: StackTranscriptLoaders | null
  // The Transcripts section's exact point limit, which the sections shown
  // share.
  readonly transcriptPointLimit?: number
  readonly onClose: () => void
}

interface StackHover {
  readonly x: number
  readonly y: number
  readonly text: string
}

const MemoDeckGL = memo(DeckGL) as typeof DeckGL
const DEFAULT_SIZE = { width: 800, height: 600 }
const NO_GENES: readonly string[] = []
const NO_REPORTS: readonly (StackSectionReport | undefined)[] = []
const NO_FOOTPRINTS: readonly (PreviewBounds | null)[] = []
const NO_CLASS_COLORS: Readonly<Record<string, string>> = {}
const PICKING_RADIUS_PIXELS = 6
// The link takes the view once it has rested this long, as the panels'.
const VIEW_REPORT_DELAY_MS = 180
const OPEN_HINTS = ['Click a section to open it']
// Genes named in the transcripts' legend; the rest are counted.
const MAX_LEGEND_GENES = 4

export function SectionStackViewer({
  sections,
  mode = 'sections',
  store,
  coloring,
  cellPointScale,
  hoverTooltips,
  python = null,
  cellColors = null,
  screenshot = null,
  initialView = OPENING_STACK_VIEW,
  onViewChange,
  onOpenSection,
  imageLoaders = null,
  mainChannels = null,
  boundaryLoaders = null,
  boundaryCellLimit = BOUNDARY_VIEWPORT_CELL_LIMIT,
  cellBoundaryOpacity = DEFAULT_CELL_BOUNDARY_OPACITY,
  transcriptLoaders = null,
  transcriptPointLimit = TRANSCRIPT_EXACT_RENDER_LIMIT,
  onClose,
}: SectionStackViewerProps) {
  const containerRef = useRef<HTMLElement>(null)
  useFocusHandOff(containerRef)
  // The canvas host, the Tab stop that hands keys to deck.gl's root, which
  // leaves the tab order once loaded (orbitKeyboard.ts).
  const canvasHostRef = useRef<HTMLDivElement>(null)
  const handleDeckLoad = useCallback(() => {
    removeDeckFromTabOrder(canvasHostRef.current)
  }, [])
  const webgl2 = useDeckWebgl2()
  const [size, setSize] = useState<{
    readonly width: number
    readonly height: number
  } | null>(null)
  // Null until the Depth control is moved: the stretch the stack opens with.
  const [depthScaleLog2, setDepthScaleLog2] = useState<number | null>(
    initialView.depthScaleLog2,
  )
  const [showContext, setShowContext] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(() => !narrowScreen())
  // Whether the camera is moving, for a stack heavy enough to draw less then.
  const [moving, setMoving] = useState(false)
  const handleInteractionState = useCallback((state: InteractionState) => {
    setMoving(
      state.isDragging === true ||
        state.isPanning === true ||
        state.isRotating === true ||
        state.isZooming === true ||
        state.inTransition === true,
    )
  }, [])
  // What each section draws beside its cells: all off, so a stack of many
  // large sections reads nothing more until asked.
  const [showImages, setShowImages] = useState(false)
  const [imageOpacity, setImageOpacity] = useState(DEFAULT_STACK_IMAGE_OPACITY)
  const [showBoundaries, setShowBoundaries] = useState(false)
  const [showTranscripts, setShowTranscripts] = useState(false)
  const [reports, setReports] = useState(NO_REPORTS)
  const handleReport = useCallback((index: number, report: StackSectionReport) => {
    setReports((current) => {
      if (current[index] === report) return current

      const next = [...current]
      next[index] = report
      return next
    })
  }, [])
  const [viewState, setViewState] = useState<OrbitViewState | null>(() =>
    initialView.camera === null ? null : orbitViewStateOf(initialView.camera),
  )
  // The depths of the sections shown, null for all of them.
  const [range, setRange] = useState<StackDepthRange | null>(initialView.range)
  const keysId = useId()
  const [hover, setHover] = useState<StackHover | null>(null)
  const readPreviews = useMemo(() => previewsReader(sections, store), [sections, store])
  const previews = useSyncExternalStore(store?.subscribe ?? noSubscription, readPreviews)
  const { annotations, colorScale, scaleRange } = coloring
  // Read with the previews, whose version it follows, as classColors is.
  const metadata =
    coloring.metadata === null
      ? null
      : (store?.valueRange(coloring.metadata) ?? coloring.metadata)
  const genes = annotations === null && metadata === null ? coloring.genes : NO_GENES
  // Read with the previews, whose version it follows.
  const classColors =
    annotations === null
      ? NO_CLASS_COLORS
      : (store?.classColors(annotations.colors) ?? annotations.colors)
  // Python's layers take over while they colour or hide cells.
  const pythonColors = python !== null && python.composed.colors !== null
  const pythonDrawn = python !== null && (pythonColors || python.composed.hidden !== null)
  const colored =
    pythonColors || annotations !== null || metadata !== null || genes.length > 0
  const percentile = geneScalePercentile(scaleRange)
  const sharedScale = typeof scaleRange.max === 'number'
  const cellsMode = mode === 'cells'
  // Those outside the range are not drawn; the frame and camera stay the
  // whole stack's, so the stack does not move.
  const { first: firstShown, last: lastShown } = cellsMode
    ? { first: 0, last: sections.length - 1 }
    : shownSections(sections, range)
  const shownRange = useMemo(
    () => (cellsMode ? null : sectionDepthRange(sections, firstShown, lastShown)),
    [cellsMode, firstShown, lastShown, sections],
  )
  // The key to the classes the shown sections draw, as the screenshot
  // prints it (a11y-ui review ISS-172).
  const classKey = useMemo(() => {
    if (annotations === null || pythonDrawn) return null
    const [section] = stackLegendSections({
      cellsMode,
      genes,
      colorScale,
      scaleRange,
      metadata,
      annotations,
      classColors,
      previews: previews.slice(firstShown, lastShown + 1),
      pythonDrawn,
    })
    if (section?.kind !== 'categories') return null
    const items = section.items.filter(({ visible, count }) => visible && count > 0)
    return items.length === 0 ? null : { title: section.title, items }
  }, [
    annotations,
    cellsMode,
    classColors,
    colorScale,
    firstShown,
    genes,
    lastShown,
    metadata,
    previews,
    pythonDrawn,
    scaleRange,
  ])
  const frame = useMemo(
    () => stackFrame(stackDepths(sections, previews), stackBounds(sections, previews)),
    [previews, sections],
  )
  const shownDepthScaleLog2 = depthScaleLog2 ?? openingStackDepthScaleLog2(frame)
  const depthScale = 2 ** shownDepthScaleLog2
  // Each section's colouring and gene scale. On Auto or a percentile top, a
  // section tops out at that percentile of its own scores, as its panel and
  // preview do; a typed top is shared.
  const colorings = useMemo(
    () =>
      previews.map((preview) => {
        const overlay =
          cellsMode && cellColors !== null && preview?.cells != null
            ? stackCellColors(preview.cells, cellColors)
            : sectionOverlay(preview, {
                genes,
                annotations,
                metadata,
                classColors,
              })
        const top = overlay?.kind === 'scores' ? ownTop(overlay.scores, percentile) : 0
        const { min, max } = geneScaleBounds(scaleRange, top)

        return { overlay, scaleMin: min, scaleMax: max }
      }),
    [
      annotations,
      cellColors,
      cellsMode,
      classColors,
      genes,
      metadata,
      percentile,
      previews,
      scaleRange,
    ],
  )
  const baseInputs = useMemo(
    (): readonly (StackSectionInput | null)[] =>
      sections.map((section, index) => {
        const preview = previews[index] ?? null
        const sectionColoring = colorings[index]
        if (
          preview?.cells == null ||
          frame === null ||
          sectionColoring === undefined ||
          index < firstShown ||
          index > lastShown
        ) {
          return null
        }

        return {
          cells: preview.cells,
          classes: preview.classes,
          ...sectionColoring,
          modelMatrix: sectionModelMatrix(frame, section, depthScale),
          python: python === null ? null : stackPythonLayers(python, preview.cells),
        }
      }),
    [colorings, depthScale, firstShown, frame, lastShown, previews, python, sections],
  )
  // What each section draws beside its cells, as it reads it. The sections'
  // places are the base inputs'; nothing here moves a section.
  const details = !cellsMode && (showImages || showBoundaries || showTranscripts)
  const inputs = useMemo(
    (): readonly (StackSectionInput | null)[] =>
      details
        ? baseInputs.map((input, index) => {
            const report = reports[index]
            if (input === null || report === undefined) return input

            return {
              ...input,
              image: showImages ? report.image.plane : null,
              outlines: showBoundaries ? report.outlines.outlines : null,
              transcripts: showTranscripts ? report.transcripts.transcripts : null,
            }
          })
        : baseInputs,
    [baseInputs, details, reports, showBoundaries, showImages, showTranscripts],
  )
  // The faint cells of a stack too heavy to blend at every frame are left out
  // while the camera moves.
  const heavy = useMemo(
    () => contextPointCount(inputs, showContext) > MOVING_CONTEXT_POINT_LIMIT,
    [inputs, showContext],
  )
  const contextVisible = !(moving && heavy)
  const extent = useMemo(
    (): [number, number, number] =>
      frame === null
        ? [1, 1, 1]
        : [
            Math.max(frame.width, 1),
            Math.max(frame.height, 1),
            Math.max(frame.depth * depthScale, 1),
          ],
    [depthScale, frame],
  )
  // The same object while nothing moves: a new one on each render (each
  // hover) made deck.gl redraw every cell.
  const shownViewState = useMemo(
    () => viewState ?? fittedVolumeViewState(extent, size ?? DEFAULT_SIZE),
    [extent, size, viewState],
  )
  // The images' planes, farthest from the camera first, so each blends over
  // those behind it from either side of the stack (stackImageOrder); as
  // text, so the layers are made again only when the order changes.
  const imageOrderKey = useMemo(
    () =>
      !showImages || cellsMode
        ? ''
        : stackImageOrder(
            shownViewState,
            size ?? DEFAULT_SIZE,
            inputs.map((input) => (input?.image == null ? null : input.modelMatrix)),
          ).join(','),
    [cellsMode, inputs, shownViewState, showImages, size],
  )
  const stackOptions = useMemo(
    () => ({
      colorScale,
      radiusScale: cellPointScale,
      showContext,
      contextVisible,
      imageOpacity,
      outlineOpacity: cellBoundaryOpacity,
      ...(imageOrderKey === ''
        ? {}
        : { imageOrder: imageOrderKey.split(',').map(Number) }),
    }),
    [
      cellBoundaryOpacity,
      cellPointScale,
      colorScale,
      contextVisible,
      imageOpacity,
      imageOrderKey,
      showContext,
    ],
  )
  const stack = useMemo(
    () => sectionStackLayers(inputs, stackOptions),
    [inputs, stackOptions],
  )
  // The part of each section in view, for the outlines and transcripts read
  // for it. Where a section lies is its model matrix's (baseInputs).
  const readsView = !cellsMode && (showBoundaries || showTranscripts)
  const footprints = useMemo(
    () =>
      !readsView
        ? NO_FOOTPRINTS
        : baseInputs.map((input) =>
            input === null
              ? null
              : sectionFootprint(
                  shownViewState,
                  size ?? DEFAULT_SIZE,
                  input.modelMatrix,
                  input.cells.bounds,
                ),
          ),
    [baseInputs, readsView, shownViewState, size],
  )
  const stackShownCount = lastShown - firstShown + 1
  const detailSections = useMemo(
    (): readonly StackDetailSection[] =>
      sections.map((section, index) => ({
        name: collectionEntryLabel(section.entry),
        shown: index >= firstShown && index <= lastShown,
        report: reports[index],
      })),
    [firstShown, lastShown, reports, sections],
  )
  // The images' levels are planned once, for every section shown together.
  const imagePlan = useMemo(
    () => stackImagePlan(detailSections, !cellsMode && showImages),
    [cellsMode, detailSections, showImages],
  )
  const transcriptGenes = coloring.genes
  const transcriptBudgets = useMemo(
    () => stackTranscriptBudgets(transcriptPointLimit),
    [transcriptPointLimit],
  )
  const transcriptShare = useMemo(
    () => stackTranscriptShare(stackShownCount, transcriptBudgets),
    [stackShownCount, transcriptBudgets],
  )
  const detailNotes = useMemo(
    () =>
      cellsMode
        ? []
        : stackDetailStatus(detailSections, {
            images: showImages,
            boundaries: showBoundaries,
            transcripts: showTranscripts,
            genes: transcriptGenes,
            boundaryLimit: boundaryCellLimit,
            transcriptBudgets,
            transcriptShare,
          }),
    [
      boundaryCellLimit,
      cellsMode,
      detailSections,
      showBoundaries,
      showImages,
      showTranscripts,
      transcriptBudgets,
      transcriptGenes,
      transcriptShare,
    ],
  )
  const boundaryShare = stackBoundaryShare(boundaryCellLimit, stackShownCount)
  const transcriptLegend = useMemo(
    () => (showTranscripts ? stackTranscriptLegend(detailSections) : []),
    [detailSections, showTranscripts],
  )
  const handleHover = useCallback(
    (info: PickingInfo) => {
      if (!hoverTooltips) return

      const pick = stackPick(info, stack.targets)
      const section = pick === null ? undefined : sections[pick.section]
      const input = pick === null ? null : (inputs[pick.section] ?? null)
      const depth = pick === null || input === null ? null : stackPickDepth(pick, input)
      // The section, then the cell's own depth when it has one.
      const label =
        section === undefined
          ? ''
          : [
              ...(cellsMode ? [] : [collectionEntryLabel(section.entry)]),
              ...(depth === null ? [] : [`z ${formatDepth(section.z + depth)} µm`]),
            ].join(' · ')

      setHover(
        pick === null || section === undefined || input === null
          ? null
          : {
              x: info.x,
              y: info.y,
              text: stackPickText(pick, label, input, genes),
            },
      )
    },
    [cellsMode, genes, hoverTooltips, inputs, sections, stack.targets],
  )
  // Escape hides the tip until the pointer reaches another item.
  const hoverHidden = useEscapeHiddenTip(
    hover === null || !hoverTooltips ? null : hover.text,
  )
  // Stays the same while nothing moves, as the axes are redrawn on each hover
  // otherwise.
  const lookAlong = useCallback(
    (name: OrbitAxisName) => {
      setViewState(viewAlongAxis(shownViewState, name))
    },
    [shownViewState],
  )
  const handleViewStateChange = useCallback(
    ({ viewState: next }: { readonly viewState: unknown }) => {
      setViewState(next as OrbitViewState)
    },
    [],
  )
  const handleClick = useCallback(
    (info: PickingInfo) => {
      const pick = stackPick(info, stack.targets)
      const section = pick === null ? undefined : sections[pick.section]
      const input = pick === null ? null : (inputs[pick.section] ?? null)
      const point =
        pick === null || input === null ? null : stackPickPosition(pick, input)

      if (section !== undefined && point !== null) onOpenSection?.(section, point)
    },
    [inputs, onOpenSection, sections, stack.targets],
  )
  const opensSections = !cellsMode && onOpenSection !== undefined
  // The view the link keeps, once it rests and only when it changes.
  const camera = useMemo(
    () => (viewState === null ? null : stackCameraOf(viewState)),
    [viewState],
  )
  const reportedViewRef = useRef(JSON.stringify(stackViewLink(initialView)))
  useEffect(() => {
    if (onViewChange === undefined) return

    const view: StackView = { camera, depthScaleLog2, range: shownRange }
    const key = JSON.stringify(stackViewLink(view))
    if (key === reportedViewRef.current) return

    const timer = setTimeout(() => {
      reportedViewRef.current = key
      onViewChange(view)
    }, VIEW_REPORT_DELAY_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [camera, depthScaleLog2, onViewChange, shownRange])

  useEffect(() => {
    const element = containerRef.current

    if (element === null || typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
      }
    })

    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])

  const status = cellsMode
    ? cellViewStatus(previews[0] ?? null, colored)
    : stackStatus(sections, previews, colored)
  const first = sections[firstShown]?.z ?? 0
  const last = sections[lastShown]?.z ?? 0
  const shownCount = lastShown - firstShown + 1
  const sectionsText =
    shownCount === sections.length
      ? `${sections.length.toLocaleString()} sections`
      : `Sections ${(firstShown + 1).toLocaleString()}–${(lastShown + 1).toLocaleString()} of ${sections.length.toLocaleString()}`
  const cells = previews[0]?.cells ?? null
  // Screenshots draw the stack as it is when one is taken, with a legend of
  // its colouring. The runner never changes, so connecting it redraws
  // nothing.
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
      const depth = `depth ${formatDepthScale(depthScale)}`
      // What the figure shows, printed above its scale (a11y-ui review
      // ISS-137): the sections or cells and their z range, and the stretch.
      const facts = cellsMode
        ? cells?.depths === undefined
          ? `Depth ${formatDepthScale(depthScale)} (×1 is the cells' true depth)`
          : `${cells.cellIds.length.toLocaleString('en')} cells, z ${formatDepth(cells.depths.min)} to ${formatDepth(cells.depths.max)} µm; depth ${formatDepthScale(depthScale)} (×1 is their true depth)`
        : `${sectionsText}, z ${formatDepth(first)} to ${formatDepth(last)} µm; depth ${formatDepthScale(depthScale)} (×1 is their true spacing)`

      return {
        orbit: { view: SECTION_STACK_VIEW, viewState: shownViewState },
        viewport: { width: placed.width, height: placed.height },
        origin: { x: placed.left, y: placed.top },
        // Every cell, whatever the camera is doing.
        layers: () => [
          ...sectionStackLayers(inputs, { ...stackOptions, contextVisible: true }).layers,
        ],
        overlays: {
          scaleBar: null,
          axes: null,
          selections: [],
          legend: [
            { kind: 'note', id: 'stack:facts', text: facts, printed: true },
            ...stackLegendSections({
              cellsMode,
              genes,
              colorScale,
              scaleRange,
              metadata,
              annotations,
              classColors,
              previews: previews.slice(firstShown, lastShown + 1),
              pythonDrawn,
            }),
          ],
        },
        label: cellsMode ? '3D cells' : '3D section stack',
        description: cellsMode
          ? cells?.depths === undefined
            ? `3D cells, ${depth}`
            : `3D cells, ${cells.cellIds.length.toLocaleString('en')} cells, z ${formatDepth(cells.depths.min)} to ${formatDepth(cells.depths.max)} µm, ${depth}`
          : `3D section stack, ${sectionsText.toLowerCase()}, z ${formatDepth(first)} to ${formatDepth(last)} µm, ${depth}`,
        loading: status.reading !== null,
        covers: cellsMode ? 'main' : 'all',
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
      className="volume-viewer section-stack"
      aria-label={cellsMode ? '3D cells' : '3D section stack'}
      ref={containerRef}
      onPointerLeave={() => {
        setHover(null)
      }}
    >
      <div
        className="volume-viewer-canvas"
        ref={canvasHostRef}
        {...orbitCanvasProps(
          cellsMode ? '3D cells canvas area' : '3D section stack canvas area',
          keysId,
        )}
        onKeyDown={(event) => {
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
          views={SECTION_STACK_VIEW}
          viewState={shownViewState}
          onViewStateChange={handleViewStateChange}
          onHover={handleHover}
          onInteractionStateChange={handleInteractionState}
          {...(opensSections ? { onClick: handleClick } : {})}
          pickingRadius={PICKING_RADIUS_PIXELS}
          controller
          layers={stack.layers as Layer[]}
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
        aria-label={cellsMode ? '3D cell settings' : '3D stack settings'}
      >
        {cellsMode ? (
          cells?.depths === undefined ? null : (
            <p className="section-stack-summary">
              {cells.cellIds.length.toLocaleString()} cells, z{' '}
              {formatDepth(cells.depths.min)} to {formatDepth(cells.depths.max)} µm
            </p>
          )
        ) : (
          <p className="section-stack-summary">
            {sectionsText}, z {formatDepth(first)} to {formatDepth(last)} µm
          </p>
        )}
        {/* The controls fold away, so the stack shows on a small screen;
            closed at first on one narrower than 600 px (a11y-ui review
            ISS-173). */}
        <Disclosure
          className="section-stack-settings"
          title={settingsOpen ? 'Hide the 3D settings' : 'Show the 3D settings'}
          summary="Settings"
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
        >
          {cellsMode ? null : (
            <>
              <Slider
                title="The shallowest section shown; hide those above it to see inside the stack"
                label="First section"
                min={1}
                max={sections.length}
                value={firstShown + 1}
                formatValue={(value) => sectionSliderText(sections, value - 1)}
                onChange={(value) => {
                  setRange(
                    sectionDepthRange(
                      sections,
                      value - 1,
                      Math.max(value - 1, lastShown),
                    ),
                  )
                }}
              />
              <Slider
                title="The deepest section shown; hide those below it to see inside the stack"
                label="Last section"
                min={1}
                max={sections.length}
                value={lastShown + 1}
                formatValue={(value) => sectionSliderText(sections, value - 1)}
                onChange={(value) => {
                  setRange(
                    sectionDepthRange(
                      sections,
                      Math.min(value - 1, firstShown),
                      value - 1,
                    ),
                  )
                }}
              />
            </>
          )}
          <Slider
            title={
              cellsMode
                ? 'Stretch or flatten the cells along z; ×1 is their true depth'
                : "Stretch or flatten the stack along z; ×1 is the sections' true spacing"
            }
            label="Depth"
            min={MIN_STACK_DEPTH_SCALE_LOG2}
            max={MAX_STACK_DEPTH_SCALE_LOG2}
            step={STACK_DEPTH_SCALE_STEP_LOG2}
            value={shownDepthScaleLog2}
            formatValue={(value) => formatDepthScale(2 ** value)}
            onChange={setDepthScaleLog2}
          />
          {cellsMode || imageLoaders === null ? null : (
            <>
              <Switch
                title="Draw each section's image as a translucent plane at its depth, behind its cells, from a coarse level that fits a texture budget shared by the sections"
                label="Images"
                checked={showImages}
                onChange={setShowImages}
              />
              {showImages ? (
                <Slider
                  title="How opaque the section images are"
                  label="Image opacity"
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={imageOpacity}
                  formatValue={(value) => `${Math.round(value * 100).toString()}%`}
                  onChange={setImageOpacity}
                />
              ) : null}
            </>
          )}
          {cellsMode || boundaryLoaders === null ? null : (
            <Switch
              title="Draw the outlines of the cells in view over each section, within the Boundary limit shared by the sections shown"
              label="Boundaries"
              checked={showBoundaries}
              onChange={setShowBoundaries}
            />
          )}
          {cellsMode || transcriptLoaders === null ? null : (
            <Switch
              title="Draw the selected genes' transcripts in view over each section that has them, within a budget shared by the sections shown"
              label="Transcripts"
              checked={showTranscripts}
              onChange={setShowTranscripts}
            />
          )}
          {colored ? (
            <Switch
              title={
                pythonColors
                  ? "Show the cells in none of Python's colour layers faintly, as an outline of the tissue"
                  : annotations !== null
                    ? 'Show the cells outside the shown classes faintly, as an outline of the tissue'
                    : metadata !== null
                      ? `Show the cells without a value of ${metadata.label} faintly, as an outline of the tissue`
                      : 'Show the cells that do not score for the genes faintly, as an outline of the tissue'
              }
              label="Other cells"
              checked={showContext}
              onChange={setShowContext}
            />
          ) : null}
        </Disclosure>
        {transcriptLegend.length === 0 ? null : (
          <p
            className="section-stack-summary section-stack-transcripts"
            title="The genes whose transcripts are drawn, each in its own colour"
          >
            {transcriptLegend.slice(0, MAX_LEGEND_GENES).map((gene) => (
              <span className="section-stack-transcript-gene" key={gene.name}>
                <span
                  className="section-stack-transcript-swatch"
                  style={{ background: `rgb(${gene.color.join(',')})` }}
                  aria-hidden="true"
                />
                {gene.name}
              </span>
            ))}
            {transcriptLegend.length > MAX_LEGEND_GENES
              ? ` +${(transcriptLegend.length - MAX_LEGEND_GENES).toLocaleString()}`
              : null}
          </p>
        )}
        {python === null || python.names.length === 0 ? null : (
          <p
            className="section-stack-summary"
            title={`Drawn from the Python console: ${python.names.join(', ')}${
              python.composed.hidden === null ? '' : '; hidden cells are left out'
            }`}
          >
            Python: {pythonLayerNames(python.names)}
          </p>
        )}
        {genes.length > 0 && !pythonDrawn ? (
          <div
            className="section-stack-scale"
            title={
              cellsMode
                ? sharedScale
                  ? 'The range set in Gene scale'
                  : `Runs up to the ${formatPercentile(percentile)} percentile of the scores above 0; cells above it get the top colour`
                : sharedScale
                  ? 'Every section uses this scale, the range set in Gene scale'
                  : `Each section runs up to its own ${formatPercentile(percentile)} percentile of the scores above 0; cells above it get the top colour. Type a top score in Gene scale to put every section on one scale`
            }
          >
            <span className="section-stack-scale-genes">
              {genes.length === 1 ? genes[0] : `${genes.length.toLocaleString()} genes`}
            </span>
            <span>{formatGeneScaleValue(geneScaleBounds(scaleRange, 0).min)}</span>
            <span
              className="section-stack-scale-ramp"
              style={{ background: geneExpressionScaleGradient(colorScale) }}
              aria-hidden="true"
            />
            <span>
              {sharedScale
                ? formatGeneScaleValue(geneScaleBounds(scaleRange, 0).max)
                : `p${percentile}`}
            </span>
          </div>
        ) : null}
        {metadata === null || pythonDrawn ? null : (
          <div
            className="section-stack-scale"
            title={
              cellsMode
                ? `${metadata.label} from its lowest to its highest value, as in the 2D view`
                : `Every section uses this scale, the range of ${metadata.label} across the sections; a section without the track is not coloured`
            }
          >
            <span className="section-stack-scale-genes">{metadata.label}</span>
            <span>{metadataValueText(metadata.min)}</span>
            <span
              className="section-stack-scale-ramp"
              style={{ background: metadataScaleGradient() }}
              aria-hidden="true"
            />
            <span>{metadataValueText(metadata.max)}</span>
          </div>
        )}
        {classKey === null ? null : (
          <div className="section-stack-classes">
            <span className="section-stack-scale-genes">{classKey.title}</span>
            {/* A tab stop, so a long key scrolls by keyboard. */}
            <ul aria-label={`${classKey.title} classes`} tabIndex={0}>
              {classKey.items.map((item) => (
                <li key={item.id}>
                  <span
                    className="section-stack-transcript-swatch"
                    style={{ background: item.color }}
                    aria-hidden="true"
                  />
                  <span className="section-stack-class-label">{item.label}</span>
                  <span className="section-stack-class-count">
                    {item.count.toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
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
        {status.reading === null ? null : (
          <p className="viewport-message" aria-live="polite">
            {status.reading}
          </p>
        )}
        {status.missing === null ? null : (
          <p className="viewport-message" aria-live="polite">
            {status.missing}
          </p>
        )}
        {status.uncolored === null ? null : (
          <p className="viewport-message" aria-live="polite">
            {status.uncolored}
          </p>
        )}
        {detailNotes.map((note) => (
          <p className="viewport-message" key={note} aria-live="polite">
            {note}
          </p>
        ))}
        {webgl2.unavailable ? (
          <p className="viewport-message viewport-message-error" role="status">
            {noWebgl2Notice(cellsMode ? 'The cells' : 'The stack')}
          </p>
        ) : null}
      </div>
      {hover === null || hoverHidden || !hoverTooltips ? null : (
        <PointerTooltip x={hover.x} y={hover.y} className="linked-section-tooltip">
          {hover.text}
        </PointerTooltip>
      )}
      <VolumeViewerHint
        keysId={keysId}
        {...(opensSections ? { pointerHints: OPEN_HINTS } : {})}
      />
      {cellsMode
        ? null
        : sections.map((section, index) => (
            <StackSectionData
              key={section.entry.url}
              index={index}
              url={section.entry.url}
              cells={previews[index]?.cells ?? null}
              shown={index >= firstShown && index <= lastShown}
              images={showImages}
              boundaries={showBoundaries}
              transcripts={showTranscripts}
              imageLoaders={imageLoaders}
              mainChannels={mainChannels}
              imageLevel={imagePlan[index]}
              boundaryLoaders={boundaryLoaders}
              boundaryCellLimit={boundaryShare}
              transcriptLoaders={transcriptLoaders}
              transcriptShare={transcriptShare}
              genes={transcriptGenes}
              footprint={footprints[index] ?? null}
              zoom={shownViewState.zoom ?? 0}
              onReport={handleReport}
            />
          ))}
    </section>
  )
}

// The sections' previews, as one array that changes only when one of them
// does, not on every read of the collection's other datasets.
function previewsReader(
  sections: readonly StackSection[],
  store: CollectionPreviewStore | null,
): () => readonly (PreviewEntry | null)[] {
  let last: readonly (PreviewEntry | null)[] = []

  return () => {
    const next = sections.map((section) => store?.entry(section.entry.url) ?? null)
    if (next.length === last.length && next.every((entry, i) => entry === last[i])) {
      return last
    }

    last = next
    return next
  }
}

// A section's top at a percentile of its scores above 0, kept per scores
// read, as the stack is redrawn while it turns.
const ownTopCache = new WeakMap<PreviewScores, Map<number, number>>()

function ownTop(scores: PreviewScores, percentile: number): number {
  let byPercentile = ownTopCache.get(scores)

  if (byPercentile === undefined) {
    byPercentile = new Map()
    ownTopCache.set(scores, byPercentile)
  }

  const cached = byPercentile.get(percentile)
  if (cached !== undefined) return cached

  const top = geneScoreSpread(scores.scores, percentile).top
  byPercentile.set(percentile, top)
  return top
}

// The camera the link keeps, from deck.gl's view state.
function stackCameraOf(viewState: OrbitViewState): StackCamera {
  const [x = 0, y = 0, z = 0] = viewState.target ?? []

  return {
    target: [x, y, z],
    zoom: typeof viewState.zoom === 'number' ? viewState.zoom : 0,
    rotationX: viewState.rotationX ?? 0,
    rotationOrbit: viewState.rotationOrbit ?? 0,
  }
}

function orbitViewStateOf(camera: StackCamera): OrbitViewState {
  return {
    target: [...camera.target],
    zoom: camera.zoom,
    rotationX: camera.rotationX,
    rotationOrbit: camera.rotationOrbit,
  }
}

// A section's place in the stack and its depth, for the range sliders.
function sectionSliderText(sections: readonly StackSection[], index: number): string {
  const section = sections[index]
  return section === undefined
    ? ''
    : `${(index + 1).toLocaleString()} · z ${formatDepth(section.z)} µm`
}

// Up to three names, then how many more.
function pythonLayerNames(names: readonly string[]): string {
  const shown = names.slice(0, 3).join(', ')
  return names.length > 3 ? `${shown} +${(names.length - 3).toLocaleString()}` : shown
}

function formatDepth(z: number): string {
  const rounded = Number(z.toFixed(1))
  // -0.04 rounds to -0, which toLocaleString writes "-0".
  return (rounded === 0 ? 0 : rounded).toLocaleString()
}

function formatDepthScale(scale: number): string {
  return `×${Number(scale.toFixed(2)).toString()}`
}

function noSubscription(): () => void {
  return () => {}
}

// A phone-sized window, where the open settings card would hide most of the
// stack (a11y-ui review ISS-173).
function narrowScreen(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 599px)').matches
    : false
}
