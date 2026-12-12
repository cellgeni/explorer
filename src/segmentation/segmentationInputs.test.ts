import { describe, expect, it } from 'vitest'
import {
  channelNormalisation,
  inputChannels,
  interleaveInputs,
  mergeInput,
  normaliseChannel,
  sortedPercentile,
} from './segmentationInputs'

describe('sortedPercentile', () => {
  it('interpolates linearly, as np.percentile', () => {
    const sorted = [0, 10, 20, 30, 40]

    expect(sortedPercentile(sorted, 0)).toBe(0)
    expect(sortedPercentile(sorted, 50)).toBe(20)
    // position 0.99 * 4 = 3.96
    expect(sortedPercentile(sorted, 99)).toBeCloseTo(39.6)
    expect(sortedPercentile([], 50)).toBeNaN()
  })
})

describe('channelNormalisation', () => {
  it('takes the percentiles of the finite samples', () => {
    const samples = Float32Array.from([
      Number.NaN,
      4,
      0,
      2,
      Number.POSITIVE_INFINITY,
      1,
      3,
    ])

    expect(channelNormalisation(samples, 0, 100)).toEqual({ low: 0, high: 4 })
    expect(channelNormalisation(samples, 25, 75)).toEqual({ low: 1, high: 3 })
  })

  it('gives null without a finite sample', () => {
    expect(channelNormalisation(Float32Array.from([Number.NaN]), 1, 99)).toBeNull()
  })
})

describe('normaliseChannel', () => {
  it("maps low to 0 and high to 1 in float32, as Cellpose's normalize99", () => {
    const normalised = normaliseChannel(Uint16Array.from([100, 300, 500]), {
      low: 100,
      high: 300,
    })

    expect([...normalised]).toEqual([0, 1, 2])
  })

  it('gives zeros for a range of 0.001 or less', () => {
    expect([...normaliseChannel([5, 6], { low: 5, high: 5.0005 })]).toEqual([0, 0])
  })

  it('rounds each step to float32', () => {
    const [value] = normaliseChannel([0.1], { low: 0.05, high: 0.35 })
    const expected = Math.fround(
      Math.fround(Math.fround(0.1) - Math.fround(0.05)) / Math.fround(0.3),
    )

    expect(value).toBe(expected)
  })
})

describe('mergeInput', () => {
  const values = new Map([
    ['a', Float32Array.from([0, 10, 20])],
    ['b', Float32Array.from([20, 10, 0])],
  ])
  const normalisation = { a: { low: 0, high: 20 }, b: { low: 0, high: 10 } }

  it('normalises each channel, then takes the maximum', () => {
    expect([
      ...mergeInput({ channels: ['a', 'b'], merge: 'max' }, values, normalisation, 3),
    ]).toEqual([2, 1, 1])
  })

  it('normalises each channel, then sums', () => {
    expect([
      ...mergeInput({ channels: ['a', 'b'], merge: 'sum' }, values, normalisation, 3),
    ]).toEqual([2, 1.5, 1])
  })

  it('says which channel has no pixels', () => {
    expect(() =>
      mergeInput({ channels: ['c'], merge: 'max' }, values, normalisation, 3),
    ).toThrow('No pixels or normalisation for channel c.')
  })
})

describe('interleaveInputs', () => {
  it('interleaves three to a pixel, padding missing inputs with 0', () => {
    const output = interleaveInputs(
      [Float32Array.from([1, 2]), Float32Array.from([3, 4])],
      2,
    )

    expect([...output]).toEqual([1, 3, 0, 2, 4, 0])
  })

  it('refuses more than three inputs', () => {
    const input = new Float32Array(1)

    expect(() => interleaveInputs([input, input, input, input], 1)).toThrow('at most 3')
  })
})

describe('inputChannels', () => {
  it('lists each channel once, in the order first named', () => {
    expect(
      inputChannels([
        { channels: ['b', 'a'], merge: 'max' },
        { channels: ['a', 'c'], merge: 'sum' },
      ]),
    ).toEqual(['b', 'a', 'c'])
  })
})
