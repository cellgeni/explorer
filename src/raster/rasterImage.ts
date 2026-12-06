// A PNG or JPEG read whole and decoded, with the halved levels the loader
// shows (rasterPixels.ts). Which format a file is comes from its first
// bytes, not its name. The file is fetched in one request, since neither
// format can be read in parts; once its header has arrived, an image that
// would decode to more than the viewer keeps is refused before the rest is
// read.
import { fetchWithRetry } from '../data/fetchRetry'
import { decodeJpeg } from './jpegDecode'
import { isJpegFile, readJpegFileInfo, type JpegResolution } from './jpegFile'
import { decodePng, pngOutputLayout } from './pngDecode'
import { isPngFile, readPngFile } from './pngFormat'
import { rasterLevels, type RasterLevel } from './rasterPixels'

export const RASTER_TILE_SIZE = 512
// The largest image decoded, its samples at full resolution: a 16,384-pixel
// square of grey, or 9,400 pixels square in RGB. The levels add a third.
export const MAX_RASTER_DECODED_BYTES = 256 * 1024 * 1024
// The header is looked for in the file's first bytes, once this many have
// come; a JPEG's frame header can follow large Exif or ICC segments.
const HEADER_CHECK_BYTES = 256 * 1024

export type RasterFormat = 'png' | 'jpeg'

export interface RasterImage {
  readonly format: RasterFormat
  readonly width: number
  readonly height: number
  readonly samplesPerPixel: 1 | 3 | 4
  readonly bitsPerSample: 8 | 16
  // The largest sample value the format gives.
  readonly valueRange: number
  // Full resolution first.
  readonly levels: readonly RasterLevel[]
  // The resolution the file records, a print setting (72 or 300 dpi, most
  // often), which the notice names; it is not taken as the pixel size.
  readonly resolution?: RasterResolution
  readonly fileBytes: number
}

export interface RasterResolution {
  readonly x: number
  readonly y: number
  readonly unit: 'inch' | 'centimetre' | 'metre'
  // The chunk or segment it is in.
  readonly source: 'pHYs' | 'JFIF' | 'Exif'
}

export class RasterImageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RasterImageError'
  }
}

export interface DecodeRasterImageOptions {
  readonly maxDecodedBytes?: number
  // False skips the browser's JPEG decoder (tests).
  readonly browserDecoder?: boolean
}

export interface ReadRasterImageOptions extends DecodeRasterImageOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  // Bytes received, and the file's size when the host gives it.
  readonly onProgress?: (received: number, total: number | undefined) => void
}

export async function readRasterImage(
  url: string,
  options: ReadRasterImageOptions = {},
): Promise<RasterImage> {
  const bytes = await fetchRasterFile(url, options)

  return decodeRasterImage(bytes, options)
}

export async function decodeRasterImage(
  bytes: Uint8Array,
  options: DecodeRasterImageOptions = {},
): Promise<RasterImage> {
  const maxDecodedBytes = options.maxDecodedBytes ?? MAX_RASTER_DECODED_BYTES
  const format = rasterFormat(bytes)
  const tooLarge = (decodedBytes: number) =>
    tooLargeError(format, decodedBytes, maxDecodedBytes)

  if (format === 'png') {
    const png = await decodePng(bytes, { maxDecodedBytes, tooLarge })

    return {
      format,
      width: png.pixels.width,
      height: png.pixels.height,
      samplesPerPixel: png.pixels.samplesPerPixel,
      bitsPerSample: png.pixels.bitsPerSample,
      valueRange: png.pixels.bitsPerSample === 16 ? 65_535 : 255,
      levels: rasterLevels(png.pixels, RASTER_TILE_SIZE),
      ...(png.pixelsPerMetre === undefined
        ? {}
        : { resolution: { ...png.pixelsPerMetre, unit: 'metre', source: 'pHYs' } }),
      fileBytes: bytes.byteLength,
    }
  }

  const jpeg = await decodeJpeg(bytes, {
    maxDecodedBytes,
    tooLarge,
    ...(options.browserDecoder === undefined
      ? {}
      : { browserDecoder: options.browserDecoder }),
  })

  return {
    format,
    width: jpeg.pixels.width,
    height: jpeg.pixels.height,
    samplesPerPixel: jpeg.pixels.samplesPerPixel,
    bitsPerSample: jpeg.pixels.bitsPerSample,
    valueRange: jpeg.valueRange,
    levels: rasterLevels(jpeg.pixels, RASTER_TILE_SIZE),
    ...(jpeg.resolution === undefined
      ? {}
      : { resolution: jpegResolution(jpeg.resolution) }),
    fileBytes: bytes.byteLength,
  }
}

function jpegResolution(resolution: JpegResolution): RasterResolution {
  return {
    x: resolution.x,
    y: resolution.y,
    unit: resolution.unit,
    source: resolution.source,
  }
}

// The format from the first bytes. Anything else is refused, saying what it
// looks like when it is a web page (a sign-in page, or an error).
export function rasterFormat(bytes: Uint8Array): RasterFormat {
  if (isPngFile(bytes)) {
    return 'png'
  }

  if (isJpegFile(bytes)) {
    return 'jpeg'
  }

  const start = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().toLowerCase()

  throw new RasterImageError(
    start.startsWith('<')
      ? 'The address returned a web page, not a PNG or JPEG file.'
      : 'The file is not a PNG or JPEG: it does not start with either format’s signature.',
  )
}

// What the decoded image would take, once the header is in `prefix`;
// undefined until then. Throws for a file that is neither format.
export function rasterDecodedBytes(prefix: Uint8Array): number | undefined {
  const format = rasterFormat(prefix)

  try {
    if (format === 'png') {
      // The palette's transparency, which adds alpha, comes before the image
      // data, so a prefix that reaches the image data tells.
      const png = readPngFile(prefix)
      const layout = pngOutputLayout(png)

      return (
        png.header.width *
        png.header.height *
        layout.samplesPerPixel *
        (layout.bitsPerSample / 8)
      )
    }

    const jpeg = readJpegFileInfo(prefix)

    return (
      jpeg.width *
      jpeg.height *
      (jpeg.components === 1 ? 1 : 3) *
      (jpeg.precision > 8 ? 2 : 1)
    )
  } catch {
    return undefined
  }
}

function tooLargeError(
  format: RasterFormat,
  decodedBytes: number,
  maxDecodedBytes: number,
): RasterImageError {
  const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024)).toLocaleString()

  return new RasterImageError(
    `The ${format === 'png' ? 'PNG' : 'JPEG'} decodes to ${megabytes(decodedBytes)} MB, over the ${megabytes(maxDecodedBytes)} MB the viewer decodes from one file: it has no pyramid, so it is read whole. Convert it to a pyramidal OME-TIFF (for example with bfconvert -pyramid-resolutions, or vips tiffsave --tile --pyramid).`,
  )
}

async function fetchRasterFile(
  url: string,
  options: ReadRasterImageOptions,
): Promise<Uint8Array> {
  const response = await fetchWithRetry(
    url,
    options.signal === undefined ? {} : { signal: options.signal },
    options.fetcher === undefined ? {} : { fetcher: options.fetcher },
  )

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new RasterImageError(
      `The image ${url} returned HTTP ${response.status.toString()}.`,
    )
  }

  if (response.body === null) {
    return new Uint8Array(await response.arrayBuffer())
  }

  // The size, when the body is the file as stored rather than compressed.
  const encoding = response.headers.get('Content-Encoding')
  const declared = Number(response.headers.get('Content-Length'))
  const total =
    (encoding === null || encoding === 'identity') &&
    Number.isSafeInteger(declared) &&
    declared > 0
      ? declared
      : undefined
  const maxDecodedBytes = options.maxDecodedBytes ?? MAX_RASTER_DECODED_BYTES
  const reader = response.body.getReader()
  // The file's stated size is allocated once its header has passed the
  // size check, so a file too large is not allocated whole first.
  let buffer = new Uint8Array(Math.min(total ?? Infinity, HEADER_CHECK_BYTES))
  let received = 0
  let checked = false

  try {
    for (;;) {
      const { done, value } =
        (await reader.read()) as ReadableStreamReadResult<Uint8Array>

      if (done) {
        break
      }

      // Past the header, to the stated size; a body longer than it said, or
      // of no stated size, doubles it.
      if (received + value.byteLength > buffer.byteLength) {
        const needed = received + value.byteLength
        const grown = new Uint8Array(
          checked && total !== undefined && total >= needed
            ? total
            : Math.max(buffer.byteLength * 2, needed),
        )

        grown.set(buffer.subarray(0, received))
        buffer = grown
      }

      buffer.set(value, received)
      received += value.byteLength
      options.onProgress?.(received, total)

      // Once the header has come, an image too large is refused before the
      // rest of the file is read.
      if (!checked && received >= Math.min(HEADER_CHECK_BYTES, total ?? Infinity)) {
        checked = true
        checkDecodedBytes(buffer.subarray(0, received), maxDecodedBytes)
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }

  if (!checked) {
    checkDecodedBytes(buffer.subarray(0, received), maxDecodedBytes)
  }

  return received === buffer.byteLength ? buffer : buffer.subarray(0, received)
}

function checkDecodedBytes(prefix: Uint8Array, maxDecodedBytes: number): void {
  const decodedBytes = rasterDecodedBytes(prefix)

  if (decodedBytes !== undefined && decodedBytes > maxDecodedBytes) {
    throw tooLargeError(rasterFormat(prefix), decodedBytes, maxDecodedBytes)
  }
}
