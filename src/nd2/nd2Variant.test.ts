import { describe, expect, it } from 'vitest'
import { decodeNd2LiteVariant, nd2Entries, nd2RecordField } from './nd2Variant'
import { encodeLiteItems, type LiteItem } from '../test/nd2Fixtures'

describe('decodeNd2LiteVariant', () => {
  it('reads scalars, strings and nested levels by name', async () => {
    const record = await decodeNd2LiteVariant(
      encodeLiteItems([
        {
          name: 'SLxImageAttributes',
          type: 'level',
          items: [
            { name: 'uiWidth', type: 'u32', value: 1392 },
            { name: 'iOffset', type: 'i32', value: -3 },
            { name: 'uiBig', type: 'u64', value: 4_568_199_168 },
            { name: 'dCalibration', type: 'f64', value: 0.0645 },
            { name: 'bCalibrated', type: 'bool', value: true },
            { name: 'sDescription', type: 'string', value: 'm-Cherry' },
          ],
        },
        { name: 'uiAfter', type: 'u32', value: 7 },
      ]),
    )

    expect(record).toEqual({
      SLxImageAttributes: {
        uiWidth: 1392,
        iOffset: -3,
        uiBig: 4_568_199_168,
        dCalibration: 0.0645,
        bCalibrated: true,
        sDescription: 'm-Cherry',
      },
      uiAfter: 7,
    })
  })

  it('reads a level of unnamed items as a list and keeps repeated names', async () => {
    const point = (x: number): LiteItem => ({
      name: '',
      type: 'level',
      items: [{ name: 'dPosX', type: 'f64', value: x }],
    })
    const record = await decodeNd2LiteVariant(
      encodeLiteItems([
        { name: 'Points', type: 'level', items: [point(1), point(2), point(3)] },
        { name: 'uiRepeat', type: 'u32', value: 1 },
        { name: 'uiRepeat', type: 'u32', value: 2 },
      ]),
    )

    expect(nd2Entries(record.Points)).toEqual([{ dPosX: 1 }, { dPosX: 2 }, { dPosX: 3 }])
    expect(record.uiRepeat).toEqual([1, 2])
  })

  it('keeps plain byte arrays and decodes byte arrays holding Lite variant data', async () => {
    const nested = encodeLiteItems([{ name: 'uiInner', type: 'u32', value: 42 }])
    const record = await decodeNd2LiteVariant(
      encodeLiteItems([
        { name: 'pItemValid', type: 'bytes', value: Uint8Array.from([1, 1, 0, 1]) },
        { name: 'pNested', type: 'bytes', value: nested },
      ]),
    )

    expect(record.pItemValid).toEqual(Uint8Array.from([1, 1, 0, 1]))
    expect(nd2RecordField(record, 'pNested')).toEqual({ uiInner: 42 })
  })

  it('inflates a zlib-compressed remainder', async () => {
    const inner = encodeLiteItems([
      {
        name: 'SLxExperiment',
        type: 'level',
        items: [{ name: 'eType', type: 'u32', value: 1 }],
      },
    ])
    const body = new Response(inner.slice()).body
    const deflated = new Uint8Array(
      await new Response(
        body?.pipeThrough(new CompressionStream('deflate')),
      ).arrayBuffer(),
    )

    await expect(
      decodeNd2LiteVariant(encodeLiteItems([{ name: '', type: 'compressed', deflated }])),
    ).resolves.toEqual({ SLxExperiment: { eType: 1 } })
  })

  it('refuses unknown item types', async () => {
    await expect(
      decodeNd2LiteVariant(Uint8Array.from([10, 2, 65, 0, 0, 0])),
    ).rejects.toThrow('Unknown ND2 metadata item type 10.')
  })
})
