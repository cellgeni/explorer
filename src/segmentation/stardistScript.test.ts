import { describe, expect, it } from 'vitest'
import {
  stardistPythonScript,
  stardistSettingsJson,
  type StardistExport,
} from './stardistScript'
import {
  DEFAULT_STARDIST_MASK_SETTINGS,
  STARDIST_PYTHON_VERSION,
} from './stardistSettings'

// StarDist's export (plan 46, D11): the image read and normalised as the
// Cellpose-SAM script does, then StarDist's predict_instances.

const EXPORT: StardistExport = {
  imageUrl: 'https://example.test/tonsil.ome.zarr',
  imageFormat: 'OME-Zarr',
  reader: 'zarr',
  level: 0,
  plane: { t: 2 },
  region: { x0: 100, y0: 200, x1: 1124, y1: 1700 },
  inputs: [
    {
      merge: 'sum',
      channels: [
        { key: 'ch:0', name: 'DNA1', index: 0, sample: null },
        { key: 'ch:1', name: 'DNA2', index: 1, sample: null },
      ],
    },
  ],
  normalisation: {
    'ch:0': { low: 1.5, high: 40 },
    'ch:1': { low: 2, high: 38.25 },
  },
  masks: { ...DEFAULT_STARDIST_MASK_SETTINGS, nmsThreshold: 0.4 },
  otherFiles: [],
}

describe('stardistPythonScript', () => {
  const script = stardistPythonScript(EXPORT)

  it('pins the StarDist release the preview reproduces, with TensorFlow', () => {
    expect(script).toContain(
      `pip install "stardist==${STARDIST_PYTHON_VERSION}" tensorflow zarr`,
    )
  })

  it('reads the image, level, plane and region as the Cellpose-SAM script does', () => {
    expect(script).toContain('IMAGE = "https://example.test/tonsil.ome.zarr"')
    expect(script).toContain('LEVEL = 0\n')
    expect(script).toContain('PLANE = {"t": 2}\n')
    expect(script).toContain('REGION = (200, 1700, 100, 1124)\n')
    expect(script).toContain('root = zarr.open_group(IMAGE, mode="r")')
  })

  it('builds the one input with fixed normalisation', () => {
    expect(script).toContain(
      '    {"merge": "sum", "channels": [{"name": "DNA1", "index": 0, "sample": None}, {"name": "DNA2", "index": 1, "sample": None}]},',
    )
    expect(script).toContain('    (0, None): (1.5, 40),')
    expect(script).toContain('    (1, None): (2, 38.25),')
    expect(script).toContain("csbdeep's normalize_mi_ma with fixed values")
    expect(script).toContain('    return build_inputs()[0]')
  })

  it("runs the pretrained model with the thresholds and the preview's tiles", () => {
    expect(script).toContain('prob_thresh=0.479071463157368,')
    expect(script).toContain('nms_thresh=0.4,')
    expect(script).toContain('TILE_PIXELS = 1024\n')
    expect(script).toContain(
      'n_tiles = tuple(max(1, math.ceil(size / TILE_PIXELS)) for size in image.shape)',
    )
    expect(script).toContain('model = StarDist2D.from_pretrained("2D_versatile_fluo")')
    expect(script).toContain(
      'masks, details = model.predict_instances(image, n_tiles=n_tiles, **SETTINGS)',
    )
    expect(script).toContain('np.save("stardist_masks.npy", masks)')
  })
})

describe('stardistSettingsJson', () => {
  it('gives the model, image, inputs and thresholds', () => {
    expect(JSON.parse(stardistSettingsJson(EXPORT))).toEqual({
      stardist: STARDIST_PYTHON_VERSION,
      model: '2D_versatile_fluo',
      image: {
        url: 'https://example.test/tonsil.ome.zarr',
        format: 'OME-Zarr',
        level: 0,
        plane: { t: 2 },
        region: { x0: 100, y0: 200, x1: 1124, y1: 1700 },
      },
      inputs: [
        {
          merge: 'sum',
          channels: [
            {
              name: 'DNA1',
              index: 0,
              sample: null,
              normalisation: { low: 1.5, high: 40 },
            },
            {
              name: 'DNA2',
              index: 1,
              sample: null,
              normalisation: { low: 2, high: 38.25 },
            },
          ],
        },
      ],
      prob_thresh: 0.479071463157368,
      nms_thresh: 0.4,
      tile_pixels: 1024,
    })
  })
})
