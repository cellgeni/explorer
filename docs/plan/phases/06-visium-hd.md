# Phase 6 — Visium HD

The original brief's Phase 6 covered both standard Visium and Visium HD.

| Original Phase 6 task                                              | Outcome                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------- |
| `VisiumHDDataset` implementing `SpatialDataset`                    | Done (`VisiumHdDataset`)                                |
| `VisiumDataset` (spots, `tissue_positions.csv`, `circle` geometry) | Done in [Phase 14](14-standard-visium.md)               |
| `scalefactors_json.json` + tissue PNGs → `image()` as `flat`       | Done for Visium HD                                      |
| `filtered_feature_bc_matrix.h5` → `matrix()` via h5wasm            | Done, read by range in an H5 file worker                |
| `analysis/` → `annotations()`                                      | Done (2026-11-17): embeddings, and clusterings per tier |
| `capabilities.transcripts = false`, `pyramidImage = false`         | Done; removed 2026-11-28, as nothing read them          |
| Spot/square render layer                                           | Done as an affine grid layer                            |
| `binned_outputs/` resolution switcher (2/8/16 µm)                  | Done                                                    |

Original definition of done: a Visium dataset renders spots over its tissue
image with gene colouring, gene sets, annotations, and ROI export, reusing the
Xenium UI unchanged.

## Product Decisions

- [x] A real `VisiumHdDataset`, not Visium branches inside `XeniumDataset`.
- [x] A dataset factory/detector. URL helpers and caches must stop assuming
      Xenium file names.
- [x] Bins, not cells, are the renderable unit. Barcodes are element IDs. Bin
      size is a dataset setting.
- [x] **Affine grid.** Bins are an indexed affine grid with a dataset-level
      basis (`origin`, `rowStep`, `colStep`). An axis-aligned square is just a
      special case.
- [x] **Columnar storage.** `ElementGeometry` is only for picking, tooltips, and
      selection. Grid tiers are stored as columns (`Int32Array` rows and
      columns, one interned `gridId`).
- [x] **Grid invariants.** `origin` is the centre of bin (0, 0). `rowStep` and
      `colStep` are centre-to-centre pitches in the same render space as
      polygons and images. `row`/`col` match Space Ranger `array_row`/
      `array_col`. Corners use the ±0.5 rule in array space. Occupancy is not
      part of the basis.
- [x] **Nominal vs measured.** `binSizeMicrometers` is the declared tier size
      for labels and logic. `rowStep`/`colStep` are the measured geometry. Small
      differences are expected.
- [x] **One basis.** Fit the finest reliable basis once and derive coarser tiers
      by integer scaling, so tiers nest exactly for `barcode_mappings.parquet`.
- [x] Start with 16 and 8 µm before Feature Slice and segmented outputs. Treat
      2 µm as a high-density mode with explicit handling.
- [x] Hide Xenium-only workflows: transcripts, raw transcript hover, Magic Lens
      transcript scans, Xenium cell boundaries, and `analysis.zarr.zip`
      annotations.
- [x] Use binned tissue PNGs and `scalefactors_json.json` for the image
      underlay, through `ImageSource.kind === 'flat'`.
- [x] Keep coordinates in micrometres, but model full-resolution pixels and
      scalefactors explicitly. Do not assume Xenium's pyramid units or Y-axis
      handling in shared code.

## Slices

- [x] 1. Detection and capability plumbing: `VisiumHdDataset`, generic caches,
      platform-aware diagnostics, the generic element-ID contract, and the
      affine-grid contract. Visium HD is detected from binned
      `tissue_positions.parquet`, `scalefactors_json.json`, and
      `filtered_feature_bc_matrix.h5`.
- [x] 2. Binned overview reader: 16 µm `tissue_positions.parquet`, filtered to
      `in_tissue = 1`, converted through `microns_per_pixel`, returned as
      columnar grid cells. 8 µm behind a selector.
- [x] 3. Grid rendering through a dedicated layer, with correct winding for
      left-handed image bases. Hover and selection show barcode, bin size,
      array row/column, full-res pixel, and expression.
- [x] 4. Flat tissue image with scale-factor alignment and opacity.
  - [x] **Reopened (2026-11-08), fixed 2026-11-12:** fallback from high-res
        to low-res. `image()` sends a `HEAD` for `tissue_hires_image.png`; if
        it cannot be read (or a folder listing leaves it out), the viewer
        draws `tissue_lowres_image.png` at `tissue_lowres_scalef` and a
        notice names the skipped path, on the first load and after a bin
        switch. With neither image it fails as before.
- [x] 5. Binned gene panel (`features.tsv.gz`) and expression. Never use the
      Xenium cell-ID codec for Visium.
- [x] 6. ROI over bins with barcode export; embeddings from binned
      `analysis/umap/gene_expression_2_components/projection.csv`, keyed by
      barcode.
- [x] 7. 2 µm without loading all 11.2M position rows: filtered matrix barcodes
      plus a derived affine transform.
- [x] 8. Feature Slice and segmented outputs:
  - [x] Feature Slice H5 selected-gene reader, budget error classification, and
        lazy-range worker backend.
  - [x] Budgeted `barcode_mappings.parquet` reader and bin-to-cell bridge.
  - [x] Segmented-output detection and diagnostics (feature-cell matrices,
        cell/nucleus GeoJSON, annotated GeoJSON, nucleus mask TIFF).
  - [x] Cell GeoJSON polygons through the existing boundary layer.
  - [x] Annotated nucleus GeoJSON styling.
  - [x] Nucleus instance-mask TIFF through a viewport-scoped reader.
  - [x] Viewport-scoped streaming of oversized GeoJSON.

## Execution Notes

Foundation:

- Generic `SpatialElementId`, `GexResult<ElementId>`, `SpatialGrid`,
  `SpatialGridBasis`, columnar `GridCellBatch`, and logical `grid-cell`
  geometry. Affine helpers cover centres, corners, winding, least-squares
  fitting, and nested tiers.
- Diagnostics run detection first, then check each platform's files. For Visium
  HD they check the active tier's positions, scalefactors, matrix, images, and
  optional UMAP, plus root `feature_slice.h5` and `barcode_mappings.parquet`.

Rendering and lifecycle:

- Dataset loading detects the platform before any Xenium warmup, then routes
  Visium HD through `getSpatialDataset()`. It reads the default binned overview
  and draws the high-res PNG through `MorphologyCanvas`.
- The Dataset tab labels the dataset type, renames the image toggle
  `Tissue image`, disables `Boundary limit`, and offers bin tiers. Switching
  tiers reuses the cached dataset.
- Clicking a bin opens `Bin Info` without starting Xenium cell loaders.

Expression (in order):

1. Selecting a gene hung the UI because the whole H5 matrix was read. The path
   was paused.
2. A `HEAD` size check now rejects full-file reads over 64 MB before importing
   h5wasm. The reference 16 and 8 µm matrices exceed it.
3. A Feature Slice H5 reader parses `metadata_json`, `/features/name`, and
   `/features/feature_type`, reads `/feature_slices/{i}/{row,col,data}`, bins 2
   µm coordinates to 8/16 µm, and returns per-barcode counts.
4. A lazy-range worker backend lets hosted `feature_slice.h5` reads fetch only
   the ranges they need. Selected-gene overlays were enabled.
5. Bin and cell all-gene profiles read `filtered_feature_bc_matrix.h5` through a
   lazy-range worker, with no default 64 MB limit. Clicking a bin loads its
   profile automatically; the button refreshes it. Worker requests are queued
   and transient XHR errors are retried.
6. Selected-gene scores and all-gene profiles are labelled separately in Bin and
   Cell Info.

2 µm tier (in order):

1. 2 µm could not become the default first paint, and direct 2 µm overview reads
   were rejected.
2. Square barcodes (`s_002um_*_*`) are parsed from
   `filtered_feature_bc_matrix/barcodes.tsv.gz`. The 2 µm grid is derived from a
   coarser basis.
3. 2 µm was enabled only with an explicit barcode budget, first from
   `VITE_VISIUM_HD_MAX_TWO_MICROMETER_FILTERED_BARCODES`, then from a runtime
   `2 µm budget` field.
4. **Final:** the `2 µm budget` and `Mapping rows` fields were removed. 2, 8,
   and 16 µm reads use all rows unless a lower-level caller sets a cap.
   `docs/visium-hd-2um-strategy.md` records the contract.

Shared grid basis: 16 µm is derived from 8 µm when both exist; 2 µm prefers 8
µm, then 16 µm.

Segmented outputs:

- Detection records which Space Ranger 4.1 segmentation files are present.
- Cell GeoJSON (`FeatureCollection` polygons and multipolygons) is converted
  from full-res pixels to micrometres. It sets `capabilities.cellBoundaries`.
  Numeric `cell_id`s are normalized. Graphclust-annotated GeoJSON is used when
  the plain file is missing, keeping labels and colours.
- `segmentationElements(kind, bbox)` loads cell or nucleus geometry.
  `elements(bbox)` stays cell-only.
- The default 64 MB GeoJSON limit was removed. GeoJSON was streamed by
  bounding box and cached per bounding box; since 2026-11-14 each file is read
  once into an index that every viewport selects from (see
  [Closed Open Items](#closed-open-items)).
- When cell polygons are loaded, the bin grid is hidden but kept for ROI and
  export. Segmented cells are pickable and have hover tooltips.
- Nuclei are drawn as a separate blue, non-pickable layer. The nucleus TIFF
  mask is read in a viewport window, and nonzero labels become polygons.
  GeoJSON is preferred over the TIFF.
- Bin and boundary layers no longer flicker while a boundary request is
  pending, and density estimates use stable grid counts (`c4674c1`).

Other:

- `barcode_mappings.parquet` has a budgeted, column-projected reader exposed
  through `VisiumHdDataset`.
- ROI selection is scoped to the active dataset and tier, and exports barcodes
  as CSV. Embeddings prefer the active tier's projection.
- The reference dataset lacks image size fields in `scalefactors_json.json`,
  so image size is optional.

Shipped but not recorded at the time (from commits):

- Segmented-cell profiles query `barcode_mappings.parquet` with DuckDB for one
  `cell_id`, then read those bins from the active tier's filtered matrix
  (`baac653`, 2026-06-22). Bin expression is projected onto mapped cells for
  boundary colouring (`5d53124`, 2026-06-19).
- Zoom LOD for grids: with 2 µm selected below zoom 3, the 16 µm grid is shown,
  and colour-averaged 16 µm aggregates stand in for zoomed-out 2 µm bins. They
  cannot be picked (`157efdf`, 2026-06-29).
- Zoom LOD for expression: 2 µm requests use 16 µm data below zoom 3, and 8 µm
  requests use 16 µm at zoom −1.25 or lower, over the whole slide (`32d1c47`).
- Edge bins colour correctly (`83d5036`); the Transcripts tab is hidden for
  Visium HD (`99d002a`); bin opacity controls apply to grids (`25c17f6`).
- Bins draw through an instanced layer (`bf6ebc8`).

Known gaps (2026-11-08 review):

- Segmentation GeoJSON is re-streamed for each new viewport; the bbox cache
  only helps when the same box is requested again. Fixed 2026-11-14: each file
  is read once into an index (see [Closed Open Items](#closed-open-items)).
- Barcode-mapping reads are not cached when an `AbortSignal` is passed, and the
  app always passes one, so each bin selection re-reads
  `barcode_mappings.parquet`. Fixed 2026-11-12: they are shared loads, and a
  bin selection reads only the row groups that can hold the bin (see
  [Closed Open Items](#closed-open-items)).
- 16 µm first paint also reads the whole 8 µm positions file to derive the
  basis. The 2 µm positions file must exist for detection, though it is never
  read. With only a 2 µm tier, the default load fails. The 2 µm part was fixed
  2026-11-17 (see [Closed Open Items](#closed-open-items)); the 8 µm read
  stays (about 0.6 s of decoding, in short tasks).

## Definition Of Done (MVP)

- [x] The reference URL renders a tissue image with aligned 16 µm bins, with no
      Xenium files.
- [x] Users can switch between 16 and 8 µm. 2 µm is either unavailable with a
      reason or enabled through a budgeted path.
- [x] The UI labels the dataset as Visium HD and disables transcript, Magic
      Lens, and Xenium boundary controls without misleading errors.
- [x] Hover and click on a bin show barcode, size, tissue status, array
      row/column, image coordinate, and expression.
- [x] Diagnostics check the files that matter for the selected mode.
  - [x] **Reopened (2026-11-08), fixed 2026-11-12:** the high-res PNG was
        marked required, segmentation GeoJSON was fetched in full, and
        `barcodes.tsv.gz` and `features.tsv.gz` were not checked. Both tissue
        images are now optional `HEAD` checks, with a required check that one
        of them can be read; the GeoJSONs get a `HEAD`; `features.tsv.gz` is
        required on every tier and `barcodes.tsv.gz` on 2 µm. Checks that read
        only the status, and the Range probe, cancel the body, so a host that
        ignores Range no longer starts a whole-file download.
  - [x] **2026-11-16:** the UMAP check covers the paths the viewer searches,
        the tier's then the root's, instead of one (see
        [Closed Open Items](#closed-open-items)).
- [x] Unit tests cover detection, scalefactors, tissue positions, the affine
      transform, grid layer conversion, and capability gating.
- [x] Browser smoke covers image plus 16 µm bins (54,504 bins).
- [x] Full verification passed.

## Post-MVP Hardening

- [x] First pass at broader browser coverage: 16/8 µm switching, 2 µm
      enablement, Feature Slice overlay, ROI barcode export, segmentation
      controls, and Bin Info.
- [x] Optimize hosted Visium HD datasets: interaction profiling, segmentation
      streaming cost, Feature Slice worker ranges, memory, and bundle splitting.
      Profiled 2026-11-17, and the 2 µm tier's per-bin objects replaced by a
      columnar grid the same day (see [Closed Open Items](#closed-open-items)).
- [x] Vendor chunk groups (see [Optimization Pass](optimization-pass.md)).
- [x] Transition helpers, the platform adapter, and the viewer split (see
      [the refactor record](../engineering.md#application-structure-and-refactor-record)).

## Closed Open Items

Closed 2026-11-17, from [Open Items](../archive/history.md#the-open-items-page-2026-11-13-to-2026-12-02):

- [x] Visium HD: with only a 2 µm tier the default load fails, and 2 µm
      detection needs a positions file that is never read.
  - Detection and diagnostics check the 2 µm tier's
    `filtered_feature_bc_matrix/barcodes.tsv.gz`, which it reads, instead of
    its `tissue_positions.parquet` (171 MB on the reference), which it does
    not (`visiumHdRequiredBinPaths`).
  - With no 8 or 16 µm tier, the 2 µm basis comes from `feature_slice.h5`:
    its `metadata_json` `transform_matrices.spot_colrow_to_microscope_colrow`
    is the projective transform Space Ranger places each bin with (on the
    reference it reproduces all 11.2 million positions to 1e-11 px). Its
    affine part alone is off by up to 0.43 px, so the basis is fitted to it at
    17 × 17 points: within 0.08 px of every position, as the 8 µm-derived
    basis is (0.075). The metadata is read in the H5 worker that then serves
    the file's gene reads (a `feature-slice-metadata` request). Diagnostics
    require `feature_slice.h5` for such a dataset.
  - The 2 → 16 µm gene LOD needed a 16 µm tier, and failed without one.
    Rather than read 2 µm expression zoomed out (3.4 million targets in one
    Feature Slice read), a size with no tier reads expression for bins made
    from the finest tier that nests in it (`coarsenVisiumHdBinnedOverview`),
    named as Space Ranger names that size's barcodes.
  - Checked live with a manifest listing only the reference's 2 µm bins:
    ready in 10.9 s (production build, GPU), A2M coloured zoomed out in about
    6 s, no positions request. A live test does the same.
- [x] Visium HD dataset annotations from `analysis/` (original Phase 6).
  - Each 8 and 16 µm tier's `analysis/clustering/<clustering>/clusters.csv`
    (graph-based, and k-means for k = 2 to 10) is an annotation set of that
    tier, listed by `HEAD` when the tier is shown
    (`useVisiumHdAnnotationSetsWorkflow`); graphclust is chosen. Set ids carry
    the tier (`visium-hd-clusters:16:gene_expression_graphclust`); annotation
    ids do not (`analysis:gene_expression_graphclust:3`), so a class keeps
    its colour and visibility across tiers.
  - Decision: a loaded set follows the tier. After a switch it is read again
    for the new tier when that tier has the clustering, and cleared when it
    does not (2 µm has none). Projecting one tier's clusters onto another's
    bins was not pursued: each tier is clustered on its own.
  - Bins had no annotation or metadata colour at all; the viewer now colours
    the bins it draws by barcode (`createElementObservationColorizer`), and a
    bin's hover tooltip names its cluster.
  - The Plots panel appears with the annotations and says Visium HD has no
    matrix it can read by gene.
  - Reference: 54,504 bins in 16 clusters at 16 µm (1.3 MB), 215,196 in 16
    at 8 µm (5.2 MB). A live test loads, switches and clears it.
- [x] Streaming or viewport-scoped 2 µm barcode reads.
  - `barcodes.tsv.gz` is parsed a line at a time as it downloads
    (`forEachMaybeGzipLine`), into ids and `Int32Array` rows and columns:
    the reference's 20 MB gzipped, 75 MB of text, is never held whole, and the
    3.4 million objects the parser made are gone. Parsing takes about 0.6 s,
    spread between network reads. A budget overrun cancels the download.
  - Viewport-scoped reads were not pursued: the file is gzipped text, and the
    filtered matrix's barcodes are not in spatial order.

Found while closing them (2026-11-17):

- [x] Colouring a gene with 2 µm bins loaded ran the tab out of memory
      ("Target crashed" in Playwright) after a 9.7 s block. For each
      expression batch App copied every bin with its new colour (3.4 million
      objects) and built a map of them, and the viewer then rebuilt its
      zoomed-out aggregates from the copies. The 2 µm tier of a full dataset
      did the same once zoomed in past 3. The viewer already styled the bins
      it draws, so App now passes the bins unstyled; the Bin card and an ROI
      style only their own (`styleGridCellByGeneExpression`).

Profiling (2026-11-17), production build with GPU, against Sanger storage:

- 16 µm first paint: ready in 3.6 s, with one long task (296 ms).
  Hyparquet decodes the 16 and 8 µm positions for about 0.6 s in all, in
  short async tasks, so moving it to a worker was not done.
- 2 µm-only: ready in 10.9 s, with blocks of 2.1 and 2.9 s while the bins
  are built, and 1.8 GB of heap. Each bin is an object with its own polygon,
  and the viewer's spatial index, zoomed-out aggregates and visible count
  are objects per bin too (`createGridCellRenderLods` alone took 3.7 s in a
  dev build). This was what remained of the optimization item.
- Bundles: the Visium HD code is in lazy chunks of about 60 KB (20 KB
  gzipped); none is worth splitting further.

Columnar grid (2026-11-17), closing the item:

- Bins stay columns from the overview to the viewer (`GridCellColumns`,
  `src/rendering/gridCellColumns.ts`). The viewer indexes them by tiles of
  32 × 32 rows and columns, draws zoomed-out 2 µm bins as the squares of the
  nested 16 µm grid that hold them, packs only the bins it draws for
  `GridBinLayer`, and makes a bin an object only when it is picked, opened or
  exported. ROI and Magic Lens select from the tiles the selection meets.
- Opening the 2 µm-only reference on production builds with GPU, `main`
  against the branch, two to three runs each: ready in 5.7–7.5 s against
  3.6–5.6 s; 1,793–1,819 MB of heap against 272–335 MB; main-thread blocks of
  1.1 and 1.7 s against none over 200 ms. Colouring A2M zoomed out took
  1.8–3.9 s on both: it waits on the network.
- Found on the way: React's development build lists what changed in a
  component's props, entry by entry for arrays and typed arrays it can
  enumerate. Passing the 2 µm columns as a prop ran the dev tab out of memory
  after a tier switch, so the per-bin arrays sit in a private field behind
  getters. Production builds never did this.

Moved from [Open Items](../archive/history.md#the-open-items-page-2026-11-13-to-2026-12-02) when the plan was split (2026-11-13).

Reopened by the 2026-11-08 review (marked done before, found incomplete):

- [x] Visium HD: low-res tissue image fallback (2026-11-12). Without a
      readable high-res PNG the viewer draws the low-res one, with a notice.
- [x] Visium HD diagnostics: treat the high-res PNG as optional, avoid fetching
      whole GeoJSON files, and check `barcodes.tsv.gz` and `features.tsv.gz`
      (2026-11-12; see [Phase 6](#phase-6--visium-hd)).
- [x] Diagnostics left as they were on 2026-11-12 (2026-11-16). The per-tier
      UMAP check range-checked
      `<tier>/analysis/umap/gene_expression_2_components/projection.csv` alone,
      while the viewer searches the tier's three UMAP paths and then the
      root's. It now sends `HEAD` to the same list, in the same order
      (`visiumHdEmbeddingCandidates`, shared with
      `loadDatasetAnalysisEmbeddings`), and passes on the first that answers;
      the viewer reads the CSV whole, so Range support is not needed. The
      standard Visium clusters and UMAP checks
      ([Phase 14](14-standard-visium.md)) reported the last candidate's
      failure. Both now report the first path's, the Space Ranger 2.0+ name,
      and name the other paths tried, as the Xenium projection checks do.

Other gaps found in the review:

- [x] Visium HD: avoid re-streaming segmentation GeoJSON for every viewport
      (2026-11-14). Each new viewport used to fetch and parse the whole cell
      (68 MB) and nucleus (44 MB) GeoJSON again, keeping only the polygons in
      its box, and the reads ignored the request's signal.

Found by the [15.5-E](15-interface-redesign.md#155-close-out) re-run
(2026-11-12):

- [x] The Bin card shows "Score 0" for a selected gene the bin expresses
      unless cells are coloured by gene expression: bins only get expression
      counts in that mode, and `activeSelectedGridCell` (`App.tsx`) filled in 0.
      Since 2026-11-16 the card takes the bin's score from the expression
      batch in every colour mode. A bin outside the last batch (out of view,
      or left out by sampling) still shows 0.
- [x] Clicking a bin selects nothing under software WebGL (headless
      Chromium). Enter at the crosshair works. The cause was not picking:
      deck.gl picks on pointerdown, and under SwiftShader that pick took
      170–310 ms on the reference grid, while mjolnir.js drops a click whose
      pointerup comes over 250 ms after its pointerdown, pick included. Since
      2026-11-16 the viewer lifts that limit
      (`eventRecognizerOptions={ click: { time: Infinity } }` in
      `ViewerCore.tsx`), so a press of any length counts as a click, as in a
      browser. With the limit lifted, SwiftShader picks the same bin as a GPU.
  - Now the first boundary request reads each file once into a columnar
    index (`visiumHdSegmentationIndex.ts`): ids, per-polygon bounds, ring
    offsets, Float32 coordinates in µm and interned annotation metadata. The
    reference's 182,560 cells take 27.6 MB and its nuclei 17.8 MB. Each
    viewport scans the bounds and builds elements only for the polygons it
    returns (0.3–11 ms in Node for a 500 µm box of about 1,500 cells on the
    reference), reusing those still in view. On the reference the index returns the same polygons as the old
    per-viewport filter, to 0.001 µm.
  - This thread fetches the file and pipes the body to a worker
    (`visiumHdSegmentationIndex.worker.ts`), which parses one feature at a
    time and transfers the columns back. The read is shared by all viewport
    requests, so panning while it runs does not restart it; a failed read is
    retried. The nucleus mask TIFF is still read per viewport.
  - Live reference, local GPU build, three pans of three Shift+arrow presses
    after enabling cell and nucleus boundaries: before, every pan re-read both
    files and took 56–99 s; after, each file is fetched once and the pans took
    9–21 ms. The first load was about 70 s in both, with boundaries enabled
    right after opening. That is network time, not parsing: Chromium alone
    fetches both files in about 13 s, as `curl` does, and once the dataset's
    other downloads have finished the first boundary load takes 12.6 s.
    Enabled right after opening, it shares the connection with the 37.6 MB
    16 µm hires image and the bin positions, and the host's speed varied
    between 4 and 9 MB/s, so it took 21–70 s across runs. With the two files
    served locally, the old
    main-thread parse left long tasks of 0, 613 and 645 ms (up to 547 ms in
    one) in three first loads; the worker left one 103–105 ms task each time.
  - The live boundary test now pans after the first load and checks that each
    GeoJSON is requested once.
- [x] Visium HD: cache barcode-mapping reads across bin selections
      (2026-11-12). Whole-file and per-cell reads are shared loads
      (`waitForSharedLoad`) that callers' signals no longer bypass. A bin
      selection reads only the row groups that can hold the bin, and the file's
      size and footer are read once per dataset, so a later selection is one
      range request (about 300 KB for a 16 µm bin on the reference).
- [x] Visium HD: after a failed bin-size switch the old tier stayed drawn, but
      selected-gene overlays, ROI, Magic Lens and the Bin card read the failed
      size (`activeVisiumHdBinSize` in `App.tsx`). Found by reading the code
      2026-11-16. Fixed 2026-11-16:
  - Reproduced with an App test: after a failed 8 µm read over the 16 µm
    bins, Magic Lens and the Bin card read the 8 µm matrix for 16 µm
    barcodes, and the overlay read 8 µm expression, so the selected 16 µm
    bin scored 0 instead of 7.
  - In `error`, reads now follow the drawn tier (`visiumHdActiveBinSize`
    returns `loadedBinSize ?? selectedBinSize`). The bin control still shows
    the failed size selected, and Diagnostics checks that size.
  - While a tier loads, reads keep the selected size. A switch has already
    cleared the old expression and the selected bin, so the new tier's
    expression is read alongside it. Zooming in past 3 with 2 µm selected
    loads the 2 µm bins in the same state over the 16 µm view; following the
    drawn tier there would read 16 µm and then 2 µm expression on every zoom
    in, and hide a 2 µm ROI until the bins load. What still differs during a
    load is a known limitation in
    [the Visium HD page](../../modalities/visium-hd.md#known-limitations).
  - The 16 µm view of 2 µm bins (`ready`, `loadedBinSize: 16`) still reads
    2 µm, which `planGeneExpressionLod` maps to 16 µm below zoom 3.

Testing:

- [x] The Bin card's cell assignment fails on the Visium HD reference with
      "Network request failed: Failed to fetch". Reading the 110 MB
      `barcode_mappings.parquet` (`readVisiumHdBarcodeMappings`, hyparquet
      `parquetReadObjects` on a URL buffer) sends about 6,700 range requests
      within a second, and Chromium rejects them with
      `net::ERR_INSUFFICIENT_RESOURCES`; other reads in flight, such as
      `feature_slice.h5`, can fail with them. Found by the live tests on
      2026-11-12. Fixed 2026-11-12:
  - Cause: given `columns`, hyparquet's `parquetPlan` makes one range per
    column chunk without merging neighbours, and `prefetchAsyncBuffer` starts
    them all at once: 1,123 row groups × 6 columns = 6,738 requests.
  - The reader's URL buffer (`coalescingAsyncBuffer`) merges slices asked for
    together into ranges of up to 8 MiB and keeps at most 4 in flight. A
    whole-file read is now 14 data requests (24 s in Node, 3.6 GB of heap).
  - The card and expression projection read only the row groups whose
    `square_0XXum` statistics can hold the bins: about 3 of 1,123 for one
    16 µm bin. Bin reads decode at most 262,144 rows per hyparquet read, two
    at a time.
  - The live test passes without `test.fail()`, and the Bin card and 2 µm
    live tests no longer block the file.
- [x] While a Visium HD tier loads, `Active bins` shows the old count with the
      new size ("54,504 at 2 µm"): `visiumHdControlLoading` keeps `binCount`
      but drops `loadedBinSize`. Found 2026-11-12. Fixed 2026-11-16: the
      loading state keeps the size of the tier still drawn, so the row reads
      "54,504 at 16 µm view; 2 µm selected" until the new tier is ready. (The
      zoom LOD's coarser view of 2 µm bins already kept its size this way.) A
      failed load keeps that size, so the row still describes the drawn tier
      beside the error. The ready state is built afresh, with the new count and
      size and no leftover `loadedBinSize`.
