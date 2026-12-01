import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { micrometers } from '../../data/coords'
import type { DatasetMeta } from '../../datasets/spatialDataset'
import type { SpatialDatasetLoader } from './appDependencies'
import { useCoordinateEmbedding } from './useCoordinateEmbedding'

const EXTENT = {
  minX: micrometers(-5),
  maxX: micrometers(15),
  minY: micrometers(0),
  maxY: micrometers(15),
}

function loaderWith(meta: Partial<DatasetMeta>) {
  return vi.fn(() =>
    Promise.resolve({ meta: () => Promise.resolve({ extent: EXTENT, ...meta }) }),
  ) as unknown as SpatialDatasetLoader & ReturnType<typeof vi.fn>
}

describe('useCoordinateEmbedding', () => {
  it('reads the UMAP an H5AD table is drawn by, with its extent', async () => {
    const loader = loaderWith({ coordinateEmbedding: 'X_umap' })
    const { result } = renderHook(() =>
      useCoordinateEmbedding('https://example.test/a.h5ad', 'h5ad', loader),
    )

    expect(result.current).toBeNull()
    await waitFor(() => {
      expect(result.current).toEqual({ key: 'X_umap', extent: EXTENT })
    })
  })

  it('is null for spatial coordinates, other platforms and no dataset', async () => {
    const spatial = loaderWith({})
    const { result } = renderHook(() =>
      useCoordinateEmbedding('https://example.test/a.h5ad', 'h5ad', spatial),
    )
    await waitFor(() => {
      expect(spatial).toHaveBeenCalled()
    })
    expect(result.current).toBeNull()

    const other = loaderWith({ coordinateEmbedding: 'X_umap' })
    expect(
      renderHook(() => useCoordinateEmbedding('https://example.test/b', 'visium', other))
        .result.current,
    ).toBeNull()
    expect(
      renderHook(() => useCoordinateEmbedding(null, 'h5ad', other)).result.current,
    ).toBeNull()
    expect(other).not.toHaveBeenCalled()
  })
})
