// StarDist in the browser (plan 46): the model, its settings and their
// defaults, which are StarDist's.

// Neurodesk's ONNX conversion of StarDist's `2D_versatile_fluo` (stardist-models
// v0.1, BSD-3), at a pinned revision, checked against its SHA-256 (plan 46,
// D2). The shape constants are the model's config, as Neurodesk's
// model.manifest.json lists them.
export const STARDIST_MODEL = {
  name: 'StarDist',
  pretrained: '2D_versatile_fluo',
  url: 'https://huggingface.co/datasets/neurodeskorg/webapps/resolve/2cc5042a0fad34811857bbdf89b1172bda338af4/stardist/models/stardist-2d-versatile-fluo.onnx',
  sha256: 'cc5cb72c2b47ebdf55296fdb03cca87a512f458ee1defb0169cfe2506de5f0d3',
  bytes: 5_715_335,
  input: 'input',
  nRays: 32,
  // The network's output is one value per grid × grid pixels.
  grid: 2,
  // Inputs are padded to a multiple of this.
  divBy: 16,
  tileOverlap: 94,
} as const

// The StarDist release whose results the preview reproduces; the exported
// script asks for it.
export const STARDIST_PYTHON_VERSION = '0.9.1'

// StarDist takes one channel (plan 46, D6).
export const STARDIST_INPUT_COUNT = 1

// csbdeep's normalize as StarDist's examples call it (plan 46, D6).
export const STARDIST_LOW_PERCENTILE = 1
export const STARDIST_HIGH_PERCENTILE = 99.8

// Pixels per tile side before another tile is added (plan 46, D8).
export const STARDIST_TILE_PIXELS = 1024

export interface StardistMaskSettings {
  // Candidates whose probability is above this are kept.
  readonly probThreshold: number
  // A polygon overlapping a more probable one by more than this share of
  // the smaller's area is suppressed.
  readonly nmsThreshold: number
}

// The thresholds StarDist optimised for 2D_versatile_fluo.
export const DEFAULT_STARDIST_MASK_SETTINGS: StardistMaskSettings = {
  probThreshold: 0.479071463157368,
  nmsThreshold: 0.3,
}

// The worker keeps candidates above this probability, the lowest threshold
// the group takes (plan 46, D7).
export const STARDIST_CANDIDATE_FLOOR = 0.1
export const STARDIST_MAX_THRESHOLD = 0.99
export const STARDIST_MIN_NMS_THRESHOLD = 0.01
