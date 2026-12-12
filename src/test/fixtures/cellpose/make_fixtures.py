"""Write the mask-step parity fixtures for Segment Region (plan 45, 45-A).

Python Cellpose 4.2.1.1 turns flows and cell probability into masks:
dynamics, flow error check, hole filling and small-mask removal. The app
does the same in TypeScript (`src/segmentation/cellposeMasks.ts` and
cellpose-js's `computeMasks`), and its tests check the result against these
files, which come from Cellpose's own steps. No model is run: the flows are
made from a drawn label image, as Cellpose makes its training targets, with
noise and three faults added:

- cell 2's flows are turned 90 degrees, so its flow error is over 0.4;
- cell 4 has a patch of low cell probability inside, a hole to fill;
- cell 6 has 9 pixels, too few to give a mask.

Files (C order, little-endian):
- flows.f32: dy, dx and cell probability planes, float32, 3 x 72 x 96.
- masks.u16: Cellpose's masks, uint16, 72 x 96.
- settings.json: the shape and the settings the masks were made with.

Usage (from the repository root):
    uv run --project scripts/cellpose-fidelity \\
        python src/test/fixtures/cellpose/make_fixtures.py
"""

import json
from pathlib import Path

import numpy as np
import torch
from cellpose import dynamics

HEIGHT, WIDTH = 72, 96
SETTINGS = {
    "niter": 200,
    "cellprob_threshold": 0.0,
    "flow_threshold": 0.4,
    "min_size": 15,
    "max_size_fraction": 0.4,
}


def labels():
    """Six cells: ellipses, two touching, and one small square."""
    y, x = np.mgrid[0:HEIGHT, 0:WIDTH]
    image = np.zeros((HEIGHT, WIDTH), np.uint16)
    cells = [
        (18, 20, 11, 14),
        (20, 47, 10, 9),
        (24, 72, 9, 12),
        (50, 26, 14, 16),
        (50, 54, 12, 10),
    ]
    for label, (cy, cx, ry, rx) in enumerate(cells, start=1):
        image[((y - cy) / ry) ** 2 + ((x - cx) / rx) ** 2 <= 1] = label
    image[56:59, 80:83] = 6
    return image


def main():
    out = Path(__file__).parent
    rng = np.random.default_rng(45)
    masks = labels()
    device = torch.device("cpu")
    flows, _slices = dynamics.masks_to_flows_gpu(masks.astype(np.int64), device=device)
    flows = (5 * flows).astype(np.float32)
    flows += rng.normal(0, 0.3, flows.shape).astype(np.float32)
    turned = masks == 2
    flows[0][turned], flows[1][turned] = flows[1][turned], -flows[0][turned]
    cellprob = np.where(masks > 0, 4.0, -4.0).astype(np.float32)
    cellprob += rng.normal(0, 0.5, cellprob.shape).astype(np.float32)
    cellprob[49:52, 25:28] = -2.0

    result = dynamics.resize_and_compute_masks(
        flows,
        cellprob,
        niter=SETTINGS["niter"],
        cellprob_threshold=SETTINGS["cellprob_threshold"],
        flow_threshold=SETTINGS["flow_threshold"],
        min_size=SETTINGS["min_size"],
        max_size_fraction=SETTINGS["max_size_fraction"],
        device=device,
    )
    np.concatenate([flows, cellprob[None]]).astype("<f4").tofile(out / "flows.f32")
    result.astype("<u2").tofile(out / "masks.u16")
    (out / "settings.json").write_text(
        json.dumps({"height": HEIGHT, "width": WIDTH, **SETTINGS}, indent=2) + "\n"
    )
    print(f"{int(result.max())} masks from {int(masks.max())} drawn cells")


if __name__ == "__main__":
    main()
