import { TIFF_COMPRESSION_NONE, type TiffTileDecodeMetadata } from '../codecs/tiffTile'
import type { TiffPyramidLoader } from '../tiff/loader'
import { sharedStripDecodePool } from '../workers/tileDecodePool'
import { traceTiffLabelTile } from '../workers/tiffLabelTraceCore'
import { micrometersPerPixelY } from '../data/coords'
import { LABEL_OUTLINE_MAX_PIXELS } from './spatialDataLabelTrace'
import {
  LabelOutlineReader,
  type LabelChunkTracer,
  type LabelLevelGeometry,
  type LabelPixelSize,
} from './spatialDataLabels'
import type { Affine2D } from './spatialDataTransforms'

// A TIFF label image (an integer segmentation mask, such as Cellpose's
// `_cp_masks.tif`), traced into outlines one TIFF tile at a time. Tiled and
// stripped files are read as the image loader reads them: a stripped level
// is cut into tiles from bands of whole rows. Pyramid levels (SubIFDs) are
// used as for images. A mask with no pyramid whose tiles come uncompressed
// (Cellpose's stripped `_cp_masks.tif`, cut from decoded bands), with more
// labels than one trace reads, gets levels 2 and 4 times smaller, taking
// every other or fourth label of every other or fourth row of its tiles
// (plan 25), so a view of all of it is traced.

// The reduced levels' steps: the coarsest the label tracer reads is 4.
export const TIFF_LABEL_REDUCED_STEPS: readonly number[] = [2, 4]
// The largest mask given reduced levels: a view of all of it reads it all,
// and the strip band cache holds 256 MiB.
export const TIFF_LABEL_REDUCED_MAX_BYTES = 256 * 1024 * 1024

export interface TiffLabelLevel extends LabelLevelGeometry {
  // The level's index in the loader, or the one a reduced level samples.
  readonly index: number
  // A reduced level's step: each of its labels is every `step`th of the
  // level `index`, along both axes.
  readonly step?: number
}

export interface OpenTiffLabelsOptions {
  readonly signal?: AbortSignal
  // The whole file, read without requests (a picked file).
  readonly bytes?: Uint8Array<ArrayBuffer>
}

// The mask's tile reader; placing its outlines is up to the caller.
export async function openTiffLabelLoader(
  url: string,
  options: OpenTiffLabelsOptions = {},
): Promise<TiffPyramidLoader> {
  const { openTiff } = await import('../tiff/loader')
  return openTiff(url, options.signal, undefined, {
    labels: true,
    ...(options.bytes === undefined ? {} : { bytes: options.bytes }),
  })
}

// Outlines come back in `toTarget` applied to level-0 mask pixels.
export function tiffLabelOutlineReader(
  loader: TiffPyramidLoader,
  toTarget: Affine2D,
): LabelOutlineReader<TiffLabelLevel> {
  return new LabelOutlineReader(
    tiffLabelLevels(loader),
    toTarget,
    tiffLabelTracer(loader),
    { pixelSize: tiffLabelPixelSize(loader) },
  )
}

// The loader's levels, finest first, and any reduced levels after them.
export function tiffLabelLevels(
  loader: TiffPyramidLoader,
  maxTracedPixels = LABEL_OUTLINE_MAX_PIXELS,
): TiffLabelLevel[] {
  const levels: TiffLabelLevel[] = []

  for (let index = 0; index < loader.numLevels; index += 1) {
    const size = loader.levelSize(index)
    levels.push({
      index,
      width: size.width,
      height: size.height,
      chunkWidth: loader.tileWidth,
      chunkHeight: loader.tileHeight,
      scaleX: loader.imageWidth / size.width,
      scaleY: loader.imageHeight / size.height,
    })
  }

  for (const step of tiffLabelReducedSteps(loader, maxTracedPixels)) {
    levels.push({
      index: 0,
      step,
      width: Math.ceil(loader.imageWidth / step),
      height: Math.ceil(loader.imageHeight / step),
      chunkWidth: loader.tileWidth,
      chunkHeight: loader.tileHeight,
      scaleX: step,
      scaleY: step,
    })
  }

  return levels
}

function tiffLabelReducedSteps(
  loader: TiffPyramidLoader,
  maxTracedPixels: number,
): readonly number[] {
  const decode = loader.tileDecodeOptions(0)
  const pixels = loader.imageWidth * loader.imageHeight
  const pixelBytes =
    ((decode.bitsPerSample?.[0] ?? 8) / 8) * (decode.samplesPerPixel ?? 1)

  return loader.numLevels === 1 &&
    decode.compression === TIFF_COMPRESSION_NONE &&
    (decode.samplesPerPixel ?? 1) === 1 &&
    pixels > maxTracedPixels &&
    pixels * pixelBytes <= TIFF_LABEL_REDUCED_MAX_BYTES
    ? TIFF_LABEL_REDUCED_STEPS
    : []
}

// A tile of a level, and its decode tags: the loader's own, or for a
// reduced level every `step`th label of the loader's uncompressed tiles
// under it.
export async function tiffLabelTile(
  loader: TiffPyramidLoader,
  level: TiffLabelLevel,
  col: number,
  row: number,
  signal?: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly decode: TiffTileDecodeMetadata }> {
  if (level.step === undefined) {
    return {
      bytes: await loader.fetchTileBytes(level.index, col, row, signal),
      decode: loader.tileDecodeOptions(level.index, col, row),
    }
  }

  const { step } = level
  const decode = loader.tileDecodeOptions(level.index)
  const pixelBytes = (decode.bitsPerSample?.[0] ?? 8) / 8
  const tileWidth = loader.tileWidth
  const tileHeight = loader.tileHeight
  const x0 = col * level.chunkWidth
  const y0 = row * level.chunkHeight
  const width = Math.max(0, Math.min(level.chunkWidth, level.width - x0))
  const height = Math.max(0, Math.min(level.chunkHeight, level.height - y0))
  const tileDecode = {
    ...decode,
    tileWidth: level.chunkWidth,
    tileHeight: level.chunkHeight,
  }

  if (width === 0 || height === 0) {
    return {
      bytes: new Uint8Array(level.chunkWidth * level.chunkHeight * pixelBytes),
      decode: tileDecode,
    }
  }

  // Each label's source tile and place in it, by column and by row.
  const sourceCols = Array.from({ length: width }, (_, x) =>
    Math.floor(((x0 + x) * step) / tileWidth),
  )
  const sourceRows = Array.from({ length: height }, (_, y) =>
    Math.floor(((y0 + y) * step) / tileHeight),
  )
  const firstCol = sourceCols[0] ?? 0
  const firstRow = sourceRows[0] ?? 0
  const cols = (sourceCols.at(-1) ?? firstCol) - firstCol + 1
  const rows = (sourceRows.at(-1) ?? firstRow) - firstRow + 1
  const tiles = await Promise.all(
    Array.from({ length: rows * cols }, (_, index) =>
      loader.fetchTileBytes(
        level.index,
        firstCol + (index % cols),
        firstRow + Math.floor(index / cols),
        signal,
      ),
    ),
  )
  const bytes = new Uint8Array(level.chunkWidth * level.chunkHeight * pixelBytes)

  for (let y = 0; y < height; y += 1) {
    const sourceRow = sourceRows[y] ?? firstRow
    const sourceY = (y0 + y) * step - sourceRow * tileHeight

    for (let x = 0; x < width; x += 1) {
      const sourceCol = sourceCols[x] ?? firstCol
      const tile = tiles[(sourceRow - firstRow) * cols + sourceCol - firstCol]
      const from =
        (sourceY * tileWidth + (x0 + x) * step - sourceCol * tileWidth) * pixelBytes
      const to = (y * level.chunkWidth + x) * pixelBytes

      for (let byte = 0; byte < pixelBytes; byte += 1) {
        bytes[to + byte] = tile?.[from + byte] ?? 0
      }
    }
  }

  return { bytes, decode: tileDecode }
}

// The size of the mask's pixels, when the TIFF records it: the OME
// PhysicalSizeX of its description. A plain TIFF, or one in another format,
// records none the loader can use; its pixel size would be a stand-in.
function tiffLabelPixelSize(loader: TiffPyramidLoader): LabelPixelSize {
  return loader.pixelSizeRecorded
    ? {
        recorded: true,
        x: loader.units.micrometersPerPixel,
        y: micrometersPerPixelY(loader.units),
      }
    : {
        recorded: false,
        reason: 'the TIFF has no OME PhysicalSizeX in micrometres or another length unit',
      }
}

// Fetches a tile here (so the loader's byte-range cache and strip bands
// apply) and decodes and traces it in the tile decode workers, or here where
// there are none.
function tiffLabelTracer(loader: TiffPyramidLoader): LabelChunkTracer<TiffLabelLevel> {
  return async ({ level, col, row, x0, y0, width, height, signal }) => {
    const { bytes, decode } = await tiffLabelTile(loader, level, col, row, signal)
    const options = {
      ...decode,
      width,
      height,
      levelX0: x0,
      levelY0: y0,
      levelWidth: level.width,
    }
    const pool = sharedStripDecodePool()

    return pool === null
      ? traceTiffLabelTile(bytes, options)
      : pool.traceLabels(bytes, options)
  }
}
