import { describe, expect, it } from 'vitest'
import { ADDED_VOLUME_PARAMETERS, VolumeLayer } from './volumeLayer'

const PROPS = {
  id: 'volume',
  channels: [],
  extent: [1, 1, 1],
  renderMode: 'mip',
  density: 0.5,
} as const

describe('VolumeLayer', () => {
  it('writes no depth and shows the box from its back faces, as the layer prop deck.gl applies', () => {
    const layer = new VolumeLayer(PROPS)

    // deck.gl sets the layer's `parameters` on its models before each draw,
    // replacing those a model was made with. With depth written, the cells
    // and transcripts drawn after the volume fail the depth test against the
    // box's own faces and never show.
    expect(layer.props.parameters).toEqual({
      cullMode: 'back',
      depthWriteEnabled: false,
      depthCompare: 'always',
    })
  })

  it('keeps writing no depth when several volumes are added to each other', () => {
    const layer = new VolumeLayer({ ...PROPS, parameters: ADDED_VOLUME_PARAMETERS })

    // A `parameters` prop replaces the default, so the additive blending
    // repeats the depth and culling settings.
    expect(layer.props.parameters).toMatchObject({
      cullMode: 'back',
      depthWriteEnabled: false,
      depthCompare: 'always',
      blend: true,
      blendColorOperation: 'add',
      blendColorSrcFactor: 'one',
      blendColorDstFactor: 'one',
    })
  })
})
