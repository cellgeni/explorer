# Dataset Manifest

A dataset manifest is an optional JSON file, `explorer.json`, hosted with a
dataset. It tells the viewer:

- which platform the dataset is, so detection does not depend on file names;
- where each file is, so files can be renamed, moved into subfolders, or served
  from another host;
- how to show the dataset on first load: selected genes, cell colouring, layer
  toggles, opacities, image channels, and platform choices such as the
  SpatialData image or the Visium HD bin size.

A manifest also makes public data loadable where it is published: for example
a [GEO Visium sample](#standard-visium), whose files have GEO names, a
[MERSCOPE re-segmentation](#merscope), whose files have vpt names, or a
[CosMx run](#cosmx) whose export records no pixel size.

Without a manifest, the viewer reads the standard file names described in
[Host your own data](./host-your-own-data.md). A manifest only needs the
fields that differ from those names.

To open one address with a given platform's reader without writing a
manifest, choose the reader from the cog on the address field (see
[Choosing A Reader](./user-guide.md#choosing-a-reader)); the choice goes into
the link but not to others who open the dataset by its address.

To browse several datasets together, list them, or their manifests, in a
[dataset collection](./dataset-collections.md).

The format is defined by
[`public/schemas/explorer-manifest.v1.json`](../public/schemas/explorer-manifest.v1.json)
(JSON Schema 2020-12) and enforced by `parseDatasetManifest`
(`src/datasets/datasetManifest.ts`).

## Where The Viewer Looks

There are two ways to use a manifest:

| Entered URL                                        | What happens                                                                                                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A dataset folder, such as `https://host/run-7`     | The viewer reads `https://host/run-7/explorer.json` alongside the `experiment.xenium` probe. If it is a manifest, it describes the dataset. If it is missing, the viewer detects the platform from the file names. |
| A manifest file, such as `https://host/run-7.json` | The viewer reads that file. Any URL ending in `.json` is treated as a manifest, except Zarr `zarr.json` metadata. Use this to keep several manifests for one folder, or to keep manifests apart from the data.     |

When the viewer probes a folder:

- An `HTTP 403` or `404` means there is no manifest. Buckets that deny listing
  return `403` for missing keys.
- A network error, a timeout or another status, such as a `5xx`, also opens
  the folder without a manifest, unless an earlier load of the same folder read
  one: that manifest is kept, so one dropped request does not change where the
  open dataset's files are read from.
- A response that is not a JSON object with a `platform` or `version` field is
  ignored, so hosts that answer every path with an HTML page or `{}` still
  work.
- A manifest that fails validation stops the load with an error, and so does a
  response that starts with `{` but is not valid JSON, such as one with a
  trailing comma. Neither is silently ignored.

The manifest is fetched with `cache: no-cache` each time the dataset is
loaded, so edits show on the next load: a dataset already opened under a
different manifest is opened again from the new one. It needs CORS like every
other file but not byte-range support.

## Example

A Xenium run whose cell table and image were renamed, with the matrix on
another host:

```json
{
  "$schema": "https://viewer.example.org/schemas/explorer-manifest.v1.json",
  "version": 1,
  "platform": "xenium",
  "name": "Ovary AU14 S14",
  "files": {
    "cells": "tables/cells_resegmented.parquet",
    "cellBoundaries": "tables/cell_boundaries_resegmented.parquet",
    "cellFeatureMatrix": "https://cdn.example.org/au14/cell_feature_matrix.zarr.zip",
    "morphology": "images/morphology_focus_0000.ome.tif"
  },
  "defaults": {
    "genes": ["EPCAM", "PTPRC"],
    "colorCellsBy": "cell-area",
    "cellBoundaries": false,
    "channels": ["DAPI"],
    "channelSettings": { "DAPI": { "color": "#5890FF", "contrast": [0, 828] } },
    "imageOpacity": 0.8
  }
}
```

Every other file (`transcripts.parquet`, `gene_panel.json`, …) is read from
its standard name in the manifest's folder.

## Fields

| Field         | Required | Value                                                                                                 |
| ------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `version`     | Yes      | `1`                                                                                                   |
| `platform`    | Yes      | `xenium`, `atera`, `visium`, `visium-hd`, `merscope`, `cosmx`, `h5ad`, `spatialdata`, or `image`      |
| `name`        | No       | Display name, shown in the top bar, the info drawer, the log, and diagnostics                         |
| `description` | No       | What the dataset shows, shown in the info drawer's About section                                      |
| `source`      | No       | Where the data comes from. See [Source](#source)                                                      |
| `root`        | No       | Base for relative paths instead of the manifest's folder. Relative to the manifest, or an http(s) URL |
| `files`       | Varies   | Where the platform's files are. See [Files](#files)                                                   |
| `options`     | No       | Platform choices. See [Options](#options)                                                             |
| `defaults`    | No       | First-load display settings. See [Defaults](#defaults)                                                |
| `$schema`     | No       | Schema URL for editor completion and checking; the viewer ignores it                                  |

Unknown fields are errors, so a typo such as `"cell"` for `"cells"` is
reported instead of falling back to the standard name.

### Paths

Each path is either relative or an `http://` / `https://` URL. Relative paths
resolve against `root` when it is set, otherwise against the folder the
manifest is in, as links in a web page do: `../` is allowed, and a path
starting with `/` starts from the host. A leading `./` and trailing `/` are
dropped, except a `./` before a name with a colon (`./run:1/cells.parquet`),
which would otherwise read as a scheme. Other schemes such as `s3://` are
rejected: the browser can only read HTTP(S). So are paths with control
characters such as tabs or line breaks, and text that does not parse as a URL,
such as a host with a space.

A `root` with a query string, such as a token that grants the folder, keeps
the query on each file resolved under it:
`https://host/run-7?token=abc` reads `https://host/run-7/cells.parquet?token=abc`.
So does a manifest found in a folder opened with a query, such as an Azure SAS
token: without a `root` of its own, or with a relative one, its files keep the
folder's query.

## Source

Where the data comes from, for viewers who want to find the original
deposit, check its licence, or cite it. Every field is an optional string;
the info drawer's About section shows the ones that are set, under the name
and description.

| Key          | Value                                                        |
| ------------ | ------------------------------------------------------------ |
| `repository` | Repository or host, such as `BioImage Archive`               |
| `accession`  | Accession or identifier there, such as `S-BIAD2214`          |
| `url`        | Landing page for the deposit; must be an `http(s)` URL       |
| `license`    | Data licence, such as `CC BY 4.0`                            |
| `citation`   | How to cite the data, such as the publication it accompanies |

The [examples](../examples/README.md) use `source` for every dataset.

## Files

### Files A Dataset Lacks

Give an optional file as `null` to declare that the dataset does not have
it. The viewer then does not look for it at its standard name, so a host
that answers a missing file slowly, or with 403 as S3 does, is not asked,
and what the file would hold is not offered:

```json
{
  "version": 1,
  "platform": "xenium",
  "files": { "nucleusBoundaries": null, "morphologyZchunkstore": null }
}
```

| Platform    | Keys that can be `null`                                                                                                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xenium`    | `experiment`, `cellBoundaries`, `nucleusBoundaries`, `transcripts`, `transcriptsZarr`, `cellFeatureMatrixH5`, `analysis`, `genePanel`, `morphology`, `morphologyZchunkstore`, `umap`, `tsne` |
| `atera`     | `experiment`, `transcripts`, `binnedTranscripts`, `morphology`, `morphologyZchunkstore`, `morphology3d`                                                                                      |
| `visium`    | `hiresImage`, `lowresImage`, `clusters`, `umap`, `tsne`, `pca`                                                                                                                               |
| `visium-hd` | `segmentedOutputs`: no segmented outputs, as `{}` gives                                                                                                                                      |
| `merscope`  | `cellBoundaries`, `vzg`                                                                                                                                                                      |
| `cosmx`     | `polygons`, `fovPositions`                                                                                                                                                                   |

- The files a dataset cannot open without, such as Xenium's `cells`, cannot
  be `null`, and neither can Xenium's `genePanel` and `transcriptsZarr`
  together: the gene list is read from one of them. Either stops the load.
- A Xenium run without `experiment` uses XOA's pixel size, 0.2125 µm, and
  has no image unless the manifest names `morphology`. Without
  `nucleusBoundaries` the `Nucleus boundaries` control is hidden; without
  `cellBoundaries` no outlines are read or drawn; without `analysis` there
  are no annotation sets; without `genePanel` the gene names come from
  `transcripts.zarr.zip`, with no notice. An Atera run without `experiment`
  reads the standard names.
- `morphologyZchunkstore: null` stops the lookups next to each TIFF and in
  its folders under the manifest's root.
- Diagnose Dataset reports each one as passing, "Declared absent in the
  dataset manifest, so not looked for", without a request.

### Xenium

All entries are optional. Leave one out to use the standard name.

| Key                     | Standard name                       | Notes                                                                                                           |
| ----------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `experiment`            | `experiment.xenium`                 | Optional with a manifest. Supplies the pixel size and, when `morphology` is not set, the morphology image paths |
| `cells`                 | `cells.parquet`                     | Required to load, at whatever path                                                                              |
| `cellBoundaries`        | `cell_boundaries.parquet`           |                                                                                                                 |
| `nucleusBoundaries`     | `nucleus_boundaries.parquet`        |                                                                                                                 |
| `transcripts`           | `transcripts.parquet`               |                                                                                                                 |
| `transcriptsZarr`       | `transcripts.zarr.zip`              |                                                                                                                 |
| `cellFeatureMatrix`     | `cell_feature_matrix.zarr.zip`      |                                                                                                                 |
| `cellFeatureMatrixH5`   | `cell_feature_matrix.h5`            |                                                                                                                 |
| `analysis`              | `analysis.zarr.zip`                 |                                                                                                                 |
| `genePanel`             | `gene_panel.json`                   |                                                                                                                 |
| `morphology`            | Image listed in `experiment.xenium` | Image paths inside `experiment.xenium` resolve against the dataset folder (or `root`)                           |
| `morphologyZchunkstore` | Next to the TIFF                    | [`.zchunkstore` sidecar](./zchunkstore.md) for the morphology image. Replaces the lookup next to the TIFF       |
| `umap`, `tsne`          | Searched under `analysis/`          | A projection CSV. Replaces the search for that embedding                                                        |

### Atera

All entries are optional. Leave one out to use the path in
`experiment.spatial`, or the standard name when that lists none. Atera
`options` must be empty.

`root` may be a run zipped whole, such as
`"root": "https://host/run_outs.zip"`: paths then name files inside the zip
(see [Zipped runs](./modalities/atera.md#zipped-runs)). Only an Atera
manifest's `root` can be a zip.

| Key                     | Standard name                                     | Notes                                                                                                                         |
| ----------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `experiment`            | `experiment.spatial`                              | Supplies the pixel size and the paths of the other files                                                                      |
| `cells`                 | `cells.zarr.zip`                                  | Cell and nucleus boundaries                                                                                                   |
| `cellFeatureMatrix`     | `cell_feature_matrix.zarr.zip`                    | Required to load                                                                                                              |
| `cscCellFeatureMatrix`  | `csc_cell_feature_matrix.zarr.zip`                | Selected-gene overlays                                                                                                        |
| `transcripts`           | `transcripts.zarr.zip`                            | Exact transcript points for selected genes                                                                                    |
| `binnedTranscripts`     | `binned_transcripts.zarr.zip`                     | Selected-gene transcript density                                                                                              |
| `morphology`            | `images.morphology_2d_filepath` in the experiment | Any OME-TIFF or OME-Zarr image                                                                                                |
| `morphologyZchunkstore` | Next to each TIFF                                 | [`.zchunkstore` sidecar](./zchunkstore.md) covering every `morphology_2d` channel file. Replaces the lookup next to the TIFFs |
| `morphology3d`          | `images.morphology_3d_filepath` in the experiment | The 3D DAPI stack, offered under Image › `Morphology`. Opens without `morphologyZchunkstore`                                  |

### Standard Visium

Standard Visium (v1/v2, 55 µm spots) Space Ranger `count` output. All entries
are optional; `options` must be empty. Files the manifest names must answer
`HEAD`, or detection stops with an error naming the field. Files it leaves out
are probed at their Space Ranger names; a missing tissue image is skipped.
Every file is read whole, so no byte-range support is needed, and gzipped
copies (`.gz`) work. A gzipped `filtered_feature_bc_matrix.h5.gz` is inflated
before it opens and must inflate to no more than the 300 MiB a plain `.h5` may
be.

| Key                      | Standard name                                                                                          | Notes                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `tissuePositions`        | `spatial/tissue_positions.csv`, then `spatial/tissue_positions_list.csv`                               | With or without a header row                                          |
| `scalefactors`           | `spatial/scalefactors_json.json`                                                                       |                                                                       |
| `filteredMatrix`         | `filtered_feature_bc_matrix.h5`, then `filtered_feature_bc_matrix/matrix.mtx.gz`                       | Up to 300 MiB. A `.mtx` or `.mtx.gz` file is read as MEX              |
| `filteredMatrixBarcodes` | Named like a MEX matrix: `matrix.mtx` becomes `barcodes.tsv`, and a `.mtx` extension `.tsv`            | Only for a MEX matrix; naming it makes the matrix MEX                 |
| `filteredMatrixFeatures` | As above, with `features.tsv`, then `genes.tsv`                                                        | As above                                                              |
| `hiresImage`             | `spatial/tissue_hires_image.png`                                                                       | Any image the browser draws; `.png.gz` and `.jpg.gz` are decompressed |
| `lowresImage`            | `spatial/tissue_lowres_image.png`                                                                      | As above                                                              |
| `clusters`               | `analysis/clustering/gene_expression_graphclust/clusters.csv`, then `analysis/clustering/graphclust/…` | `Barcode,Cluster` CSV, shown as the `graphclust` annotation set       |
| `umap`, `tsne`           | `analysis/<kind>/gene_expression_2_components/projection.csv`, then `analysis/<kind>/2_components/…`   | Projection CSV                                                        |
| `pca`                    | `analysis/pca/gene_expression_10_components/projection.csv`, then `analysis/pca/10_components/…`       | The first two components are shown                                    |

GEO publishes each Visium sample's Space Ranger files flat, with the sample
name as a prefix, and gzipped. A manifest hosted anywhere loads them from GEO,
which allows browser reads:

```json
{
  "version": 1,
  "platform": "visium",
  "name": "GSM6592057 (M10)",
  "root": "https://ftp.ncbi.nlm.nih.gov/geo/samples/GSM6592nnn/GSM6592057/suppl/",
  "files": {
    "tissuePositions": "GSM6592057_M10_tissue_positions_list.csv.gz",
    "scalefactors": "GSM6592057_M10_scalefactors_json.json.gz",
    "filteredMatrix": "GSM6592057_M10_filtered_feature_bc_matrix.h5",
    "hiresImage": "GSM6592057_M10_tissue_hires_image.png.gz"
  }
}
```

Most GEO Visium samples have the MEX matrix instead of the `.h5`. Name the
matrix; its barcode and feature lists are found from its name, here
`GSM10040779_barcodes.tsv_MI_ctl.tsv.gz` and
`GSM10040779_features.tsv_MI_ctl.tsv.gz`:

```json
{
  "version": 1,
  "platform": "visium",
  "name": "GSM10040779 (MI_CTL)",
  "root": "https://ftp.ncbi.nlm.nih.gov/geo/samples/GSM10040nnn/GSM10040779/suppl/",
  "files": {
    "tissuePositions": "GSM10040779_tissue_positions_list_MI_ctl.csv.gz",
    "scalefactors": "GSM10040779_scalefactors_json_MI_ctl.json.gz",
    "filteredMatrix": "GSM10040779_matrix.mtx_MI_ctl.mtx.gz",
    "lowresImage": "GSM10040779_tissue_lowres_image_MI_ctl.png.gz"
  }
}
```

That sample's high-res image is a `.tif.gz`, which the browser cannot draw as
a flat image, so only the low-res one is named.

See [Standard Visium](./modalities/visium.md).

### MERSCOPE

A Vizgen MERSCOPE region. All entries are optional; `options` must be empty.
Files the manifest names must answer `HEAD`, or detection stops with an error
naming the field. Files it leaves out are probed at the instrument's names; a
missing boundary file is skipped. The tables and boundaries are read whole, so
they need no byte-range support, and gzipped copies work whatever their names;
the `.vzg` is read by byte range.

| Key              | Standard name                                | Notes                                                                                  |
| ---------------- | -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `cellByGene`     | `cell_by_gene.csv`                           | Up to 300 MiB. vpt writes `<method>_cell_by_gene.csv`                                  |
| `cellMetadata`   | `cell_metadata.csv`                          | Up to 300 MiB, with `center_x` and `center_y`. vpt writes `<method>_cell_metadata.csv` |
| `cellBoundaries` | `cell_boundaries.parquet`                    | GeoParquet with `EntityID` and `ZIndex`. vpt writes `<method>_micron_space.parquet`    |
| `vzg`            | The one `.vzg` the folder's index page lists | The run's Vizualizer zip, read by byte range for the image                             |

A vpt re-segmentation sits next to the instrument's files, so a manifest
picks it:

```json
{
  "version": 1,
  "platform": "merscope",
  "name": "D082 region 0 (Baysor)",
  "root": "https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/376/S-BIAD2376/Files/nsatlas/merfish/202311011251_D082--5-8--11012023_VMSC02301/region_0",
  "files": {
    "cellByGene": "baysor_cell_by_gene.csv",
    "cellMetadata": "baysor_cell_metadata.csv",
    "cellBoundaries": "baysor_micron_space.parquet"
  }
}
```

GEO deposits name every file `<sample>_<name>.gz`, for example
`GSM9427137_EFE_r1_cell_by_gene.csv.gz`. See
[MERSCOPE](./modalities/merscope.md).

### CosMx

One run of NanoString / Bruker CosMx flat files, as AtoMx SIP exports them.
Every file name starts with the run's name, so `exprMat` and `metadata` are
required. `polygons` and `fovPositions`, unless named or `null`, are looked
for beside `exprMat` under its prefix, plain or gzipped. Files the manifest
names must answer `HEAD`. Every file is streamed whole, gzip allowed, so none
needs byte-range support.

| Key            | Name in the export                | Notes                                                                                        |
| -------------- | --------------------------------- | -------------------------------------------------------------------------------------------- |
| `exprMat`      | `<prefix>_exprMat_file.csv`       | Required. Up to 1 GiB of text. Negative-probe and system-control columns are summed per cell |
| `metadata`     | `<prefix>_metadata_file.csv`      | Required. Up to 1 GiB of text, with `CenterX_global_px` and `CenterY_global_px`              |
| `polygons`     | `<prefix>-polygons.csv`           | Cell outlines, one vertex per row                                                            |
| `fovPositions` | `<prefix>_fov_positions_file.csv` | Gives the pixel size when it has `x_global_mm` beside `x_global_px` (AtoMx 1.3+)             |

| Option            | Value                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `micronsPerPixel` | The instrument's pixel size in µm, which scales the global pixel coordinates. Overrides the FOV positions. Without it and without millimetres in the FOV positions, pixels are shown as µm |

The legacy export records no pixel size; the run's ReadMe gives it:

```json
{
  "version": 1,
  "platform": "cosmx",
  "root": "https://ftp.ebi.ac.uk/biostudies/fire/S-BSST/483/S-BSST1483/Files",
  "files": {
    "exprMat": "Run5654_399G0_32G77_exprMat_file.csv",
    "metadata": "Run5654_399G0_32G77_metadata_file.csv"
  },
  "options": { "micronsPerPixel": 0.168 }
}
```

Without a manifest, a run also opens from the address of any of its flat
files. See [CosMx](./modalities/cosmx.md).

### Visium HD

| Key                | Standard name                                          | Notes                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bins`             | The `binned_outputs/square_{002,008,016}um` that exist | A list of `{ "size": 2 \| 8 \| 16, "path": "<bin folder>" }`. Each bin may also set `tissuePositions` (not read for 2 µm), `scalefactors`, `filteredMatrix`                                                                        |
| `featureSlice`     | `feature_slice.h5`                                     |                                                                                                                                                                                                                                    |
| `barcodeMappings`  | `barcode_mappings.parquet`                             |                                                                                                                                                                                                                                    |
| `segmentedOutputs` | The `segmented_outputs/` files that exist              | Keys: `scalefactors`, `filteredMatrix`, `rawMatrix`, `cellSegmentations`, `nucleusSegmentations`, `nucleusInstanceMask`, `graphclustCellSegmentations`, `graphclustNucleusSegmentations`. When set, only the listed files are used |

Within a bin, files default to `<path>/spatial/tissue_positions.parquet`,
`<path>/spatial/scalefactors_json.json`, and
`<path>/filtered_feature_bc_matrix.h5`. The tissue images, barcode and
feature lists, and clusterings are always read from under `<path>`; the UMAP
and t-SNE projections from `<path>/analysis/`, else the root's `analysis/`.
The viewer checks the three bin files with `HEAD` (for 2 µm,
`<path>/filtered_feature_bc_matrix/barcodes.tsv.gz` in place of the positions)
and stops with an error naming the missing file. A manifest listing only a
2 µm bin also needs `featureSlice`, whose spot transform places the bins. Without `bins`, the standard tiers under the manifest root are
probed as usual.

### H5AD, SpatialData, And Image

| Platform      | Key            | Value                                                                                                                                                                                                          |
| ------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `h5ad`        | `h5ad`         | Required. The `.h5ad` file, checked with `HEAD`; or an AnnData Zarr store (zipped too, or written before anndata 0.8 with an `obs` dataframe) or Icechunk repository, whose root metadata must say AnnData     |
| `h5ad`        | `image`        | Optional. An image to show under the cells. See [AnnData With An Image](#anndata-with-an-image)                                                                                                                |
| `h5ad`        | `labels`       | Optional. A segmentation drawn as cell boundaries: a label mask (OME-Zarr, TIFF) or polygons (Parquet, GeoJSON, WKT). See [Labels](./dataset-collections.md#labels) for when `image` can be left out           |
| `spatialdata` | `store`        | Required. The Zarr store root                                                                                                                                                                                  |
| `image`       | `image`        | Required. OME-TIFF, TIFF, QPTIFF, SVS, NDPI, ND2, or OME-Zarr; the type is taken from the path. An ND2 path can end in `#p=N&t=N` to open on a stage position and time point                                   |
| `image`       | `zchunkstore`  | Optional. [`.zchunkstore` sidecar](./zchunkstore.md) for a TIFF `image`, and for its channel files. Replaces the lookup next to the TIFF. Rejected for an OME-Zarr `image`                                     |
| `image`       | `segmentation` | Optional. A segmentation drawn as outlines over the image: a label mask (TIFF, OME-Zarr) or polygons (GeoJSON, WKT, Parquet). See [Imported Segmentations](./image-only-and-geojson.md#imported-segmentations) |

### AnnData With An Image

An AnnData table has no image of its own unless it is Visium. An `h5ad`
manifest can name one, and a segmentation to draw as cell boundaries, such as
the morphology image and label stores WebAtlas publishes next to each
SPCOX section's AnnData Zarr store:

```json
{
  "version": 1,
  "platform": "h5ad",
  "name": "SPCOX Sham-A",
  "root": "https://spco.cog.sanger.ac.uk/SPCOX/",
  "files": {
    "h5ad": "SPCOX-Sham-A-anndata.zarr",
    "image": "SPCOX-Sham-A-raw.zarr",
    "labels": "SPCOX-Sham-A-label.zarr"
  },
  "options": { "coordinates": "image-pixels" }
}
```

`image`, `labels`, `options.coordinates`, `options.labelsFormat`,
`options.labelsCoordinates` and `options.labelColumn` mean what they do in a
[collection entry](./dataset-collections.md#images): the image is the
dataset's image layer, `image-pixels` scales the cell coordinates by the
image's pixel size, and label N of a mask outlines the cell whose label value
is N, from `labelColumn`, the table's SpatialData instance key or label
column, or its obs names. Polygons, such as a Xenium run's
`cell_boundaries.parquet`, each outline the cell their ID names, by
`labelColumn` or whichever obs column or the obs names holds most of the IDs,
and are in `labelsCoordinates`, the cells' units by default
([Labels](./dataset-collections.md#labels)).

`labels` does not need `image`: polygons in micrometres, such as a Xenium
run's `cell_boundaries.parquet`, are drawn without any image, and so is a
mask that records its own pixel size (an OME-Zarr label image with length
units on its axes, or an OME-TIFF with `PhysicalSizeX`). A mask that records
none fails when boundaries load, saying that it needs an `image` to be placed
on, and coordinates in image pixels (`options.coordinates` or
`options.labelsCoordinates`) always need `image`. A collection entry that
names an image or labels replaces the manifest's image and labels, both.

### Image With A Segmentation

An `image` manifest can name a segmentation to draw over the slide, such as
Cellpose masks next to an NDPI:

```json
{
  "version": 1,
  "platform": "image",
  "name": "Kidney H&E with Cellpose",
  "files": {
    "image": "kidney.ndpi",
    "segmentation": "kidney_masks.ome.tif"
  }
}
```

The format comes from the name unless `options.segmentationFormat` sets it,
and polygons are in image pixels unless `options.segmentationCoordinates` is
`micrometers`. A link's `segmentation=` opens in its place; removing it in the
Segmentation section keeps it removed until the dataset is opened again. See
[Imported Segmentations](./image-only-and-geojson.md#imported-segmentations).

## Options

| Platform      | Key                       | Value                                                                                                                                                                                                                                                                                                                          |
| ------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `visium-hd`   | `binSize`                 | `2`, `8`, or `16`: the bin size shown first. Must be one of `bins` when `bins` is set                                                                                                                                                                                                                                          |
| `spatialdata` | `table`                   | Table element name, without `tables/`                                                                                                                                                                                                                                                                                          |
| `spatialdata` | `coordinateSystem`        | Coordinate system to show                                                                                                                                                                                                                                                                                                      |
| `spatialdata` | `image`                   | Image element name, without `images/`                                                                                                                                                                                                                                                                                          |
| `spatialdata` | `micrometersPerUnit`      | µm per coordinate unit, used instead of what the store declares; shown as the `µm per unit` value                                                                                                                                                                                                                              |
| `h5ad`        | `coordinateKey`           | The obsm key holding the cells' coordinates, such as `spatial_aligned`, in place of the first of `X_spatial`, `spatial`, `X_umap`, `umap`, `X_tsne`, `X_tSNE`, `tsne` and `X_pca` the table has. Any matrix with two or more columns; a third column places cells in 3D, as `spatial`'s does. A table without it does not load |
| `h5ad`        | `coordinates`             | `micrometers` (default) or `image-pixels`: what the cell coordinates are in. `image-pixels` needs `files.image`                                                                                                                                                                                                                |
| `h5ad`        | `labelsFormat`            | `label-tiff`, `label-zarr`, `geojson`, `wkt` or `parquet`: the format of `files.labels` when its name does not tell it, which is otherwise read as OME-Zarr                                                                                                                                                                    |
| `h5ad`        | `labelsCoordinates`       | `micrometers` or `image-pixels`: what the polygon coordinates of `files.labels` are in. Defaults to `options.coordinates`. Needs `files.labels`                                                                                                                                                                                |
| `h5ad`        | `labelColumn`             | The obs column holding each cell's label value, or its polygon's ID. Needs `files.labels`                                                                                                                                                                                                                                      |
| `image`       | `segmentationFormat`      | `label-tiff`, `label-zarr`, `geojson`, `wkt` or `parquet`: the format of `files.segmentation` when its name does not tell it                                                                                                                                                                                                   |
| `image`       | `segmentationCoordinates` | `pixels` (default) or `micrometers`: what the segmentation's polygon coordinates are in. Needs `files.segmentation`                                                                                                                                                                                                            |

The SpatialData options are the starting view; the View options controls in
the info drawer start from them. Changing the table clears the coordinate
system, image, and units, because the table's regions decide the coordinate
system. Changing the coordinate system clears the image and units, because
both belong to one coordinate system. Changing the
image keeps the units, and `Auto` returns to the declared or estimated scale.
Other platforms take no options.

## Defaults

Display settings applied each time the dataset loads.

| Key                   | Control                           | Value                                                                                |
| --------------------- | --------------------------------- | ------------------------------------------------------------------------------------ |
| `genes`               | Gene selection                    | Gene names; must match the gene panel exactly, including case                        |
| `colorCellsBy`        | `Cell color`                      | `gene-expression`, `transcript-count`, `cell-area`, `annotations`, `metadata`        |
| `geneColorScale`      | `Gene scale`                      | `gold`, `magma`, `viridis`, `plasma`, `cividis`, `teal`, `rose`, `glasbey`           |
| `geneRange`           | `Gene scale` range                | `[min, max]`, such as `[0, 40]`; `null` is Auto; max may be `"p95"`                  |
| `geneScoreMode`       | `Combine genes`                   | `sum`, `mean`, `z-score`                                                             |
| `cellBoundaries`      | `Cell boundaries`                 | `true` / `false`                                                                     |
| `nucleusBoundaries`   | `Nucleus boundaries`              | `true` / `false`                                                                     |
| `channels`            | Image channel toggles             | Channel names (case-insensitive) or IDs to turn on                                   |
| `channelSettings`     | Image channel colour and contrast | Per channel name (case-insensitive) or ID: `color` and `contrast`. See below         |
| `imageOpacity`        | `Dataset image opacity`           | 0–1                                                                                  |
| `cellFillOpacity`     | `Cell fill opacity`               | 0–1                                                                                  |
| `cellBoundaryOpacity` | `Cell boundary opacity`           | 0–1                                                                                  |
| `cellPointScale`      | `Cell point size`                 | Multiplier above 0, snapped to the slider's steps (0.5–32)                           |
| `transcripts`         | `Show transcripts`                | `true` / `false` (Xenium, Atera)                                                     |
| `imageView`           | Image `View`                      | `2d` / `3d`: `3d` opens an OME-Zarr z-stack in the 3D view                           |
| `cellView`            | Cells `View`                      | `2d` / `3d`: `3d` opens cells placed in 3D in the 3D view                            |
| `customImages`        | Custom image layers               | `[{ "url": path, "opacity": 0–1 }]`; see [Custom Image Layers](#custom-image-layers) |
| `annotationSet`       | `Annotation set`                  | The set's name or ID, as the list shows it, such as `"leiden"`; loaded on open       |
| `view`                | The camera                        | `{ "center": [x, y], "zoom": z }`, from a link's `view=`; see below                  |

How defaults combine with other settings:

- A [shareable URL](./ui-reference.md#shareable-url) for the same dataset wins
  field by field: a link that sets `genes` keeps its genes, and the manifest
  fills in what the link leaves out. The link applies only to the first load.
  The app's links leave out values equal to the manifest's defaults, and
  write a value the user set back to the app default (such as `genes=` with
  no genes), so the manifest does not replace it.
- A value that is not one of the listed options, such as `"colorCellsBy":
"cluster"`, leaves the control at its default and adds a notice under
  Fallbacks, in the info drawer's Data access notes. Type errors, such as a
  string opacity, stop the load.
- `channels` entries that match no channel leave the platform's default
  channels on. An empty list turns every channel off.
- `channelSettings` gives channels a colour, as hex such as `"#5890FF"` (the
  `#` is optional, as OME-Zarr writes colours), and a contrast window,
  `[min, max]` in the image's pixel values (0 to 65535 for a 16-bit image),
  such as `{ "DAPI": { "color": "#5890FF", "contrast": [0, 828] } }`. Each
  setting is optional. A channel with a window is not auto-contrasted when
  the image loads or when it is turned on; its `Auto` button still is. The
  settings apply every time the image loads, from a link too: a link records
  only the colours changed from them (`channelColors`), and no windows. Names
  that match no channel are listed in the log.
- Opacities, `transcripts` and `geneRange` are app-wide controls: they keep
  their value when another dataset without these defaults is loaded next, so
  sections compare on one scale. A link for a dataset whose manifest sets a
  range writes `geneRange=,` once the range is reset to Auto.
- `geneRange` is in the units of the selected `Combine genes` score, so a
  range set for `sum` does not suit `mean` or `z-score`. An Auto end is 0 at
  the bottom and, at the top, the 99th percentile of the scores above 0. Its
  max must be above its min, and above 0 when the min is Auto, or the load
  stops; `[0, null]` fixes only the bottom. Where a set min is not below the
  top that Auto or a percentile gives, for a gene or section, the scale runs
  from 0 there instead.
- A percentile max, such as `[null, "p95"]`, follows the data like Auto but
  at that percentile: each dataset gets its own top, the 95th percentile of
  its selected genes' scores above 0, and cells above it get the top colour.
  Use it to compare where a gene is high across sections whose expression
  levels differ; a number compares the levels themselves. Percentiles run
  from `"p1"` to `"p100"` (the highest score); links write it the same way,
  `geneRange=,p95`.
- `colorCellsBy: "annotations"` takes effect once annotations are loaded.
- `annotationSet` loads that set once the dataset lists its sets, as
  choosing it and pressing `Load Annotations` would. Without `genes` or
  `colorCellsBy` it colours cells by the set. A name is matched to the set's
  ID first, then to its label, ignoring case. One that matches no set adds a
  notice under Fallbacks and leaves the list on None.
- `view` opens the dataset with that camera instead of fitting it to the
  window. It comes from a link's `view=` value, which negates y: `center`
  is its first number and its second with the sign flipped, so y runs down
  as in the data, and `zoom` is its fourth, the deck.gl zoom (0 is one data
  unit per screen pixel, each step doubles it). Open the dataset, frame it
  and copy those numbers from the link. A link with a view, or a section
  stack carrying its camera, wins over it.
- `genes` without `colorCellsBy` colours cells by gene expression. With
  `colorCellsBy` set to another mode, the genes are selected (for transcripts,
  or to switch to later) but cells use that mode. A share link that picks
  another `Cell color` keeps it.

### Custom Image Layers

`customImages` opens more images over the dataset's own, for any platform,
as the Image section's `Custom image URL` does: a Xenium run's focus image
with a post-Xenium H&E, for example.

```json
{
  "version": 1,
  "platform": "xenium",
  "defaults": {
    "customImages": [
      { "url": "post-xenium/he_registered.ome.tif" },
      { "url": "https://cdn.example.org/run-7/if_panel.ome.tif", "opacity": 0.6 }
    ]
  }
}
```

- Each `url` is an OME-TIFF, TIFF, QPTIFF, SVS or OME-Zarr image, resolved
  like a file path, and named once. `opacity` is the layer's opacity slider,
  1 when left out.
- The layers open one at a time, in order, once the dataset is ready. One
  that fails is skipped and the rest still open; the Image section shows the
  error only until the next layer starts.
- Each image is placed by its own pixel size, from the dataset's origin, and
  is not moved, scaled or rotated. A post-Xenium H&E must be registered to
  the morphology image first: resampled to its frame and saved with its pixel
  size (0.2125 µm for Xenium). The alignment CSV Xenium Explorer writes is
  not read.
- A link that lists custom image layers (`customImageUrl=`) opens those in
  place of the manifest's, at the link's opacities. The app's links leave the
  manifest's layers out while they are what is shown, list the layers when
  the user adds or removes one, and write `customImageUrl=` alone when none
  are left, so the manifest's do not return. A link that leaves the layers
  out may still set their opacities (`customImageOpacity=`) and z planes
  (`customImageZ=`), by position.
- An entry names no z plane. A layer that is a z-stack opens on its image's
  default plane, the middle one or the `defaultZ` an OME-Zarr names, and has
  its own `Z plane` slider in the Image section.
- A collection entry that names the manifest opens its layers too, unless
  the entry lists its own
  ([`customImages`](./dataset-collections.md#custom-image-layers)), which
  replace them. A section shown beside the main view shows only its own
  image.

## Errors And Diagnostics

- A manifest that does not validate appears in the Issues list, in the info
  drawer's Diagnostics section, as "Dataset manifest is invalid", with the
  field at fault. One that cannot be read (when entered directly, as the
  gallery examples are) appears as "Dataset manifest could not be read", with
  advice for its HTTP status, or for a request that got no response.
- A file named in the manifest that is missing fails where it is read, and the
  message shows the manifest path and the full URL. For files read by byte
  range, a `404`, or a `403` from a bucket that denies listing, is titled "File
  not found or not readable", so check the path rather than the host's Range
  support.
- `Diagnose Dataset` adds a `Dataset manifest` check and checks the files at
  their manifest locations. With a manifest, a missing `experiment.xenium` or
  Atera `experiment.spatial` is a warning instead of a failure.

## Editor Support

The schema is deployed with the viewer, at `schemas/explorer-manifest.v1.json`
under the viewer's address: for the hosted viewer,
`https://cellgeni.github.io/explorer/schemas/explorer-manifest.v1.json`; for a
deployment at `https://viewer.example.org/xenium/`,
`https://viewer.example.org/xenium/schemas/explorer-manifest.v1.json`. Set
`$schema` to that URL (or a local copy) and editors such as VS Code will
complete field names and flag errors as you type.

The schema catches blank names and paths, unknown fields and values, a
`geneRange` percentile of `p0` or over `p100`, options without the file they
need (such as `options.labelColumn` without `files.labels`), a segmentation
whose extension the viewer does not read without
`options.segmentationFormat`, a `zchunkstore` with an OME-Zarr image, an
`options.binSize` not in `files.bins`, and a bin size listed twice. Like the
viewer, it allows spaces around strings, such as `" mean"`. A file for a newer
`version` is refused for its version first, before any field this viewer does
not know. The viewer checks more when it opens the manifest: a `geneRange` maximum at or
below its minimum, and numbers too large to be finite, such as `1e400`. A
manifest the schema passes can still stop the load, with a message naming the
field.

## How It Works

1. `detectSpatialDataset` (`src/datasets/datasetFactory.ts`) reads the manifest
   (`readDatasetManifest`), validates it with `parseDatasetManifest`, and builds
   the detection from it (`detectFromManifest`). The detection result carries
   the manifest as `manifest`.
2. Detection registers the manifest for the entered URL with
   `setDatasetManifest` (`src/data/datasetFiles.ts`), and clears it when a
   later detection of the same URL finds none. When a later detection finds
   a different manifest, or none, the datasets opened for the URL are dropped
   from every dataset cache (`dropDatasets`, `src/datasets/datasetCache.ts`),
   so the next load reads the new files.
3. Readers receive the entered URL, as before, and ask for files by role:
   `datasetFileUrlFor(baseUrl, 'cells')` returns the manifest URL or the
   standard one, and `datasetFileLabelFor` gives the name used in messages.
   `datasetFileUrl(baseUrl, path)` resolves other relative paths, such as
   Visium HD bin files, against the manifest root and passes URLs through.
4. `useDatasetLifecycle` maps `defaults` onto share-URL fields
   (`manifestDefaultsToShareableState`,
   `src/features/dataset/datasetManifestModel.ts`) and applies them beneath any
   shared link.
5. `spatialDataSelectionFor` returns the viewer's SpatialData selection, or the
   manifest's `options` when there is none.
6. A `visium` manifest's file paths are resolved the same way and passed to
   `createVisiumDataset` (`src/datasets/visiumDataset.ts`).

A sidecar named by `morphologyZchunkstore` or `zchunkstore` reaches `openTiff`
as `zchunkStoreUrl`: `loadMorphologyImage` looks it up with `zchunkStoreUrlFor`
(`src/data/datasetFiles.ts`), and `AteraDataset` and `ImageOnlyDataset` pass it
for the image and, through `openChannelLoader`, for each channel file. It is
the only sidecar URL tried: if it is missing or does not match the TIFF, the
image loads without one, with the fallback notice. If the morphology image
turns out to be OME-Zarr, the sidecar is not used and a fallback notice says
so.

`src/datasets/datasetManifestSchema.test.ts` checks that the JSON Schema and
the parser accept the same fields and values.

## Known Limitations

- Image type comes from the path: an OME-Zarr image needs `.zarr` in its own
  name or in the name of the store it sits in (`sample.zarr/images/he`), or
  is a zipped store ending in `.zip`.
