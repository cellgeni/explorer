import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeTiffTilePixels } from '../codecs/tiffTile'
import {
  buildCziFile,
  cziMetadataXml,
  gray16Pixels,
  type TestCziOptions,
  type TestCziSubBlock,
} from '../test/cziFixtures'
import { JFIF_YCBCR_TILE, JPEG_FIXTURE_COLOR } from '../test/jpegFixtures'
import {
  JPEG_XR_FIXTURE_HEIGHT,
  JPEG_XR_FIXTURE_WIDTH,
  jpegXrFixture,
} from '../test/jpegXrFixtures'
import type { VolumePlaneCache, VolumePlaneKey } from '../data/volumePlaneCache'
import { nd2RangeFetcher as rangeFetcher } from '../test/nd2Fixtures'
import { clearOpenCziFiles, CZI_TILE_SIZE, isCziUrl, openCziImage } from './cziLoader'

const URL = 'https://example.test/3D/Zeiss/Image%204_Stitch.czi'
const WIDTH = 40
const HEIGHT = 30

// A sample that tells the channel, z plane and pixel apart.
const sample = (c: number, z: number, x: number, y: number) =>
  10_000 * c + 1000 * z + 40 * y + x

function plane(
  c: number,
  z: number,
  extra: Partial<TestCziSubBlock> = {},
): TestCziSubBlock {
  return {
    pixelType: 1,
    dimensions: {
      X: { start: -2131, size: WIDTH },
      Y: { start: -1816, size: HEIGHT },
      Z: { start: z, size: 1 },
      T: { start: 0, size: 1 },
      C: { start: c, size: 1 },
      M: { start: 0, size: 1 },
      V: { start: 0, size: 1 },
      B: { start: 0, size: 1 },
    },
    pixels: gray16Pixels(WIDTH, HEIGHT, (x, y) => sample(c, z, x, y)),
    ...extra,
  }
}

// One Bgr24 frame; its pixels are set by the test.
function colourPlane(width: number, height: number): TestCziSubBlock {
  return {
    pixelType: 3,
    dimensions: {
      X: { start: 0, size: width },
      Y: { start: 0, size: height },
      C: { start: 0, size: 1 },
    },
    pixels: new Uint8Array(width * height * 3),
  }
}

// Two channels at three z planes, channel fastest, as the LSM 700 stack
// `Image 4_Stitch.czi` is stored.
const STACK: TestCziOptions = {
  subBlocks: [0, 1, 2].flatMap((z) => [0, 1].map((c) => plane(c, z))),
  metadataXml: cziMetadataXml({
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
  }),
  metadataFirst: true,
}

function expectedTile(
  width: number,
  height: number,
  value: (x: number, y: number) => number,
) {
  const samples = new Array<number>(CZI_TILE_SIZE * CZI_TILE_SIZE).fill(0)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      samples[y * CZI_TILE_SIZE + x] = value(x, y)
    }
  }

  return samples
}

// The top left `width` × `height` pixels of a tile, as bytes.
function tileImage(
  tile: Uint8Array,
  width: number,
  height: number,
  bytesPerPixel: number,
): Uint8Array {
  const image = new Uint8Array(width * height * bytesPerPixel)

  for (let y = 0; y < height; y += 1) {
    const start = y * CZI_TILE_SIZE * bytesPerPixel
    image.set(
      tile.subarray(start, start + width * bytesPerPixel),
      y * width * bytesPerPixel,
    )
  }

  return image
}

function tileSamples(tile: Uint8Array): number[] {
  return Array.from(new Uint16Array(tile.buffer, tile.byteOffset, tile.byteLength / 2))
}

async function open(
  options: TestCziOptions,
  hash = '',
  onFallback = vi.fn(),
  hostOptions: { readonly exposeContentRange?: boolean } = {},
  volumePlaneCache: VolumePlaneCache | null = null,
) {
  const { fetcher, requests } = rangeFetcher(buildCziFile(options), hostOptions)
  const loader = await openCziImage(`${URL}${hash}`, undefined, onFallback, {
    fetcher,
    byteRangeCache: null,
    volumePlaneCache,
  })

  return { loader, requests, onFallback, fetcher }
}

// The volume plane cache in memory.
function memoryVolumePlanes() {
  const planes = new Map<string, ArrayBuffer>()
  const id = (key: VolumePlaneKey) =>
    [key.namespace, key.url, key.version, key.plane, key.factor].join('\n')
  const cache: VolumePlaneCache = {
    read: (key) => Promise.resolve(planes.get(id(key))?.slice(0) ?? null),
    write: (key, bytes) => {
      planes.set(id(key), bytes.slice().buffer)
      return Promise.resolve()
    },
  }

  return { cache, planes, id }
}

beforeEach(() => {
  clearOpenCziFiles()
})

describe('isCziUrl', () => {
  it('recognizes CZI file names, with a query, hash or Zenodo /content', () => {
    expect(isCziUrl('https://example.test/a/Image%204_Stitch.czi')).toBe(true)
    expect(isCziUrl('https://example.test/a/SLIDE.CZI?token=1')).toBe(true)
    expect(isCziUrl('https://example.test/a/stack.czi#c=1&z=40')).toBe(true)
    expect(isCziUrl('https://zenodo.org/api/records/1/files/a.czi/content')).toBe(true)
    expect(isCziUrl('https://example.test/a/stack.czi.json')).toBe(false)
    expect(isCziUrl('https://example.test/a/stack.czi/contents')).toBe(false)
  })
})

describe('openCziImage', () => {
  it('reads the stack, its channels and z planes from the directory and metadata', async () => {
    const { loader, requests, onFallback } = await open(STACK)

    expect(loader.imageWidth).toBe(WIDTH)
    expect(loader.imageHeight).toBe(HEIGHT)
    expect(loader.numLevels).toBe(1)
    expect(loader.units.micrometersPerPixel).toBeCloseTo(1.25034, 5)
    expect(loader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'Ch2-T1 (Alexa Fluor 568)',
        color: [255, 0, 255],
        // The display window, as a fraction of the 16-bit range.
        contrast: { min: 0, max: 4080 },
        zPlanes: [{ zIndex: 0 }, { zIndex: 1 }, { zIndex: 2 }],
      },
      {
        id: 'Channel:1',
        index: 1,
        name: 'Ch1-T2 (DAPI)',
        color: [0, 0, 255],
        contrast: { min: 0, max: 4043 },
        sourceUrl: `${URL}#c=1`,
        zPlanes: [{ zIndex: 0 }, { zIndex: 1 }, { zIndex: 2 }],
      },
    ])
    expect(loader.zStack).toEqual({
      sizeZ: 3,
      micrometersPerPlane: 2.6792555,
      defaultZPlane: 1,
    })
    expect(loader.timeSeries).toBeUndefined()
    expect(loader.positions).toBeUndefined()
    expect(onFallback).not.toHaveBeenCalled()
    // The header, then the directory and the metadata together, with a HEAD
    // for the size alongside the first read.
    expect(requests).toHaveLength(4)
    expect(requests).toContain('HEAD')
  })

  it('reads a channel’s tile from its own subblock, as an uncompressed 16-bit TIFF tile', async () => {
    const { loader, requests } = await open(STACK, '#c=1')
    const opened = requests.length
    const decoded = await decodeTiffTilePixels(
      await loader.fetchTileBytes(0, 0, 0),
      loader.tileDecodeOptions(),
    )

    expect(decoded.width).toBe(CZI_TILE_SIZE)
    expect(Array.from(decoded.pixels as Uint16Array)).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(1, 1, x, y)),
    )
    // The subblock's header, then its rows.
    expect(requests.length - opened).toBe(2)

    await loader.fetchTileBytes(0, 0, 0)
    expect(requests.length - opened).toBe(2)
  })

  it('opens other z planes and channels from the loader', async () => {
    const { loader } = await open(STACK)
    const top = loader.atPlane({ z: 2 })

    expect(top.url).toBe(`${URL}#z=2`)
    expect(top.zStack?.defaultZPlane).toBe(2)
    expect(loader.atPlane({ z: 2 })).toBe(top)
    expect(top.atPlane({ z: 1 })).toBe(loader)
    expect(tileSamples(await top.fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(0, 2, x, y)),
    )

    const dapi = await openCziImage(
      loader.channels[1]?.sourceUrl ?? '',
      undefined,
      undefined,
      { fetcher: (await open(STACK)).fetcher, byteRangeCache: null },
    )
    expect(tileSamples(await dapi.atPlane({ z: 0 }).fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(1, 0, x, y)),
    )
  })

  it('cuts every tile across a band from one read', async () => {
    const width = 1200
    const { loader, requests } = await open({
      subBlocks: [
        {
          ...plane(0, 0),
          dimensions: {
            X: { start: 0, size: width },
            Y: { start: 0, size: 20 },
            C: { start: 0, size: 1 },
          },
          pixels: gray16Pixels(width, 20, (x, y) => (x + y) % 65_536),
        },
      ],
      metadataXml: null,
    })
    const opened = requests.length
    const tiles = await Promise.all(
      [0, 1, 2].map((col) => loader.fetchTileBytes(0, col, 0)),
    )

    expect(requests.length - opened).toBe(2)
    expect(tileSamples(tiles[2] ?? new Uint8Array())).toEqual(
      expectedTile(
        width - 2 * CZI_TILE_SIZE,
        20,
        (x, y) => (x + 2 * CZI_TILE_SIZE + y) % 65_536,
      ),
    )
  })

  it('skips each subblock’s own metadata to its pixels', async () => {
    const { loader } = await open({
      ...STACK,
      subBlocks: STACK.subBlocks.map((subBlock, index) => ({
        ...subBlock,
        metadata: `<METADATA><Tags><AcquisitionTime>${'x'.repeat(index * 7)}</AcquisitionTime></Tags></METADATA>`,
      })),
    })

    expect(tileSamples(await loader.atPlane({ z: 2 }).fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(0, 2, x, y)),
    )
  })

  it.each([
    ['LZW', { compression: 2 }],
    ['Zstd0', { compression: 5 }],
    ['Zstd1', { compression: 6 }],
    ['Zstd1 with its bytes split', { compression: 6, hiLo: true }],
  ])('decodes %s frames whole, once for every tile', async (_name, compression) => {
    const { loader, requests } = await open({
      ...STACK,
      subBlocks: STACK.subBlocks.map((subBlock) => ({ ...subBlock, ...compression })),
    })
    const opened = requests.length

    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(0, 1, x, y)),
    )
    await loader.fetchTileBytes(0, 0, 0)
    // The subblock's header, then its data.
    expect(requests.length - opened).toBe(2)
  })

  it('shows a colour camera’s frames as one RGB channel', async () => {
    const pixels = new Uint8Array(WIDTH * HEIGHT * 3)

    for (let index = 0; index < WIDTH * HEIGHT; index += 1) {
      // Blue, green, red.
      pixels.set([30, 20, index % 256], index * 3)
    }

    const { loader } = await open({
      subBlocks: [
        {
          pixelType: 3,
          dimensions: {
            X: { start: 0, size: WIDTH },
            Y: { start: 0, size: HEIGHT },
            C: { start: 0, size: 1 },
          },
          pixels,
        },
      ],
      metadataXml: cziMetadataXml({ scaling: { x: 0.22, y: 0.22 } }),
    })
    const tile = await loader.fetchTileBytes(0, 0, 0)

    expect(loader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'RGB',
        color: [255, 255, 255],
        contrast: { min: 0, max: 255 },
        samplesPerPixel: 3,
        alphaFromIntensity: false,
      },
    ])
    expect(loader.tileDecodeOptions()).toMatchObject({
      bitsPerSample: [8, 8, 8],
      samplesPerPixel: 3,
      photometric: 2,
    })
    expect(Array.from(tile.subarray(0, 6))).toEqual([0, 20, 30, 1, 20, 30])
    expect(Array.from(tile.subarray(WIDTH * 3, WIDTH * 3 + 3))).toEqual([0, 0, 0])
  })

  it('turns LZW colour frames red-green-blue, as uncompressed ones', async () => {
    const pixels = new Uint8Array(WIDTH * HEIGHT * 3)

    for (let index = 0; index < WIDTH * HEIGHT; index += 1) {
      pixels.set([30, 20, index % 256], index * 3)
    }

    const { loader } = await open({
      subBlocks: [{ ...colourPlane(WIDTH, HEIGHT), pixels, compression: 2 }],
      metadataXml: null,
    })
    const tile = await loader.fetchTileBytes(0, 0, 0)

    expect(Array.from(tile.subarray(0, 6))).toEqual([0, 20, 30, 1, 20, 30])
  })

  it('decodes JPEG frames, which are red-green-blue already', async () => {
    // A 16 × 16 JFIF of one colour, written by Pillow.
    const { loader, requests } = await open({
      subBlocks: [
        {
          ...colourPlane(16, 16),
          pixels: new Uint8Array(0),
          data: JFIF_YCBCR_TILE,
          compression: 1,
        },
      ],
      metadataXml: null,
    })
    const opened = requests.length
    const tile = await loader.fetchTileBytes(0, 0, 0)

    for (const [index, value] of JPEG_FIXTURE_COLOR.entries()) {
      expect(Math.abs((tile[index] ?? 0) - value)).toBeLessThanOrEqual(3)
      expect(Math.abs((tile[15 * 3 + index] ?? 0) - value)).toBeLessThanOrEqual(3)
    }

    expect(Array.from(tile.subarray(16 * 3, 16 * 3 + 3))).toEqual([0, 0, 0])
    expect(requests.length - opened).toBe(2)
  })

  it('refuses a JPEG frame of another size than its subblock', async () => {
    const { loader } = await open({
      subBlocks: [
        {
          ...colourPlane(20, 16),
          pixels: new Uint8Array(0),
          data: JFIF_YCBCR_TILE,
          compression: 1,
        },
      ],
      metadataXml: null,
    })

    await expect(loader.fetchTileBytes(0, 0, 0)).rejects.toThrow(
      /holds a 16 × 16 JPEG of 3 8-bit components; the directory gives 20 × 16 Bgr24/,
    )
  })

  it.each([
    ['Gray16', 1, 'gradient_gray16.jxr', 'gradient_gray16.u16', 2],
    ['Bgr24, stored blue-green-red,', 3, 'gradient_bgr24.jxr', 'gradient_bgr24.u8', 3],
    ['Bgr48, stored red-green-blue,', 4, 'gradient_rgb48.jxr', 'gradient_rgb48.u16', 6],
  ])(
    'decodes JPEG XR %s frames, red first',
    async (_name, pixelType, encoded, source, bytesPerPixel) => {
      const { loader, requests } = await open({
        subBlocks: [
          {
            pixelType,
            dimensions: {
              X: { start: 0, size: JPEG_XR_FIXTURE_WIDTH },
              Y: { start: 0, size: JPEG_XR_FIXTURE_HEIGHT },
              C: { start: 0, size: 1 },
            },
            pixels: new Uint8Array(0),
            data: jpegXrFixture(encoded),
            compression: 4,
          },
        ],
        metadataXml: null,
      })
      const opened = requests.length
      const tile = await loader.fetchTileBytes(0, 0, 0)

      expect(
        tileImage(tile, JPEG_XR_FIXTURE_WIDTH, JPEG_XR_FIXTURE_HEIGHT, bytesPerPixel),
      ).toEqual(jpegXrFixture(source))
      expect(requests.length - opened).toBe(2)
    },
  )

  it('refuses a JPEG XR frame of another size than its subblock', async () => {
    const { loader } = await open({
      subBlocks: [
        {
          ...plane(0, 0),
          dimensions: {
            X: { start: 0, size: JPEG_XR_FIXTURE_WIDTH + 1 },
            Y: { start: 0, size: JPEG_XR_FIXTURE_HEIGHT },
            C: { start: 0, size: 1 },
          },
          pixels: new Uint8Array(0),
          data: jpegXrFixture('gradient_gray16.jxr'),
          compression: 4,
        },
      ],
      metadataXml: null,
    })

    await expect(loader.fetchTileBytes(0, 0, 0)).rejects.toThrow(
      'The JPEG XR image is 45 × 37 pixels of 1 16-bit sample(s); 46 × 37 pixels of 1 16-bit sample(s) were expected.',
    )
  })

  it('reads a frame stored raw under a compression flag as rows', async () => {
    const { loader, requests } = await open({
      ...STACK,
      subBlocks: STACK.subBlocks.map((subBlock) => ({
        ...subBlock,
        compression: 5,
        data: subBlock.pixels,
      })),
    })
    const opened = requests.length

    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(0, 1, x, y)),
    )
    expect(requests.length - opened).toBe(2)
  })

  it('shows scenes as positions, each frame from the top left', async () => {
    const scene = (s: number, width: number, height: number): TestCziSubBlock => ({
      pixelType: 0,
      dimensions: {
        X: { start: 5000 * s, size: width },
        Y: { start: 0, size: height },
        C: { start: 0, size: 1 },
        S: { start: s, size: 1 },
      },
      pixels: new Uint8Array(width * height).fill(10 + s),
    })
    const { loader } = await open(
      {
        subBlocks: [scene(0, 20, 10), scene(1, 12, 16)],
        metadataXml: cziMetadataXml({
          scenes: [
            { index: 0, name: 'Left' },
            { index: 1, name: 'Right' },
          ],
        }),
      },
      '#p=1',
    )

    expect(loader.imageWidth).toBe(20)
    expect(loader.imageHeight).toBe(16)
    expect(loader.positions).toEqual({
      sizeP: 2,
      defaultPosition: 1,
      names: ['Left', 'Right'],
      noun: { singular: 'scene', plural: 'scenes' },
    })

    const right = await loader.fetchTileBytes(0, 0, 0)
    const left = await loader.atPlane({ p: 0 }).fetchTileBytes(0, 0, 0)

    expect([right[0], right[11], right[12], right[15 * CZI_TILE_SIZE]]).toEqual([
      11, 11, 0, 11,
    ])
    expect([left[19], left[9 * CZI_TILE_SIZE], left[10 * CZI_TILE_SIZE]]).toEqual([
      10, 10, 0,
    ])
  })

  it('leaves a plane the file does not have blank, without reading', async () => {
    const { loader, requests } = await open({
      ...STACK,
      subBlocks: STACK.subBlocks.filter((_subBlock, index) => index !== 4),
    })
    const opened = requests.length
    const tile = await loader.atPlane({ z: 2 }).fetchTileBytes(0, 0, 0)

    expect(tile.every((byte) => byte === 0)).toBe(true)
    expect(requests.length).toBe(opened)
  })

  it('reads a directory longer than the first read in a second', async () => {
    // 92-byte entries: more than the 256 KiB read ahead.
    const planes = 3000
    const { loader, requests } = await open({
      subBlocks: Array.from({ length: planes }, (_value, z) => ({
        pixelType: 0,
        dimensions: {
          X: { start: 0, size: 1 },
          Y: { start: 0, size: 1 },
          Z: { start: z, size: 1 },
        },
        pixels: Uint8Array.of(z % 256),
      })),
      metadataXml: null,
    })

    expect(loader.zStack?.sizeZ).toBe(planes)
    // HEAD, the header, and the directory in two reads.
    expect(requests).toHaveLength(4)
    expect((await loader.atPlane({ z: 2900 }).fetchTileBytes(0, 0, 0))[0]).toBe(
      2900 % 256,
    )
  })

  it('asks for the size when the host hides Content-Range', async () => {
    const { loader, requests } = await open(STACK, '', vi.fn(), {
      exposeContentRange: false,
    })

    expect(loader.imageWidth).toBe(WIDTH)
    expect(requests).toContain('HEAD')
  })

  it('opens with defaults, and says so, when the metadata is missing or unreadable', async () => {
    const missing = await open({ ...STACK, metadataXml: null })

    expect(missing.loader.channels.map((channel) => channel.name)).toEqual([
      'Channel 1',
      'Channel 2',
    ])
    expect(missing.loader.channels[0]?.contrast).toEqual({ min: 0, max: 65_535 })
    expect(missing.loader.units.micrometersPerPixel).toBe(1)
    expect(missing.onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'CZI image',
        message: expect.stringContaining('the file has no metadata segment') as unknown,
      }),
    )

    clearOpenCziFiles()
    const broken = await open({ ...STACK, metadataXml: '<ImageDocument><Metadata>' })

    expect(broken.loader.imageWidth).toBe(WIDTH)
    expect(broken.onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('not well-formed') as unknown,
      }),
    )
  })

  it('says when it shows only the first of other dimensions', async () => {
    const { onFallback } = await open({
      ...STACK,
      subBlocks: [0, 1].map((h) => ({
        ...plane(0, 0),
        dimensions: { ...plane(0, 0).dimensions, H: { start: h, size: 1 } },
      })),
    })

    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The file has 2 phases; the viewer shows the first.',
      }),
    )
  })

  it('draws a mosaic’s tiles at their coordinates, a later tile over an earlier one (plan 39, M3)', async () => {
    // Scene 0: three 40 × 30 tiles stored M0, M2, M1; scene 1: one 20 × 20.
    const mosaicTile = (
      m: number,
      x: number,
      y: number,
      s = 0,
      size = [WIDTH, HEIGHT],
    ) => ({
      pixelType: 1,
      dimensions: {
        X: { start: x, size: size[0] ?? WIDTH },
        Y: { start: y, size: size[1] ?? HEIGHT },
        C: { start: 0, size: 1 },
        S: { start: s, size: 1 },
        M: { start: m, size: 1 },
      },
      pixels: gray16Pixels(
        size[0] ?? WIDTH,
        size[1] ?? HEIGHT,
        (px, py) => 1000 * (m + 1) + 40 * py + px,
      ),
    })
    const subBlocks = [
      mosaicTile(0, 1000, 500),
      mosaicTile(2, 1030, 500),
      mosaicTile(1, 1000, 525),
      mosaicTile(0, 5000, 5000, 1, [20, 20]),
    ]
    const { loader, onFallback } = await open({ subBlocks })

    expect([loader.imageWidth, loader.imageHeight, loader.numLevels]).toEqual([70, 55, 1])
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/mosaic of up to 3 tiles/),
      }),
    )
    const samples = tileSamples(await loader.fetchTileBytes(0, 0, 0))
    const at = (x: number, y: number) => samples[y * CZI_TILE_SIZE + x]

    // M0 alone; M2 over M0; M1 over M0; M2 over M1; no tile.
    expect([at(0, 0), at(35, 0), at(0, 27), at(35, 27), at(60, 40)]).toEqual([
      1000, 3005, 2080, 4085, 0,
    ])

    // Scene 1 from the top left of its own tiles.
    const scene = tileSamples(await loader.atPlane({ p: 1 }).fetchTileBytes(0, 0, 0))
    expect([scene[0], scene[19 * CZI_TILE_SIZE + 19], scene[20]]).toEqual([1000, 1779, 0])
  })

  it('reads a mosaic’s zoomed-out levels from its reduced copies, averaging a level it has none for', async () => {
    // Two 600 × 300 Gray8 tiles side by side, and a copy at half size of
    // other values, which the levels must show.
    const gray8 = (
      x: number,
      width: number,
      height: number,
      value: number,
      stored = 1,
      m?: number,
    ) => ({
      pixelType: 0,
      dimensions: {
        X: { start: x, size: width, storedSize: width / stored },
        Y: { start: 0, size: height, storedSize: height / stored },
        C: { start: 0, size: 1 },
        ...(m === undefined ? {} : { M: { start: m, size: 1 } }),
      },
      pixels: new Uint8Array((width / stored) * (height / stored)).fill(value),
    })
    const { loader, requests } = await open({
      subBlocks: [
        gray8(0, 600, 300, 10, 1, 0),
        gray8(600, 600, 300, 20, 1, 1),
        gray8(0, 1200, 300, 77, 2),
      ],
    })

    expect(loader.numLevels).toBe(3)
    expect(loader.tileSourceSize(1, 1, 0)).toEqual({ width: 88, height: 150 })
    expect(loader.tileBounds(2, 0, 0)).toMatchObject({ maxX: 1200, maxY: 300 })
    expect([loader.bestLevel(1), loader.bestLevel(0.5), loader.bestLevel(0.2)]).toEqual([
      0, 1, 2,
    ])

    const opened = requests.length
    const level1 = await loader.fetchTileBytes(1, 0, 0)
    const level2 = await loader.fetchTileBytes(2, 0, 0)

    expect([
      level1[0],
      level1[149 * CZI_TILE_SIZE + 511],
      level1[150 * CZI_TILE_SIZE],
    ]).toEqual([77, 77, 0])
    expect([level2[0], level2[74 * CZI_TILE_SIZE + 299], level2[300]]).toEqual([
      77, 77, 0,
    ])
    // Only the copy is read: its header and its pixels.
    expect(requests.length - opened).toBe(2)
    // Full resolution: the tiles, x 512 in the first and 612 in the second.
    const full = await loader.fetchTileBytes(0, 1, 0)
    expect([full[0], full[100]]).toEqual([10, 20])
  })

  it('averages a mosaic’s levels from its tiles when it has no copies, over the pixels they cover', async () => {
    // Two 600 × 300 Gray8 tiles with a 2-pixel gap at x 600 and 601.
    const gray8 = (x: number, value: number, m: number) => ({
      pixelType: 0,
      dimensions: {
        X: { start: x, size: 600 },
        Y: { start: 0, size: 300 },
        C: { start: 0, size: 1 },
        M: { start: m, size: 1 },
      },
      pixels: new Uint8Array(600 * 300).fill(value),
    })
    const { loader } = await open({ subBlocks: [gray8(0, 10, 0), gray8(602, 30, 1)] })

    expect([loader.imageWidth, loader.numLevels]).toEqual([1202, 3])
    const level2 = await loader.fetchTileBytes(2, 0, 0)

    // Ratio 4: x 596–599 is the first tile; 600–603 only the second covers.
    expect([level2[0], level2[149], level2[150], level2[300], level2[301]]).toEqual([
      10, 10, 30, 30, 0,
    ])
  })

  it.each([
    [
      'chunked frames',
      { subBlocks: [{ ...plane(0, 0), compression: 7 }] },
      /compressed with code 7,/,
    ],
    [
      'lossless JPEG frames',
      { subBlocks: [{ ...plane(0, 0), compression: 3 }] },
      /compressed with code 3,/,
    ],
    [
      'floating-point pixels',
      { subBlocks: [{ ...plane(0, 0), pixelType: 2 }] },
      /stores Gray32Float pixels/,
    ],
    [
      'subblocks in other files',
      { subBlocks: [{ ...plane(0, 0), filePart: 1 }] },
      /multi-file CZI/,
    ],
    [
      'a later part of a multi-file CZI',
      { subBlocks: [plane(0, 0)], filePart: 2 },
      /part 3/,
    ],
  ] satisfies [string, TestCziOptions, RegExp][])(
    'refuses %s',
    async (_name, options, message) => {
      await expect(open(options)).rejects.toThrow(message)
    },
  )
})

describe('CZI volumes', () => {
  it('lists the image and its halvings in x and y, every plane kept', async () => {
    const { loader } = await open({
      subBlocks: [0, 1, 2].map((z) => ({
        ...plane(0, z),
        dimensions: {
          X: { start: 0, size: 200 },
          Y: { start: 0, size: 150 },
          Z: { start: z, size: 1 },
        },
        pixels: new Uint8Array(200 * 150 * 2),
      })),
      metadataXml: cziMetadataXml({ scaling: { x: 0.5, y: 0.5, z: 2 } }),
    })

    expect(loader.volumeLevels()).toEqual([
      {
        level: 0,
        width: 200,
        height: 150,
        depth: 3,
        voxelSize: { x: 0.5, y: 0.5, z: 2 },
      },
      { level: 1, width: 100, height: 75, depth: 3, voxelSize: { x: 1, y: 1, z: 2 } },
      { level: 2, width: 50, height: 38, depth: 3, voxelSize: { x: 2, y: 2, z: 2 } },
    ])
    expect(loader.atPlane({ z: 2 }).volumeLevels()).toBe(loader.volumeLevels())
  })

  it('has none for a single plane or a colour channel', async () => {
    const single = await open({ subBlocks: [plane(0, 0)], metadataXml: null })
    const colour = await open({
      subBlocks: [0, 1].map((z) => ({
        ...colourPlane(WIDTH, HEIGHT),
        dimensions: {
          ...colourPlane(WIDTH, HEIGHT).dimensions,
          Z: { start: z, size: 1 },
        },
      })),
      metadataXml: null,
    })

    expect(single.loader.volumeLevels()).toEqual([])
    expect(colour.loader.volumeLevels()).toEqual([])
  })

  it("reads the channel's every plane at full resolution", async () => {
    const { loader } = await open(STACK, '#c=1')
    const onProgress = vi.fn()
    const volume = await loader.loadVolume(0, undefined, onProgress)

    expect(volume).toMatchObject({ width: WIDTH, height: HEIGHT, depth: 3 })
    expect(volume.data).toBeInstanceOf(Uint16Array)
    expect(
      Array.from(volume.data.subarray(2 * WIDTH * HEIGHT, 2 * WIDTH * HEIGHT + 3)),
    ).toEqual([sample(1, 2, 0, 0), sample(1, 2, 1, 0), sample(1, 2, 2, 0)])
    expect(volume.data[WIDTH * HEIGHT + 5 * WIDTH + 7]).toBe(sample(1, 1, 7, 5))
    expect(onProgress.mock.calls.map(([planes]) => planes as number)).toEqual([1, 2, 3])
  })

  it('averages each square of pixels into a voxel, at the edges too', async () => {
    // 129 × 3 pixels of x + 10y (+ 100 at z 1), read at half size: 65 × 2
    // voxels, the last column and row from one pixel's width or height.
    const { loader } = await open({
      subBlocks: [0, 1].map((z) => ({
        pixelType: 0,
        dimensions: {
          X: { start: 0, size: 129 },
          Y: { start: 0, size: 3 },
          Z: { start: z, size: 1 },
        },
        pixels: Uint8Array.from(
          { length: 129 * 3 },
          (_value, index) => (index % 129) + 10 * Math.floor(index / 129) + 100 * z,
        ),
      })),
      metadataXml: null,
    })
    const volume = await loader.loadVolume(1)
    const voxel = (z: number, row: number, col: number) =>
      volume.data[z * 130 + row * 65 + col]

    expect(loader.volumeLevels()[1]).toMatchObject({ width: 65, height: 2, depth: 2 })
    expect(volume.data).toBeInstanceOf(Uint8Array)
    // (0 + 1 + 10 + 11) / 4 = 5.5, and row 2 alone: (20 + 21) / 2 = 20.5.
    expect([voxel(0, 0, 0), voxel(0, 1, 0), voxel(0, 0, 10)]).toEqual([6, 21, 26])
    // Column 128 alone: (128 + 138) / 2, then 148.
    expect([voxel(0, 0, 64), voxel(0, 1, 64), voxel(1, 1, 64)]).toEqual([133, 148, 248])
  })

  it('reads compressed frames whole, and leaves missing planes blank', async () => {
    const { loader } = await open({
      ...STACK,
      subBlocks: STACK.subBlocks
        .filter((_subBlock, index) => index !== 2)
        .map((subBlock) => ({ ...subBlock, compression: 6, hiLo: true })),
    })
    const volume = await loader.loadVolume(0)
    const planeSize = WIDTH * HEIGHT

    expect(
      volume.data.subarray(planeSize, 2 * planeSize).every((value) => value === 0),
    ).toBe(true)
    expect(volume.data[2 * planeSize + 3]).toBe(sample(0, 2, 3, 0))
  })

  it('uses bands the 2D view read, and keeps none of its own', async () => {
    const { loader, requests } = await open(STACK)
    const opened = requests.length

    // The middle plane's header and band, for the 2D view.
    await loader.fetchTileBytes(0, 0, 0)
    expect(requests.length - opened).toBe(2)

    // The other two planes' headers and bands.
    await loader.loadVolume(0)
    expect(requests.length - opened).toBe(6)

    // Plane 0's band again: the volume did not keep it.
    await loader.atPlane({ z: 0 }).fetchTileBytes(0, 0, 0)
    expect(requests.length - opened).toBe(7)
  })

  it('lists every few planes when asked, as far apart as they are', async () => {
    const { loader } = await open(STACK)
    const everyOther = loader.volumeLevels(2)

    expect(everyOther[0]).toEqual({
      level: 0,
      width: WIDTH,
      height: HEIGHT,
      depth: 2,
      voxelSize: { x: 1.25033945, y: 1.25033945, z: 2 * 2.6792555 },
      planeStride: 2,
    })
    expect(loader.atPlane({ z: 1 }).volumeLevels(2)).toBe(everyOther)
    expect(loader.volumeLevels(1)).toBe(loader.volumeLevels())
    expect(() => loader.volumeLevels(0)).toThrow(/whole number from 1/)
  })

  it('reads only every few planes, from the first', async () => {
    const { loader, requests } = await open(STACK, '#c=1')
    const opened = requests.length
    const onProgress = vi.fn()
    const volume = await loader.loadVolume(0, undefined, onProgress, 2)
    const planeSize = WIDTH * HEIGHT

    expect(volume).toMatchObject({ width: WIDTH, height: HEIGHT, depth: 2 })
    expect([volume.data[3], volume.data[planeSize + 3]]).toEqual([
      sample(1, 0, 3, 0),
      sample(1, 2, 3, 0),
    ])
    expect(onProgress.mock.calls.map(([planes]) => planes as number)).toEqual([1, 2])
    // Planes 0 and 2: a header and a band each.
    expect(requests.length - opened).toBe(4)
  })

  it('keeps each plane read, and reads none it kept', async () => {
    const kept = memoryVolumePlanes()
    const first = await open(STACK, '#c=1', vi.fn(), {}, kept.cache)
    const volume = await first.loader.loadVolume(0)

    await vi.waitFor(() => {
      expect(kept.planes.size).toBe(3)
    })

    // Another visit: the file opened again, no plane read.
    clearOpenCziFiles()
    const again = await open(STACK, '#c=1', vi.fn(), {}, kept.cache)
    const opened = again.requests.length
    const onProgress = vi.fn()

    expect(await again.loader.loadVolume(0, undefined, onProgress)).toEqual(volume)
    expect(again.requests.length).toBe(opened)
    expect(onProgress).toHaveBeenCalledTimes(3)
    // Every other plane is among them.
    expect((await again.loader.loadVolume(0, undefined, undefined, 2)).depth).toBe(2)
    expect(again.requests.length).toBe(opened)
    // The other channel's subblocks are not.
    const dapi = await openCziImage(URL, undefined, vi.fn(), {
      fetcher: again.fetcher,
      byteRangeCache: null,
      volumePlaneCache: kept.cache,
    })
    await dapi.loadVolume(0)
    expect(again.requests.length).toBeGreaterThan(opened)
  })

  it('reads a plane again when the one kept has another size', async () => {
    const kept = memoryVolumePlanes()
    const { loader, requests } = await open(STACK, '', vi.fn(), {}, kept.cache)
    const opened = requests.length

    await loader.loadVolume(0)
    await vi.waitFor(() => {
      expect(kept.planes.size).toBe(3)
    })
    for (const key of kept.planes.keys()) kept.planes.set(key, new ArrayBuffer(4))
    clearOpenCziFiles()

    const again = await open(STACK, '', vi.fn(), {}, kept.cache)
    const reopened = again.requests.length
    const volume = await again.loader.loadVolume(0)

    expect(volume.data[WIDTH + 2]).toBe(sample(0, 0, 2, 1))
    expect(again.requests.length - reopened).toBe(requests.length - opened)
  })

  it('stops when aborted, and refuses a level it does not have', async () => {
    const { loader } = await open(STACK)
    const controller = new AbortController()
    controller.abort()

    await expect(loader.loadVolume(0, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(loader.loadVolume(4)).rejects.toThrow(/no level 4/)
  })
})
