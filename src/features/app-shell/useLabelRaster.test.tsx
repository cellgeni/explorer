import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LabelRasterSource } from '../../datasets/labelRaster'
import type { SpatialDatasetLoader } from './appDependencies'
import { useLabelRaster } from './useLabelRaster'

const SOURCE: LabelRasterSource = { regions: [] }

function loader(dataset: unknown): SpatialDatasetLoader {
  return vi.fn(async () => dataset) as unknown as SpatialDatasetLoader
}

describe('useLabelRaster', () => {
  it("returns the ready SpatialData dataset's raster once it is asked for", async () => {
    const labelRaster = vi.fn(async () => SOURCE)
    const { result } = renderHook(() =>
      useLabelRaster(
        'https://example.test/a.zarr',
        'load-1',
        'spatialdata',
        loader({ labelRaster }),
      ),
    )

    expect(result.current).toBeNull()
    await waitFor(() => {
      expect(result.current).toBe(SOURCE)
    })
  })

  it('has none for another platform, which it does not ask', () => {
    const getSpatialDataset = loader({ labelRaster: async () => SOURCE })
    const { result } = renderHook(() =>
      useLabelRaster('https://example.test/a', 'load-1', 'xenium', getSpatialDataset),
    )

    expect(result.current).toBeNull()
    expect(getSpatialDataset).not.toHaveBeenCalled()
  })

  it('has none for a dataset that cannot draw one, or whose cells are outlined from shapes', async () => {
    const without = renderHook(() =>
      useLabelRaster('https://example.test/a.zarr', 'load-1', 'spatialdata', loader({})),
    )
    const shapes = renderHook(() =>
      useLabelRaster(
        'https://example.test/b.zarr',
        'load-1',
        'spatialdata',
        loader({ labelRaster: async () => null }),
      ),
    )

    await Promise.resolve()
    await Promise.resolve()
    expect(without.result.current).toBeNull()
    expect(shapes.result.current).toBeNull()
  })

  it('asks again for a new load of the same URL, and gives none until it answers', async () => {
    const second: LabelRasterSource = { regions: [] }
    const labelRaster = vi
      .fn<() => Promise<LabelRasterSource>>()
      .mockResolvedValueOnce(SOURCE)
      .mockResolvedValueOnce(second)
    const getSpatialDataset = loader({ labelRaster })
    const { result, rerender } = renderHook(
      ({ load }: { load: string }) =>
        useLabelRaster(
          'https://example.test/a.zarr',
          load,
          'spatialdata',
          getSpatialDataset,
        ),
      { initialProps: { load: 'load-1' } },
    )
    await waitFor(() => {
      expect(result.current).toBe(SOURCE)
    })

    rerender({ load: 'load-2' })

    // The first load's raster is not the new one's.
    expect(result.current).toBeNull()
    await waitFor(() => {
      expect(result.current).toBe(second)
    })
  })

  it('keeps the outlines when the dataset cannot be read', async () => {
    const getSpatialDataset = vi.fn(async () => {
      throw new Error('boom')
    }) as unknown as SpatialDatasetLoader
    const { result } = renderHook(() =>
      useLabelRaster(
        'https://example.test/a.zarr',
        'load-1',
        'spatialdata',
        getSpatialDataset,
      ),
    )

    await Promise.resolve()
    await Promise.resolve()
    expect(result.current).toBeNull()
  })
})
