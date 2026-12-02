import { describe, expect, it, vi } from 'vitest'
import { micrometers } from './coords'
import {
  cell,
  fakeCellImage as fakeImage,
  fakeOmeZarrCellImage,
} from '../test/cellImageFixtures'
import { measureTileBytes } from '../workers/tileMeasureCore'
import { measureChunkCells } from '../workers/zarrDecodeCore'
import {
  CELL_IMAGE_ASK_BYTES,
  CELL_IMAGE_REFUSE_BYTES,
  canMeasureCellImage,
  cellImageLevelReadSize,
  cellImageLevels,
  cellImageReadBytes,
  cellImageReadDecision,
  defaultCellImageLevel,
  planCellImageMeasurement,
  planCellOutlineMeasurement,
  runCellImageMeasurement,
  type CellImageCell,
  type CellOutlines,
  type CellImageChunkMeasure,
  type CellImageLoader,
} from './cellImageMeasurer'

async function measure(
  loader: CellImageLoader,
  cells: readonly CellImageCell[],
  options: { level?: number; radius?: number; threshold?: number } = {},
) {
  const plan = planCellImageMeasurement(
    loader,
    cells,
    options.level ?? 0,
    options.radius ?? 1,
  )
  return runCellImageMeasurement(loader, plan, {
    threshold: options.threshold ?? 50,
    measureTile: measureTileBytes,
    measureChunk,
  })
}

// As the main thread measures a chunk where there are no workers.
const measureChunk: CellImageChunkMeasure = (chunk, cellMeasure) =>
  measureChunkCells(
    chunk.source,
    chunk.bytes === undefined ? null : chunk.bytes.slice().buffer,
    chunk.window,
    cellMeasure,
  )

// The members a measurement uses, as a plain object that tests can change.
function measurable(loader: CellImageLoader): CellImageLoader {
  return {
    numLevels: loader.numLevels,
    tileWidth: loader.tileWidth,
    tileHeight: loader.tileHeight,
    ...(loader.placement === undefined ? {} : { placement: loader.placement }),
    tilesForLevel: (level) => loader.tilesForLevel(level),
    tileBounds: (level, col, row) => loader.tileBounds(level, col, row),
    tileSourceSize: (level, col, row) => loader.tileSourceSize(level, col, row),
    ...(loader.chunkGrid === undefined
      ? {}
      : { chunkGrid: loader.chunkGrid.bind(loader) }),
    ...(loader.readChunk === undefined
      ? {}
      : { readChunk: loader.readChunk.bind(loader) }),
  }
}

// Outlines in micrometres, as rings of [x, y] corners.
function outlines(
  rings: readonly (readonly (readonly [number, number])[])[],
): CellOutlines {
  const flat = rings.map((ring) => Float64Array.from(ring.flat()))
  return {
    count: rings.length,
    bounds: Float64Array.from(
      rings.flatMap((ring) => [
        Math.min(...ring.map(([x]) => x)),
        Math.min(...ring.map(([, y]) => y)),
        Math.max(...ring.map(([x]) => x)),
        Math.max(...ring.map(([, y]) => y)),
      ]),
    ),
    centroids: Float64Array.from(
      rings.flatMap((ring) => [
        ring.reduce((total, [x]) => total + x, 0) / ring.length,
        ring.reduce((total, [, y]) => total + y, 0) / ring.length,
      ]),
    ),
    ring: (index) => flat[index] ?? new Float64Array(0),
  }
}

const square = (x: number, y: number, size: number) =>
  [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ] as const

async function measureOutlines(loader: CellImageLoader, cells: CellOutlines, level = 0) {
  const plan = planCellOutlineMeasurement(loader, cells, level)
  const result = await runCellImageMeasurement(loader, plan, {
    threshold: Infinity,
    measureTile: measureTileBytes,
    measureChunk,
  })
  return { plan, result }
}

const values = (array: Float64Array) =>
  Array.from(array, (value) => (Number.isNaN(value) ? null : value))

describe('cell image measurements', () => {
  it('measures the mean and share above under each disc, across tile edges', async () => {
    // 8 x 8 in 4 x 4 tiles; the right half is 100, the left 10.
    const { loader } = fakeImage({
      width: 8,
      height: 8,
      pixel: (x) => (x >= 4 ? 100 : 10),
    })
    const result = await measure(loader, [
      // On the tile edge: a 2 x 2 block, half on each side.
      cell(4, 4),
      cell(1, 1),
      cell(7, 7),
    ])

    expect(values(result.mean)).toEqual([55, 10, 100])
    expect(values(result.above)).toEqual([50, 0, 100])
    expect(result).toMatchObject({ cellsWithoutValue: 0, tiles: 4 })
  })

  it('uses each cell’s area for its disc, and the radius for cells without one', async () => {
    const { loader } = fakeImage({ width: 8, height: 8, pixel: (x, y) => x + y * 8 })
    // Area π: radius 1, the 2 x 2 pixels around (4, 4). Radius 0.5 at
    // (2, 6.5): the centres of pixels (1, 6) and (2, 6), on its edge.
    const result = await measure(loader, [cell(4, 4, Math.PI), cell(2, 6.5)], {
      radius: 0.5,
    })

    expect(values(result.mean)).toEqual([(27 + 28 + 35 + 36) / 4, 49.5])
  })

  it('gives cells outside the image no value', async () => {
    const { loader } = fakeImage({ width: 8, height: 8, pixel: () => 7 })
    const result = await measure(loader, [cell(-5, 2), cell(2, 2), cell(2, 50)])

    expect(values(result.mean)).toEqual([null, 7, null])
    expect(result.cellsWithoutValue).toBe(2)
    expect(result.tiles).toBe(1)
  })

  it('counts cells inside the image with no pixel as having no value too', async () => {
    const { loader } = fakeImage({ width: 8, height: 8, pixel: () => 7 })
    // Radius 0.4: a cell on a pixel corner, at (4, 4), holds no pixel
    // centre; one at (2.5, 2.5) holds one; one left of the image none.
    const result = await measure(loader, [cell(4, 4), cell(2.5, 2.5), cell(-20, 2)], {
      radius: 0.4,
    })

    expect(values(result.mean)).toEqual([null, 7, null])
    expect(result.cellsWithoutValue).toBe(2)
  })

  it('reads a coarser level in its own pixels', async () => {
    // Level 1 takes each 2 x 2's top-left pixel: x even only.
    const { loader } = fakeImage({
      width: 16,
      height: 16,
      levels: 2,
      pixel: (x) => (x % 4 === 0 ? 40 : 20),
    })

    expect(cellImageLevels(loader)).toEqual([
      { level: 0, micrometersPerPixel: 1 },
      { level: 1, micrometersPerPixel: 2 },
    ])
    const result = await measure(loader, [cell(8, 8)], { level: 1, radius: 2 })

    // The 2 x 2 level-1 pixels around (4, 4): columns 3 and 4, from level-0
    // x 6 and 8.
    expect(values(result.mean)).toEqual([30])
  })

  it('places cells in an image that starts away from the origin (MERSCOPE)', async () => {
    const { loader } = fakeImage({
      width: 8,
      height: 8,
      micrometersPerPixel: 0.5,
      origin: { x: 1000, y: 2000 },
      pixel: (x, y) => (x === 5 && y === 2 ? 90 : 10),
    })
    // Pixel (5, 2) spans 1002.5-1003 and 2001-2001.5 µm.
    const result = await measure(loader, [cell(1002.75, 2001.25)], { radius: 0.3 })

    expect(values(result.mean)).toEqual([90])
  })

  it('maps cells into a flipped image’s frame', async () => {
    // Flipped vertically: frame y = 8 - dataset y.
    const { loader } = fakeImage({
      width: 8,
      height: 8,
      placement: { a: 1, b: 0, c: micrometers(0), d: 0, e: -1, f: micrometers(8) },
      pixel: (x, y) => (x === 1 && y === 6 ? 90 : 10),
    })
    const result = await measure(loader, [cell(1.5, 1.5)], { radius: 0.3 })

    expect(values(result.mean)).toEqual([90])
  })

  it('maps cells into an image whose axes are swapped', async () => {
    // Dataset x is frame y and dataset y is frame x.
    const { loader } = fakeImage({
      width: 8,
      height: 8,
      placement: { a: 0, b: 1, c: micrometers(0), d: 1, e: 0, f: micrometers(0) },
      pixel: (x, y) => (x === 6 && y === 1 ? 90 : 10),
    })
    const result = await measure(loader, [cell(1.5, 6.5)], { radius: 0.3 })

    expect(values(result.mean)).toEqual([90])
  })

  describe('in a turned image', () => {
    // The frame turned by cos 0.8, sin 0.6 and moved to (20, 5): frame
    // (x, y) is at dataset (0.8 x - 0.6 y + 20, 0.6 x + 0.8 y + 5).
    const turned = {
      a: 0.8,
      b: -0.6,
      c: micrometers(20),
      d: 0.6,
      e: 0.8,
      f: micrometers(5),
    }
    const atFramePoint = (x: number, y: number, area?: number) =>
      cell(0.8 * x - 0.6 * y + 20, 0.6 * x + 0.8 * y + 5, area)

    it('maps cells through the placement’s inverse into the image’s pixels', async () => {
      const { loader } = fakeImage({
        width: 8,
        height: 8,
        placement: turned,
        pixel: (x, y) => (x === 5 && y === 2 ? 90 : 10),
      })
      // Pixel (5, 2) is the frame square from (5, 2) to (6, 3).
      const cells = [atFramePoint(5.5, 2.5), atFramePoint(4.5, 2.5)]
      const plan = planCellImageMeasurement(loader, cells, 0, 0.3)
      const result = await measure(loader, cells, { radius: 0.3 })

      expect(plan.x[0]).toBeCloseTo(5.5)
      expect(plan.y[0]).toBeCloseTo(2.5)
      expect(plan.radius[0]).toBeCloseTo(0.3)
      expect(values(result.mean)).toEqual([90, 10])
    })

    it('gives no value to a cell that is in the frame’s bbox but off the image', async () => {
      const { loader } = fakeImage({
        width: 8,
        height: 8,
        placement: turned,
        pixel: () => 50,
      })
      // Frame (10, 4), two pixels right of the image: the dataset point is
      // inside the placed frame's bbox but off the turned image.
      const plan = planCellImageMeasurement(loader, [atFramePoint(10, 4)], 0, 0.3)
      const result = await measure(loader, [atFramePoint(10, 4)], { radius: 0.3 })

      expect(plan.cellsOutside).toBe(1)
      expect(values(result.mean)).toEqual([null])
    })

    it('keeps a disc’s radius, as a turn keeps lengths', () => {
      const { loader } = fakeImage({
        width: 8,
        height: 8,
        micrometersPerPixel: 0.5,
        placement: turned,
        pixel: () => 1,
      })
      // A 2 µm radius over 0.5 µm pixels, from an area of 4π µm².
      const plan = planCellImageMeasurement(
        loader,
        [atFramePoint(2, 2, 4 * Math.PI)],
        0,
        1,
      )

      expect(plan.radius[0]).toBeCloseTo(4)
    })

    it('maps cells through the inverse of a shear, which is not its transpose', async () => {
      const sheared = {
        a: 1,
        b: 0.5,
        c: micrometers(0),
        d: 0,
        e: Math.sqrt(3) / 2,
        f: micrometers(0),
      }
      const { loader } = fakeImage({
        width: 8,
        height: 8,
        placement: sheared,
        pixel: (x, y) => (x === 5 && y === 2 ? 90 : 10),
      })
      // Frame (5.5, 2.5) is at (5.5 + 0.5 · 2.5, 0.866 · 2.5).
      const result = await measure(loader, [cell(6.75, (Math.sqrt(3) / 2) * 2.5)], {
        radius: 0.3,
      })

      expect(values(result.mean)).toEqual([90])
    })

    it('measures a disc across a shear as the disc of the same area', () => {
      // The frame's y axis leans 30° from perpendicular to x, so the frame
      // covers cos 30° = 0.866 of the area its pixels would: a disc of the
      // dataset reaches over a frame disc of 1 / √0.866 times its radius.
      const sheared = {
        a: 1,
        b: 0.5,
        c: micrometers(0),
        d: 0,
        e: Math.sqrt(3) / 2,
        f: micrometers(0),
      }
      const { loader } = fakeImage({
        width: 8,
        height: 8,
        placement: sheared,
        pixel: () => 1,
      })
      // A 2 µm radius, from an area of 4π µm².
      const plan = planCellImageMeasurement(loader, [cell(2, 1, Math.PI * 4)], 0, 1)

      expect(plan.radius[0]).toBeCloseTo(2 / Math.sqrt(Math.sqrt(3) / 2))
    })
  })

  it('reads tiles row by row, naming those that come next, without persisting them', async () => {
    const { loader, fetches } = fakeImage({ width: 12, height: 8, pixel: () => 1 })
    await measure(loader, [cell(1, 1), cell(5, 5), cell(9, 1), cell(1, 5)])

    expect(fetches.map(({ tile }) => [tile.col, tile.row])).toEqual([
      [0, 0],
      [2, 0],
      [0, 1],
      [1, 1],
    ])
    expect(fetches[0]?.options).toMatchObject({
      persist: false,
      upcoming: [
        { col: 2, row: 0 },
        { col: 0, row: 1 },
        { col: 1, row: 1 },
      ],
    })
  })

  it('reports progress up to every tile', async () => {
    const { loader } = fakeImage({ width: 8, height: 8, pixel: () => 1 })
    const plan = planCellImageMeasurement(
      loader,
      [cell(1, 1), cell(5, 5), cell(4, 1)],
      0,
      1,
    )
    const onProgress = vi.fn()

    await runCellImageMeasurement(loader, plan, {
      threshold: 1,
      measureTile: measureTileBytes,
      onProgress,
    })

    expect(plan.tiles).toHaveLength(3)
    expect(onProgress.mock.calls.map(([done]) => done as number)).toEqual([1, 2, 3])
  })

  it('reads a failed tile once more', async () => {
    const { loader, fetches } = fakeImage({
      width: 8,
      height: 8,
      pixel: () => 3,
      fail: (tile, attempt) => tile.col === 1 && attempt === 1,
    })
    const result = await measure(loader, [cell(6, 2)])

    expect(values(result.mean)).toEqual([3])
    expect(fetches).toHaveLength(2)
  })

  it('fails when a tile cannot be read twice', async () => {
    const { loader } = fakeImage({
      width: 8,
      height: 8,
      pixel: () => 3,
      fail: (tile) => tile.col === 1,
    })

    await expect(measure(loader, [cell(1, 1), cell(6, 2)])).rejects.toThrow(
      "The image's tiles could not be read: Tile 0/1/0 failed",
    )
  })

  it('stops part-way when cancelled', async () => {
    const { loader, fetches } = fakeImage({ width: 64, height: 64, pixel: () => 1 })
    const cells = Array.from({ length: 256 }, (_, index) =>
      cell((index % 16) * 4 + 2, Math.floor(index / 16) * 4 + 2),
    )
    const plan = planCellImageMeasurement(loader, cells, 0, 1)
    const controller = new AbortController()
    const run = runCellImageMeasurement(loader, plan, {
      threshold: 1,
      measureTile: measureTileBytes,
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 20) controller.abort()
      },
    })

    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetches.length).toBeLessThan(plan.tiles.length)
  })

  it('sizes the read from the tile index, or at most the decoded tiles', async () => {
    const { loader } = fakeImage({ width: 8, height: 8, pixel: () => 1 })
    const plan = planCellImageMeasurement(loader, [cell(1, 1), cell(6, 6)], 0, 1)

    await expect(cellImageReadBytes(loader, plan)).resolves.toEqual({
      bytes: 2 * 4 * 4 * 2,
      exact: false,
    })
    await expect(
      cellImageReadBytes({ ...loader, tileReadBytes: async () => 1234 }, plan),
    ).resolves.toEqual({ bytes: 1234, exact: true })
  })

  describe('OME-Zarr images (plan 26, M2)', () => {
    it('reads each chunk once, whatever the canvas’s tiles', async () => {
      // 16 x 16 in 8 x 8 chunks holding both channels; channel 1's right
      // half is 100, its left 10. The canvas cuts no further at this size.
      const { loader, chunkReads } = await fakeOmeZarrCellImage({
        width: 16,
        height: 16,
        channels: 2,
        channel: 1,
        chunkSize: 8,
        pixel: (x, _y, channel) => (channel === 0 ? 5000 : x >= 8 ? 100 : 10),
      })
      expect(canMeasureCellImage(loader)).toBe(true)

      const result = await measure(loader, [cell(8, 8), cell(1, 1), cell(15, 15)])

      expect(values(result.mean)).toEqual([55, 10, 100])
      expect(values(result.above)).toEqual([50, 0, 100])
      expect(result).toMatchObject({ tiles: 4, bytes: 4 * 2 * 8 * 8 * 2 })
      expect(chunkReads().sort()).toEqual(['0/0.0.0', '0/0.0.1', '0/0.1.0', '0/0.1.1'])
    })

    // The same cells over the same pixels give the same sums, whether read
    // in TIFF tiles or OME-Zarr chunks of other sizes, at any level.
    it('measures what the same image in TIFF tiles measures', async () => {
      const pixel = (x: number, y: number) => (x * 37 + y * 101) % 1000
      const cells = [
        cell(0.5, 0.5, Math.PI * 4),
        cell(6, 3),
        cell(12.3, 9.7, Math.PI * 9),
        cell(7.1, 7.9),
        cell(3, 10, Math.PI * 2.25),
        cell(12, 1),
        cell(20, 20),
      ]
      const tiff = fakeImage({ width: 13, height: 11, levels: 2, tileSize: 4, pixel })
      const { loader } = await fakeOmeZarrCellImage({
        width: 13,
        height: 11,
        levels: 2,
        chunkSize: 5,
        pixel,
      })

      for (const level of [0, 1]) {
        const options = { level, radius: 1.5, threshold: 500 }
        const fromTiff = await measure(tiff.loader, cells, options)
        const fromZarr = await measure(loader, cells, options)

        expect(values(fromZarr.mean)).toEqual(values(fromTiff.mean))
        expect(values(fromZarr.above)).toEqual(values(fromTiff.above))
        expect(fromZarr.cellsWithoutValue).toBe(1)
      }
    })

    it('measures discs round in micrometres on pixels that are not square', async () => {
      // 8 x 8 pixels, 0.5 µm wide and 1 µm tall, in 4 x 4 chunks; rows 3 and
      // 4 are 100, the rest 0.
      const { loader } = await fakeOmeZarrCellImage({
        width: 8,
        height: 8,
        micrometersPerPixel: 0.5,
        micrometersPerPixelY: 1,
        pixel: (_, y) => (y === 3 || y === 4 ? 100 : 0),
      })
      // A radius of 1 µm is 2 pixels across and 1 down. At (2, 4) µm the
      // disc covers rows 3 and 4 alone; at (1, 2.5) µm, row 2 alone. As
      // circles of 2 pixels both would take rows of the other value.
      const cells = [cell(2, 4, Math.PI), cell(1, 2.5, Math.PI)]
      const plan = planCellImageMeasurement(loader, cells.slice(1), 0, 1)

      expect(plan.yScale).toBe(2)
      // Only the top row of chunks: as a circle it would reach the next.
      expect(plan.tiles).toEqual([{ col: 0, row: 0 }])

      const result = await measure(loader, cells)

      expect(values(result.mean)).toEqual([100, 0])
      expect(values(result.above)).toEqual([100, 0])
    })

    it('reads a chunk the store does not have as the fill value', async () => {
      const { loader } = await fakeOmeZarrCellImage({
        width: 8,
        height: 4,
        missing: ['0/0.0.1'],
        pixel: () => 20,
      })

      const result = await measure(loader, [cell(2, 2), cell(6, 2)])

      expect(values(result.mean)).toEqual([20, 7])
    })

    it('reads a level one chunk wide at its own scale', async () => {
      // 9 pixels at 1 µm; level 1 is 5 pixels at 2 µm, its last pixel past
      // the image's 9 µm.
      const { loader } = await fakeOmeZarrCellImage({
        width: 9,
        height: 9,
        levels: 2,
        chunkSize: 16,
        pixel: (x) => x * 10,
      })

      expect(cellImageLevels(loader).map((level) => level.micrometersPerPixel)).toEqual([
        1, 2,
      ])
      // x = 7.4 µm is in level 1’s pixel 3, which holds level 0’s pixel 6.
      const result = await measure(loader, [cell(7.4, 5)], { level: 1, radius: 0.9 })

      expect(values(result.mean)).toEqual([60])
    })

    it('sizes the read as the chunks decoded, at most', async () => {
      const { loader } = await fakeOmeZarrCellImage({
        width: 16,
        height: 12,
        channels: 3,
        chunkChannels: 2,
        chunkSize: 8,
        levels: 2,
        pixel: () => 1,
      })
      const plan = planCellImageMeasurement(loader, [cell(1, 1)], 0, 1)
      const chunk = 2 * 8 * 8 * 2

      await expect(cellImageReadBytes(loader, plan)).resolves.toEqual({
        bytes: chunk,
        exact: false,
      })
      await expect(cellImageLevelReadSize(loader, 0)).resolves.toEqual({
        bytes: 4 * chunk,
        exact: false,
      })
      await expect(cellImageLevelReadSize(loader, 1)).resolves.toEqual({
        bytes: chunk,
        exact: false,
      })
    })

    it('reads fewer large chunks at once', async () => {
      const { loader } = await fakeOmeZarrCellImage({
        width: 32,
        height: 32,
        chunkSize: 8,
        pixel: () => 1,
      })
      let reading = 0
      let most = 0
      const readChunk = loader.readChunk.bind(loader)
      // As if each chunk were 200 MiB decoded.
      const large: CellImageLoader = {
        ...measurable(loader),
        chunkGrid: (level) => ({
          ...loader.chunkGrid(level),
          chunkBytes: 200 * 1024 ** 2,
        }),
        readChunk: async (...args) => {
          reading += 1
          most = Math.max(most, reading)
          await new Promise((resolve) => setTimeout(resolve, 1))
          reading -= 1
          return readChunk(...args)
        },
      }
      const cells = Array.from({ length: 16 }, (_, index) =>
        cell((index % 4) * 8 + 4, Math.floor(index / 4) * 8 + 4),
      )

      const result = await measure(large, cells)

      expect(result.tiles).toBe(16)
      expect(most).toBe(2)
    })
  })

  describe('outlines (plan 34)', () => {
    it('averages the pixels whose centres fall inside each outline, across tile edges', async () => {
      const { loader } = fakeImage({ width: 8, height: 8, pixel: (x, y) => x + y * 8 })
      const { plan, result } = await measureOutlines(
        loader,
        outlines([square(3, 3, 2), square(0, 0, 1), square(6, 0, 2)]),
      )

      expect(values(result.mean)).toEqual([
        (27 + 28 + 35 + 36) / 4,
        0,
        (6 + 7 + 14 + 15) / 4,
      ])
      expect(plan.tiles).toHaveLength(4)
      expect(result.cellsWithoutValue).toBe(0)
    })

    it('reads a coarser level in its own pixels', async () => {
      // Level 1 keeps each 2 x 2's top-left pixel: x + 8y at even x and y.
      const { loader } = fakeImage({
        width: 8,
        height: 8,
        levels: 2,
        pixel: (x, y) => x + y * 8,
      })
      const { result } = await measureOutlines(loader, outlines([square(0, 0, 4)]), 1)

      expect(values(result.mean)).toEqual([(0 + 2 + 16 + 18) / 4])
    })

    it('gives a cell holding no pixel centre the pixel under its centroid', async () => {
      const { loader } = fakeImage({ width: 8, height: 8, pixel: (x, y) => x + y * 8 })
      const tiny = [
        [5.1, 2.1],
        [5.4, 2.1],
        [5.4, 2.4],
      ] as const
      const { result } = await measureOutlines(loader, outlines([tiny]))

      expect(values(result.mean)).toEqual([21])
      expect(result.cellsWithoutValue).toBe(0)
    })

    it('counts outlines that miss the image and gives them no value', async () => {
      const { loader } = fakeImage({ width: 8, height: 8, pixel: () => 7 })
      const { plan, result } = await measureOutlines(
        loader,
        outlines([square(20, 20, 2), square(1, 1, 2)]),
      )

      expect(plan.cellsOutside).toBe(1)
      expect(values(result.mean)).toEqual([null, 7])
      expect(result.cellsWithoutValue).toBe(1)
    })

    it('measures OME-Zarr chunks as it measures TIFF tiles', async () => {
      const pixel = (x: number, y: number) => (x * 37 + y * 101) % 1000
      const cells = outlines([
        square(0.2, 0.3, 5),
        [
          [7, 1],
          [12.5, 2],
          [9, 9.5],
        ],
        square(10.6, 8.1, 0.2),
      ])
      const tiff = fakeImage({ width: 13, height: 11, tileSize: 4, pixel })
      const { loader } = await fakeOmeZarrCellImage({
        width: 13,
        height: 11,
        chunkSize: 8,
        pixel,
      })

      const fromTiff = await measureOutlines(tiff.loader, cells)
      const fromZarr = await measureOutlines(loader, cells)

      expect(values(fromZarr.result.mean)).toEqual(values(fromTiff.result.mean))
    })
  })

  it('measures, asks first, or refuses by the size of the read', () => {
    expect(cellImageReadDecision(180e6)).toBe('measure')
    expect(cellImageReadDecision(CELL_IMAGE_ASK_BYTES + 1)).toBe('ask')
    expect(cellImageReadDecision(CELL_IMAGE_REFUSE_BYTES + 1)).toBe('refuse')
  })

  it('defaults to level 2, or the coarsest of an image with fewer', () => {
    expect(defaultCellImageLevel({ numLevels: 9 })).toBe(2)
    expect(defaultCellImageLevel({ numLevels: 2 })).toBe(1)
    expect(defaultCellImageLevel({ numLevels: 1 })).toBe(0)
  })
})
