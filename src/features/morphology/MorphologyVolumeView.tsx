import { useEffect, useMemo } from 'react'
import { VolumeViewer } from '../../components/VolumeViewer'
import type { OrbitCamera } from '../../components/orbitCamera'
import type { MorphologyImage, MorphologyImageChannel } from '../../data/morphologyImage'
import type { VolumeRenderMode } from '../../rendering/volumeLayer'
import type { ScreenshotRunner } from '../screenshot/screenshotRunner'
import type { CustomMorphologyLayer } from './customMorphologyLayers'
import type { MorphologyChannelSetting } from './morphologyChannels'
import { morphologyImageFrame, type ShownMorphologyFrame } from './morphologyFrame'
import { useMorphologyVolumeWorkflow } from './useMorphologyVolumeWorkflow'
import { useVolumeOverlay } from './useVolumeOverlay'
import type { VolumeOverlaySources } from './volumeOverlaySources'

const NO_LAYERS: readonly CustomMorphologyLayer[] = []

// The dataset image's z-stack in 3D, with the z-stacks of the custom image
// layers. The volumes it reads live as long as it does, and reading them
// re-renders only this view. `shownFrame` learns when the image's time point
// is drawn, for the plane controls (plan 28-D11). Each volume is as opaque as
// 2D draws its channels: `channelOpacities` is by channel id. The cells and
// transcripts it draws with the volumes come from `overlay`, which is what
// the main view holds; they are placed in the dataset image's volume. The
// image's stack is read at every `planeStride`th plane, which `Planes`
// changes.
export function MorphologyVolumeView({
  image,
  settings,
  layers = NO_LAYERS,
  channelOpacities,
  shownFrame,
  overlay,
  planeStride = 1,
  onPlaneStrideChange,
  camera = null,
  onCameraChange,
  renderMode,
  onRenderModeChange,
  screenshot = null,
  onClose,
}: {
  readonly image: MorphologyImage | null
  readonly settings: readonly MorphologyChannelSetting[]
  readonly layers?: readonly CustomMorphologyLayer[]
  readonly channelOpacities?: ReadonlyMap<string, number>
  readonly shownFrame: ShownMorphologyFrame
  readonly overlay: VolumeOverlaySources
  readonly planeStride?: number
  readonly onPlaneStrideChange?: (stride: number) => void
  // The camera it opens with, and where it tells of a new one (imageCamera=).
  readonly camera?: OrbitCamera | null
  readonly onCameraChange?: (camera: OrbitCamera | null) => void
  // The Rendering it opens with, and where it tells of another
  // (imageRendering=).
  readonly renderMode?: VolumeRenderMode
  readonly onRenderModeChange?: (mode: VolumeRenderMode) => void
  // Takes screenshots of the views (plan 27).
  readonly screenshot?: ScreenshotRunner | null
  readonly onClose: () => void
}) {
  const volume = useMorphologyVolumeWorkflow({ image, settings, layers, planeStride })
  const frame = useMemo(() => morphologyImageFrame(image), [image])
  const volumeOverlay = useVolumeOverlay({ image, level: volume.level, sources: overlay })

  useEffect(() => {
    if (volume.frameShown && frame !== undefined) {
      shownFrame.show(frame)
    }
  }, [frame, shownFrame, volume.frameShown])

  // Each volume is as opaque as 2D draws its first channel.
  const imageOpacity = useMemo(
    () => opacityOf(image?.channelLoaders ?? [], channelOpacities),
    [channelOpacities, image],
  )
  const viewerLayers = useMemo(
    () =>
      volume.layers.map((layer) => ({
        ...layer,
        opacity: opacityOf(
          layers.find((candidate) => candidate.id === layer.id)?.channels ?? [],
          channelOpacities,
        ),
      })),
    [channelOpacities, layers, volume.layers],
  )

  return (
    <VolumeViewer
      level={volume.level}
      levelCount={volume.levelCount}
      planeStride={volume.planeStride}
      planeStrides={volume.planeStrides}
      {...(onPlaneStrideChange === undefined ? {} : { onPlaneStrideChange })}
      channels={volume.channels}
      enabledChannelCount={volume.enabledChannelCount}
      progress={volume.progress}
      error={volume.error}
      imageOpacity={imageOpacity}
      sharesBudget={volume.sharesBudget}
      layers={viewerLayers}
      overlay={volumeOverlay}
      initialCamera={camera}
      {...(onCameraChange === undefined ? {} : { onCameraChange })}
      {...(renderMode === undefined ? {} : { initialRenderMode: renderMode })}
      {...(onRenderModeChange === undefined ? {} : { onRenderModeChange })}
      screenshot={screenshot}
      onClose={onClose}
    />
  )
}

// The opacity 2D draws the first of these channels at, else fully opaque.
function opacityOf(
  channels: readonly MorphologyImageChannel[],
  opacities: ReadonlyMap<string, number> | undefined,
): number {
  const first = channels[0]
  return first === undefined ? 1 : (opacities?.get(first.info.id) ?? 1)
}
