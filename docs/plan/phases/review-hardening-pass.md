# Review And Hardening Pass (2026-11-28)

A review of security, transport, feature consistency and performance,
following an external review plan (R0–R5), with fixes in small commits. The
plan's findings S1–S7 came from an older snapshot; each was checked again
against this checkout before any change. This file holds the pass's
findings, parity matrix, transport map and measurements; decisions are in
[decisions.md](../decisions.md#412-access-credentials-in-addresses-review-2026-11-28)
and open work in [open-items.md](../open-items.md).

- [x] The pass stays open until its remaining items are done or moved to the
      open items (see [Remaining](#remaining)): moved on 2026-11-28.

## Baseline (R0)

- Commit `e79cfade` (main after #503), macOS 26, Node 25.8.1, Python 3.14.7,
  Playwright 1.65.1 (Chromium 159, Firefox 159, WebKit 27.2). CI runs Node
  26 on Ubuntu 26.04.
- `npm run format:check`, `lint`, `typecheck` passed; `npm test` passed
  4,460 tests in 98 s; `vite build` passed. The start screen preloads the
  `app` chunk (1,471 kB, 451 kB gzip) and its vendor chunks.
- `npm audit --omit=dev` and `npm audit`: 0 vulnerabilities (2026-11-28).
  The plan's audit had failed with HTTP 403, so the status was unknown.
- Smoke tests: Chromium 34/34. Firefox and WebKit had never been run; see
  [Browsers](#browsers).
- Python console: needs WebAssembly JSPI (`pythonSupported`); a browser
  without it shows `PYTHON_UNSUPPORTED_MESSAGE`. All three Playwright 1.65
  engines have JSPI (`WebAssembly.Suspending`), so the console runs in each
  (checked by the cross-browser Python test, `2c042640`).

The O1–O22 optimisations recorded in the
[optimization pass](optimization-pass.md) were kept; nothing here repeats
them.

## Findings

Status: **fixed** (commits named), **open**, **limitation** (a hosting,
data or format limit the code cannot remove; documented), **latent** (no
current caller is affected). None of S1–S7 was disproved: each still held
at `e79cfade`, though S5 and S7 in a narrower form than the plan gave (S5:
history only, the worker was already separate; S7: the audit was clean,
only unrun). T9, C6 and the second half of T8 were found during the pass.

| ID  | Pri | Finding                                                                                                                                                                                                 | Status                                                                       |
| --- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| S1  | P1  | Links, history entries and Copy Link held whole signed addresses (`formatShareableState`).                                                                                                              | fixed `396daa76`                                                             |
| S2  | P1  | The IndexedDB byte-range cache keyed ranges by the whole URL, signatures included, and kept their bytes.                                                                                                | fixed `9eb92545`, `22e70e6d`                                                 |
| S3  | P2  | `urlWithoutCredentials` left user names and passwords, and addresses nested in a query, in place.                                                                                                       | fixed `396daa76`                                                             |
| S4  | P1  | `readZipEntry` allocated `entry.size` from the central directory with no bound; the directory was not checked against the archive's length (a 122-byte archive could ask for 2 GiB).                    | fixed `84bdfd99`                                                             |
| S5  | P2  | Python runs user code in a same-origin worker; history is kept in localStorage with no way to stop or clear it.                                                                                         | fixed in part `f19eb67f`; same origin: limitation                            |
| S6  | P2  | No Content Security Policy; GitHub Pages cannot send headers.                                                                                                                                           | documented `e2a9c5bf`; meta policy in every build `c739db24`                 |
| S7  | P2  | Dependency audit status unknown (the plan's run failed).                                                                                                                                                | fixed `88712e3d`                                                             |
| S8  | P2  | The app is served from `cellgeni.github.io`, an origin shared with every cellgeni project page: they can read its localStorage, IndexedDB and a tab's sessionStorage.                                   | limitation, documented `e2a9c5bf`                                            |
| T1  | P2  | Whole-file reads on a `200` reply to a Range request with no byte bound: Parquet footer cache, H5 worker opens that are not `rangeOnly` (Xenium and Visium HD matrices, `feature_slice.h5`), hyparquet. | fixed `493a9acc`, `ef0fa561`, `6e00eec9`                                     |
| T2  | P2  | Only the zipped-store reader checked a range reply's `Content-Range`; others accepted a body of the right length from the wrong offset, and several a clean short body.                                 | fixed `da28fa93`, `84bdfd99`, `493a9acc`, `3b0766e0`, `31d9a7bb`, `96580942` |
| T3  | P3  | TIFF readers threw on a non-206 reply without cancelling its body.                                                                                                                                      | fixed `493a9acc`, `33b777e6`                                                 |
| T4  | P3  | ND2 zlib frames inflated with no output cap.                                                                                                                                                            | fixed `3b0766e0`                                                             |
| T5  | P3  | `fetchWithRetry` passed a 206 body that ended early as complete, and spliced a resumed body whose hidden headers hid a restart.                                                                         | fixed `5192bc0f`                                                             |
| T6  | —   | `installZipFolderFetch` patches only the main thread: no worker reader receives a zip-folder (Atera) address today.                                                                                     | latent, noted `23c50c5e`                                                     |
| T7  | P3  | Collection previews: `openPreviewSource` ran without the job's signal, so Stop did not abort detection; hiding a preview did not abort it.                                                              | fixed `e11ba3ff`                                                             |
| T8  | —   | Previews and the main view share the browser's six connections per host; previews pause only while the main dataset loads.                                                                              | improved `dd59750d`                                                          |
| T9  | P3  | A host folder index page of unclosed `<a` tags froze the tab: the `href` pattern scanned to the end of the page on each attempt, quadratic up to the 8 MiB page limit (80,000 tags: 12 s).              | fixed `e096bb39`                                                             |
| C1  | P3  | While a dataset loaded, the app used the Xenium adapter, so an image or H5AD load showed Transcripts and Cells sections that then vanished.                                                             | fixed `983efaff`                                                             |
| C2  | P3  | `DatasetMeta.capabilities.{transcripts, pyramidImage, multiChannel}` were written by every reader and read by none; some values were wrong.                                                             | fixed `97ccb5bf`                                                             |
| C3  | P3  | Cell color offered Transcript count and Cell area for data that has neither.                                                                                                                            | fixed `a64061cc`                                                             |
| C4  | P3  | The Nucleus boundaries checkbox shows for Xenium, Atera and Visium HD whatever the data holds; an absent source draws nothing, with no notice.                                                          | fixed `5fc1f1b6`                                                             |
| C5  | P2  | An unlinked compare panel cannot be panned or zoomed from the keyboard (WCAG 2.1.1).                                                                                                                    | fixed `5cd732e2`                                                             |
| C6  | P2  | Single-letter shortcuts (tools, F, `\`, ?) acted anywhere outside a text field with no way to turn them off (WCAG 2.1.4).                                                                               | fixed `70e86f05`                                                             |
| P1  | P3  | A plain `.h5ad` over 64 MiB had no collection preview although the main reader reads it by range.                                                                                                       | fixed `e11ba3ff`                                                             |
| P2  | P3  | Panels: point size from the open dataset's platform, outlines at the first plane whatever the panel's z, image opacity fixed at 1.                                                                      | fixed `e11ba3ff`                                                             |
| D1  | P3  | Stale docs: "H5AD reads only `/X`" (Python reads layers and `raw`), and several collection and stack limits fixed since.                                                                                | fixed `f361322c`, `855c93fb`                                                 |
| R1  | P3  | `visiumHdSegmentations.ts` held byte-identical copies of five functions and two types from `visiumHdSegmentationModel.ts`.                                                                              | fixed `64b5028d`                                                             |

### Second round: the pass's own changes and R5's remaining areas

A read-only review of `e79cfade..HEAD` (Subagent C) and of the R5 areas
the first round had not covered (Subagent B: metadata rendering, URL
schemes and redirects, SQL, CSV cells, dependency patches, runtime code,
CI), at `855c93fb`.

| ID  | Pri | Finding                                                                                                                                                                                                                                              | Status                                             |
| --- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| V1  | P2  | Dropping a signed address's whole query (S1) made `?file=A&token=…` and `?file=B&token=…` one address in links and in the tab's remembered access: A's history entry read B.                                                                         | fixed `353d5d94`                                   |
| V2  | P3  | Signed addresses still shown: the activity log (retries, segmentation lines), Open N Sections' link, and load errors; a slide image's Open lost the access in its new tab; Copy Link checked only the hash for left-out access.                      | fixed `e591f6d4`, `1af2f2fc`                       |
| V3  | P3  | A `200` reply covering the whole of a small file, to a Range request from 0, was refused by the strict range checks (T1, T2), where only the one-byte probe was exempt.                                                                              | fixed `bc59bad5`                                   |
| V4  | P3  | The new transport errors (Content-Range mismatch, wrong length, truncated body, H5 whole-file and zip bounds) classified as "Unexpected load error".                                                                                                 | fixed `1af2f2fc`                                   |
| V5  | P3  | `ZIP_MAX_DIRECTORY_BYTES` (64 MiB) might refuse the directory of a very large zipped store.                                                                                                                                                          | fixed `42b4d756`                                   |
| V6  | P3  | The H5 worker's 300 MiB whole-file bound (T1) worded every file as H5AD.                                                                                                                                                                             | fixed `42b4d756`                                   |
| V7  | P3  | A collection preview of a plain `.h5ad` over 64 MiB whose host answered the Range probe but not the file worker's reads fell back to a whole download (up to 300 MiB).                                                                               | fixed `acbbcbd0`                                   |
| V8  | P3  | An OME-TIFF's `UUID/@FileName` companions are fetched wherever they point (any origin or scheme).                                                                                                                                                    | fixed `902b1167`                                   |
| V9  | P3  | `collection=` and `segmentation=` take any scheme (`data:` fetches), where `dataset=` and the others are checked.                                                                                                                                    | fixed `3d405879`                                   |
| V10 | P3  | The screenshot overlay's SVG escapes `& < > "` only; a label with an XML-forbidden control character breaks it.                                                                                                                                      | fixed `8f1a3760`                                   |
| V11 | P3  | No enforced CSP (Pages sends no headers; a meta CSP was not tried with the DuckDB and Pyodide workers).                                                                                                                                              | meta policy `c739db24`; workers, framing uncovered |
| V12 | P3  | CI: `release.yml` grants `contents: write` to the whole job; `pages.yml` grants `pages: write` and `id-token: write` to the build job; actions are pinned by tag, not commit.                                                                        | open                                               |
| V13 | P3  | EBI answers HEAD for the BIA S-BIAD3559 100 GB zip with `Content-Length: 4096` (a ranged GET shows 68.5 GB); the zip reader takes the size from HEAD, so it would call the file "not a zip". Found while measuring V5.                               | not reproduced 2026-11-29 (see Follow-ups)         |
| V14 | P3  | A browser without WebGL 2 (Firefox on a GPU-less machine blocks it) leaves the view blank: the main Deck has no error handler, so the reason is only in the console. Found by CI's first cross-browser run, whose Firefox now forces software WebGL. | fixed `970c8079`                                   |

No issue was found in: file text reaching the DOM (React text only, no
`innerHTML`; file-supplied links are http(s) only); redirects (no
`credentials` or `redirect` option; a manifest's base query is kept only on
its own origin); SQL (every query prepared, values bound); CSV exports
(`formatCsv` neutralises `= + - @`, tab and line starts, numbers stay
numbers); the two dependency patches (each adds a bound or skips an empty
read); runtime code (only DuckDB's named extensions from
extensions.duckdb.org; Pyodide is built in, its wheel checked by SHA-256);
CI (no `pull_request_target`, no secrets in PR runs).

## Transport Map

From R0-A1 at `e79cfade`. All reads go through `fetchWithRetry` (30 s idle
timeout, three attempts on 408/429/5xx) unless noted.

| Reader                                   | Range check                                                    | On a `200` to a Range request      | Persistent cache (namespace)        |
| ---------------------------------------- | -------------------------------------------------------------- | ---------------------------------- | ----------------------------------- |
| Range probe (`assertHttpRangeSupport`)   | 206                                                            | body cancelled, refused            | —                                   |
| Parquet footer (`fetchUncachedRange`)    | `ok` only                                                      | whole body read, then refused (T1) | `parquet-footer`, size + validator  |
| hyparquet `asyncBufferFromUrl`           | none                                                           | whole file kept (T1)               | footers only                        |
| Zip directory and entries (`zipArchive`) | 206                                                            | refused                            | —                                   |
| Zipped folder (`zipFolder`, Atera)       | 206                                                            | refused                            | — (zip validator served as ETag)    |
| Zipped stores (`CachedHttpRangeReader`)  | 206, Content-Range when readable, Content-Length, bounded read | body cancelled, refused            | `zarr-zip`, size + validator        |
| H5 worker open (`openUrlByRange`)        | `ok`                                                           | whole body unless `rangeOnly` (T1) | — (in-memory block cache)           |
| H5 worker reads (sync XHR)               | 206, exact length                                              | downloaded, then refused           | —                                   |
| Zarr chunks (`createZarrFetchStore`)     | 200 to a Range refused                                         | body cancelled                     | —                                   |
| OME-Zarr shards (`ZarrRangeCache`)       | 206, exact length                                              | handed to zarrita                  | `zarr-range`, HEAD size + validator |
| Icechunk (`FetcherStorage`)              | `ok`                                                           | accepted and sliced                | —                                   |
| TIFF tiles (`TiffPyramidLoader`)         | 206, exact length                                              | thrown without cancelling (T3)     | `tiff-tile`, validator (+ size)     |
| ND2 frames (`nd2Loader`)                 | 206, exact length for frames                                   | body cancelled                     | `nd2-frame`, size + validator       |
| H5AD whole file (`readH5ad`)             | `ok`                                                           | streamed under 300 MiB             | —                                   |

Nothing sends `If-Match` or `If-Range`; a file replaced during a session is
caught only by `fetchWithRetry`'s resume check.

## Feature Parity

From R0-B2. S supported; L limited (see note); A data absent; R the reader
does not read it; V the view does not show it. `*` where the data has it.

| Feature                  | Xenium | Atera | Visium | Visium HD | MERSCOPE | H5AD | SpatialData | Image | Panel | Preview |
| ------------------------ | ------ | ----- | ------ | --------- | -------- | ---- | ----------- | ----- | ----- | ------- |
| Cells, spots or bins     | S      | S     | S      | L1        | S        | S    | S           | A     | L2    | L2      |
| Gene colour (`/X`)       | S      | S     | S      | S         | S        | L3   | L3          | A     | L4    | L4      |
| Layers and `raw`         | R      | R     | L5     | A         | R        | L5   | L5          | A     | V     | V       |
| Annotations and tracks   | L6     | S     | S      | L7        | S        | S    | S           | A     | L8    | L8      |
| Embeddings               | S      | S     | S      | S         | S        | S    | S (A)       | A     | V     | V       |
| Transcripts              | S      | L9    | A      | A         | R        | A    | R           | A     | V     | V       |
| Image channels, contrast | S      | S     | L10    | L10       | L11      | L11  | S           | S     | L12   | A       |
| Z planes                 | S\*    | S     | A      | A         | S        | L\*  | S           | S     | L13   | A       |
| Time points, positions   | A      | A     | A      | A         | A        | A    | L (t)       | S     | L13   | A       |
| Imported segmentation    | V      | V     | V      | V         | V        | V    | V           | S     | V     | V       |
| Nucleus boundaries       | S      | S     | R      | S (C4)    | R        | R    | S           | A     | V     | V       |
| Cell boundaries          | S      | S     | S      | S         | L14      | L14  | S           | L15   | S     | V       |
| ROI, Cell Query, Plots   | S      | S     | S      | ROI only  | S        | S    | S (table)   | V     | V     | —       |
| Python data              | S      | S     | S      | V         | S        | S    | S           | V     | V     | —       |
| Compare panel            | S      | S     | S      | image     | S        | S    | S           | image | —     | —       |
| Section stack and 3D     | S\*    | S\*   | S\*    | R         | S\*      | S\*  | S\*         | R     | —     | —       |
| Collection preview       | S      | S     | S      | R         | L16      | L17  | S           | R     | —     | —       |
| Screenshot, link         | S      | S     | S      | S         | S        | S    | S           | S     | L18   | —       |

1. Bins come from the bin workflow, not overview cells. 2. Panels and
   previews do not colour by transcript count or cell area. 3. `/X` only; a
   CSR matrix read by range scans all of it for a gene. 4. Selected genes over
   all cells, `/X` only. 5. Only through Python `cells.gene(layer=…)`. 6.
   Analysis sets, no metadata tracks. 7. Space Ranger clusterings of the 8 and
   16 µm tiers. 8. The dataset's own sets only. 9. Per selected gene. 10. A
   flat tissue image. 11. One `.vzg` stain at a time (MERSCOPE); an image only
   from a manifest or collection (H5AD). 12. Channels start from the main
   view's; the image takes the main view's opacity (P2, `e11ba3ff`). 13. From manifest defaults only, no control. 14.
   One Parquet read whole (MERSCOPE); attached labels only (H5AD). 15.
   Imported outlines, not selectable. 16. CSVs up to 300 MiB read whole. 17.
   A plain `.h5ad` over 64 MiB is read by range (P1, `e11ba3ff`): cells,
   classes and tracks whatever its size; its genes only within the Plots
   panel's 32 MiB budget (a CSR `X` reads all of it for any gene); read
   whole only on a host without Range, and then only under 64 MiB. 18. Panel colours, windows and
   planes are not in the link.

The pass changed C1 (no Xenium sections while another platform loads), C3
(Cell color lists only modes with values), C5 (a panel's view takes the
keyboard), P1 and P2 (notes 12 and 17, and panel point sizes follow the
section's own platform). The matrix is not full parity: the R, V and L
cells above stand. C4 was fixed on 2026-11-29 (see Follow-ups).

## Browsers

Smoke tests (`--grep @smoke`) on macOS with Playwright 1.65.1, 2026-11-28,
against production builds: 34 tests at `e79cfade`, 35 at `8f1a3760` (the
Python test added).

| Browser      | `e79cfade` | `8f1a3760` | Failures                                                                                                                                                                                                                                             |
| ------------ | ---------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium 159 | 34 / 34    | 35 / 35    |                                                                                                                                                                                                                                                      |
| Firefox 159  | 24 / 34    | 24 / 35    | 9 content-process crashes (SIGSEGV after `WebGL warning: validateProgram: Implemented as a no-op on Mac`, also with software WebGL), the Tab-order test; at `8f1a3760` also the examples test timed out beside the crashes (3 of 3 alone, 1.4–1.7 s) |
| WebKit 27.2  | 32 / 34    | 33 / 35    | the Tab-order test (WebKit's Tab skips buttons by default) and the phone popover test                                                                                                                                                                |

The 16 flows that pass in all three are tagged `@cross-browser` and run in
Firefox and WebKit projects (32/32 at `8f1a3760`); CI runs them in a job
that is not required until it passes on Linux, where the Firefox crash was
not tried (no Linux browser here). All three engines have JSPI, so the
Python test runs code in each.

## Measurements

Production build (minified) of `e79cfade` served by `vite preview`,
synthetic data from `scripts/make_scale_data.py` (the optimization pass's
1M-cell H5AD and 1.4M-cell Xenium) served by `scripts/range-server.mjs
--validators`, `scripts/profile-load.mjs --gpu` (Metal), three runs each.
Times are local, so they show requests and main-thread work rather than
network time, except where a delay is given.

| Scenario                            | Time        | Requests | MB    | Longest main-thread stretch |
| ----------------------------------- | ----------- | -------- | ----- | --------------------------- |
| Start screen                        | 0.14–0.26 s | 8        | 1     | 67–140 ms                   |
| H5AD 1M, load                       | 2.68–2.92 s | 107      | 199.4 | 271–345 ms                  |
| H5AD 1M, gene M01a                  | 0.27–0.37 s | 0        | 0     | 92–108 ms                   |
| H5AD 1M at 300 ms per request, load | 35.8–36.5 s | 107      | 199.4 | 370–414 ms                  |
| Xenium 1.4M, gene search enabled    | 0.27–0.43 s | 220–221  | 114.1 | 498–515 ms                  |
| Xenium 1.4M, gene M01a              | 0.71–0.94 s | 16       | 2.1   | 313–423 ms                  |

At `8f1a3760`, the same scenarios and build settings (three runs each):

| Scenario                            | `e79cfade`                       | `8f1a3760`                           |
| ----------------------------------- | -------------------------------- | ------------------------------------ |
| Start screen                        | 0.14–0.26 s, 8 requests, 1 MB    | 0.14–0.18 s, 8 requests, 1 MB        |
| H5AD 1M, load                       | 2.68–2.92 s, 107, 199.4 MB       | 2.57–2.71 s, 107, 199.4 MB           |
| H5AD 1M, load heap                  | 362–367 MB                       | 365–367 MB                           |
| H5AD 1M, gene M01a                  | 0.27–0.37 s, 0 requests          | 0.21–0.26 s, 0 requests              |
| H5AD 1M at 300 ms per request, load | 35.8–36.5 s                      | 36.1–36.9 s                          |
| Xenium 1.4M, gene search enabled    | 0.27–0.43 s, 220–221, 114.1 MB   | 0.26–0.28 s, 192–195, 114.1–116.1 MB |
| Xenium 1.4M, load heap              | 295–296 MB                       | 295 MB (one run 495 MB)              |
| Xenium 1.4M, gene M01a              | 0.71–0.94 s, 16 requests, 2.1 MB | 0.63–0.67 s, 8 requests, 2.1 MB      |

The longest main-thread stretch is unchanged (H5AD 248–276 ms against
271–345 ms; Xenium 491–512 ms against 498–515 ms). The Xenium load's bytes
vary by run with background reads still in flight when the load is timed.
The `app` chunk grew from 1,471 kB (451 kB gzip) to 1,494 kB (459 kB).

Without `--gpu` the H5AD gene step showed a 19 s "(program)" stretch:
SwiftShader drawing, not app work.

### R4: collection previews and the open dataset's gene

T8: previews and the main view share the host's six connections. A
collection of four 1.4M-cell Xenium sections served at 150 ms per request,
the first open in the main view with its previews in the bar, timing the
main view's first gene colour (M01a). The two builds ran alternately, five
runs each:

| Run                                                   | Gene colour | Median |
| ----------------------------------------------------- | ----------- | ------ |
| Previews off (`collectionView=names`), before the fix | 10.6–11.3 s | —      |
| Previews on, before `dd59750d`                        | 11.6–12.4 s | 11.8 s |
| Previews on, `dd59750d` (previews wait for the gene)  | 10.8–12.0 s | 11.3 s |

Requests and bytes were unchanged: the previews read the same files, later.
No concurrency or cache size was changed; the store's limits (four
visible, two in the background) stand without a measurement that favours
others.

### R4: request rounds on load and first gene

Subagent A traced every page and worker request (Playwright, GPU Chromium,
range server at 150 ms per request, unminified build of `23c50c5e`, three
runs each, counts identical across runs). Rounds are the causal depth of
the requests.

| Scenario                       | Ready   | Load requests (HEAD / whole / range) | Rounds | MB    | First gene                    |
| ------------------------------ | ------- | ------------------------------------ | ------ | ----- | ----------------------------- |
| H5AD 1M (range)                | 20.29 s | 107 (2 / 0 / 105)                    | 107    | 199.4 | 0.49 s, 0 requests            |
| Xenium 1.4M                    | 1.09 s  | 225 (8 / 10 / 207)                   | 64     | 109.6 | 1.67 s, 16 requests, 6 rounds |
| Visium HD                      | 2.20 s  | 54 (43 / 6 / 5)                      | 10     | 5.6   | 0.95 s, 3 requests            |
| AnnData Zarr (tiny)            | 1.60 s  | 16 (2 / 14 / 0)                      | 5      | 0     | —                             |
| SpatialData `image_cells.zarr` | 2.09 s  | 49 at the host (10 / 36 / 12)        | 10–11  | 0     | —                             |

Two changes, measured alternately against the base:

| Change                                                  | Measure                                       | Before            | After       |
| ------------------------------------------------------- | --------------------------------------------- | ----------------- | ----------- |
| A zip entry's header and data in one request `9bd3059c` | Xenium first gene (median)                    | 1.67 s            | 1.30 s      |
|                                                         | Xenium first gene requests / rounds           | 16 / 6            | 8 / 3       |
|                                                         | Xenium load requests / rounds                 | 225 / 63–64       | 197 / 59–60 |
|                                                         | Xenium zip bytes                              | 23.83 MB          | 23.87 MB    |
| Identical Zarr range reads in flight shared `fbea184a`  | `image_cells.zarr` range requests at the host | 12 (2 duplicates) | 10 (none)   |

Leads not taken (outside the changed files, or needing a decision):

1. Xenium's ROI warm-up reads `cells.parquet` again through DuckDB after
   the overview worker read it with hyparquet: 46 serial requests, 45 MB,
   from about 4 s to 11 s, before its gene sample starts
   (`useRoiWorkflow.ts` → `roiCells.ts` → `readXeniumCellsForSelection`).
   Selecting the cells in view from the overview points already in memory
   would remove them; it needs the same cells and order as DuckDB gives.
2. The same 512 KB `cells.parquet` footer is fetched by the main thread's
   prefetch and the overview worker (different realms).
3. H5AD: detection's HEAD and `readH5ad`'s size HEAD run one after the
   other (one round).
4. H5AD by range: 105 serial synchronous reads for 199 MB, about 21 of
   them 2.4 MB gap fills between interleaved `/X` chunks; larger read-ahead
   might merge them (`rangeBlockCache.ts`, unmeasured).
5. Visium HD: 43 HEADs in 5 rounds probe the other layouts before its
   tiers; hyparquet HEADs `tissue_positions.parquet` again after
   detection's HEAD.
6. Sharded Zarr arrays take three rounds per shard (zarrita's HEAD, the
   index, the chunk); the HEAD is the range cache's version.

## Behaviour Changes And Migrations

- Links, history entries, Copy Link, the activity log and load errors show
  signed addresses without their credentials; the tab that opened one keeps
  reading with them (sessionStorage). Others given the link see the host's
  access error. Addresses with a user name and password are refused.
- The byte-range cache moved to version 4: ranges of signed addresses were
  deleted on upgrade and are no longer stored. Settings › Clear Saved Data
  deletes the app's own storage, key by key (never another page's).
- A range read refuses a `200` reply unless it is the whole of a file asked
  for from byte 0 with a Content-Length no larger than the range; a
  `Content-Range` or length that is not the range asked for is refused.
- Whole-file downloads in the H5 worker stop at 300 MiB; zip entries at
  1 GiB and directories at 256 MiB; ND2 metadata inflates to a bound.
- Collection previews read a plain `.h5ad` over 64 MiB by range (never
  whole), and wait while the open dataset reads a gene.
- An OME-TIFF's companion files must be on the image's own host;
  `collection=` and `segmentation=` must be web addresses.
- Settings has switches to stop keeping the Python history and to turn off
  the single-key shortcuts.

## Verification At `8f1a3760`

- `npm run format:check`, `lint`, `typecheck`: passed. `npm test`: 463
  files, 4,737 tests passed (4,460 at `e79cfade`). `npm run build`: passed.
- `uv run --project src/python pytest src/python/tests`: 162 passed.
- `npm audit --omit=dev` and `npm audit`: 0 vulnerabilities; no change to
  `package.json`, the lockfile or `patches/`.
- Smoke tests in three browsers and the cross-browser set: see
  [Browsers](#browsers).
- No connector, proxy, backend or required sidecar was added: the pass's
  diff adds no host but test placeholders, and leaves `index.html`,
  `vite.config.ts` and `public/` as they were. Every reader keeps its range
  and chunk reads.

## Follow-Ups (2026-11-29)

After the merge (PR 504), on `claude/review-followups`, measured the same
way as above (built app, GPU Chromium, range server at 150 ms per request,
three runs each, alternating builds):

| Item          | Commit     | Change                                                                                                                                                                                     | Evidence                                                                                                                                                                                                                                                          |
| ------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V14           | `970c8079` | An error before the main view's Deck has a device shows "The cells cannot be drawn: this browser gave the page no WebGL 2" in its notices; later errors are logged as before.              | Unit tests; an e2e test that refuses `webgl2` passes in Chromium, Firefox and WebKit.                                                                                                                                                                             |
| R4 leads 3, 5 | `3cd11721` | Detection's HEAD gives a direct `.h5ad`'s size, and each Visium HD tier's positions size and validator, to the reads.                                                                      | H5AD 1M: 107 → 106 requests (2 → 1 HEAD), ready 20.4–20.7 → 20.4–20.6 s (within noise). Visium HD: 54 → 52 requests (43 → 41 HEADs, none repeated), runs 6.0–6.3 → 5.7–5.8 s.                                                                                     |
| C4            | `5fc1f1b6` | The Nucleus boundaries checkbox follows the ready dataset's metadata, so a Visium HD run without a nucleus segmentation has none.                                                          | App and adapter tests. Xenium and Atera list a nucleus segmentation always (open item).                                                                                                                                                                           |
| S6, V11       | `c739db24` | Every build carries the documented policy as a `<meta>` tag, less `frame-ancestors`, with `http:` for intranet hosts; development has none.                                                | The e2e suite runs against the build: Chromium 70 of 71 (the other, `@live`, failed the same way without it; fixed by `4732f7dc`), Firefox and WebKit `@cross-browser` 36 of 36; no violation reported; a DuckDB query ran in all three. Workers are not covered. |
| R4 lead 1     | `3ba77745` | The warm-up's gene sample takes the cells in view from the overview; DuckDB's read of `cells.parquet` goes on beside it, as it warms DuckDB's file cache for selections.                   | Warm-up 8.6–8.7 → 1.0–1.1 s. First box selection drawn at 15 s: 0.44–0.45 → 0.44–0.47 s; at 7 s: 5.6–6.1 → 5.0–5.6 s. Removing the read instead made it 6.6 s at any time. Parity: below.                                                                         |
| 2 µm `@live`  | `4732f7dc` | The main thread resolves the 2 µm tier's filtered barcodes under a manifest's `root` and sends the worker the URL; the worker had joined the path to the manifest's own address since O16. | A worker unit test; the 2 µm-only manifest test passes against the build at `73a00dbb` in Chromium (14.8 s).                                                                                                                                                      |
| V13           | none       | Not reproduced.                                                                                                                                                                            | 12 of 12 HEADs gave 68,525,054,076 bytes with the ranged GET's ETag, and the zip opened in the built app (24 channels, 47 requests, 49 MB, about 20 s).                                                                                                           |

R4 lead 1's parity: DuckDB-WASM's node build ran `readXeniumCellsInBbox`'s
query on the 1.4M-cell `cells.parquet` for 61 boxes (40 random, 20 with
edges on centroids, the whole extent) at limits 32, 5,000 and 50,000, and
the overview selection was compared field by field. 175 of 183 queries
matched exactly (1,987,557 cells); the other 8, all with edges on
centroids, differed only by cells exactly on an edge, because DuckDB-WASM
binds the JavaScript number 127.10887106025375 as 127.10887106025376. The
removed reads were not waste: the lead's premise left out DuckDB's file
cache, so the reads stay and only stop holding up the sample.

V13's planned fix, the size from a ranged reply's `Content-Range`, could not
have worked on EBI: it sends no `Access-Control-Expose-Headers`, so scripts
cannot read `Content-Range`. The earlier 4,096-byte answer looks like a
transient EBI response; nothing was changed.

Verification of the follow-ups at `3ba77745`: `npm run format:check`,
`lint`, `typecheck` and `build` pass; `npm test` 464 files, 4,752 tests
(4,737 before). End-to-end against the build, so under its CSP: Chromium
37 of 37 without `@live` (the whole suite, `@live` included, ran under the
policy before the ROI commit: 70 of 71, the other the Visium HD 2 µm test,
which passes since `4732f7dc` was merged in at `73a00dbb`); Firefox and WebKit `@cross-browser` 36 of 36. No change to
`package.json`, the lockfile or `patches/`; the app chunk grew from 1,494 kB
to 1,497 kB (459 kB gzip). The Python package was not changed and its tests
were not rerun.

## Remaining

Open items are listed in
[open-items.md](../open-items.md#found-by-the-2026-11-28-review): V12, the
CSP's uncovered workers and framing (S6, V11), the shared origin (S8),
R4 lead 5's layout probes, WebKit's refused decode worker, and Firefox's
WebGL crash on macOS. R4 lead 1's kept read went on 2026-12-02, when
selections began taking their cells from the overview too
([B3](optimization-pass.md#selections-and-overlay-cells-from-the-overview-2026-12-02)). Recorded limitations, with no item:

- The credential parameter list cannot know every host's names (decision
  4.12).
- A host that hides `Content-Range` cannot be caught sending bytes of the
  right length from the wrong offset.
- The H5 worker's synchronous reads cannot be aborted, so a `200` to one of
  them is downloaded before it is refused.
- A signed multi-file OME-TIFF reads its companions without the image's
  signature (relative names drop the query), as before.
- T6: worker readers do not see zip-folder (Atera) addresses; no worker
  reader is given one today.
- The browser checks of the toast clearance and the panel keyboard were by
  axe and unit tests, not by hand.

## Closed Open Items

- [x] The 3D view, the section stack (with its 3D cells) and the compare
      panels say why they draw nothing when the browser gives their Deck no
      WebGL 2 context, as the main view does since V14 (2026-11-29). They
      share its check (`useDeckWebgl2`); a panel's image, a 2D canvas, still
      shows. An e2e test refuses `webgl2` and opens each.
