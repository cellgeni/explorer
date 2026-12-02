import {
  cellImagePieces,
  type CellImageLoader,
  type CellTilePlan,
} from '../data/cellImageMeasurer'
import type { TileIndex } from '../data/coords'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import { LABEL_RASTER_MAX_BYTES, labelRasterBytes } from './segmentedImageModel'
import type { PackedLabelIds } from './spatialDataLabelIds'
import type { SegmentationMask } from './segmentationMask'

// A label mask's cells (plan 34-D12): one pass over the whole mask, chunk by
// chunk, samples it at the pixel centres of the image level the channels are
// measured at. Each label met is a cell, placed at the centroid of its pixels
// there and as large as they are, and each piece of the level keeps which
// cell holds each of its pixels, so every channel is then summed by cell
// without reading the mask again. The mask covers the image, stretched to it
// as it is drawn (importedSegmentation.ts).

export interface LabelMaskCells {
  // The labels, ascending, and the cells' IDs: the labels as text.
  readonly labels: Float64Array
  readonly ids: readonly string[]
  // x, y per cell, in micrometres.
  readonly centroids: Float64Array
  // In µm².
  readonly areas: Float64Array
  // Each piece's cells as a raster, for runCellImageMeasurement.
  readonly plan: CellTilePlan
  // The rasters' size.
  readonly rasterBytes: number
  // The mask level sampled.
  readonly maskLevel: number
}

// Chunks of the mask read at once.
const MASK_CHUNKS_IN_FLIGHT = 4
const NARROW_SLOTS = 0xffff

export type LabelMaskImage = CellImageLoader &
  Pick<ImagePyramidLoader, 'imageWidth' | 'imageHeight' | 'units'>

export interface ReadLabelMaskCellsOptions {
  readonly signal?: AbortSignal
  // Mask chunks read so far, of all.
  readonly onProgress?: (done: number, total: number) => void
  readonly maxRasterBytes?: number
}

interface Piece {
  // Cells of the piece in order of first appearance, as indexes in order
  // of discovery; slot s holds rows[s - 1].
  rows: number[]
  slots: Uint16Array | Uint32Array
  // The last cell written and its slot: labels come in runs.
  runCell: number
  runSlot: number
  slotOf: Map<number, number>
}

export async function readLabelMaskCells(
  mask: SegmentationMask,
  image: LabelMaskImage,
  level: number,
  options: ReadLabelMaskCellsOptions = {},
): Promise<LabelMaskCells> {
  const geometry = cellImagePieces(image, level)
  const { width, height, tileWidth, tileHeight, cols } = geometry
  const maxRasterBytes = options.maxRasterBytes ?? LABEL_RASTER_MAX_BYTES

  if (labelRasterBytes(width, height) > maxRasterBytes) {
    throw new Error(
      `Level ${level.toString()} is too large to measure a mask's cells at (${width.toLocaleString()} × ${height.toLocaleString()} pixels); choose a coarser level.`,
    )
  }

  const placement = image.placement ?? { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }

  if (placement.b !== 0 || placement.d !== 0) {
    throw new Error("A label mask's cells cannot be measured on a turned image yet.")
  }

  const base = mask.levels[0]

  if (base === undefined || base.width === 0 || base.height === 0) {
    throw new Error('The label mask has no pixels.')
  }

  // Micrometres per mask level-0 pixel: the mask covers the image.
  const maskX = (image.units.micrometersPerPixel * image.imageWidth) / base.width
  const maskY =
    ((image.units.yMicrometersPerPixel ?? image.units.micrometersPerPixel) *
      image.imageHeight) /
    base.height
  // The image level's pixel centres in the dataset, by column and by row.
  const columnX = (column: number) =>
    placement.a * (geometry.originX + (column + 0.5) * geometry.micrometersPerPixel) +
    placement.c
  const rowY = (row: number) =>
    placement.e * (geometry.originY + (row + 0.5) * geometry.micrometersPerPixelY) +
    placement.f
  const maskLevel = sampledMaskLevel(
    mask,
    Math.abs(placement.a * geometry.micrometersPerPixel) / maskX,
    Math.abs(placement.e * geometry.micrometersPerPixelY) / maskY,
  )
  const sampled = mask.levels[maskLevel] ?? base
  // Each column's and row's mask pixel at the sampled level, or -1 off it.
  const maskColumn = lookup(width, (column) =>
    Math.floor(columnX(column) / maskX / sampled.scaleX),
  )
  const maskRow = lookup(height, (row) => Math.floor(rowY(row) / maskY / sampled.scaleY))
  const columnsByChunk = bucket(maskColumn, sampled.width, sampled.chunkWidth)
  const rowsByChunk = bucket(maskRow, sampled.height, sampled.chunkHeight)
  const chunks: TileIndex[] = []

  for (let row = 0; row < rowsByChunk.count; row += 1) {
    if (rowsByChunk.size(row) === 0) continue
    for (let col = 0; col < columnsByChunk.count; col += 1) {
      if (columnsByChunk.size(col) > 0) chunks.push({ col, row })
    }
  }

  // Per cell in order of discovery.
  const cellOfLabel = new Map<number, number>()
  let labels: Float64Array<ArrayBuffer> = new Float64Array(1024)
  let counts: Float64Array<ArrayBuffer> = new Float64Array(1024)
  let sumX: Float64Array<ArrayBuffer> = new Float64Array(1024)
  let sumY: Float64Array<ArrayBuffer> = new Float64Array(1024)
  let cellCount = 0
  const pieces = new Map<number, Piece>()

  const cellFor = (label: number): number => {
    let cell = cellOfLabel.get(label)
    if (cell !== undefined) return cell
    cell = cellCount
    cellCount += 1
    cellOfLabel.set(label, cell)

    if (cell >= labels.length) {
      labels = grow(labels)
      counts = grow(counts)
      sumX = grow(sumX)
      sumY = grow(sumY)
    }

    labels[cell] = label
    return cell
  }

  const pieceFor = (pieceCol: number, pieceRow: number): Piece => {
    const key = pieceRow * cols + pieceCol
    let piece = pieces.get(key)

    if (piece === undefined) {
      const visibleWidth = Math.min(tileWidth, width - pieceCol * tileWidth)
      const visibleHeight = Math.min(tileHeight, height - pieceRow * tileHeight)
      piece = {
        rows: [],
        slots: new Uint16Array(visibleWidth * visibleHeight),
        runCell: -1,
        runSlot: 0,
        slotOf: new Map(),
      }
      pieces.set(key, piece)
    }

    return piece
  }

  const slotFor = (piece: Piece, cell: number): number => {
    if (cell === piece.runCell) return piece.runSlot
    let slot = piece.slotOf.get(cell)

    if (slot === undefined) {
      piece.rows.push(cell)
      slot = piece.rows.length
      piece.slotOf.set(cell, slot)
      if (slot > NARROW_SLOTS && piece.slots instanceof Uint16Array) {
        piece.slots = Uint32Array.from(piece.slots)
      }
    }

    piece.runCell = cell
    piece.runSlot = slot
    return slot
  }

  // Samples one chunk at the image level's pixel centres inside it.
  const sample = (chunk: TileIndex, ids: PackedLabelIds) => {
    const x0 = chunk.col * sampled.chunkWidth
    const y0 = chunk.row * sampled.chunkHeight
    // The chunk's labels as cells, found as they are met.
    const cellOfSlot = new Int32Array(ids.labels.length + 1).fill(-1)
    const imageColumns = columnsByChunk.items(chunk.col)
    const imageRows = rowsByChunk.items(chunk.row)

    for (const imageRow of imageRows) {
      const maskOffset = ((maskRow[imageRow] ?? 0) - y0) * ids.width - x0
      const pieceRow = Math.floor(imageRow / tileHeight)
      const rowInPiece = imageRow - pieceRow * tileHeight

      for (const imageColumn of imageColumns) {
        const slot = ids.slots[maskOffset + (maskColumn[imageColumn] ?? 0)] ?? 0
        if (slot === 0) continue
        let cell = cellOfSlot[slot] ?? -1

        if (cell < 0) {
          cell = cellFor(ids.labels[slot - 1] ?? 0)
          cellOfSlot[slot] = cell
        }

        counts[cell] = (counts[cell] ?? 0) + 1
        sumX[cell] = (sumX[cell] ?? 0) + imageColumn
        sumY[cell] = (sumY[cell] ?? 0) + imageRow
        const pieceCol = Math.floor(imageColumn / tileWidth)
        const piece = pieceFor(pieceCol, pieceRow)
        const visibleWidth = Math.min(tileWidth, width - pieceCol * tileWidth)
        piece.slots[rowInPiece * visibleWidth + imageColumn - pieceCol * tileWidth] =
          slotFor(piece, cell)
      }
    }
  }

  let next = 0
  let done = 0
  const lane = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next] ?? { col: 0, row: 0 }
      next += 1
      options.signal?.throwIfAborted()
      const ids = await mask.ids(maskLevel, chunk.col, chunk.row, options.signal)
      options.signal?.throwIfAborted()
      sample(chunk, ids)
      done += 1
      options.onProgress?.(done, chunks.length)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(MASK_CHUNKS_IN_FLIGHT, chunks.length) }, lane),
  )

  // Cells ascending by label.
  const order = Array.from({ length: cellCount }, (_, cell) => cell).sort(
    (left, right) => (labels[left] ?? 0) - (labels[right] ?? 0),
  )
  const rank = new Uint32Array(cellCount)
  order.forEach((cell, index) => {
    rank[cell] = index
  })
  const sortedLabels = new Float64Array(cellCount)
  const centroids = new Float64Array(cellCount * 2)
  const areas = new Float64Array(cellCount)
  const pixelArea = Math.abs(
    placement.a *
      placement.e *
      geometry.micrometersPerPixel *
      geometry.micrometersPerPixelY,
  )

  order.forEach((cell, index) => {
    const pixels = counts[cell] ?? 0
    sortedLabels[index] = labels[cell] ?? 0
    // The mean of the centres is the centre of the mean column and row.
    centroids[index * 2] = columnX((sumX[cell] ?? 0) / pixels)
    centroids[index * 2 + 1] = rowY((sumY[cell] ?? 0) / pixels)
    areas[index] = pixels * pixelArea
  })

  const plan = rasterPlan(level, geometry, cellCount, pieces, rank)

  return {
    labels: sortedLabels,
    ids: Array.from(sortedLabels, (label) => label.toString()),
    centroids,
    areas,
    plan: plan.plan,
    rasterBytes: plan.bytes,
    maskLevel,
  }
}

// The coarsest mask level at least as fine as the image level, whose pixels
// are `pixelX` by `pixelY` mask level-0 pixels.
function sampledMaskLevel(
  mask: SegmentationMask,
  pixelX: number,
  pixelY: number,
): number {
  let chosen = 0

  mask.levels.forEach((level, index) => {
    if (level.scaleX <= pixelX * 1.001 && level.scaleY <= pixelY * 1.001) {
      chosen = index
    }
  })

  return chosen
}

function lookup(length: number, at: (index: number) => number): Int32Array {
  return Int32Array.from({ length }, (_, index) => at(index))
}

// The image columns (or rows) by the mask chunk they fall in; those off the
// mask in none.
function bucket(
  maskIndex: Int32Array,
  maskSize: number,
  chunkSize: number,
): {
  readonly count: number
  size(chunk: number): number
  items(chunk: number): Uint32Array
} {
  const count = Math.ceil(maskSize / chunkSize)
  const starts = new Uint32Array(count + 1)
  const chunkOf = (index: number) => {
    const at = maskIndex[index] ?? -1
    return at < 0 || at >= maskSize ? -1 : Math.floor(at / chunkSize)
  }

  for (let index = 0; index < maskIndex.length; index += 1) {
    const chunk = chunkOf(index)
    if (chunk >= 0) starts[chunk + 1] = (starts[chunk + 1] ?? 0) + 1
  }
  for (let chunk = 0; chunk < count; chunk += 1) {
    starts[chunk + 1] = (starts[chunk + 1] ?? 0) + (starts[chunk] ?? 0)
  }

  const filled = starts.slice(0, count)
  const items = new Uint32Array(starts[count] ?? 0)

  for (let index = 0; index < maskIndex.length; index += 1) {
    const chunk = chunkOf(index)
    if (chunk < 0) continue
    items[filled[chunk] ?? 0] = index
    filled[chunk] = (filled[chunk] ?? 0) + 1
  }

  return {
    count,
    size: (chunk) => (starts[chunk + 1] ?? 0) - (starts[chunk] ?? 0),
    items: (chunk) => items.subarray(starts[chunk] ?? 0, starts[chunk + 1] ?? 0),
  }
}

function grow(values: Float64Array): Float64Array<ArrayBuffer> {
  const grown = new Float64Array(values.length * 2)
  grown.set(values)
  return grown
}

// The pieces holding cells, row by row, each with its raster.
function rasterPlan(
  level: number,
  geometry: ReturnType<typeof cellImagePieces>,
  cellCount: number,
  pieces: ReadonlyMap<number, Piece>,
  rank: Uint32Array,
): { readonly plan: CellTilePlan; readonly bytes: number } {
  const keys = [...pieces.keys()].sort((left, right) => left - right)
  const tiles: TileIndex[] = []
  const rasters: Piece[] = []
  let entries = 0
  let bytes = 0

  for (const key of keys) {
    const piece = pieces.get(key)
    if (piece === undefined || piece.rows.length === 0) continue
    tiles.push({ col: key % geometry.cols, row: Math.floor(key / geometry.cols) })
    rasters.push(piece)
    entries += piece.rows.length
    bytes += piece.slots.byteLength
  }

  const starts = new Uint32Array(tiles.length + 1)
  const rows = new Uint32Array(entries)

  rasters.forEach((piece, index) => {
    const start = starts[index] ?? 0
    piece.rows.forEach((cell, slot) => {
      rows[start + slot] = rank[cell] ?? 0
    })
    starts[index + 1] = start + piece.rows.length
  })

  return {
    bytes,
    plan: {
      level,
      tileWidth: geometry.tileWidth,
      tileHeight: geometry.tileHeight,
      chunkBytes: geometry.chunkBytes,
      cellCount,
      tiles,
      yScale: geometry.micrometersPerPixelY / geometry.micrometersPerPixel,
      starts,
      rows,
      tileCells: (index) => {
        const piece = rasters[index]
        return {
          kind: 'raster',
          slots: piece?.slots ?? new Uint16Array(0),
          cellCount: piece?.rows.length ?? 0,
        }
      },
    },
  }
}
