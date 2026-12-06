// Where a LIF image's samples are in its memory block, from the byte steps
// its description gives (`BytesInc`): a channel's first sample is at the
// channel's step, and each step along X, Y, Z, T and tiles moves to the
// next pixel, row, plane, time point or tile. Channels may be planes of
// their own (a confocal image: X step 1 or 2), interleaved in each pixel (a
// colour camera's red, green and blue: X step 3), or anything between, so
// tiles are cut with the steps rather than assuming one order. Colour
// camera samples, tagged red, green and blue, are one RGB channel.
import type {
  LifChannelDescription,
  LifDimension,
  LifImageDescription,
} from './lifMetadata'

export const LIF_DIMENSION = {
  x: 1,
  y: 2,
  z: 3,
  t: 4,
  tile: 10,
} as const

// Dimensions read at their first element, by their names in notices.
export const LIF_OTHER_DIMENSION_NAMES: Readonly<Record<number, string>> = {
  5: 'emission wavelengths (a lambda scan)',
  6: 'rotations',
  7: 'XT slices',
  8: 'T slices',
  9: 'excitation wavelengths',
  11: 'loop repetitions',
}

const CHANNEL_TAG_RED = 1
const CHANNEL_TAG_GREEN = 2
const CHANNEL_TAG_BLUE = 3

export interface LifLayoutChannel {
  // The byte step of the channel's first sample in a plane.
  readonly offset: number
  readonly sampleBytes: 1 | 2
  readonly samplesPerPixel: 1 | 3
  // An RGB channel stored blue first.
  readonly bgr: boolean
  readonly significantBits: number
  readonly lutName: string
  // The file's name for the channel: its dye, where the file gives one.
  readonly name?: string
}

export interface LifImageLayout {
  readonly width: number
  readonly height: number
  readonly sizeZ: number
  readonly sizeT: number
  readonly sizeTiles: number
  // Byte steps between pixels, rows, planes, time points and tiles.
  readonly pixelBytes: number
  readonly rowBytes: number
  readonly zBytes: number
  readonly tBytes: number
  readonly tileBytes: number
  readonly channels: readonly LifLayoutChannel[]
  readonly micrometersPerPixel?: number
  readonly micrometersPerPixelY?: number
  readonly micrometersPerPlane?: number
  readonly timeStep?: { readonly value: number; readonly unit: string }
  // Dimensions with more than one element that the viewer reads the first of.
  readonly firstOnly: readonly { readonly dimId: number; readonly size: number }[]
}

// Why an image of a LIF file cannot be shown.
export class LifUnreadableImageError extends Error {
  override readonly name = 'LifUnreadableImageError'
}

export function lifImageLayout(image: LifImageDescription): LifImageLayout {
  const byId = new Map<number, LifDimension>()

  for (const dimension of image.dimensions) {
    if (byId.has(dimension.dimId)) {
      throw new LifUnreadableImageError(
        `it lists dimension ${dimension.dimId.toString()} twice`,
      )
    }

    byId.set(dimension.dimId, dimension)
  }

  const x = byId.get(LIF_DIMENSION.x)
  const y = byId.get(LIF_DIMENSION.y)

  if (x === undefined || y === undefined) {
    throw new LifUnreadableImageError('it is a line scan (XZ or XT), not an XY image')
  }

  if (image.channels.length === 0) {
    throw new LifUnreadableImageError('it has no channels')
  }

  for (const dimension of image.dimensions) {
    if (dimension.bitInc !== 0) {
      throw new LifUnreadableImageError('its samples are packed in bits')
    }

    if (dimension.size < 1 || (dimension.size > 1 && dimension.bytesInc <= 0)) {
      throw new LifUnreadableImageError(
        `its dimension ${dimension.dimId.toString()} has no byte step`,
      )
    }
  }

  const z = byId.get(LIF_DIMENSION.z)
  const t = byId.get(LIF_DIMENSION.t)
  const tiles = byId.get(LIF_DIMENSION.tile)
  const firstOnly = image.dimensions.flatMap((dimension) =>
    dimension.size > 1 &&
    !(Object.values(LIF_DIMENSION) as number[]).includes(dimension.dimId)
      ? [{ dimId: dimension.dimId, size: dimension.size }]
      : [],
  )
  const channels = layoutChannels(image, x.bytesInc)
  const micrometersPerPixel = micrometersPerElement(x)
  const micrometersPerPixelY = micrometersPerElement(y)
  const micrometersPerPlane = z === undefined ? undefined : micrometersPerElement(z)
  const timeStep =
    t !== undefined && t.unit === 's' && t.size > 1 && t.length > 0
      ? { value: t.length / (t.size - 1), unit: 's' }
      : undefined
  const layout: LifImageLayout = {
    width: x.size,
    height: y.size,
    sizeZ: z?.size ?? 1,
    sizeT: t?.size ?? 1,
    sizeTiles: tiles?.size ?? 1,
    pixelBytes: x.bytesInc,
    rowBytes: y.bytesInc,
    zBytes: z?.bytesInc ?? 0,
    tBytes: t?.bytesInc ?? 0,
    tileBytes: tiles?.bytesInc ?? 0,
    channels,
    ...(micrometersPerPixel === undefined ? {} : { micrometersPerPixel }),
    ...(micrometersPerPixelY === undefined ? {} : { micrometersPerPixelY }),
    ...(micrometersPerPlane === undefined ? {} : { micrometersPerPlane }),
    ...(timeStep === undefined ? {} : { timeStep }),
    firstOnly,
  }

  for (const channel of channels) {
    if (channel.samplesPerPixel * channel.sampleBytes > layout.pixelBytes) {
      throw new LifUnreadableImageError(
        'its channels’ samples overlap (a pixel step smaller than a sample)',
      )
    }

    if (
      channel.offset < layout.rowBytes &&
      channel.offset +
        (layout.width - 1) * layout.pixelBytes +
        channel.samplesPerPixel * channel.sampleBytes >
        layout.rowBytes
    ) {
      throw new LifUnreadableImageError(
        'its rows overlap (a row step shorter than a row)',
      )
    }
  }

  const needed = lifLayoutByteLength(layout)

  if (needed > image.memorySize) {
    throw new LifUnreadableImageError(
      `its memory block holds ${image.memorySize.toLocaleString()} bytes, fewer than the ${needed.toLocaleString()} its dimensions take`,
    )
  }

  return layout
}

// The bytes a channel's rows are read from, at a plane: a channel whose
// samples share rows with others (interleaved in each pixel or row) reads
// the whole rows, from the plane's start, so the other channels' tiles come
// from the same reads; a channel stored as planes of its own reads its own.
export function lifChannelRows(
  layout: LifImageLayout,
  channel: LifLayoutChannel,
): { readonly base: number; readonly offsetInRow: number } {
  return channel.offset < layout.rowBytes
    ? { base: 0, offsetInRow: channel.offset }
    : { base: channel.offset, offsetInRow: 0 }
}

// Where a plane starts in the memory block.
export function lifPlaneOffset(
  layout: LifImageLayout,
  plane: { readonly z: number; readonly t: number; readonly tile: number },
): number {
  return plane.z * layout.zBytes + plane.t * layout.tBytes + plane.tile * layout.tileBytes
}

// The bytes from the block's start up to the end of the last rows read.
export function lifLayoutByteLength(layout: LifImageLayout): number {
  const lastPlane = lifPlaneOffset(layout, {
    z: layout.sizeZ - 1,
    t: layout.sizeT - 1,
    tile: layout.sizeTiles - 1,
  })

  return Math.max(
    ...layout.channels.map(
      (channel) =>
        lastPlane +
        lifChannelRows(layout, channel).base +
        layout.height * layout.rowBytes,
    ),
  )
}

function layoutChannels(
  image: LifImageDescription,
  pixelBytes: number,
): LifLayoutChannel[] {
  const sampled = image.channels.map((channel, index) => ({
    channel,
    sampleBytes: sampleBytes(channel, index),
  }))
  const rgb = rgbGroup(sampled, pixelBytes)
  const names = channelNames(image)
  const channels: LifLayoutChannel[] = []

  for (const [index, { channel, sampleBytes: bytes }] of sampled.entries()) {
    if (rgb?.members.includes(index) === true) {
      if (index === rgb.first) {
        channels.push({
          offset: channel.bytesInc,
          sampleBytes: bytes,
          samplesPerPixel: 3,
          bgr: channel.channelTag === CHANNEL_TAG_BLUE,
          significantBits: channel.resolution,
          lutName: '',
        })
      }

      continue
    }

    const name = names[index]

    channels.push({
      offset: channel.bytesInc,
      sampleBytes: bytes,
      samplesPerPixel: 1,
      bgr: false,
      significantBits: channel.resolution,
      lutName: channel.lutName,
      ...(name === undefined ? {} : { name }),
    })
  }

  return channels
}

function sampleBytes(channel: LifChannelDescription, index: number): 1 | 2 {
  const which = `channel ${(index + 1).toString()}`

  if (channel.bitInc !== 0) {
    throw new LifUnreadableImageError(`its ${which} is packed in bits`)
  }

  if (channel.dataType !== 0) {
    throw new LifUnreadableImageError(
      `its ${which} holds floating-point samples (such as fluorescence lifetimes)`,
    )
  }

  if (channel.resolution < 1 || channel.resolution > 16) {
    throw new LifUnreadableImageError(
      `its ${which} holds ${channel.resolution.toString()}-bit samples; the viewer reads up to 16 bits`,
    )
  }

  return channel.resolution <= 8 ? 1 : 2
}

// Three channels tagged red, green and blue, with samples next to one
// another in each pixel: a colour camera's, shown as one RGB channel.
function rgbGroup(
  sampled: readonly {
    readonly channel: LifChannelDescription
    readonly sampleBytes: 1 | 2
  }[],
  pixelBytes: number,
): { readonly members: readonly number[]; readonly first: number } | undefined {
  const tagged = (tag: number) =>
    sampled.findIndex(({ channel }) => channel.channelTag === tag)
  const members = [CHANNEL_TAG_RED, CHANNEL_TAG_GREEN, CHANNEL_TAG_BLUE].map(tagged)

  if (members.some((index) => index < 0)) {
    return undefined
  }

  const ordered = [...members].sort(
    (a, b) => (sampled[a]?.channel.bytesInc ?? 0) - (sampled[b]?.channel.bytesInc ?? 0),
  )
  const first = ordered[0] ?? 0
  const bytes = sampled[first]?.sampleBytes ?? 1
  const start = sampled[first]?.channel.bytesInc ?? 0
  const adjacent = ordered.every(
    (index, position) =>
      sampled[index]?.sampleBytes === bytes &&
      sampled[index]?.channel.bytesInc === start + position * bytes,
  )
  const firstTag = sampled[first]?.channel.channelTag

  // Red, green, blue or blue, green, red, in one pixel.
  return adjacent &&
    pixelBytes >= 3 * bytes &&
    (firstTag === CHANNEL_TAG_RED || firstTag === CHANNEL_TAG_BLUE)
    ? { members, first }
    : undefined
}

// Each channel's dye, from its `DyeName` property, or else from the
// confocal settings when they name as many dyes as there are channels; as
// liffile reads them, `Leica/` dropped from the start of a name.
function channelNames(image: LifImageDescription): readonly (string | undefined)[] {
  const tidy = (name: string) => name.replace(/^Leica\//, '')
  const settings =
    image.settingDyeNames.length === image.channels.length ? image.settingDyeNames : []

  return image.channels.map((channel, index) => {
    const name = channel.dyeName ?? settings[index]
    return name === undefined ? undefined : tidy(name)
  })
}

// The distance between neighbouring elements, from the first's centre to the
// last's over one fewer steps, in µm; undefined unless the file gives it in
// metres.
function micrometersPerElement(dimension: LifDimension): number | undefined {
  if (dimension.unit !== 'm' || dimension.size < 2 || dimension.length === 0) {
    return undefined
  }

  return (Math.abs(dimension.length) / (dimension.size - 1)) * 1e6
}
