"""Compare Segment Region's StarDist preview with Python StarDist's on the same pixels.

Segment Region (plan 46) runs Neurodesk's ONNX conversion of StarDist's
2D_versatile_fluo in the browser. Its settings are only worth exporting if
Python StarDist finds the same nuclei with them (plan 46, D10). From the
group's Download Settings and Download Mask files, this script reads the
preview's region as the browser did (with the Cellpose-SAM check's readers,
scripts/cellpose-fidelity/compare.py), builds the same input with the same
fixed normalisation, runs StarDist 0.9.1's predict_instances with the same
thresholds and tiles, and matches the two masks' nuclei: a pair matches when
their IoU is at least 0.5.

Usage:
    uv run --project scripts/stardist-fidelity \\
        python scripts/stardist-fidelity/compare.py \\
        stardist_settings.json stardist_masks.npy

    --image PATH   read a local copy instead of the settings' URL
    --save PATH    also save Python's mask as .npy
    --network      also run the pinned ONNX file on the region's padded
                   input with ONNX Runtime and give its largest difference
                   from Keras's output
"""

import argparse
import hashlib
import importlib.util
import json
import math
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
# The pinned conversion (STARDIST_MODEL in src/segmentation/stardistSettings.ts).
ONNX_URL = (
    "https://huggingface.co/datasets/neurodeskorg/webapps/resolve/"
    "2cc5042a0fad34811857bbdf89b1172bda338af4/stardist/models/stardist-2d-versatile-fluo.onnx"
)
ONNX_SHA256 = "cc5cb72c2b47ebdf55296fdb03cca87a512f458ee1defb0169cfe2506de5f0d3"
TILE_PIXELS = 1024


def cellpose_check():
    """The Cellpose-SAM check's module, for its readers and matching."""
    path = ROOT / "scripts" / "cellpose-fidelity" / "compare.py"
    spec = importlib.util.spec_from_file_location("cellpose_compare", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read_settings(path):
    settings = json.loads(Path(path).read_text())
    if settings.get("model") != "2D_versatile_fluo":
        sys.exit(f"Expected StarDist settings, got model {settings.get('model')!r}.")
    return settings


def build_input(settings, read, normalise):
    (spec,) = settings["inputs"]
    merged = None
    for channel in spec["channels"]:
        bounds = channel["normalisation"]
        x = normalise(read(channel["index"], channel["sample"]), bounds["low"], bounds["high"])
        if merged is None:
            merged = x
        elif spec["merge"] == "max":
            merged = np.maximum(merged, x)
        else:
            merged = merged + x
    return merged


def run_stardist(image, settings):
    from stardist.models import StarDist2D

    model = StarDist2D.from_pretrained("2D_versatile_fluo")
    n_tiles = tuple(max(1, math.ceil(size / TILE_PIXELS)) for size in image.shape)
    start = time.perf_counter()
    labels, _details = model.predict_instances(
        image,
        prob_thresh=settings["prob_thresh"],
        nms_thresh=settings["nms_thresh"],
        n_tiles=n_tiles,
    )
    return model, np.asarray(labels), time.perf_counter() - start, n_tiles


def onnx_file():
    target = Path(tempfile.gettempdir()) / "stardist-fidelity" / "stardist-2d-versatile-fluo.onnx"
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        print(f"Downloading {ONNX_URL}", file=sys.stderr)
        urllib.request.urlretrieve(ONNX_URL, target)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    if digest != ONNX_SHA256:
        sys.exit(f"{target} is not the pinned conversion (SHA-256 {digest}).")
    return target


def network_difference(model, image):
    """Keras's and ONNX Runtime's outputs on the padded input, untiled."""
    import onnxruntime

    pad = [(0, (-size) % 16) for size in image.shape]
    padded = np.pad(image, pad, mode="reflect").astype(np.float32)
    keras_prob, keras_dist = model.keras_model.predict(padded[None, ..., None], verbose=0)
    session = onnxruntime.InferenceSession(str(onnx_file()), providers=["CPUExecutionProvider"])
    outputs = dict(
        zip(
            [output.name for output in session.get_outputs()],
            session.run(None, {session.get_inputs()[0].name: padded[None, ..., None]}),
        )
    )
    return {
        "prob": float(np.max(np.abs(outputs["prob"].squeeze() - keras_prob.squeeze()))),
        "dist": float(np.max(np.abs(outputs["dist"].squeeze() - keras_dist.squeeze()))),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("settings", help="stardist_settings.json from Download Settings")
    parser.add_argument("mask", help="stardist_masks.npy from Download Mask")
    parser.add_argument("--image", help="a local copy of the image")
    parser.add_argument("--save", help="save Python's mask to this .npy")
    parser.add_argument("--network", action="store_true", help="compare ONNX with Keras")
    args = parser.parse_args()

    check = cellpose_check()
    settings = read_settings(args.settings)
    image_settings = settings["image"]
    region = image_settings["region"]
    bounds = (region["y0"], region["y1"], region["x0"], region["x1"])
    browser = np.load(args.mask)
    expected = (bounds[1] - bounds[0], bounds[3] - bounds[2])
    if browser.shape != expected:
        sys.exit(f"The mask is {browser.shape}, the settings' region {expected}.")

    read = check.reader_for(
        args.image or image_settings["url"],
        image_settings.get("format", ""),
        image_settings["level"],
        image_settings.get("plane") or {},
        bounds,
    )
    image = build_input(settings, read, check.normalise)
    model, python, seconds, n_tiles = run_stardist(image, settings)
    if args.save:
        np.save(args.save, python)

    result = check.match_cells(browser, python)
    matched = result["matched"]
    precision = matched / result["browser_cells"] if result["browser_cells"] else 0.0
    recall = matched / result["python_cells"] if result["python_cells"] else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    median_iou = float(np.median(result["ious"])) if matched else 0.0
    report = {
        "region": f"{expected[1]} x {expected[0]} at level {image_settings['level']}",
        "n_tiles": list(n_tiles),
        "python_seconds": round(seconds, 1),
        "browser_cells": result["browser_cells"],
        "python_cells": result["python_cells"],
        "matched": matched,
        "f1": round(f1, 4),
        "median_iou": round(median_iou, 4),
        "identical_labels": bool(np.array_equal(browser.astype(np.int64), python)),
        "pixels_differing": int(np.count_nonzero(browser.astype(np.int64) != python)),
    }
    if args.network:
        report["onnx_against_keras"] = network_difference(model, image)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
