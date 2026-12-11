import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeTiffTilePixels } from '../codecs/tiffTile'
import { micrometers } from '../data/coords'
import {
  encodeTestPng,
  patternSamples,
  pngWithChunks,
  rasterFixture,
} from '../test/rasterFixtures'
import {
  MAX_RASTER_DECODED_BYTES,
  RASTER_TILE_SIZE,
  rasterDecodedSize,
  readRasterImage,
  type RasterImage,
} from './rasterImage'
import { clearOpenRasterImages, openRasterImage } from './rasterLoader'
import { halvedRasterLevel, rasterLevels } from './rasterPixels'

const URL = 'https://example.test/images/section.png'

// Serves `file` in chunks of `chunkBytes`, counting the bytes the reader
// took.
function fileFetcher(
  file: Uint8Array,
  options: {
    readonly status?: number
    readonly chunkBytes?: number
    // False leaves it out; a number states another size.
    readonly contentLength?: boolean | number
  } = {},
) {
  const chunkBytes = options.chunkBytes ?? 64 * 1024
  const state = { requests: 0, bytesSent: 0 }
  const fetcher = vi.fn(() => {
    state.requests += 1
    let offset = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= file.byteLength) {
          controller.close()
          return
        }

        const chunk = file.slice(offset, offset + chunkBytes)
        offset += chunk.byteLength
        state.bytesSent = offset
        controller.enqueue(chunk)
      },
    })

    return Promise.resolve(
      new Response(body, {
        status: options.status ?? 200,
        headers:
          options.contentLength === false
            ? {}
            : {
                'Content-Length': (typeof options.contentLength === 'number'
                  ? options.contentLength
                  : file.byteLength
                ).toString(),
              },
      }),
    )
  })

  return { fetcher: fetcher as unknown as typeof fetch, state }
}

// The start of a PNG whose header says 9,000 × 9,000 16-bit RGB (486 MB
// decoded), with a token of image data: all the size check reads. Writing
// the whole image took over 30 s under V8 coverage.
function largePngStart(): Uint8Array {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, 9000)
  view.setUint32(4, 9000)
  header[8] = 16
  header[9] = 2

  return pngWithChunks([
    ['IHDR', header],
    ['IDAT', new Uint8Array([0x78, 0x9c, 0x03, 0x00])],
  ])
}

function tileSamples16(tile: Uint8Array): number[] {
  return Array.from(new Uint16Array(tile.buffer, tile.byteOffset, tile.byteLength / 2))
}

// A copy of a JPEG fixture whose frame header states another size.
function jpegOfSize(name: string, width: number, height: number): Uint8Array {
  const bytes = rasterFixture(name).slice()

  for (let index = 2; index + 8 < bytes.length; index += 1) {
    const marker = bytes[index + 1] ?? 0

    if (bytes[index] === 0xff && marker >= 0xc0 && marker <= 0xc2) {
      new DataView(bytes.buffer).setUint16(index + 5, height)
      new DataView(bytes.buffer).setUint16(index + 7, width)
      return bytes
    }
  }

  throw new Error(`${name} has no frame header.`)
}

beforeEach(() => {
  clearOpenRasterImages()
})

describe('openRasterImage', () => {
  // 1100 × 700 16-bit grey: levels of 1100, 550 and 275 pixels across.
  const WIDTH = 1100
  const HEIGHT = 700
  const GREY = patternSamples(WIDTH, HEIGHT, 1, 65_535)
  const GREY_PNG = encodeTestPng({
    width: WIDTH,
    height: HEIGHT,
    colorType: 0,
    bitDepth: 16,
    samples: GREY,
    filters: [1, 4],
    physical: { x: 2_000_000, y: 2_000_000, unit: 1 },
  })

  it('shows a grey PNG as one white channel with halved levels', async () => {
    const { fetcher } = fileFetcher(GREY_PNG)
    const onFallback = vi.fn()
    const loader = await openRasterImage(URL, undefined, onFallback, { fetcher })

    expect(loader.numLevels).toBe(3)
    expect(loader.imageWidth).toBe(WIDTH)
    expect(loader.imageHeight).toBe(HEIGHT)
    // The resolution PNG records is a print setting.
    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(loader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'Grey',
        color: [255, 255, 255],
        contrast: { min: 0, max: 65_535 },
      },
    ])
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'PNG image',
        message:
          'The file records 2,000,000 pixels per metre (pHYs), a print resolution rather than a pixel size, so the scale bar assumes 1 µm per pixel.',
      }),
    )
  })

  it('cuts tiles from the levels, padded to the tile size, which the tile decoder reads', async () => {
    const { fetcher } = fileFetcher(GREY_PNG)
    const loader = await openRasterImage(URL, undefined, undefined, { fetcher })
    const edge = await loader.fetchTileBytes(0, 2, 1)
    const decoded = await decodeTiffTilePixels(edge, loader.tileDecodeOptions())

    expect(loader.tileSourceSize(0, 2, 1)).toEqual({ width: 76, height: 188 })
    expect(edge.byteLength).toBe(RASTER_TILE_SIZE * RASTER_TILE_SIZE * 2)

    const samples = tileSamples16(edge)
    for (const [x, y] of [
      [0, 0],
      [75, 0],
      [10, 187],
    ] as const) {
      expect(samples[y * RASTER_TILE_SIZE + x]).toBe(GREY[(512 + y) * WIDTH + 1024 + x])
    }
    // Past the image's edge.
    expect(samples[76]).toBe(0)
    expect(Array.from(decoded.pixels.slice(0, 76))).toEqual(samples.slice(0, 76))

    const level1 = halvedRasterLevel(
      { width: WIDTH, height: HEIGHT, data: new Uint16Array(GREY) },
      1,
    )
    const coarse = tileSamples16(await loader.fetchTileBytes(1, 1, 0))
    expect(coarse[0]).toBe(level1.data[512])
    expect(coarse[3 * RASTER_TILE_SIZE + 37]).toBe(level1.data[3 * 550 + 512 + 37])
  })

  it('places each level’s tiles over the image, cut at its edges', async () => {
    const { fetcher } = fileFetcher(GREY_PNG)
    const loader = await openRasterImage(URL, undefined, undefined, { fetcher })

    expect(loader.tileBounds(0, 2, 1)).toEqual({
      minX: 1024,
      maxX: 1100,
      minY: 512,
      maxY: 700,
    })
    expect(loader.tileBounds(1, 1, 0)).toEqual({
      minX: 1024,
      maxX: 1100,
      minY: 0,
      maxY: 700,
    })
    expect(loader.tileBounds(2, 0, 0)).toEqual({
      minX: 0,
      maxX: 1100,
      minY: 0,
      maxY: 700,
    })
    expect(loader.tilesForLevel(0)).toHaveLength(6)
    expect(loader.tilesForLevel(2)).toEqual([{ col: 0, row: 0 }])
    expect(
      loader.tilesForBbox(0, {
        minX: micrometers(600),
        maxX: micrometers(700),
        minY: micrometers(10),
        maxY: micrometers(20),
      }),
    ).toEqual([{ col: 1, row: 0 }])
    // Half a screen pixel per µm: level 1's 2 µm pixels.
    expect(loader.bestLevel(0.5)).toBe(1)
    expect(loader.bestLevel(1)).toBe(0)
    expect(loader.bestLevel(0.01)).toBe(2)
  })

  it('shows colour as one RGB channel', async () => {
    const rgb = encodeTestPng({
      width: 30,
      height: 20,
      colorType: 2,
      bitDepth: 8,
      samples: patternSamples(30, 20, 3, 255),
    })
    const { fetcher } = fileFetcher(rgb)
    const onFallback = vi.fn()
    const loader = await openRasterImage(URL, undefined, onFallback, { fetcher })
    const tile = await loader.fetchTileBytes(0, 0, 0)

    expect(loader.numLevels).toBe(1)
    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(loader.channels[0]).toMatchObject({
      name: 'RGB',
      color: [255, 255, 255],
      samplesPerPixel: 3,
      alphaFromIntensity: false,
    })
    expect(loader.tileDecodeOptions()).toMatchObject({
      samplesPerPixel: 3,
      bitsPerSample: [8, 8, 8],
      photometric: 2,
    })
    expect(Array.from(tile.subarray(0, 6))).toEqual(
      patternSamples(30, 20, 3, 255).slice(0, 6),
    )
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'The file does not give a pixel size, so the scale bar assumes 1 µm per pixel.',
      }),
    )
  })

  it('keeps alpha as a fourth sample', async () => {
    const { fetcher } = fileFetcher(rasterFixture('palette_trns.png'))
    const loader = await openRasterImage(URL, undefined, undefined, { fetcher })
    const decoded = await decodeTiffTilePixels(
      await loader.fetchTileBytes(0, 0, 0),
      loader.tileDecodeOptions(),
    )

    expect(loader.channels[0]).toMatchObject({ name: 'RGBA', samplesPerPixel: 4 })
    expect(decoded.samplesPerPixel).toBe(4)
    expect(Array.from(decoded.pixels.slice(0, 4))).toEqual(
      Array.from(rasterFixture('palette_trns.u8').subarray(0, 4)),
    )
  })

  it('reads a JPEG whatever its name says, and takes the file once for every open', async () => {
    const { fetcher, state } = fileFetcher(rasterFixture('gray.jpg'))
    const url = 'https://example.test/images/photo.png'
    const [first, second] = await Promise.all([
      openRasterImage(url, undefined, undefined, { fetcher, browserDecoder: false }),
      openRasterImage(`${url}#view`, undefined, undefined, {
        fetcher,
        browserDecoder: false,
      }),
    ])

    expect(state.requests).toBe(1)
    expect(first.image).toBe(second.image)
    expect(first.image.format).toBe('jpeg')
    expect(second.url).toBe(`${url}#view`)
    expect(first.channels[0]?.name).toBe('Grey')
  })

  it('refuses an image too large to decode once its header has come, before the rest', async () => {
    // A 9,000-pixel square of 16-bit RGB decodes to 486 MB: the header
    // tells, so the file is not read on.
    const large = largePngStart()
    const padded = new Uint8Array(4 * 1024 * 1024)
    padded.set(large)
    const { fetcher, state } = fileFetcher(padded)

    await expect(openRasterImage(URL, undefined, undefined, { fetcher })).rejects.toThrow(
      `The PNG decodes to 463 MB, over the ${(MAX_RASTER_DECODED_BYTES / (1024 * 1024)).toString()} MB`,
    )
    expect(state.bytesSent).toBeLessThan(1024 * 1024)
  })

  it("shows a JPEG too large to decode whole at an eighth of its size, in the file's pixels (plan 42)", async () => {
    const { fetcher } = fileFetcher(rasterFixture('rgb444.jpg'))
    const onFallback = vi.fn()
    const loader = await openRasterImage(
      'https://example.test/images/section.jpg',
      undefined,
      onFallback,
      // 4,995 bytes whole, 90 at an eighth.
      { fetcher, browserDecoder: false, maxDecodedBytes: 100 },
    )

    expect(loader.image.reduction).toBe(8)
    expect([loader.imageWidth, loader.imageHeight, loader.numLevels]).toEqual([45, 37, 1])
    expect(loader.tileSourceSize(0, 0, 0)).toEqual({ width: 6, height: 5 })
    expect(loader.tileBounds(0, 0, 0)).toEqual({ minX: 0, maxX: 45, minY: 0, maxY: 37 })
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'JPEG image',
        message: expect.stringContaining(
          'more than the viewer decodes from one file, so it is shown at 1/8 of its size, each pixel the mean of a block 8 pixels across.',
        ) as unknown,
      }),
    )
  })

  it("places a reduced image's levels in the file's pixels (plan 42)", async () => {
    // 4,200 × 20 read at an eighth: levels of 525 × 3 and 263 × 2.
    const reduced = {
      width: 525,
      height: 3,
      samplesPerPixel: 1,
      bitsPerSample: 8,
      data: new Uint8Array(525 * 3),
    } as const
    const image: RasterImage = {
      format: 'jpeg',
      width: 4200,
      height: 20,
      reduction: 8,
      samplesPerPixel: 1,
      bitsPerSample: 8,
      valueRange: 255,
      levels: rasterLevels(reduced, RASTER_TILE_SIZE),
      fileBytes: 1,
    }
    const loader = await openRasterImage(
      'https://example.test/images/wide.jpg',
      undefined,
      undefined,
      { read: () => Promise.resolve(image) },
    )

    expect(loader.numLevels).toBe(2)
    expect(loader.tileBounds(0, 1, 0)).toEqual({
      minX: 4096,
      maxX: 4200,
      minY: 0,
      maxY: 20,
    })
    expect(loader.tileBounds(1, 0, 0)).toEqual({ minX: 0, maxX: 4200, minY: 0, maxY: 20 })
    // A file pixel drawn at 1/8 or 1/16 of a screen pixel, and larger.
    expect([
      loader.bestLevel(1 / 8),
      loader.bestLevel(1 / 16),
      loader.bestLevel(4),
    ]).toEqual([0, 1, 0])
  })

  it('lets a sequential JPEG too large to decode whole past the header check, and refuses a progressive one there (plan 42)', async () => {
    expect(rasterDecodedSize(jpegOfSize('rgb444.jpg', 20_000, 20_000))).toEqual({
      whole: 1_200_000_000,
      reduced: 18_750_000,
    })

    const progressive = new Uint8Array(4 * 1024 * 1024)
    progressive.set(jpegOfSize('progressive.jpg', 20_000, 20_000))
    const { fetcher, state } = fileFetcher(progressive)

    await expect(
      openRasterImage('https://example.test/images/large.jpg', undefined, undefined, {
        fetcher,
      }),
    ).rejects.toThrow(
      'The JPEG decodes to 1,144 MB, over the 256 MB the viewer decodes from one file: it has no pyramid, so it is read whole, and only a baseline or extended JPEG of one or three components can be read at an eighth of its size.',
    )
    expect(state.bytesSent).toBeLessThan(1024 * 1024)
  })

  it('refuses a file larger than it reads whole, before reading it all (plan 42)', async () => {
    const file = new Uint8Array(20_000)
    file.set(rasterFixture('rgb444.jpg'))
    const { fetcher, state } = fileFetcher(file, {
      chunkBytes: 1000,
      contentLength: false,
    })

    await expect(
      readRasterImage(URL, { fetcher, maxFileBytes: 2000, browserDecoder: false }),
    ).rejects.toThrow('MB or more, over the 0 MB the viewer reads whole.')
    expect(state.bytesSent).toBeLessThan(5000)
  })

  it('allocates the size the host states only once the header has passed', async () => {
    const large = largePngStart()
    const padded = new Uint8Array(600 * 1024)
    padded.set(large)
    // A stated size no array can have: allocating it would throw.
    const { fetcher } = fileFetcher(padded, {
      chunkBytes: 100 * 1024,
      contentLength: Number.MAX_SAFE_INTEGER,
    })

    await expect(openRasterImage(URL, undefined, undefined, { fetcher })).rejects.toThrow(
      'The PNG decodes to 463 MB',
    )
  })

  it('says when the address returns a web page or an error', async () => {
    const page = new TextEncoder().encode('<!doctype html><title>Sign in</title>')

    await expect(
      openRasterImage(URL, undefined, undefined, { fetcher: fileFetcher(page).fetcher }),
    ).rejects.toThrow('The address returned a web page, not a PNG or JPEG file.')
    clearOpenRasterImages()
    await expect(
      openRasterImage(URL, undefined, undefined, {
        fetcher: fileFetcher(page, { status: 404 }).fetcher,
      }),
    ).rejects.toThrow(`The image ${URL} returned HTTP 404.`)
  })

  it('reads a body whose size the host does not give', async () => {
    const { fetcher } = fileFetcher(GREY_PNG, {
      contentLength: false,
      chunkBytes: 100_000,
    })
    const loader = await openRasterImage(URL, undefined, undefined, { fetcher })

    expect(tileSamples16(await loader.fetchTileBytes(0, 0, 0))[513]).toBe(GREY[WIDTH + 1])
  })

  it('reports the bytes read, with the size the host gives', async () => {
    const { fetcher } = fileFetcher(GREY_PNG, {
      chunkBytes: Math.ceil(GREY_PNG.byteLength / 4),
    })
    const onProgress = vi.fn()
    await openRasterImage(URL, undefined, undefined, { fetcher, onProgress })

    expect(onProgress).toHaveBeenLastCalledWith(GREY_PNG.byteLength, GREY_PNG.byteLength)
    expect(onProgress).toHaveBeenCalledTimes(4)
  })
})

describe('rasterLevels', () => {
  it('halves until a level fits in one tile, averaging 2 × 2 blocks and odd edges', () => {
    const level = {
      width: 3,
      height: 3,
      samplesPerPixel: 1 as const,
      bitsPerSample: 8 as const,
      data: new Uint8Array([0, 10, 20, 30, 41, 50, 60, 70, 255]),
    }

    expect(Array.from(halvedRasterLevel(level, 1).data)).toEqual([
      // (0 + 10 + 30 + 41) / 4, rounded; (20 + 50) / 2; (60 + 70) / 2; 255.
      20, 35, 65, 255,
    ])
    expect(rasterLevels(level, 2).map(({ width, height }) => [width, height])).toEqual([
      [3, 3],
      [2, 2],
    ])
    expect(
      rasterLevels(
        { ...level, width: 1100, height: 3, data: new Uint8Array(3300) },
        512,
      ).map(({ width }) => width),
    ).toEqual([1100, 550, 275])
  })

  it('keeps 16-bit samples and every sample of a pixel apart', () => {
    const halved = halvedRasterLevel(
      { width: 2, height: 1, data: new Uint16Array([60_000, 1, 2, 65_535, 3, 5]) },
      3,
    )

    expect(halved.data).toBeInstanceOf(Uint16Array)
    expect(Array.from(halved.data)).toEqual([62_768, 2, 4])
  })
})
