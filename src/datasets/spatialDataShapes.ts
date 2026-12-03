import { datasetFetch } from '../data/datasetFetch'
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet'
import type { AsyncBuffer, Compressors, FileMetaData, ParquetParsers } from 'hyparquet'
import { retryingFetch } from '../data/fetchRetry'
import { rangeReadsWithoutHttpCache } from '../data/rangeFetch'
import { readMaybeGzipBytes } from '../data/readMaybeGzipText'
import {
  affineScale,
  applyAffine,
  IDENTITY_AFFINE,
  type Affine2D,
} from './spatialDataTransforms'

export const SHAPE_CIRCLE = 0
export const SHAPE_POLYGON = 1

// The shapes of one element as columns. A 600,000-cell segmentation is then a
// few typed arrays, cheap to transfer from a worker and light on the main
// thread's heap, instead of an object and a ring per cell.
export interface SpatialDataShapes {
  // Instance id per shape.
  readonly ids: readonly string[]
  // SHAPE_CIRCLE or SHAPE_POLYGON per shape.
  readonly kinds: Uint8Array
  // x, y per shape: a circle's centre, or the area-weighted centroid of a
  // polygon's ring.
  readonly centroids: Float64Array
  // Circle radius per shape; 0 for polygons.
  readonly radii: Float64Array
  // Polygon area per shape: its outer rings less its holes; NaN for circles.
  readonly areas: Float64Array
  // minX, minY, maxX, maxY per shape, around every part.
  readonly bounds: Float64Array
  // Polygon i's rings are coords[ringOffsets[i]] up to
  // coords[ringOffsets[i + 1]], as interleaved x, y, one after the other;
  // circles have none. A polygon of one ring, nearly every cell, is that ring
  // and nothing else is stored for it. Float32 keeps a 600,000-cell
  // segmentation (about 25 vertices a cell) near 120 MB.
  readonly ringOffsets: Uint32Array
  readonly coords: Float32Array
  // Where those rings begin and end, for the polygons with more than one:
  // holes, or several parts. Left out when no polygon has any.
  readonly parts?: SpatialDataShapeParts
  // The plane kept when the file has one row per plane (`planeColumn`).
  readonly plane?: number
}

// The rings of the polygons that have holes or several parts, kept apart from
// the columns above so a store of single-ring cells pays nothing for them.
export interface SpatialDataShapeParts {
  // The polygons with more than one ring, by index, ascending.
  readonly shapes: Uint32Array
  // Polygon shapes[k]'s rings are the entries ringRanges[k] up to
  // ringRanges[k + 1] of ringLengths and ringHoles.
  readonly ringRanges: Uint32Array
  // Each ring's length in `coords` (two per vertex).
  readonly ringLengths: Uint32Array
  // 1 for a hole in the part before it, 0 for the outer ring of a part. A
  // polygon's parts are in order, its largest first, each followed by its
  // holes.
  readonly ringHoles: Uint8Array
}

// How a shapes file other than a SpatialData element is read.
export interface SpatialDataShapesReadLayout {
  // Instance IDs come from this column instead of the pandas index (MERSCOPE
  // `EntityID`).
  readonly idColumn?: string
  // Rows are one per z plane, numbered in this column; only the middle plane
  // present is kept (MERSCOPE `ZIndex`).
  readonly planeColumn?: string
  // Fetches the file in one request, inflated when its bytes are gzip,
  // instead of reading ranges: for files read whole anyway.
  readonly wholeFile?: boolean
}

export interface ReadSpatialDataShapesOptions extends SpatialDataShapesReadLayout {
  readonly url: string
  // The file's bytes when they are not fetched from `url`, as for a zipped
  // store.
  readonly file?: AsyncBuffer
  readonly affine: Affine2D
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  readonly compressors?: Compressors
}

export type SpatialDataShapesReader = (
  options: ReadSpatialDataShapesOptions,
) => Promise<SpatialDataShapes>

interface GeoJsonGeometry {
  readonly type: string
  readonly coordinates: unknown
}

const DEFAULT_CIRCLE_RADIUS = 1
// Geometry stays WKB so rows are read straight into typed rings: hyparquet's
// GeoJSON costs an array per vertex, gigabytes for a large segmentation.
const WKB_PARSERS: Partial<ParquetParsers> = {
  geometryFromBytes: (bytes) => bytes,
  geographyFromBytes: (bytes) => bytes,
}

export const readSpatialDataShapes: SpatialDataShapesReader = async (options) => {
  const file =
    options.file ??
    (options.wholeFile === true
      ? await fetchWholeFile(options)
      : await asyncBufferFromUrl({
          url: options.url,
          fetch: rangeReadsWithoutHttpCache(
            retryingFetch(
              options.fetcher === undefined ? {} : { fetcher: options.fetcher },
            ),
          ),
          ...(options.signal === undefined
            ? {}
            : { requestInit: { signal: options.signal } }),
        }))
  const metadata = await parquetMetadataAsync(file)
  const compressors = options.compressors ?? (await loadDefaultCompressors())
  const layout = shapesParquetLayout(metadata, options)
  const rows = await parquetReadObjects({
    file: file as AsyncBuffer,
    metadata,
    columns: layout.columns,
    compressors,
    parsers: WKB_PARSERS,
  })

  return shapesFromRows(rows, layout, options.affine)
}

// The whole file as one buffer, which hyparquet reads like ranges.
async function fetchWholeFile(
  options: ReadSpatialDataShapesOptions,
): Promise<AsyncBuffer> {
  const fetcher = options.fetcher ?? datasetFetch
  const response = await fetcher(
    options.url,
    options.signal === undefined ? {} : { signal: options.signal },
  )

  if (!response.ok) {
    throw new Error(`Shapes file returned HTTP ${response.status}: ${options.url}`)
  }

  const bytes = await readMaybeGzipBytes(response)

  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer)
}

export interface SpatialDataShapesParquetLayout {
  readonly columns: string[]
  readonly geometryColumn: string
  readonly radiusColumn?: string
  readonly planeColumn?: string
  readonly index:
    | { readonly kind: 'column'; readonly column: string }
    | { readonly kind: 'range'; readonly start: number; readonly step: number }
}

export function shapesParquetLayout(
  metadata: FileMetaData,
  readLayout: SpatialDataShapesReadLayout = {},
): SpatialDataShapesParquetLayout {
  const columnNames = new Set(metadata.schema.slice(1).map((element) => element.name))
  const keyValues = new Map(
    (metadata.key_value_metadata ?? []).map((entry) => [entry.key, entry.value]),
  )
  const geo = parseJsonRecord(keyValues.get('geo'))
  const pandas = parseJsonRecord(keyValues.get('pandas'))
  const geometryColumn =
    typeof geo?.primary_column === 'string' ? geo.primary_column : 'geometry'

  if (!columnNames.has(geometryColumn)) {
    throw new Error(
      `SpatialData shapes parquet does not contain a ${geometryColumn} geometry column.`,
    )
  }

  if (readLayout.idColumn !== undefined && !columnNames.has(readLayout.idColumn)) {
    throw new Error(`Shapes parquet does not contain a ${readLayout.idColumn} column.`)
  }

  const radiusColumn = columnNames.has('radius') ? 'radius' : undefined
  const planeColumn =
    readLayout.planeColumn !== undefined && columnNames.has(readLayout.planeColumn)
      ? readLayout.planeColumn
      : undefined
  const indexEntry = Array.isArray(pandas?.index_columns)
    ? pandas.index_columns[0]
    : undefined
  const indexRecord =
    typeof indexEntry === 'object' && indexEntry !== null
      ? (indexEntry as Record<string, unknown>)
      : null
  const index: SpatialDataShapesParquetLayout['index'] =
    readLayout.idColumn !== undefined
      ? { kind: 'column', column: readLayout.idColumn }
      : typeof indexEntry === 'string' && columnNames.has(indexEntry)
        ? { kind: 'column', column: indexEntry }
        : indexRecord?.kind === 'range'
          ? {
              kind: 'range',
              start: typeof indexRecord.start === 'number' ? indexRecord.start : 0,
              step: typeof indexRecord.step === 'number' ? indexRecord.step : 1,
            }
          : { kind: 'range', start: 0, step: 1 }

  return {
    columns: [
      geometryColumn,
      ...(radiusColumn === undefined ? [] : [radiusColumn]),
      ...(planeColumn === undefined ? [] : [planeColumn]),
      ...(index.kind === 'column' ? [index.column] : []),
    ],
    geometryColumn,
    ...(radiusColumn === undefined ? {} : { radiusColumn }),
    ...(planeColumn === undefined ? {} : { planeColumn }),
    index,
  }
}

export function shapesFromRows(
  rows: readonly Record<string, unknown>[],
  layout: SpatialDataShapesParquetLayout,
  affine: Affine2D,
): SpatialDataShapes {
  const radiusScale = affineScale(affine)
  const shapes = new SpatialDataShapesBuilder()
  const plane =
    layout.planeColumn === undefined ? undefined : middlePlane(rows, layout.planeColumn)

  rows.forEach((row, rowIndex) => {
    if (
      plane !== undefined &&
      layout.planeColumn !== undefined &&
      finiteNumber(row[layout.planeColumn]) !== plane
    ) {
      return
    }

    const id =
      layout.index.kind === 'column'
        ? instanceIdString(row[layout.index.column])
        : String(layout.index.start + rowIndex * layout.index.step)
    const geometry = row[layout.geometryColumn]
    const parsed =
      geometry instanceof Uint8Array
        ? wkbGeometry(geometry)
        : isGeoJsonGeometry(geometry)
          ? geoJsonGeometry(geometry)
          : null

    if (id === null || parsed === null) {
      return
    }

    if (parsed.kind === 'polygon') {
      shapes.addPolygon(id, parsed.ring, affine, parsed.more)
      return
    }

    const center = applyAffine(affine, parsed.x, parsed.y)
    const radius =
      layout.radiusColumn === undefined
        ? undefined
        : finiteNumber(row[layout.radiusColumn])
    shapes.addCircle(
      id,
      center.x,
      center.y,
      (radius ?? DEFAULT_CIRCLE_RADIUS) * radiusScale,
    )
  })

  const built = shapes.build()
  return plane === undefined ? built : { ...built, plane }
}

// The middle of the planes present, the lower one of an even count; rows
// without a plane are not counted.
function middlePlane(
  rows: readonly Record<string, unknown>[],
  column: string,
): number | undefined {
  const planes = new Set<number>()

  for (const row of rows) {
    const plane = finiteNumber(row[column])

    if (plane !== undefined) {
      planes.add(plane)
    }
  }

  const sorted = Array.from(planes).sort((left, right) => left - right)
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

// A ring of a polygon beyond its first, as interleaved x, y before placement.
export interface PolygonRing {
  readonly coords: ArrayLike<number>
  readonly hole: boolean
}

export class SpatialDataShapesBuilder {
  private readonly ids: string[] = []
  private readonly kinds: number[] = []
  private readonly centroids: number[] = []
  private readonly radii: number[] = []
  private readonly areas: number[] = []
  private readonly bounds: number[] = []
  private readonly ringOffsets: number[] = [0]
  private coords = new Float32Array(1024)
  private coordCount = 0
  // The polygons with more than one ring, as SpatialDataShapeParts holds them.
  private readonly partShapes: number[] = []
  private readonly partRingRanges: number[] = [0]
  private readonly partRingLengths: number[] = []
  private readonly partRingHoles: number[] = []

  addCircle(id: string, x: number, y: number, radius: number): void {
    this.add(id, SHAPE_CIRCLE, x, y, radius, Number.NaN, [
      x - radius,
      y - radius,
      x + radius,
      y + radius,
    ])
  }

  // Adds a polygon from its first ring as interleaved x, y, placed by
  // `affine`: the outer ring of its largest part. `more` are its other rings,
  // in order, each a hole in the part before it or the outer ring of another
  // part. Rings of fewer than three points are left out, and a polygon whose
  // first has fewer is too.
  addPolygon(
    id: string,
    source: ArrayLike<number>,
    affine = IDENTITY_AFFINE,
    more?: readonly PolygonRing[],
  ): void {
    if (source.length < 6) {
      return
    }

    if (more === undefined || more.length === 0) {
      const start = this.appendRing(source, affine)
      const ring = this.coords.subarray(start, this.coordCount)
      const centroid = ringCentroid(ring)
      this.add(
        id,
        SHAPE_POLYGON,
        centroid.x,
        centroid.y,
        0,
        ringArea(ring),
        ringBounds(ring),
      )
      return
    }

    const start = this.appendRing(source, affine)
    const lengths = [source.length]
    const holes = [0]

    for (const extra of more) {
      if (extra.coords.length >= 6) {
        this.appendRing(extra.coords, affine)
        lengths.push(extra.coords.length)
        holes.push(extra.hole ? 1 : 0)
      }
    }

    if (lengths.length > 1) {
      this.partShapes.push(this.ids.length)
      this.partRingLengths.push(...lengths)
      this.partRingHoles.push(...holes)
      this.partRingRanges.push(this.partRingLengths.length)
    }

    const placed = polygonMetrics(this.coords, start, lengths, holes)
    this.add(
      id,
      SHAPE_POLYGON,
      placed.centroid.x,
      placed.centroid.y,
      0,
      placed.area,
      placed.bounds,
    )
  }

  build(): SpatialDataShapes {
    return {
      ids: this.ids,
      kinds: Uint8Array.from(this.kinds),
      centroids: Float64Array.from(this.centroids),
      radii: Float64Array.from(this.radii),
      areas: Float64Array.from(this.areas),
      bounds: Float64Array.from(this.bounds),
      ringOffsets: Uint32Array.from(this.ringOffsets),
      coords: this.coords.slice(0, this.coordCount),
      ...(this.partShapes.length === 0
        ? {}
        : {
            parts: {
              shapes: Uint32Array.from(this.partShapes),
              ringRanges: Uint32Array.from(this.partRingRanges),
              ringLengths: Uint32Array.from(this.partRingLengths),
              ringHoles: Uint8Array.from(this.partRingHoles),
            },
          }),
    }
  }

  private add(
    id: string,
    kind: number,
    x: number,
    y: number,
    radius: number,
    area: number,
    bounds: readonly number[],
  ): void {
    this.ids.push(id)
    this.kinds.push(kind)
    this.centroids.push(x, y)
    this.radii.push(radius)
    this.areas.push(area)
    this.bounds.push(...bounds)
    this.ringOffsets.push(this.coordCount)
  }

  // Places a ring after the rings stored; returns where it starts.
  private appendRing(source: ArrayLike<number>, affine: Affine2D): number {
    const start = this.coordCount
    this.reserve(source.length)
    const ring = this.coords.subarray(start, start + source.length)

    for (let index = 0; index < source.length; index += 2) {
      const point = applyAffine(affine, source[index] ?? 0, source[index + 1] ?? 0)
      ring[index] = point.x
      ring[index + 1] = point.y
    }

    this.coordCount += source.length
    return start
  }

  private reserve(length: number): void {
    if (this.coordCount + length <= this.coords.length) {
      return
    }

    const grown = new Float32Array(
      Math.max(this.coords.length * 2, this.coordCount + length),
    )
    grown.set(this.coords.subarray(0, this.coordCount))
    this.coords = grown
  }
}

// Polygon `index`'s first ring, a view into `coords`: its outer ring, or for a
// polygon of several parts the outer ring of the largest. Empty for a circle.
export function shapeRing(shapes: SpatialDataShapes, index: number): Float32Array {
  const start = shapes.ringOffsets[index] ?? 0
  const end = shapes.ringOffsets[index + 1] ?? 0
  const partIndex = shapes.parts === undefined ? -1 : shapePartIndex(shapes, index)

  if (shapes.parts === undefined || partIndex < 0) {
    return shapes.coords.subarray(start, end)
  }

  return shapes.coords.subarray(
    start,
    start + (shapes.parts.ringLengths[shapes.parts.ringRanges[partIndex] ?? 0] ?? 0),
  )
}

// How many rings polygon `index` has: one for nearly every cell.
export function shapeRingCount(shapes: SpatialDataShapes, index: number): number {
  const partIndex = shapes.parts === undefined ? -1 : shapePartIndex(shapes, index)

  if (shapes.parts === undefined || partIndex < 0) {
    return shapes.ringOffsets[index + 1] === shapes.ringOffsets[index] ? 0 : 1
  }

  return (
    (shapes.parts.ringRanges[partIndex + 1] ?? 0) -
    (shapes.parts.ringRanges[partIndex] ?? 0)
  )
}

// Polygon `index`'s parts, largest first, each as views into `coords`: its
// outer ring, then its holes. Empty for a circle.
export function shapeParts(
  shapes: SpatialDataShapes,
  index: number,
): readonly (readonly Float32Array[])[] {
  const start = shapes.ringOffsets[index] ?? 0
  const end = shapes.ringOffsets[index + 1] ?? 0
  const partIndex = shapes.parts === undefined ? -1 : shapePartIndex(shapes, index)

  if (shapes.parts === undefined || partIndex < 0) {
    return end === start ? [] : [[shapes.coords.subarray(start, end)]]
  }

  const { ringRanges, ringLengths, ringHoles } = shapes.parts
  const parts: Float32Array[][] = []
  let offset = start

  for (
    let ring = ringRanges[partIndex] ?? 0;
    ring < (ringRanges[partIndex + 1] ?? 0);
    ring += 1
  ) {
    const length = ringLengths[ring] ?? 0
    const view = shapes.coords.subarray(offset, offset + length)
    offset += length

    if (ringHoles[ring] === 1 && parts.length > 0) {
      parts[parts.length - 1]?.push(view)
    } else {
      parts.push([view])
    }
  }

  return parts
}

// Where polygon `index` is in `parts.shapes`, or -1: a polygon of one ring.
function shapePartIndex(shapes: SpatialDataShapes, index: number): number {
  const listed = shapes.parts?.shapes

  if (listed === undefined) {
    return -1
  }

  let low = 0
  let high = listed.length - 1

  while (low <= high) {
    const middle = (low + high) >>> 1
    const value = listed[middle] ?? 0

    if (value === index) {
      return middle
    }

    if (value < index) {
      low = middle + 1
    } else {
      high = middle - 1
    }
  }

  return -1
}

// Every column has a buffer of its own.
export function spatialDataShapesTransferables(shapes: SpatialDataShapes): ArrayBuffer[] {
  return [
    shapes.kinds,
    shapes.centroids,
    shapes.radii,
    shapes.areas,
    shapes.bounds,
    shapes.ringOffsets,
    shapes.coords,
    ...(shapes.parts === undefined
      ? []
      : [
          shapes.parts.shapes,
          shapes.parts.ringRanges,
          shapes.parts.ringLengths,
          shapes.parts.ringHoles,
        ]),
  ].map((column) => column.buffer as ArrayBuffer)
}

export function instanceIdString(value: unknown): string | null {
  if (typeof value === 'string') {
    return value
  }

  if (typeof value === 'bigint') {
    return value.toString()
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? value.toFixed(0) : String(value)
  }

  return null
}

// A shape before placement: a point, or a polygon. A polygon's `ring` is the
// outer ring of its largest part as interleaved x, y; `more` holds its other
// rings in order (that part's holes, then each other part's outer ring and
// holes), and is left out for the polygon of one ring that cells nearly all
// are.
type ParsedGeometry =
  | { readonly kind: 'point'; readonly x: number; readonly y: number }
  | {
      readonly kind: 'polygon'
      readonly ring: ArrayLike<number>
      readonly more?: readonly PolygonRing[]
    }

// One part of a MultiPolygon, or a Polygon: an outer ring and its holes.
interface ParsedPart {
  readonly ring: ArrayLike<number>
  readonly holes: readonly ArrayLike<number>[]
}

function geoJsonGeometry(geometry: GeoJsonGeometry): ParsedGeometry | null {
  if (geometry.type === 'Point') {
    const position = readPosition(geometry.coordinates)
    return position === null ? null : { kind: 'point', x: position[0], y: position[1] }
  }

  const polygons =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)
        ? geometry.coordinates
        : []
  const parts = polygons.flatMap((polygon: unknown): ParsedPart[] => {
    const outer = Array.isArray(polygon) ? readRing(polygon[0]) : null

    if (outer === null || !Array.isArray(polygon)) {
      return []
    }

    return [
      {
        ring: outer,
        holes: polygon.slice(1).flatMap((hole: unknown) => {
          const ring = readRing(hole)
          return ring === null ? [] : [ring]
        }),
      },
    ]
  })

  return polygonOfParts(parts)
}

// The parts as one polygon: the largest part first, every ring of fewer than
// three points left out, and a part without an outer ring with it.
function polygonOfParts(parts: ParsedPart[]): ParsedGeometry | null {
  const kept = parts.filter((part) => part.ring.length >= 6)

  if (kept.length > 1) {
    kept.sort((left, right) => ringArea(right.ring) - ringArea(left.ring))
  }

  const first = kept[0]

  if (first === undefined) {
    return null
  }

  const more: PolygonRing[] = []

  kept.forEach((part, index) => {
    if (index > 0) {
      more.push({ coords: part.ring, hole: false })
    }

    for (const hole of part.holes) {
      if (hole.length >= 6) {
        more.push({ coords: hole, hole: true })
      }
    }
  })

  return more.length === 0
    ? { kind: 'polygon', ring: first.ring }
    : { kind: 'polygon', ring: first.ring, more }
}

function readRing(value: unknown): number[] | null {
  if (!Array.isArray(value)) {
    return null
  }

  const ring: number[] = []

  for (const position of value) {
    const point = readPosition(position)

    if (point === null) {
      return null
    }

    ring.push(point[0], point[1])
  }

  return ring
}

function readPosition(value: unknown): readonly [number, number] | null {
  if (!Array.isArray(value)) {
    return null
  }

  const x = finiteNumber(value[0])
  const y = finiteNumber(value[1])
  return x === undefined || y === undefined ? null : [x, y]
}

// Area of an interleaved x, y ring.
export function ringArea(ring: ArrayLike<number>): number {
  return Math.abs(signedRingArea(ring))
}

function ringBounds(ring: ArrayLike<number>): readonly number[] {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (let index = 0; index < ring.length; index += 2) {
    const x = ring[index] ?? 0
    const y = ring[index + 1] ?? 0
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }

  return [minX, minY, maxX, maxY]
}

function ringCentroid(ring: ArrayLike<number>): {
  readonly x: number
  readonly y: number
} {
  const area = signedRingArea(ring)
  const count = ring.length / 2

  if (Math.abs(area) > 1e-12) {
    let cx = 0
    let cy = 0

    for (let index = 0; index < ring.length; index += 2) {
      const next = (index + 2) % ring.length
      const x = ring[index] ?? 0
      const y = ring[index + 1] ?? 0
      const nextX = ring[next] ?? 0
      const nextY = ring[next + 1] ?? 0
      const cross = x * nextY - nextX * y
      cx += (x + nextX) * cross
      cy += (y + nextY) * cross
    }

    return { x: cx / (6 * area), y: cy / (6 * area) }
  }

  let sumX = 0
  let sumY = 0

  for (let index = 0; index < ring.length; index += 2) {
    sumX += ring[index] ?? 0
    sumY += ring[index + 1] ?? 0
  }

  return count === 0 ? { x: 0, y: 0 } : { x: sumX / count, y: sumY / count }
}

function signedRingArea(ring: ArrayLike<number>): number {
  let area = 0

  for (let index = 0; index < ring.length; index += 2) {
    const next = (index + 2) % ring.length
    area +=
      (ring[index] ?? 0) * (ring[next + 1] ?? 0) -
      (ring[next] ?? 0) * (ring[index + 1] ?? 0)
  }

  return area / 2
}

// Area, centroid and bounds of a polygon whose rings are stored one after the
// other from `start` in `coords`: the outer rings' area less the holes', and
// the centroid of the rings weighted by it. A polygon whose holes take all of
// its area (not a valid one) keeps its first ring's centroid and no area.
function polygonMetrics(
  coords: Float32Array,
  start: number,
  lengths: readonly number[],
  holes: readonly number[],
): {
  readonly area: number
  readonly centroid: { readonly x: number; readonly y: number }
  readonly bounds: readonly number[]
} {
  let area = 0
  let weightedX = 0
  let weightedY = 0
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let firstCentroid = { x: 0, y: 0 }
  let offset = start

  lengths.forEach((length, index) => {
    const ring = coords.subarray(offset, offset + length)
    offset += length
    const size = ringArea(ring)
    const centroid = ringCentroid(ring)
    const sign = holes[index] === 1 ? -1 : 1
    const box = ringBounds(ring)

    if (index === 0) {
      firstCentroid = centroid
    }

    area += sign * size
    weightedX += sign * size * centroid.x
    weightedY += sign * size * centroid.y
    minX = Math.min(minX, box[0] ?? minX)
    minY = Math.min(minY, box[1] ?? minY)
    maxX = Math.max(maxX, box[2] ?? maxX)
    maxY = Math.max(maxY, box[3] ?? maxY)
  })

  return {
    area: Math.max(area, 0),
    centroid: area > 1e-12 ? { x: weightedX / area, y: weightedY / area } : firstCentroid,
    bounds: [minX, minY, maxX, maxY],
  }
}

// The outer ring of a GeoJSON Polygon geometry, or of a MultiPolygon's
// largest polygon, as interleaved x, y; null for anything else.
export function geoJsonOuterRing(geometry: unknown): ArrayLike<number> | null {
  if (!isGeoJsonGeometry(geometry)) {
    return null
  }

  const parsed = geoJsonGeometry(geometry)
  return parsed?.kind === 'polygon' ? parsed.ring : null
}

// The outer ring of a WKB Polygon, or of a MultiPolygon's largest polygon,
// as interleaved x, y; null for points and anything unreadable.
export function wkbOuterRing(bytes: Uint8Array): ArrayLike<number> | null {
  const geometry = wkbGeometry(bytes)
  return geometry?.kind === 'polygon' ? geometry.ring : null
}

// WKB as GeoParquet stores it (ISO or EWKB, 2D to 4D): Point, Polygon, and
// MultiPolygon, the types SpatialData shapes use. Every ring of every part
// is read.
function wkbGeometry(bytes: Uint8Array): ParsedGeometry | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return readWkbGeometry(view, { offset: 0 })
  } catch {
    return null
  }
}

function readWkbGeometry(
  view: DataView,
  cursor: { offset: number },
): ParsedGeometry | null {
  const littleEndian = view.getUint8(cursor.offset) === 1
  cursor.offset += 1
  const rawType = view.getUint32(cursor.offset, littleEndian)
  cursor.offset += 4

  const hasZ =
    (rawType & 0x80000000) !== 0 || Math.floor((rawType & 0xffff) / 1000) % 2 === 1
  const hasM = (rawType & 0x40000000) !== 0 || Math.floor((rawType & 0xffff) / 1000) >= 2
  const hasSrid = (rawType & 0x20000000) !== 0
  const type = (rawType & 0xffff) % 1000
  const pointBytes = 8 * (2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0))

  if (hasSrid) {
    cursor.offset += 4
  }

  const readCount = (): number => {
    const count = view.getUint32(cursor.offset, littleEndian)
    cursor.offset += 4
    return count
  }

  if (type === 1) {
    const x = view.getFloat64(cursor.offset, littleEndian)
    const y = view.getFloat64(cursor.offset + 8, littleEndian)
    cursor.offset += pointBytes
    return { kind: 'point', x, y }
  }

  if (type === 3) {
    const rings: Float64Array[] = []

    for (let count = readCount(), ringIndex = 0; ringIndex < count; ringIndex += 1) {
      const ring = new Float64Array(readCount() * 2)

      for (let point = 0; point < ring.length; point += 2) {
        ring[point] = view.getFloat64(cursor.offset, littleEndian)
        ring[point + 1] = view.getFloat64(cursor.offset + 8, littleEndian)
        cursor.offset += pointBytes
      }

      rings.push(ring)
    }

    return wkbPolygon(rings)
  }

  if (type === 6) {
    const parts: ParsedPart[] = []

    for (let count = readCount(), index = 0; index < count; index += 1) {
      const polygon = readWkbGeometry(view, cursor)

      if (polygon?.kind === 'polygon') {
        parts.push({
          ring: polygon.ring,
          holes: (polygon.more ?? []).map((hole) => hole.coords),
        })
      }
    }

    return polygonOfParts(parts)
  }

  return null
}

// A WKB Polygon's rings, the outer ring first, as a polygon.
function wkbPolygon(rings: readonly Float64Array[]): ParsedGeometry {
  const [outer = new Float64Array(0), ...holes] = rings
  const kept = holes.filter((hole) => hole.length >= 6)

  return kept.length === 0
    ? { kind: 'polygon', ring: outer }
    : {
        kind: 'polygon',
        ring: outer,
        more: kept.map((hole) => ({ coords: hole, hole: true })),
      }
}

function isGeoJsonGeometry(value: unknown): value is GeoJsonGeometry {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { readonly type?: unknown }).type === 'string' &&
    'coordinates' in value
  )
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === 'bigint' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

function parseJsonRecord(value: string | undefined): Record<string, unknown> | null {
  if (value === undefined) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function loadDefaultCompressors(): Promise<Compressors> {
  const { compressors } = await import('hyparquet-compressors')
  return compressors
}
