import { describe, expect, it, vi } from 'vitest'
import { decodeTiffTilePixels } from '../codecs/tiffTile'
import { datasetFileUrl, setDatasetManifest } from './datasetFiles'
import {
  clearFolderListings,
  parseFolderListing,
  setFolderListing,
} from './folderListing'
import { clearHostResponses, noteReadableResponse } from './hostResponses'
import {
  loadCustomMorphologyLayer,
  loadMorphologyImage,
  morphologyImageFromPyramidLoader,
  morphologyImagePathsFromExperiment,
  normalizeCustomMorphologyLayerUrl,
  openImagePyramid,
} from './morphologyImage'
import { clearOpenTiffFiles, openTiff, type TiffPyramidLoader } from '../tiff/loader'
import { ICECHUNK_FIXTURE_ORIGIN, icechunkFixtureFetcher } from '../test/icechunkFixtures'
import { buildTiff } from '../test/tiffFixtures'
import { openNd2Image } from '../nd2/nd2Loader'
import { buildNd2File, nd2RangeFetcher } from '../test/nd2Fixtures'

// What a run's images open with: XOA's pixel size for one that records none.
const RUN_IMAGE_OPTIONS = { fallbackMicrometersPerPixel: 0.2125 }

describe('morphology image loader', () => {
  it('opens an image in an Icechunk repository as OME-Zarr', async () => {
    vi.stubGlobal('fetch', icechunkFixtureFetcher())

    try {
      const loader = await openImagePyramid(`${ICECHUNK_FIXTURE_ORIGIN}/image.icechunk`)

      expect([loader.imageWidth, loader.imageHeight]).toEqual([8, 8])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens an image group inside a Zarr store as OME-Zarr', async () => {
    const files = new Map<string, unknown>([
      [
        '/sample.zarr/images/he/zarr.json',
        {
          zarr_format: 3,
          node_type: 'group',
          attributes: {
            ome: {
              version: '0.5',
              multiscales: [
                {
                  axes: [
                    { name: 'y', type: 'space', unit: 'micrometer' },
                    { name: 'x', type: 'space', unit: 'micrometer' },
                  ],
                  datasets: [
                    {
                      path: '0',
                      coordinateTransformations: [{ type: 'scale', scale: [0.5, 0.5] }],
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
      [
        '/sample.zarr/images/he/0/zarr.json',
        {
          zarr_format: 3,
          node_type: 'array',
          shape: [6, 10],
          data_type: 'uint8',
          chunk_grid: { name: 'regular', configuration: { chunk_shape: [6, 10] } },
          chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
          codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
          fill_value: 0,
        },
      ],
    ])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        const json = files.get(url.pathname)
        return json === undefined
          ? new Response(null, { status: 404 })
          : Response.json(json)
      }),
    )

    try {
      const loader = await openImagePyramid('https://example.test/sample.zarr/images/he')

      expect([loader.imageWidth, loader.imageHeight]).toEqual([10, 6])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('normalises dataset file URLs', () => {
    expect(datasetFileUrl('https://example.test/xenium/', '/morphology.ome.tif')).toBe(
      'https://example.test/xenium/morphology.ome.tif',
    )
  })

  it('opens the preferred morphology image declared by experiment.xenium', async () => {
    const loader = {} as TiffPyramidLoader
    const fetcher = vi.fn(async () =>
      Response.json({
        images: {
          morphology_filepath: 'morphology.ome.tif',
          morphology_focus_filepath: 'morphology_focus/morphology_focus_0000.ome.tif',
        },
      }),
    )
    const openImage = vi.fn(async () => loader)

    await expect(
      loadMorphologyImage('https://example.test/xenium/', {
        fetcher,
        openImage,
      }),
    ).resolves.toEqual({
      url: 'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
      loader,
      channels: [],
      channelLoaders: [],
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('https://example.test/xenium/experiment.xenium')
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
      undefined,
      undefined,
      RUN_IMAGE_OPTIONS,
    )
  })

  it('opens the next image experiment.xenium names when the folder index page lacks the first', async () => {
    const baseUrl = 'https://example.test/bia-run'
    const loader = {} as TiffPyramidLoader
    const fetcher = vi.fn(async () =>
      Response.json({
        images: {
          morphology_filepath: 'morphology.ome.tif',
          morphology_focus_filepath: 'morphology_focus/morphology_focus_0000.ome.tif',
        },
      }),
    )
    const openImage = vi.fn(async () => loader)
    const onFallback = vi.fn()
    setFolderListing(
      baseUrl,
      parseFolderListing(
        '<title>Index of /bia-run</title><a href="experiment.xenium">e</a><a href="morphology.ome.tif">m</a>',
        baseUrl,
      ),
    )

    try {
      await expect(
        loadMorphologyImage(baseUrl, { fetcher, openImage, onFallback }),
      ).resolves.toMatchObject({ url: `${baseUrl}/morphology.ome.tif` })
      expect(openImage).toHaveBeenCalledOnce()
      expect(onFallback).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'Morphology image',
          message:
            'morphology_focus/morphology_focus_0000.ome.tif is not in the dataset folder listing, so the app opened morphology.ome.tif, the next image named in experiment.xenium.',
        }),
      )
    } finally {
      clearFolderListings()
    }
  })

  it('reports when no image experiment.xenium names is in the folder listing', async () => {
    const baseUrl = 'https://example.test/bia-run'
    const fetcher = vi.fn(async () =>
      Response.json({ images: { morphology_filepath: 'morphology.ome.tif' } }),
    )
    const openImage = vi.fn()
    setFolderListing(
      baseUrl,
      parseFolderListing(
        '<title>Index of /bia-run</title><a href="experiment.xenium">e</a>',
        baseUrl,
      ),
    )

    try {
      await expect(loadMorphologyImage(baseUrl, { fetcher, openImage })).rejects.toThrow(
        'No morphology image named in experiment.xenium is in the dataset folder listing: morphology.ome.tif.',
      )
      expect(openImage).not.toHaveBeenCalled()
    } finally {
      clearFolderListings()
    }
  })

  it('opens the next image experiment.xenium names when the first fails to open', async () => {
    const baseUrl = 'https://example.test/xenium'
    const loader = {} as TiffPyramidLoader
    const fetcher = vi.fn(async () =>
      Response.json({
        images: {
          morphology_filepath: 'morphology.ome.tif',
          morphology_focus_filepath: 'morphology_focus/morphology_focus_0000.ome.tif',
        },
      }),
    )
    const openImage = vi.fn(async (url: string) => {
      if (url.includes('morphology_focus')) {
        throw new Error('Unsupported TIFF compression 34712.')
      }
      return loader
    })
    const onFallback = vi.fn()

    await expect(
      loadMorphologyImage(baseUrl, { fetcher, openImage, onFallback }),
    ).resolves.toMatchObject({ url: `${baseUrl}/morphology.ome.tif` })
    expect(openImage).toHaveBeenCalledTimes(2)
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'Morphology image',
        message:
          'morphology_focus/morphology_focus_0000.ome.tif could not be opened (Unsupported TIFF compression 34712.), so the app opened morphology.ome.tif, the next image named in experiment.xenium.',
      }),
    )
  })

  it('reports the preferred image error when every image fails to open', async () => {
    const openImage = vi.fn(async (url: string) => {
      throw new Error(`Cannot open ${url.split('/').at(-1)}.`)
    })

    await expect(
      loadMorphologyImage('https://example.test/xenium/', {
        candidates: [
          'morphology_focus/morphology_focus_0000.ome.tif',
          'morphology.ome.tif',
        ],
        openImage,
      }),
    ).rejects.toThrow('Cannot open morphology_focus_0000.ome.tif.')
    expect(openImage).toHaveBeenCalledTimes(2)
  })

  it('does not try the next image after the load is cancelled', async () => {
    const controller = new AbortController()
    const openImage = vi.fn(async () => {
      controller.abort()
      throw new DOMException('The operation was aborted.', 'AbortError')
    })

    await expect(
      loadMorphologyImage('https://example.test/xenium/', {
        candidates: [
          'morphology_focus/morphology_focus_0000.ome.tif',
          'morphology.ome.tif',
        ],
        openImage,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(openImage).toHaveBeenCalledOnce()
  })

  it('reports a failed image request as a likely missing file on hosts that hide error responses', async () => {
    const openImage = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    noteReadableResponse('https://example.test/xenium/experiment.xenium', 200)

    try {
      await expect(
        loadMorphologyImage('https://example.test/xenium/', {
          candidates: ['morphology_focus/morphology_focus_0000.ome.tif'],
          openImage,
        }),
      ).rejects.toMatchObject({
        name: 'LikelyMissingFileError',
        message: expect.stringContaining(
          'morphology_focus_0000.ome.tif could not be read. The request for https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif failed without a readable response',
        ),
      })
    } finally {
      clearHostResponses()
    }
  })

  it('opens the image a dataset manifest names without reading experiment.xenium', async () => {
    const baseUrl = 'https://example.test/manifest-images/explorer.json'
    const loader = {} as TiffPyramidLoader
    const fetcher = vi.fn()
    const openImage = vi.fn(async () => loader)
    setDatasetManifest(baseUrl, {
      platform: 'xenium',
      url: baseUrl,
      rootUrl: 'https://example.test/manifest-images',
      files: {
        morphology: {
          path: 'images/he.ome.tif',
          url: 'https://example.test/manifest-images/images/he.ome.tif',
        },
      },
    })

    try {
      await expect(
        loadMorphologyImage(baseUrl, { fetcher, openImage }),
      ).resolves.toMatchObject({
        url: 'https://example.test/manifest-images/images/he.ome.tif',
      })
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('uses explicit candidates without probing image URLs', async () => {
    const loader = {} as TiffPyramidLoader
    const fetcher = vi.fn()
    const openImage = vi.fn(async () => loader)

    await expect(
      loadMorphologyImage('https://example.test/xenium/', {
        candidates: ['morphology.ome.tif'],
        fetcher,
        openImage,
      }),
    ).resolves.toEqual({
      url: 'https://example.test/xenium/morphology.ome.tif',
      loader,
      channels: [],
      channelLoaders: [],
    })
    expect(fetcher).not.toHaveBeenCalled()
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/xenium/morphology.ome.tif',
      undefined,
      undefined,
      RUN_IMAGE_OPTIONS,
    )
  })

  it('passes fallback notifications to the image opener', async () => {
    const loader = {} as TiffPyramidLoader
    const openImage = vi.fn(async () => loader)
    const onFallback = vi.fn()

    await expect(
      loadMorphologyImage('https://example.test/xenium/', {
        candidates: ['morphology.ome.tif'],
        openImage,
        onFallback,
      }),
    ).resolves.toMatchObject({
      url: 'https://example.test/xenium/morphology.ome.tif',
      loader,
    })

    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/xenium/morphology.ome.tif',
      undefined,
      onFallback,
      RUN_IMAGE_OPTIONS,
    )
  })

  it('opens the image and its channel files with the manifest sidecar', async () => {
    const baseUrl = 'https://example.test/manifest-sidecar/explorer.json'
    const zchunkStoreUrl = 'https://sidecars.example.test/focus.zchunkstore'
    const channels = [
      { id: 'Channel:0', index: 0, fileName: 'morphology_focus_0000.ome.tif' },
      { id: 'Channel:1', index: 1, fileName: 'morphology_focus_0001.ome.tif' },
    ]
    const loader = { channels } as unknown as TiffPyramidLoader
    const openImage = vi.fn(async () => loader)
    setDatasetManifest(baseUrl, {
      platform: 'xenium',
      url: baseUrl,
      rootUrl: 'https://example.test/manifest-sidecar',
      files: {
        morphology: {
          path: 'morphology_focus/morphology_focus_0000.ome.tif',
          url: 'https://example.test/manifest-sidecar/morphology_focus/morphology_focus_0000.ome.tif',
        },
        morphologyZchunkstore: { path: zchunkStoreUrl, url: zchunkStoreUrl },
      },
    })

    try {
      await loadMorphologyImage(baseUrl, { fetcher: vi.fn(), openImage })
      expect(openImage.mock.calls).toEqual([
        [
          'https://example.test/manifest-sidecar/morphology_focus/morphology_focus_0000.ome.tif',
          undefined,
          undefined,
          { zchunkStoreUrl, ...RUN_IMAGE_OPTIONS },
        ],
        [
          'https://example.test/manifest-sidecar/morphology_focus/morphology_focus_0001.ome.tif',
          undefined,
          undefined,
          { zchunkStoreUrl, ...RUN_IMAGE_OPTIONS },
        ],
      ])
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('skips the manifest sidecar for an image it does not cover', async () => {
    const baseUrl = 'https://example.test/manifest-sidecar-skip/explorer.json'
    const zchunkStoreUrl = 'https://sidecars.example.test/2d.zchunkstore'
    const stackUrl = 'https://example.test/manifest-sidecar-skip/dapi_3d.ome.tif'
    const loader = { channels: [] } as unknown as TiffPyramidLoader
    const openImage = vi.fn(async () => loader)
    setDatasetManifest(baseUrl, {
      platform: 'atera',
      url: baseUrl,
      rootUrl: 'https://example.test/manifest-sidecar-skip',
      files: {
        morphologyZchunkstore: { path: zchunkStoreUrl, url: zchunkStoreUrl },
      },
    })

    try {
      await loadMorphologyImage(baseUrl, {
        fetcher: vi.fn(),
        openImage,
        candidates: [stackUrl],
        zchunkStoreUrl: null,
      })
      expect(openImage.mock.calls).toEqual([
        [stackUrl, undefined, undefined, RUN_IMAGE_OPTIONS],
      ])
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('opens channel loaders from OME-declared sibling focus files', async () => {
    const channel0 = {
      id: 'Channel:0',
      index: 0,
      name: 'DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'morphology_focus_0000.ome.tif',
    }
    const channel1 = {
      id: 'Channel:1',
      index: 1,
      name: 'Boundary',
      color: [32, 166, 122] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'morphology_focus_0001.ome.tif',
    }
    const loader0 = { channels: [channel0, channel1] } as unknown as TiffPyramidLoader
    const loader1 = { channels: [channel0, channel1] } as unknown as TiffPyramidLoader
    const fetcher = vi.fn(async () =>
      Response.json({
        images: {
          morphology_focus_filepath: 'morphology_focus/morphology_focus_0000.ome.tif',
        },
      }),
    )
    const openImage = vi.fn(async (url: string) =>
      url.endsWith('morphology_focus_0001.ome.tif') ? loader1 : loader0,
    )

    await expect(
      loadMorphologyImage('https://example.test/xenium/', {
        fetcher,
        openImage,
      }),
    ).resolves.toEqual({
      url: 'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
      loader: loader0,
      channels: [channel0, channel1],
      channelLoaders: [
        { info: channel0, loader: loader0 },
        { info: channel1, loader: loader1 },
      ],
    })
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
      undefined,
      undefined,
      RUN_IMAGE_OPTIONS,
    )
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/xenium/morphology_focus/morphology_focus_0001.ome.tif',
      undefined,
      undefined,
      RUN_IMAGE_OPTIONS,
    )
  })

  it('opens same-file OME channels from their declared IFD indices', async () => {
    const channel0 = {
      id: 'Channel:0:0',
      index: 0,
      name: 'Channel 1',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 255 },
      fileName: 'rgb.ome.tif',
      ifdIndex: 0,
    }
    const channel1 = {
      id: 'Channel:0:1',
      index: 1,
      name: 'Channel 2',
      color: [32, 166, 122] as const,
      contrast: { min: 0, max: 255 },
      fileName: 'rgb.ome.tif',
      ifdIndex: 1,
    }
    const channel2 = {
      id: 'Channel:0:2',
      index: 2,
      name: 'Channel 3',
      color: [240, 200, 75] as const,
      contrast: { min: 0, max: 255 },
      fileName: 'rgb.ome.tif',
      ifdIndex: 2,
    }
    const loader0 = {
      channels: [channel0, channel1, channel2],
    } as unknown as TiffPyramidLoader
    const loader1 = {
      channels: [channel0, channel1, channel2],
    } as unknown as TiffPyramidLoader
    const loader2 = {
      channels: [channel0, channel1, channel2],
    } as unknown as TiffPyramidLoader
    const openImage = vi.fn(async (url: string) => {
      if (url.endsWith('#ifd=1')) {
        return loader1
      }

      if (url.endsWith('#ifd=2')) {
        return loader2
      }

      return loader0
    })

    await expect(
      loadCustomMorphologyLayer('https://example.test/layers/rgb.ome.tif', {
        openImage,
      }),
    ).resolves.toEqual({
      url: 'https://example.test/layers/rgb.ome.tif',
      loader: loader0,
      channels: [channel0, channel1, channel2],
      channelLoaders: [
        { info: channel0, loader: loader0 },
        { info: channel1, loader: loader1 },
        { info: channel2, loader: loader2 },
      ],
    })
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/layers/rgb.ome.tif',
      undefined,
      undefined,
      undefined,
    )
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/layers/rgb.ome.tif#ifd=1',
      undefined,
      undefined,
      undefined,
    )
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/layers/rgb.ome.tif#ifd=2',
      undefined,
      undefined,
      undefined,
    )
  })

  // One IFD per channel, holding 100 × (channel + 1), described by a TiffData
  // with no IFD attribute: OME-TIFF reads that as IFD 0, every plane (EXP-045).
  it('draws each 2D OME-TIFF channel from its own IFD when TiffData gives no IFD', async () => {
    const url = 'https://example.test/three-channels.ome.tif'
    const omeXml = `<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">
  <Image ID="Image:0">
    <Pixels DimensionOrder="XYCZT" Type="uint16" SizeX="16" SizeY="16" SizeZ="1" SizeC="3" SizeT="1" PhysicalSizeX="0.5" PhysicalSizeY="0.5">
      <Channel ID="Channel:0:0" Name="A" SamplesPerPixel="1"/>
      <Channel ID="Channel:0:1" Name="B" SamplesPerPixel="1"/>
      <Channel ID="Channel:0:2" Name="C" SamplesPerPixel="1"/>
      <TiffData/>
    </Pixels>
  </Image>
</OME>`
    const bytes = new Uint8Array(
      buildTiff(
        [0, 1, 2].map((channel) => ({
          width: 16,
          height: 16,
          tile: 16,
          subfileType: 0,
          description: channel === 0 ? omeXml : '',
          value: () => 100 * (channel + 1),
        })),
      ),
    )
    const openImage = (imageUrl: string) =>
      openTiff(imageUrl, undefined, undefined, { bytes })

    try {
      const image = await morphologyImageFromPyramidLoader(url, await openImage(url), {
        openImage,
      })
      const firstPixels = await Promise.all(
        image.channelLoaders.map(async (channel) => {
          const loader = channel.loader as TiffPyramidLoader
          const decoded = await decodeTiffTilePixels(
            await loader.fetchTileBytes(0, 0, 0),
            loader.tileDecodeOptions(0, 0, 0),
          )
          return decoded.pixels[0]
        }),
      )

      expect(firstPixels).toEqual([100, 200, 300])
    } finally {
      clearOpenTiffFiles()
    }
  })

  it('creates a full morphology image from an already-opened pyramid loader', async () => {
    const channel0 = {
      id: 'Channel:0:0',
      index: 0,
      name: 'DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 255 },
      fileName: 'image.ome.tif',
      ifdIndex: 0,
    }
    const channel1 = {
      id: 'Channel:0:1',
      index: 1,
      name: 'Marker',
      color: [215, 63, 124] as const,
      contrast: { min: 0, max: 255 },
      fileName: 'image.ome.tif',
      ifdIndex: 1,
    }
    const loader0 = {
      channels: [channel0, channel1],
    } as unknown as TiffPyramidLoader
    const loader1 = {
      channels: [channel0, channel1],
    } as unknown as TiffPyramidLoader
    const openImage = vi.fn(async (url: string) =>
      url.endsWith('#ifd=1') ? loader1 : loader0,
    )

    await expect(
      morphologyImageFromPyramidLoader(
        'https://example.test/images/image.ome.tif',
        loader0,
        { openImage },
      ),
    ).resolves.toEqual({
      url: 'https://example.test/images/image.ome.tif',
      loader: loader0,
      channels: [channel0, channel1],
      channelLoaders: [
        { info: channel0, loader: loader0 },
        { info: channel1, loader: loader1 },
      ],
    })
    expect(openImage).toHaveBeenCalledTimes(1)
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/images/image.ome.tif#ifd=1',
      undefined,
      undefined,
      undefined,
    )
  })

  it('opens a z-stack at its middle plane and reopens channels at another plane', async () => {
    const imageUrl = 'https://example.test/images/stack.ome.tif'
    // XYCZT, 2 channels x 3 planes: plane (c, z) is IFD c + 2z.
    const channels = [0, 1].map((c) => ({
      id: `Channel:0:${c.toString()}`,
      index: c,
      name: `Channel ${(c + 1).toString()}`,
      color: [255, 255, 255] as const,
      contrast: { min: 0, max: 65_535 },
      ifdIndex: c,
      zPlanes: [0, 1, 2].map((z) => ({ ifdIndex: c + 2 * z })),
    }))
    const loaderFor = (url: string) =>
      ({
        url,
        channels,
        zStack: { sizeZ: 3, micrometersPerPlane: 1.5 },
      }) as unknown as TiffPyramidLoader
    const baseLoader = loaderFor(imageUrl)
    const openImage = vi.fn(async (url: string) => loaderFor(url))

    const image = await morphologyImageFromPyramidLoader(imageUrl, baseLoader, {
      openImage,
    })

    expect(image.zStack).toMatchObject({ sizeZ: 3, zPlane: 1, micrometersPerPlane: 1.5 })
    expect(image.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${imageUrl}#ifd=2`,
      `${imageUrl}#ifd=3`,
    ])

    const firstPlane = await image.openPlane?.({ z: 0 })

    expect(firstPlane?.zStack?.zPlane).toBe(0)
    expect(firstPlane?.loader).toBe(baseLoader)
    // Plane 0 of channel 0 is IFD 0, the image URL's own loader.
    expect(firstPlane?.channelLoaders[0]?.loader).toBe(baseLoader)
    expect(firstPlane?.channelLoaders[1]?.loader.url).toBe(`${imageUrl}#ifd=1`)

    openImage.mockClear()
    const middleAgain = await firstPlane?.openPlane?.({ z: 1 })

    expect(openImage).not.toHaveBeenCalled()
    expect(middleAgain?.channelLoaders).toBe(image.channelLoaders)
    await expect(image.openPlane?.({ z: 99 })).resolves.toMatchObject({
      zStack: { zPlane: 2 },
    })
  })

  it('opens an ND2 image at another stage position, keeping its time point', async () => {
    const imageUrl = 'https://example.test/runs/ecoli.nd2'
    const { fetcher, requests } = nd2RangeFetcher(
      buildNd2File({
        width: 4,
        height: 3,
        components: 2,
        loops: [
          { kind: 'time', count: 3, periodMs: 60_000 },
          { kind: 'position', count: 4 },
        ],
        channels: [
          { name: 'PhC', color: 0xffffff },
          { name: 'YFP', color: 0x00ff00 },
        ],
      }),
    )
    const openImage = (url: string) =>
      openNd2Image(url, undefined, undefined, { fetcher, byteRangeCache: null })
    const image = await morphologyImageFromPyramidLoader(
      imageUrl,
      await openImage(imageUrl),
      { openImage, timePoint: 2, position: 1 },
    )

    expect(image.positions).toEqual({
      sizeP: 4,
      position: 1,
      names: ['Point 0', 'Point 1', 'Point 2', 'Point 3'],
    })
    expect(image.timeSeries?.timePoint).toBe(2)

    const opened = requests.length
    const elsewhere = await image.openPlane?.({ p: 3 })

    expect(requests).toHaveLength(opened)
    expect(elsewhere?.positions?.position).toBe(3)
    expect(elsewhere?.timeSeries?.timePoint).toBe(2)
    expect(elsewhere?.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${imageUrl}#t=2&p=3`,
      `${imageUrl}#c=1&t=2&p=3`,
    ])
    await expect(elsewhere?.openPlane?.({ p: 99 })).resolves.toMatchObject({
      positions: { position: 3 },
    })
  })

  it('opens a shared z plane and multi-file plane IFDs', async () => {
    const imageUrl = 'https://example.test/run/stack_c0.ome.tif'
    const channels = [
      {
        id: 'Channel:0',
        index: 0,
        name: 'DAPI',
        color: [88, 144, 255] as const,
        contrast: { min: 0, max: 65_535 },
        zPlanes: [0, 1].map((z) => ({ ifdIndex: z, fileName: 'stack_c0.ome.tif' })),
      },
      {
        id: 'Channel:1',
        index: 1,
        name: 'Marker',
        color: [215, 63, 124] as const,
        contrast: { min: 0, max: 65_535 },
        zPlanes: [0, 1].map((z) => ({ ifdIndex: z, fileName: 'stack_c1.ome.tif' })),
      },
    ]
    const loaderFor = (url: string) =>
      ({ url, channels, zStack: { sizeZ: 2 } }) as unknown as TiffPyramidLoader
    const openImage = vi.fn(async (url: string) => loaderFor(url))

    const image = await morphologyImageFromPyramidLoader(imageUrl, loaderFor(imageUrl), {
      openImage,
      zPlane: 1,
    })

    expect(image.zStack?.zPlane).toBe(1)
    expect(image.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${imageUrl}#ifd=1`,
      'https://example.test/run/stack_c1.ome.tif#ifd=1',
    ])
  })

  describe('companion files the OME-XML names', () => {
    const imageUrl = 'https://example.test/run/stain_0001.ome.tif'
    const channel = (index: number, fileName: string) => ({
      id: `Channel:${index.toString()}`,
      index,
      name: `Channel ${index.toString()}`,
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
      fileName,
    })
    const loaderFor = (url: string, channels: readonly ReturnType<typeof channel>[]) =>
      ({ url, channels }) as unknown as TiffPyramidLoader
    const open = async (fileNames: readonly string[]) => {
      const channels = fileNames.map((fileName, index) => channel(index, fileName))
      const openImage = vi.fn(async (url: string) => loaderFor(url, channels))
      const image = await morphologyImageFromPyramidLoader(
        imageUrl,
        loaderFor(imageUrl, channels),
        { openImage },
      )

      return { image, openImage }
    }

    it('opens a name beside the image, and one on its own origin', async () => {
      const { image, openImage } = await open([
        'stain_0000.ome.tif',
        'https://example.test/other/stain_0002.ome.tif',
      ])

      expect(image.channelLoaders.map((entry) => entry.loader.url)).toEqual([
        'https://example.test/run/stain_0000.ome.tif',
        'https://example.test/other/stain_0002.ome.tif',
      ])
      expect(openImage).toHaveBeenCalledTimes(2)
    })

    it.each([
      ['another host', 'https://evil.example/p.ome.tif'],
      ['a private address', 'http://192.168.0.1/cgi-bin/reboot'],
      ['a data: address', 'data:application/octet-stream;base64,AAAA'],
      ['a blob: address', 'blob:https://example.test/6f2c1e'],
      ['a file: address', 'file:///etc/passwd'],
    ])('does not read %s', async (_label, fileName) => {
      const openImage = vi.fn()

      await expect(
        morphologyImageFromPyramidLoader(
          imageUrl,
          loaderFor(imageUrl, [channel(0, 'stain_0000.ome.tif'), channel(1, fileName)]),
          { openImage },
        ),
      ).rejects.toThrow(
        /which is not read: a companion file must be an http\(s\) address/,
      )
      // Nothing was opened for the refused name, and the open failed as a
      // channel file that cannot be read does.
      expect(openImage.mock.calls.map(([url]) => String(url))).not.toContain(fileName)
    })

    it('does not read a plane in a file another host holds', async () => {
      const planes = (fileName: string) => [
        { ifdIndex: 0, fileName },
        { ifdIndex: 1, fileName },
      ]
      const channels = [
        {
          ...channel(0, 'stack_c0.ome.tif'),
          zPlanes: planes('https://evil.example/stack_c0.ome.tif'),
        },
      ]
      const loader = {
        url: imageUrl,
        channels,
        zStack: { sizeZ: 2 },
      } as unknown as TiffPyramidLoader
      const openImage = vi.fn(async () => loader)

      await expect(
        morphologyImageFromPyramidLoader(imageUrl, loader, { openImage, zPlane: 1 }),
      ).rejects.toThrow('names "https://evil.example/stack_c0.ome.tif"')
      expect(openImage).not.toHaveBeenCalled()
    })
  })

  it('leaves 2D images without a z-stack', async () => {
    const channel = {
      id: 'Channel:0',
      index: 0,
      name: 'DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
    }
    const loader = { channels: [channel] } as unknown as TiffPyramidLoader

    const image = await morphologyImageFromPyramidLoader(
      'https://example.test/images/flat.ome.tif',
      loader,
      { openImage: vi.fn(), zPlane: 4 },
    )

    expect(image.zStack).toBeUndefined()
    expect(image.channelLoaders).toEqual([{ info: channel, loader }])
  })

  it('opens a custom morphology layer directly from a remote URL', async () => {
    const channel0 = {
      id: 'Channel:0',
      index: 0,
      name: 'Custom DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'custom_0000.ome.tif',
    }
    const channel1 = {
      id: 'Channel:1',
      index: 1,
      name: 'Custom marker',
      color: [215, 63, 124] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'custom_0001.ome.tif',
    }
    const loader0 = { channels: [channel0, channel1] } as unknown as TiffPyramidLoader
    const loader1 = { channels: [channel0, channel1] } as unknown as TiffPyramidLoader
    const openImage = vi.fn(async (url: string) =>
      url.endsWith('custom_0001.ome.tif') ? loader1 : loader0,
    )

    await expect(
      loadCustomMorphologyLayer(' https://example.test/layers/custom_0000.ome.tif ', {
        openImage,
      }),
    ).resolves.toEqual({
      url: 'https://example.test/layers/custom_0000.ome.tif',
      loader: loader0,
      channels: [channel0, channel1],
      channelLoaders: [
        { info: channel0, loader: loader0 },
        { info: channel1, loader: loader1 },
      ],
    })
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/layers/custom_0000.ome.tif',
      undefined,
      undefined,
      undefined,
    )
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/layers/custom_0001.ome.tif',
      undefined,
      undefined,
      undefined,
    )
  })

  it('retries remote HTTP custom morphology layers over HTTPS', async () => {
    const loader = {} as TiffPyramidLoader
    const openImage = vi.fn(async (url: string) => {
      if (url.startsWith('http://')) {
        throw new TypeError('Failed to fetch')
      }

      return loader
    })

    await expect(
      loadCustomMorphologyLayer('http://example.test/layers/custom.ome.tif', {
        openImage,
      }),
    ).resolves.toMatchObject({
      url: 'https://example.test/layers/custom.ome.tif',
      loader,
    })
    expect(openImage).toHaveBeenCalledWith(
      'http://example.test/layers/custom.ome.tif',
      undefined,
      undefined,
      undefined,
    )
    expect(openImage).toHaveBeenCalledWith(
      'https://example.test/layers/custom.ome.tif',
      undefined,
      undefined,
      undefined,
    )
  })

  it('reports the HTTP read error when the HTTPS retry fails too', async () => {
    const notFound = new Error(
      'The Range probe received HTTP 404 for http://example.test/layers/custom.ome.tif.',
    )
    const noHttps = new TypeError('Failed to fetch')
    const openImage = vi.fn(async (url: string) => {
      throw url.startsWith('http://') ? notFound : noHttps
    })

    const error = await loadCustomMorphologyLayer(
      'http://example.test/layers/custom.ome.tif',
      { openImage },
    ).catch((reason: unknown) => reason)

    expect(error).toBe(notFound)
    expect(notFound.cause).toBe(noHttps)
    expect(openImage).toHaveBeenCalledTimes(2)
  })

  it('reports the HTTPS retry error when the HTTP read got no response', async () => {
    // An HTTPS page blocks the http: read as mixed content.
    const blocked = new Error(
      'The Range probe failed before an HTTP response was available.',
      {
        cause: new TypeError('Failed to fetch'),
      },
    )
    const notFound = new Error(
      'The Range probe received HTTP 404 for https://example.test/layers/custom.ome.tif.',
    )
    const openImage = vi.fn(async (url: string) => {
      throw url.startsWith('http://') ? blocked : notFound
    })

    const error = await loadCustomMorphologyLayer(
      'http://example.test/layers/custom.ome.tif',
      { openImage },
    ).catch((reason: unknown) => reason)

    expect(error).toBe(notFound)
    expect(notFound.cause).toBe(blocked)
  })

  it('does not rewrite localhost custom morphology layer URLs', async () => {
    const error = new TypeError('Failed to fetch')
    const openImage = vi.fn(async () => {
      throw error
    })

    await expect(
      loadCustomMorphologyLayer('http://localhost:3100/custom.ome.tif', {
        openImage,
      }),
    ).rejects.toBe(error)
    expect(openImage).toHaveBeenCalledTimes(1)
    expect(openImage).toHaveBeenCalledWith(
      'http://localhost:3100/custom.ome.tif',
      undefined,
      undefined,
      undefined,
    )
  })

  it('normalizes custom morphology layer URLs', () => {
    expect(
      normalizeCustomMorphologyLayerUrl(' https://example.test/layers/custom.ome.tif '),
    ).toBe('https://example.test/layers/custom.ome.tif')
    expect(() => normalizeCustomMorphologyLayerUrl('')).toThrow(
      'Enter a custom image layer URL.',
    )
    expect(() => normalizeCustomMorphologyLayerUrl('file:///tmp/custom.ome.tif')).toThrow(
      'Custom image layer URLs must use HTTP or HTTPS.',
    )
  })

  it('extracts morphology image paths from current and nested manifest shapes', () => {
    expect(
      morphologyImagePathsFromExperiment({
        images: {
          morphology_filepath: 'morphology.ome.tif',
          morphology_focus_filepath: 'morphology_focus/morphology_focus_0000.ome.tif',
          morphology_fov_locations: 'morphology_fov_locations.json',
        },
      }),
    ).toEqual(['morphology_focus/morphology_focus_0000.ome.tif', 'morphology.ome.tif'])

    expect(
      morphologyImagePathsFromExperiment({
        payload: {
          images: {
            morphology_mip_filepaths: ['morphology_mip.ome.tif'],
            morphology_filepaths: {
              zstack: 'morphology.ome.tif',
            },
          },
        },
      }),
    ).toEqual(['morphology_mip.ome.tif', 'morphology.ome.tif'])
  })
})
