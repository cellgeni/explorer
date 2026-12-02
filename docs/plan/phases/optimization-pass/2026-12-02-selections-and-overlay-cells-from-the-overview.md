# Selections And Overlay Cells From The Overview (2026-12-02)

Part of the [optimization pass](../optimization-pass.md).

Not one of the O tasks: B3 of the 2026-12-02 feature and optimization
review. On Xenium, the gene overlay's cells in view and a selection's cells
came from DuckDB queries of `cells.parquet`: each box the overlay read ran
`readXeniumCellColumnsInBbox`, a box selection `readXeniumCellsInBbox`, and a
lasso `ST_Within`, after downloading DuckDB's spatial extension. The ROI
warm-up also kept a read of the cells in view only to fill DuckDB's file
cache for selections (R4 lead 1). The overview already holds every row of
`cells.parquet` in row order, each with its ID, centre, transcript count and
area, and the viewer indexes it in buckets.

- **The overview as a source.** `xeniumOverviewCells`
  (`src/features/roi/roiOverviewCells.ts`) gives the rows of the cells in a
  selection, in row order, and the cell at a row, whose index is its row in
  the file and in the matrix. The rows come from the viewer's bucket index
  (`overviewCellIndicesInBbox`, `src/rendering/overviewCellIndex.ts`): a box
  whose buckets hold more than an eighth of the cells is walked in row order
  and stops at the limit; a smaller one gathers its buckets' cells and sorts
  them. The viewer and the selections share one index a cells array
  (`overviewCellIndexFor`). A lasso keeps the cells inside it by the even-odd
  rule (`roiSelectionContains`), as the AnnData platforms do.
- **Where.** The app passes the open dataset's overview to the ROI cells and
  gene expression loaders (`overviewCells`), so box and lasso selections, the
  Magic Lens, the Plots and Cell Query selections, the warm-up and the gene
  overlay take their cells from it. `XeniumDataset.cells` and
  `geneExpression` start DuckDB only without it; the overlay checks a few
  rows' cell IDs against the matrix's from the overview, as it did from the
  file. The warm-up's read beside its gene sample is gone. Compare panels'
  tools and collection previews, which open their sections' datasets
  themselves, still query DuckDB, as do outlines, transcripts and their
  exports, a panel cell's whole row (`cellRow`) and the dataset's extent.
- **Edges.** The lists are DuckDB's but for cells exactly on a box edge,
  where DuckDB-WASM binds a JavaScript number one unit in the last place off:
  R4 lead 1 compared 183 boxes on the demo, and 175 matched exactly, the
  other 8 only off at such cells. A lasso's edges follow
  `roiSelectionContains` rather than `ST_Within`.

Measured on the demo with production builds of main (`b042aa31`) and this
branch in headless Chromium on the M3 GPU (Metal) at 1728 × 1000, two runs
each, at view `1303,-1920,0,1.5` with `SNAP25` selected. Each run waits 25 s
after the dataset is ready, then drags the view 8 times, each far enough
(550 or 320 px) to leave the overlay's padded read, then draws a box and a
lasso. Times are the Log's: the overlay's `Viewport cell query` stage
(`viewportCellsMs`) and `ROI cells ready: … in`. Requests are counted for the
whole context, workers included.

| Measure                                             | Main                        | This branch         |
| --------------------------------------------------- | --------------------------- | ------------------- |
| First overlay, viewport cells                       | 1,753–2,909 ms              | 0–2 ms              |
| 8 pans, viewport cells (median, largest)            | 82–112 ms, 228–277 ms       | 0–1 ms, 1–2 ms      |
| Box selection's cells (314–328 cells)               | 139–163 ms                  | 6–8 ms              |
| Lasso selection's cells (217–230 cells)             | 0.9–1.5 s, spatial download | 6–8 ms, none        |
| `cells.parquet` in the 25 s after ready             | 18 requests, 35.9 MB        | 6 requests, 14.7 MB |
| `cells.parquet` until ready (the overview's worker) | 16 requests, 21.4 MB        | the same            |

The branch's 6 requests after ready are the viewer's own DuckDB client,
which main makes too: with cell outlines off 4 remain, read as that client
starts (by their timing, the dataset's extent, `readXeniumExtent`), and the
outline query's centroid filter makes the other 2. Main's other 12 (21.2 MB) were the warm-up's read for DuckDB's file
cache; its pans then came from that cache, with no requests.

With extensions.duckdb.org blocked, DuckDB cannot load `parquet` or
`httpfs`. On main the overlay never came (none in 90 s) and both selections
failed (`ROI cells failed`, 0.9 s); on the branch the overlay, the pans
(0–1 ms) and both selections (6 ms) were as above, and only outlines, which
still need DuckDB, were missing.

Tests: `src/rendering/overviewCellIndex.test.ts` (the cells in a box in
order, edges included, through both walks, with a limit and a test, and one
index a cells array), `src/features/roi/roiOverviewCells.test.ts` (rows and
cells, the limit, a self-crossing lasso by the even-odd rule, an overview
without cell IDs, and each cell's index as its row in the fixture
`cells.parquet`, three row groups, read through the overview worker),
`src/datasets/xeniumDataset.test.ts` (box, lasso and limited selections and
the overlay, joined by row or read by cell ID, with no DuckDB client
started), and the App test of the warm-up, whose cells loader is now given
the overview.
