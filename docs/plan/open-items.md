# Open Items

Every unchecked item in this plan. On 2026-11-12 each item was checked against
the code at `35479d6`. None of the items open on 2026-11-09 had been finished;
where part of one exists, a note says which part. Four small items were closed
the same day, and later that day the items sized as half a day or less, except
deploy previews. On 2026-11-16 the PRs merged since the split (#82 to #129)
were checked against the plan. The gaps in work it had missed are listed
here and in Phases 7, 20 and 21.

Later on 2026-11-16 a project review rechecked every item against the code at
`bea26d2`. None had closed (PRs #130 to #138 closed none of them); notes say
where part of one now exists. The review also indexed the Known Gaps that
only the phase files listed (under each feature below, or
[Known Gaps From The Phase Files](#known-gaps-from-the-phase-files)), and
recorded what a read of the code found that no file had
([Found By The 2026-11-16 Review](#found-by-the-2026-11-16-review)).

On 2026-11-24, after the ten-pass
[code review](phases/feature-fix-pass.md#code-review-2026-11-19-to-2026-11-24)
and its fixes (#203 to #424), every item was checked again against the code
at `24f0fd2`. None had closed. Parts of 11 had, and their notes now say
which; wording the code no longer matched was corrected, and gaps that only
the phase files listed were added to their items. One item was added: the
review's single-key shortcut lead, as decided on 2026-11-24.

On 2026-11-29 every item was checked again, against the code at `40e30637`.
Two had closed: the restored audit level and the single-key shortcut switch,
now under their files' closed items. Parts of six had closed without a note;
their notes now say which, and numbers and wording the code no longer
matched were corrected.

This page lists open work only. When an item closes, it moves under Closed Open
Items in the phase or track file it belongs to. The items closed before the
plan was split (2026-11-13) moved there then.

Sequencing:

- [ ] Feature-fix pass: keep recording fixes until correctness is stable (see
      [Feature-Fix Pass](phases/feature-fix-pass.md)).
- [ ] Optimization pass: interaction, memory, fetch/decode concurrency, and
      rendering cost, without behaviour changes. Planned 2026-11-25 as 22
      tasks in six milestones
      ([Plan](phases/optimization-pass.md#plan-2026-11-25)), which lists the
      items on this page that each task takes. All 22 (O1 to O22) were
      built by 2026-11-27, in #433 to #489; the memory ceiling O20 proposed
      (under Original-brief items) waits for a decision.

Other gaps found in the review:

- [ ] Main-thread exceptions to the worker convention: hyparquet reads other
      than the Xenium overview, SpatialData shapes, imported vector
      segmentations and, since O16 (2026-11-27), Visium HD positions and bin
      mappings, which have workers of their own
      ([Visium HD Tables Read In A Worker](phases/optimization-pass.md#visium-hd-tables-read-in-a-worker-2026-11-27)),
      and the fetching and assembly in zarrita reads. The
      AnnData table code also runs there, for both H5AD backends, except a
      CSR `.h5ad`'s gene scan, which runs in the H5 worker since O17
      (2026-11-27,
      [A CSR Matrix Kept In The H5 Worker](phases/optimization-pass.md#a-csr-matrix-kept-in-the-h5-worker-2026-11-27)).
      Since O15 (2026-11-27) its passes are cheaper: on the 598,222-cell
      460-plex zip, whose table is AnnData Zarr, a load spends 0.33–0.38 s
      on making the cell IDs unique, counting string columns' values and
      number columns, against 1.3 s, and the CSR scan for a gene
      0.22–0.26 s, against 0.69–0.70 s
      ([AnnData Tables Read In Place](phases/optimization-pass.md#anndata-tables-read-in-place-2026-11-27)).
      The moves so far, with their measurements, are under
      [Worker Moves](phases/optimization-pass.md#worker-moves-2026-11-13).
      Not listed until 2026-11-16: an annotation file named by
      `annotationUrl=` (`customAnnotations.ts`) and an embedding's projection
      CSV (`analysisEmbeddings.ts`) were parsed there too; since O18
      (2026-11-27) a worker parses them
      ([CSV Files Parsed In A Worker](phases/optimization-pass.md#csv-files-parsed-in-a-worker-2026-11-27)).
- [ ] Dataset manifest: declare files absent; set the H5AD coordinate key,
      annotation set and initial camera (see
      [Phase 11](phases/11-dataset-manifest.md)). Channel colours and
      contrast can be set since #498 (2026-11-27).

Found by the [15.5-E](phases/15-interface-redesign.md#155-close-out) re-run (2026-11-12):

- [ ] A raised toast can cover an open card: at 1024 px with the layer panel
      open the canvas is 664 px wide and the card stack 360 px, so no position
      clears the card, the legend and the minimap at once: `ShellLayout`
      raised a toast clear of the legend and the minimap only. Found
      2026-11-12. Partly done: under 860 px toasts rise above a docked card's
      sheet (#408, 2026-11-24); from 2026-11-28, where a toast is raised over
      the canvas the card stack stops above it (it scrolls, down to 240 px),
      by a unit test only, not checked in a browser.

Added 2026-11-26:

- [ ] Xenium runs zipped whole. A `.zip` holding `experiment.xenium` is
      detected as a Xenium run and refused, because only the main thread's
      `fetch` answers `<zip url>/<path>` from the zip (`zipFolder.ts`), and
      Xenium reads in workers: DuckDB, the H5 matrix and the Parquet
      workers. Atera runs open from a zip since 2026-11-18 (see
      [Phase 12](phases/12-atera.md#zipped-runs)). The workers would need the
      zip's directory to turn inner paths into byte ranges themselves. The
      one public Xenium zip found, GEO GSM7780153 (XOA 1.0.1, 9.9 GB), stores
      its four `*.zarr.zip` but deflates everything else, the morphology
      TIFFs (628 MB to 5.2 GB) included, so its image cannot be read by tile.

Features:

- [ ] A `Z plane` control for custom image layers (OME-TIFF, OME-Zarr and
      ND2 dataset images have one, and OME-Zarr and ND2 a `Time point`
      control, OME-Zarr's since Phase 28 M1, 2026-11-25). The 3D view does
      not show OME-TIFF z-stacks or custom layers, nor cells and transcripts
      with the volume, does not know the GPU's real 3D texture limit, and
      does not keep its camera in the link (see
      [Phase 9](phases/09-ome-zarr.md)). The link keeps the view itself
      (`imageView=3d`), and cells placed in 3D have a 3D view of their own
      (`cellView=3d`, Phase 24). Time points, Play and labels that
      follow the image's plane are in [Phase 28](phases/28-time-points.md)
      (PR 431, 2026-11-25). Its M4 has not been implemented: the screenshot
      PNG's time point, Cell Query paused during Play, the SpatialData `t`
      fixture, end-to-end, axe and nightly live tests
      ([M4 Status](phases/28-time-points.md#m4-status-2026-11-25)). Only the
      3D view at a time point, the docs and two gallery examples were done.
- [ ] H5AD: `/layers/*` and `/raw/X` as a source for the main view's gene
      colours, Plots and previews, and richer schema diagnostics. Only the
      Python console reads them, with `cells.gene(…, layer=…)` (Phase 29);
      everything else reads `/X`. Worker-backed lazy Range reads are done
      (2026-11-17): a plain `.h5ad` over 64 MiB is read by range in the H5
      worker, walking only the groups the viewer reads, and one over 300 MiB
      opens without a companion, which is read only when the file cannot be
      read by range ([Phase 7](phases/07-h5ad.md#range-reads-2026-11-17)).
      Diagnostics check that the file answers Range requests (a warning, not
      a failure, for a file of up to 300 MiB, which is downloaded whole; #370,
      2026-11-23), or, for an Icechunk repository or an AnnData Zarr store,
      read the first `/X` chunk; they do not check that the walk stays small.
      Since 2026-11-28 a collection preview reads a plain `.h5ad` over 64 MiB
      by range too, with its `/X` sliced per request, and draws its cells,
      classes and tracks; its gene colours are read only where one read of
      the genes is within the Plots panel's budget
      ([Phase 20](phases/20-dataset-collections.md#large-h5ad-previews-2026-11-28)).
- [ ] AnnData Zarr: zipped stores, stores written before anndata 0.8 (no
      root `encoding-type`) at a URL that does not end in `.zarr`, and an
      abort signal for `matrix()` (see
      [Phase 7](phases/07-h5ad.md#anndata-zarr-stores-2026-11-14)). Partly
      done: pre-0.8 stores at a `.zarr` URL open by their `obs` dataframe
      (#170, 2026-11-18), and node names with `%`, `#` or `?` open (#274,
      2026-11-21).
- [ ] SpatialData: rotated or sheared images, `points` (transcripts), Magic
      Lens, and viewport-scoped shape reads; also labels drawn as a raster
      rather than traced outlines, nucleus labels,
      polygons with holes or several parts (only the outer ring of the
      largest part is kept), and HTTP diagnostics beyond the first 2,000
      table chunks (string arrays first since #369, 2026-11-23) and the
      first chunk of the coarsest level (see
      [Phase 10](phases/10-spatialdata.md#known-gaps)). Partly done: the info
      drawer picks one table and one image at a time (a Visium HD store opens
      on its coarsest bins). Since 2026-11-17 nucleus shapes are drawn,
      flipped and axis-swapped images (STHELAR's H&E) are shown, and zipped
      stores have every chunk diagnosed. Points are not read; the 460-plex
      store's carry x/y row-group statistics but no page index, so a 100 µm
      view would read 4.7 million rows. Shapes are read whole, in a worker
      since 2026-11-13, then filtered to the viewport. spatialdata-io's
      `shapes.parquet` cannot be read by viewport: the 460-plex
      `cell_boundaries` is one row group of 598,222 rows with no per-shape
      bounding-box column. Since 2026-11-18 the image opens alongside the
      table when the units are known without it (an override, declared axis
      units, or a Xenium table's `pixel_size`). With estimated units it still
      waits for the region shapes; it could open at 1 µm per unit and be
      rescaled. The cells wait for the region shapes even when
      `obsm/spatial` could place them.
- [ ] Collections: open them in place (a start-screen gallery card since
      2026-11-19, and a collection given to `Load Dataset` since #482,
      2026-11-27, reload the viewer as a `collection=` link), previews
      sorted by expression (they colour by a metadata track since #438,
      2026-11-25), class colours in links, an embedding beside the view,
      `labels` without an `image`, and the transformations of an image group
      inside a SpatialData store.
      Side-by-side panels show cells, their image and cell boundaries only
      (no nucleus boundaries, transcripts or tools, and no control for a z
      plane, time point or position, none of them in the link); a Visium HD
      or image-only section shows its image alone, with no cells (see
      [Phase 20](phases/20-dataset-collections.md#known-gaps) and
      [Phase 30](phases/30-compare-panels.md)).
- [ ] 3D section stack: cells only (no section images, boundaries or
      transcripts), placed by depth only (no per-section transform or
      SpatialData transformations), not measured on large stacks, no section
      range or click to open, camera not in the link, and no E2E test of what
      it draws: smoke tests open the stack, the 3D cell view and a table
      split into sections to check WebGL contexts and axe, and compare a
      screenshot of the stack with the screen (#501), which a blank stack
      would pass too (see
      [Phase 24](phases/24-section-stack.md#known-gaps)). The 3D view of one
      dataset's cells takes z only from a third obsm `spatial` column (see the
      [follow-up](phases/24-section-stack.md#follow-up-2026-11-20-cells-placed-in-3d-in-one-dataset)).
      A table's sections split by one obs column, or a Visium table's by its
      library (see [Sections Of One Table](phases/24-section-stack.md#follow-up-2026-11-20-sections-of-one-table)).
- [ ] Imported segmentations: outlines take no part in ROI selections, the
      Selection card or Cell Query, so there is no table to count or export;
      GeoJSON class names and colours (QuPath's `classification`) are not
      read; Cellpose's stripped masks decode whole rows across the slide for
      each view; a Zarr label image cannot be picked as a local folder; other
      platforms cannot import one; and no test has used a real Cellpose run
      over a hosted NDPI (see
      [Phase 25](phases/25-imported-segmentations.md#known-gaps)).
- [ ] Store and file browser: non-Zarr files in consolidated stores read over
      HTTP, and SpatialData points as one table rather than part by part;
      also min and max for binary columns, Rows for writers that store a
      column chunk as one page (fastparquet; since #387, 2026-11-24, Rows
      reads 40 columns at a time, so such a chunk is read whole for each of
      the first 40), the drawer covering the open-dataset form in a narrow
      window, HDF5 browsed only from the dataset field (not from a store's
      tree, a zip or a local file), and HDF5 plugin filters (LZF, Blosc,
      bitshuffle, Zstandard) with no decoder (see
      [Phase 21](phases/21-structure-browser.md#known-gaps)). Partly done:
      Browse File is offered for a SpatialData shapes element's
      `shapes.parquet` that a consolidated store does not list
      (`parquetFileOf` in `storeStructureModel.ts`).
- [ ] SVS: read an Aperio FL scan's `.afi` file as one image with a channel
      per listed file (each file opens on its own now). Also: Zenodo's
      `/api/records/…/content` URLs are detected for ND2 only (#503), not
      for SVS, TIFF or NDPI (see
      [Phase 16](phases/16-svs.md#known-gaps)).
- [ ] NDPI: files over 4 GB (64-bit offsets; test files and what support
      needs in [Phase 19](phases/19-ndpi.md#64-bit-ndpi-files-over-4-gb)),
      NDPI URLs without a `.ndpi` suffix (a manifest image under 4 GB is
      recognised by its format tag), a `Z plane` control for other focal
      planes, the macro image, and decoding blocks with the browser's JPEG
      decoder (see [Phase 19](phases/19-ndpi.md#known-gaps)). Also: a level
      whose restart intervals do not divide its MCU rows fails when its tiles
      load rather than at open, and no fluorescence NDPI has been tried.
- [ ] ND2: reduced levels for large stitched images (and compressed frames
      over 128 MB), binary layers and ROIs, the 3D view, positions placed at
      their stage coordinates (M3). See
      [Phase 31](phases/31-nd2.md#next-milestones).
- [ ] The Zarr transcript estimate counts every transcript in a tile, so it
      ignores `Min QV` and `Gene-only calls` (87.5% of a sampled demo tile
      passes the defaults) and assumes even density within each 250 µm tile.
- [ ] Codeword-level density (needs a dataset with `/density/codeword`).

Original-brief items with no outcome:

- [ ] `metrics_summary.csv` QC display (not read; papaparse not adopted).
- [ ] Memory ceiling with eviction telemetry beyond tile caches. Partly done:
      budgets scale with device memory, and the tile LRU (with eviction
      telemetry), the OME-Zarr chunk cache and the IndexedDB cache each evict
      on their own. Since O20 (2026-11-27) Data access notes shows what each
      cache and worker pool holds
      ([Memory Held, Counted](phases/optimization-pass.md#memory-held-counted-2026-11-27)).
      There is no app-wide ceiling; one tile budget across channels in bytes
      is proposed there.

Testing:

- [ ] Make the coverage job required, once the timing-sensitive `App.test.tsx`
      checks pass under coverage on the runner. The condition is met: the job
      passed in all 87 completed CI runs of 2026-11-15 and 2026-11-16. Left:
      drop `continue-on-error` from `ci.yml` and make the job a required check
      (an admin setting); see
      [Testing And CI](engineering.md#testing-and-ci). `main` has no branch
      protection or rulesets, so today no check blocks a merge at all;
      protecting it with the existing checks comes first. On 2026-11-24 the
      coverage job failed on #409 and #411, and the required job on #412 and
      #420, from a flaky `MorphologyCanvas` tile-retry test (added in #405,
      fixed in #426: an early timer now waits for the cache's retry time)
      and `App.test.tsx` timeouts. Since then it has not failed: it passed in
      all 156 completed CI runs from 2026-11-25 to 2026-11-29.
- [ ] E2E for SpatialData, OME-Zarr, and image-only sources. Partly done: the
      nightly examples test loads an OME-Zarr, a QPTIFF, and a SpatialData
      store (Zarr v2 with circle shapes). Smoke tests load a Zarr v3
      SpatialData store with an image, circles and a sharded table (#197), an
      OME-Zarr z-stack in the 3D view (#203), and OME-TIFF images and a plain
      TIFF with a label mask (#193, #205, #234, #255), AnnData from an
      Icechunk repository (2026-11-10) and a 2D OME-Zarr image beside itself
      (#490); a live test loads a zipped SpatialData store (STHELAR, #162).
      Icechunk images and SpatialData stores have Vitest integration tests
      only, and labels-annotated SpatialData stores are tested by hand.
- [ ] E2E for features that shipped without it: the collection grid,
      Browse Store and Browse File, SVS, NDPI, GeoJSON import and export,
      and load errors. The axe walk does not reach the structure drawer. The
      Xenium, Visium HD and STHELAR live tests and the
      nightly examples fail rather than skip when their storage is down.
      Details in [Testing And CI](engineering.md#open). Found 2026-11-16.
      Partly done: smoke tests open collections (the bar, previews, Expand,
      side by side and Stack in 3D) and a plain TIFF (#193, #203, #206, #218,
      #235, #407); smoke tests run at 390 × 844, 320 × 640, 844 × 390 and
      320 × 180 as well as the desktop size (#206, #234, #406, #407); the
      axe walk reaches the collection bar and the 3D views (#206, #235) and
      the side-by-side panels (#490); smoke tests open `compare=` links on
      local OME-Zarr fixtures (#490, #500); and 18 `@cross-browser` flows run
      in Firefox and WebKit too, in a CI job that is not required (R5,
      2026-11-28).
- [ ] Unit coverage gaps in rendering and workers: `gridBinLayer.ts`, the
      chunk cache in `zarrDecode.worker.ts`, `visiumHdOverview.ts`,
      `omeZarrPixels.ts`, and S3 listing pagination in `zarrFolderLister.ts`
      (see [Testing And CI](engineering.md#open)). Found 2026-11-16. Partly
      done: `viewerPicking.ts` is now reached through the `ViewerCore` tests
      (82% of lines on 2026-11-24, from 28%).
- [ ] Deploy previews for pull requests. `pages.yml` deploys only pushes to
      `main`. Checked 2026-11-12: Pages deployed from Actions serves one site
      with no per-PR paths, so a preview URL needs the Pages source switched
      to a `gh-pages` branch (an admin setting) with a folder per PR. A build
      is about 95 MB, 77 MB of it the two DuckDB WASM files, so each push adds
      that to the branch's history and the 1 GB site limit holds about nine
      previews. Without a URL, CI could upload each PR's build as an
      artifact.
- [ ] The golden fixture bundle (a committed, Xenium-shaped one).

## Known Gaps From The Phase Files

Open items that only their phase files listed, indexed on 2026-11-16. The
phase files hold the details; gaps that belong with an item above were added
to it.

- [ ] GeoJSON: the `visible` property is not imported, and shapes are not
      saved in the shareable URL
      ([Phase 8](phases/08-image-only-geojson.md#known-gaps)). Partly done: a
      feature's `id` is kept as its object ID and exported again (#288,
      2026-11-22).
- [ ] QPTIFF: the stripped smallest pyramid level is not shown, and a QPTIFF
      added over Xenium as a custom image layer is placed by its pixel size
      only, not registered ([Phase 13](phases/13-qptiff.md#known-gaps)).
- [ ] Standard Visium: `spaceranger aggr` output is not detected, the
      full-resolution microscope image is not shown, and k-means clusterings
      and `spatial_enrichment.csv` are not read
      ([Phase 14](phases/14-standard-visium.md#known-gaps)).
- [ ] Xenium nucleus boundaries: with both outline types on and cold, the
      nuclei are drawn about 7 s after the cells, since both queries share
      one DuckDB instance (a second instance delayed the cells: O12,
      2026-11-26); on Visium HD, bins take the pointer from cell and
      nucleus outlines
      ([Phase 17](phases/17-xenium-nucleus-boundaries.md#known-gaps)).
- [ ] MERSCOPE: transcripts are not read; boundaries are not read by viewport;
      deposits without a `.vzg` show no image; inflated `.vzg` pyramids are
      downloaded again on reload; one stain shows at a time; vpt `cellpose_*`
      and `baysor_*` variants need a manifest; and per-FOV HDF5 boundaries are
      not read ([Phase 18](phases/18-merscope.md#later)).

## Found By The 2026-11-16 Review

A read of the code at `bea26d2` against the conventions in
[PLAN.md](../../PLAN.md#conventions-for-every-task). None of these was
recorded before.

Dependencies (the `h5wasm` preload, the unused `deck.gl` package and the
dev tool advisories are closed; see
[Optimization Pass](phases/optimization-pass.md#closed-open-items)):

- [ ] `hyparquet` 1.33.2 and `zarrita` 0.7.7 carry patches
      (`patches/`, checked 2026-11-28: each adds a bound or skips an empty
      read), so each update means porting them. There is no Dependabot, so
      updates are made by hand. Since 2026-11-16 `audit.yml` flags
      advisories (high and above fail it again since 2026-11-28); the dev
      tools' 21 (8 high) had built up unseen before then.

Correctness and robustness:

- [ ] Two optional Atera reads treat any failure as "absent", although a
      zip's central directory lists every entry, so S3's 403 for missing
      keys does not apply: the segmentation method (`polygon_sets/1/method`
      in `ateraDataset.ts`), and the cell details (`cellDetails()`), whose
      failed read is noted in the activity log but then treated as absent
      for the session. Catching only zarrita's `NotFoundError` would keep
      transient failures visible, as it does for Atera's feature types and,
      since 2026-11-22, for its nucleus polygon grid (#297), the transcript
      density metadata and a tile's optional arrays (#336), which are read
      again after any other failure.

Code structure:

- [ ] `startDatasetLoad` (`useDatasetLifecycle.ts`) is one async function of
      about 1,600 lines (1,350 on 2026-11-16) with a branch per platform.
      `h5adDataset.ts` (6,590 lines, from 4,229), `tiff/loader.ts` (3,520),
      `datasetFactory.ts` (2,630) and `datasetDiagnostics.ts` (2,320) each
      hold parts that could stand alone: matrix reading, the NDPI, QPTIFF
      and SVS pyramids, detection, and the SpatialData and Visium HD
      runners.
- [ ] `parseCsvRows` is defined twice.
- [ ] A type-aware ESLint pass found no floating promises and one misused one
      (`handleDatasetSubmit` in `useDatasetLifecycle.ts`, an async function
      passed through `App.tsx` as the dataset form's submit handler).
      Turning on `no-floating-promises` and `no-misused-promises` would keep
      it that way.

## Found By The 2026-11-28 Review

The [review and hardening pass](phases/review-hardening-pass.md#remaining)
at `e79cfade` fixed most of what it found; these stay open.

- [ ] Xenium and Atera list a nucleus segmentation whatever the data holds,
      so their Nucleus boundaries checkbox stays (C4 hid it for Visium HD
      runs without one on 2026-11-29). A missing Xenium
      `nucleus_boundaries.parquet` reports an error; an Atera `cells.zarr`
      without the nucleus polygon set draws nothing with no notice.
- [ ] CI token scopes (V12): `release.yml` gives `contents: write` to the
      whole job, `npm ci` and the tests included; `pages.yml` gives
      `pages: write` and `id-token: write` to the build job. Split the
      upload into its own job, move the Pages scopes to `deploy` (check
      whether `configure-pages` needs `pages: read`), and pin third-party
      actions such as `astral-sh/setup-uv` by commit. Not changed blind: a
      workflow that cannot run here could break the deploy.
- [ ] Every build carries a `<meta>` Content Security Policy since
      2026-11-29 (S6, V11), but a meta policy governs the page only: the
      workers (Zarr decode, DuckDB, Python) run without one and framing
      cannot be stopped. The header in
      [deploy-to-s3.md](../deploy-to-s3.md#content-security-policy) is the
      complete form, for hosts that can send it.
- [ ] The app shares `cellgeni.github.io` with every cellgeni project page,
      which can read its storage (S8). Its own origin (a custom domain)
      would end that; signed addresses are already kept out of persistent
      storage.
- [ ] Xenium's ROI warm-up still reads `cells.parquet` through DuckDB (46
      requests, 45 MB for 1.4M cells), now beside its gene sample, which
      takes the cells in view from the overview since 2026-11-29 (R4 lead
      1). The read fills DuckDB's file cache: without it a first box
      selection took 6.6 s, not 0.4 s, at 150 ms a request. Box selections
      could come from the overview too; lasso ones would still need DuckDB
      or a point-in-polygon test matching its own.
- [ ] Visium HD's other 41 HEADs probe the layouts in 5 rounds before its
      tiers (R4 lead 5's first half; its repeated positions HEAD went on
      2026-11-29).
- [ ] The 3D view, compare panels and section stack say nothing when their
      Deck gets no WebGL 2 context; the main view says so since 2026-11-29
      (V14), and they open only after it.
- [ ] WebKit refuses `zarrDecode.worker` under `vite preview`'s
      cross-origin isolation headers ("Cannot load … due to access control
      checks"), with or without the CSP (2026-11-29); its codecs then
      decode on the main thread (`workerZarrCodecs.ts`).
- [ ] Firefox crashes in WebGL on macOS in 9 of the 34 smoke tests (also
      with software WebGL). On CI's Linux runner it does not crash (the job
      has passed on every run since 2026-11-29 01:45 UTC); CI's
      cross-browser job stays not required until it has passed there for a
      while.
- [ ] Outlines stop drawing when a drag starts with every vertex drawn at
      100,000 cells and nuclei on the Xenium demo (found 2026-11-29): after
      the drag's first frame only the cell points draw, and the outlines stay
      gone until the next outline request. No context is lost and nothing is
      logged; 50,000 and 250,000 do not do it, nor outlines simplified. See
      [Outlines Simplified For The Zoom](phases/optimization-pass.md#outlines-simplified-for-the-zoom-2026-11-29).

## Not Pursued

Recorded as such: transcript LOD options A, D, and E; centroid
pseudo-boundaries; JPEG XR; jsfive until needed; cell-major matrix sidecars;
papaparse. Client-side simplified boundaries were on this list until
2026-11-29, when outlines began to be simplified for the zoom
([decision 4.9](decisions.md#49-cell-boundaries)).
