import type { OrbitViewState } from '@deck.gl/core'
import type { ImagePyramidVolumeLevel } from '../data/imagePyramid'
import { MAX_VOLUME_CHANNELS, type VolumeLeftOut } from '../data/imageVolume'
import type { VolumeLayerChannel, VolumeRenderMode } from '../rendering/volumeLayer'

// The 3D view's `Rendering` unless a link, manifest or collection names one
// (imageRendering=).
export const DEFAULT_VOLUME_RENDER_MODE: VolumeRenderMode = 'mip'

export function parseVolumeRenderMode(
  value: string | undefined,
): VolumeRenderMode | undefined {
  return value === 'mip' || value === 'translucent' ? value : undefined
}

// Tilted, so that the first view shows depth.
const INITIAL_ROTATION_X = 30
const INITIAL_ROTATION_ORBIT = -30

// Looking at the centre of the volume, zoomed so that it fits at any angle.
export function fittedVolumeViewState(
  extent: readonly [number, number, number],
  size: { readonly width: number; readonly height: number },
): OrbitViewState {
  const diameter = Math.hypot(...extent) || 1
  const pixels = Math.max(1, Math.min(size.width, size.height)) * 0.9

  return {
    target: [0, 0, 0],
    rotationX: INITIAL_ROTATION_X,
    rotationOrbit: INITIAL_ROTATION_ORBIT,
    zoom: Math.log2(pixels / diameter),
  }
}

// A custom image layer's volume, drawn with the dataset image's.
export interface VolumeViewerLayer {
  readonly id: string
  // The layer's file name, which its status lines start with.
  readonly label: string
  // The level read, or null when none is.
  readonly level: ImagePyramidVolumeLevel | null
  readonly levelCount: number
  readonly channels: readonly VolumeLayerChannel[]
  readonly enabledChannelCount: number
  readonly progress: { readonly planesRead: number; readonly planesTotal: number } | null
  readonly error: string | null
  // True when the level is coarser than the layer would get alone.
  readonly sharesBudget: boolean
  readonly leftOut: VolumeLeftOut | null
  // The volume's centre against the dataset image's, before `Depth`.
  readonly offset: readonly [number, number, number]
  // The layer's opacity as in 2D, 0 to 1.
  readonly opacity: number
}

// The box, centred on the origin, that holds every volume at any depth: the
// dataset image's `extent` and each layer's, placed by its `offset`. The view
// fits it so that nothing falls outside at any angle.
export function volumeSceneExtent(
  extent: readonly [number, number, number],
  boxes: readonly {
    readonly extent: readonly [number, number, number]
    readonly offset: readonly [number, number, number]
  }[],
): readonly [number, number, number] {
  const reach = (axis: 0 | 1 | 2) =>
    boxes.reduce(
      (most, box) => Math.max(most, Math.abs(box.offset[axis]) + box.extent[axis] / 2),
      extent[axis] / 2,
    )

  return [2 * reach(0), 2 * reach(1), 2 * reach(2)]
}

// What the 3D view says under the volume: its resolution, how much is read,
// or why nothing is drawn; and which channels it draws when more are on than
// it can draw.
export function volumeStatus({
  level,
  levelCount,
  channels,
  enabledChannelCount,
  progress,
  sharesBudget = false,
}: {
  readonly level: ImagePyramidVolumeLevel | null
  readonly levelCount: number
  // Channels read so far, and those turned on in the image controls, which
  // may be more than the 3D view draws.
  readonly channels: readonly unknown[]
  readonly enabledChannelCount: number
  readonly progress: { readonly planesRead: number; readonly planesTotal: number } | null
  // The level is coarser than the image would get alone, because layers
  // share the 3D view's memory.
  readonly sharesBudget?: boolean
}): string | null {
  if (level === null) {
    return 'This image is too large to show in 3D.'
  }

  if (enabledChannelCount === 0) {
    return 'Turn on a channel to show it in 3D.'
  }

  const sentences = [
    volumeReadStatus(level, levelCount, channels, progress),
    ...(enabledChannelCount > MAX_VOLUME_CHANNELS
      ? [
          `Showing the first ${MAX_VOLUME_CHANNELS.toString()} of ${enabledChannelCount.toLocaleString()} enabled channels`,
        ]
      : []),
    ...(sharesBudget ? [SHARED_BUDGET_NOTE] : []),
  ].filter((sentence) => sentence !== null)

  return sentences.length === 0 ? null : sentences.join('. ')
}

const SHARED_BUDGET_NOTE =
  'Coarser than it would be alone, as the volumes share the 3D view’s memory'

// What the 3D view says about a custom layer's volume: its level and how much
// is read, or why it is left out. Nothing for a layer with no channel on, or
// one waiting for the dataset image.
export function volumeLayerStatus(layer: VolumeViewerLayer): string | null {
  if (layer.enabledChannelCount === 0) {
    return null
  }

  const { label } = layer

  switch (layer.leftOut) {
    case 'not-stack':
      return `${label} is not a z-stack, so it is left out of the 3D view.`
    case 'placement':
      return `${label} is left out of the 3D view: its axes, or the image’s, are flipped or swapped in the dataset, which volumes are not turned to follow.`
    case 'too-large':
      return `${label} is left out of the 3D view: even its coarsest level is too large.`
    case 'no-room':
      return `${label} is left out of the 3D view: the volumes before it leave no room for its coarsest level.`
    case null:
      break
  }

  if (layer.level === null) {
    return null
  }

  const status = volumeStatus({ ...layer, level: layer.level })
  return status === null ? null : `${label}: ${status}`
}

// Said under the status when the image gives no spacing between its planes,
// so the depth the volume is drawn at is not taken for a measurement.
export function volumeSpacingNote(
  level: Pick<ImagePyramidVolumeLevel, 'voxelSize'> | null,
  label?: string,
): string | null {
  if (level === null || level.voxelSize.z !== undefined) {
    return null
  }

  const note =
    'The image gives no spacing between planes, so each plane is drawn as thick as a pixel is wide.'
  return label === undefined ? note : `${label}: ${note}`
}

// What `Planes` offers: every plane, every 2nd, every 4th…
export function volumePlaneStrideLabel(stride: number): string {
  return stride === 1 ? 'Every plane' : `Every ${ordinal(stride)}`
}

// The voxels of a level, and which planes they come from when not every one.
export function volumeVoxelsText(level: ImagePyramidVolumeLevel): string {
  const voxels = `${level.width.toLocaleString()} × ${level.height.toLocaleString()} × ${level.depth.toLocaleString()} voxels`
  const stride = level.planeStride ?? 1

  return stride === 1 ? voxels : `${voxels} from every ${ordinal(stride)} plane`
}

function ordinal(value: number): string {
  const lastTwo = value % 100
  const suffix =
    lastTwo >= 11 && lastTwo <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][value % 10] ?? 'th')

  return `${value.toLocaleString()}${suffix}`
}

function volumeReadStatus(
  level: ImagePyramidVolumeLevel,
  levelCount: number,
  channels: readonly unknown[],
  progress: { readonly planesRead: number; readonly planesTotal: number } | null,
): string | null {
  const voxels = volumeVoxelsText(level)
  const resolution =
    levelCount > 1
      ? `Level ${(level.level + 1).toString()} of ${levelCount.toString()}, ${voxels}`
      : voxels

  if (progress !== null) {
    return `Reading ${resolution}: ${progress.planesRead.toLocaleString()} of ${progress.planesTotal.toLocaleString()} planes`
  }

  return channels.length === 0 ? null : resolution
}
