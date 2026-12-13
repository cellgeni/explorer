# Phase 42 — PNG And JPEG Images

Requested 2026-12-06, after NumPy masks (Phase 41), as PNG and JPEG
images. Built 2026-12-06. PNG and JPEG are how many images leave a
microscope's software or a figure: exports of a fluorescence channel
(often 16-bit grey PNG), photographs of slides and gels, Space Ranger's
tissue images, and H&E sections saved for sharing. Neither format has
tiles, a pyramid or a pixel size, so none of the existing readers opened
them as images, though the Visium readers already drew Space Ranger's PNGs
as one picture.

Current behaviour is documented in
[`docs/image-only-and-geojson.md`](../../image-only-and-geojson.md) and
[`docs/modalities/image.md`](../../modalities/image/png-jpeg.md).

## Product Decisions

- **DECISION:** A reader of the app's own (`src/raster/`), not the
  browser's `<img>`: the image goes through the image pyramid pipeline like
  every other image, so it has channels, contrast, auto-contrast, Cell
  Query's image measurements, screenshots, custom image layers, `Show
beside` and the attached image of an AnnData dataset. A `.png`, `.jpg`,
  `.jpeg` or `.jfif` address (Zenodo's `/content` after the name allowed)
  opens as an image-only dataset; `.png.gz` stays the Visium readers'.
- **DECISION:** Read the file whole, in one request, in a worker of its own
  (`rasterDecode.worker.ts`): neither format can be read in parts, so no
  `Range` support is needed. Which format a file is comes from its first
  bytes, not its name. Once the header has arrived, an image that would
  decode to more than 256 MiB (a 16,384-pixel square of grey, about 9,400
  pixels square in RGB) is refused before the rest is read, with advice to
  convert it to a pyramidal OME-TIFF.
- **DECISION (2026-12-11, Claude, asked to build the readers' open
  items):** Read a JPEG too large to decode whole at an eighth of its size
  along each axis, from each 8 × 8 block's DC term, with the app's
  sequential decoder's `dcOnly` mode, as NDPI's DC level is read, rather
  than refuse it. Any baseline or extended JPEG then fits: 65,535 pixels
  square in colour, the largest a JPEG can be, takes 201 MB. The browser is
  not used for it: `createImageBitmap`'s `resizeWidth` may decode the whole
  image first. The image keeps the file's size and pixels, level 0 being
  8 of the file's pixels across, so shapes and masks drawn on the file's
  pixels line up, and a notice says it is reduced. Progressive JPEGs over
  the limit are still refused.
- **DECISION (2026-12-11, Claude):** Refuse a file over 1 GiB, from
  `Content-Length` once the header has passed, or once that much has come.
  A reduced JPEG's file can be larger than its samples (a 65,535-pixel
  square at quality 90 is about 1.3 GB), and it is read whole into memory.
- **DECISION:** Make halved levels in memory (2 × 2 means, down to one
  512-pixel tile), so a large image zoomed out reads a few small tiles
  rather than every tile of full resolution. Tiles are cut from the levels
  as uncompressed TIFF tiles, which the tile decoders read as ND2, CZI and
  LIF tiles are read.
- **DECISION:** Decode PNG with the app's own decoder (DecompressionStream
  for the image data, then the five row filters and Adam7), which keeps
  16-bit samples that a browser's decoder reduces to 8 bits. Grey is one
  channel (bit depths under 8 scaled to 0–255, as the specification defines
  them; a grey image's alpha left out); RGB is one RGB channel; RGB with
  alpha keeps its alpha; a palette image is RGB, with alpha when its tRNS
  makes an entry transparent.
- **DECISION:** Decode JPEG with the browser's decoder (createImageBitmap,
  read back through an OffscreenCanvas in regions, without colour
  management), which reads progressive and every other JPEG a browser
  shows, about 0.8 s for 24 megapixels. Where it cannot run, and for 12-bit
  JPEGs, which browsers do not decode, the app's sequential decoder
  (`src/codecs/jpegSequential.ts`) reads baseline and extended files. Grey
  is one channel, colour one RGB channel.
- **DECISION:** Apply the Exif orientation, so the image is the way up
  browsers show it: the decoded samples are turned, and the browser is
  given the file without its Exif segment, so both decoders give the same.
- **DECISION:** The pixel size is 1 µm, always, with a notice (the user's
  choice, 2026-12-06). The resolution these files record (pHYs, JFIF
  density, Exif `XResolution`) is a print setting, 72, 96 or 300 dpi most
  often; taken as the pixel size, a 2,500-pixel JPEG at 72 dpi was 882 mm
  wide, too wide for the view's zoom range to fit. A plain TIFF's resolution
  tags are not used either. The notice names the resolution the file
  records ("The file records 72 pixels per inch (JFIF), a print resolution
  rather than a pixel size, so the scale bar assumes 1 µm per pixel").
- **DECISION:** A grey image's channel is `Grey`, drawn white, as the file
  says it is grey; colour is `RGB` (`RGBA` with alpha), drawn in its own
  colours, as an SVS slide is. The contrast range is the sample size's
  (0–255, 0–65,535; 0–4,095 for 12-bit JPEG).

## Delivered

- [x] `src/raster/`: PNG chunks (`pngFormat.ts`) and decoding
      (`pngDecode.ts`), JPEG markers, JFIF and Exif (`jpegFile.ts`) and
      decoding (`jpegDecode.ts`), the halved levels (`rasterPixels.ts`), the
      whole-file read with its early size check (`rasterImage.ts`), the
      worker and its wrapper (`rasterDecodeWorker.ts`), and the loader
      (`rasterLoader.ts`), whose decoded images are kept for opening again
      up to 768 MiB together and show in Data access notes' memory table as
      `PNG and JPEG images`.
- [x] Detection (`imageKind` `png` and `jpeg`), `openImagePyramid`, a
      `Diagnose Dataset` check that the file answers, and plot export names.
- [x] Unit tests on PNGs written by pypng (Adam7 RGB and 16-bit grey,
      2-bit grey, 16-bit RGB with alpha) and Pillow (a palette with tRNS),
      and on PNGs written in the test for each row filter, pHYs and broken
      files; JPEGs written by Pillow (grey, 4:4:4 at 300 dpi, 4:2:0 with
      Exif orientation 6, progressive) against libjpeg-turbo's samples; the
      levels, tiles, bounds and notices; the worker; the early refusal.
      Fixtures: `src/test/fixtures/raster` (see `make_fixtures.py`).
- [x] Checked in the app (Chrome) with a 6,000 × 4,000 progressive JPEG
      with Exif orientation 6 (turned, 5 levels, decoded in 0.8 s in the
      worker), a 3,000 × 2,000 16-bit grey PNG (79 ms; auto-contrast 4–4,095
      for its 12-bit samples), an RGBA PNG (transparent outside its disc),
      a grey JPEG at 72 dpi (fits, with the notice), the same PNG as a
      custom image layer, and `Diagnose Dataset`.

## Known Gaps

- [x] The file is read whole before anything is drawn: PNG and JPEG have
      no tiles to read apart. **Not pursued.** **DECISION** (2026-12-13, the
      user): the formats allow no other read;
      [PNG and JPEG](../../modalities/image/png-jpeg.md) says so.
- [ ] A progressive JPEG over 256 MiB decoded is refused: its first scan
      holds the DC terms, which a reduced read could take, but the app's
      decoder reads sequential JPEGs only. A PNG that large is refused, as
      PNG has no reduced form.
- PNG and JPEG label masks (Cellpose's `_cp_masks.png`) are not read as
  segmentations.
- A grey or RGB PNG's transparent colour (tRNS) is not drawn transparent,
  non-square pixels (a pHYs aspect ratio) are drawn square, and APNG
  animations show their default image.
- CMYK and other four-component JPEGs, and arithmetic-coded or lossless
  ones, open only where the browser's decoder reads them, not in the app's
  own fallback decoder.

## Closed Open Items

- [x] Images over 256 MiB decoded were refused (2026-12-11). A baseline or
      extended JPEG that large is read at an eighth of its size from its DC
      terms, placed in the file's pixels, with a notice (`jpegDecodedSize`,
      `src/raster/jpegDecode.ts`; `RasterImage.reduction`). A 20,000 ×
      15,000 JPEG (88 MB, 858 MB decoded) opened in 2.0 s in headless
      Chromium from a local server and kept 18.7 MB. Unit tests compare each
      reduced pixel with the mean of libjpeg-turbo's decode of its block.

- [x] The loading list showed no percentage while the file was read
      (2026-12-11). The image dataset reports the bytes read as its load
      step, "Reading slide.png: 45% of 12.3 MB", from the worker's progress
      messages (every 4 MiB) or a main-thread read's chunks, twice a second
      at most (`throttleByteProgress`, `byteProgressText` in
      `src/data/loadProgress.ts`). `Waiting for host` still shows a stalled
      host.
- [x] An address whose name did not say PNG or JPEG was not recognised by
      its first bytes, as an unnamed TIFF is (2026-12-11). Detection's last
      step reads 12 bytes, and a PNG signature or JPEG start-of-image marker
      (`sniffRasterKind`) gives the `png` or `jpeg` kind before the TIFF
      header is tried; the image opens through the raster reader with
      `raster` in `OpenImagePyramidOptions`, the measured cells view too.
      The same one request as before for a file that is neither.
