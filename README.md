# Spatial Omics Explorer

A viewer for spatial-omics data that runs in the browser. Point it at a
platform's output as it comes off the instrument, on S3-compatible storage or
any web server, and it reads the files where they are, by HTTP range
requests: no data server, no conversion and no upload.

**[Open the viewer](https://cellgeni.github.io/explorer/)** ·
[Examples](examples/README.md) · [User guide](docs/user-guide.md) ·
[Host your own data](docs/host-your-own-data.md) ·
[Documentation](docs/README.md)

## What It Opens

| Source                    | What to open                                        | What to host                                                             |
| ------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------ |
| 10x Xenium                | An XOA output folder                                | [Xenium](docs/host-your-own-data.md#host-your-own-xenium-data)           |
| 10x Atera                 | An Atera Onboard Analysis output folder             | [Atera](docs/host-your-own-data.md#host-your-own-atera-data)             |
| 10x Visium                | A Space Ranger `outs/` folder, or a Visium `.h5ad`  | [Visium](docs/host-your-own-data.md#host-your-own-standard-visium-data)  |
| 10x Visium HD             | A Space Ranger `outs/` folder                       | [Visium HD](docs/host-your-own-data.md#host-your-own-visium-hd-data)     |
| Vizgen MERSCOPE           | A region folder                                     | [MERSCOPE](docs/host-your-own-data.md#host-your-own-merscope-data)       |
| NanoString / Bruker CosMx | The AtoMx flat files of one run                     | [CosMx](docs/host-your-own-data.md#host-your-own-cosmx-data)             |
| AnnData                   | An `.h5ad` file, or an AnnData Zarr store           | [AnnData](docs/host-your-own-data.md#host-your-own-h5ad-data)            |
| SpatialData               | A Zarr store, or the store zipped                   | [SpatialData](docs/host-your-own-data.md#host-your-own-spatialdata-data) |
| Images                    | OME-TIFF, TIFF, QPTIFF, SVS, NDPI, ND2, CZI, LIF    | [Images](docs/host-your-own-data.md#host-your-own-image-only-data)       |
| Images                    | BigDataViewer, PNG, JPEG, OME-Zarr                  | [Images](docs/host-your-own-data.md#host-your-own-image-only-data)       |
| Collections               | A JSON list of datasets, such as a study's sections | [Dataset collections](docs/dataset-collections.md)                       |

AnnData, SpatialData and OME-Zarr also open from Icechunk repositories, and
any of them from a private S3 bucket with your own credentials. Files can
keep other names: a [dataset manifest](docs/dataset-manifest.md) names the
platform and its files, and sets what shows first. The host has to allow
cross-origin reads and byte ranges; the
[S3/CORS playbook](docs/s3-cors-playbook.md) has the settings, and
`Diagnose Dataset` in the app checks them.

## What You Can Do

- Cells, spots and bins coloured by gene expression, clusters or metadata,
  with transcripts as density or exact points.
- Image pyramids with channels, contrast, channel sets, z planes and time
  points, and z-stacks as 3D volumes.
- Cell and nucleus outlines, and segmentations imported onto an image (label
  masks, GeoJSON, WKT, Parquet) and measured into cells.
- Selections and annotations, imported and exported as GeoJSON and CSV.
- Cell Query to find cells by class, value, gene, image channel or distance
  to other cells; Plots for dot plots, violins, heatmaps, neighbourhoods and
  gene against gene; embeddings beside the spatial view.
- A study's sections side by side or stacked in 3D, from a collection.
- A link that holds the whole view, high-resolution screenshots, and a
  Python console over the open dataset's cells.
- `Browse Store` and `Browse File` to look inside a Zarr store, Parquet file
  or HDF5 file without opening it as a dataset.

The [user guide](docs/user-guide.md) walks through them, and the
[UI reference](docs/ui-reference.md) lists every control.

## Deploy The Viewer

The hosted viewer follows `main`. To run your own, take the zip attached to a
[release](https://github.com/cellgeni/explorer/releases), or build it, and
serve it from any static host: see [Deploy to S3](docs/deploy-to-s3.md).

## Quick Start

Use Node.js 26, the version CI uses, with the npm it comes with, and run the
commands from the repository root:

```sh
npm ci
npm run dev
```

[Development](docs/development.md) has the checks CI runs, the unit,
end-to-end and accessibility tests, and how releases are cut.
[CLAUDE.md](CLAUDE.md) has the working rules, the definition of done and the
gotchas that recur, for contributors and coding agents.
[Architecture](docs/architecture.md) explains the source layout and how a URL
becomes pixels, and the [plan](PLAN.md) records each phase's status and
decisions.

## Documentation

[docs/README.md](docs/README.md) indexes every page: using the viewer,
hosting data and deploying, how each platform is read, and the planning
records.

## License

[MIT](LICENSE). Copyright (c) 2026 Genome Research Ltd.
