# ND2

Part of [Image sources](../image.md).

Nikon NIS-Elements writes ND2. `openImagePyramid` sends `.nd2` URLs, and
Zenodo's `.nd2/content` ones, to `openNd2Image` (`src/nd2/nd2Loader.ts`; the
container in `nd2Format.ts`, the metadata encodings in `nd2Variant.ts` and
`nd2Xml.ts`). The layout follows the open-source `nd2` Python reader:

- **Container.** A sequence of chunks, each a 16-byte header (magic
  `0x0ABECEDA`, name length, data length), its name, and its data. The last
  40 bytes are a signature and the offset of the chunk map, which lists every
  chunk's name and offset. The map's second number per chunk is not a size:
  some writers store the offset there again (6 of the 13 files below), so
  reads are bounded by the next chunk's offset and the chunk's own header.
- **Frames.** Each frame, one time point, stage position, and z plane with
  every channel, is an `ImageDataSeq|N!` chunk: an 8-byte timestamp, then the
  pixels row by row with the channels interleaved, rows padded to
  `uiWidthBytes`. NIS-Elements pads the chunk name so that pixels start 4,096
  bytes into the chunk; the reader takes the padding from the first frame's
  header. Some older files leave names unpadded, so each frame's data starts
  after its own name, a byte later from frame 10, 100, and so on
  (`nd2FrameDataStarts`). Other chunks sit between frames, so frame offsets
  come from the map.
- **Compressed frames.** With lossless compression (`eCompression` 0), the
  pixels after the timestamp are one zlib stream. The stream's length is in
  the chunk header only, and `DecompressionStream` refuses bytes after a
  stream, so the whole chunk is read (to the next chunk's offset) and the
  stream inflated.
- **Metadata.** Version 3 files store it in the binary "CLx Lite variant"
  encoding: `ImageAttributesLV!` (size, components, bits in memory and
  significant bits, compression), `ImageMetadataLV!` (the experiment's
  loops), and `ImageMetadataSeqLV|0!` (channel names and colours, pixel size).
  Version 2 files store the same records as XML in `ImageAttributes!`,
  `ImageMetadata!`, and `ImageMetadataSeq|0!`: each element named for its
  field, with its type in `runtype` and a scalar in `value`, and lists of
  `no_name` or numbered elements. `nd2Xml.ts` decodes them to the records the
  Lite variant gives, so the rest of the reader is shared; a file with both
  (some version 3 files keep the XML too) is read from its Lite variant
  chunks. Version 2 files list stage positions coordinate by coordinate
  (`dPosX`, `dPosY`, `pPosName`) rather than as `Points`, and leave the valid
  flags empty when every position is valid. Frames are numbered with the
  innermost loop fastest.

Opening reads the first 4 KiB (the version) with a `HEAD` alongside for the
size (the BioImage Archive and Zenodo hide `Content-Range` from scripts), then
the last 1 MiB (the chunk map, and often the metadata), then any metadata
chunk outside those reads and the first frame's header. That is 3 to 6 range
requests and about 1.2 MB; nothing in the file is read whole.

Each frame is shown in 512-pixel tiles cut from bands of whole
rows of about 8 MiB (the byte-range cache's entry limit), split evenly over
the frame. A band is read once for every channel: each channel is its own
loader (`#c=N`, as OME-Zarr channels are), and the loaders share the bands
(256 MiB of them) and the parsed file. A compressed frame is inflated once
and kept as one band, for every tile and channel; frames that inflate to
more than 128 MB (half the bands' memory) are refused when the file opens.
Inflating runs on the main thread, in `DecompressionStream`'s chunks. Tiles
are uncompressed TIFF tiles of the channel's samples, decoded in the tile
decode workers; the loader sets `tilesFromSharedReads`, as the NDPI reader
does.

- **Reduced levels** (plan 31 M3). A frame has no pyramid, so the loader
  makes levels (`src/data/halvedLevels.ts`), as the LIF reader does: each
  halves the one above it, every pixel the rounded mean of the 2 × 2 it
  covers, down to the first that fits in one tile (a 1,392 × 1,040 frame has
  levels of 696 × 520 and 348 × 260). A row of tiles of the first reduced
  level is made from the frame's rows under it, cut to the channel about
  8 MiB at a time with two such reads ahead, two rows at once; a row of a
  lower level from the two rows above it. Rows are kept in memory (128 MiB
  for every open file), so the level's other tiles and the levels below are
  made without requests. A zoomed-out view still reads every band of the
  frame once, but draws a few tiles rather than every full-resolution one.
  The view takes a level whose pixels are at most 1.5 screen pixels across.
- **3D view** (plan 31 M3). A z-stack opens in the [3D view](3d-view.md): the
  loader lists levels halving x and y down to 64 pixels a side, each with
  every plane or every `planeStride`th (`Planes`), and reads each plane's
  frame whole, cut to the channel, averaging each square into a voxel
  (`src/data/stackVolume.ts`, as for CZI and LIF). A frame holds every
  channel, so its bands are kept a while (96 MiB) for the other channels'
  reads: a two-channel stack is read once, not twice. Bands go past the 2D
  view's band cache and are not added to the byte-range cache; each plane's
  voxels are kept in IndexedDB, so a plane is read once. An RGB image has no
  3D view.

- **Channels.** Names and colours from the picture metadata (the colour is
  stored as ABGR). The contrast range is the significant bits (0 to 16,383
  for 14-bit data in 16-bit samples). A channel of three components, from an
  RGB camera, is one RGB channel. A file without picture metadata shows each
  component as a channel.
- **Time points and z planes.** A time loop (or a multi-period one) is the
  image's time series, with its period as the time step; a z loop is a
  z-stack with its step as the plane spacing, opening on the middle plane.
  Other planes come from `atPlane`, without requests. An acquisition stopped
  early shows the time points it reached; frames it did not store are blank.
- **Stage positions.** The loader shows one position at a time, as a plane
  of a third axis beside z and time (`ImagePyramidPlane.p`,
  `loader.positions`): `Position` in the Image section lists them by the
  names the file gives (`dPosName` or `pPosName`), or by number, and opens
  another from what the loader has already read, keeping the time point and
  z plane. The share link keeps the position as `p=` (from 0), beside `t=` and
  `z=`. Positions are not placed at their stage coordinates; positions a loop
  marks invalid are left out, as NIS-Elements leaves their frames out.
- **URL selections.** `#c=`, `#t=`, `#z=`, and `#p=` on the image URL select a
  channel, time point, z plane, and position, each from 0. A manifest's
  `files.image` can carry them to open on a plane, as the gallery example
  does.
- **Pixel size.** `dCalibration`, when the image is calibrated; otherwise
  1 µm per pixel, with a notice.

Not read, each with a message: frames with lossy compression, compressed frames
over 128 MB, version 1.0 files (JPEG 2000), and 32-bit samples (such as SIM
reconstructions).

Checked against BioImage Archive
[S-BIAD3015](https://www.ebi.ac.uk/biostudies/BioImages/studies/S-BIAD3015)
(CC BY 4.0): 13 time-lapses of E. coli in microfluidic chambers, 4.6 to
40 GB, all version 3 and uncompressed: 1,392 × 1,040 frames of three
interleaved 16-bit channels (14 significant bits; PhC, m-Cherry, YFP),
0.0645 µm per pixel, 21 to 186 time points by 25 positions. In headless
Chromium with the GPU at 1,400 × 900, from a cold cache (2026-11-28):

| View                                                    | Time to the whole frame | Requests | Bytes   |
| ------------------------------------------------------- | ----------------------- | -------- | ------- |
| `1-SR_1_9_6hPre-C_MC1.nd2` (4.6 GB), first frame        | 4.0 s                   | 9        | 9.9 MB  |
| `2-SR_…_IPTG_TS_MC1.nd2` (23 GB), `#p=9&t=99`           | 5.3 s                   | 8        | 10.0 MB |
| Next time point from the `Time point` slider, same file | 4.1 s                   | 2        | 8.7 MB  |

The frame offsets the app requested were checked against a standalone
reader of the chunk map (not the app's code), and its first frame against
that reader's render of the same frame.

Compressed frames and version 2 files (2026-11-28, same setup). Of 143
Zenodo deposits with ND2 files under 1.5 GB (the first file of each
checked), one stores compressed
frames, the first below, and none is version 2. The version 2 files are
OME's ND2 samples (downloads.openmicroscopy.org, which sends no CORS
headers), read through a local proxy that added them, so their timings
include the proxy:

- Zenodo [5775647](https://zenodo.org/records/5775647) `safranine wt-60x.nd2`
  (1.1 MB, CC BY 4.0), its `/content` URL
  - Layout: Version 3, lossless compression, 512 × 512, three 16-bit channels,
    XML chunks beside the Lite variant's
  - Opening: 2.8 s, 6 requests, 2.0 MB
- OME `jonas/512c/wtf_DIC.nd2` (359 MB)
  - Layout: Version 2.1, two channels, 2 positions listed coordinate by
    coordinate, 31 z planes
  - Opening: 3.2 s, 8 requests, 6.9 MB
  - Then: Position 2 from `Position`: 1.7 s, 1 request, 5.8 MB
- OME `jonas/jonas_nd2Test/Exception9_e3.nd2` (8.9 MB)
  - Layout: Version 2.1, unpadded frame names, 9 time points by 16 z planes
  - Opening: 1.6 s, 8 requests, 1.1 MB (`t=8`)
- OME `jonas/header_test2.nd2` (14.7 MB)
  - Layout: Version 2.1, multi-period time loop stopped at 4 of 6 points, 5 z
    planes
  - Opening: 1.7 s, 8 requests, 1.8 MB

The frames the app read from `wtf_DIC.nd2` were checked against a
standalone read at the same offsets.

Reduced levels and the 3D view (2026-12-11, headless Chromium with the GPU,
the built app):

- The `#p=9&t=99` frame of the 23 GB file above, fitted: 10 requests,
  10.0 MB, the same bytes as before reduced levels (EBI answered slowly
  that day: 17.7 s to the last response).
- OME `jonas/512c/wtf_DIC.nd2` (1,392 × 1,040, two channels, 31 z planes),
  through a local mirror that added CORS headers: `3D` opened level 2 of 6
  (696 × 520 × 31 voxels) for both channels in 30 requests and 174 MB, one
  read per frame. Before frames were shared between the channels it took 60
  requests and 347 MB (113 s at the mirror's 3 MB/s).

## Source Files

- `src/nd2/nd2Loader.ts`, `nd2Format.ts`, `nd2Variant.ts`, `nd2Xml.ts`,
  `nd2Url.ts`: ND2 opening, chunk map and metadata, frame bands and tiles,
  reduced levels, 3D reads
