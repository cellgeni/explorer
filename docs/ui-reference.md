# UI Reference

Every UI component and user-facing control, with the source file that renders
it and the platforms that show it. For task-oriented instructions see the
[User guide](./user-guide.md); for how data reaches the UI see
[Architecture](./architecture.md).

Platform names used in these pages: **Xenium**, **Atera**, **Visium**,
**Visium HD**, **H5AD**, **SpatialData**, **Image** (image-only sources).

## Pages

One page per part of the interface; the layout and where state lives are below.

- [Start Screen](./ui-reference/start-screen.md): what the canvas shows before a
  dataset opens: the address, recent datasets and the examples.
- [Collection Bar](./ui-reference/collection-bar.md): a collection's bar of
  datasets and previews, and sections side by side.
- [Top Bar](./ui-reference/top-bar.md): the tools, panel toggles, Settings,
  Share and Screenshot.
- [Layer Panel](./ui-reference/layer-panel.md): the Image, Segmentation, Cells
  (Spots, Bins), Transcripts and Annotations sections.
- [Cards](./ui-reference/cards.md): the Selection, Cell (Spot, Bin), Transcript
  and Magic Lens cards.
- [Embedding Panel](./ui-reference/embedding-panel.md): UMAP, t-SNE and other
  obsm views beside the spatial view.
- [Plots Panel](./ui-reference/plots-panel.md): dot plots, violins, heatmaps and
  neighbourhoods.
- [Cell Query Panel](./ui-reference/cell-query-panel.md): finding cells by their
  classes and values, and the table of matches.
- [Python Panel](./ui-reference/python-panel.md): the console that reads the
  open dataset's cells.
- [Canvas](./ui-reference/canvas.md): the 3D views, legend, navigation, picking,
  tooltips, measurement, ROI drawing, minimap, axes, messages and undo.
- [Info Drawer](./ui-reference/info-drawer.md): run metrics, slide images,
  opening another dataset, the store and file browser, view options, About and
  diagnostics.
- [Narrow Screens](./ui-reference/narrow-screens.md): how the shell folds up
  under 860 px.
- [Platform Availability](./ui-reference/platform-availability.md): which
  features each platform has.
- [Shareable URL](./ui-reference/shareable-url.md): every link parameter and its
  default.

## Terms

The words the app and these pages use for one thing each (a11y-ui review
ISS-140, ISS-141):

- **Selection**: a region drawn with Box or Lasso selection, and its card.
  New ones are named "ROI 1", "ROI 2"; ROI (region of interest) is only that
  short name. `Save Selection` keeps its cells as a class.
- **Class**: one label from a dataset's column or clustering, or one saved
  from a selection, a query or a gate. Its **set** is the column it comes
  from ("cluster", "Queries"); Cells › Clusters lists the sets and their
  classes, and `Cell color` › Annotations colours cells by them.
- **Window**: the floating Plots, Query and Embedding views over the canvas.
- **Panel**: the Layers panel; and a section shown beside the main view,
  whose controls are in its pill.
- **Drawer**: Dataset info, and Browse Store.
- **Gene panel**: the genes an assay measures, such as Xenium's 377-gene
  panel.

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

A focused control has a 3 px ring 3 px outside it (`base.css`). Inside a box
that scrolls and would cut that ring off, it is drawn inside the control (the
Cell Query table's column headers, the layer section headers, the gene
options) or the box has room for it (the Cell Query class list, the
collection bar) (a11y-ui review ISS-001).

Small controls are at least 24 px targets (WCAG 2.5.8): a checkbox or switch's
whole label is 24 px high, a slider's input is 24 px high around its track, a
chip's label button and remove button are 24 px, and a window's resize grip is
24 × 24 px (a11y-ui review ISS-008, ISS-045, ISS-071).

An icon button (`IconButton`) and a popover whose button shows only an icon
(`Popover` with `iconTrigger`: Settings, Help, the Measure and Magic Lens
options, the camera alone under 1400 px and the controls of a panel beside)
show their title as the styled `Tooltip` on hover and on keyboard focus,
which a native title never does on focus (a11y-ui review ISS-030). A tooltip
that is only the button's name shows on keyboard focus alone, not after a
click, or as a window opened by a click focuses its Close button; one that
says more shows on any focus. A disabled icon button gets no pointer events,
so it keeps a native title that says why it is off. A tooltip describes its
button only by what the button's name does not already say: none for "Pan"
or "Settings", "needs cells" for "Box selection: needs cells"; a shortcut is
the button's `aria-keyshortcuts` (ISS-029). Escape hides a tooltip that is
only the focused button's name and goes on, as to close the window; one
shown by hovering, or that says more, takes the first Escape (ISS-022). A
popover's button shows no tooltip while its popover is open, and an icon
button that opens a grid or window can do the same (`tooltipSuppressed`),
so the first Escape goes to what it opened (ISS-101). The
end-to-end axe check counts a tooltip as a region of its own, as axe counts
a dialog, since it is drawn at the end of the page over its control.

A number field (`NumberField`) applies typed text on Enter or when it loses
focus, and says "Press Enter to apply" under it while typed text waits; a
step, by the arrow keys, Page Up, Page Down or the stepper buttons, applies at
once (a11y-ui review ISS-003, ISS-145). Enter does not also submit a form the
field is in. Escape puts the last value back. A `min` that is not a whole
number of steps, such as a radius's 0.1, is the field's clamp only, not the
input's, since the browser counts steps from it: 20 then steps to 21, not
20.1 (ISS-070). An `info` text is an InfoTip beside the label, as for a
select. Its range is in its description for screen
readers ("Range 1 to 100 px"). A value past the range is clamped, and the
field says so under it ("Set to 100 px, the highest allowed"). An empty field,
or text that is not a number, puts the last value back and says so ("Not a
number; kept 10"). A value the
field refuses, such as a Gene scale bottom not below its top, stays typed,
marked invalid with a red border, with the reason under it. Two fields that
cross, such as Cell Query's `From` above `To`, are kept, so either can be set
first, but both are marked and one line says so. These lines are polite live
regions, so screen readers read them (a11y-ui review ISS-004, ISS-069,
ISS-076, ISS-077).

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
selected structure tree and Cell Query rows, and a popover's trigger while it
is open) are drawn in Highlight and HighlightText, and the selected card tab is
underlined in Highlight. Bars that show an amount are drawn in CanvasText, and
the layer panel's selects keep the system arrow. `Load Dataset`, drawn by its
fill elsewhere, gets a ButtonText border. Plots figures draw their labels, axes
and marks in CanvasText on Canvas; their series keep their colours.

A message no control shows is said in one polite status line of the page
(`src/components/ui/announce.ts`), whose text changes rather than a status
being added with its text: "Saved {file}." after an export (Plots, the
Selection card, Cell Query, Clusters), and the collection bar's grid, order
and side-by-side changes. Screenshot says its progress, in quarters, and its
"Saved {file}." in a status line of its own popover, which forgets the save
when it closes (a11y-ui review ISS-050, ISS-084, ISS-092, ISS-093, ISS-102,
ISS-139).

## State

- `src/store/viewerStore.ts` (Zustand) holds the address box, which starts
  empty.
- Recent datasets are in `localStorage` and the example index in
  `sessionStorage` (see [Start screen](ui-reference/start-screen.md)).
- All other UI state is React state in
  `src/features/app-shell/useAppDomainState.ts`, grouped by area
  (annotations, analysis, cells, dataset, genes, layers, Magic Lens,
  morphology, ROI, runtime, selection, transcripts, Visium HD), plus the open
  panels (`shellPanels` in `App.tsx`, written to the link as `panel=`).
- Blocks and cards make their own control element IDs with `useId`.
