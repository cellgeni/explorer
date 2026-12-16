import {
  exportImageJson,
  py,
  readerPackage,
  scriptBuildInputs,
  scriptImageConstants,
  type SegmentExportImage,
} from './segmentScript'
import {
  STARDIST_MODEL,
  STARDIST_PYTHON_VERSION,
  STARDIST_TILE_PIXELS,
  type StardistMaskSettings,
} from './stardistSettings'

// StarDist's settings for segmenting the whole image outside the browser
// (plan 46, D11): the image and its input read and normalised as the
// Cellpose-SAM script does (plan 45, D13), then StarDist's pretrained
// 2D_versatile_fluo with normalisation off, the preview's thresholds, and
// tiles cut by the preview's rule (plan 46, D8).

export interface StardistExport extends SegmentExportImage {
  readonly masks: StardistMaskSettings
}

export function stardistSettingsJson(settings: StardistExport): string {
  return `${JSON.stringify(
    {
      stardist: STARDIST_PYTHON_VERSION,
      model: STARDIST_MODEL.pretrained,
      ...exportImageJson(settings),
      prob_thresh: settings.masks.probThreshold,
      nms_thresh: settings.masks.nmsThreshold,
      tile_pixels: STARDIST_TILE_PIXELS,
    },
    null,
    2,
  )}\n`
}

export function stardistPythonScript(settings: StardistExport): string {
  return `# StarDist settings found in Spatial Omics Explorer for
#   ${settings.imageUrl}
# (${settings.imageFormat}). Segments the whole image at LEVEL with the
# preview's input, fixed normalisation and thresholds:
#   pip install "stardist==${STARDIST_PYTHON_VERSION}" tensorflow${readerPackage(settings.reader)}
# For an image too large to segment at once, see StarDist's
# predict_instances_big.
import math

import numpy as np
from stardist.models import StarDist2D

${scriptImageConstants(
  settings,
  `SETTINGS = dict(
    prob_thresh=${py(settings.masks.probThreshold)},
    nms_thresh=${py(settings.masks.nmsThreshold)},
)
# One tile per TILE_PIXELS each way, as the preview cut its region.
TILE_PIXELS = ${py(STARDIST_TILE_PIXELS)}`,
)}


${scriptBuildInputs("csbdeep's normalize_mi_ma with fixed values, in float32.")}


def build_image():
    return build_inputs()[0]


if __name__ == "__main__":
    image = build_image()
    n_tiles = tuple(max(1, math.ceil(size / TILE_PIXELS)) for size in image.shape)
    model = StarDist2D.from_pretrained(${py(STARDIST_MODEL.pretrained)})
    masks, details = model.predict_instances(image, n_tiles=n_tiles, **SETTINGS)
    np.save("stardist_masks.npy", masks)
    print(f"{int(masks.max())} nuclei; masks saved to stardist_masks.npy")
`
}
