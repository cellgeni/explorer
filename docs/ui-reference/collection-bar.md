# Collection Bar

Part of the [UI reference](../ui-reference.md).

A link with `collection=` opens a [dataset collection](../dataset-collections.md)
and shows `CollectionBar` (`src/features/collection/CollectionBar.tsx`) under
the canvas, a `nav` named "Collection":

- On the left, "Collection" with two icon buttons, then the collection's `name`
  (or its file name) and the number of datasets. With genes selected, the gene
  (or "N genes") and the previews' scale: `0 – p99` (each its own percentile),
  or the range typed in Gene scale, which they share. With cells coloured by an
  annotation set, the set's name and "N hidden"; by a metadata track, the
  track's name and the range every preview shares (`7 – 1,964`). Under 860 px
  only "Collection" and its buttons stay. Where "Collection" and its buttons are
  wider than the heading's 220 px, as at 200 % text, the buttons wrap under it,
  so the first group never starts under them.
- A button per dataset, in groups labelled with their `group`, in one row that
  scrolls sideways. A button reached by Tab is scrolled whole into the row, as
  one focused another way is (WCAG 2.4.7). Each shows a 112 × 64 px preview, the
  dataset's label and its own top, the score at the Gene scale's percentile of
  the preview's pixels (`preview p99 32`, with the highest score in its title;
  it changes with the preview's size), or its highest score (`max 92`) on a
  shared scale, or with hidden classes the cells of the shown ones
  (`1,204 cells`); the button's name is the label and that line ("Section 01
  preview p95 315"), as it shows them (WCAG 2.5.3). The open dataset is
  highlighted (`aria-current`) and the one loading has a dashed border
  (`aria-busy`); the top bar's summary and the loading list name it by its label
  while it opens ("Opening Control 2…"), not by its file. Choosing another opens
  it, keeping the selected genes, the `Cell color` mode, `Combine genes`, the
  loaded annotation set with its hidden classes, class colours and whether it is
  hidden, and the metadata column.
- A preview draws every cell in grey and the cells scoring above zero in the
  `Gene scale`, the highest score per pixel, when `Cell color` is gene
  expression. Each preview runs from 0 to its own percentile of its drawn
  pixels' scores above 0 (the 99th, or the one a link or manifest sets),
  or all share the Gene scale's range when its top is a score. When it is annotations, the cells of each class in its
  colour, and cells of hidden classes a faint grey. A line runs along its foot while it is read. Instead of a
  preview: "Loading…", "No cells to preview" (Visium HD), "{size}
  MiB file, read when opened" (a MERSCOPE or CosMx CSV or a Visium matrix over 64 MiB,
  which are only read whole, or a plain `.h5ad` over 64 MiB on a host that
  ignores Range requests; "Large file whose host does not answer range
  requests, read when opened" where it also gives no size), or "Preview
  failed" with the reason as its tooltip. A plain `.h5ad` over 64 MiB is
  previewed by range, with its `X` sliced per request, so its cells, classes
  and metadata track draw whatever its size; where reading the selected
  genes would take more than the Plots panel's 32 MiB budget (a CSR `X` reads
  all of it for any gene) the cells draw with "Genes: {size} MiB to read,
  read when opened" under them.
- A dataset that is an image shows its picture instead of cells, as the
  minimap shows the open dataset's image, scaled to fit as the cells are. It
  shows the channels the main view shows, matched by name (case aside), in
  the main view's colours; a channel the main view does not have, or every
  channel while the main view shows no image, is as the image opens with it
  (its manifest's or the collection's channels and colours). Each image
  keeps its own windows: those its manifest or the collection sets, the
  rest auto-contrasted as the main view does when it opens; the open
  dataset's picture takes the main view's. Each channel is read once, the
  first time it is shown, 512 px on the picture's longer side, from the
  level of the image's pyramid that size needs, or from an SVS slide's
  thumbnail, and the picture is coloured again from what was read whenever
  the main view's channels change, 150 ms after they stop changing; only a
  channel shown for the first time is read, and only for the previews in
  view. The grid stretches the picture above 512 device pixels. Instead of
  one: "Loading…", "Image has no level small enough to preview, read when
  opened" (an image whose levels are all over 2,048 × 2,048 pixels, as one
  without a pyramid), "No image to preview", or "Preview failed" with the
  reason as its tooltip, over what was read.
- `Expand collection` (arrows out, `aria-expanded`; the name stays while the
  grid is open and the arrows point in), next to "Collection", lays the previews
  out as a grid over the canvas, with the heading and buttons along the top; the
  layer panel stays beside it. Each group is a box with its name, boxes sit side
  by side where they fit, and the grid scrolls down. Previews there are 16:10
  and 150 px wide, or as `Size` sets them, drawn at their size. Choosing a
  dataset, showing one beside, the same button or Escape returns to the bar.
  Escape works with focus in the bar or on the page (as Safari leaves it after a
  click), unless a popover is open; from `Size`, which goes with the grid, it
  focuses `Expand collection`. Disabled with previews off. Its tooltip says what
  it does, and does not show while the grid is open, so with the pointer resting
  on the button the first Escape still closes the grid rather than the tooltip.
  The link keeps it as `collectionView=grid`.
- `Size` (a slider labelled "Preview size", before the ×), only in the
  grid, sets the previews' width from 100 to 600 px in 10 px steps; none
  is wider than the grid. While it is dragged the previews stretch, and
  each is drawn again at its new size once it stops for 150 ms. The size
  is kept when the grid closes and opens again, and the link keeps it as
  `collectionPreviewSize=` when it is not 150.
- `Previews` (a grid of four thumbnails, `aria-pressed`, pressed by default; the
  picture icon is kept for image layers) turns the previews off, leaving the
  labels, and back on in the row. Its tooltip says what it does. The link keeps
  it as `collectionView=names`.
- `Order by mean expression` (bars of falling length, `aria-pressed`,
  unpressed by default), next to `Previews`, only while `Cell color` is gene
  expression and previews are on. Pressed, each group lists its datasets by
  the mean of the selected genes per cell over every cell of the section,
  highest first; the groups and their headings stay. A dataset not read yet,
  with no preview, or whose read gives no mean (no cell count, or fewer cells
  than the section lists) comes last in the collection's order, and each
  dataset moves into place as its read lands. A dataset's title adds its mean
  (`mean of Aqp4 per cell 2.25`), or says it has none; the top or `max`
  under its preview is unchanged. Several genes are summed per cell, whatever
  `Combine genes` says. Its tooltip says what it does. The link keeps it as
  `collectionOrder=expression`.
- `Use the main view's contrast` (a half-filled circle, `aria-pressed`,
  unpressed by default), next to `Previews`, once a preview is a picture of
  an image. Pressed, every picture draws the channels it shares with the
  main view in the main view's windows, to compare levels across images;
  unpressed, each image keeps its own. Nothing is read again either way. Its
  tooltip says what it does. The link keeps it as `collectionContrast=main`.
- `Read every preview` (arrow into a tray, `aria-pressed`, pressed by
  default) reads the previews out of view too, after those in view.
  Unpressed, only the previews in view and just beyond are read, as on a
  slow connection. Disabled with previews off. Its tooltip says what it
  does. Kept in this browser (`explorer.collection.previewReading` in
  localStorage), not in the link.
- `Show {label} beside` (two columns, `aria-pressed`), on the top right of
  each preview (after the label without previews), on every dataset of the
  collection but the open one: shows it in a panel beside the main view, or
  closes it. Its tooltip says whether the panel opens linked (the open
  dataset's `coordinateSystem`) or with a view of its own. Disabled, with a
  tooltip saying so, while three are shown. A shown section's button has an
  accent border.
- `Close Collection` (×) removes the bar (focus goes on to the Spatial View,
  or to the start screen's address), `collection=`,
  `collectionView=`, `collectionOrder=`, `collectionContrast=`,
  `collectionPreviewSize=`,
  `compare=`, `compareLink=`, `compareImage=`, `compareChannels=`,
  `compareBoundaries=`, `compareNuclei=`, `compareTranscripts=`,
  `comparePlane=`, `compareGroups=`, `compareTool=`, `compareRoi=`,
  `sectionView=`, `sectionCamera=`, `sectionDepth=` and
  `sectionRange=` from the address; the open dataset stays.
- While the collection is read: "Reading the collection…". If it cannot be
  read: "The collection could not be opened." with the reason
  (`role="alert"`).
- In a short window, as at 400% zoom, the bar takes at most half the room
  it shares with the map and scrolls in it. Under 300 px high the previews
  give way to the labels and scores, with `Show {label} beside` after the
  label, as with previews off; `Previews` stays pressed, and they come back
  when the window is taller.

`useDatasetCollection` (`src/features/collection/useDatasetCollection.ts`)
reads the collection, opens its first dataset when the link names none
(unless one was opened while it was read, which stays open), and closes the
collection when a dataset outside it loads. Addresses are compared as the
browser reads them, so `sham b.zarr` and `sham%20b.zarr`, or a host in
capitals, are one entry. The dataset marked as loading is the one being
opened, whatever the address field holds meanwhile. The top bar shows the
entry's `name` when the dataset has no manifest name.

Previews are read by `CollectionPreviewStore`
(`src/features/collection/collectionPreviewStore.ts`): first the cards in view
and 240 px beyond (sideways in the bar, up and down in the grid), found with
an `IntersectionObserver`, four datasets at a time, then, with `Read every
preview` pressed, the rest, two at a time (`setReadAll`), none while the main
view loads the open dataset's first view (the loading list's dataset, genes,
image and boundaries) or for `PREVIEW_RESUME_DELAY_MS` after (`usePreviewHold`
in `useCollectionPreviews.ts`). A read
stops when its preview leaves the view (unless it is beside the main view or
read with the rest) and when the store stops. `openPreviewSource`
(`collectionPreviewData.ts`) reads positions, scores and classes with the
main view's loaders, an AnnData table's positions and scores from a table
opened without its `obs` columns (`skipObsColumns`) unless the request
colours by them or the main view has it open, and `rasterizePreview`
(`collectionPreviewRaster.ts`) draws them. For an image, which has no cells
(`PreviewEntry.unavailable` still says so, for the panels and the 3D stack),
the store reads its picture in the same turns (`PreviewEntry.image`):
`openPreviewImage` (`collectionPreviewImage.ts`) opens the image as a panel
does (`loadPanelImage`), and `readPreviewChannelRaster`
(`previewImageRaster.ts`) reads a channel's tiles at the picture's level
through a tile cache of its own, whose reads leave the byte-range cache as
it is, averaging the samples under each picture pixel through the image's
placement. The store keeps the channels read before any window or colour
(`PreviewPicture`), works out from the main view's channels
(`setImageChannels`) which each picture shows and how
(`previewChannelStyles`), and reads those it lacks for the previews in view;
the card colours them as the main view's canvas does
(`tintPreviewPicture`). Past 128 MiB of channels
(`PREVIEW_PICTURE_BUDGET_BYTES`), those of the pictures longest out of view
are dropped, and read again when they come back into view. A picture that
failed is read again when its preview comes back into view.

## Sections Side by Side

With sections shown beside the open dataset, `.viewer-tiles` splits the canvas
into one tile per viewer: two in a row, three in a row, or 2 by 2, stacked under
860 px. The main view keeps its overlays (legend, minimap, zoom buttons, scale
bar) in its own tile, with its name in a pill at the top centre (the
collection's label for it, as the bar and the panels name the sections, with the
dataset's own name as its tooltip) and, when it has an image, `Show the image of
{name} in the main view` (picture, `aria-pressed`): the Layers drawer's Image
eye, at hand beside the panels' own image toggles. Each panel (`LinkedSections`,
a `region` named after the section; a panel of the open dataset itself, from the
Image section's `Show beside`, is named "{label}, beside", then "{label}, beside
2", and has no `Open`) has a pill at its top centre with the name, its top, the
score at the percentile of its own cells (`p99 151`), or highest score (or the
name of an annotation set of its own). A panel opens drawing what the main view
does: its image under the cells while the main view shows its image, and its
cell and nucleus boundaries while the main view draws them, so two sections
compare like with like; its own buttons change it after:
`Show the image of {label}` (picture, `aria-pressed`; not on a section without
cells, which shows its image at once; disabled, its tooltip saying why, for a
section a transform moves), `Channels of {label}` (three sliders,
once the image is read: a popover named `Image of {label}`, centred under the
pill and kept inside the panel, with `Cells`, the image's `{label} Z plane`,
`Time point` and `Position` controls where it has them, and the Image section's
channel controls), `Colour the cells of {label}` (three cells; not on a section
without cells, or while the open dataset has no annotation sets: a popover named
`Cell colours of {label}`, placed as the image's, with `Colour cells by`:
`As the main view`, then the open dataset's annotation sets, those naming cells
under `More columns`), `Show the cell boundaries of
{label}` (two outlines, `aria-pressed`; not on a section without cells; its
tooltip says why none are drawn: the section has none, or they could not be
read), `More layers of {label}` (a cell and its nucleus; not on a section
without cells: a popover named `Layers of {label}`, placed as the image's, with
`Nucleus boundaries` and `Transcripts`), `Tools of {label}` (the panel's tool's
icon, accented while it is not Pan: a popover named `Tools of {label}:
{tool}`, placed as the image's, with a `Tool in {label}` group of the top bar's
narrow tool menu items, `Pan`, `Box selection`, `Lasso
selection`, `Measure` and `Magic Lens`, the active one pressed and one that
cannot be used disabled with its reason: "Not offered here", "Show the cells of
{label} to select them", or the main view's Magic Lens reason, as "Unavailable
for H5AD"), `Link {label} to the main view` (a chain, `aria-pressed`; a broken
chain unlinked; the page's status line says "{label} linked to the main view" or
"… unlinked"), `Reset the offset of {label}` (target; disabled with no offset)
while linked or `Fit {label}` while unlinked, `Open` and `Close {label}` (×).
Where the name and buttons do not fit on one line, the pill wraps onto more, so
the name is never cut. Instead of cells: "Loading…", the reason it has no
preview, or "Could not be read"; over its cells, "Genes: {size} MiB to read,
read when opened" for a large `.h5ad`, and "Some of the image could not be read"
(the error as its tooltip) when a tile of its image failed. With its boundaries
on, a box at the panel's foot (`.linked-section-note`) says "Zoom in for cell
boundaries: {n} cells in view, over the Boundary limit of {limit}" (zoomed out;
a pan over the limit keeps the outlines drawn and shows none), "{label} has no
cell boundaries" or "The cell boundaries could not be read", and likewise for
nucleus boundaries; "Magic Lens: {error}"; with transcripts on, "Select genes to
show their transcripts", "No transcripts: {reason}", "Zoom in for transcripts:
more than {n} in view" (or "… more than {n} cells in view" where the tiles'
counts are not known), "Transcripts stop at {n} points; zoom in for the rest" or
"The transcripts could not be read"; "That plane of the image could not be
opened"; and, for a panel's own annotation set, "No {set} in {label}" or "{set}
could not be read". Several are joined by " · ". Hovering a cell or its outline
shows a small label with its ID and class, or the gene and score. Closing a
panel, or opening its section, hands keyboard focus back to the control that
showed it, or else to the canvas.

A panel's tools act on it alone (`panelTools.ts`), and its tool starts at
Pan. Box and Lasso selection draw as the main view's (`PanelToolLayer.tsx`),
then return to Pan, the selection outlined in the panel; Measure draws as
the main view's Measure, in the unit of the coordinates the panel shows:
the section's own, `units` where they have none, or the open dataset's
for a section a transform moves, and a screenshot draws its finished line
in the panel; the Magic Lens's circle and summary follow the
pointer over the panel, in place of its tooltips, at the main view's
`Radius`. With Pan, a click on a cell marks it with the main view's ring
and shows its card; a click beside the cells clears it. The card
(`PanelToolCard.tsx`, `.linked-section-cards`, at the panel's top left
under its header, however many lines that takes, at most 320 px wide and scrolling where the panel is
short) is the selection's or the cell's, whichever was picked last:
`Selection in {label}`, with "{n} cells · {area} µm²" ("spots" for
Visium), the Selection card's tabs (`Selection details in {label}`): Genes;
`Cells` (or `Spots`), its count and its cells' mean transcripts and area
where they carry them; and, where the section's platform has a Magic Lens,
`Transcripts` (Xenium, Atera) or `Expression`, whose button (`Summarise
{tab}`) reads every cell in the selection as the main card's does, once
pressed; a new selection waits for it to be pressed again (`usePanelLens`
with the `roi` scope). Under them are its `Export GeoJSON` and
`Export Cells` (`Clear the selection in {label}`). Or the card is `Cell in {label}`,
with the main view's cell card for the section's platform, its shape metrics
read from the cell's outline where the section has outlines, as the main
view reads them (`loadSelectedCellBoundary` around the cell), and, for
Xenium and Atera, its `Z-axis transcripts` histogram, counted inside that
outline at the main view's Min QV (20), limit and 16 bins, Atera's of the
genes the cells are coloured by (`usePanelCellTranscripts`; `Clear the
selected cell in {label}`). Areas are in the
section's own unit, as the main view's: `units²` for a SpatialData section
whose units are unknown or cells placed by a UMAP, t-SNE or PCA. Escape in the
panel leaves its tool for Pan, else clears its cell. Each reads the
section's dataset, opened as its preview opens it (`previewDatasetOptions`),
by the main view's own reads (`platformRoiLoaders.ts`), with genes from the
matrix the main view colours by; a section a transform moves has what is
drawn over it taken back into its own coordinates first. Such a section's
cells, cell and nucleus boundaries and transcripts are drawn through the
transform (`linkedSectionLayers.ts`), and its boundaries and transcripts are
read in its own coordinates for the part of it under the view
(`panelSectionBbox`), at the zoom those coordinates take (`sectionZoom`).

`Export GeoJSON` and `Export Cells` (`panelSelectionExport.ts`) save the
selection and the cells inside it as the main view's Selection card saves
its own, in the section's own coordinates: the selection as drawn there (a
box stays a box under a scale and move, a lens a circle or a lasso) and each
cell's centroid, with `_um` on the coordinate columns only where the
section's lengths are µm. Files are named after the section's dataset and
the panel, `{dataset}-selection-in-{label}-cells.csv` and
`{dataset}-selection-in-{label}-roi.geojson`, and the GeoJSON's
`dataset_url` is the section's, without a signature. The CSV has no class
columns: the main view's come from the open dataset's loaded annotations.

A panel coloured by an annotation set of its own (plan 30-D10: niche in the
main view, cell state beside it, in one section or two) draws its cells in
that set's classes and shows its legend in the panel's bottom-left corner
(`.linked-section-legend`, the main view's `Legend`): every class, with its
colour and its cells in the section, scrolling where the panel is short. Its
eyes hide a class in that panel only, drawn grey (Alt- or Shift-click shows
one alone); the link keeps the set (`compareGroups=`), not the hidden classes.
A class takes the colour its dataset stores (scanpy's `uns/<column>_colors`),
else the palette's, the same in every panel showing the set. While the main
view shows the same set, the panel colours its cells as the main view does,
without a legend of its own; with a legend, the foot note moves to the
panel's bottom-right corner.

Each panel draws its cells as points the size of their area, capped as the
main view caps those of the section's own platform (an AnnData or SpatialData
table's at half the full-view cap, a Visium spot at its true size). Its image
takes the main view's `Dataset image opacity`, and its outlines are read at
the plane its image shows. Its view (an `img` named "{label} view", inside
the panel) is a Tab stop with a ring round the panel: with it focused the
arrow keys pan (Shift for larger steps), `+` and `-` zoom and `Home` fits the
section. A linked panel moves the main view and the other linked panels with
it, an unlinked one only itself. A key it does not use, such as Escape or a
tool letter, goes on to the page, and one pressed after clicking the canvas
is deck.gl's own.

The main view and the linked panels share one camera through
`LinkedViewChannel` (`src/components/linkedView.ts`): each publishes its view
as it changes and follows the others exactly. A linked panel shows the
channel's view at its offset and publishes the main view its own stands
for; an unlinked one keeps its own view, which the link takes 180 ms after
it rests (`compareLink=`). Panels are drawn by `linkedSectionLayers`
(`linkedSectionLayers.ts`) from the preview store's data, which reads the
shown sections first (`setLinked`), with the panels' own annotation sets
before the main view's colouring (`setPanelSets`), and a panel's outlines by
`usePanelBoundaries` (`usePanelBoundaries.ts`).
