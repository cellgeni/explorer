# Phase 43 — Distinct Cell Colours

Requested 2026-12-06: colour cells, from the data or an imported
segmentation, from a palette so that cells near each other have different
colours, as Cellpose, napari and Omnipose show a segmentation.

What those tools do (their source, 2026-12-06): napari's Labels layer
cycles 49 random colours by label value, the Cellpose GUI looks a shuffled
colour map up by label value, and scikit-image's `label2rgb` cycles 10
colours; none looks at neighbours, so touching cells share a colour by
chance. Omnipose colours its masks with `ncolor`, which finds the touching
labels and colours that graph with four colours (five when it must). On a
synthetic Cellpose-like mask of 4,079 cells with 10,894 neighbouring pairs,
1.7–2.2% of pairs had the same colour in napari, 0.4–0.5% in Cellpose (7.5%
within CIE76 ΔE 20), 9.5–10.1% in scikit-image and 0.4% with `ncolor`. The
viewer's own colour for a label without a table row (`labelIdColor`, a
golden-angle hue by label) gave 0–0.1% the same and about 10% within ΔE 20.

Current behaviour is documented in
[`docs/ui-reference/layer-panel.md`](../../ui-reference/layer-panel.md#cells-spots-or-bins)
and the [user guide](../../user-guide.md#layers-and-genes).

## Decisions

- **DECISION:** A `Cell color` mode, Distinct (`cellColor=distinct`,
  `colorCellsBy: "distinct"`), for the cells of every platform. An imported
  segmentation takes it once `Measure Cells` has made its outlines the
  image's cells.
- **DECISION (user, 2026-12-06):** Neighbour-aware colours, not colours by
  ID: the viewer has every cell's position, so neighbours can be found
  without reading outlines. A cell's colour can change when the set of cells
  does.
- **DECISION (user, 2026-12-06):** About 12 colours, varied rather than as
  few as possible: each cell prefers a colour its row picks (a hash of the
  row) and takes another free colour only when a neighbour has it, so the
  colours look like napari's while neighbours differ. The palette is the
  first twelve of Trubetskoy's simple distinct colours with brown for
  lavender (near pink): no two within CIE76 ΔE 29.
- **DECISION:** Neighbours are cells whose centres are within a reach of
  1.25 times the median distance from a cell to its sixth nearest (over
  4,096 cells spread through the rows; with fewer than seven cells, the
  farthest other cell). Packed cells touch about six others, so the sixth
  nearest is about as far as a touching cell. On the Xenium demo, 1.5 times
  the median nearest distance missed touching pairs that this reach does
  not (see Validation).
- **DECISION:** Cells are coloured last row to first, so the pairs a row
  lists (the rows after it, as `neighbourGraph` stores them) are coloured
  already. A cell whose neighbours hold every colour takes the colour whose
  nearest holder is farthest. Over 40 million pairs, each cell keeps its
  pick and the line says neighbours may share colours.
- **DECISION:** Found in a worker of its own (`distinctColors.worker.ts`,
  through `runWorkerOnce`, on this thread when the worker fails), once for
  each set of cells, and kept when another mode is chosen. Until the colours
  arrive the cells keep theirs.
- **DECISION:** The colours go on the overview cells' `fillColor`, as Cell
  area's do, so the points, outlines, labels raster, screenshots, Python
  layers over them and the image's 3D view agree. The viewer gets the mode,
  so outlines fill as they do for classes. The legend shows nothing: the
  colours carry no meaning.

## Tasks

- A. `medianNeighbourDistance` (k-th nearest at another place, over a
  sample) in `neighbourSearch.ts`.
- B. `distinctColoring` (`src/features/neighbourhood/distinctColors.ts`):
  the reach, the graph, the colours, crowded cells, the pair limit.
- C. The worker, `distinctColorsWorker.ts` and `useDistinctCellColors`
  (the state, the line under the select, the activity log).
- D. The mode: `cellStyling.ts` (palette, styling), the link and manifest
  parsers and schemas, `CellColorControls`, the panel summary, the legend,
  `useViewerLayerData`, outline fills in `ViewerCore`.
- E. Tests: the colouring (property test against every pair, a jittered
  lattice's touching cells, the reach, crowding, few cells, the pair
  limit), the median distance, the palette, the hook, the select, the
  outline fill, the layer data, the legend, and an E2E test on the H5AD
  fixture.
- F. Docs: UI reference, user guide, manifest, architecture, the plan.

## Status

Built 2026-12-07 on `claude/cell-coloring-features-palette-61ea14`.

## Validation

Done 2026-12-07 (the dev server and Node 26 on the Mac):

- **Xenium demo** (1,414,155 cells): reach 13.8 µm, 11,479 crowded cells
  (0.8%). In a 400 µm square of the brain (x 1,103–1,503 µm, y 1,720–2,120
  µm), the outlines of `cell_boundaries.parquet` rasterised at 0.25 µm gave
  11,108 touching pairs and 16,131 within 1 µm: none share a colour. With
  1.5 times the median nearest distance as the reach (8.8 µm), 0.15% and
  0.37% did; with 1.0 and 1.5 times the sixth nearest, 0.01–0.03% and none.
- **Time.** The worker coloured 1.4 million synthetic cells in 0.76–0.85 s
  in the dev server (0.67 s on this thread); on the Xenium demo it took
  6.9 s while the dataset was still loading. Styling the cells on the main
  thread took 63–142 ms for 1.4 million cells, as Cell area's 109–153 ms.
- **Imported Cellpose-SAM mask** (the S-BIAD4366 gallery example, 216
  diatoms measured with `cells=0`): reach 39.6 µm, 37 crowded cells in a
  clump; touching diatoms in it have different colours.
- **Tests.** Unit tests as in E; the E2E test on Chromium.

## Known Gaps

- [x] The 3D cell view (a table with a third spatial column) drew every
      cell grey under Distinct, as under Cell area. Since 2026-12-11 it takes
      the 2D view's colours, by cell ID. DECISION (Claude, 2026-12-11): the
      colours are those found on x and y, so a cell keeps its colour in both
      views, rather than colours found again among 3D neighbours.
- [ ] Compare panels and the collection previews do not take Distinct, as
      they do not take Cell area.
- [ ] An imported segmentation's outlines are not coloured apart until
      `Measure Cells` makes them cells.
- [ ] One reach for the whole slide: where cells are denser than the median
      they crowd and take the farthest colour, and touching cells whose
      centres are farther apart than the reach (large or long cells) can
      share a colour. Outlines that touch are not used.
- [ ] Colours follow row order, so a different set of cells (another
      dataset, Visium's off-tissue spots shown) recolours every cell.
- [ ] No choice of palette or of the number of colours.
