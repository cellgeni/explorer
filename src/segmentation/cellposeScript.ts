import { CELLPOSE_PYTHON_VERSION, type CellposeMaskSettings } from './cellposeSettings'
import {
  exportImageJson,
  py,
  readerPackage,
  scriptBuildInputs,
  scriptImageConstants,
  type SegmentExportImage,
} from './segmentScript'

export type {
  ScriptImageReader,
  SegmentExportChannel,
  SegmentExportImage,
} from './segmentScript'

// The preview's settings for segmenting the whole image outside the browser
// (plan 45, D13): a settings JSON and a Python script that reads the image at
// the same level and plane, builds the same inputs with the same fixed
// normalisation, and calls Cellpose 4 with normalisation off.

export interface CellposeExport extends SegmentExportImage {
  readonly diameter: number | null
  readonly masks: CellposeMaskSettings
}

export function cellposeSettingsJson(settings: CellposeExport): string {
  return `${JSON.stringify(
    {
      cellpose: CELLPOSE_PYTHON_VERSION,
      model: 'cpsam',
      ...exportImageJson(settings),
      diameter: settings.diameter,
      flow_threshold: settings.masks.flowThreshold,
      cellprob_threshold: settings.masks.cellprobThreshold,
      min_size: settings.masks.minSize,
      niter: settings.masks.niter,
    },
    null,
    2,
  )}\n`
}

export function cellposePythonScript(settings: CellposeExport): string {
  return `# Cellpose-SAM settings found in Spatial Omics Explorer for
#   ${settings.imageUrl}
# (${settings.imageFormat}). Segments the whole image at LEVEL with the
# preview's inputs, fixed normalisation and thresholds:
#   pip install "cellpose==${CELLPOSE_PYTHON_VERSION}"${readerPackage(settings.reader)}
# For an image too large to segment at once, see Cellpose's
# distributed_segmentation (cellpose.contrib).
import numpy as np
from cellpose import models

${scriptImageConstants(
  settings,
  `SETTINGS = dict(
    diameter=${py(settings.diameter)},
    flow_threshold=${py(settings.masks.flowThreshold)},
    cellprob_threshold=${py(settings.masks.cellprobThreshold)},
    min_size=${py(settings.masks.minSize)},
    niter=${py(settings.masks.niter)},
)`,
)}


${scriptBuildInputs("Cellpose's normalize99 with fixed values, in float32.")}


def build_image():
    inputs = build_inputs()
    while len(inputs) < 3:
        inputs.append(np.zeros_like(inputs[0]))
    return np.stack(inputs, axis=-1)


if __name__ == "__main__":
    image = build_image()
    # The original Cellpose-SAM, the one the preview ran: Cellpose 4.2's
    # default is its successor, cpsam_v2.
    model = models.CellposeModel(gpu=True, pretrained_model="cpsam")
    masks, flows, styles = model.eval(image, channel_axis=-1, normalize=False, **SETTINGS)
    np.save("cellpose_masks.npy", masks)
    print(f"{int(masks.max())} cells; masks saved to cellpose_masks.npy")
`
}
