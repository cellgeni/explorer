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
// turned.

export const NPY_LABEL_CHUNK_SIZE = 512
// The one level's path in the store.
export const NPY_LABEL_LEVEL_PATH = '0'
// Bands kept for the tiles that cross them. A tile row of a 40,000-pixel-wide
// 32-bit mask is 160 MiB of bands.
const BAND_CACHE_BYTES = 256 * 1024 * 1024

const bandCache = new StripBandCache(BAND_CACHE_BYTES)
let openedStores = 0

// The group's attributes: one level, with a z axis for a z-stack. The axes
// declare no unit, so the label reader records no pixel size.
export function npyLabelAttrs(mask: NpyMaskArray): Record<string, unknown> {
  return {
    multiscales: [
      {
        version: '0.4',
        axes: [
          ...(mask.depth > 1 ? [{ name: 'z', type: 'space' }] : []),
          { name: 'y', type: 'space' },
          { name: 'x', type: 'space' },
        ],
        datasets: [{ path: NPY_LABEL_LEVEL_PATH }],
      },
    ],
  }
}

export function npyZarrStore(mask: NpyMaskArray): zarr.AsyncReadable {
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
  const metadata = new Map<string, Uint8Array>([
    ['/.zgroup', json({ zarr_format: 2 })],
    ['/.zattrs', json(npyLabelAttrs(mask))],
    [`/${NPY_LABEL_LEVEL_PATH}/.zarray`, json(zarray)],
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
  const chunkPattern = new RegExp(`^/${NPY_LABEL_LEVEL_PATH}/(\\d+(?:\\.\\d+)*)$`)

  return {
    get: async (key, options) => {
      const known = metadata.get(key)

      if (known !== undefined) {
        return known
      }

      const coords = chunkPattern.exec(key)?.[1]?.split('.').map(Number)

      if (coords === undefined || coords.length !== zarray.shape.length) {
        return undefined
      }

      const [z = 0, row = 0, col = 0] = coords.length === 3 ? coords : [0, ...coords]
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
