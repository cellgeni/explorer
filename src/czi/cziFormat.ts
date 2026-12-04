// The Zeiss CZI (ZISRAW) container. A file is a run of segments, each a
// 32-byte header (a 16-byte ASCII id, then the allocated and the used size of
// its data, both int64) followed by its data. The file header segment, at
// offset 0, gives where the subblock directory and the metadata segment are.
// The directory lists every subblock (one image frame: a tile of a mosaic, a
// plane of a stack, or a reduced copy for a pyramid) with its pixel type,
// compression, file position and coordinates on each dimension (X, Y, C, Z,
// T, S for scene, M for mosaic tile, and others). A subblock segment repeats
// its directory entry, pads it to 256 bytes, then holds its own metadata,
// its pixels and its attachments. All numbers are little-endian. The layout
// follows Zeiss's published CZI specification, as libCZI reads it.

export const CZI_SEGMENT_HEADER_BYTES = 32
// A directory entry's fixed part (schema, pixel type, file position, file
// part, compression, pyramid type, spare bytes, dimension count), then 20
// bytes per dimension.
const DIRECTORY_ENTRY_BYTES = 32
const DIMENSION_ENTRY_BYTES = 20
// The directory segment's entry count and reserved bytes before its entries.
const DIRECTORY_PREAMBLE_BYTES = 128
// A subblock's sizes and directory entry are padded to at least this much.
const SUBBLOCK_HEADER_MIN_BYTES = 256
// The metadata segment's sizes and reserved bytes before its XML.
const METADATA_PREAMBLE_BYTES = 256

export class CziFormatError extends Error {
  override readonly name = 'CziFormatError'
}

export interface CziSegmentHeader {
  readonly id: string
  readonly allocatedSize: number
  readonly usedSize: number
}

export interface CziFileHeader {
  readonly major: number
  readonly minor: number
  readonly primaryFileGuid: string
  readonly fileGuid: string
  // 0 for a file that is not one part of a multi-file CZI.
  readonly filePart: number
  // 0 when the segment is absent.
  readonly directoryPosition: number
  readonly metadataPosition: number
  readonly attachmentDirectoryPosition: number
  readonly updatePending: boolean
}

export interface CziPixelType {
  readonly name: string
  readonly samplesPerPixel: number
  readonly bitsPerSample: number
  // Samples stored blue, green, red.
  readonly bgr: boolean
  readonly float: boolean
}

// Pixel types by their code in a directory entry.
export const CZI_PIXEL_TYPES: ReadonlyMap<number, CziPixelType> = new Map([
  [0, pixelType('Gray8', 1, 8)],
  [1, pixelType('Gray16', 1, 16)],
  [2, pixelType('Gray32Float', 1, 32, { float: true })],
  [3, pixelType('Bgr24', 3, 8, { bgr: true })],
  [4, pixelType('Bgr48', 3, 16, { bgr: true })],
  [8, pixelType('Bgr96Float', 3, 32, { bgr: true, float: true })],
  [9, pixelType('Bgra32', 4, 8, { bgr: true })],
  [10, pixelType('Gray64ComplexFloat', 2, 32, { float: true })],
  [11, pixelType('Bgr192ComplexFloat', 6, 32, { bgr: true, float: true })],
  [12, pixelType('Gray32', 1, 32)],
  [13, pixelType('Gray64', 1, 64)],
])

function pixelType(
  name: string,
  samplesPerPixel: number,
  bitsPerSample: number,
  flags: { readonly bgr?: boolean; readonly float?: boolean } = {},
): CziPixelType {
  return {
    name,
    samplesPerPixel,
    bitsPerSample,
    bgr: flags.bgr ?? false,
    float: flags.float ?? false,
  }
}

export const CZI_COMPRESSION_NONE = 0
export const CZI_COMPRESSION_JPEG = 1
export const CZI_COMPRESSION_LZW = 2
export const CZI_COMPRESSION_JPEG_XR = 4
export const CZI_COMPRESSION_ZSTD0 = 5
export const CZI_COMPRESSION_ZSTD1 = 6

// What a compression code is called in messages.
export function cziCompressionName(code: number): string {
  switch (code) {
    case CZI_COMPRESSION_NONE:
      return 'none'
    case CZI_COMPRESSION_JPEG:
      return 'JPEG'
    case CZI_COMPRESSION_LZW:
      return 'LZW'
    case CZI_COMPRESSION_JPEG_XR:
      return 'JPEG XR'
    case CZI_COMPRESSION_ZSTD0:
    case CZI_COMPRESSION_ZSTD1:
      return 'Zstandard'
    default:
      return `code ${code.toString()}`
  }
}

export interface CziDimension {
  // Where the subblock starts on the dimension, and how far it spans, in
  // the full-resolution image's pixels for X and Y.
  readonly start: number
  readonly size: number
  // The pixels stored along X or Y: less than `size` for a pyramid's reduced
  // copy. Other dimensions store `size`.
  readonly storedSize: number
}

export interface CziDirectoryEntry {
  // The pixel type and compression codes, as stored.
  readonly pixelType: number
  readonly compression: number
  // Where the subblock's segment starts.
  readonly filePosition: number
  readonly filePart: number
  // 0 none, 1 single subblock, 2 multi-subblock: set on a pyramid's reduced
  // copies by some writers.
  readonly pyramidType: number
  // By dimension name (X, Y, C, Z, T, S, M, B, H, R, I, V).
  readonly dimensions: ReadonlyMap<string, CziDimension>
}

export function readCziSegmentHeader(bytes: Uint8Array, offset = 0): CziSegmentHeader {
  if (bytes.byteLength < offset + CZI_SEGMENT_HEADER_BYTES) {
    throw new CziFormatError('The CZI segment header is cut short.')
  }

  const view = dataView(bytes)

  return {
    id: asciiString(bytes, offset, 16),
    allocatedSize: safeInt64(view, offset + 16, 'segment size'),
    usedSize: safeInt64(view, offset + 24, 'segment size'),
  }
}

// The file header segment, at the start of the file.
export function readCziFileHeader(bytes: Uint8Array): CziFileHeader {
  const segment = readCziSegmentHeader(bytes)

  if (segment.id !== 'ZISRAWFILE') {
    throw new CziFormatError(
      'Not a CZI file: it does not start with a ZISRAWFILE segment.',
    )
  }

  const data = CZI_SEGMENT_HEADER_BYTES

  if (bytes.byteLength < data + 80) {
    throw new CziFormatError('The CZI file header is cut short.')
  }

  const view = dataView(bytes)

  return {
    major: view.getInt32(data, true),
    minor: view.getInt32(data + 4, true),
    primaryFileGuid: guidString(bytes, data + 16),
    fileGuid: guidString(bytes, data + 32),
    filePart: view.getInt32(data + 48, true),
    directoryPosition: safeInt64(view, data + 52, 'directory position'),
    metadataPosition: safeInt64(view, data + 60, 'metadata position'),
    updatePending: view.getInt32(data + 68, true) !== 0,
    attachmentDirectoryPosition: safeInt64(
      view,
      data + 72,
      'attachment directory position',
    ),
  }
}

// How many bytes of the directory segment, from its start, hold its header,
// preamble and the entry count.
const CZI_DIRECTORY_HEADER_BYTES = CZI_SEGMENT_HEADER_BYTES + DIRECTORY_PREAMBLE_BYTES

// The directory segment's size from its header: the bytes to read from its
// start for every entry.
export function cziSegmentByteLength(segment: CziSegmentHeader): number {
  return (
    CZI_SEGMENT_HEADER_BYTES +
    (segment.usedSize > 0 ? segment.usedSize : segment.allocatedSize)
  )
}

// The directory segment, from its start: every subblock's entry.
export function readCziDirectory(bytes: Uint8Array): readonly CziDirectoryEntry[] {
  const segment = readCziSegmentHeader(bytes)

  if (segment.id !== 'ZISRAWDIRECTORY') {
    throw new CziFormatError(
      `The CZI directory position holds a ${segment.id || 'blank'} segment, not ZISRAWDIRECTORY.`,
    )
  }

  if (bytes.byteLength < CZI_DIRECTORY_HEADER_BYTES) {
    throw new CziFormatError('The CZI directory is cut short.')
  }

  const view = dataView(bytes)
  const count = view.getInt32(CZI_SEGMENT_HEADER_BYTES, true)

  if (count < 0) {
    throw new CziFormatError('The CZI directory gives a negative entry count.')
  }

  const entries: CziDirectoryEntry[] = []
  let offset = CZI_DIRECTORY_HEADER_BYTES

  for (let index = 0; index < count; index += 1) {
    const read = readDirectoryEntry(bytes, view, offset)
    entries.push(read.entry)
    offset = read.next
  }

  return entries
}

function readDirectoryEntry(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
): { readonly entry: CziDirectoryEntry; readonly next: number } {
  if (bytes.byteLength < offset + DIRECTORY_ENTRY_BYTES) {
    throw new CziFormatError('The CZI directory is cut short.')
  }

  const schema = asciiString(bytes, offset, 2)

  if (schema !== 'DV') {
    throw new CziFormatError(
      `The CZI directory has an entry of schema "${schema}"; only "DV" entries are read.`,
    )
  }

  const dimensionCount = view.getInt32(offset + 28, true)
  const next = offset + cziDirectoryEntryByteLength(dimensionCount)

  if (dimensionCount < 0 || bytes.byteLength < next) {
    throw new CziFormatError('The CZI directory is cut short.')
  }

  const dimensions = new Map<string, CziDimension>()

  for (let index = 0; index < dimensionCount; index += 1) {
    const at = offset + DIRECTORY_ENTRY_BYTES + index * DIMENSION_ENTRY_BYTES
    const size = view.getInt32(at + 8, true)
    const storedSize = view.getInt32(at + 16, true)

    dimensions.set(asciiString(bytes, at, 4), {
      start: view.getInt32(at + 4, true),
      size,
      // Writers may leave it 0 where nothing is reduced.
      storedSize: storedSize > 0 ? storedSize : size,
    })
  }

  return {
    entry: {
      pixelType: view.getInt32(offset + 2, true),
      filePosition: safeInt64(view, offset + 6, 'subblock position'),
      filePart: view.getInt32(offset + 14, true),
      compression: view.getInt32(offset + 18, true),
      pyramidType: view.getUint8(offset + 22),
      dimensions,
    },
    next,
  }
}

export function cziDirectoryEntryByteLength(dimensionCount: number): number {
  return DIRECTORY_ENTRY_BYTES + dimensionCount * DIMENSION_ENTRY_BYTES
}

// The bytes from a subblock segment's start that hold its sizes and padded
// directory entry, given the entry's dimension count.
export function cziSubBlockHeaderByteLength(dimensionCount: number): number {
  return CZI_SEGMENT_HEADER_BYTES + subBlockHeaderDataBytes(dimensionCount)
}

function subBlockHeaderDataBytes(dimensionCount: number): number {
  return Math.max(
    SUBBLOCK_HEADER_MIN_BYTES,
    16 + cziDirectoryEntryByteLength(dimensionCount),
  )
}

export interface CziSubBlockHeader {
  readonly metadataSize: number
  readonly attachmentSize: number
  readonly dataSize: number
  // From the segment's start to its pixels.
  readonly dataOffset: number
}

// A subblock segment's start (at least cziSubBlockHeaderByteLength bytes):
// where its pixels are and how many bytes they take.
export function readCziSubBlockHeader(bytes: Uint8Array): CziSubBlockHeader {
  const segment = readCziSegmentHeader(bytes)

  if (segment.id !== 'ZISRAWSUBBLOCK') {
    throw new CziFormatError(
      `The CZI directory points at a ${segment.id || 'blank'} segment, not ZISRAWSUBBLOCK.`,
    )
  }

  const data = CZI_SEGMENT_HEADER_BYTES

  if (bytes.byteLength < data + 16 + DIRECTORY_ENTRY_BYTES) {
    throw new CziFormatError('The CZI subblock header is cut short.')
  }

  const view = dataView(bytes)
  const metadataSize = view.getInt32(data, true)
  const attachmentSize = view.getInt32(data + 4, true)
  const dataSize = safeInt64(view, data + 8, 'subblock data size')
  const dimensionCount = view.getInt32(data + 16 + 28, true)

  if (metadataSize < 0 || attachmentSize < 0 || dimensionCount < 0) {
    throw new CziFormatError('The CZI subblock header gives a negative size.')
  }

  return {
    metadataSize,
    attachmentSize,
    dataSize,
    dataOffset: data + subBlockHeaderDataBytes(dimensionCount) + metadataSize,
  }
}

// Bytes from the metadata segment's start to its XML.
export const CZI_METADATA_XML_OFFSET = CZI_SEGMENT_HEADER_BYTES + METADATA_PREAMBLE_BYTES

// The metadata segment's start: the XML's size, which follows at
// CZI_METADATA_XML_OFFSET.
export function readCziMetadataHeader(bytes: Uint8Array): { readonly xmlSize: number } {
  const segment = readCziSegmentHeader(bytes)

  if (segment.id !== 'ZISRAWMETADATA') {
    throw new CziFormatError(
      `The CZI metadata position holds a ${segment.id || 'blank'} segment, not ZISRAWMETADATA.`,
    )
  }

  if (bytes.byteLength < CZI_SEGMENT_HEADER_BYTES + 8) {
    throw new CziFormatError('The CZI metadata segment is cut short.')
  }

  const xmlSize = dataView(bytes).getInt32(CZI_SEGMENT_HEADER_BYTES, true)

  if (xmlSize < 0) {
    throw new CziFormatError('The CZI metadata segment gives a negative size.')
  }

  return { xmlSize }
}

// A Zstd1 subblock's data starts with a header: its own length in bytes,
// then chunks, of which type 1 says whether 16-bit samples were split into
// their low bytes followed by their high bytes before compression.
export function readCziZstd1Header(bytes: Uint8Array): {
  readonly payloadOffset: number
  readonly hiLoByteUnpack: boolean
} {
  const headerSize = bytes[0]

  if (headerSize === undefined || headerSize < 1 || headerSize > bytes.byteLength) {
    throw new CziFormatError('The Zstandard subblock header is cut short.')
  }

  let hiLoByteUnpack = false
  let offset = 1

  while (offset < headerSize) {
    const chunk = bytes[offset]

    if (chunk !== 1 || offset + 1 >= headerSize) {
      throw new CziFormatError(
        `The Zstandard subblock header has a chunk of type ${String(chunk)}, which the viewer does not read.`,
      )
    }

    hiLoByteUnpack = ((bytes[offset + 1] ?? 0) & 1) === 1
    offset += 2
  }

  return { payloadOffset: headerSize, hiLoByteUnpack }
}

// Undoes the Zstd1 byte split: the first half holds each 16-bit sample's
// low byte, the second half its high byte.
export function interleaveCziHiLoBytes(bytes: Uint8Array): Uint8Array {
  const half = Math.floor(bytes.byteLength / 2)
  const output = new Uint8Array(half * 2)

  for (let index = 0; index < half; index += 1) {
    output[index * 2] = bytes[index] ?? 0
    output[index * 2 + 1] = bytes[half + index] ?? 0
  }

  return output
}

function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function safeInt64(view: DataView, offset: number, what: string): number {
  const value = view.getBigInt64(offset, true)

  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CziFormatError(`The CZI ${what} is out of range.`)
  }

  return Number(value)
}

// An ASCII field, up to its first NUL.
function asciiString(bytes: Uint8Array, offset: number, length: number): string {
  let text = ''

  for (let index = offset; index < offset + length; index += 1) {
    const code = bytes[index] ?? 0

    if (code === 0) {
      break
    }

    text += String.fromCharCode(code)
  }

  return text
}

function guidString(bytes: Uint8Array, offset: number): string {
  return Array.from(bytes.subarray(offset, offset + 16), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
