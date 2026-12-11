import { describe, expect, it } from 'vitest'
import { rasterFixture } from '../test/rasterFixtures'
import { decodeJpeg, jpegDecodedSize, orientRasterPixels } from './jpegDecode'
import { readJpegFileInfo } from './jpegFile'
import type { RasterPixels } from './rasterPixels'

// Fixtures written by Pillow (src/test/fixtures/raster/make_fixtures.py),
// with libjpeg-turbo's decoded samples. Vitest has no createImageBitmap, so
// these use the app's sequential decoder; its floating-point IDCT differs
// from libjpeg's integer one by a level or two, and its chroma upsampling
// from libjpeg's smoothed one by more near sharp edges.
function differences(
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
): { readonly max: number; readonly mean: number } {
  let max = 0
  let total = 0

  for (let index = 0; index < expected.length; index += 1) {
    const difference = Math.abs((actual[index] ?? 0) - (expected[index] ?? 0))
    max = Math.max(max, difference)
    total += difference
  }

  return { max, mean: total / expected.length }
}

describe('readJpegFileInfo', () => {
  it('reads the frame, the JFIF resolution, Exif and the coding process', () => {
    expect(readJpegFileInfo(rasterFixture('gray.jpg'))).toMatchObject({
      width: 45,
      height: 37,
      components: 1,
      precision: 8,
      process: 'baseline',
      orientation: 1,
    })
    expect(readJpegFileInfo(rasterFixture('rgb444.jpg'))).toMatchObject({
      components: 3,
      resolution: { x: 300, y: 300, unit: 'inch', source: 'JFIF' },
    })
    expect(readJpegFileInfo(rasterFixture('rgb420_exif6.jpg'))).toMatchObject({
      orientation: 6,
      resolution: { x: 2000, y: 2000, unit: 'centimetre', source: 'Exif' },
    })
    expect(readJpegFileInfo(rasterFixture('progressive.jpg')).process).toBe('progressive')
  })

  it('refuses a file that is not a JPEG', () => {
    expect(() => readJpegFileInfo(rasterFixture('gray2.png'))).toThrow(
      'start-of-image marker',
    )
  })
})

describe('decodeJpeg', () => {
  it('decodes grey to one sample', async () => {
    const decoded = await decodeJpeg(rasterFixture('gray.jpg'), { browserDecoder: false })

    expect(decoded.pixels).toMatchObject({
      width: 45,
      height: 37,
      samplesPerPixel: 1,
      bitsPerSample: 8,
    })
    expect(decoded.valueRange).toBe(255)
    expect(decoded.resolution).toBeUndefined()
    expect(
      differences(decoded.pixels.data, rasterFixture('gray.u8')).max,
    ).toBeLessThanOrEqual(2)
  })

  it('converts colour to RGB, keeping the JFIF resolution', async () => {
    const decoded = await decodeJpeg(rasterFixture('rgb444.jpg'), {
      browserDecoder: false,
    })

    expect(decoded.pixels.samplesPerPixel).toBe(3)
    expect(decoded.resolution).toEqual({ x: 300, y: 300, unit: 'inch', source: 'JFIF' })
    expect(
      differences(decoded.pixels.data, rasterFixture('rgb444.u8')).max,
    ).toBeLessThanOrEqual(3)
  })

  it('turns the image as its Exif orientation says', async () => {
    const decoded = await decodeJpeg(rasterFixture('rgb420_exif6.jpg'), {
      browserDecoder: false,
    })
    const stored: RasterPixels = {
      width: 45,
      height: 37,
      samplesPerPixel: 3,
      bitsPerSample: 8,
      data: rasterFixture('rgb420.u8'),
    }
    const turned = differences(decoded.pixels.data, orientRasterPixels(stored, 6).data)
    // Transposed, the image's other placement of the same size.
    const transposed = differences(
      decoded.pixels.data,
      orientRasterPixels(stored, 5).data,
    )

    expect(decoded.pixels).toMatchObject({ width: 37, height: 45 })
    expect(decoded.resolution).toMatchObject({
      x: 2000,
      unit: 'centimetre',
      source: 'Exif',
    })
    // 4:2:0 chroma on a noisy pattern: the upsampling differs by up to ~20.
    expect(turned.mean).toBeLessThan(6)
    expect(transposed.mean).toBeGreaterThan(4 * turned.mean)
  })

  it('refuses a progressive JPEG where the browser cannot decode it', async () => {
    await expect(
      decodeJpeg(rasterFixture('progressive.jpg'), { browserDecoder: false }),
    ).rejects.toThrow('progressive JPEG, which this browser cannot decode here')
  })

  it('refuses an image over the decoded size limit even at an eighth of its size', async () => {
    // 6 × 5 RGB, 90 bytes, at an eighth.
    await expect(
      decodeJpeg(rasterFixture('rgb444.jpg'), {
        browserDecoder: false,
        maxDecodedBytes: 89,
      }),
    ).rejects.toThrow('decodes to 4995 bytes')
  })

  it("reads an image over the limit at an eighth of its size, each pixel its block's mean (plan 42)", async () => {
    const decoded = await decodeJpeg(rasterFixture('rgb444.jpg'), {
      // The browser decodes whole images only, so it is not asked.
      browserDecoder: true,
      maxDecodedBytes: 90,
    })
    const whole = rasterFixture('rgb444.u8')

    expect(decoded.pixels).toMatchObject({ width: 6, height: 5, samplesPerPixel: 3 })
    expect(decoded.reducedFrom).toEqual({ width: 45, height: 37 })
    // The whole blocks against the mean of libjpeg-turbo's decode of each.
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        for (let sample = 0; sample < 3; sample += 1) {
          let sum = 0

          for (let y = 0; y < 8; y += 1) {
            for (let x = 0; x < 8; x += 1) {
              sum += whole[((row * 8 + y) * 45 + col * 8 + x) * 3 + sample] ?? 0
            }
          }

          expect(
            Math.abs((decoded.pixels.data[(row * 6 + col) * 3 + sample] ?? 0) - sum / 64),
          ).toBeLessThanOrEqual(3)
        }
      }
    }
  })

  it('turns a reduced image as its Exif orientation says', async () => {
    const decoded = await decodeJpeg(rasterFixture('rgb420_exif6.jpg'), {
      browserDecoder: false,
      maxDecodedBytes: 100,
    })

    expect(decoded.pixels).toMatchObject({ width: 5, height: 6 })
    expect(decoded.reducedFrom).toEqual({ width: 37, height: 45 })
  })

  it('refuses a progressive JPEG over the limit, which it cannot read reduced', async () => {
    await expect(
      decodeJpeg(rasterFixture('progressive.jpg'), { maxDecodedBytes: 100 }),
    ).rejects.toThrow('decodes to 4995 bytes')
  })
})

describe('jpegDecodedSize (plan 42)', () => {
  it('gives the reduced size of sequential JPEGs only', () => {
    expect(
      jpegDecodedSize({
        width: 20_000,
        height: 10_001,
        components: 3,
        precision: 8,
        process: 'baseline',
      }),
    ).toEqual({ whole: 600_060_000, reduced: 2_500 * 1_251 * 3 })
    expect(
      jpegDecodedSize({
        width: 16,
        height: 16,
        components: 1,
        precision: 12,
        process: 'extended',
      }),
    ).toEqual({ whole: 512, reduced: 8 })
    expect(
      jpegDecodedSize({
        width: 16,
        height: 16,
        components: 3,
        precision: 8,
        process: 'progressive',
      }),
    ).toEqual({ whole: 768 })
    expect(
      jpegDecodedSize({
        width: 16,
        height: 16,
        components: 4,
        precision: 8,
        process: 'baseline',
      }),
    ).toEqual({ whole: 768 })
  })
})

describe('orientRasterPixels', () => {
  // 3 × 2, one sample per pixel:
  //   1 2 3
  //   4 5 6
  const stored: RasterPixels = {
    width: 3,
    height: 2,
    samplesPerPixel: 1,
    bitsPerSample: 8,
    data: new Uint8Array([1, 2, 3, 4, 5, 6]),
  }

  it.each([
    [1, 3, [1, 2, 3, 4, 5, 6]],
    [2, 3, [3, 2, 1, 6, 5, 4]],
    [3, 3, [6, 5, 4, 3, 2, 1]],
    [4, 3, [4, 5, 6, 1, 2, 3]],
    [5, 2, [1, 4, 2, 5, 3, 6]],
    [6, 2, [4, 1, 5, 2, 6, 3]],
    [7, 2, [6, 3, 5, 2, 4, 1]],
    [8, 2, [3, 6, 2, 5, 1, 4]],
  ])('shows orientation %i as browsers do', (orientation, width, expected) => {
    const oriented = orientRasterPixels(stored, orientation)

    expect(oriented.width).toBe(width)
    expect(Array.from(oriented.data)).toEqual(expected)
  })

  it('moves every sample of a pixel together', () => {
    const rgb: RasterPixels = {
      width: 2,
      height: 1,
      samplesPerPixel: 3,
      bitsPerSample: 16,
      data: new Uint16Array([1, 2, 3, 4, 5, 6]),
    }
    const oriented = orientRasterPixels(rgb, 6)

    expect(oriented).toMatchObject({ width: 1, height: 2 })
    expect(Array.from(oriented.data)).toEqual([1, 2, 3, 4, 5, 6])
    expect(Array.from(orientRasterPixels(rgb, 2).data)).toEqual([4, 5, 6, 1, 2, 3])
  })
})
