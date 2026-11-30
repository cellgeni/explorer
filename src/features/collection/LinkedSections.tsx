import type { PickingInfo, ViewStateChangeParameters } from '@deck.gl/core'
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
  type KeyboardEvent,
  type RefObject,
} from 'react'
import type { LinkedViewChannel, LinkedViewState } from '../../components/linkedView'
import {
  MorphologyCanvas,
  type MorphologyCanvasChannel,
} from '../../components/MorphologyCanvas'
import {
  BoundariesIcon,
  Button,
  ChannelsIcon,
  Checkbox,
  ClassesIcon,
  CloseIcon,
  FitIcon,
  IconButton,
  ImageIcon,
  LinkIcon,
  NucleiIcon,
  Popover,
  RulerIcon,
  Select,
  TargetIcon,
  UnlinkIcon,
} from '../../components/ui'
import { placedImageExtent } from '../../data/imagePyramid'
import { removeDeckFromTabOrder } from '../../components/deckTabOrder'
import { viewStateFromKeyboardEvent } from '../../components/viewerNavigation'
import { PointerTooltip } from '../../components/PointerTooltip'
import {
  ViewerLegend,
  type LegendCategoryVisibilityChange,
} from '../../components/ViewerLegend'
import {
  isIdLikeAnnotationGroup,
  type AnnotationGroupOption,
} from '../../data/annotation'
import { ReleasingDeck } from '../../components/releasingDeck'
import { noWebgl2Notice, useDeckWebgl2 } from '../../components/useDeckDeviceLoss'
import {
  outlineGeometryForPixels,
  useOutlineDetail,
} from '../../components/useOutlineDetail'
import type { DatasetCollectionEntry } from '../../datasets/datasetCollection'
import type { Affine2D } from '../../datasets/spatialDataTransforms'
import { BOUNDARY_VIEWPORT_CELL_LIMIT } from '../../rendering/boundaryViewport'
import {
  boundaryElementsToLayerData,
  CELL_BOUNDARY_HIT_AREA_LAYER_ID,
  createCellBoundaryLayerGeometry,
  EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY,
} from '../../rendering/cellBoundaryRenderer'
import {
  overviewCellRadiusMaxPixels,
  UNCAPPED_RADIUS_PIXELS,
} from '../../rendering/cellPointRenderer'
import type {
  CellBoundaryDatum,
  GeneExpressionColorScale,
} from '../../rendering/deckLayerTypes'
import {
  DEFAULT_CELL_BOUNDARY_OPACITY,
  DEFAULT_CELL_FILL_OPACITY,
} from '../../rendering/layerOpacity'
import { fitExtentViewState } from '../../rendering/overviewViewState'
import { morphologyImagePlane } from '../morphology/morphologyFrame'
import { formatGeneScaleValue } from '../genes/geneControlsModel'
import { MorphologyChannelControls } from '../morphology/MorphologyChannelControls'
import { MorphologyPositionControl } from '../morphology/MorphologyPositionControl'
import { MorphologyTimePointControl } from '../morphology/MorphologyTimePointControl'
import { MorphologyZPlaneControl } from '../morphology/MorphologyZPlaneControl'
import {
  geneScaleBounds,
  geneScalePercentile,
  geneScoreSpread,
  type GeneScaleRange,
} from '../genes/geneScaleRange'
import type { CollectionBarAnnotations } from './CollectionBar'
import { sameDatasetUrl } from '../../datasets/datasetCollection'
import { collectionEntryLabel } from './collectionModel'
import type {
  PreviewBounds,
  PreviewClasses,
  PreviewMetadataTrack,
} from './collectionPreviewData'
import type { PreviewOverlay } from './collectionPreviewRaster'
import type { CollectionPreviewStore, PreviewEntry } from './collectionPreviewStore'
import {
  LINKED_CELLS_LAYER_ID,
  LINKED_SCORES_LAYER_ID,
  LINKED_SECTION_VIEW,
  linkedSectionLayers,
  linkedSectionOutlines,
  linkedSectionOutlineStyle,
  outlinedScoreIndexes,
  scoredCells,
  sectionOverlay,
  valueLabel,
  type LinkedSectionDetailLayers,
  type LinkedSectionOutlineLayers,
} from './linkedSectionLayers'
import {
  hasOffset,
  LINKED,
  mainViewForPanel,
  NO_OFFSET,
  offsetBetween,
  shownPanelView,
  type PanelImageMode,
  type PanelLink,
  type PanelPatch,
  type PanelPlane,
  type ResolvedPanel,
  type ShownPanel,
} from './linkedSectionsModel'
import {
  nucleusBoundaryLoaders,
  panelViewBbox,
  type PanelBoundaryLoaders,
  type PanelSize,
} from './panelBoundaries'
import { PanelMeasureLayer } from './PanelMeasureLayer'
import {
  annotationSetLabel,
  panelClassesLegend,
  panelHiddenClasses,
  panelOwnSet,
} from './panelAnnotationSet'
import { panelTranscriptNote, panelTranscriptShare } from './panelTranscripts'
import type { StackTranscriptShare } from './stackTranscriptsModel'
import {
  panelScreenshotSnapshot,
  panelScreenshotUnits,
  type LinkedSectionsScreenshot,
} from './panelScreenshot'
import type { ScreenshotPanelSource } from '../screenshot/screenshotRunner'
import { deckMatrix, placedBounds } from './sectionTransform'
import { useCollectionPreviewUpdates } from './useCollectionPreviews'
import { useFocusHandOff } from './useFocusHandOff'
import { usePanelBoundaries, type PanelBoundaryState } from './usePanelBoundaries'
import { usePanelPlane } from './usePanelPlane'
import { useStackTranscripts, type StackTranscriptLoaders } from './useStackTranscripts'
import {
  panelCanvasChannels,
  usePanelImage,
  type MainImageChannels,
  type PanelImageLoaders,
} from './usePanelImage'

// The panels of sections shown beside the main view, each a viewer of one
// section's cells from its collection preview, over its image when asked
// (plan 30-D4). A linked panel shares the main view's camera through the
// linked view channel, at its offset: pan or zoom any linked viewer and the
// rest follow. An unlinked one pans and zooms on its own. Cells are coloured
// as the main view colours them: by the selected genes, on the Gene scale, by
// the annotation set's classes, or by a metadata track; or by an annotation
// set of the panel's own, with its legend (plan 30-D10). Each panel's image
// channels are its own. A panel draws its section's cell boundaries when
// asked (plan 30-D9), read for its own view by the main view's rules, and
// its nucleus outlines and the selected genes' transcripts in view too (from
// its Layers popover). Its image's z plane, time point and position are its
// own, and so is a Measure tool. Each panel is drawn in the main view's
// screenshots, where it lies beside it. A section the collection's transforms
// move relative to the open dataset has its cells drawn through that
// placement; its image, outlines and transcripts are not.

export interface LinkedSectionsColoring {
  // The genes cells are coloured by; none draws the cells only.
  readonly genes: readonly string[]
  readonly colorScale: GeneExpressionColorScale
  readonly scaleRange: GeneScaleRange
  // The annotation set the cells are coloured by, in place of the genes.
  readonly annotations: CollectionBarAnnotations | null
  // The metadata track the cells are coloured by, in place of the genes.
  readonly metadata: PreviewMetadataTrack | null
}

interface LinkedSectionsProps {
  readonly panels: readonly ShownPanel[]
  readonly store: CollectionPreviewStore | null
  readonly channel: LinkedViewChannel
  readonly coloring: LinkedSectionsColoring
  readonly cellPointScale: number
  // No longer read: a panel sizes its points by its own dataset's platform
  // (PreviewCells.pointSizeFullViewScale).
  readonly pointSizeFullViewScale?: number
  // The main view's Image opacity (0 to 1), which a panel's image takes too.
  readonly imageOpacity?: number
  // Settings › Hover tooltips.
  readonly hoverTooltips: boolean
  // The open dataset, whose own panels (its image beside, plan 30-D8) have
  // no Open.
  readonly openUrl?: string | null
  // Opens the section in the main view, in place of the open dataset.
  readonly onOpen: (entry: DatasetCollectionEntry) => void
  readonly onClose: (panel: ResolvedPanel) => void
  // Links or unlinks a panel, or resets its offset.
  readonly onLinkChange: (panel: ResolvedPanel, link: PanelLink) => void
  // An unlinked panel's view, once it has stopped moving, for the address:
  // by the link it has moved under.
  readonly onViewReport: (link: PanelLink, view: LinkedViewState | null) => void
  // Shows or hides a panel's image, cells or boundaries, or records its
  // shown channels.
  readonly onPanelChange?: (panel: ResolvedPanel, patch: PanelPatch) => void
  // Reads a panel's image; without them, panels show cells only.
  readonly imageLoaders?: PanelImageLoaders | null
  // The main view's image channels, which a panel's image starts from.
  readonly mainChannels?: MainImageChannels | null
  // Reads a panel's cell and nucleus boundaries; without them, panels offer
  // none.
  readonly boundaryLoaders?: PanelBoundaryLoaders | null
  // Reads a panel's transcripts, as the 3D stack reads a section's; without
  // them, panels offer none. The panels drawing them share the exact point
  // limit (Settings › Transcripts).
  readonly transcriptLoaders?: StackTranscriptLoaders | null
  readonly transcriptPointLimit?: number
  // The main view's Boundary limit, Cell fill and Boundary opacities, which
  // panels draw their outlines by.
  readonly boundaryCellLimit?: number
  readonly cellFillOpacity?: number
  readonly cellBoundaryOpacity?: number
  // The main view's Simplify outlines: large outline sets drawn simplified
  // to the panel's zoom.
  readonly simplifyOutlines?: boolean
  // Draws the panels in the main view's screenshots; without it, they are
  // left out.
  readonly screenshot?: LinkedSectionsScreenshot | null
  // The open dataset's annotation sets, which a panel can colour its cells
  // by in place of the main view's colouring.
  readonly annotationSets?: readonly AnnotationGroupOption[]
}

const MemoDeckGL = memo(DeckGL) as typeof DeckGL
const NO_CLASS_COLORS: Readonly<Record<string, string>> = {}
const NO_CANVAS_CHANNELS: readonly MorphologyCanvasChannel[] = []
// Points can be a pixel or two across, so hovering picks the nearest within
// this distance.
const PICKING_RADIUS_PIXELS = 6
// How long an unlinked panel's view rests before the address takes it, as
// the main view's does.
const VIEW_REPORT_DELAY_MS = 180
// Decoded tiles a panel keeps: fewer than the main view's 120, as up to
// three panels draw images beside it (plan 30-D7).
const PANEL_TILE_CACHE_MAX_TILES = 48
const NO_IMAGE_LOADERS: PanelImageLoaders = {
  loadPanelImage: () => Promise.resolve(null),
  retainDataset: () => () => {},
  computeAutoChannelContrast: () => Promise.reject(new Error('No image')),
}
const NO_PANEL_CHANGE = () => {}
const NO_BOUNDARY_LOADERS: PanelBoundaryLoaders = {
  hasCellBoundaries: () => Promise.resolve(false),
  loadBoundaryElements: () => Promise.resolve({ elements: [] }),
  retainDataset: () => () => {},
}
const NO_SCORE_INDEXES: ReadonlyMap<string, number> = new Map()
const NO_ANNOTATION_SETS: readonly AnnotationGroupOption[] = []
const NO_HIDDEN_CLASSES: ReadonlySet<string> = new Set()
// The Select's value for colouring as the main view does.
const MAIN_COLORING = ''
const NO_TRANSCRIPT_LOADERS: StackTranscriptLoaders = {
  transcriptSupport: () =>
    Promise.resolve({ available: false, reason: 'Transcripts are not offered.' }),
  loadTranscripts: () => Promise.resolve({ points: [], hitPointLimit: false }),
  retainDataset: () => () => {},
}

export function LinkedSections({
  panels,
  store,
  channel,
  coloring,
  cellPointScale,
  imageOpacity = 1,
  hoverTooltips,
  onOpen,
  onClose,
  onLinkChange,
  onViewReport,
  onPanelChange = NO_PANEL_CHANGE,
  imageLoaders = null,
  mainChannels = null,
  boundaryLoaders = null,
  transcriptLoaders = null,
  transcriptPointLimit,
  boundaryCellLimit = BOUNDARY_VIEWPORT_CELL_LIMIT,
  cellFillOpacity = DEFAULT_CELL_FILL_OPACITY,
  cellBoundaryOpacity = DEFAULT_CELL_BOUNDARY_OPACITY,
  simplifyOutlines = true,
  openUrl = null,
  screenshot = null,
  annotationSets = NO_ANNOTATION_SETS,
}: LinkedSectionsProps) {
  useCollectionPreviewUpdates(store)
  // The sets panels colour their cells by, read with their previews.
  const panelSetsKey = JSON.stringify(
    panels.flatMap(({ entry, panel }) =>
      panel.annotationSet == null ? [] : [[entry.url, panel.annotationSet]],
    ),
  )
  useEffect(() => {
    const sets = JSON.parse(panelSetsKey) as [string, string][]
    store?.setPanelSets(sets.map(([url, groupId]) => ({ url, groupId })))
  }, [panelSetsKey, store])
  useEffect(() => () => store?.setPanelSets([]), [store])
  // The panels drawing transcripts share the exact point limit.
  const transcriptPanels = panels.filter(({ panel }) => panel.transcripts === true).length
  const transcriptShare = useMemo(
    () => panelTranscriptShare(transcriptPanels, transcriptPointLimit),
    [transcriptPanels, transcriptPointLimit],
  )
  const classColors =
    coloring.annotations === null
      ? NO_CLASS_COLORS
      : (store?.classColors(coloring.annotations.colors) ?? coloring.annotations.colors)
  // The track over the range the bar and the stack use.
  const metadata =
    coloring.metadata === null
      ? null
      : (store?.valueRange(coloring.metadata) ?? coloring.metadata)
  const shownColoring =
    metadata === coloring.metadata ? coloring : { ...coloring, metadata }

  // The open dataset's own panels are told apart by a number after the
  // first, as their regions need names of their own.
  let ownCount = 0

  return (
    <>
      {panels.map(({ entry, panel, placement = null }) => {
        const own = openUrl !== null && sameDatasetUrl(entry.url, openUrl)
        const ownNumber = own ? ++ownCount : 0
        const label = collectionEntryLabel(entry)
        const annotationSet = panel.annotationSet ?? null
        const ownSet = panelOwnSet(annotationSet, coloring.annotations)

        return (
          <LinkedSectionPanel
            key={own ? `own:${ownNumber}` : entry.url}
            entry={entry}
            panel={panel}
            placement={placement}
            label={
              own ? `${label}, beside${ownNumber > 1 ? ` ${ownNumber}` : ''}` : label
            }
            isOwn={own}
            link={panel.link}
            image={panel.image ?? null}
            channels={panel.channels ?? null}
            boundaries={panel.boundaries === true}
            nuclei={panel.nuclei === true}
            transcripts={panel.transcripts === true}
            plane={panel.plane ?? null}
            preview={store?.entry(entry.url) ?? null}
            channel={channel}
            coloring={shownColoring}
            classColors={classColors}
            annotationSet={annotationSet}
            annotationSets={annotationSets}
            ownClasses={
              ownSet === null ? null : (store?.panelClasses(entry.url, ownSet) ?? null)
            }
            ownClassesError={
              ownSet === null
                ? null
                : (store?.panelClassesError(entry.url, ownSet) ?? null)
            }
            ownClassColors={
              ownSet === null
                ? NO_CLASS_COLORS
                : (store?.setClassColors(ownSet, NO_CLASS_COLORS) ?? NO_CLASS_COLORS)
            }
            cellPointScale={cellPointScale}
            imageOpacity={imageOpacity}
            hoverTooltips={hoverTooltips}
            onOpen={onOpen}
            onClose={onClose}
            onLinkChange={onLinkChange}
            onViewReport={onViewReport}
            onPanelChange={onPanelChange}
            imageLoaders={imageLoaders}
            mainChannels={mainChannels}
            boundaryLoaders={boundaryLoaders}
            transcriptLoaders={transcriptLoaders}
            transcriptShare={transcriptShare}
            boundaryCellLimit={boundaryCellLimit}
            cellFillOpacity={cellFillOpacity}
            cellBoundaryOpacity={cellBoundaryOpacity}
            simplifyOutlines={simplifyOutlines}
            screenshot={screenshot}
          />
        )
      })}
    </>
  )
}

interface MainSectionHeaderProps {
  readonly name: string | null
  // The Layers drawer's Image eye, as the panels' own image toggles show
  // theirs; null without an image.
  readonly image: {
    readonly visible: boolean
    readonly onVisibleChange: (visible: boolean) => void
  } | null
}

// The main view's pill while panels are beside it: its dataset's name, and
// its image shown or hidden, the Layers drawer's Image eye.
export function MainSectionHeader({ name, image }: MainSectionHeaderProps) {
  const label = name ?? 'the main view'

  return (
    <div className="viewer-tile-header">
      <span className="viewer-tile-name" title={name ?? undefined}>
        {name}
      </span>
      {image === null ? null : (
        <IconButton
          className="viewer-tile-action"
          title={
            image.visible
              ? `Hide the image of ${label} in the main view`
              : `Show the image of ${label} in the main view`
          }
          aria-label={`Show the image of ${label} in the main view`}
          aria-pressed={image.visible}
          icon={<ImageIcon />}
          onClick={() => {
            image.onVisibleChange(!image.visible)
          }}
        />
      )}
    </div>
  )
}

interface LinkedSectionPanelProps {
  readonly entry: DatasetCollectionEntry
  readonly panel: ResolvedPanel
  // Where the section lies in the open dataset's coordinates; null when no
  // transform moves it.
  readonly placement: Affine2D | null
  readonly label: string
  // A panel of the open dataset itself.
  readonly isOwn: boolean
  readonly link: PanelLink
  readonly image: PanelImageMode
  readonly channels: readonly string[] | null
  readonly boundaries: boolean
  readonly nuclei: boolean
  readonly transcripts: boolean
  readonly plane: PanelPlane | null
  readonly preview: PreviewEntry | null
  readonly channel: LinkedViewChannel
  readonly coloring: LinkedSectionsColoring
  readonly classColors: Readonly<Record<string, string>>
  // The set the panel colours its cells by, null as the main view does; the
  // sets it can choose from; and, while it colours them by a set of its own,
  // that set's classes, why they could not be read, and their colours.
  readonly annotationSet: string | null
  readonly annotationSets: readonly AnnotationGroupOption[]
  readonly ownClasses: PreviewClasses | null
  readonly ownClassesError: string | null
  readonly ownClassColors: Readonly<Record<string, string>>
  readonly cellPointScale: number
  readonly imageOpacity: number
  readonly hoverTooltips: boolean
  readonly onOpen: (entry: DatasetCollectionEntry) => void
  readonly onClose: (panel: ResolvedPanel) => void
  readonly onLinkChange: (panel: ResolvedPanel, link: PanelLink) => void
  readonly onViewReport: (link: PanelLink, view: LinkedViewState | null) => void
  readonly onPanelChange: NonNullable<LinkedSectionsProps['onPanelChange']>
  readonly imageLoaders: PanelImageLoaders | null
  readonly mainChannels: MainImageChannels | null
  readonly boundaryLoaders: PanelBoundaryLoaders | null
  readonly transcriptLoaders: StackTranscriptLoaders | null
  readonly transcriptShare: StackTranscriptShare
  readonly boundaryCellLimit: number
  readonly cellFillOpacity: number
  readonly cellBoundaryOpacity: number
  readonly simplifyOutlines: boolean
  readonly screenshot: LinkedSectionsScreenshot | null
}

interface PanelHover {
  readonly x: number
  readonly y: number
  readonly text: string
}

function LinkedSectionPanel({
  entry,
  panel,
  placement,
  label,
  isOwn,
  link,
  image,
  channels,
  boundaries,
  nuclei,
  transcripts,
  plane,
  preview,
  channel,
  coloring,
  classColors,
  annotationSet,
  annotationSets,
  ownClasses,
  ownClassesError,
  ownClassColors,
  cellPointScale,
  imageOpacity,
  hoverTooltips,
  onOpen,
  onClose,
  onLinkChange,
  onViewReport,
  onPanelChange,
  imageLoaders,
  mainChannels,
  boundaryLoaders,
  transcriptLoaders,
  transcriptShare,
  boundaryCellLimit,
  cellFillOpacity,
  cellBoundaryOpacity,
  simplifyOutlines,
  screenshot,
}: LinkedSectionPanelProps) {
  const source = useId()
  const panelRef = useRef<HTMLElement>(null)
  const webgl2 = useDeckWebgl2()
  useFocusHandOff(panelRef)
  const size = usePanelSize(panelRef)
  const mainView = useSyncExternalStore(channel.subscribe, channel.getView)
  // An unlinked panel's view, kept here as it moves; it starts from the
  // link's, again whenever the link changes.
  const [own, setOwn] = useState(() => ({ link, view: unlinkedView(link) }))
  if (own.link !== link) {
    setOwn({ link, view: unlinkedView(link) })
  }
  const shownView = link.linked ? shownPanelView(link, mainView) : own.view
  const cells = preview?.cells ?? null
  // Coloured by a set of its own, the panel shows its classes in place of
  // what the main view colours its cells by, with classes hidden from its
  // legend drawn grey. They are shown again when another set is chosen.
  const ownSet = panelOwnSet(annotationSet, coloring.annotations)
  const ownSetLabel = ownSet === null ? null : annotationSetLabel(annotationSets, ownSet)
  const [hiddenClasses, setHiddenClasses] = useState({
    set: ownSet,
    hidden: NO_HIDDEN_CLASSES,
  })
  if (hiddenClasses.set !== ownSet) {
    setHiddenClasses({ set: ownSet, hidden: NO_HIDDEN_CLASSES })
  }
  const ownHidden =
    hiddenClasses.set === ownSet ? hiddenClasses.hidden : NO_HIDDEN_CLASSES
  const ownAnnotations = useMemo(
    (): LinkedSectionsColoring['annotations'] =>
      ownSet === null || ownSetLabel === null
        ? null
        : {
            groupId: ownSet,
            label: ownSetLabel,
            colors: ownClassColors,
            hiddenIds: ownHidden,
          },
    [ownClassColors, ownHidden, ownSet, ownSetLabel],
  )
  const scores = ownSet === null ? (preview?.scores ?? null) : null
  const classes = ownSet === null ? (preview?.classes ?? null) : ownClasses
  const values = ownSet === null ? (preview?.values ?? null) : null
  const { colorScale, scaleRange } = coloring
  const annotations = ownSet === null ? coloring.annotations : ownAnnotations
  const metadata = ownSet === null ? coloring.metadata : null
  const shownClassColors = ownSet === null ? classColors : ownClassColors
  const showsGenes =
    annotations === null && metadata === null && coloring.genes.length > 0
  const legend = useMemo(
    () => panelClassesLegend(ownAnnotations, ownClasses),
    [ownAnnotations, ownClasses],
  )
  const handleLegendVisibility = useCallback<LegendCategoryVisibilityChange>(
    (id, visible, _sectionId, only) => {
      setHiddenClasses((current) => ({
        set: current.set,
        hidden: panelHiddenClasses(current.hidden, ownClasses, id, visible, only),
      }))
    },
    [ownClasses],
  )
  // The cells are drawn through the placement. An image or outlines are in
  // the section's own coordinates and cannot follow it, so they are not drawn.
  const moved = placement !== null
  const modelMatrix = useMemo(
    () => (placement === null ? null : deckMatrix(placement)),
    [placement],
  )
  // A section without cells has only its image to show, so it loads at once.
  const noCells = preview !== null && preview.unavailable !== null && cells === null
  const imageMode: PanelImageMode = moved ? null : noCells ? 'only' : image
  const panelImage = usePanelImage({
    url: entry.url,
    enabled: imageMode !== null && imageLoaders !== null,
    loaders: imageLoaders ?? NO_IMAGE_LOADERS,
    channelSelection: channels,
    mainChannels,
  })
  const pyramid = panelImage.image?.kind === 'pyramid' ? panelImage.image : null
  const flat = panelImage.image?.kind === 'flat' ? panelImage.image.image : null
  // The image at the plane the panel asks for, its own until then.
  const planeState = usePanelPlane(pyramid?.image ?? null, plane)
  const shownImage = planeState.image
  const changePlane = (patch: PanelPlane) => {
    onPanelChange(panel, { plane: { ...plane, ...patch } })
  }
  // The main view's Image opacity, as it gives its own channels.
  const canvasChannels = useMemo(
    () =>
      shownImage === null
        ? NO_CANVAS_CHANNELS
        : panelCanvasChannels(shownImage, panelImage.settings, imageOpacity),
    [imageOpacity, panelImage.settings, shownImage],
  )
  // A flat image (Visium) has no channels to carry it, so the canvas does.
  const canvasOpacity = canvasChannels.length === 0 ? imageOpacity : 1
  // A tile that could not be read, which the main view reports as an image
  // error; here the panel says so, until another image is shown.
  const imageKey = pyramid?.image.url ?? flat?.url ?? null
  const [tileError, setTileError] = useState<{
    readonly image: string | null
    readonly message: string
  } | null>(null)
  const handleTileError = useCallback(
    (error: Error) => {
      setTileError({ image: imageKey, message: error.message })
    },
    [imageKey],
  )
  const shownTileError =
    tileError !== null && tileError.image === imageKey ? tileError.message : null
  // The address keeps the channels a panel shows.
  const shownChannelsKey =
    pyramid === null
      ? null
      : JSON.stringify(
          panelImage.settings
            .filter((setting) => setting.enabled)
            .map((setting) => setting.id),
        )
  useEffect(() => {
    if (shownChannelsKey === null || shownChannelsKey === JSON.stringify(channels)) return

    onPanelChange(panel, { channels: JSON.parse(shownChannelsKey) as string[] })
  }, [channels, onPanelChange, panel, shownChannelsKey])
  // Where the image lies, to fit a section without cells to it.
  const imageBounds = useMemo((): PreviewBounds | null => {
    if (cells !== null) return null
    if (pyramid !== null) return placedImageExtent(pyramid.image.loader)
    if (flat?.size === undefined) return null

    return {
      minX: 0,
      minY: 0,
      maxX: (flat.size[0] / flat.scaleFactor) * flat.micrometersPerPixel,
      maxY: (flat.size[1] / flat.scaleFactor) * flat.micrometersPerPixel,
    }
  }, [cells, flat, pyramid])
  const cellBounds = useMemo(
    () => (cells === null ? null : placedBounds(cells.bounds, placement)),
    [cells, placement],
  )
  const sectionBounds = cellBounds ?? imageBounds
  // The zoom at which the section fills a 720 px canvas, from which the main
  // view sizes its points.
  const fittedZoom = useMemo(
    () => (cellBounds === null ? 0 : fitExtentViewState(deckExtent(cellBounds)).zoom),
    [cellBounds],
  )
  const fittedView = useMemo(
    () =>
      sectionBounds === null
        ? null
        : { ...fitExtentViewState(deckExtent(sectionBounds)), minZoom: -10, maxZoom: 10 },
    [sectionBounds],
  )
  const viewState = useMemo(() => {
    if (shownView === null) return fittedView

    return {
      target: [shownView.target[0], shownView.target[1], 0] as [number, number, number],
      zoom: shownView.zoom,
      minZoom: -10,
      maxZoom: 10,
    }
  }, [fittedView, shownView])
  const overlay = useMemo(
    () =>
      sectionOverlay(
        { scores, classes, values },
        { genes: coloring.genes, annotations, metadata, classColors: shownClassColors },
      ),
    [annotations, classes, coloring.genes, metadata, scores, shownClassColors, values],
  )
  // On Auto or a percentile top, each section tops out at that percentile of
  // its own scores above 0, as the main view does; a typed top is shared.
  const percentile = geneScalePercentile(scaleRange)
  const ownTop = useMemo(
    () => (scores === null ? 0 : geneScoreSpread(scores.scores, percentile).top),
    [percentile, scores],
  )
  const { min: scaleMin, max: scaleMax } = geneScaleBounds(scaleRange, ownTop)
  // Visium spots keep their size at every zoom, as in the main view, and
  // points are sized by the section's own platform, as the main view sizes
  // them when it opens the section.
  const radiusMaxPixels =
    cells?.trueSize === true
      ? UNCAPPED_RADIUS_PIXELS
      : overviewCellRadiusMaxPixels(
          (viewState?.zoom ?? fittedZoom) - fittedZoom,
          cells?.pointSizeFullViewScale ?? 1,
        )
  const showsCells = imageMode !== 'only'
  // Outlines are read while they can be drawn: over the cells.
  const boundariesShown =
    boundaries && boundaryLoaders !== null && !noCells && showsCells && !moved
  // Outlines that follow the image's z plane and time point are read at the
  // plane the panel's image shows, as the main view reads its own.
  const boundaryPlane = useMemo(
    () =>
      shownImage === null ||
      (shownImage.zStack === undefined && shownImage.timeSeries === undefined)
        ? undefined
        : morphologyImagePlane(shownImage),
    [shownImage],
  )
  const boundaryView =
    viewState === null
      ? null
      : {
          target: [viewState.target[0], viewState.target[1]] as const,
          zoom: viewState.zoom,
        }
  const boundaryState = usePanelBoundaries({
    url: entry.url,
    enabled: boundariesShown,
    plane: boundaryPlane,
    loaders: boundaryLoaders ?? NO_BOUNDARY_LOADERS,
    positions: cells?.positions ?? null,
    view: boundaryView,
    size,
    cellLimit: boundaryCellLimit,
  })
  const boundaryElements = boundaryState.elements
  const outlines = useMemo(
    () =>
      !boundariesShown || cells === null
        ? null
        : linkedSectionOutlines(boundaryElements, cells),
    [boundariesShown, boundaryElements, cells],
  )
  const outlineScores = overlay?.kind === 'scores' ? overlay.scores : null
  const scoreIndexById = useMemo(
    () =>
      outlines === null
        ? NO_SCORE_INDEXES
        : outlinedScoreIndexes(outlines, outlineScores),
    [outlineScores, outlines],
  )
  const outlineStyle = useMemo(
    () =>
      outlines === null
        ? null
        : linkedSectionOutlineStyle(outlines, overlay, scoreIndexById, {
            colorScale,
            scaleMin,
            scaleMax,
          }),
    [colorScale, outlines, overlay, scaleMax, scaleMin, scoreIndexById],
  )
  // Large sets drawn simplified to the panel's zoom, as the main view's.
  const outlineZoom = viewState?.zoom ?? fittedZoom
  const readOutlineGeometry = outlines?.geometry ?? EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY
  const outlineGeometry = useOutlineDetail(
    readOutlineGeometry,
    outlineZoom,
    simplifyOutlines,
  )
  // Nucleus outlines, read as the cell outlines are, by the same rules.
  const nucleusLoaders = useMemo(
    () => (boundaryLoaders === null ? null : nucleusBoundaryLoaders(boundaryLoaders)),
    [boundaryLoaders],
  )
  const nucleiShown =
    nuclei && nucleusLoaders !== null && !noCells && showsCells && !moved
  const nucleusState = usePanelBoundaries({
    url: entry.url,
    enabled: nucleiShown,
    plane: boundaryPlane,
    loaders: nucleusLoaders ?? NO_BOUNDARY_LOADERS,
    positions: cells?.positions ?? null,
    view: boundaryView,
    size,
    cellLimit: boundaryCellLimit,
  })
  const readNucleusGeometry = useMemo(
    () =>
      !nucleiShown || nucleusState.elements.length === 0
        ? EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY
        : createCellBoundaryLayerGeometry(
            boundaryElementsToLayerData(nucleusState.elements),
          ),
    [nucleiShown, nucleusState.elements],
  )
  const nucleusGeometry = useOutlineDetail(
    readNucleusGeometry,
    outlineZoom,
    simplifyOutlines,
  )
  // The selected genes' transcripts in the panel's view.
  const transcriptsShown =
    transcripts && transcriptLoaders !== null && !noCells && showsCells && !moved
  const transcriptView = useMemo(
    () =>
      boundaryView === null || size === null ? null : panelViewBbox(boundaryView, size),
    // A view of the same place reads nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boundaryView?.target[0], boundaryView?.target[1], boundaryView?.zoom, size],
  )
  const transcriptState = useStackTranscripts({
    url: entry.url,
    enabled: transcriptsShown,
    loaders: transcriptLoaders ?? NO_TRANSCRIPT_LOADERS,
    positions: cells?.positions ?? null,
    view: transcriptView,
    genes: coloring.genes,
    share: transcriptShare,
  })
  const detailLayers = useMemo(
    (): LinkedSectionDetailLayers | null =>
      !nucleiShown && !transcriptsShown
        ? null
        : {
            nuclei:
              nucleiShown && nucleusGeometry.pathLayerData.length > 0
                ? nucleusGeometry
                : null,
            transcripts: transcriptsShown ? transcriptState.transcripts : null,
          },
    [nucleiShown, nucleusGeometry, transcriptState.transcripts, transcriptsShown],
  )
  const outlineLayers = useMemo(
    (): LinkedSectionOutlineLayers | null =>
      outlines === null || outlineStyle === null
        ? null
        : {
            outlines,
            geometry: outlineGeometry,
            scoreIndexById,
            style: outlineStyle,
            filled: overlay !== null,
            fillOpacity: cellFillOpacity,
            lineOpacity: cellBoundaryOpacity,
          },
    [
      cellBoundaryOpacity,
      cellFillOpacity,
      outlineGeometry,
      outlineStyle,
      outlines,
      overlay,
      scoreIndexById,
    ],
  )
  // New layers as the panel draws them, or null without cells to draw. A
  // screenshot passes its scale, for outlines simplified to its pixels.
  const createLayers = useMemo(
    () =>
      cells === null || !showsCells
        ? null
        : (scale?: number) =>
            linkedSectionLayers(
              cells,
              overlay,
              {
                colorScale,
                scaleMin,
                scaleMax,
                radiusScale: cellPointScale,
                radiusMaxPixels,
                modelMatrix,
              },
              outlineLayers === null || scale === undefined
                ? outlineLayers
                : {
                    ...outlineLayers,
                    geometry: outlineGeometryForPixels(
                      readOutlineGeometry,
                      outlineLayers.geometry,
                      outlineZoom,
                      scale,
                    ),
                  },
              detailLayers?.nuclei == null || scale === undefined
                ? detailLayers
                : {
                    ...detailLayers,
                    nuclei: outlineGeometryForPixels(
                      readNucleusGeometry,
                      detailLayers.nuclei,
                      outlineZoom,
                      scale,
                    ),
                  },
            ),
    [
      cellPointScale,
      cells,
      colorScale,
      detailLayers,
      modelMatrix,
      outlineLayers,
      outlineZoom,
      overlay,
      radiusMaxPixels,
      readNucleusGeometry,
      readOutlineGeometry,
      scaleMax,
      scaleMin,
      showsCells,
    ],
  )
  const layers = useMemo(() => createLayers?.() ?? [], [createLayers])
  // A view the panel is moved to, by the pointer or the keyboard: a linked
  // panel tells the main view and the others, an unlinked one keeps it.
  const showView = useCallback(
    (target: readonly number[], zoom: number) => {
      const view: LinkedViewState = { target: [target[0] ?? 0, target[1] ?? 0], zoom }

      if (link.linked) {
        channel.publish(mainViewForPanel(link.offset, view), source)
      } else {
        setOwn({ link, view })
      }
    },
    [channel, link, source],
  )
  const handleViewStateChange = useCallback(
    ({ viewState: next }: ViewStateChangeParameters) => {
      const { target, zoom } = next as { target?: readonly number[]; zoom?: number }
      if (target === undefined || zoom === undefined) return

      showView(target, zoom)
    },
    [showView],
  )
  // The panel's view is a Tab stop, as the main view's canvas is: arrow keys
  // pan, plus and minus zoom, Home fits the section. A key the view does not
  // use goes on unhandled, and so does one pressed inside it (deck.gl's own
  // root, once clicked, moves the view itself).
  const keyboardHelpId = useId()
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget || viewState === null) return

      const next = viewStateFromKeyboardEvent(event, viewState, fittedView ?? viewState)
      if (next === null) return

      event.preventDefault()
      showView(next.target, next.zoom)
    },
    [fittedView, showView, viewState],
  )
  // The address takes an unlinked panel's view once it rests.
  const ownView = own.link === link ? own.view : null
  const reportedRef = useRef<LinkedViewState | null>(unlinkedView(link))
  useEffect(() => {
    if (link.linked || ownView === reportedRef.current) return

    const timer = setTimeout(() => {
      reportedRef.current = ownView
      onViewReport(link, ownView)
    }, VIEW_REPORT_DELAY_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [link, onViewReport, ownView])
  // What the panel shows now: its view, else fitted to its section.
  const currentView = (): LinkedViewState | null =>
    shownView ??
    (fittedView === null
      ? null
      : { target: [fittedView.target[0], fittedView.target[1]], zoom: fittedView.zoom })
  const toggleLink = () => {
    const view = currentView()

    if (link.linked) {
      onLinkChange(panel, { linked: false, view })
    } else {
      onLinkChange(panel, {
        linked: true,
        offset:
          view === null || mainView === null ? NO_OFFSET : offsetBetween(view, mainView),
      })
    }
  }
  const [hover, setHover] = useState<PanelHover | null>(null)
  const handleHover = useCallback(
    (info: PickingInfo) => {
      if (!hoverTooltips) return

      const text = hoverText(
        info,
        preview,
        classes,
        overlay,
        showsGenes ? coloring.genes : [],
        { colorScale, scaleMin, scaleMax },
        outlineLayers,
      )
      setHover(text === null ? null : { x: info.x, y: info.y, text })
    },
    [
      classes,
      colorScale,
      coloring.genes,
      hoverTooltips,
      outlineLayers,
      overlay,
      preview,
      scaleMax,
      scaleMin,
      showsGenes,
    ],
  )
  const imageStatus =
    panelImage.status === 'loading'
      ? 'Loading the image…'
      : panelImage.status === 'error'
        ? 'The image could not be read'
        : panelImage.status === 'none'
          ? `${preview?.unavailable ?? 'No cells'}, and no image`
          : null
  const tileErrorStatus =
    shownTileError === null ? null : 'Some of the image could not be read'
  // The image is a 2D canvas, so only the cells and their outlines go when the
  // browser gives no WebGL 2.
  const status = noCells
    ? moved
      ? 'Its image is not drawn: the collection transform places the section, which an image cannot follow'
      : (imageStatus ?? tileErrorStatus)
    : webgl2.unavailable
      ? noWebgl2Notice('The cells')
      : preview === null
        ? 'Loading…'
        : (preview.unavailable ??
          (preview.error === null ? null : 'Could not be read') ??
          (cells === null ? 'Loading…' : null) ??
          preview.note ??
          tileErrorStatus)
  const movedTitle = `${label} is placed by its collection transform, which an image or outlines cannot follow, so they are not drawn`
  const imageTitle = moved
    ? movedTitle
    : panelImage.status === 'none'
      ? `${label} has no image. Click to stop showing it`
      : panelImage.status === 'error'
        ? `The image of ${label} could not be read: ${panelImage.error ?? ''}. Click to stop showing it`
        : imageMode === null
          ? `Show the image of ${label} under its cells, without opening it`
          : `Hide the image of ${label}`
  const boundaryTitle = moved
    ? movedTitle
    : panelBoundaryTitle(label, boundariesShown ? boundaryState : null, boundaryCellLimit)
  const footNote =
    [
      boundariesShown ? panelBoundaryNote(label, boundaryState, boundaryCellLimit) : null,
      nucleiShown
        ? panelBoundaryNote(label, nucleusState, boundaryCellLimit, 'nucleus boundaries')
        : null,
      transcriptsShown
        ? panelTranscriptNote(transcriptState, coloring.genes, transcriptShare)
        : null,
      planeState.error === null ? null : 'That plane of the image could not be opened',
      ownSet === null
        ? null
        : ownClassesError !== null
          ? `${ownSetLabel ?? ownSet} could not be read`
          : ownClasses !== null && ownClasses.classes.length === 0
            ? `No ${ownSetLabel ?? ownSet} in ${label}`
            : null,
    ]
      .filter((note) => note !== null)
      .join(' · ') || null
  const [measuring, setMeasuring] = useState(false)
  const stat =
    ownSetLabel !== null
      ? ownSetLabel
      : showsGenes && scores !== null
        ? typeof scaleRange.max === 'number'
          ? `max ${formatGeneScaleValue(scores.maxScore)}`
          : `top ${formatGeneScaleValue(ownTop)}`
        : null
  const loading =
    preview?.loading === true ||
    panelImage.status === 'loading' ||
    planeState.requested !== null ||
    (boundariesShown &&
      (boundaryState.status === 'checking' || boundaryState.status === 'loading')) ||
    (nucleiShown &&
      (nucleusState.status === 'checking' || nucleusState.status === 'loading')) ||
    (transcriptsShown &&
      (transcriptState.status === 'checking' || transcriptState.status === 'loading'))
  // Screenshots (plan 27) draw the panel where it lies beside the main view,
  // from what it shows when one is taken. The runner never changes, so
  // connecting it redraws nothing.
  const viewChangedAtRef = useRef(0)
  useEffect(() => {
    viewChangedAtRef.current = performance.now()
  }, [viewState])
  const screenshotSourceRef = useRef<ScreenshotPanelSource>(() => null)
  useLayoutEffect(() => {
    screenshotSourceRef.current = () => {
      const element = panelRef.current
      if (screenshot === null || element === null) return null
      const placed = element.getBoundingClientRect()
      if (placed.width <= 0 || placed.height <= 0) return null

      return panelScreenshotSnapshot({
        name: label,
        origin: { x: placed.left, y: placed.top },
        viewport: { width: placed.width, height: placed.height },
        viewState,
        image:
          panelImage.status === 'ready'
            ? {
                loader: shownImage?.loader ?? null,
                channels: canvasChannels,
                flatImage: flat,
                opacity: canvasOpacity,
              }
            : null,
        layers: createLayers,
        legend: showsCells ? legend : [],
        units: panelScreenshotUnits(screenshot, entry, isOwn),
        loading,
        maxConcurrentTileRequests: screenshot.maxConcurrentTileRequests,
        viewChangedAt: viewChangedAtRef.current,
      })
    }
  })
  const screenshotRunner = screenshot?.runner ?? null
  useEffect(
    () => screenshotRunner?.connectPanel(() => screenshotSourceRef.current()),
    [screenshotRunner],
  )

  return (
    <section
      ref={panelRef}
      className="viewer-tile linked-section"
      aria-label={label}
      data-loading={loading || undefined}
      onPointerLeave={() => {
        setHover(null)
      }}
    >
      {viewState === null || (cells === null && panelImage.status !== 'ready') ? null : (
        <div
          className="linked-section-view"
          role="img"
          aria-label={`${label} view`}
          aria-describedby={keyboardHelpId}
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight + - Home"
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          <p id={keyboardHelpId} className="visually-hidden">
            Use arrow keys to pan {label}, plus or minus to zoom, and Home to fit it to
            the panel.
            {link.linked
              ? ' The main view and the other linked panels move with it.'
              : ''}
          </p>
          {panelImage.status !== 'ready' ? null : (
            <MorphologyCanvas
              loader={shownImage?.loader ?? null}
              channels={canvasChannels}
              flatImage={flat}
              opacity={canvasOpacity}
              viewState={viewState}
              tileCacheMaxTiles={PANEL_TILE_CACHE_MAX_TILES}
              onTileError={handleTileError}
            />
          )}
          <div className="deckgl-host" aria-hidden="true">
            <MemoDeckGL
              Deck={ReleasingDeck}
              views={LINKED_SECTION_VIEW}
              viewState={viewState}
              onViewStateChange={handleViewStateChange}
              onHover={handleHover}
              pickingRadius={PICKING_RADIUS_PIXELS}
              controller
              layers={layers}
              onLoad={removeDeckFromTabOrder}
              onDeviceInitialized={webgl2.onDeviceInitialized}
              onError={webgl2.onError}
            />
          </div>
          <PanelMeasureLayer enabled={measuring} viewState={viewState} size={size} />
        </div>
      )}
      {legend.length === 0 || !showsCells ? null : (
        <div className="linked-section-legend">
          <ViewerLegend
            sections={legend}
            onCategoryVisibilityChange={handleLegendVisibility}
          />
        </div>
      )}
      <div className="viewer-tile-header">
        <span className="viewer-tile-name" title={label}>
          {label}
        </span>
        {stat === null || !showsCells ? null : (
          <span className="viewer-tile-stat">{stat}</span>
        )}
        {noCells || imageLoaders === null ? null : (
          <IconButton
            className="viewer-tile-action"
            title={imageTitle}
            aria-label={`Show the image of ${label}`}
            aria-pressed={imageMode !== null}
            disabled={moved}
            icon={<ImageIcon />}
            onClick={() => {
              onPanelChange(panel, { image: imageMode === null ? 'cells' : null })
            }}
          />
        )}
        {panelImage.status !== 'ready' ? null : (
          <Popover
            title={`Image of ${label}`}
            triggerLabel={`Channels of ${label}`}
            trigger={<ChannelsIcon />}
            triggerClassName="ui-icon-button viewer-tile-action"
            align="end"
            className="linked-section-channels"
          >
            {noCells || cells === null ? null : (
              <Checkbox
                title={`Show the cells of ${label} over its image`}
                label="Cells"
                checked={showsCells}
                onChange={(checked) => {
                  onPanelChange(panel, { image: checked ? 'cells' : 'only' })
                }}
              />
            )}
            {shownImage?.zStack === undefined ? null : (
              <MorphologyZPlaneControl
                zStack={shownImage.zStack}
                requestedZPlane={planeState.requested?.z ?? null}
                layerLabel={label}
                onZPlaneChange={(z) => {
                  changePlane({ z })
                }}
              />
            )}
            {shownImage?.timeSeries === undefined ? null : (
              <MorphologyTimePointControl
                timeSeries={shownImage.timeSeries}
                requestedTimePoint={planeState.requested?.t ?? null}
                onTimePointChange={(t) => {
                  changePlane({ t })
                }}
              />
            )}
            {shownImage?.positions === undefined ? null : (
              <MorphologyPositionControl
                positions={shownImage.positions}
                requestedPosition={planeState.requested?.p ?? null}
                onPositionChange={(p) => {
                  changePlane({ p })
                }}
              />
            )}
            {shownImage === null ? null : (
              <MorphologyChannelControls
                autoContrastChannelIds={panelImage.autoContrastChannelIds}
                channels={shownImage.channelLoaders}
                settings={panelImage.settings}
                onUpdate={panelImage.updateChannel}
                onAutoContrast={panelImage.autoContrast}
              />
            )}
          </Popover>
        )}
        {noCells || cells === null || annotationSets.length === 0 ? null : (
          <Popover
            title={`Cell colours of ${label}`}
            triggerLabel={`Colour the cells of ${label}`}
            trigger={<ClassesIcon />}
            triggerClassName="ui-icon-button viewer-tile-action"
            align="end"
            className="linked-section-colors"
          >
            <Select
              title={`Colour the cells of ${label} as the main view does, or by an annotation set of their own`}
              label="Colour cells by"
              value={annotationSet ?? MAIN_COLORING}
              options={[
                { value: MAIN_COLORING, label: 'As the main view' },
                // Columns naming cells apart, as the main view's set picker
                // lists them.
                ...annotationSets
                  .filter((set) => !isIdLikeAnnotationGroup(set))
                  .map((set) => ({ value: set.id, label: set.label })),
                ...annotationSets.filter(isIdLikeAnnotationGroup).map((set) => ({
                  value: set.id,
                  label: set.label,
                  group: 'More columns',
                })),
                // A link's set the open dataset does not list.
                ...(annotationSet === null ||
                annotationSets.some((set) => set.id === annotationSet)
                  ? []
                  : [{ value: annotationSet, label: annotationSet }]),
              ]}
              onChange={(value) => {
                onPanelChange(panel, {
                  annotationSet: value === MAIN_COLORING ? null : value,
                })
              }}
            />
          </Popover>
        )}
        {noCells || boundaryLoaders === null ? null : (
          <IconButton
            className="viewer-tile-action"
            title={boundaryTitle}
            aria-label={`Show the cell boundaries of ${label}`}
            aria-pressed={boundaries}
            disabled={moved}
            icon={<BoundariesIcon />}
            onClick={() => {
              onPanelChange(panel, { boundaries: !boundaries })
            }}
          />
        )}
        {noCells || (nucleusLoaders === null && transcriptLoaders === null) ? null : (
          <Popover
            title={`Layers of ${label}`}
            triggerLabel={`More layers of ${label}`}
            trigger={<NucleiIcon />}
            triggerClassName="ui-icon-button viewer-tile-action"
            align="end"
            className="linked-section-layers"
          >
            {nucleusLoaders === null ? null : (
              <Checkbox
                title={
                  moved
                    ? movedTitle
                    : `Draw the nucleus boundaries of ${label}, once fewer than ${boundaryCellLimit.toLocaleString()} cells are in view`
                }
                label="Nucleus boundaries"
                checked={nuclei}
                disabled={moved}
                onChange={(checked) => {
                  onPanelChange(panel, { nuclei: checked })
                }}
              />
            )}
            {transcriptLoaders === null ? null : (
              <Checkbox
                title={
                  moved
                    ? movedTitle
                    : `Draw the selected genes' transcripts in view in ${label}, for Xenium and Atera sections`
                }
                label="Transcripts"
                checked={transcripts}
                disabled={moved}
                onChange={(checked) => {
                  onPanelChange(panel, { transcripts: checked })
                }}
              />
            )}
          </Popover>
        )}
        {viewState === null ? null : (
          <IconButton
            className="viewer-tile-action"
            title={
              measuring
                ? `Stop measuring in ${label}`
                : `Measure a distance in ${label}: drag in the panel`
            }
            aria-label={`Measure in ${label}`}
            aria-pressed={measuring}
            icon={<RulerIcon />}
            onClick={() => {
              setMeasuring(!measuring)
            }}
          />
        )}
        <IconButton
          className="viewer-tile-action"
          title={
            link.linked
              ? `Linked: ${label} pans and zooms with the main view. Click to unlink it`
              : `Unlinked: ${label} pans and zooms on its own. Click to link it to the main view where it is now`
          }
          aria-label={`Link ${label} to the main view`}
          aria-pressed={link.linked}
          icon={link.linked ? <LinkIcon /> : <UnlinkIcon />}
          onClick={toggleLink}
        />
        {link.linked ? (
          <IconButton
            className="viewer-tile-action"
            title={
              hasOffset(link.offset)
                ? `Reset the offset: show ${label} at the main view's centre and zoom`
                : `${label} is at the main view's centre and zoom`
            }
            aria-label={`Reset the offset of ${label}`}
            disabled={!hasOffset(link.offset)}
            icon={<TargetIcon />}
            onClick={() => {
              onLinkChange(panel, LINKED)
            }}
          />
        ) : (
          <IconButton
            className="viewer-tile-action"
            title={`Fit ${label} to the panel`}
            aria-label={`Fit ${label}`}
            disabled={own.view === null}
            icon={<FitIcon />}
            onClick={() => {
              setOwn({ link, view: null })
            }}
          />
        )}
        {isOwn ? null : (
          <Button
            className="viewer-tile-action"
            variant="ghost"
            title={`Open ${label} in the main view, with every tool; the open dataset takes its place here`}
            onClick={() => {
              onOpen(entry)
            }}
          >
            Open
          </Button>
        )}
        <IconButton
          className="viewer-tile-action"
          title={`Close ${label}`}
          icon={<CloseIcon />}
          onClick={() => {
            onClose(panel)
          }}
        />
      </div>
      {status === null ? null : (
        <p
          className="linked-section-status"
          title={preview?.error ?? shownTileError ?? undefined}
        >
          {status}
        </p>
      )}
      {status !== null || footNote === null ? null : (
        <p className="linked-section-note">{footNote}</p>
      )}
      {hover === null || !hoverTooltips ? null : (
        <PointerTooltip x={hover.x} y={hover.y} className="linked-section-tooltip">
          {hover.text}
        </PointerTooltip>
      )}
    </section>
  )
}

function unlinkedView(link: PanelLink): LinkedViewState | null {
  return link.linked ? null : link.view
}

function deckExtent(bounds: PreviewBounds) {
  return {
    minX: bounds.minX,
    maxX: bounds.maxX,
    minY: -bounds.maxY,
    maxY: -bounds.minY,
  }
}

// The hovered cell or outline: its ID and class or value, or its score for
// the genes.
function hoverText(
  info: PickingInfo,
  preview: PreviewEntry | null,
  classes: PreviewClasses | null,
  overlay: PreviewOverlay | null,
  genes: readonly string[],
  scale: Parameters<typeof scoredCells>[1],
  outlineLayers: LinkedSectionOutlineLayers | null,
): string | null {
  if (info.index < 0 || preview === null || preview.cells === null) return null

  const layerId = info.layer?.id

  if (layerId === CELL_BOUNDARY_HIT_AREA_LAYER_ID) {
    const id = (info.object as CellBoundaryDatum | undefined)?.id
    if (id === undefined || outlineLayers === null) return null

    const scoreIndex = outlineLayers.scoreIndexById.get(id)
    const score =
      overlay?.kind === 'scores' && scoreIndex !== undefined
        ? overlay.scores.scores[scoreIndex]
        : undefined
    if (score !== undefined && Number.isFinite(score) && score > 0) {
      return scoreText(genes, score)
    }

    const cellIndex = outlineLayers.outlines.cellIndexById.get(id)
    return cellIndex === undefined ? id : cellText(preview, classes, overlay, cellIndex)
  }

  if (layerId === LINKED_SCORES_LAYER_ID && overlay?.kind === 'scores') {
    const scoreIndex = scoredCells(overlay.scores, scale).order[info.index]
    const score = scoreIndex === undefined ? undefined : overlay.scores.scores[scoreIndex]
    if (score === undefined) return null

    return scoreText(genes, score)
  }

  if (layerId !== LINKED_CELLS_LAYER_ID) return null

  return cellText(preview, classes, overlay, info.index)
}

function scoreText(genes: readonly string[], score: number): string {
  return `${genes.length === 1 ? genes[0] : 'Score'} ${formatGeneScaleValue(score)}`
}

// A cell's ID, and its class or value.
function cellText(
  preview: PreviewEntry,
  classes: PreviewClasses | null,
  overlay: PreviewOverlay | null,
  index: number,
): string | null {
  const cellId = preview.cells?.cellIds[index] ?? ''
  // The class it is drawn in, else its first, hidden, class.
  const shownClass = overlay?.kind === 'classes' ? (overlay.classOf[index] ?? -1) : -1
  const classIndex = shownClass >= 0 ? shownClass : (classes?.classOf[index] ?? -1)
  const classLabel =
    overlay?.kind === 'classes' ? classes?.classes[classIndex]?.label : undefined
  const parts = [cellId, classLabel, valueLabel(overlay, index)].filter(
    (part): part is string => part !== undefined && part !== '',
  )

  return parts.length === 0 ? null : parts.join(' · ')
}

// The boundaries button's tooltip: what it does, or why nothing is drawn.
function panelBoundaryTitle(
  label: string,
  state: PanelBoundaryState | null,
  cellLimit: number,
): string {
  if (state === null) {
    return `Draw the cell boundaries of ${label}, once fewer than ${cellLimit.toLocaleString()} cells are in view`
  }

  if (state.status === 'none') {
    return `${label} has no cell boundaries. Click to stop showing them`
  }

  if (state.status === 'error') {
    return `The cell boundaries of ${label} could not be read: ${state.error ?? ''}. Click to stop showing them`
  }

  return `Hide the cell boundaries of ${label}`
}

// Why a panel asked for its boundaries draws none: too many cells in view,
// none to draw, or a failed read.
function panelBoundaryNote(
  label: string,
  state: PanelBoundaryState,
  cellLimit: number,
  what = 'cell boundaries',
): string | null {
  switch (state.status) {
    case 'zoom':
      return `Zoom in for ${what}: ${state.visibleCellCount.toLocaleString()} cells in view, over the Boundary limit of ${cellLimit.toLocaleString()}`
    case 'none':
      return `${label} has no ${what}`
    case 'error':
      return `The ${what} could not be read`
    default:
      return null
  }
}

// A panel's size on screen, followed as it changes; null until measured.
function usePanelSize(ref: RefObject<HTMLElement | null>): PanelSize | null {
  const [size, setSize] = useState<PanelSize | null>(null)

  useEffect(() => {
    const element = ref.current
    if (element === null || typeof ResizeObserver === 'undefined') return undefined

    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return

      const { width, height } = entry.contentRect
      setSize((current) =>
        current !== null && current.width === width && current.height === height
          ? current
          : { width, height },
      )
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [ref])

  return size
}
