# BigDataViewer

Part of [Image sources](../image.md).

BigDataViewer, BigStitcher, MaMuT and ELEPHANT keep a dataset as an XML file
(SpimData) and an HDF5 file it names. `openImagePyramid` sends `.xml` URLs
(not `.ome.xml`), and Zenodo's `.xml/content` ones, to `openBdvImage`
(`src/bdv/bdvLoader.ts`; the XML in `bdvXml.ts`, the dataset in
`bdvDataset.ts`, the chunk bundles in `bdvChunkCodec.ts`), which reads the
HDF5 file with the app's own reader (`src/hdf5/`; see
[Phase 38](../../plan/phases/38-bdv.md) for why not h5wasm). An `.h5` URL opens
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
(`BdvGroupStore`) and opened by the [OME-Zarr](ome-zarr.md) loader, so levels,
z planes, time points, the [3D view](3d-view.md), auto-contrast and the share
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
  are ([ND2](nd2.md)). The picker is `Tile`, `Angle` or `Illumination` where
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

## Source Files

- `src/bdv/bdvLoader.ts`, `bdvDataset.ts`, `bdvXml.ts`, `bdvChunkCodec.ts`,
  `bdvUrl.ts`: BigDataViewer datasets as OME-Zarr stores, the XML, chunk
  bundles
- `src/hdf5/hdf5File.ts`, `hdf5Format.ts`, `hdf5Filters.ts`,
  `hdf5HttpSource.ts`: HDF5 reading over range requests, chunk filters

## Known Limitations

- BigDataViewer: views are shown one at a time, not placed by their
  registrations, and `.settings.xml` colours and ranges are not read
  ([Phase 38](../../plan/phases/38-bdv.md) M2). A time step reads the time
  point's groups one after another before its chunks (about ten small reads),
  and a z plane reads whole HDF5 chunks, as deep as the file's chunks.
