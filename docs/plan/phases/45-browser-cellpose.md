# Phase 45 — Cellpose In The Browser

Requested 2026-12-12 by the user: run Cellpose in the browser on a small
area of an image, to find the settings before the whole image is segmented
elsewhere, on channels the user picks.

Today an image source opens a segmentation made elsewhere (Phases 25, 41)
and measures its cells (Phase 34); nothing in the viewer segments. A user
tuning Cellpose runs it, opens the mask, changes a threshold and runs it
again, each round outside the viewer.

The model and the library, as checked on 2026-12-12:

- Cellpose-SAM (`cpsam`) is the model Cellpose 4 runs. Its FP16 ONNX
  export, `cpsam_fp16.onnx` (616,901,562 bytes, BSD-3 from Cellpose), is on
  Hugging Face at `jax-image-tools/cellpose-sam-onnx` (The Jackson
  Laboratory; the same file is at `Ballon999/cellpose-sam-onnx`). Hugging
  Face sends CORS headers and answers Range requests.
- `cellpose-js` 0.6.0 (MIT, `TheJacksonLaboratory/cellpose-js`, peer
  dependency `onnxruntime-web` ~1.26.0) ports Cellpose-SAM's
  preprocessing, tiling (256 px tiles, fixed by the export), tile averaging
  and flow dynamics to TypeScript on ONNX Runtime Web's WebGPU backend, in a
  worker of its own. Its parity tests compare it with Cellpose at `a54cb48`.
  Its authors give 277 ms per tile on an M1 Max, and 74 ms of dynamics for a
  400 × 400 image.
- What it lacks for this phase: it normalises each input by the crop's own
  percentiles (D7); it has no `flow_threshold` check, `min_size` or hole
  filling, which Cellpose 4 runs by default (0.4 and 15 pixels); its
  network output stays in its worker, so every change reruns the network
  (D11); it does not check the weights' SHA-256; and it copies the input to
  its worker. M1 patches these in (D3).

## Decisions

- **D1 — Tune on a region, segment elsewhere.** DECISION (user,
  2026-12-12): the browser segments a region to find settings; the whole
  image is segmented outside the browser with the exported script (D13) and
  opened through Phase 25. DECISION (Claude, 2026-12-12): whole images are
  not segmented in the browser. Why: at 277 ms a tile, a 40,000 × 40,000
  pixel slide (about 24,000 tiles) takes about two hours on an M1 Max,
  longer on most laptops.
- **D2 — Cellpose-SAM through `cellpose-js`, weights from their source.**
  DECISION (user, 2026-12-12): the model runs through `cellpose-js`, and
  its weights come from the authors' Hugging Face repository at a pinned
  revision (`jax-image-tools/cellpose-sam-onnx`, revision
  `9fd9d39358e6dcb2d0d172cffb9509f2f8977e78`, SHA-256
  `52fd6881ecf91f81a6f3aa507c9c12309ffb65f794dab8106f560c38cc6bb72f`).
  No model is copied into the repository or hosted by us.
- **D3 — `cellpose-js` patched.** DECISION (user, 2026-12-12):
  `cellpose-js` is pinned exactly and patched with patch-package, as
  hyparquet, zarrita and geotiff are. The patch adds:
  - `normalize: false`, for an input the app has normalised (D7);
  - Cellpose's `flow_threshold` check (`remove_bad_flow_masks`, with the
    flows of the masks from `masks_to_flows`) and `min_size` with hole
    filling (`fill_holes_and_remove_small_masks`);
  - two calls in place of one: run the network and keep its output in the
    worker, then compute masks from the kept output with new settings (D11);
  - a SHA-256 check of the downloaded weights;
  - the input moved to its worker by transfer, not copied.

  Why a patch: quicker than a port. It is a patch on compiled JavaScript,
  so an upgrade of `cellpose-js` means redoing it.

- **D4 — The user picks the channels.** DECISION (user, 2026-12-12):
  Cellpose-SAM's up to three inputs are filled from the image's channels,
  listed by the names the channel controls show. An RGB image (H&E) gives
  its red, green and blue as the three inputs. Only the picked channels are
  read.
- **D5 — An input can combine channels.** DECISION (Claude, 2026-12-12):
  each input is one channel, or several merged by maximum or sum after each
  is normalised (D7), as Mesmer merges membrane markers. Why: a multiplex
  panel spreads the membrane signal over several markers, and three inputs
  are few for a 19- or 61-plex panel.
- **D6 — No channel picked by its name.** DECISION (Claude, 2026-12-12):
  the inputs start from the channels that are on, in their order, up to
  three; the user changes them. A channel named DAPI is not chosen for being
  named DAPI (the working rule "Read what the file says"). M2 lets a
  manifest, collection or link name the channels explicitly.
- **D7 — Normalisation from the whole image, as fixed values.** DECISION
  (Claude, 2026-12-12): each picked channel's low and high values are its
  1st and 99th percentiles (Cellpose's) over the whole image, sampled at a
  coarse level by the auto-contrast sampler (`morphologyContrast.ts`). The
  values are shown and can be edited. The app normalises the inputs with
  them and runs `cellpose-js` with `normalize: false` (D3); the exported
  script does the same. Why: Cellpose normalises by the percentiles of
  whatever image it is given, so a crop and the whole slide would see
  different inputs and the same thresholds would find different cells. The
  display window and colours are never used.
- **D8 — The region and its level.** DECISION (Claude, 2026-12-12): the
  region is the drawn selection shape (the Selection card's `New shape` on
  an image source), or the view when there is none. A non-rectangular shape
  is read by its bounding box, and only cells whose centroid lies inside it
  are kept. It is read at a chosen level, full resolution by default, listed
  with its µm per pixel and the region's size. A z-stack or time series is
  segmented at the plane in view. `Run` asks above 2,048 × 2,048 pixels and
  refuses above 4,096 × 4,096; M1 checks both numbers.
- **D9 — Where the work runs.** DECISION (Claude, 2026-12-12): the
  region's tiles are read and decoded by the existing paths
  (`fetchTileBytes` with the tile decode pool's `decodePixels`; OME-Zarr's
  `loadTilePixels`). A worker of the app's assembles, normalises and merges
  them into the inputs and transfers them to the main thread, which hands
  them to `cellpose-js`'s worker (by transfer, D3). That worker runs ONNX
  Runtime Web on WebGPU and the dynamics. The app's worker traces the
  resulting mask (D12). Cellpose-SAM needs WebGPU and `Float16Array`;
  without them the group says why and `Run` is disabled. ONNX Runtime's
  `.wasm` and `.mjs` files ship with the build, same-origin, never from a
  CDN.
- **D10 — Weights downloaded on request and kept.** DECISION (Claude,
  2026-12-12): the weights are fetched the first time Cellpose-SAM runs,
  after a question that gives their size ("Cellpose-SAM downloads 617 MB
  once. Download?"), with progress and `Cancel`. They are kept in
  `cellpose-js`'s own IndexedDB cache, not the byte-range cache, which
  617 MB would empty. The group shows that they are kept, with `Remove`;
  Clear Saved Data deletes them too. A failed download, a wrong SHA-256 or
  a refusal is shown in the group.
- **D11 — Thresholds recompute only the masks.** DECISION (Claude,
  2026-12-12): the network's output for the last run is kept in
  `cellpose-js`'s worker (D3), so changing `flow_threshold`,
  `cellprob_threshold`, `min_size` or `niter` recomputes only the masks. A
  change of channels, normalisation, level, region or diameter reruns the
  network. `Diameter` is blank by default, as Cellpose 4's (no resize); with
  one set, the dynamics run at the image's resolution (`resample`, which is
  Cellpose's default and the opposite of `cellpose-js`'s).
- **D12 — The preview is its own outline layer.** DECISION (user,
  2026-12-12): the preview is drawn beside an imported segmentation, as a
  second outline layer in its own colour ("Cellpose-SAM preview"), so it
  can be compared with a study's mask; hovering an outline names its layer
  and label. The mask is traced to polygons in full-resolution image pixels,
  offset to the region. DECISION (Claude, 2026-12-12):
  `Use as Segmentation` makes the preview the image's imported segmentation
  (one at a time, plan 25) as an in-memory polygon segmentation, after a
  question when one is open, so `Measure Cells` (plan 34) works on it
  unchanged. The preview is not kept in the link.
- **D13 — Exported as a Python script and settings.** DECISION (user,
  2026-12-12): `Copy Script` and `Download Script` give a Python script
  that reads the image at the level and plane used, builds the inputs from
  the picked channels (D5), normalises them with the fixed values (D7) and
  calls Cellpose 4 with `normalize=False` and the settings used.
  `Download Settings` gives the same as JSON for a pipeline. The script
  reads TIFF formats with `tifffile` and OME-Zarr with `zarr`; for other
  formats the read is a marked line to fill in. Why a script rather than
  the CLI: Cellpose 4's CLI selects no channels (`--chan` is deprecated),
  combines none, and takes no fixed normalisation values.
- **D14 — Cellpose-SAM is offered once it matches Python.** DECISION
  (Claude, 2026-12-12): M1 is not done until its masks on the reference
  crops match Python Cellpose 4's, run with the same inputs and settings:
  matched cells (IoU at least 0.5) and the median IoU, recorded in
  Validation. Why: settings found in the browser are only worth exporting
  if Python finds the same cells with them.
- **D15 — StarDist left out.** DECISION (user, 2026-12-12): this phase is
  Cellpose only. Found on the way, for later: Neurodesk's BSD-3 JavaScript
  port of StarDist's post-processing (`packages/stardist` in
  `neurodesk/webapps`, not on npm) reproduces Python StarDist 0.9.1's label
  images byte for byte, and ONNX exports of StarDist's four pretrained
  models are on Hugging Face (`neurodeskorg/webapps`, revision
  `2cc5042a0fad34811857bbdf89b1172bda338af4`, `stardist/models/`).

## M1. Preview With Cellpose-SAM

- [ ] A. The patch (`patches/cellpose-js+0.6.0.patch`) with D3's five
      changes; its tests against `.npy` fixtures that a script makes with
      pinned Python Cellpose (flows and cell probability in, masks out: data,
      no model).
- [ ] B. Region reader (`src/segmentation/regionPixels.ts`): the tiles of a
      level under a bounding box, for the picked channels, through
      `fetchTileBytes` and `decodePixels` (TIFF, ND2, CZI, LIF, PNG and
      JPEG) or `loadTilePixels` (OME-Zarr), the image's placement through
      `src/data/coords.ts`. Check BigDataViewer's loaders.
- [ ] C. Inputs (`src/segmentation/segmentationInputs.ts`): whole-image
      percentiles per channel from the auto-contrast sampler, the fixed
      normalisation, merging by maximum or sum (D5), RGB images (D4).
- [ ] D. Segmentation worker (`src/workers/segmentation.worker.ts`, its
      core, messages and pool): the inputs assembled, normalised and merged
      from decoded tiles and transferred out; the mask traced to polygons
      and filtered by a non-rectangular region's shape (D8, D12).
- [ ] E. Cellpose runner (`src/segmentation/cellposeRunner.ts`): ONNX
      Runtime's files from the build (`configureOrt`), `cellpose-js` kept out
      of Vite's dependency pre-bundling if its worker URL needs it, the
      WebGPU and `Float16Array` check, the download question, progress, SHA
      check and `Cancel` (D10), the network and mask calls (D11), `Remove`
      and Clear Saved Data.
- [ ] F. Preview layer: a second outline layer on the canvas beside the
      imported segmentation, its colour, opacity and hover (D12);
      `Use as Segmentation`.
- [ ] G. The Segmentation section's `Segment Region` group
      (`src/features/segmentation/`): inputs (D4–D6), level and region size,
      normalisation values, `Diameter`, `Run`, the question and refusal of
      D8, progress, the thresholds, the timing line ("312 cells in 6.4 s,
      16 tiles"), and the export buttons.
- [ ] H. Export (`src/segmentation/cellposeScript.ts`): the script and the
      settings JSON (D13).
- [ ] I. Fidelity script (`scripts/cellpose-fidelity/`, a uv project with
      pinned Cellpose): runs Python Cellpose-SAM on the reference crops with
      the settings JSON and compares masks (D14). Run by hand, not in CI.
- [ ] J. Tests: the region reader against a fixture's pixels, the inputs,
      the worker core, the tracing and shape filter, the script for each
      input form, the runner against a stub of `cellpose-js`, and the group
      in an App test and a smoke test with a stub segmenter injected. CI has
      no GPU and the repository holds no models, so Cellpose-SAM itself runs
      only in the fidelity script.
- [ ] K. Docs and records: the Segmentation section in
      [Layer panel](../../ui-reference/layer-panel.md#segmentation),
      [Image-only and GeoJSON](../../image-only-and-geojson.md), the user
      guide, [Workers](../../architecture/workers.md),
      [Platform Availability](../../ui-reference/platform-availability.md),
      `src/segmentation/` in Architecture's Source Layout, and ONNX Runtime
      Web with the weights rule (D9, D10) as decision 4.13 in
      [decisions](../decisions.md).

## M2. Settings In Links And Manifests

- [ ] L. The link keeps the inputs, level, normalisation, diameter and
      thresholds (`segment=`), filling the group without running it: a link
      never downloads weights or runs the model as it opens.
- [ ] M. A manifest's and a collection's `defaults` can name the inputs by
      channel name or ID, as `channels` and `channelSets` do (D6), with the
      schemas and [Dataset manifest](../../dataset-manifest.md).

## Reference Datasets

- Diatoms, ND2 brightfield (`examples/bia/S-BIAD4366.json`): the study's
  Cellpose-SAM mask, 216 cells over 2304 × 2304. The fidelity check runs
  Python Cellpose-SAM itself, as the study's settings are not known; the
  study's mask, drawn beside the preview (D12), is a second look.
- Tonsil, PhenoCycler OME-TIFF (`examples/bia/S-BIAD2491-mesmer-mask.json`):
  DAPI and 13 markers with the study's Mesmer mask; DAPI with merged
  membrane markers as inputs (D5).
- Astroglial cells, PNG (`examples/github/Astrolglial-cell-segmentation.json`):
  a small image with a Cellpose GUI segmentation, for a quick run.
- H&E, RGB inputs: the Sanger kidney NDPI of Phase 19, or SVS `S-BSST129`
  of Phase 16.
- Timings on the Xenium demo's morphology image opened as an OME-TIFF
  (PLAN.md, Reference Datasets).

## Risks

- `cellpose-js` is young (0.6.0, last pushed 2026-08-26) and the patch is
  on its compiled code (D3). D14 decides whether it is good enough; parity
  tests of the patched parts come with A.
- The weights come only from their authors' repository (D2). The pinned
  revision and SHA-256 stop silent changes, but if the file is removed,
  `Run` fails with that message until another source is chosen.
- 617 MB of weights and a ViT-L on the GPU: M1 measures the memory and the
  time on an 8 GB laptop as well as an M-series Mac. WebGPU inference shares
  the GPU with deck.gl, so drawing may stutter while it runs.
- WebGPU: Chrome and Edge, Safari 26, Firefox on some platforms. Elsewhere
  the group says it cannot run.
- No GPU in CI and no models in the repository: Cellpose-SAM is checked by
  hand (I), and the App and smoke tests use a stub (J).

## Not In This Phase

Whole-image segmentation in the browser (D1); 3D segmentation; StarDist
(D15); InstanSeg; micro-sam's click-to-segment; classifiers trained on Save
As Class; segmentation on the morphology images of Xenium, SpatialData and
other platforms (DECISION, user, 2026-12-12: image sources only, the
platform whose Segmentation section this is); Cellpose 3's models (`cyto3`,
`nuclei`); a QuPath script.
