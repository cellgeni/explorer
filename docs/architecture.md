# Architecture

How a URL typed into the viewer becomes pixels on screen, and the shared
infrastructure every modality uses. Per-modality details live in
[`docs/modalities/`](./modalities/); the UI is described in the
[UI reference](./ui-reference.md).

## Overview

The viewer is a static Vite + React app with no data server. The browser
fetches dataset files directly from object storage using `HEAD` probes,
whole-file `GET`s for small files, and HTTP byte-range `GET`s for large binary
files. Parsing happens in the browser:

- `hyparquet` + `hyparquet-compressors`: Parquet reads (the Xenium overview and
  SpatialData shapes in workers; Visium HD positions and barcode mappings)
- `@duckdb/duckdb-wasm`: SQL over remote Parquet (Xenium cells, boundaries,
  transcripts; Visium HD per-cell mappings)
- `zarrita` + `@zarrita/storage`: Zarr v2/v3, zipped Zarr, kerchunk references
  (Xenium matrix and transcripts, H5AD references, SpatialData, OME-Zarr)
- `icechunk-js`: Icechunk repositories as zarrita stores (H5AD companion
  repositories; AnnData, SpatialData, OME-Zarr in Icechunk)
- `h5wasm`: HDF5 (H5AD, Xenium H5 matrix, standard Visium matrix, Visium HD
  matrices and Feature Slice)
- `geotiff`: TIFF/OME-TIFF structure and non-JPEG 2000 codecs
- `@cornerstonejs/codec-openjpeg`: JPEG 2000 tiles
- `jpegxr`: JPEG XR CZI subblocks (jxrlib in WebAssembly)
- `deck.gl`: Cells, bins, boundaries, transcripts, ROI geometry
- `zustand`: Dataset URL store

Some dependencies are patched on install by `patch-package` (`patches/`):
`hyparquet`, for the bit-packed groups Polars cuts short, and `zarrita`, which
read a store path holding `%`, `#` or `?` as an escape, a fragment or a query,
and threw on a zero-length array. `geotiff`'s block source waited a timer turn
before every read, even one its cache answered; browsers hold a timer set from
a timer for 4 ms, so a QPTIFF's 117-IFD walk sat idle for about 0.5 s. It now
waits only when the read has blocks to fetch. `cellpose-js` gains the options
and flow output Cell Segmentation needs (plan 45, D3).

## Source Layout

- `src/main.tsx`: Entry point: installs the worker Zarr codecs and the zip
  folder fetch, and renders `App` inside `AppErrorBoundary`
- `src/App.tsx`: Orchestration root: wires state, workflows, the section and
  card models, and the shell around the viewer
- `src/datasets/`: Detection (`datasetFactory.ts`), the `SpatialDataset`
  interface, and one implementation per platform
- `src/data/`: Platform-neutral readers and models: Parquet, Zarr, HDF5
  matrices, transcripts, annotations, embeddings, ROI queries, caches, range
  probes, diagnostics, shareable state
- `src/features/`: Feature modules: panels and blocks (`*.tsx`), workflow hooks
  (`use*Workflow.ts`), and pure models (`*Model.ts`)
- `src/features/app-shell/`: Dataset lifecycle, platform adapters, URL hash
  sync, viewer layer data, app dependencies
- `src/features/sections/`: Section models (`*Model.ts`) and the blocks that
  render them (`*Blocks.tsx`); see [Section Models](#section-models)
- `src/features/shell/`: The shell (15.2): top bar, tools, the shortcut table,
  layer panel, info drawer, the Embedding, Plots and Cell Query windows, link
  panel state, narrow layout
- `src/features/plots/`: The Plots panel (plan 22): what it groups, the stats
  store and its worker session, the dot plot, violin and heatmap models, their
  SVGs and the heatmap canvas, exports
- `src/features/query/`: The Cell Query panel (plan 23): the columns it offers,
  the query store and its worker session, the conditions editor, the paged
  table, `query=`
- `src/features/neighbourhood/`: Neighbourhoods (plan 33): nearest-distance and
  radius searches over cell centres or the edges of discs of their areas, the
  enrichment's exact values and shuffles, the neighbourhood worker's session
  with its shuffle workers, and the Plots panel's hook
- `src/features/cards/`: The cards (15.2-D): Selection, Cell, Transcript and
  Magic Lens, built by `useCardStackModel`
- `src/features/start/`: The start screen (15.3-A): the example gallery read
  from `examples/index.json` at runtime, recent datasets in `localStorage`, and
  the lists the dataset menu shares
- `src/features/collection/`: [Dataset collections](./dataset-collections.md)
  (`collection=`): the collection bar and its previews, and registered sections
  shown side by side in panels sharing one camera
- `src/features/region3d/`: A selection's transcripts in 3D (plan 36): their
  placement, cell colours and outline rings, the reads, and the viewer
- `src/features/segmentation/`: An image's [imported
  segmentation](./image-only-and-geojson.md#imported-segmentations)
  (`segmentation=`): reading it against the image and its state; the Cells
  group's model and state (plan 34)
- `src/features/store-structure/`: The drawer `Browse Store` and `Browse File`
  open: a Zarr store's or HDF5 file's groups, arrays or datasets and first
  values, or a Parquet file's schema and first rows
- `src/components/`: `ViewerCore` (deck.gl view and interactions),
  `MorphologyCanvas`, overlays, status panels, error boundary; interface
  primitives (buttons, fields, popover, card, drawer, sheet) in `ui/`
- `src/rendering/`: deck.gl layer factories, colour scales, styling,
  aggregation, boundary viewport rules
- `src/tiff/`, `src/codecs/`, `src/zarr/`: Image pyramid loaders and tile
  codecs; Zarr stores (HTTP, zipped, Icechunk), `Browse Store`'s readers
  (`zarrStructure.ts`, `zarrValuePreview.ts`) and lister (`zarrFolderLister.ts`)
- `src/nd2/`, `src/czi/`, `src/lif/`, `src/bdv/`, `src/raster/`: The ND2, CZI,
  LIF, BigDataViewer, and PNG and JPEG readers, each with a page under [Image
  sources](./modalities/image.md#formats); `src/hdf5/`: HDF5 read by range for
  BigDataViewer
- `src/numpy/`: NumPy `.npy` and `.npz` label masks and Cellpose's `_seg.npy`,
  read as a Zarr store for [imported
  segmentations](./image-only-and-geojson.md#imported-segmentations), and the
  `.npy` writer for Segment Region's mask
- `src/segmentation/`: Segment Region's Cellpose-SAM and StarDist (plans 45
  and 46): the models (`segmentModels.ts`) and their settings, the region
  reader, the inputs and their normalisation, Cellpose 4's mask steps in
  TypeScript, the ONNX initializer scale, StarDist's tiling and
  post-processing ported from Neurodesk's JavaScript (`stardistTiling.ts`,
  `stardistMasks.ts`, BSD-3 in `stardist.LICENSE`), the pinned-model store
  in IndexedDB (`modelStore.ts`), the match with a run's own cells
  (`src/segmentation/segmentAgreement.ts`), and the exported Python scripts
  (`segmentScript.ts` shared by `cellposeScript.ts` and `stardistScript.ts`);
  see [Segmentation](./ui-reference/layer-panel.md#segmentation)
- `src/workers/`: Worker entry points (`*.worker.ts`) with their handlers
  (`*Core.ts`) and messages, the decode pools, `runWorkerOnce`, and the H5
  range-read file; see [Workers](./architecture/workers.md)
- `src/utils/`: Small shared helpers: `abort`, `sharedLoad`, `abortable`,
  `createAsyncLimiter`, `mapWithConcurrency`, `slug`
- `src/store/`: Zustand store (dataset URL)
- `src/styles/`: CSS per UI area, imported by `src/index.css`. `tokens.css`
  defines the dark theme's colours plus the type, spacing and stacking scales;
  the other files use only those tokens
- `src/test/`: Vitest setup, the App test harness, idle section models, and
  fixture builders; fixture files and the scripts that write them in `fixtures/`
- `src/types/`: Type declarations for modules that ship none
  (`@cornerstonejs/codec-openjpeg`, `jpegxr`, hyparquet's `encoding.js`)
- `tests/config/`: Vitest tests of `vite.config.ts`
- `tests/e2e/`: Playwright tests: `@smoke` tests run offline on fixtures;
  `@live` tests load hosted datasets and every example in `examples/`;
  `@private-s3` tests read a private bucket on an S3-compatible store
  (`privateBucket.spec.ts`), and are skipped, saying why, without one

Readers in `src/datasets` import from `src/data`, so a `src/data` module they
import must not lead back to them through its own imports, types included, or
the two form an import cycle. Types both sides use live in `src/data`
(`annotation.ts`, `numericArray.ts`, and the transcript types in
`transcriptOverlay.ts` and `cellTranscripts.ts`). The loaders that open a
Xenium dataset (`datasetTranscripts.ts`, `datasetCellTranscripts.ts`,
`datasetAnnotations.ts` and `xeniumDatasetCache.ts`) are kept apart from them,
as no reader imports a loader.

Unit tests sit next to their modules as `*.test.ts(x)` and run with Vitest.
On every pull request, CI (`.github/workflows/ci.yml`) runs Prettier, ESLint
(with type information, for floating and misused promises), the typecheck,
`npm test` and the build, and in a job of their own the `@smoke` E2E tests,
which answer data requests from fixtures with `page.route` and need no
network. `npm run test:coverage` adds V8 coverage over `src/` with
minimum thresholds; CI runs it too and uploads the report, in a job that is
allowed to fail. The full Playwright suite, which adds the `@live` tests on
hosted datasets and every example in `examples/`, runs on a weekday schedule
(`.github/workflows/e2e-live.yml`). The `@private-s3` tests, which CI does not
run, need a store and its root credentials, which only seed the bucket and
mint read-only temporary credentials for the browser: for example MinIO,
started with
`MINIO_ROOT_USER=… MINIO_ROOT_PASSWORD=… minio server <dir> --address
127.0.0.1:9200`, then `E2E_S3_ROOT_USER=… E2E_S3_ROOT_PASSWORD=… npx
playwright test --grep @private-s3 --project chromium` (`E2E_S3_ENDPOINT`
names another store). They keep no trace, screenshot or video. `npm audit` runs on every pull request,
on pushes to `main` and each weekday morning (`.github/workflows/audit.yml`):
any advisory in a package the app ships fails it, and in the dev tools a
high or critical one does. It is a workflow of its own so that a newly published
advisory cannot hold up the Pages deploy, which waits for CI.

## Load Pipeline

```text
Dataset URL
  │  detectSpatialDataset          src/datasets/datasetFactory.ts
  ▼
SpatialDatasetDetection { platform, urls, probes }
  │  cachedSpatialDataset → createSpatialDataset (lazy import per platform)
  ▼
SpatialDataset implementation    src/datasets/*Dataset.ts
  │  startDatasetLoad → load<Platform>Dataset: platform-specific first paint
  ▼
React state (overview cells / grid bins, gene panel, annotation sets, image)
  │  appPlatformAdapterFor → feature gating
  │  workflow hooks (genes, transcripts, boundaries, ROI, Magic Lens, …)
  ▼
useViewerLayerData → ViewerCore (deck.gl) + MorphologyCanvas (2D canvas)
```

### 1. Detection

`detectSpatialDataset` tries platforms in this order and returns the first
match:

- 0
  - Test: URL path ends in `.json` (not `zarr.json`): read it as a [dataset
    manifest](./dataset-manifest.md); errors stop here
  - Platform: The manifest's `platform`
- 1
  - Test: URL ends in `.h5ad`, and `HEAD` succeeds
  - Platform: `h5ad`
- 1b
  - Test: URL path ends in `.icechunk`: open the repository and read its root
    group; errors stop here
  - Platform: `h5ad` (AnnData), `spatialdata`, or `image`
- 1c
  - Test: URL path ends in `.zip`, and `HEAD` succeeds: a zipped store, else a
    zipped Atera or Xenium run (`experiment.spatial`, `experiment.xenium`);
    anything else is an error
  - Platform: `spatialdata`, `h5ad` (AnnData), `image`, `atera`, or `xenium`
- 1d
  - Test: File name ends in a CosMx flat-file suffix (`_exprMat_file.csv`,
    `-polygons.csv`, … , gzip allowed): the run's count matrix and metadata
    answer `HEAD` beside it
  - Platform: `cosmx`
- 2
  - Test: URL path ends in `.zarr`, `.ome.zarr`, `/zarr.json`, `/.zattrs`, or
    names a group inside a `.zarr` store; root metadata `HEAD` succeeds
  - Platform: `spatialdata` or `h5ad` (AnnData) by root attributes, else `image`
- 3
  - Test: URL ends in `.tif`, `.tiff`, `.ome.tif(f)`, `.qptif(f)`, `.svs`,
    `.ndpi`, and `HEAD` succeeds
  - Platform: `image`
- 4a
  - Test: `GET <url>/explorer.json` returns a manifest (run alongside 4b and 4c)
  - Platform: The manifest's `platform`
- 4b
  - Test: `HEAD <url>/experiment.xenium` succeeds
  - Platform: `xenium`
- 4c
  - Test: `HEAD <url>/experiment.spatial` succeeds
  - Platform: `atera`
- 4d
  - Test: The folder's index page lists exactly one `*_exprMat_file.csv[.gz]`
    (no request without one; several runs are an error naming them)
  - Platform: `cosmx`
- 5
  - Test: `HEAD <url>/zarr.json` or `<url>/.zattrs` succeeds (run alongside
    the 8 µm positions probe of 5b)
  - Platform: `spatialdata`, `h5ad`, or `image`, as in 2
- 5b
  - Test: `HEAD <url>/binned_outputs/square_008um/spatial/tissue_positions.parquet`
    succeeds, and at least one complete `binned_outputs/square_*um` tier
  - Platform: `visium-hd`
- 6
  - Test: `spatial/tissue_positions.csv` (or `…_list.csv`),
    `spatial/scalefactors_json.json`, `filtered_feature_bc_matrix.h5`
  - Platform: `visium`
- 6b
  - Test: `cell_by_gene.csv` and `cell_metadata.csv` (probed alongside 6, with
    `cell_boundaries.parquet` and `detected_transcripts.csv`)
  - Platform: `merscope`
- 7
  - Test: At least one complete `binned_outputs/square_*um` tier (a run
    without the 8 µm positions file, or one 5b did not match)
  - Platform: `visium-hd`
- 8
  - Test: `GET <url>/obs/.zattrs` has `encoding-type: dataframe` (AnnData before
    0.8, which wrote no root metadata), unless a listing lacks `obs/`
  - Platform: `h5ad` (AnnData)
- 9
  - Test: Nothing above matched, no trailing slash, no folder listing: the
    file's first bytes are a PNG signature, a JPEG start-of-image marker or a
    TIFF header (see below)
  - Platform: `image` (`png` or `jpeg` kind by the signature; `ndpi` kind if
    the first IFD has the NDPI format tag)
- —
  - Test: Nothing matched
  - Platform: `unknown` → "Unsupported spatial dataset layout."

Step 9 is last, so no dataset above it makes the request. It reads the file
by `Range`: 12 bytes, which hold a PNG's signature or a JPEG's start-of-image
marker (`sniffRasterKind`, `src/raster/rasterUrl.ts`) or the TIFF header, then
for a TIFF 2 KiB at the first IFD's offset, which NanoZoomer writes after the first level's JPEG, so far into the
file (`sniffTiffKind`, `src/tiff/tiffSniff.ts`). A BigTIFF is taken as a TIFF
from its header alone. A host that answers 200 instead of 206 is not read on,
and an address that is none of these is reported as before, with no probe
added. A PNG or JPEG found this way is read by the raster reader whatever its
name (`raster` in `OpenImagePyramidOptions`).
An NDPI over 4 GB keeps the upper half of the offset in the next 4 header
bytes, which is tried when the 4-byte offset does not lead to an IFD. The
loader then opens the file as an NDPI, as it opens an NDPI saved under a
`.tif` name, and reads its IFDs with their 64-bit offsets
(`src/tiff/ndpiDirectory.ts`).

Every probe is sent once and gives up after 15 s without bytes, its body
included (`fetchWithRetry`, see
[HTTP Requirements In Code](#http-requirements-in-code)). A probe for a file
the link or the manifest names, or one a folder listing names, is sent a second
time after a failed fetch, about 1 s later, since a refused or dropped
connection fails the same way as a host without CORS; a timeout is not tried
again. When all of steps 4a to 4c time out, detection
stops there instead of waiting out each later step, and reports "Host not
responding". A `HEAD` that gets no response, as on a host whose CORS rules allow
only `GET`, is sent again as a one-byte Range `GET` (`fetchHead`,
`src/data/hostResponses.ts`). When that `GET` answers, the `HEAD` is sent once
more before the origin is taken to allow only `GET`, and the `GET` stands in for
`HEAD` from then on only if it tells the file's size: on a host that hides
`Content-Range` (the BioImage Archive, Zenodo) only `HEAD` does. A `HEAD`
answered with an error status, such as 405, is final: the file counts as absent
for that platform, and when nothing matches, detection reports "Request
refused".

When nothing matches, the error is named by the probes that did not rule their
file out (`classifyDatasetDetection`,
`src/datasets/datasetDetectionError.ts`). A 404, a 403 (as buckets that deny
listing send for missing files), a file the folder's index page leaves out, and
a failed fetch on a host that hides its error responses all rule a file out.
"Dataset not found" needs every probe to; otherwise a 401 is "Access denied",
5xx answers "Host server error", other answers such as 405 or 429 "Request
refused", timeouts "Host not responding", and failures without a response
"Request blocked". A probe that a private bucket answers by refusing its
credentials (`S3AccessError` with `needsCredentials`) stops detection, which
then fails with that error rather than counting the file as missing.

Before step 4, detection reads the folder's index page (`GET <url>/`, 5 s
timeout); for a dataset manifest it also reads the index page of the manifest's
root folder. When the host serves an Apache, nginx, or Python `http.server` index page
(`readFolderListing`, `src/data/folderListing.ts`), the listing is registered
for that folder, and detection probes and readers skip files it does not list.
Dotfiles (`.zattrs`, `.zchunkstore`) are still requested unless the page lists
some dotfile, because index pages usually hide them. Hosts with no index page
are probed as before. This matters on hosts such as `ftp.ebi.ac.uk` (the
BioImage Archive) that send CORS headers only on successful responses: there a
missing file fails as a network error, so the listing is the only way to know
it is missing.

Detection registers the manifest it found (or clears an earlier one) for the
entered URL in `src/data/datasetFiles.ts`. It also keeps the URL's last
detection that found a dataset, so a dataset asked for without one, such as by
a Xenium load's first boundary read or a collection preview, is opened from it
rather than probing the folder again. A cancelled detection ends as an
`AbortError` and changes neither. Readers keep receiving the entered
URL and ask for files by role with `datasetFileUrlFor(baseUrl, role)`, which
returns the manifest's location or the standard name. See
[Dataset manifest](./dataset-manifest.md#how-it-works).

A reader chosen for the address (the cog on the address field, `reader=` in a
link; `DetectSpatialDatasetOptions.reader`) replaces the table with that
platform's step alone (`detectWithReader`), and reads no manifest: a manifest
URL is refused. Folder platforms probe their files under the standard names
(`experiment.xenium`, `experiment.spatial`, steps 6, 6b or 7). `h5ad` takes a
Zarr group (`zarr.json` or `.zgroup`) as an AnnData Zarr store, else any file
that answers `HEAD`; `spatialdata` takes any Zarr group; `image` takes Zarr
metadata as OME-Zarr, else any file that answers as a TIFF. Zips and Icechunk
repositories are still routed by what they hold, and refused when that is
another platform. Without the platform's files the address is `unknown`, with
that reader's probes, and the load error adds that the reader was chosen. A
detection whose platform differs from the URL's last one drops the dataset
instances built for that URL, so the other reader's instance is not reused.

### 2. Dataset Construction

`createSpatialDataset` lazy-imports one implementation per platform so each
platform's code is a separate chunk. The load detects the dataset once:
`startDatasetLoad` passes its detection through `cachedSpatialDataset`, and
the factory uses it instead of probing again when it is of the same URL. A
call without one, or with another URL's, detects afresh, so nothing outlives
the load.

- `xenium`
  - Class: `XeniumDataset` (`src/datasets/xeniumDataset.ts`)
  - Doc: [Xenium](./modalities/xenium.md)
- `atera`
  - Class: `AteraDataset` (`src/datasets/ateraDataset.ts`)
  - Doc: [Atera](./modalities/atera.md)
- `visium`
  - Class: `AnnDataH5adDataset` from `createVisiumDataset`
    (`src/datasets/visiumDataset.ts`)
  - Doc: [Standard Visium](./modalities/visium.md)
- `visium-hd`
  - Class: `VisiumHdDataset` (`src/datasets/visiumHdDataset.ts`)
  - Doc: [Visium HD](./modalities/visium-hd.md)
- `merscope`
  - Class: `MerscopeDataset` (`src/datasets/merscopeDataset.ts`)
  - Doc: [MERSCOPE](./modalities/merscope.md)
- `cosmx`
  - Class: `CosmxDataset` (`src/datasets/cosmxDataset.ts`)
  - Doc: [CosMx](./modalities/cosmx.md)
- `h5ad`
  - Class: `AnnDataH5adDataset` (`src/datasets/h5adDataset.ts`)
  - Doc: [H5AD](./modalities/h5ad.md)
- `spatialdata`
  - Class: `SpatialDataDataset` (`src/datasets/spatialDataDataset.ts`)
  - Doc: [SpatialData](./modalities/spatialdata.md)
- `image`
  - Class: `ImageOnlyDataset` (`src/datasets/imageOnlyDataset.ts`)
  - Doc: [Image sources](./modalities/image.md)

`cachedSpatialDataset` memoizes the instance per URL and drops failed
instances so a retry starts fresh. Opening one is a shared load
([Caching](#caching)): it stops once every caller waiting on it has
cancelled. Instances are kept in a `DatasetCache`
(`src/datasets/datasetCache.ts`): the viewer retains the dataset it shows
and a collection preview the one it is reading (`retainDataset`), and of the
others the two used last are kept. Older ones are disposed (`dispose()`):
a Xenium dataset closes its DuckDB client, an H5AD its file worker, and
Visium HD, SpatialData, MERSCOPE, CosMx and Atera drop what they read (a standard
Visium dataset is an H5AD one).

Caches kept by file URL outside the dataset objects (`gex.ts`'s matrix
workers and Zarr matrices, the `feature_slice.h5` workers, transcript Zarr
metadata and the TIFF loader's open files) register with
`releaseWithDatasets` (`src/data/datasetResources.ts`). Once no viewer,
preview or dataset cache holds a URL, their entries for the files that
dataset could read are released, ending their workers, unless a dataset
still held reads them too. A dataset reads the files under its folder or its
manifest's root, the files its manifest names and the image a collection
pairs with it (`datasetReadsFile`). Files no dataset reads, such as an
imported segmentation's image, stay until their cache's own limit drops
them.

When detection finds that a URL's [manifest](./dataset-manifest.md) has
changed, the URL's instances are dropped from every cache (`dropDatasets`),
so the next load opens the dataset again; one in use is disposed once it is
released.

All implementations satisfy `SpatialDataset` (`src/datasets/spatialDataset.ts`):

- `meta()`: Platform, `UnitsDescriptor`, extent, an outlines flag, channels,
  grids, segmentations
- `elements(bbox)`: Spatial elements (polygons, circles, grid cells) in a
  bounding box
- `matrix(ids)`: All-gene expression for element IDs
- `annotations(options)`: Annotation sets
- `image()`: `pyramid` loader or `flat` image, or `null`
- `transcripts?(…)`: Optional molecule-level reads

Platforms add their own methods on top, such as `overview()`,
`genePanel()`, `geneExpression()`, and `readBinnedOverview()`.
`geneExpression()` returns a `GeneExpressionBatch`, defined beside
`SpatialDataset`. Its `population` says which of the cells read `elements`
lists: `all` of them, zeros included; only those with expression
(`expressing`, and `cellCount` says how many were read); or those with
expression plus every Nth one without (`sampled`). A z-score counts the cells a
batch leaves out as 0. `geneExpressionBatchContract.test.ts` runs each platform's
reader on one small layout and checks this.
`DatasetCell` and `DatasetTranscript`, the cell and transcript records the
readers list, are defined there too.

### 3. First Paint

`startDatasetLoad` in `useDatasetLifecycle`
(`src/features/app-shell/useDatasetLifecycle.ts`) runs detection, works out
what every platform shares (the state a link or manifest restores, the
channel defaults, the image plane), and hands the load to its platform's
step in `src/features/app-shell/datasetPlatformLoads.ts`: `loadH5adDataset`,
`loadVisiumDataset`, `loadSpatialDataDataset`, `loadAteraDataset`,
`loadMerscopeDataset`, `loadCosmxDataset`, `loadImageDataset`,
`loadVisiumHdDataset` or `loadXeniumDataset`. A `PlatformDatasetLoad` carries
the shared values and the load's own steps, such as `commit` and
`whenCommitted`. It resets all per-dataset state when the load commits:

- With no dataset ready on screen, the load commits at once, before
  detection.
- With one on screen, the open dataset stays, with its requests, until the
  new one is ready (Phase 15.1-F). State the load would set before then (the
  platform, gene panel, annotation sets, manifest defaults, fallback notices)
  is queued. At the "ready" point below it commits: the open dataset's
  `datasetAbortRef` signal is aborted, `loadRequestIdRef` moves on (so other
  workflows drop the old dataset's results), the cleared state is rendered
  once with `flushSync` (so effects keyed on the dataset's status and URL
  rerun even when the same URL reloads, as a Visium library switch does),
  and then the queue and the new data are applied together.
- A change of the view on screen (a Visium library or off-tissue spots; a
  SpatialData table, coordinate system or image; an Atera or MERSCOPE image)
  reloads its URL with the view as part of the load (`DatasetViewChange`),
  not set beforehand. The load opens that view's dataset (the `visiumView`
  and `spatialDataSelection` options of `cachedSpatialDataset`), and
  committing sets the view for the URL (`setVisiumView`,
  `setSpatialDataSelection` in `src/datasets/datasetFactory.ts`), so reads
  by URL alone go to the view on screen until then. Each Visium view is a
  dataset of its own over one read of the file (`visiumViewDataset`), so
  none changes in place. A load cancelled or failed first puts back only the
  change's control.
- If it fails first, nothing changes on screen: `pendingDatasetLoadState`
  holds the error, which the Issues card and a toast (`DatasetLoadToast`)
  show. While a load is pending it is `loading`, which the loading list
  shows and which disables `Load Dataset`.
- The loading list's `Loading dataset` shows the load's step and start
  (`DatasetLoadProgress`, set by `startDatasetLoad`): the format being
  detected, the platform being opened, then the steps the readers report
  (`LoadStepReporter` in `src/data/loadProgress.ts`), which go to the
  activity log too: the AnnData-based readers' and Visium HD's through
  `onH5adLoadProgress`, Xenium's through `loadDatasetOverview`'s
  `onProgress`. A dataset is cached with the reporter it first opened
  with, so the readers report through one function that reaches the load
  under way.
- Xenium's `cells.parquet` and a Visium HD tier's `tissue_positions.parquet`
  report the rows decoded (`readParquetColumns`' `onRowsRead`), counted as
  hyparquet hands over each column chunk. Their workers post it at most
  twice a second, and only when the whole percent changes
  (`throttleRowProgress`); the log keeps one line per read (a coalesce
  key).

| Platform    | Awaited before "ready"                                                          | Started in the background                               |
| ----------- | ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Xenium      | `loadDatasetOverview` (`cells.parquet`)                                         | Warmup, gene panel, annotation groups, morphology image |
| Visium HD   | `readBinnedOverview()` + `meta()`                                               | Gene panel, tissue image                                |
| H5AD        | `overview()`, `genePanel()`, `annotationGroups()`, `embeddingOptions()`         | —                                                       |
| Visium      | `visiumSummary()`, then the same as H5AD                                        | Tissue image                                            |
| SpatialData | Same as H5AD, plus `summary()` for the log                                      | Image                                                   |
| Atera       | Same as H5AD                                                                    | Morphology image                                        |
| MERSCOPE    | Same as H5AD (both cell tables read in a worker), then `summary()`              | `.vzg` image, one stain and plane                       |
| CosMx       | Same as H5AD (count matrix and metadata streamed in a worker), then `summary()` | —                                                       |
| Image       | `meta()`, `image()`, per-channel loaders                                        | Auto-contrast                                           |

Each load gets its own `AbortSignal`. A newer load aborts a pending one, and
a committed load's results are dropped once another commits
(`isCurrentDatasetLoad`).

### 4. Feature Gating

`appPlatformAdapterFor` (`src/features/app-shell/platformAdapter.ts`) returns
an `AppPlatformAdapter` for the loaded platform. Until a load commits it
returns the Xenium adapter; from the commit, while the load finishes, it
returns the committed platform's, so sections do not appear and then vanish.
The adapter decides:

- `capabilities`: cells (none for a plain image), the Magic Lens,
  annotations, geometric annotations, transcripts, the cell transcript z
  histogram, the transcript gene-only filter, and nucleus boundaries.
- Whether features, gene overlays, and Magic Lens can load, and whether cell
  outlines are read (only while `Cell boundaries` is on). Nucleus outlines
  are a separate request, made while `Nucleus boundaries` is on where the
  platform has them (`useViewportDataWorkflow.ts`).
- Whether an ROI can be drawn.
- Point size scaling and "cells" vs "bins" labels.

The `loadPlatform*` functions in the same file route readers by platform:
boundaries and selected-gene expression go to the dataset for every platform
but Xenium, nucleus boundaries go to the dataset's `segmentationElements` on
Xenium, Atera, Visium HD, and SpatialData, and transcript capabilities, aggregates, and
viewports go to `AteraDataset` for Atera (see
[Atera](./modalities/atera.md#transcripts)) and to the Xenium readers
otherwise.

The layer panel (`useLayerPanelModel`) shows sections from these
capabilities, and the top bar offers Magic Lens from them. Each loading task
(`createLoadingTasks`) names its `area` (a layer panel section, the info
drawer or a card), which puts the loading dot on the right section. The full matrix is in the
[UI reference](./ui-reference/platform-availability.md).

### 5. Workflows

Each feature is a hook in `src/features/<area>/use*Workflow.ts` that owns a
request lifecycle (debounce, abort, latest-request check) and calls readers in
`src/data/` or methods on the dataset. Long-running requests use
`startLatestRequest` / `invalidateLatestRequest`
(`src/features/app-shell/appRuntimeModel.ts`) so only the newest request can
update state.

Readers are injected through `src/features/app-shell/appDependencies.ts`, which
lets tests replace them.

### 6. Rendering

- `useViewerLayerData` (`src/features/app-shell/useViewerLayerData.ts`) turns
  state into layer inputs: overview points, grid cells, boundaries, transcripts,
  ROI, annotations, and image channels.
- `ViewerCore` (`src/components/ViewerCore.tsx`) owns the deck.gl
  `OrthographicView`, picking, hover tooltips, keyboard navigation, ROI
  drawing, measurement, and the Magic Lens overlay. Layer factories are in
  `src/rendering/deckLayers.ts`.
- Cell and nucleus outlines are packed into one buffer of closed rings per
  set (`createCellBoundaryLayerGeometry`, `src/rendering/cellBoundaryRenderer.ts`)
  and drawn as paths, fills and pickable hit areas that share it. A set of
  250,000 vertices or more is drawn simplified while `Simplify outlines` is
  on (`useOutlineDetail`, `src/components/useOutlineDetail.ts`): the
  `outlineDetail.worker.ts` session runs Douglas–Peucker on each ring to
  within half a CSS pixel at the view's half zoom level
  (`src/rendering/outlineDetail.ts`) and cuts the fills' triangles. The
  simplified rings keep the outlines' IDs, so colours, styles and picks are
  those of the set; the outlines drawn before stay until the worker answers,
  and each set keeps its last four levels. Compare panels do the same at
  their own zoom; screenshots simplify on the main thread for their scale.
- `MorphologyCanvas` draws image tiles on a 2D canvas underneath deck.gl.
  Its decoded tiles, their requests and a flat image live in a
  `MorphologyTileStore` (`src/rendering/morphologyTileStore.ts`): one per
  channel and plane, each a `TileCache` and a `TileRequestScheduler`. Tiles
  hold their samples as decoded; `GpuTileCompositor`
  (`src/rendering/gpuTileCompositor.ts`) windows, colours and adds them in
  one shared WebGL2 context and copies the result onto the canvas, so a new
  window or colour decodes nothing. A canvas makes its own store unless
  given one; the Cell Query pictures share one, whose schedulers keep each
  picture's wanted tiles apart, read the highest rows first, and stay under
  one limit of requests in flight
  (`TileRequestSlots`). Every `TileCache` decodes in one shared pool of up
  to four workers (`sharedTileDecodePool`), as strip bands do in theirs.
  Tiles are in the loader's own frame, and a loader's `placement`
  (`ImageFramePlacement`, `src/data/coords.ts`) is the 2D affine from that
  frame to the dataset: a signed permutation for the flips and axis swaps
  of a SpatialData image, a rotation or shear beyond them. Tiles to read are
  those whose placed bounds meet the view (`tilesForDataBbox`, which takes
  the view back through the inverse and drops the tiles in the corners of
  the resulting frame bbox). An axis-aligned placement draws each tile on a
  snapped rectangle, as an unplaced one; a rotated or sheared one draws the
  tile's frame rectangle under one canvas transform from its corner
  (`drawTurnedTile`), unsnapped, which is added per channel so abutting
  edges sum to one tile. The minimap, compare panels, Cell Query pictures,
  screenshots, `placedImageExtent` (fit and minimap extent), the pixel
  frame of QuPath annotations and Cell Query's image columns all use the
  same placement.
- `VolumeViewer` (`src/components/VolumeViewer.tsx`) draws an OME-Zarr
  z-stack in 3D over the 2D view, with a deck.gl `OrbitView` and the
  ray-marching `VolumeLayer` (`src/rendering/volumeLayer.ts`).
- `RegionTranscriptsViewer` (`src/features/region3d/`, plan 36) draws a
  selection's transcripts at their z, with their cells' outlines as rings,
  in an `OrbitView` (or an orthographic one) over the 2D view. It reads
  through `loadPlatformRegionTranscripts` and the 2D view's boundary loader,
  and packs the points as binary attributes, split into the focused cell's
  and the faint rest.
- Every `<DeckGL>` is given `Deck={ReleasingDeck}`
  (`src/components/releasingDeck.ts`). deck.gl's `finalize()` leaves the
  WebGL context live, and Chromium keeps 16 per page and drops the oldest,
  which is the 2D view's. `ReleasingDeck` loses the context and stops
  luma.gl's canvas observers once its canvas has left the page.
- Screenshots (`src/features/screenshot/`, plan 27) draw the view again off
  screen. App makes one `ScreenshotRunner`; ViewerCore connects its snapshot
  to it (the view, the frame, the image channels, a function that builds the
  layers with every loaded cell, and the overlay models), and the top bar's
  popover starts it. `drawScreenshot` draws the frame in tiles of at most
  4,096 px: the image through a `ScreenshotImageComposer`, with its own
  `TileCache`s at the level the PNG needs, then the layers through a
  `ScreenshotDeckRenderer`, a `ReleasingDeck` of its own whose canvas sits
  hidden in the page and is copied out in the same task each tile is drawn,
  then the scale bar, legend, axes and selections as one SVG. `pngChunks`
  adds the dpi and text chunks. The Deck loses its context as soon as the
  screenshot ends. Each panel beside the main view (`LinkedSections`)
  connects a snapshot of its own (`connectPanel`, `panelScreenshot.ts`)
  with where it lies on the page; `screenshotScene` lays the viewers out as
  on screen, and `drawScreenshot` draws them in turn, each with its own
  composer and a Deck made and lost before the next viewer's. The 3D views
  (`VolumeViewer`, `SectionStackViewer`, `RegionTranscriptsViewer`) connect
  theirs with `connectCover`,
  taking the main view's place or, the section stack, the whole PNG; their
  Deck draws each tile through the whole frame's camera moved onto its
  canvas (`orbitTileView`), as a perspective cannot be tiled by its target.

## Default Colours

Colours used when the data gives none. Most canvas defaults are in
`src/rendering/deckLayerColors.ts`; a few are written where they are used.

- Outline and fill of cells with no colour, default cell point fill, gene and
  transcript-density colour scales, alpha range of outlines drawn in a cell's
  colour: `src/rendering/deckLayerColors.ts`:
  `DEFAULT_CELL_BOUNDARY_LINE_COLOR`, `DEFAULT_CELL_BOUNDARY_FILL_COLOR`,
  `DEFAULT_OVERVIEW_CELL_FILL_RGB`, `GENE_EXPRESSION_COLOR_STOPS`,
  `TRANSCRIPT_DENSITY_COLOR_STOPS`, `boundaryLineColor`
- Nucleus outline and fill: `src/features/app-shell/useViewerLayerData.ts`,
  written in the nucleus `boundaryElementsToLayerData` call
- Cell point outline alpha: `src/rendering/cellPointStyle.ts`:
  `DEFAULT_OUTLINE_ALPHA`
- Annotation class palette: `src/rendering/annotationPalette.ts`:
  `ANNOTATION_DEFAULT_PALETTE`, `FALLBACK_ANNOTATION_COLOR`
- Transcript colours per gene: `src/rendering/transcriptColors.ts`:
  `TRANSCRIPT_FEATURE_PALETTE`
- Transcript point outline: `src/rendering/transcriptRenderer.ts`, written in
  `getLineColor`
- Image channel colours: `src/data/imagePyramid.ts`: `DEFAULT_CHANNEL_COLORS`,
  used by the OME-Zarr and OME-TIFF loaders. `defaultChannelColor` in
  `src/tiff/omeMetadata.ts` picks some by channel name
- Interface colours: the accent, and selections, measurements and the lens over
  the canvas: `src/styles/tokens.css`: `--accent`, `--overlay-selection`

## Section Models

The layer panel, info drawer, top bar and Embedding panel take section
models instead of separate props
([plan 15.2-A](plan/phases/15-interface-redesign.md#152-shell-re-layout)).
`App.tsx` builds seven, one hook each, in `src/features/sections/`:

- `DatasetInfoModel`
  - Hook: `useDatasetInfoModel`
  - Holds: Dataset facts, open a dataset, Share, About, platform view options
    (Visium HD, Visium, SpatialData), diagnostics
- `ImageSectionModel`
  - Hook: `useImageSectionModel`
  - Holds: Image opacity, z plane, channels, custom image layers
- `CellsSectionModel`
  - Hook: `useCellsSectionModel`
  - Holds: Cell appearance (boundaries, opacities), the gene selection, and what
    colours cells
- `TranscriptsSectionModel`
  - Hook: `useTranscriptsSectionModel`
  - Holds: Transcript display, gene filter, colours, filters, point style,
    budget, hovered and pinned transcript
- `AnnotationsSectionModel`
  - Hook: `useAnnotationsSectionModel`
  - Holds: Annotation sets and labels, metadata tracks, saved selections
    (15.4-A), GeoJSON shapes
- `ViewSettingsModel`
  - Hook: `useViewSettingsModel`
  - Holds: Hover tooltips, canvas overlays (legend, minimap, zoom buttons, scale
    bar, axes), mouse coordinate units, the measure tool
- `EmbeddingModel`
  - Hook: `useEmbeddingModel`
  - Holds: The embedding view, Load Embeddings, and the plot's selection links
    (15.2-G)

- A model holds values and intent callbacks such as `onOpacityPercentChange`.
  The hook does what the old panel wrappers did: converts percents, normalizes
  inputs, writes the debug log, and resets pending requests.
- Blocks (`*Blocks.tsx`) are small components that each take one model or
  sub-model, such as `GenePicker` (`cells.genes`) or `CustomImageLayers`
  (`image.customLayers`). The layer panel, info drawer and top bar arrange
  them.
- Typing stays local: the gene search, gene set drafts and the transcript
  feature search live in their blocks, so a keystroke does not re-render
  `App`. Saved gene sets are app state, so the link keeps them (`geneSets=`).
- Blocks make their own label IDs with `useId`.
- `src/test/sectionModels.ts` builds idle models with mock callbacks for block
  and panel tests.
- The cards (15.2-D) follow the same pattern:
  `useCardStackModel` (`src/features/cards/cardModels.ts`) builds a
  `CardStackModel` from the ROI, cell, pinned transcript and Magic Lens state.
  Each card is null while there is nothing to show, and its `onClose` clears
  that state. The selection card has three variants: cells, Visium HD bins,
  and image shapes.
- Saved selections (15.4-A): `useSelectionList`
  (`src/features/roi/useSelectionList.ts`) keeps every drawn box or lasso,
  with a name, colour and visibility, per dataset. It sits above the ROI
  workflows, which still hold one ROI: the active selection's. Drawing adds a
  selection and runs it; choosing one runs it again; closing the Selection
  card clears the ROI but keeps the selection. The list also replays a link's
  `roi=`. `onReshape` gives a selection a new outline (15.4-F): ViewerCore's
  handles (`src/components/useRoiEditing.ts`) move or resize the card's
  selection, and `Redraw` hands it the next shape drawn.

## Coordinates

`src/data/coords.ts` defines branded `Micrometers`, `ImagePixels`, and
`ScreenPixels` types and the `UnitsDescriptor`:

```ts
{ dataUnit: 'micrometer', imageUnit: 'pixel', micrometersPerPixel, origin: 'top-left', imageYAxis: 'down' }
```

Every platform converts into micrometre data coordinates with a top-left
origin:

| Platform    | Data coordinates                        | µm/px source                                                               |
| ----------- | --------------------------------------- | -------------------------------------------------------------------------- |
| Xenium      | Parquet centroids/vertices (already µm) | Morphology OME-XML `PhysicalSizeX`                                         |
| Visium      | Full-res pixels × µm/px                 | Spot-grid fit (100 µm pitch), else spot spacing or `spot_diameter_fullres` |
| Visium HD   | Full-res pixels × `microns_per_pixel`   | `scalefactors_json.json`                                                   |
| H5AD        | `obsm` values used as µm                | 1 (Visium `.h5ad` files: as Visium)                                        |
| SpatialData | Coordinate-system units used as µm      | Image affine × level-0 scale, else 1                                       |
| Image       | Pixels × µm/px                          | OME-XML / OME-Zarr scale (default 1; 0.2125 for a Xenium or Atera TIFF)    |

All screen↔data conversions go through `coords.ts`.

## HTTP Requirements In Code

- **Timeouts and retries.** Range reads go through `fetchWithRetry`
  (`src/data/fetchRetry.ts`): zip entries and zipped folders, the Zarr,
  Icechunk and H5AD reference stores, hyparquet, TIFF tags and tiles, the
  Range probe, the H5 worker's first read, and H5AD and collection files.
  - An attempt ends when it has waited 30 s for bytes, before the headers or
    while a read of the body waits, and its host has sent no bytes to any of
    the page's requests in that time. Chromium sends at most six HTTP/1.1
    requests to a host at once and queues the rest, so a request can wait
    with no bytes while the host is answering others. The page and its
    workers tell each other when a host sends bytes, at most once a second
    per host (a `BroadcastChannel`). A slow reader does not count.
  - A timeout, a failed fetch, and 408, 429 and 5xx are tried again after
    about 1 s, then 2 s, three attempts in all. A body that stops part way
    resumes from the next byte, or from the start with the bytes read
    skipped when the request was not a single range; a changed ETag or
    Last-Modified ends it instead. The last answer or error goes to the
    caller.
  - A host's retries go one at a time: each waits for the one before it to
    be answered or to fail, so a host that refuses connections or answers
    429 is asked again by one request at a time from each of the page's
    realms, not by every read that failed with it. First attempts are not
    held back.
  - Not tried again: other 4xx, the caller's abort, methods other than `GET`
    and `HEAD`, and a failed fetch on an origin that has answered but never
    with a readable error status (`hidesErrorResponses`), where it most likely
    stands for a hidden 404. That is checked again after the back-off, since
    a host first asked by several requests at once may show only then that
    it hides its errors.
  - Except for a file known to be there, whose failed fetch is a refused or
    dropped connection: one that has answered with a success status or that
    a registered folder listing names (`isKnownFile`), or one that a request
    in flight for it answers, such as the range read a loader sends alongside
    its size `HEAD`. A file the user or a manifest named (the dataset's file,
    its segmentation, a custom image layer; `isExpectedFile`) is tried again
    too. The 4,096 most recent known files are kept.
  - Each retry on the main thread is written to the activity log. A read
    whose last attempt timed out is reported as "Host not responding".
  - A read that has waited 10 s on a host that has sent nothing in that
    time says so, and again when the wait ends; so does each retry,
    including the H5 worker's (`addFetchNetworkListener`). Each realm tells
    the others on the activity channel. The loading list names the host
    (`src/data/fetchNotice.ts`): the longest-quiet host, else the last retry
    for 10 s. The app's other tabs share the channel, so only hosts the page
    has sent requests to are named. A synchronous read in the H5 worker
    cannot say it is waiting, so its stall is not named.
  - Detection probes and the examples index are sent once, with their own
    limits (15 s and 5 s); collections wait 15 s per attempt.
  - The H5 worker reads synchronously for h5wasm (`createXhrRangeRead`), and
    a synchronous request reports no progress: its timeout is 30 s plus the
    time the bytes take at 256 kB/s, and its retries follow at once.
  - Not covered: DuckDB's own reads, the transcript zip read by
    `@zarrita/storage`, the Visium HD nucleus mask read by geotiff's
    `fromUrl`, and whole-file reads such as CSV and matrix files.
- **TIFF headers and tags.** geotiff reads a TIFF's header, each IFD, and
  each tag value its IFD's read leaves out with a request of its own.
  `openRemoteTiff` (`src/tiff/remoteTiff.ts`) reads on from the header's
  read to 64 KiB, and from a later shorter read to 16 KiB, and answers reads
  inside those from memory, since tifffile and Bio-Formats write an IFD's tag
  values right after it. A read
  sent while another of the file is on its way skips the HTTP cache
  (`cache: 'no-store'`), as tile reads do, because Chromium lets one request
  at a time use a URL's cache entry. An OME-TIFF's `.zchunkstore` lookups go
  out with its header read, its SubIFDs are read with its description, and
  the other files of a multi-file OME-TIFF are opened as soon as its OME-XML
  names them (up to the four files kept open).
- **Host warming.** Over HTTP/1.1 a browser opens a connection to a host
  only when a request needs one, up to six. A TIFF's tiles are read many at
  a time once its header has been read, so the five connections they need
  would open only then, each with a TLS handshake (2–12 s at
  `ftp.ebi.ac.uk` at busy times). With a remote TIFF's first read,
  `warmHostConnections` (`src/data/hostConnections.ts`) sends five one-byte
  reads (`Range: bytes=0-0`, `no-store`, low priority) 50 ms later, so their
  handshakes run while the header's does; the delay lets the header's read,
  which goes through the HTTP cache, take an idle connection first. A host
  is warmed at most once in 10 s, a body sent whole is cancelled, and
  failures are ignored. Unit tests turn it off (`configureHostWarming`).
- **Zipped run folders.** A zip that holds an Atera or Xenium run instead
  of a Zarr store is registered as a folder (`registerZipFolder`,
  `src/data/zipFolder.ts`), and `installZipFolderFetch` (called from
  `main.tsx`) wraps the page's `fetch` so `<zip url>/<path>` is answered from
  the zip: `HEAD` from its directory, and `GET`, with or without one `Range`,
  from a `no-store` range of the zip at the entry's data offset (read once
  from its local header). Readers, probes and diagnostics then open the run as
  a folder. Other URLs pass through untouched. A cancelled read rejects with
  the abort, as a host's would: Chromium otherwise fails body reads of a
  Response built from a stream with `TypeError: Failed to fetch`. Workers
  that read dataset files are posted the registered folders
  (`connectZipFolders` where they start, `acceptZipFolders` in each) and
  wrap their own `fetch` the same way. h5wasm's synchronous range reads find
  a stored file's place from its local header (`zipFolderStoredFile`,
  `src/workers/h5RangeFile.ts`), and DuckDB is told before each query where
  each file lies in its zip (`zipFolderStoredRange`), which its worker's
  request adapter (`src/workers/duckdbHttp.worker.ts`) reads as the file's
  ranges.
- **Range probe.** `assertHttpRangeSupport` (`src/data/rangeSupport.ts`) sends
  `GET` with `Range: bytes=0-0` before large reads and requires `206`.
  `Content-Range` is not required, because hosts that leave it out of
  `Access-Control-Expose-Headers` hide it from the browser; readers take file
  sizes from `Content-Length`. Results are cached per URL. Failures produce
  "cannot be range-read" errors with the URL. A `404` or `403` is reported as
  a missing or unreadable file ("File not found or not readable"), a `5xx` as
  a server error ("Host server error"), a `401` as "Access denied", a `429` as
  "Too many requests", and any other error status by its number, not as
  blocked Range requests. Only a success other than `206` means the host
  ignores Range. The error model (`src/features/errors/loadErrorModel.ts`)
  reads the status the same way from a TIFF tile read, from hyparquet's and
  the byte-range cache's wording ("fetch failed 429") and from a zip read's,
  and reports a zip or HDF5 read answered with the whole file as ignored
  Range.
- **Missing files on hosts that hide errors.** A file the registered folder
  listing does not include fails the Range probe without a request
  (`FileNotListedError`, "File not found"). Without a listing, a request that
  fails with no response on an origin that has answered other requests, but
  never with a readable error status, for a file not known to be there (above),
  is reported as `LikelyMissingFileError`
  ("File most likely missing", `src/data/hostResponses.ts`) by the Range probe
  and the morphology image loader, instead of as blocked Range requests or a
  network failure.
- **403 as missing.** Object stores that return `403` for missing keys are
  handled for Zarr metadata keys (`createZarrFetchStore`,
  `src/zarr/zarrStores.ts`), the Icechunk `repo` file, refs and transaction
  logs (`src/zarr/icechunkStore.ts`), and `.zchunkstore` sidecars. A Zarr
  chunk `403` is read as missing (the fill value) only when the host also
  refuses `explorer-absent-key-check/0` under the store root, which the store
  asks once, at its first chunk `403`; otherwise it is an error. Other `403`s
  are errors, as is a `404` for an Icechunk snapshot, manifest or chunk, which
  icechunk-js would otherwise read as the fill value.
- **Chunks read as missing.** `createZarrFetchStore` records every chunk it
  answers as missing (a `404`, or a `403` read as missing) in
  `src/zarr/zarrMissingChunks.ts`, a list for the page that the next dataset
  load clears (`handleBeforeDatasetLoad`). Data access notes read it, and the
  view shows a notice while refused chunks are in it. Listeners hear of new
  chunks at most every 250 ms, and the notes subscribe themselves, so tiles
  found missing while panning do not render the whole app.
- **Plain-http data from an HTTPS page.** A read that gets no response
  (detection's "Request blocked", a network error, or a Range probe without a
  response) from an HTTPS page to an `http://` address gets advice for that
  case instead of the CORS advice (`src/features/errors/insecureRequest.ts`).
  The advice depends on whether the address is on this computer, on the local
  network, or elsewhere. See
  [Serve data from your computer](./host-your-own-data.md#serve-data-from-your-computer).
- **DuckDB extensions.** DuckDB-WASM downloads its extensions from
  `extensions.duckdb.org` (`src/data/duckdb.ts`): `httpfs` and `parquet` when
  a client starts, and `spatial` on the first polygon query (a lasso's
  transcript export; a Xenium lasso's cells come from the overview since
  2026-12-02). They are not in `package-lock.json`; the URL carries DuckDB's
  version, and unsigned extensions are refused. A `parquet` or `spatial` load
  that fails throws `DuckDbExtensionLoadError` ("DuckDB extension did not
  load"), and the next polygon query loads `spatial` again. Without `httpfs`, reads go through DuckDB-WASM's
  own HTTP file system, which is slower, and a console warning says so.

See [S3/CORS hosting playbook](./s3-cors-playbook.md) for server setup.

## Caching

- IndexedDB byte-range cache `cellgeni-byte-range-cache`
  - Scope: Parquet footers (`parquet-footer`), zipped Zarr store ranges
    (`zarr-zip`), OME-Zarr shard ranges (`zarr-range`), TIFF tiles
    (`tiff-tile`); persists across reloads
  - Limits: 256 MiB, 20,000 entries, 8 MiB per entry, LRU
  - File: `src/data/persistentByteRangeCache.ts`
- IndexedDB cell measurements `cellgeni-cell-measurements`
  - Scope: One channel's means under a segmentation's cells (plan 34), by image
    and segmentation URL and file version, level and cell count; persists across
    reloads
  - Limits: 512 MiB, LRU; not for signed URLs, picked folders or hosts without a
    file version
  - File: `src/data/cellMeasurementCache.ts`
- IndexedDB transcript scans `cellgeni-transcript-scans`
  - Scope: What Atera's `Read All Genes` read for a selection (plan 36): the
    runs done and the selection's rows, packed (`packedArrays.ts`), by the
    zip's URL and version and the selection; written each time a scan
    stops, taken up when the same selection's scan is planned the same way;
    persists across reloads
  - Limits: 256 MiB, 64 MiB per scan, LRU; not for signed URLs or hosts
    without a file version
  - File: `src/data/transcriptScanCache.ts`
- Dataset instances
  - Scope: Per URL
  - Limits: Retained while in use, else last 2 (1 for the Xenium side
    instances); dropped on failure or a changed manifest
  - File: `datasetCache.ts`, `datasetFactory.ts`, `xeniumDatasetCache.ts`
- Dataset manifests
  - Scope: Per entered URL
  - Limits: Replaced by each detection of that URL
  - File: `src/data/datasetFiles.ts`
- Range-probe results
  - Scope: Per URL + label
  - Limits: Dropped on failure
  - File: `rangeSupport.ts`
- Folder listings
  - Scope: Per folder URL
  - Limits: Replaced by each detection of that folder
  - File: `src/data/folderListing.ts`
- Zarr matrix metadata and cell ID indices
  - Scope: Per matrix URL
  - Limits: Cleared when a new Xenium dataset warms up, or released with their
    dataset
  - File: `src/data/gex.ts`
- H5 range-read files
  - Scope: Per file URL, open in an H5 file worker: the Xenium H5 fallback,
    Visium HD matrices, `feature_slice.h5`, H5AD over 64 MiB
  - Limits: 128 MiB of blocks each; dropped on failure; closed with their
    dataset
  - File: `gex.ts`, `visiumFeatureSlice.ts`, `h5adDataset.ts`
- SpatialData chunk cache
  - Scope: Per store
  - Limits: 256 MiB LRU
  - File: `src/zarr/zarrStores.ts`
- Decoded tile samples
  - Scope: Per image channel
  - Limits: Performance budget, least recently used first; a tile still being
    read is not evicted, so the cache holds as many more as are in flight
  - File: `src/tiff/tileCache.ts`
- Image tile textures
  - Scope: One shared WebGL2 context
  - Limits: 512 MiB, least recently drawn first; freed with their tiles
  - File: `src/rendering/gpuTileCompositor.ts`
- Visium HD overviews, segmentations
  - Scope: Per dataset
  - Limits: Dropped when the dataset is disposed
  - File: `visiumHdDatasetReaders.ts`

The byte-range cache (database version 3) keeps each range's bytes, each
range's size and last access, and the cache's totals in three object stores. A
write stores the range and updates the totals in one transaction. Over a limit,
the same transaction walks the access-time index from the oldest range and
deletes ranges until the totals fit, so eviction never reads cached bytes. A
read updates only the range's access time. Upgrading from an older version
drops the cached ranges: version 1 kept sizes next to the bytes, and version 2
keyed ranges without the file's version. While a tab of an older build holds
the database open, the upgrade waits and the new tab reads without the cache;
each connection closes when a newer version opens elsewhere.

A range's key is its namespace, URL, byte range and the file's version
(`byteRangeFileVersion`): the file's size and its ETag, or its Last-Modified
date when it has no ETag (`responseValidator`). A file replaced at the same
URL therefore misses the ranges cached from the old one. Readers take the
version from a response they already make, never a request of their own: the
zip's `HEAD` (`src/zarr/cachedZipStore.ts`), the `HEAD` zarrita sends for a
shard's size before it reads the shard's index (`src/zarr/zarrRangeCache.ts`),
the TIFF header read (`src/tiff/remoteTiff.ts`), and hyparquet's `HEAD` for
Parquet footers (`fetchKeepingValidator`). Last-Modified is always readable cross-origin, but
ETag only when the server exposes it. With neither, the key has only the size,
so a replacement of the same size can still be served the old bytes; a TIFF
whose host also hides `Content-Range` is cached by URL alone. A file the page
has already opened, such as a zip store or a TIFF, keeps the version it was
opened with until the page reloads.

A range is stored only when its body is as long as asked for, or reaches the
end of a file of known size (`fetchByteRangeWithCache`). A shorter body, from
a host, proxy or Chromium's cache cutting a response short, fails the read
with "… returned n bytes for bytes a-b (m expected)", rather than being served
to every later load of the file. A short range cached before this check
(2026-11) is read again. Parquet footer ranges are fetched with
`cache: 'no-store'` (`cacheFooterByteRanges` with a `fetcher`), as zip and
TIFF ranges already were: the warm-up and the reader ask for the same footer
at once, and Chromium can cut short one of two identical Range requests.
The Parquet readers' other Range reads skip the cache too
(`rangeReadsWithoutHttpCache`, `src/data/rangeFetch.ts`): a reader asks for
a file's column chunks together, and Chromium let them out one at a time,
each when the one before had its headers. Their `HEAD` keeps the cache,
which answers it from the Range probe's response.

A load that several callers wait on (range probes, opening an H5 matrix or
Visium HD's `feature_slice.h5` in its worker, Visium HD barcode mappings) is a
`sharedLoad` (`src/utils/sharedLoad.ts`). It runs under its own signal,
aborted only when every caller waiting on it has aborted, and each caller
stops waiting at its own signal. Before 15.5-E the first caller's signal ran
the load, so its cancel failed the others with an `AbortError` they took for
their own, and their cards stayed on "Loading".

A dataset's first read is one too: an AnnData table's arrays, the MERSCOPE
and Atera overviews built from their tables, and each Visium HD bin size's
overview (`sharedLoadSlot` keeps one load). A dataset load passes its signal
to `getSpatialDataset` and to each read it makes before the dataset is
ready, so Cancel, or a load that replaces it, stops them unless another part
of the viewer still waits. The signal reaches the requests:

- an H5AD's H5 file worker is ended, since its reads block;
- an AnnData Zarr store or an H5AD reference sends each request with it
  (`fetcherWithSignal`);
- a table whose store other reads share, as in SpatialData, Atera and
  Icechunk, reads each key with it (`storeWithSignal`).

A finished read's signal is never aborted, so the stores and workers it
opened serve later reads unchanged. Xenium's readers had the load's signal
already, but not the zip directories of its matrix and analysis stores,
which zarrita's `ZipFileStore` reads without one.

## Workers

Decoding and bulk parsing run in Web Workers. Each worker, what creates it and
what it does, and the decode pools' sizes, scheduling and failure rules are on a
page of their own: [Workers](./architecture/workers.md).

## Performance Budget

`detectPerformanceBudget` (`src/data/performanceBudget.ts`) picks a profile
from `navigator.hardwareConcurrency` and `navigator.deviceMemory`:

| Profile    | When                  | Overview cells | Boundary limit | Tile requests | Tile cache | Telemetry events |
| ---------- | --------------------- | -------------- | -------------- | ------------- | ---------- | ---------------- |
| `compact`  | ≤ 4 cores or ≤ 4 GB   | 75,000         | 2,500          | 2             | 72         | 80               |
| `balanced` | Otherwise             | 150,000        | 100,000        | 4             | 120        | 120              |
| `expanded` | ≥ 8 cores and ≥ 12 GB | 250,000        | 100,000        | 6             | 180        | 160              |

Diagnostics in the info drawer shows the active profile with debug info on.

## Errors, Notices, Diagnostics, Telemetry

- **Structured errors.** `createStructuredLoadError`
  (`src/features/errors/loadErrorModel.ts`) classifies failures (range
  blocked, CORS, HTTP status, unsupported layout, …) for the info drawer's
  load issues, ⓘ's issue badge and viewport messages. Its message is the
  error's own, without credentials in an address, DuckDB's generic "Invalid
  Error:" or the query lines DuckDB appends ("LINE 13: FROM read_parquet(
  ? ) AS b"; `withoutQueryText`).
- **App updated.** A deploy replaces the hashed assets, so a tab opened before
  it asks for chunks that are gone. The browsers' messages for a dynamic
  import that fails (Chromium "Failed to fetch dynamically imported module",
  Firefox "error loading dynamically imported module", Safari "Importing a
  module script failed.") and Vite's `vite:preloadError`, named by a listener
  installed at startup, are classified as `app-updated` before the network
  advice: "The app was updated. Reload the page.", with a `Reload` button in
  the Issues card, the load toast, the start screen and the error boundary
  (`src/features/errors/staleChunk.ts`). Nothing reloads by itself.
- **Workers that do not start.** A worker whose script is gone after a deploy,
  or that the page is not allowed to run, reports an error event with no
  message. The tile decode pool, the H5 file worker and one-shot workers
  (`runWorkerOnce`, such as the cells overview) turn it into a
  `WorkerStartError` (`src/workers/workerStartError.ts`), classified as
  `app-updated` too: "A background worker did not start", with the same
  `Reload` button, since every new worker would fail the same way. A worker
  that threw reports its own message.
- **Fallback notices.** `notifyFallback` (`src/data/fallbackNotice.ts`) reports
  when a slower or partial path is used (for example the H5 matrix or
  cell-summary transcript density). Shown under "Data access notes" in the
  info drawer's Diagnostics, with the memory table below.
- **Diagnostics.** `runDatasetDiagnostics` (`src/data/datasetDiagnostics.ts`)
  checks the files each platform needs. `Download diagnostics` writes a JSON
  dump built by `src/features/diagnostics/diagnosticsDump.ts`.
- **Memory.** Each cache and worker pool registers a reporter
  (`registerMemoryReporter`, `src/data/memoryTelemetry.ts`) that gives its
  items, workers and bytes: image tiles, Zarr chunks, inflated zip entries,
  H5 files, DuckDB clients, the decode pools, Cell Query, Plots, short-lived
  workers and the dataset instances. Data access notes reads them while it
  is open, every 5 s, and shows a table with the page's JavaScript heap. A
  worker answers for its own memory, and one busy with a long read is left
  out after 2 s: an H5 file's worker counts h5wasm's WebAssembly memory and
  the blocks and arrays it keeps, and DuckDB the memory of its buffer
  manager (`duckdb_memory()`). Decode pools and dataset objects report no
  bytes.
- **Telemetry.** `telemetryEvent` (`src/data/telemetry.ts`) records events in
  memory only; they appear in the diagnostics dump and are never sent anywhere.
  Past the profile's event limit the oldest go first, but the latest of each
  name stays, so tile evictions while panning cannot push out the dataset
  load and diagnostics events. `Diagnose Dataset` sends its own Range probes
  rather than reusing the session's, so a second run sees the host as it is.

## Shareable State

`src/data/shareableState.ts` serializes the dataset URL, view, selected genes,
ROI, and most control values into the URL hash;
`useShareableUrlHash` (`src/features/app-shell/useShareableUrlHash.ts`) keeps
it in sync. The field list is in the
[UI reference](./ui-reference/shareable-url.md).

## Build

- `vite.config.ts` splits vendor chunks (`react-vendor`, `deck-vendor`,
  `duckdb-vendor`, `spatial-io-vendor`, `codec-vendor`); h5wasm, whose
  WASM is inlined, stays out of them in a chunk of its own that loads on
  first import, so the start screen does not preload it. The app's own
  modules that the entry imports statically go in one `app` chunk, so the
  start screen fetches 6 files of JavaScript rather than one for each module
  that a lazily loaded part shares. Cell Query, Plots, the Browse drawer and
  the Screenshot form load the first time they are shown (`LazyPanel`,
  `src/components/LazyPanel.tsx`), which says so while they load and, if
  their chunk is gone after a deploy, that the app was updated, with Reload;
  `tests/config/lazyPanels.test.ts` keeps them out of the entry's static
  imports. The config also
  serves `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` in dev and preview. The app does not
  depend on cross-origin isolation: nothing uses `SharedArrayBuffer`, and
  DuckDB-WASM uses its non-threaded bundles. See
  [Deploy to S3](./deploy-to-s3.md#recommended-shape) for production headers.
- `npm run build` runs `tsc -b` then `vite build` into `dist/`. See
  [Deploy to S3](./deploy-to-s3.md).
