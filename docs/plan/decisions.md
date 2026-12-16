# Architecture Decisions

## 4.1 React And TypeScript — DECISION: Yes

The POC's global state was already strained. React components and a small store
keep the growing UI manageable, and TypeScript catches the bugs that matter
here. deck.gl does not depend on a framework, so keep the imperative deck.gl and
canvas core and wrap only the chrome (panels and controls) in React.
TypeScript and modules are non-negotiable; React is the recommended default.

## 4.2 State — DECISION: Zustand, Kept Small

- **Original:** Zustand, because it is small and can be used outside React, so
  the deck.gl loop can share the store. Heavy data stays out of it.
- **Amended (2026-06-07):** the existing viewer store stays the only Zustand
  boundary. Feature state stays in React. Domain state is grouped into bundles
  by `useAppDomainState` (refactor item 1, closed 2026-06-27).

## 4.3 Parquet Engine — DECISION: DuckDB-WASM Primary, hyparquet For First Paint

- DuckDB-WASM is needed for `ST_Within` polygons, bounding-box predicates with
  row-group skipping, and joins. It costs about 40 MB of WASM and seconds of
  start-up time. Since 2026-12-02 (B3) Xenium selections and the gene
  overlay take their cells from the overview in memory instead, lassos by
  the even-odd rule; DuckDB keeps outlines, transcripts, a cell's whole row
  and the extent.
- hyparquet (about 10 KB, with `hyparquet-compressors` for ZSTD) reads
  `cells.parquet` centroids for a fast first paint, in a worker since
  2026-11-13. DuckDB is imported dynamically, only when a query needs it.
- If hyparquet cannot decode the `cells.parquet` page encoding, the overview
  falls back to DuckDB.
- Use the non-threaded MVP/EH DuckDB bundles. The cross-origin-isolated pthread
  bundle failed to load the `spatial` and `parquet` extensions because of a
  shared-memory mismatch.
- Run `SET enable_http_metadata_cache=true` at boot. Without it, the Parquet
  footer and a `HEAD` request are fetched again for every query.
- **`httpfs` — Superseded.** The original brief said `LOAD httpfs` was
  redundant in duckdb-wasm. Phase 5.1 changed this: load `httpfs` during
  bootstrap before remote Parquet reads, and continue if loading fails on older
  bundles. On DuckDB v1.5.1 this read 100 remote transcript rows in about 1.2 s.
  Since 2026-11-16 a failed load logs a console warning: reads still work, but
  counting `cells.parquet` took 3.7 s instead of 0.5 s.
- Extensions (2026-11-16): DuckDB-WASM downloads them from
  extensions.duckdb.org on first `LOAD`, outside `package-lock.json` and
  `npm audit`. The URL carries DuckDB's version, and unsigned extensions are
  refused. `parquet` loads at bootstrap, because a failed autoload reports only
  "function signature mismatch". `spatial`, for `ST_Within`, loads on the first
  polygon query (since 2026-12-02 a lasso's transcript export; its cells no
  longer need it): 4.4 MB to download and 23.5 MB of WASM to compile, which
  added about 1.4 s to every client when it loaded at bootstrap. A failed load throws
  `DuckDbExtensionLoadError`, shown as "DuckDB extension did not load".
- Range-read `cell_boundaries.parquet` and `transcripts.parquet` with the
  bounding-box pattern. Buffer only small files such as `cells.parquet`.
- Use separate DuckDB clients for transcript scans and interactive cell or ROI
  queries, so a busy scan cannot block them.
- Keep row groups reasonably sized in any data you control, so bounding-box
  pruning fetches few chunks.
- Match the bounds to the column's Parquet type. DuckDB casts a FLOAT column
  compared with DOUBLE parameters and then cannot prune by row-group
  statistics, so FLOAT columns (Xenium boundary vertices and transcript
  locations) take `CAST(? AS FLOAT)` bounds (`betweenSql`, 2026-11-12).
- ExternalFileCache (checked 2026-11-12): on by default in the bundled DuckDB
  v1.5.1, and left on. Its effect in the browser is not measured; see the
  [optimization pass](phases/optimization-pass.md#closed-open-items).

## 4.4 Image Layer — DECISION: Custom JPEG-2000 Path; GPU Windowing Under A 2D Canvas

- Keep the custom JPEG-2000 tile pipeline for 16-bit Xenium morphology.
- **Viv `XRLayer` — Superseded.** The brief planned Viv for multi-channel
  blending. Phase 3 implemented compositing in the existing Canvas2D underlay
  instead: one TIFF loader and cache per channel, tinted tiles, and additive
  compositing. This avoided a renderer architecture change.
- **Windowing on the GPU (2026-12-02).** Tiles decoded with their window and
  colour baked in were decoded again for every new window or colour. The
  workers now return samples as decoded, and one WebGL2 context on an
  `OffscreenCanvas`, shared by every image canvas, windows, colours and adds
  them, then copies the result onto the canvas's 2D context. The underlay
  stays a 2D canvas, so screenshots, panels and pictures read it as before,
  and the 2D canvas still draws where WebGL2 is unavailable. Not a deck.gl
  layer: that would have changed the renderer, and each panel and picture
  would have needed a context of its own
  ([optimization pass](phases/optimization-pass/2026-12-02-tiles-decoded-once-windowed-on-the-gpu.md)).
- **JPEG XR — Dropped** by the user on 2026-06-07; revived for CZI subblocks
  on 2026-12-04 (Phase 39 M4), with the npm `jpegxr` package (jxrlib in
  WebAssembly) as it is published, the user's choice over building jxrlib
  here.
- LZW and uncompressed custom image layers decode through geotiff.js. The common
  no-predictor LZW path decodes into a preallocated buffer.

## 4.5 Rendering — DECISION: Two Canvases, Decode Off The Main Thread

deck.gl (orthographic) draws points, polygons, grids, and transcripts. A
Canvas2D underlay draws image tiles. Image decode runs in a worker pool and
returns transferables. The main thread schedules and draws. This was the single
biggest UX improvement over the POC.

Later additions:

- **Zarr decode workers (Phase 10, `92defed`).** OME-Zarr image chunks are
  decoded and converted to RGBA in a pool of up to three module workers
  (`zarrDecodePool.ts`). Each chunk is routed to one worker, which keeps it for
  all of its virtual tiles. SpatialData label chunks are traced into outlines in
  the same workers. Chunk bytes are still fetched on the main thread so store
  errors behave the same, and decoding falls back to the main thread if a worker
  fails.
- **GPU-resident overview (`bf6ebc8`).** Every overview cell is uploaded once as
  packed arrays. The GPU draws a fixed-rank sample capped by the performance
  budget (75k / 150k / 250k), hides outlined cells with a GPU filter, and
  styles the hovered cell on demand. Panning no longer filters, re-samples, or
  restyles cells on the CPU. Viewport counts come from a bucket index.
- **Instanced Visium HD bins (`bf6ebc8`).** One shared bin shape per bin size is
  uploaded once and instanced per bin, instead of re-tessellating visible
  polygons on every pan. Grids over 1M bins (2 µm) are clipped to a snapped box
  that moves every half view.
- **Tile scheduling (`bf6ebc8`).** When the view moves, morphology tiles still in
  view keep loading; only tiles that left the view are cancelled.
- **H5 file workers (2026-11-13).** A whole HDF5 file (an H5AD up to 300 MiB,
  the Xenium `cell_feature_matrix.h5` fallback, the standard Visium filtered
  matrix) is opened with h5wasm in its own worker (`h5File.worker.ts`), which
  answers reads by path. H5AD and Visium bytes are downloaded on the main
  thread, as before, and transferred; the worker reads the Xenium matrix
  itself, so it never reaches the main thread, and since 2026-11-15 reads it
  by range, so only the parts HDF5 reads are fetched. Since 2026-11-17 an
  H5AD over 64 MiB is read by range the same way, its tree walk limited to
  the groups the viewer reads. H5AD files send back their
  groups, datasets and attributes once, and the reader then reads datasets as
  before; the Xenium fallback's cell rows are read in the worker and come back
  packed in typed arrays. One worker per file, because h5wasm's heap cannot
  shrink: terminating it frees the file. An H5AD's worker ends when its
  dataset is garbage collected (`FinalizationRegistry`). Since 2026-11-15 the
  Visium HD filtered matrices and `feature_slice.h5` are read the same way,
  each kept open for the session, instead of in a worker per request through
  Emscripten's `createLazyFile`.
- **Cells overview worker (2026-11-13).** The Xenium `cells.parquet` overview
  is fetched and decoded in a worker of its own (`cellsOverview.worker.ts`).
  It reads hyparquet's column chunks instead of an object per row, and sends
  the columns back as transferred typed arrays; cell IDs and the distinct
  segmentation methods are cloned as strings. The main thread only builds the
  overview cells from the columns. Decode errors keep their name across the
  worker, so the DuckDB fallback still applies.
- **Auto-contrast worker (2026-11-13).** Auto-contrast decodes and samples
  tiles off the main thread and gets back only the sampled pixels. TIFF tile
  bytes go to a tile decode worker started for the run and ended with it or
  on abort; an OME-Zarr tile is sampled by the Zarr decode worker that holds
  its chunk, often already decoded for drawing. Samples are taken by level
  pixel index, as before, so results are unchanged. The main thread sorts at
  most 250,000 samples as a `Float64Array` (about 18 ms, against 44 ms for the
  `number[]` it used) and builds the histogram.
- **Zarr codec workers (2026-11-13).** zarrita reads made on the main thread
  (Xenium matrix and transcripts, H5AD references, SpatialData tables) run their
  decompressors (`blosc`, `zstd`, `lz4`, `gzip`, `zlib`) and string codecs
  (`vlen-utf8`, `json2`) in the Zarr decode workers. `main.tsx` points zarrita's
  codec registry at worker versions (`workerZarrCodecs.ts`) that copy each chunk
  to a worker and get the bytes back by transfer, or the strings by clone, so
  one hook covers every store (HTTP, zip, references, Icechunk) without moving
  reads or their caches into workers. zarrita still fetches chunks and assembles
  selections on the main thread; whole arrays chunked only by row are assembled
  a chunk at a time (`getWholeArray`) instead of with zarrita's row-by-row copy,
  which took 124–127 ms for the Xenium matrix's 1,414,155 × 2 cell IDs. Since
  2026-12-12 their row ranges and columns are too, and column-major chunks a
  column at a time (`getRows`): a Xenium demo tile's transcript arrays took
  about 340 ms, and take about 1 ms. A chunk
  a worker cannot decode is decoded on the main thread. Since 2026-11-17 a
  worker that fails sends every chunk there until reload, with a notice.
- **SpatialData shapes worker (2026-11-13).** Each `shapes.parquet` is decoded
  in a worker of its own (`spatialDataShapes.worker.ts`). The worker fetches a
  plain URL itself; a file inside a zipped store, or behind a custom fetcher,
  is read on the main thread and handed over slice by slice, so the zip store
  and its caches stay where they are. Shapes come back as columns
  (`SpatialDataShapes`): ids, kinds, centroids, radii, areas, bounds, and
  every ring (holes and all parts since 2026-11-30) in one `Float32Array`, all
  transferred. The main thread
  keeps no object or typed array per shape: a table row first tries the shape
  after the last one matched and builds an id `Map` only when that misses,
  coordinates are scaled to µm when used, and outlines are built only for
  cells in view. If the worker fails to start, the file is read on the main
  thread.
- **3D view (2026-11-18).** An OME-Zarr z-stack can be drawn in 3D on a
  second deck.gl canvas with an `OrbitView`, over the 2D view, only while the
  3D view is open. A custom `VolumeLayer` ray-marches one luma.gl 3D texture
  per channel in its fragment shader; Viv's volume layer was not brought
  back (see 4.4). The texture is one pyramid level read whole, so the 2D
  view's tile scheduling does not apply.

## 4.6 Data-Source Abstraction — Capability-Based

Do not assume every dataset has every modality. The interface exposes
capabilities and tags geometry. It does not hardcode a platform.

Original interface:

```ts
type Platform = 'xenium' | 'visium' | 'visium-hd'
type ElementGeometry =
  | { kind: 'polygon'; rings: number[][][] } // Xenium cells
  | { kind: 'circle'; center: [number, number]; diameter: number } // Visium spots
  | { kind: 'square'; origin: [number, number]; size: number } // Visium HD bins

interface DatasetMeta {
  platform: Platform
  units: UnitsDescriptor // µm + origin (Xenium) | px + scalefactors (Visium)
  extent: BBox
  capabilities: {
    transcripts: boolean
    cellBoundaries: boolean
    pyramidImage: boolean
    multiChannel: boolean
  }
  channels?: ChannelInfo[]
}

interface SpatialDataset {
  meta(): Promise<DatasetMeta>
  elements(bbox: BBox): Promise<ElementBatch> // geometry-tagged: cell | spot | bin
  matrix(ids: string[]): Promise<GexResult> // feature-barcode matrix
  annotations(): Promise<Annotation[]> // clusters, UMAP, custom labels
  image(): Promise<ImageSource | null> // pyramid | flat + scalefactor
  // Capability-gated. Absent on Visium.
  transcripts?(sel: Selection, scope: TranscriptScope, minQv: number): Promise<GexResult>
}

type ImageSource =
  | { kind: 'pyramid'; loader: TiffPyramidLoader }
  | { kind: 'flat'; url: string; scaleFactor: number; size: [number, number] }
```

Rules:

- The renderer picks the layer from the geometry `elements()` returns, not from
  the platform.
- The image component branches on `ImageSource.kind`.
- `transcripts` is optional. Gate transcript UI on `capabilities.transcripts`
  (amended: on the platform adapter's `transcripts`; see Capabilities below).
- `coords.ts` reads `meta().units`. No platform conditionals elsewhere.

Amendments made in later phases:

- **Generic element IDs (Phase 6).** The interface became
  `SpatialDataset<ElementId>`, with `SpatialElementId` and
  `GexResult<ElementId>`. Xenium is typed `SpatialDataset<CellId>`.
- **Affine grid instead of `square` (Phase 6).** Visium HD bins are an indexed
  affine grid (`SpatialGrid`/`SpatialGridBasis`), not per-bin polygons and not
  axis-aligned squares. Grid payloads are columnar (`GridCellBatch`: `Int32Array`
  rows and columns with one interned `gridId`). A logical `grid-cell`
  `ElementGeometry` is rebuilt only for picking, tooltips, and selection. See
  [Phase 6 product decisions](phases/06-visium-hd.md#product-decisions) for the invariants.
- **Segmentation descriptors (Phase 6).** `DatasetMeta` has optional
  segmentation descriptors: cell or nucleus, GeoJSON or TIFF, path, label, and
  annotation metadata.
- **New platforms.** `h5ad` (Phase 7), `image` (Phase 8), and `spatialdata`
  (Phase 10). The union is now `'xenium' | 'visium' | 'visium-hd' | 'h5ad' |
'spatialdata' | 'image'`; `'visium'` has no implementation.
- **SpatialData reuses AnnData (Phase 10).** `SpatialDataDataset` reads its table
  through `AnnDataH5adDataset` over a Zarr source, so H5AD and SpatialData share
  obs, var, `X`, and `obsm` handling.
- **Shared image pyramid interface (Phase 9).** TIFF and OME-Zarr loaders both
  implement `ImagePyramidLoader` (`src/data/imagePyramid.ts`); `openImagePyramid`
  picks the loader from the URL.
- **Geometric annotations (Phase 8).** GeoJSON shapes are a separate model
  (`geometricAnnotationModel.ts`), not cell-ID annotations.
- **Detection.** A dataset factory resolves a `SpatialDataset` from a URL. It
  accepts both directory roots and direct file URLs. Current order: `.h5ad` URL,
  Zarr-looking URL (SpatialData or OME-Zarr), TIFF/NDPI URL,
  `experiment.xenium`, root Zarr metadata, then Visium HD tiers. Every probe is
  a `HEAD` with a 15 s timeout, so hosts must allow `HEAD`.
- **Platform adapter (refactor).** App-level platform branching is centralized
  in `platformAdapter.ts`.
- **Naming (refactor).** The shared expression contract uses `elements`, not
  `cells`, because Visium HD bins flow through it (2026-06-28).
- **Flat images (Phase 6).** `ImageSource.kind === 'flat'` is implemented for
  Visium HD PNGs. Image dimensions are optional; the browser image's natural
  size is the fallback.
- **Xenium instances split by purpose (2026-11-14).** The other platforms load
  through one `SpatialDataset` from `cachedSpatialDataset`. Xenium's load path
  calls loaders in `src/data/` instead (`loadDatasetOverview`,
  `loadGenePanel`, `loadMorphologyImage`, …). The overview, gene panel and
  image readers do not use DuckDB. The other loaders wrap `XeniumDataset`
  methods with Range checks, aborts, timings and fallback notices. A URL has
  up to three instances, each with its own DuckDB client, created at its first
  query: `cachedXeniumDataset` (gene expression, ROI cells and gene
  statistics, annotations, warm-up), `cachedXeniumTranscriptDataset`
  (transcripts), and the factory's `cachedSpatialDataset` (cell and nucleus
  outlines). A client runs one query at a time, so one instance would queue
  outline reads behind expression reads and ROI queries behind transcript
  scans, which the separate-clients rule in 4.3 exists to prevent. Merging
  them would change nothing users see, so they stay split.
- **Xenium µm/px has two sources (2026-11-14).** The viewer takes µm/px from
  the morphology image's OME-XML `PhysicalSizeX` (default 0.2125), not from
  `meta().units`, which reads `experiment.xenium`. Nothing reads Xenium
  `meta().units`: the outline loaders call `meta()` only for the platform,
  capabilities and segmentations. On the demo dataset both give 0.2125.
  Code that starts reading Xenium `meta().units` should settle on one source
  first.
- **TIFFs without a pixel size are 1 µm per pixel (2026-12-08).** An
  OME-TIFF, plain TIFF, QPTIFF, SVS, NDPI or page pyramid that records no
  pixel size was drawn at 0.2125 µm, Xenium's, without a notice; it is now
  drawn at 1 µm with one, as ND2, CZI, LIF, PNG/JPEG, BDV and OME-Zarr images
  are. A Xenium or Atera run's images keep 0.2125 as a fallback
  (`loadMorphologyImage`), so they stay over the cells, though every run image
  checked records its own `PhysicalSizeX`. `view=` links to images without a
  pixel size moved: their micrometres were 0.2125 per pixel.
- **Capabilities are the platform adapter's (review 2026-11-28).** The rule
  above, "Gate transcript UI on `capabilities.transcripts`", was never how the
  UI gated: `appPlatformAdapterFor` decides what each platform offers
  (`AppPlatformCapabilities`), and the image's own axes (z planes, time
  points, positions, 3D) come from the opened image. Every reader wrote
  `transcripts`, `pyramidImage` and `multiChannel`, and nothing read them, so
  they were wrong in places (Xenium said one channel, Visium no image) and the
  readers no longer write them. The one flag read is `cellBoundaries`, which
  every platform's outline read checks. A feature a platform offers only for
  some of its datasets should be decided from what the dataset holds (its
  `segmentations`, a table, an image), not by adding a flag here.

## 4.7 Transcript Source

- **Original — Superseded in part:** drop `transcripts.zarr.zip` because
  `transcripts.parquet` has `cell_id` and the Zarr does not. The POC's
  `gexFromTranscriptsZarr` per-cell path stays deleted.
- **Phase 5.1:** `transcripts.zarr.zip` is the native level-of-detail source.
  Its `/grids` pyramid drives density squares, and its level-0 grid tiles drive
  exact points. `transcripts.parquet` is the source of truth for per-transcript
  `cell_id`, `overlaps_nucleus`, `nucleus_distance`, `is_gene`, FOV, QV, and
  coordinates. It is also the exact-point fallback when the Zarr is missing.
- Per-cell expression highlighting uses the cell-feature matrix, never
  `transcripts.parquet`.

## 4.8 Cell-Feature Matrix

- Prefer native CSC Zarr (`cell_features/csc/{indptr,indices,data}`, XOA 3.1
  and later).
- Support the older feature-major arrays (`cell_features/{indptr,indices,data}`)
  for selected-gene reads.
- For ROI gene statistics and selected-cell profiles on older output, fall back
  to `cell_feature_matrix.h5` through h5wasm.
- Do not look for or generate cell-major Zarr sidecars.
- **jsfive — Deferred.** Add it only if a real H5-only dataset fails in h5wasm
  but works in jsfive.

## 4.9 Cell Boundaries

- Range-read through DuckDB. Order vertices by `file_row_number`. Fetch
  vertices with at least a 150 µm margin around the viewport, and expand the
  candidate centroid window by 75 µm so partly visible edge cells are kept.
- **Original — Superseded (2026-11-29):** do not add a client-side
  simplified-boundary mode (fewer than 5 points). It would still fetch every
  vertex. Revisit only if a precomputed simplified geometry pyramid is added.
- **Simplified outlines (2026-11-29).** Every vertex is still read, but the
  cost that grows with the outlines drawn is drawing them: on the demo the
  bytes a view reads barely grow from 5,000 cells (about 19 MB of
  `cell_boundaries.parquet`) to 100,000 (about 28 MB), while each frame of a
  pan grows with the vertices. Cell and nucleus outline sets of 250,000
  vertices or more are drawn simplified while zoomed out: Douglas–Peucker on
  each ring to within half a CSS pixel at the view's half zoom level, with a
  triangle kept at least, in a worker (`outlineDetail.worker.ts`), the
  outlines drawn before staying until it answers. Simplified rings keep the
  outlines' IDs, colours and picks. Compare panels simplify at their own zoom
  and screenshots for their scale. `Simplify outlines` (Advanced and
  Settings, `simplifyOutlines=0`) draws every vertex. See
  [Outlines Simplified For The Zoom](phases/optimization-pass/2026-11-29-outlines-simplified-for-the-zoom.md).
- Do not draw centroid-generated pseudo-boundaries. The hexagon layer was
  removed.
- **Current load rule (2026-11).** Boundaries load when zoom is −0.25 or closer,
  or when fewer visible cells than `Boundary limit` are in view. The limit is
  1–250,000, defaulting to 2,500 on compact devices and 100,000 otherwise
  (1–100,000 and 50,000 until outlines were simplified, 2026-11-29: 250,000
  panned at 52 ms a frame on the demo, 100 ms with nuclei, so it is the
  ceiling, not the default). Requests are keyed by the bounding box rounded to
  50 µm. Over the limit, a pan keeps the outlines already read and requests
  none; zooming out past it clears them (2026-11-29, see
  [Phase 17](phases/17-xenium-nucleus-boundaries.md#closed-open-items)).
- **Xenium nuclei (Phase 17).** `nucleus_boundaries.parquet` is read the same
  way and under the same rule, split by `cell_id` and `label_id`. The cell
  query is skipped while `Cell boundaries` is off.
- **Separate outline requests (Phase 17 known gaps, 2026-11-17).** On every
  platform, cell and nucleus outlines are separate viewport requests with
  their own state and error. Each is drawn when it arrives, and a hidden
  layer keeps the outlines it read. A nucleus click selects its cell.
- **SpatialData outlines (Phase 10).** Label outlines are traced only for cells
  overlapping the requested area, cached per label while their chunks stay
  loaded, and simplified with Douglas–Peucker at 0.25 label pixels. Requests
  cover the viewport plus up to 25% per side, and no new request is made while
  the padded area still covers the view at a similar zoom.

## 4.10 Zarr Store Access (Phases 9–10)

- Object stores that deny listing answer `403` for missing keys. Treat `403` as
  missing for metadata keys (`.zarray`, `.zgroup`, `.zattrs`, `.zmetadata`,
  `zmetadata`, `zarr.json`) (`9c0d221`). Chunk `403`s were errors until
  2026-12-09.
- **Chunk 403s on hosts that refuse missing keys (2026-12-09, user).** The
  first chunk `403` of a store asks the host for a key that cannot exist
  (`explorer-absent-key-check/0` under the store root). When that is refused
  too, refused chunks are read as missing, the fill value, as `404`s are;
  when it answers `404`, or gives no answer, a chunk `403` stays an error.
  Every chunk read as missing is listed in Data access notes, and refused
  ones also get a notice over the view (`src/zarr/zarrMissingChunks.ts`).
  **Why:** zarr-python 3 does not write chunks that hold only the fill value
  (`write_empty_chunks=False`), so stores on buckets that deny listing failed
  to open over chunks that are legitimately absent: SE_ISS
  `mouse_pasta.sdata` on `webatlasdata1` lacked four table chunks (a
  nullable-string mask, single-category codes, `var` mask and `raw`) and
  stopped with "Store objects missing or unreadable". A refused chunk could
  still be a private object, and an interrupted upload reads as empty, so
  the app says so instead of loading quietly. `404`s get no notice over the
  view, since many sound stores lack fill-value chunks (304 of STHELAR's
  460-plex image's 1,148).
- SpatialData requires consolidated metadata (`zarr.json` v3,
  `zmetadata`/`.zmetadata` v2), because the browser cannot list prefixes. OME-Zarr
  images use it when present.
- **Stores without consolidated metadata (2026-11-14).** AnnData Zarr stores
  and the store browser ([Phase 21](phases/21-structure-browser.md)) walk
  from the root instead: children come from the host's listing where it
  answers (S3 ListObjectsV2 or an index page,
  `src/zarr/zarrFolderLister.ts`), else from the groups' encoding
  attributes. Node names are percent-encoded before zarrita resolves them.
- Non-range chunk reads go through a 256 MiB LRU per SpatialData store. Decoded
  OME-Zarr chunks share a separate 256 MiB cache.
- Absent chunks read as fill values, so an interrupted upload loads with
  empty data; since 2026-12-09 Data access notes list them. Diagnostics send a `HEAD` for each table chunk (at
  most 2,000 over HTTP, spread over the arrays, with every chunk checked
  against the folder listings of a host that lists them since 2026-12-11),
  and missing string chunks fail fast.
- **Zipped SpatialData (2026-11-13).** A `.zip` URL is read through zarrita's
  `ZipFileStore` over the cached range reader (`src/zarr/zarrZipStore.ts`).
  The central directory is read once and shared by detection, the dataset,
  and diagnostics; keys are relative to the store folder inside the zip.
  Stored entries are read by range, deflated entries whole. Only SpatialData
  is read from zips. Diagnostics check chunks against the zip directory
  instead of sending `HEAD`s, so they check every table, image, and labels
  chunk (2026-11-17). Image and labels chunks absent only from finer levels
  pass with a note: zarr-python 3 does not write chunks that hold only the
  fill value, and 304 of the 460-plex image's 1,148 are absent.

## 4.11 Units For Stores Without Declared Scale (Phase 10)

SpatialData coordinates are converted to micrometres by a factor per coordinate
system: a user override (`µm per unit`), else the declared axis unit, else an
estimate (`cell_area` against segmentation area, the Visium 100 µm spot pitch,
or Visium HD `square_NNNum` bin names). If none applies, the factor is 1 and the
scale bar, measurements, and coordinate readout say "units" instead of µm.
H5AD `obsm` values are used directly as micrometres.

## 4.12 Access Credentials In Addresses (Review 2026-11-28)

Datasets can be opened from presigned (signed) addresses. The app keeps the
credentials out of everything it writes for later or for others, and keeps
reading with them in the tab that opened them.

- **Links and history.** `formatShareableState` writes every address
  (dataset, collection, compare panels, annotations, custom images, imported
  segmentation) without its credentials (`urlWithoutCredentials`): the
  parameters that sign or authorise the request, with the signing fields
  that mean nothing alone (an expiry, a policy, an Azure SAS token's fields,
  `SIGNING_PARAMETER`), and any user name and password. Other parameters
  stay, so `?file=a.h5ad&token=…` and `?file=b.h5ad&token=…` keep apart in
  links and in the tab's remembered access; dropping the whole query had
  made them one (found in the pass's own review). An address nested in the
  query is redacted in place. Copy Link says when a link leaves them out.
- **On screen.** The activity log and load errors show addresses without
  their credentials (`textWithoutCredentials`), as the Diagnostics dump
  does. A same-origin link the app makes for itself (Open N Sections, a
  slide image's Open) shows the address without them too; Open keeps an
  opener so the new tab starts with this tab's remembered access.
- **The open tab.** `shareableUrl` remembers each signed address by the
  address the link shows, in memory and in `sessionStorage`, and
  `parseShareableState` reads it back (`accessUrl`), so a reload, Back or
  Forward in the same tab keeps reading. `sessionStorage` is per tab and
  cleared with it (a browser may restore it with a restored tab). Another
  tab, or anyone given the link, opens the address without credentials and
  sees the host's access error.
- **Persistent cache.** The IndexedDB byte-range cache keeps no ranges of an
  address with credentials (`persistsRangesOf`): the record key would hold
  them, and the bytes belong to that access. Stripping the signature from the
  key instead would serve one access's bytes to another. Those sources keep
  their readers' in-memory caches only. Cache version 4 deleted the version 3
  ranges that held credentials and kept the others.
- **Addresses with a user name or password** (`https://user:pass@host/`) are
  refused before any request: `fetch` will not send them.
- **Not covered.** The parameter list (`CREDENTIAL_PARAMETER`) cannot know
  every host's secret parameter names; a host-specific token under an
  unlisted name stays in links, and since only listed parameters are
  dropped, so does an unlisted one beside a listed one. `key` is listed (a
  Dataverse and Google API key), so a `key` that names an object is dropped
  from links and its ranges are not cached. Nested addresses are checked two levels
  deep. Chromium's own HTTP cache keeps responses by full URL as for any
  page. Credentials sent in headers are not supported.

## 4.13 Models In The Browser (Phase 45, 2026-12-12)

Segment Region runs Cellpose-SAM in the browser through `cellpose-js` on
ONNX Runtime Web's WebGPU backend, and StarDist (Phase 46) on its
WebAssembly backend.

- **Weights come from their authors, never from us.** DECISION (user,
  2026-12-12): a model's weights are fetched from their authors' repository
  at a pinned revision, checked against a SHA-256, and kept in the browser
  after a question that gives their size. No model is copied into the
  repository or hosted by us; tests use stubs, and fixtures hold data
  made by the model's library, not the model. Amended 2026-12-16 (the
  user, plan 46, D2): where the authors publish no format the browser
  runs, a third party's published conversion may be used instead, pinned
  by revision and SHA-256 and offered only once checked against the
  authors' own model, as StarDist's weights are Neurodesk's ONNX
  conversion. Still nothing is hosted by us.
- **Runtimes ship with the build.** ONNX Runtime's `.wasm` and `.mjs` files
  are bundled and served same-origin, never from a CDN, and the runtime is
  imported only when a model first runs, so the app's bundle does not grow.
- **The browser's results are checked against the reference
  implementation.** A model is offered once its masks on reference crops
  match the Python library's with the same inputs and settings, recorded
  in its phase file. A difference found that way is fixed at its cause:
  Phase 45 found the FP16 export overflowing float16 on WebGPU (plan 45,
  D16) and cellpose-js tiling without Cellpose's padding (plan 45, D3).

## Not Pursued

Recorded as such: transcript LOD options A, D, and E; centroid
pseudo-boundaries; JPEG XR; jsfive until needed; cell-major matrix sidecars;
papaparse; a QPTIFF's stripped smallest level, whose interleaved strips cost
more requests than they save in bytes, and registering a QPTIFF over Xenium,
with, for now, Xenium Explorer's alignment CSV, which needs a matched H&E
([Phase 13](phases/13-qptiff.md#known-gaps)); and, on 2026-12-13 (the user),
spatially sorted companion files for SpatialData points and shapes and
MERSCOPE transcripts and boundaries
([Phase 10](phases/10-spatialdata.md#known-gaps)), and an app-wide memory
ceiling ([optimization pass](phases/optimization-pass.md#known-gaps)).
Client-side simplified boundaries were on this list until 2026-11-29, when
outlines began to be simplified for the zoom
([decision 4.9](#49-cell-boundaries)).
