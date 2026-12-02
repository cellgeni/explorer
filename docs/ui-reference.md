# UI Reference

Every UI component and user-facing control, with the source file that renders
it and the platforms that show it. For task-oriented instructions see the
[User guide](./user-guide.md); for how data reaches the UI see
[Architecture](./architecture.md).

Platform names used below: **Xenium**, **Atera**, **Visium**, **Visium HD**,
**H5AD**, **SpatialData**, **Image** (image-only sources).

## Layout

The layout follows 10x Explorer
([plan 15, D1](plan/phases/15-interface-redesign.md#product-decisions)): a top
bar, the canvas, and the layer panel docked on the right.

```text
<main class="app-shell">                       src/App.tsx
├── Skip link "Skip To Spatial View"
└── ShellLayout                                src/features/shell/ShellLayout.tsx
    ├── TopBar (48 px)                         src/features/shell/TopBar.tsx
    └── .shell-body
        ├── .shell-main
        │   ├── .shell-canvas
        │   │   ├── section.viewer-region → .viewer-tiles
        │   │   │   ├── LinkedSections, sections side by side   src/features/collection/LinkedSections.tsx
        │   │   │   └── .viewer-main-tile → ViewerCore   src/components/ViewerCore.tsx
        │   │   │   ├── MorphologyCanvas (image tiles)   src/components/MorphologyCanvas.tsx
        │   │   │   ├── deck.gl canvas (cells, bins, boundaries, transcripts, ROI, shapes)
        │   │   │   ├── ROI drawing, measurement and Magic Lens overlays, hover tooltip
        │   │   │   ├── Bottom left: legend, loading indicator, viewport messages
        │   │   │   ├── Bottom centre: mouse coordinates
        │   │   │   ├── Bottom right: minimap; Zoom out, Zoom in, Fit to view; scale bar
        │   │   │   ├── Top and left edges: axes, when on in Settings
        │   │   │   └── StartScreen, before a dataset opens   src/features/start/StartScreen.tsx
        │   │   ├── InfoDrawer (ⓘ, 380 px, left)   src/features/shell/InfoDrawer.tsx
        │   │   ├── CardStack (360 px, top left)    src/features/cards/CardStack.tsx
        │   │   └── EmbeddingWindow (top right)     src/features/shell/EmbeddingWindow.tsx
        │   └── CollectionBar, with a collection open   src/features/collection/CollectionBar.tsx
        └── LayerPanel (360 px, right)         src/features/shell/LayerPanel.tsx
```

The panel's sections and the cards are made of blocks from
`src/features/sections/` and `src/features/cards/`, each taking a model built
in `App.tsx` (see [architecture.md](architecture.md#section-models)).

A pressed control (a tool, a Segmented option, a toggle) keeps its pressed
look under the pointer. A disabled field, button or Import File is dimmed and
does not change under the pointer.

`src/main.tsx` wraps `App` in `AppErrorBoundary`
(`src/components/AppErrorBoundary.tsx`), which shows "Application error" with a
`Retry` button if rendering throws.

The browser tab reads "{dataset} · Spatial Omics Explorer" once a dataset has
loaded. The name is the manifest's `name`, or else the last part of the URL
that is not `outs`, `explorer.json` or `experiment.xenium`, or the host for a
dataset served from its root (`127.0.0.1:8080`). The favicon is
`public/favicon.svg`.

With forced colours on (Windows High Contrast; `src/styles/forced-colors.css`),
the user's system colours replace the theme. Class swatches, size bars and
colour scales keep their own colours, as the canvas still draws them. Pressed,
on, selected and current controls (tools, panel toggles, Segmented options,
switches, the Tools menu, the collection bar's open dataset and toggles, the
selected structure tree and Cell Query rows) are drawn in Highlight and
HighlightText, and the selected card tab is underlined in Highlight. Bars that
show an amount are drawn in CanvasText, and the layer panel's selects keep the
system arrow.

## Start Screen

Until a dataset opens, the canvas shows the start screen
(`src/features/start/StartScreen.tsx`, 15.3-A), "Open a dataset":

- The `Dataset or image URL` field, `Morphology image` and `Load Dataset`,
  with `Browse Store` beside it for a Zarr store or zip address, or
  `Browse File` for a Parquet or HDF5 file. The field starts
  empty. The boundary limit is in Settings.
- "What can I open?", a link to [Loading data](user-guide.md#loading-data)
  in the user guide.
- **Recent**: the last eight datasets opened in this browser, newest first,
  each with its name, platform and address, and a × button (`Remove {name}
from recent datasets`), which moves focus to the next entry's ×, or to the
  address field once the list is empty. Kept in `localStorage`
  (`explorer.recentDatasets`); without storage the list lasts until the
  page closes. An address that
  carries a signature or token (S3 or Google Cloud presigned, CloudFront or
  Azure SAS signatures, `token=`) is kept without its query string and listed
  without a link, marked "signed address not kept": open it again from its
  full address. This holds for addresses on the viewer's own site
  (`/data/run.h5ad?token=…`) too. Opening a listed dataset again by a signed
  address keeps its entry openable. A list saved before signatures were left
  out is cleaned the same way when the app first runs. The list follows other
  tabs when it changes here: × on an entry another tab removed takes it off.
- **Examples**: a card per entry of `examples/index.json` with name,
  platform, description, and source and licence (the source links to the
  repository). A collection's card says `Collection of {n} datasets` in place
  of the platform, and its name is a `collection=` link: a plain click opens
  the collection in place, and a middle or modified click opens the link in a
  new tab. The index is read when the start screen or the dataset menu
  first opens, from `EXAMPLES_INDEX_URL`
  (`src/features/start/examplesIndex.ts`): GitHub's raw `main` unless the
  build sets `VITE_EXAMPLES_INDEX_URL`. The request gives up after 5 s, and
  the result is kept in `sessionStorage` for the session. Entries without an
  id, a name or an http(s) manifest or collection URL are skipped, and all
  text is shown as text.
- If the index cannot be read: "Examples couldn't be loaded from GitHub."
  with `Retry`, and the Xenium demo dataset as a card. `Retry` moves focus to
  "Loading examples…", and then to the first example, or to `Retry` if the
  index still cannot be read. An empty index also shows the demo.

Each example and recent dataset is a link to `?dataset=<url>` on this
deployment, never the index's `viewerUrl`; a recent dataset opened with a
[chosen reader](#open-another-dataset) adds `&reader=` and opens with it
again. A plain click opens it in place,
as `Load Dataset` would; a middle or modified click opens a new tab. A link
that names a dataset skips the start screen. If a load fails with no other
dataset open, the start screen comes back with the error above the form
(`role="alert"`).

## Collection Bar

A link with `collection=` opens a [dataset collection](./dataset-collections.md)
and shows `CollectionBar` (`src/features/collection/CollectionBar.tsx`) under
the canvas, a `nav` named "Collection":

- On the left, "Collection" with two icon buttons, then the collection's
  `name` (or its file name) and the number of datasets. With genes
  selected, the gene (or "N genes") and the previews' scale: `0 – p99`
  (each its own percentile), or the range typed in Gene scale, which they
  share. With cells coloured by an annotation
  set, the set's name and "N hidden"; by a metadata track, the track's name
  and the range every preview shares (`7 – 1,964`). Under 860 px only
  "Collection" and its buttons stay.
- A button per dataset, in groups labelled with their `group`, in one row
  that scrolls sideways. Each shows a 112 × 64 px preview, the dataset's
  label and its own top (`top 32`, with the highest score in its title),
  or its highest score (`max 92`) on a shared scale, or with hidden classes the cells
  of the shown ones (`1,204 cells`); the button's name is the label.
  The open dataset is highlighted (`aria-current`) and the one loading has
  a dashed border (`aria-busy`). Choosing another opens it, keeping the
  selected genes, the `Cell color` mode, `Combine genes`, the loaded
  annotation set with its hidden classes, class colours and whether it is
  hidden, and the metadata column.
- A preview draws every cell in grey and the cells scoring above zero in the
  `Gene scale`, the highest score per pixel, when `Cell color` is gene
  expression. Each preview runs from 0 to its own percentile of its drawn
  pixels' scores above 0 (the 99th, or the one a link or manifest sets),
  or all share the Gene scale's range when its top is a score. When it is annotations, the cells of each class in its
  colour, and cells of hidden classes a faint grey. A line runs along its foot while it is read. Instead of a
  preview: "Loading…", "No cells to preview" (images, Visium HD), "{size}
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
- `Expand` (arrows out, `aria-expanded`), next to "Collection", lays the
  previews out as a grid over the canvas, with the heading and buttons
  along the top; the layer panel stays beside it. Each group is a box with
  its name, boxes sit side by side where they fit, and the grid scrolls
  down. Previews there are 16:10 and 150 px wide, or as `Size` sets
  them, drawn at their size.
  Choosing a dataset, `Collapse` (arrows in) or Escape returns to the bar.
  Disabled with previews off. Its tooltip says what it does. The link
  keeps it as `collectionView=grid`.
- `Size` (a slider labelled "Preview size", before the ×), only in the
  grid, sets the previews' width from 100 to 600 px in 10 px steps; none
  is wider than the grid. While it is dragged the previews stretch, and
  each is drawn again at its new size once it stops for 150 ms. The size
  is kept when the grid closes and opens again, and the link keeps it as
  `collectionPreviewSize=` when it is not 150.
- `Previews` (picture icon, `aria-pressed`, pressed by default) turns the
  previews off, leaving the labels, and back on in the row. Its tooltip
  says what it does. The link keeps it as `collectionView=names`.
- `Order by mean expression` (bars of falling length, `aria-pressed`,
  unpressed by default), next to `Previews`, only while `Cell color` is gene
  expression and previews are on. Pressed, each group lists its datasets by
  the mean of the selected genes per cell over every cell of the section,
  highest first; the groups and their headings stay. A dataset not read yet,
  with no preview, or whose read gives no mean (no cell count, or fewer cells
  than the section lists) comes last in the collection's order, and each
  dataset moves into place as its read lands. A dataset's title adds its mean
  (`mean of Aqp4 per cell 2.25`), or says it has none; the `top` or `max`
  under its preview is unchanged. Several genes are summed per cell, whatever
  `Combine genes` says. Its tooltip says what it does. The link keeps it as
  `collectionOrder=expression`.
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
- `Close Collection` (×) removes the bar, `collection=`,
  `collectionView=`, `collectionOrder=`, `collectionPreviewSize=`,
  `compare=`, `compareLink=`, `compareImage=`, `compareChannels=`,
  `compareBoundaries=`, `compareNuclei=`, `compareTranscripts=`,
  `comparePlane=`, `compareGroups=`, `sectionView=`, `sectionCamera=`, `sectionDepth=` and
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
view loads a dataset or the open dataset's genes load for its colours. A read
stops when its preview leaves the view (unless it is beside the main view or
read with the rest) and when the store stops. `openPreviewSource`
(`collectionPreviewData.ts`) reads positions, scores and classes with the
main view's loaders, and `rasterizePreview` (`collectionPreviewRaster.ts`) draws them.

### Sections Side by Side

With sections shown beside the open dataset, `.viewer-tiles` splits the canvas
into one tile per viewer: two in a row, three in a row, or 2 by 2, stacked
under 860 px. The main view keeps its overlays (legend, minimap, zoom
buttons, scale bar) in its own tile, with its dataset's name in a pill at the
top centre and, when it has an image, `Show the image of {name} in the main
view` (picture, `aria-pressed`): the Layers drawer's Image eye, at hand
beside the panels' own image toggles. Each panel (`LinkedSections`, a `region` named after the section; a panel of
the open dataset itself, from the Image section's `Show beside`, is named
"{label}, beside", then "{label}, beside 2", and has no `Open`)
has a pill at its top centre with the name, its top or highest score (or
the name of an annotation set of its own),
`Show the image of {label}` (picture, `aria-pressed`; not on a section
without cells, which shows its image at once), `Channels of {label}` (three
sliders, once the image is read: a popover named `Image of {label}`, centred
under the pill and kept inside the panel, with `Cells`, the image's
`{label} Z plane`, `Time point` and `Position` controls where it has them,
and the Image section's channel controls), `Colour the cells of {label}`
(three cells; not on a section without cells, or while the open dataset has
no annotation sets: a popover named `Cell colours of {label}`, placed as the
image's, with `Colour cells by`: `As the main view`, then the open dataset's
annotation sets, those naming cells under `More columns`), `Show the cell boundaries of
{label}` (two outlines, `aria-pressed`; not on a section without cells; its
tooltip says why none are drawn: the section has none, or they could not be
read), `More layers of {label}` (a cell and its nucleus; not on a section
without cells: a popover named `Layers of {label}`, placed as the image's,
with `Nucleus boundaries` and `Transcripts`), `Tools of {label}` (the
panel's tool's icon, accented while it is not Pan: a popover named `Tools
of {label}: {tool}`, placed as the image's, with a `Tool in {label}` group
of the top bar's narrow tool menu items, `Pan`, `Box selection`, `Lasso
selection`, `Measure` and `Magic Lens`, the active one pressed and one that
cannot be used disabled with its reason: "Not offered here", "Show the
cells of {label} to select them", or the main view's Magic Lens reason, as
"Unavailable for H5AD"), `Link {label} to the main view` (a chain,
`aria-pressed`; a broken chain unlinked), `Reset the offset of {label}` (target; disabled with no offset)
while linked or `Fit {label}` while unlinked, `Open` and `Close {label}` (×). Instead of cells: "Loading…", the reason it has no
preview, or "Could not be read"; over its cells, "Genes: {size} MiB to read,
read when opened" for a large `.h5ad`, and "Some of the image could not be
read" (the error as its tooltip) when a tile of its image failed. With its boundaries on, a box at the
panel's foot (`.linked-section-note`) says "Zoom in for cell boundaries:
{n} cells in view, over the Boundary limit of {limit}" (zoomed out; a pan
over the limit keeps the outlines drawn and shows none), "{label} has no
cell boundaries" or "The cell boundaries could not be read", and likewise
for nucleus boundaries; "Magic Lens: {error}"; with transcripts on, "Select
genes to show their transcripts", "No transcripts: {reason}", "Zoom in for
transcripts: more than {n} in view" (or "… more than {n} cells in view"
where the tiles' counts are not known), "Transcripts stop at {n} points;
zoom in for the rest" or "The transcripts could not be read"; "That plane
of the image could not be opened"; and, for a panel's own annotation set,
"No {set} in {label}" or "{set} could not be read". Several are joined by
" · ". Hovering a
cell or its outline shows a small label with its ID and class, or the gene
and score. Closing a panel, or opening its section,
hands keyboard focus back to the control that showed it, or else to the
canvas.

A panel's tools act on it alone (`panelTools.ts`), and its tool starts at
Pan. Box and Lasso selection draw as the main view's (`PanelToolLayer.tsx`),
then return to Pan, the selection outlined in the panel; Measure draws as
the main view's Measure; the Magic Lens's circle and summary follow the
pointer over the panel, in place of its tooltips, at the main view's
`Radius`. With Pan, a click on a cell marks it with the main view's ring
and shows its card; a click beside the cells clears it. The card
(`PanelToolCard.tsx`, `.linked-section-cards`, at the panel's top left
under its header, at most 320 px wide and scrolling where the panel is
short) is the selection's or the cell's, whichever was picked last:
`Selection in {label}`, with "{n} cells · {area} µm²" and the Selection
card's Genes tab (`Clear the selection in {label}`), or `Cell in {label}`,
with the main view's cell card for the section's platform, without its
z-axis histogram (`Clear the selected cell in {label}`). Escape in the
panel leaves its tool for Pan, else clears its cell. Each reads the
section's dataset, opened as its preview opens it (`previewDatasetOptions`),
by the main view's own reads (`platformRoiLoaders.ts`), with genes from the
matrix the main view colours by; a section a transform moves has what is
drawn over it taken back into its own coordinates first.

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

## Top Bar

| Item           | What it does                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Explorer`     | The app name                                                                                                                                                                                                   |
| Dataset name ▾ | The loaded dataset's name (manifest name or folder), or "Open a dataset". Opens a menu with the [open-dataset form](#open-another-dataset), Recent and Examples ([start screen](#start-screen))                |
| Summary        | Platform and counts, e.g. "Xenium · 1.41 M cells · 5,001 genes"; "Opening {name}…" while one loads. A `status` region                                                                                          |
| `Dataset info` | ⓘ: opens the [info drawer](#info-drawer). A badge counts load issues, and the name says so: "Dataset info (2 issues)"                                                                                          |
| Tools          | Pan `P`, Box selection `R`, Lasso selection `L`, Measure `M`, Magic Lens `O`; the active one is pressed. A tool that cannot be used says why                                                                   |
| Measure ▾      | While measuring: `Measure unit` (µm or px, starting at the mouse coordinate unit) and `Clear Measurement`                                                                                                      |
| Magic Lens ▾   | `Radius` (10–500 µm, step 10; 80 µm; over a UMAP, t-SNE or PCA, thousandths of its longer side, in units) and `Summarise View`, which scans the whole view into the Magic Lens card                            |
| Panels         | `Embedding`, `Plots`, `Query` and `Python` open and close the [Embedding](#embedding-panel), [Plots](#plots-panel), [Cell Query](#cell-query-panel) and [Python](#python-panel) panels; an open one is pressed |
| `Screenshot`   | A camera: saves the spatial view as a PNG at 1×, 2×, 4× or 8× its size; see [Screenshot](#screenshot)                                                                                                          |
| `Share`        | Copies the link (the address, which holds the view) and says "Link copied"                                                                                                                                     |
| `Help`         | `?` opens and closes it. Lists the keyboard shortcuts, from `SHORTCUTS` (`src/features/shell/shortcuts.ts`), the table the key handlers read, and links to the guides on GitHub (`HELP_LINKS`)                 |
| `Settings`     | See [Settings](#settings)                                                                                                                                                                                      |

**Panels** (the `Panels` group, `PanelToggles` in `TopBar.tsx`): the
windows' toggles sit at the right of the bar, above where the windows open.
A dataset shows only the ones it has: none on images, no `Plots` or `Query`
on Visium HD, whose bins are not cells the panels can read. From 1180 px
wide each shows its icon and name; between 860 and 1180 px only the icon,
with the name still read and in the tooltip. `Screenshot` shows its name
from 1340 px, and its camera alone below that. Under 860 px they fold into a
menu (see [Narrow Screens](#narrow-screens)). Until 2026-11-19 they were
Cells › Panels › `Show Embedding`, `Show Plots` and `Show Query`, below the
genes and clusters. A window the open dataset lacks closes, so a dataset
opened later does not open it.

A tool that cannot be used says why in its tooltip: "Open a dataset", "The
dataset is still opening" while the first dataset opens, or for Box and Lasso
"The dataset is still preparing". Help lists the keys in three groups: Tools,
View (`F`, `\`, `?`, anywhere but in a text field), and In the view (arrows,
`+` `-`, `Home`, `Enter`), which need the view focused.

The tool letters, `F`, `\` and `?` work anywhere except in a text field, and
leave keys with Ctrl, Alt or Cmd alone (`useToolShortcuts`; `\` in
`ShellLayout`, `?` in `TopBar`). A letter is the one typed, or, where the
layout types another script (Cyrillic, Greek) or an input method has the key,
the letter at that place on a US keyboard (`event.code`). `\` also works typed
with AltGr (German, French, Spanish, Nordic layouts) or Option on a Mac.

Settings › `Single-key shortcuts` turns these keys off, for people whose speech
input or assistive technology sends letters as commands (WCAG 2.1.4,
Character Key Shortcuts). It is on by default and remembered in this browser
(`explorer.singleKeyShortcuts` in `localStorage`, `singleKeyShortcuts.ts`).
While it is off the key tests in `shortcuts.ts` match nothing, so the keys keep
their usual effect, the tool buttons stop advertising a key
(`aria-keyshortcuts`, and the letter in their tooltip and in the narrow tool
menu), and Help says that they are off. Keys with Ctrl or Cmd (`Cmd+Z` undo),
`Esc`, and the keys the focused view takes (arrows, `+`, `-`, `Home`, `Enter`)
are not single-key shortcuts and keep working. `Clear Saved Data` keeps the
choice.

Help's guides are the [User guide](user-guide.md), "What can I open?"
([Loading data](user-guide.md#loading-data)),
[Host your own data](host-your-own-data.md) and this page, each opening in a
new tab (`src/features/shell/docLinks.ts`).

**Info tips** (`InfoTip`, `src/components/ui/InfoTip.tsx`, 15.3-B): a small ⓘ
after some labels explains the term on hover, keyboard focus or a tap, and
describes its button (`About {term}`) for screen readers. Like every tooltip
(`Tooltip`), it moves back inside the window where it would run past an edge,
stays while the pointer moves onto it to read it, and Escape hides it
wherever focus is (WCAG 1.4.13). The texts are in
`src/features/shell/helpText.ts`:

| Beside                                   | Explains                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Cells › Advanced › `Expression detail`   | Level of detail (LOD): Auto LOD's samples, Exact region and All cells    |
| Cells › `Combine genes`                  | Sum, Mean and Z-score                                                    |
| Transcripts › `Detail`                   | Level of detail: when Auto shows points or density                       |
| Transcripts › `Min QV`                   | The Phred-scaled quality value, and which density follows it             |
| Settings and Advanced › `Boundary limit` | When outlines are drawn instead of points, and what a higher limit costs |
| Advanced › `Simplify outlines`           | What simplifying does, how close the outlines stay, and turning it off   |

One tool is on at a time (`activeTool`, `src/features/app-shell/activeToolModel.ts`,
D8). Turning one on turns the others off. While a tool other than Pan is on,
the top of the canvas says what to do, such as "Drag to draw a box. Esc
cancels." (under the main view's name, with sections shown beside it). The tools are one tab stop, on the active tool; the arrow keys,
`Home` and `End` move between them (the ARIA toolbar pattern). Esc, anywhere
except a text field, returns to Pan and drops a
half-drawn shape or measurement; finishing a box or lasso also returns to Pan.
A tool draws with the primary button only, not a right or middle press. An
Esc that closes a popover, the info drawer, the Embedding or Plots panel or a
shown tooltip does only that, and the tool stays.

- **Box selection** and **Lasso selection** draw a selection (see
  [ROI drawing](#roi-drawing)); its results open in the Selection card. On an
  image they draw a GeoJSON shape instead.
- **Measure**: drag in the view to measure; see
  [Distance measurement](#distance-measurement).
- **Magic Lens** is the cursor lens (D14): a circle follows the mouse (a
  light rim with a dark line inside it, for bright and dark images) and the
  Magic Lens card summarises the transcripts (Xenium, Atera) or expression
  (Visium HD, and the other AnnData platforms) under it; queries are
  debounced by 320 ms. It is not offered on images. It has no QV filter: the `Min QV` setting
  changed nothing (F21) and was removed in 15.5-C. Any other tool (Pan, Box
  selection, Lasso selection, Measure) leaves it: a pending or running scan
  stops and its card closes.

### Settings

| Control                   | Type              | Default                                    | Notes                                                                                                                                 |
| ------------------------- | ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `Hover tooltips`          | Checkbox          | On                                         | Also the panels beside and the 3D views; transcript tooltips ignore it; `hoverTips`                                                   |
| `Show legend`             | Checkbox          | On                                         | The [legend](#legend); the loading list stays; `legend`                                                                               |
| `Show minimap`            | Checkbox          | On                                         | The [minimap](#minimap) at the bottom right; `minimap`                                                                                |
| `Show navigation buttons` | Checkbox          | On                                         | Zoom out, Zoom in, Fit to view; the keys still work; `navButtons`                                                                     |
| `Show scale bar`          | Checkbox          | On                                         | The scale bar at the bottom right; `scaleBar`                                                                                         |
| `Show axes`               | Checkbox          | Off                                        | [Axes](#axes) along the top and left edges; `axes`                                                                                    |
| `Mouse coordinates`       | Segmented µm / px | µm                                         | Also sets the scale-bar unit                                                                                                          |
| `Boundary limit`          | Number            | 1–250,000; 2,500 (compact) or 100,000      | Most visible cells before boundary polygons are deferred. Disabled for Visium HD                                                      |
| `Simplify outlines`       | Switch            | On                                         | Large outline sets drawn with fewer vertices while zoomed out, within half a screen pixel; off draws every vertex; `simplifyOutlines` |
| `Show debug info`         | Switch            | Off, or on with `?debug=1` (or `#debug=1`) | Shows the zoom number, and the deck.gl layer and budget lines in Diagnostics (D6)                                                     |
| `Single-key shortcuts`    | Switch            | On                                         | The tool letters, `F`, `\` and `?`; see [Top Bar](#top-bar)                                                                           |
| `Keep Python history`     | Switch            | On                                         | Whether the [Python console](#python-panel) keeps its inputs for the next visit                                                       |
| `Clear Saved Data`        | Button            |                                            | Asks `Clear` or `Cancel`; deletes what the viewer saved in this browser                                                               |

`Boundary limit` applies on Enter or when the field is left. Escape puts the
limit back, and a field left empty keeps it.

`Keep Python history` off deletes the saved inputs and keeps none; `Up` and
`Down` in the console still walk the inputs of the current page. `Clear Saved
Data` first asks (`Clear` or `Cancel`), then deletes the recent datasets, the
Python input history and the height of its input, the choice of `Read every
preview` for collections, the cached examples list, the signed addresses the
tab remembers, and the IndexedDB cache of file ranges, puts `Single-key
shortcuts` back on, and says so in a status line. It deletes these keys one by
one and never clears all of `localStorage`, which other pages on
`cellgeni.github.io` share. The choice to stop keeping the Python history
stays.

### Screenshot

`Screenshot` (`ScreenshotButton`, `src/features/screenshot/`, plan 27) saves
the spatial view as a PNG for a figure: the main 2D view, with the panels
beside it when there are any (sections side by side, or the image
`Show beside` itself), or the 3D view shown over it. It is off until a
dataset is open, and says so when the view has not drawn yet. Its popover:

| Control      | Type                                   | Default                                                      | Notes                                                                                                   |
| ------------ | -------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `Scale`      | Segmented 1× / 2× / 4× / 8×            | 2×, or the largest under the limit below it                  | A scale over 16,384 px on a side or 128 megapixels is off, and its tooltip says which                   |
| Size line    | Text                                   |                                                              | "3,000 × 1,800 px · 0.25 µm per pixel · 254 × 152 mm at 300 dpi"                                        |
| `DPI`        | Number, 30–2400                        | 300                                                          | Written into the PNG; changes only the mm figure, not the pixels                                        |
| `Include`    | Checkboxes                             | `Scale bar`, `Legend`, `Axes` from Settings; `Selections` on | The scale bar bottom right, the legend bottom left, the rulers, and the saved and active selections     |
| `Names`      | Checkbox, with panels beside           | On                                                           | Each viewer's name at its top centre, as its header shows it, without the header's buttons              |
| `Background` | Segmented Canvas / White / Transparent | Canvas                                                       | On White the scale bar's and legend's boxes turn white with dark text                                   |
| Read line    | Text                                   |                                                              | "Reads 480 image tiles (96 MB)": the tiles at the PNG's scale, and their size where the TIFF index says |
| Notes        | List                                   |                                                              | What the view holds that the PNG shows differently, or still loads; see below                           |
| `Save PNG`   | Button                                 |                                                              | Above 512 MiB of tiles it asks first: `Read {size} and save` or `Back`                                  |

While it runs the popover shows its progress with `Cancel`, and so does the
loading list, as `Screenshot`; closing the popover does not stop it. One runs
at a time, and opening another dataset cancels it. A tile that cannot be read
after the canvas's retries (1, 2 and 4 s) fails it with `Retry`, which reads
again with new caches; a figure with a hole in it is worse than none. It ends
with "Saved {file}".

The PNG is the canvas's frame, the part under the layer panel and the cards
included, drawn again off screen rather than copied (the live view is never
resized or read):

- The image at the pyramid level the PNG's pixel size needs: a 4× PNG reads
  the level a window four times larger would. Its tiles go through caches of
  the screenshot's own, and reads leave the byte-range cache as it is.
- Every loaded cell, not the render cap's sample. The notes say so when the
  screen samples ("Draws all 1,414,155 cells in view; the screen shows about
  250,000."), when expression is a sample at this zoom, when transcripts are
  density squares, and what is still loading. The PNG shows what has loaded;
  `All cells` and `Exact` make the view complete.
- Points, outlines and text keep their size against the frame, so the PNG
  looks as the screen does, only sharper.
- The marks are drawn from their models at the PNG's scale. The legend leaves
  out its controls and the classes hidden on the map, and is drawn at the
  bottom left wherever it was moved to on screen. Tooltips, the
  crosshair, the readouts, tool hints, a shape or measurement being drawn,
  the minimap and the zoom buttons are left out.

With panels beside the main view, the PNG holds every viewer where it lies
on screen (side by side, 2 by 2, or stacked on a narrow screen), with the
1 px lines between them in the border colour (clear on Transparent). Each
panel is drawn as the main view is, from what it shows: its image at the
PNG's density in its own channels, its cells and outlines, and its name.
The legend, axes and selections stay the main view's; a panel coloured by an
annotation set of its own has that set's legend, of its shown classes. A
panel has a scale
bar of its own where its unit is known: the open dataset's own panels in
the main view's unit, a section registered to it in µm. A section in
another coordinate system has none, and a note says its unit is known once
it is opened. The size line is the whole PNG's, its µm per pixel the main
view's ("in the main view" when a panel is at another zoom); the read line
counts every viewer's tiles; a panel still loading is named in the notes.
The views are taken once every viewer has kept still for 200 ms.

A 3D view is drawn in the PNG where it is shown: the z-stack in 3D and the
cells in 3D in the main view's place (beside any panels), the section stack
as the whole PNG. It is drawn again off screen at the PNG's scale, through
the same camera, in tiles of one projection for large sizes. A perspective
has no one scale, so a 3D view has no scale bar, axes or selections, and the
popover offers only the marks its viewers can draw (`Scale bar` with a 2D
viewer, `Axes` and `Selections` with the 2D main view). The 3D cells and the
section stack have a legend of their colouring as their settings show it:
the genes' scale (to each section's percentile, `p99`, or the typed top),
the metadata track's range, or the annotation set's classes across the
sections. Under a 3D view the size line has no µm per pixel and the 2D
view's notes are left out. The z-stack's cells and transcripts are drawn in it.

The file is `{dataset}-screenshot.png`, named as plot exports are. It records
its dpi (`pHYs`) and, in `tEXt` chunks, `Software` (the app, its release and
commit), `Source` (the dataset address without a presigned URL's
signature), `Description` (the view's x and y ranges, µm per pixel, the
scale and, for a z-stack, the plane; with panels, each viewer's ranges and
µm per pixel after its name; for a 3D view, what it shows, such as "3D
section stack, 7 sections, z 0 to 30 µm, depth ×1") and `Creation Time`
(UTC, ISO 8601).

## Layer Panel

The layer panel is an accordion with a section per layer. Each header has a
checkbox that hides the layer (`Show {layer}`), the name, a one-line state and
a dot while the section's data loads; the header button opens and closes the
section. Cells is open at first, or the first section on an image. Sections
stay mounted while closed, so a gene search survives. `Hide layers (\)` (or
`\`) collapses the panel to a 40 px strip and gives the canvas the space.

A control that takes itself away or turns itself off hands keyboard focus on
rather than dropping it to the page (`useKeepFocus`): a selected gene's,
class's or metadata track's Remove to the next one's, or the last one's, then
to the gene search or the Clusters heading once none is left;
`Load Annotations` while it loads and `Clear Annotations` to
`Annotation set`; and `Load Dataset` while the dataset loads to the address
field.

| Section             | Shown for     | Header state                                                        | The checkbox hides                                      |
| ------------------- | ------------- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| Image               | All           | "3 of 27 channels · z 8 of 15 · +1 layer", or "80%"                 | The image and custom layers                             |
| Cells (Spots, Bins) | All but Image | What colours them: "graphclust", "SNAP25", "4 genes"                | Cells, boundaries, bins, legend and 3D-view cells       |
| Segmentation        | Image         | "312,456 outlines", "Label mask", "10,000 cells", "Reading", "None" | The imported outlines (disabled until one is imported)  |
| Transcripts         | Xenium, Atera | "SNAP25 · density", "All features · points", "Off"                  | The transcript overlay (the same as `Show transcripts`) |
| Annotations         | All           | "2 shapes"                                                          | GeoJSON shapes                                          |

Hidden layers leave the deck.gl layer list (`cellsVisible` in
`createOverviewLayers`), so they cannot be hovered or picked; with Cells
hidden, neither Enter nor a click on a cell's place opens it. The link keeps
them (`hidden=`) and the open sections (`panel=`). Hidden annotation classes
are kept as `hiddenClasses=`, and sets hidden with their eye as `hiddenSets=`.
Alt-click on a class's checkbox shows only that class, as do Shift-click
(where the desktop takes Alt-click to move windows, as KDE and XFCE do) and
Enter on the checkbox, the keyboard's route.

### Image

| Control                           | Type                                                                       | Range / default                                          | Notes                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `Dataset image opacity`           | Slider 0–100%, step 5                                                      | 100%                                                     | With channel controls present, opacity is applied per channel                                                                     |
| `Position`                        | Select of the stage positions, by name or number; shows "position / count" | The first, or `#p=N` on the image URL                    | When the dataset image is an ND2 taken at several stage positions; keeps the time point and z plane                               |
| `Slide image`                     | Select: Slide, Macro                                                       | Slide, or the `#ifd=N` the address names                 | An NDPI opened from its file. Opens the choice as a dataset (the macro as `#ifd=N`); disabled while one opens                     |
| `Z plane`                         | Slider over the planes; shows "plane / count · depth"                      | Middle plane or `defaultZ`; NDPI: the plane at 0         | OME-TIFF, OME-Zarr or ND2 z-stack, or NDPI focal planes (depth is the Z offset, `0 µm (slide centre)`)                            |
| `Time point`                      | Slider over the time points; shows "point / count · time"                  | `defaultT`, else the first                               | When the dataset image is an OME-Zarr with a `t` axis or an ND2 time-lapse; the time when `t` has a unit or the ND2 loop a period |
| `Play time points`                | Icon button left of `Time point`; `Pause time points` while playing        | Paused                                                   | 2D only. Each time point shows once whole; stops on a slider move, 3D or a screenshot                                             |
| `Speed`                           | Select: 1, 2, 5, 10 or 20 per second                                       | 5 per second                                             | Under `Time point` in 2D; a slow time point waits, and none is skipped                                                            |
| `Loop`                            | Checkbox                                                                   | On                                                       | Under `Time point` in 2D; off stops at the last time point                                                                        |
| `View`                            | Segmented: 2D, 3D                                                          | 2D                                                       | OME-Zarr and OME-TIFF z-stacks. 3D shows the [3D view](#3d-view) over the canvas; `imageView`                                     |
| `Show beside`                     | Button (two columns); `Show beside again` once shown                       |                                                          | 2D with an image. A [panel](#sections-side-by-side) of this image, linked, with its own channels; disabled with three panels      |
| `Tissue image`                    | Select: High-res, Low-res, None                                            | High-res if present, else Low-res                        | Visium. Lists the images the dataset can place; switches in place; `vimg`                                                         |
| `Stain`, `Plane`                  | Selects: the `.vzg` stains and None; the stain's z planes with their sizes | DAPI at the middle plane when at most 100 MiB, else None | MERSCOPE with a `.vzg`. Each image is read whole; a change reloads the dataset; `mimg`                                            |
| `Morphology`                      | Select: 2D (all stains), 3D DAPI stack                                     | 2D                                                       | Atera with both images. A change reloads the dataset; the stack gets `Z plane`; `aimg`                                            |
| Image channels                    | `MorphologyChannelControls`                                                | See below                                                | When the image has channels                                                                                                       |
| `Custom image URL` + `Load Layer` | URL form                                                                   |                                                          | Once a dataset is ready                                                                                                           |
| Custom layer rows                 | Name, channel count, `x` remove, opacity slider (100%), `Z plane` slider   | Middle plane or `defaultZ`                               | Per loaded custom layer; `Z plane` only for an OME-TIFF, OME-Zarr or ND2 z-stack, and moves that layer alone                      |

A custom layer's `Z plane` works as the dataset image's does, on that
layer's image alone. It shows "plane / count", with the depth from the first
plane where the file gives a plane spacing, and opens on the middle plane,
or the `defaultZ` an OME-Zarr names. The dataset image and the other layers
keep their planes. A screen reader names the slider for its layer
("he.ome.tif Z plane"), because several can be open. The new plane fills in
tile by tile, where the dataset image's waits until the view is whole.
`Time point` and `Position` have no custom layer control: a layer opens at
its image's own time point and position. The share link records the plane as
`customImageZ`; a manifest or collection entry cannot name one.

#### Image Channel Controls

`src/features/morphology/MorphologyChannelControls.tsx`, one row per channel
(custom layer channels are named "Layer / Channel").

With 8 or more channels (`CHANNEL_FILTER_MIN_COUNT`), a filter sits above the
rows and stays at the top of the panel while they scroll:

| Control           | Notes                                                                        |
| ----------------- | ---------------------------------------------------------------------------- |
| `Search channels` | Case-insensitive match on any part of the channel name                       |
| `Active only (N)` | Shows only the channels that are on; N counts them. Combines with the search |
| Count             | "61 channels", or "3 of 61" while a filter hides some                        |

The filter is not saved in the share link. Each row has:

| Control                            | Notes                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visibility checkbox (channel name) | First channel on for Xenium; first six on for Image and SpatialData. Turning on a channel that still has its default window auto-contrasts it         |
| Colour picker                      | Hidden for native RGB images                                                                                                                          |
| `Auto`                             | Recomputes the contrast window from the coarsest level. Runs on load for every channel, or only the channels that are on when there are more than six |
| Min / Max                          | Contrast window. A Min or Max set while auto-contrast runs is kept; the result then updates only the histogram                                        |
| Histogram                          | 32 bins from the last auto-contrast, an image named `{channel} histogram` for screen readers                                                          |

### Segmentation

Image sources only (`src/features/sections/SegmentationSectionBlocks.tsx`):
a segmentation imported onto the image and drawn as outlines, which
`Measure Cells` turns into the image's cells. See
[Imported Segmentations](./image-only-and-geojson.md#imported-segmentations)
and [Cells From A Segmentation](./image-only-and-geojson.md#cells-from-a-segmentation).
With none imported, the section is the import form:

| Control                     | Type                                                                     | Default       | Notes                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------- |
| `Segmentation URL` + `Load` | URL form                                                                 |               | An http(s) URL                                                                                                |
| `Format`                    | Select: From the name, Label TIFF, Label OME-Zarr, GeoJSON, WKT, Parquet | From the name | Needed when the name has no recognised extension                                                              |
| `Coordinates`               | Select: Image pixels, Micrometres                                        | Image pixels  | Polygon formats; disabled for a label format, which is placed over the image                                  |
| `Open File`                 | File picker                                                              |               | A local file, read in place; not kept in the link. An OME-Zarr mask is opened as a folder                     |
| `Open Folder`               | Folder picker                                                            |               | An OME-Zarr label image's own folder (with its `.zattrs` or `zarr.json`), read in place; not kept in the link |

While a file is read the form shows how many outlines it has so far; a file
that cannot be read shows why under the form. Once imported, the section
shows:

| Control           | Type                                     | Default | Notes                                                                                                                                               |
| ----------------- | ---------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Segmentation row  | File name; format and size or count; `x` |         | `x` removes it, back to the form                                                                                                                    |
| Placement notice  | Text                                     |         | When polygons reach beyond the image or crowd its top-left corner (wrong units), or a mask is not the image's shape                                 |
| Classes           | List: colour, name, outline count        |         | A GeoJSON's QuPath classes; their outlines are drawn in these colours                                                                               |
| Outline colour    | Colour picker                            | Green   | Outlines without a class; not in the link                                                                                                           |
| `Outline opacity` | Slider 0–100%, step 5                    | 100%    | Not in the link                                                                                                                                     |
| View line         | Text                                     |         | "2,576 outlines drawn.", "Zoom in to draw outlines: 81,900 in view, over the boundary limit of 50,000.", or "Zoom in to trace the mask's outlines." |

The header checkbox shows and hides the outlines; they are shown each time
one is imported. Hovering an outline shows its ID (the label value, or the file's ID), its
vertices and area, with Cell "Segmented".

Under them, the Cells group (`src/features/segmentation/useImageCellsModel.ts`,
plan 34):

| Control         | Type                                           | Default                                        | Notes                                                                                                                                                                                                                                                                                     |
| --------------- | ---------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Resolution`    | Select: each pyramid level, its µm/px and read | The coarsest whose median cell holds 25 pixels | The read is every measured channel's, for the whole level: exact for a TIFF, "up to" for OME-Zarr. A mask's median cell comes from the whole labels of a few traced windows; without one, the image's default level (26-D5). Hidden for an image with no channels to measure and polygons |
| `Measure Cells` | Button                                         |                                                | Opens the cells view. Disabled while measuring and for a refused level: over 32 GiB read, or, for a mask, a level whose cell raster would take over 1 GiB                                                                                                                                 |
| Question        | Text, `Measure`, `Cancel`                      |                                                | "Measuring reads 9.5 GiB. Measure?" over 4 GiB                                                                                                                                                                                                                                            |
| Progress        | Text, `Cancel`                                 |                                                | "Measuring: CD3, 2 of 19 channels · 8%", or "Finding the mask's cells · 40%"; `Cancel` keeps the image view                                                                                                                                                                               |

The group's note says what becomes a cell (each outline, or each label of
the mask) and how many channels are measured, and that an RGB image's are
not. In the cells view (platform "Image with cells") the section shows
instead:

| Control          | Type   | Notes                                                                                                                                                  |
| ---------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Segmentation row | Text   | File name, "10,000 cells · 24 channels"                                                                                                                |
| Measurement      | Text   | "Measured at level 1 (2 µm/px): 110 MiB read in 1.7 s."; "Every channel came from the measurements this browser kept from an earlier visit." when kept |
| Notices          | Text   | Outlines off the image left out; repeated IDs given a suffix                                                                                           |
| `Image Only`     | Button | Back to the image and its outlines, without cells                                                                                                      |

### Cells, Spots or Bins

Titled Spots on Visium and Bins on Visium HD. Its parts, top to bottom:

**Appearance**

| Control                 | Type                         | Default                                                                            | Notes                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ---------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Cell boundaries`       | Checkbox                     | On for Xenium and SpatialData, and AnnData with attached labels; off for Visium HD | For AnnData other than Visium, outlines come from a label mask or polygons attached by a [manifest](./dataset-manifest.md#anndata-with-an-image) or [collection](./dataset-collections.md#labels); without them there are none                                                                                                 |
| `Nucleus boundaries`    | Checkbox                     | Off                                                                                | Xenium, Visium HD, Atera, and SpatialData stores with a nucleus shapes (`nucleus_boundaries`) or labels (`nucleus_labels`) element                                                                                                                                                                                             |
| `Show off-tissue spots` | Checkbox                     | Off                                                                                | Visium, when obs `in_tissue` marks spots off the tissue. Reloads the dataset without reading the file again; genes, colours and the ROI are kept. `voff`                                                                                                                                                                       |
| `Cell fill opacity`     | Slider 0–100%, step 5        | 50%                                                                                | Also the opacity of the labels raster (`Draw as` below)                                                                                                                                                                                                                                                                        |
| `Cell boundary opacity` | Slider 0–100%, step 5        | 50%                                                                                |                                                                                                                                                                                                                                                                                                                                |
| `Cell point size`       | Slider 0.5×–32×              | 1×                                                                                 | Multiplies the size of cells drawn as points and their on-screen limits. Steps 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32. Cells without an area are 10–20 µm across at 1×. Above 20,000 cells, the on-screen limit is smaller at the full view, by the square root of the count, and doubles per zoom level. `cellSize` |
| `View`                  | Segmented: 2D, 3D            | 2D                                                                                 | H5AD and AnnData Zarr whose obsm `spatial` has a third column, placing cells in 3D. 3D shows the [3D cell view](#3d-cell-view) over the canvas; `cellView`                                                                                                                                                                     |
| `Bin size`              | Segmented: 16 µm, 8 µm, 2 µm | 16 µm if present, else 8 µm                                                        | Visium HD, in the "Visium HD dataset" panel with "Dataset type" and "Active bins" rows. Undetected tiers are disabled                                                                                                                                                                                                          |

For SpatialData cells outlined from a labels element (a table that annotates
labels), `Draw as` (Segmented: `Outlines`, `Raster`, `Both`; default `Outlines`)
shows under `Cell boundaries` while it is on. `Raster` paints each label's
pixels in the colour of its cell's point, at the `Cell fill opacity`: the class,
gene expression, or metadata colour, the default fill with no colouring, and
nothing for a cell in a hidden class; a label with no table row has a colour of
its own. Chunks are read once and recoloured without reading again. Outlines
are still read in `Raster`, drawn without lines or fills, so cells can be
hovered and clicked; `Both` draws them over the raster. A labels element with no
coarser level shows "Zoom in to draw the label raster" under the control until
the view covers 16 million label pixels or fewer. The choice is not in the link;
screenshots draw the outlines, and compare panels draw no raster. See
[Labels As A Raster](./modalities/spatialdata.md#labels-as-a-raster).

**Colour by**

| Control          | Type   | Values / default                                                        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Cell color`     | Select | Gene expression, **Transcript count**, Cell area, Annotations, Metadata | Gene expression colours cells by the selected genes, and is offered once a gene is picked; the other modes ignore them. Annotations appears once annotations are loaded; Metadata once a metadata track is loaded (H5AD/SpatialData numeric obs, or imported). Transcript count and Cell area are listed only when some cell has a value for them (an AnnData table's cells have a transcript count of 0 and no area); the mode in use stays listed, and both are listed until the overview is read and for Visium HD bins |
| `Metadata track` | Select | "{label} ({min}-{max})"                                                 | When `Cell color` is Metadata. H5AD/SpatialData tracks read their values on first selection; a failed read is logged in the activity log and tried again when the track, or Metadata, is chosen again                                                                                                                                                                                                                                                                                                                      |

**Genes**

| Control                 | Type                                                                                                 | Values / default                                               | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Matrix`                | Select                                                                                               | `/X`, each `/layers/<name>`, `/raw/X`                          | AnnData tables with more than one matrix. The [expression matrix](./modalities/h5ad.md#other-expression-matrices) the gene colours, the cell card's and the selection's gene numbers, Plots and collection previews are read from, each named by its path, as files differ in what their layers hold. It is opened and its genes read first ("Reading {matrix}"), and one that cannot be read is named under the picker; until then the last stays. `/raw/X` lists its own genes (`/raw/var`'s) and has no `Also search`. A selected gene the matrix lacks is named under the chips ("Not in {matrix}, so not read") and left out of the reads. Where numbers are shown, the path names them. Kept in the [link](#shareable-url) (`matrix`); resets when a dataset opens, but another dataset of a collection keeps it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Gene selection`        | Search                                                                                               |                                                                | Case-insensitive match on the name or [alias](./modalities/h5ad.md#index-and-gene-names): exact matches first, then name prefixes, alias prefixes and substrings. Leaves out selected genes, and says "{gene} is already selected" when a search finds only those. Picking a gene clears the search. The options grow with a larger font size or text spacing, and the list's rows follow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Also search`           | Select                                                                                               | `None`, `Index`, then var text columns                         | AnnData tables with var text columns. Which [var column](./modalities/h5ad.md#index-and-gene-names) the search and `Gene set symbols` match as the alias; the index when a column names the genes, else `None`. A picked column is read first ("Reading {column} from the gene table"), and one that cannot be read is named under the picker. Resets when a dataset opens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Gene list               | Virtualized buttons (`GeneOptionList.tsx`)                                                           |                                                                | Click toggles a gene. Adding a gene switches `Cell color` to Gene expression. A gene picked with Enter or Space leaves the list, and focus goes to the gene now in its place, or back to the search box, cleared, when the gene was found by searching                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Selected-gene chips     | Chips with ×                                                                                         |                                                                | × (`Remove {gene}`) removes. Removing the last gene puts `Cell color` back to the mode used before                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Gene set symbols`      | Textarea                                                                                             | e.g. `Actb, Gad1, Slc17a7`                                     | Split on whitespace, comma, semicolon; matches names, then aliases                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Apply Symbols`         | Button                                                                                               |                                                                | Replaces the selection with matching genes. Symbols that match no gene are named under the buttons (the first five, then "and N more"); with none matching, the selection stays. Editing the symbols clears the notice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Save Set` / `Set name` | Button + text                                                                                        |                                                                | Saves the selection and score mode, kept in the [link](#shareable-url) (`geneSets`) until another dataset opens. A typed name replaces a saved set of that name. Unnamed, it is named after its genes (the first three, then "+N"), numbered "(2)", "(3)" where a set of other genes has that name; the field shows the name it will take                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Saved sets              | Apply / `Add` / `x` buttons                                                                          |                                                                | Apply restores genes and score mode. Add (`Add {set}`) adds the set's genes to the selection, sorted, keeping the score mode; disabled when they are all selected, so several sets show at once for `Point color` Gene set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Combine genes`         | Select                                                                                               | **Sum**, Mean, Z-score                                         | Shown with 2 or more genes: how they combine into one score per cell                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Gene scale`            | Select + gradient preview; the ends under it as fields; `Reset` after the label while a range is set | Gold, Magma, Viridis, **Plasma**, Cividis, Teal, Rose, Glasbey | The gene colour bar. Under the gradient, its ends and the score at its middle, a quarter of the way up the range, as colours follow the square root of each score's share. On Auto, the ends are 0 and the 99th percentile of the selected genes' scores above 0, so a few outlier cells do not squeeze the rest into the bottom colours; it keeps the highest percentile seen for the dataset, genes and `Combine genes` mode, so it does not shrink as the view moves; Visium HD keeps one per bin size, since zoomed out a 2 µm or 8 µm selection reads 16 µm bins, which sum 64 or 4 of them, and the top end's title gives the highest score too. A link or manifest can set the top to another percentile (`geneRange=,p95`); the top end is then marked set, and its title names the percentile. Each end, `Gene scale minimum` and `Gene scale maximum`, is a field that reads as a label, underlined dashed, until pointed at: type a value and press Enter to fix one. Scores outside clamp to the end colours, so cells above the 99th percentile get the top colour. A set end is in the accent colour. `Reset` puts both ends back to Auto. A set range applies to the view, the legend and the collection previews, and is kept across genes and datasets; `geneRange=`, or `defaults.geneRange` in a dataset manifest or collection |
| Status line             | Text                                                                                                 | e.g. "Expression exact region: N cells"                        |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`Gene scale` ends: a bottom kept from another gene or dataset that is not
below this gene's top, on Auto or a percentile, is left out here and the
scale runs from 0; the bottom end's title says so, and the bottom applies
again where it fits. The ends and the labels under the gradient, in the
legend and in the collection bar write two significant digits below 1
(0.0042), two decimals below 10 and one above.

**Clusters** (Xenium, Atera, Visium, H5AD, SpatialData; D4)

| Control                         | Type                                         | Values / default                                                                                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Annotation set`                | Select                                       | None, All, dataset groups; **graphclust** or the first group (Xenium, Atera, Visium HD), **None** (H5AD/SpatialData) | Groups come from `analysis.zarr.zip`, categorical `obs` columns, or a Visium HD bin size's `analysis/clustering/*/clusters.csv`. Columns that identify cells (`*_ontology_term_id`, `observation_joinid`, or more than 500 categories) are listed under "More columns", and All leaves them out                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Open N Sections`               | Link                                         |                                                                                                                      | H5AD with an obs column named like a section column (`section`, `sample`, `library_id`, …) of 2 to 500 labels or numbers, or a Visium H5AD with several libraries and an obs column naming each spot's library, opened whole outside a collection. A plain click opens the table split into one dataset per section as a collection, in place; a middle or modified click opens the link in a new tab. See [Sections Of One Table](./dataset-collections.md#sections-of-one-table)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Load Annotations`              | Button                                       |                                                                                                                      | Loads the selected set and switches `Cell color` to Annotations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Clear Annotations`             | Button                                       |                                                                                                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Export Annotations`            | Button                                       |                                                                                                                      | Downloads `annotations.csv`; a field a spreadsheet would run as a formula starts with `'` (see [Selection](#selection))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Import File`                   | File input (`.csv`, `.tsv`, `.txt`, `.json`) |                                                                                                                      | CSV, separated by commas, tabs or semicolons: a `cell_id`/`cellid`/`cell` column and a `label`/`annotation`/`group`/`cluster` column; the other columns are read as in a file without one, as sets of classes or metadata tracks, leaving out an export's `annotation_id`. Without a label column each column is a set of classes, or a metadata track when at least 95% of its values are numbers and some are fractional or there are more than 12; empty cells, `NA` and `NaN` have no value, and so do `#N/A`, `-` and `inf` in a numeric column. A column of more than 500 classes names cells rather than grouping them, so it is left out and the notice under the import controls says so. JSON: rows (a number reads as text) or `{label: [ids]}` (`src/data/customAnnotations.ts`). A file it cannot read is named as such, with its columns. Cell IDs are any non-empty text matching the dataset's own (Xenium IDs, obs names, barcodes, SpatialData instance IDs). None on the map is an error; some missing gives a notice under the import controls while that import's labels or tracks are loaded, and only the cells on the map are kept, so classes, a track's range and exports are the open dataset's. A failed import (a file it cannot read, an address that fails) leaves the labels and tracks already loaded and says why under the import controls and in Issues. A `'` that an export put before a formula is dropped, so exported files import unchanged |
| `Annotation URL` + `Import URL` | URL form                                     |                                                                                                                      | Same formats from a URL, up to 100 MiB: a larger file is refused, before it is read when the host sends its size, and is shown under Issues; saved in the share URL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

An imported file replaces the labels and tracks it imported before, found by
its name. Names that differ but would make the same IDs (`My Labels.csv` and
`my_labels.csv`, or names in another script, whose IDs keep only `a-z0-9`)
are told apart: the later one's IDs are numbered (`custom:my-labels-csv-2:`),
so it does not replace the other's labels.

`Import File`, like `Import GeoJSON` and the segmentation's `Open File`, is the
label of a hidden file input that sits on it: Tab focuses the input, and the
label shows the focus ring.

Loaded state:

- **Loaded annotations**: one list per set, largest class first, listing
  every class (the panel scrolls, not the list). The heading has the set's
  eye (`{set} visible`), which turns its colours off and on and keeps the
  classes' checkboxes; a checkbox for all its classes (`All {set} classes`),
  checked when every class shows, a dash when some do, that checks or
  unchecks them all; the set name and its cell total, each cell once where
  classes overlap (Cell Query's Queries, `Save ROI` classes, imports), and
  each class's share is of that total. A set of more than
  8 classes has a search box under its heading (`Search {set} classes`) that
  lists only the classes whose name contains the text, with "N of M" beside
  it; the all-classes checkbox then checks or unchecks only those, so
  unchecking all and searching shows one family of classes. Escape clears it. Each row has a colour
  picker (the colour the dataset stores for the class, such as Atera's
  Azimuth colours or an AnnData column's scanpy colours in
  `uns/<column>_colors`, else the first palette colour no other class has, so a removed class's colour is used again), a visibility checkbox, the label without the set prefix, a bar of
  its size, its cell count and share of the set, and `×`. A colour picked is
  kept in the link (`classColors`) until it is set back to the one the class
  opens with. An unchecked
  class's name turns grey (`--text-3`, which keeps 4.5:1) and its size bar
  dims. With the eye shut,
  cells, previews and the legend go back to the default colouring, the set's
  names turn grey and its swatches and size bars dim; with
  every class unchecked, all cells fade. Visium spots hidden off the tissue
  are not counted, here or in the legend.
- **Metadata tracks**: every track, with its label, cell count, range, and
  `x` (the panel scrolls, not the list). A range, here and in
  `Metadata track`, has three significant digits below 1,000 and whole
  numbers above ("503-12,346").

**Advanced**: `Expression detail`, a select of **Auto LOD**, Exact region and
All cells.

`Expression detail` (`src/data/geneExpressionLod.ts`):

- **Auto LOD**: every cell on the slide for datasets of up to 500,000 cells.
  Larger datasets: a whole-slide sample when zoomed far out or more than
  100,000 cells are visible, every cell of the padded viewport when ≤ 50,000
  are visible, otherwise a sample of the padded viewport. Samples keep every
  cell expressing the selected genes and thin only the cells without. Visium
  HD, whatever its number of bins, reads every bin on the slide at zoom −1.25
  or lower and every bin of the padded viewport above that, with no sample.
- **Exact region**: every cell of the padded viewport when ≤ 50,000 cells are
  visible, sampled the same way above that.
- **All cells**: every cell on the slide.

The padded viewport adds a margin on each side: a quarter of the view's width
and height for exact reads, less as the view nears 50,000 cells (so the read
stays near 50,000 cells), and a fifth for samples. Expression is read again
when the zoom changes (by a quarter level for samples), and when a pan or a
wider viewer takes the view outside the area read, so every cell in view has
its score.

`Combine genes` applies to two or more genes. With one gene, cells show its
expression whatever the control was set to, so removing a gene from a Z-score
pair shows the other's expression, and adding one back brings Z-score back.

`Combine genes` Z-score compares each cell's mean with the mean and standard
deviation of the cells read: all cells when the whole slide is read (Auto LOD
up to 500,000 cells or, on Visium HD, zoomed out; its whole-slide sample; or
All cells), otherwise the cells read for the padded viewport. Cells without
expression count as 0 on
every platform, including those a sample thins. Zoomed out, Visium HD reads
16 µm bins in place of finer ones, in every Expression detail mode, and
compares those. The legend says which:
"Mean z-score of n genes per cell, relative to all cells" or "… relative to
cells in view". A cell's z-score can therefore change as the view moves on a
large dataset, but not between platforms.

A stored NaN or infinite value colours its cell as no expression. It is left
out of the z-score's mean and standard deviation and of the Gene scale's top,
so the other cells keep their colours, and the legend adds "; n non-finite
values skipped".

For Visium HD, gene overlays colour bins (see
[Visium HD](./modalities/visium-hd.md#feature-read-paths)).

### Transcripts

Xenium and Atera. The header says what is shown ("SNAP25 · density", "All
features · points", "Off").

Atera stores transcripts per gene (see
[Atera](./modalities/atera.md#transcripts)), so on Atera:

- With Selected genes, density squares sum the selected genes, and Auto
  switches to exact points when the selected genes' count in view fits the
  budget. The `Exact points` meter shows that count, not the all-transcript
  cell estimate.
- With All features, or no genes selected, the layer is cell-summary squares
  from cell transcript counts, and Exact waits for genes. The `Exact points`
  meter shows 0, since an exact read would read no genes.
- When `binned_transcripts.zarr.zip` cannot be read, the source is "Per-gene,
  LOD unreadable" and the layer is unavailable: exact points need the
  density's count of the selected genes to stay within the budget.
- `Gene-only calls` is disabled, and transcripts have no FOV.
- Density follows `Min QV`: at 20 it is the binned store's counts; at another
  value it bins the selected genes' rows from `transcripts.zarr.zip`, unless
  that is over 2,000,000 rows, when the squares count QV ≥ 20 and the message
  says so.
- `Export Transcripts` and the Cell card's z histogram cover the selected
  genes, and ask for genes when none are selected.

| Control              | Type             | Range / default                                          | Notes                                                                                             |
| -------------------- | ---------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Show transcripts`   | Checkbox         | Off                                                      | Enables the overlay, and exact points in the 3D view                                              |
| `Detail`             | Select           | **Auto**, Density, Exact                                 | Auto shows exact points when the visible estimate fits the budget, else density                   |
| `Exact points`       | Meter            | "{estimate} of {budget} points"                          | Fills with the view's transcripts; warning colour over the budget                                 |
| `Edit Max`           | Button           | Shows `Exact budget`                                     | `Exact budget`: number, 1–1,000,000, step 1,000; 100,000; commits on Enter or blur                |
| `Feature filter`     | Select           | **Selected genes**, All features                         | Selected genes needs at least one selected gene; applies to density and exact points              |
| Feature chips        | Chips with ×     |                                                          | × (`Remove {gene} from transcript features`) removes it from the shared gene selection            |
| `Feature search`     | Search           | Up to 24 results, ranked like `Gene selection`           | Adds the gene and switches the filter to Selected genes                                           |
| Gene list            | Rows             | See below                                                | With exact points coloured by Feature (Phase 15.4-C), or gene markers                             |
| `Density color`      | Select + preview | **Thermal**, Magma, Viridis, Cividis, Teal, Gene markers | Relative to the largest square on the slide, or in view for some squares. Gene markers: see below |
| `Point color`        | Select           | **Feature**, Gene set, QV                                | Exact points. Gene set colours by saved gene set (see below), gene markers too                    |
| `Min QV`             | Number           | 0–40; 20                                                 | Exact points; Atera density too. Applies on Enter or when left; Esc puts it back                  |
| `Gene-only calls`    | Checkbox         | On                                                       | Excludes control probes                                                                           |
| `Transcript opacity` | Slider 0–100%    | 85%                                                      |                                                                                                   |
| `Point size`         | Slider 1–6 px    | 2 px                                                     |                                                                                                   |

The gene list (`src/features/sections/TranscriptGeneListBlock.tsx`,
`src/features/transcripts/useTranscriptGeneLegend.ts`) shows, while exact
points are coloured by Feature or density is drawn as gene markers, the genes
coloured on the canvas: the
selected genes in order with Selected genes, or the 24 genes with most points
in view with All features ("+n more genes in view"). Each row has:

- a swatch (`{gene} transcript color`). A selected gene gets the first of
  12 colours no other selected gene has, and keeps it while others are added
  or removed; other genes keep the colour from their name. A colour chosen
  here is kept for that gene, also in other datasets, for the session.
- an eye (`{gene} transcripts visible`), which hides that gene's points or
  markers. `Show All` shows them again; it is there while a gene that can
  still show is hidden. A gene taken out of the selected genes is no longer
  hidden, so picked again it shows. Hidden genes reset when another
  dataset opens, and QV colours show every point.
- the number of its points loaded in view, hidden ones included; with gene
  markers, its transcripts in the squares drawn (titled "Transcripts in
  view, from the gene marker bins").

The canvas legend lists the same genes under "Transcripts" (the first 12,
then "+n more in Transcripts", a link that opens this section), and its checkboxes are the same eyes; it
stays while every gene in view is hidden. With density squares or QV colours
there is no list; the section says why.

**Gene set colours** (`Point color` Gene set, `txColor=gene-set`), like 10x
Explorer's gene groups: each [saved gene set](#cells-spots-or-bins) is one colour, and a
gene in several sets takes the first one listed. The list (and the canvas
legend, titled "Transcripts by gene set") has a row per saved set, in their
order, with its gene count and its points in view (or transcripts in the
squares), then `Other genes` (grey) when genes in no set have any. A set
takes the next of the 12 colours by its place in the list; its swatch
changes it for the session, and its eye (`{set} transcripts visible`) hides
its genes; `Show All` shows every set again, a deleted set is no longer
hidden, and hidden sets reset when another dataset opens. Gene markers merge each set's genes in a square into
one circle at their count-weighted centre, whose hover card lists the genes'
counts (top 4). With no saved sets the section says so and every gene is in
`Other genes`. Only loaded genes are coloured: on Atera, or with Selected
genes, a set's genes show only when they are selected, so `Add` the sets to
show under Cells › Genes.

**Gene markers** (`Density color`, `txDensity=gene`) group nearby
transcripts of one gene (or, with `Point color` Gene set, one gene set) into
one marker, like 10x Explorer's bins coloured by gene, but without mixing
colours. Each density square of the Selected
genes filter gets a circle per gene, in the gene list's colour, at the
count-weighted centre of that gene's transcripts in the square (of its native
bins, or of the transcripts themselves for Atera density at a `Min QV` other
than 20). Circle area follows the count, so a count equal to the scale's
largest square fills the square; circles are at least 18% of the square's
half-width and 1.5 px, and smaller ones are drawn on top. The preview shows
three sizes with the counts they stand for. The hover card names the gene and
its count. Squares that count all transcripts (All features, cell-summary
squares, Xenium outputs without `density/gene`) keep Thermal squares.
`transcriptGeneMarkers` (`src/rendering/transcriptRenderer.ts`) builds them
from each square's `featureGroups`.

At ≥ 80% of the budget, `Load exact viewport` must be pressed.

On Xenium (Phase 15.1-J), density follows `Feature filter` too: with Selected
genes the squares count only those genes (see
[Xenium](./modalities/xenium.md#transcripts)). If the newly selected genes
need more than 32 `density/gene` data chunks, nothing is drawn and the panel
says to select fewer genes. Auto's switch to exact points still uses the
all-transcript estimate, which is what an exact read scans.

The canvas legend names what the squares count and their size: "SNAP25
transcripts per 40 µm bin", "SNAP25 and AQP4 transcripts per …", "Transcripts
of 8 selected genes per …", "All transcripts per …", or "Transcripts in cells
per …" for cell-summary squares. The hover card's title says the same, and
for several genes it lists each gene's count in the square (top 4).
All-transcript squares coarser than Xenium's level-0 grid count a sample of
the transcripts, so the hover card and the selected square in the
Transcripts section say `Sampled count`, with a `Sample` row giving the
share of the slide's transcripts the level keeps ("0.95% of transcripts" at
the demo's level 7). Level-0 squares say `Count`.

Square colours, and gene marker sizes, are scaled to the largest square on
the whole slide at the current square size, so they stay stable while
panning. Two kinds of square are scaled to the largest square read for the
view instead, so their colours change as the view moves: cell-summary
squares, and Atera's per-gene density. Colours follow the square root of each
square's share of the top count, so the middle of the `Density color` preview
is labelled with a quarter of it, and the middle gene marker in the preview is
half the width of the largest.

The section ends with the overlay status
(`src/features/transcripts/TranscriptStatusPanel.tsx`): source, rendered
count and query time; `Load exact viewport` when waiting; and the top groups
(gene, FOV, count; gene and count on Atera). Clicking a transcript or density
bin pins it in the [Transcript card](#cards). An exact load still running
after 12 s keeps going: it stays in the loading list as `Loading transcripts`,
with `Cancel`, and the panel says it is slow, that `Cancel` stops it, and how
to get a faster view.

### Annotations

Selections (Phase 15.4-A), on every platform with cells, spots or bins
(`src/features/sections/SelectionListBlock.tsx`,
`src/features/roi/useSelectionList.ts`). Each box or lasso drawn with the
selection tools is kept here, in drawing order, and the newest shows in the
[Selection card](#selection). They belong to the dataset and its frame (the
Visium library, or the SpatialData coordinate system and scale): another
dataset or frame, or coming back to one, starts with none, while a reload of
the same view (a Visium off-tissue toggle) keeps them.

| Control             | Notes                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Swatch              | `{name} color`. New selections take the first of 8 bright colours no other selection has, repeating once all 8 are taken; the outline on the canvas uses it |
| Checkbox            | `{name} visible`. Hidden selections are not outlined; the one in the card always is                                                                         |
| Name                | `Show {name}`: shows it in the Selection card and runs its queries again (pressed while it is the card's)                                                   |
| Area                | µm², from the box or lasso; a lasso that crosses itself counts each lobe it selects                                                                         |
| `Go to {name}`      | Fits the view to it                                                                                                                                         |
| `Rename {name}`     | Swaps the name for a field: Enter or leaving it keeps the new name, Esc the old one; after Enter or Esc, focus is back on Rename. The card's `ROI name` too |
| `Delete {name}` (x) | Removes it, with [Undo](#undo). Focus moves to the next row's Delete, or the last one's, or the heading                                                     |

On the canvas, the card's selection is drawn solid with a light fill in its
colour; the other visible selections are dashed outlines. Hiding the
Annotations layer hides those outlines, not the card's. The section header
counts them: "2 selections · 1 shape".

GeoJSON shapes, on all platforms (`src/features/annotations/geometricAnnotationModel.ts`):

| Control             | Notes                                                                                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Import GeoJSON`    | `.geojson` / `.json` FeatureCollection, Feature or bare array of features (QuPath's export); Polygon and MultiPolygon features, other features skipped           |
| `Export GeoJSON`    | Downloads `geometric-annotations.geojson` in the `Shape coordinates` units, as QuPath reads annotations                                                          |
| `Clear GeoJSON`     | Removes all shapes                                                                                                                                               |
| `Shape coordinates` | Image pixels or Micrometres, for export and for imported features without `coordinate_unit`. Shown with an image; Image pixels on Image, Micrometres otherwise   |
| Shape rows          | Colour, visible, label, class (QuPath's classification) and polygon count, `x`                                                                                   |
| Import message      | When an import adds no shapes, the file name and the reason (not JSON, no polygons); when it skips features, how many of each (points, lines, QuPath detections) |
| Link notice         | When the share link leaves the shapes out ([`shapes`](#shareable-url): too large for the link), how many, and to export them as GeoJSON                          |

Import rules are in [Image-only and GeoJSON](./image-only-and-geojson.md).

## Cards

Cards are 360 px wide and stack at the top left of the canvas in this order.
The stack ends above the legend and loading list at the bottom left (at least
240 px tall), and scrolls when the cards outgrow it; a card that appears
scrolls into view. While
the info drawer is open they move to its right, unless that leaves them under
300 px (a window under about 1064 px with the layer panel open): then they
stay at the left, over the drawer. Closing a card clears what it shows. Selection, Cell and Transcript cards have `Go To`, which shows what the
card is about (`zoomToBbox`). A card that closes while it holds keyboard
focus hands it to the card now in its place, or to the spatial view. In the
Selection card's tabs, the arrow keys, `Home` and `End` move between tabs.

**Which is in front.** Where the canvas is small, the info drawer, the store
structure drawer, the cards, the Embedding, Plots and Cell Query windows and,
under 860 px, the layer sheet overlap. The one last opened, pressed or
focused is drawn over the others (`data-front` on `.shell-body`, set by
`ShellLayout`; EXP-299, EXP-300): a card that appears or shows another cell
(unless focus is in a window or drawer, as when a row of Cell Query opens
its cell's card), a window or drawer that opens, the sheet expanded, or a
press or Tab into any part of one. So keyboard focus never lands on a control another covers,
and a press on what shows of a covered one brings it forward.

| Card                     | Shown when                                                    | Close                                       |
| ------------------------ | ------------------------------------------------------------- | ------------------------------------------- |
| Selection (the ROI name) | A selection is drawn or chosen (cells, spots, Visium HD bins) | `Close selection` (the selection stays)     |
| New shape                | Box or Lasso selection is on, on an image                     | `Stop drawing`                              |
| Cell, Spot or Bin        | A cell, spot, bin or Visium HD cell is clicked                | `Clear selected cell` (or spot, bin)        |
| Transcript               | A transcript or density bin is clicked (pinned)               | `Clear pinned transcript`                   |
| Magic Lens               | The Magic Lens tool is on, or `Summarise View` ran            | `Turn off Magic Lens` or `Clear Magic Lens` |

### Selection

The card shows one selection from Annotations › Selections: the one drawn
last, or the one chosen there. Under the name, "6,229 cells · 943,210 µm²"
(count and area), or what is running ("Querying genes"). Xenium reads at most
50,000 cells of a selection and Visium HD 50,000 bins; one with more inside
shows "50,000+". Other platforms read every cell inside. Then `ROI name`, which
renames the selection, and, for cells, `Save ROI`, which adds the
selection as an annotation and colours by annotations; a selection cut at
50,000 cells is saved as "{name} (first 50,000 cells)". `Delete` (after the
exports) removes the selection, with [Undo](#undo); closing the card keeps it
in the list. Areas are in µm², or "units²" for a SpatialData dataset whose
units are unknown, as its scale bar and tooltips are. A box holding no bin
gives its tier's bin size, never 0. `Export Transcripts` is offered only
where transcripts are read: Xenium, and Atera's selected genes. There,
`View in 3D` (before the exports) shows the selection's transcripts in the
[3D selection view](#3d-selection-view).

| Tab                         | Contents                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Genes                       | Genes ranked as Enriched or Most abundant, with % of cells expressing inside and outside (see [Genes tab](#genes-tab))                                |
| Cells (Spots, Bins)         | Cells, mean transcripts and mean area where the cells carry them (not on AnnData-backed platforms); for bins, the count, bin size and in-tissue count |
| Transcripts (or Expression) | `Summarise Transcripts`: Magic Lens over the selection (D14). Expression where the lens counts UMIs or values                                         |

#### Genes tab

Phase 15.4-B (`src/features/roi/roiEnrichmentModel.ts`,
`src/features/roi/RoiPanels.tsx`). Up to 20 genes, each with a bar, the share
of cells (spots, bins) expressing it inside and outside, and its mean per
cell inside; under Most abundant also its count and share of all counts.

| Control                                  | Notes                                                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `Enriched` / `Most abundant`             | Enriched (the default) ranks by log2 fold change over the cells outside, shown as "+2.4"; Most abundant by count inside |
| `Min % of cells` (spots, bins)           | Any, 5%, 10% (default), 25% or 50%: leaves out genes expressed in fewer of the cells inside, under either sort          |
| A gene's name (`Colour cells by {gene}`) | Makes it the only selected gene and sets `Cell color` to Gene expression; pressed while it is selected                  |

The line above the list says what the selection is compared with: "Compared
with 503 cells outside", "Comparing with … outside…" while that reads, or
"No comparison: …" when no sampled cell is outside the selection or the read
failed. Until there is a comparison, Enriched lists by count.

Method:

- **Inside.** The selection's cells, read as for the old top genes: a
  32-cell preview first, then up to 10,000 cells (an even sample when there
  are more); Visium HD reads the selection's first 50,000 bins in grid order,
  and past that the heading says "50,000 sampled". Values are as the matrix
  stores them: counts for Xenium, Atera and Visium HD, and `X` for H5AD,
  Visium and SpatialData, which may already be normalised, log-transformed or
  scaled. A scaled matrix's negative values count in sums and means. A table
  with several matrices reads the one chosen under `Gene selection`, and the
  heading names it ("Top ROI genes in /raw/X"); choosing another reads a
  selection again.
- **Outside.** One reference sample per dataset: 8 runs of 64 consecutive
  cells (or loaded bins) spread evenly through the dataset's list, which is
  in matrix row order, so each run reads about one chunk. Those inside the
  selection's box or lasso are left out, and the rest are the comparison.
  Xenium reads the whole sample after loading, with the ROI warm-up, so a
  selection's comparison comes from the cache; other platforms read it with
  the first selection. Where the Zarr matrix has no cell-major arrays, as on
  the Xenium demo, the warm-up reads the sample from `cell_feature_matrix.h5`
  by range, unless its host ignores Range; once read, the comparison for a
  37,000-cell box took 91 ms.
- **Mean per cell** is the sum over the sampled cells divided by their
  number, so cells without the gene count as 0. **% of cells** is the share
  with a value above 0.
- **log2 fold change** = log2((mean inside + 0.1) / (mean outside + 0.1)). The
  pseudocount of 0.1 per cell keeps genes absent outside finite and damps
  genes with a few counts in a small selection; the minimum % filter does
  the rest. Ties go to the higher mean inside. A mean below 0, as a scaled
  matrix gives, is taken as 0, so a gene high inside and below average
  outside ranks by its mean inside.
- This ranks genes for a look; it is not a test. There are no p-values, the
  reference is a fixed sample of up to 512 cells, and neighbouring cells are
  not independent. Use exported cells for a proper differential expression
  analysis.

Exports: `{name}` in a file name is the selection's name with its letters and
digits in any script, accents on Latin, Greek and Cyrillic letters dropped;
other scripts keep the marks that are part of their letters (`がん`, `हिन्दी`). `Export GeoJSON` (`{name}-roi.geojson`:
the selection's polygon with its name in `name`, as QuPath and Import GeoJSON
read it, and `objectType` `annotation`; the dataset URL, without a presigned
URL's signature; the cell or barcode count and the time of export,
`exported_at`, in UTC; `hit_cell_limit` is true when Xenium stopped at 50,000
cells), `Export Cells` (`{name}-cells.csv`:
the cells read, so up to 50,000 on Xenium and every cell elsewhere),
`Export Transcripts`
(`{name}-transcripts.csv`, up to 100,000 transcripts; Xenium, and the selected
genes on Atera; drawing or choosing another selection stops it, as `Clear`
does), or for Visium HD `Export Barcodes`
(`{name}-barcodes.csv`, up to 50,000 bins).

In these CSVs and `annotations.csv`, a field that starts with `=`, `+`, `-`,
`@`, a tab or a line break and is not a number gets a leading `'`, so a
spreadsheet shows it as text rather than running it as a formula. Cell IDs,
labels and gene names come from the dataset or an imported file, so any of them
could hold a formula. Negative coordinates stay numbers. Importing the file as
annotations drops the `'` again (`src/utils/csv.ts`).

On an image, Box and Lasso selection draw GeoJSON shapes: the New shape card
names the next one (`Shape name`), and a finished shape joins the Annotations
section; no cell or gene queries run.

### Cell, Spot or Bin

A click on a cell, spot or bin selects it and opens this card. A click on a
nucleus selects its cell. The selection is marked over the canvas in the
highlight colour: its outline when its boundary or bin is drawn, otherwise a
ring around the point. Esc on the canvas, or closing the card, clears it.

- Cell (`src/features/cells/CellInfoPanel.tsx`). Xenium: ID, position,
  transcripts, nuclei, segmentation, annotations, shape metrics (area,
  diameter, eccentricity, axes, perimeter, circularity), and a "Z-axis
  transcripts" histogram. Visium, H5AD, SpatialData: ID, annotations (when it
  has any) and `obs` values ("Observations"); a Visium spot's barcode is its
  ID. Areas there are in "units²" where a SpatialData dataset's units are
  unknown. Each annotation is a chip that wraps a long class name rather
  than cutting it. While
  `Nucleus boundaries` is on, each of the cell's nuclei in view adds a
  `Nucleus` row (`Nucleus 1`, `Nucleus 2`, … for several) with its area and
  circularity (`CellNucleusRows.tsx`); Atera rows follow the observations.
  Numeric `obs` values below 10 keep four significant digits (`0.0123`), and
  one decimal from 10 up. Then a "Gene expression" list for the cell with a
  search filter (`CellGeneExpressionList.tsx`): each gene's count and share of
  the cell's total (`<0.1%` for a share that rounds to 0); a stored NaN or
  infinite value is left out of the list, the total and the shares. Where the
  table has several matrices, the list is of the one chosen under
  `Gene selection`, and its total reads "{n} in /raw/X", its path, not
  "counts".
- Bin, Visium HD (`src/features/cells/GridCellInfoPanel.tsx`): barcode, bin
  size, tissue, array row/column, image pixel position; cell assignment from
  `barcode_mappings.parquet` (for 8 and 16 µm bins, the cell holding most of
  the bin's 2 µm bins, how many, and how many cells the bin touches);
  selected-gene score; and a bin expression profile
  with `Load Bin GEX` / `Refresh Bin GEX` and a gene filter.
- Cell, Visium HD segmentation boundary
  (`src/features/cells/BoundaryCellInfoPanel.tsx`): cell ID, annotation,
  segmentation, vertices (a closed ring's closing point is not counted, here
  or in the tooltip), area, the cell's nuclei in view, selected-gene score and
  `Load Cell GEX`. Expression is read by bins, so at 8 and 16 µm the score and
  the profile are the cell's share of its bins' counts, by the share of each
  bin's 2 µm barcodes it holds. Zooming across the level-of-detail threshold
  does not read a selected cell or bin again.

### Transcript

The pinned transcript: gene, ID, FOV (not on Atera), cell, QV, X/Y, Z,
nucleus overlap and type. A pinned density bin shows its count, total, level,
source, bin size, selected and hidden counts, and its top genes.

### Magic Lens

"Move the cursor over the tissue…" while the cursor lens waits; then the scope,
transcripts (or UMIs), cells (or bins, or Visium spots), gene count,
selected-gene count and the top 8 genes with bars
(`src/features/roi/RoiPanels.tsx`). Transcripts are left out where the lens
cells have no transcript count (H5AD, Visium and SpatialData tables), and a
gene count cut at 10,000 shows as "10,000+". With the cursor lens
on, a circle and a compact summary also follow the mouse
(`src/components/viewerMagicLensOverlay.tsx`).

## Embedding Panel

The Embedding panel (UMAP, t-SNE or the dataset's `obsm` views) opens from
`Embedding` in the top bar and closes with `Close embedding` or Esc
(`src/features/shell/EmbeddingWindow.tsx`). In a field of this, Plots or
Cell Query, the first Esc leaves the field and the second closes the window,
as in the info drawer. It sits at the top right of the
canvas, 360 × 400 px at first; the grip at its bottom left (`Resize the
embedding panel`) resizes it by dragging or with the arrow keys, from 280 ×
260 px up to the canvas, and the plot redraws at its new size. The grip's
description is the size ("360 by 400 px"), announced again after each change.
`Dock the embedding beside the view` (two columns, `aria-pressed`, beside
Move in its title bar) docks it as a column at the canvas's right edge, its
full height: the view (the main view and any panels beside it) narrows by
its width, so the embedding covers nothing. Docked, it has no Move button,
and its grip (`Resize the embedding panel`, described "380 px wide") sets
only its width, leaving the view at least 320 px; the Plots and Cell Query
windows open to its left, over the view. Pressed again, it floats where it
was. Under 860 px there is no Dock button, and a docked embedding spans the
canvas as the others do. The link keeps it (`panel=embedding,embedding-docked`).
Dragging its title bar moves it anywhere over the canvas; a press that moves
less than 3 px leaves it in place. The ⠿ button beside Close (`Move the
embedding panel`) moves it 20 px per arrow key, and its description is the
place ("12 px from the top, 12 px from the right"), announced again after
each move, saying where the panel is drawn. Every panel stays inside the
canvas at its full size where the canvas has room, so one in a place without
room slides toward the canvas's left or top edge. Resizing from the grip
keeps the panel's top right corner where it is drawn. A moved panel keeps
its distance from the canvas's top right, no longer follows the other
panels' widths, and keeps its place while closed. The panel last clicked or
focused is drawn over the others. Under 860 px it spans the canvas and does
not move. Opening the panel moves focus to `Close embedding`, and closing it
returns focus to `Embedding` (or, under 860 px, the `Panels` menu's
button).

| Control                                                   | Notes                                                                                                                                                            |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Embedding view`                                          | Dataset options (H5AD/SpatialData `obsm` keys) or UMAP / t-SNE. A view picked but not loaded stays picked, and the plot keeps the loaded one until Load          |
| `Load Embeddings`                                         | Loads the projection. On Visium HD a bin-size switch drops it, since it names that bin size's bins                                                               |
| Scatter plot (`src/features/analysis/EmbeddingPanel.tsx`) | Up to 120,000 points; coloured by annotation when active; ROI members yellow; selection pink. Click selects the nearest cell or bin and centres the spatial view |

## Plots Panel

The Plots panel plots the selected genes by the classes of one annotation
set, with the active selection as one more group, by the saved
selections, or, with a collection open, by its datasets: a dot plot, a
violin plot or a group-mean heatmap ([plan 22](plan/phases/22-plots-panel.md);
`src/features/plots/`, `src/features/shell/PlotsWindow.tsx`). It opens from
`Plots` in the top bar and closes with `Close plots` or Esc. It sits at the top
right of the canvas, 480 × 420 px at first, or to the left of the Embedding
panel when that is open. Where the canvas has no room there, it opens at its
full size as far left as it fits, over the Embedding panel and in front of
it, rather than narrower. Its grip resizes it from 320 × 280 px up to the
canvas, and its title bar and `Move the plots panel` move it, as the
Embedding panel's do.

| Control               | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Plot`                | `Dot plot`, `Violin`, `Heatmap`, `Neighbourhoods` (which classes sit next to which, below) or `Gene vs gene` (one gene against another, below), kept in the link as `plot=`. Switching reads nothing again                                                                                                                                                                                                                                                                                                                                                                                |
| `Group by`            | Under `Loaded`, the sets loaded in Cells › Clusters, as the lists there group them: the dataset's set, each imported file's sets, and selections kept with `Save ROI` ("Loaded annotations"). Under `In the dataset`, the dataset's other sets, read for the plot alone. Then `Selections`, every saved selection as a group. Under `Collection`, `Datasets`: each dataset of the open collection, when it has two or more (below). The default is the loaded dataset set, else `Selections`, else graphclust or the dataset's first set, else `Datasets`                                 |
| `Scale`               | `log1p` or `As stored`. `log1p` is the default when every value read is a whole number, as counts are; it is off when the matrix holds negative values, which look scaled                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Colour`              | Dot plot and heatmap. `Shared across genes`: one range for every mean. `Per gene`: each gene from its lowest to its highest mean, like Scanpy's `standard_scale='var'`, so a gene with the same mean in every group takes the lowest colour. Shared starts at 0 unless a mean is lower                                                                                                                                                                                                                                                                                                    |
| `Gene order`          | Every plot. `As listed`, the default: the gene chips' order. `Diagonal`: each gene moves to the group where its mean is highest, while the groups keep their order (below). Not kept in the link, as `Colour` is not                                                                                                                                                                                                                                                                                                                                                                      |
| `Include zeros`       | Violin, on by default: every cell, with the cells at 0. Off: only the cells expressing the gene, which the axis caption says                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Radius`              | Neighbourhoods: cells whose centres are this close or closer are neighbours, 20 µm at first ("units" where the dataset's scale is unknown). Applies on Enter or when the field loses focus                                                                                                                                                                                                                                                                                                                                                                                                |
| `Shuffles`            | Neighbourhoods: how often the classes are shuffled among the cells to find the pairs expected by chance: 100 at first, then 200, 500 or 1,000 (up to 200 on a compact device)                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Value`               | Neighbourhoods: `Z-score`, or `log2(observed / expected)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `X gene`, `Y gene`    | Gene vs gene: the genes along the bottom and up the side, from those selected in Cells › Genes; the first two at first. Only these two are read                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Gate                  | Gene vs gene: `{gene} from` and `{gene} to` for each gene, in the matrix's stored values (counts), bounds included; an empty field leaves that side open. Dragging a box on the plot fills them; a box reaching the plot's edge leaves that side open; a click clears them. The line under them says how many cells are inside                                                                                                                                                                                                                                                            |
| `Save As Class`       | Gene vs gene, with a gate: adds the cells inside it as a class of the Queries set, named in the field beside it ("Gate 1" and so on when left empty), and colours cells by annotations, as Cell Query's `Save As Class` does. The plot keeps its `Group by`                                                                                                                                                                                                                                                                                                                               |
| `Add To Query`        | Gene vs gene, with a gate: puts the gate in Cell Query as conditions on the two genes (`At least`, `At most` or `Between`; none on a gene whose sides are both open), in place of any there on those genes, and opens the window                                                                                                                                                                                                                                                                                                                                                          |
| `Show numbers`        | Swaps the plot for a table of each group and gene: cells, % expressing and the mean (dot plot, heatmap) or the median and quartiles shown (violin). It is also the plot's text alternative                                                                                                                                                                                                                                                                                                                                                                                                |
| `Cancel`, `Try again` | Stop reading genes; read again what failed or was cancelled, and look up again the saved selections whose cells could not be found. Under Neighbourhoods, stop the shuffles, and run them again                                                                                                                                                                                                                                                                                                                                                                                           |
| `Read`                | Shown when a read is over 32 MiB: reads the genes. Its title gives the size                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Export SVG`          | The plot as `{dataset}-{plot}-{set}.svg` (`dot-plot`, `violin`, `heatmap`, `neighbourhoods` or `gene-vs-gene`; `{dataset}` is the file name in the address, decoded and without its data extensions such as `.h5ad` or `.zarr.zip`; letters of any script are kept), drawn from the same model with its colours and font written out, so it looks the same outside the app. The heatmap's file is drawn from its model too                                                                                                                                                                |
| `Export PNG`          | The same drawing as a PNG at twice its size, `{dataset}-{plot}-{set}.png`. If the browser cannot draw it, a note under the plot says so                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Export CSV`          | One row per group and gene, on the plot's scale (`values` says which): cells, cells expressing, % expressing, mean, median, quartiles, minimum and maximum over every cell, and the median and quartiles of the expressing cells. Under Neighbourhoods, one row per pair of classes: the radius, unit and shuffles, each class's cells, the pairs seen and expected, their standard deviation, the z-score and the log2 ratio. Under Gene vs gene, one row per class and for the cells in none: cells, each gene's mean on the scale and, with a gate, the cells inside it and its bounds |

The dot plot has groups down and genes across, as in Scanpy. A dot's area is
the share of the group's cells expressing the gene (the key shows 20 to
100%), and its colour is the group's mean on the Gene scale palette chosen in
Cells › Genes. Hovering a dot gives the group, the gene, the cells, %
expressing and the mean. The selection comes first, in its colour, above a
dashed rule.

The violin plot has a row per gene and a violin per group, so several genes
stack as in Scanpy's stacked violin, each gene on its own value axis. Every
violin is as wide as the others at its widest and runs from the group's
lowest value to its highest. A box spans the quartiles and a line in it marks
the median. Sparse genes show a wide base at 0 with Include zeros on. Rows are
taller with three genes or fewer. Hovering a violin gives the cells, %
expressing, the median and the quartiles. The selection comes first, left of
a dashed rule.

The heatmap has groups down and genes across, each tile coloured by the
group's mean as the dot plot's dots are; groups with no cells are blank. It
is drawn on a canvas so that hundreds of classes stay quick, with the labels
as text beside it and the colour bar under it. Hovering a tile gives its
numbers.

`Neighbourhoods` shows which classes of the `Group by` set sit next to which
([plan 33](plan/phases/33-neighbourhood-analysis.md);
`src/features/neighbourhood/`). It reads no gene. Classes run down and
across; each tile is the pair's z-score, or log2 of the neighbour pairs seen
over those expected (one pair added to each), on a scale from blue (fewer
than by chance) through grey (as by chance) to red (more), symmetric about 0
at the largest value shown. Hovering a tile gives the pairs seen and
expected, the z-score and the log2 ratio. The status line says
"Neighbourhoods of 24 classes of graphclust", or how far the shuffles are.

- Two cells are neighbours when their centres are within `Radius` of each
  other, the edge included. For classes A and B, the pairs seen are the
  neighbour pairs from an A cell to a B cell, each pair counted both ways,
  so a pair of A cells counts twice, as squidpy's `nhood_enrichment` counts
  them. The classes are then shuffled among the cells that have one, and the
  pairs counted again; expected is the shuffles' mean, and the z-score is the
  pairs seen less expected, over the shuffles' standard deviation. Tiles
  where the shuffles never varied are blank. The shuffles are seeded, so the
  same classes and radius give the same matrix.
- On the Xenium demo's graphclust classes at 20 µm the pairs equal
  squidpy's, and the z-scores differ from squidpy's as much as squidpy's
  differ between two seeds (about 2%).
- The set's shown classes count, up to 100; hidden classes, classes past
  100 and cells in no class take no part, with a note. A cell in several
  classes counts in each. The selection is left out, as it overlaps the
  classes, and `Group by` › `Datasets` is not offered: the cells of
  different datasets are not in one space. Cells placed by a UMAP or other
  embedding have no neighbourhoods.
- The pairs are worked out in the panel's own worker and kept for the radius,
  so changing the set, `Shuffles` or `Value` finds no pairs again. A device
  holds up to 40 million pairs (16 million on a compact one, 80 million on
  a large one), 4 bytes each; past that the panel says how many pairs the
  radius makes and asks for a smaller one. On the Xenium demo, 20 µm makes
  14.5 million pairs, found in about 1 s, and each shuffle takes about
  60 ms: 100 shuffles in about 8 s.

`Gene vs gene` plots one selected gene against another, a point per cell,
coloured by the `Group by` set's classes
([plan 35](plan/phases/35-expression-gating.md);
`src/features/plots/plotScatter.ts`, `scatterPlot.ts`, `ScatterFigure.tsx`).
It is for gating: finding the cells above or below values of two genes,
such as CD3E and CD8A, and saving them as a class or as Cell Query
conditions. The status line says "CD8A against CD3E by leiden".

- Every cell of the matrix is a point; a cell with nothing stored for a
  gene is at 0. The points are counted into a grid of 2 px squares, each in
  the mean colour of its cells' first classes and more opaque with more
  cells, so a million cells draw at once and no class hides another by
  being drawn last. Cells in no shown class are grey (`No class` in the
  legend). Counts fall on a lattice of whole numbers; with few squares
  filled they are drawn 4 or 6 px across.
- `Scale` applies to the axes as for the other plots. The gate is on the
  stored values whatever the scale, as Cell Query's conditions are, so a
  gate and its conditions match the same cells.
- The selection is not coloured, as it overlaps the classes; a cell in
  several classes takes its first class's colour and counts in each in the
  table. `Group by` › `Datasets` is not offered. Without a class set every
  cell is grey.
- Both genes and the bins stay in the panel's worker: on the Xenium demo,
  SNAP25 and AQP4 read in 0.24 s (2.1 MiB) and their 1.4 million cells bin
  in about 0.1 s; a gate counts in a few tens of milliseconds.

`Gene order` › `Diagonal` moves each gene to the group where its mean, on the
plot's scale, is highest, so a marker panel reads as a diagonal; in the violin
the genes are rows, so the rows move. The groups keep the legend's
order (or the collection's, or the selections list's), so numbered clusters
stay in number order. Genes whose highest group is the same keep the chips'
order, and a tie goes to the earlier group. The selection is no gene's highest
group, as its cells are in the classes too. A gene still being read, one that
failed, and one with the same mean in every group go last, in the chips'
order. The plot's description ends "Genes are ordered by the group where their
mean is highest."; `Show numbers` and `Export CSV` follow the order. Nothing is
clustered ([plan 22](plan/phases/22-plots-panel.md#diagonal-gene-order)).

What it plots:

- Up to 32 selected genes, in the order of the gene chips (or by the group
  where each is highest, under `Gene order` › `Diagonal`), each on its own;
  `Combine genes` does not apply. More are left out, with a note.
- The set's shown classes in the legend's order and colours: up to 60 in the
  dot plot and violin, 500 in the heatmap. Hidden classes are left out, with
  a note saying how many; hide some to plot others.
- The active selection as an extra group, named and coloured as in the
  Selection card. Its cells stay in their classes too, so it overlaps them.
  A Xenium selection that stopped at 50,000 cells is those cells, with a note.
- For a set under `In the dataset`, every class of the set, read for the plot
  alone: the map's colours, the legend and Clusters' set do not change. Its
  classes take the colours the dataset stores, else the palette from its
  start. They cannot be hidden, so past the class limit a note suggests the
  heatmap, or loading the set in Clusters to choose classes. Loading the same
  set in Clusters moves the panel to the loaded set, which follows the legend.
  One such set is kept at a time.
- Under `Group by` › `Selections`, every saved selection in Annotations ›
  Selections instead, in the list's order and colours. Unchecked selections
  are left out, with a note. Each selection's cells are looked up once, as
  the Selection card does for the active one, and again only when its outline
  changes; the plot waits for all of them. A cell in two selections counts in
  both. A selection whose cells cannot be found is left out, with a note, and
  is looked up again when `Selections` is chosen again or on `Try again`.
- Under `Group by` › `Datasets`, each dataset of the open collection as one
  group of all its cells, in the collection's order and named as in the
  bar, so the plot has the genes across and the datasets down (the
  [collection's plots](dataset-collections.md#plots-across-datasets)). Each
  dataset's genes are read from its own matrix, the one chosen under
  `Gene selection`, and datasets join the plot as they are read ("Reading 5
  of 12 datasets"). The read budget below applies to each dataset, and one
  `Read` reads every dataset waiting for it. Notes name the datasets not
  plotted and why, and the genes a dataset lacks, whose places stay blank.
  The selection is no group here, and files are named after the collection
  (`{collection}-dot-plot-datasets.svg`).

Method:

- Every cell of the dataset counts, not only those in view, so the plot does
  not change as the view moves. Nothing is sampled.
- Values are what the matrix stores: counts for standard Visium and MERSCOPE,
  counts or a protein run's mean intensities for CosMx, whatever `X` holds
  for AnnData. Nothing is normalised by library size. A
  table with several matrices plots the one chosen under `Gene selection`,
  read afresh for each, and names the values by its path ("Mean /raw/X") in
  place of a guess of counts; a gene it lacks says "{gene} is not in {matrix}."
  in the panel.
  log1p is taken of each value before the mean, the quartiles and the
  violin's shape.
- Quartiles and medians are interpolated between the two values either side,
  as numpy's default is, on the scale shown. They count the cells without a
  stored value as 0, unless Include zeros is off.
- A violin's shape is a histogram of the group's values on 128 steps of the
  gene's range, smoothed with a Gaussian kernel whose width follows Scott's
  rule, as scipy's `gaussian_kde` behind seaborn's and Scanpy's violins does.
  The kernel is reflected at the ends, so a spike of zeros keeps its size.
- "% expressing" is the share of a group's cells with a stored value above 0,
  as in the Selection card, shown to one decimal: a share above 0 that would
  round to 0% reads "<0.1%", and one below 100 that would round to 100% reads
  ">99.9%". The CSV keeps the number. A group's mean counts its cells without a stored
  value as 0.
- A cell that two classes of an imported set both list counts in both, and
  IDs that match no matrix row are left out; a note says how many of each.
- A stored NaN or infinite value is left out with its cell: that gene's
  cells, means, quartiles and violin count only the other cells, and a note
  says how many values were skipped in which gene.
- The plot compares nothing statistically: there are no tests, p-values or
  rankings between groups ([Phase 15](plan/phases/15-interface-redesign.md)'s
  non-goal).

Where the values come from:

- Standard Visium, MERSCOPE, CosMx, and `.h5ad` files whose `/X` is read whole at
  load (files up to 300 MiB, and larger ones whose `/X` decodes to 300 MiB or
  less): the matrix in memory, so the panel reads nothing more.
- Xenium: each gene's slice of the feature-major `cell_features` in
  `cell_feature_matrix.zarr.zip`. A Xenium output without that file fails
  with a message naming it.
- Atera: each gene's column of the CSC matrix, the columns the expression
  overlay reads.
- AnnData read over HTTP (references, Icechunk, AnnData Zarr, and `.h5ad`
  files whose `/X` is sliced per request) and SpatialData tables: a CSC `X`
  reads each gene's column; a dense `X` reads every chunk that holds the gene,
  or for an `.h5ad` all of it in bands of whole cells; a CSR `X` reads all of
  `X` in batches of rows, whichever genes are asked for.

Before reading, the panel works out the size of the values and indices the
read decodes (plan 22-D7). The download is often much smaller: the CSR table
of the SpatialData Visium example is 227 MiB of values but 16 MB to
download.

- Up to 32 MiB, it reads at once.
- From 32 to 256 MiB, it says the size and why ("The matrix is stored by cell
  (CSR), so any gene reads all of it."), and waits for `Read`. A later read
  no larger than one read with `Read` starts at once, so adding genes to a
  CSR matrix asks once.
- Over 256 MiB, the cell profile budget for dense Zarr, it says the size and
  why, and reads nothing. Genes already plotted stay.

Gene values are kept in the panel's worker, up to 128 MiB, so changing
`Plot`, `Group by`, `Scale`, `Colour` or `Include zeros` reads nothing again;
a new gene is read once. While the worker groups the genes anew for another `Group by`, hidden
class or selection, the panel says "Grouping the cells…". The worker works out the quartiles and the violins'
shapes with the means, for up to 64 groups (the heatmap's longer lists get
means only).
Xenium's 1.4 million row IDs go to the worker as the integers the matrix
stores and are made text there, off the page's thread.

## Cell Query Panel

The Cell Query panel finds cells by their classes and values and lists them
in a table ([plan 23](plan/phases/23-cell-query.md); `src/features/query/`,
`src/features/shell/QueryWindow.tsx`). It opens from `Query` in the top bar
and closes with `Close cell query` or Esc. It sits at the top right of the
canvas, 520 × 460 px at first, to the left of the Embedding and Plots panels
when they are open, or as far left as it fits over them, as Plots does. Its
grip resizes it from 360 × 300 px up to the canvas,
and its title bar and `Move the cell query panel` move it, as the Embedding
panel's do. Its status line says how many cells match
("1,234 of 56,789 cells match"). It is offered on every platform with cells
or spots but Visium HD, whose bins are not listed one by one.

| Control                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Add condition`             | Adds a condition on a column. Under `Cell`, the overview's own values where the platform has them (`Transcript count`, `Cell area` in µm², `Nucleus count`, `Segmentation`). Under `Classes`, the sets Plots' `Group by` lists: the loaded sets, the dataset's other sets (read for the query alone, leaving the map and Clusters as they are), and `Selections`. A condition on a dataset set keeps matching when Clusters loads that set or moves on to another, read for the query alone where needed. Under `Genes`, the genes selected in Cells › Genes that the matrix holds (with none selected, a note says where to choose them). Under `Metadata`, the metadata tracks. Under `Neighbourhood`, `Distance to a {set} class` for each set under `Classes` (below), where the cells are placed in space. Under `Image`, each fluorescence channel's `{channel} mean` and `{channel} % above {threshold}`, measured under every cell (below); an RGB image, or one that cannot be measured yet, lists a note instead |
| Comparison                  | Classes: `Is one of` or `Is not one of` the classes ticked below. Numbers: `Between`, `At least` or `At most`, with `From` and `To` fields that apply on Enter or when they lose focus. A number condition starts at the column's whole range; a gene's at `At least` 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Classes                     | A tick per class with its count of cells on the map (as Clusters counts them, so Visium spots off the tissue are left out), under its current name; a search field over 12 classes. Up to 200 are listed at once; search for the others. A class condition with nothing ticked is left out until something is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Distance classes            | A distance condition's classes, ticked as above; the label names them ("Distance to Cluster 14 (graphclust)"). Ticking another class measures again. The condition starts at `At most` 20 µm, "within 20 µm of", and is left out until a class is ticked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Colour Cells`              | A distance condition's: adds every cell's distance as a metadata track, "Distance to Cluster 14 (graphclust), µm", and colours the cells by it. Saving the same distance again replaces the track; Annotations › Metadata tracks removes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Remove the condition on …` | The × beside a condition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Resolution`                | An image condition's pyramid level, by its µm per pixel and the size of its tiles (`0.85 µm/px, 172 MiB (default)` for the Xenium demo's DAPI). For an OME-Zarr image the size is its chunks decoded, `up to` what is read, as stored chunks are compressed. Level 2, or the coarsest of an image with fewer levels, is the default. A finer level reads more and takes longer. Changing it measures again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Threshold`                 | `% above` only: the pixel value that counts as above, in the image's units, drawn as a line on the channel's histogram. It starts at Otsu's threshold on the pixels auto-contrast samples, leaving out zeros (2,188 for the Xenium demo's DAPI). Applies on Enter or when the field loses focus, and measures again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Radius`                    | Image conditions where the cells have no area (MERSCOPE, SpatialData, AnnData other than Visium): the radius of each cell's disc, 5 µm at first. Changing it measures again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Measuring                   | `Measuring DAPI… 42%` with `Cancel` while a channel is measured; `Measure` starts it again after `Cancel` or a failure. A read over 1 GiB (for OME-Zarr, chunks decoded) waits for `Measure` ("Measuring DAPI reads 1.6 GiB."); one over 8 GiB is refused, suggesting a coarser resolution. A table column no condition uses shows the same line below the conditions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `Read`                      | Shown with genes whose read is over 32 MiB ("Reading CD3E reads about 640 MiB of the matrix, uncompressed."): reads them, and later genes of up to that size for the dataset without asking. A read over 256 MiB is refused, as in Plots                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Class name                  | The name `Save As Class` gives; "Query 1", "Query 2" and so on when left empty                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Save As Class`             | Adds the matching cells as one class of a set named Queries, ahead of the other classes, and colours cells by annotations, as `Save ROI` does. Cells in another shown class keep its colour; hide the other sets in Clusters to see the matches alone. Plots can group by the class, and `Export Annotations` includes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Export CSV`                | Every matching cell with the table's columns, in the table's order: `cell_id`, then each column (units in the header, numbers as stored). The file is `{dataset}-cell-query.csv`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `Add column`                | Shows another column in the table. Columns added this way have a `Remove the … column` button in their header; a condition's column stays while the condition does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Picture`                   | `No pictures`, or a picture of each cell 20, 40 or 80 µm across. 40 µm when the dataset has an image (80 µm for Visium spots, 55 µm across), no pictures when it has none; the choice stays when the dataset changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Table                       | A row per matching cell, with its picture, its ID and a column per condition and added column. The header buttons sort, ascending then descending; cells without a value come last either way. The sort ends when its column leaves the table, and follows a condition whose column changes, as an image condition's does with its threshold, level or radius. Clicking an ID selects the cell, opens its card and moves the view to it. Arrow keys, Page Up, Page Down, Home and End move between rows. Tab enters the rows at the active one, or the nearest drawn row while it is scrolled away, and leaves the table. The body is at most 8 million px tall, since browsers stop laying out an element at 17.9 to 33.5 million px: past about 111,000 rows with pictures, or 285,000 without, the scroll bar spans every row and each pixel of it moves more than a pixel of rows                                                                                                                                      |

How it matches:

- Every cell of the dataset counts, not only those in view.
- Conditions combine with AND; the classes ticked in one condition combine
  with OR. A cell that two classes list is in both, so `Is not one of`
  leaves it out if either is ticked.
- A cell in no class of the set never matches `Is one of`, and always
  matches `Is not one of`, whatever is ticked.
- A cell with no value for a number column never matches a number condition,
  even over the whole range.
- A column is read the first time a condition, table column or sort uses it,
  and kept for the dataset. A read that failed is tried again once nothing
  uses the column and something uses it again. A table column that is still
  being read keeps the window busy; one that failed says why under the
  conditions, and the CSV leaves it out. The columns and the matching live in the panel's
  worker, so a million cells match and sort off the page's thread; edits wait
  250 ms before matching. The table reads the values of the rows in view, 64
  rows at a time.
- Imported cell IDs that are not on the map are left out, with a note.
- A condition on a column the dataset does not list, such as one from another
  dataset's link, says so and is left out.

How gene columns work ([plan 35](plan/phases/35-expression-gating.md)):

- A gene's value is what the matrix Cells › Genes reads stores for the cell
  (counts on Xenium and Atera), not log1p. A cell the matrix lists with
  nothing stored is 0; a cell the matrix does not list has no value and
  never matches. The range under the bounds is the gene's lowest to highest.
- Genes are read with Plots' reader and budget, once per gene for the
  dataset; genes needed together are read together, so a CSR table is
  scanned once for them. Their values are placed on the cells in the
  panel's worker. On the Xenium demo, SNAP25 and AQP4 read in one 2.3 s
  read and matched in 0.7 s while the dataset was still loading.
- A condition from a link keeps its gene whether or not it is selected; it
  waits for the gene list, and says so if the matrix has no such gene. The
  link names the gene in the column (`gene:{name}`).

How distances work ([plan 33](plan/phases/33-neighbourhood-analysis.md)):

- A cell's distance to classes is from its centre to the centre of the
  nearest other cell in any of them, in the dataset's length unit. A cell in
  one of the classes measures to the next cell of them, never to itself. A
  cell with no such other cell gets no value and never matches.
- The distances are worked out in the panel's worker from the overview's
  positions, sent once per dataset with the first distance: every cell of
  the Xenium demo to Cluster 14's 54,939 cells in about 0.4 s. The range
  under the bounds is the distances' lowest to highest.
- A distance column needs cells placed in space: datasets drawn by a UMAP or
  other embedding do not list it. The link keeps the set and classes in the
  condition's column (`near:{set}:{classes}`).

How image columns work ([plan 26](plan/phases/26-image-channel-conditions.md)):

- Each cell is a disc centred on its position, as large as the cell's area
  where the platform gives one (Xenium, Atera, standard Visium spots), or of
  the condition's `Radius`. The disc is round in micrometres, so on an image
  whose pixels are not square (an OME-Zarr with a different y scale) it
  covers an ellipse of pixels. A pixel counts when its centre is inside the
  disc; a pixel inside several discs counts for the cell whose centre is
  nearest relative to its radius, so neighbours do not share pixels. Cell
  outlines and label masks are not used.
- `{channel} mean` is the mean of the cell's pixels in the image's own units
  (0–65,535 for 16-bit). `{channel} % above` is the share of them at or
  above the threshold, 0–100. Both come from one pass over the channel.
- Every cell is measured, at one pyramid level. The label and the CSV header
  name the level (`DAPI mean (0.85 µm/px)`), with the z plane of a z-stack
  and the radius where they apply; the same channel at another level is
  another column. On the Xenium demo, DAPI at the default level reads
  180 MB and takes about 20 s; at 0.43 µm/px, 646 MB and one to two and a
  half minutes.
- The count waits for the measurement. Up to three channels are measured at
  a time; columns of a fourth are listed but cannot be added until a
  channel is no longer used.
- Cells with no pixel get no value, never match, and a note says how many
  there are: those outside the image, and at a coarse resolution or a small
  radius those whose disc holds no pixel centre or whose pixels nearer cells
  took.
- NaN pixels, which mark no data in float images, are left out: a cell's
  mean and "% above" count only its pixels with data, and a cell with none
  gets no value.
- Measuring reads the image's tiles in its own workers, 6 requests at a
  time, and leaves the byte-range cache as it was. An OME-Zarr image is
  read chunk by chunk instead, each chunk once, however many tiles the
  canvas cuts it into; a zipped one's chunks go into the byte-range cache
  as the canvas's do. Measurements are kept while the dataset is open, a
  few of them after their columns go. A z-stack is measured at the plane
  the canvas shows when the measurement starts.
- TIFF and OME-Zarr images are measured: Xenium, Atera, MERSCOPE,
  SpatialData, and an AnnData manifest's TIFF, OME-TIFF, QPTIFF or
  OME-Zarr image. A sharded OME-Zarr image (Zarr v3 shards) fails to
  measure with a message, and RGB images are not measured.

How pictures work ([plan 23-D10 to 23-D12](plan/phases/23-cell-query.md#product-decisions)):

- A picture is 64 px square, centred on the cell, in a row 72 px tall. It
  shows the canvas's enabled channels with their colours and contrast, or a
  standard Visium image, whether or not the canvas shows the image now.
- Over it, the cell's outline where the dataset has outlines; a spot's
  circle on standard Visium; otherwise a dashed ring at the cell's position,
  as wide as its area where the dataset gives one. Datasets without an image
  show the outline alone.
- Only rows in view have pictures. A row's picture is read once the table
  has stopped scrolling for 150 ms, and its reads stop when the row leaves
  the view. The outlines of the rows in view are read together, once per
  page, and kept for the dataset; a read stopped by scrolling keeps the
  outlines it found, and the rest are read when their rows come back.
- Pictures share one tile cache, with at most 6 image requests in flight in
  all, and read nothing outside their field; the canvas and minimap keep
  their own.

## Python Panel

The Python panel is a console that reads the open dataset's cells as NumPy
arrays ([plan 29](plan/phases/29-python-terminal.md), [Python
API](python-api.md); `src/features/python/`,
`src/features/shell/PythonWindow.tsx`). It opens from `Python` in the top bar
and closes with `Close the Python console` or Esc. It sits at the top right of
the canvas, 560 × 420 px at first, to the left of the Embedding, Plots and
Cell Query panels when they are open; its grip resizes it from 360 × 260 px.
It is offered where Cell Query is. Its status line gives the Python version,
or what start-up is doing.

Python (Pyodide, with NumPy only) starts the first time the panel opens, from
the app's own `pyodide/` folder: about 9 MB the first time, then from the
browser's cache. It runs in a worker and stays for the tab. The console
needs WebAssembly JSPI, so Python can wait for the data it asks for; Chrome
and Edge have it. In a browser without it the panel says the console needs
Chrome or Edge and runs nothing.

| Control      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Output       | Inputs (`>>>`, `...`), what they print, the last expression's value and tracebacks, newest at the bottom. A polite live region that keeps the last 2,000 entries; a mask prints its count ("mask: 81,394 of 1,414,155 cells")                                                                                                                                                                                                                                                                           |
| Input height | A bar between the output and the input, which share the height evenly at first: drag it, or press `Up` and `Down` on it (24 px a step), to make the input taller for functions and loops, leaving the output 120 px, or shorter; double-click it, or press `Home` or `Enter`, to share the height evenly again. The height is kept across visits                                                                                                                                                        |
| Python input | CodeMirror with Python highlighting. `Enter` runs an input that is complete and adds a line to one that is not; `Shift+Enter` always adds a line; `Up` on the first line and `Down` on the last walk the history (200 inputs, kept across visits); `Tab` completes names, attributes, column labels inside `cells["…"]` and gene names inside `cells.gene("…")`, or indents at the start of a line. A click in the input but on no line, as below the last, puts the cursor at the end of the last line |
| `Run`        | Runs the input, as `Enter` does                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Stop`       | Stops the input running. Where the page is cross-origin isolated (development and preview servers) it raises `KeyboardInterrupt` and keeps the variables; elsewhere, as on GitHub Pages, it starts a new Python and the output says the variables were lost                                                                                                                                                                                                                                             |
| `Pick Point` | Arms one click on the canvas, which writes that point's `(x, y)` in µm into the input at the cursor; the canvas says so at its top. Pressed while armed; press again to cancel                                                                                                                                                                                                                                                                                                                          |
| `Open File…` | Puts a `.py` or text file's code in the input at the cursor; dropping a file on the console does the same. Nothing runs until `Enter` or `Run`; the output notes the file and its lines. Up to 1 MB                                                                                                                                                                                                                                                                                                     |
| `Clear`      | Clears the output; the variables stay                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Try Again`  | After start-up failed, starts Python again                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Python API   | Opens the [Python API](python-api.md) guide on GitHub in a new tab: what `cells`, `rois`, `view` and the drawing functions do                                                                                                                                                                                                                                                                                                                                                                           |

- Columns, genes and positions are read the first time code uses them,
  through the readers Cell Query and Plots use, and kept in Python until the
  dataset or its cells change. Gene reads keep Plots' budget: above 32 MiB
  `cells.gene` raises `ReadTooLarge` until called with `allow_large=True`, and
  above 256 MiB it refuses.
- `color`, `highlight`, `show` and `others` draw layers on the canvas
  ([Python API](python-api.md#drawing)), once per input when it ends. The
  legend lists them first, under _Python_, each with a swatch or ramp, its
  count and a `Clear` button (`×`, 24 px); `show()` adds a "Shown: n of m"
  row whose button shows every cell again. A line under the list says whether
  other cells are faded or hidden. Hidden cells and their outlines are not
  drawn, hovered or picked, by pointer or `Enter`.
- Nothing about Python is in the link but `panel=python`.

## Canvas

Whatever covers the 2D view takes it out of the Tab order and out of reach
(`inert`): the start screen, the section stack and the expanded collection
grid cover every tile, and the image's or the cells' 3D view the main one.
Under 860 px an open window spans the view, which is then no Tab stop but can
still be dragged where it shows. `Dismiss` on an error banner moves focus to
the view, and the start screen, back with a load error, focuses its address
field.

### 3D View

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
| Reset (fit) | Icon button                           |               | Back to the first, tilted view of the whole volume                      |
| `2D View`   | Button                                |               | Returns to the 2D view, which kept its place                            |

The status at the bottom left gives the level read ("Level 4 of 7, 1,097 ×
281 × 41 voxels"), planes read while loading, why nothing is drawn (no
channel on, or no level small enough), or a channel that could not be read.
With more than six channels on, it adds "Showing the first 6 of 9 enabled
channels". When the image gives no spacing between its planes (no
`PhysicalSizeZ` in an OME-TIFF), a second line says each plane is drawn as
thick as a pixel is wide. An OME-TIFF stack's planes are read one IFD at a
time, so the count of planes read moves as each plane's tiles arrive.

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
(micrometres, z stretched by `Depth`; never a custom layer's): see
[Image sources](./modalities/image.md#3d-view) for how they are placed. The
`Cells` checkbox in the Layers tab and `Show transcripts` turn them on and off,
as in 2D. Balls face the camera and hide one another by depth; no volume hides
one. Under the status, a line each says what is drawn:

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

### 3D Section Stack Layers

Beside each section's cells, the [3D stack](./dataset-collections.md#3d-stack)'s
toolbar (`SectionStackViewer.tsx`) can draw what the section has read: its
image, the outlines of its cells in view, and the selected genes' transcripts
in view. All three are off when the stack opens, and read nothing until
turned on; none is in the link. They are not offered for the 3D cell view of
one dataset. Only the sections that `First section` and `Last section` show
read anything. Each layer has one budget, which those sections share, so the
stack says what it could not draw, and for which sections.

| Control         | Type                  | Default | Notes                                                                                                                                                           |
| --------------- | --------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Images`        | Switch                | Off     | Each section's image as a translucent plane at its depth, behind its cells, from the finest level within 16 megapixels shared by the sections (4,096 px a side) |
| `Image opacity` | Slider 5–100%, step 5 | 60%     | While `Images` is on                                                                                                                                            |
| `Boundaries`    | Switch                | Off     | The outlines of the cells in view, in each cell's colour, over each section; within the `Boundary limit`, shared by the sections shown                          |
| `Transcripts`   | Switch                | Off     | The selected genes' transcripts in view over each Xenium or Atera section; within the Transcripts section's `Exact budget`, shared by the sections shown        |

The planes are drawn under every cell and write no depth, so they hide none;
outlines and transcripts are drawn over the cells of every section, nearer or
not. Outlines and transcripts are read for the part of each section the
camera sees, once it rests, as a panel's outlines are. A section that a
collection [`transform`](./dataset-collections.md#transforms) moves has its
image, outlines and transcripts drawn through it, turned and shifted with its
cells, unlike a panel beside the open dataset, whose image and outline buttons
are off for a moved section. While transcripts are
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

### 3D Cell View

`SectionStackViewer` (`src/features/collection/SectionStackViewer.tsx`), the
collection's [3D stack](./dataset-collections.md#3d-stack) viewer, covers the
canvas when the Cells section's `View` is `3D`. It draws every cell of the
open dataset at its x, y and z (a third column of obsm `spatial`), as balls
10 µm across, coloured as the stack colours a section: by the selected genes
on the `Gene scale`, by the annotation set's classes, or by the metadata
track's values over its range, in the 2D view's metadata colours. Cells that
score, are in a shown class, or have a value of the track are solid; the
others are a faint outline. `Transcript count` and `Cell area` draw every
cell grey. While the [Python console](#python-panel) has drawn colour layers
or hidden cells, they colour the view instead: cells in a colour layer solid
in its colour, the others faint (`Other cells`), hidden cells not drawn; with
`show()` alone the shown cells are grey. Highlights ring their cells, and the
toolbar names the layers ("Python: Result, ROI picks"). Drag rotates, Shift-drag pans, and
scrolling zooms; the canvas, "3D cells canvas area", takes the
[3D view](#3d-view)'s keys and axes. The top line gives the cells and their z range ("201,789
cells, z 0 to 780 µm").

| Control       | Type                           | Default                                  | Notes                                                                                                       |
| ------------- | ------------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Depth`       | Slider ×¼–×128, in powers of 2 | About a quarter as deep as wide, at most | Stretches z; ×1 is the cells' true depth                                                                    |
| `Other cells` | Switch                         | On                                       | With genes, an annotation set, a track or Python colour layers: the faint outline of the cells not coloured |
| Gene scale    | The genes and a ramp           |                                          | Up to the `Gene scale` percentile of the scores above 0 (p99 on Auto), or the typed range                   |
| Track scale   | The track and a ramp           |                                          | `Metadata` only: the track's lowest and highest value, as the legend gives them                             |
| Reset (fit)   | Icon button                    |                                          | Back to the first view of all the cells                                                                     |
| `2D View`     | Button                         |                                          | Returns to the 2D view, which kept its place                                                                |

Hovering a cell gives its z and the cell and its class or value, or its
score. While
the cells or what colours them are read, the status says so; a section whose
cells were read but whose colours could not be is drawn grey and named under
"Colours could not be read". `2D View` hands keyboard focus back to the
control that opened the view, or else to the canvas.

### 3D Selection View

`RegionTranscriptsViewer` (`src/features/region3d/RegionTranscriptsViewer.tsx`,
[plan 36](./plan/phases/36-region-transcripts-3d.md)) covers the canvas when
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

What it reads, with the [Transcripts](#transcripts) section's
settings:

- **Xenium**: every transcript in the selection from `transcripts.parquet`,
  which holds each one's cell and z (the Zarr has no cell), at `Min QV` and
  `Gene-only calls`; only the selected genes when the Feature filter is on
  Selected genes. A lasso is read through DuckDB's spatial extension, as
  `Export Transcripts` reads it.
- **Atera**: the selected genes' transcripts from `transcripts.zarr.zip`, as
  its transcript layer and export read them; with no gene selected the view
  says to select some.
- Up to `Exact budget` transcripts, in file order; over it the view draws
  those read and says where it stopped.
- The cell outlines of the selection's box and 10 µm around it, as the 2D
  view reads them, unless the selection holds more cells than Settings ›
  `Boundary limit`. The view keeps the outlines of the cells holding a
  transcript drawn or lying in the selection, and draws each as two rings,
  at the bottom and the top of the transcripts' z range, so a cell reads as
  a column.

| Control       | Type                       | Default                                  | Notes                                                                                                                        |
| ------------- | -------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Colour by`   | Segmented: Cell, Gene      | Cell                                     | Cell: each cell a colour of its own, which its neighbours do not share where the palette allows; unassigned transcripts grey |
| `Depth`       | Slider ×¼–×16, powers of 2 | About a quarter as deep as wide, at most | Stretches z about the middle of the transcripts' z range; ×1 is their true depth                                             |
| `Boundaries`  | Switch                     | On                                       | The outline rings; not offered where the dataset has no cell outlines                                                        |
| `Unassigned`  | Switch                     | On                                       | The transcripts with no cell                                                                                                 |
| `Perspective` | Switch                     | On                                       | Off draws every depth at one scale (orthographic), so from above each outline's rings line up                                |
| Focused cell  | Text and close button      |                                          | "Cell aaaadhgj-1: 328 transcripts in view" while a cell is focused; the button or Escape shows every cell again              |
| Reset (fit)   | Icon button                |                                          | Back to the first, tilted view                                                                                               |
| `2D View`     | Button                     |                                          | Returns to the 2D view, which kept its place                                                                                 |

In `Cell` colours each outline takes its cell's colour; the palette is the
first twenty annotation colours (tab20) without their greys, given in turn
from a place set by the cell's ID, so a region read again keeps its
colours. In `Gene` colours the transcripts take the 2D view's gene colours,
genes hidden in its legend are left out, the outlines are light grey, and
the toolbar lists the genes with most transcripts, each with its colour.
The Transcripts section's point size and opacity apply as in 2D.

Clicking a transcript that has a cell, or an outline, focuses that cell: its
transcripts and outline are drawn in front and the rest faintly. Clicking it
again or empty space, or Escape, shows every cell again. Hovering a
transcript shows the 2D view's transcript tooltip (gene, cell, QV, x/y, z,
nucleus and distance where the file gives them); hovering an outline names
its cell and counts its transcripts in view (Settings › `Hover tooltips`).

The status at the bottom left says what was read ("76,378 transcripts at QV
≥ 20 in 373 cells (444 unassigned), z 12.1 to 27.4 µm."), where the budget
stopped the read, which genes a per-gene dataset read, and whether the
outlines are read, over the limit, missing or failed. A screenshot draws the
view in the main view's place, with no scale bar, axes or selections.

### Legend

`ViewerLegend` (`src/components/ViewerLegend.tsx`) sits at the bottom left,
above the loading indicator, and explains what the canvas shows. The `Legend`
header collapses it, and Settings › `Show legend` hides it. It has a section
for each of these, scales first and category lists last:

- `Python`, first, while the [Python console](#python-panel) has drawn
  layers: each layer by name with a swatch, a ring for a highlight or a ramp
  with its range, its cell count and a `Clear` button; "Shown: n of m" with a
  button that shows every cell again; and whether other cells are faded or
  hidden.
- `Cell color` Gene expression: the genes (up to three names, then "+n"),
  "Expression per cell" or "{Sum|Mean|Mean z-score} of n genes per cell"
  (with "from /raw/X", the chosen matrix, where the table has several), and
  the gene scale from 0 to its maximum. Visium says spot, and Visium HD bin. A
  z-score adds the cells it compares with: ", relative to all cells" or ",
  relative to cells in view" (see `Expression detail`). Cells whose value is
  NaN or infinite add "; n non-finite values skipped".
- `Cell color` Annotations: the set name and the first 12 labels, each with a
  visibility checkbox, swatch and cell count (a name cut at the legend's
  260 px shows in full on hover, as its row's title, and while its row has
  focus), then "+n more in Cells ›
  Clusters", a link that opens the layer panel and Cells and scrolls to the
  Clusters heading, focusing it. The checkboxes and counts are the same as
  those in Cells › Clusters: Visium spots hidden off the tissue are left
  out. Alt-click (Option-click), Shift-click or Enter on a class's checkbox,
  here or in Cells › Clusters, shows only that class, or every class again
  when it is the only one shown. A hidden class's name turns grey and its
  swatch dims. Cells of hidden classes, and cells in no class, fade to a
  faint grey (fill and outline at 15% of the usual opacity), so the tissue
  still shows but the shown classes stand out.
- `Cell color` Metadata: the track name and its range. Cells whose value is
  NaN (a missing value in AnnData) or infinite are drawn as cells without a
  value, and the legend adds "n non-finite values skipped".
- `Cell color` Cell area: µm² on a square-root scale.
- Transcripts drawn as density: what the squares count ("SNAP25 transcripts per
  40 µm bin") with the density scale; points coloured by quality: QV 0 to
  40+; or points coloured by Feature, or gene markers: "Transcripts", each
  gene with an eye, its swatch and its points (or transcripts in the squares)
  in view (15.4-C), as in the Transcripts section's gene list; coloured by
  Gene set, "Transcripts by gene set", a row per saved set.

Transcript count, the default, has no legend. Hidden cells drop their legend.

Dragging the header moves the legend anywhere in the view
(`useLegendMove.ts`, `viewerLegendPlacement.ts`); a click without a drag still
collapses it. The grip at the header's right (`Move the legend`) moves it
20 px per arrow key and reads out where it is ("88 px from the top, 128 px
from the right"). A moved legend keeps to the corner nearer its centre as the
window resizes or the legend opens and closes, and stays 12 px inside the
view, its list scrolling where the view is short. Dropping it in the
bottom-left corner, Home on the grip or a double-click on it puts it back
above the loading indicator. The place lasts while the legend is hidden or
has nothing to show, and across datasets, but not a reload. Cards and toasts
stop treating the bottom-left corner as taken while it is moved. Under 860 px
it stays in the corner, without the grip, and goes back to its place on a
wider screen.

### Navigation

Mouse: drag to pan, scroll or pinch to zoom, double-click to zoom in. Zoom is
clamped to −10…10; the fitted view is clamped to −10…4. The bottom right of the
canvas has `Zoom out (−)`, `Zoom in (+)` (a whole zoom level each) and `Fit to
view (F)`, above the scale bar.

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
the top bar and every other layer.

| Key                | Action                                          |
| ------------------ | ----------------------------------------------- |
| Arrow keys         | Pan 64 screen px the way the arrow points       |
| Shift + arrow keys | Pan 256 screen px                               |
| `+` or `=`         | Zoom in one level, as the button does           |
| `-` or `_`         | Zoom out one level                              |
| `F`                | Fit the data to the view, from anywhere         |
| `Home`             | Return to the first view (the link's, or a fit) |
| `Enter`            | Open what is at the centre; see below           |
| `Esc`              | Clear the selected cell                         |

The pan is the same 64 px at every zoom. With Ctrl, Cmd or Alt held, these
keys are left to the browser, for page zoom and back and forward.

While the spatial view has keyboard focus, a 48 px ring marks its centre.
`Enter` opens the Visium HD bin at the centre, or else the cell or spot
nearest it within 24 screen px (or inside its drawn size), as a click would
(`src/components/viewerKeyboardPick.ts`, 15.5-D). With Box selection on,
`Enter` selects the whole view instead, so a selection can be framed with the
arrow keys and `+`/`-` and made without a pointer. Lasso stays pointer-only.

### Lost Graphics

The browser can take the view's WebGL context away: a GPU reset, sleep, or
more than 16 live contexts on the page. The cells, bins and transcripts are
then drawn again on a new canvas, in place, and a notice says so ("Drawing was
interrupted (the GPU was reset, or too many tabs are using it), so the view
was drawn again.", with `Dismiss`). After three losses the view stops drawing
itself again, as something keeps taking the context, and the notice says to
reload the page (`src/components/useDeckDeviceLoss.ts`). The image is drawn on
its own canvas and is not affected.

### Picking

Click (`ViewerCore.tsx`, `src/components/viewerPicking.ts`):

- Transcript point or density bin: pins it in the Transcript card.
- Visium HD bin: selects the bin (zoomed-out aggregate bins are not pickable).
- Cell point or boundary: selects the cell.
- Embedding point: selects the cell or bin and recentres the view.
- `Enter` on the focused view: the bin or cell at its centre (see
  [Navigation](#navigation)).

A press counts as a click however long it is held, as long as the pointer
stays within 9 px. deck.gl's 250 ms click limit is lifted, because it
included the pick on pointerdown, which software WebGL can take that long
to run.

### Hover Tooltips

`src/components/viewerHoverTooltips.tsx`. Suppressed while the cursor lens is
on or when `Hover tooltips` is off (except transcripts). The setting also
covers the cells of the sections shown beside the main view and of the 3D
views.

A tooltip sits 10 px below and right of the pointer, and flips to its left or
above it where the view's right or bottom edge would cut it off
(`PointerTooltip`, `src/components/overlayPlacement.ts`); in a panel too
small for it either way, it keeps as far inside as it goes.

With the setting off and no transcripts drawn, ViewerCore gives deck.gl
`onHover={null}` rather than leaving the prop out: deck.gl merges props, so a
handler left out would stay, still showing the tooltips.

Positions, lengths and areas are in the scale bar's unit: µm and µm², or
"units" and "units²" for a SpatialData dataset whose units are unknown and
for an H5AD table drawn by a UMAP, t-SNE or PCA (`useCoordinateEmbedding`).

| Target           | Fields                                                                               |
| ---------------- | ------------------------------------------------------------------------------------ |
| Visium HD bin    | Barcode, bin, array row/col, image px, tissue, expression                            |
| Cell point       | ID, source, count, X/Y µm, transcripts, area, expression, genes, annotations         |
| Cell boundary    | ID, segmentation, annotation(s), X/Y, transcripts, area, vertices, expression, genes |
| Nucleus          | ID, place among its cell's nuclei in view (`1 of 2`), cell, vertices, area           |
| Transcript point | Feature, ID, FOV (when present), cell, QV, X/Y µm, Z, nucleus overlap, distance      |
| Density bin      | Feature or "Transcript density bin", count, total, level, X/Y, hidden                |

### Distance Measurement

With the Measure tool on, drag in the view. Lines shorter than 3 screen px are
ignored. The label shows µm or px; pixel values use the image µm/px. It sits
over the line's midpoint, moved along to stay inside the view near its left
or right edge.

### ROI Drawing

Box: drag a rectangle, or press `Enter` on the focused view to select all of
it. Lasso: drag freehand (points at least 4 screen px
apart, at least 3 points); when it is finished, points within 1 screen px of
the path are left out, which keeps a share link's `roi=` short. ROIs smaller than 1 µm × 1 µm are ignored. Each
ROI drawn on cells, spots or bins is added to Annotations › Selections as
"ROI n" and shown in the Selection card. A box has a dark line inside its
coloured edge and a light one outside it; a lasso, and the dashed outline of
each saved selection, a dark line on both sides of its stroke and a light
one outside that, so outlines keep 3:1 over bright and dark images.

### Minimap

The minimap (Phase 15.4-D, `src/components/ViewerMinimap.tsx`) shows the
whole dataset at the bottom right, above the zoom buttons: up to 168 px on its
longer side, in the shape of the dataset's extent. The view is a box in the
accent colour (at least 6 px, so it stays visible when zoomed in), with a
dark line inside and a light one outside for bright and dark images. A click
centres the view there, keeping the zoom, and dragging moves it along.

- With an image, it draws the image's enabled channels at the coarsest
  pyramid level with its own small tile cache (24 tiles, 2 requests at a
  time), through `MorphologyCanvas`; an RGB SVS slide draws its thumbnail
  instead (the loader's `overview`); Visium uses its tissue image.
- Without one, or with every channel off, up to 6,000 cells (or Visium HD
  bins) are dots.
- It sits beside the deck.gl canvas, so showing it does not redraw the map.
  It is hidden under 860 px and with Settings › `Show minimap` off.

### Axes

With Settings › `Show axes` on (Phase 15.4-E, `src/components/ViewerAxes.tsx`),
rulers run along the top and left edges of the canvas with the data
coordinates: x along the top, y (increasing downwards, as in the data) down
the left, read bottom to top. Ticks are at 1, 2 or 5 × 10ⁿ, at least 80 px
apart, in the scale bar's unit (µm, px with `Mouse coordinates` px, or
"units"), which closes the top ruler. They are hidden from screen readers;
the coordinate readout says the same.

### Readouts And Messages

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
  image…", errors).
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

- Exact transcript points from `transcripts.zarr.zip` show a percentage: the
  share of the view's tiles read. Other tasks do not know how far they have
  got and show none.
- Bottom, above the readout: toasts (`.viewer-toasts`): a failed load
  while another dataset stays open, and [Undo](#undo). Wider than 860 px they
  centre between the legend and loading list and the minimap, so they cover
  neither (`ShellLayout` measures both).
- Before any dataset: the [start screen](#start-screen).

### Undo

After a removal, a toast at the bottom of the canvas says what was removed,
such as "Removed kmeans 3: Cluster 1", with `Undo` and `Dismiss`
(`UndoToast`, `src/features/app-shell/useUndoToast.ts`, 15.3-C). It goes after
8 s, but not while the pointer or focus is on it; Ctrl+Z or Cmd+Z also undoes,
from anywhere but a text field. The toast shows the shortcut (Cmd+Z on Apple
devices), so a screen reader announces it with the removal, as focus stays
where the removal was. A newer removal or another dataset replaces it.

| Removal                             | Undo                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A selection (`Delete`)              | Puts it back in its place; if it was in the card and no other selection is, shows it there again, rerunning its queries |
| A class (`Remove {set}: {label}`)   | Puts the class back with its colour, visibility and the colour mode                                                     |
| A metadata track                    | Puts the track back                                                                                                     |
| `Clear Annotations`                 | Puts back every class and track, and the colour mode                                                                    |
| A GeoJSON shape, or `Clear GeoJSON` | Puts the shapes back                                                                                                    |
| A saved gene set (`Remove {set}`)   | Puts the set back in its place                                                                                          |

Undo puts back what the removal took only while nothing it covers has changed
since (`useUndoableRemovals`): after, say, loading another annotation set, it
does nothing rather than undo that work, and the toast says so ("Not undone:
the annotations have changed since. …") with only `Dismiss`. Values read for a
metadata track when it is first shown do not count as a change, so removing
the shown track can be undone after the next one's values arrive. A deleted
selection always goes back in the list, since nothing drawn later is lost.

## Info Drawer

ⓘ opens the info drawer (`src/features/shell/InfoDrawer.tsx`): 380 px wide, on
the left over the canvas, and not modal. Esc or `Close Dataset info` closes
it; Esc in a text field, such as the address, first leaves the field. Its
sections render only while it is open. A window opened from the Panels group
where the drawer would cover it, as Plots and Cell Query would at about
1024 px wide, closes the drawer as it opens (`windowOpensUnderDrawer` in
`src/features/shell/floatingWindowModel.ts`), at the width it was last
resized to. Windows already open, moved or not, stay where they are.

| Section              | Contents                                                                                                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dataset              | Platform, exact counts (cells, spots or bins; genes), the dataset's own image without custom layers ("4 channels · 15 z planes", "Tissue image", "Loading…", "None"), image size, pixel size in µm/px, address |
| Slide images         | For an SVS image: the label, the macro (the whole glass slide), and the thumbnail; see [Slide Images](#slide-images)                                                                                           |
| About                | The manifest's name, description, source, licence and citation, when it has them                                                                                                                               |
| Run metrics          | For a Xenium run, a Visium HD run, or Visium opened from Space Ranger's outputs: `QC metrics`, the run's `metrics_summary.csv`; see [Run Metrics](#run-metrics)                                                |
| View options         | The Visium summary and library, and the SpatialData coordinate system, image and scale, on those platforms                                                                                                     |
| Open another dataset | The open-dataset form, with `Boundary limit` under Advanced                                                                                                                                                    |
| Diagnostics          | `Diagnose Dataset`, the download, the report, "Data access notes (n)", load issues and the activity log; the layer stack lines in debug mode                                                                   |

### Run Metrics

For a Xenium run, a Visium HD run, or Visium opened from Space Ranger's
outputs, the info drawer's Run metrics section has a `QC metrics`
disclosure (`src/features/sections/RunMetrics.tsx`). Opening it reads the
run's `metrics_summary.csv` once, from the run folder (or a manifest's
`root`), so a run without one costs no request until then
(`src/data/runMetrics.ts`). It lists each metric under the name the file
gives it (XOA writes snake_case, Space Ranger words) and leaves blank values
out. Plain numbers are grouped and shown to two decimals, or to four
significant figures below 1; the full value is the tooltip. A 403 or 404
reads as "This run has no metrics_summary.csv."; other failures show the
HTTP status. Atera writes `metrics_summary_*.csv` under a name of its own,
which is not read.

### Slide Images

`SlideImages` (`src/features/sections/SlideImages.tsx`) lists the images a
slide scanner stores beside an SVS image when the drawer opens ("Reading the
slide images…"): the label first, then `Macro (whole slide)` and
`Thumbnail`. Each is drawn whole, at most 320 × 240 px and never larger than
the image, through `MorphologyCanvas`, with its name, its size in pixels, and
`Open`, a link that opens it on its own (`#ifd=N` on the slide's URL) in a new
tab. An image that cannot be read says so in its place; a list that cannot be
read says "The slide images could not be read: …".

### Open Another Dataset

The same form opens from the dataset name in the top bar, with Recent and
Examples below it, and shows on the [start screen](#start-screen)
(`OpenDatasetForm`, `src/features/sections/DatasetInfoBlocks.tsx`).

| Control                                                      | Type      | Values / default                                       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------ | --------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Dataset or image URL`                                       | URL input | Empty, or `dataset` from the share URL                 | Any supported source or [dataset manifest](./dataset-manifest.md); see [Architecture](./architecture.md#1-detection)                                                                                                                                                                                                                                                                                                      |
| `Reader` (the cog at the end of the address field)           | Select    | `Detect automatically`, or `reader` from the share URL | For advanced use: the platform whose reader opens the address in place of detection (`DATASET_READERS`, `src/datasets/datasetReader.ts`). A system list drawn over the cog, which turns the accent colour with a dot while a reader is chosen; its tooltip names the reader. A load sets it to the reader it used; an example or a collection's dataset detects. See [Choosing A Reader](user-guide.md#choosing-a-reader) |
| `Morphology image` (`Tissue image` for Visium and Visium HD) | Checkbox  | On                                                     | Read when `Load Dataset` is pressed; off skips the image                                                                                                                                                                                                                                                                                                                                                                  |
| `Boundary limit` (under Advanced)                            | Number    | As in [Settings](#settings)                            | Not on the start screen                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Simplify outlines` (under Advanced)                         | Checkbox  | On, as in [Settings](#settings)                        | Not on the start screen                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Load Dataset`                                               | Submit    |                                                        | Resets genes, annotations, embeddings, ROI, selections, and Magic Lens results once the new dataset is ready; shows `Loading…` and is disabled until then, or until the load is cancelled                                                                                                                                                                                                                                 |
| `Browse Store`                                               | Button    |                                                        | Only for a Zarr store address or a `.zip` (`isZarrStoreUrl`). Opens the [Store structure drawer](#store-structure-drawer) on it without loading it; from the dataset menu, the menu closes                                                                                                                                                                                                                                |
| `Browse File`                                                | Button    |                                                        | Only for a Parquet file address (`isParquetUrl`) or an HDF5 file address (`isH5Url`). Opens the drawer on the file, as [Parquet file](#parquet-file-view) or [HDF5 file](#hdf5-file-view)                                                                                                                                                                                                                                 |
| `Browse Local File`                                          | Picker    | `.h5`, `.h5ad`, `.hdf5`, `.loom`, `.he5` first         | Hidden for now (`OpenDatasetForm`'s `browseLocalFile`); when shown, whatever the address. Opens the drawer as [HDF5 file](#hdf5-file-view) on a file picked from this computer, which the H5 worker reads in place, in parts. Nothing is uploaded. From the dataset menu, the menu closes                                                                                                                                 |

The app checks the address itself rather than the browser, so a path on the
viewer's own site (`/data/run.h5ad`, `./run-1`) loads, and an address without
its scheme gets "Not a web address". Enter in `Boundary limit` applies the
limit and does not load the dataset.

The open dataset stays on screen and usable while another loads (Phase
15.1-F); the loading list shows "Loading dataset {name}", with `Cancel`,
which drops the new load and keeps the open one (15.3-D). If the new one
fails, the open one stays and a toast at the bottom of the view says so
("Dataset not found: missing could not be opened; {open dataset} is still
open.", with the error's next step and `Dismiss`). Diagnostics lists the full
error until it is dismissed or another load starts. A Visium library or
off-tissue change also reloads this way: the controls show the new choice at
once, and the spots change when the reload is ready.

### Store Structure Drawer

`Browse Store` opens "Store structure" (`StoreStructureDrawer`,
`src/features/store-structure/`): 560 px wide, on the right over the canvas,
and not modal, so it can sit beside the info drawer: with the drawer open it
narrows to the room beside it, down to 280 px (a 1024 px window, or a
narrow window from 660 px), and below that the one last opened or used is in
front. On the start screen it sits beside the address form in the same way,
and on a canvas under 660 px it takes the canvas below the form's top 320 px
or half. Esc or its `Close`
button (`Close Store structure`, `Close Parquet file` or `Close HDF5 file`,
after its title) closes it. It keeps what it read while closed: `Browse Store` on
the same address shows the same tree, and another address reads that store.
Closing it during a read stops the read. `readZarrStructure`
(`src/zarr/zarrStructure.ts`) reads the store:

| Source                | Lists                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consolidated metadata | Every group and array (v2 `.zmetadata` or `zmetadata`, v3 `consolidated_metadata`); over HTTP, other files as folders are asked for (below)                                                                                                                                                                            |
| Zip directory         | Every file: metadata comes from the consolidated metadata or the zip's metadata files; chunk files add up to each array's stored size; other files show as files. A zip with no Zarr store, such as a Xenium or Atera run zipped whole, lists its files from the top of the zip as a folder, with Format `Zip archive` |
| Icechunk snapshot     | Every group and array on `main`                                                                                                                                                                                                                                                                                        |
| Walked from the root  | Each group's children from the host's listing (S3 ListObjectsV2, also at a bucket's root, or index pages, `createZarrFolderLister`), or else from its attributes; an S3 listing that leaves out the node's own metadata file is not used; groups whose children may be missing are `not listed`                        |

A consolidated store lists Zarr nodes only, so over HTTP the files beside
them are read as folders are asked for (`listStoreFolder` and
`withListedFolder`, `src/zarr/zarrStoreFiles.ts`). Selecting a group or
folder, or opening it with its chevron or Right, lists it once with the host's
S3 listing or index page. That is one request, and the first folder asked
settles which kind the host offers. A host that offers none costs at most
three requests and none after that: the folder says "The host does not list
folders, so the files beside this node's Zarr children are not shown", and
the pointer to `shapes.parquet` stays. Listed files show with their sizes
where the listing gives them (S3 does), and other folders, such as a points
element's `points.parquet`, as folders that list in turn when selected. Zarr's
own files are left out. Nothing is listed up front: `Expand All` and the
groups open at first list nothing, and a folder is not listed twice. At most
5,000 entries are added to a folder, and the tree then says it stopped.
"Listed from" reads "Consolidated metadata, and the host's S3 listing for
files" once a folder is listed, and until then a note says files are listed on
request. A listed folder without `shapes.parquet` loses the pointer to it.
The files found are files like a walked store's: an HDF5 file gets the
`Browse File` for HDF5 and a Parquet file the one for Parquet, whose listed
size saves the request for it.
Zips, Icechunk repositories and walked stores are not listed this way: a zip's
directory and a walk's listing already name their files.

While reading, it says how many nodes it has read (`role="status"`). A
failure shows the error's title, message and next step (`role="alert"`), as
"No Zarr store at this address" when no metadata file is found, with `Retry`.
A metadata read that fails (a network error, or a status other than 404 and 403) fails the read with that error, such as "HTTP 503 response", instead of
being taken for missing metadata.
Once read:

| Part                          | Shows                                                                                                                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Summary                       | Format (`Zarr v2` / `Zarr v3`), "Listed from", "Written as" (SpatialData, AnnData, OME-NGFF image or plate, bioformats2raw, with versions), contents counts, and for a zip its files and size        |
| Notes                         | When the walk stopped at 5,000 nodes, and when groups are `not listed`                                                                                                                               |
| `Filter by name or path`      | Shows matching nodes, their ancestors (opened) and everything under a match (closed). Matches names; with a `/` in it, whole paths. Says how many match                                              |
| `Expand All` / `Collapse All` | Opens every group / closes all but the root                                                                                                                                                          |
| Tree                          | Groups, then folders, arrays and files, in natural name order. The root and, for stores under 200 nodes, its child groups start open. Over 200 children, `Show More` shows more                      |
| Details                       | Path, kind, role, shape (with dimension names), data type, chunks or shards, codecs, fill value, order, decoded and stored size, address with `Copy`, an array's `Values`, attributes, Zarr metadata |

The selected tree node has a tint and an accent bar at its left.

An array's `Values` (`ValuesPanel.tsx`, shared with the
[HDF5 file view](#hdf5-file-view)) reads the same block as an HDF5 dataset's,
with the same states and focus moves. `readZarrValues`
(`src/zarr/zarrValuePreview.ts`) reads it with zarrita from the store the
tree came from: over HTTP, from the zip or from the Icechunk repository (both
kept open from the tree's read while cached). The array's metadata is served
from the tree, so only the chunks the block touches are fetched. It asks first
when those chunks decode to over 4 MB (`zarrPreviewReadBound`): for a sharded
array the inner chunks and their shards' indexes, and variable-length elements
counted at 32 bytes. Booleans show as `True`/`False`, float32 as numpy prints it,
64-bit integers exactly, and variable-length bytes as h5dump writes them
(`64:65:66`). An array of structured records is unavailable. A chunk the host
does not have reads as the fill value, except for string arrays, which fail
with the missing chunk's key.

A path in the filter also matches as the details write it, with a leading
`/` (`/obs/cluster`), and a dotted one as a Parquet field's path (`a.b`).
`Collapse All` leaves the root open while filtering too.

The tree is one tab stop (`role="tree"`, rows as `treeitem`s with their
level). Up and Down move between rows, Home and End to the first and last,
Right opens a group or moves into it, Left closes it or moves to its group,
and Enter or Space shows a row's details. Moving does not change the
details. The chevron opens and closes a group with the mouse. `Show More` is
a row too, and focus moves to the first row it adds.

A JSON block in the details (attributes, metadata) that scrolls is a Tab stop
named after its heading ("Attributes", or "Metadata"), so the arrow keys can
scroll it; one that fits is not.

A Parquet file in a zip or a listed folder, and a SpatialData shapes group
whose `shapes.parquet` is not listed (`parquetFileOf`), have `Browse File` in
their details, with a note when the zip deflates the file. So does a folder of
Parquet parts, such as a points element's `points.parquet`, and the points
element that holds it, which open the parts as one table (see
[Parquet File View](#parquet-file-view)). It opens the file
in the drawer, titled "Parquet file", with `Back to Store` above it. Both
views stay mounted, so going back keeps the store's open groups and
selection. Focus moves with the view, which would otherwise be left on a
hidden button: into the file view, and back to `Browse File`.

A zip with no Zarr store gets no Parquet `Browse File`, since a Parquet file
in a zip is opened through the zip's Zarr store.

An HDF5 file in a listed folder (a consolidated store's once its folder is
listed) or a zip (`.h5`, `.h5ad`, `.hdf5`, `.loom`, `.he5`; `h5FileOf`) has
`Browse File` too. It opens the file in the drawer,
titled "HDF5 file", with `Back to Store` above it, the same way. What a zip's
compression means for the file is said in its details (`h5ZipEntryNote`):

| Entry in the zip    | Browse File                                                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stored              | Reads the file in place by range, whatever its size, with no note                                                                                              |
| Deflated, ≤ 300 MiB | Reads the whole entry and inflates it, which the note says ("The zip compresses this file, so browsing it means downloading all of it")                        |
| Deflated, > 300 MiB | Turned off, with a note that it is over the 315 MB limit for reading a compressed file whole, and `zip -0 -r` or hosting the file unzipped as the way round it |

#### Parquet File View

"Parquet file" (`ParquetStructureView.tsx`) shows one file, from
`Browse File` on the start screen or in a store. `readParquetStructure`
(`src/data/parquetStructure.ts`) reads only the footer, with hyparquet's
`parquetMetadataAsync` (GeoParquet columns left as the file declares them),
from the file's address or, in a zipped store, from the zip entry. While
reading, it says "Reading the file's footer…". Failures show "No Parquet file
at this address" (HTTP 403, 404 or 410, or not in the zip) or "Not a Parquet
file" (no `PAR1` footer, or under 12 bytes), with `Retry`. Once read, it has
the same filter,
`Expand All`, `Collapse All` and tree as the store view:

| Part    | Shows                                                                                                                                                                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Summary | Format version, "Written by" (`created_by`), "Written as" (GeoParquet, pandas, Arrow schema, Spark, from the key-value metadata), rows · columns · row groups, file and footer size                                                                                                                                 |
| Tree    | The schema: the file, then fields in schema order; structs, lists and maps hold their fields. Rows show the reader's type (`string`, `uint8`, `timestamp[us, UTC]`) and compressed size, and badges for GeoParquet geometry and pandas index columns                                                                |
| File    | Schema root name, rows, columns, compressed and uncompressed data size, the address with `Copy`, the row groups (rows, compressed, uncompressed; 100 at first, then `Show More`), and the key-value metadata (JSON as JSON; Arrow's base64 schema only by its length)                                               |
| Column  | Path (dotted), type, physical type, annotation (logical or converted type), repetition, field ID, codecs, encodings, sizes, values, nulls, minimum and maximum over the row groups' statistics (unsigned and decimal integers as the rows show them), dictionary, page index and bloom filter, and GeoParquet facts |

A legacy `INT96` column is typed `timestamp[ns]`, as readers and `Rows` show
it. A statistic below 0.001 keeps six significant digits (`2.5e-7`), so a
small p-value is not written as 0.

`Columns` / `Rows` (a segmented control under the summary) switch between
the tree and the file's rows, a page at a time; the tree stays mounted, so its
selection survives. `readParquetRows` (`src/data/parquetRows.ts`) reads a page
of up to 20 rows: the first, or the one that starts at a row. A page lies
within one row group, so one that would cross into the next ends where its row
group does, and the next page starts the next row group (`rowPageAt`,
`nextRowPage`, `previousRowPage`). Flat columns are read from the start of
their chunk page by page, from the page headers, until the pages hold enough
values, and decoded with hyparquet's `readColumn`; a page that starts partway
in also fetches the pages before it, which are skipped by their headers and not
decoded, since without an offset index only the headers tell where a page
begins. Nested columns go through `parquetReadObjects` with `useOffsetIndex`.
The ranges are fetched in parallel with `cache: 'no-store'`, and the footer is
not read again; a file in a zip is read through the entry opened for its
footer, so a deflated entry is downloaded and inflated once. Columns are read
40 at a time (`PARQUET_PREVIEW_COLUMNS`), each a request. Closing the drawer or
`Back to Store` stops a read, and `Read Rows` offers it again.

`Previous Rows` and `Next Rows` move by a page: the one before ends where the
one shown starts, and `Go to row` (a number field that applies on Enter or
blur, counting from 0 as the `Row` column does) starts a page at a row. They
read the columns shown again, 40 at a time, and are disabled while a read is
under way. A page in a row group other than the one shown asks first when that
row group's compressed size is over 8 MB, as opening `Rows` does.

A column chunk decoded from its first row to its last, which is every chunk of
one page (fastparquet writes no more), is kept for the pages that follow in its
row group (`src/data/parquetChunkCache.ts`), so they read and decode nothing
for it and say "read 0 B". Without an offset index hyparquet's own row reader
takes whole chunks off the file whatever rows are asked for and keeps nothing
between calls, so it could not do this. A chunk of many pages is not kept,
since a page of it costs a few small pages. The cache holds 64 MiB of decoded
values for the tab, across files and drawer closes (8 MB for a million rows of
a numeric column), and takes out the least recently used to make room. What
the read in hand used is not taken out for its own columns, so a page of more
columns than fit keeps the ones that fit, and the next page finds them. A
chunk larger than the cache, and the columns that do not fit, are read again
for each page, and the page says how much it read. On the fastparquet fixture
(two row groups of 1,000 rows, four columns, 3,270 bytes a row group) three
pages of the first row group took 12 requests and 9.8 KB, and now take 4
requests and 3.3 KB.

| State   | Shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asking  | When the row group's compressed size is over 8 MB (`AUTO_READ_ROWS_BYTES`): which row group, that only first pages are read, the most it can read, and `Read Rows`. Smaller files read on opening `Rows`. A later page in another row group over 8 MB asks the same, with the row it starts at                                                                                                                                                                                  |
| Reading | "Reading the first rows…" (`role="status"`); for a later page, "Reading the rows from N…" under the buttons                                                                                                                                                                                                                                                                                                                                                                     |
| Failed  | The error's title, message and next step (`role="alert"`), with `Retry`; a page that fails leaves the one shown and says so under the buttons                                                                                                                                                                                                                                                                                                                                   |
| Read    | "First 20 rows of N, from row group G; read B" (later pages "Rows A to B of N", or "Row A of N" for one row), `Previous Rows`, `Next Rows` and `Go to row`, and a table "First rows" (later pages "Rows"): row numbers in the file, column names with their types, values (`null`, WKB as `Polygon, 25 points`, bytes, JSON). Text is cut at 60 characters; its tooltip holds up to 2,000. A file of more columns says "Columns 1 to 40 of N" and offers `Read 40 More Columns` |

A table written as a folder of parts, as Dask writes SpatialData points
(`points/<name>/points.parquet/part.0.parquet`, …), opens as one table from
`Browse File` on the folder or on its points element, once the tree lists the
parts: from a zip's directory, a walk's listing or a consolidated store's
folder listing. A folder named as a Parquet file is taken for one; separate
Parquet files in an ordinary folder are not parts of a table, and a part is
still browsed alone from its own row. Parts are in name order with numbers
read as numbers (`part.2` before `part.10`), and names that start with `.` or
`_` (`_metadata`) are not parts. `readParquetStructure` reads the footer of
every part, up to 256 (`PARQUET_PART_LIMIT`), six at a time: the first alone,
which gives the schema and how long a footer is, then the rest, each asked for
about twice that, so a part costs one request, and none for its size when the
listing gave it (S3's does). While reading, it says "Reading the parts'
footers… N of M". Every footer is read before the table shows, and not as the
rows need them, because the total number of rows, the place of any row in the
table (a jump to row 5,000,000 needs the rows of every part before it) and
whether the schemas agree each need every part's footer, and a footer is the
size of the schema and row group statistics, not of the data. The Rows of a
table read only the page's part. A folder of more than 256 parts is read from
its first 256, and a note says so.

The schema, and so the columns, are the first part's. The rows, row groups,
sizes and each column's statistics are summed over the parts, and the row
group table has a `Part` column. "Schemas" in the summary says whether the
other parts' schemas are the same; each that is not is named in a note with its
first difference ("part.3.parquet: 12 columns where the first part has 13", or
a column's type or repetition). Its rows are read by its own schema under the
first part's column names, so a column it lacks shows `null`. `Rows` names the
part, as "Rows 10 to 13 of 20, from row group 3 (part.1.parquet)"; row groups
count over the whole table, part after part. A page lies within one row group,
so it reads from one part. A zip that
compresses its parts must be downloaded whole to read their footers, so the
details say how many parts and how much. The file view has no address to copy
for a table, and the dataset field takes a Parquet file, not a folder of
parts.

#### HDF5 File View

"HDF5 file" (`H5StructureView.tsx`) shows an `.h5`, `.h5ad`, `.hdf5`,
`.loom` or `.he5` file from `Browse File` on the start screen or in a store's
tree (a listed folder, or a zip), or from `Browse Local File` (hidden for now).
`readH5Structure` (`src/data/h5Structure.ts`) opens the file in an H5 file
worker that reads it by range (`rangeOnly`), and the worker walks it
(`walkH5Structure`, `src/workers/h5StructureCore.ts`), sending progress as it
goes. Soft links to objects that exist are shown as those objects, except a
soft link to a group it is in, which is listed and not followed. The walk goes
level by level, so the groups near the root are listed first, and stops after
5,000 objects or 32 levels; a group HDF5 cannot list is marked `not listed`.
The worker stays open for `Values`
until another file or a retry replaces it. While reading, it says "Reading
the file's groups and datasets… N objects read". Failures show "No HDF5 file
at this address" (HTTP 403, 404 or 410, as for Browse Store and Parquet, or
a file the zip does not hold), another HTTP error by its status (401
"Access denied", 429 "Too many requests", "HTTP 503 response"), "Not an HDF5
file", or "The file cannot be read in parts" (the server ignores Range or
hides the file's size), with `Retry`. Where the file is decides how it is read,
and what the view says of it above its summary:

| File                      | Read, and shown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| At an address             | By range from the host; the address, which `Copy` copies from the root's details                                                                                                                                                                                                                                                                                                                                                                                                                              |
| An entry of a zip         | The zip's directory is read first (`readZipDirectory`). A stored entry is read by range at its data offset in the archive (its local header, `readZipEntryDataStart`), so the worker asks the zip for the entry's bytes only, and the file's size is the entry's. A deflated entry is inflated whole in a short-lived worker (`readZipEntryInWorker`) and opened from its bytes, so the summary has no "Size" or "Read" line. Shown as the zip's address and "In the zip at" the entry's path, with no `Copy` |
| A file from this computer | In parts by the worker, with synchronous reads of the `File` (`FileReaderSync`); nothing is fetched or uploaded. Shown as its name and "On this computer, read in place; nothing is uploaded.", with no `Copy`. Picking the same file again reads it again                                                                                                                                                                                                                                                    |

A deflated entry is read only up to 300 MiB (`H5_ZIPPED_ENTRY_MAX_BYTES`, the
limit on any whole-file HDF5 read), checked against the directory before any
of it is requested. Over that the read fails with "Zip directory or entry too
large" and the entry's size, the limit and `zip -0 -r` as the way round it. A
file opened from a store's tree has `Back to Store` above its address.

Once read, it has the same filter, `Expand All`, `Collapse All` and
tree as the store view:

| Part    | Shows                                                                                                                                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Summary | Format `HDF5`, "Written as" (AnnData with its encoding version, or before encoding versions; 10x feature-barcode matrix; Loom), groups · datasets · datatypes · links, size, bytes and requests read                                                         |
| Notes   | When the walk stopped, and when the file has external links (not followed)                                                                                                                                                                                   |
| Tree    | Groups, datasets, committed datatypes and links in HDF5's order. Role badges from AnnData attributes (`encoding-type`, or `h5sparse_format` before 0.7) and 10x `matrix` groups; `missing target` for a broken soft link; `loop, not followed`; `not listed` |
| Group   | Path, kind, role, what it holds, attributes (as JSON; over 10,000 values, or unreadable, named under "Not shown"), and for the root the address with `Copy`                                                                                                  |
| Dataset | Path, kind, role, shape, max shape (when it differs; `unlimited`), data type, byte order, chunks and chunk count, filters (gzip level, plugins by ID), decoded size, `Values`, attributes                                                                    |
| Link    | Target, and for an external link its file                                                                                                                                                                                                                    |

`Values` reads a block from the dataset's origin: up to 100 along the first
dimension, 20 along the second and 1 along any other (`h5PreviewBlock`).
Variable-length strings are read by hyperslab without h5wasm's whole-dataspace
reclaim, which aborts its module after a slice; other variable-length types
are read whole up to 10,000 elements. Booleans show as `True`/`False`, enums
by name, compounds as `{name: value}` (1D compounds get a column per member),
array types as a list per element, opaque and bitfield elements by their bytes
as h5dump writes them (`64:65:66`), and float32 as numpy prints it. The first
element is read through HDF5 before the block, so a read HDF5 cannot make
(values in an external storage file) fails rather than showing whatever memory
held.

Attributes keep their shape, NaN and infinities, 64-bit integers past 2^53
exactly, opaque bytes as above, and references as "object reference" or
"region reference".

`Read Values` and `Retry` give way to "Reading…", so focus moves to it, and
then to the `Values` heading, or to `Retry` if the read fails.

| State       | Shows                                                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unavailable | Why: no dataspace, an HDF5 plugin filter, or variable-length elements in a dataset too large to read whole                                                                                                                                                                                              |
| Asking      | When the chunks touched, or the span of a contiguous dataset, are over 4 MB (`AUTO_READ_VALUES_BYTES`): how much it may read, and `Read Values`. Smaller datasets read on selection. A ragged array or a compound with variable-length members is read whole, so its cost is unknown and it always asks |
| Reading     | "Reading the first values…" (`role="status"`)                                                                                                                                                                                                                                                           |
| Failed      | The error's title and message (`role="alert"`), with `Retry`                                                                                                                                                                                                                                            |
| Read        | "All N values." or "The first R × C, of shape.", and a table "Values" with indices                                                                                                                                                                                                                      |

### View Options

| Control                        | Type             | Values / default                                | Notes                                                                                                                                  |
| ------------------------------ | ---------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Library`                      | Select           | The first library an obs library column names   | Visium `.h5ad` with several libraries in `uns/spatial`. Reloads the dataset without reading the file again; the ROI is cleared. `vlib` |
| `Table`                        | Select           | Chosen automatically                            | SpatialData. Disabled with one table. Changing it reloads the store, and the coordinate system, image, and units are chosen again      |
| `Coordinate system`            | Select           | Chosen automatically                            | SpatialData. Disabled with one coordinate system. Changing it reloads the store, and the image and units follow the new system         |
| `Image`                        | Select           | Highest-resolution image in the system, or None | SpatialData. Disabled with fewer than two images. Changing it reloads the store                                                        |
| `µm per unit` + `Set` / `Auto` | Number + buttons | Declared, estimated, or unknown                 | SpatialData. `Set` overrides the scale; `Auto` returns to declared or estimated units. A note shows where the scale came from          |

The Visium controls sit in a "Visium dataset" panel (`VisiumDatasetControls`)
with read-only rows: "Dataset type" (`Visium (Space Ranger)` or `Visium
(H5AD)`), "Spots" (spots shown × 55 µm, and how many are off the tissue),
"Library" (a select when the file has several), "Chemistry" when known, and
"Scale" (µm per pixel and its source). See
[Standard Visium](./modalities/visium.md#units-and-coordinates).

The SpatialData controls sit in a "SpatialData view" panel with a "Dataset
type" row (`SpatialDataDatasetControls`). See
[SpatialData](./modalities/spatialdata.md#catalog-and-view-selection) for how
the defaults are chosen and
[Units and extent](./modalities/spatialdata.md#units-and-extent) for the scale
sources.

### About

A dataset loaded through a [dataset manifest](./dataset-manifest.md) with a
`name`, `description`, or [`source`](./dataset-manifest.md#source) shows them
here (`DatasetAbout`): the source repository and accession link to the
deposit, followed by the licence and citation.

### Diagnostics

`Diagnose Dataset` runs `runDatasetDiagnostics` for the URL; the download icon
saves `diagnostics-<timestamp>.json`, where the timestamp is the dump's
`generatedAt` in UTC to the second with `-` for `:` (for example
`diagnostics-2026-11-17T14-05-09Z.json`). A signed address loses its query
wherever the dump has it, the page address's `#dataset=` included. The
transcript layer is written as counts (points, groups, bins), not the points
themselves. Then
(`src/components/AppStatusPanels.tsx`):

| Panel                 | Shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Diagnostics           | Per-check pass / warning / fail with a summary line; a check that did not pass shows its message under its label, and each label carries its message as a tooltip. An address with no dataset says why, as Load issues does (no file found, no response, an error status, or files the app does not read); a GET check that fails without a response on a host that hides its error responses names the file as most likely missing                                                                                                                                                                                                                                                                                                                                            |
| Data access notes (n) | Closed by default. Holds the Matrix Warning (Xenium `cell_feature_matrix.zarr.zip` has no CSC arrays, so ROI gene stats use the slower H5 path) and Fallbacks (up to 16 notices when a slower or partial path was used, plus "Zarr decoding" while Zarr chunks are decoded on the main thread because the decode workers failed, until reload)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Load issues           | Structured errors from any workflow (`role="alert"`). A dataset that does not load says why: "Dataset not found" (every file checked is absent: HTTP 404, 403 from buckets that deny listing, or left out of the folder listing), "Access denied" (401), "Request blocked" (no response: CORS or network; for `http://` data opened from an HTTPS site it says how to allow the read or avoid it), "Host not responding" (no answer within the 15 s timeout), "Host server error", "Request refused" (another 4xx, such as 400, 405 or 429), "Unsupported dataset layout" with the files it did find, or "Not a web address" (no `https://`, `http://` or leading `/`; nothing is requested). It lists the first six files checked and offers `Run Diagnostics`. ⓘ counts them |
| Log (n)               | Closed by default. Up to 32 timestamped activity entries, newest first; `Clear` empties it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

An AnnData table (`.h5ad`, AnnData Zarr or Icechunk) has rows of its own after
the file or store check: its schema, `/X`, obs and var counts and names,
`/raw/X`, layers, spatial coordinates, a Visium layout where `uns/spatial` has
one, and the size of the open walk (groups and arrays read, requests and bytes,
warning above 50 range requests or 32 MiB for an `.h5ad`, or 500 requests for a
Zarr or Icechunk open). An `.h5ad` file's schema is read by range, so not on a
host without Range support. Each row, and what makes it warn or fail, is in
[Diagnostics](./modalities/h5ad.md#diagnostics).

With debug info on, the deck.gl layer count and the
[performance budget](./architecture.md#performance-budget) profile follow.

## Narrow Screens

Under 860 px wide (`useNarrowScreen`, `max-width: 859.98px`, the query every
stylesheet's narrow rules use too) the shell folds up:

- The tools fold into a menu: its button shows the active tool ("Tools:
  Pan"), and it lists each tool with its key and, when off, why. Picking one
  closes the menu and returns focus to its button. The brand is
  hidden, the summary chip is read out but not shown, and Screenshot and
  Share show only their icons. The Magic Lens options appear only while the lens is on. The dataset
  name gives way to the buttons, ending in "…".
- The window toggles fold into a `Panels` menu beside Share, listing
  `Embedding`, `Plots` and `Query` with the open one pressed. Picking one
  closes the menu.
- The layer panel becomes a bottom sheet whose 56 px handle says "Layers" and
  what colours the cells ("Cells: graphclust"). Tapping it, or `\`, opens it
  to at most 65% of the screen. It is the same panel as on wide screens, so a
  gene search or other half-done entry survives a resize across 860 px.
- Cards dock at the bottom of the canvas as full-width sheets, above the
  layer sheet's handle, and the zoom buttons, scale bar, legend and toasts
  rise above them. The Embedding, Plots, Cell Query and Python panels take
  the canvas's width, one at a time: opening one closes the others and the
  Dataset info drawer. Opening a window or a card folds the layer sheet. Where a link
  or a wider screen left several open, the one in front shows (else the first
  in the top bar's order), its button alone pressed; the others show again
  once the screen is 860 px or wider.
- A full-width panel's grip changes only its height (up and down arrow
  keys), so the width it has on a wider screen stays.
- The legend stays at the bottom left and cannot be moved; one moved on a
  wider screen goes back to its place there.

On any screen, a popover from the top bar (the menus, Help, Settings and the
tools' options) opens under its button but stays 8 px inside the window
(`useKeepOnScreen`, `src/components/ui/useKeepOnScreen.ts`): one that would
run off a side moves back onto the screen, and one taller than the room below
the bar scrolls inside itself. Where that scrolling would hide its start, as
Help's in a landscape phone, the popover itself takes focus and opens at the
top; Tab goes on to its first control. The Embedding, Plots, Cell Query and
Python panels scroll their body when the window is too short for it, and in a
window under 600 px high, as at 200% to 400% zoom, keep 120 px (160 px for
the embedding) for their plot or table. The store structure drawer scrolls
when the header, the tree's least height and the details do not fit.

## Platform Availability

From the capabilities in `src/features/app-shell/platformAdapter.ts`:

| Feature                                        | Xenium                  | Atera                                       | Visium        | Visium HD         | MERSCOPE         | CosMx            | H5AD             | SpatialData      | Image            |
| ---------------------------------------------- | ----------------------- | ------------------------------------------- | ------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| Cells section                                  | ✓                       | ✓                                           | Spots         | Bins              | ✓                | ✓                | ✓                | ✓                | —                |
| Transcripts section                            | ✓                       | Selected genes                              | —             | —                 | —                | —                | —                | —                | —                |
| All-feature transcripts                        | Native density + exact  | Cell summary                                | —             | —                 | —                | —                | —                | —                | —                |
| ROI transcript export                          | ✓                       | Selected genes                              | —             | —                 | —                | —                | —                | —                | —                |
| Magic Lens                                     | ✓                       | ✓                                           | Spots         | ✓                 | ✓                | ✓                | ✓                | ✓                | —                |
| Cell card                                      | Cell Info + Z histogram | Observations + Z histogram (selected genes) | Observations  | Bin Info          | Observations     | Observations     | Observations     | Observations     | —                |
| Cell-id annotations                            | ✓                       | ✓                                           | ✓             | —                 | ✓                | ✓                | ✓                | ✓                | —                |
| GeoJSON shapes                                 | ✓                       | ✓                                           | ✓             | ✓                 | ✓                | ✓                | ✓                | ✓                | ✓                |
| Cell boundaries                                | ✓                       | ✓                                           | Spot outlines | Segmented outputs | ✓ (read whole)   | ✓ (read whole)   | Attached labels  | ✓ (shapes)       | Imported         |
| Nucleus boundaries                             | ✓                       | ✓                                           | —             | ✓                 | —                | —                | —                | ✓ (shapes)       | —                |
| Selection card                                 | Cells                   | Cells                                       | Cells (spots) | Bins              | Cells            | Cells            | Cells            | Cells            | New shape        |
| Plots panel                                    | ✓                       | ✓                                           | ✓             | —                 | ✓                | ✓                | ✓                | ✓ (with a table) | —                |
| Cell Query panel                               | ✓                       | ✓                                           | Spots         | —                 | ✓                | ✓                | ✓                | ✓                | —                |
| Python panel                                   | ✓                       | ✓                                           | Spots         | —                 | ✓                | ✓                | ✓                | ✓                | —                |
| Python `cells.gene(…, layer=)`                 | —                       | —                                           | ✓ (an .h5ad)  | —                 | —                | —                | ✓                | ✓ (with a table) | —                |
| Bin size control                               | —                       | —                                           | —             | ✓                 | —                | —                | —                | —                | —                |
| SpatialData view options                       | —                       | —                                           | —             | —                 | —                | —                | —                | ✓                | —                |
| Visium image, library, and off-tissue controls | —                       | —                                           | ✓             | —                 | —                | —                | —                | —                | —                |
| Boundary limit                                 | ✓                       | ✓                                           | ✓             | Disabled          | ✓                | ✓                | ✓                | ✓                | ✓                |
| Morphology checkbox label                      | Morphology image        | Morphology image                            | Tissue image  | Tissue image      | Morphology image | Morphology image | Morphology image | Morphology image | Morphology image |

## Shareable URL

`src/data/shareableState.ts` writes the state to the URL hash (debounced
160 ms, with `xv=2`). Numbers are rounded to three decimals. Version 2 links
leave out every value that is at its default (`DEFAULT_SHAREABLE_STATE`), so a
missing parameter means the default. For a dataset with a
[manifest](./dataset-manifest.md#defaults), the manifest's `defaults` take the
place of the app's: a value equal to the manifest's is left out, and one set
back to the app default is written, so the manifest does not bring its value
back. A manifest's `genes` without `colorCellsBy` open in Gene expression, so
that is its colour mode here. `cellBounds` and `nucleusBounds` are always
written, because a load picks their default by platform when a link is silent,
and `boundaryLimit` only when it differs from the device's own limit, so each
reader keeps theirs. Version 1 links, which wrote every value, still open as
before. `Share` in the top bar copies the link for the current state, which
the address shows up to 160 ms later, and says "Link copied" for 2.5 s after
the latest copy. When the link leaves out GeoJSON shapes that are too large
for it, the message goes on to say so and stays for 6 s.
Until the dataset a link names has opened, failed or been cancelled, or
another dataset is opening, the address and the copied link stay the link it
was opened with: the load applies its `card`, `roi`, `channels`,
`channelColors`, `z`, `t`, `p` and `shapes` later. After that the link keeps
those until they apply: `channels`, `channelColors`, `z`, `t` and `p` while
the image opens, a bin or outline `card` until it loads in view, `roi` until
ROI queries can run, and `shapes` until the dataset is ready. Another
selection or dataset drops them. A link names the dataset's full address, so
the link to a presigned dataset carries its signature or token: anyone with
the link can read the dataset until the signature expires.

The query string is read on startup too, except under a version 2 hash,
which is the whole link; under any other hash, the hash's values win. Once the
hash is written, the query string keeps only keys a link does not set, such as
`debug=`, so a value the view no longer has, such as a closed compare panel,
does not come back on reload.

Opening another dataset adds a browser history entry; every other change
replaces the current one (15.3-C). The dataset a collection link (`collection=`
without `dataset=`) opens is that link's, so it replaces the link's entry too.
Back returns to the previous dataset, or to the start screen (or the page
before a collection link): when Back or Forward reaches an entry for another
dataset, the page reloads that entry's link, with its view and settings. A
link typed or pasted into the address bar for the open dataset reloads the
page with that link too. A hash with no link values in it, such as an in-page
anchor, reloads nothing: the address the page wrote is put back.

| Parameter                                                                                                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collection`                                                                                              | The open [dataset collection](./dataset-collections.md)'s URL                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `collectionView`                                                                                          | How the collection bar shows its datasets: `grid` (`Expand`) or `names` (`Previews` off). Left out for the previews in a row. Written only with `collection`                                                                                                                                                                                                                                                                                                                                                        |
| `collectionOrder`                                                                                         | How the collection bar orders each group's datasets: `expression` (`Order by mean expression`, by the mean of the selected genes per cell, highest first). Left out for the collection's own order. Written only with `collection`                                                                                                                                                                                                                                                                                  |
| `collectionPreviewSize`                                                                                   | The width of each preview in the collection grid, in CSS px, from its `Size` slider: 100 to 600. Left out at 150. Written only with `collection`                                                                                                                                                                                                                                                                                                                                                                    |
| `compare`                                                                                                 | A section shown [side by side](#sections-side-by-side) with the open dataset, by its URL as in `dataset`; repeatable, in the panels' order. Once the collection is read and its dataset open, only the first three other sections in the open dataset's `coordinateSystem` stay. Written only with `collection`                                                                                                                                                                                                     |
| `sectionView`                                                                                             | `3d` while the collection's serial sections are stacked in 3D (the collection bar's `Stack in 3D`; see [3D Stack](dataset-collections.md#3d-stack))                                                                                                                                                                                                                                                                                                                                                                 |
| `sectionCamera`                                                                                           | The stack's camera once it is moved: target x, y and z, zoom, rotation about x and orbit. Written only with `sectionView=3d`                                                                                                                                                                                                                                                                                                                                                                                        |
| `sectionDepth`                                                                                            | The stack's `Depth`, × the true spacing, once it is changed. Written only with `sectionView=3d`                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sectionRange`                                                                                            | The depths, in µm, of the first and last section the stack shows (`First section`, `Last section`) while not all are. Written only with `sectionView=3d`                                                                                                                                                                                                                                                                                                                                                            |
| `dataset`                                                                                                 | The loaded dataset's URL (loaded automatically). Typing in the address box does not change it until that dataset loads                                                                                                                                                                                                                                                                                                                                                                                              |
| `reader`                                                                                                  | The reader the loaded dataset was opened with in place of detection (the address field's cog): `xenium`, `atera`, `visium`, `visium-hd`, `merscope`, `h5ad`, `spatialdata` or `image`. Written only with `dataset`, and left out when the dataset was detected; any other value detects                                                                                                                                                                                                                             |
| `annotationUrl`                                                                                           | The URL of labels imported by URL into the open dataset, while they are shown; imported automatically into the link's dataset (with `groups`, after the set loads, whose labels it adds to), keeping the link's `cellColor`                                                                                                                                                                                                                                                                                         |
| `groups`                                                                                                  | The dataset's own annotation set that was loaded, such as `analysis:0` (loaded automatically, keeping the link's `cellColor`; a hand-written link without `xv` or `cellColor` colours cells by it). Until it loads, a link for the same dataset keeps the opening link's `groups`; another dataset's link leaves it out                                                                                                                                                                                             |
| `customImageUrl`, `customImageOpacity`                                                                    | Custom image layers (repeatable, in order). Left out while they are the ones the dataset's [manifest](./dataset-manifest.md#custom-image-layers) or [collection entry](./dataset-collections.md#custom-image-layers) opens, `customImageOpacity` then giving their opacities if changed; `customImageUrl=` alone when the user removed those                                                                                                                                                                        |
| `customImageZ`                                                                                            | A z-stack custom image layer's zero-based z plane (repeatable, in the order of `customImageUrl`): empty for a layer on the plane its image opens on, and left out when every layer is. Without `customImageUrl` it sets the planes of the manifest's or collection entry's layers, by position                                                                                                                                                                                                                      |
| `segmentation`, `segmentationFormat`, `segmentationUnits`                                                 | An image's [imported segmentation](./image-only-and-geojson.md#imported-segmentations), by URL (a picked file is not written). `segmentationFormat` (`label-tiff`, `label-zarr`, `geojson`, `wkt`, `parquet`) only when the name does not tell it; `segmentationUnits=micrometers` for polygons in micrometres. Opened over the link's dataset in place of a manifest's segmentation                                                                                                                                |
| `cells`                                                                                                   | The pyramid level the segmentation's [cells](./image-only-and-geojson.md#cells-from-a-segmentation) were measured at; the link opens the cells view, measuring without asking up to 4 GiB read. Written with `segmentation` once cells are measured                                                                                                                                                                                                                                                                 |
| `genes`                                                                                                   | Selected genes (comma-separated; `%` and `,` inside a name are written `%25` and `%2C`, as for `hiddenClasses`). Empty (`genes=`) when the user removed a manifest's default genes                                                                                                                                                                                                                                                                                                                                  |
| `matrix`                                                                                                  | The AnnData expression matrix gene numbers are read from, when not `/X`: `raw` for `/raw/X`, `layers/<name>` for `/layers/<name>`. A link that names a matrix the table lacks, or cannot read, says so and reads `/X`. Collection previews read it too                                                                                                                                                                                                                                                              |
| `geneSets`                                                                                                | Saved gene sets in their listed order, `;`-separated: name, score and genes joined by `\|`, the genes by `,`. `%`, `;`, `\|`, `,` in a name or gene are written `%25`, `%3B`, `%7C`, `%2C`. Restored with the dataset the link names                                                                                                                                                                                                                                                                                |
| `view`                                                                                                    | Target x, y, z, zoom, for the dataset the link names, when it first opens. A dataset opened after it, or the same one loaded again, starts fitted to its extent                                                                                                                                                                                                                                                                                                                                                     |
| `roi`                                                                                                     | The selection in the Selection card: `box:minX,minY,maxX,maxY` or `lasso:x,y;x,y;…`. Other selections are not in the link                                                                                                                                                                                                                                                                                                                                                                                           |
| `tab`                                                                                                     | Read from older links, which named a control tab, and mapped: `dataset` → info drawer (not in a version 1 link, where every link said `dataset`), `layers` → Image, `genes` and `annotations` → Cells, `transcripts` → Transcripts, `roi` → `tool=box`, `cell` → the Embedding panel and `card=cell`, `magic-lens` → `tool=magic-lens`                                                                                                                                                                              |
| `panel`                                                                                                   | Exactly what is open: layer sections (`image`, `cells`, `segmentation`, `transcripts`, `annotations`), `info` (the info drawer), `embedding` (with `embedding-docked` while it is docked beside the view), `plots`, `query` and `python`, comma-separated. Left out while only the default section is open, even after others were opened and closed; only what the dataset has; `panel=info` is the drawer with every section closed                                                                               |
| `tool`                                                                                                    | The active tool: `box`, `lasso`, `measure` or `magic-lens`; left out for Pan. Replaces `lens=1`, which version 1 links still use                                                                                                                                                                                                                                                                                                                                                                                    |
| `plot`                                                                                                    | The Plots panel's plot: `violin`, `heatmap`, `neighbourhood` or `scatter` (Gene vs gene); left out for the dot plot                                                                                                                                                                                                                                                                                                                                                                                                 |
| `query`                                                                                                   | Cell Query's conditions, `;`-separated: column, operator and values joined by `\|`; class IDs joined by `,`, or the bounds. `%`, `;`, `\|`, `,` in a part are `%25`, `%3B`, `%7C`, `%2C`. Image columns are `image:{mean or above}:{level}:[z{plane}:][t{threshold}:][r{radius}:]{channel}`, such as `image:above:2:t2188:Channel:0\|at-least\|40`, and are measured as the link opens. Distance columns are `near:{set}:{class},{class}`, with `%`, `:` and `,` in the set and classes written `%25`, `%3A`, `%2C` |
| `card`                                                                                                    | `cell:<id>`, `bin:<id>` (Visium HD) or `boundary:<id>` (an outline without a cell): the selection, made again once it is loaded in the link's view                                                                                                                                                                                                                                                                                                                                                                  |
| `hidden`                                                                                                  | Hidden layers: `image`, `cells`, `annotations`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `hiddenClasses`                                                                                           | Hidden annotation classes: comma-separated class IDs such as `analysis:leiden:3`; `%` and `,` inside an ID are written `%25` and `%2C`. Applied once the set loads. A set with more classes hidden than shown is written by its shown classes in `shownClasses` instead                                                                                                                                                                                                                                             |
| `shownClasses`                                                                                            | For a set with more classes hidden than shown, such as after "only this class": the shown class IDs, written as `hiddenClasses` is; the set's other classes are hidden once it loads                                                                                                                                                                                                                                                                                                                                |
| `hiddenSets`                                                                                              | Hidden annotation sets, as the set's eye hides them: comma-separated set IDs such as `analysis:leiden`, written as in `hiddenClasses`. Applied once the set loads                                                                                                                                                                                                                                                                                                                                                   |
| `classColors`                                                                                             | Annotation class colours changed from those the set's classes open with (the dataset's own, else the palette): `id:rrggbb` entries by class ID, comma-separated and written as `hiddenClasses` is, such as `analysis:leiden:3:ff7f0e`. A colour set back is left out. Applied once the set loads. Only the dataset's classes, not ROI, query or imported ones                                                                                                                                                       |
| `shapes`                                                                                                  | The GeoJSON shapes, drawn or imported: compact JSON of what `Export GeoJSON` keeps, deflated and written as base64url, in micrometres. Written last, and left out above 16,384 characters, with a notice. Restored once the dataset is ready; a bad value is ignored with a message. See [Shapes in the share link](./image-only-and-geojson.md#shapes-in-the-share-link)                                                                                                                                           |
| `scale`, `score`, `detail`, `cellColor`                                                                   | Gene scale, signature score, expression detail, cell colour mode. A version 1 link with `genes` opens in Gene expression whatever `cellColor` says, as such links looked before that mode existed                                                                                                                                                                                                                                                                                                                   |
| `geneRange`                                                                                               | The Gene scale's range when set: `min,max`, an end left empty for Auto, such as `,10`. The max may be a percentile of each dataset's scores above 0, such as `,p95`, which follows the data like Auto at that percentile. `,` is Auto, written only to undo a dataset manifest's `geneRange`                                                                                                                                                                                                                        |
| `cellTrack`                                                                                               | Selected `Metadata` track id; written only when `cellColor=metadata`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `coord`, `measureUnit`                                                                                    | `um` or `px`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `morphology`, `cellBounds`, `nucleusBounds`, `hoverTips`                                                  | Booleans                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `legend`, `minimap`, `navButtons`, `scaleBar`, `axes`                                                     | [Settings](#settings) overlay toggles: `1` shows, `0` hides                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `boundaryLimit`                                                                                           | Boundary limit; left out at the device's own limit (2,500 compact, 100,000 otherwise)                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `simplifyOutlines`                                                                                        | `0` draws every vertex of large outline sets (`Simplify outlines` off); left out while on                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `imgOpacity`, `cellFill`, `cellBoundary`                                                                  | Opacities (0–1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `cellSize`                                                                                                | Cell point size multiplier; snapped to the nearest slider step                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `channels`                                                                                                | Enabled image channel IDs, comma-separated and written as `genes` is                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `channelColors`                                                                                           | Image channel colours changed from those the channels open with (the image's own, or a [manifest's or collection's](./dataset-manifest.md#defaults) `channelSettings`): `id:rrggbb` entries by channel ID, comma-separated and written as `genes` is, such as `Channel:0:ff00ff`. A colour set back is left out. Contrast windows are not in the link                                                                                                                                                               |
| `z`                                                                                                       | Zero-based z plane of an OME-TIFF, OME-Zarr, ND2 or NDPI (focal plane) z-stack dataset image                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `t`                                                                                                       | Zero-based time point of an OME-Zarr dataset image with a `t` axis, or of an ND2 time-lapse; while Play runs, the time point it started from until it stops                                                                                                                                                                                                                                                                                                                                                         |
| `p`                                                                                                       | Zero-based stage position of an ND2 dataset image taken at several                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `imageView`                                                                                               | `3d` while the [3D view](#3d-view) is open; `2d` only to undo a manifest's `3d`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `cellView`                                                                                                | `3d` while the [3D cell view](#3d-cell-view) is open; `2d` only to undo a manifest's `3d`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `roiView`                                                                                                 | `3d` while the [3D selection view](#3d-selection-view) of the `roi` selection is open                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tx`, `txDetail`, `txFilter`, `txGene`, `txBudget`, `txQv`, `txSize`, `txOpacity`, `txDensity`, `txColor` | Transcript controls. `txFilter` is the chosen `Feature filter`, not the All features shown while no gene is selected, so such a link leaves it out. `txQv` and `txSize` outside the controls' 0–40 and 1–6 are brought within them                                                                                                                                                                                                                                                                                  |
| `lensScope`, `lensRadius`                                                                                 | Magic Lens controls (`lens=1` in older links turns the lens on; their `lensQv` is ignored)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `sdTable`, `sdCs`, `sdImage`, `sdUm`                                                                      | SpatialData table, coordinate system, image, and µm-per-unit override                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `mimg`                                                                                                    | MERSCOPE `.vzg` image as `<stain>_z<plane>`, or `none`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `aimg`                                                                                                    | Atera: `3d` while the 3D DAPI stack is shown instead of the 2D image (`Morphology`)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `vimg`, `vlib`, `voff`                                                                                    | Visium tissue image (`hires`, `lowres`, `none`), library (only with several), and `1` when off-tissue spots are shown                                                                                                                                                                                                                                                                                                                                                                                               |
| `debug`                                                                                                   | `1` turns on `Show debug info` in [Settings](#settings) when the page opens. Read from the query string or the hash, never written: `?debug=1` stays in the address and copied links; `#debug=1` goes when the hash is next written                                                                                                                                                                                                                                                                                 |

A `geneRange` whose top is not above its bottom, 0 when the bottom is
empty (`,0`, `,-3`), is ignored.

A link with `dataset` skips the [start screen](#start-screen).
Dataset-specific values (genes, saved gene sets, ROI, GeoJSON shapes, channels,
z plane, boundaries, colour modes, lens, SpatialData view)
are restored only when the loaded URL matches the shared `dataset`. A restored
ROI is added to the selections as "Shared ROI" once ROI queries can run (after
dataset preparation, or once Visium HD bins load); a saved selection with the
same outline is shown instead, as after a Visium off-tissue toggle.

Hidden annotation classes and sets are saved (`hiddenClasses`, `hiddenSets`)
and applied when the link loads those annotations. So are the colours of the
set's classes changed from the ones they open with (`classColors`): the other
classes open with their usual colours. GeoJSON shapes are saved as `shapes`,
unless they are too large for the link. Not saved: the layer panel collapse,
the measurement line, a pinned transcript, annotation labels made or imported
in the viewer and their colours, and selections other than the card's.

## State

- `src/store/viewerStore.ts` (Zustand) holds the address box, which starts
  empty.
- Recent datasets are in `localStorage` and the example index in
  `sessionStorage` (see [Start screen](#start-screen)).
- All other UI state is React state in
  `src/features/app-shell/useAppDomainState.ts`, grouped by area
  (annotations, analysis, cells, dataset, genes, layers, Magic Lens,
  morphology, ROI, runtime, selection, transcripts, Visium HD), plus the open
  panels (`shellPanels` in `App.tsx`, written to the link as `panel=`).
- Blocks and cards make their own control element IDs with `useId`.
