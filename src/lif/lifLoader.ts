// Leica LIF images, read over HTTP Range requests (plan 40). Opening reads
// the file's XML, which lists its images and their memory blocks; the
// blocks follow one another in the XML tree's order, so where an image's
// pixels start is worked out from the sizes before it, and checked with one
// read of its block's header. Pixels are stored uncompressed, in tiles cut
// from bands of rows read once for every tile across them, as for CZI and
// ND2. The file has no pyramid, so the loader makes reduced levels from the
// rows, a level's rows from the level above's, kept in memory. A file
// holds many images (a project's series), shown one at a time: `#image=N`
// picks one, and `imageChoices` lists the rest. The 3D view reads every
// plane whole and averages it down to levels the loader makes, as for CZI.
// The container's layout is in lifFormat.ts, the XML in lifMetadata.ts and
// the samples' places in lifLayout.ts.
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
import { retryingFetch } from '../data/fetchRetry'
import { halvedLevelSizes, halveRows, type HalvedLevelSize } from '../data/halvedLevels'
import { fetchHead } from '../data/hostResponses'
import {
  DEFAULT_CHANNEL_COLORS,
  type ImagePyramidChannelInfo,
  type ImagePyramidImageChoices,
  type ImagePyramidLoader,
  type ImagePyramidPlane,
  type ImagePyramidPositions,
  type ImagePyramidTimeSeries,
  type ImagePyramidVolume,
  type ImagePyramidVolumeLevel,
  type ImagePyramidZStack,
} from '../data/imagePyramid'
import {
  byteRangeFileVersion,
  defaultPersistentByteRangeCache,
  fetchByteRangeWithCache,
  type PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'
import {
  clampIndex,
  middlePlane,
  parsePlaneSelection,
  withHashParameters,
  type PlaneSelection,
} from '../data/planeSelection'
import { fetchFileRange } from '../data/rangeFileReads'
import {
  bandsForRows,
  cutChannelTile,
  rowBandLayout,
  type RowBand,
} from '../data/rowBands'
import {
  addBlockSums,
  averageBlockSums,
  checkedPlaneStride,
  readStackVolume,
  stackVolumeLevels,
  type StackVolumePlane,
} from '../data/stackVolume'
import { defaultVolumePlaneCache, type VolumePlaneCache } from '../data/volumePlaneCache'
import { StripBandCache } from '../tiff/strips'
import { throwIfAborted } from '../utils/abort'
import { abortable } from '../utils/abortable'
import { createAsyncLimiter } from '../utils/asyncLimiter'
import {
  decodeLifXml,
  lifMemoryBlockHeaderByteLength,
  readLifFileHeader,
  readLifMemoryBlockHeader,
  type LifFileHeader,
} from './lifFormat'
import {
  LIF_OTHER_DIMENSION_NAMES,
  lifChannelRows,
  lifImageLayout,
  lifLayoutByteLength,
  lifPlaneOffset,
  LifUnreadableImageError,
  type LifImageLayout,
  type LifLayoutChannel,
} from './lifLayout'
import { lifMosaic, lifMosaicPieces, type LifMosaic } from './lifMosaic'
import { parseLifXml, type LifDocument, type LifImageDescription } from './lifMetadata'
import { isLifUrl } from './lifUrl'

export const LIF_TILE_SIZE = 512
export const LIF_FRAME_CACHE_NAMESPACE = 'lif-frame'

// The first read: the header and, in most files, all of the XML (a median of
// 0.66 MB in 90 Zenodo deposits, up to 9.7 MB).
const HEAD_READ_BYTES = 1024 * 1024
// XML larger than this is not read.
const MAX_XML_BYTES = 64 * 1024 * 1024
// Each step of the walk through memory block headers reads this much.
const WALK_READ_BYTES = 4096
// Bands kept in memory, for every open LIF file together.
const BAND_CACHE_BYTES = 256 * 1024 * 1024
// Rows of reduced levels kept in memory, for every open LIF file together:
// a level's row of tiles is made from two of the level above, and the first
// reduced level's from the image's rows, cut to the channel this many rows
// at a time (an even number, about a band) with this many such reads ahead.
const REDUCED_ROW_CACHE_BYTES = 128 * 1024 * 1024
const REDUCED_CHUNK_BYTES = 8 * 1024 * 1024
const REDUCED_CHUNKS_AHEAD = 2
const REDUCED_IMAGE_ROWS_AT_ONCE = 2
// The view reads a level whose pixels are at most this many screen pixels
// across, as for other images.
const MAX_SOURCE_PIXEL_SCREEN_SIZE = 1.5
// The 3D view reads small planes through windows of the file this size, at
// multiples of it, each read once for every plane and channel it holds: a
// 41-plane stack of three 512 × 512 16-bit channels is 8 requests rather
// than 123, which Zenodo answers with 429 Too Many Requests.
const VOLUME_WINDOW_BYTES = 8 * 1024 * 1024
// Planes up to this size are read through windows, when the windows hold
// at most VOLUME_WINDOW_WASTE times the bytes the planes take.
const VOLUME_WINDOW_MAX_PLANE_BYTES = 1024 * 1024
const VOLUME_WINDOW_WASTE = 4
// Windows read ahead of the planes asked for, so that a host's six
// connections stay busy: the planes of every channel come from the same few
// windows at a time.
const VOLUME_WINDOWS_AHEAD = 5
// Windows kept in memory, for every open LIF file together, so the other
// channels' reads of a window find it.
const VOLUME_WINDOW_CACHE_BYTES = 96 * 1024 * 1024
const OPEN_FILE_LIMIT = 4
// Loaders derived for other planes, kept by the loader they come from.
const CACHED_PLANE_LOADERS = 8
const TILE_NOUN = { singular: 'tile', plural: 'tiles' } as const
// What the volume plane cache keeps a channel's averaged plane as.
const VOLUME_PLANE_NAMESPACE = 'lif-plane'
// Channel colours by the lookup table a channel is shown with in LAS X, as
// Bio-Formats reads them; other tables (Glow, Rainbow) take the default
// colours.
const LUT_COLORS: ReadonlyMap<string, readonly [number, number, number]> = new Map([
  ['red', [255, 0, 0]],
  ['green', [0, 255, 0]],
  ['blue', [0, 0, 255]],
  ['cyan', [0, 255, 255]],
  ['magenta', [255, 0, 255]],
  ['yellow', [255, 255, 0]],
  ['gray', [255, 255, 255]],
  ['grey', [255, 255, 255]],
])

export { isLifUrl }

const frameBands = new StripBandCache(BAND_CACHE_BYTES)
const reducedRows = new StripBandCache(REDUCED_ROW_CACHE_BYTES)
// Rows of the first reduced level made at once, the rest waiting in the
// order they were asked for: top to bottom for a level below.
const reducingImageRows = createAsyncLimiter(REDUCED_IMAGE_ROWS_AT_ONCE)
const volumeWindows = new StripBandCache(VOLUME_WINDOW_CACHE_BYTES)
const openFiles = new Map<string, Promise<LifFile>>()
releaseWithDatasets(openFiles)

// Tests open different fake files at one URL.
export function clearOpenLifFiles(): void {
  openFiles.clear()
  frameBands.clear()
  reducedRows.clear()
  volumeWindows.clear()
}

export interface OpenLifImageOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
  // Where the 3D view's averaged planes are kept; the default store when
  // unset, opened when a volume is first read.
  readonly volumePlaneCache?: VolumePlaneCache | null
}

interface PredictedBlock {
  readonly position: number
  readonly headerByteLength: number
  readonly size: number
}

interface LifFile {
  readonly sourceUrl: string
  // See byteRangeFileVersion.
  readonly version: string
  readonly byteLength: number
  readonly document: LifDocument
  // Where the first memory block starts: right after the XML.
  readonly blocksStart: number
  // Where each memory block should be, from the sizes of those before it.
  readonly predicted: ReadonlyMap<string, PredictedBlock>
  // The images the viewer can show, by their index in the file.
  readonly layouts: ReadonlyMap<number, LifImageLayout>
  // The others, and why.
  readonly unreadable: readonly {
    readonly image: LifImageDescription
    readonly reason: string
  }[]
  // Where each block's data starts, once found.
  readonly blockStarts: Map<string, Promise<number>>
  // The walk through every block header, made when a block is not where its
  // place in the XML says.
  walk?: Promise<ReadonlyMap<string, number>>
}

export async function openLifImage(
  url: string,
  signal?: AbortSignal,
  onFallback?: FallbackNotifier,
  options: OpenLifImageOptions = {},
): Promise<LifImagePyramidLoader> {
  const selection = parsePlaneSelection(url)
  const fetcher = retryingFetch(
    options.fetcher === undefined ? {} : { fetcher: options.fetcher },
  )
  const byteRangeCache =
    options.byteRangeCache === undefined
      ? defaultPersistentByteRangeCache()
      : options.byteRangeCache
  const file = await abortable(openLifFile(selection.sourceUrl, fetcher), signal)
  const imageIndex = selectedImage(file, url)
  const image = file.document.images[imageIndex]
  const layout = file.layouts.get(imageIndex)

  if (image === undefined || layout === undefined) {
    throw new Error(unreadableImageMessage(file, imageIndex))
  }

  const dataStart = await abortable(
    memoryBlockDataStart(file, image.memoryBlockId, fetcher, byteRangeCache),
    signal,
  )

  const loader = new LifImagePyramidLoader({
    url,
    selection,
    file,
    image,
    layout,
    dataStart,
    fetcher,
    byteRangeCache,
    ...(options.volumePlaneCache === undefined
      ? {}
      : { volumePlaneCache: options.volumePlaneCache }),
  })

  notifyLifFallbacks(
    file,
    image,
    layout,
    onFallback,
    loader.stitched
      ? 'stitched'
      : imageMosaic(image, layout) === undefined
        ? 'unplaced'
        : 'chosen',
  )
  return loader
}

// `#image=N` names an image by its index in the file; without it, the
// first the viewer can show.
function selectedImage(file: LifFile, url: string): number {
  const value = new URLSearchParams(new URL(url).hash.replace(/^#/, '')).get('image')
  const index = value === null || value.trim() === '' ? Number.NaN : Number(value)

  if (Number.isInteger(index) && index >= 0) {
    return index
  }

  return defaultImage(file)
}

function defaultImage(file: LifFile): number {
  for (const image of file.document.images) {
    if (file.layouts.has(image.index)) {
      return image.index
    }
  }

  return 0
}

function unreadableImageMessage(file: LifFile, imageIndex: number): string {
  const { images } = file.document

  if (images.length === 0) {
    return 'The LIF file holds no images.'
  }

  const image = images[imageIndex]

  if (image === undefined) {
    return `The LIF file holds ${images.length.toString()} images; image ${imageIndex.toString()} does not exist.`
  }

  const reason =
    file.unreadable.find((entry) => entry.image === image)?.reason ?? 'it cannot be read'
  const others = file.layouts.size

  return `The viewer cannot show “${image.path}” of this LIF file: ${reason}.${
    others > 0
      ? ` The file has ${others.toString()} other ${others === 1 ? 'image' : 'images'} it can show.`
      : ' None of the file’s images can be shown; convert them to OME-TIFF or OME-Zarr (for example with bioformats2raw).'
  }`
}

function notifyLifFallbacks(
  file: LifFile,
  image: LifImageDescription,
  layout: LifImageLayout,
  onFallback: FallbackNotifier | undefined,
  // A tile scan stitched, opened at the tile `#p=` names, or shown a tile at
  // a time because the file does not place its tiles.
  tiles: 'stitched' | 'chosen' | 'unplaced',
) {
  const { sourceUrl } = file

  if (layout.micrometersPerPixel === undefined) {
    notifyFallback(onFallback, {
      source: 'LIF image',
      message: `“${image.path}” does not give a pixel size in metres, so the scale bar assumes 1 µm per pixel.`,
      coalesceKey: `lif-pixel-size:${sourceUrl}:${image.index.toString()}`,
    })
  }

  for (const { dimId, size } of layout.firstOnly) {
    notifyFallback(onFallback, {
      source: 'LIF image',
      message: `“${image.path}” has ${size.toString()} ${LIF_OTHER_DIMENSION_NAMES[dimId] ?? `elements on its dimension ${dimId.toString()}`}; the viewer shows the first.`,
      coalesceKey: `lif-first-only:${dimId.toString()}:${sourceUrl}:${image.index.toString()}`,
    })
  }

  if (layout.sizeTiles > 1) {
    notifyFallback(onFallback, {
      source: 'LIF image',
      message:
        tiles === 'stitched'
          ? `“${image.path}” is a tile scan of ${layout.sizeTiles.toString()} tiles, stitched at the stage positions the file records (TileScanInfo), a later tile drawn over an earlier one where they overlap. LAS X’s Mosaic Merge, which also matches the overlaps, may save a stitched copy as another image.`
          : tiles === 'chosen'
            ? `“${image.path}” is a tile scan of ${layout.sizeTiles.toString()} tiles, opened at the one #p= names (Tile in the Image section); without #p= on the image URL the tiles are stitched.`
            : `“${image.path}” is a tile scan of ${layout.sizeTiles.toString()} tiles, shown one at a time (Tile in the Image section): the file does not place every tile in micrometres, so they are not stitched.`,
      coalesceKey: `lif-tiles:${sourceUrl}:${image.index.toString()}`,
    })
  }

  if (file.unreadable.length > 0) {
    const names = file.unreadable
      .slice(0, 3)
      .map(({ image: other, reason }) => `“${other.path}” (${reason})`)
      .join('; ')
    const more = file.unreadable.length - 3

    notifyFallback(onFallback, {
      source: 'LIF image',
      message: `The viewer cannot show ${file.unreadable.length.toString()} of the file’s ${file.document.images.length.toString()} images, which Image leaves out: ${names}${more > 0 ? `; and ${more.toString()} more` : ''}.`,
      coalesceKey: `lif-unreadable:${sourceUrl}`,
    })
  }
}

interface LifLoaderOptions {
  readonly url: string
  readonly selection: PlaneSelection
  readonly file: LifFile
  readonly image: LifImageDescription
  readonly layout: LifImageLayout
  // Where the image's memory block's data starts in the file.
  readonly dataStart: number
  readonly fetcher: typeof fetch
  readonly byteRangeCache: PersistentByteRangeCache | null
  readonly volumePlaneCache?: VolumePlaneCache | null
}

export class LifImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels = imagePixels(LIF_TILE_SIZE)
  readonly tileHeight: ImagePixels = imagePixels(LIF_TILE_SIZE)
  readonly numLevels: number
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  readonly imageChoices?: ImagePyramidImageChoices
  // Tiles are cut from bands of rows read once for many tiles.
  readonly tilesFromSharedReads = true
  // Each plane of a volume is read whole: the file has no reduced levels.
  readonly volumePlaneStrides = true
  private readonly options: LifLoaderOptions
  private readonly layout: LifImageLayout
  private readonly channelIndex: number
  private readonly channel: LifLayoutChannel
  // The plane this loader reads; `p` is the tile.
  private readonly t: number
  private readonly z: number
  private readonly p: number
  // A tile scan opened without `#p=`: every tile, stitched (plan 40, M2).
  private readonly mosaic: LifMosaic | undefined
  // The image and the reduced levels the loader makes, down to one tile.
  private readonly levelSizes: readonly HalvedLevelSize[]
  // The loader `atPlane` derives planes from: this one, unless it was derived.
  private readonly root: LifImagePyramidLoader
  // On the root: loaders derived for other planes, most recent last.
  private readonly planeLoaders = new Map<string, LifImagePyramidLoader>()
  // On the root: volumeLevels, once worked out, by plane stride.
  private readonly volumeLevelLists = new Map<
    number,
    readonly ImagePyramidVolumeLevel[]
  >()

  constructor(options: LifLoaderOptions, root?: LifImagePyramidLoader) {
    const { layout, selection } = options

    this.options = options
    this.root = root ?? this
    this.url = options.url
    this.layout = layout
    this.channelIndex = clampIndex(selection.channel ?? 0, layout.channels.length)
    this.channel = layout.channels[this.channelIndex] ?? firstChannel(layout)
    this.t = clampIndex(selection.t ?? 0, layout.sizeT)
    this.z = clampIndex(selection.z ?? middlePlane(layout.sizeZ), layout.sizeZ)
    this.p = clampIndex(selection.p ?? 0, layout.sizeTiles)
    this.mosaic =
      selection.p === undefined ? imageMosaic(options.image, layout) : undefined
    this.imageWidth = imagePixels(this.mosaic?.width ?? layout.width)
    this.imageHeight = imagePixels(this.mosaic?.height ?? layout.height)
    this.levelSizes = halvedLevelSizes(this.imageWidth, this.imageHeight, LIF_TILE_SIZE)
    this.numLevels = this.levelSizes.length
    this.units = {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(layout.micrometersPerPixel ?? 1),
      ...(layout.micrometersPerPixel !== undefined &&
      layout.micrometersPerPixelY !== undefined &&
      Math.abs(layout.micrometersPerPixelY - layout.micrometersPerPixel) >
        layout.micrometersPerPixel * 1e-6
        ? { yMicrometersPerPixel: micrometers(layout.micrometersPerPixelY) }
        : {}),
      origin: 'top-left',
      imageYAxis: 'down',
    }
    this.channels = lifChannels(layout, this.channelIndex, options.url)

    if (layout.sizeZ > 1) {
      this.zStack = {
        sizeZ: layout.sizeZ,
        ...(layout.micrometersPerPlane === undefined
          ? {}
          : { micrometersPerPlane: layout.micrometersPerPlane }),
        defaultZPlane: this.z,
      }
    }

    if (layout.sizeT > 1) {
      this.timeSeries = {
        sizeT: layout.sizeT,
        defaultTimePoint: this.t,
        ...(layout.timeStep === undefined ? {} : { timeStep: layout.timeStep }),
      }
    }

    if (layout.sizeTiles > 1 && this.mosaic === undefined) {
      this.positions = {
        sizeP: layout.sizeTiles,
        defaultPosition: this.p,
        noun: TILE_NOUN,
      }
    }

    if (options.file.layouts.size > 1) {
      this.imageChoices = lifImageChoices(options.file, options.image.index)
    }
  }

  // Whether this loader shows a tile scan's tiles stitched.
  get stitched(): boolean {
    return this.mosaic !== undefined
  }

  // Planes are derived from the loader that was opened, so its own plane maps
  // back to it, and to its URL and caches.
  atPlane(plane: ImagePyramidPlane): LifImagePyramidLoader {
    const root = this.root

    if (root !== this) {
      return root.atPlane({
        z: plane.z ?? this.z,
        t: plane.t ?? this.t,
        p: plane.p ?? this.p,
      })
    }

    const { layout } = this
    const t = clampIndex(plane.t ?? this.t, layout.sizeT)
    const z = clampIndex(plane.z ?? this.z, layout.sizeZ)
    const p = clampIndex(plane.p ?? this.p, layout.sizeTiles)

    if (t === this.t && z === this.z && p === this.p) {
      return this
    }

    const key = `${z.toString()}:${t.toString()}:${p.toString()}`
    const known = this.planeLoaders.get(key)

    if (known !== undefined) {
      this.planeLoaders.delete(key)
      this.planeLoaders.set(key, known)
      return known
    }

    const url = withHashParameters(this.url, {
      ...(this.timeSeries === undefined ? {} : { t }),
      ...(this.zStack === undefined ? {} : { z }),
      ...(this.positions === undefined ? {} : { p }),
    })
    // A stitched tile scan's planes stay stitched.
    const loader = new LifImagePyramidLoader(
      {
        ...this.options,
        url,
        selection: {
          ...this.options.selection,
          t,
          z,
          ...(this.mosaic === undefined ? { p } : {}),
        },
      },
      root,
    )

    this.planeLoaders.set(key, loader)

    for (const oldest of this.planeLoaders.keys()) {
      if (this.planeLoaders.size <= CACHED_PLANE_LOADERS) {
        break
      }

      this.planeLoaders.delete(oldest)
    }

    return loader
  }

  bestLevel(deckScale: number): number {
    const pixelSize = Math.max(
      this.units.micrometersPerPixel,
      micrometersPerPixelY(this.units),
    )

    for (let level = this.numLevels - 1; level >= 0; level -= 1) {
      if (pixelSize * levelScale(level) * deckScale <= MAX_SOURCE_PIXEL_SCREEN_SIZE) {
        return level
      }
    }

    return 0
  }

  tilesForBbox(level: number, bbox: BBox): readonly TileIndex[] {
    const { width, height } = this.levelSize(level)
    const scale = levelScale(level)
    const { micrometersPerPixel } = this.units
    const yMicrometersPerPixel = micrometersPerPixelY(this.units)

    return tilesForBboxOnAxes(
      bbox,
      {
        origin: 0,
        imageExtent: this.imageWidth * micrometersPerPixel,
        micrometersPerPixel: micrometersPerPixel * scale,
        tileSize: this.tileWidth,
        tileCount: Math.ceil(width / this.tileWidth),
      },
      {
        origin: 0,
        imageExtent: this.imageHeight * yMicrometersPerPixel,
        micrometersPerPixel: yMicrometersPerPixel * scale,
        tileSize: this.tileHeight,
        tileCount: Math.ceil(height / this.tileHeight),
      },
    )
  }

  tilesForLevel(level = 0): readonly TileIndex[] {
    const { width, height } = this.levelSize(level)
    const tiles: TileIndex[] = []

    for (let row = 0; row < Math.ceil(height / this.tileHeight); row += 1) {
      for (let col = 0; col < Math.ceil(width / this.tileWidth); col += 1) {
        tiles.push({ col, row })
      }
    }

    return tiles
  }

  // A level's pixel is 2^level full-resolution pixels across, the last
  // column and row cut to the image.
  tileBounds(level: number, col: number, row: number): BBox {
    const scale = levelScale(level)
    const { micrometersPerPixel } = this.units
    const yMicrometersPerPixel = micrometersPerPixelY(this.units)
    const width = this.imageWidth * micrometersPerPixel
    const height = this.imageHeight * yMicrometersPerPixel

    return {
      minX: micrometers(Math.max(0, col * this.tileWidth * scale * micrometersPerPixel)),
      maxX: micrometers(
        Math.min(width, (col + 1) * this.tileWidth * scale * micrometersPerPixel),
      ),
      minY: micrometers(
        Math.max(0, row * this.tileHeight * scale * yMicrometersPerPixel),
      ),
      maxY: micrometers(
        Math.min(height, (row + 1) * this.tileHeight * scale * yMicrometersPerPixel),
      ),
    }
  }

  tileSourceSize(
    level: number,
    col: number,
    row: number,
  ): { readonly width: ImagePixels; readonly height: ImagePixels } {
    const { width, height } = this.levelSize(level)

    return {
      width: imagePixels(
        Math.max(1, Math.min(this.tileWidth, width - col * this.tileWidth)),
      ),
      height: imagePixels(
        Math.max(1, Math.min(this.tileHeight, height - row * this.tileHeight)),
      ),
    }
  }

  // Uncompressed samples of this loader's channel, as a TIFF tile; colour
  // samples come back red, green, blue.
  tileDecodeOptions(): TiffTileDecodeMetadata {
    const { samplesPerPixel, sampleBytes } = this.channel

    return {
      compression: TIFF_COMPRESSION_NONE,
      tileWidth: this.tileWidth,
      tileHeight: this.tileHeight,
      bitsPerSample: Array.from({ length: samplesPerPixel }, () => sampleBytes * 8),
      samplesPerPixel,
      littleEndian: true,
      ...(samplesPerPixel === 3 ? { photometric: 2 } : {}),
    }
  }

  // Tiles are cut from bands shared with other tiles.
  tileReadBytes(): Promise<number | null> {
    return Promise.resolve(null)
  }

  // A tile of the image, or of a reduced level, cut from that level's row of
  // tiles; colour samples stored blue first are turned red first.
  async fetchTileBytes(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const { channel } = this
    const pixelBytes = channel.samplesPerPixel * channel.sampleBytes
    const tile = new Uint8Array(this.tileWidth * this.tileHeight * pixelBytes)
    const size = this.tileSourceSize(level, col, row)
    const left = col * this.tileWidth

    if (level === 0) {
      await this.readFullResolution(
        { left, top: row * this.tileHeight, width: size.width, height: size.height },
        tile,
        this.tileWidth,
        signal,
      )
    } else {
      const rows = await this.reducedRow(level, row, signal)
      const rowBytes = this.levelSize(level).width * pixelBytes

      for (let y = 0; y < size.height; y += 1) {
        const from = y * rowBytes + left * pixelBytes

        tile.set(
          rows.subarray(from, from + size.width * pixelBytes),
          y * this.tileWidth * pixelBytes,
        )
      }
    }

    if (channel.bgr) {
      swapRedAndBlue(tile, channel.sampleBytes)
    }

    return tile
  }

  // The channel's samples in `window` of the image, in the order the file
  // stores them, into `target` (`targetWidth` pixels a row): cut from the
  // bands of the rows, or, for a stitched tile scan, from each tile under
  // the window, drawn in the tiles' order.
  private async readFullResolution(
    window: {
      readonly left: number
      readonly top: number
      readonly width: number
      readonly height: number
    },
    target: Uint8Array,
    targetWidth: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { channel, layout, mosaic } = this
    const pixelBytes = channel.samplesPerPixel * channel.sampleBytes
    const bandLayout = rowBandLayout(layout.rowBytes, layout.height)
    const pieces =
      mosaic === undefined
        ? [
            {
              tile: this.p,
              sourceLeft: window.left,
              sourceTop: window.top,
              left: 0,
              top: 0,
              width: window.width,
              height: window.height,
            },
          ]
        : lifMosaicPieces(mosaic, layout.width, layout.height, window)
    const reads = await Promise.all(
      pieces.map(async (piece) => {
        const rows = this.channelRows(this.z, piece.tile)
        const bands = await Promise.all(
          bandsForRows(bandLayout, piece.sourceTop, piece.sourceTop + piece.height).map(
            (band) => this.readBand(rows.start, band, signal, true),
          ),
        )

        return { piece, rows, bands }
      }),
    )

    for (const { piece, rows, bands } of reads) {
      cutChannelTile({
        bands,
        tile: target.subarray((piece.top * targetWidth + piece.left) * pixelBytes),
        window: {
          left: piece.sourceLeft,
          top: piece.sourceTop,
          width: piece.width,
          height: piece.height,
        },
        tileWidth: targetWidth,
        widthBytes: layout.rowBytes,
        pixelBytes: layout.pixelBytes,
        channelOffsetBytes: rows.offsetInRow,
        channelPixelBytes: pixelBytes,
      })
    }
  }

  // Row `row` of tiles of reduced level `level`, whole across the level, as
  // the file stores the channel's samples; kept in memory for the level's
  // other tiles and the levels below it.
  private reducedRow(
    level: number,
    row: number,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array> {
    const { file } = this.options
    const rows = this.channelRows(this.z)
    const key = [
      file.sourceUrl,
      file.version,
      (rows.start + rows.offsetInRow).toString(),
      this.mosaic === undefined ? 'plane' : 'stitched',
      level.toString(),
      row.toString(),
    ].join('|')

    return reducedRows.get(
      key,
      (rowSignal) =>
        level === 1
          ? reducingImageRows(() => {
              throwIfAborted(rowSignal)
              return this.reduceImageRows(row, rowSignal)
            })
          : this.reduceLevelRows(level, row, rowSignal),
      signal,
    )
  }

  // A row of tiles of the first reduced level: the image's rows under it,
  // cut to the channel a few at a time, and halved.
  private async reduceImageRows(row: number, signal: AbortSignal): Promise<Uint8Array> {
    const { channel } = this
    const pixelBytes = channel.samplesPerPixel * channel.sampleBytes
    const width = this.imageWidth
    const level = this.levelSize(1)
    const top = row * this.tileHeight * 2
    const bottom = Math.min(this.imageHeight, top + this.tileHeight * 2)
    const output = new Uint8Array(
      Math.min(this.tileHeight, level.height - row * this.tileHeight) *
        level.width *
        pixelBytes,
    )
    const chunkRows = Math.max(
      2,
      2 * Math.floor(REDUCED_CHUNK_BYTES / (2 * width * pixelBytes)),
    )
    const chunkTops = Array.from(
      { length: Math.ceil((bottom - top) / chunkRows) },
      (_value, index) => top + index * chunkRows,
    )
    const reads: Promise<Uint8Array>[] = []
    const read = (index: number) => {
      const chunkTop = chunkTops[index] ?? top
      const height = Math.min(chunkRows, bottom - chunkTop)
      const chunk = new Uint8Array(width * height * pixelBytes)

      return this.readFullResolution(
        { left: 0, top: chunkTop, width, height },
        chunk,
        width,
        signal,
      ).then(() => chunk)
    }

    for (const [index, chunkTop] of chunkTops.entries()) {
      for (
        let ahead = reads.length;
        ahead <= Math.min(chunkTops.length - 1, index + REDUCED_CHUNKS_AHEAD);
        ahead += 1
      ) {
        const next = read(ahead)

        next.catch(noop)
        reads.push(next)
      }

      const chunk = await (reads[index] ?? read(index))

      throwIfAborted(signal)
      output.set(
        halveRows({
          source: chunk,
          width,
          height: Math.min(chunkRows, bottom - chunkTop),
          samplesPerPixel: channel.samplesPerPixel,
          sampleBytes: channel.sampleBytes === 2 ? 2 : 1,
        }),
        ((chunkTop - top) / 2) * level.width * pixelBytes,
      )
    }

    return output
  }

  // A row of tiles of a level below the first: the two rows of the level
  // above it, halved, one above the other.
  private async reduceLevelRows(
    level: number,
    row: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const { channel } = this
    const pixelBytes = channel.samplesPerPixel * channel.sampleBytes
    const above = this.levelSize(level - 1)
    const size = this.levelSize(level)
    const output = new Uint8Array(
      Math.min(this.tileHeight, size.height - row * this.tileHeight) *
        size.width *
        pixelBytes,
    )

    // Both are asked for at once, so a row already made is found before
    // the other's reads push it out of memory.
    const aboveRows = [2 * row, 2 * row + 1].filter(
      (aboveRow) => aboveRow * this.tileHeight < above.height,
    )
    const sources = await Promise.all(
      aboveRows.map((aboveRow) => this.reducedRow(level - 1, aboveRow, signal)),
    )

    throwIfAborted(signal)

    for (const [half, source] of sources.entries()) {
      const aboveRow = aboveRows[half] ?? 2 * row

      output.set(
        halveRows({
          source,
          width: above.width,
          height: Math.min(this.tileHeight, above.height - aboveRow * this.tileHeight),
          samplesPerPixel: channel.samplesPerPixel,
          sampleBytes: channel.sampleBytes === 2 ? 2 : 1,
        }),
        half * (this.tileHeight / 2) * size.width * pixelBytes,
      )
    }

    return output
  }

  private levelSize(level: number): HalvedLevelSize {
    const size = this.levelSizes[level]

    if (size === undefined) {
      throw new Error(`The LIF image has no level ${level.toString()}.`)
    }

    return size
  }

  // The levels the 3D view can read this channel's z-stack at: the image and
  // its halvings in x and y, each with every z plane, or every
  // `planeStride`th from the first, made from the whole planes as they are
  // read, since the file has no reduced levels. Colour channels are not read
  // in 3D.
  volumeLevels(planeStride = 1): readonly ImagePyramidVolumeLevel[] {
    const root = this.root

    if (root !== this) {
      return root.volumeLevels(planeStride)
    }

    const stride = checkedPlaneStride(planeStride)
    const known = this.volumeLevelLists.get(stride)

    if (known !== undefined) {
      return known
    }

    // A stitched tile scan is not read in 3D.
    const levels =
      this.layout.sizeZ > 1 &&
      this.channel.samplesPerPixel === 1 &&
      this.mosaic === undefined
        ? stackVolumeLevels({
            width: this.imageWidth,
            height: this.imageHeight,
            sizeZ: this.layout.sizeZ,
            micrometersPerPixel: this.units.micrometersPerPixel,
            micrometersPerPixelY: micrometersPerPixelY(this.units),
            micrometersPerPlane: this.layout.micrometersPerPlane,
            stride,
          })
        : []

    this.volumeLevelLists.set(stride, levels)
    return levels
  }

  // Reads every plane of this channel, or every `planeStride`th, at the
  // loader's time point and tile, whole, and averages each `2 ** level`-pixel
  // square into a voxel. Planes are read past the band cache, and the
  // persistent cache is read but not added to, so a stack does not push out
  // what the 2D view keeps. Each plane's voxels are kept in the volume plane
  // cache instead, and a plane kept there is not read.
  loadVolume(
    level: number,
    signal?: AbortSignal,
    onProgress?: (planesRead: number) => void,
    planeStride = 1,
  ): Promise<ImagePyramidVolume> {
    const volumeLevel = this.volumeLevels(planeStride).find(
      (candidate) => candidate.level === level,
    )

    if (volumeLevel === undefined) {
      return Promise.reject(
        new Error(`The LIF image has no level ${level.toString()} to show in 3D.`),
      )
    }

    return readStackVolume({
      volumeLevel,
      bitsPerSample: this.channel.sampleBytes * 8,
      signal,
      onProgress,
      readPlane: (plane) => this.reduceVolumePlane(plane),
    })
  }

  // One plane of a volume: the channel's rows read whole, each square of
  // `factor` pixels summed as its bands arrive, then averaged into `output`
  // and kept; or the voxels kept from an earlier read.
  private async reduceVolumePlane(options: StackVolumePlane): Promise<void> {
    const { factor, output, width, signal } = options
    const { layout, channel } = this
    const rows = this.channelRows(options.z)
    const cache =
      this.options.volumePlaneCache === undefined
        ? defaultVolumePlaneCache()
        : this.options.volumePlaneCache
    const { file } = this.options
    const key = {
      namespace: VOLUME_PLANE_NAMESPACE,
      url: file.sourceUrl,
      version: file.version,
      plane: rows.start + rows.offsetInRow,
      factor,
    }
    const outputBytes = new Uint8Array(
      output.buffer,
      output.byteOffset,
      output.byteLength,
    )
    const kept = await cache?.read(key).catch(() => null)

    throwIfAborted(signal)

    // One of another size was kept for another version of the reader.
    if (kept !== undefined && kept !== null && kept.byteLength === output.byteLength) {
      outputBytes.set(new Uint8Array(kept))
      return
    }

    const sums = new Float64Array(output.length)
    const planeBytes = layout.height * layout.rowBytes
    const windowed =
      planeBytes <= VOLUME_WINDOW_MAX_PLANE_BYTES &&
      layout.zBytes * options.planeStride <= VOLUME_WINDOW_WASTE * planeBytes
    const bandLayout = windowed
      ? { bandRows: layout.height, bandCount: 1 }
      : rowBandLayout(layout.rowBytes, layout.height)
    // Rows of only this channel's samples, one after another, are summed as
    // they are stored; other rows are cut to them first.
    const packed =
      rows.offsetInRow === 0 &&
      layout.pixelBytes === channel.sampleBytes &&
      layout.rowBytes === layout.width * channel.sampleBytes

    await Promise.all(
      Array.from({ length: bandLayout.bandCount }, async (_value, index) => {
        const band = windowed
          ? {
              top: 0,
              bytes: await this.readThroughWindows(
                rows.start,
                planeBytes,
                // The end of the channel's last plane the volume reads.
                this.channelRows(
                  Math.floor((layout.sizeZ - 1) / options.planeStride) *
                    options.planeStride,
                ).start + planeBytes,
                signal,
              ),
            }
          : await this.readBand(rows.start, index, signal, false)
        const bandRows = Math.min(
          bandLayout.bandRows,
          layout.height - index * bandLayout.bandRows,
        )
        let samples = band

        if (!packed) {
          const bytes = new Uint8Array(layout.width * bandRows * channel.sampleBytes)

          cutChannelTile({
            bands: [band],
            tile: bytes,
            window: { left: 0, top: band.top, width: layout.width, height: bandRows },
            tileWidth: layout.width,
            widthBytes: layout.rowBytes,
            pixelBytes: layout.pixelBytes,
            channelOffsetBytes: rows.offsetInRow,
            channelPixelBytes: channel.sampleBytes,
          })
          samples = { top: band.top, bytes }
        }

        addBlockSums({
          sums,
          band: samples,
          frameWidth: layout.width,
          factor,
          width,
          sampleBytes: channel.sampleBytes,
        })
      }),
    )

    throwIfAborted(signal)
    averageBlockSums({
      sums,
      output,
      width,
      height: options.height,
      factor,
      frameWidth: layout.width,
      frameHeight: layout.height,
    })

    void cache?.write(key, outputBytes.slice()).catch(noop)
  }

  // Bytes [start, start + length) of the file, from the volume windows that
  // hold them; the windows after them, up to `readEnd`, are read ahead.
  private async readThroughWindows(
    start: number,
    length: number,
    readEnd: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const { file } = this.options
    const bytes = new Uint8Array(length)
    const first = Math.floor(start / VOLUME_WINDOW_BYTES)
    const last = Math.floor((start + length - 1) / VOLUME_WINDOW_BYTES)
    const windowAt = (index: number) => {
      const windowStart = index * VOLUME_WINDOW_BYTES
      const windowEnd = Math.min(file.byteLength, windowStart + VOLUME_WINDOW_BYTES)

      return {
        windowStart,
        windowEnd,
        bytes: volumeWindows.get(
          `${file.sourceUrl}|${file.version}|${windowStart.toString()}`,
          (windowSignal) => this.readCached(windowStart, windowEnd, windowSignal, false),
          signal,
        ),
      }
    }

    for (let index = last + 1; index <= last + VOLUME_WINDOWS_AHEAD; index += 1) {
      if (index * VOLUME_WINDOW_BYTES >= Math.min(readEnd, file.byteLength)) {
        break
      }

      windowAt(index).bytes.catch(noop)
    }

    await Promise.all(
      Array.from({ length: last - first + 1 }, async (_value, index) => {
        const { windowStart, windowEnd, bytes: read } = windowAt(first + index)
        const window = await read
        const from = Math.max(start, windowStart)
        const to = Math.min(start + length, windowEnd)

        bytes.set(window.subarray(from - windowStart, to - windowStart), from - start)
      }),
    )

    return bytes
  }

  // Where this channel's rows start in the file at plane `z` (and the
  // loader's time point and tile), and where its samples start in a row.
  private channelRows(
    z: number,
    tile = this.p,
  ): {
    readonly start: number
    readonly offsetInRow: number
  } {
    const { layout, channel } = this
    const rows = lifChannelRows(layout, channel)

    return {
      start:
        this.options.dataStart +
        lifPlaneOffset(layout, { z, t: this.t, tile }) +
        rows.base,
      offsetInRow: rows.offsetInRow,
    }
  }

  // A band of whole rows from `start`. `shared` keeps it in the band cache
  // and the persistent cache, for the 2D view; a volume's read uses either
  // cache's copy but adds to neither.
  private async readBand(
    start: number,
    band: number,
    signal: AbortSignal | undefined,
    shared: boolean,
  ): Promise<RowBand> {
    const { layout } = this
    const { file } = this.options
    const bandLayout = rowBandLayout(layout.rowBytes, layout.height)
    const top = band * bandLayout.bandRows
    const bottom = Math.min(layout.height, top + bandLayout.bandRows)
    const key = `${file.sourceUrl}|${file.version}|${start.toString()}:${band.toString()}`
    const read = (readSignal: AbortSignal) =>
      this.readCached(
        start + top * layout.rowBytes,
        start + bottom * layout.rowBytes,
        readSignal,
        shared,
      )

    return {
      top,
      bytes: shared
        ? await frameBands.get(key, read, signal)
        : await (frameBands.peek(key) ?? read(signal ?? NEVER_ABORTED)),
    }
  }

  private readCached(
    start: number,
    end: number,
    signal: AbortSignal,
    write: boolean,
  ): Promise<Uint8Array> {
    const { file, fetcher, byteRangeCache } = this.options

    return readLifRange({ file, fetcher, byteRangeCache, start, end, signal, write })
  }
}

const NEVER_ABORTED = new AbortController().signal

function noop(): void {}

// The image's tiles stitched, when the file places every one.
function imageMosaic(
  image: LifImageDescription,
  layout: LifImageLayout,
): LifMosaic | undefined {
  return lifMosaic({
    tileScan: image.tileScan,
    tileCount: layout.sizeTiles,
    width: layout.width,
    height: layout.height,
    micrometersPerPixel: layout.micrometersPerPixel,
    micrometersPerPixelY: layout.micrometersPerPixelY,
  })
}

function levelScale(level: number): number {
  return 2 ** level
}

function firstChannel(layout: LifImageLayout): LifLayoutChannel {
  const channel = layout.channels[0]

  if (channel === undefined) {
    throw new Error('The LIF image has no channels.')
  }

  return channel
}

// Swaps the first and third samples (blue and red) of every pixel.
function swapRedAndBlue(tile: Uint8Array, sampleBytes: number): void {
  const pixelBytes = 3 * sampleBytes

  for (let pixel = 0; pixel + pixelBytes <= tile.byteLength; pixel += pixelBytes) {
    for (let byte = 0; byte < sampleBytes; byte += 1) {
      const blue = tile[pixel + byte] ?? 0
      tile[pixel + byte] = tile[pixel + 2 * sampleBytes + byte] ?? 0
      tile[pixel + 2 * sampleBytes + byte] = blue
    }
  }
}

function lifChannels(
  layout: LifImageLayout,
  ownChannel: number,
  url: string,
): readonly ImagePyramidChannelInfo[] {
  const zPlanes =
    layout.sizeZ > 1
      ? Array.from({ length: layout.sizeZ }, (_value, zIndex) => ({ zIndex }))
      : undefined

  return layout.channels.map((channel, index) => {
    const rgb = channel.samplesPerPixel === 3
    const defaultColor = DEFAULT_CHANNEL_COLORS[index % DEFAULT_CHANNEL_COLORS.length]
    const lutColor = LUT_COLORS.get(channel.lutName.toLowerCase())

    return {
      id: `Channel:${index.toString()}`,
      index,
      name: channel.name ?? (rgb ? 'RGB' : `Channel ${(index + 1).toString()}`),
      // A colour camera's channel is drawn in its own colours, as an SVS
      // slide is.
      color: rgb ? [255, 255, 255] : (lutColor ?? defaultColor ?? [255, 255, 255]),
      contrast: {
        min: 0,
        max: 2 ** Math.min(channel.significantBits, channel.sampleBytes * 8) - 1,
      },
      // The loader's own channel is read from its URL.
      ...(index === ownChannel
        ? {}
        : { sourceUrl: withHashParameters(url, { c: index }) }),
      ...(zPlanes === undefined ? {} : { zPlanes }),
      ...(rgb ? { samplesPerPixel: 3, alphaFromIntensity: false } : {}),
    }
  })
}

// The file's images the viewer can show, each opened on its own.
function lifImageChoices(file: LifFile, selected: number): ImagePyramidImageChoices {
  const shown = file.document.images.filter((image) => file.layouts.has(image.index))
  const first = defaultImage(file)

  return {
    label: 'Image',
    title:
      'The images this LIF file holds (its series), by their place in the project. Each opens as a dataset of its own.',
    selected: Math.max(
      0,
      shown.findIndex((image) => image.index === selected),
    ),
    choices: shown.map((image) => {
      const layout = file.layouts.get(image.index)
      const summary =
        layout === undefined
          ? image.path
          : `${image.path}: ${layout.width.toString()} × ${layout.height.toString()}${
              layout.sizeZ > 1 ? `, ${layout.sizeZ.toString()} z planes` : ''
            }${layout.sizeT > 1 ? `, ${layout.sizeT.toString()} time points` : ''}${
              layout.sizeTiles > 1 ? `, ${layout.sizeTiles.toString()} tiles` : ''
            }`

      return {
        label: image.path,
        url:
          image.index === first
            ? file.sourceUrl
            : withHashParameters(file.sourceUrl, { image: image.index }),
        title: summary,
      }
    }),
  }
}

// One open per file, shared by the loaders of its images, channels and
// planes.
function openLifFile(sourceUrl: string, fetcher: typeof fetch): Promise<LifFile> {
  const cached = openFiles.get(sourceUrl)
  const file = cached ?? readLifFile(sourceUrl, fetcher)

  // Map order is insertion order; re-inserting marks the file most recent.
  openFiles.delete(sourceUrl)
  openFiles.set(sourceUrl, file)

  if (cached === undefined) {
    file.catch(() => {
      if (openFiles.get(sourceUrl) === file) {
        openFiles.delete(sourceUrl)
      }
    })
  }

  for (const oldest of openFiles.keys()) {
    if (openFiles.size <= OPEN_FILE_LIMIT) {
      break
    }

    openFiles.delete(oldest)
  }

  return file
}

async function readLifFile(sourceUrl: string, fetcher: typeof fetch): Promise<LifFile> {
  // The size is in Content-Range when the host exposes it (S3), and
  // otherwise from a HEAD sent alongside (the BioImage Archive and Zenodo
  // hide Content-Range from scripts).
  const sizeFromHead = fetchHead(fetcher, sourceUrl).then(
    (response) => {
      const length = Number(response.headers.get('Content-Length'))
      return response.ok && Number.isSafeInteger(length) && length > 0
        ? length
        : undefined
    },
    () => undefined,
  )
  const head = await fetchFileRange(
    fetcher,
    sourceUrl,
    0,
    HEAD_READ_BYTES,
    undefined,
    true,
  )
  const header = readLifFileHeader(head.bytes)
  const byteLength = head.total ?? (await sizeFromHead)

  if (byteLength === undefined) {
    throw new Error(
      'The host did not tell the LIF file size: it sends neither Content-Range nor a Content-Length for HEAD requests.',
    )
  }

  if (header.xmlByteLength > MAX_XML_BYTES) {
    throw new Error(
      `The LIF file’s XML is ${megabytes(header.xmlByteLength)}; the viewer reads up to ${megabytes(MAX_XML_BYTES)}.`,
    )
  }

  const blocksStart = header.xmlOffset + header.xmlByteLength

  if (blocksStart > byteLength) {
    throw new Error('The LIF file ends inside its XML; it may be cut short.')
  }

  const document = parseLifXml(
    decodeLifXml(await readXml(fetcher, sourceUrl, head.bytes, header)),
  )
  const predicted = new Map<string, PredictedBlock>()
  let position = blocksStart

  for (const block of document.memoryBlocks) {
    const headerByteLength = lifMemoryBlockHeaderByteLength(document.version, block.id)

    if (!predicted.has(block.id)) {
      predicted.set(block.id, { position, headerByteLength, size: block.size })
    }

    position += headerByteLength + block.size
  }

  const layouts = new Map<number, LifImageLayout>()
  const unreadable: { image: LifImageDescription; reason: string }[] = []

  for (const image of document.images) {
    try {
      const layout = lifImageLayout(image)
      const block = predicted.get(image.memoryBlockId)

      if (
        block !== undefined &&
        block.position + block.headerByteLength + lifLayoutByteLength(layout) > byteLength
      ) {
        throw new LifUnreadableImageError(
          'the file ends before its pixels; it may be cut short',
        )
      }

      layouts.set(image.index, layout)
    } catch (error) {
      if (!(error instanceof LifUnreadableImageError)) {
        throw error
      }

      unreadable.push({ image, reason: error.message })
    }
  }

  return {
    sourceUrl,
    version: byteRangeFileVersion(byteLength, head.validator),
    byteLength,
    document,
    blocksStart,
    predicted,
    layouts,
    unreadable,
    blockStarts: new Map(),
  }
}

// The XML: from the first read, and the rest of it, when longer, in a
// second.
async function readXml(
  fetcher: typeof fetch,
  sourceUrl: string,
  head: Uint8Array,
  header: LifFileHeader,
): Promise<Uint8Array> {
  const end = header.xmlOffset + header.xmlByteLength

  if (end <= head.byteLength) {
    return head.subarray(header.xmlOffset, end)
  }

  const rest = (await fetchFileRange(fetcher, sourceUrl, head.byteLength, end)).bytes
  const xml = new Uint8Array(header.xmlByteLength)

  xml.set(head.subarray(header.xmlOffset))
  xml.set(rest, head.byteLength - header.xmlOffset)
  return xml
}

// Where a memory block's data starts: after its header at the place the
// XML's order gives, checked by reading that header; else found by walking
// the file's block headers from the first.
function memoryBlockDataStart(
  file: LifFile,
  id: string,
  fetcher: typeof fetch,
  byteRangeCache: PersistentByteRangeCache | null,
): Promise<number> {
  const known = file.blockStarts.get(id)

  if (known !== undefined) {
    return known
  }

  const found = findMemoryBlock(file, id, fetcher, byteRangeCache)

  file.blockStarts.set(id, found)
  found.catch(() => {
    if (file.blockStarts.get(id) === found) {
      file.blockStarts.delete(id)
    }
  })

  return found
}

async function findMemoryBlock(
  file: LifFile,
  id: string,
  fetcher: typeof fetch,
  byteRangeCache: PersistentByteRangeCache | null,
): Promise<number> {
  const block = file.predicted.get(id)

  if (block !== undefined && block.position + block.headerByteLength <= file.byteLength) {
    const header = readLifMemoryBlockHeader(
      await readLifRange({
        file,
        fetcher,
        byteRangeCache,
        start: block.position,
        end: block.position + block.headerByteLength,
        signal: NEVER_ABORTED,
        write: true,
      }),
      file.document.version,
    )

    if (header?.id === id && header.size === block.size) {
      return block.position + header.headerByteLength
    }
  }

  file.walk ??= walkMemoryBlocks(file, fetcher)

  const walked = (await file.walk).get(id)

  if (walked === undefined) {
    throw new Error(`The LIF file has no memory block ${id}, which its XML names.`)
  }

  return walked
}

// Every memory block's data start, from reading each header in turn: one
// request a block.
async function walkMemoryBlocks(
  file: LifFile,
  fetcher: typeof fetch,
): Promise<ReadonlyMap<string, number>> {
  const starts = new Map<string, number>()
  let position = file.blocksStart

  for (let count = 0; count <= file.document.memoryBlocks.length; count += 1) {
    if (position >= file.byteLength) {
      break
    }

    const header = readLifMemoryBlockHeader(
      (
        await fetchFileRange(
          fetcher,
          file.sourceUrl,
          position,
          Math.min(file.byteLength, position + WALK_READ_BYTES),
        )
      ).bytes,
      file.document.version,
    )

    // Zeros at the end of the file, as newer writers leave, or no block.
    if (header === null) {
      break
    }

    if (!starts.has(header.id)) {
      starts.set(header.id, position + header.headerByteLength)
    }

    position += header.headerByteLength + header.size
  }

  return starts
}

function readLifRange(options: {
  readonly file: LifFile
  readonly fetcher: typeof fetch
  readonly byteRangeCache: PersistentByteRangeCache | null
  readonly start: number
  readonly end: number
  readonly signal: AbortSignal
  readonly write: boolean
}): Promise<Uint8Array> {
  const { file, fetcher, start, end, signal } = options

  return fetchByteRangeWithCache({
    cache: options.byteRangeCache,
    namespace: LIF_FRAME_CACHE_NAMESPACE,
    url: file.sourceUrl,
    version: file.version,
    start,
    end,
    signal,
    write: options.write,
    fetchRange: async (rangeSignal) =>
      (await fetchFileRange(fetcher, file.sourceUrl, start, end, rangeSignal)).bytes,
  })
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`
}
