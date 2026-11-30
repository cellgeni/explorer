import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runDatasetDiagnostics,
  summarizeDatasetDiagnostics,
  type DatasetDiagnosticCheck,
  type DatasetDiagnosticsReport,
} from './datasetDiagnostics'
import { createInProcessH5Worker } from './h5WorkerFile'
import type { SpatialDatasetDetection } from '../datasets/datasetFactory'
import {
  ANNDATA_ZARR_FIXTURE_ORIGIN,
  annDataZarrFixtureFetcher,
} from '../test/annDataZarrFixtures'
import { createH5Bytes } from '../test/h5Fixtures'
import { countingFetcher } from './annDataSchemaSources'
import { ICECHUNK_FIXTURE_ORIGIN, icechunkFixtureFetcher } from '../test/icechunkFixtures'
import { byteRangeFetcher, zipArchive } from '../test/zipFixtures'

// The schema checks of an AnnData table run on real files: the rich fixtures
// (src/test/fixtures/anndata-zarr/make_fixtures.py), tables built here, and
// the Icechunk fixtures.

const MIB = 1024 * 1024

afterEach(() => {
  vi.unstubAllGlobals()
})

function checksOf(
  report: DatasetDiagnosticsReport,
): ReadonlyMap<string, DatasetDiagnosticCheck> {
  return new Map(report.checks.map((check) => [check.id, check]))
}

function ids(report: DatasetDiagnosticsReport): string[] {
  return report.checks.map((check) => check.id)
}

describe('the schema checks of an AnnData Zarr store', () => {
  const url = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/rich.zarr`

  it('reads a store with consolidated metadata with no request for its nodes', async () => {
    const requests: string[] = []
    const report = await runDatasetDiagnostics(url, {
      fetcher: annDataZarrFixtureFetcher({ requests }),
    })
    const checks = checksOf(report)

    expect(ids(report)).toEqual([
      'dataset-layout',
      'anndata-zarr-store',
      'anndata-schema',
      'anndata-matrix',
      'anndata-dimensions',
      'anndata-index',
      'anndata-raw',
      'anndata-layers',
      'anndata-coordinates',
      'anndata-visium',
      'anndata-walk',
    ])
    expect(checks.get('anndata-zarr-store')).toMatchObject({
      status: 'pass',
      message: '57 groups and arrays (consolidated metadata); read the first chunk of /X',
    })
    expect(checks.get('anndata-schema')?.message).toBe(
      'Zarr v2 store, root encoding-type anndata, encoding-version 0.1.0.',
    )
    // A dense X chunked by cell: one cell is in one chunk.
    expect(checks.get('anndata-matrix')?.message).toBe(
      "/X is dense (array), 6 × 4, float32, in chunks of 2 cells × 4 genes; one cell's profile reads 1 chunk (32 B), within the 256 MiB limit. It is read in slices per request (96 B decoded).",
    )
    expect(checks.get('anndata-dimensions')?.message).toBe(
      '/obs has 6 rows and 6 columns (index _index); /var has 4 rows and 0 columns (index _index); both match /X (6 × 4).',
    )
    expect(checks.get('anndata-index')?.message).toBe(
      'obs: 6 names, all unique; var: 4 names, all unique.',
    )
    expect(checks.get('anndata-raw')?.message).toBe(
      '/raw/X is CSR sparse (csr_matrix), 6 × 5, float32. Its var count is 5, against 4 in /var.',
    )
    expect(checks.get('anndata-layers')?.message).toBe(
      '2 layers: counts (CSR sparse, 6 × 4, int32), lognorm (dense, 6 × 4, float32).',
    )
    expect(checks.get('anndata-coordinates')?.message).toBe(
      'Cells are placed by /obsm/spatial (6 × 2, float64). Other embeddings: X_scvi (6 × 3, float32), X_umap (6 × 2, float32).',
    )
    expect(checks.get('anndata-visium')?.message).toContain(
      '1 library. slide1: images hires (4 × 4 × 3), lowres (2 × 2 × 3); scale factors',
    )
    expect(checks.get('anndata-walk')?.message).toMatch(
      /^Opened from consolidated metadata: 57 groups and arrays in 3 requests \(16\.\d KiB\), with no request for the nodes themselves\. Opening then reads about 19 arrays \(19 chunks\)/,
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
    // Probing for layers and raw needs nothing the metadata does not hold.
    expect(requests.filter((path) => /\/(raw|layers)\//.test(path))).toEqual([])
  })

  it('looks for raw and layers in a walked store, with few requests', async () => {
    const requests: string[] = []
    const report = await runDatasetDiagnostics(url, {
      fetcher: annDataZarrFixtureFetcher({
        requests,
        hidden: ['/rich.zarr/.zmetadata'],
        listing: 'index page',
      }),
    })
    const checks = checksOf(report)

    expect(checks.get('anndata-zarr-store')?.message).toMatch(
      /^\d+ groups and arrays \(no consolidated metadata\); read the first chunk of \/X$/,
    )
    expect(checks.get('anndata-raw')?.message).toBe(
      '/raw/X is CSR sparse (csr_matrix), 6 × 5, float32. Its var count is 5, against 4 in /var.',
    )
    expect(checks.get('anndata-layers')?.message).toBe(
      '2 layers: counts (CSR sparse, 6 × 4, int32), lognorm (dense, 6 × 4, float32).',
    )
    expect(checks.get('anndata-walk')?.message).toMatch(
      /^No consolidated metadata, so the store was walked: \d+ groups and arrays in \d+ requests \(\d+\.\d KiB\), with obsm and uns\/spatial named by the index page\..* Looking for layers and raw took \d+ more requests\.$/,
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')

    // raw and layers were read by name or from the listing, not walked: no
    // array of raw/var's other columns, no layer chunk, no uns/spatial image.
    const probed = requests.filter((path) => /\/(raw|layers)\//.test(path))
    expect(probed.length).toBeGreaterThan(0)
    expect(
      probed.some((path) => /\/(counts|lognorm|data|indices|indptr)\/\d/.test(path)),
    ).toBe(false)
  })

  it('walks the raw and layers of a zipped store with its directory', async () => {
    const zipUrl = 'https://zips.test/rich.zip'
    const folder = join(process.cwd(), 'src/test/fixtures/anndata-zarr/rich.zarr')
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    const files = await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
        .filter((path) => path !== '.zmetadata')
        .map(async (path) => ({
          name: `rich.zarr/${path}`,
          data: new Uint8Array(await readFile(join(folder, path))),
        })),
    )
    const report = await runDatasetDiagnostics(zipUrl, {
      fetcher: byteRangeFetcher(new Map([[zipUrl, zipArchive(files)]])),
    })
    const checks = checksOf(report)

    expect(checks.get('anndata-raw')?.message).toBe(
      '/raw/X is CSR sparse (csr_matrix), 6 × 5, float32. Its var count is 5, against 4 in /var.',
    )
    expect(checks.get('anndata-layers')?.message).toBe(
      '2 layers: counts (CSR sparse, 6 × 4, int32), lognorm (dense, 6 × 4, float32).',
    )
    expect(checks.get('anndata-walk')?.message).toContain('named by the zip directory')
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('looks for at most 8 layers of a walked store', async () => {
    const requests: string[] = []
    const base = annDataZarrFixtureFetcher({
      requests,
      hidden: ['/rich.zarr/.zmetadata'],
      listing: 'index page',
    })
    // A host listing 12 more layers than the store has.
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await base(input, init)
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname

      if (path !== '/rich.zarr/layers/') {
        return response
      }

      const links = Array.from(
        { length: 12 },
        (_, index) => `<a href="more${index}/">x</a>`,
      )
      return new Response(
        (await response.text()).replace('</body>', `${links.join('')}</body>`),
      )
    }) as typeof fetch
    const report = await runDatasetDiagnostics(url, { fetcher })

    const named = new Set(
      requests.flatMap(
        (path) => /^\/rich\.zarr\/layers\/(more\d+)\//.exec(path)?.[1] ?? [],
      ),
    )

    // The listing gives counts, lognorm and the 12; the first 8 are looked for.
    expect([...named].sort()).toEqual([
      'more0',
      'more1',
      'more2',
      'more3',
      'more4',
      'more5',
    ])
    expect(checksOf(report).get('anndata-layers')?.message).toBe(
      '2 layers: counts (CSR sparse, 6 × 4, int32), lognorm (dense, 6 × 4, float32).',
    )
  })

  it('reads the metadata of a walked Zarr v3 store', async () => {
    const report = await runDatasetDiagnostics(
      `${ANNDATA_ZARR_FIXTURE_ORIGIN}/rich.v3.zarr`,
      {
        fetcher: annDataZarrFixtureFetcher({ listing: 'index page' }),
      },
    )
    const checks = checksOf(report)

    expect(checks.get('anndata-schema')?.message).toBe(
      'Zarr v3 store, root encoding-type anndata, encoding-version 0.1.0.',
    )
    expect(checks.get('anndata-raw')?.message).toContain('/raw/X is CSR sparse')
    expect(checks.get('anndata-layers')?.message).toContain('2 layers: counts')
    expect(checks.get('anndata-visium')?.status).toBe('pass')
  })

  it('says what a walked store with no folder listing could not be checked for', async () => {
    const report = await runDatasetDiagnostics(url, {
      fetcher: annDataZarrFixtureFetcher({ hidden: ['/rich.zarr/.zmetadata'] }),
    })
    const checks = checksOf(report)

    expect(checks.get('anndata-layers')?.message).toBe(
      'Not checked: a store without consolidated metadata names its layers only in a folder listing, and this host has none.',
    )
    expect(checks.get('anndata-visium')?.message).toBe(
      'Not checked: the libraries under uns/spatial are named only by a folder listing, and this host has none.',
    )
    // raw is found by its name; obsm holds only the names probed for.
    expect(checks.get('anndata-raw')?.message).toContain('/raw/X is CSR sparse')
    expect(checks.get('anndata-coordinates')?.message).toContain(
      'The host has no folder listing, so only the obsm names the viewer looks for',
    )
    expect(checks.get('anndata-walk')?.message).toContain(
      'with no folder listing, so only the obsm names the viewer looks for',
    )
  })

  it('follows the coordinate key a dataset manifest names', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'h5ad',
      baseUrl: url,
      h5adUrl: url,
      source: 'zarr',
      manifest: {
        platform: 'h5ad',
        url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/dataset.json`,
        rootUrl: ANNDATA_ZARR_FIXTURE_ORIGIN,
        files: { h5ad: { path: 'rich.zarr', url } },
        options: { coordinateKey: 'X_umap' },
      },
      checked: [],
    }
    const report = await runDatasetDiagnostics(url, {
      fetcher: annDataZarrFixtureFetcher(),
      detectDataset: async () => detection,
    })
    const checks = checksOf(report)

    expect(checks.get('anndata-coordinates')?.message).toBe(
      'Cells are placed by /obsm/X_umap (6 × 2, float32), the key the dataset manifest names. Other obsm matrices: spatial (6 × 2, float64), X_scvi (6 × 3, float32).',
    )
    // uns/spatial is read only for obsm spatial coordinates.
    expect(checks.get('anndata-visium')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining("this table's come from X_umap"),
    })
  })

  it('passes a dense X chunked by gene that is within the limit', async () => {
    const report = await runDatasetDiagnostics(
      `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      {
        fetcher: annDataZarrFixtureFetcher(),
      },
    )

    expect(checksOf(report).get('anndata-matrix')?.message).toBe(
      "/X is dense (array), 6 × 4, float32, in chunks of 6 cells × 2 genes; one cell's profile reads 2 chunks (96 B), within the 256 MiB limit. It is read in slices per request (96 B decoded).",
    )
  })

  // The hindlimb atlas, as `write_zarr` wrote it: 125,955 cells x 12,963
  // genes in chunks of every cell by 10 genes. The store is its metadata alone;
  // a chunk that is not there reads as the fill value.
  it('warns that a dense X chunked by gene gives no cell profile', async () => {
    const hindlimb = 'https://memory.test/hindlimb.zarr'
    const cells = 125_955
    const genes = 12_963
    const stringArray = (length: number) => ({
      zarr_format: 2,
      shape: [length],
      chunks: [length],
      dtype: '|O',
      compressor: null,
      filters: [{ id: 'vlen-utf8' }],
      fill_value: '',
      order: 'C',
    })
    const metadata: Record<string, unknown> = {
      '.zgroup': { zarr_format: 2 },
      '.zattrs': { 'encoding-type': 'anndata', 'encoding-version': '0.1.0' },
      'X/.zarray': {
        zarr_format: 2,
        shape: [cells, genes],
        chunks: [cells, 10],
        dtype: '<f4',
        compressor: null,
        filters: null,
        fill_value: 0,
        order: 'C',
      },
      'X/.zattrs': { 'encoding-type': 'array', 'encoding-version': '0.2.0' },
      'obs/.zgroup': { zarr_format: 2 },
      'obs/.zattrs': {
        _index: 'cell_id',
        'column-order': [],
        'encoding-type': 'dataframe',
      },
      'obs/cell_id/.zarray': stringArray(cells),
      'obs/cell_id/.zattrs': { 'encoding-type': 'string-array' },
      'var/.zgroup': { zarr_format: 2 },
      'var/.zattrs': {
        _index: 'gene',
        'column-order': [],
        'encoding-type': 'dataframe',
      },
      'var/gene/.zarray': stringArray(genes),
      'var/gene/.zattrs': { 'encoding-type': 'string-array' },
      'obsm/.zgroup': { zarr_format: 2 },
      'obsm/.zattrs': { 'encoding-type': 'dict' },
      'obsm/X_umap/.zarray': {
        zarr_format: 2,
        shape: [cells, 2],
        chunks: [cells, 2],
        dtype: '<f4',
        compressor: null,
        filters: null,
        fill_value: 0,
        order: 'C',
      },
      'obsm/X_umap/.zattrs': { 'encoding-type': 'array' },
    }
    const fetcher = (async (input: RequestInfo | URL) => {
      const key = new URL(input instanceof Request ? input.url : String(input)).pathname
        .replace('/hindlimb.zarr/', '')
        .replace(/^\//, '')

      return key === '.zmetadata'
        ? Response.json({ zarr_consolidated_format: 1, metadata })
        : new Response(null, { status: 404 })
    }) as typeof fetch

    const report = await runDatasetDiagnostics(hindlimb, {
      fetcher,
      detectDataset: async () => ({
        platform: 'h5ad' as const,
        baseUrl: hindlimb,
        h5adUrl: hindlimb,
        source: 'zarr' as const,
        checked: [],
      }),
    })
    const checks = checksOf(report)

    expect(checks.get('anndata-matrix')).toMatchObject({
      status: 'warning',
      required: true,
      message: expect.stringContaining(
        "in chunks of 125,955 cells × 10 genes (chunked by gene). One cell's profile would read 1,297 chunks holding 6.1 GiB of values, over the 256 MiB limit",
      ),
    })
    // 125,955 names are too many to read; 12,963 are few, but the chunk is not
    // in this store. Neither is a fault of the file: they are not checked.
    expect(checks.get('anndata-index')?.message).toMatch(
      /^obs: not checked, as 125,955 names is over the 20,000 read here; var: not checked \(.+\)\.$/,
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('1 warning')
  })
})

describe('the schema checks of an Icechunk repository', () => {
  it('describes the table from the repository snapshot', async () => {
    const report = await runDatasetDiagnostics(
      `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk`,
      {
        fetcher: icechunkFixtureFetcher(),
      },
    )
    const checks = checksOf(report)

    expect(checks.get('icechunk-repository')?.message).toBe(
      '25 groups and arrays; read the first chunk of /X/data',
    )
    expect(checks.get('anndata-schema')?.message).toBe(
      'Icechunk repository (Zarr v3), root encoding-type anndata, encoding-version 0.1.0.',
    )
    expect(checks.get('anndata-matrix')?.message).toBe(
      '/X is CSR sparse (csr_matrix), 6 × 4, float32, 12 stored values (50.0 % of the matrix). It is read in slices per request (96 B decoded).',
    )
    expect(checks.get('anndata-coordinates')?.message).toBe(
      'Cells are placed by /obsm/spatial (6 × 2, float64). Other embeddings: none.',
    )
    expect(checks.get('anndata-walk')?.message).toBe(
      "The repository's snapshot lists 25 groups and arrays, so the walk makes no metadata requests. Opening then reads about 9 arrays (9 chunks) of obs, var, /obsm/spatial, /X/indptr and the Visium scale factors, each array through a chunk manifest.",
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('checks the table of a repository that only references an .h5ad file', async () => {
    const report = await runDatasetDiagnostics(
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

    expect(ids(report)).toContain('anndata-matrix')
    expect(checksOf(report).get('anndata-matrix')?.message).toContain(
      '/X is CSR sparse (csr_matrix), 6 × 4',
    )
  })

  it('checks the table from the snapshot where a chunk file is out of reach', async () => {
    const report = await runDatasetDiagnostics(
      `${ICECHUNK_FIXTURE_ORIGIN}/moved.h5ad.icechunk`,
      {
        fetcher: icechunkFixtureFetcher({
          aliases: { '/moved.h5ad.icechunk': '/tiny.h5ad.icechunk' },
        }),
      },
    )
    const checks = checksOf(report)

    // The first chunk of /X comes from the .h5ad, which is not served.
    expect(checks.get('icechunk-repository')?.status).toBe('fail')
    expect(checks.get('anndata-matrix')?.message).toContain(
      '/X is CSR sparse (csr_matrix), 6 × 4',
    )
    // The names are stored in the repository itself.
    expect(checks.get('anndata-index')?.message).toBe(
      'obs: 6 names, all unique; var: 4 names, all unique.',
    )
  })
})

// An .h5ad file: HDF5, read by range in an H5 file worker.

interface H5adSpec {
  readonly obsNames?: readonly string[]
  readonly varNames?: readonly string[]
  // /X's shape, when it is not obs × var.
  readonly xShape?: readonly [number, number]
  // Bytes of a layers/padding dataset, so the file is larger than the first
  // request and the walk can be seen to skip it.
  readonly padding?: number
}

async function createH5ad(spec: H5adSpec = {}): Promise<Uint8Array> {
  const obsNames = spec.obsNames ?? ['cell-a', 'cell-b', 'cell-c', 'cell-d']
  const varNames = spec.varNames ?? ['Actb', 'Gad1', 'Gapdh']
  const [rows, cols] = spec.xShape ?? [obsNames.length, varNames.length]

  return createH5Bytes((file) => {
    if (spec.padding !== undefined) {
      file
        .create_group('layers')
        .create_dataset({ name: 'padding', data: new Uint8Array(spec.padding) })
    }

    file.create_attribute('encoding-type', 'anndata')
    file.create_attribute('encoding-version', '0.1.0')
    const obs = file.create_group('obs')
    obs.create_attribute('_index', 'cell_id')
    obs.create_attribute('column-order', ['score'])
    obs.create_dataset({ name: 'cell_id', data: [...obsNames] })
    obs.create_dataset({ name: 'score', data: new Float32Array(obsNames.length) })
    const vars = file.create_group('var')
    vars.create_attribute('_index', 'gene_ids')
    vars.create_dataset({ name: 'gene_ids', data: [...varNames] })
    file.create_group('obsm').create_dataset({
      name: 'spatial',
      data: new Float32Array(obsNames.length * 2),
      shape: [obsNames.length, 2],
    })
    file.create_dataset({
      name: 'X',
      data: new Float32Array(rows * cols),
      shape: [rows, cols],
    })
  })
}

// Serves `bytes` at any URL by range through a stubbed global fetch (the H5
// file worker reads with it), and starts in-process workers that read the
// file's ranges as the real worker does.
function stubH5adHost(bytes: Uint8Array) {
  const rangeReads: (readonly [number, number])[] = []
  const requests: { method: string; range: string | null }[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const range = new Headers(init?.headers).get('range')
      requests.push({ method, range })

      if (method === 'HEAD') {
        return new Response(null, {
          headers: { 'content-length': String(bytes.byteLength) },
        })
      }

      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')

      if (match === null) {
        return new Response(bytes.slice())
      }

      const start = Number(match[1])
      const end = Math.min(Number(match[2]) + 1, bytes.byteLength)

      return new Response(bytes.slice(start, end), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end - 1}/${bytes.byteLength}` },
      })
    }),
  )

  return {
    rangeReads,
    requests,
    h5WorkerFactory: () =>
      createInProcessH5Worker({
        createRangeRead: () => (start, end) => {
          rangeReads.push([start, end])
          return bytes.slice(start, end)
        },
      }),
  }
}

async function diagnoseH5ad(
  bytes: Uint8Array,
  detection: { readonly byteLength?: number } = {},
): Promise<{
  readonly report: DatasetDiagnosticsReport
  readonly host: ReturnType<typeof stubH5adHost>
}> {
  const url = 'https://example.test/run.h5ad'
  const host = stubH5adHost(bytes)
  const report = await runDatasetDiagnostics(url, {
    detectDataset: async () => ({
      platform: 'h5ad' as const,
      baseUrl: url,
      h5adUrl: url,
      ...detection,
      checked: [],
    }),
    rangeValidator: async () => undefined,
    h5WorkerFactory: host.h5WorkerFactory,
  })

  return { report, host }
}

describe('the schema checks of an .h5ad file', () => {
  it('reads an .h5ad written by anndata, with raw, layers and a Visium layout', async () => {
    const bytes = new Uint8Array(
      await readFile(join(process.cwd(), 'src/test/fixtures/anndata-zarr/rich.h5ad')),
    )
    const { report } = await diagnoseH5ad(bytes)
    const checks = checksOf(report)

    expect(ids(report)).toEqual([
      'dataset-layout',
      'h5ad-file',
      'anndata-schema',
      'anndata-matrix',
      'anndata-dimensions',
      'anndata-index',
      'anndata-raw',
      'anndata-layers',
      'anndata-coordinates',
      'anndata-visium',
      'anndata-walk',
    ])
    expect(checks.get('anndata-schema')?.message).toBe(
      'H5AD file, root encoding-type anndata, encoding-version 0.1.0.',
    )
    // The element type comes from reading the first value.
    expect(checks.get('anndata-matrix')?.message).toBe(
      '/X is dense (array), 6 × 4, float32. It is read whole at load (96 B decoded).',
    )
    expect(checks.get('anndata-dimensions')?.message).toBe(
      '/obs has 6 rows and 6 columns (index _index); /var has 4 rows and 0 columns (index _index); both match /X (6 × 4).',
    )
    // Written with pandas 3, the indexes are nullable string arrays.
    expect(checks.get('anndata-index')?.message).toBe(
      'obs: 6 names, all unique; var: 4 names, all unique.',
    )
    expect(checks.get('anndata-raw')?.message).toBe(
      '/raw/X is CSR sparse (csr_matrix), 6 × 5, float32. Its var count is 5, against 4 in /var.',
    )
    expect(checks.get('anndata-layers')?.message).toBe(
      '2 layers: counts (CSR sparse, 6 × 4), lognorm (dense, 6 × 4).',
    )
    expect(checks.get('anndata-coordinates')?.message).toBe(
      'Cells are placed by /obsm/spatial (6 × 2). Other embeddings: X_scvi (6 × 3), X_umap (6 × 2).',
    )
    expect(checks.get('anndata-visium')?.message).toContain(
      '1 library. slide1: images hires (4 × 4 × 3), lowres (2 × 2 × 3)',
    )
    // Under 1 MiB, the first request held the whole file.
    expect(bytes.byteLength).toBeLessThan(MIB)
    expect(checks.get('anndata-walk')?.message).toBe(
      'Walked 13 groups and 24 datasets (X, obs, var, obsm, uns/spatial, uns/spatialdata_attrs, uns/*_colors), with the whole file read in the first request.',
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('counts the range requests of the walk, which skips what the viewer does not read', async () => {
    const padding = 3 * MIB
    const bytes = await createH5ad({ padding })
    const { report, host } = await diagnoseH5ad(bytes)
    const walk = checksOf(report).get('anndata-walk')
    const rangeBytes = host.rangeReads.reduce((sum, [start, end]) => sum + end - start, 0)

    expect(bytes.byteLength).toBeGreaterThan(3 * MIB)
    expect(walk?.status).toBe('pass')
    expect(walk?.message).toMatch(
      /^Walked 3 groups and 5 datasets \(X, obs, var, obsm, uns\/spatial, uns\/spatialdata_attrs, uns\/\*_colors\) in \d+ range requests? \([\d.]+ (?:KiB|MiB)\) of a 3(?:\.\d)? MiB file\./,
    )

    // The first request, which reads the start of the file, and the reads
    // that followed it; the padding is never read.
    const [, requests = 0, size = 0, unit = ''] =
      /in (\d+) range requests? \(([\d.]+) (KiB|MiB)\)/.exec(walk?.message ?? '') ?? []
    const walkedBytes = Number(size) * (unit === 'MiB' ? MIB : 1024)

    expect(Number(requests)).toBeGreaterThanOrEqual(2)
    expect(Number(requests)).toBeLessThanOrEqual(1 + host.rangeReads.length)
    expect(walkedBytes).toBeGreaterThanOrEqual(MIB)
    expect(walkedBytes).toBeLessThan(2 * MIB)
    expect(rangeBytes).toBeLessThan(MIB)
    expect(checksOf(report).get('anndata-matrix')?.message).toContain(
      'The file is downloaded whole, being no more than 64 MiB.',
    )
  })

  it('fails when /X is not observations × variables', async () => {
    const { report } = await diagnoseH5ad(await createH5ad({ xShape: [5, 3] }))
    const checks = checksOf(report)

    expect(checks.get('anndata-dimensions')).toMatchObject({
      status: 'fail',
      required: true,
      message:
        '/X is 5 × 3 but /obs has 4 rows and /var has 3 rows; the viewer refuses a matrix whose shape is not observations × variables.',
    })
    expect(summarizeDatasetDiagnostics(report)).toBe('1 failed, 0 warnings')
  })

  it('warns about repeated and empty names the viewer renames', async () => {
    const { report } = await diagnoseH5ad(
      await createH5ad({
        obsNames: ['cell-a', 'cell-b', 'cell-a', ''],
        varNames: ['Actb', 'Gad1', 'Gad1'],
      }),
    )

    expect(checksOf(report).get('anndata-index')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'obs: of 4 names, 1 repeat an earlier name and 1 are empty; var: of 3 names, 1 repeat an earlier name.',
      ),
    })
  })

  it('leaves the schema unchecked where the file cannot be read by range', async () => {
    const bytes = await createH5ad()
    const url = 'https://example.test/run.h5ad'
    // No range reader here, as in a browser with no Worker.
    stubH5adHost(bytes)
    const report = await runDatasetDiagnostics(url, {
      detectDataset: async () => ({
        platform: 'h5ad' as const,
        baseUrl: url,
        h5adUrl: url,
        checked: [],
      }),
      rangeValidator: async () => undefined,
    })

    expect(ids(report)).toEqual(['dataset-layout', 'h5ad-file', 'anndata-schema'])
    expect(checksOf(report).get('anndata-schema')).toMatchObject({
      status: 'warning',
      required: false,
      message: expect.stringContaining(
        'Not checked: H5AD file cannot be read by range here. The schema is read by range',
      ),
    })
  })

  it('does not read the schema of a file on a host without Range support', async () => {
    const url = 'https://example.test/run.h5ad'
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? new Response(null, { headers: { 'Content-Length': '4096' } })
        : new Response(new Uint8Array(8)),
    ) as unknown as typeof fetch
    const report = await runDatasetDiagnostics(url, {
      fetcher,
      detectDataset: async () => ({
        platform: 'h5ad' as const,
        baseUrl: url,
        h5adUrl: url,
        checked: [],
      }),
    })

    expect(ids(report)).toEqual(['dataset-layout', 'h5ad-file'])
    expect(checksOf(report).get('h5ad-file')?.status).toBe('warning')
  })

  // A file over 64 MiB is read by range, so one that cannot be opened that way
  // cannot be opened by the viewer either; a smaller one is downloaded instead.
  it('fails for a file over the range threshold that cannot be opened by range', async () => {
    const garbage = new Uint8Array(2 * MIB).fill(7)
    const large = await diagnoseH5ad(garbage, { byteLength: 100 * MIB })
    const small = await diagnoseH5ad(garbage, { byteLength: 10 * MIB })

    expect(checksOf(large.report).get('anndata-schema')).toMatchObject({
      status: 'fail',
      required: true,
      message: expect.stringContaining('The file could not be opened by range:'),
    })
    expect(checksOf(small.report).get('anndata-schema')).toMatchObject({
      status: 'warning',
      required: false,
    })
  })
})

describe('countingFetcher', () => {
  it('counts requests and the bytes of their bodies once read', async () => {
    const use = { requests: 0, bytes: 0 }
    const fetcher = countingFetcher(
      async (input) =>
        String(input).endsWith('missing')
          ? new Response(null, { status: 404 })
          : new Response(new Uint8Array(100), {
              status: 206,
              headers: { 'Content-Range': 'bytes 0-99/200' },
            }),
      use,
    )

    const found = await fetcher('https://example.test/a')
    await fetcher('https://example.test/missing')
    expect(use).toEqual({ requests: 2, bytes: 0 })

    expect((await found.arrayBuffer()).byteLength).toBe(100)
    expect(found.status).toBe(206)
    expect(found.headers.get('Content-Range')).toBe('bytes 0-99/200')
    expect(use).toEqual({ requests: 2, bytes: 100 })
  })
})
