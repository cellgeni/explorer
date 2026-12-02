# Plan vs Docs (2026-11-08)

This compares `UNIFIED_PLAN.md` with `docs/` (and the root `README.md`) at
commit `096ef46`, 2026-11-08. `UNIFIED_PLAN.md` was the single-file plan; since
2026-11-13 it is [`PLAN.md`](../../../PLAN.md) and the files in `docs/plan/`.

The two sets serve different purposes. `docs/README.md` says the planning files
"describe intent and history", while the docs "describe current behaviour".
The plan's last edit was on 2026-07-09. The docs were rewritten on 2026-11-07
(`06dae4b`, `3a46456`). Most differences are therefore the plan falling behind
four months of shipped work. A smaller set are real contradictions, where the
plan marks something done and the docs say it does not work that way.

Where the two disagreed, I checked the code. **Code:** notes below give the
file and what it shows.

## Resolution (2026-11-08)

This review is now a record. Its findings were acted on the same day:

- [1](#1-in-the-docs-not-in-the-plan): Folded into `UNIFIED_PLAN.md`: Phase 8
  closed, Phase 9 (OME-Zarr) and Phase 10 (SpatialData) added, November
  expression and rendering work recorded under the optimization pass, unrecorded
  Visium HD work added to Phase 6
- [2](#2-plan-says-done-docs-say-otherwise): The eight items are marked
  **Reopened** in the plan and listed in its Open Items. The code was not
  changed
- [3](#3-in-the-plan-not-in-the-docs): Already open in the plan; outcomes added
  (for example, papaparse not adopted)
- [4](#4-same-topic-different-values): Current values recorded in the plan; rows
  23–30 of the [reconciliation notes](history.md#reconciliation-notes) note what
  they superseded
- [5](#5-inconsistencies-inside-docs): All six fixed in `docs/`, plus a seventh
  found while fixing them (SpatialData diagnostics)

## Status (2026-11-13)

Rechecked against the plan and `docs/` when the plan was split. The findings
below are as found on 2026-11-08. The plan status column in
[section 3](#3-in-the-plan-not-in-the-docs) and the follow-ups are kept current.

- **Section 2, the eight contradictions: all fixed in code.** Numeric and
  boolean `obs` tracks (2026-11-09) and HDF5 reads in a worker (2026-11-13) are
  recorded in [Phase 7](../phases/07-h5ad.md#closed-open-items); the Visium HD
  low-res image fallback and diagnostics (2026-11-12) in
  [Phase 6](../phases/06-visium-hd.md#closed-open-items); the Xenium diagnostics
  (2026-11-12) and the Magic Lens `Min QV` control, removed in 15.5-C, in
  [Phase 5](../phases/05-production-polish.md#closed-open-items); and the Xenium
  image fallback (2026-11-12) in
  [Phase 2](../phases/02-robust-io-caching.md#closed-open-items).
- **Section 2, the partial contradictions.** Fixed on 2026-11-12:
  barcode-mapping reads are shared loads, imported annotations accept any
  platform's cell IDs, and a failed GeoJSON import gives its reason. Partly
  fixed: h5wasm, auto-contrast and zarrita's codecs moved to workers (see
  [Worker Moves](../phases/optimization-pass/2026-11-13-worker-moves.md)).
  Segmentation GeoJSON is read once per file since 2026-11-14 (see
  [Phase 6](../phases/06-visium-hd.md#closed-open-items)). Still open in
  [Open Items](history.md#the-open-items-page-2026-11-13-to-2026-12-02): the remaining main-thread work. Byte-range
  cache keys carry the file's size and `ETag` or `Last-Modified` since #130
  (2026-11-16; see
  [Phase 2](../phases/02-robust-io-caching.md#closed-open-items)). Xenium loading through free functions instead of one
  `XeniumDataset` was closed without a code change on 2026-11-14 and recorded
  as amendments to
  [4.6](../decisions.md#46-data-source-abstraction--capability-based).
- **Section 4** is a snapshot; the plan records the current values. One has
  changed since: the diagnostics dump was named `<platform>-diagnostics.json`
  from 2026-11-12, and `diagnostics-<timestamp>.json` since 2026-11-17.
- **Section 5.** The recheck found two more places where `docs/` disagreed with
  the code, items 8 and 9, both fixed.

## Summary

1. **Three shipped areas have no plan record.** SpatialData (Oct–Nov 2026),
   OME-Zarr images (July 2026), and Phase 8 (image-only plus GeoJSON). Phase 8
   has no item checked in the plan, but the docs describe it as shipped.
2. **The plan marks eight items done that the docs say are missing or partial.**
   The largest: H5AD numeric `obs` colour tracks, H5AD HDF5 reads in a worker,
   Visium HD low-res image fallback, the Magic Lens QV filter, and diagnostics
   coverage. (All eight were fixed by 2026-11-13.)
3. **Key numbers changed.** Expression LOD, overview point rendering, and
   boundary limits all work differently now than the plan describes.
4. **Some plan items never shipped and the docs do not mention them.**
   `metrics_summary.csv` QC, CI, and the golden fixture bundle. (Standard
   Visium spots were in this list; they shipped on 2026-11-10. CI shipped on
   2026-11-09, and Xenium nucleus boundaries on 2026-11-13.)
5. **The docs disagreed with themselves in six places**, including two stale
   statements about where OME-Zarr decoding runs. All are fixed. See
   [section 5](#5-inconsistencies-inside-docs).

---

## 1. In The Docs, Not In The Plan

Features the docs describe that the plan never recorded.

- **SpatialData platform**
  - What the docs describe: Detection via `spatialdata_attrs`; required
    consolidated metadata; catalog and view selection (table, coordinate system,
    image, boundary candidates); transforms; GeoParquet/WKB shapes; label masks
    traced into outlines in workers; µm-per-unit overrides and estimates;
    `Coordinate system` and `Image` pickers (`modalities/spatialdata.md`)
  - Plan coverage: None
  - Commits: `66d44de`, `10e3470`, `92defed`
- **OME-Zarr images**
  - What the docs describe: Image-only OME-Zarr URLs, OME-Zarr custom layers,
    and SpatialData images; Zarr v2/v3; `omero` channels; native RGB detection
    (`modalities/image.md`)
  - Plan coverage: None
  - Commits: `f9560ee`
- **Phase 8 shipped**
  - What the docs describe: `image` platform, NDPI through the TIFF loader,
    `Geometry` ROI panel, GeoJSON import/export rules, export in micrometres
    (`image-only-and-geojson.md`, `modalities/image.md`)
  - Plan coverage: All Phase 8 items unchecked
  - Commits: `f7ff9c5`, `89e99cf`
- **Expression LOD redesign**
  - What the docs describe: `Auto LOD` loads every cell for datasets up to
    500,000 cells; new `All cells` mode; samples keep every expressing cell and
    thin only non-expressing ones; low-zoom bins removed; DuckDB row join for up
    to 32 genes (`modalities/xenium.md`, `ui-reference.md`)
  - Plan coverage: Phase 4 design: exact below 5,000, sampled above
  - Commits: `8d21186`, `af73e5d`, `0ed880d`
- **Overview rendering on the GPU**
  - What the docs describe: Every cell uploaded once; the GPU draws a fixed-rank
    sample capped at 75k / 150k / 250k by profile, so panning does not rebuild
    the layer
  - Plan coverage: Phase 4: "all viewport-clipped centroids"
  - Commits: `bf6ebc8`
- **Visium HD zoom LOD**
  - What the docs describe: With 2 µm selected below zoom 3, 16 µm bins are
    shown; gene LOD drops 8 µm to 16 µm at zoom −1.25 or lower; colour-averaged
    aggregates that cannot be picked
  - Plan coverage: None
  - Commits: `157efdf`, `32d1c47`
- **Visium HD cell profiles**
  - What the docs describe: Segmented-cell profile: DuckDB query of
    `barcode_mappings.parquet` for one `cell_id`, then `matrix()` over those
    bins. Bin→cell expression projection
  - Plan coverage: Mentions only a budgeted hyparquet reader
  - Commits: `5d53124`, `baac653` (June, unrecorded)
- **Image pipeline additions**
  - What the docs describe: `geotiff` decoders for Deflate, JPEG, LERC, Zstd,
    WebP; planar TIFF tiles; RGB custom OME-TIFFs; `Channel@Color` read as RGBA;
    `TileRequestScheduler` keeps in-view tiles loading; custom layers retry http
    as https
  - Plan coverage: LZW and raw only
  - Commits: `94527ce`, `0d67e06`, `3e1a8d5`, `bf6ebc8`
- **UI features**
  - What the docs describe: Distance measurement; µm/px readout and scale bar;
    `Hover tooltips` toggle; annotation `Import URL`; `Export Annotations`;
    set-size bars with visibility; ROI `Export GeoJSON`; Fallbacks, Matrix
    Warning, and Log panels
  - Plan coverage: None
  - Commits: various
- **Shareable URL fields**
  - What the docs describe: Adds `annotationUrl`,
    `customImageUrl`/`customImageOpacity`, `lens*`, `nucleusBounds`,
    `hoverTips`, `measureUnit`, `imgOpacity`, `cellFill`, `cellBoundary`,
    `channels`, `txBudget`, `txDensity`; dataset-specific values restored only
    on a matching URL
  - Plan coverage: Phase 5 and 5.1 subsets
  - Commits: various
- **Detection order**
  - What the docs describe: `.h5ad` → Zarr URL → TIFF URL → `experiment.xenium`
    → root Zarr metadata → Visium HD tiers. Every probe has a 15 s timeout, and
    a host that rejects `HEAD` breaks detection
  - Plan coverage: Only "detect, then route"
  - Commits: —
- **Cache details**
  - What the docs describe: IndexedDB cache: 256 MiB, 20,000 entries, 8 MiB per
    entry; namespaces `parquet-footer`, `zarr-zip`, `tiff-tile`; SpatialData 256
    MiB chunk LRU
  - Plan coverage: "IndexedDB LRU" only
  - Commits: —
- **App hosting**
  - What the docs describe: `deploy-to-s3.md`: build and upload `dist/`, edge
    headers, production checks
  - Plan coverage: Plan covers dataset hosting only
  - Commits: —
- **H5AD reader details**
  - What the docs describe: Index and gene-name resolution order; CELLxGENE
    categorical `feature_name` is skipped; CSR rows batched up to 4,000,000
    values; `H5adAllGeneCscMatrixUnsupportedError`; at most 6 concurrent
    reference fetches
  - Plan coverage: None
  - Commits: various

---

## 2. Plan Says Done, Docs Say Otherwise

These need correcting in one place or the other.

- 1
  - Plan claim (section): H5AD DoD `[x]`: continuous `obs` tracks colour cells
    on a numeric scale (Phase 7)
  - What the docs say: Numeric `obs` columns are **not** offered as
    `Cell color: Metadata` tracks; they appear only as Cell tab values
    (`modalities/h5ad.md`, `user-guide.md`)
  - Code check: **Confirmed.** `metadataTracks()` exists in `h5adDataset.ts:454`
    and `spatialDataDataset.ts:363`, but nothing in the app calls it
- 2
  - Plan claim (section): H5AD slice 5 `[x]`: "run HDF5 reads in a worker"
  - What the docs say: h5wasm for H5AD runs on the main thread; the in-memory
    backend downloads the whole file first (`architecture.md` Workers,
    `modalities/h5ad.md`)
  - Code check: Consistent with the plan's own open item "move remote HDF5 reads
    onto a worker". The slice checkbox is wrong
- 3
  - Plan claim (section): H5AD decision `[x]`: boolean `obs` become continuous
    tracks
  - What the docs say: Boolean columns load as 0/1 with h5wasm but are expected
    to **fail the load** on the reference backend and in SpatialData tables
    (found by reading the code; not reproduced)
  - Code check: Not run
- 4
  - Plan claim (section): Visium HD slice 4 `[x]`: flat image falls back from
    high-res to low-res
  - What the docs say: "No pyramid and no lowres fallback";
    `tissue_lowres_image.png` is "probed or diagnosed but never read"
    (`modalities/visium-hd.md`)
  - Code check: `visiumHdOverview.ts` records the low-res path, but no image
    reader loads it
- 5
  - Plan claim (section): Phase 5 `[x]`: Magic Lens "cursor radius and QV
    controls"
  - What the docs say: The lens `Min QV` is part of the query key but is not
    passed to the readers, so it **does not change results**
    (`modalities/xenium.md`, `ui-reference.md`)
  - Code check: —
- 6
  - Plan claim (section): Phase 5 `[x]`: diagnostics "probe the manifest plus
    required/optional byte-range assets"
  - What the docs say: Xenium diagnostics check a **hard-coded**
    `morphology.ome.tif` instead of the manifest's image, and skip
    `analysis.zarr.zip`, `gene_panel.json`, the H5 matrix, and the CSVs
  - Code check: **Confirmed.** `datasetDiagnostics.ts:78` uses
    `path: 'morphology.ome.tif'`
- 7
  - Plan claim (section): Phase 6 DoD `[x]`: diagnostics check the Visium HD
    files that matter
  - What the docs say: The high-res PNG is marked required, segmentation GeoJSON
    is fetched in full, and `barcodes.tsv.gz` and `features.tsv.gz` are not
    checked
  - Code check: —
- 8
  - Plan claim (section): Phase 2: image loading "prefers
    MIP/focus/full-resolution paths in that order"
  - What the docs say: "Only the first morphology image path in the manifest is
    tried" (`modalities/xenium.md`)
  - Code check: **Confirmed.** `morphologyImage.ts:63` takes `candidates[0]`;
    the order is MIP then focus, with no retry on failure

Partial contradictions (the plan oversells what shipped):

- **Segmentation GeoJSON caching.** The plan says GeoJSON reads are "cached
  repeated reads by bbox". The docs say the GeoJSON "is streamed in full for
  each new viewport", which is listed as a known limitation.
- **Barcode-mapping caching.** The plan says the dataset "caches mapping reads
  by explicit row budget". The docs say reads with an `AbortSignal` are not
  cached, and the app always passes one, so every bin selection re-reads
  `barcode_mappings.parquet` (109.8 MB on the reference dataset).
- **Annotation import on non-Xenium platforms.** The plan enables annotations
  for H5AD. The docs say imported CSV/JSON files must use Xenium-format cell IDs
  (`/^[a-p]{8}-\d+$/`), so files keyed by H5AD or SpatialData obs names are
  rejected.
- **Worker convention.** The plan's rule is "decode and bulk parsing run in Web
  Workers". The docs list hyparquet, zarrita for the Xenium matrix, h5wasm for
  H5AD and the Xenium H5 fallback, and auto-contrast as main-thread work.
- **`XeniumDataset` as the abstraction.** The plan (§4.6) puts Xenium behind
  `XeniumDataset`. The docs say the Xenium load path calls free functions in
  `src/data/`. The viewer's µm/px comes from OME-XML `PhysicalSizeX`; only the
  boundary loader uses the manifest pixel size.
- **"Every error reaches the UI."** A failed GeoJSON import adds only "GeoJSON
  annotation import failed" to the log, without the reason.
- **Persistent cache freshness.** The plan's hosting rules rely on `ETag` and
  immutable paths. The docs say byte-range cache keys omit the ETag, so replacing
  a file at the same URL serves stale bytes until site data is cleared.

---

## 3. In The Plan, Not In The Docs

Planned items with no implementation in the docs. The docs either say "not
read" or say nothing.

- Standard Visium spots (`VisiumDataset`, `circle`)
  - Plan status: Done 2026-11-10
  - Docs: [visium.md](../../modalities/visium.md): Space Ranger folders and
    `.h5ad` with `uns/spatial` as platform `visium`
- Visium HD annotations from `analysis/`
  - Plan status: Not recorded
  - Docs: "`annotations()` rejects"; the adapter turns annotations off
- Xenium `nucleus_boundaries.parquet` overlay
  - Plan status: Done 2026-11-13
  - Docs: [xenium.md](../../modalities/xenium.md#nucleus-boundaries): read
    through DuckDB like cell outlines
- `metrics_summary.csv` QC display (papaparse)
  - Plan status: Done 2026-11-29
  - Docs: Run metrics in the info drawer; parsed with the shared CSV parser, not
    papaparse
- Z-stack plane selector
  - Plan status: Done 2026-11-09
  - Docs: `Layers` → `Z plane` for OME-TIFF z-stacks; OME-Zarr z-stacks too
    (2026-11-14), opening on `defaultZ`
- H5AD `/layers/*`, `/raw/X`
  - Plan status: Open
  - Docs: "`/uns`, `/layers`, `/raw`, `/varm`, and `/obsp` are not read"
    (consistent)
- Transcript estimate from native Zarr counts
  - Plan status: Done 2026-11-12
  - Docs: [xenium.md](../../modalities/xenium.md): level-0 tile counts in the
    viewport; the overview sum only without a Zarr
- CI (GitHub Actions), deploy previews
  - Plan status: CI done 2026-11-09; previews open
  - Docs: `README.md` and `architecture.md`: CI runs on every pull request;
    previews not mentioned
- Golden Xenium fixture bundle
  - Plan status: No outcome
  - Docs: Not mentioned; E2E uses hosted datasets
- Coverage reporter and thresholds
  - Plan status: Done 2026-11-12
  - Docs: `README.md` and `architecture.md`: `npm run test:coverage`, reported
    in CI without blocking
- DuckDB ExternalFileCache, property tests
  - Plan status: Done 2026-11-12
  - Docs: Not mentioned (the cache is DuckDB's default, left on)
- Viv `XRLayer`, jsfive
  - Plan status: Superseded / Deferred
  - Docs: Not mentioned; consistent with the plan

---

## 4. Same Topic, Different Values

- Boundary limit default
  - Unified plan: 5,000 (Phase 1), later "set by budget"
  - Current docs: 2,500 (compact) or 50,000; range 1–100,000
- When boundaries load
  - Unified plan: Visible cells ≤ limit
  - Current docs: Zoom ≥ −0.25 **or** visible cells < limit; requests keyed by
    bounding box rounded to 50 µm
- `Auto LOD` exact threshold
  - Unified plan: Below 5,000 visible cells
  - Current docs: Every cell when the dataset has ≤ 500,000 cells; otherwise
    exact at ≤ 50,000 visible, overview sample when > 100,000 visible or zoom ≤
    −1.25
- `Exact region` above the limit
  - Unified plan: Waiting state instead of sampling
  - Current docs: Sampled "the same way" (keeps every expressing cell)
- Expression detail modes
  - Unified plan: `Auto LOD`, `Exact region`
  - Current docs: Adds `All cells`
- Low-zoom expression marks
  - Unified plan: Fixed data-space bins
  - Current docs: Each expressing cell drawn (bins removed in `0ed880d`)
- Overview points
  - Unified plan: All viewport-clipped centroids; CPU aggregation off
  - Current docs: GPU fixed-rank sample capped at 75k / 150k / 250k
- Transcript exact budget
  - Unified plan: No number recorded
  - Current docs: `Exact budget` 1–1,000,000, default 100,000; at ≥ 80%,
    `Load exact viewport` is required
- Transcript feature filter
  - Unified plan: All genes, selected genes, search
  - Current docs: Default **Selected genes**; options Selected genes and All
    features
- ROI limits
  - Unified plan: "Samples large ROIs"
  - Current docs: 50,000 cells; gene stats from a 32-cell preview then
    10,000-cell refinement; transcripts CSV up to 100,000 rows at QV ≥ 20
- ROI transcript export QV
  - Unified plan: "QV-filtered"
  - Current docs: Fixed QV ≥ 20
- Magic Lens
  - Unified plan: Radius and QV
  - Current docs: Radius 10–500 µm, default 80; up to 25,000 cells/bins; 320 ms
    debounce
- Visium HD 16 µm first paint
  - Unified plan: Reads 16 µm positions
  - Current docs: Also reads the whole 8 µm positions file to derive the basis
- Visium HD 2 µm detection
  - Unified plan: Do not read the 2 µm positions
  - Current docs: Still never read, but the file **must exist** for 2 µm to be
    offered; with only a 2 µm tier the default load fails
- H5AD size gate
  - Unified plan: 300 MB
  - Current docs: 300 MiB (314,572,800 bytes) for whole downloads, which only
    small files (64 MiB) and hosts without Range get; others are read by range
- H5AD coordinate keys
  - Unified plan: `X_spatial`, `spatial`, then embeddings such as `X_umap`
  - Current docs: `X_spatial`, `spatial`, `X_umap`, `umap`, `X_tsne`, `X_tSNE`,
    `tsne`, `X_pca`; any non-finite value fails the load
- Kerchunk reference URL
  - Unified plan: Sibling `DATASET.h5ad.json`
  - Current docs: Same, then a sibling `DATASET.h5ad.icechunk` repository; the
    H5AD URL's query string is carried over to both
- Gene scales
  - Unified plan: Plasma (default) plus Cividis, Teal, Rose, Glasbey
  - Current docs: Gold, Magma, Viridis, Plasma (default), Cividis, Teal, Rose,
    Glasbey
- Performance profiles
  - Unified plan: Names only
  - Current docs: Full table: cores and memory thresholds, caps, tile cache
    72/120/180, telemetry 80/120/160
- Tile decode workers
  - Unified plan: "Lazy and capped"
  - Current docs: At most `min(4, hardwareConcurrency)`
- COOP/COEP for the app
  - Unified plan: Needed only for threaded WASM; non-threaded DuckDB in use
  - Current docs: `deploy-to-s3.md` says to serve both headers in production
    (see [5](#5-inconsistencies-inside-docs))
- Diagnostics dump
  - Unified plan: "Download JSON"
  - Current docs: Always named `xenium-diagnostics.json`, on every platform

---

## 5. Inconsistencies Inside `docs/`

Found while comparing; unrelated to the plan.

1. **SpatialData coordinate-system picker.** `modalities/spatialdata.md` Known
   Limitations says "The coordinate system is chosen automatically; there is no
   picker." The same page, `user-guide.md`, and the code (`sdCs` in
   `shareableState.ts:104`) all have a `Coordinate system` select. _Fixed:_ the
   limitation now says one system and one image are shown at a time, chosen
   automatically, with the Dataset tab selects overriding them.
2. **SpatialData labels.** The same Known Limitations list says "`labels`
   rasters … are not shown", but the page also says labels are traced into cell
   outlines. It probably means label rasters are not drawn as an image layer.
   _Fixed:_ reworded to say labels appear only as traced outlines.
3. **`ui-reference.md` lacks SpatialData controls.** The Dataset tab table has
   no `Coordinate system`, `Image`, or `µm per unit` (`Set` / `Auto`) rows. The
   Shareable URL table has no `sdCs`, `sdImage`, or `sdUm`, although the code
   reads and writes them (`shareableState.ts:104–106`, `417–418`). _Fixed:_
   rows added to the Dataset tab, Platform Availability, and Shareable URL
   tables; `sd*` values follow the matching-dataset restore rule.
4. **OME-Zarr decoding is not on the main thread any more.** `architecture.md`
   lists OME-Zarr tile conversion as main-thread work and leaves
   `zarrDecode.worker.ts` out of the Workers table. `modalities/image.md` says
   chunks are "converted to RGBA on the main thread; no worker". Since `92defed`,
   `omeZarrLoader.ts` and `spatialDataLabels.ts` use `sharedZarrDecodePool()`;
   only chunk fetching stays on the main thread, and decoding falls back to it if
   workers fail. _Fixed_ in both pages: a `zarrDecode.worker.ts` row (≤ 3
   workers), the main-thread list, image constants, source files, and virtual
   tiles.
5. **COOP/COEP.** `deploy-to-s3.md` says to serve `Cross-Origin-Opener-Policy`
   and `Cross-Origin-Embedder-Policy` in production. `s3-cors-playbook.md` says
   to do so only "if cross-origin isolated threaded WASM is enabled later". They
   should agree. _Fixed:_ the code does not depend on cross-origin isolation (no
   `SharedArrayBuffer`; non-threaded DuckDB), and all dataset reads are CORS
   requests. Both pages, and `architecture.md`, now say the headers are
   recommended for parity with dev and preview but not required, and that
   dataset hosts need CORS but not `CORP`.
6. **Planning records pointer.** _Fixed._ `docs/README.md` "Planning Records"
   named `PLAN.md`, `UPDATED_PLAN.md`, and `OPTIMIZATIONS.md`; it now points to
   `UNIFIED_PLAN.md`. Since 2026-11-13 it points to `PLAN.md` and `plan/`.
7. **SpatialData diagnostics** (found while fixing the others). Known
   Limitations said diagnostics "do not check the image or table arrays", but
   since `10e3470` Diagnose Dataset sends a `HEAD` for every table chunk and
   checks one image chunk (`datasetDiagnostics.ts`). _Fixed_ in the limitation
   and the source-files table.
8. **Annotation import IDs** (found on 2026-11-13). The Known Limitations of
   `modalities/h5ad.md` and `modalities/spatialdata.md` said imported CSV/JSON
   files accept only Xenium-format cell IDs. Since 2026-11-12 (`306e8ff`)
   `src/data/customAnnotations.ts` reads them with `asAnyCellId`, which takes
   any non-empty ID, as `ui-reference.md` says. _Fixed:_ both limitations
   removed.
9. **Magic Lens `Min QV` capability** (found on 2026-11-13). `architecture.md`
   Feature Gating listed it among the adapter's capabilities; 15.5-C removed
   it. _Fixed:_ removed from the list.

---

## 6. Suggested Follow-Ups

1. _Done._ `UNIFIED_PLAN.md` replaces the three source files: they were
   deleted, `PLAN.md` was removed from `.prettierignore`, and `README.md` and
   `docs/README.md` link to the unified plan. Since 2026-11-13 the plan is
   `PLAN.md` and `docs/plan/`, and both READMEs link there.
2. _Done._ The plan records shipped work: Phase 8 closed, Phases 9 and 10
   added, and the November LOD and rendering changes recorded.
3. _Done._ The eight contradictions in
   [section 2](#2-plan-says-done-docs-say-otherwise) were reopened in the plan
   and fixed in code by 2026-11-13; see [Status](#status-2026-11-13).
4. _Done._ All documentation inconsistencies in
   [section 5](#5-inconsistencies-inside-docs) are fixed.
