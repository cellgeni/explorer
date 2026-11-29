import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseDatasetManifest } from '../datasets/datasetManifest'
import { loadDatasetAnalysisEmbeddings } from './analysisEmbeddings'
import { loadDatasetAnnotationGroups } from './datasetAnnotations'
import { setDatasetManifest, xeniumMorphologyAbsent } from './datasetFiles'
import { loadDatasetTranscriptCapabilities } from './datasetTranscripts'
import { warmDatasetForRoi } from './datasetWarmup'
import { loadGenePanel } from './genePanel'
import { loadMorphologyImage } from './morphologyImage'
import { loadZchunkStorePyramidOptions } from '../tiff/zchunkStore'
import type { DatasetRangeValidator } from './datasetOverview'
import type { XeniumDataset } from '../datasets/xeniumDataset'

// A Xenium manifest that gives optional files as null declares them absent:
// the readers ask for none of them and offer nothing they would hold.

const DATASET = 'https://example.test/absent/xenium'

function useManifest(files: Record<string, string | null>): void {
  setDatasetManifest(
    DATASET,
    parseDatasetManifest(
      { version: 1, platform: 'xenium', files },
      `${DATASET}/explorer.json`,
    ),
  )
}

function failingFetch() {
  return vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }))
}

afterEach(() => {
  setDatasetManifest(DATASET, undefined)
})

describe('Xenium files a manifest declares absent', () => {
  it('reads the gene list from the transcripts without gene_panel.json, or a notice', async () => {
    useManifest({ genePanel: null })
    const fetcher = failingFetch()
    const onFallback = vi.fn()
    const loadTranscriptZarrGenePanel = vi.fn(async () => ['Actb', 'Gapdh'])

    await expect(
      loadGenePanel(DATASET, { fetcher, onFallback, loadTranscriptZarrGenePanel }),
    ).resolves.toEqual(['Actb', 'Gapdh'])
    expect(fetcher).not.toHaveBeenCalled()
    expect(onFallback).not.toHaveBeenCalled()
    expect(loadTranscriptZarrGenePanel).toHaveBeenCalledWith(
      `${DATASET}/transcripts.zarr.zip`,
      { onFallback },
    )
  })

  it('lists no annotation sets without analysis.zarr.zip', async () => {
    useManifest({ analysis: null })

    await expect(loadDatasetAnnotationGroups(DATASET)).resolves.toEqual([])
  })

  it('probes neither transcript file, and says why neither is used', async () => {
    useManifest({ transcripts: null, transcriptsZarr: null })
    const validateRangeSupport = vi.fn<DatasetRangeValidator>(async () => undefined)

    await expect(
      loadDatasetTranscriptCapabilities(DATASET, { validateRangeSupport }),
    ).resolves.toEqual({
      rawParquet: false,
      nativeZarr: false,
      rawParquetError: 'The dataset manifest declares transcripts.parquet absent.',
      nativeZarrError: 'The dataset manifest declares transcripts.zarr.zip absent.',
    })
    expect(validateRangeSupport).not.toHaveBeenCalled()
  })

  it('searches for the projections the manifest does not declare absent', async () => {
    useManifest({ umap: null })
    const fetcher = failingFetch()

    await expect(loadDatasetAnalysisEmbeddings(DATASET, { fetcher })).resolves.toEqual([])
    const requested = fetcher.mock.calls.map(([url]) => String(url))
    expect(requested).toHaveLength(3)
    expect(requested.every((url) => url.includes('/analysis/tsne/'))).toBe(true)
  })

  it('looks for no .zchunkstore next to the image', async () => {
    useManifest({ morphologyZchunkstore: null })
    const fetcher = failingFetch()

    await expect(
      loadZchunkStorePyramidOptions(`${DATASET}/morphology_focus/ch0000_dapi.ome.tif`, {
        fetcher,
      }),
    ).resolves.toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('has no image without one, or without the experiment.xenium that names it', async () => {
    useManifest({ morphology: null })
    const fetcher = failingFetch()

    expect(xeniumMorphologyAbsent(DATASET)).toBe(true)
    await expect(loadMorphologyImage(DATASET, { fetcher })).rejects.toThrow(
      'The dataset manifest declares that the run has no morphology image.',
    )
    expect(fetcher).not.toHaveBeenCalled()

    useManifest({ experiment: null })
    expect(xeniumMorphologyAbsent(DATASET)).toBe(true)
    useManifest({ experiment: null, morphology: 'morphology.ome.tif' })
    expect(xeniumMorphologyAbsent(DATASET)).toBe(false)
  })

  it('warms no cell_boundaries.parquet', async () => {
    useManifest({ cellBoundaries: null })
    const validateRangeSupport = vi.fn<DatasetRangeValidator>(async () => undefined)

    await warmDatasetForRoi(DATASET, {
      getDataset: async () =>
        ({ warm: async () => undefined }) as unknown as XeniumDataset,
      prefetchParquetFooter: async () => undefined,
      validateRangeSupport,
      warmMatrix: async () => undefined,
    })

    expect(validateRangeSupport.mock.calls.map(([url]) => url)).toEqual([
      `${DATASET}/cells.parquet`,
      `${DATASET}/cell_feature_matrix.zarr.zip`,
    ])
  })
})
