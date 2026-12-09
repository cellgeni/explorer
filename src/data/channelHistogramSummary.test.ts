import { describe, expect, it } from 'vitest'
import { channelHistogramSummary } from './channelHistogramSummary'

describe('channelHistogramSummary', () => {
  it('names the range, the samples and the fullest bin (ISS-127)', () => {
    expect(
      channelHistogramSummary({
        bins: [1, 5, 2, 0],
        maxCount: 5,
        min: 0,
        max: 400,
        sampleCount: 8,
      }),
    ).toBe('from 0 to 400, 8 samples; most from 100 to 200')
    expect(
      channelHistogramSummary({
        bins: [0, 0],
        maxCount: 0,
        min: 0,
        max: 1,
        sampleCount: 0,
      }),
    ).toBe('from 0 to 1, 0 samples')
  })
})
