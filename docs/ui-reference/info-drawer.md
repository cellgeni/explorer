# Info Drawer

Part of the [UI reference](../ui-reference.md).

ⓘ opens the info drawer (`src/features/shell/InfoDrawer.tsx`): 380 px wide, on
the left over the canvas, and not modal. Esc or `Close Dataset info` closes
it; Esc in a text field, such as the address, first leaves the field. Its
sections render only while it is open. A window opened from the Panels group
where the drawer would cover it, as Plots and Cell Query would at about
1024 px wide, closes the drawer as it opens (`windowOpensUnderDrawer` in
`src/features/shell/floatingWindowModel.ts`), at the width it was last
resized to. Windows already open, moved or not, stay where they are.

- Dataset: Platform, exact counts (cells, spots or bins; genes), the dataset's
  own image without custom layers ("4 channels · 15 z planes", "Tissue image",
  "Loading…", "None"), image size, pixel size in µm/px, address
- Slide images: For an SVS image: the label, the macro (the whole glass slide),
  and the thumbnail; see [Slide Images](#slide-images)
- Collection: While a collection is open, its name, description, source, licence
  and citation, when its file has them; see [About](#about)
- About: The manifest's name, description, source, licence and citation, when it
  has them
- Run metrics: For a Xenium run, a Visium HD run, or Visium opened from Space
  Ranger's outputs: `QC metrics`, the run's `metrics_summary.csv`; see [Run
  Metrics](#run-metrics)
- View options: The Visium summary and library, and the SpatialData coordinate
  system, image and scale, on those platforms
- Open another dataset: The open-dataset form, with `Boundary limit` under
  Advanced
- Diagnostics: `Diagnose Dataset`, the download, the report, "Data access notes
  (n)", load issues and the activity log; the layer stack lines in debug mode

## Run Metrics

For a Xenium run, a Visium HD run, or Visium opened from Space Ranger's
outputs, the info drawer's Run metrics section has a `QC metrics`
disclosure (`src/features/sections/RunMetrics.tsx`). Opening it reads the
run's `metrics_summary.csv` once, from the run folder (or a manifest's
`root`), so a run without one costs no request until then
(`src/data/runMetrics.ts`). It lists each metric under the name the file
gives it (XOA writes snake_case, Space Ranger words) and leaves blank values
out. Plain numbers are grouped and shown to two decimals, or to four
significant figures below 1; the full value is the tooltip. A 403 or 404
reads as "This run has no metrics_summary.csv."; other failures show the
HTTP status. Atera writes `metrics_summary_*.csv` under a name of its own,
which is not read.

## Slide Images

`SlideImages` (`src/features/sections/SlideImages.tsx`) lists the images a
slide scanner stores beside an SVS image when the drawer opens ("Reading the
slide images…"): the label first, then `Macro (whole slide)` and
`Thumbnail`. Each is drawn whole, at most 320 × 240 px and never larger than
the image, through `MorphologyCanvas`, with its name, its size in pixels, and
`Open`, a link that opens it on its own (`#ifd=N` on the slide's URL) in a new
tab. An image that cannot be read says so in its place; a list that cannot be
read says "The slide images could not be read: …".

## Open Another Dataset

The same form opens from the dataset name in the top bar, with Recent and
Examples below it, and shows on the [start screen](start-screen.md)
(`OpenDatasetForm`, `src/features/sections/DatasetInfoBlocks.tsx`).

- `Dataset or image URL`
  - Type: URL input
  - Values / default: Empty, or `dataset` from the share URL
  - Notes: Any supported source or [dataset manifest](../dataset-manifest.md);
    see [Architecture](../architecture.md#1-detection)
- `Reader` (the cog at the end of the address field)
  - Type: Select
  - Values / default: `Detect automatically`, or `reader` from the share URL
  - Notes: For advanced use: the platform whose reader opens the address in
    place of detection (`DATASET_READERS`, `src/datasets/datasetReader.ts`). A
    system list drawn over the cog, which turns the accent colour with a dot
    while a reader is chosen; its tooltip names the reader. A load sets it to
    the reader it used; an example or a collection's dataset detects. See
    [Choosing A Reader](../user-guide.md#choosing-a-reader)
- `Morphology image` (`Tissue image` for Visium and Visium HD)
  - Type: Checkbox
  - Values / default: On
  - Notes: Read when `Load Dataset` is pressed; off skips the image
- `Boundary limit` (under Advanced)
  - Type: Number
  - Values / default: As in [Settings](top-bar.md#settings)
  - Notes: Not on the start screen
- `Simplify outlines` (under Advanced)
  - Type: Checkbox
  - Values / default: On, as in [Settings](top-bar.md#settings)
  - Notes: Not on the start screen
- `Load Dataset`
  - Type: Submit
  - Notes: Resets genes, annotations, embeddings, ROI, selections, and Magic
    Lens results once the new dataset is ready; shows `Loading…` and is disabled
    until then, or until the load is cancelled
- `Browse Store`
  - Type: Button
  - Notes: Only for a Zarr store address or a `.zip` (`isZarrStoreUrl`), or
    a web address named otherwise whose root `zarr.json` or `.zgroup` the host
    serves, read 400 ms after the address last changed and not for names of
    files the viewer reads (`useZarrStoreAtAddress`). Opens the
    [Store structure drawer](#store-structure-drawer) on it without loading
    it; from the dataset menu, the menu closes
- `Browse File`
  - Type: Button
  - Notes: Only for a Parquet file address (`isParquetUrl`) or an HDF5 file
    address (`isH5Url`). Opens the drawer on the file, as [Parquet
    file](#parquet-file-view) or [HDF5 file](#hdf5-file-view)
- `Browse Folder`
  - Type: Button
  - Notes: For any web or S3 address (`isFolderBrowsableAddress`). Opens the
    drawer as [Folder listing](#folder-listing-view) on the folder the
    address is in; an S3 address lists with the `S3 endpoint` settings. From
    the dataset menu, the menu closes
- `Browse Local File`
  - Type: Picker
  - Values / default: `.h5`, `.h5ad`, `.hdf5`, `.loom`, `.he5` first
  - Notes: Hidden for now (`OpenDatasetForm`'s `browseLocalFile`); when shown,
    whatever the address. Opens the drawer as [HDF5 file](#hdf5-file-view) on a
    file picked from this computer, which the H5 worker reads in place, in
    parts. Nothing is uploaded. From the dataset menu, the menu closes

The app checks the address itself rather than the browser, so a path on the
viewer's own site (`/data/run.h5ad`, `./run-1`) loads, and an address without
its scheme gets "Not a web address". Enter in `Boundary limit` applies the
limit and does not load the dataset.

The open dataset stays on screen and usable while another loads (Phase 15.1-F);
the loading list shows "Loading dataset {name}", with the load's step and the
time it has taken ([canvas](canvas.md)), and `Cancel`, which drops the new load
and keeps the open one (15.3-D). If the new one fails, the open one stays and a
toast at the bottom of the view says so ("Dataset not found: missing could not
be opened; {open dataset} is still open.", with the error's next step and
`Dismiss`, which hands focus to the dataset name). Focus does not fall to the
page as a load's controls go: when the start screen leaves as a load starts,
focus goes to the load's `Cancel`; when `Cancel` goes, as the load ends or is
cancelled, to another `Cancel`, the start screen's address field if it is back,
or the Spatial View. Diagnostics lists the full error until it is dismissed or
another load starts. A Visium library or off-tissue change also reloads this
way: the controls show the new choice at once, and the spots change when the
reload is ready.

## Store Structure Drawer

`Browse Store` opens "Store structure" (`StoreStructureDrawer`,
`src/features/store-structure/`): 560 px wide, on the right over the canvas,
and not modal, so it can sit beside the info drawer: with the drawer open it
narrows to the room beside it, down to 280 px (a 1024 px window, or a
narrow window from 660 px). On a canvas under 660 px the info drawer keeps
the top 320 px or half, its address form scrolling there, and this drawer
takes the canvas below it. On the start screen it sits beside the address
form in the same way, and on a canvas under 660 px it takes the canvas below
the form's top 320 px or half. Esc or its `Close`
button (`Close Store structure`, `Close Parquet file` or `Close HDF5 file`,
after its title) closes it. It keeps what it read while closed: `Browse Store` on
the same address shows the same tree, and another address reads that store.
Closing it during a read stops the read. `readZarrStructure`
(`src/zarr/zarrStructure.ts`) reads the store:

- Consolidated metadata: Every group and array (v2 `.zmetadata` or `zmetadata`,
  v3 `consolidated_metadata`); over HTTP, other files as folders are asked for
  (below)
- Zip directory: Every file: metadata comes from the consolidated metadata or
  the zip's metadata files; chunk files add up to each array's stored size;
  other files show as files. A zip with no Zarr store, such as a Xenium or Atera
  run zipped whole, lists its files from the top of the zip as a folder, with
  Format `Zip archive`
- Icechunk snapshot: Every group and array on `main`
- Walked from the root: Each group's children from the host's listing (S3
  ListObjectsV2, also at a bucket's root, or index pages,
  `createZarrFolderLister`), or else from its attributes; an S3 listing that
  leaves out the node's own metadata file is not used; groups whose children may
  be missing are `not listed`. A store opened by an `s3://` address, or in a
  bucket with credentials, is listed at its bucket's root as the `S3 endpoint`
  settings build it; another is tried at the origin (a virtual-hosted bucket),
  then at the first path segment (a path-style one)

A consolidated store lists Zarr nodes only, so over HTTP the files beside
them are read as folders are asked for (`listStoreFolder` and
`withListedFolder`, `src/zarr/zarrStoreFiles.ts`). Selecting a group or
folder, or opening it with its chevron or Right, lists it once with the host's
S3 listing or index page. That is one request, and the first folder asked
settles which kind the host offers. A host that offers none costs at most
three requests and none after that: the folder says "The host does not list
folders, so the files beside this node's Zarr children are not shown", and
the pointer to `shapes.parquet` stays. Listed files show with their sizes
where the listing gives them (S3 does), and other folders, such as a points
element's `points.parquet`, as folders that list in turn when selected. Zarr's
own files are left out. Nothing is listed up front: `Expand All` and the
groups open at first list nothing, and a folder is not listed twice. At most
5,000 entries are added to a folder, and the tree then says it stopped.
"Listed from" reads "Consolidated metadata, and the host's S3 listing for
files" once a folder is listed, and until then a note says files are listed on
request. A listed folder without `shapes.parquet` loses the pointer to it.
The files found are files like a walked store's: an HDF5 file gets the
`Browse File` for HDF5 and a Parquet file the one for Parquet, whose listed
size saves the request for it.
Zips, Icechunk repositories and walked stores are not listed this way: a zip's
directory and a walk's listing already name their files.

While reading, it says how many nodes it has read (`role="status"`). A
failure shows the error's title, message and next step (`role="alert"`), as
"No Zarr store at this address" when no metadata file is found, with `Retry`.
A metadata read that fails (a network error, or a status other than 404 and 403) fails the read with that error, such as "HTTP 503 response", instead of
being taken for missing metadata.
Once read:

- Summary: Format (`Zarr v2` / `Zarr v3`), "Listed from", "Written as"
  (SpatialData, AnnData, OME-NGFF image or plate, bioformats2raw, with
  versions), contents counts, and for a zip its files and size
- Notes: When the walk stopped at 5,000 nodes, and when groups are `not listed`
- `Filter by name or path`: Shows matching nodes, their ancestors (opened) and
  everything under a match (closed). Matches names; with a `/` in it, whole
  paths. Says how many match
- `Expand All` / `Collapse All`: Opens every group / closes all but the root
- Tree: Groups, then folders, arrays and files, in natural name order. The root
  and, for stores under 200 nodes, its child groups start open. Over 200
  children, `Show More` shows more
- Details: Path, kind, role, shape (with dimension names), data type, chunks or
  shards, codecs, fill value, order, decoded and stored size, address with
  `Copy`, an array's `Values`, attributes, Zarr metadata

The selected tree node has a tint and an accent bar at its left.

An array's `Values` (`ValuesPanel.tsx`, shared with the
[HDF5 file view](#hdf5-file-view)) reads the same block as an HDF5 dataset's,
with the same states and focus moves. `readZarrValues`
(`src/zarr/zarrValuePreview.ts`) reads it with zarrita from the store the
tree came from: over HTTP, from the zip or from the Icechunk repository (both
kept open from the tree's read while cached). The array's metadata is served
from the tree, so only the chunks the block touches are fetched. It asks first
when those chunks decode to over 4 MB (`zarrPreviewReadBound`): for a sharded
array the inner chunks and their shards' indexes, and variable-length elements
counted at 32 bytes. Booleans show as `True`/`False`, float32 as numpy prints it,
64-bit integers exactly, and variable-length bytes as h5dump writes them
(`64:65:66`). An array of structured records is unavailable. A chunk the host
does not have reads as the fill value, except for string arrays, which fail
with the missing chunk's key.

A path in the filter also matches as the details write it, with a leading
`/` (`/obs/cluster`), and a dotted one as a Parquet field's path (`a.b`).
`Collapse All` leaves the root open while filtering too.

The tree is one tab stop (`role="tree"`, rows as `treeitem`s with their
level). Up and Down move between rows, Home and End to the first and last,
Right opens a group or moves into it, Left closes it or moves to its group,
and Enter or Space shows a row's details. Moving does not change the
details. The chevron opens and closes a group with the mouse. `Show More` is
a row too, and focus moves to the first row it adds.

A JSON block in the details (attributes, metadata) that scrolls is a Tab stop
named after its heading ("Attributes", or "Metadata"), so the arrow keys can
scroll it; one that fits is not.

A Parquet file in a zip or a listed folder, and a SpatialData shapes group
whose `shapes.parquet` is not listed (`parquetFileOf`), have `Browse File` in
their details, with a note when the zip deflates the file. So does a folder of
Parquet parts, such as a points element's `points.parquet`, and the points
element that holds it, which open the parts as one table (see
[Parquet File View](#parquet-file-view)). It opens the file
in the drawer, titled "Parquet file", with `Back to Store` above it. Both
views stay mounted, so going back keeps the store's open groups and
selection. Focus moves with the view, which would otherwise be left on a
hidden button: into the file view, and back to `Browse File`.

A zip with no Zarr store gets no Parquet `Browse File`, since a Parquet file
in a zip is opened through the zip's Zarr store.

An HDF5 file in a listed folder (a consolidated store's once its folder is
listed) or a zip (`.h5`, `.h5ad`, `.hdf5`, `.loom`, `.he5`; `h5FileOf`) has
`Browse File` too. It opens the file in the drawer,
titled "HDF5 file", with `Back to Store` above it, the same way. What a zip's
compression means for the file is said in its details (`h5ZipEntryNote`):

- Stored: Reads the file in place by range, whatever its size, with no note
- Deflated, ≤ 300 MiB: Reads the whole entry and inflates it, which the note
  says ("The zip compresses this file, so browsing it means downloading all of
  it")
- Deflated, > 300 MiB: Turned off, with a note that it is over the 315 MB limit
  for reading a compressed file whole, and `zip -0 -r` or hosting the file
  unzipped as the way round it

### Folder Listing View

`Browse Folder` opens the drawer titled "Folder listing" (`StorageFolderView`,
`src/features/store-structure/StorageFolderView.tsx`; `Close Folder listing`).
`openStorageFolder` (`src/data/storageListing.ts`) lists the folder an address
ending in `/` names, or else the folder holding its last segment, which is
then marked (`aria-current`, the selected row's tint and bar) and scrolled to:

- `s3://` address: ListObjectsV2 at the bucket the address and the
  `S3 endpoint` settings name, one request per 1,000 entries
- HTTPS address: ListObjectsV2 at the origin (a virtual-hosted bucket), then
  at the first path segment (a path-style bucket), then the folder's index
  page; a private bucket's own route when a grant covers the address
- At most 20 pages (20,000 entries); the summary then says only the first
  are listed

An S3 `<Error>` answer (XML, `AccessDenied` or `AllAccessDisabled`) to either
listing is a bucket that refuses to list (`requestS3Listing`,
`src/data/s3Listing.ts`): the view says "This bucket does not allow listing",
names the bucket from the answer's `BucketName` (or the host or path segment
tried), and says files still load by address. A host that gives neither an S3
listing nor an index page gets "This host offers no folder listing". Both
have `Retry`, as has a failed listing of another folder.

Once listed:

- `Folder path` navigation: the bucket (or the host of an index page), then
  each folder of the path; all but the last list that folder
- The folder's address (`s3://` for an S3 address), and "N folders, M files,
  from the bucket's listing" (or "from an index page")
- `Filter by name`: Over 20 entries; matches names, case-insensitive
- `Folder contents` list: folders, then files, in the host's order; 500 rows,
  then `Show More (N entries left)`
- A folder's name lists it; a file's size shows where the listing gives it
- `Browse`: For an entry `Browse Store` or `Browse File` would offer
  (`isZarrStoreUrl`, `isParquetUrl`, `isH5Url`), and for a folder named
  otherwise whose root `zarr.json` or `.zgroup` the host serves, such as a
  SpatialData `mouse.sdata/`. Those folders are asked about as their rows come
  into view, two at a time, once each while the view is open
  (`useFolderStoreChecks`), so Browse appears on them a moment after the
  listing. It opens the entry in the drawer by its HTTPS address with
  `Back to Folder` above it, focus going with the view
- `Load`: Loads the entry as a dataset (`handleOpenDataset`, with the S3
  settings it was listed with) and closes the drawer

### Parquet File View

"Parquet file" (`ParquetStructureView.tsx`) shows one file, from
`Browse File` on the start screen or in a store. `readParquetStructure`
(`src/data/parquetStructure.ts`) reads only the footer, with hyparquet's
`parquetMetadataAsync` (GeoParquet columns left as the file declares them),
from the file's address or, in a zipped store, from the zip entry. While
reading, it says "Reading the file's footer…". Failures show "No Parquet file
at this address" (HTTP 403, 404 or 410, or not in the zip) or "Not a Parquet
file" (no `PAR1` footer, or under 12 bytes), with `Retry`. Once read, it has
the same filter,
`Expand All`, `Collapse All` and tree as the store view:

- Summary: Format version, "Written by" (`created_by`), "Written as"
  (GeoParquet, pandas, Arrow schema, Spark, from the key-value metadata), rows ·
  columns · row groups, file and footer size
- Tree: The schema: the file, then fields in schema order; structs, lists and
  maps hold their fields. Rows show the reader's type (`string`, `uint8`,
  `timestamp[us, UTC]`) and compressed size, and badges for GeoParquet geometry
  and pandas index columns
- File: Schema root name, rows, columns, compressed and uncompressed data size,
  the address with `Copy`, the row groups (rows, compressed, uncompressed; 100
  at first, then `Show More`), and the key-value metadata (JSON as JSON; Arrow's
  base64 schema only by its length)
- Column: Path (dotted), type, physical type, annotation (logical or converted
  type), repetition, field ID, codecs, encodings, sizes, values, nulls, minimum
  and maximum over the row groups' statistics (unsigned and decimal integers as
  the rows show them), dictionary, page index and bloom filter, and GeoParquet
  facts

A legacy `INT96` column is typed `timestamp[ns]`, as readers and `Rows` show
it. A statistic below 0.001 keeps six significant digits (`2.5e-7`), so a
small p-value is not written as 0.

`Columns` / `Rows` (a segmented control under the summary) switch between
the tree and the file's rows, a page at a time; the tree stays mounted, so its
selection survives. `readParquetRows` (`src/data/parquetRows.ts`) reads a page
of up to 20 rows: the first, or the one that starts at a row. A page lies
within one row group, so one that would cross into the next ends where its row
group does, and the next page starts the next row group (`rowPageAt`,
`nextRowPage`, `previousRowPage`). Flat columns are read from the start of
their chunk page by page, from the page headers, until the pages hold enough
values, and decoded with hyparquet's `readColumn`; a page that starts partway
in also fetches the pages before it, which are skipped by their headers and not
decoded, since without an offset index only the headers tell where a page
begins. Nested columns go through `parquetReadObjects` with `useOffsetIndex`.
The ranges are fetched in parallel with `cache: 'no-store'`, and the footer is
not read again; a file in a zip is read through the entry opened for its
footer, so a deflated entry is downloaded and inflated once. Columns are read
40 at a time (`PARQUET_PREVIEW_COLUMNS`), each a request. Closing the drawer or
`Back to Store` stops a read, and `Read Rows` offers it again.

`Previous Rows` and `Next Rows` move by a page: the one before ends where the
one shown starts, and `Go to row` (a number field that applies on Enter or
blur, counting from 0 as the `Row` column does) starts a page at a row. They
read the columns shown again, 40 at a time, and are disabled while a read is
under way. A page in a row group other than the one shown asks first when that
row group's compressed size is over 8 MB, as opening `Rows` does.

A column chunk decoded from its first row to its last, which is every chunk of
one page (fastparquet writes no more), is kept for the pages that follow in its
row group (`src/data/parquetChunkCache.ts`), so they read and decode nothing
for it and say "read 0 B". Without an offset index hyparquet's own row reader
takes whole chunks off the file whatever rows are asked for and keeps nothing
between calls, so it could not do this. A chunk of many pages is not kept,
since a page of it costs a few small pages. The cache holds 64 MiB of decoded
values for the tab, across files and drawer closes (8 MB for a million rows of
a numeric column), and takes out the least recently used to make room. What
the read in hand used is not taken out for its own columns, so a page of more
columns than fit keeps the ones that fit, and the next page finds them. A
chunk larger than the cache, and the columns that do not fit, are read again
for each page, and the page says how much it read. On the fastparquet fixture
(two row groups of 1,000 rows, four columns, 3,270 bytes a row group) three
pages of the first row group took 12 requests and 9.8 KB, and now take 4
requests and 3.3 KB.

- Asking: When the row group's compressed size is over 8 MB
  (`AUTO_READ_ROWS_BYTES`): which row group, that only first pages are read, the
  most it can read, and `Read Rows`. Smaller files read on opening `Rows`. A
  later page in another row group over 8 MB asks the same, with the row it
  starts at
- Reading: "Reading the first rows…" (`role="status"`); for a later page,
  "Reading the rows from N…" under the buttons
- Failed: The error's title, message and next step (`role="alert"`), with
  `Retry`; a page that fails leaves the one shown and says so under the buttons
- Read: "First 20 rows of N, from row group G; read B" (later pages "Rows A to B
  of N", or "Row A of N" for one row), `Previous Rows`, `Next Rows` and
  `Go to row`, and a table "First rows" (later pages "Rows"): row numbers in the
  file, column names with their types, values (`null`, WKB as
  `Polygon, 25 points`, bytes, JSON). Text is cut at 60 characters; its tooltip
  holds up to 2,000. A file of more columns says "Columns 1 to 40 of N" and
  offers `Read 40 More Columns`

A table written as a folder of parts, as Dask writes SpatialData points
(`points/<name>/points.parquet/part.0.parquet`, …), opens as one table from
`Browse File` on the folder or on its points element, once the tree lists the
parts: from a zip's directory, a walk's listing or a consolidated store's
folder listing. A folder named as a Parquet file is taken for one; separate
Parquet files in an ordinary folder are not parts of a table, and a part is
still browsed alone from its own row. Parts are in name order with numbers
read as numbers (`part.2` before `part.10`), and names that start with `.` or
`_` (`_metadata`) are not parts. `readParquetStructure` reads the footer of
every part, up to 256 (`PARQUET_PART_LIMIT`), six at a time: the first alone,
which gives the schema and how long a footer is, then the rest, each asked for
about twice that, so a part costs one request, and none for its size when the
listing gave it (S3's does). While reading, it says "Reading the parts'
footers… N of M". Every footer is read before the table shows, and not as the
rows need them, because the total number of rows, the place of any row in the
table (a jump to row 5,000,000 needs the rows of every part before it) and
whether the schemas agree each need every part's footer, and a footer is the
size of the schema and row group statistics, not of the data. The Rows of a
table read only the page's part. A folder of more than 256 parts is read from
its first 256, and a note says so.

The schema, and so the columns, are the first part's. The rows, row groups,
sizes and each column's statistics are summed over the parts, and the row
group table has a `Part` column. "Schemas" in the summary says whether the
other parts' schemas are the same; each that is not is named in a note with its
first difference ("part.3.parquet: 12 columns where the first part has 13", or
a column's type or repetition). Its rows are read by its own schema under the
first part's column names, so a column it lacks shows `null`. `Rows` names the
part, as "Rows 10 to 13 of 20, from row group 3 (part.1.parquet)"; row groups
count over the whole table, part after part. A page lies within one row group,
so it reads from one part. A zip that
compresses its parts must be downloaded whole to read their footers, so the
details say how many parts and how much. The file view has no address to copy
for a table, and the dataset field takes a Parquet file, not a folder of
parts.

### HDF5 File View

"HDF5 file" (`H5StructureView.tsx`) shows an `.h5`, `.h5ad`, `.hdf5`,
`.loom` or `.he5` file from `Browse File` on the start screen or in a store's
tree (a listed folder, or a zip), or from `Browse Local File` (hidden for now).
`readH5Structure` (`src/data/h5Structure.ts`) opens the file in an H5 file
worker that reads it by range (`rangeOnly`), and the worker walks it
(`walkH5Structure`, `src/workers/h5StructureCore.ts`), sending progress as it
goes. Soft links to objects that exist are shown as those objects, except a
soft link to a group it is in, which is listed and not followed. The walk goes
level by level, so the groups near the root are listed first, and stops after
5,000 objects or 32 levels; a group HDF5 cannot list is marked `not listed`.
The worker stays open for `Values`
until another file or a retry replaces it. While reading, it says "Reading
the file's groups and datasets… N objects read". Failures show "No HDF5 file
at this address" (HTTP 403, 404 or 410, as for Browse Store and Parquet, or
a file the zip does not hold), another HTTP error by its status (401
"Access denied", 429 "Too many requests", "HTTP 503 response"), "Not an HDF5
file", or "The file cannot be read in parts" (the server ignores Range or
hides the file's size), with `Retry`. Where the file is decides how it is read,
and what the view says of it above its summary:

- At an address: By range from the host; the address, which `Copy` copies from
  the root's details
- An entry of a zip: The zip's directory is read first (`readZipDirectory`). A
  stored entry is read by range at its data offset in the archive (its local
  header, `readZipEntryDataStart`), so the worker asks the zip for the entry's
  bytes only, and the file's size is the entry's. A deflated entry is inflated
  whole in a short-lived worker (`readZipEntryInWorker`) and opened from its
  bytes, so the summary has no "Size" or "Read" line. Shown as the zip's address
  and "In the zip at" the entry's path, with no `Copy`
- A file from this computer: In parts by the worker, with synchronous reads of
  the `File` (`FileReaderSync`); nothing is fetched or uploaded. Shown as its
  name and "On this computer, read in place; nothing is uploaded.", with no
  `Copy`. Picking the same file again reads it again

A deflated entry is read only up to 300 MiB (`H5_ZIPPED_ENTRY_MAX_BYTES`, the
limit on any whole-file HDF5 read), checked against the directory before any
of it is requested. Over that the read fails with "Zip directory or entry too
large" and the entry's size, the limit and `zip -0 -r` as the way round it. A
file opened from a store's tree has `Back to Store` above its address.

Once read, it has the same filter, `Expand All`, `Collapse All` and
tree as the store view:

- Summary: Format `HDF5`, "Written as" (AnnData with its encoding version, or
  before encoding versions; 10x feature-barcode matrix; Loom), groups · datasets
  · datatypes · links, size, bytes and requests read
- Notes: When the walk stopped, and when the file has external links (not
  followed)
- Tree: Groups, datasets, committed datatypes and links in HDF5's order. Role
  badges from AnnData attributes (`encoding-type`, or `h5sparse_format` before
  0.7) and 10x `matrix` groups; `missing target` for a broken soft link;
  `loop, not followed`; `not listed`
- Group: Path, kind, role, what it holds, attributes (as JSON; over 10,000
  values, or unreadable, named under "Not shown"), and for the root the address
  with `Copy`
- Dataset: Path, kind, role, shape, max shape (when it differs; `unlimited`),
  data type, byte order, chunks and chunk count, filters (gzip level, plugins by
  ID), decoded size, `Values`, attributes
- Link: Target, and for an external link its file

`Values` reads a block from the dataset's origin: up to 100 along the first
dimension, 20 along the second and 1 along any other (`h5PreviewBlock`).
Variable-length strings are read by hyperslab without h5wasm's whole-dataspace
reclaim, which aborts its module after a slice; other variable-length types
are read whole up to 10,000 elements. Booleans show as `True`/`False`, enums
by name, compounds as `{name: value}` (1D compounds get a column per member),
array types as a list per element, opaque and bitfield elements by their bytes
as h5dump writes them (`64:65:66`), and float32 as numpy prints it. The first
element is read through HDF5 before the block, so a read HDF5 cannot make
(values in an external storage file) fails rather than showing whatever memory
held.

Attributes keep their shape, NaN and infinities, 64-bit integers past 2^53
exactly, opaque bytes as above, and references as "object reference" or
"region reference".

`Read Values` and `Retry` give way to "Reading…", so focus moves to it, and
then to the `Values` heading, or to `Retry` if the read fails.

- Unavailable: Why: no dataspace, an HDF5 plugin filter with no plugin here,
  or variable-length elements in a dataset too large to read whole. The
  plugins here are BZip2, LZF, Blosc, Blosc2, LZ4, bitshuffle, ZFP, Zstandard, JPEG, BitGroom and BitRound, from h5wasm-plugins; the H5 file worker fetches
  one before the first values it decodes are read
- Asking: When the chunks touched, or the span of a contiguous dataset, are over
  4 MB (`AUTO_READ_VALUES_BYTES`): how much it may read, and `Read Values`.
  Smaller datasets read on selection. A ragged array or a compound with
  variable-length members is read whole, so its cost is unknown and it always
  asks
- Reading: "Reading the first values…" (`role="status"`)
- Failed: The error's title and message (`role="alert"`), with `Retry`
- Read: "All N values." or "The first R × C, of shape.", and a table "Values"
  with indices

## View Options

- `Library`
  - Type: Select
  - Values / default: The first library an obs library column names
  - Notes: Visium `.h5ad` with several libraries in `uns/spatial`. Reloads the
    dataset without reading the file again; the ROI is cleared. `vlib`
- `Table`
  - Type: Select
  - Values / default: Chosen automatically
  - Notes: SpatialData. Disabled with one table. Changing it reloads the store,
    and the coordinate system, image, and units are chosen again
- `Coordinate system`
  - Type: Select
  - Values / default: Chosen automatically
  - Notes: SpatialData. Disabled with one coordinate system. Changing it reloads
    the store, and the image and units follow the new system
- `Image`
  - Type: Select
  - Values / default: Highest-resolution image in the system, or None
  - Notes: SpatialData. Disabled with fewer than two images. Changing it reloads
    the store. The system's other images can be added over it as layers from
    the Layers panel's
    [Store images](layer-panel.md#image)
- `Cells from`
  - Type: Select
  - Values / default: `Labels <name>`, then `Shapes <name>` for each shapes
    element in the coordinate system that the table does not annotate
  - Notes: SpatialData, shown only for a table that annotates labels when such
    shapes exist. A shapes element places and outlines the cells instead of the
    labels, matched by the table's instance ids to its index. Changing it
    reloads the store and keeps the image and units
- `µm per unit` + `Set` / `Auto`
  - Type: Number + buttons
  - Values / default: Declared, estimated, or unknown
  - Notes: SpatialData. `Set` overrides the scale; `Auto` returns to declared or
    estimated units. A note shows where the scale came from

The Visium controls sit in a "Visium dataset" panel (`VisiumDatasetControls`)
with read-only rows: "Dataset type" (`Visium (Space Ranger)` or `Visium
(H5AD)`), "Spots" (spots shown × 55 µm, and how many are off the tissue),
"Library" (a select when the file has several), "Chemistry" when known, and
"Scale" (µm per pixel and its source). See
[Standard Visium](../modalities/visium.md#units-and-coordinates).

The SpatialData controls sit in a "SpatialData view" panel with a "Dataset
type" row (`SpatialDataDatasetControls`). See
[SpatialData](../modalities/spatialdata.md#catalog-and-view-selection) for how
the defaults are chosen and
[Units and extent](../modalities/spatialdata.md#units-and-extent) for the scale
sources.

## About

A dataset loaded through a [dataset manifest](../dataset-manifest.md) with a
`name`, `description`, or [`source`](../dataset-manifest.md#source) shows them
here (`DatasetAbout`): the source repository and accession link to the
deposit, followed by the licence and citation. An open
[collection](../dataset-collections.md) shows its own `name`, `description`
and `source` the same way in a Collection section above it (`About this
collection`), so what the collection says of its sections, such as their
spacing, is in the app.

## Diagnostics

`Diagnose Dataset` runs `runDatasetDiagnostics` for the URL; the download icon
saves `diagnostics-<timestamp>.json`, where the timestamp is the dump's
`generatedAt` in UTC to the second with `-` for `:` (for example
`diagnostics-2026-11-17T14-05-09Z.json`). A signed address loses its query
wherever the dump has it, the page address's `#dataset=` included. The
transcript layer is written as counts (points, groups, bins), not the points
themselves. Then
(`src/components/AppStatusPanels.tsx`):

- Diagnostics: Per-check pass / warning / fail with a summary line; a check that
  did not pass shows its message under its label, and each label carries its
  message as a tooltip. An address with no dataset says why, as Load issues does
  (no file found, no response, an error status, or files the app does not read);
  a GET check that fails without a response on a host that hides its error
  responses names the file as most likely missing
- Data access notes (n): Closed by default. Holds the Matrix Warning (Xenium
  `cell_feature_matrix.zarr.zip` has no CSC arrays, so ROI gene stats use the
  slower H5 path) and Fallbacks (up to 16 notices when a slower or partial path
  was used, plus "Zarr decoding" while Zarr chunks are decoded on the main
  thread because the decode workers failed, until reload, and "Zarr chunks"
  once any chunk the host did not return was read as its array's fill
  value: the count, how many were refused with HTTP 403 on a host that
  refuses files it does not have, and the first eight by store, such as
  `https://host/store.zarr: tables/table/obs/_index/mask/c/0`. It counts up
  to 1,000 chunks ("1,000+") and is cleared when another dataset opens)
- Load issues: Structured errors from any workflow (`role="alert"`). A dataset
  that does not load says why: "Dataset not found" (every file checked is
  absent: HTTP 404, 403 from buckets that deny listing, or left out of the
  folder listing), "Access denied" (401), "Request blocked" (no response: a
  wrong host name, CORS or the network; for `http://` data opened from an HTTPS
  site it says how to allow the read or avoid it), "Host not responding" (no
  answer within the 15 s timeout), "Host server error", "Request refused"
  (another 4xx, such as 400, 405 or 429), "Unsupported dataset layout" with the
  files it did find, or "Not a web address" (no `https://`, `http://` or leading
  `/`; nothing is requested). It lists the first six files checked, with "no
  response" for a fetch that got none, and offers `Run Diagnostics`. A single
  file is named as typed, and its 403 is "refused" rather than "not found". An
  address with a file ending where nothing was found says "Nothing was found at
  {address}" and to check it for a typo. An `s3://` address read without
  credentials adds that a private bucket's credentials go under Credentials for
  a private bucket; a bucket that refuses the credentials given says so
  ("Private bucket needs credentials"). A file HDF5 cannot open is "Not an HDF5
  file", and a file the host answers with a web page "Web page, not a dataset
  file": both say to check the address. The web page message names the address
  typed, not a file looked for under it, such as its `cells.parquet`. ⓘ counts
  them
- Log (n): Closed by default. Up to 32 timestamped activity entries, newest
  first; `Clear` empties it

An AnnData table (`.h5ad`, AnnData Zarr or Icechunk) has rows of its own after
the file or store check: its schema, `/X`, obs and var counts and names,
`/raw/X`, layers, spatial coordinates, a Visium layout where `uns/spatial` has
one, and the size of the open walk (groups and arrays read, requests and bytes,
warning above 50 range requests or 32 MiB for an `.h5ad`, or 500 requests for a
Zarr or Icechunk open). An `.h5ad` file's schema is read by range, so not on a
host without Range support. Each row, and what makes it warn or fail, is in
[Diagnostics](../modalities/h5ad.md#diagnostics).

With debug info on, the deck.gl layer count and the
[performance budget](../architecture.md#performance-budget) profile follow.
