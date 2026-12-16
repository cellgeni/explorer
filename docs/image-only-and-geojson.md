# Image-Only Sources And GeoJSON Shapes

The viewer can load a direct image URL without any spatial transcriptomics
tables. This is useful for inspecting remote image pyramids, drawing or
importing geometric annotations, and checking a cell segmentation against
the image ([Imported Segmentations](#imported-segmentations)). For how images are read and rendered, see
[Image sources](./modalities/image.md).

## Supported Image URLs

Use `Dataset or image URL` with one of these direct URL forms:

- `.ome.tif`, `.ome.tiff`, `.tif`, or `.tiff`
- `.qptiff` or `.qptif` (Akoya PhenoCycler, PhenoImager, and Vectra), see
  below
- `.svs` (Aperio and Leica brightfield slides, usually H&E), see below
- `.ome.zarr`, `.zarr`, `zarr.json`, or `.zattrs`
- `.ndpi` (Hamamatsu NanoZoomer brightfield slides), see below
- `.nd2` (Nikon NIS-Elements), see below
- `.czi` (Zeiss ZEN), see below
- `.lif` (Leica LAS X and LAS AF), see below
- `.xml` (a BigDataViewer or BigStitcher dataset, with its HDF5 file, N5
  folder or OME-Zarr images), or that HDF5 file's `.h5`, see below
- `.png`, `.jpg`, `.jpeg` or `.jfif`, see below
- A folder URL whose `zarr.json` or `.zattrs` holds OME multiscales metadata

A Zenodo file URL, which ends in `/content` after the file name
(`https://zenodo.org/api/records/<id>/files/<name>/content`), opens as the
file it names: a TIFF, QPTIFF, SVS, NDPI, ND2, CZI, LIF, BigDataViewer XML,
PNG or JPEG.

A TIFF, NDPI, PNG or JPEG at an address whose name does not say so
(`.../files/slide`, or a download link) opens too, once no other dataset
layout matches: the viewer then reads the file's first bytes, never the whole
file, and needs the host to answer `Range` requests. An address ending in `/` is taken for a folder.

A Zarr root whose attributes contain `spatialdata_attrs` loads as
[SpatialData](./modalities/spatialdata.md) instead of as an image.

TIFF requirements:

- Tiled or stripped. A stripped image is read in bands of whole rows, so
  tiled images load faster, and compressed strips that decode to more than
  256 MiB each are refused.
- Pyramid levels stored as `SubIFDs` of the base image, or, without
  OME-XML, as a [page pyramid](./modalities/image/tiff.md#page-pyramids): later
  top-level IFDs tiled with the first one's tile size, each smaller, as SVS
  stores them. Other top-level IFDs are not taken as levels; without a
  pyramid, only full resolution is shown.
- 8- or 16-bit samples with 1, 3, or 4 samples per pixel.
- Pixel size from OME-XML `PhysicalSizeX`. Without it the viewer assumes 1 µm
  per pixel and shows a notice.
- Z-stacks open at the middle z plane; `Z plane` in the Image section shows
  another.
  The OME-XML must locate each plane (`TiffData`, or none for planes stored in
  IFD order), and each plane needs its own `SubIFDs` pyramid. Only the first
  time point of an OME-TIFF is shown.

NDPI slides are also read as they come from the scanner: each pyramid level
is one large JPEG, which the viewer reads in bands of rows and decodes in
blocks, using the restart offsets the scanner writes. The pixel size comes
from the TIFF resolution tags, and a slide whose smallest level is still
large gets an extra level an eighth its size for the whole-slide view. An
NDPI saved under a `.tif` name, or one with no suffix, is recognized from its
NDPI tags. Files over 4 GB open too, read with the 64-bit offsets the
scanner writes. The Image section's `Slide image` switches between the slide and its macro image
(a photograph of the whole glass slide, opened on its own with its own
scale). A slide scanned at several focal planes opens on the one at the
slide's centre, and `Z plane` shows the others, each labelled with its Z
offset. See [NDPI](./modalities/image/tiff.md#ndpi).

ND2 files from NIS-Elements (format versions 2 and 3) open as they were
saved, with their channel names, colours, and pixel size, and with
`Time point` and `Z plane` controls for time-lapses and z-stacks. A file of
several stage positions shows one at a time: `Position` in the Image section
lists them, by the names the file gives where it gives them, and the share
link keeps the one shown. `#p=N` at the end of the URL opens on another,
counted from 0 (`#t=N` and `#z=N` open on a time point or plane the same
way). Frames are read in bands of whole rows, with no pyramid, so a large
stitched image is read whole to show it whole. Frames saved with lossless
compression are read and inflated whole, up to 128 MB a frame. Frames saved
with lossy compression, larger compressed frames, 32-bit images, and the
original JPEG 2000 ND2 files are not read; convert them to OME-TIFF, for
example with `bfconvert`.
See [ND2](./modalities/image/nd2.md).

CZI files from ZEN open as they were saved: a confocal stack, a tile scan
that ZEN has stitched, or a mosaic, such as an Axioscan slide scan, whose
tiles are drawn where the file places them, zoomed out from the reduced
copies ZEN saved with it. They open with their channel names and dyes,
colours and display ranges, pixel size and z spacing, and `Z plane`,
`Time point` and `Scene` controls; `#c=N`, `#z=N`, `#t=N` and `#p=N` (the
scene) at the end of the URL open on another, counted from 0. An image of
one frame with no reduced
copies is read in bands of whole rows, so a large one is read whole to show
it whole. Uncompressed files, and JPEG, JPEG XR, LZW and Zstandard ones, are
read. A z-stack has a 3D view, which reads every plane whole and averages it
down to fit, so a large stack takes as long as its whole file to download; a
mosaic has none. 32-bit and floating-point pixels and multi-file CZIs are
not read; convert them to OME-Zarr, for example with `bioformats2raw`.
See [CZI](./modalities/image/czi.md).

LIF files from LAS X and LAS AF open as they were saved. A LIF is a project
of many images: `Image` in the Image section lists them by their place in
the project (`TileScan 1/Merged`), and each opens as a dataset of its own;
the share link keeps the one shown as `#image=N` at the end of the image's
URL (counted from 0), and the URL without it opens the first image the
viewer can show. Images open with their channel colours (the lookup table
LAS X shows them with), dye names where the file gives them, pixel size and
z spacing, and `Z plane` and `Time point` controls; `#c=N`, `#z=N` and
`#t=N` open on another channel, plane or time point. A colour camera's
image is one RGB channel. A tile scan opens stitched, each tile where the
stage positions the file records put it, a later tile over an earlier one;
`#p=N` opens one tile, with `Tile` to step through them. Images are read in
bands of whole rows; the file has no pyramid, so the viewer makes reduced
levels from the rows it reads, and a large image is read whole to show it
whole; a z-stack has a 3D view, as for CZI. Images of floating-point or 32-bit samples (FLIM
results), line scans, and LAS X's folder formats (LOF, XLIF, XLEF) are not
read; the file still opens on its other images, with a notice naming the
ones it leaves out.
See [LIF](./modalities/image/lif.md).

BigDataViewer datasets, as BigStitcher, Fiji's BigDataViewer, MaMuT and
ELEPHANT save them, open from their `.xml`, which names the HDF5 file (or
one file per time point, for a partitioned dataset), the N5 folder or the
OME-Zarr images on the same host.
Channels open with their names, z-stacks on the middle plane, time-lapses
with `Time point`, and the voxel size sets the scale; channels take the
colours and display ranges BigDataViewer saved in `<name>.settings.xml`
beside the XML, when it is there. Tiles whose registrations only shift them
(BigStitcher's) open as one image, each tile where its registration puts it,
a later tile over an earlier one. A dataset of several angles or
illuminations, or of tiles that are not placed, shows one at a time:
`Tile`, `Angle`, `Illumination`, or `View` where more than one varies, lists
them, `#p=N` on the URL opens another, and the share link keeps it. Setups of
different sizes, such as an electron microscopy volume beside light
microscopy channels, are separate images: `Image` in the Image section
switches between them, and `#image=N` opens one. HDF5, N5 and BigStitcher's
OME-Zarr (`bdv.multimg.zarr`) datasets are read, not MoBIE's `bdv.ome.zarr`
ones, and an N5 or OME-Zarr dataset's tiles show one at a time; Luxendo `.lux.h5` files are not BigDataViewer datasets and are
not read. The `.h5` itself opens too:
through the `.xml` of the same name beside it, or, without one, from the
file alone, with each setup as a channel and the scale in pixels (Data
access notes says so). Other `.h5` files, such as a 10x feature-barcode
matrix, are not images and are not opened this way.
See [BigDataViewer](./modalities/image/bigdataviewer.md).

PNG and JPEG files open as they were saved: a microscope's export, a
photograph of a slide, Space Ranger's `tissue_hires_image.png`. Neither
format can be read in parts, so the file is read whole (the host needs no
`Range` support), decoded in the background, and kept in memory with halved
copies for viewing it zoomed out. A PNG keeps 16-bit samples, which a
browser's own decoder would reduce to 8 bits. A grey image is one channel,
`Grey`, with its own contrast controls; a colour image is one `RGB` channel
drawn in its own colours, and transparent parts of a PNG with alpha stay
transparent. A JPEG is turned the way its Exif orientation says, as browsers
show it. The scale bar always assumes 1 µm per pixel: the resolution these
files record (72 or 300 dpi, most often) is a print setting, not a pixel
size, and Data access notes names the one the file gives. A PNG that
decodes to more than 256 MiB (about 9,400 pixels square in colour, or
16,384 in 8-bit grey) is refused once its header has arrived. A JPEG that
large is shown at an eighth of its size, each pixel the mean of an 8 × 8
block, with a note saying so; a progressive one is refused. To see either
at full resolution, convert it to a pyramidal OME-TIFF (for example with
`vips tiffsave --tile --pyramid`).
A PNG or JPEG can also be a custom image layer, or the image under an
AnnData dataset's cells in a manifest or collection.
See [PNG and JPEG](./modalities/image/png-jpeg.md).

QPTIFF files are read as they come from the scanner: the pyramid levels stored
as top-level IFDs are used, each channel is named by its biomarker and drawn in
its scanner colour, and the pixel size comes from the TIFF resolution tags.
A QPTIFF saved under a `.tif` name is recognized from its image description.
See [QPTIFF](./modalities/image/tiff.md#qptiff).

SVS slides are also read as they come from the scanner, JPEG or JPEG 2000:
every tiled IFD is a pyramid level, the slide is shown in its own colours,
and the pixel size comes from `MPP` in the image description. An SVS saved
under a `.tif` name is recognized from its `Aperio` image description. The
info drawer (ⓘ) shows the slide's label, macro (the whole glass slide), and
thumbnail, each with a link that opens it on its own, and the minimap draws
the thumbnail. An Aperio fluorescence channel file is named by its dye and
drawn in its display colour; open the other channel files of the scan as
custom layers. See [SVS](./modalities/image/tiff.md#svs).

An image with more than six channels, such as a multiplexed QPTIFF, opens with
the first six channels on; turn others on in the Image section. Each is
auto-contrasted the first time it is turned on.

OME-Zarr sources must expose OME multiscales metadata with `x` and `y` axes.
An image without a `c` axis is one grayscale channel. A z-stack, with or
without a channel axis, opens on the plane its OMERO rendering settings name
(`omero.rdefs.defaultZ`), or the middle plane, and `Z plane` shows another;
the depth is shown when the `z` axis declares a length unit. `View` › `3D`
shows the whole z-stack in 3D at a resolution the GPU can hold. Each channel and
plane opens as a `#c=N&z=M` loader. An image with a `t` axis opens at
`omero.rdefs.defaultT`, or the first time point, and `Time point` shows
another at the same z plane; `Play time points` steps through them.

## Platform Behavior

Image-only sources expose image channels, image opacity, custom image layers,
distance measurement, hover coordinates, ROI drawing, GeoJSON shape
annotations, and an imported segmentation drawn as outlines.

The app hides transcriptomics workflows because image-only sources have no cell
IDs, bins, molecules, or expression matrix:

- The Cells section (genes, clusters, embedding)
- The Transcripts section
- The Magic Lens tool
- Cell and Bin cards
- Cell-id annotation loading
- ROI cell, transcript, and gene export

## GeoJSON Shape Import

Open the layer panel's Annotations section and use `Import GeoJSON`. The
importer accepts a GeoJSON `FeatureCollection`, a `Feature`, a bare array of
features (as QuPath exports objects without `FEATURE_COLLECTION`), or a bare
geometry. Each Polygon or MultiPolygon feature, and the polygons of a
GeometryCollection, becomes a geometric annotation with label, color,
visibility, and remove controls; holes are kept.

Other features are skipped: points, lines, features with `null` geometry, and
QuPath detections, cells, tiles and TMA cores (open detections and cells in
the [Segmentation section](#imported-segmentations) to draw them as
outlines). A message under the buttons says how many of each were skipped,
or, when an import adds no shapes, why (for example "region.geojson has no
Polygon or MultiPolygon shapes. Skipped 2 points." or that the file is not
valid JSON). A polygon ring with fewer than three distinct points rejects the
whole file. The next import, or loading another dataset, clears the message.

The importer reads these optional properties:

- `label`, `name`, or `title` for the shape label, then the class name
  (default `Shape N`).
- `color`, `stroke`, or `fill` as a `#rrggbb` hex value, or `color` as
  QuPath writes it (`[r, g, b]` or a packed RGB integer), for the initial
  color. Without one, the class colour, then the palette.
- `classification`, QuPath's class: `{ "name": "Tumor", "color": [200, 0, 0] }`,
  a derived class `{ "names": ["Tumor", "Positive"], "color": … }`, QuPath
  0.2's `{ "name": …, "colorRGB": … }`, or a string such as
  `"Tumor: Positive"`. The shape list shows it beside the geometry.
- `objectType`: QuPath's `annotation` is imported (as is a feature without
  one); `detection`, `cell`, `tile` and `tmaCore` are skipped. QuPath 0.2's
  type names in the feature `id` (`PathDetectionObject`, …) are read too.
- `coordinate_unit` or `coordinateUnit` set to `pixel`, `pixels`, `px`,
  `micrometer`, `micrometers`, or `um` (case-insensitive).
- `visible`: `false` imports the shape hidden, as its visibility control
  would leave it. Export writes it for every shape, so a hidden shape stays
  hidden when the file is imported again.

The feature's `id`, such as QuPath's UUID, or else an `id` property, is kept
as the shape's identity; a shape without one, or drawn in the viewer, gets a
new UUID. Other properties, such as QuPath's `measurements`, `metadata` and
`isLocked`, are kept and written back on export. QuPath's `plane` and
`isEllipse` geometry members are not kept, so a shape on another z plane
shows on every plane.

### Shape Coordinates

`Shape coordinates`, shown when the dataset has an image, chooses the units of
imported features without `coordinate_unit`, and of exported shapes:

- `Image pixels`: the image's full-resolution pixels, from its top-left
  corner, as QuPath writes and reads them. They are placed as the image is:
  by its pixel size, its origin (a MERSCOPE mosaic's stage position, say), and
  any flip or axis swap a SpatialData image has.
- `Micrometres`: the viewer's own coordinates.

It starts on Image pixels for image-only sources and on Micrometres
otherwise. Without an image, coordinates are micrometres. To exchange
annotations of a Xenium or other slide with QuPath, choose Image pixels and
open the image the viewer shows in QuPath, so both use its pixels.

## Imported Segmentations

The layer panel's Segmentation section imports a cell segmentation onto the
image and draws it as outlines, such as Cellpose masks over an NDPI slide.
Enter its URL and `Load`, `Open File` for a local file, or `Open Folder`
for an OME-Zarr label image on disk. On their own the outlines have no
table: ROI, the Cell card and Cell Query do not count them until
`Measure Cells` makes them the image's cells (see
[Cells From A Segmentation](#cells-from-a-segmentation)). A GeoJSON's
classes colour its outlines (see [Drawing](#drawing)). One
segmentation is open at a time, and opening another dataset drops it.
To outline an AnnData table's cells with the same files, so that each
outline is one of its cells, name them as the table's
[`labels`](./dataset-collections.md#labels) in a collection or H5AD manifest.

- Label TIFF
  - Names: `.tif`, `.tiff`, `.ome.tif`
  - What is read: An integer mask, 0 background, one label per cell: 8-, 16- or
    32-bit, unsigned (Cellpose's `_cp_masks.tif`, which is 32-bit over 65,535
    cells) or signed, or 32-bit float holding whole numbers. Tiled or stripped;
    uncompressed, LZW or Deflate, with or without a predictor. Pyramid levels as
    `SubIFDs`, as for images
- Label OME-Zarr
  - Names: `.zarr`, `zarr.json`, `.zattrs`
  - What is read: An OME-Zarr label image, including a `bioformats2raw` store,
    read as an [AnnData `labels`](./dataset-collections.md#labels) image is.
    From a URL, or a folder picked with `Open Folder` (the label image's own
    folder, holding its `.zattrs` or `zarr.json`). With `z` or `t` axes it
    follows the image's z plane and time point
- Label NumPy
  - Names: `.npy`, `.npz`
  - What is read: A `.npy` array of two dimensions (y, x), or three (z, y,
    x), after axes of length one are dropped: unsigned or signed integers of
    8 to 64 bits, bools (one label) or floats, either byte order, in C order
    or (2D only) Fortran order. Cellpose's `_seg.npy`, a pickled dict, gives
    its `masks`. An `.npz` gives its only integer or bool array of two or
    three dimensions; with more than one, add `#array=<name>` to the URL
    (`masks.npz#array=cells`), which also picks another array of a pickled
    dict. A picked `.npz` must hold one such array. A z-stack follows the
    image's z plane as an OME-Zarr mask does
- GeoJSON
  - Names: `.geojson`, `.json`, gzipped too
  - What is read: A FeatureCollection, or a bare array of features as QuPath
    exports them, read as it downloads, one feature at a time. Polygon and
    MultiPolygon features; others are skipped. Other JSON, such as
    newline-delimited features, is refused once its first object closes
- WKT
  - Names: `.wkt`, `.csv`, `.tsv`, `.txt`, gzipped too
  - What is read: One WKT `POLYGON` or `MULTIPOLYGON` a line, or a comma, tab or
    semicolon table: the geometry column is named (`geometry`, `wkt`, `polygon`,
    `boundary`, `outline`, …) or is the first whose values are WKT. WKT left
    unquoted in a CSV is read too. 2D to 4D, and EWKT `SRID=n;`
- Parquet
  - Names: `.parquet`, `.geoparquet`, `.pq`
  - What is read: GeoParquet WKB (its `primary_column`), a `geometry` or `wkt`
    column of WKB or WKT, or one row per vertex (`cell_id` with `vertex_x` and
    `vertex_y`, or `x` and `y`) as Xenium's `cell_boundaries.parquet`, a cell's
    rows together

Choose `Format` when the name has no such extension, as for a signed
download link. Only outer rings are kept: holes are dropped, and a
MultiPolygon keeps its largest polygon.

Each outline's ID, shown on hover with its vertices and area, is a mask's
label value, or for polygons the first of these that the file has:

- GeoJSON: the `cell_id`, `cellId`, `label`, `label_id` or `id` property,
  then the feature's own `id` (QuPath's UUID), then `object_id`, `objectId`
  or `name`.
- Tables and Parquet: a named pandas index column, or a column named
  `cell_id`, `cell`, `label_id`, `label`, `entityid`, `id`, `object_id`,
  `instance_id`, `name` or `barcode` (any case), in that order, else an
  unnamed pandas index (`__index_level_0__`, the row labels of a filtered
  frame). A CSV's unnamed first column is pandas' index. A header cell named
  `polygon` or `geometry` is a header, not a value.
- Otherwise the row or feature number, from 0.

### Placement

- **Label masks** cover the image. A mask on the image's own pixel grid
  lines up pixel for pixel; a smaller one, such as Cellpose run on a
  downsampled image, is stretched to fit. The section says so when the mask
  is not the image's shape. An OME-Zarr or NumPy mask's z planes cover the
  image's z-stack the same way: with as many planes they match one for one, and
  with more or fewer each image plane shows the mask plane at its middle.
- **Polygons** are in full-resolution image pixels by default, as Cellpose,
  QuPath and StarDist write them, and placed by the image's pixel size: its
  width for x and its height for y, which differ for some OME-Zarr images.
  Choose `Coordinates` › `Micrometres` for micrometre files such as
  Xenium's. The section warns when the outlines reach beyond the image, or
  cover only its top-left part, which usually means the other units.

### Drawing

Outlines are read for the view, as cell boundaries are, and drawn only while
the view holds fewer than the Boundary limit (Settings; 100,000 by default).
Otherwise the section says to zoom in, and how many outlines are in view.

- **Polygons** are read once, in a worker, into columns (a million 12-vertex
  polygons take about 250 MB of browser memory). Each view selects those whose
  bounds meet it, so the count in view is exact.
- **Masks** are traced for the view in the tile decode workers, from the
  finest pyramid level whose pixels in view fit 16 million, and never from a
  level more than 4 times coarser than the mask, where cells are a few pixels.
  Until a level fits, the section says `Zoom in to trace the mask's
outlines`. How many cells a view holds is known only once it is traced;
  after the first trace, the density traced estimates it, and a trace with
  more labels than the limit draws none.

The outline colour and opacity are the section's own. A GeoJSON feature's
QuPath `classification` (`{ "name": "Tumor", "color": [200, 0, 0] }`, a
derived class's `names`, QuPath 0.2's `colorRGB`, or a bare name) draws its
outline in the class's colour, or a palette colour for a class without one;
the section lists the classes with their colours and outline counts, and
hovering an outline names its class. Outlines without a class keep the
outline colour. A link keeps the segmentation's URL (`segmentation=`), not
a picked file or folder. A
[dataset manifest](./dataset-manifest.md#h5ad-spatialdata-and-image) can
name one for an image with `files.segmentation`.

On a synthetic 6,000 × 6,000 pixel slide with 81,900 cells, served locally,
every format opened in 2–3 s and a view of 2,576 cells drew in under a
second. A million polygons opened in 2.3 s as GeoParquet (142 MB) and 3.3 s as
WKT CSV (226 MB) (headless Chromium with the GPU). The same kind of slide
with 81,796 cells as a 32-bit `.npy` (144 MB), a compressed `.npz` (2.4 MB)
and a stripped Deflate TIFF, served with 100 ms of latency, each drew the
same 3,564 outlines in about 1.7 s; the `.npy` read 40 MB of whole rows for
the view, the others 1–3 MB, and a pan drew in 0.5 s for each. On
2026-12-11 the same kind of `.npy` (144 MB) drew all 81,796 outlines of the
whole slide from its level 2 times smaller, about 1.4 s after the dataset
opened, reading the whole mask in 21 requests.

### Masks For Whole Slides

Cellpose writes `_cp_masks.tif` in compressed strips of whole rows, without a
pyramid. It opens, but every view decodes whole rows across the slide. Views
of up to 16 million mask pixels (about 4,000 pixels square) are traced from
the mask itself; a mask of up to 256 MiB decoded (8,192 pixels square at
32 bits) also gets levels 2 and 4 times smaller, taking every other or
fourth label of every other or fourth row, so a view of all of it is
traced, reading all of it (a 6,000-pixel mask of 81,796 cells, 4.1 MB, in
about 1.6 s with 100 ms of latency). A larger mask, or a single-level one
in compressed tiles, is traced only in views of up to 16 million pixels.
For a whole slide, save the mask tiled with a pyramid, downsampling by
taking every other pixel so labels stay whole:

```python
import tifffile

mask = tifffile.imread('slide_cp_masks.tif')
with tifffile.TiffWriter('slide_masks.ome.tif', bigtiff=True) as tif:
    options = dict(tile=(512, 512), compression='zlib')
    tif.write(mask, subifds=4, metadata={'axes': 'YX'}, **options)
    level = mask
    for _ in range(4):
        level = level[::2, ::2]
        tif.write(level, subfiletype=1, **options)
```

A NumPy mask reads no better: a `.npy` is uncompressed rows, read in bands
of whole rows (512-pixel tiles are cut from them, as from TIFF strips), and
an `.npz` saved with `np.savez_compressed` is inflated whole into memory (up
to 1 GiB). A mask of more than 16 million pixels whose plane takes at most
256 MiB (8,192 pixels square at 32 bits) gets levels 2 and 4 times smaller,
taking every other or fourth label of every other or fourth row, as the
tiled TIFF above does, so a view of all of it is traced; they are cut from
the same whole rows, so such a view reads the whole mask. Save a larger
NumPy mask as the tiled TIFF above
(`mask = numpy.load('slide_seg.npy', allow_pickle=True).item()['masks']` for
Cellpose's).

The host must allow CORS, and Range requests for TIFF, OME-Zarr, NumPy and
Parquet, which are read in parts; GeoJSON and WKT are read whole as they
arrive.

### Cells From A Segmentation

`Measure Cells`, under the outlines in the Segmentation section, makes the
segmentation the image's cells, with every fluorescence channel measured
under each (plan 34). The image reopens as "Image with cells", an AnnData
table held in the browser: the channels are its genes, so the Cells
section colours cells by a channel or a class, and Plots, Cell Query, ROI,
the Selection and Cell cards, Save As Class, exports, the Magic Lens and
the Python terminal work on them as on any table. `Image Only` goes back to
the image and its outlines.

- **Cells.** Each polygon is a cell, named by its ID (made unique with
  `-2`, `-3`, … where a file repeats one), placed at its area-weighted
  centroid; one whose centroid is off the image is left out. Each label of
  a mask is a cell named by its label value, placed at the centroid of its
  pixels. A cell's `area` (µm²) is in obs.
- **Classes.** A GeoJSON's QuPath classes are the class set `class`, and a
  table's text columns with at most 1,000 values (such as a GeoParquet's
  `cell_type`) are sets of their own. A mask's cells have none.
- **Means.** A channel's value for a cell is the mean of the pixels whose
  centres lie inside its outline, at one pyramid level, in the image's
  units (0–65,535 for 16-bit); a pixel inside two outlines counts for the
  first in the file, and a cell holding no pixel centre takes the pixel
  under its centroid. A mask is read once, whole, chunk by chunk in the
  decode workers: each pixel of the level takes the label under its centre
  (the mask stretched over the image as it is drawn), and the channels are
  then summed by label. A label with no pixel at the level is not a cell.
  RGB channels are not measured; an image without channel metadata, such
  as a plain grayscale TIFF, gives cells with places, areas and classes
  only.
- **Level.** `Resolution` lists each level with its pixel size and what
  measuring every channel there reads. It starts at the coarsest level at
  which the median cell holds 25 pixels; for a mask, the median of the
  whole labels in a few traced windows. Measuring asks first above 4 GiB
  and refuses above 32 GiB; a mask's level is also refused when its cell
  raster (two bytes a pixel of the level) would take over 1 GiB.
- **Kept.** Each measured channel is kept in this browser (IndexedDB, up
  to 512 MiB, the least recently used dropped first) under the image's and
  the segmentation's URLs and file versions (size and ETag or
  Last-Modified), the level and the cell count, so opening the same cells
  again reads no tiles. Settings › `Clear Saved Data` deletes them. A
  signed URL's, a picked folder's and a host's without a file version are
  not kept.
- **Link.** The link gains `cells=<level>` beside `segmentation=`; it
  opens the cells view, measuring without asking up to 4 GiB. A picked
  file cannot be linked.

Checked against Python references on the synthetic 24-plex slide of
S-BIAD3559 (4,096 × 4,096 pixels, 10,000 cells, served locally): the
GeoParquet outlines and a label TIFF rasterised from them both gave all
240,000 means equal to the reference's to float32, at levels 0 and 1. Every
channel took 3.7–4.9 s and read 441 MB at level 0, and 1.0–1.7 s and
110 MB at level 1; opening the same cells again took 0.7 s.

### Segment Region

The Segmentation section's `Segment Region` group (plans 45 and 46) runs
Cellpose-SAM, Cellpose 4's model, or StarDist's `2D_versatile_fluo`, for
nuclei in fluorescence, in the browser on a region of the image:
the view or a drawn shape, at a pyramid level, up to 4,096 × 4,096 pixels.
It is for finding settings; the whole image is segmented elsewhere, with the
script it exports. The controls are listed in
[Layer panel › Segmentation](./ui-reference/layer-panel.md#segmentation).

- **The model.** `cellpose-js` runs the FP16 ONNX export of Cellpose-SAM on
  ONNX Runtime Web's WebGPU backend, in a worker of its own. The weights
  (617 MB) come from their authors' Hugging Face repository at a pinned
  revision, are checked against their SHA-256 and kept in the browser's
  IndexedDB after the first run; `Remove Model` and Clear Saved Data delete
  them. A browser without WebGPU, a graphics adapter for it, or
  `Float16Array` is told why and cannot run it.
- **StarDist.** The `Model` choice also offers StarDist, run on ONNX
  Runtime Web's WebAssembly backend in a worker of its own, so in every
  browser. Its weights (6 MB) are Neurodesk's ONNX conversion of the
  authors' `2D_versatile_fluo` on Hugging Face (`neurodeskorg/webapps`), at
  a pinned revision and checked against their SHA-256, kept in IndexedDB
  after the first run (plan 46, D2). It takes one input, normalised by the
  1st and 99.8th percentiles. The region is padded and cut into CSBDeep's
  tiles, one per 1,024 pixels each way, and the worker keeps the nuclei
  the network finds above a probability of 0.1, so `Probability threshold`
  and `Overlap threshold` rerun only StarDist's non-maximum suppression and
  drawing. The post-processing is Neurodesk's port of StarDist 0.9.1's,
  in TypeScript (BSD-3, `src/segmentation/stardist.LICENSE`). On the
  reference crops it gives Python StarDist 0.9.1's nuclei, with the same
  outlines to a few pixels; nuclei of nearly equal probability can be
  numbered in another order (plan 46, Validation).
- **Inputs.** Up to three inputs, each one channel or several merged by
  maximum or sum after each is normalised; an RGB image offers its red,
  green and blue. Each channel is normalised by its 1st and 99th
  percentiles over the whole image, from up to 64 tiles of the coarsest
  level, as fixed values, so a region is normalised as the whole image
  will be. The values can be edited.
- **The run.** The region's tiles are read and decoded as the viewer's are,
  and the app's segmentation worker builds the inputs. The network's output
  is kept, so the thresholds (flow, cell probability, minimum size,
  iterations) recompute the masks without the network. Cellpose 4's mask
  steps (dynamics, the flow check, hole filling and the minimum size) give
  Python's masks from the same output, pixel for pixel.
- **Fidelity.** On the reference crops the preview finds the cells Python
  Cellpose 4.2.1.1 finds with the same inputs and settings, as closely as
  Python's own bfloat16 and float32 runs agree (plan 45, Validation). Two
  fixes make that so: the export's first neck convolution is scaled by 1/8
  once loaded, as its LayerNorm otherwise overflows float16 on WebGPU, and
  the image is padded before tiling as Cellpose pads it.
- **Results.** The preview is its own outline layer, beside an imported
  segmentation; only cells whose centre lies inside a drawn shape are kept.
  `Use as Segmentation` loads it as the image's segmentation (GeoJSON in
  image pixels), so `Measure Cells` measures it. `Download Mask` saves the
  label mask at the level as `.npy`.
- **Export.** The script reads the image at the same level and plane with
  `tifffile` (TIFF formats, at its address through `fsspec` or from a local
  copy) or `zarr` (OME-Zarr, the first series of a `bioformats2raw` store);
  for other formats the read is left to fill in. The address it reads has no
  fragment (a manifest's `#t=39`): the plane is written out instead. It
  builds the same inputs with the fixed
  normalisation and calls Cellpose 4 with `pretrained_model="cpsam"` (4.2's
  default is its successor) and `normalize=False`; StarDist's calls
  `StarDist2D.from_pretrained("2D_versatile_fluo")`'s `predict_instances`
  with the thresholds and `n_tiles` cut by the same rule as the preview's.
  `scripts/cellpose-fidelity/compare.py` and
  `scripts/stardist-fidelity/compare.py` compare a preview's mask with
  Python's from its settings.
- **Xenium and Atera.** The group also runs on a Xenium or Atera run's
  image, in a Segmentation section of its own, and matches the preview with
  the run's cells or nuclei; see
  [Layer panel › On A Xenium Or Atera Run](./ui-reference/layer-panel.md#on-a-xenium-or-atera-run).
- **Links and manifests.** The link keeps the model, inputs, level,
  normalisation, diameter and thresholds (`segment=`, see
  [Shareable URL](./ui-reference/shareable-url.md)), and a dataset manifest's
  or collection's `defaults.segment` sets them, channels by name or ID
  ([Dataset manifest](./dataset-manifest.md#defaults)). They fill the group
  as the image opens; a link never downloads the weights or runs the model.

## ROI And Export

On image-only sources, pick the Box selection (`R`) or Lasso selection (`L`)
tool. A New shape card opens: optionally set `Shape name`, and draw on the
image. Completing the drawing saves the geometry as a GeoJSON shape in the
Annotations section instead of querying cells or genes.

Use `Export GeoJSON` in the Annotations section to download all loaded
geometric annotations, with any saved selections first, as
`{dataset}-geometric-annotations.geojson` (`sample-geometric-annotations.geojson`
for `sample.ome.tif`), in the units
`Shape coordinates` names, with `coordinate_unit` set so the file imports
back the same way. Each feature is written as QuPath reads an annotation: the
shape's UUID as the feature `id`, `objectType: "annotation"`, the label as
`name`, its class as `classification` (always with a colour, which QuPath
requires), and its colour as `color` `[r, g, b]` unless it is the class
colour. Exported in Image pixels, the file opens in QuPath over the same
image.

## Shapes In The Share Link

`Share` and the address bar keep the shapes of the Annotations section, drawn
or imported, in the link's `shapes` value (see
[Shareable URL](./ui-reference/shareable-url.md)), so the link opens with them.
A shape keeps what `Export GeoJSON` writes: its object ID, name, class,
colour, visibility, its geometry (holes and MultiPolygons included) and the
other properties it was imported with, such as QuPath's measurements. A
shape opened from a link exports as the shape it came from.

- **Coordinates** are the viewer's micrometres, whatever `Shape coordinates`
  says, rounded to the nearest nanometre: under 1/100 of the finest pixel
  size the docs measure (0.0645 µm), and half a screen pixel at the greatest
  zoom.
- **Encoding** is compact JSON, each vertex written as its offset from the
  one before, deflated (`deflate-raw`) and written as base64url, so the
  value is made and read with the browser's `CompressionStream` and
  `DecompressionStream`, with no new library. It comes last in the link.
- **Size**: the value holds up to 16,384 characters, which a link can carry
  through chat and email. That is about 200 boxes, or 25 lasso outlines of
  100 vertices each. Above it the link leaves out every shape, none of them
  silently: the shapes panel says "N shapes are too large for the link;
  export them as GeoJSON", and `Share` says so after "Link copied". A
  browser that cannot compress says that it cannot, in the same places.
- **Opening**: the shapes are added once the dataset the link names is ready,
  as they were drawn in its frame (a SpatialData coordinate system or Visium
  library the link names), and the link keeps them as it was opened until
  then. Another dataset opening drops them. A value that is not shapes, such
  as a link cut short, adds none and says so under `Import GeoJSON`; a shape
  in it that cannot be read is left out and counted there.

To share shapes a link cannot hold, export them with `Export GeoJSON` and
send the file; the other side opens it with `Import GeoJSON`.
