# Phase 32 — NanoString / Bruker CosMx Flat Files

Requested 2026-11-30 as CosMx support, with the BioStudies study
[S-BSST1483](https://www.ebi.ac.uk/biostudies/studies/S-BSST1483) (rheumatoid
arthritis synovium, 3 runs, CC0) as the test data. M1 (cells, genes,
metadata, outlines) is built; transcripts are M2.

## Flat Files

AtoMx SIP exports a slide as CSV "flat files", every name prefixed with the
run or slide name. The legacy export (He et al. 2022, S-BSST1483) and the
AtoMx 1.3+ export differ in a few columns
([Bruker's comparison](https://nanostring-biostats.github.io/CosMx-Analysis-Scratch-Space/posts/flat-file-exports/flat-files-compare.html)).

| File                              | Format                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<prefix>_exprMat_file.csv`       | Dense counts. `fov, cell_ID, <targets…>, NegPrb* \| Negative*, SystemControl* \| FalseCode*`. `cell_ID` 0 is each FOV's unassigned transcripts. Protein runs hold float mean intensities                                                                                                                      |
| `<prefix>_metadata_file.csv`      | `fov, cell_ID, Area, AspectRatio, CenterX/Y_local_px, CenterX/Y_global_px, Width, Height, Mean.*/Max.*` stains (legacy: 20 columns). 1.3+ adds shape metrics, `cell_id`/`cell` (`c_<slide>_<fov>_<cell>`), FOV-level QC, `nCount_*`, `Area.um2`, and analysis columns such as `RNA_nbclust_<uuid>_1_clusters` |
| `<prefix>-polygons.csv`           | One vertex per row: `fov, cellID, [cell,] x_local_px, y_local_px, x_global_px, y_global_px`, rows grouped by cell                                                                                                                                                                                             |
| `<prefix>_fov_positions_file.csv` | `fov \| FOV, x_global_px, y_global_px`; 1.3+ adds `x_global_mm, y_global_mm`                                                                                                                                                                                                                                  |
| `<prefix>_tx_file.csv`            | One transcript per row: `fov, cell_ID, [cell,] x/y_global_px, x/y_local_px, z, target, CellComp`                                                                                                                                                                                                              |

Raw images (`CellComposite/`, `Morphology2D/`, `CellLabels/`) come in a
separate raw export, not in flat files. Deposits gzip the CSVs or not.

Facts that shape the reader:

- **Global y points up.** In the 1.3+ example polygons, global y falls as
  local (image row) y rises; legacy local y already runs up the image
  (spatialdata-io flips legacy FOV images to match it). R tools plot global
  coordinates y-up, as the study's own figures (ggplot2 `geom_sf`) do.
- **The pixel size is not always recorded.** 1.3+ FOV positions carry
  millimetres beside pixels (0.12028 µm/px on current instruments). Legacy
  exports carry pixels only, and instruments differ: 0.18 µm/px in the 2022
  NSCLC release, 0.168 µm/px in Bruker's public mouse brain ReadMe. Every FOV
  position in all three S-BSST1483 runs is a whole number of micrometres at
  0.168 µm/px and at no other of these sizes.
- **Cell IDs are per FOV.** `(fov, cell_ID)` identifies a cell; the polygons
  file names it `cellID`. Seurat, Squidpy, and spatialdata-io name legacy
  cells `<cell_ID>_<fov>`.
- **Files outgrow one string.** BIA S-BIAD4174's RNA exprMat is 683 MB
  inflated and NeMO's 6K-panel ones 4.5 GB; a browser string holds about
  512 MB.
- **Gzip comes in members.** S-BIAD4174's files were written by R's
  data.table, a gzip member per chunk of rows (2,409 in the exprMat).
  Chromium's `DecompressionStream` stops after the first member ("Junk found
  after end of compressed data"); Node's does not, so unit tests pass either
  way.

## Test Data

All on EBI's FTP host: CORS `*`, Range, `Content-Length`; BIA 404s carry no
CORS headers.

| Dataset                                      | Cells × targets                    | Files                                                          | Licence |
| -------------------------------------------- | ---------------------------------- | -------------------------------------------------------------- | ------- |
| S-BSST1483 `Run5654_399G0_32G77`             | 27,427 × 960 (+19 NegPrb), 19 FOVs | Legacy, plain CSV: exprMat 54 MB, polygons 31 MB, tx 536 MB    | CC0     |
| S-BSST1483 `Run5666_G7G72_G22G5`             | 68,517 × 960                       | exprMat 135 MB, polygons 72 MB, tx 692 MB                      | CC0     |
| S-BSST1483 `Run5666_G2697_G1532`             | 14,623 × 960, 18 FOVs              | Polygons listed but served as an empty folder                  | CC0     |
| BIA S-BIAD4174 `YKKY0222_20240228` (RNA)     | 281,663 × 1,000 (+207 controls)    | 1.3+, gzipped: exprMat 27 MB → 683 MB, polygons 75 MB → 472 MB | CC0     |
| BIA S-BIAD4174 `YKKY0222_20240507` (protein) | 322,724 × 69                       | 1.3+, gzipped, float intensities                               | CC0     |

Measured 2026-11-30 from EBI in headless Chromium: S-BSST1483 Run5654 ready
in 18 s to 2 min as EBI's speed varied (about 1 MB/s at its slowest);
S-BIAD4174 RNA opened by its exprMat's address ready in 12–16 s, outlines
(72 MB gzipped, 7.5 M vertices) 15–28 s later, JS heap about 690 MB.

Base URLs: `https://ftp.ebi.ac.uk/biostudies/fire/S-BSST/483/S-BSST1483/Files/`
and `https://ftp.ebi.ac.uk/pub/databases/biostudies/S-BIAD/174/S-BIAD4174/Files/`.
S-BSST1483 also holds Baysor-annotated transcripts (`*_annotated_tx.csv`) and
`SampleFOV-condition.csv` (FOV → patient, condition), which the viewer does
not read.

## Decisions

- **D1.** One `cosmx` platform read through the AnnData reader, as MERSCOPE
  (Phase 18 D1): exprMat and metadata become an in-memory AnnData table
  (`memorySource`); `CosmxDataset` adds outlines, the overview's transcript
  counts and cell areas, and its summary.
- **D2.** Cells are joined by `(fov, cell_ID)`, never by row order alone;
  `cell_ID` 0 rows are left out. A cell is named by the metadata's `cell` (or
  `cell_id`) when every cell has a distinct one, else `<cell_ID>_<fov>`.
- **D3.** Coordinates are global pixels times the pixel size, with y negated
  so the tissue shows as AtoMx and the R tools draw it. The pixel size is the
  manifest's `options.micronsPerPixel`, else a fit of the FOV positions'
  millimetres to their pixels, else unknown: 1 pixel is shown as 1 µm with a
  notice, as Visium does without a scale (no instrument default is guessed).
- **D4.** Every CSV is streamed (`fetch` → gunzip when the bytes say so →
  text chunks → rows), never held as one string, and parsed in a worker
  straight into CSR arrays, typed columns, and outline rings. Limit 1 GiB of
  CSV text per file. Gzip is inflated with fflate's streaming `Gunzip`
  (pinned 0.8.3, already bundled through numcodecs), which reads every
  member: 1.6 s for the 683 MB exprMat in Node against 1.1 s for the native
  stream.
- **D5.** Negative probes (`NegPrb*`, `Negative*`) and system controls
  (`SystemControl*`, `FalseCode*`) are left out of `X` and summed into
  `nCount_negprobes` and `nCount_falsecode`, unless the metadata has them.
  `total_counts` is the sum of the targets.
- **D6.** `fov` and text columns are categories; numbers are tracks; the
  centre and ID columns are neither. An overview transcript count is
  `nCount_RNA`, else `total_counts` when every value is a whole number (a
  protein run's intensities are not counts). Cell area is `Area.um2`, else
  `Area` × the pixel size squared.
- **D7.** Outlines come from the polygons CSV, read whole in the worker when
  first shown; files up to 100 MiB load with the dataset, larger ones start
  with boundaries off, as MERSCOPE's. Outlines of cells not in the table are
  left out.
- **D8.** Detection: any flat-file URL (`…_exprMat_file.csv[.gz]`,
  `…_metadata_file.csv`, `…-polygons.csv`, `…_fov_positions_file.csv`,
  `…_tx_file.csv`) names the run's prefix, and its siblings are probed; a
  folder whose index page lists exactly one exprMat opens that run. A
  manifest (`platform: "cosmx"`) names the files (`exprMat`, `metadata`,
  `polygons`, `fovPositions`) and `options.micronsPerPixel`.
- **D9.** No transcripts or images in M1. The tx files are 135 MB–18 GB with
  no spatial order; raw images are not in flat-file exports.

## Tasks

### M1 — Cells, Genes, Metadata, Outlines

- [x] A. `cosmxFormat.ts`: file names and prefixes, streamed CSV rows,
      exprMat/metadata/polygons/FOV-position parsers, the join, pixel size.
- [x] B. Table worker (`cosmxTable.worker.ts`): table and polygon reads,
      progress, abort; main-thread fallback.
- [x] C. `CosmxDataset`: AnnData table, units, overview counts and areas,
      outlines by viewport, summary.
- [x] D. Detection by file URL, folder listing, and manifest; manifest
      platform, JSON Schema, reader list.
- [x] E. Platform adapter, load lifecycle notices, diagnostics, collection
      previews.
- [x] F. Docs: `docs/modalities/cosmx.md`, manifest, user guide, architecture.
- [x] G. Tests: parsers and dataset on synthetic CSVs (legacy and 1.3+,
      gzip, quotes, controls, protein floats), detection, manifest.
- [x] H. Gallery example `examples/biostudies/S-BSST1483.json` (Run5654, 0.168 µm/px).

### M2 — Transcripts (Not Built)

- Read `_tx_file.csv` whole in a worker on request, with its size shown
  first, into typed columns with a spatial grid; or a script that writes a
  spatially sorted Parquet the viewer reads by viewport.

## Later

- FOV outlines and labels from the FOV positions.
- Raw-export images (`CellComposite/`, `Morphology2D/`) placed per FOV.
- A folder listing with several runs offering a run picker.
