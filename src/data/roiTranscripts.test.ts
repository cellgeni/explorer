import { beforeEach, describe, expect, it, vi } from 'vitest'
import { intToCellId } from './cellid'
import { micrometers } from './coords'
import {
  ROI_TRANSCRIPT_EXPORT_LIMIT,
  ZARR_REGION_CELLS_UNAVAILABLE,
  loadDatasetRegionTranscripts,
  loadDatasetRoiTranscripts,
  loadPerGeneRegionTranscripts,
  loadPerGeneRoiTranscripts,
  type PerGeneTranscriptReader,
} from './roiTranscripts'
import { cachedXeniumTranscriptDataset } from './xeniumDatasetCache'
import { loadTranscriptZarrViewport } from './transcriptZarr'
import type { RoiSelection } from './roiSelection'
import type { XeniumDataset } from '../datasets/xeniumDataset'

vi.mock('./xeniumDatasetCache', () => ({
  cachedXeniumTranscriptDataset: vi.fn(),
}))
vi.mock('./transcriptZarr', () => ({
  loadTranscriptZarrViewport: vi.fn(),
}))

// Answers the HEAD for transcripts.parquet.
function headStatus(status: number) {
  return vi.fn(async () => new Response(null, { status }))
}

const bbox = {
  minX: micrometers(1),
  maxX: micrometers(2),
  minY: micrometers(3),
  maxY: micrometers(4),
}

describe('dataset ROI transcript loader', () => {
  beforeEach(() => {
    vi.mocked(cachedXeniumTranscriptDataset).mockReset()
  })

  it('validates range support and delegates to the dataset transcript query', async () => {
    const cellId = intToCellId(1, 1)
    const validateRangeSupport = vi.fn(async () => undefined)
    const transcriptsInBbox = vi.fn(async () => [
      {
        cellId,
        featureName: 'Actb',
        position: { x: micrometers(1), y: micrometers(3) },
        zLocation: 0,
        qv: 30,
        overlapsNucleus: true,
        isGene: true,
      },
    ])
    const getDataset = vi.fn(
      async () => ({ transcriptsInBbox }) as unknown as XeniumDataset,
    )

    await expect(
      loadDatasetRoiTranscripts('https://example.test/xenium/', bbox, {
        getDataset,
        validateRangeSupport,
      }),
    ).resolves.toHaveLength(1)

    expect(validateRangeSupport).toHaveBeenCalledWith(
      'https://example.test/xenium/transcripts.parquet',
      { label: 'transcripts.parquet' },
    )
    expect(getDataset).toHaveBeenCalledWith('https://example.test/xenium/')
    expect(transcriptsInBbox).toHaveBeenCalledWith(bbox, {
      limit: ROI_TRANSCRIPT_EXPORT_LIMIT,
      minQv: 20,
    })
  })

  it('passes custom transcript limits and QV thresholds', async () => {
    const transcriptsInBbox = vi.fn(async () => [])
    const getDataset = vi.fn(
      async () => ({ transcriptsInBbox }) as unknown as XeniumDataset,
    )

    await loadDatasetRoiTranscripts('https://example.test/xenium/', bbox, {
      getDataset,
      limit: 500,
      minQv: 35,
      validateRangeSupport: async () => undefined,
    })

    expect(transcriptsInBbox).toHaveBeenCalledWith(bbox, {
      limit: 500,
      minQv: 35,
    })
  })

  it('delegates lasso ROI transcript export to the exact selection query', async () => {
    const transcriptsForSelection = vi.fn(async () => [])
    const getDataset = vi.fn(
      async () => ({ transcriptsForSelection }) as unknown as XeniumDataset,
    )
    const selection: RoiSelection = {
      kind: 'lasso',
      bbox,
      points: [
        { x: micrometers(1), y: micrometers(3) },
        { x: micrometers(2), y: micrometers(3) },
        { x: micrometers(2), y: micrometers(4) },
      ],
    }

    await loadDatasetRoiTranscripts('https://example.test/xenium/', selection, {
      getDataset,
      minQv: 35,
      validateRangeSupport: async () => undefined,
    })

    expect(transcriptsForSelection).toHaveBeenCalledWith(selection, {
      limit: ROI_TRANSCRIPT_EXPORT_LIMIT,
      minQv: 35,
    })
  })

  it('uses a separate transcript dataset cache by default', async () => {
    const transcriptsInBbox = vi.fn(async () => [])
    vi.mocked(cachedXeniumTranscriptDataset).mockResolvedValue({
      transcriptsInBbox,
    } as unknown as XeniumDataset)

    await loadDatasetRoiTranscripts('https://example.test/xenium/', bbox, {
      validateRangeSupport: async () => undefined,
    })

    expect(cachedXeniumTranscriptDataset).toHaveBeenCalledWith(
      'https://example.test/xenium/',
    )
    expect(transcriptsInBbox).toHaveBeenCalledWith(bbox, {
      limit: ROI_TRANSCRIPT_EXPORT_LIMIT,
      minQv: 20,
    })
  })
})

describe('per-gene ROI transcript export (Atera)', () => {
  const point = {
    id: '0,0:4',
    cellId: intToCellId(1, 1),
    cellAssignment: 'known' as const,
    featureName: 'UMOD',
    fovName: null,
    position: { x: micrometers(1.5), y: micrometers(3.5) },
    zLocation: 2,
    qv: 30,
    overlapsNucleus: false,
    isGene: true,
  }

  it('reads the selected genes in the box as export rows', async () => {
    const readTranscripts = vi.fn(async () => ({
      points: [point],
      groups: [],
      hitPointLimit: false,
    }))

    await expect(
      loadPerGeneRoiTranscripts(readTranscripts, bbox, { featureNames: ['UMOD'] }),
    ).resolves.toEqual([
      {
        cellId: point.cellId,
        featureName: 'UMOD',
        position: point.position,
        zLocation: 2,
        qv: 30,
        overlapsNucleus: false,
        isGene: true,
      },
    ])
    expect(readTranscripts).toHaveBeenCalledWith(bbox, {
      featureNames: ['UMOD'],
      pointLimit: ROI_TRANSCRIPT_EXPORT_LIMIT,
      groupLimit: 1,
      minQv: 20,
    })
  })

  it('keeps lasso points only, before the limit', async () => {
    const readTranscripts = vi.fn<PerGeneTranscriptReader>(async () => ({
      points: [],
      groups: [],
      hitPointLimit: false,
    }))
    const lasso: RoiSelection = {
      kind: 'lasso',
      bbox,
      points: [
        { x: micrometers(1), y: micrometers(3) },
        { x: micrometers(2), y: micrometers(3) },
        { x: micrometers(1), y: micrometers(4) },
      ],
    }

    await loadPerGeneRoiTranscripts(readTranscripts, lasso, {
      featureNames: ['UMOD'],
      limit: 10,
    })

    const options = readTranscripts.mock.calls[0]?.[1]
    expect(options).toMatchObject({ pointLimit: 10 })
    expect(options?.contains?.({ x: micrometers(1.2), y: micrometers(3.2) })).toBe(true)
    expect(options?.contains?.({ x: micrometers(1.9), y: micrometers(3.9) })).toBe(false)
  })

  it('asks for genes instead of reading every gene', async () => {
    const readTranscripts = vi.fn()

    await expect(
      loadPerGeneRoiTranscripts(readTranscripts, bbox, { featureNames: [] }),
    ).rejects.toThrow('Select genes to export their transcripts.')
    expect(readTranscripts).not.toHaveBeenCalled()
  })

  it('fails with the reason when the selection touches more rows than one read', async () => {
    const readTranscripts = vi.fn<PerGeneTranscriptReader>(async () => ({
      points: [],
      groups: [],
      hitPointLimit: true,
      rowOverBudget: {
        rowCount: 7_340_032,
        rowGroupCount: 7,
        rowLimit: 5_000_000,
        sourceFile: 'points/transcripts',
      },
    }))
    const message =
      'The view touches 7 row groups of points/transcripts holding 7,340,032 points, more than the 5,000,000 one view reads. Zoom in to show them.'

    await expect(
      loadPerGeneRoiTranscripts(readTranscripts, bbox, {
        featureNames: [],
        allGenesWithoutSelection: true,
      }),
    ).rejects.toThrow(message)
    await expect(
      loadPerGeneRegionTranscripts(readTranscripts, bbox, {
        allGenesWithoutSelection: true,
      }),
    ).rejects.toThrow(message)
  })
})

describe("a selection's transcripts for its 3D view (plan 36)", () => {
  const point = {
    id: '0,0:4',
    cellId: intToCellId(1, 1),
    featureName: 'UMOD',
    fovName: null,
    position: { x: micrometers(1.5), y: micrometers(3.5) },
    zLocation: 2,
    qv: 30,
  }

  beforeEach(() => {
    vi.mocked(cachedXeniumTranscriptDataset).mockReset()
  })

  it('reads Xenium transcripts.parquet with the settings, on the transcript dataset', async () => {
    const transcriptsInRegion = vi.fn(async () => ({
      points: [point],
      hitPointLimit: true,
    }))
    vi.mocked(cachedXeniumTranscriptDataset).mockResolvedValue({
      transcriptsInRegion,
    } as unknown as XeniumDataset)
    const validateRangeSupport = vi.fn(async () => undefined)

    await expect(
      loadDatasetRegionTranscripts('https://example.test/xenium/', bbox, {
        validateRangeSupport,
        fetcher: headStatus(200),
        pointLimit: 500,
        minQv: 30,
        geneOnly: false,
        featureNames: ['UMOD'],
      }),
    ).resolves.toEqual({ points: [point], hitPointLimit: true })

    expect(validateRangeSupport).toHaveBeenCalledWith(
      'https://example.test/xenium/transcripts.parquet',
      { label: 'transcripts.parquet' },
    )
    expect(transcriptsInRegion).toHaveBeenCalledWith(
      { kind: 'box', bbox },
      { pointLimit: 500, minQv: 30, geneOnly: false, featureNames: ['UMOD'] },
    )
  })

  it('reads every gene at QV 20 within the export limit by default', async () => {
    const transcriptsInRegion = vi.fn(async () => ({ points: [], hitPointLimit: false }))
    const getDataset = vi.fn(
      async () => ({ transcriptsInRegion }) as unknown as XeniumDataset,
    )

    await loadDatasetRegionTranscripts('https://example.test/xenium/', bbox, {
      getDataset,
      validateRangeSupport: async () => undefined,
      fetcher: headStatus(200),
    })

    expect(transcriptsInRegion).toHaveBeenCalledWith(
      { kind: 'box', bbox },
      {
        pointLimit: ROI_TRANSCRIPT_EXPORT_LIMIT,
        minQv: 20,
        geneOnly: true,
        featureNames: [],
      },
    )
  })

  it('reads a run without transcripts.parquet from transcripts.zarr.zip, saying its cells are not known', async () => {
    const zarrPoint = { ...point, cellId: null, cellAssignment: 'unavailable' as const }
    vi.mocked(loadTranscriptZarrViewport)
      .mockReset()
      .mockResolvedValue({
        points: [zarrPoint],
        groups: [],
        hitPointLimit: false,
      })
    const getDataset = vi.fn()
    const validateRangeSupport = vi.fn(async () => undefined)
    const fetcher = headStatus(404)
    const lasso: RoiSelection = {
      kind: 'lasso',
      bbox,
      points: [
        { x: micrometers(1), y: micrometers(3) },
        { x: micrometers(2), y: micrometers(3) },
        { x: micrometers(1), y: micrometers(4) },
      ],
    }
    const read = () =>
      loadDatasetRegionTranscripts('https://example.test/zarr-only/', lasso, {
        getDataset,
        validateRangeSupport,
        fetcher,
        pointLimit: 500,
        minQv: 30,
        featureNames: ['UMOD'],
      })

    await expect(read()).resolves.toEqual({
      points: [zarrPoint],
      hitPointLimit: false,
      cellsUnavailable: ZARR_REGION_CELLS_UNAVAILABLE,
    })
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/zarr-only/transcripts.parquet',
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(validateRangeSupport).toHaveBeenCalledWith(
      'https://example.test/zarr-only/transcripts.zarr.zip',
      { label: 'transcripts.zarr.zip' },
    )
    expect(getDataset).not.toHaveBeenCalled()
    const [url, readBox, options] = vi.mocked(loadTranscriptZarrViewport).mock.calls[0]!
    expect([url, readBox]).toEqual([
      'https://example.test/zarr-only/transcripts.zarr.zip',
      bbox,
    ])
    expect(options).toMatchObject({
      pointLimit: 500,
      minQv: 30,
      geneOnly: true,
      featureNames: ['UMOD'],
    })
    // The lasso is tested point by point, before the limit counts them.
    expect(options?.contains?.({ x: micrometers(1.1), y: micrometers(3.1) })).toBe(true)
    expect(options?.contains?.({ x: micrometers(1.9), y: micrometers(3.9) })).toBe(false)

    // The run is asked once.
    await read()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('takes a 403 for transcripts.parquet as missing, and a failed HEAD as there', async () => {
    vi.mocked(loadTranscriptZarrViewport).mockReset().mockResolvedValue({
      points: [],
      groups: [],
      hitPointLimit: false,
    })
    const transcriptsInRegion = vi.fn(async () => ({ points: [], hitPointLimit: false }))
    const getDataset = vi.fn(
      async () => ({ transcriptsInRegion }) as unknown as XeniumDataset,
    )
    const options = { getDataset, validateRangeSupport: async () => undefined }

    await expect(
      loadDatasetRegionTranscripts('https://example.test/refused/', bbox, {
        ...options,
        fetcher: headStatus(403),
      }),
    ).resolves.toMatchObject({ cellsUnavailable: ZARR_REGION_CELLS_UNAVAILABLE })

    await expect(
      loadDatasetRegionTranscripts('https://example.test/offline/', bbox, {
        ...options,
        fetcher: vi.fn(async () => {
          throw new TypeError('Failed to fetch')
        }),
      }),
    ).resolves.toEqual({ points: [], hitPointLimit: false })
    expect(transcriptsInRegion).toHaveBeenCalledTimes(1)
  })

  it("reads a per-gene dataset's selected genes, keeping a lasso's points before the limit", async () => {
    const readTranscripts = vi.fn<PerGeneTranscriptReader>(async () => ({
      points: [point],
      groups: [],
      hitPointLimit: true,
    }))
    const lasso: RoiSelection = {
      kind: 'lasso',
      bbox,
      points: [
        { x: micrometers(1), y: micrometers(3) },
        { x: micrometers(2), y: micrometers(3) },
        { x: micrometers(1), y: micrometers(4) },
      ],
    }

    await expect(
      loadPerGeneRegionTranscripts(readTranscripts, lasso, {
        featureNames: ['UMOD'],
        pointLimit: 10,
        minQv: 25,
      }),
    ).resolves.toEqual({ points: [point], hitPointLimit: true })

    const options = readTranscripts.mock.calls[0]?.[1]
    expect(options).toMatchObject({
      featureNames: ['UMOD'],
      pointLimit: 10,
      groupLimit: 1,
      minQv: 25,
    })
    expect(options?.contains?.({ x: micrometers(1.2), y: micrometers(3.2) })).toBe(true)
    expect(options?.contains?.({ x: micrometers(1.9), y: micrometers(3.9) })).toBe(false)
  })

  it('asks a per-gene dataset for genes instead of reading every gene', async () => {
    const readTranscripts = vi.fn()

    await expect(
      loadPerGeneRegionTranscripts(readTranscripts, bbox, { featureNames: [] }),
    ).rejects.toThrow('Select genes to see their transcripts in 3D.')
    expect(readTranscripts).not.toHaveBeenCalled()
  })
})
