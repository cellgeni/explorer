import { describe, expect, it } from 'vitest'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import { DEFAULT_CELLPOSE_MASK_SETTINGS } from '../../segmentation/cellposeSettings'
import { DEFAULT_STARDIST_MASK_SETTINGS } from '../../segmentation/stardistSettings'
import {
  formatSegmentSettings,
  parseSegmentSettings,
} from '../../segmentation/segmentSettings'
import {
  resolveSegmentChannel,
  resolveSegmentSettings,
  segmentChannelSelector,
  segmentSettingsForLink,
} from './segmentLinkModel'
import { segmentChannelOptions } from './segmentRegionModel'

function channel(
  id: string,
  name: string,
  index: number,
  samplesPerPixel = 1,
): MorphologyImageChannel {
  return {
    info: {
      id,
      index,
      name,
      color: [255, 255, 255],
      contrast: { min: 0, max: 255 },
      samplesPerPixel,
    },
    loader: {} as ImagePyramidLoader,
  } as MorphologyImageChannel
}

const MULTIPLEX = segmentChannelOptions([
  channel('Channel:0', 'DAPI', 0),
  channel('Channel:1', 'CD20', 1),
  channel('Channel:2', 'CD3', 2),
  channel('Channel:3', 'Ki67', 3),
  channel('Channel:4', 'Ki67', 4),
  channel('Channel:5', '', 5),
])
const RGB = segmentChannelOptions([channel('Channel:0', 'H&E', 0, 3)])

describe('Segment Region channels in a link', () => {
  it('names a channel by its name, or its ID when the name repeats or is blank', () => {
    expect(MULTIPLEX.map((option) => segmentChannelSelector(option, MULTIPLEX))).toEqual([
      'DAPI',
      'CD20',
      'CD3',
      'Channel:3',
      'Channel:4',
      'Channel:5',
    ])
    expect(RGB.map((option) => segmentChannelSelector(option, RGB))).toEqual([
      'H&E@red',
      'H&E@green',
      'H&E@blue',
    ])
  })

  it('uses the ID when the name is another channel’s ID', () => {
    const options = segmentChannelOptions([
      channel('A', 'B', 0),
      channel('B', 'Nuclei', 1),
    ])

    expect(segmentChannelSelector(options[0]!, options)).toBe('A')
  })

  it('finds a channel by ID, else by name in any case', () => {
    expect(resolveSegmentChannel('dapi', MULTIPLEX)).toBe('Channel:0')
    expect(resolveSegmentChannel('Channel:4', MULTIPLEX)).toBe('Channel:4')
    expect(resolveSegmentChannel('CD8', MULTIPLEX)).toBeNull()
    expect(resolveSegmentChannel('h&e@Green', RGB)).toBe('Channel:0:1')
    // An RGB channel is named with its sample.
    expect(resolveSegmentChannel('H&E', RGB)).toBeNull()
    expect(resolveSegmentChannel('DAPI@red', MULTIPLEX)).toBeNull()
  })
})

describe('Segment Region settings from a link', () => {
  it('fills the group, saying what the image does not have', () => {
    const resolved = resolveSegmentSettings(
      parseSegmentSettings(
        'inputs:dapi,sum(CD20|CD8|CD3),CD8;level:4;diameter:25;flow:0.6;norm:DAPI~10~200,CD8~0~5',
      ),
      MULTIPLEX,
      3,
    )

    expect(resolved).toEqual({
      model: 'cellpose-sam',
      inputs: [
        { channels: ['Channel:0'], merge: 'max' },
        { channels: ['Channel:1', 'Channel:2'], merge: 'sum' },
      ],
      level: 0,
      diameter: 25,
      normalisation: { 'Channel:0': { low: 10, high: 200 } },
      masks: { ...DEFAULT_CELLPOSE_MASK_SETTINGS, flowThreshold: 0.6 },
      stardist: DEFAULT_STARDIST_MASK_SETTINGS,
      missing: ['CD8', 'level 4'],
    })
  })

  it('keeps the inputs the group starts from when none match', () => {
    expect(resolveSegmentSettings({}, MULTIPLEX, 1)).toEqual({
      model: 'cellpose-sam',
      inputs: null,
      level: 0,
      diameter: null,
      normalisation: {},
      masks: DEFAULT_CELLPOSE_MASK_SETTINGS,
      stardist: DEFAULT_STARDIST_MASK_SETTINGS,
      missing: [],
    })
    expect(
      resolveSegmentSettings(parseSegmentSettings('inputs:CD8'), MULTIPLEX, 1).inputs,
    ).toBeNull()
  })

  it('writes what differs from where the group starts, and reads it back', () => {
    const settings = segmentSettingsForLink(
      {
        model: 'cellpose-sam',
        chosenInputs: [
          { channels: ['Channel:0'], merge: 'max' },
          { channels: ['Channel:1', 'Channel:4'], merge: 'sum' },
        ],
        level: 1,
        diameter: null,
        normalisation: {
          'Channel:0': { low: 10, high: 200 },
          'Channel:4': { low: 0, high: 7.5 },
        },
        masks: { ...DEFAULT_CELLPOSE_MASK_SETTINGS, minSize: 30, niter: 400 },
        // Another model's thresholds stay out of the link.
        stardist: { probThreshold: 0.6, nmsThreshold: 0.4 },
      },
      MULTIPLEX,
    )
    const link = formatSegmentSettings(settings)

    expect(link).toBe(
      'inputs:DAPI,sum(CD20|Channel:4);level:1;minsize:30;niter:400;norm:DAPI~10~200,Channel:4~0~7.5',
    )
    expect(resolveSegmentSettings(parseSegmentSettings(link), MULTIPLEX, 2)).toEqual({
      model: 'cellpose-sam',
      inputs: [
        { channels: ['Channel:0'], merge: 'max' },
        { channels: ['Channel:1', 'Channel:4'], merge: 'sum' },
      ],
      level: 1,
      diameter: null,
      normalisation: {
        'Channel:0': { low: 10, high: 200 },
        'Channel:4': { low: 0, high: 7.5 },
      },
      masks: { ...DEFAULT_CELLPOSE_MASK_SETTINGS, minSize: 30, niter: 400 },
      stardist: DEFAULT_STARDIST_MASK_SETTINGS,
      missing: [],
    })
  })

  // plan 46, D13.
  it("names StarDist with its thresholds and one input, and not Cellpose-SAM's", () => {
    const settings = segmentSettingsForLink(
      {
        model: 'stardist',
        chosenInputs: [{ channels: ['Channel:0', 'Channel:2'], merge: 'max' }],
        level: 0,
        diameter: 30,
        normalisation: { 'Channel:0': { low: 10, high: 200 } },
        masks: { ...DEFAULT_CELLPOSE_MASK_SETTINGS, flowThreshold: 0.8 },
        stardist: { ...DEFAULT_STARDIST_MASK_SETTINGS, probThreshold: 0.6 },
      },
      MULTIPLEX,
    )
    const link = formatSegmentSettings(settings)

    expect(link).toBe('model:stardist;inputs:DAPI|CD3;prob:0.6;norm:DAPI~10~200')
    expect(resolveSegmentSettings(parseSegmentSettings(link), MULTIPLEX, 1)).toEqual({
      model: 'stardist',
      inputs: [{ channels: ['Channel:0', 'Channel:2'], merge: 'max' }],
      level: 0,
      diameter: null,
      normalisation: { 'Channel:0': { low: 10, high: 200 } },
      masks: DEFAULT_CELLPOSE_MASK_SETTINGS,
      stardist: { ...DEFAULT_STARDIST_MASK_SETTINGS, probThreshold: 0.6 },
      missing: [],
    })
  })

  it("keeps only StarDist's one input from a link that names more", () => {
    expect(
      resolveSegmentSettings(
        parseSegmentSettings('model:stardist;inputs:DAPI,CD3'),
        MULTIPLEX,
        1,
      ).inputs,
    ).toEqual([{ channels: ['Channel:0'], merge: 'max' }])
  })

  it('writes nothing at the group’s defaults', () => {
    expect(
      formatSegmentSettings(
        segmentSettingsForLink(
          {
            model: 'cellpose-sam',
            chosenInputs: null,
            level: 0,
            diameter: null,
            normalisation: {},
            masks: DEFAULT_CELLPOSE_MASK_SETTINGS,
            stardist: DEFAULT_STARDIST_MASK_SETTINGS,
          },
          MULTIPLEX,
        ),
      ),
    ).toBe('')
  })

  it('writes only the model at StarDist’s defaults', () => {
    expect(
      formatSegmentSettings(
        segmentSettingsForLink(
          {
            model: 'stardist',
            chosenInputs: null,
            level: 0,
            diameter: null,
            normalisation: {},
            masks: DEFAULT_CELLPOSE_MASK_SETTINGS,
            stardist: DEFAULT_STARDIST_MASK_SETTINGS,
          },
          MULTIPLEX,
        ),
      ),
    ).toBe('model:stardist')
  })
})
