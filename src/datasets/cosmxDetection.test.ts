import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setDatasetManifest } from '../data/datasetFiles'
import { clearFolderListings } from '../data/folderListing'
import { clearHostResponses } from '../data/hostResponses'
import { CosmxDataset } from './cosmxDataset'
import {
  clearDatasetDetections,
  createSpatialDataset,
  detectSpatialDataset,
} from './datasetFactory'
import { dropDatasets } from './datasetCache'
import { LEGACY_RUN, cosmxRunFiles } from '../test/cosmxFixtures'

const ROOT = 'https://example.test/cosmx'

// Serves paths under the host, files with their length; anything else 404s.
function hostFetcher(
  files: Readonly<Record<string, string | Uint8Array>>,
  pages: Readonly<Record<string, string>> = {},
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const page = pages[url.pathname]

    if (page !== undefined) {
      return new Response(page, { headers: { 'Content-Type': 'text/html' } })
    }

    const file = files[url.pathname]

    if (file === undefined) {
      return new Response(null, { status: 404 })
    }

    const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file

    return new Response(init?.method === 'HEAD' ? null : bytes.slice(), {
      headers: { 'Content-Length': String(bytes.byteLength) },
    })
  }) as unknown as typeof fetch
}

function filesAt(folder: string, prefix: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(cosmxRunFiles(prefix, LEGACY_RUN)).map(([name, text]) => [
      `${folder}/${name}`,
      text,
    ]),
  )
}

function listing(folder: string, names: readonly string[]): string {
  return `<html><head><title>Index of ${folder}</title></head><body>${names
    .map((name) => `<a href="${name}">${name}</a>`)
    .join('')}</body></html>`
}

function requested(fetcher: typeof fetch): string[] {
  return vi.mocked(fetcher).mock.calls.map(([input]) => new URL(String(input)).pathname)
}

afterEach(() => {
  clearFolderListings()
  clearHostResponses()
  clearDatasetDetections()
  dropDatasets(`${ROOT}/Run1_exprMat_file.csv`)
  dropDatasets(`${ROOT}/explorer.json`)
})

describe('CosMx detection', () => {
  it('opens a run from any of its flat files, finding the others beside it', async () => {
    const { '/cosmx/Run1-polygons.csv': polygons, ...files } = filesAt('/cosmx', 'Run1')
    const gzipped = gzipSync(polygons ?? '')
    const fetcher = hostFetcher({ ...files, '/cosmx/Run1-polygons.csv.gz': gzipped })

    for (const name of ['Run1_exprMat_file.csv', 'Run1_metadata_file.csv?sig=1']) {
      await expect(
        detectSpatialDataset(`${ROOT}/${name}`, { fetcher }),
      ).resolves.toMatchObject({
        platform: 'cosmx',
        baseUrl: `${ROOT}/${name}`,
        files: {
          exprMat: `${ROOT}/Run1_exprMat_file.csv${name.endsWith('=1') ? '?sig=1' : ''}`,
          metadata: `${ROOT}/Run1_metadata_file.csv${name.endsWith('=1') ? '?sig=1' : ''}`,
          // Looked for plain first, then gzipped.
          polygons: `${ROOT}/Run1-polygons.csv.gz${name.endsWith('=1') ? '?sig=1' : ''}`,
          polygonsByteLength: gzipped.byteLength,
          fovPositions: `${ROOT}/Run1_fov_positions_file.csv${name.endsWith('=1') ? '?sig=1' : ''}`,
        },
      })
    }

    const dataset = await createSpatialDataset(`${ROOT}/Run1_exprMat_file.csv`, {
      fetcher,
    })
    expect(dataset).toBeInstanceOf(CosmxDataset)
    await expect((dataset as CosmxDataset).summary()).resolves.toMatchObject({
      cellCount: 3,
      pixelSize: { source: 'unknown' },
      polygons: { fileName: 'Run1-polygons.csv.gz' },
    })
  })

  it('needs the count matrix and the metadata', async () => {
    const { '/cosmx/Run1_metadata_file.csv': _metadata, ...files } = filesAt(
      '/cosmx',
      'Run1',
    )
    void _metadata

    await expect(
      detectSpatialDataset(`${ROOT}/Run1_exprMat_file.csv`, {
        fetcher: hostFetcher(files),
      }),
    ).resolves.toMatchObject({ platform: 'unknown' })
  })

  it('opens a folder whose index page lists one run, without probing for others', async () => {
    const files = filesAt('/cosmx', 'Run1')
    const fetcher = hostFetcher(files, {
      '/cosmx/': listing(
        '/cosmx',
        Object.keys(files).map((path) => path.slice('/cosmx/'.length)),
      ),
    })

    await expect(detectSpatialDataset(`${ROOT}/`, { fetcher })).resolves.toMatchObject({
      platform: 'cosmx',
      baseUrl: ROOT,
      files: {
        exprMat: 'Run1_exprMat_file.csv',
        metadata: 'Run1_metadata_file.csv',
        polygons: 'Run1-polygons.csv',
        fovPositions: 'Run1_fov_positions_file.csv',
      },
    })
    // The listing answers for the gzipped names, which are not asked for.
    expect(requested(fetcher).filter((path) => path.endsWith('.gz'))).toEqual([])
  })

  it('leaves out a file the index page lists as a folder', async () => {
    const { '/cosmx/Run1-polygons.csv': _polygons, ...files } = filesAt('/cosmx', 'Run1')
    void _polygons
    const names = Object.keys(files).map((path) => path.slice('/cosmx/'.length))
    const fetcher = hostFetcher(
      {
        ...files,
        '/cosmx/Run1-polygons.csv': '<html>Index of /cosmx/Run1-polygons.csv</html>',
      },
      { '/cosmx/': listing('/cosmx', [...names, 'Run1-polygons.csv/']) },
    )
    const detection = await detectSpatialDataset(`${ROOT}/Run1_exprMat_file.csv`, {
      fetcher,
    })

    expect(detection).toMatchObject({ platform: 'cosmx' })
    expect(detection.platform === 'cosmx' ? detection.files.polygons : null).toBe(
      undefined,
    )
    expect(requested(fetcher)).not.toContain('/cosmx/Run1-polygons.csv')
  })

  it('names the runs of a folder that lists several', async () => {
    const files = { ...filesAt('/cosmx', 'RunB'), ...filesAt('/cosmx', 'RunA') }
    const fetcher = hostFetcher(files, {
      '/cosmx/': listing(
        '/cosmx',
        Object.keys(files).map((path) => path.slice('/cosmx/'.length)),
      ),
    })

    await expect(detectSpatialDataset(ROOT, { fetcher })).rejects.toMatchObject({
      name: 'CosmxRunChoiceError',
      runs: ['RunA', 'RunB'],
      message: expect.stringContaining(`${ROOT}/RunA_exprMat_file.csv`) as unknown,
    })
  })

  it('reads a manifest, finding unnamed files beside the count matrix', async () => {
    const manifestUrl = `${ROOT}/explorer.json`
    const manifest = {
      version: 1,
      platform: 'cosmx',
      root: 'data/',
      files: {
        exprMat: 'Run1_exprMat_file.csv',
        metadata: 'Run1_metadata_file.csv',
        fovPositions: null,
      },
      options: { micronsPerPixel: 0.5 },
    }
    const fetcher = hostFetcher({
      ...filesAt('/cosmx/data', 'Run1'),
      '/cosmx/explorer.json': JSON.stringify(manifest),
    })

    try {
      await expect(detectSpatialDataset(manifestUrl, { fetcher })).resolves.toMatchObject(
        {
          platform: 'cosmx',
          files: {
            exprMat: 'Run1_exprMat_file.csv',
            metadata: 'Run1_metadata_file.csv',
            polygons: 'Run1-polygons.csv',
          },
        },
      )
      expect(requested(fetcher)).not.toContain('/cosmx/data/Run1_fov_positions_file.csv')

      const dataset = (await createSpatialDataset(manifestUrl, {
        fetcher,
      })) as CosmxDataset
      await expect(dataset.summary()).resolves.toMatchObject({
        pixelSize: { micronsPerPixel: 0.5, source: 'manifest' },
      })
      expect((await dataset.overview())[0]?.position).toEqual({ x: 55, y: -110 })

      const missing = hostFetcher({ '/cosmx/explorer.json': JSON.stringify(manifest) })
      await expect(
        detectSpatialDataset(manifestUrl, { fetcher: missing }),
      ).rejects.toThrow(
        /"files.exprMat" \(.*Run1_exprMat_file.csv\) is not readable \(HTTP 404\)/,
      )
    } finally {
      setDatasetManifest(manifestUrl, undefined)
    }
  })

  it('opens an address with the CosMx reader chosen', async () => {
    const fetcher = hostFetcher(filesAt('/cosmx', 'Run1'))

    await expect(
      detectSpatialDataset(`${ROOT}/Run1_metadata_file.csv`, {
        fetcher,
        reader: 'cosmx',
      }),
    ).resolves.toMatchObject({ platform: 'cosmx' })
    await expect(
      detectSpatialDataset(`${ROOT}/elsewhere`, { fetcher, reader: 'cosmx' }),
    ).resolves.toMatchObject({ platform: 'unknown' })
  })
})
