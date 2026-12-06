// Decodes a PNG to samples the viewer draws, keeping 16-bit samples, which a
// browser's decoder reduces to 8 bits. The image data is inflated whole
// (DecompressionStream), unfiltered row by row in place, and written out:
// grey as one sample (bit depths under 8 scaled to 0–255, as the PNG
// specification defines them, and a grey image's alpha left out), RGB as
// three, RGB with alpha as four, and a palette image as RGB, with alpha when
// its tRNS chunk makes an entry transparent. Adam7-interlaced images are
// read pass by pass.
import {
  PNG_COLOR_GRAY,
  PNG_COLOR_GRAY_ALPHA,
  PNG_COLOR_PALETTE,
  PNG_COLOR_RGB,
  PngFormatError,
  pngRowBytes,
  pngStoredSamples,
  readPngFile,
  type PngFile,
  type PngHeader,
} from './pngFormat'
import type { RasterPixels } from './rasterPixels'

// Adam7's passes: where each starts and how far apart its pixels are.
const ADAM7_PASSES = [
  { x: 0, y: 0, dx: 8, dy: 8 },
  { x: 4, y: 0, dx: 8, dy: 8 },
  { x: 0, y: 4, dx: 4, dy: 8 },
  { x: 2, y: 0, dx: 4, dy: 4 },
  { x: 0, y: 2, dx: 2, dy: 4 },
  { x: 1, y: 0, dx: 2, dy: 2 },
  { x: 0, y: 1, dx: 1, dy: 2 },
] as const

export interface DecodedPng {
  readonly pixels: RasterPixels
  // pHYs, when its unit is the metre: the file's print resolution, which
  // the viewer names but does not take as the pixel size.
  readonly pixelsPerMetre?: { readonly x: number; readonly y: number }
}

export interface PngDecodeOptions {
  // Refuses, before inflating, an image whose samples would take more.
  readonly maxDecodedBytes?: number
  // Says so when it would.
  readonly tooLarge?: (decodedBytes: number) => Error
}

interface PngPass {
  readonly x: number
  readonly y: number
  readonly dx: number
  readonly dy: number
  readonly width: number
  readonly height: number
}

// The samples the decoder writes for a file: their count per pixel and size.
export function pngOutputLayout(file: Pick<PngFile, 'header' | 'paletteAlpha'>): {
  readonly samplesPerPixel: 1 | 3 | 4
  readonly bitsPerSample: 8 | 16
} {
  const { colorType, bitDepth } = file.header
  const samplesPerPixel =
    colorType === PNG_COLOR_GRAY || colorType === PNG_COLOR_GRAY_ALPHA
      ? 1
      : colorType === PNG_COLOR_RGB
        ? 3
        : colorType === PNG_COLOR_PALETTE
          ? paletteHasAlpha(file.paletteAlpha)
            ? 4
            : 3
          : 4

  return { samplesPerPixel, bitsPerSample: bitDepth === 16 ? 16 : 8 }
}

export async function decodePng(
  bytes: Uint8Array,
  options: PngDecodeOptions = {},
): Promise<DecodedPng> {
  const file = readPngFile(bytes)
  const { header } = file
  const { samplesPerPixel, bitsPerSample } = pngOutputLayout(file)
  const decodedBytes =
    header.width * header.height * samplesPerPixel * (bitsPerSample / 8)

  if (options.maxDecodedBytes !== undefined && decodedBytes > options.maxDecodedBytes) {
    throw (
      options.tooLarge?.(decodedBytes) ??
      new PngFormatError(
        `the image decodes to ${decodedBytes.toString()} bytes, over the ${options.maxDecodedBytes.toString()} the viewer reads.`,
      )
    )
  }

  const passes = header.interlaced
    ? ADAM7_PASSES.map((pass) => ({
        ...pass,
        width: Math.max(0, Math.ceil((header.width - pass.x) / pass.dx)),
        height: Math.max(0, Math.ceil((header.height - pass.y) / pass.dy)),
      })).filter((pass) => pass.width > 0 && pass.height > 0)
    : [{ x: 0, y: 0, dx: 1, dy: 1, width: header.width, height: header.height }]
  const filteredBytes = passes.reduce(
    (total, pass) => total + pass.height * (1 + pngRowBytes(header, pass.width)),
    0,
  )
  const filtered = new Uint8Array(filteredBytes)
  const inflated = await inflateInto(file.data, filtered)

  if (inflated < filteredBytes) {
    throw new PngFormatError(
      `the image data inflates to ${inflated.toString()} bytes; a ${header.width.toString()} × ${header.height.toString()} image needs ${filteredBytes.toString()}. The file may be cut short.`,
    )
  }

  const data =
    bitsPerSample === 16
      ? new Uint16Array(header.width * header.height * samplesPerPixel)
      : new Uint8Array(header.width * header.height * samplesPerPixel)
  const writeRow = rowWriter(file, samplesPerPixel)
  let offset = 0

  for (const pass of passes) {
    offset = unfilterPass(filtered, offset, header, pass, (row, y) => {
      writeRow(
        row,
        pass.width,
        data,
        ((pass.y + y * pass.dy) * header.width + pass.x) * samplesPerPixel,
        pass.dx * samplesPerPixel,
      )
    })
  }

  return {
    pixels: {
      width: header.width,
      height: header.height,
      samplesPerPixel,
      bitsPerSample,
      data,
    },
    ...(file.physical?.unitIsMetre === true &&
    file.physical.pixelsPerUnitX > 0 &&
    file.physical.pixelsPerUnitY > 0
      ? {
          pixelsPerMetre: {
            x: file.physical.pixelsPerUnitX,
            y: file.physical.pixelsPerUnitY,
          },
        }
      : {}),
  }
}

// Inflates the zlib stream the chunks hold into `target`, stopping once it
// is full; returns the bytes written. A stream that fails after filling it
// (a missing checksum) is taken as read.
async function inflateInto(
  chunks: readonly Uint8Array[],
  target: Uint8Array,
): Promise<number> {
  if (typeof DecompressionStream !== 'function') {
    throw new PngFormatError(
      'this browser cannot inflate the image data (no DecompressionStream).',
    )
  }

  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }

      controller.close()
    },
  })
  const reader = source
    .pipeThrough(
      new DecompressionStream('deflate') as unknown as ReadableWritablePair<
        Uint8Array,
        Uint8Array
      >,
    )
    .getReader()
  let offset = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        break
      }

      const room = target.byteLength - offset

      if (value.byteLength >= room) {
        target.set(value.subarray(0, room), offset)
        offset += room
        await reader.cancel().catch(() => undefined)
        break
      }

      target.set(value, offset)
      offset += value.byteLength
    }
  } catch (cause) {
    if (offset < target.byteLength) {
      throw new PngFormatError(
        `the image data could not be inflated (${cause instanceof Error ? cause.message : String(cause)}).`,
      )
    }
  }

  return offset
}

// Unfilters a pass's rows in place, from `offset`, and hands each to `row`;
// returns where the next pass starts.
function unfilterPass(
  filtered: Uint8Array,
  offset: number,
  header: PngHeader,
  pass: PngPass,
  row: (row: Uint8Array, y: number) => void,
): number {
  const rowBytes = pngRowBytes(header, pass.width)
  // Bytes from a byte to the same byte of the pixel before it; 1 below 8 bits.
  const pixelBytes = Math.max(
    1,
    (pngStoredSamples(header.colorType) * header.bitDepth) / 8,
  )
  let previous: Uint8Array | undefined

  for (let y = 0; y < pass.height; y += 1) {
    const filter = filtered[offset] ?? 0
    const current = filtered.subarray(offset + 1, offset + 1 + rowBytes)

    unfilterRow(filter, current, previous, pixelBytes, y)
    row(current, y)
    previous = current
    offset += 1 + rowBytes
  }

  return offset
}

function unfilterRow(
  filter: number,
  row: Uint8Array,
  previous: Uint8Array | undefined,
  pixelBytes: number,
  y: number,
): void {
  const length = row.length

  switch (filter) {
    case 0:
      return
    case 1:
      for (let index = pixelBytes; index < length; index += 1) {
        row[index] = ((row[index] ?? 0) + (row[index - pixelBytes] ?? 0)) & 0xff
      }
      return
    case 2:
      if (previous === undefined) {
        return
      }

      for (let index = 0; index < length; index += 1) {
        row[index] = ((row[index] ?? 0) + (previous[index] ?? 0)) & 0xff
      }
      return
    case 3:
      for (let index = 0; index < length; index += 1) {
        const left = index >= pixelBytes ? (row[index - pixelBytes] ?? 0) : 0
        const up = previous?.[index] ?? 0

        row[index] = ((row[index] ?? 0) + ((left + up) >> 1)) & 0xff
      }
      return
    case 4:
      for (let index = 0; index < length; index += 1) {
        const left = index >= pixelBytes ? (row[index - pixelBytes] ?? 0) : 0
        const up = previous?.[index] ?? 0
        const upLeft = index >= pixelBytes ? (previous?.[index - pixelBytes] ?? 0) : 0

        row[index] = ((row[index] ?? 0) + paeth(left, up, upLeft)) & 0xff
      }
      return
    default:
      throw new PngFormatError(
        `row ${y.toString()} names filter type ${filter.toString()}; PNG defines 0 to 4.`,
      )
  }
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const toLeft = Math.abs(estimate - left)
  const toUp = Math.abs(estimate - up)
  const toUpLeft = Math.abs(estimate - upLeft)

  if (toLeft <= toUp && toLeft <= toUpLeft) {
    return left
  }

  return toUp <= toUpLeft ? up : upLeft
}

type RowWriter = (
  row: Uint8Array,
  width: number,
  data: Uint8Array | Uint16Array,
  // The first sample written, and from one pixel's to the next's.
  start: number,
  step: number,
) => void

// Writes an unfiltered row's pixels out as the decoder's samples.
function rowWriter(file: PngFile, samplesPerPixel: number): RowWriter {
  const { colorType, bitDepth } = file.header
  const stored = pngStoredSamples(colorType)

  if (colorType === PNG_COLOR_PALETTE) {
    return paletteRowWriter(file, samplesPerPixel)
  }

  if (bitDepth < 8) {
    // Grey only: samples packed most significant bits first.
    const scale = 255 / (2 ** bitDepth - 1)
    const mask = 2 ** bitDepth - 1

    return (row, width, data, start, step) => {
      for (let x = 0; x < width; x += 1) {
        const bit = x * bitDepth
        const value = ((row[bit >> 3] ?? 0) >> (8 - bitDepth - (bit & 7))) & mask

        data[start + x * step] = Math.round(value * scale)
      }
    }
  }

  // A grey image's alpha is left out: the samples kept are the first
  // `samplesPerPixel` of each pixel's `stored`.
  if (bitDepth === 16) {
    return (row, width, data, start, step) => {
      for (let x = 0; x < width; x += 1) {
        const source = x * stored * 2
        const target = start + x * step

        for (let sample = 0; sample < samplesPerPixel; sample += 1) {
          data[target + sample] =
            ((row[source + sample * 2] ?? 0) << 8) | (row[source + sample * 2 + 1] ?? 0)
        }
      }
    }
  }

  return (row, width, data, start, step) => {
    if (stored === samplesPerPixel && step === samplesPerPixel) {
      data.set(row.subarray(0, width * stored), start)
      return
    }

    for (let x = 0; x < width; x += 1) {
      const source = x * stored
      const target = start + x * step

      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        data[target + sample] = row[source + sample] ?? 0
      }
    }
  }
}

function paletteRowWriter(file: PngFile, samplesPerPixel: number): RowWriter {
  const { bitDepth } = file.header
  const palette = file.palette ?? new Uint8Array(0)
  const alpha = file.paletteAlpha
  const entries = Math.floor(palette.length / 3)
  const mask = 2 ** bitDepth - 1

  return (row, width, data, start, step) => {
    for (let x = 0; x < width; x += 1) {
      const bit = x * bitDepth
      const index =
        bitDepth === 8
          ? (row[x] ?? 0)
          : ((row[bit >> 3] ?? 0) >> (8 - bitDepth - (bit & 7))) & mask
      const target = start + x * step

      // An index past the palette's end is drawn black, as browsers draw it.
      if (index < entries) {
        data[target] = palette[index * 3] ?? 0
        data[target + 1] = palette[index * 3 + 1] ?? 0
        data[target + 2] = palette[index * 3 + 2] ?? 0
      } else {
        data[target] = 0
        data[target + 1] = 0
        data[target + 2] = 0
      }

      if (samplesPerPixel === 4) {
        data[target + 3] = alpha?.[index] ?? 255
      }
    }
  }
}

function paletteHasAlpha(alpha: Uint8Array | undefined): boolean {
  return alpha !== undefined && alpha.some((value) => value < 255)
}
