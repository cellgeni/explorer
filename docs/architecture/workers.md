# Workers

Part of [Architecture](../architecture.md).

- `tileDecode.worker.ts`
  - Created by: `TileDecodeWorkerPool` (see below)
  - Purpose: Decode TIFF tiles into samples (RGB into bitmaps), into
    auto-contrast samples, or into Cell Query's per-cell sums; decode and trace
    label TIFF tiles
- DuckDB-WASM worker
  - Created by: `src/data/duckdb.ts`
  - Purpose: One per DuckDB client. `duckdbHttp.worker.ts` installs the
    presigned-read adapter, then loads DuckDB's own worker script. One
    worker loads WebAssembly at a time (`duckDbLoadTurn`): a client's start,
    from DuckDB's module to its `httpfs` and `parquet` extensions, waits for
    the one before, as does a `spatial` load. Two workers fetching DuckDB's
    module at once can have Chromium abort one fetch
    (`ERR_CACHE_WRITE_FAILURE`), and a worker loading `parquet` while
    another started crashed Chromium's renderer on CI's Linux runner (a
    Xenium run starts two clients together). DuckDB's worker compiles its
    module with no catch, so the wrapper answers a start whose fetch failed
    with the failure, and `createDuckDbClient` rejects with it instead of
    waiting for ever
- `zarrDecode.worker.ts`
  - Created by: `ZarrDecodePool` (see below)
  - Purpose: Decode OME-Zarr chunks into tiles' samples or Cell Query's per-cell
    sums; trace SpatialData labels; run zarrita codecs for main-thread reads
- `h5File.worker.ts`
  - Created by: `src/data/h5WorkerFile.ts`
  - Purpose: One HDF5 file each: small H5AD and the standard Visium matrix
    whole; larger H5AD, Xenium and Visium HD by range
- `cellsOverview.worker.ts`
  - Created by: `readCellsOverviewInWorker`
  - Purpose: The Xenium `cells.parquet` overview: fetch and decode its columns
    (one per read)
- `spatialDataShapes.worker.ts`
  - Created by: `readSpatialDataShapesInWorker`
  - Purpose: SpatialData `shapes.parquet` files and MERSCOPE cell boundaries:
    decode them into transferred shape columns (one per read)
- `merscopeTable.worker.ts`
  - Created by: `readMerscopeTableInWorker`
  - Purpose: MERSCOPE `cell_by_gene.csv` and `cell_metadata.csv`: fetch, gunzip
    and parse them (one per read)
- `merscopeTranscripts.worker.ts`
  - Created by: `readMerscopeTranscriptsInWorker`
  - Purpose: MERSCOPE `detected_transcripts.csv`: stream it, gunzipped when
    gzip, into transferred point columns sorted into a grid (one per read)
- `cosmxTable.worker.ts`
  - Created by: `cosmxReadersInWorker`
  - Purpose: CosMx count matrix, metadata and FOV positions streamed into a
    table, or the polygons file into shape columns (one per read)
- `featureBarcodeMex.worker.ts`
  - Created by: `readFeatureBarcodeMexInWorker`
  - Purpose: A standard Visium MEX matrix folder: fetch, inflate and parse it
    into CSR arrays (one per read)
- `ateraScan.worker.ts`
  - Created by: `AteraScanPool` (up to four, for one scan)
  - Purpose: Atera's Read All Genes in the 3D selection view: decode runs of
    `transcripts.zarr.zip` chunk files fetched on the main thread, keeping
    the selection's rows of `location` and the other arrays' values at those
    rows (`src/datasets/ateraTranscriptScan.ts`)
- `zipEntry.worker.ts`
  - Created by: `readZipEntryInWorker`
  - Purpose: One zip entry, a MERSCOPE `.vzg` image pyramid: fetch and inflate
    it (one per read)
- `visiumHdSegmentationIndex.worker.ts`
  - Created by: `readVisiumHdSegmentationIndexInWorker`
  - Purpose: Visium HD segmentation GeoJSON, piped from the main thread: parse
    it into index columns (one per read)
- `vectorSegmentation.worker.ts`
  - Created by: `readVectorSegmentationInWorker`
  - Purpose: An image's imported GeoJSON, WKT or Parquet segmentation, by URL or
    picked file: parse it into shape columns (one per read)
- `plotStats.worker.ts`
  - Created by: `createPlotStatsSession`
  - Purpose: The Plots panel's numbers: one dataset's rows, the plotted groups,
    up to 128 MiB of gene values, and gene against gene's bins and gate (one per
    dataset)
- `cellQuery.worker.ts`
  - Created by: `createCellQuerySession`
  - Purpose: The Cell Query panel's columns by cell (genes joined from the
    matrix's rows), its matching, sorting and the table's values (one per
    dataset)
- `neighbourhood.worker.ts`
  - Created by: `createNeighbourhoodSession`
  - Purpose: The Plots panel's neighbourhood matrix: one dataset's cell IDs and
    positions, the neighbour pairs of the last radius, the exact values, and
    the shuffles, alone or shared out among its shuffle workers (one per
    dataset)
- `neighbourhoodShuffle.worker.ts`
  - Created by: `createNeighbourhoodSession`
  - Purpose: One block of the neighbourhood matrix's shuffles at a time, on
    the pairs the neighbourhood worker sends it through a port of its own (up
    to the device's shuffle workers, with the neighbourhood worker)
- `distinctColors.worker.ts`
  - Created by: `colourCellsApartInWorker`
  - Purpose: `Cell color` › Distinct: one set of cells' positions, their
    neighbours within the reach and a colour for each (one per run)
- `outlineDetail.worker.ts`
  - Created by: `createOutlineDetailSession`
  - Purpose: Large outline sets simplified for the zoom: each set's rings,
    copied in once, simplified and cut into triangles per half zoom level (one
    per page)
- `segmentation.worker.ts`
  - Created by: `createSegmentationWorkerClient`
  - Purpose: Segment Region (plans 45 and 46): normalises and merges a
    region's channels into the model's inputs, keeps the network's output
    for the last run (Cellpose-SAM's flows, or StarDist's candidates above
    a probability of 0.1), and computes, traces and filters its masks for
    each change of thresholds (for StarDist, non-maximum suppression and
    the polygons drawn as labels); on a Xenium or Atera run, fills the
    run's outlines in the region and matches each mask with them (one while
    the group has a run)
- `cellpose-js`'s inference worker
  - Created by: `createCellposeSegmenter`, through `cellpose-js`
  - Purpose: Cellpose-SAM on ONNX Runtime Web's WebGPU backend: tiles,
    runs and averages the network and returns its output (one while a
    segmenter is open). The region's tiles are read and decoded by the tile
    decode pool and `ZarrDecodePool`, as the viewer's are
- `stardist.worker.ts`
  - Created by: `createStardistSegmenter`
  - Purpose: StarDist (plan 46) on ONNX Runtime Web's WebAssembly backend:
    downloads or reads the model from `soe-segmentation-models` and checks
    its SHA-256, pads the region's input, runs the network on CSBDeep's
    tiles and returns the candidates above the floor (one while a segmenter
    is open; `Cancel` ends it). ONNX Runtime runs on up to four threads
    where the page is cross-origin isolated, one elsewhere
- `python.worker.ts`
  - Created by: `PythonSession`
  - Purpose: The Python console: Pyodide and NumPy from the build's `pyodide/`
    folder, running inputs one at a time; Python's reads block on the main
    thread's replies (one per tab)

## Decode Workers

The decode workers run in pools, each started with its first request and
holding up to its size, where `cores` is `navigator.hardwareConcurrency`:

- Tiles (`sharedTileDecodePool`)
  - Workers: `min(4, cores)`
  - Used for: Every TIFF tile cache, whatever its channel and plane
  - Ends: With the page
- Strips (`sharedStripDecodePool`)
  - Workers: `min(4, cores)`
  - Used for: Bands of stripped TIFF levels, label TIFFs, and tiles of OME-TIFF
    z-stacks (3D)
  - Ends: With the page
- Auto-contrast
  - Workers: 1 per run
  - Used for: TIFF tile samples for one channel's window
    (`morphologyContrast.ts`)
  - Ends: With the run, or on abort
- Zarr (`sharedZarrDecodePool`)
  - Workers: `min(3, max(1, cores − 1))`
  - Used for: OME-Zarr tiles, zarrita codecs for main-thread reads, SpatialData
    label tracing
  - Ends: With the page
- Cell Query (`cellImageMeasurer.ts`)
  - Workers: `min(4, max(1, cores − 2))` tile and as many Zarr
  - Used for: Per-cell image measurements (Cell Query, and the cells of a
    segmentation, plan 34), kept apart from the canvas's pools
  - Ends: When nothing is being measured

So on six or more cores up to 20 decode workers can run at once: 4 for tiles,
4 for strips, 1 for an auto-contrast run, 3 for Zarr and 8 for Cell Query.

An H5 file worker gets the downloaded bytes by transfer (H5AD up to 64 MiB,
standard Visium), writes them into its own h5wasm file system, and answers
reads by path. Before a read by path, Keep CSR or a Browse File preview, it
checks the dataset's filters: a plugin filter's plugin (h5wasm-plugins, built
for this h5wasm) is fetched from the build's assets and written to h5wasm's
plugin folder once a worker, and a plugin filter with none is refused
(`src/workers/h5FilterPlugins.ts`), as h5wasm reads its chunks as zeros. The Xenium H5 fallback, the Visium HD filtered matrices,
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

A SpatialData points worker (`spatialDataPoints.worker.ts`) reads every
Parquet part of a points element the same way, each part fetched by URL or
handed over slice by slice. It reads the footers first and stops past the
row limit, then decodes x, y, z, feature and instance into typed columns
sorted into a grid, all transferred. The dataset keeps them and answers
exact, density and estimate reads by box on the main thread, visiting only
the grid cells in the box. For an element past the row limit the same
worker reads every footer (`survey`), sending back each row group's x and y
range, and then, per view, the row groups the view meets
(`read-row-groups`), each as columns sorted into a grid of its own.

The MERSCOPE table and transcripts, MEX matrix and zip entry workers each fetch their files
themselves and send back progress messages, then the result by transfer. The
Visium HD segmentation index worker fetches nothing: the main thread fetches the
GeoJSON, so custom fetchers and the full-file budget apply, and hands its body
over chunk by chunk. Each ends once it has answered, or on abort. With a custom
fetcher (except the segmentation index), with no `Worker`, or if the worker
fails to run, the same reader runs on the main thread. See
[MERSCOPE](../modalities/merscope.md), [Standard
Visium](../modalities/visium.md) and [Visium
HD](../modalities/visium-hd.md#caching-and-workers).

The one-shot readers (the cells overview, shapes, MERSCOPE table and
transcripts, MEX matrix, zip entry and imported segmentation workers) share `runWorkerOnce`
(`src/workers/runWorkerOnce.ts`). It posts the request, ends the worker on the
answer, a reported error or an abort, and reads on the main thread when the
worker fails to run; the cells overview rejects instead. Each reader's wrapper
(`merscopeTableWorker.ts` and the like) says which messages mean what and keeps
its `new Worker(new URL(...))` call, which Vite needs in the file that creates
the worker. Abort errors come from `src/utils/abort.ts` (`abortError`,
`throwIfAborted`, `isAbortError`).

A worker reports a caught error as `workerErrorFields` writes it
(`src/workers/workerError.ts`): its message, its name, and for a private
bucket's refusal whether new credentials are the fix. `errorFromWorker`
rebuilds it on the page, an `S3AccessError` where it was one, so a worker's
read that needs credentials is titled "Private bucket needs credentials", as a
read on the page is. `runWorkerOnce`, the H5 file worker and the Visium HD
segmentation index worker rebuild through it.

Before its first request, `runWorkerOnce` and the H5 file worker give the
worker the page's private bucket routes (`connectS3Access`) and the registered
zip folders (`connectZipFolders`, `src/data/zipFolder.ts`), posting the folders
again when they change. Each worker that reads dataset files takes both
(`acceptS3Access`, `acceptZipFolders`), so a file of a zipped run is read from
its zip there as on the page.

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
[plan 22](../plan/phases/22-plots-panel.md).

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
columns again. See [plan 23](../plan/phases/23-cell-query.md).

Distances to classes (plan 33-D3) are columns the query worker works out
itself. With the first one it is sent the overview's positions, one
`Float64Array` per axis, and a `nearest-distance-column` request carries the
chosen classes' cell IDs. `nearestTargetDistances`
(`src/features/neighbourhood/neighbourSearch.ts`) builds a k-d tree over
those cells, each node keeping the box around its cells so a search skips
nodes no nearer than its best, and finds every cell's nearest other target:
0.4 s for the Xenium demo's 1.4 million cells. Between edges (plan 33-D13)
the positions come with each cell's radius, `sqrt(area / π)`; each node also
keeps its largest radius, so the box bound less that radius still prunes. The
column's range comes back with its summary. Ticking another class makes
another column, and the hook deletes the distance columns nothing uses, as
each holds a value per cell. `Colour Cells` reads the column as a
`Float64Array` by row and makes a metadata track held by row
(`rowsCellMetadataTrack`): the colours are read by each cell's place in the
overview, and the list of an object per cell is made only if something, such
as the Python console, reads it.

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
once (`useNeighbourhoodEnrichment`), with their radii where they have areas.
A run maps each class's cell IDs to rows, then finds the pairs within the
radius with a bucket grid as wide as the radius, counting them before
storing them as adjacency lists of 4 bytes a pair, each pair once; past the
device's limit (`neighbourPairLimit` in the performance budget) it answers
with the count instead. Between edges (33-D13) the grid is the radius plus
twice the 99th percentile of the cells' radii wide, and the few larger cells
search the grid on their own, so one large cell does not widen every
bucket. The pairs are kept for the radius and measure.

The run counts the pairs by class and, where each cell is in one class,
works out the exact expectation and variance (`neighbourhoodExact.ts`,
33-D12): join-count statistics under drawing the classes without
replacement, from the class sizes, the pairs and the sum of each cell's
degree times one less, in `BigInt` over a common denominator so the
variance does not cancel away. It sends them as a `preview` at once, then
shuffles. The shuffles are cut into blocks of 10, each seeded from the run's
seed and its index (`blockSeed`), and the blocks' means and variances are
merged in block order (Chan's parallel Welford), so the matrix is the same
whoever shuffles each block (33-D11). `EnrichmentShuffler` shuffles the
classes among the labelled cells (Fisher–Yates, seeded mulberry32) and
counts again, in steps of about 100 ms, yielding to the message queue
between them with `setTimeout`, so progress reaches the panel and a cancel
or a new run is taken.

The session starts up to the device's shuffle workers
(`neighbourShuffleWorkers`: 1, 4 or 8, and never more than
`navigator.hardwareConcurrency` less one) when it starts the neighbourhood
worker, and hands it one end of a `MessageChannel` to each, so blocks and
results pass between workers and not through the page. The pairs go to a
shuffle worker once per radius: in a `SharedArrayBuffer` where the page is
cross-origin isolated (`vite` and `vite preview` send the headers; GitHub
Pages does not), copied otherwise, and then to only as many workers as
their copies fit `neighbourShufflePairBudget` (0, 80 million or 240 million
pairs). With fewer than two shuffle workers usable, the neighbourhood
worker shuffles alone. A shuffle worker that fails is dropped and its block
goes to another, or back to the neighbourhood worker. Without a `Worker`,
or after the neighbourhood worker fails, the same handler runs on the main
thread, alone.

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
instead of zarrita's row-by-row copy. Rows and single columns of such arrays
(Xenium's and Atera's transcript tiles, Atera's `cell_summary`) are copied the
same way, and a column-major chunk, as Xenium's tile arrays are, a column at a
time (`getRows`): a Xenium demo tile's five arrays (542,004 rows) took about
340 ms to assemble with zarrita's copy and about 1 ms this way. A chunk a worker cannot decode is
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
Other hyparquet reads (`Browse File`'s footer and first rows) run on the main
thread; Visium HD positions and barcode mappings are read in a worker of their
own (`src/datasets/visiumHdTablesWorker.ts`).
