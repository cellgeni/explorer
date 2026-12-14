import {
  invertPlacement,
  placeFrameBbox,
  placeFramePoint,
  type BBox,
  type ImageFramePlacement,
} from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { TileRasterSamples } from '../../data/tileRaster'
import { TileCache, type TileReadyEntry } from '../../tiff/tileCache'
import type { TileRasterDecoder } from '../../workers/tileDecodePool'
import { throwIfAborted } from '../../utils/abort'
import { readTileWithRetries } from '../screenshot/screenshotImage'
import {
  screenshotImageLevel,
  screenshotImageTiles,
  type ScreenshotSize,
} from '../screenshot/screenshotPlan'
import { stackImageViewState } from './stackImageModel'

// One channel of an image at the size of its collection preview, as read,
// before any window or colour: the preview colours it again whenever the
// main view's channels change, without reading it again. Each pixel is the
// mean of the samples under it, at the level of the pyramid a picture this
// size needs.

export type PreviewChannelRaster =
  // One sample a pixel, row by row, in the image's own type: a pixel no tile
  // covers is 0, or NaN for floats.
  | { readonly kind: 'samples'; readonly values: TileRasterSamples }
  // An RGB channel (H&E), drawn as stored: alpha 0 where no tile covers.
  | { readonly kind: 'rgba'; readonly rgba: Uint8ClampedArray }

// Tile requests in flight for one channel, as MorphologyCanvas's default.
const RASTER_TILE_REQUESTS = 4
// Tiles named as coming next to each read, as the screenshot's.
const UPCOMING_TILES = 8
// Samples taken across a picture pixel, at most, each way: a level up to four
// times finer than the picture is averaged, not skipped.
const MAX_SUBSAMPLES = 4

export interface PreviewChannelRasterOptions {
  readonly signal: AbortSignal
  readonly decodeTile?: TileRasterDecoder
  readonly waitUntil?: (time: number, signal: AbortSignal) => Promise<void>
  // An RGB tile's pixels; tests pass their own.
  readonly bitmapPixels?: (
    bitmap: ImageBitmap,
    width: number,
    height: number,
  ) => Uint8ClampedArray
}

// The level a picture of `frame` over `extent` reads: the screenshot's choice
// for its zoom.
export function previewRasterLevel(
  loader: Pick<ImagePyramidLoader, 'bestLevel'>,
  extent: BBox,
  frame: ScreenshotSize,
): number {
  return screenshotImageLevel(
    loader,
    stackImageViewState(extent, frame.width, frame.height).zoom,
    1,
  )
}

// Reads every tile of one channel under the extent at the picture's level,
// and averages them into a raster of the frame's size.
export async function readPreviewChannelRaster(
  loader: ImagePyramidLoader,
  extent: BBox,
  frame: ScreenshotSize,
  options: PreviewChannelRasterOptions,
): Promise<PreviewChannelRaster> {
  const { signal } = options
  const viewState = stackImageViewState(extent, frame.width, frame.height)
  const level = screenshotImageLevel(loader, viewState.zoom, 1)
  const tiles = screenshotImageTiles(loader, level, viewState, frame, {
    x: 0,
    y: 0,
    ...frame,
  })
  const accumulator = new PreviewRasterAccumulator(
    extent,
    frame,
    loader.placement,
    previewSubsamples(loader, level, extent, frame),
    options.bitmapPixels ?? bitmapPixels,
  )
  const cache = new TileCache({
    maxTiles: RASTER_TILE_REQUESTS * 2 + UPCOMING_TILES,
    ...(options.decodeTile === undefined ? {} : { decodeTile: options.decodeTile }),
  })
  let next = 0
  const work = async () => {
    while (next < tiles.length) {
      const index = next
      next += 1
      const tile = tiles[index]
      if (tile === undefined) return

      const entry = await readTileWithRetries(cache, loader, level, tile, {
        signal,
        upcoming: tiles.slice(index + 1, index + 1 + UPCOMING_TILES),
        ...(options.waitUntil === undefined ? {} : { waitUntil: options.waitUntil }),
      })
      throwIfAborted(signal)
      accumulator.add(entry)
    }
  }

  try {
    await Promise.all(
      Array.from(
        { length: Math.max(1, Math.min(RASTER_TILE_REQUESTS, tiles.length)) },
        work,
      ),
    )
  } finally {
    cache.clear()
  }

  return accumulator.finish()
}

// Samples each way across a picture pixel: as many as the level has pixels
// across it, up to MAX_SUBSAMPLES.
function previewSubsamples(
  loader: Pick<ImagePyramidLoader, 'tileBounds' | 'tileSourceSize'>,
  level: number,
  extent: BBox,
  frame: ScreenshotSize,
): number {
  const bounds = loader.tileBounds(level, 0, 0)
  const size = loader.tileSourceSize(level, 0, 0)
  const levelPixel = (bounds.maxX - bounds.minX) / size.width
  const picturePixel = (extent.maxX - extent.minX) / frame.width
  const across = Math.ceil(picturePixel / levelPixel - 1e-6)

  return Number.isFinite(across) ? Math.min(MAX_SUBSAMPLES, Math.max(1, across)) : 1
}

// Sums the samples of each tile under each picture pixel as the tiles
// arrive, so no more than a few tiles are held at once.
export class PreviewRasterAccumulator {
  private readonly sums: Float64Array
  // For RGB tiles: green and blue; `sums` holds red.
  private greens: Float64Array | null = null
  private blues: Float64Array | null = null
  private readonly counts: Uint8Array
  private sampleType: 'uint8' | 'uint16' | 'float32' | null = null
  private readonly pixelWidth: number
  private readonly pixelHeight: number
  // Takes picture points back to the image's frame.
  private readonly unplacement: ImageFramePlacement | undefined

  constructor(
    private readonly extent: BBox,
    private readonly frame: ScreenshotSize,
    private readonly placement: ImageFramePlacement | undefined,
    private readonly subsamples: number,
    private readonly readBitmap: (
      bitmap: ImageBitmap,
      width: number,
      height: number,
    ) => Uint8ClampedArray = bitmapPixels,
  ) {
    const pixels = frame.width * frame.height
    this.sums = new Float64Array(pixels)
    this.counts = new Uint8Array(pixels)
    this.pixelWidth = (extent.maxX - extent.minX) / frame.width
    this.pixelHeight = (extent.maxY - extent.minY) / frame.height
    this.unplacement = placement === undefined ? undefined : invertPlacement(placement)
  }

  add(entry: Pick<TileReadyEntry, 'bounds' | 'raster' | 'sourceWidth' | 'sourceHeight'>) {
    const { bounds, raster, sourceWidth, sourceHeight } = entry
    if (raster.kind === 'empty') return

    let sample: (pixel: number, into: number) => void

    if (raster.kind === 'samples') {
      const { samples } = raster
      this.sampleType ??=
        samples instanceof Uint8Array
          ? 'uint8'
          : samples instanceof Uint16Array
            ? 'uint16'
            : 'float32'
      sample = (pixel, into) => {
        const value = samples[pixel] ?? Number.NaN
        if (!Number.isFinite(value)) return
        this.sums[into] = (this.sums[into] ?? 0) + value
        this.counts[into] = (this.counts[into] ?? 0) + 1
      }
    } else {
      const rgba = this.readBitmap(raster.bitmap, raster.width, raster.height)
      const greens = (this.greens ??= new Float64Array(this.sums.length))
      const blues = (this.blues ??= new Float64Array(this.sums.length))
      sample = (pixel, into) => {
        const offset = pixel * 4
        this.sums[into] = (this.sums[into] ?? 0) + (rgba[offset] ?? 0)
        greens[into] = (greens[into] ?? 0) + (rgba[offset + 1] ?? 0)
        blues[into] = (blues[into] ?? 0) + (rgba[offset + 2] ?? 0)
        this.counts[into] = (this.counts[into] ?? 0) + 1
      }
    }

    const { extent, frame, placement, subsamples, unplacement } = this
    const placed = placement === undefined ? bounds : placeFrameBbox(placement, bounds)
    const left = clamp(
      Math.floor((placed.minX - extent.minX) / this.pixelWidth),
      frame.width,
    )
    const right = clamp(
      Math.ceil((placed.maxX - extent.minX) / this.pixelWidth),
      frame.width,
    )
    const top = clamp(
      Math.floor((placed.minY - extent.minY) / this.pixelHeight),
      frame.height,
    )
    const bottom = clamp(
      Math.ceil((placed.maxY - extent.minY) / this.pixelHeight),
      frame.height,
    )
    const tileWidth = bounds.maxX - bounds.minX
    const tileHeight = bounds.maxY - bounds.minY

    for (let row = top; row < bottom; row += 1) {
      for (let column = left; column < right; column += 1) {
        const into = row * frame.width + column

        for (let down = 0; down < subsamples; down += 1) {
          for (let across = 0; across < subsamples; across += 1) {
            const x =
              extent.minX + (column + (across + 0.5) / subsamples) * this.pixelWidth
            const y = extent.minY + (row + (down + 0.5) / subsamples) * this.pixelHeight
            const point =
              unplacement === undefined ? { x, y } : placeFramePoint(unplacement, x, y)
            if (
              point.x < bounds.minX ||
              point.x >= bounds.maxX ||
              point.y < bounds.minY ||
              point.y >= bounds.maxY
            ) {
              continue
            }

            const sourceColumn = Math.min(
              sourceWidth - 1,
              Math.floor(((point.x - bounds.minX) / tileWidth) * sourceWidth),
            )
            const sourceRow = Math.min(
              sourceHeight - 1,
              Math.floor(((point.y - bounds.minY) / tileHeight) * sourceHeight),
            )
            sample(sourceRow * raster.width + sourceColumn, into)
          }
        }
      }
    }
  }

  finish(): PreviewChannelRaster {
    const { counts, sums } = this
    const pixels = counts.length

    if (this.greens !== null && this.blues !== null) {
      const rgba = new Uint8ClampedArray(pixels * 4)
      for (let pixel = 0; pixel < pixels; pixel += 1) {
        const count = counts[pixel] ?? 0
        if (count === 0) continue
        rgba[pixel * 4] = (sums[pixel] ?? 0) / count
        rgba[pixel * 4 + 1] = (this.greens[pixel] ?? 0) / count
        rgba[pixel * 4 + 2] = (this.blues[pixel] ?? 0) / count
        rgba[pixel * 4 + 3] = 255
      }
      return { kind: 'rgba', rgba }
    }

    const values =
      this.sampleType === 'float32'
        ? new Float32Array(pixels).fill(Number.NaN)
        : this.sampleType === 'uint16'
          ? new Uint16Array(pixels)
          : new Uint8Array(pixels)
    const round = this.sampleType !== 'float32'

    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const count = counts[pixel] ?? 0
      if (count === 0) continue
      const mean = (sums[pixel] ?? 0) / count
      values[pixel] = round ? Math.round(mean) : mean
    }

    return { kind: 'samples', values }
  }
}

// The bytes a raster holds.
export function previewRasterBytes(raster: PreviewChannelRaster): number {
  return raster.kind === 'rgba' ? raster.rgba.byteLength : raster.values.byteLength
}

function clamp(value: number, max: number): number {
  return Math.min(max, Math.max(0, value))
}

function bitmapPixels(
  bitmap: ImageBitmap,
  width: number,
  height: number,
): Uint8ClampedArray {
  const canvas =
    typeof OffscreenCanvas === 'undefined'
      ? Object.assign(document.createElement('canvas'), { width, height })
      : new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d') as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (context === null) throw new Error('A 2D canvas is not available.')

  context.drawImage(bitmap, 0, 0)
  return context.getImageData(0, 0, width, height).data
}
