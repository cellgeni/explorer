import {
  asyncBufferFromUrl,
  parquetMetadataAsync,
  parquetSchema,
  type AsyncBuffer,
  type FileMetaData,
  type SchemaElement,
  type SchemaTree,
  type Statistics,
} from 'hyparquet'
import { abortable } from '../utils/abortable'
import { mapWithConcurrency } from '../utils/mapWithConcurrency'
import { retryingFetch } from './fetchRetry'

// The structure of one Parquet file, for browsing it: the schema as a tree,
// each column's chunks summed over the row groups, the row groups, and the
// key-value metadata. Only the footer is read, never the column data.

export interface ParquetFileRef {
  // The file's address; with `zipPath`, the address of the zipped Zarr store
  // that holds it.
  readonly url: string
  // The file's path inside the zipped store, from the store's root.
  readonly zipPath?: string
  // The file's size when a listing gave it, so reading the footer needs no
  // request for it.
  readonly byteLength?: number
  // A table written as a folder of parts, as Dask writes SpatialData points
  // (`points.parquet/part.0.parquet`, …): the parts, in the order their rows
  // follow one another. `url`, and `zipPath` in a zip, then name the folder.
  readonly parts?: readonly ParquetFileRef[]
}

// Statistics shown as they are; binary values as their bytes.
export type ParquetStatValue = number | bigint | string | boolean | Date | Uint8Array

export interface ParquetColumnSummary {
  // Position among the leaf columns, as in each row group's column chunks.
  readonly index: number
  // Distinct over the row groups, in the order first seen.
  readonly codecs: readonly string[]
  readonly encodings: readonly string[]
  readonly compressedBytes: number
  readonly uncompressedBytes: number
  // Values stored, counting nulls and each element of a list.
  readonly valueCount: number
  // Summed over the row groups, when every row group gives it.
  readonly nullCount?: number
  // The least and greatest values in the row groups' statistics, when every
  // row group gives them.
  readonly min?: ParquetStatValue
  readonly max?: ParquetStatValue
  readonly dictionary: boolean
  readonly pageIndex: boolean
  readonly bloomFilter: boolean
}

export interface ParquetSchemaNode {
  // Field names from the root, joined with '/'; '' is the root.
  readonly path: string
  readonly name: string
  readonly fieldPath: readonly string[]
  readonly element: SchemaElement
  readonly children: readonly ParquetSchemaNode[]
  // Leaf columns only.
  readonly column?: ParquetColumnSummary
}

export interface ParquetRowGroupSummary {
  // The part of a table of parts that holds it, by file name.
  readonly part?: string
  readonly rowCount: number
  readonly compressedBytes: number
  readonly uncompressedBytes: number
}

export interface ParquetKeyValue {
  readonly key: string
  readonly value: string | null
  // The value parsed, when it is a JSON object or array.
  readonly json?: unknown
}

export interface ParquetStructure {
  readonly ref: ParquetFileRef
  readonly byteLength: number
  // The footer's Thrift metadata, without the 8-byte trailer.
  readonly footerBytes: number
  readonly formatVersion: number
  readonly createdBy: string | null
  readonly rowCount: number
  // The schema root, named after the file.
  readonly root: ParquetSchemaNode
  // Leaf columns, the ones that hold data.
  readonly columnCount: number
  readonly rowGroups: readonly ParquetRowGroupSummary[]
  readonly compressedBytes: number
  readonly uncompressedBytes: number
  readonly keyValueMetadata: readonly ParquetKeyValue[]
  // The footer as hyparquet parsed it, to read rows without reading it again.
  readonly metadata: FileMetaData
  // A file in a zip, as opened for the footer. A deflated entry is inflated
  // whole on its first read, so the rows read uses this one rather than
  // opening, downloading and inflating the entry again.
  readonly zipFile?: AsyncBuffer
  // For a table of parts: the parts read, from which the schema (the first
  // part's), the row groups, sizes and statistics above are made. Then
  // `metadata` is the first part's footer.
  readonly parts?: ParquetPartsSummary
}

// One file of a table written as a folder of parts.
export interface ParquetPart {
  readonly ref: ParquetFileRef
  // The file's name, which the row groups name it by.
  readonly name: string
  readonly byteLength: number
  readonly footerBytes: number
  readonly rowCount: number
  // Its footer, to read its rows without reading it again.
  readonly metadata: FileMetaData
  // In a zip, as opened for the footer (see `ParquetStructure.zipFile`).
  readonly zipFile?: AsyncBuffer
}

export interface ParquetPartsSummary {
  // The parts the folder holds; those read are the first PARQUET_PART_LIMIT.
  readonly count: number
  readonly parts: readonly ParquetPart[]
  // Parts whose schema is not the first part's, and how it differs.
  readonly differing: readonly {
    readonly name: string
    readonly detail: string
  }[]
}

export interface ReadParquetStructureOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  // Footers read so far, for a table of parts.
  readonly onProgress?: (footersRead: number) => void
  // Parts whose footers are read; PARQUET_PART_LIMIT when left out.
  readonly maxParts?: number
}

export class ParquetFileNotFoundError extends Error {
  readonly url: string

  constructor(address: string, status: number | null) {
    super(
      status === null
        ? `No file was found at ${address}.`
        : `${address} could not be read (HTTP ${status}).`,
    )
    this.name = 'ParquetFileNotFoundError'
    this.url = address
  }
}

export class NotParquetFileError extends Error {
  readonly url: string

  constructor(address: string, detail: string) {
    super(`${address} is not a Parquet file: ${detail}.`)
    this.name = 'NotParquetFileError'
    this.url = address
  }
}

// Parquet files by name; a dataset written as a folder of parts is not one
// file.
export function isParquetFileName(name: string): boolean {
  return /\.(?:parquet|parq|pq)$/i.test(name)
}

// Parts whose footers a table of parts reads: a points folder of the 460-plex
// has 190, and past this the rest are left unread, and the structure says so.
export const PARQUET_PART_LIMIT = 256
// Footers in flight at once. Chromium sends six requests at a time to a host.
const PARQUET_PART_CONCURRENCY = 6

export async function readParquetStructure(
  ref: ParquetFileRef,
  options: ReadParquetStructureOptions = {},
): Promise<ParquetStructure> {
  if (ref.parts !== undefined) {
    return readPartedStructure(ref, ref.parts, options)
  }

  const { file, metadata } = await readFooter(ref, options)
  const structure = parquetStructureFromMetadata(metadata, {
    ref,
    byteLength: file.byteLength,
  })
  return ref.zipPath === undefined ? structure : { ...structure, zipFile: file }
}

// A file's footer, with the file it was read from.
async function readFooter(
  ref: ParquetFileRef,
  options: ReadParquetStructureOptions & { readonly initialFetchSize?: number },
): Promise<{ readonly file: AsyncBuffer; readonly metadata: FileMetaData }> {
  const file = await openParquetFile(ref, {
    ...options,
    ...(ref.byteLength === undefined ? {} : { byteLength: ref.byteLength }),
  })
  let metadata: FileMetaData

  // hyparquet reads the footer's last 8 bytes before checking the size.
  if (file.byteLength < MIN_PARQUET_BYTES) {
    throw new NotParquetFileError(
      parquetFileAddress(ref),
      `it is ${file.byteLength.toLocaleString()} bytes, too short for a Parquet file`,
    )
  }

  try {
    // GeoParquet columns are left as the file declares them; the `geo`
    // metadata says which they are.
    metadata = await abortable(
      parquetMetadataAsync(file, {
        geoparquet: false,
        parsers: { stringFromBytes: keepStatisticBytes },
        ...(options.initialFetchSize === undefined
          ? {}
          : { initialFetchSize: options.initialFetchSize }),
      }),
      options.signal,
    )
  } catch (error) {
    options.signal?.throwIfAborted()

    if (error instanceof Error && NOT_PARQUET_MESSAGE.test(error.message)) {
      throw new NotParquetFileError(parquetFileAddress(ref), error.message)
    }

    throw httpReadError(parquetFileAddress(ref), error) ?? error
  }

  return { file, metadata }
}

// A table written as a folder of parts: the footers of its parts, read here
// at once (a bounded number at a time), since the rows, sizes and statistics
// summed over them, a page's place in the table and whether the schemas agree
// all need every one. The first is read alone, which settles the schema and
// how large a footer is; the others are asked for about that much, so a part
// costs one request, and none for its size when the listing gave it.
async function readPartedStructure(
  ref: ParquetFileRef,
  all: readonly ParquetFileRef[],
  options: ReadParquetStructureOptions,
): Promise<ParquetStructure> {
  const refs = all.slice(0, options.maxParts ?? PARQUET_PART_LIMIT)
  const [firstRef, ...otherRefs] = refs

  if (firstRef === undefined) {
    throw new NotParquetFileError(
      parquetFileAddress(ref),
      'the folder holds no Parquet files',
    )
  }

  let read = 0
  const done = () => {
    read += 1
    options.onProgress?.(read)
  }
  const first = await readFooter(firstRef, options)
  done()
  const initialFetchSize = Math.min(
    HYPARQUET_FOOTER_READ_BYTES,
    Math.max(MIN_FOOTER_READ_BYTES, 2 * (first.metadata.metadata_length + 8)),
  )
  const others = await mapWithConcurrency(
    otherRefs,
    PARQUET_PART_CONCURRENCY,
    async (partRef) => {
      const footer = await readFooter(partRef, { ...options, initialFetchSize })
      done()
      return footer
    },
  )
  const parts: ParquetPart[] = [
    { ref: firstRef, ...first },
    ...others.map((footer, index) => ({ ref: otherRefs[index] ?? firstRef, ...footer })),
  ].map(({ ref: partRef, file, metadata }) => ({
    ref: partRef,
    name: fileName(partRef),
    byteLength: file.byteLength,
    footerBytes: metadata.metadata_length,
    rowCount: Number(metadata.num_rows),
    metadata,
    ...(partRef.zipPath === undefined ? {} : { zipFile: file }),
  }))
  const byteLength = parts.reduce((total, part) => total + part.byteLength, 0)
  // The row groups of every part, in order, for the sums over the table.
  const combined: FileMetaData = {
    ...first.metadata,
    num_rows: BigInt(parts.reduce((total, part) => total + part.rowCount, 0)),
    row_groups: parts.flatMap((part) => part.metadata.row_groups),
  }
  const structure = parquetStructureFromMetadata(combined, { ref, byteLength })
  const partOfGroup = parts.flatMap((part) =>
    part.metadata.row_groups.map(() => part.name),
  )

  return {
    ...structure,
    footerBytes: parts.reduce((total, part) => total + part.footerBytes, 0),
    rowGroups: structure.rowGroups.map((group, index) => ({
      ...group,
      ...(partOfGroup[index] === undefined ? {} : { part: partOfGroup[index] }),
    })),
    metadata: first.metadata,
    parts: {
      count: all.length,
      parts,
      differing: parts.slice(1).flatMap((part) => {
        const detail = parquetSchemaDifference(first.metadata, part.metadata)
        return detail === null ? [] : [{ name: part.name, detail }]
      }),
    },
  }
}

// hyparquet reads this much from the end of a file for its footer, unless
// told another size, and a footer longer than it takes a second read.
const HYPARQUET_FOOTER_READ_BYTES = 512 * 1024
// The least a part's footer is asked for, so a part whose footer is a little
// longer than the first's is still read in one request.
const MIN_FOOTER_READ_BYTES = 16 * 1024

// How a part's schema differs from the first part's, as its first difference,
// or null when they are the same.
export function parquetSchemaDifference(
  first: FileMetaData,
  other: FileMetaData,
): string | null {
  const columns = (metadata: FileMetaData) =>
    metadata.schema.filter((element) => element.type !== undefined).length

  if (first.schema.length !== other.schema.length) {
    return `${columns(other).toLocaleString()} columns where the first part has ${columns(first).toLocaleString()}`
  }

  for (const [index, element] of other.schema.entries()) {
    const expected = first.schema[index]

    if (expected !== undefined && schemaKey(element) !== schemaKey(expected)) {
      return element.name === expected.name
        ? `${element.name} is ${elementLabel(element)} where the first part has ${elementLabel(expected)}`
        : `field ${index.toLocaleString()} is ${element.name} where the first part has ${expected.name}`
    }
  }

  return null
}

function schemaKey(element: SchemaElement): string {
  return JSON.stringify([
    element.name,
    element.type,
    element.type_length,
    element.repetition_type,
    element.converted_type,
    element.num_children ?? 0,
    element.logical_type,
  ])
}

// A field's type as the file writes it, with its repetition.
function elementLabel(element: SchemaElement): string {
  return [
    element.type ?? 'group',
    element.logical_type?.type ?? element.converted_type,
    `(${(element.repetition_type ?? 'REQUIRED').toLowerCase()})`,
  ]
    .filter((part) => part !== undefined)
    .join(' ')
}

// The leading magic, the footer's length and the trailing magic.
const MIN_PARQUET_BYTES = 12

// hyparquet decodes every BYTE_ARRAY statistic with this parser, binary
// columns' as well as text ones', and UTF-8 loses bytes; only the column's
// type says which it is, so the bytes are kept and statBounds decodes text.
// The parser reads statistics only: rows are decoded with their own.
const keepStatisticBytes = (bytes: Uint8Array): string => bytes as unknown as string
const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true })

// hyparquet's errors for a file whose last bytes are not a Parquet footer.
const NOT_PARQUET_MESSAGE =
  /^parquet (?:file invalid|file is too short|metadata length \d+ exceeds)/

// The address shown for a file: its own, or its path in the zip.
export function parquetFileAddress(ref: ParquetFileRef): string {
  return ref.zipPath === undefined ? ref.url : `${ref.zipPath} in ${ref.url}`
}

export interface OpenParquetFileOptions extends ReadParquetStructureOptions {
  // Known from an earlier read, so the size probe is skipped.
  readonly byteLength?: number
  // Ranges read in parallel: Chromium runs parallel Range requests to one
  // URL one at a time while they may be cached.
  readonly parallel?: boolean
}

// Byte source for a Parquet file, at its address or in a zipped store.
export async function openParquetFile(
  ref: ParquetFileRef,
  options: OpenParquetFileOptions = {},
): Promise<AsyncBuffer> {
  const { fetcher, signal, byteLength, parallel = false } = options
  const requestInit: RequestInit = {
    ...(signal === undefined ? {} : { signal }),
    ...(parallel ? { cache: 'no-store' as const } : {}),
  }

  if (ref.zipPath !== undefined) {
    const { openZippedZarrStore } = await import('../zarr/zarrZipStore')
    const zip = await abortable(
      openZippedZarrStore(ref.url, fetcher === undefined ? {} : { fetcher }),
      signal,
    )
    const file = zip.file(ref.zipPath)

    if (file === null) {
      throw new ParquetFileNotFoundError(parquetFileAddress(ref), null)
    }

    return file
  }

  try {
    return await abortable(
      asyncBufferFromUrl({
        url: ref.url,
        ...(byteLength === undefined ? {} : { byteLength }),
        fetch: retryingFetch(fetcher === undefined ? {} : { fetcher }),
        ...(Object.keys(requestInit).length === 0 ? {} : { requestInit }),
      }),
      signal,
    )
  } catch (error) {
    signal?.throwIfAborted()
    throw httpReadError(ref.url, error) ?? error
  }
}

// hyparquet's errors for an HTTP status name only the number: "fetch head
// failed 404" from the size probe, "fetch with range failed 403" after a HEAD
// that was refused, and "fetch failed 503" from a read. They become errors
// naming the file and "HTTP <status>", which the load error model classifies.
function httpReadError(address: string, error: unknown): Error | undefined {
  const status = Number(
    /^fetch (?:head |with range )?failed (\d{3})$/.exec(
      error instanceof Error ? error.message : '',
    )?.[1],
  )

  if (status === 403 || status === 404 || status === 410) {
    return new ParquetFileNotFoundError(address, status)
  }

  return status >= 400
    ? new Error(`${address} could not be read (HTTP ${status}).`, { cause: error })
    : undefined
}

export function parquetStructureFromMetadata(
  metadata: FileMetaData,
  { ref, byteLength }: { readonly ref: ParquetFileRef; readonly byteLength: number },
): ParquetStructure {
  const columns = summarizeColumns(metadata)
  const tree = parquetSchema(metadata)
  const root = schemaNode(tree, columns, fileName(ref))
  let compressedBytes = 0
  let uncompressedBytes = 0

  for (const column of columns.values()) {
    compressedBytes += column.compressedBytes
    uncompressedBytes += column.uncompressedBytes
  }

  return {
    ref,
    byteLength,
    footerBytes: metadata.metadata_length,
    formatVersion: metadata.version,
    createdBy: metadata.created_by ?? null,
    rowCount: Number(metadata.num_rows),
    root,
    columnCount: metadata.schema.filter((element) => element.type !== undefined).length,
    rowGroups: metadata.row_groups.map((group) => {
      let compressed = 0

      for (const chunk of group.columns) {
        compressed += Number(chunk.meta_data?.total_compressed_size ?? 0)
      }

      return {
        rowCount: Number(group.num_rows),
        compressedBytes:
          group.total_compressed_size === undefined
            ? compressed
            : Number(group.total_compressed_size),
        uncompressedBytes: Number(group.total_byte_size),
      }
    }),
    compressedBytes,
    uncompressedBytes,
    keyValueMetadata: (metadata.key_value_metadata ?? []).map(({ key, value }) => {
      const json = value === undefined ? undefined : parseJsonContainer(value)
      return json === undefined
        ? { key, value: value ?? null }
        : { key, value: value ?? null, json }
    }),
    metadata,
  }
}

function fileName(ref: ParquetFileRef): string {
  if (ref.zipPath !== undefined) {
    return ref.zipPath.split('/').pop() ?? ref.zipPath
  }

  try {
    const segments = new URL(ref.url).pathname.split('/').filter(Boolean)
    return decodeURIComponent(segments.at(-1) ?? ref.url)
  } catch {
    return ref.url
  }
}

function schemaNode(
  tree: SchemaTree,
  columns: ReadonlyMap<string, ParquetColumnSummary>,
  rootName: string,
): ParquetSchemaNode {
  const path = tree.path.join('/')
  const column = tree.children.length === 0 ? columns.get(path) : undefined

  return {
    path,
    name: tree.path.length === 0 ? rootName : tree.element.name,
    fieldPath: tree.path,
    element: tree.element,
    children: tree.children.map((child) => schemaNode(child, columns, rootName)),
    ...(column === undefined ? {} : { column }),
  }
}

interface ColumnTotals {
  index: number
  element: SchemaElement | undefined
  codecs: Set<string>
  encodings: Set<string>
  compressedBytes: number
  uncompressedBytes: number
  valueCount: number
  nullCount: number | null
  min: ParquetStatValue | null | undefined
  max: ParquetStatValue | null | undefined
  dictionary: boolean
  pageIndex: boolean
  bloomFilter: boolean
}

// Each leaf column's chunks, summed over the row groups, keyed by path.
function summarizeColumns(metadata: FileMetaData): Map<string, ParquetColumnSummary> {
  const leaves = leafElements(metadata.schema)
  const totals = new Map<string, ColumnTotals>()

  for (const group of metadata.row_groups) {
    group.columns.forEach((chunk, index) => {
      const meta = chunk.meta_data

      if (meta === undefined) {
        return
      }

      const path = meta.path_in_schema.join('/')
      let total = totals.get(path)

      if (total === undefined) {
        total = {
          index,
          element: leaves.get(path),
          codecs: new Set(),
          encodings: new Set(),
          compressedBytes: 0,
          uncompressedBytes: 0,
          valueCount: 0,
          nullCount: 0,
          // undefined: no row group seen yet; null: unknown.
          min: undefined,
          max: undefined,
          dictionary: false,
          pageIndex: false,
          bloomFilter: false,
        }
        totals.set(path, total)
      }

      total.codecs.add(meta.codec)
      for (const encoding of meta.encodings) total.encodings.add(encoding)
      total.compressedBytes += Number(meta.total_compressed_size)
      total.uncompressedBytes += Number(meta.total_uncompressed_size)
      total.valueCount += Number(meta.num_values)
      const nulls = meta.statistics?.null_count
      total.nullCount =
        total.nullCount === null || nulls === undefined
          ? null
          : total.nullCount + Number(nulls)
      const [min, max] = statBounds(meta.statistics, total.element)
      total.min = combineStat(total.min, min, -1)
      total.max = combineStat(total.max, max, 1)
      total.dictionary ||=
        meta.dictionary_page_offset !== undefined ||
        meta.encodings.some((encoding) => encoding.endsWith('_DICTIONARY'))
      total.pageIndex ||=
        chunk.column_index_offset !== undefined || chunk.offset_index_offset !== undefined
      total.bloomFilter ||= meta.bloom_filter_offset !== undefined
    })
  }

  return new Map(
    Array.from(totals, ([path, total]) => [
      path,
      {
        index: total.index,
        codecs: Array.from(total.codecs),
        encodings: Array.from(total.encodings),
        compressedBytes: total.compressedBytes,
        uncompressedBytes: total.uncompressedBytes,
        valueCount: total.valueCount,
        ...(total.nullCount === null ? {} : { nullCount: total.nullCount }),
        ...(total.min === null || total.min === undefined ? {} : { min: total.min }),
        ...(total.max === null || total.max === undefined ? {} : { max: total.max }),
        dictionary: total.dictionary,
        pageIndex: total.pageIndex,
        bloomFilter: total.bloomFilter,
      },
    ]),
  )
}

// Leaf schema elements by path, to read statistics by their column's type.
function leafElements(schema: readonly SchemaElement[]): Map<string, SchemaElement> {
  const leaves = new Map<string, SchemaElement>()
  let index = 1

  const visit = (path: readonly string[], count: number) => {
    for (let child = 0; child < count; child += 1) {
      const element = schema[index]

      if (element === undefined) {
        return
      }

      index += 1
      const childPath = [...path, element.name]

      if (element.num_children === undefined || element.num_children === 0) {
        leaves.set(childPath.join('/'), element)
      } else {
        visit(childPath, element.num_children)
      }
    }
  }

  visit([], schema[0]?.num_children ?? 0)
  return leaves
}

const NUMERIC_TYPES = new Set(['BOOLEAN', 'INT32', 'INT64', 'FLOAT', 'DOUBLE'])

// A chunk's least and greatest values, or null for each that cannot be
// shown. The newer min_value / max_value are preferred; the deprecated
// min / max were written with signed byte order, so they are trusted only
// for numbers.
function statBounds(
  statistics: Statistics | undefined,
  element: SchemaElement | undefined,
): readonly [ParquetStatValue | null, ParquetStatValue | null] {
  if (statistics === undefined || element === undefined) {
    return [null, null]
  }

  const decimalScale = unscaledDecimalScale(element)
  // Unsigned columns sort unsigned, which the legacy fields did not.
  const legacy = NUMERIC_TYPES.has(element.type ?? '') && !isUnsignedColumn(element)
  const shown = (value: Statistics['min']): ParquetStatValue | null => {
    if (value === undefined) return null
    if (value instanceof Uint8Array) {
      if (isTextColumn(element)) return UTF8.decode(value)
      return isPlainBinaryColumn(element) ? value : null
    }
    if (typeof value === 'number' && Number.isNaN(value)) return null
    // A binary statistic read as UTF-8, which loses bytes.
    if (typeof value === 'string' && !isTextColumn(element)) return null

    // hyparquet reads unsigned statistics as unsigned and scales DECIMAL
    // ones, so they agree with the rows; this scales what it leaves.
    if (
      decimalScale !== undefined &&
      (typeof value === 'number' || typeof value === 'bigint')
    ) {
      return Number(value) * 10 ** -decimalScale
    }

    return value
  }

  return [
    shown(statistics.min_value ?? (legacy ? statistics.min : undefined)),
    shown(statistics.max_value ?? (legacy ? statistics.max : undefined)),
  ]
}

// Bytes with no other meaning, whose statistics sort byte by byte, unsigned.
function isPlainBinaryColumn(element: SchemaElement): boolean {
  return (
    (element.type === 'BYTE_ARRAY' || element.type === 'FIXED_LEN_BYTE_ARRAY') &&
    element.logical_type === undefined &&
    element.converted_type === undefined
  )
}

function isUnsignedColumn(element: SchemaElement): boolean {
  const logical = element.logical_type
  return (
    (logical?.type === 'INTEGER' && !logical.isSigned) ||
    (element.converted_type?.startsWith('UINT_') ?? false)
  )
}

// The scale of a DECIMAL stored as INT32 or INT64 whose statistics hyparquet
// leaves unscaled: it scales them for the DECIMAL converted type only, so
// this is a column with just the DECIMAL logical type.
function unscaledDecimalScale(element: SchemaElement): number | undefined {
  if (
    (element.type !== 'INT32' && element.type !== 'INT64') ||
    element.converted_type === 'DECIMAL'
  ) {
    return undefined
  }

  const logical = element.logical_type
  return logical?.type === 'DECIMAL' ? logical.scale : undefined
}

// BYTE_ARRAY columns marked as text; hyparquet decodes every BYTE_ARRAY
// statistic as UTF-8, which garbles binary such as WKB geometry.
function isTextColumn(element: SchemaElement): boolean {
  const logical = element.logical_type?.type
  return (
    logical === 'STRING' ||
    logical === 'ENUM' ||
    logical === 'JSON' ||
    element.converted_type === 'UTF8' ||
    element.converted_type === 'ENUM' ||
    element.converted_type === 'JSON'
  )
}

// The running least (direction -1) or greatest (1) value; null once any row
// group lacks one or the values cannot be compared.
function combineStat(
  current: ParquetStatValue | null | undefined,
  next: ParquetStatValue | null,
  direction: -1 | 1,
): ParquetStatValue | null {
  if (current === null || next === null) return null
  if (current === undefined) return next
  const order = compareStats(next, current)
  if (order === null) return null
  return order * direction > 0 ? next : current
}

function compareStats(a: ParquetStatValue, b: ParquetStatValue): number | null {
  if (a instanceof Date && b instanceof Date) {
    return Math.sign(a.getTime() - b.getTime())
  }

  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    return compareBytes(a, b)
  }

  const numeric = (value: ParquetStatValue) =>
    typeof value === 'number' || typeof value === 'bigint'

  if (
    (numeric(a) && numeric(b)) ||
    (typeof a === 'string' && typeof b === 'string') ||
    (typeof a === 'boolean' && typeof b === 'boolean')
  ) {
    return a < b ? -1 : a > b ? 1 : 0
  }

  return null
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length)

  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return Math.sign(difference)
  }

  return Math.sign(a.length - b.length)
}

function parseJsonContainer(value: string): unknown {
  const text = value.trim()

  if (!text.startsWith('{') && !text.startsWith('[')) {
    return undefined
  }

  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}
