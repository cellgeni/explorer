import { describe, expect, it } from 'vitest'
import {
  ND2_LITE_METADATA_CHUNKS,
  ND2_XML_METADATA_CHUNKS,
  decodeNd2Metadata,
  nd2Attributes,
  nd2ExperimentLoops,
  nd2FrameChunkOffsets,
  nd2FrameDataStarts,
  nd2MetadataChunkNames,
  nd2PictureMetadata,
  nd2SequenceIndex,
  readNd2ChunkHeader,
  readNd2ChunkMap,
  readNd2ChunkMapOffset,
  readNd2FileVersion,
  type Nd2MetadataChunkNames,
} from './nd2Format'
import { decodeNd2LiteVariant } from './nd2Variant'
import { buildNd2File, encodeLiteItems, encodeXmlVariant } from '../test/nd2Fixtures'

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
    expect(nd2MetadataChunkNames(chunks)).toBe(ND2_LITE_METADATA_CHUNKS)
  })

  it('reads the Lite variant chunks where a file has them, and the XML ones otherwise', () => {
    expect(
      nd2MetadataChunkNames(
        new Map([
          ['ImageAttributes!', 100],
          ['ImageAttributesLV!', 200],
        ]),
      ),
    ).toBe(ND2_LITE_METADATA_CHUNKS)
    expect(nd2MetadataChunkNames(new Map([['ImageAttributes!', 100]]))).toBe(
      ND2_XML_METADATA_CHUNKS,
    )
    expect(nd2MetadataChunkNames(new Map([['ImageDataSeq|0!', 100]]))).toBeNull()
  })

  it('places the data of padded frame chunks at one offset', () => {
    const header = readNd2ChunkHeader(
      file.subarray(nd2FrameChunkOffsets(chunkMap(file)).get(0)),
    )
    const dataStart = nd2FrameDataStarts(0, header)

    expect(header.dataStart).toBe(16 + 4072)
    expect([0, 9, 10, 12_345].map(dataStart)).toEqual([4088, 4088, 4088, 4088])
  })

  it('places the data of unpadded frame chunks after each name', () => {
    const header = {
      name: 'ImageDataSeq|3!',
      dataStart: 16 + 'ImageDataSeq|3!'.length,
      dataLength: 0,
    }
    const terminated = { ...header, dataStart: header.dataStart + 1 }

    expect([0, 9, 10, 100].map(nd2FrameDataStarts(3, header))).toEqual([31, 31, 32, 33])
    expect([0, 10].map(nd2FrameDataStarts(3, terminated))).toEqual([32, 33])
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
    const record = await metadataRecord(file, 'experiment')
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

    expect(nd2ExperimentLoops(await metadataRecord(file, 'experiment'))).toEqual([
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

    expect(nd2PictureMetadata(await metadataRecord(file, 'picture'))).toEqual({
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
      nd2PictureMetadata(await metadataRecord(file, 'picture')).micrometersPerPixel,
    ).toBeUndefined()
  })

  it('reads version 2 XML metadata as it reads the Lite variant', async () => {
    const options = {
      width: 3,
      height: 2,
      components: 2,
      loops: [
        { kind: 'ne-time', count: 6, periodMs: 5_000 },
        { kind: 'position', count: 3, valid: [true, false, true] },
        { kind: 'z', count: 4, stepMicrometers: 0.5 },
      ],
      channels: [
        { name: 'Jonas_GFP', color: 0x00ff00 },
        { name: 'DIC <a&b>', color: 0xffffff },
      ],
      micrometersPerPixel: 0.107,
      frames: 1,
    } as const
    const lite = buildNd2File(options)
    const xml = buildNd2File({ ...options, xmlMetadata: true, version: 'Ver2.1' })

    expect(nd2MetadataChunkNames(chunkMap(xml))).toBe(ND2_XML_METADATA_CHUNKS)
    expect(nd2Attributes(await metadataRecord(xml, 'attributes'))).toEqual(
      nd2Attributes(await metadataRecord(lite, 'attributes')),
    )
    expect(nd2ExperimentLoops(await metadataRecord(xml, 'experiment'))).toEqual(
      nd2ExperimentLoops(await metadataRecord(lite, 'experiment')),
    )
    expect(nd2PictureMetadata(await metadataRecord(xml, 'picture'))).toEqual({
      channels: [
        { name: 'Jonas_GFP', color: [0, 255, 0] },
        { name: 'DIC <a&b>', color: [255, 255, 255] },
      ],
      micrometersPerPixel: 0.107,
    })
  })

  it('keeps every position when the valid flags are an empty list', async () => {
    const file = buildNd2File({
      width: 1,
      height: 1,
      components: 1,
      loops: [{ kind: 'position', count: 2 }],
      frames: 1,
      xmlMetadata: true,
    })

    expect(nd2ExperimentLoops(await metadataRecord(file, 'experiment'))).toEqual([
      {
        kind: 'position',
        count: 2,
        positions: [
          { x: 100, y: -200, name: 'Point 0' },
          { x: 101, y: -290, name: 'Point 1' },
        ],
      },
    ])
  })

  it('places positions relative to the loop reference point', async () => {
    const record = await decodeNd2Metadata(
      encodeXmlVariant('RLxExperiment', [
        { name: 'eType', type: 'u32', value: 2 },
        {
          name: 'uLoopPars',
          type: 'level',
          items: [
            {
              name: '',
              type: 'level',
              items: [
                { name: 'uiCount', type: 'u32', value: 1 },
                { name: 'bRelativeXY', type: 'bool', value: true },
                { name: 'dReferenceX', type: 'f64', value: 1000 },
                { name: 'dReferenceY', type: 'f64', value: -50 },
                {
                  name: 'Points',
                  type: 'level',
                  items: [
                    {
                      name: '',
                      type: 'level',
                      items: [
                        { name: 'dPosX', type: 'f64', value: 5 },
                        { name: 'dPosY', type: 'f64', value: 7 },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ]),
    )

    expect(nd2ExperimentLoops(record)[0]?.positions).toEqual([{ x: 1005, y: -43 }])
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

function chunkMap(file: Uint8Array): ReadonlyMap<string, number> {
  const mapOffset = readNd2ChunkMapOffset(file.subarray(file.byteLength - 40))
  const mapHeader = readNd2ChunkHeader(file.subarray(mapOffset))

  return readNd2ChunkMap(
    file.subarray(
      mapOffset + mapHeader.dataStart,
      mapOffset + mapHeader.dataStart + mapHeader.dataLength,
    ),
  )
}

// One of the file's metadata records, in whichever encoding it has.
async function metadataRecord(file: Uint8Array, kind: keyof Nd2MetadataChunkNames) {
  const chunks = chunkMap(file)
  const name = nd2MetadataChunkNames(chunks)?.[kind] ?? ''
  const offset = chunks.get(name) ?? Number.NaN
  const header = readNd2ChunkHeader(file.subarray(offset))

  return decodeNd2Metadata(
    file.subarray(
      offset + header.dataStart,
      offset + header.dataStart + header.dataLength,
    ),
  )
}
