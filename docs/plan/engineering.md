# Engineering Record

Application structure, dataset hosting, testing and CI, the tech stack, and risks.

## Application Structure And Refactor Record

### 7.1 Extractions (2026-06-07)

Checkpoint commits: `a22c90e Refactor app panels and feature models` and
`8cdfea2 Extract ROI and load error models`.

- **Components:** `AppStatusPanels`, the HUD panels (`DatasetHudPanel`,
  `LayerHudPanel`, `CellHudPanel`, `RoiHudPanel`), `EmbeddingPanel`,
  `CellInfoPanel`, `MorphologyChannelControls`, `MagicLensPanel`,
  `RoiGeneStatsPanel`, and `TranscriptStatusPanel`.
- **Models:** `cellDetailModel`, `morphologyChannels`, `magicLensModel`,
  `roiModel`, `transcriptLayerModel`, `transcriptLabels`, `geneControlsModel`,
  `annotationModel`, `diagnosticsDump`, `loadErrorModel`, and `slug`.
- Feature state unions live in feature model modules with narrow error types.
  `App.tsx` supplies `StructuredLoadError` where full diagnostics are needed.
- Error classification lives in `features/errors/loadErrorModel.ts`.
- ROI, Magic Lens, and transcript calculations, labels, keys, limits, and CSV
  formatting live in their feature models. (Request orchestration first stayed
  in `App.tsx`; the refactor below moved it into workflow hooks.)

### 7.2 Structural Recommendations (`OPTIMIZATIONS.md`)

Goal: keep product behaviour while reducing coupling in the app shell, platform
workflows, and rendering. All 14 recommendations are closed.

| #   | Recommendation                           | Closed     | Outcome                                                                                                         |
| --- | ---------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| 1   | Domain state bundles for `App.tsx`       | 2026-06-27 | `useAppDomainState` owns the domain groups                                                                      |
| 2   | Grouped hook option objects              | 2026-06-26 | Workflow hooks take `callbacks`, `controls`, `data`, `loaders`, `refs`, `requests`, and `setters`               |
| 3   | Shared latest-request runner             | 2026-06-24 | Abortable workflows use shared helpers; non-abortable sequencing and cleanup-only aborts stay outside by design |
| 4   | Transition helpers for async states      | 2026-06-26 | Workflows call named constructors; model tests cover them                                                       |
| 5   | Platform adapter layer                   | 2026-06-26 | `platformAdapter.ts` owns gates, labels, visibility, and routing                                                |
| 6   | Visium HD orchestration out of `App.tsx` | 2026-06-25 | Hooks own expression profiles, ROI, Magic Lens summaries, bin controls, and the app controller                  |
| 7   | Split `ViewerCore` by interaction        | 2026-06-27 | Types, navigation, ROI, measurement, Magic Lens, hover, picking, and status in focused modules                  |
| 8   | Split `deckLayers.ts` into renderers     | 2026-06-27 | `deckLayers.ts` is a facade and `createOverviewLayers` assembly point                                           |
| 9   | Reader modules for dataset files         | 2026-06-27 | `xeniumDatasetReaders.ts` and `visiumHdDatasetReaders.ts`; facades keep the public API                          |
| 10  | Platform-neutral names                   | 2026-06-28 | `GeneExpressionBatch.elements`; cell-named aliases removed                                                      |
| 11  | Split global CSS                         | 2026-06-27 | `src/index.css` imports files under `src/styles`                                                                |
| 12  | Reusable test harnesses                  | 2026-06-27 | `src/test/appTestHarness.ts`                                                                                    |
| 13  | Grouped app dependency injection         | 2026-06-27 | `App` takes one `dependencies` object with grouped defaults and overrides                                       |
| 14  | Lazy heavy capabilities                  | 2026-06-27 | Xenium and Visium HD readers behind statically analysable dynamic imports; constructor-injected seams for tests |

### 7.3 Progress Timeline

| Date       | Work                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-06-24 | Latest-request runner extended to Visium HD bin assignment, expression projection, Magic Lens scans, custom image layers, diagnostics, transcripts, selected-cell detail, ROI cells/genes, ROI export, dataset load/warmup, and Visium HD profiles. Option grouping started with `useDatasetLifecycle`, then `useTranscriptWorkflow`, `useCellDetailWorkflow`, and `useRoiWorkflow` |
| 2026-06-25 | `useVisiumHdExpressionProfileWorkflow`, `useVisiumHdRoiWorkflow`, and `useVisiumHdMagicLensSummary` extracted, with focused tests                                                                                                                                                                                                                                                   |
| 2026-06-26 | Option grouping finished across the remaining workflows. Transition helpers added for every runtime async state. Platform adapter added. `ViewerCore` and `deckLayers` split                                                                                                                                                                                                        |
| 2026-06-27 | Lazy imports hardened for Visium HD and Xenium. Re-audit closed items 1, 7, 8, 11, 12, 13, and 14. Item 9 closed                                                                                                                                                                                                                                                                    |
| 2026-06-28 | Item 10 closed (`cells` → `elements`)                                                                                                                                                                                                                                                                                                                                               |

The progress notes in `OPTIMIZATIONS.md` number items two ways: the
four-step "Recommended Sequence" and the 14-item list. This table uses names
and the 14-item numbering.

## Dataset Hosting Requirements

The app depends on cross-origin HTTP Range requests. Without them nothing loads.
The playbook is in `docs/s3-cors-playbook.md`; the app also probes Range support
and has `Diagnose Dataset`.

- **CORS:** allow `GET` and `HEAD`; allow the `Range` request header; expose
  `Content-Length`, `Content-Range`, `Accept-Ranges`, and `ETag`. Restrict
  `AllowedOrigin` in production.
- **Check Range:** `curl -r 0-99 -I https://bucket/.../transcripts.parquet`
  should return `206` with `Content-Range`. DuckDB sends a `HEAD` per file
  handle, so `HEAD` must be allowed and fast.
- **Zipped Zarr:** `ZipFileStore.fromUrl` Range-reads the central directory and
  then member offsets. Offering unzipped `.zarr/` too avoids the directory
  seeks. For a zipped SpatialData store, store entries uncompressed (`zip -0`)
  so `shapes.parquet` can be read in parts; deflated entries are downloaded
  whole.
- **No transfer compression** (`Content-Encoding`) on Parquet, Zarr, TIFF, or
  HDF5. They are already compressed, and gzip breaks Range offsets.
- **Caching:** long `Cache-Control` plus `ETag`, on immutable dataset paths.
- **HTTP/2 or HTTP/3** on the CDN, because the app makes many small requests.
- **Cross-origin isolation:** the app does not need it today. Nothing uses
  `SharedArrayBuffer`, and DuckDB uses its non-threaded bundles (see
  [4.3](decisions.md#43-parquet-engine--decision-duckdb-wasm-primary-hyparquet-for-first-paint)).
  The dev and preview servers send `COOP: same-origin` and
  `COEP: require-corp`, and `docs/deploy-to-s3.md` recommends the same in
  production for parity. Every dataset read is a CORS request, so dataset hosts
  need the CORS policy above but not `CORP`. (Settled 2026-11-08; the docs had
  disagreed.)
- **`HEAD` must work.** Platform detection is a series of `HEAD` probes with a
  15 s timeout; a host that rejects `HEAD` makes every source undetectable.
- **Zarr stores (Phases 9–10):** publish consolidated metadata, because the
  browser cannot list prefixes. Buckets that answer `403` for missing keys are
  tolerated for metadata keys only. Since 2026-11-14 AnnData Zarr stores and
  Browse Store walk a store without it, using the bucket's listing where it
  answers ([4.10](decisions.md#410-zarr-store-access-phases-910)).
- **H5AD over 300 MiB:** since 2026-11-17 read by range when the host
  answers Range requests, even with a kerchunk `.h5ad.json` reference next to
  the file; the reference is read only when the file cannot be read by
  range.
- **Replacing files in place:** since 2026-11-16 the IndexedDB byte-range
  cache keys each range by the file's size and ETag (or Last-Modified), so a
  file replaced at the same URL misses it. Files already opened keep their
  first version until the page reloads, and a server's `max-age` can still
  pair an old TIFF header with new tiles, so serve rewritten files with
  caching off (`http-server -c-1`).
- **Plain `http://` data (2026-11-16, #129):** the hosted app is HTTPS.
  Chrome reads `http://localhost` or `127.0.0.1` once its local-network
  permission is granted, and a LAN address from the page but not from
  workers; any other `http://` address, and every one in Safari, is blocked
  as mixed content. These failures get no response, so their errors now give
  advice for the address's scope instead of CORS advice
  (`src/features/errors/insecureRequest.ts`). `docs/host-your-own-data.md`
  lists file servers that work (rclone, http-server, serve) and why Python's
  `http.server` does not (it ignores `Range`).

## Licence And Deploys

- MIT licence, copyright Genome Research Ltd (#105, 2026-11-15). The release
  zip carries `LICENSE`. The package is named `spatial-omics-explorer`
  (`015580d`).
- `pages.yml` builds with `VITE_COMMIT_SHA`, so Help shows the deployed
  commit and `index.html` has a `build-commit` meta tag (#107, 2026-11-15).

## Testing And CI

### Planned

- **Unit (Vitest):** cell-ID codec round trip, coordinate conversions, CSC
  slicing, `selectionToSQL`, gene/control filtering, and percentile windowing.
- **Golden fixtures:** a tiny synthetic Xenium-shaped bundle (few cells, one
  tile) committed for offline, deterministic tests.
- **Integration:** duckdb-wasm against fixture Parquet, zarrita against a
  fixture `.zarr.zip`, and a JPEG-2000 decode of a known tile checked by pixel
  checksum.
- **E2E (Playwright):** load the demo, draw a circle, check cell count and top
  gene, toggle the image, and apply cluster colours.
- **CI (GitHub Actions):** typecheck, lint, unit and integration tests per PR;
  build; deploy preview; cache WASM artefacts.

### Recorded State (Assessment Of 2026-06-26)

- Verification passed: `npm test` (127 Vitest files, 671 tests),
  `npm run test:e2e` (4 Chromium tests, about 4.4 minutes), typecheck, lint, and
  build.
- Inventory: 128 test files, about 675 cases, against 153 source files. Thirty
  source files have no colocated test; most are entrypoints, small UI leaves,
  type or message modules, worker wrappers, or glue covered by integration
  tests.
- E2E covers the public Xenium dataset (load, channels, transcript density, ROI
  box and cell export, Cell Info) and the public Visium HD dataset.
- Tests generate small fixtures in code (for example HDF5 files built with
  h5wasm).
- Known noise: a Vitest jsdom canvas warning; build warnings about
  browser-externalized optional Node imports and large spatial/HDF5/codec
  chunks. In the desktop environment the Playwright `webServer` command
  expects `npm` on `PATH`, so smoke runs used a manually started preview.
- Coverage was judged good enough to continue the feature-fix and optimization
  sequence.

### Inventory (2026-11-12)

From a run of `npm test` and the repository:

- `npm test`: 211 Vitest files with 1,617 tests (1,516 `it`/`test` calls
  before `.each` expands them), against 308 non-test source files under
  `src/`. After the S-sized open items (2026-11-12): 234 files with 1,820
  tests and one `it.todo`, including fast-check property tests
  (`*.property.test.ts`). Under full-suite load a few `App.test.tsx` tests that load 50,000
  cells can time out; they pass when the file runs alone.
- 25 Playwright tests: 12 smoke tests, offline, and 13 live ones. Four live
  Visium HD tests were added on 2026-11-12, making 29.
  - Smoke (`tests/e2e/app.spec.ts`): the shell; the start screen's examples
    and their offline fallback; a link that names a dataset; the axe walk;
    review tasks 1–5 by keyboard alone; transcript controls; an H5AD fixture
    with obs tracks and genes; a shared H5AD link coloured by a metadata
    track; AnnData from Icechunk; Visium libraries and off-tissue spots; and
    a Space Ranger Visium folder. Fixtures are built in the test or served
    from `src/test/fixtures` through `page.route`, and the examples index
    from `examples/index.json`.
  - Live: a CELLxGENE Visium H5AD, PBMC3K, the Atera kidney run, the Xenium
    demo (morphology, transcripts, ROI, Cell), and the Visium HD reference and
    its tiers. `tests/e2e/examples.spec.ts` loads every example in
    `examples/` (Xenium, QPTIFF, OME-Zarr and three H5AD) and the index from
    GitHub.
- CI (`.github/workflows`): `ci.yml` runs on every PR and push to `main`:
  format check, lint, typecheck, unit tests and build, then the smoke tests in
  Chromium. A separate job runs `npm run test:coverage` and uploads the report
  without blocking. `e2e-live.yml` runs every Playwright test at 03:00 UTC on
  weekdays and on demand. `release.yml` runs typecheck, unit tests and the
  smoke tests before it attaches the app zip; `pages.yml` deploys GitHub
  Pages. `audit.yml` runs `npm audit` from the lockfile on every PR, push to
  `main` and at 06:00 UTC on weekdays: `--omit=dev` fails on any advisory,
  and the full audit on high and critical ones (only critical ones from
  2026-11-17 to 2026-11-28). It is outside `ci.yml` so that a new advisory
  cannot stop `pages.yml` deploying `main`.
- The eight review tasks run live with `scripts/review-tasks.mjs` (15.5-E),
  by hand against the dev server, not in CI.
- Recount on 2026-11-24 (`24f0fd2`): 396 Vitest files with 3,835 tests;
  28 smoke and 18 live tests in `app.spec.ts`, plus the 11 examples and the
  gallery in `examples.spec.ts`. Coverage was 90.9% of statements, 80.8% of
  branches, 92.4% of functions and 91.2% of lines.
- Recount on 2026-11-16 (`bea26d2`): 292 Vitest files with 2,468 tests,
  73 s locally. 14 smoke tests (the two MERSCOPE tests added) and 11 live
  ones in `app.spec.ts`, plus the 9 examples and the gallery in
  `examples.spec.ts`. The CELLxGENE Visium, PBMC3K and Atera live tests
  skip after a 10 s preflight when their data does not answer; the Xenium
  and Visium HD ones have no preflight, so they fail instead.

### Open

- [x] Coverage reporter and thresholds (2026-11-12). `npm run test:coverage`
      runs V8 coverage over `src/` and fails below 85% of statements, 74% of
      branches, 88% of functions and 85% of lines; the baseline was 86.1%,
      75.3%, 89.4% and 86.1%. CI runs it in a separate job that uploads the
      HTML and lcov report but does not block. Running the required unit tests
      under coverage (CI #94, #97 and #98) failed each time in different
      `App.test.tsx` tests: under coverage the runner is slow enough for their
      1 s waits, and for checks read straight after an async load, to fail.
      `npm test` stays the required check. A coverage run now gives each test
      30 s and `waitFor`/`findBy` 5 s (`vitest.config.ts`, `src/test/setup.ts`);
      `npm test` keeps the 5 s and 1 s defaults. Two checks that read the image
      channels and the linked annotation set before they loaded now wait.
- [ ] Make the coverage job required once it has passed on the runner for a
      while; if another `App.test.tsx` check fails there, make it wait for the
      state it reads. The native density-squares check failed in the required
      job (CI #126 and #138, 2026-11-13): it showed transcripts before the
      viewer reported its fitted view, so one 1 s wait held the 180 ms report
      and the renders after it. It now waits for the Exact points meter, then
      the density read. The three checks that wait for `loadGeneExpression`
      (CI #128) had the same shape; since 2026-11-14 they wait for the meter,
      mounted while Transcripts is closed, before they pick a gene. Those
      waits kept failing in plain `npm test` (seven CI runs on 2026-11-15)
      because work from earlier tests ran inside them: loaders a test left
      alone read the demo dataset from `mp33.cog.sanger.ac.uk`, carried on
      after the test's App unmounted, and decoded on the test thread. First
      the morphology tiles (JPEG 2000, up to 0.9 s locally; the harness stubs
      that loader since PR #109), then the cell feature matrix's cell-ID
      index (about 1 s locally, in a random test each run). Since 2026-11-15
      `fetch` fails every request in `App.test.tsx`, between tests too
      (`offlineFetch` in `src/test/appTestHarness.ts`), and the longest stall
      in a full run is the tests' own 0.25 s of queries. On 2026-11-16 the
      coverage job had passed in all 87 completed CI runs of 2026-11-15 and
      2026-11-16, so the condition is met. What is left: drop
      `continue-on-error` and "(not required)" from `ci.yml`, and make the
      job a required check, which needs a repository admin. `main` has no
      branch protection or rulesets (checked 2026-11-16), so CI reports on
      every PR but no check blocks a merge, `npm test` included; "required"
      above means required by convention. Protecting `main` with the
      existing checks would come first.
- [x] Deeper Visium HD browser coverage: segmentation controls, Bin Info
      inspection, and loading the 2 µm tier when the environment allows.
      Done 2026-11-12; see [Closed Open Items](#closed-open-items).
- [x] Direct tests for small helpers and leaf components if they gain behaviour
      (assignment/status helpers, cell expression panels, worker messages).
      Done 2026-11-12 for 16 helpers and three cell panels, with property
      tests for coordinate, affine and cell-ID round trips.
- [x] CI pipeline: `ci.yml` gates every PR (see the inventory).
- [x] Dependency audit: `audit.yml` runs `npm audit` on every PR and each
      weekday (2026-11-16; see the inventory).
- [x] Restore `--audit-level=high` for the dev tools' audit in `audit.yml`
      (2026-11-28). From 2026-11-17 it failed only on critical advisories,
      because `picomatch` advisory GHSA-fc5q-39xc-vjpf (high) covered every
      release up to 4.0.7; the advisory was withdrawn on 2026-11-18, and
      `npm audit` reported 0 vulnerabilities on 2026-11-28.
- [ ] Deploy previews for pull requests. `pages.yml` deploys only pushes to
      `main`. See [Open Items](open-items.md) for what a preview would need.
- [ ] A committed Xenium-shaped golden fixture bundle. Unit tests build their
      Xenium data in code, and the smoke tests have no Xenium dataset.
- [ ] E2E for SpatialData (shapes and labels stores), and smoke tests for
      OME-Zarr and image-only TIFF. Only the nightly examples load an OME-Zarr
      and a QPTIFF image. Partly done (checked 2026-11-24): smoke tests load a
      Zarr v3 SpatialData store with an image, circles and a sharded table,
      an OME-Zarr z-stack in the 3D view, and OME-TIFF images and a plain
      TIFF with a label mask; see [Open Items](open-items.md).
- [ ] E2E for what shipped without it (checked 2026-11-16): dataset
      collections (the bar, previews, the grid, side by side and `compare=`),
      Browse Store and Browse File, SVS, NDPI and plain TIFF, GeoJSON import
      and export, and load errors (404, CORS, `http://` data). Xenium, Atera,
      Visium HD, SpatialData, QPTIFF and OME-Zarr have live tests only. Every
      test runs in desktop Chromium, and one smoke test at 390 × 844 (the
      layer sheet and the Panels menu, through `openControls`); the rest
      assume the desktop layout. The axe walk does not reach the collection
      bar, side-by-side panels or the structure drawer. Partly done (checked
      2026-11-24): smoke tests open collections (the bar, previews, side by
      side and Stack in 3D) and a plain TIFF, run at four phone and
      short-window sizes, and axe the collection bar and the 3D views; see
      [Open Items](open-items.md) for what is left.
- [x] Unit coverage is thin where it is hardest to see by eye (V8 report of
      2026-11-12): `gridBinLayer.ts` (0% of branches), `viewerPicking.ts`
      (28% of lines; the polygon hit test never runs), the chunk cache in
      `zarrDecode.worker.ts` (0%), `visiumHdOverview.ts` (55% of branches)
      and `omeZarrPixels.ts` (22% of branches). S3 listing pagination in
      `zarrFolderLister.ts` (`IsTruncated`, `NextContinuationToken`) is not
      tested. On 2026-11-24: `gridBinLayer.ts` 25% of branches (two picking
      tests), `viewerPicking.ts` 82% of lines (through the `ViewerCore`
      tests), `zarrDecode.worker.ts` 37% of lines (one test, that a failed
      decode is kept; eviction is not tested), `visiumHdOverview.ts` 57% and
      `omeZarrPixels.ts` 23% of branches; pagination is still not tested.
      Done 2026-11-29 (full V8 report): 100% of lines in all five, and of
      branches `zarrDecode.worker.ts` 100%, `zarrFolderLister.ts` 97%,
      `gridBinLayer.ts` 94%, `visiumHdOverview.ts` 92% and
      `omeZarrPixels.ts` 91%; what is left is `??` fallbacks on in-range
      indexed reads. The cache tests cover the LRU byte budget, shared
      decodes and misses; the lister tests serve multi-page ListObjectsV2
      answers and check each continuation token, the page cap and failures
      part way. They found four bugs, fixed with them: NaN pixels made an
      OME-Zarr tile's automatic window NaN (the tile drew black); a stray
      `%` in a store address and a character reference past U+10FFFF threw
      in the S3 lister; and Visium HD scale factors of 0 or below were
      accepted. A Visium HD positions file without a barcode column now
      says so.

### Closed Open Items

Moved from [Open Items](open-items.md) when the plan was split (2026-11-13).

Original-brief items with no outcome:

- [x] Property tests for coordinate round trips (2026-11-12, fast-check
      4.10.2): `coords.ts` (µm↔px, screen↔data, `viewportBbox`, tile cover),
      the SpatialData affines, and cell-ID integer pairs.

Testing:

- [x] Coverage reporter and thresholds (2026-11-12): `npm run test:coverage`,
      run by CI in a job that does not block; see
      [Testing And CI](#testing-and-ci).
- [x] Deeper Visium HD browser coverage. Partly done: the live test covers the
      8 and 16 µm tiers, a Feature Slice gene, Summarise View, a box ROI and
      barcode export. Segmentation boundaries, the Bin card and the 2 µm tier
      are not covered. Since 2026-11-12 four more live tests (`@live`, run
      nightly) open the reference at 1 px/µm on the right-hand section:
  - The Bin card, opened with Enter at the crosshair: barcode, size, tissue
    flag, array and image position, and the bin's expression profile; then the
    same card from a fresh load of its `card=bin:` link.
  - Cell and nucleus boundaries: 13,644 cells and 13,548 nuclei around that
    view, about 25 s locally.
  - The 2 µm tier (`test.slow()`): 3,443,936 bins in 7–15 s locally (42 s with
    6× CPU and 150 ms latency emulated), about 2 GB of JS heap, then a 2 µm
    Bin card.
  - The Bin card's cell assignment: "Loaded" in about 1.3 s locally after
    Enter, from 4 requests (HEAD, two footer reads, one 300 KB range).
  - Since 2026-11-16, the Bin card opened with a mouse click held for
    400 ms, which mjolnir.js dropped before (see
    [Phase 6](phases/06-visium-hd.md#closed-open-items)).
  - Since 2026-11-17, a dataset with only a 2 µm tier (a manifest listing the
    reference's 2 µm bins, answered by the test): 3,443,936 bins and no
    positions request, then a gene coloured zoomed out; about 17 s locally.
  - Since 2026-11-17, the clusterings: `graphclust` loaded at 16 µm (54,504
    bins), read again at 8 µm (215,196), and cleared at 2 µm; about 15 s
    locally.
- [x] Direct tests for small helpers. About 14 pure helpers have no test, for
      example `slug.ts`, `mapWithConcurrency.ts`, `asyncLimiter.ts`,
      `readMaybeGzipText.ts`, `omeZarrUrl.ts` and `fallbackNotice.ts`, and the
      two cell expression panels have none. Since 2026-11-12, 16 helpers and
      three cell panels have tests (`geneFeatures.ts` and `gexSelection.ts`
      are tested through `gex.test.ts`). They found a race in
      `createAsyncLimiter`: a finishing task freed its slot before the next
      waiter took it, so a task arriving in between ran over the limit. It now
      hands the slot straight to the waiter.
- [x] CI pipeline: `ci.yml` gates every PR.

Code structure:

- [x] Promises checked by the linter (2026-11-29; found by the 2026-11-16
      review). `eslint.config.js` turns on typescript-eslint's
      `no-floating-promises` and `no-misused-promises` with type
      information: the project's tsconfigs, and a default project for
      `tests/e2e/`, which none includes. The one misuse was fixed:
      `handleDatasetSubmit`, the dataset form's submit handler, was async
      and now starts the load with `void`, as its other callers do (the
      load reports its own failures). Three tests that left a promise
      floating now say so with `void`. `npm run lint` takes about 46 s
      instead of 29 s on an M-series Mac.

## Tech Stack

| Concern             | Planned                                         | Outcome                                                                                                                                                                    |
| ------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build               | Vite + strict TypeScript                        | As planned; vendor chunk groups added                                                                                                                                      |
| UI and state        | React + Zustand                                 | React state in domain bundles; Zustand for the viewer store only                                                                                                           |
| Rendering           | deck.gl 9 (orthographic) + Canvas2D underlay    | As planned; GPU-resident overview and instanced Visium HD bins (November 2026)                                                                                             |
| Parquet             | DuckDB-WASM (`spatial`) + hyparquet             | As planned; non-threaded bundles; `httpfs` and `parquet` loaded at bootstrap, `spatial` on the first lasso; hyparquet also reads SpatialData shapes and serves Browse File |
| Zarr                | zarrita + `@zarrita/storage`                    | Matrix, analysis, transcript LOD, H5AD references, AnnData Zarr, OME-Zarr images, SpatialData stores, Browse Store                                                         |
| HDF5                | h5wasm, jsfive fallback                         | h5wasm in workers (by range for Visium HD and Xenium H5, whole files otherwise); jsfive deferred                                                                           |
| OME-TIFF            | geotiff.js (IFD/SubIFD + Range)                 | As planned; `.zchunkstore` sidecar; geotiff.js decoders for non-JPEG-2000 codecs                                                                                           |
| JPEG-2000           | OpenJPEG-WASM (`@cornerstonejs/codec-openjpeg`) | In decode workers                                                                                                                                                          |
| Multi-channel blend | Viv `XRLayer`                                   | **Superseded** by Canvas2D additive compositing                                                                                                                            |
| JPEG XR             | WASM decoder                                    | **Dropped**                                                                                                                                                                |
| CSV                 | papaparse                                       | Not adopted; not a dependency. CSV parsing is hand-written; `metrics_summary.csv` is not read                                                                              |
| Workers             | Decode pool                                     | TIFF decode pool (≤ 4), Zarr decode pool (≤ 3), DuckDB, Visium HD matrix and Feature Slice                                                                                 |
| State sharing       | URL hash                                        | As planned                                                                                                                                                                 |
| Tests               | Vitest + Playwright, golden fixtures            | Vitest + Playwright; fixtures generated in tests; `fake-indexeddb` for the byte-range cache                                                                                |
| Persistent cache    | OPFS or IndexedDB                               | IndexedDB byte-range LRU (256 MiB, 20,000 entries, 8 MiB per entry), keyed by file version                                                                                 |

## Risks And Mitigations

| Risk                                      | Planned mitigation                                              | Outcome                                                                       |
| ----------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| JPEG XR immaturity                        | Spike early; JPEG-2000-only fallback; optional server transcode | JPEG XR dropped                                                               |
| Main-thread decode jank                   | Worker pool as a Phase 1 exit criterion                         | Tile decode in workers                                                        |
| S3 misconfiguration breaks Range silently | "Diagnose dataset" check (CORS, Range, key files)               | Range probes and `Diagnose Dataset` shipped                                   |
| DuckDB 40 MB start-up                     | hyparquet first paint and lazy DuckDB                           | Shipped                                                                       |
| Coordinate and unit bugs                  | One tested `coords` module; property-test round trips           | One module; fast-check property tests since 2026-11-12                        |
| Memory blow-up on huge slides             | Adaptive point caps, tile LRU, memory telemetry and eviction    | Performance budget and tile-cache eviction telemetry                          |
| Large hosted H5 and GeoJSON files         | (Added in Phase 6/7)                                            | Lazy-range workers, streaming GeoJSON, H5AD size gate with kerchunk reference |
| Sampling hides rare cells                 | (Found November 2026)                                           | Samples keep every expressing cell; overlay draws every expressing cell       |
| Partially uploaded Zarr stores load empty | (Found in Phase 10)                                             | Fill-value tracking and per-chunk `HEAD` checks in diagnostics                |
| Plan and docs drift apart                 | (Found in the 2026-11-08 review)                                | Update this plan and `docs/` in the same PR                                   |
