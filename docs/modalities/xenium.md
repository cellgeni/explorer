# Xenium Modality

How the viewer detects and reads a 10x Xenium Onboard Analysis (XOA) output
folder. For hosting requirements see
[Host your own data](../host-your-own-data.md#host-your-own-xenium-data); for
the cell-feature matrix decision see
[Cell-feature matrix compatibility](../cell-feature-matrix-compatibility.md).

## Detection

`detectSpatialDataset` (`src/datasets/datasetFactory.ts`) first rules out
`.h5ad`, Zarr, and TIFF/NDPI URLs by their shape. For any other URL, it first
reads the folder's index page (`GET <base>/`), which only some hosts serve; then
`GET <base>/explorer.json` and `HEAD <base>/experiment.xenium` run together
(15 s timeout), skipping any file the index page does not list (see
[Architecture](../architecture.md#1-detection)). A
[dataset manifest](../dataset-manifest.md) in `explorer.json` decides the
platform and can relocate every file below. Otherwise a `2xx` for
`experiment.xenium` means Xenium; its body is not read at detection time. Any
other status, a network error, or a timeout moves on to the other platforms'
probes, in the order [Architecture](../architecture.md#1-detection) lists.

### Zipped Runs

A Xenium output folder zipped whole, such as `<run>_outs.zip`, opens from its
URL, as an [Atera run zipped whole](atera.md#zipped-runs) does: when the zip
holds no Zarr store, detection reads its directory, takes the shallowest
folder holding `experiment.xenium` as the run's, and registers it, so
`<zip url>/cells.parquet` names that file in the zip. An `explorer.json` in
the run's folder is read as a folder's manifest, and a manifest's `root` may
name such a zip. Since 2026-12-11 the readers that run in workers read from
the zip too: the cells overview and other workers wrap their `fetch` with the
registered folders the page posts them, the H5 matrix worker reads a stored
`cell_feature_matrix.h5` from its local header's offset, and DuckDB is told
where `cells.parquet` and the boundary files lie in the zip before each query
(see [Zipped run folders](../architecture.md#http-requirements-in-code)).

Only stored entries can be read in parts. A zip whose `cells.parquet` or
`cell_feature_matrix.h5` is deflated is refused at detection, with advice to
zip with `zip -0 -r`; other deflated files are read whole, and ranges of them
only under 32 MiB, so a deflated morphology TIFF fails when its tiles load.
GEO GSM7780153 (XOA 1.0.1, 9.9 GB), the one public Xenium zip found, deflates
everything but its four `*.zarr.zip`, and is refused.

The file names below are the standard ones. Readers ask for each file by role
(`datasetFileUrlFor(baseUrl, 'cells')`, `src/data/datasetFiles.ts`), which
returns the manifest's location when there is one.

Unlike the other platforms, the Xenium load step (`loadXeniumDataset`)
calls free functions in `src/data/` (`loadDatasetOverview`, `loadGenePanel`,
`loadMorphologyImage`, …) rather than going through one `SpatialDataset`
instance. Those functions share `XeniumDataset` instances from
`src/data/xeniumDatasetCache.ts`: `cachedXeniumDataset` for gene expression,
ROI cells and gene statistics, annotations and warm-up, and
`cachedXeniumTranscriptDataset` for transcripts. Viewport boundaries use the
factory's `cachedSpatialDataset` instance. Each instance has its own DuckDB
client, which runs one query at a time, so the split keeps one kind of query
from waiting behind another (see
[4.6](../plan/decisions.md#46-data-source-abstraction--capability-based)).

## Files Read

- `experiment.xenium`
  - Required: Yes, without a dataset manifest
  - Read by: Detection; `readXeniumExperimentMetadata`;
    `loadMorphologyImageCandidatesFromManifest`
  - Library: fetch + JSON
  - What is read: Pixel size (`pixel_size`, `pixel_size_um`, …); morphology
    image paths (`*_filepath(s)` keys)
  - Used for: Detection, `meta()` units, image choice
- `cells.parquet`
  - Required: Yes
  - Read by: `readCellsOverviewInWorker` (`cellsOverviewWorker.ts`); DuckDB in
    `xeniumDatasetReaders.ts`
  - Library: `hyparquet`; DuckDB-WASM
  - What is read: `cell_id`, `x_centroid`, `y_centroid`, `transcript_counts`,
    `cell_area`, optional `nucleus_count`, `segmentation_method`;
    `file_row_number` for matrix rows
  - Used for: First paint, viewport cell sets, ROI cells, transcript estimates
- `cell_boundaries.parquet`
  - Required: Optional
  - Read by: `readXeniumBoundaryElements`
  - Library: DuckDB-WASM
  - What is read: `cell_id`, `vertex_x`, `vertex_y`
  - Used for: Cell polygons, selected-cell shape metrics
- `nucleus_boundaries.parquet`
  - Required: Optional
  - Read by: `readXeniumNucleusBoundaryElements`
  - Library: DuckDB-WASM
  - What is read: `cell_id`, `vertex_x`, `vertex_y`, `label_id`
  - Used for: Nucleus polygons
- `cell_feature_matrix.zarr.zip`
  - Required: For expression
  - Read by: `src/data/gex.ts` (`gexFromCellFeatureMatrixZarrSelectedGenes`,
    `gexFromCellFeatureMatrixZarrRows`)
  - Library: `zarrita` + `ZipFileStore` over a cached range reader
  - What is read: `cell_features` attrs (`feature_keys`, `feature_types`),
    `cell_id`, CSC `csc/{indptr,indices,data}`, feature-major
    `indptr/indices/data`
  - Used for: Gene overlay, ROI genes, cell details, Magic Lens, annotation
    row→cell mapping
- `cell_feature_matrix.h5`
  - Required: Fallback, or for expression where the manifest declares the
    Zarr matrix absent
  - Read by: `gexFromCellFeatureMatrixH5`; without the Zarr matrix also
    `selectedGeneRowsFromCellFeatureMatrixH5`,
    `geneValuesFromCellFeatureMatrixH5`, `cellFeatureMatrixH5GeneNames`
  - Library: `h5wasm` in a worker, read by range
  - What is read:
    `/matrix/{barcodes,features/name,features/feature_type,indptr,indices,data}`;
    `data` integer or float
  - Used for: ROI genes, cell details, Magic Lens when Zarr has no CSC arrays;
    without the Zarr matrix, also the gene overlay, Plots, the gene list and
    annotation row→cell mapping (see [Runs without the Zarr
    matrix](#runs-without-the-zarr-matrix))
- `transcripts.zarr.zip`
  - Required: Optional
  - Read by: `src/data/transcriptZarr.ts`
  - Library: `zarrita` + `ZipFileStore`
  - What is read: Root `gene_names`, `codeword_gene_names`, `fov_names`;
    `gene_category`'s `is_gene` column; `grids` attrs and
    `grids/<level>/<tile>` arrays (`location`, `gene_identity`, `id`,
    `quality_score`, `valid`)
  - Used for: Density squares, exact points, selected-cell z distribution,
    gene-panel fallback
- `transcripts.parquet`
  - Required: Optional
  - Read by: `readXeniumTranscripts*` (`xeniumDatasetReaders.ts`)
  - Library: DuckDB-WASM
  - What is read: `transcript_id`, `cell_id`, `feature_name`, `x/y/z_location`,
    `qv`, `fov_name`, `overlaps_nucleus`, `nucleus_distance`, `is_gene`
  - Used for: Exact-point fallback, cell IDs for Zarr points, ROI transcript CSV
- `gene_panel.json`
  - Required: Optional
  - Read by: `loadGenePanel` (`src/data/genePanel.ts`)
  - Library: fetch + JSON
  - What is read: `targets`/`genes` entries, gene features only
  - Used for: Gene search list
- `analysis.zarr.zip`
  - Required: Optional
  - Read by: `readAnalysisZarrAnnotation*` (`src/data/analysisAnnotations.ts`)
  - Library: `zarrita` + `ZipFileStore`
  - What is read: `cell_groups` attrs and `cell_groups/<i>/{indptr,indices}`
  - Used for: Built-in clusterings
- `analysis/{umap,tsne}/{gene_expression_2_components,2_components,}/projection.csv`
  - Required: Optional
  - Read by: `loadDatasetAnalysisEmbeddings` (`src/data/analysisEmbeddings.ts`)
  - Library: fetch + CSV
  - What is read: Barcode/cell-id column plus two axis columns
  - Used for: UMAP / t-SNE panel
- Morphology OME-TIFF from `experiment.xenium` or the dataset manifest
  - Required: Optional
  - Read by: `loadMorphologyImage` (`src/data/morphologyImage.ts`) → `openTiff`
  - Library: `geotiff` + range tile reads
  - What is read: OME-XML, SubIFD pyramid, tiles
  - Used for: Image layer, channels, viewer µm/px
- `.zchunkstore` sidecar
  - Required: Optional
  - Read by: `loadZchunkStorePyramidOptions` (`src/tiff/zchunkStore.ts`)
  - Library: fetch + JSON
  - What is read: Precomputed tile offsets
  - Used for: Faster TIFF open

`metrics_summary.csv` is shown under Run metrics in the info drawer, read
when opened ([Run Metrics](../ui-reference/info-drawer.md#run-metrics)). Not read:
`analysis/clustering/*` CSVs, `cells.zarr.zip`, and `aux_outputs/`.

A run zipped whole does not open as a dataset (see
[Atera zipped runs](./atera.md#zipped-runs)), but `Browse Store` on the zip
lists its files, and `Browse File` opens its `cell_feature_matrix.h5` in place
by range when the zip stores it uncompressed
([Browsing An HDF5 File](../user-guide.md#browsing-an-hdf5-file)).

XOA does not write `.zchunkstore` sidecars, and none is needed. One can save a
few requests when opening the focus images; see
[TIFF tile-offset sidecars](../zchunkstore.md).

## Coordinates And Units

- Data coordinates are the micrometre centroids and vertices from the Parquet
  files.
- The viewer's slide extent is the bounding box of the overview cells.
- The viewer's µm/px comes from the morphology image's OME-XML
  `PhysicalSizeX` (default 0.2125). `XeniumDataset.meta()` reads the pixel size
  from `experiment.xenium` instead, but nothing reads the units it returns:
  the outline loaders call `meta()` only for the platform, capabilities and
  segmentations.
- Cell IDs must match `/^[a-p]{8}-\d+$/` (`asCellId`, `src/data/cellid.ts`);
  integer cell IDs from very old output are rejected.

## Load Sequence

`loadXeniumDataset` (`src/features/app-shell/datasetPlatformLoads.ts`) sets
the platform to `xenium` (cell boundaries on and nucleus boundaries off by
default), then:

1. Starts, without waiting:
   - dataset warmup (`warmDatasetForRoi`, `src/data/datasetWarmup.ts`): range
     probes, Parquet footer prefetch, DuckDB client start, and a check for CSC
     arrays in the matrix (a missing CSC group shows the Matrix Warning);
   - `loadGenePanel`;
   - `loadAnnotationGroups` (`analysis.zarr.zip` group names).
2. Awaits `loadDatasetOverview` (`src/data/datasetOverview.ts`): range probe on
   `cells.parquet`, then a cells overview worker reads every row's overview
   columns with `hyparquet` (`src/data/cellsOverviewWorker.ts`). Missing
   optional columns are retried without them; low-level decode errors fall
   back to DuckDB. A file without `x_centroid`, `y_centroid` or
   `transcript_counts` fails naming the column. Rows are counted from the row
   groups, not the footer's total, which some writers get wrong.
3. Renders the overview. Every cell is uploaded to the GPU once
   (`createCellPointLayer` with packed arrays, `src/rendering/cellPointStyle.ts`)
   and the GPU draws a fixed-rank sample of them, sized to the performance
   budget's `overviewRenderCellLimit` (75k / 150k / 250k) against the cells in
   view, so panning does not rebuild the layer.
4. If `Morphology image` is enabled, loads the image in the background.

## Feature Read Paths

### Viewport Cell Boundaries

`shouldLoadBoundaryPolygons` (`src/rendering/boundaryViewport.ts`) loads
polygons when zoom ≥ −0.25 or the visible overview cell count is below
`Boundary limit` (1–250,000; default 2,500 on compact devices, 100,000
otherwise; 50,000 before outlines were simplified for the zoom). Sets of
250,000 vertices or more (about 10,000 cells) are drawn simplified while
zoomed out ([Rendering](../architecture.md#6-rendering)). A request covers the view plus up to a quarter of its width and
height on each side, less when the padded box would hold more cells than the
limit (`paddedBoundaryBbox`). `boundaryRequestCovers` reads nothing while the
view stays inside that box and is not zoomed in by a level or more, and reads
again otherwise; the box quantized to 50 µm only names the request. A view
over the limit reads nothing: a pan keeps the outlines already read, and
zooming out past the limit clears them. A reader that finds the padded box
over the limit (a label mask) while the view is under it is asked for the
view's own box. One DuckDB query selects cells whose centroid is within the
bbox ± 75 µm and their vertices within the bbox ±
max(5% of its width, 150 µm), then rings with fewer than 3 vertices are
dropped.

The query returns a row per cell, its vertices as lists in file order. They
are gathered as `{r, x, y}` structs, `r` being the file row, sorted with
`list_sort`. An ordered aggregate, `list(vertex_x ORDER BY file_row_number)`,
gives the same lists, but took about 40 KB of DuckDB's memory an outline of
25 vertices. DuckDB-WASM has 3.1 GiB: about 65,000 outlines fitted and
73,000 did not. On the demo, cell outlines failed with an out-of-memory error
at a `Boundary limit` of 100,000 (72,942 cells); they load in about 11 s now.
The sorted lists need a tenth of the memory or less
([Xenium Outline Queries In Less Memory](../plan/phases/optimization-pass/2026-11-26-xenium-outline-queries-in-less-memory.md)).

`vertex_x` and `vertex_y` are FLOAT, so the vertex bounds are cast to FLOAT
(`betweenSql`, `src/data/gexSelection.ts`). DuckDB casts a FLOAT column
compared with DOUBLE parameters and then cannot skip row groups by their
statistics. Measured on the demo on 2026-11-12 with DuckDB's file cache off,
the cast took a cold Cell-card boundary query from 103 requests, 96 MB of the
109 MB file and 25.1 s to 38 requests, 35 MB and 7.1 s. Queries on
`transcripts.parquet` cast their `x_location` and `y_location` bounds the same
way. `cells.parquet` centroids are DOUBLE and are compared as they are.

### Nucleus Boundaries

The Cells section offers `Nucleus boundaries` only when the file is there:
`meta()` sends one `HEAD` for it beside its extent query, and leaves the
nucleus segmentation out when the folder's listing omits the file or the
host answers 404 or 403 (S3's answer for a missing key). Any other answer, or
none, keeps it, and drawing it names the failure.

`Nucleus boundaries` reads `nucleus_boundaries.parquet` under the same load
rule, bbox, and vertex margin as cell outlines, through
`XeniumDataset.segmentationElements('nucleus', bbox)` and
`readXeniumNucleusBoundaryElements`. Nuclei are picked by their own
vertices: a nucleus is kept when the mean of its vertices is within the
bbox ± 75 µm, so the query reads no `cells.parquet`. Vertices are read at
least 75 µm beyond that, so no nucleus kept is cut short at the edge of the
read. The file has the same columns as
`cell_boundaries.parquet`, plus `label_id`, which tells apart the nuclei of
one cell (about 3.5% of the demo's cells have more than one). Rows are
grouped by `cell_id` and `label_id`. A cell's first nucleus keeps the cell
ID, and later ones are `<cell_id>#nucleus-N`; each nucleus also names its
cell (segmentation metadata `cellId`). A file without `label_id` (XOA 1.x;
the column came with XOA 2.0) is read again without it, and each cell's
vertices form one nucleus. Queries started before the first one finds the
column missing retry the same way. The file is Range-probed before the first
query, so a missing file shows a boundary error that names it.

Cell and nucleus outlines are separate requests (`useViewportDataWorkflow.ts`),
each with its own loading task, error, and log line (`Cell boundaries ready:`
and `Nucleus boundaries ready:`). Each layer is drawn when its query returns,
and a failed nucleus read leaves the cell outlines in place. Each checkbox
reads only its own outline type: with `Cell boundaries` off no cell query
runs (`cellBoundaryLoadingEnabled` in `platformAdapter.ts`). Unticking a
checkbox stops that layer's request but keeps the outlines it already read,
so ticking it again in the same area reads nothing. Both queries share the
viewport `XeniumDataset`, whose DuckDB instance runs one query at a time, so
with both on and cold the nuclei arrive after the cells. A DuckDB client of
their own drew the nuclei alongside the cells, but the two downloads then
shared the host and the cell outlines, on by default, arrived 2.7–5.9 s
later, so it was not adopted (O12 in the optimization pass).

Measured on the demo on 2026-11-26 with both outline types on and cold, at
the fourth zoom step (66,835 cells), three runs of each build alternating.
Times are the app's Log lines, from the request to the outlines being ready:

| Ready            | Before      | Now         |
| ---------------- | ----------- | ----------- |
| Cell outlines    | 13.2–14.5 s | 10.9–12.5 s |
| Nucleus outlines | 23.1–25.3 s | 17.8–19.9 s |

Nuclei are drawn as a blue layer that can be hovered and clicked. The tooltip
shows the nucleus ID, its place among its cell's nuclei in view (`2 of 3`),
the cell ID, vertices, and area. A click selects the nucleus's cell, as a
click elsewhere in the cell does, and the Cell card then lists the cell's
nuclei in view with their area and circularity.

Measured on the demo on 2026-11-17 in headless Chromium with Metal WebGL, at
a 1280 × 800 view of about 4,560 cells and nuclei. Times run from the request
to the outlines being drawn:

| Case                           | Cells                       | Nuclei                      |
| ------------------------------ | --------------------------- | --------------------------- |
| Both, cold                     | 15.8 s (20 requests, 16 MB) | 21.9 s (19 requests, 15 MB) |
| Each checkbox off and on again | Not queried                 | Not queried                 |
| Nuclei only, cold              | Not queried                 | 13.7 s                      |

Before the split, measured on 2026-11-13 with the same setup at about 4,300
cells and nuclei, both outline types were drawn together once both queries
finished, and each checkbox read both again from DuckDB's file cache:

| Case              | Cells                      | Nuclei                       |
| ----------------- | -------------------------- | ---------------------------- |
| Cells only, cold  | 9.9 s (20 requests, 16 MB) | —                            |
| Nuclei added      | 0.45 s (cached)            | 4.0 s (19 requests, 15 MB)   |
| Cells turned off  | Not queried                | 0.46 s (cached)              |
| Nuclei only, cold | Not queried                | 13.0 s                       |
| Both, cold        | 12.9 s                     | 17.2 s (waits for the cells) |

The cold times include starting DuckDB and reading `cells.parquet` for the
centroid filter, which nucleus queries read until 2026-11-26. A cold nucleus
query reads 15 MB of the 99.6 MB file, since the FLOAT-cast vertex bounds
prune row groups.

### Selected-Gene Expression

1. `planGeneExpressionLod` (`src/data/geneExpressionLod.ts`) picks a mode from
   the `Expression detail` control and the viewport:
   - `all-cells`: whole slide, every cell.
   - `exact-region`: the padded viewport, when ≤ 50,000 cells are visible.
   - Auto: `all-cells` for datasets of up to 500,000 cells. Larger datasets
     use `overview-sampled` (whole slide) when zoomed far out or more than
     100,000 cells are visible, `exact` when ≤ 50,000 are visible, otherwise
     `sampled`. Only cells with expression are returned, so sampled requests
     read every cell in the box.
   - Auto on Visium HD (`planVisiumHdGeneExpressionLod`), at any size:
     `all-cells` at zoom −1.25 or lower, otherwise `exact` over the padded
     viewport, never sampled.
   - Viewport reads are padded: `exact` and `exact-region` by up to a quarter
     of the view on each side (less as the view nears 50,000 cells), `sampled`
     by a fifth. The box bounds the read, with no cell limit. The request key
     (`geneExpressionRequestKey`) leaves out the view's position, and
     `geneExpressionReadCovers` reads again only when the view leaves the box
     read.
2. `loadDatasetGeneExpression` (`src/data/geneExpression.ts`) range-probes the
   matrix. For up to 32 genes it first lists the genes' expressing rows from
   the feature-major arrays (`selectedGeneRowsFromCellFeatureMatrixZarr`), then
   takes the cells in the box and joins them by row. The arrays are opened
   together, every gene's pointers come from one read, and a gene's indices
   and data are read together, with the cell IDs alongside; genes are read one
   at a time, since neighbours often share a chunk. A few rows are checked by
   `cell_id`; if `cells.parquet` and the matrix do not list cells in the same
   order, it falls back to step 3.
3. Otherwise it takes the cells in the box and calls
   `gexFromCellFeatureMatrixZarrSelectedGenes`, which uses the CSC group when
   it exists and the request has ≤ 2,000 cells or > 32 genes, and per-gene
   feature-major slices otherwise. Byte ranges are coalesced and fetched 8 at a
   time.
4. A cell's score is the sum of the selected genes' counts.

The cells in the box come from the overview the app holds
(`xeniumOverviewCells`, `src/features/roi/roiOverviewCells.ts`): every row of
`cells.parquet` in row order, so a cell's index is its row in the file and in
the matrix, found through the viewer's bucket index
(`overviewCellIndicesInBbox`, `src/rendering/overviewCellIndex.ts`). The Log's
`Viewport cell query` stage says `from the overview`; it takes 0–2 ms on the
demo, where DuckDB's query of `cells.parquet` took 75–277 ms with its file
cache warm and 1.8–2.9 s for the first. Collection previews, which open their
datasets themselves, still query DuckDB
([B3](../plan/phases/optimization-pass/2026-12-02-selections-and-overlay-cells-from-the-overview.md)).

`cell_feature_matrix.h5` is used for the overlay only where the manifest
declares the Zarr matrix absent (see below).

### Runs Without The Zarr Matrix

Some deposits keep only the Parquet files, `cell_feature_matrix.h5` and the
image: BioImage Archive S-BIAD3797, for example, has six files per section
under prefixed names, with no `gene_panel.json`, `transcripts.zarr.zip` or
`cell_feature_matrix.zarr.zip`. A dataset manifest names the files and
declares those three `null`, and expression then comes from the H5:

- The gene list is its gene features (`/matrix/features`, by
  `feature_type`), sorted as `gene_panel.json`'s are.
- The 10x matrix is stored by cell, so one gene's cells take a scan of every
  value. The first gene read keeps `data`, `indices` and `indptr` in the H5
  worker (`keepCsr`, as an H5AD's CSR `/X` is kept), and each gene is then a
  scan there (`csrGeneValues`). The overlay joins the rows to cells as the
  Zarr's feature-major rows are, or by barcode where `cells.parquet` is in
  another order.
- Plots reads the same columns. Its estimate is every value and index until
  the worker keeps the matrix, then nothing, so collection previews over the
  32 MiB budget show the size instead of reading it.
- ROI gene stats and cell details read the H5 by cell, with no fallback
  notice; the Zarr matrix is neither probed nor warmed up.
- Annotation sets from `analysis.zarr.zip` map rows to cells by the H5's
  barcodes.

On S-BIAD3797 from EBI (2026-12-07), the first gene took 16 s after the
cells on a 99,024-cell section (12 MB file) and 51 s on the largest (258,910
cells, 75.9 million values, 97 MB); a further gene took under 2 s.

### Transcripts

Capabilities are checked lazily, when the overlay is on or the Transcripts
section is open (`loadDatasetTranscriptCapabilities`,
`src/data/datasetTranscripts.ts`). Once the check has read the
`transcripts.zarr.zip` metadata, the visible transcript estimate sums the
level-0 tile counts (`grid_number_objects`) in the viewport
(`estimateTranscriptZarrViewportCount`). A tile at the viewport's edge counts
the share of its cells' `transcript_counts` whose centroids are in view
(`transcriptTileWeights`, indexed once per cell list), or the share of its
area in view when it holds no counted cell. On the demo, over 400 random
113 × 71 µm views in two blocks of four tiles each, the estimate came within
1.1% of the transcripts in view in brain tissue and 8.5% in a sparse block
(medians; 90% of views within 3.5% and 22%), where the share of area came
within 5.5% and 22% (90% within 39% and 62%). Each exact read also tallies
the rows of the whole tiles it scans by QV and whether they call a gene
(`transcriptZarrPassShare`). Once 10,000 rows are tallied, the estimate is
scaled by the share that `Min QV` and `Gene-only calls` keep; before that it
counts every transcript (87–89% pass the defaults in the demo tiles above).
Without a Zarr, or before its metadata loads, it is the sum of overview
`transcript_counts` in the viewport. `planTranscriptLod` then chooses density
or exact points.

- **Density, all transcripts.** With the All features filter, or no genes
  selected, `loadTranscriptZarrAggregates` picks the finest Zarr grid level
  with at most 1,500 visible tiles and draws one square per tile, using
  `grid_number_objects` from metadata (no chunk reads). Only level 0 counts
  every transcript: each coarser level keeps a sample (on the demo, level 1
  76% and level 7 0.95% of the 554.7 million), so its squares are labelled
  `Sampled count` with the level's share (`sampledShare`). Colours are scaled
  to the level's largest square, so they are unaffected. Without
  `transcripts.zarr.zip`, density falls back to cell-summary bins built from
  overview counts.
- **Density, selected genes.** With the Selected genes filter and genes
  chosen, the squares count only those genes, from `density/gene`: a CSR
  matrix over 10 µm cells (`rows`, `cols`, `grid_size`, `origin`,
  `gene_names`) stored gene by gene, so `indptr[gene × rows + row]` starts a
  gene's row. Each gene's entries for the whole slide are contiguous, so a
  gene is read once, whole, and kept in memory (up to 8 million entries,
  least recently used genes first out); later views of the same genes read
  nothing. The first use also reads `indptr` (one chunk, 10 MB compressed and
  75 MB in memory on the demo), which stays in memory.
  - Squares are the finest power-of-two multiple of 10 µm whose occupied
    squares number at most 1,500. Colours are scaled to the largest square
    on the slide at that size, so they do not change while panning. A square
    the view's edge cuts counts all its cells, so its count does not change
    either; the transcript count in view counts only the cells in view.
  - Each square keeps each gene's count and the count-weighted centre of its
    10 µm cells, for the hover card and gene markers.
  - A request whose new genes span more than 32 data chunks reads nothing and
    says so (`TRANSCRIPT_GENE_DENSITY_CHUNK_LIMIT`). Measured on the demo
    (whole slide, Node, Sanger bucket): 1 gene 0.2 s and 2.2 MB, 8 genes
    0.5 s and 11 MB, 25 genes 1.9 s and 56 MB; views from memory take 3–14
    ms. A chunk pair is about 2.3 MB, so the limit is about 75 MB, or about
    30 genes.
  - Outputs without `density/gene` show all-transcript squares and say so.
    A `density/gene` read that fails is an error, not a missing
    `density/gene`, and the next view reads it again.
  - Auto still switches to exact points on the all-transcript estimate,
    because exact reads scan every transcript in the view whatever the
    filter.
  - Before Phase 15.1-J (2026-11) the reader indexed `density/gene` row by
    row, so its selected-gene squares counted the wrong cells; that path was
    hidden in June 2026.
- **Exact.** `loadTranscriptZarrViewport` reads the level-0 tiles that
  intersect the viewport and filters by `valid`, `Min QV`, bbox,
  `Gene-only calls`, and the feature filter, stopping at the budget. A tile
  without `valid` or `codeword_identity` is read without them; a failed read
  of either fails the view. `gene_names` also names the run's control probes
  and deprecated codewords (10,029 entries for the demo's 5,001 genes), so
  `Gene-only calls` keeps an entry only where the root `gene_category` array
  (a row per entry, its columns named in `column_names`) marks it `is_gene`,
  as the Parquet's `is_gene` does; a file without that column keeps every
  named entry. The gene list read from the Zarr (`loadTranscriptZarrGenePanel`,
  where there is no `gene_panel.json`) takes the same column. Since
  2026-12-11: before, a 100 µm box on the demo kept 133 more transcripts at
  QV ≥ 20 than the Parquet's `is_gene` rows (107 deprecated codewords, 25
  genomic control probes, 1 negative control codeword); now both give
  76,378. Cell IDs
  are then added from `transcripts.parquet` (1.5 s deadline), matching each
  point to the row in the same field of view whose `transcript_id` has the
  same low 32 bits. The Zarr's `id` holds those bits and the index of the
  field of view in `fov_names`; the high 32 bits are 0x10000 plus that index
  (checked on XOA 1.7.1 and the demo's newer output), and the point then shows
  the full `transcript_id`. Before 2026-11 the join compared the low bits
  with the full ID, so no Zarr point got its cell. Without the
  Zarr, DuckDB queries `transcripts.parquet` directly. If the estimate is ≥ 80%
  of `Exact budget`, the user must press `Load exact viewport`.

### Cells And Transcripts In 3D

A run whose morphology image is a z-stack shows it in 3D (Image › `View` ›
`3D`), and the 3D view draws the run's cells and transcripts with the volume
([how they are placed](./image/3d-view.md),
[controls](../ui-reference/canvas.md#3d-view)). The z-stack is an OME-TIFF opened as
the image, or an OME-Zarr that a [manifest](../dataset-manifest.md) names as
`morphology`. The points are placed in the dataset image's volume, not in a
custom layer's.

- Cells have no z: `z_centroid` of `cells.parquet` is not read, so each cell
  is a ball on the z plane the 2D view shows (`Z plane`), and the 3D view
  says so.
- Transcripts are drawn at their z location, in micrometres from the first
  plane's near face. They are the exact points the 2D view read for its
  region, with its `Min QV`, `Gene-only calls`, selected genes and
  `Exact budget`. Where the 2D view shows density squares, none are drawn.
- Checked on a synthetic run (900 cells, 17,000 transcripts, an eight-plane
  OME-Zarr with structures at known z): each gene's transcripts lay in the
  structure at their z, behind the cells' plane or in front of it.

### A Selection's Transcripts In 3D

The Selection card's `View in 3D` ([plan 36](../plan/phases/36-region-transcripts-3d.md),
[controls](../ui-reference/canvas.md#3d-selection-view)) reads the selection's
transcripts from `transcripts.parquet`, with no image needed: the Zarr's
tiles hold x, y and z but no cell, and the Parquet holds `cell_id` and
`z_location` for every transcript (`UNASSIGNED` is no cell).
`XeniumDataset.transcriptsInRegion` runs one query, on the transcript
reader's own DuckDB client as `Export Transcripts` does: the box's
`BETWEEN` bounds (cast to FLOAT, so row groups are skipped), `ST_Within` for
a lasso, `qv >=`, `is_gene` and the gene filter, `LIMIT` one over the
budget and no `ORDER BY`. Over the budget, two more queries: a `count(*)`
with the same filter, and a reservoir sample of the budget
(`USING SAMPLE reservoir(N ROWS) REPEATABLE (36)`) of the filtered rows, so
the view shows an even sample, the same each time, rather than the first
rows in file order, which come a field of view at a time and, within one,
grouped by gene. A 200 µm box (`roi=box:1203,1820,1403,2020`, 306,340
transcripts at QV ≥ 20 over two fields of view) took 14.7 s and 38.6 MB:
the first 100,000 rows held 4,412 of its 4,950 genes and missed parts of
the box (97 of its 20 µm squares), the sample 4,566 genes in 112 squares. The cells' outlines come from the boundary reader
the 2D view uses, and with `Nuclei` on their nuclei from
`nucleus_boundaries.parquet`, each kept by its `cell_id` (a cell with two
nuclei has both drawn). On the 100 µm box below, the nuclei took 2.6 s and
18 requests for 14.2 MB.

A run without `transcripts.parquet` has the selection read from
`transcripts.zarr.zip` (`loadDatasetRegionTranscripts`), whose level-0 tiles
hold each transcript's `location` (x, y and z), gene and QV but no cell
(`cell_id` and `overlaps_nucleus` are only in the Parquet). The Parquet is
taken as missing where the manifest declares it `null`, the folder's listing
leaves it out, or a `HEAD` for it is answered 404 or 403; any other answer
keeps the Parquet read, which says what failed. The view says the cells are
not known and colours by gene; no transcript is placed in a cell by its
outline. On the demo, with a manifest declaring the Parquet `null`, the same
100 µm box gave 76,511 transcripts in 9.3 s from 54 requests for 22.6 MB of
the Zarr: the Parquet's 76,378 genes and 133 rows its `is_gene` leaves out
(107 deprecated codewords, 25 genomic control probes, 1 negative control
codeword). That was measured before the Zarr reader took `is_gene` from
`gene_category` (above); with it, `Gene-only calls` leaves those 133 out of
the Zarr's read too.

Measured 2026-12-02 on the demo, headless Chromium on the Mac's GPU: a 100 ×
100 µm box in the brain (`roi=box:1253,1870,1353,1970`) held 76,378
transcripts at QV ≥ 20 in 373 cells (444 unassigned), z 12.1–27.4 µm. The
view was ready 5.4 s after `View in 3D`, starting DuckDB included, after 36
requests for 16.2 MB of `transcripts.parquet`; opened again, 1.1 s. A 60 µm
box (28,544 transcripts, 145 cells) opened from a link in 15 s with the
dataset's own load. The same query in DuckDB from Python gave the same
76,378 transcripts, 444 unassigned, 373 cells and z range.

### Annotations And Embeddings

- `analysis.zarr.zip` groupings load on demand; matrix row indices are mapped
  to cell IDs through the matrix `cell_id` array, which the gene reads keep
  for the session. Labels drop the `gene_expression_` prefix and `_clusters`
  suffix. Both zips are read as the matrix is (a one-byte GET where HEAD is
  refused, the persistent byte-range cache), and the groupings of "All" are
  read together.
- `cell_groups/<i>/indptr` comes in two layouts, told apart by the group
  count in `group_names`. XOA 4 writes CSR offsets (groups + 1). XOA 1 to 3
  write one start per group, and the last group runs to the end of
  `indices`. XOA 2 and 3 size `indices` to every cell and pad it with zeros
  after the clustered rows (906 on the demo, whose graphclust Cluster 25 has
  812 cells), so trailing zeros after the last group's first row are dropped.
  Rows ascend within each group in every version checked.
- Embedding CSVs are tried in order; the first usable UMAP and t-SNE files win.
  A path is missing when it answers 404 or 403, the folder index leaves it
  out, or the request fails on a host that hides its error responses; any
  other error fails the load, so the panel offers to try again. A row with an
  empty coordinate is left out. A projection the dataset manifest names
  replaces the search for its kind, and a notice says when it is missing or
  has no usable rows.

### Plots Panel

- `geneValues(genes)` reads each gene's slice of the feature-major
  `cell_features/indices` and `data` in `cell_feature_matrix.zarr.zip`, four
  genes at a time, after reading `cell_features/indptr` once
  (`geneValuesFromCellFeatureMatrixZarr`, `src/data/gex.ts`). Gene names
  match in any case, as in the gene list. Where two gene features share a
  name, Plots and the map's gene colours both read the first.
- Row IDs are the `cell_features/cell_id` integer pairs, made text in the
  plot worker (`xeniumCellIdText`), so a selection's and a set's cell IDs
  join to matrix rows by ID. On the demo (1.4 million cells), SNAP25 by the
  graph clusters plots 0.7 s after the clusters load, with no main-thread
  task over 200 ms beyond the load's own.
- Without a readable `cell_feature_matrix.zarr.zip`, the panel fails with a
  message naming the file; the H5 is read only where the manifest declares
  the Zarr matrix absent.

### Selected Cell

- Gene profile: `loadRoiGeneStats` for one cell (CSC Zarr, else H5).
- Boundary and shape metrics: a boundary query around the cell.
- Z-axis distribution: `loadDatasetCellTranscriptDistribution`
  (`src/data/datasetCellTranscripts.ts`) reads Zarr transcripts in the cell's bbox,
  keeps those inside the polygon, and builds 16 bins. Needs
  `transcripts.zarr.zip`.

### ROI

- Cells: from the overview, for the box or lasso, up to 50,000
  (`src/data/roiCells.ts`, `XeniumDataset.cells`): the overview's bucket index
  gives the cells in the box, in row order, and a lasso keeps those inside it
  by the even-odd rule (`roiSelectionContains`), so a lasso needs no DuckDB
  spatial extension. It asks for 50,001, so a selection with more inside is
  marked as cut short and one with exactly 50,000 is not. A compare panel's
  selections, which open the section's dataset themselves, still query
  `cells.parquet` with DuckDB, with `ST_Within` for a lasso.
- Gene stats (`src/data/roiGeneStats.ts`): a 32-cell preview, then a stratified
  10,000-cell refinement. Uses CSC Zarr rows from `file_row_number`, falling
  back to `cell_feature_matrix.h5`. Without either, ROI gene stats are
  unsupported.
- Warm-up (`useRoiWorkflow`): after load, takes up to 5,000 cells in the view
  from the overview and reads a 32-cell gene sample, then the enriched-genes
  reference sample, so the first ROI is quicker. Without CSC arrays it reads both from the H5
  fallback by range (`h5Fallback: 'range-read'`): on the demo, 35 requests
  and 37 MB of the 433 MB file, after which the first ROI's genes took 0.8 s
  instead of 4.9 s. A host that ignores Range would send the whole file, so
  there the warm-up stops at the Zarr matrix and the first ROI reads the H5.
- Exports: cells CSV (from memory), GeoJSON, and transcripts CSV (DuckDB on
  `transcripts.parquet`, up to 100,000 rows, QV ≥ 20).

### Magic Lens

`useMagicLensWorkflow` loads ROI cells inside the lens (up to 25,000), then
`loadRoiGeneStats`. The transcript total is the sum of the cells'
`transcript_counts`. The lens `Min QV` control is part of the query key but is
not passed to the readers, so it does not change the result.

### Segment Region

The Segmentation section runs Cellpose-SAM or StarDist on a region of the
morphology image and matches its preview with the run's cells or nuclei
(plan 45, M3, and plan 46;
see [Layer panel › On A Xenium Or Atera Run](../ui-reference/layer-panel.md#on-a-xenium-or-atera-run)).
The run's outlines in the region come through the viewport boundary reads
above, once the overview's cell centres show that the region holds no more
than the boundary limit. On the demo, a 1,106 × 1,199 px region at level 0
on DAPI gave 1,942 cells in 24.4 s; against the run's 2,049 cells, 1,439
matched (F1 0.72, median IoU 0.71). The run's nuclei, about 60% of the area
of Cellpose's DAPI outlines there, matched fewer (F1 0.45). StarDist, on
a 3,518 × 2,875 px region at level 0, gave 7,224 nuclei in 9.3 s on four
threads (30.4 s on one, where the page is not cross-origin isolated); against
the run's 14,593 nuclei, 3,365 matched (F1 0.31), as it outlines many of
this brain section's packed nuclei in groups. The exported script reads the other stains (`morphology_focus_0001.ome.tif` and on) only
from a local copy of the folder.

## Caching And Workers

- IndexedDB byte-range cache (`src/data/persistentByteRangeCache.ts`): Parquet
  footers, `cell_feature_matrix.zarr.zip` ranges, and TIFF tiles. Entries are
  keyed by URL, byte range, and the file's size and ETag (or Last-Modified), so
  a file replaced at the same URL misses the cache; see
  [Caching](../architecture.md#caching) for hosts that send neither.
- In-memory: range-probe results, Zarr matrix metadata and `cell_id` index,
  H5 matrices, transcript Zarr metadata, and `XeniumDataset` instances.
- DuckDB-WASM runs in a worker per client; each `XeniumDataset` creates its own
  client at its first query and keeps it until the page is reloaded. The H5
  fallback's file is fetched, opened and read in an H5 file worker, and the
  overview's `cells.parquet` columns in a cells overview worker. zarrita reads (matrix, transcripts, analysis) run on the main
  thread, with their chunks decompressed in the Zarr decode workers.

## Source Files

- `src/datasets/datasetFactory.ts`: `experiment.xenium` and dataset manifest
  probes
- `src/datasets/datasetManifest.ts`, `src/data/datasetFiles.ts`: Dataset
  manifest parsing; file lookup by role
- `src/datasets/xeniumDataset.ts`: `XeniumDataset`: meta, DuckDB client, dataset
  methods
- `src/datasets/xeniumDatasetReaders.ts`: DuckDB SQL for cells, boundaries,
  transcripts, gene expression
- `src/datasets/xeniumDatasetRows.ts`: Row parsing, SQL helpers, manifest pixel
  size
- `src/data/xeniumDatasetCache.ts`: Shared `XeniumDataset` instances
- `src/data/datasetOverview.ts`, `hyparquetCells.ts`, `duckdbCells.ts`:
  First-paint overview
- `src/data/cellsOverviewWorker.ts`, `src/workers/cellsOverview*.ts`: Overview
  read in a worker
- `src/data/datasetBoundaries.ts`, `src/rendering/boundaryViewport.ts`: Viewport
  boundary loading
- `src/features/app-shell/useViewportDataWorkflow.ts`: Separate cell and nucleus
  boundary requests
- `src/features/app-shell/platformAdapter.ts`: Nucleus loader routing; cell
  query skipped while hidden
- `src/data/geneExpression.ts`, `geneExpressionLod.ts`, `gex.ts`: Expression LOD
  and matrix readers
- `src/data/datasetTranscripts.ts`, `transcriptOverlay.ts`, `transcriptZarr.ts`:
  Transcript capabilities, density, exact points
- `src/data/datasetCellTranscripts.ts`, `cellTranscripts.ts`: Selected-cell z
  distribution
- `src/data/roiCells.ts`, `roiGeneStats.ts`, `roiTranscripts.ts`: ROI queries
  and exports
- `src/data/analysisAnnotations.ts`, `analysisEmbeddings.ts`,
  `datasetAnnotations.ts`: Clusterings and embeddings
- `src/data/genePanel.ts`, `geneFeatures.ts`: Gene list
- `src/data/morphologyImage.ts`, `src/tiff/*`: Morphology image
- `src/data/datasetWarmup.ts`: Warmup and CSC capability check
- `src/data/duckdb.ts`: DuckDB-WASM client
- `src/data/cellid.ts`: Cell ID parsing
- `src/features/transcripts/*`: Transcript workflow and status panel
- `src/data/datasetDiagnostics.ts`: Xenium diagnostics

## Known Limitations

- With both outline types on and cold, the nuclei are drawn about 7 s after
  the cells on the demo, because both queries run one at a time on one
  DuckDB instance. A second instance for nuclei ran them side by side, but
  the cells then shared the host with the nuclei and arrived 2.7–5.9 s
  later (O12, 2026-11-26).
- The Magic Lens has no QV filter. A `Min QV` setting that had no effect on
  results was removed in Phase 15.5.
- The morphology image is the first `experiment.xenium` path the folder's
  index page lists, or the first path when the host serves no index page. A
  path that fails to open falls back to the next one, with a notice naming
  the paths passed over (2026-11-12).
- The XOA 2.0+ z-stack `morphology.ome.tif` does not render correctly (one
  tile at the wrong scale, or a JPEG-2000 decode error); the
  `morphology_focus/` images do. A dataset without `morphology_focus/`, such
  as some BioImage Archive deposits, falls back to it.
- ROI gene stats assume `cells.parquet` row order matches the matrix row order.
