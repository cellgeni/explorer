import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'
import { cachedSpatialDataset } from '../../datasets/datasetFactory'
import { dropDatasets } from '../../datasets/datasetCache'
import { createH5Bytes } from '../../test/h5Fixtures'
import {
  openPreviewSource,
  PREVIEW_MAX_WHOLE_FILE_BYTES,
  PreviewUnavailableError,
  type CollectionPreviewLoaders,
} from './collectionPreviewData'

// The H5 file worker reads a file by range with synchronous requests, which
// only a real worker can make. Here the in-process worker reads the test's
// bytes, and says which ranges.
const host = vi.hoisted(() => ({
  bytes: new Uint8Array(0) as Uint8Array<ArrayBufferLike>,
  rangeReads: [] as (readonly [number, number])[],
}))

vi.mock('../../data/h5WorkerFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/h5WorkerFile')>()

  return {
    ...actual,
    openH5WorkerFileFromUrl: (
      url: string,
      label: string,
      options: Parameters<typeof actual.openH5WorkerFileFromUrl>[2],
    ) =>
      actual.openH5WorkerFileFromUrl(url, label, {
        ...options,
        workerFactory: () =>
          actual.createInProcessH5Worker({
            createRangeRead: () => (start, end) => {
              host.rangeReads.push([start, end])
              return host.bytes.slice(start, end)
            },
          }),
      }),
  }
})

const URL_BIG = 'https://example.test/big.h5ad'
// Over the size a preview reads whole.
const PADDING_BYTES = PREVIEW_MAX_WHOLE_FILE_BYTES + 2 * 1024 * 1024

// Six cells, three genes, a CSR /X, and a `layers/padding` dataset written
// before the groups the viewer reads, which makes the file larger than a
// preview would download.
async function paddedH5ad(): Promise<Uint8Array<ArrayBufferLike>> {
  return createH5Bytes((file) => {
    file.create_group('layers').create_dataset({
      name: 'padding',
      data: new Uint8Array(PADDING_BYTES),
    })
    const obs = file.create_group('obs')
    obs.create_attribute('_index', 'cell_id')
    obs.create_attribute('column-order', ['cluster'])
    obs.create_dataset({
      name: 'cell_id',
      data: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'],
    })
    const cluster = obs.create_group('cluster')
    cluster.create_attribute('encoding-type', 'categorical')
    cluster.create_dataset({ name: 'categories', data: ['A', 'B'] })
    cluster.create_dataset({ name: 'codes', data: new Int8Array([0, 1, 0, 1, 0, 1]) })
    const varGroup = file.create_group('var')
    varGroup.create_attribute('_index', 'gene_ids')
    varGroup.create_dataset({ name: 'gene_ids', data: ['Actb', 'Gad1', 'Gapdh'] })
    file.create_group('obsm').create_dataset({
      name: 'X_spatial',
      data: new Float32Array([0, 0, 10, 0, 0, 10, 10, 10, 20, 0, 20, 10]),
      shape: [6, 2],
    })
    const x = file.create_group('X')
    x.create_attribute('encoding-type', 'csr_matrix')
    x.create_attribute('shape', new Int32Array([6, 3]))
    // c0: Actb 1, Gapdh 5; c1: Gad1 3; c2: Gad1 4, Gapdh 6; c3: Actb 7; c4: -; c5: Gapdh 2
    x.create_dataset({ name: 'data', data: new Float32Array([1, 5, 3, 4, 6, 7, 2]) })
    x.create_dataset({ name: 'indices', data: new Int32Array([0, 2, 1, 1, 2, 0, 2]) })
    x.create_dataset({ name: 'indptr', data: new Int32Array([0, 2, 3, 5, 6, 6, 7]) })
  })
}

interface WithEstimate {
  estimateGeneValuesRead(genes: readonly string[]): Promise<{ bytes?: number }>
}

interface Request {
  readonly method: string
  readonly range: string | null
}

// A host that answers HEAD with the file's size and Range requests with 206
// ('probe': only the one-byte Range probe), and notes every request.
function stubHost(options: { readonly answersRange: boolean | 'probe' }): Request[] {
  const requests: Request[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (...[, init]: Parameters<typeof fetch>) => {
      const method = init?.method ?? 'GET'
      const range = new Headers(init?.headers).get('range')
      requests.push({ method, range })

      if (method === 'HEAD') {
        return new Response(null, {
          headers: { 'content-length': String(host.bytes.byteLength) },
        })
      }

      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')

      if (
        match === null ||
        options.answersRange === false ||
        (options.answersRange === 'probe' && range !== 'bytes=0-0')
      ) {
        return new Response(host.bytes.slice())
      }

      const start = Number(match[1])
      const end = Math.min(Number(match[2]) + 1, host.bytes.byteLength)
      return new Response(host.bytes.slice(start, end), {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${end - 1}/${host.bytes.byteLength}`,
        },
      })
    }),
  )

  return requests
}

function previewLoaders(url = URL_BIG): CollectionPreviewLoaders {
  const detection = {
    platform: 'h5ad',
    baseUrl: url,
    h5adUrl: url,
    checked: [],
  } as SpatialDatasetDetection

  return {
    detectSpatialDataset: vi.fn(async () => detection),
    getSpatialDataset: cachedSpatialDataset,
    loadDatasetOverview: vi.fn(),
    loadGeneExpression: vi.fn(),
    loadAnnotations: vi.fn(),
  }
}

// Bytes the page asked the host for: Range requests, and those the file
// worker made.
function requestedBytes(requests: readonly Request[]): number {
  const fromRequests = requests.reduce((sum, { range }) => {
    const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
    return match === null ? sum : sum + Number(match[2]) - Number(match[1]) + 1
  }, 0)

  return (
    fromRequests + host.rangeReads.reduce((sum, [start, end]) => sum + end - start, 0)
  )
}

beforeEach(async () => {
  host.rangeReads.length = 0
  host.bytes = await paddedH5ad()
}, 60_000)

afterEach(() => {
  dropDatasets(URL_BIG)
  vi.unstubAllGlobals()
})

describe('a preview of a plain .h5ad over the size read whole', () => {
  it('reads only ranges of the file, and draws its cells, classes and genes', async () => {
    expect(host.bytes.byteLength).toBeGreaterThan(PREVIEW_MAX_WHOLE_FILE_BYTES)
    const requests = stubHost({ answersRange: true })
    const loaders = previewLoaders()
    const source = await openPreviewSource(URL_BIG, loaders)

    const cells = await source.cells()
    expect(cells.cellIds).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5'])
    expect([...cells.positions.slice(0, 4)]).toEqual([0, 0, 10, 0])

    const classes = await source.classes(cells, 'analysis:cluster')
    expect(classes.classes.map(({ label }) => label)).toEqual([
      'cluster: A',
      'cluster: B',
    ])

    const scores = await source.scores(cells, ['Gad1'], 'sum')
    expect(scores.ids).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5'])
    expect([...scores.scores]).toEqual([0, 3, 4, 0, 0, 0])
    // The reader covers the section's six cells, so (3 + 4) / 6 is its mean.
    expect(scores.meanExpression).toBeCloseTo(7 / 6)

    // No request for the file without a Range header but the size check.
    expect(
      requests.filter(({ method, range }) => method === 'GET' && range === null),
    ).toEqual([])
    expect(requests.filter(({ method }) => method === 'HEAD')).not.toHaveLength(0)
    // The page and its worker asked for a few ranges: a fraction of the file.
    const total = requestedBytes(requests)
    expect(total).toBeGreaterThan(0)
    expect(total).toBeLessThan(8 * 1024 * 1024)
    expect(total).toBeLessThan(host.bytes.byteLength / 8)

    // The main view's dataset is another instance, which keeps /X in its
    // worker; the preview's slices it per request.
    const preview = (await cachedSpatialDataset(URL_BIG, {
      boundedRead: true,
    })) as unknown as WithEstimate
    expect((await preview.estimateGeneValuesRead(['Gad1'])).bytes).toBeGreaterThan(0)
    const main = (await cachedSpatialDataset(URL_BIG)) as unknown as WithEstimate
    expect(main).not.toBe(preview)
    expect((await main.estimateGeneValuesRead(['Gad1'])).bytes).toBe(0)
  }, 60_000)

  it('is refused, with nothing downloaded whole, when the host ignores Range', async () => {
    const requests = stubHost({ answersRange: false })
    // The Range probe is shared per file, so this file is another one.
    const url = 'https://example.test/ignores-range.h5ad'
    const refusal = openPreviewSource(url, previewLoaders(url))
    await expect(refusal).rejects.toBeInstanceOf(PreviewUnavailableError)
    await expect(refusal).rejects.toThrow(/MiB file, read when opened$/)

    expect(
      requests.filter(({ method, range }) => method === 'GET' && range !== 'bytes=0-0'),
    ).toEqual([])
  })

  it('is refused, not downloaded whole, when only the Range probe is answered', async () => {
    const requests = stubHost({ answersRange: 'probe' })
    const url = 'https://example.test/probe-only.h5ad'
    const source = await openPreviewSource(url, previewLoaders(url))

    // The file worker's first range read gets the whole file (200), so the
    // file cannot be read by range; the preview then stops rather than
    // download it.
    const refusal = source.cells()
    await expect(refusal).rejects.toBeInstanceOf(PreviewUnavailableError)
    await expect(refusal).rejects.toThrow(/host does not answer range requests/)
    expect(
      requests.filter(({ method, range }) => method === 'GET' && range === null),
    ).toEqual([])
    dropDatasets(url)
  }, 60_000)
})
