// Per-cell sums over one image tile, for Cell Query's image channel columns
// (plan 26-D4). A cell is a disc, round in micrometres, so an ellipse in the
// pixels of an image whose pixels are not square. A pixel counts for a cell
// when the pixel's centre is inside its disc; a pixel inside several discs
// counts for the cell whose centre is nearest relative to its radius, so
// neighbours do not share pixels. Cells can also be outlines, for the cells
// of an imported segmentation (plan 34-D3). NaN pixels (no data) count for
// no cell. A label mask's cells come as a raster of the cell holding each
// pixel (plan 34-D12). Workers and the main thread share this.

// The cells whose discs touch a tile, in the tile's pixels: pixel i's centre
// is at i + 0.5. The radius is in pixel widths. On ties the cell listed
// first takes the pixel.
export interface TileCellDiscs {
  readonly x: Float32Array
  readonly y: Float32Array
  readonly radius: Float32Array
}

export interface TileCellMeasureOptions {
  // The tile's visible size; decoded edge tiles may be padded beyond it.
  readonly width: number
  readonly height: number
  // Pixels at or above it count as above.
  readonly threshold: number
  // A pixel's height over its width (1 for square pixels): a disc of radius
  // r reaches r pixels across and r / yScale pixels down.
  readonly yScale: number
}

// The cells whose outlines touch a tile (plan 34-D3), in the tile's pixels:
// cell i's ring is coords[offsets[i]] up to coords[offsets[i + 1]], x and y
// interleaved. A pixel counts for a cell when its centre is inside the ring;
// a pixel inside several counts for the cell listed first. The centroid
// gives the value of a cell no pixel centre falls in.
export interface TileCellPolygons {
  readonly kind: 'polygons'
  readonly offsets: Uint32Array
  readonly coords: Float32Array
  readonly centreX: Float32Array
  readonly centreY: Float32Array
}

// A label mask's cells on a tile (plan 34-D12): pixel i (row by row over
// the tile's visible width) holds cell `slots[i] - 1`, or none for 0. Each
// cell holds a pixel somewhere, as cells are found from the same pixels.
export interface TileCellRaster {
  readonly kind: 'raster'
  readonly slots: Uint16Array | Uint32Array
  readonly cellCount: number
}

export type TileCells = TileCellDiscs | TileCellPolygons | TileCellRaster

// The buffers a request moves to a worker. A raster is measured once a
// channel, so it is copied rather than moved.
export function tileCellBuffers(cells: TileCells): ArrayBufferLike[] {
  if (!('kind' in cells)) return [cells.x.buffer, cells.y.buffer, cells.radius.buffer]
  return cells.kind === 'polygons'
    ? [
        cells.offsets.buffer,
        cells.coords.buffer,
        cells.centreX.buffer,
        cells.centreY.buffer,
      ]
    : []
}

export function isTileCellPolygons(cells: TileCells): cells is TileCellPolygons {
  return 'kind' in cells && cells.kind === 'polygons'
}

// Per cell, in the order of the discs.
export interface TileCellSums {
  readonly sum: Float64Array
  readonly count: Uint32Array
  readonly above: Uint32Array
  // For outlines: the pixel under each centroid, or NaN where the centroid
  // is not on the tile.
  readonly centre?: Float64Array
}

// The buffers a response moves back.
export function tileCellSumBuffers(sums: TileCellSums): Transferable[] {
  return [
    sums.sum.buffer,
    sums.count.buffer,
    sums.above.buffer,
    ...(sums.centre === undefined ? [] : [sums.centre.buffer]),
  ] as Transferable[]
}

// Measures discs, outlines or a label raster.
export function measureTileCellShapes(
  pixels: ArrayLike<number> | null,
  decodedWidth: number,
  decodedHeight: number,
  cells: TileCells,
  options: TileCellMeasureOptions,
): TileCellSums {
  if (!('kind' in cells)) {
    return measureTileCells(pixels, decodedWidth, decodedHeight, cells, options)
  }
  return cells.kind === 'polygons'
    ? measureTilePolygons(pixels, decodedWidth, decodedHeight, cells, options)
    : measureTileRaster(pixels, decodedWidth, decodedHeight, cells, options)
}

// Kept between calls, as a worker measures tile after tile.
let nearest = new Float64Array(0)
let owner = new Int32Array(0)

// `pixels` is null for a tile the file leaves out, whose pixels are zeros
// (the TIFF fill value).
export function measureTileCells(
  pixels: ArrayLike<number> | null,
  decodedWidth: number,
  decodedHeight: number,
  cells: TileCellDiscs,
  options: TileCellMeasureOptions,
): TileCellSums {
  const cellCount = cells.x.length
  const sum = new Float64Array(cellCount)
  const count = new Uint32Array(cellCount)
  const above = new Uint32Array(cellCount)
  const width = Math.max(
    0,
    Math.min(options.width, pixels === null ? options.width : decodedWidth),
  )
  const height = Math.max(
    0,
    Math.min(options.height, pixels === null ? options.height : decodedHeight),
  )
  const size = width * height

  if (size === 0 || cellCount === 0) {
    return { sum, count, above }
  }

  if (nearest.length < size) {
    nearest = new Float64Array(size)
    owner = new Int32Array(size)
  }

  nearest.fill(Infinity, 0, size)
  owner.fill(-1, 0, size)

  // Each pixel goes to the disc it is nearest the centre of, relative to the
  // disc's radius, with distances in pixel widths.
  const yScale = options.yScale

  for (let cell = 0; cell < cellCount; cell += 1) {
    const cx = cells.x[cell] ?? 0
    const cy = cells.y[cell] ?? 0
    const radius = cells.radius[cell] ?? 0
    const radiusY = radius / yScale

    if (!(radius > 0) || !Number.isFinite(radius + radiusY + cx + cy)) {
      continue
    }

    const radiusSquared = radius * radius
    const x0 = Math.max(0, Math.ceil(cx - radius - 0.5))
    const x1 = Math.min(width - 1, Math.floor(cx + radius - 0.5))
    const y0 = Math.max(0, Math.ceil(cy - radiusY - 0.5))
    const y1 = Math.min(height - 1, Math.floor(cy + radiusY - 0.5))

    for (let py = y0; py <= y1; py += 1) {
      const dy = (py + 0.5 - cy) * yScale
      const dySquared = dy * dy
      const rowStart = py * width

      for (let px = x0; px <= x1; px += 1) {
        const dx = px + 0.5 - cx
        const distanceSquared = dx * dx + dySquared

        if (distanceSquared > radiusSquared) {
          continue
        }

        const relative = distanceSquared / radiusSquared
        const index = rowStart + px

        if (relative < (nearest[index] ?? Infinity)) {
          nearest[index] = relative
          owner[index] = cell
        }
      }
    }
  }

  sumOwnedPixels(pixels, decodedWidth, width, height, options.threshold, {
    sum,
    count,
    above,
  })
  return { sum, count, above }
}

// Each owned pixel's value added to its cell.
function sumOwnedPixels(
  pixels: ArrayLike<number> | null,
  decodedWidth: number,
  width: number,
  height: number,
  threshold: number,
  { sum, count, above }: TileCellSums,
): void {
  for (let py = 0; py < height; py += 1) {
    const rowStart = py * width
    const pixelRowStart = py * decodedWidth

    for (let px = 0; px < width; px += 1) {
      const cell = owner[rowStart + px] ?? -1

      if (cell < 0) {
        continue
      }

      const value = pixels === null ? 0 : (pixels[pixelRowStart + px] ?? 0)

      // NaN marks no data in float images, as auto-contrast reads it.
      if (value !== value) {
        continue
      }

      sum[cell] = (sum[cell] ?? 0) + value
      count[cell] = (count[cell] ?? 0) + 1

      if (value >= threshold) {
        above[cell] = (above[cell] ?? 0) + 1
      }
    }
  }
}

// Kept between calls: a ring's crossings with one row of pixel centres.
let crossings = new Float64Array(0)

// Fills the ring coords[start .. end) (x and y interleaved, in the grid's
// pixels) row by row through the pixel centres (even-odd), giving `cell`
// each pixel of the width × height grid that no cell owns yet (owner < 0).
export function fillRingOwners(
  owner: Int32Array,
  width: number,
  height: number,
  coords: ArrayLike<number>,
  start: number,
  end: number,
  cell: number,
): void {
  const vertices = (end - start) >> 1

  if (vertices < 3) {
    return
  }

  let minY = Infinity
  let maxY = -Infinity

  for (let offset = start + 1; offset < end; offset += 2) {
    const y = coords[offset] ?? 0
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  if (crossings.length < vertices) {
    crossings = new Float64Array(Math.max(vertices, crossings.length * 2))
  }

  // Rows whose centres lie in [minY, maxY).
  const y0 = Math.max(0, Math.ceil(minY - 0.5))
  const y1 = Math.min(height - 1, Math.ceil(maxY - 0.5) - 1)

  for (let py = y0; py <= y1; py += 1) {
    const centreY = py + 0.5
    let found = 0
    let previousX = coords[end - 2] ?? 0
    let previousY = coords[end - 1] ?? 0

    for (let offset = start; offset < end; offset += 2) {
      const x = coords[offset] ?? 0
      const y = coords[offset + 1] ?? 0

      // An edge counts where it spans the row, its lower end included.
      if (previousY <= centreY !== y <= centreY) {
        crossings[found] =
          previousX + ((centreY - previousY) * (x - previousX)) / (y - previousY)
        found += 1
      }

      previousX = x
      previousY = y
    }

    if (found < 2) {
      continue
    }

    const row = crossings.subarray(0, found).sort()
    const rowStart = py * width

    for (let pair = 0; pair + 1 < found; pair += 2) {
      // Pixel centres px + 0.5 in [left, right).
      const left = Math.max(0, Math.ceil((row[pair] ?? 0) - 0.5))
      const right = Math.min(width, Math.ceil((row[pair + 1] ?? 0) - 0.5))

      for (let px = left; px < right; px += 1) {
        const index = rowStart + px
        if ((owner[index] ?? 0) < 0) owner[index] = cell
      }
    }
  }
}

// Per-cell sums over one tile for cells given as outlines (plan 34-D3). Each
// ring is filled row by row through the pixel centres (even-odd), and a
// pixel goes to the first cell filling it.
export function measureTilePolygons(
  pixels: ArrayLike<number> | null,
  decodedWidth: number,
  decodedHeight: number,
  cells: TileCellPolygons,
  options: TileCellMeasureOptions,
): TileCellSums {
  const cellCount = cells.centreX.length
  const sum = new Float64Array(cellCount)
  const count = new Uint32Array(cellCount)
  const above = new Uint32Array(cellCount)
  const centre = new Float64Array(cellCount).fill(Number.NaN)
  const width = Math.max(
    0,
    Math.min(options.width, pixels === null ? options.width : decodedWidth),
  )
  const height = Math.max(
    0,
    Math.min(options.height, pixels === null ? options.height : decodedHeight),
  )
  const size = width * height

  if (size === 0 || cellCount === 0) {
    return { sum, count, above, centre }
  }

  if (owner.length < size) {
    nearest = new Float64Array(size)
    owner = new Int32Array(size)
  }

  owner.fill(-1, 0, size)
  const { offsets, coords } = cells

  for (let cell = 0; cell < cellCount; cell += 1) {
    const start = offsets[cell] ?? 0
    const end = offsets[cell + 1] ?? start
    const vertices = (end - start) >> 1

    // The pixel under the centroid, for a cell no pixel centre falls in.
    const cx = Math.floor(cells.centreX[cell] ?? Number.NaN)
    const cy = Math.floor(cells.centreY[cell] ?? Number.NaN)

    if (cx >= 0 && cx < width && cy >= 0 && cy < height) {
      centre[cell] = pixels === null ? 0 : (pixels[cy * decodedWidth + cx] ?? Number.NaN)
    }

    if (vertices < 3) {
      continue
    }

    fillRingOwners(owner, width, height, coords, start, end, cell)
  }

  sumOwnedPixels(pixels, decodedWidth, width, height, options.threshold, {
    sum,
    count,
    above,
  })
  return { sum, count, above, centre }
}

// Per-cell sums over one tile for a label raster (plan 34-D12).
export function measureTileRaster(
  pixels: ArrayLike<number> | null,
  decodedWidth: number,
  decodedHeight: number,
  cells: TileCellRaster,
  options: TileCellMeasureOptions,
): TileCellSums {
  const { cellCount } = cells
  const sum = new Float64Array(cellCount)
  const count = new Uint32Array(cellCount)
  const above = new Uint32Array(cellCount)
  const width = Math.max(
    0,
    Math.min(options.width, pixels === null ? options.width : decodedWidth),
  )
  const height = Math.max(
    0,
    Math.min(options.height, pixels === null ? options.height : decodedHeight),
  )
  const size = width * height

  if (size === 0 || cellCount === 0) {
    return { sum, count, above }
  }

  if (owner.length < size) {
    nearest = new Float64Array(size)
    owner = new Int32Array(size)
  }

  // The raster spans the tile's visible width, which a decoded edge tile
  // may be cut short of.
  const { slots } = cells
  for (let py = 0; py < height; py += 1) {
    const rowStart = py * width
    const slotRowStart = py * options.width
    for (let px = 0; px < width; px += 1) {
      owner[rowStart + px] = (slots[slotRowStart + px] ?? 0) - 1
    }
  }

  sumOwnedPixels(pixels, decodedWidth, width, height, options.threshold, {
    sum,
    count,
    above,
  })
  return { sum, count, above }
}
