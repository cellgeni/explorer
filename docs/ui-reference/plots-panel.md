# Plots Panel

Part of the [UI reference](../ui-reference.md).

The Plots panel plots the selected genes by the classes of one annotation set,
with the active selection as one more group, by the saved selections, or, with a
collection open, by its datasets: a dot plot, a violin plot or a group-mean
heatmap ([plan 22](../plan/phases/22-plots-panel.md); `src/features/plots/`,
`src/features/shell/PlotsWindow.tsx`). It opens from `Plots` in the top bar and
closes with `Close plots` or Esc. It sits at the top right of the canvas, 480 px
wide at first, or to the left of the Embedding panel when that is open. Until
its grip resizes it, it is as tall as the plot or table it shows needs, down to
its 280 px minimum and up to the canvas less its insets (420 px before a plot
shows). Its controls sit in columns at least 150 px wide, so `Colour` shows
"Shared across genes" whole: two columns in the first window. Where the canvas
has no room there, it opens at its full size as far left as it fits, over the
Embedding panel and in front of it, rather than narrower. Its grip resizes it
from 320 × 280 px up to the canvas, and its title bar and
`Move the plots window` move it, as the Embedding panel's do. `Scale`, `Colour`,
`Gene order`, `Measure from`, `Shuffles` and `Value` each have an InfoTip beside
the label
("About Scale") that defines the term in a sentence or two, from the lines
below.

- `Plot`: `Dot plot`, `Violin`, `Heatmap`, `Neighbourhoods` (which classes sit
  next to which, below) or `Gene vs gene` (one gene against another, below),
  kept in the link as `plot=`. Switching reads nothing again
- `Group by`: Under `Loaded`, the sets loaded in Cells › Clusters, as the lists
  there group them: the dataset's set, each imported file's sets, and selections
  kept with `Save Selection` ("Loaded annotations"). Under `In the dataset`, the
  dataset's other sets, read for the plot alone. Then `Selections`, every saved
  selection as a group. Under `Collection`, `Datasets`: each dataset of the open
  collection, when it has two or more (below). The default is the loaded dataset
  set, else `Selections`, else graphclust or the dataset's first set, else
  `Datasets`. A set once chosen is kept in the link as `groupBy=`, for every
  plot; a link whose set the dataset does not offer gets the default
- `Scale`: `log1p` or `As stored`. `log1p` is the default when every value read
  is a whole number, as counts are; it is off when the matrix holds negative
  values, which look scaled
- `Colour`: Dot plot and heatmap. `Shared across genes`: one range for every
  mean. `Per gene`: each gene from its lowest to its highest mean, like Scanpy's
  `standard_scale='var'`, so a gene with the same mean in every group takes the
  lowest colour. Shared starts at 0 unless a mean is lower
- `Gene order`: Every plot. `As listed`, the default: the gene chips' order.
  `Diagonal`: each gene moves to the group where its mean is highest, while the
  groups keep their order (below). Not kept in the link, as `Colour` is not
- `Include zeros`: Violin, on by default: every cell, with the cells at 0. Off:
  only the cells expressing the gene, which the axis caption says
- `Radius`: Neighbourhoods: cells whose centres (or edges, under
  `Measure from`) are this close or closer are neighbours, 20 µm at first
  ("units" where the dataset's scale is unknown). Typed text applies on Enter
  or when the field loses focus; the arrow keys step by 1 and apply at once
- `Measure from`: Neighbourhoods, where the dataset's lengths are
  micrometres and its cells have areas, as Xenium's `cell_area`:
  `Centres`, the default, or `Edges`: each cell taken as a disc of its area,
  and the radius measured between the discs' edges, so touching large cells
  are neighbours at any radius (below)
- `Shuffles`: Neighbourhoods: how often the classes are shuffled among the cells
  to find the pairs expected by chance: 100 at first, then 200, 500 or 1,000 (up
  to 200 on a compact device), or `None (exact)`: the expected pairs and their
  spread worked out from the class sizes, without shuffling (below)
- `Value`: Neighbourhoods: `Z-score`, or `log2(observed / expected)`. Radius,
  Measure from, Shuffles and Value are kept in the link while the matrix is
  shown (`nbhd=`)
- `X gene`, `Y gene`: Gene vs gene: the genes along the bottom and up the side,
  from those selected in Cells › Genes; the first two at first. Only these two
  are read
- Gate: Gene vs gene: `{gene} from` and `{gene} to` for each gene, in the
  matrix's stored values (counts), bounds included; an empty field leaves that
  side open. Dragging a box on the plot fills them; a box reaching the plot's
  edge leaves that side open; a click clears them. A line under them says what
  the bounds are in, and the axes where they differ ("Bounds in counts; the axes
  show log1p(counts)."), and the next how many cells are inside; with a side
  typed past the other it says "CD3E from is above CD3E to, so no cell can be in
  the gate." instead, and both fields are marked invalid. The gate is a dashed
  line in the text colour over a wider line in the background colour, in the
  panel and the exports, so it shows over bright bins (WCAG 1.4.11)
- `Save As Class`: Gene vs gene, with a gate: adds the cells inside it as a
  class of the Queries set, named in the field beside it ("Gate 1" and so on
  when left empty), and colours cells by annotations, as Cell Query's
  `Save As Class` does. The plot keeps its `Group by`. The line under the
  bounds, a live region, then adds "Saved Gate 1: 174 cells; cells are
  coloured by annotations." while that gate stays
- `Add To Query`: Gene vs gene, with a gate: puts the gate in Cell Query as
  conditions on the two genes (`At least`, `At most` or `Between`; none on a
  gene whose sides are both open), in place of any there on those genes, and
  opens the window
- `Show numbers`: Swaps the plot for a table of each group and gene: cells, %
  expressing and the mean (dot plot, heatmap) or the median and quartiles shown
  (violin). It is also the plot's text alternative
- `Cancel`, `Try again`: Stop reading genes; read again what failed or was
  cancelled, and look up again the saved selections whose cells could not be
  found. Under Neighbourhoods, stop the shuffles, and run them again
- `Read`: Shown when a read is over 32 MiB: reads the genes. Its title gives the
  size
- `Export SVG`: The plot as `{dataset}-{plot}-{set}.svg` (`dot-plot`, `violin`,
  `heatmap`, `neighbourhoods` or `gene-vs-gene`; `{dataset}` is the file name in
  the address, decoded and without its data extensions such as `.h5ad` or
  `.zarr.zip`; letters of any script are kept), drawn from the same model with
  its colours and font written out, so it looks the same outside the app. The
  font is named, not embedded: the app's stack of Avenir Next, DIN Alternate,
  Segoe UI, then the system's sans-serif, so another computer may draw the text
  in its own sans-serif. Gene vs gene's bins are one PNG image in the file,
  linked by `href` and again by `xlink:href` for editors that predate SVG 2. The
  heatmap's file is drawn from its model too. A long group label (over 24
  characters, 28 in the Gene vs gene legend; a gene's over 16) is cut in the
  middle, so the end that tells names of one family apart stays, and the
  figure's description gives it in full. The class labels beside the heatmap and
  neighbourhood tiles in the panel are cut the same way, with the whole name in
  their tooltip. No text in a figure, or in the heatmap and neighbourhood colour
  bars, is under 11 px, the type scale's smallest size
- `Export PNG`: The same drawing as a PNG at `PNG size` times its size,
  marked 300 dpi (`pHYs`), as Screenshot's files are,
  `{dataset}-{plot}-{set}.png`. If the browser cannot draw it, a note under the
  plot says so
- `Background`: The exported SVG and PNG's background: `Dark` (the panel's, the
  default), `White`, or `Transparent, dark text`, which leaves the background
  out. White and Transparent take Screenshot's colours on White: text #1b1a17,
  secondary text #4c4943 and rules #8a867c
- `PNG size`: 1×, 2× (the default), 4× or 8× the plot's size
- `Export CSV`: One row per group and gene, on the plot's scale (`values` says
  which): cells, cells expressing, % expressing, mean, median, quartiles,
  minimum and maximum over every cell, and the median and quartiles of the
  expressing cells. Under Neighbourhoods, one row per pair of classes: the
  radius, unit, what it was measured from (`centres` or `edges`) and the
  shuffles (0 for exact values), each class's cells, the pairs seen and
  expected, their standard deviation, the z-score and the log2 ratio. Under
  Gene vs gene, one row per class and for the cells in none: cells, each
  gene's mean on the scale and, with a gate, the cells inside it and its
  bounds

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

The heatmap has groups down and genes across, each tile coloured by the group's
mean as the dot plot's dots are; groups with no cells are blank. It is drawn on
a canvas so that hundreds of classes stay quick, with the labels as text beside
it and the colour bar under it. Hovering a tile gives its numbers, in a tip that
Escape hides, leaving the window open, until the pointer moves to another tile.
The tip touches its tile, so the pointer can move onto it and rest there; it
goes when the pointer leaves both. The neighbourhood matrix's tip does the same.
The heatmap and neighbourhood images say what their colours mean in their
descriptions ("Colour: mean log1p(counts), from 0 (darkest) to 1.9
(lightest)."). On screen, the groups of marks in the dot plot, violin and Gene
vs gene are hidden from the accessibility tree, which keeps each figure's title
and description; their numbers are under `Show numbers`, which the plot box's
description names. Exports keep the marks' titles.

`Neighbourhoods` shows which classes of the `Group by` set sit next to which
([plan 33](../plan/phases/33-neighbourhood-analysis.md);
`src/features/neighbourhood/`). It reads no gene. Classes run down and across;
each tile is the pair's z-score, or log2 of the neighbour pairs seen over those
expected (one pair added to each), on a scale from blue (fewer than by chance)
through grey (as by chance) to red (more), symmetric about 0 at the largest
value shown. The ends differ in lightness by 3:1 or more, blue the darker, so
the sign reads in grey too. A line under the scale says "Blue: fewer pairs than
by chance. Red: more." Hovering a tile gives the pairs seen and expected, the
z-score and the log2 ratio. The status line says "Neighbourhoods of 24 classes
of graphclust", or how far the shuffles are: "Exact values shown; shuffling 300
of 1,000 on 7 workers". The figure's name ends with what it was measured from
and the expected pairs' basis: "cells with centres within 20 µm, 100 shuffles",
or "exact values".

- Two cells are neighbours when their centres are within `Radius` of each
  other, the edge included. For classes A and B, the pairs seen are the
  neighbour pairs from an A cell to a B cell, each pair counted both ways,
  so a pair of A cells counts twice, as squidpy's `nhood_enrichment` counts
  them. The classes are then shuffled among the cells that have one, and the
  pairs counted again; expected is the shuffles' mean, and the z-score is the
  pairs seen less expected, over the shuffles' standard deviation. Tiles
  where the shuffles never varied are blank. The shuffles are seeded, so the
  same classes and radius give the same matrix, on any number of workers.
- Exact values: shuffling the classes among the cells is drawing the classes
  without replacement, so the expected pairs and their variance follow from
  the class sizes and the pairs' layout (join-count statistics), with no
  shuffle. They are worked out first, in well under a second, and shown
  while the shuffles run; the shuffles' values then replace them. With
  `Shuffles` › `None (exact)` they are the result. They need each cell in
  one class: where cells are in several, the shuffles alone give the values,
  and `None (exact)` asks for a number of shuffles instead.
- Under `Measure from` › `Edges`, each cell is a disc of its `cell_area`, and
  two cells are neighbours when the gap between their discs is within
  `Radius`: the distance between centres less both discs' radii, and 0 for
  discs that overlap. A cell with no area takes no part. Outlines themselves
  are not read.
- On the Xenium demo's graphclust classes at 20 µm the pairs equal
  squidpy's, and the shuffles' z-scores differ from squidpy's as much as
  squidpy's differ between two seeds (about 2%). The exact z-scores differ
  from squidpy's 1,000 shuffles by 1.5% at the median, with every sign the
  same.
- The set's shown classes count, up to 100; hidden classes, classes past
  100 and cells in no class take no part, with a note. A cell in several
  classes counts in each. The selection is left out, as it overlaps the
  classes, and `Group by` › `Datasets` is not offered: the cells of
  different datasets are not in one space. Cells placed by a UMAP or other
  embedding have no neighbourhoods.
- The pairs are worked out in the panel's own worker and kept for the radius
  and measure, so changing the set, `Shuffles` or `Value` finds no pairs
  again. A device holds up to 40 million pairs (16 million on a compact one,
  80 million on a large one), 4 bytes each; past that the panel says how
  many pairs the radius makes and asks for a smaller one. The shuffles are
  shared among up to 4 shuffle workers (1 on a compact device, 8 on a large
  one, never more than the cores less one), each given the pairs once:
  shared where the page is cross-origin isolated, copied otherwise, and then
  only while the copies fit the device's budget. On the Xenium demo, 20 µm
  makes 14.5 million pairs, found in about 1 s; the exact values show in
  about 1 s, and 1,000 shuffles take about 15 s on 7 workers, about 60 s on
  one.

`Gene vs gene` plots one selected gene against another, a point per cell,
coloured by the `Group by` set's classes
([plan 35](../plan/phases/35-expression-gating.md);
`src/features/plots/plotScatter.ts`, `scatterPlot.ts`, `ScatterFigure.tsx`).
It is for gating: finding the cells above or below values of two genes,
such as CD3E and CD8A, and saving them as a class or as Cell Query
conditions. The status line says "CD8A against CD3E by leiden".

- Every cell of the matrix is a point; a cell with nothing stored for a gene is
  at 0. The points are counted into a grid of 2 px squares, each in the mean
  colour of its cells' first classes and more opaque with more cells (60 % for
  one cell, opaque for the fullest square, on a log scale), so a million cells
  draw at once and no class hides another by being drawn last. Cells in no shown
  class are grey (`No class` in the legend). Counts fall on a lattice of whole
  numbers; with few squares filled they are drawn 4 or 6 px across.
- The squares are drawn once, as a PNG at twice the plot's size. The panel
  shows it from a `blob:` URL, since the build's Content Security Policy
  refuses `data:` images; until 2026-12-08 it used a `data:` URL, and the
  plot showed its axes with no squares. `Export SVG` and `Export PNG` hold
  the PNG as a `data:` URL, so the file carries its image. The plot shows
  its axes alone for the few milliseconds the PNG takes.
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
clustered ([plan 22](../plan/phases/22-plots-panel.md#diagonal-gene-order)).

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
  [collection's plots](../dataset-collections.md#plots-across-datasets)). Each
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
  rankings between groups ([Phase 15](../plan/phases/15-interface-redesign.md)'s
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
