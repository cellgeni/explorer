import { describe, expect, it, vi } from 'vitest'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { ImageSource } from '../../datasets/spatialDataset'
import { loadDatasetImageLayer } from './datasetImageLayers'

const LAYER_URL = 'https://example.test/sample.sdata.zarr/images/dapi'
const FILE_URL = 'https://example.test/he.ome.tif'

function loaderAt(url: string): ImagePyramidLoader {
  return {
    url,
    channels: [{ id: 'c0', index: 0, name: 'DAPI', color: [255, 255, 255] }],
  } as unknown as ImagePyramidLoader
}

describe('loadDatasetImageLayer', () => {
  it("opens the dataset's own image through the dataset, with its placed opener", async () => {
    const placed = loaderAt(LAYER_URL)
    const openChannelLoader = vi.fn(async (url: string) => loaderAt(url))
    const imageLayer = vi.fn(async (url: string): Promise<ImageSource | null> =>
      url === LAYER_URL ? { kind: 'pyramid', loader: placed, openChannelLoader } : null,
    )
    const loadCustomMorphologyLayer = vi.fn<() => Promise<MorphologyImage>>()
    const onPlaced = vi.fn()
    const signal = new AbortController().signal

    const image = await loadDatasetImageLayer(
      LAYER_URL,
      { signal },
      { dataset: async () => ({ imageLayer }), loadCustomMorphologyLayer, onPlaced },
    )

    expect(imageLayer).toHaveBeenCalledWith(LAYER_URL, { signal })
    expect(onPlaced).toHaveBeenCalledWith(LAYER_URL)
    expect(image.url).toBe(LAYER_URL)
    expect(image.loader).toBe(placed)
    expect(image.channels.map((channel) => channel.name)).toEqual(['DAPI'])
    expect(loadCustomMorphologyLayer).not.toHaveBeenCalled()
  })

  it('opens any other address as a file of its own', async () => {
    const fileImage = { url: FILE_URL } as unknown as MorphologyImage
    const loadCustomMorphologyLayer = vi.fn(async () => fileImage)
    const options = { zPlane: 3 }

    // Not one of the store's images, a dataset without layers, and none open.
    for (const dataset of [
      async () => ({ imageLayer: async () => null }),
      async () => ({}),
      async () => null,
    ]) {
      await expect(
        loadDatasetImageLayer(FILE_URL, options, { dataset, loadCustomMorphologyLayer }),
      ).resolves.toBe(fileImage)
    }
    expect(loadCustomMorphologyLayer).toHaveBeenCalledTimes(3)
    expect(loadCustomMorphologyLayer).toHaveBeenCalledWith(FILE_URL, options)
  })
})
