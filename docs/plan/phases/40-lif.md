# Phase 40 — LIF (Leica LAS X) Images

Requested 2026-12-06 as Leica LIF support, after a survey of public data for
seven candidate formats found LIF the only one with enough deposits to
justify a reader (95 Zenodo deposits with 593 LIF files, 533 of them CC BY;
Leica named in 376 BioImage Archive studies, against 469 for Zeiss and 323
for Nikon). The user asked for LIF first, then NumPy files for imported
segmentations. M1 built 2026-12-06.

A survey of the smallest LIF file of each of the 95 deposits (1,283 images)
set the scope: every file is version 2; 56 % of the images are single
planes and 40 % z-stacks, 53 are time series, 20 tile scans and 6 lambda
scans; 39 are colour camera images; 60 images in 2 files are FLIM results
of floating-point or 32-bit samples.

## Product Decisions

- **DECISION:** Read LIF with a loader of its own (`src/lif/`), written for
  the app from the layout Christoph Gohlke's `liffile` and Bio-Formats'
  `LIFReader` read, not ported: no JavaScript LIF reader was found.
- **DECISION (M1):** Find an image's pixels from the XML alone: memory
  blocks follow one another in the order of the XML's element tree
  (`Children/Element`), so a block starts after the headers and sizes of
  those before it. One read of the block's header checks the place (its id
  and size); a block not there is found by walking the headers from the
  first, one request a block. The order held in all 94 complete files of the
  95 surveyed (the second, middle and last blocks of each read where the
  order puts them); `liffile` and Bio-Formats walk every header instead,
  which over HTTP is one request a block (up to 80 images a file here).
  Elements nested in attachments (ROI sets) are not in the tree and have no
  block.
- **DECISION (M1):** Place samples by each dimension's and channel's
  `BytesInc`, whatever their order, and cut tiles with `cutChannelTile`
  (moved from `nd2Loader.ts` to `src/data/rowBands.ts` unchanged): channels
  planar, interleaved in each pixel or row, and rows padded all read the
  same way. Channels that share rows read the whole rows, from the plane's
  start, so one band serves every channel.
- **DECISION (M1):** Show a file's images one at a time, each a dataset of
  its own at `#image=N` (its index among the file's `Data/Image` elements in
  the tree's order), listed in `Image` (`imageChoices`) by their path below
  the project, as BigDataViewer images are. The URL without `#image=` opens
  the first image the viewer can show, and images it cannot show are left
  out of `Image` and named in a notice, so one FLIM result does not stop a
  file.
- **DECISION (M1):** Take colours from `LUTName` as Bio-Formats maps them
  (`Red`, `Green`, `Blue`, `Cyan`, `Magenta`, `Yellow`, `Gray` as white);
  other tables take the default colours. Names from the channel's `DyeName`
  property, else the confocal settings' `MultiBand` dye names when they name
  as many as there are channels (as `liffile` does), with a leading `Leica/`
  dropped; else `Channel N`. The contrast range is the significant bits
  (`Resolution`). No name or colour is guessed beyond the file's.
- **DECISION (M1):** Three channels tagged red, green and blue whose samples
  sit next to one another in each pixel are one RGB channel; samples stored
  blue first are turned red first as tiles are cut, as `liffile` turns them.
- **DECISION (M1):** Pixel size and z step are `Length` over one fewer
  elements, in metres, as `liffile` and Bio-Formats take them (from the first
  element's centre to the last's); 1 µm per pixel with a notice otherwise. A
  time series takes T's step when T is in seconds.
- **DECISION (M1):** A tile scan's tiles are the `p` axis (`Tile`), shown one
  at a time with a notice, as BigDataViewer tiles and CZI scenes are; LAS X
  saves a stitched copy (`Mosaic Merge`) as another image of the file. Other
  dimensions (lambda scans, rotations, loops) are read at their first
  element, with a notice.
- **DECISION (M1):** Give z-stacks the 3D view CZI has (levels the loader
  makes, `Planes`, kept planes), with the levels, the plane reads and the
  block averages moved from `cziLoader.ts` to `src/data/stackVolume.ts`
  unchanged.
- **DECISION (M1):** Read the 3D view's small planes (up to 1 MiB) through
  8 MiB windows of the file, aligned to multiples of 8 MiB and kept in their
  own 96 MiB cache, read once for every plane and channel they hold, five
  read ahead, when the windows hold at most four times the bytes the planes
  take. Plane by plane, a 41-plane stack of three 512 × 512 channels was 123
  requests in 14 s, and Zenodo answered the last with `429 Too Many
Requests` (133 a minute); through windows it is 8.
- **DECISION (M1):** Refuse, image by image: floating-point samples (FLIM
  lifetimes), samples of more than 16 bits, samples packed in bits, line
  scans (XZ, XT), and images whose memory block is smaller than their
  dimensions or lies past the end of the file. LOF, XLIF, XLEF and XLCF
  (LAS X's folder formats, whose images are other files) are out of scope.

## Delivered (M1)

- [x] `.lif` URLs, and Zenodo's `.lif/content` ones, detected as image-only
      datasets (`imageKind: 'lif'`), in manifests and by URL; LIF in
      `Diagnose Dataset`; LIF files as custom image layers through
      `openImagePyramid`.
- [x] The container: the header, the XML in UTF-16LE (the first 1 MiB, then
      the rest), memory block headers of version 1 and 2 files, block
      places from the tree's order checked by one read, the walk when they
      are not there, trailing zeros, cut-short files.
- [x] The XML: the tree's images and paths, dimensions and channels, dye
      names from channel properties and confocal settings.
- [x] Sample places from `BytesInc`: planar, pixel-interleaved and
      row-interleaved channels, padded rows, z, time and tiles; RGB groups
      blue or red first; 8-bit and 9- to 16-bit samples.
- [x] Images (`#image=`, `Image`), channels (`#c=`), z planes, time points
      with their step, tiles as positions (`#p=`); notices for a missing
      pixel size, dimensions read at their first element, tile scans and the
      images left out.
- [x] The 3D view: levels, plane strides, kept planes, small planes through
      shared windows read ahead; volumes keyed by `#image=` too
      (`morphologyVolumePlan.ts`).
- [x] Unit tests on synthetic files (`src/test/lifFixtures.ts` writes them):
      the container, the XML, the layouts and refusals, opening request
      counts, tiles per channel and plane, shared bands, RGB, interleaved
      channels, time and tiles, images and `#image=`, images left out, the
      walk, a long XML, a cut-short file, hidden `Content-Range`, volume
      levels, averaged and kept volume planes, windows shared by channels.
- [x] Checked on real files: 276 samples of 34 images in nine Zenodo files
      against `liffile`, an RGB snapshot with padded rows, and a plane past
      4 GiB in a 4.5 GB file; timings in headless Chromium. See
      [LIF](../../modalities/image.md#lif).

## Next Milestones

- **M2.** Tile scans stitched: tiles placed by `TileScanInfo` (`FieldX`,
  `FieldY`, `PosX`, `PosY`, with `FlipX`, `FlipY` and `SwapXY`), overlaps
  drawn in order, as one image.

## Known Gaps

- [ ] Tile scans are shown one tile at a time, not stitched (M2).
- [ ] A slide-sized single plane has no reduced levels: Zenodo 14933318's
      `Normal 4_1a.lif` (25,371 × 35,053 RGB, 2.67 GB) needs every row
      zoomed out, and its first tiles took about 90 s from Zenodo.
- Time points have their step but not their time stamps (`TimeStampList`).
- FLIM images (floating-point lifetimes, intensity sums of 32 bits) and raw
  photon data are not shown; LOF, XLIF, XLEF and XLCF files are not read.
- Zenodo sends `X-RateLimit-Reset` but no readable `Retry-After`, so a
  `429` is retried on the fetch helper's own back-off, which a minute's
  limit outlasts; large planes are read slowly enough not to reach it.
- Real files tried: the nine of the `liffile` check (Zenodo 3896128,
  5011513, 14976703, 19055391, 16316945, 7509202, 7607772, 23474545,
  15105505), `Cortex_YFP_BABBObjektiv-2.lif` (14188256) and
  `Normal 4_1a.lif` (14933318). No version 1 file was found; version 1
  headers are tried on synthetic files only.
