# Phase 33 — Neighbourhood Analysis

Requested 2026-12-02 as feature A1 of the 2026-12-02 feature and
optimization review (branch `claude/explorer-recommendations-review-1b7e43`,
`REVIEW_PROPOSAL.md`): which classes sit next to which, on the cells the app
already holds, for Xenium and Atera first. Built the same day: M1 (the
neighbour search, distances in Cell Query, Colour Cells) and M2 (the
enrichment matrix in Plots).

The review's scope, as built:

- a Cell Query condition "within d µm of class X";
- a class-by-class enrichment matrix in Plots: observed over expected
  neighbour counts, with the classes shuffled among the cells;
- a "distance to the nearest cell of class X" column, usable to colour the
  cells and to export.

Nothing needs preparing: positions are the overview's cell centres, and
classes are any set Cell Query and Plots already offer.

On 2026-12-13 one PR closed the Known Gaps but one (I to N below): exact
values, a pool of shuffle workers, distances between the edges of discs of
the cells' areas, `Group by` in the link, and Colour Cells by row. The user
dropped the cross-section gap the same day.

## Decisions

The user asked for the feature without settling D1 to D10; they are the
defaults chosen while building, each open to change. D11 to D13 and the
change to D4 came with the Known Gaps on 2026-12-13.

- **D1. Neighbours are cell centres within a radius.** Two cells are
  neighbours when their centres are at most `r` apart, in the dataset's
  length unit (µm, or "units" where a SpatialData store has no scale). The
  edge counts. This is squidpy's
  `spatial_neighbors(coord_type='generic', radius=r)` graph, so results can
  be checked against it; no Delaunay or k-nearest graph.
- **D2. Distance to the nearest other cell.** A cell's distance to classes
  is to the nearest cell of them that is not itself, so a tumour cell's
  distance to Tumour is to the next tumour cell. A cell with no other such
  cell, or no position, has no value, and never matches.
- **D3. Distances are a Cell Query column.** Add condition › Neighbourhood
  lists "Distance to a {set} class" for each class set. The condition picks
  the classes and bounds the distance with the number operators: `At most
20 µm` is "within 20 µm of". It starts at At most 20 and is left out
  until a class is chosen. The column ID holds the set and classes
  (`near:{set}:{class},{class}`, with `%`, `:` and `,` escaped), so
  `query=` keeps the condition. The query worker works the column out from
  the cells' positions, sent once per dataset when the first distance is,
  and drops a distance column no condition uses any more.
- **D4. Colour Cells.** A distance condition's `Colour Cells` reads every
  cell's distance from the worker and adds it as a metadata track,
  "Distance to {classes} ({set}), µm", with ID `neighbourhood:{slug}`,
  then colours the cells by it. Saving it again replaces it. It is listed
  and removed with the other tracks and is read by Plots, Python and Cell
  Query as one. The CSV of Cell Query's table exports the column.
  **DECISION** (2026-12-13, the user chose distance tracks only; how, Claude):
  the track is held by row, the worker's `Float64Array` beside the
  overview's cells (`rowsCellMetadataTrack`), and colours each cell by its
  row; the list of an object per cell is made only when something reads
  it. Other tracks keep their lists.
- **D5. Enrichment is squidpy's `nhood_enrichment`.** For classes `a` and
  `b`, the count is the neighbour pairs from `a` cells to `b` cells, each
  pair counted both ways (so a pair within a class counts twice). The
  classes are shuffled among the cells that have one, and the z-score is
  the count less the shuffles' mean over their standard deviation (ddof 0).
  Cells in no shown class take no part; a cell in several classes counts in
  each, and keeps its classes together when shuffled. The selection, which
  overlaps the classes, is left out, and Group by › Datasets is not offered.
- **D6. Radius 20 µm by default.** About two cell widths on the Xenium
  demo: 14.5 million pairs there. The Radius field changes it.
- **D7. 100 shuffles by default, seeded.** Shuffles offers 100, 200, 500
  and 1,000; the compact profile stops at 200. The shuffles are seeded
  (mulberry32, seed 1), so the same classes and radius give the same matrix.
  Since 2026-12-13 the seed is a block's (D11), and Shuffles also offers
  `None (exact)` (D12).
- **D8. Pairs are counted before they are held.** The pairs are adjacency
  lists of 4 bytes a pair. Each profile holds up to a number of pairs
  (compact 16 M, balanced 40 M, expanded 80 M); past it the panel says how
  many pairs the radius makes and asks for a smaller one.
- **D9. Workers.** Distances run in the Cell Query worker. The matrix runs
  in a neighbourhood worker of its own per dataset, given the cells' IDs
  and positions once; it keeps the pairs of the last radius, so changing the
  set, shuffles or classes finds no pairs again. It shuffles in steps of
  about 100 ms, reporting progress between them, so Cancel and a new run
  are taken within a step. Without a Worker, or after one fails, the same
  code runs on the main thread. Since 2026-12-13 the worker shares the
  shuffles out among shuffle workers (D11).
- **D10. The matrix's colours.** Classes down and across, each tile the
  pair's z-score or `log2((observed + 1) / (expected + 1))` (Value), on a
  diverging scale from blue (−) through grey (0) to red (+), symmetric about
  0 at the largest magnitude shown. The grey midpoint follows the
  background: `#f0efec` on light, `#383835` on dark. Tiles where the
  shuffles never varied are blank. Up to 100 classes; past 40 the tiles are
  12 px.
- **D11. Shuffles across a pool of workers.** **DECISION** (2026-12-13,
  Claude): the shuffles are cut into blocks of 10, each seeded from the
  run's seed and its index, and the blocks' means and variances merge in
  block order (Chan's parallel Welford), so the matrix is the same on any
  number of workers. The session starts the shuffle workers and gives the
  neighbourhood worker a `MessageChannel` port to each, so the pairs and
  blocks never pass the page's thread and no worker starts another. The
  pairs are shared in a `SharedArrayBuffer` where the page is cross-origin
  isolated, and copied otherwise, to only as many workers as the copies fit
  the profile's budget. Workers: compact 1, balanced 4, expanded 8, never
  more than the cores less one; copies: 0, 80 M and 240 M pairs. With fewer
  than two usable, the neighbourhood worker shuffles alone. A failed shuffle
  worker's block goes to another. Why: one worker took about a minute for
  1,000 shuffles of the demo, and squidpy uses every core. The matrices
  differ from those before by the shuffles' noise, as another seed's would.
- **D12. Exact values first, then the shuffles.** **DECISION** (2026-12-13,
  the user): where each cell is in one class, the expectation and variance
  under shuffling come from join-count statistics, without shuffling
  (`neighbourhoodExact.ts`), worked out in `BigInt` over a common
  denominator so the variance does not cancel away. They are shown as soon
  as the counts are, and the shuffles' values replace them; Shuffles ›
  `None (exact)` keeps them as the result. The default stays 100 shuffles,
  so the matrix still matches squidpy's method. With cells in several
  classes there are no exact values; `None (exact)` then asks for shuffles.
  Why: an instant first look, and the shuffles' answer to compare with.
- **D13. Edges from a disc of the cell's area.** **DECISION** (2026-12-13,
  the user): Measure from › Edges, in Plots and in Cell Query's distance
  condition, takes each cell as a disc of its area (radius
  `sqrt(area / π)`), and measures the gap between discs: the centres'
  distance less both radii, 0 where they overlap. It is offered where the
  lengths are micrometres and the cells have areas; cells without an area
  take no part. Outlines are not read, as they are not in memory for a
  million cells. The link writes `from:edges` in `nbhd=` and `nearEdges:`
  for the column.

## Tasks

- [x] **A. Neighbour search.** (M) `neighbourSearch.ts`: a static k-d tree
      over the targets for nearest distances (per-node boxes prune the
      search), and a bucket grid as wide as the radius for the pairs, counted
      before they are stored. Tests against a search of every pair
      (fast-check), with ties, cells at one point and cells without
      positions.
- [x] **B. Enrichment.** (M) `neighbourhoodEnrichment.ts`: `EnrichmentRun`
      counts the pairs by class and shuffles in steps, with a running mean and
      variance (Welford). Tests: counts against a count over every pair with
      cells in several classes; the shuffles' mean against the exact
      expectation; z-scores for classes that sit apart; the same seed, the
      same result.
- [x] **C. Cell Query distances.** (M) The `near:` column (D3), the store's
      `setPositions` and `setNearestDistanceColumn`, the worker messages, the
      session's replay after a failure, the condition's class picker, ranges
      from the worker, `query=`. Unit tests for the store, session and model.
- [x] **D. Colour Cells.** (S) D4: `handleSaveCellMetadataTrack` in the
      annotation workflow.
- [x] **E. Neighbourhood worker and session.** (M) `neighbourhoodCore.ts`,
      `neighbourhood.worker.ts`, `neighbourhoodSession.ts`,
      `useNeighbourhoodEnrichment`. Tests: progress, the pair limit, the
      kept radius, cancel and replace, the main-thread fallback.
- [x] **F. Plots › Neighbourhoods.** (M) The plot kind (`plot=neighbourhood`),
      Radius, Shuffles and Value, the canvas figure with a tip per tile, the
      table under Show numbers, SVG, PNG and CSV (a row per pair of classes:
      cells, observed, expected, standard deviation, z-score, log2 ratio).
      Tests for the model and the panel's hook.
- [x] **G. Validation.** Against squidpy, and timings; below.
- [x] **H. Docs.** UI reference, user guide, architecture, this file, the
      plan's row.
- [x] **I. Exact values.** (M, 2026-12-13) D12: `neighbourhoodExact.ts`,
      the `preview` message, `None (exact)`, the status "Exact values shown;
      shuffling …". Tests against every permutation of small layouts, cells
      in several classes, the shuffles' mean and spread, and a large slide's
      variance.
- [x] **J. Shuffle workers.** (L, 2026-12-13) D11: `EnrichmentShuffler`,
      `mergeShuffleStats`, `neighbourhoodShuffle.worker.ts` and its core, the
      coordinator in `neighbourhoodCore.ts`, the session's ports, the
      profile's budgets. Tests: the pool gives the matrix one worker gives,
      the budget, a failed worker, cancel.
- [x] **K. Edges.** (M, 2026-12-13) D13: radii in `neighbourSearch.ts` (a
      per-node largest radius in the tree; the graph's grid sized by the
      99th percentile, larger cells searched alone), Measure from in Plots
      and Cell Query, `from:edges`, `nearEdges:`. Tests against a search of
      every pair, with large cells.
- [x] **L. Group by in the link.** (S, 2026-12-13) `groupBy=`, held in App
      as `plot=` is, for every plot.
- [x] **M. Colour Cells by row.** (S, 2026-12-13) D4's change:
      `rowsCellMetadataTrack`, colours by row in `cellStyling.ts` and
      `cellPointStyle.ts`.
- [x] **N. Validation and docs.** (2026-12-13) Below; the Plots, Cell Query
      and link references, workers, the user guide.

## Validation

**Against squidpy (2026-12-02).** The Xenium demo's 1,414,155 cell centres
from `cells.parquet` and its graphclust labels from
`analysis/clustering/gene_expression_graphclust/clusters.csv` (25 clusters,
1,413,249 cells), radius 20 µm, 1,000 shuffles; squidpy 1.8 with
`spatial_neighbors(coord_type='generic', radius=20, delaunay=False)` and
`nhood_enrichment(n_perms=1000)`; the app's own modules in Node on the same
arrays.

| Comparison                    | Counts            | z-score correlation | Median relative difference | Largest relative difference |
| ----------------------------- | ----------------- | ------------------- | -------------------------- | --------------------------- |
| Explorer and squidpy (seed 0) | Equal, 28,897,458 | 0.99967             | 2.1%                       | 10.8%                       |
| squidpy seed 0 and seed 7     | Equal             | 0.99960             | 2.0%                       | 10.9%                       |

The counts are identical, every z-score has the same sign, and the
z-scores differ from squidpy's as much as squidpy's differ between seeds:
the difference is the shuffles' noise.

**Timings (2026-12-02, M3 MacBook).** In Node, on the same arrays: the
pairs at 20 µm in 0.85 s, 1,000 shuffles in 59 s (about 60 ms each, single
threaded); squidpy took 8.6 s for its graph and 15 s for 1,000 shuffles
across every core (numba).

In the app, a production build in headless Chromium on the GPU, from
Sanger, with main-thread long tasks from a `PerformanceObserver`:

| Step on the Xenium demo                                                       | Time   | Main-thread tasks over 100 ms                      |
| ----------------------------------------------------------------------------- | ------ | -------------------------------------------------- |
| Add condition › Distance to a graphclust class, to its classes listed         | 2.1 s  | One, 649 ms: the set's first read and class counts |
| Tick Cluster 14 (54,939 cells) to "191,124 of 1,414,155 cells match"          | 1.0 s  | None (longest 94 ms)                               |
| Colour Cells to the legend, and 3 s more                                      | 3.6 s  | One, 369 ms: the metadata track and its colours    |
| Plot › Neighbourhoods from the dot plot: graphclust read, 20 µm, 100 shuffles | 7.3 s  | One, 129 ms                                        |
| Shuffles › 500 at the kept radius                                             | 26.5 s | None                                               |

The 649 ms task is the one any condition on a class set has the first time
(the cells on the map, and each class's count); the 369 ms task is building
a metadata track of 1.4 million values and its colours, as an imported track
does. The distances and the shuffles themselves stay off the main thread.
In the dev build in the browser pane, the distances to Cluster 14 took
0.37 s in the query worker; the first matrix took 14.5 s while the dataset
was still loading.

**Known gaps (2026-12-13).** The same arrays, in Node and in the dev
build:

| Comparison on the demo at 20 µm             | z-score correlation | Median relative difference | Same sign |
| ------------------------------------------- | ------------------- | -------------------------- | --------- |
| Exact values and 1,000 shuffles (the app's) | 0.99982             | 1.5%                       | 625 / 625 |
| Exact values and squidpy's 1,000 (seed 0)   | 0.99990             | 1.5%                       | 625 / 625 |

The exact values take 53 ms in Node. The counts equal squidpy's, and the
largest difference from squidpy's z-scores is 6.2%, within the 10.9%
between squidpy's own seeds.

| Shuffles of the demo, 1,000, in Node | 1 thread | 2 workers | 4 workers | 7 workers |
| ------------------------------------ | -------- | --------- | --------- | --------- |
| Time                                 | 61.6 s   | 33.0 s    | 18.1 s    | 16.0 s    |

The matrices are identical bit for bit on every count of workers. In the
dev build in the browser pane, cross-origin isolated, on an 8-core M3: the
exact values showed 0.9 s after Plot › Neighbourhoods, 1,000 shuffles took
14.9 s on 7 workers (59 s on one before), `None (exact)` took 1.3 s, Edges
at 20 µm 2.5 s (27,326,198 pairs, 2.4 s of it in Node), and a new
`Group by` 1.9 s; a reload restored `groupBy=` and `nbhd=from:edges`. Cell
Query's distances to Cluster 14 took 354 ms from centres and 401 ms from
edges. Colouring the demo's 1.4 million cells by a distance, with the app's
own functions in Node: 356 to 730 ms from a list of an object per cell,
53 to 60 ms by row, the colours identical.

## Changed From The Review While Building

- **One column for both the condition and the track.** The review named a
  condition kind and a metadata track separately; a number column on
  distances serves the condition (At most d), the table, the sort and the
  CSV, and Colour Cells turns it into the track.
- **Pairs over all cells, labels per run.** The pairs depend on the
  radius alone, so the worker keeps them while the set, classes or shuffles
  change; cells in no class are skipped as the pairs are counted.
- **Class counts are kept per class.** Each column's state is worked out
  again whenever the columns in use change, which a distance's range does;
  the counts of a set's classes (a lookup per cell) are now kept for each
  class's cell list.
- **A k-d tree for distances, not the overview's bucket grid.** Distances
  to a class that sits in one part of the slide took 4.2 s with a grid-like
  split-plane bound on 1.4 million synthetic cells; with each node's box as
  the bound they took 0.5 s.

## Known Gaps

- [x] **One worker shuffles.** Closed 2026-12-13 (J, D11): a pool of up to
      8 shuffle workers; 1,000 shuffles of the demo in 14.9 s on 7, from 59 s.
- [x] **No closed form.** Closed 2026-12-13 (I, D12): exact values first,
      and Shuffles › `None (exact)`.
- [x] **Distances are to centres.** Closed 2026-12-13 (K, D13): Measure from
      › Edges, between discs of the cells' areas. Outlines themselves are
      not read (Later).
- [x] **One dataset at a time.** Neither the condition nor the matrix spans a
      collection's sections (the review's cross-section comparison needs the
      collection's statistics path). **Not pursued.** **DECISION**
      (2026-12-13, the user): the gap is dropped.
- [x] **Group by is not in the link.** Closed 2026-12-13 (L): `groupBy=`,
      for every plot.
- [x] **Colour Cells holds every value on the main thread.** Closed
      2026-12-13 (M, D4): the distance track is held by row, and colouring
      the demo takes about 60 ms where the list took 360 to 730 ms.

## Later

- Neighbourhood composition per cell: the share of each class within `r`,
  as columns, for niche clustering.
- Ripley's K or a co-occurrence curve over distances, as squidpy's
  `co_occurrence`.
- Distances to the outlines themselves, where the dataset has them, rather
  than to discs of the cells' areas (D13).
