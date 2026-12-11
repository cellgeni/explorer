import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createH5Bytes,
  writeFeatureBarcodeMatrix,
  writeLargeFeatureBarcodeMatrix,
  writeTinyFeatureSlice,
  type LargeFeatureBarcodeMatrix,
} from '../test/h5Fixtures'
import {
  createH5FileHandler,
  H5_WHOLE_FILE_MAX_BYTES,
  type H5FileHandlerOptions,
} from './h5FileCore'
import {
  H5_RANGE_UNSUPPORTED_ERROR,
  type H5FileWorkerRequest,
  type H5FileWorkerResponse,
} from './h5FileMessages'
import { unpackGexResult } from './h5MatrixCellsPayload'
import { clearHostResponses } from '../data/hostResponses'
import { grantS3Access, resetS3Access, setS3AccessClock } from '../data/s3Access'
import { createRemoteRangeRead } from './h5RangeFile'
import { zipArchive } from '../test/zipFixtures'

type RequestWithoutId = H5FileWorkerRequest extends infer Request
  ? Request extends H5FileWorkerRequest
    ? Omit<Request, 'id'>
    : never
  : never

interface Reply {
  readonly response: H5FileWorkerResponse
  readonly transfer: readonly Transferable[]
}

function createHarness(options: H5FileHandlerOptions = {}) {
  const replies: Reply[] = []
  const handler = createH5FileHandler((response, transfer) => {
    replies.push({ response, transfer })
  }, options)
  let nextId = 1

  return {
    handler,
    async send(request: RequestWithoutId): Promise<Reply> {
      const id = nextId
      nextId += 1
      await handler.handle({ ...request, id } as H5FileWorkerRequest)
      const reply = replies.find((candidate) => candidate.response.id === id)

      if (reply === undefined) {
        throw new Error(`No reply to request ${id}.`)
      }

      return reply
    },
  }
}

async function createAnnDataLikeFile(): Promise<Uint8Array> {
  return createH5Bytes((file) => {
    file.create_attribute('encoding-type', 'anndata')
    const obs = file.create_group('obs')
    obs.create_attribute('_index', 'cell_id')
    obs.create_attribute('column-order', ['score'])
    obs.create_dataset({ name: 'cell_id', data: ['a', 'b', 'c'] })
    obs.create_dataset({ name: 'score', data: new Float32Array([0.5, 1.5, 2.5]) })
    const obsm = file.create_group('obsm')
    obsm.create_dataset({
      name: 'spatial',
      data: new Float64Array([0, 0, 1, 1, 2, 2]),
      shape: [3, 2],
    })
    file.create_soft_link('/obs/score', 'score_link')
  })
}

async function createLargeMatrixFile(): Promise<{
  readonly bytes: Uint8Array
  readonly matrix: LargeFeatureBarcodeMatrix
}> {
  let matrix: LargeFeatureBarcodeMatrix | null = null
  const bytes = await createH5Bytes((file) => {
    matrix = writeLargeFeatureBarcodeMatrix(file)
  })

  return { bytes, matrix: matrix as unknown as LargeFeatureBarcodeMatrix }
}

interface RangeServerOptions {
  // Send Content-Range, which CORS hides on some hosts.
  readonly contentRange?: boolean
  readonly answersRange?: boolean
  readonly answersHead?: boolean
}

// Stubs fetch with a server for `bytes`, and returns the requests it got.
function stubRangeServer(bytes: Uint8Array, options: RangeServerOptions = {}) {
  const requests: { readonly method: string; readonly range: string | null }[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const range = new Headers(init?.headers).get('range')
      requests.push({ method, range })

      if (method === 'HEAD') {
        return options.answersHead === false
          ? new Response(null, { status: 403 })
          : new Response(null, {
              headers: { 'content-length': String(bytes.byteLength) },
            })
      }

      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')

      if (match === null || options.answersRange === false) {
        return new Response(bytes.slice())
      }

      const start = Number(match[1])
      const end = Math.min(Number(match[2]) + 1, bytes.byteLength)

      return new Response(bytes.slice(start, end), {
        status: 206,
        headers:
          options.contentRange === false
            ? {}
            : { 'content-range': `bytes ${start}-${end - 1}/${bytes.byteLength}` },
      })
    }),
  )

  return requests
}

// Synchronous range reads of `bytes` that record each range and can fail.
function memoryRangeReads(bytes: Uint8Array) {
  const reads: (readonly [number, number])[] = []
  const state = { failing: false }
  const options: H5FileHandlerOptions = {
    createRangeRead: (url, label) => {
      expect([url, label]).toEqual(['https://example.test/m.h5', 'm.h5'])

      return (start, end) => {
        reads.push([start, end])

        if (state.failing) {
          throw new Error(`m.h5 returned HTTP 503 for bytes ${start}-${end - 1}.`)
        }

        return bytes.slice(start, end)
      }
    },
  }

  return { reads, state, options }
}

const rangeSource = {
  kind: 'url',
  url: 'https://example.test/m.h5',
  label: 'm.h5',
} as const

function cellsOf(reply: Reply) {
  if (!reply.response.ok || reply.response.op !== 'matrix-cells') {
    throw new Error(`Expected matrix cells, got ${JSON.stringify(reply.response)}.`)
  }

  return unpackGexResult<string>(reply.response.cells).cells
}

describe('createH5FileHandler', () => {
  it('opens a file into a tree of groups, datasets and attributes', async () => {
    const harness = createHarness()
    const { response } = await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: true,
    })

    expect(response).toMatchObject({ ok: true, op: 'open' })

    if (!response.ok || response.op !== 'open' || response.tree === null) {
      throw new Error('Expected a tree.')
    }

    const tree = response.tree
    expect(tree.attrs).toEqual([['encoding-type', 'anndata']])
    expect(tree.children.map(([name]) => name)).toEqual(['obs', 'obsm', 'score_link'])

    const obs = tree.children[0]?.[1]
    expect(obs).toMatchObject({
      kind: 'group',
      attrs: expect.arrayContaining([
        ['_index', 'cell_id'],
        ['column-order', ['score']],
      ]),
    })
    expect(obs?.kind === 'group' ? obs.children : []).toEqual([
      [
        'cell_id',
        { kind: 'dataset', attrs: [], shape: [3], itemSize: expect.any(Number) },
      ],
      ['score', { kind: 'dataset', attrs: [], shape: [3], itemSize: 4 }],
    ])
    // A soft link to a dataset resolves to that dataset.
    expect(tree.children[2]?.[1]).toMatchObject({ kind: 'dataset', shape: [3] })
    expect(tree.children[1]?.[1]).toEqual({
      kind: 'group',
      attrs: [],
      children: [['spatial', { kind: 'dataset', attrs: [], shape: [3, 2], itemSize: 8 }]],
    })
  })

  it('walks only the tree paths asked for, and the groups above them', async () => {
    const harness = createHarness()
    const { response } = await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: true,
      // A path below one walked whole, and one that is missing, add nothing.
      treePaths: ['obs/score', 'obsm', 'obsm/spatial', 'uns/spatial'],
    })

    if (!response.ok || response.op !== 'open' || response.tree === null) {
      throw new Error('Expected a tree.')
    }

    expect(response.tree.attrs).toEqual([['encoding-type', 'anndata']])
    expect(response.tree.children).toEqual([
      [
        'obs',
        {
          kind: 'group',
          attrs: expect.arrayContaining([['_index', 'cell_id']]),
          children: [['score', { kind: 'dataset', attrs: [], shape: [3], itemSize: 4 }]],
        },
      ],
      [
        'obsm',
        {
          kind: 'group',
          attrs: [],
          children: [
            ['spatial', { kind: 'dataset', attrs: [], shape: [3, 2], itemSize: 8 }],
          ],
        },
      ],
    ])
  })

  it('walks the children whose names end as a `*` part of a tree path does', async () => {
    const harness = createHarness()
    const { response } = await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: true,
      // As H5AD's `uns/*_colors`.
      treePaths: ['obs/*_id'],
    })

    if (!response.ok || response.op !== 'open' || response.tree === null) {
      throw new Error('Expected a tree.')
    }

    expect(response.tree.children).toEqual([
      [
        'obs',
        {
          kind: 'group',
          attrs: expect.arrayContaining([['_index', 'cell_id']]),
          children: [
            [
              'cell_id',
              { kind: 'dataset', attrs: [], shape: [3], itemSize: expect.any(Number) },
            ],
          ],
        },
      ],
    ])
  })

  it('opens without a tree when none is asked for', async () => {
    const harness = createHarness()
    const { response } = await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: false,
    })

    expect(response).toEqual({ id: 1, ok: true, op: 'open', tree: null, range: null })
  })

  it('reads a slice of a numeric dataset', async () => {
    const harness = createHarness()
    await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: false,
    })

    const rows = await harness.send({
      op: 'read',
      path: '/obsm/spatial',
      slice: [[1, 3], null],
    })
    const column = await harness.send({
      op: 'read',
      path: '/obsm/spatial',
      slice: [
        [0, 3],
        [1, 2],
      ],
    })
    const values = await harness.send({ op: 'read', path: '/obs/score', slice: [[2, 3]] })

    expect(rows.response).toMatchObject({
      ok: true,
      value: new Float64Array([1, 1, 2, 2]),
    })
    expect(column.response).toMatchObject({
      ok: true,
      value: new Float64Array([0, 1, 2]),
    })
    expect(values.response).toMatchObject({ ok: true, value: new Float32Array([2.5]) })
  })

  it('reads datasets by path and transfers typed arrays', async () => {
    const harness = createHarness()
    await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: false,
    })

    const strings = await harness.send({ op: 'read', path: '/obs/cell_id' })
    expect(strings.response).toMatchObject({ ok: true, value: ['a', 'b', 'c'] })
    expect(strings.transfer).toEqual([])

    const numbers = await harness.send({ op: 'read', path: 'obsm/spatial' })
    const value =
      numbers.response.ok && numbers.response.op === 'read'
        ? numbers.response.value
        : null
    expect(value).toEqual(new Float64Array([0, 0, 1, 1, 2, 2]))
    expect(numbers.transfer).toEqual([(value as Float64Array).buffer])
  })

  it('answers a read of a group, a missing path or a closed file with an error', async () => {
    const harness = createHarness()

    await expect(harness.send({ op: 'read', path: '/obs' })).resolves.toMatchObject({
      response: { ok: false, error: 'The H5 file is not open.' },
    })

    await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: false,
    })

    await expect(harness.send({ op: 'read', path: '/obs' })).resolves.toMatchObject({
      response: { ok: false, error: 'H5 path /obs is not a dataset.' },
    })
    await expect(harness.send({ op: 'read', path: '/missing' })).resolves.toMatchObject({
      response: { ok: false, error: 'H5 path /missing is not a dataset.' },
    })

    harness.handler.close()

    await expect(
      harness.send({ op: 'read', path: '/obs/cell_id' }),
    ).resolves.toMatchObject({
      response: { ok: false, error: 'The H5 file is not open.' },
    })
  })

  it('refuses a second file and bytes that are not HDF5', async () => {
    const harness = createHarness()

    await expect(
      harness.send({
        op: 'open',
        source: { kind: 'bytes', bytes: new Uint8Array([1, 2, 3, 4]) },
        tree: false,
      }),
    ).resolves.toMatchObject({
      response: { ok: false, error: 'The file is not a readable HDF5 file.' },
    })

    await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: false,
    })
    await expect(
      harness.send({
        op: 'open',
        source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
        tree: false,
      }),
    ).resolves.toMatchObject({
      response: { ok: false, error: 'The H5 file worker already holds a file.' },
    })
  })

  it('runs requests in order, so a read sent with open waits for the file', async () => {
    const replies: H5FileWorkerResponse[] = []
    const handler = createH5FileHandler((response) => {
      replies.push(response)
    })
    const bytes = await createAnnDataLikeFile()

    await Promise.all([
      handler.handle({
        id: 1,
        op: 'open',
        source: { kind: 'bytes', bytes },
        tree: false,
      }),
      handler.handle({ id: 2, op: 'read', path: '/obs/cell_id' }),
    ])

    expect(replies.map((reply) => [reply.id, reply.ok])).toEqual([
      [1, true],
      [2, true],
    ])
  })

  it('reads feature-barcode matrix rows into a packed result', async () => {
    const harness = createHarness()
    await harness.send({
      op: 'open',
      source: {
        kind: 'bytes',
        bytes: await createH5Bytes((file) => {
          writeFeatureBarcodeMatrix(file, ['AAAC-1', 'TTGG-1'])
        }),
      },
      tree: false,
    })

    const first = await harness.send({
      op: 'matrix-cells',
      elementIds: ['TTGG-1', 'missing', 'AAAC-1'],
    })

    if (!first.response.ok || first.response.op !== 'matrix-cells') {
      throw new Error('Expected matrix cells.')
    }

    expect(first.transfer).toHaveLength(3)
    const result = unpackGexResult<string>(first.response.cells)
    expect(result.geneNames).toEqual(['Actb', 'Gad1'])
    expect(result.cells.get('AAAC-1')).toEqual({ geneNames: ['Actb'], counts: [5] })
    expect(result.cells.get('TTGG-1')).toEqual({
      geneNames: ['Actb', 'Gad1'],
      counts: [2, 3],
    })
    expect(result.cells.get('missing')).toEqual({ geneNames: [], counts: [] })

    // The barcodes are read once; a second request reuses them.
    const second = await harness.send({ op: 'matrix-cells', elementIds: ['AAAC-1'] })
    expect(second.response).toMatchObject({ ok: true, op: 'matrix-cells' })
  })

  it('fetches a URL source itself', async () => {
    const bytes = await createAnnDataLikeFile()
    const fetcher = vi.fn(async () => new Response(bytes.slice()))
    vi.stubGlobal('fetch', fetcher)

    try {
      const harness = createHarness()
      await expect(
        harness.send({
          op: 'open',
          source: { kind: 'url', url: 'https://example.test/a.h5', label: 'a.h5' },
          tree: false,
        }),
      ).resolves.toMatchObject({ response: { ok: true, op: 'open' } })
      expect(fetcher).toHaveBeenCalledWith('https://example.test/a.h5', expect.anything())
      await expect(
        harness.send({ op: 'read', path: '/obs/cell_id' }),
      ).resolves.toMatchObject({ response: { ok: true, value: ['a', 'b', 'c'] } })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('names a URL source in its HTTP error and keeps a fetch error name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('missing', { status: 404 })),
    )

    try {
      await expect(
        createHarness().send({
          op: 'open',
          source: { kind: 'url', url: 'https://example.test/a.h5', label: 'a.h5' },
          tree: false,
        }),
      ).resolves.toMatchObject({
        response: { ok: false, error: 'a.h5 returned HTTP 404.' },
      })

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('Failed to fetch')
        }),
      )

      await expect(
        createHarness().send({
          op: 'open',
          source: { kind: 'url', url: 'https://example.test/a.h5', label: 'a.h5' },
          tree: false,
        }),
      ).resolves.toMatchObject({
        response: { ok: false, error: 'Failed to fetch', errorName: 'TypeError' },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('builds a matrix reader with too many barcodes to keep for each request', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    const harness = createHarness({ maxKeptMatrixBarcodes: 10 })
    await harness.send({ op: 'open', source: { kind: 'bytes', bytes }, tree: false })

    for (const row of [3, 30_003]) {
      const id = matrix.barcodes[row] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))
      expect(cells.get(id)).toEqual(matrix.cell(row))
    }
  })

  it('reads Visium HD feature slices, indexing the file once', async () => {
    const harness = createHarness()
    await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createH5Bytes(writeTinyFeatureSlice) },
      tree: false,
    })
    const read = async (genes: readonly string[]) => {
      const reply = await harness.send({
        op: 'feature-slice',
        targets: [
          { id: 'BC-0', row: 0, col: 0 },
          { id: 'BC-1', row: 1, col: 0 },
        ],
        genes,
        binSizeMicrometers: 16,
      })

      if (!reply.response.ok || reply.response.op !== 'feature-slice') {
        throw new Error(
          `Expected a feature slice, got ${JSON.stringify(reply.response)}.`,
        )
      }

      return unpackGexResult<string>(reply.response.cells)
    }

    const first = await read(['Actb', 'Gad1', 'Missing'])
    expect(first.geneNames).toEqual(['Actb', 'Gad1', 'Missing'])
    expect(first.cells.get('BC-1')).toEqual({
      geneNames: ['Actb', 'Gad1'],
      counts: [12, 4],
    })

    const second = await read(['Gad1'])
    expect(second.cells.get('BC-0')).toEqual({ geneNames: [], counts: [] })
    expect(second.cells.get('BC-1')).toEqual({ geneNames: ['Gad1'], counts: [4] })

    await expect(
      harness.send({
        op: 'feature-slice',
        targets: [{ id: 'BC-0', row: 0, col: 0 }],
        genes: ['Actb'],
        binSizeMicrometers: 3,
      }),
    ).resolves.toMatchObject({ response: { ok: false } })
  })

  it('reads a URL source by range when it can make range requests', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    const requests = stubRangeServer(bytes)
    const { reads, options } = memoryRangeReads(bytes)

    try {
      const harness = createHarness(options)
      await expect(
        harness.send({ op: 'open', source: rangeSource, tree: false }),
      ).resolves.toMatchObject({ response: { ok: true, op: 'open' } })

      const ids = [matrix.barcodes[5] ?? '', matrix.barcodes[39_000] ?? '']
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: ids }))
      expect(cells.get(ids[0] ?? '')).toEqual(matrix.cell(5))
      expect(cells.get(ids[1] ?? '')).toEqual(matrix.cell(39_000))

      // One request for the start of the file, which gives its size.
      expect(requests).toEqual([{ method: 'GET', range: 'bytes=0-1048575' }])
      expect(reads.length).toBeGreaterThan(0)
      const fetched =
        1024 * 1024 + reads.reduce((sum, [start, end]) => sum + end - start, 0)
      expect(fetched).toBeLessThan(bytes.byteLength)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports the range reads of a URL source at open and when asked', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    stubRangeServer(bytes)
    const { reads, options } = memoryRangeReads(bytes)

    try {
      const harness = createHarness(options)
      const opened = await harness.send({ op: 'open', source: rangeSource, tree: false })
      const readsAtOpen = reads.length

      expect(opened.response).toMatchObject({
        ok: true,
        op: 'open',
        range: { size: bytes.byteLength, requests: readsAtOpen },
      })

      await harness.send({ op: 'matrix-cells', elementIds: [matrix.barcodes[9] ?? ''] })
      const stats = await harness.send({ op: 'stats' })

      expect(reads.length).toBeGreaterThan(readsAtOpen)
      const fetchedBytes = reads.reduce((sum, [start, end]) => sum + end - start, 0)
      expect(stats.response).toEqual({
        id: 3,
        ok: true,
        op: 'stats',
        range: { size: bytes.byteLength, requests: reads.length, fetchedBytes },
        memoryBytes: expect.any(Number),
      })
      // h5wasm's memory and the blocks it read, which it keeps (O20).
      expect((stats.response as { memoryBytes: number }).memoryBytes).toBeGreaterThan(
        fetchedBytes,
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('fails a range-only source that cannot be read by range', async () => {
    const { bytes } = await createLargeMatrixFile()
    const rangeOnly = { ...rangeSource, rangeOnly: true }
    const unsupported = {
      response: { ok: false, errorName: H5_RANGE_UNSUPPORTED_ERROR },
    }

    try {
      // No synchronous range reads, as on the main thread: nothing is fetched.
      let requests = stubRangeServer(bytes)
      await expect(
        createHarness().send({ op: 'open', source: rangeOnly, tree: false }),
      ).resolves.toMatchObject(unsupported)
      expect(requests).toEqual([])

      // A server that ignores Range.
      requests = stubRangeServer(bytes, { answersRange: false })
      await expect(
        createHarness(memoryRangeReads(bytes).options).send({
          op: 'open',
          source: rangeOnly,
          tree: false,
        }),
      ).resolves.toMatchObject({
        response: {
          ok: false,
          errorName: H5_RANGE_UNSUPPORTED_ERROR,
          error: 'm.h5 ignored a range request (HTTP 200).',
        },
      })
      expect(requests).toHaveLength(1)

      // A file whose size neither Content-Range nor HEAD gives.
      requests = stubRangeServer(bytes, { contentRange: false, answersHead: false })
      await expect(
        createHarness(memoryRangeReads(bytes).options).send({
          op: 'open',
          source: rangeOnly,
          tree: false,
        }),
      ).resolves.toMatchObject(unsupported)
      expect(requests.map(({ method }) => method)).toEqual(['GET', 'HEAD'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads the size from HEAD when CORS hides Content-Range', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    const requests = stubRangeServer(bytes, { contentRange: false })
    const { reads, options } = memoryRangeReads(bytes)

    try {
      const harness = createHarness(options)
      await harness.send({ op: 'open', source: rangeSource, tree: false })
      const id = matrix.barcodes[77] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))

      expect(cells.get(id)).toEqual(matrix.cell(77))
      expect(requests).toEqual([
        { method: 'GET', range: 'bytes=0-1048575' },
        { method: 'HEAD', range: null },
      ])
      expect(reads.length).toBeGreaterThan(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens the whole file a server sends for a range request', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    const requests = stubRangeServer(bytes, { answersRange: false })
    const { reads, options } = memoryRangeReads(bytes)

    try {
      const harness = createHarness(options)
      await harness.send({ op: 'open', source: rangeSource, tree: false })
      const id = matrix.barcodes[1] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))

      expect(cells.get(id)).toEqual(matrix.cell(1))
      expect(requests).toHaveLength(1)
      expect(reads).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('fetches a file of unknown size whole', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    const requests = stubRangeServer(bytes, { contentRange: false, answersHead: false })
    const { reads, options } = memoryRangeReads(bytes)

    try {
      const harness = createHarness(options)
      await harness.send({ op: 'open', source: rangeSource, tree: false })
      const id = matrix.barcodes[2] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))

      expect(cells.get(id)).toEqual(matrix.cell(2))
      expect(requests).toEqual([
        { method: 'GET', range: 'bytes=0-1048575' },
        { method: 'HEAD', range: null },
        { method: 'GET', range: null },
      ])
      expect(reads).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('answers with a failed range read, not the values h5wasm returned', async () => {
    const { bytes } = await createLargeMatrixFile()
    stubRangeServer(bytes)
    const { state, options } = memoryRangeReads(bytes)

    try {
      const harness = createHarness(options)
      await harness.send({ op: 'open', source: rangeSource, tree: false })
      state.failing = true

      await expect(
        harness.send({ op: 'matrix-cells', elementIds: ['cell000003-1'] }),
      ).resolves.toMatchObject({
        response: {
          ok: false,
          error: expect.stringMatching(/^m\.h5 returned HTTP 503 for bytes \d+-\d+\.$/),
        },
      })
      await expect(harness.send({ op: 'read', path: '/padding' })).resolves.toMatchObject(
        {
          response: {
            ok: false,
            error: expect.stringMatching(/^m\.h5 returned HTTP 503/),
          },
        },
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  describe('a file downloaded whole is bounded', () => {
    const MIB = 1024 * 1024

    afterEach(() => {
      vi.unstubAllGlobals()
      clearHostResponses()
    })

    // A body that sends `chunkBytes` at a time without end, counting what was
    // pulled, so a reader that does not stop reads for ever.
    function endlessBody(chunkBytes: number) {
      const state = { pulled: 0, cancelled: false }
      const chunk = new Uint8Array(chunkBytes)
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            state.pulled += chunkBytes
            controller.enqueue(chunk)
          },
          cancel() {
            state.cancelled = true
          },
        },
        { highWaterMark: 0 },
      )

      return { state, stream }
    }

    // A host that sends the whole file for every request, whatever Range says,
    // and refuses HEAD.
    function stubWholeFileHost(reply: () => Response) {
      const requests: { readonly method: string; readonly range: string | null }[] = []

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          requests.push({
            method: init?.method ?? 'GET',
            range: new Headers(init?.headers).get('range'),
          })

          return init?.method === 'HEAD' ? new Response(null, { status: 403 }) : reply()
        }),
      )

      return requests
    }

    const failure = (reply: Reply) => (reply.response.ok ? undefined : reply.response)

    it('uses the H5AD whole-file limit', () => {
      expect(H5_WHOLE_FILE_MAX_BYTES).toBe(300 * MIB)
    })

    it('refuses a file that a host ignoring Range declares over the limit, reading none of it', async () => {
      const body = endlessBody(MIB)
      const requests = stubWholeFileHost(
        () =>
          new Response(body.stream, {
            status: 200,
            headers: { 'content-length': String(400 * MIB) },
          }),
      )

      const reply = await createHarness(memoryRangeReads(new Uint8Array(1)).options).send(
        {
          op: 'open',
          source: rangeSource,
          tree: false,
        },
      )

      expect(failure(reply)).toMatchObject({
        ok: false,
        errorName: 'H5WholeFileTooLargeError',
        error: expect.stringMatching(
          /^m\.h5 cannot be read in parts: the host did not answer range requests \(HTTP 200\)\. It would have to be downloaded whole, and at 400 MiB it is over the 300 MiB limit for that\. Host it where range requests are answered and its size is readable\.$/,
        ) as string,
      })
      expect(body.state).toEqual({ pulled: 0, cancelled: true })
      expect(requests).toHaveLength(1)
    })

    it('stops downloading a body of no declared length when it passes the limit', async () => {
      const body = endlessBody(8 * MIB)
      stubWholeFileHost(() => new Response(body.stream, { status: 200 }))

      const reply = await createHarness(memoryRangeReads(new Uint8Array(1)).options).send(
        {
          op: 'open',
          source: rangeSource,
          tree: false,
        },
      )

      expect(failure(reply)).toMatchObject({
        errorName: 'H5WholeFileTooLargeError',
        error: expect.stringContaining(
          'and it is larger than the 300 MiB limit',
        ) as string,
      })
      expect(body.state.cancelled).toBe(true)
      // Past the limit by one chunk, not further.
      expect(body.state.pulled).toBe(304 * MIB)
    })

    it('refuses a file of unknown size over the limit, whose whole download it needs', async () => {
      const body = endlessBody(MIB)
      let requested = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'HEAD') {
            return new Response(null, { status: 403 })
          }

          requested += 1

          // The range read is answered, without Content-Range; the second read,
          // for the whole file, is not.
          return requested === 1
            ? new Response(new Uint8Array(MIB), { status: 206 })
            : new Response(body.stream, {
                status: 200,
                headers: { 'content-length': String(500 * MIB) },
              })
        }),
      )

      const reply = await createHarness(memoryRangeReads(new Uint8Array(1)).options).send(
        {
          op: 'open',
          source: rangeSource,
          tree: false,
        },
      )

      expect(failure(reply)).toMatchObject({
        errorName: 'H5WholeFileTooLargeError',
        error: expect.stringMatching(
          /^m\.h5 cannot be read in parts: the host did not give its size\. It would have to be downloaded whole, and at 500 MiB/,
        ) as string,
      })
      expect(body.state).toEqual({ pulled: 0, cancelled: true })
    })

    it('refuses a file over the limit where there is no range read at all', async () => {
      const body = endlessBody(MIB)
      stubWholeFileHost(
        () =>
          new Response(body.stream, {
            status: 200,
            headers: { 'content-length': String(400 * MIB) },
          }),
      )

      const reply = await createHarness().send({
        op: 'open',
        source: rangeSource,
        tree: false,
      })

      expect(failure(reply)).toMatchObject({ errorName: 'H5WholeFileTooLargeError' })
      expect(body.state).toEqual({ pulled: 0, cancelled: true })
    })

    it('still opens a file under the limit that a host sends whole', async () => {
      const { bytes, matrix } = await createLargeMatrixFile()
      stubRangeServer(bytes, { answersRange: false })
      const harness = createHarness(memoryRangeReads(bytes).options)
      await harness.send({ op: 'open', source: rangeSource, tree: false })
      const id = matrix.barcodes[3] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))

      expect(cells.get(id)).toEqual(matrix.cell(3))
    })

    it('asks a host that refuses HEAD to scripts for the size with a one-byte GET', async () => {
      const { bytes } = await createLargeMatrixFile()
      const requests: { readonly method: string; readonly range: string | null }[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const method = init?.method ?? 'GET'
          const range = new Headers(init?.headers).get('range')
          requests.push({ method, range })

          // A GET-only CORS bucket: HEAD fails as a network error, and
          // Content-Range is the one thing the page can read of a range.
          if (method === 'HEAD') {
            throw new TypeError('Failed to fetch')
          }

          const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
          const start = Number(match?.[1])
          const end = Math.min(Number(match?.[2]) + 1, bytes.byteLength)

          // Without Content-Range on the first 1 MiB; with it on the probe.
          return new Response(bytes.slice(start, end), {
            status: 206,
            headers:
              end - start === 1
                ? { 'content-range': `bytes 0-0/${bytes.byteLength}` }
                : {},
          })
        }),
      )
      const harness = createHarness({
        createRangeRead: () => (start, end) => bytes.slice(start, end),
      })

      const reply = await harness.send({
        op: 'open',
        source: { ...rangeSource, url: 'https://get-only.example.test/m.h5' },
        tree: false,
      })

      expect(reply.response).toMatchObject({
        ok: true,
        op: 'open',
        range: { size: bytes.byteLength },
      })
      // HEAD is sent a second time before the host is taken to refuse it.
      expect(requests).toEqual([
        { method: 'GET', range: 'bytes=0-1048575' },
        { method: 'HEAD', range: null },
        { method: 'GET', range: 'bytes=0-0' },
        { method: 'HEAD', range: null },
      ])
    })
  })

  it('opens bytes without copying them', async () => {
    const h5wasm = (await import('h5wasm')).default
    const { FS } = await h5wasm.ready
    const writeFile = vi.spyOn(FS!, 'writeFile')
    const bytes = await createAnnDataLikeFile()

    try {
      await createHarness().send({
        op: 'open',
        source: { kind: 'bytes', bytes },
        tree: false,
      })
      expect(writeFile).toHaveBeenCalledWith(
        expect.any(String),
        bytes,
        expect.objectContaining({ canOwn: true }),
      )
    } finally {
      writeFile.mockRestore()
    }
  })

  it('answers a matrix read of a file without /matrix with an error', async () => {
    const harness = createHarness()
    await harness.send({
      op: 'open',
      source: { kind: 'bytes', bytes: await createAnnDataLikeFile() },
      tree: false,
    })

    await expect(
      harness.send({ op: 'matrix-cells', elementIds: ['a'] }),
    ).resolves.toMatchObject({
      response: { ok: false, error: 'Expected /matrix/barcodes to be an HDF5 dataset.' },
    })
  })
})

// A matrix in a zip, as Browse File reads an entry of a zipped run, and on
// disk, as it reads a picked file.
describe('createH5FileHandler for a zip entry and a local file', () => {
  const ZIP_URL = 'https://example.test/outs.zip'

  // Where an entry's bytes start in the archive: the one place that holds the
  // start of the file.
  function entryOffset(zip: Uint8Array, bytes: Uint8Array): number {
    const probe = bytes.subarray(0, 64)

    for (let start = 0; start <= zip.length - probe.length; start += 1) {
      if (probe.every((byte, index) => zip[start + index] === byte)) return start
    }

    throw new Error('The entry is not in the archive.')
  }

  async function zipWithMatrix() {
    const { bytes, matrix } = await createLargeMatrixFile()
    const zip = zipArchive([
      { name: 'outs/experiment.xenium', data: new Uint8Array(1000) },
      { name: 'outs/cell_feature_matrix.h5', data: bytes },
    ])

    return { bytes, matrix, zip, offset: entryOffset(zip, bytes) }
  }

  function zipRangeReads(zip: Uint8Array, label = 'cell_feature_matrix.h5') {
    const reads: (readonly [number, number])[] = []
    const options: H5FileHandlerOptions = {
      createRangeRead: (url, readLabel) => {
        expect([url, readLabel]).toEqual([ZIP_URL, label])

        return (start, end) => {
          reads.push([start, end])
          return zip.slice(start, end)
        }
      },
    }

    return { reads, options }
  }

  it('reads a stored zip entry in place, asking for its bytes of the archive', async () => {
    const { bytes, matrix, zip, offset } = await zipWithMatrix()
    const requests = stubRangeServer(zip)
    const { reads, options } = zipRangeReads(zip)
    const source = {
      kind: 'url',
      url: ZIP_URL,
      label: 'cell_feature_matrix.h5',
      rangeOnly: true,
      window: { offset, byteLength: bytes.byteLength },
    } as const

    try {
      const harness = createHarness(options)
      const opened = await harness.send({ op: 'open', source, tree: false })
      const id = matrix.barcodes[77] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))

      expect(cells.get(id)).toEqual(matrix.cell(77))
      // The first read starts at the entry, not at the archive's start.
      expect(requests).toEqual([
        { method: 'GET', range: `bytes=${offset}-${offset + 1024 * 1024 - 1}` },
      ])
      expect(reads.length).toBeGreaterThan(0)

      for (const [start, end] of reads) {
        expect(start).toBeGreaterThanOrEqual(offset)
        expect(end).toBeLessThanOrEqual(offset + bytes.byteLength)
      }

      // The file's size is the entry's, not the archive's.
      expect(opened.response).toMatchObject({
        ok: true,
        op: 'open',
        range: { size: bytes.byteLength },
      })
      expect(
        1024 * 1024 + reads.reduce((sum, [start, end]) => sum + end - start, 0),
      ).toBeLessThan(bytes.byteLength)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens a small entry from the one read of it', async () => {
    const bytes = await createAnnDataLikeFile()
    const zip = zipArchive([{ name: 'tiny.h5ad', data: bytes }])
    const offset = entryOffset(zip, bytes)
    const requests = stubRangeServer(zip)
    const source = {
      kind: 'url',
      url: ZIP_URL,
      label: 'tiny.h5ad',
      rangeOnly: true,
      window: { offset, byteLength: bytes.byteLength },
    } as const

    try {
      const harness = createHarness(zipRangeReads(zip, 'tiny.h5ad').options)
      await harness.send({ op: 'open', source, tree: false })
      const read = await harness.send({ op: 'read', path: '/obs/score' })

      expect(read.response).toMatchObject({
        ok: true,
        value: new Float32Array([0.5, 1.5, 2.5]),
      })
      // Only the entry's bytes, clipped to its length.
      expect(requests).toEqual([
        { method: 'GET', range: `bytes=${offset}-${offset + bytes.byteLength - 1}` },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('never downloads the archive for a zip entry', async () => {
    const { bytes, zip, offset } = await zipWithMatrix()
    const source = {
      kind: 'url',
      url: ZIP_URL,
      label: 'cell_feature_matrix.h5',
      window: { offset, byteLength: bytes.byteLength },
    } as const

    try {
      // No synchronous range reads: nothing is fetched, though without
      // `rangeOnly` a URL would be read whole.
      let requests = stubRangeServer(zip)
      await expect(
        createHarness().send({ op: 'open', source, tree: false }),
      ).resolves.toMatchObject({
        response: { ok: false, errorName: H5_RANGE_UNSUPPORTED_ERROR },
      })
      expect(requests).toEqual([])

      // A host that ignores Range sends the archive: one request, abandoned.
      requests = stubRangeServer(zip, { answersRange: false })
      await expect(
        createHarness(zipRangeReads(zip).options).send({
          op: 'open',
          source,
          tree: false,
        }),
      ).resolves.toMatchObject({
        response: {
          ok: false,
          errorName: H5_RANGE_UNSUPPORTED_ERROR,
          error: 'cell_feature_matrix.h5 ignored a range request (HTTP 200).',
        },
      })
      expect(requests).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('says an empty zip entry is not an HDF5 file', async () => {
    const source = {
      kind: 'url',
      url: ZIP_URL,
      label: 'empty.h5',
      rangeOnly: true,
      window: { offset: 100, byteLength: 0 },
    } as const

    await expect(
      createHarness({ createRangeRead: () => () => new Uint8Array(0) }).send({
        op: 'open',
        source,
        tree: false,
      }),
    ).resolves.toMatchObject({
      response: { ok: false, error: 'The file is not a readable HDF5 file.' },
    })
  })

  it('reads a local file in parts, without fetching anything', async () => {
    const { bytes, matrix } = await createLargeMatrixFile()
    const file = new File([bytes.slice()], 'cell_feature_matrix.h5')
    const reads: (readonly [number, number])[] = []
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    try {
      const harness = createHarness({
        createFileRead: (picked) => {
          expect(picked).toBe(file)

          return (start, end) => {
            reads.push([start, end])
            return bytes.slice(start, end)
          }
        },
      })
      const opened = await harness.send({
        op: 'open',
        source: { kind: 'file', file, label: file.name },
        tree: false,
      })
      const id = matrix.barcodes[9] ?? ''
      const cells = cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [id] }))

      expect(cells.get(id)).toEqual(matrix.cell(9))
      expect(opened.response).toMatchObject({
        ok: true,
        op: 'open',
        range: { size: bytes.byteLength },
      })
      // The first megabyte, then what the reads asked for, short of the file.
      expect(reads[0]).toEqual([0, 1024 * 1024])
      expect(reads.reduce((sum, [start, end]) => sum + end - start, 0)).toBeLessThan(
        bytes.byteLength,
      )
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens a small local file from its one read', async () => {
    const bytes = await createAnnDataLikeFile()
    const reads: (readonly [number, number])[] = []
    const harness = createHarness({
      createFileRead: () => (start, end) => {
        reads.push([start, end])
        return bytes.slice(start, end)
      },
    })

    await harness.send({
      op: 'open',
      source: {
        kind: 'file',
        file: new File([bytes.slice()], 'tiny.h5ad'),
        label: 'tiny.h5ad',
      },
      tree: false,
    })

    expect(reads).toEqual([[0, bytes.byteLength]])
  })

  it('reads a local file whole where it cannot be read in parts, within the limit', async () => {
    const bytes = await createAnnDataLikeFile()
    const opened = await createHarness().send({
      op: 'open',
      source: {
        kind: 'file',
        file: new File([bytes.slice()], 'tiny.h5ad'),
        label: 'tiny.h5ad',
      },
      tree: false,
    })

    expect(opened.response).toMatchObject({ ok: true, op: 'open', range: null })

    const big = new File([bytes.slice()], 'big.h5ad')
    Object.defineProperty(big, 'size', { value: H5_WHOLE_FILE_MAX_BYTES + 1 })

    await expect(
      createHarness().send({
        op: 'open',
        source: { kind: 'file', file: big, label: 'big.h5ad' },
        tree: false,
      }),
    ).resolves.toMatchObject({
      response: {
        ok: false,
        error: expect.stringMatching(/^big\.h5ad is 300 MiB, over the 300 MiB limit/),
      },
    })
  })

  it('says a local file that is not HDF5 is not', async () => {
    const content = new Uint8Array(2000).fill(7)
    const harness = createHarness({
      createFileRead: () => (start, end) => content.slice(start, end),
    })

    await expect(
      harness.send({
        op: 'open',
        source: {
          kind: 'file',
          file: new File([content], 'notes.h5'),
          label: 'notes.h5',
        },
        tree: false,
      }),
    ).resolves.toMatchObject({
      response: { ok: false, error: 'The file is not a readable HDF5 file.' },
    })
  })
})

describe('createH5FileHandler for a private bucket', () => {
  const url = 'https://s3.example.test/private/m.h5'
  const source = { kind: 'url', url, label: 'm.h5' } as const

  afterEach(() => {
    resetS3Access()
    vi.unstubAllGlobals()
  })

  // A bucket that answers only presigned reads, by fetch (the first read and
  // HEAD) and by synchronous XHR (h5wasm's), hiding Content-Range as CORS
  // often does. `onRead` runs before each XHR read is answered.
  function privateBucket(bytes: Uint8Array, onRead: () => void = () => undefined) {
    const fetched: { readonly method: string; readonly url: string }[] = []
    const xhrUrls: string[] = []
    const signedFor = (sent: string) =>
      sent.startsWith(`${url}?`) && new URL(sent).searchParams.has('X-Amz-Signature')

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const sent = String(input)
        const method = init?.method ?? 'GET'
        fetched.push({ method, url: sent })
        if (!signedFor(sent)) return new Response(null, { status: 403 })
        if (method === 'HEAD') {
          return new Response(null, {
            headers: { 'content-length': String(bytes.byteLength) },
          })
        }
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(
          new Headers(init?.headers).get('range') ?? '',
        ) ?? ['', '0', '0']
        return new Response(bytes.slice(Number(start), Number(end) + 1), { status: 206 })
      }),
    )

    class BucketXhr {
      status = 0
      response: ArrayBuffer | null = null
      responseURL = ''
      responseType = ''
      timeout = 0
      private sent = ''
      private range = ''
      open(_method: string, sent: string) {
        this.sent = sent
      }
      setRequestHeader(name: string, value: string) {
        if (name === 'Range') this.range = value
      }
      getResponseHeader() {
        return null
      }
      send() {
        onRead()
        xhrUrls.push(this.sent)
        this.responseURL = this.sent
        if (!signedFor(this.sent)) {
          this.status = 403
          return
        }
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(this.range) ?? ['', '0', '0']
        this.status = 206
        this.response = bytes.slice(Number(start), Number(end) + 1).buffer
      }
    }

    const options: H5FileHandlerOptions = {
      createRangeRead: (readUrl, label) =>
        createRemoteRangeRead(readUrl, label, {
          createRequest: () => new BucketXhr() as unknown as XMLHttpRequest,
        }),
    }

    return { fetched, xhrUrls, options }
  }

  const signedAt = (sent: string) => new URL(sent).searchParams.get('X-Amz-Date')

  it('reads at presigned addresses, a HEAD signed as one, and renews before a late query', async () => {
    let now = Date.UTC(2026, 11, 3, 12)
    setS3AccessClock(() => now)
    grantS3Access(
      { bucket: 'private', settings: { endpoint: 'https://s3.example.test' } },
      { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret-key' },
    )
    const { bytes, matrix } = await createLargeMatrixFile()
    const { fetched, xhrUrls, options } = privateBucket(bytes)
    const harness = createHarness(options)

    await expect(
      harness.send({ op: 'open', source, tree: false }),
    ).resolves.toMatchObject({ response: { ok: true, op: 'open' } })
    // The first read, then HEAD for the size Content-Range does not give,
    // each signed for its own method.
    expect(fetched.map(({ method }) => method)).toEqual(['GET', 'HEAD'])
    const [get, head] = fetched.map((request) => request.url)
    expect(new URL(head ?? '').searchParams.get('X-Amz-Signature')).not.toBe(
      new URL(get ?? '').searchParams.get('X-Amz-Signature'),
    )

    // Eleven minutes on, the address signed at open has four left: it is
    // renewed before a query, whose reads h5wasm makes synchronously.
    now += 11 * 60_000
    const late = matrix.barcodes[39_000] ?? ''
    expect(
      cellsOf(await harness.send({ op: 'matrix-cells', elementIds: [late] })).get(late),
    ).toEqual(matrix.cell(39_000))
    expect(signedAt(get ?? '')).toBe('20261203T120000Z')
    expect(xhrUrls.length).toBeGreaterThan(0)
    expect(xhrUrls.every((sent) => signedAt(sent) === '20261203T121100Z')).toBe(true)
  })

  it('runs a request once more when its address ends part way', async () => {
    let now = Date.UTC(2026, 11, 3, 12)
    let endPartWay = false
    setS3AccessClock(() => now)
    grantS3Access(
      { bucket: 'private', settings: { endpoint: 'https://s3.example.test' } },
      { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret-key' },
    )
    const { bytes, matrix } = await createLargeMatrixFile()
    const { xhrUrls, options } = privateBucket(bytes, () => {
      // The request outlives its address at its first read.
      if (endPartWay) {
        endPartWay = false
        now += 16 * 60_000
      }
    })
    const harness = createHarness(options)
    await harness.send({ op: 'open', source, tree: false })

    endPartWay = true
    const id = matrix.barcodes[77] ?? ''
    const reply = await harness.send({ op: 'matrix-cells', elementIds: [id] })

    expect(cellsOf(reply).get(id)).toEqual(matrix.cell(77))
    expect(xhrUrls.some((sent) => signedAt(sent) === '20261203T121600Z')).toBe(true)
  })
})

describe('the H5 file worker and HDF5 plugin filters (plan 21)', () => {
  // h5wasm reads a chunk under a filter it has no plugin for as zeros, so
  // every value is checked: 0 to 99 in each dataset (make_plugin_filters.py).
  it('reads datasets under each plugin filter, loading each plugin once', async () => {
    const loaded: string[] = []
    const harness = createHarness({
      loadFilterPlugin: async (plugin) => {
        loaded.push(plugin.name)
        return new Uint8Array(
          await readFile(`node_modules/h5wasm-plugins/plugins/libH5Z${plugin.name}.so`),
        )
      },
    })
    await harness.send({
      op: 'open',
      source: {
        kind: 'bytes',
        bytes: new Uint8Array(await readFile('src/test/fixtures/h5/plugin-filters.h5')),
      },
      tree: false,
    })
    const values = Int32Array.from({ length: 100 }, (_, index) => index)

    for (const path of [
      'lzf',
      'blosc_lz4',
      'blosc2_zstd',
      'bitshuffle_lz4',
      'lz4',
      'zstd',
      'bzip2',
      'gzip',
      'lzf',
    ]) {
      const reply = await harness.send({ op: 'read', path })
      expect(reply.response, path).toMatchObject({ ok: true, value: values })
    }

    expect((await harness.send({ op: 'preview', path: 'zstd' })).response).toMatchObject({
      ok: true,
      op: 'preview',
    })
    expect(loaded.sort()).toEqual([
      'blosc',
      'blosc2',
      'bshuf',
      'bz2',
      'lz4',
      'lzf',
      'zstd',
    ])
  })
})
