# Shorter Request Chains On Load (2026-11-26)

Part of the [optimization pass](../optimization-pass.md).

Task O11, one PR per group of reads that waited for each other.

## Visium HD Bin Sizes Probed Together

[#469](https://github.com/cellgeni/explorer/pull/469). Detecting a Visium HD
folder probed its tiers one after another, three requests for 2 µm, then
8 µm, then 16 µm, and only then the eight segmented-output files
(`probeVisiumHdBins`, `datasetFactory.ts`): four rounds of requests. They
are now sent together, and their probes are still listed a tier at a time,
then the segmented outputs, so a detection error reads as before. A
manifest's own bins are still checked as listed, with the segmented outputs
probed alongside them
([Detection](../../../modalities/visium-hd.md#detection)).

There is no Visium HD folder in the fixtures, and the hosted reference is
not among this pass's agreed data, so the probes were timed on a folder of
one-byte files under the probed names, served by `scripts/range-server.mjs`
at 300 ms a request. Production builds, three runs of each, alternating:
from the first request to the host, the last request under `*_outputs/`
ended at 3.68–3.70 s before and 3.07–3.09 s after. That server answers over
HTTP/1.1, so Chromium sends six requests at a time; a host on HTTP/2 takes
all seventeen at once, and saves about three round trips.

Test: `src/datasets/datasetFactory.test.ts` holds each output probe until
released and counts the rounds: four (3, 3, 3 and 8 requests) before, one
(17) after.

## Parquet Range Reads Skip The HTTP Cache

[#472](https://github.com/cellgeni/explorer/pull/472). The second group was
to give hyparquet the Range probe's size, so that it would not send a
`HEAD` for it. Built and measured, that saved nothing on hosts that send
validators, as nearly all do: Chromium answers the `HEAD` from the probe's
cached response (in 0 ms on the demo), so the footer read started as soon
either way. From the first request to the host it started at 163–174 ms
before and 170–224 ms after on the demo, and at 915–944 ms and 918–935 ms
on the synthetic folder at 300 ms a request. Only from a host without
validators did the footer read start a round trip sooner (1.22–1.24 s to
0.94–0.95 s, in single runs). It is not adopted.

Measuring it showed where the overview's time went. hyparquet asks for a
file's column chunks together, but Chromium's HTTP cache lets one Range
request to a URL through at a time, each when the one before has its
headers. On the demo the 14 reads of `cells.parquet` went out about 100 ms
apart, and at 300 ms a request the synthetic folder's 157 went one after
another. The Parquet readers' Range requests now skip the cache
(`cache: 'no-store'`, `rangeReadsWithoutHttpCache` in
`src/data/rangeFetch.ts`), as TIFF tiles, Zarr shards and zip ranges
already did. Their `HEAD`s keep it.

Production builds of the base (`96187ad`, #469) and the branch, alternating,
three runs each, with GPU drawing. Each run opens the Xenium dataset, then
opens it again in a second tab, and times the overview's reads of
`cells.parquet` (its `fetch` requests; DuckDB's are XHR) from the first
request to the host:

| Load                                                          | Base: first   | Branch: first | Base: second  | Branch: second |
| ------------------------------------------------------------- | ------------- | ------------- | ------------- | -------------- |
| Synthetic 1.4M-cell folder, 300 ms a request, with validators | 25.55–25.66 s | 9.11–9.25 s   | 25.55–25.57 s | 8.56–8.71 s    |
| Xenium demo, hosted                                           | 3.17–3.77 s   | 3.14–3.90 s   | 3.14–4.06 s   | 2.66–3.47 s    |

- **The demo** is limited by its host's bandwidth rather than by round
  trips, so the change shows at higher latency.
- **The HTTP cache** did not make a second load faster before, since
  Chromium answered few of the overview's Range reads from it. The range
  server answered 193 of a first load's 205 `cells.parquet` requests before
  and 202 after, and 154 of a second load's 219 before and 166–174 of
  198–224 after.
- **Not timed:** the other readers given the same fetch (SpatialData
  shapes, imported vector segmentations, Visium HD's overview and barcode
  mappings). Their fixtures have one row group each.
- **Checked on the way:** after the overview, DuckDB reads `cells.parquet`
  again, one request at a time: 2.4–4.3 s on the demo and 5.5–19.9 s at
  300 ms a request. That is the ROI warm-up's query for up to 5,000 cells
  in view; on the demo the Log's "ROI warmup cells ready: 5,000 in 2.9 s"
  matched a 2.87 s span of those reads. It is not the dataset's extent,
  which outlines wait for through `dataset.meta()`: DuckDB answers
  `readXeniumExtent`'s minima and maxima from the footer's statistics
  (`EXPLAIN ANALYZE` shows no scan). Reading the extent with hyparquet
  instead was tried, and outlines on a zoomed-in link came no sooner
  (15.9–17.4 s against 15.0–17.3 s on the demo, 17.0–17.4 s against
  17.0–17.1 s on the synthetic folder at 300 ms), so it is not adopted.

Test: `src/data/hyparquetCells.test.ts` checks that the overview's reads
over HTTP send their `HEAD` through the cache and their Range requests
past it, and fails on the base. `src/data/rangeFetch.test.ts` covers the
fetch.

## AnnData Zarr Arrays Read Together

[#475](https://github.com/cellgeni/explorer/pull/475). Opening an AnnData
table read its arrays one after another (`readH5adCacheFromGroup`,
`h5adDataset.ts`):

1. the obs index's values, then its mask;
2. the var index's values, then its mask;
3. the coordinates;
4. each obs column in turn, a categorical's codes and then its categories.

From a Zarr store each array is a request, so the tiny fixture took 11
rounds after its metadata. Now the obs and var indexes are read together,
and the coordinates with the obs columns. The columns are read four at a
time, in their order, and a column's arrays together. Where reads are
started together they are still awaited in their old order, so a broken
store reports the same error.

Production builds of the base (`a4341d6`, #472) and the branch,
alternating, three runs each, with the fixtures served by
`scripts/range-server.mjs` at 300 ms a request. From the first request to
the host, to the last; both builds sent the same requests:

| Store                                      | Base: rounds | Branch: rounds | Base: last request | Branch: last request |
| ------------------------------------------ | ------------ | -------------- | ------------------ | -------------------- |
| `anndata-zarr/tiny.zarr`                   | 12–13        | 5              | 4.08–4.14 s        | 1.66 s               |
| `anndata-zarr/stack.zarr`                  | 12–13        | 5              | 4.06–4.13 s        | 1.92–1.93 s          |
| `spatialdata/image_cells.zarr` (its table) | 14           | 7–8            | 7.23–7.25 s        | 4.73–4.74 s          |

The gene search was ready at 1.74 s rather than 4.15–4.20 s on the tiny
store, and at 2.90–2.95 s rather than 5.44–5.45 s on the SpatialData
store.

- **H5AD files** read the same way. Read with h5wasm, in memory or in the
  H5 worker, their reads are taken one at a time, so nothing changes; read
  through a kerchunk or Icechunk reference, each is a request, and they go
  together as from a Zarr store (not timed).
- **Embeddings** are not read one after another. The app asks for one
  kind at a time, and an AnnData table reads only that one.
- **Lead, not taken:** for Xenium and Visium HD the analysis CSV loader
  (`loadDatasetAnalysisEmbeddings`) ignores the kind asked for, and reads
  every kind's CSV in turn, UMAP then t-SNE. Reading them together would
  not show the view any sooner where the host's bandwidth is the limit;
  reading only the kind asked for would, but the view's list of kinds
  comes from what was read.

Test: `src/datasets/h5adDataset.test.ts` holds the tiny store's requests and
answers them a round at a time: its metadata takes 3 rounds, and took 11 on
the base.

## A Xenium Gene's Arrays Read Together

[#476](https://github.com/cellgeni/explorer/pull/476). Colouring by a gene
(`selectedGeneRowsFromCellFeatureMatrixZarr`, `gex.ts`) read the zipped
matrix's feature-major arrays one after another: each array's metadata,
then the gene's pointers, its indices and its data, then the cell IDs.
From the zip each read is two round trips, the entry's local header and
then its bytes, so one gene took 14 rounds.

- **Read together now:** the three arrays' metadata; the pointers, once
  for all the genes; a gene's indices and data; and the cell IDs,
  alongside the rest.
- **Genes are still read one at a time**, since neighbouring genes often
  share a chunk, which the byte-range cache then holds for the next.
- **The matrix's own arrays** (the cell IDs and the cell-major CSC arrays),
  which the warm-up opens at load, are opened together too.

Production builds of the base (`81fa44c`, #475) and the branch,
alternating, three runs each, with GPU drawing. Each run loads the Xenium
dataset, waits until its host has been quiet for 5 s, then colours by a
gene and times until the expression line shows:

| Data                                                 | Base        | Branch      | Base: rounds | Branch: rounds |
| ---------------------------------------------------- | ----------- | ----------- | ------------ | -------------- |
| Synthetic 1.4M-cell folder, 300 ms a request, `M03a` | 5.14–5.23 s | 2.53–2.87 s | 14           | 5–6            |
| Xenium demo, hosted, `SNAP25`                        | 2.62–2.65 s | 2.30–3.66 s | 14           | 1–2            |

- **The same reads:** both builds sent the same requests (16 on the
  synthetic folder, 14 on the demo) and coloured the same cells (50,291
  and 231,404).
- **The demo:** a round trip there is about 25 ms, so the chain cost about
  0.35 s of the 2.5 s, and the rest is the host's bandwidth and decoding.
  One base run there took 14.1 s, with 17 of the load's requests still in
  flight, and is left out.
- **Lead:** every read of a zip entry is two round trips, its local header
  and then its bytes (`@zarrita/storage`'s zip store). Reading the header
  with the bytes would halve the rounds of every zipped store.

Test: `src/data/gexZarrCache.test.ts` answers each open and read a round at
a time. Two genes take 7 rounds, and took 14 on the base.

## Transcript Tiles Read Ahead (Not Adopted)

Exact transcripts (`loadTranscriptZarrViewport`, `transcriptZarr.ts`) read
the viewport's tiles from `transcripts.zarr.zip` one after another. A
version read the next two tiles while one was filtered. It read ahead only
while every tile in flight could still add all its transcripts within the
point limit, from the grid's counts per tile, so no tile was read only to
be dropped at the limit.

It made no difference on the demo. Opened at a zoomed-in view (zoom 5,
with transcripts on), three alternating runs each:

- **Time:** the exact query took 7.1–8.1 s on the base (#476) and 7.3–8.3 s
  with the tiles read ahead.
- **Same reads:** both sent the same 244 requests and drew the same 2,741
  points.
- **Why:** one tile's arrays and chunks are already more requests than an
  HTTP/1.1 host's six connections take at once, so the next tile's only
  waited their turn.

On an HTTP/2 host it might help; that was not measured.
