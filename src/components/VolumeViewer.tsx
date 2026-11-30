import { OrbitView, type OrbitViewState } from '@deck.gl/core'
import { DeckGL } from '@deck.gl/react'
import {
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
  VolumeLayer,
  type VolumeLayerChannel,
  type VolumeRenderMode,
} from '../rendering/volumeLayer'
import { removeDeckFromTabOrder } from './deckTabOrder'
import { OrbitAxes } from './OrbitAxes'
import { viewAlongAxis, type OrbitAxisName } from './orbitAxesModel'
import { handleOrbitKey, orbitCanvasProps } from './orbitKeyboard'
import { ReleasingDeck } from './releasingDeck'
import { noWebgl2Notice, useDeckWebgl2 } from './useDeckDeviceLoss'
import { Button, FitIcon, IconButton, Segmented, Slider } from './ui'
import {
  fittedVolumeViewState,
  volumeSpacingNote,
  volumeStatus,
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
  readonly channels: readonly VolumeLayerChannel[]
  // Channels turned on in the image controls; some may still be loading.
  readonly enabledChannelCount: number
  readonly progress: { readonly planesRead: number; readonly planesTotal: number } | null
  readonly error: string | null
  // Takes screenshots of the views (plan 27): the 3D view connects its own.
  readonly screenshot?: ScreenshotRunner | null
  readonly onClose: () => void
}

const VOLUME_VIEW = new OrbitView({ id: 'volume', orbitAxis: 'Y', fovy: 50 })
const DEFAULT_SIZE = { width: 800, height: 600 }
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
  channels,
  enabledChannelCount,
  progress,
  error,
  screenshot = null,
  onClose,
}: VolumeViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{
    readonly width: number
    readonly height: number
  } | null>(null)
  const [renderMode, setRenderMode] = useState<VolumeRenderMode>('mip')
  const [depthScaleLog2, setDepthScaleLog2] = useState(0)
  const [densityPercent, setDensityPercent] = useState(50)
  const [viewState, setViewState] = useState<OrbitViewState | null>(null)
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
  // The same object while nothing moves, so a screenshot knows when it last
  // moved.
  const shownViewState = useMemo(
    () => viewState ?? fittedVolumeViewState(extent ?? [1, 1, 1], size ?? DEFAULT_SIZE),
    [extent, size, viewState],
  )
  const lookAlong = (name: OrbitAxisName) => {
    setViewState(viewAlongAxis(shownViewState, name))
  }
  // New layers each call: the screen's, and a screenshot's own.
  const createLayers = useCallback(
    () =>
      extent === null || channels.length === 0
        ? []
        : [
            new VolumeLayer({
              id: 'volume',
              channels,
              extent,
              renderMode,
              density: densityPercent / 100,
            }),
          ],
    [channels, densityPercent, extent, renderMode],
  )
  const layers = useMemo(() => createLayers(), [createLayers])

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
  })
  const spacingNote = volumeSpacingNote(level)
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
            : [
                `${level.width.toString()} × ${level.height.toString()} × ${level.depth.toString()} voxels (level ${(level.level + 1).toString()})`,
              ]),
          (mode?.label ?? renderMode).toLowerCase(),
          `depth ${formatDepthScale(depthScale)}`,
        ].join(', '),
        loading: progress !== null && progress.planesRead < progress.planesTotal,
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
    <section className="volume-viewer" aria-label="3D view" ref={containerRef}>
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
        <DeckGL
          Deck={ReleasingDeck}
          views={VOLUME_VIEW}
          viewState={shownViewState}
          onViewStateChange={({ viewState: next }) => {
            setViewState(next as OrbitViewState)
          }}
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
          onChange={setRenderMode}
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
        {error === null ? null : (
          <p className="viewport-message viewport-message-error" aria-live="assertive">
            {error}
          </p>
        )}
        {webgl2.unavailable ? (
          <p className="viewport-message viewport-message-error" role="status">
            {noWebgl2Notice('The volume')}
          </p>
        ) : null}
      </div>
      <VolumeViewerHint keysId={keysId} />
    </section>
  )
}

function formatDepthScale(scale: number): string {
  return `×${Number(scale.toFixed(2)).toString()}`
}
