# Dataset Collections

A dataset collection is a JSON file that lists datasets to browse together,
such as the sections of one study. Open it with `collection=` in the
viewer's address:

```text
https://cellgeni.github.io/explorer/?collection=https://host/study/collection.json
```

A collection given where a dataset goes (`dataset=`, the dataset form, or a
folder whose `explorer.json` is a collection) opens as a collection too, as do
the start screen's example collections and `Open N Sections`: in place,
without reloading the page, and in place of any collection already open. A
middle click, or a click with Ctrl, Cmd or Shift, opens their `collection=`
link in a new tab instead.

An AnnData table that holds several sections opens as a collection too, one
dataset per section; see [Sections Of One Table](#sections-of-one-table).

The viewer opens the first dataset and lists the collection's datasets in a
bar under the canvas. Choosing one opens it in place of the current dataset
and keeps the selected genes, the annotation set and how cells are coloured,
and the AnnData expression matrix the genes are read from, so you can step
through sections with the same gene or cell type. One
dataset is open at a time; sections registered to it can be shown
[side by side](#side-by-side) with it, sharing its view, and serial sections
with depths can be [stacked in 3D](#3d-stack). The Plots panel can
[plot the selected genes in every dataset](#plots-across-datasets), with
the datasets as its groups.

The datasets of a collection are expected to share their genes and their
annotation and metadata columns, such as one `cell_type` column with the
same categories in every section.

The format is defined by
[`public/schemas/explorer-collection.v1.json`](../public/schemas/explorer-collection.v1.json)
(JSON Schema 2020-12) and enforced by `parseDatasetCollection`
(`src/datasets/datasetCollection.ts`).

## Example

[`docs/collections/spcox.json`](./collections/spcox.json) lists the 18
Xenium sections of the
[SPCOX spinal cord time course](https://www.sciatlas.org/SPCOX/), three per
time point, and the snRNA-seq atlas they are compared with. Each entry is an
AnnData Zarr store on the group's bucket, which the viewer reads directly,
and each section names its morphology image and its cell segmentation, two
OME-Zarr stores next to it. The sections' coordinates are pixels of that
image:

```json
{
  "$schema": "https://cellgeni.github.io/explorer/schemas/explorer-collection.v1.json",
  "version": 1,
  "name": "Spinal cord Xenium time course (SPCOX)",
  "root": "https://spco.cog.sanger.ac.uk/SPCOX/",
  "datasets": [
    {
      "dataset": "SPCOX-Sham-A-anndata.zarr",
      "image": "SPCOX-Sham-A-raw.zarr",
      "labels": "SPCOX-Sham-A-label.zarr",
      "coordinates": "image-pixels",
      "name": "Sham-A",
      "group": "Sham"
    },
    {
      "dataset": "SPCOX-1dpi-A-anndata.zarr",
      "image": "SPCOX-1dpi-A-raw.zarr",
      "labels": "SPCOX-1dpi-A-label.zarr",
      "coordinates": "image-pixels",
      "name": "1dpi-A",
      "group": "1 dpi"
    },
    {
      "dataset": "SPCO-snRNAseq-anndata.zarr",
      "name": "snRNA-seq atlas",
      "group": "snRNA-seq"
    }
  ],
  "defaults": { "genes": ["Aqp4"], "geneRange": [null, "p95"] }
}
```

[`docs/collections/gbm-space.json`](./collections/gbm-space.json) lists the
97 Visium sections of the
[GBM-space glioblastoma atlas](https://www.gbmspace.org/webatlas2/GBM),
grouped by patient, and its snRNA-seq atlas of 1,025,329 nuclei. The sections
open over their H&E, which the stores carry in `uns/spatial`. The atlas takes
about 30 s to open. The nine sections of patient AT15 are Visium CytAssist
11 mm, with counts about ten times higher than the others, so on a shared
scale (a top score typed in `Gene scale`) they leave the other sections dim.

[`examples/zenodo/21110855-liver-sections.json`](../examples/zenodo/21110855-liver-sections.json)
stacks seven serial Xenium sections of human liver from the
[LYNX study](https://zenodo.org/records/21110855), 5 µm apart, in
[3D](#3d-stack). It is in the start screen's examples. Each entry is a
dataset manifest in
[`21110855-liver-sections/`](../examples/zenodo/21110855-liver-sections/)
that opens the section's zipped SpatialData store in the store's `aligned` coordinate system, which registers
its cells to section 04, and sets the stores' scale, 0.2125 µm per unit.
Section 04, the reference, opens in `global` over its morphology image. The
other sections' images are rotated in `aligned`; they were skipped until
SpatialData images with a rotation or shear were drawn turned
(2026-11-30), and were not opened from these stores afterwards, so the
timings below are from before. In
headless Chromium with the GPU, the first section and the previews in view
settle about 23 s after the link opens (48 MB), and the stack about 17 s
after `Stack in 3D` (34 MB more).

## Fields

- `version`
  - Required: Yes
  - Value: `1`
- `datasets`
  - Required: Yes
  - Value: The datasets, 1 to 500, in the order the bar lists them. See
    [Datasets](#datasets)
- `name`
  - Required: No
  - Value: Display name, shown in the collection bar
- `description`
  - Required: No
  - Value: What the collection holds, shown with the name and `source` in
    Dataset info's Collection section while the collection is open
- `source`
  - Required: No
  - Value: Where the data comes from, with the same keys as a
    [manifest's](./dataset-manifest.md#source) `source`
- `root`
  - Required: No
  - Value: Base for relative dataset paths instead of the collection's folder.
    Relative to the collection, or a URL
- `s3`
  - Required: No
  - Value: Endpoint settings for the collection's absolute S3 addresses, as a
    [manifest's](./dataset-manifest.md#paths) `s3`. A manifest opened from such
    an address reads its own S3 addresses with them, unless it has its own
- `defaults`
  - Required: No
  - Value: Display settings for the first dataset opened, and channel
    colours and windows, channel sets, Segment Region settings and the 3D
    view's rendering for every one. See [Defaults](#defaults)
- `$schema`
  - Required: No
  - Value: Schema URL for editor completion and checking; the viewer ignores it

Unknown fields are errors, as in a dataset manifest.

### Datasets

- `dataset`
  - Required: Yes
  - Value: What `dataset=` opens: a dataset folder, file or store, a [dataset
    manifest](./dataset-manifest.md), or [one section of a
    table](#sections-of-one-table). Relative, http(s), or an [S3
    address](./host-your-own-data.md#s3-addresses), resolved as manifest
    [paths](./dataset-manifest.md#paths) are
- `name`
  - Required: No
  - Value: Label in the bar. Without it, the bar shows the last part of the
    path. The top bar prefers the manifest's own name
- `group`
  - Required: No
  - Value: Group label, such as a time point or donor
- `image`
  - Required: No
  - Value: An image to show under an AnnData dataset's cells. Relative,
    http(s) or S3. See [Images](#images)
- `coordinates`
  - Required: No
  - Value: `micrometers` (default) or `image-pixels`: what the dataset's cell
    coordinates are in. `image-pixels` needs `image`
- `labels`
  - Required: No
  - Value: A segmentation drawn as cell boundaries: a label mask (OME-Zarr,
    TIFF or NumPy) or polygons (Parquet, GeoJSON, WKT). See [Labels](#labels)
    for when `image` can be left out
- `labelsFormat`
  - Required: No
  - Value: `label-zarr`, `label-tiff`, `label-npy`, `parquet`, `geojson` or
    `wkt`: the format of `labels` when its name does not tell it. Needs
    `labels`
- `labelsCoordinates`
  - Required: No
  - Value: `micrometers` or `image-pixels`: what polygon coordinates are in.
    Defaults to `coordinates`. Needs `labels`
- `labelColumn`
  - Required: No
  - Value: The obs column holding each cell's label value, or its polygon's ID.
    See [Labels](#labels). Needs `labels`
- `coordinateSystem`
  - Required: No
  - Value: A name for registered coordinates, such as `patient-1`. See [Side by
    Side](#side-by-side)
- `z`
  - Required: No
  - Value: The section's depth in its coordinate system, in micrometres. See [3D
    Stack](#3d-stack). Needs `coordinateSystem`
- `transform`
  - Required: No
  - Value: A 2D affine, `[[a, b, tx], [c, d, ty]]`, placing the section in its
    coordinate system's frame. See [Transforms](#transforms). Needs
    `coordinateSystem`
- `storeCoordinateSystem`
  - Required: No
  - Value: For a SpatialData store, the store's own coordinate system to open
    it in, such as one that registers it to the other sections. Replaces a
    manifest's `options.coordinateSystem`. See [Transforms](#transforms)
- `customImages`
  - Required: No
  - Value: Images to open over the dataset's own, for any platform:
    `[{ "url": path, "opacity": 0–1 }]`. See [Custom Image
    Layers](#custom-image-layers)

- Paths resolve and are checked like
  [manifest paths](./dataset-manifest.md#paths): against `root` when set
  (keeping a query on the root), otherwise against the collection's folder.
  Other schemes such as `gs://` are rejected.
- Each dataset may appear once, because the address names the open dataset
  by its URL.
- The bar lists groups in the order they first appear, each with its
  datasets in file order. Entries without a group are listed where they
  appear.
- An entry that points at a manifest gets that manifest's files, options and
  defaults, including an H5AD manifest's image and labels. A collection does
  not repeat them; an entry that names an image or labels replaces the
  manifest's image and labels, both.

### Images

An AnnData table (an `.h5ad` file, an AnnData Zarr store or an Icechunk
repository) has no image of its own unless it is Visium. `image` names one
to show under its cells, as the dataset's image layer: OME-Zarr, including
`bioformats2raw` stores such as those Bio-Formats and WebAtlas write,
OME-TIFF, TIFF, QPTIFF, SVS or NDPI. The path resolves like `dataset`.
An OME-Zarr image needs `.zarr` in its own name or in the name of the store
it sits in, so an image group such as `sample.zarr/images/he` works.

A group `images/<name>` of a SpatialData store (a store whose root has
`spatialdata_attrs`, and consolidated metadata) is placed as the SpatialData
reader places it: by that element's transformation into the coordinate system
the reader shows by default, so a translation, flips and swapped axes
count. Its scale is turned into micrometres only by the length unit the store
declares for that coordinate system. The dataset's log says how the image was
placed. It keeps the group's own pixel size, as any other image does, when
the coordinate system declares no length unit or the image has no
transformation into it, and the log says why. An image its transformation
rotates or shears is drawn turned, as the SpatialData reader draws it; one
whose transformation flattens it is refused with an error.

`coordinates` says how the table's `obsm` coordinates relate to the image:

- `micrometers`, the default: they are micrometres, as the viewer reads
  AnnData coordinates, and the image is placed by its own pixel size.
- `image-pixels`: they are the image's full-resolution pixels, as WebAtlas
  writes them. The viewer scales them by the image's micrometres per
  pixel, so the scale bar and distances are in micrometres. For SPCOX that is
  0.2125 µm per pixel. An image group of a SpatialData store is then placed
  by its transformation's scale only (its pixel size, in micrometres) and
  stays at the origin, where the cells in its pixels are.

The image then behaves as the dataset's own:

- It loads in the background once the cells are drawn, with its
  channels in the Image section. With `Morphology image` off it is not
  drawn, though `image-pixels` still reads its metadata to place the cells.
- Previews do not draw the image. With `image-pixels`, each preview reads the
  image's metadata (about 15 KB for SPCOX) to place its cells.
- A link that names a dataset as well as the collection opens the dataset once
  the collection is read, so it opens over its image.
- The image belongs to the collection: the same dataset opened on its own has
  none, until a collection that pairs it with one has been read in that tab.
  To give a dataset its image wherever it is opened, name it in the dataset's
  [manifest](./dataset-manifest.md#anndata-with-an-image) instead.
- Only AnnData tables take one. Other platforms, and Visium tables, keep their
  own image; an entry's `image` is then ignored, with a notice under
  Fallbacks. To open more images over a dataset of any platform, list them
  under [`customImages`](#custom-image-layers).
- To check alignment, zoom in until nuclei show in the image; each cell's
  point should sit on its nucleus.

See [Attached Image](./modalities/h5ad.md#attached-image) for how it is read.

### Custom Image Layers

`customImages` opens more images over a dataset's own, for any platform, as
the Image section's `Custom image URL` does: each Xenium section's focus
image with its post-Xenium H&E, for example.

```json
{
  "version": 1,
  "root": "https://bucket.example.org/study/",
  "datasets": [
    {
      "dataset": "run-7",
      "name": "Section 7",
      "customImages": [
        { "url": "run-7/post-xenium/he_registered.ome.tif" },
        { "url": "run-7/if_panel.ome.tif", "opacity": 0.6 }
      ]
    },
    {
      "dataset": "run-8",
      "name": "Section 8",
      "customImages": [{ "url": "run-8/post-xenium/he_registered.ome.tif" }]
    }
  ]
}
```

- Each `url` resolves like `dataset`, so against `root`, not against the
  dataset's folder.
- The list replaces the one the dataset's manifest gives in
  [`defaults.customImages`](./dataset-manifest.md#custom-image-layers); an
  empty list opens none. An entry without `customImages` opens the
  manifest's.
- The layers open as a manifest's do: in order, once the dataset is ready,
  each placed by its own pixel size from the dataset's origin, so an H&E
  must already be registered to the section. Links leave them out while they
  are what is shown, and a link that lists its own opens those instead.
- Like `image`, the list belongs to the collection: the dataset opened on its
  own opens its manifest's layers, until a collection that lists some for it
  has been read in that tab.
- An entry names no z plane: a layer that is a z-stack opens on its image's
  default plane, as in a manifest.
- A section shown beside the main view shows only its own image.

### Labels

`labels` names a segmentation to draw as the dataset's cell boundaries:

- a **label mask**, whose pixel values are cell labels and 0 is background: an
  OME-Zarr label image, including a `bioformats2raw` store such as the one
  WebAtlas publishes next to each section (`-label.zarr`), a TIFF, such as
  Cellpose's `_cp_masks.tif`, or a NumPy `.npy` or `.npz`, such as Cellpose's
  `_seg.npy`;
- or **polygons**, one per cell: Parquet (GeoParquet, a WKB or WKT column, or
  one row per vertex as in Xenium's `cell_boundaries.parquet`), GeoJSON, or
  WKT text.

These are the formats and readers of an image's
[imported segmentation](./image-only-and-geojson.md#imported-segmentations).
The format comes from the name (`.zarr`, `.tif`, `.npy`, `.parquet`, `.geojson`,
`.wkt`, `.csv`, …) unless `labelsFormat` sets it. A name that tells none,
such as `cells.zarr.zip` or `sample.zarr/0`, is read as OME-Zarr.

`labels` does not need an `image`. Without one the cells are in micrometres,
and the segmentation is placed by what it holds itself (see **Where**
below): polygons in micrometres are drawn as they are, and a mask by the
pixel size its file records. Coordinates in image pixels, for the cells or for
the polygons, need the `image` that gives the pixel size, and an entry with
`coordinates` or `labelsCoordinates` set to `image-pixels` and no `image` is
refused. For example, an AnnData table drawn with the outlines of its Xenium
run, with no image:

```json
{
  "dataset": "ovary.h5ad",
  "labels": "https://example.org/ovary/outs/cell_boundaries.parquet",
  "name": "Ovary"
}
```

For example, a SPCOX section outlined by its Xenium run's
`cell_boundaries.parquet` instead of the WebAtlas mask, with the polygons in
micrometres while the cells are in image pixels:

```json
{
  "dataset": "SPCOX-Sham-A-anndata.zarr",
  "image": "SPCOX-Sham-A-raw.zarr",
  "coordinates": "image-pixels",
  "labels": "https://example.org/sham-a/outs/cell_boundaries.parquet",
  "labelsCoordinates": "micrometers",
  "name": "Sham-A",
  "group": "Sham"
}
```

- **Which cell (mask).** Label N outlines the cell whose label value is N.
  The values come from:
  1. `labelColumn`, an obs column of whole numbers or of strings of them.
     A column that is missing, or holds no whole numbers, shows as a
     `Cell boundaries` error when boundaries load.
  2. Without it, as for a SpatialData table: the table's SpatialData instance
     key (its `instance_key` attribute, or `uns/spatialdata_attrs`), else the
     shortest obs column with "label" in its name, whichever holds whole
     numbers for more than half the cells.
  3. Otherwise the obs names, as in Vitessce: label 12 is the cell named
     `12`. SPCOX's tables work this way.

  The log says which column matched. Labels that no cell has are not drawn.
  A SpatialData table's obs names need not be its labels: the Xenium ovary
  table in `AU14_S14_final.zarr` names its cells 0, 1, ..., keeps labels
  1, 2, ... in `cell_labels`, and has the cell barcode as its instance key.
  It matches by `cell_labels`, and all 905 cells in a 300 × 250 µm window
  sit inside their own outlines; by obs name, none would.

- **Which cell (polygons).** Each polygon's ID, read as for an imported
  segmentation (a `cell_id`, `label`, `EntityID`, `id` … column or property),
  names its cell: the cell whose `labelColumn` value is that ID, or, without
  `labelColumn`, whichever of the obs names, the instance key, and the obs
  columns with "label" in their name or named `cell_id`, `cell`, `id`,
  `barcode`, `EntityID`, `object_id` or `instance_id` holds the most polygon
  IDs. A SPCOX table names its cells 1, 2, ... and keeps the Xenium IDs
  (`aaaaeagj-1`) in obs `cell_id`, so Xenium polygons match by `cell_id`
  without naming it. The log says what matched and how many polygons
  (`16,597 of 16,597 polygons matched to cells by obs column cell_id`).
  Polygons that no cell has are not drawn, and a cell with several keeps its
  largest. A file that matches no cell shows as a `Cell boundaries` error
  naming one of its IDs.

- **Where.** A mask covers the same area as `image`, so its pixels are scaled
  to the image's extent. A mask on the image's own pixel grid, such as
  SPCOX's, lines up pixel for pixel; a downsampled one is stretched to fit.
  The mask's own pixel size is not used then: bioformats2raw writes 1 when it
  has none. Polygon coordinates are in `labelsCoordinates`, by default the
  cells' `coordinates`: micrometres, as Xenium writes them, are used as they
  are, and image pixels are scaled by the image's pixel size. Polygons far
  beyond the image, or only in its top-left part, get a line in the log
  suggesting the other units.

  Without an `image`, polygons in micrometres are read and drawn without
  opening any image (with one, it only checks where the polygons land, and
  does not hold them up). A mask has no image to cover, so it is placed by the
  pixel size its own file records, and only by that:

  - an OME-Zarr label image whose `x` and `y` axes both declare a length unit
    (`micrometer`, `nanometer`, …) and whose first level has a `scale`: the
    unit times the scale is the pixel size;
  - an OME-TIFF whose description has `PhysicalSizeX`, in micrometres or
    another length unit (a size without a unit is micrometres, as OME-XML
    says).

  A mask that records no size is not given one. bioformats2raw's scale of 1
  beside axes without units, a TIFF with no OME pixel size (Cellpose's
  `_cp_masks.tif`), any NumPy mask, a unit that is not a length (OME's `pixel`), and a
  mask with a translation or another transformation than a scale all show as
  a `Cell boundaries` error when boundaries load: the mask records no pixel
  size, so it needs an `image` to be placed on. The mask's top-left corner
  is at 0, 0 µm, as an image's is, so the table's coordinates must be in that
  frame.

- **Drawing.** `Cell boundaries` starts on, and outlines load for the view as
  for Xenium: once fewer than the Boundary limit's cells (100,000 by default)
  are in view. A [panel](#side-by-side) beside the main view draws them too
  when its boundaries button is on. A mask is read from the finest pyramid level whose pixels in
  view fit 16 million, and traced in the decode workers. A
  polygon file is read whole in a worker the first time boundaries load,
  then kept. Outlines are coloured like the cells; hovering one shows its
  cell.
- For SPCOX (headless Chromium with the GPU), the full view of Sham-A (16,597
  cells) reads its outlines from a coarse level: 8 label chunks, 0.8 MB. A
  field about 1.3 mm wide reads 12 chunks (1.4 MB) and one about 300 µm wide
  12 chunks (0.75 MB), each done within 2.6 s of zooming. A Xenium-style
  `cell_boundaries.parquet` for the same section (574,093 vertex rows,
  2.3 MB) is read in 4 requests and matched to all 16,597 cells; a label TIFF
  at a quarter of the image's resolution reads 3 requests (18 KB) for a field
  about 250 µm wide.

### Defaults

The dataset manifest's cross-dataset display settings: `genes`,
`colorCellsBy`, `geneColorScale`, `geneRange`, `geneScoreMode`,
`cellPointScale`, `channelSettings`, `channelSets`, `segment`,
`imageRendering` and `annotationSet`, with the
[same values](./dataset-manifest.md#defaults). `geneRange` puts every
section's colours and previews on one fixed scale. With a percentile top,
such as `[null, "p95"]`, each section, open or previewed, tops out at that
percentile of its own scores. Layer toggles, opacities and which image
channels are on belong to each dataset, so set them in that dataset's
manifest.

```json
"defaults": {
  "annotationSet": "Cell state",
  "colorCellsBy": "annotations",
  "channelSettings": {
    "DAPI": { "color": "#5890FF", "contrast": [0, 828] },
    "ATP1A1/CD45/E-Cadherin": { "color": "#20A67A" }
  }
}
```

- The defaults apply to the first dataset opened from the collection, over
  that dataset's own manifest defaults.
- `annotationSet` loads that set in the first dataset, by its name (an
  AnnData obs column, any case) or ID, and switching keeps it, as it keeps a
  set you load. Without `genes` or `colorCellsBy` it colours cells by the
  set; with `genes`, add `"colorCellsBy": "annotations"` to open on the set.
  A name that matches no set adds a notice under Fallbacks.
- `channelSettings` applies to every dataset opened from the collection, and
  to the panels beside it, so sections stained alike show their channels in
  the same colours and compare on one window. A link keeps them too, as it
  carries only the colours changed from them. For a channel both name, the
  collection's setting replaces the dataset manifest's.
- `channelSets` applies to every dataset opened from the collection: each
  section lists the same sets, and the panels beside it apply them to their
  own channels. A set the dataset manifest also names (any case) is the
  collection's; the manifest's others come first. Moving to another section
  keeps the list as it is, with the sets saved or removed by hand.
- `segment` applies to every dataset opened from the collection, filling
  Segment Region on each section's image, and replaces the dataset
  manifest's `segment` whole.
- `imageRendering` applies to every dataset opened from the collection, so
  each section's z-stack opens in the 3D view with the same `Rendering`,
  such as `"translucent"`, and replaces the dataset manifest's. A link keeps
  a rendering changed from it.
- A link that names a dataset as well as the collection is a shared view, so
  the link's settings apply instead.
- A value that is not one of the listed options is ignored, with a line in
  the log.

## Switching Datasets

Choosing a dataset in the bar opens it the way a shared link would, with:

- the selected genes,
- the `Cell color` mode,
- the `Combine genes` mode,
- the loaded annotation set, its hidden classes and class colours, and
  whether the set is hidden,
- the metadata column cells are coloured by.

The gene colour scale and the opacities stay as they are. A gene, set or
column missing from the next dataset is handled as it is for a shared link:
the gene is dropped and the set or column is not loaded.

The view fits the next dataset, unless both are in the same
[coordinate system](#side-by-side): then it stays where it is, so the same
place shows in the next section.

### Class Colours

A class keeps its colour from one dataset to the next, including a colour
you picked. An AnnData class opens in the colour its dataset stores for it,
scanpy's `uns/<column>_colors`, so a palette set for a paper shows as it
was set. Without stored colours, classes come in the order of their
column's categories, the order scanpy colours them in, so datasets with the
same categories give each class the same colour even when opened on their
own or from a link. A
class that only the next dataset has takes the next free colour. A link
carries the open set's colours that differ from the ones its classes open
with on their own, so it shows the colours you see.

Each switch adds a browser history entry, so Back returns to the previous
dataset of the collection. The first dataset a collection link opens replaces
the link's entry, so Back from it leaves the collection.

## Previews

Each dataset in the bar has a preview: its cells in grey, so the tissue
shows, and the cells that score above zero for the selected genes in the
gene colour scale, using the same `Combine genes` mode as the main view.
Where several cells share a pixel, the highest score shows, as the main view
draws the highest-scoring cells on top. Without genes, or when cells are
coloured by transcript count or cell area, previews show the tissue only.

A dataset that is an image has no cells, so its preview is a picture of the
image instead, as the minimap shows the open dataset's, read from a small
level of its pyramid. It shows the channels the main view shows, matched by
name, in the main view's colours, so turning a channel or a channel set on
shows it in every section; a channel the main view lacks is as the image
opens with it. Each image keeps its own windows (its manifest's or the
collection's, the rest auto-contrasted), so each picture is legible;
`Use the main view's contrast` puts every picture on the main view's windows
instead, to compare levels. A channel is read once, the first time it is
shown; changing colours, windows or the channels already read reads nothing.
It does not change with genes or cell colouring. An image without a small
level, such as one without a pyramid, is not read for a picture
([Collection bar](ui-reference/collection-bar.md) gives the limit).

While cells are coloured by an annotation set, previews show its classes in
the main view's colours instead. A class the main view has not coloured yet
takes the colour its dataset stores, or else the next free colour, in the
order the previews read the classes. It has that one colour in every
preview, panel beside the main view and the 3D stack. Hidden classes fade
to a faint grey, as in the main view, so hiding all but one cell type (Alt- or Shift-click its checkbox in the legend
or in Cells › Clusters, or press Enter on it) shows where it is in every section;
each preview then counts the cells of the shown classes (`1,204 cells`),
each once. A cell in a hidden class and a shown one (the `All` set) is
drawn in the shown one, as in the main view. The
bar's left side names the set and how many classes are hidden. A set is read
once per dataset and selection, like a gene. While a switch loads the next
dataset's set, previews show the tissue only; the classes they read are kept,
so they are coloured again, without another read, once it loads.

While cells are coloured by a metadata track (`Cell color` › `Metadata`),
previews show each cell's value of the track of the same ID in the main
view's metadata colours. Every preview, panel beside the main view and the
3D stack share one range: the open dataset's, widened to every value the
previews have read, so a colour is one value in every section. Sections of a
block can each hold a narrow part of the range, or one value (a depth such
as `z_um`), which on the open section's range alone would colour every other
section at its ends. The main view keeps its own range, the one its legend
gives. The bar's left side names the track and gives the shared range, which
can widen as previews further along are read. A dataset without the track,
such as one whose table lacks the column, shows the tissue only; so does any
dataset but the open one for an imported track, whose values only the open
dataset has. The open dataset's preview takes the values the main view has
read or imported.

- **Each its own scale, or one.** On Auto, or with a percentile top
  (`geneRange=,p95`), each preview runs from 0 to its own 99th (or that)
  percentile, so it shows where a gene is high within that section and one
  outlier cell does not wash the rest out. The percentile is of the
  preview's drawn pixels, each showing the highest of its cells, not of
  the cells: at 112 × 64 px a pixel covers many cells, so a percentile of
  the cells would leave most pixels at the top colour. A preview's top is
  therefore above the main view's for the same section. The bar's left
  side shows the gene and the percentile (`0 – p99`), and each preview its
  own top (`top 50`; its title adds the highest score). Typing a top score in
  `Gene scale` puts every preview on that one scale instead, to compare
  levels across sections; each preview then shows its highest score
  (`max 92`).
- **Order.** The bar lists each group's datasets as the collection does.
  While previews are coloured by genes, `Order by mean expression` (bars of
  falling length, next to `Previews`) lists each group's datasets by their
  mean expression of the selected genes, highest first. Groups keep their
  places and headings; datasets are ordered within each. The mean is per
  cell over every cell of the section, those with no expression included:
  the sum of the genes' values over the section's cell count. Readers that
  list only the cells with expression, or those and a sample of the others,
  also give how many cells they read, which is the count used, so the mean
  is the same whichever cells a reader lists. With several genes, the values
  are summed per cell whatever `Combine genes` says, so the order does not
  change with the mode. A stored NaN or infinity is left out of the sum and
  the count, as in the main view's z-score. A mean is never estimated: where
  the read gives no cell count, or covers fewer cells than the section lists
  (a capped read), the section has no mean and follows those that have one.
  Datasets not read yet, and those with no gene colours (images, Visium HD,
  a read too large to preview), also come last, in the collection's order,
  and move into place as their reads land. Leave `Read every preview` on to
  place them all; off, only the sections read so far are ordered. A
  dataset's title gives its mean (`mean of Aqp4 per cell 2.25`), while the
  label under its preview still shows its highest score. The button is
  offered only for gene colours, not for annotation classes or a metadata
  track, and the link keeps the order as `collectionOrder=expression`.
- **What is read.** A preview reads every cell's position once per dataset,
  then the selected genes' scores for every cell, the annotation set's
  classes, or the metadata track's values, whenever the selection changes.
  Positions come from the same readers as the main view. An AnnData table
  is opened for its preview without its `obs` columns, in a dataset of its
  own that the main view does not share: gene colours need only `obsm`,
  `var` and `X`, and a Burnside section's 37 columns were 7 MiB and 180
  requests of its preview. Annotation classes and metadata track values
  are read from the table the main view opens, with its columns, as is
  everything of the open dataset, whose preview reuses what the main view
  has read: a CSR `X` read for every cell keeps each cell's scores, so the
  open section's preview reads none of it again. Beyond 200,000 cells,
  every Nth is drawn, but every cell that scores and every cell of a small
  shown class is, so a rare cell type still shows. A stored NaN or
  infinite score counts as none, as in the main view.
  A preview that could not be read is tried again when it comes back into
  view.
- **Expression matrix.** An AnnData table with several matrices (`/X`,
  `/raw/X`, `/layers/<name>`) has a
  [`Matrix` choice](./ui-reference/layer-panel.md#cells-spots-or-bins) in the main view,
  and the previews, the panels beside it and the 3D stack follow it: each
  dataset's genes are read from the matrix of that path, whatever the
  dataset's own `/X` holds, and the choice is the link's `matrix=`. A dataset
  without that matrix, or with none of the selected genes in it (`/raw/X` can
  have other genes than `/X`), draws its cells with a note ("No /raw/X in this
  dataset", "Sst is not in /raw/X") in place of the colours of its `/X`, which
  would be numbers of another kind. Xenium and the other sources with one
  matrix have no layers or raw, so they show the note too. Another matrix is
  another read: the scores of the last are not reused.
- **Grid.** `Expand collection` (the arrows next to "Collection" in the bar) lays the previews out as a grid over the
  view, larger, with groups side by side where they fit, so a collection
  of about twenty sections fits on one screen. The layer panel stays open
  beside it, so changing the genes or the annotation set redraws the grid.
  Choosing a dataset opens it and returns to the bar, as do the same
  button (arrows in) and Escape.
- **When.** Previews in view, and those just beyond the bar's ends or the
  grid's edges, are read first, four datasets at a time; the rest follow,
  two at a time, leaving room for those scrolled into view. None start
  while the main view loads the open dataset, its genes, image or cell
  boundaries, nor until half a second after the last of these ends, so
  they do not queue ahead of its reads on the host's six connections.
  `Read every preview` (the arrow next to "Collection") turned off reads only those in view, which suits a slow
  connection or a collection whose previews are slow to read; the browser
  remembers the choice. `Previews` (the picture icon) turns them off and
  lists names only, which reads none.
- **No preview.** Image-only and Visium HD datasets show "No cells to
  preview". A preview never downloads a large file whole. A MERSCOPE
  `cell_by_gene.csv` or `cell_metadata.csv`, or a standard Visium matrix,
  that is over 64 MiB shows its size instead ("{size} MiB file, read when
  opened"): those files are only read whole.
- **Large `.h5ad` files.** A plain `.h5ad` over 64 MiB, or of unknown size,
  is previewed by range, as the main view reads it, but with its `X` sliced
  per request rather than read whole, in a dataset of its own that the main
  view does not share. Its cell positions, classes and metadata tracks need
  only its `obs`, `var` and `obsm`, so they draw whatever its size. Its gene
  colours are read only where the genes' matrix reads are within the Plots
  panel's budget (32 MiB): a CSC `X` stores each gene apart, so a gene is one
  slice, but a CSR `X` reads all of it for any gene, and a preview of one
  over the budget shows "Genes: {size} MiB to read, read when opened" under
  its cells. Where the host does not answer Range requests the file would be
  downloaded whole, so the preview shows its size instead.
- **Xenium runs without the Zarr matrix.** A run whose manifest declares
  `cell_feature_matrix.zarr.zip` absent reads its genes from
  `cell_feature_matrix.h5`, which is stored by cell, so any gene reads all of
  it (see
  [Runs without the Zarr matrix](./modalities/xenium.md#runs-without-the-zarr-matrix)).
  Its preview keeps to the same 32 MiB budget and otherwise shows "Genes:
  {size} MiB to read, read when opened". The open dataset's is read
  whatever its size, from the matrix the main view keeps, and a section
  opened from the bar drops its note for its genes.

How much a preview reads depends on how each dataset stores its expression
matrix. A matrix chunked by gene, such as an AnnData Zarr `X` written in
blocks of a few genes, gives one gene for all cells in one small read. A
sparse matrix stored cell by cell has to be read whole for one gene, which
is only practical for small datasets.

For SPCOX, a dataset's first preview reads about 1 MB in 55 requests, mostly
its cell table, and the eight previews in view fill about 5 s after the
first dataset opens. A new gene then reads 100 to 500 KB per section, about
2.7 s for the eight.

## Plots Across Datasets

`Plots` › `Group by` › `Datasets` plots the selected genes against the
collection's datasets: genes across, datasets down, each dataset one group
of all its cells. The dot plot shows the share of each dataset's cells
expressing each gene and their mean; the heatmap the means; the violin each
dataset's spread. The numbers are those the panel gives a class
([Plots Panel](./ui-reference/plots-panel.md)): every cell counts, zeros
included, and nothing is normalised between datasets, so datasets whose
matrices hold different kinds of values (counts in one, normalised values in
another) do not compare.

- **Which datasets.** Every dataset of the collection, in its order and with
  the bar's names, up to 60 in the dot plot and violin and 500 in the
  heatmap. Images and Visium HD datasets have no cells to plot and are
  named in a note, as are datasets without the matrix chosen under
  `Gene selection` and those whose read failed. A gene a dataset lacks
  leaves its place blank, with a note.
- **What is read.** Each dataset's genes, from its own matrix, opened as its
  preview opens it: a file its preview would not download whole is not
  downloaded whole for the plot either. Two datasets are read at a time, and
  each joins the plot when it is read. The panel's read budget applies to
  each dataset: one whose genes take more than 32 MiB of its matrix waits,
  and one `Read` reads every dataset waiting; over 256 MiB it is not read.
  A matrix stored by cell (CSR) is read whole for any gene, as for
  [previews](#previews).
- **What is kept.** The values read, so switching `Group by` back,
  `Plot` or `Scale` reads nothing again, and a gene added reads only that
  gene.

On SPCOX, Aqp4, Gfap, Cd68 and Snap25 were plotted for the 18 Xenium
sections 14 s after the page opened; the snRNA-seq atlas's dense matrix (51
MiB for the four genes) waited for `Read`. On the Burnside human Xenium
collection, whose 12 sections are stored by cell, three sections were
plotted at once and the other nine read in 19 s after `Read`.

## Side by Side

Any datasets of a collection can be shown side by side, up to four at once.
Sections registered to each other open with one view: pan or zoom any of
them and the others follow. Others open with a view each, and can be linked
by hand.

### Registered Coordinates

Give each registered section the same `coordinateSystem`:

```json
{
  "version": 1,
  "datasets": [
    {
      "dataset": "p1-s1.zarr",
      "name": "S1",
      "group": "Patient 1",
      "coordinateSystem": "patient-1"
    },
    {
      "dataset": "p1-s2.zarr",
      "name": "S2",
      "group": "Patient 1",
      "coordinateSystem": "patient-1"
    },
    {
      "dataset": "p2-s1.zarr",
      "name": "S1",
      "group": "Patient 2",
      "coordinateSystem": "patient-2"
    },
    { "dataset": "atlas.zarr", "name": "snRNA-seq atlas" }
  ]
}
```

The name is the collection's own: entries with the same one have their cells
in one frame, so a point in one section is the same place in the others.
The viewer does not register sections. Their coordinates, as the viewer reads
them, must already be registered: an AnnData table's `obsm` coordinates
(micrometres, or image pixels scaled by the image's pixel size with
`coordinates: "image-pixels"`), a SpatialData store's coordinate system, or
a platform's own cell positions. Images must be placed in the same frame
without rotation, as the viewer only places images that are axis-aligned.
Entries without `coordinateSystem`, such as an atlas, are opened as before.
Sections that a matrix registers, rather than their coordinates, are given it
as a [`transform`](#transforms).

### Transforms

A section whose coordinates are not registered as read can carry the matrix
that registers it. `transform` is a 2 × 3 affine matrix, the x and y rows of
the 3 × 3 matrix that SpatialData and NGFF write, without its last row
`[0, 0, 1]`:

```text
x' = a·x + b·y + tx
y' = c·x + d·y + ty        transform: [[a, b, tx], [c, d, ty]]
```

It takes a point of the section's own coordinates to the same point in the
frame its `coordinateSystem` shares: micrometres, x to the right and y down,
as the viewer reads and shows them. A section without a `transform` is
already in the frame, so a reference section needs none. A section takes it
after its own opening: a manifest's `coordinateSystem` and
`micrometersPerUnit`, or `coordinates: "image-pixels"` scaled by the image's
pixel size, give the micrometres the matrix works on.

```json
{
  "version": 1,
  "datasets": [
    { "dataset": "s01.zarr", "coordinateSystem": "block", "z": 0 },
    {
      "dataset": "s02.zarr",
      "coordinateSystem": "block",
      "z": 10,
      "transform": [
        [0.9962, -0.0872, 130.5],
        [0.0872, 0.9962, -42]
      ]
    }
  ]
}
```

Here `s02` is turned 5° and shifted by (130.5, -42) µm into `s01`'s frame.
Matrices for the usual moves:

- **Shift** by (tx, ty): `[[1, 0, tx], [0, 1, ty]]`.
- **Turn** by θ about the origin: `[[cos θ, -sin θ, tx], [sin θ, cos θ, ty]]`.
  With y down a positive θ turns the section clockwise on screen. To turn
  about the point (px, py), use tx = px − (cos θ·px − sin θ·py) and
  ty = py − (sin θ·px + cos θ·py).
- **Flip** left to right, for a section imaged as a mirror:
  `[[-1, 0, tx], [0, 1, 0]]`, which sends x to tx − x.
- **Scale** by s: `[[s, 0, 0], [0, s, 0]]`.

Where it applies, and where not:

- The [3D stack](#3d-stack) places each section's cells by its `transform`,
  then at its depth, and fits the stack to the placed sections.
- A section [beside](#showing-sections) the open one is drawn in the open
  dataset's coordinates, through the open section's transform undone and its
  own applied, so registered sections line up under one linked view, turned or
  not. The view itself does not turn. Opening another section of the
  coordinate system keeps the place shown: the view, and a linked panel's
  offset, are moved by the same matrix.
- A dataset opened alone, in the main view, is never transformed: it shows
  its coordinates as read, as does its [preview](#previews), and so do the
  coordinates in the address (`view=`, `compareLink=`), which are those of the
  open dataset.

Limits:

- It is affine: a turn, flip, scale, shear and shift, one matrix per section.
  A warp, or any other non-affine registration, must be done before the
  coordinates are written. A matrix that flattens the plane (its determinant
  `a·d − b·c` is 0) is refused.
- A panel draws a section a transform moves through the transform: its
  cells, cell and nucleus boundaries and transcripts, each read in the
  section's own coordinates for the part of it under the panel's view (for a
  turned section, the box around that part). Its image is not drawn, as a
  panel draws its image on a canvas that cannot follow a transform: that
  button is off, saying why. The stack draws the image too, through the
  transform, as it draws the cells (see [3D Stack](#3d-stack)).
- A SpatialData store that registers its section itself, in a coordinate
  system of its own such as spatialdata's `aligned`, needs no `transform`:
  `storeCoordinateSystem` opens it in that coordinate system, and the store's
  own transformations place its cells, image and outlines there. A
  manifest's `options.coordinateSystem` does the same, as in the
  [LYNX liver collection](../examples/zenodo/21110855-liver-sections.json);
  the entry's field replaces it. A store without that coordinate system opens
  in the one the viewer chooses, and a notice names the systems it has.
  A store that declares no length unit still needs a manifest's
  `micrometersPerUnit` to be shown in micrometres, as the LYNX stores do.
  `transform` is for a registration that is not in the store.

  ```json
  {
    "version": 1,
    "datasets": [
      { "dataset": "s04.zarr", "coordinateSystem": "liver", "z": 15 },
      {
        "dataset": "s05.zarr",
        "coordinateSystem": "liver",
        "z": 20,
        "storeCoordinateSystem": "aligned"
      }
    ]
  }
  ```

  Here `coordinateSystem` is the collection's name for the shared frame, and
  `storeCoordinateSystem` the store's own coordinate system that is in it.

### Showing Sections

With a dataset of the collection open, the bar shows a `Show beside` toggle
(two columns) on every other dataset of the collection. Turn it on and the
dataset opens in a panel beside the main view; turn it off, or close the
panel with its ×, and it goes. Up to three panels show at once: two
viewers sit side by side, three in a row, four in a 2 by 2 grid; under
860 px they stack.

- **Panels.** A panel draws the section's cells from its
  [preview](#previews) data: every cell as a point the size of its area (10 µm
  across without one), sized by the section's own platform as the main view
  would size it, coloured as the main view colours cells: by the selected genes on the `Gene scale`
  (each section up to its own percentile, or a typed top shared by all), by
  the annotation set's classes, with hidden classes faded, or by a metadata
  track's values, over the range the previews share, with cells without a
  value faded. Otherwise cells are grey. Hovering a cell names it and its class or
  value, or gives its score. The
  panel's name heads it, with its top (`top 32`) or highest score.
- **Images.** The image button in a panel's header loads the section's
  image under its cells: the image the section opens with in the main view,
  without opening it there. The channels button beside it then lists the
  image's channels, to show, colour and window each one in that panel alone,
  as the Image section does for the main view; its `Cells` box hides the
  cells to see the image alone. A panel starts from the main view's colour
  and window for channels of the same name, so sections compare on one
  scale, and auto-windows the others. A section without cells, such as an
  image, shows its image at once.
- **Cell boundaries.** The boundaries button (two outlines) in a panel's
  header draws the section's cell boundaries in that panel: the outlines the
  section draws in the main view, from its own files or the collection's
  `labels`, read for the panel's view once fewer cells than the main view's
  `Boundary limit` are in it, after the panel's view rests for 180 ms, as
  the main view does. They are drawn as there: in each cell's colour,
  filled while cells are coloured, in place of the cell's point, with the
  main view's `Cell fill` and `Boundary` opacities, and hovering one names
  its cell. A pan that brings the limit's cells or more into view keeps the
  outlines drawn, and cells it brings in show as points until a view under
  the limit reads theirs. Zoomed out further, the outlines go and a note at
  the panel's foot says how many cells are in view; a section without
  boundaries says so instead. The panel keeps its dataset open while they
  are on, so a polygon file read whole is read once. Hiding the panel's
  cells (`Cells` in its channels popover) hides its outlines too. Outlines
  are read at the plane the panel's image shows, as the main view reads
  its own (without the image, or for an image without planes, a label
  image's first).
- **Nucleus boundaries and transcripts.** The layers button (a cell and
  its nucleus) in a panel's header opens `Layers of {label}`:
  `Nucleus boundaries` draws the section's nucleus outlines, read for the
  panel's view by the same rules and limit as its cell boundaries and drawn
  as the main view draws them; `Transcripts` draws the selected genes'
  transcripts in the panel's view, as exact points in each gene's colour,
  for a section with transcripts: Xenium, Atera, a MERSCOPE run with
  `detected_transcripts.csv` and a SpatialData store with a points element
  (others say why they have none). Transcripts are
  read as the [3D stack](#3d-stack) reads a section's: once the view rests,
  where the tiles in view hold fewer transcripts than the panel's share of
  the exact point limit (Settings › Transcripts), which the panels drawing
  them share; past it, a note at the panel's foot says to zoom in. On the
  Xenium demo beside itself, a 440 × 850 px panel at zoom 4.5 read its
  nuclei and the transcripts of SNAP25 and AQP4 within 12 s of opening,
  from Sanger's bucket; at zoom 2 the transcripts in view were over the
  limit.
- **Planes.** For an image with z planes, time points or stage positions,
  the panel's channels popover has its own `Z plane`, `Time point` and
  `Position` controls, as the main view's Image section has: the panel
  opens that plane of its image alone, keeping its channel settings, and
  its outlines follow it.
- **Tools.** The Tools button in a panel's header chooses its own tool, as
  the main view's tool buttons choose that view's: Pan, Box selection, Lasso
  selection, Measure or the Magic Lens. With Pan, a click on a cell shows
  its card inside the panel: its ID, position and class, its observations
  for an AnnData table, its genes, its outline's shape (perimeter, axes,
  eccentricity, circularity) where the section has cell outlines, and, for
  Xenium and Atera, its transcripts by depth inside that outline. A box or lasso shows a Selection card
  there: how many cells it holds and its area, then the main Selection
  card's tabs: its genes, Enriched over cells outside it or Most abundant (a
  gene's name colours every view by it); its cells' count, mean transcripts
  and mean area; and, where the section has a Magic Lens, the lens's summary
  of the whole selection, read when asked. The Magic Lens follows the
  pointer over the panel and summarises the cells under it, at the main
  view's lens radius, where the main view offers it (every platform with
  cells but Visium HD, whose sections show no cells beside the main view). Each is read from the section's own dataset, by the reads the
  main view makes of its own, so the counts and limits are the same; a
  panel shows one card at a time, the selection or cell picked last.
  Measure draws its line while it is on. A section a transform moves is
  measured in the open dataset's coordinates, where it is drawn; what is
  selected over it is taken back into the section's own before it is read.
- **The open dataset beside itself.** The Image section's `Show beside`
  opens the open dataset's own image in a panel, linked, with channels of
  its own, to compare channel sets of one image. It takes the image the
  main view has open rather than reading it again. It works with or without
  a collection, and closes when another dataset opens outside the
  collection.
- **What a panel does not show.** A panel's selections are not saved as
  annotations or exported, and it has no Cell Query, Plots or transcript
  card of its own. To use them on a section, choose `Open` in its panel: it
  swaps places with the main view's dataset, which takes the panel's image,
  cell and nucleus boundaries and transcripts if the panel showed them.
- **Linked and unlinked.** A section registered to the open one (the same
  `coordinateSystem`) opens linked: it shows the same point at its centre at
  the same scale, and pan or zoom any linked viewer and the others follow.
  Fit, the zoom buttons, the minimap and the keyboard act on the main view,
  and linked panels follow. Any other section opens unlinked, fitted to its
  own cells, and pans and zooms on its own. The chain button in a panel's
  header links or unlinks it. Linking keeps the panel where it is, at an
  offset from the main view: line two sections up by hand, link them, and
  they move together. `Reset the offset` (the target button) puts a linked
  panel at the main view's centre and zoom; an unlinked panel has `Fit` in
  its place. Offsets move and zoom; they do not rotate. A panel's view is a
  Tab stop of its own (named "{label} view"): with it focused, the arrow
  keys pan it (Shift for larger steps), `+` and `-` zoom and `Home` fits the
  section, moving the main view and the other linked panels too when it is
  linked, and only itself when it is not.
- **What is read.** A panel reads what a preview reads, whether the bar shows
  previews or not, before the previews in view. Images and Visium HD have no
  preview, and neither has a MERSCOPE or Visium section over 64 MiB, so their
  panels say why instead (a section without cells shows its image). A
  panel's image is read only while it is shown, tile by tile as the main
  view's is, with a smaller cache of decoded tiles. A tile that could not be
  read is named at the panel's foot.
- **Opening another section.** Choosing a panel's section swaps it with the
  open one, each viewer keeping what it shows. Choosing another section of
  the coordinate system in the bar keeps the view and the panels. Another
  dataset of the collection opens fitted, and the panels stay where they
  are, unlinked. A dataset outside the collection closes the panels. The
  panels change when the next dataset
  opens: while it loads, and if it cannot be opened or is cancelled, the open
  dataset keeps its own.

## 3D Stack

Serial sections registered to each other can be stacked in 3D, each at its
depth in the block, with the genes or cell types highlighted through all of
them. Give each section of the coordinate system a `z`:

```json
{
  "version": 1,
  "datasets": [
    { "dataset": "p1-s01.zarr", "name": "S01", "coordinateSystem": "patient-1", "z": 0 },
    { "dataset": "p1-s02.zarr", "name": "S02", "coordinateSystem": "patient-1", "z": 10 },
    { "dataset": "p1-s05.zarr", "name": "S05", "coordinateSystem": "patient-1", "z": 40 }
  ]
}
```

`z` is in the units the sections' cells are in, micrometres, such as each
section's distance from the first one cut. Sections need not be evenly
spaced or listed in order. Every section of a coordinate system has a `z`,
or none does; a collection that mixes them is refused, naming the entries.
The sections must be registered as for [side by side](#registered-coordinates),
as read or by a [`transform`](#transforms) each: the viewer places each at its
depth, after its transform, but does not warp it.
A section whose cells have their own z (a third obsm `spatial` column) has
them drawn at its depth plus their z. Sections already combined in one file
with such a column need no collection: the Cells section's
[3D cell view](./ui-reference/canvas.md#3d-cell-view) shows them, and the file can
also be [split into its sections](#sections-of-one-table).
For SpatialData stores, a dataset manifest can open each section in the
coordinate system that registers it, as the
[LYNX liver collection](../examples/zenodo/21110855-liver-sections.json)
does.

With a stacked section open, the bar's `Stack in 3D` button (three layers)
shows every section of its coordinate system over the views. `2D View`, or
the button again, returns to them.

- **What is drawn.** Each section's cells from its [preview](#previews) data,
  as balls 10 µm across, coloured as the main view colours cells: by the
  selected genes on the `Gene scale` (each section up to its own percentile,
  or a typed top shared by all, as in the previews), by the annotation set's
  classes, or by a metadata track's values over the range the previews
  share, shown beside `Depth`. Cells that score for the genes, are in a shown class,
  or have a value of the track are solid. The others are a faint outline of
  the tissue that never hides a coloured cell; `Other cells` turns it off.
  A stack with over 250,000 such cells leaves them out while the camera
  moves and draws them again when it rests: blending 1.9 million took about
  0.1 s of a Mac laptop's GPU a frame, against 22 ms without them.
  Without genes, an annotation set or a metadata track, every cell is grey.
  `Cell point size` sizes the cells.
- **Images.** `Images` draws each section's image as a translucent plane at
  its depth, behind its cells. A section's image is read as its
  [panel](#side-by-side) reads it, with the channels, colours and windows
  its dataset manifest and the collection set (starting from the main view's
  for channels of the same name, as a panel's do), and drawn once on a
  texture from a coarse level of its pyramid: the finest level whose size
  fits a budget of 16 megapixels (64 MB of textures) shared by the sections
  that have an image, and at most 4,096 pixels a side. A stack of more
  sections therefore takes coarser levels, images of different sizes share
  what the small ones leave, and the stack says what was drawn ("Images
  drawn at up to 2,048 × 1,024 pixels each"). `Image opacity` (60% at
  first) fades the planes.

  The planes are drawn first and write no depth, so they never hide a cell,
  and each is placed with its section's cells: through the section's
  [`transform`](#transforms) when it has one, turned, flipped or scaled with
  the cells, which a panel beside the open dataset does not do (its image is
  off for a moved section). They are drawn farthest from the camera first,
  so each blends over those behind it whichever side the stack is seen from
  (`stackImageOrder.ts`: the planes are parallel, so by how far each one's
  depth is from the camera's); the layers are made again only when that
  order changes. A
  section with no image, or none in the coordinate system that registers it,
  is named under the stack; a Visium section's
  tissue image is a plane too. The switch is off at first because each plane
  reads every tile of its level, one section at a time. On the LYNX liver
  collection, section 04's image alone (2,498 × 2,983 pixels of one channel)
  took about 6 s and 44 MB from Sanger's bucket in headless Chromium on the
  Mac's GPU; six SPCOX sections of four channels each took 7 s and 51 MB.

- **Boundaries.** `Boundaries` draws the outlines of the cells in view over
  each section, in the section's plane, each in its cell's colour (grey
  without colouring) at the main view's `Cell boundary opacity`. They are
  read as a panel reads its own, once the camera rests, for the part of each
  section in view. That part is the screen's corners cast onto the
  section's plane, so a tilted view reads more than a straight one, and a
  section the camera has passed is not read. They are read only while the
  part holds fewer cells than the section's share of the `Boundary limit`
  setting, which is the stack's and divided among the sections shown
  (100,000 over 7 sections is 14,285 each). Over it, the stack names the
  sections not outlined and says to zoom in or show fewer sections, which
  `First section` and `Last section` also do. Outlines are drawn over the
  cells of every section, nearer or not, as they lie in the plane the
  cells' balls cross.
- **Transcripts.** `Transcripts` draws the selected genes' transcripts in
  view, as small balls in each gene's colour (the genes are named beside the
  switch), over each section with transcripts to read: Xenium, Atera, a
  MERSCOPE run with `detected_transcripts.csv` and a SpatialData store with a
  points element, which are told from the dataset's files and metadata
  without reading the transcripts (`loadDatasetPlatformAdapter`); the others
  are named with why. They are exact points, as the
  main view's exact mode reads them, for the part of each section in view,
  and only where that is cheap. The Transcripts section's `Exact budget`
  (100,000) is the stack's budget, for the points drawn and for the
  transcripts of every gene in the tiles in view that a read goes through (a
  Xenium tile is read whole), divided among the sections shown. A platform
  whose tiles' counts are not known is held to 5,000 cells in view over the
  stack, as are MERSCOPE and SpatialData, whose transcripts are read whole
  with the first points asked for. Past a budget the stack names the sections and says to zoom in; a
  read that stops at its share of points says so, and without genes selected
  the stack asks for them.

  A transcript's z within its section is not used: it is drawn in the
  section's plane, over the cells of every section. On the Xenium demo, a
  view of 36 × 34 µm (14 cells) read in about 3 s a section, and one of
  650 × 600 µm (2,800 cells, a million transcripts in its tiles) took 20 to
  26 s for two sections, so the budget keeps a read to what a section can
  answer in seconds. SpatialData stores, as the LYNX liver's, have none to
  read, as their points are not read.

- **Depth.** Sections a few micrometres apart across millimetres of tissue
  are flat at their true spacing, so the stack opens stretched along z by a
  power of two, to about a quarter as deep as it is wide. `Depth` shows the
  stretch (×1 is the true spacing) and changes it from ×¼ to ×128.
- **Sections shown.** `First section` and `Last section` hide the sections
  above and below them, to see inside the stack; each slider names the
  section's place and depth, and moving one past the other takes it along.
  The stack and its camera stay where they are.
- **Moving.** Drag to rotate, Shift-drag to pan, scroll to zoom; the
  fit button returns to the first view. The axes at the top right turn with
  the stack to show which way x (red), y (green) and z (blue) increase;
  clicking one turns the stack to look along it (y shows the sections side on,
  as layers), and clicking it again looks from the other side. Hovering a cell names its section and
  the cell and its class, or gives its score. The canvas is a Tab stop, as
  the [3D views](ui-reference/canvas.md#3d-view)' are: Shift with an arrow key
  rotates, arrow keys pan, + and − zoom, X, Y and Z look along an axis, and
  Home returns to the first view.
- **What is read.** Every section of the stack is read, whether the bar shows
  it or not, four at a time. The panel lists the sections still being read,
  and names those it cannot show: images, Visium HD and large plain `.h5ad`
  files have no preview, though the sections of one large table do. With
  `Images`, `Boundaries` or `Transcripts` on, the sections shown read those
  too, and the notes under the stack say what is read, what is not and why.
- **Opening another section.** The bar stays under the stack. Choosing
  another section of the stack keeps it, and so does a section of another
  stacked coordinate system, which then shows its own stack. Any other dataset
  opens in 2D. Clicking a cell in the stack opens its section in 2D instead,
  centred on that cell at the main view's zoom; on the open section it only
  centres the view. `Stack in 3D` brings the stack back as it was left, with
  its camera, `Depth` and sections shown.

## Sections Of One Table

An AnnData table can hold several sections, its rows tagged by an obs
column, such as registered serial sections combined in one `.h5ad` with a
`section` column and each section's depth in `z_um`. Open the table with
`collection=` and the viewer splits it into one dataset per section:

```text
https://cellgeni.github.io/explorer/?collection=https://host/study/aligned.h5ad
https://cellgeni.github.io/explorer/?collection=https://host/study/aligned.h5ad%23obs.sample
```

The first form splits the table by its first obs column named `section`,
`section_id`, `section_name`, `slice`, `slice_id`, `sample`, `sample_id`,
`library_id`, `slide` or `slide_id` (any case), whether it holds labels or
numbers, as anndata stores whole-number IDs, with 2 to 500 values. The second
names the column: `#obs.<column>` after the table's URL, written
`%23obs.<column>` inside the viewer's address. A table without such a column
stops with an error that lists the columns it could be split by: label columns
with 2 to 500 values.
`.h5ad` files, AnnData Zarr stores and AnnData in Icechunk split alike. A
Visium table splits only into its libraries, by the obs column that names each
spot's `uns/spatial` library, whatever it is called (`library_id`, or
`spaceranger_id` when its values are the library names); each section shows
its library's spots on its own tissue image. Naming another column for a
Visium table stops with an error, since spots of several libraries have no one
image to sit on.

With such a column in the open table, the Cells section's `Open N Sections`
link opens the same collection.

- **Datasets.** One per value of the column, named by the value, in the
  column's order: a categorical's categories, numbers from lowest, else as
  first seen. Each is the table's rows with that value, with their cells,
  genes, obs columns, embeddings and gene values for the Plots panel.
- **Registered.** The sections share the table's obsm coordinates, so they
  are one [coordinate system](#registered-coordinates), named after the file,
  and can be shown [side by side](#side-by-side) with one view.
- **Depths.** A section's `z` is the value of a numeric obs column named `z`
  or `z_…` (`z_um`, `z_position`) shared by all its cells, else their third
  obsm `spatial` column when they share one. With a depth for every section
  the bar offers the [3D stack](#3d-stack); otherwise the sections are side
  by side only. Cells whose third `spatial` column varies within a section
  keep it relative to the section's `z`, which the stack adds back, so each
  cell is drawn at the z it has in the table. Opened on its own, such a
  section shows those relative depths.
- **One read.** The table is read once, by its own dataset, and each
  section is a view of its rows: switching sections, their previews and the
  stack read nothing more. The checks on [previews](#previews) of a plain
  `.h5ad` file do not apply to them. EF6 skin's 116 MB `.h5ad` (14
  sections, 201,789 cells, from Sanger's bucket) listed its sections 12 s
  after the link opened, and switching sections took 0.3 s.

Each section has an address of its own, the table's URL and
`#obs.<column>=<value>`, percent-encoded:

```text
https://host/study/aligned.h5ad#obs.section=section_01
```

`dataset=` opens it on its own, named `aligned.h5ad · section_01` in the
top bar. A collection file can list sections this way, to give them its own
names, groups and depths, or to list only some:

```json
{
  "version": 1,
  "datasets": [
    {
      "dataset": "aligned.h5ad#obs.section=section_01",
      "name": "First",
      "coordinateSystem": "ef6",
      "z": 0
    },
    {
      "dataset": "aligned.h5ad#obs.section=section_14",
      "name": "Last",
      "coordinateSystem": "ef6",
      "z": 780
    }
  ]
}
```

## The Address

The address keeps `collection=` next to `dataset=`, so a copied link reopens
the collection with the same dataset and view, a `compare=` for each section
shown side by side, in order, with a `compareLink=` each when any panel is
not linked or unlinked as it opens by default (`1` linked or `0` unlinked,
then its offset or its own view as x, y and zoom), a `compareImage=` each
when any panel shows its image (`1` under its cells, `only` alone) with its
shown channels as `compareChannels=` (`-` for none), a `compareBoundaries=`
each when any panel draws its cell boundaries (`1` for those that do), as
`compareNuclei=` and `compareTranscripts=` are for nucleus boundaries and
transcripts, a `comparePlane=` each when any panel's image shows a plane of
its own (`z,t,p`, zero-based, a part left empty for the image's own: `3,,`
is the fourth z plane), a `compareGroups=` each when any panel colours its
cells by an annotation set of its own (the set's ID, as `groups=` names the
main view's: `analysis:cell-state`; empty for a panel coloured as the main
view is), a `compareTool=` each when any panel's tool is not Pan (`box`,
`lasso`, `measure` or `magic-lens`, as `tool=` names the main view's; empty
for Pan), a `compareRoi=` each when any panel's card has a selection (as
`roi=` writes the main view's, but in the section's own coordinates, so the
selection stays on its cells when a section a transform moves is drawn
beside another dataset; empty for none, and read again when the link
opens), and `sectionView=3d` while the sections are stacked
in 3D, with the stack's camera as `sectionCamera=` once it is moved, its
`Depth` as `sectionDepth=` once it is changed, and the depths of the first
and last section shown as `sectionRange=` while not all are. It keeps the
bar's `Expand collection` grid as `collectionView=grid`, with its `Size` as
`collectionPreviewSize=`, and `Previews` off as `collectionView=names`, so
the bar opens the same way. `collectionOrder=expression` keeps the order by
mean expression, and is left out for the collection's order. Opening a
dataset that is not in the collection, from the dataset menu or `Load
Dataset`, closes the collection; so does the bar's close button.

A collection opened by an [S3 address](./host-your-own-data.md#s3-addresses)
keeps its datasets' S3 addresses in the link, as `dataset=` and `compare=`,
with the collection's `s3Endpoint=`, `s3Region=` and `s3Style=`; so does an
S3 address listed in an HTTPS collection.

A collection link without `dataset=` opens the first dataset. A collection
that cannot be read shows its error in the bar; without a `dataset=` to
open, the start screen opens too.

A collection opened in place gets its `collection=` link as a new history
entry at once, so Back returns to the dataset or start screen before it; a
`dataset=` link that named the collection takes the link's place instead of
adding one. Until its first dataset has opened, the address and Copy Link
are that link alone, since the view and settings of the dataset it replaces
are not the collection's. It starts as its own link would: the bar goes back
to previews in a row, the sections beside and the 3D stack of the collection
before it close, and a dataset still loading is dropped.

## Hosting

A collection needs CORS like a manifest, but not byte-range support. The
viewer reads it with `cache: no-cache`, so edits show on the next load. The
datasets it lists can be on any hosts the viewer can read.

## Editor Support

The schema is deployed with the viewer, at
`schemas/explorer-collection.v1.json` under the viewer's address: for the
hosted viewer,
`https://cellgeni.github.io/explorer/schemas/explorer-collection.v1.json`, as
in the [example](#example); for your own deployment, the same path under the
address the viewer is served from, including any subpath. Set `$schema` to
that URL and editors such as VS Code will complete field names and flag errors
as you type.

The schema catches blank names and paths, unknown fields, an entry listed
twice word for word, options without what they need (such as `z` or
`transform` without `coordinateSystem`), and a `transform` that is not two
rows of three numbers. A collection for a newer `version` is refused for its
version first, as a manifest is. A collection file that does not answer
within 15 s, headers and body together, is reported as such, and one whose
body breaks off as broken off, not as "not JSON". The viewer checks more when
it opens the collection: the same dataset in two spellings (`a` and `./a/`),
sections of one coordinate system with and without `z`, numbers too large to
be finite, such as `1e400`, and a `transform` whose determinant is 0. A
collection the schema passes can still stop the load, with a message naming
the entry.

## Known Limitations

- A panel's selection can be exported but not saved, renamed or listed in
  Annotations, and a panel has no embedding of its own (the open dataset's can be docked beside the
  view). A section a transform moves draws no image in a panel. Sections that are
  not registered are lined up by hand, by moving and zooming only.
- A panel's transcripts are those of Xenium, Atera, a MERSCOPE run with
  `detected_transcripts.csv` and a SpatialData store with a points element,
  read where the panels' share of the exact point limit allows. Its clicked
  cell and Measure line are not kept in the link, as the main view's are
  not; screenshots draw its selection and its finished Measure line, as they
  draw the main view's, but not its clicked cell.
- Panels colour cells by genes, annotation classes or metadata tracks, not
  by transcript count, cell area or Python layers, and the genes' scores
  come from `X`: a panel cannot read an H5AD layer.
- Panels and the 3D stack draw each cell as large as its area, as the main
  view does. A panel does not shrink the points of a crowded dataset at the
  full view, as the main view does.
- The 3D stack draws cells, and images, outlines and transcripts on request:
  the images from a coarse level that fits a shared budget, the outlines and
  transcripts only for the part in view within budgets the sections share,
  and transcripts only for Xenium, Atera, MERSCOPE runs with
  `detected_transcripts.csv` and SpatialData stores with a points element. It
  places sections by depth and
  by an affine [`transform`](#transforms) each (turn, flip, scale, shift),
  not by a warp: that must be done before the coordinates are written. The
  image, outlines and transcripts of a section a `transform` moves are drawn
  through it, with its cells. The layer switches are not in the link.
- A panel beside the open dataset draws the cells of a section a `transform`
  moves, not its image or cell boundaries.
- Class colours are kept while you switch datasets. The address carries only
  the colours you changed from the ones the set's classes open with
  (`classColors`), and a link restores them with the set, its hidden classes
  and whether it is hidden.
- The Plots panel groups by whole datasets, not by a class within each
  dataset (a cell type in every section).
- Previews can be ordered by their mean expression of the selected genes,
  not by an annotation class or a metadata value. A section whose gene read
  does not give how many cells it covered has no mean and is listed after
  those that have one.
- Labels need an image to be placed on, unless they are polygons in
  micrometres or a mask that records its own pixel size (see
  [Labels](#labels)).
