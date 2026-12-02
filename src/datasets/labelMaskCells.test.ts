import { describe, expect, it } from 'vitest'
import { runCellImageMeasurement } from '../data/cellImageMeasurer'
import { fakeCellImage, fakeSegmentationMask } from '../test/cellImageFixtures'
import { measureTileBytes } from '../workers/tileMeasureCore'
import { readLabelMaskCells, type LabelMaskImage } from './labelMaskCells'

// A 16 x 16 image at 1 µm/px in 4-pixel tiles, two levels: x + 16y.
function image(options: { levels?: number; mpp?: number } = {}): LabelMaskImage {
  const { loader } = fakeCellImage({
    width: 16,
    height: 16,
    levels: options.levels ?? 2,
    tileSize: 4,
    micrometersPerPixel: options.mpp ?? 1,
    pixel: (x, y) => x + y * 16,
  })
  return {
    ...loader,
    imageWidth: 16,
    imageHeight: 16,
    units: { micrometersPerPixel: options.mpp ?? 1 },
  } as unknown as LabelMaskImage
}

// An 8 x 8 mask, each pixel two image pixels a side: 7 a 2 x 2 square, 3 a
// single pixel, and 9 two pixels across the mask's chunk edge.
function halfMaskLabel(x: number, y: number): number {
  if (x >= 1 && x <= 2 && y >= 1 && y <= 2) return 7
  if (x === 5 && y === 5) return 3
  if (x >= 3 && x <= 4 && y === 0) return 9
  return 0
}

describe('readLabelMaskCells', () => {
  it('finds each label’s pixels, centroid and area at the level', async () => {
    const { mask, reads } = fakeSegmentationMask({
      width: 8,
      height: 8,
      label: halfMaskLabel,
    })
    const cells = await readLabelMaskCells(mask, image(), 0)

    expect(cells.ids).toEqual(['3', '7', '9'])
    expect(Array.from(cells.areas)).toEqual([4, 16, 8])
    expect(Array.from(cells.centroids)).toEqual([11, 11, 4, 4, 8, 1])
    // Each chunk of the mask once.
    expect(reads).toHaveLength(4)

    const coarser = await readLabelMaskCells(mask, image(), 1)
    expect(Array.from(coarser.areas)).toEqual([4, 16, 8])
    expect(Array.from(coarser.centroids)).toEqual([11, 11, 4, 4, 8, 1])
  })

  it('measures each cell over its own pixels', async () => {
    const { mask } = fakeSegmentationMask({ width: 8, height: 8, label: halfMaskLabel })
    const loader = image()
    const cells = await readLabelMaskCells(mask, loader, 0)
    const result = await runCellImageMeasurement(loader, cells.plan, {
      threshold: Infinity,
      measureTile: measureTileBytes,
    })
    // Brute force: the mean of x + 16y over each label's image pixels.
    const mean = (label: number) => {
      let sum = 0
      let count = 0
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 16; x += 1) {
          if (halfMaskLabel(Math.floor(x / 2), Math.floor(y / 2)) !== label) continue
          sum += x + y * 16
          count += 1
        }
      }
      return sum / count
    }

    expect(Array.from(result.mean)).toEqual([mean(3), mean(7), mean(9)])
    // Label 7's pixels (2..5, 2..5) span four tiles; tiles without labels are
    // not read.
    expect(cells.plan.tiles).toHaveLength(6)
  })

  it('samples the coarsest mask level as fine as the image level', async () => {
    const { mask, reads } = fakeSegmentationMask({
      width: 16,
      height: 16,
      levels: 3,
      label: (x, y) => (x < 8 && y < 8 ? 1 : 2),
    })
    const cells = await readLabelMaskCells(mask, image(), 1)

    expect(cells.maskLevel).toBe(1)
    expect(new Set(reads.map((read) => read.level))).toEqual(new Set([1]))
    expect(Array.from(cells.areas)).toEqual([64, 192])
  })

  it('places a mask of another size over the whole image', async () => {
    // A 32 x 32 mask on a 16 x 16 image at 0.5 µm/px: each mask pixel is a
    // quarter of an image pixel.
    const { mask } = fakeSegmentationMask({
      width: 32,
      height: 32,
      chunkSize: 16,
      label: (x, y) => (x < 4 && y < 4 ? 5 : 0),
    })
    const cells = await readLabelMaskCells(mask, image({ mpp: 0.5 }), 0)

    // Image pixels (0..1, 0..1): 1 µm².
    expect(cells.ids).toEqual(['5'])
    expect(Array.from(cells.areas)).toEqual([1])
    expect(Array.from(cells.centroids)).toEqual([0.5, 0.5])
  })

  it('refuses a level whose raster is over the memory limit', async () => {
    const { mask } = fakeSegmentationMask({ width: 8, height: 8, label: halfMaskLabel })

    await expect(
      readLabelMaskCells(mask, image(), 0, { maxRasterBytes: 100 }),
    ).rejects.toThrow(/choose a coarser level/)
  })
})
