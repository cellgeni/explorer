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
  hyparquet, zarrita and geotiff are. As built in M1 (Claude, 2026-12-12),
  the patch adds:
  - `normalize: false`, for an input the app has normalised (D7);
  - `predictFlows`, which returns the averaged network output at the
    input's resolution (Cellpose's `resample`) instead of masks, tiled as
    Cellpose's `run_net` tiles: the image padded by `get_pad_yx` first, so
    tiles fall where Cellpose's do, and the padding cut off after (D11);
  - a SHA-256 check of the downloaded weights, the cache keyed by the hash
    (no `HEAD` probe), the weights kept as a `Blob` (Chromium refuses an
    IndexedDB value over about 127 MiB), a callback for a failed cache
    write in place of `console.warn`, and `isModelCached`;
  - `prepareModel`, applied to the weights after each fetch or cache read,
    before the session is made (D16);
  - the input moved to its worker by transfer, not copied, and
    `cellpose-js/postprocess` exported for the app's worker.

  Cellpose's `flow_threshold` check (`remove_bad_flow_masks`, with the
  flows of the masks from `masks_to_flows`) and `min_size` with hole
  filling (`fill_holes_and_remove_small_masks`) are ported to the app's
  TypeScript (`src/segmentation/cellposeMasks.ts`) rather than patched in:
  they are new code, which a patch on compiled JavaScript would make hard
  to test. Why a patch for the rest: quicker than a port. It is a patch on
  compiled JavaScript, so an upgrade of `cellpose-js` means redoing it.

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
  CDN. 2026-12-13 (Claude): WebGPU here means an adapter too. The check was
  only that `navigator.gpu` exists, so a browser with hardware acceleration
  off, or headless Chromium, offered the 617 MB download and then failed;
  the group now asks `navigator.gpu.requestAdapter()` first (a11y-ui review
  ISS-194).
- **D10 — Weights downloaded on request and kept.** DECISION (Claude,
  2026-12-12): the weights are fetched the first time Cellpose-SAM runs,
  after a question that gives their size ("Cellpose-SAM downloads 617 MB
  once. Download?"), with progress and `Cancel`. They are kept in
  `cellpose-js`'s own IndexedDB cache, not the byte-range cache, which
  617 MB would empty. The group shows that they are kept, with `Remove`;
  Clear Saved Data deletes them too. A failed download, a wrong SHA-256 or
  a refusal is shown in the group.
- **D11 — Thresholds recompute only the masks.** DECISION (Claude,
  2026-12-12): the network's output for the last run is kept in the app's
  segmentation worker (as built in M1, rather than in `cellpose-js`'s), so
  changing `flow_threshold`, `cellprob_threshold`, `min_size` or `niter`
  recomputes only the masks. A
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
  Added in M1 (Claude, 2026-12-12): the script asks for
  `pretrained_model="cpsam"`. Cellpose 4.2's default is `cpsam_v2`, a
  successor uploaded to `mouseland/cellpose-sam` on 2026-05-17; the ONNX
  export was made with Cellpose 4.1.1 from `cpsam`, and `cpsam_v2`'s output
  differs from it. `Download Mask` saves the preview's label mask at its
  level as `.npy`, for the fidelity script and for a study's own checks.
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
  `2cc5042a0fad34811857bbdf89b1172bda338af4`, `stardist/models/`). Built
  as [Phase 46](46-browser-stardist.md) on 2026-12-16.
- **D16 — The export's neck scaled on load.** DECISION (Claude,
  2026-12-12): the FP16 export's first neck convolution
  (`encoder.neck.0.weight`, 256 × 1024 × 1 × 1, no bias) gives values near
  400 on real images, and the LayerNorm after it squares them past
  float16's largest value, 65,504. WebGPU computes in float16 throughout,
  so those tokens normalise to noise: on the astroglial PNG, the browser's
  cell probability correlated 0.52 with Python Cellpose's on the same
  tiles, and its masks matched with F1 0.78. ONNX Runtime on a CPU and
  PyTorch in bfloat16 do not overflow there; PyTorch in float16 does
  (0.84). The LayerNorm undoes a scale of its input, so the convolution's
  weights are divided by 8 in memory once checked, before the session is
  made; the cache and the file stay as published. After it the correlation
  is 0.9999. Why not another export: the weights come only from their
  authors' repository (D2), which publishes FP16 alone.
- **D17 — The settings in a link sit under the user's changes.**
  DECISION (Claude, 2026-12-12): `segment=` is one value of `;`-separated
  `key:value` entries (`inputs`, `level`, `diameter`, `flow`, `cellprob`,
  `minsize`, `niter`, `norm`), as `channelSets=` is one value. It names
  channels by name, or by ID where names repeat or are blank, as
  `channelSets=` does (D6), and an input's channels are joined by `|`:
  `+`, the first choice, reads as a space in a link typed by hand. It writes
  only what differs from where the group starts, with every picked channel's
  normalisation once computed, so a link runs on the same values. The
  group's state holds only the user's changes, over the settings the open
  dataset's link, manifest or collection gives, so nothing is set from an
  effect and another image starts again from those settings; the
  thresholds now reset with the image too, where M1 kept them. While
  nothing is changed the link writes the settings as they came, so a
  manifest's stay out of it. Why: a link opens the group as it was shared
  and never downloads or runs the model (L).
- **D18 — A collection's `segment` replaces the manifest's.** DECISION
  (Claude, 2026-12-12): unlike `channelSets`, which join by name, a
  collection's `defaults.segment` replaces the dataset manifest's whole,
  for every dataset it lists. Why: the inputs, normalisation and thresholds
  are tuned together; mixing one source's inputs with another's
  normalisation would give settings neither chose.
- **D19 — The preview is cyan by default.** DECISION (user, 2026-12-12,
  on Claude's recommendation): the preview's outlines start cyan
  (`#22d3ee`) on every image, not pink (`#f472b6`); `Preview colour` still
  changes them. Why: the pink was 6 to 8 from eosin in CIEDE2000, so its
  outlines disappeared on H&E. Cyan is 57 or more from typical hematoxylin
  and eosin colours and 71 from black, and stays apart from the imported
  segmentation's green (`#4ade80`) under red-green colour blindness (39),
  where yellow (15) and lime (12) do not. The colour is not picked from the
  image's pixels, a guess that would change from region to region, nor from
  its type, which gains nothing once one colour suits both.
- **D20 — Segment Region on Xenium and Atera images.** DECISION (user,
  2026-12-12): Segment Region runs on the morphology image of a Xenium or
  Atera run too, so a preview can be compared with the run's own
  segmentation (D21). This revises, for those two platforms, the same day's
  decision to offer it on image sources only (Not In This Phase).
  DECISION (Claude, 2026-12-12): on those platforms, which import no
  segmentation (plan 25), the group is a Segmentation section of its own,
  whose header shows and hides the preview. A region is the view, a
  selection (Box and Lasso select cells on a run rather than draw shapes) or
  an imported GeoJSON shape, newest first. `Use as Segmentation` is not
  offered there: a run's cells, genes and transcripts come from its own
  segmentation, which an outline layer cannot replace. Why a section rather
  than a group in Cells: it is where an image source has it, and Cells
  already holds the run's outline controls.
- **D21 — The preview matched with the run's cells.** DECISION (Claude,
  2026-12-12): after a run, the run's cell outlines in the region's box, or
  its nucleus outlines under `Compare with`, are read through the reads the
  view uses. They are filled onto the region's pixels at the run's level
  through pixel centres, as Measure Cells fills outlines (plan 34-D3), and
  those whose centre lies outside a shape region are left out, as the
  preview's are (D8). Cells cut by the region's edge are cut in both masks,
  as Cellpose sees only the region. The two masks are matched as
  `compare.py` matches the browser's with Python's (D14): cells pair when
  their IoU is at least 0.5, with the F1 and the median IoU of the pairs. A
  run's cell holding half or more of each of two preview cells or more is
  counted as split, and a preview cell holding half or more of each of two
  of the run's cells or more as merged. The segmentation worker matches each
  new mask, so a threshold change updates the numbers without another read;
  the outlines are read again only for a new run or `Compare with`.
  `Compare with` starts at Cells, whatever the inputs are named (D6), and
  offers Nuclei where the run has them. A box holding more outlines than the
  boundary limit is not matched, and the group says so. Why numbers as well
  as outlines: two outline layers over thousands of cells show where they
  differ, not how much, and `compare.py`'s numbers read the same everywhere.
- **D22 — The script stops on a channel in another file.** DECISION
  (Claude, 2026-12-12): newer Xenium runs (XOA 2 and later) and Atera keep
  each stain in an OME-TIFF of its own, which the first file's OME-XML
  lists. `tifffile` reads those files from a local copy of the folder, but
  over HTTP it fills their channels with zeros and only logs a warning
  (checked with `tifffile` on a two-file OME-TIFF, 2026-12-12). The script
  therefore lists the other files a picked channel is in and stops, saying
  so, when `IMAGE` is an address; set to a local copy, it runs. The same
  holds on an image source opened from such a file. Reading each file over
  HTTP is left for later (Known Gaps).

## M1. Preview With Cellpose-SAM

Built 2026-12-12 in PR #675 (Claude).

- [x] A. The patch (`patches/cellpose-js+0.6.0.patch`, D3) and the mask
      steps in `src/segmentation/cellposeMasks.ts`, tested against flows and
      masks that a script makes with pinned Python Cellpose
      (`src/test/fixtures/cellpose/make_fixtures.py`: data, no model). The
      fixture found a bug of the port: a cell whose mean lay outside it was
      given the wrong centre, and failed the flow check.
- [x] B. Region reader (`src/segmentation/regionPixels.ts`): the tiles of a
      level under a bounding box, for the picked channels, through
      `fetchTileBytes` and `decodePixels` (TIFF, ND2, CZI, LIF, PNG and
      JPEG) or `loadTilePixels` (OME-Zarr), the image's placement through
      `src/data/coords.ts`.
- [x] C. Inputs (`src/segmentation/segmentationInputs.ts`): whole-image
      percentiles per channel from up to 64 tiles of the coarsest level, the
      fixed normalisation, merging by maximum or sum (D5), RGB images (D4).
- [x] D. Segmentation worker (`src/workers/segmentation.worker.ts`, its
      core and messages): the inputs normalised and merged; the network's
      output kept; masks computed, traced and filtered by a non-rectangular
      region's shape (D8, D11, D12); the label mask for `Download Mask`.
- [x] E. Cellpose runner (`src/segmentation/cellposeSegmenter.ts`): ONNX
      Runtime's files from the build, the WebGPU and `Float16Array` check,
      the download question, progress, SHA check and `Cancel` (D10), the
      neck scale (D16), `Remove Model` and Clear Saved Data.
- [x] F. Preview layer: a second outline layer beside the imported
      segmentation, its colour and hover (D12); `Use as Segmentation`.
- [x] G. The Segmentation section's `Segment Region` group
      (`src/features/sections/SegmentRegionBlock.tsx`,
      `src/features/segmentation/useSegmentRegion.ts`): inputs (D4–D6),
      level and region size, normalisation values, `Diameter`, `Run`, the
      question and refusal of D8, progress, the thresholds, the summary
      ("324 cells · 1,536 × 512 px at level 0 · Cellpose-SAM 14.5 s, 24
      tiles"), and the export buttons.
- [x] H. Export (`src/segmentation/cellposeScript.ts`): the script and the
      settings JSON (D13), and `Download Mask`.
- [x] I. Fidelity script (`scripts/cellpose-fidelity/compare.py`, a uv
      project with pinned Cellpose): reads the region as the browser did,
      runs Python Cellpose-SAM with the settings JSON and matches the masks
      (D14). Run by hand, not in CI; results under Validation.
- [x] J. Tests: the region reader against a fake loader's pixels, the
      inputs, the worker core against Python's masks, the tracing and shape
      filter, the script, the ONNX initializer scale, the `.npy` writer, and
      the group's hook with a stub segmenter: run, recompute, export and
      `Use as Segmentation`. The smoke test checks the group is offered on
      an image; the production build it runs takes no stub, and CI has no
      GPU, so Cellpose-SAM itself runs only in the fidelity script.
- [x] K. Docs and records: the Segmentation section in
      [Layer panel](../../ui-reference/layer-panel.md#segmentation),
      [Image-only and GeoJSON](../../image-only-and-geojson.md), the user
      guide, [Workers](../../architecture/workers.md),
      [Platform Availability](../../ui-reference/platform-availability.md),
      `src/segmentation/` in Architecture's Source Layout, and decision 4.13
      in [decisions](../decisions.md).

### Validation

Measured 2026-12-12 on an M-series Mac in the Browser pane (Chromium,
WebGPU), against Python Cellpose 4.2.1.1 with `cpsam` on MPS, by
`scripts/cellpose-fidelity/compare.py`. Cells match when their IoU is at
least 0.5; the median IoU is of the matched cells. Python's own two
precisions are given for scale.

| Crop                                                       | Browser                       | Python (bfloat16) | Matched, F1, median IoU | Against float32              | Python bfloat16 against float32 |
| ---------------------------------------------------------- | ----------------------------- | ----------------- | ----------------------- | ---------------------------- | ------------------------------- |
| Astroglial PNG, 1,536 × 512, grey                          | 324 cells, 14.5 s, 24 tiles   | 323               | 313, 0.968, 0.988       | 320 of 325, 0.986, 0.994     | 0.969, 0.991                    |
| Diatoms ND2, 1,096 × 1,188, two channels                   | 118 cells, 23.6 s, 36 tiles   | 117               | 117, 0.996, 0.996       | 117 of 117, 0.996, 0.997     | 1.000, 0.997                    |
| Tonsil OME-TIFF, 1,008 × 1,092, DAPI and CD20 + CD3 summed | 6,858 cells, 18.6 s, 30 tiles | 6,858             | 6,838, 0.997, 1.000     | 6,842 of 6,860, 0.998, 1.000 | 0.998, 1.000                    |

Before D16 the astroglial crop gave 255 cells against Python's 323 (F1
0.78, median IoU 0.86); with D16 but without Cellpose's padding (D3), 341
(F1 0.88).

H&E and OME-Zarr, measured the same way on 2026-12-12 (Claude). The
browser's network input was captured and compared with the script's read of
the same region: identical for the NDPI and each OME-Zarr; for the SVS,
0.002% of values differ by one grey level (JPEG 2000 decoding). The SVS's
first run includes making the network's session.

| Crop                                                                          | Browser                        | Python (bfloat16) | Matched, F1, median IoU | Against float32                | Python bfloat16 against float32 |
| ----------------------------------------------------------------------------- | ------------------------------ | ----------------- | ----------------------- | ------------------------------ | ------------------------------- |
| H&E SVS (`S-BSST129`, JPEG 2000), 1,679 × 1,537 at 0.5 µm/px, RGB             | 1,498 cells, 39.3 s, 64 tiles  | 1,494             | 1,492, 0.997, 1.000     | 1,494 of 1,496, 0.998, 1.000   | 0.999, 1.000                    |
| H&E SVS, level 1: 1,034 × 947 at 2 µm/px, RGB                                 | 2,936 cells, 14.9 s, 25 tiles  | 2,801             | 2,758, 0.962, 0.977     | 2,779 of 2,817, 0.966, 0.982   | 0.987, 1.000                    |
| H&E kidney NDPI (Phase 19, JPEG), 1,552 × 1,421 at 0.22 µm/px, RGB            | 209 cells, 33.0 s, 56 tiles    | 209               | 209, 1.000, 0.997       | 209 of 209, 1.000, 0.998       | 1.000, 0.998                    |
| IMC tonsil, OME-Zarr 0.4, 1,040 × 952, CD45 + HLA-DR max, DNA1 + DNA2 summed  | 12,925 cells, 15.2 s, 25 tiles | 12,984            | 12,780, 0.987, 1.000    | 12,801 of 12,964, 0.989, 1.000 | 0.991, 1.000                    |
| Colony, OME-Zarr 0.4 (Allen), t 300, z 20, 1,824 × 1,248, EGFP                | 434 cells, 31.5 s, 54 tiles    | 434               | 434, 1.000, 0.999       | 434 of 434, 1.000, 0.999       | 1.000, 1.000                    |
| Blastocyst, OME-Zarr 0.5 sharded (`idr0062`), z 118, 271 × 275, LaminB1, DAPI | 16 cells, 3.1 s, 4 tiles       | 16                | 16, 1.000, 1.000        | 16 of 16, 1.000, 0.999         | 1.000, 1.000                    |
| `bioformats2raw` OME-Zarr 0.4 (colony crop), z 2, 800 × 800, EGFP, Bright     | 127 cells, 10.2 s, 16 tiles    | 127               | 127, 1.000, 0.999       | 127 of 127, 1.000, 0.999       | 1.000, 0.999                    |

On the kidney NDPI at full resolution Cellpose-SAM outlines nuclei. The
SVS's level 1, where cells are about 10 px across, is the one crop where the browser is further
from Python than Python's two precisions are from each other: it keeps 157
cells Python does not, most of them small (median 40 px, against 71 px for
matched cells), and Python 38 it does not. Python's mask steps on the
browser's flows give the browser's mask (F1 0.9998), so the mask steps are
right, and the difference is in the network's output: its cell probability
runs 0.07 above Python's float32 on average (bfloat16: −0.003), over the
whole region and not at tile seams, and its sign differs on 1.9% of pixels
(bfloat16: 0.37%). Not traced yet (Known Gaps).

The check found three reads that failed in the exported script and in
`compare.py`, fixed 2026-12-12 (Claude): `tifffile` was handed the image's
address, which it opens as a local path; a `bioformats2raw` store's root has
no `multiscales` (the BioImage Archive's conversions, and the `idr0051`
tailbud's 0.5 store); and a manifest's fragment (the tailbud's `#t=39`)
stayed in the address, which `zarr` sent to the host (409). The script now
reads a TIFF at its address through `fsspec` (Cellpose 4.2.1.1 installs it
and `aiohttp`), opens a `bioformats2raw` store's first series as the viewer
does, and is given the address without its fragment, the plane (with an
OME-Zarr's position) written out instead; `compare.py` follows the same
series.

## M2. Settings In Links And Manifests

Built 2026-12-12 in PR #675 (Claude).

- [x] L. The link keeps the inputs, level, normalisation, diameter and
      thresholds (`segment=`, D17; `src/segmentation/segmentSettings.ts`,
      `src/features/segmentation/segmentLinkModel.ts`), filling the group
      without running it: a link never downloads weights or runs the model
      as it opens. A smoke test opens a `segment=` link and checks that no
      request goes to Hugging Face.
- [x] M. A manifest's and a collection's `defaults` can name the inputs by
      channel name or ID, as `channels` and `channelSets` do (D6), with the
      schemas and [Dataset manifest](../../dataset-manifest.md)
      (`defaults.segment`; a collection's replaces the manifest's, D18).

## M3. Xenium And Atera Images, Matched With The Run's Cells

Requested 2026-12-12 by the user: segment the images that come with a
Xenium or Atera run, and compare the preview with the segmentation the run
draws. Built 2026-12-12 in PR #679 (Claude).

- [x] N. Segment Region on a Xenium or Atera run's morphology image: a
      `segmentRegion` platform capability apart from `segmentationImport`,
      the Segmentation section holding the group alone, regions from the
      run's selections and GeoJSON shapes, and no `Use as Segmentation`
      (D20).
- [x] O. Agreement (`src/segmentation/segmentAgreement.ts`): the run's
      outlines filled onto the region's pixels (the fill Measure Cells uses,
      `fillRingOwners`), the shape filter, and the match (D21), in the
      segmentation worker; the hook reads the outlines for each run and
      `Compare with` (`src/features/segmentation/useRunSegmentation.ts`,
      `segmentComparisonModel.ts`), and the group shows `Compare with` and
      the agreement line ("2,049 run cells · 1,439 matched at IoU ≥ 0.5 · F1
      0.72 · median IoU 0.71 · 127 split, 109 merged").
- [x] P. The script lists a picked channel's other file and stops over
      HTTP (D22).
- [x] Q. Tests: the fill and the match against hand-made masks, the worker
      core, the hook with a stub segmenter and stub outlines (a run, a
      threshold change, `Compare with`, over the limit), the script's stop,
      and a smoke test that a Xenium run offers the group without
      fetching the model.
- [x] R. Docs and records: the Segmentation section in
      [Layer panel](../../ui-reference/layer-panel.md#segmentation),
      [Platform Availability](../../ui-reference/platform-availability.md),
      the Xenium and Atera pages, the user guide and Status At A Glance.

### M3 Validation

Measured 2026-12-12 in the Browser pane on an M-series Mac, DAPI alone as
the input, the view at level 0 as the region. The Xenium numbers were
checked by rasterising the run's outlines from its Parquet files in Python
(`matplotlib` through the pixel centres) and matching them with the
browser's `Download Mask` by `compare.py --against`: the cells gave the
same counts and pairs (F1 0.7211, median IoU 0.7149); the nuclei 882 pairs
against the browser's 886, from pixels on an outline's edge.

| Run                                            | Preview                       | Against the run's cells                              | Against its nuclei                                  |
| ---------------------------------------------- | ----------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| Xenium demo (brain), 1,106 × 1,199 px          | 1,942 cells, 24.4 s, 36 tiles | 2,049 cells, 1,439 matched, F1 0.72, median IoU 0.71 | 2,026 nuclei, 886 matched, F1 0.45, median IoU 0.59 |
| Atera breast cancer (zipped), 1,106 × 1,199 px | 631 cells, 23.7 s, 36 tiles   | 697 cells, 480 matched, F1 0.72, median IoU 0.73     | —                                                   |

On the Xenium region Cellpose-SAM outlines the DAPI-stained cells, which
fill the run's cell outlines (the same area within 0.4%); the run's nuclei
cover 60% of it (median 342 against 612 pixels), so they pair less often.

## Known Gaps

- [ ] Segment Region has not been checked against Python on CZI, LIF or
      BigDataViewer images.
- [ ] On the H&E SVS at level 1 (2 µm/px) the browser's cell probability
      runs 0.07 above Python's float32 on average, over the whole region,
      and it keeps 5% more small cells (F1 0.966; Validation). Level 0 of
      the same slide matches (0.998). Trace it in the network, as D16 traced
      the neck: another float16 overflow is a candidate.
- [x] Memory and time on an 8 GB laptop are not measured yet (Risks).
      **Not pursued.** **DECISION** (2026-12-13, the user): no 8 GB laptop is
      at hand to measure on.
- [ ] The exported script reads a multi-file OME-TIFF's other files (a
      Xenium or Atera image's stains) only from a local copy (D22), and
      cannot read an image inside a run zipped whole (Atera's `outs.zip`).
      Once it reads both, check Segment Region against Python on the Xenium
      demo's and the Atera run's images.

## Closed Open Items

- [x] Segment Region checked against Python on RGB (H&E) images, an SVS
      and an NDPI, and on OME-Zarr 0.4, 0.5 (sharded) and `bioformats2raw`
      stores (2026-12-12, Validation); the exported script's reads fixed on
      the way.
- [x] The preview's default colour, pink (`#f472b6`), was close to eosin:
      on both H&E slides its outlines could not be told from the tissue.
      It is cyan (`#22d3ee`) since 2026-12-12 (D19).
- [x] Timings on the Xenium demo's morphology image: 24.4 s for a 1,106 ×
      1,199 px region at level 0, 36 tiles (2026-12-12, M3 Validation).
- [x] Accessibility journey J9 on the group (2026-12-13): 13 issues
      (ISS-185 to ISS-197), fixed in one PR. Focus is handed on as controls
      go; progress is announced per step and every 10%; the stale and
      over-limit notices are announced; a link's notice is at the top; Run
      says why it is off with no channel; the preview's checkbox and label
      fit and both colour swatches are labelled on screen; the run's
      header is ticked only with a preview, and an image's header counts
      it; remove buttons draw a cross; a missing adapter is caught before
      the download (D9); a failed fetch says what to check; a number field
      keeps its value for text it cannot read. Diameter and normalisation,
      Thresholds and Export fold into parts, so Run follows the region.
      The retest (2026-12-13) verified 12; three things were then fixed
      in a follow-up PR: the `x` of an input's only channel, which
      removes the input, still dropped focus (ISS-185); the colour swatches
      had two labels (ISS-198); and DuckDB's query text showed in load
      errors (ISS-199).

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
- H&E, RGB inputs: the Sanger kidney NDPI of Phase 19, and SVS
  `S-BSST129` of Phase 16.
- OME-Zarr: the imaging mass cytometry tonsil (`examples/idr/idr0054-tonsil.json`,
  0.4) for merged inputs, the Allen colony's `raw.ome.zarr`
  (`examples/allencell/20200323_05_large.json`, 0.4) for a time point and z
  plane, and the blastocyst (`examples/idr/idr0062-blastocyst.json`, 0.5,
  sharded). No public `bioformats2raw` store answered from this network on
  2026-12-12 (Embassy S3 refused connections), so that layout was checked on
  a local crop of the colony written in it.
- Timings on the Xenium demo's morphology image opened as an OME-TIFF
  (PLAN.md, Reference Datasets).
- M3: the Xenium demo run and the Atera breast cancer run (PLAN.md,
  Reference Datasets), each preview matched with the run's cells and
  nuclei.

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
(D15, since built as Phase 46); InstanSeg; micro-sam's click-to-segment; classifiers trained on Save
As Class; segmentation on the images of SpatialData, MERSCOPE, CosMx,
Visium and the other platforms (DECISION, user, 2026-12-12: image sources
only, the platform whose Segmentation section this is; widened the same day
to Xenium and Atera by D20); treating a preview's cells as a run's cells,
with transcripts assigned to them; Cellpose 3's models (`cyto3`,
`nuclei`); a QuPath script.
