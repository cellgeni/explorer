import { describe, expect, it, vi } from 'vitest'
import { loadDatasetAnalysisEmbeddings } from './analysisEmbeddings'
import { runDatasetDiagnostics, summarizeDatasetDiagnostics } from './datasetDiagnostics'
import {
  setSpatialDataSelection,
  type SpatialDatasetDetection,
} from '../datasets/datasetFactory'
import { setDatasetManifest } from './datasetFiles'
import { clearHostResponses, noteReadableResponse } from './hostResponses'
import {
  ANNDATA_ZARR_FIXTURE_ORIGIN,
  annDataZarrFixtureFetcher,
} from '../test/annDataZarrFixtures'
import {
  ICECHUNK_FIXTURE_ORIGIN,
  icechunkFixtureFetcher,
  type IcechunkFixtureRequest,
} from '../test/icechunkFixtures'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'

describe('runDatasetDiagnostics', () => {
  // Image-only datasets fell through to the Xenium checks (EXP-225).
  it('checks a TIFF image by byte ranges, not as a Xenium run', async () => {
    const imageUrl = 'https://example.test/slides/section-1.ome.tif'
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }))
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics(imageUrl, {
      detectDataset: vi.fn(async () => ({
        platform: 'image' as const,
        baseUrl: imageUrl,
        imageUrl,
        imageKind: 'tiff' as const,
        checked: [],
      })),
      fetcher: fetcher as unknown as typeof fetch,
      rangeValidator,
    })

    expect(report.platform).toBe('image')
    expect(report.checks.map((check) => [check.id, check.status, check.message])).toEqual(
      [
        ['dataset-layout', 'pass', 'Detected TIFF image'],
        ['image-file', 'pass', 'Byte-range readable'],
      ],
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      imageUrl,
      expect.objectContaining({ label: 'TIFF image' }),
    )
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads the multiscale metadata of an OME-Zarr image', async () => {
    const imageUrl = 'https://example.test/images/section.ome.zarr'
    const files: Record<string, unknown> = {
      '.zgroup': { zarr_format: 2 },
      '.zattrs': {
        multiscales: [
          {
            version: '0.4',
            axes: [
              { name: 'y', type: 'space' },
              { name: 'x', type: 'space' },
            ],
            datasets: [
              {
                path: '0',
                coordinateTransformations: [{ type: 'scale', scale: [1, 1] }],
              },
            ],
          },
        ],
      },
    }
    // The Zarr store fetches Requests.
    const fetcher = vi.fn(async (input: URL | RequestInfo) => {
      const url = input instanceof Request ? input.url : String(input)
      const path = url.slice(imageUrl.length + 1)
      return path in files
        ? new Response(JSON.stringify(files[path]))
        : new Response(null, { status: 404 })
    }) as unknown as typeof fetch
    const detectDataset = vi.fn(async () => ({
      platform: 'image' as const,
      baseUrl: imageUrl,
      imageUrl,
      imageKind: 'ome-zarr' as const,
      checked: [],
    }))

    const report = await runDatasetDiagnostics(imageUrl, { detectDataset, fetcher })
    expect(report.checks.map((check) => [check.id, check.status, check.message])).toEqual(
      [
        ['dataset-layout', 'pass', 'Detected OME-Zarr image'],
        ['image-file', 'pass', 'Multiscale image metadata readable'],
      ],
    )

    delete files['.zattrs']
    const missing = await runDatasetDiagnostics(imageUrl, { detectDataset, fetcher })
    expect(missing.checks.at(-1)).toMatchObject({ id: 'image-file', status: 'fail' })
  })

  // A missing or blocked address read "Unsupported dataset layout", the
  // message for a layout the app does not read (EXP-226).
  it('says why detection found no dataset', async () => {
    const baseUrl = 'https://example.test/typo'
    const probes = (error: { status?: number; error?: string }) =>
      ['experiment.xenium', 'cells.parquet'].map((path) => ({
        path,
        url: `${baseUrl}/${path}`,
        ok: false,
        ...error,
      }))
    const diagnose = (checked: SpatialDatasetDetection['checked']) =>
      runDatasetDiagnostics(baseUrl, {
        detectDataset: vi.fn(async () => ({
          platform: 'unknown' as const,
          baseUrl,
          checked,
        })),
      })

    expect((await diagnose(probes({ status: 404 }))).checks).toEqual([
      expect.objectContaining({
        id: 'dataset-layout',
        status: 'fail',
        message: 'None of the 2 expected files were found at this address.',
      }),
    ])
    expect(
      (await diagnose(probes({ error: 'TypeError: Failed to fetch' }))).checks[0]
        ?.message,
    ).toMatch(/^The browser got no response\./)
    expect(
      (
        await diagnose([
          {
            path: 'cells.parquet',
            url: `${baseUrl}/cells.parquet`,
            ok: true,
            status: 200,
          },
        ])
      ).checks[0]?.message,
    ).toBe('Found cells.parquet, but not a dataset layout the app reads.')
  })

  // EBI FTP sends no CORS headers with its 404s, so a GET for a missing file
  // fails like a network error (EXP-231).
  it('reports a GET check that fails without a response as a likely missing file', async () => {
    const baseUrl = 'https://hides-errors.test/run'
    noteReadableResponse(`${baseUrl}/cells.parquet`, 206)
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch

    try {
      const report = await runDatasetDiagnostics(baseUrl, {
        detectDataset: vi.fn(async () => ({
          platform: 'xenium' as const,
          baseUrl,
          checked: [],
        })),
        fetcher,
        rangeValidator: vi.fn(async () => undefined),
      })

      expect(
        report.checks.find((check) => check.id === 'experiment-manifest'),
      ).toMatchObject({
        status: 'fail',
        message: expect.stringContaining('most likely missing'),
      })
    } finally {
      clearHostResponses()
    }
  })

  // An Icechunk repository keeps chunks where its manifests say; HEADs at
  // their keys found none (EXP-227).
  it('reads the table chunks of a SpatialData Icechunk repository through its store', async () => {
    const requests: IcechunkFixtureRequest[] = []
    const report = await runDatasetDiagnostics(
      `${ICECHUNK_FIXTURE_ORIGIN}/spatialdata.icechunk`,
      { fetcher: icechunkFixtureFetcher({ requests }) },
    )
    const chunks = report.checks.find((check) => check.id === 'spatialdata-table-chunks')

    expect(chunks?.status).not.toBe('fail')
    expect(
      requests.filter(
        ({ method, path }) => method === 'HEAD' && path.includes('/tables/'),
      ),
    ).toEqual([])
  })

  // The first 2,000 chunks were all of X, so a missing obs index chunk, which
  // the viewer cannot read past, was never probed (EXP-227).
  it('probes string-array chunks first and counts every table chunk', async () => {
    const storeUrl = 'https://example.test/big-table.sdata.zarr'
    const array = (dtype: string, shape: number[], chunks: number[], extra = {}) => ({
      zarr_format: 2,
      shape,
      chunks,
      dtype,
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
      ...extra,
    })
    const metadata = {
      zarr_consolidated_format: 1,
      metadata: {
        '.zgroup': { zarr_format: 2 },
        'tables/table/.zgroup': { zarr_format: 2 },
        'tables/table/.zattrs': { region: 'cells', instance_key: 'cell_id' },
        'tables/table/X/.zgroup': { zarr_format: 2 },
        'tables/table/X/data/.zarray': array('<f4', [2_100], [1]),
        'tables/table/obs/.zgroup': { zarr_format: 2 },
        'tables/table/obs/_index/.zarray': array('|O', [4], [4], {
          filters: [{ id: 'vlen-utf8' }],
        }),
      },
    }
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.endsWith('/zmetadata')) return Response.json(metadata)
      if (url.includes('/obs/_index/')) return new Response(null, { status: 404 })
      return new Response(null, { status: init?.method === 'HEAD' ? 200 : 404 })
    }) as unknown as typeof fetch

    const report = await runDatasetDiagnostics(storeUrl, {
      fetcher,
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: storeUrl,
        spatialDataUrl: storeUrl,
        checked: [],
      })),
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks.find((check) => check.id === 'spatialdata-table-chunks'),
    ).toMatchObject({
      status: 'fail',
      message: expect.stringMatching(
        /^1 of 2,000 sampled of 2,101 table chunks missing or unreadable: tables\/table\/obs\/_index\/0 \(HTTP 404\)/,
      ),
    })
  })

  // Beyond 2,000 chunks the first 2,000 were probed, so an upload cut off in
  // a later array passed.
  it('spreads the probes of a large table over every array', async () => {
    const storeUrl = 'https://example.test/huge-table.sdata.zarr'
    const array = (shape: number) => ({
      zarr_format: 2,
      shape: [shape],
      chunks: [1],
      dtype: '<f4',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    })
    const metadata = {
      zarr_consolidated_format: 1,
      metadata: {
        '.zgroup': { zarr_format: 2 },
        'tables/table/.zgroup': { zarr_format: 2 },
        'tables/table/.zattrs': { region: 'cells', instance_key: 'cell_id' },
        'tables/table/X/.zgroup': { zarr_format: 2 },
        'tables/table/X/data/.zarray': array(3_000),
        'tables/table/X/indices/.zarray': array(3_000),
        'tables/table/obs/.zgroup': { zarr_format: 2 },
        'tables/table/obs/area/.zarray': array(10),
      },
    }
    const probed: string[] = []
    // The upload stopped part way through X/data and again at the end of
    // X/indices.
    const missing = (key: string) => {
      const [, name, index] = /\/X\/(data|indices)\/(\d+)$/.exec(key) ?? []
      const chunk = Number(index)
      return name === 'data' ? chunk >= 1_500 && chunk < 1_520 : chunk === 2_999
    }
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.endsWith('/zmetadata')) return Response.json(metadata)
      if (init?.method !== 'HEAD') return new Response(null, { status: 404 })
      probed.push(url.slice(storeUrl.length + 1))
      return new Response(null, { status: missing(url) ? 404 : 200 })
    }) as unknown as typeof fetch

    const report = await runDatasetDiagnostics(storeUrl, {
      fetcher,
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: storeUrl,
        spatialDataUrl: storeUrl,
        checked: [],
      })),
      rangeValidator: vi.fn(async () => undefined),
    })
    const tableProbes = probed.filter((key) => key.startsWith('tables/'))
    const perArray = (name: string) =>
      tableProbes.filter((key) => key.startsWith(`tables/table/${name}/`))

    expect(new Set(tableProbes).size).toBe(tableProbes.length)
    expect(tableProbes.length).toBeLessThanOrEqual(2_000)
    expect(perArray('X/data')).toHaveLength(997)
    expect(perArray('X/indices')).toHaveLength(997)
    expect(perArray('obs/area')).toEqual(
      expect.arrayContaining(['tables/table/obs/area/0', 'tables/table/obs/area/9']),
    )
    // Seven of the 20 missing X/data chunks, and the last of X/indices.
    expect([...perArray('X/data'), ...perArray('X/indices')].filter(missing)).toEqual([
      ...[1500, 1503, 1506, 1509, 1512, 1515, 1518].map(
        (chunk) => `tables/table/X/data/${chunk.toString()}`,
      ),
      'tables/table/X/indices/2999',
    ])
    expect(
      report.checks.find((check) => check.id === 'spatialdata-table-chunks'),
    ).toMatchObject({
      status: 'warning',
      message: expect.stringMatching(
        /^8 of 1,998 sampled of 6,010 table chunks missing or unreadable: tables\/table\/X\/data\/1500 \(HTTP 404\)/,
      ),
    })
  })

  // A bucket that lists its folders shows every chunk that is there, so a
  // missing chunk between two sampled ones is found; the sample is still
  // requested, since a listed chunk can be unreadable.
  it('checks every table chunk against the folder listings of a bucket that lists them', async () => {
    const storeUrl = 'https://example.test/listed-table.sdata.zarr'
    const array = (shape: number) => ({
      zarr_format: 2,
      shape: [shape],
      chunks: [1],
      dtype: '<f4',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    })
    const metadata = {
      zarr_consolidated_format: 1,
      metadata: {
        '.zgroup': { zarr_format: 2 },
        'tables/table/.zgroup': { zarr_format: 2 },
        'tables/table/.zattrs': { region: 'cells', instance_key: 'cell_id' },
        'tables/table/X/.zgroup': { zarr_format: 2 },
        'tables/table/X/data/.zarray': array(3_000),
        'tables/table/obs/.zgroup': { zarr_format: 2 },
        'tables/table/obs/area/.zarray': array(10),
      },
    }
    // Chunk 1,501 is not uploaded and falls between two sampled chunks; chunk
    // 0 is uploaded but not public.
    const absent = 'tables/table/X/data/1501'
    const forbidden = 'tables/table/X/data/0'
    const listings: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith('/zmetadata')) return Response.json(metadata)

      if (url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? ''
        listings.push(prefix)
        const folder = prefix.slice('listed-table.sdata.zarr/'.length, -1)
        const count = folder === 'tables/table/X/data' ? 3_000 : 10
        const keys = Array.from({ length: count }, (_, chunk) => `${folder}/${chunk}`)
          .filter((key) => key !== absent)
          .map((key) => `<Contents><Key>listed-table.sdata.zarr/${key}</Key></Contents>`)
        return new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated>${keys.join('')}</ListBucketResult>`,
          { headers: { 'Content-Type': 'application/xml' } },
        )
      }

      if (init?.method !== 'HEAD') return new Response(null, { status: 404 })
      const key = url.pathname.slice('/listed-table.sdata.zarr/'.length)
      return new Response(null, {
        status: key === forbidden ? 403 : key === absent ? 404 : 200,
      })
    }) as unknown as typeof fetch

    const report = await runDatasetDiagnostics(storeUrl, {
      fetcher,
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: storeUrl,
        spatialDataUrl: storeUrl,
        checked: [],
      })),
      rangeValidator: vi.fn(async () => undefined),
    })

    // One listing per array folder, at the bucket root.
    expect(listings.sort()).toEqual([
      'listed-table.sdata.zarr/tables/table/X/data/',
      'listed-table.sdata.zarr/tables/table/obs/area/',
    ])
    expect(
      report.checks.find((check) => check.id === 'spatialdata-table-chunks'),
    ).toMatchObject({
      status: 'fail',
      message:
        '2 of 3,010 listed (1,999 of them requested) table chunks missing or unreadable: tables/table/X/data/0 (HTTP 403), tables/table/X/data/1501 (not in the listing)',
    })
  })

  // A bucket that refuses keys it does not hold (as Sanger's do) answers 403
  // for a chunk the writer skipped; the listing shows it is missing.
  it('reads a 403 for a chunk the folder listing lacks as missing', async () => {
    const storeUrl = 'https://example.test/refusing.sdata.zarr'
    const metadata = {
      zarr_consolidated_format: 1,
      metadata: {
        '.zgroup': { zarr_format: 2 },
        'tables/table/.zgroup': { zarr_format: 2 },
        'tables/table/.zattrs': { region: 'cells', instance_key: 'cell_id' },
        'tables/table/X/.zgroup': { zarr_format: 2 },
        'tables/table/X/data/.zarray': {
          zarr_format: 2,
          shape: [3],
          chunks: [1],
          dtype: '<f4',
          compressor: null,
          fill_value: 0,
          order: 'C',
          filters: null,
          dimension_separator: '/',
        },
      },
    }
    const skipped = 'tables/table/X/data/2'
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith('/zmetadata')) return Response.json(metadata)

      if (url.searchParams.get('list-type') === '2') {
        const keys = ['tables/table/X/data/0', 'tables/table/X/data/1'].map(
          (key) => `<Contents><Key>refusing.sdata.zarr/${key}</Key></Contents>`,
        )
        return new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated>${keys.join('')}</ListBucketResult>`,
          { headers: { 'Content-Type': 'application/xml' } },
        )
      }

      if (init?.method !== 'HEAD') return new Response(null, { status: 404 })
      const key = url.pathname.slice('/refusing.sdata.zarr/'.length)
      return new Response(null, { status: key === skipped ? 403 : 200 })
    }) as unknown as typeof fetch

    const report = await runDatasetDiagnostics(storeUrl, {
      fetcher,
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: storeUrl,
        spatialDataUrl: storeUrl,
        checked: [],
      })),
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks.find((check) => check.id === 'spatialdata-table-chunks'),
    ).toMatchObject({
      status: 'warning',
      message:
        '1 of 3 table chunks missing or unreadable: tables/table/X/data/2 (not in the listing). Numeric chunks read as fill values; this is only expected when the writer skipped empty chunks.',
    })
  })

  // The H5AD reader downloads a file up to 300 MiB whole on a host that does
  // not answer Range requests (EXP-228).
  it('warns, not fails, for an H5AD file read whole on a host without Range', async () => {
    const h5adUrl = 'https://no-range.test/run.h5ad'
    const sizeOf = { bytes: 4_096 }
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('.h5ad.json')
        ? new Response(null, { status: 404 })
        : init?.method === 'HEAD'
          ? new Response(null, { headers: { 'Content-Length': String(sizeOf.bytes) } })
          : new Response(new Uint8Array(8)),
    ) as unknown as typeof fetch
    const detectDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))

    const small = await runDatasetDiagnostics(h5adUrl, { detectDataset, fetcher })
    expect(small.checks.at(-1)).toMatchObject({
      id: 'h5ad-file',
      status: 'warning',
      message: expect.stringContaining('so this one (0.0 MB) loads'),
    })

    sizeOf.bytes = 400 * 1024 * 1024
    const large = await runDatasetDiagnostics(h5adUrl, { detectDataset, fetcher })
    expect(large.checks.at(-1)).toMatchObject({ id: 'h5ad-file', status: 'fail' })
  })

  // Over 300 MiB on a host the range check refuses (one that hides
  // Content-Range), the reader goes through the `.h5ad.json` reference, whose
  // chunks are byte ranges of the file (plan 7).
  it("reads the first chunk of /X through an H5AD file's Kerchunk reference", async () => {
    const h5adUrl = 'https://hidden-range.test/run.h5ad'
    const values = new Float32Array([1, 2, 3, 4])
    const reference = {
      version: 1,
      refs: {
        '.zgroup': JSON.stringify({ zarr_format: 2 }),
        'X/.zarray': JSON.stringify({
          zarr_format: 2,
          shape: [2, 2],
          chunks: [2, 2],
          dtype: '<f4',
          compressor: null,
          filters: null,
          fill_value: 0,
          order: 'C',
        }),
        // The URL the reference was written with is replaced by the file's.
        'X/0.0': ['s3://elsewhere/run.h5ad', 8, values.byteLength],
      },
    }
    const file = new Uint8Array(8 + values.byteLength)
    file.set(new Uint8Array(values.buffer), 8)
    const host = { rangeStatus: 206 }
    const ranges: string[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)

      if (request.url === `${h5adUrl}.json`) {
        return Response.json(reference)
      }

      if (request.method === 'HEAD') {
        return new Response(null, {
          headers: { 'Content-Length': String(400 * 1024 * 1024) },
        })
      }

      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('Range') ?? '')

      if (request.url !== h5adUrl || match === null) {
        return new Response(null, { status: 404 })
      }

      ranges.push(match[0])
      return host.rangeStatus === 206
        ? new Response(file.slice(Number(match[1]), Number(match[2]) + 1), {
            status: 206,
          })
        : new Response(null, { status: host.rangeStatus })
    }) as typeof fetch
    const options = {
      detectDataset: vi.fn(async () => ({
        platform: 'h5ad' as const,
        baseUrl: h5adUrl,
        h5adUrl,
        checked: [],
      })),
      fetcher,
      rangeValidator: vi.fn(async () => {
        throw new Error('H5AD file did not expose Content-Range.')
      }),
    }

    const report = await runDatasetDiagnostics(h5adUrl, options)

    expect(report.checks.slice(-2)).toEqual([
      expect.objectContaining({
        id: 'h5ad-file',
        status: 'warning',
        message:
          'H5AD file did not expose Content-Range. It is read through its reference instead.',
      }),
      expect.objectContaining({
        id: 'h5ad-reference',
        status: 'pass',
        url: `${h5adUrl}.json`,
        message: '2 groups and arrays; read the first chunk of /X from the H5AD file',
      }),
    ])
    expect(ranges).toEqual(['bytes=8-23'])
    expect(summarizeDatasetDiagnostics(report)).not.toMatch(/fail/i)

    host.rangeStatus = 403
    const refused = await runDatasetDiagnostics(h5adUrl, options)

    expect(refused.checks.slice(-2)).toEqual([
      expect.objectContaining({ id: 'h5ad-file', status: 'fail' }),
      expect.objectContaining({ id: 'h5ad-reference', status: 'fail' }),
    ])
  })

  // An Atera run named by a dataset manifest may leave out
  // experiment.spatial, as for Xenium (EXP-228).
  it('warns, not fails, for an Atera run with a manifest and no experiment.spatial', async () => {
    const baseUrl = 'https://example.test/atera-manifest'
    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => ({
        platform: 'atera' as const,
        baseUrl,
        manifest: {
          platform: 'atera' as const,
          url: `${baseUrl}/explorer.json`,
          rootUrl: baseUrl,
          files: {},
        },
        checked: [],
      })),
      fetcher: vi.fn(async () => new Response(null, { status: 404 })),
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks.find((check) => check.id === 'experiment-manifest'),
    ).toMatchObject({
      status: 'warning',
      required: false,
      message: "HTTP 404; the dataset manifest names the run's files",
    })
  })

  // The readers refuse a gzipped table that inflates past their limit, which
  // its compressed size did not show (EXP-229).
  it('checks a gzipped table by the size it inflates to', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'merscope',
      baseUrl: 'https://example.test/geo',
      files: {
        cellByGene: 'cell_by_gene.csv.gz',
        cellMetadata: 'cell_metadata.csv.gz',
        cellBoundaries: 'cell_boundaries.parquet',
      },
      checked: [],
    }
    const trailer = (bytes: number) => {
      const isize = new Uint8Array(4)
      new DataView(isize.buffer).setUint32(0, bytes, true)
      return isize
    }
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const range = new Headers(init?.headers).get('Range')

      if (range === 'bytes=-4') {
        return new Response(
          trailer(url.endsWith('cell_by_gene.csv.gz') ? 301 * 1024 * 1024 : 1_000),
          { status: 206 },
        )
      }

      return url.endsWith('images/manifest.json')
        ? new Response(null, { status: 404 })
        : new Response(null, { headers: { 'Content-Length': '314572' } })
    })

    const report = await runDatasetDiagnostics(detection.baseUrl, {
      fetcher,
      detectDataset: async () => detection,
    })

    expect(
      report.checks
        .filter(
          (check) =>
            check.id === 'merscope-cell-by-gene' || check.id === 'merscope-cell-metadata',
        )
        .map((check) => [check.id, check.status, check.message]),
    ).toEqual([
      [
        'merscope-cell-by-gene',
        'fail',
        '0.3 MB gzipped inflates to 301.0 MB, above the 300 MB browser load limit',
      ],
      ['merscope-cell-metadata', 'pass', 'Readable (0.3 MB)'],
    ])
  })

  // Range checks shared the session's probe cache, so a second run reported
  // a file that had since gone as byte-range readable (EXP-230).
  it('probes byte ranges again on each run', async () => {
    const h5adUrl = 'https://example.test/fresh-probe.h5ad'
    const status = { current: 206 }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: status.current })),
    )
    const detectDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))

    try {
      const first = await runDatasetDiagnostics(h5adUrl, { detectDataset })
      expect(first.checks.find((check) => check.id === 'h5ad-file')).toMatchObject({
        status: 'pass',
      })

      status.current = 404
      const second = await runDatasetDiagnostics(h5adUrl, { detectDataset })
      expect(second.checks.find((check) => check.id === 'h5ad-file')).toMatchObject({
        status: 'fail',
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads the first expression chunk of AnnData in an Icechunk repository', async () => {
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

    expect(report.platform).toBe('h5ad')
    expect(report.checks[0]).toMatchObject({
      id: 'dataset-layout',
      message: 'Detected AnnData Icechunk repository',
    })
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: 'icechunk-repository',
        status: 'pass',
        message: expect.stringMatching(
          /^\d+ groups and arrays; read the first chunk of \/X\/data$/,
        ),
      }),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('reads the first expression chunk of an AnnData Zarr store', async () => {
    const report = await runDatasetDiagnostics(
      `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      {
        fetcher: annDataZarrFixtureFetcher({ hidden: ['/tiny.zarr/.zmetadata'] }),
      },
    )

    expect(report.platform).toBe('h5ad')
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: 'dataset-layout',
        status: 'pass',
        message: 'Detected AnnData Zarr store',
      }),
    )
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: 'anndata-zarr-store',
        status: 'pass',
        message: expect.stringMatching(
          /^\d+ groups and arrays \(no consolidated metadata\); read the first chunk of \/X$/,
        ),
      }),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('fails the Icechunk check when the referenced file is unreadable', async () => {
    const report = await runDatasetDiagnostics(
      `${ICECHUNK_FIXTURE_ORIGIN}/moved.h5ad.icechunk`,
      {
        fetcher: icechunkFixtureFetcher({
          aliases: { '/moved.h5ad.icechunk': '/tiny.h5ad.icechunk' },
        }),
      },
    )

    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: 'icechunk-repository',
        status: 'fail',
        message: expect.stringContaining('/moved.h5ad'),
      }),
    )
  })

  it('reports an Icechunk URL with no repository as a failed check', async () => {
    const report = await runDatasetDiagnostics(
      `${ICECHUNK_FIXTURE_ORIGIN}/missing.icechunk`,
      { fetcher: icechunkFixtureFetcher() },
    )

    expect(report.platform).toBe('unknown')
    expect(report.checks).toEqual([
      expect.objectContaining({
        id: 'icechunk-repository',
        status: 'fail',
        url: `${ICECHUNK_FIXTURE_ORIGIN}/missing.icechunk`,
      }),
    ])
  })

  it('checks required manifest and byte-range files', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/experiment.xenium')
        ? Response.json({ images: { morphology_filepath: 'morphology.ome.tif' } })
        : new Response('{}', { status: 200 }),
    )
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics('https://example.test/output', {
      fetcher,
      rangeValidator,
    })

    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/output/experiment.xenium',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/output/cells.parquet',
      expect.objectContaining({ label: 'Overview cells' }),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('checks the files a dataset manifest names', async () => {
    const baseUrl = 'https://example.test/renamed'
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/explorer.json')) {
        return Response.json({
          version: 1,
          platform: 'xenium',
          name: 'Renamed run',
          files: {
            cells: 'tables/cells.parquet',
            morphology: 'images/he.ome.tif',
            umap: 'projections/umap.csv',
          },
        })
      }

      return new Response(null, { status: url.endsWith('experiment.xenium') ? 404 : 200 })
    })
    const rangeValidator = vi.fn(async () => undefined)

    try {
      const report = await runDatasetDiagnostics(baseUrl, { fetcher, rangeValidator })
      const check = (id: string) => report.checks.find((entry) => entry.id === id)

      expect(check('dataset-manifest')).toMatchObject({
        status: 'pass',
        url: `${baseUrl}/explorer.json`,
        message: 'Valid xenium manifest: Renamed run',
      })
      expect(check('cells-parquet')?.url).toBe(`${baseUrl}/tables/cells.parquet`)
      expect(check('morphology')?.url).toBe(`${baseUrl}/images/he.ome.tif`)
      // A projection the manifest names replaces the searched paths.
      expect(check('umap-projection')).toMatchObject({
        status: 'pass',
        url: `${baseUrl}/projections/umap.csv`,
      })
      expect(fetcher).not.toHaveBeenCalledWith(
        expect.stringContaining('/analysis/umap/'),
        expect.anything(),
      )
      // experiment.xenium is optional once a manifest describes the dataset.
      expect(check('experiment-manifest')).toMatchObject({
        required: false,
        status: 'warning',
      })
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })

  it('reports an invalid dataset manifest as a failed check', async () => {
    const report = await runDatasetDiagnostics('https://example.test/bad.json', {
      fetcher: vi.fn(async () =>
        Response.json({ version: 1, platform: 'xenium', files: { cell: 'x.parquet' } }),
      ),
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(report.platform).toBe('unknown')
    expect(report.checks).toEqual([
      expect.objectContaining({
        id: 'dataset-manifest',
        status: 'fail',
        message: expect.stringContaining('unknown field "files.cell"'),
      }),
    ])
  })

  it('treats optional file misses as warnings', async () => {
    const report = await runDatasetDiagnostics('https://example.test/output', {
      fetcher: vi.fn(async () => new Response('{}', { status: 200 })),
      rangeValidator: vi.fn(async (url: string) => {
        if (/(cell|nucleus)_boundaries\.parquet$/.test(url)) {
          throw new Error('HTTP 404')
        }
      }),
    })

    expect(report.checks.find((check) => check.id === 'cell-boundaries')?.status).toBe(
      'warning',
    )
    expect(report.checks.find((check) => check.id === 'nucleus-boundaries')?.status).toBe(
      'warning',
    )
    expect(summarizeDatasetDiagnostics(report)).toContain('warnings')
  })

  it('checks SpatialData metadata and region shapes instead of Xenium files', async () => {
    const storeUrl = 'https://example.test/sample.sdata.zarr'
    const detection: SpatialDatasetDetection = {
      platform: 'spatialdata',
      baseUrl: storeUrl,
      spatialDataUrl: storeUrl,
      checked: [],
    }
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)

      return url.endsWith('/zmetadata')
        ? Response.json({
            zarr_consolidated_format: 1,
            metadata: {
              '.zgroup': { zarr_format: 2 },
              'shapes/spots/.zgroup': { zarr_format: 2 },
              'shapes/spots/.zattrs': {
                coordinateTransformations: [
                  {
                    type: 'identity',
                    input: { axes: ['x', 'y'] },
                    output: { name: 'global' },
                  },
                ],
              },
              'tables/table/.zgroup': { zarr_format: 2 },
              'tables/table/.zattrs': { region: 'spots', instance_key: 'spot_id' },
            },
          })
        : new Response(null, { status: 404 })
    }) as unknown as typeof fetch
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics(storeUrl, {
      detectDataset: vi.fn(async () => detection),
      fetcher,
      rangeValidator,
    })

    expect(report.platform).toBe('spatialdata')
    expect(report.checks.map((check) => [check.id, check.status, check.message])).toEqual(
      [
        ['dataset-layout', 'pass', 'Detected SpatialData'],
        [
          'spatialdata-metadata',
          'pass',
          'Coordinate system global; image none; table table',
        ],
        ['spatialdata-table-chunks', 'pass', 'All 0 table chunks readable'],
        ['spatialdata-shapes-spots', 'pass', 'Byte-range readable'],
      ],
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      `${storeUrl}/shapes/spots/shapes.parquet`,
      expect.objectContaining({ label: 'SpatialData shapes spots' }),
    )
  })

  it('checks the selected SpatialData image, labels regions, and the outline companion', async () => {
    const storeUrl = 'https://example.test/selected.sdata.zarr'
    const cyx = [{ name: 'c' }, { name: 'y' }, { name: 'x' }]
    const yx = [{ name: 'y' }, { name: 'x' }]
    const array = (shape: number[], chunks: number[]) => ({
      zarr_format: 2,
      shape,
      chunks,
      dtype: '<u2',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    })
    const raster = (axes: { name: string }[], scale: number[]) => ({
      multiscales: [
        {
          axes,
          datasets: [{ path: '0' }],
          coordinateTransformations: [
            {
              type: 'scale',
              scale,
              input: { axes },
              output: { name: 'global', axes },
            },
          ],
        },
      ],
    })
    const shapes = {
      coordinateTransformations: [
        { type: 'identity', input: { axes: ['x', 'y'] }, output: { name: 'global' } },
      ],
    }
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)

      if (url.endsWith('/zmetadata')) {
        return Response.json({
          zarr_consolidated_format: 1,
          metadata: {
            '.zgroup': { zarr_format: 2 },
            // he has the finer scale, so it is the default image.
            'images/he/.zgroup': { zarr_format: 2 },
            'images/he/.zattrs': raster(cyx, [1, 0.5, 0.5]),
            'images/he/0/.zarray': array([3, 4, 4], [1, 2, 2]),
            'images/dapi/.zgroup': { zarr_format: 2 },
            'images/dapi/.zattrs': raster(cyx, [1, 1, 1]),
            'images/dapi/0/.zarray': array([1, 4, 4], [1, 2, 2]),
            'labels/cell_labels/.zgroup': { zarr_format: 2 },
            'labels/cell_labels/.zattrs': raster(yx, [1, 1]),
            'labels/cell_labels/0/.zarray': array([4, 4], [2, 2]),
            // Not a region, and no nucleus shapes: the nucleus layer.
            'labels/nucleus_labels/.zgroup': { zarr_format: 2 },
            'labels/nucleus_labels/.zattrs': raster(yx, [1, 1]),
            'labels/nucleus_labels/0/.zarray': array([4, 4], [2, 2]),
            'shapes/cell_circles/.zgroup': { zarr_format: 2 },
            'shapes/cell_circles/.zattrs': shapes,
            'shapes/cell_boundaries/.zgroup': { zarr_format: 2 },
            'shapes/cell_boundaries/.zattrs': shapes,
            'tables/table/.zgroup': { zarr_format: 2 },
            'tables/table/.zattrs': {
              region: ['cell_circles', 'cell_labels'],
              instance_key: 'cell_id',
            },
          },
        })
      }

      return new Response(null, { status: url.includes('/labels/') ? 404 : 200 })
    }) as unknown as typeof fetch
    const rangeValidator = vi.fn(async (url: string) => {
      if (url.includes('cell_boundaries')) {
        throw new Error('cell_boundaries/shapes.parquet returned HTTP 404')
      }
    })

    setSpatialDataSelection(storeUrl, { image: 'dapi' })

    try {
      const report = await runDatasetDiagnostics(storeUrl, {
        detectDataset: vi.fn(async () => ({
          platform: 'spatialdata' as const,
          baseUrl: storeUrl,
          spatialDataUrl: storeUrl,
          checked: [],
        })),
        fetcher,
        rangeValidator,
      })

      expect(
        report.checks.map((check) => [check.id, check.status, check.required]),
      ).toEqual([
        ['dataset-layout', 'pass', true],
        ['spatialdata-metadata', 'pass', true],
        ['spatialdata-table-chunks', 'pass', true],
        ['spatialdata-image-chunk', 'pass', false],
        ['spatialdata-labels-cell_labels', 'warning', false],
        ['spatialdata-shapes-cell_circles', 'pass', true],
        ['spatialdata-shapes-cell_boundaries', 'warning', false],
        ['spatialdata-labels-nucleus_labels', 'warning', false],
      ])
      expect(report.checks[1]?.message).toBe(
        'Coordinate system global; image dapi; table table',
      )
      expect(report.checks[7]).toMatchObject({
        label: 'SpatialData labels nucleus_labels',
        url: `${storeUrl}/labels/nucleus_labels/0/0/0`,
      })
      expect(report.checks[3]).toMatchObject({
        label: 'SpatialData image dapi',
        url: `${storeUrl}/images/dapi/0/0/0/0`,
      })
      expect(report.checks[4]).toMatchObject({
        label: 'SpatialData labels cell_labels',
        url: `${storeUrl}/labels/cell_labels/0/0/0`,
      })
    } finally {
      setSpatialDataSelection(storeUrl, undefined)
    }
  })

  it("checks every chunk of an image's levels against a bucket's listings, and requests the first", async () => {
    const storeUrl = 'https://example.test/listed-image.sdata.zarr'
    const cyx = [{ name: 'c' }, { name: 'y' }, { name: 'x' }]
    const array = (shape: number[]) => ({
      zarr_format: 2,
      shape,
      chunks: [1, 2, 2],
      dtype: '<u2',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    })
    // Level 0 is 4 × 4 in 2 × 2 chunks, level 1 one chunk; level 0 lacks the
    // chunk over empty background at row 1, column 1.
    const present = new Set([
      'images/he/0/0/0/0',
      'images/he/0/0/0/1',
      'images/he/0/0/1/0',
      'images/he/1/0/0/0',
    ])
    const requested: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))

      if (url.pathname.endsWith('/zmetadata')) {
        return Response.json({
          zarr_consolidated_format: 1,
          metadata: {
            '.zgroup': { zarr_format: 2 },
            'images/he/.zgroup': { zarr_format: 2 },
            'images/he/.zattrs': {
              multiscales: [
                {
                  axes: cyx,
                  datasets: [{ path: '0' }, { path: '1' }],
                  coordinateTransformations: [
                    {
                      type: 'scale',
                      scale: [1, 1, 1],
                      input: { axes: cyx },
                      output: { name: 'global', axes: cyx },
                    },
                  ],
                },
              ],
            },
            'images/he/0/.zarray': array([1, 4, 4]),
            'images/he/1/.zarray': array([1, 2, 2]),
          },
        })
      }

      if (url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? ''
        const folder = prefix.slice('listed-image.sdata.zarr/'.length)
        const keys = [...present]
          .filter(
            (key) => key.startsWith(folder) && !key.slice(folder.length).includes('/'),
          )
          .map((key) => `<Contents><Key>listed-image.sdata.zarr/${key}</Key></Contents>`)
        return new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated>${keys.join('')}</ListBucketResult>`,
          { headers: { 'Content-Type': 'application/xml' } },
        )
      }

      if (init?.method === 'HEAD') {
        requested.push(url.pathname.slice('/listed-image.sdata.zarr/'.length))
      }

      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch

    const report = await runDatasetDiagnostics(storeUrl, {
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: storeUrl,
        spatialDataUrl: storeUrl,
        checked: [],
      })),
      fetcher,
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks.find((check) => check.id === 'spatialdata-image-chunk'),
    ).toMatchObject({
      status: 'pass',
      message:
        '4 of 5 chunks in 2 levels listed. The other 1, all in finer levels, read as empty, as when the writer skips empty chunks: images/he/0/0/1/1 (not in the listing)',
    })
    // Only the coarsest level's first chunk is requested.
    expect(requested.filter((key) => key.startsWith('images/'))).toEqual([
      'images/he/1/0/0/0',
    ])
  })

  it('checks Atera files at the paths experiment.spatial lists', async () => {
    const baseUrl = 'https://example.test/atera'
    const detection: SpatialDatasetDetection = {
      platform: 'atera',
      baseUrl,
      checked: [],
    }
    const fetcher = vi.fn(async (input: RequestInfo | URL) =>
      String(input) === `${baseUrl}/experiment.spatial`
        ? Response.json({
            pixel_size: 0.2125,
            num_cells: 93864,
            panel_wta: { panel_name: 'Atera Human WTA' },
            images: { morphology_2d_filepath: 'morphology_2d/ch0000_dapi.ome.tif' },
            explorer_files: {
              cells_zarr_filepath: 'segmentation/cells.zarr.zip',
              transcripts_viz_zarr_filepath: 'viz/binned_transcripts.zarr.zip',
            },
          })
        : new Response(null, { status: 404 }),
    ) as unknown as typeof fetch
    const rangeValidator = vi.fn(async (url: string) => {
      if (
        url.endsWith('csc_cell_feature_matrix.zarr.zip') ||
        url.endsWith('/transcripts.zarr.zip')
      ) {
        throw new Error('HTTP 404')
      }
    })

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => detection),
      fetcher,
      rangeValidator,
    })

    expect(report.platform).toBe('atera')
    expect(
      report.checks.map((check) => [
        check.id,
        check.status,
        check.url.replace(baseUrl, ''),
      ]),
    ).toEqual([
      ['dataset-layout', 'pass', ''],
      ['experiment-manifest', 'pass', '/experiment.spatial'],
      ['cellFeatureMatrix', 'pass', '/cell_feature_matrix.zarr.zip'],
      ['cscCellFeatureMatrix', 'fail', '/csc_cell_feature_matrix.zarr.zip'],
      ['cells', 'pass', '/segmentation/cells.zarr.zip'],
      ['binnedTranscripts', 'pass', '/viz/binned_transcripts.zarr.zip'],
      ['transcripts', 'warning', '/transcripts.zarr.zip'],
      ['morphology', 'pass', '/morphology_2d/ch0000_dapi.ome.tif'],
    ])
    expect(report.checks[1]?.message).toBe('Atera Human WTA; 93,864 cells; 0.2125 µm/px')
  })

  it('passes the Atera files a manifest declares absent without asking for them', async () => {
    const baseUrl = 'https://example.test/atera-absent'
    const detection: SpatialDatasetDetection = {
      platform: 'atera',
      baseUrl,
      manifest: {
        platform: 'atera',
        url: `${baseUrl}/explorer.json`,
        rootUrl: baseUrl,
        files: {},
        absent: ['experiment', 'binnedTranscripts', 'transcripts', 'morphology'],
      },
      checked: [],
    }
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }))
    const rangeValidator = vi.fn<(url: string) => Promise<void>>(async () => undefined)

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => detection),
      fetcher: fetcher as unknown as typeof fetch,
      rangeValidator,
    })

    expect(
      report.checks
        .filter((check) => !check.id.startsWith('dataset-'))
        .map((check) => [check.id, check.required, check.status, check.message]),
    ).toEqual([
      [
        'experiment-manifest',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
      ['cellFeatureMatrix', true, 'pass', 'Byte-range readable'],
      ['cscCellFeatureMatrix', true, 'pass', 'Byte-range readable'],
      ['cells', true, 'pass', 'Byte-range readable'],
      [
        'binnedTranscripts',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
      [
        'transcripts',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
      [
        'morphology',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
    ])
    expect(fetcher).not.toHaveBeenCalled()
    expect(rangeValidator.mock.calls.map(([url]) => url.replace(baseUrl, ''))).toEqual([
      '/cell_feature_matrix.zarr.zip',
      '/csc_cell_feature_matrix.zarr.zip',
      '/cells.zarr.zip',
    ])
  })

  it('reports SpatialData table chunks that are missing or unreadable', async () => {
    const storeUrl = 'https://example.test/upload.sdata.zarr'
    const array = (dtype: string, extra: Record<string, unknown> = {}) => ({
      zarr_format: 2,
      shape: [4],
      chunks: [2],
      dtype,
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
      ...extra,
    })
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)

      if (url.endsWith('/zmetadata')) {
        return Response.json({
          zarr_consolidated_format: 1,
          metadata: {
            '.zgroup': { zarr_format: 2 },
            'tables/table/.zgroup': { zarr_format: 2 },
            'shapes/cells/.zgroup': { zarr_format: 2 },
            'shapes/cells/.zattrs': {
              coordinateTransformations: [
                {
                  type: 'identity',
                  input: { axes: ['x', 'y'] },
                  output: { name: 'global' },
                },
              ],
            },
            'tables/table/.zattrs': { region: 'cells', instance_key: 'cell_id' },
            'tables/table/obs/.zgroup': { zarr_format: 2 },
            'tables/table/obs/_index/.zarray': array('|O', {
              filters: [{ id: 'vlen-utf8' }],
            }),
            'tables/table/obs/area/.zarray': array('<f8'),
          },
        })
      }

      expect(init?.method).toBe('HEAD')
      const status = url.endsWith('obs/_index/1')
        ? 403
        : url.endsWith('obs/area/1')
          ? 404
          : 200
      return new Response(null, { status })
    }) as unknown as typeof fetch

    const report = await runDatasetDiagnostics(storeUrl, {
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: storeUrl,
        spatialDataUrl: storeUrl,
        checked: [],
      })),
      fetcher,
      rangeValidator: vi.fn(async () => undefined),
    })
    const chunks = report.checks.find((check) => check.id === 'spatialdata-table-chunks')

    expect(chunks).toMatchObject({
      status: 'fail',
      message:
        '2 of 4 table chunks missing or unreadable: tables/table/obs/_index/1 (HTTP 403), tables/table/obs/area/1 (HTTP 404)',
    })
  })

  it('checks a zipped SpatialData store against the zip directory', async () => {
    const zipUrl = 'https://example.test/upload.zarr.zip'
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const array = {
      zarr_format: 2,
      shape: [4],
      chunks: [2],
      dtype: '<f8',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    }
    const shapes = (name: string) => ({
      [`shapes/${name}/.zgroup`]: { zarr_format: 2 },
      [`shapes/${name}/.zattrs`]: {
        coordinateTransformations: [
          { type: 'identity', input: { axes: ['x', 'y'] }, output: { name: 'global' } },
        ],
      },
    })
    const metadata = {
      '.zgroup': { zarr_format: 2 },
      ...shapes('cells'),
      ...shapes('nuclei'),
      ...shapes('spots'),
      'tables/table/.zgroup': { zarr_format: 2 },
      'tables/table/.zattrs': {
        region: ['cells', 'nuclei', 'spots'],
        instance_key: 'cell_id',
      },
      'tables/table/obs/.zgroup': { zarr_format: 2 },
      'tables/table/obs/area/.zarray': array,
    }
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(
      new Map([
        [
          zipUrl,
          zipArchive([
            {
              name: 'upload.zarr/zmetadata',
              data: json({ zarr_consolidated_format: 1, metadata }),
            },
            { name: 'upload.zarr/tables/table/obs/area/0', data: new Uint8Array(16) },
            {
              name: 'upload.zarr/shapes/cells/shapes.parquet',
              data: new TextEncoder().encode('PAR1....PAR1'),
              deflate: true,
            },
            {
              name: 'upload.zarr/shapes/nuclei/shapes.parquet',
              data: new TextEncoder().encode('PAR1....PAR1'),
            },
          ]),
        ],
      ]),
      requests,
    )

    const report = await runDatasetDiagnostics(zipUrl, {
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: zipUrl,
        spatialDataUrl: zipUrl,
        checked: [],
      })),
      fetcher,
    })

    expect(report.checks.map((check) => [check.id, check.status, check.message])).toEqual(
      [
        ['dataset-layout', 'pass', 'Detected SpatialData'],
        [
          'spatialdata-metadata',
          'pass',
          'Zip with 4 files under upload.zarr/. Coordinate system global; image none; table table',
        ],
        [
          'spatialdata-table-chunks',
          'warning',
          expect.stringMatching(
            /^1 of 2 table chunks missing or unreadable: tables\/table\/obs\/area\/1 \(HTTP 404\)/,
          ),
        ],
        [
          'spatialdata-shapes-cells',
          'pass',
          'In the zip, compressed: read whole (0.0 MB) when loaded',
        ],
        ['spatialdata-shapes-nuclei', 'pass', 'In the zip, stored: byte-range readable'],
        [
          'spatialdata-shapes-spots',
          'fail',
          'shapes/spots/shapes.parquet is missing from the zip',
        ],
      ],
    )
    // Chunks come from the zip directory, not a HEAD request each.
    expect(requests.filter((request) => request.method === 'HEAD')).toHaveLength(1)
  })

  it('checks every chunk of a zipped store, and its nucleus shapes', async () => {
    const zipUrl = 'https://example.test/every.zarr.zip'
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    const array = (shape: number[], chunks: number[]) => ({
      zarr_format: 2,
      shape,
      chunks,
      dtype: '<u2',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    })
    const yx = [{ name: 'y' }, { name: 'x' }]
    const raster = {
      multiscales: [
        {
          axes: yx,
          datasets: [{ path: '0' }, { path: '1' }],
          coordinateTransformations: [
            {
              type: 'identity',
              input: { axes: yx },
              output: { name: 'global', axes: yx },
            },
          ],
        },
      ],
    }
    const identity = {
      coordinateTransformations: [
        { type: 'identity', input: { axes: ['x', 'y'] }, output: { name: 'global' } },
      ],
    }
    // More table chunks than an HTTP store has checked.
    const tableChunks = 2_002
    const metadata = {
      '.zgroup': { zarr_format: 2 },
      'images/he/.zgroup': { zarr_format: 2 },
      'images/he/.zattrs': raster,
      'images/he/0/.zarray': array([4, 4], [2, 2]),
      'images/he/1/.zarray': array([2, 2], [2, 2]),
      'labels/cells/.zgroup': { zarr_format: 2 },
      'labels/cells/.zattrs': raster,
      'labels/cells/0/.zarray': array([4, 4], [2, 2]),
      'labels/cells/1/.zarray': array([2, 2], [2, 2]),
      'shapes/nucleus_boundaries/.zgroup': { zarr_format: 2 },
      'shapes/nucleus_boundaries/.zattrs': identity,
      'tables/table/.zgroup': { zarr_format: 2 },
      'tables/table/.zattrs': { region: 'cells', instance_key: 'cell_id' },
      'tables/table/obs/.zgroup': { zarr_format: 2 },
      'tables/table/obs/area/.zarray': { ...array([tableChunks], [1]), dtype: '<f8' },
    }
    const chunk = (name: string) => ({
      name: `every.zarr/${name}`,
      data: new Uint8Array(8),
    })
    const fetcher = byteRangeFetcher(
      new Map([
        [
          zipUrl,
          zipArchive([
            {
              name: 'every.zarr/zmetadata',
              data: json({ zarr_consolidated_format: 1, metadata }),
            },
            ...Array.from({ length: tableChunks }, (_value, index) =>
              chunk(`tables/table/obs/area/${index.toString()}`),
            ),
            // A chunk of the image's finer level is absent, as a writer
            // that skips empty chunks leaves it; the labels' coarser level is
            // absent.
            ...['0/0/0', '0/0/1', '0/1/0', '1/0/0'].map((key) =>
              chunk(`images/he/${key}`),
            ),
            ...['0/0/0', '0/0/1', '0/1/0', '0/1/1'].map((key) =>
              chunk(`labels/cells/${key}`),
            ),
            {
              name: 'every.zarr/shapes/nucleus_boundaries/shapes.parquet',
              data: new TextEncoder().encode('PAR1....PAR1'),
            },
          ]),
        ],
      ]),
    )

    const report = await runDatasetDiagnostics(zipUrl, {
      detectDataset: vi.fn(async () => ({
        platform: 'spatialdata' as const,
        baseUrl: zipUrl,
        spatialDataUrl: zipUrl,
        checked: [],
      })),
      fetcher,
    })

    expect(
      report.checks.slice(2).map((check) => [check.id, check.status, check.message]),
    ).toEqual([
      ['spatialdata-table-chunks', 'pass', 'All 2,002 table chunks readable'],
      [
        'spatialdata-image-chunk',
        'pass',
        '4 of 5 chunks in 2 levels in the zip. The other 1, all in finer levels, read as empty, as when the writer skips empty chunks: images/he/0/1/1 (HTTP 404)',
      ],
      [
        'spatialdata-labels-cells',
        'warning',
        '1 of 5 chunks in 2 levels missing from the zip: labels/cells/1/0/0 (HTTP 404)',
      ],
      [
        'spatialdata-shapes-nucleus_boundaries',
        'pass',
        'In the zip, stored: byte-range readable',
      ],
    ])
  })

  it('checks MERSCOPE tables, boundaries and transcripts, and lists files not read yet', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'merscope',
      baseUrl: 'https://example.test/region_0',
      files: {
        cellByGene: 'cell_by_gene.csv',
        cellMetadata: 'cell_metadata.csv',
        cellBoundaries: 'cell_boundaries.parquet',
        detectedTranscripts: 'detected_transcripts.csv',
      },
      checked: [],
    }
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)

      return new Response(null, {
        headers: {
          'Content-Length': /cell_metadata|transcripts/.test(url)
            ? '400000000'
            : '1048576',
        },
      })
    })

    const report = await runDatasetDiagnostics(detection.baseUrl, {
      fetcher,
      detectDataset: async () => detection,
    })

    expect(
      report.checks
        .filter((check) => check.id.startsWith('merscope-'))
        .map((check) => [check.id, check.status, check.message]),
    ).toEqual([
      ['merscope-cell-by-gene', 'pass', 'Readable (1.0 MB)'],
      [
        'merscope-cell-metadata',
        'fail',
        '381.5 MB is above the 300 MB browser load limit',
      ],
      ['merscope-cell-boundaries', 'pass', 'Readable (1.0 MB)'],
      // Transcripts are optional, so a file over the limit warns.
      [
        'merscope-transcripts',
        'warning',
        '381.5 MB is above the 300 MB browser load limit',
      ],
      [
        'merscope-vzg',
        'warning',
        'Not found; name it in the manifest (files.vzg) to show images',
      ],
      ['merscope-images', 'pass', 'Readable (1.0 MB); not shown yet'],
    ])
    expect(report.checks[0]).toMatchObject({ message: 'Detected MERSCOPE' })
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'HEAD')).toBe(true)
  })

  it('passes the MERSCOPE files a manifest declares absent without asking for them', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'merscope',
      baseUrl: 'https://example.test/region_0',
      files: { cellByGene: 'cell_by_gene.csv', cellMetadata: 'cell_metadata.csv' },
      manifest: {
        platform: 'merscope',
        url: 'https://example.test/region_0/explorer.json',
        rootUrl: 'https://example.test/region_0',
        files: {},
        absent: ['cellBoundaries', 'detectedTranscripts', 'vzg'],
      },
      checked: [],
    }
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { headers: { 'Content-Length': '1048576' } }),
    )

    const report = await runDatasetDiagnostics(detection.baseUrl, {
      fetcher,
      detectDataset: async () => detection,
    })

    expect(
      report.checks
        .filter((check) => /^merscope-(cell-boundaries|transcripts|vzg)$/.test(check.id))
        .map((check) => [check.id, check.required, check.status, check.message]),
    ).toEqual([
      [
        'merscope-cell-boundaries',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
      [
        'merscope-transcripts',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
      [
        'merscope-vzg',
        false,
        'pass',
        'Declared absent in the dataset manifest, so not looked for',
      ],
    ])
    expect(
      fetcher.mock.calls.filter(([input]) =>
        /boundaries|transcripts|\.vzg/.test(String(input)),
      ),
    ).toEqual([])
  })

  it('checks Visium HD binned outputs instead of Xenium files', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'visium-hd',
      baseUrl: 'https://example.test/visium',
      segmentedScalefactorsPath: 'segmented_outputs/spatial/scalefactors_json.json',
      segmentedOutputs: {
        scalefactorsPath: 'segmented_outputs/spatial/scalefactors_json.json',
        filteredFeatureCellMatrixH5Path:
          'segmented_outputs/filtered_feature_cell_matrix.h5',
        cellSegmentationsGeojsonPath: 'segmented_outputs/cell_segmentations.geojson',
      },
      bins: [
        {
          binSizeMicrometers: 16,
          outputPath: 'binned_outputs/square_016um',
          tissuePositionsPath:
            'binned_outputs/square_016um/spatial/tissue_positions.parquet',
          scalefactorsPath: 'binned_outputs/square_016um/spatial/scalefactors_json.json',
          filteredMatrixH5Path:
            'binned_outputs/square_016um/filtered_feature_bc_matrix.h5',
        },
      ],
      checked: [],
    }
    const detectDataset = vi.fn(async () => detection)
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset,
      fetcher,
      rangeValidator,
    })

    expect(report.platform).toBe('visium-hd')
    expect(report.checks.find((check) => check.id === 'dataset-layout')).toMatchObject({
      status: 'pass',
      message: 'Detected Visium HD (16 µm)',
    })
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/spatial/scalefactors_json.json',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/segmented_outputs/spatial/scalefactors_json.json',
      expect.objectContaining({ method: 'GET' }),
    )
    // GeoJSONs run to tens of MB, so they are checked without a GET.
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/segmented_outputs/cell_segmentations.geojson',
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/segmented_outputs/nucleus_segmentations.geojson',
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/\.geojson$/),
      expect.objectContaining({ method: 'GET' }),
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/filtered_feature_bc_matrix/features.tsv.gz',
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/spatial/tissue_hires_image.png',
      expect.objectContaining({ method: 'HEAD' }),
    )
    // Only the 2 µm tier is built from barcodes.tsv.gz.
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringContaining('barcodes.tsv.gz'),
      expect.anything(),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/spatial/tissue_positions.parquet',
      expect.objectContaining({ label: 'Visium HD 16um positions' }),
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/filtered_feature_bc_matrix.h5',
      expect.objectContaining({ label: 'Visium HD 16um filtered matrix' }),
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/visium/feature_slice.h5',
      expect.objectContaining({ label: 'Feature Slice H5' }),
    )
    // The viewer reads the projection CSV whole.
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/analysis/umap/gene_expression_2_components/projection.csv',
      expect.objectContaining({ method: 'HEAD' }),
    )
    expect(rangeValidator).not.toHaveBeenCalledWith(
      expect.stringContaining('projection.csv'),
      expect.anything(),
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/visium/segmented_outputs/filtered_feature_cell_matrix.h5',
      expect.objectContaining({ label: 'Visium HD filtered feature-cell matrix' }),
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/visium/segmented_outputs/nucleus_instance_mask.tiff',
      expect.objectContaining({ label: 'Visium HD nucleus instance mask' }),
    )
    expect(fetcher).not.toHaveBeenCalledWith(
      'https://example.test/visium/experiment.xenium',
      expect.anything(),
    )
  })

  it('checks only the selected Visium HD binned mode when provided', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'visium-hd',
      baseUrl: 'https://example.test/visium',
      bins: [visiumBin(16, 'square_016um'), visiumBin(8, 'square_008um')],
      checked: [],
    }
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () => detection),
      fetcher: vi.fn(async () => new Response('{}', { status: 200 })),
      rangeValidator,
      visiumHdBinSizeMicrometers: 8,
    })

    expect(report.checks.find((check) => check.id === 'visium-hd-8um-positions')).toEqual(
      expect.objectContaining({ required: true, status: 'pass' }),
    )
    expect(
      report.checks.find((check) => check.id === 'visium-hd-16um-positions'),
    ).toBeUndefined()
    expect(rangeValidator).toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_008um/spatial/tissue_positions.parquet',
      expect.objectContaining({ label: 'Visium HD 8um positions' }),
    )
    expect(rangeValidator).not.toHaveBeenCalledWith(
      'https://example.test/visium/binned_outputs/square_016um/spatial/tissue_positions.parquet',
      expect.anything(),
    )
  })

  it('fails Visium HD diagnostics when the selected binned mode is absent', async () => {
    const detection: SpatialDatasetDetection = {
      platform: 'visium-hd',
      baseUrl: 'https://example.test/visium',
      bins: [visiumBin(16, 'square_016um')],
      checked: [],
    }

    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () => detection),
      fetcher: vi.fn(async () => new Response('{}', { status: 200 })),
      rangeValidator: vi.fn(async () => undefined),
      visiumHdBinSizeMicrometers: 8,
    })

    expect(
      report.checks.find((check) => check.id === 'visium-hd-8um-selected-bin'),
    ).toEqual(
      expect.objectContaining({
        required: true,
        status: 'fail',
        message: 'Selected binned output was not detected.',
      }),
    )
  })

  it('passes a Visium HD tier with only the low-res tissue image', async () => {
    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () =>
        visiumHdDetection([visiumBin(16, 'square_016um')]),
      ),
      // Sanger S3 buckets answer 403 for a missing key.
      fetcher: statusFetcher({ '/tissue_hires_image.png': 403 }),
      rangeValidator: vi.fn(async () => undefined),
    })
    const check = (id: string) => report.checks.find((entry) => entry.id === id)

    expect(check('visium-hd-16um-tissue-hires')).toMatchObject({
      required: false,
      status: 'warning',
      message: 'HTTP 403. The viewer shows the low-res image instead.',
    })
    expect(check('visium-hd-16um-tissue-lowres')).toMatchObject({
      required: false,
      status: 'pass',
    })
    expect(check('visium-hd-16um-tissue-image')).toBeUndefined()
    expect(summarizeDatasetDiagnostics(report)).toBe('1 warning')
  })

  it('fails a Visium HD tier with neither tissue image', async () => {
    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () =>
        visiumHdDetection([visiumBin(16, 'square_016um')]),
      ),
      fetcher: statusFetcher({
        '/tissue_hires_image.png': 404,
        '/tissue_lowres_image.png': 404,
      }),
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks
        .filter((check) => check.id.includes('tissue'))
        .map((check) => [check.id, check.required, check.status]),
    ).toEqual([
      ['visium-hd-16um-tissue-hires', false, 'warning'],
      ['visium-hd-16um-tissue-lowres', false, 'warning'],
      ['visium-hd-16um-tissue-image', true, 'fail'],
    ])
    expect(
      report.checks.find((check) => check.id === 'visium-hd-16um-tissue-image')?.message,
    ).toBe('Neither the high-res nor the low-res tissue image can be read.')
  })

  it('requires features.tsv.gz for every Visium HD tier and barcodes.tsv.gz for 2 µm', async () => {
    const fetcher = statusFetcher({
      'square_002um/filtered_feature_bc_matrix/barcodes.tsv.gz': 403,
      'square_016um/filtered_feature_bc_matrix/features.tsv.gz': 404,
    })
    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () =>
        visiumHdDetection([visiumBin(2, 'square_002um'), visiumBin(16, 'square_016um')]),
      ),
      fetcher,
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks
        .filter(
          (check) => check.id.endsWith('-features') || check.id.endsWith('-barcodes'),
        )
        .map((check) => [
          check.id,
          check.required,
          check.status,
          check.url.replace('https://example.test/visium/', ''),
        ]),
    ).toEqual([
      [
        'visium-hd-2um-features',
        true,
        'pass',
        'binned_outputs/square_002um/filtered_feature_bc_matrix/features.tsv.gz',
      ],
      [
        'visium-hd-2um-barcodes',
        true,
        'fail',
        'binned_outputs/square_002um/filtered_feature_bc_matrix/barcodes.tsv.gz',
      ],
      [
        'visium-hd-16um-features',
        true,
        'fail',
        'binned_outputs/square_016um/filtered_feature_bc_matrix/features.tsv.gz',
      ],
    ])
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringContaining('.tsv.gz'),
      expect.objectContaining({ method: 'GET' }),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('2 failed, 0 warnings')
  })

  it('skips the unread 2 µm positions and requires feature_slice.h5 with no coarser tier', async () => {
    const rangeValidator = vi.fn(async (url: string) => {
      if (url.endsWith('/feature_slice.h5')) {
        throw new Error('Feature Slice H5 returned HTTP 404.')
      }
    })
    const diagnose = (bins: ReturnType<typeof visiumBin>[]) =>
      runDatasetDiagnostics('https://example.test/visium', {
        detectDataset: vi.fn(async () => visiumHdDetection(bins)),
        fetcher: statusFetcher({}),
        rangeValidator,
      })
    const featureSlice = (report: Awaited<ReturnType<typeof diagnose>>) =>
      report.checks.find((check) => check.id === 'visium-hd-feature-slice')

    const twoOnly = await diagnose([visiumBin(2, 'square_002um')])

    expect(twoOnly.checks.map((check) => check.id)).not.toContain(
      'visium-hd-2um-positions',
    )
    expect(rangeValidator).not.toHaveBeenCalledWith(
      expect.stringContaining('square_002um/spatial/tissue_positions.parquet'),
      expect.anything(),
    )
    expect(featureSlice(twoOnly)).toMatchObject({ required: true, status: 'fail' })

    const withSixteen = await diagnose([
      visiumBin(2, 'square_002um'),
      visiumBin(16, 'square_016um'),
    ])

    expect(featureSlice(withSixteen)).toMatchObject({
      required: false,
      status: 'warning',
    })
  })

  it.each([
    [
      'a later path in the tier',
      'binned_outputs/square_016um/analysis/umap/projection.csv',
    ],
    ['the root', 'analysis/umap/gene_expression_2_components/projection.csv'],
  ])('passes a Visium HD UMAP projection found only at %s', async (_where, path) => {
    const fetcher = projectionFetcher([path])
    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () =>
        visiumHdDetection([visiumBin(16, 'square_016um')]),
      ),
      fetcher,
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks.find((check) => check.id === 'visium-hd-16um-umap-projection'),
    ).toMatchObject({
      label: 'Visium HD 16um UMAP projection',
      required: false,
      status: 'pass',
      url: `https://example.test/visium/${path}`,
    })
    // In the viewer's order, stopping at the first that answers.
    expect(projectionRequests(fetcher)).toEqual(
      VISIUM_HD_16UM_UMAP_PATHS.slice(0, VISIUM_HD_16UM_UMAP_PATHS.indexOf(path) + 1).map(
        (candidate) => ['HEAD', candidate],
      ),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('reports the first Visium HD UMAP path when the viewer would find none', async () => {
    const fetcher = projectionFetcher([])
    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () =>
        visiumHdDetection([visiumBin(16, 'square_016um')]),
      ),
      fetcher,
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(
      report.checks.find((check) => check.id === 'visium-hd-16um-umap-projection'),
    ).toMatchObject({
      required: false,
      status: 'warning',
      url: `https://example.test/visium/${VISIUM_HD_16UM_UMAP_PATHS[0]}`,
      message: `HTTP 404; ${VISIUM_HD_16UM_UMAP_PATHS.slice(1).join(', ')} also could not be read`,
    })
    expect(summarizeDatasetDiagnostics(report)).toBe('1 warning')

    // The viewer asks for the same paths in the same order.
    const viewerFetcher = projectionFetcher([])
    await expect(
      loadDatasetAnalysisEmbeddings('https://example.test/visium', {
        fetcher: viewerFetcher as unknown as typeof fetch,
        visiumHdBinSizeMicrometers: 16,
      }),
    ).resolves.toEqual([])
    expect(
      projectionRequests(viewerFetcher)
        .map(([, path]) => path)
        .filter((path) => path.includes('/umap/')),
    ).toEqual(projectionRequests(fetcher).map(([, path]) => path))
  })

  it('reports the first standard Visium analysis path when none can be read', async () => {
    const fetcher = statusFetcher({
      // Clusters at the Space Ranger 1.x path only.
      'gene_expression_graphclust/clusters.csv': 404,
      'gene_expression_2_components/projection.csv': 403,
      '/2_components/projection.csv': 404,
    })
    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () => visiumDetection()),
      fetcher,
    })
    const check = (id: string) => report.checks.find((entry) => entry.id === id)

    expect(check('visium-clusters')).toMatchObject({
      label: 'Visium graph-based clusters',
      required: false,
      status: 'pass',
      url: 'https://example.test/visium/analysis/clustering/graphclust/clusters.csv',
    })
    expect(check('visium-umap')).toMatchObject({
      label: 'Visium UMAP projection',
      required: false,
      status: 'warning',
      url: 'https://example.test/visium/analysis/umap/gene_expression_2_components/projection.csv',
      message:
        'HTTP 403; analysis/umap/2_components/projection.csv also could not be read',
    })
    expect(summarizeDatasetDiagnostics(report)).toBe('1 warning')
  })

  it('checks a Visium full-resolution image a manifest names by range', async () => {
    const detection = visiumDetection()
    const rangeValidator = vi.fn(async () => undefined)
    const report = await runDatasetDiagnostics(detection.baseUrl, {
      detectDataset: vi.fn(async () => ({
        ...detection,
        files: { ...detection.files, fullresImage: 'image.ome.tif' },
      })),
      fetcher: statusFetcher({}),
      rangeValidator,
    })

    expect(
      report.checks.find((entry) => entry.id === 'visium-tissue-fullres'),
    ).toMatchObject({
      label: 'Visium full-resolution image',
      required: false,
      status: 'pass',
    })
    expect(rangeValidator).toHaveBeenCalledWith(
      `${detection.baseUrl}/image.ome.tif`,
      expect.objectContaining({ label: 'Visium full-resolution image' }),
    )
  })

  it('passes the Visium files a manifest declares absent without asking for them', async () => {
    const detection = visiumDetection()
    const { hiresImage: _hires, lowresImage: _lowres, ...files } = detection.files
    void _hires
    void _lowres
    const fetcher = statusFetcher({})
    const report = await runDatasetDiagnostics(detection.baseUrl, {
      detectDataset: vi.fn(async () => ({
        ...detection,
        files,
        manifest: {
          platform: 'visium' as const,
          url: `${detection.baseUrl}/explorer.json`,
          rootUrl: detection.baseUrl,
          files: {},
          absent: ['hiresImage', 'lowresImage', 'umap'] as const,
        },
      })),
      fetcher,
    })
    const check = (id: string) => report.checks.find((entry) => entry.id === id)

    for (const id of ['visium-tissue-hires', 'visium-tissue-lowres', 'visium-umap']) {
      expect(check(id)).toMatchObject({
        required: false,
        status: 'pass',
        message: 'Declared absent in the dataset manifest, so not looked for',
      })
    }
    // The undeclared analysis file is still looked for.
    expect(check('visium-clusters')).toMatchObject({ status: 'pass' })
    const requested = fetcher.mock.calls.map(([input]) => String(input))
    expect(requested.filter((url) => /tissue_(hires|lowres)|umap/.test(url))).toEqual([])
    expect(requested.some((url) => url.includes('clusters.csv'))).toBe(true)
  })

  it('cancels the body of each file it only checks with GET', async () => {
    const cancelled: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (init?.method !== 'GET') {
        return new Response(null, { status: 200 })
      }

      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(1024))
          },
          cancel() {
            cancelled.push(url.replace('https://example.test/visium/', ''))
          },
        }),
        { status: 200 },
      )
    })

    const report = await runDatasetDiagnostics('https://example.test/visium', {
      detectDataset: vi.fn(async () => ({
        ...visiumHdDetection([visiumBin(16, 'square_016um')]),
        segmentedScalefactorsPath: 'segmented_outputs/spatial/scalefactors_json.json',
      })),
      fetcher,
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
    expect(
      fetcher.mock.calls
        .filter(([, init]) => init?.method === 'GET')
        .map(([input]) => String(input).replace('https://example.test/visium/', '')),
    ).toEqual([
      'binned_outputs/square_016um/spatial/scalefactors_json.json',
      'segmented_outputs/spatial/scalefactors_json.json',
    ])
    await vi.waitFor(() => {
      expect(cancelled).toEqual([
        'binned_outputs/square_016um/spatial/scalefactors_json.json',
        'segmented_outputs/spatial/scalefactors_json.json',
      ])
    })
  })

  it('checks the morphology image experiment.xenium names first, as the viewer opens it', async () => {
    const baseUrl = 'https://example.test/xenium'
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => xeniumDetection(baseUrl)),
      fetcher: statusFetcher({}, { '/experiment.xenium': XENIUM_EXPERIMENT }),
      rangeValidator,
    })

    expect(report.checks.find((check) => check.id === 'morphology')).toMatchObject({
      required: false,
      status: 'pass',
      url: `${baseUrl}/morphology_focus/morphology_focus_0000.ome.tif`,
    })
    // morphology.ome.tif is only a fallback, so it is not probed.
    expect(rangeValidator).not.toHaveBeenCalledWith(
      `${baseUrl}/morphology.ome.tif`,
      expect.anything(),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('falls back to the next image experiment.xenium names, as the viewer does', async () => {
    const baseUrl = 'https://example.test/xenium'

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => xeniumDetection(baseUrl)),
      fetcher: statusFetcher({}, { '/experiment.xenium': XENIUM_EXPERIMENT }),
      rangeValidator: vi.fn(async (url: string) => {
        if (url.endsWith('/morphology_focus_0000.ome.tif')) {
          throw new Error('Morphology image was not found.')
        }
      }),
    })

    expect(report.checks.find((check) => check.id === 'morphology')).toMatchObject({
      required: false,
      status: 'warning',
      url: `${baseUrl}/morphology.ome.tif`,
      message:
        'Byte-range readable. The viewer opens this image because morphology_focus/morphology_focus_0000.ome.tif, named first in experiment.xenium, could not be read: Morphology image was not found.',
    })
  })

  it('warns without failing when no morphology image can be read', async () => {
    const baseUrl = 'https://example.test/xenium'

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => xeniumDetection(baseUrl)),
      fetcher: statusFetcher({}, { '/experiment.xenium': XENIUM_EXPERIMENT }),
      rangeValidator: vi.fn(async (url: string) => {
        if (url.endsWith('.ome.tif')) {
          throw new Error('HTTP 403')
        }
      }),
    })

    expect(report.checks.find((check) => check.id === 'morphology')).toMatchObject({
      required: false,
      status: 'warning',
      url: `${baseUrl}/morphology_focus/morphology_focus_0000.ome.tif`,
      message: 'HTTP 403; morphology.ome.tif also could not be read',
    })
    expect(summarizeDatasetDiagnostics(report)).not.toContain('failed')
  })

  it('warns when experiment.xenium names no morphology image', async () => {
    const baseUrl = 'https://example.test/xenium'

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => xeniumDetection(baseUrl)),
      fetcher: statusFetcher({}, { '/experiment.xenium': { pixel_size: 0.2125 } }),
      rangeValidator: vi.fn(async () => undefined),
    })

    expect(report.checks.find((check) => check.id === 'morphology')).toMatchObject({
      status: 'warning',
      url: `${baseUrl}/experiment.xenium`,
      message: 'experiment.xenium names no OME-TIFF morphology image.',
    })
  })

  it('checks the optional Xenium analysis, H5 matrix, gene panel, and projections', async () => {
    const baseUrl = 'https://example.test/xenium'
    const fetcher = statusFetcher(
      { '/analysis/umap/gene_expression_2_components/projection.csv': 404 },
      { '/experiment.xenium': XENIUM_EXPERIMENT },
    )
    const rangeValidator = vi.fn(async () => undefined)

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => xeniumDetection(baseUrl)),
      fetcher,
      rangeValidator,
    })
    const check = (id: string) => report.checks.find((entry) => entry.id === id)

    expect(rangeValidator).toHaveBeenCalledWith(
      `${baseUrl}/analysis.zarr.zip`,
      expect.objectContaining({ label: 'Analysis clusters' }),
    )
    expect(rangeValidator).toHaveBeenCalledWith(
      `${baseUrl}/cell_feature_matrix.h5`,
      expect.objectContaining({ label: 'Feature matrix H5' }),
    )
    expect(check('analysis')).toMatchObject({ required: false, status: 'pass' })
    expect(check('feature-matrix-h5')).toMatchObject({ required: false, status: 'pass' })
    expect(check('gene-panel')).toMatchObject({
      required: false,
      status: 'pass',
      url: `${baseUrl}/gene_panel.json`,
    })
    expect(fetcher).toHaveBeenCalledWith(
      `${baseUrl}/gene_panel.json`,
      expect.objectContaining({ method: 'GET' }),
    )
    // The viewer takes the first projection path that exists.
    expect(check('umap-projection')).toMatchObject({
      label: 'UMAP projection',
      required: false,
      status: 'pass',
      url: `${baseUrl}/analysis/umap/2_components/projection.csv`,
    })
    expect(check('tsne-projection')).toMatchObject({
      label: 't-SNE projection',
      status: 'pass',
      url: `${baseUrl}/analysis/tsne/gene_expression_2_components/projection.csv`,
    })
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringContaining('projection.csv'),
      expect.objectContaining({ method: 'GET' }),
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('All checks passed')
  })

  it('reports missing optional Xenium files as warnings, not failures', async () => {
    const baseUrl = 'https://example.test/xenium'

    const report = await runDatasetDiagnostics(baseUrl, {
      detectDataset: vi.fn(async () => xeniumDetection(baseUrl)),
      fetcher: statusFetcher(
        { '/gene_panel.json': 403, 'projection.csv': 404 },
        { '/experiment.xenium': XENIUM_EXPERIMENT },
      ),
      rangeValidator: vi.fn(async (url: string) => {
        if (
          url.endsWith('/analysis.zarr.zip') ||
          url.endsWith('/cell_feature_matrix.h5')
        ) {
          throw new Error('HTTP 404')
        }
      }),
    })

    expect(
      report.checks
        .filter((check) =>
          [
            'analysis',
            'feature-matrix-h5',
            'gene-panel',
            'umap-projection',
            'tsne-projection',
          ].includes(check.id),
        )
        .map((check) => [check.id, check.required, check.status]),
    ).toEqual([
      ['feature-matrix-h5', false, 'warning'],
      ['analysis', false, 'warning'],
      ['gene-panel', false, 'warning'],
      ['umap-projection', false, 'warning'],
      ['tsne-projection', false, 'warning'],
    ])
    expect(report.checks.find((check) => check.id === 'umap-projection')?.message).toBe(
      'HTTP 404; analysis/umap/2_components/projection.csv, analysis/umap/projection.csv also could not be read',
    )
    expect(summarizeDatasetDiagnostics(report)).toBe('5 warnings')
  })
  it('passes the Xenium files a manifest declares absent without asking for them', async () => {
    const baseUrl = 'https://example.test/absent-xenium'
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/explorer.json')) {
        return Response.json({
          version: 1,
          platform: 'xenium',
          files: { nucleusBoundaries: null, umap: null },
        })
      }

      return url.endsWith('/experiment.xenium')
        ? Response.json(XENIUM_EXPERIMENT)
        : new Response('{}', { status: 200 })
    })
    const rangeValidator = vi.fn<(url: string) => Promise<void>>(async () => undefined)

    try {
      const report = await runDatasetDiagnostics(baseUrl, { fetcher, rangeValidator })
      const check = (id: string) => report.checks.find((entry) => entry.id === id)

      for (const id of ['nucleus-boundaries', 'umap-projection']) {
        expect(check(id)).toMatchObject({
          required: false,
          status: 'pass',
          message: 'Declared absent in the dataset manifest, so not looked for',
        })
      }
      // What it does not declare absent is still checked.
      expect(check('cell-boundaries')).toMatchObject({
        status: 'pass',
        message: 'Byte-range readable',
      })
      expect(check('tsne-projection')).toMatchObject({ status: 'pass' })
      expect(rangeValidator).toHaveBeenCalledWith(
        `${baseUrl}/cell_boundaries.parquet`,
        expect.anything(),
      )
      const requested = [
        ...fetcher.mock.calls.map(([input]) => String(input)),
        ...rangeValidator.mock.calls.map(([url]) => String(url)),
      ]
      expect(requested.filter((url) => url.includes('nucleus_boundaries'))).toEqual([])
      expect(requested.filter((url) => url.includes('/analysis/umap/'))).toEqual([])
    } finally {
      setDatasetManifest(baseUrl, undefined)
    }
  })
})

const XENIUM_EXPERIMENT = {
  pixel_size: 0.2125,
  images: {
    morphology_filepath: 'morphology.ome.tif',
    morphology_focus_filepath: 'morphology_focus/morphology_focus_0000.ome.tif',
  },
}

function xeniumDetection(baseUrl: string): SpatialDatasetDetection {
  return { platform: 'xenium', baseUrl, checked: [] }
}

// Where the viewer looks for a 16 µm tier's UMAP, in order.
const VISIUM_HD_16UM_UMAP_PATHS = [
  'binned_outputs/square_016um/analysis/umap/gene_expression_2_components/projection.csv',
  'binned_outputs/square_016um/analysis/umap/2_components/projection.csv',
  'binned_outputs/square_016um/analysis/umap/projection.csv',
  'analysis/umap/gene_expression_2_components/projection.csv',
  'analysis/umap/2_components/projection.csv',
  'analysis/umap/projection.csv',
]

function visiumDetection(): Extract<
  SpatialDatasetDetection,
  { readonly platform: 'visium' }
> {
  return {
    platform: 'visium',
    baseUrl: 'https://example.test/visium',
    files: {
      tissuePositions: 'spatial/tissue_positions.csv',
      scalefactors: 'spatial/scalefactors_json.json',
      filteredMatrix: 'filtered_feature_bc_matrix.h5',
      hiresImage: 'spatial/tissue_hires_image.png',
      lowresImage: 'spatial/tissue_lowres_image.png',
    },
    checked: [],
  }
}

function visiumHdDetection(
  bins: Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }>['bins'],
): Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }> {
  return {
    platform: 'visium-hd',
    baseUrl: 'https://example.test/visium',
    bins,
    checked: [],
  }
}

// Answers every request with HTTP 200 and an empty JSON body, except URLs
// ending in a key of `statuses` (that status) or of `json` (that body).
function statusFetcher(
  statuses: Readonly<Record<string, number>>,
  json: Readonly<Record<string, unknown>> = {},
) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const status = Object.entries(statuses).find(([suffix]) => url.endsWith(suffix))?.[1]
    const body = Object.entries(json).find(([suffix]) => url.endsWith(suffix))?.[1]

    if (status !== undefined) {
      return new Response(null, { status })
    }

    return body === undefined ? new Response('{}', { status: 200 }) : Response.json(body)
  })
}

// Like statusFetcher, but a projection CSV answers 404 unless its path under
// https://example.test/visium/ is in `readable`. Suffixes cannot tell the
// root's projection paths from a tier's.
function projectionFetcher(readable: readonly string[]) {
  return vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
    async (input) => {
      const path = String(input).replace('https://example.test/visium/', '')

      return path.endsWith('projection.csv') && !readable.includes(path)
        ? new Response(null, { status: 404 })
        : new Response('{}', { status: 200 })
    },
  )
}

// [method, path] of each projection CSV request, in order.
function projectionRequests(
  fetcher: ReturnType<typeof projectionFetcher>,
): readonly (readonly [string, string])[] {
  return fetcher.mock.calls
    .map(
      ([input, init]) =>
        [
          init?.method ?? 'GET',
          String(input).replace('https://example.test/visium/', ''),
        ] as const,
    )
    .filter(([, path]) => path.endsWith('projection.csv'))
}

function visiumBin(
  binSizeMicrometers: 2 | 8 | 16,
  directory: string,
): Extract<SpatialDatasetDetection, { readonly platform: 'visium-hd' }>['bins'][number] {
  const outputPath = `binned_outputs/${directory}`

  return {
    binSizeMicrometers,
    outputPath,
    tissuePositionsPath: `${outputPath}/spatial/tissue_positions.parquet`,
    scalefactorsPath: `${outputPath}/spatial/scalefactors_json.json`,
    filteredMatrixH5Path: `${outputPath}/filtered_feature_bc_matrix.h5`,
  }
}
