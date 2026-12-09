# Cards

Part of the [UI reference](../ui-reference.md).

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

**Moving and folding.** Every card folds and moves like a window
(`CardStack`, `src/features/cards/cardPlaceModel.ts`). The chevron before the
grip, `{title} details` (titled "Collapse {title}", "Expand {title}" while
folded; the name stays and `aria-expanded` gives the state, a11y-ui review
ISS-026), folds the card to its header. Expanded, it is not filled, as an
open popover's button is (ISS-027); the body stays mounted, so the tab and scroll are kept. Dragging
the title bar (not its buttons) more than 3 px takes the card out of the stack
to where it is dropped, drawn fixed over the canvas so the stack's scrolling
box does not clip it; the grip, `Move the selection card` (`cell card`,
`spot card`, `bin card`, `transcript card`, `density bin card`,
`feature bin card`, `Magic Lens card`), moves it 20 px per arrow key, and says
where it is. A moved card keeps 12 px inside the canvas at its full height
where the canvas has room: one that grows or unfolds near the bottom slides
up, and one taller than the canvas sits at the top and scrolls. `Home` on the
grip, or a double-click on the title bar, puts it back in the stack. The place
and fold belong to the card, not to what it shows: the next selection, cell or
pinned transcript opens where the last was left, folded or not, as does a card
closed and opened again. Of the moved cards, the one last pressed or focused
is drawn over the others. Under 860 px the cards dock at the bottom and do not
move (no grip), but still fold.

**Which is in front.** Where the canvas is small, the info drawer, the store
structure drawer, the cards, the Embedding, Plots and Cell Query windows and,
under 860 px, the layer sheet overlap. The one last opened, pressed or
focused is drawn over the others (`data-front` on `.shell-body`, set by
`ShellLayout`; EXP-299, EXP-300): a card that appears or shows another cell
(unless focus is in a window or drawer, as when a row of Cell Query opens
its cell's card), a window or drawer that opens, the sheet expanded, or a
press or Tab into any part of one. So keyboard focus never lands on a control another covers,
and a press on what shows of a covered one brings it forward.

| Card                           | Shown when                                                    | Close                                       |
| ------------------------------ | ------------------------------------------------------------- | ------------------------------------------- |
| Selection (the Selection name) | A selection is drawn or chosen (cells, spots, Visium HD bins) | `Close selection` (the selection stays)     |
| New shape                      | Box or Lasso selection is on, on an image                     | `Stop drawing`                              |
| Cell, Spot or Bin              | A cell, spot, bin or Visium HD cell is clicked                | `Clear selected cell` (or spot, bin)        |
| Transcript                     | A transcript or density bin is clicked (pinned)               | `Clear pinned transcript`                   |
| Magic Lens                     | The Magic Lens tool is on, or `Summarise View` ran            | `Turn off Magic Lens` or `Clear Magic Lens` |

## Selection

The card shows one selection from Annotations › Selections: the one drawn last,
or the one chosen there. Under the name, "6,229 cells · 943,210 µm²" (count and
area), or what is running ("Querying genes"). Xenium reads at most 50,000 cells
of a selection and Visium HD 50,000 bins; one with more inside shows "50,000+".
Other platforms read every cell inside. Then `Selection name`, which renames the
selection, and, for cells, `Save Selection`, which adds the selection as an annotation
and colours by annotations; a selection cut at 50,000 cells is saved as "{name}
(first 50,000 cells)". `Redraw` (after the exports) turns on Box or Lasso
selection, as the selection was drawn, and the next shape replaces its outline,
keeping its name and colour; it stays pressed until then, and pressing it again,
Pan or Esc stops it. `Delete` removes the selection, with
[Undo](canvas.md#undo); closing the card keeps it in the list. The card's
selection can also be moved and resized on the canvas
([handles](canvas.md#roi-drawing)). Areas are in µm², or "units²" for a
SpatialData dataset whose units are unknown, as its scale bar and tooltips are.
A box holding no bin gives its tier's bin size, never 0. `Export Transcripts` is
offered only where transcripts are read: Xenium, and Atera's selected genes.
There, `View in 3D` (before the exports) shows the selection's transcripts in
the [3D selection view](canvas.md#3d-selection-view).

- Genes: Genes ranked as Enriched or Most abundant, with % of cells expressing
  inside and outside (see [Genes tab](#genes-tab))
- Cells (Spots, Bins): Cells, mean transcripts and mean area where the cells
  carry them (not on AnnData-backed platforms); for bins, the count, bin size
  and in-tissue count
- Transcripts (or Expression): `Summarise Transcripts`: Magic Lens over the
  selection (D14). Expression where the lens counts UMIs or values

### Genes tab

Phase 15.4-B (`src/features/roi/roiEnrichmentModel.ts`,
`src/features/roi/RoiPanels.tsx`). Up to 20 genes, each with a bar (one accent
fill, as the Cell card's and Magic Lens's share bars and the channel histograms
are; danger and warning stay for alerts, a11y-ui review ISS-169), the share
of cells (spots, bins) expressing it inside and outside, and its mean per
cell inside; under Most abundant also its count and share of all counts.

- `Enriched` / `Most abundant`: Enriched (the default) ranks by log2 fold change
  over the cells outside, shown as "+2.4"; Most abundant by count inside
- `Min % of cells` (spots, bins): Any, 5%, 10% (default), 25% or 50%: leaves out
  genes expressed in fewer of the cells inside, under either sort
- A gene's name (`Colour cells by {gene}`): Makes it the only selected gene and
  sets `Cell color` to Gene expression; pressed while it is selected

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
  heading names it ("Top genes in selection in /raw/X"); choosing another reads a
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

Exports: each file starts with the dataset's name, as Plots' exports do
(`{dataset}`: the file name in the address, decoded, without its data
extensions; a11y-ui review ISS-096). `{name}` in a file name is the
selection's name with its letters and
digits in any script, accents on Latin, Greek and Cyrillic letters dropped;
other scripts keep the marks that are part of their letters (`がん`, `हिन्दी`). `Export GeoJSON` (`{dataset}-{name}-roi.geojson`:
the selection's polygon with its name in `name`, as QuPath and Import GeoJSON
read it, and `objectType` `annotation`; the dataset URL, without a presigned
URL's signature; the cell or barcode count and the time of export,
`exported_at`, in UTC; `hit_cell_limit` is true when Xenium stopped at 50,000
cells), `Export Cells` (`{dataset}-{name}-cells.csv`:
the cells read, so up to 50,000 on Xenium and every cell elsewhere: `cell_id`,
`x_centroid` and `y_centroid` (`x_centroid_um` and `y_centroid_um` where the
dataset's lengths are micrometres; unknown units are not named),
`transcript_counts` and `cell_area` where any cell has them, then a column per
loaded set with each cell's class there, several joined by `; `, as Cell
Query's CSV has its class columns; a11y-ui review ISS-095),
`Export Transcripts`
(`{dataset}-{name}-transcripts.csv`, up to 100,000 transcripts; Xenium, and the selected
genes on Atera; drawing or choosing another selection stops it, as `Clear`
does), or for Visium HD `Export Barcodes`
(`{dataset}-{name}-barcodes.csv`, up to 50,000 bins). The exports, `View in 3D` and
`Redraw` are secondary buttons, as `Save Selection` and the exports in Cell Query and
Plots are (a11y-ui review ISS-158).

Every CSV the app writes ends each row, the last too, with a line break
(a11y-ui review ISS-096). In these CSVs and `{dataset}-annotations.csv`, a field that starts with `=`, `+`, `-`,
`@`, a tab or a line break and is not a number gets a leading `'`, so a
spreadsheet shows it as text rather than running it as a formula. Cell IDs,
labels and gene names come from the dataset or an imported file, so any of them
could hold a formula. Negative coordinates stay numbers. Importing the file as
annotations drops the `'` again (`src/utils/csv.ts`).

On an image, Box and Lasso selection draw GeoJSON shapes: the New shape card
names the next one (`Shape name`), and a finished shape joins the Annotations
section; no cell or gene queries run.

## Cell, Spot or Bin

A click on a cell, spot or bin selects it and opens this card. A click on a
nucleus selects its cell. The selection is marked over the canvas in the
highlight colour: its outline when its boundary or bin is drawn, otherwise a
ring around the point. Esc on the canvas, or closing the card, clears it.

- Cell (`src/features/cells/CellInfoPanel.tsx`). Xenium: ID, position,
  transcripts, nuclei, segmentation, annotations, shape metrics (area,
  diameter, eccentricity, axes, perimeter, circularity), and a "Z-axis
  transcripts" histogram, named with its range and fullest bin ("Most, 15
  transcripts, at 13.3-14.1 µm"; a11y-ui review ISS-127). Visium, H5AD, SpatialData: ID, annotations (when it
  has any) and `obs` values ("Observations"); a Visium spot's barcode is its
  ID. Areas there are in "units²" where a SpatialData dataset's units are
  unknown. Each annotation is a chip that wraps a long class name rather
  than cutting it. While
  `Nucleus boundaries` is on, each of the cell's nuclei in view adds a
  `Nucleus` row (`Nucleus 1`, `Nucleus 2`, … for several) with its area and
  circularity (`CellNucleusRows.tsx`); Atera rows follow the observations.
  Numeric `obs` values below 10 keep four significant digits (`0.0123`), and
  one decimal from 10 up. Then a "Gene expression" list for the cell with a
  search filter (`Gene filter`, a field like the cards' others, a11y-ui review
  ISS-168; `CellGeneExpressionList.tsx`): each gene's count and share of
  the cell's total (`<0.1%` for a share that rounds to 0); a stored NaN or
  infinite value is left out of the list, the total and the shares. The list
  scrolls past 230 px and is a tab stop, so the arrow keys scroll it (a11y-ui
  review ISS-063). Where the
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

## Transcript

The pinned transcript: gene, ID, FOV (not on Atera), cell, QV, X/Y, Z,
nucleus overlap and type. A pinned density bin shows its count, total, level,
source, bin size, selected and hidden counts, and its top genes.

## Magic Lens

"Move the cursor over the tissue…" while the cursor lens waits; then the scope,
transcripts (or UMIs), cells (or bins, or Visium spots), gene count,
selected-gene count and the top 8 genes with bars
(`src/features/roi/RoiPanels.tsx`). Transcripts are left out where the lens
cells have no transcript count (H5AD, Visium and SpatialData tables), and a
gene count cut at 10,000 shows as "10,000+". With the cursor lens
on, a circle and a compact summary also follow the mouse
(`src/components/viewerMagicLensOverlay.tsx`).
