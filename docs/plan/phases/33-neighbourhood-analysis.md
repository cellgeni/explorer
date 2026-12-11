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

## Decisions

The user asked for the feature without settling these; they are the
defaults chosen while building, each open to change.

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
  code runs on the main thread.
- **D10. The matrix's colours.** Classes down and across, each tile the
  pair's z-score or `log2((observed + 1) / (expected + 1))` (Value), on a
  diverging scale from blue (−) through grey (0) to red (+), symmetric about
  0 at the largest magnitude shown. The grey midpoint follows the
  background: `#f0efec` on light, `#383835` on dark. Tiles where the
  shuffles never varied are blank. Up to 100 classes; past 40 the tiles are
  12 px.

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

- [ ] **One worker shuffles.** 1,000 shuffles of the demo take about a minute,
      where squidpy spreads them over every core. A pool sharing the pairs (a
      `SharedArrayBuffer` where the page is cross-origin isolated, copies where
      not) would divide it.
- [ ] **No closed form.** Join-count statistics give the expectation and
      variance under shuffling without shuffling; the matrix could offer them
      for an instant first look.
- [ ] **Distances are to centres.** Not to outlines, so two touching large
      cells can be further apart than two small ones a gap apart.
- [ ] **One dataset at a time.** Neither the condition nor the matrix spans a
      collection's sections (the review's cross-section comparison needs the
      collection's statistics path).
- [ ] **Group by is not in the link**, for the matrix as for every plot;
      `plot=neighbourhood` is, and since 2026-12-11 Radius, Shuffles and
      Value are, as `nbhd=` (`neighbourhoodSettings.ts`), held in App as the
      plot kind is.
- [ ] **Colour Cells holds every value on the main thread** as a metadata
      track (an object per cell), as every track does: a 369 ms task on the
      demo.

## Later

- Shuffles across a worker pool (above).
- Neighbourhood composition per cell: the share of each class within `r`,
  as columns, for niche clustering.
- Ripley's K or a co-occurrence curve over distances, as squidpy's
  `co_occurrence`.
- Distances to outlines where the dataset has them.
