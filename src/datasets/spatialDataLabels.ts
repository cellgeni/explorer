import * as zarr from 'zarrita'
import { packLabelIds, type PackedLabelIds } from './spatialDataLabelIds'
import {
  fixedAxesOffset,
  labelWindow,
  outerRing,
  traceLabelEdges,
  type PackedLabelTrace,
} from './spatialDataLabelTrace'
import {
  applyAffine,
  composeAffine,
  IDENTITY_AFFINE,
  type Affine2D,
} from './spatialDataTransforms'
import type { ImagePyramidPlane } from '../data/imagePyramid'
import type { ZarrChunkSource } from '../workers/zarrDecodeMessages'
import { micrometersPerLengthUnit } from '../data/lengthUnits'
import { sharedZarrDecodePool, type ZarrDecodePool } from '../workers/zarrDecodePool'
import {
  ZarrChunkUnavailableError,
  zarrArrayMetadata,
  zarrChunkKey,
} from '../zarr/zarrStores'

// Reads SpatialData `labels` rasters (integer segmentation masks) and turns
// them into per-label outlines on demand. Outlines are traced per chunk along
// pixel edges; edges on a chunk border cancel against the neighbouring chunk's
// edges when both are loaded, so cells spanning chunks close up correctly.

export interface SpatialDataLabelPoint {
  readonly x: number
  readonly y: number
}

export interface SpatialDataLabelBounds {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

// A label raster level's size and chunking, whatever stores it.
export interface LabelLevelGeometry {
  readonly width: number
  readonly height: number
  readonly chunkWidth: number
  readonly chunkHeight: number
  // Level pixel -> element (level-0) coordinates.
  readonly scaleX: number
  readonly scaleY: number
}

// The size of a label image's level-0 pixels in micrometres, as the file
// records it, or why it records none. A mask placed without an image has only
// this to go by, so no stand-in size is made up for a file that has none.
export type LabelPixelSize =
  | { readonly recorded: true; readonly x: number; readonly y: number }
  | { readonly recorded: false; readonly reason: string }

export interface SpatialDataLabelLevel extends LabelLevelGeometry {
  readonly array: zarr.Array<zarr.DataType, zarr.Readable>
  readonly xAxis: number
  readonly yAxis: number
  // Axes that follow the image's z plane and time point (plan 28-D9).
  readonly zAxis?: number
  readonly tAxis?: number
}

// An index inside a chunk on an axis other than x and y.
export interface LabelFixedAxis {
  readonly axis: number
  readonly index: number
}

export interface SpatialDataLabelChunkTrace extends PackedLabelTrace {
  readonly level: number
  readonly col: number
  readonly row: number
  readonly approximateBytes: number
}

// A chunk of a label level as ids (see spatialDataLabelIds.ts).
export interface SpatialDataLabelIdChunk extends PackedLabelIds {
  readonly level: number
  readonly col: number
  readonly row: number
  // The chunk's first pixel in its level.
  readonly x0: number
  readonly y0: number
  readonly approximateBytes: number
}

export interface SpatialDataLabelOutline {
  readonly label: number
  // Outer ring in target coordinates as [x0, y0, x1, y1, ...]. The same array
  // is returned for a label until the chunks contributing to it change.
  readonly ring: Float64Array
}

// One chunk of a level to read and trace: its column and row, and its
// window in level pixels (edge chunks are cut to the level).
export interface LabelChunkTraceRequest<Level extends LabelLevelGeometry> {
  readonly level: Level
  readonly col: number
  readonly row: number
  readonly x0: number
  readonly y0: number
  readonly width: number
  readonly height: number
  readonly signal?: AbortSignal
  // The image's plane, for labels that follow it (plan 28-D9).
  readonly plane?: ImagePyramidPlane
}

export type LabelChunkTracer<Level extends LabelLevelGeometry> = (
  request: LabelChunkTraceRequest<Level>,
) => Promise<PackedLabelTrace>

// Decodes one chunk window and traces it, on the main thread or in a worker.
// `coords` is the chunk's index on every axis of the Zarr array, and
// `fixedAxes` the plane's index inside the chunk on the z and t axes.
export interface SpatialDataLabelTraceRequest extends LabelChunkTraceRequest<SpatialDataLabelLevel> {
  readonly coords: readonly number[]
  readonly fixedAxes: readonly LabelFixedAxis[]
}

export type SpatialDataLabelTracer = (
  request: SpatialDataLabelTraceRequest,
) => Promise<PackedLabelTrace>

interface CachedRing {
  readonly contributions: readonly SpatialDataLabelChunkTrace[]
  readonly ring: Float64Array
}

const DEFAULT_MAX_TRACE_CACHE_BYTES = 192 * 1024 * 1024
const MAX_CACHED_RINGS = 250_000
// Id chunks kept for drawing a raster: a pixel is two bytes, so a few chunks of
// a 4,096-pixel-square level fit.
const DEFAULT_MAX_ID_CACHE_BYTES = 128 * 1024 * 1024
// Planes of each level whose joined rings are kept, the most recent; played
// time points replay without joining their rings again.
const MAX_RING_PLANES = 8
// Outlines are simplified to within this many level pixels; smoothed
// staircases are straight, so this drops most points without clipping small
// cells.
const RING_TOLERANCE_PIXELS = 0.25
// Reads of one tile that another caller's cancellation may fail in a row.
const FOREIGN_ABORT_RETRIES = 3
// Stored bytes of label chunks that hold several planes, kept so each plane a
// chunk holds does not read it again (plan 28-D9).
const MAX_PLANE_CHUNK_CACHE_BYTES = 32 * 1024 * 1024

export const traceLabelChunkOnMainThread: SpatialDataLabelTracer = async (request) => {
  const { level } = request
  const chunk = await level.array.getChunk(
    [...request.coords],
    request.signal === undefined ? undefined : { signal: request.signal },
  )
  const labels = labelWindow(
    chunk.data as unknown as ArrayLike<number | bigint>,
    chunk.stride,
    level.xAxis,
    level.yAxis,
    request.width,
    request.height,
    fixedAxesOffset(chunk.stride, request.fixedAxes),
  )

  return traceLabelEdges(
    labels,
    request.width,
    request.height,
    request.x0,
    request.y0,
    level.width,
  )
}

// Fetches the chunk on the main thread (so store error handling and missing
// chunk tracking apply) and decodes and traces it in a worker. A chunk that
// holds several planes is read once for all of them. Once the pool's workers
// have failed, chunks are read and traced on the main thread instead.
export function createWorkerLabelTracer(pool: ZarrDecodePool): SpatialDataLabelTracer {
  const planeChunks = new PlaneChunkBytes()

  return async (request) => {
    const { level } = request
    const read = await readChunkForWorker(pool, planeChunks, request)

    if (read === null) {
      return traceLabelChunkOnMainThread(request)
    }

    try {
      return await pool.traceLabels({
        ...read,
        window: {
          xAxis: level.xAxis,
          yAxis: level.yAxis,
          x0: 0,
          y0: 0,
          width: request.width,
          height: request.height,
          fixedAxes: request.fixedAxes,
        },
        levelX0: request.x0,
        levelY0: request.y0,
        levelWidth: level.width,
      })
    } catch (error) {
      if (error instanceof ZarrChunkUnavailableError) {
        throw error
      }

      return traceLabelChunkOnMainThread(request)
    }
  }
}

// The chunk's stored bytes, fetched on the main thread, with what a worker
// needs to decode them; null once the pool's workers have failed.
async function readChunkForWorker(
  pool: ZarrDecodePool,
  planeChunks: PlaneChunkBytes,
  request: SpatialDataLabelTraceRequest,
): Promise<{
  readonly source: ZarrChunkSource
  readonly bytes: Uint8Array | undefined
} | null> {
  const { level } = request
  const arrayMetadata = pool.failed ? null : await zarrArrayMetadata(level.array)

  if (arrayMetadata === null) {
    return null
  }

  const chunkKey = zarrChunkKey(arrayMetadata.metadata, request.coords)
  const arrayPath = level.array.path === '/' ? '' : level.array.path
  const path = `${arrayPath}/${chunkKey}` as `/${string}`
  const read = async () =>
    level.array.store.get(
      path,
      request.signal === undefined ? undefined : { signal: request.signal },
    )
  const holdsPlanes = request.fixedAxes.some(
    (fixed) => (level.array.chunks[fixed.axis] ?? 1) > 1,
  )
  const bytes = holdsPlanes
    ? await planeChunks.get(level.array.store, path, read)
    : await read()

  return { source: { ...arrayMetadata, chunkKey, coords: request.coords }, bytes }
}

// Decodes one chunk window into label ids, on the main thread or in a worker.
export type SpatialDataLabelIdReader = (
  request: SpatialDataLabelTraceRequest,
) => Promise<PackedLabelIds>

export const readLabelIdsOnMainThread: SpatialDataLabelIdReader = async (request) => {
  const { level } = request
  const chunk = await level.array.getChunk(
    [...request.coords],
    request.signal === undefined ? undefined : { signal: request.signal },
  )

  return packLabelIds(
    labelWindow(
      chunk.data as unknown as ArrayLike<number | bigint>,
      chunk.stride,
      level.xAxis,
      level.yAxis,
      request.width,
      request.height,
      fixedAxesOffset(chunk.stride, request.fixedAxes),
    ),
    request.width,
    request.height,
  )
}

// As createWorkerLabelTracer, for ids.
export function createWorkerLabelIdReader(
  pool: ZarrDecodePool,
): SpatialDataLabelIdReader {
  const planeChunks = new PlaneChunkBytes()

  return async (request) => {
    const { level } = request
    const read = await readChunkForWorker(pool, planeChunks, request)

    if (read === null) {
      return readLabelIdsOnMainThread(request)
    }

    try {
      return await pool.labelIds({
        ...read,
        window: {
          xAxis: level.xAxis,
          yAxis: level.yAxis,
          x0: 0,
          y0: 0,
          width: request.width,
          height: request.height,
          fixedAxes: request.fixedAxes,
        },
      })
    } catch (error) {
      if (error instanceof ZarrChunkUnavailableError) {
        throw error
      }

      return readLabelIdsOnMainThread(request)
    }
  }
}

// Stored bytes of chunks by store and path, the least recently used dropped
// past the limit. A read that fails is not kept.
class PlaneChunkBytes {
  private readonly storeIds = new WeakMap<object, number>()
  private nextStoreId = 0
  // Most recently used last; `size` is set once the read is done.
  private readonly entries = new Map<
    string,
    { readonly bytes: Promise<Uint8Array | undefined>; size?: number }
  >()
  private cachedBytes = 0

  get(
    store: object,
    path: string,
    read: () => Promise<Uint8Array | undefined>,
  ): Promise<Uint8Array | undefined> {
    let storeId = this.storeIds.get(store)

    if (storeId === undefined) {
      storeId = this.nextStoreId
      this.nextStoreId += 1
      this.storeIds.set(store, storeId)
    }

    const key = `${storeId.toString()}:${path}`
    const known = this.entries.get(key)

    if (known !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, known)
      return known.bytes
    }

    const entry: { readonly bytes: Promise<Uint8Array | undefined>; size?: number } = {
      bytes: read(),
    }
    this.entries.set(key, entry)
    entry.bytes.then(
      (bytes) => {
        if (this.entries.get(key) !== entry) return
        entry.size = bytes?.byteLength ?? 0
        this.cachedBytes += entry.size
        this.evict()
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key)
      },
    )
    return entry.bytes
  }

  private evict(): void {
    for (const [key, entry] of this.entries) {
      if (this.cachedBytes <= MAX_PLANE_CHUNK_CACHE_BYTES || this.entries.size <= 1) {
        return
      }

      // Reads still running stay.
      if (entry.size !== undefined) {
        this.entries.delete(key)
        this.cachedBytes -= entry.size
      }
    }
  }
}

// Worker tracing where workers exist, otherwise the main thread.
export function defaultLabelTracer(): SpatialDataLabelTracer {
  const pool = sharedZarrDecodePool()
  return pool === null ? traceLabelChunkOnMainThread : createWorkerLabelTracer(pool)
}

export function defaultLabelIdReader(): SpatialDataLabelIdReader {
  const pool = sharedZarrDecodePool()
  return pool === null ? readLabelIdsOnMainThread : createWorkerLabelIdReader(pool)
}

// Traces a label raster's chunks into per-label outlines, whatever reads the
// chunks: a Zarr array (SpatialDataLabelsReader) or a TIFF.
export class LabelOutlineReader<Level extends LabelLevelGeometry> {
  readonly levels: readonly Level[]
  // Element (level-0) coordinates -> target coordinates.
  readonly toTarget: Affine2D
  private readonly fromTarget: Affine2D
  private readonly tracer: LabelChunkTracer<Level>
  private readonly traces = new Map<string, Promise<SpatialDataLabelChunkTrace>>()
  private readonly traceBytes = new Map<string, number>()
  private readonly traceLabelIndexes = new WeakMap<
    SpatialDataLabelChunkTrace,
    ReadonlyMap<number, number>
  >()
  // Joined rings by level and plane, the most recently used last.
  private readonly rings = new Map<string, Map<number, CachedRing>>()
  private readonly maxTraceCacheBytes: number
  private readonly planeKeyFor: (level: Level, plane: ImagePyramidPlane) => string
  private readonly planeNoticeFor: (plane: ImagePyramidPlane) => string | undefined
  // The labels follow the image's z plane or time point (plan 28-D9).
  readonly followsPlanes: boolean
  // What the file records of its pixel size, for readers that look.
  readonly pixelSize: LabelPixelSize | undefined
  private cachedBytes = 0

  constructor(
    levels: readonly Level[],
    toTarget: Affine2D,
    tracer: LabelChunkTracer<Level>,
    options: {
      readonly maxTraceCacheBytes?: number
      // The plane a level reads for an image plane, as a key; one key for
      // every plane (the default) means the labels do not follow the image.
      readonly planeKey?: (level: Level, plane: ImagePyramidPlane) => string
      readonly followsPlanes?: boolean
      readonly planeNotice?: (plane: ImagePyramidPlane) => string | undefined
      readonly pixelSize?: LabelPixelSize
    } = {},
  ) {
    if (levels.length === 0) {
      throw new Error('SpatialData labels element has no readable levels.')
    }

    this.levels = levels
    this.toTarget = toTarget
    this.fromTarget = invertAffine(toTarget)
    this.tracer = tracer
    this.maxTraceCacheBytes = options.maxTraceCacheBytes ?? DEFAULT_MAX_TRACE_CACHE_BYTES
    this.planeKeyFor = options.planeKey ?? (() => '')
    this.planeNoticeFor = options.planeNotice ?? (() => undefined)
    this.followsPlanes = options.followsPlanes ?? false
    this.pixelSize = options.pixelSize
  }

  // Says when the labels have fewer planes than `plane` asks for, so the
  // last is shown.
  planeNotice(plane: ImagePyramidPlane): string | undefined {
    return this.planeNoticeFor(plane)
  }

  // Finest level whose pixels covering `bounds` fit the budget.
  levelForBounds(bounds: SpatialDataLabelBounds, maxPixels: number): number {
    for (let level = 0; level < this.levels.length; level += 1) {
      const window = this.pixelWindow(level, bounds)

      if (window.width * window.height <= maxPixels) {
        return level
      }
    }

    return this.levels.length - 1
  }

  // Pixels of `level` that cover `bounds`.
  windowPixels(level: number, bounds: SpatialDataLabelBounds): number {
    const window = this.pixelWindow(level, bounds)
    return window.width * window.height
  }

  chunksForBounds(
    level: number,
    bounds: SpatialDataLabelBounds,
  ): readonly { readonly col: number; readonly row: number }[] {
    const meta = this.levelMeta(level)
    const window = this.pixelWindow(level, bounds)
    const chunks: { col: number; row: number }[] = []

    if (window.width <= 0 || window.height <= 0) {
      return chunks
    }

    const col0 = Math.floor(window.x0 / meta.chunkWidth)
    const col1 = Math.floor((window.x0 + window.width - 1) / meta.chunkWidth)
    const row0 = Math.floor(window.y0 / meta.chunkHeight)
    const row1 = Math.floor((window.y0 + window.height - 1) / meta.chunkHeight)

    for (let row = row0; row <= row1; row += 1) {
      for (let col = col0; col <= col1; col += 1) {
        chunks.push({ col, row })
      }
    }

    return chunks
  }

  // Chunk at `level` that contains a point given in element coordinates.
  chunkAtElementPoint(
    level: number,
    point: SpatialDataLabelPoint,
  ): { readonly col: number; readonly row: number } | null {
    const meta = this.levelMeta(level)
    const x = Math.floor(point.x / meta.scaleX)
    const y = Math.floor(point.y / meta.scaleY)

    if (x < 0 || y < 0 || x >= meta.width || y >= meta.height) {
      return null
    }

    return { col: Math.floor(x / meta.chunkWidth), row: Math.floor(y / meta.chunkHeight) }
  }

  // Area of one level pixel in target units².
  pixelArea(level: number): number {
    const affine = this.levelToTarget(level)
    return Math.abs(affine.a * affine.e - affine.b * affine.d)
  }

  trace(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
    plane: ImagePyramidPlane = {},
  ): Promise<SpatialDataLabelChunkTrace> {
    const planeKey = this.planeKeyFor(this.levelMeta(level), plane)
    const key = `${level.toString()}/${col.toString()}/${row.toString()}${planeKey === '' ? '' : `@${planeKey}`}`
    const existing = this.traces.get(key)

    if (existing !== undefined) {
      // Refresh recency.
      this.traces.delete(key)
      this.traces.set(key, existing)
      return existing
    }

    const promise = this.readAndTrace(level, col, row, signal, plane).then(
      (trace) => {
        this.traceBytes.set(key, trace.approximateBytes)
        this.cachedBytes += trace.approximateBytes
        this.evict()
        return trace
      },
      (error: unknown) => {
        this.traces.delete(key)
        throw error
      },
    )
    this.traces.set(key, promise)
    return promise
  }

  // A tile's read is shared by every caller and runs under the first one's
  // signal, so a view that joined a read another view then cancelled sees an
  // AbortError it did not ask for. The failed read has left the cache, so the
  // tile is read again under this caller's signal.
  private async traceRetryingForeignAborts(
    level: number,
    col: number,
    row: number,
    signal: AbortSignal | undefined,
    plane: ImagePyramidPlane,
  ): Promise<SpatialDataLabelChunkTrace> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.trace(level, col, row, signal, plane)
      } catch (error) {
        if (
          (error as { readonly name?: unknown } | null)?.name !== 'AbortError' ||
          signal?.aborted === true ||
          attempt >= FOREIGN_ABORT_RETRIES
        ) {
          throw error
        }
      }
    }
  }

  // Outlines of labels that overlap `bounds`, at the image's `plane` for
  // labels that follow it. Only overlapping labels are joined, and joined
  // rings are reused while their source chunks stay loaded, so panning only
  // joins labels that newly come into view.
  async outlines(
    bounds: SpatialDataLabelBounds,
    options: {
      readonly maxPixels: number
      readonly signal?: AbortSignal
      readonly include?: (label: number) => boolean
      readonly plane?: ImagePyramidPlane
    },
  ): Promise<readonly SpatialDataLabelOutline[]> {
    const level = this.levelForBounds(bounds, options.maxPixels)
    const window = this.pixelWindow(level, bounds)
    const plane = options.plane ?? {}
    const traces = await Promise.all(
      this.chunksForBounds(level, bounds).map((chunk) =>
        this.traceRetryingForeignAborts(
          level,
          chunk.col,
          chunk.row,
          options.signal,
          plane,
        ),
      ),
    )
    const visible = new Set<number>()

    for (const trace of traces) {
      const { labels, bounds: labelBounds } = trace

      for (let index = 0; index < labels.length; index += 1) {
        const label = labels[index] ?? 0
        const offset = index * 4

        if (
          (labelBounds[offset] ?? 0) <= window.x0 + window.width &&
          (labelBounds[offset + 2] ?? 0) >= window.x0 &&
          (labelBounds[offset + 1] ?? 0) <= window.y0 + window.height &&
          (labelBounds[offset + 3] ?? 0) >= window.y0 &&
          (options.include === undefined || options.include(label))
        ) {
          visible.add(label)
        }
      }
    }

    const meta = this.levelMeta(level)
    const affine = this.levelToTarget(level)
    const rings = this.ringCache(level, this.planeKeyFor(meta, plane))
    const outlines: SpatialDataLabelOutline[] = []

    for (const label of visible) {
      const contributions = traces.filter((trace) => this.labelIndex(trace).has(label))
      const cached = rings.get(label)

      if (cached !== undefined && sameTraces(cached.contributions, contributions)) {
        rings.delete(label)
        rings.set(label, cached)
        outlines.push({ label, ring: cached.ring })
        continue
      }

      const ring = outerRing(
        contributions.map((trace) =>
          labelEdges(trace, this.labelIndex(trace).get(label)),
        ),
        meta.width,
        RING_TOLERANCE_PIXELS,
      )

      if (ring.length < 6) {
        continue
      }

      for (let index = 0; index < ring.length; index += 2) {
        const point = applyAffine(affine, ring[index] ?? 0, ring[index + 1] ?? 0)
        ring[index] = point.x
        ring[index + 1] = point.y
      }

      rings.set(label, { contributions, ring })
      outlines.push({ label, ring })
    }

    this.evictRings(rings)
    return outlines
  }

  levelToTarget(level: number): Affine2D {
    const meta = this.levelMeta(level)
    return composeAffine(this.toTarget, {
      a: meta.scaleX,
      b: 0,
      c: 0,
      d: 0,
      e: meta.scaleY,
      f: 0,
    })
  }

  private labelIndex(trace: SpatialDataLabelChunkTrace): ReadonlyMap<number, number> {
    let index = this.traceLabelIndexes.get(trace)

    if (index === undefined) {
      index = new Map(Array.from(trace.labels, (label, position) => [label, position]))
      this.traceLabelIndexes.set(trace, index)
    }

    return index
  }

  private ringCache(level: number, planeKey: string): Map<number, CachedRing> {
    const key = `${level.toString()}@${planeKey}`
    let rings = this.rings.get(key)

    if (rings === undefined) {
      rings = new Map()
    }

    this.rings.delete(key)
    this.rings.set(key, rings)

    for (const oldest of this.rings.keys()) {
      if (this.rings.size <= MAX_RING_PLANES * this.levels.length) {
        break
      }

      this.rings.delete(oldest)
    }

    return rings
  }

  private evictRings(rings: Map<number, CachedRing>): void {
    for (const label of rings.keys()) {
      if (rings.size <= MAX_CACHED_RINGS) {
        return
      }

      rings.delete(label)
    }
  }

  private levelMeta(level: number): Level {
    const meta = this.levels[level]

    if (meta === undefined) {
      throw new Error(`SpatialData labels level ${level.toString()} does not exist.`)
    }

    return meta
  }

  private pixelWindow(
    level: number,
    bounds: SpatialDataLabelBounds,
  ): {
    readonly x0: number
    readonly y0: number
    readonly width: number
    readonly height: number
  } {
    const meta = this.levelMeta(level)
    const corners = [
      applyAffine(this.fromTarget, bounds.minX, bounds.minY),
      applyAffine(this.fromTarget, bounds.maxX, bounds.minY),
      applyAffine(this.fromTarget, bounds.minX, bounds.maxY),
      applyAffine(this.fromTarget, bounds.maxX, bounds.maxY),
    ]
    const xs = corners.map((corner) => corner.x / meta.scaleX)
    const ys = corners.map((corner) => corner.y / meta.scaleY)
    const x0 = Math.max(0, Math.floor(Math.min(...xs)))
    const y0 = Math.max(0, Math.floor(Math.min(...ys)))
    const x1 = Math.min(meta.width, Math.ceil(Math.max(...xs)))
    const y1 = Math.min(meta.height, Math.ceil(Math.max(...ys)))

    return { x0, y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
  }

  private async readAndTrace(
    level: number,
    col: number,
    row: number,
    signal: AbortSignal | undefined,
    plane: ImagePyramidPlane,
  ): Promise<SpatialDataLabelChunkTrace> {
    const meta = this.levelMeta(level)
    const x0 = col * meta.chunkWidth
    const y0 = row * meta.chunkHeight
    const packed = await this.tracer({
      level: meta,
      col,
      row,
      x0,
      y0,
      width: Math.max(0, Math.min(meta.chunkWidth, meta.width - x0)),
      height: Math.max(0, Math.min(meta.chunkHeight, meta.height - y0)),
      ...(signal === undefined ? {} : { signal }),
      plane,
    })

    return {
      ...packed,
      level,
      col,
      row,
      approximateBytes:
        packed.edges.byteLength +
        packed.labels.length * 16 +
        packed.bounds.byteLength +
        packed.labels.length * 64,
    }
  }

  private evict(): void {
    for (const [key] of this.traces) {
      if (this.cachedBytes <= this.maxTraceCacheBytes || this.traces.size <= 1) {
        return
      }

      const bytes = this.traceBytes.get(key)

      if (bytes === undefined) {
        // Still loading.
        continue
      }

      this.traces.delete(key)
      this.traceBytes.delete(key)
      this.cachedBytes -= bytes
    }
  }
}

// A SpatialData `labels` element, or an OME-Zarr label image: a Zarr array per
// pyramid level, its chunks traced as they are stored.
export class SpatialDataLabelsReader extends LabelOutlineReader<SpatialDataLabelLevel> {
  private readonly readIds: SpatialDataLabelIdReader
  private readonly maxIdCacheBytes: number
  private readonly chunkRequest: (
    request: LabelChunkTraceRequest<SpatialDataLabelLevel>,
  ) => SpatialDataLabelTraceRequest
  private readonly planeKeyOf: (
    level: SpatialDataLabelLevel,
    plane: ImagePyramidPlane,
  ) => string
  // Id chunks by level, chunk and plane, the most recently used last.
  private readonly idChunks = new Map<string, Promise<SpatialDataLabelIdChunk>>()
  private readonly idChunkBytes = new Map<string, number>()
  private cachedIdBytes = 0

  constructor(
    levels: readonly SpatialDataLabelLevel[],
    toTarget: Affine2D,
    options: {
      readonly maxTraceCacheBytes?: number
      readonly tracer?: SpatialDataLabelTracer
      readonly idReader?: SpatialDataLabelIdReader
      readonly maxIdCacheBytes?: number
      readonly pixelSize?: LabelPixelSize
      // The image's z planes, for labels stretched along z to cover them, as
      // an imported mask is in x and y; otherwise z planes match by index.
      readonly imageZPlanes?: number
    } = {},
  ) {
    const tracer = options.tracer ?? defaultLabelTracer()
    const base = levels[0]
    const { imageZPlanes } = options
    const planeIndices = (level: SpatialDataLabelLevel, plane: ImagePyramidPlane) =>
      base === undefined ? [] : labelPlaneIndices(level, base, plane, imageZPlanes)
    // The chunk a request reads, and the plane's index inside it.
    const chunkRequest = (
      request: LabelChunkTraceRequest<SpatialDataLabelLevel>,
    ): SpatialDataLabelTraceRequest => {
      const { level } = request
      const indices = planeIndices(level, request.plane ?? {})

      return {
        ...request,
        coords: level.array.shape.map((_size, axis) => {
          if (axis === level.xAxis) return request.col
          if (axis === level.yAxis) return request.row
          const fixed = indices.find((index) => index.axis === axis)
          return fixed === undefined
            ? 0
            : Math.floor(fixed.index / (level.array.chunks[axis] ?? 1))
        }),
        fixedAxes: indices.map((fixed) => ({
          axis: fixed.axis,
          index: fixed.index % (level.array.chunks[fixed.axis] ?? 1),
        })),
      }
    }
    const planeKey = (level: SpatialDataLabelLevel, plane: ImagePyramidPlane) =>
      planeIndices(level, plane)
        .map((fixed) => `${fixed.axis.toString()}=${fixed.index.toString()}`)
        .join(',')
    super(levels, toTarget, (request) => tracer(chunkRequest(request)), {
      ...(options.maxTraceCacheBytes === undefined
        ? {}
        : { maxTraceCacheBytes: options.maxTraceCacheBytes }),
      planeKey,
      followsPlanes: base?.zAxis !== undefined || base?.tAxis !== undefined,
      planeNotice: (plane) =>
        base === undefined ? undefined : labelPlaneNotice(base, plane, imageZPlanes),
      ...(options.pixelSize === undefined ? {} : { pixelSize: options.pixelSize }),
    })
    this.readIds = options.idReader ?? defaultLabelIdReader()
    this.maxIdCacheBytes = options.maxIdCacheBytes ?? DEFAULT_MAX_ID_CACHE_BYTES
    this.chunkRequest = chunkRequest
    this.planeKeyOf = planeKey
  }

  // One chunk of a level as label ids, at the image's `plane` for labels that
  // follow it. Chunks are kept, so drawing them in another colour reads
  // nothing again. A read is shared by every caller and runs under the first
  // one's signal, so, as with traces, one that fails because another caller
  // cancelled it is made again under this caller's.
  async ids(
    level: number,
    col: number,
    row: number,
    options: { readonly signal?: AbortSignal; readonly plane?: ImagePyramidPlane } = {},
  ): Promise<SpatialDataLabelIdChunk> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.sharedIds(level, col, row, options.signal, options.plane ?? {})
      } catch (error) {
        if (
          (error as { readonly name?: unknown } | null)?.name !== 'AbortError' ||
          options.signal?.aborted === true ||
          attempt >= FOREIGN_ABORT_RETRIES
        ) {
          throw error
        }
      }
    }
  }

  // The window of a level's pixels a chunk covers; edge chunks are cut to
  // the level.
  chunkWindow(
    level: number,
    col: number,
    row: number,
  ): {
    readonly x0: number
    readonly y0: number
    readonly width: number
    readonly height: number
  } {
    const meta = this.levels[level]

    if (meta === undefined) {
      throw new Error(`SpatialData labels level ${level.toString()} does not exist.`)
    }

    const x0 = col * meta.chunkWidth
    const y0 = row * meta.chunkHeight

    return {
      x0,
      y0,
      width: Math.max(0, Math.min(meta.chunkWidth, meta.width - x0)),
      height: Math.max(0, Math.min(meta.chunkHeight, meta.height - y0)),
    }
  }

  private sharedIds(
    level: number,
    col: number,
    row: number,
    signal: AbortSignal | undefined,
    plane: ImagePyramidPlane,
  ): Promise<SpatialDataLabelIdChunk> {
    const meta = this.levels[level]

    if (meta === undefined) {
      return Promise.reject(
        new Error(`SpatialData labels level ${level.toString()} does not exist.`),
      )
    }

    const planeKey = this.planeKeyOf(meta, plane)
    const key = `${level.toString()}/${col.toString()}/${row.toString()}@${planeKey}`
    const existing = this.idChunks.get(key)

    if (existing !== undefined) {
      // Refresh recency.
      this.idChunks.delete(key)
      this.idChunks.set(key, existing)
      return existing
    }

    const window = this.chunkWindow(level, col, row)
    const promise = this.readIds(
      this.chunkRequest({
        level: meta,
        col,
        row,
        ...window,
        ...(signal === undefined ? {} : { signal }),
        plane,
      }),
    ).then(
      (packed): SpatialDataLabelIdChunk => {
        const approximateBytes = packed.slots.byteLength + packed.labels.byteLength
        this.idChunkBytes.set(key, approximateBytes)
        this.cachedIdBytes += approximateBytes
        this.evictIdChunks()
        return {
          ...packed,
          level,
          col,
          row,
          x0: window.x0,
          y0: window.y0,
          approximateBytes,
        }
      },
      (error: unknown) => {
        this.idChunks.delete(key)
        throw error
      },
    )
    this.idChunks.set(key, promise)
    return promise
  }

  private evictIdChunks(): void {
    for (const [key] of this.idChunks) {
      if (this.cachedIdBytes <= this.maxIdCacheBytes || this.idChunks.size <= 1) {
        return
      }

      const bytes = this.idChunkBytes.get(key)

      // Still loading.
      if (bytes === undefined) {
        continue
      }

      this.idChunks.delete(key)
      this.idChunkBytes.delete(key)
      this.cachedIdBytes -= bytes
    }
  }

  // `zarrFormat` undefined reads either format.
  static async open(
    store: zarr.Readable,
    zarrFormat: 2 | 3 | undefined,
    elementPath: string,
    attrs: Readonly<Record<string, unknown>>,
    toTarget: Affine2D,
    options: {
      readonly tracer?: SpatialDataLabelTracer
      readonly idReader?: SpatialDataLabelIdReader
      readonly pixelSize?: LabelPixelSize
    } = {},
  ): Promise<SpatialDataLabelsReader> {
    const multiscale = firstMultiscale(attrs)
    const axes = axisNames(multiscale?.axes)
    const axisTypes = axisTypeNames(multiscale?.axes)
    const datasets = Array.isArray(multiscale?.datasets) ? multiscale.datasets : []
    const levels: SpatialDataLabelLevel[] = []
    let baseScale: { readonly x: number; readonly y: number } | null = null

    for (const dataset of datasets) {
      const record = recordOrNull(dataset)
      const path = typeof record?.path === 'string' ? record.path : undefined

      if (path === undefined) {
        continue
      }

      const location = zarr.root(store).resolve(`${elementPath}/${path}`)
      const array =
        zarrFormat === 3
          ? await zarr.open.v3(location, { kind: 'array' })
          : zarrFormat === 2
            ? await zarr.open.v2(location, { kind: 'array' })
            : await zarr.open(location, { kind: 'array' })
      const names =
        axes.length === array.shape.length
          ? axes
          : array.shape.length === 2
            ? ['y', 'x']
            : array.shape.map((_size, index) =>
                index === array.shape.length - 1
                  ? 'x'
                  : index === array.shape.length - 2
                    ? 'y'
                    : `d${index}`,
              )
      const xAxis = names.indexOf('x')
      const yAxis = names.indexOf('y')
      const zAxis = names.findIndex((name) => name.toLowerCase() === 'z')
      const tAxis = names.findIndex(
        (name, index) =>
          name.toLowerCase() === 't' || axisTypes[index]?.toLowerCase() === 'time',
      )

      if (xAxis < 0 || yAxis < 0) {
        continue
      }

      const scale = datasetScale(record?.coordinateTransformations, names)
      baseScale ??= scale
      levels.push({
        array,
        width: array.shape[xAxis] ?? 0,
        height: array.shape[yAxis] ?? 0,
        chunkWidth: array.chunks[xAxis] ?? 1,
        chunkHeight: array.chunks[yAxis] ?? 1,
        xAxis,
        yAxis,
        ...(zAxis < 0 ? {} : { zAxis }),
        ...(tAxis < 0 ? {} : { tAxis }),
        // Level 0 defines the element coordinates.
        scaleX: scale.x / baseScale.x,
        scaleY: scale.y / baseScale.y,
      })
    }

    return new SpatialDataLabelsReader(levels, toTarget, options)
  }
}

function labelEdges(
  trace: SpatialDataLabelChunkTrace,
  index: number | undefined,
): Float64Array {
  return index === undefined
    ? new Float64Array(0)
    : trace.edges.subarray(
        trace.edgeOffsets[index] ?? 0,
        trace.edgeOffsets[index + 1] ?? 0,
      )
}

function sameTraces(
  left: readonly SpatialDataLabelChunkTrace[],
  right: readonly SpatialDataLabelChunkTrace[],
): boolean {
  return (
    left.length === right.length && left.every((trace, index) => trace === right[index])
  )
}

// A label image in its own OME-Zarr store (or the first series of a
// bioformats2raw store), such as the segmentation WebAtlas publishes next to a
// section's AnnData. Outlines come back in its level-0 pixels.
// With `store`, read from that store (a picked folder) in place of `url`.
export async function openOmeZarrLabels(
  url: string,
  options: {
    readonly signal?: AbortSignal
    readonly tracer?: SpatialDataLabelTracer
    readonly store?: zarr.AsyncReadable
  } = {},
): Promise<SpatialDataLabelsReader> {
  const { openOmeZarrMultiscaleGroup } = await import('../zarr/omeZarrLoader')
  const group = await openOmeZarrMultiscaleGroup(url, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.store === undefined ? {} : { store: options.store }),
  })

  return SpatialDataLabelsReader.open(
    group.store,
    undefined,
    group.path,
    group.attrs,
    IDENTITY_AFFINE,
    {
      pixelSize: omeZarrLabelPixelSize(group.attrs),
      ...(options.tracer === undefined ? {} : { tracer: options.tracer }),
    },
  )
}

// The pixel size an OME-Zarr label image records: its x and y axes' length
// unit times the scale of its first level. Units are needed, since a scale
// alone says nothing of length (bioformats2raw writes a scale of 1 where it
// has no pixel size), and a transformation other than a scale means the pixel
// grid is not simply the size of its pixels, so nothing is read from one.
export function omeZarrLabelPixelSize(
  attrs: Readonly<Record<string, unknown>>,
): LabelPixelSize {
  const multiscale = firstMultiscale(attrs)
  const axes = Array.isArray(multiscale?.axes) ? multiscale.axes : []
  const names = axisNames(axes)
  const spatial = (['x', 'y'] as const).map((name) => ({
    name,
    index: names.indexOf(name),
  }))
  const unrecorded = (reason: string): LabelPixelSize => ({ recorded: false, reason })
  const multipliers: number[] = []

  for (const { name, index } of spatial) {
    const unit = recordOrNull(axes[index])?.unit
    const multiplier =
      typeof unit === 'string' ? micrometersPerLengthUnit(unit) : undefined

    if (multiplier === undefined) {
      return unrecorded(
        typeof unit === 'string'
          ? `its ${name} axis has the unit "${unit}", which is not a known length`
          : `its ${name} axis declares no unit`,
      )
    }

    multipliers.push(multiplier)
  }

  const first = Array.isArray(multiscale?.datasets) ? multiscale.datasets[0] : undefined
  const transformations = [
    multiscale?.coordinateTransformations,
    recordOrNull(first)?.coordinateTransformations,
  ]
    .filter(Array.isArray)
    .flat() as unknown[]
  const scale = [1, 1]
  let scaled = false

  for (const transformation of transformations) {
    const record = recordOrNull(transformation)
    const type = record?.type

    if (type === 'scale') {
      const factors = spatial.map(({ index }) =>
        Array.isArray(record?.scale) ? record.scale[index] : undefined,
      )

      if (!factors.every((factor) => typeof factor === 'number' && factor > 0)) {
        return unrecorded('its scale is not a positive number for x and y')
      }

      factors.forEach((factor, axis) => {
        scale[axis] = (scale[axis] ?? 1) * (factor as number)
      })
      scaled = true
    } else if (type !== 'identity' && !isZeroTranslation(record)) {
      return unrecorded(
        `it has a coordinate transformation of type "${typeof type === 'string' ? type : 'unnamed'}", which is not applied`,
      )
    }
  }

  return scaled
    ? {
        recorded: true,
        x: (scale[0] ?? 1) * (multipliers[0] ?? 1),
        y: (scale[1] ?? 1) * (multipliers[1] ?? 1),
      }
    : unrecorded('it lists no scale for its pixels')
}

function isZeroTranslation(record: Record<string, unknown> | null): boolean {
  return (
    record?.type === 'translation' &&
    Array.isArray(record.translation) &&
    record.translation.every((offset) => offset === 0)
  )
}

export function invertAffine(affine: Affine2D): Affine2D {
  const determinant = affine.a * affine.e - affine.b * affine.d

  if (!Number.isFinite(determinant) || determinant === 0) {
    throw new Error('SpatialData labels transformation is not invertible.')
  }

  return {
    a: affine.e / determinant,
    b: -affine.b / determinant,
    c: (affine.b * affine.f - affine.e * affine.c) / determinant,
    d: -affine.d / determinant,
    e: affine.a / determinant,
    f: (affine.d * affine.c - affine.a * affine.f) / determinant,
  }
}

function datasetScale(
  transformations: unknown,
  axes: readonly string[],
): { readonly x: number; readonly y: number } {
  let x = 1
  let y = 1

  if (Array.isArray(transformations)) {
    for (const transformation of transformations) {
      const record = recordOrNull(transformation)

      if (record?.type !== 'scale' || !Array.isArray(record.scale)) {
        continue
      }

      const scaleX = record.scale[axes.indexOf('x')]
      const scaleY = record.scale[axes.indexOf('y')]
      x *= typeof scaleX === 'number' && scaleX > 0 ? scaleX : 1
      y *= typeof scaleY === 'number' && scaleY > 0 ? scaleY : 1
    }
  }

  return { x, y }
}

function firstMultiscale(
  attrs: Readonly<Record<string, unknown>>,
): Record<string, unknown> | null {
  const root = recordOrNull(attrs.ome) ?? attrs
  return Array.isArray(root.multiscales) ? recordOrNull(root.multiscales[0]) : null
}

function axisNames(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.map((axis) =>
        typeof axis === 'string' ? axis : String(recordOrNull(axis)?.name ?? ''),
      )
    : []
}

function axisTypeNames(value: unknown): readonly (string | undefined)[] {
  return Array.isArray(value)
    ? value.map((axis) => {
        const type = recordOrNull(axis)?.type
        return typeof type === 'string' ? type : undefined
      })
    : []
}

// Says when the labels have fewer time points or z planes than `plane` asks
// for (plan 28-D9). Z planes stretched over the image's are never short.
function labelPlaneNotice(
  base: SpatialDataLabelLevel,
  plane: ImagePyramidPlane,
  imageZPlanes: number | undefined,
): string | undefined {
  const notices = [
    { axis: base.tAxis, index: plane.t, name: 'time points' },
    {
      axis: imageZPlanes === undefined ? base.zAxis : undefined,
      index: plane.z,
      name: 'z planes',
    },
  ].flatMap(({ axis, index, name }) => {
    const size = axis === undefined ? undefined : base.array.shape[axis]
    return size === undefined || index === undefined || index < size
      ? []
      : [`The labels have ${size.toLocaleString()} ${name}; later ones show the last.`]
  })

  return notices.length === 0 ? undefined : notices.join(' ')
}

// The index on each of a level's z and t axes for an image plane (plan
// 28-D9): clamped to the labels' own planes, and scaled on a level
// downsampled along the axis, as the image loader does. An axis the image
// does not give reads its first plane. With `imageZPlanes`, the labels' z
// planes cover the image's as a mask covers it in x and y, so an image plane
// reads the label plane at its middle.
function labelPlaneIndices(
  level: SpatialDataLabelLevel,
  base: SpatialDataLabelLevel,
  plane: ImagePyramidPlane,
  imageZPlanes: number | undefined,
): readonly LabelFixedAxis[] {
  const indices: LabelFixedAxis[] = []

  for (const [axis, requested, imagePlanes] of [
    [level.tAxis, plane.t, undefined],
    [level.zAxis, plane.z, imageZPlanes],
  ] as const) {
    if (axis === undefined) {
      continue
    }

    const baseSize = base.array.shape[axis] ?? 1
    const size = level.array.shape[axis] ?? 1
    const rounded = Math.max(0, Math.round(requested ?? 0))
    const index =
      imagePlanes === undefined || imagePlanes === baseSize
        ? Math.min(rounded, baseSize - 1)
        : Math.min(
            baseSize - 1,
            Math.floor(
              ((Math.min(rounded, imagePlanes - 1) + 0.5) * baseSize) / imagePlanes,
            ),
          )

    indices.push({
      axis,
      index:
        size === baseSize
          ? index
          : Math.min(size - 1, Math.floor((index * size) / baseSize)),
    })
  }

  return indices
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
