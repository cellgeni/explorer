import { noteExpectedFile } from '../data/hostResponses'
import type { PackedLabelIds } from './spatialDataLabelIds'
import type { LabelLevelGeometry } from './spatialDataLabels'
import type { AnnDataLabelsReader } from './h5adDataset'
import type { SegmentationSource } from './segmentationSource'

// A label mask read whole, for its cells (plan 34-D12): its levels, each
// chunk of a level as label ids, and its outlines in its own level-0 pixels
// for the cells view's boundaries. TIFF tiles are decoded in the tile decode
// workers and Zarr chunks (NumPy masks' tiles too) in the Zarr decode
// workers, where there are any.
export interface SegmentationMask {
  // Finest first; a level's scale takes its pixels to level-0 pixels.
  readonly levels: readonly LabelLevelGeometry[]
  readonly outlines: AnnDataLabelsReader
  ids(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<PackedLabelIds>
}

export async function openSegmentationMask(
  source: SegmentationSource,
  options: { readonly signal?: AbortSignal } = {},
): Promise<SegmentationMask> {
  const signalOptions = options.signal === undefined ? {} : { signal: options.signal }

  // The user or a manifest named the file, so it should be there.
  if (source.file === undefined && source.folder === undefined) {
    noteExpectedFile(source.url)
  }

  if (source.format === 'label-tiff') {
    if (source.folder !== undefined) {
      throw new Error('A label TIFF is opened as a file, not a folder.')
    }

    const [
      { openTiffLabelLoader, tiffLabelOutlineReader, tiffLabelTile },
      { tiffLabelUrl },
      { IDENTITY_AFFINE },
      { sharedStripDecodePool },
      { tiffLabelIdTile },
    ] = await Promise.all([
      import('./tiffLabels'),
      import('./importedSegmentation'),
      import('./spatialDataTransforms'),
      import('../workers/tileDecodePool'),
      import('../workers/tiffLabelTraceCore'),
    ])
    const loader = await openTiffLabelLoader(tiffLabelUrl(source), {
      ...signalOptions,
      ...(source.file === undefined
        ? {}
        : { bytes: new Uint8Array(await source.file.arrayBuffer()) }),
    })
    const outlines = tiffLabelOutlineReader(loader, IDENTITY_AFFINE)

    return {
      levels: outlines.levels,
      outlines,
      ids: async (level, col, row, signal) => {
        const geometry = outlines.levels[level]
        if (geometry === undefined) {
          throw new Error(`The mask has no level ${level.toString()}.`)
        }
        const x0 = col * geometry.chunkWidth
        const y0 = row * geometry.chunkHeight
        const tile = await tiffLabelTile(loader, geometry, col, row, signal)
        const bytes = tile.bytes
        const decode = {
          ...tile.decode,
          width: Math.max(0, Math.min(geometry.chunkWidth, geometry.width - x0)),
          height: Math.max(0, Math.min(geometry.chunkHeight, geometry.height - y0)),
          levelX0: x0,
          levelY0: y0,
          levelWidth: geometry.width,
        }
        const pool = sharedStripDecodePool()

        return pool === null
          ? tiffLabelIdTile(bytes, decode)
          : pool.labelIds(bytes, decode)
      },
    }
  }

  if (source.format === 'label-npy') {
    if (source.folder !== undefined) {
      throw new Error('A NumPy mask is opened as a file, not a folder.')
    }

    const { openNpyLabels } = await import('./npyLabels')
    const reader = await openNpyLabels(
      source.file === undefined
        ? { url: source.url }
        : { url: source.url, file: source.file },
      signalOptions,
    )

    return {
      levels: reader.levels,
      outlines: reader,
      ids: (level, col, row, signal) =>
        reader.ids(level, col, row, signal === undefined ? {} : { signal }),
    }
  }

  if (source.file !== undefined) {
    throw new Error(
      'A Zarr label image is opened from its URL or as a folder, not as a file.',
    )
  }

  const [{ openOmeZarrLabels }, { localFolderStore }] = await Promise.all([
    import('./spatialDataLabels'),
    import('../zarr/localFolderStore'),
  ])
  const reader = await openOmeZarrLabels(source.url, {
    ...signalOptions,
    ...(source.folder === undefined ? {} : { store: localFolderStore(source.folder) }),
  })

  return {
    levels: reader.levels,
    outlines: reader,
    ids: (level, col, row, signal) =>
      reader.ids(level, col, row, signal === undefined ? {} : { signal }),
  }
}
