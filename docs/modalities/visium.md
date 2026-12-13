# Standard Visium Modality

How the viewer reads standard Visium data: Visium v1 and v2 (CytAssist), 55 µm
spots on a 100 µm hexagonal lattice, 6.5 mm and 11 mm capture areas. It reads
two sources the same way:

- a Space Ranger `outs/` folder, and
- an AnnData `.h5ad` that carries the Visium layout in `uns/spatial/<library>`,
  as written by scanpy `read_visium`, squidpy, and CELLxGENE.

Both become platform `visium`. Visium HD has its own page:
[Visium HD](./visium-hd.md). For hosting requirements see
[Host your own data](../host-your-own-data.md#host-your-own-standard-visium-data).

## Detection

### Space Ranger Folder

`detectSpatialDataset` (`src/datasets/datasetFactory.ts`) tries standard
Visium after the `experiment.xenium`, `experiment.spatial`, and root Zarr
metadata probes, and before the Visium HD tiers. A Visium folder makes one
`HEAD` for Visium HD's 8 µm positions file alongside the Zarr probes
([Visium HD › Detection](visium-hd.md#detection)). Six `HEAD` requests run in
parallel (`probeVisiumOutputs`):

| Path                                | Needed                                   |
| ----------------------------------- | ---------------------------------------- |
| `spatial/tissue_positions.csv`      | This or the next one (Space Ranger 2.0+) |
| `spatial/tissue_positions_list.csv` | Space Ranger 1.x name, no header row     |
| `spatial/scalefactors_json.json`    | Yes                                      |
| `filtered_feature_bc_matrix.h5`     | This or the MEX folder                   |
| `spatial/tissue_hires_image.png`    | No; offered as the tissue image if found |
| `spatial/tissue_lowres_image.png`   | No; offered as the tissue image if found |

Without the `.h5`, and only once the positions and scale factors are found,
three more `HEAD` requests look for the MEX copy of the matrix:
`filtered_feature_bc_matrix/matrix.mtx.gz`, `barcodes.tsv.gz`, and
`features.tsv.gz`. All three must answer.

A Visium HD `outs/` folder has none of the root files, so it falls through to
the Visium HD tier probes.

`createSpatialDataset` lazy-imports `createVisiumDataset`
(`src/datasets/visiumDataset.ts`), which returns an `AnnDataH5adDataset` built
from the folder (see [Space Ranger Files](#space-ranger-files)).

### H5AD With `uns/spatial`

A `.h5ad` URL is detected as `h5ad` from its suffix, as before. Whether it is
Visium is only known once the file is read: `readVisiumSource`
(`src/datasets/h5adDataset.ts`) treats it as Visium when

- the coordinates come from `obsm/spatial` or `obsm/X_spatial`, and
- `uns/spatial` has at least one child group with a `scalefactors` or `images`
  group (other children, such as CELLxGENE's `is_single`, are ignored).

`meta().platform` is then `visium`, and the load switches the app to the
Visium platform. Other `.h5ad` files load exactly as described in
[H5AD](./h5ad.md). Tables inside SpatialData and Atera stores are placed by
their store and never take the Visium layout.

### Dataset Manifest

A [dataset manifest](../dataset-manifest.md#standard-visium) with
`"platform": "visium"` can rename or move every Space Ranger file, including
gzipped ones. Files it names must answer `HEAD`; files it leaves out are probed
at their Space Ranger names, and a missing tissue image is left out. This is
how GEO samples load: GEO publishes each sample's Space Ranger files flat and
gzipped, for example `GSM6592057_M10_tissue_positions_list.csv.gz` and
`GSM6592057_M10_tissue_hires_image.png.gz`. A gzipped `.h5` matrix is inflated
in memory before it opens, within the same 300 MiB limit.

A manifest can also name the full-resolution microscope image Space Ranger
was given (`fullresImage`), which Space Ranger does not copy into its output,
so no folder has it: see [Tissue Image](#tissue-image).

Most GEO Visium samples deposit the MEX matrix instead of the `.h5`. A
`filteredMatrix` ending in `.mtx` or `.mtx.gz` is read as MEX, and its barcode
and feature lists are found by name: `matrix.mtx` in the file name becomes
`barcodes.tsv` and `features.tsv` (then Cell Ranger 2's `genes.tsv`), and a
trailing `.mtx` extension becomes `.tsv`. That covers both
`GSM1_matrix.mtx.gz` and GEO's renamed `GSM1_matrix.mtx_sample.mtx.gz`
(`GSM1_barcodes.tsv_sample.tsv.gz`). Lists with other names go in
`filteredMatrixBarcodes` and `filteredMatrixFeatures`; naming either also makes
a matrix without a `.mtx` name read as MEX.

## Space Ranger Files

`readSpaceRangerVisium` (`src/datasets/visiumDataset.ts`) reads the positions,
scale factors, matrix, and analysis files in parallel, then builds an
in-memory AnnData table with the same layout scanpy writes
(`visiumAnnDataTable`). Everything after that is the AnnData reader.

- `spatial/tissue_positions.csv` or `spatial/tissue_positions_list.csv`
  - Required: Yes
  - Library: fetch + gunzip when gzipped
  - What is read: `barcode`, `in_tissue`, `array_row`, `array_col`,
    `pxl_row_in_fullres`, `pxl_col_in_fullres` (header or fixed order)
  - Used for: Spot centres, lattice fit
- `spatial/scalefactors_json.json`
  - Required: Yes
  - Library: fetch + JSON (gzip allowed)
  - What is read: `tissue_hires_scalef`, `tissue_lowres_scalef`,
    `spot_diameter_fullres`, `fiducial_diameter_fullres`, `microns_per_pixel`
  - Used for: Image placement, units
- `filtered_feature_bc_matrix.h5`
  - Required: Yes¹
  - Library: fetch whole file, `h5wasm` in a worker (up to 300 MiB)
  - What is read: `/matrix/barcodes`, `features/{name,id,feature_type}`, `data`,
    `indices`, `indptr`; root `library_ids`, `chemistry_description`,
    `software_version` attributes. Cell Ranger 2 per-genome groups also work
  - Used for: Spots (rows), genes, expression
- `filtered_feature_bc_matrix/matrix.mtx.gz`, `barcodes.tsv.gz`,
  `features.tsv.gz`
  - Required: Yes¹
  - Library: fetch, gunzip, and parse as it streams, in a worker (matrix up to
    300 MiB)
  - What is read: Matrix Market coordinate entries (`integer`, `real`, or
    `pattern`); `software_version` from Space Ranger's `%metadata_json` comment;
    barcodes; feature `id`, `name`, `type` (`id`, `name` in `genes.tsv`)
  - Used for: Spots (rows), genes, expression
- `spatial/tissue_hires_image.png`, `spatial/tissue_lowres_image.png`
  - Required: No
  - Library: `HTMLImageElement`; `.gz` decompressed first
  - What is read: Whole image
  - Used for: Tissue underlay
- The manifest's `fullresImage` (the microscope image Space Ranger was given)
  - Required: No; only a manifest names it
  - Library: the TIFF image reader, by range
  - What is read: Tiles and levels as the view needs them
  - Used for: `Full resolution` tissue underlay
- `analysis/clustering/gene_expression_graphclust/clusters.csv`, then
  `analysis/clustering/graphclust/clusters.csv`
  - Required: No
  - Library: fetch + CSV
  - What is read: `Barcode,Cluster`
  - Used for: `graphclust` annotation set
- `analysis/clustering/gene_expression_kmeans_{k}_clusters/clusters.csv`,
  k from 2 to 10, in the layout graphclust's candidates name
  (`kmeans_{k}_clusters` for Space Ranger 1.x)
  - Required: No
  - Library: HEAD, then fetch + CSV (`src/datasets/visiumKMeans.ts`)
  - What is read: Each file's head as the sets are listed (k = 2 for each
    layout until one answers, then the other eight); a file whole when its
    set is chosen
  - Used for: `kmeans {k}` annotation sets, left out of `All`
- `analysis/{umap,tsne}/gene_expression_2_components/projection.csv`, then
  `…/2_components/…`
  - Required: No
  - Library: fetch + CSV
  - What is read: Barcode and two axes
  - Used for: `X_umap`, `X_tsne` embeddings
- `analysis/pca/gene_expression_10_components/projection.csv`, then
  `…/10_components/…`
  - Required: No
  - Library: fetch + CSV
  - What is read: Barcode and the first two components
  - Used for: `X_pca` embedding

¹ One of the two: the `.h5`, else the MEX folder.

**MEX.** `readFeatureBarcodeMex` (`src/datasets/featureBarcodeMex.ts`) runs in
a worker of its own (`featureBarcodeMex.worker.ts`), as the MERSCOPE tables
do; with a custom fetcher, or if the worker fails, it reads on the main thread.
The matrix body is inflated with `DecompressionStream` and parsed chunk by
chunk straight into the CSR arrays, so the inflated text (about 3 times the
gzipped size) is never held. Space Ranger writes entries sorted by barcode,
then feature, which fills the rows in place; other orders are sorted at the
end. Gzip is recognised from the first two bytes. GEO sample GSM10040779
(11.8 MB gzipped, 36 MB of text, 3.1 M entries) inflates and parses in about
230 ms in Node. The barcode and feature counts must match the matrix size
line. MEX carries no `library_ids` or chemistry, so the library is `visium`.

The table it builds:

- **Rows** are the filtered matrix barcodes that the positions file lists.
  Barcodes it does not list cannot be placed and are left out (logged).
- **obs**: `in_tissue`, `array_row`, `array_col`, `total_counts` (gene
  expression UMIs per spot), `n_genes_by_counts`, and `graphclust` when the
  clusters CSV exists. The numeric columns are `Metadata` colour tracks.
- **var**: feature names as the index, plus `gene_ids` and `feature_types`.
  Every feature type is kept, so Antibody Capture features appear next to
  genes; `total_counts` and `n_genes_by_counts` count `Gene Expression`
  features only, as scanpy's `read_visium` does.
- **X**: the matrix as CSR (10x stores features × barcodes in CSC, which is
  barcodes × features in CSR), with `int64` indices narrowed to `Int32Array`.
- **obsm**: `spatial` as (`pxl_col_in_fullres`, `pxl_row_in_fullres`), and the
  projections that cover every row.
- **uns**: `spatial/<library>/scalefactors` and `metadata`, where `<library>`
  is the matrix's first `library_ids` entry, else `visium`.

Not read: the raw matrix (`.h5` or MEX), `molecule_info.h5`, `diffexp/`, `spatial_enrichment.csv`,
`barcode_fluorescence_intensity.csv`, `cytassist_image.tiff`,
`aligned_fiducials.jpg` and `detected_tissue_image.jpg`. The full-resolution
microscope image is a Space Ranger input, not an output: only a manifest
names it.

## H5AD Layout Read

On top of the [H5AD layout](./h5ad.md#hdf5-layout-read):

- `obsm/spatial` (or `X_spatial`): Spot centres in full-resolution pixels
  (integer or float)
- `obs/array_row`, `obs/array_col`: Array indices for the lattice fit (optional)
- `obs/in_tissue`: Spots with 0 are hidden (optional)
- `obs/library_id` (or `library`, `sample`, or any label column holding only
  library names, such as `spaceranger_id`): Which library each row belongs to
  (only with several libraries)
- `uns/spatial/<library>/scalefactors/*`: Scalar datasets with the Space Ranger
  scale factor names
- `uns/spatial/<library>/images/{hires,lowres}`: `(height, width)` or
  `(height, width, 3 or 4)` arrays
- `uns/spatial/<library>/metadata/{chemistry_description,software_version}`:
  Shown in the info drawer's View options

## Units And Coordinates

Data coordinates are full-resolution pixels × µm per pixel, origin top-left,
y down. `resolveVisiumUnits` (`src/datasets/visiumFormat.ts`) takes the first
of:

1. `microns_per_pixel` in the scale factors (Visium HD writes it; standard
   Visium usually does not).
2. **Spot grid.** A least-squares affine fit of spot pixels against
   `array_row`/`array_col` (`fitGridBasis`). One column index is 50 µm and one
   row 100 × √3 / 2 µm; the two estimates must agree within 5 %, which also
   rejects array indices that are not the Visium lattice.
3. **Spot pitch.** The median nearest-neighbour spot distance as 100 µm
   (`estimateUnitsFromVisiumSpots`), for AnnData without array columns.
4. **Spot diameter.** `spot_diameter_fullres` as 65 µm, the nominal size
   10x documents (60-70 µm). A notice under Fallbacks says distances are
   approximate.
5. Otherwise 1 pixel is shown as 1 µm, with the same notice.

The lattice fit uses every spot of the library, including spots off the
tissue, so the scale does not change with the off-tissue choice.

## Library And Off-Tissue Spots

`readVisiumSource` reads everything a placement needs once (every library's
scale factors, images, and metadata; the pixels; the obs library, `in_tissue`,
and array columns). Each view, `{ libraryId, showOffTissue }`, is a dataset of
its own (`visiumViewDataset`) that places what `placeVisiumView` places on
that one read, so a view never changes in place and the file is not read
again:

- **Off-tissue spots.** Spots with `in_tissue` 0 are hidden by default
  (CELLxGENE files keep all 4,992 or 14,336 array spots; Space Ranger's
  filtered matrix already drops them), unless no spot is marked as under
  tissue. The `Show off-tissue spots` checkbox in Spots › Appearance places
  them.
- **Library.** With several libraries in `uns/spatial` (concatenated
  samples), the default is the first library that an obs library column
  (`library_id`, `library`, or `sample`, else a label column whose values are
  all library names, such as `spaceranger_id`) names; the `Library` select in the
  info drawer's View options picks another. Rows of other libraries are
  hidden, and the library's own scale factors, units, and images are used.
  Without such a column every row is placed with the chosen library's scale
  factors. With one, `collection=` on the file (or the Cells section's
  `Open N Sections` link) lists one dataset per library; see
  [Sections Of One Table](../dataset-collections.md#sections-of-one-table).

Either change goes through the normal load (`handleVisiumViewChange` in
`useVisiumControlsWorkflow`), which re-places spots, refits the view, and
re-runs expression and ROI queries. The dataset instance is cached per URL, so
the file is not downloaded again. Genes, colouring, and layer settings are
carried over from the shareable state; a library change clears the ROI,
because it belongs to another section.

The share link keeps `vimg` (`hires`, `lowres`, or `none`), `vlib` (only with
several libraries), and `voff=1`; a link opened later restores them.

## Spots

- Spots are 55 µm across, the capture area, not the 65 µm
  `spot_diameter_fullres`. Overview points carry the spot area as `cellArea`,
  and the Visium platform adapter sets `trueSizePoints`, so points and
  expression dots keep their physical size at every zoom instead of the usual
  screen-pixel cap.
- `elements(bbox)` returns each placed spot as a 32-sided polygon. These are
  the `Cell boundaries` layer, off by default; when on, outlined spots replace
  the points and fill when colouring by genes, annotations, or metadata.
- Selected-gene expression, annotations, metadata tracks, embeddings, the
  selected-spot profile, and ROI queries are the [H5AD read
  paths](./h5ad.md#feature-read-paths) over spots.

## Tissue Image

The high- and low-res images are `ImageSource`s of kind `flat`: one image
drawn under the spots by `MorphologyCanvas`, image pixel `p` at
`p / tissue_<kind>_scalef × µm per pixel`.

- **Space Ranger.** The hires PNG URL, else the lowres one. A URL ending in
  `.gz` is fetched, decompressed with `DecompressionStream`, and drawn from an
  object URL.
- **H5AD.** `tissueImage(kind)` reads the `uns` array once and encodes it as an
  uncompressed 24-bit BMP object URL (`encodeImageArrayAsBmp`): uint8 as is,
  0-1 floats (scanpy's `read_visium` keeps matplotlib's floats) × 255, other
  ranges scaled to their maximum. Alpha is dropped and grayscale is repeated
  into RGB.
- An image needs its `tissue_<kind>_scalef`; without it the image is not
  offered.
- **Full resolution** (plan 14). The microscope image a manifest names in
  `fullresImage` is the image the spots' pixel coordinates are in, so it is a
  pyramid image (kind `pyramid`) opened by the TIFF reader at the dataset's
  micrometres per pixel from the top-left corner, whatever pixel size the
  file states, with its channels and contrast as for other images. Only a
  TIFF takes that placement: another format is refused with a message rather
  than drawn at its own scale. It is opened once for every view of the file.
  `High-res` stays the default; `Full resolution` is chosen in the select or
  with `vimg=fullres`.
- The Image section's `Tissue image` select switches between `High-res`,
  `Low-res`, and `None` in place (`useVisiumControlsWorkflow`); to or from
  `Full resolution` it reloads the view, as a library change does, without
  reading the files again. Each library's images are encoded once, shared by
  every view of the file (off-tissue spots, other libraries), and released
  when the file's dataset is closed.

## Load Sequence

`loadVisiumDataset` (`src/features/app-shell/datasetPlatformLoads.ts`), or
`loadH5adDataset` for a Visium `.h5ad`:

1. Opens the dataset for the library and off-tissue choice of a shared link
   or a view change (the `visiumView` option of `cachedSpatialDataset`), and
   sets that view for the URL (`setVisiumView`) once the load replaces the
   dataset on screen, so reads by URL alone keep going to the view on screen
   until then. Space Ranger: sets the platform to `visium`. H5AD: sets
   `h5ad`, reads the file, and switches to `visium` when `visiumSummary()` is
   not null.
2. Logs the library, spot count, and units, and raises the units notice when
   the scale is approximate.
3. Fills the Visium controls in the info drawer and layer panel
   (`visiumControlReady`).
4. Runs the shared AnnData overview (spots, genes, annotation sets, embedding
   options, metadata tracks). `Cell boundaries` defaults to off.
5. If `Tissue image` is enabled, loads the shared image choice, else high-res,
   else low-res, else the full-resolution image, in the background: a flat
   image directly, the full-resolution image as other datasets' pyramid
   images are.

Gating is in `VISIUM_PLATFORM_ADAPTER`
(`src/features/app-shell/platformAdapter.ts`): AnnData workflows, spot
outlines from `dataset.elements(bbox)`, true-size points, embeddings labelled
`spots`, and the Magic Lens, which counts spots; transcripts and nucleus
boundaries are off.

## Diagnostics

`runVisiumDiagnostics` (`src/data/datasetDiagnostics.ts`) checks the positions
and scale factors with `GET`, the filtered matrix (and a MEX matrix's barcode
and feature lists) and both tissue images with `HEAD` (the matrix fails above
300 MiB), a manifest's full-resolution image with a one-byte Range request, and the graph-based clusters and UMAP CSVs as optional, each at the
first path the viewer would read. When none can be read, the warning gives the
first path's error and names the other paths. No Range support is needed
but for a full-resolution image: every other standard Visium file is read
whole. A Visium `.h5ad` gets the H5AD diagnostics.

## Source Files

- `src/datasets/visiumFormat.ts`: File names, MEX list names, scale factors,
  positions, units, spot rings, clusters CSV, BMP
- `src/datasets/visiumDataset.ts`: Space Ranger reader, 10x HDF5 matrix,
  in-memory AnnData table
- `src/datasets/featureBarcodeMex.ts`, `featureBarcodeMexWorker.ts`: Streaming
  Matrix Market parser, MEX lists, worker client
- `src/datasets/h5adDataset.ts`: `uns/spatial` placement, spots, tissue images,
  in-memory AnnData source
- `src/datasets/datasetFactory.ts`: Folder and manifest detection, construction
- `src/features/app-shell/datasetPlatformLoads.ts`,
  `useVisiumControlsWorkflow.ts`: Load sequence; image, library, and off-tissue
  changes
- `src/features/app-shell/platformAdapter.ts`: `VISIUM_PLATFORM_ADAPTER`
- `src/features/dataset/visiumModel.ts`,
  `src/features/sections/DatasetInfoBlocks.tsx`: `Visium dataset` panel, tissue
  image and off-tissue controls
- `src/data/datasetDiagnostics.ts`: `runVisiumDiagnostics`

## Known Limitations

- `spaceranger aggr` output (one `spatial/<library>/` folder per sample and
  `aggr_tissue_positions.csv`) is not detected; use one sample's `count`
  output, or a manifest per sample.
- A multi-library `.h5ad` shows one library at a time.
- The Space Ranger filtered matrix is read whole, up to 300 MiB. A Visium
  `.h5ad` is read like any H5AD: up to 64 MiB downloaded whole, larger files
  by range, and a kerchunk reference or Icechunk repository only for a file
  over 300 MiB that cannot be read by range (see
  [Large H5AD files](../h5ad-reference.md)). CELLxGENE Visium files are often
  large only because of a full-resolution image in `uns`, which a range read
  or a reference leaves unread.
- The full-resolution microscope image is shown only when a Space Ranger
  manifest names it, and only as a TIFF; a Visium `.h5ad` cannot name one,
  and a full-resolution array in `uns/spatial/<library>/images` (CELLxGENE
  writes one) is not read.
- Of `analysis/`, the graph-based and k-means clusterings and the
  projections are read; differential expression and
  `spatial_enrichment.csv` are not.
- Antibody Capture features are listed with genes; a name shared with a gene
  gets a `-2` suffix.
