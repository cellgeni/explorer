import { describe, expect, it, vi } from 'vitest'
import { openImagePyramid } from './morphologyImage'
import { openOmeZarrImage } from '../zarr/omeZarrLoader'
import { openTiff } from '../tiff/loader'
import type { OmeZarrImagePyramidLoader } from '../zarr/omeZarrLoader'
import type { TiffPyramidLoader } from '../tiff/loader'
import { openNd2Image } from '../nd2/nd2Loader'
import type { Nd2ImagePyramidLoader } from '../nd2/nd2Loader'
import { openCziImage } from '../czi/cziLoader'
import type { CziImagePyramidLoader } from '../czi/cziLoader'
import { openLifImage } from '../lif/lifLoader'
import type { LifImagePyramidLoader } from '../lif/lifLoader'
import { openRasterImage } from '../raster/rasterLoader'
import type { RasterImagePyramidLoader } from '../raster/rasterLoader'

vi.mock('../zarr/omeZarrLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../zarr/omeZarrLoader')>()),
  openOmeZarrImage: vi.fn(),
}))

vi.mock('../nd2/nd2Loader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../nd2/nd2Loader')>()),
  openNd2Image: vi.fn(),
}))

vi.mock('../czi/cziLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../czi/cziLoader')>()),
  openCziImage: vi.fn(),
}))

vi.mock('../lif/lifLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lif/lifLoader')>()),
  openLifImage: vi.fn(),
}))

vi.mock('../raster/rasterLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../raster/rasterLoader')>()),
  openRasterImage: vi.fn(),
}))

vi.mock('../tiff/loader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tiff/loader')>()),
  openTiff: vi.fn(),
}))

describe('openImagePyramid', () => {
  it('passes the manifest sidecar to TIFF images', async () => {
    const onFallback = vi.fn()
    vi.mocked(openTiff).mockResolvedValue({} as TiffPyramidLoader)

    await openImagePyramid('https://example.test/he.ome.tif', undefined, onFallback, {
      zchunkStoreUrl: 'https://example.test/he.zchunkstore',
    })

    expect(openTiff).toHaveBeenCalledWith(
      'https://example.test/he.ome.tif',
      undefined,
      onFallback,
      { zchunkStoreUrl: 'https://example.test/he.zchunkstore' },
    )
    expect(onFallback).not.toHaveBeenCalled()
  })

  it('reports a manifest sidecar it cannot use for an OME-Zarr image', async () => {
    const onFallback = vi.fn()
    vi.mocked(openOmeZarrImage).mockResolvedValue({} as OmeZarrImagePyramidLoader)

    await openImagePyramid('https://example.test/he.ome.zarr', undefined, onFallback, {
      zchunkStoreUrl: 'https://example.test/he.zchunkstore',
    })

    expect(openOmeZarrImage).toHaveBeenCalledWith(
      'https://example.test/he.ome.zarr',
      undefined,
    )
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('the image is OME-Zarr') as unknown,
      }),
    )
  })

  it('opens ND2 files with the ND2 reader, channel and plane selections included', async () => {
    const onFallback = vi.fn()
    vi.mocked(openNd2Image).mockResolvedValue({} as Nd2ImagePyramidLoader)

    await openImagePyramid('https://example.test/run.nd2#c=1&t=4', undefined, onFallback)

    expect(openNd2Image).toHaveBeenCalledWith(
      'https://example.test/run.nd2#c=1&t=4',
      undefined,
      onFallback,
    )
    expect(openTiff).not.toHaveBeenCalled()
  })

  it('opens CZI files with the CZI reader, channel and plane selections included', async () => {
    const onFallback = vi.fn()
    vi.mocked(openCziImage).mockResolvedValue({} as CziImagePyramidLoader)

    await openImagePyramid(
      'https://example.test/stack.czi#c=1&z=40',
      undefined,
      onFallback,
    )

    expect(openCziImage).toHaveBeenCalledWith(
      'https://example.test/stack.czi#c=1&z=40',
      undefined,
      onFallback,
    )
    expect(openTiff).not.toHaveBeenCalled()
  })

  it('opens LIF files with the LIF reader, image, channel and plane selections included', async () => {
    const onFallback = vi.fn()
    vi.mocked(openLifImage).mockResolvedValue({} as LifImagePyramidLoader)

    await openImagePyramid(
      'https://example.test/project.lif#image=2&c=1&z=40',
      undefined,
      onFallback,
    )

    expect(openLifImage).toHaveBeenCalledWith(
      'https://example.test/project.lif#image=2&c=1&z=40',
      undefined,
      onFallback,
    )
    expect(openTiff).not.toHaveBeenCalled()
  })

  it.each([
    ['https://example.test/spatial/tissue_hires_image.png', {}],
    ['https://zenodo.org/api/records/1/files/section.jpg/content', {}],
    ['https://example.test/he.JPEG', { channelName: 'H&E' }],
  ])('opens %s with the PNG and JPEG reader', async (url, options) => {
    const onFallback = vi.fn()
    vi.mocked(openRasterImage).mockResolvedValue({} as RasterImagePyramidLoader)

    await openImagePyramid(url, undefined, onFallback, options)

    expect(openRasterImage).toHaveBeenCalledWith(url, undefined, onFallback, options)
    expect(openTiff).not.toHaveBeenCalled()
  })
})
