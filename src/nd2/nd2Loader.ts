// Nikon ND2 images (version 2 and 3 files), read over HTTP Range requests.
// Opening reads the file's start, its end (the chunk map) and three metadata
// chunks. Each frame holds every channel, row by row, with no pyramid, so the
// loader shows one level, in tiles cut from bands of rows that the loaders of
// every channel share: a band is read once for all of them, as a stripped
// TIFF's bands are (see src/tiff/strips.ts). A compressed frame is one zlib
// stream, read and inflated whole, then shared the same way. The layout is
// in nd2Format.ts.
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
import { notifyFallback, type FallbackNotifier } from '../data/fallbackNotice'
import { retryingFetch } from '../data/fetchRetry'
import { fetchHead, readRangeReply } from '../data/hostResponses'
import {
  DEFAULT_CHANNEL_COLORS,
  type ImagePyramidChannelInfo,
  type ImagePyramidLoader,
  type ImagePyramidPlane,
  type ImagePyramidPositions,
  type ImagePyramidTimeSeries,
  type ImagePyramidZStack,
} from '../data/imagePyramid'
import {
  byteRangeFileVersion,
  defaultPersistentByteRangeCache,
  fetchByteRangeWithCache,
  responseValidator,
  type PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'
import { StripBandCache } from '../tiff/strips'
import { abortable } from '../utils/abortable'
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
const OPEN_FILE_LIMIT = 4
// Loaders derived for other planes, kept by the loader they come from.
const CACHED_PLANE_LOADERS = 8

export { isNd2Url }

const frameBands = new StripBandCache(BAND_CACHE_BYTES)
const openFiles = new Map<string, Promise<Nd2File>>()
releaseWithDatasets(openFiles)

// Tests open different fake files at one URL.
export function clearOpenNd2Files(): void {
  openFiles.clear()
  frameBands.clear()
}

export interface OpenNd2ImageOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
}

// What `#c=`, `#t=`, `#z=` and `#p=` in the URL select: a channel, time
// point, z plane and stage position, each counted from 0.
interface Nd2Selection {
  readonly sourceUrl: string
  readonly channel?: number
  readonly t?: number
  readonly z?: number
  readonly p?: number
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
  const selection = parseNd2Selection(url)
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
  })
}

interface Nd2LoaderOptions {
  readonly url: string
  readonly selection: Nd2Selection
  readonly file: Nd2File
  readonly fetcher: typeof fetch
  readonly byteRangeCache: PersistentByteRangeCache | null
}

export class Nd2ImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels = imagePixels(ND2_TILE_SIZE)
  readonly tileHeight: ImagePixels = imagePixels(ND2_TILE_SIZE)
  readonly numLevels = 1
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  // Tiles are cut from bands of rows read once for many tiles.
  readonly tilesFromSharedReads = true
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

  bestLevel(): number {
    return 0
  }

  tilesForBbox(_level: number, bbox: BBox): readonly TileIndex[] {
    const micrometersPerPixel = this.units.micrometersPerPixel

    return tilesForBboxOnAxes(
      bbox,
      {
        origin: 0,
        imageExtent: this.imageWidth * micrometersPerPixel,
        micrometersPerPixel,
        tileSize: this.tileWidth,
        tileCount: Math.ceil(this.imageWidth / this.tileWidth),
      },
      {
        origin: 0,
        imageExtent: this.imageHeight * micrometersPerPixel,
        micrometersPerPixel,
        tileSize: this.tileHeight,
        tileCount: Math.ceil(this.imageHeight / this.tileHeight),
      },
    )
  }

  tilesForLevel(): readonly TileIndex[] {
    const tiles: TileIndex[] = []

    for (let row = 0; row < Math.ceil(this.imageHeight / this.tileHeight); row += 1) {
      for (let col = 0; col < Math.ceil(this.imageWidth / this.tileWidth); col += 1) {
        tiles.push({ col, row })
      }
    }

    return tiles
  }

  tileBounds(_level: number, col: number, row: number): BBox {
    const micrometersPerPixel = this.units.micrometersPerPixel
    const width = this.imageWidth * micrometersPerPixel
    const height = this.imageHeight * micrometersPerPixel

    return {
      minX: micrometers(Math.max(0, col * this.tileWidth * micrometersPerPixel)),
      maxX: micrometers(
        Math.min(width, (col + 1) * this.tileWidth * micrometersPerPixel),
      ),
      minY: micrometers(Math.max(0, row * this.tileHeight * micrometersPerPixel)),
      maxY: micrometers(
        Math.min(height, (row + 1) * this.tileHeight * micrometersPerPixel),
      ),
    }
  }

  tileSourceSize(
    _level: number,
    col: number,
    row: number,
  ): { readonly width: ImagePixels; readonly height: ImagePixels } {
    return {
      width: imagePixels(
        Math.max(1, Math.min(this.tileWidth, this.imageWidth - col * this.tileWidth)),
      ),
      height: imagePixels(
        Math.max(1, Math.min(this.tileHeight, this.imageHeight - row * this.tileHeight)),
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

  async fetchTileBytes(
    _level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const { file } = this
    const size = this.tileSourceSize(0, col, row)
    const window = {
      left: col * this.tileWidth,
      top: row * this.tileHeight,
      width: size.width,
      height: size.height,
    }
    const frame = nd2SequenceIndex(file.loops, { t: this.t, p: this.p, z: this.z })
    const chunk = file.frames.get(frame)
    const channelPixelBytes =
      file.componentsPerChannel * (file.attributes.bitsPerComponent / 8)
    const tile = new Uint8Array(this.tileWidth * this.tileHeight * channelPixelBytes)

    // A frame the acquisition did not reach is blank.
    if (chunk === undefined) {
      return tile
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

    cutChannelTile({
      bands,
      tile,
      window,
      tileWidth: this.tileWidth,
      widthBytes: file.attributes.widthBytes,
      pixelBytes: file.attributes.componentCount * (file.attributes.bitsPerComponent / 8),
      channelOffsetBytes: this.channelIndex * channelPixelBytes,
      channelPixelBytes,
    })

    return tile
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
  ): Promise<Uint8Array> {
    const { file } = this
    const top = band * layout.bandRows
    const bottom = Math.min(file.attributes.height, top + layout.bandRows)

    return this.readCached(
      pixelOffset + top * file.attributes.widthBytes,
      pixelOffset + bottom * file.attributes.widthBytes,
      signal,
    )
  }

  // The whole chunk is read, since only its header gives the stream's
  // length, and the stream after the timestamp is inflated.
  private async readCompressedFrame(
    frame: number,
    chunk: Nd2FrameChunk,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const { attributes } = this.file
    const bytes = await this.readCached(chunk.offset, chunk.end, signal)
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

  private readCached(
    start: number,
    end: number,
    signal: AbortSignal,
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
      fetchRange: async (rangeSignal) =>
        (await fetchRange(this.options.fetcher, file.sourceUrl, start, end, rangeSignal))
          .bytes,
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

// Copies one channel's samples of the rows and columns in `window` from the
// bands into `tile` (`tileWidth` pixels per row, zero outside the window).
export function cutChannelTile(options: {
  readonly bands: readonly { readonly top: number; readonly bytes: Uint8Array }[]
  readonly tile: Uint8Array
  readonly window: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly tileWidth: number
  readonly widthBytes: number
  // Bytes per pixel, every channel's together.
  readonly pixelBytes: number
  readonly channelOffsetBytes: number
  readonly channelPixelBytes: number
}): void {
  const { bands, tile, window, widthBytes, pixelBytes, channelPixelBytes } = options
  const tileRowBytes = options.tileWidth * channelPixelBytes
  const contiguous = channelPixelBytes === pixelBytes

  for (const band of bands) {
    const bandRows = Math.floor(band.bytes.byteLength / widthBytes)
    const firstRow = Math.max(window.top, band.top)
    const lastRow = Math.min(window.top + window.height, band.top + bandRows)

    for (let row = firstRow; row < lastRow; row += 1) {
      const source =
        (row - band.top) * widthBytes +
        window.left * pixelBytes +
        options.channelOffsetBytes
      const target = (row - window.top) * tileRowBytes

      if (contiguous) {
        tile.set(band.bytes.subarray(source, source + window.width * pixelBytes), target)
        continue
      }

      for (let x = 0; x < window.width; x += 1) {
        const from = source + x * pixelBytes
        const to = target + x * channelPixelBytes

        for (let byte = 0; byte < channelPixelBytes; byte += 1) {
          tile[to + byte] = band.bytes[from + byte] ?? 0
        }
      }
    }
  }
}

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
  const head = await fetchRange(fetcher, sourceUrl, 0, HEAD_READ_BYTES, undefined, true)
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
  const tail = await fetchRange(fetcher, sourceUrl, tailStart, byteLength)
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
      readBytes(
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

interface KnownBytes {
  readonly start: number
  readonly bytes: Uint8Array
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
  const bytes = await readBytes(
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

async function readBytes(
  fetcher: typeof fetch,
  url: string,
  known: readonly KnownBytes[],
  start: number,
  end: number,
): Promise<Uint8Array> {
  for (const read of known) {
    if (start >= read.start && end <= read.start + read.bytes.byteLength) {
      return read.bytes.subarray(start - read.start, end - read.start)
    }
  }

  return (await fetchRange(fetcher, url, start, end)).bytes
}

interface RangeRead {
  readonly bytes: Uint8Array
  // The file size from Content-Range, when the host lets scripts read it.
  readonly total?: number
  readonly validator?: string
}

// Bytes [start, end) of the file. `mayEndEarly` is for the first read, made
// before the file's size is known.
async function fetchRange(
  fetcher: typeof fetch,
  url: string,
  start: number,
  end: number,
  signal?: AbortSignal,
  mayEndEarly = false,
): Promise<RangeRead> {
  // Chromium's HTTP cache lets one Range request to a URL through at a time;
  // frames are kept in the byte-range cache instead.
  const response = await fetcher(url, {
    headers: { Range: `bytes=${start.toString()}-${(end - 1).toString()}` },
    cache: 'no-store',
    ...(signal === undefined ? {} : { signal }),
  })
  // Only the headers are read here, so the file's size and validator are
  // taken before the body is.
  const total = Number(
    /\/(\d+)\s*$/.exec(response.headers.get('Content-Range') ?? '')?.[1],
  )
  const validator = responseValidator(response.headers)

  return {
    bytes: await readRangeReply(response, {
      url,
      start,
      end,
      ...(mayEndEarly ? { mayEndEarly } : {}),
    }),
    ...(Number.isSafeInteger(total) && total > 0 ? { total } : {}),
    ...(validator === undefined ? {} : { validator }),
  }
}

function parseNd2Selection(url: string): Nd2Selection {
  const parsed = new URL(url)
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''))
  const index = (name: string): number | undefined => {
    const value = params.get(name)
    const number = value === null || value.trim() === '' ? Number.NaN : Number(value)

    return Number.isInteger(number) && number >= 0 ? number : undefined
  }
  const channel = index('c')
  const t = index('t')
  const z = index('z')
  const p = index('p')

  parsed.hash = ''

  return {
    sourceUrl: parsed.toString(),
    ...(channel === undefined ? {} : { channel }),
    ...(t === undefined ? {} : { t }),
    ...(z === undefined ? {} : { z }),
    ...(p === undefined ? {} : { p }),
  }
}

function withHashParameters(
  url: string,
  values: Readonly<Record<string, number>>,
): string {
  const parsed = new URL(url)
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''))

  for (const [name, value] of Object.entries(values)) {
    params.set(name, value.toString())
  }

  parsed.hash = params.toString()
  return parsed.toString()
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

// The plane a z-stack opens on, as the morphology image picks it.
function middlePlane(sizeZ: number): number {
  return Math.max(0, Math.floor((sizeZ - 1) / 2))
}

function clampIndex(index: number, size: number): number {
  return Math.min(Math.max(0, Math.round(index)), Math.max(0, size - 1))
}
