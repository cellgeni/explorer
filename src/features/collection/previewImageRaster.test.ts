import { describe, expect, it, vi } from 'vitest'
import {
  imagePixels,
  micrometers,
  type BBox,
  type ImageFramePlacement,
  type TileIndex,
} from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { TileRaster } from '../../data/tileRaster'
import {
  PreviewRasterAccumulator,
  previewRasterBytes,
  readPreviewChannelRaster,
} from './previewImageRaster'

const bbox = (minX: number, minY: number, maxX: number, maxY: number): BBox => ({
  minX: micrometers(minX),
  minY: micrometers(minY),
  maxX: micrometers(maxX),
  maxY: micrometers(maxY),
})

function samplesTile(
  bounds: BBox,
  width: number,
  height: number,
  samples: Uint8Array | Uint16Array | Float32Array,
) {
  return {
    bounds,
    raster: { kind: 'samples', samples, width, height, lo: 0, hi: 1 } as TileRaster,
    sourceWidth: imagePixels(width),
    sourceHeight: imagePixels(height),
  }
}

describe('PreviewRasterAccumulator', () => {
  it('averages the samples under each picture pixel', () => {
    // A 4 × 2 µm tile of 1 µm pixels, drawn on 2 × 1 picture pixels of 2 µm.
    const accumulator = new PreviewRasterAccumulator(
      bbox(0, 0, 4, 2),
      { width: 2, height: 1 },
      undefined,
      2,
    )
    accumulator.add(
      samplesTile(bbox(0, 0, 4, 2), 4, 2, new Float32Array([1, 2, 3, 4, 5, 6, 7, 8])),
    )

    expect(accumulator.finish()).toEqual({
      kind: 'samples',
      values: new Float32Array([3.5, 5.5]),
    })
  })

  it('keeps 8- and 16-bit samples in their type, rounded', () => {
    for (const samples of [
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      new Uint16Array([1, 2, 3, 4, 5, 6, 7, 8]),
    ]) {
      const accumulator = new PreviewRasterAccumulator(
        bbox(0, 0, 4, 2),
        { width: 2, height: 1 },
        undefined,
        2,
      )
      accumulator.add(samplesTile(bbox(0, 0, 4, 2), 4, 2, samples))
      const raster = accumulator.finish()

      expect(raster.kind === 'samples' && raster.values.constructor).toBe(
        samples.constructor,
      )
      expect(raster.kind === 'samples' && [...raster.values]).toEqual([4, 6])
    }
  })

  it('takes each tile’s samples into the pixels under it, and leaves gaps empty', () => {
    const accumulator = new PreviewRasterAccumulator(
      bbox(0, 0, 3, 1),
      { width: 3, height: 1 },
      undefined,
      1,
    )
    accumulator.add(samplesTile(bbox(0, 0, 1, 1), 1, 1, new Float32Array([10])))
    accumulator.add(samplesTile(bbox(1, 0, 2, 1), 1, 1, new Float32Array([20])))
    // A tile the file leaves out, and one of NaN, draw nothing.
    accumulator.add({
      bounds: bbox(2, 0, 3, 1),
      raster: { kind: 'empty', width: 1, height: 1 },
      sourceWidth: imagePixels(1),
      sourceHeight: imagePixels(1),
    })

    const raster = accumulator.finish()
    expect(raster.kind === 'samples' && [...raster.values]).toEqual([10, 20, Number.NaN])
  })

  it('reads a turned image through its placement', () => {
    // The frame's x is the dataset's y: a 2 × 1 µm frame stands 1 × 2.
    const placement: ImageFramePlacement = {
      a: 0,
      b: 1,
      c: micrometers(0),
      d: 1,
      e: 0,
      f: micrometers(0),
    }
    const accumulator = new PreviewRasterAccumulator(
      bbox(0, 0, 1, 2),
      { width: 1, height: 2 },
      placement,
      1,
    )
    accumulator.add(samplesTile(bbox(0, 0, 2, 1), 2, 1, new Float32Array([7, 9])))

    const raster = accumulator.finish()
    expect(raster.kind === 'samples' && [...raster.values]).toEqual([7, 9])
  })

  it('averages an RGB tile’s colours, opaque where covered', () => {
    const accumulator = new PreviewRasterAccumulator(
      bbox(0, 0, 4, 1),
      { width: 2, height: 1 },
      undefined,
      2,
      () =>
        new Uint8ClampedArray([
          10, 20, 30, 255, 30, 40, 50, 255, 0, 0, 0, 255, 0, 0, 0, 255,
        ]),
    )
    accumulator.add({
      // Covers the left half only.
      bounds: bbox(0, 0, 2, 1),
      raster: {
        kind: 'bitmap',
        bitmap: {} as ImageBitmap,
        width: 4,
        height: 1,
      },
      sourceWidth: imagePixels(2),
      sourceHeight: imagePixels(1),
    })

    expect(accumulator.finish()).toEqual({
      kind: 'rgba',
      rgba: new Uint8ClampedArray([20, 30, 40, 255, 0, 0, 0, 0]),
    })
  })
})

// An 8 × 4 µm image at 1 µm a pixel in tiles of 4 pixels: 2 × 1 tiles at
// level 0, one tile of 2 µm pixels at level 1. Each sample is its column
// in µm at the level read.
function fakeLoader(failOnce = false) {
  const reads: string[] = []
  let failed = false
  const tileSize = (level: number) => 4 * 2 ** level
  const loader = {
    url: 'https://example.test/dapi.ome.tif',
    channels: [{ id: 'dapi', name: 'DAPI' }],
    numLevels: 2,
    bestLevel: (deckScale: number) =>
      Math.min(1, Math.max(0, Math.floor(Math.log2(1 / deckScale)))),
    tilesForBbox: (level: number): readonly TileIndex[] =>
      level === 0
        ? [
            { col: 0, row: 0 },
            { col: 1, row: 0 },
          ]
        : [{ col: 0, row: 0 }],
    tileBounds: (level: number, col: number, row: number): BBox =>
      bbox(
        col * tileSize(level),
        row * tileSize(level),
        Math.min(8, (col + 1) * tileSize(level)),
        Math.min(4, (row + 1) * tileSize(level)),
      ),
    tileSourceSize: (level: number) =>
      level === 0
        ? { width: imagePixels(4), height: imagePixels(4) }
        : { width: imagePixels(4), height: imagePixels(2) },
    loadTile: vi.fn(async (level: number, col: number, row: number) => {
      reads.push(`${level.toString()}:${col.toString()}:${row.toString()}`)
      if (failOnce && !failed) {
        failed = true
        throw new Error('HTTP 503')
      }
      const width = 4
      const height = level === 0 ? 4 : 2
      const samples = new Uint16Array(width * height)
      for (let index = 0; index < samples.length; index += 1) {
        samples[index] = (col * width + (index % width)) * 2 ** level
      }
      return { kind: 'samples', samples, width, height, lo: 0, hi: 1 }
    }),
  }

  return { loader: loader as unknown as ImagePyramidLoader, reads }
}

describe('readPreviewChannelRaster', () => {
  it('reads every tile of the level the picture needs, averaged to its size', async () => {
    const { loader, reads } = fakeLoader()

    // 4 × 2 picture pixels of 2 µm: level 1, one sample each.
    const raster = await readPreviewChannelRaster(
      loader,
      bbox(0, 0, 8, 4),
      { width: 4, height: 2 },
      { signal: new AbortController().signal },
    )
    expect(reads).toEqual(['1:0:0'])
    expect(raster.kind === 'samples' && [...raster.values]).toEqual([
      0, 2, 4, 6, 0, 2, 4, 6,
    ])

    // 8 × 4 picture pixels of 1 µm: both tiles of level 0.
    const fine = fakeLoader()
    const full = await readPreviewChannelRaster(
      fine.loader,
      bbox(0, 0, 8, 4),
      { width: 8, height: 4 },
      { signal: new AbortController().signal },
    )
    expect(fine.reads.sort()).toEqual(['0:0:0', '0:1:0'])
    expect(full.kind === 'samples' && [...full.values.slice(0, 8)]).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ])
  })

  it('reads a failed tile again, as the canvas does', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { loader, reads } = fakeLoader(true)

      const raster = await readPreviewChannelRaster(
        loader,
        bbox(0, 0, 8, 4),
        { width: 4, height: 2 },
        {
          signal: new AbortController().signal,
          waitUntil: (time) => {
            vi.setSystemTime(time)
            return Promise.resolve()
          },
        },
      )

      expect(reads).toEqual(['1:0:0', '1:0:0'])
      expect(raster.kind === 'samples' && [...raster.values]).toEqual([
        0, 2, 4, 6, 0, 2, 4, 6,
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops when aborted', async () => {
    const { loader } = fakeLoader()
    const controller = new AbortController()
    controller.abort()

    await expect(
      readPreviewChannelRaster(
        loader,
        bbox(0, 0, 8, 4),
        { width: 4, height: 2 },
        {
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow()
  })
})

describe('previewRasterBytes', () => {
  it('counts the bytes a raster holds', () => {
    expect(previewRasterBytes({ kind: 'samples', values: new Uint16Array(10) })).toBe(20)
    expect(previewRasterBytes({ kind: 'rgba', rgba: new Uint8ClampedArray(40) })).toBe(40)
  })
})
