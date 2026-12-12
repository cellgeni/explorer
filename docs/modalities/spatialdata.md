# SpatialData Modality

How the viewer detects and reads a [SpatialData](https://spatialdata.scverse.org/)
Zarr store. The table is read with the same AnnData code as
[H5AD](./h5ad.md), and the image uses the shared OME-Zarr loader described in
[Image sources](./image.md). For hosting requirements see
[Host your own data](../host-your-own-data.md#host-your-own-spatialdata-data).

## Detection

SpatialData is detected in one of two places in `detectSpatialDataset`
(`src/datasets/datasetFactory.ts`):

- **Zarr-looking URL** (path ends in `.zarr`, `.ome.zarr`, `/zarr.json`, or
  `/.zattrs`, or names a group inside a `.zarr` store, such as
  `sample.zarr/images/he`). The URL is reduced to the store root, and `zarr.json` and/or
  `.zattrs` are probed with `HEAD`. This happens before the Xenium probe.
- **Any other folder URL**, after the `experiment.xenium` probe fails. The
  same `zarr.json` / `.zattrs` probes run against the folder.

For each metadata file that answered, `probeZarrRootContent` downloads it and
calls `isSpatialDataRootMetadata` (`src/datasets/spatialDataCatalog.ts`). A
store is SpatialData when:

- `spatialdata_attrs` is present in `attributes` (Zarr v3) or at the top level
  (Zarr v2), and
- none of `coordinateTransformations`, `encoding-type`, `multiscales`, or
  `ome` is present. Those keys mark an element, not the root, so a URL pointing
  at `…/images/he` loads as a plain OME-Zarr image.

A Zarr store without `spatialdata_attrs` opens as [AnnData](./h5ad.md) when
its root says `encoding-type: anndata`, and otherwise falls through to the
[OME-Zarr image](./image.md) path.

Early spatialdata versions wrote no root attributes, only a `.zgroup`. A store
whose root answers neither probe (a `.zarr` URL at once, any other folder after
every other platform, as for AnnData written before 0.8) is SpatialData when
its consolidated metadata (`zmetadata` or `.zmetadata`, both requested) lists
`images`, `labels`, `points`, `shapes`, or `tables` groups and its root
attributes there do not mark an image or AnnData (`probeLegacySpatialDataRoot`).
A folder index page without any of those groups skips the request.

A URL whose path ends in `.icechunk` is an [Icechunk](https://icechunk.io/)
repository; it is SpatialData when its root group has `spatialdata_attrs` (see
[AnnData in Icechunk](./h5ad.md#anndata-in-icechunk) for how it is opened).

A URL whose path ends in `.zip` (usually `.zarr.zip`) is a zipped store
(`detectZarrZip`). After a `HEAD` probe (sent again as a one-byte `GET` when
`HEAD` gets no response, as for detection), the zip's central directory is read by
range (`openZippedZarrStore`, `src/zarr/zarrZipStore.ts`) and the store
root is the shallowest folder holding `zarr.json`, `.zgroup`, `.zattrs`, or
`zmetadata`: the top of the zip, or the `sample.zarr/` folder that zipping a
store folder keeps. Backslashes in entry names, as some Windows tools write
them, are read as `/`. `__MACOSX/` is ignored, and a zip with no store or with
two side by side is an error. The store is SpatialData when its root
metadata passes `isSpatialDataRootMetadata`, or, since some writers (for
example the STHELAR exports) leave root attributes out, when the root holds
`images`, `labels`, `points`, `shapes`, or `tables` groups and its attributes
do not mark an image or AnnData. A zipped OME-Zarr image (root
`multiscales` or `bioformats2raw.layout`) opens as an
[image](./image.md), and a zipped AnnData store as [H5AD](./h5ad.md); a zip
holding any other Zarr store is an error.

A [dataset manifest](../dataset-manifest.md) with `"platform": "spatialdata"`
names the store in `files.store` and skips the metadata check. Its
`options` (`table`, `coordinateSystem`, `image`, `micrometersPerUnit`) are the
starting selection: `spatialDataSelectionFor` returns them until a choice in the info
drawer's View options replaces them, once the reload that choice starts
replaces the view on screen.

## Store Access

`openSpatialDataStore` (`src/datasets/spatialDataCatalog.ts`) wraps the root in
stores from `src/zarr/zarrStores.ts`:

- **Consolidated metadata is required.** `readConsolidatedZarrMetadata` fetches
  `zarr.json` (v3, `consolidated_metadata`), `zmetadata`, and `.zmetadata` (v2,
  `zarr_consolidated_format: 1`) in parallel and uses the first valid one.
  Without it the load fails with `SpatialDataConsolidatedMetadataError`,
  because the browser cannot list object-store prefixes. An Icechunk
  repository's snapshot lists every node's metadata, so it stands in for
  consolidated metadata.
- **403 for missing metadata.** `createZarrFetchStore` treats `403` as missing
  only for metadata keys (`.zarray`, `.zgroup`, `.zattrs`, `.zmetadata`,
  `zmetadata`, `zarr.json`). Chunk `403`s are still errors.
- **Chunk cache.** `consolidatedZarrStore` answers metadata keys from memory
  and keeps every other `get` (matrix chunks, obs arrays, image tiles) in a
  256 MiB LRU (`CHUNK_CACHE_MAX_BYTES`). Range reads (`getRange`) bypass it.
- **Zipped stores.** For a `.zip` URL the base store is zarrita's
  `ZipFileStore` over `CachedHttpRangeReader` (`src/zarr/cachedZipStore.ts`),
  with keys relative to the store root inside the zip. Each entry is read with
  two ranges, its local header and its data; ranges up to 8 MiB go through
  the persistent byte-range cache. Range requests are sent with
  `cache: 'no-store'`: Chromium's HTTP cache lets one Range request to a URL
  through at a time, and every entry of a zip shares its URL, so image tiles
  and table chunks waited behind the shapes download. On the 460-plex at
  32 Mbit/s the cells were ready 11 s sooner (2026-11-18). Entries stored without compression are
  read by range; deflated entries are read and inflated whole. The opened zip
  is returned as `zip` and kept in a four-entry cache, so detection, the
  dataset, and diagnostics share one central-directory read; diagnostics
  check every table, image, and labels chunk and each `shapes.parquet`
  against the zip directory instead of with requests. Consolidated metadata
  is still required.

## Catalog And View Selection

`readSpatialDataCatalog` lists every group exactly `<kind>/<name>` deep, where
`kind` is `images`, `labels`, `points`, `shapes`, or `tables`, and reads each
element's coordinate transforms (`src/datasets/spatialDataTransforms.ts`).

`selectSpatialDataView` then chooses what to show:

1. **Table** (`primaryTable`): the first table by name whose `region` names a
   shapes element, else one that names a labels element, else the first table.
   Among Visium HD bin tables (named or annotating `square_NNNum`, as
   spatialdata-io writes them), only the coarsest bin counts, so a Visium HD
   store opens on `square_016um` rather than its millions of 2 µm bins. The
   `Table` select in the info drawer's View options overrides it (`sdTable` in
   the shareable URL); one table is read at a time, and the others are listed
   among the skipped elements. `region`, `region_key`, and `instance_key` come
   from `spatialdata_attrs`.
2. **Coordinate system** (`bestCoordinateSystem`): candidates are ranked by
   number of the table's region elements placed in the system, then whether it
   holds an image, then total elements, then whether it is named `global`, then
   declaration order. The `Coordinate system` select in the info drawer's View
   options overrides it (`sdCs` in the shareable URL), as do a manifest's
   `options.coordinateSystem` and a collection entry's
   [`storeCoordinateSystem`](../dataset-collections.md#transforms), which
   replaces the manifest's. A coordinate system the store lacks is passed
   over for the chosen one, with a notice that names the store's systems.
   A store with a table but no element placed in any system opens under
   `global`, and the table's rows are placed from `obsm`.
3. **Region shapes / labels**: region elements placed in that system. For a
   table that annotates labels, the `Cells from` select in the View options
   (`sdShapes` in the shareable URL, `options.cellShapes` in a manifest) can
   name a shapes element placed in the system that the table does not
   annotate. That element then places and outlines the labels regions' rows,
   matched by the table's instance ids to the shapes' index, and the labels are
   listed as skipped. Labels are the default.
4. **Image**: every image whose affine can be undone, including rotated and
   sheared ones. An affine that only scales, flips, or swaps x and y
   (`axisPermutingAffine`) first drops off-axis terms under 1e-4 of the scale
   (a turn or shear of under 0.006°), so STHELAR's H&E, an x/y swap and flip
   with a 1.9e-5 rad registration turn, is drawn as snapped rectangles. Any
   other affine is kept whole and the image is drawn turned (see
   [Image](#image)). An affine that collapses the plane (zero determinant, or
   not finite) cannot be placed, and its image is skipped. The one with the
   smallest pixel (highest resolution) wins unless the View options `Image`
   select picks another (`sdImage`). The system's other images can be added
   over it as layers (see [Other Images As Layers](#other-images-as-layers)).
5. **Boundary candidates**: non-region shapes whose name matches
   `/(?:^|[_-])cell[_-]?(?:boundar|segmentation|polygon)/i`, for example
   `cell_boundaries`.
6. **Nucleus candidates**: non-region shapes whose name matches
   `/(?:^|[_-])nucle(?:us|i)[_-]?(?:boundar|segmentation|polygon)/i`, for
   example spatialdata-io's Xenium `nucleus_boundaries`. A table that
   annotates the nuclei itself (STHELAR's `table_nuclei`) draws them as its
   cells instead.
7. **Nucleus label candidates**: non-region labels whose name matches
   `/(?:^|[_-])nucle(?:us|i)[_-]?(?:label|mask|segmentation)/i`, for example
   spatialdata-io's Xenium `nucleus_labels`. The first is the nucleus layer
   when there is no nucleus shapes element (shapes are linked to cells by
   their index, so they win); a table that annotates it draws it as its cells.
8. Everything else, including images of other coordinate systems, is
   reported as `skippedElements` in the activity log.

### Supported Transforms

`transformationToAffine` converts each transform to a 2D affine:

| Type          | Notes                                                       |
| ------------- | ----------------------------------------------------------- |
| `identity`    |                                                             |
| `scale`       | Uses the x and y axis values                                |
| `translation` | Two values are read as (x, y); otherwise trailing (…, y, x) |
| `affine`      | Rows picked by output axes                                  |
| `mapAxis`     | x/y swaps only                                              |
| `sequence`    | Composed in order                                           |

Any other type, or a non-finite value, raises
`SpatialDataTransformUnsupportedError` and that element is dropped from that
coordinate system.

## Files Read

| Store path                                    | Read by                                                         | Library                                              | Used for                                    |
| --------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------- |
| `zarr.json` / `.zattrs` (root)                | `probeZarrRootContent`                                          | fetch + JSON                                         | Detection                                   |
| `zarr.json` / `zmetadata` / `.zmetadata`      | `readConsolidatedZarrMetadata`                                  | fetch + JSON                                         | Element discovery                           |
| `tables/<table>/obs`, `var`, `X`, `obsm`      | `AnnDataH5adDataset` (`readAnnDataZarr`)                        | `zarrita` + decode worker (codecs)                   | Cells, genes, annotations, embeddings       |
| `shapes/<name>/shapes.parquet`                | `readSpatialDataShapes` (`src/datasets/spatialDataShapes.ts`)   | `hyparquet` in a worker (range reads, or zip slices) | Cell positions, cell and nucleus boundaries |
| `images/<name>/<level>/…`                     | `openOmeZarrImageWithOptions` (`src/zarr/omeZarrLoader.ts`)     | `zarrita`                                            | Morphology layer                            |
| `labels/<name>/<level>/…`                     | `SpatialDataLabelsReader` (`src/datasets/spatialDataLabels.ts`) | `zarrita` + decode worker                            | Cell outlines, raster, nucleus outlines     |
| `points/<name>/points.parquet/part.N.parquet` | `readSpatialDataPoints` (`src/datasets/spatialDataPoints.ts`)   | `hyparquet` in a worker (range reads, or zip slices) | Transcripts                                 |

Extra images, extra points elements, and extra tables are not read. Label
chunks in view are decoded and traced into cell outlines in the Zarr decode
worker when you zoom in below `Boundary limit`. Views share a chunk's read; if
the view that started it is panned away and cancels it, a view still waiting
reads the chunk again.

## Table

`SpatialDataDataset.readState` (`src/datasets/spatialDataDataset.ts`) creates
an `AnnDataH5adDataset` with a `zarrSource` over the consolidated store. The
table's `obs`, `var`, `X`, and `obsm` follow exactly the
[H5AD layout rules](./h5ad.md#hdf5-layout-read): index and gene-name
selection, categorical annotations, dense/CSR/CSC expression, and obsm
embeddings.

Coordinates come from `resolveTableCoordinates` instead of `obsm` when the
table annotates regions in the chosen coordinate system:

- Each row's `instance_key` value (or obs name) and `region_key` value (or the
  single region) select a shape. The row is placed at the shape's centroid.
  Tables usually list rows in shape order, so the shape after the last match
  is tried first; an id `Map` is built only when that misses (`ShapeLookup`).
  A 64-bit integer `instance_key` is compared as an exact integer
  (`readObsInstanceIds`), so IDs above 2^53, such as spatialdata-io's MERSCOPE
  `EntityID`s, are not rounded together. Before 2026-11 they were, and such a
  table placed no row.
- Rows annotating a labels region use their `obsm` spatial point mapped through
  the labels element's affine. Traced label values are exact up to 2^53, as
  the table's ids are, so 32- and 64-bit ids find their rows.
- A table without `obsm` spatial coordinates (early spatialdata wrote none, as
  in the SE_ISS mouse store) has its labels-region rows placed at their labels'
  centroids (`readLabelCentroids`, `spatialDataLabelCentroids.ts`). One pass
  reads the finest level of at most 32 million pixels chunk by chunk, label ids
  decoded in the Zarr workers, and averages each label's pixel centres. On the
  SE_ISS store (20,482² labels) that is level 2: 400 chunks, about 13 MB, 3.6 s.
  Its centroids are within 3.6 px (median) of level 0's, and every table label
  is still there; labels a coarse level drops leave their rows unplaced.
- Rows that match nothing get `NaN` coordinates and are hidden. If no row is
  placed, the load fails.
- Without region elements in the chosen system, the H5AD `obsm` key order is
  used.

The Plots panel reads the table's `X` as for [AnnData over HTTP](./h5ad.md#feature-read-paths).
A store without a table says Plots have nothing to read. The Visium example's
CSR table (4,992 spots, 29.7 million stored values) is 227 MiB of values and
indices, so the panel asks before reading it; it downloads 16 MB and plots in
about 7 s.

## Shapes

`readSpatialDataShapes` reads the whole `shapes.parquet` with
`parquetReadObjects` and `hyparquet-compressors`, in a shapes worker started
by `readSpatialDataShapesInWorker` (`src/datasets/spatialDataShapesWorker.ts`).
The worker fetches a plain URL itself. In a zipped store the file is the zip
entry, read on the main thread and handed to the worker slice by slice; a
custom fetcher is handled the same way. Without a `Worker`, or if the worker
fails to start, the file is read on the main thread.

The shapes come back as transferred columns (`SpatialDataShapes`): per shape
an instance id, a kind (circle or polygon), centroid, radius, area, and
bounds, plus every ring in one `Float32Array` with offsets. The main thread
keeps no object or typed array per shape.

- Geometry column: `geo.primary_column`, else `geometry`. hyparquet's GeoJSON
  decoding is replaced (`WKB_PARSERS`) so the WKB bytes are read straight into
  typed rings (Point, Polygon, MultiPolygon; ISO and EWKB, 2D to 4D, either
  byte order). GeoJSON-shaped values are still accepted.
- Instance ids: the first pandas `index_columns` entry, or a `RangeIndex`
  start/step.
- Points become circles whose radius is the `radius` column (default 1)
  times the affine scale.
- Polygons keep every ring of every part: each part's outer ring and then
  its holes, as interleaved x, y one after the other in the shared ring
  buffer. A polygon of one ring, nearly every cell, is stored as that ring
  alone, so a 598,222-cell Xenium `cell_boundaries` (about 15 million
  vertices) still holds about 120 MB. Only the polygons with holes or several
  parts have entries in a side table (`parts`: which polygons, each ring's
  length, and whether it is a hole), found by binary search and sent in the
  same transfer. A MultiPolygon's parts are kept largest first, so the
  first ring is the outer ring of the largest part, as it was when only that
  was kept. A ring of fewer than three points is left out, and so is a part
  whose outer ring has fewer.
- Area: the outer rings' area less the holes', summed over the parts.
  Centroid: the centroid of the rings weighted by those areas, so a hole
  moves it away from itself. Bounds: around every part. The table's rows are
  placed on these centroids, and a viewport request finds a shape by those
  bounds, so a shape is found by any of its parts.

### Boundaries

`boundaryElement` chooses which shapes are drawn as cell boundaries:

- If every region shape is already a polygon, or no boundary candidate exists,
  the region shapes are drawn (circles as 32-segment polygons).
- Otherwise (for example Xenium `cell_circles` as the region) the first
  boundary candidate is drawn, matched to cells through the region instance
  ids. If no id matches, it falls back to the region geometry.
- A table that annotates labels instead has every labels region with rows
  traced, so a table over one labels element per field of view (spatialdata-io
  CosMx) is outlined in every field.

`readBoundaryIndex` keeps, per cell, the index of its shape in the shape
columns and its bounds in µm; `elements(bbox)` is a linear bounds filter over
them that builds polygon elements, scaled to µm, only for the cells it
returns, reusing the previous request's elements for cells still in view.

### Holes And Parts

A shape with holes or several parts, such as a tissue or region annotation,
is one element with one id (`shapePolygonGeometry`,
`src/datasets/shapeElementGeometry.ts`). Its geometry is the polygon
of one ring that a cell has (`rings`) with, only for such a shape, `parts`:
every part as its rings, the outer ring first and then its holes, the largest
part first (`rings` is then the first part). The viewer reads that one
description the same way everywhere:

- **Fill.** The outline's fill is one polygon cut by earcut part by part, each
  with its holes, so a hole shows what is under it. Which way a ring winds
  does not matter. The picking layer uses the same triangles, so a hole cannot
  be hovered or clicked and the cell behind it can.
- **Lines.** Every ring of every part is drawn as a line of its own, in the
  outline's colour.
- **Simplifying.** Large outline sets drawn simplified while zoomed out
  (`Simplify outlines`) are simplified ring by ring, a hole as much as an
  outer ring. No ring is dropped, so a hole smaller than the tolerance
  stays as a triangle, and the fill is cut again from the simplified rings.
  The rings an outline has travel to the simplifying worker with the set.
- **Hit tests.** A point is in an outline when it is in an odd number of its
  rings (`boundaryContains`): in a part, not in a hole, and in a part that
  sits inside a hole. The click that picks the cell under a point uses it.
- **Area and shape.** The hover tooltip and the Cell card give the area with
  the holes taken out and every part added, and count the corners of every
  ring. The card's perimeter is the length of every ring; its axes and
  eccentricity come from the second moments of the whole shape, holes
  subtracted.
- **Selection and Go to.** A selected outline is outlined along every ring,
  and Go to fits the box around every part. The Cell Query picture draws
  every ring.

The common single-ring polygon takes none of these paths: it has no `parts`,
no extra columns, and is packed and drawn as before. In a 100,000-cell
synthetic set of 25-vertex cells the shape columns were 27.7 MB before and
after, decoding them took 118 ms before and 118 ms after (best of five), and
packing the rings 32 ms before and 34 ms after.

### Nucleus Boundaries

The first nucleus candidate is drawn as the nucleus layer behind the
`Nucleus boundaries` checkbox, which the Cells section offers only for a
store that has one. `segmentationElements('nucleus', bbox)` reads the whole
`shapes.parquet` the first time the checkbox is on, in the shapes worker, and
filters it by bounds like the cell outlines. Nuclei are matched to table
rows through the region shapes that share their index (spatialdata-io indexes
`cell_boundaries` and `nucleus_boundaries` by cell id), or by the table's
cell ids when the table annotates labels. A cell's first nucleus keeps its
id and later ones get `<id>#nucleus-N`, as on Xenium; each matched nucleus
names its cell (segmentation metadata `cellId`), so hovering it shows the
cell, a click selects it, and the Cell card lists the cell's nuclei in view.
Nuclei that match no row are left out; when none match, every nucleus is
drawn and the log says so. `meta().segmentations` lists the cell and nucleus
outlines. Cell and nucleus outlines are separate viewport requests, and cell
outlines are read only while `Cell boundaries` is on, so neither waits for
the other. On STHELAR bone marrow all 225,906 nuclei matched; in one run on
2026-11-17 the cell outlines were drawn 0.1 s after the view opened and the
nuclei 6.8 s later, most of it the 19.4 MB compressed zip entry from
the BioImage Archive.

### Nucleus Labels

A store with no nucleus shapes element but a nucleus labels element (the first
nucleus label candidate, such as `nucleus_labels`) offers it behind the same
`Nucleus boundaries` checkbox. `segmentationElements('nucleus', bbox)` traces
the nuclei over the view from the raster, as cell outlines are traced
(`NucleusLabelsLayer`, `src/datasets/spatialDataNucleusLabels.ts`), and
`meta().segmentations` lists them as a `zarr` nucleus source. The element's
name picks them; how they belong to cells is read from the data, not guessed
from their numbers. SpatialData has no standard link between a nucleus and its
cell, and Xenium's own nucleus mask numbers nuclei, not cells (the demo run
has 1,414,178 nuclei in 1,414,155 cells, so a cell with two nuclei shifts
every later number), so the viewer does not match them by number. Nuclei
numbered as their cells link to the same cells all the same, as the cell
under them is that one.

- **Linked.** When a labels region the table annotates has the same pixel
  grid as the nuclei (the same levels, sizes, chunking, and placement,
  `sameLabelGrid`), each chunk of both is read as ids and a nucleus takes the
  cell label under most of its pixels (`tallyNucleusCells`); the table's
  `instance_key` or `cell_labels` values name that cell. Such a nucleus has
  the id `<cell>#nucleus-<label>` and names its cell (segmentation metadata
  `cellId`), as nucleus shapes do: hovering shows the cell, a click selects
  it, and the Cell card lists the cell's nuclei in view. A nucleus over no
  cell the table lists is left out. The log says which cell labels link them,
  and how many nuclei of the first view lie in a listed cell.
- **Unlinked.** When no cell labels region has the nuclei's grid, the table
  annotates shapes or nothing, or none of the first view's nuclei lies in a
  listed cell, every nucleus is drawn as `<element>#<label>` with no cell
  link (hover shows no cell, a click selects none), and the activity log says
  why.
- Nucleus labels are read at the first z plane and time point, are outlines
  only (there is no nucleus raster), and are listed among the skipped
  elements when the store has nucleus shapes. Diagnose Dataset checks one
  chunk of their coarsest level, or every chunk on a host that lists its
  folders.

### Labels As A Raster

Cells outlined from a labels element (a table that annotates labels, such as
spatialdata-io's Xenium `cell_labels` or one labels element per CosMx field of
view) can also be drawn as a raster. `SpatialDataDataset.labelRaster()` lists
those labels elements as regions (`SpatialDataLabelRasterRegion`,
`src/datasets/spatialDataLabelRaster.ts`); it resolves null where cells are
outlined from shapes, which have no raster to draw. The Cells section's
`Draw as` control (Outlines, Raster, Both) shows with `Cell boundaries`, and
the choice is not kept in the link.

- **Reading.** A chunk of a pyramid level is read as ids
  (`SpatialDataLabelsReader.ids`, `src/datasets/spatialDataLabelIds.ts`): the
  distinct labels of the chunk and, for each pixel, a 16-bit (32-bit past
  65,535 labels) slot into them, so a pixel costs two bytes. Chunks are
  fetched on the main thread and unpacked in the Zarr decode workers, as
  traces are, and kept in a 128 MiB cache by level, chunk, and plane. Labels
  with `z` or `t` axes follow the image's plane. Label numbers are exact up to
  2^53.
- **Levels.** The finest level whose pixels over the view fit the screen's
  pixel count (at least a million) is read, like the outlines' choice. Labels
  without a coarser level (spatialdata-io writes Xenium `cell_labels` as one
  level) draw only once the view covers 16 million label pixels or fewer, and
  the Cells section says to zoom in until then.
- **Colours.** Each label's pixels take the colour of its cell's point: its
  class, expression, or metadata colour, or the default fill with no colouring
  (as outline fills do), and the Python console's layers win. A cell in no
  shown class (a hidden class) is not painted. A label with no table row gets
  a colour of its own, the same for the id each time. Colours are looked up
  per distinct label of a chunk into a palette, so a new colouring paints the
  chunks already read again and reads nothing.
- **Drawing.** `LabelRasterCanvas` (`src/components/LabelRasterCanvas.tsx`) is
  a canvas between the image and the deck.gl layers, so cells, outlines, and
  points draw over it. Each chunk is painted in 512-pixel tiles, those in view
  only, and drawn without smoothing, placed by the labels element's affine
  (any scale, flip, swap, or turn; axis-aligned tiles snap to whole screen
  pixels so neighbours meet). It takes the `Cell fill opacity`. A view whose
  chunks are still coming keeps drawing the last whole view, as the image
  does, and an unreadable chunk is named once in the activity log.
- **Outlines.** `Raster` alone still reads the outlines, drawn without their
  lines or fills, so hovering and clicking a cell work and the cell's point is
  hidden under its outline as before. `Both` draws the outlines over the
  raster. Screenshots draw the outlines, not the raster, and compare panels do
  not draw one.

## Image

The chosen image element is opened with `openOmeZarrImageWithOptions` using
the store and a planar transform from the element's affine. Per-level dataset
scales are kept; the affine supplies the base scale and origin. Extra channels
open as `#c=N` loaders through `openChannelLoader`, and other planes of a
z-stack as `#z=N` loaders.

An affine that flips, swaps, turns, or shears (`planarTransformFromAffine`)
gives the loader the pixel size along each image axis (the lengths of the
affine's two columns) and a `placement`, an `ImageFramePlacement` in
`src/data/coords.ts`: the affine without that scale, taking the loader's frame
(x along image columns, y along rows, in micrometres) to the coordinate
system. Its columns have length 1, so it is a signed axis permutation for
flips and swaps, a rotation for a turn, and has non-perpendicular columns for a
shear. Tiles keep their frame bounds, and the levels' pixel sizes are
unchanged: a pixel's size along its own axes is the same on screen at any
angle, so the level for a zoom is chosen as for an unturned image.

Everything that reads an image's position goes through the placement:

- **Flipped and swapped** images stay axis-aligned. The morphology canvas
  (`MorphologyCanvas`, the minimap included) selects and caches tiles for the
  viewport mapped into the frame (`unplaceFrameBbox`), snaps each tile's placed
  bounds to whole pixels, and draws the tile turned into place about its
  centre. STHELAR's `he` (37,252 × 11,024 px) lands landscape over the DAPI
  `morpho` image, with nuclei on the hematoxylin.
- **Rotated and sheared** images have parallelogram tiles on screen.
  `tilesForDataBbox` (`src/data/imagePyramid.ts`) takes the viewport back
  through the inverse placement and keeps the tiles whose placed bounds meet
  it (`placedBoundsMeetBbox`); the frame bbox of a view at 45° holds almost
  twice as many tiles as it shows, and the rest are not read. The canvas
  draws each tile with one canvas transform that maps its frame rectangle
  through the placement and the view (`drawTurnedTile`,
  `src/rendering/morphologyCanvas.ts`), skipping tiles wholly off the canvas.
  A turned tile's edges are not on whole pixels, so neighbouring tiles share
  anti-aliased pixels. Channels are drawn added, so the two shares of an edge
  pixel sum to one tile's and no seam shows; a single opaque RGB channel
  draws each tile half a device pixel larger so the shares cover it.
- The **screenshot** (2× and larger included), **compare panels**, and Cell
  Query's pictures draw tiles through the same functions, so they agree with
  the view.
- The **extent**, used to fit the view and by the minimap, is the bounding box
  of the placed frame (`placedImageExtent`): a turned image's box includes the
  corners the image does not cover.
- **GeoJSON annotations in image pixels** (QuPath) map between pixels and the
  coordinate system with the placement and its inverse (`imagePixelToData`,
  `dataToImagePixel`).
- **Image channel conditions** (Cell Query, `% above` and `mean`) map each
  cell into the frame with the inverse placement, then into the level's
  pixels. A rotation or flip keeps the disc a cell is measured over; a shear
  makes it an ellipse in the image's pixels, which the measurement cannot
  represent, so it uses the disc of the same area (the radius divided by the
  square root of the placement's area scale).

Auto-contrast reads the coarsest level's tiles in the image's own frame, so it
does not depend on the placement. There is no pixel readout under the cursor.

When the image is rotated or sheared by more than 1e-4 rad, the activity log's
view line says by how much: `image he (rotated 36.9° clockwise, drawn in
place)`, with `sheared 4.5°` and `mirrored` where they apply. The rotation is
the angle the image's x axis is turned to, clockwise as drawn (y runs down the
screen), and the shear is how far the y axis has moved from perpendicular to
the x axis. Flips, swaps and quarter turns are not mentioned.

An image group of a SpatialData store can also be named as the
[attached image](./h5ad.md#attached-image) of an AnnData table in a
collection entry or H5AD manifest (`…/sample.zarr/images/he`). It is then
placed the way the dataset places it, in the coordinate system shown by
default and in micrometres from the units the store declares, with the same
`planarTransformFromAffine`; with no declared length unit it keeps its own
scale, and the activity log says so.

Native RGB images (exactly three channels with no omero metadata, or channels
labelled/coloured red, green, blue) keep their 0–255 window: the lifecycle
passes `skipNativeRgbAutoContrast` and enables all channels. Other images
start with their first six channels on.

### Other Images As Layers

The coordinate system's other images are listed under `Store images` in the
Image section of the Layers panel (`summary().imageLayers`), each with an
`Add <name>` button that opens it as a
[custom image layer](../ui-reference/layer-panel.md#image) over the
image shown. A Xenium store's morphology image can then be shown over its
registered H&E, or the reverse. The layer is opened at its element's URL
(`…/sample.zarr/images/he`) through `SpatialDataDataset.imageLayer`, which
places it as `image()` places the shown image: by its own transformation to
the coordinate system, scaled to micrometres by the store's units, with the
same `planarTransformFromAffine`. Its metadata alone would not place it:
the multiscales' own scale is in pixels, and the transformation to the
coordinate system is the store's. The activity log says `Custom layer he
placed by the store's transformations`.

The custom layer loader in `App.tsx` (`loadDatasetImageLayer`,
`src/features/morphology/datasetImageLayers.ts`) asks the open store first,
so the same URL typed in `Custom image URL`, kept in a link
(`customImageUrl`), or named in a manifest's or collection's `customImages`
opens placed too. A URL the store does not hold among the system's images,
an image of another coordinate system included, opens as a file of its
own. The layers are cleared when the view changes, as every custom layer is
when the dataset reloads, since their placement belongs to the coordinate
system and units they were opened with.

Checked 2026-12-11 on the AU14 ovary Xenium store (four images in `global`):
the 5-channel morphology image added over the non-rigid H&E puts its nuclei
inside the `xenium_segmentations` cell outlines at 50 µm; and on the
CytAssist breast Visium store, whose hires and lowres images are offered
over the full-resolution H&E.

## Units And Extent

- Coordinates are scaled to micrometers by a factor per coordinate system
  (`src/datasets/spatialDataUnits.ts`): the View options `µm per unit`
  override (`sdUm`), else the x/y axis unit the elements declare, else the
  Xenium pixel size, else an estimate (`cell_area` against segmentation areas,
  the Visium 100 µm spot pitch, or Visium HD `square_NNNum` bin names). When
  none applies the factor is 1 and distances are labelled as units.
  spatialdata-io stores usually declare `unit`, for example full-resolution
  pixels for Visium.
- spatialdata-io's Xenium reader copies the run's `experiment.xenium` into
  the table's `uns/xenium`. Its `pixel_size` (µm per morphology pixel),
  divided by the scale of the `morphology_focus` (or `morphology_mip`) image
  into the coordinate system, is the factor (`xeniumPixelSizeUnits`, source
  `declared`). It is read only when the consolidated metadata lists the
  array and that image is placed in the coordinate system.
- An override, declared units, or the pixel size are known before the
  table's rows are placed (`presetUnits`), so the image opens without waiting
  for the region shapes. Estimated units wait for the placement, so until then
  the image is shown at 1 µm per unit (`provisionalImage`: the affine to the
  coordinate system, unscaled), with lengths labelled as units and the log
  line `Morphology image ready at 1 µm per unit until the units are known`.
  Once the units are known, `image()` opens it placed, and it takes the
  provisional image's place with its channel settings (`Morphology image
placed at the dataset units`). The canvas keys its tile caches by the
  loader's frame (`channelCacheKey` in `MorphologyCanvas`), so the placed
  image's tiles are not drawn at the provisional bounds. Checked 2026-12-11:
  the AU14 ovary Xenium store (0.2181 µm per unit, estimated from label
  pixels) showed its H&E at 1.5 s and placed it under its 73,579 cells at
  3.2 s; the CytAssist breast Visium store (estimated from its spot pitch)
  showed its image at 0.5 s and its spots at 2.2 s.
- Rows that annotate shapes wait for those shapes even when the table has
  `obsm/spatial`: the specification places them by their shapes and does not
  say which frame `obsm` is in, and the LYNX liver sections keep it
  registered to another section, so placing them from it first would put
  them in the wrong place until the shapes arrived.
- `extent` is the union of the table points' bounding box and the image.
- `capabilities.cellBoundaries` is true when there is a table and at least one
  region shapes or labels element. Boundary loading reads `meta()` first, and
  `meta()` treats an image that fails to open as no image, so a broken image
  does not block outlines; its error is shown by the morphology layer.

## Load Sequence

`loadSpatialDataDataset` (`src/features/app-shell/datasetPlatformLoads.ts`):

1. Sets the platform to `spatialdata`; cell boundaries default to on and
   nucleus boundaries to off, unless the link says otherwise
   (`nucleusBounds`).
2. If `Morphology image` is enabled, starts loading the image in the
   background, alongside the steps below: it needs the store's metadata and
   units, not the shapes that place the table's rows. When another dataset is
   open, the image is shown once the new cells replace it. On a first load it
   can show before the cells, and the view fits the image until they arrive.
   Units estimated from the shapes come with the cells, so the image is first
   shown at 1 µm per unit, then placed (see [Units And Extent](#units-and-extent)).
3. Logs `summary()`: coordinate system, image, table, skipped elements.
4. Runs the shared `loadAnnDataOverview` (cells, gene panel, annotation sets,
   embedding options).

Gating is in `SPATIALDATA_PLATFORM_ADAPTER`
(`src/features/app-shell/platformAdapter.ts`): boundaries come from
`dataset.elements(bbox)` and nuclei from `segmentationElements`, with the
nucleus checkbox shown only when `summary().nuclei` names an element
(`nucleusBoundaryControlsVisibleFor`). A store whose `summary().points` names
a points element gets `SPATIALDATA_POINTS_PLATFORM_ADAPTER`, with the
Transcripts section; its transcripts come from the dataset, as Atera's do
(see [Points](#points)). A store shown beside the open dataset, in a
collection panel or the 3D stack, gets it from `loadDatasetPlatformAdapter`,
which asks the dataset's `transcriptSourceName()` for the view's points
element, from the store's metadata without reading the points. The Magic Lens reads the table's cells and expression
rows, as for H5AD.

## Points

A points element is a Dask dataframe that spatialdata writes as Parquet, one
file per partition, in `points/<name>/points.parquet/`. The view shows the
first points element, by name, placed in its coordinate system; the others are
listed as not shown.

Only what spatialdata defines is read (`src/datasets/spatialDataPoints.ts`):

- x and y, and z when the element's `axes` attribute lists it: PointsModel
  names the coordinate columns after the axes. Without `axes`, x and y.
- The feature column that `spatialdata_attrs.feature_key` names, which colours
  the points and fills the gene list. Without one, every point is one feature
  named after the element. A missing value is "(missing)".
- The instance column that `spatialdata_attrs.instance_key` names, shown as
  each point's cell. A missing or empty value leaves the point unassigned.
  Values are shown as stored; none is read as "no cell".

Other columns, such as a quality score, have no defined name and are left
out, so the Transcripts section has no `Min QV`, QV colour or `Gene-only
calls`, and points have no FOV. A column the attributes name and the files
lack fails the read with its name.

The parts are found in a zip's directory, in the host's folder listing, or,
where the host lists no folders (as on the Sanger S3 buckets), by asking for
`part.0.parquet`, `part.1.parquet` and on, six at a time, until one is
missing; a single `points.parquet` file is read when there are no parts.

The points are read whole, once transcripts are first shown or the section
is opened, in a worker (`spatialDataPoints.worker.ts`): x and y through the
element's transformation into µm, z as stored (a planar transformation leaves
it alone), the feature and instance columns as codes into their distinct
values, and the points sorted into a grid of about 128 cells along the longer
side. The footers are read first, and an element over 5,000,000 points
(`SPATIALDATA_POINTS_ROW_LIMIT`, about 120 MB once read) is read by row group
instead (see [Large Points Elements](#large-points-elements)). Reads by box
(`src/datasets/spatialDataPointsQuery.ts`) then visit only the grid cells the
box touches:

- Exact points: those in the view, of the selected features (matched without
  regard to case) when the Feature filter is on Selected genes. A point's ID
  is its row in the element.
- Density: squares of the power-of-two side that puts at most 1,500 over the
  view, aligned to the origin, counting every point or the selected
  features', with a gene marker per feature.
- The grid's counts per cell are the visible-point estimate that Auto and the
  `Exact points` meter use.

`Export Transcripts` and a selection's 3D view read the points in the
selection: the selected genes when there are any, else every point.

On the SE_ISS mouse store (541,355 points in one 14 MB part) the whole read
took 1.9 s in the browser, and an exact view of 6,919 points 239 ms.

### Large Points Elements

Over 5,000,000 points, the worker reads every part's footer instead
(`surveySpatialDataPoints`, a 64 KiB tail each): each row group's rows and
the x and y minimum and maximum its column statistics record. Dask and
spatialdata write row groups as bands of the element, so a view needs only
the row groups whose range it meets
(`src/datasets/spatialDataPointsRowGroups.ts`):

- **Reads.** A view whose row groups hold at most 5,000,000 rows reads them
  (`readSpatialDataPointsRowGroups`), each whole, since the footers carry no
  page index. Each row group's points are kept sorted into a grid of their
  own, and the box reads run over the sets together. Row groups of earlier
  views are kept up to 5,000,000 rows besides the view's, least recently
  used dropped first, so a pan reads only the row groups it adds.
- **Over the limit.** A view that meets more says so in the layer: how many
  row groups and points it touches, and to zoom in. `Export Transcripts` and
  the selection's 3D view fail with the same message.
- **Estimate.** The visible-point estimate spreads each row group's rows over
  its range, so `Auto` chooses density or exact points as for a whole read.
- **Refused.** An element with a row group whose statistics record no x or y
  range is not read, and the Transcripts section says how many lack one.

On the 460-plex store from EBI (`points/transcripts`, 190 parts, 503,517,304
points in 569 row groups), reading the footers took 30 s to 3 min, varying
with EBI, in 380 requests and 12.5 MB. The fitted view and views down to
about 300 µm across touch too many rows (11 row groups, 8.9 million points
at 300 µm); at about 150 µm the view's row groups are read and drawn as
density, and at about 70 µm as 37,024 exact points, the read taking about
39 s on EBI.

## Source Files

- `src/datasets/datasetFactory.ts`: Root probes, `probeZarrRootContent`
- `src/datasets/spatialDataCatalog.ts`: Root check, store opening, catalog, view
  and table selection
- `src/datasets/spatialDataTransforms.ts`: Transform parsing and affine maths
- `src/datasets/spatialDataShapes.ts`: GeoParquet / WKB shapes reader and shape
  columns, run in a worker by `spatialDataShapesWorker.ts` (`src/workers/`)
- `src/datasets/spatialDataPoints.ts`: Points reader: layout from the
  element's attributes, parts, grid sort; run in a worker by
  `spatialDataPointsWorker.ts`
- `src/datasets/spatialDataPointsQuery.ts`: Exact points, density squares and
  grid counts over the points read
- `src/datasets/spatialDataPointsRowGroups.ts`: Row groups placed in µm, those
  a view meets, their estimate counts, and the cache of row groups read
- `src/datasets/shapeElementGeometry.ts`: A polygon shape's rings and parts as
  an element's geometry
- `src/datasets/spatialDataLabels.ts`: Label outline tracing and caching
  (`spatialDataLabelTrace.ts`)
- `src/datasets/spatialDataUnits.ts`: µm-per-unit override, declared units, and
  estimates
- `src/datasets/spatialDataDataset.ts`: `SpatialDataDataset`: coordinates,
  boundaries, image and image layers, delegation to the table
- `src/features/morphology/datasetImageLayers.ts`: Opens a custom layer that
  names one of the store's images through the store
- `src/datasets/h5adDataset.ts`: AnnData table reader (`readAnnDataZarr`)
- `src/zarr/zarrStores.ts`: Fetch store, consolidated store, chunk LRU
- `src/zarr/zarrZipStore.ts`: Zipped stores: central directory, store root,
  Parquet entries
- `src/zarr/omeZarrLoader.ts`: Image pyramid
- `src/data/datasetDiagnostics.ts`: Diagnostics: store, catalog, table chunks,
  image and labels chunks, drawn `shapes.parquet` and nucleus shapes

## Known Limitations

- An Icechunk repository holds only Zarr arrays and groups, so a SpatialData
  store copied into one keeps its images, labels, and tables but not its
  shapes and points, which are Parquet files. Copy every Zarr key
  (`zarr.json` and chunk keys) into the repository's store; tested with
  spatialdata's `blobs` example (labels, image, table).
- Additional points elements and tables are not shown, nor images of
  another coordinate system; the shown system's other images can be added
  as layers ([Other Images As Layers](#other-images-as-layers)). Labels
  elements are drawn as traced outlines or, for the cells a table annotates,
  a raster too (see [Labels As A Raster](#labels-as-a-raster)).
- A points element over 5,000,000 points is shown only in views whose row
  groups hold at most 5,000,000, and not at all when its row groups record no
  x and y range (see [Large Points Elements](#large-points-elements)).
  Collection panels and the 3D section stack do not show SpatialData points.
- `Browse Store` reads a points element as one table from the folder of
  Parquet parts it keeps in `points/<name>/points.parquet`, once the tree lists
  the parts (a zip's directory, a walk's listing, or a consolidated store's
  folder listing): the schema (the first part's), the rows summed over the
  parts, and the rows a page at a time, each page read from one part.
- Larger `points` could be read by viewport only coarsely. In the 460-plex example
  (503.5 million transcripts, 8.8 GB in 190 Parquet parts, stored in the zip)
  every row group carries x/y min/max: parts are x strips 250-1,000 µm wide
  and row groups are y bands of about a million rows within them. There is
  no page index, so a 100 µm view still reads 6 row groups (4.7 million
  rows, 23 MB of x, y, gene, and QV), a 500 µm view 45 MB, and the whole
  slide 2.35 GB. STHELAR's `points/st` is one deflated zip entry (156 MB)
  that would be read whole. Checked 2026-11-17 by reading every footer.
- Only one coordinate system is shown at a time, with one image as the
  dataset's own. They are chosen automatically; the `Coordinate system` and
  `Image` selects in View options override the choice and reload the store,
  which clears the layers added from it.
- Only one table is read at a time. Every table is offered in the `Table`
  select, including tables that annotate no region (such as STHELAR's
  `features_*` embeddings). Those place rows from `obsm` as an H5AD would, so
  they fail to load when `obsm` has none of the
  [coordinate keys](./h5ad.md#coordinates-obsm).
- Images placed with a rotated or sheared affine are drawn turned, in place,
  as flips, x/y swaps and turns by multiples of 90° are; turns and shears
  under 1e-4 rad are dropped. Only an affine that collapses the plane is
  skipped, and named among the skipped elements in the activity log. No
  reference store has a rotated image: this is covered by unit tests with
  synthetic stores and a mocked canvas, and was checked on 2026-11-30 in the
  browser on a synthetic 1,024 × 768 px store (4 pyramid levels, 128 px
  chunks) turned 25° and then 15° with a 0.3 shear: the corner markers, an
  unmirrored letter, the minimap, and the log line were right and the tile
  edges left no seam. It has not been opened from a real store, and the
  cells' alignment on it was not looked at. The 3D view of a z-stack
  (`VolumeViewer`) does not read the placement for any image, so it is not
  turned either. A sheared image is measured by Cell Query as discs of the
  same area, not as ellipses.
- Images open on `omero.rdefs.defaultZ`, else the middle plane, and have
  the `Z plane` control like other z-stacks; an image with a `t` axis has
  `Time point` and `Play time points`. Labels with a `z` or `t` axis follow
  the image's z plane and time point; a label axis shorter than the image's
  shows its last plane, and the activity log says so. Cells, shapes and
  tables are the same at every time point. spatialdata 0.9.0 does not write
  a `t` axis, so such a store is written by other tools
  ([Phase 28](../plan/phases/28-time-points.md)).
- Holes and parts are read from SpatialData shapes and MERSCOPE cell
  boundaries only. Imported segmentations (`vectorSegmentation.ts`, for an
  AnnData's polygon labels) and Visium HD cells still keep one ring.
- Shapes are read whole, not by viewport. spatialdata-io writes
  `shapes.parquet` as one row group with no per-shape bounding boxes (598,222
  rows in the 460-plex example), so a range read cannot skip cells out of
  view. The 97 MB download and decode run in a worker.
- A zipped store needs consolidated metadata like any other. Deflated zip
  entries are read whole, so a compressed `shapes.parquet` is downloaded in
  full before any of it is parsed.
- Over HTTP, diagnostics send a `HEAD` for at most 2,000 table chunks. In a
  larger table they take every array's first and last chunk, then the other
  chunks of string arrays (`obs/_index`, `var/_index` and other text columns),
  since the viewer cannot read a table with one of them missing, then the
  rest spread at even steps over the numeric arrays (`sampleTableChunks`).
  On a host that lists its folders (S3 ListObjectsV2 or index pages,
  `createZarrFolderLister`), every table chunk is also checked against the
  listing of its array's folder (`folderListingChunkLister`), at most 400
  folders of up to 20,000 names each, so a missing chunk between two sampled
  ones is found (`not in the listing`); the sample is still requested,
  because a listed chunk can be refused. A requested chunk the listing lacks
  counts as missing even when the host answers 403, as a bucket that refuses
  keys it does not hold does, so a skipped numeric chunk warns rather than
  fails. The message says
  `3,010 listed (1,999 of them requested)`. Elsewhere a missing chunk between
  two probed ones can still pass, and the message says how many were sampled
  of the table's total. For the image and each labels region, a listing host
  has every chunk of every level checked (of the coarsest level alone when
  the finer ones have more folders than that), with the first chunk
  requested; elsewhere only that first chunk of the coarsest level is.
  An Icechunk repository keeps chunks where its manifests say, so its first
  200 table chunks are read through the repository instead. A zipped store has every chunk checked against its
  directory; image and labels chunks absent only from finer levels pass with
  a note, as writers such as zarr-python 3 skip empty chunks (304 of 1,148 in
  the 460-plex image).
