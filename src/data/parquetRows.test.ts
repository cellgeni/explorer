import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { spatialDataShapesFixtureBytes } from '../test/spatialDataShapesFixtures'
import { rangeFetcher, xeniumCellsFixtureBytes } from '../test/xeniumCellsFixtures'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { createParquetChunkCache, parquetChunkCache } from './parquetChunkCache'
import {
  nextRowPage,
  parquetRowGroups,
  previousRowPage,
  readParquetRows,
  rowPageAt,
  type ParquetRowGroupSpan,
} from './parquetRows'
import { readParquetStructure } from './parquetStructure'

// Rows read by one test must not be kept for the next, which counts requests.
afterEach(() => {
  parquetChunkCache.clear()
})

// src/test/fixtures/parquet (see make_fixtures.py there).
function parquetFixture(
  name: 'pages.parquet' | 'nested.parquet' | 'one-page.parquet',
): Uint8Array {
  return new Uint8Array(
    readFileSync(join(process.cwd(), 'src/test/fixtures/parquet', name)),
  )
}

async function preview(bytes: Uint8Array, rows?: number, rowStart?: number) {
  const fetcher = rangeFetcher(bytes)
  const structure = await readParquetStructure(
    { url: 'https://bucket.test/file.parquet' },
    { fetcher },
  )
  return readParquetRows(structure, {
    fetcher,
    ...(rows === undefined ? {} : { rows }),
    ...(rowStart === undefined ? {} : { rowStart }),
  })
}

function values(rows: Awaited<ReturnType<typeof preview>>, name: string) {
  return rows.columns.find((column) => column.name === name)?.values
}

// Row groups of 4, 4 and 2 rows, with an empty one between the first two.
const GROUPS: readonly ParquetRowGroupSpan[] = [
  { index: 0, rowStart: 0, rows: 4, fileIndex: 0, fileRowStart: 0 },
  { index: 2, rowStart: 4, rows: 4, fileIndex: 2, fileRowStart: 4 },
  { index: 3, rowStart: 8, rows: 2, fileIndex: 3, fileRowStart: 8 },
]

describe('row pages', () => {
  it('lists the row groups that hold rows, with their first rows', async () => {
    const structure = await readParquetStructure(
      { url: 'https://bucket.test/cells.parquet' },
      { fetcher: rangeFetcher(xeniumCellsFixtureBytes('cells.parquet')) },
    )

    // Row groups of 4, 4 and 2 cells.
    expect(parquetRowGroups(structure)).toEqual([
      { index: 0, rowStart: 0, rows: 4, fileIndex: 0, fileRowStart: 0 },
      { index: 1, rowStart: 4, rows: 4, fileIndex: 1, fileRowStart: 4 },
      { index: 2, rowStart: 8, rows: 2, fileIndex: 2, fileRowStart: 8 },
    ])
  })

  it('starts a page at a row, within its row group', () => {
    expect(rowPageAt(GROUPS, 0)).toEqual({ rowStart: 0, rows: 4, group: GROUPS[0] })
    expect(rowPageAt(GROUPS, 6, 20)).toEqual({ rowStart: 6, rows: 2, group: GROUPS[1] })
    expect(rowPageAt(GROUPS, 4, 3)).toEqual({ rowStart: 4, rows: 3, group: GROUPS[1] })
    expect(rowPageAt(GROUPS, 9)).toEqual({ rowStart: 9, rows: 1, group: GROUPS[2] })
    // No such row.
    expect(rowPageAt(GROUPS, 10)).toBeNull()
    expect(rowPageAt(GROUPS, -1)).toBeNull()
    expect(rowPageAt(GROUPS, 1.5)).toBeNull()
    expect(rowPageAt([], 0)).toBeNull()
  })

  it('goes on to the next row group, and back to the end of the one before', () => {
    const first = rowPageAt(GROUPS, 0, 3)!
    const second = nextRowPage(GROUPS, first, 3)!
    // Rows 3 and 4 are in different row groups, so a page does not hold both.
    expect(second).toMatchObject({ rowStart: 3, rows: 1 })
    const third = nextRowPage(GROUPS, second, 3)!
    expect(third).toMatchObject({ rowStart: 4, rows: 3, group: GROUPS[1] })
  })

  it('ends after the last row and before the first', () => {
    expect(nextRowPage(GROUPS, rowPageAt(GROUPS, 8)!)).toBeNull()
    expect(previousRowPage(GROUPS, rowPageAt(GROUPS, 0)!)).toBeNull()
    // The page before the second row group's start is the end of the first.
    expect(previousRowPage(GROUPS, rowPageAt(GROUPS, 4)!, 3)).toEqual({
      rowStart: 1,
      rows: 3,
      group: GROUPS[0],
    })
    expect(previousRowPage(GROUPS, rowPageAt(GROUPS, 6)!, 3)).toEqual({
      rowStart: 4,
      rows: 2,
      group: GROUPS[1],
    })
  })
})

describe('readParquetRows', () => {
  it('reads the first rows of each top-level column', async () => {
    const rows = await preview(parquetFixture('pages.parquet'))

    expect(rows).toMatchObject({ rowCount: 20, rowGroup: 0 })
    expect(rows.columns.map((column) => column.name)).toEqual([
      'id',
      'name',
      'score',
      'seen',
      'flag',
    ])
    expect(values(rows, 'id')?.slice(0, 3)).toEqual([0n, 1n, 2n])
    expect(values(rows, 'id')).toHaveLength(20)
    expect(values(rows, 'name')?.slice(0, 2)).toEqual(['cell-00000', 'cell-00001'])
    expect(values(rows, 'score')?.slice(0, 3)).toEqual([null, 0.25, 0.5])
    expect(values(rows, 'seen')?.[1]).toEqual(new Date('2024-01-01T00:00:01Z'))
    expect(values(rows, 'flag')?.slice(0, 2)).toEqual([true, false])
    expect(rows.bytesRead).toBeGreaterThan(0)
  })

  it('fetches the start of a column chunk, not all of it', async () => {
    const bytes = parquetFixture('pages.parquet')
    const url = 'https://bucket.test/pages.parquet'
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(new Map([[url, bytes]]), requests)
    const structure = await readParquetStructure({ url }, { fetcher })
    const id = structure.metadata.row_groups[0]?.columns[0]?.meta_data
    const start = Number(id?.data_page_offset)
    const end = start + Number(id?.total_compressed_size)
    requests.length = 0

    await readParquetRows(structure, { fetcher })

    // 5,000 ids in ~1 KB pages, ~20 KB in all; 20 rows sit in the first page.
    const fetched = requests
      .map((request) => /^bytes=(\d+)-(\d+)$/.exec(request.range ?? ''))
      .filter(
        (match) => match !== null && Number(match[1]) >= start && Number(match[1]) < end,
      )
      .reduce((total, match) => total + Number(match?.[2]) - Number(match?.[1]) + 1, 0)
    expect(end - start).toBeGreaterThan(15_000)
    expect(fetched).toBeLessThan(10_000)
    expect(requests.some((request) => request.method === 'HEAD')).toBe(false)
  })

  it('reads further pages when the first ones hold too few rows', async () => {
    const rows = await preview(parquetFixture('pages.parquet'), 1_200)

    expect(values(rows, 'id')).toHaveLength(1_200)
    expect(values(rows, 'id')?.[1_199]).toBe(1_199n)
    expect(values(rows, 'score')?.[1_199]).toBe(1_199 / 4)
  })

  it('reads a page from the middle of a column chunk', async () => {
    const rows = await preview(parquetFixture('pages.parquet'), 20, 1_200)

    expect(rows).toMatchObject({ rowCount: 20, rowStart: 1_200, rowGroup: 0 })
    expect(values(rows, 'id')?.slice(0, 2)).toEqual([1_200n, 1_201n])
    expect(values(rows, 'id')).toHaveLength(20)
    expect(values(rows, 'name')?.[0]).toBe('cell-01200')
    // Every 7th score is missing, from row 0.
    expect(values(rows, 'score')?.slice(0, 3)).toEqual([1_200 / 4, 1_201 / 4, 1_202 / 4])
    expect(values(rows, 'flag')?.slice(0, 2)).toEqual([true, false])
  })

  it('fetches the pages before a page, and none after it', async () => {
    const bytes = parquetFixture('pages.parquet')
    const url = 'https://bucket.test/pages.parquet'
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(new Map([[url, bytes]]), requests)
    const structure = await readParquetStructure({ url }, { fetcher })
    const id = structure.metadata.row_groups[0]?.columns[0]?.meta_data
    const start = Number(id?.data_page_offset)
    const end = start + Number(id?.total_compressed_size)
    requests.length = 0

    await readParquetRows(structure, { fetcher, rowStart: 200 })

    // 220 of 5,000 rows are 1 KB pages into a ~20 KB chunk.
    const fetched = requests
      .map((request) => /^bytes=(\d+)-(\d+)$/.exec(request.range ?? ''))
      .filter(
        (match) => match !== null && Number(match[1]) >= start && Number(match[1]) < end,
      )
      .reduce((total, match) => total + Number(match?.[2]) - Number(match?.[1]) + 1, 0)
    expect(fetched).toBeGreaterThan(0)
    expect(fetched).toBeLessThan((end - start) * 0.6)
  })

  it('reads a page in a later row group, and a short last page', async () => {
    const cells = await preview(xeniumCellsFixtureBytes('cells.parquet'))
    const fetcher = rangeFetcher(xeniumCellsFixtureBytes('cells.parquet'))
    const structure = await readParquetStructure(
      { url: 'https://bucket.test/cells.parquet' },
      { fetcher },
    )

    // Rows 5 to 7 end the second row group of 4.
    const middle = await readParquetRows(structure, { fetcher, rowStart: 5 })
    expect(middle).toMatchObject({ rowCount: 3, rowStart: 5, rowGroup: 1 })
    expect(values(middle, 'cell_area')).toEqual([35, 36, 37])
    expect(values(middle, 'cell_id')?.[0]).not.toBe(values(cells, 'cell_id')?.[0])

    const last = await readParquetRows(structure, { fetcher, rowStart: 8, rows: 5 })
    expect(last).toMatchObject({ rowCount: 2, rowStart: 8, rowGroup: 2 })
    expect(values(last, 'cell_area')).toEqual([38, 39])
  })

  it('reads a page of nested columns from a row', async () => {
    const bytes = parquetFixture('nested.parquet')
    const fetcher = rangeFetcher(bytes)
    const structure = await readParquetStructure(
      { url: 'https://bucket.test/file.parquet' },
      { fetcher },
    )
    const rows = await readParquetRows(structure, { fetcher, rowStart: 1 })

    expect(rows).toMatchObject({ rowCount: 2, rowStart: 1 })
    expect(values(rows, 'id')).toEqual([2, 3])
    expect(values(rows, 'tags')).toEqual([[], null])
    expect(values(rows, 'point')).toEqual([{ x: 3, y: 4 }, null])
  })

  it('reads nothing for a row the file does not have', async () => {
    const bytes = parquetFixture('nested.parquet')
    const requests: ByteRangeRequest[] = []
    const url = 'https://bucket.test/file.parquet'
    const fetcher = byteRangeFetcher(new Map([[url, bytes]]), requests)
    const structure = await readParquetStructure({ url }, { fetcher })
    requests.length = 0

    const rows = await readParquetRows(structure, { fetcher, rowStart: 3 })

    expect(rows).toMatchObject({ rowCount: 0, rowStart: 3, rowGroup: null })
    expect(rows.columns.map((column) => column.values)).toEqual([[], [], []])
    expect(requests).toEqual([])
  })

  it('fails when a read inside a column chunk comes back empty', async () => {
    const bytes = parquetFixture('pages.parquet')
    const fetcher = rangeFetcher(bytes)
    const structure = await readParquetStructure(
      { url: 'https://bucket.test/file.parquet' },
      { fetcher },
    )
    const firstChunk = structure.metadata.row_groups[0]?.columns[0]?.meta_data
    const chunkStart = Number(
      firstChunk?.dictionary_page_offset || firstChunk?.data_page_offset,
    )
    // The first read of each chunk is answered, later ones with no bytes, as
    // from a store holding less of the file than its footer says.
    const answered = new Set<number>()
    const shortChunks = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const start = Number(/^bytes=(\d+)-/.exec(request.headers.get('Range') ?? '')?.[1])

      if (
        start > chunkStart &&
        !answered.has(start) &&
        start < bytes.byteLength - 4_096
      ) {
        // A network read takes a macrotask, so a reader that asks again for
        // ever lets the test time out.
        await new Promise((resolve) => setTimeout(resolve, 1))
        // No Content-Range or Content-Length, as from a host that hides them:
        // a reply that promised a byte and sent none would be cut off, and
        // is tried again (fetchWithRetry).
        return new Response(new Uint8Array(0), { status: 206 })
      }

      answered.add(start)
      return fetcher(request)
    }) as typeof fetch

    await expect(
      readParquetRows(structure, { fetcher: shortChunks, rows: 1_200 }),
    ).rejects.toThrow(/^The column chunk of \w+ ended at byte [\d,]+, before byte [\d,]+/)
  })

  it('assembles nested columns', async () => {
    const rows = await preview(parquetFixture('nested.parquet'))

    expect(rows.rowCount).toBe(3)
    expect(values(rows, 'id')).toEqual([1, 2, 3])
    // An absent optional list or struct reads as null.
    expect(values(rows, 'tags')).toEqual([['a', 'b'], [], null])
    expect(values(rows, 'point')).toEqual([{ x: 1.5, y: 2.5 }, { x: 3, y: 4 }, null])
  })

  it('stops at the first row group, and keeps binary columns as bytes', async () => {
    const cells = await preview(xeniumCellsFixtureBytes('cells.parquet'))
    // Row groups of 4 cells.
    expect(cells).toMatchObject({ rowCount: 4, rowGroup: 0 })
    expect(values(cells, 'cell_id')?.[0]).toBe('bcdeklmn-1')
    expect(values(cells, 'cell_area')).toEqual([30, 31, 32, null])

    const shapes = await preview(spatialDataShapesFixtureBytes('cell_boundaries.parquet'))
    expect(values(shapes, 'geometry')?.[0]).toBeInstanceOf(Uint8Array)
    expect(values(shapes, '__index_level_0__')?.[0]).toBe('aaaa-1')
  })

  it('reads rows from a file inside a zipped store', async () => {
    const url = 'https://bucket.test/sample.zarr.zip'
    const fetcher = byteRangeFetcher(
      new Map([
        [
          url,
          zipArchive([
            { name: 'sample.zarr/.zgroup', data: new TextEncoder().encode('{}') },
            {
              name: 'sample.zarr/shapes/circles/shapes.parquet',
              data: spatialDataShapesFixtureBytes('cell_circles.parquet'),
              deflate: true,
            },
          ]),
        ],
      ]),
    )
    const structure = await readParquetStructure(
      { url, zipPath: 'shapes/circles/shapes.parquet' },
      { fetcher },
    )
    const rows = await readParquetRows(structure, { fetcher })

    expect(values(rows, 'radius')).toEqual([1, 2, 1.5])
    expect(values(rows, '__index_level_0__')).toEqual([7n, 8n, 9n])
  })

  // A deflated entry is inflated whole on its first read; the rows read
  // opened the entry again and fetched it all a second time (EXP-257).
  it('reads a deflated zip entry from the network once, for its footer and rows', async () => {
    const url = 'https://bucket.test/deflated.zarr.zip'
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(
      new Map([
        [
          url,
          zipArchive([
            { name: 's.zarr/.zgroup', data: new TextEncoder().encode('{}') },
            {
              name: 's.zarr/shapes/circles/shapes.parquet',
              data: spatialDataShapesFixtureBytes('cell_circles.parquet'),
              deflate: true,
            },
          ]),
        ],
      ]),
      requests,
    )
    const structure = await readParquetStructure(
      { url, zipPath: 'shapes/circles/shapes.parquet' },
      { fetcher },
    )
    const afterFooter = requests.length
    const rows = await readParquetRows(structure, { fetcher })

    expect(values(rows, 'radius')).toEqual([1, 2, 1.5])
    expect(requests.slice(afterFooter)).toEqual([])
  })

  it('reads the columns it is asked for, in that order', async () => {
    const bytes = parquetFixture('pages.parquet')
    const fetcher = rangeFetcher(bytes)
    const structure = await readParquetStructure(
      { url: 'https://bucket.test/file.parquet' },
      { fetcher },
    )
    const rows = await readParquetRows(structure, { fetcher, columns: ['flag', 'id'] })

    expect(rows.columns.map((column) => column.name)).toEqual(['flag', 'id'])
    expect(values(rows, 'id')?.slice(0, 2)).toEqual([0n, 1n])
  })

  it('stops when aborted', async () => {
    const bytes = parquetFixture('pages.parquet')
    const fetcher = rangeFetcher(bytes)
    const structure = await readParquetStructure(
      { url: 'https://bucket.test/file.parquet' },
      { fetcher },
    )
    const controller = new AbortController()
    controller.abort()

    await expect(
      readParquetRows(structure, { fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

// make_one_page_fixture.py: fastparquet's files, every column chunk one page,
// in two row groups of 1,000 rows. Reading 20 rows of such a chunk costs all
// of it, and so did each page of Rows, until the decoded chunk was kept.
describe('readParquetRows on a file with one page per column chunk', () => {
  const url = 'https://bucket.test/one-page.parquet'

  // What reading pages of the rows asks of the host and gets: the requests
  // and bytes after the footer.
  async function readPages(
    rowStarts: readonly number[],
    chunkCache: ReturnType<typeof createParquetChunkCache> | null,
  ) {
    const bytes = parquetFixture('one-page.parquet')
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(new Map([[url, bytes]]), requests)
    const structure = await readParquetStructure({ url }, { fetcher })
    requests.length = 0
    const pages = []

    for (const rowStart of rowStarts) {
      pages.push(await readParquetRows(structure, { fetcher, rowStart, chunkCache }))
    }

    const fetched = requests.reduce((total, request) => {
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.range ?? '') ?? []
      return total + Math.min(Number(end), bytes.byteLength - 1) - Number(start) + 1
    }, 0)
    return { pages, requests: requests.length, bytes: fetched }
  }

  it('has one page in each chunk, so a first page takes every chunk whole', async () => {
    const bytes = parquetFixture('one-page.parquet')
    const structure = await readParquetStructure(
      { url },
      { fetcher: rangeFetcher(bytes) },
    )
    const chunks = structure.metadata.row_groups.flatMap((group) =>
      group.columns.map((chunk) => chunk.meta_data),
    )

    // 2,000 rows in two row groups; each chunk's values are all in one page.
    expect(structure.rowGroups.map((group) => group.rowCount)).toEqual([1_000, 1_000])
    expect(chunks).toHaveLength(8)
    expect(structure.createdBy).toMatch(/fastparquet/)
    for (const chunk of chunks) {
      expect(chunk?.dictionary_page_offset).toBeUndefined()
      expect(Number(chunk?.num_values)).toBe(1_000)
    }

    const { requests, bytes: fetched } = await readPages([0], null)
    const group = structure.rowGroups[0]
    expect(requests).toBe(4)
    expect(fetched).toBe(group?.compressedBytes)
  })

  // Paging through the first three pages: all four columns each time.
  it('reads a row group’s chunks once for the pages of it, where it read them for each page', async () => {
    const pages = [0, 20, 40]
    const before = await readPages(pages, null)
    const after = await readPages(pages, createParquetChunkCache(1024 * 1024))

    // Each page took all four chunks again, and now the first page does.
    expect(before.requests).toBe(3 * 4)
    expect(after.requests).toBe(4)
    expect(before.bytes).toBe(3 * after.bytes)
    expect(after.bytes).toBeGreaterThan(0)
    // The same rows either way, from the host or kept.
    const rowsOnly = (page: (typeof before.pages)[number]) => ({
      ...page,
      bytesRead: 0,
    })
    expect(after.pages.map(rowsOnly)).toEqual(before.pages.map(rowsOnly))
    expect(after.pages.map((page) => page.bytesRead > 0)).toEqual([true, false, false])
    const third = after.pages[2]
    expect(third).toMatchObject({ rowStart: 40, rowCount: 20, rowGroup: 0 })
    expect(values(third!, 'id')?.slice(0, 2)).toEqual([40n, 41n])
    expect(values(third!, 'x')?.[1]).toBe(41 / 4)
    expect(values(third!, 'label')?.[0]).toBe('cell-00040')
    expect(values(third!, 'flag')?.slice(0, 2)).toEqual([true, false])
  })

  it('reads the next row group’s chunks once, and does not read the first again', async () => {
    const { pages, requests } = await readPages(
      [0, 20, 1_000, 1_020, 40, 1_980],
      createParquetChunkCache(1024 * 1024),
    )

    // The two row groups' chunks: 8 requests for twelve pages.
    expect(requests).toBe(8)
    expect(pages.map((page) => page.rowGroup)).toEqual([0, 0, 1, 1, 0, 1])
    expect(values(pages[5]!, 'id')?.at(-1)).toBe(1_999n)
    expect(pages[5]).toMatchObject({ rowCount: 20 })
  })

  it('keeps chunks for pages in a later call, as the tab’s cache does', async () => {
    const bytes = parquetFixture('one-page.parquet')
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(new Map([[url, bytes]]), requests)
    const structure = await readParquetStructure({ url }, { fetcher })
    requests.length = 0

    // The default cache: the first call reads the chunks, the next does not.
    await readParquetRows(structure, { fetcher })
    const first = requests.length
    await readParquetRows(structure, { fetcher, rowStart: 20 })

    expect(first).toBe(4)
    expect(requests).toHaveLength(first)
  })

  it('reads again what does not fit, and fits what it can', async () => {
    // A budget for two of the four columns of a row group: the 1,000 values of
    // id and x are 8,000 bytes each, label's strings about 24,000, flag's 8,000.
    const cache = createParquetChunkCache(17_000)
    const { requests, pages } = await readPages([0, 20, 40], cache)

    // The chunks of columns that were kept are not read again.
    expect(requests).toBeGreaterThan(4)
    expect(requests).toBeLessThan(3 * 4)
    // And the rows are the same, kept or read.
    expect(values(pages[2]!, 'label')?.[0]).toBe('cell-00040')
    expect(values(pages[2]!, 'id')?.[0]).toBe(40n)
  })

  it('does not keep a chunk whose first rows were all that was read of many pages', async () => {
    // pages.parquet's chunks are many pages of about 1 KB: 20 rows decode a
    // fraction of each.
    const bytes = parquetFixture('pages.parquet')
    const pagesUrl = 'https://bucket.test/pages.parquet'
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(new Map([[pagesUrl, bytes]]), requests)
    const structure = await readParquetStructure({ url: pagesUrl }, { fetcher })
    const cache = createParquetChunkCache(1024 * 1024)

    // Not flag, whose 5,000 bits are one page.
    await readParquetRows(structure, {
      fetcher,
      chunkCache: cache,
      columns: ['id', 'name', 'score', 'seen'],
    })

    expect(cache.bytes).toBe(0)
  })

  it('keeps no nested columns, which hyparquet reads', async () => {
    const bytes = parquetFixture('nested.parquet')
    const nestedUrl = 'https://bucket.test/nested.parquet'
    const fetcher = byteRangeFetcher(new Map([[nestedUrl, bytes]]))
    const structure = await readParquetStructure({ url: nestedUrl }, { fetcher })
    const cache = createParquetChunkCache(1024 * 1024)

    await readParquetRows(structure, {
      fetcher,
      chunkCache: cache,
      columns: ['tags', 'point'],
    })

    expect(cache.bytes).toBe(0)
  })
})
