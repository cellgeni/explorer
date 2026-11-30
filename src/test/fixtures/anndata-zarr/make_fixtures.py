"""Write the AnnData Zarr test fixtures in this folder.

- tiny.zarr: a 6-cell AnnData written with `adata.write_zarr` as Zarr v2, a
  dense X chunked by gene columns, with consolidated metadata (.zmetadata).
  Tests hide .zmetadata to read it the way stores written before anndata
  consolidated metadata are read.
- tiny.v3.zarr: the same AnnData with a CSR X, written as Zarr v3 without
  consolidated metadata.
- stack.zarr: tiny.zarr with a third obsm `spatial` column, each cell's z, as
  registered serial sections combined in one AnnData. The matrix is chunked
  two columns wide, as anndata chunks a large one, so z is in chunks of its
  own.
- empty-category.v3.zarr: tiny.v3.zarr with consolidated metadata and an obs
  column "sex" that is missing in every cell, so its categories array has no
  values (shape [0]), as an all-NaN column in a sample sheet writes.
- rich.zarr, rich.v3.zarr (Zarr v2 with consolidated metadata, and v3 without)
  and rich.h5ad: one 6-cell AnnData for the schema diagnostics. A dense X
  chunked by cell (2 cells x every gene), a sparse layer `counts` and a dense
  layer `lognorm`, a raw X of 5 genes (X has 4), a Visium-style
  `uns/spatial/slide1` with both tissue images and their scale factors, and the
  Visium obs columns in_tissue, array_row and array_col.
- layers.zarr: tiny.zarr with two layers, `counts` (CSR) and `scaled` (dense,
  with negative values), and raw/X (CSR) over five genes, one more than var:
  Pvalb, which only raw has. Consolidated; tests hide .zmetadata to walk it.
- layers.v3.zarr: the same as Zarr v3 without consolidated metadata, X dense.
- colors.zarr, colors.v3.zarr: tiny.zarr with scanpy's category colours in
  `uns/cluster_colors` (upper-case hex) and `uns/stage  _colors` (a hex colour
  and a matplotlib name), and an unrelated `uns/neighbors` group. Both
  consolidated, as the Burnside SCI stores are (v3); tests hide colors.zarr's
  .zmetadata to walk it.

All hold obsm `spatial`, `X_umap`, and `X_scvi`; only a listing of obsm finds
`X_scvi`, as the viewer does not probe for it by name. The obs column
"stage  " ends in spaces, as some exported sample sheets do.

Usage (from the repository root; pandas 3 would write the indexes as
nullable arrays, which these fixtures do not):
    uv run --no-project --python 3.12 --with "anndata>=0.12" --with "pandas<3" \
        python src/test/fixtures/anndata-zarr/make_fixtures.py
"""

import shutil
from pathlib import Path

import anndata as ad
import numpy as np
import pandas as pd
import scipy.sparse as sp
import zarr

HERE = Path(__file__).resolve().parent


def tiny_anndata(x, depths=None):
    obs = pd.DataFrame(
        {
            "cluster": pd.Categorical(["A", "B", "A", "B", "A", "B"]),
            "score": np.array([0.1, 0.5, 0.9, 0.2, 0.4, 0.6], dtype="float32"),
            "stage  ": pd.Categorical(["early", "early", "late", "late", "late", "early"]),
        },
        index=[f"cell-{letter}" for letter in "abcdef"],
    )
    var = pd.DataFrame(index=["Actb", "Gad1", "Gapdh", "Sst"])
    spatial = np.array([[0, 0], [10, 0], [0, 10], [10, 10], [5, 5], [20, 20]], dtype="float64")
    if depths is not None:
        spatial = np.column_stack([spatial, depths])
    umap = np.array([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12]], dtype="float32")
    scvi = np.arange(18, dtype="float32").reshape(6, 3)
    return ad.AnnData(
        X=x,
        obs=obs,
        var=var,
        obsm={"spatial": spatial, "X_umap": umap, "X_scvi": scvi},
    )


def with_layers_and_raw(adata):
    """Adds two layers and a raw/X with a gene var lacks."""
    x = matrix()
    adata.layers["counts"] = sp.csr_matrix(x * 10)
    adata.layers["scaled"] = x - 2
    raw_var = pd.DataFrame(index=["Actb", "Gad1", "Gapdh", "Pvalb", "Sst"])
    raw_x = np.column_stack(
        [x[:, :3], np.array([1, 0, 2, 0, 3, 0], dtype="float32"), x[:, 3]]
    )
    adata.raw = ad.AnnData(X=sp.csr_matrix(raw_x * 100), obs=adata.obs, var=raw_var)
    return adata


def with_empty_category(adata):
    adata.obs["sex"] = pd.Categorical([None] * adata.n_obs, categories=pd.Index([], dtype=str))
    return adata


def with_colors(adata):
    """Adds scanpy's uns colours for the categorical obs columns."""
    adata.uns["cluster_colors"] = np.array(["#C44727", "#97B43C"], dtype=object)
    adata.uns["stage  _colors"] = np.array(["#F1CB4C", "red"], dtype=object)
    adata.uns["neighbors"] = {"params": {"n_neighbors": 15}}
    return adata


def matrix():
    return np.array(
        [
            [1, 0, 5, 0],
            [2, 3, 0, 0],
            [0, 4, 6, 1],
            [7, 0, 8, 0],
            [0, 0, 0, 2],
            [3, 1, 0, 0],
        ],
        dtype="float32",
    )


def rich_anndata():
    small = tiny_anndata(matrix())
    big = ad.AnnData(
        X=sp.csr_matrix(np.hstack([matrix(), np.zeros((6, 1), dtype="float32")])),
        obs=small.obs,
        var=pd.DataFrame(index=["Actb", "Gad1", "Gapdh", "Sst", "Pvalb"]),
        obsm=dict(small.obsm),
    )
    big.obs["in_tissue"] = np.array([1, 1, 1, 1, 0, 1], dtype="int64")
    big.obs["array_row"] = np.array([0, 0, 1, 1, 2, 3], dtype="int64")
    big.obs["array_col"] = np.array([0, 2, 1, 3, 0, 2], dtype="int64")
    big.raw = big
    adata = big[:, ["Actb", "Gad1", "Gapdh", "Sst"]].copy()
    adata.X = matrix()
    adata.layers["counts"] = sp.csr_matrix((matrix() * 10).astype("int32"))
    adata.layers["lognorm"] = np.log1p(matrix()).astype("float32")
    adata.uns["spatial"] = {
        "slide1": {
            "images": {
                "hires": np.zeros((4, 4, 3), dtype="uint8"),
                "lowres": np.zeros((2, 2, 3), dtype="uint8"),
            },
            "scalefactors": {
                "tissue_hires_scalef": 0.2,
                "tissue_lowres_scalef": 0.1,
                "spot_diameter_fullres": 89.4,
                "fiducial_diameter_fullres": 144.5,
            },
            "metadata": {
                "chemistry_description": "Spatial 3' v1",
                "software_version": "spaceranger-1.3.0",
            },
        }
    }
    return adata


def write(path, adata, zarr_format, consolidated, chunks=None):
    shutil.rmtree(path, ignore_errors=True)
    ad.settings.zarr_write_format = zarr_format
    adata.write_zarr(
        path,
        chunks=chunks if chunks is not None else (6, 2) if not sp.issparse(adata.X) else None,
    )

    if not consolidated:
        (path / ".zmetadata").unlink(missing_ok=True)

        if zarr_format == 3:
            # Rewrite the root zarr.json without consolidated_metadata.
            attrs = dict(zarr.open_group(path, mode="r", zarr_format=3).attrs)
            (path / "zarr.json").unlink()
            zarr.open_group(path, mode="a", zarr_format=3).attrs.update(attrs)


def rechunk_obsm(path, key, chunks):
    obsm = zarr.open_group(path / "obsm", mode="a", zarr_format=2)
    values = obsm[key][...]
    attrs = dict(obsm[key].attrs)
    obsm.create_array(key, data=values, chunks=chunks, overwrite=True).attrs.update(attrs)
    zarr.consolidate_metadata(path, zarr_format=2)


def main():
    write(HERE / "tiny.zarr", tiny_anndata(matrix()), 2, consolidated=True)
    write(
        HERE / "tiny.v3.zarr",
        tiny_anndata(sp.csr_matrix(matrix())),
        3,
        consolidated=False,
    )
    write(
        HERE / "empty-category.v3.zarr",
        with_empty_category(tiny_anndata(sp.csr_matrix(matrix()))),
        3,
        consolidated=True,
    )
    write(
        HERE / "stack.zarr",
        tiny_anndata(matrix(), depths=[0, 0, 60, 60, 120, 120]),
        2,
        consolidated=True,
    )
    rechunk_obsm(HERE / "stack.zarr", "spatial", (4, 2))
    write_rich()
    write_layers()
    write_colors()


def write_rich():
    adata = rich_anndata()
    write(HERE / "rich.zarr", adata, 2, consolidated=True, chunks=(2, 4))
    write(HERE / "rich.v3.zarr", adata, 3, consolidated=False, chunks=(2, 4))
    (HERE / "rich.h5ad").unlink(missing_ok=True)
    adata.write_h5ad(HERE / "rich.h5ad", compression="gzip")


def write_layers():
    write(
        HERE / "layers.zarr",
        with_layers_and_raw(tiny_anndata(matrix())),
        2,
        consolidated=True,
    )
    write(
        HERE / "layers.v3.zarr",
        with_layers_and_raw(tiny_anndata(matrix())),
        3,
        consolidated=False,
    )


def write_colors():
    write(HERE / "colors.zarr", with_colors(tiny_anndata(matrix())), 2, consolidated=True)
    write(
        HERE / "colors.v3.zarr",
        with_colors(tiny_anndata(sp.csr_matrix(matrix()))),
        3,
        consolidated=True,
    )


if __name__ == "__main__":
    main()
