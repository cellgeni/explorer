import { describe, expect, it } from 'vitest'
import {
  nd2Attributes,
  nd2ExperimentLoops,
  nd2FrameChunkOffsets,
  nd2PictureMetadata,
  nd2SequenceIndex,
  nd2UnsupportedChunksMessage,
  readNd2ChunkHeader,
  readNd2ChunkMap,
  readNd2ChunkMapOffset,
  readNd2FileVersion,
} from './nd2Format'
import { decodeNd2LiteVariant } from './nd2Variant'
import { buildNd2File, encodeLiteItems } from '../test/nd2Fixtures'

describe('ND2 container', () => {
  const file = buildNd2File({
    width: 4,
    height: 3,
    components: 2,
    loops: [{ kind: 'time', count: 2, periodMs: 300_000 }],
    channels: [
      { name: 'PhC', color: 0xffffff },
      { name: 'm-Cherry', color: 0x0000ff },
    ],
    mapSizeIsOffset: true,
  })

  it('reads the version from the file signature chunk', () => {
    expect(readNd2FileVersion(file.subarray(0, 4096))).toEqual({ major: 3, minor: 0 })
  })

  it('refuses version 1.0 JPEG 2000 files', () => {
    const jp2 = Uint8Array.from([
      0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a,
    ])

    expect(() => readNd2FileVersion(jp2)).toThrow('original JPEG 2000 format')
  })

  it('finds every chunk through the chunk map, ignoring its size field', () => {
    const mapOffset = readNd2ChunkMapOffset(file.subarray(file.byteLength - 40))
    const mapChunk = file.subarray(mapOffset)
    const header = readNd2ChunkHeader(mapChunk)
    const chunks = readNd2ChunkMap(
      mapChunk.subarray(header.dataStart, header.dataStart + header.dataLength),
    )

    expect(header.name).toBe('ND2 FILEMAP SIGNATURE NAME 0001!')
    expect([...chunks.keys()]).toEqual([
      'ND2 FILE SIGNATURE CHUNK NAME01!',
      'ImageDataSeq|0!',
      'ImageDataSeq|1!',
      'ImageAttributesLV!',
      'ImageMetadataLV!',
      'ImageMetadataSeqLV|0!',
    ])
    expect(chunks.get('ND2 FILE SIGNATURE CHUNK NAME01!')).toBe(0)

    for (const [name, offset] of chunks) {
      expect(readNd2ChunkHeader(file.subarray(offset)).name).toBe(name)
    }

    expect([...nd2FrameChunkOffsets(chunks).keys()]).toEqual([0, 1])
    expect(nd2UnsupportedChunksMessage(chunks)).toBeNull()
  })

  it('names version 2 XML metadata as unsupported', () => {
    expect(nd2UnsupportedChunksMessage(new Map([['ImageAttributes!', 100]]))).toContain(
      'format 2, XML metadata',
    )
  })

  it('refuses a chunk without the ND2 magic', () => {
    expect(() => readNd2ChunkHeader(new Uint8Array(16))).toThrow('Expected an ND2 chunk')
  })
})

describe('ND2 metadata', () => {
  it('reads image attributes, keeping the significant bits within the stored ones', async () => {
    const record = await decodeNd2LiteVariant(
      encodeLiteItems([
        {
          name: 'SLxImageAttributes',
          type: 'level',
          items: [
            { name: 'uiWidth', type: 'u32', value: 1392 },
            { name: 'uiWidthBytes', type: 'u32', value: 8352 },
            { name: 'uiHeight', type: 'u32', value: 1040 },
            { name: 'uiComp', type: 'u32', value: 3 },
            { name: 'uiBpcInMemory', type: 'u32', value: 16 },
            { name: 'uiBpcSignificant', type: 'u32', value: 14 },
            { name: 'uiSequenceCount', type: 'u32', value: 525 },
            { name: 'eCompression', type: 'u32', value: 2 },
          ],
        },
      ]),
    )

    expect(nd2Attributes(record)).toEqual({
      width: 1392,
      height: 1040,
      widthBytes: 8352,
      componentCount: 3,
      bitsPerComponent: 16,
      significantBits: 14,
      sequenceCount: 525,
      compression: 'none',
    })
  })

  it('lists loops outermost first, once each, leaving out invalid positions and spectral loops', async () => {
    const file = buildNd2File({
      width: 1,
      height: 1,
      components: 1,
      loops: [
        { kind: 'time', count: 21, periodMs: 300_000 },
        { kind: 'position', count: 4, valid: [true, false, true, true] },
        { kind: 'spectral', count: 3 },
        { kind: 'z', count: 5, stepMicrometers: -0.5 },
      ],
      frames: 1,
    })
    const record = await metadataRecord(file, 'ImageMetadataLV!')
    const loops = nd2ExperimentLoops(record)

    expect(loops.map(({ kind, count }) => ({ kind, count }))).toEqual([
      { kind: 'time', count: 21 },
      { kind: 'position', count: 3 },
      { kind: 'z', count: 5 },
    ])
    expect(loops[0]?.periodMs).toBe(300_000)
    expect(loops[1]?.positions?.map((point) => point.name)).toEqual([
      'Point 0',
      'Point 2',
      'Point 3',
    ])
    expect(loops[2]?.stepMicrometers).toBe(0.5)
  })

  it('reads a multi-period time loop as one time loop', async () => {
    const file = buildNd2File({
      width: 1,
      height: 1,
      components: 1,
      loops: [{ kind: 'ne-time', count: 10, periodMs: 60_000 }],
      frames: 1,
    })

    expect(nd2ExperimentLoops(await metadataRecord(file, 'ImageMetadataLV!'))).toEqual([
      { kind: 'time', count: 10, periodMs: 60_000 },
    ])
  })

  it('reads channel names, ABGR colours and the pixel size', async () => {
    const file = buildNd2File({
      width: 1,
      height: 1,
      components: 3,
      channels: [
        { name: 'PhC', color: 0xffffff },
        { name: 'm-Cherry', color: 0x0000ff },
        { name: ' YFP ', color: 0x00ff8d },
      ],
      micrometersPerPixel: 0.0645,
      frames: 1,
    })

    expect(
      nd2PictureMetadata(await metadataRecord(file, 'ImageMetadataSeqLV|0!')),
    ).toEqual({
      channels: [
        { name: 'PhC', color: [255, 255, 255] },
        { name: 'm-Cherry', color: [255, 0, 0] },
        { name: 'YFP', color: [141, 255, 0] },
      ],
      micrometersPerPixel: 0.0645,
    })
  })

  it('gives no pixel size for an uncalibrated image', async () => {
    const file = buildNd2File({
      width: 1,
      height: 1,
      components: 1,
      channels: [{ name: 'DAPI', color: 0xff0000 }],
      frames: 1,
    })

    expect(
      nd2PictureMetadata(await metadataRecord(file, 'ImageMetadataSeqLV|0!'))
        .micrometersPerPixel,
    ).toBeUndefined()
  })

  it('numbers frames with the innermost loop fastest', () => {
    const loops = [
      { kind: 'time', count: 21 },
      { kind: 'position', count: 25 },
      { kind: 'z', count: 3 },
    ] as const

    expect(nd2SequenceIndex(loops, {})).toBe(0)
    expect(nd2SequenceIndex(loops, { z: 2 })).toBe(2)
    expect(nd2SequenceIndex(loops, { p: 1 })).toBe(3)
    expect(nd2SequenceIndex(loops, { t: 2, p: 4, z: 1 })).toBe(2 * 75 + 4 * 3 + 1)
    expect(nd2SequenceIndex(loops, { t: 99 })).toBe(20 * 75)
  })
})

async function metadataRecord(file: Uint8Array, name: string) {
  const mapOffset = readNd2ChunkMapOffset(file.subarray(file.byteLength - 40))
  const mapHeader = readNd2ChunkHeader(file.subarray(mapOffset))
  const chunks = readNd2ChunkMap(
    file.subarray(
      mapOffset + mapHeader.dataStart,
      mapOffset + mapHeader.dataStart + mapHeader.dataLength,
    ),
  )
  const offset = chunks.get(name) ?? Number.NaN
  const header = readNd2ChunkHeader(file.subarray(offset))

  return decodeNd2LiteVariant(
    file.subarray(
      offset + header.dataStart,
      offset + header.dataStart + header.dataLength,
    ),
  )
}
