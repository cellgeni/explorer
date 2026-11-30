import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { micrometers } from '../data/coords'
import {
  ANNDATA_ZARR_FIXTURE_ORIGIN,
  annDataZarrFixtureFetcher,
} from '../test/annDataZarrFixtures'
import { withCellMetadata } from '../test/cellMetadataFixtures'
import { byteRangeFetcher, zipArchive } from '../test/zipFixtures'
import { openAnnDataZarrStore } from './annDataZarrStore'
import { AnnDataH5adDataset } from './h5adDataset'

const OBSM_KEYS = ['X_spatial', 'spatial', 'X_umap']

describe('AnnData Zarr stores', () => {
  it('reads a store with consolidated metadata without requesting node metadata', async () => {
    const requests: string[] = []
    const progress: string[] = []
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher: annDataZarrFixtureFetcher({ requests }),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expectTinyAnnData(dataset)
    await expect(embeddingKinds(dataset)).resolves.toContain('X_scvi')
    expect(
      requests.filter((request) => /\/\.z(?:array|group|attrs)$/.test(request)),
    ).toEqual([])
    expect(progress).toContain(
      'AnnData Zarr store opened from consolidated metadata: 27 groups and arrays',
    )
    expect(progress.at(-1)).toBe('AnnData Zarr store ready: 6 cells, 4 genes')
  })

  // A URL each, since opened zips and their bytes are kept by URL.
  it.each([
    ['with consolidated metadata', 'consolidated.zarr.zip', [], 'consolidated', null],
    [
      'without consolidated metadata, walked with the zip directory',
      'walked.zip',
      ['.zmetadata'],
      'walked',
      'zip directory',
    ],
  ] as const)('reads a zipped store %s', async (_, name, leftOut, metadata, listing) => {
    const url = `https://zips.test/${name}`
    const fetcher = byteRangeFetcher(
      new Map([[url, await zippedFixture('tiny.zarr', leftOut)]]),
    )

    await expect(
      openAnnDataZarrStore(url, { fetcher, obsmKeys: OBSM_KEYS }),
    ).resolves.toMatchObject({ metadata, listing })

    const dataset = new AnnDataH5adDataset({ url, zarr: true, fetcher })

    await expectTinyAnnData(dataset)
    // obsm is named by the zip, not probed by name.
    await expect(embeddingKinds(dataset)).resolves.toContain('X_scvi')
  })

  it('stops a profile read when its signal is aborted', async () => {
    const base = annDataZarrFixtureFetcher()
    const matrixSignals: AbortSignal[] = []
    let holdMatrix = false
    const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)

      if (!holdMatrix || !new URL(request.url).pathname.startsWith('/tiny.zarr/X/')) {
        return base(input, init)
      }

      const signal = init?.signal ?? request.signal
      matrixSignals.push(signal)
      return new Promise<Response>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            reject(new DOMException('The request was aborted.', 'AbortError'))
          },
          { once: true },
        )
      })
    }) as typeof fetch
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher,
    })
    await dataset.genePanel()
    holdMatrix = true
    const controller = new AbortController()
    const profile = dataset.matrix(['cell-d'], { signal: controller.signal })

    await vi.waitFor(() => {
      expect(matrixSignals.length).toBeGreaterThan(0)
    })
    controller.abort()

    await expect(profile).rejects.toMatchObject({ name: 'AbortError' })
    expect(matrixSignals.every((signal) => signal.aborted)).toBe(true)
  })

  it('stops its first read once every load waiting on it is cancelled', async () => {
    const host = heldFetcher(annDataZarrFixtureFetcher())
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher: host.fetch,
    })
    const controller = new AbortController()
    const reads = [
      dataset.overview({ signal: controller.signal }),
      dataset.genePanel({ signal: controller.signal }),
    ]

    await vi.waitFor(() => {
      expect(host.sent.length).toBeGreaterThan(0)
    })
    controller.abort()

    for (const read of reads) {
      await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    }

    expect(host.sent.every(({ signal }) => signal?.aborted === true)).toBe(true)
    const sent = host.sent.length
    host.release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(host.sent).toHaveLength(sent)
    // The next caller reads the store again.
    await expect(dataset.cellIds()).resolves.toHaveLength(6)
  })

  it('keeps reading for a caller without a signal when a load is cancelled', async () => {
    const host = heldFetcher(annDataZarrFixtureFetcher())
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher: host.fetch,
    })
    const controller = new AbortController()
    const cancelled = dataset.overview({ signal: controller.signal })
    const kept = dataset.cellIds()

    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    host.release()
    await expect(kept).resolves.toHaveLength(6)
    expect(host.sent.some(({ signal }) => signal?.aborted === true)).toBe(false)
  })

  it('walks a v2 store without consolidated metadata, naming obsm from an S3 listing', async () => {
    const requests: string[] = []
    const progress: string[] = []
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher: annDataZarrFixtureFetcher({
        listing: 'virtual-hosted',
        hidden: ['/tiny.zarr/.zmetadata'],
        requests,
      }),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expectTinyAnnData(dataset)
    await expect(embeddingKinds(dataset)).resolves.toContain('X_scvi')
    expect(requests.filter((request) => request.includes('list-type'))).toEqual([
      '/?list-type=2&delimiter=%2F&prefix=tiny.zarr%2Fobsm%2F',
    ])
    expect(progress).toContain(
      'AnnData Zarr store has no consolidated metadata; read 22 groups and arrays (obsm named by the S3 listing)',
    )
    // Groups the viewer does not read are not walked.
    expect(
      requests.filter((request) =>
        /^\/tiny\.zarr\/(?:layers|obsp|varm|varp|raw)\//.test(request),
      ),
    ).toEqual([])
    // A node's .zattrs encoding names its kind, so the other kind's metadata
    // is not requested.
    expect(requests).not.toContain('/tiny.zarr/obs/.zarray')
    expect(requests).not.toContain('/tiny.zarr/obs/score/.zgroup')
  })

  it('probes well-known obsm names when the host has no listing', async () => {
    const fetcher = annDataZarrFixtureFetcher({ hidden: ['/tiny.zarr/.zmetadata'] })
    const opened = await openAnnDataZarrStore(
      `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      {
        fetcher,
        obsmKeys: OBSM_KEYS,
      },
    )

    expect(opened).toMatchObject({ zarrFormat: 2, metadata: 'walked', listing: null })
    expect(nodePaths(opened.store.contents(), '/obsm/')).toEqual([
      '/obsm/X_umap',
      '/obsm/spatial',
    ])

    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher,
    })

    await expectTinyAnnData(dataset)
    await expect(embeddingKinds(dataset)).resolves.not.toContain('X_scvi')
  })

  it('opens obs columns whose names hold %, # and ?', async () => {
    const name = '% cluster #1?'
    const fixture = annDataZarrFixtureFetcher({
      hidden: ['/tiny.zarr/.zmetadata'],
      aliases: { [`/tiny.zarr/obs/${name}`]: '/tiny.zarr/obs/cluster' },
    })
    // The fixture's cluster column, renamed.
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)

      if (new URL(request.url).pathname !== '/tiny.zarr/obs/.zattrs') {
        return fixture(request)
      }

      const attrs = (await (await fixture(request)).json()) as Record<string, unknown>
      return new Response(
        JSON.stringify({ ...attrs, 'column-order': [name, 'score', 'stage  '] }),
      )
    }) as typeof fetch
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      zarr: true,
      fetcher,
    })

    await expect(dataset.annotationGroups()).resolves.toContainEqual(
      expect.objectContaining({ label: name, groupingName: name, groupCount: 2 }),
    )
  })

  it('walks a v3 store with a CSR X', async () => {
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.v3.zarr`,
      zarr: true,
      fetcher: annDataZarrFixtureFetcher({ listing: 'virtual-hosted' }),
    })

    await expectTinyAnnData(dataset)
    await expect(embeddingKinds(dataset)).resolves.toContain('X_scvi')
  })

  // anndata writes an obs column missing in every cell as a categorical with
  // a zero-length categories array, which zarrita read as an error.
  it('opens a store with a categorical that has no categories', async () => {
    const dataset = new AnnDataH5adDataset({
      url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/empty-category.v3.zarr`,
      zarr: true,
      fetcher: annDataZarrFixtureFetcher(),
    })

    await expect(dataset.annotationGroups()).resolves.toContainEqual({
      id: 'analysis:sex',
      label: 'sex',
      groupingName: 'sex',
      groupCount: 0,
    })
    await expect(dataset.annotations({ groupId: 'analysis:sex' })).resolves.toEqual([])
    const [cell] = withCellMetadata(await dataset.overview())
    expect(cell?.metadata).toMatchObject({ cluster: 'A', 'stage  ': 'early' })
    expect(cell?.metadata).not.toHaveProperty('sex')
  })

  // anndata chunks a large obsm matrix two columns wide, so z is in chunks of
  // its own.
  it.each([
    { name: 'consolidated metadata', hidden: [] },
    { name: 'a walk', hidden: ['/stack.zarr/.zmetadata'] },
  ])(
    'places cells in 3D by a third obsm spatial column, read from $name',
    async ({ hidden }) => {
      const dataset = new AnnDataH5adDataset({
        url: `${ANNDATA_ZARR_FIXTURE_ORIGIN}/stack.zarr`,
        zarr: true,
        fetcher: annDataZarrFixtureFetcher({ hidden }),
      })

      expect(
        (await dataset.overview()).map((point) => [
          point.cellId,
          point.position.x,
          point.z,
        ]),
      ).toEqual([
        ['cell-a', 0, 0],
        ['cell-b', 10, 0],
        ['cell-c', 0, 60],
        ['cell-d', 10, 60],
        ['cell-e', 5, 120],
        ['cell-f', 20, 120],
      ])
    },
  )

  it('lists a path-style S3 bucket', async () => {
    const requests: string[] = []
    const opened = await openAnnDataZarrStore(
      `${ANNDATA_ZARR_FIXTURE_ORIGIN}/bucket/tiny.v3.zarr`,
      {
        fetcher: annDataZarrFixtureFetcher({ listing: 'path-style', requests }),
        obsmKeys: OBSM_KEYS,
      },
    )

    expect(opened).toMatchObject({
      zarrFormat: 3,
      metadata: 'walked',
      listing: 'S3 listing',
    })
    expect(nodePaths(opened.store.contents(), '/obsm/')).toEqual([
      '/obsm/X_scvi',
      '/obsm/X_umap',
      '/obsm/spatial',
    ])
    expect(requests.filter((request) => request.includes('list-type'))).toEqual([
      '/?list-type=2&delimiter=%2F&prefix=bucket%2Ftiny.v3.zarr%2Fobsm%2F',
      '/bucket?list-type=2&delimiter=%2F&prefix=tiny.v3.zarr%2Fobsm%2F',
    ])
  })

  it('lists folders from index pages', async () => {
    const opened = await openAnnDataZarrStore(
      `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`,
      {
        fetcher: annDataZarrFixtureFetcher({
          listing: 'index page',
          hidden: ['/tiny.zarr/.zmetadata'],
        }),
        obsmKeys: OBSM_KEYS,
      },
    )

    expect(opened).toMatchObject({ metadata: 'walked', listing: 'index page' })
    expect(nodePaths(opened.store.contents(), '/obsm/')).toEqual([
      '/obsm/X_scvi',
      '/obsm/X_umap',
      '/obsm/spatial',
    ])
  })

  it('reports a URL that holds no Zarr group', async () => {
    await expect(
      openAnnDataZarrStore(`${ANNDATA_ZARR_FIXTURE_ORIGIN}/missing.zarr`, {
        fetcher: annDataZarrFixtureFetcher(),
      }),
    ).rejects.toThrow(
      `No Zarr group was found at ${ANNDATA_ZARR_FIXTURE_ORIGIN}/missing.zarr (no zarr.json or .zgroup).`,
    )
  })
})

async function expectTinyAnnData(dataset: AnnDataH5adDataset): Promise<void> {
  await expect(dataset.genePanel()).resolves.toEqual(['Actb', 'Gad1', 'Gapdh', 'Sst'])
  // URL resolution would trim the column name's trailing spaces.
  await expect(dataset.annotationGroups()).resolves.toEqual([
    {
      id: 'analysis:cluster',
      label: 'cluster',
      groupingName: 'cluster',
      groupCount: 2,
    },
    {
      id: 'analysis:stage',
      label: 'stage  ',
      groupingName: 'stage  ',
      groupCount: 2,
    },
  ])
  const expression = await dataset.geneExpression(
    {
      minX: micrometers(0),
      maxX: micrometers(20),
      minY: micrometers(0),
      maxY: micrometers(20),
    },
    ['Gapdh'],
  )
  expect(expression.elements.map((element) => [element.id, element.count])).toEqual([
    ['cell-a', 5],
    ['cell-b', 0],
    ['cell-c', 6],
    ['cell-d', 8],
    ['cell-e', 0],
    ['cell-f', 0],
  ])
  const matrix = await dataset.matrix(['cell-d'])
  expect(matrix.cells.get('cell-d')).toEqual({
    geneNames: ['Actb', 'Gapdh'],
    counts: [7, 8],
  })
}

// A fixture store zipped as `store/...`, as zipping its folder writes it,
// less the files named relative to it.
async function zippedFixture(
  store: string,
  leftOut: readonly string[],
): Promise<Uint8Array> {
  const folder = join(process.cwd(), 'src/test/fixtures/anndata-zarr', store)
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
      .filter((path) => !leftOut.includes(path))
      .map(async (path) => ({
        name: `${store}/${path}`,
        data: new Uint8Array(await readFile(join(folder, path))),
      })),
  )

  return zipArchive(files)
}

async function embeddingKinds(dataset: AnnDataH5adDataset): Promise<string[]> {
  return (await dataset.embeddingOptions()).map((option) => option.kind)
}

function nodePaths(
  nodes: readonly { readonly path: string }[],
  prefix: string,
): string[] {
  return nodes
    .map((node) => node.path)
    .filter((path) => path.startsWith(prefix))
    .sort()
}

// Holds each request until `release`, after which requests pass straight
// through. A held request fails when its signal aborts.
function heldFetcher(fetcher: typeof fetch) {
  const sent: { readonly url: string; readonly signal: AbortSignal | undefined }[] = []
  let held: (() => void)[] | null = []
  const heldFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const signal = init?.signal ?? request.signal
    sent.push({ url: request.url, signal })

    return new Promise<Response>((resolve, reject) => {
      const send = () => {
        if (!signal.aborted) {
          fetcher(input, init).then(resolve, reject)
        }
      }

      signal.addEventListener(
        'abort',
        () => {
          reject(new DOMException('The request was aborted.', 'AbortError'))
        },
        { once: true },
      )

      if (held === null) {
        send()
      } else {
        held.push(send)
      }
    })
  }) as typeof fetch

  return {
    fetch: heldFetch,
    sent,
    release: () => {
      const waiting = held ?? []
      held = null

      for (const send of waiting) {
        send()
      }
    },
  }
}
