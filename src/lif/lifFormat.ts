// The Leica LIF container, as liffile and Bio-Formats read it. A file is a
// run of blocks, each starting with the magic number 0x70 (uint32) and a
// uint32 size that readers ignore. The first block holds the XML that
// describes the file: the byte 0x2A, the XML's length in UTF-16 code units
// (uint32), then the XML in UTF-16LE. Every other block is a memory block:
// 0x2A, the size of its data (uint32 in version 1 files, uint64 in version
// 2, the version being the XML root's `Version`), 0x2A, its id's length in
// code units (uint32) and the id in UTF-16LE (`MemBlock_233`), then the
// data. An element of the XML's tree names its memory block by that id, and
// the blocks follow one another in the tree's order. All numbers are
// little-endian.

export const LIF_MAGIC = 0x70
export const LIF_MEMORY_BYTE = 0x2a
// The magic number, the ignored size, 0x2A and the XML's length.
export const LIF_FILE_HEADER_BYTES = 13

export class LifFormatError extends Error {
  override readonly name = 'LifFormatError'
}

export interface LifFileHeader {
  // Where the XML starts and how many bytes it takes.
  readonly xmlOffset: number
  readonly xmlByteLength: number
}

export function readLifFileHeader(bytes: Uint8Array): LifFileHeader {
  if (bytes.byteLength < LIF_FILE_HEADER_BYTES) {
    throw new LifFormatError('The file is too short to be a Leica LIF file.')
  }

  const view = dataView(bytes)

  if (view.getUint32(0, true) !== LIF_MAGIC || view.getUint8(8) !== LIF_MEMORY_BYTE) {
    throw new LifFormatError(
      'The file does not start as a Leica LIF file does (magic number 0x70, then 0x2A).',
    )
  }

  return {
    xmlOffset: LIF_FILE_HEADER_BYTES,
    xmlByteLength: view.getUint32(9, true) * 2,
  }
}

export function decodeLifXml(bytes: Uint8Array): string {
  return new TextDecoder('utf-16le').decode(bytes)
}

// The bytes a memory block's header takes before its data.
export function lifMemoryBlockHeaderByteLength(version: number, id: string): number {
  return 4 + 4 + 1 + sizeFieldBytes(version) + 1 + 4 + 2 * id.length
}

export interface LifMemoryBlockHeader {
  readonly id: string
  // Bytes of data after the header.
  readonly size: number
  readonly headerByteLength: number
}

// A memory block's header at the start of `bytes`; null when the bytes
// there are not one (another block, or the zeros some writers leave at the
// end of the file).
export function readLifMemoryBlockHeader(
  bytes: Uint8Array,
  version: number,
): LifMemoryBlockHeader | null {
  const sizeBytes = sizeFieldBytes(version)
  const idLengthAt = 4 + 4 + 1 + sizeBytes + 1

  if (bytes.byteLength < idLengthAt + 4) {
    return null
  }

  const view = dataView(bytes)

  if (
    view.getUint32(0, true) !== LIF_MAGIC ||
    view.getUint8(8) !== LIF_MEMORY_BYTE ||
    view.getUint8(idLengthAt - 1) !== LIF_MEMORY_BYTE
  ) {
    return null
  }

  const size =
    sizeBytes === 8
      ? view.getUint32(9, true) + view.getUint32(13, true) * 2 ** 32
      : view.getUint32(9, true)
  const idLength = view.getUint32(idLengthAt, true)
  const headerByteLength = idLengthAt + 4 + 2 * idLength

  if (!Number.isSafeInteger(size)) {
    throw new LifFormatError('A memory block of the LIF file is too large to read.')
  }

  if (bytes.byteLength < headerByteLength) {
    return null
  }

  return {
    id: decodeLifXml(bytes.subarray(idLengthAt + 4, headerByteLength)),
    size,
    headerByteLength,
  }
}

function sizeFieldBytes(version: number): number {
  return version >= 2 ? 8 : 4
}

function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
