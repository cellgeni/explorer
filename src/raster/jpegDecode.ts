// Decodes a JPEG file to samples the viewer draws. The browser's decoder
// reads every kind of JPEG a browser shows (progressive ones included) and
// is the fastest; its bitmap is read back through a canvas in regions, so an
// image larger than a canvas may be is still read, without colour management.
// Where it cannot run (no OffscreenCanvas) or fails, and for 12-bit JPEGs,
// which browsers do not decode, the app's sequential decoder reads baseline
// and extended files. Grey files give one sample, colour files three. The
// Exif orientation is applied here, to the decoded samples, so both
// decoders give the image as browsers show it: the browser is given the file
// without its Exif segment. An image too large to decode whole is read at an
// eighth of its size from each 8 × 8 block's DC term, as NDPI's DC level is
// (plan 42).
import { convertYCbCrToRgb, jpegTileColorSpace } from '../codecs/jpeg'
import { decodeSequentialJpeg } from '../codecs/jpegSequential'
import {
  JpegFileError,
  jpegOrientationSwapsAxes,
  readJpegFileInfo,
  type JpegFileInfo,
  type JpegResolution,
} from './jpegFile'
import type { RasterPixels, RasterSamples } from './rasterPixels'

// How many of the file's pixels across each pixel of a reduced read is.
export const JPEG_REDUCTION = 8

// Regions read back through the canvas: small enough for any browser's
// canvas size limit.
const REGION_WIDTH = 4096
const REGION_HEIGHT = 2048

export interface DecodedJpeg {
  readonly pixels: RasterPixels
  // The largest sample value: 255, or 4095 for a 12-bit grey JPEG.
  readonly valueRange: number
  // The resolution the file records, along the image's x and y as shown
  // (after its orientation).
  readonly resolution?: JpegResolution
  // The file's own size as shown, when `pixels` is the reduced read: each
  // pixel the mean of a block JPEG_REDUCTION pixels across, the last column
  // and row of a partial block.
  readonly reducedFrom?: { readonly width: number; readonly height: number }
}

// What a JPEG's samples take decoded whole, and read at an eighth of its
// size where the app's sequential decoder can read it so: baseline and
// extended files of one or three components.
export interface JpegDecodedSize {
  readonly whole: number
  readonly reduced?: number
}

export interface JpegDecodeOptions {
  // Reads at an eighth of its size, before decoding, an image whose samples
  // would take more, and refuses one that would take more even so.
  readonly maxDecodedBytes?: number
  readonly tooLarge?: (decodedBytes: number) => Error
  // False skips the browser's decoder (tests); it is used where available.
  readonly browserDecoder?: boolean
}

export async function decodeJpeg(
  bytes: Uint8Array,
  options: JpegDecodeOptions = {},
): Promise<DecodedJpeg> {
  const info = readJpegFileInfo(bytes)
  const samplesPerPixel = info.components === 1 ? 1 : 3
  const highPrecision = info.precision > 8
  const size = jpegDecodedSize(info)
  const reduce =
    options.maxDecodedBytes !== undefined && size.whole > options.maxDecodedBytes

  if (
    reduce &&
    (size.reduced === undefined || size.reduced > (options.maxDecodedBytes ?? 0))
  ) {
    throw (
      options.tooLarge?.(size.whole) ??
      new JpegFileError(
        `the image decodes to ${size.whole.toString()} bytes, over the ${(options.maxDecodedBytes ?? 0).toString()} the viewer reads.`,
      )
    )
  }

  const stream = info.orientation === 1 ? bytes : withoutSegment(bytes, info.exifSegment)
  // The browser decodes whole images only.
  const browser =
    !reduce &&
    !highPrecision &&
    options.browserDecoder !== false &&
    browserDecoderAvailable()
      ? await decodeWithBrowser(stream, info, samplesPerPixel)
      : undefined
  const decoded = browser ?? decodeSequentially(stream, info, samplesPerPixel, reduce)
  const pixels = orientRasterPixels(decoded, info.orientation)
  const swapped = jpegOrientationSwapsAxes(info.orientation)
  const resolution =
    info.resolution !== undefined && swapped
      ? { ...info.resolution, x: info.resolution.y, y: info.resolution.x }
      : info.resolution

  return {
    pixels,
    valueRange:
      highPrecision && samplesPerPixel === 1
        ? 2 ** info.precision - 1
        : pixels.bitsPerSample === 16
          ? 65_535
          : 255,
    ...(resolution === undefined ? {} : { resolution }),
    ...(reduce
      ? {
          reducedFrom: swapped
            ? { width: info.height, height: info.width }
            : { width: info.width, height: info.height },
        }
      : {}),
  }
}

export function jpegDecodedSize(
  info: Pick<JpegFileInfo, 'width' | 'height' | 'components' | 'precision' | 'process'>,
): JpegDecodedSize {
  const pixelBytes = (info.components === 1 ? 1 : 3) * (info.precision > 8 ? 2 : 1)
  const whole = info.width * info.height * pixelBytes

  return (info.process === 'baseline' || info.process === 'extended') &&
    (info.components === 1 || info.components === 3)
    ? {
        whole,
        reduced:
          Math.ceil(info.width / JPEG_REDUCTION) *
          Math.ceil(info.height / JPEG_REDUCTION) *
          pixelBytes,
      }
    : { whole }
}

function browserDecoderAvailable(): boolean {
  return (
    typeof createImageBitmap === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof Blob === 'function'
  )
}

// The browser's decode, or undefined when it cannot decode the file.
async function decodeWithBrowser(
  stream: Uint8Array,
  info: JpegFileInfo,
  samplesPerPixel: 1 | 3,
): Promise<RasterPixels | undefined> {
  let bitmap: ImageBitmap

  try {
    bitmap = await createImageBitmap(
      new Blob([stream as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
      { colorSpaceConversion: 'none', premultiplyAlpha: 'none' },
    )
  } catch {
    return undefined
  }

  try {
    if (bitmap.width !== info.width || bitmap.height !== info.height) {
      return undefined
    }

    const { width, height } = info
    const canvas = new OffscreenCanvas(
      Math.min(width, REGION_WIDTH),
      Math.min(height, REGION_HEIGHT),
    )
    const context = canvas.getContext('2d', { willReadFrequently: true })

    if (context === null) {
      return undefined
    }

    context.imageSmoothingEnabled = false

    const data = new Uint8Array(width * height * samplesPerPixel)

    for (let top = 0; top < height; top += REGION_HEIGHT) {
      const regionHeight = Math.min(REGION_HEIGHT, height - top)

      for (let left = 0; left < width; left += REGION_WIDTH) {
        const regionWidth = Math.min(REGION_WIDTH, width - left)

        context.clearRect(0, 0, regionWidth, regionHeight)
        context.drawImage(
          bitmap,
          left,
          top,
          regionWidth,
          regionHeight,
          0,
          0,
          regionWidth,
          regionHeight,
        )
        copyRegion(
          context.getImageData(0, 0, regionWidth, regionHeight).data,
          data,
          { left, top, width: regionWidth, height: regionHeight },
          width,
          samplesPerPixel,
        )
      }
    }

    return { width, height, samplesPerPixel, bitsPerSample: 8, data }
  } finally {
    bitmap.close()
  }
}

// RGBA samples of a region into the image's samples: red alone for grey,
// which the browser decodes to equal red, green and blue.
function copyRegion(
  rgba: Uint8ClampedArray,
  data: Uint8Array,
  region: { left: number; top: number; width: number; height: number },
  imageWidth: number,
  samplesPerPixel: 1 | 3,
): void {
  for (let y = 0; y < region.height; y += 1) {
    let source = y * region.width * 4
    let target = ((region.top + y) * imageWidth + region.left) * samplesPerPixel

    for (let x = 0; x < region.width; x += 1) {
      data[target] = rgba[source] ?? 0

      if (samplesPerPixel === 3) {
        data[target + 1] = rgba[source + 1] ?? 0
        data[target + 2] = rgba[source + 2] ?? 0
      }

      source += 4
      target += samplesPerPixel
    }
  }
}

// The app's decoder: baseline and extended sequential files, at 8 or 12
// bits, whole or (`dcOnly`) at an eighth of their size. A 12-bit colour
// file's samples are scaled to 16 bits, since colour is drawn as stored,
// from the full range of its sample size.
function decodeSequentially(
  stream: Uint8Array,
  info: JpegFileInfo,
  samplesPerPixel: 1 | 3,
  dcOnly: boolean,
): RasterPixels {
  if (info.process !== 'baseline' && info.process !== 'extended') {
    throw new JpegFileError(
      info.precision > 8
        ? `the file is a ${info.precision.toString()}-bit ${info.process} JPEG; only baseline and extended (sequential) 12-bit JPEGs are read.`
        : `the file is a ${info.process} JPEG, which this browser cannot decode here.`,
    )
  }

  if (info.components !== 1 && info.components !== 3) {
    throw new JpegFileError(
      `the file has ${info.components.toString()} components (CMYK, say), which this browser cannot decode here.`,
    )
  }

  const image = decodeSequentialJpeg(stream, undefined, { dcOnly })
  const data = image.data

  if (samplesPerPixel === 3 && jpegTileColorSpace({ bytes: stream }) !== 'rgb') {
    if (data instanceof Uint8Array) {
      convertYCbCrToRgb(data)
    } else {
      convertYCbCr12ToRgb(data)
    }
  }

  if (data instanceof Uint16Array && samplesPerPixel === 3) {
    for (let index = 0; index < data.length; index += 1) {
      data[index] = Math.round(((data[index] ?? 0) * 65_535) / 4095)
    }
  }

  return {
    width: image.width,
    height: image.height,
    samplesPerPixel,
    bitsPerSample: data instanceof Uint16Array ? 16 : 8,
    data,
  }
}

// JFIF YCbCr to RGB for 12-bit samples, in place.
function convertYCbCr12ToRgb(samples: Uint16Array): void {
  const clamp = (value: number) => Math.min(4095, Math.max(0, Math.round(value)))

  for (let offset = 0; offset + 2 < samples.length; offset += 3) {
    const y = samples[offset] ?? 0
    const cb = (samples[offset + 1] ?? 2048) - 2048
    const cr = (samples[offset + 2] ?? 2048) - 2048

    samples[offset] = clamp(y + 1.402 * cr)
    samples[offset + 1] = clamp(y - 0.344_136 * cb - 0.714_136 * cr)
    samples[offset + 2] = clamp(y + 1.772 * cb)
  }
}

// The image as its Exif orientation (1 to 8) says to show it.
export function orientRasterPixels(
  pixels: RasterPixels,
  orientation: number,
): RasterPixels {
  if (orientation < 2 || orientation > 8) {
    return pixels
  }

  const { width, height, samplesPerPixel, data: source } = pixels
  const swapped = jpegOrientationSwapsAxes(orientation)
  const outWidth = swapped ? height : width
  const outHeight = swapped ? width : height
  const data: RasterSamples =
    source instanceof Uint16Array
      ? new Uint16Array(source.length)
      : new Uint8Array(source.length)

  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      const [sourceX, sourceY] = orientedSource(orientation, x, y, width, height)
      const from = (sourceY * width + sourceX) * samplesPerPixel
      const to = (y * outWidth + x) * samplesPerPixel

      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        data[to + sample] = source[from + sample] ?? 0
      }
    }
  }

  return { ...pixels, width: outWidth, height: outHeight, data }
}

// Where the pixel shown at (x, y) is stored, in an image stored `width` ×
// `height`.
function orientedSource(
  orientation: number,
  x: number,
  y: number,
  width: number,
  height: number,
): readonly [number, number] {
  switch (orientation) {
    case 2:
      return [width - 1 - x, y]
    case 3:
      return [width - 1 - x, height - 1 - y]
    case 4:
      return [x, height - 1 - y]
    case 5:
      return [y, x]
    case 6:
      return [y, height - 1 - x]
    case 7:
      return [width - 1 - y, height - 1 - x]
    case 8:
      return [width - 1 - y, x]
    default:
      return [x, y]
  }
}

function withoutSegment(
  bytes: Uint8Array,
  segment: { readonly start: number; readonly end: number } | undefined,
): Uint8Array {
  if (segment === undefined) {
    return bytes
  }

  const stream = new Uint8Array(bytes.length - (segment.end - segment.start))

  stream.set(bytes.subarray(0, segment.start), 0)
  stream.set(bytes.subarray(segment.end), segment.start)

  return stream
}
