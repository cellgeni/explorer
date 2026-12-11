# Phase 39 — CZI (Zeiss ZEN) Images

Requested 2026-12-04 as Zeiss CZI support, after a feasibility check, with
`Image 4_Stitch.czi` (a 7.25 GB LSM 700 confocal z-stack on the
webatlasdata1 bucket) as the test file; the user asked for 2D support
first. M1 built 2026-12-04; M2 (JPEG and LZW subblocks, the 3D view), asked
for next, built the same day; M4 (JPEG XR subblocks), asked for after it,
also the same day, ahead of mosaics (M3), which were built 2026-12-11.

The feasibility check sorted CZI files into three kinds. Stacks and fields
whose planes are one image each (confocal stacks, tile scans ZEN has
stitched) need only a container reader, and are M1. Mosaics (slide scans
and unstitched tile scans: overlapping frames at arbitrary positions, drawn
in order, with optional reduced copies) need tiles assembled from the
frames under them, and are M3. Most Axioscan slides store JPEG XR, which no
browser decodes; JPEG XR was dropped on 2026-06-07 (Phase 3), so it waited
for the user (M4), who revived it on 2026-12-04.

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
- **DECISION (M2):** Decode JPEG and LZW subblocks whole in the strip decode
  workers, as Zstandard ones are, following Christoph Gohlke's `czifile`:
  a JPEG subblock is a whole JPEG file, which
  decodes to red, green, blue, so it is not swapped; LZW is TIFF's LZW over
  blue-green-red pixels, like uncompressed data. A JPEG's frame header must
  give the subblock's size and samples. Lossless JPEG (compression 3,
  undocumented) and chunked compression (7, experimental) stay refused.
- **DECISION (M2):** Read a subblock whose data is exactly its pixels' size
  as raw rows whatever its compression says, as `czifile` does: some writers
  set the compression of subblocks they stored uncompressed.
- **DECISION (M2):** Give the 3D view levels the loader makes itself, since
  the file has none: the image and its halvings in x and y, down to 64
  pixels a side, each with every z plane, so the 3D view's planner picks
  the finest that fits its budget as for OME-Zarr. A level is read plane by
  plane, the whole plane, and each square of pixels averaged into a voxel as
  its rows arrive. Planes are not skipped to save reading: thinning z would
  lose structure the file has, and reading fewer rows of a plane would take
  a request per row. Colour channels have no 3D view.
- **DECISION (M2):** A volume's reads pass the band cache (using a band it
  already holds, adding none) and read the persistent cache without adding
  to it, so a 7 GB stack does not push out what the 2D view keeps.
- **DECISION (2026-12-04, user):** The 3D view can read every few planes
  instead, chosen in `Planes`; every plane stays the default. This revises
  M2's decision not to thin z: the reader already ran at the connection's
  speed (8.6 of about 9 MB/s for the test file), so fewer planes was the
  only way to read less. Strides are powers of two, so a larger stride's
  planes are among a smaller one's, and the planner takes the finest level
  that fits the fewer planes.
- **DECISION (2026-12-04, user):** Keep each plane's voxels in IndexedDB, in
  a store of their own (`cellgeni-volume-planes`, 512 MiB), so that leaving
  and reopening 3D, a reload, or another stride at the same level reads no
  plane already made, and a stopped read keeps what it finished.
- **DECISION (M2):** Key a volume by the image's position as well as its
  level and time point, so a CZI's other scene (or a BigDataViewer dataset's
  other view) is read rather than the last one shown again.
- **DECISION (M4):** Decode JPEG XR with the npm `jpegxr` package (0.3.0,
  Microsoft's jxrlib built to WebAssembly, BSD; one file
  with the WebAssembly inlined), as published: the user chose it over
  building jxrlib here with emscripten, which would have given a binary that
  can be checked against its source.
- **DECISION (M4):** Decode JPEG XR subblocks whole in the strip decode
  workers, as JPEG ones are, under TIFF's JPEG XR code (22610) in
  `decodeTiffChunkSamples`, which every TIFF path shares, so JPEG XR TIFF
  tiles reach the decoder too (none has been tried). The image must be the
  subblock's size, samples and bit depth; grey and red-green-blue images of
  8- or 16-bit samples are read, and alpha, fixed and floating-point formats
  refused.
- **DECISION (M4):** Return JPEG XR pixels red first, as imagecodecs does
  and so `czifile` takes them: jxrlib gives samples in the pixel format the
  image names, and Zeiss writes `Bgr24` as `24bppBGR` (turned) but `Bgr48`
  as `48bppRGB` (left). The loader does not swap them again.
- **DECISION (M4):** Scope: JPEG XR only. Almost every public JPEG XR CZI is
  an Axioscan mosaic, which stays refused until M3 (the user's choice).
- **DECISION (M3, 2026-12-11, Claude):** Draw a mosaic's subblocks at their
  `X` and `Y`, in their mosaic order (`M`), a later one over an earlier one,
  as libCZI draws them, with no blending of overlaps; where none is,
  nothing. Keep scenes as the `p` axis, one at a time, each from the top
  left of the box its full-resolution subblocks cover, and every scene the
  size of the largest box, as M1 drew single-frame scenes. This departs
  from the milestone's "scenes placed at their coordinates": Axioscan
  scenes lie centimetres apart on the slide, so one image of them all would
  be mostly empty glass, and loaders of one dataset keep one size across
  `p` (the minimap and the view are fitted to it).
- **DECISION (M3, 2026-12-11, Claude):** Levels are the ratios of the file's
  reduced copies, every plane's together, then doubled until one fits in a
  tile. A level a plane has no copies at is cut from the subblocks of the
  largest ratio that divides it and averaged over the pixels they cover, a
  few rows at a time; a mosaic saved without a pyramid (OpenSlide's
  `Zeiss-5-Flat.czi`) gets levels this way rather than drawing every frame
  at full resolution zoomed out. One set of levels for every scene, since
  scenes' pyramids differ (`Zeiss-5-Cropped.czi`'s second scene stops at
  8, its first at 32). A plane of one subblock with copies is drawn this way
  too; one without copies keeps M1's single level.
- **DECISION (M3, 2026-12-11, Claude):** A mosaic has no 3D view; a stack of
  single frames keeps it.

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
      [CZI](../../modalities/image/czi.md). The plane shown was checked
      against a standalone render of the subblocks' bytes.

## Delivered (M2)

- [x] JPEG subblocks (8-bit, and up to 12-bit in 16-bit pixel types),
      decoded whole in the strip decode workers and not swapped; their frame
      header checked against the subblock.
- [x] LZW subblocks, as TIFF LZW, swapped as uncompressed ones are.
- [x] Subblocks stored raw under a compression flag, read as rows.
- [x] The 3D view (`volumeLevels`, `loadVolume`): levels halved in x and y
      with every plane, block averages made as the planes are read, past the
      caches; progress per plane; a plane the file lacks is blank.
- [x] Volumes keyed by position too (`morphologyVolumePlan.ts`).
- [x] `StripBandCache.peek`, which gives a band already read without
      reading it or counting it as used.
- [x] Unit tests: LZW and JPEG frames (grey and colour, the JPEG's colours
      unswapped, a JPEG of the wrong size refused), raw frames under a
      compression flag, volume levels, full and averaged volumes (edges
      included), compressed and missing planes, the caches, aborting; the
      position in the volume key; `peek`; the JPEG frame header reader.
- [x] Checked on real files: OpenSlide's Zstd0 and Zstd1 slide previews
      (pixels against Python's own decode), an IDR stack and
      `Image 4_Stitch.czi` in 3D: see [CZI](../../modalities/image/czi.md).

## Delivered (M4)

- [x] JPEG XR subblocks (`src/codecs/jpegXr.ts`): `Gray8`, `Gray16`, `Bgr24`
      and `Bgr48`, decoded whole in the strip decode workers by the `jpegxr`
      package, the image checked against the subblock, colour returned red
      first.
- [x] Unit tests with the real WebAssembly: lossless 8- and 16-bit grey,
      `24bppBGR` (turned) and `48bppRGB` (not) fixtures written by
      imagecodecs (`src/test/fixtures/jpegxr/make_fixtures.py`), alpha and
      bytes that are not JPEG XR refused, a module that decodes again after
      a failure, sizes checked, big-endian samples, TIFF code 22610; CZI
      frames of each kind, red first, and one of the wrong size refused.
- [x] Checked on OpenSlide's `Zeiss-5-SlidePreview-JXR.czi` (`48bppRGB`) in
      the app, against imagecodecs and against the Zstd0 copy of the same
      preview; frames of the Axioscan (`24bppBGR`) and Zenodo (`Gray16`)
      mosaics decoded under Node against imagecodecs. See
      [CZI](../../modalities/image/czi.md).

## Delivered (3D reading speed)

- [x] `Planes` in the 3D view toolbar (CZI only): every plane, every 2nd,
      4th… while at least four planes are left; kept for the dataset across
      2D and 3D, and in the link as `planeStride=` (2026-12-05, user), so a
      link or reload that opens in 3D reads the planes it names. Levels list the planes they take (`planeStride`), with the
      plane spacing widened to match, and the status says which.
- [x] Planes kept by subblock position and averaging factor in their own
      IndexedDB store (`src/data/volumePlaneCache.ts`), read before the
      subblock; deleted by Clear Saved Data.
- [x] Unit tests: strided levels and reads, kept planes read again without
      requests, one of the wrong size read again, the store's keys and
      deletion, the planner's strides, the control and status.
- [x] Checked on `Image 4_Stitch.czi`: see
      [CZI](../../modalities/image/czi.md).

## Delivered (M3, 2026-12-11)

- [x] Every subblock of a plane kept, full-resolution tiles and reduced
      copies of whole, even ratios, in mosaic order (`cziImageLayout`'s
      `tiles`); copies of planes or coordinates the image does not have left
      out.
- [x] Mosaics drawn (`cziMosaic.ts`): scene boxes, subblocks at their
      coordinates in order, levels from the copies' ratios and doubled to
      one tile, levels without copies averaged over covered pixels; the
      mosaic refusal removed, and a notice instead.
- [x] Unit tests: the layout's tiles, copies and order; boxes, levels,
      pieces and averaging; a mosaic's drawing order and scenes, levels read
      from copies alone, levels averaged from tiles across a gap.
- [x] Checked in headless Chromium on OpenSlide's three Axioscan mosaics,
      both scenes, fitted and at full resolution. See
      [CZI](../../modalities/image/czi.md).

## Known Gaps

- The `jpegxr` package is one 2021 release, its WebAssembly inlined as
  base64 and not built here. The strip decode worker is a classic worker, so
  the package is bundled into it rather than loaded when needed: about
  225 KB (80 KB gzipped) more for every image dataset, compiled only on the
  first JPEG XR frame.
- Under Node (tests), the package's Emscripten glue adds `process` handlers
  for uncaught exceptions and unhandled rejections.
- The 3D view reads every plane whole, since the file has no reduced
  levels: all 7.25 GB of the test file for its two channels, unless
  `Planes` takes fewer. Converting a large stack to OME-Zarr with
  `bioformats2raw` gives it reduced levels.
- A volume's block averages are made on the main thread, a band at a time
  (about 3 million samples each for the test file), and Zstd1's low and
  high bytes are put back together there, once per subblock.
- A plane reads its subblock's header (one small request) before its pixels;
  a mosaic, each subblock's, so a fitted `Zeiss-5-Flat.czi` is 54 requests
  for 27 frames.
- Time points have no time step: the metadata's time interval is not read.
- A plane of one subblock without reduced copies has one level, so a
  zoomed-out view reads the whole plane (37 MB for the test file's two
  channels).
- A mosaic's subblocks are drawn in order, not blended where they overlap;
  scenes are not placed at their coordinates relative to one another; a
  mosaic has no 3D view.
- Real files tried: `Image 4_Stitch.czi` (uncompressed, 2 channels × 194 z
  planes), OpenSlide's `Zeiss-5-SlidePreview-Zstd0.czi` and `-Zstd1-HiLo.czi`
  (Bgr48), and idr0011's `Plate1-Blue-A-02-Scene-1-P2-E1-01.czi`
  (uncompressed, 3 channels × 21 planes), OpenSlide's
  `Zeiss-5-SlidePreview-JXR.czi` (`Bgr48` JPEG XR), and OpenSlide's
  Axioscan mosaics `Zeiss-5-JXR.czi`, `-Cropped.czi` and `-Flat.czi` (two
  scenes each). No public JPEG or LZW CZI was found (OpenSlide's and OME's
  samples are JPEG XR, Zstandard or uncompressed), so those and other
  dimensions have been tried only as synthetic files.

## Closed Open Items

- 2026-12-11: CZI mosaics (slide scans, unstitched tile scans), refused
  until then, and with them almost every JPEG XR CZI found, are read (M3).
