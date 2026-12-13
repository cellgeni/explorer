# Phase 1 — Foundation And Migration

Goal: POC parity, but typed, modular, bundled, and with decode off the main
thread.

- [x] `npm create vite@latest` with React and TypeScript. Add ESLint, Prettier,
      Vitest, and Playwright.
- [x] Bundle deck.gl (`deck.gl`, `@deck.gl/core`, `@deck.gl/layers`) and remove
      the unpkg `<script>`.
- [x] `vite.config.ts`: exclude WASM packages from `optimizeDeps`,
      `assetsInclude: ['**/*.wasm']`, and dev-server COOP/COEP headers.
- [x] Port with types and tests: `coords.ts`, `cellid.ts`, `duckdb.ts` (was
      `quack.js`), `gex.ts` (Parquet and cell-feature-matrix Zarr only;
      transcript-Zarr GEX deleted), `tiff/loader.ts`, `tiff/tileCache.ts`, and
      `codecs/jpeg2000.ts`.
- [x] Define `SpatialDataset` and implement `XeniumDataset`.
- [x] Worker pool for JPEG-2000 decode and windowing; DuckDB in its own worker.
- [x] Zustand store and React chrome around the deck.gl/canvas core.
- [x] hyparquet first-paint scatter from `cells.parquet`.

Notes:

- First paint reads every centroid but skips the `cell_id` string column. (Phase
  4 later kept true cell IDs so annotations could color cells.) The demo loaded
  all 1,414,155 centroids in about 5 s, with no morphology or boundary requests
  at the top-level overview.
- Point radius comes from `cell_area`.
- Morphology loads after the overview and is on by default. Users can turn it
  off before loading.
- Tile decode failures reach the viewport error state.
- Boundaries load only when the visible overview-cell count is at or below
  `Boundary limit` (5,000 at the time). DuckDB is imported only when that
  threshold is met. See [4.9](../decisions.md#49-cell-boundaries) for margins and ordering.
- Low-zoom overview points were binned into representative points. Phase 4
  turned this off.
- The chrome was made more compact while keeping visible focus states and
  labelled controls.
- The brief's "immediate next steps" were all completed in Phases 1–2: scaffold
  and reproduce the POC; test `cellid` and `coords` first; move decode to a
  worker; refactor `gex.js` behind `XeniumDataset`; fix `httpfs` usage; add the
  S3 diagnostic check.

Definition of done: feature parity with the POC; 60 fps pan/zoom with the image
on; zero `any` in the data layer; deck.gl pinned; `cellid`, `coords`, and `gex`
unit-tested; runs against the demo dataset.

## Known Gaps

- [x] A Xenium run zipped with its files compressed, as GEO GSM7780153
      (XOA 1.0.1, 9.9 GB, the one public Xenium zip found) is, cannot be
      read in parts: it stores its four `*.zarr.zip` but deflates
      everything else, the morphology TIFFs (628 MB to 5.2 GB) included.
      Such a zip is refused when `cells.parquet` or
      `cell_feature_matrix.h5` is compressed. **Not pursued.** **DECISION**
      (2026-12-13, the user): such a zip stays refused, with its advice to zip
      again with `zip -0 -r`.

## Closed Open Items

- [x] Xenium runs zipped whole were refused, because only the page's
      `fetch` answered `<zip url>/<path>` from the zip, and Xenium reads in
      workers: DuckDB, the H5 matrix and the Parquet workers (2026-12-11).
      **DECISION (2026-12-11, Claude, asked to build the readers' open
      items):** give the workers the zip's directory along the paths
      private buckets' routes take, rather than read on the page. Each
      worker that reads dataset files is posted the registered zip folders
      when it starts and when they change (`connectZipFolders`,
      `acceptZipFolders`, `src/data/zipFolder.ts`) and wraps its own
      `fetch` with them; h5wasm's synchronous reads find a stored file's
      place from its local header (`src/workers/h5RangeFile.ts`); and DuckDB
      is posted each file's zip, offset and size before a query, which its
      request adapter turns into ranges of the zip and the file's own size
      and `Content-Range` (`src/workers/duckdbHttp.worker.ts`). Detection
      registers a zip holding `experiment.xenium` as the run's folder,
      reads an `explorer.json` in it, and refuses one whose `cells.parquet`
      or `cell_feature_matrix.h5` is compressed. A smoke test opens the
      private-bucket Xenium fixture zipped with `zip -0`: 12 cells through
      DuckDB, the image, and no request for a path inside the zip.

Moved from [Open Items](../archive/history.md#the-open-items-page-2026-11-13-to-2026-12-02) on 2026-11-14.

Other gaps found in the review:

- [x] Xenium still loads through free functions in `src/data/` instead of one
      `XeniumDataset` instance; the viewer's µm/px comes from OME-XML while
      `meta()` reads the manifest. Closed without a code change: the
      instances stay split by purpose, and both points are recorded as
      amendments to
      [4.6](../decisions.md#46-data-source-abstraction--capability-based).
      Checking this found that dataset instances are never released, now an
      open item.

Moved from [Open Items](../archive/history.md#the-open-items-page-2026-11-13-to-2026-12-02) on 2026-11-16.

Original-brief items with no outcome:

- [x] `tilesForBbox` returned edge tiles for a bbox wholly outside the image
      (fixed 2026-11-16). It clamped tile indices to the tile grid, not to the
      image: on a 250 × 180 px level at 1 µm/px with 100 × 80 px tiles,
      `{minX: -500, maxX: -100, minY: 0, maxY: 200}` gave column 0 of rows
      0–2, and `{minX: 260, maxX: 280, minY: 0, maxY: 50}` gave
      `{col: 2, row: 0}`, whose bounds stop at x 250. The TIFF and OME-Zarr
      loaders had their own copies, so a view panned off the left or top of
      an image requested that edge's tiles. Both loaders now call
      `tilesForBboxOnAxes` in `coords.ts`, which `tilesForBbox` also uses.
      A bbox that misses the image, only touches its edge, or only meets the
      unused part of a partial last tile gets no tiles, and both examples now
      give none. The `it.todo` in `coords.property.test.ts` is now two
      properties, one for bboxes that miss the image and one for bboxes that
      touch an edge. Example tests cover `coords.ts` and both loaders.
      `coords.ts` now measures a level that has no full-resolution size from
      its own pixels. Before, `tileBounds` measured it in level-0 pixels.
