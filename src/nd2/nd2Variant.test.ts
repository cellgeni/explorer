import { describe, expect, it } from 'vitest'
import { deflateSync } from 'node:zlib'
import {
  decodeNd2LiteVariant,
  inflateNd2Zlib,
  ND2_MAX_INFLATED_METADATA_BYTES,
  Nd2InflateLimitError,
  nd2Entries,
  nd2RecordField,
} from './nd2Variant'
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

describe('inflateNd2Zlib', () => {
  const stream = (bytes: Uint8Array) => new Uint8Array(deflateSync(bytes))

  it('inflates a stream up to the size expected of it, and no further', async () => {
    const data = Uint8Array.from({ length: 5_000 }, (_, index) => index % 251)

    await expect(inflateNd2Zlib(stream(data), data.byteLength)).resolves.toEqual(data)
    await expect(
      inflateNd2Zlib(stream(data), data.byteLength - 1),
    ).rejects.toBeInstanceOf(Nd2InflateLimitError)
  })

  it('stops a stream that inflates a thousand times its size past the limit', async () => {
    // 64 MiB of zeros deflates to about 64 KiB.
    const bomb = stream(new Uint8Array(64 * 1024 * 1024))

    expect(bomb.byteLength).toBeLessThan(100_000)
    await expect(inflateNd2Zlib(bomb, 1024 * 1024)).rejects.toThrow(
      'The compressed data inflates to more than the 1,048,576 bytes expected.',
    )
  })

  it('still fails on a stream that is not zlib', async () => {
    await expect(inflateNd2Zlib(new Uint8Array(40).fill(7), 1_000)).rejects.toThrow()
  })

  it('holds the metadata of a compressed chunk to a limit well above any real file', () => {
    expect(ND2_MAX_INFLATED_METADATA_BYTES).toBe(256 * 1024 * 1024)
  })
})
