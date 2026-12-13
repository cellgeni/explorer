# MERSCOPE Modality

How the viewer reads Vizgen MERSCOPE output: one region folder as the
instrument writes it, or as the Vizgen Postprocessing Tool (vpt) writes a
re-segmentation. The cell tables become an in-memory AnnData table, as for
[standard Visium](./visium.md), so cells, genes, annotations, metadata
tracks, ROI, and expression use the [H5AD read paths](./h5ad.md#feature-read-paths).
Cell outlines come from the boundary GeoParquet, the image from the
pyramids in the run's `.vzg` file, one stain and z plane at a time, and the
transcripts from `detected_transcripts.csv`, read whole when they are first
shown (plan [Phase 18](../plan/phases/18-merscope.md)).
For hosting requirements see
[Host your own data](../host-your-own-data.md#host-your-own-merscope-data).

## Detection

### Region Folder

`detectSpatialDataset` (`src/datasets/datasetFactory.ts`) tries MERSCOPE
after the `experiment.xenium`, `experiment.spatial`, and root Zarr metadata
probes, alongside the standard Visium probes, so Xenium, Atera and Zarr
datasets make no extra requests. A MERSCOPE folder makes one `HEAD` for Visium
HD's 8 µm positions file alongside the Zarr probes
([Visium HD › Detection](visium-hd.md#detection)). Four `HEAD` requests run in
parallel (`probeMerscopeOutputs`):

| Path                       | Needed                                                         |
| -------------------------- | -------------------------------------------------------------- |
| `cell_by_gene.csv`         | Yes                                                            |
| `cell_metadata.csv`        | Yes                                                            |
| `cell_boundaries.parquet`  | No; its `Content-Length` sets the boundary rule                |
| `detected_transcripts.csv` | No; gives the Transcripts section, and its size the size limit |

The `.vzg` is named after the run and region
(`202402231759_…_VMSC04501_region_0.vzg`), so it cannot be probed for: it is
taken from the folder's index page when that lists exactly one (BIA does), or
from the manifest's `vzg`.

`createSpatialDataset` lazy-imports `MerscopeDataset`
(`src/datasets/merscopeDataset.ts`).

### Dataset Manifest

A [dataset manifest](../dataset-manifest.md#merscope) with
`"platform": "merscope"` can name each of the four files and the `.vzg`. Files it names
must answer `HEAD`; files it leaves out are probed at the instrument's names,
and missing boundaries and transcripts are left out. Three layouts need one:

- **vpt re-segmentation**: `cellpose_cell_by_gene.csv`,
  `cellpose_cell_metadata.csv`, `cellpose_micron_space.parquet`, or the same
  with `baysor_`.
- **GEO**: every file prefixed with the sample and gzipped, such as
  `GSM9427137_EFE_r1_cell_by_gene.csv.gz` and
  `GSM9427137_EFE_r1_cell_boundaries.parquet.gz`.
- **Zenodo**: files are served at `/api/records/<id>/files/<name>/content`
  URLs without a suffix.

## Files Read

- `cell_by_gene.csv`
  - Required: Yes
  - Library: fetch whole, gunzip when gzipped, parsed in a worker (up to 300
    MiB)
  - What is read: Cell ID (first column), one column per gene, `Blank-*` columns
  - Used for: Cells, genes, expression
- `cell_metadata.csv`
  - Required: Yes
  - Library: fetch whole, gunzip when gzipped, parsed in a worker (up to 300
    MiB)
  - What is read: Cell ID (first column), `center_x`, `center_y`, `fov`,
    `volume`, `transcript_count`, shape columns, `<stain>_raw` and
    `<stain>_high_pass`, others
  - Used for: Positions, metadata tracks, counts
- `cell_boundaries.parquet` or `<method>_micron_space.parquet`
  - Required: No
  - Library: fetch whole, gunzip when gzipped, `hyparquet` in the shapes worker
  - What is read: `Geometry` (WKB MultiPolygon in µm), `EntityID`, `ZIndex`
  - Used for: Cell boundaries
- `detected_transcripts.csv`
  - Required: No
  - Library: fetch whole when Transcripts is first shown, gunzip when gzipped,
    streamed in a worker (up to 300 MiB and 5,000,000 transcripts)
  - What is read: `global_x`, `global_y`, `gene`, `cell_id`
  - Used for: Transcripts
- `<run>_region_<n>.vzg` (zip)
  - Required: No
  - Library: byte ranges; one entry inflated in a worker; `geotiff` from memory
  - What is read: Central directory, `pictures/manifest.json`,
    `pictures/micron_to_mosaic_pixel_transform.csv`, one
    `pictures/pyrmosaic_<stain>_z<k>.tif`
  - Used for: Image

Both CSVs are fetched and parsed in one worker (`merscopeTable.worker.ts`):
the parser scans the text once and writes counts straight into CSR arrays,
without an object per cell. Fields follow RFC 4180: a quoted field may hold
commas, line breaks and `""` for a quote, and an unclosed quote fails with
its row. A byte order mark and `\r\n` line ends are read too. Gzip is
recognised from the first two bytes, not the file name. A `Content-Length`
above 300 MiB fails the load with the file's size. So does a gzipped file
whose trailer gives an inflated size above it, before anything is inflated;
one whose trailer understates its size (more than 4 GiB, or several gzip
members) stops inflating once past 300 MiB.

The table it builds (`merscopeTable` in `src/datasets/merscopeFormat.ts`):

- **Rows** are the cells in both files, joined by ID in `cell_by_gene.csv`
  order. IDs are 19-digit int64 values (38 digits in the 2022 release), above
  JavaScript's exact integer range, so they stay strings. Cells in only one
  file are left out and counted in a notice.
- **X**: gene counts as CSR. Counts written as `0.0` are read.
- **var**: the gene columns. `Blank-*` control columns are not genes: they
  are summed per cell into the `blank_count` track instead.
- **obsm**: `spatial` from `center_x`, `center_y`, in stage micrometres as
  written.
- **obs**: `fov` as categories, which makes it an annotation set; every other
  metadata column as a number, or as categories when a value is not a number.
  `center_*`, `min_*`, and `max_*` place the cell and are not tracks. Columns
  empty in every cell (vpt writes an empty `fov`) are left out. Two columns
  are added: `total_counts` (the gene counts' sum) and `blank_count`.

## Coordinates And Units

Data coordinates are micrometres, as written: MERSCOPE writes stage
coordinates, so a region starts thousands of micrometres from 0. The viewer
does not shift them, so positions match Vizgen's tools. One data unit is one
micrometre.

## Load Sequence

`loadMerscopeDataset` (`src/features/app-shell/datasetPlatformLoads.ts`):

1. Sets the platform to `merscope`, and notes whether the run has
   `detected_transcripts.csv`. `Cell boundaries` starts on when the boundary
   file is at most 100 MiB, or its size is unknown.
2. Reads the tables and runs the shared AnnData overview (cells, genes,
   annotation sets, embedding options, metadata tracks). Each cell's
   transcript count is `transcript_count`, else `total_counts`.
3. Logs the table summary: Blank columns, empty columns left out, and the
   boundary file and size.
4. Raises a notice when cells are in only one table, and when a boundary file
   over 100 MiB starts with boundaries off.
5. With a `.vzg` and `Morphology image` on, reads its directory, manifest,
   and transform, fills the Image section's Stain and Plane controls, and
   loads the chosen image in the background (see [Image](#image)).

Gating is in `MERSCOPE_PLATFORM_ADAPTER`
(`src/features/app-shell/platformAdapter.ts`): AnnData workflows and cell
boundaries from `dataset.elements(bbox)`, and the Magic Lens; nucleus
boundaries are off. A run with `detected_transcripts.csv` gets
`MERSCOPE_TRANSCRIPTS_PLATFORM_ADAPTER` instead, which adds the Transcripts
section (see [Transcripts](#transcripts)); `appPlatformAdapterFor` picks it
from the file name the load noted. A run shown beside the open dataset, in a
collection panel or the 3D stack, gets it from `loadDatasetPlatformAdapter`,
which asks the dataset's `transcriptSourceName()` for the file without
reading it.

## Image

The `.vzg` (the MERSCOPE Vizualizer file, 11-23 GB) is a ZIP64 zip with one
image pyramid per stain and z plane, `pictures/pyrmosaic_<stain>_z<k>.tif`:
a BigTIFF of 12-bit JPEG tiles (384 px) whose levels are pages, from the
full mosaic (0.108 µm per pixel) down. Every entry is deflated, and a
deflate stream cannot be read from the middle, so an image is read whole:

1. `readZipDirectory` (`src/data/zipArchive.ts`) reads the central directory
   from the archive's tail (one `HEAD` and one or two ranges), then the
   image manifest and transform entries. The end record taken is the one
   whose comment ends the file, so a comment holding its signature does not
   hide it. Backslashes in entry names, as some Windows tools write them,
   are read as `/`.
2. `imageSource({ stain, z })` fetches the pyramid's entry in one ranged
   request and inflates it with `DecompressionStream('deflate-raw')` in a
   worker (`zipEntry.worker.ts`), logging progress. The request allows 1 KiB
   for the entry's local extra field; when a writer padded it more, the rest
   of the data is fetched with a second range.
3. The TIFF is opened from memory as a [page
   pyramid](./image/tiff.md#page-pyramids) at the transform's origin
   (−translation ÷ scale, the mosaic's `bbox_microns` corner, in stage µm)
   and pixel size. Its tiles decode as 12-bit JPEG
   ([Codecs](./image/tiff.md#codecs)). The image is drawn with square pixels, so
   a transform whose x and y scales differ by more than 0.1%, or that shears,
   is refused with a message naming the scales.

The image is one channel, named after the stain. The Image section's
`Stain` (or None) and `Plane` controls choose it; each plane option shows its
size in the zip. A change reloads the dataset with the choice, as a Visium
library change does: the dataset instance is cached, so the tables are not
read again, and the view, genes, and layers carry over. The choice is kept in
the link as `mimg=<stain>_z<plane>` or `mimg=none`. Choosing a stain loads it
even with `Morphology image` off.

Sizes vary with the region: Ctrl173 (BIA S-BIAD3359, 49,469 × 37,959 px)
has DAPI at 317 MB per plane and BFP at 63 MB, while small regions are tens
of MB. The default, DAPI at the middle plane (else the first stain's), loads
with the dataset only when it is at most 100 MiB; otherwise a notice says to
choose a stain. The last image read is kept, so a reload for the same image
does not download it again; others are downloaded when chosen.

## Transcripts

`detected_transcripts.csv` lists every decoded transcript, ordered by field
of view, with no spatial order: a region's whole file has to be read to show
any part of it. So it is read whole, the first time the Transcripts section
asks for it (opening the section or turning on `Show transcripts`), not
with the dataset. `transcriptCapabilities` waits for the read; the section
names the file as its source.

- **Read.** `readMerscopeTranscripts` (`src/datasets/merscopeTranscripts.ts`)
  runs in a worker of its own (`merscopeTranscripts.worker.ts`). It streams
  the file through `streamCsvRows` (`src/data/csvRowStream.ts`), gunzipping
  it when its bytes are gzip, so the text is never held as one string.
  Requests go through the retrying fetch, as EBI refuses a connection now
  and then.
- **Columns.** Only those Vizgen's output specification names: `global_x` and
  `global_y` (µm, stage coordinates, as the cells), `gene`, and `cell_id`
  when the file has it (the 2022 release does not). `cell_id` is kept as
  text, since IDs are 19 digits; `-1` means no cell. A file without
  `global_x`, `global_y` or `gene` fails with the missing names. Rows
  without both coordinates are left out. `Blank-*` barcodes are kept as
  genes, as written.
- **No z.** `global_z` is the index of the z plane, and the region's files do
  not say how far apart the planes are, so it is not read: the transcripts
  have no z in the hover card, the export or the selection's 3D view.
- **Limits.** A file whose size detection learned is refused above 300 MiB
  before it is fetched, as is one whose `Content-Length` is; a gzipped file
  stops once its text passes 300 MiB. A file with more than 5,000,000
  transcripts stops there. Both fail with a message in the Transcripts
  section.
- **Kept.** The points are held as columns sorted into a grid of about 128
  cells along the longer side, as a SpatialData points element is (`sortIntoGrid`
  in `src/datasets/spatialDataPoints.ts`), and read with the same box queries
  (`src/datasets/spatialDataPointsQuery.ts`): exact points in view, density
  squares, and the per-grid-cell counts that let `Auto` choose between them.

What the Transcripts section offers follows from the columns: no quality
score (`Min QV` does not apply and `QV` colouring falls back to feature),
no gene-only calls, no fields of view. The selection export and the
selection's 3D view take the selected genes' transcripts, or every
transcript when no gene is selected. In the S-BIAD2376 example the cells are
Baysor's, while `cell_id` names the instrument's cells, so the cell a
transcript's hover card names is not one of the cells drawn.

## Cell Boundaries

The boundary file holds one row per cell per z plane (7 in instrument
output), in one row group, so it cannot be read by viewport. The first
`elements(bbox)` call reads it whole, in the shapes worker
(`readSpatialDataShapesInWorker` with `idColumn` `EntityID`, `planeColumn`
`ZIndex`, and `wholeFile`):

- Only the middle plane present is kept (plane 3 of 0-6). Outlines in the
  checked deposits are the same on every plane.
- A MultiPolygon is drawn whole, every part with its holes, as SpatialData
  shapes are (see [Holes and parts](./spatialdata.md#holes-and-parts)).
- Outlines of cells the tables do not hold are left out. When none match,
  the boundary layer reports that the files may come from different
  segmentations.

Later viewport requests filter the kept outlines by their bounds and reuse
the elements of cells still in view.

## Diagnostics

`runMerscopeDiagnostics` (`src/data/datasetDiagnostics.ts`) checks both CSVs
with `HEAD` (each fails above 300 MiB), the boundary file as optional,
`detected_transcripts.csv` as optional (a warning above 300 MiB), and the
`.vzg` with a byte-range request (optional; a warning says to name it in the
manifest when it was not found). The tables, boundaries and transcripts need
no Range support: they are read whole. `images/manifest.json` is listed when
present, marked as not shown yet.

## Source Files

- `src/datasets/merscopeFormat.ts`: File names, limits, CSV parsers, join into
  the table
- `src/datasets/merscopeTableReader.ts`, `merscopeTableWorker.ts`: Fetch and
  gunzip, worker client
- `src/workers/merscopeTable.worker.ts`, `merscopeTableCore.ts`,
  `merscopeTableMessages.ts`: Table worker
- `src/datasets/merscopeDataset.ts`: `MerscopeDataset`: AnnData table,
  boundaries, overview, image, transcripts
- `src/datasets/merscopeTranscripts.ts`, `merscopeTranscriptsWorker.ts`:
  Transcripts read whole, worker client
- `src/workers/merscopeTranscripts.worker.ts`, `merscopeTranscriptsCore.ts`,
  `merscopeTranscriptsMessages.ts`: Transcripts worker
- `src/datasets/spatialDataPoints.ts`, `spatialDataPointsQuery.ts`: Points
  sorted into a grid, box queries
- `src/data/zipArchive.ts`, `zipEntryWorker.ts`, `src/workers/zipEntry*.ts`:
  ZIP64 directory, one entry fetched and inflated in a worker
- `src/tiff/loader.ts`, `src/codecs/jpegSequential.ts`: Page pyramids from
  memory with an origin; 12-bit JPEG
- `src/features/dataset/merscopeImageModel.ts`, `useMerscopeImageWorkflow.ts`:
  Stain and plane controls, link value, reload
- `src/datasets/spatialDataShapes.ts`, `spatialDataShapesWorker.ts`: GeoParquet
  outlines, ID column, plane filter, whole reads
- `src/datasets/datasetFactory.ts`: Folder and manifest detection, construction
- `src/features/app-shell/datasetPlatformLoads.ts`: `loadMerscopeDataset`, load
  sequence, boundary size rule, notices
- `src/features/app-shell/platformAdapter.ts`: `MERSCOPE_PLATFORM_ADAPTER`,
  `MERSCOPE_TRANSCRIPTS_PLATFORM_ADAPTER`
- `src/data/datasetDiagnostics.ts`: `runMerscopeDiagnostics`

## Known Limitations

- Images come only from the `.vzg`. The raw mosaics in `images/` are
  single uncompressed strips without a pyramid (3.8 GB per stain and plane
  for Ctrl173) and are not used; deposits without a `.vzg` have no image.
- One stain and plane at a time, each read whole: up to a few hundred MB
  per image for large regions, held in memory while shown. The two smallest
  pyramid levels (32 px tiles) are left out.
- Transcripts are read whole, up to 300 MiB and 5,000,000 transcripts:
  regions with more (the file reaches 35 GB) show none. They have no z
  (`global_z` is a plane index without a spacing) and no quality score.
- Each CSV is read whole, up to 300 MiB; large regions need splitting or
  conversion to `.h5ad`.
- The boundary file is read whole, up to several hundred MB for large
  regions; such files start with boundaries off.
- vpt outputs and GEO deposits need a manifest; the viewer does not search a
  folder for `cellpose_*` or `baysor_*` files.
- The older per-FOV HDF5 boundaries (`cell_boundaries/feature_data_<fov>.hdf5`)
  are not read.
- One plane's outlines are drawn; 3D cell shapes are not.
