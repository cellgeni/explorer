// Zeiss CZI images, read over HTTP Range requests (plan 39). Opening reads
// the file header, then the subblock directory and the metadata XML. When
// each channel, z plane, time point and scene is one subblock at full
// resolution (a stack ZEN saved stitched, or a single field), the loader
// shows one level, in tiles cut from bands of rows read once for every tile
// across them, as a stripped TIFF's are (see src/tiff/strips.ts). A mosaic
// (a slide scan, or a tile scan ZEN has not stitched), or a plane with a
// pyramid's reduced copies, is drawn from its subblocks at their
// coordinates, with levels from the copies (cziMosaic.ts). A JPEG, JPEG XR,
// LZW or Zstandard frame is decoded whole in the strip decode workers and
// kept as one band.
// The 3D view reads every plane whole and averages it down to levels the
// loader makes, since the file has none. The container's layout is in
// cziFormat.ts.
import { jpegFrameHeader } from '../codecs/jpegSequential'
import {
  TIFF_COMPRESSION_JPEG,
  TIFF_COMPRESSION_JPEG_XR,
  TIFF_COMPRESSION_LZW,
  TIFF_COMPRESSION_NONE,
  type TiffTileDecodeMetadata,
} from '../codecs/tiffTile'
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
import { bandsForRows, rowBandLayout } from '../data/rowBands'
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
import { sharedStripDecodePool } from '../workers/tileDecodePool'
import {
  CZI_COMPRESSION_JPEG,
  CZI_COMPRESSION_JPEG_XR,
  CZI_COMPRESSION_LZW,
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
  averageCoveredSquares,
  cziMosaic,
  cziMosaicPieces,
  type CziMosaic,
  type CziMosaicLevel,
  type CziWindow,
} from './cziMosaic'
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
// Bands kept in memory, for every open CZI file together.
const BAND_CACHE_BYTES = 256 * 1024 * 1024
// A compressed frame is decoded whole and kept as one band, so it must fit
// in the band cache with room for others.
const MAX_COMPRESSED_FRAME_BYTES = BAND_CACHE_BYTES / 2
// geotiff decodes TIFF compression 50000 as Zstandard.
const TIFF_COMPRESSION_ZSTD = 50000
// The compressions a subblock can be read in, as the TIFF compression codes
// the strip decode workers take: CZI's LZW is TIFF's, and a JPEG or JPEG XR
// subblock is a whole JPEG or JPEG XR file.
const DECODED_COMPRESSIONS: ReadonlyMap<number, number> = new Map([
  [CZI_COMPRESSION_JPEG, TIFF_COMPRESSION_JPEG],
  [CZI_COMPRESSION_JPEG_XR, TIFF_COMPRESSION_JPEG_XR],
  [CZI_COMPRESSION_LZW, TIFF_COMPRESSION_LZW],
  [CZI_COMPRESSION_ZSTD0, TIFF_COMPRESSION_ZSTD],
  [CZI_COMPRESSION_ZSTD1, TIFF_COMPRESSION_ZSTD],
])
const OPEN_FILE_LIMIT = 4
// A mosaic level averaged from finer subblocks is made this many bytes of
// those subblocks' pixels at a time, at least one of the level's rows.
const MOSAIC_AVERAGE_CHUNK_BYTES = 16 * 1024 * 1024
// The view reads a level whose pixels are at most this many screen pixels
// across, as for other images.
const MAX_SOURCE_PIXEL_SCREEN_SIZE = 1.5
// Loaders derived for other planes, kept by the loader they come from.
const CACHED_PLANE_LOADERS = 8
const SCENE_NOUN = { singular: 'scene', plural: 'scenes' } as const
// What the volume plane cache keeps a subblock's averaged plane as.
const VOLUME_PLANE_NAMESPACE = 'czi-plane'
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
  // Where the 3D view's averaged planes are kept; the default store when
  // unset, opened when a volume is first read.
  readonly volumePlaneCache?: VolumePlaneCache | null
}

interface CziFile {
  readonly sourceUrl: string
  // See byteRangeFileVersion.
  readonly version: string
  readonly layout: CziImageLayout
  // Set for a file whose planes are mosaics or have reduced copies.
  readonly mosaic?: CziMosaic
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
    ...(options.volumePlaneCache === undefined
      ? {}
      : { volumePlaneCache: options.volumePlaneCache }),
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

  if (file.layout.tilesPerPlane > 1) {
    notifyFallback(onFallback, {
      source: 'CZI image',
      message: `The file stores each plane as a mosaic of up to ${file.layout.tilesPerPlane.toString()} tiles, drawn where its coordinates put them, a later tile over an earlier one where they overlap.`,
      coalesceKey: `czi-mosaic:${sourceUrl}`,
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
  readonly volumePlaneCache?: VolumePlaneCache | null
}

export class CziImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels = imagePixels(CZI_TILE_SIZE)
  readonly tileHeight: ImagePixels = imagePixels(CZI_TILE_SIZE)
  readonly numLevels: number
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  // Tiles are cut from bands of rows read once for many tiles.
  readonly tilesFromSharedReads = true
  // Each plane of a volume is read whole: the file has no reduced levels.
  readonly volumePlaneStrides = true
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
  // On the root: volumeLevels, once worked out, by plane stride.
  private readonly volumeLevelLists = new Map<
    number,
    readonly ImagePyramidVolumeLevel[]
  >()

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
    this.imageWidth = imagePixels(file.mosaic?.width ?? layout.width)
    this.imageHeight = imagePixels(file.mosaic?.height ?? layout.height)
    this.numLevels = file.mosaic?.levels.length ?? 1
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

  bestLevel(deckScale: number): number {
    const pixelSize = this.units.micrometersPerPixel

    for (let level = this.numLevels - 1; level >= 0; level -= 1) {
      if (
        pixelSize * this.level(level).ratio * deckScale <=
        MAX_SOURCE_PIXEL_SCREEN_SIZE
      ) {
        return level
      }
    }

    return 0
  }

  tilesForBbox(level: number, bbox: BBox): readonly TileIndex[] {
    const { ratio, width, height } = this.level(level)
    const micrometersPerPixel = this.units.micrometersPerPixel

    return tilesForBboxOnAxes(
      bbox,
      {
        origin: 0,
        imageExtent: this.imageWidth * micrometersPerPixel,
        micrometersPerPixel: micrometersPerPixel * ratio,
        tileSize: this.tileWidth,
        tileCount: Math.ceil(width / this.tileWidth),
      },
      {
        origin: 0,
        imageExtent: this.imageHeight * micrometersPerPixel,
        micrometersPerPixel: micrometersPerPixel * ratio,
        tileSize: this.tileHeight,
        tileCount: Math.ceil(height / this.tileHeight),
      },
    )
  }

  tilesForLevel(level = 0): readonly TileIndex[] {
    const { width, height } = this.level(level)
    const tiles: TileIndex[] = []

    for (let row = 0; row < Math.ceil(height / this.tileHeight); row += 1) {
      for (let col = 0; col < Math.ceil(width / this.tileWidth); col += 1) {
        tiles.push({ col, row })
      }
    }

    return tiles
  }

  // A level's pixel is `ratio` full-resolution pixels across, the last
  // column and row cut to the image.
  tileBounds(level: number, col: number, row: number): BBox {
    const { ratio } = this.level(level)
    const micrometersPerPixel = this.units.micrometersPerPixel
    const width = this.imageWidth * micrometersPerPixel
    const height = this.imageHeight * micrometersPerPixel
    const step = ratio * micrometersPerPixel

    return {
      minX: micrometers(Math.max(0, col * this.tileWidth * step)),
      maxX: micrometers(Math.min(width, (col + 1) * this.tileWidth * step)),
      minY: micrometers(Math.max(0, row * this.tileHeight * step)),
      maxY: micrometers(Math.min(height, (row + 1) * this.tileHeight * step)),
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
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const { pixelType } = this
    const pixelBytes = (pixelType.samplesPerPixel * pixelType.bitsPerSample) / 8
    const tile = new Uint8Array(this.tileWidth * this.tileHeight * pixelBytes)

    if (this.file.mosaic !== undefined) {
      const size = this.tileSourceSize(level, col, row)

      await this.drawMosaic(
        this.file.mosaic,
        this.level(level),
        {
          left: col * this.tileWidth,
          top: row * this.tileHeight,
          width: size.width,
          height: size.height,
        },
        tile,
        signal,
      )
      return tile
    }

    const frame = this.frameAt(this.z)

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

    const cut = await this.frameRows(
      frame,
      window.top,
      window.top + window.height,
      signal,
    )

    cut({ tile, window, tileWidth: this.tileWidth })

    return tile
  }

  // Rows [top, bottom) of a frame, read in bands when it is stored raw or
  // decoded whole, and a function that cuts a window of them into a target
  // (`tileWidth` pixels a row), turning blue-green-red pixels red first.
  private async frameRows(
    frame: CziFrame,
    top: number,
    bottom: number,
    signal: AbortSignal | undefined,
  ): Promise<
    (cut: {
      readonly tile: Uint8Array
      readonly window: CziWindow
      readonly tileWidth: number
    }) => void
  > {
    const { pixelType } = this
    const pixelBytes = (pixelType.samplesPerPixel * pixelType.bitsPerSample) / 8
    const frameKey = this.frameKey(frame)
    const data = await this.subBlockData(frameKey, frame, signal)
    const rowBytes = frame.width * pixelBytes
    const bands = data.raw
      ? await Promise.all(
          bandsForRows(rowBandLayout(rowBytes, frame.height), top, bottom).map((band) =>
            this.readBand({
              frameKey,
              frame,
              data,
              rowBytes,
              band,
              signal,
              shared: true,
            }),
          ),
        )
      : [
          {
            top: 0,
            bytes: await frameBands.get(
              `${frameKey}:decoded`,
              (frameSignal) => this.decodeFrame(frame, data, frameSignal, true),
              signal,
            ),
          },
        ]
    // A JPEG decodes to red, green, blue, and so does a JPEG XR here.
    const bgr =
      pixelType.bgr &&
      (data.raw ||
        (frame.entry.compression !== CZI_COMPRESSION_JPEG &&
          frame.entry.compression !== CZI_COMPRESSION_JPEG_XR))

    return ({ tile, window, tileWidth }) => {
      cutCziTile({ bands, tile, window, tileWidth, rowBytes, pixelType, bgr })
    }
  }

  // A window of a mosaic level of this loader's plane into `tile`: the
  // subblocks under it, of the level's ratio, drawn in order; or, for a
  // level the plane has no copies at, those of a finer ratio drawn a few
  // of the level's rows at a time and averaged over the pixels they cover.
  private async drawMosaic(
    mosaic: CziMosaic,
    level: CziMosaicLevel,
    window: CziWindow,
    tile: Uint8Array,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { pixelType } = this
    const sampleBytes = pixelType.bitsPerSample === 16 ? 2 : 1
    const pixelBytes = pixelType.samplesPerPixel * sampleBytes
    const tiles =
      this.file.layout.tiles.get(
        cziFrameKey({ c: this.channelIndex, z: this.z, t: this.t, s: this.p }),
      ) ?? []
    const origin = mosaic.origins.get(this.p) ?? { left: 0, top: 0 }
    // Every piece's rows are read at once, then drawn in order.
    const draw = async (
      chunk: CziWindow,
      target: Uint8Array,
      targetWidth: number,
      covered?: Uint8Array,
    ) => {
      const { pieces } = cziMosaicPieces({
        tiles,
        ratio: level.ratio,
        origin,
        window: chunk,
      })
      const cuts = await Promise.all(
        pieces.map((piece) =>
          this.frameRows(
            piece.tile.frame,
            piece.sourceTop,
            piece.sourceTop + piece.height,
            signal,
          ),
        ),
      )

      throwIfAborted(signal)

      for (const [index, piece] of pieces.entries()) {
        const offset = piece.top * targetWidth + piece.left

        cuts[index]?.({
          tile: target.subarray(offset * pixelBytes),
          window: {
            left: piece.sourceLeft,
            top: piece.sourceTop,
            width: piece.width,
            height: piece.height,
          },
          tileWidth: targetWidth,
        })

        if (covered !== undefined) {
          for (let row = 0; row < piece.height; row += 1) {
            const start = offset + row * targetWidth
            covered.fill(1, start, start + piece.width)
          }
        }
      }
    }
    const { factor } = cziMosaicPieces({
      tiles,
      ratio: level.ratio,
      origin,
      window: { left: 0, top: 0, width: 0, height: 0 },
    })

    if (factor === 1) {
      await draw(window, tile, this.tileWidth)
      return
    }

    const sourceWidth = window.width * factor
    const chunkRows = Math.max(
      1,
      Math.floor(MOSAIC_AVERAGE_CHUNK_BYTES / (sourceWidth * factor * pixelBytes)),
    )

    for (let row = 0; row < window.height; row += chunkRows) {
      const rows = Math.min(chunkRows, window.height - row)
      const source = new Uint8Array(sourceWidth * rows * factor * pixelBytes)
      const covered = new Uint8Array(sourceWidth * rows * factor)

      await draw(
        { ...window, top: window.top + row, height: rows },
        source,
        sourceWidth,
        covered,
      )
      averageCoveredSquares({
        source,
        covered,
        width: sourceWidth,
        height: rows * factor,
        factor,
        samplesPerPixel: pixelType.samplesPerPixel,
        sampleBytes,
        target: tile.subarray(row * this.tileWidth * pixelBytes),
        targetWidth: this.tileWidth,
      })
    }
  }

  private level(level: number): CziMosaicLevel {
    const found =
      this.file.mosaic === undefined
        ? level === 0
          ? { ratio: 1, width: this.imageWidth, height: this.imageHeight }
          : undefined
        : this.file.mosaic.levels[level]

    if (found === undefined) {
      throw new Error(`The CZI image has no level ${level.toString()}.`)
    }

    return found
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

    const sizeZ = this.file.layout.zPlanes.length
    // A mosaic's planes are not read in 3D.
    const levels =
      sizeZ > 1 &&
      this.pixelType.samplesPerPixel === 1 &&
      this.file.layout.tilesPerPlane === 1
        ? stackVolumeLevels({
            width: this.imageWidth,
            height: this.imageHeight,
            sizeZ,
            micrometersPerPixel: this.units.micrometersPerPixel,
            micrometersPerPlane: this.file.metadata.micrometersPerPlane,
            stride,
          })
        : []

    this.volumeLevelLists.set(stride, levels)
    return levels
  }

  // Reads every plane of this channel, or every `planeStride`th, at the
  // loader's time point and scene, whole, and averages each `2 ** level`-pixel
  // square into a voxel. Planes are read past the band cache, and the
  // persistent cache is read but not added to, so a stack does not push out
  // what the 2D view keeps. Each plane's voxels are kept in the volume plane
  // cache instead, and a plane kept there is not read.
  async loadVolume(
    level: number,
    signal?: AbortSignal,
    onProgress?: (planesRead: number) => void,
    planeStride = 1,
  ): Promise<ImagePyramidVolume> {
    const volumeLevel = this.volumeLevels(planeStride).find(
      (candidate) => candidate.level === level,
    )

    if (volumeLevel === undefined) {
      throw new Error(`The CZI image has no level ${level.toString()} to show in 3D.`)
    }

    return readStackVolume({
      volumeLevel,
      bitsPerSample: this.pixelType.bitsPerSample,
      signal,
      onProgress,
      readPlane: (plane) => this.reduceVolumePlane(plane),
    })
  }

  // One plane of a volume: its whole frame read, each square of `factor`
  // pixels summed as its rows arrive, then averaged into `output` and kept;
  // or the voxels kept from an earlier read.
  private async reduceVolumePlane(options: StackVolumePlane): Promise<void> {
    const { factor, output, width, signal } = options
    const frame = this.frameAt(options.z)

    // A plane the file does not have is blank.
    if (frame === undefined) {
      return
    }

    const cache =
      this.options.volumePlaneCache === undefined
        ? defaultVolumePlaneCache()
        : this.options.volumePlaneCache
    const key = {
      namespace: VOLUME_PLANE_NAMESPACE,
      url: this.file.sourceUrl,
      version: this.file.version,
      plane: frame.entry.filePosition,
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

    const sampleBytes = this.pixelType.bitsPerSample / 8
    const rowBytes = frame.width * sampleBytes
    const frameKey = this.frameKey(frame)
    const data = await this.subBlockData(frameKey, frame, signal)
    const sums = new Float64Array(output.length)
    const add = (band: { readonly top: number; readonly bytes: Uint8Array }) => {
      addBlockSums({ sums, band, frameWidth: frame.width, factor, width, sampleBytes })
    }

    if (data.raw) {
      const layout = rowBandLayout(rowBytes, frame.height)

      await Promise.all(
        Array.from({ length: layout.bandCount }, async (_value, band) => {
          add(
            await this.readBand({
              frameKey,
              frame,
              data,
              rowBytes,
              band,
              signal,
              shared: false,
            }),
          )
        }),
      )
    } else {
      add({ top: 0, bytes: await this.decodeFrame(frame, data, signal, false) })
    }

    throwIfAborted(signal)
    averageBlockSums({
      sums,
      output,
      width,
      height: options.height,
      factor,
      frameWidth: frame.width,
      frameHeight: frame.height,
    })

    void cache?.write(key, outputBytes.slice()).catch(noop)
  }

  private frameAt(z: number): CziFrame | undefined {
    return this.file.layout.frames.get(
      cziFrameKey({ c: this.channelIndex, z, t: this.t, s: this.p }),
    )
  }

  private frameKey(frame: CziFrame): string {
    const { file } = this
    return `${file.sourceUrl}|${file.version}|${frame.entry.filePosition.toString()}`
  }

  // A band of a frame stored raw. `shared` keeps it in the band cache and the
  // persistent cache, for the 2D view; a volume's read uses either cache's
  // copy but adds to neither.
  private async readBand(options: {
    readonly frameKey: string
    readonly frame: CziFrame
    readonly data: CziSubBlockData
    readonly rowBytes: number
    readonly band: number
    readonly signal: AbortSignal | undefined
    readonly shared: boolean
  }): Promise<{ readonly top: number; readonly bytes: Uint8Array }> {
    const { frame, data, rowBytes, band, signal } = options
    const layout = rowBandLayout(rowBytes, frame.height)
    const top = band * layout.bandRows
    const bottom = Math.min(frame.height, top + layout.bandRows)
    const key = `${options.frameKey}:${band.toString()}`
    const read = (readSignal: AbortSignal) =>
      this.readCached(
        data.start + top * rowBytes,
        data.start + bottom * rowBytes,
        readSignal,
        options.shared,
      )

    return {
      top,
      bytes: options.shared
        ? await frameBands.get(key, read, signal)
        : await (frameBands.peek(key) ?? read(signal ?? NEVER_ABORTED)),
    }
  }

  // The whole subblock's data, read and decoded in the strip decode
  // workers; Zstd1's low and high bytes are put back together here.
  private async decodeFrame(
    frame: CziFrame,
    data: CziSubBlockData,
    signal: AbortSignal,
    write: boolean,
  ): Promise<Uint8Array> {
    const { pixelType } = this
    const { compression } = frame.entry
    const bytes = await this.readCached(data.start, data.start + data.size, signal, write)
    const zstd1 =
      compression === CZI_COMPRESSION_ZSTD1 ? readCziZstd1Header(bytes) : undefined
    const payload = bytes.subarray(zstd1?.payloadOffset ?? 0)

    if (compression === CZI_COMPRESSION_JPEG) {
      assertJpegFrame(payload, frame, pixelType)
    }

    const options: TiffStripBandDecodeOptions = {
      compression: DECODED_COMPRESSIONS.get(compression) ?? TIFF_COMPRESSION_NONE,
      width: frame.width,
      rowBytes: (frame.width * pixelType.samplesPerPixel * pixelType.bitsPerSample) / 8,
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

  // Where a subblock's pixels start, how many bytes they take, and whether
  // they are stored raw, from its header, which is read once and kept with
  // the bands. A subblock whose data is exactly its pixels' size is raw
  // whatever its compression says, as czifile reads it: some writers set
  // the compression of subblocks they stored uncompressed.
  private async subBlockData(
    frameKey: string,
    frame: CziFrame,
    signal: AbortSignal | undefined,
  ): Promise<CziSubBlockData> {
    const { pixelType } = this
    const position = frame.entry.filePosition
    const header = readCziSubBlockHeader(
      await frameBands.get(
        `${frameKey}:header`,
        (headerSignal) =>
          this.readCached(
            position,
            position + cziSubBlockHeaderByteLength(frame.entry.dimensions.size),
            headerSignal,
            true,
          ),
        signal,
      ),
    )
    const frameBytes =
      (frame.width * frame.height * pixelType.samplesPerPixel * pixelType.bitsPerSample) /
      8
    const raw =
      frame.entry.compression === CZI_COMPRESSION_NONE || header.dataSize === frameBytes

    if (raw && header.dataSize < frameBytes) {
      throw new Error(
        `The CZI subblock at byte ${position.toString()} holds ${header.dataSize.toString()} bytes, fewer than its ${frame.width.toString()} × ${frame.height.toString()} pixels take.`,
      )
    }

    return { start: position + header.dataOffset, size: header.dataSize, raw }
  }

  private readCached(
    start: number,
    end: number,
    signal: AbortSignal,
    write: boolean,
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

interface CziSubBlockData {
  readonly start: number
  readonly size: number
  // Stored as rows of pixels, read in bands; else decoded whole.
  readonly raw: boolean
}

const NEVER_ABORTED = new AbortController().signal

function noop(): void {}

// A JPEG subblock must be a JPEG of the subblock's size and samples.
function assertJpegFrame(bytes: Uint8Array, frame: CziFrame, pixelType: CziPixelType) {
  const header = jpegFrameHeader(bytes)
  const where = `The CZI subblock at byte ${frame.entry.filePosition.toString()}`

  if (header === undefined) {
    throw new Error(`${where} is not a JPEG the viewer can read.`)
  }

  if (
    header.width !== frame.width ||
    header.height !== frame.height ||
    header.components !== pixelType.samplesPerPixel ||
    header.precision > pixelType.bitsPerSample
  ) {
    throw new Error(
      `${where} holds a ${header.width.toString()} × ${header.height.toString()} JPEG of ${header.components.toString()} ${header.precision.toString()}-bit components; the directory gives ${frame.width.toString()} × ${frame.height.toString()} ${pixelType.name} pixels.`,
    )
  }
}

// Copies the rows and columns in `window` of a frame's bands into `tile`
// (`tileWidth` pixels per row, zero outside the window), turning
// blue-green-red pixels red-green-blue when `bgr` is set.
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
  readonly bgr: boolean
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

      if (!options.bgr) {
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
    ...(layout.tilesPerPlane > 1 || layout.reducedCopies
      ? { mosaic: cziMosaic(layout, CZI_TILE_SIZE) }
      : {}),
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

  for (const { frame } of [...layout.tiles.values()].flat()) {
    const { compression } = frame.entry

    if (compression !== CZI_COMPRESSION_NONE && !DECODED_COMPRESSIONS.has(compression)) {
      throw new Error(
        `This CZI's images are compressed with ${cziCompressionName(compression)}, which the viewer cannot decode; uncompressed CZI files, and JPEG, JPEG XR, LZW and Zstandard ones, can be read. Convert it to OME-Zarr (for example with bioformats2raw).`,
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
