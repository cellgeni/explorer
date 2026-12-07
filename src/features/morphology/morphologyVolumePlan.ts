import type { ImagePyramidVolume, ImagePyramidVolumeLevel } from '../../data/imagePyramid'
import {
  MAX_VOLUME_CHANNELS,
  planVolumeLevels,
  volumeOffset,
  volumePlaneStrideChoices,
  type VolumeLeftOut,
} from '../../data/imageVolume'
import type { MorphologyImage, MorphologyImageChannel } from '../../data/morphologyImage'
import type { MorphologyChannelSetting } from './morphologyChannels'

// What the 3D view draws: the dataset image's z-stack and those of the custom
// image layers, each as volumes of its own channels. They share one memory
// budget, so their levels are planned together (planVolumeLevels), and each
// layer is placed against the dataset image as the 2D view places it.

// The dataset image's id among the volume sources; a custom layer's is its
// own.
export const IMAGE_VOLUME_ID = 'image'

// How the 3D view reads an image's channels as volumes.
export interface MorphologyVolumeReader {
  // The levels it reads, finest first.
  readonly levels: readonly ImagePyramidVolumeLevel[]
  // The plane strides it can read at, every plane first; just 1 for a stack
  // whose loader reads every plane.
  readonly planeStrides: readonly number[]
  // The channel at every plane of a level, or every so many (the levels').
  readonly load: (
    channel: MorphologyImageChannel,
    level: number,
    signal?: AbortSignal,
    onProgress?: (planesRead: number) => void,
  ) => Promise<ImagePyramidVolume>
}

// An OME-Zarr z-stack's channel loaders read the stack themselves; a TIFF
// z-stack's planes are read one IFD at a time (`MorphologyImage.volume`).
// Null for an image that is not a z-stack the 3D view can read. An image
// whose loader has `volumePlaneStrides` is read at every `planeStride`th
// plane; others read every plane whatever it is.
export function morphologyVolumeReader(
  image: MorphologyImage | null,
  planeStride = 1,
): MorphologyVolumeReader | null {
  if (image === null) {
    return null
  }

  // Once per stack and stride, so that the levels (and the level chosen)
  // keep their identity while the channel settings change, and across the z
  // planes the 2D controls open, which are other images of the same loader.
  const key = image.volume ?? image.loader
  const stride = image.loader.volumePlaneStrides === true ? planeStride : 1
  let byStride = readers.get(key)

  if (byStride === undefined) {
    byStride = new Map()
    readers.set(key, byStride)
  }

  let reader = byStride.get(stride)

  if (reader === undefined) {
    reader = createReader(image, stride)
    byStride.set(stride, reader)
  }

  return reader
}

const readers = new WeakMap<object, Map<number, MorphologyVolumeReader | null>>()

const EVERY_PLANE = [1] as const

function createReader(
  image: MorphologyImage,
  planeStride: number,
): MorphologyVolumeReader | null {
  const { volume, loader } = image
  const levelsAt = (stride: number) =>
    volume !== undefined
      ? volume.levels(stride)
      : loader.loadVolume === undefined
        ? []
        : (loader.volumeLevels?.(stride) ?? [])
  const levels = levelsAt(planeStride)
  const planeDepth = planeStride === 1 ? levels[0]?.depth : levelsAt(1)[0]?.depth

  return levels.length === 0
    ? null
    : {
        levels,
        planeStrides:
          loader.volumePlaneStrides === true && planeDepth !== undefined
            ? volumePlaneStrideChoices(planeDepth)
            : EVERY_PLANE,
        load: (channel, level, signal, onProgress) =>
          volume !== undefined
            ? volume.loadChannel(
                channel.info.index,
                level,
                signal,
                onProgress,
                planeStride,
              )
            : (channel.loader.loadVolume?.(level, signal, onProgress, planeStride) ??
              Promise.reject(new Error(`${channel.info.name} cannot be read in 3D.`))),
      }
}

// One image the 3D view may draw: the dataset image or a custom layer.
export interface MorphologyVolumeInput {
  readonly id: string
  // What the status calls it: a custom layer's file name.
  readonly label: string
  readonly image: MorphologyImage
  // Its channels, with the ids the channel settings use. A custom layer's
  // are its image's, in order, with ids of its own.
  readonly channels: readonly MorphologyImageChannel[]
}

export interface PlannedMorphologyVolume {
  readonly id: string
  readonly label: string
  readonly image: MorphologyImage
  readonly reader: MorphologyVolumeReader | null
  // The levels it can be read at, finest first.
  readonly levels: readonly ImagePyramidVolumeLevel[]
  // The plane strides it can be read at (see MorphologyVolumeReader), and the
  // one it is read at.
  readonly planeStrides: readonly number[]
  readonly planeStride: number
  // The channels turned on in the image controls, in channel order, and the
  // first MAX_VOLUME_CHANNELS of them, which are drawn.
  readonly enabledChannels: readonly MorphologyImageChannel[]
  readonly drawnChannels: readonly MorphologyImageChannel[]
  // The level to read, or null when none fits or the layer is left out.
  readonly level: ImagePyramidVolumeLevel | null
  // True when `level` is coarser than it would be with the memory to itself.
  readonly sharesBudget: boolean
  readonly leftOut: VolumeLeftOut | null
  // The image, level and time point the volumes read belong to; null when
  // nothing is read.
  readonly sourceKey: string | null
  // A layer's centre against the dataset image's in the 3D view's world;
  // zero for the image itself, and for a layer that is not drawn.
  readonly offset: readonly [number, number, number]
}

const NO_OFFSET = [0, 0, 0] as const

// Plans the volumes of the dataset image (first) and the layers, in priority
// order. A layer is read only when it is a z-stack, has a channel turned on,
// can be placed against the dataset image, and the dataset image itself can
// be drawn. The dataset image is read at `planeStride` when its reader takes
// it (layers at every plane), and the levels are planned for the planes read.
export function planMorphologyVolumes(
  inputs: readonly MorphologyVolumeInput[],
  settings: readonly MorphologyChannelSetting[],
  planeStride = 1,
): readonly PlannedMorphologyVolume[] {
  const enabledIds = new Set(
    settings.filter((setting) => setting.enabled).map((setting) => setting.id),
  )
  const imagePlaced = isPlaced(inputs[0]?.image)
  const prepared = inputs.map((input, index) => {
    const everyPlane = morphologyVolumeReader(input.image)
    // A stride the stack is too shallow for reads every plane.
    const reader =
      index === 0 && (everyPlane?.planeStrides.includes(planeStride) ?? false)
        ? morphologyVolumeReader(input.image, planeStride)
        : everyPlane
    const enabledChannels = input.channels.filter((channel) =>
      enabledIds.has(channel.info.id),
    )
    const leftOut: VolumeLeftOut | null =
      index === 0
        ? null
        : reader === null
          ? 'not-stack'
          : imagePlaced && isPlaced(input.image)
            ? null
            : 'placement'

    return {
      input,
      reader,
      enabledChannels,
      leftOut,
      // A layer with no channel on is not read, and takes no memory.
      planned: index === 0 || (leftOut === null && enabledChannels.length > 0),
    }
  })
  const planned = planVolumeLevels(
    prepared
      .filter((source) => source.planned)
      .map((source) => ({
        levels: source.reader?.levels ?? [],
        channelCount: Math.min(source.enabledChannels.length, MAX_VOLUME_CHANNELS),
      })),
  )
  const imageLevel = planned[0]?.level ?? null
  let plannedIndex = 0

  return prepared.map((source, index): PlannedMorphologyVolume => {
    const { input, reader, enabledChannels } = source
    const choice = source.planned ? planned[plannedIndex++] : undefined
    // Layers wait for an image that can be drawn.
    const waits = index > 0 && imageLevel === null
    const level = waits ? null : (choice?.level ?? null)
    const aloneLevel = choice?.aloneLevel ?? null

    return {
      id: input.id,
      label: input.label,
      image: input.image,
      reader,
      levels: reader?.levels ?? [],
      planeStrides: reader?.planeStrides ?? EVERY_PLANE,
      planeStride: reader?.levels[0]?.planeStride ?? 1,
      enabledChannels,
      drawnChannels: enabledChannels.slice(0, MAX_VOLUME_CHANNELS),
      level,
      sharesBudget:
        level !== null && aloneLevel !== null && level.level > aloneLevel.level,
      leftOut: source.leftOut ?? (waits ? null : (choice?.leftOut ?? null)),
      sourceKey:
        level === null
          ? null
          : volumeSourceKey(
              input.image.url,
              level,
              input.image.timeSeries?.timePoint,
              input.image.positions?.position,
            ),
      offset:
        index === 0 || level === null || imageLevel === null
          ? NO_OFFSET
          : volumeOffset(
              { level, origin: frameOrigin(input.image) },
              { level: imageLevel, origin: frameOrigin(inputs[0]?.image ?? input.image) },
            ),
    }
  })
}

// An image drawn as it is stored, not flipped or swapped in the dataset.
function isPlaced(image: MorphologyImage | undefined): boolean {
  return image?.loader.placement === undefined
}

// The image's top-left corner in the dataset, where 2D draws its first tile.
function frameOrigin(image: MorphologyImage): { x: number; y: number } {
  const bounds = image.loader.tileBounds(0, 0, 0)
  return { x: bounds.minX, y: bounds.minY }
}

// The image root and position (a CZI's scene, an ND2's stage position, a
// BigDataViewer view, a LIF tile), level, plane stride and time point. A
// plane loader's URL names its z plane, which the volume covers, and its
// position, which it does not. `image=` names which of a file's images it is
// (a LIF series, a BigDataViewer image), so it stays.
function volumeSourceKey(
  url: string,
  level: ImagePyramidVolumeLevel,
  timePoint: number | undefined,
  position: number | undefined,
) {
  const hashIndex = url.indexOf('#')
  const root = hashIndex < 0 ? url : url.slice(0, hashIndex)
  const imageIndex =
    hashIndex < 0 ? null : new URLSearchParams(url.slice(hashIndex + 1)).get('image')
  const hash = [
    ...(imageIndex === null ? [] : [`image=${imageIndex}`]),
    ...(position === undefined ? [] : [`p=${position.toString()}`]),
  ].join('&')
  const image = hash === '' ? root : `${root}#${hash}`
  const stride = level.planeStride ?? 1

  return `${image}\n${level.level.toString()}\n${stride.toString()}\n${timePoint?.toString() ?? ''}`
}

// The key without its time point: the volumes of the same image, level and
// plane stride at another time point are held while this one's are read.
export function volumeImageKey(key: string): string {
  return key.slice(0, key.lastIndexOf('\n'))
}
