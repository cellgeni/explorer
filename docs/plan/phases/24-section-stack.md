# Phase 24 — 3D Section Stack

Implemented 2026-11-18. Not planned in advance. Requested: show consecutive
sections of one block, already registered to each other, in 3D, with cells
and gene expression highlighted through all of them. The sections may be of
any format a collection opens (Xenium, Visium, AnnData).

Current behaviour is documented in
[`docs/dataset-collections.md`](../../dataset-collections.md#3d-stack).

## Product Decisions

- **DECISION:** Stack the sections of a collection's coordinate system, not
  read 3D from SpatialData points or OME-Zarr. Serial sections come from
  several files in their own formats, which the collection already opens and
  registers; SpatialData points are read only for one store's 2D view, up to
  5,000,000 (see [Phase 10](10-spatialdata.md#known-gaps)), and OME-Zarr has
  no points.
  Reading a SpatialData store's transformations into the same placement is a
  later step.
- **DECISION:** A section's depth is a collection field, `z`, in the units of
  its cells (micrometres). Every section of a coordinate system has one or
  none does, so a stack never guesses an order or spacing; a coordinate
  system without depths can still be shown side by side.
- **DECISION:** The stack draws the collection preview data, as the
  side-by-side panels do: cells, scores and classes, read four at a time. No
  images, boundaries or transcripts.
- **DECISION:** Each section keeps its own gene scale on Auto or a percentile
  top, and a typed top is shared, as in the previews and panels. Sections of
  different platforms (Visium spots, Xenium cells) are not on one scale.
- **DECISION:** The stack opens stretched along z to about a quarter as deep
  as it is wide; `Depth` shows the stretch, ×1 being the true spacing.

## Delivered

- [x] `z` on collection entries (`datasetCollection.ts`, the schema): a
      finite number, needing `coordinateSystem`; a coordinate system that
      mixes entries with and without `z` is refused.
- [x] `stackSections`, `stackFrame`, `openingStackDepthScaleLog2`,
      `sectionModelMatrix` and `stackStatus` (`sectionStackModel.ts`).
- [x] `sectionStackLayers` (`sectionStackLayers.ts`): each section's cells at
      (x, −y), lifted to its depth by a model matrix, so the Depth control
      uploads nothing; cells as billboarded points 10 µm across. Highlighted
      cells (scoring, or in a shown class; all without colouring) write
      depth; the others are a faint outline drawn after them that does not,
      so it never hides them.
- [x] `SectionStackViewer` over the viewer tiles, in a deck.gl `OrbitView`:
      Depth (×¼ to ×128), `Other cells`, the gene scale, reset, `2D View`,
      the sections still being read and those that cannot be shown, and a
      hover tooltip naming the section and the cell, class or score.
- [x] `Stack in 3D` in the collection bar, offered while the open dataset is
      in a coordinate system with depths. Opening a section of a stack keeps
      the 3D view; any other dataset opens in 2D. The stacked sections are
      read as the side-by-side panels are, whether the bar shows them or not.
- [x] `sectionView=3d` in the link; a link's stack opens once the collection
      and its dataset are read. The camera was not kept until 2026-11-29
      (see [Known Gaps](#known-gaps)).
- [x] `sectionOverlay` (`linkedSectionLayers.ts`), shared by the panels and
      the stack.

Checked in the browser with six SPCOX sections given made-up depths (they
are not registered): the sections separate along z as the stack turns, and
hovering names the section and the Aqp4 score.

## Known Gaps

- [x] A SpatialData store's own transformations for the collection
      (2026-12-11): a collection entry's `storeCoordinateSystem` opens the
      store in its own coordinate system that registers the section, as a
      manifest's `options.coordinateSystem` does (the entry's replaces it),
      so a collection of stores needs no manifest per section. A store
      without that coordinate system opens in the one chosen for it, with a
      notice naming its systems, whichever of a link, manifest or
      collection asked. Checked on two LYNX liver sections listed by URL
      alone: section 05 opened in `aligned`, its image turned 90.8° in
      place, and section 04, the reference with no `aligned`, opened in
      `global` with the notice. See
      [Transforms](../../dataset-collections.md#transforms).
      **DECISION** (2026-12-11, Claude): the entry names the store's
      coordinate system rather than the viewer deriving an entry `transform`
      from the store's transformations between its systems. Opening the
      section in the system that registers it already places its cells,
      image and outlines there (turned images are drawn since 2026-11-30),
      and which of a store's systems registers it is not something a store
      declares, so the collection says it.
- [x] A truly registered serial-section dataset in the stack (2026-11-18):
      [`examples/zenodo/21110855-liver-sections.json`](../../../examples/zenodo/21110855-liver-sections.json),
      seven LYNX liver Xenium sections 5 µm apart, each opened by a manifest
      in its SpatialData store's `aligned` coordinate system. Pericentral
      CYP3A4 zones run through all seven; the stack settles about 17 s after
      `Stack in 3D` (headless Chromium with the GPU, 34 MB).
- [x] Section images, boundaries and transcripts (2026-11-30): `Images`,
      `Boundaries` and `Transcripts` switches, off at first (see
      [the follow-up](#follow-up-2026-11-30-images-outlines-transcripts-and-transforms)).
- [x] A per-section `transform` in the collection (2026-11-30): a 2 × 3
      affine matrix in micrometres places each section's cells, image and
      outlines.
- [x] Measured on large stacks (2026-11-30), up to 1.9 million cells; a
      stack with over 250,000 faint cells leaves them out while the camera
      moves (see the follow-up).
- [x] A range of sections, and a section opened by clicking it
      (2026-11-29). `First section` and `Last section` hide the sections
      outside them; the frame and camera stay the whole stack's, so the stack
      does not move. **DECISION:** a click on a cell opens its section in
      2D, centred on the cell at the main view's zoom (the open section is
      only centred, through the linked-view channel), since opening it under
      the stack, as the bar does, would show no change.
- [x] The camera, `Depth` and range in the link (2026-11-29):
      `sectionCamera=` (target x, y, z, zoom, rotation about x, orbit),
      `sectionDepth=` (× the true spacing) and `sectionRange=` (the first and
      last shown section's depths, so added sections do not shift it),
      written 180 ms after the stack rests, as the panels' views are. The
      link's values apply to the stack of its dataset's coordinate system.
      App keeps the stack's last view while it is closed, so `Stack in 3D`
      reopens it as it was. Checked on the LYNX liver collection: a reloaded
      link reopened sections 3–7 at the same camera, and a click opened
      section 08 centred on the cell.
- [x] Every cell was drawn 10 µm across, so Visium spots were smaller than in
      the main view, as in the side-by-side panels. Since 2026-11-27 (`89d683e6`)
      each is a ball the size of its area (10 µm across without one).
- [ ] Only the images are checked end to end: a smoke test draws two Space
      Ranger sections' tissue images as planes and checks the canvas differs
      from the cells alone (2026-11-30). Other smoke tests open the stack to
      check that its WebGL context is given back (#203), that axe finds
      nothing (#235), that a screenshot matches the screen (#501) and that
      its key lists a split collection's classes (2026-12-09); none checks
      the cells' colours, outlines or transcripts.

## Follow-Up (2026-11-30): Images, Outlines, Transcripts And Transforms

Delivered:

- [x] `transform` on a collection entry: read and checked in
      `datasetCollection.ts` and the schema (six finite numbers, a
      determinant that is not 0, and a `coordinateSystem`), and applied
      (`sectionTransform.ts`) by the stack's model matrix
      (`sectionModelMatrix(frame, section, depthScale)`) and by a panel
      beside the open section (the open one's undone, its own applied).
- [x] `Images` (`useStackImage.ts`, `stackImageModel.ts`,
      `stackImageTexture.ts`): each section's image read as its panel reads
      it, drawn once from the finest level within a 16-megapixel budget
      shared by the sections (4,096 px a side at most), as a plane at its
      depth with `Image opacity`.
- [x] `Boundaries` (`stackFootprint.ts`, `stackDetailModel.ts`,
      `StackSectionData.tsx`): the outlines of the cells in the part of each
      section the camera sees, within the `Boundary limit` divided among the
      sections shown.
- [x] `Transcripts` (`useStackTranscripts.ts`, `stackTranscriptsModel.ts`):
      the selected genes' exact transcripts in view for Xenium and Atera
      sections, within the `Exact budget` divided among the sections shown.
- [x] The faint cells of a stack with over 250,000 of them are hidden while
      the camera moves (`contextPointCount`), and drawn again at rest and in
      a screenshot.

Measured in headless Chromium on the Mac's GPU (Metal), 1,400 × 900, Vite's
dev server, data from Sanger's bucket, coloured by Aqp4:

| Stack                         |     Cells |   Settled |   Heap | WebGL buffers |
| ----------------------------- | --------: | --------: | -----: | ------------: |
| SPCOX, 18 sections            |   485,640 | 2.8–5.4 s |  82 MB |         27 MB |
| SPCOX and the Xenium demo, 19 | 1,899,795 | 6.7–8.8 s | 500 MB |         92 MB |

- SPCOX's 18 sections orbit at about 90 frames a second and hover at 76–92.
  With `Boundaries` on, the whole stack is over the limit for 10 sections
  (5,555 cells each); the others' outlines took 2.0 s, the heap rose to
  177 MB and the stack still orbited at 91.
- With the Xenium demo's 1.4 million cells added, blending the faint cells
  took about 100 ms of GPU a frame against 22 ms without them: a fast orbit
  ran at 40 frames a second with frames of 106 ms at the 95th percentile and
  left 11.6 s of queued GPU work, so the first hover after it waited 6.4 s
  in `readPixels`. Hiding them while the camera moves gives 90–92 frames a
  second and hover at 75.
- `Images` on six SPCOX sections of four channels: 315 requests, 51 MB and
  about 7 s, at up to 2,133 × 1,073 pixels each; LYNX section 04 alone,
  44 MB and 6 s.

Known gaps:

- [ ] One coarse image level per section, read whole when switched on. A
      SpatialData image turned into the registering coordinate system (the
      LYNX sections but 04) draws in the stack since #531, but its placement
      there has not been checked against its cells.
- [x] Images were blended in section order, so correctly from one side of
      the stack only. Since 2026-12-11 (#671) they are drawn farthest from
      the camera first (`stackImageOrder`, by each plane's depth from the
      camera's), the layers re-made only when the order changes; a test
      checks the order against the planes' depth as deck.gl projects them.
      On the LYNX collection the images drew, the turned ones too, but the
      order could not be judged by eye there.
- [ ] Outlines and transcripts are drawn in their section's plane, over the
      cells of every section; a transcript's own z is not used.
- [x] Only Xenium and Atera had transcripts in the stack. Since 2026-12-11
      (#665) a MERSCOPE run with `detected_transcripts.csv` and a SpatialData
      store with a points element in its view have them too, read whole with
      the first points asked for; without tile counts the stack's
      cells-in-view rule decides when they are read.
- [x] The 250,000-cell rule was measured on one laptop GPU only; a slower
      GPU may need it lower. **Not pursued.** **DECISION** (2026-12-13, the
      user): no slower GPU is at hand to measure on; the rule stays at 250,000
      cells.

## Follow-Up (2026-11-20): Cells Placed In 3D In One Dataset

Requested with the EF6 skin file (`aligned_sections_vis.h5ad`, 14 registered
sections, 201,789 cells, in one `.h5ad`): its sections are combined in one
AnnData, registered into one frame, with each cell's section depth in `obs`.
The 2D view drew all fourteen on top of each other, and the stack needs a
collection of separate datasets. Asked: show a dataset whose obsm `spatial`
has three columns in 3D.

- **DECISION:** A third column of obsm `spatial` (or `X_spatial`) is each
  cell's z, in the units of x and y. Other keys' third columns (UMAP, PCA)
  are not depths, and a column that is all one value (zeros padding 2D
  coordinates) or has a non-finite value is ignored. Visium files and
  SpatialData tables place cells in their plane and keep no z.
- **DECISION:** The 2D view is unchanged (every cell in one plane); Cells ›
  Appearance › `View` › `3D` opens the 3D view over the canvas, as the
  Image section's `View` does for a z-stack. One 3D view shows at a time.
- **DECISION:** The 3D view is the stack's viewer with the open dataset as
  its one section and each cell at its own z, so colouring, `Depth`,
  `Other cells`, picking and the gene scale are the stack's. It reads the
  open dataset as a collection preview does (cells, scores, classes), through
  a preview store of its own that reads a large `.h5ad` too, since the main
  view already has it open.
- **DECISION:** `cellView=3d` in the link and `cellView` in manifest
  defaults, as `imageView`.

Delivered:

- [x] `obsmDepths` and `H5adCache.depths` (`h5adDataset.ts`), scaled with
      image-pixel coordinates; `CellOverviewPoint.z`, `OverviewCellDatum.z`.
- [x] `PreviewCells.depths` and `PreviewScores.depths`; the scores read takes
      the cells, to find each scored cell's z (`collectionPreviewData.ts`);
      `openPreviewSource(..., { open: true })` and
      `useOpenDatasetPreviewStore`.
- [x] `sectionStackLayers` draws (x, −y, z) points for cells with depths,
      for cells, scores and classes; `sectionModelMatrix` stretches z, so a
      stack section whose cells have depths is drawn at its z plus theirs;
      `stackDepths`, `stackPickDepth`, `cellViewStatus`.
- [x] `SectionStackViewer` `mode="cells"`: region "3D cells", "N cells, z a
      to b µm", hover "z … µm · cell · class".
- [x] Cells `View` (2D / 3D), shown while the overview cells have z;
      `cellView` link and manifest default; the class-split cache keyed by
      the cells read, not their positions array.

Checked with a copy of the EF6 file whose obsm `spatial` is its
`spatial_3dot` (x, y, z): headless Chromium with the GPU showed the 3D view
3.5 s after the link opened, KRT5 lining the epidermis through the 780 µm,
niches as layers, hover naming the cell's z.

AnnData Zarr stores, and AnnData in Icechunk, build the dataset with the
same `readH5adCacheFromGroup`, so they place cells in 3D with no change of
their own. anndata chunks a large obsm matrix two columns wide, so a store's
z is in chunks of its own, which zarrita's whole-array read joins. The same
copy written by `adata.write_zarr` (100 MB) and served locally showed the 3D
view 1.4 s after the link as Zarr v2 and 1.2 s as Zarr v3, with KRT5
coloured by 2.7 s and 2.4 s. The `stack.zarr` fixture covers it, from
consolidated metadata and from a walk.

Known gaps:

- [ ] Each cell's depth only from a third obsm `spatial` column: not an obs
      column such as `z_um` (which gives a section its depth when the table
      is split into sections, see the next follow-up), nor `uns` per-section
      depths, nor other platforms' z (Xenium cells have none; transcripts
      do). **DECISION** (2026-12-13, the user): a cell's depth comes from the
      third obsm `spatial` column when there is one, unless a manifest,
      collection or link setting names an obs column, which then wins. The obs
      column is not found by its name.
- [x] The cells of one file cannot be opened a section at a time, nor shown
      side by side: the file is not split into a collection. Closed by the
      next follow-up (#202, 2026-11-20).
- [x] Other `Cell color` modes (transcript count, cell area) drew every cell
      grey in the 3D cell view. `Metadata` colours both since #438
      (2026-11-25); since 2026-12-11 the 3D cell view takes the 2D view's own
      colours of the open dataset's cells under `Transcript count`,
      `Cell area` and `Distinct`, by cell ID (`stackCellColors`). The stack's
      other sections stay grey, as a preview reads no such colours.
- [ ] No E2E test of what the 3D cell view draws. Smoke tests open it to
      check that its WebGL context is given back (#203), that axe finds
      nothing (#235) and that its key lists the classes (2026-12-09).

## Follow-Up (2026-11-20): Sections Of One Table

Asked with the same EF6 file: open the sections combined in one AnnData as
datasets of their own, the file treated as a collection of sorts, so they
can be stepped through, shown side by side and stacked like a collection's.

- **DECISION:** A section is the rows whose obs column holds one value,
  named by the table's URL and a fragment, `#obs.<column>=<value>`; the
  split is `#obs.<column>`. A fetch drops the fragment and no real dataset
  URL needs one, so a section is a URL like any other: `dataset=` opens it,
  a collection file lists it, the link and the dataset cache key it, with
  no new collection key or link parameter.
- **DECISION:** `collection=` with a table's URL splits it. Without a
  column, by the first obs column named like a section column (`section`,
  `sample`, `library_id`, ...); a table without one stops, listing the
  columns it could be split by. One dataset per value, named by it, in the
  column's order, all in one coordinate system named after the file, since
  they share obsm coordinates; each with a `z` from an obs `z`/`z_…` column,
  else its cells' third obsm `spatial` column, when the section's cells share
  one, and only when every section has one.
- **DECISION:** One read. A section's dataset holds the table's cached
  dataset, retained while held, and is a view of its rows: cell IDs,
  coordinates, depths and obs columns are its rows'; the matrix and obsm are
  the table's, read by the table's rows. Previews of a large `.h5ad`'s
  sections are not refused, since they read the table once in all.
- **DECISION:** Discoverable from the table: the Cells section's
  `Open N Sections` link, shown for an AnnData table opened whole whose
  annotation sets include a column named like a section column.
- **DECISION:** Visium tables are not split: their sections are libraries,
  which the `Library` select already chooses. (Reversed: since `e2ecd575` a
  Visium table splits by its library column, `sectionSplitModel.ts`.)

Delivered:

- [x] `annDataSections.ts`: section and split URLs, `SECTION_COLUMN_NAMES`.
- [x] `AnnDataH5adDataset` `section` option, `withSection` and the row
      mapping in `matrix()`, `geneExpression()`, `geneValues()` and
      `embeddings()`; `sectionColumns()` and `sections(column)`.
- [x] `detectAnnDataSection` and `sectionSource` in `datasetFactory.ts`;
      `loadDatasetCollection` (`annDataSectionCollection.ts`) as the app's
      collection loader; sections exempt from the preview size refusal.
- [x] A lone section named `table.h5ad · value`; `Open N Sections` in the
      Cells section (`sectionSplitModel.ts`).
- [x] Tests: a tiny `.h5ad` split by strings, codes and numbers, a
      section's reads, release and errors; two sections of the AnnData Zarr
      fixture sharing one read of its obs index; URLs, the loader, the link
      and the name.

Checked on EF6's 116 MB `.h5ad` from Sanger's bucket (14 sections, 201,789
cells), production build, headless Chromium on the Mac's GPU: `collection=`
with the file listed its 14 sections 12 s after the link opened, with
`section_01` (11,832 cells) open; switching to `section_05` took 0.3 s and
the stack of all 14 (z 0 to 780 µm from `z_um`) was ready 0.2 s after
`Stack in 3D`, KRT5 colouring every section and its preview. The
`Open 14 Sections` link on the whole file opened the same collection. A
collection file listing three sections by URL, with its own names and
depths, opened as written.

Known gaps:

- [ ] One column per split, and a value matched as text (a number as
      JavaScript prints it); no section from two columns together.
- [x] Visium tables are split by library since `e2ecd575`
      (`sectionSplitModel.ts`).
- [ ] A split collection's sections cannot be shown beside another file's.
- [ ] Each section copies its rows' coordinates and obs columns, about one
      table's worth across all its sections; `embeddings()` reads the
      table's whole obsm matrix for each section.
- [x] No App test of a split collection. Since 2026-12-11 one opens
      `collection=` naming an `.h5ad` through the app's collection loader:
      the table read once for its sections, the first open, `Stack in 3D`
      offered, and a switch kept in the link (`collectionApp.test.tsx`).
- [ ] No E2E test of what a split collection draws. Smoke tests open one
      (`collection=` naming an `.h5ad`) to check the WebGL contexts of its
      panels and 3D views (#203), and its sections in the bar and the
      classes the 3D views list (2026-12-09).
