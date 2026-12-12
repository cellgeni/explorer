import { S3AccessError } from '../data/s3Access'
import { displayAddress, forgetS3Sources, resolveS3Address } from '../utils/s3Address'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearCollectionDatasets,
  datasetFileLabelFor,
  datasetFileUrl,
  datasetFileUrlFor,
  datasetManifestFor,
  registerCollectionDatasets,
  setDatasetManifest,
} from '../data/datasetFiles'
import { clearFolderListings, isListedAsMissing } from '../data/folderListing'
import { configureFetchRetry } from '../data/fetchRetry'
import { clearHostResponses } from '../data/hostResponses'
import {
  cachedSpatialDataset,
  clearDatasetDetections,
  createSpatialDataset,
  detectSpatialDataset,
  isImageOnlyUrl,
  setSpatialDataSelection,
  setVisiumView,
  spatialDataSelectionFor,
} from './datasetFactory'
import { AteraDataset } from './ateraDataset'
import { dropDatasets } from './datasetCache'
import { parseDatasetCollection } from './datasetCollection'
import { PROBE_HIDDEN_ERROR, datasetDetectionError } from './datasetDetectionError'
import {
  DatasetManifestError,
  parseDatasetManifest,
  resolveManifestPath,
} from './datasetManifest'
import { AnnDataH5adDataset } from './h5adDataset'
import { ImageOnlyDataset } from './imageOnlyDataset'
import { MerscopeDataset } from './merscopeDataset'
import { SpatialDataDataset } from './spatialDataDataset'
import { VisiumHdDataset } from './visiumHdDataset'
import {
  ANNDATA_ZARR_FIXTURE_ORIGIN,
  annDataZarrFixtureFetcher,
} from '../test/annDataZarrFixtures'
import { ICECHUNK_FIXTURE_ORIGIN, icechunkFixtureFetcher } from '../test/icechunkFixtures'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { ndpiFixtureFile } from '../test/ndpiFixtures'
import { encodeTestPng } from '../test/rasterFixtures'
import { bdvFixtureFetcher } from '../test/bdvFixtures'
import { clearOpenBdvDatasets } from '../bdv/bdvLoader'
import { buildTiff, rangeResponse } from '../test/tiffFixtures'
import { clearZipFolders, withZipFolders } from '../data/zipFolder'

afterEach(() => {
  clearZipFolders()
  clearDatasetDetections()
})

describe('spatial dataset detection', () => {
  it('detects Xenium from experiment.xenium', async () => {
    const fetcher = fetcherForOkPaths(['/xenium/experiment.xenium'])

    await expect(
      detectSpatialDataset('https://example.test/xenium/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'xenium',
      baseUrl: 'https://example.test/xenium',
    })

    // The folder index page is read first; the dataset manifest and
    // experiment.spatial probes then run alongside the experiment.xenium probe.
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/xenium/',
      expect.objectContaining({ cache: 'no-cache' }),
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/xenium/explorer.json',
      expect.objectContaining({ cache: 'no-cache' }),
    )
  })

  it('prefers Xenium manifests over generic Zarr metadata probes', async () => {
    const fetcher = fetcherForOkPaths(['/xenium/experiment.xenium', '/xenium/zarr.json'])

    await expect(
      detectSpatialDataset('https://example.test/xenium/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'xenium',
      baseUrl: 'https://example.test/xenium',
    })

    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('detects Atera from experiment.spatial without further probes', async () => {
    const fetcher = fetcherForOkPaths(['/atera/experiment.spatial'])

    await expect(
      detectSpatialDataset('https://example.test/atera/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'atera',
      baseUrl: 'https://example.test/atera',
      checked: [
        expect.objectContaining({ path: 'explorer.json', ok: false }),
        expect.objectContaining({ path: 'experiment.xenium', ok: false }),
        expect.objectContaining({ path: 'experiment.spatial', ok: true }),
      ],
    })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('prefers experiment.xenium when a folder has both experiment files', async () => {
    const fetcher = fetcherForOkPaths([
      '/both/experiment.xenium',
      '/both/experiment.spatial',
    ])

    await expect(
      detectSpatialDataset('https://example.test/both/', { fetcher }),
    ).resolves.toMatchObject({ platform: 'xenium' })
  })

  it('detects Visium HD binned outputs and segmented output sidecars', async () => {
    const fetcher = fetcherForOkPaths([
      '/visium/binned_outputs/square_002um/filtered_feature_bc_matrix/barcodes.tsv.gz',
      '/visium/binned_outputs/square_002um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_002um/filtered_feature_bc_matrix.h5',
      '/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_008um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
      '/visium/binned_outputs/square_016um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_016um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_016um/filtered_feature_bc_matrix.h5',
      '/visium/segmented_outputs/spatial/scalefactors_json.json',
      '/visium/segmented_outputs/filtered_feature_cell_matrix.h5',
      '/visium/segmented_outputs/cell_segmentations.geojson',
    ])

    const detection = await detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    })

    expect(detection).toMatchObject({
      platform: 'visium-hd',
      baseUrl: 'https://example.test/visium',
      segmentedScalefactorsPath: 'segmented_outputs/spatial/scalefactors_json.json',
      segmentedOutputs: {
        scalefactorsPath: 'segmented_outputs/spatial/scalefactors_json.json',
        filteredFeatureCellMatrixH5Path:
          'segmented_outputs/filtered_feature_cell_matrix.h5',
        cellSegmentationsGeojsonPath: 'segmented_outputs/cell_segmentations.geojson',
      },
    })

    if (detection.platform !== 'visium-hd') {
      throw new Error('Expected Visium HD detection.')
    }

    expect(detection.bins.map((bin) => bin.binSizeMicrometers)).toEqual([2, 8, 16])
    expect(detection.bins[2]).toMatchObject({
      outputPath: 'binned_outputs/square_016um',
      tissuePositionsPath: 'binned_outputs/square_016um/spatial/tissue_positions.parquet',
      scalefactorsPath: 'binned_outputs/square_016um/spatial/scalefactors_json.json',
      filteredMatrixH5Path: 'binned_outputs/square_016um/filtered_feature_bc_matrix.h5',
    })
  })

  it("keeps each Visium HD tier's positions size from detection's HEAD (R4 lead 5)", async () => {
    const answer = fetcherForOkPaths([
      '/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_008um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
    ])
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await answer(input, init)
      return response.ok
        ? new Response(null, { headers: { 'Content-Length': '4321', ETag: '"tp-8"' } })
        : response
    }) as unknown as typeof fetch

    const detection = await detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    })

    if (detection.platform !== 'visium-hd') {
      throw new Error('Expected Visium HD detection.')
    }
    expect(detection.bins).toHaveLength(1)
    expect(detection.bins[0]?.tissuePositionsHead).toEqual({
      byteLength: 4321,
      validator: '"tp-8"',
    })
  })

  it('probes the other Visium HD bin sizes and the segmented outputs in one round', async () => {
    const answer = fetcherForOkPaths([
      '/visium/binned_outputs/square_002um/filtered_feature_bc_matrix/barcodes.tsv.gz',
      '/visium/binned_outputs/square_002um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_002um/filtered_feature_bc_matrix.h5',
      '/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_008um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
      '/visium/segmented_outputs/cell_segmentations.geojson',
    ])
    // Output probes wait until released, a round at a time.
    let held: (() => void)[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (/_outputs\//.test(new URL(String(input)).pathname)) {
        await new Promise<void>((resolve) => held.push(resolve))
      }

      return answer(input, init)
    }) as unknown as typeof fetch
    let settled = false
    const detecting = detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    }).finally(() => {
      settled = true
    })
    const rounds: number[] = []

    while (!settled) {
      await new Promise((resolve) => setTimeout(resolve, 0))

      if (held.length > 0) {
        rounds.push(held.length)
        const release = held
        held = []
        release.forEach((resolve) => resolve())
      }
    }

    const detection = await detecting
    const outputProbes = detection.checked
      .map((probe) => probe.path)
      .filter((path) => path.includes('_outputs/'))

    // The 8 µm positions file first, with the Zarr metadata (R4 lead 5).
    expect(rounds).toEqual([1, outputProbes.length - 1])
    if (detection.platform !== 'visium-hd') {
      throw new Error('Expected Visium HD detection.')
    }
    expect(detection.bins.map((bin) => bin.binSizeMicrometers)).toEqual([2, 8])
    // Listed a tier at a time, then the segmented outputs, as when probed in
    // turn.
    expect(outputProbes.slice(0, 9).map((path) => path.split('/')[1])).toEqual([
      ...Array<string>(3).fill('square_002um'),
      ...Array<string>(3).fill('square_008um'),
      ...Array<string>(3).fill('square_016um'),
    ])
    expect(
      outputProbes.slice(9).every((path) => path.startsWith('segmented_outputs/')),
    ).toBe(true)
  })

  it('detects a 2 µm tier by its barcodes, not its unread positions file', async () => {
    const twoMicrometerOnly = (positionsOrBarcodes: string) =>
      fetcherForOkPaths([
        `/visium/binned_outputs/square_002um/${positionsOrBarcodes}`,
        '/visium/binned_outputs/square_002um/spatial/scalefactors_json.json',
        '/visium/binned_outputs/square_002um/filtered_feature_bc_matrix.h5',
      ])

    const detection = await detectSpatialDataset('https://example.test/visium/', {
      fetcher: twoMicrometerOnly('filtered_feature_bc_matrix/barcodes.tsv.gz'),
    })

    expect(detection).toMatchObject({ platform: 'visium-hd' })
    expect(
      detection.platform === 'visium-hd'
        ? detection.bins.map((bin) => bin.binSizeMicrometers)
        : [],
    ).toEqual([2])
    await expect(
      detectSpatialDataset('https://example.test/visium/', {
        fetcher: twoMicrometerOnly('spatial/tissue_positions.parquet'),
      }),
    ).resolves.toMatchObject({ platform: 'unknown' })
  })

  it('detects standard Visium Space Ranger output before Visium HD tiers', async () => {
    const fetcher = fetcherForOkPaths([
      '/visium/spatial/tissue_positions.csv',
      '/visium/spatial/scalefactors_json.json',
      '/visium/filtered_feature_bc_matrix.h5',
      '/visium/spatial/tissue_hires_image.png',
    ])

    await expect(
      detectSpatialDataset('https://example.test/visium/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'visium',
      baseUrl: 'https://example.test/visium',
      files: {
        tissuePositions: 'spatial/tissue_positions.csv',
        scalefactors: 'spatial/scalefactors_json.json',
        filteredMatrix: 'filtered_feature_bc_matrix.h5',
        hiresImage: 'spatial/tissue_hires_image.png',
      },
    })
    // Only the 8 µm positions file, probed with the Zarr metadata.
    expect(
      vi
        .mocked(fetcher)
        .mock.calls.map(([url]) => String(url))
        .filter((url) => url.includes('_outputs/')),
    ).toEqual([
      'https://example.test/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
    ])
  })

  it('reaches the Visium HD tiers in the round after the Zarr probes (R4 lead 5)', async () => {
    const answer = fetcherForOkPaths([
      '/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_008um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
      '/visium/binned_outputs/square_016um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_016um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_016um/filtered_feature_bc_matrix.h5',
    ])
    // Every request waits until released, a round at a time.
    let held: { readonly path: string; readonly release: () => void }[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname.replace(/^\/visium\/?/, '')
      await new Promise<void>((release) => held.push({ path, release }))
      return answer(input, init)
    }) as unknown as typeof fetch
    let settled = false
    const detecting = detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    }).finally(() => {
      settled = true
    })
    const rounds: string[][] = []

    while (!settled) {
      await new Promise((resolve) => setTimeout(resolve, 0))

      if (held.length > 0) {
        rounds.push(held.map(({ path }) => path).sort())
        const release = held
        held = []
        release.forEach(({ release: resolve }) => resolve())
      }
    }

    await expect(detecting).resolves.toMatchObject({ platform: 'visium-hd' })
    expect(rounds.slice(0, 3)).toEqual([
      // The folder's index page.
      [''],
      ['experiment.spatial', 'experiment.xenium', 'explorer.json'],
      [
        '.zattrs',
        'binned_outputs/square_008um/spatial/tissue_positions.parquet',
        'zarr.json',
      ],
    ])
    expect(rounds).toHaveLength(4)
    expect(rounds[3]).toHaveLength(16)
    expect(rounds[3]?.every((path) => /^(binned|segmented)_outputs\//.test(path))).toBe(
      true,
    )
  })

  it('goes on to the other platforms when the 8 µm positions file is not a tier', async () => {
    const fetcher = fetcherForOkPaths([
      '/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      '/visium/spatial/tissue_positions.csv',
      '/visium/spatial/scalefactors_json.json',
      '/visium/filtered_feature_bc_matrix.h5',
    ])

    const detection = await detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    })

    expect(detection.platform).toBe('visium')
    const requested = vi.mocked(fetcher).mock.calls.map(([url]) => String(url))
    expect(new Set(requested).size).toBe(requested.length)
    // Listed where the Visium HD probes are when no platform matches.
    const unknown = await detectSpatialDataset('https://example.test/other/', {
      fetcher: fetcherForOkPaths([
        '/other/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      ]),
    })
    expect(unknown.platform).toBe('unknown')
    const paths = unknown.checked.map((probe) => probe.path)
    expect(paths.indexOf('cell_by_gene.csv')).toBeLessThan(
      paths.indexOf('binned_outputs/square_008um/spatial/tissue_positions.parquet'),
    )
    expect(
      paths.filter(
        (path) => path === 'binned_outputs/square_008um/spatial/tissue_positions.parquet',
      ),
    ).toHaveLength(1)
  })

  it('detects a Visium HD run without an 8 µm tier at the last step, probing each file once', async () => {
    const fetcher = fetcherForOkPaths([
      '/visium/binned_outputs/square_016um/spatial/tissue_positions.parquet',
      '/visium/binned_outputs/square_016um/spatial/scalefactors_json.json',
      '/visium/binned_outputs/square_016um/filtered_feature_bc_matrix.h5',
    ])

    const detection = await detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    })

    expect(
      detection.platform === 'visium-hd'
        ? detection.bins.map((bin) => bin.binSizeMicrometers)
        : [],
    ).toEqual([16])
    const requested = vi.mocked(fetcher).mock.calls.map(([url]) => String(url))
    expect(new Set(requested).size).toBe(requested.length)
    expect(requested.some((url) => url.endsWith('/cell_by_gene.csv'))).toBe(true)
  })

  // A host that answers the folder itself, as one serving its index page at
  // /visium does: a probe put inside the query or fragment found every file.
  it.each([
    'https://example.test/visium?utm_source=mail',
    'https://example.test/visium/#notes',
  ])('probes the folder %s by path, not inside its query (EXP-201)', async (url) => {
    const fetcher = fetcherForOkPaths([
      '/visium',
      '/visium/',
      '/visium/spatial/tissue_positions.csv',
      '/visium/spatial/scalefactors_json.json',
      '/visium/filtered_feature_bc_matrix.h5',
    ])

    await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
      platform: 'visium',
    })
    const requested = vi.mocked(fetcher).mock.calls.map(([input]) => String(input))
    expect(requested).toContain(
      url.includes('?')
        ? 'https://example.test/visium/spatial/scalefactors_json.json?utm_source=mail'
        : 'https://example.test/visium/spatial/scalefactors_json.json',
    )
    expect(requested.filter((input) => /[?#][^/]*\//.test(input))).toEqual([])
  })

  it('keeps a folder token on every probe and file (EXP-201)', async () => {
    // A host that grants the folder's objects by the query, as an Azure SAS
    // token does.
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const { pathname, search } = new URL(String(input))
      const ok = search === '?token=abc' && pathname === '/run/experiment.xenium'
      return new Response(null, { status: ok ? 200 : 404 })
    }) as unknown as typeof fetch
    const url = 'https://example.test/run?token=abc'

    await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
      platform: 'xenium',
    })
    expect(datasetFileUrlFor(url, 'cells')).toBe(
      'https://example.test/run/cells.parquet?token=abc',
    )
  })

  it.each([
    'data.example.org/xenium/run-1',
    'data.example.org/sample.h5ad',
    'data.example.org/slides/he.ome.tif',
    'ftp://data.example.org/run-1',
  ])('requests nothing for %s, which is not a web address (EXP-209)', async (url) => {
    const fetcher = fetcherForOkPaths([])

    await expect(detectSpatialDataset(url, { fetcher })).rejects.toMatchObject({
      name: 'DatasetAddressError',
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('requests nothing for an address with a user name or password (S3)', async () => {
    const fetcher = fetcherForOkPaths([])
    const rejection = detectSpatialDataset(
      'https://user:fake-password@example.invalid/run.h5ad',
      { fetcher },
    )

    await expect(rejection).rejects.toMatchObject({
      name: 'DatasetAddressCredentialsError',
    })
    await expect(rejection).rejects.not.toThrow(/fake-password/)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("reads an .h5ad at a path on the viewer's own host", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }))

    await expect(
      detectSpatialDataset('/h5ad-smoke.h5ad', {
        fetcher: fetcher as unknown as typeof fetch,
      }),
    ).resolves.toMatchObject({ platform: 'h5ad' })
  })

  it("creates a dataset from the load's detection without probing again (EXP-024)", async () => {
    const fetcher = fetcherForOkPaths([
      '/visium/spatial/tissue_positions.csv',
      '/visium/spatial/scalefactors_json.json',
      '/visium/filtered_feature_bc_matrix.h5',
    ])
    const requests = () => vi.mocked(fetcher).mock.calls.map(([url]) => String(url))
    const detection = await detectSpatialDataset('https://example.test/visium/', {
      fetcher,
    })
    const probes = requests()

    expect(probes.length).toBeGreaterThan(5)
    await expect(
      createSpatialDataset('https://example.test/visium', { fetcher, detection }),
    ).resolves.toBeDefined()
    expect(requests()).toEqual(probes)

    // Without it, the URL's last detection is used (EXP-204).
    await createSpatialDataset('https://example.test/visium', { fetcher })
    expect(requests()).toEqual(probes)

    // With none, or with another URL's, the folder is probed again.
    clearDatasetDetections()
    await createSpatialDataset('https://example.test/visium', { fetcher })
    expect(requests()).toEqual([...probes, ...probes])
    await createSpatialDataset('https://example.test/visium-copy', {
      fetcher,
      detection,
    }).catch(() => undefined)
    expect(requests().length).toBeGreaterThan(2 * probes.length)
  })

  it('opens a dataset asked for without a detection from the last one (EXP-204)', async () => {
    // A Xenium load creates no dataset, so its first boundary read asks the
    // cache for one; a collection preview does the same after detecting.
    const url = 'https://example.test/xenium-run'
    const fetcher = fetcherForOkPaths(['/xenium-run/experiment.xenium'])
    vi.stubGlobal('fetch', fetcher)

    try {
      await detectSpatialDataset(url, { fetcher })
      const probes = vi.mocked(fetcher).mock.calls.length
      dropDatasets(url)

      await expect(cachedSpatialDataset(url)).resolves.toBeDefined()
      expect(fetcher).toHaveBeenCalledTimes(probes)
    } finally {
      dropDatasets(url)
      vi.unstubAllGlobals()
    }
  })

  it('detects Space Ranger 1.x output from tissue_positions_list.csv', async () => {
    const detection = await detectSpatialDataset('https://example.test/sr1', {
      fetcher: fetcherForOkPaths([
        '/sr1/spatial/tissue_positions_list.csv',
        '/sr1/spatial/scalefactors_json.json',
        '/sr1/filtered_feature_bc_matrix.h5',
        '/sr1/spatial/tissue_lowres_image.png',
      ]),
    })

    expect(detection).toMatchObject({
      platform: 'visium',
      files: {
        tissuePositions: 'spatial/tissue_positions_list.csv',
        lowresImage: 'spatial/tissue_lowres_image.png',
      },
    })
    expect(detection.platform === 'visium' ? detection.files.hiresImage : null).toBe(
      undefined,
    )
  })

  it('detects the MEX filtered matrix when the folder has no .h5', async () => {
    const fetcher = fetcherForOkPaths([
      '/mex/spatial/tissue_positions.csv',
      '/mex/spatial/scalefactors_json.json',
      '/mex/filtered_feature_bc_matrix/matrix.mtx.gz',
      '/mex/filtered_feature_bc_matrix/barcodes.tsv.gz',
      '/mex/filtered_feature_bc_matrix/features.tsv.gz',
    ])

    await expect(
      detectSpatialDataset('https://example.test/mex/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'visium',
      files: {
        filteredMatrix: 'filtered_feature_bc_matrix/matrix.mtx.gz',
        filteredMatrixMex: {
          barcodes: 'filtered_feature_bc_matrix/barcodes.tsv.gz',
          features: 'filtered_feature_bc_matrix/features.tsv.gz',
        },
      },
    })

    // Folders without the other Visium files make no MEX requests.
    const other = fetcherForOkPaths([])
    await detectSpatialDataset('https://example.test/other/', { fetcher: other })
    expect(
      vi.mocked(other).mock.calls.some(([url]) => String(url).includes('.mtx')),
    ).toBe(false)
  })

  it('does not detect standard Visium without the filtered matrix', async () => {
    await expect(
      detectSpatialDataset('https://example.test/partial', {
        fetcher: fetcherForOkPaths([
          '/partial/spatial/tissue_positions.csv',
          '/partial/spatial/scalefactors_json.json',
        ]),
      }),
    ).resolves.toMatchObject({ platform: 'unknown' })
  })

  it('returns unknown when neither Xenium nor Visium HD probes match', async () => {
    const detection = await detectSpatialDataset('https://example.test/other/', {
      fetcher: fetcherForOkPaths([]),
    })

    expect(detection.platform).toBe('unknown')
    expect(detection.checked.length).toBeGreaterThan(1)
  })

  it('detects a direct H5AD file URL without directory-style probes', async () => {
    const fetcher = fetcherForOkPaths(['/spatial/sample.h5ad'])

    await expect(
      detectSpatialDataset('https://example.test/spatial/sample.h5ad', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'h5ad',
      baseUrl: 'https://example.test/spatial/sample.h5ad',
      h5adUrl: 'https://example.test/spatial/sample.h5ad',
    })

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/spatial/sample.h5ad',
      expect.objectContaining({ method: 'HEAD' }),
    )
  })

  it("keeps a direct H5AD file's size from detection's HEAD for its read (R4 lead 3)", async () => {
    const url = 'https://example.test/spatial/sized.h5ad'
    const fetcher = vi.fn(
      async () => new Response(null, { headers: { 'Content-Length': '123456' } }),
    ) as unknown as typeof fetch

    const detection = await detectSpatialDataset(url, { fetcher })

    expect(detection).toMatchObject({ platform: 'h5ad', byteLength: 123456 })
    try {
      const dataset = await cachedSpatialDataset(url, { detection })
      expect(
        (dataset as unknown as { options: { byteLength?: number } }).options.byteLength,
      ).toBe(123456)
    } finally {
      dropDatasets(url)
    }
  })

  it.each([
    ['OME-TIFF', 'https://example.test/images/sample.ome.tif'],
    ['OME-TIFF long extension', 'https://example.test/images/sample.ome.tiff?token=1'],
    ['TIFF', 'https://example.test/images/sample.tif'],
    ['TIFF long extension', 'https://example.test/images/sample.tiff#view'],
    ['NDPI', 'https://example.test/images/sample.ndpi'],
    ['QPTIFF', 'https://example.test/images/Scan1.er.qptiff'],
    ['SVS', 'https://example.test/images/CMU-1.svs'],
    ['ND2', 'https://example.test/images/ecoli_MC1.nd2'],
    ['Zenodo ND2', 'https://zenodo.org/api/records/1/files/safranine.nd2/content'],
    ['CZI', 'https://example.test/3D/Zeiss/Image%204_Stitch.czi'],
    ['Zenodo CZI', 'https://zenodo.org/api/records/1/files/stack.czi/content'],
    ['LIF', 'https://example.test/leica/Experiment%20001.lif'],
    ['Zenodo LIF', 'https://zenodo.org/api/records/1/files/project.lif/content'],
    ['PNG', 'https://example.test/spatial/tissue_hires_image.png'],
    ['JPEG', 'https://example.test/images/HE%20section.JPG?download=1'],
    ['Zenodo JPEG', 'https://zenodo.org/api/records/1/files/section.jpeg/content'],
    ['BigDataViewer XML', 'https://example.test/images/dataset.xml'],
    [
      'Zenodo BigDataViewer XML',
      'https://zenodo.org/api/records/1/files/elephant-demo.xml/content',
    ],
    ['Zenodo SVS', 'https://zenodo.org/api/records/1/files/CMU-1.svs/content'],
    ['Zenodo NDPI', 'https://zenodo.org/api/records/1/files/CMU-1.ndpi/content'],
    ['Zenodo OME-TIFF', 'https://zenodo.org/api/records/1/files/a.ome.tiff/content'],
    ['Zenodo TIFF', 'https://zenodo.org/api/records/1/files/a.tif/content'],
  ])(
    'detects a direct %s image URL without directory-style probes',
    async (_name, url) => {
      const fetcher = fetcherForOkPaths([new URL(url).pathname])

      await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
        platform: 'image',
        baseUrl: url,
        imageUrl: url,
      })

      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(fetcher).toHaveBeenCalledWith(
        url,
        expect.objectContaining({ method: 'HEAD' }),
      )
    },
  )

  it.each([
    ['qptiff', 'https://example.test/images/Scan1.er.qptiff'],
    ['svs', 'https://example.test/images/CMU-1.svs'],
    ['nd2', 'https://example.test/images/ecoli_MC1.nd2#p=3'],
    ['nd2', 'https://zenodo.org/api/records/1/files/run.nd2/content'],
    ['czi', 'https://example.test/3D/Zeiss/Image%204_Stitch.czi#z=96'],
    ['czi', 'https://zenodo.org/api/records/1/files/stack.czi/content'],
    ['lif', 'https://example.test/leica/Experiment%20001.lif#image=2&z=4'],
    ['lif', 'https://zenodo.org/api/records/1/files/project.lif/content'],
    ['png', 'https://example.test/spatial/tissue_lowres_image.png'],
    ['png', 'https://zenodo.org/api/records/1/files/mask.PNG/content'],
    ['jpeg', 'https://example.test/images/section.jpg'],
    ['jpeg', 'https://example.test/images/section.jfif#view'],
    ['bdv', 'https://example.test/images/dataset.xml#image=1'],
    ['svs', 'https://zenodo.org/api/records/1/files/CMU-1.svs/content'],
    ['ndpi', 'https://zenodo.org/api/records/1/files/CMU-1.ndpi/content'],
    ['qptiff', 'https://zenodo.org/api/records/1/files/Scan1.qptiff/content'],
    ['tiff', 'https://zenodo.org/api/records/1/files/a.ome.tif/content'],
  ])('labels a %s URL with its image kind', async (imageKind, url) => {
    const fetcher = fetcherForOkPaths([new URL(url).pathname])

    await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
      platform: 'image',
      imageKind,
    })
  })

  it('opens an .h5 that is a BigDataViewer HDF5 file as an image, and others as before', async () => {
    const fetcher = bdvFixtureFetcher({ 'tiny.xml': null })

    try {
      await expect(
        detectSpatialDataset('https://example.org/bdv/tiny.h5', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'image',
        imageKind: 'bdv',
        imageUrl: 'https://example.org/bdv/tiny.h5',
      })

      // Any other HDF5 file (a 10x feature-barcode matrix) is probed as a
      // folder, as before.
      const other = await detectSpatialDataset(
        'https://example.org/bdv/paged-fixed-array.h5',
        { fetcher },
      )

      expect(other.platform).toBe('unknown')
      expect(fetcher.requests.map((request) => request.url)).toContain(
        'https://example.org/bdv/paged-fixed-array.h5/experiment.xenium',
      )
    } finally {
      clearOpenBdvDatasets()
    }
  })

  it('classifies only direct image extensions as image-only URLs', () => {
    expect(isImageOnlyUrl('https://example.test/sample.ome.tif')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.ome.tiff?token=1')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.tif')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.tiff#view')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.ndpi')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.qptiff')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.svs')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.nd2')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.nd2#c=1')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.czi')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.czi#z=4')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.lif')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.lif#image=3')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.png')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.jpg?token=1')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.jpeg')).toBe(true)
    // GEO's gzipped Visium images are read by the Visium reader.
    expect(isImageOnlyUrl('https://example.test/tissue_hires_image.png.gz')).toBe(false)
    expect(isImageOnlyUrl('https://zenodo.org/api/records/1/files/a.nd2/content')).toBe(
      true,
    )
    expect(isImageOnlyUrl('https://zenodo.org/api/records/1/files/a.csv/content')).toBe(
      false,
    )
    expect(isImageOnlyUrl('https://example.test/dataset.xml')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/image.ome.xml')).toBe(false)
    // Only its contents tell a BigDataViewer .h5 from a 10x matrix.
    expect(isImageOnlyUrl('https://example.test/filtered_feature_bc_matrix.h5')).toBe(
      false,
    )
    expect(isImageOnlyUrl('https://example.test/sample.ome.zarr')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.zarr?token=1')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample/zarr.json')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample/.zattrs')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.zarr/images/he')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.zarr/0')).toBe(true)
    expect(isImageOnlyUrl('https://example.test/sample.tif/metadata.json')).toBe(false)
    expect(isImageOnlyUrl('https://example.test/sample.h5ad')).toBe(false)
  })

  it.each([
    [
      'OME-Zarr directory',
      'https://example.test/images/sample.ome.zarr/',
      '/images/sample.ome.zarr/zarr.json',
    ],
    [
      'Zarr directory',
      'https://example.test/images/sample.zarr',
      '/images/sample.zarr/.zattrs',
    ],
    [
      'OME-Zarr v3 metadata URL',
      'https://example.test/images/sample/zarr.json',
      '/images/sample/zarr.json',
    ],
    [
      'OME-Zarr v2 metadata URL',
      'https://example.test/images/sample/.zattrs',
      '/images/sample/.zattrs',
    ],
  ])('detects a direct %s image source', async (_name, url, okPath) => {
    const fetcher = fetcherForOkPaths([okPath])

    await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
      platform: 'image',
      baseUrl: url.replace(/\/+$/, ''),
      imageUrl: url.replace(/\/+$/, ''),
      imageKind: 'ome-zarr',
    })

    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining(okPath),
      expect.objectContaining({ method: 'HEAD' }),
    )
  })

  it('asks again for the file a link names when its host refuses the connection', async () => {
    const url = 'https://example.test/images/stack.nd2'
    const requests: string[] = []
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init?.method ?? 'GET')

      // The HEAD and the GET sent in its place are refused; the retry answers.
      if (requests.length <= 2) {
        throw new TypeError('Failed to fetch')
      }

      return new Response(null, { headers: { 'Content-Length': '1024' } })
    }) as unknown as typeof fetch
    const restore = configureFetchRetry({ retryDelayMs: () => 0 })

    try {
      await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
        platform: 'image',
        imageUrl: url,
        imageKind: 'nd2',
      })
      expect(requests).toEqual(['HEAD', 'GET', 'HEAD'])
    } finally {
      restore()
      clearHostResponses()
    }
  })

  it('detects OME-Zarr metadata from a plain directory URL after Xenium probing', async () => {
    const fetcher = fetcherForOkPaths(['/images/plain/zarr.json'])

    await expect(
      detectSpatialDataset('https://example.test/images/plain/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'image',
      baseUrl: 'https://example.test/images/plain',
      imageUrl: 'https://example.test/images/plain/zarr.json',
      imageKind: 'ome-zarr',
    })

    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/images/plain/experiment.xenium',
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/images/plain/zarr.json',
      expect.objectContaining({ method: 'HEAD' }),
    )
  })

  it('detects a SpatialData store from root attributes on a .zarr URL', async () => {
    const fetcher = fetcherForJsonPaths({
      '/stores/sample.sdata.zarr/.zattrs': { spatialdata_attrs: { version: '0.1' } },
    })

    await expect(
      detectSpatialDataset('https://example.test/stores/sample.sdata.zarr/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      baseUrl: 'https://example.test/stores/sample.sdata.zarr',
      spatialDataUrl: 'https://example.test/stores/sample.sdata.zarr',
    })
  })

  it('detects a Zarr v3 SpatialData store from a plain directory URL', async () => {
    const fetcher = fetcherForJsonPaths({
      '/stores/sample.sdata/zarr.json': {
        zarr_format: 3,
        node_type: 'group',
        attributes: { spatialdata_attrs: { version: '0.2' } },
      },
    })

    await expect(
      detectSpatialDataset('https://example.test/stores/sample.sdata', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      spatialDataUrl: 'https://example.test/stores/sample.sdata',
    })
  })

  // Early spatialdata wrote only a `.zgroup` at the root, as in
  // webatlasdata1.cog.sanger.ac.uk/SE_ISS/mouse.sdata.
  const legacySpatialDataMetadata = {
    zarr_consolidated_format: 1,
    metadata: {
      '.zgroup': { zarr_format: 2 },
      'images/.zgroup': { zarr_format: 2 },
      'labels/.zgroup': { zarr_format: 2 },
      'tables/.zgroup': { zarr_format: 2 },
      'tables/table/.zattrs': {
        'encoding-type': 'anndata',
        'spatialdata-encoding-type': 'ngff:regions_table',
        region: 'cell_labels',
      },
    },
  }

  it('detects a SpatialData store without root attributes by its consolidated metadata, after every other platform', async () => {
    const fetcher = fetcherForJsonPaths({
      '/SE_ISS/mouse.sdata/.zgroup': { zarr_format: 2 },
      '/SE_ISS/mouse.sdata/zmetadata': legacySpatialDataMetadata,
    })
    const url = 'https://example.test/SE_ISS/mouse.sdata'

    await expect(detectSpatialDataset(`${url}/`, { fetcher })).resolves.toMatchObject({
      platform: 'spatialdata',
      baseUrl: url,
      spatialDataUrl: url,
      checked: expect.arrayContaining([
        {
          path: 'zmetadata (SpatialData images, labels, tables)',
          url: `${url}/zmetadata`,
          ok: true,
          status: 200,
        },
      ]),
    })
    const requested = vi
      .mocked(fetcher)
      .mock.calls.map(([input]) => new URL(String(input)).pathname)
    // Looked for last, after an AnnData obs dataframe.
    expect(new Set(requested.slice(-3))).toEqual(
      new Set([
        '/SE_ISS/mouse.sdata/obs/.zattrs',
        '/SE_ISS/mouse.sdata/zmetadata',
        '/SE_ISS/mouse.sdata/.zmetadata',
      ]),
    )
  })

  it('detects a SpatialData store without root attributes on a .zarr URL', async () => {
    const fetcher = fetcherForJsonPaths({
      '/stores/old.zarr/.zmetadata': legacySpatialDataMetadata,
    })

    await expect(
      detectSpatialDataset('https://example.test/stores/old.zarr', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      spatialDataUrl: 'https://example.test/stores/old.zarr',
      checked: expect.arrayContaining([
        expect.objectContaining({
          path: '.zmetadata (SpatialData images, labels, tables)',
          ok: true,
        }),
      ]),
    })
    // Found by the Zarr probes, so no other platform was looked for.
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringContaining('spatial/tissue_positions'),
      expect.anything(),
    )
  })

  it('does not take consolidated metadata without SpatialData element groups for SpatialData', async () => {
    const fetcher = fetcherForJsonPaths({
      '/stores/plain/zmetadata': {
        zarr_consolidated_format: 1,
        metadata: { '.zgroup': { zarr_format: 2 }, 'data/.zgroup': { zarr_format: 2 } },
      },
      '/stores/image/zmetadata': {
        zarr_consolidated_format: 1,
        metadata: {
          '.zattrs': { multiscales: [{ datasets: [{ path: '0' }] }] },
          'labels/.zgroup': { zarr_format: 2 },
        },
      },
    })

    for (const url of [
      'https://example.test/stores/plain',
      'https://example.test/stores/image',
    ]) {
      await expect(detectSpatialDataset(url, { fetcher })).resolves.toMatchObject({
        platform: 'unknown',
      })
    }
  })

  it('keeps SpatialData image elements on the OME-Zarr image path', async () => {
    const fetcher = fetcherForJsonPaths({
      '/stores/sample.zarr/images/he/.zattrs': {
        spatialdata_attrs: { version: '0.1' },
        multiscales: [{ datasets: [{ path: '0' }] }],
      },
    })

    await expect(
      detectSpatialDataset('https://example.test/stores/sample.zarr/images/he', {
        fetcher,
      }),
    ).resolves.toMatchObject({
      platform: 'image',
      imageUrl: 'https://example.test/stores/sample.zarr/images/he',
      imageKind: 'ome-zarr',
    })
    // Inside a .zarr store, so not probed as a Xenium folder.
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringContaining('experiment.xenium'),
      expect.anything(),
    )
  })

  it('detects an AnnData table inside a SpatialData store', async () => {
    const fetcher = fetcherForJsonPaths({
      '/stores/sample.zarr/tables/table/.zattrs': {
        'encoding-type': 'anndata',
        'encoding-version': '0.1.0',
      },
    })

    await expect(
      detectSpatialDataset('https://example.test/stores/sample.zarr/tables/table', {
        fetcher,
      }),
    ).resolves.toMatchObject({
      platform: 'h5ad',
      h5adUrl: 'https://example.test/stores/sample.zarr/tables/table',
      source: 'zarr',
    })
  })

  it('creates a SpatialData dataset for SpatialData stores', async () => {
    const dataset = await createSpatialDataset(
      'https://example.test/stores/sample.sdata.zarr',
      {
        fetcher: fetcherForJsonPaths({
          '/stores/sample.sdata.zarr/.zattrs': { spatialdata_attrs: { version: '0.1' } },
        }),
      },
    )

    expect(dataset).toBeInstanceOf(SpatialDataDataset)
  })

  it('opens the sections of an AnnData table through one read of the file', async () => {
    const requests: string[] = []
    const file = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/sections.zarr`
    vi.stubGlobal(
      'fetch',
      annDataZarrFixtureFetcher({
        aliases: { '/sections.zarr': '/tiny.zarr' },
        requests,
      }),
    )

    try {
      await expect(detectSpatialDataset(`${file}#obs.cluster=A`)).resolves.toMatchObject({
        platform: 'h5ad',
        baseUrl: `${file}#obs.cluster=A`,
        h5adUrl: file,
        source: 'zarr',
        section: { fileUrl: file, column: 'cluster', value: 'A' },
      })

      const [first, second] = await Promise.all([
        cachedSpatialDataset(`${file}#obs.cluster=A`),
        cachedSpatialDataset(`${file}#obs.cluster=B`),
      ])

      await expect((first as AnnDataH5adDataset).cellIds()).resolves.toEqual([
        'cell-a',
        'cell-c',
        'cell-e',
      ])
      await expect((second as AnnDataH5adDataset).cellIds()).resolves.toEqual([
        'cell-b',
        'cell-d',
        'cell-f',
      ])
      // The obs index was read once, for the file's own dataset.
      expect(
        requests.filter((request) =>
          request.startsWith('/sections.zarr/obs/_index/values/'),
        ),
      ).toHaveLength(1)
    } finally {
      for (const url of [`${file}#obs.cluster=A`, `${file}#obs.cluster=B`, file]) {
        dropDatasets(url)
      }
      vi.unstubAllGlobals()
    }
  })

  it('refuses a split, or a section of a table that is not AnnData, as one dataset', async () => {
    const file = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`

    await expect(
      detectSpatialDataset(`${file}#obs.cluster`, {
        fetcher: annDataZarrFixtureFetcher(),
      }),
    ).rejects.toThrow(
      '#obs.cluster names this file split into sections by obs column "cluster": open it as a collection',
    )
    await expect(
      detectSpatialDataset('https://example.test/images/sample.ome.tif#obs.cluster=A', {
        fetcher: fetcherForOkPaths(['/images/sample.ome.tif']),
      }),
    ).rejects.toThrow('this file opens as image, which has no obs columns')
  })

  it('builds a fresh cached SpatialData instance when the selection changes', async () => {
    const url = 'https://example.test/stores/selected.zarr'
    vi.stubGlobal(
      'fetch',
      fetcherForJsonPaths({
        '/stores/selected.zarr/.zattrs': { spatialdata_attrs: { version: '0.1' } },
      }),
    )

    try {
      const first = await cachedSpatialDataset(url)
      await expect(cachedSpatialDataset(`${url}/`)).resolves.toBe(first)

      setSpatialDataSelection(url, { image: 'he', micrometersPerUnit: 0.2125 })
      expect(spatialDataSelectionFor(`${url}/`)).toEqual({
        image: 'he',
        micrometersPerUnit: 0.2125,
      })

      const second = await cachedSpatialDataset(url)
      expect(second).toBeInstanceOf(SpatialDataDataset)
      expect(second).not.toBe(first)
    } finally {
      setSpatialDataSelection(url, undefined)
      vi.unstubAllGlobals()
    }
  })

  it("opens a store in the coordinate system its collection entry names, over its manifest's", () => {
    const manifestUrl = 'https://example.test/sections/s02.json'
    const storeUrl = 'https://example.test/sections/s03.zarr'
    setDatasetManifest(
      manifestUrl,
      parseDatasetManifest(
        {
          version: 1,
          platform: 'spatialdata',
          files: { store: 's02.zarr' },
          options: { coordinateSystem: 'global', micrometersPerUnit: 0.2125 },
        },
        manifestUrl,
      ),
    )

    try {
      expect(spatialDataSelectionFor(manifestUrl)).toEqual({
        coordinateSystem: 'global',
        micrometersPerUnit: 0.2125,
      })

      registerCollectionDatasets(
        parseDatasetCollection(
          {
            version: 1,
            datasets: [
              { dataset: 's02.json', storeCoordinateSystem: 'aligned' },
              { dataset: 's03.zarr', storeCoordinateSystem: 'aligned' },
            ],
          },
          'https://example.test/sections/collection.json',
        ),
      )

      expect(spatialDataSelectionFor(manifestUrl)).toEqual({
        coordinateSystem: 'aligned',
        micrometersPerUnit: 0.2125,
      })
      expect(spatialDataSelectionFor(storeUrl)).toEqual({ coordinateSystem: 'aligned' })

      // A view chosen since replaces it whole.
      setSpatialDataSelection(storeUrl, { coordinateSystem: 'global' })
      expect(spatialDataSelectionFor(storeUrl)).toEqual({ coordinateSystem: 'global' })
    } finally {
      setSpatialDataSelection(storeUrl, undefined)
      clearCollectionDatasets()
      setDatasetManifest(manifestUrl, undefined)
    }
  })

  it("opens a load's SpatialData selection, set for the URL only once given (EXP-002)", async () => {
    const url = 'https://example.test/stores/pending.zarr'
    const selection = { coordinateSystem: 'pixels' }
    vi.stubGlobal(
      'fetch',
      fetcherForJsonPaths({
        '/stores/pending.zarr/.zattrs': { spatialdata_attrs: { version: '0.1' } },
      }),
    )

    try {
      const shown = await cachedSpatialDataset(url)
      const pending = await cachedSpatialDataset(url, { spatialDataSelection: selection })

      expect(pending).not.toBe(shown)
      await expect(cachedSpatialDataset(url)).resolves.toBe(shown)

      // Setting it keeps the instance opened for it and drops the others.
      setSpatialDataSelection(url, selection)
      await expect(cachedSpatialDataset(url)).resolves.toBe(pending)
      setSpatialDataSelection(url, undefined)
      await expect(cachedSpatialDataset(url)).resolves.not.toBe(shown)
    } finally {
      setSpatialDataSelection(url, undefined)
      vi.unstubAllGlobals()
    }
  })

  it('opens each Visium view as its own dataset of one file read (EXP-002)', async () => {
    const url = 'https://example.test/spatial/libraries.h5ad'
    const view = { libraryId: 'lib-B' }
    vi.stubGlobal('fetch', fetcherForOkPaths(['/spatial/libraries.h5ad']))

    try {
      const file = await cachedSpatialDataset(url)
      const libraryB = await cachedSpatialDataset(url, { visiumView: view })

      expect(file).toBeInstanceOf(AnnDataH5adDataset)
      expect(libraryB).not.toBe(file)
      expect(libraryB).toBe((file as AnnDataH5adDataset).visiumViewDataset(view))
      // Reads by URL alone get the view set for it.
      await expect(cachedSpatialDataset(url)).resolves.toBe(file)
      setVisiumView(url, view)
      await expect(cachedSpatialDataset(`${url}/`)).resolves.toBe(libraryB)
      await expect(cachedSpatialDataset(url, { visiumView: {} })).resolves.toBe(file)
      setVisiumView(url, undefined)
      await expect(cachedSpatialDataset(url)).resolves.toBe(file)
    } finally {
      setVisiumView(url, undefined)
      dropDatasets(url)
      vi.unstubAllGlobals()
    }
  })

  it("opens a plain .h5ad for a preview with /X sliced per request, apart from the main view's", async () => {
    const url = 'https://example.test/spatial/preview.h5ad'
    const detection = {
      platform: 'h5ad' as const,
      baseUrl: url,
      h5adUrl: url,
      checked: [],
    }
    const sliced = (dataset: unknown) =>
      (dataset as { rangeMatrixMaxBytes?: number }).rangeMatrixMaxBytes

    try {
      const main = await cachedSpatialDataset(url, { detection })
      const preview = await cachedSpatialDataset(url, { detection, boundedRead: true })

      expect(main).toBeInstanceOf(AnnDataH5adDataset)
      expect(preview).toBeInstanceOf(AnnDataH5adDataset)
      expect(preview).not.toBe(main)
      expect(sliced(main)).toBeUndefined()
      expect(sliced(preview)).toBe(0)
      // Each is kept for its own readers.
      await expect(cachedSpatialDataset(url, { detection })).resolves.toBe(main)
      await expect(
        cachedSpatialDataset(`${url}/`, { detection, boundedRead: true }),
      ).resolves.toBe(preview)

      // A store read by chunk has no /X to slice, and a section is read with
      // its file's: neither takes the option.
      const zarr = await cachedSpatialDataset('https://example.test/spatial/a.zarr', {
        detection: {
          ...detection,
          h5adUrl: 'https://example.test/spatial/a.zarr',
          baseUrl: 'https://example.test/spatial/a.zarr',
          source: 'zarr',
        },
        boundedRead: true,
      })
      expect(sliced(zarr)).toBeUndefined()
    } finally {
      dropDatasets(url)
      dropDatasets('https://example.test/spatial/a.zarr')
    }
  })

  it("opens an AnnData store for a preview without its obs columns, apart from the main view's", async () => {
    const url = 'https://example.test/spatial/skip-obs.zarr'
    const detection = {
      platform: 'h5ad' as const,
      baseUrl: url,
      h5adUrl: url,
      checked: [],
      source: 'zarr' as const,
    }
    const skips = (dataset: unknown) =>
      (dataset as { skipObsColumns?: boolean }).skipObsColumns

    try {
      const main = await cachedSpatialDataset(url, { detection })
      const preview = await cachedSpatialDataset(url, { detection, skipObsColumns: true })

      expect(preview).toBeInstanceOf(AnnDataH5adDataset)
      expect(preview).not.toBe(main)
      expect(skips(main)).toBe(false)
      expect(skips(preview)).toBe(true)
      await expect(
        cachedSpatialDataset(url, { detection, skipObsColumns: true }),
      ).resolves.toBe(preview)

      // A section is split by its file's obs columns, so it reads them.
      const section = await cachedSpatialDataset(`${url}#section`, {
        detection: {
          ...detection,
          baseUrl: `${url}#section`,
          section: { fileUrl: url, column: 'slide', value: 'S1' },
        },
        skipObsColumns: true,
      })
      expect(skips(section)).toBe(false)
    } finally {
      dropDatasets(url)
      dropDatasets(`${url}#section`)
    }
  })

  it('opens a dataset afresh once its manifest is edited', async () => {
    const url = 'https://example.test/edited/image.json'
    let image = 'first.ome.zarr'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(String(input)).pathname === '/edited/image.json'
          ? Response.json({ version: 1, platform: 'image', files: { image } })
          : new Response(null, { status: 404 }),
      ),
    )
    // The viewer detects the URL again on every load, then asks for the dataset.
    const load = async () => {
      await detectSpatialDataset(url)
      return cachedSpatialDataset(url)
    }

    try {
      const first = await load()
      expect((first as ImageOnlyDataset).imageUrl).toBe(
        'https://example.test/edited/first.ome.zarr',
      )
      await expect(load()).resolves.toBe(first)

      image = 'second.ome.zarr'
      const second = await load()
      expect(second).not.toBe(first)
      expect((second as ImageOnlyDataset).imageUrl).toBe(
        'https://example.test/edited/second.ome.zarr',
      )
      await expect(load()).resolves.toBe(second)
    } finally {
      setDatasetManifest(url, undefined)
      vi.unstubAllGlobals()
    }
  })

  it('gives an AnnData dataset the image and labels its collection entry names', async () => {
    const url = 'https://example.test/sections/a.h5ad'
    const collection = (image?: string) =>
      parseDatasetCollection(
        {
          version: 1,
          datasets: [
            image === undefined
              ? { dataset: 'a.h5ad' }
              : {
                  dataset: 'a.h5ad',
                  image,
                  labels: 'a-label.zarr',
                  labelColumn: 'cell_labels',
                  coordinates: 'image-pixels',
                },
          ],
        },
        'https://example.test/sections/collection.json',
      )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { headers: { 'content-length': '1000' } })),
    )

    try {
      const plain = await cachedSpatialDataset(url)
      expect(plain).toBeInstanceOf(AnnDataH5adDataset)
      expect((plain as AnnDataH5adDataset).attachedImage).toBeUndefined()

      registerCollectionDatasets(collection('a-raw.zarr'))
      const withImage = await cachedSpatialDataset(url)
      expect(withImage).not.toBe(plain)
      expect((withImage as AnnDataH5adDataset).attachedImage).toEqual({
        url: 'https://example.test/sections/a-raw.zarr',
        coordinates: 'image-pixels',
        labelsUrl: 'https://example.test/sections/a-label.zarr',
        labelColumn: 'cell_labels',
      })
      await expect(cachedSpatialDataset(`${url}/`)).resolves.toBe(withImage)

      // A later collection listing the dataset without an image replaces it.
      registerCollectionDatasets(collection())
      await expect(cachedSpatialDataset(url)).resolves.toBe(plain)

      // Polygon labels bring their format and units, and are a different
      // dataset.
      registerCollectionDatasets(
        parseDatasetCollection(
          {
            version: 1,
            datasets: [
              {
                dataset: 'a.h5ad',
                image: 'a-raw.zarr',
                coordinates: 'image-pixels',
                labels: 'cells',
                labelsFormat: 'parquet',
                labelsCoordinates: 'micrometers',
              },
            ],
          },
          'https://example.test/sections/collection.json',
        ),
      )
      const withPolygons = await cachedSpatialDataset(url)
      expect(withPolygons).not.toBe(plain)
      expect((withPolygons as AnnDataH5adDataset).attachedImage).toEqual({
        url: 'https://example.test/sections/a-raw.zarr',
        coordinates: 'image-pixels',
        labelsUrl: 'https://example.test/sections/cells',
        labelsFormat: 'parquet',
        labelsCoordinates: 'micrometers',
      })
    } finally {
      clearCollectionDatasets()
      vi.unstubAllGlobals()
    }
  })

  it('gives an AnnData dataset the labels alone that its entry or manifest names', async () => {
    const url = 'https://example.test/sections/labels-only.h5ad'
    const manifestUrl = 'https://example.test/sections/labels-only.json'
    const manifest = {
      version: 1,
      platform: 'h5ad',
      files: { h5ad: 'labels-only.h5ad', labels: 'a-cells.parquet' },
      options: { labelColumn: 'cell_id' },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(String(input)).pathname.endsWith('.json')
          ? Response.json(manifest)
          : new Response(null, { headers: { 'content-length': '1000' } }),
      ),
    )

    try {
      const plain = await cachedSpatialDataset(url)
      expect((plain as AnnDataH5adDataset).attachedImage).toBeUndefined()

      registerCollectionDatasets(
        parseDatasetCollection(
          {
            version: 1,
            datasets: [{ dataset: 'labels-only.h5ad', labels: 'a-cells.parquet' }],
          },
          'https://example.test/sections/collection.json',
        ),
      )
      const fromCollection = await cachedSpatialDataset(url)
      // The labels make it a different dataset from the plain table, with no
      // image to open.
      expect(fromCollection).not.toBe(plain)
      expect((fromCollection as AnnDataH5adDataset).attachedImage).toEqual({
        coordinates: 'micrometers',
        labelsUrl: 'https://example.test/sections/a-cells.parquet',
      })

      // An H5AD manifest names them the same way.
      clearCollectionDatasets()
      const fromManifest = (await cachedSpatialDataset(manifestUrl)) as AnnDataH5adDataset
      expect(fromManifest.attachedImage).toEqual({
        coordinates: 'micrometers',
        labelsUrl: 'https://example.test/sections/a-cells.parquet',
        labelColumn: 'cell_id',
      })
    } finally {
      clearCollectionDatasets()
      setDatasetManifest(manifestUrl, undefined)
      vi.unstubAllGlobals()
    }
  })

  it("gives an AnnData dataset its manifest's image unless a collection names one", async () => {
    const url = 'https://example.test/sections/a.json'
    const manifest = {
      version: 1,
      platform: 'h5ad',
      files: { h5ad: 'a.h5ad', image: 'a-raw.zarr', labels: 'a-label.zarr' },
      options: { coordinates: 'image-pixels' },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(String(input)).pathname.endsWith('.json')
          ? Response.json(manifest)
          : new Response(null, { headers: { 'content-length': '1000' } }),
      ),
    )

    try {
      const fromManifest = (await cachedSpatialDataset(url)) as AnnDataH5adDataset
      expect(fromManifest.attachedImage).toEqual({
        url: 'https://example.test/sections/a-raw.zarr',
        coordinates: 'image-pixels',
        labelsUrl: 'https://example.test/sections/a-label.zarr',
      })
      // The manifest belongs to the URL, so the same instance comes back.
      await expect(cachedSpatialDataset(url)).resolves.toBe(fromManifest)

      registerCollectionDatasets(
        parseDatasetCollection(
          { version: 1, datasets: [{ dataset: 'a.json', image: 'b.ome.tif' }] },
          'https://example.test/sections/collection.json',
        ),
      )
      const fromCollection = (await cachedSpatialDataset(url)) as AnnDataH5adDataset
      expect(fromCollection.attachedImage).toEqual({
        url: 'https://example.test/sections/b.ome.tif',
        coordinates: 'micrometers',
      })
    } finally {
      clearCollectionDatasets()
      setDatasetManifest(url, undefined)
      vi.unstubAllGlobals()
    }
  })

  it('times out direct H5AD probes that never answer', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
    ) as unknown as typeof fetch

    try {
      const detection = detectSpatialDataset('https://example.test/spatial/sample.h5ad', {
        fetcher,
      })

      await vi.advanceTimersByTimeAsync(15_000)

      await expect(detection).resolves.toMatchObject({
        platform: 'unknown',
        checked: [
          {
            ok: false,
            error: 'Request timed out after 15,000 ms.',
          },
        ],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops after the first folder stage when no request was answered (EXP-207)', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'))
          })
        }),
    ) as unknown as typeof fetch

    try {
      let settled = false
      const detection = detectSpatialDataset('https://hanging.test/run', { fetcher })
      void detection.finally(() => {
        settled = true
      })

      // The listing's 5 s, then the first stage's 15 s.
      await vi.advanceTimersByTimeAsync(20_000)

      expect(settled).toBe(true)
      const { platform, checked } = await detection
      expect(platform).toBe('unknown')
      // The listing, explorer.json, experiment.xenium and experiment.spatial.
      expect(fetcher).toHaveBeenCalledTimes(4)
      expect(datasetDetectionError(checked)).toMatchObject({ kind: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('creates an AnnData H5AD dataset for direct file URLs', async () => {
    const dataset = await createSpatialDataset(
      'https://example.test/spatial/sample.h5ad',
      {
        fetcher: fetcherForOkPaths(['/spatial/sample.h5ad']),
      },
    )

    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
  })

  it('creates an Atera dataset with manifest file locations', async () => {
    const fetcher = fetcherForJsonPaths({
      '/atera-manifest/explorer.json': {
        version: 1,
        platform: 'atera',
        files: { cells: 'segmentation/cells.zarr.zip' },
      },
    })
    const dataset = await createSpatialDataset('https://example.test/atera-manifest/', {
      fetcher,
    })

    expect(dataset).toBeInstanceOf(AteraDataset)
    await expect((dataset as AteraDataset).fileUrl('cells')).resolves.toBe(
      'https://example.test/atera-manifest/segmentation/cells.zarr.zip',
    )
  })

  it('resolves Atera files against the root of a manifest entered by URL', async () => {
    const fetcher = fetcherForJsonPaths({
      '/manifests/atera.json': {
        version: 1,
        platform: 'atera',
        root: '../runs/atera-1',
      },
    })
    const dataset = await createSpatialDataset(
      'https://example.test/manifests/atera.json',
      {
        fetcher,
      },
    )

    expect(dataset).toBeInstanceOf(AteraDataset)
    await expect((dataset as AteraDataset).fileUrl('experiment')).resolves.toBe(
      'https://example.test/runs/atera-1/experiment.spatial',
    )
    await expect((dataset as AteraDataset).fileUrl('cells')).resolves.toBe(
      'https://example.test/runs/atera-1/cells.zarr.zip',
    )
  })

  it('creates an image-only dataset for direct image URLs', async () => {
    const dataset = await createSpatialDataset(
      'https://example.test/images/sample.ome.tif',
      {
        fetcher: fetcherForOkPaths(['/images/sample.ome.tif']),
      },
    )

    expect(dataset).toBeInstanceOf(ImageOnlyDataset)
  })

  it('creates an image-only dataset for direct OME-Zarr URLs', async () => {
    const dataset = await createSpatialDataset(
      'https://example.test/images/sample.ome.zarr',
      {
        fetcher: fetcherForOkPaths(['/images/sample.ome.zarr/zarr.json']),
      },
    )

    expect(dataset).toBeInstanceOf(ImageOnlyDataset)
  })
})

describe('chosen readers', () => {
  it('opens a folder that detection routes elsewhere with the reader chosen', async () => {
    const fetcher = fetcherForOkPaths([
      '/both/explorer.json',
      '/both/experiment.xenium',
      '/both/experiment.spatial',
    ])
    const requests = () => vi.mocked(fetcher).mock.calls.map(([url]) => String(url))

    await expect(
      detectSpatialDataset('https://example.test/both/', { fetcher, reader: 'atera' }),
    ).resolves.toMatchObject({
      platform: 'atera',
      baseUrl: 'https://example.test/both',
      checked: [expect.objectContaining({ path: 'experiment.spatial', ok: true })],
    })
    // Neither the manifest nor the Xenium file is asked for.
    expect(requests()).not.toContain('https://example.test/both/explorer.json')
    expect(requests()).not.toContain('https://example.test/both/experiment.xenium')
  })

  it("leaves the address unknown, with the reader's probes, without its files", async () => {
    const fetcher = fetcherForOkPaths(['/run/experiment.xenium'])
    const detection = await detectSpatialDataset('https://example.test/run', {
      fetcher,
      reader: 'visium',
    })

    expect(detection.platform).toBe('unknown')
    expect(detection.checked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'spatial/scalefactors_json.json', ok: false }),
      ]),
    )
    expect(detection.checked.map((probe) => probe.path)).not.toContain(
      'experiment.xenium',
    )
  })

  it('opens a file whose name hides its format as the reader chosen', async () => {
    const fetcher = fetcherForOkPaths(['/records/7/content'])
    const url = 'https://example.test/records/7/content'

    await expect(
      detectSpatialDataset(url, { fetcher, reader: 'h5ad' }),
    ).resolves.toMatchObject({ platform: 'h5ad', h5adUrl: url })
    await expect(
      detectSpatialDataset(url, { fetcher, reader: 'image' }),
    ).resolves.toMatchObject({ platform: 'image', imageUrl: url, imageKind: 'tiff' })
  })

  it('opens a Zarr group as AnnData or as an image whatever its root says', async () => {
    const fetcher = fetcherForOkPaths(['/stores/table/.zgroup', '/stores/plain/.zattrs'])

    await expect(
      detectSpatialDataset('https://example.test/stores/table', {
        fetcher,
        reader: 'h5ad',
      }),
    ).resolves.toMatchObject({
      platform: 'h5ad',
      h5adUrl: 'https://example.test/stores/table',
      source: 'zarr',
    })
    // An OME-Zarr image opens by a URL that names Zarr.
    await expect(
      detectSpatialDataset('https://example.test/stores/plain', {
        fetcher,
        reader: 'image',
      }),
    ).resolves.toMatchObject({
      platform: 'image',
      imageUrl: 'https://example.test/stores/plain/.zattrs',
      imageKind: 'ome-zarr',
    })
  })

  it('refuses a manifest address, and a zip for the Xenium reader, unread', async () => {
    const fetcher = fetcherForOkPaths([])

    await expect(
      detectSpatialDataset('https://example.test/run-7.json', {
        fetcher,
        reader: 'xenium',
      }),
    ).rejects.toMatchObject({ name: 'DatasetReaderError' })
    await expect(
      detectSpatialDataset('https://example.test/run-7.zip', {
        fetcher,
        reader: 'xenium',
      }),
    ).rejects.toMatchObject({ name: 'UnsupportedZipError' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not reuse a dataset another reader opened for the address', async () => {
    const url = 'https://example.test/records/8/content'
    const fetcher = fetcherForOkPaths(['/records/8/content'])

    try {
      const asImage = await detectSpatialDataset(url, { fetcher, reader: 'image' })
      await expect(
        cachedSpatialDataset(url, { detection: asImage }),
      ).resolves.toBeInstanceOf(ImageOnlyDataset)

      const asTable = await detectSpatialDataset(url, { fetcher, reader: 'h5ad' })
      await expect(
        cachedSpatialDataset(url, { detection: asTable }),
      ).resolves.toBeInstanceOf(AnnDataH5adDataset)
    } finally {
      dropDatasets(url)
    }
  })
})

describe('dataset manifests', () => {
  it('detects a folder manifest and resolves relocated files through it', async () => {
    const baseUrl = 'https://example.test/manifest-xenium'
    const fetcher = fetcherForResponses({
      '/manifest-xenium/explorer.json': () =>
        Response.json({
          version: 1,
          platform: 'xenium',
          name: 'Renamed run',
          files: {
            cells: 'tables/cells_v2.parquet',
            cellFeatureMatrix: 'https://cdn.example.test/matrix.zarr.zip',
          },
        }),
    })

    try {
      const detection = await detectSpatialDataset(`${baseUrl}/`, { fetcher })

      expect(detection).toMatchObject({
        platform: 'xenium',
        baseUrl,
        manifest: { name: 'Renamed run', rootUrl: baseUrl },
      })
      expect(datasetFileUrlFor(baseUrl, 'cells')).toBe(
        `${baseUrl}/tables/cells_v2.parquet`,
      )
      expect(datasetFileLabelFor(baseUrl, 'cells')).toBe('tables/cells_v2.parquet')
      expect(datasetFileUrlFor(baseUrl, 'cellFeatureMatrix')).toBe(
        'https://cdn.example.test/matrix.zarr.zip',
      )
      // Files the manifest leaves out keep their standard names.
      expect(datasetFileUrlFor(baseUrl, 'transcripts')).toBe(
        `${baseUrl}/transcripts.parquet`,
      )
      expect(datasetFileLabelFor(baseUrl, 'transcripts')).toBe('transcripts.parquet')
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('loads a manifest URL and resolves paths against its folder or root', async () => {
    const manifestUrl = 'https://example.test/manifests/run-7.json'
    const fetcher = fetcherForResponses({
      '/manifests/run-7.json': () =>
        Response.json({
          version: 1,
          platform: 'xenium',
          root: '../outputs/run-7',
        }),
    })

    try {
      await expect(detectSpatialDataset(manifestUrl, { fetcher })).resolves.toMatchObject(
        {
          platform: 'xenium',
          baseUrl: manifestUrl,
        },
      )
      expect(datasetFileUrlFor(manifestUrl, 'cells')).toBe(
        'https://example.test/outputs/run-7/cells.parquet',
      )
      expect(datasetFileUrl(manifestUrl, 'morphology_focus/ch0000.ome.tif')).toBe(
        'https://example.test/outputs/run-7/morphology_focus/ch0000.ome.tif',
      )
      // The manifest, then the root folder's index page.
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(fetcher).toHaveBeenLastCalledWith(
        'https://example.test/outputs/run-7/',
        expect.objectContaining({ cache: 'no-cache' }),
      )
    } finally {
      setDatasetManifest(manifestUrl, undefined)
    }
  })

  it('points H5AD, image, and SpatialData sources at the manifest file', async () => {
    const fetcher = fetcherForResponses({
      '/m/h5ad.json': () =>
        Response.json({ version: 1, platform: 'h5ad', files: { h5ad: 'data/x.h5ad' } }),
      '/m/data/x.h5ad': () => new Response(null, { status: 200 }),
      '/m/image.json': () =>
        Response.json({ version: 1, platform: 'image', files: { image: 'he.ome.zarr' } }),
      '/m/sdata.json': () =>
        Response.json({
          version: 1,
          platform: 'spatialdata',
          files: { store: 'stores/sample.zarr/' },
          options: { coordinateSystem: 'aligned', micrometersPerUnit: 0.5 },
        }),
    })
    const urls = [
      'https://example.test/m/h5ad.json',
      'https://example.test/m/image.json',
      'https://example.test/m/sdata.json',
    ]

    try {
      await expect(
        detectSpatialDataset(urls[0] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'h5ad',
        h5adUrl: 'https://example.test/m/data/x.h5ad',
      })
      await expect(
        detectSpatialDataset(urls[1] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'image',
        imageUrl: 'https://example.test/m/he.ome.zarr',
        imageKind: 'ome-zarr',
      })
      await expect(
        detectSpatialDataset(urls[2] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'spatialdata',
        spatialDataUrl: 'https://example.test/m/stores/sample.zarr',
      })
      // The manifest's options are the starting selection until the viewer
      // sets one, which replaces them.
      expect(spatialDataSelectionFor(urls[2] ?? '')).toEqual({
        coordinateSystem: 'aligned',
        micrometersPerUnit: 0.5,
      })
      setSpatialDataSelection(urls[2] ?? '', { coordinateSystem: 'global' })
      expect(spatialDataSelectionFor(urls[2] ?? '')).toEqual({
        coordinateSystem: 'global',
      })
    } finally {
      setSpatialDataSelection(urls[2] ?? '', undefined)

      for (const url of urls) {
        setDatasetManifest(url, undefined)
      }
    }
  })

  it('reads AnnData Zarr stores named by an H5AD manifest', async () => {
    const fetcher = fetcherForResponses({
      '/m/anndata.json': () =>
        Response.json({
          version: 1,
          platform: 'h5ad',
          files: { h5ad: 'sections/a-anndata.zarr' },
        }),
      '/m/sections/a-anndata.zarr/.zattrs': () =>
        Response.json({ 'encoding-type': 'anndata', 'encoding-version': '0.1.0' }),
      '/m/sdata-as-h5ad.json': () =>
        Response.json({ version: 1, platform: 'h5ad', files: { h5ad: 'sample.zarr' } }),
      '/m/sample.zarr/.zattrs': () =>
        Response.json({ spatialdata_attrs: { version: '0.1' } }),
      '/m/image-as-h5ad.json': () =>
        Response.json({ version: 1, platform: 'h5ad', files: { h5ad: 'raw.zarr' } }),
      '/m/raw.zarr/.zattrs': () => Response.json({ 'bioformats2raw.layout': 3 }),
    })
    const urls = [
      'https://example.test/m/anndata.json',
      'https://example.test/m/sdata-as-h5ad.json',
      'https://example.test/m/image-as-h5ad.json',
    ]

    try {
      await expect(
        detectSpatialDataset(urls[0] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'h5ad',
        baseUrl: 'https://example.test/m/anndata.json',
        h5adUrl: 'https://example.test/m/sections/a-anndata.zarr',
        source: 'zarr',
      })
      await expect(detectSpatialDataset(urls[1] ?? '', { fetcher })).rejects.toThrow(
        'sdata-as-h5ad.json: "files.h5ad" (https://example.test/m/sample.zarr) is a SpatialData store; use platform "spatialdata".',
      )
      await expect(detectSpatialDataset(urls[2] ?? '', { fetcher })).rejects.toThrow(
        'image-as-h5ad.json: "files.h5ad" (https://example.test/m/raw.zarr) is a Zarr store without AnnData at its root.',
      )
    } finally {
      for (const url of urls) {
        setDatasetManifest(url, undefined)
      }
    }
  })

  it('resolves the manifest of a folder opened by an S3 address inside its bucket', async () => {
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const folder = resolveS3Address('s3://bucket/runs/a/', {
      endpoint: 'https://s3.example.test',
    })
    const fetcher = byteRangeFetcher(
      new Map([
        [
          'https://s3.example.test/bucket/runs/a/explorer.json',
          json({ version: 1, platform: 'h5ad', files: { h5ad: '../../../x 1.h5ad' } }),
        ],
        [
          'https://s3.example.test/bucket/x%201.h5ad',
          new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]),
        ],
      ]),
    )

    try {
      // Path style: `..` stops at the bucket, where the endpoint's root
      // would be another bucket's.
      await expect(detectSpatialDataset(folder.url, { fetcher })).resolves.toMatchObject({
        platform: 'h5ad',
        h5adUrl: 'https://s3.example.test/bucket/x%201.h5ad',
      })
      expect(displayAddress('https://s3.example.test/bucket/x%201.h5ad')).toBe(
        's3://bucket/x 1.h5ad',
      )
    } finally {
      setDatasetManifest(folder.url.replace(/\/+$/, ''), undefined)
      forgetS3Sources()
    }
  })

  it('requests nothing for an S3 address it was given unread, and says why', async () => {
    const fetcher = fetcherForOkPaths([])

    await expect(
      detectSpatialDataset('s3://bucket/a/../b.h5ad', { fetcher }),
    ).rejects.toMatchObject({
      name: 'S3AddressError',
      message: expect.stringMatching(/would resolve to another key/) as unknown as string,
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads zipped and pre-0.8 AnnData Zarr stores named by an H5AD manifest', async () => {
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const manifest = (h5ad: string) =>
      json({ version: 1, platform: 'h5ad', files: { h5ad } })
    const fetcher = byteRangeFetcher(
      new Map([
        ['https://example.test/m/zipped.json', manifest('a.zarr.zip')],
        [
          'https://example.test/m/a.zarr.zip',
          zipArchive([
            { name: 'a.zarr/.zattrs', data: json({ 'encoding-type': 'anndata' }) },
          ]),
        ],
        ['https://example.test/m/legacy.json', manifest('sections/legacy')],
        [
          'https://example.test/m/sections/legacy/obs/.zattrs',
          json({ 'encoding-type': 'dataframe', _index: 'index' }),
        ],
        ['https://example.test/m/sdata-zip.json', manifest('s.zip')],
        [
          'https://example.test/m/s.zip',
          zipArchive([
            {
              name: 's.zarr/.zattrs',
              data: json({ spatialdata_attrs: { version: '0.1' } }),
            },
          ]),
        ],
      ]),
    )
    const urls = [
      'https://example.test/m/zipped.json',
      'https://example.test/m/legacy.json',
      'https://example.test/m/sdata-zip.json',
    ]

    try {
      await expect(
        detectSpatialDataset(urls[0] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'h5ad',
        h5adUrl: 'https://example.test/m/a.zarr.zip',
        source: 'zarr',
      })
      await expect(
        detectSpatialDataset(urls[1] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'h5ad',
        h5adUrl: 'https://example.test/m/sections/legacy',
        source: 'zarr',
      })
      await expect(detectSpatialDataset(urls[2] ?? '', { fetcher })).rejects.toThrow(
        'sdata-zip.json: "files.h5ad" (https://example.test/m/s.zip) holds SpatialData, not AnnData.',
      )
    } finally {
      for (const url of urls) {
        setDatasetManifest(url, undefined)
      }
    }
  })

  it('reports an unreadable H5AD file named by the manifest', async () => {
    const url = 'https://example.test/m/missing-h5ad.json'
    const fetcher = fetcherForResponses({
      '/m/missing-h5ad.json': () =>
        Response.json({ version: 1, platform: 'h5ad', files: { h5ad: 'gone.h5ad' } }),
    })

    await expect(detectSpatialDataset(url, { fetcher })).rejects.toThrow(
      'missing-h5ad.json: "files.h5ad" (https://example.test/m/gone.h5ad) is not readable (HTTP 404).',
    )
  })

  it('rejects an entered manifest URL that is missing or invalid', async () => {
    const fetcher = fetcherForResponses({
      '/m/broken.json': () => new Response('{ "version": 1, ', { status: 200 }),
      '/m/typo.json': () =>
        Response.json({ version: 1, platform: 'xenium', files: { cell: 'c.parquet' } }),
    })

    await expect(
      detectSpatialDataset('https://example.test/m/absent.json', { fetcher }),
    ).rejects.toThrow('absent.json: could not be read (HTTP 404).')
    await expect(
      detectSpatialDataset('https://example.test/m/broken.json', { fetcher }),
    ).rejects.toThrow('broken.json: is not valid JSON.')
    await expect(
      detectSpatialDataset('https://example.test/m/typo.json', { fetcher }),
    ).rejects.toBeInstanceOf(DatasetManifestError)
  })

  it('ignores probed documents that are not manifests', async () => {
    const fetcher = fetcherForResponses({
      '/spa/explorer.json': () =>
        new Response('<!doctype html><title>App</title>', { status: 200 }),
      '/spa/experiment.xenium': () => new Response(null, { status: 200 }),
      '/empty/explorer.json': () => Response.json({}),
      '/empty/experiment.xenium': () => new Response(null, { status: 200 }),
    })

    await expect(
      detectSpatialDataset('https://example.test/spa', { fetcher }),
    ).resolves.toMatchObject({ platform: 'xenium' })
    await expect(
      detectSpatialDataset('https://example.test/empty', { fetcher }),
    ).resolves.toMatchObject({ platform: 'xenium' })
  })

  it('reports an invalid probed manifest instead of ignoring it', async () => {
    const baseUrl = 'https://example.test/invalid-folder'
    setDatasetManifest(baseUrl, {
      platform: 'xenium',
      url: `${baseUrl}/explorer.json`,
      rootUrl: 'https://example.test/stale',
      files: {},
    })
    const fetcher = fetcherForResponses({
      '/invalid-folder/explorer.json': () =>
        Response.json({ version: 1, platform: 'xenium', defaults: { opacity: 1 } }),
      '/invalid-folder/experiment.xenium': () => new Response(null, { status: 200 }),
    })

    await expect(detectSpatialDataset(baseUrl, { fetcher })).rejects.toThrow(
      'unknown field "defaults.opacity"',
    )
    expect(datasetManifestFor(baseUrl)).toBeUndefined()
  })

  it('reads a manifest path where detection probes it (EXP-213)', () => {
    const url = 'https://example.test/data/explorer.json'
    const path = '/data/spatial/tissue_positions.csv'
    const manifest = parseDatasetManifest(
      { version: 1, platform: 'visium', files: { tissuePositions: path } },
      url,
    )
    setDatasetManifest(url, manifest)

    try {
      // A leading "/" starts from the host, as detection resolves it.
      expect(datasetFileUrl(url, path)).toBe(resolveManifestPath(manifest.rootUrl, path))
      expect(datasetFileUrl(url, path)).toBe(
        'https://example.test/data/spatial/tissue_positions.csv',
      )
      expect(datasetFileUrl(url, 'spatial/scalefactors_json.json')).toBe(
        'https://example.test/data/spatial/scalefactors_json.json',
      )
    } finally {
      setDatasetManifest(url, undefined)
    }
  })

  it('drops a manifest registered by an earlier detection once it is gone', async () => {
    const baseUrl = 'https://example.test/removed-manifest'
    setDatasetManifest(baseUrl, {
      platform: 'xenium',
      url: `${baseUrl}/explorer.json`,
      rootUrl: 'https://example.test/elsewhere',
      files: {},
    })

    await expect(
      detectSpatialDataset(baseUrl, {
        fetcher: fetcherForOkPaths(['/removed-manifest/experiment.xenium']),
      }),
    ).resolves.toMatchObject({ platform: 'xenium' })
    expect(datasetManifestFor(baseUrl)).toBeUndefined()
    expect(datasetFileUrlFor(baseUrl, 'cells')).toBe(`${baseUrl}/cells.parquet`)
  })

  it('keeps the manifest when a later read of it gets no answer (EXP-205)', async () => {
    const baseUrl = 'https://example.test/flaky-manifest'
    const manifest = {
      version: 1,
      platform: 'xenium',
      files: { cells: 'tables/cells_resegmented.parquet' },
    }
    let manifestAnswer: () => Response = () => Response.json(manifest)
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input))

      if (pathname === '/flaky-manifest/explorer.json') return manifestAnswer()
      return new Response(null, {
        status:
          pathname === '/flaky-manifest/tables/cells_resegmented.parquet' ? 200 : 404,
      })
    }) as unknown as typeof fetch
    const relocated = `${baseUrl}/tables/cells_resegmented.parquet`

    try {
      await detectSpatialDataset(baseUrl, { fetcher })
      expect(datasetFileUrlFor(baseUrl, 'cells')).toBe(relocated)

      for (const unanswered of [
        () => {
          throw new TypeError('Failed to fetch')
        },
        () => new Response(null, { status: 503 }),
      ]) {
        manifestAnswer = unanswered
        await expect(detectSpatialDataset(baseUrl, { fetcher })).resolves.toMatchObject({
          platform: 'xenium',
          manifest: { files: { cells: { url: relocated } } },
        })
        expect(datasetFileUrlFor(baseUrl, 'cells')).toBe(relocated)
      }

      // A 404 shows the manifest is gone.
      manifestAnswer = () => new Response(null, { status: 404 })
      await detectSpatialDataset(baseUrl, { fetcher }).catch(() => undefined)
      expect(datasetManifestFor(baseUrl)).toBeUndefined()
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('ends a cancelled detection as an abort and keeps the manifest (EXP-206)', async () => {
    const baseUrl = 'https://example.test/cancelled'
    const fetcher = fetcherForJsonPaths({
      '/cancelled/explorer.json': {
        version: 1,
        platform: 'visium',
        files: { tissuePositions: 'meta/positions.csv' },
      },
      '/cancelled/meta/positions.csv': null,
      '/cancelled/spatial/scalefactors_json.json': {},
      '/cancelled/filtered_feature_bc_matrix.h5': null,
    })

    try {
      await detectSpatialDataset(baseUrl, { fetcher })
      const registered = datasetManifestFor(baseUrl)
      expect(registered).toBeDefined()

      // Cancelled while the manifest's files are probed.
      const controller = new AbortController()
      const aborting = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/meta/positions.csv')) {
          controller.abort()
          throw new DOMException('aborted', 'AbortError')
        }

        return fetcher(input, init)
      }) as typeof fetch

      await expect(
        detectSpatialDataset(baseUrl, { fetcher: aborting, signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(datasetManifestFor(baseUrl)).toBe(registered)
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('stops on a folder manifest with a JSON syntax error (EXP-208)', async () => {
    const fetcher = fetcherForResponses({
      '/broken/explorer.json': () =>
        new Response('{ "version": 1, "platform": "xenium", }', { status: 200 }),
      '/broken/experiment.xenium': () => new Response(null, { status: 200 }),
    })

    await expect(
      detectSpatialDataset('https://example.test/broken', { fetcher }),
    ).rejects.toThrow('is not valid JSON')
  })

  it('builds Visium HD bins from the manifest and checks their files', async () => {
    const baseUrl = 'https://example.test/vhd'
    const okPaths = [
      '/vhd/bins/008/spatial/tissue_positions.parquet',
      '/vhd/bins/008/spatial/scalefactors_json.json',
      '/vhd/matrices/008.h5',
    ]
    const manifest = {
      version: 1,
      platform: 'visium-hd',
      files: {
        bins: [{ size: 8, path: 'bins/008', filteredMatrix: 'matrices/008.h5' }],
        featureSlice: 'slices/feature_slice.h5',
        segmentedOutputs: { cellSegmentations: 'seg/cells.geojson' },
      },
      options: { binSize: 8 },
    }
    const fetcher = fetcherForResponses({
      '/vhd/explorer.json': () => Response.json(manifest),
      ...Object.fromEntries(
        okPaths.map((path) => [path, () => new Response(null, { status: 200 })]),
      ),
    })

    try {
      const detection = await detectSpatialDataset(baseUrl, { fetcher })

      expect(detection).toMatchObject({
        platform: 'visium-hd',
        bins: [
          {
            binSizeMicrometers: 8,
            outputPath: 'bins/008',
            tissuePositionsPath: 'bins/008/spatial/tissue_positions.parquet',
            filteredMatrixH5Path: 'matrices/008.h5',
          },
        ],
        segmentedOutputs: { cellSegmentationsGeojsonPath: 'seg/cells.geojson' },
      })

      const dataset = await createSpatialDataset(baseUrl, { fetcher })
      expect(dataset).toBeInstanceOf(VisiumHdDataset)
      expect(dataset).toMatchObject({
        readers: {
          defaultBinSizeMicrometers: 8,
          featureSliceH5Path: 'slices/feature_slice.h5',
        },
      })

      const incomplete = fetcherForResponses({
        '/vhd/explorer.json': () => Response.json(manifest),
      })
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: incomplete }),
      ).rejects.toThrow(
        'the 8 µm bin is missing bins/008/spatial/tissue_positions.parquet (HTTP 404).',
      )
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })
})

describe('standard Visium manifests', () => {
  it('uses manifest file names, falls back to Space Ranger names, and checks both', async () => {
    const baseUrl = 'https://example.test/geo/explorer.json'
    const manifest = {
      version: 1,
      platform: 'visium',
      root: 'suppl/',
      files: {
        tissuePositions: 'GSM1_tissue_positions_list.csv.gz',
        filteredMatrix: 'GSM1_filtered_feature_bc_matrix.h5',
        hiresImage: 'GSM1_tissue_hires_image.png',
        fullresImage: 'GSM1_image.tif',
        clusters: 'GSM1_clusters.csv',
      },
    }
    const fetcher = fetcherForResponses({
      '/geo/explorer.json': () => Response.json(manifest),
      '/geo/suppl/GSM1_tissue_positions_list.csv.gz': () => new Response(null),
      '/geo/suppl/GSM1_filtered_feature_bc_matrix.h5': () => new Response(null),
      '/geo/suppl/GSM1_tissue_hires_image.png': () => new Response(null),
      '/geo/suppl/GSM1_image.tif': () => new Response(null),
      '/geo/suppl/spatial/scalefactors_json.json': () => new Response(null),
    })

    try {
      await expect(detectSpatialDataset(baseUrl, { fetcher })).resolves.toMatchObject({
        platform: 'visium',
        files: {
          tissuePositions: 'GSM1_tissue_positions_list.csv.gz',
          scalefactors: 'spatial/scalefactors_json.json',
          filteredMatrix: 'GSM1_filtered_feature_bc_matrix.h5',
          hiresImage: 'GSM1_tissue_hires_image.png',
          fullresImage: 'GSM1_image.tif',
          analysis: { clusters: 'GSM1_clusters.csv' },
        },
      })
      expect(datasetFileUrl(baseUrl, 'GSM1_clusters.csv')).toBe(
        'https://example.test/geo/suppl/GSM1_clusters.csv',
      )

      const dataset = await createSpatialDataset(baseUrl, { fetcher })
      expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
      expect(dataset).toMatchObject({
        visiumImageUrls: {
          hires: 'https://example.test/geo/suppl/GSM1_tissue_hires_image.png',
          fullres: 'https://example.test/geo/suppl/GSM1_image.tif',
        },
      })

      const missingImage = fetcherForResponses({
        '/geo/explorer.json': () => Response.json(manifest),
        '/geo/suppl/GSM1_tissue_positions_list.csv.gz': () => new Response(null),
        '/geo/suppl/GSM1_filtered_feature_bc_matrix.h5': () => new Response(null),
        '/geo/suppl/GSM1_image.tif': () => new Response(null),
        '/geo/suppl/spatial/scalefactors_json.json': () => new Response(null),
      })
      const missingFullres = fetcherForResponses({
        '/geo/explorer.json': () => Response.json(manifest),
        '/geo/suppl/GSM1_tissue_positions_list.csv.gz': () => new Response(null),
        '/geo/suppl/GSM1_filtered_feature_bc_matrix.h5': () => new Response(null),
        '/geo/suppl/GSM1_tissue_hires_image.png': () => new Response(null),
        '/geo/suppl/spatial/scalefactors_json.json': () => new Response(null),
      })
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: missingFullres }),
      ).rejects.toThrow(
        /"files.fullresImage" \(.*GSM1_image.tif\) is not readable \(HTTP 404\)/,
      )
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: missingImage }),
      ).rejects.toThrow(
        /"files.hiresImage" \(.*GSM1_tissue_hires_image.png\) is not readable \(HTTP 404\)/,
      )
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })
})

describe('standard Visium manifests with a MEX matrix', () => {
  const baseUrl = 'https://example.test/geo-mex/explorer.json'
  const required = {
    '/geo-mex/suppl/GSM1_tissue_positions_list_s1.csv.gz': () => new Response(null),
    '/geo-mex/suppl/GSM1_scalefactors_json_s1.json.gz': () => new Response(null),
  }
  const manifest = (files: Readonly<Record<string, string>>) => ({
    version: 1,
    platform: 'visium',
    root: 'suppl/',
    files: {
      tissuePositions: 'GSM1_tissue_positions_list_s1.csv.gz',
      scalefactors: 'GSM1_scalefactors_json_s1.json.gz',
      ...files,
    },
  })
  const detect = (
    files: Readonly<Record<string, string>>,
    responses: Readonly<Record<string, () => Response>>,
  ) =>
    detectSpatialDataset(baseUrl, {
      fetcher: fetcherForResponses({
        '/geo-mex/explorer.json': () => Response.json(manifest(files)),
        ...required,
        ...responses,
      }),
    })

  afterEach(() => {
    setDatasetManifest(baseUrl, undefined)
  })

  it('finds the barcode and feature lists named like a GEO matrix', async () => {
    await expect(
      detect(
        { filteredMatrix: 'GSM1_matrix.mtx_s1.mtx.gz' },
        {
          '/geo-mex/suppl/GSM1_matrix.mtx_s1.mtx.gz': () => new Response(null),
          '/geo-mex/suppl/GSM1_barcodes.tsv_s1.tsv.gz': () => new Response(null),
          '/geo-mex/suppl/GSM1_genes.tsv_s1.tsv.gz': () => new Response(null),
        },
      ),
    ).resolves.toMatchObject({
      platform: 'visium',
      files: {
        filteredMatrix: 'GSM1_matrix.mtx_s1.mtx.gz',
        filteredMatrixMex: {
          barcodes: 'GSM1_barcodes.tsv_s1.tsv.gz',
          // features.tsv is missing, so Cell Ranger 2's genes.tsv is used.
          features: 'GSM1_genes.tsv_s1.tsv.gz',
        },
      },
    })

    const dataset = await createSpatialDataset(baseUrl, {
      fetcher: fetcherForResponses({
        '/geo-mex/explorer.json': () =>
          Response.json(
            manifest({
              filteredMatrix: 'GSM1_matrix.mtx_s1.mtx.gz',
              filteredMatrixFeatures: 'GSM1_features.tsv.gz',
            }),
          ),
        ...required,
        '/geo-mex/suppl/GSM1_matrix.mtx_s1.mtx.gz': () => new Response(null),
        '/geo-mex/suppl/GSM1_barcodes.tsv_s1.tsv.gz': () => new Response(null),
        '/geo-mex/suppl/GSM1_features.tsv.gz': () => new Response(null),
      }),
    })
    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
  })

  it('uses named lists, also for a matrix without a .mtx name', async () => {
    await expect(
      detect(
        {
          filteredMatrix: 'counts/content',
          filteredMatrixBarcodes: 'GSM1_spots.txt',
          filteredMatrixFeatures: 'GSM1_genes.txt',
        },
        {
          '/geo-mex/suppl/counts/content': () => new Response(null),
          '/geo-mex/suppl/GSM1_spots.txt': () => new Response(null),
          '/geo-mex/suppl/GSM1_genes.txt': () => new Response(null),
        },
      ),
    ).resolves.toMatchObject({
      files: {
        filteredMatrix: 'counts/content',
        filteredMatrixMex: { barcodes: 'GSM1_spots.txt', features: 'GSM1_genes.txt' },
      },
    })
  })

  it('falls back from the .h5 to the MEX folder when the matrix is not named', async () => {
    await expect(
      detect(
        {},
        {
          '/geo-mex/suppl/filtered_feature_bc_matrix/matrix.mtx.gz': () =>
            new Response(null),
          '/geo-mex/suppl/filtered_feature_bc_matrix/barcodes.tsv.gz': () =>
            new Response(null),
          '/geo-mex/suppl/filtered_feature_bc_matrix/features.tsv.gz': () =>
            new Response(null),
        },
      ),
    ).resolves.toMatchObject({
      files: {
        filteredMatrix: 'filtered_feature_bc_matrix/matrix.mtx.gz',
        filteredMatrixMex: { barcodes: 'filtered_feature_bc_matrix/barcodes.tsv.gz' },
      },
    })

    await expect(detect({}, {})).rejects.toThrow(
      'no filtered_feature_bc_matrix.h5 or filtered_feature_bc_matrix/matrix.mtx.gz under https://example.test/geo-mex/suppl. Name the file in "files.filteredMatrix".',
    )
  })

  it('names the list it could not find', async () => {
    await expect(
      detect(
        { filteredMatrix: 'GSM1_matrix.mtx.gz' },
        {
          '/geo-mex/suppl/GSM1_matrix.mtx.gz': () => new Response(null),
          '/geo-mex/suppl/GSM1_barcodes.tsv.gz': () => new Response(null),
        },
      ),
    ).rejects.toThrow(
      'no GSM1_features.tsv.gz or GSM1_genes.tsv.gz under https://example.test/geo-mex/suppl. Name the file in "files.filteredMatrixFeatures".',
    )

    await expect(
      detect(
        { filteredMatrix: 'GSM1_counts.mtx.gz' },
        { '/geo-mex/suppl/GSM1_counts.mtx.gz': () => new Response(null) },
      ),
    ).rejects.toThrow(
      '"files.filteredMatrix" (GSM1_counts.mtx.gz) is not named like matrix.mtx. Name its list in "files.filteredMatrixBarcodes".',
    )
  })
})

describe('MERSCOPE output', () => {
  it('detects a region folder from its two cell tables', async () => {
    const fetcher = fetcherForResponses({
      '/region_0/cell_by_gene.csv': () => new Response(null),
      '/region_0/cell_metadata.csv': () => new Response(null),
      '/region_0/cell_boundaries.parquet': () =>
        new Response(null, { headers: { 'Content-Length': '535000000' } }),
    })

    await expect(
      detectSpatialDataset('https://example.test/region_0/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'merscope',
      baseUrl: 'https://example.test/region_0',
      files: {
        cellByGene: 'cell_by_gene.csv',
        cellMetadata: 'cell_metadata.csv',
        cellBoundaries: 'cell_boundaries.parquet',
        cellBoundariesByteLength: 535000000,
      },
    })

    const dataset = await createSpatialDataset('https://example.test/region_0', {
      fetcher,
    })
    expect(dataset).toBeInstanceOf(MerscopeDataset)
    expect(dataset).toMatchObject({
      files: {
        cellByGene: 'https://example.test/region_0/cell_by_gene.csv',
        cellBoundaries: 'https://example.test/region_0/cell_boundaries.parquet',
      },
      cellBoundariesByteLength: 535000000,
    })
  })

  it('finds the transcripts beside the cell tables, with their size', async () => {
    const fetcher = fetcherForResponses({
      '/region_0/cell_by_gene.csv': () => new Response(null),
      '/region_0/cell_metadata.csv': () => new Response(null),
      '/region_0/detected_transcripts.csv': () =>
        new Response(null, { headers: { 'Content-Length': '9900000' } }),
    })

    await expect(
      detectSpatialDataset('https://example.test/region_0/', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'merscope',
      files: {
        detectedTranscripts: 'detected_transcripts.csv',
        detectedTranscriptsByteLength: 9900000,
      },
    })
    await expect(
      createSpatialDataset('https://example.test/region_0', { fetcher }),
    ).resolves.toMatchObject({
      files: {
        detectedTranscripts: 'https://example.test/region_0/detected_transcripts.csv',
      },
      detectedTranscriptsByteLength: 9900000,
    })
  })

  it('needs both cell tables, and treats boundaries and transcripts as optional', async () => {
    await expect(
      detectSpatialDataset('https://example.test/region_0', {
        fetcher: fetcherForOkPaths(['/region_0/cell_by_gene.csv']),
      }),
    ).resolves.toMatchObject({ platform: 'unknown' })

    const detection = await detectSpatialDataset('https://example.test/region_0', {
      fetcher: fetcherForOkPaths([
        '/region_0/cell_by_gene.csv',
        '/region_0/cell_metadata.csv',
      ]),
    })
    expect(detection).toMatchObject({ platform: 'merscope' })
    expect(
      detection.platform === 'merscope' ? detection.files.cellBoundaries : null,
    ).toBe(undefined)
    expect(
      detection.platform === 'merscope' ? detection.files.detectedTranscripts : null,
    ).toBe(undefined)
  })

  it('finds the run .vzg in the folder listing or the manifest', async () => {
    const vzg = '202402231759_Batch26_VMSC04501_region_0.vzg'
    const listing = () =>
      new Response(
        `<html><head><title>Index of /region_0</title></head><body>${[
          'cell_by_gene.csv',
          'cell_metadata.csv',
          vzg,
          'images/',
        ]
          .map((name) => `<a href="${name}">${name}</a>`)
          .join('')}</body></html>`,
      )

    try {
      await expect(
        detectSpatialDataset('https://example.test/region_0', {
          fetcher: fetcherForResponses({
            '/region_0/': listing,
            '/region_0/cell_by_gene.csv': () => new Response(null),
            '/region_0/cell_metadata.csv': () => new Response(null),
          }),
        }),
      ).resolves.toMatchObject({
        platform: 'merscope',
        files: { vzg },
      })
    } finally {
      clearFolderListings()
    }

    const manifestUrl = 'https://example.test/run/explorer.json'
    const responses = {
      '/run/explorer.json': () =>
        Response.json({
          version: 1,
          platform: 'merscope',
          files: { vzg: 'https://other.example.test/run.vzg' },
        }),
      '/run/cell_by_gene.csv': () => new Response(null),
      '/run/cell_metadata.csv': () => new Response(null),
      '/run.vzg': () => new Response(null),
    }

    try {
      await expect(
        detectSpatialDataset(manifestUrl, { fetcher: fetcherForResponses(responses) }),
      ).resolves.toMatchObject({
        files: { vzg: 'https://other.example.test/run.vzg' },
      })
      const { '/run.vzg': _missing, ...withoutVzg } = responses
      void _missing
      await expect(
        detectSpatialDataset(manifestUrl, { fetcher: fetcherForResponses(withoutVzg) }),
      ).rejects.toThrow(/"files.vzg" \(.*run.vzg\) is not readable \(HTTP 404\)/)
    } finally {
      setDatasetManifest(manifestUrl, undefined)
    }
  })

  it('reads vpt and GEO file names from a manifest', async () => {
    const baseUrl = 'https://example.test/D082/explorer.json'
    const manifest = {
      version: 1,
      platform: 'merscope',
      root: 'region_0/',
      files: {
        cellByGene: 'baysor_cell_by_gene.csv',
        cellMetadata: 'baysor_cell_metadata.csv',
        cellBoundaries: 'baysor_micron_space.parquet',
      },
    }
    const responses = {
      '/D082/explorer.json': () => Response.json(manifest),
      '/D082/region_0/baysor_cell_by_gene.csv': () => new Response(null),
      '/D082/region_0/baysor_cell_metadata.csv': () => new Response(null),
      '/D082/region_0/baysor_micron_space.parquet': () =>
        new Response(null, { headers: { 'Content-Length': '797415' } }),
    }

    try {
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: fetcherForResponses(responses) }),
      ).resolves.toMatchObject({
        platform: 'merscope',
        files: {
          cellByGene: 'baysor_cell_by_gene.csv',
          cellMetadata: 'baysor_cell_metadata.csv',
          cellBoundaries: 'baysor_micron_space.parquet',
          cellBoundariesByteLength: 797415,
        },
      })
      expect(datasetFileUrl(baseUrl, 'baysor_cell_by_gene.csv')).toBe(
        'https://example.test/D082/region_0/baysor_cell_by_gene.csv',
      )

      const noBoundaries = Object.fromEntries(
        Object.entries(responses).filter(([path]) => !path.endsWith('.parquet')),
      )
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: fetcherForResponses(noBoundaries) }),
      ).rejects.toThrow(
        /"files.cellBoundaries" \(.*baysor_micron_space.parquet\) is not readable \(HTTP 404\)/,
      )

      const unnamed = fetcherForResponses({
        '/D082/explorer.json': () =>
          Response.json({ version: 1, platform: 'merscope', root: 'region_0/' }),
      })
      await expect(detectSpatialDataset(baseUrl, { fetcher: unnamed })).rejects.toThrow(
        'no cell_by_gene.csv under https://example.test/D082/region_0. Name the file in "files.cellByGene".',
      )
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })
})

describe('manifests that declare files absent', () => {
  const requested = (fetcher: typeof fetch) =>
    vi.mocked(fetcher).mock.calls.map(([input]) => new URL(String(input)).pathname)
  const ok = (paths: readonly string[]) =>
    Object.fromEntries(paths.map((path) => [path, () => new Response(null)]))

  afterEach(() => {
    clearFolderListings()
  })

  it('does not look for a Visium tissue image declared absent', async () => {
    const baseUrl = 'https://example.test/absent-visium'
    const required = ok([
      '/absent-visium/spatial/tissue_positions.csv',
      '/absent-visium/spatial/scalefactors_json.json',
      '/absent-visium/filtered_feature_bc_matrix.h5',
    ])
    const images = ok([
      '/absent-visium/spatial/tissue_hires_image.png',
      '/absent-visium/spatial/tissue_lowres_image.png',
    ])
    const fetcherFor = (files: Readonly<Record<string, unknown>>) =>
      fetcherForResponses({
        '/absent-visium/explorer.json': () =>
          Response.json({ version: 1, platform: 'visium', files }),
        ...required,
        ...images,
      })

    try {
      // Without the declaration the images are probed and used.
      const present = fetcherFor({})
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: present }),
      ).resolves.toMatchObject({
        files: {
          hiresImage: 'spatial/tissue_hires_image.png',
          lowresImage: 'spatial/tissue_lowres_image.png',
        },
      })

      const fetcher = fetcherFor({ hiresImage: null, lowresImage: null })
      const detection = await detectSpatialDataset(baseUrl, { fetcher })

      expect(detection).toMatchObject({
        platform: 'visium',
        manifest: { absent: ['hiresImage', 'lowresImage'] },
      })
      if (detection.platform !== 'visium') {
        throw new Error('Expected Visium detection.')
      }
      expect(Object.keys(detection.files)).not.toContain('hiresImage')
      expect(Object.keys(detection.files)).not.toContain('lowresImage')
      expect(
        requested(fetcher).filter((path) => /tissue_(hires|lowres)_image/.test(path)),
      ).toEqual([])
      expect(
        detection.checked.filter((probe) =>
          /tissue_(hires|lowres)_image/.test(probe.path),
        ),
      ).toHaveLength(0)

      const dataset = await createSpatialDataset(baseUrl, { fetcher })
      expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
      expect(Reflect.get(dataset, 'visiumImageUrls')).toEqual({})
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('offers no candidate path for a Visium analysis file declared absent', async () => {
    const baseUrl = 'https://example.test/absent-visium-analysis'
    const fetcher = fetcherForResponses({
      '/absent-visium-analysis/explorer.json': () =>
        Response.json({
          version: 1,
          platform: 'visium',
          files: { umap: null, tsne: null, pca: 'exports/pca.csv' },
        }),
      ...ok([
        '/absent-visium-analysis/spatial/tissue_positions.csv',
        '/absent-visium-analysis/spatial/scalefactors_json.json',
        '/absent-visium-analysis/filtered_feature_bc_matrix.h5',
      ]),
    })
    const visiumDataset = await import('./visiumDataset')
    const create = vi.spyOn(visiumDataset, 'createVisiumDataset')

    try {
      await createSpatialDataset(baseUrl, { fetcher })

      // Left to the standard names, named, or empty where absent.
      expect(create.mock.calls[0]?.[0].files.analysis).toEqual({
        clusters: [
          `${baseUrl}/analysis/clustering/gene_expression_graphclust/clusters.csv`,
          `${baseUrl}/analysis/clustering/graphclust/clusters.csv`,
        ],
        umap: [],
        tsne: [],
        pca: [`${baseUrl}/exports/pca.csv`],
      })
    } finally {
      create.mockRestore()
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('reads a GEO MERSCOPE transcripts name from a manifest, and skips transcripts declared absent', async () => {
    const baseUrl = 'https://example.test/geo-merscope/explorer.json'
    const manifest = (detectedTranscripts: string | null) => ({
      version: 1,
      platform: 'merscope',
      files: {
        cellByGene: 'GSM1_cell_by_gene.csv.gz',
        cellMetadata: 'GSM1_cell_metadata.csv.gz',
        cellBoundaries: null,
        detectedTranscripts,
      },
    })
    const tables = ok([
      '/geo-merscope/GSM1_cell_by_gene.csv.gz',
      '/geo-merscope/GSM1_cell_metadata.csv.gz',
      '/geo-merscope/detected_transcripts.csv',
    ])

    try {
      await expect(
        detectSpatialDataset(baseUrl, {
          fetcher: fetcherForResponses({
            '/geo-merscope/explorer.json': () =>
              Response.json(manifest('GSM1_detected_transcripts.csv.gz')),
            ...tables,
            '/geo-merscope/GSM1_detected_transcripts.csv.gz': () =>
              new Response(null, { headers: { 'Content-Length': '3800000' } }),
          }),
        }),
      ).resolves.toMatchObject({
        platform: 'merscope',
        files: {
          detectedTranscripts: 'GSM1_detected_transcripts.csv.gz',
          detectedTranscriptsByteLength: 3800000,
        },
      })
      setDatasetManifest(baseUrl, undefined)
      await expect(
        detectSpatialDataset(baseUrl, {
          fetcher: fetcherForResponses({
            '/geo-merscope/explorer.json': () =>
              Response.json(manifest('GSM1_detected_transcripts.csv.gz')),
            ...tables,
          }),
        }),
      ).rejects.toThrow(
        /"files.detectedTranscripts" \(.*GSM1_detected_transcripts.csv.gz\) is not readable \(HTTP 404\)/,
      )

      setDatasetManifest(baseUrl, undefined)
      const fetcher = fetcherForResponses({
        '/geo-merscope/explorer.json': () => Response.json(manifest(null)),
        ...tables,
      })
      const detection = await detectSpatialDataset(baseUrl, { fetcher })

      expect(detection).toMatchObject({
        platform: 'merscope',
        manifest: { absent: ['cellBoundaries', 'detectedTranscripts'] },
      })
      expect(
        detection.platform === 'merscope' ? detection.files.detectedTranscripts : null,
      ).toBe(undefined)
      expect(requested(fetcher)).not.toContain('/geo-merscope/detected_transcripts.csv')
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('does not probe the MERSCOPE cell boundaries declared absent', async () => {
    const baseUrl = 'https://example.test/absent-merscope'
    const responses = {
      '/absent-merscope/explorer.json': () =>
        Response.json({
          version: 1,
          platform: 'merscope',
          files: { cellBoundaries: null },
        }),
      ...ok([
        '/absent-merscope/cell_by_gene.csv',
        '/absent-merscope/cell_metadata.csv',
        '/absent-merscope/cell_boundaries.parquet',
      ]),
    }
    const fetcher = fetcherForResponses(responses)

    try {
      const detection = await detectSpatialDataset(baseUrl, { fetcher })

      expect(detection).toMatchObject({
        platform: 'merscope',
        manifest: { absent: ['cellBoundaries'] },
      })
      if (detection.platform !== 'merscope') {
        throw new Error('Expected MERSCOPE detection.')
      }
      expect(Object.keys(detection.files).sort()).toEqual(['cellByGene', 'cellMetadata'])
      expect(requested(fetcher)).not.toContain('/absent-merscope/cell_boundaries.parquet')
      expect(detection.checked.map((probe) => probe.path)).not.toContain(
        'cell_boundaries.parquet',
      )

      // Where the file is there, and not declared absent, it is used.
      await expect(
        detectSpatialDataset(baseUrl, {
          fetcher: fetcherForResponses({
            ...responses,
            '/absent-merscope/explorer.json': () =>
              Response.json({ version: 1, platform: 'merscope' }),
          }),
        }),
      ).resolves.toMatchObject({ files: { cellBoundaries: 'cell_boundaries.parquet' } })
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('does not use the .vzg the folder listing offers when the manifest declares it absent', async () => {
    const baseUrl = 'https://example.test/absent-vzg'
    const vzg = '202402231759_Batch26_VMSC04501_region_0.vzg'
    const fetcherFor = (files: Readonly<Record<string, unknown>>) =>
      fetcherForResponses({
        '/absent-vzg/': () =>
          new Response(
            `<html><head><title>Index of /absent-vzg</title></head><body>${[
              'cell_by_gene.csv',
              'cell_metadata.csv',
              'explorer.json',
              vzg,
            ]
              .map((name) => `<a href="${name}">${name}</a>`)
              .join('')}</body></html>`,
          ),
        '/absent-vzg/explorer.json': () =>
          Response.json({ version: 1, platform: 'merscope', files }),
        ...ok(['/absent-vzg/cell_by_gene.csv', '/absent-vzg/cell_metadata.csv']),
      })

    try {
      // The single .vzg the folder lists is used unless declared absent.
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: fetcherFor({}) }),
      ).resolves.toMatchObject({ platform: 'merscope', files: { vzg } })

      clearFolderListings()
      const detection = await detectSpatialDataset(baseUrl, {
        fetcher: fetcherFor({ vzg: null }),
      })

      expect(detection).toMatchObject({
        platform: 'merscope',
        manifest: { absent: ['vzg'] },
      })
      if (detection.platform !== 'merscope') {
        throw new Error('Expected MERSCOPE detection.')
      }
      expect(Object.keys(detection.files)).not.toContain('vzg')
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('does not probe the Visium HD segmented outputs declared absent', async () => {
    const baseUrl = 'https://example.test/absent-vhd'
    const bin = {
      size: 8,
      path: 'bins/008',
      filteredMatrix: 'matrices/008.h5',
    }
    const fetcherFor = (files: Readonly<Record<string, unknown>>) =>
      fetcherForResponses({
        '/absent-vhd/explorer.json': () =>
          Response.json({
            version: 1,
            platform: 'visium-hd',
            files: { bins: [bin], ...files },
          }),
        ...ok([
          '/absent-vhd/bins/008/spatial/tissue_positions.parquet',
          '/absent-vhd/bins/008/spatial/scalefactors_json.json',
          '/absent-vhd/matrices/008.h5',
          '/absent-vhd/segmented_outputs/cell_segmentations.geojson',
        ]),
      })

    try {
      // Left out, the eight standard outputs are probed and one is found.
      const probed = fetcherFor({})
      await expect(
        detectSpatialDataset(baseUrl, { fetcher: probed }),
      ).resolves.toMatchObject({
        segmentedOutputs: {
          cellSegmentationsGeojsonPath: 'segmented_outputs/cell_segmentations.geojson',
        },
      })
      expect(
        requested(probed).filter((path) => path.includes('/segmented_outputs/')),
      ).toHaveLength(8)

      const fetcher = fetcherFor({ segmentedOutputs: null })
      const detection = await detectSpatialDataset(baseUrl, { fetcher })

      expect(detection.platform).toBe('visium-hd')
      expect(detection).not.toHaveProperty('segmentedOutputs')
      expect(detection).not.toHaveProperty('segmentedScalefactorsPath')
      expect(
        requested(fetcher).filter((path) => path.includes('/segmented_outputs/')),
      ).toEqual([])
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })
})

describe('folder index pages', () => {
  const index =
    (...names: readonly string[]) =>
    () =>
      new Response(
        `<html><head><title>Index of /bia</title></head><body>${names
          .map((name) => `<a href="${name}">${name}</a>`)
          .join('')}</body></html>`,
        { status: 200 },
      )

  it('skips probes for files the folder index page does not list', async () => {
    const fetcher = fetcherForResponses({
      '/bia/': index('experiment.xenium', 'cells.parquet'),
      '/bia/experiment.xenium': () => new Response(null, { status: 200 }),
    })

    try {
      await expect(
        detectSpatialDataset('https://example.test/bia/', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'xenium',
        checked: [
          { path: 'explorer.json', ok: false, error: 'not in the folder listing' },
          expect.objectContaining({ path: 'experiment.xenium', ok: true }),
        ],
      })
      expect(vi.mocked(fetcher).mock.calls.map(([url]) => String(url))).toEqual([
        'https://example.test/bia/',
        'https://example.test/bia/experiment.xenium',
      ])
      // Readers see the listing too.
      expect(isListedAsMissing('https://example.test/bia/transcripts.parquet')).toBe(true)
    } finally {
      clearFolderListings()
    }
  })

  it('counts a dotfile hidden by the host as missing, not blocked (EXP-203)', async () => {
    // The host sends no CORS headers with its 404s, so the browser reports a
    // missing file as a failed fetch.
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input)).pathname === '/bia/') {
        return index('notes.txt')()
      }

      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch

    try {
      const { checked } = await detectSpatialDataset('https://hidden-errors.test/bia/', {
        fetcher,
      })

      expect(checked.find((probe) => probe.path === '.zattrs')).toMatchObject({
        error: PROBE_HIDDEN_ERROR,
      })
      expect(datasetDetectionError(checked)).toMatchObject({ kind: 'not-found' })
    } finally {
      clearFolderListings()
      clearHostResponses()
    }
  })

  it('names a missing H5AD by its file, and records a failed fetch as no response (ISS-039, ISS-136)', async () => {
    const missing = vi.fn(
      async () => new Response(null, { status: 404 }),
    ) as unknown as typeof fetch
    const { checked } = await detectSpatialDataset(
      'https://example.test/data/missing-dataset.h5ad',
      { fetcher: missing },
    )

    expect(checked).toMatchObject([{ path: 'missing-dataset.h5ad', status: 404 }])

    const unreachable = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    const failed = await detectSpatialDataset('https://unreachable.test/run.h5ad', {
      fetcher: unreachable,
    })

    expect(failed.checked).toMatchObject([{ path: 'run.h5ad', error: 'no response' }])
  })

  it('stops at a private bucket that refused its credentials (ISS-041)', async () => {
    const refused = new S3AccessError(
      's3://lab refused these credentials (HTTP 403): check the access key, secret, session token and region.',
      { bucketLabel: 's3://lab', status: 403, needsCredentials: true },
    )
    const fetcher = vi.fn(async () => {
      throw refused
    }) as unknown as typeof fetch

    await expect(
      detectSpatialDataset('https://refusing.test/lab/run.h5ad', { fetcher }),
    ).rejects.toBe(refused)
  })

  it('still probes dotfiles, which index pages usually hide', async () => {
    const fetcher = fetcherForResponses({ '/bia/': index('notes.txt') })

    try {
      await expect(
        detectSpatialDataset('https://example.test/bia/', { fetcher }),
      ).resolves.toMatchObject({ platform: 'unknown' })
      expect(vi.mocked(fetcher).mock.calls.map(([url]) => String(url))).toEqual([
        'https://example.test/bia/',
        'https://example.test/bia/.zattrs',
      ])
    } finally {
      clearFolderListings()
    }
  })
})

function fetcherForResponses(
  responses: Readonly<Record<string, () => Response>>,
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const respond = responses[new URL(String(input)).pathname]
    return respond === undefined ? new Response(null, { status: 404 }) : respond()
  }) as unknown as typeof fetch
}

function fetcherForOkPaths(paths: readonly string[]): typeof fetch {
  const okPaths = new Set(paths)

  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    const status = okPaths.has(url.pathname) ? 200 : 404
    return new Response(null, { status })
  }) as unknown as typeof fetch
}

function fetcherForJsonPaths(bodies: Readonly<Record<string, unknown>>): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const body = bodies[new URL(String(input)).pathname]

    return body === undefined
      ? new Response(null, { status: 404 })
      : Response.json(body, { status: 200 })
  }) as unknown as typeof fetch
}

describe('Icechunk repositories', () => {
  it('detects AnnData in an Icechunk repository and creates an AnnData dataset', async () => {
    const fetcher = icechunkFixtureFetcher()
    const url = `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk/`

    await expect(detectSpatialDataset(url, { fetcher })).resolves.toEqual({
      platform: 'h5ad',
      baseUrl: `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk`,
      h5adUrl: `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk`,
      source: 'icechunk',
      checked: [
        {
          path: 'Icechunk repository (AnnData)',
          url: `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk`,
          ok: true,
        },
      ],
    })

    const dataset = await createSpatialDataset(url, { fetcher })

    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
    await expect((dataset as AnnDataH5adDataset).genePanel()).resolves.toEqual([
      'Actb',
      'Gad1',
      'Gapdh',
      'Sst',
    ])
  })

  it('opens an H5AD companion repository entered directly against the H5AD next to it', async () => {
    const dataset = await createSpatialDataset(
      `${ICECHUNK_FIXTURE_ORIGIN}/moved.h5ad.icechunk`,
      {
        fetcher: icechunkFixtureFetcher({
          aliases: {
            '/moved.h5ad.icechunk': '/tiny.h5ad.icechunk',
            '/moved.h5ad': '/tiny.h5ad',
          },
        }),
      },
    )

    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
    await expect((dataset as AnnDataH5adDataset).overview()).resolves.toHaveLength(6)
  })

  it('detects SpatialData and OME-Zarr images in a zip, at its root or in a store folder', async () => {
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const fetcher = byteRangeFetcher(
      new Map([
        [
          'https://example.test/zips/v3.zarr.zip',
          zipArchive([
            {
              name: 'v3.zarr/zarr.json',
              data: json({
                zarr_format: 3,
                node_type: 'group',
                attributes: { spatialdata_attrs: { version: '0.2' } },
              }),
            },
          ]),
        ],
        [
          'https://example.test/zips/v2.zip',
          zipArchive([
            { name: '.zgroup', data: json({ zarr_format: 2 }) },
            { name: '.zattrs', data: json({ spatialdata_attrs: { version: '0.1' } }) },
          ]),
        ],
        [
          // No root attributes, as some writers leave them out.
          'https://example.test/zips/bare.zarr.zip',
          zipArchive([
            { name: 'bare.zarr/.zgroup', data: json({ zarr_format: 2 }) },
            { name: 'bare.zarr/tables/.zgroup', data: json({ zarr_format: 2 }) },
            { name: 'bare.zarr/shapes/.zgroup', data: json({ zarr_format: 2 }) },
          ]),
        ],
        [
          // An OME-Zarr image whose labels group is not a SpatialData element.
          'https://example.test/zips/image.ome.zarr.zip',
          zipArchive([
            { name: '__MACOSX/image.ome.zarr/._.zattrs', data: Uint8Array.of(0xa3) },
            {
              name: 'image.ome.zarr/.zattrs',
              data: json({ multiscales: [{ datasets: [{ path: '0' }] }] }),
            },
            { name: 'image.ome.zarr/labels/.zgroup', data: json({ zarr_format: 2 }) },
          ]),
        ],
        [
          'https://example.test/zips/raw.zip',
          zipArchive([
            { name: 'raw.zarr/.zattrs', data: json({ 'bioformats2raw.layout': 3 }) },
            { name: 'raw.zarr/0/.zattrs', data: json({ multiscales: [] }) },
          ]),
        ],
        [
          'https://example.test/zips/table.zarr.zip',
          zipArchive([
            { name: 'table.zarr/.zattrs', data: json({ 'encoding-type': 'anndata' }) },
          ]),
        ],
        [
          // Written before anndata 0.8: no root attributes.
          'https://example.test/zips/legacy.zip',
          zipArchive([
            { name: 'legacy.zarr/.zgroup', data: json({ zarr_format: 2 }) },
            {
              name: 'legacy.zarr/obs/.zattrs',
              data: json({ 'encoding-type': 'dataframe', _index: 'index' }),
            },
          ]),
        ],
        [
          'https://example.test/zips/other.zarr.zip',
          zipArchive([
            { name: 'other.zarr/.zgroup', data: json({ zarr_format: 2 }) },
            { name: 'other.zarr/.zattrs', data: json({ title: 'Not a dataset' }) },
          ]),
        ],
      ]),
    )

    await expect(
      detectSpatialDataset('https://example.test/zips/v3.zarr.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      spatialDataUrl: 'https://example.test/zips/v3.zarr.zip',
      checked: [
        expect.objectContaining({ path: 'store.zip', ok: true }),
        expect.objectContaining({ path: 'v3.zarr/zarr.json in the zip (SpatialData)' }),
      ],
    })
    await expect(
      detectSpatialDataset('https://example.test/zips/v2.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      spatialDataUrl: 'https://example.test/zips/v2.zip',
    })
    await expect(
      detectSpatialDataset('https://example.test/zips/bare.zarr.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      checked: [
        expect.objectContaining({ path: 'store.zip' }),
        expect.objectContaining({
          path: 'bare.zarr/ in the zip (SpatialData shapes, tables)',
        }),
      ],
    })
    await expect(
      detectSpatialDataset('https://example.test/zips/image.ome.zarr.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'image',
      imageUrl: 'https://example.test/zips/image.ome.zarr.zip',
      imageKind: 'ome-zarr',
      checked: [
        expect.objectContaining({ path: 'store.zip', ok: true }),
        expect.objectContaining({
          path: 'image.ome.zarr/.zattrs in the zip (OME-Zarr image)',
        }),
      ],
    })
    await expect(
      detectSpatialDataset('https://example.test/zips/raw.zip', { fetcher }),
    ).resolves.toMatchObject({ platform: 'image', imageKind: 'ome-zarr' })
    await expect(
      detectSpatialDataset('https://example.test/zips/table.zarr.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'h5ad',
      h5adUrl: 'https://example.test/zips/table.zarr.zip',
      source: 'zarr',
      checked: [
        expect.objectContaining({ path: 'store.zip', ok: true }),
        expect.objectContaining({ path: 'table.zarr/.zattrs in the zip (AnnData)' }),
      ],
    })
    await expect(
      detectSpatialDataset('https://example.test/zips/legacy.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'h5ad',
      source: 'zarr',
      checked: [
        expect.objectContaining({ path: 'store.zip', ok: true }),
        expect.objectContaining({ path: 'legacy.zarr/obs/.zattrs in the zip (AnnData)' }),
      ],
    })
    await expect(
      detectSpatialDataset('https://example.test/zips/other.zarr.zip', { fetcher }),
    ).rejects.toThrow(
      'holds a Zarr store (other.zarr/.zattrs) that is neither SpatialData, AnnData nor an OME-Zarr image',
    )
    await expect(
      detectSpatialDataset('https://example.test/zips/missing.zarr.zip', { fetcher }),
    ).resolves.toMatchObject({
      platform: 'unknown',
      checked: [expect.objectContaining({ path: 'store.zip', ok: false, status: 404 })],
    })
  })

  it('detects an Atera run zipped whole and reads its files from the zip', async () => {
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const zips = 'https://example.test/zips'
    const requests: ByteRangeRequest[] = []
    const fetcher = withZipFolders(
      byteRangeFetcher(
        new Map([
          [
            `${zips}/run_outs.zip`,
            zipArchive([
              { name: 'run_outs/experiment.spatial', data: json({ pixel_size: 0.2125 }) },
              {
                name: 'run_outs/cell_feature_matrix.zarr.zip',
                data: Uint8Array.of(1, 2),
              },
            ]),
          ],
          [
            `${zips}/deflated_outs.zip`,
            zipArchive([
              { name: 'experiment.spatial', data: json({}) },
              {
                name: 'cell_feature_matrix.zarr.zip',
                data: new Uint8Array(100),
                deflate: true,
              },
            ]),
          ],
          [
            `${zips}/xenium_outs.zip`,
            zipArchive([{ name: 'outs/experiment.xenium', data: json({}) }]),
          ],
          [
            `${zips}/xenium_manifest.zip`,
            zipArchive([
              { name: 'experiment.xenium', data: json({}) },
              {
                name: 'explorer.json',
                data: json({
                  version: 1,
                  platform: 'xenium',
                  name: 'Zipped Xenium',
                  files: { cells: 'cells/cells.parquet' },
                }),
              },
            ]),
          ],
          [
            `${zips}/xenium_deflated.zip`,
            zipArchive([
              { name: 'experiment.xenium', data: json({}) },
              { name: 'cells.parquet', data: new Uint8Array(100), deflate: true },
            ]),
          ],
          [`${zips}/notes.zip`, zipArchive([{ name: 'notes.txt', data: json({}) }])],
        ]),
        requests,
      ),
    )

    await expect(
      detectSpatialDataset(`${zips}/run_outs.zip`, { fetcher }),
    ).resolves.toEqual({
      platform: 'atera',
      baseUrl: `${zips}/run_outs.zip`,
      checked: [
        expect.objectContaining({ path: 'store.zip', ok: true }),
        {
          path: 'run_outs/experiment.spatial in the zip (Atera run)',
          url: `${zips}/run_outs.zip`,
          ok: true,
        },
      ],
    })
    await expect(
      (await fetcher(`${zips}/run_outs.zip/experiment.spatial`)).json(),
    ).resolves.toEqual({ pixel_size: 0.2125 })

    // Detecting it again only checks that the zip is there.
    requests.length = 0
    await expect(
      detectSpatialDataset(`${zips}/run_outs.zip`, { fetcher }),
    ).resolves.toMatchObject({ platform: 'atera' })
    expect(requests).toEqual([
      { method: 'HEAD', url: `${zips}/run_outs.zip`, range: null },
    ])

    await expect(
      detectSpatialDataset(`${zips}/deflated_outs.zip`, { fetcher }),
    ).rejects.toThrow(
      'holds an Atera run, but cell_feature_matrix.zarr.zip is compressed in it, so it cannot be read in parts.',
    )
    await expect(
      detectSpatialDataset(`${zips}/xenium_outs.zip`, { fetcher }),
    ).resolves.toMatchObject({
      platform: 'xenium',
      baseUrl: `${zips}/xenium_outs.zip`,
      checked: expect.arrayContaining([
        expect.objectContaining({
          path: 'outs/experiment.xenium in the zip (Xenium run)',
          ok: true,
        }),
      ]) as unknown,
    })
    // A manifest in the zip is read as a folder's.
    await expect(
      detectSpatialDataset(`${zips}/xenium_manifest.zip`, { fetcher }),
    ).resolves.toMatchObject({
      platform: 'xenium',
      baseUrl: `${zips}/xenium_manifest.zip`,
      manifest: { name: 'Zipped Xenium' },
    })
    await expect(
      detectSpatialDataset(`${zips}/xenium_deflated.zip`, { fetcher }),
    ).rejects.toThrow(
      'holds a Xenium run, but cells.parquet is compressed in it, so it cannot be read in parts.',
    )
    await expect(detectSpatialDataset(`${zips}/notes.zip`, { fetcher })).rejects.toThrow(
      'holds no Zarr store: no zarr.json, .zgroup, .zattrs, or zmetadata file was found. Nor does it hold an Atera run (experiment.spatial) or a Xenium run (experiment.xenium).',
    )
  })

  it('reads a zipped run opened again with a new token from the new URL', async () => {
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const zip = zipArchive([
      { name: 'experiment.spatial', data: json({ pixel_size: 0.2125 }) },
    ])
    const stale = 'https://example.test/zips/signed_outs.zip?X-Amz-Signature=old'
    const fresh = 'https://example.test/zips/signed_outs.zip?X-Amz-Signature=new'
    const requests: ByteRangeRequest[] = []
    const fetcher = withZipFolders(
      byteRangeFetcher(
        new Map([
          [stale, zip],
          [fresh, zip],
        ]),
        requests,
      ),
    )

    await expect(detectSpatialDataset(stale, { fetcher })).resolves.toMatchObject({
      platform: 'atera',
    })
    await expect(detectSpatialDataset(fresh, { fetcher })).resolves.toMatchObject({
      platform: 'atera',
      baseUrl: fresh,
    })
    requests.length = 0

    await expect((await fetcher(`${fresh}/experiment.spatial`)).json()).resolves.toEqual({
      pixel_size: 0.2125,
    })
    expect(requests.length).toBeGreaterThan(0)
    expect(requests.every((request) => request.url === fresh)).toBe(true)
  })

  it('reads an Atera manifest whose root is a zipped run', async () => {
    const zip = 'https://example.test/zips/manifest_outs.zip'
    const host = byteRangeFetcher(
      new Map([
        [
          zip,
          zipArchive([
            { name: 'experiment.spatial', data: new TextEncoder().encode('{}') },
          ]),
        ],
      ]),
    )
    const manifests = fetcherForJsonPaths({
      '/manifests/zipped.json': {
        version: 1,
        platform: 'atera',
        root: '../zips/manifest_outs.zip',
      },
      '/manifests/zipped-xenium.json': {
        version: 1,
        platform: 'xenium',
        root: '../zips/manifest_outs.zip',
      },
    })
    const fetcher = withZipFolders((input, init) =>
      String(input).endsWith('.json') ? manifests(input, init) : host(input, init),
    )

    const dataset = await createSpatialDataset(
      'https://example.test/manifests/zipped.json',
      { fetcher },
    )

    expect(dataset).toBeInstanceOf(AteraDataset)
    await expect((dataset as AteraDataset).fileUrl('cells')).resolves.toBe(
      `${zip}/cells.zarr.zip`,
    )
    await expect(
      detectSpatialDataset('https://example.test/manifests/zipped-xenium.json', {
        fetcher,
      }),
    ).rejects.toThrow(
      'which can only be the root of an "atera" or "xenium" manifest whose zip holds that run',
    )
  })

  it('detects SpatialData and OME-Zarr images in Icechunk repositories', async () => {
    const fetcher = icechunkFixtureFetcher()

    await expect(
      detectSpatialDataset(`${ICECHUNK_FIXTURE_ORIGIN}/spatialdata.icechunk`, {
        fetcher,
      }),
    ).resolves.toMatchObject({
      platform: 'spatialdata',
      spatialDataUrl: `${ICECHUNK_FIXTURE_ORIGIN}/spatialdata.icechunk`,
    })
    await expect(
      detectSpatialDataset(`${ICECHUNK_FIXTURE_ORIGIN}/image.icechunk`, { fetcher }),
    ).resolves.toMatchObject({
      platform: 'image',
      imageUrl: `${ICECHUNK_FIXTURE_ORIGIN}/image.icechunk`,
      imageKind: 'ome-zarr',
    })
  })

  it('reads Icechunk images and SpatialData stores named by a manifest', async () => {
    const fixtures = icechunkFixtureFetcher()
    const manifests: Record<string, unknown> = {
      '/image-manifest.json': {
        version: 1,
        platform: 'image',
        files: { image: 'image.icechunk' },
      },
      '/sdata-manifest.json': {
        version: 1,
        platform: 'spatialdata',
        files: { store: 'spatialdata.icechunk/' },
      },
    }
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const manifest = manifests[new URL(String(input)).pathname]
      return manifest === undefined ? fixtures(input, init) : Response.json(manifest)
    }) as typeof fetch
    const urls = Object.keys(manifests).map((path) => `${ICECHUNK_FIXTURE_ORIGIN}${path}`)

    try {
      await expect(
        detectSpatialDataset(urls[0] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'image',
        imageUrl: `${ICECHUNK_FIXTURE_ORIGIN}/image.icechunk`,
        imageKind: 'ome-zarr',
      })
      await expect(
        detectSpatialDataset(urls[1] ?? '', { fetcher }),
      ).resolves.toMatchObject({
        platform: 'spatialdata',
        spatialDataUrl: `${ICECHUNK_FIXTURE_ORIGIN}/spatialdata.icechunk`,
      })
    } finally {
      for (const url of urls) {
        setDatasetManifest(url, undefined)
      }
    }
  })

  it('reports an Icechunk URL with no repository', async () => {
    await expect(
      detectSpatialDataset(`${ICECHUNK_FIXTURE_ORIGIN}/missing.icechunk`, {
        fetcher: icechunkFixtureFetcher(),
      }),
    ).rejects.toMatchObject({
      name: 'IcechunkRepositoryUnavailableError',
      message: expect.stringContaining('Not a valid icechunk repository'),
    })
  })
})

describe('AnnData Zarr stores', () => {
  afterEach(() => {
    clearHostResponses()
  })

  it('detects AnnData written without root attributes on a host that allows GET only', async () => {
    // anndata 0.7 wrote no root .zattrs; S3 buckets whose CORS rules allow
    // only GET answer HEAD without CORS headers, so it fails to fetch.
    const fixtureFetcher = annDataZarrFixtureFetcher({
      hidden: ['/tiny.zarr/.zmetadata', '/tiny.zarr/.zattrs'],
    })
    const methods: string[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      methods.push(method)

      if (method === 'HEAD') {
        throw new TypeError('Failed to fetch')
      }

      return fixtureFetcher(input, init)
    }) as typeof fetch
    const url = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`
    const detection = await detectSpatialDataset(`${url}/`, { fetcher })

    expect(detection).toMatchObject({
      platform: 'h5ad',
      baseUrl: url,
      h5adUrl: url,
      source: 'zarr',
    })
    expect(detection.checked.at(-1)).toEqual({
      path: 'obs/.zattrs (AnnData)',
      url: `${url}/obs/.zattrs`,
      ok: true,
      status: 200,
    })
    // Once the origin answered GET, it is not sent HEAD again.
    expect(methods.filter((method) => method === 'HEAD').length).toBeLessThanOrEqual(2)

    const dataset = await createSpatialDataset(url, { fetcher })

    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
    await expect((dataset as AnnDataH5adDataset).genePanel()).resolves.toEqual([
      'Actb',
      'Gad1',
      'Gapdh',
      'Sst',
    ])
  })

  it('finds a pre-0.8 AnnData store in a folder not named .zarr, after every other platform', async () => {
    const requests: string[] = []
    const fetcher = annDataZarrFixtureFetcher({
      aliases: { '/datasets/heart': '/tiny.zarr' },
      hidden: ['/tiny.zarr/.zmetadata', '/tiny.zarr/.zattrs'],
      requests,
    })
    const url = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/datasets/heart`

    await expect(detectSpatialDataset(`${url}/`, { fetcher })).resolves.toMatchObject({
      platform: 'h5ad',
      h5adUrl: url,
      source: 'zarr',
      checked: expect.arrayContaining([
        {
          path: 'obs/.zattrs (AnnData)',
          url: `${url}/obs/.zattrs`,
          ok: true,
          status: 200,
        },
      ]),
    })
    // Looked for once, last.
    expect(requests.filter((path) => path.endsWith('/obs/.zattrs'))).toEqual([
      '/datasets/heart/obs/.zattrs',
    ])
    expect(requests.at(-1)).toBe('/datasets/heart/obs/.zattrs')

    const dataset = await createSpatialDataset(url, { fetcher })

    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
    await expect((dataset as AnnDataH5adDataset).genePanel()).resolves.toEqual([
      'Actb',
      'Gad1',
      'Gapdh',
      'Sst',
    ])
  })

  it('finds a pre-0.8 AnnData store by its obs when the root .zattrs is empty', async () => {
    const fetcher = annDataZarrFixtureFetcher({
      aliases: { '/datasets/heart': '/tiny.zarr' },
      hidden: ['/tiny.zarr/.zmetadata'],
      bodies: { '/tiny.zarr/.zattrs': {} },
    })
    const url = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/datasets/heart`

    await expect(detectSpatialDataset(`${url}/`, { fetcher })).resolves.toMatchObject({
      platform: 'h5ad',
      source: 'zarr',
      checked: expect.arrayContaining([
        expect.objectContaining({ path: 'obs/.zattrs (AnnData)', ok: true }),
      ]),
    })
  })

  it('does not take a folder without an obs dataframe for AnnData', async () => {
    const fetcher = fetcherForJsonPaths({ '/notes/obs/.zattrs': { title: 'x' } })

    await expect(
      detectSpatialDataset('https://example.test/notes/', { fetcher }),
    ).resolves.toMatchObject({ platform: 'unknown' })
  })

  it('detects AnnData from the root attributes of a .zarr URL and creates an AnnData dataset', async () => {
    const fetcher = annDataZarrFixtureFetcher({ hidden: ['/tiny.zarr/.zmetadata'] })
    const url = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`

    await expect(detectSpatialDataset(`${url}/`, { fetcher })).resolves.toEqual({
      platform: 'h5ad',
      baseUrl: url,
      h5adUrl: url,
      source: 'zarr',
      checked: [
        { path: 'zarr.json', url: `${url}/zarr.json`, ok: false, status: 404 },
        { path: '.zattrs', url: `${url}/.zattrs`, ok: true, status: 200 },
        { path: '.zattrs (AnnData)', url: `${url}/.zattrs`, ok: true, status: 200 },
      ],
    })

    const dataset = await createSpatialDataset(url, { fetcher })

    expect(dataset).toBeInstanceOf(AnnDataH5adDataset)
    await expect((dataset as AnnDataH5adDataset).genePanel()).resolves.toEqual([
      'Actb',
      'Gad1',
      'Gapdh',
      'Sst',
    ])
  })

  it('detects AnnData in a Zarr v3 store from a plain directory URL', async () => {
    const fetcher = annDataZarrFixtureFetcher({
      aliases: { '/datasets/heart': '/tiny.v3.zarr' },
    })
    const url = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/datasets/heart`
    const detection = await detectSpatialDataset(`${url}/`, { fetcher })

    expect(detection).toMatchObject({
      platform: 'h5ad',
      baseUrl: url,
      h5adUrl: url,
      source: 'zarr',
    })
    expect(detection.checked.at(-1)).toEqual({
      path: 'zarr.json (AnnData)',
      url: `${url}/zarr.json`,
      ok: true,
      status: 200,
    })
  })
})

// An address whose name does not say it is an image: after every layout probe
// has failed, its first bytes are read in case it is a TIFF.
describe('image files without a recognised name', () => {
  const origin = 'https://example.test'
  const plainTiff = buildTiff([
    { width: 4, height: 4, subfileType: 0, description: '', value: () => 0 },
  ])

  // Serves `file` at `path` to Range reads (answering the layout probes' HEAD
  // requests with 200 as a static host does), and 404 elsewhere.
  function fileFetcher(path: string, file: Uint8Array, status = 206) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))

      if (url.pathname !== path) {
        return new Response(null, { status: 404 })
      }

      return init?.method === 'HEAD' || !new Headers(init?.headers).has('Range')
        ? new Response(null, { status: 200 })
        : status === 206
          ? rangeResponse(file, init)
          : new Response(file.slice(), { status })
    }) as unknown as typeof fetch
  }

  function rangeRequests(fetcher: typeof fetch) {
    return vi
      .mocked(fetcher)
      .mock.calls.filter(([, init]) => new Headers(init?.headers).has('Range'))
  }

  it('detects an NDPI at an address without .ndpi from two small Range reads', async () => {
    const fetcher = fileFetcher('/files/slide', ndpiFixtureFile())

    const detection = await detectSpatialDataset(`${origin}/files/slide`, { fetcher })

    expect(detection).toMatchObject({
      platform: 'image',
      baseUrl: `${origin}/files/slide`,
      imageUrl: `${origin}/files/slide`,
      imageKind: 'ndpi',
    })
    // Every layout probe failed first, and its probe is listed with them.
    expect(detection.checked.length).toBeGreaterThan(5)
    expect(detection.checked.at(-1)).toEqual({
      path: 'slide',
      url: `${origin}/files/slide`,
      ok: true,
      status: 206,
    })
    // The header, then the first IFD, which NanoZoomer writes after the
    // first level's JPEG: a few bytes each, never the file.
    expect(rangeRequests(fetcher).map(([url]) => String(url))).toEqual([
      `${origin}/files/slide`,
      `${origin}/files/slide`,
    ])
    const ranges = rangeRequests(fetcher).map(([, init]) =>
      new Headers(init?.headers).get('Range'),
    )
    expect(ranges[0]).toBe('bytes=0-11')
    const [, start = '', end = ''] = /^bytes=(\d+)-(\d+)$/.exec(ranges[1] ?? '') ?? []
    expect(Number(end) - Number(start) + 1).toBe(2048)
  })

  it('opens the sniffed NDPI as an image-only dataset', async () => {
    const url = `${origin}/files/slide`
    const fetcher = fileFetcher('/files/slide', ndpiFixtureFile())

    const dataset = await createSpatialDataset(url, { fetcher })

    expect(dataset).toBeInstanceOf(ImageOnlyDataset)
    expect((dataset as ImageOnlyDataset).imageUrl).toBe(url)
  })

  it('detects a PNG or a JPEG by its signature, from the header read alone', async () => {
    const png = encodeTestPng({
      width: 2,
      height: 2,
      colorType: 0,
      bitDepth: 8,
      samples: [0, 1, 2, 3],
    })
    // A JPEG's start-of-image marker and an APP0 segment's start.
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])

    for (const [path, file, imageKind] of [
      ['/files/photo', png, 'png'],
      ['/files/scan', jpeg, 'jpeg'],
    ] as const) {
      const fetcher = fileFetcher(path, file)

      await expect(
        detectSpatialDataset(`${origin}${path}`, { fetcher }),
      ).resolves.toMatchObject({
        platform: 'image',
        imageUrl: `${origin}${path}`,
        imageKind,
      })
      expect(
        rangeRequests(fetcher).map(([, init]) => new Headers(init?.headers).get('Range')),
      ).toEqual(['bytes=0-11'])
    }
  })

  it('detects another TIFF as a TIFF', async () => {
    const fetcher = fileFetcher('/files/scan', plainTiff)

    await expect(
      detectSpatialDataset(`${origin}/files/scan?download=1`, { fetcher }),
    ).resolves.toMatchObject({
      platform: 'image',
      imageUrl: `${origin}/files/scan?download=1`,
      imageKind: 'tiff',
    })
  })

  it('reads the file, not its #ifd=N view, and keeps the view in the image address', async () => {
    const fetcher = fileFetcher('/files/slide', ndpiFixtureFile())

    await expect(
      detectSpatialDataset(`${origin}/files/slide#ifd=3`, { fetcher }),
    ).resolves.toMatchObject({
      platform: 'image',
      imageUrl: `${origin}/files/slide#ifd=3`,
      imageKind: 'ndpi',
    })
    expect(rangeRequests(fetcher).map(([url]) => String(url))).toEqual([
      `${origin}/files/slide`,
      `${origin}/files/slide`,
    ])
  })

  it('makes no extra request for a dataset a layout probe finds', async () => {
    for (const [url, paths] of [
      [`${origin}/xenium/`, ['/xenium/experiment.xenium']],
      [`${origin}/atera/`, ['/atera/experiment.spatial']],
      [`${origin}/store.zarr`, ['/store.zarr/zarr.json']],
      [`${origin}/sample.h5ad`, ['/sample.h5ad']],
    ] as const) {
      const fetcher = fetcherForOkPaths(paths)

      await detectSpatialDataset(url, { fetcher })
      expect(rangeRequests(fetcher)).toEqual([])
    }
  })

  it('does not read a file that names its format by suffix', async () => {
    const fetcher = fileFetcher('/files/slide.ndpi', ndpiFixtureFile())

    await detectSpatialDataset(`${origin}/files/slide.ndpi`, { fetcher })
    await detectSpatialDataset(`${origin}/files/scan.tif`, { fetcher })
    expect(rangeRequests(fetcher)).toEqual([])
  })

  it('does not read an address whose folder listing shows it is a folder', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) =>
      new URL(String(input)).pathname === '/runs/run-1/'
        ? new Response(
            '<html><head><title>Index of /runs/run-1</title></head><body><a href="notes.txt">notes.txt</a></body></html>',
          )
        : new Response(null, { status: 404 }),
    ) as unknown as typeof fetch

    await expect(
      detectSpatialDataset(`${origin}/runs/run-1`, { fetcher }),
    ).resolves.toMatchObject({ platform: 'unknown' })
    expect(rangeRequests(fetcher)).toEqual([])
  })

  it('does not read an address with a trailing slash', async () => {
    const fetcher = fileFetcher('/files/slide', ndpiFixtureFile())

    await expect(
      detectSpatialDataset(`${origin}/files/slide/`, { fetcher }),
    ).resolves.toMatchObject({ platform: 'unknown' })
    expect(rangeRequests(fetcher)).toEqual([])
  })

  it('leaves a file that is not a TIFF unknown, with the probes it had', async () => {
    const text = new TextEncoder().encode('<!doctype html><title>Not a slide</title>')
    const fetcher = fileFetcher('/files/page', text)
    const without = await detectSpatialDataset(`${origin}/files/page/`, { fetcher })

    const detection = await detectSpatialDataset(`${origin}/files/page`, { fetcher })

    expect(detection.platform).toBe('unknown')
    expect(detection.checked).toEqual(without.checked)
    expect(rangeRequests(fetcher)).toHaveLength(1)
  })

  it('does not read on past a host that ignores Range', async () => {
    const fetcher = fileFetcher('/files/slide', ndpiFixtureFile(), 200)

    await expect(
      detectSpatialDataset(`${origin}/files/slide`, { fetcher }),
    ).resolves.toMatchObject({ platform: 'unknown' })
    expect(rangeRequests(fetcher)).toHaveLength(1)
  })

  it('stops when the detection is cancelled', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (new Headers(init?.headers).has('Range')) {
        controller.abort()
        throw new DOMException('Aborted', 'AbortError')
      }

      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch

    await expect(
      detectSpatialDataset(`${origin}/files/slide`, {
        fetcher,
        signal: controller.signal,
      }),
    ).rejects.toThrow()
  })
})
