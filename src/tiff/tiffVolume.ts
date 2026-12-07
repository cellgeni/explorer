import { decodeTiffTilePixels, type TiffTileDecodeMetadata } from '../codecs/tiffTile'
import type { DecodedJpeg2000 } from '../codecs/jpeg2000'
import type { TileIndex } from '../data/coords'
import type {
  ImagePyramidLoader,
  ImagePyramidPixelArray,
  ImagePyramidVolume,
  ImagePyramidVolumeLevel,
} from '../data/imagePyramid'
import { throwIfAborted } from '../utils/abort'
import { sharedStripDecodePool } from '../workers/tileDecodePool'

// Reads an OME-TIFF z-stack at one pyramid level as a volume for the 3D view.
// Each z plane is an IFD of its own, so each is a loader of its own (see
// `MorphologyImage.volume`); this reads the tiles of the level from every
// plane (or every `planeStride`th of the level, from the first), decodes them,
// and sets them into one array, plane after plane.

// The part of a plane's loader that a volume read uses.
export type TiffVolumePlaneLoader = Pick<
  ImagePyramidLoader,
  | 'tileWidth'
  | 'tileHeight'
  | 'tilesForLevel'
  | 'tileSourceSize'
  | 'fetchTileBytes'
  | 'tileDecodeOptions'
>

// Tiles being fetched or decoded at once, across planes. A browser keeps six
// connections to an HTTP/1.1 host, so this keeps them busy while earlier
// tiles decode.
const VOLUME_TILE_LANES = 12
// Tiles named as coming next to each fetch, which a TIFF loader reads in the
// same request when they are stored beside it.
const UPCOMING_TILES = 8

export type TiffTilePixelDecoder = (
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
) => Promise<DecodedJpeg2000>

export interface ReadTiffVolumeOptions {
  readonly level: ImagePyramidVolumeLevel
  // The channel's loader at plane `z`: the plane's IFD, opened on its own.
  readonly openPlane: (z: number, signal: AbortSignal) => Promise<TiffVolumePlaneLoader>
  readonly signal?: AbortSignal
  // Planes whose tiles are all read, so far.
  readonly onProgress?: (planesRead: number) => void
  // Decodes a tile; the shared tile decode workers by default, or this
  // thread where there are none.
  readonly decodeTile?: TiffTilePixelDecoder
}

export async function readTiffVolume(
  options: ReadTiffVolumeOptions,
): Promise<ImagePyramidVolume> {
  const { level, onProgress } = options
  const { width, height, depth } = level
  const stride = level.planeStride ?? 1
  const decodeTile = options.decodeTile ?? decodeTilePixels
  // Stops the other tiles once one fails, as well as on the caller's abort.
  const controller = new AbortController()
  const signal = controller.signal
  const stop = () => {
    controller.abort(options.signal?.reason)
  }

  options.signal?.addEventListener('abort', stop, { once: true })

  if (options.signal?.aborted === true) {
    stop()
  }

  const planes = new Map<number, Promise<TiffVolumePlaneLoader>>()
  const planeLoader = (z: number): Promise<TiffVolumePlaneLoader> => {
    let opened = planes.get(z)

    if (opened === undefined) {
      opened = options.openPlane(z, signal).catch((cause: unknown) => {
        throwIfAborted(signal)
        throw new Error(
          `Could not open z plane ${(z + 1).toString()}: ${message(cause)}`,
          {
            cause,
          },
        )
      })
      planes.set(z, opened)
    }

    return opened
  }

  try {
    const first = await planeLoader(0)
    throwIfAborted(signal)
    // Every plane is one file's IFD, so they share the first plane's tiling.
    const tiles = first.tilesForLevel(level.level)
    const bits = first.tileDecodeOptions?.(level.level)?.bitsPerSample?.[0] ?? 8
    const data: ImagePyramidPixelArray =
      bits <= 8
        ? new Uint8Array(width * height * depth)
        : new Uint16Array(width * height * depth)
    const total = tiles.length * depth
    // Tiles of each plane still to read; a plane is read when none are.
    const remaining = new Map<number, number>()
    let planesRead = 0
    let next = 0

    // `z` is the plane of the volume; the stack's is `z * stride`.
    const readTile = async (z: number, index: number): Promise<void> => {
      const tile = tiles[index]
      const loader = await planeLoader(z * stride)
      throwIfAborted(signal)

      if (tile === undefined || loader.fetchTileBytes === undefined) {
        throw new Error('This TIFF image cannot be read plane by plane.')
      }

      const bytes = await loader.fetchTileBytes(level.level, tile.col, tile.row, signal, {
        upcoming: tiles.slice(index + 1, index + 1 + UPCOMING_TILES),
      })
      throwIfAborted(signal)

      // A tile the file leaves out (zero bytes) is zeros.
      if (bytes.byteLength > 0) {
        const decoded = await decodeTile(
          bytes,
          loader.tileDecodeOptions?.(level.level, tile.col, tile.row) ?? {},
        )
        throwIfAborted(signal)
        setTile({ data, width, height, z, tile, loader, level: level.level, decoded })
      }

      const left = (remaining.get(z) ?? tiles.length) - 1
      remaining.set(z, left)

      if (left === 0) {
        planesRead += 1
        onProgress?.(planesRead)
      }
    }

    const lane = async (): Promise<void> => {
      while (next < total) {
        const item = next
        next += 1
        await readTile(Math.floor(item / tiles.length), item % tiles.length)
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(VOLUME_TILE_LANES, total) }, () =>
        lane().catch((cause: unknown) => {
          stop()
          throw cause
        }),
      ),
    )

    return { data, width, height, depth }
  } catch (cause) {
    // The first failure is the one to report; the others were stopped by it.
    options.signal?.throwIfAborted()
    throw cause
  } finally {
    options.signal?.removeEventListener('abort', stop)
  }
}

// Sets a decoded tile into plane `z`, cut to the part of it the level has
// (tiles at the right and bottom edges are stored whole).
function setTile(options: {
  readonly data: ImagePyramidPixelArray
  readonly width: number
  readonly height: number
  readonly z: number
  readonly tile: TileIndex
  readonly loader: TiffVolumePlaneLoader
  readonly level: number
  readonly decoded: DecodedJpeg2000
}): void {
  const { data, width, height, z, tile, loader, level, decoded } = options

  if ((decoded.samplesPerPixel ?? 1) > 1) {
    throw new Error('A TIFF with several samples per pixel cannot be shown in 3D.')
  }

  if (decoded.pixels.BYTES_PER_ELEMENT > data.BYTES_PER_ELEMENT) {
    throw new Error(
      `The tiles hold ${(decoded.pixels.BYTES_PER_ELEMENT * 8).toString()}-bit samples, but the first plane's say ${(data.BYTES_PER_ELEMENT * 8).toString()}.`,
    )
  }

  const x0 = tile.col * loader.tileWidth
  const y0 = tile.row * loader.tileHeight
  const visible = loader.tileSourceSize(level, tile.col, tile.row)
  const columns = Math.min(visible.width, decoded.width, width - x0)
  const rows = Math.min(visible.height, decoded.height, height - y0)

  for (let row = 0; row < rows; row += 1) {
    data.set(
      decoded.pixels.subarray(row * decoded.width, row * decoded.width + columns),
      (z * height + y0 + row) * width + x0,
    )
  }
}

// In the tile decode workers, or here where there are none (tests).
function decodeTilePixels(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
): Promise<DecodedJpeg2000> {
  const pool = sharedStripDecodePool()
  return pool === null
    ? decodeTiffTilePixels(bytes, metadata)
    : pool.decodePixels(bytes, metadata)
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
