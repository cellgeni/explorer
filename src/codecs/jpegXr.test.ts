import { describe, expect, it } from 'vitest'
import { jpegXrFixture as fixture } from '../test/jpegXrFixtures'
import { decodeJpegXr, decodeJpegXrSamples } from './jpegXr'
import { decodeTiffChunkSamples, TIFF_COMPRESSION_JPEG_XR } from './tiffTile'

// Decodes with the real jxrlib WebAssembly build, on lossless images written
// by imagecodecs (see src/test/jpegXrFixtures.ts).
describe('decodeJpegXr', () => {
  it('decodes 8-bit grey losslessly', async () => {
    const image = await decodeJpegXr(fixture('gradient_gray8.jxr'))

    expect(image).toMatchObject({
      width: 45,
      height: 37,
      samplesPerPixel: 1,
      bitsPerSample: 8,
    })
    expect(image.samples).toEqual(fixture('gradient_gray8.u8'))
  })

  it('decodes 16-bit grey losslessly, little-endian', async () => {
    const image = await decodeJpegXr(fixture('gradient_gray16.jxr'))

    expect(image).toMatchObject({ samplesPerPixel: 1, bitsPerSample: 16 })
    expect(image.samples).toEqual(fixture('gradient_gray16.u16'))
  })

  it('turns an image stored blue-green-red red-green-blue', async () => {
    const image = await decodeJpegXr(fixture('gradient_bgr24.jxr'))

    expect(image).toMatchObject({ samplesPerPixel: 3, bitsPerSample: 8 })
    expect(image.samples).toEqual(fixture('gradient_bgr24.u8'))
  })

  it('decodes 16-bit colour stored red-green-blue unswapped', async () => {
    const image = await decodeJpegXr(fixture('gradient_rgb48.jxr'))

    expect(image).toMatchObject({ samplesPerPixel: 3, bitsPerSample: 16 })
    expect(image.samples).toEqual(fixture('gradient_rgb48.u16'))
  })

  it('refuses an image with alpha', async () => {
    await expect(decodeJpegXr(fixture('small_rgba32.jxr'))).rejects.toThrow(
      /4 RGB channel\(s\) of 8-bit samples with alpha/,
    )
  })

  it('refuses bytes that are not JPEG XR, and decodes the next image', async () => {
    await expect(decodeJpegXr(new Uint8Array(64).fill(7))).rejects.toThrow(
      /The JPEG XR image could not be decoded/,
    )

    const image = await decodeJpegXr(fixture('gradient_gray8.jxr'))
    expect(image.samples).toEqual(fixture('gradient_gray8.u8'))
  })
})

describe('decodeJpegXrSamples', () => {
  it('refuses an image of another size or layout than expected', async () => {
    await expect(
      decodeJpegXrSamples(fixture('gradient_gray16.jxr'), {
        width: 45,
        height: 36,
        samplesPerPixel: 1,
        bitsPerSample: 16,
      }),
    ).rejects.toThrow(
      'The JPEG XR image is 45 × 37 pixels of 1 16-bit sample(s); 45 × 36 pixels of 1 16-bit sample(s) were expected.',
    )
    await expect(
      decodeJpegXrSamples(fixture('gradient_gray16.jxr'), {
        width: 45,
        height: 37,
        samplesPerPixel: 1,
        bitsPerSample: 8,
      }),
    ).rejects.toThrow(/were expected/)
  })

  it('gives 16-bit samples big-endian when asked', async () => {
    const samples = new Uint8Array(
      await decodeJpegXrSamples(fixture('gradient_gray16.jxr'), {
        width: 45,
        height: 37,
        samplesPerPixel: 1,
        bitsPerSample: 16,
        littleEndian: false,
      }),
    )
    const source = fixture('gradient_gray16.u16')

    expect(samples[0]).toBe(source[1])
    expect(samples[1]).toBe(source[0])
    expect(new DataView(samples.buffer).getUint16(90, false)).toBe(
      new DataView(source.buffer).getUint16(90, true),
    )
  })

  it('is what TIFF compression 22610 decodes with', async () => {
    const samples = await decodeTiffChunkSamples(fixture('gradient_bgr24.jxr'), {
      compression: TIFF_COMPRESSION_JPEG_XR,
      tileWidth: 45,
      tileHeight: 37,
      bitsPerSample: [8, 8, 8],
      samplesPerPixel: 3,
    })

    expect(new Uint8Array(samples)).toEqual(fixture('gradient_bgr24.u8'))
  })
})
