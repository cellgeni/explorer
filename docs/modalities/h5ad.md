# H5AD (AnnData) Modality

How the viewer detects and reads a direct AnnData `.h5ad` file URL, an AnnData
Zarr store, and AnnData in an [Icechunk repository](#anndata-in-icechunk). For
hosting requirements see
[Host your own data](../host-your-own-data.md#host-your-own-h5ad-data); for the
shared load pipeline see [Architecture](../architecture.md).

## Detection

`detectSpatialDataset` (`src/datasets/datasetFactory.ts`) checks the URL
before any other platform, once a `.json` URL has been ruled out as a dataset
manifest:

1. The URL, with trailing slashes stripped, must end in `.h5ad` (a query string
   or fragment may follow).
2. A single `HEAD` request (15 s timeout) must return `2xx`. A `HEAD` that gets
   no response (CORS rules that allow only `GET`) is sent again as a one-byte
   `GET`. A host that answers `HEAD` with an error status, such as 405, makes the
   file undetectable and the platform `unknown` ("Request refused").

Two other addresses open as `h5ad` without the suffix (see the
[detection order](../architecture.md#1-detection)):

- **AnnData Zarr store** (as `adata.write_zarr` writes it): a store whose root
  `zarr.json` or `.zattrs` has `encoding-type: anndata` (`zarrStoreContent`),
  at a URL whose path ends in `.zarr` or names that metadata file, or at a
  folder URL where no manifest, `experiment.xenium` or `experiment.spatial` is
  found. Other Zarr roots open as SpatialData or as an image. A store written
  before anndata 0.8 has no root attributes, so it is AnnData when
  `obs/.zattrs` has `encoding-type: dataframe`: looked for with the root
  probes at a `.zarr` URL or where the root `.zattrs` is empty, and at any
  other folder URL last, once no other platform matched
  (`probeLegacyAnnDataRoot`). A store zipped whole, at a URL ending in `.zip`,
  is AnnData by the same tests, read from the zip's directory
  (`detectZarrZip`). `openAnnDataZarrStore` (`src/datasets/annDataZarrStore.ts`)
  takes the store's groups and arrays from consolidated metadata or, without
  it, walks only the groups the viewer reads, with the zip's directory or the
  host's folder listing for the children of `obsm`, `uns` (its `spatial` and
  `*_colors` arrays) and `uns/spatial`. Its
  `layers` and `raw` are walked later, when the table's
  [expression matrices](#other-expression-matrices) are listed or read. A
  zipped store's reads are not cancelled with the load, since the zip reader
  takes no abort signal. Column and key names may hold any
  character, `%`, `#` and `?` included: the store escapes them in URLs
  (`createZarrFetchStore`), and zarrita's `Location.resolve` is patched to
  encode a node's path before resolving inside it
  (`patches/zarrita+0.7.3.patch`).
- **Icechunk repository**: a URL whose path ends in `.icechunk` and whose root
  has `encoding-type: anndata`, or `obs` and `var` groups; see
  [AnnData in Icechunk](#anndata-in-icechunk).

An `h5ad` [dataset manifest](../dataset-manifest.md) names the table in
`files.h5ad` (`detectManifestAnnData`): an `.h5ad` file gets the same `HEAD`
check; an AnnData Zarr store must have `encoding-type: anndata` in its root
`.zattrs` or `zarr.json` (or, written before anndata 0.8, an `obs` dataframe),
a zipped store must hold AnnData, and an Icechunk repository must hold
AnnData. A path that has no Zarr metadata is checked as an `.h5ad` file, and,
when that fails and its name does not end in `.h5ad`, for an `obs` dataframe.

`createSpatialDataset` then lazy-imports `AnnDataH5adDataset`
(`src/datasets/h5adDataset.ts`). Instances are memoized per URL by
`cachedSpatialDataset`.

A file with the standard Visium layout in `uns/spatial/<library>` is switched to
the Visium platform once it is read; see
[Standard Visium](./visium.md#h5ad-with-unsspatial).

## Files Read

| File                    | Required                                 | Read by                    | Library                                                    | Notes                                                                           |
| ----------------------- | ---------------------------------------- | -------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `sample.h5ad`           | Yes                                      | `readH5ad`                 | `h5wasm` (by range or whole) or `zarrita` over a reference | `HEAD` first to read `Content-Length`                                           |
| `sample.h5ad.json`      | Over 300 MiB without Range, this or repo | `readH5adReferenceOrThrow` | `@zarrita/storage` `ReferenceStore`                        | Kerchunk reference; URL is the H5AD URL plus `.json`                            |
| `sample.h5ad.icechunk/` | Over 300 MiB without Range, this or JSON | `readH5adIcechunkOrThrow`  | `icechunk-js` and `zarrita`                                | Icechunk repository of virtual references; URL is the H5AD URL plus `.icechunk` |

## Two Backends

`readH5ad` picks a backend from the file size and whether the file can be read
by range (`H5AD_MAX_FILE_BYTES` = 300 MiB = 314,572,800 bytes):

- **HDF5 (`h5wasm`).** An H5 file worker (`src/workers/h5File.worker.ts`)
  opens the file with `h5wasm.File` and sends back its groups, datasets and
  attributes under `X`, `obs`, `var`, `obsm`, `uns/spatial`,
  `uns/spatialdata_attrs` and `uns/*_colors` (`H5AD_TREE_PATHS`; a part
  starting with `*` takes every child ending in the rest), then each dataset
  as it is
  read. How the worker gets the file:
  - **Up to 64 MiB** (`H5AD_RANGE_MIN_FILE_BYTES`): downloaded whole on the
    main thread with one plain `GET` and transferred to the worker.
  - **Over 64 MiB, or no `Content-Length`** (`readH5adByRange`): the worker
    opens the URL itself and reads it by range with synchronous requests
    (`h5RangeFile.ts`, `rangeBlockCache.ts`), so only what HDF5 reads is
    fetched: object headers, those groups' arrays, and `/X`, read whole at
    load. A file over 300 MiB is read this way too, with or without a
    reference next to it; its `/X` is read whole if its arrays decode to at
    most 300 MiB (`H5AD_RANGE_MATRIX_MAX_BYTES`), and otherwise each request
    slices it in the worker, as the reference backend does.
  - **When the host ignores Range requests or hides the file's size:** a
    file up to 300 MiB is downloaded whole as above; without
    `Content-Length` the body is streamed with a running byte count, and
    going past 300 MiB cancels the download and switches to the reference
    backend. A file over 300 MiB goes straight to the reference backend.

  A custom `fetcher` (tests) keeps the whole download on the main thread.

- **Kerchunk reference (`zarrita`).** For files over 300 MiB that the worker
  cannot read by range, or read through a custom `fetcher`. The app fetches
  `<h5ad URL>.json`, rewrites every chunk reference to point at the H5AD URL
  (the URL stored in the JSON is ignored), and opens it as a Zarr v2 store with
  `ReferenceStore.fromSpec`. Chunk reads are byte-range requests with at most 6
  in flight (`H5AD_REFERENCE_FETCH_CONCURRENCY`). The query string of the H5AD
  URL is carried into the `.json` URL, so presigned URLs need a matching
  presigned reference URL.

  If there is no `.json`, the app opens `<h5ad URL>.icechunk` instead, an
  Icechunk repository of the same references, as a Zarr v3 store with
  `icechunk-js`. Its chunks are also read from the H5AD URL.

Generate either reference with `scripts/make_h5ad_reference.py` and host it
next to the H5AD file. [Large H5AD files](../h5ad-reference.md) covers what
they hold, generating them, what each feature reads through them, and timings.

Both backends hydrate a group tree and pass it to `readH5adCacheFromGroup`, so
everything below applies to either. The parsed result is cached once per
dataset instance (`cachePromise`, reset on error).

## AnnData In Icechunk

A URL whose path ends in `.icechunk` is opened as an
[Icechunk](https://icechunk.io/) repository (`detectIcechunkRepository`,
`src/datasets/datasetFactory.ts`). The viewer reads its `repo` file and one
snapshot, which lists every group and array with its Zarr v3 metadata, and
routes it by what the root holds:

- **AnnData** (root `encoding-type: anndata`, or `obs` and `var` groups):
  `AnnDataH5adDataset` with `icechunk: true`, read like an H5AD, including the
  [Visium](./visium.md#h5ad-with-unsspatial) layout. It is never downloaded
  whole.
- **SpatialData** and **OME-Zarr images**: see [SpatialData](./spatialdata.md)
  and [Image sources](./image.md).
- Anything else, or no repository at the URL, stops the load with an error.

Write AnnData into a repository with anndata:

```python
import anndata as ad
import icechunk

repo = icechunk.Repository.create(icechunk.local_filesystem_storage("sample.icechunk"))
session = repo.writable_session("main")
adata.write_zarr(session.store, consolidate_metadata=False)
session.commit("Add sample")
```

`consolidate_metadata=False` is needed: Icechunk stores have no consolidated
metadata, and the snapshot serves the same purpose.

- Only the `main` branch is read.
- Chunks can be stored in the repository or be virtual references to other
  files. Virtual chunks are read over HTTP(S) from the location the repository
  stores, so it must be a hosted URL with CORS and Range support. icechunk-js
  translates `s3://` and `gs://` locations to their HTTPS endpoints; `az://`
  needs an Azure account name, which the viewer does not pass. A `file://`
  location fails with "Virtual chunk location … is not an HTTP(S) URL".
- A repository named `<file>.h5ad.icechunk` is an H5AD's companion: its
  virtual chunks are read from `<file>.h5ad` next to it, whatever it stores
  (see [Large H5AD files](../h5ad-reference.md#upload-and-check)).
- All repository objects and virtual chunks share one limit of 6 requests in
  flight. Missing objects may answer `403` (buckets that deny listing) or
  `404`. The repository needs no listing.
- Diagnose dataset opens the repository and reads the first chunk of `/X`
  (`/X/data` when sparse), which shows a referenced file without CORS or Range,
  then checks the table's [schema](#diagnostics).

## HDF5 Layout Read

| Path    | Required | What is read                                         |
| ------- | -------- | ---------------------------------------------------- |
| `/obs`  | Yes      | Index plus every column (see below)                  |
| `/var`  | Yes      | Index, optionally replaced by a gene-name column     |
| `/obsm` | Yes      | 2D matrices with `n_obs` rows and at least 2 columns |
| `/X`    | Yes      | Dense dataset, or a CSR/CSC sparse group             |

`/varm` and `/obsp` are not read, and the tree walk leaves `/layers` and
`/raw` alone at load. Their matrices, `/layers/<name>` and `/raw/X` (with
`/raw/var`'s genes), are
[other expression matrices](#other-expression-matrices): looked for beside the
load, and opened when one is chosen under `Gene selection` or the Python
console asks for one, with `cells.gene("…", layer="…")`. A file read through a
kerchunk reference has neither, as the reference skips them. `/uns` is read
only for `uns/spatial` ([Standard Visium](./visium.md#h5ad-layout-read)) and
the category colours (`uns/<column>_colors`).

### Index And Gene Names

- **Index** (`readDataframeIndex`): the `_index` attribute value, then
  entries named `_index`, `index`, `obs_names`/`var_names`, then `cell_id`
  (obs) or `gene_ids` (var). The entry is a string dataset or a
  `nullable-string-array` group (see below). Names are trimmed; empty and
  masked names become `obs-N` or `var-N`; duplicates get `-2`, `-3`, …
  suffixes, skipping any name already in the index, so `c0`, `c0`, `c0-2`
  read as `c0`, `c0-3`, `c0-2`.
- **Gene names** (`readGeneNames`): the first column among `gene_symbols`,
  `gene_symbol`, `feature_name`, `name` with one value per gene and at least
  one non-empty value replaces the var index. A column can be a string
  dataset, a `nullable-string-array` group, a categorical group (`codes` +
  `categories`, as CELLxGENE stores `feature_name`), or integer codes with a
  legacy `/var/__categories/<key>` sidecar. Negative codes and masked values
  become empty names. The index's rules then apply: empty names become
  `var-N` and duplicates get `-2`, `-3`, … suffixes.
- **Nullable arrays** (`readNullableArray`): anndata 0.13 with pandas 3 writes
  every string index and non-categorical string column as a
  `nullable-string-array` group: `values` plus a boolean `mask` that is true
  where a value is missing. `nullable-integer` and `nullable-boolean` groups
  (pandas `Int64`/`boolean` columns, any anndata version) have the same
  layout. Masked strings read as empty strings and masked numbers as NaN,
  the missing values of plain arrays. Every backend reads them: h5wasm,
  kerchunk references, and SpatialData tables.
- **Gene aliases** (`geneAliases`): when a column replaces the index, each
  gene's index name (often its Ensembl ID) is kept as an alias. The
  `Gene selection` search and `Gene set symbols` match aliases too, and the
  gene list tooltip shows it (`MYH7 (ENSG00000092054)`). Selected genes,
  shared links, and manifest `defaults.genes` use the listed names only.
- **Gene search columns** (`geneSearchColumns`, `geneSearchAliases`): the
  `Also search` picker under `Gene selection` swaps the alias for another
  var column, or for none. It offers the index (when a column names the
  genes) and every var column that holds text, from metadata alone:
  categorical groups, `nullable-string-array` groups, datasets encoded
  `string-array` or with a legacy `__categories` sidecar, and, in files
  without encodings, any 1-D dataset but a Zarr number array. The name
  column is always searched, so it is not offered. A picked column is read
  whole when picked; the search keeps the last one until then, and a failed
  read leaves it and says why. The choice resets when a dataset opens.

### `obs` Columns

`readObservationTracks` follows the `column-order` attribute, or all keys
except the index and `__*` entries. It reads four columns at a time and
keeps their order, and reads a column's arrays together: a categorical's
`codes` and `categories`, a nullable array's `values` and `mask`. The obs
and var indexes are read together too, and the coordinates with the obs
columns, since from a Zarr store each array is a request of its own.

- Categorical groups (`codes` + `categories`) become **annotation sets**.
  Negative codes are treated as missing; numeric categories are stringified.
  Their classes take the colours scanpy keeps in `uns/<column>_colors`, one
  hex string per category in the categories' order, read beside the codes. A
  list shorter than the categories is not used, as scanpy replaces it with
  its default palette; extra colours go unused. A colour given by a
  matplotlib name rather than hex leaves its class to the palette. Atera's
  `obs/<column>/color` integers come first.
- Legacy `/obs/__categories/<key>` sidecars with integer codes are also
  treated as categorical.
- Numeric datasets become continuous tracks (skipped if no value is finite).
  Boolean datasets count as numeric (0/1) on every backend.
- String datasets become categorical tracks; empty strings are missing.
  Their distinct values are counted only up to 10,000: a column with more,
  such as cell IDs or barcodes, reports 10,001 and is listed under "More
  columns" with the other columns of more than 500 categories. Each label is
  compared with the first 16 values before it goes in a Set, which hashes
  it: 0.9 s for a column of 598,222 labels with two values.
- `nullable-string-array` groups become categorical tracks and
  `nullable-integer`/`nullable-boolean` groups continuous ones (booleans as
  0/1); masked values are missing.
- Other groups are skipped.

Categorical and string tracks keep the arrays they were read as: a
categorical column's codes and categories, a string column's strings. A row's
label is looked up when an annotation set or the Cell card needs it, instead
of every column being expanded into a label per row at load (about 15 ms a
column on a 598,222-cell table).

Continuous `obs` values appear as per-cell "Observations" rows in the Cell
tab and as `Cell color` → `Metadata` tracks. The track list (label, range, cell
count) loads with the dataset; a track's per-cell values are built only when it
is shown (see [Feature Read Paths](#feature-read-paths)).

### Coordinates (`/obsm`)

- Spatial coordinates come from the first key present in
  `H5AD_COORDINATE_KEYS`: `X_spatial`, `spatial`, `X_umap`, `umap`, `X_tsne`,
  `X_tSNE`, `tsne`, `X_pca`. If none exists, the load fails. A
  [manifest](../dataset-manifest.md#options) can name another key, such as
  `spatial_aligned`, in `options.coordinateKey`; the load fails if the file
  lacks it, and a third column is a depth as for `spatial`.
- A key named like a UMAP, t-SNE or PCA (`X_umap`, `tsne`, `X_pca_harmony`)
  has no length unit. `meta()` names it as `coordinateEmbedding`, and the app
  shows lengths in "units" and sizes the Magic Lens radius by the
  embedding's extent (`magicLensRadiusScale`). Any other key is taken as
  micrometres.
- Columns 0 and 1 are x and y. Any non-finite value fails the load.
- A third column of `X_spatial` or `spatial` is each cell's z, in the same
  units, and the Cells section offers the
  [3D cell view](../ui-reference.md#3d-cell-view) (`obsmDepths`), whether
  the AnnData is an `.h5ad`, an AnnData Zarr store or in Icechunk. anndata
  chunks a large matrix two columns wide, so a Zarr store's z is in chunks
  of its own; the whole matrix is read. It is ignored when any value is not
  finite or all are the same (a padding column of zeros), for other keys (a
  third UMAP or PCA column), and for Visium files and SpatialData tables,
  which place cells in their plane. Image-pixel coordinates scale it by the
  pixel size, as they do x and y.
- Values are used directly as micrometres (1 µm per unit), except for Visium
  files, whose `obsm/spatial` pixels are scaled to micrometres
  ([Units And Coordinates](./visium.md#units-and-coordinates)), and tables a
  collection pairs with an image whose pixels they are in
  ([Attached Image](#attached-image)).
- Embedding options (`readObsmEmbeddingOptions`) are the dense 2D obsm
  matrices with `n_obs` rows and 2+ columns whose key starts with `X_` or is
  `spatial`, `umap`, `tsne` or `pca` (any case), so per-cell abundance or
  covariate matrices are left out, ordered `X_umap`, `umap`, `X_tsne`,
  `X_tSNE`, `tsne`, `X_pca`, `X_spatial`, `spatial`, then alphabetically.

### Expression (`/X`)

`readMatrix` classifies `/X`:

| `/X` shape                            | Layout (h5wasm / reference) | How one cell's genes are read                                                                                             |
| ------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Dataset `n_obs × n_vars`              | `dense` / `dense-zarr`      | Row lookup / each chunk holding a requested cell and gene, read once for all requested cells (`denseZarrCellsFromChunks`) |
| Group, `encoding-type` = `csc_matrix` | `csc` / `csc-zarr`          | One `indptr` span per requested gene                                                                                      |
| Group, any other encoding             | `csr` / `csr-zarr`          | `indptr` slice per row; Zarr rows are batched into contiguous reads                                                       |

A CSR `/X` read whole by the H5 file worker stays in that worker
(`csr-worker`, since 2026-11-27): the page holds only `indptr`. A cell's
genes are slices of the worker's arrays, and a gene's counts for colouring
and its values for Plots and the Python console are scanned there, so the
main thread does not scan every stored value for each gene. A CSC or dense
`/X` is still sent to the page, where a gene is a slice or a column.

On the reference backend, an all-gene read of a dense `/X` (selected-cell
profile, ROI gene stats) is refused when the chunks holding one cell's genes
decode to more than 256 MiB (`denseCellProfileMaxBytes`). zarr's default
chunks for a 125,955 × 12,963 float32 `/X` put a cell in 98 MiB; `/X` chunked
by gene, `[n_obs, 10]` as Vitessce recommends, puts every cell in all of `/X`.
Selected genes read only their own chunks either way. A selected-cell
profile or ROI gene stats read stops at the next chunk once its signal is
aborted, as when another cell is clicked (`matrix(ids, { signal })`).

Sparse groups need a `shape` attribute and `data`, `indices`, `indptr`
datasets. `indptr` is always read in full. On the reference backend `data` and
`indices` stay lazy; CSR row reads are merged into batches of up to 4,000,000
values with gaps up to 262,144 values (`csrLazyRowBatches`).

### Other Expression Matrices

A table can hold more matrices than `/X`: `/layers/<name>`, of `/X`'s shape
and genes, and `/raw/X`, the matrix from before filtering, whose genes
`/raw/var` names and can differ from `/var`'s. A matrix is named by its path
(`/X`, `/raw/X`, `/layers/counts`) here and in the viewer, which does not say
what one holds (counts, normalised, scaled), as files differ.

- **Listing** (`expressionMatrices`): `/X`, then each `/layers/<name>` that is
  a 2-D dataset or a CSR/CSC group, then `/raw/X` when it is one. Other
  entries, such as a 1-D array, are left out. The load asks for the list
  beside the other reads and does not wait for it, as listing can take
  requests of its own: the Cells section offers the
  [`Matrix` choice](../ui-reference.md#cells-spots-or-bins) once the list
  arrives with more than `/X`, and a failed read leaves `/X` alone. A link
  that names a matrix is the exception: the load waits, to open it. Python's
  `cells.gene(…, layer=…)` names the same matrices by `<name>` and `raw`.
- **Reading** (`layers.matrix`, per path): a matrix is opened the first time it
  is read, and kept. It is classified as `/X` is (the table above), so the
  budgets and read paths above apply to it as to `/X`: a layer in a file read
  by range is sliced per request, whatever its size; one in a downloaded file
  is held in the worker or the page, as `/X` is; a Zarr, reference or Icechunk
  layer is sliced per request. A section of a table reads its rows of the
  table's matrix.
- **Genes** (`expressionGenes`): `/X` and a layer have the table's genes, from
  `/var`. `/raw/X` has `/raw/var`'s, named as `/var`'s are (a symbol column
  replaces the index, which becomes an alias); the `Also search` picker
  belongs to `/var`, so it is left out while `/raw/X` is chosen. A gene the
  chosen matrix lacks is not read as zero: Plots and `matrix()` name it
  ("Sst is not in /raw/X."), the colours leave it out, and the Cells section
  lists it under the chips. A matrix with the wrong shape for `/obs` or `/var`
  fails when it is opened, and the choice stays on the last matrix.
- **What follows the choice.** The
  [feature read paths](#feature-read-paths) below read the chosen matrix: the
  gene colours, a selected cell's gene list, the selection's gene stats, the
  Plots panel and collection previews. A cell's
  and a selection's numbers are from the same matrix as the colours, so every
  gene number shown comes from one, named by its path where shown. The Python
  console reads `/X` unless `layer=` says otherwise.
- **AnnData Zarr.** A store with consolidated metadata, an Icechunk
  repository and a SpatialData table know every node, so their layers and raw
  are listed from it. A store without consolidated metadata is walked at open
  for the groups the viewer reads only, so `layers` and `raw` are walked when
  asked: listing reads the folder listing of `layers` (which names the layers)
  and each layer's and `raw/X`'s own metadata, to tell a matrix from another
  entry; a layer's arrays, or `/raw/X`'s with `/raw/var` and its columns, are
  walked when it is chosen. A host with no folder listing
  cannot name a walked store's layers, so it offers `/raw/X` alone.
- **Reference and Icechunk companions.** `scripts/make_h5ad_reference.py` skips
  `layers` and `raw`, so a large file read through its reference or companion
  repository has no choice.

## Load Sequence

`useDatasetLifecycle` (`src/features/app-shell/useDatasetLifecycle.ts`) runs
`loadAnnDataOverview`, which calls these in parallel:

| Call                 | Result                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `overview()`         | One point per finite coordinate row; its obs values are read when the Cell card shows it |
| `genePanel()`        | Gene names from `/var`                                                                   |
| `annotationGroups()` | One `analysis:<column>` option per categorical obs column                                |
| `embeddingOptions()` | obsm keys usable as embeddings; the first one is selected                                |
| `metadataTracks()`   | One `h5ad:<column>` `Metadata` track per continuous obs column, without per-cell values  |

For an AnnData table, `expressionMatrices()` runs beside these, without the
load waiting for it, and lists the other matrices without reading any (see
[Other Expression Matrices](#other-expression-matrices)).

The `<column>` in these IDs, and the `<class>` in a class's
`analysis:<column>:<class>`, are slugs: lowercase, with every run of other
characters turned into `-`. Names that slug alike (`Cell Type` and
`cell_type`, `CD4+ T` and `CD4- T`, or labels in a script other than Latin)
get `-2`, `-3`, … on the later ones, so each keeps its own colour, visibility
and values.

`overview()` is built once for each placement (a Visium library or off-tissue
choice places the rows again) and returned to every caller. Its points carry
`readMetadata` instead of a metadata object: building an object per cell with
every obs column took 0.6–1.4 s per call on a 598,222-cell table.

Without [attached labels](#attached-image), H5AD has no boundary polygons, so
cell boundaries are switched off and `elements()` returns `[]`. Without an
attached image, `meta()` reports all capabilities as `false` and `image()`
returns `null`.
Before this, the lifecycle calls `visiumSummary()`; when it finds a Visium
layout, the load continues as [Standard Visium](./visium.md#load-sequence)
instead.

## Attached Image

A [dataset collection](../dataset-collections.md#images) entry or an `h5ad`
[dataset manifest](../dataset-manifest.md#anndata-with-an-image) can name an
image to show under an AnnData dataset's cells, such as the Xenium morphology
image that WebAtlas publishes next to each section's AnnData Zarr store. Any
image the [generic opener](./image.md) reads works: OME-Zarr (including
`bioformats2raw` stores and image groups inside a `.zarr` store, such as a
SpatialData store's `images/he`), OME-TIFF, TIFF, QPTIFF, SVS or NDPI.
An entry or manifest can also name only [labels](#attached-image), with no
image, where those need none to be placed.

- **Registration.** `useDatasetCollection` calls `registerCollectionDatasets`
  (`src/data/datasetFiles.ts`) when the collection is read, before any of its
  datasets or previews opens. A manifest's image comes with the manifest,
  which detection registers (`manifestImageAttachment`). `datasetImageFor`
  prefers the collection's. `createSpatialDataset` passes it to
  `AnnDataH5adDataset` as `image`, and `cachedSpatialDataset` keys the
  instance by the collection's image only (`collectionImageFor`): the
  manifest belongs to the URL, so the key needs no part of it. A link that
  names both a collection and a dataset holds the dataset's load until the
  collection is read.
- **SpatialData image groups.** A URL ending in `<store>.zarr/images/<name>`
  goes to `openAttachedImage` (`src/datasets/attachedImage.ts`) instead of
  the generic opener. It opens the store root as SpatialData
  (`openSpatialDataStore`, whose consolidated metadata a plain OME-Zarr
  folder lacks, which ends the probe quietly) and goes on only when the root
  has `spatialdata_attrs` (`isSpatialDataRootMetadata`). The coordinate
  system is the one `selectSpatialDataView` shows by default, so the image
  lands where the SpatialData reader puts it. The element's affine is scaled
  to micrometres by `declaredSpatialDataUnits`, which reads the length unit
  the store's elements declare for that coordinate system; no override,
  estimate or Xenium pixel size is used, as those need the table. The loader
  is `openOmeZarrImageWithOptions` over the store's own location with the
  `planarTransform` the SpatialData reader builds (`planarTransformFromAffine`,
  `src/datasets/spatialDataTransforms.ts`), and `image()` hands the same
  opener over as `openChannelLoader`, so other channels, and the panels
  beside the main view, which also read `image()`, are placed the same way.
  An image the affine rotates or shears is drawn turned, as the SpatialData
  reader draws it; one whose affine flattens it (cannot be undone) is refused
  with an error, as the reader skips it. Where the store gives no
  placement, the group opens by itself as before, and `onProgress` says why:
  no length unit declared for the coordinate system, no transformation into
  it, or a store that cannot be read. With cells or polygons in
  `image-pixels` (`labelsCoordinates` too), only the scale is used and the
  image stays at the origin, since those coordinates are in its own pixels.
  Otherwise a label mask covering the image follows the placed image
  (`framedMaskPlacement`, from `imagePixelFrame`): its pixels are stretched to
  the image's and then placed by its corner, flips and axis swaps.
- **Placement.** With `coordinates: "image-pixels"`, the dataset opens the
  image (`attachedImageLoader`, once per instance) before placing its cells
  and multiplies the obsm coordinates by the image's micrometres per pixel
  (its pixel width for x and height for y, which differ for some OME-Zarr
  images), so the cells, the image, the scale bar and every distance are in
  micrometres.
  With `micrometers`, the default, the coordinates are used as they are and
  the image is placed by its own pixel size. If the image cannot be opened,
  the coordinates are used as they are, with a line in the log.
- **Drawing.** After the cells are drawn, the lifecycle loads `image()` as a
  pyramid in the background: channels, contrast, opacity
  and the minimap work as for any image, and `meta()` reports the image's
  units.
- **Labels without an image.** The attachment's `url` is then absent
  (`DatasetImageAttachment`, `AnnDataAttachedImage`): the cells are in
  micrometres (`image-pixels` without an image is a parse error, for the
  cells and for polygons), `image()` returns `null`, no image row loads, and
  the log says the boundaries come from the labels. Polygons in micrometres
  need no image to be read (below). A mask is placed by the pixel size its
  reader reports (`LabelOutlineReader.pixelSize`, a `LabelPixelSize`), which
  is only what the file records: `omeZarrLabelPixelSize` reads the length
  unit of the x and y axes with the first level's `scale`, and the TIFF
  loader's `pixelSizeRecorded` is true only for an OME `PhysicalSizeX` in a
  length unit, since the loader's own `micrometersPerPixel` falls back to the
  Xenium size without one. A mask whose file records none, or has a
  translation or another transformation than a scale, throws from
  `elements(bbox)` (`recordedMaskPixelSize`), saying the mask records no pixel
  size and needs an `image`; `meta()` still offers boundaries, as the reader
  is not opened until they load.
- **Labels.** With `labels`, `labelCellsFor` maps label values to cells, once
  per placed table: from `labelColumn`; else the SpatialData instance key
  (`readSpatialDataInstanceKey`: the root's `instance_key` attribute, else
  `uns/spatialdata_attrs/instance_key`) or the shortest obs column matching
  `/label/i`, whichever holds whole numbers for more than half the rows; else
  the obs names. `meta()` reports `cellBoundaries` when that maps some cells,
  or when a named `labelColumn` maps none, so `elements(bbox)` can throw and
  the boundary load shows why. `elements(bbox)` returns outlines from the
  label image. `openOmeZarrLabels` (`src/datasets/spatialDataLabels.ts`) opens
  the store's multiscale group (`openOmeZarrMultiscaleGroup`,
  `src/zarr/omeZarrLoader.ts`) as a `SpatialDataLabelsReader`, the reader
  SpatialData labels use: chunks are traced in the Zarr decode workers and
  joined across chunk edges, and rings are cached while their chunks are. The
  view's bbox is converted to label pixels by the image's extent over the
  label image's (`labelElements`), or by the pixel size the mask records
  when there is no image, and the rings back to micrometres. Labels
  no cell has are skipped before rings are joined. A label TIFF opens with
  `openTiffLabelLoader` and `tiffLabelOutlineReader`
  (`src/datasets/tiffLabels.ts`) and is read the same way. The format comes
  from `attachedLabelsFormat` (`src/datasets/segmentationSource.ts`):
  `labelsFormat`, else the name, else OME-Zarr.
- **Polygon labels.** Parquet, GeoJSON and WKT `labels` are read once, whole,
  by the imported-segmentation reader in its worker
  (`readVectorSegmentationInWorker`), in micrometres: with
  `labelsCoordinates` (by default `coordinates`) `image-pixels`, scaled by
  the image's pixel size, so the read waits for the image to open and fails
  with it. Polygons already in micrometres do not wait: the image, when there
  is one, only gives the placement warning, once it has opened.
  `resolveLabelPolygons` then matches polygon IDs to
  cells (`matchPolygonCells`, `src/datasets/annDataLabelPolygons.ts`): by
  `labelColumn`, else by whichever of the obs names, the instance key and the
  obs columns named like labels or IDs holds the most IDs, compared as text
  (numbers as whole-number text). `meta()` reports `cellBoundaries` for
  polygons without reading them; a file that matches no cell throws from
  `elements(bbox)`, and a failed read is tried again at the next load.
  `elements(bbox)` returns the matched cells whose polygon bounds meet
  `bbox`, keeping element objects for reuse across viewport requests.
  `H5AD_PLATFORM_ADAPTER` loads boundaries while `Cell boundaries` is on, and
  points get outlines only then.
- **Not used.** A Visium table keeps its own tissue image, and other platforms
  their own; the entry's image is then ignored, with a Fallbacks notice.

For a SPCOX section, opening the image costs three requests (about 15 KB)
before the cells are placed, which also applies to each collection preview,
and the image row shows about 2.7 s after the link opens.

## Feature Read Paths

| Feature                 | Path                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cell rendering          | Points from `overview()`, at most 5 px in radius at the full view (`pointSizeFullViewScale: 0.5`), less above 20,000 cells (by the square root of the count, 0.7 px for a million), doubling per zoom level up to the usual cap. Every cell is drawn once the view keeps still for 200 ms; while it pans or zooms, a fixed-rank sample sized to the performance budget's `overviewRenderCellLimit`, so frames do not draw a million points |
| Selected-gene colouring | `geneExpression(bbox, genes)` scans cells in the bbox in obs order, reads per-cell counts for the requested genes, and sums them for multi-gene signatures                                                                                                                                                                                                                                                                                 |
| Annotations             | `annotations({ groupId })` on demand when an annotation set is loaded                                                                                                                                                                                                                                                                                                                                                                      |
| Embeddings              | `embeddings({ kind })` re-reads the selected obsm matrix                                                                                                                                                                                                                                                                                                                                                                                   |
| Metadata colouring      | `metadataTrackValues(trackId)` for the selected track when `Cell color` is Metadata (`useCellMetadataTrackValues`), including a shared link that opens that way                                                                                                                                                                                                                                                                            |
| Selected-cell profile   | `matrix([cellId])` over all genes, summarized by `summarizeRoiGeneExpression`                                                                                                                                                                                                                                                                                                                                                              |
| ROI cells               | `cells(bbox)` bbox scan plus point-in-polygon for lassos                                                                                                                                                                                                                                                                                                                                                                                   |
| ROI gene stats          | 32-cell preview, then up to 10,000 cells (an even sample of a larger ROI)                                                                                                                                                                                                                                                                                                                                                                  |
| Plots panel             | `geneValues(genes)`: every cell of each gene. In memory, one scan; over HTTP or by range, a CSC column per gene, the dense chunks that hold the gene (all of a dense `.h5ad` `/X`, in bands of whole cells), or all of a CSR `X`                                                                                                                                                                                                           |

Gene colouring, the selected-cell profile, ROI gene stats and the Plots panel
read the [chosen matrix](#other-expression-matrices): `/X` unless the table
has more and another is chosen.

Transcripts, nucleus boundaries, and ROI transcript export are
disabled by `H5AD_PLATFORM_ADAPTER` (`src/features/app-shell/platformAdapter.ts`).
The Magic Lens reads the ROI cells and ROI gene stats rows above for the
cells under it (up to 25,000). Its card counts up to 10,000 genes ("10,000+"
when there are more) and has no transcript total, as the table has no
transcript count per cell.

The Plots panel holds reads over HTTP to a budget ([plan 22-D7](../plan/phases/22-plots-panel.md)),
counted as the values and indices a read decodes. A CSR `X` reads all of
itself for any gene, so a table with more than about 4.2 million stored
values (32 MiB of float32 values and int32 indices) asks before reading, and
one with more than about 33.5 million is refused. A dense `X` reads every chunk that holds a gene:
chunked by gene, one chunk; in zarr's default chunks for a large table, 64
chunks of 1,969 × 406 values per gene, about 195 MiB. CSC reads only each
gene's column. See [Choosing CSR or CSC](../h5ad-reference.md#choosing-csr-or-csc).

## Sections Of One Table

`<table URL>#obs.<column>=<value>` opens one section of a table that holds
several: the rows whose obs `column` holds `value`
(`src/datasets/annDataSections.ts`; the user side is in
[Sections Of One Table](../dataset-collections.md#sections-of-one-table)).

- **Detection.** `detectAnnDataSection` detects the table's own URL, as
  `.h5ad`, AnnData Zarr or Icechunk, and returns it with `section` set and
  `baseUrl` the section's URL. A split (`#obs.<column>` with no value) as
  `dataset=`, or a section of a table that is not AnnData, stops with an
  error naming the problem.
- **One read.** The section's `AnnDataH5adDataset` holds the table's cached
  dataset (`cachedSpatialDataset(tableUrl)`, retained while held) and builds
  its base from the table's (`withSection`): its rows' cell IDs,
  coordinates, depths and obs columns, with label counts and number ranges
  over its rows. The matrix and obsm stay the table's and are read by the
  table's rows (`section.rows`): `matrix()` and `geneExpression()` map each
  cell to its table row, `geneValues()` keeps the section's rows of the
  table's read and renumbers them, and `embeddings()` reads the whole obsm
  matrix and keeps the section's rows. Disposing a section lets go of the
  table; the table's H5 file worker is the table's to close.
- **Depths.** A section's cells keep their third obsm `spatial` column only
  when it varies within the section; cells of one plane have none.
- **Splitting.** `sectionColumns()` lists the label columns with 2 to 500
  values that rows hold (a categorical's unused categories are not counted),
  and the number columns named like section columns
  (`SECTION_COLUMN_NAMES`) with 2 to 500 distinct finite values, as anndata
  stores whole-number IDs, with how many sections each gives; those named like
  section columns come first. The Cells section's `Open N Sections` link
  (`useSectionColumns`, `sectionSplitLink`) reads them once the table is open.
  `sections(column)` gives each value's cell count and depth: a numeric obs
  column matching `/^z(_|$)/i` (`z`, `z_um`) shared by the section's cells,
  else their shared third obsm `spatial` column.
  `loadDatasetCollection` (`src/datasets/annDataSectionCollection.ts`) turns
  them into a collection when `collection=` names a table.
- **Visium.** A table with a Visium layout is refused: its sections are its
  libraries.

## Diagnostics

`Diagnose Dataset` (`runDatasetDiagnostics`, `src/data/datasetDiagnostics.ts`)
checks an AnnData table in rows of their own. The first is the file or store:
`h5ad-file` (the host answers Range requests; a warning, not a failure, for a
file of up to 300 MiB, which is downloaded whole), `anndata-zarr-store` or
`icechunk-repository` (the store opens and the first chunk of `/X` reads). The
schema rows follow (`src/data/annDataDiagnostics.ts`). A row that did not pass
shows its message in the Diagnostics panel, and every row's is in the
downloaded report. A row that could not be made says "Not checked": it passes
where the host had nothing to read (no folder listing), and warns where an error
stopped it.

| Row                   | Reports                                                                                                                                                                   | Warns or fails                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anndata-schema`      | Where the table was read, and the root `encoding-type` and `encoding-version`                                                                                             | Warns for a root encoded as anything but `anndata`. A root with no `encoding-type` (anndata before 0.8) passes                                                                          |
| `anndata-matrix`      | `/X`: dense, CSR or CSC, shape, element type, stored values and their share, chunks of a dense Zarr array, and whether it is read whole at load or sliced per request     | Fails when `/X` is missing, not a matrix, a sparse group without `shape`, `data`, `indices` or `indptr`, or has an `indptr` of the wrong length. Warns for the two cases below it       |
| `anndata-dimensions`  | The rows and columns of `/obs` and `/var`, and that `/X` is observations × variables                                                                                      | Fails when a dataframe has no index the reader finds, or the shapes differ                                                                                                              |
| `anndata-index`       | Whether the obs and var names are unique, for up to 20,000 each; a larger index is "not checked"                                                                          | Warns for repeated or empty names, which the viewer renames (`-2`, `-3`, `obs-<row>`), so the IDs it shows differ from the file's                                                       |
| `anndata-raw`         | `/raw/X`: encoding, shape, and its var count, against `/var`'s                                                                                                            | Warns when its rows are not the table's, `/raw/var` does not match its columns, or is missing and the table's gene names do not fit                                                     |
| `anndata-layers`      | Each layer under `/layers` with its encoding and shape (the first 10)                                                                                                     | Warns for a layer that is not observations × variables                                                                                                                                  |
| `anndata-coordinates` | The `obsm` matrices, which one places the cells (the manifest's `coordinateKey`, else the first of `X_spatial`, `spatial`, `X_umap`, …), and a third column read as depth | Fails when none fits (a matrix named like an embedding with the wrong rows is named as skipped), or the manifest's key is missing or the wrong shape. Cells placed by an embedding pass |
| `anndata-visium`      | Only with `uns/spatial`: each library's images and scale factors, the obs columns `in_tissue`, `array_row`, `array_col`, and how the spot scale is found                  | Warns for an image with no `tissue_<kind>_scalef`, several libraries with no library column, or coordinates that are not `spatial` or `X_spatial`, so `uns/spatial` is not read         |
| `anndata-walk`        | What the open reads: groups, arrays, requests and bytes                                                                                                                   | Warns above the limits [below](#walk-size)                                                                                                                                              |

The two warnings of `anndata-matrix` are the viewer's own refusals of an
all-gene read (a selected cell's profile, ROI gene statistics):

- A dense Zarr or Icechunk `/X` whose chunks put one cell in over 256 MiB of
  values (`DENSE_ZARR_CELL_PROFILE_MAX_BYTES`), counted as
  `throwIfDenseCellProfileOverBudget` does. The hindlimb atlas, 125,955 cells
  by 12,963 genes in chunks of every cell by 10 genes, reads 1,297 chunks and
  6.1 GiB for one cell; chunked by cell it reads one chunk. The message names
  the chunk shape and the `write_zarr` chunks that allow profiles.
- A CSC `/X` read in slices: any Zarr or Icechunk one, and an `.h5ad` over 300
  MiB whose `/X` decodes to more than 300 MiB. A CSC `.h5ad` read whole is
  fine.

### What Is Read

- **An `.h5ad` file** is opened by range in an H5 file worker
  (`h5adSchemaRows`, `src/data/annDataSchemaSources.ts`), as the viewer does
  for a file over 64 MiB, walking the paths the reader walks (`X`, `obs`,
  `var`, `obsm`, `uns/spatial`, `uns/spatialdata_attrs`, `uns/*_colors`). It
  then walks
  `layers`, `raw/X` and `raw/var` (as the viewer does when one is asked for),
  reads one value of `/X` (of `/X/data` when sparse) for its element type,
  which the HDF5 tree does not hold (not for a dense `/X` over 300 MiB, which
  may be in one chunk of any size), and the names of an index of up to
  20,000. A host that does not answer Range requests leaves the schema
  unchecked, since reading it would download the file; the `h5ad-file` row has
  already said so. A file over 64 MiB that cannot be opened by range fails, as
  the viewer's read would; a smaller one warns, as the viewer downloads it
  instead.
- **An AnnData Zarr store** is read from the store the check opened, with the
  obsm names the viewer probes for, and nothing beyond its metadata and an
  index of up to 20,000 names. A store with consolidated metadata holds every
  group and array. One without is walked as the viewer walks it, which leaves
  out `raw` and `layers`, so they are looked for with about four requests each,
  up to 8 layers, named by the host's folder listing; with no listing the
  layers row says "Not checked", as does the Visium row for the libraries
  under `uns/spatial`.
- **An Icechunk repository** is read from its snapshot, which holds every
  node's metadata, so there are no requests. An index of virtual chunks is read
  through them.

### Walk Size

`anndata-walk` says how many groups and arrays the open visits and what it
costs, and warns where it is out of line with the files measured.

- **An `.h5ad` file** reports the groups and datasets walked, the range
  requests (the first, which reads the start of the file, included) and bytes
  the walk took, and the requests that looked for layers and raw. It warns
  above 50 requests or 32 MiB. The whole loads of the files measured, `/X` and
  the obs columns included, took 14 to 23 requests and 8.4 to 26.7 MB
  ([Range Reads](../plan/phases/07-h5ad.md#range-reads-2026-11-17)), so a walk
  alone above twice the requests or the largest bytes is slow for another
  reason: many objects, or object headers spread through the file. A file up
  to 64 MiB is downloaded whole by the viewer; the row then gives what a range
  read of it would take. A file of up to 1 MiB is read whole in the first
  request.
- **An AnnData Zarr store** reports whether its groups and arrays came from
  consolidated metadata, in the requests counted, or from a walk, with the
  folder listing that named `obsm`, `uns` and `uns/spatial` or, with none, the names
  probed. It adds the arrays the viewer reads at load (obs and var columns, the
  coordinates it picks, `/X/indptr` and the Visium scale factors) and their
  chunks, from the array metadata: an upper bound, as not every var column is
  read. It warns when the walk's requests and those chunks together are over
  500, about twice the 230 requests or so that walking the hindlimb store's 110
  groups and arrays took (1.2 to 1.8 s,
  [Zarr stores](../plan/phases/07-h5ad.md#anndata-zarr-stores-2026-11-14)).
- **An Icechunk repository** reports the nodes its snapshot lists, and the
  same arrays and chunks, each array through a chunk manifest, with the same
  limit.

## Source Files

| File                                            | Role                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| `src/datasets/datasetFactory.ts`                | URL check, `HEAD` probe, lazy construction                          |
| `src/datasets/h5adDataset.ts`                   | Both backends, HDF5 layout parsing, all dataset methods             |
| `src/datasets/annDataSections.ts`               | Section and split URLs (`#obs.<column>=<value>`)                    |
| `src/datasets/annDataSectionCollection.ts`      | `collection=` for a table: one dataset per section                  |
| `src/features/app-shell/useDatasetLifecycle.ts` | `loadAnnDataOverview` first-paint sequence                          |
| `src/features/app-shell/platformAdapter.ts`     | `H5AD_PLATFORM_ADAPTER` feature gating, `isAnnDataPlatform` routing |
| `src/features/cells/useCellDetailWorkflow.ts`   | Selected-cell gene profile                                          |
| `src/features/roi/useRoiWorkflow.ts`            | ROI cells and gene statistics                                       |
| `src/features/errors/loadErrorModel.ts`         | User-facing messages for H5AD errors                                |
| `src/data/datasetDiagnostics.ts`                | Diagnostics: detection, the file or store check, then the schema    |
| `src/data/annDataDiagnostics.ts`                | Schema rows: what each reports, warns on and counts                 |
| `src/data/annDataSchemaSources.ts`              | The table's tree by range, from Zarr or Icechunk; request counts    |

## Errors

| Error                                        | Cause                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `H5adReferenceFileUnavailableError`          | File is over 300 MiB, has no readable reference, and its host does not answer Range    |
| `H5adAllGeneCscMatrixUnsupportedError`       | All-gene read (selected-cell profile, ROI gene stats) on a CSC matrix read lazily      |
| `H5adDenseCellProfileOverBudgetError`        | All-gene read on a dense Zarr `/X` whose chunks put one cell in over 256 MiB of values |
| "Expected H5AD /obs/... to contain strings." | An obs dataset is neither numeric nor string                                           |
| "The table has no /raw/X. It has …"          | A read names a matrix the table lacks; "has no layers or raw/X" when it has none       |

## Known Limitations

- `Clear Annotations`, or a metadata track's `x`, also drops the tracks read
  from `obs`; reload the dataset to get them back.
- Diagnostics do not check the `.h5ad.json` reference, and read an `.h5ad`
  file's schema only by range, so not on a host without Range support.
- A file up to 64 MiB, or on a host without Range support, is downloaded
  whole before anything renders.
