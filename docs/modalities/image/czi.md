# CZI

Part of [Image sources](../image.md).

Zeiss ZEN writes CZI. `openImagePyramid` sends `.czi` URLs, and Zenodo's
`.czi/content` ones, to `openCziImage` (`src/czi/cziLoader.ts`; the container
in `cziFormat.ts`, the planes in `cziLayout.ts`, mosaics in `cziMosaic.ts`,
the metadata in `cziMetadata.ts`). The layout follows Zeiss's CZI
specification, as libCZI reads it:

- **Container.** A run of segments, each a 32-byte header (a 16-byte id, the
  allocated and used size of its data) and its data. The file header, at 0,
  gives where the subblock directory and the metadata segment are. The
  directory lists every subblock (one image frame) with its pixel type,
  compression, file position, and its start and size on each dimension: `X`
  and `Y` in full-resolution pixels, with the stored size beside them (less
  for a pyramid's reduced copies), `C`, `Z`, `T`, `S` (scene), `M` (mosaic
  tile), and others.
- **Subblocks.** A subblock segment repeats its directory entry, padded to
  256 bytes, then holds its own metadata XML, its pixels, and attachments.
  The directory gives where a subblock starts but not the size of its
  metadata, so the pixels' offset comes from the subblock's own header: one
  read of 288 bytes (more for entries of over 11 dimensions), kept with the
  bands and in the byte-range cache.
- **Planes.** Each channel, z plane, time point and scene is one subblock at
  full resolution (`cziImageLayout`), as in a confocal stack or a tile scan
  ZEN has stitched, or many: a mosaic, as in a slide scan or a tile scan ZEN
  has not stitched. A plane's subblocks are kept with its reduced copies
  (stored smaller than they span, by a whole ratio, 2, 4, 8… or 3, 9…, the
  same in x and y), in the mosaic's order (`M`), then the directory's.
  Other dimensions (phase, rotation, illumination, view, block) with more
  than one coordinate are read at their first, with a notice, and copies at
  another coordinate are left out.
- **Pixels.** `Gray8`, `Gray16`, `Bgr24` and `Bgr48`, stored row by row with
  no padding; colour pixels are stored blue, green, red and swapped as tiles
  are cut. Compression 0 is none; 1 is a whole JPEG file, which decodes to
  red, green, blue and is not swapped; 2 is TIFF's LZW; 4 is a whole JPEG XR
  image, which names its own pixel format (Zeiss writes `Bgr24` as
  `24bppBGR`, which the decoder turns red, green, blue as imagecodecs does,
  and `Bgr48` as `48bppRGB`), so it is not swapped either; 5 (Zstd0) is one
  Zstandard frame; 6 (Zstd1) has a header (its length, then chunks, of which
  type 1 says whether 16-bit samples were split into all their low bytes,
  then all their high bytes, across the whole frame) before the frame. These
  follow `czifile`. A subblock whose data is exactly its pixels' size is
  read as raw rows whatever its compression says, as `czifile` reads it.
- **Metadata.** `ImageDocument/Metadata`: `Scaling/Items/Distance` (metres)
  for the pixel size and z step; `Information/Image/ComponentBitCount`;
  `Information/Image/Dimensions/Channels/Channel` (`Name`, `Fluor`) and
  `DisplaySetting/Channels/Channel` (`Low`, `High`, `Color`, `ColorMode`),
  paired by order as libCZI pairs them; and the scenes' names under
  `Dimensions/S/Scenes`.

Opening reads the first 4 KiB (the file header) with a `HEAD` alongside for
the size, then the directory and the metadata together, each read 256 KiB
ahead of its header and the rest, if longer, in a second read. That is 4 to
6 range requests. Metadata that cannot be parsed leaves the image to open
with defaults and a notice; a failed read of it fails the open.

A plane of one subblock and no reduced copies is one level, shown in
512-pixel tiles cut from bands of whole rows of about 8 MiB, split evenly
over the frame, as for [ND2](nd2.md). Each
channel is its own loader (`#c=N`) and its own subblock, so bands are shared
by every tile across them rather than across channels. A compressed subblock
is read whole and decoded once in the strip decode workers (as a TIFF strip
of JPEG, JPEG XR, LZW or geotiff's Zstandard), then kept as one band; Zstd1's
low and high bytes are put back together on the main thread. A JPEG's frame
header must give the subblock's size and samples, and a JPEG XR image must
have them too. JPEG XR is decoded by Microsoft's jxrlib, built to
WebAssembly in the `jpegxr` package (`src/codecs/jpegXr.ts`): 8- and 16-bit
grey and colour, without alpha. Subblocks that decode to more
than 128 MB are refused when the file opens. Tiles are uncompressed TIFF tiles of the
channel's samples (three for colour), and the loader sets
`tilesFromSharedReads`.

A mosaic, or a plane with reduced copies, is drawn from its subblocks
(`cziMosaic.ts`, plan 39 M3), with a notice for a mosaic:

- **Placing.** A scene's box is the one its full-resolution subblocks cover
  at every channel, plane and time point; every scene is shown at the size of
  the largest box, each from its own box's top left. A subblock is drawn at
  its `X` and `Y` from that corner, a later one in the mosaic's order over an
  earlier one where they overlap, as libCZI draws them; the overlaps are not
  blended. Where no subblock is, nothing is drawn: a slide scan's corners
  between tiles are black, unless ZEN's reduced copies fill them (Axioscan
  copies are white there).
- **Levels.** The ratios the file's reduced copies have, every plane's
  together, from 1, then twice the coarsest until a level fits in one tile;
  copies past the first level that fits are not used. A level's pixel is
  its ratio of full-resolution pixels across. A tile of a level is cut from
  the plane's subblocks of the largest ratio that divides the level's: its
  own copies where the plane has them, each at its coordinates over the
  ratio, rounded. A level the plane has no copies at (a slide scan saved
  without a pyramid, or a scene whose pyramid stops short of another's) is
  drawn from the finer subblocks a few of its rows at a time (16 MiB of
  them), and each square averaged over the pixels a subblock covers. Each
  subblock is read as a single frame's is: raw in bands, compressed decoded
  whole and kept as one band.
- **3D.** A mosaic has no 3D view.

- **Channels.** The channel's `Name`, followed by its dye in brackets when
  the file gives one that differs (`Ch2-T1 (Alexa Fluor 568)`). The colour is
  the display setting's `Color`, read as Bio-Formats reads it: `#AARRGGBB`,
  or `#RRGGBB` in older files (libCZI reads only the first); a `ColorMode` of
  `None` is grey. The contrast window is the display setting's `Low` and
  `High`, which libCZI defines as fractions of the pixel type's range (so
  `0.0623` of a 16-bit channel is 4,080); without them, the significant bits.
  A colour channel is one RGB channel, drawn in its own colours.
- **Z planes, time points and scenes.** Planes of the loader (`atPlane`), as
  for ND2: a z-stack opens on its middle plane, with the `Scaling` z step as
  the plane spacing; time points have no time step; scenes are the `p` axis,
  named `Scene` in the Image section and listed by the names the file gives.
  A scene smaller than the largest is drawn from the top left, so scenes are
  not placed at their stage coordinates relative to one another. A plane the
  file does not have is blank.
- **URL selections.** `#c=`, `#z=`, `#t=`, and `#p=` (the scene) on the image
  URL, each from 0.
- **Pixel size.** `Scaling`'s `X` distance; otherwise 1 µm per pixel, with a
  notice.
- **3D.** A z-stack of grey channels has a [3D View](3d-view.md). The file has
  no reduced levels, so the loader lists its own: the image and its halvings
  in x and y, down to 64 pixels a side, each with every plane, or with every
  2nd, 4th… plane from the first when `Planes` says so (`planeStride`, the
  plane spacing widened to match). `loadVolume` reads each plane whole (two
  at a time per channel), adds each sample to its square's sum as the
  plane's bands arrive, and averages the squares into voxels. Its reads use
  a band the 2D view already holds but add none to the band cache or the
  persistent cache. Each plane's voxels are kept instead in an IndexedDB
  store of their own (`src/data/volumePlaneCache.ts`, `cellgeni-volume-planes`,
  512 MiB, least recently used dropped first), keyed by the file's version,
  the subblock's position and the averaging factor, and a kept plane is not
  read: leaving 3D and coming back, a reload, or another stride at the same
  level reads only planes not yet made. Clear Saved Data deletes them.

Not read, each with a message: lossless JPEG and chunked compression, other
pixel types (32-bit, floating-point, `Bgra32`), compressed subblocks over
128 MB, and multi-file CZIs. A large image of one subblock with no reduced
copies is one level, so a zoomed-out view reads all of it, and the 3D view
reads every plane whole.

Checked against `Image 4_Stitch.czi` (7.25 GB), a confocal z-stack from a
Zeiss LSM 700 (ZEN 2014, Plan-Apochromat 10×/0.45) stitched by ZEN: 2
channels (Alexa Fluor 568 and DAPI, 12 bits in 16-bit samples) at 194 z
planes, each an uncompressed 2,851 × 3,277 subblock, 1.25 µm per pixel and
2.68 µm between planes. In headless Chromium with the GPU at 1,400 × 900,
from a cold cache, on the dev server, timed from navigation or the slider
key to the last band read:

| View                                 | Last band read | Requests | Bytes   |
| ------------------------------------ | -------------- | -------- | ------- |
| Open, middle plane, both channels    | 5.2 s          | 13       | 37.8 MB |
| Next plane from the `Z plane` slider | 4.1–4.6 s      | 8        | 37.4 MB |

The opening reads are 2 `HEAD`s (detection and the loader), the header, the
149 KB directory and 256 KB of metadata; each plane is then a 288-byte
subblock header and three 6.2 MB bands per channel, over a connection that
gave about 9 MB/s. Zooming in on a plane already read makes no requests.
The plane the app showed was checked against a standalone render of the
same subblocks' bytes.

Other real files, through a local mirror that adds CORS headers
(`scripts/range-server.mjs --mirror`):

- OpenSlide's `Zeiss-5-SlidePreview-Zstd0.czi` and
  `Zeiss-5-SlidePreview-Zstd1-HiLo.czi` (CC0): one 1,260 × 615 `Bgr48`
  subblock each, Zstd0 and Zstd1 with its bytes split. The loader's pixels
  matched Python's own decode of the same subblocks (`compression.zstd`)
  at the five points compared, in both files.
- OpenSlide's `Zeiss-5-SlidePreview-JXR.czi` (1.8 MB, CC0): the same
  preview as one JPEG XR subblock (`48bppRGB`). Opening and showing it took
  8 requests, 1.76 MB, the whole file. The decoder's pixels equal
  imagecodecs' decode of the subblock (jxrlib too), and are within 341 of
  65,535 of the Zstd0 file's red, green and blue, and nowhere near them
  swapped.
- idr0011's `Plate1-Blue-A-02-Scene-1-P2-E1-01.czi` (43.6 MB, from OME's
  samples): 3 channels (TagYFP, mRFP1.2, TL DIC) × 21 planes of 672 × 512
  `Gray16`, uncompressed. In 3D at full resolution, 672 × 512 × 21 voxels:
  8 s, 131 requests, 43.2 MB, the whole file.

`Image 4_Stitch.czi` in 3D (same setup as the table): the planner takes
level 4 of 7, 357 × 410 × 194 voxels a channel, which is two channels within
64 Mi voxels. The read is the whole file: all 388 planes in 839 s, 1,557
requests and 7.23 GB, about 8.6 MB/s (the machine also ran the unit tests
for part of it). The volume shows the stack as one curved piece of tissue,
which the single planes cut in two. The host gave about 9 MB/s however many
planes were read at once (one 18.7 MB plane in 2.3 s, six in 12.2 s), so
the read ran at the connection's speed.

With `Planes` (on the dev server at 800 × 600, 2026-12-04): every 32nd plane
is 7 planes a channel, and the planner then takes level 2 of 7, 1,426 ×
1,639 × 7 voxels; read in 23 s. After a reload, the same choice drew it in
0.4 s with no request to the host, and leaving 3D and coming back kept
`Every 32nd` and drew it again in 0.4 s. `Every 16th` (13 planes, the same
level) then read only the 6 new planes a channel, in 22 s, and after another
reload drew in 0.7 s without a request.

No public JPEG or LZW CZI was found; those are tried on synthetic files
only. The other public JPEG XR CZIs are mosaics: OpenSlide's Axioscan
`Zeiss-5-Flat.czi`, `-JXR.czi` and `-Cropped.czi` (`Bgr24` as `24bppBGR`,
2,056 × 2,464 frames) and the Zenodo files in OME's samples (`Gray16`,
1,504 × 2,048 frames). A frame of each, decoded by the `jpegxr` package
under Node, equalled imagecodecs' decode (blue and red swapped back for
`24bppBGR`), in 56 ms and 27 ms.

The three OpenSlide mosaics (CC0, through the local mirror, in headless
Chromium at 1,400 × 900 on the built app, 2026-12-11) each hold two scenes,
one kidney section each, of 25 to 84 full-resolution frames. Fitted to the
view, from the mirror's copy on disk, timed from navigation to the last
range read:

| File                          | Reduced copies    | Last read | Requests | Bytes   |
| ----------------------------- | ----------------- | --------- | -------- | ------- |
| `Zeiss-5-JXR.czi` (68.8 MB)   | ratios 2 to 16    | 0.3 s     | 8        | 0.7 MB  |
| `Zeiss-5-Cropped.czi` (80 MB) | ratios 2 to 32    | 1.3 s     | 8        | 0.7 MB  |
| `Zeiss-5-Flat.czi` (52.3 MB)  | none: levels made | 1.5 s     | 60       | 23.8 MB |

A fitted view reads only the coarsest copies; `Zeiss-5-Flat.czi`, which
has none, reads a header and the data of each of its scene's 27 frames, and
its levels are averaged from them. Zoomed in to full resolution on
`Zeiss-5-JXR.czi` (about 0.22 µm a pixel), the view read 16 requests,
4.6 MB, and the tissue ran on across the frames' overlaps without a seam.
`Zeiss-5-Cropped.czi`'s second scene, of four frames with copies to ratio 8
only, is drawn at its levels of 16 and 32 from its ratio-8 copies.

## Source Files

- `src/czi/cziLoader.ts`, `cziFormat.ts`, `cziLayout.ts`, `cziMosaic.ts`,
  `cziMetadata.ts`, `cziUrl.ts`: CZI opening, segments and directory, planes,
  mosaics and their levels, metadata XML, subblock bands and tiles
