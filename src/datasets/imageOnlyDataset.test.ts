import { describe, expect, it, vi } from 'vitest'
import { imagePixels, micrometers } from '../data/coords'
import { ImageOnlyDataset } from './imageOnlyDataset'
import type { TiffPyramidLoader } from '../tiff/loader'

describe('ImageOnlyDataset', () => {
  it('opens a PNG or JPEG whose address hides it as one, but not its other files', async () => {
    const loader = tiffLoaderFixture({
      imageWidth: imagePixels(4),
      imageHeight: imagePixels(4),
      micrometersPerPixel: 1,
      channelCount: 1,
    })
    const openImage = vi.fn(async () => loader)
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/files/photo',
      openImage,
      raster: true,
    })

    const image = await dataset.image()
    if (image.kind !== 'pyramid') {
      throw new Error('Expected a pyramid image.')
    }
    await image.openChannelLoader?.('https://example.test/files/photo#ifd=0')
    await image.openChannelLoader?.('https://example.test/files/other.tif')

    expect(openImage.mock.calls.map((call) => call.at(3))).toEqual([
      { raster: true },
      { raster: true },
      undefined,
    ])
  })

  it('reports the bytes of the image read, as one step that replaces itself', async () => {
    const loader = tiffLoaderFixture({
      imageWidth: imagePixels(400),
      imageHeight: imagePixels(200),
      micrometersPerPixel: 1,
      channelCount: 1,
    })
    const openImage = vi.fn(
      async (
        _url: string,
        _signal?: AbortSignal,
        _onFallback?: unknown,
        options?: {
          readonly onReadProgress?: (received: number, total: number | undefined) => void
        },
      ) => {
        options?.onReadProgress?.(0, 4_000_000)
        options?.onReadProgress?.(4_000_000, 4_000_000)
        return loader
      },
    )
    const onProgress = vi.fn()
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/images/slide%201.png',
      openImage,
      onProgress,
    })

    await dataset.image()

    expect(onProgress.mock.calls).toEqual([
      [
        'Reading slide 1.png: 0% of 4 MB',
        { coalesceKey: 'image-read:https://example.test/images/slide%201.png' },
      ],
      [
        'Reading slide 1.png: 100% of 4 MB',
        { coalesceKey: 'image-read:https://example.test/images/slide%201.png' },
      ],
    ])
  })

  it('opens the image and its channel files with the manifest sidecar', async () => {
    const loader = tiffLoaderFixture({
      imageWidth: imagePixels(400),
      imageHeight: imagePixels(200),
      micrometersPerPixel: 0.5,
      channelCount: 1,
    })
    const openImage = vi.fn(async () => loader)
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/sample.ome.tif',
      zchunkStoreUrl: 'https://sidecars.example.test/sample.zchunkstore',
      openImage,
    })

    const image = await dataset.image()
    const onFallback = vi.fn()
    const signal = new AbortController().signal
    if (image.kind !== 'pyramid') {
      throw new Error('Expected a pyramid image.')
    }
    await image.openChannelLoader?.(
      'https://example.test/sample.ome.tif#ifd=1',
      signal,
      onFallback,
    )

    expect(openImage.mock.calls).toEqual([
      [
        'https://example.test/sample.ome.tif',
        undefined,
        expect.any(Function),
        { zchunkStoreUrl: 'https://sidecars.example.test/sample.zchunkstore' },
      ],
      [
        'https://example.test/sample.ome.tif#ifd=1',
        signal,
        onFallback,
        { zchunkStoreUrl: 'https://sidecars.example.test/sample.zchunkstore' },
      ],
    ])
  })

  it('keeps the notices of opening the image for the viewer', async () => {
    const loader = tiffLoaderFixture({
      imageWidth: imagePixels(400),
      imageHeight: imagePixels(200),
      micrometersPerPixel: 1,
      channelCount: 1,
    })
    const notice = { source: 'Image', message: 'The pixel size is unknown.' }
    const openImage = vi.fn(
      async (
        _url: string,
        _signal?: AbortSignal,
        onFallback?: (value: typeof notice) => void,
      ) => {
        onFallback?.(notice)
        return loader
      },
    )
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/elephant-demo.h5',
      openImage,
    })

    // meta() opens the image before the viewer asks for it.
    await dataset.meta()
    await dataset.image()

    expect(openImage).toHaveBeenCalledTimes(1)
    expect(dataset.imageNotices()).toEqual([notice])
  })

  it('opens the image again after a failed open', async () => {
    const loader = tiffLoaderFixture({
      imageWidth: imagePixels(400),
      imageHeight: imagePixels(200),
      micrometersPerPixel: 0.5,
      channelCount: 1,
    })
    const openImage = vi
      .fn()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValue(loader)
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/sample.ome.tif',
      openImage,
    })

    await expect(dataset.image()).rejects.toThrow('HTTP 503')
    await expect(dataset.image()).resolves.toMatchObject({ kind: 'pyramid', loader })
    expect(openImage).toHaveBeenCalledTimes(2)
  })

  it('derives metadata extent and capabilities from the TIFF loader', async () => {
    const loader = tiffLoaderFixture({
      imageWidth: imagePixels(400),
      imageHeight: imagePixels(200),
      micrometersPerPixel: 0.5,
      channelCount: 2,
    })
    const openImage = vi.fn(async () => loader)
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/sample.ome.tif',
      openImage,
    })

    await expect(dataset.meta()).resolves.toMatchObject({
      platform: 'image',
      extent: {
        minX: 0,
        maxX: 200,
        minY: 0,
        maxY: 100,
      },
      capabilities: { cellBoundaries: false },
      channels: [
        {
          id: 'Channel:0',
          index: 0,
          name: 'Channel 1',
          color: [88, 144, 255],
          contrast: { min: 0, max: 255 },
        },
        {
          id: 'Channel:1',
          index: 1,
          name: 'Channel 2',
          color: [32, 166, 122],
          contrast: { min: 0, max: 255 },
        },
      ],
    })
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/sample.ome.tif',
      undefined,
      expect.any(Function),
      undefined,
    )
  })

  it('returns empty spatial data while exposing the pyramid image', async () => {
    const loader = tiffLoaderFixture()
    const openImage = vi.fn(async () => loader)
    const dataset = new ImageOnlyDataset({
      imageUrl: 'https://example.test/sample.ome.tif',
      openImage,
    })

    await expect(dataset.elements()).resolves.toEqual({ elements: [] })
    await expect(dataset.annotations()).resolves.toEqual([])

    const matrix = await dataset.matrix(['shape-a', 'shape-b'])
    expect(matrix.geneNames).toEqual([])
    expect(matrix.cells.get('shape-a')).toEqual({ geneNames: [], counts: [] })
    expect(matrix.cells.get('shape-b')).toEqual({ geneNames: [], counts: [] })

    await expect(dataset.image()).resolves.toEqual({
      kind: 'pyramid',
      loader,
      openChannelLoader: expect.any(Function),
    })
    await dataset.meta()
    expect(openImage).toHaveBeenCalledTimes(1)
  })
})

function tiffLoaderFixture({
  imageWidth = imagePixels(100),
  imageHeight = imagePixels(50),
  micrometersPerPixel = 1,
  channelCount = 1,
}: {
  readonly imageWidth?: ReturnType<typeof imagePixels>
  readonly imageHeight?: ReturnType<typeof imagePixels>
  readonly micrometersPerPixel?: number
  readonly channelCount?: number
} = {}): TiffPyramidLoader {
  return {
    url: 'https://example.test/sample.ome.tif',
    imageWidth,
    imageHeight,
    tileWidth: imagePixels(256),
    tileHeight: imagePixels(256),
    numLevels: 1,
    units: {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(micrometersPerPixel),
      origin: 'top-left',
      imageYAxis: 'down',
    },
    channels: Array.from({ length: channelCount }, (_value, index) => ({
      id: `Channel:${index}`,
      index,
      name: `Channel ${index + 1}`,
      color: index === 0 ? ([88, 144, 255] as const) : ([32, 166, 122] as const),
      contrast: { min: 0, max: 255 },
    })),
  } as unknown as TiffPyramidLoader
}
