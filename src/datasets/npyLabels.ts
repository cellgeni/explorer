import { openNpyMask, type NpyMaskArray } from '../numpy/npyMask'
import { npyLabelAttrs, npyZarrStore } from '../numpy/npyZarrStore'
import { SpatialDataLabelsReader } from './spatialDataLabels'
import { IDENTITY_AFFINE } from './spatialDataTransforms'

// A NumPy label mask (`.npy`, Cellpose's `_seg.npy`, `.npz`) read as an
// OME-Zarr label image: outlines come back in its own pixels.
export async function openNpyLabels(
  file: { readonly url: string; readonly file?: Blob },
  options: { readonly signal?: AbortSignal; readonly fetcher?: typeof fetch } = {},
): Promise<SpatialDataLabelsReader & { readonly npyMask: NpyMaskArray }> {
  const mask = await openNpyMask(file, options)
  const reader = await SpatialDataLabelsReader.open(
    npyZarrStore(mask),
    2,
    '',
    npyLabelAttrs(mask),
    IDENTITY_AFFINE,
    { pixelSize: { recorded: false, reason: 'a NumPy array records no pixel size' } },
  )

  return Object.assign(reader, { npyMask: mask })
}
