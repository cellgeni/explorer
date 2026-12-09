import { createWorkerTileDecoder } from '../workers/tileDecodePool'
import type { DisplayWindow } from '../codecs/jpeg2000'
import type { TiffTileDecodeMetadata } from '../codecs/tiffTile'
import type { BBox, ImagePixels } from '../data/coords'
import type { ImagePyramidTileFetchOptions } from '../data/imagePyramid'
import { releaseTileRaster, tileRasterBytes, type TileRaster } from '../data/tileRaster'
import type { TileRasterDecoder } from '../workers/tileDecodePool'
import { abortError, isAbortError, throwIfAborted } from '../utils/abort'
import { LiveInstances, registerMemoryReporter } from '../data/memoryTelemetry'

export interface TileSource {
  tileBounds(level: number, col: number, row: number): BBox
  tileSourceSize(level: number, col: number, row: number): TileSourceSize
  fetchTileBytes?(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
    options?: ImagePyramidTileFetchOptions,
  ): Promise<Uint8Array>
  tileDecodeOptions?(level: number, col: number, row: number): TiffTileDecodeMetadata
  loadTile?(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<TileRaster>
}

export interface TileSourceSize {
  readonly width: ImagePixels
  readonly height: ImagePixels
}

export interface TileCacheOptions {
  readonly maxTiles?: number
  readonly decodeTile?: TileRasterDecoder
  readonly onError?: (error: Error) => void
  readonly onEvict?: (evictedTileCount: number) => void
}

export type TileCacheEntry = TileLoadingEntry | TileReadyEntry | TileErrorEntry

export interface TileLoadingEntry {
  readonly state: 'loading'
  readonly bounds: BBox
  readonly promise: Promise<TileCacheEntry>
  readonly signal?: AbortSignal
}

export interface TileReadyEntry {
  readonly state: 'ready'
  readonly level: number
  readonly bounds: BBox
  readonly raster: TileRaster
  readonly sourceWidth: ImagePixels
  readonly sourceHeight: ImagePixels
}

export interface TileErrorEntry {
  readonly state: 'error'
  readonly bounds: BBox
  readonly error: Error
  // Failed reads of the tile in a row, and when a request may read it again
  // (Date.now() ms). Left out on cancels, and retryAt once the retries are
  // spent.
  readonly failures?: number
  readonly retryAt?: number
}

// After a failed read, a request reads the tile again once each of these has
// passed: a dropped connection, a 503 or a decode-worker reset is often gone a
// moment later. The error is reported once they are spent, and the tile then
// keeps it until it is evicted or the cache cleared.
export const TILE_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000]

export interface ReadyTile {
  readonly id: string
  readonly level: number
  readonly raster: TileRaster
  readonly bounds: BBox
  readonly sourceWidth: ImagePixels
  readonly sourceHeight: ImagePixels
}

interface CachedTileKey {
  readonly level: number
  readonly col: number
  readonly row: number
  readonly key: string
}

// Every tile cache, for the memory table (O20): a decoded tile holds its
// samples as decoded, or an RGBA bitmap.
const liveTileCaches = new LiveInstances<TileCache>()
registerMemoryReporter('Image tiles', () => {
  let entries = 0
  let bytes = 0

  for (const cache of liveTileCaches) {
    const held = cache.heldTiles()
    entries += held.tiles
    bytes += held.bytes
  }

  return { entries, workers: 0, bytes }
})

// The decoded tiles of one image channel. Tiles are kept as decoded, before
// any window or colour, so one cache serves the channel in every window and
// colour it is drawn in (B1).
export class TileCache {
  private readonly cache = new Map<string, TileCacheEntry>()
  private readonly order: string[] = []
  private readonly maxTiles: number
  private readonly decodeTile: TileRasterDecoder
  private readonly onError: (error: Error) => void
  private readonly onEvict: (evictedTileCount: number) => void
  private firstTileWindow: DisplayWindow | undefined
  private widestTileWindow: DisplayWindow | undefined

  constructor(options: TileCacheOptions = {}) {
    this.maxTiles = options.maxTiles ?? 150
    this.decodeTile = options.decodeTile ?? createWorkerTileDecoder()
    this.onError = options.onError ?? noop
    this.onEvict = options.onEvict ?? noopNumber
    liveTileCaches.add(this)
  }

  // The window of a channel that has none (a plain TIFF): the first decoded
  // tile's, so that every tile is drawn in one window rather than each
  // stretching its own contrast. Undefined until a tile of samples is read.
  get autoWindow(): DisplayWindow | undefined {
    return this.firstTileWindow
  }

  // The window of a channel drawn before auto-contrast sets its own (a
  // link's or manifest's provisionalContrast): the darkest 2nd percentile and
  // the brightest 98th of the tiles decoded so far. It widens as tiles come,
  // so a first tile of background does not stretch its noise over the
  // others. Undefined until a tile of samples is read.
  get loadedWindow(): DisplayWindow | undefined {
    return this.widestTileWindow
  }

  key(level: number, col: number, row: number): string {
    return `${level}:${col}:${row}`
  }

  get(level: number, col: number, row: number): TileCacheEntry | undefined {
    return this.cache.get(this.key(level, col, row))
  }

  async request(
    loader: TileSource,
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
    fetchOptions?: ImagePyramidTileFetchOptions,
  ): Promise<TileCacheEntry> {
    const key = this.key(level, col, row)
    const existing = this.cache.get(key)
    const failures = existing?.state === 'error' ? (existing.failures ?? 0) : 0

    if (existing !== undefined) {
      if (
        (existing.state === 'loading' && existing.signal?.aborted) ||
        (existing.state === 'error' &&
          existing.retryAt !== undefined &&
          Date.now() >= existing.retryAt)
      ) {
        this.cache.delete(key)
        this.removeFromOrder(key)
      } else {
        this.touch(key)
        return existing.state === 'loading' ? existing.promise : existing
      }
    }

    if (signal?.aborted) {
      return {
        state: 'error',
        bounds: loader.tileBounds(level, col, row),
        error: abortError(signal),
      }
    }

    const bounds = loader.tileBounds(level, col, row)
    const sourceSize = loader.tileSourceSize(level, col, row)
    const promise = this.load(
      loader,
      { level, col, row, key },
      failures,
      bounds,
      sourceSize,
      signal,
      fetchOptions,
    )
    const entry: TileLoadingEntry = {
      state: 'loading',
      bounds,
      promise,
      ...(signal === undefined ? {} : { signal }),
    }

    this.cache.set(key, entry)
    this.order.push(key)
    this.evict()

    return promise
  }

  readyTiles(bbox: BBox, level?: number): readonly ReadyTile[] {
    const ready: ReadyTile[] = []

    for (const [id, entry] of this.cache.entries()) {
      if (
        entry.state !== 'ready' ||
        (level !== undefined && entry.level !== level) ||
        !bboxesOverlap(entry.bounds, bbox)
      ) {
        continue
      }

      ready.push({
        id,
        level: entry.level,
        raster: entry.raster,
        bounds: entry.bounds,
        sourceWidth: entry.sourceWidth,
        sourceHeight: entry.sourceHeight,
      })
    }

    return ready
  }

  // Pixels of the decoded tiles held, for a limit over several caches.
  readyPixels(): number {
    let pixels = 0

    for (const entry of this.cache.values()) {
      if (entry.state === 'ready') {
        pixels += entry.sourceWidth * entry.sourceHeight
      }
    }

    return pixels
  }

  // The decoded tiles held, and their bytes.
  heldTiles(): { readonly tiles: number; readonly bytes: number } {
    let tiles = 0
    let bytes = 0

    for (const entry of this.cache.values()) {
      if (entry.state === 'ready') {
        tiles += 1
        bytes += tileRasterBytes(entry.raster)
      }
    }

    return { tiles, bytes }
  }

  clear(): void {
    for (const entry of this.cache.values()) {
      if (entry.state === 'ready') {
        releaseTileRaster(entry.raster)
      }
    }

    this.cache.clear()
    this.order.splice(0)
    this.firstTileWindow = undefined
    this.widestTileWindow = undefined
  }

  private async load(
    loader: TileSource,
    { level, col, row, key }: CachedTileKey,
    failures: number,
    bounds: BBox,
    sourceSize: TileSourceSize,
    signal?: AbortSignal,
    fetchOptions?: ImagePyramidTileFetchOptions,
  ): Promise<TileCacheEntry> {
    try {
      throwIfAborted(signal)
      const raster =
        loader.loadTile === undefined
          ? await this.decodeFetchedTile(
              loader,
              level,
              col,
              row,
              signal,
              this.uncachedFetchOptions(level, fetchOptions),
            )
          : await loader.loadTile(level, col, row, signal)

      if (signal?.aborted) {
        releaseTileRaster(raster)
        throw abortError(signal)
      }

      if (!this.isCurrentLoading(key, signal)) {
        releaseTileRaster(raster)
        return {
          state: 'error',
          bounds,
          error: new Error(`Tile ${key} was evicted before decode completed.`),
        }
      }

      const ready: TileReadyEntry = {
        state: 'ready',
        level,
        bounds,
        raster,
        sourceWidth: sourceSize.width,
        sourceHeight: sourceSize.height,
      }

      if (raster.kind === 'samples') {
        this.firstTileWindow ??= { lo: raster.lo, hi: raster.hi }
        this.widestTileWindow = widerWindow(this.widestTileWindow, raster)
      }

      this.cache.set(key, ready)
      this.touch(key)
      this.evict()
      return ready
    } catch (cause) {
      // A read that fails after the tile was cancelled is a cancel, whatever
      // error the fetcher gave for it.
      const error =
        signal?.aborted === true
          ? abortError(signal)
          : cause instanceof Error
            ? cause
            : new Error(String(cause))

      if (isAbortError(error)) {
        if (this.isCurrentLoading(key, signal)) {
          this.cache.delete(key)
          this.removeFromOrder(key)
        }

        return { state: 'error', bounds, error }
      }

      const failed = failedTile(bounds, error, failures + 1)

      // A tile evicted while it loaded keeps nothing, nor overwrites a newer
      // read of it.
      if (!this.isCurrentLoading(key, signal)) {
        return failed
      }

      this.cache.set(key, failed)
      if (failed.retryAt === undefined) {
        this.onError(error)
      }
      return failed
    }
  }

  private touch(key: string): void {
    this.removeFromOrder(key)

    this.order.push(key)
  }

  private removeFromOrder(key: string): void {
    const index = this.order.indexOf(key)

    if (index >= 0) {
      this.order.splice(index, 1)
    }
  }

  // The least recently used tiles go first, but not one still being read:
  // its read would be thrown away when it came, and a screenshot that waits
  // for it would fail (a11y-ui review ISS-130). While reads fill the cache it
  // holds more than its limit, as many more as are being read; the tile just
  // touched always stays.
  private evict(): void {
    let evictedTileCount = 0
    let index = 0

    while (this.order.length > this.maxTiles && index < this.order.length - 1) {
      const key = this.order[index]
      const entry = key === undefined ? undefined : this.cache.get(key)

      if (entry?.state === 'loading') {
        index += 1
        continue
      }

      this.order.splice(index, 1)
      if (entry?.state === 'ready') {
        releaseTileRaster(entry.raster)
      }
      if (key !== undefined) this.cache.delete(key)
      evictedTileCount += 1
    }

    if (evictedTileCount > 0) {
      this.onEvict(evictedTileCount)
    }
  }

  private isCurrentLoading(key: string, signal: AbortSignal | undefined): boolean {
    const entry = this.cache.get(key)
    return entry?.state === 'loading' && entry.signal === signal
  }

  // Tiles this cache holds, loading or loaded, are not worth reading again
  // with another tile.
  private uncachedFetchOptions(
    level: number,
    options: ImagePyramidTileFetchOptions | undefined,
  ): ImagePyramidTileFetchOptions | undefined {
    if (options?.upcoming === undefined) {
      return options
    }

    return {
      ...options,
      upcoming: options.upcoming.filter(
        (tile) => !this.cache.has(this.key(level, tile.col, tile.row)),
      ),
    }
  }

  private async decodeFetchedTile(
    loader: TileSource,
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
    fetchOptions?: ImagePyramidTileFetchOptions,
  ): Promise<TileRaster> {
    if (loader.fetchTileBytes === undefined) {
      throw new Error('Tile source does not expose tile bytes or decoded tiles.')
    }

    const bytes = await loader.fetchTileBytes(level, col, row, signal, fetchOptions)
    throwIfAborted(signal)
    return this.decodeTile(bytes, loader.tileDecodeOptions?.(level, col, row) ?? {})
  }
}

function bboxesOverlap(a: BBox, b: BBox): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

function failedTile(bounds: BBox, error: Error, failures: number): TileErrorEntry {
  const delay = TILE_RETRY_DELAYS_MS[failures - 1]

  return {
    state: 'error',
    bounds,
    error,
    failures,
    ...(delay === undefined ? {} : { retryAt: Date.now() + delay }),
  }
}

function noop(): void {}

function noopNumber(): void {}

function widerWindow(
  window: DisplayWindow | undefined,
  tile: DisplayWindow,
): DisplayWindow {
  if (window === undefined) {
    return { lo: tile.lo, hi: tile.hi }
  }

  return tile.lo < window.lo || tile.hi > window.hi
    ? { lo: Math.min(window.lo, tile.lo), hi: Math.max(window.hi, tile.hi) }
    : window
}
