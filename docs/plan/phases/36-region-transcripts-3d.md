# Phase 36 — A Region's Transcripts In 3D

Requested 2026-12-02: users want to select a region of a Xenium or Atera
run and see its transcripts in 3D, along z as well as x and y, with the
cells' outlines in x and y, and to colour the transcripts by cell to see how
they were assigned.

What exists already does not do this:

- The image's 3D view (Image › `View` › `3D`) draws the 2D view's exact
  transcripts at their z, but only over a z-stack image, only for the 2D
  view's region and budget, and coloured as in 2D. It draws cells as balls
  on a plane, with no outlines.
- The 3D cell view draws cells, not transcripts, and only for tables with a
  third spatial coordinate.
- `Export Transcripts` reads a selection's transcripts with their cell and
  z, but only into a CSV.

## Decisions

The user asked for the feature without settling these; they are the
defaults chosen while planning, each open to change.

- **D1. From the Selection card.** A box or lasso selection on a Xenium or
  Atera run has `View in 3D` beside its exports. It opens a 3D view over the
  canvas, as the other 3D views do; `2D View` returns, and the 2D view keeps
  its place. The view follows the active selection: choosing another in the
  selection list shows that one, and deleting it closes the view. One 3D
  view shows at a time.
- **D2. What is read.** The transcripts inside the selection at the
  Transcripts section's `Min QV` and `Gene-only calls`, up to its `Exact
budget`. On Xenium they come from `transcripts.parquet`, which holds each
  transcript's cell and z (the Zarr has no cell), as `Export Transcripts`
  reads them: every gene, or the selected genes when the Feature filter is
  on Selected genes. On Atera they come from `transcripts.zarr.zip` for the
  selected genes only, as its export and transcript layer do (every gene
  would mean reading every row of each 2,000 µm tile); with none selected
  the view asks for genes.
- **D3. Over budget.** The read stops at the budget and the view draws what
  it read and says so: draw a smaller region, or raise `Exact budget`. A
  100 × 100 µm box on the Xenium demo holds about 76,000 transcripts at
  QV ≥ 20, so the default 100,000 covers about 115 µm square there.
- **D4. Placement.** x and y in micrometres about the selection's centre,
  y running down the screen at the first top-down look as in 2D, z the
  transcript's own z location. `Depth` stretches z (×¼ to ×16, powers of
  2), opening so that the transcripts' z span is about a quarter as deep as
  the region is wide; ×1 is true depth.
- **D5. Outlines.** The cell outlines read for the selection's box (as the
  2D view reads them, within Settings › `Boundary limit`), kept for the
  cells that hold a transcript drawn or whose outline lies in the
  selection. Each is drawn as two rings, at the bottom and the top of the
  transcripts' z range, so a cell reads as a column. `Boundaries` turns
  them off. Over the limit the view draws none and says so.
- **D6. Colour by Gene or Cell.** `Gene` uses the 2D view's gene colours,
  and hides the genes hidden in its legend. `Cell` gives each cell a colour
  from the categorical palette (greys left out), different from its
  neighbours' where the palette allows, and the same colour to the cell's
  outline; unassigned transcripts are grey. In `Gene` the outlines are
  light grey.
- **D7. Focus a cell.** Clicking a transcript that has a cell, or an
  outline, focuses that cell: its transcripts and outline are drawn in
  front and the rest faintly. Clicking it again, clicking empty space or
  Escape clears it. The toolbar names the focused cell and counts its
  transcripts. Hovering a transcript shows the 2D view's transcript tooltip;
  hovering an outline names its cell and counts its transcripts in view.
- **D8. Unassigned.** A switch hides the transcripts with no cell (on by
  default, so they show).
- **D9. In the link.** `roiView=3d` beside `roi=` reopens the view; the
  camera is not kept.
- **D10. Screenshots.** The view is drawn in the PNG in place of the main
  view, as the other 3D views are, with no scale bar, axes or selections.

## Tasks

- A. Xenium region reader: `XeniumDataset.transcriptsInRegion` (a box, or
  a lasso through the spatial extension as the export does) with Min QV,
  gene-only and gene filters and a limit, returning points with cell, z,
  FOV and nucleus fields; `loadDatasetRegionTranscripts` checks Range
  support and uses the transcript dataset instance.
- B. `loadPlatformRegionTranscripts`: Atera through the per-gene reader
  with the selection's `contains`, Xenium through A, others refused. A
  `loadRegionTranscripts` app dependency.
- C. Model (`src/features/region3d/regionTranscriptsModel.ts`): the frame,
  packed positions and colours, the cell palette and neighbour colouring,
  outline rings, focus, the legend and the status lines.
- D. `useRegionTranscripts`: reads the transcripts and outlines for the
  active selection and settings, cancels on change.
- E. `RegionTranscriptsViewer`: the deck.gl orbit view with the shared axes,
  keys, `Depth`, `Colour by`, `Boundaries`, `Unassigned`, reset and `2D
View`, tooltips, focus, screenshots.
- F. App: the button, one 3D view at a time, `roiView=` in the link.
- G. Tests: the reader's SQL, the platform routing, the model, the viewer
  with a mocked deck, the card, the link; a check on the Xenium demo and
  the Atera breast run.
- H. Docs: UI reference, user guide, Xenium and Atera modality pages, the
  plan.

## Changed While Building

- **The view's settings at the top right.** The Selection card stays open
  at the top left while the view is shown (it is the selection's), where
  the other 3D views keep their settings. The settings moved to the top
  right with the axes beside them, and the first view fits the region in
  the canvas right of the card.
- **`Perspective`.** From above, perspective draws an outline's top ring
  larger than its bottom one and moves transcripts near the top outwards,
  which reads as a transcript outside its cell near the region's edge. With
  `Perspective` off (orthographic) the rings line up and each cell's
  transcripts sit over it. On by default, as in the other 3D views.

## Status

Built 2026-12-02 on `claude/xenium-atera-3d-transcripts-75a7ee`.

## Validation

Done 2026-12-02 (the dev server; headless Chromium on the Mac's GPU, Metal;
datasets on the mp33 bucket):

- **Xenium demo.** A 100 × 100 µm box in the brain
  (`roi=box:1253,1870,1353,1970`): 76,378 transcripts at QV ≥ 20 in 373
  cells, 444 unassigned, z 12.1–27.4 µm. The same query in DuckDB from
  Python gave the same counts, cells and z range. Ready 5.4 s after `View
in 3D` (the transcript reader's DuckDB started included), 36 requests for
  16.2 MB of `transcripts.parquet`; again after `2D View`, 1.1 s. Looking
  along z with `Perspective` off, each cell's transcripts fill its outline
  in its colour, neighbours in different colours.
- **Atera breast run.** A 100 µm box at the reference zoom view with EPCAM,
  KRT19, VIM, PTPRC and ACTB: 721 transcripts in 88 cells, 192 unassigned,
  z 11.5–23.5 µm, with the outlines of `cells.zarr.zip`; each transcript in
  its cell's outline and colour.
- **Link.** `roiView=3d` with `roi=` opened the view once the dataset and
  its selection were ready (Xenium 60 µm box: 15 s from page load); `2D
View` took it out of the link.
- **Accessibility.** axe (WCAG 2.2 A and AA, best practices) found nothing
  in the view, opened, with a cell focused, and coloured by gene.
- **Tests.** The model (frame, depth, cells, neighbour colours, packing,
  rings, legend, text, the fitted camera), the layers and picking, the
  viewer with a mocked deck, the Xenium SQL for a box and a lasso, the
  loaders, the platform routing, the card, the link, the App flow, and a
  live E2E test on the Xenium demo.

## Follow-Up: Atera's Most Abundant Genes

Asked 2026-12-06: on Atera the view showed nothing until genes were
selected. Of the two options weighed, the selection's most abundant genes
(A) was built; scanning the tiles under the selection for every gene (B,
2.6 GB and about 100 s for tile `3,2` at the measured 26–28 MB/s) was not.

- With no gene selected the view reads no transcripts, draws the outlines,
  and offers `Show the top 10 genes`, enabled once the Selection card has
  counted the selection's genes. It is a button: the view does not pick
  genes by itself.
- The genes are the Genes tab's counts in `Most abundant` order (the matrix
  rows of the selection's cells, up to 10,000 sampled), gene features only.
  They are read as selected genes are. `Top genes` (5, 10, 20, 50) changes
  how many; the choice lasts while the view is open, across selections.
- Selected genes always win: selecting any shows only those, and clearing
  them returns to the top genes.
- The status names the genes, the cells counted and the genes' share of
  those cells' transcripts. Coloured by gene, the top genes take the gene
  palette in rank order (colours from their names repeat within ten genes).
- Breast run, the 100 µm box above: the top 10 held 3% of the 101 cells'
  transcripts, 8,866 transcripts read in 15.5 s (4.8 s with the byte-range
  cache warm); the top 50 held 7%, 22,693 transcripts in 23 s.
- Code: `regionTopGenes.ts` (ranking, share, text, colours), the viewer's
  prompt and `Top genes`, `useRegionTranscripts`'s idle state.

## Known Gaps

- [ ] Nucleus outlines are not drawn, though the readers exist (Xenium
      `nucleus_boundaries.parquet`, Atera's nuclei in `cells.zarr.zip`); they
      would show which transcripts `overlaps_nucleus` marks.
- [ ] Atera reads the selected genes only, or with none selected the
      selection's most abundant (`Show the top 10 genes`, below): every gene
      would read every row of each 2,000 µm tile the selection touches.
- [ ] Xenium needs `transcripts.parquet`, as `Export Transcripts` does; a run
      with only the Zarr has no cells for its transcripts.
- [ ] Clicking focuses a cell but opens no Cell card.
- [ ] The camera, `Colour by`, `Depth`, `Top genes` and the switches are not
      in the link.
- [ ] Over the budget the read keeps the first transcripts in file order (by
      field of view on Xenium), not an even sample of the region.
