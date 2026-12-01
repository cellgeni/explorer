import { useEffect, useState } from 'react'
import type { BBox } from '../../data/coords'
import type { SpatialDatasetLoader } from './appDependencies'

export interface CoordinateEmbedding {
  // The obsm key, such as `X_umap`.
  readonly key: string
  readonly extent: BBox
}

// The UMAP, t-SNE or PCA an H5AD table's cells are placed by in the main
// view, whose coordinates have no length unit (DatasetMeta), or null for
// spatial coordinates and until the metadata is read. Lengths in it are shown
// in "units" and the Magic Lens is sized by its extent.
export function useCoordinateEmbedding(
  datasetUrl: string | null,
  platform: string,
  getSpatialDataset: SpatialDatasetLoader,
): CoordinateEmbedding | null {
  const [known, setKnown] = useState<{
    readonly url: string
    readonly embedding: CoordinateEmbedding | null
  } | null>(null)
  // Visium spots and the other platforms are always placed in space.
  const read = datasetUrl !== null && platform === 'h5ad'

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
              embedding:
                meta.coordinateEmbedding === undefined
                  ? null
                  : { key: meta.coordinateEmbedding, extent: meta.extent },
            })
          }
        },
        // Lengths stay in micrometres, as before the metadata said otherwise.
        () => undefined,
      )

    return () => {
      controller.abort()
    }
  }, [datasetUrl, getSpatialDataset, read])

  return read && known?.url === datasetUrl ? known.embedding : null
}
