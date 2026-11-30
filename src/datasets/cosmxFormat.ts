// NanoString / Bruker CosMx flat files, as AtoMx SIP exports a slide: builders
// that turn streamed CSV rows (src/data/csvRowStream.ts)
// into the columns of an in-memory AnnData table and cell outlines. Both the
// legacy export (2022 public releases) and the AtoMx 1.3+ one are read; see
// docs/plan/phases/32-cosmx.md.
//
// A cell is identified by its FOV and its `cell_ID` within the FOV. Global
// pixel coordinates have y pointing up, so they are drawn with y negated, in
// micrometres when the pixel size is known.

import type { CsvFields } from '../data/csvRowStream'
import { isMissing } from '../data/csvRowStream'
import type { AnnDataMemoryColumn } from './annDataMemory'
import { SpatialDataShapesBuilder, type SpatialDataShapes } from './spatialDataShapes'

export const COSMX_TOTAL_COUNTS_COLUMN = 'total_counts'
export const COSMX_NEGATIVE_PROBE_COUNT_COLUMN = 'nCount_negprobes'
export const COSMX_SYSTEM_CONTROL_COUNT_COLUMN = 'nCount_falsecode'
const RNA_COUNT_COLUMN = 'nCount_RNA'
const AREA_COLUMN = 'Area'
const AREA_UM2_COLUMN = 'Area.um2'

const FOV_COLUMN = /^fov$/i
const CELL_ID_COLUMNS = ['cell_ID', 'cellID']
// Study-wide cell names in the 1.3+ export: `c_<slide>_<fov>_<cell_ID>`.
const CELL_NAME_COLUMNS = ['cell', 'cell_id']
const CENTER_X_COLUMN = 'CenterX_global_px'
const CENTER_Y_COLUMN = 'CenterY_global_px'
// Metadata columns that place or name the cell: none become tracks.
const NOT_TRACK_COLUMNS = new Set([
  ...CELL_ID_COLUMNS,
  ...CELL_NAME_COLUMNS,
  'CenterX_local_px',
  'CenterY_local_px',
  CENTER_X_COLUMN,
  CENTER_Y_COLUMN,
])
// Control codes: probes that match no transcript, and codes with no probe.
const NEGATIVE_PROBE_COLUMN = /^(negprb|negative)\d*$/i
const SYSTEM_CONTROL_COLUMN = /^(systemcontrol|falsecode)\d*$/i

export class CosmxFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CosmxFormatError'
  }
}

// One number per cell from its FOV and per-FOV ID; both are whole numbers.
export function cosmxCellKey(fov: number, cellId: number): number {
  return fov * CELL_KEY_FOV_STRIDE + cellId
}

const CELL_KEY_FOV_STRIDE = 2 ** 24

function cellKeyFromFields(
  fields: CsvFields,
  fovColumn: number,
  cellColumn: number,
  label: string,
  row: number,
): number {
  const fov = fields.number(fovColumn)
  const cellId = fields.number(cellColumn)

  if (
    !Number.isInteger(fov) ||
    !Number.isInteger(cellId) ||
    fov < 0 ||
    cellId < 0 ||
    cellId >= CELL_KEY_FOV_STRIDE ||
    fov >= 2 ** 28
  ) {
    throw new CosmxFormatError(
      `${label} row ${(row + 1).toLocaleString()} has FOV ${fields.text(fovColumn)} and cell ${fields.text(cellColumn)}; both should be whole numbers.`,
    )
  }

  return cosmxCellKey(fov, cellId)
}

function requiredColumn(
  names: readonly string[],
  accepted: readonly string[] | RegExp,
  label: string,
  description: string,
): number {
  const column = names.findIndex((name) =>
    accepted instanceof RegExp ? accepted.test(name) : accepted.includes(name),
  )

  if (column < 0) {
    throw new CosmxFormatError(`${label} has no ${description} column.`)
  }

  return column
}

// The micrometres per pixel the coordinates are scaled by, and where it came
// from. Unknown means 1: pixels are drawn as micrometres.
export interface CosmxPixelSize {
  readonly micronsPerPixel: number
  readonly source: 'manifest' | 'fov-positions' | 'unknown'
}

// The count matrix as a sparse matrix, one row per cell in file order (the
// `cell_ID` 0 rows, each FOV's unassigned transcripts, are left out).
export interface CosmxExprMat {
  readonly keys: Float64Array
  readonly genes: readonly string[]
  readonly data: Float32Array
  readonly indices: Int32Array
  readonly indptr: Float64Array
  readonly totalCounts: Float64Array
  // Sums of the control columns per cell; null without such columns.
  readonly negativeProbeCounts: Float64Array | null
  readonly systemControlCounts: Float64Array | null
  readonly negativeProbeColumns: number
  readonly systemControlColumns: number
  // Whether every target value is a whole number: counts, not a protein
  // run's mean intensities.
  readonly integerCounts: boolean
}

export class CosmxExprMatBuilder {
  private fovColumn = -1
  private cellColumn = -1
  // Per column: the gene index, -1 a negative probe, -2 a system control, -3
  // not a value (the FOV, ID and name columns).
  private columnKinds = new Int32Array(0)
  private readonly genes: string[] = []
  private negativeProbeColumns = 0
  private systemControlColumns = 0
  private readonly keys = new GrowableArray(Float64Array)
  private readonly data = new GrowableArray(Float32Array)
  private readonly indices = new GrowableArray(Int32Array)
  private readonly indptr = new GrowableArray(Float64Array)
  private readonly totals = new GrowableArray(Float64Array)
  private readonly negatives = new GrowableArray(Float64Array)
  private readonly systemControls = new GrowableArray(Float64Array)
  private integerCounts = true

  constructor(private readonly label: string) {
    this.indptr.push(0)
  }

  header(names: readonly string[]): void {
    this.fovColumn = requiredColumn(names, FOV_COLUMN, this.label, 'fov')
    this.cellColumn = requiredColumn(names, CELL_ID_COLUMNS, this.label, 'cell_ID')
    this.columnKinds = new Int32Array(names.length)

    names.forEach((name, column) => {
      if (
        column === this.fovColumn ||
        column === this.cellColumn ||
        CELL_NAME_COLUMNS.includes(name)
      ) {
        this.columnKinds[column] = -3
      } else if (NEGATIVE_PROBE_COLUMN.test(name)) {
        this.columnKinds[column] = -1
        this.negativeProbeColumns += 1
      } else if (SYSTEM_CONTROL_COLUMN.test(name)) {
        this.columnKinds[column] = -2
        this.systemControlColumns += 1
      } else {
        this.columnKinds[column] = this.genes.length
        this.genes.push(name)
      }
    })

    if (this.genes.length === 0) {
      throw new CosmxFormatError(`${this.label} has no target columns.`)
    }
  }

  row(fields: CsvFields, row: number): void {
    const key = cellKeyFromFields(
      fields,
      this.fovColumn,
      this.cellColumn,
      this.label,
      row,
    )

    if (key % CELL_KEY_FOV_STRIDE === 0) {
      return
    }

    const kinds = this.columnKinds
    let total = 0
    let negative = 0
    let systemControl = 0

    for (let column = 0; column < kinds.length; column += 1) {
      const kind = kinds[column] ?? -3

      if (kind === -3) {
        continue
      }

      const value = fields.number(column)

      if (value === 0) {
        continue
      }

      if (kind === -1) {
        negative += value
      } else if (kind === -2) {
        systemControl += value
      } else {
        this.data.push(value)
        this.indices.push(kind)
        total += value

        if (this.integerCounts && !Number.isInteger(value)) {
          this.integerCounts = false
        }
      }
    }

    this.keys.push(key)
    this.indptr.push(this.data.length)
    this.totals.push(total)
    this.negatives.push(negative)
    this.systemControls.push(systemControl)
  }

  build(): CosmxExprMat {
    return {
      keys: this.keys.toArray(),
      genes: this.genes,
      data: this.data.toArray(),
      indices: this.indices.toArray(),
      indptr: this.indptr.toArray(),
      totalCounts: this.totals.toArray(),
      negativeProbeCounts:
        this.negativeProbeColumns === 0 ? null : this.negatives.toArray(),
      systemControlCounts:
        this.systemControlColumns === 0 ? null : this.systemControls.toArray(),
      negativeProbeColumns: this.negativeProbeColumns,
      systemControlColumns: this.systemControlColumns,
      integerCounts: this.integerCounts,
    }
  }
}

export type CosmxMetadataColumn =
  // NaN where a cell has no value.
  | { readonly name: string; readonly kind: 'numeric'; readonly values: Float64Array }
  // '' where a cell has no value.
  | { readonly name: string; readonly kind: 'text'; readonly values: readonly string[] }

export interface CosmxMetadata {
  readonly keys: Float64Array
  // Every column but the FOV and cell_ID, in file order.
  readonly columns: readonly CosmxMetadataColumn[]
  readonly fovs: Int32Array
}

// The metadata's columns: numbers unless a value is not one, then text.
export class CosmxMetadataBuilder {
  private fovColumn = -1
  private cellColumn = -1
  private names: readonly string[] = []
  private numbers: GrowableArray<Float64Array>[] = []
  // Columns with a value that is not a number, as text from that row on.
  private texts: (string[] | null)[] = []
  private readonly keys = new GrowableArray(Float64Array)
  private readonly fovs = new GrowableArray(Int32Array)

  constructor(private readonly label: string) {}

  header(names: readonly string[]): void {
    this.fovColumn = requiredColumn(names, FOV_COLUMN, this.label, 'fov')
    this.cellColumn = requiredColumn(names, CELL_ID_COLUMNS, this.label, 'cell_ID')
    this.names = names
    this.numbers = names.map(() => new GrowableArray(Float64Array))
    this.texts = names.map(() => null)
  }

  row(fields: CsvFields, row: number): void {
    const key = cellKeyFromFields(
      fields,
      this.fovColumn,
      this.cellColumn,
      this.label,
      row,
    )

    if (key % CELL_KEY_FOV_STRIDE === 0) {
      return
    }

    this.keys.push(key)
    this.fovs.push(Math.floor(key / CELL_KEY_FOV_STRIDE))

    for (let column = 0; column < this.names.length; column += 1) {
      if (column === this.fovColumn || column === this.cellColumn) {
        continue
      }

      const columnTexts = this.texts[column]

      if (columnTexts !== null && columnTexts !== undefined) {
        columnTexts.push(textValue(fields.text(column)))
        continue
      }

      const value = fields.optionalNumber(column)

      if (value !== null) {
        this.numbers[column]?.push(value)
        continue
      }

      // The first value that is not a number: earlier rows become text.
      const previous = this.numbers[column]?.toArray() ?? new Float64Array(0)
      const converted = Array.from(previous, numberText)
      converted.push(textValue(fields.text(column)))
      this.texts[column] = converted
    }
  }

  build(): CosmxMetadata {
    const columns: CosmxMetadataColumn[] = []

    this.names.forEach((name, column) => {
      if (column === this.fovColumn || column === this.cellColumn) {
        return
      }

      const columnTexts = this.texts[column]
      columns.push(
        columnTexts === null || columnTexts === undefined
          ? {
              name,
              kind: 'numeric',
              values: this.numbers[column]?.toArray() ?? new Float64Array(0),
            }
          : { name, kind: 'text', values: columnTexts },
      )
    })

    return { keys: this.keys.toArray(), columns, fovs: this.fovs.toArray() }
  }
}

// The pixel size from the FOV positions: AtoMx 1.3+ writes each FOV's place
// in millimetres beside pixels, and the slope of one against the other is
// the pixel size. Null for the legacy file, which has pixels only, or when
// the two do not agree.
export class CosmxFovPositionsBuilder {
  private pxColumns: readonly [number, number] = [-1, -1]
  private mmColumns: readonly [number, number] = [-1, -1]
  private readonly px: number[][] = [[], []]
  private readonly mm: number[][] = [[], []]
  fovCount = 0

  header(names: readonly string[]): void {
    const column = (name: string) => names.indexOf(name)
    this.pxColumns = [column('x_global_px'), column('y_global_px')]
    this.mmColumns = [column('x_global_mm'), column('y_global_mm')]
  }

  row(fields: CsvFields): void {
    this.fovCount += 1

    for (const axis of [0, 1] as const) {
      const pxColumn = this.pxColumns[axis]
      const mmColumn = this.mmColumns[axis]

      if (pxColumn < 0 || mmColumn < 0) {
        continue
      }

      const px = fields.optionalNumber(pxColumn)
      const mm = fields.optionalNumber(mmColumn)

      if (px !== null && mm !== null && Number.isFinite(px) && Number.isFinite(mm)) {
        this.px[axis]?.push(px)
        this.mm[axis]?.push(mm)
      }
    }
  }

  micronsPerPixel(): number | null {
    let crossed = 0
    let squared = 0
    const centred: { px: number[]; mm: number[]; mmMean: number }[] = []

    for (const axis of [0, 1] as const) {
      const px = this.px[axis] ?? []
      const mm = this.mm[axis] ?? []

      if (px.length === 0) {
        continue
      }

      const pxMean = mean(px)
      const mmMean = mean(mm)
      const pxCentred = px.map((value) => value - pxMean)
      centred.push({ px: pxCentred, mm, mmMean })
      pxCentred.forEach((value, index) => {
        crossed += value * ((mm[index] ?? 0) - mmMean)
        squared += value * value
      })
    }

    if (!(squared > 0)) {
      return null
    }

    const millimetresPerPixel = crossed / squared

    if (!(millimetresPerPixel > 0) || !Number.isFinite(millimetresPerPixel)) {
      return null
    }

    // Pixels are written rounded, so positions agree to about a pixel; a
    // miss of a micrometre means the columns are not one scale.
    for (const { px, mm, mmMean } of centred) {
      for (let index = 0; index < px.length; index += 1) {
        const fitted = mmMean + (px[index] ?? 0) * millimetresPerPixel

        if (Math.abs(fitted - (mm[index] ?? 0)) > 0.001) {
          return null
        }
      }
    }

    return millimetresPerPixel * 1000
  }
}

function mean(values: readonly number[]): number {
  let sum = 0

  for (const value of values) {
    sum += value
  }

  return sum / values.length
}

// Cell outlines from the polygons file: one vertex per row, a cell's rows
// together. Each outline is named by its cell key (cosmxCellKey), scaled to
// micrometres with y negated.
export class CosmxPolygonsBuilder {
  private fovColumn = -1
  private cellColumn = -1
  private xColumn = -1
  private yColumn = -1
  private readonly shapes = new SpatialDataShapesBuilder()
  private currentKey = -1
  private ring: number[] = []
  vertexCount = 0

  constructor(
    private readonly label: string,
    private readonly micronsPerPixel: number,
  ) {}

  header(names: readonly string[]): void {
    this.fovColumn = requiredColumn(names, FOV_COLUMN, this.label, 'fov')
    this.cellColumn = requiredColumn(names, CELL_ID_COLUMNS, this.label, 'cellID')
    this.xColumn = requiredColumn(names, ['x_global_px'], this.label, 'x_global_px')
    this.yColumn = requiredColumn(names, ['y_global_px'], this.label, 'y_global_px')
  }

  row(fields: CsvFields, row: number): void {
    const key = cellKeyFromFields(
      fields,
      this.fovColumn,
      this.cellColumn,
      this.label,
      row,
    )

    if (key !== this.currentKey) {
      this.flush()
      this.currentKey = key
    }

    const scale = this.micronsPerPixel
    this.ring.push(
      fields.number(this.xColumn) * scale,
      -fields.number(this.yColumn) * scale,
    )
    this.vertexCount += 1
  }

  build(): SpatialDataShapes {
    this.flush()
    return this.shapes.build()
  }

  private flush(): void {
    if (this.currentKey >= 0 && this.ring.length > 0) {
      this.shapes.addPolygon(String(this.currentKey), this.ring)
    }

    this.ring = []
  }
}

// The joined table, in count-matrix row order.
export interface CosmxTable {
  readonly ids: readonly string[]
  readonly keys: Float64Array
  readonly genes: readonly string[]
  readonly data: Float32Array
  readonly indices: Int32Array
  readonly indptr: Float64Array
  // x, -y per cell, in micrometres (pixels when the size is unknown).
  readonly spatial: Float64Array
  readonly obs: readonly AnnDataMemoryColumn[]
  // Per cell, for the overview: transcripts (null for a protein run) and
  // area in square micrometres.
  readonly transcriptCounts: Float64Array | null
  readonly cellAreas: Float64Array | null
  readonly pixelSize: CosmxPixelSize
  readonly fovCount: number
  readonly negativeProbeColumns: number
  readonly systemControlColumns: number
  // Cells in one file but not the other, left out.
  readonly countsOnlyCells: number
  readonly metadataOnlyCells: number
  // Metadata columns without a value in any cell, left out.
  readonly emptyColumns: readonly string[]
}

// Joins the two tables by cell. Cells keep the count matrix's order; cells in
// only one file are left out and counted.
export function cosmxTable(
  counts: CosmxExprMat,
  metadata: CosmxMetadata,
  pixelSize: CosmxPixelSize,
  metadataLabel: string,
): CosmxTable {
  const centerX = metadata.columns.find((column) => column.name === CENTER_X_COLUMN)
  const centerY = metadata.columns.find((column) => column.name === CENTER_Y_COLUMN)

  if (centerX?.kind !== 'numeric' || centerY?.kind !== 'numeric') {
    throw new CosmxFormatError(
      `${metadataLabel} has no numeric ${CENTER_X_COLUMN} and ${CENTER_Y_COLUMN} columns.`,
    )
  }

  const metadataRows = joinRows(counts.keys, metadata.keys)
  const kept: number[] = []
  let keptNonZeros = 0

  metadataRows.forEach((metadataRow, row) => {
    if (metadataRow >= 0) {
      kept.push(row)
      keptNonZeros += (counts.indptr[row + 1] ?? 0) - (counts.indptr[row] ?? 0)
    }
  })

  if (kept.length === 0) {
    throw new CosmxFormatError(
      `None of the count matrix's cells are in ${metadataLabel}; the files may come from different runs.`,
    )
  }

  const keptRows = Int32Array.from(kept)
  const allKept = keptRows.length === counts.keys.length
  const data = allKept ? counts.data : new Float32Array(keptNonZeros)
  const indices = allKept ? counts.indices : new Int32Array(keptNonZeros)
  const indptr = allKept ? counts.indptr : new Float64Array(keptRows.length + 1)
  const keys = new Float64Array(keptRows.length)
  const spatial = new Float64Array(keptRows.length * 2)
  const metadataRowByCell = new Int32Array(keptRows.length)
  const scale = pixelSize.micronsPerPixel
  let offset = 0

  keptRows.forEach((row, cell) => {
    const metadataRow = metadataRows[row] ?? -1
    keys[cell] = counts.keys[row] ?? 0
    metadataRowByCell[cell] = metadataRow
    spatial[cell * 2] = (centerX.values[metadataRow] ?? Number.NaN) * scale
    spatial[cell * 2 + 1] = -(centerY.values[metadataRow] ?? Number.NaN) * scale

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
    if (NOT_TRACK_COLUMNS.has(column.name)) {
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

  const fovColumn = fovObsColumn(metadata.fovs, metadataRowByCell)

  if (!names.has(fovColumn.name)) {
    obs.unshift(fovColumn)
    names.add(fovColumn.name)
  }

  const countColumn = (name: string, values: Float64Array | null): void => {
    if (values !== null && !names.has(name)) {
      obs.push({ name, kind: 'numeric', values: pickRows(values, keptRows) })
      names.add(name)
    }
  }

  countColumn(COSMX_TOTAL_COUNTS_COLUMN, counts.totalCounts)
  countColumn(COSMX_NEGATIVE_PROBE_COUNT_COLUMN, counts.negativeProbeCounts)
  countColumn(COSMX_SYSTEM_CONTROL_COUNT_COLUMN, counts.systemControlCounts)

  const numericObs = (name: string): Float64Array | null => {
    const column = obs.find((entry) => entry.name === name)
    // Every numeric column here was built as a Float64Array.
    return column?.kind === 'numeric' && column.values instanceof Float64Array
      ? column.values
      : null
  }
  const rnaCounts = numericObs(RNA_COUNT_COLUMN)
  const transcriptCounts =
    rnaCounts ?? (counts.integerCounts ? pickRows(counts.totalCounts, keptRows) : null)
  const areaUm2 = numericObs(AREA_UM2_COLUMN)
  const areaPx = numericObs(AREA_COLUMN)
  const cellAreas =
    areaUm2 ?? (areaPx === null ? null : areaPx.map((area) => area * scale * scale))

  return {
    ids: cellNames(metadata, metadataRowByCell, keys),
    keys,
    genes: counts.genes,
    data,
    indices,
    indptr,
    spatial,
    obs,
    transcriptCounts,
    cellAreas,
    pixelSize,
    fovCount: new Set(metadata.fovs).size,
    negativeProbeColumns: counts.negativeProbeColumns,
    systemControlColumns: counts.systemControlColumns,
    countsOnlyCells: counts.keys.length - keptRows.length,
    metadataOnlyCells: metadata.keys.length - keptRows.length,
    emptyColumns,
  }
}

// The transferable buffers of a table, for a worker to hand it over.
export function cosmxTableTransferables(table: CosmxTable): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  const add = (array: unknown) => {
    if (ArrayBuffer.isView(array) && array.buffer instanceof ArrayBuffer) {
      buffers.add(array.buffer)
    }
  }

  add(table.keys)
  add(table.data)
  add(table.indices)
  add(table.indptr)
  add(table.spatial)
  add(table.transcriptCounts)
  add(table.cellAreas)

  for (const column of table.obs) {
    if (column.kind === 'numeric') {
      add(column.values)
    } else if (column.kind === 'categorical') {
      add(column.codes)
    }
  }

  return Array.from(buffers)
}

// The metadata's `cell` or `cell_id` when it names every cell distinctly,
// else `<cell_ID>_<fov>` as Seurat and spatialdata-io name legacy cells.
function cellNames(
  metadata: CosmxMetadata,
  metadataRowByCell: Int32Array,
  keys: Float64Array,
): string[] {
  for (const name of CELL_NAME_COLUMNS) {
    const column = metadata.columns.find((entry) => entry.name === name)

    if (column?.kind !== 'text') {
      continue
    }

    const names = Array.from(metadataRowByCell, (row) => column.values[row] ?? '')

    if (
      names.every((value) => value.length > 0) &&
      new Set(names).size === names.length
    ) {
      return names
    }
  }

  return Array.from(keys, (key) => {
    const fov = Math.floor(key / CELL_KEY_FOV_STRIDE)
    return `${key - fov * CELL_KEY_FOV_STRIDE}_${fov}`
  })
}

// For each count-matrix row, its metadata row or -1. Both files usually list
// cells in the same order, so the keys are compared in place first and a map
// is built only when they differ.
function joinRows(countKeys: Float64Array, metadataKeys: Float64Array): Int32Array {
  const rows = new Int32Array(countKeys.length)
  let sameOrder = countKeys.length === metadataKeys.length

  for (let row = 0; row < countKeys.length && sameOrder; row += 1) {
    sameOrder = countKeys[row] === metadataKeys[row]
    rows[row] = row
  }

  if (sameOrder) {
    return rows
  }

  const metadataRowByKey = new Map<number, number>()

  metadataKeys.forEach((key, row) => {
    if (!metadataRowByKey.has(key)) {
      metadataRowByKey.set(key, row)
    }
  })
  countKeys.forEach((key, row) => {
    rows[row] = metadataRowByKey.get(key) ?? -1
  })

  return rows
}

// The FOV of each cell as a category, in numeric order.
function fovObsColumn(
  fovs: Int32Array,
  metadataRowByCell: Int32Array,
): AnnDataMemoryColumn {
  const categories = Array.from(new Set(fovs))
    .sort((left, right) => left - right)
    .map(String)
  const codeByCategory = new Map(categories.map((category, code) => [category, code]))
  const codes = Int32Array.from(
    metadataRowByCell,
    (row) => codeByCategory.get(String(fovs[row] ?? '')) ?? -1,
  )

  return { name: 'fov', kind: 'categorical', codes, categories }
}

// One metadata column for the kept cells: numbers, or categories for text.
// Null when no cell has a value.
function metadataObsColumn(
  column: CosmxMetadataColumn,
  metadataRowByCell: Int32Array,
): AnnDataMemoryColumn | null {
  if (column.kind === 'numeric') {
    const values = new Float64Array(metadataRowByCell.length)
    let finite = false

    metadataRowByCell.forEach((row, cell) => {
      const value = column.values[row] ?? Number.NaN
      values[cell] = value
      finite ||= Number.isFinite(value)
    })

    return finite ? { name: column.name, kind: 'numeric', values } : null
  }

  const labels = Array.from(metadataRowByCell, (row) => column.values[row] ?? '')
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

function textValue(written: string): string {
  const trimmed = written.trim()
  return isMissing(trimmed) ? '' : trimmed
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) {
    return ''
  }

  return Number.isInteger(value) ? value.toFixed(0) : String(value)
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
