import { describe, expect, it } from 'vitest'
import { buildLifFile, planarGray16Image } from '../test/lifFixtures'
import { decodeLifXml, readLifFileHeader } from './lifFormat'
import { parseLifXml } from './lifMetadata'

function xmlOf(file: Uint8Array): string {
  const header = readLifFileHeader(file)
  return decodeLifXml(
    file.subarray(header.xmlOffset, header.xmlOffset + header.xmlByteLength),
  )
}

const image = (name: string, folders?: readonly string[]) => ({
  ...planarGray16Image({
    name,
    width: 2,
    height: 2,
    channels: 2,
    value: () => 0,
    lutNames: ['Green', 'Magenta'],
    micrometersPerPixel: 0.5,
  }),
  ...(folders === undefined ? {} : { folders }),
})

describe('parseLifXml', () => {
  it('lists every element’s memory block in the tree’s order, skipping elements inside attachments', () => {
    const document = parseLifXml(
      xmlOf(
        buildLifFile({
          images: [image('Series001'), image('Series002', ['TileScan 1'])],
        }),
      ),
    )

    expect(document.version).toBe(2)
    // The project, Series001, the folder, Series002; not the ROI sets.
    expect(document.memoryBlocks).toEqual([
      { id: 'MemBlock_100', size: 0 },
      { id: 'MemBlock_101', size: 16 },
      { id: 'MemBlock_102', size: 0 },
      { id: 'MemBlock_103', size: 16 },
    ])
  })

  it('reads each image’s path below the project, dimensions and channels', () => {
    const document = parseLifXml(
      xmlOf(
        buildLifFile({
          images: [
            image('Series001'),
            {
              ...image('Merged', ['TileScan 1']),
              settingDyeNames: ['DAPI', 'Leica/Alexa 488'],
            },
          ],
        }),
      ),
    )
    const [first, second] = document.images

    expect(first).toMatchObject({
      index: 0,
      name: 'Series001',
      path: 'Series001',
      memoryBlockId: 'MemBlock_101',
      memorySize: 16,
      settingDyeNames: [],
    })
    expect(second).toMatchObject({
      index: 1,
      path: 'TileScan 1/Merged',
      settingDyeNames: ['DAPI', 'Leica/Alexa 488'],
    })
    expect(first?.dimensions[0]).toEqual({
      dimId: 1,
      size: 2,
      origin: 0,
      length: 5e-7,
      unit: 'm',
      bytesInc: 2,
      bitInc: 0,
    })
    expect(first?.channels[1]).toEqual({
      dataType: 0,
      channelTag: 0,
      resolution: 16,
      lutName: 'Magenta',
      bytesInc: 8,
      bitInc: 0,
    })
  })

  it('reads a channel’s DyeName property', () => {
    const base = image('Series001')
    const document = parseLifXml(
      xmlOf(
        buildLifFile({
          images: [
            {
              ...base,
              channels: base.channels.map((channel, index) => ({
                ...channel,
                ...(index === 0 ? { dyeName: 'DAPI' } : {}),
              })),
            },
          ],
        }),
      ),
    )

    expect(document.images[0]?.channels.map((channel) => channel.dyeName)).toEqual([
      'DAPI',
      undefined,
    ])
  })

  it('refuses XML that is not well-formed or not a LIF container', () => {
    expect(() => parseLifXml('<LMSDataContainerHeader Version="2">')).toThrow(
      /not well-formed/,
    )
    expect(() => parseLifXml('<ImageDocument/>')).toThrow(/LMSDataContainerHeader/)
    expect(() => parseLifXml('<LMSDataContainerHeader/>')).toThrow(/version/)
  })

  it('reads a tile scan’s TileScanInfo (plan 40, M2)', () => {
    const text = `<LMSDataContainerHeader Version="2"><Element Name="p"><Data><Experiment/></Data><Memory Size="0" MemoryBlockID="MemBlock_0"/><Children><Element Name="TileScan 1"><Data><Image><ImageDescription><Channels/><Dimensions/></ImageDescription><Attachment Name="TileScanInfo" Application="LAS AF" FlipX="1" FlipY="0" SwapXY="0"><Tile FieldX="0" FieldY="0" PosX="0.0521266048368" PosY="0.04077160393432"/><Tile FieldX="1" FieldY="0" PosX="0.05327159214" PosY="0.04077160393432"/></Attachment></Image></Data><Memory Size="8" MemoryBlockID="MemBlock_1"/><Children/></Element></Children></Element></LMSDataContainerHeader>`

    expect(parseLifXml(text).images[0]?.tileScan).toEqual({
      flipX: true,
      flipY: false,
      swapXY: false,
      tiles: [
        { fieldX: 0, fieldY: 0, posX: 0.0521266048368, posY: 0.04077160393432 },
        { fieldX: 1, fieldY: 0, posX: 0.05327159214, posY: 0.04077160393432 },
      ],
    })
  })
})
