import { asyncBufferFromUrl, parquetMetadataAsync, parquetSchema } from 'hyparquet'
import type { AsyncBuffer, Compressors, FileMetaData } from 'hyparquet'
import { retryingFetch } from '../data/fetchRetry'
import { readParquetColumns } from '../data/parquetColumns'
import { rangeReadsWithoutHttpCache } from '../data/rangeFetch'
import { throwIfAborted } from '../utils/abort'
import type { Affine2D } from './spatialDataTransforms'

// A SpatialData points element (transcripts) is a Dask dataframe written as
// Parquet under points/<name>/points.parquet, one file per partition. Only
// what spatialdata defines is read: the coordinate columns its PointsModel
// names after the element's axes (x, y and, in 3D, z), and the feature and
// instance columns its `spatialdata_attrs` name (`feature_key`,
// `instance_key`). Other columns, such as a quality score, have no defined
// name and are left out. The points are read whole, so an element is read
// only up to a row limit, and kept as columns sorted into a grid for reads by
// box (spatialDataPointsQuery.ts).

export interface SpatialDataPointsLayout {
  readonly x: string
  readonly y: string
  readonly z?: string
  readonly featureKey?: string
  readonly instanceKey?: string
}

// One Parquet file of the element. `file` holds its bytes when they are not
// fetched from `url`, as for a zipped store.
export interface SpatialDataPointsPart {
  readonly url: string
  readonly byteLength?: number
  readonly file?: AsyncBuffer
}

// Points of grid cell k (row-major over the cells) are the indexes
// starts[k] up to starts[k + 1]. Cells are `cellSize` squares counted from
// the origin, so cell (col0, row0) starts at (col0 * cellSize, row0 *
// cellSize).
export interface SpatialDataPointsGrid {
  readonly cellSize: number
  readonly col0: number
  readonly row0: number
  readonly columnCount: number
  readonly rowCount: number
  readonly starts: Uint32Array
}

// The element's points as columns, in grid order. x and y are in µm, through
// the element's transformation; z is as stored, since a planar transformation
// leaves it alone.
export interface SpatialDataPoints {
  readonly count: number
  readonly x: Float32Array
  readonly y: Float32Array
  readonly z?: Float32Array
  // Each point's row in the element's table, the parts one after another.
  readonly tableRows: Uint32Array
  // Index into featureNames; every point is feature 0, named after the
  // element, when it declares no feature_key.
  readonly features: Uint32Array
  readonly featureNames: readonly string[]
  // Index into instanceNames, or -1 where the instance is missing; left out
  // when the element declares no instance_key.
  readonly instances?: Int32Array
  readonly instanceNames?: readonly string[]
  readonly grid: SpatialDataPointsGrid
  // Rows left out because x or y is missing.
  readonly skippedRows: number
}

export interface ReadSpatialDataPointsOptions {
  // The element, as `points/<name>`, for messages.
  readonly label: string
  readonly parts: readonly SpatialDataPointsPart[]
  readonly layout: SpatialDataPointsLayout
  // Element coordinates to µm.
  readonly affine: Affine2D
  readonly rowLimit: number
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  readonly compressors?: Compressors
}

export type SpatialDataPointsReader = (
  options: ReadSpatialDataPointsOptions,
) => Promise<SpatialDataPoints>

// Points read whole: about 24 bytes each once read, 120 MB at the limit.
export const SPATIALDATA_POINTS_ROW_LIMIT = 5_000_000

export class SpatialDataPointsLimitError extends Error {
  constructor(label: string, rows: number, complete: boolean, limit: number) {
    super(
      `${label} has ${complete ? '' : 'more than '}${rows.toLocaleString()} points. Points are read whole, up to ${limit.toLocaleString()}, so these are not shown.`,
    )
    this.name = 'SpatialDataPointsLimitError'
  }
}

// About this many grid cells along the longer side of the points' extent.
const GRID_CELLS_PER_SIDE = 128
// Footers read at once. Chromium sends six requests at a time to a host.
const FOOTER_CONCURRENCY = 6
const MISSING_FEATURE = '(missing)'

// The columns an element's attributes name. Axes are listed in `axes`, as
// names (spatialdata's points format) or as objects with a name; without the
// list spatialdata's default x and y are read.
export function spatialDataPointsLayout(
  attrs: Readonly<Record<string, unknown>>,
  label: string,
): SpatialDataPointsLayout {
  const axes = Array.isArray(attrs.axes)
    ? attrs.axes.flatMap((axis: unknown) => {
        const name = typeof axis === 'string' ? axis : recordOrNull(axis)?.name
        return typeof name === 'string' ? [name] : []
      })
    : ['x', 'y']

  if (!axes.includes('x') || !axes.includes('y')) {
    throw new Error(
      `${label} has axes ${axes.join(', ') || 'none'}; points need x and y.`,
    )
  }

  const spatialDataAttrs = recordOrNull(attrs.spatialdata_attrs) ?? {}
  const featureKey = spatialDataAttrs.feature_key
  const instanceKey = spatialDataAttrs.instance_key

  return {
    x: 'x',
    y: 'y',
    ...(axes.includes('z') ? { z: 'z' } : {}),
    ...(typeof featureKey === 'string' && featureKey.length > 0 ? { featureKey } : {}),
    ...(typeof instanceKey === 'string' && instanceKey.length > 0 ? { instanceKey } : {}),
  }
}

export const readSpatialDataPoints: SpatialDataPointsReader = async (options) => {
  const { layout, label, signal } = options
  const footers = await readFooters(options)
  const total = footers.reduce((sum, footer) => sum + footer.rows, 0)
  const first = footers[0]

  if (first === undefined) {
    throw new Error(`${label} has no Parquet files.`)
  }

  const fileColumns = new Set(
    parquetSchema(first.metadata).children.map((child) => child.element.name),
  )
  const columns = [layout.x, layout.y, layout.z, layout.featureKey, layout.instanceKey]
    .filter((column): column is string => column !== undefined)
    .filter((column, index, all) => all.indexOf(column) === index)
  const missing = columns.filter((column) => !fileColumns.has(column))

  if (missing.length > 0) {
    throw new Error(
      `${label} has no column ${missing.join(', ')} in its Parquet files, though its metadata names ${
        missing.length === 1 ? 'it' : 'them'
      }.`,
    )
  }

  const x = new Float32Array(total)
  const y = new Float32Array(total)
  const z = layout.z === undefined ? undefined : new Float32Array(total)
  const tableRows = new Uint32Array(total)
  const features = new Uint32Array(total)
  const instances = layout.instanceKey === undefined ? undefined : new Int32Array(total)
  const featureCodes = new Map<unknown, number>()
  const featureNames: string[] = []
  const instanceCodes = new Map<unknown, number>()
  const instanceNames: string[] = []
  const { a, b, c, d, e, f } = options.affine
  const compressors = options.compressors ?? (await loadDefaultCompressors())
  let kept = 0
  let row = 0

  if (layout.featureKey === undefined) {
    featureNames.push(label.replace(/^points\//, ''))
  }

  for (const footer of footers) {
    throwIfAborted(signal)
    const values = await readParquetColumns({
      file: footer.file,
      metadata: footer.metadata,
      columns,
      compressors,
    })
    throwIfAborted(signal)
    const xs = values[layout.x] ?? []
    const ys = values[layout.y] ?? []
    const zs = layout.z === undefined ? undefined : values[layout.z]
    const featureValues =
      layout.featureKey === undefined ? undefined : values[layout.featureKey]
    const instanceValues =
      layout.instanceKey === undefined ? undefined : values[layout.instanceKey]

    for (let index = 0; index < footer.rows; index += 1, row += 1) {
      const px = numberOf(xs[index])
      const py = numberOf(ys[index])

      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        continue
      }

      x[kept] = a * px + b * py + c
      y[kept] = d * px + e * py + f
      tableRows[kept] = row

      if (z !== undefined && zs !== undefined) {
        z[kept] = numberOf(zs[index])
      }

      if (featureValues !== undefined) {
        const value = featureValues[index] ?? null
        let code = featureCodes.get(value)

        if (code === undefined) {
          code = featureNames.length
          featureCodes.set(value, code)
          featureNames.push(value === null ? MISSING_FEATURE : String(value))
        }

        features[kept] = code
      }

      if (instances !== undefined && instanceValues !== undefined) {
        const value = instanceValues[index] ?? null
        let code = value === null ? -1 : instanceCodes.get(value)

        if (code === undefined) {
          code = instanceNames.length
          instanceCodes.set(value, code)
          instanceNames.push(String(value))
        }

        instances[kept] = code
      }

      kept += 1
    }
  }

  return sortIntoGrid({
    count: kept,
    x: x.subarray(0, kept),
    y: y.subarray(0, kept),
    ...(z === undefined ? {} : { z: z.subarray(0, kept) }),
    tableRows: tableRows.subarray(0, kept),
    features: features.subarray(0, kept),
    featureNames,
    ...(instances === undefined
      ? {}
      : { instances: instances.subarray(0, kept), instanceNames }),
    skippedRows: total - kept,
  })
}

// The buffers a worker sends back.
export function spatialDataPointsTransferables(
  points: SpatialDataPoints,
): Transferable[] {
  return [
    points.x.buffer,
    points.y.buffer,
    points.tableRows.buffer,
    points.features.buffer,
    points.grid.starts.buffer,
    ...(points.z === undefined ? [] : [points.z.buffer]),
    ...(points.instances === undefined ? [] : [points.instances.buffer]),
  ]
}

interface PartFooter {
  readonly file: AsyncBuffer
  readonly metadata: FileMetaData
  readonly rows: number
}

// Every part's footer, a few at a time, stopping once the rows pass the
// limit so a large element costs only the footers up to there.
async function readFooters(options: ReadSpatialDataPointsOptions): Promise<PartFooter[]> {
  const footers: PartFooter[] = []
  let rows = 0

  for (let start = 0; start < options.parts.length; start += FOOTER_CONCURRENCY) {
    const batch = await Promise.all(
      options.parts
        .slice(start, start + FOOTER_CONCURRENCY)
        .map((part) => readFooter(part, options)),
    )

    for (const footer of batch) {
      footers.push(footer)
      rows += footer.rows
    }

    if (rows > options.rowLimit) {
      throw new SpatialDataPointsLimitError(
        options.label,
        rows,
        footers.length === options.parts.length,
        options.rowLimit,
      )
    }
  }

  return footers
}

async function readFooter(
  part: SpatialDataPointsPart,
  options: ReadSpatialDataPointsOptions,
): Promise<PartFooter> {
  const file =
    part.file ??
    (await asyncBufferFromUrl({
      url: part.url,
      ...(part.byteLength === undefined ? {} : { byteLength: part.byteLength }),
      fetch: rangeReadsWithoutHttpCache(
        retryingFetch(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ),
      ...(options.signal === undefined
        ? {}
        : { requestInit: { signal: options.signal } }),
    }))
  const metadata = await parquetMetadataAsync(file)

  // Counted from the row groups, which hyparquet reads (see parquetColumns.ts).
  return {
    file,
    metadata,
    rows: metadata.row_groups.reduce((sum, group) => sum + Number(group.num_rows), 0),
  }
}

// Points as read, before sortIntoGrid.
export type UnsortedSpatialDataPoints = Omit<SpatialDataPoints, 'grid'>

// Reorders the points by grid cell, a counting sort over cells whose side is
// the power of two that puts about GRID_CELLS_PER_SIDE along the extent's
// longer side. MERSCOPE transcripts are sorted the same way
// (merscopeTranscripts.ts).
export function sortIntoGrid(points: UnsortedSpatialDataPoints): SpatialDataPoints {
  const { count } = points
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (let index = 0; index < count; index += 1) {
    const px = points.x[index] ?? 0
    const py = points.y[index] ?? 0
    minX = Math.min(minX, px)
    maxX = Math.max(maxX, px)
    minY = Math.min(minY, py)
    maxY = Math.max(maxY, py)
  }

  if (count === 0) {
    minX = minY = maxX = maxY = 0
  }

  const span = Math.max(maxX - minX, maxY - minY)
  const cellSize = span > 0 ? 2 ** Math.ceil(Math.log2(span / GRID_CELLS_PER_SIDE)) : 1
  const col0 = Math.floor(minX / cellSize)
  const row0 = Math.floor(minY / cellSize)
  const columnCount = Math.floor(maxX / cellSize) - col0 + 1
  const rowCount = Math.floor(maxY / cellSize) - row0 + 1
  const cells = new Uint32Array(count)
  const starts = new Uint32Array(columnCount * rowCount + 1)

  for (let index = 0; index < count; index += 1) {
    const col = Math.min(
      columnCount - 1,
      Math.floor((points.x[index] ?? 0) / cellSize) - col0,
    )
    const row = Math.min(
      rowCount - 1,
      Math.floor((points.y[index] ?? 0) / cellSize) - row0,
    )
    const cell = row * columnCount + col
    cells[index] = cell
    starts[cell + 1] = (starts[cell + 1] ?? 0) + 1
  }

  for (let cell = 0; cell < columnCount * rowCount; cell += 1) {
    starts[cell + 1] = (starts[cell + 1] ?? 0) + (starts[cell] ?? 0)
  }

  const next = starts.slice(0, columnCount * rowCount)
  const order = new Uint32Array(count)

  for (let index = 0; index < count; index += 1) {
    const cell = cells[index] ?? 0
    const slot = next[cell] ?? 0
    order[slot] = index
    next[cell] = slot + 1
  }

  return {
    ...points,
    x: permuted(points.x, order, Float32Array),
    y: permuted(points.y, order, Float32Array),
    ...(points.z === undefined ? {} : { z: permuted(points.z, order, Float32Array) }),
    tableRows: permuted(points.tableRows, order, Uint32Array),
    features: permuted(points.features, order, Uint32Array),
    ...(points.instances === undefined
      ? {}
      : { instances: permuted(points.instances, order, Int32Array) }),
    grid: { cellSize, col0, row0, columnCount, rowCount, starts },
  }
}

function permuted<Values extends Float32Array | Uint32Array | Int32Array>(
  values: Values,
  order: Uint32Array,
  Constructor: new (length: number) => Values,
): Values {
  const sorted = new Constructor(order.length)

  for (let index = 0; index < order.length; index += 1) {
    sorted[index] = values[order[index] ?? 0] ?? 0
  }

  return sorted
}

function numberOf(value: unknown): number {
  return typeof value === 'number'
    ? value
    : typeof value === 'bigint'
      ? Number(value)
      : Number.NaN
}

async function loadDefaultCompressors(): Promise<Compressors> {
  const { compressors } = await import('hyparquet-compressors')
  return compressors
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
