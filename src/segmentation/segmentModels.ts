import {
  CELLPOSE_HIGH_PERCENTILE,
  CELLPOSE_INPUT_COUNT,
  CELLPOSE_LOW_PERCENTILE,
  CELLPOSE_SAM_MODEL,
  type CellposeMaskSettings,
  type ChannelNormalisation,
  type InputMerge,
} from './cellposeSettings'
import {
  STARDIST_HIGH_PERCENTILE,
  STARDIST_INPUT_COUNT,
  STARDIST_LOW_PERCENTILE,
  STARDIST_MODEL,
  type StardistMaskSettings,
} from './stardistSettings'

// The models Segment Region runs (plan 45; plan 46, D1): what the group,
// the link and the worker need to tell them apart.

export type SegmentModelId = 'cellpose-sam' | 'stardist'

export const SEGMENT_MODEL_IDS: readonly SegmentModelId[] = ['cellpose-sam', 'stardist']

export const DEFAULT_SEGMENT_MODEL: SegmentModelId = 'cellpose-sam'

export interface SegmentModelInfo {
  readonly id: SegmentModelId
  readonly name: string
  // What it finds, for the group's choice.
  readonly label: string
  // The Python package the exported script runs.
  readonly pythonPackage: string
  readonly inputCount: number
  // The percentiles each channel is normalised by, over the whole image.
  readonly lowPercentile: number
  readonly highPercentile: number
  readonly bytes: number
}

export const SEGMENT_MODELS: Readonly<Record<SegmentModelId, SegmentModelInfo>> = {
  'cellpose-sam': {
    id: 'cellpose-sam',
    name: CELLPOSE_SAM_MODEL.name,
    label: `${CELLPOSE_SAM_MODEL.name} · cells`,
    pythonPackage: 'Cellpose',
    inputCount: CELLPOSE_INPUT_COUNT,
    lowPercentile: CELLPOSE_LOW_PERCENTILE,
    highPercentile: CELLPOSE_HIGH_PERCENTILE,
    bytes: CELLPOSE_SAM_MODEL.bytes,
  },
  stardist: {
    id: 'stardist',
    name: STARDIST_MODEL.name,
    label: `${STARDIST_MODEL.name} · fluorescent nuclei`,
    pythonPackage: 'StarDist',
    inputCount: STARDIST_INPUT_COUNT,
    lowPercentile: STARDIST_LOW_PERCENTILE,
    highPercentile: STARDIST_HIGH_PERCENTILE,
    bytes: STARDIST_MODEL.bytes,
  },
}

export function isSegmentModelId(value: string): value is SegmentModelId {
  return (SEGMENT_MODEL_IDS as readonly string[]).includes(value)
}

export interface SegmentInputSpec {
  // Channel IDs (`ImagePyramidChannelInfo.id`), or for an RGB image
  // `<id>:0`, `<id>:1`, `<id>:2` for its red, green and blue.
  readonly channels: readonly string[]
  readonly merge: InputMerge
}

// What the network sees: changing any of these reruns it (plan 45, D11;
// plan 46, D7).
export interface SegmentNetworkSettings {
  readonly model: SegmentModelId
  readonly inputs: readonly SegmentInputSpec[]
  readonly normalisation: Readonly<Record<string, ChannelNormalisation>>
  // Cellpose-SAM's cell diameter in pixels of the level read; null runs the
  // network at the image's own scale, as Cellpose 4 does without one, and
  // always for StarDist.
  readonly diameter: number | null
}

// What only the masks depend on, for the model that ran.
export type SegmentMaskSettings =
  | ({ readonly model: 'cellpose-sam' } & CellposeMaskSettings)
  | ({ readonly model: 'stardist' } & StardistMaskSettings)
