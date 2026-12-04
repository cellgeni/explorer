import { describe, expect, it } from 'vitest'
import { buildCziFile, gray16Pixels } from '../test/cziFixtures'
import {
  CziFormatError,
  cziSegmentByteLength,
  cziSubBlockHeaderByteLength,
  interleaveCziHiLoBytes,
  readCziDirectory,
  readCziFileHeader,
  readCziMetadataHeader,
  readCziSegmentHeader,
  readCziSubBlockHeader,
  readCziZstd1Header,
} from './cziFormat'

// Two channels of a 4 × 3 plane at two z planes, the layout of a stitched
// LSM 700 stack.
function stackFile(options: { readonly subBlockMetadata?: string } = {}) {
  return buildCziFile({
    subBlocks: [0, 1].flatMap((z) =>
      [0, 1].map((c) => ({
        pixelType: 1,
        dimensions: {
          X: { start: -2131, size: 4 },
          Y: { start: -1816, size: 3 },
          Z: { start: z, size: 1 },
          C: { start: c, size: 1 },
          M: { start: 0, size: 1 },
        },
        pixels: gray16Pixels(4, 3, (x, y) => 1000 * c + 100 * z + 10 * y + x),
        ...(options.subBlockMetadata === undefined
          ? {}
          : { metadata: options.subBlockMetadata }),
      })),
    ),
  })
}

describe('readCziFileHeader', () => {
  it('reads the version and where the directory and metadata are', () => {
    const file = stackFile()
    const header = readCziFileHeader(file)

    expect(header).toMatchObject({
      major: 1,
      minor: 0,
      filePart: 0,
      updatePending: false,
    })
    expect(header.primaryFileGuid).toBe(header.fileGuid)
    expect(header.directoryPosition).toBeGreaterThan(header.metadataPosition)
    expect(readCziSegmentHeader(file, header.directoryPosition).id).toBe(
      'ZISRAWDIRECTORY',
    )
    expect(readCziSegmentHeader(file, header.metadataPosition).id).toBe('ZISRAWMETADATA')
  })

  it('refuses a file that is not a CZI', () => {
    const bytes = new Uint8Array(512)
    bytes.set(new TextEncoder().encode('II*\0'))

    expect(() => readCziFileHeader(bytes)).toThrow(/Not a CZI file/)
    expect(() => readCziFileHeader(new Uint8Array(10))).toThrow(CziFormatError)
  })
})

describe('readCziDirectory', () => {
  it('lists every subblock with its pixel type, position and dimensions', () => {
    const file = stackFile()
    const header = readCziFileHeader(file)
    const directory = readCziDirectory(file.subarray(header.directoryPosition))

    expect(directory).toHaveLength(4)
    expect(directory[0]).toMatchObject({
      pixelType: 1,
      compression: 0,
      filePart: 0,
      pyramidType: 0,
      filePosition: 512,
    })
    expect(directory[3]?.dimensions).toEqual(
      new Map([
        ['X', { start: -2131, size: 4, storedSize: 4 }],
        ['Y', { start: -1816, size: 3, storedSize: 3 }],
        ['Z', { start: 1, size: 1, storedSize: 1 }],
        ['C', { start: 1, size: 1, storedSize: 1 }],
        ['M', { start: 0, size: 1, storedSize: 1 }],
      ]),
    )

    for (const entry of directory) {
      expect(readCziSegmentHeader(file, entry.filePosition).id).toBe('ZISRAWSUBBLOCK')
    }
  })

  it('takes its length from the segment header', () => {
    const file = stackFile()
    const { directoryPosition } = readCziFileHeader(file)
    const length = cziSegmentByteLength(readCziSegmentHeader(file, directoryPosition))

    expect(directoryPosition + length).toBeLessThanOrEqual(file.byteLength)
    expect(
      readCziDirectory(file.subarray(directoryPosition, directoryPosition + length)),
    ).toHaveLength(4)
    expect(() =>
      readCziDirectory(file.subarray(directoryPosition, directoryPosition + length - 20)),
    ).toThrow(/cut short/)
  })

  it('refuses another segment and entries of another schema', () => {
    const file = stackFile()
    const header = readCziFileHeader(file)

    expect(() => readCziDirectory(file.subarray(header.metadataPosition))).toThrow(
      /ZISRAWMETADATA segment, not ZISRAWDIRECTORY/,
    )

    const changed = file.slice()
    changed.set(new TextEncoder().encode('DE'), header.directoryPosition + 160)
    expect(() => readCziDirectory(changed.subarray(header.directoryPosition))).toThrow(
      /schema "DE"/,
    )
  })
})

describe('readCziSubBlockHeader', () => {
  it('finds the pixels after the padded entry', () => {
    const file = stackFile()
    const [entry] = readCziDirectory(
      file.subarray(readCziFileHeader(file).directoryPosition),
    )
    const header = readCziSubBlockHeader(file.subarray(entry?.filePosition ?? 0))

    // Five dimensions: 16 + 32 + 100 bytes, padded to 256.
    expect(cziSubBlockHeaderByteLength(5)).toBe(32 + 256)
    expect(header).toEqual({
      metadataSize: 0,
      attachmentSize: 0,
      dataSize: 24,
      dataOffset: 32 + 256,
    })

    const start = (entry?.filePosition ?? 0) + header.dataOffset
    expect(new Uint16Array(file.slice(start, start + 8).buffer)).toEqual(
      Uint16Array.of(0, 1, 2, 3),
    )
  })

  it("skips the subblock's own metadata", () => {
    const xml = '<METADATA><Tags><StageXPosition>1.5</StageXPosition></Tags></METADATA>'
    const file = stackFile({ subBlockMetadata: xml })
    const entries = readCziDirectory(
      file.subarray(readCziFileHeader(file).directoryPosition),
    )
    const last = entries.at(-1)
    const header = readCziSubBlockHeader(file.subarray(last?.filePosition ?? 0))
    const start = (last?.filePosition ?? 0) + header.dataOffset

    expect(header.metadataSize).toBe(xml.length)
    expect(header.dataOffset).toBe(32 + 256 + xml.length)
    expect(new Uint16Array(file.slice(start, start + 8).buffer)).toEqual(
      Uint16Array.of(1100, 1101, 1102, 1103),
    )
  })

  it('pads entries of many dimensions past 256 bytes', () => {
    // 16 + 32 + 12 × 20 = 288 bytes.
    expect(cziSubBlockHeaderByteLength(12)).toBe(32 + 288)
  })
})

describe('readCziMetadataHeader', () => {
  it('gives the XML size', () => {
    const file = stackFile()
    const { metadataPosition } = readCziFileHeader(file)
    const { xmlSize } = readCziMetadataHeader(file.subarray(metadataPosition))
    const xml = new TextDecoder().decode(
      file.subarray(metadataPosition + 288, metadataPosition + 288 + xmlSize),
    )

    expect(xml).toMatch(/^<\?xml version="1.0"\?><ImageDocument>.*<\/ImageDocument>$/)
  })
})

describe('Zstd1', () => {
  it('reads the header ZEN writes', () => {
    expect(readCziZstd1Header(Uint8Array.of(3, 1, 1, 0x28))).toEqual({
      payloadOffset: 3,
      hiLoByteUnpack: true,
    })
    expect(readCziZstd1Header(Uint8Array.of(3, 1, 0, 0x28))).toEqual({
      payloadOffset: 3,
      hiLoByteUnpack: false,
    })
    // The shortest header: its size alone, no chunks.
    expect(readCziZstd1Header(Uint8Array.of(1, 0x28))).toEqual({
      payloadOffset: 1,
      hiLoByteUnpack: false,
    })
  })

  it('refuses headers it does not know', () => {
    expect(() => readCziZstd1Header(Uint8Array.of(3, 2, 1))).toThrow(/type 2/)
    expect(() => readCziZstd1Header(Uint8Array.of(9, 1, 1))).toThrow(/cut short/)
    expect(() => readCziZstd1Header(new Uint8Array(0))).toThrow(/cut short/)
  })

  it('puts low and high bytes back together across the whole frame', () => {
    // 0x0201, 0x0403, 0x0605: low bytes first, then high bytes.
    expect(interleaveCziHiLoBytes(Uint8Array.of(1, 3, 5, 2, 4, 6))).toEqual(
      Uint8Array.of(1, 2, 3, 4, 5, 6),
    )
  })
})
