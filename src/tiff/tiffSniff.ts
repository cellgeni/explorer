// Recognises a TIFF file, and an NDPI among TIFFs, from a few of its bytes,
// for an address whose name does not say what the file is. The header of a
// classic TIFF gives the first IFD's offset, and an NDPI marks itself with a
// private tag in that IFD. NanoZoomer writes the first IFD after the first
// level's whole JPEG, hundreds of megabytes in, so the IFD is a second small
// read rather than part of the first.
import { NDPI_FORMAT_FLAG_TAG } from './ndpi'

export type SniffedTiffKind = 'tiff' | 'ndpi'

// Reads `length` bytes of the file from `start`; null when the host does not
// answer with that range.
export type ReadSniffRange = (start: number, length: number) => Promise<Uint8Array | null>

// The byte order mark, the version and the first IFD's offset, and the four
// bytes after them, where an NDPI keeps the upper half of that offset.
const HEADER_BYTES = 12
// An IFD is 2 bytes of entry count and 12 per entry: room for 170 entries,
// where NanoZoomer files write about 30.
const IFD_WINDOW_BYTES = 2048
const TIFF_VERSION_CLASSIC = 42
const TIFF_VERSION_BIG = 43
const TIFF_ENTRY_BYTES = 12
// TIFF's data types run from BYTE (1) to the BigTIFF 64-bit ones (18).
const TIFF_TYPE_MAX = 18

export interface SniffedTiffHeader {
  readonly littleEndian: boolean
  readonly bigTiff: boolean
  // Where the first IFD may start, most likely first: the 4-byte offset, then
  // the 8-byte one NDPI files over 4 GB use. Empty for BigTIFF.
  readonly ifdOffsets: readonly number[]
}

export function readTiffHeader(bytes: Uint8Array): SniffedTiffHeader | null {
  if (bytes.length < 8) {
    return null
  }

  const littleEndian = bytes[0] === 0x49 && bytes[1] === 0x49

  if (!littleEndian && !(bytes[0] === 0x4d && bytes[1] === 0x4d)) {
    return null
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(2, littleEndian)

  if (version === TIFF_VERSION_BIG) {
    return { littleEndian, bigTiff: true, ifdOffsets: [] }
  }

  if (version !== TIFF_VERSION_CLASSIC) {
    return null
  }

  const low = view.getUint32(4, littleEndian)
  const high = bytes.length >= HEADER_BYTES ? view.getUint32(8, littleEndian) : 0
  const wide = high * 2 ** 32 + low

  return {
    littleEndian,
    bigTiff: false,
    ifdOffsets: high === 0 || !Number.isSafeInteger(wide) ? [low] : [low, wide],
  }
}

// What the bytes at an IFD's offset are: an NDPI's, another TIFF's, or not
// an IFD (an offset that lands in image data, say). An IFD's entries must
// each have a TIFF data type, which data seldom does for every one.
export function scanFirstIfd(
  bytes: Uint8Array,
  littleEndian: boolean,
): SniffedTiffKind | 'invalid' {
  if (bytes.length < 2) {
    return 'invalid'
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries = Math.min(
    view.getUint16(0, littleEndian),
    Math.floor((bytes.length - 2) / TIFF_ENTRY_BYTES),
  )

  if (entries === 0) {
    return 'invalid'
  }

  let ndpi = false

  for (let index = 0; index < entries; index += 1) {
    const entry = 2 + index * TIFF_ENTRY_BYTES
    const type = view.getUint16(entry + 2, littleEndian)

    if (type < 1 || type > TIFF_TYPE_MAX) {
      return 'invalid'
    }

    if (view.getUint16(entry, littleEndian) === NDPI_FORMAT_FLAG_TAG) {
      ndpi = true
    }
  }

  return ndpi ? 'ndpi' : 'tiff'
}

// The kind of TIFF a file is, or null when its first bytes are not a TIFF
// header. One read, plus one for a classic TIFF's first IFD (two when an NDPI
// over 4 GB keeps its offset in 8 bytes). A header whose IFD cannot be read
// is still a TIFF.
export async function sniffTiffKind(
  read: ReadSniffRange,
): Promise<SniffedTiffKind | null> {
  const header = readTiffHeader((await read(0, HEADER_BYTES)) ?? new Uint8Array(0))

  if (header === null) {
    return null
  }

  for (const offset of header.ifdOffsets) {
    const bytes = await read(offset, IFD_WINDOW_BYTES)
    const scan = bytes === null ? 'invalid' : scanFirstIfd(bytes, header.littleEndian)

    if (scan !== 'invalid') {
      return scan
    }
  }

  return 'tiff'
}
