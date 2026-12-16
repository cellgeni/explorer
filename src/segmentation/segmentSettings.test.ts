import { describe, expect, it } from 'vitest'
import {
  formatSegmentSettings,
  manifestSegmentSettings,
  parseSegmentSettings,
  type SegmentSettings,
} from './segmentSettings'

describe('Segment Region link settings', () => {
  it('writes each setting in order and reads them back', () => {
    const settings: SegmentSettings = {
      inputs: [
        { channels: ['DAPI'], merge: 'max' },
        { channels: ['CD20', 'CD3'], merge: 'sum' },
      ],
      level: 1,
      diameter: 30,
      flowThreshold: 0.6,
      cellprobThreshold: -1,
      minSize: 20,
      niter: 300,
      normalisation: { DAPI: { low: 120, high: 3011.5 }, CD3: { low: 0, high: 90 } },
    }
    const link = formatSegmentSettings(settings)

    expect(link).toBe(
      'inputs:DAPI,sum(CD20|CD3);level:1;diameter:30;flow:0.6;cellprob:-1;minsize:20;niter:300;norm:DAPI~120~3011.5,CD3~0~90',
    )
    expect(parseSegmentSettings(link)).toEqual(settings)
  })

  it('writes nothing for no settings', () => {
    expect(formatSegmentSettings({})).toBe('')
    expect(parseSegmentSettings('')).toEqual({})
    expect(parseSegmentSettings(undefined)).toEqual({})
  })

  it('escapes the characters the grammar uses inside a channel name', () => {
    const settings: SegmentSettings = {
      inputs: [{ channels: ['CD3 (T cells); a,b|c', 'H&E@red'], merge: 'max' }],
      normalisation: { 'x~y:z%': { low: 1, high: 2 } },
    }
    const link = formatSegmentSettings(settings)

    expect(link).toBe('inputs:CD3 %28T cells%29%3B a%2Cb%7Cc|H&E@red;norm:x%7Ey:z%25~1~2')
    expect(parseSegmentSettings(link)).toEqual(settings)
  })

  it('writes values without float noise', () => {
    expect(
      formatSegmentSettings({
        normalisation: { DAPI: { low: 0.1 + 0.2, high: 8655.85 } },
      }),
    ).toBe('norm:DAPI~0.3~8655.85')
  })

  it('leaves out what a hand-edited link gets wrong', () => {
    expect(
      parseSegmentSettings(
        'inputs:A,B,C,D;level:-1;diameter:0;flow:-0.1;cellprob:7;minsize:1.5;niter:0;norm:A~1,B~x~2,~1~2;other:1;junk',
      ),
    ).toEqual({
      inputs: [
        { channels: ['A'], merge: 'max' },
        { channels: ['B'], merge: 'max' },
        { channels: ['C'], merge: 'max' },
      ],
    })
    expect(parseSegmentSettings('Level:2; DIAMETER: 17 ;inputs:max(A|B)')).toEqual({
      level: 2,
      diameter: 17,
      inputs: [{ channels: ['A', 'B'], merge: 'max' }],
    })
  })

  // plan 46, D13.
  it('writes the model first, and StarDist’s thresholds', () => {
    const settings: SegmentSettings = {
      model: 'stardist',
      inputs: [{ channels: ['DAPI'], merge: 'max' }],
      probThreshold: 0.6,
      nmsThreshold: 0.4,
    }
    const link = formatSegmentSettings(settings)

    expect(link).toBe('model:stardist;inputs:DAPI;prob:0.6;nms:0.4')
    expect(parseSegmentSettings(link)).toEqual(settings)
    expect(parseSegmentSettings('model:cellpose-sam')).toEqual({ model: 'cellpose-sam' })
    // An unknown model, or thresholds out of range, are left out.
    expect(parseSegmentSettings('model:mesmer;prob:0.05;nms:1')).toEqual({})
    expect(
      manifestSegmentSettings({
        model: 'stardist',
        probThreshold: 0.6,
        nmsThreshold: 0.4,
      }),
    ).toEqual({ model: 'stardist', probThreshold: 0.6, nmsThreshold: 0.4 })
  })

  it('converts a manifest’s settings, merging by maximum unless told', () => {
    expect(
      manifestSegmentSettings({
        inputs: [{ channels: ['DAPI'] }, { channels: ['CD20', 'CD3'], merge: 'sum' }],
        normalisation: { DAPI: [10, 200] },
        cellprobThreshold: -0.5,
      }),
    ).toEqual({
      inputs: [
        { channels: ['DAPI'], merge: 'max' },
        { channels: ['CD20', 'CD3'], merge: 'sum' },
      ],
      normalisation: { DAPI: { low: 10, high: 200 } },
      cellprobThreshold: -0.5,
    })
  })
})
