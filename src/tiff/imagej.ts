import { micrometersPerLengthUnit } from '../data/lengthUnits'
import {
  defaultChannelColor,
  type OmeTiffZStack,
  type TiffChannelContrast,
  type TiffChannelInfo,
} from './omeMetadata'

// ImageJ stacks and hyperstacks, as ImageJ and tifffile (`imagej=True`)
// write them. The ImageDescription gives the shape:
//
//   ImageJ=1.54p
//   images=12030
//   channels=2
//   slices=6015
//   unit=µm
//   spacing=2.3677
//
// and every image is a page, channel fastest, then slice, then frame. A stack
// over 4 GB has its first IFD only: the other images follow the first one's
// pixels back to back (`contiguousImageBytes`). The private IJMetadata tags
// hold each channel's lookup table and display range.

export const IJ_METADATA_BYTE_COUNTS_TAG = 50838
export const IJ_METADATA_TAG = 50839

export interface ImageJDescription {
  readonly images: number
  readonly channels: number
  readonly slices: number
  readonly frames: number
  // The calibration's unit: of the pixel size (XResolution is pixels per
  // unit) and of `spacing`, the distance between slices.
  readonly unit?: string
  readonly spacing?: number
}

// Undefined for a description ImageJ did not write, or whose channels,
// slices and frames do not account for its images.
export function parseImageJDescription(
  description: string | undefined,
): ImageJDescription | undefined {
  if (description?.startsWith('ImageJ=') !== true) {
    return undefined
  }

  const values = new Map<string, string>()

  for (const line of description.replace(/\0/g, '').split('\n')) {
    const separator = line.indexOf('=')

    if (separator > 0) {
      values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
    }
  }

  // ImageJ leaves out a count of 1.
  const count = (key: string): number | undefined => {
    const raw = values.get(key)

    if (raw === undefined) {
      return 1
    }

    const value = Number(raw)

    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  const images = count('images')
  const channels = count('channels')
  const slices = count('slices')
  const frames = count('frames')

  if (
    images === undefined ||
    channels === undefined ||
    slices === undefined ||
    frames === undefined ||
    channels * slices * frames !== images
  ) {
    return undefined
  }

  const unit = values.get('unit')
  const spacing = Number(values.get('spacing'))

  return {
    images,
    channels,
    slices,
    frames,
    ...(unit === undefined || unit.length === 0 ? {} : { unit: unescapeImageJ(unit) }),
    ...(Number.isFinite(spacing) && spacing > 0 ? { spacing } : {}),
  }
}

// ImageJ writes characters past ASCII as \uXXXX.
function unescapeImageJ(value: string): string {
  return value.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )
}

export interface ImageJMetadata {
  // Each channel's display range: min, max, min, max, …
  readonly ranges?: readonly number[]
  // Each channel's lookup table: 256 reds, 256 greens, then 256 blues.
  readonly luts: readonly Uint8Array[]
}

// The IJMetadata tag: a header naming each entry's type and count, then the
// entries, whose lengths IJMetadataByteCounts gives (the header's first).
// Undefined when it cannot be read; an image opens without it.
export function parseImageJMetadata(
  byteCounts: readonly number[],
  bytes: Uint8Array,
): ImageJMetadata | undefined {
  const [headerBytes, ...entryBytes] = byteCounts

  if (headerBytes === undefined || headerBytes < 4 || headerBytes > bytes.length) {
    return undefined
  }

  const magic = String.fromCharCode(...bytes.subarray(0, 4))
  // Little-endian files write the type names reversed, as integers.
  const littleEndian = magic === 'JIJI'

  if (magic !== 'IJIJ' && !littleEndian) {
    return undefined
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const luts: Uint8Array[] = []
  let ranges: number[] | undefined
  let entry = 0
  let offset = headerBytes

  for (let header = 4; header + 8 <= headerBytes; header += 8) {
    const name = String.fromCharCode(...bytes.subarray(header, header + 4))
    const type = littleEndian ? [...name].reverse().join('') : name
    const count = view.getUint32(header + 4, littleEndian)

    for (let index = 0; index < count; index += 1) {
      const length = entryBytes[entry]

      if (length === undefined || offset + length > bytes.length) {
        return undefined
      }

      const data = bytes.subarray(offset, offset + length)

      if (type === 'luts') {
        luts.push(data)
      } else if (type === 'rang') {
        ranges = Array.from({ length: Math.floor(length / 8) }, (_unused, value) =>
          view.getFloat64(offset + value * 8, littleEndian),
        )
      }

      entry += 1
      offset += length
    }
  }

  return { ...(ranges === undefined ? {} : { ranges }), luts }
}

export interface ImageJStack {
  readonly images: number
  readonly channels: readonly TiffChannelInfo[]
  readonly zStack?: OmeTiffZStack
  // Set when the calibration's unit is a length and the pixels are square.
  readonly micrometersPerPixel?: number
  // Set for a file whose other images follow the first one's pixels: the
  // bytes from one image to the next.
  readonly contiguousImageBytes?: number
}

export interface ImageJStackOptions {
  readonly description: ImageJDescription
  readonly metadata?: ImageJMetadata
  readonly bitsPerSample: number
  readonly xResolution?: number
  readonly yResolution?: number
  readonly contiguousImageBytes?: number
}

// The stack's channels at its first frame, each with its image at every
// slice. Frames after the first are not read.
export function imageJStack(options: ImageJStackOptions): ImageJStack {
  const { description, metadata } = options
  const { channels, slices } = description
  const typeContrast: TiffChannelContrast = {
    min: 0,
    max: 2 ** Math.min(16, Math.max(8, options.bitsPerSample)) - 1,
  }
  const micrometersPerPlane =
    description.spacing === undefined
      ? undefined
      : lengthInMicrometers(description.spacing, description.unit)

  return {
    images: description.images,
    channels: Array.from({ length: channels }, (_unused, index) => {
      const name = `Channel ${(index + 1).toString()}`
      const min = metadata?.ranges?.[index * 2]
      const max = metadata?.ranges?.[index * 2 + 1]

      return {
        id: `Channel:${index.toString()}`,
        index,
        name,
        color: lutColor(metadata?.luts[index]) ?? defaultChannelColor({ index, name }),
        contrast:
          min !== undefined && max !== undefined && max > min
            ? { min, max }
            : typeContrast,
        ifdIndex: index,
        ...(slices > 1
          ? {
              zPlanes: Array.from({ length: slices }, (_plane, z) => ({
                ifdIndex: z * channels + index,
              })),
            }
          : {}),
      }
    }),
    ...(slices > 1
      ? {
          zStack: {
            sizeZ: slices,
            ...(micrometersPerPlane === undefined ? {} : { micrometersPerPlane }),
          },
        }
      : {}),
    ...withMicrometersPerPixel(options),
    ...(options.contiguousImageBytes === undefined
      ? {}
      : { contiguousImageBytes: options.contiguousImageBytes }),
  }
}

// The colour a lookup table ends at, which is the channel's colour at full
// intensity. Undefined for one that ends at black (inverted), which a
// channel colour cannot show.
function lutColor(
  lut: Uint8Array | undefined,
): readonly [number, number, number] | undefined {
  if (lut?.length !== 768) {
    return undefined
  }

  const color = [lut[255] ?? 0, lut[511] ?? 0, lut[767] ?? 0] as const

  return color.every((value) => value === 0) ? undefined : color
}

function withMicrometersPerPixel(options: ImageJStackOptions): {
  readonly micrometersPerPixel?: number
} {
  const { xResolution, yResolution } = options

  if (
    xResolution === undefined ||
    !(xResolution > 0) ||
    (yResolution !== undefined &&
      Math.abs(xResolution - yResolution) > 1e-3 * Math.max(xResolution, yResolution))
  ) {
    return {}
  }

  const micrometersPerPixel = lengthInMicrometers(
    1 / xResolution,
    options.description.unit,
  )

  return micrometersPerPixel === undefined ? {} : { micrometersPerPixel }
}

function lengthInMicrometers(
  value: number,
  unit: string | undefined,
): number | undefined {
  const micrometersPerUnit = micrometersPerLengthUnit(unit)
  const length = micrometersPerUnit === undefined ? undefined : value * micrometersPerUnit

  return length !== undefined && Number.isFinite(length) && length > 0
    ? length
    : undefined
}
