// Cellpose-SAM in the browser (plan 45): the model, its settings and their
// defaults, which are Cellpose 4's.

// The weights, from their authors' Hugging Face repository at a pinned
// revision, checked against their SHA-256 (plan 45, D2).
export const CELLPOSE_SAM_MODEL = {
  name: 'Cellpose-SAM',
  url: 'https://huggingface.co/jax-image-tools/cellpose-sam-onnx/resolve/9fd9d39358e6dcb2d0d172cffb9509f2f8977e78/cpsam_fp16.onnx',
  sha256: '52fd6881ecf91f81a6f3aa507c9c12309ffb65f794dab8106f560c38cc6bb72f',
  bytes: 616_901_562,
} as const

// The export's neck, before the network's head: its first convolution gives
// values near 400 on real images, and the LayerNorm after it squares them
// past float16's largest value, 65,504, where WebGPU computes in float16. The
// LayerNorm undoes a scale of its input and the convolution has no bias, so
// its weights are scaled by 1/8 once loaded and checked (plan 45, D16).
export const CELLPOSE_SAM_NECK_SCALE = {
  initializer: 'encoder.neck.0.weight',
  dims: [256, 1024, 1, 1],
  factor: 1 / 8,
} as const

// The Cellpose release whose results the preview reproduces, which
// cellpose-js 0.6.0 is checked against; the exported script asks for it.
export const CELLPOSE_PYTHON_VERSION = '4.2.1.1'

// Cellpose-SAM takes up to three inputs (Cellpose 4 uses the first three
// channels it is given; plan 45, D4).
export const CELLPOSE_INPUT_COUNT = 3

// Cellpose's percentiles for normalisation (plan 45, D7).
export const CELLPOSE_LOW_PERCENTILE = 1
export const CELLPOSE_HIGH_PERCENTILE = 99

// How the channels of one input are merged after each is normalised (plan
// 45, D5).
export type InputMerge = 'max' | 'sum'

export interface CellposeInputSpec {
  // Channel IDs (`ImagePyramidChannelInfo.id`), or for an RGB image
  // `<id>:0`, `<id>:1`, `<id>:2` for its red, green and blue.
  readonly channels: readonly string[]
  readonly merge: InputMerge
}

// One channel's normalisation: (x - low) / (high - low), as Cellpose's
// normalize99, or 0 everywhere when high - low is 0.001 or less.
export interface ChannelNormalisation {
  readonly low: number
  readonly high: number
}

// What the network sees: changing any of these reruns it (plan 45, D11).
export interface CellposeNetworkSettings {
  readonly inputs: readonly CellposeInputSpec[]
  readonly normalisation: Readonly<Record<string, ChannelNormalisation>>
  // Cell diameter in pixels of the level read; null runs the network at the
  // image's own scale, as Cellpose 4 does without a diameter.
  readonly diameter: number | null
}

// What only the masks depend on: changing these recomputes the masks from
// the kept network output (plan 45, D11).
export interface CellposeMaskSettings {
  readonly flowThreshold: number
  readonly cellprobThreshold: number
  readonly minSize: number
  // Euler iterations; null for Cellpose's default, 200 / the diameter's
  // rescale.
  readonly niter: number | null
}

export const DEFAULT_CELLPOSE_MASK_SETTINGS: CellposeMaskSettings = {
  flowThreshold: 0.4,
  cellprobThreshold: 0,
  minSize: 15,
  niter: null,
}

// Cellpose resizes the image so that cells are 30 pixels across.
export const CELLPOSE_DIAMETER_BASIS = 30

// Masks larger than this share of the region are dropped, as Cellpose's
// `max_size_fraction` default.
export const CELLPOSE_MAX_SIZE_FRACTION = 0.4

// Region size at the level read: `Run` asks above the first and refuses
// above the second (plan 45, D8).
export const REGION_ASK_PIXELS = 2048 * 2048
export const REGION_MAX_PIXELS = 4096 * 4096
