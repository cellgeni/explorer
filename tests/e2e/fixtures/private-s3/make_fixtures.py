"""Write the private-bucket browser test's files (privateBucket.spec.ts).

Small enough to commit, they read each kind of file a private bucket must
serve: a Xenium run's Parquet through DuckDB (cells.parquet,
cell_boundaries.parquet) and its tiled OME-TIFF (morphology.ome.tif), and an
H5AD's genes through h5wasm's synchronous range reads (cells.h5ad). The test
uploads them with collection.json and the AnnData Zarr store
src/test/fixtures/anndata-zarr/tiny.zarr.

- 12 cells on a 4 × 3 grid, 10 µm apart, each a 6 µm square.
- Genes ALPHA, BETA and GAMMA: cell n has n % 4 counts of ALPHA, 2 of BETA in
  even cells, and none of GAMMA.
- cells.h5ad holds the same cells and counts after 2 MiB of zeros (uns), so its
  genes are read past h5wasm's first 1 MiB read, by range. Git keeps the
  zeros compressed.
- A 128 × 96 uint16 image at 0.5 µm per pixel, in 64 × 64 tiles, each tile
  filled with its own value (1000, 2000, ...).

Usage (from the repository root):
    uv run --no-project --python 3.12 --with "pyarrow>=15" --with h5py \
        --with numpy --with tifffile --with anndata \
        python tests/e2e/fixtures/private-s3/make_fixtures.py
    npx prettier --write tests/e2e/fixtures/private-s3
"""

import json
from pathlib import Path

import anndata as ad
import h5py
import numpy as np
import pandas as pd
from scipy import sparse
import pyarrow as pa
import pyarrow.parquet as pq
import tifffile

HERE = Path(__file__).resolve().parent
RUN = HERE / "xenium"
H5AD = HERE / "cells.h5ad"
COLUMNS, ROWS = 4, 3
SPACING_UM, HALF_UM = 10.0, 3.0
PIXEL_UM = 0.5
GENES = ["ALPHA", "BETA", "GAMMA"]


def cell_ids():
    # Xenium writes the hex digits of a uint32 prefix as the letters a-p.
    return [
        "".join(chr(ord("a") + int(digit, 16)) for digit in f"{0x1000 + number:08x}")
        + "-1"
        for number in range(COLUMNS * ROWS)
    ]


def centre(number):
    return (
        10.0 + SPACING_UM * (number % COLUMNS),
        10.0 + SPACING_UM * (number // COLUMNS),
    )


def write_cells():
    ids = cell_ids()
    centres = [centre(number) for number in range(len(ids))]
    pq.write_table(
        pa.table(
            {
                "cell_id": pa.array(ids, pa.string()),
                "x_centroid": pa.array([x for x, _ in centres], pa.float64()),
                "y_centroid": pa.array([y for _, y in centres], pa.float64()),
                "transcript_counts": pa.array(
                    [10 + n for n in range(len(ids))], pa.int64()
                ),
                "total_counts": pa.array([10 + n for n in range(len(ids))], pa.int64()),
                "cell_area": pa.array([36.0] * len(ids), pa.float64()),
            }
        ),
        RUN / "cells.parquet",
        compression="zstd",
    )

    boundary_ids, xs, ys = [], [], []
    for cell, (x, y) in zip(ids, centres):
        corners = [(-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1)]
        for dx, dy in corners:
            boundary_ids.append(cell)
            xs.append(x + dx * HALF_UM)
            ys.append(y + dy * HALF_UM)
    pq.write_table(
        pa.table(
            {
                "cell_id": pa.array(boundary_ids, pa.string()),
                "vertex_x": pa.array(xs, pa.float32()),
                "vertex_y": pa.array(ys, pa.float32()),
            }
        ),
        RUN / "cell_boundaries.parquet",
        compression="zstd",
    )


def counts():
    ids = cell_ids()
    data, indices, indptr = [], [], [0]
    for number in range(len(ids)):
        row = [(0, number % 4), (1, 2 if number % 2 == 0 else 0)]
        for gene, count in row:
            if count > 0:
                indices.append(gene)
                data.append(count)
        indptr.append(len(data))
    return ids, data, indices, indptr


def write_h5ad():
    ids, data, indices, indptr = counts()
    cells = ad.AnnData(
        X=sparse.csr_matrix(
            (np.array(data, dtype=np.float32), indices, indptr),
            shape=(len(ids), len(GENES)),
        ),
        obs=pd.DataFrame(index=pd.Index(ids, name="cell_id")),
        var=pd.DataFrame(index=pd.Index(GENES, name="gene")),
        obsm={
            "spatial": np.array([centre(n) for n in range(len(ids))], dtype=np.float64)
        },
    )
    with h5py.File(H5AD, "w") as file:
        # Written first, uns/padding puts the matrix past the H5 reader's first
        # 1 MiB read. The AnnData elements follow one by one, as writing the
        # whole object would clear the file.
        ad.io.write_elem(
            file, "uns", {"padding": np.zeros(2 * 1024 * 1024, dtype=np.uint8)}
        )
        for key in ("X", "obs", "var"):
            ad.io.write_elem(file, key, getattr(cells, key))
        ad.io.write_elem(file, "obsm", dict(cells.obsm))
        file.attrs["encoding-type"] = "anndata"
        file.attrs["encoding-version"] = "0.1.0"


def write_image():
    height, width, tile = 96, 128, 64
    image = np.zeros((height, width), dtype=np.uint16)
    for index, (row, column) in enumerate(
        (row, column)
        for row in range(0, height, tile)
        for column in range(0, width, tile)
    ):
        image[row : row + tile, column : column + tile] = 1000 * (index + 1)
    tifffile.imwrite(
        RUN / "morphology.ome.tif",
        image[np.newaxis],
        ome=True,
        tile=(tile, tile),
        photometric="minisblack",
        metadata={
            "axes": "CYX",
            "Channel": {"Name": ["DAPI"]},
            "PhysicalSizeX": PIXEL_UM,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": PIXEL_UM,
            "PhysicalSizeYUnit": "µm",
        },
    )


def write_manifests():
    (RUN / "gene_panel.json").write_text(
        json.dumps({"payload": {"targets": GENES}}, indent=2) + "\n"
    )
    (RUN / "experiment.xenium").write_text(
        json.dumps(
            {"run_name": "private-bucket-test", "pixel_size": PIXEL_UM}, indent=2
        )
        + "\n"
    )
    (RUN / "explorer.json").write_text(
        json.dumps(
            {
                "version": 1,
                "platform": "xenium",
                "name": "Private Xenium",
                "files": {
                    "morphology": "morphology.ome.tif",
                    "morphologyZchunkstore": None,
                    "cellFeatureMatrixH5": None,
                    "nucleusBoundaries": None,
                    "transcripts": None,
                    "transcriptsZarr": None,
                    "analysis": None,
                },
            },
            indent=2,
        )
        + "\n"
    )


def main():
    RUN.mkdir(exist_ok=True)
    write_cells()
    write_h5ad()
    write_image()
    write_manifests()


if __name__ == "__main__":
    main()
