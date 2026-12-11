# LIF

Part of [Image sources](../image.md).

Leica LAS X and LAS AF write LIF, a project of many images (a confocal's
series, snapshots, tile scans and their merged copies). `openImagePyramid`
sends `.lif` URLs, and Zenodo's `.lif/content` ones, to `openLifImage`
(`src/lif/lifLoader.ts`; the container in `lifFormat.ts`, the XML in
`lifMetadata.ts`, where samples are in `lifLayout.ts`, tile scans' placing
in `lifMosaic.ts`). The layout follows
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

A plane is shown in 512-pixel tiles cut from bands of whole rows of about
8 MiB, as for [ND2](nd2.md). Each channel is its own loader (`#c=N`): a
channel stored as planes of its own reads its own rows, and channels that
share rows (interleaved in each pixel or row) read the whole rows from the
plane's start, so one band serves every channel's tiles. Bands are kept in
memory (256 MiB) and in the byte-range cache. The loader sets
`tilesFromSharedReads`.

The file stores no reduced copies, so the loader makes them
(`src/data/halvedLevels.ts`), as PNG and JPEG levels are made: each level
halves the one above it, every pixel the rounded mean of the 2 × 2 block it
covers (an odd last row or column standing for both), down to the first
level that fits in one tile. A level's pixel is 2^level of the image's
across, the last row and column cut to the image. A level is made a row of
tiles at a time, whole across the level: the first reduced level's row from
the 1,024 image rows under it, cut to the channel about 8 MiB at a time, two
such reads ahead; a lower level's row from the two rows above it, asked for
together. Rows are kept in memory (128 MiB for every open file), so a
level's other tiles, and the levels below it, are made from rows already
made; two rows of the first reduced level are made at a time, the rest
waiting top to bottom. The view reads the level whose pixel is at most 1.5
screen pixels across. A zoomed-out view, and the minimap and auto-contrast,
which read the smallest level, still need every row of the plane, but draw
a few tiles rather than every full-resolution one.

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
  fewer points as its step when T is in seconds. Other dimensions (emission
  or excitation wavelengths of a lambda scan, rotations, loops) are read at
  their first element, with a notice.
- **Tile scans.** Stitched into one image, with a notice. The image's
  `TileScanInfo` attachment gives each tile's stage position (`PosX`,
  `PosY`, in metres) and whether the stage's axes run against the image's
  (`FlipX`, `FlipY`) or are swapped (`SwapXY`). Each tile is placed at its
  position over the pixel size, from the scan's corner, rounded to whole
  pixels; with `FlipX` the tile furthest along the stage's x is at the
  image's left. Where tiles overlap, a later tile is drawn over an earlier
  one; the overlaps are not matched or blended, as LAS X's Mosaic Merge
  does, which may save a stitched copy as another image of the file. A tile
  of the stitched image is cut from the bands of each tile under it, and
  its reduced levels from its stitched rows. `#p=N` opens one tile, with
  `Tile` (the `p` axis) to step through them; a tile scan without a stage
  position in metres for every tile, or without a pixel size, is shown one
  tile at a time, with a notice. On Zenodo
  [19055391](https://zenodo.org/records/19055391)'s two-tile scan
  (`FlipX="1"`, 2,644 × 1,040 stitched), the flipped placement matched the
  file's Mosaic Merge copy (a normalized cross-correlation of 0.66 over the
  overlap, against 0.11 unflipped).
- **URL selections.** `#image=`, `#c=`, `#z=`, `#t=`, and `#p=` (one tile of
  a tile scan) on the image URL, each from 0.
- **Pixel size.** X's `Length` (from the first pixel's centre to the last's,
  in metres) over one fewer pixels, as `liffile` and Bio-Formats take it; Y's
  when it differs. Without metres (`Pixel`, as 37 of the 1,283 images checked
  give), 1 µm per pixel, with a notice.
- **3D.** A z-stack of grey channels has a [3D View](3d-view.md), with levels
  the loader makes and `Planes`, as for [CZI](czi.md) (the levels and the read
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

A slide-sized single plane has seven reduced levels made from its rows:
Zenodo [14933318](https://zenodo.org/records/14933318)'s `Normal 4_1a.lif`
(one 25,371 × 35,053 RGB image, 2.67 GB) is 199 × 274 pixels at its
smallest. Zoomed out, the view draws a few tiles of a reduced level rather
than 3,450 full-resolution ones, but they are made from every row, which
from Zenodo, at under 1 MB/s a connection, takes many minutes. A synthetic
16,000 × 12,000 RGB image (576 MB, five reduced levels) served locally with
100 ms added to each request was shown whole when the last of 73 requests
ended, 5.7 s after navigation, in headless Chromium (2026-12-11), every
byte read once. Runs that made the two rows under a row one after the other
read 677 and 727 MB, as rows made early were pushed out of memory before
they were used. Convert such slides to pyramidal OME-TIFF or OME-Zarr to
show them without reading every row.

## Source Files

- `src/lif/lifLoader.ts`, `lifFormat.ts`, `lifMetadata.ts`, `lifLayout.ts`,
  `lifMosaic.ts`, `lifUrl.ts`: LIF opening, blocks, the XML's images, where
  samples are, tile scans stitched, bands, tiles, reduced levels and volume
  windows
- `src/data/halvedLevels.ts`: the reduced levels' sizes and halving

## Known Limitations

- LIF: a tile scan's overlaps are not matched or blended (a later tile is
  drawn over an earlier one); images whose pixels are float, 32-bit or
  packed are left out; LOF, XLIF, XLEF and XLCF files are not read. Reduced
  levels are made from the rows, so a zoomed-out view of a large plane reads
  all of it, rows of tiles made are kept in memory only, and the 3D view
  reads every plane whole.
  Time points have their step but no time stamps (`TimeStampList` is not
  read).
