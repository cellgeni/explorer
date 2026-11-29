import { useEffect, useState } from 'react'
import type { SpatialDatasetLoader } from './appDependencies'

// Platforms whose Nucleus boundaries checkbox depends on what the dataset
// holds; a SpatialData store's comes from its nucleus shapes element.
const NUCLEUS_SEGMENTATION_PLATFORMS: ReadonlySet<string> = new Set([
  'xenium',
  'atera',
  'visium-hd',
])

// Whether the ready dataset's metadata lists a nucleus segmentation, or
// undefined until it has been read. A Visium HD run without segmented outputs
// has none, and its Nucleus boundaries checkbox drew nothing with no word
// why (C4). It is kept by the dataset's URL, so a Visium HD bin or level
// change keeps it.
export function useNucleusSegmentation(
  datasetUrl: string | null,
  platform: string,
  getSpatialDataset: SpatialDatasetLoader,
): boolean | undefined {
  const [known, setKnown] = useState<{
    readonly url: string
    readonly nuclei: boolean
  } | null>(null)
  const read = datasetUrl !== null && NUCLEUS_SEGMENTATION_PLATFORMS.has(platform)

  useEffect(() => {
    if (!read) {
      return
    }

    const controller = new AbortController()
    getSpatialDataset(datasetUrl, { signal: controller.signal })
      .then((dataset) => dataset.meta())
      .then(
        (meta) => {
          if (!controller.signal.aborted) {
            setKnown({
              url: datasetUrl,
              nuclei:
                meta.segmentations?.some(
                  (segmentation) => segmentation.kind === 'nucleus',
                ) ?? false,
            })
          }
        },
        // The checkbox stays, as it was before the metadata could hide it.
        () => undefined,
      )

    return () => {
      controller.abort()
    }
  }, [datasetUrl, getSpatialDataset, read])

  return read && known?.url === datasetUrl ? known.nuclei : undefined
}
