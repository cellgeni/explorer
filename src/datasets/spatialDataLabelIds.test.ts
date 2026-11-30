import { describe, expect, it } from 'vitest'
import { labelIdAt, packLabelIds } from './spatialDataLabelIds'

describe('packLabelIds', () => {
  it('numbers the distinct labels by first appearance and leaves background at 0', () => {
    // 4 x 2: 7 7 0 9 / 7 0 9 9
    const ids = packLabelIds([7, 7, 0, 9, 7, 0, 9, 9], 4, 2)

    expect(Array.from(ids.labels)).toEqual([7, 9])
    expect(Array.from(ids.slots)).toEqual([1, 1, 0, 2, 1, 0, 2, 2])
    expect(ids.slots).toBeInstanceOf(Uint16Array)
    expect(
      [
        [0, 0],
        [2, 0],
        [3, 0],
        [0, 1],
        [3, 1],
      ].map(([x, y]) => labelIdAt(ids, x ?? 0, y ?? 0)),
    ).toEqual([7, 0, 9, 7, 9])
  })

  it('keeps ids above 2^32 exactly', () => {
    const big = 2 ** 40 + 5
    const ids = packLabelIds([big, 0, 3], 3, 1)

    expect(Array.from(ids.labels)).toEqual([big, 3])
    expect(labelIdAt(ids, 0, 0)).toBe(big)
  })

  it('widens its slots past 65,535 labels in one window', () => {
    const count = 70_000
    const window = Float64Array.from({ length: count }, (_value, index) => index + 1)
    const ids = packLabelIds(window, count, 1)

    expect(ids.slots).toBeInstanceOf(Uint32Array)
    expect(ids.labels).toHaveLength(count)
    expect(labelIdAt(ids, 0, 0)).toBe(1)
    expect(labelIdAt(ids, 65_535, 0)).toBe(65_536)
    expect(labelIdAt(ids, count - 1, 0)).toBe(count)
  })

  it('packs an empty window', () => {
    const ids = packLabelIds([0, 0, 0, 0], 2, 2)

    expect(ids.labels).toHaveLength(0)
    expect(Array.from(ids.slots)).toEqual([0, 0, 0, 0])
  })
})
