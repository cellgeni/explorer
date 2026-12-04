// Zeiss CZI images, read over HTTP Range requests (plan 39). Opening reads
// the file header, then the subblock directory and the metadata XML. Each
// channel, z plane, time point and scene is one subblock at full resolution
// (a stack ZEN saved stitched, or a single field); mosaics of tiles are
// refused for now. A frame has no pyramid, so the loader shows one level,
// in tiles cut from bands of rows read once for every tile across them, as
// a stripped TIFF's are (see src/tiff/strips.ts). A Zstandard frame is
// decoded whole in the strip decode workers and kept as one band. The
// container's layout is in cziFormat.ts.
import { TIFF_COMPRESSION_NONE, type TiffTileDecodeMetadata } from '../codecs/tiffTile'
import {
  decodeTiffStripBand,
  type TiffStripBandDecodeOptions,
} from '../codecs/tiffStrips'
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
import { fetchHead } from '../data/hostResponses'
import {
  DEFAULT_CHANNEL_COLORS,
  type ImagePyramidChannelContrast,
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
import { StripBandCache } from '../tiff/strips'
import { abortable } from '../utils/abortable'
import { sharedStripDecodePool } from '../workers/tileDecodePool'
import {
  CZI_COMPRESSION_NONE,
  CZI_COMPRESSION_ZSTD0,
  CZI_COMPRESSION_ZSTD1,
  CZI_METADATA_XML_OFFSET,
  CZI_PIXEL_TYPES,
  CZI_SEGMENT_HEADER_BYTES,
  cziCompressionName,
  cziSegmentByteLength,
  cziSubBlockHeaderByteLength,
  interleaveCziHiLoBytes,
  readCziDirectory,
  readCziFileHeader,
  readCziMetadataHeader,
  readCziSegmentHeader,
  readCziSubBlockHeader,
  readCziZstd1Header,
  type CziPixelType,
} from './cziFormat'
import {
  cziFrameKey,
  cziImageLayout,
  type CziFrame,
  type CziImageLayout,
} from './cziLayout'
import {
  EMPTY_CZI_METADATA,
  decodeCziMetadataText,
  parseCziMetadataXml,
  type CziMetadata,
} from './cziMetadata'
import { isCziUrl } from './cziUrl'

export const CZI_TILE_SIZE = 512
export const CZI_FRAME_CACHE_NAMESPACE = 'czi-frame'

// The file header segment is 32 + 80 bytes, padded to 512.
const HEAD_READ_BYTES = 4096
// The directory and the metadata are read this far ahead of their headers,
// which hold their sizes; the rest, if any, in a second read.
const SEGMENT_READ_AHEAD_BYTES = 256 * 1024
// Directories and metadata larger than this are not read.
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024
const MAX_METADATA_BYTES = 16 * 1024 * 1024
// Bands of rows aim for this size, the persistent byte-range cache's entry
// limit.
const BAND_TARGET_BYTES = 8 * 1024 * 1024
// Bands kept in memory, for every open CZI file together.
const BAND_CACHE_BYTES = 256 * 1024 * 1024
// A compressed frame is decoded whole and kept as one band, so it must fit
// in the band cache with room for others.
const MAX_COMPRESSED_FRAME_BYTES = BAND_CACHE_BYTES / 2
// geotiff decodes TIFF compression 50000 as Zstandard.
const TIFF_COMPRESSION_ZSTD = 50000
const OPEN_FILE_LIMIT = 4
// Loaders derived for other planes, kept by the loader they come from.
const CACHED_PLANE_LOADERS = 8
const SCENE_NOUN = { singular: 'scene', plural: 'scenes' } as const
// Dimensions a file may have more than one coordinate on, which the viewer
// reads the first of, by their names in notices.
const OTHER_DIMENSION_NAMES: Readonly<Record<string, string>> = {
  H: 'phases',
  R: 'rotations',
  I: 'illuminations',
  V: 'views',
  B: 'acquisition blocks',
}

export { isCziUrl }

const frameBands = new StripBandCache(BAND_CACHE_BYTES)
const openFiles = new Map<string, Promise<CziFile>>()
releaseWithDatasets(openFiles)

// Tests open different fake files at one URL.
export function clearOpenCziFiles(): void {
  openFiles.clear()
  frameBands.clear()
}

export interface OpenCziImageOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
}

interface CziFile {
  readonly sourceUrl: string
  // See byteRangeFileVersion.
  readonly version: string
  readonly layout: CziImageLayout
  readonly metadata: CziMetadata
  // Why the metadata could not be read, when it could not.
  readonly metadataError?: string
}

export async function openCziImage(
  url: string,
  signal?: AbortSignal,
  onFallback?: FallbackNotifier,
  options: OpenCziImageOptions = {},
): Promise<CziImagePyramidLoader> {
  const selection = parsePlaneSelection(url)
  const fetcher = retryingFetch(
    options.fetcher === undefined ? {} : { fetcher: options.fetcher },
  )
  const file = await abortable(openCziFile(selection.sourceUrl, fetcher), signal)

  notifyCziFallbacks(file, onFallback)

  return new CziImagePyramidLoader({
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

function notifyCziFallbacks(file: CziFile, onFallback: FallbackNotifier | undefined) {
  const { metadata, sourceUrl } = file

  if (file.metadataError !== undefined) {
    notifyFallback(onFallback, {
      source: 'CZI image',
      message: `The file's metadata could not be read (${file.metadataError}), so channels are unnamed and the scale bar assumes 1 µm per pixel.`,
      coalesceKey: `czi-metadata:${sourceUrl}`,
    })
  } else if (metadata.micrometersPerPixel === undefined) {
    notifyFallback(onFallback, {
      source: 'CZI image',
      message:
        'The file does not give a pixel size, so the scale bar assumes 1 µm per pixel.',
      coalesceKey: `czi-pixel-size:${sourceUrl}`,
    })
  }

  for (const { dimension, count } of file.layout.firstOnly) {
    notifyFallback(onFallback, {
      source: 'CZI image',
      message: `The file has ${count.toString()} ${OTHER_DIMENSION_NAMES[dimension] ?? `coordinates on its ${dimension} dimension`}; the viewer shows the first.`,
      coalesceKey: `czi-first-only:${dimension}:${sourceUrl}`,
    })
  }
}

interface CziLoaderOptions {
  readonly url: string
  readonly selection: PlaneSelection
  readonly file: CziFile
  readonly fetcher: typeof fetch
  readonly byteRangeCache: PersistentByteRangeCache | null
}

export class CziImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels = imagePixels(CZI_TILE_SIZE)
  readonly tileHeight: ImagePixels = imagePixels(CZI_TILE_SIZE)
  readonly numLevels = 1
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  // Tiles are cut from bands of rows read once for many tiles.
  readonly tilesFromSharedReads = true
  private readonly options: CziLoaderOptions
  private readonly file: CziFile
  private readonly channelIndex: number
  private readonly pixelType: CziPixelType
  // The plane this loader reads; `p` is the scene.
  private readonly t: number
  private readonly z: number
  private readonly p: number
  // The loader `atPlane` derives planes from: this one, unless it was derived.
  private readonly root: CziImagePyramidLoader
  // On the root: loaders derived for other planes, most recent last.
  private readonly planeLoaders = new Map<string, CziImagePyramidLoader>()

  constructor(options: CziLoaderOptions, root?: CziImagePyramidLoader) {
    const { file, selection } = options
    const { layout, metadata } = file
    const sizeZ = layout.zPlanes.length
    const sizeT = layout.timePoints.length
    const sizeP = layout.scenes.length

    this.options = options
    this.root = root ?? this
    this.url = options.url
    this.file = file
    this.channelIndex = clampIndex(selection.channel ?? 0, layout.channels.length)
    this.pixelType = channelPixelType(layout, this.channelIndex)
    this.t = clampIndex(selection.t ?? 0, sizeT)
    this.z = clampIndex(selection.z ?? middlePlane(sizeZ), sizeZ)
    this.p = clampIndex(selection.p ?? 0, sizeP)
    this.imageWidth = imagePixels(layout.width)
    this.imageHeight = imagePixels(layout.height)
    this.units = {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(metadata.micrometersPerPixel ?? 1),
      origin: 'top-left',
      imageYAxis: 'down',
    }
    this.channels = cziChannels(file, this.channelIndex, options.url)

    if (sizeZ > 1) {
      this.zStack = {
        sizeZ,
        ...(metadata.micrometersPerPlane === undefined
          ? {}
          : { micrometersPerPlane: metadata.micrometersPerPlane }),
        defaultZPlane: this.z,
      }
    }

    if (sizeT > 1) {
      this.timeSeries = { sizeT, defaultTimePoint: this.t }
    }

    if (sizeP > 1) {
      const names = layout.scenes.map((scene) => metadata.sceneNames.get(scene))

      this.positions = {
        sizeP,
        defaultPosition: this.p,
        ...(names.some((name) => name !== undefined) ? { names } : {}),
        noun: SCENE_NOUN,
      }
    }
  }

  // Planes are derived from the loader that was opened, so its own plane maps
  // back to it, and to its URL and caches.
  atPlane(plane: ImagePyramidPlane): CziImagePyramidLoader {
    const root = this.root

    if (root !== this) {
      return root.atPlane({
        z: plane.z ?? this.z,
        t: plane.t ?? this.t,
        p: plane.p ?? this.p,
      })
    }

    const { layout } = this.file
    const t = clampIndex(plane.t ?? this.t, layout.timePoints.length)
    const z = clampIndex(plane.z ?? this.z, layout.zPlanes.length)
    const p = clampIndex(plane.p ?? this.p, layout.scenes.length)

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
    const loader = new CziImagePyramidLoader(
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

  // Uncompressed samples of this loader's channel, as a TIFF tile; colour
  // samples come back red, green, blue.
  tileDecodeOptions(): TiffTileDecodeMetadata {
    const { samplesPerPixel, bitsPerSample } = this.pixelType

    return {
      compression: TIFF_COMPRESSION_NONE,
      tileWidth: this.tileWidth,
      tileHeight: this.tileHeight,
      bitsPerSample: Array.from({ length: samplesPerPixel }, () => bitsPerSample),
      samplesPerPixel,
      littleEndian: true,
      ...(samplesPerPixel === 3 ? { photometric: 2 } : {}),
    }
  }

  // Tiles are cut from bands shared with other tiles.
  tileReadBytes(): Promise<number | null> {
    return Promise.resolve(null)
  }

  async fetchTileBytes(
    _level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const { file, pixelType } = this
    const pixelBytes = (pixelType.samplesPerPixel * pixelType.bitsPerSample) / 8
    const tile = new Uint8Array(this.tileWidth * this.tileHeight * pixelBytes)
    const frame = file.layout.frames.get(
      cziFrameKey({ c: this.channelIndex, z: this.z, t: this.t, s: this.p }),
    )

    // A plane the file does not have is blank, as is the part of a tile past
    // a frame smaller than the image.
    if (frame === undefined) {
      return tile
    }

    const left = col * this.tileWidth
    const top = row * this.tileHeight
    const window = {
      left,
      top,
      width: Math.min(this.tileWidth, frame.width - left),
      height: Math.min(this.tileHeight, frame.height - top),
    }

    if (window.width <= 0 || window.height <= 0) {
      return tile
    }

    const rowBytes = frame.width * pixelBytes
    const frameKey = `${file.sourceUrl}|${file.version}|${frame.entry.filePosition.toString()}`
    const bands =
      frame.entry.compression === CZI_COMPRESSION_NONE
        ? await this.readBands(frameKey, frame, rowBytes, window, signal)
        : [
            {
              top: 0,
              bytes: await frameBands.get(
                `${frameKey}:decoded`,
                (frameSignal) => this.readCompressedFrame(frameKey, frame, frameSignal),
                signal,
              ),
            },
          ]

    cutCziTile({
      bands,
      tile,
      window,
      tileWidth: this.tileWidth,
      rowBytes,
      pixelType,
    })

    return tile
  }

  private async readBands(
    frameKey: string,
    frame: CziFrame,
    rowBytes: number,
    window: { readonly top: number; readonly height: number },
    signal: AbortSignal | undefined,
  ): Promise<{ readonly top: number; readonly bytes: Uint8Array }[]> {
    const data = await this.subBlockData(frameKey, frame, signal)
    const frameBytes = frame.height * rowBytes

    if (data.size < frameBytes) {
      throw new Error(
        `The CZI subblock at byte ${frame.entry.filePosition.toString()} holds ${data.size.toString()} bytes, fewer than its ${frame.width.toString()} × ${frame.height.toString()} pixels take.`,
      )
    }

    const layout = rowBandLayout(rowBytes, frame.height)

    return Promise.all(
      bandsForRows(layout, window.top, window.top + window.height).map(async (band) => {
        const top = band * layout.bandRows
        const bottom = Math.min(frame.height, top + layout.bandRows)

        return {
          top,
          bytes: await frameBands.get(
            `${frameKey}:${band.toString()}`,
            (bandSignal) =>
              this.readCached(
                data.start + top * rowBytes,
                data.start + bottom * rowBytes,
                bandSignal,
              ),
            signal,
          ),
        }
      }),
    )
  }

  // The whole subblock's data is read and decoded in the strip decode
  // workers; Zstd1's low and high bytes are put back together here.
  private async readCompressedFrame(
    frameKey: string,
    frame: CziFrame,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const { pixelType } = this
    const data = await this.subBlockData(frameKey, frame, signal)
    const bytes = await this.readCached(data.start, data.start + data.size, signal)
    const zstd1 =
      frame.entry.compression === CZI_COMPRESSION_ZSTD1
        ? readCziZstd1Header(bytes)
        : undefined
    const payload = bytes.subarray(zstd1?.payloadOffset ?? 0)
    const rowBytes =
      (frame.width * pixelType.samplesPerPixel * pixelType.bitsPerSample) / 8
    const options: TiffStripBandDecodeOptions = {
      compression: TIFF_COMPRESSION_ZSTD,
      width: frame.width,
      rowBytes,
      stripRows: [frame.height],
      stripByteLengths: [payload.byteLength],
      bitsPerSample: Array.from(
        { length: pixelType.samplesPerPixel },
        () => pixelType.bitsPerSample,
      ),
      samplesPerPixel: pixelType.samplesPerPixel,
      littleEndian: true,
    }
    const pool = sharedStripDecodePool()
    const decoded =
      pool === null
        ? await decodeTiffStripBand(payload, options)
        : await pool.decodeStripBand(payload, options)

    return zstd1?.hiLoByteUnpack === true ? interleaveCziHiLoBytes(decoded) : decoded
  }

  // Where a subblock's pixels start and how many bytes they take, from its
  // header, which is read once and kept with the bands.
  private async subBlockData(
    frameKey: string,
    frame: CziFrame,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly start: number; readonly size: number }> {
    const position = frame.entry.filePosition
    const header = readCziSubBlockHeader(
      await frameBands.get(
        `${frameKey}:header`,
        (headerSignal) =>
          this.readCached(
            position,
            position + cziSubBlockHeaderByteLength(frame.entry.dimensions.size),
            headerSignal,
          ),
        signal,
      ),
    )

    return { start: position + header.dataOffset, size: header.dataSize }
  }

  private readCached(
    start: number,
    end: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const { file } = this

    return fetchByteRangeWithCache({
      cache: this.options.byteRangeCache,
      namespace: CZI_FRAME_CACHE_NAMESPACE,
      url: file.sourceUrl,
      version: file.version,
      start,
      end,
      signal,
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

interface RowBandLayout {
  readonly bandRows: number
  readonly bandCount: number
}

// Bands of whole rows, of about BAND_TARGET_BYTES each and no more, split
// evenly over the frame.
function rowBandLayout(rowBytes: number, height: number): RowBandLayout {
  const maxRows = Math.max(1, Math.floor(BAND_TARGET_BYTES / rowBytes))
  const bandCount = Math.ceil(height / maxRows)

  return { bandRows: Math.ceil(height / bandCount), bandCount }
}

function bandsForRows(layout: RowBandLayout, top: number, bottom: number): number[] {
  const first = Math.floor(top / layout.bandRows)
  const last = Math.min(layout.bandCount - 1, Math.floor((bottom - 1) / layout.bandRows))

  return Array.from({ length: last - first + 1 }, (_value, index) => first + index)
}

// Copies the rows and columns in `window` of a frame's bands into `tile`
// (`tileWidth` pixels per row, zero outside the window), turning
// blue-green-red pixels red-green-blue.
export function cutCziTile(options: {
  readonly bands: readonly { readonly top: number; readonly bytes: Uint8Array }[]
  readonly tile: Uint8Array
  readonly window: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly tileWidth: number
  readonly rowBytes: number
  readonly pixelType: CziPixelType
}): void {
  const { bands, tile, window, rowBytes, pixelType } = options
  const sampleBytes = pixelType.bitsPerSample / 8
  const pixelBytes = pixelType.samplesPerPixel * sampleBytes
  const tileRowBytes = options.tileWidth * pixelBytes
  const windowRowBytes = window.width * pixelBytes

  for (const band of bands) {
    const bandRows = Math.floor(band.bytes.byteLength / rowBytes)
    const firstRow = Math.max(window.top, band.top)
    const lastRow = Math.min(window.top + window.height, band.top + bandRows)

    for (let row = firstRow; row < lastRow; row += 1) {
      const source = (row - band.top) * rowBytes + window.left * pixelBytes
      const target = (row - window.top) * tileRowBytes

      tile.set(band.bytes.subarray(source, source + windowRowBytes), target)

      if (!pixelType.bgr) {
        continue
      }

      // Swap the first and third samples (blue and red); alpha stays.
      for (let pixel = target; pixel < target + windowRowBytes; pixel += pixelBytes) {
        for (let byte = 0; byte < sampleBytes; byte += 1) {
          const blue = tile[pixel + byte] ?? 0
          tile[pixel + byte] = tile[pixel + 2 * sampleBytes + byte] ?? 0
          tile[pixel + 2 * sampleBytes + byte] = blue
        }
      }
    }
  }
}

function cziChannels(
  file: CziFile,
  ownChannel: number,
  url: string,
): readonly ImagePyramidChannelInfo[] {
  const { layout, metadata } = file
  const sizeZ = layout.zPlanes.length
  const zPlanes =
    sizeZ > 1
      ? Array.from({ length: sizeZ }, (_value, zIndex) => ({ zIndex }))
      : undefined

  return layout.channels.map((cValue, index) => {
    const pixelType = channelPixelType(layout, index)
    const rgb = pixelType.samplesPerPixel === 3
    // The metadata lists channels by their C coordinate.
    const channel = metadata.channels[cValue]
    const name =
      channel?.name !== undefined &&
      channel.dye !== undefined &&
      channel.dye !== channel.name
        ? `${channel.name} (${channel.dye})`
        : (channel?.name ?? channel?.dye)
    const defaultColor = DEFAULT_CHANNEL_COLORS[index % DEFAULT_CHANNEL_COLORS.length]

    return {
      id: `Channel:${index.toString()}`,
      index,
      name: name ?? (rgb ? 'RGB' : `Channel ${(index + 1).toString()}`),
      // A colour camera's channel is drawn in its own colours, as an SVS
      // slide is.
      color: rgb ? [255, 255, 255] : (channel?.color ?? defaultColor ?? [255, 255, 255]),
      contrast: channelContrast(pixelType, channel, metadata.significantBits),
      // The loader's own channel is read from its URL.
      ...(index === ownChannel
        ? {}
        : { sourceUrl: withHashParameters(url, { c: index }) }),
      ...(zPlanes === undefined ? {} : { zPlanes }),
      ...(rgb ? { samplesPerPixel: 3, alphaFromIntensity: false } : {}),
    }
  })
}

// The file's display window, as libCZI reads it (fractions of the pixel
// type's range), else the significant bits, else the pixel type's range.
function channelContrast(
  pixelType: CziPixelType,
  channel: CziMetadata['channels'][number] | undefined,
  significantBits: number | undefined,
): ImagePyramidChannelContrast {
  const typeMax = 2 ** pixelType.bitsPerSample - 1
  const low = channel?.low
  const high = channel?.high

  if (low !== undefined && high !== undefined && high > low) {
    const clamp = (fraction: number) =>
      Math.min(typeMax, Math.max(0, Math.round(fraction * typeMax)))

    if (clamp(high) > clamp(low)) {
      return { min: clamp(low), max: clamp(high) }
    }
  }

  return {
    min: 0,
    max:
      significantBits !== undefined && significantBits < pixelType.bitsPerSample
        ? 2 ** significantBits - 1
        : typeMax,
  }
}

function channelPixelType(layout: CziImageLayout, channel: number): CziPixelType {
  const code = layout.pixelTypes[channel] ?? 0
  const pixelType = CZI_PIXEL_TYPES.get(code)

  if (pixelType === undefined) {
    throw new Error(`The CZI file has pixels of unknown type ${code.toString()}.`)
  }

  return pixelType
}

// One open per file, shared by the loaders of its channels and planes.
function openCziFile(sourceUrl: string, fetcher: typeof fetch): Promise<CziFile> {
  const cached = openFiles.get(sourceUrl)
  const file = cached ?? readCziFile(sourceUrl, fetcher)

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

async function readCziFile(sourceUrl: string, fetcher: typeof fetch): Promise<CziFile> {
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
  const header = readCziFileHeader(head.bytes)

  if (header.filePart !== 0) {
    throw new Error(
      `This file is part ${(header.filePart + 1).toString()} of a multi-file CZI; open the first part, or convert the image to OME-Zarr.`,
    )
  }

  if (header.directoryPosition === 0) {
    throw new Error('The CZI file has no subblock directory.')
  }

  const byteLength = head.total ?? (await sizeFromHead)

  if (byteLength === undefined) {
    throw new Error(
      'The host did not tell the CZI file size: it sends neither Content-Range nor a Content-Length for HEAD requests.',
    )
  }

  const known: KnownBytes[] = [{ start: 0, bytes: head.bytes }]
  const readSegment = (
    position: number,
    what: string,
    maxBytes: number,
    length: (start: Uint8Array) => number,
  ) =>
    readSegmentBytes({
      fetcher,
      url: sourceUrl,
      known,
      position,
      byteLength,
      what,
      maxBytes,
      length,
    })
  const [directory, metadataRead] = await Promise.all([
    readSegment(header.directoryPosition, 'directory', MAX_DIRECTORY_BYTES, (bytes) =>
      cziSegmentByteLength(readCziSegmentHeader(bytes)),
    ).then(readCziDirectory),
    header.metadataPosition === 0
      ? Promise.resolve<MetadataRead>({ error: 'the file has no metadata segment' })
      : readSegment(
          header.metadataPosition,
          'metadata',
          MAX_METADATA_BYTES,
          (bytes) => CZI_METADATA_XML_OFFSET + readCziMetadataHeader(bytes).xmlSize,
        ).then(parseMetadataSegment),
  ])

  if (directory.some((entry) => entry.filePart !== 0)) {
    throw new Error(
      'This CZI keeps its images in other files (a multi-file CZI), which the viewer cannot read; convert it to OME-Zarr.',
    )
  }

  const layout = cziImageLayout(directory)
  assertReadableLayout(layout)

  return {
    sourceUrl,
    version: byteRangeFileVersion(byteLength, head.validator),
    layout,
    metadata: 'metadata' in metadataRead ? metadataRead.metadata : EMPTY_CZI_METADATA,
    ...('error' in metadataRead ? { metadataError: metadataRead.error } : {}),
  }
}

type MetadataRead = { readonly metadata: CziMetadata } | { readonly error: string }

// XML the viewer cannot read leaves the image to open with defaults; a
// failed read of the segment fails the open.
function parseMetadataSegment(bytes: Uint8Array): MetadataRead {
  try {
    return {
      metadata: parseCziMetadataXml(
        decodeCziMetadataText(bytes.subarray(CZI_METADATA_XML_OFFSET)),
      ),
    }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) }
  }
}

function assertReadableLayout(layout: CziImageLayout): void {
  if (layout.tilesPerPlane > 1) {
    throw new Error(
      `This CZI stores each plane as a mosaic of up to ${layout.tilesPerPlane.toString()} tiles, which the viewer cannot assemble yet. Stitch it in ZEN, or convert it to OME-Zarr (for example with bioformats2raw).`,
    )
  }

  for (const [index, code] of layout.pixelTypes.entries()) {
    const pixelType = CZI_PIXEL_TYPES.get(code)

    if (
      pixelType === undefined ||
      pixelType.float ||
      (pixelType.bitsPerSample !== 8 && pixelType.bitsPerSample !== 16) ||
      (pixelType.samplesPerPixel !== 1 && pixelType.samplesPerPixel !== 3)
    ) {
      throw new Error(
        `CZI channel ${(index + 1).toString()} stores ${pixelType?.name ?? `type ${code.toString()}`} pixels, which the viewer cannot show; Gray8, Gray16, Bgr24 and Bgr48 can.`,
      )
    }
  }

  for (const frame of layout.frames.values()) {
    const { compression } = frame.entry

    if (
      compression !== CZI_COMPRESSION_NONE &&
      compression !== CZI_COMPRESSION_ZSTD0 &&
      compression !== CZI_COMPRESSION_ZSTD1
    ) {
      throw new Error(
        `This CZI's images are compressed with ${cziCompressionName(compression)}, which the viewer cannot decode; uncompressed and Zstandard-compressed CZI files can be read. Convert it to OME-Zarr (for example with bioformats2raw).`,
      )
    }

    const pixelType = CZI_PIXEL_TYPES.get(frame.entry.pixelType)
    const frameBytes =
      (frame.width *
        frame.height *
        ((pixelType?.samplesPerPixel ?? 1) * (pixelType?.bitsPerSample ?? 8))) /
      8

    if (compression !== CZI_COMPRESSION_NONE && frameBytes > MAX_COMPRESSED_FRAME_BYTES) {
      throw new Error(
        `This CZI's images are compressed and ${megabytes(frameBytes)} each; the viewer decodes compressed images whole, up to ${megabytes(MAX_COMPRESSED_FRAME_BYTES)}. Convert it to OME-Zarr (for example with bioformats2raw).`,
      )
    }
  }
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`
}

// A segment at `position`, as long as `length` says from its first bytes:
// read SEGMENT_READ_AHEAD_BYTES ahead, then the rest if it is longer.
async function readSegmentBytes(options: {
  readonly fetcher: typeof fetch
  readonly url: string
  readonly known: readonly KnownBytes[]
  readonly position: number
  readonly byteLength: number
  readonly what: string
  readonly maxBytes: number
  readonly length: (start: Uint8Array) => number
}): Promise<Uint8Array> {
  const { fetcher, url, known, position, byteLength, what } = options

  if (position + CZI_SEGMENT_HEADER_BYTES > byteLength) {
    throw new Error(`The CZI ${what} position is past the end of the file.`)
  }

  const first = await readFileBytes(
    fetcher,
    url,
    known,
    position,
    Math.min(byteLength, position + SEGMENT_READ_AHEAD_BYTES),
  )
  const length = options.length(first)

  if (length > options.maxBytes) {
    throw new Error(
      `The CZI ${what} is ${megabytes(length)}; the viewer reads up to ${megabytes(options.maxBytes)}.`,
    )
  }

  if (position + length > byteLength) {
    throw new Error(`The CZI ${what} runs past the end of the file.`)
  }

  if (length <= first.byteLength) {
    return first.subarray(0, length)
  }

  const rest = await readFileBytes(
    fetcher,
    url,
    known,
    position + first.byteLength,
    position + length,
  )
  const bytes = new Uint8Array(length)

  bytes.set(first)
  bytes.set(rest, first.byteLength)
  return bytes
}
