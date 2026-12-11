import type * as zarr from 'zarrita'
import {
  bandsForRows,
  cutChannelTile,
  rowBandLayout,
  type RowBand,
} from '../data/rowBands'
import { StripBandCache } from '../tiff/strips'
import type { NpyDtype } from './npyFormat'
import type { NpyMaskArray } from './npyMask'

// A NumPy mask as an uncompressed Zarr v2 array in a store of its own, so it
// is read as OME-Zarr label images are (outlines, cell ids, z planes, the
// decode workers). Chunks are square tiles, cut from bands of whole rows read
// once for every tile across them, as stripped TIFF masks are; a 2D mask
// saved in Fortran order is read in bands of whole columns and its tiles
// turned. A mask too large to trace whole gets levels 2 and 4 times smaller,
// taking every other or fourth label of every other or fourth row (plan 41),
// as `mask[::2, ::2]` does, so labels stay whole; they are cut from the same
// bands, so a view of them still reads its rows whole.

export const NPY_LABEL_CHUNK_SIZE = 512
// The one level's path in the store.
export const NPY_LABEL_LEVEL_PATH = '0'
// Bands kept for the tiles that cross them. A tile row of a 40,000-pixel-wide
// 32-bit mask is 160 MiB of bands.
const BAND_CACHE_BYTES = 256 * 1024 * 1024
// The reduced levels: 2 and 4 times smaller, the coarsest the label tracer
// reads.
export const NPY_REDUCED_LEVEL_COUNT = 2
// The largest plane given reduced levels: a whole view of one reads all its
// rows, and the band cache holds them.
export const NPY_REDUCED_LEVEL_MAX_PLANE_BYTES = BAND_CACHE_BYTES

const bandCache = new StripBandCache(BAND_CACHE_BYTES)
let openedStores = 0

// How many reduced levels a mask gets: none when its plane has no more
// labels than the tracer reads from one level (`maxTracedPixels`), or more
// bytes than NPY_REDUCED_LEVEL_MAX_PLANE_BYTES.
export function npyReducedLevelCount(
  mask: NpyMaskArray,
  maxTracedPixels: number,
): number {
  const pixels = mask.width * mask.height

  return pixels > maxTracedPixels &&
    pixels * mask.dtype.itemSize <= NPY_REDUCED_LEVEL_MAX_PLANE_BYTES
    ? NPY_REDUCED_LEVEL_COUNT
    : 0
}

// The group's attributes: level 0 and any reduced levels, with a z axis for
// a z-stack. The axes declare no unit, so the label reader records no pixel
// size.
export function npyLabelAttrs(
  mask: NpyMaskArray,
  reducedLevels = 0,
): Record<string, unknown> {
  return {
    multiscales: [
      {
        version: '0.4',
        axes: [
          ...(mask.depth > 1 ? [{ name: 'z', type: 'space' }] : []),
          { name: 'y', type: 'space' },
          { name: 'x', type: 'space' },
        ],
        datasets: [
          { path: NPY_LABEL_LEVEL_PATH },
          ...Array.from({ length: reducedLevels }, (_, index) => {
            const step = 2 ** (index + 1)

            return {
              path: (index + 1).toString(),
              coordinateTransformations: [
                {
                  type: 'scale',
                  scale: [...(mask.depth > 1 ? [1] : []), step, step],
                },
              ],
            }
          }),
        ],
      },
    ],
  }
}

export function npyZarrStore(mask: NpyMaskArray, reducedLevels = 0): zarr.AsyncReadable {
  openedStores += 1
  const storeId = openedStores
  const { itemSize } = mask.dtype
  const size = NPY_LABEL_CHUNK_SIZE
  const zarray = {
    zarr_format: 2,
    shape:
      mask.depth > 1 ? [mask.depth, mask.height, mask.width] : [mask.height, mask.width],
    chunks: mask.depth > 1 ? [1, size, size] : [size, size],
    dtype: zarrDtype(mask.dtype),
    compressor: null,
    filters: null,
    fill_value: 0,
    order: 'C',
    dimension_separator: '.',
  }
  const levelShape = (step: number) => {
    const height = Math.ceil(mask.height / step)
    const width = Math.ceil(mask.width / step)

    return mask.depth > 1 ? [mask.depth, height, width] : [height, width]
  }
  const metadata = new Map<string, Uint8Array>([
    ['/.zgroup', json({ zarr_format: 2 })],
    ['/.zattrs', json(npyLabelAttrs(mask, reducedLevels))],
    [`/${NPY_LABEL_LEVEL_PATH}/.zarray`, json(zarray)],
    ...Array.from({ length: reducedLevels }, (_, index): [string, Uint8Array] => [
      `/${(index + 1).toString()}/.zarray`,
      json({ ...zarray, shape: levelShape(2 ** (index + 1)) }),
    ]),
  ])
  // Lines are rows (z planes one after another) or, in Fortran order,
  // columns.
  const lineSamples = mask.fortranOrder ? mask.height : mask.width
  const lineCount = mask.fortranOrder ? mask.width : mask.depth * mask.height
  const lineBytes = lineSamples * itemSize
  const layout = rowBandLayout(lineBytes, lineCount)
  const linesFrom = (top: number, bottom: number, signal: AbortSignal | undefined) =>
    Promise.all(
      bandsForRows(layout, top, bottom).map(async (band): Promise<RowBand> => {
        const first = band * layout.bandRows
        const last = Math.min(lineCount, first + layout.bandRows)
        const bytes = await bandCache.get(
          `${storeId.toString()}/${band.toString()}`,
          (bandSignal) =>
            mask.source.read(
              mask.dataOffset + first * lineBytes,
              mask.dataOffset + last * lineBytes,
              bandSignal,
            ),
          signal,
        )
        return { top: first, bytes }
      }),
    )
  const chunkPattern = /^\/(\d+)\/(\d+(?:\.\d+)*)$/

  return {
    get: async (key, options) => {
      const known = metadata.get(key)

      if (known !== undefined) {
        return known
      }

      const match = chunkPattern.exec(key)
      const level = Number(match?.[1])
      const coords = match?.[2]?.split('.').map(Number)

      if (
        coords === undefined ||
        coords.length !== zarray.shape.length ||
        !(level <= reducedLevels)
      ) {
        return undefined
      }

      const [z = 0, row = 0, col = 0] = coords.length === 3 ? coords : [0, ...coords]

      if (level > 0) {
        const step = 2 ** level
        const [levelHeight = 0, levelWidth = 0] = levelShape(step).slice(-2)
        const x0 = col * size
        const y0 = row * size

        if (z >= mask.depth || x0 >= levelWidth || y0 >= levelHeight) {
          return undefined
        }

        const width = Math.min(size, levelWidth - x0)
        const height = Math.min(size, levelHeight - y0)
        // In Fortran order lines are columns, and the samples along them rows.
        const [firstLine, lineCount, firstSample, sampleCount] = mask.fortranOrder
          ? [x0 * step, width, y0 * step, height]
          : [z * mask.height + y0 * step, height, x0 * step, width]
        const tile = new Uint8Array(size * size * itemSize)

        cutSampledLines({
          bands: await linesFrom(
            firstLine,
            firstLine + (lineCount - 1) * step + 1,
            options?.signal,
          ),
          lineBytes,
          itemSize,
          firstLine,
          lineCount,
          firstSample,
          sampleCount,
          step,
          tile,
          tileWidth: size,
          turned: mask.fortranOrder,
        })
        return tile
      }

      const x0 = col * size
      const y0 = row * size

      if (z >= mask.depth || x0 >= mask.width || y0 >= mask.height) {
        return undefined
      }

      const width = Math.min(size, mask.width - x0)
      const height = Math.min(size, mask.height - y0)
      const tile = new Uint8Array(size * size * itemSize)
      const signal = options?.signal
      const cut = {
        pixelBytes: itemSize,
        channelOffsetBytes: 0,
        channelPixelBytes: itemSize,
      }

      if (!mask.fortranOrder) {
        const top = z * mask.height + y0
        cutChannelTile({
          ...cut,
          bands: await linesFrom(top, top + height, signal),
          tile,
          window: { left: x0, top, width, height },
          tileWidth: size,
          widthBytes: lineBytes,
        })
        return tile
      }

      // The tile's columns as lines, then turned into rows.
      const turned = new Uint8Array(width * height * itemSize)
      cutChannelTile({
        ...cut,
        bands: await linesFrom(x0, x0 + width, signal),
        tile: turned,
        window: { left: y0, top: x0, width: height, height: width },
        tileWidth: height,
        widthBytes: lineBytes,
      })

      for (let x = 0; x < width; x += 1) {
        for (let y = 0; y < height; y += 1) {
          const from = (x * height + y) * itemSize
          tile.set(turned.subarray(from, from + itemSize), (y * size + x) * itemSize)
        }
      }

      return tile
    },
  }
}

// Every `step`th sample of every `step`th line, from bands of whole lines,
// into `tile` (`tileWidth` samples a row): the lines become the tile's rows,
// or its columns when `turned`.
export function cutSampledLines(options: {
  readonly bands: readonly RowBand[]
  readonly lineBytes: number
  readonly itemSize: number
  readonly firstLine: number
  readonly lineCount: number
  readonly firstSample: number
  readonly sampleCount: number
  readonly step: number
  readonly tile: Uint8Array
  readonly tileWidth: number
  readonly turned: boolean
}): void {
  const { bands, lineBytes, itemSize, step, tile, tileWidth } = options

  for (let index = 0; index < options.lineCount; index += 1) {
    const line = options.firstLine + index * step
    const band = bands.find(
      (candidate) =>
        line >= candidate.top &&
        line < candidate.top + Math.floor(candidate.bytes.byteLength / lineBytes),
    )

    if (band === undefined) {
      continue
    }

    const lineStart = (line - band.top) * lineBytes

    for (let sample = 0; sample < options.sampleCount; sample += 1) {
      const from = lineStart + (options.firstSample + sample * step) * itemSize
      const to = options.turned
        ? (sample * tileWidth + index) * itemSize
        : (index * tileWidth + sample) * itemSize

      for (let byte = 0; byte < itemSize; byte += 1) {
        tile[to + byte] = band.bytes[from + byte] ?? 0
      }
    }
  }
}

// The Zarr v2 dtype: NumPy's own, with bools read as bytes (0 and 1, a
// mask of one label) and `=` as little-endian.
function zarrDtype(dtype: NpyDtype): string {
  const kind = dtype.kind === 'b' ? 'u' : dtype.kind
  const order = dtype.itemSize === 1 ? '|' : dtype.littleEndian ? '<' : '>'
  return `${order}${kind}${dtype.itemSize.toString()}`
}

function json(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}
