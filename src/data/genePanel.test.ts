import { describe, expect, it, vi } from 'vitest'
import { setDatasetManifest } from './datasetFiles'
import { loadGenePanel, parseGenePanel } from './genePanel'
import { parseDatasetManifest } from '../datasets/datasetManifest'

describe('gene panel loader', () => {
  it('extracts sorted gene names from common Xenium panel shapes', () => {
    expect(
      parseGenePanel({
        payload: {
          targets: [
            { gene_name: 'Gad1', type: 'Gene' },
            { gene_name: 'NegControlProbe_001', type: 'Gene' },
            { feature_name: 'Slc17a7', feature_type: 'Gene Expression' },
            {
              type: {
                descriptor: 'gene',
                data: {
                  name: 'A2ML1',
                },
              },
            },
            { gene_name: 'Gad1', type: 'Gene' },
          ],
        },
      }),
    ).toEqual(['A2ML1', 'Gad1', 'Slc17a7'])
  })

  it('fetches gene_panel.json from the dataset root', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        payload: {
          targets: [{ gene_name: 'Actb', type: 'Gene' }],
        },
      }),
    )

    await expect(
      loadGenePanel('https://example.test/xenium/', { fetcher }),
    ).resolves.toEqual(['Actb'])
    expect(fetcher).toHaveBeenCalledWith('https://example.test/xenium/gene_panel.json')
  })

  it('falls back to transcripts.zarr.zip genes when gene_panel.json is missing', async () => {
    const signal = new AbortController().signal
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }))
    const loadTranscriptZarrGenePanel = vi.fn(async () => ['Actb', 'Gad1'])
    const onFallback = vi.fn()

    await expect(
      loadGenePanel('https://example.test/xenium/', {
        fetcher,
        loadTranscriptZarrGenePanel,
        onFallback,
        signal,
      }),
    ).resolves.toEqual(['Actb', 'Gad1'])

    expect(fetcher).toHaveBeenCalledWith('https://example.test/xenium/gene_panel.json', {
      signal,
    })
    expect(loadTranscriptZarrGenePanel).toHaveBeenCalledWith(
      'https://example.test/xenium/transcripts.zarr.zip',
      { onFallback, signal },
    )
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'Gene panel',
        message: expect.stringContaining('switched to transcript Zarr gene metadata'),
        coalesceKey: 'gene-panel-transcript-zarr:https://example.test/xenium/',
      }),
    )
  })

  it('reports both gene panel and transcript Zarr fallback failures', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }))
    const loadTranscriptZarrGenePanel = vi.fn(async () => {
      throw new Error('missing gene_names metadata')
    })

    await expect(
      loadGenePanel('https://example.test/xenium/', {
        fetcher,
        loadTranscriptZarrGenePanel,
      }),
    ).rejects.toThrow(
      'Unable to load gene panel from gene_panel.json (Unable to load gene_panel.json: HTTP 404.) or transcripts.zarr.zip (missing gene_names metadata).',
    )
  })

  it('reads the genes of cell_feature_matrix.h5 when the manifest declares both other sources absent', async () => {
    const baseUrl = 'https://example.test/xenium-h5-only'
    setDatasetManifest(
      baseUrl,
      parseDatasetManifest(
        {
          version: 1,
          platform: 'xenium',
          files: {
            genePanel: null,
            transcriptsZarr: null,
            cellFeatureMatrix: null,
            cellFeatureMatrixH5: 'run_cell_feature_matrix.h5',
          },
        },
        `${baseUrl}/explorer.json`,
      ),
    )
    const fetcher = vi.fn<typeof fetch>()
    const loadTranscriptZarrGenePanel = vi.fn(async () => ['Unused'])
    const loadCellFeatureMatrixH5GeneNames = vi.fn(async () => ['Actb', 'Gad1'])
    const onFallback = vi.fn()

    try {
      await expect(
        loadGenePanel(baseUrl, {
          fetcher,
          loadTranscriptZarrGenePanel,
          loadCellFeatureMatrixH5GeneNames,
          onFallback,
        }),
      ).resolves.toEqual(['Actb', 'Gad1'])
      expect(loadCellFeatureMatrixH5GeneNames).toHaveBeenCalledWith(
        `${baseUrl}/run_cell_feature_matrix.h5`,
      )
      expect(fetcher).not.toHaveBeenCalled()
      expect(loadTranscriptZarrGenePanel).not.toHaveBeenCalled()
      expect(onFallback).not.toHaveBeenCalled()

      loadCellFeatureMatrixH5GeneNames.mockRejectedValueOnce(new Error('no /matrix'))
      await expect(
        loadGenePanel(baseUrl, { fetcher, loadCellFeatureMatrixH5GeneNames }),
      ).rejects.toThrow(
        'Unable to load gene panel from gene_panel.json (the dataset manifest declares it absent) or run_cell_feature_matrix.h5 (no /matrix).',
      )
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })
})
