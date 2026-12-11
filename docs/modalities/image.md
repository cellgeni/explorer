# Image Sources (Image-Only Modality And Image Pipeline)

This page covers two things:

- The **image-only** modality: a direct OME-TIFF, TIFF, QPTIFF, SVS, NDPI,
  ND2, CZI, LIF, BigDataViewer (XML with HDF5, N5 or OME-Zarr), PNG, JPEG, or
  OME-Zarr URL
  loaded without any omics tables.
- The shared **image pyramid pipeline** used by every platform for morphology
  images (Xenium), SpatialData images, and custom image layers.

Each format's reader, and the 3D view, have a page of their own, listed under
[Formats](#formats).

For usage of image-only sources and GeoJSON shapes see
[Image-only and GeoJSON](../image-only-and-geojson.md).

## Detection

`detectSpatialDataset` (`src/datasets/datasetFactory.ts`) recognizes images by
URL shape before any Xenium probe:

- Path ends in `.zarr`, `.ome.zarr`, `/zarr.json`, or `/.zattrs`, or names a
  group inside a `.zarr` store (`isOmeZarrImageUrl`)
  - Check: `HEAD` on the root's `zarr.json` and/or `.zattrs`
  - Result: SpatialData if the root has `spatialdata_attrs`, else image
    (`imageKind: 'ome-zarr'`)
- Ends in `.tif`, `.tiff`, `.ome.tif`, `.ome.tiff`, `.qptiff`, `.qptif`, `.svs`,
  or `.ndpi`, or one of these and `/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'tiff'`, `'qptiff'`, `'svs'`, or `'ndpi'`)
- Ends in `.nd2`, or `.nd2/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'nd2'`), read by the [ND2](./image/nd2.md) reader
- Ends in `.czi`, or `.czi/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'czi'`), read by the [CZI](./image/czi.md) reader
- Ends in `.lif`, or `.lif/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'lif'`), read by the [LIF](./image/lif.md) reader
- Ends in `.png`, `.jpg`, `.jpeg` or `.jfif`, or one of these and `/content`
  (Zenodo) (query/hash allowed); not `.png.gz`, which the Visium readers read
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'png'` or `'jpeg'`), read by the
    [PNG and JPEG](./image/png-jpeg.md) reader
- Ends in `.xml`, or `.xml/content` (Zenodo), but not `.ome.xml` (query/hash
  allowed)
  - Check: One `HEAD` on the URL
  - Result: Image (`imageKind: 'bdv'`), read by the
    [BigDataViewer](./image/bigdataviewer.md) reader
- Ends in `.h5`, or `.h5/content` (Zenodo) (query/hash allowed)
  - Check: One `HEAD` on the URL, then a `GET` of `<name>.xml` beside it and,
    without one, the HDF5 file's root group
  - Result: Image (`imageKind: 'bdv'`) when the XML names the file or the root
    holds `s00` and `t00000` groups; any other `.h5` (a 10x feature-barcode
    matrix) is probed as a folder, as other addresses are
- Any other folder URL
  - Check: After the `experiment.xenium` probe fails, `HEAD` on `zarr.json` /
    `.zattrs`
  - Result: SpatialData, or image pointing at that metadata file
- Any other address, when no dataset layout matched (no trailing slash, and no
  folder listing)
  - Check: `Range` reads of the first bytes: 12 bytes, then for a TIFF the
    first IFD
  - Result: Image (`imageKind: 'png'` or `'jpeg'` by the signature,
    `'ndpi'` with the NDPI format tag in the first IFD, else `'tiff'`)
- Path ends in `.icechunk` (an [Icechunk](https://icechunk.io/) repository)
  - Check: Opens the repository's `repo` file and snapshot
  - Result: AnnData, SpatialData, or, with root `multiscales`, image
    (`imageKind: 'ome-zarr'`)
- Path ends in `.zip` (a zipped Zarr store, such as `image.ome.zarr.zip`)
  - Check: `HEAD`, then the zip's central directory and root metadata
  - Result: SpatialData, or, with root `multiscales` or `bioformats2raw.layout`,
    image

The last row is for a file whose name does not say what it is, such as an
NDPI slide at `https://host/files/slide` or behind a download link. It is
tried only after every other layout probe has failed, so datasets make no
extra request; it reads 12 bytes for the header and 2 KiB at the first IFD
(NanoZoomer writes it after the first level, far into the file), never the
file, and gives up when the host ignores `Range`. `openTiff` then sends the
file to the [NDPI](./image/tiff.md#ndpi) reader by its format tag.

A group inside a store is a path below a folder named `.zarr` whose last part
has no dot, such as a SpatialData store's `sample.zarr/images/he` or a
`bioformats2raw` series `image.zarr/0`; a last part with a dot
(`sample.zarr/he.ome.tif`) is a file and keeps its own type. The group opens
as its own OME-Zarr image; the enclosing store is not read.

`omeZarrImageRootUrl` strips a trailing `/zarr.json` or `/.zattrs` to find the
store root. `createSpatialDataset` builds an `ImageOnlyDataset`
(`src/datasets/imageOnlyDataset.ts`). NDPI files open in the TIFF loader's
[NDPI](./image/tiff.md#ndpi) reader, ND2 files in their own
[ND2](./image/nd2.md) reader, CZI files in theirs ([CZI](./image/czi.md)), and
BigDataViewer datasets in the [BigDataViewer](./image/bigdataviewer.md) reader.

## ImageOnlyDataset

- `meta()`: platform `image`; units from the loader; extent from `0` to image
  width/height × µm/px; capabilities `cellBoundaries: false` (an imported
  segmentation draws its own outlines); the channels are listed in `channels`.
- `image()` returns `{ kind: 'pyramid', loader }`. The image opens once, for
  `meta()` as well; what opening it noted (a pixel size it assumed, say) is
  kept for `imageNotices()`, which the viewer lists under Data access notes.
- `elements()`, `matrix()`, and `annotations()` return nothing.

With an imported segmentation measured into cells (plan 34), the same URL
opens as `SegmentedImageDataset` (`src/datasets/segmentedImageDataset.ts`),
platform `image-cells`: the `ImageOnlyDataset` for the image, and an
`AnnDataH5adDataset` over an in-memory table of the cells (obs `area` and
classes, obsm `spatial` centroids, dense X of channel means) for the rest.
The factory keeps the view per URL (`setImageCellsView`), as for
SpatialData selections, and the view is part of the cache key. Polygons are
planned per tile by `planCellOutlineMeasurement`; a mask is read once by
`readLabelMaskCells` (`src/datasets/labelMaskCells.ts`) into a raster of
cell slots per piece of the level, which `runCellImageMeasurement` reuses
for every channel. Means are kept by `src/data/cellMeasurementCache.ts`.
See [Cells From A Segmentation](../image-only-and-geojson.md#cells-from-a-segmentation).

The lifecycle opens per-channel loaders with
`morphologyImageFromPyramidLoader` and, unless a shared URL restores a channel
list, turns on the first six channels (`MAX_DEFAULT_ENABLED_CHANNELS` in
`src/features/morphology/morphologyChannels.ts`), which is every channel of
most images. It then queues auto-contrast (see [Auto-Contrast](#auto-contrast)).

`IMAGE_PLATFORM_ADAPTER` (`src/features/app-shell/platformAdapter.ts`) hides
the Cells and Transcripts sections, Magic Lens, and the cell cards, disables
cell-id annotations, and makes Box and Lasso selection open the New shape card,
which saves drawn shapes as GeoJSON annotations.

## ImagePyramidLoader

All images implement `ImagePyramidLoader` (`src/data/imagePyramid.ts`): `url`,
`units`, tile size, `numLevels`, image size, `channels`, plus `bestLevel`,
`tilesForBbox`, `tilesForLevel`, `tileBounds`, and `tileSourceSize`. TIFF
loaders add `fetchTileBytes`/`tileDecodeOptions`; Zarr loaders add
`loadTile`/`loadTilePixels`/`sampleTilePixels`. A caller passes `fetchTileBytes`
the tiles it will fetch next (`upcoming`), and is told (`onSharedRead`) when a
tile's bytes come from another tile's request (see [Fetching And
Decoding](./image/tiff.md#fetching-and-decoding)). An SVS loader also has an
`overview`, the thumbnail the minimap draws, and `associatedImages`, which lists
the label, macro, and thumbnail.

`openImagePyramid` (`src/data/morphologyImage.ts`) sends Zarr-looking URLs to
`openOmeZarrImage` and everything else to `openTiff`.

## Formats

Each format's reader has a page of its own: what it reads, how, its
source files and its known limitations.

- [OME-TIFF / TIFF](./image/tiff.md): OME-TIFF and TIFF, z-stacks, ImageJ
  stacks, stripped TIFFs, page pyramids, OME-XML, QPTIFF, SVS, NDPI, tile
  codecs, and how tiles are fetched and decoded.
- [ND2](./image/nd2.md): Nikon NIS-Elements files.
- [CZI](./image/czi.md): Zeiss ZEN files.
- [LIF](./image/lif.md): Leica LAS X and LAS AF projects.
- [PNG and JPEG](./image/png-jpeg.md): one picture read whole in a worker.
- [BigDataViewer](./image/bigdataviewer.md): BigDataViewer and BigStitcher
  datasets, an XML file and the HDF5 file, N5 folder or OME-Zarr images it
  names.
- [OME-Zarr](./image/ome-zarr.md): OME-Zarr images, also in Icechunk
  repositories and SpatialData stores.
- [3D View](./image/3d-view.md): z-stacks (OME-Zarr, OME-TIFF,
  BigDataViewer, CZI, LIF, ND2) drawn as volumes.

## Rendering

`MorphologyCanvas` (`src/components/MorphologyCanvas.tsx`) draws images on a
2D canvas under the deck.gl layers. The minimap, compare panels, slide
images, Cell Query pictures, screenshots and the 3D stack's textures draw
through the same code (`addMorphologyTileChannels`,
`src/rendering/morphologyCanvas.ts`):

- **Level choice.** `bestLevel` returns the coarsest level whose source pixel
  is at most 1.5 screen pixels.
- **Scheduling.** For each enabled channel, tiles intersecting the viewport
  plus a 256-screen-pixel margin are requested nearest-centre first
  (`selectCenteredTiles`, `src/rendering/morphologyCanvas.ts`). Concurrency is
  `maxConcurrentTileRequests` from the performance budget divided across
  channels. The initial request count (96), the tile cache, and the
  concurrency are sized for 512-pixel tiles; smaller tiles get
  proportionally more, up to 4× (an SVS slide in 240-pixel tiles with 4×
  level steps needs 130 tiles for the overview of the slide above, and up to
  300 when zoomed). Large uncompressed or LZW tiles (≥ 512 × 512) use a
  reduced "heavy" schedule (`src/rendering/morphologyTileScheduling.ts`).
- **On the GPU.** `GpuTileCompositor` (`src/rendering/gpuTileCompositor.ts`)
  windows, colours and adds the channels in one WebGL2 context on an
  `OffscreenCanvas`, shared by every canvas of the page (a page can show
  more image canvases than a browser allows WebGL contexts), and copies the
  result onto the canvas's 2D context, so what reads those canvases is
  unchanged. A tile's samples are uploaded once as a texture (`R8UI`,
  `R16UI` or `R32F`); a pass renders them through the channel's window into
  a texture of v and v² (`RG8`), done again only when the window changes;
  then each tile is drawn with its colour and opacity and added (blend
  `ONE, ONE`). A tile whose alpha follows its value adds colour × v² with
  alpha v and an opaque one colour × v, as the unpremultiplied RGBA tiles
  the decode workers used to make did when drawn with `lighter`; filtering
  v² keeps the 2D canvas's mixing of premultiplied colour. RGB tiles are
  uploaded from their bitmaps and drawn as stored. Textures of tiles not
  drawn lately are dropped past 512 MiB (the tile caches keep the samples)
  and freed with their tiles (`Image tile textures` in the memory table).
  Where WebGL2 on an `OffscreenCanvas` is missing (jsdom, older browsers) or
  the context is lost, the 2D canvas draws the tiles, each windowed into a
  canvas on the main thread (`tileRasterImage`) and kept for its style.
- **Drawing.** While tiles load, the nearest ready level fills in. Multiple
  channels are added with per-channel alpha (`lighter` on the 2D canvas).
  Tile edges are snapped to whole CSS pixels, so neighbouring tiles meet
  without a seam of background between them; a turned image's tiles are not
  snapped. A tile drawn at under half its size in device pixels (a
  single-level image zoomed out, or in the minimap) is filtered through
  mipmaps (`imageSmoothingQuality = 'high'`; bilinear on the nearest mipmap
  level on the GPU, which is what Chrome's 2D canvas does); with the default
  filter, thin lines drop out.
- **Contrast.** A tile is decoded once: changing a channel's window, colour
  or alpha draws the tiles held again, with no read or decode (about 10 ms
  against 0.2–0.65 s before, measured in
  [the optimization pass](../plan/phases/optimization-pass/2026-12-02-tiles-decoded-once-windowed-on-the-gpu.md)).
  An image without channels (a plain TIFF) has no window: its tiles are
  drawn in the first decoded tile's window (`TileCache.autoWindow`) rather
  than each stretching its own contrast.

### Auto-Contrast

`computeChannelAutoContrast` (`src/data/morphologyContrast.ts`) samples up to
250,000 values from the coarsest level and sets the window to the 0.5 and
99.8 percentiles, with a 32-bin histogram for the Image section. Samples that
are not finite, such as NaN for no data, are left out. For whole-number data
the window is rounded outward to whole numbers; fractional data, such as a
float image of values below 1, keeps the percentiles as they are. It reads at
most 64 of the level's tiles, from 8 evenly spaced rows (more per row when
there are fewer rows), so an image without a pyramid is not read whole. A
TIFF's tiles are fetched six at a time, each naming the eight after it as
`upcoming`, so tiles stored back to back share a request; they are sampled
in order, since a tile's first sample depends on the pixels before it. It
runs after an image loads and when a channel's `Auto` button is pressed.
Native RGB channels (H&E slides, RGB OME-TIFF and SpatialData images) are not
auto-contrasted when the image loads: they are drawn without a window, and
the coarsest level of an SVS slide can be over a hundred tiles.

While auto-contrast runs, a channel keeps its pixel type's window, which
shows a 16-bit image nearly black. With `provisionalContrast` in the dataset
manifest's defaults or the link, the main view draws such a channel in
`TileCache.loadedWindow` (`channelDisplayWindow`,
`src/components/morphologyCanvasChannels.ts`), the darkest 2nd percentile and
brightest 98th of its tiles decoded so far, until auto-contrast sets its
window; its Min and Max still show the pixel type's
([Defaults](../dataset-manifest.md#defaults)). The gallery's tonsil scan
(BIA S-BIAD2491) turns it on.

An image with more than six channels auto-contrasts only the channels that are
on when it loads. Any other channel is auto-contrasted when it is first turned
on, if it still has its pixel type's default window and no histogram; native
RGB channels are left alone.

Tiles are decoded and sampled off the main thread (`src/data/tileSamples.ts`
picks the pixels). TIFF tile bytes go to a tile decode worker started for the
run (`src/workers/tileSamplesCore.ts`), which ends with the run or on abort.
OME-Zarr tiles are sampled by the Zarr decode worker that holds their chunk
(`sampleTilePixels`). Only the samples come back; the main thread sorts them
and builds the histogram. Where there is no `Worker`, or a Zarr decode worker
fails, tiles are decoded and sampled on the main thread.

## Custom Image Layers

`Custom image URL` → `Load Layer` in the Image section
(`useCustomMorphologyLayerWorkflow`, `src/features/morphology/`):

- Accepts `http`/`https` OME-TIFF, TIFF, QPTIFF, SVS, or OME-Zarr URLs; http
  URLs that fail are retried over https. If both fail, the error shown is the
  http read's (a 404, or not a TIFF), unless that read got no response, as
  from an HTTPS page, and the https retry did.
- Channels are prefixed with the layer name (the file name, decoded unless it
  holds a `%` that is not an escape). A layer without channel metadata gets one
  white channel.
- A layer whose image is a z-stack (an OME-TIFF, OME-Zarr, ND2 or CZI with more
  than one z plane) gets its own `Z plane` slider in its row, named for the
  layer. It opens on the middle plane, or the `defaultZ` an OME-Zarr names,
  like the dataset image, and the physical depth shows where the file gives
  a plane spacing. The slider moves that layer alone
  (`useCustomLayerPlaneWorkflow`): the layer's image is replaced by its
  `openPlane` at the new plane, with its channel IDs, colours and contrast
  windows kept, and its tiles are cached under that plane's own loader
  URLs, so none cross planes. Tiles fill in as they load; only the dataset
  image holds its old plane until the new one is whole.
- Layers are saved in the share URL as repeated `customImageUrl` and
  `customImageOpacity` parameters, and `customImageZ` for a layer's z plane:
  one entry per layer in the same order, empty for a layer on the plane its
  image opens on, and none at all while every layer is.
- A dataset manifest's `defaults.customImages`, or a collection entry's
  `customImages`, opens layers with the dataset (`useCustomImagesToOpen`), as
  a link's list does; see
  [Custom Image Layers](../dataset-manifest.md#custom-image-layers). They
  open one at a time, after the dataset is ready, and the share link lists
  those still opening too.

## Constants

- Default µm/px
  - Value: 1, with a notice for TIFF; 0.2125 for a Xenium or Atera run's TIFF
  - File: `loader.ts`, `morphologyImage.ts`, `omeZarrLoader.ts`
- Default tile size
  - Value: 256
  - File: `loader.ts`, `omeZarrLoader.ts`
- Level threshold
  - Value: 1.5 screen px per source px
  - File: `loader.ts`, `omeZarrLoader.ts`
- Decode workers
  - Value: Per pool, see [Decode
    workers](../architecture/workers.md#decode-workers): up to 20 at once on 6
    or more cores
  - File: `tileDecodePool.ts`, `zarrDecodePool.ts`, `cellImageMeasurer.ts`
- Tile cache / concurrency
  - Value: compact 72 / 2, balanced 120 / 4, expanded 180 / 6; up to 4× for
    tiles under 512 px
  - File: `src/data/performanceBudget.ts`, `morphologyTileScheduling.ts`
- Auto-contrast
  - Value: 0.5 / 99.8 percentiles, 250,000 samples from ≤ 64 tiles, 32 bins
  - File: `morphologyContrast.ts`
- Stripped levels
  - Value: 256 px tiles; 8 MiB / 1,024-row bands; 256 MiB of bands; strips ≤ 256
    MiB decoded
  - File: `strips.ts`
- NDPI
  - Value: 512 px tiles; 2 MiB bands; ~2,048 px blocks; 64 MiB of bands; DC
    level over 2,048 px
  - File: `ndpi.ts`, `loader.ts`
- ND2
  - Value: 512 px tiles; ≤ 8 MiB bands of whole rows; 256 MiB of bands;
    compressed frames ≤ 128 MB; 4 open files; 1 MiB end read; levels halved
    to one tile, 128 MiB of their rows kept, 2 rows of the first made at
    once; volume levels halved to 64 px a side, 96 MiB of frame bands kept
    for the channels' 3D reads
  - File: `nd2Loader.ts`, `halvedLevels.ts`, `stackVolume.ts`
- CZI
  - Value: 512 px tiles; ≤ 8 MiB bands of whole rows; 256 MiB of bands;
    compressed subblocks ≤ 128 MB; 4 open files; 256 KiB read ahead for the
    directory (≤ 64 MiB) and metadata (≤ 16 MiB); volume levels halved to
    64 px a side, 2 planes read at once per channel; mosaic levels averaged
    16 MiB of finer subblocks at a time
  - File: `cziLoader.ts`, `cziMosaic.ts`, `stackVolume.ts`
- LIF
  - Value: 512 px tiles; ≤ 8 MiB bands of whole rows; 256 MiB of bands; 1 MiB
    first read; XML ≤ 64 MiB; 4 open files; volume planes ≤ 1 MiB through
    8 MiB windows (96 MiB kept, 5 read ahead); levels halved to one tile,
    128 MiB of their rows kept, 2 rows of the first made at once
  - File: `lifLoader.ts`, `halvedLevels.ts`
- PNG and JPEG
  - Value: 512 px tiles; levels halved to one tile; ≤ 256 MiB decoded, checked
    after the first 256 KiB; 768 MiB of decoded images kept; canvas read-back
    in 4,096 × 2,048 regions
  - File: `rasterImage.ts`, `rasterLoader.ts`, `jpegDecode.ts`
- BigDataViewer
  - Value: 64 KiB metadata blocks, 32 MiB kept; 256 KiB first read; array
    chunks ≤ 512 px a side and 8 MiB; chunk reads merged within 64 KiB, up to
    8 MiB; 4 open datasets
  - File: `hdf5File.ts`, `hdf5HttpSource.ts`, `bdvDataset.ts`, `bdvLoader.ts`
- IndexedDB byte-range cache
  - Value: 256 MiB, 20,000 entries, 8 MiB per entry
  - File: `persistentByteRangeCache.ts`

## Source Files

- `src/datasets/imageOnlyDataset.ts`: Image-only `SpatialDataset`
- `src/data/imagePyramid.ts`: `ImagePyramidLoader` interface
- `src/data/morphologyImage.ts`: Image opening, per-channel loaders, custom
  layers, Xenium image choice
- `src/data/morphologyContrast.ts`, `tileSamples.ts`: Auto-contrast
- `src/data/rangeFileReads.ts`, `planeSelection.ts`: Range reads and the
  `#c=`, `#z=`, `#t=`, `#p=` selections the ND2, CZI and LIF readers share
- `src/data/rowBands.ts`, `stackVolume.ts`: Bands of whole rows and one
  channel's tile cut from them (ND2, CZI, LIF); levels and reads of stacks
  without reduced levels for the 3D view (CZI, LIF, ND2)
- `src/data/halvedLevels.ts`: Reduced 2D levels halved from the rows of an
  image whose file stores none (LIF, ND2)
- `src/workers/tileDecode.worker.ts`, `tileDecodePool.ts`,
  `tileDecodeMessages.ts`, `tileSamplesCore.ts`: Decode workers
- `src/workers/zarrDecode.worker.ts`, `zarrDecodePool.ts`, `zarrDecodeCore.ts`:
  OME-Zarr chunk decoding and label tracing
- `src/components/MorphologyCanvas.tsx`, `src/rendering/morphologyCanvas.ts`,
  `morphologyTileScheduling.ts`: Drawing and scheduling
- `src/features/morphology/*`: Channel controls and custom layers
- `src/features/annotations/geometricAnnotationModel.ts`: GeoJSON shapes
  (image-only ROI output)

## Known Limitations

- Only `t = 0` of OME-TIFFs is shown. OME-Zarr, ND2, CZI, LIF and BigDataViewer time
  points play in 2D only ([Phase 28](../plan/phases/28-time-points.md)). Label TIFFs and polygon
  segmentations are the same at every plane.
- Custom image layers have `Z plane` and `Time point` sliders but no `Play`
  or `Position` control: they open at the image's own position. A manifest
  or collection entry's `customImages` cannot name a plane or time point,
  and a layer's change does not wait for the whole view as the dataset
  image's does.
