# 3D View

Part of [Image sources](../image.md).

An OME-Zarr, OME-TIFF, BigDataViewer or CZI z-stack opened as the dataset
image can be shown in 3D: `View` › `3D` in the Image section (OME-Zarr
2026-11-18, OME-TIFF 2026-11-30, CZI 2026-12-04), with the z-stacks among its
custom image layers (2026-11-30).

- **Level.** `volumeLevels()` lists each level's size and voxel size.
  `chooseVolumeLevel` (`src/data/imageVolume.ts`) takes the finest level
  whose sides fit the GPU's 3D texture size (`MAX_3D_TEXTURE_SIZE`, which
  the main view's WebGL context gives when it is made; 2,048, what desktop
  GPUs take, until then) and whose enabled channels together hold at most
  64 Mi voxels. The SciVis
  `engine.ome.zarr` (256 × 256 × 128) is read at full resolution; S-BIAD493
  (8,781 × 2,253 × 41, 3 channels) at level 4 of 7, 1,097 × 281 × 41.
- **Reading.** `loadVolume` reads the loader's channel at every plane of the
  level (or every so many, see Planes) with `zarr.get`, in slabs one chunk deep so each chunk is decoded
  once, four slabs at a time, and reports planes read. After a slab fails no
  more are started, and slabs still being read are dropped. zarrita shares a
  shard's index read under the signal of the read that started it, so a 3D
  slab or a 2D tile whose read was aborted by another read's cancel is read
  again, up to three times. Codecs run in the Zarr decode workers, as for other
  zarrita reads. Up to six enabled channels are
  read, each once while the 3D view stays open; moving the `Z plane` slider
  does not read them again. Leaving 3D drops them.
- **Time points.** Volumes are keyed by the image (with its position: a
  CZI scene, a BigDataViewer view), level and time point (plan 28-D11). A `Time point` step reads the new time point's channels while
  the last one's stay drawn, and draws them together once all are read or
  have failed; a step made during a read stops it. Until then the slider shows
  the time point as loading: in 3D it follows the volume, not the 2D canvas
  under it. Both time points' volumes are in memory during the swap. idr0052A
  (3 channels, 256 × 256 × 31) takes about 3.6 s per time point (93 chunk
  reads) and idr0051 (333 × 333 × 201, sharded) about 2.6 s (one shard).
  `Play` is 2D only.
- **OME-TIFF.** Each z plane of an OME-TIFF stack is an IFD with its own
  `SubIFDs` pyramid, so the stack is read plane by plane
  (`src/tiff/tiffVolume.ts`). `TiffPyramidLoader.volumeLevels()` lists each
  pyramid level at every plane, and the level is chosen as for OME-Zarr:
  the finest within the GPU's 3D texture size and 64 Mi voxels over the
  enabled channels. A channel's plane at each z is the loader of its IFD:
  the shown plane's or a recent plane's when the 2D view has it open, else
  opened for the read, as the `Z plane` slider opens it (the IFD, its
  pyramid's directories and their tile offsets). The tiles of the level
  are fetched as the canvas fetches them, 12 at a time across planes, each
  fetch naming the tiles after it so that tiles stored together share a
  request, and decoded in the tile decode workers (on the main thread where
  there are none). Progress counts the planes whose tiles are all read.
  Turning the channel off or leaving 3D stops the reads. A tile the file
  leaves out is zeros. A stack of RGB samples (`SamplesPerPixel` 3) has no
  3D view. A file without `SubIFDs` has one level, which must itself fit,
  or the status says the image is too large.
- **CZI.** The loader makes its own levels, halving x and y and keeping
  every plane, and reads each plane whole to average it down, so `Planes`
  saves the most here. Each plane's voxels are kept in IndexedDB, so a plane
  is read once: see [CZI](czi.md). LIF and ND2 stacks are read the same way
  (ND2 2026-12-11, its frames shared between the channels' reads): see
  [LIF](lif.md) and [ND2](nd2.md).
- **Planes.** `Planes` in the toolbar reads every 2nd, 4th… plane of the
  dataset image's stack from the first (powers of two, while at least four
  planes are left; CZI 2026-12-04, OME-Zarr, BigDataViewer and OME-TIFF
  2026-12-07), kept for the dataset across 2D and 3D and in the link
  (`planeStride=`). The plane spacing widens to match, and the planner takes
  the finest level that fits the planes read. Custom layers are read at
  every plane. An OME-Zarr level whose z is reduced takes as many fewer of
  its own planes: every 4th plane of the image is every 2nd of a level with
  half the planes. OME-Zarr reads only the chunks that hold a plane to
  read; a sharded level is still read a whole shard per request unless the
  planes it would read for nothing cost more than the extra requests of
  reading its chunks one by one (`src/zarr/volumeSlabs.ts`, which counts a
  request as 512 KiB). An OME-TIFF stack opens and reads only the IFDs of
  the planes it takes.
- **Plane spacing.** An OME-TIFF stack's is `PhysicalSizeZ` with its unit.
  Without it the spacing is unknown, as for an OME-Zarr `z` axis without a
  length unit: planes are drawn as thick as a pixel is wide, and the status
  says so rather than showing a spacing the file does not give.
- **Textures.** An 8-bit volume is uploaded as it is (`r8unorm`). Other dtypes
  are divided by their largest magnitude and uploaded as half floats
  (`r16float`), so the contrast window still applies to raw values.
- **Drawing.** `VolumeViewer` (`src/components/VolumeViewer.tsx`) is a second
  deck.gl canvas with an `OrbitView`, drawn over the 2D view, which stays
  mounted. `VolumeLayer` (`src/rendering/volumeLayer.ts`) draws the box's back
  faces and marches a ray through one 3D texture per channel, about one sample
  per voxel crossed. `Max intensity` adds each channel's colour times its
  brightest windowed value along the ray, like the 2D view adds channels.
  `Translucent` composites front to back; a voxel's opacity grows with the
  square of its windowed value, so faint background does not fog the volume,
  and `Opacity` sets how many full-intensity voxels hide what is behind.
  The mode is kept for the dataset across 2D and 3D and in the link
  (`imageRendering=`, 2026-12-13). A dataset opens with its link's, else its
  collection's, else its manifest's `defaults.imageRendering`, else
  `Max intensity`.
- **Depth.** Planes are spaced by the z scale when `z` has a length unit, or
  when no spatial axis has a unit (the store's own units). Otherwise the
  spacing is unknown, and a plane is drawn as thick as a voxel of the level
  is wide. `Depth` stretches z from ×0.25 to ×16.
- **Custom layers.** Each custom image layer that is a z-stack (OME-Zarr or
  OME-TIFF) with a channel turned on is read and drawn with the dataset image
  as a volume of its own, with its own channels' colours and contrast
  windows and its own opacity, as in 2D (`morphologyVolumePlan.ts`). The
  dataset image's volume stays centred on the origin and a layer's box is
  placed against it as 2D places the layer: from its image's origin in the
  dataset (a custom layer's is 0, 0), at its own pixel size, so a layer with
  pixels twice as wide covers twice the extent. Stacks give no z offset
  (OME-TIFF has none the viewer reads; an OME-Zarr `translation` is ignored
  as in 2D), so every stack starts at z = 0, and `Depth` stretches all of
  them. The layers' pictures are added to the image's, as 2D adds channels,
  so a volume does not hide another; each is scaled by its opacity (the
  Image section's `Dataset image opacity`, or the layer's `opacity` slider;
  0 hides it, and so does unchecking the Image section). In `Translucent`
  mode each volume is composited on its own and then added, so a bright
  volume does not hide one behind it. The view fits every volume. A layer
  draws at most six channels, like the image.
- **Sharing memory.** All the volumes together keep to the 64 Mi voxel
  budget, and each to the GPU's 3D texture size (`planVolumeLevels`,
  `src/data/imageVolume.ts`). The dataset image and then the layers, in the
  order of the Layers panel, are planned in priority order. A volume whose
  coarsest level does not fit alone is left out ("even its coarsest level is
  too large"), and so is one whose coarsest level does not fit beside the
  coarsest levels of those before it ("leave no room"). Otherwise the volume
  holding the most voxels (channels counted) is stepped to its next coarser
  level, the later one first when two are equal, until all fit. A layer
  with no channel on takes no memory and is not read. Adding a layer can
  therefore make the image, or another layer, read at a coarser level and
  read again; turning a channel on or off does the same, as it does for a
  single image. The status says each volume's level, and "Coarser than it
  would be alone, as the volumes share the 3D view's memory" when it is
  coarser than it would get with the memory to itself.
- **Layers not drawn.** A layer that is not a z-stack is left out with a
  note under the status, not shown as one plane: a 2D image has no z to
  put a plane at, and the viewer does not choose one. The same note covers a
  stack the 3D view cannot read (RGB TIFF samples). A layer, or a dataset
  image, whose axes are flipped or swapped in the dataset
  (`ImageFramePlacement`) is left out too, since volumes are not turned to
  follow; custom layers opened from a URL are not placed that way. While the
  dataset image itself is too large to draw, layers are not read. The 3D
  view still opens only for a dataset image that is a z-stack.
- **Cells and transcripts.** The cells and transcripts of the main view are
  drawn with the volume (`volumeOverlay.ts` and `volumeOverlayLayers.ts` in
  `src/rendering`), in the volume's own frame, so `Depth` stretches them with
  it. They are what the 2D view already holds: the 3D view reads nothing for
  them.
  - **Frame.** The points are placed in the dataset image's volume (the one
    centred on the origin that custom layers are placed against), never in a
    layer's. x and y are the dataset's micrometres, taken as a share of the
    way across the image (its corner and size), so the volume's edges are the
    image's edges at every level. The volume is drawn as stored, so any flip
    or swap of axes the dataset places the image by is undone for the points;
    a placement that cannot be undone draws none and says so.
  - **z.** A cell is at its own z when the data gives one (a third column of
    obsm `spatial`), and a transcript at its z location, in micrometres from
    the first plane's near face, as x and y are from the image's corner. That
    is assumed, not read: the image's metadata gives no z origin. A cell or
    transcript with no z, and every one when the image gives no plane
    spacing, is drawn on the z plane the 2D view shows, which `Z plane`
    moves. The status names it ("Cells: 900, on z plane 5 of 8 (the cells
    have no z)."). Xenium cells have no z: `z_centroid` is not read.
  - **Cells.** The `Cells` checkbox, `Cell fill opacity`, `Cell point size`
    and `Cell color` apply as in 2D, through the same colouring
    (`useCellPointColors`): genes, clusters, metadata and the Python
    console's layers. A cell the colouring fades back (an unchecked class,
    which 2D draws at a sliver of its opacity) or Python hides is left out.
    A ball's radius is the 2D view's, in micrometres. More cells than the main
    view draws at rest (the performance budget's `overviewRenderCellLimit`;
    AnnData has none) are drawn as the same even sample, and the status says
    so. Outlines and the Python console's rings are not drawn.
  - **Transcripts.** `Show transcripts` applies. They are the exact points the
    2D view read for its region, so its limits are the limits: the selected
    genes, `Min QV`, `Gene-only calls`, the `Exact budget` (the status says
    when the read stopped at it), gene colours and eyes, `Transcript opacity`
    and `Point size`. The region is the 2D view's, which stays while the 3D
    view covers it: to draw others, return to 2D, zoom or change genes there,
    and open 3D again. Where the 2D view shows density squares, which have no
    z, none are drawn and the status says so.
  - **Depth testing.** Cells and transcripts are balls that face the camera,
    drawn after the volume. The volume writes no depth, having no surface (it
    is rays marched through a texture), so it never hides a point: a point
    blends over it by its own alpha, and a transcript behind a bright
    structure is still seen. Points hide one another by depth, so a transcript
    in front of a cell covers it, and a cell shows through by the fill opacity.
  - **Hover and click.** A cell or transcript shows the 2D view's tooltip, and
    a click opens the same Cell card or pins the transcript, as in 2D.
- **Link and manifest.** The share link carries `imageView=3d` while the 3D
  view is open, and its camera once moved (`imageCamera=`, the target, zoom
  and rotations), which the view opens at again; a dataset manifest's `"imageView": "3d"` default opens it
  (`imageView=2d` in a link undoes that). Either applies once the image is
  read; an image that is not a z-stack of a format listed below opens in 2D.
  Custom layers are in the link as always.

## Known Limitations

- The 3D view shows OME-Zarr, BigDataViewer, OME-TIFF, CZI, LIF and ND2 z-stacks, as the
  dataset image and as custom layers. It draws the cells and transcripts of the main view as
  points (above), but no outlines, ROI or measurement. A custom
  layer that is not a z-stack is not drawn, and layers are placed by their
  pixel size and origin in x and y only: stacks are aligned at z = 0, since
  neither format gives the viewer an offset. It keeps to the 3D texture size
  the GPU reports (2,048 voxels a side until it does; WebGL2 only promises
  256). The link keeps whether the 3D view is open and its camera, not its
  rendering, depth or opacity. Opening each plane of an OME-TIFF stack reads
  all of its pyramid's tile offsets, level 0's too (12 to 16 bytes a tile),
  though only one level is drawn, so a stack of many planes takes a few
  requests and some of that per plane to start.
