# Review notes (checkpoint)

Review of Explorer for 3 features + 3 optimizations, client-side only.
Priorities: Xenium/Atera > spatial proteomics > organoids (only if concrete).

## Stage 1: architecture summary (done)

- Static Vite + React 19 app, deck.gl 9.4 (OrthographicView) over a 2D
  `MorphologyCanvas`; zustand only for the URL. No server. Data read by
  HEAD + Range GET straight from object storage.
- Readers: hyparquet (+ workers) and DuckDB-WASM (Parquet), zarrita (Zarr,
  zip stores, kerchunk, Icechunk), h5wasm (HDF5, in workers by range),
  geotiff + OpenJPEG wasm (TIFF/QPTIFF/SVS/NDPI), own ND2 reader, Pyodide
  console (Phase 29).
- Platforms: xenium, atera, visium, visium-hd, merscope, cosmx, h5ad (+
  AnnData Zarr), spatialdata, image-only. Collections (side by side, 3D
  section stack), compare panels, imported segmentations, Plots (dot/violin/
  heatmap, group by class/selection/dataset), Cell Query (worker, incl.
  per-cell image channel mean/% above = Phase 26), screenshot, time points.
- Load pipeline: `detectSpatialDataset` -> `createSpatialDataset` (lazy per
  platform) -> `useDatasetLifecycle.startDatasetLoad` (3,000 lines, branch per
  platform) -> workflow hooks -> `useViewerLayerData` -> `ViewerCore`.
- Xenium: cells.parquet overview in a worker (hyparquet); DuckDB-WASM for
  boundaries (bbox query, FLOAT-cast pruning), ROI cells, transcripts.parquet;
  zarrita for cell_feature_matrix.zarr.zip (CSC + feature-major), transcripts
  .zarr.zip (grid LOD, density/gene), analysis.zarr.zip. One DuckDB client per
  XeniumDataset instance (3 instances), one query at a time each.
- Atera (from docs/modalities/atera.md, checked against a WTA kidney run): no
  Parquet. AnnData zipped Zarr v2 (`cell_feature_matrix.zarr.zip` CSR,
  `csc_cell_feature_matrix.zarr.zip`), `cells.zarr.zip` (gridded polygon
  sets with 5 LODs, uint8 relative vertices), `transcripts.zarr.zip` (2 mm
  tiles, per-gene row ranges), `binned_transcripts.zarr.zip` (per-gene nested
  zip, 5 um CSR bins, QV>=20 only), multi-file OME-TIFF morphology (JPEG 2000)
  + 3D DAPI stack. Whole run can be one stored zip. Transcripts shown for
  selected genes only; no all-gene density. AnnData table code runs on the
  main thread (open item).
- Caching: IndexedDB byte-range cache (256 MiB), per-dataset instance cache,
  TileCache per channel (72-180 tiles), 256 MiB Zarr chunk LRU, 128 MiB H5
  block cache, Plots worker 128 MiB gene values. Performance budget profiles
  compact/balanced/expanded. No app-wide memory ceiling (open item O20).
- Workers: tile decode pool (4), strip pool (4), Zarr decode pool (3), Cell
  Query pools (cores-2), per-dataset Plots/CellQuery workers, outline
  simplification worker (DP per half zoom level), H5 file workers.
- Already done (do not re-propose): optimization pass O1-O22 (#433-#489),
  outline simplification LOD (PR #523), GPU fixed-rank sampling of overview
  points, worker codecs for zarrita, read-behind for CSR H5AD, whole-shard
  reads in 3D, Visium HD segmentation index in a worker.

## Stage 2: areas inspected (done)

- Xenium gene overlay: `readXeniumGeneExpressionByMatrixRows` reads the genes'
  rows from the feature-major Zarr, then `readXeniumCellColumnsInBbox` runs a
  DuckDB query on `cells.parquet` for the box (xeniumDatasetReaders.ts:821,
  932). Box ROI = `readXeniumCellsInBbox`; lasso = DuckDB `spatial` extension
  (4.4 MB from extensions.duckdb.org, duckdb.ts:146). Warm-up keeps a
  46-request / 45 MB DuckDB read of cells.parquet only to warm DuckDB's file
  cache (review-hardening-pass.md R4 lead 1; parity of overview vs DuckDB
  selection verified on 183 queries). Overview already holds every cell
  (position, transcriptCount, cellArea; `CellOverviewPoint`) plus a bucket
  grid index (`rendering/overviewCellIndex.ts`, packed Float64 xs/ys).
- Xenium boundaries: footer check (hyparquet, Node) on the demo's
  cell_boundaries.parquet: 109 MB, 35.3M rows, 36 row groups x 1M rows, ZSTD,
  no offset/column index, fastparquet 2024.2; vertex_x/y ~1.5 MB compressed
  per group each. Row groups span much of the slide (memory), so a view hits
  4-9 groups: 19 MB for 5k cells, 28 MB for 100k (decisions.md 4.9); cold
  outlines 10.9-12.5 s at 66k cells, nuclei +7 s (xenium.md). No finer
  pruning possible without a page index. Atera already ships
  `gridded_polygon_sets` (5 LODs, uint8 relative vertices) and
  `ateraFormat.ts` decodes them; manifests can relocate/add files.
- Image tiles: `channelCacheKey` includes contrast + colour + alpha mode
  (MorphologyCanvas.tsx:752-764); image.md Rendering: "Changing a channel's
  window or colour starts a new tile cache, so tiles are decoded again".
  Worker CPU per 1024^2 JPEG 2000 tile 91-112 ms (optimization-pass.md);
  tile cache 72/120/180 ImageBitmaps per channel-style; compositing is
  Canvas2D `lighter` per channel per frame (decision 4.4).
- Transcripts: Zarr exact points get cell IDs via DuckDB on
  transcripts.parquet with a 1.5 s deadline (datasetTranscripts.ts:29); hit
  rate on the demo not documented.
- Analysis surface: Plots (dot/violin/heatmap; DE an explicit non-goal),
  Cell Query (number/category conditions; Phase 23 Later lists gene
  conditions ~M and "Neighbourhood conditions: within a distance of a
  class"), Selection card fold-change ranking, Save As Class, Export
  Annotations, Python console (NumPy only; x, y, classes, genes).
- Proteomics: QPTIFF/OME-TIFF multiplex opens image-only; imported
  segmentations (Phase 25) draw outlines but "take no part in ROI
  selections, the Selection card or Cell Query; there is no table"; Phase 26
  measures one channel per cell on demand for datasets that have an
  overview; its Later list names image-only datasets whose mask supplies the
  cells, more channels, colouring by measured column, IndexedDB persistence.
- No neighbourhood / proximity / co-occurrence code anywhere in src.

## Candidates and evidence

Features
1. Neighbourhood analysis (within-d-of-class condition, class x class
   enrichment, distance-to-nearest track). Evidence: overviewCellIndex,
   Cell Query worker holds rows + classes, Phase 23 Later. Existing data.
2. Proteomics cell table: segmentation -> overview; all-channel per-cell
   intensities as a GeneValuesSource; gating via Cell Query -> Save As
   Class; export. Evidence: Phase 25/26 gaps, cellImageMeasurements.ts,
   measureTileCells, vectorSegmentation columns, QPTIFF test data.
3. Expression gating: gene conditions in Cell Query + gene-vs-gene scatter.
   Evidence: Phase 22/23 Later, GeneValuesSource + plotReadDecision budgets.

Optimizations
1. Decode-once tiles, GPU/LUT windowing and compositing (shared).
2. Xenium gridded boundary sidecar reusing the Atera reader (preprocessing).
3. Xenium viewport/selection cells from the overview index, not DuckDB.

## Rejected
- DE / marker statistics between groups: recorded non-goal (Phase 15, 22).
- Organoid-specific feature: no established problem; conditions vs control
  already comparable with collections + Plots > Group by > Datasets.
- Atera first-paint chain (9-12 s on the 486k zip): no breakdown of the
  round trips; main-thread table passes measured at 0.33-0.38 s only.
- Moving zarrita reads to workers wholesale: codec steps already in workers.
- Page-index Parquet reads for boundaries: XOA writes no page index.
- Transcript enrichment rework: no hit-rate evidence.
- Any proxy / server-side index: violates the client-side constraint.

## Uncertainties
- Overview array index == cells.parquet file row (relied on by
  `cellOutlines`; the gene join would rely on it too).
- Cost of a contrast change was never measured in the app; inferred from
  per-tile decode CPU x visible tiles.
- Atera boundary timings are not documented, so the sidecar's gain for
  Xenium is inferred from bytes, not from a measured Atera view.
- Proteomics whole-slide measurement cost: level-1 DAPI on the Xenium focus
  TIFF is 643 MB per channel, so per-channel reads must use a coarser level
  or be chosen by the user.
