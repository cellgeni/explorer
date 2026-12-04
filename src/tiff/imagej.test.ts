import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeTiffTilePixels } from '../codecs/tiffTile'
import { buildTiff, stubRangeFetch } from '../test/tiffFixtures'
import { clearOpenTiffFiles, openTiff, tiffImageSelectionUrl } from './loader'
import { parseImageJDescription, parseImageJMetadata } from './imagej'

afterEach(() => {
  clearOpenTiffFiles()
  vi.unstubAllGlobals()
})

// The description of a 72 GB Alpenglow light-sheet stack.
const ALPENGLOW_DESCRIPTION = [
  'ImageJ=1.54p',
  'images=12030',
  'channels=2',
  'slices=6015',
  'hyperstack=true',
  'mode=composite',
  'unit=\\u00B5m',
  'spacing=2.3677487808879496',
  'loop=false',
  'min=0.0',
  'max=3846.0',
  '',
].join('\n')

describe('parseImageJDescription', () => {
  it('reads the shape and calibration of a hyperstack', () => {
    expect(parseImageJDescription(ALPENGLOW_DESCRIPTION)).toEqual({
      images: 12_030,
      channels: 2,
      slices: 6015,
      frames: 1,
      unit: 'µm',
      spacing: 2.3677487808879496,
    })
  })

  it('counts a missing dimension as 1 and refuses a shape that misses images', () => {
    expect(parseImageJDescription('ImageJ=1.54\nimages=5\nslices=5\n')).toMatchObject({
      images: 5,
      channels: 1,
      slices: 5,
      frames: 1,
    })
    expect(
      parseImageJDescription('ImageJ=1.54\nimages=6\nchannels=2\nslices=2\n'),
    ).toBeUndefined()
    expect(parseImageJDescription('<OME/>')).toBeUndefined()
    expect(parseImageJDescription(undefined)).toBeUndefined()
  })
})

describe('parseImageJMetadata', () => {
  it('reads display ranges and lookup tables in either byte order', () => {
    for (const littleEndian of [false, true]) {
      const { byteCounts, bytes } = imageJMetadataBytes(
        [
          [0, 3846],
          [10, 36_096],
        ],
        [
          [255, 0, 127],
          [0, 0, 255],
        ],
        littleEndian,
      )
      const metadata = parseImageJMetadata(byteCounts, Uint8Array.from(bytes))

      expect(metadata?.ranges).toEqual([0, 3846, 10, 36_096])
      expect(metadata?.luts).toHaveLength(2)
      expect(metadata?.luts[1]?.[767]).toBe(255)
    }
  })

  it('gives up on a header without the ImageJ mark or with too few bytes', () => {
    expect(parseImageJMetadata([12], new Uint8Array(12))).toBeUndefined()
    expect(
      parseImageJMetadata(
        [12, 768],
        Uint8Array.from([...ascii('IJIJluts'), ...be32(1), ...new Array<number>(10)]),
      ),
    ).toBeUndefined()
  })
})

describe('openTiff with an ImageJ stack', () => {
  const width = 5
  const height = 3
  const channels = 2
  const slices = 3
  // Every sample of image k holds 100 * k + 7.
  const imageValue = (image: number) => 100 * image + 7

  it('reads images after the first from a stack with one IFD', async () => {
    const url = 'https://example.test/alpenglow.tif'
    const fetcher = stubRangeFetch(
      url,
      buildImageJStack({
        width,
        height,
        images: channels * slices,
        description: `ImageJ=1.54p\nimages=6\nchannels=2\nslices=3\nhyperstack=true\nunit=\\u00B5m\nspacing=2.5\n`,
        metadata: imageJMetadataBytes(
          [
            [0, 3846],
            [0, 36_096],
          ],
          [
            [255, 0, 127],
            [0, 0, 255],
          ],
          false,
        ),
        // 0.5 pixels per µm.
        resolution: [1, 2],
        value: imageValue,
      }),
    )
    const loader = await openTiff(url)

    expect(loader.zStack).toEqual({ sizeZ: 3, micrometersPerPlane: 2.5 })
    expect(loader.units.micrometersPerPixel).toBe(2)
    expect(loader.pixelSizeRecorded).toBe(true)
    expect(loader.channels).toEqual([
      expect.objectContaining({
        id: 'Channel:0',
        name: 'Channel 1',
        color: [255, 0, 127],
        contrast: { min: 0, max: 3846 },
        ifdIndex: 0,
        zPlanes: [{ ifdIndex: 0 }, { ifdIndex: 2 }, { ifdIndex: 4 }],
      }),
      expect.objectContaining({
        id: 'Channel:1',
        color: [0, 0, 255],
        contrast: { min: 0, max: 36_096 },
        zPlanes: [{ ifdIndex: 1 }, { ifdIndex: 3 }, { ifdIndex: 5 }],
      }),
    ])

    for (const image of [0, 1, 5]) {
      const plane = await openTiff(tiffImageSelectionUrl(url, image))
      const decoded = await decodeTiffTilePixels(
        await plane.fetchTileBytes(0, 0, 0),
        plane.tileDecodeOptions(0, 0, 0),
      )

      expect(decoded.pixels[0]).toBe(imageValue(image))
      expect(decoded.pixels[(height - 1) * plane.tileWidth + width - 1]).toBe(
        imageValue(image),
      )
    }

    await expect(openTiff(tiffImageSelectionUrl(url, 6))).rejects.toThrow(
      'The ImageJ stack has 6 images, so it has no image 6.',
    )
    // The header is read once for every image.
    expect(fetcher.mock.calls.length).toBeLessThan(8)
  })

  it('opens each image of a stack whose images have IFDs of their own', async () => {
    const url = 'https://example.test/small-stack.tif'
    stubRangeFetch(
      url,
      buildTiff(
        Array.from({ length: 4 }, (_unused, image) => ({
          width,
          height,
          subfileType: 0,
          description: 'ImageJ=1.54p\nimages=4\nchannels=2\nslices=2\nhyperstack=true\n',
          value: () => imageValue(image),
        })),
      ),
    )
    const loader = await openTiff(url)

    expect(loader.zStack).toEqual({ sizeZ: 2 })
    // Without a unit, ImageJ's resolution is not a length.
    expect(loader.pixelSizeRecorded).toBe(false)
    expect(loader.channels.map((channel) => channel.color)).toEqual([
      [88, 144, 255],
      [32, 166, 122],
    ])

    const plane = await openTiff(tiffImageSelectionUrl(url, 3))
    const decoded = await decodeTiffTilePixels(
      await plane.fetchTileBytes(0, 0, 0),
      plane.tileDecodeOptions(0, 0, 0),
    )

    expect(decoded.pixels[0]).toBe(imageValue(3))
  })

  it('opens a stack of frames only at its first image, as before', async () => {
    const url = 'https://example.test/frames.tif'
    stubRangeFetch(
      url,
      buildImageJStack({
        width,
        height,
        images: 3,
        description: 'ImageJ=1.54p\nimages=3\nframes=3\n',
        value: imageValue,
      }),
    )
    const loader = await openTiff(url)

    expect(loader.channels).toEqual([])
    expect(loader.zStack).toBeUndefined()
  })
})

interface ImageJMetadataBytes {
  readonly byteCounts: readonly number[]
  readonly bytes: readonly number[]
}

// IJMetadata with a display range and a lookup table ending at `color` for
// each channel, as ImageJ writes it.
function imageJMetadataBytes(
  ranges: readonly (readonly [number, number])[],
  colors: readonly (readonly [number, number, number])[],
  littleEndian: boolean,
): ImageJMetadataBytes {
  const u32 = littleEndian ? le32 : be32
  const name = (type: string) => ascii(littleEndian ? [...type].reverse().join('') : type)
  const header = [
    ...ascii(littleEndian ? 'JIJI' : 'IJIJ'),
    ...name('rang'),
    ...u32(1),
    ...name('luts'),
    ...u32(colors.length),
  ]
  const range = ranges.flat().flatMap((value) => {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value, littleEndian)
    return [...new Uint8Array(view.buffer)]
  })
  const luts = colors.map((color) =>
    color.flatMap((end) =>
      Array.from({ length: 256 }, (_unused, index) => Math.round((end * index) / 255)),
    ),
  )

  return {
    byteCounts: [header.length, range.length, ...luts.map((lut) => lut.length)],
    bytes: [...header, ...range, ...luts.flat()],
  }
}

interface ImageJStackFile {
  readonly width: number
  readonly height: number
  readonly images: number
  readonly description: string
  readonly metadata?: ImageJMetadataBytes
  // XResolution and YResolution: pixels per unit, as numerator, denominator.
  readonly resolution?: readonly [number, number]
  readonly value: (image: number) => number
}

// A big-endian ImageJ stack as ImageJ writes one over 4 GB: the first IFD
// alone, its tag data, then every image's 16-bit samples back to back.
function buildImageJStack(file: ImageJStackFile): Uint8Array {
  const SHORT = 3
  const LONG = 4
  const RATIONAL = 5
  const ASCII = 2
  const BYTE = 1
  const imageBytes = file.width * file.height * 2
  type Entry = readonly [
    tag: number,
    type: number,
    data: readonly number[],
    count: number,
  ]
  const description = [...ascii(file.description), 0]
  const resolution = file.resolution ?? [1, 1]
  const entries = (pixelOffset: number): readonly Entry[] => [
    [256, LONG, be32(file.width), 1],
    [257, LONG, be32(file.height), 1],
    [258, SHORT, be16(16), 1],
    [259, SHORT, be16(1), 1],
    [262, SHORT, be16(1), 1],
    [270, ASCII, description, description.length],
    [273, LONG, be32(pixelOffset), 1],
    [277, SHORT, be16(1), 1],
    [278, LONG, be32(file.height), 1],
    [279, LONG, be32(imageBytes), 1],
    [282, RATIONAL, [...be32(resolution[0]), ...be32(resolution[1])], 1],
    [283, RATIONAL, [...be32(resolution[0]), ...be32(resolution[1])], 1],
    [296, SHORT, be16(1), 1],
    ...(file.metadata === undefined
      ? []
      : ([
          [
            50838,
            LONG,
            file.metadata.byteCounts.flatMap(be32),
            file.metadata.byteCounts.length,
          ],
          [50839, BYTE, file.metadata.bytes, file.metadata.bytes.length],
        ] as const)),
  ]
  const layout = (pixelOffset: number) => {
    const ifd = entries(pixelOffset)
    const ifdBytes = 2 + ifd.length * 12 + 4
    const out: number[] = [0x4d, 0x4d, 0, 42, ...be32(8), ...be16(ifd.length)]
    const values: number[] = []

    for (const [tag, type, data, count] of ifd) {
      out.push(...be16(tag), ...be16(type), ...be32(count))

      if (data.length <= 4) {
        out.push(...data, ...new Array<number>(4 - data.length).fill(0))
      } else {
        out.push(...be32(8 + ifdBytes + values.length))
        values.push(...data)
      }
    }

    return [...out, ...be32(0), ...values]
  }
  // The pixels start after the header, the IFD and its tag data, which keep
  // their length whatever the offset.
  const header = layout(layout(0).length)
  const pixels = Array.from({ length: file.images }, (_unused, image) =>
    new Array<number[]>(file.width * file.height).fill(be16(file.value(image))).flat(),
  ).flat()

  return Uint8Array.from([...header, ...pixels])
}

function ascii(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0))
}

function be16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff]
}

function be32(value: number): number[] {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]
}

function le32(value: number): number[] {
  return be32(value).reverse()
}
