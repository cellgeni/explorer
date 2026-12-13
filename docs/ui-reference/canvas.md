# Canvas

Part of the [UI reference](../ui-reference.md).

Whatever covers the 2D view takes it out of the Tab order and out of reach
(`inert`): the start screen, the section stack and the expanded collection
grid cover every tile, and the image's or the cells' 3D view the main one.
Under 860 px an open window spans the view, which is then no Tab stop but can
still be dragged where it shows. `Dismiss` on an error banner moves focus to
the view, and the start screen, back with a load error, focuses its address
field.

## 3D View

`VolumeViewer` (`src/components/VolumeViewer.tsx`) covers the canvas when
the Image section's `View` is `3D`. It draws the dataset image's enabled
channels (the first six, in channel order) as a volume on black, with their
colours and contrast windows; channel changes apply at once. The z-stacks
among the custom image layers are drawn with it, each as a volume of its own
(its first six enabled channels, with their colours and contrast windows,
at the layer's opacity), added to the others and placed by the layer's own
pixel size and origin against the image's; `Dataset image opacity` and a
layer's `opacity` slider apply as they do in 2D. For an image
with time points, a `Time point` step reads that time point's volume while
the last one stays drawn, then draws it whole; the slider shows the time point
as loading until then, and `Play` is hidden. Drag rotates, Shift-drag pans, and
scrolling zooms. The axes at the top right (`OrbitAxes.tsx`) turn with the
view to show which way the image's x (red), y (green) and z (blue) increase;
at the first view y runs down the screen as in 2D. An axis pointing away from
you fades behind the others. Clicking an axis ("Turn the view so that z
points at you") turns the camera, over half a second unless the system asks
for reduced motion, to look along that axis, keeping the zoom and centre. z
gives the 2D view's top-down look and y a side view with z up. Clicked again,
it turns to look from the other side. Like dragging, this belongs to the
canvas, whose X, Y and Z keys do the same: the axes pass over each other as
the view turns, so they are not Tab stops of their own.

The canvas is a Tab stop named "3D view canvas area" (`orbitKeyboard.ts`).
Focused, Shift with an arrow key rotates, arrow keys pan, + and − zoom, X, Y
and Z look along an axis, and Home returns to the first view; the hint under
the canvas lists these keys in place of the pointer ones.

| Control     | Type                                  | Default       | Notes                                                                   |
| ----------- | ------------------------------------- | ------------- | ----------------------------------------------------------------------- |
| `Rendering` | Segmented: Max intensity, Translucent | Max intensity | Brightest value along each line of sight, or nearer structures in front |
| `Depth`     | Slider ×0.25–×16, in powers of 2      | ×1            | Stretches z; planes of unknown spacing are as thick as a voxel is wide  |
| `Opacity`   | Slider 0–100%, step 5                 | 50%           | Translucent only: how much bright structures hide what is behind them   |
| `Planes`    | Select: Every plane, Every 2nd, 4th…  | Every plane   | Reads fewer planes, which is faster; in the link (`planeStride=`)       |
| Reset (fit) | Icon button                           |               | Back to the first, tilted view of the whole volume                      |
| `2D View`   | Button                                |               | Returns to the 2D view, which kept its place                            |

`Rendering` is kept for the dataset across 2D and 3D and in the link
(`imageRendering=`); a [manifest or
collection](../dataset-manifest.md#defaults) can open it on `Translucent`.

The status at the bottom left gives the level read ("Level 4 of 7, 1,097 ×
281 × 41 voxels"), planes read while loading, why nothing is drawn (no
channel on, or no level small enough), or a channel that could not be read.
With more than six channels on, it adds "Showing the first 6 of 9 enabled
channels". When the image gives no spacing between its planes (no
`PhysicalSizeZ` in an OME-TIFF), a second line says each plane is drawn as
thick as a pixel is wide. An OME-TIFF stack's planes are read one IFD at a
time, so the count of planes read moves as each plane's tiles arrive.
`Planes` offers every 2nd, 4th… plane while at least four are left, and a
stack read at fewer planes says which ("Level 2 of 7, 1,426 × 1,639 × 7
voxels from every 32nd plane"); with fewer planes the view may read a finer
level. A CZI or LIF stack's planes are each read whole, and the planes read
are kept in the browser, so a plane already read is not read again.

Each custom layer drawn adds a line to the status, starting with its file
name: its level and planes read ("stain.ome.tif: Level 2 of 4, 512 × 512 × 40
voxels"), and "Coarser than it would be alone, as the volumes share the 3D
view's memory" when the volumes share the memory and it, or the image, is read
at a coarser level than it would be alone. A layer that is left out says why
instead: it is not a z-stack, its axes are flipped or swapped in the dataset,
or the memory has no room for even its coarsest level. A layer with no channel
on adds nothing, and a layer's read error appears under its name.

Where the dataset has cells or transcripts, the view draws them with the
volumes, from what the 2D view holds, in the dataset image's volume
(micrometres, z stretched by `Depth`; never a custom layer's): see [Image
sources](../modalities/image/3d-view.md) for how they are placed. The `Cells`
checkbox in the Layers tab and `Show transcripts` turn them on and off, as in
2D. Balls face the camera and hide one another by depth; no volume hides one.
Under the status, a line each says what is drawn:

- **Cells**: how many, at their own z or on which z plane ("Cells: 900, on z
  plane 5 of 8 (the cells have no z)."), with the cells the colouring fades
  back or Python hides left out, and a sample when the 2D view's cell limit
  is over. `Cell color`, `Cell fill opacity` and `Cell point size` apply as
  in 2D.
- **Transcripts**: how many, the `Min QV`, at their own z or on which plane,
  and whether the read stopped at the exact budget. They are the 2D view's
  exact points for its region, so the 3D view reads none: where the 2D view
  shows density squares (no z), or waits for genes, the line says so and
  nothing is drawn; return to 2D, zoom in or choose genes there, and open 3D
  again.
- Hovering a cell or a transcript shows the 2D view's tooltip (Settings's
  `Hover tooltips` applies to cells, as in 2D), and clicking opens the same
  Cell card, or pins the transcript in the Transcripts section.

## 3D Section Stack Layers

Beside each section's cells, the [3D stack](../dataset-collections.md#3d-stack)'s
toolbar (`SectionStackViewer.tsx`) can draw what the section has read: its
image, the outlines of its cells in view, and the selected genes' transcripts
in view. All three are off when the stack opens, and read nothing until
turned on; none is in the link. They are not offered for the 3D cell view of
one dataset. Only the sections that `First section` and `Last section` show
read anything. Each layer has one budget, which those sections share, so the
stack says what it could not draw, and for which sections.

The toolbar's sliders and switches, in the stack and the 3D cell view, are under
`Settings`, a fold that is closed at first in a window narrower than 600 px, so
the stack shows on a phone; the summary line, the transcripts' genes, the
scales, `Reset the 3D view` and `2D View` stay in view. The toolbar scrolls
where the view is shorter than it.

- `Images`
  - Type: Switch
  - Default: Off
  - Notes: Each section's image as a translucent plane at its depth, behind its
    cells, from the finest level within 16 megapixels shared by the sections
    (4,096 px a side)
- `Image opacity`
  - Type: Slider 5–100%, step 5
  - Default: 60%
  - Notes: While `Images` is on
- `Boundaries`
  - Type: Switch
  - Default: Off
  - Notes: The outlines of the cells in view, in each cell's colour, over each
    section; within the `Boundary limit`, shared by the sections shown
- `Transcripts`
  - Type: Switch
  - Default: Off
  - Notes: The selected genes' transcripts in view over each section with
    transcripts (Xenium, Atera, a MERSCOPE run with `detected_transcripts.csv`,
    a SpatialData store with a points element); within the Transcripts
    section's `Exact budget`, shared by the sections shown

The planes are drawn under every cell and write no depth, so they hide none;
outlines and transcripts are drawn over the cells of every section, nearer or
not. Outlines and transcripts are read for the part of each section the
camera sees, once it rests, as a panel's outlines are. A section that a
collection [`transform`](../dataset-collections.md#transforms) moves has its
image, outlines and transcripts drawn through it, turned and shifted with its
cells, as a panel beside the open dataset draws its outlines and transcripts,
though not its image. While transcripts are
drawn, the genes with points are listed beside the switch, each by its
colour, up to four and then a count.

The status at the bottom left adds a note for each thing left undone:

- "Reading images: 2 of 7", while images are read and drawn.
- "No image to show: Section 01, Section 02 +4", "The image is too large for
  the stack's textures", or "The image could not be read: Section 04
  (reason)"; once all are drawn, "Images drawn at up to 2,498 × 2,983 pixels
  each".
- "Reading cell outlines", "No cell outlines to show", or "Cell outlines are
  not drawn for Section 01, Section 02: too many cells in view. Zoom in, or
  show fewer sections", with the limit and each section's share.
- "Select genes to show their transcripts", "No transcripts to show for
  Section 01: SpatialData datasets have no transcripts to read", "Transcripts
  are not read for Section 02: too many in view", or "Transcripts stop at
  14,285 points for Section 03; zoom in for the rest".

A section is named by its name in the collection, up to three, then how many
more.

## 3D Cell View

`SectionStackViewer` (`src/features/collection/SectionStackViewer.tsx`), the
collection's [3D stack](../dataset-collections.md#3d-stack) viewer, covers the
canvas when the Cells section's `View` is `3D`. It draws every cell of the
open dataset at its x, y and z (a third column of obsm `spatial`), as balls
10 µm across, coloured as the stack colours a section: by the selected genes
on the `Gene scale`, by the annotation set's classes, or by the metadata
track's values over its range, in the 2D view's metadata colours. Cells that
score, are in a shown class, or have a value of the track are solid; the
others are a faint outline. Under `Transcript count`, `Cell area` and
`Distinct` each cell takes the colour the 2D view gives it, matched by cell
ID, so it keeps its colour from one view to the other; Distinct's colours
are found on x and y, as in 2D. A cell the 2D view gives no colour, such as
one without a transcript count, is drawn grey. While the [Python console](python-panel.md) has drawn colour layers
or hidden cells, they colour the view instead: cells in a colour layer solid
in its colour, the others faint (`Other cells`), hidden cells not drawn; with
`show()` alone the shown cells are grey. Highlights ring their cells, and the
toolbar names the layers ("Python: Result, ROI picks"). Drag rotates, Shift-drag pans, and
scrolling zooms; the canvas, "3D cells canvas area", takes the
[3D view](#3d-view)'s keys and axes. The top line gives the cells and their z range ("201,789
cells, z 0 to 780 µm").

- `Depth`
  - Type: Slider ×¼–×128, in powers of 2
  - Default: About a quarter as deep as wide, at most
  - Notes: Stretches z; ×1 is the cells' true depth
- `Other cells`
  - Type: Switch
  - Default: On
  - Notes: With genes, an annotation set, a track or Python colour layers: the
    faint outline of the cells not coloured
- Gene scale
  - Type: The genes and a ramp
  - Notes: Up to the `Gene scale` percentile of the scores above 0 (p99 on
    Auto), or the typed range
- Track scale
  - Type: The track and a ramp
  - Notes: `Metadata` only: the track's lowest and highest value, as the legend
    gives them
- Class key
  - Type: List
  - Notes: An annotation set only: the shown classes that the shown sections'
    cells hold, each with its colour, name and count, as a screenshot prints
    them; a tab stop that scrolls past 160 px
- Reset (fit)
  - Type: Icon button
  - Notes: Back to the first view of all the cells
- `2D View`
  - Type: Button
  - Notes: Returns to the 2D view, which kept its place

Hovering a cell gives its z and the cell and its class or value, or its
score. While
the cells or what colours them are read, the status says so; a section whose
cells were read but whose colours could not be is drawn grey and named under
"Colours could not be read". `2D View` hands keyboard focus back to the
control that opened the view, or else to the canvas.

## 3D Selection View

`RegionTranscriptsViewer` (`src/features/region3d/RegionTranscriptsViewer.tsx`,
[plan 36](../plan/phases/36-region-transcripts-3d.md)) covers the canvas when
the Selection card's `View in 3D` is pressed on a Xenium or Atera run. It
draws the transcripts inside the selection (its box, or its lasso) at their
own z, each a dot facing the camera, with the outlines of their cells, on
black. It shows whichever selection is active: choosing another in
Annotations › Selections shows that one, and deleting the selection or
closing its card closes the view. The Selection card stays open at the top
left, so the view's settings are at the top right with the axes beside them,
and the region is fitted in the canvas right of the card. Drag rotates,
Shift-drag pans, scrolling zooms, and the canvas, "3D selection canvas
area", takes the [3D view](#3d-view)'s keys and axes; looking along z gives
the 2D view's top-down look.

What it reads, with the [Transcripts](layer-panel.md#transcripts) section's
settings:

- **Xenium**: every transcript in the selection from `transcripts.parquet`,
  which holds each one's cell and z (the Zarr has no cell), at `Min QV` and
  `Gene-only calls`; only the selected genes when the Feature filter is on
  Selected genes. A lasso is read through DuckDB's spatial extension, as
  `Export Transcripts` reads it. A run without `transcripts.parquet` (its
  manifest declares it `null`, its folder's listing leaves it out, or the
  host answers 404 or 403) has the selection read from
  `transcripts.zarr.zip` instead, with each transcript's z and QV but no
  cell, since the Zarr holds none: the view colours by gene (`Cell` and
  `Unassigned` are off), leaves the cells out of the summary, and says why.
- **Atera**: the selected genes' transcripts from `transcripts.zarr.zip`, as
  its transcript layer and export read them. With no gene selected the view
  draws the outlines only and offers `Show the top 10 genes`, enabled once
  the Selection card has counted the selection's genes: it reads the genes
  most abundant in the selection's cells (the Genes tab's `Most abundant`
  order, gene features only) the same way. Selecting genes shows those
  instead; clearing them returns to the top genes. `Read All Genes (2.58
GB)` beside it reads every gene instead (see below).
- **SpatialData**: the points in the selection from the points element read
  for the transcript layer, of the selected genes when there are any, each
  with its instance as its cell and its z when the element has one.
- **MERSCOPE**: the same from `detected_transcripts.csv`, each with its
  `cell_id` as its cell and no z, so they lie in one plane.
- Up to `Exact budget` transcripts. Over it, Xenium draws an even sample of
  the selection's transcripts, the same each time, and says of how many
  ("An even sample of 100,000 of the selection's 306,340 transcripts, the
  Exact budget: …"); the other platforms draw the first read, in file order,
  and say where the read stopped.
- The cell outlines of the selection's box and 10 µm around it, as the 2D
  view reads them, unless the selection holds more cells than Settings ›
  `Boundary limit`. The view keeps the outlines of the cells holding a
  transcript drawn or lying in the selection, and draws each as two rings,
  at the bottom and the top of the transcripts' z range, so a cell reads as
  a column.
- With `Nuclei` on, the nuclei of the same box as the 2D view reads them
  (`nucleus_boundaries.parquet` on Xenium, the nucleus polygon set of
  `cells.zarr.zip` on Atera, a SpatialData store's nucleus shapes), under
  the same `Boundary limit`. The view keeps the nuclei whose source names
  a cell in view, and draws each as its cell's outline is drawn, a column,
  narrower and in the 2D view's nucleus blue.

- `Colour by`
  - Type: Segmented: Cell, Gene
  - Default: Cell
  - Notes: Cell: each cell a colour of its own, which its neighbours do not
    share where the palette allows; unassigned transcripts grey
- `Top genes`
  - Type: Select: 5, 10, 20, 50
  - Default: 10
  - Notes: Atera only, after `Show the top 10 genes` and while no gene is
    selected: how many of the selection's most abundant genes are read
- `Read All Genes`
  - Type: Button, then progress and `Cancel`, then `Continue Reading`
  - Default: Not read
  - Notes: Atera only, while no gene is selected: reads every transcript of
    each 2,000 µm tile the selection touches and keeps those inside it. The
    label gives the bytes (a tile is 0.7–3.3 GB on the breast run); the top
    genes are read first, and the scan starts once they are drawn. `Cancel`
    keeps what was read, and `Continue Reading` reads the rest. Up to
    1,000,000 transcripts, the Exact budget's maximum
- `Depth`
  - Type: Slider ×¼–×16, powers of 2
  - Default: About a quarter as deep as wide, at most
  - Notes: Stretches z about the middle of the transcripts' z range; ×1 is their
    true depth
- `Boundaries`
  - Type: Switch
  - Default: On
  - Notes: The outline rings; not offered where the dataset has no cell outlines
- `Nuclei`
  - Type: Switch
  - Default: Off
  - Notes: The nuclei of the cells in view, read when first turned on; offered
    where the 2D view offers `Nucleus boundaries`. Hovering one names its cell
    and counts the cell's transcripts in view and those the source marks as
    over the nucleus (`overlaps_nucleus`); clicking it focuses the cell
- `Unassigned`
  - Type: Switch
  - Default: On
  - Notes: The transcripts with no cell
- `Perspective`
  - Type: Switch
  - Default: On
  - Notes: Off draws every depth at one scale (orthographic), so from above each
    outline's rings line up
- `Cells`
  - Type: List of buttons
  - Notes: In `Cell` colours: each cell by its colour, ID and transcripts in
    view, most transcripts first, up to 200 and then how many more, so a
    colour reads as a cell. Pressing one focuses its cell as clicking it in
    the view does (`aria-pressed`), and pressing it again shows every cell
- Focused cell
  - Type: Text and close button
  - Notes: "Cell aaaadhgj-1: 328 transcripts in view" while a cell is focused;
    the button or Escape shows every cell again
- Reset (fit)
  - Type: Icon button
  - Notes: Back to the first, tilted view
- `2D View`
  - Type: Button
  - Notes: Returns to the 2D view, which kept its place

In `Cell` colours each outline takes its cell's colour; the palette is the
first twenty annotation colours (tab20) without their greys, given in turn
from a place set by the cell's ID, so a region read again keeps its
colours. In `Gene` colours the transcripts take the 2D view's gene colours (Atera's
top genes take the gene palette in rank order, as selected genes take it),
genes hidden in its legend are left out, the outlines are light grey, and
the toolbar lists the genes with most transcripts, each with its colour.
The Transcripts section's point size and opacity apply as in 2D.

Clicking a transcript that has a cell, or an outline, focuses that cell: its
transcripts and outline are drawn in front and the rest faintly, and its Cell
card opens, as a click in 2D opens it (a cell the dataset's cells do not hold
opens no card). Clicking empty space, or Escape, shows every cell again;
clicking the focused cell again shows them too. Hovering a
transcript shows the 2D view's transcript tooltip (gene, cell, QV, x/y, z,
nucleus and distance where the file gives them); hovering an outline names
its cell and counts its transcripts in view (Settings › `Hover tooltips`).

The status at the bottom left says what was read ("76,378 transcripts at QV
≥ 20 in 373 cells (444 unassigned), z 12.1 to 27.4 µm."), where the budget
stopped the read, which genes a per-gene dataset read (for top genes, how
many cells were counted and their share of those cells' transcripts: "The 10
genes most abundant in the selection's 101 cells, with 3% of the transcripts
assigned to them: CCND1, TRPS1, MIF +7."), and whether the outlines are read,
over the limit, missing or failed. A screenshot draws the
view in the main view's place, with no scale bar, axes or selections.

`Read All Genes` (Atera) reads each tile's arrays in turn: `location` first,
which with `gene_offset` gives every row's position and gene, then
`quality_score`, `cell_id` and `overlaps_nucleus` where a kept row is. The
view draws the transcripts as they are placed, at every QV and as unassigned
until their QV and cells are read, and the status says how far it is
("Reading all genes, cells: 70% of 2.58 GB, 6 min 6 s.") and, once done,
"Every gene read: …". The scan's ranges bypass the byte-range cache; the
selection's rows are kept instead, for the last three selections scanned, so
the view opened again on one shows them at once. Each time the scan stops,
done or not, what it read is also kept in this browser
(`cellgeni-transcript-scans`), so after a reload the same selection shows a
finished scan at once, and one stopped part-way offers `Continue Reading`
for the rest. Closing the view cancels the scan, keeping what it read.

## Legend

`ViewerLegend` (`src/components/ViewerLegend.tsx`) sits at the bottom left
and explains what the canvas shows. The loading indicator and viewport
messages lie over its foot rather than lift it, so it stays put as loads come
and go. The `Legend`
header collapses it, and Settings › `Show legend` hides it. It has a section
for each of these, scales first and category lists last:

- `Python`, first, while the [Python console](python-panel.md) has drawn
  layers: each layer by name with a swatch, a ring for a highlight or a ramp
  with its range, its cell count and a `Clear` button; "Shown: n of m" with a
  button that shows every cell again; and whether other cells are faded or
  hidden.
- `Cell color` Gene expression: the genes (up to three names, then "+n"),
  "Expression per cell" or "{Sum|Mean|Mean z-score} of n genes per cell" (with
  "from /raw/X", the chosen matrix, where the table has several), and the gene
  scale from 0 to its maximum, which ends with "+" ("181+") where higher scores
  get the top colour, on screen and in a screenshot. Visium says spot, and
  Visium HD bin. A z-score adds the cells it compares with: ", relative to all
  cells" or ", relative to cells in view" (see `Expression detail`). Cells whose
  value is NaN or infinite add "; n non-finite values skipped".
- `Cell color` Annotations: the set name and the first 12 labels, largest first
  and then by name, as Cells › Clusters lists them (a panel's legend too), each
  with a visibility checkbox, swatch and cell count (a name cut at the legend's
  260 px shows in full on hover, as its row's title, and while its row has
  focus), then "+n more in Cells › Clusters", a link that opens the layer panel
  and Cells and scrolls to the Clusters heading, focusing it. The checkboxes and
  counts are the same as those in Cells › Clusters: Visium spots hidden off the
  tissue are left out. Alt-click (Option-click), Shift-click or Enter on a
  class's checkbox, here or in Cells › Clusters, shows only that class, or every
  class again when it is the only one shown. A hidden class's name turns grey
  and its swatch dims. Cells of hidden classes, and cells in no class, fade to a
  faint grey (fill and outline at 15% of the usual opacity), so the tissue still
  shows but the shown classes stand out.
- `Cell color` Metadata: the track name and its range. Cells whose value is
  NaN (a missing value in AnnData) or infinite are drawn as cells without a
  value, and the legend adds "n non-finite values skipped".
- `Cell color` Cell area: µm² on a square-root scale.
- `Cell color` Distinct: nothing; its colours only tell neighbours apart.
- Transcripts drawn as density: what the squares count ("SNAP25 transcripts per
  40 µm bin") with the density scale; points coloured by quality: QV 0 to
  40+; or points coloured by Feature, or gene markers: "Transcripts", each
  gene with an eye, its swatch and its points (or transcripts in the squares)
  in view (15.4-C), as in the Transcripts section's gene list; coloured by
  Gene set, "Transcripts by gene set", a row per saved set.
- Imported GeoJSON shapes: "GeoJSON shapes", a row per name and colour with its
  swatch and number of shapes; its checkbox shows or hides those shapes, as
  their eyes in the Annotations section do. The shapes themselves are not picked
  on the canvas: they would lie over the cells under them.

Transcript count, the default, has no legend, unless no cell has a count above
0, as in an AnnData table: then the legend says "This file has no transcript
counts. Choose a gene or an annotation set in Cells." and picks nothing itself;
a screenshot leaves the line out. Hidden cells drop their legend.

Dragging the header moves the legend anywhere in the view
(`useLegendMove.ts`, `viewerLegendPlacement.ts`); a click without a drag still
collapses it. The grip at the header's right (`Move the legend`) moves it
20 px per arrow key and reads out where it is ("88 px from the top, 128 px
from the right"). A moved legend keeps to the corner nearer its centre as the
window resizes or the legend opens and closes, and stays 12 px inside the
view, its list scrolling where the view is short. Dropping it in the
bottom-left corner, Home on the grip or a double-click on it puts it back
in that corner. The place lasts while the legend is hidden or
has nothing to show, and across datasets, but not a reload. Cards and toasts
stop treating the bottom-left corner as taken while it is moved. Under 860 px
it stays in the corner, without the grip, and goes back to its place on a
wider screen.

## Navigation

Mouse: drag to pan, scroll or pinch to zoom, double-click to zoom in. Zoom is
clamped to −10…10; the fitted view is clamped to −10…4. The bottom right of the
canvas has `Zoom out (−)`, `Zoom in (+)` (a whole zoom level each) and `Fit to
view (F)`, above the scale bar. A map control (these, the minimap, the legend)
that takes keyboard focus under a window, card or drawer is drawn over it until
focus leaves.

The fitted view fills the canvas as measured, less 24 px on each side
(`fitExtentViewState`, `src/rendering/overviewViewState.ts`); before the canvas
is measured it assumes 720 px, and the first measurement fits again. A shared
link's `view` wins over the fit. Level of detail still measures zoom from the
720 px fit, so cells draw the same at a given scale.

Keyboard (`src/components/viewerNavigation.ts`; focus the spatial view first,
except for `F`). The skip link, the page's first Tab stop, focuses the view
without changing the address (`src/features/app-shell/spatialViewFocus.ts`);
with the start screen or a 3D view over it, it focuses the region's heading
instead, so the next Tab enters what covers it. While focused it is drawn over
the top bar and every other layer. The focused view's 3 px ring is drawn over
its image and cells, as a panel's is. The scale bar is an image named "Scale bar
50 µm". The top bar is the page's banner landmark and everything under it
(canvas, windows, Layers panel) its main landmark.

| Key                | Action                                          |
| ------------------ | ----------------------------------------------- |
| Arrow keys         | Pan 64 screen px the way the arrow points       |
| Shift + arrow keys | Pan 256 screen px                               |
| `+` or `=`         | Zoom in one level, as the button does           |
| `-` or `_`         | Zoom out one level                              |
| `F`                | Fit the data to the view, from anywhere         |
| `Home`             | Return to the first view (the link's, or a fit) |
| `Enter`            | Open what is at the centre; see below           |
| `Shift`+`Enter`    | Open the transcript at the centre               |
| `Esc`              | Clear the selected cell                         |

The pan is the same 64 px at every zoom. With Ctrl, Cmd or Alt held, these
keys are left to the browser, for page zoom and back and forward.

While the spatial view has keyboard focus, a 48 px ring marks its centre.
`Enter` opens the Visium HD bin at the centre, or else the cell or spot nearest
it within 24 screen px (or inside its drawn size), as a click would
(`src/components/viewerKeyboardPick.ts`, 15.5-D). With Box selection on, `Enter`
selects the whole view instead, so a selection can be framed with the arrow keys
and `+`/`-` and made without a pointer. Lasso stays pointer-only. With nothing
at the centre, the page's status line says "Nothing at the centre of the view.
Pan with the arrow keys, or zoom out with minus." `Shift`+`Enter` pins the
transcript point nearest the centre within 6 screen px, or else the density
square or gene marker drawn over it, in the Transcript card, as a click on it
does; with none, the status line says "No transcript at the centre of the view."

## Lost Graphics

The browser can take the view's WebGL context away: a GPU reset, sleep, or
more than 16 live contexts on the page. The cells, bins and transcripts are
then drawn again on a new canvas, in place, and a notice says so ("Drawing was
interrupted (the GPU was reset, or too many tabs are using it), so the view
was drawn again.", with `Dismiss`). After three losses the view stops drawing
itself again, as something keeps taking the context, and the notice says to
reload the page (`src/components/useDeckDeviceLoss.ts`). The image is drawn on
its own canvas and is not affected.

## Picking

Click (`ViewerCore.tsx`, `src/components/viewerPicking.ts`):

- Transcript point or density bin: pins it in the Transcript card.
- Visium HD bin: selects the bin (zoomed-out aggregate bins are not pickable).
- Cell point or boundary: selects the cell.
- Embedding point: selects the cell or bin and recentres the view.
- `Enter` on the focused view: the bin or cell at its centre, and
  `Shift`+`Enter` the transcript there (see [Navigation](#navigation)).

A press counts as a click however long it is held, as long as the pointer
stays within 9 px. deck.gl's 250 ms click limit is lifted, because it
included the pick on pointerdown, which software WebGL can take that long
to run.

## Hover Tooltips

`src/components/viewerHoverTooltips.tsx`. Suppressed while the cursor lens is
on or when `Hover tooltips` is off (except transcripts). The setting also
covers the cells of the sections shown beside the main view and of the 3D
views.

A tooltip sits 10 px below and right of the pointer, and flips to its left or
above it where the view's right or bottom edge would cut it off
(`PointerTooltip`, `src/components/overlayPlacement.ts`); in a panel too small
for it either way, it keeps as far inside as it goes. Escape hides it until the
pointer reaches another cell, bin, outline or transcript, or leaves and comes
back (WCAG 1.4.13; `hoverCardsKey` in `src/components/viewerHoverModel.ts`).
That Escape does nothing else, such as leaving the active tool. The 3D views
(the volume, the section stack and its 3D cells, and a selection's
transcripts) hide their tooltips on Escape in the same way, until the pointer
reaches another item (`useEscapeHiddenTip`, `src/components/ui/useEscapeHidesTip.ts`).

With the setting off and no transcripts drawn, ViewerCore gives deck.gl
`onHover={null}` rather than leaving the prop out: deck.gl merges props, so a
handler left out would stay, still showing the tooltips.

Positions, lengths and areas are in the scale bar's unit: µm and µm², or
"units" and "units²" for a SpatialData dataset whose units are unknown and
for an H5AD table drawn by a UMAP, t-SNE or PCA (`useCoordinateEmbedding`).

- Visium HD bin: Barcode, bin, array row/col, image px, tissue, expression
- Cell point: ID, source, count, X/Y µm, transcripts, area, expression, genes,
  annotations
- Cell boundary: ID, segmentation, annotation(s), X/Y, transcripts, area,
  vertices, expression, genes
- Nucleus: ID, place among its cell's nuclei in view (`1 of 2`), cell, vertices,
  area
- Transcript point: Feature, ID, FOV (when present), cell, QV, X/Y µm, Z,
  nucleus overlap, distance
- Density bin: Feature or "Transcript density bin", count, total, level, X/Y,
  hidden

## Distance Measurement

With the Measure tool on, drag in the view, or click at each end: after the
first click the line follows the pointer until the second. With the keyboard,
`Enter` on the focused view places an end at the crosshair; pan with the arrow
keys, and the line follows the centre until the next `Enter` places the other
end. A finished line's length is said in the page's status line ("Measured 184
µm."). Lines shorter than 3 screen px are ignored; a second click or `Enter`
that close to the first end leaves it placed. The line has a dark line under it,
as a selection's outline does, so it keeps 3:1 against it over H&E, bright
fluorescence and white: 85 % black (`--overlay-casing`), with no light halo on
the line to lighten it. The label shows µm or px; pixel values use the image
µm/px. It sits over the line's midpoint, moved along to stay inside the view
near its left or right edge. A screenshot draws the finished line as the view
does ([Screenshot](top-bar.md#screenshot) › `Measurement`); the link does not
keep it.

## ROI Drawing

Box: drag a rectangle, or press `Enter` on the focused view to select all of
it. Lasso: drag freehand (points at least 4 screen px
apart, at least 3 points); when it is finished, points within 1 screen px of
the path are left out, which keeps a share link's `roi=` short. ROIs smaller than 1 µm × 1 µm are ignored. Each
ROI drawn on cells, spots or bins is added to Annotations › Selections as
"ROI n" and shown in the Selection card. A box has a dark line inside its
coloured edge and a light one outside it; a lasso, and the dashed outline of
each saved selection, a dark line on both sides of its stroke and a light
one outside that, so outlines keep 3:1 over bright and dark images.

With Pan on, the selection in the Selection card has handles (15.4-F): a round
grip at the middle of its bounds moves it, and on a box a square at each corner,
and at the middle of each side 48 px or longer, moves those edges. A lasso moves
whole. The outline follows the pointer, and on release the selection keeps its
name and colour and its queries run again, with [Undo](#undo); Esc during the
drag puts it back. A box edge dragged past the opposite one turns the box over.
Elsewhere the map pans and picks as before. The handles are not shown while
another tool is on. With the keyboard, the grip and the box's top left and
bottom right squares are buttons ("Move the selection", "Resize the selection
from its top left corner", "… bottom right corner"), drawn over the view rather
than inside its image: each arrow key moves one 8 screen px (40 with Shift) and
hands on the new outline, as a release does, with [Undo](#undo); the other
squares are for the pointer only. Each handle takes a 24 px press around its
mark.

## Minimap

The minimap (Phase 15.4-D, `src/components/ViewerMinimap.tsx`) shows the whole
dataset at the bottom right, above the zoom buttons: up to 168 px on its longer
side, in the shape of the dataset's extent. The view is a box in the accent
colour (at least 6 px, so it stays visible when zoomed in), with a dark line
inside and a light one outside for bright and dark images. A click centres the
view there, keeping the zoom, and dragging moves it along. It is a picture to
assistive technology, "Overview of the whole dataset; the box is the view. The
arrow keys on the view move it.", as the view's keys do what the box does.

- With an image, it draws the image's enabled channels at the coarsest
  pyramid level with its own small tile cache (24 tiles, 2 requests at a
  time), through `MorphologyCanvas`; an RGB SVS slide draws its thumbnail
  instead (the loader's `overview`); Visium uses its tissue image.
- Without one, or with every channel off, up to 6,000 cells (or Visium HD
  bins) are dots.
- It sits beside the deck.gl canvas, so showing it does not redraw the map.
  It is hidden under 860 px and with Settings › `Show minimap` off.

## Axes

With Settings › `Show axes` on (Phase 15.4-E, `src/components/ViewerAxes.tsx`),
rulers run along the top and left edges of the canvas with the data
coordinates: x along the top, y (increasing downwards, as in the data) down
the left, read bottom to top. Ticks are at 1, 2 or 5 × 10ⁿ, at least 80 px
apart, in the scale bar's unit (µm, px with `Mouse coordinates` px, or
"units"), which closes the top ruler. They are hidden from screen readers;
the coordinate readout says the same.

## Readouts And Messages

- Bottom centre: mouse X/Y in µm or px, and `Zoom N.NN` with debug info on.
  It centres in the room right of the bottom-left stack, as toasts do; where
  that room is too narrow it rises above the stack and the minimap, and under
  860 px it sits above the stack, which there leaves 110 px at the right for
  the zoom buttons and scale bar.
- Bottom right: the [minimap](#minimap), zoom buttons, then the scale bar
  (1/2/5 steps) in the `Mouse coordinates` unit. Settings can hide each; what
  is left moves down, so hiding one leaves no gap.
- Bottom left: the legend, the loading indicator (current task plus up to 3
  more) and viewport messages ("Loading overview cells…", "Reading OME-TIFF
  image…", errors). The indicator and messages sit above the legend, which keeps
  its place at the foot as they come and go; neither covers the other.
- Tasks that can be stopped have `Cancel` in the loading indicator (Phase
  15.3-D), named after the task ("Cancel querying ROI genes"), 24 px tall. They are never
  folded into "+n more". Cancelling stops the requests and returns that part
  to how it was before; it is not an error, and the activity log says
  "Cancelled …".

  | Task                                      | After Cancel                                                                |
  | ----------------------------------------- | --------------------------------------------------------------------------- |
  | Loading dataset                           | Replacing a dataset: the open one stays. With nothing open: no dataset      |
  | Diagnosing dataset                        | No report                                                                   |
  | Loading transcripts                       | What showed before: the earlier points or squares, or `Load exact viewport` |
  | Scanning magic lens                       | No result; the lens stays on and scans again when it moves                  |
  | Loading embeddings                        | `Load Embeddings` again                                                     |
  | Loading cell details, cell z distribution | The Cell card's sections read "Waiting" until another cell is selected      |
  | Querying ROI cells                        | The card closes; the selection stays in Annotations › Selections            |
  | Querying ROI genes                        | The ROI and its cells stay, without top genes                               |

  A cancelled transcript read, Magic Lens scan or cell load does not start
  again for the same view, cursor position or cell.

- The first task's row keeps its label whole, up to 70% of the row, and its file
  name takes the room left, cut first; time and `Cancel` stay at the right.
- Exact transcript points from `transcripts.zarr.zip` show a percentage: the
  share of the view's tiles read. Other tasks do not know how far they have got
  and show none. Screen readers hear a task's percentage only at each quarter
  (0%, 25%, 50%, 75%), not at every step.
- `Loading dataset` shows the load's step on a line under it: "Detecting the
  format" (with a reader chosen, "Checking the Xenium files"), then "Opening
  Xenium dataset" ("Opening the image" for an image), then the reader's
  steps, which the activity log lists too:
  - Xenium: "Checking cells.parquet" (whether its host answers range
    requests), then "Reading cells.parquet: 45% of 1,414,155 cells", the
    share of the cells decoded so far.
  - Visium HD: "Reading the 16 µm bins (tissue_positions.parquet)", then
    "Reading the 16 µm bins: 45% of 175,561"; the 2 µm tier "Reading the
    2 µm bins (barcodes.tsv.gz)". A tier placed from another tier's grid
    reads that one at the same time, so the line can switch between them
    (the reference run's 16 µm tier reads the 8 µm one, "… of 702,244").
  - AnnData-based readers: their own steps, such as "Opening AnnData Zarr
    store …".

  The percentages change at most twice a second and are one line in the
  log. Beside the task's name, the time the load has taken, from the first
  second ("12 s", "2 min 5 s"). Screen readers are not read the time.

- Under the tasks, while any shows: a host a read has waited on for 10 s
  with no bytes from it, "Waiting for {host} · no data for 14 s" (the
  seconds are not read out), or else, for 10 s, the last retry, "Trying
  {host} again (attempt 2 of 3): HTTP 503". Only hosts this tab has asked
  are named.
- With the viewport messages, once a Zarr chunk was refused (HTTP 403) on a
  host that refuses files it does not have and so was read as its array's
  fill value: "Some Zarr chunks were refused (HTTP 403) and were read as
  their arrays' fill value, since this host also refuses files it does not
  have. Data access notes under ⓘ list them.", with `Dismiss`. It stays dismissed until
  another dataset opens. Chunks the host answers 404 for are only listed in
  [Data access notes](info-drawer.md#diagnostics), since Zarr writers leave
  out chunks that hold only the fill value (`src/zarr/zarrMissingChunks.ts`).
- Bottom, above the readout: toasts (`.viewer-toasts`): a failed load while
  another dataset stays open, and [Undo](#undo). Wider than 860 px they centre
  between the legend and loading list and the minimap, so they cover neither
  (`ShellLayout` measures both). Under 860 px there is no room beside them, so
  they rise above the legend and the zoom buttons over the scale bar. A failed
  load's toast stays until it is dismissed, as an error should.
- Before any dataset: the [start screen](start-screen.md).

## Undo

After a removal, a toast at the bottom of the canvas says what was removed,
such as "Removed kmeans 3: Cluster 1", with `Undo` and `Dismiss`
(`UndoToast`, `src/features/app-shell/useUndoToast.ts`, 15.3-C). It goes after
8 s, but not while the pointer or focus is on it; Ctrl+Z or Cmd+Z also undoes,
from anywhere but a text field. The toast shows the shortcut (Cmd+Z on Apple
devices), so a screen reader announces it with the removal, as focus stays
where the removal was. After `Undo` the same toast says what came back ("Put
back kmeans 3: Cluster 1"; "Undone: …" for a move or resize) for 8 s, so the
undo is read too. A newer removal or another dataset replaces it.

- A selection (`Delete`): Puts it back in its place; if it was in the card and
  no other selection is, shows it there again, rerunning its queries
- A selection moved, resized or redrawn: Puts its outline back, unless it has
  changed again since, and reruns it if it is in the card
- A class (`Remove {set}: {label}`): Puts the class back with its colour,
  visibility and the colour mode
- `Clear conditions` in Cell Query: Puts the conditions back
- A metadata track: Puts the track back
- `Clear Annotations`: Puts back every class and track, and the colour mode
- A GeoJSON shape, or `Clear GeoJSON`: Puts the shapes back
- A saved gene set (`Remove {set}`): Puts the set back in its place

Undo puts back what the removal took only while nothing it covers has changed
since (`useUndoableRemovals`): after, say, loading another annotation set, it
does nothing rather than undo that work, and the toast says so ("Not undone:
the annotations have changed since. …") with only `Dismiss`. Values read for a
metadata track when it is first shown do not count as a change, so removing
the shown track can be undone after the next one's values arrive. A deleted
selection always goes back in the list, since nothing drawn later is lost.
