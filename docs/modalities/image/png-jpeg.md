# PNG And JPEG

Part of [Image sources](../image.md).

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
  256 MiB decoded is refused before the rest is read, unless it is a JPEG
  that can be read at an eighth of its size (see **Reduced JPEG**). A file
  over 1 GiB is refused too, as soon as it is known to be (from
  `Content-Length`, or once that much has come). A file at a URL in a
  registered zip folder, or read with a test's fetch, is read on the main
  thread. The loading list's step line says how much has been read
  ("Reading slide.png: 45% of 12.3 MB", or the megabytes alone when the host
  does not give the size), twice a second at most.
- **Detection.** An address whose name says PNG or JPEG (`.png`, `.jpg`,
  `.jpeg`, `.jfif`, or Zenodo's `/content` after one) opens as one. An
  address that names no format is read last in detection: 12 bytes by
  `Range`, and a PNG signature or JPEG start-of-image marker opens it as
  that format, as a TIFF header opens a TIFF.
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
- **Reduced JPEG.** A JPEG whose samples would take over 256 MiB decoded
  (about 9,400 pixels square in colour) is read at an eighth of its size
  along each axis instead, when the app's sequential decoder can read it
  (baseline or extended, one or three components): each 8 × 8 block decodes
  to its DC term, the block's mean (`dcOnly`, as an NDPI's DC level is
  read), and the browser is not asked, as it decodes whole images only.
  A 65,535-pixel square of colour, the largest a JPEG can be, takes 201 MB
  so. The image keeps the file's size and pixels (`RasterImage.reduction`
  is 8): level 0 is the reduced image, each pixel 8 of the file's across,
  the last row and column of a partial block, and the halved levels follow
  it, so shapes and masks in the file's pixels lie where they belong. Data
  access notes says so: "The JPEG is 20,000 × 15,000 pixels, 858 MB
  decoded, more than the viewer decodes from one file, so it is shown at
  1/8 of its size, each pixel the mean of a block 8 pixels across. Convert
  it to a pyramidal OME-TIFF to see it at full resolution." A progressive,
  lossless or four-component JPEG of that size is still refused, its
  message saying which JPEGs can be read reduced.- **Levels.** `rasterPixels.ts` halves the image (each pixel the rounded
  mean of the 2 × 2 block it covers, odd edges from the pixels there are)
  until a level fits in one 512-pixel tile. A level's pixel is 2^level
  full-resolution pixels across (8 × 2^level for a reduced JPEG), the last
  row and column cut to the image, as an NDPI's DC level is placed. The
  level threshold is the TIFF one.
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

A 20,000 × 15,000 baseline 4:2:0 JPEG (88 MB, 858 MB decoded; Pillow,
quality 88), read reduced to 2,500 × 1,875, opened in 2.0 s in headless
Chromium from a local server (2026-12-11), and kept 18.7 MB.

## Source Files

- `src/raster/rasterLoader.ts`, `rasterImage.ts`, `rasterPixels.ts`,
  `pngFormat.ts`, `pngDecode.ts`, `jpegFile.ts`, `jpegDecode.ts`,
  `rasterDecodeWorker.ts`, `rasterUrl.ts`: PNG and JPEG reading, decoding,
  levels and tiles; `src/workers/rasterDecode.worker.ts`,
  `rasterDecodeCore.ts`, `rasterDecodeMessages.ts`: their worker

## Known Limitations

- PNG and JPEG: the file is read whole before anything is drawn; PNGs over
  256 MiB decoded are refused, and JPEGs over it are shown at an eighth of
  their size, or refused when progressive, lossless or of four components;
  files over 1 GiB are refused; the pixel size is always 1 µm; a grey or
  RGB PNG's
  transparent colour is not drawn transparent and a pHYs aspect ratio is
  not applied; PNG and JPEG label masks are not read as segmentations.
