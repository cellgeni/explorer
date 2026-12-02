# Explorer: feature and optimization proposal (2026-12-02)

Explorer already covers the Xenium and Atera workflows a viewer needs: level-of-detail transcripts, viewport outlines, gene overlays, Plots, Cell Query, collections and a Python console, all client-side. The remaining value sits in two places. First, analysis over the cell table that is already in memory (neighbourhoods, gating), where nothing exists today. Second, the hot paths that still go through DuckDB on 1M-row Parquet row groups or re-decode JPEG 2000 tiles. Spatial proteomics is blocked on one gap: a multiplex slide has no cell table, so none of the analysis panels apply.

Evidence is from the code and the repo's own measurements, plus one footer read of the demo's `cell_boundaries.parquet`. No profiling was run in this review. "Measured" below means a number recorded in `docs/`; "inferred" means my estimate.

## A. Features, ranked by value

**A1. Neighbourhood analysis (Xenium, Atera; works with existing data).**
Who: anyone asking which cell types sit next to which, such as immune cells within a distance of tumour cells, or niche composition around a class. Today the viewer draws classes but cannot relate them spatially, and the Python console has only NumPy, so a neighbour search over a million cells is out of reach there.
Scope: a Cell Query condition "within d µm of class X", a class-by-class enrichment matrix in Plots (observed over expected neighbour counts, with label permutations), and a "distance to nearest cell of class X" metadata track usable for colouring and export.
Evidence: `src/rendering/overviewCellIndex.ts` already keeps a bucket grid over packed centroids for every platform with cells; the Cell Query worker (`src/features/query/cellQuery.ts`) already holds every row's class membership; Phase 23's Later list names "Neighbourhood conditions: within a distance of a class"; no neighbour code exists in `src/`.
Implementation: build the grid index in the Cell Query worker from the positions it is sent, run radius queries per class, add the condition kind and a `number-column` track; the enrichment matrix reuses the heatmap canvas.
Effort: medium. Tradeoff: cross-section comparisons need the collection's stats path; permutation counts must be capped on compact devices.
Validate: results against squidpy `nhood_enrichment` on the demo's graph clusters; worker time at 1.4M cells; no main-thread task over 100 ms.

**A2. Cell table for multiplex slides (spatial proteomics; needs a segmentation, which the app already imports).**
Who: proteomics users with a QPTIFF or OME-TIFF and a Cellpose mask or QuPath GeoJSON. Today the slide opens image-only and the imported outlines "take no part in ROI selections, the Selection card or Cell Query; there is no table" (Phase 25 known gaps).
Scope: promote an imported segmentation to the dataset's cells (centroid, area, class), measure every channel per cell at a chosen level, expose the result as the dataset's matrix so Plots, Cell Query, Save As Class, Export and Python work unchanged, and keep measurements in IndexedDB by file version.
Evidence: `cellImageMeasurements.ts` and `measureTileCells` already compute per-cell mean and share above threshold for one channel; `vectorSegmentation.ts` returns shape columns with bounds and classes; Phase 26's Later list names image-only datasets whose mask supplies the cells, more channels, colouring by a measured column and IndexedDB persistence.
Data preparation: a segmentation file beside the image, as today; no new format.
Effort: large. Tradeoff: whole-slide reads are heavy (level 1 of one Xenium focus channel is 643 MB, measured), so measurement runs at a coarser level or on chosen channels, and label masks need whole-slide component centroids in a worker.
Link to transcriptomics: a Xenium section and its post-Xenium protein scan (BioImage Archive S-BIAD3788) could then be registered as a collection and queried on both.
Validate: means against QuPath or scimap on the 19-plex tonsil example; measurement time and bytes per channel.

**A3. Expression gating (Xenium, Atera; existing data).**
Who: users who classify cells by thresholds, such as CD3E above 2 and CD8A above 1, then compare the gate across sections.
Scope: gene conditions in Cell Query, a gene-versus-gene scatter in Plots with box select, both feeding Save As Class.
Evidence: Phase 23 Later lists gene conditions at medium size and Phase 22 Later lists gene against gene; `GeneValuesSource` and `plotReadDecision` already read a gene across all cells within a budget; Atera reads one CSC column per gene (about 1.7 MB, measured) and Xenium one feature-major slice.
Effort: medium. Tradeoff: on a CSR-only H5AD a gene costs a whole-matrix scan, so the budget prompt must stay.
Validate: gate counts against a NumPy script in the console.

Organoids: no dedicated feature is justified. Comparing perturbed and control organoids is already possible with a collection and Plots grouped by dataset, and no organoid-specific question has been established.

## B. Optimizations, ranked by impact and confidence

**B1. Decode tiles once; window and composite on the GPU (shared by every image modality; existing data).**
Bottleneck: `channelCacheKey` (`MorphologyCanvas.tsx:752`) includes the contrast window, colour and alpha mode, and the image doc states that changing a window "starts a new tile cache, so tiles are decoded again". A 1024² JPEG 2000 tile costs 91–112 ms of worker CPU (measured). Inferred: a window change on four Xenium channels re-decodes every visible tile, seconds of worker time, and each style holds its own bitmap cache of up to 180 tiles.
Change: workers return raw samples per channel once; a WebGL2 layer under deck.gl applies window, colour and additive blending per frame. A smaller first step keeps Canvas2D and re-windows cached raw tiles through a lookup table in the worker.
Effort: large (replaces decision 4.4's Canvas2D compositing; minimap, panels, Cell Query pictures and screenshots share the composer). Tradeoff: one more WebGL context per view; uint16 textures need WebGL2.
Validate: time from slider change to all tiles redrawn, decode count, worker CPU, on the demo and the 19-plex QPTIFF.

**B2. Gridded boundary sidecar for Xenium, reusing the Atera reader (optional preprocessing).**
Bottleneck: the demo's `cell_boundaries.parquet` has 36 row groups of one million rows and no page index (footer check), each group's vertices spanning much of the slide, so a view reads 4–9 groups: 19 MB for 5,000 cells and 28 MB for 100,000 (measured); cold outlines take 10.9–12.5 s at 66,000 cells and nuclei 7 s more. No finer pruning is possible from the file as written.
Change: a script writes `cells.gridded.zarr.zip` in Atera's `gridded_polygon_sets` layout (500 µm tiles, five levels, uint8 vertices relative to each cell's box), named in `explorer.json`; `ateraFormat.ts` already decodes that layout, so Xenium reads tiles of the view instead of row groups, and coarser levels serve zoomed-out views. For hosts without the sidecar, drop the `cells.parquet` subselect from the DuckDB query and filter edge cells from the overview.
Expected impact: inferred order-of-magnitude fewer bytes per view and no DuckDB on the path; Atera's own timings are undocumented, so this needs measuring.
Effort: medium. Tradeoff: quantisation of about 0.1 µm for a 25 µm cell, below the pixel size; hosts must add a file; two code paths.
Validate: the Phase 17 table (cold ready time, bytes, requests) with and without the sidecar.

**B3. Viewport and selection cells from the in-memory overview, not DuckDB (Xenium; existing data).**
Bottleneck: every gene overlay whose box changes runs `readXeniumCellColumnsInBbox` on `cells.parquet` through DuckDB (`xeniumDatasetReaders.ts:821`), box selections do the same, a lasso downloads DuckDB's spatial extension (4.4 MB from extensions.duckdb.org), and the warm-up keeps a 46-request, 45 MB read of `cells.parquet` only to warm DuckDB's file cache (review R4 lead 1). The overview already holds every cell with its area and counts in file order plus a bucket index, and R4 verified parity with DuckDB on 183 boxes.
Change: select cells and rows from the overview index; point-in-polygon with `roiSelectionContains`; keep DuckDB for exports that need other columns.
Expected impact: removes the DuckDB stage from the overlay and selections and the warm-up read; the stage time is already logged as `viewportCellsMs`, so the gain is one Log line to measure.
Effort: small to medium. Tradeoff: relies on overview index equalling the file row, which `cellOutlines` already assumes; edge cases at float boundaries differ.
Validate: `viewportCellsMs` before and after over a pan script; request counts on load; lasso with extensions.duckdb.org blocked.

Hypotheses without evidence: the 1.5 s cell-ID enrichment of Zarr transcript points through DuckDB (hit rate unknown), and the 9–12 s first paint of the zipped 486k-cell Atera run (no round-trip breakdown).

## First investments and limits

First feature: A1. It is the only one that is both new science for the primary platforms and buildable on existing data and existing workers.
First optimization: B1, because it works on every dataset, every image modality and is a prerequisite for A2. B3 is the quickest win and could ship first if a week is all that is available.
Not reviewed: Visium HD, MERSCOPE, CosMx, OME-Zarr internals, the 3D volume and section stack, the Python worker, CSS and accessibility. Unresolved: no Atera boundary timing exists, the contrast-change cost has never been measured in the app, and the overview-to-file-row assumption needs a test.
