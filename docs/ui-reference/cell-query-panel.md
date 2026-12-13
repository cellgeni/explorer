# Cell Query Panel

Part of the [UI reference](../ui-reference.md).

The Cell Query panel finds cells by their classes and values and lists them in a
table ([plan 23](../plan/phases/23-cell-query.md); `src/features/query/`,
`src/features/shell/QueryWindow.tsx`). It opens from `Query` in the top bar and
closes with `Close cell query` or Esc. It sits at the top right of the canvas,
520 × 460 px at first, to the left of the Embedding and Plots panels when they
are open, or as far left as it fits over them, as Plots does. Its grip resizes
it from 360 × 300 px up to the canvas, and its title bar and
`Move the cell query window` move it, as the Embedding panel's do. Its status
line says how many cells match ("1,234 of 56,789 cells match"). Like the Plots
and Embedding windows' status lines, it is a polite live region, so screen
readers read each count without a focus move. It is offered on every platform
with cells or spots but Visium HD, whose bins are not listed one by one.

- `Add condition` and `Add`: pick a column in the list, then `Add` adds a
  condition on it. Moving through the list with the keyboard, or typing a name
  into it, only picks (WCAG 3.2.2). After `Add` the list goes back to
  `Add condition…` and takes focus, and `Add` is off until another column is
  picked. Under `Cell`, the overview's own values where the platform has them
  (`Transcript count`, `Cell area` in µm², `Nucleus count`, `Segmentation`).
  Under `Classes`, the sets Plots' `Group by` lists: the loaded sets, the
  dataset's other sets (read for the query alone, leaving the map and Clusters
  as they are), and `Selections`. A condition on a dataset set keeps matching
  when Clusters loads that set or moves on to another, read for the query alone
  where needed. Under `Genes`, the genes selected in Cells › Genes that the
  matrix holds (with none selected, a note says where to choose them). Under
  `Metadata`, the metadata tracks. Under `Neighbourhood`,
  `Distance to a {set} class` for each set under `Classes` (below), where the
  cells are placed in space. Under `Image`, each fluorescence channel's
  `{channel} mean` and `{channel} % above {threshold}`, measured under every
  cell (below); an RGB image, or one that cannot be measured yet, lists a note
  instead
- Comparison: Classes: `Is one of` or `Is not one of` the classes ticked below.
  Numbers: `Between`, `At least` or `At most`, with `From` and `To` fields whose
  typed text applies on Enter or when they lose focus, with "Press Enter to
  apply" under a field until then; the arrow keys apply a step at once. A number
  condition starts at the column's whole range; a gene's at `At least` 1. `From`
  above `To` is kept, so either can be set first, but both are marked invalid
  and "From is above To, so nothing can match" shows under them
- Classes: A tick per class with its count of cells on the map (as Clusters
  counts them, so Visium spots off the tissue are left out), under its current
  name; a search field over 12 classes. Up to 200 are listed at once; search for
  the others. A class condition with nothing ticked is left out until something
  is
- Distance classes: A distance condition's classes, ticked as above; the label
  names them ("Distance to Cluster 14 (graphclust)"). Ticking another class
  measures again. The condition starts at `At most` 20 µm, "within 20 µm of",
  and is left out until a class is ticked. `About Distance to a class`, beside
  the condition's name, says what is measured: from each cell's centre to the
  centre of the nearest other cell in the ticked classes, or between their
  edges
- `Measure from`: A distance condition's, where the dataset's lengths are
  micrometres and its cells have areas: `Centres`, the default, or `Edges`,
  each cell taken as a disc of its area (below). The label then reads "Edge
  distance to Cluster 14 (graphclust)"
- `Colour Cells`: A distance condition's: adds every cell's distance as a
  metadata track, "Distance to Cluster 14 (graphclust), µm", and colours the
  cells by it. Saving the same distance again replaces the track; Annotations ›
  Metadata tracks removes it. The track keeps the distances by cell, as the
  worker gave them, and colours the cells by their place in the overview
- `Remove the condition on …`: The × beside a condition
- `Clear conditions`: Under `Add condition`, shown with a condition: removes
  them all and the sort, and offers [Undo](canvas.md#undo) ("Cleared 2
  conditions"), which puts them back
- `Resolution`: An image condition's pyramid level, by its µm per pixel and the
  size of its tiles (`0.85 µm/px, 172 MiB (default)` for the Xenium demo's
  DAPI). For an OME-Zarr image the size is its chunks decoded, `up to` what is
  read, as stored chunks are compressed. Level 2, or the coarsest of an image
  with fewer levels, is the default. A finer level reads more and takes longer.
  Changing it measures again
- `Threshold`: `% above` only: the pixel value that counts as above, in the
  image's units, drawn as a line on the channel's histogram (named with its
  range, samples, fullest bin and the threshold, as the channel's histogram is).
  It starts at Otsu's threshold on the pixels auto-contrast samples, leaving out
  zeros (2,188 for the Xenium demo's DAPI). Applies on Enter or when the field
  loses focus, and measures again
- `Radius`: Image conditions where the cells have no area (MERSCOPE,
  SpatialData, AnnData other than Visium): the radius of each cell's disc, 5 µm
  at first. Changing it measures again
- Measuring: `Measuring DAPI… 42%` with `Cancel` while a channel is measured;
  `Measure` starts it again after `Cancel` or a failure. A read over 1 GiB (for
  OME-Zarr, chunks decoded) waits for `Measure` ("Measuring DAPI reads 1.6
  GiB."); one over 8 GiB is refused, suggesting a coarser resolution. A table
  column no condition uses shows the same line below the conditions
- `Read`: Shown with genes whose read is over 32 MiB ("Reading CD3E reads about
  640 MiB of the matrix, uncompressed."): reads them, and later genes of up to
  that size for the dataset without asking. A read over 256 MiB is refused, as
  in Plots
- `Show on map` (Switch, on): While the window is open and a condition leaves
  some cells out, the matching cells are ringed on the map in the selections'
  amber, over Python's layers, and the legend starts with "Ringed: the 194 cells
  Cell Query matches." (printed in a screenshot too). Off, or with the window
  closed, the rings go
- Class name: The name `Save As Class` gives; "Query 1", "Query 2" and so on
  when left empty
- `Save As Class`: Adds the matching cells as one class of a set named Queries,
  ahead of the other classes, and colours cells by annotations, as `Save Selection`
  does. Cells in another shown class keep its colour; hide the other sets in
  Clusters to see the matches alone. Plots can group by the class, and
  `Export Annotations` includes it. The status line then adds what it did,
  such as "Saved Query 1: 194 cells; cells are coloured by annotations.",
  until the conditions change
- `Export CSV`: Every matching cell with the table's columns, in the table's
  order: `cell_id`, then each column (units in the header, numbers as stored).
  The file is `{dataset}-cell-query.csv`
- `Add column` and `Add Column`: pick a column in the list, then `Add Column`
  shows it in the table. Moving through the list with the keyboard only picks
  (WCAG 3.2.2); after `Add Column` the list goes back to `Add column…` and takes
  focus, and once every column is shown it reads `All columns shown` and keeps
  focus rather than turning off. Columns added this way have a `Remove the … column` button in their
  header; a condition's column stays while the condition does
- `Picture`: `No pictures`, or a picture of each cell 20, 40 or 80 µm across. 40
  µm when the dataset has an image (80 µm for Visium spots, 55 µm across), no
  pictures when it has none; the choice stays when the dataset changes
- Table: A row per matching cell, with its picture, its ID and a column per
  condition and added column. The header buttons sort, ascending then
  descending; cells without a value come last either way. The sort ends when its
  column leaves the table, and follows a condition whose column changes, as an
  image condition's does with its threshold, level or radius. Clicking an ID
  selects the cell, opens its card and moves the view to it. Arrow keys, Page
  Up, Page Down, Home and End move between rows. Tab enters the rows at the
  active one, or the nearest drawn row while it is scrolled away, and leaves the
  table. The body is at most 8 million px tall, since browsers stop laying out
  an element at 17.9 to 33.5 million px: past about 111,000 rows with pictures,
  or 285,000 without, the scroll bar spans every row and each pixel of it moves
  more than a pixel of rows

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

How gene columns work ([plan 35](../plan/phases/35-expression-gating.md)):

- A gene's value is what the matrix Cells › Genes reads stores for the cell
  (counts on Xenium and Atera), not log1p. A cell the matrix lists with
  nothing stored is 0; a cell the matrix does not list has no value and
  never matches. The range under the bounds is the gene's lowest to highest,
  and a note says the values are as stored in the matrix (named, such as `X`,
  for an AnnData table), as the legend and Plots may show another scale.
- `Values` beside a gene's bounds takes them as `Stored` values or as
  `log1p` of them; with `log1p`, log1p of each cell's value is compared, the
  range is in log1p, and a line under the bounds says what they are as
  stored values (`Stored values at least 1.718`). Changing it keeps the
  numbers typed.
- Genes are read with Plots' reader and budget, once per gene for the
  dataset; genes needed together are read together, so a CSR table is
  scanned once for them. Their values are placed on the cells in the
  panel's worker. On the Xenium demo, SNAP25 and AQP4 read in one 2.3 s
  read and matched in 0.7 s while the dataset was still loading.
- A condition from a link keeps its gene whether or not it is selected; it
  waits for the gene list, and says so if the matrix has no such gene. The
  link names the gene in the column (`gene:{name}`).

How distances work ([plan 33](../plan/phases/33-neighbourhood-analysis.md)):

- A cell's distance to classes is from its centre to the centre of the
  nearest other cell in any of them, in the dataset's length unit. A cell in
  one of the classes measures to the next cell of them, never to itself. A
  cell with no such other cell gets no value and never matches.
- Under `Measure from` › `Edges`, each cell is a disc of its area, and the
  distance is the gap between the discs: the centres' distance less both
  radii, and 0 where the discs overlap. A cell with no area gets no value,
  and is not a target. Outlines themselves are not read.
- The distances are worked out in the panel's worker from the overview's
  positions, sent once per dataset with the first distance: every cell of
  the Xenium demo to Cluster 14's 54,939 cells in about 0.4 s. The range
  under the bounds is the distances' lowest to highest. Between edges they
  took 0.4 s too.
- A distance column needs cells placed in space: datasets drawn by a UMAP or
  other embedding do not list it. The link keeps the set and classes in the
  condition's column (`near:{set}:{classes}`, or `nearEdges:` between
  edges).
- `Colour Cells` on the demo's 1.4 million cells colours them in about 60 ms
  of the page's thread, where a list of an object per cell took 360 to
  730 ms.

How image columns work ([plan 26](../plan/phases/26-image-channel-conditions.md)):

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
  the canvas shows when the measurement starts, and a time series at its
  time point, which the label names (`DAPI mean (t 5, 0.85 µm/px)`).
- While `Play` runs no measurement starts: one asked for says `DAPI is
measured when Play stops` and starts then, and one already running
  finishes. The image columns offered keep the time point shown when Play
  started, and are measured at it
  ([plan 28-D14](../plan/phases/28-time-points.md)).
- TIFF and OME-Zarr images are measured: Xenium, Atera, MERSCOPE,
  SpatialData, and an AnnData manifest's TIFF, OME-TIFF, QPTIFF or
  OME-Zarr image. A sharded OME-Zarr image (Zarr v3 shards) fails to
  measure with a message, and RGB images are not measured.

How pictures work ([plan 23-D10 to 23-D12](../plan/phases/23-cell-query.md#product-decisions)):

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
