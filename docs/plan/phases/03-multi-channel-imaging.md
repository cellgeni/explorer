# Phase 3 — Imaging: Multi-Channel

- [x] Parse the multi-file `morphology_focus_000N.ome.tif` channel set from
      OME-XML, with per-channel name, colour, and contrast.
- [x] Multi-channel compositing with per-channel colour, min/max, and on/off
      (Canvas2D; see [4.4](../decisions.md#44-image-layer--decision-custom-jpeg-2000-path-gpu-windowing-under-a-2d-canvas)).
- [x] **Dropped** by the user: JPEG XR decoder (WASM).
- [x] Z-stack plane selector for OME-TIFF z-stacks such as `morphology.ome.tif`
      (`Layers` → `Z plane`, share link `z`; deferred, then done 2026-11-09).
- [x] Per-channel histogram and auto-contrast.
- [x] Channel search and an `Active only` filter for lists of 8 or more
      channels, such as the 61-channel QPTIFF (2026-11-13).
- [x] An `All channels on` checkbox over the rows of lists of 2 or more
      channels, acting on the channels a search matches (2026-12-08). Named
      for the state it shows: "All channels" read as a filter beside
      `Active only`, and the selection tools own "Select".

Notes:

- Channel metadata: ID, index, name, focus-file name, purpose, RGB colour, and a
  default contrast range from the OME pixel type.
- Auto-contrast samples the coarsest pyramid level, crops padded edge tiles,
  computes robust percentiles, and draws a histogram from the same samples. It
  runs automatically when an image finishes loading; the `Auto` buttons rerun it.
  Since 2026-11-13 tiles are decoded and sampled in workers.
- Grayscale intensity drives both channel colour and alpha, so enabled channels
  do not fill tiles with solid colour.

Definition of done: DAPI, boundary, and interior stains composited with
independent controls.
