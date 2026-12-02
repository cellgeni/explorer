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

| Library                               | Used for                                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `hyparquet` + `hyparquet-compressors` | Parquet reads (the Xenium overview and SpatialData shapes in workers; Visium HD positions and barcode mappings)      |
| `@duckdb/duckdb-wasm`                 | SQL over remote Parquet (Xenium cells, boundaries, transcripts; Visium HD per-cell mappings)                         |
| `zarrita` + `@zarrita/storage`        | Zarr v2/v3, zipped Zarr, kerchunk references (Xenium matrix and transcripts, H5AD references, SpatialData, OME-Zarr) |
| `icechunk-js`                         | Icechunk repositories as zarrita stores (H5AD companion repositories; AnnData, SpatialData, OME-Zarr in Icechunk)    |
| `h5wasm`                              | HDF5 (H5AD, Xenium H5 matrix, standard Visium matrix, Visium HD matrices and Feature Slice)                          |
| `geotiff`                             | TIFF/OME-TIFF structure and non-JPEG 2000 codecs                                                                     |
| `@cornerstonejs/codec-openjpeg`       | JPEG 2000 tiles                                                                                                      |
| `deck.gl`                             | Cells, bins, boundaries, transcripts, ROI geometry                                                                   |
| `zustand`                             | Dataset URL store                                                                                                    |

Some dependencies are patched on install by `patch-package` (`patches/`):
`hyparquet`, for the bit-packed groups Polars cuts short, and
`hyparquet-compressors`, whose LZ4 decoder misread matches of 15 bytes and of
19 or more, and so could return wrong bytes without an error.

## Source Layout

| Directory                               | Contents                                                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.tsx`                          | Entry point: installs the worker Zarr codecs and the zip folder fetch, and renders `App` inside `AppErrorBoundary`                                                                                |
| `src/App.tsx`                           | Orchestration root: wires state, workflows, the section and card models, and the shell around the viewer                                                                                          |
| `src/datasets/`                         | Detection (`datasetFactory.ts`), the `SpatialDataset` interface, and one implementation per platform                                                                                              |
| `src/data/`                             | Platform-neutral readers and models: Parquet, Zarr, HDF5 matrices, transcripts, annotations, embeddings, ROI queries, caches, range probes, diagnostics, shareable state                          |
| `src/features/`                         | Feature modules: panels and blocks (`*.tsx`), workflow hooks (`use*Workflow.ts`), and pure models (`*Model.ts`)                                                                                   |
| `src/features/app-shell/`               | Dataset lifecycle, platform adapters, URL hash sync, viewer layer data, app dependencies                                                                                                          |
| `src/features/sections/`                | Section models (`*Model.ts`) and the blocks that render them (`*Blocks.tsx`); see [Section Models](#section-models)                                                                               |
| `src/features/shell/`                   | The shell (15.2): top bar, tools, the shortcut table, layer panel, info drawer, the Embedding, Plots and Cell Query windows, link panel state, narrow layout                                      |
| `src/features/plots/`                   | The Plots panel (plan 22): what it groups, the stats store and its worker session, the dot plot, violin and heatmap models, their SVGs and the heatmap canvas, exports                            |
| `src/features/query/`                   | The Cell Query panel (plan 23): the columns it offers, the query store and its worker session, the conditions editor, the paged table, `query=`                                                   |
| `src/features/neighbourhood/`           | Neighbourhoods (plan 33): nearest-distance and radius searches over cell centres, the enrichment shuffles, the neighbourhood worker's session and the Plots panel's hook                          |
| `src/features/cards/`                   | The cards (15.2-D): Selection, Cell, Transcript and Magic Lens, built by `useCardStackModel`                                                                                                      |
| `src/features/start/`                   | The start screen (15.3-A): the example gallery read from `examples/index.json` at runtime, recent datasets in `localStorage`, and the lists the dataset menu shares                               |
| `src/features/collection/`              | [Dataset collections](./dataset-collections.md) (`collection=`): the collection bar and its previews, and registered sections shown side by side in panels sharing one camera                     |
| `src/features/region3d/`                | A selection's transcripts in 3D (plan 36): their placement, cell colours and outline rings, the reads, and the viewer                                                                             |
| `src/features/segmentation/`            | An image's [imported segmentation](./image-only-and-geojson.md#imported-segmentations) (`segmentation=`): reading it against the image and its state; the Cells group's model and state (plan 34) |
| `src/features/store-structure/`         | The drawer `Browse Store` and `Browse File` open: a Zarr store's or HDF5 file's groups, arrays or datasets and first values, or a Parquet file's schema and first rows                            |
| `src/components/`                       | `ViewerCore` (deck.gl view and interactions), `MorphologyCanvas`, overlays, status panels, error boundary; interface primitives (buttons, fields, popover, card, drawer, sheet) in `ui/`          |
| `src/rendering/`                        | deck.gl layer factories, colour scales, styling, aggregation, boundary viewport rules                                                                                                             |
| `src/tiff/`, `src/codecs/`, `src/zarr/` | Image pyramid loaders and tile codecs; Zarr stores (HTTP, zipped, Icechunk), `Browse Store`'s readers (`zarrStructure.ts`, `zarrValuePreview.ts`) and lister (`zarrFolderLister.ts`)              |
| `src/workers/`                          | Worker entry points (`*.worker.ts`) with their handlers (`*Core.ts`) and messages, the decode pools, `runWorkerOnce`, and the H5 range-read file; see [Workers](#workers)                         |
| `src/utils/`                            | Small shared helpers: `abort`, `sharedLoad`, `abortable`, `createAsyncLimiter`, `mapWithConcurrency`, `slug`                                                                                      |
| `src/store/`                            | Zustand store (dataset URL)                                                                                                                                                                       |
| `src/styles/`                           | CSS per UI area, imported by `src/index.css`. `tokens.css` defines the dark theme's colours plus the type, spacing and stacking scales; the other files use only those tokens                     |
| `src/test/`                             | Vitest setup, the App test harness, idle section models, and fixture builders; fixture files and the scripts that write them in `fixtures/`                                                       |
| `src/types/`                            | Type declarations for modules that ship none (`@cornerstonejs/codec-openjpeg`, hyparquet's `encoding.js`)                                                                                         |
| `tests/config/`                         | Vitest tests of `vite.config.ts`                                                                                                                                                                  |
| `tests/e2e/`                            | Playwright tests: `@smoke` tests run offline on fixtures; `@live` tests load hosted datasets and every example in `examples/`                                                                     |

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
(`.github/workflows/e2e-live.yml`). `npm audit` runs on every pull request,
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
  │  useDatasetLifecycle: platform-specific first paint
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

| Order | Test                                                                                                                                                             | Platform                                                           |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 0     | URL path ends in `.json` (not `zarr.json`): read it as a [dataset manifest](./dataset-manifest.md); errors stop here                                             | The manifest's `platform`                                          |
| 1     | URL ends in `.h5ad`, and `HEAD` succeeds                                                                                                                         | `h5ad`                                                             |
| 1b    | URL path ends in `.icechunk`: open the repository and read its root group; errors stop here                                                                      | `h5ad` (AnnData), `spatialdata`, or `image`                        |
| 1c    | URL path ends in `.zip`, and `HEAD` succeeds: a zipped store, else a zipped Atera run (`experiment.spatial`); anything else is an error                          | `spatialdata`, `h5ad` (AnnData), `image`, or `atera`               |
| 1d    | File name ends in a CosMx flat-file suffix (`_exprMat_file.csv`, `-polygons.csv`, … , gzip allowed): the run's count matrix and metadata answer `HEAD` beside it | `cosmx`                                                            |
| 2     | URL path ends in `.zarr`, `.ome.zarr`, `/zarr.json`, `/.zattrs`, or names a group inside a `.zarr` store; root metadata `HEAD` succeeds                          | `spatialdata` or `h5ad` (AnnData) by root attributes, else `image` |
| 3     | URL ends in `.tif`, `.tiff`, `.ome.tif(f)`, `.qptif(f)`, `.svs`, `.ndpi`, and `HEAD` succeeds                                                                    | `image`                                                            |
| 4a    | `GET <url>/explorer.json` returns a manifest (run alongside 4b and 4c)                                                                                           | The manifest's `platform`                                          |
| 4b    | `HEAD <url>/experiment.xenium` succeeds                                                                                                                          | `xenium`                                                           |
| 4c    | `HEAD <url>/experiment.spatial` succeeds                                                                                                                         | `atera`                                                            |
| 4d    | The folder's index page lists exactly one `*_exprMat_file.csv[.gz]` (no request without one; several runs are an error naming them)                              | `cosmx`                                                            |
| 5     | `HEAD <url>/zarr.json` or `<url>/.zattrs` succeeds                                                                                                               | `spatialdata`, `h5ad`, or `image`, as in 2                         |
| 6     | `spatial/tissue_positions.csv` (or `…_list.csv`), `spatial/scalefactors_json.json`, `filtered_feature_bc_matrix.h5`                                              | `visium`                                                           |
| 6b    | `cell_by_gene.csv` and `cell_metadata.csv` (probed alongside 6, with `cell_boundaries.parquet`)                                                                  | `merscope`                                                         |
| 7     | At least one complete `binned_outputs/square_*um` tier                                                                                                           | `visium-hd`                                                        |
| 8     | `GET <url>/obs/.zattrs` has `encoding-type: dataframe` (AnnData before 0.8, which wrote no root metadata), unless a listing lacks `obs/`                         | `h5ad` (AnnData)                                                   |
| 9     | Nothing above matched, no trailing slash, no folder listing: the file's first bytes are a TIFF header (see below)                                                | `image` (`ndpi` kind if the first IFD has the NDPI format tag)     |
| —     | Nothing matched                                                                                                                                                  | `unknown` → "Unsupported spatial dataset layout."                  |

Step 9 is last, so no dataset above it makes the request. It reads the file
by `Range`: 12 bytes for the TIFF header, then 2 KiB at the first IFD's
offset, which NanoZoomer writes after the first level's JPEG, so far into the
file (`sniffTiffKind`, `src/tiff/tiffSniff.ts`). A BigTIFF is taken as a TIFF
from its header alone. A host that answers 200 instead of 206 is not read on,
and an address that is not a TIFF is reported as before, with no probe added.
An NDPI over 4 GB keeps the upper half of the offset in the next 4 header
bytes, which is tried when the 4-byte offset does not lead to an IFD. The
loader then opens the file by its format tag, as it opens an NDPI saved under
a `.tif` name.

Every probe is sent once and gives up after 15 s without bytes, its body
included (`fetchWithRetry`, see
[HTTP Requirements In Code](#http-requirements-in-code)). When all of steps 4a
to 4c time out, detection
stops there instead of waiting out each later step, and reports "Host not
responding". A `HEAD` that gets no response, as on a host whose CORS rules allow
only `GET`, is sent again as a one-byte Range `GET` (`fetchHead`,
`src/data/hostResponses.ts`). A `HEAD` answered with an error status, such as
405, is final: the file counts as absent for that platform, and when nothing
matches, detection reports "Request refused".

When nothing matches, the error is named by the probes that did not rule their
file out (`classifyDatasetDetection`,
`src/datasets/datasetDetectionError.ts`). A 404, a 403 (as buckets that deny
listing send for missing files), a file the folder's index page leaves out, and
a failed fetch on a host that hides its error responses all rule a file out.
"Dataset not found" needs every probe to; otherwise a 401 is "Access denied",
5xx answers "Host server error", other answers such as 405 or 429 "Request
refused", timeouts "Host not responding", and failures without a response
"Request blocked".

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
`useDatasetLifecycle` passes its detection through `cachedSpatialDataset`, and
the factory uses it instead of probing again when it is of the same URL. A
call without one, or with another URL's, detects afresh, so nothing outlives
the load.

| Platform      | Class                                                                             | Doc                                        |
| ------------- | --------------------------------------------------------------------------------- | ------------------------------------------ |
| `xenium`      | `XeniumDataset` (`src/datasets/xeniumDataset.ts`)                                 | [Xenium](./modalities/xenium.md)           |
| `atera`       | `AteraDataset` (`src/datasets/ateraDataset.ts`)                                   | [Atera](./modalities/atera.md)             |
| `visium`      | `AnnDataH5adDataset` from `createVisiumDataset` (`src/datasets/visiumDataset.ts`) | [Standard Visium](./modalities/visium.md)  |
| `visium-hd`   | `VisiumHdDataset` (`src/datasets/visiumHdDataset.ts`)                             | [Visium HD](./modalities/visium-hd.md)     |
| `merscope`    | `MerscopeDataset` (`src/datasets/merscopeDataset.ts`)                             | [MERSCOPE](./modalities/merscope.md)       |
| `cosmx`       | `CosmxDataset` (`src/datasets/cosmxDataset.ts`)                                   | [CosMx](./modalities/cosmx.md)             |
| `h5ad`        | `AnnDataH5adDataset` (`src/datasets/h5adDataset.ts`)                              | [H5AD](./modalities/h5ad.md)               |
| `spatialdata` | `SpatialDataDataset` (`src/datasets/spatialDataDataset.ts`)                       | [SpatialData](./modalities/spatialdata.md) |
| `image`       | `ImageOnlyDataset` (`src/datasets/imageOnlyDataset.ts`)                           | [Image sources](./modalities/image.md)     |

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

| Method                 | Purpose                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `meta()`               | Platform, `UnitsDescriptor`, extent, an outlines flag, channels, grids, segmentations |
| `elements(bbox)`       | Spatial elements (polygons, circles, grid cells) in a bounding box                    |
| `matrix(ids)`          | All-gene expression for element IDs                                                   |
| `annotations(options)` | Annotation sets                                                                       |
| `image()`              | `pyramid` loader or `flat` image, or `null`                                           |
| `transcripts?(…)`      | Optional molecule-level reads                                                         |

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
(`src/features/app-shell/useDatasetLifecycle.ts`) runs detection and then
branches per platform. It resets all per-dataset state when the load
commits:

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
[UI reference](./ui-reference.md#platform-availability).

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

| What                                                                                                                                                           | Where                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outline and fill of cells with no colour, default cell point fill, gene and transcript-density colour scales, alpha range of outlines drawn in a cell's colour | `src/rendering/deckLayerColors.ts`: `DEFAULT_CELL_BOUNDARY_LINE_COLOR`, `DEFAULT_CELL_BOUNDARY_FILL_COLOR`, `DEFAULT_OVERVIEW_CELL_FILL_RGB`, `GENE_EXPRESSION_COLOR_STOPS`, `TRANSCRIPT_DENSITY_COLOR_STOPS`, `boundaryLineColor` |
| Nucleus outline and fill                                                                                                                                       | `src/features/app-shell/useViewerLayerData.ts`, written in the nucleus `boundaryElementsToLayerData` call                                                                                                                          |
| Cell point outline alpha                                                                                                                                       | `src/rendering/cellPointStyle.ts`: `DEFAULT_OUTLINE_ALPHA`                                                                                                                                                                         |
| Annotation class palette                                                                                                                                       | `src/rendering/annotationPalette.ts`: `ANNOTATION_DEFAULT_PALETTE`, `FALLBACK_ANNOTATION_COLOR`                                                                                                                                    |
| Transcript colours per gene                                                                                                                                    | `src/rendering/transcriptColors.ts`: `TRANSCRIPT_FEATURE_PALETTE`                                                                                                                                                                  |
| Transcript point outline                                                                                                                                       | `src/rendering/transcriptRenderer.ts`, written in `getLineColor`                                                                                                                                                                   |
| Image channel colours                                                                                                                                          | `src/data/imagePyramid.ts`: `DEFAULT_CHANNEL_COLORS`, used by the OME-Zarr and OME-TIFF loaders. `defaultChannelColor` in `src/tiff/omeMetadata.ts` picks some by channel name                                                     |
| Interface colours: the accent, and selections, measurements and the lens over the canvas                                                                       | `src/styles/tokens.css`: `--accent`, `--overlay-selection`                                                                                                                                                                         |

## Section Models

The layer panel, info drawer, top bar and Embedding panel take section
models instead of separate props
([plan 15.2-A](plan/phases/15-interface-redesign.md#152-shell-re-layout)).
`App.tsx` builds seven, one hook each, in `src/features/sections/`:

| Model                     | Hook                         | Holds                                                                                                                      |
| ------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `DatasetInfoModel`        | `useDatasetInfoModel`        | Dataset facts, open a dataset, Share, About, platform view options (Visium HD, Visium, SpatialData), diagnostics           |
| `ImageSectionModel`       | `useImageSectionModel`       | Image opacity, z plane, channels, custom image layers                                                                      |
| `CellsSectionModel`       | `useCellsSectionModel`       | Cell appearance (boundaries, opacities), the gene selection, and what colours cells                                        |
| `TranscriptsSectionModel` | `useTranscriptsSectionModel` | Transcript display, gene filter, colours, filters, point style, budget, hovered and pinned transcript                      |
| `AnnotationsSectionModel` | `useAnnotationsSectionModel` | Annotation sets and labels, metadata tracks, saved selections (15.4-A), GeoJSON shapes                                     |
| `ViewSettingsModel`       | `useViewSettingsModel`       | Hover tooltips, canvas overlays (legend, minimap, zoom buttons, scale bar, axes), mouse coordinate units, the measure tool |
| `EmbeddingModel`          | `useEmbeddingModel`          | The embedding view, Load Embeddings, and the plot's selection links (15.2-G)                                               |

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
  `roi=`.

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
| Image       | Pixels × µm/px                          | OME-XML / OME-Zarr scale (default 0.2125 TIFF, 1 Zarr)                     |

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
  - Not tried again: other 4xx, the caller's abort, methods other than `GET`
    and `HEAD`, and a failed fetch on an origin that has answered but never
    with a readable error status (`hidesErrorResponses`), where it most likely
    stands for a hidden 404.
  - Each retry on the main thread is written to the activity log. A read
    whose last attempt timed out is reported as "Host not responding".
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
- **Zipped run folders.** A zip that holds an Atera run instead of a Zarr
  store is registered as a folder (`registerZipFolder`,
  `src/data/zipFolder.ts`), and `installZipFolderFetch` (called from
  `main.tsx`) wraps the page's `fetch` so `<zip url>/<path>` is answered from
  the zip: `HEAD` from its directory, and `GET`, with or without one `Range`,
  from a `no-store` range of the zip at the entry's data offset (read once
  from its local header). Readers, probes and diagnostics then open the run as
  a folder. Other URLs pass through untouched. A cancelled read rejects with
  the abort, as a host's would: Chromium otherwise fails body reads of a
  Response built from a stream with `TypeError: Failed to fetch`. Workers keep
  the plain `fetch`, which is why only Atera, read entirely on the main
  thread, opens from a zip.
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
  never with a readable error status, is reported as `LikelyMissingFileError`
  ("File most likely missing", `src/data/hostResponses.ts`) by the Range probe
  and the morphology image loader, instead of as blocked Range requests or a
  network failure.
- **403 as missing.** Object stores that return `403` for missing keys are
  handled for Zarr metadata keys (`createZarrFetchStore`,
  `src/zarr/zarrStores.ts`), the Icechunk `repo` file, refs and transaction
  logs (`src/zarr/icechunkStore.ts`), and `.zchunkstore` sidecars. Other `403`s
  are errors, as is a `404` for an Icechunk snapshot, manifest or chunk, which
  icechunk-js would otherwise read as the fill value.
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

| Cache                                                    | Scope                                                                                                                                                              | Limits                                                                                                         | File                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| IndexedDB byte-range cache `cellgeni-byte-range-cache`   | Parquet footers (`parquet-footer`), zipped Zarr store ranges (`zarr-zip`), OME-Zarr shard ranges (`zarr-range`), TIFF tiles (`tiff-tile`); persists across reloads | 256 MiB, 20,000 entries, 8 MiB per entry, LRU                                                                  | `src/data/persistentByteRangeCache.ts`                          |
| IndexedDB cell measurements `cellgeni-cell-measurements` | One channel's means under a segmentation's cells (plan 34), by image and segmentation URL and file version, level and cell count; persists across reloads          | 512 MiB, LRU; not for signed URLs, picked folders or hosts without a file version                              | `src/data/cellMeasurementCache.ts`                              |
| Dataset instances                                        | Per URL                                                                                                                                                            | Retained while in use, else last 2 (1 for the Xenium side instances); dropped on failure or a changed manifest | `datasetCache.ts`, `datasetFactory.ts`, `xeniumDatasetCache.ts` |
| Dataset manifests                                        | Per entered URL                                                                                                                                                    | Replaced by each detection of that URL                                                                         | `src/data/datasetFiles.ts`                                      |
| Range-probe results                                      | Per URL + label                                                                                                                                                    | Dropped on failure                                                                                             | `rangeSupport.ts`                                               |
| Folder listings                                          | Per folder URL                                                                                                                                                     | Replaced by each detection of that folder                                                                      | `src/data/folderListing.ts`                                     |
| Zarr matrix metadata and cell ID indices                 | Per matrix URL                                                                                                                                                     | Cleared when a new Xenium dataset warms up, or released with their dataset                                     | `src/data/gex.ts`                                               |
| H5 range-read files                                      | Per file URL, open in an H5 file worker: the Xenium H5 fallback, Visium HD matrices, `feature_slice.h5`, H5AD over 64 MiB                                          | 128 MiB of blocks each; dropped on failure; closed with their dataset                                          | `gex.ts`, `visiumFeatureSlice.ts`, `h5adDataset.ts`             |
| SpatialData chunk cache                                  | Per store                                                                                                                                                          | 256 MiB LRU                                                                                                    | `src/zarr/zarrStores.ts`                                        |
| Decoded tile samples                                     | Per image channel                                                                                                                                                  | Performance budget                                                                                             | `src/tiff/tileCache.ts`                                         |
| Image tile textures                                      | One shared WebGL2 context                                                                                                                                          | 512 MiB, least recently drawn first; freed with their tiles                                                    | `src/rendering/gpuTileCompositor.ts`                            |
| Visium HD overviews, segmentations                       | Per dataset                                                                                                                                                        | Dropped when the dataset is disposed                                                                           | `visiumHdDatasetReaders.ts`                                     |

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

| Worker                                | Created by                              | Purpose                                                                                                                                                                 |
| ------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tileDecode.worker.ts`                | `TileDecodeWorkerPool` (see below)      | Decode TIFF tiles into samples (RGB into bitmaps), into auto-contrast samples, or into Cell Query's per-cell sums; decode and trace label TIFF tiles                    |
| DuckDB-WASM worker                    | `src/data/duckdb.ts`                    | One per DuckDB client                                                                                                                                                   |
| `zarrDecode.worker.ts`                | `ZarrDecodePool` (see below)            | Decode OME-Zarr chunks into tiles' samples or Cell Query's per-cell sums; trace SpatialData labels; run zarrita codecs for main-thread reads                            |
| `h5File.worker.ts`                    | `src/data/h5WorkerFile.ts`              | One HDF5 file each: small H5AD and the standard Visium matrix whole; larger H5AD, Xenium and Visium HD by range                                                         |
| `cellsOverview.worker.ts`             | `readCellsOverviewInWorker`             | The Xenium `cells.parquet` overview: fetch and decode its columns (one per read)                                                                                        |
| `spatialDataShapes.worker.ts`         | `readSpatialDataShapesInWorker`         | SpatialData `shapes.parquet` files and MERSCOPE cell boundaries: decode them into transferred shape columns (one per read)                                              |
| `merscopeTable.worker.ts`             | `readMerscopeTableInWorker`             | MERSCOPE `cell_by_gene.csv` and `cell_metadata.csv`: fetch, gunzip and parse them (one per read)                                                                        |
| `cosmxTable.worker.ts`                | `cosmxReadersInWorker`                  | CosMx count matrix, metadata and FOV positions streamed into a table, or the polygons file into shape columns (one per read)                                            |
| `featureBarcodeMex.worker.ts`         | `readFeatureBarcodeMexInWorker`         | A standard Visium MEX matrix folder: fetch, inflate and parse it into CSR arrays (one per read)                                                                         |
| `zipEntry.worker.ts`                  | `readZipEntryInWorker`                  | One zip entry, a MERSCOPE `.vzg` image pyramid: fetch and inflate it (one per read)                                                                                     |
| `visiumHdSegmentationIndex.worker.ts` | `readVisiumHdSegmentationIndexInWorker` | Visium HD segmentation GeoJSON, piped from the main thread: parse it into index columns (one per read)                                                                  |
| `vectorSegmentation.worker.ts`        | `readVectorSegmentationInWorker`        | An image's imported GeoJSON, WKT or Parquet segmentation, by URL or picked file: parse it into shape columns (one per read)                                             |
| `plotStats.worker.ts`                 | `createPlotStatsSession`                | The Plots panel's numbers: one dataset's rows, the plotted groups, up to 128 MiB of gene values, and gene against gene's bins and gate (one per dataset)                |
| `cellQuery.worker.ts`                 | `createCellQuerySession`                | The Cell Query panel's columns by cell (genes joined from the matrix's rows), its matching, sorting and the table's values (one per dataset)                            |
| `neighbourhood.worker.ts`             | `createNeighbourhoodSession`            | The Plots panel's neighbourhood matrix: one dataset's cell IDs and positions, the neighbour pairs of the last radius, and the shuffles (one per dataset)                |
| `outlineDetail.worker.ts`             | `createOutlineDetailSession`            | Large outline sets simplified for the zoom: each set's rings, copied in once, simplified and cut into triangles per half zoom level (one per page)                      |
| `python.worker.ts`                    | `PythonSession`                         | The Python console: Pyodide and NumPy from the build's `pyodide/` folder, running inputs one at a time; Python's reads block on the main thread's replies (one per tab) |

### Decode Workers

The decode workers run in pools, each started with its first request and
holding up to its size, where `cores` is `navigator.hardwareConcurrency`:

| Pool                                | Workers                                           | Used for                                                                                                               | Ends                           |
| ----------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Tiles (`sharedTileDecodePool`)      | `min(4, cores)`                                   | Every TIFF tile cache, whatever its channel and plane                                                                  | With the page                  |
| Strips (`sharedStripDecodePool`)    | `min(4, cores)`                                   | Bands of stripped TIFF levels, label TIFFs, and tiles of OME-TIFF z-stacks (3D)                                        | With the page                  |
| Auto-contrast                       | 1 per run                                         | TIFF tile samples for one channel's window (`morphologyContrast.ts`)                                                   | With the run, or on abort      |
| Zarr (`sharedZarrDecodePool`)       | `min(3, max(1, cores − 1))`                       | OME-Zarr tiles, zarrita codecs for main-thread reads, SpatialData label tracing                                        | With the page                  |
| Cell Query (`cellImageMeasurer.ts`) | `min(4, max(1, cores − 2))` tile and as many Zarr | Per-cell image measurements (Cell Query, and the cells of a segmentation, plan 34), kept apart from the canvas's pools | When nothing is being measured |

So on six or more cores up to 20 decode workers can run at once: 4 for tiles,
4 for strips, 1 for an auto-contrast run, 3 for Zarr and 8 for Cell Query.

An H5 file worker gets the downloaded bytes by transfer (H5AD up to 64 MiB,
standard Visium), writes them into its own h5wasm file system, and answers
reads by path. The Xenium H5 fallback, the Visium HD filtered matrices,
`feature_slice.h5` and larger H5AD files it reads itself: the file sits in h5wasm's file system as a
range-read file (`h5RangeFile.ts`) whose blocks come from synchronous range
requests with read-ahead (`rangeBlockCache.ts`), so HDF5 fetches only what it
reads, and matrix rows and Feature Slice genes are read inside the worker. A
host that ignores Range, or hides the file's size, sends the file whole; for an
H5AD the main thread then downloads it within the 300 MiB limit. An
H5AD file's worker stays open for reads after load (embeddings, tissue images)
and ends when the dataset is disposed; a range-read file's stays open while a
dataset that reads it is held, keeping its barcode index (up to 2 million
barcodes) and up to 128 MiB of blocks; the standard Visium matrix's ends once
it is read. Requests
go to a worker one at a time, so a request still waiting is dropped when it is
cancelled, and after a failed read the next one opens the file in a new
worker. Where there is no `Worker` (Vitest's jsdom), the same handler runs on
the main thread.

`Browse File` on an HDF5 file opens its own worker by range only, and asks it
for the file's structure (`walkH5Structure`, `h5StructureCore.ts`), which the
worker answers with `progress` messages before its reply, then for each
dataset's first values. That worker ends when the drawer reads another file
or retries. The file may also be an entry of a zip or a picked local file
(`H5FileRef`, `h5Structure.ts`). A stored zip entry is opened with a `window`
on the URL source: the worker's first read starts at the entry's data offset,
which `readZipEntryDataStart` reads from its local header, and every later
read is shifted by it, so the entry is read in place and never the archive. A
deflated entry is inflated whole by `readZipEntryInWorker`, up to 300 MiB
(`H5_ZIPPED_ENTRY_MAX_BYTES`), and opened as bytes; over that it is refused
from the zip's directory before any of it is requested. A picked `File` is a
`file` source: the worker reads it in parts with `FileReaderSync` (a handler
without that option reads it whole, up to the 300 MiB whole-file limit), so
the file is neither held whole nor uploaded.

A cells overview worker fetches `cells.parquet` and decodes the overview
columns from hyparquet's column chunks, without an object per row. The columns
come back as transferred typed arrays, with cell IDs and the distinct
segmentation methods as strings, and the main thread builds the overview cells
from them. The worker ends once it has answered, or when the load is aborted.
With an option a worker cannot take (a custom fetcher, an in-memory file, a
test reader) or no `Worker`, the same reader runs on the main thread.

A SpatialData shapes worker decodes one `shapes.parquet` (WKB points and
polygons) into columns: instance ids, kinds, centroids, radii, areas and
bounds, and every ring (holes and all parts) in one `Float32Array`, all
transferred. It
fetches a plain URL itself; a file inside a zipped store, or one behind a
custom fetcher, is read on the main thread and handed over slice by slice, so
the zip store and its byte-range cache stay on the main thread. The worker
ends once it has answered, or on abort. If it fails to start, or there is no
`Worker`, the file is read on the main thread.

The MERSCOPE table, MEX matrix and zip entry workers each fetch their files
themselves and send back progress messages, then the result by transfer. The
Visium HD segmentation index worker fetches nothing: the main thread fetches
the GeoJSON, so custom fetchers and the full-file budget apply, and hands its
body over chunk by chunk. Each ends once it has answered, or on abort. With a
custom fetcher (except the segmentation index), with no `Worker`, or if the
worker fails to run, the same reader runs on the main thread. See
[MERSCOPE](./modalities/merscope.md), [Standard Visium](./modalities/visium.md)
and [Visium HD](./modalities/visium-hd.md#caching-and-workers).

The one-shot readers (the cells overview, shapes, MERSCOPE table, MEX matrix,
zip entry and imported segmentation workers) share `runWorkerOnce`
(`src/workers/runWorkerOnce.ts`). It posts the request, ends the worker on the
answer, a reported error or an abort, and reads on the main thread when the
worker fails to run; the cells overview rejects instead. Each reader's wrapper
(`merscopeTableWorker.ts` and the like) says which messages mean what and keeps
its `new Worker(new URL(...))` call, which Vite needs in the file that creates
the worker. Abort errors come from `src/utils/abort.ts` (`abortError`,
`throwIfAborted`, `isAbortError`).

The Plots panel reads each selected gene's value in every cell with the
dataset's `geneValues(genes)` (`src/data/geneValues.ts`): the rows with a
stored value other than 0, and those values, as typed arrays. A matrix held
in memory (standard Visium, MERSCOPE, an `.h5ad` read whole) is scanned on the
main thread, yielding every million stored values; a CSR matrix is scanned
once for all the genes asked for. A matrix read over HTTP goes through the
same module with the dataset's own reads passed in:
`geneValuesFromColumnSlices` for each gene's slice of a CSC matrix, Atera's
CSC and Xenium's feature-major `cell_features`;
`geneValuesFromCsrBatches` for all of a CSR `X`, in batches of whole rows
with up to 4 million stored values; and `geneValuesFromDenseChunks` for the
dense Zarr chunks that hold the genes. Four reads are in flight at once (six
for H5AD). Before reading, `estimateGeneValuesRead(genes)` gives the bytes the
read decodes, which the panel holds to its budget (plan 22-D7). A column
asked for twice, as for two spellings of a Xenium gene, is read once, and
each later ask gets a copy of its arrays. The values go
by transfer to the panel's plot worker, which the panel starts once per
dataset and gives the dataset's row cell IDs; Xenium's are the
`cell_features/cell_id` integer pairs, made text in the worker. The worker
maps each class's cell IDs, and the selection's, to rows once per set, then
sums each gene's stored values into the groups of their rows; every other
cell of a group counts as 0. It also sorts each group's stored values once
per gene, for the quartiles with the zeros placed among them, and for up to
64 groups makes a smoothed histogram of each on the gene's range, the
violin's shape; both scales and both Include zeros settings are worked out
then, so switching reads and computes nothing. It keeps gene values up
to 128 MiB, least recently used first out, and answers for genes it no longer
holds with their names, which the panel reads again. If the worker fails, or
there is no `Worker`, the same store runs on the main thread. See
[plan 22](plan/phases/22-plots-panel.md).

The Python console reads a gene per overview cell through `GeneRowReader`
(`src/data/geneValuesByRow.ts`), over the same `GeneValuesSource`. On its
first read it joins the matrix's rows to the overview's by cell ID, once,
into an `Int32Array` (each matrix row's overview row, or -1) and an empty
overview column: 0 for each cell the matrix lists, NaN for each it does not.
A read copies that column and places the gene's stored values. It holds a
read to the Plots budget (`plotReadDecision`): over 32 MiB it throws
`GeneReadTooLarge` unless the call allows large reads, and over 256 MiB
`GeneReadRefused`. `estimateGeneValuesRead` and `geneValues` take an optional
`layer`, which the console passes, or `matrix`, a path (`/raw/X`,
`/layers/counts`) which Plots passes for the matrix chosen under Gene
selection. An H5AD (and a SpatialData table) reads `layers/<name>`, or `raw/X`
for `raw` with `raw/var`'s genes; each is opened when first asked for and kept,
and a section shares its file's. A file in an H5 file worker walks the layers
then, with the worker's `tree` request, as its load walks only the groups the
viewer reads, and a walked AnnData Zarr store walks them with `walkMore`
(`annDataZarrStore.ts`); a file read by range slices them per request rather
than reading them whole. `geneValuesLayers()` lists them by the console's
names, and `expressionMatrices()` by path. Xenium, Atera and MERSCOPE have one
matrix, and say so for any layer.

The Cell Query panel keeps the columns its conditions and table use in its
own worker (`src/features/query/cellQuery.ts`), started once per dataset and
given the overview's cell IDs, so rows are the overview's cells in their
order. Overview values (transcript count, area, nucleus count) go to it as
one `Float64Array` per column, NaN where a cell has none, and the
segmentation method as a code per row. Class sets and saved selections go as
each class's cell IDs, and metadata tracks as IDs and values; the worker maps
the IDs to rows once per column, keeping each row's first class and a map of
further ones, as the plot worker does. A column is sent the first time a
condition, table column or sort uses it, and again only when its values
change. Matching filters the rows condition by condition and returns the
matches, sorted, as a transferred `Uint32Array`; the table then asks for the
values of 64 rows at a time, sending a copy of those rows. Sorting the IDs
compares whole numbers by value and other text by character code, as a
collator would take seconds over a million IDs. If the worker fails, or there
is no `Worker`, the same store runs on the main thread, given the rows and
columns again. See [plan 23](plan/phases/23-cell-query.md).

Distances to classes (plan 33-D3) are columns the query worker works out
itself. With the first one it is sent the overview's positions, one
`Float64Array` per axis, and a `nearest-distance-column` request carries the
chosen classes' cell IDs. `nearestTargetDistances`
(`src/features/neighbourhood/neighbourSearch.ts`) builds a k-d tree over
those cells, each node keeping the box around its cells so a search skips
nodes no nearer than its best, and finds every cell's nearest other target:
0.4 s for the Xenium demo's 1.4 million cells. The column's range comes back
with its summary. Ticking another class makes another column, and the hook
deletes the distance columns nothing uses, as each holds a value per cell.

Gene columns (plan 35-D5) are read by `GeneColumnLoads`
(`src/features/query/cellGeneColumns.ts`), held by `CellColumnReader`:
genes needed together go to the dataset's `GeneValuesSource` in one
`geneValues` call, within Plots' read budget, and come back by matrix row.
The matrix's cell IDs (`geneValuesRowIds`) are read once with the first
gene and sent to the query worker once per dataset (`matrix-rows`), which
joins them to the overview's rows with `joinGeneRowsToOverview`
(`src/data/geneRowJoin.ts`, shared with the Python console); each
`gene-column` request then carries only the gene's stored values, placed on
the rows with 0 for listed cells and NaN for the others. The values are
copied to the worker, not transferred, so a new worker for other cells can
be sent them again. On the Xenium demo the join of 1.4 million IDs takes
about 2 s in the worker.

Gene against gene (plan 35-D6 to D8) runs in the plot worker, on the gene
values it already holds for the dot plot: `plotScatter`
(`src/features/plots/plotScatter.ts`) bins every matrix row into a
140 × 140 grid on the plot's scale, keeping each bin's count and the sum of
its cells' first-class colours, and returns the counts and mean colours
transferred, with each class's cells and sums. The main thread draws the
bins on a canvas once per result and puts the image in the plot's SVG as a
data URL, so the panel, Export SVG and Export PNG share one drawing. A gate
is a box on the stored values: `gate` counts the rows inside by class, and
`gateCells` returns their cell IDs for `Save As Class`. Neither moves the
values out of the worker.

The Plots panel's neighbourhood matrix (plan 33-D5, D9) runs in a
`neighbourhood.worker.ts` per dataset, given the cells' IDs and positions
once (`useNeighbourhoodEnrichment`). A run maps each class's cell IDs to rows,
then finds the pairs within the radius with a bucket grid as wide as the
radius, counting them before storing them as adjacency lists of 4 bytes a
pair, each pair once; past the device's limit
(`neighbourPairLimit` in the performance budget) it answers with the count
instead. The pairs are kept for the radius. `EnrichmentRun`
(`neighbourhoodEnrichment.ts`) counts the pairs by class, then shuffles the
classes among the labelled cells (Fisher–Yates, seeded mulberry32) and
counts again, keeping each pair of classes' running mean and variance
(Welford). It shuffles in steps of about 100 ms and yields to the worker's
message queue between them with `setTimeout`, so progress reaches the panel
and a cancel or a new run is taken. Without a `Worker`, or after one fails,
the same handler runs on the main thread.

What a column's values are, and the reads they wait on, is
`CellColumnReader` (`src/features/query/cellColumnReader.ts`), outside
React so another caller reads columns as the window does (plan 29-B). It
reads a dataset set Clusters has not loaded, or a track whose values the
dataset left out, the first time a column needs it, keeps it for the
dataset, and stops the reads in flight when another opens. The window
syncs it with the columns in use and renders from its snapshot;
`read(column)` waits for a column's values, sharing the reads in flight
and reading a failed one again.

The Python console (plan 29, `src/features/python/`) runs Pyodide 314 and
NumPy in `python.worker.ts`. Their files are the `pyodide` package's and
NumPy's wheel, which a Vite plugin (`scripts/pyodideRuntime.ts`) copies into
the build under `pyodide/` and serves in development: the wheel is fetched
once by the name in Pyodide's lock file, checked against its SHA-256 and
kept in `node_modules/.cache`. The worker writes the `explorer` package
(`src/python/explorer/`, tested with pytest on CPython) and its runner
(`src/python/runtime/`) into Python's file system. When Python needs data it
posts a typed request (`src/workers/pythonMessages.ts`) and waits for the
reply with `run_sync`, which needs WebAssembly JSPI; replies are handled at
once, other messages in turn. On the main thread `PythonSession` owns the
worker, the log and Stop (a `KeyboardInterrupt` through a shared buffer
where the page is cross-origin isolated, else a new worker; Python holds the
interrupt off while it builds a request and waits on the reply, since one
landing as a reply resolves can break Pyodide's event loop, and raises it
once the reply is in), and refuses requests the protocol lacks. The
answers (`pythonData.ts`) come from the app's state when Python asks:
positions with y down, Cell Query's columns by overview row through the
shared `CellColumnReader`, genes through `GeneRowReader`, and shapes, whose
`contains` runs `roiSelectionContains`.
Every array is made for the answer and transferred.

Drawing calls send layers by overview row to `PythonLayerStore`
(`pythonLayerStore.ts`), which holds them in the app, so a restart keeps
them, and publishes a draft once per input, when `PythonSession` says the
input ended: an input that draws nothing leaves the canvas's props as they
were. `ViewerCore` composes the layers once per publish
(`rendering/pythonOverlay.ts`) into one RGBA and one hidden flag per cell.
The colours go over `packCellPointColors`' (cells in no layer keep their
colour at the faded alpha), hidden cells get the GPU filter value outlined
cells get, and outlines take both through `createCellBoundaryLayerStyle`'s
`cellOverride`. Highlights are a stroked `ScatterplotLayer` per name, of the
highlighted cells only (`pythonHighlightLayer.ts`). The pick handlers and
`Enter` skip hidden cells, outlines and nuclei. The legend's _Python_ section
(`pythonLegend.ts`) prints in screenshots as a list and a scale per ramp.

Image columns (plan 26) are measured by `CellImageMeasurements`
(`src/features/query/cellImageMeasurements.ts`), one per Cell Query model.
A measurement is one channel at one level, z plane, disc radius and
threshold; a channel's mean and `% above` come from the same pass.
`planCellImageMeasurement` maps each overview cell into the loader's frame
(the inverse of its placement, which for a rotation is its transpose and for
a shear is not) and the level's pixels, as a disc round in micrometres: its
radius is in pixel widths, and the plan's `yScale` (a pixel's height over its
width) makes it an ellipse in pixels where pixels are not square, as
OME-Zarr scales allow. A shear would make the disc an ellipse in the frame
too, which the plan cannot hold, so a sheared image is measured over the disc
of the same area. It buckets the cells by the tiles
their discs touch in two passes over the cells (counts, then rows). `cellImageReadBytes` sizes the read from the TIFF
tile index (`tileReadBytes`), or as an OME-Zarr level's chunks decoded, an
upper bound; the store asks above 1 GiB and refuses above 8 GiB.
`runCellImageMeasurement` fetches the tiles row by row, 12 in flight
within a `TileRequestSlots` of 6 shared by every measurement, naming the
next tiles as `upcoming` so neighbours share requests, and with
`persist: false`, which reads the IndexedDB byte-range cache but adds
nothing to it. Each tile goes to a decode worker of the store's own pool
(`cores − 2`, 1 to 4, closed when nothing is measured) with its cells'
centres and radii as `Float32Array`s and the `yScale`; `measureTileCells`
(`src/data/tileCellMeasure.ts`) gives each pixel to the disc nearest its
centre relative to the radius and returns per-cell sums, pixel counts and
counts above the threshold, transferred. The main thread adds them into
per-cell arrays and, when every tile is in, hands the means and shares to
the query worker as `number-column`s. Progress is published apart from
state changes, so a measurement renders the panel's conditions alone, not
App. A threshold for a channel auto-contrast did not read is Otsu's on its
coarsest level, read when the panel opens.

An OME-Zarr loader has `chunkGrid` and `readChunk`, so its levels are
measured chunk by chunk rather than by the canvas's tiles, which cut a
4096² SpatialData chunk into 64: the cells are bucketed by chunk, and each
chunk is fetched once on the main thread (`readChunk` returns its bytes as
stored, with the window of the loader's channel and plane) and sent to
`ZarrDecodePool.measureChunk` on a pool of the store's own. The worker
decodes it for that request alone, without caching it, and sums the window
with `measureTileCells`. Fewer chunks are in flight when they are large:
as many as fit in 256 MiB decoded, at least 2. Sharded arrays fail, as their
chunks cannot be decoded apart from the shard.

The table's pictures are small `MorphologyCanvas`es on one shared tile store
(above). Their outlines are read a page at a time by `CellOutlineReader`
through `loadPlatformCellOutlines`, which uses a dataset's `cellOutlines`
where it has one and otherwise the Cell card's box read around each cell,
three at a time. Xenium's `cellOutlines` relies on `cell_boundaries.parquet`
keeping each cell's vertices together in the order of `cells.parquet`: it
reads the rows around the cell's overview row times the vertices per cell,
one `UNION ALL` query per page, and DuckDB skips the row groups outside them.
A cell not found there falls back to its box.

Auto-contrast decodes and samples tiles off the main thread and gets back only
the sampled pixels. TIFF tile bytes, fetched on the main thread, go to a tile
decode worker started for the run, which ends with the run or on abort. An
OME-Zarr tile is sampled by the Zarr decode worker that holds its chunk. The
main thread sorts the samples and builds the histogram. Where there is no
`Worker`, or a Zarr decode worker fails, tiles are sampled on the main thread.

zarrita reads (Xenium matrix and transcripts, H5AD references, SpatialData
tables) are made on the main thread, but their costly codec steps are not:
`installWorkerZarrCodecs` (`src/zarr/workerZarrCodecs.ts`, called from
`main.tsx`) points zarrita's codec registry at worker versions of its
decompressors (`blosc`, `zstd`, `lz4`, `gzip`, `zlib`) and string codecs
(`vlen-utf8`, `json2`). Each chunk zarrita decodes is copied to a Zarr decode
worker, which runs zarrita's own codec and sends back the bytes by transfer
(strings by clone). Byte order, filters and assembling the selection stay on
the main thread; whole arrays whose chunks span every axis but the first are
assembled a chunk at a time (`getWholeArray`, `src/zarr/zarrWholeArray.ts`)
instead of zarrita's row-by-row copy. A chunk a worker cannot decode is
decoded on the main thread with zarrita's codec, which reports a chunk that
does not decode. A worker that fails (`ZarrDecodeWorkerError`: its script did
not load, or it stopped) sends every chunk to the main thread until the page
is reloaded, rather than starting new workers that fail again, and Data access
notes says so ("Zarr decoding", `src/zarr/zarrCodecWorkerStatus.ts`), however
many datasets are opened after. With no `Worker` the registry is left alone.
OME-Zarr image chunk bytes are fetched on the main thread and decoded whole in
the Zarr decode workers, which fall back to the main thread if they fail. The
pool (`src/workers/zarrDecodePool.ts`) remembers a failed worker too: it
starts no more, and refuses later requests at once, so OME-Zarr tiles and
SpatialData labels go straight to the main thread without reading a chunk for
a worker first.
Other hyparquet reads (Visium HD positions and barcode mappings, and
`Browse File`'s footer and first rows) run on the main thread.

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
  load issues, ⓘ's issue badge and viewport messages.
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
[UI reference](./ui-reference.md#shareable-url).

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
