// The chunks of a PNG file (ISO/IEC 15948, the W3C PNG specification) that
// the viewer reads: the header, the palette and its transparency, the
// physical pixel size and the image data. Other chunks, text and colour
// profiles among them, are skipped, and an APNG is read as its default
// image. CRCs are not checked.

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

export const PNG_COLOR_GRAY = 0
export const PNG_COLOR_RGB = 2
export const PNG_COLOR_PALETTE = 3
export const PNG_COLOR_GRAY_ALPHA = 4
export const PNG_COLOR_RGBA = 6

// Bit depths each colour type allows.
const ALLOWED_BIT_DEPTHS: ReadonlyMap<number, readonly number[]> = new Map([
  [PNG_COLOR_GRAY, [1, 2, 4, 8, 16]],
  [PNG_COLOR_RGB, [8, 16]],
  [PNG_COLOR_PALETTE, [1, 2, 4, 8]],
  [PNG_COLOR_GRAY_ALPHA, [8, 16]],
  [PNG_COLOR_RGBA, [8, 16]],
])

// Samples per pixel as stored, by colour type.
const STORED_SAMPLES: ReadonlyMap<number, number> = new Map([
  [PNG_COLOR_GRAY, 1],
  [PNG_COLOR_RGB, 3],
  [PNG_COLOR_PALETTE, 1],
  [PNG_COLOR_GRAY_ALPHA, 2],
  [PNG_COLOR_RGBA, 4],
])

export class PngFormatError extends Error {
  constructor(message: string) {
    super(`PNG: ${message}`)
    this.name = 'PngFormatError'
  }
}

export interface PngHeader {
  readonly width: number
  readonly height: number
  readonly bitDepth: number
  readonly colorType: number
  readonly interlaced: boolean
}

export interface PngFile {
  readonly header: PngHeader
  // RGB triples, for a palette image.
  readonly palette?: Uint8Array
  // Alpha of the first palette entries (tRNS); the rest are opaque.
  readonly paletteAlpha?: Uint8Array
  // pHYs: pixels per unit along x and y, in metres when `unitIsMetre`, else
  // only their ratio is known.
  readonly physical?: {
    readonly pixelsPerUnitX: number
    readonly pixelsPerUnitY: number
    readonly unitIsMetre: boolean
  }
  // The IDAT chunks' data, one zlib stream once joined.
  readonly data: readonly Uint8Array[]
}

export function isPngFile(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
}

export function pngStoredSamples(colorType: number): number {
  return STORED_SAMPLES.get(colorType) ?? 1
}

// Bytes of one row of `width` pixels as stored, before its filter byte.
export function pngRowBytes(header: PngHeader, width: number): number {
  return Math.ceil((width * pngStoredSamples(header.colorType) * header.bitDepth) / 8)
}

export function readPngFile(bytes: Uint8Array): PngFile {
  if (!isPngFile(bytes)) {
    throw new PngFormatError('the file does not start with the PNG signature.')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const data: Uint8Array[] = []
  let header: PngHeader | undefined
  let palette: Uint8Array | undefined
  let paletteAlpha: Uint8Array | undefined
  let physical: PngFile['physical']
  let offset = PNG_SIGNATURE.length
  let ended = false

  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const start = offset + 8
    const end = start + length

    if (end > bytes.byteLength) {
      // A file cut short: what came before the cut is kept, as image data
      // that may still inflate to the whole image.
      if (type === 'IDAT') {
        data.push(bytes.subarray(start))
      }

      break
    }

    const body = bytes.subarray(start, end)

    if (header === undefined && type !== 'IHDR') {
      throw new PngFormatError(
        type === 'CgBI'
          ? 'the file is an Apple-optimised PNG (CgBI), which only Apple’s tools read; save it again as a standard PNG.'
          : `the first chunk is ${type}, not IHDR.`,
      )
    }

    if (type === 'IHDR') {
      header = readHeader(body)
    } else if (type === 'PLTE') {
      palette = body
    } else if (type === 'tRNS') {
      paletteAlpha = body
    } else if (type === 'pHYs' && length >= 9) {
      physical = {
        pixelsPerUnitX: view.getUint32(start),
        pixelsPerUnitY: view.getUint32(start + 4),
        unitIsMetre: bytes[start + 8] === 1,
      }
    } else if (type === 'IDAT') {
      data.push(body)
    } else if (type === 'IEND') {
      ended = true
      break
    }

    // The CRC follows the data.
    offset = end + 4
  }

  if (header === undefined) {
    throw new PngFormatError('the file has no IHDR chunk.')
  }

  if (data.length === 0) {
    throw new PngFormatError(
      ended
        ? 'the file has no image data (IDAT).'
        : 'the file ends before its image data.',
    )
  }

  if (header.colorType === PNG_COLOR_PALETTE && palette === undefined) {
    throw new PngFormatError('the palette image has no palette (PLTE).')
  }

  return {
    header,
    ...(palette === undefined ? {} : { palette }),
    // Transparency is only read for palette images; a grey or RGB image's
    // transparent colour is not drawn transparent.
    ...(paletteAlpha === undefined || header.colorType !== PNG_COLOR_PALETTE
      ? {}
      : { paletteAlpha }),
    ...(physical === undefined ? {} : { physical }),
    data,
  }
}

function readHeader(body: Uint8Array): PngHeader {
  if (body.byteLength < 13) {
    throw new PngFormatError('the IHDR chunk is too short.')
  }

  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const width = view.getUint32(0)
  const height = view.getUint32(4)
  const bitDepth = body[8] ?? 0
  const colorType = body[9] ?? 0
  const compression = body[10] ?? 0
  const filter = body[11] ?? 0
  const interlace = body[12] ?? 0
  const allowed = ALLOWED_BIT_DEPTHS.get(colorType)

  if (width === 0 || height === 0) {
    throw new PngFormatError(`the image is ${width.toString()} × ${height.toString()}.`)
  }

  if (allowed === undefined) {
    throw new PngFormatError(
      `colour type ${colorType.toString()} is not a PNG colour type.`,
    )
  }

  if (!allowed.includes(bitDepth)) {
    throw new PngFormatError(
      `colour type ${colorType.toString()} cannot have ${bitDepth.toString()}-bit samples.`,
    )
  }

  if (compression !== 0 || filter !== 0 || interlace > 1) {
    throw new PngFormatError(
      `the header names compression ${compression.toString()}, filter method ${filter.toString()} and interlace ${interlace.toString()}; PNG defines only 0, 0 and 0 or 1.`,
    )
  }

  return { width, height, bitDepth, colorType, interlaced: interlace === 1 }
}
