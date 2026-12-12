import { decodeTiffTilePixels, type TiffTileDecodeMetadata } from '../codecs/tiffTile'
import type { DecodedJpeg2000 } from '../codecs/jpeg2000'
import { micrometers, type BBox, type TileIndex } from '../data/coords'
import type { ImagePyramidLoader, ImagePyramidPixelArray } from '../data/imagePyramid'
import { spreadTiles } from '../data/morphologyContrast'
import { throwIfAborted } from '../utils/abort'
import { sharedStripDecodePool } from '../workers/tileDecodePool'
import { rectHeight, rectWidth, type PixelRect, type RegionLevel } from './regionGeometry'
import { tileOrigin } from './regionLevels'

// Reads the pixels of a region of an image's channels at one level (plan 45,
// D8, D9): the tiles under it through the loader's own path, its bytes
// decoded in the tile decode workers (TIFF, ND2, CZI, LIF, PNG and JPEG) or
// its pixels decoded by the loader (OME-Zarr), set into one array per
// channel, or per sample of an RGB channel.

// The parts of a loader a region read uses.
export type RegionLoader = Pick<
  ImagePyramidLoader,
  | 'units'
  | 'numLevels'
  | 'tileBounds'
  | 'tileSourceSize'
  | 'tilesForLevel'
  | 'tilesForBbox'
  | 'fetchTileBytes'
  | 'tileDecodeOptions'
  | 'loadTilePixels'
>

// One channel to read: its loader and the samples of a pixel it keeps, each
// with the key its array is returned under (sample 0 of a one-sample
// channel; for RGB, 0 red, 1 green, 2 blue).
export interface RegionChannel {
  readonly loader: RegionLoader
  readonly samples: readonly { readonly key: string; readonly sample: number }[]
}

export type RegionTileDecoder = (
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
) => Promise<DecodedJpeg2000>

export interface ReadRegionOptions {
  readonly signal?: AbortSignal
  // Tiles read so far, of all channels.
  readonly onProgress?: (done: number, total: number) => void
  // The shared tile decode workers by default, or this thread where there
  // are none.
  readonly decodeTile?: RegionTileDecoder
}

// Tiles being fetched or decoded at once, as for a 3D volume.
const REGION_TILE_LANES = 12
// Tiles named as coming next to each fetch, read in the same request when
// stored beside it.
const UPCOMING_TILES = 8

// The region's pixels for each sample key, as float32, row by row.
export async function readRegionPixels(
  channels: readonly RegionChannel[],
  level: RegionLevel,
  rect: PixelRect,
  options: ReadRegionOptions = {},
): Promise<Map<string, Float32Array>> {
  const width = rectWidth(rect)
  const height = rectHeight(rect)
  const output = new Map<string, Float32Array>()

  for (const channel of channels) {
    for (const { key } of channel.samples) {
      output.set(key, new Float32Array(width * height))
    }
  }

  const jobs = channels.flatMap((channel) =>
    regionTiles(channel.loader, level, rect).map((tile, index, tiles) => ({
      channel,
      tile,
      upcoming: tiles.slice(index + 1, index + 1 + UPCOMING_TILES),
    })),
  )
  await runTileJobs(
    jobs.length,
    async (index, signal) => {
      const job = jobs[index]

      if (job !== undefined) {
        await readTileInto(job.channel, job.tile, job.upcoming, level, rect, output, {
          ...options,
          signal,
        })
      }
    },
    options,
  )

  return output
}

// Samples of whole tiles of the coarsest level for each sample key, up to
// `maxTiles` spread over it, for the channels' normalisation (plan 45, D7).
export async function readLevelSamples(
  channels: readonly RegionChannel[],
  levels: readonly RegionLevel[],
  options: ReadRegionOptions & { readonly maxTiles?: number } = {},
): Promise<Map<string, Float32Array>> {
  const level = levels[levels.length - 1]

  if (level === undefined) {
    return new Map()
  }

  const parts = new Map<string, Float32Array[]>()

  for (const channel of channels) {
    const loader = channel.loader
    const first = loader.tileBounds(level.level, 0, 0)
    const tiles = spreadTiles(loader.tilesForLevel(level.level), options.maxTiles ?? 64)

    for (const [index, tile] of tiles.entries()) {
      throwIfAborted(options.signal)
      const origin = tileOrigin(
        loader,
        level.level,
        tile,
        first,
        level.micrometersPerPixelX,
        level.micrometersPerPixelY,
      )
      const size = loader.tileSourceSize(level.level, tile.col, tile.row)
      const rect = {
        x0: origin.x,
        y0: origin.y,
        x1: origin.x + size.width,
        y1: origin.y + size.height,
      }
      const tilePixels = new Map<string, Float32Array>(
        channel.samples.map(({ key }) => [
          key,
          new Float32Array(size.width * size.height),
        ]),
      )
      await readTileInto(
        channel,
        tile,
        tiles.slice(index + 1, index + 1 + UPCOMING_TILES),
        level,
        rect,
        tilePixels,
        options,
      )

      for (const [key, values] of tilePixels) {
        const list = parts.get(key) ?? []
        list.push(values)
        parts.set(key, list)
      }
    }
  }

  return new Map(
    [...parts].map(([key, list]) => {
      const joined = new Float32Array(list.reduce((sum, part) => sum + part.length, 0))
      let offset = 0

      for (const part of list) {
        joined.set(part, offset)
        offset += part.length
      }

      return [key, joined]
    }),
  )
}

// The tiles of a level under a rectangle of its pixels.
function regionTiles(
  loader: RegionLoader,
  level: RegionLevel,
  rect: PixelRect,
): readonly TileIndex[] {
  const first = loader.tileBounds(level.level, 0, 0)
  // Just inside the far edges, so tiles that only touch them are left out.
  const inset = 1e-6
  const bbox: BBox = {
    minX: micrometers(first.minX + rect.x0 * level.micrometersPerPixelX),
    minY: micrometers(first.minY + rect.y0 * level.micrometersPerPixelY),
    maxX: micrometers(first.minX + (rect.x1 - inset) * level.micrometersPerPixelX),
    maxY: micrometers(first.minY + (rect.y1 - inset) * level.micrometersPerPixelY),
  }

  return loader.tilesForBbox(level.level, bbox)
}

async function readTileInto(
  channel: RegionChannel,
  tile: TileIndex,
  upcoming: readonly TileIndex[],
  level: RegionLevel,
  rect: PixelRect,
  output: ReadonlyMap<string, Float32Array>,
  options: ReadRegionOptions,
): Promise<void> {
  const { loader, samples } = channel
  const signal = options.signal
  const decoded = await tilePixels(loader, level.level, tile, upcoming, options)
  throwIfAborted(signal)

  if (decoded === null) {
    return
  }

  const first = loader.tileBounds(level.level, 0, 0)
  const origin = tileOrigin(
    loader,
    level.level,
    tile,
    first,
    level.micrometersPerPixelX,
    level.micrometersPerPixelY,
  )
  const size = loader.tileSourceSize(level.level, tile.col, tile.row)
  const samplesPerPixel = decoded.samplesPerPixel
  const x0 = Math.max(rect.x0, origin.x)
  const y0 = Math.max(rect.y0, origin.y)
  const x1 = Math.min(rect.x1, origin.x + Math.min(size.width, decoded.width))
  const y1 = Math.min(rect.y1, origin.y + Math.min(size.height, decoded.height))
  const regionWidth = rectWidth(rect)

  for (const { key, sample } of samples) {
    const target = output.get(key)

    if (target === undefined) {
      continue
    }

    if (sample >= samplesPerPixel) {
      throw new Error(
        `The image's tiles hold ${samplesPerPixel.toString()} samples a pixel, not ${(sample + 1).toString()}.`,
      )
    }

    for (let y = y0; y < y1; y += 1) {
      const source = (y - origin.y) * decoded.width
      const destination = (y - rect.y0) * regionWidth - rect.x0

      for (let x = x0; x < x1; x += 1) {
        target[destination + x] =
          decoded.pixels[(source + x - origin.x) * samplesPerPixel + sample] ?? 0
      }
    }
  }
}

interface TilePixels {
  readonly pixels: ImagePyramidPixelArray
  readonly width: number
  readonly height: number
  readonly samplesPerPixel: number
}

// A tile's samples as stored; null for a tile the file leaves out (zeros).
async function tilePixels(
  loader: RegionLoader,
  level: number,
  tile: TileIndex,
  upcoming: readonly TileIndex[],
  options: ReadRegionOptions,
): Promise<TilePixels | null> {
  if (loader.loadTilePixels !== undefined) {
    const loaded = await loader.loadTilePixels(level, tile.col, tile.row, options.signal)
    return { ...loaded, samplesPerPixel: 1 }
  }

  if (loader.fetchTileBytes === undefined) {
    throw new Error('This image cannot be read pixel by pixel.')
  }

  const bytes = await loader.fetchTileBytes(level, tile.col, tile.row, options.signal, {
    upcoming,
    persist: false,
  })
  throwIfAborted(options.signal)

  if (bytes.byteLength === 0) {
    return null
  }

  const decode = options.decodeTile ?? decodeOffMainThread
  const decoded = await decode(
    bytes,
    loader.tileDecodeOptions?.(level, tile.col, tile.row) ?? {},
  )

  return {
    pixels: decoded.pixels,
    width: decoded.width,
    height: decoded.height,
    samplesPerPixel: decoded.samplesPerPixel ?? 1,
  }
}

function decodeOffMainThread(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
): Promise<DecodedJpeg2000> {
  const pool = sharedStripDecodePool()
  return pool === null
    ? decodeTiffTilePixels(bytes, metadata)
    : pool.decodePixels(bytes, metadata)
}

// Runs `count` jobs, `REGION_TILE_LANES` at a time, stopping the others when
// one fails or the caller aborts.
async function runTileJobs(
  count: number,
  run: (index: number, signal: AbortSignal) => Promise<void>,
  options: ReadRegionOptions,
): Promise<void> {
  const controller = new AbortController()
  const stop = () => {
    controller.abort(options.signal?.reason)
  }
  options.signal?.addEventListener('abort', stop, { once: true })

  if (options.signal?.aborted === true) {
    stop()
  }

  let next = 0
  let done = 0
  const lane = async (): Promise<void> => {
    while (next < count) {
      const index = next
      next += 1
      await run(index, controller.signal)
      done += 1
      options.onProgress?.(done, count)
    }
  }

  try {
    await Promise.all(
      Array.from({ length: Math.min(REGION_TILE_LANES, count) }, () =>
        lane().catch((cause: unknown) => {
          stop()
          throw cause
        }),
      ),
    )
  } catch (cause) {
    options.signal?.throwIfAborted()
    throw cause
  } finally {
    options.signal?.removeEventListener('abort', stop)
  }
}
