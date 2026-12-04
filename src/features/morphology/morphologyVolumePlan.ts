import type { ImagePyramidVolume, ImagePyramidVolumeLevel } from '../../data/imagePyramid'
import {
  MAX_VOLUME_CHANNELS,
  planVolumeLevels,
  volumeOffset,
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
  // The channel at every plane of a level.
  readonly load: (
    channel: MorphologyImageChannel,
    level: number,
    signal?: AbortSignal,
    onProgress?: (planesRead: number) => void,
  ) => Promise<ImagePyramidVolume>
}

// An OME-Zarr z-stack's channel loaders read the stack themselves; a TIFF
// z-stack's planes are read one IFD at a time (`MorphologyImage.volume`).
// Null for an image that is not a z-stack the 3D view can read.
export function morphologyVolumeReader(
  image: MorphologyImage | null,
): MorphologyVolumeReader | null {
  if (image === null) {
    return null
  }

  // Once per stack, so that the levels (and the level chosen) keep their
  // identity while the channel settings change, and across the z planes the
  // 2D controls open, which are other images of the same loader.
  const key = image.volume ?? image.loader
  let reader = readers.get(key)

  if (reader === undefined) {
    reader = createReader(image)
    readers.set(key, reader)
  }

  return reader
}

const readers = new WeakMap<object, MorphologyVolumeReader | null>()

function createReader(image: MorphologyImage): MorphologyVolumeReader | null {
  const { volume } = image

  if (volume !== undefined) {
    return {
      levels: volume.levels,
      load: (channel, level, signal, onProgress) =>
        volume.loadChannel(channel.info.index, level, signal, onProgress),
    }
  }

  const levels =
    image.loader.loadVolume === undefined ? [] : (image.loader.volumeLevels?.() ?? [])

  return levels.length === 0
    ? null
    : {
        levels,
        load: (channel, level, signal, onProgress) =>
          channel.loader.loadVolume?.(level, signal, onProgress) ??
          Promise.reject(new Error(`${channel.info.name} cannot be read in 3D.`)),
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
// be drawn.
export function planMorphologyVolumes(
  inputs: readonly MorphologyVolumeInput[],
  settings: readonly MorphologyChannelSetting[],
): readonly PlannedMorphologyVolume[] {
  const enabledIds = new Set(
    settings.filter((setting) => setting.enabled).map((setting) => setting.id),
  )
  const imagePlaced = isPlaced(inputs[0]?.image)
  const prepared = inputs.map((input, index) => {
    const reader = morphologyVolumeReader(input.image)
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
              level.level,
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
// BigDataViewer view), level and time point. A plane loader's URL names its
// z plane, which the volume covers, and its position, which it does not.
function volumeSourceKey(
  url: string,
  level: number,
  timePoint: number | undefined,
  position: number | undefined,
) {
  const hashIndex = url.indexOf('#')
  const root = hashIndex < 0 ? url : url.slice(0, hashIndex)
  const image = position === undefined ? root : `${root}#p=${position.toString()}`

  return `${image}\n${level.toString()}\n${timePoint?.toString() ?? ''}`
}

// The key without its time point: the volumes of the same image and level at
// another time point are held while this one's are read.
export function volumeImageKey(key: string): string {
  return key.slice(0, key.lastIndexOf('\n'))
}
