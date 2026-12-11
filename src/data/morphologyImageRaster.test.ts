import { describe, expect, it, vi } from 'vitest'
import { openImagePyramid } from './morphologyImage'

const opened = vi.hoisted(() => ({ raster: [] as unknown[][], tiff: [] as string[] }))

vi.mock('../raster/rasterLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../raster/rasterLoader')>()),
  openRasterImage: vi.fn(async (...args: unknown[]) => {
    opened.raster.push(args)
    return {}
  }),
}))

vi.mock('../tiff/loader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tiff/loader')>()),
  openTiff: vi.fn(async (url: string) => {
    opened.tiff.push(url)
    return {}
  }),
}))

describe('openImagePyramid for PNG and JPEG', () => {
  it('reads an address detection knew by its signature as PNG or JPEG, with its progress', async () => {
    const onReadProgress = vi.fn()

    await openImagePyramid('https://example.test/files/photo', undefined, undefined, {
      raster: true,
      onReadProgress,
    })
    await openImagePyramid('https://example.test/files/photo.png')

    expect(opened.raster).toEqual([
      [
        'https://example.test/files/photo',
        undefined,
        undefined,
        { onProgress: onReadProgress },
      ],
      ['https://example.test/files/photo.png', undefined, undefined, {}],
    ])
    expect(opened.tiff).toEqual([])
  })
})
