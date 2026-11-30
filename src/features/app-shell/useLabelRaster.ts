import { useEffect, useState } from 'react'
import { isLabelRasterDataset, type LabelRasterSource } from '../../datasets/labelRaster'
import type { SpatialDatasetLoader } from './appDependencies'

// The ready dataset's cell labels as a raster to draw, or null where it has
// none (not a SpatialData store, or one whose cells are outlined from shapes),
// and until it has been asked. `load` names the load it is for, as the
// dataset opened under a new table, coordinate system or units is another
// dataset at the same URL.
export function useLabelRaster(
  datasetUrl: string | null,
  load: unknown,
  platform: string,
  getSpatialDataset: SpatialDatasetLoader,
): LabelRasterSource | null {
  const [known, setKnown] = useState<{
    readonly load: unknown
    readonly source: LabelRasterSource | null
  } | null>(null)
  const read = datasetUrl !== null && platform === 'spatialdata'

  useEffect(() => {
    if (!read) {
      return
    }

    const controller = new AbortController()
    getSpatialDataset(datasetUrl, { signal: controller.signal })
      .then((dataset) => (isLabelRasterDataset(dataset) ? dataset.labelRaster() : null))
      .then(
        (source) => {
          if (!controller.signal.aborted) {
            setKnown({ load, source })
          }
        },
        // The outlines stay, as they were before there was a raster.
        () => undefined,
      )

    return () => {
      controller.abort()
    }
  }, [datasetUrl, getSpatialDataset, load, read])

  return read && known !== null && known.load === load ? known.source : null
}
