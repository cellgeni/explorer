import type { CustomMorphologyLayerLoader } from '../app-shell/appDependencies'
import {
  morphologyImageFromPyramidLoader,
  type MorphologyImage,
} from '../../data/morphologyImage'
import type { SpatialDataset } from '../../datasets/spatialDataset'

type ImageLayerDataset = Pick<SpatialDataset, 'imageLayer'>

// Opens a custom image layer. A URL that names another of the open
// dataset's images (a SpatialData store's other images) opens through the
// dataset, placed as the dataset places it, since the image's own metadata
// does not carry the store's transformations; any other URL opens as a file
// of its own.
export async function loadDatasetImageLayer(
  url: string,
  options: Parameters<CustomMorphologyLayerLoader>[1] = {},
  {
    dataset,
    loadCustomMorphologyLayer,
    onPlaced,
  }: {
    // The open dataset, or null when there is none.
    readonly dataset: () => Promise<ImageLayerDataset | null>
    readonly loadCustomMorphologyLayer: CustomMorphologyLayerLoader
    // Told when the dataset places the layer.
    readonly onPlaced?: (url: string) => void
  },
): Promise<MorphologyImage> {
  const opened = await dataset()
  const source =
    opened?.imageLayer === undefined
      ? null
      : await opened.imageLayer(
          url,
          options.signal === undefined ? {} : { signal: options.signal },
        )

  if (source?.kind !== 'pyramid') {
    return loadCustomMorphologyLayer(url, options)
  }

  onPlaced?.(source.loader.url)

  return morphologyImageFromPyramidLoader(source.loader.url, source.loader, {
    ...(source.openChannelLoader === undefined
      ? {}
      : { openImage: source.openChannelLoader }),
    ...(options.onFallback === undefined ? {} : { onFallback: options.onFallback }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.zPlane === undefined ? {} : { zPlane: options.zPlane }),
    ...(options.timePoint === undefined ? {} : { timePoint: options.timePoint }),
  })
}
