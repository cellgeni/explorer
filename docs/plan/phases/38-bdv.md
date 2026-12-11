# Phase 38 — BigDataViewer (BDV) Datasets

Requested 2026-12-03 as support for BigStitcher HDF5 files, then narrowed to
the BigDataViewer XML + HDF5 layout BigStitcher, Fiji's BigDataViewer, and
MaMuT/ELEPHANT write, with no gallery example. M1 built 2026-12-03; M2's
tiles placed by their registrations and `.settings.xml` colours built
2026-12-11; M3's N5 datasets (`bdv.n5`, `bdv.n5.cloud`) and OME-Zarr datasets
(`bdv.multimg.zarr`) built 2026-12-11.

The first file offered, BioImage Archive S-BIAD4427's `Cam_short_00000.lux.h5`,
is a Luxendo `.lux.h5` (raw camera stacks), not BDV; Luxendo files are not
in this phase.

## Product Decisions

- **DECISION:** Open a BDV dataset by its XML (SpimData 0.2), as BigDataViewer
  does: the XML holds the view setups, their channel, tile, angle and
  illumination attributes, voxel sizes, timepoints, missing views and the
  HDF5 file (and partitions); the HDF5 holds each setup's `resolutions`,
  `subdivisions` and `t{TTTTT}/s{SS}/{level}/cells`. An `.xml` URL is a BDV
  dataset unless it is `.ome.xml`; Zenodo's `.xml/content` form too.
- **DECISION:** Read HDF5 with a reader written for the app (`src/hdf5/`),
  not h5wasm: only the structures BDV writers use are needed (symbol-table
  and link-message groups, version 1 B-trees, fixed array, single-chunk and
  implicit chunk indexes, attributes, global heap strings), and reading them
  directly lets the chunk index be walked by batched range requests, in
  parallel and through the byte-range cache, where h5wasm's lazy files read
  one block at a time, synchronously, in a worker.
- **DECISION:** Present each BDV image as an OME-Zarr 0.4 store in memory
  (`BdvGroupStore`) and open it with the OME-Zarr loader, so tiles, z planes,
  time points, the 3D view, auto-contrast and the share link work as for
  OME-Zarr. An array chunk is the HDF5 chunk's depth and up to 512 pixels a
  side (8 MiB at most); its bytes are a bundle of the HDF5 chunks under it,
  decoded by a `bdv-hdf5` codec in the Zarr decode workers.
- **DECISION:** Decode the filters BDV writers use: deflate, shuffle,
  Fletcher-32, and integer scale-offset (alone or before deflate in the
  three BioImage Archive studies tried, and in ELEPHANT's demo). Other
  filters (LZF, Blosc, SZIP, N-bit, floating-point
  scale-offset) are refused with their names.
- **DECISION:** Decode Zstandard chunks too (2026-12-04): the HDF Group's
  registered plugin filter 32015, which `hdf5plugin.Zstd()` and the H5Zzstd
  plugin write, each chunk one or more Zstandard frames. They are decoded
  with fzstd, which is pure JavaScript and synchronous like the other
  filters, needs no WebAssembly (nor `'unsafe-eval'`), and was already in the
  bundle through hyparquet-compressors.
- **DECISION:** Take the cell type from the setup's `dataType` attribute, and
  without it read int16 as uint16, as BigDataViewer does (its "legacy int16"
  rule): older writers stored uint16 data as int16.
- **DECISION:** Group setups into images by size, voxel size, pyramid,
  chunking and type. Within an image, setups that differ only by channel are
  its channels; the other attributes (tile, angle, illumination) make views,
  shown one at a time on a plane axis (`p`) as an ND2's stage positions are.
  The picker is named after what varies: `Tile`, `Angle` or `Illumination`
  when only that attribute varies, else `View`. Images that differ in size
  (MagC's EM volume and its light-microscopy channels) are separate images,
  chosen with `Image` in the Image section as an NDPI's macro image is, each
  opening as a dataset of its own (`#image=N`).
- **DECISION:** Keep channel colours unset: the XML carries none, and
  `.settings.xml` (BigDataViewer's display settings) is not read in M1.
  Revised by M2 below.
  Channel names come from the channel attribute's name, else the setup's
  name.
- **DECISION:** Open an `.h5` URL too, as BigDataViewer's HDF5 file: through
  the `<name>.xml` beside it when that XML names the file, else from the
  file's own `s{SS}` and `t{TTTTT}` groups, each setup a channel and the scale
  in pixels, with a notice (2026-12-04). An `.h5` is told from a 10x
  feature-barcode matrix by its root groups only; other `.h5` files are not
  recognised and go on to folder detection, as before (the user's call).
- **DECISION:** Read files the XML names only on the XML's own host, over
  http(s), as OME companion files are: the names come from the file. A path
  on the writer's disk (`type="absolute"`) is looked for beside the XML,
  with a notice.
- **DECISION:** Read the HDF5 metadata in 64 KiB blocks, the first 256 KiB
  with a `HEAD` alongside for the size (the BioImage Archive and Zenodo hide
  `Content-Range`); block runs asked for in the same turn of the event loop
  (a B-tree level's nodes) share a request when a block or less apart.

- **DECISION (M2, 2026-12-11, Claude):** Draw an image's tiles as one when
  every tile's registration at the first time point only scales and shifts
  it, by one scale, and the tiles sit at different places: each at its shift
  over the scale, in its own voxels, rounded, in x, y and z, a later tile in
  tile order over an earlier one, with no fusion or blending. The mosaic is
  built in the virtual OME-Zarr store, an array chunk bundling every tile's
  HDF5 chunks under it (a pipeline per entry where tiles' filters differ),
  so levels, planes, time points and the 3D view work as before. Shifts in z
  are applied: the OMERO BDV test (Zenodo 8060528) is a 2 × 2 grid at five
  depths 4.5 planes apart, which only a 3D mosaic shows. Tiles registered at
  one place (a plain export) stay views, as do angles and illuminations,
  whose registrations turn them: placing turned views needs resampling,
  which the chunk bundles cannot do. The first time point's registrations
  place every time point.
- **DECISION (M2, 2026-12-11, Claude):** Read `<name>.settings.xml` beside
  the XML, as BigDataViewer saves it: each channel takes its first setup's
  colour and range, written as the store's `omero` channel. A missing file
  (404, or S3's 403) is passed over, an unreadable one is a notice.
- **DECISION (M3, 2026-12-11, Claude):** Read `bdv.n5` and `bdv.n5.cloud`
  datasets, BigStitcher's N5 output, with a reader written for the app
  (`bdvN5.ts`): N5 is a JSON file per group and level and a file per block,
  little enough to read directly, and zarrita has no N5 store. Each image is
  presented through the same virtual OME-Zarr store, an array chunk per N5
  block, so levels, planes, time points and the 3D view work as for HDF5; the
  block is decoded in the Zarr decode workers by a `bdv-n5` codec (raw, gzip
  or zlib with fflate, Zstandard with fzstd, both already bundled). Each
  block travels with its view's compression, since the setups of one image
  may be compressed differently. Levels come from the setup group's
  `downsamplingFactors`, as BigDataViewer's N5 loader reads them; a level,
  view or block the folder lacks (404, or S3's 403) reads as zeros. Tiles are
  not placed, as the mosaic's chunk bundles are made of HDF5 chunks; they
  stay views. Blosc, LZ4, XZ and bzip2 blocks and 64-bit integer samples are
  refused with their names.
- **DECISION (M3, 2026-12-11, Claude):** Read BigStitcher's OME-Zarr
  datasets by the loader name BigStitcher writes, `bdv.multimg.zarr`
  (multiview-reconstruction's AllenOMEZarrLoader, and bigdataviewer-omezarr's
  older form): the plan's "`bdv.ome.zarr`" was a placeholder, and
  `bdv.ome.zarr` is MoBIE's loader, a different layout, left out until asked
  for. Each view's `zgroup` is an OME-Zarr multiscale image, alone or shared
  with other views at its `indicies` (channel, then time point, as
  BigStitcher reads them). Chunks are read as stored: the image's array in
  the virtual store takes the first view's type, compressor, filters, fill
  value and order, so the Zarr decode workers' codecs decode them with no
  codec of the viewer's own, and a view stored differently is an error
  rather than a guess. Levels come from the multiscales' `scale`, over the
  first level's, as BigStitcher reads them. Zarr v2 only (Zarr v3, which
  BigStitcher marks `zarr.version="ZarrV3"`, is refused); an S3 bucket
  (`s3bucket`) is refused, as files must be on the XML's host; axes other
  than time and channel then z, y, x, and chunks across time points or
  channels, are refused. Tiles stay views, as for N5.

## Delivered (M3: OME-Zarr, 2026-12-11)

- [x] `bdv.multimg.zarr` image loader: the `zarr` folder and both forms of
      `zgroup`; each group's multiscales and each level's array read once;
      chunks by key, with the view's channel and time indices; Diagnose
      Dataset reads the first view's `.zattrs`.
- [x] Unit tests: multiscales, levels' downsampling, arrays and their
      refusals, encodings compared, chunk keys and their indices, the XML's
      two forms and Zarr v3 marker, and a two-channel image shared by two
      views (big-endian, Zstandard, `/` keys, a fill value) read through the
      loader chunk by chunk.
- [x] Checked on BigStitcher-Spark's `Stitching/dataset.xml` (a group per
      view) and `Stitching/dataset-fused-cloud.xml` (one fused image) on
      Janelia's bucket in headless Chromium. See
      [BigDataViewer](../../modalities/image/bigdataviewer.md).

## Delivered (M3: N5, 2026-12-11)

- [x] `bdv.n5` and `bdv.n5.cloud` image loaders: the `n5` folder from the
      XML, setup attributes, level attributes per view and level (cached),
      blocks by path; Diagnose Dataset reads the folder's `attributes.json`.
- [x] Blocks decoded in the Zarr decode workers (`bdv-n5` codec): modes 0
      and 1, raw, gzip, zlib and Zstandard, big-endian samples of 8, 16 and
      32 bits and 32- and 64-bit floats, edge blocks padded, missing blocks
      as zeros.
- [x] Unit tests: level attributes and their refusals, each compression on
      an edge block, mode 1, block paths, the compression carried with a
      block, and a two-channel N5 dataset (Zstandard and gzip) read through
      the loader block by block, levels and a missing block included.
- [x] Checked on BigStitcher-Spark's `IP/dataset.xml` on Janelia's bucket in
      headless Chromium: seven angles, two time points. See
      [BigDataViewer](../../modalities/image/bigdataviewer.md).

## Delivered (M2: Tiles And Settings, 2026-12-11)

- [x] `ViewRegistrations` read, each view's transforms composed
      (`multiplyAffines`); tiles placed when their registrations only shift
      them (`bdvMosaic.ts`), as one image of every tile, in x, y and z, with a
      notice; mosaic chunk bundles with a filter pipeline per entry.
- [x] `.settings.xml` colours and ranges as the channels' (`omero` colour
      and window), Zenodo's `/content` form included.
- [x] Unit tests: affines composed in order, placement and its refusals,
      levels and chunks of a mosaic, settings parsing and their URL, a
      two-tile mosaic of the tiny fixture shifted in x, y and z with
      different filters per tile and a saved colour.
- [x] Checked on Zenodo 8060528 in headless Chromium: 15 tiles as one
      3,891 × 3,891 × 23 image. See
      [BigDataViewer](../../modalities/image/bigdataviewer.md).

## Delivered (M1)

- [x] `.xml` and Zenodo `.xml/content` URLs detected as image-only datasets
      (`imageKind: 'bdv'`), in manifests and by URL; BDV in
      `Diagnose Dataset` (the XML, then a range check on the HDF5 file it
      names).
- [x] HDF5 reader (`src/hdf5/`): superblocks 0 to 3, object headers 1 and 2
      with continuations, symbol-table and link-message groups, version 1
      B-trees for groups and chunks, fixed array (paged too), single-chunk and
      implicit chunk indexes, fill values, attributes with fixed and
      variable-length strings, small datasets read whole.
- [x] Filters: deflate, shuffle, Fletcher-32, integer scale-offset (with the
      fill value marker), chunks that skip filters (filter mask), unfiltered
      edge chunks. Zstandard (plugin filter 32015) since 2026-12-04, tested on
      `zstd.h5` (hdf5plugin's H5Zzstd, alone and after shuffle, chunks of two
      Zstandard blocks).
- [x] XML: view setups and their attributes and names, voxel sizes and units,
      timepoints (range, pattern, list), missing views, the base path, the
      HDF5 file and partitions (with mapped timepoints and setups).
- [x] Images as OME-Zarr: channels, views (`Tile`, `Angle`, `Illumination`
      or `View`, by name), z planes (from the middle), time points, pyramid
      levels from `resolutions`, scale from the voxel size; the 3D view;
      missing views and chunks never written shown as zeros; `#image=`,
      `#c=`, `#z=`, `#t=` and `#p=` on the URL; `p=` in the share link; "15
      tiles" in Dataset info.
- [x] `.h5` and Zenodo `.h5/content` URLs: through the XML beside the file,
      or from the file alone (`Hdf5File.members` lists its groups); other
      HDF5 files go on to folder detection. An image-only dataset's notices
      from opening its first image now reach Data access notes
      (`imageNotices()`); before, only those of its other channels did, so a
      single-channel image's were lost (ND2's and TIFF's too).
- [x] Unit tests on files written by the HDF5 library through h5py
      (`src/test/fixtures/bdv/make_bdv_fixtures.py`): every format and index
      above, each filter, partly written datasets, many-node root groups,
      batched metadata reads, the XML forms, the codec, the loader, the
      wording of the views.
- [x] Checked in the app (built, in the desktop app's browser) on four
      Zenodo deposits and two BioImage Archive studies: see
      [BigDataViewer](../../modalities/image/bigdataviewer.md).

## Next Milestones

- **M2 (rest).** Angles placed by their registrations, which turn them:
  resampled views, or the views drawn turned.
- **M3 (rest).** MoBIE's `bdv.ome.zarr` loaders and Luxendo `.lux.h5`
  stacks, if asked for.

## Known Gaps

- [ ] Angles and illuminations are shown one at a time, not placed by
      their registrations (M2, rest).
- Placed tiles are drawn in tile order, a later one over an earlier one, not
  fused or blended; the first time point's registrations place every time
  point. Zenodo 8060528's registrations are its stage positions, and its
  tissue does not run on across the tiles' edges.
- [ ] N5 and OME-Zarr datasets' tiles are not placed by their
      registrations: they stay views, one at a time (M3).
- MoBIE's `bdv.ome.zarr` datasets, OME-Zarr in Zarr v3, and OME-Zarr named
  by an S3 bucket are refused.
- [ ] Images are named by their channels alone, so a dataset whose angles
      differ in size (Janelia's `IP/dataset.xml`: seven angles in five
      images) lists the same name ("Channel 0") several times in `Image`.
- N5 blocks compressed with Blosc, LZ4, XZ or bzip2, and 64-bit integer N5
  samples, are refused. N5 blocks go through the browser's HTTP cache, not
  the byte-range cache.
- An `.h5` opened without its XML has no voxel size, channel names, or tile
  and angle attributes: each setup is a channel, and the scale bar counts
  pixels. Its root group is listed whole, which on a file of many time
  points means reading every symbol node of the root.
- HDF5 structures BDV writers do not use are refused with a message: dense
  link storage (groups of more than 8 links in files written in the HDF5 1.8
  format or later; BDV's Java writers use the older format), extensible array and version 2 B-tree chunk indexes,
  external links (partition files are found from the XML instead).
- Floating-point scale-offset, LZF, Blosc, SZIP and N-bit chunks are refused.
- A time step reads the time point's groups (about ten small reads, one after
  another, from the root group to the cells): 1.2 s from Zenodo before any
  chunk. Play's prefetch hides it while playing.
- A z plane reads whole HDF5 chunks, as deep as the file's chunks
  (`subdivisions`), so a plane costs that many planes' bytes.
- Zenodo answers a burst of about 130 requests with 429s; they are retried
  (after `Retry-After` where the page can read it), which stalls tile loading
  for a while. No 429 was seen while checking the four Zenodo deposits, but stepping
  through time points of a large deposit quickly could meet one.
- Real files tried: see
  [BigDataViewer](../../modalities/image/bigdataviewer.md). BioImage Archive
  S-BIAD332 (96 setups) was not opened: EBI refused connections while this was
  checked.

## Closed Open Items

- 2026-12-11: tiles placed by their registrations, and `.settings.xml`
  colours and ranges read (M2); angles remain.
- 2026-12-11: `bdv.n5` and `bdv.n5.cloud` datasets read (M3); `bdv.ome.zarr`
  remains.
- 2026-12-11: BigStitcher's OME-Zarr datasets (`bdv.multimg.zarr`) read
  (M3), closing the OME-Zarr item; MoBIE's `bdv.ome.zarr` is left until
  asked for.
