# BigDataViewer

Part of [Image sources](../image.md).

BigDataViewer, BigStitcher, MaMuT and ELEPHANT keep a dataset as an XML file
(SpimData) and an HDF5 file, N5 folder or OME-Zarr images it names.
`openImagePyramid` sends `.xml` URLs (not `.ome.xml`), and Zenodo's
`.xml/content` ones, to `openBdvImage` (`src/bdv/bdvLoader.ts`; the XML in
`bdvXml.ts`, the dataset in `bdvDataset.ts`, the chunk bundles in
`bdvChunkCodec.ts`, N5 blocks in `bdvN5.ts`, OME-Zarr metadata in
`bdvZarr.ts`), which reads the HDF5 file with the app's own reader
(`src/hdf5/`; see [Phase 38](../../plan/phases/38-bdv.md) for why not
h5wasm), or the N5 or OME-Zarr folder's files one by one. An `.h5` URL opens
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
  `ViewRegistrations` (each view's `ViewTransform` affines, the world side
  first, composed into one), `BasePath`, and the `ImageLoader`: `bdv.hdf5`,
  with its `hdf5` path and any `partition`s; `bdv.n5` and `bdv.n5.cloud`,
  with its `n5` folder; or `bdv.multimg.zarr`, with its `zarr` folder and a
  `zgroup` per view (BigStitcher's `setup`, `tp`, `path` and `indicies`
  attributes, or bigdataviewer-omezarr's `timepoint` and `<path>`). Paths are relative to the base path, itself relative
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
- **N5 layout** (plan 38 M3). Per setup, `setup{S}/attributes.json` gives
  each level's `downsamplingFactors` (x, y, z) and the `dataType`; each level
  is an N5 dataset, `setup{S}/timepoint{T}/s{L}`, whose `attributes.json`
  gives its `dimensions`, `blockSize`, `dataType` and `compression`, read
  once per view and level. A block is a file of its own at `{x}/{y}/{z}`
  below the level: a big-endian header (mode 0, or 1 with an element count;
  three dimensions; the block's size, x first), then its samples, big-endian,
  x fastest, raw, gzip (or zlib, `useZlib`) or Zstandard. Blocks at the far
  edges are stored smaller and padded with zeros; a block, view or level the
  host does not have (404, or S3's 403) reads as zeros. Blocks are fetched
  whole, with retries, and kept by the browser's HTTP cache, not the
  byte-range cache.
- **OME-Zarr layout** (plan 38 M3). Each view's `zgroup` is an OME-Zarr 0.4
  multiscale image in Zarr v2 below the folder: one per view, as BigStitcher
  resaves tiles (`s0-t0.zarr`), or one shared by several views, each at its
  `indicies` (its channel, then its time point), as BigStitcher-Spark fuses
  them. The group's `.zattrs` (read once per group) gives the levels, each
  level's downsampling being its `scale` over the first level's; each
  level's `.zarray` gives its shape, chunks, type and encoding. The axes
  must be time and channel axes, then `z`, `y`, `x`, each chunk one time
  point and channel deep. A chunk is fetched whole from its key (the view's
  channel and time point, then the chunk's z, y, x, joined by the array's
  `dimension_separator`); a chunk, level or view the host does not have
  reads as the array's fill value.

Each image of the dataset is presented as an OME-Zarr 0.4 store in memory
(`BdvGroupStore`) and opened by the [OME-Zarr](ome-zarr.md) loader, so levels,
z planes, time points, the [3D view](3d-view.md), auto-contrast and the share
link work as for OME-Zarr. Its multiscales have the voxel size as scale (in
µm) and a level per `resolutions` row; its axes are `t`, `p` and `c` where
there is more than one of each, then `z`, `y`, `x`. An array chunk is the
HDF5 chunk's depth and up to 512 pixels a side (8 MiB at most); its bytes
are a bundle of the HDF5 chunks under it, decoded by the `bdv-hdf5` codec.
In an N5 dataset an array chunk is an N5 block, sent to the Zarr decode
workers with its view's compression ahead of it (setups of one image may be
compressed differently) and decoded by the `bdv-n5` codec, little-endian.
In an OME-Zarr dataset an array chunk is a chunk of the view's level, as it
is stored: the image's array takes the type, compressor, filters, fill value
and order of its first view's level, so the Zarr decode workers decode it
as they decode any Zarr chunk, and a view stored differently is an error.

- **Images.** Setups with the same size, voxel size, pyramid, chunking and
  type make an image. Where the dataset has more than one (MagC's electron
  microscopy volume and its light microscopy channels), `Image` in the Image
  section chooses one, each opened as a dataset of its own (`#image=N` on the
  XML URL).
- **Channels.** Setups that differ only by `channel`, named by the channel
  attribute's name, else the setup's name. The XML holds no colours; the
  display settings BigDataViewer saves beside it, `<name>.settings.xml` (on
  Zenodo, `…/files/<name>.settings.xml/content`), give each setup's colour
  (`ConverterSetup`'s `color`, a signed ARGB integer) and range (`min`,
  `max`), and a channel takes its first setup's, written as the store's
  `omero` colour and window. A settings file the host does not have (404, or
  S3's 403) is passed over; one that cannot be read is a notice. Without one,
  channels get the viewer's own colours.
- **Tiles.** Setups that differ by tile are one image when every tile's
  registration at the first time point only scales and shifts it (as
  BigStitcher's calibration, grid and stitching transforms do) by the same
  scale, and the tiles sit at different places (`bdvMosaic.ts`; plan 38 M2).
  Each tile starts at its shift over the scale, in its own voxels, from the
  first tile's corner, rounded, in x, y and z, and a later tile is drawn over
  an earlier one where they overlap, in tile order, with a notice; overlaps
  are not blended or fused. An array chunk of the mosaic bundles the HDF5
  chunks of every tile under it, each with its own filters where the tiles'
  differ, and each level places the tiles at their shifts over its
  downsampling. Tiles turned or sheared by their registrations (another
  angle), scaled apart, unregistered, or all registered at one place (as a
  plain export leaves them) stay views, as do an N5 or OME-Zarr dataset's
  tiles.
- **Views.** Setups that differ by angle or illumination, or by tile where
  the tiles are not placed, are views,
  shown one at a time as a plane of the `p` axis, as an ND2's stage positions
  are ([ND2](nd2.md)). The picker is `Tile`, `Angle` or `Illumination` where
  only that attribute varies, else `View`, and lists the views by their
  attributes' names ("Tile 3", "Tile 0, Angle 45"); the layer summary and
  Dataset info use the same word. `p=` in the share link and `#p=N` on the
  URL keep the view. A view is shown at the origin, not at its
  registration.
- **Planes and time points.** A z-stack opens on its middle plane, with the
  voxel depth as the plane spacing; time points are the XML's, opening on the
  first. A missing view, a view the files do not hold, or a level a view
  lacks is shown as zeros.

Not read, each with a message: MoBIE's `bdv.ome.zarr` loaders, OME-Zarr
datasets in Zarr v3 (`zarr.version="ZarrV3"`) or named by an S3 bucket
(`s3bucket`), OME-Zarr axes other than time and channel then z, y, x, chunks
of more than one time point or channel, dense link storage (groups of more than 8 links in the HDF5 1.8 format or later),
extensible array and version 2 B-tree chunk indexes, LZF, Blosc, SZIP,
N-bit and floating-point scale-offset chunks, N5 blocks compressed other
than raw, gzip or Zstandard (Blosc, LZ4, XZ, bzip2), and 64-bit integer N5
or OME-Zarr samples.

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
  - Layout: 15 tiles of 2,048 × 2,048 × 5 at 1.044 × 1.044 × 20 µm,
    registered at a 2 × 2 grid of stage positions 1,843 voxels apart and five
    depths 4.5 planes apart
  - Opening (2026-12-11, headless Chromium, the built app): one mosaic of
    3,891 × 3,891 × 23, fitted, in 3.0 s, 30 requests, 5.0 MB. The tissue
    does not run on across the tiles' edges where they overlap, as it would
    were the stage's y the camera's: the registrations are the stage
    positions as the file gives them
  - Before (2026-12-03, one tile at a time): 1.6 s, 12 requests; Tile 8 from
    `Tile`: 0.8 s, 8 requests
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
- BigStitcher-Spark's example data on Janelia's public bucket,
  `https://janelia-bigstitcher-spark.s3.amazonaws.com/IP/dataset.xml`
  (`bdv.n5.cloud`; 2026-12-11, headless Chromium, the built app)
  - Layout: Seven angles, 0° to 270°, of a Drosophila embryo, 1,388 × 1,040
    × 81 to 102 at 0.731 × 0.731 × 2 µm, uint8, Zstandard blocks of 128 ×
    128 × 64, four levels, two time points (18 and 30). The angles of the
    same size share an image, so `Image` lists five images, each named
    "Channel 0"
  - Opening: 1.6 s, 49 requests, 1.7 MB; zoomed to full resolution, 24 more
    requests, 5.3 MB; time point 2 (`#t=1`): 1.6 s, 51 requests. Rows either
    side of a block edge match the blocks decoded in Node
- BigStitcher-Spark's example data on Janelia's public bucket,
  `https://janelia-bigstitcher-spark.s3.amazonaws.com/Stitching/dataset.xml`
  (`bdv.multimg.zarr`, a group per view; 2026-12-11, headless Chromium, the
  built app)
  - Layout: Six tiles in three channels, 512 × 512 × 86, uint8, Zstandard
    chunks of 128 × 128 × 64, two levels; the voxel size is in "pixels"
  - Opening: Tile 3, fitted: 2.2 s to the image, 6.2 s to the last
    response, 103 requests, 29.9 MB (each tile's 18 groups and arrays, then
    whole chunks 64 planes deep). Tiles read through the loader match the
    chunks decoded in Node
- The same bucket's `Stitching/dataset-fused-cloud.xml` (`bdv.multimg.zarr`,
  three views at channel indices 0 to 2 of one fused image,
  `woodshole.ome.zarr`)
  - Layout: 977 × 1,426 × 88 at 1 × 1 × 3 µm, three channels, uint8,
    Zstandard chunks of 128 × 128 × 128, four levels
  - Opening: 1.5 s to the image, 5.8 s to the last response, 87 requests,
    25.8 MB
- BioImage Archive
  [S-BIAD1682](https://www.ebi.ac.uk/biostudies/BioImages/studies/S-BIAD1682)
  `Movie1/dataset.xml`
  - Layout: Partitioned, a file per time point; two channels, 269 z planes,
    1,010 time points
  - Opening: 12 s, 133 requests
  - Then: Time point 1,001 (another partition file): 23.6 s, 94 requests,
    EBI still slow

## Source Files

- `src/bdv/bdvLoader.ts`, `bdvDataset.ts`, `bdvXml.ts`, `bdvMosaic.ts`,
  `bdvChunkCodec.ts`, `bdvUrl.ts`: BigDataViewer datasets as OME-Zarr stores,
  the XML and display settings, tiles placed by registrations, chunk bundles
- `src/bdv/bdvN5.ts`: N5 level attributes, block paths, and blocks decoded
  for the `bdv-n5` codec
- `src/bdv/bdvZarr.ts`: OME-Zarr multiscales, level arrays and chunk keys
- `src/hdf5/hdf5File.ts`, `hdf5Format.ts`, `hdf5Filters.ts`,
  `hdf5HttpSource.ts`: HDF5 reading over range requests, chunk filters

## Known Limitations

- BigDataViewer: tiles are placed only by registrations that shift them,
  drawn in order rather than fused; angles and illuminations are shown one
  at a time, not placed by their registrations
  ([Phase 38](../../plan/phases/38-bdv.md)); an N5 or OME-Zarr dataset's
  tiles are not placed; MoBIE's `bdv.ome.zarr` is not read, nor OME-Zarr in
  Zarr v3. Images are named by their channels
  alone, so angles of different sizes repeat a name in `Image`. A time step
  of an HDF5 dataset reads the time point's groups one after another before
  its chunks (about ten small reads), and a z plane reads whole chunks
  (blocks, in N5), as deep as the file's chunks: 64 or 128 planes in
  BigStitcher's OME-Zarr.
