import { describe, expect, it } from 'vitest'
import { cziMetadataXml } from '../test/cziFixtures'
import {
  CziMetadataError,
  decodeCziMetadataText,
  parseCziColor,
  parseCziMetadataXml,
} from './cziMetadata'

// The parts of an LSM 700 stack's metadata (ZEN 2014) the viewer reads.
const LSM_700 = cziMetadataXml({
  scaling: { x: 1.25033945, y: 1.25033945, z: 2.6792555 },
  componentBitCount: 12,
  channels: [
    {
      name: 'Ch2-T1',
      fluor: 'Alexa Fluor 568',
      color: '#FF00FF',
      low: 0,
      high: 0.0622558,
    },
    {
      name: 'Ch1-T2',
      fluor: 'DAPI',
      color: '#0000FF',
      low: 0,
      high: 0.0616911,
    },
  ],
})

describe('parseCziMetadataXml', () => {
  it('reads the scaling, bits and channels', () => {
    const metadata = parseCziMetadataXml(LSM_700)

    expect(metadata.micrometersPerPixel).toBeCloseTo(1.25034, 5)
    expect(metadata.micrometersPerPixelY).toBeCloseTo(1.25034, 5)
    expect(metadata.micrometersPerPlane).toBeCloseTo(2.67926, 5)
    expect(metadata.significantBits).toBe(12)
    expect(metadata.channels).toEqual([
      {
        name: 'Ch2-T1',
        dye: 'Alexa Fluor 568',
        color: [255, 0, 255],
        low: 0,
        high: 0.0622558,
      },
      {
        name: 'Ch1-T2',
        dye: 'DAPI',
        color: [0, 0, 255],
        low: 0,
        high: 0.0616911,
      },
    ])
    expect(metadata.sceneNames.size).toBe(0)
  })

  it('reads scene names by index', () => {
    const metadata = parseCziMetadataXml(
      cziMetadataXml({
        scenes: [
          { index: 0, name: 'Left lobe' },
          { index: 2, name: 'Right lobe' },
        ],
      }),
    )

    expect(metadata.sceneNames).toEqual(
      new Map([
        [0, 'Left lobe'],
        [2, 'Right lobe'],
      ]),
    )
  })

  it('draws a channel whose colour mode is None in grey', () => {
    const metadata = parseCziMetadataXml(
      cziMetadataXml({
        channels: [{ name: 'T PMT', color: '#FF00FF00', colorMode: 'None' }],
      }),
    )

    expect(metadata.channels[0]?.color).toEqual([255, 255, 255])
  })

  it('leaves out what the document does not give', () => {
    const metadata = parseCziMetadataXml(
      '<ImageDocument><Metadata><Information><Image /></Information></Metadata></ImageDocument>',
    )

    expect(metadata).toEqual({ channels: [], sceneNames: new Map() })
  })

  it('refuses XML that is not a CZI document', () => {
    expect(() => parseCziMetadataXml('<ImageDocument><Metadata>')).toThrow(
      CziMetadataError,
    )
    expect(() => parseCziMetadataXml('<OME />')).toThrow(/no <Metadata> under <OME>/)
  })
})

describe('parseCziColor', () => {
  it('reads #AARRGGBB and #RRGGBB as Bio-Formats does', () => {
    expect(parseCziColor('#FFFF7F00')).toEqual([255, 127, 0])
    expect(parseCziColor('#00FF7F00')).toEqual([255, 127, 0])
    expect(parseCziColor(' #0000FF ')).toEqual([0, 0, 255])
    expect(parseCziColor('FF00FF')).toEqual([255, 0, 255])
  })

  it('ignores other colour strings', () => {
    expect(parseCziColor(undefined)).toBeUndefined()
    expect(parseCziColor('')).toBeUndefined()
    expect(parseCziColor('#FFF')).toBeUndefined()
    expect(parseCziColor('red')).toBeUndefined()
  })
})

describe('decodeCziMetadataText', () => {
  it('drops the NUL padding after the XML', () => {
    const bytes = new Uint8Array(12)
    bytes.set(new TextEncoder().encode('<a>µm</a>'))

    expect(decodeCziMetadataText(bytes)).toBe('<a>µm</a>')
  })
})
