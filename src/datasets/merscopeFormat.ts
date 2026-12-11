// Vizgen MERSCOPE region output, as the instrument or the Vizgen
// Postprocessing Tool (vpt) writes it: file names, and the parsers that turn
// `cell_by_gene.csv` and `cell_metadata.csv` into the columns of an
// in-memory AnnData table. Both files are dense CSVs read whole.
//
// Cell IDs (`EntityID`, `cell`) are 19-digit int64 values, above 2^53, and
// 38-digit values in the 2022 release, so they stay strings throughout.

import type { AnnDataMemoryColumn } from './annDataMemory'

// Files a manifest can relocate, with the name the instrument writes. vpt
// re-segmentation writes `<method>_cell_by_gene.csv`,
// `<method>_cell_metadata.csv`, and `<method>_micron_space.parquet` instead,
// and GEO prefixes and gzips every file, so those need a manifest. The
// transcripts are optional, like the boundaries.
export const MERSCOPE_FILE_DEFAULTS = {
  cellByGene: 'cell_by_gene.csv',
  cellMetadata: 'cell_metadata.csv',
  cellBoundaries: 'cell_boundaries.parquet',
  detectedTranscripts: 'detected_transcripts.csv',
} as const

export type MerscopeFileRole = keyof typeof MERSCOPE_FILE_DEFAULTS

// Files without a standard name: the `.vzg` is named after the run and
// region, so it is found in the folder listing or named by a manifest.
export const MERSCOPE_OPTIONAL_FILES = ['vzg'] as const

export type MerscopeOptionalFile = (typeof MERSCOPE_OPTIONAL_FILES)[number]

// Each CSV is read whole into memory, the transcripts included; the same
// limit as the Visium matrix.
export const MERSCOPE_CSV_MAX_BYTES = 300 * 1024 * 1024

// Boundaries hold one row per cell per z plane in a single row group, so the
// whole file is read to draw any of them. Larger files start with cell
// boundaries off and are read when they are turned on.
export const MERSCOPE_BOUNDARIES_AUTOLOAD_MAX_BYTES = 100 * 1024 * 1024

// A `.vzg` image pyramid is a deflated zip entry, read whole. The default
// image loads with the dataset when its entry is at most this size; larger
// ones (a large region's DAPI is over 300 MB) wait to be chosen.
export const MERSCOPE_IMAGE_AUTOLOAD_MAX_BYTES = 100 * 1024 * 1024

// Boundary columns: the cell ID, and the z plane of each row.
export const MERSCOPE_BOUNDARY_ID_COLUMN = 'EntityID'
export const MERSCOPE_BOUNDARY_PLANE_COLUMN = 'ZIndex'

// Blank barcodes are control probes, not genes.
const BLANK_COLUMN_PATTERN = /^blank-/i

// cell_metadata.csv columns that place the cell; the centre becomes
// `obsm/spatial` and none of them become colour tracks.
const POSITION_COLUMNS = new Set([
  'center_x',
  'center_y',
  'min_x',
  'min_y',
  'max_x',
  'max_y',
])
// Columns read as categories even though their values are numbers.
const CATEGORICAL_COLUMNS = new Set(['fov'])

export const MERSCOPE_TOTAL_COUNTS_COLUMN = 'total_counts'
export const MERSCOPE_BLANK_COUNT_COLUMN = 'blank_count'
export const MERSCOPE_TRANSCRIPT_COUNT_COLUMN = 'transcript_count'

// The `.vzg` (MERSCOPE Vizualizer) zip holds an image pyramid per stain and
// z plane, with the mosaic's placement.
export const MERSCOPE_VZG_IMAGE_MANIFEST = 'pictures/manifest.json'
export const MERSCOPE_VZG_TRANSFORM = 'pictures/micron_to_mosaic_pixel_transform.csv'

// The pyramid entry for a stain and plane.
export function merscopeVzgPyramidEntry(stain: string, z: number): string {
  return `pictures/pyrmosaic_${stain}_z${z}.tif`
}

// Where the mosaic sits: its top-left corner in stage micrometres and its
// pixel size.
export interface MerscopeImagePlacement {
  readonly originX: number
  readonly originY: number
  readonly micronsPerPixel: number
}

export interface MerscopeImageManifest {
  readonly placement: MerscopeImagePlacement
  readonly width: number
  readonly height: number
  // Stains in file order, each with its planes in ascending order.
  readonly stains: readonly {
    readonly stain: string
    readonly planes: readonly number[]
  }[]
}

// Parses `images/manifest.json` or the `.vzg`'s `pictures/manifest.json`.
export function parseMerscopeImageManifest(json: unknown): MerscopeImageManifest {
  const record =
    typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {}
  const micronsPerPixel = Number(record.microns_per_pixel)
  const width = Number(record.mosaic_width_pixels)
  const height = Number(record.mosaic_height_pixels)
  const bbox = Array.isArray(record.bbox_microns) ? record.bbox_microns.map(Number) : []
  const originX = bbox[0] ?? Number.NaN
  const originY = bbox[1] ?? Number.NaN

  if (
    !(micronsPerPixel > 0) ||
    !(width > 0) ||
    !(height > 0) ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    throw new MerscopeFormatError(
      'The image manifest needs microns_per_pixel, mosaic_width_pixels, mosaic_height_pixels, and bbox_microns.',
    )
  }

  const planesByStain = new Map<string, Set<number>>()
  const files = Array.isArray(record.mosaic_files) ? record.mosaic_files : []

  for (const file of files) {
    const entry =
      typeof file === 'object' && file !== null ? (file as Record<string, unknown>) : {}
    const z = Number(entry.z)

    if (
      typeof entry.stain === 'string' &&
      entry.stain.length > 0 &&
      Number.isInteger(z)
    ) {
      const planes = planesByStain.get(entry.stain) ?? new Set<number>()
      planes.add(z)
      planesByStain.set(entry.stain, planes)
    }
  }

  return {
    placement: { originX, originY, micronsPerPixel },
    width,
    height,
    stains: Array.from(planesByStain, ([stain, planes]) => ({
      stain,
      planes: Array.from(planes).sort((left, right) => left - right),
    })),
  }
}

// Parses `micron_to_mosaic_pixel_transform.csv`: a 3 × 3 affine, space
// separated, taking stage µm to mosaic pixels. Placement is its inverse.
export function parseMerscopeTransform(text: string): MerscopeImagePlacement {
  const values = text.trim().split(/\s+/).map(Number)
  const [scaleX, shearX, translateX, shearY, scaleY, translateY] = values

  if (
    values.length < 6 ||
    values.some((value) => !Number.isFinite(value)) ||
    !(scaleX !== undefined && scaleX > 0) ||
    !(scaleY !== undefined && scaleY > 0) ||
    shearX !== 0 ||
    shearY !== 0 ||
    translateX === undefined ||
    translateY === undefined
  ) {
    throw new MerscopeFormatError(
      'The micron-to-mosaic transform is not a scale and translation.',
    )
  }

  // The image is drawn with square pixels, so x and y must scale alike;
  // instruments write them equal to about 1 part in 100,000.
  if (Math.abs(scaleX - scaleY) > 1e-3 * Math.max(scaleX, scaleY)) {
    throw new MerscopeFormatError(
      `The micron-to-mosaic transform scales x by ${formatScale(scaleX)} and y by ${formatScale(scaleY)} pixels per µm. The viewer draws square pixels only, so it cannot place this image.`,
    )
  }

  return {
    originX: -translateX / scaleX,
    originY: -translateY / scaleY,
    micronsPerPixel: 2 / (scaleX + scaleY),
  }
}

function formatScale(value: number): string {
  return Number(value.toPrecision(5)).toString()
}

// The plane shown first: the middle of the planes present, the lower one of
// an even count, as for boundaries.
export function merscopeMiddlePlane(planes: readonly number[]): number | undefined {
  return planes[Math.floor((planes.length - 1) / 2)]
}

export class MerscopeFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MerscopeFormatError'
  }
}

// cell_by_gene.csv as a sparse matrix: one row per cell, one column per gene
// in header order. Blank columns are summed per cell instead.
export interface MerscopeCellByGene {
  readonly ids: readonly string[]
  readonly genes: readonly string[]
  readonly blankColumnCount: number
  readonly data: Float32Array
  readonly indices: Int32Array
  readonly indptr: Float64Array
  // Per cell: the sum of its gene counts, and of its Blank counts (null
  // without Blank columns).
  readonly totalCounts: Float64Array
  readonly blankCounts: Float64Array | null
}

export type MerscopeMetadataColumn =
  // NaN where a cell has no value.
  | { readonly name: string; readonly kind: 'numeric'; readonly values: Float64Array }
  | { readonly name: string; readonly kind: 'text'; readonly values: readonly string[] }

export interface MerscopeCellMetadata {
  readonly ids: readonly string[]
  // Every column after the ID, in file order.
  readonly columns: readonly MerscopeMetadataColumn[]
}

// The joined table, in cell_by_gene.csv row order.
export interface MerscopeTable {
  readonly ids: readonly string[]
  readonly genes: readonly string[]
  readonly data: Float32Array
  readonly indices: Int32Array
  readonly indptr: Float64Array
  // `center_x`, `center_y` per cell, in µm.
  readonly spatial: Float64Array
  readonly obs: readonly AnnDataMemoryColumn[]
  readonly blankColumnCount: number
  // Cells in one file but not the other, left out.
  readonly countsOnlyCells: number
  readonly metadataOnlyCells: number
  // Metadata columns without a value in any cell (vpt's `fov`), left out.
  readonly emptyColumns: readonly string[]
}

// Parses cell_by_gene.csv. The first column is the cell ID, whatever its
// header (`cell`, or empty in the 2022 release); counts may be written as
// `0.0`.
export function parseMerscopeCellByGene(
  text: string,
  label: string = MERSCOPE_FILE_DEFAULTS.cellByGene,
): MerscopeCellByGene {
  const { fields: header, end: headerEnd } = parseHeader(text, label)

  if (header.length < 2) {
    throw new MerscopeFormatError(`${label} has no gene columns.`)
  }

  // Per column after the ID: the gene index, or -1 for a Blank column.
  const geneByColumn = new Int32Array(header.length)
  const genes: string[] = []
  let blankColumnCount = 0

  header.forEach((name, column) => {
    if (column === 0) {
      return
    }

    if (BLANK_COLUMN_PATTERN.test(name)) {
      geneByColumn[column] = -1
      blankColumnCount += 1
      return
    }

    geneByColumn[column] = genes.length
    genes.push(name)
  })

  if (genes.length === 0) {
    throw new MerscopeFormatError(`${label} has only Blank columns.`)
  }

  const ids: string[] = []
  const data = new GrowableArray(Float32Array)
  const indices = new GrowableArray(Int32Array)
  const indptr = new GrowableArray(Float64Array)
  const totals = new GrowableArray(Float64Array)
  const blanks = new GrowableArray(Float64Array)
  indptr.push(0)

  forEachRow(text, headerEnd, header.length, label, (fields) => {
    ids.push(fields.text(0))
    let total = 0
    let blank = 0

    for (let column = 1; column < header.length; column += 1) {
      const value = fields.number(column)

      if (value === 0) {
        continue
      }

      const gene = geneByColumn[column] ?? -1

      if (gene < 0) {
        blank += value
        continue
      }

      data.push(value)
      indices.push(gene)
      total += value
    }

    indptr.push(data.length)
    totals.push(total)
    blanks.push(blank)
  })

  return {
    ids,
    genes,
    blankColumnCount,
    data: data.toArray(),
    indices: indices.toArray(),
    indptr: indptr.toArray(),
    totalCounts: totals.toArray(),
    blankCounts: blankColumnCount === 0 ? null : blanks.toArray(),
  }
}

// Parses cell_metadata.csv. The first column is the cell ID (`EntityID`, or
// empty in the 2022 release). Columns are numbers unless a value is not.
export function parseMerscopeCellMetadata(
  text: string,
  label: string = MERSCOPE_FILE_DEFAULTS.cellMetadata,
): MerscopeCellMetadata {
  const { fields: header, end: headerEnd } = parseHeader(text, label)
  const ids: string[] = []
  const numbers = header.map(() => new GrowableArray(Float64Array))
  // Columns with a value that is not a number, as text from that row on.
  const texts: (string[] | null)[] = header.map(() => null)

  forEachRow(text, headerEnd, header.length, label, (fields) => {
    ids.push(fields.text(0))

    for (let column = 1; column < header.length; column += 1) {
      const columnTexts = texts[column]

      if (columnTexts !== null && columnTexts !== undefined) {
        columnTexts.push(fields.text(column))
        continue
      }

      const value = fields.optionalNumber(column)

      if (value !== null) {
        numbers[column]?.push(value)
        continue
      }

      // The first value that is not a number: earlier rows become text.
      const previous = numbers[column]?.toArray() ?? new Float64Array(0)
      const converted = Array.from(previous, numberText)
      converted.push(fields.text(column))
      texts[column] = converted
    }
  })

  const columns: MerscopeMetadataColumn[] = []

  header.forEach((name, column) => {
    if (column === 0) {
      return
    }

    const columnTexts = texts[column]
    columns.push(
      columnTexts === null || columnTexts === undefined
        ? {
            name,
            kind: 'numeric',
            values: numbers[column]?.toArray() ?? new Float64Array(0),
          }
        : { name, kind: 'text', values: columnTexts },
    )
  })

  return { ids, columns }
}

// Joins the two tables by cell ID. Cells keep cell_by_gene.csv order; cells
// in only one file are left out and counted.
export function merscopeTable(
  counts: MerscopeCellByGene,
  metadata: MerscopeCellMetadata,
): MerscopeTable {
  const centerX = metadata.columns.find((column) => column.name === 'center_x')
  const centerY = metadata.columns.find((column) => column.name === 'center_y')

  if (centerX?.kind !== 'numeric' || centerY?.kind !== 'numeric') {
    throw new MerscopeFormatError(
      `${MERSCOPE_FILE_DEFAULTS.cellMetadata} has no numeric center_x and center_y columns.`,
    )
  }

  const metadataRows = joinRows(counts.ids, metadata.ids)
  let keptRows = 0

  for (const row of metadataRows) {
    if (row >= 0) {
      keptRows += 1
    }
  }

  if (keptRows === 0) {
    throw new MerscopeFormatError(
      `None of the ${MERSCOPE_FILE_DEFAULTS.cellByGene} cell IDs are in ${MERSCOPE_FILE_DEFAULTS.cellMetadata}.`,
    )
  }

  // Count rows of cells in both files.
  const kept = new Int32Array(keptRows)
  let keptNonZeros = 0
  let next = 0

  metadataRows.forEach((metadataRow, row) => {
    if (metadataRow >= 0) {
      kept[next] = row
      next += 1
      keptNonZeros += (counts.indptr[row + 1] ?? 0) - (counts.indptr[row] ?? 0)
    }
  })

  const allKept = keptRows === counts.ids.length
  const data = allKept ? counts.data : new Float32Array(keptNonZeros)
  const indices = allKept ? counts.indices : new Int32Array(keptNonZeros)
  const indptr = allKept ? counts.indptr : new Float64Array(keptRows + 1)
  const ids: string[] = new Array<string>(keptRows)
  const spatial = new Float64Array(keptRows * 2)
  const metadataRowByCell = new Int32Array(keptRows)
  let offset = 0

  kept.forEach((row, cell) => {
    const metadataRow = metadataRows[row] ?? -1
    ids[cell] = counts.ids[row] ?? ''
    metadataRowByCell[cell] = metadataRow
    spatial[cell * 2] = centerX.values[metadataRow] ?? Number.NaN
    spatial[cell * 2 + 1] = centerY.values[metadataRow] ?? Number.NaN

    if (!allKept) {
      const start = counts.indptr[row] ?? 0
      const end = counts.indptr[row + 1] ?? start
      data.set(counts.data.subarray(start, end), offset)
      indices.set(counts.indices.subarray(start, end), offset)
      offset += end - start
      indptr[cell + 1] = offset
    }
  })

  const obs: AnnDataMemoryColumn[] = []
  const emptyColumns: string[] = []
  const names = new Set<string>()

  for (const column of metadata.columns) {
    if (POSITION_COLUMNS.has(column.name)) {
      continue
    }

    const obsColumn = metadataObsColumn(column, metadataRowByCell)

    if (obsColumn === null) {
      emptyColumns.push(column.name)
      continue
    }

    obs.push(obsColumn)
    names.add(column.name)
  }

  const countColumn = (name: string, values: Float64Array): void => {
    if (!names.has(name)) {
      obs.push({ name, kind: 'numeric', values: pickRows(values, kept) })
    }
  }

  countColumn(MERSCOPE_TOTAL_COUNTS_COLUMN, counts.totalCounts)

  if (counts.blankCounts !== null) {
    countColumn(MERSCOPE_BLANK_COUNT_COLUMN, counts.blankCounts)
  }

  return {
    ids,
    genes: counts.genes,
    data,
    indices,
    indptr,
    spatial,
    obs,
    blankColumnCount: counts.blankColumnCount,
    countsOnlyCells: counts.ids.length - keptRows,
    metadataOnlyCells: metadata.ids.length - keptRows,
    emptyColumns,
  }
}

// The transferable buffers of a table, for a worker to hand it over.
export function merscopeTableTransferables(table: MerscopeTable): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  const add = (array: unknown) => {
    if (ArrayBuffer.isView(array) && array.buffer instanceof ArrayBuffer) {
      buffers.add(array.buffer)
    }
  }

  add(table.data)
  add(table.indices)
  add(table.indptr)
  add(table.spatial)

  for (const column of table.obs) {
    if (column.kind === 'numeric') {
      add(column.values)
    } else if (column.kind === 'categorical') {
      add(column.codes)
    }
  }

  return Array.from(buffers)
}

// For each cell_by_gene row, its cell_metadata row or -1. Both files usually
// list cells in the same order, so the IDs are compared in place first and a
// map is built only when they differ.
function joinRows(
  countIds: readonly string[],
  metadataIds: readonly string[],
): Int32Array {
  const rows = new Int32Array(countIds.length)
  let sameOrder = countIds.length === metadataIds.length

  for (let row = 0; row < countIds.length && sameOrder; row += 1) {
    sameOrder = countIds[row] === metadataIds[row]
    rows[row] = row
  }

  if (sameOrder) {
    return rows
  }

  const metadataRowById = new Map<string, number>()

  metadataIds.forEach((id, row) => {
    if (!metadataRowById.has(id)) {
      metadataRowById.set(id, row)
    }
  })
  countIds.forEach((id, row) => {
    rows[row] = metadataRowById.get(id) ?? -1
  })

  return rows
}

// One metadata column for the kept cells: numbers, or categories for `fov`
// and text columns. Null when no cell has a value.
function metadataObsColumn(
  column: MerscopeMetadataColumn,
  metadataRowByCell: Int32Array,
): AnnDataMemoryColumn | null {
  if (column.kind === 'numeric' && !CATEGORICAL_COLUMNS.has(column.name)) {
    const values = new Float64Array(metadataRowByCell.length)
    let finite = false

    metadataRowByCell.forEach((row, cell) => {
      const value = column.values[row] ?? Number.NaN
      values[cell] = value
      finite ||= Number.isFinite(value)
    })

    return finite ? { name: column.name, kind: 'numeric', values } : null
  }

  const labels = Array.from(metadataRowByCell, (row) =>
    column.kind === 'numeric'
      ? numberText(column.values[row] ?? Number.NaN)
      : (column.values[row] ?? ''),
  )
  const categories = Array.from(new Set(labels))
    .filter((label) => label.length > 0)
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))

  if (categories.length === 0) {
    return null
  }

  const codeByCategory = new Map(categories.map((category, code) => [category, code]))
  const codes = Int32Array.from(labels, (label) => codeByCategory.get(label) ?? -1)

  return { name: column.name, kind: 'categorical', codes, categories }
}

function pickRows(values: Float64Array, rows: Int32Array): Float64Array {
  return rows.length === values.length
    ? values
    : Float64Array.from(rows, (row) => values[row] ?? Number.NaN)
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) {
    return ''
  }

  return Number.isInteger(value) ? value.toFixed(0) : String(value)
}

interface RowFields {
  // The field as written, without surrounding quotes.
  text(column: number): string
  // The field as a number; empty fields are 0.
  number(column: number): number
  // The field as a number, NaN when empty, or null when it is not a number.
  optionalNumber(column: number): number | null
}

// Calls `onRow` for each data row after the header. Rows must have as many
// fields as the header; blank lines are skipped.
function forEachRow(
  text: string,
  headerEnd: number,
  columnCount: number,
  label: string,
  onRow: (fields: RowFields) => void,
): void {
  const starts = new Int32Array(columnCount)
  const ends = new Int32Array(columnCount)
  let row = 0
  const field = (column: number): string => {
    const start = starts[column] ?? 0
    const end = ends[column] ?? start

    return text.charCodeAt(start) === QUOTE
      ? quotedFieldText(text, start, end)
      : text.slice(start, end)
  }
  const fields: RowFields = {
    text: field,
    number(column) {
      const start = starts[column] ?? 0
      const end = ends[column] ?? start

      // Most fields of a dense count matrix are a single `0`.
      if (end === start || (end - start === 1 && text.charCodeAt(start) === ZERO)) {
        return 0
      }

      const value = Number(field(column))

      if (!Number.isFinite(value)) {
        throw new MerscopeFormatError(
          `${label} row ${(row + 1).toLocaleString()} has a count that is not a number (${JSON.stringify(field(column))}).`,
        )
      }

      return value
    },
    optionalNumber(column) {
      const value = field(column).trim()

      if (value.length === 0) {
        return Number.NaN
      }

      const number = Number(value)
      return Number.isNaN(number) ? null : number
    },
  }
  let position = nextLineStart(text, headerEnd)
  // The next quote at or after `position`, or the text's length: rows
  // before it are split at every comma.
  let nextQuote = -1

  while (position < text.length) {
    if (isLineBreak(text, position)) {
      position = nextLineStart(text, position)
      continue
    }

    if (nextQuote < position) {
      const quote = text.indexOf('"', position)
      nextQuote = quote < 0 ? text.length : quote
    }

    let column = 0
    let end = lineEnd(text, position)

    if (nextQuote >= end) {
      let fieldStart = position

      for (let index = position; index <= end; index += 1) {
        if (index < end && text.charCodeAt(index) !== COMMA) {
          continue
        }

        if (column < columnCount) {
          starts[column] = fieldStart
          ends[column] = index
        }

        column += 1
        fieldStart = index + 1
      }
    } else {
      // RFC 4180: a quoted field may hold commas, line breaks and "" for a
      // quote, so the record ends at the first line break outside quotes.
      let index = position

      for (;;) {
        const fieldStart = index
        let fieldEnd = -1

        if (text.charCodeAt(index) === QUOTE) {
          index = closingQuote(text, index + 1, label, row) + 1
          fieldEnd = index
        }

        while (index < text.length && text.charCodeAt(index) !== COMMA) {
          if (isLineBreak(text, index)) break
          index += 1
        }

        if (column < columnCount) {
          starts[column] = fieldStart
          ends[column] = fieldEnd < 0 ? index : fieldEnd
        }

        column += 1

        if (text.charCodeAt(index) !== COMMA) break
        index += 1
      }

      end = index
    }

    if (column !== columnCount) {
      throw new MerscopeFormatError(
        `${label} row ${(row + 1).toLocaleString()} has ${column.toLocaleString()} fields; the header has ${columnCount.toLocaleString()}.`,
      )
    }

    onRow(fields)
    row += 1
    position = nextLineStart(text, end)
  }
}

const COMMA = 0x2c
const QUOTE = 0x22
const ZERO = 0x30
const CARRIAGE_RETURN = 0x0d
const LINE_FEED = 0x0a
const SPACE = 0x20
const BYTE_ORDER_MARK = 0xfeff

// The index of the line's `\r` or `\n`, or the end of the text.
function lineEnd(text: string, start: number): number {
  const newline = text.indexOf('\n', start)
  const end = newline < 0 ? text.length : newline

  return end > start && text.charCodeAt(end - 1) === CARRIAGE_RETURN ? end - 1 : end
}

// A `\n`, or the `\r` of a `\r\n`.
function isLineBreak(text: string, index: number): boolean {
  const code = text.charCodeAt(index)

  return (
    code === LINE_FEED ||
    (code === CARRIAGE_RETURN && text.charCodeAt(index + 1) === LINE_FEED)
  )
}

// The index of the quote closing a quoted field whose text starts at
// `from`, past any "" pairs.
function closingQuote(text: string, from: number, label: string, row: number): number {
  let index = from

  for (;;) {
    const quote = text.indexOf('"', index)

    if (quote < 0) {
      throw new MerscopeFormatError(
        `${label} ${row < 0 ? 'header' : `row ${(row + 1).toLocaleString()}`} has a quoted field with no closing quote.`,
      )
    }

    if (text.charCodeAt(quote + 1) !== QUOTE) {
      return quote
    }

    index = quote + 2
  }
}

// A quoted field's text, `start` at its opening quote and `end` just past
// its closing one.
function quotedFieldText(text: string, start: number, end: number): string {
  const inner = text.slice(start + 1, Math.max(start + 1, end - 1))

  return inner.includes('""') ? inner.replaceAll('""', '"') : inner
}

function nextLineStart(text: string, end: number): number {
  let position = end

  if (text.charCodeAt(position) === CARRIAGE_RETURN) {
    position += 1
  }

  return text.charCodeAt(position) === LINE_FEED ? position + 1 : position
}

// The header's names, trimmed, and where its record ends.
function parseHeader(
  text: string,
  label: string,
): { readonly fields: string[]; readonly end: number } {
  const fields: string[] = []
  let index = text.charCodeAt(0) === BYTE_ORDER_MARK ? 1 : 0

  for (;;) {
    while (text.charCodeAt(index) === SPACE) index += 1
    const start = index
    let quotedEnd = -1

    if (text.charCodeAt(index) === QUOTE) {
      index = closingQuote(text, index + 1, label, -1) + 1
      quotedEnd = index
    }

    while (index < text.length) {
      const code = text.charCodeAt(index)
      if (code === COMMA || isLineBreak(text, index)) break
      index += 1
    }

    fields.push(
      quotedEnd < 0
        ? text.slice(start, index).trim()
        : quotedFieldText(text, start, quotedEnd),
    )

    if (text.charCodeAt(index) !== COMMA) {
      return { fields, end: index }
    }

    index += 1
  }
}

type TypedArrayConstructor<T> = {
  new (length: number): T
}

// A typed array that doubles as it fills.
class GrowableArray<T extends Float32Array | Float64Array | Int32Array> {
  private buffer: T
  private size = 0

  constructor(private readonly ArrayType: TypedArrayConstructor<T>) {
    this.buffer = new ArrayType(1024)
  }

  get length(): number {
    return this.size
  }

  push(value: number): void {
    if (this.size === this.buffer.length) {
      const next = new this.ArrayType(this.buffer.length * 2)
      next.set(this.buffer)
      this.buffer = next
    }

    this.buffer[this.size] = value
    this.size += 1
  }

  toArray(): T {
    return this.buffer.slice(0, this.size) as T
  }
}
