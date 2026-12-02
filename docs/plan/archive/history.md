# Plan History

How the plan came to be, and the records it was reconciled from.

## How The Plan Was Assembled

The plan began as `UNIFIED_PLAN.md`, which merged three planning records into
one. The originals were removed after the merge; they are in git history up to
commit `096ef46`.

- `PLAN.md`: the original production brief (scope, conventions, architecture
  decisions, Xenium data contract, phases 1–6, hosting, testing, risks). It is
  not today's `PLAN.md`, which is the index of this plan. Where these records
  say `PLAN.md`, they mean the brief.
- `UPDATED_PLAN.md`: execution notes for phases 1–5, plus the later phases 5.1
  (transcripts), 6 (Visium HD), 7 (H5AD), and 8 (image-only).
- `OPTIMIZATIONS.md`: the structural refactor recommendations and their progress.

The planning files stopped at 2026-07-09. On 2026-11-08 this plan was brought
up to date with the work shipped since then (through commit `0ed880d`), using the
git history, the code, and the current `docs/`. Work recorded only from git is
marked with its commit. Items the plan had marked done but the 2026-11-08 review
found incomplete are marked **Reopened**.

On 2026-11-11, [Phase 15](../phases/15-interface-redesign.md) was added. It plans
an interface redesign that follows a UI review.

Closed since the merge: Phase 8 (image-only and GeoJSON), and the "true all-cell
whole-slide expression scan" from Phase 4 (`Auto LOD` and `All cells` load every
cell up to 500,000 cells).

On 2026-11-13 `UNIFIED_PLAN.md`, then 4,711 lines, was split into
[`PLAN.md`](../../../PLAN.md) and the files in `docs/plan/`, with no change to the
records except these:

- Ticked items in Open Items moved under Closed Open Items in their phase or
  track file, and the worker-move measurements from the main-thread item moved
  to the [optimization pass](../phases/optimization-pass/2026-11-13-worker-moves.md).
- The status table gained its missing Phase 13 row.
- Section numbers 1–3 and 6–12 were dropped. Decisions (4.x) and data contracts
  (5.x) keep theirs. The section numbers in the source map below are those of
  `UNIFIED_PLAN.md`.
- Code comments that cited `UNIFIED_PLAN.md, 15.2-A` now cite `plan 15.2-A`.

From 2026-11-19 to 2026-11-24 a code review in ten passes read every source
file. Its 332 findings were fixed or closed in 207 tasks, almost all one PR
each (#203 to #424). It is recorded under the
[feature-fix pass](../phases/feature-fix-pass.md#code-review-2026-11-19-to-2026-11-24);
afterwards every open item was checked again against `24f0fd2`.

## Starting Point: The Proof Of Concept

The POC in `old/` (vanilla JS and CDN deck.gl: `main.js`, `gex.js`, `quack.js`,
`tiff-loader.js`, `tile-cache.js`, `j2k-decoder.js`, `index.html`) was the
reference implementation for Phase 1. It was removed from the repository on
2026-07-22 (`017b0fb`); `old/` is now git-ignored. It had already solved the hard
problems:

- **Spatial Parquet querying** with DuckDB-WASM and the `spatial` extension.
  `selectionToSQL` filters by bounding box first and only then runs the exact
  test. It avoids `ST_DWithin`, so Parquet row-group statistics can still prune.
  This is the non-obvious trick to keep.
- **Per-cell gene expression** from `transcripts.parquet` and
  `cell_feature_matrix.zarr.zip` (CSC per-cell slicing), behind one return shape.
  The Xenium cell-ID codec (`intToCellId`/`cellIdToInt`, integer ↔ shifted hex)
  is correct and easy to get wrong. Keep it verbatim and test it.
- **16-bit JPEG-2000 OME-TIFF tiling.** geotiff.js parses the IFD/SubIFD
  structure, HTTP Range requests fetch raw tile bytes, OpenJPEG-WASM decodes them,
  and percentile windowing sets contrast. This path is needed because Viv and
  geotiff.js cannot decode JPEG-2000 above 8 bits, and Xenium morphology is
  16-bit grayscale JPEG-2000.
- **Cluster annotations** from `analysis.zarr.zip`: `cell_groups` CSR
  `indptr`/`indices`, mapped through `file_row_number` order.
- **Remote-first loading** from a public HTTPS URL, with streamed progress.

What the POC lacked, and what this plan set out to close:

1. A single-file, global-state design that was untestable and hard to extend.
2. Image decode on the main thread, which caused pan/zoom jank.
3. deck.gl loaded from a CDN script, so it was unbundled and unversioned.
4. Inconsistent `httpfs` use: boundaries were fully downloaded and there was no
   metadata cache.
5. No JPEG XR and no multi-channel morphology.
6. No HDF5 path.
7. No gene-set scoring, annotation import, or shareable view state.
8. No tests, CI, error boundaries, S3/CORS hardening, or persistent caching.

## Reconciliation Notes

Where the sources conflicted, and what the plan keeps.

- 1
  - Topic: DuckDB `httpfs`
  - Earlier record: `PLAN.md`: `LOAD httpfs` is redundant; don't rely on it
  - Later record (kept): Phase 5.1: load `httpfs` at bootstrap, non-fatal on
    older bundles
- 2
  - Topic: `transcripts.zarr.zip`
  - Earlier record: `PLAN.md`: drop it; `density/` is only an optional
    accelerator
  - Later record (kept): Phase 5.1: it is the native LOD and exact-point source
- 3
  - Topic: Multi-channel compositing
  - Earlier record: `PLAN.md`: Viv `XRLayer`
  - Later record (kept): Phase 3: Canvas2D additive compositing
- 4
  - Topic: Zustand scope
  - Earlier record: `PLAN.md`: shared store for React and the deck.gl loop
  - Later record (kept): Refactor: viewer store only; React domain state
- 5
  - Topic: Request orchestration location
  - Earlier record: Refactor decisions: async orchestration stays in `App.tsx`
  - Later record (kept): `OPTIMIZATIONS.md`: workflow hooks own requests
- 6
  - Topic: Phase order around 5.1
  - Earlier record: "Begin Phase 5.1 only after" the feature-fix and
    optimization passes
  - Later record (kept): Phase 5.1 began after the correctness pass; the
    optimization pass was deferred
- 7
  - Topic: Overview points
  - Earlier record: Phase 1: bin points at low zoom
  - Later record (kept): Phase 4: no CPU aggregation; all viewport-clipped
    centroids; Phase 5 budget caps
- 8
  - Topic: Expression limits
  - Earlier record: Analysis slice: 5,000 visible cells
  - Later record (kept): Phase 4: `Auto LOD` exact below 5,000; `Exact region`
    up to 50,000
- 9
  - Topic: Boundary limit default
  - Earlier record: Phase 1: 5,000
  - Later record (kept): Phase 5: set by the performance budget (values not
    recorded)
- 10
  - Topic: Transcript selected-gene density
  - Earlier record: Option C: `/density/gene` for selected features; feature
    circles
  - Later record (kept): 2026-06-06: only `/grids` density. 2026-11-11 (15.1-J):
    `/density/gene` density, no circles
- 11
  - Topic: Magic Lens data path
  - Earlier record: Phase 5: exact-circle transcript scans
  - Later record (kept): Feature-fix: ROI cell query plus matrix gene stats
- 12
  - Topic: ROI gene warmup
  - Earlier record: Per viewport
  - Later record (kept): Once per dataset
- 13
  - Topic: ROI gene fallback
  - Earlier record: Phase 4: `transcripts.parquet` aggregation
  - Later record (kept): Feature-fix: CSC Zarr, then H5; nothing else by default
- 14
  - Topic: Visium HD expression
  - Earlier record: Paused, then 64 MB H5 budget guard
  - Later record (kept): Feature Slice lazy-range worker for overlays;
    lazy-range matrix worker for profiles
- 15
  - Topic: 2 µm tier
  - Earlier record: Disabled → env-var budget → runtime `2 µm budget` field
  - Later record (kept): Budget fields removed; all rows unless a caller caps
- 16
  - Topic: `Mapping rows` field
  - Earlier record: `UPDATED_PLAN.md` says it was added, in an entry placed
    _after_ the one that removes it
  - Later record (kept): Removed. The file is not in date order; the removal is
    the final state
- 17
  - Topic: Segmentation GeoJSON budget
  - Earlier record: 64 MB full-file limit
  - Later record (kept): No default limit; streaming by bounding box
- 18
  - Topic: Status header vs sequence
  - Earlier record: "Phase 5.1 complete" (dated 2026-06-07) and "optimization
    pass remains a future follow-up"
  - Later record (kept): Both kept: 5.1 done, optimization open
- 19
  - Topic: "Keep `PLAN.md` unchanged"
  - Earlier record: Phases 5.1 and 7 asked for new phases to go only in
    `UPDATED_PLAN.md`
  - Later record (kept): Moot after this merge
- 20
  - Topic: `OPTIMIZATIONS.md` item numbers
  - Earlier record: Progress notes mix the 4-step sequence numbers with the
    14-item list numbers
  - Later record (kept): The plan uses names and the 14-item numbering
- 21
  - Topic: Persistent cache medium
  - Earlier record: `PLAN.md`: OPFS or IndexedDB
  - Later record (kept): IndexedDB only
- 22
  - Topic: H5AD remote reads
  - Earlier record: Product decision: worker-backed Range reader
  - Later record (kept): Done 2026-11-17: files over 64 MiB read by range in the
    H5 worker, before any companion
- 23
  - Topic: Expression LOD
  - Earlier record: Phase 4: `Auto LOD` exact below 5,000 visible cells; samples
    thin all cells
  - Later record (kept): November 2026: every cell up to 500,000 cells; samples
    keep every expressing cell
- 24
  - Topic: `Exact region` above the limit
  - Earlier record: Phase 4: wait instead of sampling
  - Later record (kept): November 2026: sample, keeping every expressing cell
- 25
  - Topic: Low-zoom expression marks
  - Earlier record: Phase 4: fixed data-space bins
  - Later record (kept): `0ed880d`: every expressing cell drawn at every zoom
- 26
  - Topic: Overview points
  - Earlier record: Phase 4: all viewport-clipped centroids
  - Later record (kept): `bf6ebc8`: GPU-resident cells with a fixed-rank sample
    capped by the budget
- 27
  - Topic: Boundary limit values
  - Earlier record: Phase 5: "set by the performance budget"
  - Later record (kept): 2,500 (compact) or 50,000; range 1–100,000; also loads
    at zoom ≥ −0.25
- 28
  - Topic: Phase 8 status
  - Earlier record: Merged plan: nothing checked
  - Later record (kept): Shipped in `f7ff9c5` on 2026-07-09; closed
- 29
  - Topic: COOP/COEP in production
  - Earlier record: Docs disagreed (required vs only for threaded WASM)
  - Later record (kept): Recommended for parity; not required by the current
    build
- 30
  - Topic: Items marked done in the records
  - Earlier record: H5AD tracks and workers, Visium HD low-res, Magic Lens QV,
    diagnostics, image fallback
  - Later record (kept): **Reopened** after the 2026-11-08 review

## Source Map

- 1. Purpose, POC: `PLAN.md` intro, §0; reference URLs from `PLAN.md` and
     `UPDATED_PLAN.md`
- 2. Working rules: `PLAN.md` "How to use", conventions, DoD, skills;
     `UPDATED_PLAN.md` skills, refactor decisions, current sequence
- 3. Status: `UPDATED_PLAN.md` stage assessment and phase checklists;
     `OPTIMIZATIONS.md`
- 4. Architecture decisions: `PLAN.md` §1; amendments from `UPDATED_PLAN.md`
     Phases 1–7 and boundary decision
- 5. Data contracts: `PLAN.md` §2; `UPDATED_PLAN.md` Phase 5.1, 6, 7, 8 facts
- 6. Phase records: `PLAN.md` §3; `UPDATED_PLAN.md` running TODOs, notes,
     closeouts, feature-fix pass, Phases 5.1–8
- 7. Refactor record: `UPDATED_PLAN.md` app refactor decisions;
     `OPTIMIZATIONS.md`
- 8. Hosting: `PLAN.md` §4
- 9. Testing: `PLAN.md` §5; `UPDATED_PLAN.md` test coverage assessment;
     2026-11-08 repository count
- 10. Tech stack: `PLAN.md` §6, with outcomes from `UPDATED_PLAN.md`
- 11. Risks: `PLAN.md` §7
- 12. Open items: Every unchecked item in all three files, plus the 2026-11-08
      review
- Phases 8–10, November work: Commits `f7ff9c5` to `0ed880d` (2026-07-09 to
  2026-11-08), the code, and `docs/`
- Reopened items, known gaps: The 2026-11-08 review ([plan vs
  docs](plan-vs-docs.md)), checked against the code
- Phase 15: The 2026-11-10 UI review, the 2026-11-11 layout comparison
  (Vitessce, CELLxGENE Explorer, TissUUmaps, 10x Explorer), and a code map

## The Open Items Page (2026-11-13 to 2026-12-02)

From the split of the plan until 2026-12-02, `docs/plan/open-items.md`
listed every open item on one page. It was retired on 2026-12-02: two
branches editing it was the second most common merge conflict in the
repository (9 of the 67 conflicted merges from 2026-11-01), and most of its
items repeated a phase file's Known Gaps. Each item moved to the phase or
track file it belongs to, most under Known Gaps, and `npm run open-items`
lists every open item. Its own record of the checks made against it:

- On 2026-11-12 each item was checked against the code at `35479d6`. None
  of the items open on 2026-11-09 had been finished; where part of one
  existed, a note said which part. Four small items were closed the same
  day, and later that day the items sized as half a day or less, except
  deploy previews.
- On 2026-11-16 the PRs merged since the split (#82 to #129) were checked
  against the plan. The gaps in work it had missed were added to the page
  and to Phases 7, 20 and 21. Later that day a project review rechecked
  every item against the code at `bea26d2`. None had closed (PRs #130 to
  #138 closed none of them). The review also indexed the Known Gaps that
  only the phase files listed, and recorded what a read of the code found
  that no file had.
- On 2026-11-24, after the ten-pass
  [code review](../phases/feature-fix-pass.md#code-review-2026-11-19-to-2026-11-24)
  and its fixes (#203 to #424), every item was checked again against the
  code at `24f0fd2`. None had closed. Parts of 11 had; wording the code no
  longer matched was corrected, and gaps that only the phase files listed
  were added to their items. One item was added: the review's single-key
  shortcut lead.
- On 2026-11-29 every item was checked again, against the code at
  `40e30637`. Two had closed: the restored audit level and the single-key
  shortcut switch. Parts of six had closed without a note; their notes were
  corrected.

Where the items went on 2026-12-02:

- The feature-fix and optimization passes' own open items were already at
  the top of [their](../phases/feature-fix-pass.md)
  [files](../phases/optimization-pass.md). The main-thread exceptions to the
  worker convention and the memory ceiling went to the
  [optimization pass](../phases/optimization-pass.md#known-gaps).
- Zipped Xenium runs: [Phase 1](../phases/01-foundation.md#known-gaps).
- A time point for custom image layers, and the 3D camera in the link:
  [Phase 28](../phases/28-time-points.md#known-gaps).
- SpatialData, collections, the 3D section stack, imported segmentations,
  the store and file browser, SVS, NDPI and ND2: the Known Gaps of Phases
  [10](../phases/10-spatialdata.md#known-gaps),
  [20](../phases/20-dataset-collections.md#known-gaps),
  [24](../phases/24-section-stack.md#known-gaps),
  [25](../phases/25-imported-segmentations.md#known-gaps),
  [21](../phases/21-structure-browser.md#known-gaps),
  [16](../phases/16-svs.md#known-gaps),
  [19](../phases/19-ndpi.md#known-gaps) and
  [31](../phases/31-nd2.md#known-gaps).
- The Zarr transcript estimate and codeword-level density:
  [Phase 5.1](../phases/05.1-transcripts.md#known-gaps).
- The H5AD matrix choice and schema diagnostics, closed 2026-11-30, now
  close their items in [Phase 7](../phases/07-h5ad.md#remaining-hardening);
  the run metrics, closed 2026-11-29, are under
  [Phase 5](../phases/05-production-polish.md#closed-open-items). The
  dataset manifest and AnnData Zarr items were already closed in Phases 11
  and 7.
- Testing and CI: merged into the items in
  [Testing And CI](../engineering.md#open).
- Dependency patches and the size of `startDatasetLoad`: the
  [engineering record](../engineering.md)'s Known Gaps.
- The 2026-11-28 review's open items: its
  [Remaining](../phases/review-hardening-pass.md#remaining).
- The gaps only phase files listed were already there; MERSCOPE's
  [Later](../phases/18-merscope.md#later) and the Known Gaps of
  [neighbourhoods](../phases/33-neighbourhood-analysis.md#known-gaps),
  [expression gating](../phases/35-expression-gating.md#known-gaps) and
  [transcripts in 3D](../phases/36-region-transcripts-3d.md#known-gaps)
  became checkboxes, so the list picks them up. The last item added to the
  page, on 2026-12-02, summed up Phase 36's.
- What was not pursued: [decisions](../decisions.md#not-pursued).
