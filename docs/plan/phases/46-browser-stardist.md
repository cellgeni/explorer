# Phase 46 — StarDist In The Browser

Requested 2026-12-16 by the user: run StarDist in the browser beside
Cellpose-SAM (Phase 45), to find its settings on a region before the whole
image is segmented elsewhere.

Phase 45 left StarDist out (plan 45, D15) and noted where it could come
from. As checked on 2026-12-16:

- StarDist's authors publish their pretrained models as Keras and
  TensorFlow weights (`stardist/stardist-models`, release v0.1, BSD-3),
  which the browser cannot run.
- Neurodesk (`neurodesk/webapps`) converted the four v0.1 models to ONNX
  with `tf2onnx` (opset 13) and publishes them on Hugging Face, in the
  dataset repository `neurodeskorg/webapps` under `stardist/models/` (the
  model repository Phase 45 noted is gone). Each file is listed in their
  `model.manifest.json` with its size, its SHA-256, the release zip it came
  from and that zip's SHA-256, and the largest difference between Keras's
  and ONNX Runtime's outputs (`2D_versatile_fluo`: 1.3e-7 in probability,
  3.8e-5 px in distance). Hugging Face sends CORS headers and answers Range
  requests.
- Their BSD-3 package `packages/stardist` (`@neurodesk/stardist`, not on
  npm) ports StarDist 0.9.1's 2D post-processing and CSBDeep 0.8.1's
  normalisation and tiling to JavaScript, function by function, with
  `clipper-lib` 6.4.2 for the polygon intersections StarDist's C++ computes
  with Clipper 6.4.2. Their browser tests reproduce Python StarDist's label
  images byte for byte on their examples, on ONNX Runtime Web's WebAssembly
  backend.
- `2D_versatile_fluo` is a U-Net of 5.7 MB: 32 rays, a 2 × 2 grid, inputs
  a multiple of 16 pixels, a tile overlap of 94 pixels, and the thresholds
  StarDist optimised for it, probability 0.479071463157368 and overlap 0.3.

## Decisions

- **D1 — StarDist is a model of Segment Region.** DECISION (Claude,
  2026-12-16): the Segmentation section's `Segment Region` group gains a
  `Model` choice, Cellpose-SAM or StarDist. Everything that does not depend
  on the model stays as Phase 45 built it: the region and its level (plan
  45, D8), the inputs read through the same paths (D9), the preview layer
  and `Use as Segmentation` (D12), `Download Mask`, Xenium and Atera images
  and the match with the run's outlines (D20, D21). Why: the group already
  answers "which settings find these cells"; a second group would repeat
  its region, level and export.
- **D2 — Weights converted by Neurodesk, pinned.** DECISION (user,
  2026-12-16, on Claude's recommendation): StarDist's weights are
  Neurodesk's ONNX conversion of `2D_versatile_fluo`
  (`huggingface.co/datasets/neurodeskorg/webapps`, revision
  `2cc5042a0fad34811857bbdf89b1172bda338af4`,
  `stardist/models/stardist-2d-versatile-fluo.onnx`, 5,715,335 bytes,
  SHA-256 `cc5cb72c2b47ebdf55296fdb03cca87a512f458ee1defb0169cfe2506de5f0d3`).
  This differs from decision 4.13's rule that weights come from their
  authors: StarDist's authors publish no format the browser runs, and a
  conversion of ours would have to be hosted by us. The conversion is
  pinned by revision and SHA-256 and checked against Python StarDist (D10).
- **D3 — Versatile fluorescence only.** DECISION (user, 2026-12-16): the
  group offers `2D_versatile_fluo`, nuclei in one fluorescence channel.
  Not `2D_versatile_he` (H&E), `2D_paper_dsb2018` or `3D_demo`.
- **D4 — Neurodesk's post-processing, ported to TypeScript.** DECISION
  (Claude, 2026-12-16): their `stardist.js` is ported to the app's
  TypeScript (`src/segmentation/stardistTiling.ts`,
  `src/segmentation/stardistMasks.ts`) with their copyright and StarDist's
  kept, rather than depended on: it is not published to npm. `clipper-lib`
  6.4.2 is a pinned dependency. Tests compare the port with fixtures a
  script makes with pinned Python StarDist (data, no model).
- **D5 — WebAssembly on the CPU, in a worker of its own.** DECISION
  (Claude, 2026-12-16): StarDist runs on ONNX Runtime Web's WebAssembly
  backend (`onnxruntime-web/wasm`, its `.wasm` and `.mjs` shipped with the
  build) in `src/workers/stardist.worker.ts`, on several threads where the
  page is cross-origin isolated and one elsewhere. It needs neither WebGPU
  nor `Float16Array`, so it runs in every browser the viewer supports. Why:
  the network is small, and float32 on the CPU is what Python StarDist
  computes. The worker reads and checks the model, runs the network tile by
  tile and keeps only the candidates (D7); `Cancel` ends the worker.
- **D6 — One input, StarDist's percentiles.** DECISION (Claude,
  2026-12-16): StarDist takes one channel, so the group shows one input,
  which may still merge channels by maximum or sum (plan 45, D5). It is
  normalised as Phase 45 normalises (D7: fixed values from the whole image,
  shown and editable) with StarDist's 1st and 99.8th percentiles, those
  StarDist's examples and its napari plugin use. Each model keeps its own
  inputs, normalisation and thresholds while the image is open; the region
  and level are shared. StarDist starts from the first channel that is on
  (plan 45, D6).
- **D7 — Thresholds recompute only the masks.** DECISION (Claude,
  2026-12-16): the worker keeps every candidate the network gives above a
  probability of 0.1, which is the lowest `Probability threshold` the group
  takes; changing it or the `Overlap threshold` reruns only the
  non-maximum suppression and the drawing of polygons, in the segmentation
  worker (as plan 45, D11). Why a floor: the network's whole output (33
  values per 2 × 2 pixels) would be 550 MB for the largest region; a
  threshold below 0.1 keeps candidates no one wants.
- **D8 — Tiled as StarDist tiles.** DECISION (Claude, 2026-12-16): the
  region is reflect-padded to a multiple of 16 and cut into CSBDeep's
  tiles, one per 1,024 pixels each way, as Neurodesk's port does; the
  exported script cuts its `n_tiles` by the same rule, so Python tiles the
  preview's region alike.
- **D9 — Downloaded after the question, kept.** DECISION (Claude,
  2026-12-16): as decision 4.13 asks ("StarDist downloads 6 MB once.
  Download?"), with progress and `Cancel`. The model is kept in IndexedDB
  (`soe-segmentation-models`) by its SHA-256, after the check; `Remove
Model` and Clear Saved Data delete it.
- **D10 — Offered once it matches Python.** DECISION (Claude,
  2026-12-16): as plan 45, D14: the browser's masks on reference crops are
  matched with Python StarDist 0.9.1's, run on the same inputs with the
  same thresholds and tiles, and the numbers recorded under Validation.
- **D11 — Exported as a Python script.** DECISION (Claude, 2026-12-16):
  `Copy Script` and `Download Script` give a script that reads the image as
  Phase 45's does (plan 45, D13, D22), normalises the input with the fixed
  values and calls `StarDist2D.from_pretrained("2D_versatile_fluo")`'s
  `predict_instances` with the thresholds and `n_tiles` (D8).
  `Download Settings` gives them as JSON.
- **D12 — StarDist is matched with nuclei first.** DECISION (Claude,
  2026-12-16): on a Xenium or Atera run with nucleus outlines,
  `Compare with` starts at Nuclei for StarDist, which outlines nuclei, and
  at Cells for Cellpose-SAM as before (plan 45, D21). Why: the model, not a
  channel's name, says what it finds.
- **D13 — The model in links and manifests.** DECISION (Claude,
  2026-12-16): `segment=` gains `model:stardist` and StarDist's thresholds
  `prob:` and `nms:`; a manifest's and a collection's `defaults.segment`
  gain `model`, `probThreshold` and `nmsThreshold`. A link names the model
  only when it is not Cellpose-SAM, so Phase 45's links read as before, and
  carries only the settings of the model it names.

## M1. Preview With StarDist

- [x] A. The port (D4): padding, CSBDeep's tiling, candidates, non-maximum
      suppression and polygons to labels, with fixtures from Python
      StarDist 0.9.1 (`src/test/fixtures/stardist/make_fixtures.py`).
- [x] B. Model store and runner (D5, D9): the model downloaded, checked and
      kept; `src/workers/stardist.worker.ts` running the network tile by
      tile; progress, `Cancel`, `Remove Model`, Clear Saved Data.
- [x] C. The segmentation worker keeps the candidates and computes masks
      for each pair of thresholds (D7).
- [x] D. The group's `Model` choice (D1, D6, D12): one input for StarDist,
      its normalisation and thresholds, the summary and the preview's name.
- [x] E. Export (D11): the script, the settings JSON, the mask.
- [x] F. Links, manifests and collections (D13), with the schemas.
- [x] G. Fidelity check against Python StarDist (D10), by hand, recorded
      under Validation.
- [x] H. Tests: the port against Python's fixtures, the runner's core with
      a stub network, the worker core, the hook with a stub segmenter, the
      link and the script; a smoke test that the group offers StarDist
      without fetching it.
- [x] I. Docs: the Segmentation section in Layer panel, Workers, the user
      guide, Platform Availability, Shareable URL, Dataset manifest, Status
      At A Glance and decision 4.13.

### Validation

Measured 2026-12-16 (Claude) in the Browser pane on an M-series Mac with 8
cores, the dev server cross-origin isolated (four threads, D5), against
Python StarDist 0.9.1 on TensorFlow 2.19.1's CPU by
`scripts/stardist-fidelity/compare.py`, on the inputs and normalisation in
the browser's `Download Settings` and with `n_tiles` by D8's rule. Nuclei
match when their IoU is at least 0.5; the median IoU is of the matched
nuclei.

| Crop                                                          | Browser                       | Python       | Matched, F1, median IoU | Label images                                                     |
| ------------------------------------------------------------- | ----------------------------- | ------------ | ----------------------- | ---------------------------------------------------------------- |
| Tonsil PhenoCycler OME-TIFF (`S-BIAD2491`), 920 × 752, DAPI   | 1,352 nuclei, 3.0 s, 1 tile   | 1,352, 0.6 s | 1,352, 1.000, 1.000     | 9 nuclei numbered differently; none in or out                    |
| IMC tonsil, OME-Zarr 0.4, 1,080 × 1,170, DNA1 + DNA2 summed   | 296 nuclei, 1.2 s, 4 tiles    | 296, 0.9 s   | 296, 1.000, 1.000       | identical                                                        |
| Xenium demo (brain) DAPI, level 1 (0.42 µm/px), 1,270 × 1,377 | 1,240 nuclei, 1.7 s, 4 tiles  | 1,240, 1.3 s | 1,240, 1.000, 1.000     | identical                                                        |
| Xenium demo DAPI, level 0 (0.21 µm/px), 3,518 × 2,875         | 7,224 nuclei, 9.3 s, 12 tiles | 7,224, 8.1 s | 7,224, 1.000, 1.000     | 3,168 nuclei numbered differently; 569 pixels (0.006%) in or out |

`--network` runs ONNX Runtime 1.32.0 and Keras on the same padded input:
the largest differences are 3.4e-6 in probability and 8.2e-4 px in
distance on the PhenoCycler crop, 1.9e-6 and 4.6e-4 px on the IMC one, and
6.0e-6 and 1.0e-3 px on the Xenium one at level 1. StarDist numbers nuclei
in the order of their probability, so on the PhenoCycler crop and the
larger Xenium one these differences reorder nuclei of almost equal
probability: the same nuclei get other numbers, and where two overlap the
other one is drawn on top (101 pixels on the PhenoCycler crop, 0.4% of the
Xenium one's). The pixels in or out are single pixels on outlines,
scattered and not at tile seams. The PhenoCycler run was the first after
the page opened, so its time includes making the network's session.

The production build, served without cross-origin isolation as GitHub
Pages serves it, runs on one thread: on the level-0 Xenium crop it
downloaded the model after the question, kept it, and gave the same 7,224
nuclei and the same match with the run's nuclei, the network taking 30.4 s
against 9.3 s on four threads (47 s from `Download` to the match).

Matched with the Xenium run's nuclei (D12):

| Region  | Preview      | Against the run's nuclei                                                       |
| ------- | ------------ | ------------------------------------------------------------------------------ |
| Level 1 | 1,240 nuclei | 10,392 nuclei, 278 matched, F1 0.05, median IoU 0.62, 1 split, 767 merged      |
| Level 0 | 7,224 nuclei | 14,593 nuclei, 3,365 matched, F1 0.31, median IoU 0.64, 48 split, 1,957 merged |

The two regions are the crops above. The section is densely packed with
small nuclei: at level 1 `2D_versatile_fluo` finds an eighth as many as the
run, the larger nuclei and groups of the rest; at level 0 half as many, and
it still outlines many of the run's nuclei in groups.

## Known Gaps

- [ ] On GitHub Pages, which sends no cross-origin isolation headers,
      StarDist runs on one thread: 30.4 s for the 12 tiles of a 3,518 ×
      2,875 px region, against 9.3 s on four (Validation).

## Closed Open Items

## Reference Datasets

As Phase 45's fluorescence crops (plan 45, Reference Datasets): the tonsil
PhenoCycler OME-TIFF (DAPI), the imaging mass cytometry tonsil OME-Zarr
(DNA1 and DNA2 summed), and the Xenium demo run's DAPI. Not the diatoms
ND2, which is brightfield.

## Risks

- The weights are a third party's conversion (D2). Their pinned revision
  and SHA-256 stop silent changes; if the file is removed, `Run` says so.
- Neurodesk's port is young (December 2026). The fixtures from Python
  StarDist (A) and the fidelity check (G) decide whether it is right here.
- On one thread, a large region's network takes longer than on Python's:
  30.4 s against 8.1 s for 12 tiles (Validation, Known Gaps).

## Not In This Phase

StarDist's H&E, DSB 2018 and 3D models (D3); StarDist models other than
the pretrained ones (a study's own trained model); StarDist on WebGPU;
whole-image segmentation in the browser (plan 45, D1).
