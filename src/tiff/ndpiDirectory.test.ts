import { describe, expect, it } from 'vitest'
import { combineNdpiMcuStarts } from './ndpiDirectory'

describe('combineNdpiMcuStarts (plan 19)', () => {
  // As on Zenodo's Dguok slide, whose level 0 JPEG is 924,290 bytes past
  // 4 GiB: its last restart intervals start past it.
  it('adds each upper half to its offset', () => {
    expect(
      Array.from(combineNdpiMcuStarts([1_000, 4_294_967_000, 200], [0, 0, 1])),
    ).toEqual([1_000, 4_294_967_000, 2 ** 32 + 200])
  })

  it('keeps the offsets of a level with no upper halves', () => {
    const low = Uint32Array.of(10, 20)

    expect(combineNdpiMcuStarts(low, undefined)).toBe(low)
  })

  it('refuses upper halves that are not one per offset', () => {
    expect(() => combineNdpiMcuStarts([1, 2, 3], [0])).toThrow(
      'lists 3 restart intervals but 1 upper halves',
    )
  })
})
