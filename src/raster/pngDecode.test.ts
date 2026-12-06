import { describe, expect, it } from 'vitest'
import {
  encodeTestPng,
  patternSamples,
  pngWithChunks,
  rasterFixture,
  rasterFixture16,
} from '../test/rasterFixtures'
import { decodePng, pngOutputLayout } from './pngDecode'
import { readPngFile } from './pngFormat'

describe('decodePng', () => {
  it('reads Adam7-interlaced 8-bit RGB as pypng wrote it', async () => {
    const { pixels } = await decodePng(rasterFixture('rgb8_interlaced.png'))

    expect(pixels).toMatchObject({
      width: 37,
      height: 29,
      samplesPerPixel: 3,
      bitsPerSample: 8,
    })
    expect(pixels.data).toEqual(rasterFixture('rgb8.u8'))
  })

  it('reads Adam7-interlaced 16-bit grey, keeping 16 bits', async () => {
    const { pixels } = await decodePng(rasterFixture('gray16_interlaced.png'))

    expect(pixels).toMatchObject({ samplesPerPixel: 1, bitsPerSample: 16 })
    expect(pixels.data).toBeInstanceOf(Uint16Array)
    expect(pixels.data).toEqual(rasterFixture16('gray16.u16'))
  })

  it('scales 2-bit grey to 0–255, as the specification defines it', async () => {
    const { pixels } = await decodePng(rasterFixture('gray2.png'))
    const stored = rasterFixture('gray2.u8')

    expect(pixels).toMatchObject({ samplesPerPixel: 1, bitsPerSample: 8 })
    expect(Array.from(pixels.data)).toEqual(Array.from(stored, (value) => value * 85))
  })

  it('keeps alpha of 16-bit RGB with alpha', async () => {
    const { pixels } = await decodePng(rasterFixture('rgba16.png'))

    expect(pixels).toMatchObject({
      width: 21,
      height: 13,
      samplesPerPixel: 4,
      bitsPerSample: 16,
    })
    expect(pixels.data).toEqual(rasterFixture16('rgba16.u16'))
  })

  it('expands a palette whose tRNS makes entries transparent to RGB with alpha', async () => {
    const { pixels } = await decodePng(rasterFixture('palette_trns.png'))

    expect(pixels).toMatchObject({ samplesPerPixel: 4, bitsPerSample: 8 })
    expect(pixels.data).toEqual(rasterFixture('palette_trns.u8'))
  })

  it.each([
    ['none', [0]],
    ['sub', [1]],
    ['up', [2]],
    ['average', [3]],
    ['Paeth', [4]],
    ['every filter by turns', [0, 1, 2, 3, 4]],
  ])('unfilters rows filtered with %s', async (_name, filters) => {
    const rgb = patternSamples(19, 11, 3, 255)
    const grey16 = patternSamples(19, 11, 1, 65_535)

    const rgbImage = await decodePng(
      encodeTestPng({
        width: 19,
        height: 11,
        colorType: 2,
        bitDepth: 8,
        samples: rgb,
        filters,
      }),
    )
    const greyImage = await decodePng(
      encodeTestPng({
        width: 19,
        height: 11,
        colorType: 0,
        bitDepth: 16,
        samples: grey16,
        filters,
      }),
    )

    expect(Array.from(rgbImage.pixels.data)).toEqual(rgb)
    expect(Array.from(greyImage.pixels.data)).toEqual(grey16)
  })

  it('leaves out a grey image’s alpha', async () => {
    const samples = patternSamples(7, 5, 2, 255)
    const { pixels } = await decodePng(
      encodeTestPng({
        width: 7,
        height: 5,
        colorType: 4,
        bitDepth: 8,
        samples,
        filters: [4],
      }),
    )

    expect(pixels.samplesPerPixel).toBe(1)
    expect(Array.from(pixels.data)).toEqual(
      samples.filter((_value, index) => index % 2 === 0),
    )
  })

  it('keeps pHYs in metres as the file’s resolution, and none from a ratio alone', async () => {
    const samples = patternSamples(4, 4, 1, 255)
    const square = await decodePng(
      encodeTestPng({
        width: 4,
        height: 4,
        colorType: 0,
        bitDepth: 8,
        samples,
        physical: { x: 4_000_000, y: 4_000_000, unit: 1 },
      }),
    )
    const tall = await decodePng(
      encodeTestPng({
        width: 4,
        height: 4,
        colorType: 0,
        bitDepth: 8,
        samples,
        physical: { x: 2_000_000, y: 1_000_000, unit: 1 },
      }),
    )
    const ratio = await decodePng(
      encodeTestPng({
        width: 4,
        height: 4,
        colorType: 0,
        bitDepth: 8,
        samples,
        physical: { x: 1, y: 2, unit: 0 },
      }),
    )

    expect(square.pixelsPerMetre).toEqual({ x: 4_000_000, y: 4_000_000 })
    expect(tall.pixelsPerMetre).toEqual({ x: 2_000_000, y: 1_000_000 })
    expect(ratio.pixelsPerMetre).toBeUndefined()
  })

  it('refuses an image over the decoded size limit before inflating it', async () => {
    const png = encodeTestPng({
      width: 64,
      height: 64,
      colorType: 2,
      bitDepth: 16,
      samples: patternSamples(64, 64, 3, 65_535),
    })

    await expect(decodePng(png, { maxDecodedBytes: 64 * 64 * 6 - 1 })).rejects.toThrow(
      /decodes to 24576 bytes/,
    )
    await expect(
      decodePng(png, {
        maxDecodedBytes: 100,
        tooLarge: (bytes) => new Error(`too large: ${bytes.toString()}`),
      }),
    ).rejects.toThrow('too large: 24576')
  })

  it('refuses image data cut short', async () => {
    const png = encodeTestPng({
      width: 40,
      height: 40,
      colorType: 2,
      bitDepth: 8,
      samples: patternSamples(40, 40, 3, 255),
      truncateDataTo: 200,
    })

    await expect(decodePng(png)).rejects.toThrow(/PNG: the image data/)
  })

  it('refuses a row whose filter type PNG does not define', async () => {
    const png = encodeTestPng({
      width: 4,
      height: 3,
      colorType: 0,
      bitDepth: 8,
      samples: patternSamples(4, 3, 1, 255),
      filters: [0, 7],
    })

    await expect(decodePng(png)).rejects.toThrow('row 1 names filter type 7')
  })
})

describe('readPngFile', () => {
  it('refuses a file without the signature, and Apple’s CgBI PNGs', () => {
    expect(() => readPngFile(new Uint8Array([0xff, 0xd8, 0xff]))).toThrow('PNG signature')
    expect(() =>
      readPngFile(
        encodeTestPng({
          width: 2,
          height: 2,
          colorType: 0,
          bitDepth: 8,
          samples: [1, 2, 3, 4],
          before: [['CgBI', new Uint8Array(4)]],
        }),
      ),
    ).toThrow('Apple-optimised PNG')
  })

  it('refuses a bit depth the colour type cannot have, and a file without image data', () => {
    const header = new Uint8Array(13)
    const view = new DataView(header.buffer)
    view.setUint32(0, 2)
    view.setUint32(4, 2)
    header[8] = 4
    header[9] = 2

    expect(() =>
      readPngFile(
        pngWithChunks([
          ['IHDR', header],
          ['IEND', new Uint8Array(0)],
        ]),
      ),
    ).toThrow('colour type 2 cannot have 4-bit samples')

    header[8] = 8
    expect(() =>
      readPngFile(
        pngWithChunks([
          ['IHDR', header],
          ['IEND', new Uint8Array(0)],
        ]),
      ),
    ).toThrow('no image data')
  })

  it('takes a palette without transparency as RGB', () => {
    const file = readPngFile(rasterFixture('palette_trns.png'))

    expect(pngOutputLayout(file)).toEqual({ samplesPerPixel: 4, bitsPerSample: 8 })
    expect(
      pngOutputLayout({ header: file.header, paletteAlpha: new Uint8Array([255, 255]) }),
    ).toEqual({ samplesPerPixel: 3, bitsPerSample: 8 })
  })
})
