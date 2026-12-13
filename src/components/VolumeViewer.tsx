import { OrbitView, type OrbitViewState, type PickingInfo } from '@deck.gl/core'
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
import type { ImagePyramidVolumeLevel } from '../data/imagePyramid'
import { volumeExtent } from '../data/imageVolume'
import {
  ADDED_VOLUME_PARAMETERS,
  VolumeLayer,
  type VolumeLayerChannel,
  type VolumeRenderMode,
} from '../rendering/volumeLayer'
import { volumeOverlayLayers } from '../rendering/volumeOverlayLayers'
import { removeDeckFromTabOrder } from './deckTabOrder'
import { OrbitAxes } from './OrbitAxes'
import { viewAlongAxis, type OrbitAxisName } from './orbitAxesModel'
import { handleOrbitKey, orbitCanvasProps } from './orbitKeyboard'
import { ReleasingDeck } from './releasingDeck'
import { OverviewCellHoverTooltip, TranscriptHoverTooltip } from './viewerHoverTooltips'
import { volumePick, type VolumeOverlay, type VolumePick } from './volumeOverlayPicking'
import { noWebgl2Notice, useDeckWebgl2 } from './useDeckDeviceLoss'
import {
  orbitCameraLink,
  orbitCameraOf,
  orbitViewStateOf,
  type OrbitCamera,
} from './orbitCamera'
import { Button, FitIcon, IconButton, Segmented, Select, Slider } from './ui'
import { useEscapeHiddenTip } from './ui/useEscapeHidesTip'
import {
  DEFAULT_VOLUME_RENDER_MODE,
  fittedVolumeViewState,
  volumeLayerStatus,
  volumePlaneStrideLabel,
  volumeSceneExtent,
  volumeSpacingNote,
  volumeStatus,
  volumeVoxelsText,
  type VolumeViewerLayer,
} from './volumeViewerModel'
import { VolumeViewerHint } from './VolumeViewerHint'
import type {
  ScreenshotCoverSource,
  ScreenshotRunner,
} from '../features/screenshot/screenshotRunner'

// The z-stack drawn in 3D (plan: 3D view), over the 2D view, which stays
// mounted underneath so leaving 3D returns to the same place. A screenshot
// draws it in the 2D view's place.

export interface VolumeViewerProps {
  // The level read, or null when no level fits.
  readonly level: ImagePyramidVolumeLevel | null
  readonly levelCount: number
  // The plane strides the stack can be read at, every plane first, and the
  // one read; `Planes` offers them when there is more than one.
  readonly planeStride?: number
  readonly planeStrides?: readonly number[]
  readonly onPlaneStrideChange?: (stride: number) => void
  readonly channels: readonly VolumeLayerChannel[]
  // Channels turned on in the image controls; some may still be loading.
  readonly enabledChannelCount: number
  readonly progress: { readonly planesRead: number; readonly planesTotal: number } | null
  readonly error: string | null
  // The image's opacity as in 2D, 0 to 1; hidden at 0.
  readonly imageOpacity?: number
  // True when the image's level is coarser than it would be alone, because
  // the layers share the 3D view's memory.
  readonly sharesBudget?: boolean
  // Custom image layers' z-stacks, drawn with the image, each placed by its
  // own scale and offset and with its own colours, contrast and opacity.
  readonly layers?: readonly VolumeViewerLayer[]
  // The cells and transcripts drawn with the volume; null or left out draws
  // none.
  readonly overlay?: VolumeOverlay | null
  // Takes screenshots of the views (plan 27): the 3D view connects its own.
  readonly screenshot?: ScreenshotRunner | null
  // The camera it opens with, null for the fitted view, and where it tells
  // of the camera once the view rests: null again after Fit (imageCamera=,
  // plan 9).
  readonly initialCamera?: OrbitCamera | null
  readonly onCameraChange?: (camera: OrbitCamera | null) => void
  // The `Rendering` it opens with, and where it tells of another
  // (imageRendering=).
  readonly initialRenderMode?: VolumeRenderMode
  readonly onRenderModeChange?: (mode: VolumeRenderMode) => void
  readonly onClose: () => void
}

const NO_LAYERS: readonly VolumeViewerLayer[] = []
const EVERY_PLANE: readonly number[] = [1]
interface VolumeHover {
  readonly pick: VolumePick
  readonly x: number
  readonly y: number
  // The picked layer and object, which Escape hides the tip for.
  readonly key: string
}

const VOLUME_VIEW = new OrbitView({ id: 'volume', orbitAxis: 'Y', fovy: 50 })
const DEFAULT_SIZE = { width: 800, height: 600 }
// @deck.gl/react redraws every layer after each render of <DeckGL>, even when
// its props are unchanged, and a redraw marches rays through the volume. Skip
// those renders, so a hover tooltip does not redraw it on each pointer move.
const MemoDeckGL = memo(DeckGL) as typeof DeckGL
// The camera is told once it has rested this long, as the stack's is.
const CAMERA_REPORT_DELAY_MS = 180
// A cell or transcript is a few pixels across: pick what is near the pointer.
const PICKING_RADIUS_PIXELS = 6
const DETAIL_HINTS = ['Click a cell or transcript for its details']
// Depth scale slider: powers of two from a quarter to 16 times.
const MIN_DEPTH_SCALE_LOG2 = -2
const MAX_DEPTH_SCALE_LOG2 = 4
const RENDER_MODE_OPTIONS = [
  {
    value: 'mip',
    label: 'Max intensity',
    title: 'Show the brightest value along each line of sight',
  },
  {
    value: 'translucent',
    label: 'Translucent',
    title: 'Show bright structures as translucent, nearer ones in front',
  },
] as const

export function VolumeViewer({
  level,
  levelCount,
  planeStride = 1,
  planeStrides = EVERY_PLANE,
  onPlaneStrideChange,
  channels,
  enabledChannelCount,
  progress,
  error,
  imageOpacity = 1,
  sharesBudget = false,
  layers: layerVolumes = NO_LAYERS,
  overlay = null,
  screenshot = null,
  initialCamera = null,
  onCameraChange,
  initialRenderMode = DEFAULT_VOLUME_RENDER_MODE,
  onRenderModeChange,
  onClose,
}: VolumeViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{
    readonly width: number
    readonly height: number
  } | null>(null)
  const [renderMode, setRenderMode] = useState<VolumeRenderMode>(initialRenderMode)
  const changeRenderMode = useCallback(
    (mode: VolumeRenderMode) => {
      setRenderMode(mode)
      onRenderModeChange?.(mode)
    },
    [onRenderModeChange],
  )
  const [depthScaleLog2, setDepthScaleLog2] = useState(0)
  const [densityPercent, setDensityPercent] = useState(50)
  const [viewState, setViewState] = useState<OrbitViewState | null>(() =>
    initialCamera === null ? null : orbitViewStateOf(initialCamera),
  )
  // The camera the link keeps, once the view rests and only when it changes.
  const camera = useMemo(
    () => (viewState === null ? null : orbitCameraOf(viewState)),
    [viewState],
  )
  const reportedCameraRef = useRef(
    initialCamera === null ? null : orbitCameraLink(initialCamera),
  )
  useEffect(() => {
    if (onCameraChange === undefined) return

    const key = camera === null ? null : orbitCameraLink(camera)
    if (key === reportedCameraRef.current) return

    const timer = setTimeout(() => {
      reportedCameraRef.current = key
      onCameraChange(camera)
    }, CAMERA_REPORT_DELAY_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [camera, onCameraChange])
  // The canvas host is the Tab stop and hands keys to deck.gl's root, which
  // leaves the tab order (orbitKeyboard.ts).
  const canvasHostRef = useRef<HTMLDivElement>(null)
  const keysId = useId()
  const handleDeckLoad = useCallback(() => {
    removeDeckFromTabOrder(canvasHostRef.current)
  }, [])
  const webgl2 = useDeckWebgl2()
  const depthScale = 2 ** depthScaleLog2
  const extent = useMemo(
    () => (level === null ? null : volumeExtent(level, depthScale)),
    [depthScale, level],
  )
  // The layers' volumes that are drawn, each with its box: its own extent,
  // placed against the image's, whose centre is the origin. `Depth` stretches
  // the offsets along z with the boxes.
  const drawnLayers = useMemo(
    () =>
      layerVolumes.flatMap((layer) =>
        layer.level === null || layer.channels.length === 0 || layer.opacity <= 0
          ? []
          : [
              {
                layer,
                extent: volumeExtent(layer.level, depthScale),
                offset: [
                  layer.offset[0],
                  layer.offset[1],
                  layer.offset[2] * depthScale,
                ] as const,
              },
            ],
      ),
    [depthScale, layerVolumes],
  )
  const sceneExtent = useMemo(
    () => volumeSceneExtent(extent ?? [1, 1, 1], drawnLayers),
    [drawnLayers, extent],
  )
  // The same object while nothing moves, so a screenshot knows when it last
  // moved.
  const shownViewState = useMemo(
    () => viewState ?? fittedVolumeViewState(sceneExtent, size ?? DEFAULT_SIZE),
    [sceneExtent, size, viewState],
  )
  const lookAlong = (name: OrbitAxisName) => {
    setViewState(viewAlongAxis(shownViewState, name))
  }
  // New layers each call: the screen's, and a screenshot's own. The cells and
  // transcripts are drawn after the volumes, in the dataset image's frame.
  const createLayers = useCallback(() => {
    const showImage = extent !== null && channels.length > 0 && imageOpacity > 0
    // Several volumes are added to each other; one is drawn as it always was.
    const parameters =
      (showImage ? 1 : 0) + drawnLayers.length > 1
        ? { parameters: ADDED_VOLUME_PARAMETERS }
        : {}

    return [
      ...(showImage
        ? [
            new VolumeLayer({
              id: 'volume',
              channels,
              extent,
              renderMode,
              density: densityPercent / 100,
              opacity: imageOpacity,
              ...parameters,
            }),
          ]
        : []),
      ...drawnLayers.map(
        ({ layer, extent: layerExtent, offset }) =>
          new VolumeLayer({
            id: `volume:${layer.id}`,
            channels: layer.channels,
            extent: layerExtent,
            offset,
            renderMode,
            density: densityPercent / 100,
            opacity: layer.opacity,
            ...parameters,
          }),
      ),
      ...(overlay === null ? [] : volumeOverlayLayers(overlay.layers, depthScale)),
    ]
  }, [
    channels,
    densityPercent,
    depthScale,
    drawnLayers,
    extent,
    imageOpacity,
    overlay,
    renderMode,
  ])
  const layers = useMemo(() => createLayers(), [createLayers])
  const [hover, setHover] = useState<VolumeHover | null>(null)
  const interaction = overlay?.interaction
  // Hovering a transcript tells the Transcripts section as the 2D view does,
  // tooltips or not; one tooltip at a time.
  const handleHover = useCallback(
    (info: PickingInfo) => {
      const pick = overlay === null ? null : volumePick(info, overlay)

      interaction?.onTranscriptHover?.(
        pick?.kind === 'transcript'
          ? { transcript: pick.transcript, screen: { x: info.x, y: info.y } }
          : null,
      )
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
    [interaction, overlay],
  )
  const hoverHidden = useEscapeHiddenTip(hover?.key ?? null)
  // A click opens the card the 2D view opens for the same cell or transcript.
  const handleClick = useCallback(
    (info: PickingInfo) => {
      const pick = overlay === null ? null : volumePick(info, overlay)

      if (pick?.kind === 'cell') {
        interaction?.onCellClick?.(pick.cell)
      } else if (pick?.kind === 'transcript') {
        interaction?.onTranscriptClick?.({
          transcript: pick.transcript,
          screen: { x: info.x, y: info.y },
        })
      }
    },
    [interaction, overlay],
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
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
      }
    })

    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])

  const status = volumeStatus({
    level,
    levelCount,
    channels,
    enabledChannelCount,
    progress,
    sharesBudget,
  })
  const spacingNote = volumeSpacingNote(level)
  const layerNotes = layerVolumes.flatMap((layer) => {
    const note = volumeLayerStatus(layer)
    const spacing =
      layer.enabledChannelCount === 0 || layer.leftOut !== null
        ? null
        : volumeSpacingNote(layer.level, layer.label)

    return [
      ...(note === null ? [] : [{ id: layer.id, text: note }]),
      ...(spacing === null ? [] : [{ id: `${layer.id}:spacing`, text: spacing }]),
    ]
  })
  // Screenshots draw the volume as it is when one is taken. The runner never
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
      const mode = RENDER_MODE_OPTIONS.find((option) => option.value === renderMode)

      return {
        orbit: { view: VOLUME_VIEW, viewState: shownViewState },
        viewport: { width: placed.width, height: placed.height },
        origin: { x: placed.left, y: placed.top },
        layers: createLayers,
        overlays: { scaleBar: null, axes: null, legend: [], selections: [] },
        label: '3D view',
        description: [
          '3D view of the z-stack',
          ...(level === null
            ? []
            : [`${volumeVoxelsText(level)} (level ${(level.level + 1).toString()})`]),
          ...(drawnLayers.length === 0
            ? []
            : [
                `with ${drawnLayers.length.toString()} custom ${drawnLayers.length === 1 ? 'layer' : 'layers'}`,
              ]),
          (mode?.label ?? renderMode).toLowerCase(),
          `depth ${formatDepthScale(depthScale)}`,
          ...drawnPointsText(overlay),
        ].join(', '),
        loading: [progress, ...layerVolumes.map((layer) => layer.progress)].some(
          (reading) => reading !== null && reading.planesRead < reading.planesTotal,
        ),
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
      className="volume-viewer"
      aria-label="3D view"
      ref={containerRef}
      onPointerLeave={() => {
        interaction?.onTranscriptHover?.(null)
        setHover(null)
      }}
    >
      <div
        className="volume-viewer-canvas"
        ref={canvasHostRef}
        {...orbitCanvasProps('3D view canvas area', keysId)}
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
          views={VOLUME_VIEW}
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
      <div className="volume-viewer-toolbar" role="group" aria-label="3D view settings">
        <Segmented
          title="How the volume is drawn"
          label="Rendering"
          value={renderMode}
          options={RENDER_MODE_OPTIONS}
          onChange={changeRenderMode}
        />
        <Slider
          className="volume-viewer-depth"
          title="Stretch or flatten the volume along z"
          label="Depth"
          min={MIN_DEPTH_SCALE_LOG2}
          max={MAX_DEPTH_SCALE_LOG2}
          step={0.25}
          value={depthScaleLog2}
          formatValue={(value) => formatDepthScale(2 ** value)}
          onChange={setDepthScaleLog2}
        />
        {renderMode === 'translucent' ? (
          <Slider
            title="How much bright structures hide what is behind them"
            label="Opacity"
            min={0}
            max={100}
            step={5}
            value={densityPercent}
            formatValue={(value) => `${value.toString()}%`}
            onChange={setDensityPercent}
          />
        ) : null}
        {planeStrides.length > 1 && onPlaneStrideChange !== undefined ? (
          <Select
            className="volume-viewer-planes"
            title="Read every plane, or every few: the file has no smaller copies, so each plane is read whole, and fewer planes read faster"
            label="Planes"
            value={planeStride.toString()}
            options={planeStrides.map((stride) => ({
              value: stride.toString(),
              label: volumePlaneStrideLabel(stride),
            }))}
            onChange={(value) => {
              onPlaneStrideChange(Number(value))
            }}
          />
        ) : null}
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
        {status === null ? null : (
          <p className="viewport-message" aria-live="polite">
            {status}
          </p>
        )}
        {spacingNote === null ? null : <p className="viewport-message">{spacingNote}</p>}
        {layerNotes.map((note) => (
          <p className="viewport-message" key={note.id} aria-live="polite">
            {note.text}
          </p>
        ))}
        {error === null ? null : (
          <p className="viewport-message viewport-message-error" aria-live="assertive">
            {error}
          </p>
        )}
        {layerVolumes.map((layer) =>
          layer.error === null ? null : (
            <p
              className="viewport-message viewport-message-error"
              key={layer.id}
              aria-live="assertive"
            >
              {layer.error}
            </p>
          ),
        )}
        {webgl2.unavailable ? (
          <p className="viewport-message viewport-message-error" role="status">
            {noWebgl2Notice('The volume')}
          </p>
        ) : null}
        {overlay?.notes.map((note) => (
          <p className="viewport-message" key={note}>
            {note}
          </p>
        ))}
      </div>
      {hover === null ||
      hoverHidden ||
      interaction === undefined ||
      !interaction.hoverTooltips ? null : (
        <VolumeHoverTooltip hover={hover} interaction={interaction} />
      )}
      <VolumeViewerHint
        keysId={keysId}
        {...(overlay === null ? {} : { pointerHints: DETAIL_HINTS })}
      />
    </section>
  )
}

// The tooltip the 2D view shows for the same cell or transcript.
function VolumeHoverTooltip({
  hover,
  interaction,
}: {
  readonly hover: VolumeHover
  readonly interaction: NonNullable<VolumeOverlay['interaction']>
}) {
  const screen = { x: hover.x, y: hover.y }

  if (hover.pick.kind === 'transcript') {
    return (
      <TranscriptHoverTooltip
        detail={{ transcript: hover.pick.transcript, screen }}
        unitLabel={interaction.unitLabel}
      />
    )
  }

  const annotationLabels = interaction.annotationLabels(hover.pick.cell.id)

  return (
    <OverviewCellHoverTooltip
      detail={{
        cell: interaction.styledCell(hover.pick.cell),
        ...(annotationLabels === undefined ? {} : { annotationLabels }),
        screen,
      }}
      sourceLabel={interaction.sourceLabel}
      unitLabel={interaction.unitLabel}
    />
  )
}

// The cells and transcripts a screenshot's description counts, if any.
function drawnPointsText(overlay: VolumeOverlay | null): readonly string[] {
  const cells = overlay?.layers.cells?.length ?? 0
  const transcripts = overlay?.layers.transcripts?.length ?? 0

  return [
    ...(cells > 0
      ? [`${cells.toLocaleString('en')} ${cells === 1 ? 'cell' : 'cells'}`]
      : []),
    ...(transcripts > 0
      ? [
          `${transcripts.toLocaleString('en')} ${transcripts === 1 ? 'transcript' : 'transcripts'}`,
        ]
      : []),
  ]
}

function formatDepthScale(scale: number): string {
  return `×${Number(scale.toFixed(2)).toString()}`
}
