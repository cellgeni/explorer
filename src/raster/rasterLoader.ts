// PNG and JPEG images (plan 42). Neither format can be read in parts, so the
// file is fetched and decoded whole, in a worker, and kept in memory with
// halved levels made from it (rasterImage.ts). Tiles are cut from those
// levels as uncompressed TIFF tiles, which the tile decoders read as they
// read ND2, CZI and LIF tiles. A grey image is one channel; a colour image is
// one RGB channel drawn in its own colours, with alpha where the file has
// it. The pixel size is 1 µm: the resolution PNG and JPEG files record (pHYs,
// JFIF, Exif) is a print setting, 72 or 300 dpi most often, which taken as
// the pixel size makes a photograph a metre across; as for a plain TIFF's
// resolution tags, it is named in a notice and not used. A JPEG too large to
// decode whole is read at an eighth of its size: its levels start an eighth
// of the file's size, still placed in the file's pixels, with a notice.
import { TIFF_COMPRESSION_NONE, type TiffTileDecodeMetadata } from '../codecs/tiffTile'
import {
  imagePixels,
  micrometers,
  micrometersPerPixelY,
  tilesForBboxOnAxes,
  type BBox,
  type ImagePixels,
  type TileIndex,
  type UnitsDescriptor,
} from '../data/coords'
import { releaseWithDatasets } from '../data/datasetResources'
import { notifyFallback, type FallbackNotifier } from '../data/fallbackNotice'
import type { ImagePyramidChannelInfo, ImagePyramidLoader } from '../data/imagePyramid'
import { registerMemoryReporter } from '../data/memoryTelemetry'
import { waitForSharedLoad, type SharedLoad } from '../utils/sharedLoad'
import { readRasterImageInWorker, type RasterImageReader } from './rasterDecodeWorker'
import { RASTER_TILE_SIZE, type RasterImage, type RasterResolution } from './rasterImage'
import { rasterLevelBytes, type RasterLevel } from './rasterPixels'
import { isJpegUrl, isPngUrl, isRasterImageUrl } from './rasterUrl'

export { isJpegUrl, isPngUrl, isRasterImageUrl }

// Decoded images kept for opening again, for every file together; a file in
// use stays in memory with its loaders however many there are.
const CACHED_IMAGE_BYTES = 768 * 1024 * 1024
// A source pixel drawn larger than this many screen pixels asks for a finer
// level, as for TIFF pyramids.
const MAX_SOURCE_PIXEL_SCREEN_SIZE = 1.5
// The platform's byte order, which 16-bit samples are kept in.
const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

const openFiles = new Map<string, SharedLoad<RasterImage>>()
const imageBytes = new WeakMap<SharedLoad<RasterImage>, number>()
releaseWithDatasets(openFiles)

registerMemoryReporter('PNG and JPEG images', () => {
  let bytes = 0

  for (const load of openFiles.values()) {
    bytes += imageBytes.get(load) ?? 0
  }

  return { entries: openFiles.size, workers: 0, bytes }
})

// Tests open different fake files at one URL.
export function clearOpenRasterImages(): void {
  openFiles.clear()
}

export interface OpenRasterImageOptions {
  // Reads the file on this thread with this fetch.
  readonly fetcher?: typeof fetch
  readonly read?: RasterImageReader
  readonly maxDecodedBytes?: number
  // False skips the browser's JPEG decoder (tests).
  readonly browserDecoder?: boolean
  // Replaces the name of a grey image's channel.
  readonly channelName?: string
  // The bytes read so far, and the file's size when the host says it.
  readonly onProgress?: (received: number, total: number | undefined) => void
}

export async function openRasterImage(
  url: string,
  signal?: AbortSignal,
  onFallback?: FallbackNotifier,
  options: OpenRasterImageOptions = {},
): Promise<RasterImagePyramidLoader> {
  const sourceUrl = url.split('#')[0] ?? url
  const read = options.read ?? readRasterImageInWorker
  const image = await waitForSharedLoad(
    openFiles,
    sourceUrl,
    (loadSignal) =>
      read(sourceUrl, {
        signal: loadSignal,
        ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
        ...(options.maxDecodedBytes === undefined
          ? {}
          : { maxDecodedBytes: options.maxDecodedBytes }),
        ...(options.browserDecoder === undefined
          ? {}
          : { browserDecoder: options.browserDecoder }),
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      }),
    signal,
  )

  keepImage(sourceUrl, image)
  notifyPixelSize(image, sourceUrl, onFallback)
  notifyReduction(image, sourceUrl, onFallback)

  return new RasterImagePyramidLoader({
    url,
    image,
    ...(options.channelName === undefined ? {} : { channelName: options.channelName }),
  })
}

// Marks the file as the most recently opened, and drops the oldest others
// once the decoded images together pass CACHED_IMAGE_BYTES.
function keepImage(sourceUrl: string, image: RasterImage): void {
  const load = openFiles.get(sourceUrl)

  if (load === undefined) {
    return
  }

  openFiles.delete(sourceUrl)
  openFiles.set(sourceUrl, load)
  imageBytes.set(load, rasterLevelBytes(image.levels))

  let total = 0

  for (const entry of openFiles.values()) {
    total += imageBytes.get(entry) ?? 0
  }

  for (const [key, entry] of openFiles) {
    if (total <= CACHED_IMAGE_BYTES || key === sourceUrl) {
      break
    }

    total -= imageBytes.get(entry) ?? 0
    openFiles.delete(key)
  }
}

function notifyPixelSize(
  image: RasterImage,
  sourceUrl: string,
  onFallback: FallbackNotifier | undefined,
): void {
  notifyFallback(onFallback, {
    source: image.format === 'png' ? 'PNG image' : 'JPEG image',
    message:
      image.resolution === undefined
        ? 'The file does not give a pixel size, so the scale bar assumes 1 µm per pixel.'
        : `The file records ${resolutionText(image.resolution)}, a print resolution rather than a pixel size, so the scale bar assumes 1 µm per pixel.`,
    coalesceKey: `raster-pixel-size:${sourceUrl}`,
  })
}

function notifyReduction(
  image: RasterImage,
  sourceUrl: string,
  onFallback: FallbackNotifier | undefined,
): void {
  if (image.reduction === undefined) {
    return
  }

  const count = (value: number) => value.toLocaleString('en')
  const decodedBytes =
    image.width * image.height * image.samplesPerPixel * (image.bitsPerSample / 8)

  notifyFallback(onFallback, {
    source: 'JPEG image',
    message: `The JPEG is ${count(image.width)} × ${count(image.height)} pixels, ${count(Math.round(decodedBytes / (1024 * 1024)))} MB decoded, more than the viewer decodes from one file, so it is shown at 1/${image.reduction.toString()} of its size, each pixel the mean of a block ${image.reduction.toString()} pixels across. Convert it to a pyramidal OME-TIFF to see it at full resolution.`,
    coalesceKey: `raster-reduction:${sourceUrl}`,
  })
}

// "72 pixels per inch (JFIF)", "2,835 pixels per metre (pHYs)".
function resolutionText(resolution: RasterResolution): string {
  const per = (value: number) =>
    `${Number(value.toFixed(3)).toLocaleString('en')} pixels per ${resolution.unit}`
  const axes =
    resolution.x === resolution.y
      ? per(resolution.x)
      : `${per(resolution.x)} across and ${per(resolution.y)} down`

  return `${axes} (${resolution.source})`
}

interface RasterLoaderOptions {
  readonly url: string
  readonly image: RasterImage
  readonly channelName?: string
}

export class RasterImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels = imagePixels(RASTER_TILE_SIZE)
  readonly tileHeight: ImagePixels = imagePixels(RASTER_TILE_SIZE)
  readonly numLevels: number
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  // Tiles are cut from levels in memory, so a large uncompressed tile is no
  // heavier to load than its neighbours.
  readonly tilesFromSharedReads = true
  readonly image: RasterImage
  // How many of the file's pixels across each pixel of level 0 is.
  private readonly reduction: number

  constructor(options: RasterLoaderOptions) {
    const { image } = options

    this.url = options.url
    this.image = image
    this.reduction = image.reduction ?? 1
    this.numLevels = image.levels.length
    this.imageWidth = imagePixels(image.width)
    this.imageHeight = imagePixels(image.height)
    this.units = {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(1),
      origin: 'top-left',
      imageYAxis: 'down',
    }
    this.channels = [rasterChannel(image, options.channelName)]
  }

  bestLevel(deckScale: number): number {
    const pixelSize = Math.max(
      this.units.micrometersPerPixel,
      micrometersPerPixelY(this.units),
    )

    for (let level = this.numLevels - 1; level >= 0; level -= 1) {
      if (
        pixelSize * this.levelScale(level) * deckScale <=
        MAX_SOURCE_PIXEL_SCREEN_SIZE
      ) {
        return level
      }
    }

    return 0
  }

  tilesForBbox(level: number, bbox: BBox): readonly TileIndex[] {
    const { width, height } = this.level(level)
    const scale = this.levelScale(level)

    return tilesForBboxOnAxes(
      bbox,
      {
        origin: 0,
        imageExtent: this.imageWidth * this.units.micrometersPerPixel,
        micrometersPerPixel: this.units.micrometersPerPixel * scale,
        tileSize: this.tileWidth,
        tileCount: Math.ceil(width / this.tileWidth),
      },
      {
        origin: 0,
        imageExtent: this.imageHeight * micrometersPerPixelY(this.units),
        micrometersPerPixel: micrometersPerPixelY(this.units) * scale,
        tileSize: this.tileHeight,
        tileCount: Math.ceil(height / this.tileHeight),
      },
    )
  }

  tilesForLevel(level: number): readonly TileIndex[] {
    const { width, height } = this.level(level)
    const tiles: TileIndex[] = []

    for (let row = 0; row < Math.ceil(height / this.tileHeight); row += 1) {
      for (let col = 0; col < Math.ceil(width / this.tileWidth); col += 1) {
        tiles.push({ col, row })
      }
    }

    return tiles
  }

  // A level's pixel is 2^level of level 0's across, the last column and row
  // cut to the image.
  tileBounds(level: number, col: number, row: number): BBox {
    const scale = this.levelScale(level)
    const x = this.units.micrometersPerPixel
    const y = micrometersPerPixelY(this.units)

    return {
      minX: micrometers(col * this.tileWidth * scale * x),
      maxX: micrometers(
        Math.min(this.imageWidth * x, (col + 1) * this.tileWidth * scale * x),
      ),
      minY: micrometers(row * this.tileHeight * scale * y),
      maxY: micrometers(
        Math.min(this.imageHeight * y, (row + 1) * this.tileHeight * scale * y),
      ),
    }
  }

  tileSourceSize(
    level: number,
    col: number,
    row: number,
  ): { readonly width: ImagePixels; readonly height: ImagePixels } {
    const { width, height } = this.level(level)

    return {
      width: imagePixels(
        Math.max(1, Math.min(this.tileWidth, width - col * this.tileWidth)),
      ),
      height: imagePixels(
        Math.max(1, Math.min(this.tileHeight, height - row * this.tileHeight)),
      ),
    }
  }

  // Uncompressed samples, interleaved, in the platform's byte order.
  tileDecodeOptions(): TiffTileDecodeMetadata {
    const { samplesPerPixel, bitsPerSample } = this.image

    return {
      compression: TIFF_COMPRESSION_NONE,
      tileWidth: this.tileWidth,
      tileHeight: this.tileHeight,
      bitsPerSample: Array.from({ length: samplesPerPixel }, () => bitsPerSample),
      samplesPerPixel,
      littleEndian: HOST_LITTLE_ENDIAN,
      ...(samplesPerPixel >= 3 ? { photometric: 2 } : {}),
    }
  }

  // Tiles are read from memory.
  tileReadBytes(): Promise<number | null> {
    return Promise.resolve(null)
  }

  // The tile's samples, the full tile size with zeros past the level's edge.
  fetchTileBytes(level: number, col: number, row: number): Promise<Uint8Array> {
    const source = this.level(level)
    const { samplesPerPixel, bitsPerSample } = this.image
    const pixelBytes = samplesPerPixel * (bitsPerSample / 8)
    const size = this.tileSourceSize(level, col, row)
    const left = col * this.tileWidth
    const top = row * this.tileHeight
    const tile = new Uint8Array(this.tileWidth * this.tileHeight * pixelBytes)
    const bytes = new Uint8Array(
      source.data.buffer,
      source.data.byteOffset,
      source.data.byteLength,
    )
    const sourceRowBytes = source.width * pixelBytes
    const tileRowBytes = this.tileWidth * pixelBytes
    const copyBytes = size.width * pixelBytes

    for (let y = 0; y < size.height; y += 1) {
      const from = (top + y) * sourceRowBytes + left * pixelBytes

      tile.set(bytes.subarray(from, from + copyBytes), y * tileRowBytes)
    }

    return Promise.resolve(tile)
  }

  // How many of the file's pixels across a level's pixel is.
  private levelScale(level: number): number {
    return this.reduction * 2 ** level
  }

  private level(level: number): RasterLevel {
    const found = this.image.levels[level]

    if (found === undefined) {
      throw new Error(`The image has no level ${level.toString()}.`)
    }

    return found
  }
}

function rasterChannel(
  image: RasterImage,
  channelName: string | undefined,
): ImagePyramidChannelInfo {
  const contrast = { min: 0, max: image.valueRange }

  if (image.samplesPerPixel === 1) {
    // Grey, as the file says: drawn white.
    return {
      id: 'Channel:0',
      index: 0,
      name: channelName ?? 'Grey',
      color: [255, 255, 255],
      contrast,
    }
  }

  // Colour is drawn in its own colours, as an SVS slide is.
  return {
    id: 'Channel:0',
    index: 0,
    name: image.samplesPerPixel === 4 ? 'RGBA' : 'RGB',
    color: [255, 255, 255],
    contrast,
    samplesPerPixel: image.samplesPerPixel,
    alphaFromIntensity: false,
  }
}
