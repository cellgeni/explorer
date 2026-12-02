# Phase 34 — Cells From An Imported Segmentation

Requested 2026-12-02 as feature A2 of the 2026-12-02 feature and
optimization review (branch `claude/explorer-recommendations-review-1b7e43`,
`REVIEW_PROPOSAL.md`): a cell table for multiplex slides. A QPTIFF or
OME-TIFF opened with a segmentation (a Cellpose mask, QuPath GeoJSON, a
GeoParquet of outlines) opens image only today, and the outlines "take no
part in ROI selections, the Selection card or Cell Query; there is no
table" ([Phase 25](25-imported-segmentations.md#known-gaps)).

The review's scope:

- the imported segmentation becomes the dataset's cells (centroid, area,
  class);
- every channel is measured per cell at a chosen level;
- the result is the dataset's matrix, so Plots, Cell Query, Save As Class,
  Export and Python work unchanged;
- measurements are kept in IndexedDB by file version.

Nothing new is asked of the data: a segmentation beside the image, as
[Phase 25](25-imported-segmentations.md) reads it.

## Decisions

The user asked for the feature without settling these; they are the
defaults chosen while planning, each open to change.

- **D1. Cells are a view of the image.** An image with a segmentation
  opens with cells when `Measure Cells` is chosen in the Segmentation
  section, or when a link says so (D9). It is the same URL in another view,
  as a SpatialData table or a Visium library is: platform `image-cells`,
  never detected from a URL alone. `Image Only` goes back to the image with
  its outlines.
- **D2. Each outline is a cell.** Its ID is the outline's (Phase 25's
  rules), made unique by a suffix where a file repeats one. Its position is
  the area-weighted centroid, its `area` the polygon's in µm². A GeoJSON
  feature's QuPath class, and each text column of a table with at most 1,000
  values, are class sets. Cells whose centroid lies outside the image are
  left out and counted in the Log and the section.
- **D3. Every channel, as the mean over the cell.** Each fluorescence
  channel (not RGB, as [26-D1](26-image-channel-conditions.md#product-decisions))
  is measured: the mean of the pixels whose centres lie inside the cell's
  outline. A pixel inside two outlines counts for the first in the file. A
  cell holding no pixel centre at the level takes the pixel under its
  centroid, so every cell has a value. Means are in the image's units
  (0–65,535 for 16-bit).
- **D4. One level, chosen by cell size.** The default is the coarsest level
  at which the median cell holds at least 25 pixel centres. On the
  synthetic 24-plex slide (S-BIAD3559, 10,000 cells, about 148 pixels at
  level 0) level 1 holds 37 and its means are within 0.4% of level 0's at
  the median (5.9% at the 99th percentile); level 2 holds 9, 1.7% (17%).
  `Resolution` lists every level with its pixel size and its read.
- **D5. Read budget, for all channels together.** Exact on TIFF from the
  tile byte counts, an upper bound on OME-Zarr. `Measure Cells` asks above
  4 GiB and refuses above 32 GiB. The 19-plex tonsil (S-BIAD2491) reads
  674 MB at level 2, 2.6 GB at level 1 and 9.5 GB at level 0.
- **D6. An AnnData table in memory.** obs holds `area` and the class
  columns, obsm `spatial` the centroids, X the means (cells × channels,
  float32, dense), var the channel names (made unique). The dataset is an
  `AnnDataH5adDataset` over it, as MERSCOPE and CosMx are, so the Cells
  section (channels as genes, classes, colour by), Plots, Cell Query, ROI,
  the Selection and Cell cards, Save As Class, exports, the Magic Lens and
  Python take it as they take any AnnData table.
- **D7. The outlines are the cells'.** In the cells view the segmentation
  is drawn through the cell boundary path with the cells' IDs, so outlines
  colour by class or channel as cells do and hovering one names the cell.
- **D8. Measuring is the view's load.** `Measure Cells` changes the view,
  and the new view's load reads the outlines, measures and builds the
  table. Until it is ready the image and its outlines stay on screen (plan
  15.1-F). The loading list shows `Measuring cells` with the channel, the
  share done and `Cancel`; cancelling or a failure keeps the image view.
- **D9. In the link.** `cells=<level>` beside `segmentation=` opens the
  cells view measured at that level. It measures as it opens without
  asking up to the 4 GiB of D5; above it the link opens the image with its
  outlines, and the section asks. A picked file cannot be linked, as in
  Phase 25.
- **D10. Workers.** The main thread buckets the cells by the tiles their
  outlines touch, as for discs (plan 26), and sends each tile's outlines in
  the level's pixels with the tile's bytes. The decode workers fill the
  outlines (scanlines through pixel centres) and sum each channel's pixels
  per cell. Channels are measured one after another, so a TIFF channel's
  neighbouring tiles share requests.
- **D11. Kept in IndexedDB by file version (M3).** A measured channel is
  kept under the image's URL and version, the segmentation's URL and
  version, the level and the plane, so opening the same link again reads
  no tiles. The store has its own budget and drops the least recently used.
- **D12. Label masks (M2).** A mask's cells are its labels: one pass over
  the mask at the measuring level gives each label's pixel count and
  centroid, and the channels are then summed by label. Its cells have no
  class.

## Tasks

M1 — polygons:

- A. Polygon measurement core: fill outlines per tile in the TIFF and
  OME-Zarr workers (`tileCellMeasure.ts`), with the centroid pixel kept for
  cells holding none.
- B. Plan and run a measurement of all channels at a level from shape
  columns, sharing the tile fetching of plan 26 (`cellImageMeasurer.ts`).
- C. `SegmentedImageDataset`: the image, the segmentation, the measurement
  and the AnnData table; the default level and read size.
- D. Platform `image-cells`: the factory's view per URL, the lifecycle
  branch, the platform adapter (AnnData routes), the progress task.
- E. The Segmentation section: `Resolution`, the read, `Measure Cells`,
  the question and refusal; in the cells view what was measured and `Image
Only`.
- F. `cells=` in the link and its opening path.
- G. Classes from table text columns.
- H. Tests: the core against brute force, the plan, the dataset, the
  section, the lifecycle, a smoke test on a synthetic slide.

M2 — label masks (D12):

- I. A mask's chunks as label ids, in the tile decode workers for a TIFF
  (`labelIds` requests, `tiffLabelIdTile`) and the Zarr decode workers for
  OME-Zarr (`SpatialDataLabelsReader.ids`), behind `openSegmentationMask`
  (`src/datasets/segmentationMask.ts`).
- J. `readLabelMaskCells` (`src/datasets/labelMaskCells.ts`): every mask
  chunk once, from the coarsest mask level as fine as the image level,
  sampled at the level's pixel centres. Each label met is a cell (its ID
  the label, cells ascending by label) with the centroid and area of its
  pixels at the level, and each piece of the level holding cells keeps a
  raster of cell slots (two bytes a pixel) that every channel's
  measurement reuses (`TileCellRaster`, summed in the workers). A level
  whose raster could take over 1 GiB is refused.
- K. The default level for a mask from the median whole label of a few
  traced windows (`typicalCellArea` on a label segmentation); the mask's
  outlines in the cells view through the AnnData table's attached-labels
  path, the cells' IDs being the labels.

M3 — IndexedDB (D11): `src/data/cellMeasurementCache.ts`, a values store
and an entries store (size, last use) so eviction reads no values; 512 MiB.
The key is the image's and segmentation's URLs and versions (size plus ETag
or Last-Modified from a HEAD; an OME-Zarr's `.zattrs` or `zarr.json`; a
picked file's size and lastModified), the cell count, the level and the
channel. Signed URLs, picked folders and hosts that give no version are not
kept. Clear Saved Data deletes the database.

Also: an image's view (camera) is kept when its cells view opens or closes,
as the image and its cells share coordinates; obs holds each cell's `area`.

## Status

M1, M2 and M3 built 2026-12-02 on `claude/multiplex-cell-table`.

## Validation

Done 2026-12-02 (Chromium, Apple M3; the dev server; files served locally
with Range and CORS unless named):

- **Synthetic 24-plex (S-BIAD3559 `1gb_10k`, 4,096², 10,000 cells).** The
  GeoParquet outlines against a Python reference (pixel centres inside the
  polygons, first in the file wins): all 240,000 means equal to float32
  (largest relative difference 6e-8) at levels 0 and 1. A label TIFF
  rasterised from the same ownership (tiled, Deflate, 544 KB) against a
  reference that samples it at each level's pixel centres: all 240,000
  means and every area equal at levels 0 and 1. Every channel at level 0:
  3.5–4.9 s, 441 MB; level 1: 1.0–1.7 s, 110 MB. Opened again with the
  measurements kept: 0.7 s, no tiles read.
- **Tonsil 19-plex (S-BIAD2491, from EBI).** A watershed nucleus mask made
  for a dense 1,024² region at level 1 (6,097 nuclei, median 42 pixels),
  written full size (9,600 × 23,400). Level 1: all 115,730 non-zero means
  equal to a regionprops-style mean (`np.bincount` over the labels, as
  scimap's `mcquant` input is) to float32; 26 s and 32 MB (1.7 MB a
  channel) with EBI's connections taking 20–65 s to open that day. Level 2:
  5,923 cells (174 nuclei hold no level-2 pixel centre), 29 s, 30 MB.
  QuPath was not run; its cell means average the same pixels under a
  detection's ROI.
- **Main thread.** No long task (50 ms or more) while measuring every
  channel of the synthetic slide at level 0, by either route.
- **End to end.** A smoke test (`turns a label mask and polygons into the
image's cells`): a link's `cells=` on a mask, `Image Only`, then polygons
  and `Measure Cells`.
