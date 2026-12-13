import { describe, expect, it } from 'vitest'
import {
  matchLabelMasks,
  referenceMask,
  type ReferenceOutlines,
} from './segmentAgreement'

// Rectangles as rings [x0, y0, x1, y0, x1, y1, x0, y1], each ring the cell
// given beside it.
function outlines(
  rings: readonly (readonly [number, number, number, number, number])[],
): ReferenceOutlines {
  const coords: number[] = []
  const ringOffsets = [0]
  const ringCells: number[] = []

  for (const [cell, x0, y0, x1, y1] of rings) {
    coords.push(x0, y0, x1, y0, x1, y1, x0, y1)
    ringOffsets.push(coords.length)
    ringCells.push(cell)
  }

  return {
    ringOffsets: Uint32Array.from(ringOffsets),
    ringCells: Uint32Array.from(ringCells),
    coords: Float64Array.from(coords),
  }
}

// A width × height mask with each rectangle [x0, x1) × [y0, y1) set to its
// label.
function mask(
  width: number,
  height: number,
  boxes: readonly (readonly [number, number, number, number, number])[],
): Uint32Array {
  const labels = new Uint32Array(width * height)

  for (const [label, x0, y0, x1, y1] of boxes) {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) labels[y * width + x] = label
    }
  }

  return labels
}

function count(labels: Uint32Array, label: number): number {
  return labels.filter((value) => value === label).length
}

describe('referenceMask', () => {
  it('fills each outline through the pixel centres, the first outline keeping shared pixels', () => {
    const labels = referenceMask(
      outlines([
        [0, 2, 2, 6, 6],
        [1, 4, 4, 8, 8],
      ]),
      10,
      10,
      null,
    )

    expect(count(labels, 1)).toBe(16)
    // 16 pixels, 4 of them already the first outline's.
    expect(count(labels, 2)).toBe(12)
    expect(labels[4 * 10 + 4]).toBe(1)
    expect(labels[7 * 10 + 7]).toBe(2)
  })

  it('gives every part of a cell its label, and cuts outlines at the region’s edge', () => {
    const labels = referenceMask(
      outlines([
        [0, 0, 0, 2, 2],
        [0, 6, 6, 8, 8],
        [1, -3, 4, 2, 6],
      ]),
      8,
      8,
      null,
    )

    expect(count(labels, 1)).toBe(8)
    expect(count(labels, 2)).toBe(4)
  })

  it('leaves out the outlines whose centre lies outside every shape', () => {
    const left = Float64Array.from([0, 0, 5, 0, 5, 10, 0, 10])
    const labels = referenceMask(
      outlines([
        [0, 1, 1, 3, 3],
        [1, 6, 1, 9, 3],
        // Centred at x 5.5: outside, though it reaches into the shape.
        [2, 3, 5, 8, 7],
      ]),
      10,
      10,
      [left],
    )

    expect(count(labels, 1)).toBe(4)
    expect(count(labels, 2)).toBe(0)
    expect(count(labels, 3)).toBe(0)
  })
})

describe('matchLabelMasks', () => {
  it('matches identical masks whole', () => {
    const labels = mask(12, 12, [
      [1, 0, 0, 4, 4],
      [2, 6, 6, 10, 9],
    ])

    expect(matchLabelMasks(labels, labels.slice())).toEqual({
      previewCells: 2,
      referenceCells: 2,
      matched: 2,
      f1: 1,
      medianIou: 1,
      split: 0,
      merged: 0,
    })
  })

  it('pairs cells at an IoU of 0.5 or more, as compare.py does', () => {
    // Preview: a 4 × 4 square that the run's 4 × 6 cell holds (IoU 16 / 24),
    // and a cell the run does not have. The run's second cell is missed.
    const preview = mask(16, 16, [
      [1, 0, 0, 4, 4],
      [2, 10, 10, 14, 14],
    ])
    const reference = mask(16, 16, [
      [7, 0, 0, 4, 6],
      [9, 10, 0, 14, 4],
    ])
    const result = matchLabelMasks(preview, reference)

    expect(result.previewCells).toBe(2)
    expect(result.referenceCells).toBe(2)
    expect(result.matched).toBe(1)
    expect(result.f1).toBeCloseTo(0.5)
    expect(result.medianIou).toBeCloseTo(16 / 24)
  })

  it('counts a preview cell over two of the run’s cells as merged', () => {
    // The run's cells are 16 and 20 pixels; the preview's one cell holds both.
    const reference = mask(12, 4, [
      [1, 0, 0, 4, 4],
      [2, 4, 0, 9, 4],
    ])
    const preview = mask(12, 4, [[1, 0, 0, 9, 4]])
    const result = matchLabelMasks(preview, reference)

    expect(result.merged).toBe(1)
    expect(result.split).toBe(0)
    // 20 of 36 pixels shared with the larger: an IoU of 0.56.
    expect(result.matched).toBe(1)
  })

  it('counts a run’s cell over two preview cells as split', () => {
    const reference = mask(12, 4, [[3, 0, 0, 9, 4]])
    const preview = mask(12, 4, [
      [1, 0, 0, 4, 4],
      [2, 4, 0, 9, 4],
    ])
    const result = matchLabelMasks(preview, reference)

    expect(result.split).toBe(1)
    expect(result.merged).toBe(0)
  })

  it('takes the mean of the middle two IoUs for an even count, and 0 without pairs', () => {
    const preview = mask(20, 4, [
      [1, 0, 0, 4, 4],
      [2, 10, 0, 14, 4],
    ])
    // The first matches whole, the second at 16 / 20.
    const reference = mask(20, 4, [
      [1, 0, 0, 4, 4],
      [2, 10, 0, 15, 4],
    ])

    expect(matchLabelMasks(preview, reference).medianIou).toBeCloseTo((1 + 0.8) / 2)
    expect(matchLabelMasks(preview, new Uint32Array(preview.length))).toMatchObject({
      referenceCells: 0,
      matched: 0,
      f1: 0,
      medianIou: 0,
    })
  })

  it('refuses masks of different sizes', () => {
    expect(() => matchLabelMasks(new Uint32Array(4), new Uint32Array(6))).toThrow(
      'The masks differ in size',
    )
  })
})
