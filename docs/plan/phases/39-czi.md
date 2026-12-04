# Phase 39 — CZI (Zeiss ZEN) Images

Requested 2026-12-04 as Zeiss CZI support, after a feasibility check, with
`Image 4_Stitch.czi` (a 7.25 GB LSM 700 confocal z-stack on the
webatlasdata1 bucket) as the test file; the user asked for 2D support
first. M1 built 2026-12-04.

The feasibility check sorted CZI files into three kinds. Stacks and fields
whose planes are one image each (confocal stacks, tile scans ZEN has
stitched) need only a container reader, and are M1. Mosaics (slide scans
and unstitched tile scans: overlapping frames at arbitrary positions, drawn
in order, with optional reduced copies) need tiles assembled from the
frames under them, and are M2. Most Axioscan slides store JPEG XR, which no
browser decodes; JPEG XR was dropped on 2026-06-07 (Phase 3), so it waits
for the user (M3).

## Product Decisions

- **DECISION:** Read CZI with a loader of its own (`src/czi/`), written for
  the app from Zeiss's published layout as libCZI reads it, not ported: no
  JavaScript CZI reader was found, and libCZI has no browser build.
- **DECISION (M1):** Open files whose every channel, z plane, time point and
  scene is one full-resolution subblock; refuse mosaics with a message that
  names stitching in ZEN or conversion to OME-Zarr. Reduced copies are left
  out, and other dimensions (phase, rotation, illumination, view, block) are
  read at their first coordinate, with a notice.
- **DECISION (M1):** Read uncompressed subblocks in bands of whole rows, as
  ND2 frames are (the same band size and cache), and decode Zstandard
  subblocks (Zstd0, Zstd1) whole in the strip decode workers, through
  geotiff's Zstandard decoder, which the TIFF reader already ships. JPEG,
  JPEG XR and LZW subblocks are refused.
- **DECISION (M1):** Read a subblock's own header (288 bytes) before its
  pixels, since the directory does not give the size of a subblock's
  metadata, which comes before them. The header is kept with the bands and
  in the byte-range cache.
- **DECISION (M1):** Take channel names, dyes, colours and display windows
  from the file. A window is `DisplaySetting`'s `Low` and `High` times the
  pixel type's maximum, as libCZI defines them; a colour is `#AARRGGBB` or
  `#RRGGBB`, read as Bio-Formats reads it (libCZI's parser fails on six
  digits). The name is the channel's `Name`, with its dye in brackets when
  the file gives one that differs; both are the file's.
- **DECISION (M1):** Make scenes the position axis (`p`), named `Scene`,
  as BigDataViewer views are; a scene smaller than the largest is drawn from
  the top left rather than at its stage coordinates.
- **DECISION (M1):** Share the range reads and the `#c=`/`#z=`/`#t=`/`#p=`
  selections with the ND2 reader (`src/data/rangeFileReads.ts`,
  `planeSelection.ts`), moved there from `nd2Loader.ts` unchanged.

## Delivered (M1)

- [x] `.czi` URLs, and Zenodo's `.czi/content` ones, detected as image-only
      datasets (`imageKind: 'czi'`), in manifests and by URL; CZI in
      `Diagnose Dataset`; CZI files as custom image layers through
      `openImagePyramid`.
- [x] The container: file header, directory (`DV` entries), subblock
      headers, metadata segment; multi-file CZIs refused.
- [x] Planes by channel, z, time and scene (`cziImageLayout`), mosaics
      counted and refused, pyramid copies left out, other dimensions at their
      first coordinate.
- [x] `Gray8`, `Gray16`, `Bgr24` and `Bgr48` pixels, uncompressed, Zstd0,
      and Zstd1 with or without its low/high byte split; colour pixels turned
      red-green-blue as tiles are cut.
- [x] The metadata XML: pixel size and z step, significant bits, channel
      names, dyes, colours and windows, scene names; unparseable XML opens
      with defaults and a notice.
- [x] Opening in 4 to 6 range requests: the header with a `HEAD` for the
      size, then the directory and metadata together, each read 256 KiB ahead
      of its header.
- [x] Unit tests on synthetic files (`src/test/cziFixtures.ts` writes them,
      Zstandard with `node:zlib`): the container, the metadata, the layout,
      opening request counts, tiles per channel and plane, shared bands,
      subblock metadata, both Zstandard forms, colour, scenes, missing
      planes, long directories, hidden `Content-Range`, and the refusals.
- [x] Checked in headless Chromium with the GPU on `Image 4_Stitch.czi`: see
      [CZI](../../modalities/image.md#czi). The plane shown was checked
      against a standalone render of the subblocks' bytes.

## Next Milestones

- **M2.** Mosaics: tiles assembled from the subblocks under them, in their
  `M` order, using the reduced copies for zoomed-out levels (factor 2 or 3,
  as the file has them); scenes placed at their coordinates. JPEG subblocks.
- **M3.** JPEG XR (Axioscan slides), if the user revives it: the npm
  `jpegxr` package (jxrlib in WebAssembly) is the only candidate found, and
  is untested for 16-bit and 48-bit pixels and for speed.
- **3D.** The 3D view for CZI (and ND2) z-stacks needs a volume small enough
  for its voxel budget, which a stack without reduced levels can only give
  by reading every plane: 7.25 GB for the test file, about 13 minutes at the
  9 MB/s measured to its bucket. Converting such a stack to OME-Zarr with
  `bioformats2raw` gives the 3D view now.

## Known Gaps

- [ ] CZI mosaics (slide scans, unstitched tile scans) and JPEG subblocks are
      refused (M2).
- [ ] JPEG XR CZI files are refused (M3, needs the user's decision).
- [ ] No 3D view for CZI z-stacks (see Next Milestones).
- Zstd1's low and high bytes are put back together on the main thread, once
  per subblock.
- A plane reads its subblock's header (one small request) before its pixels.
- Time points have no time step: the metadata's time interval is not read.
- There are no reduced levels, so a zoomed-out view reads the whole plane
  (37 MB for the test file's two channels).
- Real files tried: `Image 4_Stitch.czi` only (uncompressed, 2 channels ×
  194 z planes, no scenes). Zstandard, colour, scene and other-dimension
  files have been tried only as synthetic files.
