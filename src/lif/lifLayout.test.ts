import { describe, expect, it } from 'vitest'
import {
  lifChannelRows,
  lifImageLayout,
  lifLayoutByteLength,
  lifPlaneOffset,
} from './lifLayout'
import type { LifImageDescription } from './lifMetadata'

function image(
  dimensions: readonly (readonly [number, number, number])[],
  channels: readonly Partial<LifImageDescription['channels'][number]>[],
  extra: Partial<LifImageDescription> = {},
): LifImageDescription {
  return {
    index: 0,
    name: 'Series001',
    path: 'Series001',
    memoryBlockId: 'MemBlock_1',
    memorySize: 1e9,
    dimensions: dimensions.map(([dimId, size, bytesInc]) => ({
      dimId,
      size,
      bytesInc,
      origin: 0,
      length: 0,
      unit: 'm',
      bitInc: 0,
    })),
    channels: channels.map((channel) => ({
      dataType: 0,
      channelTag: 0,
      resolution: 8,
      lutName: 'Gray',
      bytesInc: 0,
      bitInc: 0,
      ...channel,
    })),
    settingDyeNames: [],
    ...extra,
  }
}

describe('lifImageLayout', () => {
  it('reads a confocal stack of planar 12-bit channels', () => {
    const description = image(
      [
        [1, 512, 2],
        [2, 256, 1024],
        [3, 10, 3 * 262144],
      ],
      [
        { bytesInc: 0, resolution: 12, lutName: 'Blue' },
        { bytesInc: 262144, resolution: 12, lutName: 'Green' },
        { bytesInc: 524288, resolution: 12, lutName: 'Red' },
      ],
    )
    const withLengths: LifImageDescription = {
      ...description,
      dimensions: description.dimensions.map((dimension) => ({
        ...dimension,
        length: dimension.dimId === 3 ? 18e-6 : (dimension.size - 1) * 0.1e-6,
      })),
    }
    const layout = lifImageLayout(withLengths)

    expect(layout).toMatchObject({
      width: 512,
      height: 256,
      sizeZ: 10,
      sizeT: 1,
      sizeTiles: 1,
      pixelBytes: 2,
      rowBytes: 1024,
      zBytes: 786432,
      firstOnly: [],
    })
    expect(layout.micrometersPerPixel).toBeCloseTo(0.1, 9)
    expect(layout.micrometersPerPlane).toBeCloseTo(2, 9)
    expect(layout.channels).toEqual([
      {
        offset: 0,
        sampleBytes: 2,
        samplesPerPixel: 1,
        bgr: false,
        significantBits: 12,
        lutName: 'Blue',
      },
      {
        offset: 262144,
        sampleBytes: 2,
        samplesPerPixel: 1,
        bgr: false,
        significantBits: 12,
        lutName: 'Green',
      },
      {
        offset: 524288,
        sampleBytes: 2,
        samplesPerPixel: 1,
        bgr: false,
        significantBits: 12,
        lutName: 'Red',
      },
    ])
    // A planar channel reads its own rows.
    expect(lifChannelRows(layout, layout.channels[2]!)).toEqual({
      base: 524288,
      offsetInRow: 0,
    })
    expect(lifPlaneOffset(layout, { z: 3, t: 0, tile: 0 })).toBe(3 * 786432)
    expect(lifLayoutByteLength(layout)).toBe(10 * 786432)
  })

  it('makes a colour camera’s blue, green and red samples one RGB channel', () => {
    const layout = lifImageLayout(
      image(
        [
          [1, 100, 3],
          [2, 50, 300],
        ],
        [
          { bytesInc: 0, channelTag: 3, lutName: '' },
          { bytesInc: 1, channelTag: 2, lutName: '' },
          { bytesInc: 2, channelTag: 1, lutName: '' },
        ],
      ),
    )

    expect(layout.channels).toEqual([
      {
        offset: 0,
        sampleBytes: 1,
        samplesPerPixel: 3,
        bgr: true,
        significantBits: 8,
        lutName: '',
      },
    ])
    expect(lifChannelRows(layout, layout.channels[0]!)).toEqual({
      base: 0,
      offsetInRow: 0,
    })
  })

  it('keeps channels interleaved in each pixel apart when they are not red, green and blue', () => {
    const layout = lifImageLayout(
      image(
        [
          [1, 10, 4],
          [2, 10, 40],
        ],
        [
          { bytesInc: 0, resolution: 16 },
          { bytesInc: 2, resolution: 16 },
        ],
      ),
    )

    expect(layout.channels.map((channel) => channel.samplesPerPixel)).toEqual([1, 1])
    // Both read the whole rows, from the plane's start.
    expect(layout.channels.map((channel) => lifChannelRows(layout, channel))).toEqual([
      { base: 0, offsetInRow: 0 },
      { base: 0, offsetInRow: 2 },
    ])
  })

  it('reads time steps in seconds, tiles, and the first of other dimensions', () => {
    const description = image(
      [
        [1, 8, 1],
        [2, 8, 8],
        [5, 32, 64],
        [4, 3, 64 * 32],
        [10, 6, 64 * 32 * 3],
      ],
      [{ bytesInc: 0 }],
    )
    const layout = lifImageLayout({
      ...description,
      dimensions: description.dimensions.map((dimension) =>
        dimension.dimId === 4 ? { ...dimension, length: 30, unit: 's' } : dimension,
      ),
    })

    expect(layout.sizeT).toBe(3)
    expect(layout.timeStep).toEqual({ value: 15, unit: 's' })
    expect(layout.sizeTiles).toBe(6)
    expect(layout.tileBytes).toBe(64 * 32 * 3)
    expect(layout.firstOnly).toEqual([{ dimId: 5, size: 32 }])
  })

  it('leaves the pixel size unset unless the file gives it in metres', () => {
    const description = image(
      [
        [1, 8, 1],
        [2, 8, 8],
      ],
      [{ bytesInc: 0 }],
    )
    const layout = lifImageLayout({
      ...description,
      dimensions: description.dimensions.map((dimension) => ({
        ...dimension,
        unit: 'Pixel',
        length: 7,
      })),
    })

    expect(layout.micrometersPerPixel).toBeUndefined()
  })

  it('names channels by their dyes, else by the confocal settings when they name as many', () => {
    const base = image(
      [
        [1, 4, 1],
        [2, 4, 4],
      ],
      [{ bytesInc: 0 }, { bytesInc: 16 }],
    )

    expect(
      lifImageLayout({
        ...base,
        channels: base.channels.map((channel, index) =>
          index === 0 ? { ...channel, dyeName: 'Leica/DAPI' } : channel,
        ),
      }).channels.map((channel) => channel.name),
    ).toEqual(['DAPI', undefined])
    expect(
      lifImageLayout({ ...base, settingDyeNames: ['DAPI', 'Alexa 488'] }).channels.map(
        (channel) => channel.name,
      ),
    ).toEqual(['DAPI', 'Alexa 488'])
    expect(
      lifImageLayout({ ...base, settingDyeNames: ['DAPI'] }).channels.map(
        (channel) => channel.name,
      ),
    ).toEqual([undefined, undefined])
  })

  it.each([
    [
      'floating-point samples',
      image(
        [
          [1, 4, 4],
          [2, 4, 16],
        ],
        [{ dataType: 1, resolution: 32 }],
      ),
      /floating-point/,
    ],
    [
      '32-bit samples',
      image(
        [
          [1, 4, 4],
          [2, 4, 16],
        ],
        [{ resolution: 32 }],
      ),
      /32-bit samples/,
    ],
    [
      'a line scan',
      image(
        [
          [1, 4, 1],
          [3, 4, 4],
        ],
        [{}],
      ),
      /line scan/,
    ],
    [
      'packed bits',
      image(
        [
          [1, 4, 1],
          [2, 4, 4],
        ],
        [{ bitInc: 4 }],
      ),
      /packed in bits/,
    ],
    [
      'a block too small for the dimensions',
      image(
        [
          [1, 4, 1],
          [2, 4, 4],
        ],
        [{}],
        { memorySize: 15 },
      ),
      /holds 15 bytes, fewer than the 16/,
    ],
  ])('refuses %s', (_name, description, message) => {
    expect(() => lifImageLayout(description)).toThrow(message)
  })
})
