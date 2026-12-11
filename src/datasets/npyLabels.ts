import { openNpyMask, type NpyMaskArray } from '../numpy/npyMask'
import { npyLabelAttrs, npyReducedLevelCount, npyZarrStore } from '../numpy/npyZarrStore'
import { LABEL_OUTLINE_MAX_PIXELS } from './spatialDataLabelTrace'
import { SpatialDataLabelsReader } from './spatialDataLabels'
import { IDENTITY_AFFINE } from './spatialDataTransforms'

// A NumPy label mask (`.npy`, Cellpose's `_seg.npy`, `.npz`) read as an
// OME-Zarr label image: outlines come back in its own pixels. A mask larger
// than one trace reads gets reduced levels, so a view of all of it is traced.
export async function openNpyLabels(
  file: { readonly url: string; readonly file?: Blob },
  options: { readonly signal?: AbortSignal; readonly fetcher?: typeof fetch } = {},
): Promise<SpatialDataLabelsReader & { readonly npyMask: NpyMaskArray }> {
  const mask = await openNpyMask(file, options)
  const reducedLevels = npyReducedLevelCount(mask, LABEL_OUTLINE_MAX_PIXELS)
  const reader = await SpatialDataLabelsReader.open(
    npyZarrStore(mask, reducedLevels),
    2,
    '',
    npyLabelAttrs(mask, reducedLevels),
    IDENTITY_AFFINE,
    { pixelSize: { recorded: false, reason: 'a NumPy array records no pixel size' } },
  )

  return Object.assign(reader, { npyMask: mask })
}
