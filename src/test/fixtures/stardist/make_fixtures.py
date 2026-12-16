# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "stardist==0.9.1",
#   "csbdeep==0.8.1",
#   "numpy==1.26.4",
#   "setuptools<81",
# ]
# ///
"""Write the post-processing parity fixtures for StarDist (plan 46-A).

Python StarDist 0.9.1 turns the network's output into labels: candidates
above the probability threshold (`_predict_sparse_generator`, `b = 2`),
non-maximum suppression (`non_maximum_suppression_sparse`) and polygons
drawn as labels (`polygons_to_label`). The app does the same in TypeScript
(`src/segmentation/stardistTiling.ts`, `src/segmentation/stardistMasks.ts`),
and its tests check the result against these files. No model is run: the
output is drawn from ellipses, as StarDist makes its training targets, with
noise, two ellipses that overlap and one at the image's edge.

Files (C order, little-endian):
- prob.f32: probability at each grid pixel, float32, 48 x 56 (grid 2 x 2
  of a 96 x 112 image).
- dist.f32: 32 ray distances at each grid pixel, float32, 48 x 56 x 32.
- labels-<prob>-<nms>.i32: the label image StarDist draws for those
  thresholds, int32, 96 x 112.
- fixtures.json: the shape, the thresholds, each label image's count, and
  CSBDeep's tiles (`Tiling.for_n_tiles(...).slice_generator(16)`) for a few
  sizes, as StarDist tiles an image.

Usage (from the repository root, with uv):
    uv run src/test/fixtures/stardist/make_fixtures.py
"""

import json
from pathlib import Path

import numpy as np
from csbdeep.internals.predict import Tiling
from stardist.geometry import polygons_to_label
from stardist.nms import non_maximum_suppression_sparse

HEIGHT, WIDTH = 96, 112
GRID = 2
N_RAYS = 32
B = 2
THRESHOLDS = [
    # 2D_versatile_fluo's own thresholds, then two others.
    (0.479071463157368, 0.3),
    (0.6, 0.5),
    (0.2, 0.1),
]
# The worker keeps candidates above this (plan 46, D7).
FLOOR = 0.1
ELLIPSES = [
    # centre y, centre x, radius y, radius x
    (20, 22, 9, 12),
    (24, 52, 10, 8),
    (30, 60, 9, 9),
    (60, 30, 13, 10),
    (66, 84, 8, 14),
    (90, 100, 10, 10),
]


def ray_distance(y, x, cy, cx, ry, rx, phi):
    """Distance from (y, x) along angle phi (StarDist's: dy = sin, dx = cos)
    to the boundary of the ellipse, for a point inside it."""
    dy, dx = np.sin(phi), np.cos(phi)
    oy, ox = (y - cy) / ry, (x - cx) / rx
    vy, vx = dy / ry, dx / rx
    a = vy * vy + vx * vx
    b = 2 * (oy * vy + ox * vx)
    c = oy * oy + ox * ox - 1
    return (-b + np.sqrt(np.maximum(b * b - 4 * a * c, 0))) / (2 * a)


def network_output(rng):
    gy, gx = np.mgrid[0:HEIGHT:GRID, 0:WIDTH:GRID].astype(np.float64)
    prob = np.zeros(gy.shape)
    dist = np.zeros(gy.shape + (N_RAYS,))
    phis = np.linspace(0, 2 * np.pi, N_RAYS, endpoint=False)
    for cy, cx, ry, rx in ELLIPSES:
        r = np.sqrt(((gy - cy) / ry) ** 2 + ((gx - cx) / rx) ** 2)
        inside = r < 1
        # Highest at the centre, as StarDist's target (the distance to the
        # background, normalised).
        p = np.where(inside, 1 - r, 0)
        better = p > prob
        prob[better] = p[better]
        for k, phi in enumerate(phis):
            d = ray_distance(gy, gx, cy, cx, ry, rx, phi)
            dist[..., k][better] = d[better]
    # A logistic, as the network's output layer, keeps the values apart.
    prob = 1 / (1 + np.exp(-8 * (prob + rng.normal(0, 0.03, prob.shape) - 0.4)))
    dist = np.maximum(dist + rng.normal(0, 0.4, dist.shape), 0)
    return prob.astype(np.float32), dist.astype(np.float32)


def candidates(prob, dist, threshold):
    """`_predict_sparse_generator` untiled: grid pixels above the threshold,
    not within b of the border, as image points; distances at least 1e-3."""
    keep = prob > threshold
    inner = np.zeros_like(keep)
    inner[B:-B, B:-B] = True
    keep &= inner
    points = np.stack(np.where(keep), axis=1) * GRID
    return prob[keep], np.maximum(1e-3, dist[keep]), points


def labels(prob, dist, prob_thresh, nms_thresh):
    p, d, points = candidates(prob, dist, prob_thresh)
    points, p, d, _ = non_maximum_suppression_sparse(d, p, points, nms_thresh=nms_thresh)
    return polygons_to_label(d, points, prob=p, shape=(HEIGHT, WIDTH))


def tiling_cases():
    cases = []
    overlap = int(np.ceil(94 / 16))
    for size in (512, 784, 1040, 2048, 3008):
        for n_tiles in (1, 2, 3, 4):
            tiling = Tiling.for_n_tiles(size // 16, n_tiles, overlap)
            tiles = [
                {
                    "read": [read.start, read.stop],
                    "write": [write.start, write.stop],
                    "crop": [crop.start, crop.stop],
                }
                for read, write, crop in tiling.slice_generator(16)
            ]
            cases.append(
                {"size": size, "nTiles": n_tiles, "block": 16, "overlapBlocks": overlap, "tiles": tiles}
            )
    return cases


def main():
    out = Path(__file__).parent
    rng = np.random.default_rng(46)
    prob, dist = network_output(rng)
    # No two candidates share a probability, so the order StarDist's
    # unstable argsort gives is the only one.
    above = prob[prob > FLOOR]
    assert len(np.unique(above)) == len(above), "tied probabilities"
    prob.astype("<f4").tofile(out / "prob.f32")
    dist.astype("<f4").tofile(out / "dist.f32")
    results = []
    for prob_thresh, nms_thresh in THRESHOLDS:
        image = labels(prob, dist, prob_thresh, nms_thresh)
        name = f"labels-{prob_thresh:g}-{nms_thresh:g}.i32"
        image.astype("<i4").tofile(out / name)
        results.append(
            {
                "probThreshold": prob_thresh,
                "nmsThreshold": nms_thresh,
                "file": name,
                "count": int(image.max()),
                "candidates": int(len(candidates(prob, dist, prob_thresh)[0])),
            }
        )
    fixtures = {
        "height": HEIGHT,
        "width": WIDTH,
        "grid": GRID,
        "nRays": N_RAYS,
        "floor": FLOOR,
        "labels": results,
        "tiling": tiling_cases(),
    }
    (out / "fixtures.json").write_text(json.dumps(fixtures, indent=1) + "\n")
    print(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
