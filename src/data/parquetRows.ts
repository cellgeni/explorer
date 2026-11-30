import {
  flatten,
  parquetReadObjects,
  type AsyncBuffer,
  type FileMetaData,
} from 'hyparquet'
import { readColumn } from 'hyparquet/src/column.js'
import { DEFAULT_PARSERS } from 'hyparquet/src/convert.js'
import { getSchemaPath, isFlatColumn } from 'hyparquet/src/schema.js'
import { deserializeTCompactProtocol } from 'hyparquet/src/thrift.js'
import { abortable } from '../utils/abortable'
import { parquetChunkCache, type ParquetChunkCache } from './parquetChunkCache'
import { openParquetFile, type ParquetStructure } from './parquetStructure'

// A page of a Parquet file's rows, for the structure drawer's preview.
//
// hyparquet reads whole column chunks unless the file has an offset index,
// which pyarrow and fastparquet do not write by default, so 20 rows of a
// row group of a million would cost the whole row group. Flat columns are
// read here from the start of their chunk, page by page, until the pages
// hold enough values; only those pages are fetched and decoded. Nested
// columns (lists, structs, maps) need hyparquet to assemble them, so they
// go through its row reader, which uses an offset index when there is one.
// A page of rows lies within one row group, so it reads one chunk of each
// column.

export const PARQUET_PREVIEW_ROWS = 20
// Columns read at a time: a file with a column per gene has thousands, each
// a request and a table column.
export const PARQUET_PREVIEW_COLUMNS = 40

export interface ParquetPreviewColumn {
  // A top-level field.
  readonly name: string
  // One per row: numbers, bigints, strings, booleans, Dates, Uint8Arrays for
  // binary, arrays and objects for nested fields, and null or undefined.
  readonly values: readonly unknown[]
}

export interface ParquetRowPreview {
  readonly columns: readonly ParquetPreviewColumn[]
  readonly rowCount: number
  // The row number, from the start of the file, of the first row.
  readonly rowStart: number
  // The row group the rows come from, or null when there are no such rows.
  readonly rowGroup: number | null
  // For a table of parts, the part that holds them, by file name.
  readonly part?: string
  readonly bytesRead: number
}

export interface ReadParquetRowsOptions {
  // The page's size; the rows to the end of the row group if fewer.
  readonly rows?: number
  // The row number of the page's first row; the first row of the file when
  // left out.
  readonly rowStart?: number
  // The top-level fields to read, in order; the first
  // PARQUET_PREVIEW_COLUMNS when left out.
  readonly columns?: readonly string[]
  // Where a column chunk decoded in full is kept for the next page of its row
  // group (see parquetChunkCache.ts): the tab's cache when left out, none for
  // null.
  readonly chunkCache?: ParquetChunkCache | null
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}

// A row group that holds rows, with where its rows sit in the file, or in a
// table of parts, in the table.
export interface ParquetRowGroupSpan {
  // Its place among all the row groups, which `rowGroups` of the structure
  // lists.
  readonly index: number
  // The row number of its first row.
  readonly rowStart: number
  readonly rows: number
  // For a table of parts: the part that holds it, among `parts.parts`.
  readonly part?: number
  // Its place among its own file's row groups, and the file's row number of
  // its first row; as `index` and `rowStart` unless the file is a part.
  readonly fileIndex: number
  readonly fileRowStart: number
}

// The row groups that hold rows, in order, part after part for a table of
// parts. Row groups without rows have no row numbers.
export function parquetRowGroups(
  structure: ParquetStructure,
): readonly ParquetRowGroupSpan[] {
  const spans: ParquetRowGroupSpan[] = []
  const files =
    structure.parts === undefined
      ? [{ groups: structure.metadata.row_groups, part: undefined }]
      : structure.parts.parts.map((part, index) => ({
          groups: part.metadata.row_groups,
          part: index,
        }))
  let index = 0
  let rowStart = 0

  for (const file of files) {
    let fileRowStart = 0

    for (const [fileIndex, group] of file.groups.entries()) {
      const rows = Number(group.num_rows)

      if (rows > 0) {
        spans.push({
          index,
          rowStart,
          rows,
          ...(file.part === undefined ? {} : { part: file.part }),
          fileIndex,
          fileRowStart,
        })
        rowStart += rows
        fileRowStart += rows
      }

      index += 1
    }
  }

  return spans
}

// Rows shown at once, from one row group: the page starts at `rowStart` and
// ends at `size` rows or its row group's end.
export interface ParquetRowPage {
  readonly rowStart: number
  readonly rows: number
  readonly group: ParquetRowGroupSpan
}

// The page of at most `size` rows that starts at `row`, or null for a row
// the file does not have.
export function rowPageAt(
  groups: readonly ParquetRowGroupSpan[],
  row: number,
  size = PARQUET_PREVIEW_ROWS,
): ParquetRowPage | null {
  if (!Number.isInteger(row) || row < 0) return null

  // The last group that starts at or before the row.
  let low = 0
  let high = groups.length - 1

  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((groups[middle]?.rowStart ?? Infinity) <= row) low = middle
    else high = middle - 1
  }

  const group = groups[low]

  if (group === undefined || row >= group.rowStart + group.rows) return null

  return {
    rowStart: row,
    rows: Math.min(size, group.rowStart + group.rows - row),
    group,
  }
}

// The page that follows `page`, which starts the next row group when `page`
// ends its own. Null after the last row.
export function nextRowPage(
  groups: readonly ParquetRowGroupSpan[],
  page: ParquetRowPage,
  size = PARQUET_PREVIEW_ROWS,
): ParquetRowPage | null {
  return rowPageAt(groups, page.rowStart + page.rows, size)
}

// The page that ends where `page` starts: `size` rows, or fewer at the start
// of a row group, which the page before it is the end of. Null before the
// first row.
export function previousRowPage(
  groups: readonly ParquetRowGroupSpan[],
  page: ParquetRowPage,
  size = PARQUET_PREVIEW_ROWS,
): ParquetRowPage | null {
  if (page.rowStart === 0) return null

  const end = page.rowStart
  const group =
    end > page.group.rowStart ? page.group : rowPageAt(groups, end - 1, 1)?.group
  if (group === undefined) return null

  const rowStart = Math.max(group.rowStart, end - size)
  return { rowStart, rows: end - rowStart, group }
}

export async function readParquetRows(
  structure: ParquetStructure,
  options: ReadParquetRowsOptions = {},
): Promise<ParquetRowPreview> {
  const names =
    options.columns ??
    structure.root.children.slice(0, PARQUET_PREVIEW_COLUMNS).map((child) => child.name)
  const rowStart = options.rowStart ?? 0
  const page = rowPageAt(
    parquetRowGroups(structure),
    rowStart,
    options.rows ?? PARQUET_PREVIEW_ROWS,
  )

  if (page === null) {
    return {
      columns: names.map((name) => ({ name, values: [] })),
      rowCount: 0,
      rowStart,
      rowGroup: null,
      bytesRead: 0,
    }
  }

  const { group } = page
  // The page's rows within its row group.
  const first = page.rowStart - group.rowStart
  const end = first + page.rows
  const { signal } = options
  let bytesRead = 0
  // The file the row group is in: the structure's, or one part's.
  const part = group.part === undefined ? undefined : structure.parts?.parts[group.part]
  const source = part ?? structure
  const { metadata } = source
  const opened =
    (part === undefined ? structure.zipFile : part.zipFile) ??
    (await openParquetFile(part === undefined ? structure.ref : part.ref, {
      byteLength: source.byteLength,
      parallel: true,
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(signal === undefined ? {} : { signal }),
    }))
  const file: AsyncBuffer = {
    byteLength: opened.byteLength,
    slice: async (start, stop) => {
      signal?.throwIfAborted()
      const bytes = await opened.slice(start, stop)
      bytesRead += bytes.byteLength
      return bytes
    },
  }
  const { compressors } = await import('hyparquet-compressors')
  const rowGroup = metadata.row_groups[group.fileIndex]
  const chunks = (
    options.chunkCache === undefined ? parquetChunkCache : options.chunkCache
  )?.read()
  // A chunk is told from the same chunk of another file by the file's address
  // and size, its row group and its column.
  const chunkKey = (name: string) =>
    [
      (part?.ref ?? structure.ref).url,
      (part?.ref ?? structure.ref).zipPath ?? '',
      source.byteLength,
      group.fileIndex,
      name,
    ].join('\u0000')
  // A part may lack a field that the first part, whose schema names the
  // columns, has: its values are then none.
  const kinds = new Map(names.map((name) => [name, columnKind(metadata, name)]))
  const flat = names.filter((name) => kinds.get(name) === 'flat')
  const nested = names.filter((name) => kinds.get(name) === 'nested')

  const [flatValues, nestedRows] = await abortable(
    Promise.all([
      Promise.all(
        flat.map(async (name) => {
          const meta = rowGroup?.columns.find(
            (chunk) =>
              chunk.meta_data?.path_in_schema.length === 1 &&
              chunk.meta_data.path_in_schema[0] === name,
          )?.meta_data

          if (meta === undefined) {
            return [name, []] as const
          }

          const kept = chunks?.get(chunkKey(name))

          if (kept !== undefined) {
            return [name, rowsOf(kept, first, end)] as const
          }

          const pages = await firstPages(file, meta, end, group.rows)
          const schemaPath = getSchemaPath(metadata.schema, meta.path_in_schema)
          const element = schemaPath.at(-1)?.element ?? { name }
          const { data, skipped } = readColumn(
            {
              view: new DataView(pages.buffer, pages.byteOffset, pages.byteLength),
              offset: 0,
            },
            { groupStart: 0, groupRows: group.rows, selectStart: first, selectEnd: end },
            {
              pathInSchema: meta.path_in_schema,
              type: meta.type,
              element,
              schemaPath,
              codec: meta.codec,
              parsers: DEFAULT_PARSERS,
              compressors,
              // Binary that is not marked as text, such as WKB, stays bytes.
              utf8: false,
            },
          )

          // The decoded values start at the first page that was not skipped.
          const decoded = flatten(data)

          // A chunk decoded from its first row to its last is kept for the
          // next page of the row group.
          if (skipped === 0 && decoded.length >= group.rows) {
            chunks?.set(chunkKey(name), decoded)
          }

          return [name, rowsOf(decoded, first - skipped, end - skipped)] as const
        }),
      ),
      nested.length === 0
        ? Promise.resolve([])
        : parquetReadObjects({
            file,
            metadata,
            columns: nested,
            rowStart: group.fileRowStart + first,
            rowEnd: group.fileRowStart + end,
            useOffsetIndex: true,
            compressors,
            utf8: false,
          }),
    ]),
    signal,
  )
  const values = new Map<string, readonly unknown[]>(flatValues)

  for (const name of nested) {
    values.set(
      name,
      nestedRows.map((row) => (row as Record<string, unknown>)[name]),
    )
  }

  return {
    columns: names.map((name) => ({ name, values: values.get(name) ?? [] })),
    rowCount: page.rows,
    rowStart: page.rowStart,
    rowGroup: group.index,
    ...(part === undefined ? {} : { part: part.name }),
    bytesRead,
  }
}

// How a file reads a top-level field: whole pages for a flat column, through
// hyparquet's row reader for a nested one.
function columnKind(metadata: FileMetaData, name: string): 'flat' | 'nested' | 'missing' {
  try {
    return isFlatColumn(getSchemaPath(metadata.schema, [name])) ? 'flat' : 'nested'
  } catch {
    // hyparquet throws for a field the schema does not have.
    return 'missing'
  }
}

// The values from `start` to `end` of a decoded column, as an array.
function rowsOf(values: ArrayLike<unknown>, start: number, end: number): unknown[] {
  const rows: unknown[] = []

  for (let row = Math.max(0, start); row < Math.min(end, values.length); row += 1) {
    rows.push(values[row])
  }

  return rows
}

type ColumnMetaData = NonNullable<
  FileMetaData['row_groups'][number]['columns'][number]['meta_data']
>

// A page header's size is not known until it is parsed; this much more is
// read when the bytes so far end inside one.
const HEADER_READ_BYTES = 16 * 1024
// The first read takes the rows' share of the chunk twice over, plus this,
// which holds a dictionary or first page header in most files.
const FIRST_READ_SLACK_BYTES = 8 * 1024

// The start of a column chunk, up to the end of the first data page that
// brings its values to `rows`: the dictionary page, if any, and the data
// pages before it. Read in steps, so a chunk of many pages costs a few of
// them; a chunk written as one page costs all of it.
async function firstPages(
  file: AsyncBuffer,
  meta: ColumnMetaData,
  rows: number,
  groupRows: number,
): Promise<Uint8Array> {
  // As hyparquet does: some writers give a dictionary offset of 0.
  const start = Number(meta.dictionary_page_offset || meta.data_page_offset)
  const size = Number(meta.total_compressed_size)
  const end = start + size
  const firstRead = Math.ceil((size * rows * 2) / groupRows) + FIRST_READ_SLACK_BYTES
  let bytes = new Uint8Array(await file.slice(start, Math.min(end, start + firstRead)))

  for (;;) {
    const walk = walkPages(bytes, rows)

    if (walk.end !== null) {
      return bytes.subarray(0, walk.end)
    }

    if (start + bytes.byteLength >= end) {
      return bytes
    }

    const next = Math.min(end, start + Math.max(walk.needed, bytes.byteLength * 2))
    const more = new Uint8Array(await file.slice(start + bytes.byteLength, next))

    // A source that answers with nothing would otherwise be asked again for ever.
    if (more.byteLength === 0) {
      throw new Error(
        `The column chunk of ${meta.path_in_schema.join('.')} ended at byte ${(start + bytes.byteLength).toLocaleString()}, before byte ${end.toLocaleString()}, where the footer says it ends.`,
      )
    }

    const joined = new Uint8Array(bytes.byteLength + more.byteLength)
    joined.set(bytes)
    joined.set(more, bytes.byteLength)
    bytes = joined
  }
}

const DATA_PAGE = 0
const DATA_PAGE_V2 = 3

// Walks the page headers in `bytes`. `end` is where the page that brings the
// values to `rows` ends, or null when `bytes` ends first; then `needed` is
// how many bytes from the start would get further.
function walkPages(
  bytes: Uint8Array,
  rows: number,
): { readonly end: number | null; readonly needed: number } {
  const reader = {
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    offset: 0,
  }
  let values = 0

  while (reader.offset < bytes.byteLength) {
    const headerStart = reader.offset
    let header: ReturnType<typeof deserializeTCompactProtocol>

    try {
      header = deserializeTCompactProtocol(reader)
    } catch {
      // The header runs past the bytes read so far.
      return { end: null, needed: headerStart + HEADER_READ_BYTES }
    }

    const bodyEnd = reader.offset + Number(header.field_3)

    if (bodyEnd > bytes.byteLength) {
      return { end: null, needed: bodyEnd + HEADER_READ_BYTES }
    }

    reader.offset = bodyEnd

    // Flat columns hold one value, or null, per row.
    if (header.field_1 === DATA_PAGE) {
      values += Number(header.field_5?.field_1 ?? 0)
    } else if (header.field_1 === DATA_PAGE_V2) {
      values += Number(header.field_8?.field_3 ?? header.field_8?.field_1 ?? 0)
    }

    if (values >= rows) {
      return { end: bodyEnd, needed: bodyEnd }
    }
  }

  return { end: null, needed: bytes.byteLength + HEADER_READ_BYTES }
}
