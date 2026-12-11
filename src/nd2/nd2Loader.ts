// Nikon ND2 images (version 2 and 3 files), read over HTTP Range requests.
// Opening reads the file's start, its end (the chunk map) and three metadata
// chunks. Each frame holds every channel, row by row, with no pyramid: tiles
// are cut from bands of rows that the loaders of every channel share, a band
// read once for all of them, as a stripped TIFF's bands are (see
// src/tiff/strips.ts), and the loader makes reduced levels from the rows, a
// level's rows from the level above's, kept in memory (plan 31, M3). A
// compressed frame is one zlib stream, read and inflated whole, then shared
// the same way. The 3D view reads a z-stack's planes whole and averages them
// into levels the loader makes, as for CZI and LIF. The layout is in
// nd2Format.ts.
import { TIFF_COMPRESSION_NONE, type TiffTileDecodeMetadata } from '../codecs/tiffTile'
import {
  imagePixels,
  micrometers,
  tilesForBboxOnAxes,
  type BBox,
  type ImagePixels,
  type TileIndex,
  type UnitsDescriptor,
} from '../data/coords'
import { releaseWithDatasets } from '../data/datasetResources'
import { halvedLevelSizes, halveRows, type HalvedLevelSize } from '../data/halvedLevels'
import { notifyFallback, type FallbackNotifier } from '../data/fallbackNotice'
import { retryingFetch } from '../data/fetchRetry'
import { fetchHead } from '../data/hostResponses'
import {
  DEFAULT_CHANNEL_COLORS,
  type ImagePyramidChannelInfo,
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
import { fetchFileRange, readFileBytes, type KnownBytes } from '../data/rangeFileReads'
import { cutChannelTile, type RowBand } from '../data/rowBands'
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
import { isNd2Url } from './nd2Url'
import {
  ND2_CHUNK_HEADER_BYTES,
  ND2_FRAME_TIMESTAMP_BYTES,
  decodeNd2Metadata,
  nd2Attributes,
  nd2ExperimentLoops,
  nd2FrameChunkOffsets,
  nd2FrameDataStarts,
  nd2LoopCount,
  nd2MetadataChunkNames,
  nd2PictureMetadata,
  nd2SequenceIndex,
  readNd2ChunkHeader,
  readNd2ChunkMap,
  readNd2ChunkMapOffset,
  readNd2FileVersion,
  type Nd2Attributes,
  type Nd2Loop,
  type Nd2PictureMetadata,
} from './nd2Format'
import { inflateNd2Zlib, Nd2InflateLimitError } from './nd2Variant'

export const ND2_TILE_SIZE = 512
export const ND2_FRAME_CACHE_NAMESPACE = 'nd2-frame'

// The file signature chunk is 112 bytes.
const HEAD_READ_BYTES = 4096
// The chunk map and often the metadata chunks are near the end of the file.
const TAIL_READ_BYTES = 1024 * 1024
// Metadata chunks larger than this are not read.
const MAX_METADATA_CHUNK_BYTES = 64 * 1024 * 1024
// Bands of rows aim for this size, the persistent byte-range cache's entry
// limit.
const BAND_TARGET_BYTES = 8 * 1024 * 1024
// Bands kept in memory, for every open ND2 file together.
const BAND_CACHE_BYTES = 256 * 1024 * 1024
// A compressed frame is inflated whole and kept as one band, so it must fit
// in the band cache with room for others.
const MAX_COMPRESSED_FRAME_BYTES = BAND_CACHE_BYTES / 2
// The first frame's header and as much of its name as tells whether the
// names are padded.
const FRAME_HEADER_READ_BYTES = ND2_CHUNK_HEADER_BYTES + 32
// Rows of reduced levels kept in memory, for every open ND2 file together:
// a level's row of tiles is made from two of the level above, and the first
// reduced level's from the frame's rows, cut to the channel this many bytes
// of rows at a time (an even number of rows, about a band) with this many
// such reads ahead.
const REDUCED_ROW_CACHE_BYTES = 128 * 1024 * 1024
const REDUCED_CHUNK_BYTES = 8 * 1024 * 1024
const REDUCED_CHUNKS_AHEAD = 2
const REDUCED_IMAGE_ROWS_AT_ONCE = 2
// The view reads a level whose pixels are at most this many screen pixels
// across, as for other images.
const MAX_SOURCE_PIXEL_SCREEN_SIZE = 1.5
// What the volume plane cache keeps a channel's averaged plane as.
const VOLUME_PLANE_NAMESPACE = 'nd2-plane'
// Frame bands the 3D view reads, kept for every open ND2 file together, so
// that the other channels' reads of a frame, which holds every channel, find
// them: a two-channel stack is read once, not once per channel.
const VOLUME_BAND_CACHE_BYTES = 96 * 1024 * 1024
const OPEN_FILE_LIMIT = 4
// Loaders derived for other planes, kept by the loader they come from.
const CACHED_PLANE_LOADERS = 8

export { isNd2Url }

const frameBands = new StripBandCache(BAND_CACHE_BYTES)
const reducedRows = new StripBandCache(REDUCED_ROW_CACHE_BYTES)
const volumeBands = new StripBandCache(VOLUME_BAND_CACHE_BYTES)
// Rows of the first reduced level made at once, the rest waiting in the
// order they were asked for: top to bottom for a level below.
const reducingImageRows = createAsyncLimiter(REDUCED_IMAGE_ROWS_AT_ONCE)
const openFiles = new Map<string, Promise<Nd2File>>()
releaseWithDatasets(openFiles)

// Tests open different fake files at one URL.
export function clearOpenNd2Files(): void {
  openFiles.clear()
  frameBands.clear()
  reducedRows.clear()
  volumeBands.clear()
}

export interface OpenNd2ImageOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
  // Where the 3D view keeps averaged planes; the browser's by default.
  readonly volumePlaneCache?: VolumePlaneCache | null
}

interface Nd2File {
  readonly sourceUrl: string
  // See byteRangeFileVersion.
  readonly version: string
  readonly attributes: Nd2Attributes
  readonly loops: readonly Nd2Loop[]
  readonly picture: Nd2PictureMetadata
  readonly channelCount: number
  readonly componentsPerChannel: number
  // Each frame's chunk, by sequence index.
  readonly frames: ReadonlyMap<number, Nd2FrameChunk>
}

interface Nd2FrameChunk {
  readonly offset: number
  // Where the next chunk starts.
  readonly end: number
  // From the start of the chunk to its data: the timestamp, then the pixels.
  readonly dataStart: number
}

export async function openNd2Image(
  url: string,
  signal?: AbortSignal,
  onFallback?: FallbackNotifier,
  options: OpenNd2ImageOptions = {},
): Promise<Nd2ImagePyramidLoader> {
  const selection = parsePlaneSelection(url)
  const fetcher = retryingFetch(
    options.fetcher === undefined ? {} : { fetcher: options.fetcher },
  )
  const file = await abortable(openNd2File(selection.sourceUrl, fetcher), signal)
  if (file.picture.micrometersPerPixel === undefined) {
    notifyFallback(onFallback, {
      source: 'ND2 image',
      message:
        'The file does not give a pixel size, so the scale bar assumes 1 µm per pixel.',
      coalesceKey: `nd2-pixel-size:${selection.sourceUrl}`,
    })
  }

  return new Nd2ImagePyramidLoader({
    url,
    selection,
    file,
    fetcher,
    byteRangeCache:
      options.byteRangeCache === undefined
        ? defaultPersistentByteRangeCache()
        : options.byteRangeCache,
    ...(options.volumePlaneCache === undefined
      ? {}
      : { volumePlaneCache: options.volumePlaneCache }),
  })
}

interface Nd2LoaderOptions {
  readonly url: string
  readonly selection: PlaneSelection
  readonly file: Nd2File
  readonly fetcher: typeof fetch
  readonly byteRangeCache: PersistentByteRangeCache | null
  readonly volumePlaneCache?: VolumePlaneCache | null
}

export class Nd2ImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels = imagePixels(ND2_TILE_SIZE)
  readonly tileHeight: ImagePixels = imagePixels(ND2_TILE_SIZE)
  readonly numLevels: number
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  // Tiles are cut from bands of rows read once for many tiles.
  readonly tilesFromSharedReads = true
  readonly volumePlaneStrides = true
  private readonly options: Nd2LoaderOptions
  private readonly file: Nd2File
  private readonly channelIndex: number
  // The frame coordinates this loader reads.
  private readonly t: number
  private readonly z: number
  private readonly p: number
  // The loader `atPlane` derives planes from: this one, unless it was derived.
  private readonly root: Nd2ImagePyramidLoader
  // On the root: loaders derived for other planes, most recent last.
  private readonly planeLoaders = new Map<string, Nd2ImagePyramidLoader>()
  // The image and the reduced levels the loader makes, down to one tile.
  private readonly levelSizes: readonly HalvedLevelSize[]
  // On the root: volumeLevels, once worked out, by plane stride.
  private readonly volumeLevelLists = new Map<
    number,
    readonly ImagePyramidVolumeLevel[]
  >()

  constructor(options: Nd2LoaderOptions, root?: Nd2ImagePyramidLoader) {
    const { file, selection } = options
    const { attributes } = file
    const sizeT = nd2LoopCount(file.loops, 'time')
    const sizeZ = nd2LoopCount(file.loops, 'z')
    const sizeP = nd2LoopCount(file.loops, 'position')

    this.options = options
    this.root = root ?? this
    this.url = options.url
    this.file = file
    this.channelIndex = clampIndex(selection.channel ?? 0, file.channelCount)
    this.t = clampIndex(selection.t ?? 0, sizeT)
    this.z = clampIndex(selection.z ?? middlePlane(sizeZ), sizeZ)
    this.p = clampIndex(selection.p ?? 0, sizeP)
    this.imageWidth = imagePixels(attributes.width)
    this.imageHeight = imagePixels(attributes.height)
    this.levelSizes = halvedLevelSizes(this.imageWidth, this.imageHeight, ND2_TILE_SIZE)
    this.numLevels = this.levelSizes.length
    this.units = {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(file.picture.micrometersPerPixel ?? 1),
      origin: 'top-left',
      imageYAxis: 'down',
    }
    this.channels = nd2Channels(file, this.channelIndex, options.url, sizeZ)

    if (sizeZ > 1) {
      const step = file.loops.find((loop) => loop.kind === 'z')?.stepMicrometers

      this.zStack = {
        sizeZ,
        ...(step === undefined ? {} : { micrometersPerPlane: step }),
        defaultZPlane: this.z,
      }
    }

    if (sizeT > 1) {
      const period = file.loops.find((loop) => loop.kind === 'time')?.periodMs
      const timeStep = period === undefined ? undefined : timeStepFromMilliseconds(period)

      this.timeSeries = {
        sizeT,
        defaultTimePoint: this.t,
        ...(timeStep === undefined ? {} : { timeStep }),
      }
    }

    if (sizeP > 1) {
      const positions = file.loops.find((loop) => loop.kind === 'position')?.positions
      const names = positions?.map((position) => position.name)

      this.positions = {
        sizeP,
        defaultPosition: this.p,
        ...(names?.some((name) => name !== undefined) === true ? { names } : {}),
      }
    }
  }

  // Planes are derived from the loader that was opened, so its own plane maps
  // back to it, and to its URL and caches.
  atPlane(plane: ImagePyramidPlane): Nd2ImagePyramidLoader {
    const root = this.root

    if (root !== this) {
      return root.atPlane({
        z: plane.z ?? this.z,
        t: plane.t ?? this.t,
        p: plane.p ?? this.p,
      })
    }

    const { loops } = this.file
    const t = clampIndex(plane.t ?? this.t, nd2LoopCount(loops, 'time'))
    const z = clampIndex(plane.z ?? this.z, nd2LoopCount(loops, 'z'))
    const p = clampIndex(plane.p ?? this.p, nd2LoopCount(loops, 'position'))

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
    const loader = new Nd2ImagePyramidLoader(
      { ...this.options, url, selection: { ...this.options.selection, t, z, p } },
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
    const pixelSize = this.units.micrometersPerPixel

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
    const micrometersPerPixel = this.units.micrometersPerPixel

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
        imageExtent: this.imageHeight * micrometersPerPixel,
        micrometersPerPixel: micrometersPerPixel * scale,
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
    const micrometersPerPixel = this.units.micrometersPerPixel
    const width = this.imageWidth * micrometersPerPixel
    const height = this.imageHeight * micrometersPerPixel
    const tileWidth = this.tileWidth * scale * micrometersPerPixel
    const tileHeight = this.tileHeight * scale * micrometersPerPixel

    return {
      minX: micrometers(Math.max(0, col * tileWidth)),
      maxX: micrometers(Math.min(width, (col + 1) * tileWidth)),
      minY: micrometers(Math.max(0, row * tileHeight)),
      maxY: micrometers(Math.min(height, (row + 1) * tileHeight)),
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

  // Uncompressed samples of this loader's channel, as a TIFF tile of
  // `componentsPerChannel` samples (1, or 3 for an RGB camera).
  tileDecodeOptions(): TiffTileDecodeMetadata {
    const { attributes, componentsPerChannel } = this.file

    return {
      compression: TIFF_COMPRESSION_NONE,
      tileWidth: this.tileWidth,
      tileHeight: this.tileHeight,
      bitsPerSample: Array.from(
        { length: componentsPerChannel },
        () => attributes.bitsPerComponent,
      ),
      samplesPerPixel: componentsPerChannel,
      littleEndian: true,
      ...(componentsPerChannel === 3 ? { photometric: 2 } : {}),
    }
  }

  // Tiles are cut from bands shared with other tiles and channels.
  tileReadBytes(): Promise<number | null> {
    return Promise.resolve(null)
  }

  // A tile of the image, or of a reduced level, cut from that level's row of
  // tiles.
  async fetchTileBytes(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const pixelBytes = this.channelPixelBytes()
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
      return tile
    }

    const rows = await this.reducedRow(level, row, signal)
    const rowBytes = this.levelSize(level).width * pixelBytes

    for (let y = 0; y < size.height; y += 1) {
      const from = y * rowBytes + left * pixelBytes

      tile.set(
        rows.subarray(from, from + size.width * pixelBytes),
        y * this.tileWidth * pixelBytes,
      )
    }

    return tile
  }

  // This loader's channel in `window` of its frame, into `target`
  // (`targetWidth` pixels a row): cut from the bands of the rows, or from
  // the inflated frame. A frame the acquisition did not reach is blank.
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
    const { file } = this
    const frame = this.frameIndex(this.z)
    const chunk = file.frames.get(frame)

    if (chunk === undefined) {
      return
    }

    const bandKey = `${file.sourceUrl}|${file.version}|${frame.toString()}`
    const bands =
      file.attributes.compression === 'lossless'
        ? [
            {
              top: 0,
              bytes: await frameBands.get(
                `${bandKey}:inflated`,
                (frameSignal) => this.readCompressedFrame(frame, chunk, frameSignal),
                signal,
              ),
            },
          ]
        : await this.readBands(bandKey, chunk, window, signal)

    this.cutChannel(bands, window, target, targetWidth)
  }

  private cutChannel(
    bands: readonly RowBand[],
    window: {
      readonly left: number
      readonly top: number
      readonly width: number
      readonly height: number
    },
    target: Uint8Array,
    targetWidth: number,
  ): void {
    const { attributes } = this.file
    const channelPixelBytes = this.channelPixelBytes()

    cutChannelTile({
      bands,
      tile: target,
      window,
      tileWidth: targetWidth,
      widthBytes: attributes.widthBytes,
      pixelBytes: attributes.componentCount * (attributes.bitsPerComponent / 8),
      channelOffsetBytes: this.channelIndex * channelPixelBytes,
      channelPixelBytes,
    })
  }

  private channelPixelBytes(): number {
    const { file } = this
    return file.componentsPerChannel * (file.attributes.bitsPerComponent / 8)
  }

  // The frame of this loader's time point and position at plane `z`.
  private frameIndex(z: number): number {
    return nd2SequenceIndex(this.file.loops, { t: this.t, p: this.p, z })
  }

  // Row `row` of tiles of reduced level `level`, whole across the level, as
  // the channel's samples; kept in memory for the level's other tiles and the
  // levels below it.
  private reducedRow(
    level: number,
    row: number,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array> {
    const { file } = this
    const key = [
      file.sourceUrl,
      file.version,
      this.frameIndex(this.z).toString(),
      this.channelIndex.toString(),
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

  // A row of tiles of the first reduced level: the frame's rows under it,
  // cut to the channel a few at a time, and halved.
  private async reduceImageRows(row: number, signal: AbortSignal): Promise<Uint8Array> {
    const pixelBytes = this.channelPixelBytes()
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
          samplesPerPixel: this.file.componentsPerChannel,
          sampleBytes: this.sampleBytes(),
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
    const pixelBytes = this.channelPixelBytes()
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
          samplesPerPixel: this.file.componentsPerChannel,
          sampleBytes: this.sampleBytes(),
        }),
        half * (this.tileHeight / 2) * size.width * pixelBytes,
      )
    }

    return output
  }

  private sampleBytes(): 1 | 2 {
    return this.file.attributes.bitsPerComponent === 16 ? 2 : 1
  }

  private levelSize(level: number): HalvedLevelSize {
    const size = this.levelSizes[level]

    if (size === undefined) {
      throw new Error(`The ND2 image has no level ${level.toString()}.`)
    }

    return size
  }

  // The levels the 3D view can read this channel's z-stack at: the image and
  // its halvings in x and y, each with every z plane, or every
  // `planeStride`th from the first, made from the whole frames as they are
  // read, since the file has no reduced levels. RGB images are not read in
  // 3D.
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

    const levels =
      this.zStack !== undefined && this.file.componentsPerChannel === 1
        ? stackVolumeLevels({
            width: this.imageWidth,
            height: this.imageHeight,
            sizeZ: this.zStack.sizeZ,
            micrometersPerPixel: this.units.micrometersPerPixel,
            micrometersPerPlane: this.zStack.micrometersPerPlane,
            stride,
          })
        : []

    this.volumeLevelLists.set(stride, levels)
    return levels
  }

  // Reads every plane of this channel, or every `planeStride`th, at the
  // loader's time point and position, whole, and averages each
  // `2 ** level`-pixel square into a voxel. Bands are read past the band
  // cache, into a smaller one the other channels' reads share, and the
  // persistent cache is read but not added to, so a stack does not push out
  // what the 2D view keeps. Each plane's voxels are kept
  // in the volume plane cache instead, and a plane kept there is not read.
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
        new Error(`The ND2 image has no level ${level.toString()} to show in 3D.`),
      )
    }

    return readStackVolume({
      volumeLevel,
      bitsPerSample: this.file.attributes.bitsPerComponent,
      signal,
      onProgress,
      readPlane: (plane) => this.reduceVolumePlane(plane),
    })
  }

  // One plane of a volume: the frame's bands read whole, cut to the channel
  // and each square of `factor` pixels summed as they arrive, then averaged
  // into `output` and kept; or the voxels kept from an earlier read. A frame
  // the acquisition did not reach is blank.
  private async reduceVolumePlane(options: StackVolumePlane): Promise<void> {
    const { factor, output, width, signal } = options
    const { file } = this
    const { attributes } = file
    const frame = this.frameIndex(options.z)
    const chunk = file.frames.get(frame)

    if (chunk === undefined) {
      return
    }

    const cache =
      this.options.volumePlaneCache === undefined
        ? defaultVolumePlaneCache()
        : this.options.volumePlaneCache
    const key = {
      namespace: VOLUME_PLANE_NAMESPACE,
      url: file.sourceUrl,
      version: file.version,
      plane: frame * file.channelCount + this.channelIndex,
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
    const sampleBytes = this.sampleBytes()
    const bandKey = `${file.sourceUrl}|${file.version}|${frame.toString()}`
    const layout = nd2BandLayout(attributes)
    // Each band with its rows; an inflated frame is every row, its last
    // row's padding perhaps left out.
    const bands: Promise<{ readonly band: RowBand; readonly rows: number }>[] =
      attributes.compression === 'lossless'
        ? [
            (
              frameBands.peek(`${bandKey}:inflated`) ??
              volumeBands.get(
                `${bandKey}:inflated`,
                (bandSignal) => this.readCompressedFrame(frame, chunk, bandSignal, false),
                signal,
              )
            ).then((bytes) => ({ band: { top: 0, bytes }, rows: attributes.height })),
          ]
        : Array.from({ length: layout.bandCount }, async (_value, index) => {
            const top = index * layout.bandRows
            const key = `${bandKey}:${index.toString()}`
            const bytes = await (frameBands.peek(key) ??
              volumeBands.get(
                key,
                (bandSignal) =>
                  this.readBand(
                    chunk.offset + chunk.dataStart + ND2_FRAME_TIMESTAMP_BYTES,
                    layout,
                    index,
                    bandSignal,
                    false,
                  ),
                signal,
              ))

            return {
              band: { top, bytes },
              rows: Math.min(layout.bandRows, attributes.height - top),
            }
          })

    await Promise.all(
      bands.map(async (read) => {
        const { band, rows } = await read
        const samples = new Uint8Array(attributes.width * rows * sampleBytes)

        this.cutChannel(
          [band],
          { left: 0, top: band.top, width: attributes.width, height: rows },
          samples,
          attributes.width,
        )
        addBlockSums({
          sums,
          band: { top: band.top, bytes: samples },
          frameWidth: attributes.width,
          factor,
          width,
          sampleBytes,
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
      frameWidth: attributes.width,
      frameHeight: attributes.height,
    })

    void cache?.write(key, outputBytes.slice()).catch(noop)
  }

  private readBands(
    bandKey: string,
    chunk: Nd2FrameChunk,
    window: { readonly top: number; readonly height: number },
    signal: AbortSignal | undefined,
  ): Promise<{ readonly top: number; readonly bytes: Uint8Array }[]> {
    const layout = nd2BandLayout(this.file.attributes)
    const pixelOffset = chunk.offset + chunk.dataStart + ND2_FRAME_TIMESTAMP_BYTES

    return Promise.all(
      bandsForRows(layout, window.top, window.top + window.height).map(async (band) => ({
        top: band * layout.bandRows,
        bytes: await frameBands.get(
          `${bandKey}:${band.toString()}`,
          (bandSignal) => this.readBand(pixelOffset, layout, band, bandSignal),
          signal,
        ),
      })),
    )
  }

  private readBand(
    pixelOffset: number,
    layout: Nd2BandLayout,
    band: number,
    signal: AbortSignal,
    write = true,
  ): Promise<Uint8Array> {
    const { file } = this
    const top = band * layout.bandRows
    const bottom = Math.min(file.attributes.height, top + layout.bandRows)

    return this.readCached(
      pixelOffset + top * file.attributes.widthBytes,
      pixelOffset + bottom * file.attributes.widthBytes,
      signal,
      write,
    )
  }

  // The whole chunk is read, since only its header gives the stream's
  // length, and the stream after the timestamp is inflated.
  private async readCompressedFrame(
    frame: number,
    chunk: Nd2FrameChunk,
    signal: AbortSignal,
    write = true,
  ): Promise<Uint8Array> {
    const { attributes } = this.file
    const bytes = await this.readCached(chunk.offset, chunk.end, signal, write)
    const header = readNd2ChunkHeader(bytes)
    const dataEnd = header.dataStart + header.dataLength

    if (dataEnd > bytes.byteLength) {
      throw new Error(`The ND2 frame ${frame.toString()} is cut short.`)
    }

    // The frame's rows, padded as the image attributes say, are the most it
    // can come to; a stream that goes past them is not the frame they describe.
    const frameBytes = attributes.height * attributes.widthBytes
    const pixels = await inflateNd2Zlib(
      bytes.subarray(header.dataStart + ND2_FRAME_TIMESTAMP_BYTES, dataEnd),
      frameBytes,
    ).catch((error: unknown) => {
      throw error instanceof Nd2InflateLimitError
        ? new Error(
            `The ND2 frame ${frame.toString()} inflates to more than the ${frameBytes.toString()} bytes the image attributes give (${attributes.height.toString()} rows of ${attributes.widthBytes.toString()}).`,
            { cause: error },
          )
        : error
    })
    // Rows are padded as uncompressed frames' are; the last row's padding
    // may be left out.
    const expected =
      (attributes.height - 1) * attributes.widthBytes + nd2RowPixelBytes(attributes)

    if (pixels.byteLength < expected) {
      throw new Error(
        `The ND2 frame ${frame.toString()} inflates to ${pixels.byteLength.toString()} bytes; the image attributes give ${expected.toString()}.`,
      )
    }

    return pixels
  }

  // `write`: whether a range read from the host is added to the persistent
  // cache (not for the 3D view's planes).
  private readCached(
    start: number,
    end: number,
    signal: AbortSignal,
    write = true,
  ): Promise<Uint8Array> {
    const { file } = this

    return fetchByteRangeWithCache({
      cache: this.options.byteRangeCache,
      namespace: ND2_FRAME_CACHE_NAMESPACE,
      url: file.sourceUrl,
      version: file.version,
      start,
      end,
      signal,
      write,
      fetchRange: async (rangeSignal) =>
        (
          await fetchFileRange(
            this.options.fetcher,
            file.sourceUrl,
            start,
            end,
            rangeSignal,
          )
        ).bytes,
    })
  }
}

interface Nd2BandLayout {
  readonly bandRows: number
  readonly bandCount: number
}

// Bands of whole rows, of about BAND_TARGET_BYTES each and no more, split
// evenly over the frame.
function nd2BandLayout(attributes: Nd2Attributes): Nd2BandLayout {
  const maxRows = Math.max(1, Math.floor(BAND_TARGET_BYTES / attributes.widthBytes))
  const bandCount = Math.ceil(attributes.height / maxRows)

  return { bandRows: Math.ceil(attributes.height / bandCount), bandCount }
}

function bandsForRows(layout: Nd2BandLayout, top: number, bottom: number): number[] {
  const first = Math.floor(top / layout.bandRows)
  const last = Math.min(layout.bandCount - 1, Math.floor((bottom - 1) / layout.bandRows))

  return Array.from({ length: last - first + 1 }, (_value, index) => first + index)
}

function levelScale(level: number): number {
  return 2 ** level
}

function noop(): void {}

function nd2Channels(
  file: Nd2File,
  ownChannel: number,
  url: string,
  sizeZ: number,
): readonly ImagePyramidChannelInfo[] {
  const { attributes } = file
  const rgb = file.componentsPerChannel === 3
  const contrast = { min: 0, max: 2 ** attributes.significantBits - 1 }
  const zPlanes =
    sizeZ > 1
      ? Array.from({ length: sizeZ }, (_value, zIndex) => ({ zIndex }))
      : undefined

  return Array.from({ length: file.channelCount }, (_value, index) => {
    const metadata = file.picture.channels[index]
    const defaultColor = DEFAULT_CHANNEL_COLORS[index % DEFAULT_CHANNEL_COLORS.length]

    return {
      id: `Channel:${index.toString()}`,
      index,
      name: metadata?.name ?? (rgb ? 'RGB' : `Channel ${(index + 1).toString()}`),
      // An RGB channel is drawn in its own colours, as an SVS slide is.
      color: rgb ? [255, 255, 255] : (metadata?.color ?? defaultColor ?? [255, 255, 255]),
      contrast,
      // The loader's own channel is read from its URL.
      ...(index === ownChannel
        ? {}
        : { sourceUrl: withHashParameters(url, { c: index }) }),
      ...(zPlanes === undefined ? {} : { zPlanes }),
      ...(rgb ? { samplesPerPixel: 3, alphaFromIntensity: false } : {}),
    }
  })
}

// One open per file, shared by the loaders of its channels and planes.
function openNd2File(sourceUrl: string, fetcher: typeof fetch): Promise<Nd2File> {
  const cached = openFiles.get(sourceUrl)
  const file = cached ?? readNd2File(sourceUrl, fetcher)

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

async function readNd2File(sourceUrl: string, fetcher: typeof fetch): Promise<Nd2File> {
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
  const version = readNd2FileVersion(head.bytes)

  if (version.major < 2) {
    throw new Error(`ND2 version ${version.major.toString()} files cannot be read.`)
  }

  const byteLength = head.total ?? (await sizeFromHead)

  if (byteLength === undefined) {
    throw new Error(
      'The host did not tell the ND2 file size: it sends neither Content-Range nor a Content-Length for HEAD requests.',
    )
  }

  const tailStart = Math.max(0, byteLength - TAIL_READ_BYTES)
  const tail = await fetchFileRange(fetcher, sourceUrl, tailStart, byteLength)
  const known: KnownBytes[] = [
    { start: 0, bytes: head.bytes },
    { start: tailStart, bytes: tail.bytes },
  ]
  const mapOffset = readNd2ChunkMapOffset(tail.bytes)
  // The map's last entry is the signature and offset at the end of the file.
  const mapChunk = await readChunk(fetcher, sourceUrl, known, mapOffset, byteLength)
  const chunks = readNd2ChunkMap(mapChunk.data)
  const metadataNames = nd2MetadataChunkNames(chunks)

  if (metadataNames === null) {
    throw new Error('The ND2 file has no image attributes chunk.')
  }

  const chunkEnds = chunkEndOffsets(chunks, mapOffset)
  const frameChunks = nd2FrameChunkOffsets(chunks)
  const [firstFrame] = [...frameChunks].sort(([a], [b]) => a - b)

  if (firstFrame === undefined) {
    throw new Error('The ND2 file has no image frames.')
  }

  const metadataChunk = async (name: string) => {
    const offset = chunks.get(name)

    if (offset === undefined) {
      return undefined
    }

    const chunk = await readChunk(
      fetcher,
      sourceUrl,
      known,
      offset,
      chunkEnds.get(offset) ?? mapOffset,
    )
    return decodeNd2Metadata(chunk.data)
  }
  const [firstFrameIndex, firstFrameOffset] = firstFrame
  const [attributesRecord, experimentRecord, pictureRecord, frameHeader] =
    await Promise.all([
      metadataChunk(metadataNames.attributes),
      metadataChunk(metadataNames.experiment),
      metadataChunk(metadataNames.picture),
      readFileBytes(
        fetcher,
        sourceUrl,
        known,
        firstFrameOffset,
        Math.min(
          chunkEnds.get(firstFrameOffset) ?? mapOffset,
          firstFrameOffset + FRAME_HEADER_READ_BYTES,
        ),
      ).then(readNd2ChunkHeader),
    ])

  if (attributesRecord === undefined) {
    throw new Error('The ND2 file has no image attributes chunk.')
  }

  const attributes = nd2Attributes(attributesRecord)
  assertReadableFrames(attributes)

  const picture: Nd2PictureMetadata =
    pictureRecord === undefined ? { channels: [] } : nd2PictureMetadata(pictureRecord)
  // Each channel the picture metadata lists holds an equal share of the
  // components (3 for an RGB camera); without it, each component is one.
  const channelCount =
    picture.channels.length > 0 &&
    attributes.componentCount % picture.channels.length === 0
      ? picture.channels.length
      : attributes.componentCount
  const componentsPerChannel = attributes.componentCount / channelCount

  if (componentsPerChannel !== 1 && componentsPerChannel !== 3) {
    throw new Error(
      `ND2 channels of ${componentsPerChannel.toString()} components cannot be shown.`,
    )
  }

  if (
    attributes.compression === 'none' &&
    frameHeader.dataLength <
      ND2_FRAME_TIMESTAMP_BYTES + attributes.height * attributes.widthBytes
  ) {
    throw new Error('The ND2 frames are smaller than the image attributes say.')
  }

  const dataStart = nd2FrameDataStarts(firstFrameIndex, frameHeader)
  const frames = new Map<number, Nd2FrameChunk>()

  for (const [index, offset] of frameChunks) {
    frames.set(index, {
      offset,
      end: chunkEnds.get(offset) ?? mapOffset,
      dataStart: dataStart(index),
    })
  }

  return {
    sourceUrl,
    version: byteRangeFileVersion(byteLength, head.validator),
    attributes,
    loops:
      experimentRecord === undefined
        ? []
        : loopsForSequenceCount(
            nd2ExperimentLoops(experimentRecord),
            attributes.sequenceCount,
          ),
    picture,
    channelCount,
    componentsPerChannel,
    frames,
  }
}

function assertReadableFrames(attributes: Nd2Attributes): void {
  if (attributes.compression === 'lossy') {
    throw new Error(
      'This ND2 file stores its frames with lossy compression, which the viewer cannot read. Re-save it without compression, or with lossless compression, in NIS-Elements, or convert it to OME-TIFF.',
    )
  }

  if (attributes.bitsPerComponent !== 8 && attributes.bitsPerComponent !== 16) {
    throw new Error(
      `ND2 images of ${attributes.bitsPerComponent.toString()}-bit samples cannot be shown; 8- and 16-bit images can.`,
    )
  }

  if (attributes.widthBytes < nd2RowPixelBytes(attributes)) {
    throw new Error('The ND2 rows are shorter than the image width.')
  }

  const frameBytes = attributes.height * attributes.widthBytes

  if (attributes.compression === 'lossless' && frameBytes > MAX_COMPRESSED_FRAME_BYTES) {
    throw new Error(
      `This ND2 file's frames are compressed and ${megabytes(frameBytes)} each; the viewer inflates compressed frames whole, up to ${megabytes(MAX_COMPRESSED_FRAME_BYTES)}. Re-save it without compression in NIS-Elements, or convert it to OME-TIFF.`,
    )
  }
}

// A row's pixels, without padding.
function nd2RowPixelBytes(attributes: Nd2Attributes): number {
  return (attributes.width * attributes.componentCount * attributes.bitsPerComponent) / 8
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`
}

// An acquisition stopped early stores fewer frames than its loops describe:
// the outermost loop then counts only the steps it reached.
function loopsForSequenceCount(
  loops: readonly Nd2Loop[],
  sequenceCount: number,
): readonly Nd2Loop[] {
  const [outer, ...inner] = loops
  const innerCount = inner.reduce((product, loop) => product * loop.count, 1)

  if (
    outer === undefined ||
    sequenceCount <= 0 ||
    outer.count * innerCount <= sequenceCount
  ) {
    return loops
  }

  return [
    { ...outer, count: Math.max(1, Math.ceil(sequenceCount / innerCount)) },
    ...inner,
  ]
}

// Each chunk ends where the next one in the file starts.
function chunkEndOffsets(
  chunks: ReadonlyMap<string, number>,
  mapOffset: number,
): ReadonlyMap<number, number> {
  const offsets = [...new Set([...chunks.values(), mapOffset])].sort((a, b) => a - b)
  const ends = new Map<number, number>()

  for (let index = 0; index + 1 < offsets.length; index += 1) {
    ends.set(offsets[index] as number, offsets[index + 1] as number)
  }

  return ends
}

// The chunk at `offset`, which ends by `end`: from bytes already read when
// they hold it.
async function readChunk(
  fetcher: typeof fetch,
  url: string,
  known: readonly KnownBytes[],
  offset: number,
  end: number,
): Promise<{ readonly name: string; readonly data: Uint8Array }> {
  const bytes = await readFileBytes(
    fetcher,
    url,
    known,
    offset,
    Math.min(end, offset + MAX_METADATA_CHUNK_BYTES),
  )
  const header = readNd2ChunkHeader(bytes)
  const dataEnd = header.dataStart + header.dataLength

  if (dataEnd > bytes.byteLength) {
    throw new Error(`The ND2 chunk ${header.name} is larger than the viewer reads.`)
  }

  return { name: header.name, data: bytes.subarray(header.dataStart, dataEnd) }
}

// A time step in the largest unit that keeps it at least 1.
function timeStepFromMilliseconds(
  period: number,
): { readonly value: number; readonly unit: string } | undefined {
  if (!(period > 0)) {
    return undefined
  }

  for (const [unit, milliseconds] of [
    ['h', 3_600_000],
    ['min', 60_000],
    ['s', 1_000],
  ] as const) {
    if (period >= milliseconds) {
      return { value: period / milliseconds, unit }
    }
  }

  return { value: period, unit: 'ms' }
}
