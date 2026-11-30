import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FileMetaData } from 'hyparquet'
import { afterEach, describe, expect, it } from 'vitest'
import { xeniumCellsFixtureBytes } from '../test/xeniumCellsFixtures'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { parquetChunkCache } from './parquetChunkCache'
import { parquetRowGroups, readParquetRows } from './parquetRows'
import {
  NotParquetFileError,
  ParquetFileNotFoundError,
  parquetSchemaDifference,
  readParquetStructure,
  type ParquetFileRef,
} from './parquetStructure'

afterEach(() => {
  parquetChunkCache.clear()
})

// A table written as a folder of parts, as Dask writes SpatialData points:
// each part a file with its own footer and row groups.
const FOLDER = 'https://bucket.test/sample.zarr/points/tx/points.parquet'

function fixture(name: string): Uint8Array {
  return new Uint8Array(
    readFileSync(join(process.cwd(), 'src/test/fixtures/parquet', name)),
  )
}

const partUrl = (index: number) => `${FOLDER}/part.${index}.parquet`

// Parts of the same bytes, served at the folder's part addresses; their sizes
// are in the refs when `sized`, as a listing gives them.
function table(
  parts: readonly Uint8Array[],
  { sized = true }: { readonly sized?: boolean } = {},
) {
  const requests: ByteRangeRequest[] = []
  const fetcher = byteRangeFetcher(
    new Map(parts.map((bytes, index) => [partUrl(index), bytes])),
    requests,
  )
  const ref: ParquetFileRef = {
    url: FOLDER,
    parts: parts.map((bytes, index) => ({
      url: partUrl(index),
      ...(sized ? { byteLength: bytes.byteLength } : {}),
    })),
  }
  return { ref, fetcher, requests }
}

const cells = xeniumCellsFixtureBytes('cells.parquet')
const cellsV1 = xeniumCellsFixtureBytes('cells_v1.parquet')

describe('a table written as a folder of parts', () => {
  it('sums the parts’ rows and row groups, and takes the schema from the first', async () => {
    const { ref, fetcher } = table([cells, cells, cells])
    const structure = await readParquetStructure(ref, { fetcher })

    // Three parts of 10 cells, each in row groups of 4, 4 and 2.
    expect(structure).toMatchObject({
      ref,
      rowCount: 30,
      columnCount: 8,
      byteLength: 3 * cells.byteLength,
    })
    expect(structure.root.name).toBe('points.parquet')
    expect(structure.root.children.map((child) => child.name)).toContain('cell_area')
    expect(structure.rowGroups.map((group) => group.rowCount)).toEqual([
      4, 4, 2, 4, 4, 2, 4, 4, 2,
    ])
    expect(structure.rowGroups.map((group) => group.part)).toEqual([
      ...Array<string>(3).fill('part.0.parquet'),
      ...Array<string>(3).fill('part.1.parquet'),
      ...Array<string>(3).fill('part.2.parquet'),
    ])
    expect(structure.parts).toMatchObject({ count: 3, differing: [] })
    expect(structure.parts?.parts.map((part) => [part.name, part.rowCount])).toEqual([
      ['part.0.parquet', 10],
      ['part.1.parquet', 10],
      ['part.2.parquet', 10],
    ])
    // A column's totals are over every part.
    const area = structure.root.children.find((child) => child.name === 'cell_area')
    expect(area?.column).toMatchObject({ valueCount: 30, nullCount: 3, min: 30, max: 39 })
    expect(structure.footerBytes).toBe(
      structure.parts?.parts.reduce((total, part) => total + part.footerBytes, 0),
    )
  })

  it('reads one footer from each part, and no sizes the listing gave', async () => {
    const { ref, fetcher, requests } = table([cells, cells, cells])
    const progress: number[] = []

    await readParquetStructure(ref, {
      fetcher,
      onProgress: (count) => progress.push(count),
    })

    expect(requests.map((request) => request.method)).toEqual(['GET', 'GET', 'GET'])
    expect(requests.map((request) => request.url).sort()).toEqual([
      partUrl(0),
      partUrl(1),
      partUrl(2),
    ])
    expect(progress).toEqual([1, 2, 3])

    // Without sizes, each part is asked its size first.
    const unsized = table([cells, cells], { sized: false })
    await readParquetStructure(unsized.ref, { fetcher: unsized.fetcher })
    expect(unsized.requests.filter((request) => request.method === 'HEAD')).toHaveLength(
      2,
    )
  })

  it('reads about a first footer’s worth of each later part’s end', async () => {
    // 100 KB each, with a footer of a few KB.
    const pages = fixture('pages.parquet')
    const { ref, fetcher, requests } = table([pages, pages, pages])

    const structure = await readParquetStructure(ref, { fetcher })

    const read = (url: string) =>
      requests.filter((request) => request.url === url).map((request) => request.range)
    // The first part's footer is asked for as hyparquet does, 512 KB, which is
    // the whole file here; the others' as long as the first's footer wants.
    const footer = structure.parts?.parts[0]?.footerBytes ?? 0
    expect(footer).toBeLessThan(8 * 1024)
    expect(read(partUrl(0))).toEqual([`bytes=0-${pages.byteLength - 1}`])
    const tail = 16 * 1024
    expect(read(partUrl(1))).toEqual([
      `bytes=${pages.byteLength - tail}-${pages.byteLength - 1}`,
    ])
    expect(read(partUrl(2))).toEqual(read(partUrl(1)))
  })

  it('says which parts have another schema than the first', async () => {
    // cells_v1 has no nucleus_count or segmentation_method.
    const { ref, fetcher } = table([cells, cells, cellsV1])
    const structure = await readParquetStructure(ref, { fetcher })

    expect(structure.parts?.differing).toEqual([
      { name: 'part.2.parquet', detail: '6 columns where the first part has 8' },
    ])
    // The columns are the first part's.
    expect(structure.columnCount).toBe(8)
  })

  it('names the first difference of two schemas', async () => {
    const { ref, fetcher } = table([cells, cells])
    const { parts } = await readParquetStructure(ref, { fetcher })
    const first = parts!.parts[0]!.metadata
    const change = (
      edit: (schema: FileMetaData['schema']) => FileMetaData['schema'],
    ) => ({
      ...first,
      schema: edit(first.schema.map((element) => ({ ...element }))),
    })

    expect(parquetSchemaDifference(first, first)).toBeNull()
    expect(
      parquetSchemaDifference(
        first,
        change((schema) =>
          schema.map((element) =>
            element.name === 'cell_area' ? { ...element, type: 'INT64' } : element,
          ),
        ),
      ),
    ).toBe('cell_area is INT64 (optional) where the first part has DOUBLE (optional)')
    expect(
      parquetSchemaDifference(
        first,
        change((schema) =>
          schema.map((element) =>
            element.name === 'cell_area'
              ? { ...element, repetition_type: 'REQUIRED' as const }
              : element,
          ),
        ),
      ),
    ).toBe('cell_area is DOUBLE (required) where the first part has DOUBLE (optional)')
    expect(
      parquetSchemaDifference(
        first,
        change((schema) =>
          schema.map((element) =>
            element.name === 'cell_area' ? { ...element, name: 'area' } : element,
          ),
        ),
      ),
    ).toMatch(/^field \d+ is area where the first part has cell_area$/)
  })

  it('reads only the first parts of a folder that holds more', async () => {
    const { ref, fetcher, requests } = table([cells, cells, cells])

    const structure = await readParquetStructure(ref, { fetcher, maxParts: 2 })

    expect(structure.parts).toMatchObject({ count: 3 })
    expect(structure.parts?.parts).toHaveLength(2)
    expect(structure.rowCount).toBe(20)
    expect(requests.map((request) => request.url)).not.toContain(partUrl(2))
  })

  it('fails with the address of a part that cannot be read', async () => {
    const { ref, fetcher } = table([cells, cells])
    const missing = {
      ...ref,
      parts: [...(ref.parts ?? []), { url: partUrl(5), byteLength: 100 }],
    }

    await expect(readParquetStructure(missing, { fetcher })).rejects.toMatchObject({
      name: 'ParquetFileNotFoundError',
      url: partUrl(5),
    })
    await expect(readParquetStructure(missing, { fetcher })).rejects.toBeInstanceOf(
      ParquetFileNotFoundError,
    )
    await expect(
      readParquetStructure({ url: FOLDER, parts: [] }, { fetcher }),
    ).rejects.toBeInstanceOf(NotParquetFileError)
  })

  it('reads the parts of a folder in a zipped store', async () => {
    const url = 'https://bucket.test/sample.zarr.zip'
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(
      new Map([
        [
          url,
          zipArchive([
            { name: 'sample.zarr/.zgroup', data: new TextEncoder().encode('{}') },
            { name: 'sample.zarr/points/tx/points.parquet/part.0.parquet', data: cells },
            { name: 'sample.zarr/points/tx/points.parquet/part.1.parquet', data: cells },
          ]),
        ],
      ]),
      requests,
    )
    const ref: ParquetFileRef = {
      url,
      zipPath: 'points/tx/points.parquet',
      parts: [
        { url, zipPath: 'points/tx/points.parquet/part.0.parquet' },
        { url, zipPath: 'points/tx/points.parquet/part.1.parquet' },
      ],
    }

    const structure = await readParquetStructure(ref, { fetcher })
    const rows = await readParquetRows(structure, { fetcher, rowStart: 12 })

    expect(structure.rowCount).toBe(20)
    expect(structure.root.name).toBe('points.parquet')
    expect(rows).toMatchObject({ rowStart: 12, rowCount: 2, part: 'part.1.parquet' })
    expect(rows.columns.find((column) => column.name === 'cell_area')?.values).toEqual([
      32,
      null,
    ])
  })
})

describe('the rows of a table of parts', () => {
  it('numbers the row groups part after part', async () => {
    const { ref, fetcher } = table([cells, cells])
    const structure = await readParquetStructure(ref, { fetcher })

    expect(parquetRowGroups(structure)).toEqual([
      { index: 0, rowStart: 0, rows: 4, part: 0, fileIndex: 0, fileRowStart: 0 },
      { index: 1, rowStart: 4, rows: 4, part: 0, fileIndex: 1, fileRowStart: 4 },
      { index: 2, rowStart: 8, rows: 2, part: 0, fileIndex: 2, fileRowStart: 8 },
      { index: 3, rowStart: 10, rows: 4, part: 1, fileIndex: 0, fileRowStart: 0 },
      { index: 4, rowStart: 14, rows: 4, part: 1, fileIndex: 1, fileRowStart: 4 },
      { index: 5, rowStart: 18, rows: 2, part: 1, fileIndex: 2, fileRowStart: 8 },
    ])
  })

  it('reads a page from the part that holds it, and no other part', async () => {
    const { ref, fetcher, requests } = table([cells, cells, cells])
    const structure = await readParquetStructure(ref, { fetcher })
    requests.length = 0

    // Row 25 is in the third part's second row group: the file's row 5.
    const rows = await readParquetRows(structure, { fetcher, rowStart: 25 })

    expect(rows).toMatchObject({
      rowStart: 25,
      rowCount: 3,
      rowGroup: 7,
      part: 'part.2.parquet',
    })
    expect(rows.columns.find((column) => column.name === 'cell_area')?.values).toEqual([
      35, 36, 37,
    ])
    expect(new Set(requests.map((request) => request.url))).toEqual(new Set([partUrl(2)]))
    expect(rows.bytesRead).toBeGreaterThan(0)
  })

  it('goes from the end of one part to the start of the next', async () => {
    const { ref, fetcher, requests } = table([cells, cells])
    const structure = await readParquetStructure(ref, { fetcher })

    const last = await readParquetRows(structure, { fetcher, rowStart: 8, rows: 20 })
    expect(last).toMatchObject({ rowCount: 2, part: 'part.0.parquet' })
    requests.length = 0
    const next = await readParquetRows(structure, { fetcher, rowStart: 10 })

    expect(next).toMatchObject({ rowStart: 10, rowCount: 4, part: 'part.1.parquet' })
    expect(next.columns.find((column) => column.name === 'cell_area')?.values).toEqual([
      30,
      31,
      32,
      null,
    ])
    expect(new Set(requests.map((request) => request.url))).toEqual(new Set([partUrl(1)]))
  })

  it('reads a field the part lacks as no values, and the rest from the part', async () => {
    // The second part has no nucleus_count or segmentation_method.
    const { ref, fetcher } = table([cells, cellsV1])
    const structure = await readParquetStructure(ref, { fetcher })

    const rows = await readParquetRows(structure, { fetcher, rowStart: 10 })

    expect(rows).toMatchObject({ rowStart: 10, rowCount: 4, part: 'part.1.parquet' })
    const values = (name: string) =>
      rows.columns.find((column) => column.name === name)?.values
    expect(values('cell_area')).toEqual([30, 31, 32, null])
    expect(values('nucleus_count')).toEqual([])
    expect(values('segmentation_method')).toEqual([])
  })

  it('assembles nested columns from the part’s own rows', async () => {
    const nested = fixture('nested.parquet')
    const { ref, fetcher } = table([nested, nested])
    const structure = await readParquetStructure(ref, { fetcher })

    // Rows 4 and 5 are the second part's rows 1 and 2.
    const rows = await readParquetRows(structure, { fetcher, rowStart: 4 })

    expect(rows).toMatchObject({ rowCount: 2, part: 'part.1.parquet' })
    const values = (name: string) =>
      rows.columns.find((column) => column.name === name)?.values
    expect(values('id')).toEqual([2, 3])
    expect(values('tags')).toEqual([[], null])
    expect(values('point')).toEqual([{ x: 3, y: 4 }, null])
  })
})
