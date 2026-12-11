# OME-TIFF / TIFF

Part of [Image sources](../image.md).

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
   See [TIFF tile-offset sidecars](../../zchunkstore.md) for the format and how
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

## Z-Stacks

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
`useMorphologyPlaneWorkflow` (`src/features/morphology/`) runs the `Z plane`
slider: the latest request wins, and channel colours and contrast windows carry
over (press `Auto` to fit the new plane). Each plane is read like a 2D image,
so each needs its own `SubIFDs` pyramid; a `.zchunkstore` for a single-channel
stack lists planes on its channel axis. An NDPI's focal planes have the same
control, but each plane opens as `#z=N` on the slide's address, a pyramid of
its own (see [NDPI](#ndpi)).

## ImageJ Stacks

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

## Stripped TIFFs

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

## Requirements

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

## Page Pyramids

A non-OME TIFF without SubIFDs whose IFD 1 is tiled with IFD 0's tile size
and sample count, but smaller, is read as a pyramid of pages (`isPagePyramid`
and `readPagePyramidFile` in `src/tiff/loader.ts`): IFD 0 at full resolution
and each later tiled IFD that shrinks as the next level, the layout SVS uses
(`svsLayout`). tifffile writes the MERSCOPE `.vzg` pyramids this way. Levels
whose tile size differs from IFD 0's are left out (the two smallest MERSCOPE
levels use 32 px tiles). The pixel size comes from `XResolution`, or from
the opener; MERSCOPE passes 0.108 µm from the run's transform. Without
either, 1 µm per pixel, with a notice.

## In-Memory Files And Placement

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

## OME-XML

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

## QPTIFF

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
  geotiff; see [Architecture](../../architecture.md#overview)), which took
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

## SVS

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
  [Slide images](../../ui-reference/info-drawer.md) section draws them whole,
  label first, and `#ifd=N` on the slide's URL opens one as an image of its
  own. The list is read when the section opens, once per loader; reading it
  costs the macro IFD's block.
- **Minimap.** An RGB slide's thumbnail, stretched over the slide's extent, is
  the loader's `overview`, which the
  [minimap](../../ui-reference/canvas.md#minimap) draws instead of the coarsest
  level: one strip read and decode (132 KB for the slide below) rather than
  every tile of that level (130). A thumbnail that cannot be read leaves the
  minimap to the coarsest level, with a notice.
- **Metadata.** The pixel size is `MPP` from the description (`|`-separated
  `key = value` fields, any spacing around `=`), else `XResolution` in
  `ResolutionUnit`, else 1 µm with a notice. The slide is one channel, `RGB`, drawn as
  stored; a single-sample slide is one channel with the window of its bit
  depth.
- **Fluorescence.** Aperio FL scanners write one SVS per channel (16-bit,
  uncompressed 256-pixel tiles, with an RGB thumbnail, label, and macro) and an
  `.afi` XML file that lists a scan's channel files. A channel file's channel is
  named by `Dye` and drawn in `DisplayColor` (a packed `0xRRGGBB` integer).
  `Acquisition Bit Depth` (10) is the camera's: the samples span the full 16
  bits, so it does not set the window. Open one channel file as the image and
  the others as [custom layers](../image.md#custom-image-layers); `.afi` files
  are not read.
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

## NDPI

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
  slide below opens in 8 range requests. The IFDs are read by the NDPI's own
  directory reader (`readNdpiDirectoryChain`, `src/tiff/ndpiDirectory.ts`)
  rather than geotiff's, for the 64-bit offsets below.
- **64-bit offsets.** Classic TIFF offsets are 32-bit. NanoZoomer keeps the
  classic header and entries and stores the upper 32 bits elsewhere, as
  tifffile reads them: the header's first-IFD offset and each IFD's next-IFD
  offset are 8 bytes, each next-IFD offset is followed by the upper halves of
  the IFD's value fields, and McuStartsHighBytes (65432) holds the upper
  halves of McuStarts (`combineNdpiMcuStarts`). Below 4 GiB every upper half
  is zero, so one reader serves every NDPI. A stripped level past 4 GiB with
  more than one strip is left out, as only a single strip's offset has its
  upper half; none has been seen. An NDPI over 4 GB at an address without
  `.ndpi` opens as a TIFF, where the 4-byte first-IFD offset leads into image
  data rather than an IFD; `isWideNdpi` (`src/tiff/loader.ts`) then reads the
  IFD at the 8-byte offset, and opens the file as an NDPI when it has the
  format tag.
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
  from RST0. Blocks decode in the strip-band decode workers with the
  browser's JPEG decoder (`jpegBrowserDecode`, see [Codecs](#codecs)), or
  `geotiff`'s where the browser cannot, and are kept with stripped bands
  (256 MiB). Tiles of 512 px are cut from them.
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
- **Not read.** The map shows only through `#ifd=N`, which opens one IFD on
  its own as a plain TIFF (`#ifd=7` on the Sanger slide). Fluorescence NDPI
  has not been tried.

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
- Zenodo [10.5281/zenodo.8234093](https://zenodo.org/records/8234093)
  `Dguok_A_6275_Con_OV_01.ndpi` (4.5 GB, CC BY 4.0), from
  `https://zenodo.org/api/records/8234093/files/Dguok_A_6275_Con_OV_01.ndpi/content`
  - Levels: 234,240 × 81,664 at 40×, then 10× and 2.5×, all with restart
    markers; every IFD past 4 GiB, and level 0's JPEG ends 924,290 bytes past
    it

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

On 2026-12-11 the Zenodo slide's whole-slide view opened in about 0.3 s, its
IFDs read between 4.30 and 4.51 GB, and a full-resolution view of its bottom
edge read about 36 MB in 24 band requests, bytes 4,294,387,873 to
4,295,900,553 among them, across 4 GiB. Its level 0 has 61 intervals per
row, so whole rows cost it more than the slides above.

## Codecs

`decodeTiffTilePixels` (`src/codecs/tiffTile.ts`):

- 33003/33004/33005/34712 (JPEG 2000), or no Compression tag: OpenJPEG WASM
  (`@cornerstonejs/codec-openjpeg`, `src/codecs/jpeg2000.ts`)
- 1 (none): Copy
- 5 (LZW, predictor 1 or 2): Built-in decoder
- 7 (JPEG), 8-bit RGB: The browser's decoder (`createImageBitmap`) in the decode
  worker (`src/codecs/jpeg.ts`); `geotiff` if not
- 7 (JPEG), more than 8 bits per sample: Built-in sequential decoder
  (`src/codecs/jpegSequential.ts`), 16-bit samples
- 7 (JPEG), NDPI blocks: the browser's decoder, read back through an
  `OffscreenCanvas` (`decodeJpegTileSamples`, `src/codecs/jpeg.ts`), in the
  strip-band decode workers; `geotiff` if not; the DC level the built-in
  decoder's `dcOnly` mode
- 22610 (JPEG XR): jxrlib in WebAssembly (the `jpegxr` package,
  `src/codecs/jpegXr.ts`), the tile one whole image of its size; written for
  [CZI](czi.md) subblocks, and tried on no JPEG XR TIFF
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
decoded there are converted to RGB after it (JFIF coefficients). NDPI blocks
need their samples, not a bitmap, so the worker draws the browser's decode
into an `OffscreenCanvas` and reads it back: a 3,584 × 128 block in 4.1 ms
against 17.4 ms in JavaScript in headless Chromium, the samples 0.86 apart
on average, as browsers upsample chroma smoothly.

**JPEG 2000 colour.** Aperio 33003 tiles hold YCbCr with chroma at half
width and no colour transform in the codestream; OpenJPEG converts such
subsampled images to RGB itself. 33005 tiles use the codestream's colour
transform.

## Fetching And Decoding

- Tile bytes go through the IndexedDB byte-range cache (namespace `tiff-tile`,
  `src/data/persistentByteRangeCache.ts`).
- Tile `Range` requests are sent with `cache: 'no-store'`. Chromium lets one
  request at a time use a URL's HTTP cache entry, so `Range` requests to one
  file waited for each other: four concurrent 1 s requests took 4.05 s, and
  1.02 s with `no-store`.
- A remote TIFF's first read warms its host: five one-byte reads open the
  other connections the tiles will use while the header is read
  ([Host warming](../../architecture.md#http-requirements-in-code)). With 3 s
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
  it draws (see [Rendering](../image.md#rendering)).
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

## Source Files

- `src/tiff/loader.ts`, `omeMetadata.ts`, `qptiff.ts`, `svs.ts`,
  `zchunkStore.ts`, `tileCache.ts`, `chunkKeys.ts`: TIFF, QPTIFF, and SVS
  loading
- `src/tiff/ndpi.ts`: NDPI layout, restart-interval bands and blocks, tiles cut
  from them
- `src/tiff/strips.ts`: Stripped levels: bands, reads, and tiles cut from them
- `src/codecs/tiffTile.ts`, `tiffStrips.ts`, `jpeg.ts`, `jpeg2000.ts`: Tile and
  strip decoding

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
- NDPI: a stripped level past 4 GiB with more than one strip is left out
  (none has been seen). The map shows only through `#ifd=N`. A slide with focal
  planes could not be tested on a real file, a plane's levels are not
  borrowed from another's when it has fewer, and each plane's IFD costs a
  request to find when the slide opens. Choosing the macro
  image opens it as another dataset, as opening another address does, so
  shapes drawn on the slide are cleared. Full-resolution views read whole MCU
  rows, many times the bytes of the intervals in view (about 36 MB a view
  on the Zenodo slide over 4 GB).
