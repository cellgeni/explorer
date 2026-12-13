# Phase 30 — Compare Panels

Planned 2026-11-27. Requested: three changes to the panels shown beside the
main view, for comparing images.

- **a)** A toggle that links or unlinks a panel's pan and zoom from the main
  view. Linked by default, as now. Unlinked, each viewer pans and zooms on
  its own, to compare different regions.
- **b)** Load a section's image in its panel, as `Open` would show it, but
  without making it the main view's dataset.
- **c)** The same image side by side, so that each panel can show other
  channels of it.

It started from a question: the Burnside SCI Xenium collection
(`sciatlas.cog.sanger.ac.uk/Burnside_et_al__H_sapiens__Xenium/collection.json`)
offered no `Show beside`. Its entries had no `coordinateSystem`, and side
by side (plan 20) was for registered sections only.

The user answered four questions on 2026-11-27
([Answered Questions](#answered-questions)). D1, D2, D5 and D8 carry the
answers.

The plan rests on a code map made on 2026-11-27 at `919d6d28`. It is cited
below as `file:line`; line numbers drift as the code changes.

Sizes are for one developer: **S** ≤ 1 day, **M** 2–4 days, **L** 1–2 weeks.

## Goals And Non-Goals

Goals:

- Every section of a collection can be shown beside the open one, not only
  registered ones (D1).
- Each panel has a link toggle. Linking keeps the panel where it is, at an
  offset from the main view, and a reset drops the offset (D2).
- Each panel can load its section's image, drawn under its cells, with its
  own channels, colours and contrast (D4, D5).
- The open dataset itself can be shown beside the main view, for any
  dataset with an image, with or without a collection (D8).
- The link keeps all of it: each panel's link, offset or view, image and
  channels.
- The axe baseline stays empty and `nativeTitleAudit` passes.

Non-goals:

- Registration. Offsets are translations and zoom. Rotation, flips and
  warps are for the collection's coordinates (plan 24).
- The main view's tools in panels: selection, Magic Lens, measuring,
  cards, nucleus boundaries and transcripts stay the main view's (plan 20).
  Cell boundaries were added later, on request (D9, M4).
- More than three panels.
- Screenshots of the panels. The Screenshot (plan 27) was the main view's;
  it takes the panels too since 2026-11-28
  ([27 › Panels Beside](27-screenshot.md#panels-beside-2026-11-28)).

## Current State

- **Panels.** `LinkedSections.tsx` draws each panel's cells from the
  collection preview store, in its own deck.gl canvas, with the main view's
  colouring. Only entries with the open dataset's `coordinateSystem` were
  offered (`linkedSectionsModel.ts` `canShowBeside`).
- **One view.** `LinkedViewChannel` (`components/linkedView.ts`) carries
  one target and zoom. `ViewerCore` publishes the main view's in a layout
  effect and follows the channel (`ViewerCore.tsx:842-878`). Each panel
  showed the channel's view, or fitted its cells before there was one.
- **Link.** `compare=` once per panel, in order (`shareableState.ts`).
- **Images.** Each platform opens its image in its own branch of the
  dataset load (`useDatasetLifecycle.ts`: Xenium 2402, Atera 1895,
  MERSCOPE 1997-2079, image 2093-2114, AnnData and SpatialData through
  `loadPyramidImageInBackground` 1476-1508, Visium 1591-1667, Visium HD
  2247-2283). There is no function that opens a dataset's image on its own.
  The pieces are shared: `loadMorphologyImage` and
  `morphologyImageFromPyramidLoader` (`data/morphologyImage.ts:99`, `:307`),
  each dataset's `image()`, `flatMorphologyImageFromSource`,
  `visiumImageForLoad`, `merscopeImageForLoad`.
- **Drawing an image.** `MorphologyCanvas` takes a loader, channels and a
  view state and places the image in the dataset's coordinates
  (`components/MorphologyCanvas.tsx`). `ViewerCore` draws it under its deck
  canvas (`ViewerCore.tsx:2462-2496`).
- **Channels.** `MorphologyChannelControls` takes channels, settings,
  `onUpdate` and `onAutoContrast` as props
  (`features/morphology/MorphologyChannelControls.tsx:13-24`), so a panel
  can host it. Settings start from `createMorphologyChannelSettings` and
  `defaultEnabledChannelIds` (`morphologyChannels.ts:31-67`); auto-contrast
  is `computeAutoChannelContrast` (`appDependencies.ts:251`).

## Product Decisions

**D1. Any section of the collection can be shown beside the open one.**
`Show beside` is on every other entry of the open dataset's collection.
A section registered to the open one (one `coordinateSystem`) opens linked,
as before. Others open unlinked, fitted to their own cells. Unregistered
collections such as Burnside work without editing their JSON. A dataset
without cells, such as an atlas without spatial coordinates, says so in its
panel, as images did.

**D2. Each panel has its own link, kept at an offset.** A chain-link toggle
in the panel's header: `Linked` pans and zooms with the main view, `Unlinked`
on its own. Linking again keeps the panel where it is: it stores how far its
centre and zoom are from the main view's, so two sections lined up by hand
then move together. Panning a linked panel moves the main view and the
other linked panels by the same amount. A `Reset the offset` button (the
target icon) puts a linked panel at the main view's centre and zoom; it is
disabled with no offset. An unlinked panel has `Fit` in its place.

**D3. Opening sections.** `Open` swaps a panel with the main view, each
viewer keeping what it shows: the section opens at the panel's view, and
the open dataset takes the panel, at the opposite offset when linked.
Choosing another section of the collection keeps the panels. When it is
registered to the open one the view carries over, as before; when not, it
opens fitted and linked panels keep where they are, unlinked. A dataset
outside the collection closes them.

**D4. A panel loads its section's image on request.** An `Image` toggle in
the panel's header loads the image the section would open with in the main
view: the same file, plane and placement, by the same per-platform pieces.
It is off by default, to keep the read small. A panel of a section without
cells has nothing else to show, so its image loads at once. The dataset is
not opened as the main view's: no table, boundaries or transcripts beyond
what the image needs.

**D5. Each panel's channels are its own, set in a popover.** With its image
loaded, a panel's header has a `Channels` button. Its popover lists the
image's channels with the main view's controls: show or hide, colour,
contrast and auto-contrast. A `Cells` toggle there hides the panel's cells
to see the image alone. A panel starts from the main view's settings for
channels of the same name, and from the image's defaults otherwise, with
auto-contrast as the main view would run it.

**D6. The link keeps each panel.** In the order of `compare=`:

- `compareLink=`: `1` linked, `0` unlinked, each followed by x, y and zoom
  when set: a linked panel's offset, an unlinked one's view. A missing or
  unreadable value is the section's default. None is written when every
  panel is as it opens by default.
- `compareImage=` (M2): `1` for a panel showing its image.
- `compareChannels=` (M2): the panel's shown channels, as `channels=` is.

**D7. Reading stays bounded.** A panel's image is read only while its
`Image` is on. Panels keep a smaller tile cache than the main view. A panel
holds its dataset (`retainDataset`) while its image is open, so the dataset
cache does not drop and re-open it.

**D8. The same image side by side, for any dataset with an image.** The
Layers drawer's Image section has `Show beside`, for the open dataset, with
or without a collection: a QPTIFF or OME-TIFF can be compared channel set
against channel set. The panel uses the image the main view has open (the
same loaders, so no second read of the file's structure), linked with no
offset, starting from the main view's channels. Its cells come from the
open dataset's preview (`useOpenDatasetPreviewStore`). It closes when
another dataset opens, unless the collection keeps it as a section (D3).

**D9. A panel draws its section's cell boundaries on request.** Added
2026-11-27, asked for after M3: a collection entry's `labels` (a Xenium
`cell_boundaries.parquet`, say) showed only once the section was opened. A
`Show the cell boundaries of {label}` toggle in the panel's header, off by
default and kept as `compareBoundaries=`, reads the outlines the section
draws in the main view, from the dataset the preview opened, through the
same per-platform read (`loadPlatformBoundaryElements`). They are read for
the panel's own view and a margin by the main view's rules
(`shouldLoadBoundaryPolygons`, `paddedBoundaryBbox`,
`boundaryRequestCovers`), with the main view's Boundary limit, counting the
preview's cells in view, 180 ms after the view rests. They are drawn by the
main view's boundary layers, coloured as the panel colours the cell, in
place of its point (a data filter), with the main view's opacities. The
panel retains its dataset while they are on (D7).

**D10. A panel can colour its cells by an annotation set of its own.**
Added 2026-11-30, asked for with the Burnside human Xenium collection:
niche in the main view beside cell state, of the same section (the open
dataset beside itself, D8) or of another. `Colour the cells of {label}` in
the panel's header opens `Colour cells by`: `As the main view` (the default),
then the open dataset's annotation sets, as its sections share their
columns; ID-like columns under `More columns`, as the main view's picker
lists them. The set is the panel's, kept as `compareGroups=` and carried by
`Open` to the open dataset's panel, as nuclei and transcripts are. The
preview store reads it for the panel's dataset alone
(`CollectionPreviewStore.setPanelSets`), before the main view's colouring,
and keeps it through the main view's changes; a set the request then asks
for is not read again. A class takes its stored colour, else the palette's,
one per class in every panel showing the set (`setClassColors`). The panel
shows the set's legend, every class, whose eyes hide classes in that panel
only (not in the link), and the legend is drawn in screenshots. While the
main view shows the same set the panel colours as the main view does. A
section without the set says "No {set} in {label}".

## Tasks

### M1. Links And Offsets (S) — built 2026-11-27

- A1. `linkedSectionsModel.ts`: panels with links (`ComparePanel`,
  `PanelLink`, `PanelOffset`), `canShowBeside` for every entry,
  `isRegistered`, `defaultPanelLink`, `shownPanels` (a link's panels take
  their default once the collection is read, one object per panel),
  `toggledPanels`, `withPanelLink`, `panelsAfterOpening` (D3),
  `shownPanelView`, `mainViewForPanel`, `offsetBetween`, and the link's
  `comparePanelsFromLink` and `compareLinksForLink`.
- A2. `LinkedSections.tsx`: per-panel link toggle, reset and fit; a linked
  panel shows the channel's view at its offset and publishes the main view
  its own stands for; an unlinked one keeps its view and reports it to the
  app 180 ms after it rests, for the link.
- A3. `App.tsx`: `comparePanels` in place of `compareUrls`, the reported
  views, and `panelsAfterOpening` in `handleSelectCollectionEntry` (its
  view is the carried view).
- A4. `shareableState.ts` and `useShareableUrlHash.ts`: `compareLink=`.
- A5. `CollectionBar.tsx`: `Show beside` titles say whether the section
  opens linked. `UnlinkIcon`.
- A6. Tests: the model, the link, and App tests for unlink, panning apart,
  linking at an offset, reset, a link's offsets, and a section outside the
  coordinate system keeping its panel.

### M2. Images In Panels (M) — built 2026-11-27

- B1. `loadPanelImage(url, loaders, signal)` (`panelImage.ts`): detect the
  dataset and open its image by the per-platform pieces the load uses, with
  the manifest's defaults and nothing from the link: a pyramid
  `MorphologyImage` with the channels shown first and whether to
  auto-contrast (not native RGB), a flat image (Visium, Visium HD), or
  none. The dataset is opened as the previews open it, so the image is
  placed with their cells. A large MERSCOPE image the main view defers is
  read when a panel asks for it. Unit tests per platform.
- B2. `usePanelImage`: per panel, load on `Image`, abort when hidden or
  closed, retain the dataset while shown, keep the image and its channels
  while hidden, channel settings (`startingSettings`, D5) and auto-contrast
  for the channels that did not take the main view's window.
- B3. The panel draws a `MorphologyCanvas` under its deck canvas, at its
  view, with a 48-tile cache; a section without cells fits to the image.
- B4. Header `Show the image of {label}` toggle and `Channels of {label}`
  popover with `Cells` and `MorphologyChannelControls`, centred under the
  header and kept inside the panel (`container-type: size`).
- B5. `compareImage=` and `compareChannels=`.
- B6. Tests: the loader per platform, the hook and `startingSettings`, the
  link, and App tests for showing a panel's image, its channels and cells
  in the link, and a link's panel image. Two e2e smoke tests on local
  two-channel OME-Zarr fixtures check the drawn pixels: the image beside
  itself with a channel off in the panel only, unlinking, linking at an
  offset and reset; and an unregistered collection section's image in its
  panel while the first stays open.

### M3. The Same Image Beside (S–M) — built 2026-11-27

- C1. Panels of the open dataset: `shownPanels` keeps a panel whose URL is
  the open dataset, with or without a collection (named by `openFallback`
  without one), as many times as asked, linked by default; no `Open` on it.
  Its regions are named "{label}, beside", "{label}, beside 2". Panels are
  now told apart by object, not URL (`withPanel`, `withoutPanel`), and an
  unlinked panel's reported view is keyed by its link object.
- C2. `Show beside` (`Show beside again`) in the Image section, 2D only;
  the panel takes the main view's `MorphologyImage` or flat image (through
  a ref, so a new plane does not reload it) and starts from its channel
  settings.
- C3. Cells from the open dataset's preview store when there is no
  collection.
- C4. The link writes `compare=` and the rest with or without a collection;
  the open dataset's own panels go when another dataset opens outside the
  collection flow. Tests: model, App (image without a collection, channels
  apart, a numbered second panel); docs.

### M4. Cell Boundaries In Panels (S) — built 2026-11-27

- D1. `platformAdapterForPlatform` for a dataset that is not the open one;
  `PreviewScores.ids`, so an outline takes its cell's score colour.
- D2. `panelBoundaries.ts` (`panelViewBbox`, `cellsInBox`, the loaders) and
  `usePanelBoundaries`: whether the dataset has outlines, then reads per
  rested view, keeping what is drawn until the next read; `zoom`, `none` and
  `error` states; a margin over the limit is read again without it.
- D3. `linkedSectionLayers`: `linkedSectionOutlines` (outlines matched to
  cells by ID, only where they lie), `outlinedScoreIndexes`,
  `linkedSectionOutlineStyle`, and the boundary layers under the points,
  which leave out outlined cells' points by a `DataFilterExtension`.
- D4. The header toggle (`BoundariesIcon`), the panel's size by
  `ResizeObserver`, hover on outlines, and a note at the panel's foot.
- D5. `compareBoundaries=`; `panelsAfterOpening` carries it to the open
  dataset's panel on a swap.
- D6. Tests: the model, the hook, the layers, the link and an App test.

### Docs

- `docs/dataset-collections.md` › Showing Sections and Known Limitations.
- `docs/user-guide.md` side by side; `docs/ui-reference.md` panel header.
- `PLAN.md` row; open items for what stays open.

## Risks

- **Memory.** Four viewers each drawing a multiplex image hold four tile
  caches. D7's smaller panel cache, and one `Image` at a time by default,
  bound it.
- **Per-platform drift.** B1 repeats the load's per-platform switch, not
  its code: each branch calls the same functions, but a change to one
  platform's load must be made in both. Folding the hook onto B1 is
  [Later](#later).

## Answered Questions

Asked and answered 2026-11-27:

1. _Should sections that are not registered get `Show beside`?_ Yes: any
   section; unregistered ones open unlinked (D1).
2. _How should linking work, and what does linking again do?_ Per panel,
   keeping the offset, so sections lined up by hand pan and zoom together;
   with a button to reset the offset (D2).
3. _Where are a panel's channels chosen?_ A popover in each panel (D5).
4. _Where is the same image side by side offered?_ For any dataset with an
   image (D8).

## Follow-Up (2026-11-30): Nuclei, Transcripts, Planes, Measure

Asked for on 2026-11-30 ("nucleus boundaries, transcripts, tools and plane
controls; the embedding docked beside the view"). **DECISION:** of the
tools, Measure only: selection, the Magic Lens and the cards need the
panel's dataset opened as the main view's is (its table, matrix and
selection state), which `Open` already does.

Delivered:

- [x] `Nucleus boundaries` in a panel's `Layers of {label}` popover:
      `nucleusBoundaryLoaders` hands `usePanelBoundaries` the nucleus
      loaders (`loadPlatformNucleusBoundaryElements`), so they are read by
      the cell outlines' rules and limit; drawn by
      `createNucleusBoundaryLayers`, not picked.
- [x] `Transcripts` there: `useStackTranscripts` over the panel's view
      (`panelViewBbox`), the panels drawing them sharing the exact point
      limit (`panelTranscriptShare`); notes by `panelTranscriptNote`.
- [x] `Z plane`, `Time point` and `Position` in the image popover:
      `usePanelPlane` opens the plane through `MorphologyImage.openPlane`,
      keeping the last plane drawn while the next opens; outlines follow it.
- [x] `Measure in {label}`: `PanelMeasureLayer`, the main view's
      measurement overlay and model.
- [x] The link: `compareNuclei=`, `compareTranscripts=`, `comparePlane=`
      (`z,t,p`); `panelsAfterOpening` carries nuclei and transcripts.
- [x] The embedding docked beside the view: `FloatingWindow`'s `docked`,
      the Dock button in the Embedding window's title bar, the view narrowed
      by `--docked-embedding-width`, `panel=embedding-docked`.

Checked on the Xenium demo beside itself (production build, headless
Chromium on the Mac's GPU, 1,600 × 900, data from Sanger's bucket,
SNAP25 and AQP4): at zoom 4.5 the 440 px panel drew its cell and nucleus
outlines and three transcripts, settling 12 s after the link opened; at
zoom 2 it said "Zoom in for transcripts: more than 100,000 in view". With
the embedding docked the view was 880 px and the embedding 360 px beside
it, with no overlap; a drag in the panel measured 33 µm. An e2e smoke test
docks the embedding and checks the view narrows by its width.

Known gaps:

- [x] No selection, Magic Lens or cards in a panel (done 2026-11-30: see
      [Panel Tools](#follow-up-2026-11-30-panel-tools)). No embedding of
      its own.
- [x] A section a transform moved drew only its cells: its image, outlines
      and transcripts are in its own coordinates. Since 2026-12-11 (#664)
      its cell and nucleus outlines and its transcripts are read for the
      part of the section under the panel's view, with the placement undone
      (`panelSectionBbox`, at `sectionZoom`, so the Boundary limit and
      outline simplification follow the main view's rules), and drawn
      through the cells' model matrix. Checked on LYNX sections 04 and 02,
      02 turned 30°: the cell points sit on the nuclei drawn, so both follow
      the turn. **DECISION** (2026-12-11, Claude): its image stays out of the
      panel, which draws images on a canvas that cannot follow an affine; the
      3D stack draws it through the transform.
- [x] A section a transform moves draws no image in a panel (see the
      decision above). **Not pursued.** **DECISION** (2026-12-13, the user):
      the decision of 2026-12-11 stands; the 3D stack draws the image.
- [x] Transcripts were Xenium's and Atera's only, and a panel's Measure line
      was in neither the link nor screenshots. Since 2026-12-11 (#665)
      panels and the 3D stack draw a MERSCOPE run's
      `detected_transcripts.csv` and a SpatialData store's points element
      too: `transcriptSourceName()` names them without reading them, and
      `loadDatasetPlatformAdapter` gives such a section the adapter with
      transcripts. Checked on the SE_ISS mouse store with a panel of itself
      (10 requests under `points/`). Since 2026-12-12 (#672) screenshots draw
      the finished Measure line, in the main view and in each panel, as the
      screen draws it, with `Measurement` under Include. **DECISION**
      (2026-12-12, the user): "Measure line in the screenshots, not the
      link."
- [ ] No e2e test draws a panel's nuclei or transcripts: the local fixtures
      have neither, so unit tests and the check above cover them.

## Follow-Up (2026-11-30): Panel Tools

Asked for on 2026-11-30 ("do the Side-by-side panels tools"), after the
follow-up above kept Measure alone. **DECISION:** each panel has its own
tool, from a `Tools of {label}` menu in its header (the top bar's narrow
tool menu, in place of the Measure toggle): Pan, Box selection, Lasso
selection, Measure, Magic Lens. What they pick is read from the section's
own dataset by the main view's reads, and shown in one card inside the
panel, the selection's or the clicked cell's, whichever was picked last:
the main view's card stack belongs to the open dataset. **DECISION:** the
section's dataset is opened as its preview opens it
(`previewDatasetOptions`), so a large plain `.h5ad` is still read by range,
never downloaded whole for a selection; the open dataset's own panels use
the main view's dataset. Genes come from the matrix the main view colours
by, as the panels' gene colours do.

Delivered:

- [x] `platformRoiLoaders.ts`: the main view's per-platform reads of a
      selection's cells and of given cells' genes (Xenium's loaders, or the
      AnnData table's `cells` and `matrix`), moved out of `App.tsx` so a
      panel calls them with its section's platform.
- [x] `panelTools.ts`: the tool list; `panelToolLoaders`, those reads for a
      section's URL, plus one cell's row (the AnnData overview's, with its
      observations; Xenium's whole `cells.parquet` row, `readXeniumCellRow`,
      since the selection query leaves out `nucleus_count` and
      `segmentation_method`); `sectionSelection` and `panelLensQuery`, which
      take what is drawn over a placed section back into its coordinates (a
      box stays a box under a scale and move; a lens stays a circle under an
      even turn or scale, and is read as a 48-sided lasso under a shear);
      `panelReferenceCells`, the Enriched comparison's sample, as the main
      view takes its own.
- [x] `usePanelTools.ts`: `usePanelSelection` (cells, then a 32-cell first
      look at their genes, then the reference outside, then up to the
      10,000-cell sample, as `useRoiWorkflow` reads), `usePanelLens` (once
      the cursor rests 320 ms, as `useMagicLensWorkflow`), `usePanelCell`
      and `usePanelPlatform`. Each read stops when what asked for it
      changes.
- [x] `PanelToolLayer.tsx` (box and lasso drawing, the selection's outline)
      and `PanelToolCard.tsx` (`Selection in {label}` with the Genes tab's
      `RoiGeneStatsPanel`; `Cell in {label}` with `CellInfoPanel`). The
      Magic Lens draws the main view's `MagicLensOverlay`; the clicked cell
      the main view's ring. Escape leaves the tool, else clears the cell.

Checked on the Xenium demo beside itself (production build, headless
Chromium on the Mac's GPU, 1,600 × 900, data from Sanger's bucket, view
`1303,-1920,0,1`): a box over the middle of the 620 px panel read 394 cells
and 11,876 µm², its genes 2.3–6 s after it was drawn, ranked PLS3, TMEM123,
ASCL1, CHD7, SMOC1, SOX2, ARX, SOX1 against 503 reference cells outside;
the same box in the linked main view gave the same count, area, reference
and ranking. A clicked cell's card showed its 420 transcripts, 2 nuclei,
segmentation method, 55.4 µm² and genes; the lens summarised 651 cells and
151,066 transcripts 0.8–1.4 s after the cursor stopped. An e2e smoke test
draws a box in a panel of the two-section `.h5ad` fixture and reads its
card.

Known gaps:

- [ ] A panel's selection is not listed in Annotations, saved or renamed.
      The main view's Save adds a class to the open dataset's Annotations,
      which another section's dataset does not share. **DECISION**
      (2026-12-13, the user): a panel's Save adds the class to the Annotations
      of the panel's own section, listed there when that section is opened.
- [x] A panel's selection could not be exported, its card had no Cells or
      Transcripts tab, and its cell card no outline shape metrics or z-axis
      histogram. Since 2026-12-11 the card has `Export GeoJSON` and
      `Export Cells`, in the section's own coordinates
      (`panelSelectionExport.ts`, #663); the main card's tabs, `Cells` (or
      `Spots`) by `selectionStats` and `Transcripts` or `Expression` read
      on request by `usePanelLens`'s `roi` scope (#666); a clicked cell's
      shape from its outline (`loadSelectedCellBoundary`, #667); and, for
      Xenium and Atera, its `Z-axis transcripts` histogram inside that
      outline (`usePanelCellTranscripts`, #668). Xenium demo beside itself:
      a box of 514 cells summarised 120,473 transcripts; aaaadhgj-1 had a
      22.8 µm perimeter; aaaaenob-1 395 z records, as in the main view.
- [x] A panel's tool, selection, cell and lens were in neither the link nor
      screenshots. Since 2026-12-11 the link keeps each panel's tool
      (`compareTool=`) and selection (`compareRoi=`, in the section's own
      coordinates, so it stays on its cells whichever dataset is open; #670),
      and screenshots outline its selection (#669). Xenium demo: a box drawn
      in the panel gave "514 cells · 15,834 µm²" again when its link opened.
      **DECISION** (2026-12-11, Claude): its clicked cell and Magic Lens stay
      out of both, as the main view's do: the main view's link has no
      clicked cell, the lens follows the pointer (its tool is kept), and
      screenshots draw neither the main view's cell ring nor its lens.
- [x] Areas were in µm², as the panel's Measure gives lengths: a SpatialData
      section whose units are unknown was not told apart. Since 2026-12-11
      a panel's Selection and Cell cards give areas in the section's own
      unit (`unitLabel` among the panel's loaders), `units²` as the main
      view's where the section's units are unknown.
- [x] A panel's Measure labelled lengths µm whatever the units of the
      coordinates it shows. Since 2026-12-11 it labels them in the section's
      unit, or in the open dataset's for a section a transform moves into
      its coordinates (`PanelMeasureLayer`'s `unitLabel`).

## Later

- The dataset load opening its image through `loadDatasetMorphology`.
- Sharing decoded tiles between the main view and a same-image panel (a
  tile store lifted into the app; tile keys include contrast and colour,
  `MorphologyCanvas.tsx:748-759`).
- Rotation and flips in an offset, for sections lined up by hand.

## Closed Open Items

- [x] A pan over the boundary limit keeps a panel's outlines (2026-11-29).
      The main view had stopped clearing its outlines on such a pan
      ([17 › Closed Open Items](17-xenium-nucleus-boundaries.md#closed-open-items));
      panels still did. Whenever a rested panel view held as many cells as
      the Boundary limit or more, `usePanelBoundaries` aborted the read in
      flight, forgot the area read and set the `zoom` state with no
      outlines, so a panel just under the limit drew only points after a
      short pan, with the "Zoom in for cell boundaries" note, until a view
      under the limit read outlines again. On the Xenium demo beside itself
      (`compareLink=1`, `compareBoundaries=1`, `boundaryLimit=23000`,
      `view=1303,-1920,0,-1`, a 1024 × 768 window), the 332 × 720 px panel
      holds 22,682 cells and reads 30,161 outlines; dragging the main view
      102 px up brought 26,561 cells into the panel, and it dropped every
      outline. **DECISION:** the main view's rule (D9). Over the limit, a
      view at the zoom the panel's outlines were read at, or closer, keeps
      them and any read in flight, and reads nothing new; zooming out past
      the limit, another plane or dataset, or a failed read still clears
      them. While it keeps them the panel's state stays as it was, `ready`,
      or `loading` with the panel busy until the read ends, so its foot
      shows no note, as the main view shows none (it only logs
      `Boundaries deferred`). Cells the pan brought into view are drawn as
      points until a view under the limit reads their outlines. With the
      fix the same drag kept all 30,161 outlines with no note, and zooming
      out to 62,594 cells in view cleared them, with the note (Playwright
      with GPU WebGL, against the dev server). Test:
      `usePanelBoundaries.test.ts` (near the limit: keeps the outlines on a
      pan over it, reads again back under it, clears on zoom-out; keeps a
      read in flight, clears at another plane).
