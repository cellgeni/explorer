# Data Contracts

## 5.1 Xenium Output (Read As-Is; Never Require Preprocessing)

Reference: 10x "Understanding Xenium Outputs".

- `experiment.xenium`
  - Reader: fetch JSON
  - Use: Panel, chemistry, pixel size (0.2125 µm), software version, and the
    file manifest (morphology paths)
- `cells.parquet`
  - Reader: hyparquet, DuckDB
  - Use: Centroids, `cell_area`, `nucleus_area`, `transcript_counts`,
    `file_row_number`
- `cell_boundaries.parquet`
  - Reader: DuckDB (Range)
  - Use: Polygon vertices per `cell_id`
- `nucleus_boundaries.parquet`
  - Reader: DuckDB (Range)
  - Use: Nucleus polygons per `cell_id` and `label_id` ([Phase
    17](phases/17-xenium-nucleus-boundaries.md))
- `transcripts.parquet`
  - Reader: DuckDB (Range)
  - Use: Per-transcript `cell_id`, `feature_name`, x/y/z, `qv`,
    `overlaps_nucleus`, `is_gene`
- `transcripts.zarr.zip`
  - Reader: zarrita
  - Use: Native transcript LOD: `/grids` pyramid and level-0 tiles;
    `/density/gene` (selected genes, 15.1-J)
- `cell_feature_matrix.zarr.zip`
  - Reader: zarrita
  - Use: Per-cell sparse counts (CSC or feature-major)
- `cell_feature_matrix.h5`
  - Reader: h5wasm
  - Use: Same matrix; fallback
- `analysis.zarr.zip`
  - Reader: zarrita
  - Use: Clustering
- `analysis/{umap,tsne}/…/projection.csv`
  - Reader: fetch CSV
  - Use: UMAP / t-SNE
- `gene_panel.json`
  - Reader: fetch JSON
  - Use: Full gene list, so genes can be picked before any selection
- `morphology_focus/morphology_focus_000N.ome.tif`
  - Reader: geotiff + OpenJPEG
  - Use: Multi-channel focus images
- `morphology_mip.ome.tif` / `morphology.ome.tif`
  - Reader: geotiff + OpenJPEG
  - Use: DAPI MIP / Z-stack (`Z plane` selector)
- `.zchunkstore`
  - Reader: fetch JSON
  - Use: Precomputed TIFF tile byte ranges
- `metrics_summary.csv`
  - Reader: papaparse
  - Use: QC display: Run metrics in the info drawer (`src/data/runMetrics.ts`),
    parsed with `src/utils/csv.ts`

Rules to encode once:

- **Coordinates.** Micrometres, origin top-left, Y down (px = µm / 0.2125).
  deck.gl `OrthographicView` with `flipY: false` is Y-up, so Y is negated. All
  conversions live in `coords.ts`.
- **Cell IDs.** Parquet uses a shifted-hex string; the matrix Zarr uses a
  `[prefix, suffix]` uint32 pair. The codec must round-trip, tested against a
  real pair. `transcripts.parquet` gives a transcript outside every cell the
  `cell_id` `UNASSIGNED` (XOA 1.3 and later) or null (earlier). Both read as
  no cell (`transcriptCellId`), and an ROI transcript CSV leaves its `cell_id`
  empty.
- **Scope.** `cells-only` and `spatial` transcript scopes differ by design
  (extracellular transcripts). Keep both and label them clearly.
- **Features.** Exclude `NegControlProbe`, `NegControlCodeword`, `BLANK`,
  `UnassignedCodeword`, `antisense`, and `Deprecated` from genes. Keep them for
  QC.
- **Sizes.** Buffer `cells.parquet`. Range-read `cell_boundaries.parquet` and
  `transcripts.parquet`.

Facts verified on the demo dataset:

- `morphology_mip.ome.tif` is missing; the loader uses
  `morphology_focus/morphology_focus_0000.ome.tif`, which has 9 pyramid levels.
- OME-XML channels: DAPI, ATP1A1/CD45/E-Cadherin, 18S, and alphaSMA/Vimentin.
- `cells.parquet` is ZSTD-compressed.
- The cell-feature matrix may expose only feature-major arrays, without the
  `csc` group.
- Level-0 `transcripts.zarr.zip` tiles expose location, gene/codeword identity,
  ID, quality score, validity/status, UUID, and gene offsets. They have no
  per-transcript cell assignment. There is no `/density/codeword` group.
- A cold Zarr read for even one cell can take about 20 s, because the cost is
  opening the feature-matrix path, not the sample size.
- `cells.zarr.zip` and `cell_feature_matrix.*` cannot give per-transcript cell
  assignment.

## 5.2 Visium HD Output (Space Ranger `outs/`)

10x references:

- [Understanding Space Ranger outputs](https://www.10xgenomics.com/support/software/space-ranger/latest/analysis/outputs/output-overview)
- [Segmented outputs](https://www.10xgenomics.com/support/software/space-ranger/latest/analysis/outputs/segmented-outputs)
- [Feature Slice H5](https://www.10xgenomics.com/support/software/space-ranger/latest/analysis/outputs/space-ranger-feature-slice-h5)

The binned `filtered_feature_bc_matrix.h5` is a standard matrix output, but
interactive selected-gene overlays should use `feature_slice.h5`. 10x documents
it as the Visium HD path for fast single- or multi-gene 2 µm slices that can be
binned to 8 or 16 µm.

Facts probed on the reference dataset:

- Top-level entries: `binned_outputs/`, `segmented_outputs/`, `spatial/`,
  `barcode_mappings.parquet`, `feature_slice.h5`, `metrics_summary.csv`,
  `molecule_info.h5`, `probe_set.csv`, `web_summary.html`
- `tissue_positions.parquet` size (16 / 8 / 2 µm): 3.3 MB / 11.3 MB / 171.2 MB;
  one row group each, so no row-group pruning
- Position schema: `barcode`, `in_tissue`, `array_row`, `array_col`,
  `pxl_row_in_fullres`, `pxl_col_in_fullres`
- `filtered_feature_bc_matrix.h5` size (16 / 8 / 2 µm): 121.6 MB / 160.3 MB /
  236.5 MB
- Filtered barcodes (16 / 8 / 2 µm): 54,504 / 215,320 / 3,443,936; 18,085 gene
  features
- `feature_slice.h5`: 503.2 MB, Range-readable
- `barcode_mappings.parquet`: 109.8 MB; 11,222,500 rows in 1,123 row groups;
  `square_002um`, `square_008um`, `square_016um`, `cell_id`, `in_nucleus`,
  `in_cell`
- `molecule_info.h5`: 989.0 MB
- Tissue images: High-res 6000 × 5143 (37.6 MB); low-res 600 × 514 (230.7 KB)
- Root `spatial/scalefactors_json.json`: Returns 404. Use the binned or
  segmented scalefactors
- Binned `scalefactors_json.json`: `microns_per_pixel = 0.22133875377751464`;
  `spot_diameter_fullres` 72.287 / 36.144 / 9.036 px
- Segmented `scalefactors_json.json`: Same image scale fields; no `bin_size_um`
  or `spot_diameter_fullres`
- Missing scalefactor fields: This dataset omits
  `tissue_hires_image_width`/`height`
- 16 µm array → full-res transform: Affine with a small residual: column step
  (row px +0.2023, col px −72.2784); row step (row px +72.2785, col px +0.2035)

Matrix Market sidecars are larger than the H5 files, so they are not a usable
interactive fallback.

Segmented-output files named by Space Ranger 4.1: `cell_segmentations.geojson`,
`nucleus_segmentations.geojson`, `nucleus_instance_mask.tiff`,
`graphclust_annotated_cell_segmentations.geojson`,
`graphclust_annotated_nucleus_segmentations.geojson`, and the feature-cell
matrices.

## 5.3 AnnData H5AD

- `/obs`: cell IDs and observations. Categorical and string columns are
  annotation tracks. Numeric columns are parsed as continuous tracks, shown
  as Cell Info values and offered as `Metadata` colour tracks. Category sidecars
  such as `/obs/__categories/leiden` are supported. Boolean columns load as 0/1
  on every backend.
- `/var`: gene names.
- `/X`: expression, `n_obs × n_vars`. Dense, CSR, or CSC.
- `/obsm`: coordinates. The first present key of `X_spatial`, `spatial`,
  `X_umap`, `umap`, `X_tsne`, `X_tSNE`, `tsne`, `X_pca` is used, as
  micrometres. Fail with a schema error if none is usable or a value is not
  finite. Valid numeric 2D `obsm` matrices named as embeddings (`X_<name>`,
  or a bare `spatial`, `umap`, `tsne` or `pca`) are offered as embeddings.
  A manifest or collection can declare the coordinates `image-pixels` of an
  attached image instead of micrometres (Phases 11 and 20).
- Duplicate or missing obs/var names are normalized deterministically.
- **Size gate.** Files up to 64 MiB are downloaded whole and opened with
  h5wasm in an H5 file worker. Larger files, and files of unknown size, are
  opened by that worker from their URL and read by range (since 2026-11-17):
  only `X`, `obs`, `var`, `obsm`, `uns/spatial` and `uns/spatialdata_attrs`
  are walked, and `/X` is read whole. A host that ignores Range gets the file
  downloaded whole, up to 300 MiB (314,572,800 bytes). Over 300 MiB the file
  is read by range too, and `/X` stays lazy (sliced per request) when it
  decodes to more than 300 MiB. Only when it cannot be read by range is a
  sibling `DATASET.h5ad.json` reference, read with the Zarrita
  `ReferenceStore`, or a sibling `DATASET.h5ad.icechunk` repository, read
  with `icechunk-js`, used instead.
  `scripts/make_h5ad_reference.py` writes either reference. The H5AD URL's
  query string is carried to the reference URL, so presigned URLs need a
  matching presigned reference.
- **AnnData Zarr stores** (2026-11-14): a Zarr v2 or v3 store whose root has
  `encoding-type: anndata` is read through zarrita, from consolidated
  metadata when present, else by walking `X`, `obs`, `var`, `obsm` and
  `uns/spatial`. A dense `/X` whose chunks holding one cell decode to over
  256 MiB gives no cell profiles or ROI gene stats.
- Planned, not done: `/layers/*` and `/raw/X` as selectable expression sources.

## 5.4 Image-Only Sources (Phase 8)

- Direct `.ome.tif`, `.ome.tiff`, `.tif`, and `.tiff` URLs, plus `.qptiff`,
  `.svs`, and `.ndpi`, each read in its own layout by the TIFF loader
  (Phases 13, 16, and 19), and Zenodo's form of each, `<name>/content`. A
  multi-file OME-TIFF on Zenodo finds its other files at their own
  `…/files/<name>/content`.
- TIFF pyramid levels are `SubIFDs` of the base image (or top-level IFDs for
  QPTIFF, SVS, NDPI, and page pyramids), with 8- or 16-bit samples and 1, 3,
  or 4 samples per pixel. Stripped levels are read in bands of whole rows
  (`src/tiff/strips.ts`); NDPI levels in bands of whole JPEG MCU rows,
  decoded in blocks of restart intervals (`src/tiff/ndpi.ts`), with IFDs
  read at their 64-bit offsets (`src/tiff/ndpiDirectory.ts`), so files over
  4 GB open too (since 2026-12-11).
- Direct `.nd2` URLs, and Zenodo's `.nd2/content` ones (Nikon NIS-Elements,
  format versions 2 and 3, frames uncompressed or with lossless compression,
  8- or 16-bit samples), are read by their own loader
  (`src/nd2/nd2Loader.ts`, Phase 31): one level, tiles cut from bands of
  whole rows (a compressed frame inflated whole), a loader per channel, time,
  z and stage position loops as planes, one position at a time (`Position`,
  `p=` in the link, `#p=N` on the image URL). Pixel size from `dCalibration`
  (default 1).
- Direct `.czi` URLs, and Zenodo's `.czi/content` ones (Zeiss ZEN), are read
  by their own loader (`src/czi/cziLoader.ts`, Phase 39) when every channel,
  z plane, time point and scene is one full-resolution subblock, uncompressed,
  JPEG, LZW or Zstandard (Zstd0, Zstd1 with or without its byte split), of
  Gray8, Gray16, Bgr24 or Bgr48 pixels, in one file: one level, tiles cut
  from bands of whole rows (a compressed subblock decoded whole), a loader
  per channel, z, time and scenes as planes (`#c=`, `#z=`, `#t=`, `#p=`), and
  3D volume levels the loader makes from whole planes. Pixel size and z step
  from the metadata's `Scaling` (default 1 µm); names, dyes, colours and
  display windows from `Information` and `DisplaySetting`.
- Direct `.lif` URLs, and Zenodo's `.lif/content` ones (Leica LAS X and LAS
  AF), are read by their own loader (`src/lif/lifLoader.ts`, Phase 40): the
  XML lists the images, whose memory blocks follow one another in the XML
  tree's order; images of unsigned 8- to 16-bit samples, uncompressed, with
  channels planar or interleaved, open one at a time (`#image=N`, `Image`),
  with z, time and tiles as planes (`#c=`, `#z=`, `#t=`, `#p=`), one level,
  tiles cut from bands of whole rows, and 3D volume levels the loader makes
  from whole planes. Pixel size and z step from the dimensions' `Length` in
  metres over one fewer elements (default 1 µm); channel colours from
  `LUTName`, names from `DyeName`; samples tagged red, green and blue in one
  pixel as one RGB channel. Images of floating-point, 32-bit or packed
  samples, and line scans, are left out with a notice.
- Direct `.png`, `.jpg`, `.jpeg` and `.jfif` URLs, and Zenodo's `/content`
  ones, are read by their own loader (`src/raster/rasterLoader.ts`, Phase
  42): the file read whole in a worker, its format from its first bytes,
  refused over 256 MiB decoded; PNG decoded by the app (8- and 16-bit,
  palettes, Adam7), JPEG by the browser or, for 12-bit and where the browser
  cannot, the app's sequential decoder; the Exif orientation applied; halved
  levels made in memory, tiles cut from them. Grey is one `Grey` channel,
  colour one `RGB` (or `RGBA`) channel. 1 µm per pixel always: the
  resolution the file records (pHYs, JFIF, Exif) is named in a notice, not
  used.
- BigDataViewer `.xml` URLs (not `.ome.xml`), and Zenodo's `.xml/content`
  ones: SpimData 0.2 with a `bdv.hdf5`, `bdv.n5`, `bdv.n5.cloud` or
  `bdv.multimg.zarr` image loader (Phase 38). Each group of setups alike in size, voxel size, pyramid
  and type is an image, presented as OME-Zarr 0.4 (`src/bdv/bdvDataset.ts`)
  over the HDF5 reader (`src/hdf5/`), the N5 folder's files
  (`src/bdv/bdvN5.ts`) or the views' OME-Zarr images (`src/bdv/bdvZarr.ts`): `t`, `p` (tiles, angles, illuminations) and `c` axes
  where there is more than one, levels from `s{SS}/resolutions` (N5: the
  setup group's `downsamplingFactors`; OME-Zarr: the multiscales' scales),
  cells from `t{TTTTT}/s{SS}/{level}/cells` (N5: the blocks of
  `setup{S}/timepoint{T}/s{L}`; OME-Zarr: the view's chunks at its channel
  and time indices), partitions from the XML. µm per voxel from
  the setup's `voxelSize`; `#image=N` picks an image. Files the XML names
  must be on its host. An `.h5` URL opens through the `<name>.xml` beside it
  that names it, else from its `s{SS}` and `t{TTTTT}` groups alone (setups
  as channels, 1 µm per pixel); other `.h5` files are not images.
- µm/px comes from OME-XML `PhysicalSizeX` (default 0.2125). `Channel@Color` is
  a signed 32-bit RGBA integer with red in the high byte (`3e1a8d5`).
- Extent is image dimensions × microns per pixel.
- Codecs: JPEG 2000 through OpenJPEG; uncompressed and no-predictor LZW built
  in; everything else (LZW with predictor, JPEG, Deflate, PackBits, LERC, Zstd,
  WebP) through geotiff.js decoders. Planar (separate-plane) tiles are supported
  (`0d67e06`).

## 5.5 OME-Zarr Images (Phase 9)

- Zarr v2 or v3; `multiscales[0]` from `attrs.ome` (OME-Zarr 0.5) or `attrs`.
  `x` and `y` axes are required. Z planes are chosen with the `Z plane`
  control, starting at `omero.rdefs.defaultZ` or the middle plane. Time
  points (an axis named `t` or typed `time`) are chosen with `Time point`,
  starting at `#t=N`, `defaultT` or 0 (Phase 28). A bioformats2raw store opens
  its first series.
- Label images (SpatialData `labels`, AnnData attached labels, imported
  OME-Zarr masks) with an axis named `z`, or named `t` or typed `time`, read
  the image's z plane and time point, clamped to their own length and scaled
  on a level downsampled along the axis. An imported mask's z planes are
  stretched over the image's instead, as its x and y are. Other axes read
  index 0 (Phase 28).
- µm/px is the product of multiscale and dataset `scale` values for `x`, with
  unit conversion; a missing scale gives 1 µm/px.
- `omero.channels` gives names, colours, and windows. An image without a `c`
  axis is one grayscale channel. Three channels with no omero data, or
  labelled or coloured red, green, and blue, are native RGB.
- Tile size is the x/y chunk shape; chunks over 512 px are served as virtual
  tiles that share one decoded chunk.

## 5.6 SpatialData Stores (Phase 10)

- The root is SpatialData when `spatialdata_attrs` is present and none of
  `coordinateTransformations`, `encoding-type`, `multiscales`, or `ome` is (so a
  URL to `…/images/<name>` opens as a plain OME-Zarr image).
- A `.zip` URL is a zipped store. Its root is the shallowest folder in the zip
  holding Zarr root metadata. Besides `spatialdata_attrs`, a zipped root is
  SpatialData when it holds `images`, `labels`, `points`, `shapes`, or
  `tables` groups and its attributes do not mark an image or AnnData, because
  some writers leave root attributes out.
- An unzipped store with no root attributes (early spatialdata wrote only a
  `.zgroup`) is SpatialData when its consolidated metadata lists those groups
  and its root attributes there do not mark an image or AnnData; this is looked
  for last, as for AnnData written before 0.8.
- Consolidated metadata is required.
- Elements are `<kind>/<name>` groups under `images`, `labels`, `points`,
  `shapes`, and `tables`. Supported transforms: `identity`, `scale`,
  `translation`, `affine`, `mapAxis` (x/y swaps), and `sequence`.
- One table is shown: the first annotating a shapes element, else a labels
  element, else the first table. `region`, `region_key`, and `instance_key` come
  from `spatialdata_attrs`.
- One coordinate system is shown: ranked by table regions placed in it, then
  whether it holds an image, then element count, then the name `global`.
- One image is shown: the highest resolution of those whose affine can be
  undone. An affine that only scales, flips, or swaps x and y drops off-axis
  terms under 1e-4 of the scale and is drawn as axis-aligned tiles; a
  rotated or sheared one is kept whole and drawn turned.
- Nuclei: a non-region shapes element named like `nucleus_boundaries`,
  matched to table rows through the region shapes' instance ids.
- Shapes: `shapes.parquet` (GeoParquet or WKB; Point, Polygon, MultiPolygon).
  Points become circles from the `radius` column. Polygons keep every ring of
  every part (outer rings and holes), read from WKB into a `Float32Array`.
- Labels: rows are placed from `obsm` through the labels transform, else at
  their labels' centroids from one pass over a level of at most 32 million
  pixels, and cell outlines are traced from the label raster on demand. A
  chosen shapes element (`cellShapes`) can place and outline them instead,
  matched by the table's instance ids to its index.
- Points: the first points element placed in the coordinate system, read
  whole from `points.parquet` (Dask parts, or one file) when it holds at most
  5,000,000 points. Columns are only those spatialdata defines: x, y and z
  from the element's `axes`, and the columns `spatialdata_attrs` names as
  `feature_key` and `instance_key`.
- Not read: extra images, extra points elements, and extra tables.

## 5.7 Dataset Manifest (Phase 11)

- Optional `explorer.json` in the dataset folder, or any `.json` URL entered
  directly (except Zarr `zarr.json`). Full reference:
  [`docs/dataset-manifest.md`](../dataset-manifest.md); schema:
  [`public/schemas/explorer-manifest.v1.json`](../../public/schemas/explorer-manifest.v1.json).
- Required: `version: 1` and `platform`. Optional: `name`, `description`,
  `root`, `files`, `options`, `defaults`.
- `files` maps each standard file to another relative path or http(s) URL;
  files left out keep their standard names. H5AD, SpatialData, and image
  manifests must name their one source file.
- `options`: Visium HD `binSize`; SpatialData `table`, `coordinateSystem`,
  `image`, `micrometersPerUnit`; H5AD `coordinates`, `labelsFormat`,
  `labelsCoordinates` and `labelColumn`.
- H5AD manifests may also name an `image` and `labels`: a mask (OME-Zarr or
  TIFF) or polygons (Parquet, GeoJSON, WKT) matched to cells by ID, and
  `files.h5ad` may be an AnnData Zarr store or an Icechunk repository.
- `defaults`: genes, cell colour, gene scale, range and score, boundary
  toggles, image channels, three opacities, cell point size, and the
  transcript overlay. A shared link's own fields take precedence.
- Validation is strict: unknown fields and wrong types are errors. A probed
  file that is missing, not JSON, or has neither `platform` nor `version` means
  no manifest.

## 5.8 Dataset Collection (Phase 20)

- A JSON file opened with `collection=<url>`. Full reference:
  [`docs/dataset-collections.md`](../dataset-collections.md); schema:
  [`public/schemas/explorer-collection.v1.json`](../../public/schemas/explorer-collection.v1.json).
- Each entry is anything `dataset=` opens (a folder, file, store or
  manifest), with an optional `name` and `group`. An AnnData entry may add
  `image`, `labels`, `coordinates`, `labelsFormat`, `labelsCoordinates` and
  `labelColumn`, as an H5AD manifest does.
- Optional `defaults` use the manifest's cross-dataset keys (genes, cell
  colour, gene scale, range and score, cell point size) and apply to the first
  dataset opened.
- Validation is strict, with the manifest's field checks.
