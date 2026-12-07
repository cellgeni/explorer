import { beforeEach, describe, expect, it, vi } from 'vitest'
import { micrometers } from './coords'
import { setDatasetManifest } from './datasetFiles'
import { loadDatasetGeneExpression } from './geneExpression'
import { parseDatasetManifest } from '../datasets/datasetManifest'
import { cachedXeniumDataset } from './xeniumDatasetCache'
import type { XeniumDataset } from '../datasets/xeniumDataset'

vi.mock('./xeniumDatasetCache', () => ({
  cachedXeniumDataset: vi.fn(),
}))

const bbox = {
  minX: micrometers(0),
  maxX: micrometers(10),
  minY: micrometers(0),
  maxY: micrometers(20),
}

describe('dataset gene expression loader', () => {
  beforeEach(() => {
    vi.mocked(cachedXeniumDataset).mockReset()
  })

  it('returns an empty batch without I/O when no genes are selected', async () => {
    await expect(
      loadDatasetGeneExpression('https://example.test/xenium/', bbox, []),
    ).resolves.toEqual({
      elements: [],
      genes: [],
      population: 'all',
      maxCount: 0,
    })
    expect(cachedXeniumDataset).not.toHaveBeenCalled()
  })

  it('validates feature-matrix Range support before delegating to the cached dataset', async () => {
    const batch = { elements: [], genes: ['Gad1'], maxCount: 0 }
    const geneExpression = vi.fn(async () => batch)
    const validateRangeSupport = vi.fn(async () => undefined)

    vi.mocked(cachedXeniumDataset).mockResolvedValue({
      geneExpression,
    } as unknown as XeniumDataset)

    await expect(
      loadDatasetGeneExpression('https://example.test/xenium/', bbox, ['Gad1'], {
        limit: 25,
        validateRangeSupport,
      }),
    ).resolves.toBe(batch)

    expect(validateRangeSupport).toHaveBeenCalledWith(
      'https://example.test/xenium/cell_feature_matrix.zarr.zip',
      { label: 'cell_feature_matrix.zarr.zip' },
    )
    expect(geneExpression).toHaveBeenCalledWith(
      bbox,
      ['Gad1'],
      expect.objectContaining({
        limit: 25,
        onStageTiming: expect.any(Function) as (timing: unknown) => void,
      }),
    )
  })

  it('checks cell_feature_matrix.h5 where the manifest declares the Zarr matrix absent', async () => {
    const baseUrl = 'https://example.test/xenium-h5-only'
    setDatasetManifest(
      baseUrl,
      parseDatasetManifest(
        { version: 1, platform: 'xenium', files: { cellFeatureMatrix: null } },
        `${baseUrl}/explorer.json`,
      ),
    )
    const validateRangeSupport = vi.fn(async () => undefined)
    vi.mocked(cachedXeniumDataset).mockResolvedValue({
      geneExpression: async () => ({ elements: [], genes: ['Gad1'], maxCount: 0 }),
    } as unknown as XeniumDataset)

    try {
      await loadDatasetGeneExpression(baseUrl, bbox, ['Gad1'], { validateRangeSupport })
      expect(validateRangeSupport).toHaveBeenCalledWith(
        `${baseUrl}/cell_feature_matrix.h5`,
        { label: 'cell_feature_matrix.h5' },
      )
      expect(validateRangeSupport).toHaveBeenCalledOnce()
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('reports stage timings and preserves them on timed batches', async () => {
    const batch = {
      elements: [],
      genes: ['Gad1'],
      maxCount: 0,
      timing: {
        viewportCellsMs: 3,
        matrixReadMs: 5,
        scoreCellsMs: 1,
        totalMs: 10,
      },
    }
    const geneExpression = vi.fn(async (_bbox, _genes, options) => {
      options?.onStageTiming?.({
        stage: 'viewport-cells',
        label: 'Viewport cell query',
        durationMs: 3,
        detail: '2 cells',
      })

      return batch
    })
    const validateRangeSupport = vi.fn(async () => undefined)
    const onStageTiming = vi.fn()

    vi.mocked(cachedXeniumDataset).mockResolvedValue({
      geneExpression,
    } as unknown as XeniumDataset)

    const result = await loadDatasetGeneExpression(
      'https://example.test/xenium/',
      bbox,
      ['Gad1'],
      {
        onStageTiming,
        validateRangeSupport,
      },
    )

    expect(onStageTiming).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'range-check' }),
    )
    expect(onStageTiming).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'dataset-cache' }),
    )
    expect(onStageTiming).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'viewport-cells', durationMs: 3 }),
    )
    expect(result.timing?.stageSummary).toContain('Feature matrix Range check')
    expect(result.timing?.stageSummary).toContain('Viewport cell query 3 ms')
    expect(result.timing?.stageTimings).toHaveLength(3)
  })
})
