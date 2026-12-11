# Phase 25 — Imported Segmentations On Images

Implemented 2026-11-19. Not planned in advance. Requested: import a
segmentation onto an existing dataset, such as Cellpose label masks over an
NDPI, or outlines as WKT, Parquet or GeoJSON. Outlines only (no cell table),
hosted anywhere, about 300,000 cells a slide and from 70,000 to 1 million.

Current behaviour is documented in
[`docs/image-only-and-geojson.md`](../../image-only-and-geojson.md#imported-segmentations).

## Product Decisions

- **DECISION:** Image sources only. A segmentation without a table has no
  cells to match a Xenium, Visium or AnnData table, and AnnData can already
  name a `labels` mask. An image gains a Segmentation section in the layer
  panel; the Cells section stays hidden.
- **DECISION:** Draw the outlines through the cell boundary path rather than
  as a layer of their own, so they get its viewport requests (debounce,
  padding, abort), Boundary limit, error banner, loading dot and hover
  tooltip. The segmentation counts the outlines in view for the request in
  place of the viewer's cell count, which an image does not have.
- **DECISION:** Read polygons once into SpatialData shape columns in a
  worker, and select by bounds per view, as Visium HD's segmentation index
  does. A million 12-vertex polygons are about 250 MB of browser memory; a
  linear scan of their bounds per view takes a few milliseconds, so there is
  no spatial index. The count in view is exact.
- **DECISION:** Trace masks per view with the SpatialData label tracer,
  generalised to any chunk source (`LabelOutlineReader`), reading TIFF tiles
  through the image loader (strips cut into tiles, byte-range cache) with a
  `labels` option that allows 32-bit samples; Cellpose writes 32-bit masks
  over 65,535 cells. Tiles decode and trace in the tile decode workers.
- **DECISION:** A mask's count in view is known only once it is traced. The
  first view is traced when a level fits 16 million pixels and is at most 4
  times coarser than the mask; after that the traced density estimates the
  count, and a trace with more labels than the Boundary limit draws none.
- **DECISION:** A mask covers the image (stretched when smaller), as AnnData
  labels do. Polygons are in image pixels by default, the units Cellpose,
  QuPath and StarDist write, with Micrometres to choose; the section warns
  when the outlines fall outside the image or crowd its corner.
- **DECISION:** The outline colour (green by default) and opacity (100%) are
  the section's own, not the cell boundary opacity: on H&E the default grey
  at 50% was hard to see. Neither is in the link.
- **DECISION:** A link keeps a segmentation opened from a URL
  (`segmentation=`, with `segmentationFormat=` and `segmentationUnits=` only
  when needed); a picked file cannot be linked. An image manifest can name one
  (`files.segmentation`).
- **DECISION (2026-12-11, Claude, asked to build the readers' open items):**
  Give a label TIFF with no pyramid, whose tiles come uncompressed (a
  stripped mask, its tiles cut from decoded bands, or uncompressed tiles),
  and with more than 16 million labels (what the tracer reads from one
  level), levels 2 and 4 times smaller, taking every other or fourth label
  of every other or fourth row of the level-0 tiles under each tile, as
  `mask[::2, ::2]` does, so labels stay whole. Outlines and Measure Cells
  take them as a pyramid's levels. A view of all of a mask reads all of it,
  so only a mask of up to 256 MiB decoded gets them, the strip band cache's
  size (8,192 pixels square at 32 bits). Compressed strips are still
  decoded whole: a strip holds whole rows, so that part is the format's.

## Delivered

- [x] Readers: `wktPolygons.ts` (POLYGON and MULTIPOLYGON, 2D to 4D, EWKT),
      `geojsonFeatureStream.ts` (shared with Visium HD; also QuPath's bare
      feature arrays), `vectorSegmentation.ts` (GeoJSON, WKT lines and
      tables, Parquet as GeoParquet WKB, a WKT column or vertex rows, a row
      group at a time) and its worker; `tiffLabels.ts` and
      `tiffLabelTraceCore.ts` (8-, 16-, 32-bit, signed, float, big-endian).
- [x] `importedSegmentation.ts`: polygon and mask segmentations behind one
      interface (`estimateCount`, `outlines`), placement and warnings.
- [x] `ElementBatch.overLimit` and the `ready` boundary state's `overLimit`;
      the viewport workflow's `viewportCellCount`; the boundary loader's
      `cellLimit`.
- [x] `useImportedSegmentation`, the Segmentation section model and blocks,
      the `segmentation` layer section (`panel=segmentation`), loading tasks
      in its area.
- [x] `segmentation=` links; `files.segmentation`,
      `options.segmentationFormat` and `options.segmentationCoordinates` in
      image manifests and the manifest schema.

Checked in headless Chromium with the GPU on a synthetic 6,000 × 6,000 pixel
slide with 81,900 cells, served by `scripts/range-server.mjs`: a Cellpose-style
stripped 32-bit mask, a tiled pyramidal mask, GeoJSON (a bare array), a WKT
CSV with a pandas index, a micrometre vertex Parquet and GeoParquet each opened
in 2–3 s and drew the same 2,576 outlines in one view, lined up with the
image. A million polygons opened in 2.3 s (GeoParquet, 142 MB) and 3.3 s (WKT
CSV, 226 MB).

## Known Gaps

- [ ] A cells view ([Phase 34](34-cells-from-segmentations.md)) measures
      the image's default z plane, time point and stage position, and Cell
      Query's disc measurements are not kept between visits.
- [ ] No test on a real Cellpose run over a hosted NDPI.
- [x] Outlines do not take part in ROI selections, the Selection card or Cell
      Query; there is no table to count or export. `Measure Cells` makes
      them the image's cells (2026-12-02,
      [Phase 34](34-cells-from-segmentations.md)).
- [x] GeoJSON class names and colours (QuPath's `classification`)
      (2026-11-29). The worker keeps each feature's class by name
      (`ClassTable` in `vectorSegmentation.ts`, the parser shared with the
      shapes import in `src/data/qupathClassification.ts`), and each outline
      carries it as the segmentation annotation Visium HD's use, so the
      boundary renderer draws it in the class's colour (a palette colour
      without one) and the hover names it. The section lists the classes
      with their counts; the outline colour is for outlines without a class.
- [x] Cellpose's stripped masks had no pyramid, so only views of up to 16
      million mask pixels were traced. Since 2026-12-11 a single-level mask
      of up to 256 MiB decoded whose tiles come uncompressed gets levels 2
      and 4 times smaller (`tiffLabelLevels`, `tiffLabelTile`,
      `src/datasets/tiffLabels.ts`). A 6,000 × 6,000 32-bit mask that
      tifffile wrote in Deflate strips of 10 rows (4.1 MB), with 81,796
      cells, served with 100 ms of latency, drew all 81,796 outlines of the
      whole slide in headless Chromium about 1.6 s after the dataset opened,
      reading the file in 26 requests; Measure Cells then made 81,796 cells
      in 0.8 s, and a full-resolution view still traced from level 0.
- [ ] A label TIFF with no pyramid has no reduced levels when it is over
      256 MiB decoded or its tiles are compressed, so only its views of up
      to 16 million mask pixels are traced.
- A stripped mask decodes whole rows across the slide for each view, as a
  strip holds whole rows; the docs recommend a tiled pyramid.
- [x] A Zarr label image picked as a local folder (2026-11-29):
      `Open Folder` (an `<input webkitdirectory>`, in every browser) gives
      the folder's files, read as zarrita asks for them by `localFolderStore`
      (`src/zarr/localFolderStore.ts`), whole or by range. The folder must be
      the label image's own, holding `.zattrs` or `zarr.json`.
- [ ] Other platforms (a Xenium re-segmentation, say) cannot import one.
