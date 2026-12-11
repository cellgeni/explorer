import { describe, expect, it } from 'vitest'
import type { MorphologyImage } from '../../data/morphologyImage'
import {
  stackMorphologyImage,
  type StackImageOptions,
} from '../../test/stackImageFixtures'
import type { TiffPyramidLoader } from '../../tiff/loader'
import {
  IDLE_CUSTOM_MORPHOLOGY_LAYER_LOAD_STATE,
  createCustomMorphologyLayer,
  customMorphologyLayerAtPlane,
  customMorphologyLayerChannels,
  customMorphologyLayerLinkTimePoint,
  customMorphologyLayerLinkZPlane,
  customMorphologyLayerDefaultEnabledChannelIds,
  customMorphologyLayerLabel,
  customMorphologyLayerLoadFailed,
  customMorphologyLayerLoadStarted,
  customImagesToOpen,
  isCustomMorphologyLayerChannelId,
} from './customMorphologyLayers'

describe('customMorphologyLayers', () => {
  it('constructs custom morphology layer load transitions', () => {
    const error = new Error('failed')

    expect(IDLE_CUSTOM_MORPHOLOGY_LAYER_LOAD_STATE).toEqual({ status: 'idle' })
    expect(
      customMorphologyLayerLoadStarted('https://example.test/layers/remote.ome.tif'),
    ).toEqual({
      status: 'loading',
      url: 'https://example.test/layers/remote.ome.tif',
    })
    expect(
      customMorphologyLayerLoadFailed(
        'https://example.test/layers/remote.ome.tif',
        error,
      ),
    ).toEqual({
      status: 'error',
      url: 'https://example.test/layers/remote.ome.tif',
      error,
    })
  })

  it('labels a layer by its decoded file name, or the raw one', () => {
    expect(customMorphologyLayerLabel('https://example.test/a/my%20slide.ome.tif')).toBe(
      'my slide.ome.tif',
    )
    // A literal % that is not an escape.
    expect(customMorphologyLayerLabel('https://example.test/a/100%.ome.tif')).toBe(
      '100%.ome.tif',
    )
    expect(customMorphologyLayerLabel('https://example.test/')).toBe('example.test')
  })

  it('prefixes custom layer channel IDs and labels', () => {
    const loader = {} as TiffPyramidLoader
    const image: MorphologyImage = {
      url: 'https://example.test/layers/remote.ome.tif',
      loader,
      channels: [],
      channelLoaders: [
        {
          info: {
            id: 'Channel:0',
            index: 0,
            name: 'DAPI',
            color: [88, 144, 255],
            contrast: { min: 0, max: 65_535 },
          },
          loader,
        },
      ],
    }

    const layer = createCustomMorphologyLayer('custom-layer:1', image)

    expect(layer.label).toBe('remote.ome.tif')
    expect(layer.channels[0]?.info).toMatchObject({
      id: 'custom-layer:1:Channel:0',
      name: 'remote.ome.tif / DAPI',
    })
    const channel = layer.channels[0]

    if (channel === undefined) {
      throw new Error('Expected custom layer channel.')
    }

    expect(customMorphologyLayerChannels([layer])).toHaveLength(1)
    expect(isCustomMorphologyLayerChannelId('custom-layer:1', channel.info.id)).toBe(true)
  })

  it('creates a fallback channel for TIFFs without OME channel metadata', () => {
    const loader = {} as TiffPyramidLoader
    const layer = createCustomMorphologyLayer('custom-layer:2', {
      url: 'https://example.test/layers/plain.ome.tif',
      loader,
      channels: [],
      channelLoaders: [],
    })

    expect(layer.channels).toHaveLength(1)
    expect(layer.channels[0]?.info).toMatchObject({
      id: 'custom-layer:2:image',
      name: 'plain.ome.tif',
      color: [255, 255, 255],
    })
  })

  it('treats generic three-plane uint8 custom images as native RGB', () => {
    const loader0 = {} as TiffPyramidLoader
    const loader1 = {} as TiffPyramidLoader
    const loader2 = {} as TiffPyramidLoader
    const layer = createCustomMorphologyLayer('custom-layer:3', {
      url: 'https://example.test/layers/rgb.ome.tif',
      loader: loader0,
      channels: [],
      channelLoaders: [
        {
          info: {
            id: 'Channel:0:0',
            index: 0,
            name: 'Channel 1',
            color: [88, 144, 255],
            contrast: { min: 0, max: 255 },
            fileName: 'rgb.ome.tif',
            ifdIndex: 0,
          },
          loader: loader0,
        },
        {
          info: {
            id: 'Channel:0:1',
            index: 1,
            name: 'Channel 2',
            color: [32, 166, 122],
            contrast: { min: 0, max: 255 },
            fileName: 'rgb.ome.tif',
            ifdIndex: 1,
          },
          loader: loader1,
        },
        {
          info: {
            id: 'Channel:0:2',
            index: 2,
            name: 'Channel 3',
            color: [240, 200, 75],
            contrast: { min: 0, max: 255 },
            fileName: 'rgb.ome.tif',
            ifdIndex: 2,
          },
          loader: loader2,
        },
      ],
    })

    expect(layer.channels.map((channel) => channel.info.name)).toEqual([
      'rgb.ome.tif / Red',
      'rgb.ome.tif / Green',
      'rgb.ome.tif / Blue',
    ])
    expect(layer.channels.map((channel) => channel.info.color)).toEqual([
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ])
    expect(layer.channels.map((channel) => channel.info.alphaFromIntensity)).toEqual([
      false,
      false,
      false,
    ])
    expect(customMorphologyLayerDefaultEnabledChannelIds(layer)).toEqual([
      'custom-layer:3:Channel:0:0',
      'custom-layer:3:Channel:0:1',
      'custom-layer:3:Channel:0:2',
    ])
  })

  it('preserves custom layer loaders without inferred transforms', () => {
    const imageLoader = {} as TiffPyramidLoader
    const channelLoader = {} as TiffPyramidLoader
    const image: MorphologyImage = {
      url: 'https://example.test/layers/he.ome.tif',
      loader: imageLoader,
      channels: [],
      channelLoaders: [
        {
          info: {
            id: 'Channel:0',
            index: 0,
            name: 'H&E',
            color: [255, 255, 255],
            contrast: { min: 0, max: 255 },
            alphaFromIntensity: false,
          },
          loader: channelLoader,
        },
      ],
    }

    const layer = createCustomMorphologyLayer('custom-layer:4', image)

    expect(layer.image).toBe(image)
    expect(layer.image.loader).toBe(imageLoader)
    expect(layer.channels[0]?.loader).toBe(channelLoader)
  })
})

// A z-stack layer: the image at the plane a link names, or its default.
async function stackLayer(options: StackImageOptions = {}) {
  return createCustomMorphologyLayer(
    'custom-layer:1',
    await stackMorphologyImage(options),
  )
}

describe('a custom layer’s z plane', () => {
  it('is left out of a link at the plane the image opens on', async () => {
    // A TIFF stack opens on its middle plane; an OME-Zarr on the one it names.
    expect(await stackLayer()).toMatchObject({ image: { zStack: { zPlane: 2 } } })
    expect(customMorphologyLayerLinkZPlane(await stackLayer())).toBeNull()
    expect(customMorphologyLayerLinkZPlane(await stackLayer({ sizeZ: 4 }))).toBeNull()
    expect(
      customMorphologyLayerLinkZPlane(await stackLayer({ defaultZPlane: 4 })),
    ).toBeNull()
  })

  it('is written to a link once it is not that plane, plane 0 included', async () => {
    expect(customMorphologyLayerLinkZPlane(await stackLayer({ zPlane: 3 }))).toBe(3)
    expect(customMorphologyLayerLinkZPlane(await stackLayer({ zPlane: 0 }))).toBe(0)
    // The middle plane is not the default of an image that names another.
    expect(
      customMorphologyLayerLinkZPlane(await stackLayer({ defaultZPlane: 4, zPlane: 2 })),
    ).toBe(2)
  })

  it('has none for a layer without a z-stack', () => {
    const loader = {} as TiffPyramidLoader
    const layer = createCustomMorphologyLayer('custom-layer:1', {
      url: 'https://example.test/layers/flat.ome.tif',
      loader,
      channels: [],
      channelLoaders: [],
    })

    expect(customMorphologyLayerLinkZPlane(layer)).toBeNull()
  })

  it('moves to another plane with its channel IDs, names and colours kept', async () => {
    const layer = await stackLayer()
    const next = await layer.image.openPlane!({ z: 4 })
    const moved = customMorphologyLayerAtPlane(layer, next)

    expect(moved.id).toBe(layer.id)
    expect(moved.image.zStack?.zPlane).toBe(4)
    expect(moved.channels.map((channel) => channel.info)).toEqual(
      layer.channels.map((channel) => channel.info),
    )
    // Each plane has its own loaders, so tiles are cached apart.
    expect(moved.channels.map((channel) => channel.loader.url)).toEqual([
      'https://example.test/layers/stack.ome.tif#ifd=8',
      'https://example.test/layers/stack.ome.tif#ifd=9',
    ])
    expect(layer.channels.map((channel) => channel.loader.url)).toEqual([
      'https://example.test/layers/stack.ome.tif#ifd=4',
      'https://example.test/layers/stack.ome.tif#ifd=5',
    ])
  })
})

describe('a custom layer’s time point (plan 28)', () => {
  // A layer of a time series that opens at time point 1.
  async function seriesLayer(timePoint: number) {
    const image = await stackMorphologyImage()
    return createCustomMorphologyLayer('custom-layer:1', {
      ...image,
      loader: { ...image.loader, timeSeries: { sizeT: 6, defaultTimePoint: 1 } },
      timeSeries: { sizeT: 6, timePoint },
    })
  }

  it('is written to a link only off the time point the image opens on', async () => {
    expect(customMorphologyLayerLinkTimePoint(await seriesLayer(1))).toBeNull()
    expect(customMorphologyLayerLinkTimePoint(await seriesLayer(0))).toBe(0)
    expect(customMorphologyLayerLinkTimePoint(await seriesLayer(5))).toBe(5)
    expect(customMorphologyLayerLinkTimePoint(await stackLayer())).toBeNull()
  })
})

describe('customImagesToOpen', () => {
  const manifest = {
    customImageUrls: ['https://example.test/he.ome.tif', 'https://example.test/if.zarr'],
    customImageOpacities: [1, 0.6],
  }

  it('opens the manifest’s layers when the link lists none', () => {
    expect(customImagesToOpen(manifest, null)).toEqual([
      { url: 'https://example.test/he.ome.tif', opacity: 1 },
      { url: 'https://example.test/if.zarr', opacity: 0.6 },
    ])
    // The link's opacities for the manifest's layers.
    expect(
      customImagesToOpen(manifest, {
        datasetUrl: 'https://example.test/run',
        customImageOpacities: [0.5, 0.25],
      }),
    ).toEqual([
      { url: 'https://example.test/he.ome.tif', opacity: 0.5 },
      { url: 'https://example.test/if.zarr', opacity: 0.25 },
    ])
  })

  it('opens the layers at the z planes the link names, by position', () => {
    // For the manifest's layers, which name none.
    expect(
      customImagesToOpen(manifest, {
        datasetUrl: 'https://example.test/run',
        customImageZPlanes: [null, 3],
      }),
    ).toEqual([
      { url: 'https://example.test/he.ome.tif', opacity: 1 },
      { url: 'https://example.test/if.zarr', opacity: 0.6, zPlane: 3 },
    ])
    // For the link's own, plane 0 included, and none beyond its layers.
    expect(
      customImagesToOpen(manifest, {
        datasetUrl: 'https://example.test/run',
        customImageUrls: ['https://example.test/a.zarr', 'https://example.test/b.zarr'],
        customImageZPlanes: [0, null, 7],
      }),
    ).toEqual([
      { url: 'https://example.test/a.zarr', zPlane: 0 },
      { url: 'https://example.test/b.zarr' },
    ])
  })

  it('opens the layers at the time points the link names, by position (plan 28)', () => {
    expect(
      customImagesToOpen(manifest, {
        datasetUrl: 'https://example.test/run',
        customImageZPlanes: [2],
        customImageTimePoints: [null, 0],
      }),
    ).toEqual([
      { url: 'https://example.test/he.ome.tif', opacity: 1, zPlane: 2 },
      { url: 'https://example.test/if.zarr', opacity: 0.6, timePoint: 0 },
    ])
  })

  it('opens only the link’s layers, at the link’s opacities, when it lists any', () => {
    expect(
      customImagesToOpen(manifest, {
        datasetUrl: 'https://example.test/run',
        customImageUrls: ['https://example.test/other.ome.tif'],
      }),
    ).toEqual([{ url: 'https://example.test/other.ome.tif' }])
    expect(
      customImagesToOpen(manifest, {
        datasetUrl: 'https://example.test/run',
        customImageUrls: [],
      }),
    ).toEqual([])
    expect(customImagesToOpen({}, null)).toEqual([])
  })
})
