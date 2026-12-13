# Optimization Pass

- [ ] Tune interaction performance, memory pressure, fetch/decode concurrency,
      and rendering cost without changing product behaviour. Planned
      2026-11-25: [Plan](optimization-pass/plan.md). All 22 tasks were built by
      2026-11-27; the memory ceiling O20 proposed was not pursued
      (2026-12-13).

Work recorded so far: vendor chunk groups (React, deck.gl, DuckDB-WASM, spatial
I/O, codecs) cut the entry chunk from about 1.26 MB to about 427 kB; heavy
readers are lazy-loaded; and the structural refactor in
[the refactor record](../engineering.md#application-structure-and-refactor-record) is complete.

## Plan

The [plan](./optimization-pass/plan.md) of 2026-11-25: rules, the code map,
scenarios, the 22 tasks (O1–O22), the baseline, risks and the answered
questions.

## Work Recorded

One page per change, in the order they were recorded.

- [Expression And Rendering Rework](./optimization-pass/2026-11-expression-and-rendering-rework.md) (November 2026)
- [Worker Moves](./optimization-pass/2026-11-13-worker-moves.md) (2026-11-13)
- [Range-Read Xenium H5 Fallback](./optimization-pass/2026-11-15-range-read-xenium-h5-fallback.md) (2026-11-15)
- [Bundle Check](./optimization-pass/2026-11-16-bundle-check.md) (2026-11-16)
- [JPEG 2000 Decode-Only WASM Build](./optimization-pass/2026-11-19-jpeg-2000-decode-only-wasm-build.md) (2026-11-19)
- [Million-Cell Embeddings](./optimization-pass/2026-11-24-million-cell-embeddings.md) (2026-11-24)
- [Outlines Read As Lists](./optimization-pass/2026-11-25-outlines-read-as-lists.md) (2026-11-25)
- [Cell ID Maps Built On First Use](./optimization-pass/2026-11-25-cell-id-maps-built-on-first-use.md) (2026-11-25)
- [Outlines Coloured By ID](./optimization-pass/2026-11-25-outlines-coloured-by-id.md) (2026-11-25)
- [App Renders On A New Hover](./optimization-pass/2026-11-25-app-renders-on-a-new-hover.md) (2026-11-25)
- [Range Read Timeouts And Retries](./optimization-pass/2026-11-26-range-read-timeouts-and-retries.md) (2026-11-26)
- [Cancelled Loads Stop Their Reads](./optimization-pass/2026-11-26-cancelled-loads-stop-their-reads.md) (2026-11-26)
- [TIFF Opens In Fewer Rounds](./optimization-pass/2026-11-26-tiff-opens-in-fewer-rounds.md) (2026-11-26)
- [Auto-Contrast Reads Tiles Together](./optimization-pass/2026-11-26-auto-contrast-reads-tiles-together.md) (2026-11-26)
- [Failed Zarr Decode Workers Stay Failed](./optimization-pass/2026-11-26-failed-zarr-decode-workers-stay-failed.md) (2026-11-26)
- [OME-Zarr Shard Ranges Kept Across Loads](./optimization-pass/2026-11-26-ome-zarr-shard-ranges-kept-across-loads.md) (2026-11-26)
- [Xenium Outline Queries In Less Memory](./optimization-pass/2026-11-26-xenium-outline-queries-in-less-memory.md) (2026-11-26)
- [Overview Cells In Fewer Passes](./optimization-pass/2026-11-26-overview-cells-in-fewer-passes.md) (2026-11-26)
- [Shorter Request Chains On Load](./optimization-pass/2026-11-26-shorter-request-chains-on-load.md) (2026-11-26)
- [Expression Colours Written Per Batch](./optimization-pass/2026-11-27-expression-colours-written-per-batch.md) (2026-11-27)
- [AnnData Tables Read In Place](./optimization-pass/2026-11-27-anndata-tables-read-in-place.md) (2026-11-27)
- [Visium HD Tables Read In A Worker](./optimization-pass/2026-11-27-visium-hd-tables-read-in-a-worker.md) (2026-11-27)
- [A CSR Matrix Kept In The H5 Worker](./optimization-pass/2026-11-27-a-csr-matrix-kept-in-the-h5-worker.md) (2026-11-27)
- [CSV Files Parsed In A Worker](./optimization-pass/2026-11-27-csv-files-parsed-in-a-worker.md) (2026-11-27)
- [Dataset Resources Released With Them](./optimization-pass/2026-11-27-dataset-resources-released-with-them.md) (2026-11-27)
- [Memory Held, Counted](./optimization-pass/2026-11-27-memory-held-counted.md) (2026-11-27)
- [Panels Loaded On First Use](./optimization-pass/2026-11-27-panels-loaded-on-first-use.md) (2026-11-27)
- [Outlines Simplified For The Zoom](./optimization-pass/2026-11-29-outlines-simplified-for-the-zoom.md) (2026-11-29)
- [Tiles Decoded Once, Windowed On The GPU](./optimization-pass/2026-12-02-tiles-decoded-once-windowed-on-the-gpu.md) (2026-12-02)
- [Selections And Overlay Cells From The Overview](./optimization-pass/2026-12-02-selections-and-overlay-cells-from-the-overview.md) (2026-12-02)
- [Cold TIFF Hosts Warmed While The Header Reads](./optimization-pass/2026-12-03-cold-tiff-hosts-warmed-while-the-header-reads.md) (2026-12-03)

## Known Gaps

- [x] No app-wide memory ceiling. The tile LRU (with eviction telemetry), the
      OME-Zarr chunk cache and the IndexedDB cache each evict on their own,
      with budgets that scale with device memory. One tile budget across
      channels, in bytes, is proposed in
      [Memory Held, Counted](optimization-pass/2026-11-27-memory-held-counted.md).
      **Not pursued.** **DECISION** (2026-12-13, the user): each cache keeps
      its own budget; the one tile budget is not built.
- [ ] Main-thread exceptions to the worker convention: the fetching in
      zarrita reads, and the AnnData table code, for both H5AD backends,
      except a CSR `.h5ad`'s gene scan, which runs in the H5 worker. The
      moves so far, with their measurements, are under
      [Worker Moves](optimization-pass/2026-11-13-worker-moves.md) and in the
      closed items below.

## Closed Open Items

Moved from [Open Items](../archive/history.md#the-open-items-page-2026-11-13-to-2026-12-02) when the plan was split (2026-11-13).

Other gaps found in the review:

- [x] zarrita's copy of row ranges and columns (2026-12-12,
      [#680](https://github.com/cellgeni/explorer/pull/680)). zarrita copies
      a selection one innermost row at a time, and a column-major array one
      value at a time: a Xenium demo tile's five transcript arrays (542,004
      rows, column-major) took about 340 ms of the main thread to assemble.
      `getRows` copies each chunk's rows in one go, a column-major chunk a
      column run at a time, and one column in one loop, for arrays chunked
      only by row: about 1 ms for the tile. Xenium's and Atera's transcript
      tiles, Atera's `cell_summary` and Xenium's `gene_category` read
      through it. **DECISION** (2026-12-12, Claude): the hyparquet reads
      left on the main thread stay there, because each reads a footer or
      one page of rows: `Browse File`'s footer and first rows, and the
      Xenium warm-up's `cells.parquet` footer.

- [x] What memory is held, counted (O20, 2026-11-27): Data access notes
      shows what each cache and worker pool holds
      ([Memory Held, Counted](optimization-pass/2026-11-27-memory-held-counted.md)).
- [x] Main-thread work moved to workers or made cheaper (2026-11-27). O16
      gave Visium HD positions and bin mappings workers of their own
      ([Visium HD Tables Read In A Worker](optimization-pass/2026-11-27-visium-hd-tables-read-in-a-worker.md)).
      O17 moved a CSR `.h5ad`'s gene scan into the H5 worker
      ([A CSR Matrix Kept In The H5 Worker](optimization-pass/2026-11-27-a-csr-matrix-kept-in-the-h5-worker.md)).
      O15 made the AnnData table's passes cheaper: on the 598,222-cell
      460-plex zip, whose table is AnnData Zarr, a load spends 0.33–0.38 s
      on making the cell IDs unique, counting string columns' values and
      number columns, against 1.3 s, and the CSR scan for a gene
      0.22–0.26 s, against 0.69–0.70 s
      ([AnnData Tables Read In Place](optimization-pass/2026-11-27-anndata-tables-read-in-place.md)).
      O18 moved two parsers that were not listed until 2026-11-16, an
      annotation file named by `annotationUrl=` (`customAnnotations.ts`) and
      an embedding's projection CSV (`analysisEmbeddings.ts`), into a worker
      ([CSV Files Parsed In A Worker](optimization-pass/2026-11-27-csv-files-parsed-in-a-worker.md)).
      SpatialData points have been read in a worker since they were first
      read (2026-12-03).
- [x] Byte-range cache eviction read every cached range (2026-11-13). After
      each write, `evict` (`src/data/persistentByteRangeCache.ts`) called
      `getAll()` on the store, so the bytes of every cached range (up to 256 MiB)
      were deserialised on the main thread to add up their sizes. Database
      version 2 keeps each range's size and last access in a store of its own,
      indexed by access time, and the totals in one record: a write reads two
      small records and, over a limit, deletes ranges oldest access first from
      the index, in the same transaction. A read updates only the access time,
      where it rewrote the bytes. Version 1 ranges are dropped on upgrade. CPU
      profiles of the 460-plex zip loading until the gene search is ready
      (unminified production builds, headless Chromium, local mirror, two runs
      each): the cache module took 686–825 ms of main-thread time before, 624–745
      ms of it in `request.onsuccess` and up to 62–75 ms in one busy stretch,
      and 47–48 ms after, mostly copying the bytes it stores, with no more than
      6 ms in any stretch. Both builds cached the same 255 ranges (26 MB), and a
      second load read them from the cache.

Original-brief items with no outcome:

- [x] DuckDB ExternalFileCache evaluation. Checked 2026-11-12: the bundled
      DuckDB (v1.5.1) has it on by default (`enable_external_file_cache = true`,
      `validate_external_file_cache = VALIDATE_ALL`), and the app does not
      change it. DuckDB still reads Xenium boundaries, ROI cells, cell
      transcripts and gene expression. Measured the same day on the Xenium
      demo in headed Chromium, counting the DuckDB workers' requests over CDP,
      with the cache on and off:
  - Returning to a boundary viewport: about 107 requests and 103 MB of
    `cell_boundaries.parquet` (18–23 s) on every return with it off; 0–4
    requests and 0–6 MB (1.5–2.8 s) with it on, 0 from the second return.
  - Redrawing the same or an overlapping ROI box: 11 requests per query off,
    0 on (0.13–0.16 s). Opening the same Cell card again: 101 requests and
    95 MB off, 4 and 6 MB on.
  - `VALIDATE_ALL` costs no requests (one `HEAD` per file per instance). The
    app's IndexedDB cache is not in front of DuckDB, and Chrome's HTTP cache
    did not hold the 1.5 MB boundary ranges. Keep the default; each instance
    holds what it read (about 120 MB on the boundary instance) in its worker.
    The boundary and ROI instances stay separate, because each runs one
    query at a time and a cold boundary query took about 20 s (about 7 s
    since the FLOAT cast below).
- [x] Xenium boundary queries read nearly all of `cell_boundaries.parquet`
      (95–103 MB of 109 MB, even for one cell). Found and fixed 2026-11-12.
      `vertex_x`/`vertex_y` are FLOAT and the `BETWEEN ? AND ?` parameters
      DOUBLE, so DuckDB cast the column and pruned no row groups (36 of 36
      read where the statistics allow 13). The bounds are now cast
      (`BETWEEN CAST(? AS FLOAT) AND CAST(? AS FLOAT)`, `betweenSql` in
      `src/data/gexSelection.ts`).
  - Measured on the Xenium demo in headed Chromium, counting the DuckDB
    workers' requests over CDP with the external file cache off: a cold
    Cell-card boundary query went from 103 requests, 96 MB and 25.1 s to 38
    requests, 35 MB and 7.1 s, with the same 27,337 rows.
  - The `transcripts.parquet` queries had the same mismatch (`x_location` and
    `y_location` are FLOAT; 7.1 GB in 2,117 row groups on the demo) and cast
    their bounds too: the ROI transcripts CSV, exact-point queries (cell IDs
    for Zarr points, or the points without a Zarr), the Parquet
    z-distribution fallback and `gexFromTranscriptsParquet`. The statistics
    allow 11 of the 2,117 row groups for a 300 µm box at the slide centre.
    The effect in the browser is not measured.
  - `cells.parquet` centroids are DOUBLE and are not cast. The cast is
    harmless on a DOUBLE column. In a DuckDB v1.5.1 test in Node, it still
    pruned (3.3 of 32.5 MB read with or without it). The bounds move by
    less than half a FLOAT step, under 1 nm below 32,768 µm. One of 17,843
    test rows lay in that sliver. On a FLOAT test file the same query read
    16.4 of 16.6 MB uncast and 1.7 MB cast, with the same rows.
- [x] Every Xenium demo load downloads the whole 433 MB
      `cell_feature_matrix.h5`: the ROI warm-up falls back from the
      feature-major Zarr matrix to the H5 file, which h5wasm reads whole. Seen
      on `main` (`f6dcb88`) on 2026-11-12. Traced and fixed the same day:
  - Cause: the viewport warm-up's 32-cell gene sample (`useRoiWorkflow`)
    went through `loadDatasetRoiGeneStats`, whose Zarr read throws without
    `csc/` arrays and then fell back to `gexFromCellFeatureMatrixH5`. The
    request's CDP initiator stack: `loadH5MatrixUncached` ← `loadH5Matrix` ←
    `loadRoiGeneStatsMatrix` ← `loadDatasetRoiGeneStats` ← the warm-up. The
    bucket sends no `Cache-Control` and Chrome did not keep the file (a warm
    profile downloaded it again), so every load paid the download (52–65 s
    here), a 1.3–1.7 s main-thread block when it ended (h5wasm copying the
    file into its file system and decoding 1.4 million barcodes), and the H5
    notice under Data access notes.
  - Fix: the warm-up's two reads pass `allowH5Fallback: false`. Where the Zarr
    matrix cannot serve the cells, `loadDatasetRoiGeneStats` throws
    `RoiGeneStatsH5FallbackSkippedError` instead of reading the H5, and the
    warm-up ends without the gene sample or the enriched-genes reference (the
    log says "no matrix sample"). Datasets with CSC arrays warm up as before.
    A drawn ROI, a cell and the Magic Lens still fall back, with the notice.
    On the demo the warm-up now takes 2.5 s with no H5 request; the first
    ROI's genes take about 52 s, the download the warm-up used to hide from
    an ROI drawn a minute or more after load. Since 2026-11-16 the warm-up
    reads the H5 by range ([above](optimization-pass/2026-11-15-range-read-xenium-h5-fallback.md#roi-warm-up-reads-the-h5-by-range-2026-11-16)).
  - Not done: reading cell rows from the feature-major Zarr. A cell's counts
    are spread over every gene's entries, so it means reading all of
    `indices`.

Found by the 2026-11-16 review:

- [x] The start screen preloaded `h5wasm` (2026-11-16). The
      `spatial-io-vendor` group in `vite.config.ts` put it, 3.7 MB of source
      with its WASM inlined, in one chunk with zarrita, geotiff and
      hyparquet, which the entry imports statically, so `index.html`
      preloaded it although the main thread imports `h5wasm` only lazily.
      Left out of every group, it builds into its own chunk (`hdf5_hl`,
      1,030 kB gzip) that loads on first import. The start screen's
      JavaScript fell from 7.1 MB (1,783 kB gzip) to 2.3 MB (753 kB gzip);
      in the browser it transferred 768 kB with no request for the chunk,
      and importing the chunk then wrote and read back an HDF5 file in
      144 ms. A test in `tests/config/viteConfig.test.ts` keeps `h5wasm` out
      of the groups. Workers bundle their own copy, as before.
- [x] The umbrella `deck.gl` package was a dependency but never imported
      (2026-11-16). The app imports the `@deck.gl/*` packages it uses
      directly. Removing it took 272 packages out of the lockfile, among
      them `@deck.gl/carto`, `geo-layers` and `mesh-layers`. The production
      audit (`npm audit --omit=dev`) went from 16 advisories (9 high) to
      one, `qs` through duckdb-wasm. The bundle did not change. `h5wasm` is
      pinned at 0.10.2, the version the lockfile already held, so every
      dependency is now pinned.
- [x] `npm audit` reported 22 advisories (8 high) once `deck.gl` was gone, all
      but `qs` in the dev tools (2026-11-16): Vite's dev server
      (`launch-editor`), Vitest's mock server, and minimatch, brace-expansion,
      postcss, nanoid, source-map-js, browserslist, undici and zod under ESLint,
      typescript-eslint, Vite and jsdom. Vite went from 8.0.12 to 8.3.8, Vitest
      and `@vitest/coverage-v8` from 4.1.7 to 4.1.12, ESLint from 10.3.0 to
      10.15.0 and typescript-eslint from 8.59.2 to 8.73.0, none a major version,
      and `npm audit fix` moved the rest within their ranges; `qs` and
      `side-channel` are the only runtime packages that changed, and neither is
      in the bundle. `npm audit` now reports none. Vite 8.3 folds 19 small
      shared chunks the start screen already preloaded into the entry (767 kB to
      852 kB, 216 kB to 243 kB gzip), so `index.html` preloads 18 files where it
      preloaded 37, and 745 kB gzip of JavaScript where it preloaded 754 kB. Two
      chunks that were not preloaded went into the lazy `h5adDataset` chunk and
      the workers, not the entry.
- [x] When a Zarr decode worker failed, its chunks decoded on the main thread
      with no notice (`workerZarrCodecs.ts`), and the pool started new
      workers for the next chunks, which failed the same way. With the worker
      script answering 404, as an old tab does after a deploy, the Xenium
      demo started 19 workers in 20 s of gene colouring, transcript density
      and zooming. Since 2026-11-17 the pool fails a worker's requests with
      `ZarrDecodeWorkerError`, unlike a chunk that does not decode, and after
      one the codecs decode on the main thread until reload: one worker
      start in the same session. Data access notes shows "Zarr decoding",
      which outlasts the dataset's notices, and the console has a warning.
      A chunk a worker cannot decode still goes to the main thread alone.
      OME-Zarr tiles and SpatialData labels use the same pool and still
      start new workers after a failure.
- [x] `parseCsvRows` was defined twice (2026-11-29), which O18 left: the
      annotation import's read RFC 4180 quoting with a chosen delimiter
      and dropped the formula guard of our exports; the projection CSVs'
      opened a quoted field at any `"` and split on commas only. One parser
      in `utils/csv.ts` now reads both, with the delimiter as an argument;
      the annotation import still drops the guard. For a well-formed file
      nothing changes; a `"` inside an unquoted projection field is now
      read as written, where it had joined the rest of the file into one
      field. A property test reads back what `formatCsv` writes.

Closed by the pass's tasks:

- [x] Every expression batch recoloured every cell: `packCellPointColors`
      ran over all cells (`ViewerCore.tsx`), twice per read, and above
      500,000 cells expression is read by viewport, so on large Xenium
      datasets it ran on pan and zoom (O3 and O4). Outlines are coloured
      without being rebuilt since O4 (2026-11-25), and a batch after the
      first writes only its cells since O3 (2026-11-27): 0–28 ms rather
      than 55–96 ms a zoomed-in view on 1.4 million cells
      ([#478](https://github.com/cellgeni/explorer/pull/478))
      ([Expression Colours Written Per Batch](optimization-pass/2026-11-27-expression-colours-written-per-batch.md)).
- [x] The Xenium demo blocked the main thread for up to 4 s at a time in the
      first 30 s after load (O5, 2026-11-26). CPU profiles on 2026-11-12 put
      it on the load: hyparquet decoding `cells.parquet` (in a worker since
      2026-11-13), the first render with the overview layer build (2.3–3.0
      s), and the first JPEG 2000 decode (in workers since 2026-11-13). Over
      the first 30 s, the longest stretch is now 0.57–0.60 s, the first
      overview draw ([#468](https://github.com/cellgeni/explorer/pull/468))
      ([Overview Cells In Fewer Passes](optimization-pass/2026-11-26-overview-cells-in-fewer-passes.md)).
- [x] Hovering transcripts set App state to a new object on every pointer
      move, so App re-rendered as the pointer moved (O6, 2026-11-25). It
      now changes only when the hovered transcript does: App renders once
      for about 100 moves on one transcript, rather than about 100 times
      ([#440](https://github.com/cellgeni/explorer/pull/440))
      ([App Renders On A New Hover](optimization-pass/2026-11-25-app-renders-on-a-new-hover.md)).
- [x] Range reads had no timeout or retry (O7, 2026-11-26). On 2026-11-13, 3
      of 6 loads of the 460-plex zip from `ftp.ebi.ac.uk` had one or two
      range requests that took 55–90 s while the requests sent with them
      finished in under a second, and the load waited for them. They now go
      through `fetchWithRetry`
      ([#441](https://github.com/cellgeni/explorer/pull/441))
      ([Range Read Timeouts And Retries](optimization-pass/2026-11-26-range-read-timeouts-and-retries.md)).
      Not covered: DuckDB's own reads, the transcript zip that
      `@zarrita/storage` reads, the Visium HD nucleus mask read by geotiff's
      `fromUrl`, and whole-file reads such as CSV and matrix files.
- [x] Cancelling a load did not stop the old dataset's reads (O8,
      2026-11-26). After Cancel, a 1M-cell H5AD read on for 35 s, 197 MB,
      alongside the next load. A load's signal now reaches the dataset's
      shared first read and its requests
      ([#443](https://github.com/cellgeni/explorer/pull/443))
      ([Cancelled Loads Stop Their Reads](optimization-pass/2026-11-26-cancelled-loads-stop-their-reads.md)).
- [x] A pyramidal OME-TIFF opened in about 24 rounds of sequential range
      requests (O9, 2026-11-26, part of the SVS item). S7 opens in 2.5 s
      rather than 7.1 s at 300 ms a request
      ([#446](https://github.com/cellgeni/explorer/pull/446))
      ([TIFF Opens In Fewer Rounds](optimization-pass/2026-11-26-tiff-opens-in-fewer-rounds.md)).
- [x] QPTIFF auto-contrast read the coarsest level's tiles one at a time,
      about 15 s per channel against EBI (O10, 2026-11-26, part of the
      QPTIFF item). The six channels on at load are auto-contrasted in
      3.9–4.1 s rather than 6.6–6.8 s at 300 ms a request
      ([#449](https://github.com/cellgeni/explorer/pull/449))
      ([Auto-Contrast Reads Tiles Together](optimization-pass/2026-11-26-auto-contrast-reads-tiles-together.md)).
- [x] OME-Zarr chunks read over HTTP were not kept in the IndexedDB cache
      (O14, 2026-11-26). Chunk files come from Chromium's HTTP cache on a
      second load from a host that sends validators. A sharded array's
      range reads, which skip it, are now kept, and a second load of the
      test image makes no requests rather than 114
      ([#460](https://github.com/cellgeni/explorer/pull/460))
      ([OME-Zarr Shard Ranges Kept Across Loads](optimization-pass/2026-11-26-ome-zarr-shard-ranges-kept-across-loads.md)).
- [x] Per-URL caches that were never released (found 2026-11-16): one
      h5wasm worker per matrix file (`gex.ts`) and per Feature Slice file
      (`visiumFeatureSlice.ts`), transcript Zarr metadata and the TIFF
      loader's open files (O19, 2026-11-27). They now go with the datasets
      that read them, once no viewer, preview or dataset cache holds those:
      after ten datasets, each coloured, 2 Feature Slice workers stay rather
      than 4 ([#487](https://github.com/cellgeni/explorer/pull/487))
      ([Dataset Resources Released With Them](optimization-pass/2026-11-27-dataset-resources-released-with-them.md)).
- [x] Xenium's ROI warm-up read `cells.parquet` through DuckDB beside its
      gene sample, only to fill DuckDB's file cache for selections (R4 lead
      1, from the 2026-11-28 review). Selections, the lasso included, and the
      gene overlay take their cells from the overview since 2026-12-02 (B3),
      so the read went
      ([Selections And Overlay Cells From The Overview](optimization-pass/2026-12-02-selections-and-overlay-cells-from-the-overview.md)).
