# Embedding Panel

Part of the [UI reference](../ui-reference.md).

The Embedding panel (UMAP, t-SNE or the dataset's `obsm` views) opens from
`Embedding` in the top bar and closes with `Close embedding` or Esc
(`src/features/shell/EmbeddingWindow.tsx`). In a field of this, Plots or
Cell Query, the first Esc leaves the field and the second closes the window,
as in the info drawer. It sits at the top right of the
canvas, 360 × 400 px at first; the grip at its bottom left (`Resize the
embedding window`) resizes it by dragging or with the arrow keys, from 280 ×
260 px up to the canvas, and the plot redraws at its new size. The grip's
description is the size ("360 by 400 px"), announced again after each change.
`Dock the embedding beside the view` (two columns, `aria-pressed`, beside
Move in its title bar) docks it as a column at the canvas's right edge, its
full height: the view (the main view and any panels beside it) narrows by
its width, so the embedding covers nothing. Docked, it has no Move button,
and its grip (`Resize the embedding window`, described "380 px wide") sets
only its width, leaving the view at least 320 px; the Plots and Cell Query
windows open to its left, over the view. Pressed again, it floats where it
was. Under 860 px there is no Dock button, and a docked embedding spans the
canvas as the others do. The link keeps it (`panel=embedding,embedding-docked`).
Dragging its title bar moves it anywhere over the canvas; a press that moves
less than 3 px leaves it in place. The ⠿ button beside Close (`Move the
embedding window`) moves it 20 px per arrow key, and its description is the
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
button), also after a click that did not focus the button, as in Safari: the
button pressed is where focus returns (`recentlyPressedControl`, a11y-ui
review ISS-036). The drawer does the same. A panel, Plots or Cell Query window that a link opens with the page
leaves focus at the top of the page the first time (a11y-ui review ISS-047).

- `Embedding view`: Dataset options (H5AD/SpatialData `obsm` keys) or UMAP /
  t-SNE. A view picked but not loaded stays picked, and the plot keeps the
  loaded one until Load. `About Embedding view`, beside the label, says what an
  embedding is (a11y-ui review ISS-149)
- `Load Embeddings`: Loads the projection. On Visium HD a bin-size switch drops
  it, since it names that bin size's bins. The first time the window opens on
  a dataset that lists embeddings, it loads the view shown by itself; later
  opens load nothing (a11y-ui review ISS-160)
- Scatter plot (`src/features/analysis/EmbeddingPanel.tsx`): Up to 120,000
  points, 2 px across up to 20,000 (1.5 px up to 60,000, 1.2 px beyond), at
  60% white when no annotation colours them (about 6:1 on the plot);
  coloured by annotation when active; ROI members ringed in white, so their
  class colour stays and no class can look like the ROI (a11y-ui review
  ISS-121); selection pink. Click selects the nearest cell or bin (within 9 px) and centres the
  spatial view. The plot is a Tab stop (a11y-ui review ISS-060): while it has
  keyboard focus a ring marks a crosshair, which the arrow keys move by 2.5 %
  of the plot (10 % with Shift); `Enter` or `Space` selects the cell or bin
  nearest it, within the ring's 16 px, and the page's status line says
  "Selected cell {id}." or "No cell at the crosshair. Move it with the arrow
  keys."
- Counts: `Cells` (or `Bins`, `Spots`), `Shown`, `ROI` and `Selected`, in
  the text colour; the accent is kept for what acts (a11y-ui review ISS-170)
- Axes, classes and exports (a11y-ui review ISS-120): the plot's axes are
  named "{embedding} 1" under it and "{embedding} 2" up its left side (the
  coordinates have no unit). While points are coloured by annotation, a key
  under the counts lists the shown classes and "In no shown class" for the
  grey points. `Export CSV` saves every point (not only those drawn) as
  `cell` (or `bin`, `spot`), `{embedding}_1`, `{embedding}_2` and, while
  coloured, `class` (the first shown class that holds it), and `Export PNG`
  the plot at twice its size, at least 480 × 360 px, with a title, the axes'
  names and the key; both are named as the Plots exports are
  (`{dataset}-umap.csv`) and the page's status line says "Saved {file}."
