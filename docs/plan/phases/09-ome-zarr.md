# Phase 9 — OME-Zarr Image Pyramids (Recorded From Git)

Shipped on 2026-07-10 (`f9560ee`) with later fixes. Not planned in advance.

- [x] Open OME-Zarr images (Zarr v2 or v3) as image-only sources, from a
      `.zarr`/`.ome.zarr` URL, a `zarr.json` or `.zattrs` URL, or a folder whose
      root metadata holds OME multiscales (see [5.5](../data-contracts.md#55-ome-zarr-images-phase-9)).
- [x] A shared `ImagePyramidLoader` interface for TIFF and OME-Zarr, so the
      morphology canvas, channel controls, and auto-contrast work unchanged.
- [x] OME-Zarr custom image layers in the Layers tab, next to OME-TIFF. HTTP
      URLs that fail are retried over HTTPS.
- [x] Treat `403` as "missing" for metadata keys only, for buckets that deny
      listing; use consolidated metadata when present (`9c0d221`, 2026-10-13).
- [x] Chunk `403`s are read as missing (the fill value) when the host also
      refuses a key that cannot exist, asked once per store at its first
      chunk `403`; chunks read as missing are listed in Data access notes,
      and refused ones get a notice over the view (2026-12-09, user; see
      [4.10](../decisions.md#410-zarr-store-access-phases-910)). Found on
      SE_ISS `mouse_pasta.sdata`, whose four fill-value table chunks
      zarr-python 3 had not written.
- [x] Render index-labelled 8-bit three-channel images as RGB; split chunks over
      512 px into virtual tiles backed by a shared decoded-chunk cache
      (`10e3470`, 2026-11-06).
- [x] Decode chunks in the Zarr decode worker pool, with a main-thread fallback
      (`92defed`, 2026-11-06).
- [x] bioformats2raw stores (BioImage Archive): open the first series listed
      in `OME/.zattrs`, or `0`, and start on `omero.rdefs.defaultZ` and
      `defaultT` (`e6b8e66`, 2026-11-14, #96). S-BIAD493's plane 0 is nearly
      empty; its `defaultZ` is the middle of 41.
- [x] The `Z plane` control for OME-Zarr z-stacks, starting on `defaultZ` or
      else the middle plane (`4144364`, 2026-11-14, #97).
- [x] A z-stack without a channel axis (`z, y, x`, such as the OME-NGFF 0.5
      SciVis `engine.ome.zarr`) is one grayscale channel, so it gets the
      `Z plane` control too (2026-11-18).
- [x] A 3D view of OME-Zarr z-stacks: `View` › `3D` reads the enabled
      channels at the finest level within 64 Mi voxels and 2,048 per side, and
      ray-marches them in a deck.gl `OrbitView` with `Max intensity` and
      `Translucent` modes and a `Depth` stretch (2026-11-18).
- [x] An image group inside a `.zarr` store, such as `sample.zarr/images/he`
      or a bioformats2raw series `image.zarr/0`, is read as OME-Zarr: a path
      below a `.zarr` folder whose last part has no dot (#114, 2026-11-15).
      The group is read on its own, without a SpatialData store's
      transformations.

Known gaps:

- [x] Only `t = 0` and `z = 0` are shown. Since 2026-11-14 z planes have
      the `Z plane` control.
- [x] Only one `t` is shown: `omero.rdefs.defaultT`, else 0. Since
      2026-11-25 `Time point` and `Play time points` choose and play time
      points ([Phase 28](28-time-points.md), PR 431).
- [x] The 3D view's camera was not in the share link, which kept only
      that the view is open (`imageView=3d`). Since 2026-12-11 it keeps the
      camera once moved, `imageCamera=x,y,z,zoom,rotationX,orbit` as the
      stack's `sectionCamera=` (`src/components/orbitCamera.ts`), told by
      the view once it rests for 180 ms; the view opens at it, and Fit
      leaves it out again.
- [x] The 3D view's `Rendering` was in no link, manifest or collection, and
      went back to `Max intensity` each time the view opened. Since
      2026-12-13 it is kept for the dataset across 2D and 3D and in the
      link as `imageRendering=translucent` (`mip` only to undo a default),
      and `defaults.imageRendering` sets it in a manifest or a collection.
      **DECISION** (2026-12-13, Claude): a collection's applies to every
      dataset opened from it and replaces the manifest's, as its `segment`
      does, because sections imaged alike are drawn alike; a link value
      that cannot be read leaves the default. `Opacity` and `Depth` still
      start at 50% and ×1 each time the view opens.
- [x] The 3D view showed OME-Zarr images only. The link has kept the view
      itself as `imageView=3d` since 2026-11-18, and cells placed in 3D have
      a 3D view of their own, `cellView=3d` (Phase 24, 2026-11-20). Since
      2026-11-29 it keeps to the GPU's own 3D texture size, which the main
      view's WebGL context gives, rather than 2,048. Since 2026-11-30 it
      shows OME-TIFF z-stacks (`readTiffVolume`) and custom z-stack layers,
      which share the GPU budget (`planVolumeLevels`) and are drawn
      additively, and draws cells and transcripts with the volume, in the 2D
      view's colours, at their own z where the image gives its plane spacing
      (Xenium cells' `z_centroid` is not read yet), with hover and click as
      in 2D. The volume writes no depth, so points always show.
- [x] Custom image layers (OME-TIFF and OME-Zarr) had no `Z plane` control.
      Since 2026-11-30 a custom layer that is a z-stack has a `Z plane`
      slider of its own (`useCustomLayerPlaneWorkflow`), kept in the link as
      `customImageZ`.
- [x] No IndexedDB caching of OME-Zarr chunks. Closed by the optimization
      pass's O14 (2026-11-26): a sharded array's range reads are cached;
      whole chunk files come from Chromium's HTTP cache. See
      [OME-Zarr Shard Ranges Kept Across Loads](optimization-pass/2026-11-26-ome-zarr-shard-ranges-kept-across-loads.md).
- [ ] No E2E test checks what the 3D volume view draws against the data.
      Smoke tests open an OME-Zarr z-stack in it to check that it gives back
      its WebGL context (#203), that axe finds nothing with it open, and that
      its screenshot matches the screen; the nightly examples test loads one
      OME-Zarr image.
