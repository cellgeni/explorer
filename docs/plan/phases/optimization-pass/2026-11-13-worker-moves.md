# Worker Moves (2026-11-13)

Part of the [optimization pass](../optimization-pass.md).

Since 2026-11-13 h5wasm runs only in workers, the Xenium `cells.parquet`
overview and SpatialData shapes are decoded in workers of their own,
auto-contrast decodes and samples its tiles in them, and zarrita's decompressors
and string codecs run in the Zarr decode workers. What is still on the main
thread is an [open item](../optimization-pass.md#known-gaps). The record below moved from that
item when the plan was split.

h5wasm for H5AD, the Xenium H5 fallback and the standard Visium matrix moved to
H5 file workers (2026-11-13). On the Xenium demo a Cell card's H5 fallback
(worker fetch, open in 1.35 s, first cell read in 1.2–1.3 s) left no main-thread
task over 50 ms. A first version that fetched on the main thread still left a
255 ms task joining the body and a 720 ms one after it. The Xenium
`cells.parquet` overview moved to a cells overview worker (2026-11-13). CPU
profiles of the demo's load to the first overview draw (production builds,
headless Chromium, two runs each): hyparquet code took 1.63–1.67 s of
main-thread time, in stretches of up to 861 ms, before the change; after it,
building the cells from the transferred columns takes 54–59 ms and nothing
before the overview commit runs over 156 ms. Read in the page (dev build), the
columns took 66 ms to receive and 107–180 ms to turn into cells, against 324–358
ms for the old per-row parse. Auto-contrast moved to workers (2026-11-13).
Profiles of the demo's load until its four channels are auto-contrasted (same
setup): the OpenJPEG codec took 540–559 ms of main-thread time, in stretches of
up to 634 ms, before the change, and none after it; the auto-contrast module
itself takes 23–44 ms. Read in the page (dev build), one focus channel went from
a 140–165 ms task to none, about 40 ms slower end to end for starting the
worker. zarrita's codecs moved to the Zarr decode workers (2026-11-13). CPU
profiles (unminified production builds, headless Chromium, one or two runs
each): colouring the SpatialData Visium table by a gene spent 291–304 ms in
blosc on the main thread before and none after; loading the SpatialData Xenium
table spent 227–231 ms decoding strings before and none after; and on the Xenium
demo, from load to a gene's colours, the codecs (47–50 ms) and zarrita's copy of
the cell IDs (one 124–127 ms task) left the main thread, which now spends 10 ms
in zarrita. On the heart H5AD reference, served locally, zarrita's main-thread
time while loading fell from 90–113 ms to 47–51 ms, and a 94–98 ms task went.
The table code that uses the decoded arrays still runs on the main thread, for
both H5AD backends: the CSR scan for a gene (230–270 ms on the Visium table) and
the per-cell metadata (about 200 ms for 73,579 cells). SpatialData shapes moved
to a worker (2026-11-13). Profiles of the 598,222-cell 460-plex zip loading
until the gene search is ready, served from a local mirror of the byte ranges
the app reads (unminified production builds, headless Chromium, two runs each):
the SpatialData dataset code and hyparquet took 4.7–4.8 s of main-thread time,
in stretches of up to 4.5 s, before the change, and 116–126 ms after it; the
loads finished in 15.4–15.8 s instead of 20.2–20.3 s, with pixel-identical
boundaries. Most of the old time was per-shape objects, not the WKB parse (1.3 s
in Node): with 600,000 shape objects and rings on the heap, building the id
`Map` took 1.5 s and matching the table rows 1.1 s, against about 150 ms for the
same `Map` in an idle page. The AnnData table code then took 5.9–6.4 s of the
same load (2026-11-13, profiled with GPU rendering so that drawing could not
overlap it): 2.6–2.7 s counting the distinct values of the `cell_id` and
`segmentation_method` string columns, and building a metadata object per cell
for every caller of `overview()`, which ran five times (0.6–1.4 s each, timed in
the page). The same work in an idle page takes about 100 ms: large `Set`, `Map`
and object builds are 10–25 times slower during the load. Now the count stops
past 10,000 distinct values, `overview()` is built once per placement with each
cell's metadata read when the Cell card shows it, SpatialData waits for the
table read rather than for `overview()`, and Atera reads its two overview
columns by row. `h5adDataset` takes 0.71 s, the longest busy stretch fell from
about 4.0 s to 0.43–0.51 s, and the load reached the gene search in 5.9–6.3 s
instead of 12.8–13.5 s, with the same Cell card and annotation sets. Categorical
columns now keep their codes instead of a label per row (2026-11-13), which took
15–18 ms for each of the six here: `h5adDataset` went from 719–725 ms to 639–643
ms. Still on the main thread: making the cell IDs unique (about 240 ms in one
task, a `Map` of all 598,222), converting numeric columns to number arrays
(110–145 ms over 20 columns), counting the distinct values of string columns
(about 110 ms), and the CSR scan for a gene.
