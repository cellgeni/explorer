# CosMx Modality

How the viewer reads NanoString / Bruker CosMx "flat files": the CSVs AtoMx
SIP exports for one run or slide, in the legacy layout of the 2022 public
releases or the AtoMx 1.3+ one. The count matrix and cell metadata become an
in-memory AnnData table, as for [MERSCOPE](./merscope.md), so cells, genes,
annotations, metadata tracks, ROI, and expression use the
[H5AD read paths](./h5ad.md#feature-read-paths). Cell outlines come from the
polygons file. Transcripts and images are not read (plan
[Phase 32](../plan/phases/32-cosmx.md)). For hosting requirements see
[Host your own data](../host-your-own-data.md#host-your-own-cosmx-data).

## Files

Every flat file starts with the run's name, its prefix; a deposit may gzip
any of them (`.csv.gz`).

| File                              | Required | What is read                                                                                                     | Used for                                    |
| --------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `<prefix>_exprMat_file.csv`       | Yes      | `fov`, `cell_ID`, one column per target; `NegPrb*`/`Negative*` and `SystemControl*`/`FalseCode*` control columns | Cells, genes, expression, control counts    |
| `<prefix>_metadata_file.csv`      | Yes      | `fov`, `cell_ID`, `CenterX_global_px`, `CenterY_global_px`, every other column                                   | Positions, metadata tracks, annotation sets |
| `<prefix>-polygons.csv`           | No       | `fov`, `cellID` (or `cell_ID`), `x_global_px`, `y_global_px`: one vertex per row, a cell's rows together         | Cell boundaries                             |
| `<prefix>_fov_positions_file.csv` | No       | `x_global_px`, `y_global_px`, and in AtoMx 1.3+ `x_global_mm`, `y_global_mm`                                     | Pixel size                                  |
| `<prefix>_tx_file.csv`            | No       | Not read; listed by diagnostics                                                                                  | —                                           |

## Detection

CosMx file names carry the run's prefix, so a run cannot be found by
probing fixed names. `detectSpatialDataset`
(`src/datasets/datasetFactory.ts`) opens one in three ways:

- **A flat file's address.** An address ending in any of the names above
  (`Run5654_399G0_32G77_exprMat_file.csv`, `…-polygons.csv.gz`, or a Zenodo
  `/…/files/<name>/content` URL) gives the prefix; the folder's index page
  is read when it has one, and the other files are probed beside it with
  `HEAD`, each as the address is written (gzipped or not) and then the other
  way. Siblings keep the address's query, which a host may grant access by.
  The count matrix and metadata must answer.
- **A folder** whose index page lists exactly one `*_exprMat_file.csv[.gz]`:
  that run's files, named as listed. This makes no request on a host without
  an index page, so it runs after the Xenium and Atera probes and before the
  Zarr ones. A folder listing several runs (S-BSST1483 lists three) fails
  with `CosmxRunChoiceError`, naming the runs and the address of the first
  one's count matrix.
- **A [dataset manifest](../dataset-manifest.md#cosmx)** with
  `"platform": "cosmx"`, which names `exprMat` and `metadata`. The polygons
  and FOV positions it does not name or declare `null` are probed beside the
  count matrix under its prefix.

`createSpatialDataset` lazy-imports `CosmxDataset`
(`src/datasets/cosmxDataset.ts`).

## Reading

Each CSV is streamed rather than fetched whole (`streamCsvRows` in
`src/data/csvRowStream.ts`): the body is gunzipped when its first two bytes
are gzip's (with fflate, which reads every member of a gzip written in parts,
as R's data.table writes it; Chromium's `DecompressionStream` stops after the
first), decoded in chunks, and split into rows whose fields are read in
place, so a dense matrix's zeros make no strings and no file is ever one
string (a browser string holds about 512 MB; BIA S-BIAD4174's RNA count
matrix inflates to 683 MB, NeMO's 6K-panel ones to 4.5 GB). Fields follow
RFC 4180 quoting, except that a quoted field may not hold a line break. R's
`NA` is a missing value. A file stops with a load error once past 1 GiB of
text.

The count matrix, metadata, and FOV positions are read together in one
worker (`cosmxTable.worker.ts`), and the polygons in another when outlines
are first shown. On the S-BSST1483 run below, the table parses in about
0.5 s and the outlines in about 0.2 s once downloaded. BIA S-BIAD4174's RNA
run (AtoMx 1.3+, gzipped: 281,663 cells × 1,000 targets, 651 MB of count
matrix text, 450 MB of polygons) opened from EBI by its count matrix's
address in 12–16 s, its outlines 15–28 s later, with a JS heap of about
690 MB.

The table (`cosmxTable` in `src/datasets/cosmxFormat.ts`):

- **Rows** are the cells in both files, in count-matrix order, joined by
  FOV and `cell_ID` (`cell_ID` is unique within a FOV only). `cell_ID` 0
  rows, each FOV's unassigned transcripts, are left out. Cells in only one
  file are left out and counted in a notice.
- **Names**: the metadata's `cell` (or `cell_id`, AtoMx's
  `c_<slide>_<fov>_<cell_ID>`) when it names every cell distinctly, else
  `<cell_ID>_<fov>`, as Seurat, Squidpy, and spatialdata-io name legacy
  cells.
- **X**: target values as CSR: counts, or a protein run's mean intensities.
- **var**: the targets. Control columns are not: they are summed per cell
  into `nCount_negprobes` and `nCount_falsecode`, unless the metadata already
  has those columns (AtoMx 1.3+ does).
- **obsm**: `spatial` from `CenterX_global_px`, `CenterY_global_px` (see
  [Coordinates](#coordinates-and-units)).
- **obs**: `fov` as categories, which makes it an annotation set; every other
  metadata column as a number, or as categories when a value is not a number
  (cluster labels such as `RNA_nbclust_<uuid>_1_clusters`). The centre and
  ID columns are neither. Columns empty in every cell are left out.
  `total_counts` (the targets' sum) is added unless present.
- **Overview counts**: a cell's transcript count is `nCount_RNA`, else
  `total_counts` when every value is a whole number; a protein run has none.
  Its area is `Area.um2`, else `Area` (pixels) times the pixel size squared,
  so `Transcript count` and `Cell area` colouring work.

## Coordinates And Units

Positions are global pixels times the pixel size, with y negated: CosMx's
global y points up (in AtoMx 1.3+ polygons it falls as the image row rises;
legacy local y already runs up the FOV image, which spatialdata-io flips to
match), and R tools plot it that way, so the tissue shows as in AtoMx and
published figures. One data unit is one micrometre.

The pixel size comes from, in order:

1. The manifest's `options.micronsPerPixel`.
2. The FOV positions, when they give millimetres beside pixels (AtoMx 1.3+):
   the slope of one against the other over every FOV, used only when every
   FOV agrees to within 1 µm. Current instruments give 0.12028 µm per pixel.
3. Unknown: pixels are shown as micrometres, the scale bar and distances are
   in pixels, and a notice says to set `options.micronsPerPixel` in a
   manifest. No instrument default is assumed: legacy exports record no
   size, and instruments differ (0.18 µm per pixel in the 2022 NSCLC
   release, 0.168 in Bruker's public mouse brain ReadMe).

`units.micrometersPerPixel` is the pixel size, so readouts in pixels show
CosMx pixels.

## Load Sequence

`useDatasetLifecycle` (`src/features/app-shell/useDatasetLifecycle.ts`):

1. Sets the platform to `cosmx`. `Cell boundaries` starts on when the
   polygons file is at most 100 MiB, or its size is unknown.
2. Reads the tables and runs the shared AnnData overview.
3. Logs the summary: cells, targets, FOVs, control columns, empty columns,
   the pixel size and where it came from, and the polygons file and size.
4. Raises notices for an unknown pixel size, cells in only one table, and a
   polygons file over 100 MiB starting with boundaries off.

Gating is in `COSMX_PLATFORM_ADAPTER`
(`src/features/app-shell/platformAdapter.ts`), MERSCOPE's with its own name:
AnnData workflows and cell boundaries; transcripts, nucleus boundaries, and
Magic Lens are off.

## Cell Boundaries

The polygons file is read whole on the first `elements(bbox)` call, in the
table worker, into the same columns SpatialData shapes use: one ring per
cell, scaled like the cells, named by FOV and `cell_ID`. Outlines of cells
the tables do not hold are left out; when none match, the boundary layer
reports that the files may come from different runs. Later viewport requests
filter the kept outlines by their bounds and reuse the elements of cells
still in view.

## Diagnostics

`runCosmxDiagnostics` (`src/data/datasetDiagnostics.ts`) checks the count
matrix and metadata with `HEAD` (each fails above 1 GiB), and the polygons
and FOV positions as optional. They need no Range support: they are
streamed whole. The transcripts are listed when present beside the count
matrix, marked as not shown yet.

## Test Data

[S-BSST1483](https://www.ebi.ac.uk/biostudies/studies/S-BSST1483)
(rheumatoid arthritis synovium, CC0) holds three legacy runs as plain CSVs;
the gallery example `examples/biostudies/S-BSST1483.json` opens
`Run5654_399G0_32G77`: 27,427 cells × 960 targets in 19 FOVs, a 54 MB count
matrix and a 31 MB polygons file. Its FOV positions record pixels only, and
every one of them is a whole number of micrometres at 0.168 µm per pixel (and
at none of 0.12028 or 0.18), so the example sets `micronsPerPixel` to 0.168.
On 2026-11-30 it opened in 18 s to two minutes, as EBI's speed varied
(about 1 MB/s at its slowest). `Run5666_G2697_G1532`'s polygons file is listed but served
as an empty folder, so that run opens without outlines.

## Source Files

| File                                                                             | Role                                                       |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `src/data/csvRowStream.ts`                                                       | Streamed CSV rows, gunzip by magic bytes                   |
| `src/datasets/cosmxFiles.ts`                                                     | File names and prefixes, limits                            |
| `src/datasets/cosmxFormat.ts`                                                    | Row builders, pixel size from FOV positions, the join      |
| `src/datasets/cosmxTableReader.ts`, `cosmxTableWorker.ts`                        | Fetch and stream, worker client                            |
| `src/workers/cosmxTable.worker.ts`, `cosmxTableCore.ts`, `cosmxTableMessages.ts` | Table and polygons worker                                  |
| `src/datasets/cosmxDataset.ts`                                                   | `CosmxDataset`: AnnData table, outlines, overview, summary |
| `src/datasets/datasetFactory.ts`                                                 | File, folder, and manifest detection, construction         |
| `src/features/app-shell/useDatasetLifecycle.ts`                                  | Load sequence, boundary size rule, notices                 |
| `src/features/app-shell/platformAdapter.ts`                                      | `COSMX_PLATFORM_ADAPTER`                                   |
| `src/data/datasetDiagnostics.ts`                                                 | `runCosmxDiagnostics`                                      |

## Known Limitations

- No transcripts: `_tx_file.csv` is 135 MB–18 GB with no spatial order
  (Phase 32 M2).
- No images: flat-file exports hold none; the raw export's per-FOV
  `CellComposite/` and `Morphology2D/` images are not read.
- A folder listing several runs is not offered as a choice; open a run by
  its count matrix's address.
- The tables are held in memory: a 6K-panel run of 340,000 cells is several
  GB of CSV text, streamed but slow to download, and its arrays take
  hundreds of MB.
- The polygons file is read whole; files over 100 MiB start with boundaries
  off.
- Magic Lens is unavailable, as for H5AD and MERSCOPE.
