# Image Sources (Image-Only Modality And Image Pipeline)

This page covers two things:

- The **image-only** modality: a direct OME-TIFF, TIFF, QPTIFF, SVS, NDPI,
  ND2, CZI, LIF, BigDataViewer (XML and HDF5), PNG, JPEG, or OME-Zarr URL
  loaded without any omics tables.
- The shared **image pyramid pipeline** used by every platform for morphology
  images (Xenium), SpatialData images, and custom image layers.

For usage of image-only sources and GeoJSON shapes see
[Image-only and GeoJSON](../image-only-and-geojson.md).

## Detection

`detectSpatialDataset` (`src/datasets/datasetFactory.ts`) recognizes images by
URL shape before any Xenium probe:

- Path ends in `.zarr`, `.ome.zarr`, `/zarr.json`, or `/.zattrs`, or names a
  group inside a `.zarr` store (`isOmeZarrImageUrl`)
  - Check: `HEAD` on the root's `zarr.json` and/or `.zattrs`
  - Result: SpatialData if the root has `spatialdata_attrs`, else image
    (`imageKind: 'ome-zarr'`)
- Ends in `.tif`, `.tiff`, `.ome.tif`, `.ome.tiff`, `.qptiff`, `.qptif`, `.svs`,
  or `.ndpi`, or one of these and `/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'tiff'`, `'qptiff'`, `'svs'`, or `'ndpi'`)
- Ends in `.nd2`, or `.nd2/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'nd2'`), read by the [ND2](#nd2) reader
- Ends in `.czi`, or `.czi/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'czi'`), read by the [CZI](#czi) reader
- Ends in `.lif`, or `.lif/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'lif'`), read by the [LIF](#lif) reader
- Ends in `.png`, `.jpg`, `.jpeg` or `.jfif`, or one of these and `/content`
  (Zenodo) (query/hash allowed); not `.png.gz`, which the Visium readers read
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'png'` or `'jpeg'`), read by the
    [PNG and JPEG](#png-and-jpeg) reader
- Ends in `.xml`, or `.xml/content` (Zenodo), but not `.ome.xml` (query/hash
  allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'bdv'`), read by the
    [BigDataViewer](#bigdataviewer) reader
- Ends in `.h5`, or `.h5/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL, then a `GET` of `<name>.xml` beside it and,
    without one, the HDF5 file's root group
  - Result: Image (`imageKind: 'bdv'`) when the XML names the file or the root
    holds `s00` and `t00000` groups; any other `.h5` (a 10x feature-barcode
    matrix) is probed as a folder, as other addresses are
- Any other folder URL
  - Check: After the `experiment.xenium` probe fails, `HEAD` on `zarr.json` /
    `.zattrs`
  - Result: SpatialData, or image pointing at that metadata file
- Any other address, when no dataset layout matched (no trailing slash, and no
  folder listing)
  - Check: `Range` reads of the first bytes: the TIFF header, then the first IFD
  - Result: Image (`imageKind: 'ndpi'` with the NDPI format tag in the first
    IFD, else `'tiff'`)
- Path ends in `.icechunk` (an [Icechunk](https://icechunk.io/) repository)
  - Check: Opens the repository's `repo` file and snapshot
  - Result: AnnData, SpatialData, or, with root `multiscales`, image
    (`imageKind: 'ome-zarr'`)
- Path ends in `.zip` (a zipped Zarr store, such as `image.ome.zarr.zip`)
  - Check: `HEAD`, then the zip's central directory and root metadata
  - Result: SpatialData, or, with root `multiscales` or `bioformats2raw.layout`,
    image

The last row is for a file whose name does not say what it is, such as an
NDPI slide at `https://host/files/slide` or behind a download link. It is
tried only after every other layout probe has failed, so datasets make no
extra request; it reads 12 bytes for the header and 2 KiB at the first IFD
(NanoZoomer writes it after the first level, far into the file), never the
file, and gives up when the host ignores `Range`. `openTiff` then sends the
file to the [NDPI](#ndpi) reader by its format tag.

A group inside a store is a path below a folder named `.zarr` whose last part
has no dot, such as a SpatialData store's `sample.zarr/images/he` or a
`bioformats2raw` series `image.zarr/0`; a last part with a dot
(`sample.zarr/he.ome.tif`) is a file and keeps its own type. The group opens
as its own OME-Zarr image; the enclosing store is not read.

`omeZarrImageRootUrl` strips a trailing `/zarr.json` or `/.zattrs` to find the
store root. `createSpatialDataset` builds an `ImageOnlyDataset`
(`src/datasets/imageOnlyDataset.ts`). NDPI files open in the TIFF loader's
[NDPI](#ndpi) reader, ND2 files in their own [ND2](#nd2) reader, CZI files in
theirs ([CZI](#czi)), and BigDataViewer datasets in the
[BigDataViewer](#bigdataviewer) reader.

## ImageOnlyDataset

- `meta()`: platform `image`; units from the loader; extent from `0` to image
  width/height × µm/px; capabilities `cellBoundaries: false` (an imported
  segmentation draws its own outlines); the channels are listed in `channels`.
- `image()` returns `{ kind: 'pyramid', loader }`. The image opens once, for
  `meta()` as well; what opening it noted (a pixel size it assumed, say) is
  kept for `imageNotices()`, which the viewer lists under Data access notes.
- `elements()`, `matrix()`, and `annotations()` return nothing.

With an imported segmentation measured into cells (plan 34), the same URL
opens as `SegmentedImageDataset` (`src/datasets/segmentedImageDataset.ts`),
platform `image-cells`: the `ImageOnlyDataset` for the image, and an
`AnnDataH5adDataset` over an in-memory table of the cells (obs `area` and
classes, obsm `spatial` centroids, dense X of channel means) for the rest.
The factory keeps the view per URL (`setImageCellsView`), as for
SpatialData selections, and the view is part of the cache key. Polygons are
planned per tile by `planCellOutlineMeasurement`; a mask is read once by
`readLabelMaskCells` (`src/datasets/labelMaskCells.ts`) into a raster of
cell slots per piece of the level, which `runCellImageMeasurement` reuses
for every channel. Means are kept by `src/data/cellMeasurementCache.ts`.
See [Cells From A Segmentation](../image-only-and-geojson.md#cells-from-a-segmentation).

The lifecycle opens per-channel loaders with
`morphologyImageFromPyramidLoader` and, unless a shared URL restores a channel
list, turns on the first six channels (`MAX_DEFAULT_ENABLED_CHANNELS` in
`src/features/morphology/morphologyChannels.ts`), which is every channel of
most images. It then queues auto-contrast (see [Auto-Contrast](#auto-contrast)).

`IMAGE_PLATFORM_ADAPTER` (`src/features/app-shell/platformAdapter.ts`) hides
the Cells and Transcripts sections, Magic Lens, and the cell cards, disables
cell-id annotations, and makes Box and Lasso selection open the New shape card,
which saves drawn shapes as GeoJSON annotations.

## ImagePyramidLoader

All images implement `ImagePyramidLoader` (`src/data/imagePyramid.ts`):
`url`, `units`, tile size, `numLevels`, image size, `channels`, plus
`bestLevel`, `tilesForBbox`, `tilesForLevel`, `tileBounds`, and
`tileSourceSize`. TIFF loaders add `fetchTileBytes`/`tileDecodeOptions`;
Zarr loaders add `loadTile`/`loadTilePixels`/`sampleTilePixels`. A caller
passes `fetchTileBytes` the tiles it will fetch next (`upcoming`), and is told
(`onSharedRead`) when a tile's bytes come from another tile's request (see
[Fetching And Decoding](#fetching-and-decoding)). An SVS loader also has an
`overview`, the thumbnail the minimap draws, and `associatedImages`, which
lists the label, macro, and thumbnail.

`openImagePyramid` (`src/data/morphologyImage.ts`) sends Zarr-looking URLs to
`openOmeZarrImage` and everything else to `openTiff`.

## OME-TIFF / TIFF

`openTiff` (`src/tiff/loader.ts`):

1. Opens the file with `geotiff` `fromUrl(url, { allowFullFile: false })`. A
   `#ifd=N` hash selects the base IFD. `.qptiff` and `.qptif` URLs go to the
   [QPTIFF](#qptiff) reader instead, `.svs` URLs to the [SVS](#svs) reader,
   and `.ndpi` URLs without `#ifd=N` to the [NDPI](#ndpi) reader.
2. Reads OME-XML from IFD 0's `ImageDescription` (`parseOmeTiffMetadata`,
   `src/tiff/omeMetadata.ts`). A `PerkinElmer-QPI-ImageDescription` there
   sends the file to the QPTIFF reader, a description starting with
   `Aperio` to the SVS reader, and the NDPI format tag (65420) on IFD 0 to
   the NDPI reader. A description starting with `ImageJ=` gives an
   [ImageJ stack](#imagej-stacks)'s channels and slices.
3. Tries a `.zchunkstore` sidecar (`src/tiff/zchunkStore.ts`) for precomputed
   tile offsets. A sidecar named by the dataset manifest
   (`files.morphologyZchunkstore`, or `files.zchunkstore` for `image`) is the
   only one tried. Otherwise it requests `<file>.zchunkstore`,
   `<parent>/.zchunkstore` for `morphology*` files and for files of a
   multi-file OME-TIFF, and `<root>/.zchunkstore` for `morphology_focus/`
   paths, and uses the first found in that order.
   A sidecar is used only if its level 0 width, height, and tile size match
   the selected IFD and it lists every tile of the channel. Otherwise it
   indexes the TIFF itself, the usual path; a sidecar that was named or found
   but cannot be used adds a fallback notice. Either way, tiles are decoded
   with the selected IFD's `Compression`, `Predictor`, and related tags.
   See [TIFF tile-offset sidecars](../zchunkstore.md) for the format and how
   to generate one.
4. Builds levels: level 0 is the selected IFD; levels 1…n are its `SubIFDs`.
   Tile offsets come from `TileOffsets`/`TileByteCounts`; a stripped level
   (`StripOffsets`, no `TileWidth`) is cut into tiles instead (see
   [Stripped TIFFs](#stripped-tiffs)). Every level is shown in level 0's tile
   size, so a SubIFD level stored in tiles of another size has each tile cut
   from the stored tiles under it, decoded once and kept as strip bands are
   (`src/tiff/retiledLevels.ts`). That needs 8- or 16-bit samples and fails
   for JPEG 2000 tiles, with a message naming the level's tile size.

The parsed file (header and IFD chain) is shared by loaders of the same file,
for the 4 most recently opened files, so opening another channel IFD or z plane
reads only the IFDs not yet walked. A file whose open fails is opened afresh
next time.

### Z-Stacks

An OME-TIFF with `SizeZ > 1` is a z-stack when the OME-XML locates every
channel's plane at each z for `t = 0` (`parseOmeTiffMetadata`). The same rules
locate each channel's plane in a 2D image:

- Planes are numbered in `DimensionOrder`, first letter after `XY` fastest.
- A `TiffData` stores `PlaneCount` planes from its `FirstC`/`FirstZ`/`FirstT`
  position in consecutive IFDs from `IFD` (default 0), in its `UUID@FileName`
  file or this one. The name is matched against the address's decoded last
  part, so `stain 0001.ome.tif` is the file at `…/stain%200001.ome.tif`.
  `PlaneCount` defaults to 1 when `IFD` is given and to every remaining plane
  otherwise, so Xenium and Atera's `<TiffData PlaneCount="13"/>` maps z to IFD
  z.
- Without any `TiffData`, plane N is IFD N.

Each channel gets `zPlanes` (IFD and file per z) and the loader gets
`zStack` (`sizeZ`, and `micrometersPerPlane` from `PhysicalSizeZ`).
`createMorphologyImage` (`src/data/morphologyImage.ts`) opens the channels at
the middle plane, or the shared link's `z`, as `#ifd=N` loaders (or
`<file>#ifd=N` for multi-file stacks). `MorphologyImage.zStack.openPlane`
opens another plane; it keeps the channel loaders of the 8 most recent planes.
`useMorphologyZPlaneWorkflow` (`src/features/morphology/`) runs the `Z plane`
slider: the latest request wins, and channel colours and contrast windows carry
over (press `Auto` to fit the new plane). Each plane is read like a 2D image,
so each needs its own `SubIFDs` pyramid; a `.zchunkstore` for a single-channel
stack lists planes on its channel axis. An NDPI's focal planes have the same
control, but each plane opens as `#z=N` on the slide's address, a pyramid of
its own (see [NDPI](#ndpi)).

### ImageJ Stacks

ImageJ (and tifffile with `imagej=True`) writes a stack's shape in IFD 0's
`ImageDescription` (`images=`, `channels=`, `slices=`, `frames=`) and stores
each image as a page, channel fastest, then slice, then frame
(`src/tiff/imagej.ts`). A stack with more than one channel or slice, of one
sample per pixel, opens as channels, with `zPlanes` per slice at the first
frame, so slices get the [Z-Stacks](#z-stacks) slider and `#ifd=N` loaders.
Frames after the first are not read, and a stack of frames alone, a single
image, or an RGB stack opens at its first image as before.

- **Over 4 GB.** ImageJ writes the first IFD only, with the other images'
  pixels following its own. When IFD 0 has no next IFD and its strips are
  uncompressed and back to back, `#ifd=N` reads IFD 0's strips N image
  lengths further on. Without that layout the stack opens at its first image.
- **Channels.** `Channel 1`, `Channel 2`, …, coloured by the end of each
  channel's lookup table and windowed by its display range, both from the
  IJMetadata tags (50838, 50839), as ImageJ shows them. A table ending at
  black, or none, gives the palette colour, and no range the sample type's.
- **Calibration.** `unit=` (written escaped, as `\u00B5m`) with
  `XResolution`, in pixels per unit, gives the pixel size when the unit is a
  length and `YResolution` matches; `spacing=` gives `micrometersPerPlane`.

The 72 GB Alpenglow light-sheet stack at
`https://webatlasdata1.cog.sanger.ac.uk/3D/Alpenglow/he_test-Non-stained_lg.tif`
(2 channels × 6015 slices of 3292 × 912 16-bit pixels, one IFD) opens at
slice 3008, whose two images are 6 MB each and are read in one band
apiece. Read as a single image, it showed only its first slice, which is
empty. It is far over the 3D view's voxel budget.

### Stripped TIFFs

A stripped level stores `RowsPerStrip` whole rows per strip, so a strip
cannot be read for part of a row (`src/tiff/strips.ts`). The loader shows it
as tiles of the size of the image's tiled levels, or 256 × 256 when no level
is tiled, cut from bands: runs of whole rows read once and shared by every
tile across them.

- **Bands.** A band aims for 8 MiB (at most 1,024 rows), so its read fits the
  byte-range cache. Uncompressed rows are read as they are needed, so a band
  can be part of a strip, even of a file stored as one strip; very wide images
  get bands of under one tile row. A compressed band holds whole strips, at
  least one.
- **Reads.** A band's strips, or rows of strips, that lie within 4 KiB of each
  other in the file are read in one request: one per band for most files, one
  per band and plane for separated (`PlanarConfiguration` 2) samples.
- **Decoding.** Compressed bands are decoded in a shared tile decode worker
  pool (`decodeTiffStripBand`, `src/codecs/tiffStrips.ts`). Tiles cut from
  bands are uncompressed samples, so they draw like uncompressed tiles.
- **Memory.** Decoded bands are kept for their tiles up to 256 MiB across all
  loaders, least recently used first. A band read is cancelled once every
  tile waiting on it is.
- **Limits.** 8- or 16-bit samples only. A level whose compressed strips
  decode to more than 256 MiB each fails to open with a message to save it
  tiled; an 8,192 × 8,192 16-bit image saved as one LZW strip (128 MiB)
  still opens.
- **No pyramid.** Most stripped files have no reduced levels. Zoomed out, the
  view then needs every band of the image, and the tile budget loads the
  tiles nearest the centre first, so a large image's edges stay empty until
  zoomed in.

### Requirements

- **SubIFD pyramids.** OME-TIFF pyramids are read from SubIFDs. Pyramids
  stored as additional top-level IFDs are read for QPTIFF, SVS, NDPI, and
  [page pyramids](#page-pyramids); other such files render at full
  resolution only. Stripped levels are read (see
  [Stripped TIFFs](#stripped-tiffs)), but tiled pyramids load faster.
- **Unsigned 8- or 16-bit samples**, 1, 3, or 4 samples per pixel. An image
  whose `SampleFormat` is 2 (signed) is refused when it opens, with a message;
  label images read signed IDs. So is one of other depths, such as a 1-bit
  mask or packed 12-bit or 32-bit samples, which tiles cannot hold whole. JPEG
  tiles may be 12-bit, JPEG 2000 tiles any depth OpenJPEG decodes, and label
  images 32-bit. Float images fail.
- **Compression.** A tile without a `Compression` tag is read as uncompressed,
  the TIFF default.
- **Byte ranges.** Each tile is a `Range` `GET` that must return `206`.

### Page Pyramids

A non-OME TIFF without SubIFDs whose IFD 1 is tiled with IFD 0's tile size
and sample count, but smaller, is read as a pyramid of pages (`isPagePyramid`
and `readPagePyramidFile` in `src/tiff/loader.ts`): IFD 0 at full resolution
and each later tiled IFD that shrinks as the next level, the layout SVS uses
(`svsLayout`). tifffile writes the MERSCOPE `.vzg` pyramids this way. Levels
whose tile size differs from IFD 0's are left out (the two smallest MERSCOPE
levels use 32 px tiles). The pixel size comes from `XResolution`, or from
the opener; MERSCOPE passes 0.108 µm from the run's transform. Without
either, 1 µm per pixel, with a notice.

### In-Memory Files And Placement

`OpenImagePyramidOptions` (`src/data/imagePyramid.ts`) lets a dataset open a
TIFF it already holds and place it:

- `bytes`: the whole file in memory, such as an entry inflated from a zip.
  geotiff reads the IFDs from the buffer (`fromArrayBuffer`), tiles are
  sliced from it (`memoryRangeFetcher`), and the byte-range cache and
  `.zchunkstore` probe are skipped.
- `origin`: the image's top-left corner in data micrometres. `tilesForBbox`
  subtracts it and `tileBounds` adds it, as the OME-Zarr loader does with a
  SpatialData translation.
- `micrometersPerPixel` and `channelName` replace the file's.
- `fallbackMicrometersPerPixel`: the pixel size of a file that records none,
  in place of 1 µm and its notice. `loadMorphologyImage` passes XOA's
  0.2125 µm for every image of a Xenium or Atera run, so a run image without
  one stays over the cells; the runs' OME-TIFFs record their own.

### OME-XML

- `Pixels@PhysicalSizeX` (+ unit): µm/px, from any OME-XML length unit, `Mm` not
  `mm` (`src/data/lengthUnits.ts`). Without it, or without OME-XML, the image
  is drawn at 1 µm per pixel with a notice, unless the opener gives a
  fallback (a Xenium or Atera run's images: 0.2125). TIFF resolution tags are
  ignored, except in [ImageJ stacks](#imagej-stacks).
- `Pixels@PhysicalSizeY` (+ unit): Checked only: pixels must be square, so an
  image whose size differs from `PhysicalSizeX` fails with both sizes, unless a
  pixel size is given with it
- `Pixels@Type`: Default contrast window (uint8 0–255, uint16 0–65535, float
  0–1)
- `Channel@Name`, MapAnnotation `Purpose`: Channel name
- `Channel@Color`: Channel colour as signed 32-bit RGBA (alpha ignored); without
  it, keyword defaults (DAPI, boundary, RNA, protein) or a palette
- `TiffData` `FirstC`/`IFD`/`UUID@FileName`: Per-channel IFD (`#ifd=N`) or
  sibling file (Xenium `morphology_focus_000N.ome.tif`); channels count in
  element order, not by ID
- `SizeZ`, `DimensionOrder`, `TiffData` `FirstZ`: Z-stack planes per channel
  (see [Z-Stacks](#z-stacks))
- `PhysicalSizeZ` (+ unit): Depth shown beside the `Z plane` slider
- `SamplesPerPixel ≥ 3` or `Interleaved="true"`: Native RGB, drawn without
  colour or window

### QPTIFF

Akoya PhenoCycler, PhenoImager, and Vectra scanners write QPTIFF, a BigTIFF in
which every image is a top-level IFD: one full-resolution IFD per channel, a
thumbnail, each pyramid level as one reduced-resolution IFD per channel, then
the slide overview and label. `readQptiffFile` (`src/tiff/loader.ts`) reads it
using the layout rules in `src/tiff/qptiff.ts`:

- **IFD walk.** Each loader needs IFDs from the whole chain, so the chain is
  read once per file and shared by every channel loader of the two most
  recently opened QPTIFFs. Akoya writes the IFDs together at the start of the
  file, so the walk reads through a geotiff block cache (1 MiB blocks, at most
  16 kept) instead of one request per IFD: the 61-channel, 81 GB PhenoCycler
  scan below opens with 8 range requests (8.4 MB) instead of 370. The
  block cache answers the walk's reads without a timer turn each (patched
  geotiff; see [Architecture](../architecture.md#overview)), which took
  about 0.5 s over the gallery tonsil's 117 IFDs.
- **Layout.** Channels are the leading IFDs the size of the first, with
  `ImageType` `FullResolution`. Each pyramid level is a later run of
  `ReducedResolution` IFDs with one IFD per channel; without QPI descriptions,
  `NewSubfileType` bit 0 marks reduced IFDs. A level that is stripped, has
  another tile size, or has the wrong IFD count is skipped. Akoya's smallest
  level is stripped, so the coarsest level shown is the one above it. Its
  strips lie among other data: on the gallery's tonsil scan (BIA S-BIAD2491)
  a channel's 92 strips take 56 range requests against about 6 for the tiled
  level above, and the first view was slower with it (measured 2026-11-29).
  Thumbnail, overview, and label images are not shown.
- **Channels.** Each channel's `ImageDescription` gives its name (`Biomarker`,
  or the fluorophore `Name` when the biomarker is empty or `--`) and colour
  (`Color` as `R,G,B`). Repeated names get ` (2)`, ` (3)`, and so on. A
  three-sample image is native RGB. Channel N opens as `#ifd=<its IFD>`.
- **Pixel size.** The first IFD's `XResolution` in `ResolutionUnit`
  (centimetre or inch). Without them, 1 µm per pixel, with a notice.
- **Tile offsets.** A channel's `TileOffsets` and `TileByteCounts` are read
  when its first tile is fetched, so channels that stay off use no memory.
- `.zchunkstore` sidecars are not used. A sidecar named by the dataset
  manifest for a QPTIFF adds a fallback notice.

Checked against
`https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/788/S-BIAD3788/Files/PostXeniumAkoya/MH_BCN_skin_X0072771_post-Xenium_Scan1.er.qptiff`
(PhenoCycler-Fusion 2.3.1; 61 channels of 24,960 × 48,960 16-bit LZW, 512 px
tiles, five levels shown, 0.505 µm/px).

### SVS

Aperio and Leica scanners, and others that copy the format (Grundium), write
SVS: a TIFF or BigTIFF whose pyramid levels are top-level IFDs. IFD 0 is the
full-resolution image, then come a stripped thumbnail, the reduced levels
(4× steps on Aperio AT2 and ScanScope, 2× on GT450), the label, and the macro
(slide overview). `openTiff` sends `.svs` URLs, and TIFFs whose first
`ImageDescription` starts with `Aperio`, to the SVS reader, which shares the
top-level IFD code with QPTIFF (`src/tiff/loader.ts`, layout and metadata in
`src/tiff/svs.ts`):

- **IFD walk.** Aperio writes each IFD after its image data, so the IFDs are
  spread through the file. The walk reads through a geotiff block cache of
  64 KiB blocks, which fetches each IFD together with its `JPEGTables` and
  tile offsets, and stops at the label (the first stripped IFD with
  `NewSubfileType` bit 0 set), so the macro IFD is read only when the slide
  images are listed. The slide below opens in 5 range requests (320 KB);
  reading exact ranges took 10.
- **Layout.** Every tiled IFD is a level, as OpenSlide reads SVS. A tiled IFD
  with another tile size or sample count than IFD 0, or no smaller than the
  level before it, is left out.
- **Slide images.** Stripped IFDs are named as OpenSlide names them: IFD 1 is
  the thumbnail; another is named by the first word of its description's
  second line (`label 387x463`, `macro 1280x431`), or else by
  `NewSubfileType` (1 label, 9 macro). Each opens as a one-level loader of a
  [stripped level](#stripped-tiffs) in its own pixels (1 µm per pixel, since
  the label and macro have no scale): the info drawer's
  [Slide images](../ui-reference/info-drawer.md) section draws them whole,
  label first, and `#ifd=N` on the slide's URL opens one as an image of its
  own. The list is read when the section opens, once per loader; reading it
  costs the macro IFD's block.
- **Minimap.** An RGB slide's thumbnail, stretched over the slide's extent,
  is the loader's `overview`, which the [minimap](../ui-reference/canvas.md#minimap)
  draws instead of the coarsest level: one strip read and decode (132 KB for
  the slide below) rather than every tile of that level (130). A thumbnail
  that cannot be read leaves the minimap to the coarsest level, with a
  notice.
- **Metadata.** The pixel size is `MPP` from the description (`|`-separated
  `key = value` fields, any spacing around `=`), else `XResolution` in
  `ResolutionUnit`, else 1 µm with a notice. The slide is one channel, `RGB`, drawn as
  stored; a single-sample slide is one channel with the window of its bit
  depth.
- **Fluorescence.** Aperio FL scanners write one SVS per channel (16-bit,
  uncompressed 256-pixel tiles, with an RGB thumbnail, label, and macro) and
  an `.afi` XML file that lists a scan's channel files. A channel file's
  channel is named by `Dye` and drawn in `DisplayColor` (a packed `0xRRGGBB`
  integer). `Acquisition Bit Depth` (10) is the camera's: the samples span
  the full 16 bits, so it does not set the window. Open one channel file as
  the image and the others as [custom layers](#custom-image-layers); `.afi`
  files are not read.
- **Per-level tags.** Each level is decoded with its own IFD's tags: Aperio
  writes different JPEG quantization tables for each level.
- **Tile offsets** of a level are read when its first tile is fetched, so
  level 0's offsets, the largest arrays, wait until the view zooms in.
- **Adjacent reads.** SVS tiles are small (240 or 256 px, a few KB) and stored
  back to back, row by row or in scan stripes, so tiles in view are read in
  runs, as for every tiled TIFF (see
  [Fetching And Decoding](#fetching-and-decoding)).
- **Missing tiles.** A zero-length tile is drawn transparent without a
  request.
- `.zchunkstore` sidecars are not used. A sidecar named by the dataset
  manifest for an SVS adds a fallback notice.

Tiles are JPEG with RGB components (Aperio `JPEG/RGB`) or YCbCr components
(GT450 `JPEG/YCC`, Grundium), or JPEG 2000 with YCbCr (33003) or RGB (33005)
components; see [Codecs](#codecs).

Checked against:

- BioImage Archive S-BSST129 `HR10036-BL117659-94605_N2.svs` (24 MB)
  - Scanner: Aperio AT2
  - Tiles: JPEG 2000 RGB, 240 px
  - Levels: 11,952 × 8,842 and 2,988 × 2,210; 0.503 µm
- OpenSlide test data `CMU-1.svs` and `CMU-1-Small-Region.svs`
  - Scanner: Aperio ScanScope
  - Tiles: JPEG RGB, `JPEGTables` per level, 256 px
  - Levels: 46,000 × 32,914, three levels; 0.499 µm
- BioImage Archive S-BIAD2323 `component_C_leica_svs/c003_leica.svs` and
  `component_A_grundium_svs/c004_grundium.svs`
  - Scanner: Leica GT450 DX, Grundium Ocus
  - Tiles: JPEG YCbCr, BigTIFF, 256 px and 512 px
  - Levels: five and four levels; 0.264 and 0.251 µm
- OpenSlide test data `JP2K-33003-1.svs`
  - Scanner: Aperio
  - Tiles: JPEG 2000 YCbCr, chroma at half width, 256 px
  - Levels: 15,374 × 17,497, three levels
- Zenodo [10.5281/zenodo.841835](https://zenodo.org/records/841835)
  `Papadeno_L34_MS1_Tumor3_DAPI.tif` and `…_Alexa Fluor 568.tif` (858 MB each)
  - Scanner: Aperio ScanScope FL (ImageScope export)
  - Tiles: Uncompressed 16-bit, one channel, 256 px
  - Levels: 18,417 × 21,256 and two levels; 0.463 µm

All but `JP2K-33003-1.svs` were opened in the app (the BioImage Archive ones
directly from EBI, the Zenodo ones first through a local mirror, and since
2026-11-29 from their `/api/records/…/content` URLs, the DAPI file in about
2 s); for `JP2K-33003-1.svs`, tiles decoded by the app were compared with
tifffile (`imagecodecs`) decodes. The slide images of CMU-1-Small-Region, the
BioImage Archive Aperio slide, and the Zenodo channel files were drawn in the
app.

### NDPI

Hamamatsu NanoZoomer scanners write NDPI: a classic TIFF whose pyramid
levels are top-level IFDs, each holding the whole level as one baseline JPEG
in a single strip, followed by the macro image (slide overview) and a map of
the scanned area. `openTiff` sends `.ndpi` URLs, and TIFFs whose IFD 0 has
the NDPI format tag (65420), to the NDPI reader (`src/tiff/loader.ts`;
layout, blocks, and tiles in `src/tiff/ndpi.ts`):

- **Restart intervals.** A level's JPEG is far too large to decode whole
  (68,096 × 37,632 RGB is 7.7 GB) and wider than the 65,535 pixels a JPEG
  header can state, so the scanner writes a width of 0. It ends every few
  MCUs with a restart marker and lists where each restart interval starts
  in a private tag (McuStarts, 65426), which is how OpenSlide reads regions
  of a level. Intervals run along MCU rows: 19 per row at every level of the
  slides below, 3,584 pixels wide at full resolution.
- **IFD walk.** As for SVS, through 64 KiB blocks, stopping at the macro
  (magnification tag 65421 of −1), so the map's IFD is not read. The Sanger
  slide below opens in 8 range requests.
- **Layout.** The images with a positive magnification, grouped into focal
  planes by Z offset (see **Focal planes**), largest first within a plane,
  each smaller than the one before. A level with McuStarts is read by block.
  One without, such as the 2,128 × 1,176 smallest level of the Sanger slide,
  is read whole as a [stripped level](#stripped-tiffs). A level that can be
  read neither way is left out, unless it is the first. The first 4 KiB of
  each level read by block, usually its whole JPEG header (660 bytes), are
  read at open, and a level whose header is not sequential 8-bit JPEG with
  restart intervals that divide its MCU rows is left out the same way; on the
  Sanger slide these lie in the blocks the IFD walk reads.
- **Bands.** A level's McuStarts tag is read with its first tile, and
  checked against its size. MCU rows lie back to back in the file, so a band of
  whole rows is one `Range` request. Bands start at the tile height (512 px)
  and halve until they average 2 MiB or less: 16 MCU rows (128 px) at full
  resolution, 1.5 to 2.5 MB of JPEG. Bands are kept in memory (64 MiB) while
  the blocks across them decode, and in the IndexedDB byte-range cache.
- **Blocks.** A block is a run of whole restart intervals across a band,
  about 2,048 px wide (one 3,584-px interval at full resolution). It decodes
  as a JPEG of its own: the level's header with the block's size written in,
  the intervals' entropy-coded data, and restart markers numbered afresh
  from RST0. Blocks decode in the strip-band decode workers with `geotiff`'s
  decoder and are kept with stripped bands (256 MiB). Tiles of 512 px are
  cut from them.
- **DC level.** When the smallest level is over 2,048 px wide or tall, a
  level an eighth its size is added. Its blocks decode only each 8 × 8 JPEG
  block's DC term, one pixel per block (the block's mean), with the built-in
  sequential decoder (`jpegDcOnly`). The whole-slide view of the BioImage
  Archive slide below, whose smallest level is 5,704 × 4,880, then draws
  from 4 tiles instead of 120.
- **Scheduling.** The tiles are uncompressed 512-pixel tiles, which the
  scheduler would hold to 18 tiles and one request at a time as large raw
  tiles. Each is a cut from shared blocks, so the loader sets
  `tilesFromSharedReads` and gets the normal budget.
- **Metadata.** The pixel size is `XResolution` in `ResolutionUnit`
  (centimetres), else 1 µm with a notice. The slide is one channel, `RGB`,
  drawn as stored.
- **Focal planes.** A slide scanned at several focal planes has the same
  levels again at each, told apart by the Z offset tag (65424), which
  OpenSlide describes as seemingly the offset from the centre focal plane in
  nanometres and Bio-Formats reads as nanometres. Planes are matched by that
  offset alone, whatever order their IFDs come in: a plane's levels are the
  IFDs that share it, and an image with no tag counts as 0, as OpenSlide's
  focal plane 0. With more than one plane the loader has a `zStack` (see
  [Z-Stacks](#z-stacks)) ordered lowest offset first, opening on the plane at
  0, or the first when none is. The `Z plane` slider labels each plane with
  its offset in µm, as the file records it (1,000 times smaller than the tag),
  and names the plane at 0 ("0 µm (slide centre)"); the spacing is not assumed
  even, so there is no `PhysicalSizeZ`. The link keeps the plane as `z=` (from
  0, in that order).
  The walk reads every plane's IFDs, which lie through the file as a slide's
  do, so a slide with many planes costs a request or more for each when it
  opens. A plane's levels, with their first 4 KiB, are read only when the
  plane is first shown. The plane at the centre is the loader of the file's
  address; another opens as `#z=N` on it, as a loader of its own with its own
  levels. The band and block caches are keyed by where each level's stream
  starts, so they never mix planes. A plane that cannot be read fails when it
  is chosen, not the open. A slide in memory (a zip entry) shows its default
  plane only. No slide with several planes was at hand: the layout follows
  OpenSlide and Bio-Formats, and the synthetic slide in
  `src/test/ndpiFixtures.ts`.
- **Macro image.** The IFD with magnification −1 (the map after it has −2) is
  a photograph of the whole glass slide, one JPEG strip. The Image section's
  `Slide image` select offers it as `Macro` beside `Slide`
  (`ImagePyramidLoader.imageChoices`). The two differ in size and scale, so
  each opens as a dataset of its own, the slide at the file's address and
  the macro at `#ifd=N` on it, which is how the link keeps the choice. The
  macro is opened by the NDPI reader, in its own pixels (a stripped level,
  drawn as stored), never over the slide. Its scale is its own `XResolution`
  in `ResolutionUnit`, as for the slide (the Sanger slide's macro states 137
  pixels per centimetre across and 136 down, about 73 µm; the X value is
  used). A macro with no resolution is drawn at 1 µm per pixel, as an SVS
  macro is, rather than at the slide's scale. The choice is offered when the
  dataset is the file itself, not a manifest's `image` (opening the raw file
  would leave the manifest's settings behind), and not for a file in memory.
  `#ifd=N` on any other IFD, the map included, opens as a plain TIFF.
- **Not read.** Files over 4 GB keep the upper 32 bits of their offsets
  outside the TIFF fields: in 8-byte IFD offsets, an array after each IFD,
  and the McuStartsHighBytes tag (65432). They are refused with a message
  when the file size is readable from `Content-Range` or the IFDs parse far
  enough to show that tag; otherwise, as on Zenodo, which hides
  `Content-Range`, the open fails with a parse error. See
  [Phase 19](../plan/phases/19-ndpi.md#64-bit-ndpi-files-over-4-gb) for the
  layout, test files, and what support needs. The map shows only through
  `#ifd=N`, which opens one IFD on its own as a plain TIFF (`#ifd=7` on the
  Sanger slide). Fluorescence NDPI has not been tried.

Checked against:

- Sanger kidney section
  `mp33.cog.sanger.ac.uk/public/ndpi/STAN-FC34A - … 11.34.23.ndpi` (604 MB)
  - Scanner: NanoZoomer C13210
  - Levels: 68,096 × 37,632, six 2× levels, the smallest without restart
    markers; 0.2212 µm
- BioImage Archive S-BIAD2323 `component_B_hamamatsu_ndpi/c003_hamamatsu.ndpi`
  (609 MB, CC BY 4.0)
  - Scanner: NanoZoomer
  - Levels: 91,264 × 78,080 (both over 65,535), five 2× levels, all with restart
    markers

A tile at each level of the Sanger slide, edge tiles included, was compared
with tifffile's decode (libjpeg-turbo): at most 3 levels apart, 0.15 on
average. In headless Chromium at 1,400 × 900, from a cold cache (on
2026-11-15, from a network where Sanger S3 answered in about 0.4 s):

| View                         | Sanger slide               | BioImage Archive slide     |
| ---------------------------- | -------------------------- | -------------------------- |
| Whole slide                  | 0.8 s, 12 requests, 1.0 MB | 3.3 s, 22 requests, 3.1 MB |
| Full resolution, over tissue | 4.2 s, 26 requests, 31 MB  | 2.7 s, 30 requests, 17 MB  |

Whole-row bands make a full-resolution view read every interval of its
rows, though it shows one or two of each row's 19: the 31 MB above, against
about 1.5 MB for the intervals in view. Reading only those intervals would
cost a request per 8-pixel MCU row in view, about 85 to 170 for that view,
at 0.4 s each on that network.

### Codecs

`decodeTiffTilePixels` (`src/codecs/tiffTile.ts`):

- 33003/33004/33005/34712 (JPEG 2000), or no Compression tag: OpenJPEG WASM
  (`@cornerstonejs/codec-openjpeg`, `src/codecs/jpeg2000.ts`)
- 1 (none): Copy
- 5 (LZW, predictor 1 or 2): Built-in decoder
- 7 (JPEG), 8-bit RGB: The browser's decoder (`createImageBitmap`) in the decode
  worker (`src/codecs/jpeg.ts`); `geotiff` if not
- 7 (JPEG), more than 8 bits per sample: Built-in sequential decoder
  (`src/codecs/jpegSequential.ts`), 16-bit samples
- 7 (JPEG), NDPI blocks: `geotiff`, in the strip-band decode workers; the DC
  level the built-in decoder's `dcOnly` mode
- 22610 (JPEG XR): jxrlib in WebAssembly (the `jpegxr` package,
  `src/codecs/jpegXr.ts`), the tile one whole image of its size; written for
  [CZI](#czi) subblocks, and tried on no JPEG XR TIFF
- Other (JPEG, Deflate, PackBits, LERC, Zstd, WebP): `geotiff` `getDecoder`

**12-bit JPEG.** geotiff's JPEG decoder clips samples to 8 bits, and browsers
decode only 8-bit JPEG. Tiles with `BitsPerSample` above 8 (MERSCOPE `.vzg`
pyramids: SOF1, 12-bit) go to a built-in baseline and extended sequential
Huffman decoder with a floating-point IDCT, which returns 16-bit samples
within one level of libjpeg-turbo's and decodes a 384 px tile in about 5 ms.
Progressive, lossless, and arithmetic-coded JPEG are refused. The channel's
default window is 0 to 4,095.

**LZW.** `geotiff`'s LZW decoder has room for codes up to 4,092. tifffile
(`imagecodecs`) uses codes up to 4,094 before a clear code, and on those
`geotiff` loops until the decode worker, and with it the tab, runs out of
memory. The built-in decoder handles every 12-bit code and undoes horizontal
differencing (Predictor 2) itself, in the file's byte order.

**Predictor 2 with `geotiff`.** `geotiff` undoes horizontal differencing on
samples in the machine's (little-endian) byte order, which garbles a
big-endian file's 16-bit samples. For Deflate and the other codecs it decodes,
it is asked for none, and the differencing is undone here in the file's byte
order, as for LZW.

**JPEG colour.** A three-component JPEG tile holds RGB or YCbCr. An Adobe or
JFIF marker in the tile or `JPEGTables` decides; otherwise `Photometric`
does (2 RGB, 6 YCbCr), as tifffile reads Aperio SVS; otherwise the component
IDs do, as libjpeg guesses (`R`, `G`, `B` is RGB, anything else YCbCr).
Aperio's RGB tiles have IDs 0, 1, 2 and no marker, which browsers decode as
YCbCr (white background turns magenta), so the worker merges the tables into
the tile and adds an Adobe marker (transform 0) before decoding. The browser
decodes a 256-pixel tile in about 1 ms, against about 15 ms in JavaScript,
and the result is the bitmap the canvas draws, with no window or colour step.
`geotiff`'s decoder returns the components unconverted, so YCbCr tiles
decoded there are converted to RGB after it (JFIF coefficients).

**JPEG 2000 colour.** Aperio 33003 tiles hold YCbCr with chroma at half
width and no colour transform in the codestream; OpenJPEG converts such
subsampled images to RGB itself. 33005 tiles use the codestream's colour
transform.

### Fetching And Decoding

- Tile bytes go through the IndexedDB byte-range cache (namespace `tiff-tile`,
  `src/data/persistentByteRangeCache.ts`).
- Tile `Range` requests are sent with `cache: 'no-store'`. Chromium lets one
  request at a time use a URL's HTTP cache entry, so `Range` requests to one
  file waited for each other: four concurrent 1 s requests took 4.05 s, and
  1.02 s with `no-store`.
- A remote TIFF's first read warms its host: five one-byte reads open the
  other connections the tiles will use while the header is read
  ([Host warming](../architecture.md#http-requirements-in-code)). With 3 s
  handshakes, the tonsil QPTIFF's four channels were auto-contrasted in
  4.0 s rather than 7.1 s.
- A zero-length tile (one the file leaves out) is drawn transparent and
  skipped by auto-contrast.
- Decoding runs in `TileDecodeWorkerPool` (`src/workers/tileDecodePool.ts`,
  up to `min(4, hardwareConcurrency)` workers). The worker decodes and
  returns the tile's raster (`TileRaster`, `src/data/tileRaster.ts`): a
  channel's samples as stored (8- or 16-bit, or other types as 32-bit
  floats), with the tile's 2nd–98th percentile, or an RGB tile as an
  `ImageBitmap`. No window or colour is applied; the canvas applies them as
  it draws (see [Rendering](#rendering)).
  A worker that fails, such as one whose script no longer loads after a
  redeploy, ends the pool: its pending tiles fail with the error, and the next
  tile starts a new worker, as the OME-Zarr pool does.
- `TileCache` (`src/tiff/tileCache.ts`) is an LRU of decoded rasters keyed by
  `level:col:row`, one for each channel and plane, whatever window or colour
  it is drawn in. A tile whose read fails (a dropped connection, a 503 or a
  worker that ended) is read again when asked for after 1 s, then 2 s, then
  4 s (`TILE_RETRY_DELAYS_MS`). The Image layer's error is shown only once the
  fourth read fails; the tile then keeps its error until it is evicted.
- `TileRequestScheduler` (`src/tiff/tileRequestScheduler.ts`) loads the tiles
  in view, nearest first. When the view moves, tiles still in view keep
  loading and only those that left it are cancelled. A failed tile still in
  view is asked for again when its wait ends, so it is drawn without the view
  moving.
- **Runs of tiles.** Each tile fetch is told which tiles the scheduler still
  has queued at its level. A tiled TIFF level (OME-TIFF, QPTIFF, SVS, page
  pyramids) reads, in one request, the queued tiles stored back to back with
  the requested one (gaps up to 4 KB), growing both ways in file order, up to
  16 tiles and 1 MiB. Tiles are mostly stored row by row, so a run is a
  stretch of a row in view, or whole rows when the view spans the image. The
  others wait in memory, at most 512, for their own fetch, and no other run
  reads them. A tile fetched while another fetch is reading it, such as a
  coarse tile the canvas and auto-contrast both want as an image opens,
  waits for that request and takes its own copy of the bytes. Tiles not in
  view are never read ahead, and a run is cancelled once every tile waiting
  for it has left the view. Xenium's 1,024-pixel JPEG 2000 tiles
  (400–670 KB) are too large to pair under 1 MiB, so they are read one per
  request as before.
- **Slots.** The concurrency limit counts requests rather than tiles: a tile
  whose bytes turn out to come from another tile's run gives up its slot
  (`onSharedRead`), so the scheduler starts another request instead of
  holding a slot until the run arrives.

## ND2

Nikon NIS-Elements writes ND2. `openImagePyramid` sends `.nd2` URLs, and
Zenodo's `.nd2/content` ones, to `openNd2Image` (`src/nd2/nd2Loader.ts`; the
container in `nd2Format.ts`, the metadata encodings in `nd2Variant.ts` and
`nd2Xml.ts`). The layout follows the open-source `nd2` Python reader:

- **Container.** A sequence of chunks, each a 16-byte header (magic
  `0x0ABECEDA`, name length, data length), its name, and its data. The last
  40 bytes are a signature and the offset of the chunk map, which lists every
  chunk's name and offset. The map's second number per chunk is not a size:
  some writers store the offset there again (6 of the 13 files below), so
  reads are bounded by the next chunk's offset and the chunk's own header.
- **Frames.** Each frame, one time point, stage position, and z plane with
  every channel, is an `ImageDataSeq|N!` chunk: an 8-byte timestamp, then the
  pixels row by row with the channels interleaved, rows padded to
  `uiWidthBytes`. NIS-Elements pads the chunk name so that pixels start 4,096
  bytes into the chunk; the reader takes the padding from the first frame's
  header. Some older files leave names unpadded, so each frame's data starts
  after its own name, a byte later from frame 10, 100, and so on
  (`nd2FrameDataStarts`). Other chunks sit between frames, so frame offsets
  come from the map.
- **Compressed frames.** With lossless compression (`eCompression` 0), the
  pixels after the timestamp are one zlib stream. The stream's length is in
  the chunk header only, and `DecompressionStream` refuses bytes after a
  stream, so the whole chunk is read (to the next chunk's offset) and the
  stream inflated.
- **Metadata.** Version 3 files store it in the binary "CLx Lite variant"
  encoding: `ImageAttributesLV!` (size, components, bits in memory and
  significant bits, compression), `ImageMetadataLV!` (the experiment's
  loops), and `ImageMetadataSeqLV|0!` (channel names and colours, pixel size).
  Version 2 files store the same records as XML in `ImageAttributes!`,
  `ImageMetadata!`, and `ImageMetadataSeq|0!`: each element named for its
  field, with its type in `runtype` and a scalar in `value`, and lists of
  `no_name` or numbered elements. `nd2Xml.ts` decodes them to the records the
  Lite variant gives, so the rest of the reader is shared; a file with both
  (some version 3 files keep the XML too) is read from its Lite variant
  chunks. Version 2 files list stage positions coordinate by coordinate
  (`dPosX`, `dPosY`, `pPosName`) rather than as `Points`, and leave the valid
  flags empty when every position is valid. Frames are numbered with the
  innermost loop fastest.

Opening reads the first 4 KiB (the version) with a `HEAD` alongside for the
size (the BioImage Archive and Zenodo hide `Content-Range` from scripts), then
the last 1 MiB (the chunk map, and often the metadata), then any metadata
chunk outside those reads and the first frame's header. That is 3 to 6 range
requests and about 1.2 MB; nothing in the file is read whole.

Each frame is one level, shown in 512-pixel tiles cut from bands of whole
rows of about 8 MiB (the byte-range cache's entry limit), split evenly over
the frame. A band is read once for every channel: each channel is its own
loader (`#c=N`, as OME-Zarr channels are), and the loaders share the bands
(256 MiB of them) and the parsed file. A compressed frame is inflated once
and kept as one band, for every tile and channel; frames that inflate to
more than 128 MB (half the bands' memory) are refused when the file opens.
Inflating runs on the main thread, in `DecompressionStream`'s chunks. Tiles
are uncompressed TIFF tiles of the channel's samples, decoded in the tile
decode workers; the loader sets `tilesFromSharedReads`, as the NDPI reader
does.

- **Channels.** Names and colours from the picture metadata (the colour is
  stored as ABGR). The contrast range is the significant bits (0 to 16,383
  for 14-bit data in 16-bit samples). A channel of three components, from an
  RGB camera, is one RGB channel. A file without picture metadata shows each
  component as a channel.
- **Time points and z planes.** A time loop (or a multi-period one) is the
  image's time series, with its period as the time step; a z loop is a
  z-stack with its step as the plane spacing, opening on the middle plane.
  Other planes come from `atPlane`, without requests. An acquisition stopped
  early shows the time points it reached; frames it did not store are blank.
- **Stage positions.** The loader shows one position at a time, as a plane
  of a third axis beside z and time (`ImagePyramidPlane.p`,
  `loader.positions`): `Position` in the Image section lists them by the
  names the file gives (`dPosName` or `pPosName`), or by number, and opens
  another from what the loader has already read, keeping the time point and
  z plane. The share link keeps the position as `p=` (from 0), beside `t=` and
  `z=`. Positions are not placed at their stage coordinates; positions a loop
  marks invalid are left out, as NIS-Elements leaves their frames out.
- **URL selections.** `#c=`, `#t=`, `#z=`, and `#p=` on the image URL select a
  channel, time point, z plane, and position, each from 0. A manifest's
  `files.image` can carry them to open on a plane, as the gallery example
  does.
- **Pixel size.** `dCalibration`, when the image is calibrated; otherwise
  1 µm per pixel, with a notice.

Not read, each with a message: frames with lossy compression, compressed
frames over 128 MB, version 1.0 files (JPEG 2000), and 32-bit samples (such
as SIM reconstructions). Large stitched images are one frame with no reduced
levels, so a zoomed-out view reads the whole frame, as for a
[stripped TIFF](#stripped-tiffs) without them. There is no 3D view for ND2
z-stacks.

Checked against BioImage Archive
[S-BIAD3015](https://www.ebi.ac.uk/biostudies/BioImages/studies/S-BIAD3015)
(CC BY 4.0): 13 time-lapses of E. coli in microfluidic chambers, 4.6 to
40 GB, all version 3 and uncompressed: 1,392 × 1,040 frames of three
interleaved 16-bit channels (14 significant bits; PhC, m-Cherry, YFP),
0.0645 µm per pixel, 21 to 186 time points by 25 positions. In headless
Chromium with the GPU at 1,400 × 900, from a cold cache (2026-11-28):

| View                                                    | Time to the whole frame | Requests | Bytes   |
| ------------------------------------------------------- | ----------------------- | -------- | ------- |
| `1-SR_1_9_6hPre-C_MC1.nd2` (4.6 GB), first frame        | 4.0 s                   | 9        | 9.9 MB  |
| `2-SR_…_IPTG_TS_MC1.nd2` (23 GB), `#p=9&t=99`           | 5.3 s                   | 8        | 10.0 MB |
| Next time point from the `Time point` slider, same file | 4.1 s                   | 2        | 8.7 MB  |

The frame offsets the app requested were checked against a standalone
reader of the chunk map (not the app's code), and its first frame against
that reader's render of the same frame.

Compressed frames and version 2 files (2026-11-28, same setup). Of 143
Zenodo deposits with ND2 files under 1.5 GB (the first file of each
checked), one stores compressed
frames, the first below, and none is version 2. The version 2 files are
OME's ND2 samples (downloads.openmicroscopy.org, which sends no CORS
headers), read through a local proxy that added them, so their timings
include the proxy:

- Zenodo [5775647](https://zenodo.org/records/5775647) `safranine wt-60x.nd2`
  (1.1 MB, CC BY 4.0), its `/content` URL
  - Layout: Version 3, lossless compression, 512 × 512, three 16-bit channels,
    XML chunks beside the Lite variant's
  - Opening: 2.8 s, 6 requests, 2.0 MB
- OME `jonas/512c/wtf_DIC.nd2` (359 MB)
  - Layout: Version 2.1, two channels, 2 positions listed coordinate by
    coordinate, 31 z planes
  - Opening: 3.2 s, 8 requests, 6.9 MB
  - Then: Position 2 from `Position`: 1.7 s, 1 request, 5.8 MB
- OME `jonas/jonas_nd2Test/Exception9_e3.nd2` (8.9 MB)
  - Layout: Version 2.1, unpadded frame names, 9 time points by 16 z planes
  - Opening: 1.6 s, 8 requests, 1.1 MB (`t=8`)
- OME `jonas/header_test2.nd2` (14.7 MB)
  - Layout: Version 2.1, multi-period time loop stopped at 4 of 6 points, 5 z
    planes
  - Opening: 1.7 s, 8 requests, 1.8 MB

The frames the app read from `wtf_DIC.nd2` were checked against a
standalone read at the same offsets.

## CZI

Zeiss ZEN writes CZI. `openImagePyramid` sends `.czi` URLs, and Zenodo's
`.czi/content` ones, to `openCziImage` (`src/czi/cziLoader.ts`; the container
in `cziFormat.ts`, the planes in `cziLayout.ts`, the metadata in
`cziMetadata.ts`). The layout follows Zeiss's CZI specification, as libCZI
reads it:

- **Container.** A run of segments, each a 32-byte header (a 16-byte id, the
  allocated and used size of its data) and its data. The file header, at 0,
  gives where the subblock directory and the metadata segment are. The
  directory lists every subblock (one image frame) with its pixel type,
  compression, file position, and its start and size on each dimension: `X`
  and `Y` in full-resolution pixels, with the stored size beside them (less
  for a pyramid's reduced copies), `C`, `Z`, `T`, `S` (scene), `M` (mosaic
  tile), and others.
- **Subblocks.** A subblock segment repeats its directory entry, padded to
  256 bytes, then holds its own metadata XML, its pixels, and attachments.
  The directory gives where a subblock starts but not the size of its
  metadata, so the pixels' offset comes from the subblock's own header: one
  read of 288 bytes (more for entries of over 11 dimensions), kept with the
  bands and in the byte-range cache.
- **Planes.** Each channel, z plane, time point and scene is one subblock at
  full resolution (`cziImageLayout`): a confocal stack, or a tile scan ZEN
  has stitched. Reduced copies are left out. Other dimensions (phase,
  rotation, illumination, view, block) with more than one coordinate are
  read at their first, with a notice.
- **Pixels.** `Gray8`, `Gray16`, `Bgr24` and `Bgr48`, stored row by row with
  no padding; colour pixels are stored blue, green, red and swapped as tiles
  are cut. Compression 0 is none; 1 is a whole JPEG file, which decodes to
  red, green, blue and is not swapped; 2 is TIFF's LZW; 4 is a whole JPEG XR
  image, which names its own pixel format (Zeiss writes `Bgr24` as
  `24bppBGR`, which the decoder turns red, green, blue as imagecodecs does,
  and `Bgr48` as `48bppRGB`), so it is not swapped either; 5 (Zstd0) is one
  Zstandard frame; 6 (Zstd1) has a header (its length, then chunks, of which
  type 1 says whether 16-bit samples were split into all their low bytes,
  then all their high bytes, across the whole frame) before the frame. These
  follow `czifile`. A subblock whose data is exactly its pixels' size is
  read as raw rows whatever its compression says, as `czifile` reads it.
- **Metadata.** `ImageDocument/Metadata`: `Scaling/Items/Distance` (metres)
  for the pixel size and z step; `Information/Image/ComponentBitCount`;
  `Information/Image/Dimensions/Channels/Channel` (`Name`, `Fluor`) and
  `DisplaySetting/Channels/Channel` (`Low`, `High`, `Color`, `ColorMode`),
  paired by order as libCZI pairs them; and the scenes' names under
  `Dimensions/S/Scenes`.

Opening reads the first 4 KiB (the file header) with a `HEAD` alongside for
the size, then the directory and the metadata together, each read 256 KiB
ahead of its header and the rest, if longer, in a second read. That is 4 to
6 range requests. Metadata that cannot be parsed leaves the image to open
with defaults and a notice; a failed read of it fails the open.

Each plane is one level, shown in 512-pixel tiles cut from bands of whole
rows of about 8 MiB, split evenly over the frame, as for [ND2](#nd2). Each
channel is its own loader (`#c=N`) and its own subblock, so bands are shared
by every tile across them rather than across channels. A compressed subblock
is read whole and decoded once in the strip decode workers (as a TIFF strip
of JPEG, JPEG XR, LZW or geotiff's Zstandard), then kept as one band; Zstd1's
low and high bytes are put back together on the main thread. A JPEG's frame
header must give the subblock's size and samples, and a JPEG XR image must
have them too. JPEG XR is decoded by Microsoft's jxrlib, built to
WebAssembly in the `jpegxr` package (`src/codecs/jpegXr.ts`): 8- and 16-bit
grey and colour, without alpha. Subblocks that decode to more
than 128 MB are refused when the file opens. Tiles are uncompressed TIFF tiles of the
channel's samples (three for colour), and the loader sets
`tilesFromSharedReads`.

- **Channels.** The channel's `Name`, followed by its dye in brackets when
  the file gives one that differs (`Ch2-T1 (Alexa Fluor 568)`). The colour is
  the display setting's `Color`, read as Bio-Formats reads it: `#AARRGGBB`,
  or `#RRGGBB` in older files (libCZI reads only the first); a `ColorMode` of
  `None` is grey. The contrast window is the display setting's `Low` and
  `High`, which libCZI defines as fractions of the pixel type's range (so
  `0.0623` of a 16-bit channel is 4,080); without them, the significant bits.
  A colour channel is one RGB channel, drawn in its own colours.
- **Z planes, time points and scenes.** Planes of the loader (`atPlane`), as
  for ND2: a z-stack opens on its middle plane, with the `Scaling` z step as
  the plane spacing; time points have no time step; scenes are the `p` axis,
  named `Scene` in the Image section and listed by the names the file gives.
  A scene smaller than the largest is drawn from the top left; frames are
  not placed at their stage coordinates. A plane the file does not have is
  blank.
- **URL selections.** `#c=`, `#z=`, `#t=`, and `#p=` (the scene) on the image
  URL, each from 0.
- **Pixel size.** `Scaling`'s `X` distance; otherwise 1 µm per pixel, with a
  notice.
- **3D.** A z-stack of grey channels has a [3D View](#3d-view). The file has
  no reduced levels, so the loader lists its own: the image and its halvings
  in x and y, down to 64 pixels a side, each with every plane, or with every
  2nd, 4th… plane from the first when `Planes` says so (`planeStride`, the
  plane spacing widened to match). `loadVolume` reads each plane whole (two
  at a time per channel), adds each sample to its square's sum as the
  plane's bands arrive, and averages the squares into voxels. Its reads use
  a band the 2D view already holds but add none to the band cache or the
  persistent cache. Each plane's voxels are kept instead in an IndexedDB
  store of their own (`src/data/volumePlaneCache.ts`, `cellgeni-volume-planes`,
  512 MiB, least recently used dropped first), keyed by the file's version,
  the subblock's position and the averaging factor, and a kept plane is not
  read: leaving 3D and coming back, a reload, or another stride at the same
  level reads only planes not yet made. Clear Saved Data deletes them.

Not read, each with a message: mosaics (more than one full-resolution
subblock per plane: slide scans and tile scans ZEN has not stitched),
lossless JPEG and chunked compression, other pixel types (32-bit,
floating-point, `Bgra32`), compressed subblocks over 128 MB, and multi-file
CZIs. A large image is one subblock with no reduced levels, so a zoomed-out
view reads all of it, and the 3D view reads every plane whole.

Checked against `Image 4_Stitch.czi` (7.25 GB), a confocal z-stack from a
Zeiss LSM 700 (ZEN 2014, Plan-Apochromat 10×/0.45) stitched by ZEN: 2
channels (Alexa Fluor 568 and DAPI, 12 bits in 16-bit samples) at 194 z
planes, each an uncompressed 2,851 × 3,277 subblock, 1.25 µm per pixel and
2.68 µm between planes. In headless Chromium with the GPU at 1,400 × 900,
from a cold cache, on the dev server, timed from navigation or the slider
key to the last band read:

| View                                 | Last band read | Requests | Bytes   |
| ------------------------------------ | -------------- | -------- | ------- |
| Open, middle plane, both channels    | 5.2 s          | 13       | 37.8 MB |
| Next plane from the `Z plane` slider | 4.1–4.6 s      | 8        | 37.4 MB |

The opening reads are 2 `HEAD`s (detection and the loader), the header, the
149 KB directory and 256 KB of metadata; each plane is then a 288-byte
subblock header and three 6.2 MB bands per channel, over a connection that
gave about 9 MB/s. Zooming in on a plane already read makes no requests.
The plane the app showed was checked against a standalone render of the
same subblocks' bytes.

Other real files, through a local mirror that adds CORS headers
(`scripts/range-server.mjs --mirror`):

- OpenSlide's `Zeiss-5-SlidePreview-Zstd0.czi` and
  `Zeiss-5-SlidePreview-Zstd1-HiLo.czi` (CC0): one 1,260 × 615 `Bgr48`
  subblock each, Zstd0 and Zstd1 with its bytes split. The loader's pixels
  matched Python's own decode of the same subblocks (`compression.zstd`)
  at the five points compared, in both files.
- OpenSlide's `Zeiss-5-SlidePreview-JXR.czi` (1.8 MB, CC0): the same
  preview as one JPEG XR subblock (`48bppRGB`). Opening and showing it took
  8 requests, 1.76 MB, the whole file. The decoder's pixels equal
  imagecodecs' decode of the subblock (jxrlib too), and are within 341 of
  65,535 of the Zstd0 file's red, green and blue, and nowhere near them
  swapped.
- idr0011's `Plate1-Blue-A-02-Scene-1-P2-E1-01.czi` (43.6 MB, from OME's
  samples): 3 channels (TagYFP, mRFP1.2, TL DIC) × 21 planes of 672 × 512
  `Gray16`, uncompressed. In 3D at full resolution, 672 × 512 × 21 voxels:
  8 s, 131 requests, 43.2 MB, the whole file.

`Image 4_Stitch.czi` in 3D (same setup as the table): the planner takes
level 4 of 7, 357 × 410 × 194 voxels a channel, which is two channels within
64 Mi voxels. The read is the whole file: all 388 planes in 839 s, 1,557
requests and 7.23 GB, about 8.6 MB/s (the machine also ran the unit tests
for part of it). The volume shows the stack as one curved piece of tissue,
which the single planes cut in two. The host gave about 9 MB/s however many
planes were read at once (one 18.7 MB plane in 2.3 s, six in 12.2 s), so
the read ran at the connection's speed.

With `Planes` (on the dev server at 800 × 600, 2026-12-04): every 32nd plane
is 7 planes a channel, and the planner then takes level 2 of 7, 1,426 ×
1,639 × 7 voxels; read in 23 s. After a reload, the same choice drew it in
0.4 s with no request to the host, and leaving 3D and coming back kept
`Every 32nd` and drew it again in 0.4 s. `Every 16th` (13 planes, the same
level) then read only the 6 new planes a channel, in 22 s, and after another
reload drew in 0.7 s without a request.

No public JPEG or LZW CZI was found; those are tried on synthetic files
only. The other public JPEG XR CZIs are mosaics, which are refused:
OpenSlide's Axioscan `Zeiss-5-Flat.czi`, `-JXR.czi` and `-Cropped.czi`
(`Bgr24` as `24bppBGR`, 2,056 × 2,464 frames) and the Zenodo files in OME's
samples (`Gray16`, 1,504 × 2,048 frames). A frame of each, decoded by the
`jpegxr` package under Node, equalled imagecodecs' decode (blue and red
swapped back for `24bppBGR`), in 56 ms and 27 ms.

## LIF

Leica LAS X and LAS AF write LIF, a project of many images (a confocal's
series, snapshots, tile scans and their merged copies). `openImagePyramid`
sends `.lif` URLs, and Zenodo's `.lif/content` ones, to `openLifImage`
(`src/lif/lifLoader.ts`; the container in `lifFormat.ts`, the XML in
`lifMetadata.ts`, where samples are in `lifLayout.ts`). The layout follows
Christoph Gohlke's `liffile` and Bio-Formats' `LIFReader`:

- **Container.** A run of blocks, each starting with the magic number `0x70`
  and a size readers ignore. The first block holds the XML that describes
  the file (its length in UTF-16 code units, then the XML in UTF-16LE). Every
  other block is a memory block: the size of its data (4 bytes in version 1
  files, 8 in version 2), its id (`MemBlock_233`) in UTF-16LE, then the data.
- **The XML's tree.** The root (`LMSDataContainerHeader`, with the
  container's `Version`) holds the project `Element`; an element has a
  `Memory` naming its block and its size, may have `Data/Image`, and keeps
  its sub-elements under `Children`. The memory blocks follow one another in
  that tree's order, so where an image's pixels start is the sum of the
  blocks before it, headers included. Elements nested elsewhere (the ROI sets
  inside an image's hardware settings) have no block in the file. The order
  held in all 94 complete files of 95 Zenodo deposits checked (the smallest
  LIF file of each, 2026-12-06; the second, middle and last blocks' headers
  read where the order puts them); the other was a cut-short upload, 570 MB
  of the 4.9 GB its XML describes. Each image's block
  header is read once, at the place the order gives, and checked against the
  XML's id and size; a block that is not there is found by walking the
  headers from the first, one request a block.
- **Samples.** An image's `ImageDescription` lists its dimensions (`DimID` 1
  X, 2 Y, 3 Z, 4 T, 10 tiles, and others) and channels, each with the byte
  step between neighbours along it (`BytesInc`): a channel's first sample is
  at its step, and each step along X, Y, Z, T and tiles moves to the next
  pixel, row, plane, time point or tile. Channels may be planes of their own
  (a confocal's: X step 1 or 2), interleaved in each pixel (a colour
  camera's: X step 3), or rows apart, so tiles are cut with the steps
  (`cutChannelTile`, shared with ND2) rather than assuming an order. Rows may
  be padded (an RGB snapshot 910 pixels wide stores rows of 2,732 bytes).
  Samples are unsigned 8- or 16-bit, little-endian, uncompressed; a
  channel's `Resolution` gives its significant bits.

Opening reads the first 1 MiB (the header and, in most files, all of the
XML: a median of 0.67 MB in the files checked, up to 9.7 MB, and over 1 MiB in 37 of 95) with a `HEAD`
alongside for the size (the BioImage Archive and Zenodo hide
`Content-Range` from scripts), then the rest of the XML when it is longer,
then the image's block header. That is 3 or 4 requests. An image the viewer
cannot read does not stop the others: the file opens on the first it can
show, and lists the ones it leaves out, with why, in a notice.

Each plane is one level, shown in 512-pixel tiles cut from bands of whole
rows of about 8 MiB, as for [ND2](#nd2). Each channel is its own loader
(`#c=N`): a channel stored as planes of its own reads its own rows, and
channels that share rows (interleaved in each pixel or row) read the whole
rows from the plane's start, so one band serves every channel's tiles. Bands
are kept in memory (256 MiB) and in the byte-range cache. The loader sets
`tilesFromSharedReads`.

- **Images.** The file's images are listed in `Image` in the Image section by
  their place in the project (`TileScan 1/Merged`), with their size, planes
  and tiles in the tooltip; each opens as a dataset of its own, at
  `#image=N` (its index among the file's images, counted from 0 in the XML's
  order). The URL without it opens the first image the viewer can show.
- **Channels.** The name is the channel's `DyeName` property, else the
  confocal settings' dye names (`MultiBand` `DyeName`) when they name as many
  as there are channels, else `Channel N`; a leading `Leica/` is dropped, as
  `liffile` drops it. The colour is the channel's lookup table in LAS X
  (`LUTName`), as Bio-Formats reads it: `Red`, `Green`, `Blue`, `Cyan`,
  `Magenta`, `Yellow`, and `Gray` as white; other tables (`Glow (O)`,
  `Rainbow`) take the default colours. The contrast range is the significant
  bits (0 to 4,095 for 12-bit samples). Three channels tagged red, green and
  blue (`ChannelTag` 1 to 3) whose samples sit next to one another in each
  pixel are one RGB channel, drawn in its own colours; LAS X stores them blue
  first, and they are turned red, green, blue as tiles are cut.
- **Z planes, time points and tiles.** Planes of the loader (`atPlane`), as
  for ND2: a z-stack opens on its middle plane, with Z's `Length` over one
  fewer planes as the plane spacing; a time series has T's `Length` over one
  fewer points as its step when T is in seconds. A tile scan's tiles are the
  `p` axis, named `Tile`, shown one at a time and not stitched, with a
  notice; LAS X's Mosaic Merge saves a stitched copy as another image. Other
  dimensions (emission or excitation wavelengths of a lambda scan, rotations,
  loops) are read at their first element, with a notice.
- **URL selections.** `#image=`, `#c=`, `#z=`, `#t=`, and `#p=` (the tile) on
  the image URL, each from 0.
- **Pixel size.** X's `Length` (from the first pixel's centre to the last's,
  in metres) over one fewer pixels, as `liffile` and Bio-Formats take it; Y's
  when it differs. Without metres (`Pixel`, as 37 of the 1,283 images checked
  give), 1 µm per pixel, with a notice.
- **3D.** A z-stack of grey channels has a [3D View](#3d-view), with levels
  the loader makes and `Planes`, as for [CZI](#czi) (the levels and the read
  are `src/data/stackVolume.ts`, shared with CZI); kept planes go to the same
  IndexedDB store. Planes of up to 1 MiB are read through 8 MiB windows of
  the file, each read once for every plane and channel it holds (kept in a
  96 MiB cache, five read ahead), when the windows hold at most four times
  the bytes the planes take: a 41-plane stack of three 512 × 512 16-bit
  channels is then 8 window reads rather than 123 plane reads, which Zenodo
  answers with `429 Too Many Requests` (133 a minute). Larger planes are read
  in bands, as in 2D.

Not read, each with a message naming the image: floating-point samples
(fluorescence lifetimes, FLIM's `float16` and `float32` images), samples of
more than 16 bits, samples packed in bits, line scans (XZ, XT), and images
whose memory block is smaller than their dimensions or past the end of the
file. FLIM's raw photon data (`SingleMoleculeDetection`) is not an image to
the viewer. LOF, XLIF, XLEF and XLCF files (LAS X's folders of files) are
not read.

Of the 95 Zenodo deposits with LIF files on 2026-12-06 (the smallest LIF
file of each, 1,283 images), all are version 2; 56 % of the images are
single planes and 40 % z-stacks, 53 are time series, 20 tile scans and 6
lambda scans; 39 are colour camera images, and 60 images in 2 files hold
floating-point or 32-bit samples (FLIM results), which the viewer leaves
out.

Checked against Christoph Gohlke's `liffile` (2026.11.12) on nine Zenodo
files (CC BY 4.0) served locally, through the loader under Node: 276 samples
of 34 images (both edges and the middle of the first and last channel, at
the first, middle and last plane, last time point and last tile) equalled
`liffile`'s, among them a 41-plane 16-bit stack, a 1,500-point time series, a
two-tile tile scan and its merged copy, a lambda scan's first wavelength,
and blue-first colour images (which `liffile` turns red first too). An RGB
snapshot with padded rows, which `liffile` refuses, matched the file's bytes
read by a separate script. Plane 177 of `Series018` in Zenodo
[14188256](https://zenodo.org/records/14188256)'s
`Cortex_YFP_BABBObjektiv-2.lif` (4.5 GB, CC BY-SA 4.0), whose data starts
past 4 GiB, matched a separate script's read of the same bytes.

In headless Chromium with the GPU at 1,400 × 900, from a cold cache, on the
dev server, timed from navigation to the last range read, with Zenodo giving
about 0.3 to 0.75 MB/s a connection that day (2026-12-06):

| View                                  | Last read | Requests | Bytes   |
| ------------------------------------- | --------- | -------- | ------- |
| Ileum, first image, 4 × 1,024² 12-bit | 14.7 s    | 8        | 9.4 MB  |
| Spheroid stack, middle plane          | 8.4 s     | 7        | 2.6 MB  |
| The same in 3D, 512 × 512 × 41, 3 ch. | 62.5 s    | 15       | 67.4 MB |
| Cortex, `#image=2&z=176`, 2 × 2,144²  | 19.9 s    | 8        | 19.4 MB |

The files are Zenodo [7509202](https://zenodo.org/records/7509202)'s
`Fig 5A-2B Ileum Ctrl.lif` (25.6 MB, three images), Zenodo
[7607772](https://zenodo.org/records/7607772)'s
`Project_Chip968_Setting002.lif` (64.8 MB, 41 planes of three 16-bit
channels) and `Cortex_YFP_BABBObjektiv-2.lif` (4.5 GB, the top plane of a
177-plane stack of two 12-bit channels).

The requests are 2 `HEAD`s (detection and the loader), the first 1 MiB, the
block header, and the bands. Before the windows, the 3D read took 125
requests and was cut short by Zenodo's `429` for the third channel. Zenodo's
speed varied run to run: one 8 MiB range took 29 s alone, and six at once
about 15 s each.

A slide-sized single plane is one level with no reduced copies: Zenodo
[14933318](https://zenodo.org/records/14933318)'s `Normal 4_1a.lif` (one
25,371 × 35,053 RGB image, 2.67 GB) opens, but zoomed out it needs every
row, and from Zenodo its first tiles, nearest the centre, took about 90 s.
Convert such slides to pyramidal OME-TIFF or OME-Zarr.

## PNG And JPEG

PNG and JPEG have no tiles, pyramid or pixel size: each is one picture, its
data one compressed stream. `openImagePyramid` sends `.png`, `.jpg`, `.jpeg`
and `.jfif` URLs, and Zenodo's `/content` ones, to `openRasterImage`
(`src/raster/rasterLoader.ts`; Phase 42):

- **Reading.** The file is fetched whole, in one request, in a worker of its
  own (`rasterDecode.worker.ts`), so the host needs no `Range` support. Which
  format it is comes from its first bytes (PNG's signature, or JPEG's
  start-of-image marker), not its name; a web page in its place (a sign-in
  page) is refused as one. Once the first 256 KiB have come (or the whole
  file, if smaller), the header gives the decoded size, and an image over
  256 MiB decoded is refused before the rest is read. A file at a URL in a
  registered zip folder, or read with a test's fetch, is read on the main
  thread.
- **PNG.** The app's own decoder (`pngFormat.ts`, `pngDecode.ts`): the IDAT
  chunks are inflated whole by `DecompressionStream('deflate')` into a buffer
  of the size the header gives, each row unfiltered in place (none, sub, up,
  average, Paeth), Adam7 interlacing read pass by pass, and the samples
  written out. 16-bit samples are kept (a browser's decoder reduces them to
  8 bits), in the platform's byte order. Grey is one sample (1-, 2- and 4-bit
  scaled to 0–255, as the specification defines them); grey with alpha
  loses its alpha; RGB is three samples, RGB with alpha four; a palette
  image is RGB, with alpha when its tRNS makes an entry transparent. Text,
  colour profiles, gamma and other ancillary chunks are skipped; APNG
  animations give their default image; Apple's CgBI PNGs are refused.
- **JPEG.** `jpegFile.ts` reads the markers before the scan: the frame (size,
  components, precision, coding process), JFIF density, and Exif's
  orientation and resolution. `jpegDecode.ts` decodes with the browser
  (`createImageBitmap` with `colorSpaceConversion: 'none'`, read back
  through an `OffscreenCanvas` in regions of 4,096 × 2,048, so an image
  larger than a canvas may be is still read); this reads every JPEG the
  browser shows, progressive and CMYK included. Where it cannot run or
  fails, and for 12-bit JPEGs, which browsers do not decode, the app's
  sequential decoder (`src/codecs/jpegSequential.ts`) reads baseline and
  extended files, with JFIF YCbCr converted to RGB. Grey is one sample, colour
  three (12-bit colour scaled to 16 bits; 12-bit grey kept, with a 0–4,095
  range). The Exif orientation is applied to the decoded samples, and the
  browser is given the file without its Exif segment, so both decoders give
  the image the way up browsers show it.
- **Levels.** `rasterPixels.ts` halves the image (each pixel the rounded
  mean of the 2 × 2 block it covers, odd edges from the pixels there are)
  until a level fits in one 512-pixel tile. A level's pixel is 2^level
  full-resolution pixels across, the last row and column cut to the image,
  as an NDPI's DC level is placed. The level threshold is the TIFF one.
- **Tiles.** Cut from the levels in memory as uncompressed TIFF tiles of
  512 × 512 (zeros past the edge), which the decode workers read as ND2,
  CZI and LIF tiles: one level-0 tile of a 16-bit grey image is 512 KiB.
  `tilesFromSharedReads` is set, and `tileReadBytes` gives null.
- **Channels.** Grey is one channel, `Grey`, drawn white (the
  `channelName` of a custom layer replaces the name); colour is one `RGB`
  channel (`RGBA` with alpha), drawn in its own colours as an SVS slide is.
  The contrast range is the samples' (0–255, 0–65,535, or 0–4,095).
- **Pixel size.** 1 µm, always, with a notice. The resolution the file
  records (pHYs in metres, JFIF density in dots per inch or centimetre,
  Exif `XResolution` with `ResolutionUnit`) is a print setting, 72, 96 or
  300 dpi most often: taken as the pixel size, a 2,500-pixel JPEG at 72 dpi
  was 882 mm wide, too wide for the view's zoom range. The notice names it:
  "The file records 72 pixels per inch (JFIF), a print resolution rather
  than a pixel size, so the scale bar assumes 1 µm per pixel."
- **Memory.** Decoded images are kept for opening again, the most recently
  opened first, up to 768 MiB together, and released with the datasets that
  read them; a file in use stays with its loaders. Data access notes' memory
  table shows them as `PNG and JPEG images`.

Measured in Chrome on a local server (2026-12-06), the worker's read,
decode and levels, after its first start:

| File                                            | Time  |
| ----------------------------------------------- | ----- |
| 6,000 × 4,000 progressive RGB JPEG, Exif turned | 0.8 s |
| 3,000 × 2,000 16-bit grey PNG (7.1 MB)          | 79 ms |
| 2,500 × 1,500 grey baseline JPEG                | 40 ms |
| 1,200 × 800 RGBA PNG                            | 46 ms |

On the main thread, the JPEG's browser decode and read-back took 390 ms,
its turn 187 ms, and its five levels 58 ms. The first read in a Vite dev
server also compiles the worker's modules (about 4 s).

## BigDataViewer

BigDataViewer, BigStitcher, MaMuT and ELEPHANT keep a dataset as an XML file
(SpimData) and an HDF5 file it names. `openImagePyramid` sends `.xml` URLs
(not `.ome.xml`), and Zenodo's `.xml/content` ones, to `openBdvImage`
(`src/bdv/bdvLoader.ts`; the XML in `bdvXml.ts`, the dataset in
`bdvDataset.ts`, the chunk bundles in `bdvChunkCodec.ts`), which reads the
HDF5 file with the app's own reader (`src/hdf5/`; see
[Phase 38](../plan/phases/38-bdv.md) for why not h5wasm). An `.h5` URL opens
the same way through the `<name>.xml` BigDataViewer writes beside it, when
that XML names the file. Without it, the file is read alone: its `s{SS}`
groups are the setups (each a channel, "Setup N", since only the XML tells
channels from tiles and angles) and its `t{TTTTT}` groups the timepoints,
with no voxel size (1 µm per pixel, no plane spacing) and a notice. An `.h5`
whose root holds neither is not a BigDataViewer file (`BdvNotBdvError`), and
detection goes on as for any address.

- **XML.** `ViewSetups` (each setup's size, voxel size and unit, name, and
  `channel`, `tile`, `angle` and `illumination` attributes, named under
  `Attributes`), `Timepoints` (`range`, `pattern` or `list`), `MissingViews`,
  `BasePath`, and the `ImageLoader`: `bdv.hdf5` only, with its `hdf5` path
  and any `partition`s. Paths are relative to the base path, itself relative
  to the XML; beside a Zenodo `…/files/<name>/content` lies
  `…/files/<other>/content`. A path on the writer's disk is looked for
  beside the XML, with a notice. Files the XML names must be on its own host,
  over http(s).
- **HDF5 layout.** Per setup, `s{SS}/resolutions` (each level's downsampling
  in x, y and z) and `s{SS}/subdivisions` (its chunk size), and the cells at
  `t{TTTTT}/s{SS}/{level}/cells`, stored z, y, x. A partitioned dataset keeps
  timepoints (and setups) in files of their own, such as
  `dataset-00-00.h5`, which the XML lists with the timepoints and setups each
  holds; the master file's external links are not followed.
- **Reader.** Metadata is read in 64 KiB blocks (32 MiB of them kept), the
  first 256 KiB with a `HEAD` alongside for the size (the BioImage Archive
  and Zenodo hide `Content-Range`). Groups are symbol tables (version 1
  B-trees of symbol nodes, their names in a local heap), as BDV's Java
  writers make them, or link messages (HDF5 1.8 format). Chunk indexes are
  version 1 B-trees, walked for many chunks at once, a level at a time; or a
  fixed array, a single chunk, or an implicit index (HDF5 1.10 format). Block
  runs asked for in the same turn of the event loop a block or less apart
  share a request, so a B-tree level's nodes are usually one. Chunks go
  through the byte-range cache; an array chunk's HDF5 chunks within 64 KiB
  of each other share a request, up to 8 MiB.
- **Types and filters.** The setup's `dataType` attribute gives the type;
  without it, int16 cells are read as uint16, as BigDataViewer reads them.
  Chunks are decoded in the Zarr decode workers: deflate, shuffle,
  Fletcher-32, integer scale-offset (`H5Zscaleoffset.c`'s packing: the
  chunk's minimum, then each value less the minimum in `minbits` bits, most
  significant first, all ones standing for the fill value), and Zstandard
  (plugin filter 32015, as `hdf5plugin.Zstd()` writes it; decoded with
  fzstd). Chunks that skip a filter (the filter mask) and unfiltered edge
  chunks are read; chunks never written read as zeros.

Each image of the dataset is presented as an OME-Zarr 0.4 store in memory
(`BdvGroupStore`) and opened by the [OME-Zarr](#ome-zarr) loader, so levels,
z planes, time points, the [3D view](#3d-view), auto-contrast and the share
link work as for OME-Zarr. Its multiscales have the voxel size as scale (in
µm) and a level per `resolutions` row; its axes are `t`, `p` and `c` where
there is more than one of each, then `z`, `y`, `x`. An array chunk is the
HDF5 chunk's depth and up to 512 pixels a side (8 MiB at most); its bytes
are a bundle of the HDF5 chunks under it, decoded by the `bdv-hdf5` codec.

- **Images.** Setups with the same size, voxel size, pyramid, chunking and
  type make an image. Where the dataset has more than one (MagC's electron
  microscopy volume and its light microscopy channels), `Image` in the Image
  section chooses one, each opened as a dataset of its own (`#image=N` on the
  XML URL).
- **Channels.** Setups that differ only by `channel`, named by the channel
  attribute's name, else the setup's name. The XML holds no colours, and
  `.settings.xml` is not read, so channels get the viewer's own colours.
- **Views.** Setups that differ by tile, angle or illumination are views,
  shown one at a time as a plane of the `p` axis, as an ND2's stage positions
  are ([ND2](#nd2)). The picker is `Tile`, `Angle` or `Illumination` where
  only that attribute varies, else `View`, and lists the views by their
  attributes' names ("Tile 3", "Tile 0, Angle 45"); the layer summary and
  Dataset info use the same word. `p=` in the share link and `#p=N` on the
  URL keep the view. Views are not placed by the XML's `ViewRegistrations`:
  each is shown at the origin.
- **Planes and time points.** A z-stack opens on its middle plane, with the
  voxel depth as the plane spacing; time points are the XML's, opening on the
  first. A missing view, a view the files do not hold, or a level a view
  lacks is shown as zeros.

Not read, each with a message: `bdv.n5` and `bdv.ome.zarr` loaders, dense
link storage (groups of more than 8 links in the HDF5 1.8 format or later),
extensible array and version 2 B-tree chunk indexes, and LZF, Blosc, SZIP,
N-bit and floating-point scale-offset chunks.

Checked in the built app, in the desktop app's browser, from a cold cache
(2026-12-03). Times are to the last response for the first view; requests
include the detection `HEAD`:

- Zenodo [5519708](https://zenodo.org/records/5519708) `elephant-demo.xml`
  (63.5 MB HDF5; Zenodo lists the licence as not open)
  - Layout: One setup, 708 × 512 × 35 at 0.09 × 0.09 × 1 µm, 10 time points,
    3 levels, scale-offset then deflate
  - Opening: 1.5 s, 22 requests; `3D` shows level 1 of 3
- Zenodo [8060528](https://zenodo.org/records/8060528) `CH00_000000.xml`
  (720 MB, GPL-2.0-or-later)
  - Layout: 15 tiles of 2,048 × 2,048 × 5 at 1.044 × 1.044 × 20 µm
  - Opening: 1.6 s, 12 requests
  - Then: Tile 8 from `Tile`: 0.8 s, 8 requests
- Zenodo [24019044](https://zenodo.org/records/24019044)
  `magc_bib_clem_2017.xml` (33 GB, CC BY-NC 4.0)
  - Layout: Two images: an EM volume of 9,056 × 6,336 × 416 at 13.33 nm, and
    four light microscopy channels of 376 × 263 × 20 at 321.6 nm
  - Opening: 2.8 s, 20 requests (EM); `Image` opens the four channels
- Zenodo [15040315](https://zenodo.org/records/15040315)
  `Phrikocerosjannetae.xml` (43 GB, CC BY 4.0)
  - Layout: One setup, 16 z planes, 901 time points
  - Opening: 2.6 s, 51 requests
  - Then: Time point 451: 1.8 s, 48 requests (about ten one after another
    for the time point's groups, then its chunks)
- BioImage Archive
  [S-BIAD963](https://www.ebi.ac.uk/biostudies/BioImages/studies/S-BIAD963)
  `Fig1g/Mouse-Thy1-5x-CNS_fused.xml`
  - Layout: One channel ("638 nm"), 1,425 z planes, scale-offset without
    deflate
  - Opening: 128 requests, 72 s while EBI answered slowly after an outage
- BioImage Archive
  [S-BIAD1682](https://www.ebi.ac.uk/biostudies/BioImages/studies/S-BIAD1682)
  `Movie1/dataset.xml`
  - Layout: Partitioned, a file per time point; two channels, 269 z planes,
    1,010 time points
  - Opening: 12 s, 133 requests
  - Then: Time point 1,001 (another partition file): 23.6 s, 94 requests,
    EBI still slow

## OME-Zarr

`openOmeZarrImage` (`src/zarr/omeZarrLoader.ts`):

- Opens Zarr v2 or v3 with `zarrita`, using consolidated metadata when present
  (`src/zarr/zarrStores.ts`). Metadata-key `403`s are treated as missing. An
  Icechunk repository is read with `icechunk-js`, its snapshot serving as the
  consolidated metadata (see
  [AnnData in Icechunk](./h5ad.md#anndata-in-icechunk)). A zipped store
  (`.zip`) is read from the zip's directory by byte range
  (`src/zarr/zarrZipStore.ts`); its root may sit in a folder inside the zip,
  and macOS `__MACOSX/` entries are ignored. Deflated entries are fetched and
  inflated whole, so each chunk costs its compressed size.
- Reads `multiscales[0]` from `attrs.ome` (OME-Zarr 0.5) or `attrs`. Each
  `datasets[].path` is a level.
- Axes come from `axes`, else array dimension names, else by position. A 5D
  array (OME-Zarr 0.1 and 0.2) is `t, c, z, y, x`; other ranks end
  `…, c, y, x`. `x` and `y` are required. `z` starts at `omero.rdefs.defaultZ`,
  else the middle plane, and other planes open as `#z=N` loaders. The time
  axis is the first named `t` or typed `time`; `t` starts at `#t=N`, else
  `defaultT`, else 0, and `Time point` shows another. Other planes and time
  points are made from the opened loaders without requests (`atPlane`); a
  loader keeps the last 16 it made, so a plane asked for again gets the same
  loader and its tile reads carry on.
- The canvas keeps the plane it shows until the visible tiles of a new z
  plane or time point have loaded, then draws it whole; a slider step draws
  tile by tile after 2 s. `Play time points` reads the next 1, 2 or 3 time
  points (by performance budget) one tile at a time per channel, and keeps
  played ones for replay up to 4 × the tile cache limit in 256-pixel tiles.
- µm/px is the product of multiscale and dataset `scale` values for x, and
  for y when the pixels are not square (`units.yMicrometersPerPixel`, used for
  the image's extent and fit). Units are converted from any length the
  specification names, from angstrom to kilometre, inch and foot
  (`src/data/lengthUnits.ts`, shared with OME-TIFF). Unknown units count as
  µm; a missing scale gives level 0 1 µm/px. A later level without a `scale`
  (OME-Zarr 0.1 to 0.3) takes level 0's pixel size scaled by its shape, so a
  level half as wide has pixels twice as wide. `translation` is ignored except
  for SpatialData placement.
- Tile size is the x/y chunk shape (default 256). Chunks larger than 512 pixels
  are served as several virtual tiles of at most 512 pixels that share one
  decoded chunk. Pixels may be `uint8`, `uint16`, `uint32`, `int8`, `int16`,
  `int32`, `float32` or `float64`; an image of another data type, such as
  numpy's default `int64`, fails to open with its type named.
- `omero.channels` gives names, `RRGGBB` colours, and windows (`start`/`end`,
  else `min`/`max`). Channels after the first open as `#c=N` loaders. An
  image without a `c` axis is one channel, white unless omero gives a colour,
  so a `z, y, x` volume gets the `Z plane` control.
- Three `uint8` channels with no omero data, or labelled/coloured R, G, B, are
  treated as native RGB. They keep their omero labels, except R, G, B and
  channel indices, which become Red, Green and Blue. Other dtypes are always
  fluorescence channels.
- Chunk bytes are fetched on the main thread. Decoding, and cutting a tile's
  samples out of its chunk, run in the Zarr decode worker pool (`src/workers/zarrDecodePool.ts`, up to
  `min(3, hardwareConcurrency − 1)` workers). Each chunk is routed to one
  worker, which keeps it for all of its virtual tiles. If a worker fails, the
  tile is decoded on the main thread with `zarr.get`, through a 256 MiB
  decoded-chunk cache, and so is every later tile: the pool starts no more
  workers until the page is reloaded. Store errors (for example a `403` chunk) are not retried.
  A chunk that fails to decode in a worker stays there with its error until it
  is placed again, so its tiles get that error without the chunk being loaded
  again.
- Range reads (a sharded array's chunks and shard indexes) are sent with
  `cache: 'no-store'`, like TIFF tiles. Chromium's HTTP cache gave a
  truncated body to one of two Range requests for the same bytes at once:
  opening the 3D view while the 2D view was loading the same chunks of the
  SciVis `engine.ome.zarr` failed to decode in 5 of 6 runs (2026-11-18). A
  `200` answer to a Range read is refused as blocked Range requests
  (`createZarrFetchStore`), since zarrita would take the whole shard for the
  bytes it asked for.
- Those range reads are kept in the IndexedDB byte-range cache
  (`zarr-range`) instead, versioned by the `HEAD` zarrita sends for each
  shard's size (`src/zarr/zarrRangeCache.ts`). Whole chunk files are not: on
  a host that sends validators, Chromium's HTTP cache already serves them on
  a second load, and a zipped store's ranges are cached as `zarr-zip`.

### 3D View

An OME-Zarr, OME-TIFF, BigDataViewer or CZI z-stack opened as the dataset
image can be shown in 3D: `View` › `3D` in the Image section (OME-Zarr
2026-11-18, OME-TIFF 2026-11-30, CZI 2026-12-04), with the z-stacks among its
custom image layers (2026-11-30).

- **Level.** `volumeLevels()` lists each level's size and voxel size.
  `chooseVolumeLevel` (`src/data/imageVolume.ts`) takes the finest level
  whose sides fit the GPU's 3D texture size (`MAX_3D_TEXTURE_SIZE`, which
  the main view's WebGL context gives when it is made; 2,048, what desktop
  GPUs take, until then) and whose enabled channels together hold at most
  64 Mi voxels. The SciVis
  `engine.ome.zarr` (256 × 256 × 128) is read at full resolution; S-BIAD493
  (8,781 × 2,253 × 41, 3 channels) at level 4 of 7, 1,097 × 281 × 41.
- **Reading.** `loadVolume` reads the loader's channel at every plane of the
  level (or every so many, see Planes) with `zarr.get`, in slabs one chunk deep so each chunk is decoded
  once, four slabs at a time, and reports planes read. After a slab fails no
  more are started, and slabs still being read are dropped. zarrita shares a
  shard's index read under the signal of the read that started it, so a 3D
  slab or a 2D tile whose read was aborted by another read's cancel is read
  again, up to three times. Codecs run in the Zarr decode workers, as for other
  zarrita reads. Up to six enabled channels are
  read, each once while the 3D view stays open; moving the `Z plane` slider
  does not read them again. Leaving 3D drops them.
- **Time points.** Volumes are keyed by the image (with its position: a
  CZI scene, a BigDataViewer view), level and time point (plan 28-D11). A `Time point` step reads the new time point's channels while
  the last one's stay drawn, and draws them together once all are read or
  have failed; a step made during a read stops it. Until then the slider shows
  the time point as loading: in 3D it follows the volume, not the 2D canvas
  under it. Both time points' volumes are in memory during the swap. idr0052A
  (3 channels, 256 × 256 × 31) takes about 3.6 s per time point (93 chunk
  reads) and idr0051 (333 × 333 × 201, sharded) about 2.6 s (one shard).
  `Play` is 2D only.
- **OME-TIFF.** Each z plane of an OME-TIFF stack is an IFD with its own
  `SubIFDs` pyramid, so the stack is read plane by plane
  (`src/tiff/tiffVolume.ts`). `TiffPyramidLoader.volumeLevels()` lists each
  pyramid level at every plane, and the level is chosen as for OME-Zarr:
  the finest within the GPU's 3D texture size and 64 Mi voxels over the
  enabled channels. A channel's plane at each z is the loader of its IFD:
  the shown plane's or a recent plane's when the 2D view has it open, else
  opened for the read, as the `Z plane` slider opens it (the IFD, its
  pyramid's directories and their tile offsets). The tiles of the level
  are fetched as the canvas fetches them, 12 at a time across planes, each
  fetch naming the tiles after it so that tiles stored together share a
  request, and decoded in the tile decode workers (on the main thread where
  there are none). Progress counts the planes whose tiles are all read.
  Turning the channel off or leaving 3D stops the reads. A tile the file
  leaves out is zeros. A stack of RGB samples (`SamplesPerPixel` 3) has no
  3D view. A file without `SubIFDs` has one level, which must itself fit,
  or the status says the image is too large.
- **CZI.** The loader makes its own levels, halving x and y and keeping
  every plane, and reads each plane whole to average it down, so `Planes`
  saves the most here. Each plane's voxels are kept in IndexedDB, so a plane
  is read once: see [CZI](#czi).
- **Planes.** `Planes` in the toolbar reads every 2nd, 4th… plane of the
  dataset image's stack from the first (powers of two, while at least four
  planes are left; CZI 2026-12-04, OME-Zarr, BigDataViewer and OME-TIFF
  2026-12-07), kept for the dataset across 2D and 3D and in the link
  (`planeStride=`). The plane spacing widens to match, and the planner takes
  the finest level that fits the planes read. Custom layers are read at
  every plane. An OME-Zarr level whose z is reduced takes as many fewer of
  its own planes: every 4th plane of the image is every 2nd of a level with
  half the planes. OME-Zarr reads only the chunks that hold a plane to
  read; a sharded level is still read a whole shard per request unless the
  planes it would read for nothing cost more than the extra requests of
  reading its chunks one by one (`src/zarr/volumeSlabs.ts`, which counts a
  request as 512 KiB). An OME-TIFF stack opens and reads only the IFDs of
  the planes it takes.
- **Plane spacing.** An OME-TIFF stack's is `PhysicalSizeZ` with its unit.
  Without it the spacing is unknown, as for an OME-Zarr `z` axis without a
  length unit: planes are drawn as thick as a pixel is wide, and the status
  says so rather than showing a spacing the file does not give.
- **Textures.** An 8-bit volume is uploaded as it is (`r8unorm`). Other dtypes
  are divided by their largest magnitude and uploaded as half floats
  (`r16float`), so the contrast window still applies to raw values.
- **Drawing.** `VolumeViewer` (`src/components/VolumeViewer.tsx`) is a second
  deck.gl canvas with an `OrbitView`, drawn over the 2D view, which stays
  mounted. `VolumeLayer` (`src/rendering/volumeLayer.ts`) draws the box's back
  faces and marches a ray through one 3D texture per channel, about one sample
  per voxel crossed. `Max intensity` adds each channel's colour times its
  brightest windowed value along the ray, like the 2D view adds channels.
  `Translucent` composites front to back; a voxel's opacity grows with the
  square of its windowed value, so faint background does not fog the volume,
  and `Opacity` sets how many full-intensity voxels hide what is behind.
- **Depth.** Planes are spaced by the z scale when `z` has a length unit, or
  when no spatial axis has a unit (the store's own units). Otherwise the
  spacing is unknown, and a plane is drawn as thick as a voxel of the level
  is wide. `Depth` stretches z from ×0.25 to ×16.
- **Custom layers.** Each custom image layer that is a z-stack (OME-Zarr or
  OME-TIFF) with a channel turned on is read and drawn with the dataset image
  as a volume of its own, with its own channels' colours and contrast
  windows and its own opacity, as in 2D (`morphologyVolumePlan.ts`). The
  dataset image's volume stays centred on the origin and a layer's box is
  placed against it as 2D places the layer: from its image's origin in the
  dataset (a custom layer's is 0, 0), at its own pixel size, so a layer with
  pixels twice as wide covers twice the extent. Stacks give no z offset
  (OME-TIFF has none the viewer reads; an OME-Zarr `translation` is ignored
  as in 2D), so every stack starts at z = 0, and `Depth` stretches all of
  them. The layers' pictures are added to the image's, as 2D adds channels,
  so a volume does not hide another; each is scaled by its opacity (the
  Image section's `Dataset image opacity`, or the layer's `opacity` slider;
  0 hides it, and so does unchecking the Image section). In `Translucent`
  mode each volume is composited on its own and then added, so a bright
  volume does not hide one behind it. The view fits every volume. A layer
  draws at most six channels, like the image.
- **Sharing memory.** All the volumes together keep to the 64 Mi voxel
  budget, and each to the GPU's 3D texture size (`planVolumeLevels`,
  `src/data/imageVolume.ts`). The dataset image and then the layers, in the
  order of the Layers panel, are planned in priority order. A volume whose
  coarsest level does not fit alone is left out ("even its coarsest level is
  too large"), and so is one whose coarsest level does not fit beside the
  coarsest levels of those before it ("leave no room"). Otherwise the volume
  holding the most voxels (channels counted) is stepped to its next coarser
  level, the later one first when two are equal, until all fit. A layer
  with no channel on takes no memory and is not read. Adding a layer can
  therefore make the image, or another layer, read at a coarser level and
  read again; turning a channel on or off does the same, as it does for a
  single image. The status says each volume's level, and "Coarser than it
  would be alone, as the volumes share the 3D view's memory" when it is
  coarser than it would get with the memory to itself.
- **Layers not drawn.** A layer that is not a z-stack is left out with a
  note under the status, not shown as one plane: a 2D image has no z to
  put a plane at, and the viewer does not choose one. The same note covers a
  stack the 3D view cannot read (RGB TIFF samples). A layer, or a dataset
  image, whose axes are flipped or swapped in the dataset
  (`ImageFramePlacement`) is left out too, since volumes are not turned to
  follow; custom layers opened from a URL are not placed that way. While the
  dataset image itself is too large to draw, layers are not read. The 3D
  view still opens only for a dataset image that is a z-stack.
- **Cells and transcripts.** The cells and transcripts of the main view are
  drawn with the volume (`volumeOverlay.ts` and `volumeOverlayLayers.ts` in
  `src/rendering`), in the volume's own frame, so `Depth` stretches them with
  it. They are what the 2D view already holds: the 3D view reads nothing for
  them.
  - **Frame.** The points are placed in the dataset image's volume (the one
    centred on the origin that custom layers are placed against), never in a
    layer's. x and y are the dataset's micrometres, taken as a share of the
    way across the image (its corner and size), so the volume's edges are the
    image's edges at every level. The volume is drawn as stored, so any flip
    or swap of axes the dataset places the image by is undone for the points;
    a placement that cannot be undone draws none and says so.
  - **z.** A cell is at its own z when the data gives one (a third column of
    obsm `spatial`), and a transcript at its z location, in micrometres from
    the first plane's near face, as x and y are from the image's corner. That
    is assumed, not read: the image's metadata gives no z origin. A cell or
    transcript with no z, and every one when the image gives no plane
    spacing, is drawn on the z plane the 2D view shows, which `Z plane`
    moves. The status names it ("Cells: 900, on z plane 5 of 8 (the cells
    have no z)."). Xenium cells have no z: `z_centroid` is not read.
  - **Cells.** The `Cells` checkbox, `Cell fill opacity`, `Cell point size`
    and `Cell color` apply as in 2D, through the same colouring
    (`useCellPointColors`): genes, clusters, metadata and the Python
    console's layers. A cell the colouring fades back (an unchecked class,
    which 2D draws at a sliver of its opacity) or Python hides is left out.
    A ball's radius is the 2D view's, in micrometres. More cells than the main
    view draws at rest (the performance budget's `overviewRenderCellLimit`;
    AnnData has none) are drawn as the same even sample, and the status says
    so. Outlines and the Python console's rings are not drawn.
  - **Transcripts.** `Show transcripts` applies. They are the exact points the
    2D view read for its region, so its limits are the limits: the selected
    genes, `Min QV`, `Gene-only calls`, the `Exact budget` (the status says
    when the read stopped at it), gene colours and eyes, `Transcript opacity`
    and `Point size`. The region is the 2D view's, which stays while the 3D
    view covers it: to draw others, return to 2D, zoom or change genes there,
    and open 3D again. Where the 2D view shows density squares, which have no
    z, none are drawn and the status says so.
  - **Depth testing.** Cells and transcripts are balls that face the camera,
    drawn after the volume. The volume writes no depth, having no surface (it
    is rays marched through a texture), so it never hides a point: a point
    blends over it by its own alpha, and a transcript behind a bright
    structure is still seen. Points hide one another by depth, so a transcript
    in front of a cell covers it, and a cell shows through by the fill opacity.
  - **Hover and click.** A cell or transcript shows the 2D view's tooltip, and
    a click opens the same Cell card or pins the transcript, as in 2D.
- **Link and manifest.** The share link carries `imageView=3d` while the 3D
  view is open, and a dataset manifest's `"imageView": "3d"` default opens it
  (`imageView=2d` in a link undoes that). Either applies once the image is
  read; an image that is not an OME-Zarr or OME-TIFF z-stack opens in 2D.
  Custom layers are in the link as always.

## Rendering

`MorphologyCanvas` (`src/components/MorphologyCanvas.tsx`) draws images on a
2D canvas under the deck.gl layers. The minimap, compare panels, slide
images, Cell Query pictures, screenshots and the 3D stack's textures draw
through the same code (`addMorphologyTileChannels`,
`src/rendering/morphologyCanvas.ts`):

- **Level choice.** `bestLevel` returns the coarsest level whose source pixel
  is at most 1.5 screen pixels.
- **Scheduling.** For each enabled channel, tiles intersecting the viewport
  plus a 256-screen-pixel margin are requested nearest-centre first
  (`selectCenteredTiles`, `src/rendering/morphologyCanvas.ts`). Concurrency is
  `maxConcurrentTileRequests` from the performance budget divided across
  channels. The initial request count (96), the tile cache, and the
  concurrency are sized for 512-pixel tiles; smaller tiles get
  proportionally more, up to 4× (an SVS slide in 240-pixel tiles with 4×
  level steps needs 130 tiles for the overview of the slide above, and up to
  300 when zoomed). Large uncompressed or LZW tiles (≥ 512 × 512) use a
  reduced "heavy" schedule (`src/rendering/morphologyTileScheduling.ts`).
- **On the GPU.** `GpuTileCompositor` (`src/rendering/gpuTileCompositor.ts`)
  windows, colours and adds the channels in one WebGL2 context on an
  `OffscreenCanvas`, shared by every canvas of the page (a page can show
  more image canvases than a browser allows WebGL contexts), and copies the
  result onto the canvas's 2D context, so what reads those canvases is
  unchanged. A tile's samples are uploaded once as a texture (`R8UI`,
  `R16UI` or `R32F`); a pass renders them through the channel's window into
  a texture of v and v² (`RG8`), done again only when the window changes;
  then each tile is drawn with its colour and opacity and added (blend
  `ONE, ONE`). A tile whose alpha follows its value adds colour × v² with
  alpha v and an opaque one colour × v, as the unpremultiplied RGBA tiles
  the decode workers used to make did when drawn with `lighter`; filtering
  v² keeps the 2D canvas's mixing of premultiplied colour. RGB tiles are
  uploaded from their bitmaps and drawn as stored. Textures of tiles not
  drawn lately are dropped past 512 MiB (the tile caches keep the samples)
  and freed with their tiles (`Image tile textures` in the memory table).
  Where WebGL2 on an `OffscreenCanvas` is missing (jsdom, older browsers) or
  the context is lost, the 2D canvas draws the tiles, each windowed into a
  canvas on the main thread (`tileRasterImage`) and kept for its style.
- **Drawing.** While tiles load, the nearest ready level fills in. Multiple
  channels are added with per-channel alpha (`lighter` on the 2D canvas).
  Tile edges are snapped to whole CSS pixels, so neighbouring tiles meet
  without a seam of background between them; a turned image's tiles are not
  snapped. A tile drawn at under half its size in device pixels (a
  single-level image zoomed out, or in the minimap) is filtered through
  mipmaps (`imageSmoothingQuality = 'high'`; bilinear on the nearest mipmap
  level on the GPU, which is what Chrome's 2D canvas does); with the default
  filter, thin lines drop out.
- **Contrast.** A tile is decoded once: changing a channel's window, colour
  or alpha draws the tiles held again, with no read or decode (about 10 ms
  against 0.2–0.65 s before, measured in
  [the optimization pass](../plan/phases/optimization-pass/2026-12-02-tiles-decoded-once-windowed-on-the-gpu.md)).
  An image without channels (a plain TIFF) has no window: its tiles are
  drawn in the first decoded tile's window (`TileCache.autoWindow`) rather
  than each stretching its own contrast.

### Auto-Contrast

`computeChannelAutoContrast` (`src/data/morphologyContrast.ts`) samples up to
250,000 values from the coarsest level and sets the window to the 0.5 and
99.8 percentiles, with a 32-bin histogram for the Image section. Samples that
are not finite, such as NaN for no data, are left out. For whole-number data
the window is rounded outward to whole numbers; fractional data, such as a
float image of values below 1, keeps the percentiles as they are. It reads at
most 64 of the level's tiles, from 8 evenly spaced rows (more per row when
there are fewer rows), so an image without a pyramid is not read whole. A
TIFF's tiles are fetched six at a time, each naming the eight after it as
`upcoming`, so tiles stored back to back share a request; they are sampled
in order, since a tile's first sample depends on the pixels before it. It
runs after an image loads and when a channel's `Auto` button is pressed.
Native RGB channels (H&E slides, RGB OME-TIFF and SpatialData images) are not
auto-contrasted when the image loads: they are drawn without a window, and
the coarsest level of an SVS slide can be over a hundred tiles.

While auto-contrast runs, a channel keeps its pixel type's window, which
shows a 16-bit image nearly black. With `provisionalContrast` in the dataset
manifest's defaults or the link, the main view draws such a channel in
`TileCache.loadedWindow` (`channelDisplayWindow`,
`src/components/morphologyCanvasChannels.ts`), the darkest 2nd percentile and
brightest 98th of its tiles decoded so far, until auto-contrast sets its
window; its Min and Max still show the pixel type's
([Defaults](../dataset-manifest.md#defaults)). The gallery's tonsil scan
(BIA S-BIAD2491) turns it on.

An image with more than six channels auto-contrasts only the channels that are
on when it loads. Any other channel is auto-contrasted when it is first turned
on, if it still has its pixel type's default window and no histogram; native
RGB channels are left alone.

Tiles are decoded and sampled off the main thread (`src/data/tileSamples.ts`
picks the pixels). TIFF tile bytes go to a tile decode worker started for the
run (`src/workers/tileSamplesCore.ts`), which ends with the run or on abort.
OME-Zarr tiles are sampled by the Zarr decode worker that holds their chunk
(`sampleTilePixels`). Only the samples come back; the main thread sorts them
and builds the histogram. Where there is no `Worker`, or a Zarr decode worker
fails, tiles are decoded and sampled on the main thread.

## Custom Image Layers

`Custom image URL` → `Load Layer` in the Image section
(`useCustomMorphologyLayerWorkflow`, `src/features/morphology/`):

- Accepts `http`/`https` OME-TIFF, TIFF, QPTIFF, SVS, or OME-Zarr URLs; http
  URLs that fail are retried over https. If both fail, the error shown is the
  http read's (a 404, or not a TIFF), unless that read got no response, as
  from an HTTPS page, and the https retry did.
- Channels are prefixed with the layer name (the file name, decoded unless it
  holds a `%` that is not an escape). A layer without channel metadata gets one
  white channel.
- A layer whose image is a z-stack (an OME-TIFF, OME-Zarr, ND2 or CZI with more
  than one z plane) gets its own `Z plane` slider in its row, named for the
  layer. It opens on the middle plane, or the `defaultZ` an OME-Zarr names,
  like the dataset image, and the physical depth shows where the file gives
  a plane spacing. The slider moves that layer alone
  (`useCustomLayerPlaneWorkflow`): the layer's image is replaced by its
  `openPlane` at the new plane, with its channel IDs, colours and contrast
  windows kept, and its tiles are cached under that plane's own loader
  URLs, so none cross planes. Tiles fill in as they load; only the dataset
  image holds its old plane until the new one is whole.
- Layers are saved in the share URL as repeated `customImageUrl` and
  `customImageOpacity` parameters, and `customImageZ` for a layer's z plane:
  one entry per layer in the same order, empty for a layer on the plane its
  image opens on, and none at all while every layer is.
- A dataset manifest's `defaults.customImages`, or a collection entry's
  `customImages`, opens layers with the dataset (`useCustomImagesToOpen`), as
  a link's list does; see
  [Custom Image Layers](../dataset-manifest.md#custom-image-layers). They
  open one at a time, after the dataset is ready, and the share link lists
  those still opening too.

## Constants

- Default µm/px
  - Value: 1, with a notice for TIFF; 0.2125 for a Xenium or Atera run's TIFF
  - File: `loader.ts`, `morphologyImage.ts`, `omeZarrLoader.ts`
- Default tile size
  - Value: 256
  - File: `loader.ts`, `omeZarrLoader.ts`
- Level threshold
  - Value: 1.5 screen px per source px
  - File: `loader.ts`, `omeZarrLoader.ts`
- Decode workers
  - Value: Per pool, see [Decode workers](../architecture.md#decode-workers): up
    to 20 at once on 6 or more cores
  - File: `tileDecodePool.ts`, `zarrDecodePool.ts`, `cellImageMeasurer.ts`
- Tile cache / concurrency
  - Value: compact 72 / 2, balanced 120 / 4, expanded 180 / 6; up to 4× for
    tiles under 512 px
  - File: `src/data/performanceBudget.ts`, `morphologyTileScheduling.ts`
- Auto-contrast
  - Value: 0.5 / 99.8 percentiles, 250,000 samples from ≤ 64 tiles, 32 bins
  - File: `morphologyContrast.ts`
- Stripped levels
  - Value: 256 px tiles; 8 MiB / 1,024-row bands; 256 MiB of bands; strips ≤ 256
    MiB decoded
  - File: `strips.ts`
- NDPI
  - Value: 512 px tiles; 2 MiB bands; ~2,048 px blocks; 64 MiB of bands; DC
    level over 2,048 px
  - File: `ndpi.ts`, `loader.ts`
- ND2
  - Value: 512 px tiles; ≤ 8 MiB bands of whole rows; 256 MiB of bands;
    compressed frames ≤ 128 MB; 4 open files; 1 MiB end read
  - File: `nd2Loader.ts`
- CZI
  - Value: 512 px tiles; ≤ 8 MiB bands of whole rows; 256 MiB of bands;
    compressed subblocks ≤ 128 MB; 4 open files; 256 KiB read ahead for the
    directory (≤ 64 MiB) and metadata (≤ 16 MiB); volume levels halved to
    64 px a side, 2 planes read at once per channel
  - File: `cziLoader.ts`, `stackVolume.ts`
- LIF
  - Value: 512 px tiles; ≤ 8 MiB bands of whole rows; 256 MiB of bands; 1 MiB
    first read; XML ≤ 64 MiB; 4 open files; volume planes ≤ 1 MiB through
    8 MiB windows (96 MiB kept, 5 read ahead)
  - File: `lifLoader.ts`
- PNG and JPEG
  - Value: 512 px tiles; levels halved to one tile; ≤ 256 MiB decoded, checked
    after the first 256 KiB; 768 MiB of decoded images kept; canvas read-back
    in 4,096 × 2,048 regions
  - File: `rasterImage.ts`, `rasterLoader.ts`, `jpegDecode.ts`
- BigDataViewer
  - Value: 64 KiB metadata blocks, 32 MiB kept; 256 KiB first read; array
    chunks ≤ 512 px a side and 8 MiB; chunk reads merged within 64 KiB, up to
    8 MiB; 4 open datasets
  - File: `hdf5File.ts`, `hdf5HttpSource.ts`, `bdvDataset.ts`, `bdvLoader.ts`
- IndexedDB byte-range cache
  - Value: 256 MiB, 20,000 entries, 8 MiB per entry
  - File: `persistentByteRangeCache.ts`

## Source Files

- `src/datasets/imageOnlyDataset.ts`: Image-only `SpatialDataset`
- `src/data/imagePyramid.ts`: `ImagePyramidLoader` interface
- `src/data/morphologyImage.ts`: Image opening, per-channel loaders, custom
  layers, Xenium image choice
- `src/data/morphologyContrast.ts`, `tileSamples.ts`: Auto-contrast
- `src/tiff/loader.ts`, `omeMetadata.ts`, `qptiff.ts`, `svs.ts`,
  `zchunkStore.ts`, `tileCache.ts`, `chunkKeys.ts`: TIFF, QPTIFF, and SVS
  loading
- `src/tiff/ndpi.ts`: NDPI layout, restart-interval bands and blocks, tiles cut
  from them
- `src/tiff/strips.ts`: Stripped levels: bands, reads, and tiles cut from them
- `src/nd2/nd2Loader.ts`, `nd2Format.ts`, `nd2Variant.ts`, `nd2Xml.ts`,
  `nd2Url.ts`: ND2 opening, chunk map and metadata, frame bands and tiles
- `src/czi/cziLoader.ts`, `cziFormat.ts`, `cziLayout.ts`, `cziMetadata.ts`,
  `cziUrl.ts`: CZI opening, segments and directory, planes, metadata XML,
  subblock bands and tiles
- `src/lif/lifLoader.ts`, `lifFormat.ts`, `lifMetadata.ts`, `lifLayout.ts`,
  `lifUrl.ts`: LIF opening, blocks, the XML's images, where samples are,
  bands, tiles and volume windows
- `src/raster/rasterLoader.ts`, `rasterImage.ts`, `rasterPixels.ts`,
  `pngFormat.ts`, `pngDecode.ts`, `jpegFile.ts`, `jpegDecode.ts`,
  `rasterDecodeWorker.ts`, `rasterUrl.ts`: PNG and JPEG reading, decoding,
  levels and tiles; `src/workers/rasterDecode.worker.ts`,
  `rasterDecodeCore.ts`, `rasterDecodeMessages.ts`: their worker
- `src/data/rangeFileReads.ts`, `planeSelection.ts`: Range reads and the
  `#c=`, `#z=`, `#t=`, `#p=` selections the ND2, CZI and LIF readers share
- `src/data/rowBands.ts`, `stackVolume.ts`: Bands of whole rows and one
  channel's tile cut from them (ND2, CZI, LIF); levels and reads of stacks
  without reduced levels for the 3D view (CZI, LIF)
- `src/bdv/bdvLoader.ts`, `bdvDataset.ts`, `bdvXml.ts`, `bdvChunkCodec.ts`,
  `bdvUrl.ts`: BigDataViewer datasets as OME-Zarr stores, the XML, chunk
  bundles
- `src/hdf5/hdf5File.ts`, `hdf5Format.ts`, `hdf5Filters.ts`,
  `hdf5HttpSource.ts`: HDF5 reading over range requests, chunk filters
- `src/codecs/tiffTile.ts`, `tiffStrips.ts`, `jpeg.ts`, `jpeg2000.ts`: Tile and
  strip decoding
- `src/workers/tileDecode.worker.ts`, `tileDecodePool.ts`,
  `tileDecodeMessages.ts`, `tileSamplesCore.ts`: Decode workers
- `src/zarr/omeZarrLoader.ts`, `zarrStores.ts`: OME-Zarr loading
- `src/workers/zarrDecode.worker.ts`, `zarrDecodePool.ts`, `zarrDecodeCore.ts`:
  OME-Zarr chunk decoding and label tracing
- `src/components/MorphologyCanvas.tsx`, `src/rendering/morphologyCanvas.ts`,
  `morphologyTileScheduling.ts`: Drawing and scheduling
- `src/features/morphology/*`: Channel controls and custom layers
- `src/features/annotations/geometricAnnotationModel.ts`: GeoJSON shapes
  (image-only ROI output)

## Known Limitations

- Top-level-IFD pyramids (other than QPTIFF, SVS, NDPI, and page pyramids)
  are not supported.
- Stripped TIFFs without reduced levels read every band of the image to show
  it whole, and compressed strips that decode to more than 256 MiB each are
  refused.
- TIFFs without a `.zchunkstore` make one extra request per candidate sidecar
  URL before reading the TIFF's own offsets.
- A `.zchunkstore` is checked only against the TIFF's level 0 width, height,
  and tile size, and for a complete tile list. A stale sidecar with the same
  sizes, or a root sidecar for the focus images picked up by a same-sized
  `morphology.ome.tif`, fetches the wrong bytes.
- Only `t = 0` of OME-TIFFs is shown. OME-Zarr, ND2, CZI, LIF and BigDataViewer time
  points play in 2D only ([Phase 28](../plan/phases/28-time-points.md)). Label TIFFs and polygon
  segmentations are the same at every plane.
- Custom image layers have a `Z plane` slider but no `Time point` or
  `Position` control: they open at the image's own time point and position.
  A manifest or collection entry's `customImages` cannot name a plane, and
  a layer's plane change does not wait for the whole view as the dataset
  image's does.
- The 3D view shows OME-Zarr, BigDataViewer, OME-TIFF, CZI and LIF z-stacks, as the
  dataset image and as custom layers. It draws the cells and transcripts of the main view as
  points ([3D View](#3d-view)), but no outlines, ROI or measurement. A custom
  layer that is not a z-stack is not drawn, and layers are placed by their
  pixel size and origin in x and y only: stacks are aligned at z = 0, since
  neither format gives the viewer an offset. It keeps to the 3D texture size
  the GPU reports (2,048 voxels a side until it does; WebGL2 only promises
  256). The link keeps only whether the 3D view is open, not its camera,
  rendering, depth or opacity. Opening each plane of an OME-TIFF stack reads
  all of its pyramid's tile offsets, level 0's too (12 to 16 bytes a tile),
  though only one level is drawn, so a stack of many planes takes a few
  requests and some of that per plane to start.
- PNG and JPEG: the file is read whole before anything is drawn, with no
  percentage in the loading list; images over 256 MiB decoded are refused;
  the pixel size is always 1 µm; an address whose name does not say PNG or
  JPEG is not recognised by its first bytes; a grey or RGB PNG's
  transparent colour is not drawn transparent and a pHYs aspect ratio is
  not applied; PNG and JPEG label masks are not read as segmentations.
- Switching to a plane not opened recently reads its IFD, `SubIFDs`, and tile
  offset arrays (a few sequential range requests) before its tiles load.
- QPTIFF: the stripped smallest pyramid level is not shown. A QPTIFF whose
  IFDs are spread through the file, rather than together at the start, costs
  one 1 MiB block per IFD to open. Float (unmixed component) QPTIFFs fail like
  other float images.
- SVS: Aperio's 4× level steps mean a view just past a level switch draws
  about 7 source pixels per screen pixel. An Aperio FL scan's `.afi` file is
  not read, so its channels open one file at a time (the first as the image,
  the others as custom layers). The minimap of a single-channel or
  fluorescence slide draws the coarsest level, not the thumbnail. A JPEG 2000
  33003 tile with full-width chroma would be shown as YCbCr; no such file has
  been seen.
- NDPI: files over 4 GB are not read, and on hosts that hide
  `Content-Range` (Zenodo) they fail with a parse error rather than the
  over-4-GB message. The map shows only through `#ifd=N`. A slide with focal
  planes could not be tested on a real file, a plane's levels are not
  borrowed from another's when it has fewer, and each plane's IFD costs a
  request to find when the slide opens. Choosing the macro
  image opens it as another dataset, as opening another address does, so
  shapes drawn on the slide are cleared. Full-resolution views read whole MCU
  rows, many times the bytes of the intervals in view. Blocks decode in
  JavaScript (`geotiff`), not with the browser's JPEG decoder that SVS tiles
  use.
- LIF: tile scans are shown one tile at a time, not stitched; images whose
  pixels are float, 32-bit or packed are left out; LOF, XLIF, XLEF and XLCF
  files are not read. A plane has no reduced levels, so a zoomed-out view of
  a large plane reads all of it, and the 3D view reads every plane whole.
  Time points have their step but no time stamps (`TimeStampList` is not
  read).
- BigDataViewer: views are shown one at a time, not placed by their
  registrations, and `.settings.xml` colours and ranges are not read
  ([Phase 38](../plan/phases/38-bdv.md) M2). A time step reads the time
  point's groups one after another before its chunks (about ten small reads),
  and a z plane reads whole HDF5 chunks, as deep as the file's chunks.
