# Spatial Explorer User Guide

This guide walks through common tasks. For a control-by-control reference see
the [UI reference](./ui-reference.md).

## Loading Data

With no dataset open, the canvas shows the start screen: paste a source URL
in `Dataset or image URL` and choose `Load Dataset`, or pick an example or a
recent dataset. Later, open another dataset from the dataset name menu in the
top bar, which has the same form, recent datasets and examples. A link that
names a dataset (`?dataset=…`) opens it straight away. Any of these can be
given by its `https://` address or by its
[S3 address](./host-your-own-data.md#s3-addresses) (`s3://bucket/key`), with
the endpoint, region and addressing beside the field. A private bucket is
read with [your own credentials](./host-your-own-data.md#private-buckets),
which stay in the tab. Supported sources are:

- Xenium output folders containing `experiment.xenium`.
- Atera output folders containing `experiment.spatial`, or such a folder
  zipped whole without compression, such as `<run>_outs.zip`.
- Standard Visium (55 µm spots) Space Ranger `outs/` folders.
- Visium HD Space Ranger output folders containing `binned_outputs/`.
- Vizgen MERSCOPE region folders containing `cell_by_gene.csv` and
  `cell_metadata.csv`; re-segmentations and GEO deposits through a manifest.
  The image comes from the run's `.vzg`: pick the stain and z plane in the
  Image section. Each is a separate download, shown with its size.
- NanoString / Bruker CosMx flat files: the address of any of a run's files
  (`<run>_exprMat_file.csv`, `<run>_metadata_file.csv`, `<run>-polygons.csv`,
  gzipped or not) opens the run, and a folder whose index page lists one run
  opens it. Cells, genes, metadata and cell outlines are shown; transcripts
  are not. Legacy exports record no pixel size, so their positions are in
  pixels unless a manifest gives `micronsPerPixel`.
- Direct AnnData `.h5ad` file URLs, including Visium files from scanpy,
  squidpy, or CELLxGENE, and AnnData Zarr stores written by
  `adata.write_zarr`.
- SpatialData Zarr store URLs, such as `sample.sdata.zarr`, or a zipped store
  such as `sample.zarr.zip`.
- Icechunk repository URLs ending in `.icechunk` that hold AnnData,
  SpatialData, or an OME-Zarr image.
- A BigDataViewer or BigStitcher dataset's `.xml` URL, with its HDF5 file
  N5 folder or OME-Zarr images beside it, or the `.h5` itself (without its XML, the voxel size and
  channel names are unknown).
- Direct OME-TIFF, TIFF, QPTIFF, SVS, NDPI, ND2, CZI, LIF, PNG, JPEG, or OME-Zarr image URLs, including
  a zipped OME-Zarr such as `image.ome.zarr.zip`. A PNG or JPEG is read
  whole and shown at 1 µm per pixel, since the resolution these files
  record is a print setting. An OME-Zarr written by
  bioformats2raw (as in the BioImage Archive) opens
  its first image series. An OME-Zarr z-stack opens on the plane its OMERO
  rendering settings name (`defaultZ`), or the middle plane; `#z=N` on the
  image URL opens plane N, as `#c=N` opens channel N.
- A [dataset manifest](./dataset-manifest.md) URL ending in `.json`.
- A [dataset collection](./dataset-collections.md) of any of these. Given
  in the form, or as `dataset=`, it opens as a collection in place, and the
  address becomes `collection=<url>` (see [Collections](#collections)).

### Choosing A Reader

The viewer works out what an address holds from its name and the files it
finds there, and that is the way to open data. When it gets it wrong, or
cannot tell, such as for a download link whose name hides that it is an
`.h5ad`, or a folder whose manifest names the wrong platform, choose the
reader yourself: the cog at the end of `Dataset or image URL` opens a list of
`Detect automatically` and the platforms (Xenium, Atera, Visium, Visium HD,
MERSCOPE, CosMx, H5AD, SpatialData, Image). `Load Dataset` then opens the address
with that reader only. It looks for that platform's files under their
standard names and reads no manifest. A file opens as the chosen kind, and a
Zarr store as AnnData, SpatialData or an OME-Zarr image whatever its root
says. While a reader is chosen the cog is coloured and has a dot.

The reader goes into the link (`reader=`) and into Recent, so the dataset
opens with it again. If the files do not fit, the error says the address was
opened with that reader: choose `Detect automatically` to go back. To fix the
reader for everyone who opens a dataset you host, write a
[manifest](./dataset-manifest.md) that names its `platform` instead.

### Browsing A Zarr Store

When the address is a Zarr store (a `.zarr` folder or a group inside one, a
`zarr.json` or `.zattrs` file, a zipped store such as `sample.zarr.zip`, or an
Icechunk repository), `Browse Store` appears next to `Load Dataset`. For a web
address named otherwise, such as a SpatialData store saved as `mouse.sdata`,
the viewer reads the folder's root `zarr.json` or `.zgroup` once the address
has been left unchanged for a moment, and shows `Browse Store` if it is a
store. It opens
the Store structure drawer over the right of the canvas, without loading the
store as a dataset, so it also works for stores the viewer cannot open:

- A summary: Zarr version, where the list of nodes came from, what the root's
  attributes say wrote it (such as `SpatialData 0.1` or `AnnData 0.1.0`), and
  how many groups, arrays and files it holds.
- A tree of groups and arrays. Each row shows a node's role where its
  attributes give one (`categorical`, `image, 5 levels`, `SpatialData
shapes`), and its data type and shape or how many items it holds. `Filter
by name or path` narrows the tree; a filter with a `/` matches whole paths.
- The selected node's details: path, shape, data type, chunking (shards and
  the chunks inside them for sharded v3 arrays), codecs, fill value, decoded
  size, its attributes and its Zarr metadata document, and for stores read
  over HTTP its own address, which `Copy` copies.
- `Values` for an array, as for an HDF5 dataset: the first 100 values of a
  1D array, or the first 100 rows and 20 columns of a 2D one, at index 0 of
  any further dimension. Only the chunks holding them are fetched, from the
  store the tree came from, zip and Icechunk included. They are read when the
  array is selected if those chunks decode to at most about 4 MB (strings
  counted at 32 bytes each); otherwise the panel says how much it may read and
  waits for `Read Values`.

Stores with consolidated metadata, zipped stores and Icechunk repositories
list every node. Without consolidated metadata the store is walked from its
root: a host that lists folders (an S3 bucket that allows listing, or a server
with index pages) names every child, and otherwise only the children that a
group's attributes name are found: AnnData encodings, OME-NGFF multiscales,
labels, plates and wells, bioformats2raw series, and SpatialData's element
groups. Groups whose children could not all be found are marked `not listed`.
Zip directories and folder listings also show files that are not Zarr, such
as a SpatialData element's Parquet files, and a zip gives the stored size of
each array's chunks. The walk stops after 5,000 nodes. A store with
consolidated metadata over HTTP shows Zarr nodes only until you select or open
a group: if the host lists folders, that folder's other files then appear, with
their sizes where the host gives them. Nothing else is listed, and a host that
lists no folders is asked once.

A zip that holds no Zarr store, such as a Xenium or Atera run folder zipped
whole (`<run>_outs.zip`, which also opens as the run), is listed too, as a plain folder of its files, so
you can see what it holds and open its HDF5 files (see below).

### Browsing A Folder

`Browse Folder` appears next to `Load Dataset` for any web or S3 address. It
opens the Folder listing drawer on the folder the address is in (or on the
folder itself, for an address ending in `/`), with the address's own entry
marked:

- The folder's path from the bucket (or host) down, each part a link up.
- Its folders and files, with sizes where the host gives them, `Filter by
name` for folders of more than 20 entries, and 500 rows at a time.
- A folder's name lists it. `Load` loads an entry as a dataset, as if its
  address were typed in, and closes the drawer. `Browse` opens a Zarr store,
  Parquet file or HDF5 file in the drawer, with `Back to Folder`. A folder
  that is a Zarr store under another name, such as `mouse.sdata/`, gets
  `Browse` a moment after the listing shows, once the viewer has read its
  root `zarr.json` or `.zgroup`.

Whether a host lists its folders cannot be told from the address, so the
viewer asks: first for an S3 listing (ListObjectsV2, at the bucket an `s3://`
address names, or for an HTTPS address at the host as a virtual-hosted bucket
and then at its first path segment as a path-style one), then for an index
page. An S3 bucket whose policy lets anyone read files but not list them
answers with an `AccessDenied` error, and the drawer then says "This bucket
does not allow listing" with the bucket's name: its files still load by
address, and its owner can allow public listing (`s3:ListBucket`) to make it
browsable. A host that answers neither way gets "This host offers no folder
listing". A private bucket lists with credentials that allow `s3:ListBucket`.

### Browsing A Parquet File

When the address is a Parquet file (ending in `.parquet`, `.parq` or `.pq`),
`Browse File` appears next to `Load Dataset` instead. It opens the drawer on
the file and reads only its footer, so a 1.4 million row `cells.parquet` takes
a request for its size and one for its last 512 KB:

- A summary: format version, the writer (`created_by`), what the key-value
  metadata says wrote it (such as `GeoParquet 1.1.0`, `pandas 2.2.3` or
  `Arrow schema`), the numbers of rows, columns and row groups, and the size
  of the file and its footer.
- The schema as a tree. Each column shows its type as a reader sees it
  (`string`, `int64`, `timestamp[us, UTC]`, `list`) and its compressed size;
  GeoParquet geometry columns and pandas index columns are marked.
- The selected column's details: physical type and annotation, repetition,
  compression and encodings, compressed and uncompressed size, values, nulls,
  the least and greatest values from the row groups' statistics (the first
  bytes, in hex, for binary columns such as WKB geometry), whether it has a
  dictionary, a page index or a bloom filter, and for a GeoParquet column its
  geometry types, CRS and bounding box.
- For the file itself: its row groups with their rows and sizes, and its
  key-value metadata, with JSON shown as JSON.

In a store's tree, a Parquet file in a zip or a listed folder, and a
SpatialData shapes element whose `shapes.parquet` the consolidated metadata
does not list, have `Browse File` in their details. The file opens in the
drawer in place of the store, and `Back to Store` returns to the tree as it
was. A file that the zip compresses must be downloaded whole to read its
footer, and its details say so. SpatialData points are a folder of Parquet
parts (`points/<name>/points.parquet/part.0.parquet`, …): once the tree lists
them, `Browse File` on the folder or the points element opens all the parts as
one table, with the rows, row groups and statistics of every part (the first
256 for a larger folder), a note if a part's columns differ from the first
part's, and `Rows` that read only the part a page is in. A part can still be
browsed alone from its own row.

`Rows`, beside `Columns` under the summary, shows the file's rows 20 at a time,
with each column's type under its name. It starts with the first 20 rows (or
the rest of the first row group, if that holds fewer), and `Previous Rows`,
`Next Rows` and `Go to row` move on; a page never crosses from one row group
into the next. Nulls show as `null`, WKB geometry as its type and size
(`Polygon, 25 points`, `Point (4131, 4636)`), other binary as its length and
first bytes, and lists and structs as JSON. Only the pages of each column up to
the page shown are read: 20 rows of a 14 MB shapes file written by pyarrow take
about 1.3 MB. Writers that store each column chunk as one page, as fastparquet
does, make that the whole row group, so when the row group is over 8 MB the
view says how much it may read and waits for `Read Rows`, and does the same
for a page in another row group that large. The columns of such a file are
kept once decoded, up to 64 MiB for the tab, so the pages that follow in the
same row group read nothing and the note says "read 0 B".

### Browsing An HDF5 File

When the address is an HDF5 file (ending in `.h5`, `.h5ad`, `.hdf5`, `.loom`
or `.he5`), `Browse File` opens the drawer as "HDF5 file". The file is read by
range in a worker, so only the object headers are fetched: a 333 MB H5AD with
309 groups and datasets takes about 10 MB in 18 requests, and a 433 MB Xenium
`cell_feature_matrix.h5` about 3 MB in 4. The server has to answer range
requests; one that does not gets an error rather than a download of the whole
file.

- A summary: what the file was written as (`AnnData (encoding 0.1.0)`, a 10x
  feature-barcode matrix, Loom), how many groups, datasets and links it
  holds, its size, and what reading its structure took.
- A tree of groups and datasets, with the same AnnData role badges as a Zarr
  store (`dataframe`, `CSR matrix`, `categorical`), each dataset's data type
  and shape, and links whose target is missing or in another file.
- The selected dataset's details: shape and max shape, data type (as numpy
  names it: `float32`, `bool`, `string (UTF-8, variable length)`,
  `compound {x: int32, y: float64}`), byte order, chunks, filters
  (`shuffle → gzip (level 4)`), decoded size and attributes.
- `Values`: the first 100 values of a 1D dataset, or the first 100 rows and
  20 columns of a 2D one. They are read when the dataset is selected if that
  reads at most about 4 MB; otherwise the panel says how much it may read and
  waits for `Read Values`. A ragged array, read whole, always waits.
  Datasets compressed with an HDF5 plugin filter are read with its plugin,
  fetched the first time one needs it: BZip2, LZF, Blosc, Blosc2, LZ4, bitshuffle, ZFP, Zstandard, JPEG, BitGroom and BitRound. A dataset under any
  other plugin cannot be read here, and the panel says so.

The walk lists the groups near the root first, stops after 5,000 objects and
marks the groups it did not finish as `not listed`. A soft link to a group it
is in is listed, not followed.

An HDF5 file does not have to be at the address in the field:

- **In a store's tree.** An HDF5 file in a listed folder, or in a zip, has
  `Browse File` in its details, as a Parquet file does. The file opens in the
  drawer in place of the store, and `Back to Store` returns to the tree as it
  was.
- **In a zipped run.** Enter the zip's address, choose `Browse Store`, and
  select the file, such as `cell_feature_matrix.h5` in a Xenium run's
  `outs.zip`. A file the zip stores uncompressed is read in place by range,
  just as at its own address: only the parts read are fetched from the zip, so
  a 433 MB matrix takes a few MB. A file the zip has deflated can only be
  inflated from its start, so it is downloaded whole, which the details say.
  That is done up to 300 MiB; over that, `Browse File` is turned off and the
  details say to zip the folder without compression (`zip -0 -r`) or host the
  file unzipped, so a large compressed file is never downloaded whole.

Loading another dataset keeps the current one open until the new one is
ready. If the new one cannot be opened, for example because the address is
wrong, a message says why and the current dataset stays. The same goes for a
change of the open dataset's view (a Visium library, a SpatialData table,
coordinate system or image, an Atera or MERSCOPE image): if it is cancelled,
cannot be opened or is replaced by loading another dataset, the view on screen
stays, and so do its control and link.

Work in progress is listed at the bottom left of the view. Loading a dataset,
diagnostics, transcripts, Magic Lens scans, embeddings, cell details and ROI
queries can be stopped with `Cancel` there. Cancelling one leaves the view as
it was before the task started: a cancelled dataset load keeps the dataset
already open, and cancelled transcripts go back to the points or squares
shown before. A cancelled task does not start again until you move the view,
pick another cell, or start it yourself. Exact transcript loads show how far
they have got as a percentage.

When a dataset folder contains an `explorer.json` manifest, the viewer reads
files from the locations it lists and applies its display defaults (genes,
cell colour, layer toggles, opacities, image channels). The activity log, in
the info drawer's Diagnostics section, shows `Using dataset manifest …` when
one is used.

`Morphology image` is enabled by default so the OME-TIFF layer loads with the
dataset when a source provides one. Visium and Visium HD relabel this control
as `Tissue image`. Disable it before loading when you only want cells, bins, or
overlays. Use `Boundary limit` (under Advanced, or in Settings) to control when
true Xenium cell polygons are requested for the current viewport.

Many outlines in view are drawn simplified: while zoomed out, a large set of
cell or nucleus outlines (250,000 vertices or more, about 10,000 Xenium cells)
is drawn with fewer vertices, so it pans and zooms smoothly. Each outline stays
within half a screen pixel of the one read, and zooming in draws more of its
vertices. `Simplify outlines`, beside `Boundary limit`, turns this off to draw
every vertex; screenshots are simplified for their own pixel size.

The app detects the source platform before loading. Platform-specific controls
appear only when the active source supports them. For example, image-only
sources have no Cells or Transcripts section, Magic Lens or cell cards, while
Visium, Visium HD, CosMx and H5AD have no Transcripts section. A SpatialData
store has one when its view has a points element, and a MERSCOPE region when
it has `detected_transcripts.csv`.

### Examples And Recent Datasets

The start screen's examples are public datasets listed in the repository's
[`examples/`](../examples/README.md) folder, read from GitHub when the start
screen opens. Each card names the dataset, its platform and where the data
comes from. Clicking a card opens the example in place; Ctrl-click or
Cmd-click opens it in a new tab. A card for a [collection](#collections)
says how many datasets it lists, and opens the collection and its first
dataset in place, the same way. If GitHub cannot be reached, the start
screen says so, offers `Retry`, and still offers the Xenium demo dataset.

The last eight datasets you opened are listed under Recent, in this browser
only, each with the reader it was opened with if you chose one. Remove one
with its ×, or delete them all, with the other things the viewer saves in this
browser, from Settings › `Clear Saved Data`. If the first dataset cannot be
opened, the start screen comes back with the reason above the form.

### Collections

A [dataset collection](./dataset-collections.md) lists datasets to browse
together, such as the sections of one study. Open one with
`?collection=<url>` in the address; a collection's URL in the dataset form
or as `dataset=`, or a folder whose `explorer.json` is a collection, opens it
in place, in place of any collection open. The viewer opens its first dataset
and lists the others
in a bar under the canvas, grouped by time point, donor or whatever the
collection groups them by. Each has a preview of its cells
coloured by the selected genes, each up to its own 99th percentile, so you
can see where a gene is high in every section before opening anything. To
compare levels instead, put them all on one scale: click the number at the
top end of the `Gene scale` gradient in Cells and type a score (`Reset`,
after the `Gene scale` label, puts it back): the view, the legend and every
preview then use it, as you move between sections and genes. With cells coloured by an annotation
set, previews show its classes instead: Alt-click (Option-click) or
Shift-click a class's checkbox in the legend, or press Enter on it, to show
only that class and see where that cell type
is in each section. To show a group of classes, such as every
astrocyte cluster, uncheck all with the checkbox by the set's name in Cells,
type part of their name in the set's search box, and check the box again:
it then applies to the matching classes only. `Expand collection` (the arrows next to "Collection") shows every preview larger, as a grid over
the view, to compare more sections at once; its `Size` slider makes the
previews larger, to see more of each section, or smaller, to fit more on
screen. Previews out of view are read too, after those in view; on a slow
connection, turn off `Read every preview` (the arrow next to "Collection")
to read only those you scroll to. Choosing one opens it in place and
keeps the selected genes, the annotation set with its hidden classes and
colours, and the cell colouring, so you can step through sections with the
same gene or cell type. While cells are coloured by genes, `Order by mean
expression` (bars of falling length, next to `Previews`) lists each group's
datasets by their mean expression of the selected genes per cell, highest
first, over every cell of the section; a dataset not read yet comes last and
moves into place once it is. `Share` copies a link with the collection and
the open dataset. Close the bar with its ×, or by opening a dataset that is
not in the collection.

Every other dataset of the collection shows a `Show beside` toggle (two
columns) on its preview. Turn it on for up to three datasets to see them
beside the open one. Sections registered to each other (the same
`coordinateSystem`) open linked, with one view: pan or zoom any of them and
all follow. Others open unlinked, each fitted to its own cells. The chain
button in a panel's header links or unlinks it; linking keeps it where it
is, at an offset, so sections lined up by hand then move together, and the
target button resets the offset. The panels show cells coloured like the
main view; the image button in a panel's header loads that section's image
under them, and the channels button beside it chooses that panel's channels,
colours and windows. The cell boundaries button (two outlines) draws that
section's cell boundaries in its panel once you zoom in below the
`Boundary limit`, as the main view does. Choose `Open` in a panel to swap
that section into the main view, with its other tools. A link from `Share` opens with the same sections beside the
dataset. See [Side by Side](./dataset-collections.md#side-by-side).

When the collection also gives each of those sections its depth (`z`), the
bar's `Stack in 3D` button (three layers) stacks them all in 3D over the
view, coloured by the selected genes, annotation set or metadata track, so
you can follow a gene, cell type or measurement through the block. Drag to rotate; `Depth` stretches the
stack along z, as serial sections are thin next to their width; `Other cells`
shows or hides the faint outline of cells that are not highlighted. `2D View`
returns to the view. See [3D Stack](./dataset-collections.md#3d-stack).

## Spatial Navigation

Use mouse pan and zoom for normal navigation. The spatial view is also keyboard
focusable:

- Arrow keys pan the spatial view the way they point, at any zoom.
- Shift plus an arrow key pans farther.
- `+` and `-` zoom in and out by one level, as the zoom buttons do.
- `Home` resets to the fitted dataset view.
- A ring marks the centre of the view while it has keyboard focus. `Enter`
  opens the cell, spot or bin there in its card. With Box selection on (`R`),
  `Enter` selects everything in view, so you can frame a region with the
  arrow keys and `+`/`-` and select it without a mouse.
- With Ctrl, Cmd or Alt held, these keys go to the browser, so page zoom and
  back and forward still work.

Everything else is reachable with Tab. The tool buttons are one stop: use the
arrow keys to move between them. Closing a card, a menu or the Embedding panel
puts focus back where you were.

`?` (or the Help button in the top bar) lists every keyboard shortcut and links
to these guides. The tool letters, `F`, `\` and `?` work anywhere but in a text
field; if they clash with speech input or assistive technology, turn off
Settings › `Single-key shortcuts` (the choice is kept in this browser, through
`Clear Saved Data` too). Shortcuts with Ctrl or Cmd, `Esc`,
and the keys of the focused view are not affected. A small ⓘ beside some
controls, such as `Expression detail`, `Combine genes`, `Min QV` and
`Boundary limit`, explains the term when you point at it, tab to it or tap it.

The URL hash updates with the current dataset URL, viewport, selected genes,
the selection shown in the card, open panels, tool, cell card, hidden layers,
hidden annotation classes, and control state. `Share` in
the top bar copies the link to share the same view. Older links with `tab=`
still work. Each dataset you open is a step in the browser's history, so Back
returns to the previous dataset, or to the start screen.

### Making A Figure

`Screenshot` (the camera in the top bar) saves the spatial view as a PNG for
a figure. Frame the view, then pick:

- **Scale**: the PNG is 1, 2, 4 or 8 times the size of the view on screen.
  The line under it gives the size in pixels, µm per pixel and the size in
  print at the `DPI` you set (300 to start). The image is read at the detail
  the larger size needs, and points, outlines and text grow with it, so the
  PNG looks like the screen, only sharper.
- **Include**: the scale bar, legend and axes start from Settings; the
  selections' outlines start on, and so does `Measurement`, the line drawn
  with the Measure tool and its length, where there is one. With panels
  beside the view, `Names` puts each viewer's name at its top.
- **Background**: black as on screen, white, or transparent.

With sections side by side, or an image shown beside itself, the PNG holds
every viewer as the screen lays them out, each in its own channels. A panel
gets its own scale bar where its unit is known: the open dataset's own
panels, and sections registered to it. A section in another coordinate
system has none until it is opened; the popover says so.

The 3D views are saved as shown too: the z-stack or the cells in 3D in the
main view's place, and the section stack as the whole PNG, from the same
angle at the larger size. A 3D view has no scale bar or axes, as a
perspective has no one scale; the cells and the stack in 3D get a legend of
their colours.

The PNG draws every loaded cell, where the screen draws a sample of a large
dataset zoomed out; the popover says so. It also says when expression is a
sample at this zoom or transcripts are density squares: set
`Expression detail` to `All cells`, and the transcripts' `Detail` to `Exact`
(or zoom in), for a complete figure. A screenshot that reads a lot of image
asks first, and you can cancel it from the popover or the loading list. The
file records the dpi, the dataset, the view in µm and when it was made.

## Layers And Genes

The layer panel's Image section controls dataset image opacity, image
channels, and custom image layers. Hover tooltips and the coordinate unit are
in Settings, and the Measure tool (`M`) measures distances. For an OME-TIFF,
ImageJ or OME-Zarr z-stack (such as Xenium `morphology.ome.tif`, the Atera 3D
DAPI stack chosen under `Morphology`, a Fiji hyperstack, or a BioImage Archive
OME-Zarr), `Z plane` picks the plane shown; it opens at the middle plane, or
at the plane an OME-Zarr's OMERO
rendering settings name. For an OME-Zarr with time points (a time-lapse, such
as IDR's idr0052A), `Time point` picks the time shown; it opens at the time
point the OMERO rendering settings name, else the first, and keeps the z
plane. `Play time points` steps through them at the chosen `Speed`, and
`Loop` starts again from the first. Each time point is shown once it has
loaded, so a slow one holds the last a little longer; moving the slider,
switching to 3D or taking a screenshot stops it. The next time points load
while one is shown, and played ones stay in memory, so a second loop replays
without reading them again. A new z plane or time point replaces the old one
whole once it has loaded, or tile by tile after 2 s on a slow connection.
For an ND2 taken at several stage positions (a multipoint time-lapse, for
example), `Position` picks the field of view shown, by the names the file
gives the positions where it names them; it keeps the time point and z
plane, and the share link keeps the position. A BigDataViewer dataset of
several angles or illuminations shows one at a time the same way, with
`Angle`, `Illumination` or `View` (when more than one of these varies) in
place of `Position`; its tiles open as one image where their registrations
place them, and otherwise have `Tile`. A CZI of
several scenes has `Scene`. A LIF tile scan opens stitched, and has `Tile`
when its image URL names one tile (`#p=N`). A LIF file holds a
project's images: `Image` switches between them, each opened as a dataset
of its own. Where a BigDataViewer dataset's
setups differ in size, such as an electron microscopy volume beside light
microscopy channels, `Image` switches between them.
Label outlines with z planes or time points (SpatialData labels, AnnData
labels, an imported OME-Zarr mask) follow the image, and a new plane is shown
once its outlines have loaded too; cells and tables stay the same at every
time point.
Contrast stays the same at every time point. For an OME-Zarr z-stack, `View` › `3D` shows the
whole stack as a volume you can rotate, with axes at the top right showing
which way x, y and z run (click one to look along it), `Max intensity` and
`Translucent` rendering and a `Depth` stretch for stacks whose plane spacing
is unknown; `2D View` returns to the plane. The rendering stays as you left
it when you come back to 3D, and a link keeps it. It draws the first six enabled
channels and says so when more are on. In 3D, `Time point` loads that time
point's volume and keeps showing the last one until it is ready; `Play` is
2D only. `Planes` reads every 2nd, 4th… plane instead of every one, which is
faster. It matters most for a CZI, LIF or ND2 file, which keeps no smaller
copies of its planes, so 3D reads each plane whole; their planes already read are
kept in the browser for next time. Xenium, H5AD,
and cell-like views expose cell fill and boundary opacity under Cells ›
Appearance when cells are available. `Nucleus boundaries` there draws Xenium
`nucleus_boundaries.parquet`, Atera nuclei, and a SpatialData store's
`nucleus_boundaries` shapes, and Visium HD exposes cell and nucleus
segmentation toggles when segmented outputs are detected. Each checkbox loads
its own outlines, so cell outlines appear without waiting for nuclei.
Hovering a nucleus shows its cell; clicking it selects the cell, and the Cell
card lists the cell's nuclei with their area and circularity.

Custom image layers accept remote OME-TIFF or OME-Zarr URLs and render through
the same channel controls as dataset morphology. A SpatialData store's other
images in the coordinate system shown are listed above the URL form under
`Store images`, and each `Add` places one as the store does. A dataset manifest or a
collection entry can list layers to open with the dataset, such as a
registered post-Xenium H&E over the focus image (see the
[manifest](./dataset-manifest.md#custom-image-layers) and
[collection](./dataset-collections.md#custom-image-layers) docs).

The minimap at the bottom right of the canvas shows the whole dataset (its
image, or its cells as dots) with the current view as a box; click or drag on
it to move the view. Settings › `Show minimap` hides it, and Settings ›
`Show axes` adds rulers with the coordinates along the top and left edges of
the canvas, in the scale bar's unit. `Show legend`, `Show navigation buttons`
and `Show scale bar` in Settings hide the legend, the zoom and fit buttons
(the `+`, `-` and `F` keys still work) and the scale bar. `Hover tooltips`
turns off the tooltips over cells and bins, in the main view, the sections
shown beside it and the 3D views; transcripts keep theirs. These settings are
kept in the share link.

The Cells section's Genes picker supports individual gene selection and
multi-gene signatures for Xenium, Visium HD, H5AD, and SpatialData. `Auto LOD`,
the default `Expression detail` under Advanced, loads expression for every
cell in datasets of up to 500,000 cells, the same as `All cells`, which
scores every cell on the slide. Larger datasets load the cells in view, with a
margin around them, when zoomed in, and load again when a pan or a wider
window leaves that area. When zoomed out they load a sample that keeps every
cell expressing the selected genes and thins only the cells without. Visium
HD loads every bin on the slide only when zoomed far out, and otherwise the
bins in view with their margin, whatever its number of bins.
`Exact region` reads every cell of the viewport and its margin when the region
is small enough, and samples the same way above that. Visium HD uses coarser
bins when zoomed out. The default gene scale is Plasma.

For H5AD, SpatialData, MERSCOPE, and CosMx, categorical and string `obs` columns load as
annotation sets, and numeric `obs` values appear in the Cell card for the
selected cell. Numeric `obs` columns are also listed as `Cell color` →
`Metadata` tracks as soon as the dataset loads; a track's values are read when
you first colour by it. Cells with a missing (NaN) value are drawn like cells
without a value, and the legend counts them.

`Cell color` → `Distinct` paints cells in 12 colours so that neighbouring
cells always differ, as Omnipose and similar tools colour a segmentation, to
tell cells apart where they touch. It works for every platform's cells,
including an imported segmentation once `Measure Cells` has made it the
image's cells. Cells count as neighbours when their centres are within a
reach the line under the select gives ("Cells within 13.8 µm of each other
have different colours."): a quarter more than the median distance from a
cell to its sixth nearest, about as far as a cell's touching neighbours are.
The colours carry no meaning, so the legend shows none. The colours are found
once per dataset, in the background: about a second for a million cells.

Imported CSV/JSON annotations and metadata tracks (Cells › Clusters) use the
dataset's own cell IDs: Xenium IDs such as `aaabbbcc-1`, H5AD obs names and
Visium barcodes, SpatialData instance IDs, MERSCOPE `EntityID` values, or
CosMx cell names (the metadata's `cell`, else `<cell_ID>_<fov>`). If none of the imported cells
are on the map, the import fails and says so; if some are not, a note under
the import controls says how many.

For Visium HD, selected-gene overlays read the dataset's `feature_slice.h5`
(required for gene overlays) and paint the active square-bin grid. The Cell
card becomes the Bin card and reports selected-gene scores separately from the
all-gene bin profile.

## Transcript Overlay

The Transcripts section is Xenium-only and controls the molecule overlay
separately from cell expression coloring. In `Auto`, low and medium zoom use
native Xenium `transcripts.zarr.zip` aggregate levels as transcript-count
density squares, colored by the number of transcripts in each square. With
the `Selected genes` filter the squares count only the selected genes; with
`All features`, or no genes selected, they count all transcripts. The legend
on the canvas says which, and the square size. `Auto` switches from the
density overview to exact transcript points when the view's transcripts fit
the exact point budget.

Use `Show transcripts` to enable the overlay. `Detail` selects `Auto`,
`Density`, or `Exact`. Under Advanced, the `Exact points` meter shows the
view's transcripts against the budget; `Edit Max` changes the budget. `Min QV`
and `Gene-only calls` filter exact transcript records; on Atera, `Min QV`
filters density too. `Opacity` and
`Point size` affect only the transcript overlay.

Density square colors are normalized against the largest square on the whole
slide at the current square size, rather than only the visible viewport, so
the color scale stays stable while panning. Two kinds of square are the
exception, scaled to the largest square in view, so their colors change as
you pan: cell-summary squares (made from cells' transcript counts, on Atera
with no genes selected or on Xenium when `transcripts.zarr.zip` cannot be
read), and Atera's per-gene density. The middle label under the
`Density color` preview is a quarter of the top count, since colors follow the
square root of each square's share of it.

`Density` uses the native grid pyramid and renders up to 1,500 count squares in
the current viewport. Feature filters are applied by `Exact`, where individual
transcript records can be loaded and inspected.

Use `Feature filter` to switch between all features and the currently selected
genes. `Feature search` can add genes directly from the Transcripts section.
The `Point color` control colors exact transcript points by feature
identity, by gene set, or by QV. Colored by feature, the Transcripts section and the canvas
legend list the genes on screen, each with its color, an eye that hides its
points, and its number of points in view; selected genes each get their own
color, and clicking a swatch changes it for the session (the share link does
not keep a gene's color).

Colored by `Gene set`, like 10x Explorer's gene groups, each gene set saved
under Cells › Genes is one color: the list and the legend show one row per
set, with its eye and its points in view, and genes in no set are
`Other genes`, in grey. Each set takes the next color in the list's order;
clicking its swatch changes it, and the share link keeps the colors you
changed, by set name, until another dataset opens. Gene markers then draw
one circle per set in each square. To show several groups, save each as a set, then `Apply` one and
`Add` the others, which adds a set's genes to the selection (on Atera only
selected genes' transcripts are read).

When exact mode is close to the configured point budget, the section shows
`Load exact viewport` instead of starting the fetch automatically. Use it when
you intentionally want to load that dense exact viewport.

Exact points can take a while on a slow connection or computer. After 12
seconds the Transcripts section says they are still loading; they appear
when they arrive.
For a faster view, switch `Detail` to `Density`, zoom closer, or select fewer
genes, which cancels the slow load. `Cancel` in the loading list stops it and
keeps the earlier view.

Transcript hover details show transcript IDs. Click a transcript point or
aggregate bin to pin the same inspection details in the Transcript card; close
the card (`Clear pinned transcript`) to unpin it. Aggregate bins show
aggregate identity and counts, not individual transcript identity. Cell IDs
are filled from `transcripts.parquet` when that file is available for
per-transcript assignment metadata.

If `transcripts.zarr.zip` is unavailable, all-feature views can still show a
cell-summary transcript-count hint. Exact molecule points require a readable
`transcripts.parquet` or native transcript grid data.

## Annotations, ROI, And Embeddings

Use Cells › Clusters to load built-in analysis labels or import local CSV/JSON
cell annotations when the active platform supports cell-id annotations. H5AD
categorical `obs` tracks appear as annotation sets, and Visium HD lists the
Space Ranger clusterings of the bin size shown (Bins › Clusters). Clusters is below the
gene list in Cells; with cells coloured by a set, "+n more in Cells ›
Clusters" in the legend jumps there. Unchecking a class fades its cells, so
the classes left stand out against a faint outline of the tissue.

The layer panel's Annotations section lists your selections and exposes
`GeoJSON shapes` when geometric annotations are available. Import GeoJSON
files containing Polygon or MultiPolygon geometry, such as QuPath annotations
with their classes, edit shape colors and visibility, remove shapes, or export
the current shapes as GeoJSON that QuPath imports. `Shape coordinates` sets
whether files are in the image's pixels, as QuPath writes them, or in
micrometres. See
[GeoJSON Shape Import](./image-only-and-geojson.md#geojson-shape-import).

Use the Box selection (`R`) or Lasso selection (`L`) tool to draw box or lasso
regions. Each drawing is kept as a selection, named "ROI 1", "ROI 2" and so on,
and the Selection card shows the newest: Xenium ROIs can be saved as
annotations (`Save Selection`) and export selected cells or transcripts. A Xenium
selection's cells come from the cells already loaded, so a box or lasso is
ready at once. Exporting a Xenium lasso's transcripts downloads DuckDB's
spatial extension from extensions.duckdb.org, which takes about a second;
where that address is blocked, the export shows "DuckDB extension did not
load" under Issues. Visium HD ROIs select bins and
export barcodes. The card's Genes tab ranks the genes
enriched in the selection against a sample of cells from the rest of the
tissue, with the share of cells expressing each inside and outside and a
minimum share filter; `Most abundant` ranks by count instead. Clicking a gene
colours the cells by it. The [UI reference](./ui-reference/cards.md#genes-tab)
explains the method. Annotations ›
Selections lists every selection with its colour, visibility and area;
choosing a name shows that selection in the card again, and each row has
`Go to`, `Rename` and `Delete`. Closing the card keeps the selection; its
`Delete` button removes it. To adjust the selection in the card, drag its
handles with Pan on: the round grip in the middle moves it, and a box's
corners and sides resize it. The card's `Redraw` draws it again instead.
Either way it keeps its name and colour, so Plots and Cell Query groups of it
follow, and Undo puts the old outline back. On image-only sources a New
shape card opens, and drawn geometry is saved as GeoJSON shapes in the
Annotations section instead of querying cells or genes.

On a Xenium or Atera run, the Selection card's `View in 3D` shows the
selection's transcripts in 3D: each at its own z, with the outlines of their
cells drawn as columns around them (a ring at the bottom and the top of the
transcripts' depth). `Colour by` › `Cell` gives every cell its own colour and
the unassigned transcripts grey, so a transcript assigned to a neighbour
stands out; `Gene` uses the 2D view's gene colours. `Nuclei` draws the
cells' nuclei as narrower blue columns inside them, so the transcripts over a
nucleus show, and hovering one counts those the run marks as over it. Click
a transcript or an outline to bring that cell to the front, look along z (`Z`) with
`Perspective` off to check each cell's transcripts against its outline from
above, or along y for their depth, which `Depth` stretches. Xenium reads
every gene in the selection from `transcripts.parquet` (or the selected ones,
with the Feature filter on Selected genes), or from `transcripts.zarr.zip`
in a run without the Parquet, whose transcripts have no cells, so the view
colours them by gene; Atera reads the selected genes,
as its transcript layer does, and with none selected offers `Show the top 10
genes`, the genes most abundant in the selection's cells (5 to 50 with
`Top genes`), and `Read All Genes`, which reads every gene in the selection
by streaming the whole of each 2,000 µm tile it touches: gigabytes, minutes
on a fast link, so the button says how many bytes it will read, and
`Cancel` keeps what was read. The browser keeps the scan, so the same
selection opened again after a reload shows it at once, or goes on reading
where it stopped. The Transcripts section's `Min QV`,
`Gene-only calls` and `Exact budget` apply: a 100 µm square of the Xenium
demo's brain holds about 76,000 transcripts, which took about 5 seconds to
open. `2D View` goes back; the link keeps the view open
([details](./ui-reference/canvas.md#3d-selection-view)).

The Magic Lens tool (`O`) is available for every dataset with cells. It
shows a lens at the cursor; its options set the `Radius`, and `Summarise View`
scans the whole view. Results appear in the Magic Lens card. Xenium lens
scans summarize cells, their transcript counts, and top genes from the
cell-feature matrix. Visium HD lens scans summarize UMIs and bins. AnnData
datasets (H5AD, AnnData Zarr, standard Visium, SpatialData, Atera, MERSCOPE
and CosMx) summarize the cells (or Visium spots) under the lens and their top
genes from the expression matrix; the transcript total shows only where the
table has a count per cell (Atera, MERSCOPE and CosMx). An H5AD table without
spatial coordinates is drawn by its UMAP, t-SNE or PCA, whose coordinates
have no length unit: lengths there are in "units", and the lens `Radius`
is sized by the embedding, so the default lens covers 8% of its longer side.

Removing something — deleting a selection, a class, a metadata track, all
annotations, a GeoJSON shape or a saved gene set — shows a toast with `Undo`
for 8 seconds (Ctrl+Z or Cmd+Z also works). Undo only puts things back while
nothing they cover has changed since.

The Embedding, Plots and Cell Query panels open and close from `Embedding`,
`Plots` and `Query` at the right of the top bar; on a narrow screen they are
in its `Panels` menu. A dataset shows only the panels it has. Drag a
panel's title bar to move it (or focus the ⠿ button beside its × and use the
arrow keys), and drag the grip at its bottom left to resize it; the panel
last clicked comes to the front.

The Embedding panel, opened from `Embedding` in the top bar, loads UMAP/t-SNE or
H5AD `obsm` embeddings when the dataset provides them. Clicking an embedding
point selects the matching spatial cell or Visium HD bin. Selecting a spatial
or embedding cell also opens the Cell card with metadata, expression, shape
metrics when boundary geometry is available, and, for Xenium, a compact z-axis
distribution of molecules/transcripts assigned to that cell.

The Plots panel, opened from `Plots` in the top bar, plots the selected genes
by the classes of one of the dataset's sets, or by your selections:

1. Select genes in Cells › Genes (up to 32 are plotted).
2. Choose `Plots`. The dot plot comes first: each dot's size is the
   share of the class's cells expressing the gene, and its colour the class's
   mean, with zeros counted.
3. Under `Group by`, choose the set. `Loaded` lists the sets loaded in Cells ›
   Clusters, which follow the legend: hide a class there to leave it out.
   `In the dataset` lists the dataset's other sets, which the panel reads for
   the plot alone, so the map keeps its colours. `Selections` plots each
   saved selection in Annotations › Selections as a group of its own. With
   nothing loaded, the panel starts with your selections, else the dataset's
   graphclust or first set.
4. Under `Plot`, choose `Violin` for the spread of each gene's values in each
   class, with a box for the quartiles and a line at the median, or `Heatmap`
   for the class means as coloured tiles, which suits sets with hundreds of
   classes. `Include zeros` off shows the violins of expressing cells only.
5. Draw a selection to add it as the first group. `Scale` switches between
   log1p and the stored values,
   and `Colour` between one range for every gene and one per gene.
   `Gene order` › `Diagonal` moves each gene to the class where its mean is
   highest, so the markers of each class sit together, as a diagonal, while
   the classes keep the legend's order.
6. `Show numbers` lists the numbers; `Export SVG` and `Export PNG` save the
   figure and `Export CSV` the numbers behind it.

The plot uses every cell of the dataset, not just the view, and compares
nothing statistically. It works on every platform except Visium HD, which has
no matrix the viewer can read by gene across every bin. When a read would be
over 32 MiB, as for an AnnData matrix stored by cell (CSR) and read over HTTP,
the panel says how large it is and waits for `Read`; it reads nothing over
256 MiB. See the [UI reference](ui-reference/plots-panel.md).

The Cell Query panel, opened from `Query` in the top bar, finds cells by their
classes and values and lists them in a table:

1. Choose `Query`. With no conditions, the table lists every cell.
2. Under `Add condition`, choose a column and click `Add`: a cell's own
   value, such as `Transcript count` or `Cell area`; a set of classes, loaded
   in Clusters or read from the dataset for the query alone; your saved
   selections; or a metadata track.
3. For a set, tick the classes to keep, or choose `Is not one of` to leave
   them out. For a number, choose `Between`, `At least` or `At most` and type
   the bounds; Enter applies them. Each new condition narrows the cells
   further: the status line says how many match.
4. Click a column's header to sort by it, and `Add column` to show more
   columns. Click a cell's ID to select it and move the view to it, or use the
   arrow keys to go down the list. Where the dataset has an image, each row
   starts with a picture of the cell and its outline, 40 µm across (80 µm for
   Visium spots); `Picture` changes the width or turns them off.
5. `Save As Class` adds the matching cells as a class in the Queries set and
   colours the cells by their classes, as `Save Selection` does; Plots can then group
   by it. `Export CSV` saves the table's columns for every matching cell.

To find cells by an image channel, such as the cells bright in DAPI or the
cells where a marker covers most of the cell:

1. Under `Add condition` › `Image`, choose a channel's `mean` or `% above`,
   then `Add`. The panel measures the channel under every cell, each cell a
   disc of its area (or of the `Radius` you set where cells have no area), and
   shows `Measuring DAPI… 42%` with `Cancel`. On the Xenium demo that takes
   about 20 s per channel. TIFF and OME-Zarr images work, SpatialData's
   included (the one chosen under `Image`); RGB images such as H&E do not.
2. `% above` counts the pixels at or above `Threshold`, which starts at a
   value that splits the channel's pixels into dim and bright (Otsu's
   method); its line on the histogram shows where. Change it, or
   `Resolution` for a finer level, and the channel is measured again.
3. Set the bounds as for any number, such as `At least` 40 for cells with at
   least 40% of their pixels above the threshold. Up to three channels can
   be used at once; `Save As Class` and `Export CSV` work as above.

To find cells near a class, such as immune cells within 20 µm of tumour
cells:

1. Under `Add condition` › `Neighbourhood`, choose `Distance to a {set}
class` for the set the class is in, click `Add`, and tick the class (or
   several).
   Each cell's distance to the nearest other cell of them is worked out from
   the cells' centres, or, with `Measure from` › `Edges` where the cells
   have areas, from the edges of discs of their areas.
2. The condition starts at `At most` 20 µm; change the bound, or choose
   `At least` for the cells far from the class. Add a condition on the set
   itself to keep the immune cells alone.
3. `Colour Cells` colours every cell by its distance, as a metadata track
   you can remove in Annotations; `Export CSV` saves the distances with the
   table.

To find cells by gene expression, such as the cells with at least 2 counts
of CD3E and at least 1 of CD8A:

1. Select the genes in Cells › Genes. They are listed under
   `Add condition` › `Genes`.
2. Choose a gene and click `Add`: the condition starts at `At least` 1, the
   cells expressing it. Set `From` to 2, then add CD8A the same way. Values
   are the matrix's own, counts on Xenium and Atera; a cell the matrix does
   not list never matches.
3. A gene costs a read of the matrix, as in Plots. A large read waits for
   `Read` under the conditions; after that, genes of the same size read
   without asking.

The conditions go into the link, so a shared link opens with the same query,
measuring its image channels as it opens. The panel works on every platform
except Visium HD and image-only datasets. See the
[UI reference](ui-reference/cell-query-panel.md).

To see which classes sit next to which, choose `Plot` › `Neighbourhoods` in
the Plots panel. Every pair of classes of the `Group by` set gets a tile:
red where its cells are neighbours (centres within `Radius`, 20 µm at first)
more often than when the classes are shuffled among the cells, blue where
less often. `Value` switches between the z-score, as squidpy's
`nhood_enrichment` gives it, and log2 of the pairs seen over those expected;
`Shuffles` trades time for steadier numbers, and `None (exact)` works the
expected pairs out from the class sizes without shuffling. The exact values
show first while the shuffles run. `Measure from` › `Edges` counts touching
large cells as neighbours. It reads no gene, and on the Xenium demo's 1.4
million cells shows exact values in about 1 s, and 1,000 shuffles in about
15 s on an 8-core laptop. See the [UI reference](ui-reference/plots-panel.md).

To gate cells on two genes by eye, choose `Plot` › `Gene vs gene` in the
Plots panel. It plots the first two selected genes against each other
(change them in `X gene` and `Y gene`), every cell coloured by its class in
`Group by`:

1. Drag a box around the cells you want. A side dragged to the plot's edge
   stays open, so a box from CD3E 2 to the right edge means "CD3E at least
   2". The bounds appear in the fields under the plot, in counts, where you
   can also type them; the line under them says how many cells are inside.
2. `Save As Class` adds those cells as a class ("Gate 1"), as Cell Query's
   `Save As Class` does, and colours the canvas by it.
3. `Add To Query` puts the gate in Cell Query as conditions on the two genes
   and opens it, so you can narrow it further, say to one class, or export
   the cells.

## Asking In Python

The Python console answers questions the panels do not, and colours the
canvas with the answer. It needs Chrome or Edge, and is offered where Cell
Query is. The [Python API](./python-api.md) lists what it can read and draw;
the [Python panel](./ui-reference/python-panel.md) describes the window.

Take "which CD3E-high cells lie within 250 µm of this spot, nearest first?":

1. Open `Python` in the top bar. Python starts the first time, which takes a
   few seconds and about 9 MB of downloads; after that it comes from the
   browser's cache. The status line gives its version when it is ready.
2. Press `Pick Point`, then click the spot on the canvas. Its position, in
   µm, goes into the input: `(5210.4, 3180.9)`.
3. Finish the input and press `Enter`:

   ```python
   x0, y0 = (5210.4, 3180.9)
   d = np.hypot(cells.x - x0, cells.y - y0)
   near = (cells.gene("CD3E") > 20) & (d <= 250)
   near
   ```

   The positions and the gene are read the first time they are used. The
   output gives the mask's count, "mask: 1,234 of 1,414,155 cells".

4. Draw it: `color(near, "green", by=d, reverse=True)`. Those cells turn
   green, full at the point and pale at 250 µm; the others fade. The legend
   lists the layer under _Python_, with its ramp and count.
5. To see only them, run `others("hide")`; `others("fade")` brings the rest
   back. The legend's `×` clears the layer, as `clear()` clears every layer.

The layers stay when the console closes, and are cleared by another dataset.
Screenshots include them. `Stop` ends an input that runs too long; `Tab`
completes column and gene names, so `cells["` and `Tab` lists the columns.

## Standard Visium

Standard Visium datasets load from a Space Ranger `outs/` folder or from an
`.h5ad` with `uns/spatial`. Spots are drawn as 55 µm circles over the tissue
image and keep that size as you zoom. Colour them by genes, by `obs` columns
or the Space Ranger graph-based clusters (Spots › Clusters), or by numeric
columns such as `total_counts` (`Cell color` → `Metadata`). Turn on
`Cell boundaries` in Spots › Appearance to draw spot outlines.

The `Visium dataset` panel, in the info drawer's View options, shows the
library, how many spots are shown, and the scale. Spots off the tissue are
hidden at first (CELLxGENE files keep every array spot); tick
`Show off-tissue spots` in Spots › Appearance to include them. A file with
several sections has a `Library` select in the panel; its spots are matched
to a library by an obs column named `library_id`, `library` or `sample`, or
any label column whose values are all library names (`spaceranger_id`, say). Both reload the spots
without downloading the file again, and keep your genes and colouring. The
scale is fitted from the spot grid (spots are 100 µm apart), so distances and
the scale bar are in micrometres even though Space Ranger only records pixels.
When it can only be estimated from the nominal spot diameter, a notice in
Data access notes says so. Use `Tissue image` in the Image section to switch
between the high-res and low-res images or hide the image. The share link
remembers the image, the library, and the off-tissue choice.

To load a GEO sample, whose Space Ranger files are renamed and gzipped, write a
[dataset manifest](./dataset-manifest.md#standard-visium) that names them and
enter the manifest's URL.

## Visium HD

Visium HD datasets show a `Visium HD dataset` panel in Bins › Appearance. Use
the bin-size segmented control to switch between detected 16 µm, 8 µm, and
2 µm tiers. The 2 µm tier uses filtered matrix barcodes and a grid basis derived
from a coarser tier, or from `feature_slice.h5` when there is no coarser tier;
it does not read the 2 µm `tissue_positions.parquet`. With 2 µm selected, the
view shows 16 µm bins until you zoom in past zoom level 3. The 3.4 million
2 µm bins of the reference dataset take about 300 MB of browser memory.

Bins › Clusters lists Space Ranger's graph-based and k-means clusterings of
the 8 µm and 16 µm bins; `graphclust` is chosen. A clustering belongs to its
bin size, so after you switch sizes, a loaded clustering (or All) is read
again for the new size, with the same classes hidden, and cleared at 2 µm,
which has none.

When segmented outputs are present, `Cell boundaries` and `Nucleus boundaries`
load viewport-scoped segmentation overlays. Annotated segmentation GeoJSON
colors and labels are preserved where Space Ranger provides them.

## H5AD

H5AD sources render cells as points from `/obsm/X_spatial`, `/obsm/spatial`, or
a supported embedding such as `/obsm/X_umap`. The app reads genes from `var`,
observations from `obs`, and expression from `/X` for supported dense, CSR, and
CSC layouts.

When `/obsm/spatial` (or `X_spatial`) has a third column, such as registered
serial sections combined in one `.h5ad` or AnnData Zarr store with each
section's depth, the 2D view shows every cell in one plane and Cells ›
Appearance › `View` › `3D` shows them at their z, coloured by the selected
genes, annotation set or metadata track. Drag to rotate; `Depth` stretches z; `2D View`
returns to the plane. See
[3D Cell View](./ui-reference/canvas.md#3d-cell-view).

A table that holds several sections, its rows tagged by an obs column such
as `section`, `sample` or `library_id`, or a Visium table holding several
libraries, can be opened a section at a time:
the Cells section's `Open N Sections` link, or `collection=` with the
table's URL, lists one dataset per section in the collection bar, to step
through, show side by side, or stack in 3D when each section has a depth
(an obs `z_um` column, say). The table is read once for all of them. See
[Sections Of One Table](./dataset-collections.md#sections-of-one-table).

Files up to 64 MiB are downloaded whole and opened with the browser HDF5
reader. Larger files are read by range, so only the parts the viewer shows are
fetched, not tissue images, `raw` or `layers` until one of them is chosen as
the expression matrix: the 226 MB CELLxGENE Visium heart example reads about
22 MB. This needs a host that answers Range
requests; on one that does not, files up to 300 MiB are downloaded whole.
A sibling kerchunk reference JSON named `DATASET.h5ad.json`, or an Icechunk
repository named `DATASET.h5ad.icechunk`, is read only for a file over 300 MiB
that cannot be read by range, for example on a host that hides its size;
[Large H5AD files](./h5ad-reference.md) explains how to generate one. An
AnnData Zarr store opens from its URL and is read a chunk at a time, so it
needs no reference. An Icechunk repository holding AnnData, SpatialData, or
an OME-Zarr image opens from its `.icechunk` URL. See
[H5AD](./modalities/h5ad.md) for the exact layout the reader expects.

## SpatialData

SpatialData stores combine AnnData tables, shapes, labels, and images. The
app picks one table, coordinate system, and image and logs them, together with any
elements it does not show, in the activity log. Table rows render as cells
placed on their annotated shapes or labels. Circles and polygons appear as cell
boundaries; labels (segmentation masks) are traced into cell outlines when you
zoom in below `Boundary limit`.

The info drawer's View options section shows the SpatialData view controls:

- `Table`, `Coordinate system`, and `Image` switch the view and reload the
  dataset. A store with Visium HD bin tables opens on the coarsest bins.
- `µm per unit` shows the scale used for distances, scale bars, and areas, and
  where it came from (declared by the store, estimated, or set by you). Enter a
  value and press `Set` to override it, or `Auto` to go back. When the scale is
  unknown, distances are labelled as units.

Genes, annotations, embeddings, selected-cell profiles, and ROI summaries work
as they do for H5AD. A store with nucleus outlines (spatialdata-io's Xenium
`nucleus_boundaries`) offers `Nucleus boundaries` under Cells › Appearance.
Images that are flipped or have x and y swapped (such as the H&E in the
STHELAR stores), or that their transformation rotates or shears, are shown in
place under the cells; the activity log says by how much a rotated or sheared
image is turned. A store with a `points` element offers it in the
Transcripts section: its points are read whole up to 5,000,000, and a larger
element by the parts each view touches when you zoom in, and drawn as
exact points or density squares, coloured by the element's `feature_key`
column. SpatialData defines no quality score or gene-only calls, so there is
no `Min QV`, QV colour or `Gene-only calls`. See
[SpatialData](./modalities/spatialdata.md) for how the coordinate system,
table, shapes, labels, points, and image are chosen.

## Image-Only Sources

Image-only sources render the image pyramid without requiring transcriptomics
files. Supported URL forms include `.ome.tif`, `.ome.tiff`, `.tif`, `.tiff`,
`.qptiff`, `.svs`, `.ome.zarr`, `.zarr`, `zarr.json`, `.zattrs`, and `.ndpi`.
Tiled pyramidal TIFFs load fastest. Stripped TIFFs open too, but a large one
without reduced levels is slow to show zoomed out. Pyramid levels are read
from `SubIFDs`, or from later pages tiled like the first and smaller (a page
pyramid); QPTIFF, SVS, and NDPI use their own layouts. Without either, only
full resolution is shown. See
[Image-only and GeoJSON](./image-only-and-geojson.md#supported-image-urls).
For an SVS slide, the info drawer's Slide images section shows the slide's
label, its macro (a photograph of the whole glass slide), and its thumbnail;
`Open` beside each opens it on its own in a new tab.

To compare channels of one image side by side, choose `Show beside` in the
Image section: the image opens again in a panel beside the main view, linked
to it, and its channels button chooses that panel's channels, colours and
windows, while the main view keeps its own. Up to three panels can show at
once, and `Share` keeps them. This works for any dataset with an image, with
or without a collection.

To turn groups of channels on and off together, such as tissue structure,
immune and macrophage markers, save them as channel sets: turn the group's
channels on, type a name under `Channel sets` at the top of the channel list,
and choose `Save Set`. A set's checkbox then turns its channels on or off; a
channel that another ticked set holds stays on, so overlapping sets can be
shown together and taken away one at a time. `Only` shows the set alone. A
panel beside the main view lists the same sets in its channels button, so
each panel can show one set to compare them. `Share` keeps the sets, and a
dataset manifest or collection can name them for everyone who opens it.

For image-only sources, use the Image section for image channels and custom
image layers, the Box and Lasso selection tools (with the New shape card) for
box or lasso shapes, and the Annotations section for GeoJSON shape
import/export. Gene expression, transcripts, cell details, cell annotations,
and Magic Lens remain hidden because there are no cells or molecules to query.

The Segmentation section draws a cell segmentation over the image as
outlines: a label mask (TIFF, such as Cellpose's `_cp_masks.tif`; OME-Zarr;
or NumPy, such as Cellpose's `_seg.npy`), or polygons (GeoJSON, as QuPath
exports them; WKT, one a line or a CSV column; or Parquet, GeoParquet or
Xenium's vertex rows). Enter its URL or open a local file. Polygons are taken to be in image pixels; choose
Micrometres under Coordinates when they are not. Outlines draw once the view
holds fewer than the Boundary limit, and hovering one shows its ID and area.
For whole-slide masks, a tiled pyramidal TIFF reads far faster than Cellpose's
stripped file. See
[Imported Segmentations](./image-only-and-geojson.md#imported-segmentations).

`Measure Cells`, under the outlines, makes them the image's cells: each
outline, or each label of a mask, becomes a cell with the mean of every
fluorescence channel under it, measured at the `Resolution` level. The
image reopens as "Image with cells", whose channels are its genes, so the
Cells section, Plots, Cell Query, ROI, Save As Class, exports and Python
work on the cells as on any AnnData table. The link keeps the level
(`cells=`), and the browser keeps the measurements, so the same cells open
again without reading the image. `Image Only` goes back to the outlines. See
[Cells From A Segmentation](./image-only-and-geojson.md#cells-from-a-segmentation).

`Segment Region` runs Cellpose-SAM in the browser on the view or a drawn
shape, on the channels you pick, to find settings before you segment the
whole image with Cellpose elsewhere. It needs a browser with WebGPU (Chrome,
Edge or Safari 26), and downloads the model (617 MB) once, after asking. The
preview is drawn beside an imported segmentation; the thresholds recompute it
in a second or two without running the model again. `Use as Segmentation`
makes it the image's segmentation, and `Copy Script` gives a Python script
that runs Cellpose 4 on the whole image with the same inputs and settings. A
shared link keeps the inputs and settings; it fills the group without
running the model. `Model` also offers StarDist, for nuclei in one
fluorescence channel: it runs in every browser, on the CPU, downloads 6 MB
once, and its script runs StarDist 0.9.1. See
[Segment Region](./image-only-and-geojson.md#segment-region).

On a Xenium or Atera run, the Segmentation section holds `Segment Region`
alone, on the run's morphology image. After a run it reads the run's own
cells in the region and says how well the preview agrees with them: how
many pair up (IoU at least 0.5), the F1 and median IoU, and how many of the
run's cells the preview splits or merges. `Compare with` switches to the
run's nuclei, where StarDist's preview starts. See
[On A Xenium Or Atera Run](./ui-reference/layer-panel.md#on-a-xenium-or-atera-run).

## Diagnostics

In the info drawer's Diagnostics section, `Diagnose Dataset` checks the
detected source and required byte-range reads, then summarizes optional assets
for that platform. With a dataset manifest, it also reports whether the
manifest is valid and checks files at the locations the manifest gives. The
download button next to
it writes a local JSON dump (`diagnostics-<timestamp>.json`, for example
`diagnostics-2026-11-17T14-05-09Z.json`)
with current controls, active errors, diagnostics, performance budget, and
local telemetry events. Signed addresses (presigned URLs, SAS tokens) appear
without their query, so the file can be shared. Transcript diagnostics include detected
transcript capabilities, native LOD availability, current transcript controls,
exact-budget decisions, and summarized hovered or pinned transcript/bin
inspection state. No telemetry is sent off-device by the app.
