"""Compare Segment Region's preview mask with Python Cellpose's on the same pixels.

Segment Region (plan 45) runs Cellpose-SAM in the browser. Its settings are
only worth exporting if Python Cellpose finds the same cells with them (plan
45, D14). From the group's Download Settings and Download Mask files, this
script reads the preview's region of the image as the browser did, builds the
same inputs with the same fixed normalisation, runs Cellpose 4 with the same
thresholds, and matches the two masks' cells: a pair matches when their IoU
is at least 0.5.

Usage:
    uv run --project scripts/cellpose-fidelity \\
        python scripts/cellpose-fidelity/compare.py \\
        cellpose_settings.json cellpose_masks.npy

    --image PATH   read a local copy instead of the settings' URL; much
                   quicker for a large TIFF than reading it over HTTP
    --fp32         run the network in float32 rather than Cellpose's default
                   bfloat16 on a GPU
    --save PATH    also save Python's mask as .npy
    --against PATH compare with this .npy instead of running Cellpose, such
                   as another run's --save, to see two Python runs differ
    --model NAME   Cellpose's weights: cpsam, the original Cellpose-SAM the
                   browser's ONNX export was made from (default), or
                   cpsam_v2, Cellpose 4.2's default

Reads TIFF (tifffile, over HTTP with fsspec), OME-Zarr (zarr; a bioformats2raw
store's first series, as the viewer), ND2 (nd2, downloaded first) and PNG or
JPEG (imageio), at the settings' level, plane and region. Region bounds are in
the level's pixels.
"""

import argparse
import json
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np

MATCH_IOU = 0.5


def read_settings(path):
    settings = json.loads(Path(path).read_text())
    if settings.get("model") != "cpsam":
        sys.exit(f"Expected Cellpose-SAM settings, got model {settings.get('model')!r}.")
    return settings


def is_url(source):
    return source.startswith(("http://", "https://"))


def local_copy(source):
    """A path to the image, downloading it first when it is a URL."""
    if not is_url(source):
        return source
    target = Path(tempfile.gettempdir()) / "cellpose-fidelity" / Path(source).name
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        print(f"Downloading {source}", file=sys.stderr)
        urllib.request.urlretrieve(source, target)
    return str(target)


def pick(axes, picks, region):
    """An index for each axis: the region on Y and X, a pick or 0 elsewhere."""
    y0, y1, x0, x1 = region
    selection = []
    for axis in axes:
        if axis == "Y":
            selection.append(slice(y0, y1))
        elif axis == "X":
            selection.append(slice(x0, x1))
        else:
            value = picks.get(axis)
            selection.append(0 if value is None else value)
    return tuple(selection)


def tiff_reader(source, level, plane, region):
    import tifffile
    import zarr

    if is_url(source):
        import fsspec

        handle = fsspec.open(source, mode="rb", block_size=4 * 1024 * 1024).open()
    else:
        handle = open(source, "rb")
    tif = tifffile.TiffFile(handle)
    series = tif.series[0]
    axes = series.levels[level].axes
    array = zarr.open(series.aszarr(level=level), mode="r")

    def read(index, sample):
        picks = {"C": index, "S": sample, "Z": plane.get("z"), "T": plane.get("t")}
        return np.asarray(array[pick(axes, picks, region)])

    return read


def zarr_reader(source, level, plane, region):
    import zarr

    root = zarr.open_group(source, mode="r")
    attrs = root.attrs.get("ome", root.attrs)
    if "multiscales" not in attrs and "bioformats2raw.layout" in attrs:
        # bioformats2raw writes each series to a group of its own, listed in
        # the OME group's series (0 without it); the viewer opens the first.
        series = "0"
        try:
            ome = root["OME"].attrs
            series = (ome.get("ome", ome).get("series") or [series])[0]
        except KeyError:
            pass
        root = root[series]
        attrs = root.attrs.get("ome", root.attrs)
    multiscales = attrs["multiscales"][0]
    array = root[multiscales["datasets"][level]["path"]]
    axes = [
        (axis["name"] if isinstance(axis, dict) else axis).upper() for axis in multiscales["axes"]
    ]

    def read(index, sample):
        picks = {"C": index, "Z": plane.get("z"), "T": plane.get("t"), "P": plane.get("p")}
        return np.asarray(array[pick(axes, picks, region)])

    return read


def nd2_reader(source, level, plane, region):
    import nd2

    if level != 0:
        sys.exit("ND2 files have one level; the preview must be at level 0.")
    with nd2.ND2File(local_copy(source)) as f:
        data = f.asarray()
        axes = "".join(f.sizes)

    def read(index, sample):
        picks = {"C": index, "S": sample, "Z": plane.get("z"), "T": plane.get("t")}
        return np.asarray(data[pick(axes, picks, region)])

    return read


def raster_reader(source, level, plane, region):
    import imageio.v3 as iio

    if level != 0:
        sys.exit(
            "PNG and JPEG levels above 0 are made in the browser; compare a preview at level 0."
        )
    data = iio.imread(source)
    y0, y1, x0, x1 = region

    def read(index, sample):
        if data.ndim == 2:
            return data[y0:y1, x0:x1]
        # A grey image with alpha is one sample in the browser.
        return data[y0:y1, x0:x1, 0 if sample is None else sample]

    return read


def reader_for(source, image_format, level, plane, region):
    name = source.lower().rstrip("/")
    kind = image_format.lower()
    if name.endswith(".zarr") or "zarr" in kind:
        return zarr_reader(source, level, plane, region)
    if name.endswith(".nd2") or kind == "nd2":
        return nd2_reader(source, level, plane, region)
    if name.endswith((".png", ".jpg", ".jpeg")) or kind in ("png", "jpeg"):
        return raster_reader(source, level, plane, region)
    return tiff_reader(source, level, plane, region)


def normalise(x, low, high):
    """Cellpose's normalize99 with fixed values, in float32, as the browser."""
    x = np.asarray(x, dtype=np.float32)
    if high - low > 1e-3:
        return (x - np.float32(low)) / np.float32(high - low)
    return np.zeros_like(x)


def build_image(settings, read):
    inputs = []
    for spec in settings["inputs"]:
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
        inputs.append(merged)
    while len(inputs) < 3:
        inputs.append(np.zeros_like(inputs[0]))
    return np.stack(inputs, axis=-1)


def run_cellpose(image, settings, model_name, fp32):
    from cellpose import models

    model = models.CellposeModel(gpu=True, pretrained_model=model_name, use_bfloat16=not fp32)
    start = time.perf_counter()
    masks, _flows, _styles = model.eval(
        image,
        channel_axis=-1,
        normalize=False,
        diameter=settings["diameter"],
        flow_threshold=settings["flow_threshold"],
        cellprob_threshold=settings["cellprob_threshold"],
        min_size=settings["min_size"],
        niter=settings["niter"],
    )
    return np.asarray(masks), time.perf_counter() - start


def match_cells(browser, python):
    """Cells of each mask, matched pairs (IoU >= 0.5) and their IoUs.

    Above 0.5 a cell can match at most one cell of the other mask, so pairs
    need no assignment step.
    """
    a = browser.astype(np.int64).ravel()
    b = python.astype(np.int64).ravel()
    a_count = int(a.max(initial=0))
    b_count = int(b.max(initial=0))
    a_sizes = np.bincount(a, minlength=a_count + 1)
    b_sizes = np.bincount(b, minlength=b_count + 1)
    both = (a > 0) & (b > 0)
    pairs, overlap = np.unique(a[both] * (b_count + 1) + b[both], return_counts=True)
    left = pairs // (b_count + 1)
    right = pairs % (b_count + 1)
    iou = overlap / (a_sizes[left] + b_sizes[right] - overlap)
    matched = iou >= MATCH_IOU
    return {
        "browser_cells": int(np.count_nonzero(a_sizes[1:])),
        "python_cells": int(np.count_nonzero(b_sizes[1:])),
        "matched": int(matched.sum()),
        "ious": iou[matched],
        "foreground_agreement": float(np.mean((a > 0) == (b > 0))),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("settings", help="cellpose_settings.json from Download Settings")
    parser.add_argument("mask", help="cellpose_masks.npy from Download Mask")
    parser.add_argument("--image", help="a local copy of the image")
    parser.add_argument("--fp32", action="store_true", help="run the network in float32")
    parser.add_argument("--save", help="save Python's mask to this .npy")
    parser.add_argument("--against", help="compare with this mask instead of running Cellpose")
    parser.add_argument(
        "--model", default="cpsam", choices=("cpsam", "cpsam_v2"), help="Cellpose's weights"
    )
    args = parser.parse_args()

    settings = read_settings(args.settings)
    image_settings = settings["image"]
    region = image_settings["region"]
    bounds = (region["y0"], region["y1"], region["x0"], region["x1"])
    browser = np.load(args.mask)
    expected = (bounds[1] - bounds[0], bounds[3] - bounds[2])
    if browser.shape != expected:
        sys.exit(f"The mask is {browser.shape}, the settings' region {expected}.")

    if args.against:
        python, seconds = np.load(args.against), 0.0
    else:
        read = reader_for(
            args.image or image_settings["url"],
            image_settings.get("format", ""),
            image_settings["level"],
            image_settings.get("plane") or {},
            bounds,
        )
        image = build_image(settings, read)
        python, seconds = run_cellpose(image, settings, args.model, args.fp32)
    if args.save:
        np.save(args.save, python)

    result = match_cells(browser, python)
    matched = result["matched"]
    precision = matched / result["browser_cells"] if result["browser_cells"] else 0.0
    recall = matched / result["python_cells"] if result["python_cells"] else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    median_iou = float(np.median(result["ious"])) if matched else 0.0
    print(
        json.dumps(
            {
                "region": f"{expected[1]} x {expected[0]} at level {image_settings['level']}",
                "python": Path(args.against).name
                if args.against
                else f"{args.model}, {'float32' if args.fp32 else 'default precision'}",
                "python_seconds": round(seconds, 1),
                "browser_cells": result["browser_cells"],
                "python_cells": result["python_cells"],
                "matched": matched,
                "f1": round(f1, 4),
                "median_iou": round(median_iou, 4),
                "foreground_agreement": round(result["foreground_agreement"], 4),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
