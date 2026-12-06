// The marker segments of a JPEG file that the viewer reads before decoding
// it: the frame (size, components, precision and coding process), the JFIF
// and Exif resolution, and the Exif orientation.

const SOI = 0xd8
const EOI = 0xd9
const SOS = 0xda
const APP0 = 0xe0
const APP1 = 0xe1
// Start-of-frame markers are 0xC0–0xCF, except DHT, JPG and DAC.
const NOT_FRAME_MARKERS = new Set([0xc4, 0xc8, 0xcc])

const EXIF_ORIENTATION = 0x0112
const EXIF_X_RESOLUTION = 0x011a
const EXIF_Y_RESOLUTION = 0x011b
const EXIF_RESOLUTION_UNIT = 0x0128

export class JpegFileError extends Error {
  constructor(message: string) {
    super(`JPEG: ${message}`)
    this.name = 'JpegFileError'
  }
}

// How the frame is coded, by its start-of-frame marker.
export type JpegProcess =
  'baseline' | 'extended' | 'progressive' | 'lossless' | 'hierarchical' | 'arithmetic'

export interface JpegResolution {
  readonly x: number
  readonly y: number
  // What `x` and `y` count pixels per.
  readonly unit: 'inch' | 'centimetre'
  readonly source: 'JFIF' | 'Exif'
}

export interface JpegFileInfo {
  readonly width: number
  readonly height: number
  readonly components: number
  readonly precision: number
  readonly process: JpegProcess
  // Exif orientation, 1 to 8; 1 (as stored) when the file gives none.
  readonly orientation: number
  readonly resolution?: JpegResolution
  // Where the Exif segment is, so that a browser given the file without it
  // does not turn the image itself.
  readonly exifSegment?: { readonly start: number; readonly end: number }
}

export function isJpegFile(bytes: Uint8Array): boolean {
  return bytes[0] === 0xff && bytes[1] === SOI && bytes[2] === 0xff
}

export function readJpegFileInfo(bytes: Uint8Array): JpegFileInfo {
  if (!isJpegFile(bytes)) {
    throw new JpegFileError('the file does not start with a JPEG start-of-image marker.')
  }

  let position = 2
  let frame:
    | Pick<JpegFileInfo, 'width' | 'height' | 'components' | 'precision' | 'process'>
    | undefined
  let jfif: JpegResolution | undefined
  let exif: { readonly orientation?: number; readonly resolution?: JpegResolution } = {}
  let exifSegment: JpegFileInfo['exifSegment']

  while (position + 4 <= bytes.length && frame === undefined) {
    if (bytes[position] !== 0xff) {
      throw new JpegFileError(
        `no marker where one should start, at byte ${position.toString()}.`,
      )
    }

    const marker = bytes[position + 1] ?? 0

    // Fill bytes before a marker.
    if (marker === 0xff) {
      position += 1
      continue
    }

    if (marker === SOS || marker === EOI) {
      break
    }

    const length = readUint16(bytes, position + 2)
    const body = bytes.subarray(
      position + 4,
      Math.min(bytes.length, position + 2 + length),
    )

    if (marker >= 0xc0 && marker <= 0xcf && !NOT_FRAME_MARKERS.has(marker)) {
      frame = readFrame(marker, body)
    } else if (marker === APP0 && startsWith(body, 'JFIF\0')) {
      jfif = readJfifResolution(body)
    } else if (
      marker === APP1 &&
      startsWith(body, 'Exif\0\0') &&
      exifSegment === undefined
    ) {
      exif = readExif(body.subarray(6))
      exifSegment = { start: position, end: position + 2 + length }
    }

    position += 2 + length
  }

  if (frame === undefined) {
    throw new JpegFileError('the file has no frame header before its image data.')
  }

  if (frame.width === 0 || frame.height === 0) {
    throw new JpegFileError(
      `the frame is ${frame.width.toString()} × ${frame.height.toString()}; a height given later (DNL) is not read.`,
    )
  }

  const resolution = jfif ?? exif.resolution

  return {
    ...frame,
    orientation: exif.orientation ?? 1,
    ...(resolution === undefined ? {} : { resolution }),
    ...(exifSegment === undefined ? {} : { exifSegment }),
  }
}

// Whether a file's orientation swaps its width and height.
export function jpegOrientationSwapsAxes(orientation: number): boolean {
  return orientation >= 5 && orientation <= 8
}

function readFrame(
  marker: number,
  body: Uint8Array,
): Pick<JpegFileInfo, 'width' | 'height' | 'components' | 'precision' | 'process'> {
  if (body.length < 6) {
    throw new JpegFileError('the frame header is cut short.')
  }

  return {
    precision: body[0] ?? 0,
    height: readUint16(body, 1),
    width: readUint16(body, 3),
    components: body[5] ?? 0,
    process: frameProcess(marker),
  }
}

function frameProcess(marker: number): JpegProcess {
  const coding = marker & 0x0f

  if (marker >= 0xc8) {
    return 'arithmetic'
  }

  if (coding >= 5) {
    return 'hierarchical'
  }

  return coding === 0
    ? 'baseline'
    : coding === 1
      ? 'extended'
      : coding === 2
        ? 'progressive'
        : 'lossless'
}

// JFIF's density, when its units are dots per inch (1) or per centimetre
// (2); units 0 give only the pixels' aspect ratio.
function readJfifResolution(body: Uint8Array): JpegResolution | undefined {
  if (body.length < 12) {
    return undefined
  }

  const units = body[7]
  const x = readUint16(body, 8)
  const y = readUint16(body, 10)

  return (units === 1 || units === 2) && x > 0 && y > 0
    ? { x, y, unit: units === 1 ? 'inch' : 'centimetre', source: 'JFIF' }
    : undefined
}

// The orientation and resolution tags of the Exif segment's first IFD (a
// TIFF structure after "Exif\0\0"). A segment that cannot be read gives
// neither.
function readExif(tiff: Uint8Array): {
  readonly orientation?: number
  readonly resolution?: JpegResolution
} {
  if (tiff.length < 8) {
    return {}
  }

  const order = String.fromCharCode(tiff[0] ?? 0, tiff[1] ?? 0)

  if (order !== 'II' && order !== 'MM') {
    return {}
  }

  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const little = order === 'II'
  const ifd = view.getUint32(4, little)

  if (ifd + 2 > tiff.length) {
    return {}
  }

  const count = view.getUint16(ifd, little)
  let orientation: number | undefined
  let x: number | undefined
  let y: number | undefined
  let unit: number | undefined

  for (let entry = 0; entry < count; entry += 1) {
    const at = ifd + 2 + entry * 12

    if (at + 12 > tiff.length) {
      break
    }

    const tag = view.getUint16(at, little)

    if (tag === EXIF_ORIENTATION) {
      orientation = view.getUint16(at + 8, little)
    } else if (tag === EXIF_RESOLUTION_UNIT) {
      unit = view.getUint16(at + 8, little)
    } else if (tag === EXIF_X_RESOLUTION || tag === EXIF_Y_RESOLUTION) {
      const value = readRational(view, view.getUint32(at + 8, little), little)

      if (tag === EXIF_X_RESOLUTION) {
        x = value
      } else {
        y = value
      }
    }
  }

  const resolution: JpegResolution | undefined =
    (unit === 2 || unit === 3) && x !== undefined && x > 0
      ? {
          x,
          y: y !== undefined && y > 0 ? y : x,
          unit: unit === 2 ? 'inch' : 'centimetre',
          source: 'Exif',
        }
      : undefined

  return {
    ...(orientation !== undefined && orientation >= 1 && orientation <= 8
      ? { orientation }
      : {}),
    ...(resolution === undefined ? {} : { resolution }),
  }
}

function readRational(
  view: DataView,
  offset: number,
  little: boolean,
): number | undefined {
  if (offset + 8 > view.byteLength) {
    return undefined
  }

  const numerator = view.getUint32(offset, little)
  const denominator = view.getUint32(offset + 4, little)

  return denominator === 0 ? undefined : numerator / denominator
}

function startsWith(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) {
    return false
  }

  for (let index = 0; index < text.length; index += 1) {
    if (bytes[index] !== text.charCodeAt(index)) {
      return false
    }
  }

  return true
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}
