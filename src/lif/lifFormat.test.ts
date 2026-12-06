import { describe, expect, it } from 'vitest'
import { buildLifFile, planarGray16Image } from '../test/lifFixtures'
import {
  decodeLifXml,
  lifMemoryBlockHeaderByteLength,
  readLifFileHeader,
  readLifMemoryBlockHeader,
} from './lifFormat'

const IMAGE = planarGray16Image({
  name: 'Series001',
  width: 4,
  height: 3,
  channels: 1,
  value: ({ x, y }) => x + 10 * y,
})

describe('readLifFileHeader', () => {
  it('finds the XML after the 13-byte header', () => {
    const file = buildLifFile({ images: [IMAGE] })
    const header = readLifFileHeader(file)
    const xml = decodeLifXml(
      file.subarray(header.xmlOffset, header.xmlOffset + header.xmlByteLength),
    )

    expect(header.xmlOffset).toBe(13)
    expect(xml.startsWith('<LMSDataContainerHeader Version="2">')).toBe(true)
    expect(xml.endsWith('</LMSDataContainerHeader>')).toBe(true)
  })

  it('refuses files that do not start as LIF files do', () => {
    expect(() => readLifFileHeader(new Uint8Array(13))).toThrow(/magic number 0x70/)
    expect(() => readLifFileHeader(new Uint8Array(5))).toThrow(/too short/)
  })
})

describe('readLifMemoryBlockHeader', () => {
  it.each([1, 2])('reads a version %i block header: its id and data size', (version) => {
    const file = buildLifFile({ images: [IMAGE], version })
    const header = readLifFileHeader(file)
    const blocks = header.xmlOffset + header.xmlByteLength
    // The project's empty block, then the image's.
    const project = readLifMemoryBlockHeader(file.subarray(blocks), version)

    expect(project).toEqual({
      id: 'MemBlock_100',
      size: 0,
      headerByteLength: lifMemoryBlockHeaderByteLength(version, 'MemBlock_100'),
    })

    const image = readLifMemoryBlockHeader(
      file.subarray(blocks + (project?.headerByteLength ?? 0)),
      version,
    )

    expect(image?.id).toBe('MemBlock_101')
    expect(image?.size).toBe(4 * 3 * 2)
    expect(image?.headerByteLength).toBe(version === 2 ? 22 + 24 : 18 + 24)
  })

  it('reads sizes over 4 GB in version 2 blocks', () => {
    const bytes = new Uint8Array(22 + 4)
    const view = new DataView(bytes.buffer)

    view.setUint32(0, 0x70, true)
    view.setUint8(8, 0x2a)
    view.setUint32(9, 5, true)
    view.setUint32(13, 1, true)
    view.setUint8(17, 0x2a)
    view.setUint32(18, 2, true)
    bytes.set([0x4d, 0, 0x31, 0], 22)

    expect(readLifMemoryBlockHeader(bytes, 2)).toEqual({
      id: 'M1',
      size: 2 ** 32 + 5,
      headerByteLength: 26,
    })
  })

  it('gives null for bytes that are not a block header, such as trailing zeros', () => {
    expect(readLifMemoryBlockHeader(new Uint8Array(64), 2)).toBeNull()
    expect(readLifMemoryBlockHeader(new Uint8Array(8), 2)).toBeNull()
  })
})
