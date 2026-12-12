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
  type ReactNode,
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
  BoxSelectIcon,
  ImageIcon,
  LassoIcon,
  LensIcon,
  LinkIcon,
  NucleiIcon,
  PanIcon,
  Popover,
  RulerIcon,
  Select,
  TargetIcon,
  UnlinkIcon,
} from '../../components/ui'
import { MagicLensOverlay } from '../../components/viewerMagicLensOverlay'
import { magicLensOverlayModel } from '../../components/viewerMagicLensModel'
import { ViewerSelectionOverlay } from '../../components/ViewerSelectionOverlay'
import { selectionOverlayModel } from '../../components/viewerSelectionModel'
import type { MeasurementLine, ScreenPoint } from '../../components/viewerMeasurements'
import { micrometers, type DataPoint } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import { placedImageExtent } from '../../data/imagePyramid'
import { removeDeckFromTabOrder } from '../../components/deckTabOrder'
import { viewStateFromKeyboardEvent } from '../../components/viewerNavigation'
import { PointerTooltip } from '../../components/PointerTooltip'
import { announce } from '../../components/ui/announce'
import { fieldTakesEscape } from '../../components/ui/textEntry'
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
import { affineScale, type Affine2D } from '../../datasets/spatialDataTransforms'
import {
  isAnnDataPlatform,
  platformAdapterForPlatform,
} from '../app-shell/platformAdapter'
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
import type { ChannelSetsModel } from '../morphology/useChannelSets'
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
import {
  PREVIEW_CELL_RADIUS_MICROMETERS,
  type PreviewBounds,
  type PreviewCells,
  type PreviewClasses,
  type PreviewMetadataTrack,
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
  panelSectionBbox,
  type PanelBoundaryLoaders,
  type PanelSize,
} from './panelBoundaries'
import { MICROMETERS } from '../../data/units'
import { downloadTextFile } from '../app-shell/appRuntimeModel'
import {
  panelSelectionCellsFile,
  panelSelectionGeoJsonFile,
  type PanelExportFile,
  type PanelSelectionExportInput,
} from './panelSelectionExport'
import { PanelMeasureLayer } from './PanelMeasureLayer'
import type { SelectionLensModel } from '../cards/cardModels'
import { PanelCellCard, PanelSelectionCard } from './PanelToolCard'
import { PanelSelectionOutline, PanelSelectLayer } from './PanelToolLayer'
import {
  PANEL_TOOLS,
  panelLensQuery,
  panelLensUnavailable,
  panelReferenceCells,
  sectionSelection,
  shownSelection,
  shownPoint,
  type PanelCellPick,
  type PanelTool,
  type PanelToolLoaders,
} from './panelTools'
import {
  usePanelCell,
  usePanelCellTranscripts,
  usePanelLens,
  usePanelPlatform,
  usePanelUnitLabel,
  usePanelSelection,
} from './usePanelTools'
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
import { deckMatrix, placedBounds, sectionZoom } from './sectionTransform'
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
// own, and so are its tools (panelTools.ts): Box and Lasso selection,
// Measure and the Magic Lens, with a click on a cell for its card, each read
// from the section's own dataset. Each panel is drawn in the main view's
// screenshots, where it lies beside it. A section the collection's transforms
// move relative to the open dataset has its cells, outlines, nuclei and
// transcripts drawn through that placement, each read in the section's own
// coordinates for the part of it in view; its image is not drawn.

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
  // Read what a panel's Box and Lasso selection, Magic Lens and clicked cell
  // pick, from its section; without them, panels offer Measure alone.
  readonly toolLoaders?: PanelToolLoaders | null
  // The main view's Magic Lens radius, in µm, which a panel's lens takes.
  readonly lensRadius?: number
  // Colours every view by a gene from a panel's Selection card, as the main
  // view's card does.
  readonly onShowGene?: (gene: string) => void
  // The AnnData matrix the genes are read from, by path, when the open
  // dataset's table offers a choice of them.
  readonly matrixLabel?: string | undefined
  // The unit of the open dataset's lengths, as the main view's Measure
  // gives them: a panel's Measure over a section a transform moves into its
  // coordinates takes it.
  readonly unitLabel?: string
  // The app's channel sets, which a panel's Channels popover lists to turn
  // its own channels on and off (plan 44).
  readonly channelSets?: ChannelSetsModel | null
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
const NO_REFERENCE_CELLS: readonly never[] = []
const NO_LABELS: readonly string[] = []
const NO_GENES: readonly string[] = []
// The Magic Lens popover's radius until it is set.
const DEFAULT_LENS_RADIUS_MICROMETERS = 80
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
  toolLoaders = null,
  lensRadius = DEFAULT_LENS_RADIUS_MICROMETERS,
  onShowGene,
  matrixLabel,
  unitLabel = MICROMETERS,
  channelSets = null,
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
            channelSets={channelSets}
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
            toolLoaders={toolLoaders}
            lensRadius={lensRadius}
            onShowGene={onShowGene}
            matrixLabel={matrixLabel}
            openUnitLabel={unitLabel}
          />
        )
      })}
    </>
  )
}

interface MainSectionHeaderProps {
  readonly name: string | null
  // The dataset's own name, as its title where it differs from `name`.
  readonly fullName?: string | null
  // The Layers drawer's Image eye, as the panels' own image toggles show
  // theirs; null without an image.
  readonly image: {
    readonly visible: boolean
    readonly onVisibleChange: (visible: boolean) => void
  } | null
}

// The main view's pill while panels are beside it: its dataset's name, and
// its image shown or hidden, the Layers drawer's Image eye.
export function MainSectionHeader({ name, fullName, image }: MainSectionHeaderProps) {
  const label = name ?? 'the main view'

  return (
    <div className="viewer-tile-header">
      <span className="viewer-tile-name" title={fullName ?? name ?? undefined}>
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
  readonly channelSets: ChannelSetsModel | null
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
  readonly toolLoaders: PanelToolLoaders | null
  readonly lensRadius: number
  readonly onShowGene: ((gene: string) => void) | undefined
  readonly matrixLabel: string | undefined
  readonly openUnitLabel: string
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
  channelSets,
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
  toolLoaders,
  lensRadius,
  onShowGene,
  matrixLabel,
  openUnitLabel,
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
  // The cells, outlines and transcripts are drawn through the placement. The
  // image is drawn on a canvas, which cannot follow it, so it is not drawn.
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
  const boundariesShown = boundaries && boundaryLoaders !== null && !noCells && showsCells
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
    placement,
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
  // Large sets drawn simplified to the panel's zoom, as the main view's, as
  // the section's own coordinates take it.
  const outlineZoom = sectionZoom(viewState?.zoom ?? fittedZoom, placement)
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
  const nucleiShown = nuclei && nucleusLoaders !== null && !noCells && showsCells
  const nucleusState = usePanelBoundaries({
    url: entry.url,
    enabled: nucleiShown,
    plane: boundaryPlane,
    loaders: nucleusLoaders ?? NO_BOUNDARY_LOADERS,
    positions: cells?.positions ?? null,
    view: boundaryView,
    size,
    cellLimit: boundaryCellLimit,
    placement,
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
  // The selected genes' transcripts in the panel's view, in the section's
  // own coordinates.
  const transcriptsShown =
    transcripts && transcriptLoaders !== null && !noCells && showsCells
  // A view of the same place reads nothing new.
  const viewX = boundaryView?.target[0]
  const viewY = boundaryView?.target[1]
  const viewZoom = boundaryView?.zoom
  const transcriptView = useMemo(
    () =>
      viewX === undefined ||
      viewY === undefined ||
      viewZoom === undefined ||
      size === null
        ? null
        : panelSectionBbox({ target: [viewX, viewY], zoom: viewZoom }, size, placement),
    [placement, size, viewX, viewY, viewZoom],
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
  // Said in the page's status line, as the collection bar's changes are
  // (a11y-ui review ISS-102).
  const toggleLink = () => {
    const view = currentView()

    if (link.linked) {
      onLinkChange(panel, { linked: false, view })
      announce(`${label} unlinked: it pans and zooms on its own`)
    } else {
      onLinkChange(panel, {
        linked: true,
        offset:
          view === null || mainView === null ? NO_OFFSET : offsetBetween(view, mainView),
      })
      announce(`${label} linked to the main view`)
    }
  }
  // The panel's tools (panelTools.ts). Selecting reads the section's cells,
  // so a panel showing none, or without loaders, offers Measure alone. They
  // start again for another dataset in the panel.
  // The tool and the card's selection start as the link names them, and the
  // link follows them (plan 30).
  const [tools, setTools] = useState<PanelToolsState>(() =>
    toolsFromPanel(entry.url, panel, placement),
  )
  if (tools.url !== entry.url) {
    setTools(toolsFromPanel(entry.url, panel, placement))
  }
  const linkTool = tools.tool === 'pan' ? null : tools.tool
  const linkSelection = tools.selection?.section ?? null
  useEffect(() => {
    if (
      (panel.tool ?? null) === linkTool &&
      sameSelection(panel.selection ?? null, linkSelection)
    ) {
      return
    }

    onPanelChange(panel, { tool: linkTool, selection: linkSelection })
  }, [linkSelection, linkTool, onPanelChange, panel])
  const showsSectionCells = cells !== null && showsCells
  const platform = usePanelPlatform(entry.url, toolLoaders, showsSectionCells)
  const unitLabel = usePanelUnitLabel(
    entry.url,
    toolLoaders,
    showsSectionCells || tools.tool === 'measure',
  )
  const selectUnavailable =
    toolLoaders === null
      ? 'Not offered here'
      : showsSectionCells
        ? null
        : `Show the cells of ${label} to select them`
  const lensUnavailable = selectUnavailable ?? panelLensUnavailable(entry.url, platform)
  const toolUnavailable = (value: PanelTool): string | null =>
    value === 'box' || value === 'lasso'
      ? selectUnavailable
      : value === 'magic-lens'
        ? lensUnavailable
        : null
  const tool = toolUnavailable(tools.tool) === null ? tools.tool : 'pan'
  const chooseTool = (value: PanelTool) => {
    setTools((current) => ({ ...current, tool: value, lens: null }))
  }
  const reference = useMemo(
    () => (cells === null ? NO_REFERENCE_CELLS : panelReferenceCells(cells)),
    [cells],
  )
  const selectionState = usePanelSelection({
    url: entry.url,
    loaders: toolLoaders,
    selection: tools.selection?.section ?? null,
    reference,
  })
  const lensQuery =
    tool !== 'magic-lens' || tools.lens === null
      ? null
      : panelLensQuery(tools.lens.center, lensRadius, placement)
  const platformAdapter = platform === null ? null : platformAdapterForPlatform(platform)
  const elementPlural = platformAdapter?.labels.embeddingElementPlural
  const lensState = usePanelLens({
    url: entry.url,
    loaders: toolLoaders,
    query: lensQuery,
    genes: coloring.genes,
    elementPlural,
  })
  // The selection summarised as the Magic Lens summarises, from its card's
  // Transcripts or Expression tab.
  const selectionLensState = usePanelLens({
    url: entry.url,
    loaders: toolLoaders,
    query:
      tools.selection === null || !tools.selectionLens
        ? null
        : { selection: tools.selection.section, filter: null },
    genes: coloring.genes,
    elementPlural,
    scope: 'roi',
  })
  const cellState = usePanelCell({
    url: entry.url,
    loaders: toolLoaders,
    pick: tools.pick,
    loadBoundaryElements: boundaryLoaders?.loadBoundaryElements ?? null,
  })
  // Its z-axis histogram, for a platform that has one (Xenium, Atera; Atera's
  // of the genes the cells are coloured by, as the main view's selected
  // genes).
  const cellTranscriptsVisible =
    platform !== null &&
    platformAdapterForPlatform(platform).capabilities.cellTranscriptDistribution
  const cellTranscripts = usePanelCellTranscripts({
    url: entry.url,
    loaders: toolLoaders,
    visible: cellTranscriptsVisible,
    cell: cellState,
    genes: platform === 'atera' ? coloring.genes : NO_GENES,
  })
  const handleSelect = useCallback(
    (shown: RoiSelection) => {
      // Finishing a box or lasso returns to Pan, as in the main view.
      setTools((current) => ({
        ...current,
        tool: 'pan',
        selection: { shown, section: sectionSelection(shown, placement) },
        selectionLens: false,
        pick: null,
      }))
    },
    [placement],
  )
  const [hover, setHover] = useState<PanelHover | null>(null)
  const handleHover = useCallback(
    (info: PickingInfo) => {
      // The lens follows the pointer, in place of the tooltips.
      if (tool === 'magic-lens') {
        const [x, deckY] = info.coordinate ?? []
        setTools((current) => ({
          ...current,
          lens:
            x === undefined || deckY === undefined || info.x < 0
              ? null
              : {
                  screen: { x: info.x, y: info.y },
                  center: { x: micrometers(x), y: micrometers(-deckY) },
                },
        }))
        setHover(null)
        return
      }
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
      tool,
    ],
  )
  // With Pan on, a click on a cell shows its card in the panel; one beside
  // the cells clears it.
  const handleClick = useCallback(
    (info: PickingInfo) => {
      if (tool !== 'pan' || toolLoaders === null) return

      const pick = pickedCell(
        info,
        cells,
        overlay,
        { colorScale, scaleMin, scaleMax },
        outlineLayers,
      )
      setTools((current) =>
        pick === null && current.pick === null
          ? current
          : { ...current, pick, selection: pick === null ? current.selection : null },
      )
    },
    [cells, colorScale, outlineLayers, overlay, scaleMax, scaleMin, tool, toolLoaders],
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
  const imageTitle = moved
    ? `${label} is placed by its collection transform, which an image cannot follow, so it is not drawn`
    : panelImage.status === 'none'
      ? `${label} has no image. Click to stop showing it`
      : panelImage.status === 'error'
        ? `The image of ${label} could not be read: ${panelImage.error ?? ''}. Click to stop showing it`
        : imageMode === null
          ? `Show the image of ${label} under its cells, without opening it`
          : `Hide the image of ${label}`
  const boundaryTitle = panelBoundaryTitle(
    label,
    boundariesShown ? boundaryState : null,
    boundaryCellLimit,
  )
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
      lensState.status === 'error' ? `Magic Lens: ${lensState.error.title}` : null,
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
  const [toolsOpen, setToolsOpen] = useState(false)
  // The clicked cell, marked where the panel draws it.
  const pickMark = useMemo(() => {
    if (tools.pick === null || viewState === null || size === null) return null

    const shown = shownPoint(tools.pick.position, placement)
    const radius =
      cells?.radius === undefined
        ? PREVIEW_CELL_RADIUS_MICROMETERS
        : typeof cells.radius === 'number'
          ? cells.radius
          : (cells.radius[tools.pick.index] ?? PREVIEW_CELL_RADIUS_MICROMETERS)

    return selectionOverlayModel(
      {
        kind: 'point',
        id: tools.pick.id,
        position: [shown.x, -shown.y],
        radius: radius * (placement === null ? 1 : affineScale(placement)),
      },
      viewState,
      size,
    )
  }, [cells, placement, size, tools.pick, viewState])
  const lensSummary = lensState.status === 'ready' ? lensState.summary : null
  const lensStatus = lensState.status === 'error' ? 'idle' : lensState.status
  const sectionTable =
    platform !== null && isAnnDataPlatform(platformAdapterForPlatform(platform))
  const pickClass =
    tools.pick === null ? undefined : pickedClassLabel(classes, tools.pick.index)
  // What the selection's exports are made from, once its cells are read.
  const exportInput = (): PanelSelectionExportInput | null =>
    tools.selection === null || selectionState.cells.status !== 'ready'
      ? null
      : {
          url: entry.url,
          label,
          selection: tools.selection.section,
          cells: selectionState.cells.cells,
          hitCellLimit: selectionState.cells.hitCellLimit,
          unitLabel: unitLabel ?? MICROMETERS,
        }
  const selectionLens: SelectionLensModel | null =
    lensUnavailable !== null || platformAdapter === null
      ? null
      : {
          label: platformAdapter.capabilities.transcripts ? 'Transcripts' : 'Expression',
          state: selectionLensState,
          canRun: selectionLensState.status !== 'loading',
          onRun: () => {
            setTools((current) => ({ ...current, selectionLens: true }))
          },
        }
  const card =
    tools.selection !== null ? (
      <PanelSelectionCard
        label={label}
        selection={tools.selection.section}
        state={selectionState}
        selectedGenes={coloring.genes}
        matrixLabel={sectionTable ? matrixLabel : undefined}
        unitLabel={unitLabel ?? undefined}
        {...(elementPlural === undefined
          ? {}
          : {
              elementNoun: {
                singular: elementPlural.replace(/s$/, ''),
                plural: elementPlural,
              },
            })}
        lens={selectionLens}
        onShowGene={onShowGene}
        onExportGeoJson={() => {
          const input = exportInput()
          if (input !== null) saveExport(panelSelectionGeoJsonFile(input))
        }}
        onExportCells={() => {
          const input = exportInput()
          if (input !== null) saveExport(panelSelectionCellsFile(input))
        }}
        onClose={() => {
          setTools((current) => ({ ...current, selection: null }))
        }}
      />
    ) : tools.pick !== null && cellState.cell !== null ? (
      <PanelCellCard
        label={label}
        cell={cellState.cell}
        detail={cellState.detail}
        annotationLabels={pickClass === undefined ? NO_LABELS : [pickClass]}
        observations={sectionTable}
        matrixLabel={sectionTable ? matrixLabel : undefined}
        unitLabel={unitLabel ?? undefined}
        transcripts={cellTranscriptsVisible ? cellTranscripts : null}
        onClose={() => {
          setTools((current) => ({ ...current, pick: null }))
        }}
      />
    ) : null
  const stat =
    ownSetLabel !== null
      ? ownSetLabel
      : showsGenes && scores !== null
        ? typeof scaleRange.max === 'number'
          ? `max ${formatGeneScaleValue(scores.maxScore)}`
          : `p${percentile.toString()} ${formatGeneScaleValue(ownTop)}`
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
  const measuredLineRef = useRef<MeasurementLine | null>(null)
  const handleMeasuredLine = useCallback((line: MeasurementLine | null) => {
    measuredLineRef.current = line
  }, [])
  const measureUnitLabel = moved ? openUnitLabel : (unitLabel ?? MICROMETERS)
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
        selection: tools.selection?.shown ?? null,
        units: panelScreenshotUnits(screenshot, entry, isOwn),
        measurement:
          measuredLineRef.current === null
            ? null
            : { line: measuredLineRef.current, unitLabel: measureUnitLabel },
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
        if (tools.lens !== null) {
          setTools((current) => ({ ...current, lens: null }))
        }
      }}
      onKeyDown={(event) => {
        // Escape leaves the panel's tool for Pan, else clears its cell, as
        // in the main view; not in a field (the shared test, ISS-031), or
        // once a popover took it.
        if (event.key !== 'Escape' || event.defaultPrevented) return
        if (fieldTakesEscape(event.target)) return
        if (tool !== 'pan') {
          event.preventDefault()
          chooseTool('pan')
        } else if (tools.pick !== null) {
          event.preventDefault()
          setTools((current) => ({ ...current, pick: null }))
        }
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
              onClick={handleClick}
              pickingRadius={PICKING_RADIUS_PIXELS}
              controller
              layers={layers}
              onLoad={removeDeckFromTabOrder}
              onDeviceInitialized={webgl2.onDeviceInitialized}
              onError={webgl2.onError}
            />
          </div>
          {tools.selection === null ? null : (
            <PanelSelectionOutline
              selection={tools.selection.shown}
              viewState={viewState}
              size={size}
            />
          )}
          {pickMark === null ? null : <ViewerSelectionOverlay model={pickMark} />}
          {tool === 'box' || tool === 'lasso' ? (
            <PanelSelectLayer
              mode={tool}
              viewState={viewState}
              size={size}
              onSelect={handleSelect}
            />
          ) : null}
          <PanelMeasureLayer
            enabled={tool === 'measure'}
            viewState={viewState}
            size={size}
            unitLabel={measureUnitLabel}
            onLineChange={handleMeasuredLine}
          />
          {tool !== 'magic-lens' || tools.lens === null || size === null ? null : (
            <MagicLensOverlay
              model={magicLensOverlayModel(
                tools.lens.screen,
                lensRadius,
                viewState,
                size,
                lensStatus,
                lensSummary,
              )}
              status={lensStatus}
              summary={lensSummary}
            />
          )}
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
      {/* The header, and its card under it however many lines the header
          takes (a11y-ui review ISS-099). */}
      <div className="linked-section-top">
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
              iconTrigger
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
                  channelSets={channelSets}
                />
              )}
            </Popover>
          )}
          {noCells || cells === null || annotationSets.length === 0 ? null : (
            <Popover
              title={`Cell colours of ${label}`}
              iconTrigger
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
              icon={<BoundariesIcon />}
              onClick={() => {
                onPanelChange(panel, { boundaries: !boundaries })
              }}
            />
          )}
          {noCells || (nucleusLoaders === null && transcriptLoaders === null) ? null : (
            <Popover
              title={`Layers of ${label}`}
              iconTrigger
              triggerLabel={`More layers of ${label}`}
              trigger={<NucleiIcon />}
              triggerClassName="ui-icon-button viewer-tile-action"
              align="end"
              className="linked-section-layers"
            >
              {nucleusLoaders === null ? null : (
                <Checkbox
                  title={`Draw the nucleus boundaries of ${label}, once fewer than ${boundaryCellLimit.toLocaleString()} cells are in view`}
                  label="Nucleus boundaries"
                  checked={nuclei}
                  onChange={(checked) => {
                    onPanelChange(panel, { nuclei: checked })
                  }}
                />
              )}
              {transcriptLoaders === null ? null : (
                <Checkbox
                  title={`Draw the selected genes' transcripts in view in ${label}, for Xenium, Atera, MERSCOPE and SpatialData sections with transcripts`}
                  label="Transcripts"
                  checked={transcripts}
                  onChange={(checked) => {
                    onPanelChange(panel, { transcripts: checked })
                  }}
                />
              )}
            </Popover>
          )}
          {viewState === null ? null : (
            <Popover
              title={`Tools of ${label}: ${panelToolLabel(tool)}`}
              iconTrigger
              triggerLabel={`Tools of ${label}`}
              trigger={PANEL_TOOL_ICONS[tool]}
              triggerClassName={`ui-icon-button viewer-tile-action${tool === 'pan' ? '' : ' is-active'}`}
              align="end"
              className="shell-tool-menu linked-section-tools"
              open={toolsOpen}
              onOpenChange={setToolsOpen}
            >
              <div
                role="group"
                aria-label={`Tool in ${label}`}
                className="shell-tool-menu-list"
              >
                {PANEL_TOOLS.map((option) => {
                  const reason = toolUnavailable(option.value)

                  return (
                    <button
                      key={option.value}
                      type="button"
                      className="shell-tool-menu-item"
                      title={
                        reason === null
                          ? `${option.label}: ${option.title}`
                          : `${option.label}: ${reason}`
                      }
                      aria-pressed={tool === option.value}
                      aria-disabled={reason !== null}
                      onClick={() => {
                        if (reason !== null) return
                        chooseTool(option.value)
                        setToolsOpen(false)
                      }}
                    >
                      {PANEL_TOOL_ICONS[option.value]}
                      <span>{option.label}</span>
                      {reason === null ? null : (
                        <small className="shell-tool-menu-reason">{reason}</small>
                      )}
                    </button>
                  )
                })}
              </div>
            </Popover>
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
              title={`Fit ${label} to its view`}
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
        {card === null ? null : <div className="linked-section-cards">{card}</div>}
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

interface PanelToolsState {
  // The dataset they were used on.
  readonly url: string
  readonly tool: PanelTool
  // The selection as drawn, and in the section's coordinates.
  readonly selection: {
    readonly shown: RoiSelection
    readonly section: RoiSelection
  } | null
  // Whether the selection is summarised as the Magic Lens summarises; a new
  // selection is not until asked.
  readonly selectionLens: boolean
  readonly pick: PanelCellPick | null
  // Where the lens is: the pointer in the panel and the point under it.
  readonly lens: { readonly screen: ScreenPoint; readonly center: DataPoint } | null
}

function noTools(url: string): PanelToolsState {
  return {
    url,
    tool: 'pan',
    selection: null,
    selectionLens: false,
    pick: null,
    lens: null,
  }
}

// The tool and selection a panel's link names; its selection, in the
// section's coordinates, drawn through the placement.
function toolsFromPanel(
  url: string,
  panel: ResolvedPanel,
  placement: Affine2D | null,
): PanelToolsState {
  const section = panel.selection ?? null

  return {
    ...noTools(url),
    tool: panel.tool ?? 'pan',
    selection:
      section === null ? null : { shown: shownSelection(section, placement), section },
  }
}

function sameSelection(first: RoiSelection | null, second: RoiSelection | null): boolean {
  return first === second || JSON.stringify(first) === JSON.stringify(second)
}

const PANEL_TOOL_ICONS: Readonly<Record<PanelTool, ReactNode>> = {
  pan: <PanIcon />,
  box: <BoxSelectIcon />,
  lasso: <LassoIcon />,
  measure: <RulerIcon />,
  'magic-lens': <LensIcon />,
}

function panelToolLabel(tool: PanelTool): string {
  return PANEL_TOOLS.find((option) => option.value === tool)?.label ?? 'Pan'
}

// The cell under a click: on its point, its score's point or its outline.
function pickedCell(
  info: PickingInfo,
  cells: PreviewCells | null,
  overlay: PreviewOverlay | null,
  scale: Parameters<typeof scoredCells>[1],
  outlineLayers: LinkedSectionOutlineLayers | null,
): PanelCellPick | null {
  if (info.index < 0 || cells === null) return null

  const layerId = info.layer?.id
  let index: number | undefined

  if (layerId === CELL_BOUNDARY_HIT_AREA_LAYER_ID) {
    const id = (info.object as CellBoundaryDatum | undefined)?.id
    index = id === undefined ? undefined : outlineLayers?.outlines.cellIndexById.get(id)
  } else if (layerId === LINKED_SCORES_LAYER_ID && overlay?.kind === 'scores') {
    const scoreIndex = scoredCells(overlay.scores, scale).order[info.index]
    const id = scoreIndex === undefined ? undefined : overlay.scores.ids[scoreIndex]
    index = id === undefined || id === '' ? undefined : cells.cellIds.indexOf(id)
  } else if (layerId === LINKED_CELLS_LAYER_ID) {
    index = info.index
  }

  const id = index === undefined || index < 0 ? undefined : cells.cellIds[index]
  if (index === undefined || id === undefined || id === '') return null

  return {
    index,
    id,
    position: {
      x: micrometers(cells.positions[index * 2] ?? 0),
      y: micrometers(cells.positions[index * 2 + 1] ?? 0),
    },
  }
}

function pickedClassLabel(
  classes: PreviewClasses | null,
  index: number,
): string | undefined {
  const classIndex = classes?.classOf[index] ?? -1
  return classIndex < 0 ? undefined : classes?.classes[classIndex]?.label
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

function saveExport(file: PanelExportFile): void {
  downloadTextFile(file.fileName, file.text, file.mimeType)
}
