import { describe, expect, it } from 'vitest'
import {
  fillHolesAndRemoveSmallMasks,
  flowErrors,
  maskBoxes,
  masksToFlows,
  removeBadFlowMasks,
  renumberMasks,
} from './cellposeMasks'

// A mask from rows of digits, 0 background.
function mask(rows: readonly string[]): {
  masks: Uint32Array
  width: number
  height: number
} {
  const width = rows[0]?.length ?? 0
  return {
    masks: Uint32Array.from(rows.join(''), (digit) => Number(digit)),
    width,
    height: rows.length,
  }
}

function rows(masks: Uint32Array, width: number): readonly string[] {
  const out: string[] = []

  for (let index = 0; index < masks.length; index += width) {
    out.push([...masks.subarray(index, index + width)].join(''))
  }

  return out
}

describe('renumberMasks', () => {
  it('numbers labels by first appearance, as fastremap.renumber', () => {
    const masks = Uint32Array.from([0, 5, 5, 2, 0, 5, 2, 7])

    expect(renumberMasks(masks)).toBe(3)
    expect([...masks]).toEqual([0, 1, 1, 2, 0, 1, 2, 3])
  })
})

describe('maskBoxes', () => {
  it('gives each label its rows and columns, as find_objects', () => {
    const { masks, width, height } = mask(['0110', '0120', '0022'])
    const boxes = maskBoxes(masks, width, height, 2)

    expect([...boxes.y0]).toEqual([0, 1])
    expect([...boxes.y1]).toEqual([2, 3])
    expect([...boxes.x0]).toEqual([1, 2])
    expect([...boxes.x1]).toEqual([3, 4])
  })
})

describe('masksToFlows', () => {
  it('points every pixel of a cell towards its centre, at unit length', () => {
    const { masks, width, height } = mask(['00000', '01110', '01110', '01110', '00000'])
    const flows = masksToFlows(masks, width, height, 1)
    const plane = width * height
    const at = (x: number, y: number) => ({
      dy: flows[y * width + x] ?? 0,
      dx: flows[plane + y * width + x] ?? 0,
    })

    // Above the centre the flow points down, left of it right.
    expect(at(2, 1).dy).toBeCloseTo(1)
    expect(at(2, 1).dx).toBeCloseTo(0)
    expect(at(1, 2).dx).toBeCloseTo(1)
    expect(at(3, 2).dx).toBeCloseTo(-1)
    expect(Math.hypot(at(1, 1).dy, at(1, 1).dx)).toBeCloseTo(1)
    // Background has no flow.
    expect(at(0, 0)).toEqual({ dy: 0, dx: 0 })
  })

  it('keeps labels from exchanging heat', () => {
    const { masks, width, height } = mask(['1122', '1122'])
    const alone = mask(['1100', '1100'])
    const both = masksToFlows(masks, width, height, 2)
    const one = masksToFlows(alone.masks, alone.width, alone.height, 1)

    // Label 1's flows are the same with or without its neighbour, apart from
    // the gradient across the shared edge, which reads the neighbour's heat.
    expect(both[0]).toBeCloseTo(one[0] ?? 0)
    expect(both[4]).toBeCloseTo(one[4] ?? 0)
  })
})

describe('flowErrors and removeBadFlowMasks', () => {
  it('finds no error where the network gives the mask flows times 5', () => {
    const { masks, width, height } = mask(['00000', '01110', '01110', '01110', '00000'])
    const network = Float32Array.from(
      masksToFlows(masks, width, height, 1),
      (value) => value * 5,
    )

    expect(flowErrors(masks, width, height, 1, network)[0]).toBeCloseTo(0, 6)
  })

  it('drops labels whose error is above the threshold and renumbers the rest', () => {
    const { masks, width } = mask(['1103', '2203'])

    expect(removeBadFlowMasks(masks, Float64Array.from([0.1, 0.5, 0.2]), 0.4)).toBe(2)
    expect(rows(masks, width)).toEqual(['1102', '0002'])
  })
})

describe('fillHolesAndRemoveSmallMasks', () => {
  it('fills a hole and removes labels under the minimum size', () => {
    const { masks, width, height } = mask(['11111', '10001', '11111', '00002'])

    expect(fillHolesAndRemoveSmallMasks(masks, width, height, 2)).toBe(1)
    expect(rows(masks, width)).toEqual(['11111', '11111', '11111', '00000'])
  })

  it('lets a ring take over a label inside its hole, leaving a gap without a minimum size', () => {
    const { masks, width, height } = mask(['11111', '12221', '11111', '00033'])

    // Label 2 is gone, and label 3 is still 3, as in Cellpose.
    expect(fillHolesAndRemoveSmallMasks(masks, width, height, 0)).toBe(3)
    expect(rows(masks, width)).toEqual(['11111', '11111', '11111', '00033'])
  })

  it('renumbers after a ring takes over a label, with a minimum size', () => {
    const { masks, width, height } = mask(['11111', '12221', '11111', '00033'])

    expect(fillHolesAndRemoveSmallMasks(masks, width, height, 1)).toBe(2)
    expect(rows(masks, width)).toEqual(['11111', '11111', '11111', '00022'])
  })

  it('leaves background reached from the box edge through 4-connected pixels', () => {
    const { masks, width, height } = mask(['111', '101', '110'])

    fillHolesAndRemoveSmallMasks(masks, width, height, 0)

    // The gap at the middle touches the box's bottom-right corner only
    // diagonally, so it is a hole.
    expect(rows(masks, width)).toEqual(['111', '111', '110'])
  })
})
