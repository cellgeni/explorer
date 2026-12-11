# Phase 35 — Expression Gating

Requested 2026-12-02 as feature A3 of the 2026-12-02 feature and
optimization review (branch `claude/explorer-recommendations-review-1b7e43`,
`REVIEW_PROPOSAL.md`): classify cells by thresholds on genes, such as CD3E
above 2 and CD8A above 1, on Xenium and Atera first. Built the same day: M1
(gene conditions in Cell Query) and M2 (gene against gene in Plots, with a
gate).

The review's scope, as built:

- gene conditions in Cell Query;
- a gene-versus-gene scatter in Plots with box select;
- both feeding Save As Class.

Nothing needs preparing: genes are read from the matrix Plots already reads,
with its reader and budget.

## Decisions

The user asked for the feature without settling these; they are the
defaults chosen while building, each open to change.

- **D1. Genes are listed as Plots lists them.** `Add condition` › `Genes`
  lists the genes selected in Cells › Genes that the matrix holds, so a
  18,000-gene table does not fill the menu. With none selected, a note says
  where to choose them. A condition from a link names its gene in the column
  (`gene:{name}`) and keeps working while the gene is not selected; it waits
  for the gene list, and says so when the matrix has no such gene.
- **D2. Values are stored values.** The matrix Cells › Genes reads (the
  same `expressionMatrix` as Plots), as it stores them: counts on Xenium
  and Atera, not log1p. A cell the matrix lists with nothing stored is 0; a
  cell it does not list has no value and never matches.
- **D3. Plots' budget.** A gene is read once for the dataset and matrix;
  genes needed together are read in one call, so a CSR table is scanned
  once for them. A read over 32 MiB waits for `Read` under the conditions,
  which allows reads up to that size for the dataset; one over 256 MiB is
  refused, as in Plots.
- **D4. A gene condition starts at `At least` 1**, the cells expressing the
  gene; the range is unknown until the gene is read.
- **D5. Values are joined to cells in the query worker.** The matrix's cell
  IDs are sent once per dataset and joined to the overview's rows there
  (with the Python console's join), and each gene goes as its stored values
  by matrix row. Nothing walks a million IDs on the main thread.
- **D6. Gene vs gene plots every cell.** `Plot` › `Gene vs gene`
  (`plot=scatter`) plots `X gene` against `Y gene`, the first two selected
  genes unless chosen, and reads only those two. Every cell of the matrix is
  a point, coloured by its first class in `Group by`; cells in no shown class
  are grey, and without a class set every cell is. The selection is not
  coloured, as it overlaps the classes, and `Group by` › `Datasets` is not
  offered. `Scale` applies to the axes.
- **D7. Points are binned.** The plot is a 140 × 140 grid of 2 px bins, each
  in the mean colour of its cells' first classes and more opaque with more
  cells (opacity 0.3 to 1 on log1p of the count), so a million cells draw at
  once and no class hides another by drawing order. With few bins filled
  (counts on a lattice of whole numbers) bins are drawn 4 or 6 px across,
  and under 100,000 cells 3 px.
- **D8. The gate is a box on stored values.** Dragging a box on the plot
  sets it; a side dragged to the plot's edge stays open; a click clears it.
  Its bounds are in the stored values whatever the scale, three significant
  digits from a drag, and can be typed in fields under the plot, an empty
  field leaving its side open. Bounds are included, as in Cell Query, so a
  gate and its conditions select the same cells.
- **D9. Both feed Save As Class.** The gate's `Save As Class` adds its cells
  as a class of the Queries set ("Gate 1", numbered with the query classes),
  as Cell Query's does; the plot keeps its `Group by`. `Add To Query` puts
  the gate in Cell Query as conditions on the two genes, in place of any on
  those genes, and brings the window to the front.
- **D10. Not in the link:** the X and Y genes and the gate, as `Group by`
  and the other plots' controls are not; `plot=scatter` is, and the gate's
  conditions are once added to Cell Query.
- **D11. Numbers.** `Show numbers` and `Export CSV` give each class and the
  cells in none: cells, each gene's mean on the scale and, with a gate, the
  cells inside it, with the gate's bounds in the CSV.

## Tasks

- [x] **A. Gene columns.** (M) The `gene` column source and `gene:` IDs,
      the Genes group and its note, the default condition (D1, D4); the
      store's `setMatrixRows` and `setGeneColumn` with ranges, the worker
      messages and the session's replay after a failure (D5);
      `GeneColumnLoads` in `CellColumnReader` (D3); the window's `Read`, the
      waiting note and the status. The join moved to `src/data/geneRowJoin.ts`
      so the worker does not load the Plots panel's model.
- [x] **B. Gene vs gene.** (M) `plotScatter` (bins, colours, class sums,
      gate counts and rows) in the plot store, worker and session; the
      workflow's `scatter`, `gate`, `gateCellIds` and `reread`;
      `useScatterPlot`; the model, SVG with the bins as an image, table and
      CSV (D6, D7, D11).
- [x] **C. The gate.** (M) `ScatterFigure`'s drag, the bound fields
      (`NumberField`'s `emptyValue`), `Save As Class` and `Add To Query`, the
      shell bringing Cell Query forward when it opens from elsewhere (D8, D9).
- [x] **D. Validation.** Below.
- [x] **E. Docs and tests.** UI reference, user guide, architecture, this
      file, the plan's row; unit tests for the store, session, reads, model,
      bins, gates and hooks; the E2E smoke test "gates cells on gene
      expression in Cell Query and Plots" with axe.

## Validation

**Against NumPy (2026-12-02).** The Xenium demo (1,414,155 cells), SNAP25
at least 2 and AQP4 at least 1 (neurons and astrocytes, so the cells that
pass both are few):

| Count                    | Cell Query | Plots gate | NumPy on the matrix |
| ------------------------ | ---------- | ---------- | ------------------- |
| SNAP25 ≥ 2               | —          | 48,917     | 48,917              |
| SNAP25 ≥ 2 and AQP4 ≥ 1  | 2,131      | 2,131      | 2,131               |
| SNAP25 range, AQP4 range | 0–11, 0–15 | —          | max 11, max 15      |

The NumPy count reads `cell_feature_matrix.zarr.zip` with Python's
`zipfile` over HTTP range requests and decodes the feature-major
`cell_features/{indptr,indices,data}` chunks with numcodecs, so it shares
none of the app's readers.

On pbmc3k (2,638 cells, a scaled matrix), a gate dragged over NKG7 and GNLY
held 186 cells, and `Add To Query` gave "186 of 2,638 cells match".

**Timings (2026-12-02, dev build, browser pane, from Sanger, while the
dataset was still loading).**

| Step on the Xenium demo                        | Time   |
| ---------------------------------------------- | ------ |
| Cell Query: read SNAP25 and AQP4 (one read)    | 2.3 s  |
| Cell Query: matrix IDs joined and genes placed | 2.3 s  |
| Cell Query: match both conditions              | 0.67 s |
| Plots: read SNAP25 and AQP4 (2.1 MiB)          | 0.24 s |
| Plots: bin 1,414,155 cells                     | 0.12 s |

The join of the matrix's 1.4 million IDs dominates the first gene in Cell
Query; it runs in the query worker, once per dataset.

## Changed From The Review While Building

- **The gate is on stored values.** The scatter's axes follow `Scale`, but
  the gate's bounds, fields and conditions are in the stored values, so a
  gate saved from Plots and the same gate in Cell Query select the same
  cells.
- **Add To Query.** Not in the review: the gate becomes Cell Query
  conditions, so it can be combined with a class or a distance, exported,
  and kept in the link.
- **Plots reads two genes, not the selection.** Gene vs gene reads only X
  and Y, so a long gene list costs nothing more.

## Known Gaps

- [ ] **One dataset at a time.** Neither the conditions nor the scatter spans a
      collection's sections; the review's "compare the gate across sections"
      needs the collection's statistics path (Group by › Datasets).
- [ ] **A CSR table costs a scan per read.** Genes asked together share one, but
      a gene added later reads the matrix again; the budget prompt stays.
- [x] **No log1p conditions.** Conditions were on stored values; a log1p
      bound had to be converted by hand (`expm1`). Since 2026-12-11 a gene
      condition's `Values` takes its bounds as stored values or as log1p of
      them, which compares log1p of each cell's value, and the link adds
      `|log1p`. DECISION (Claude, 2026-12-11): changing `Values` keeps the
      numbers typed and says under the bounds what they are as stored values,
      as converting them would show long decimals or, rounded, move a bound
      past a cell's value.
- [ ] **The scatter is not zoomable**, and its bins are 2 px; a gate drawn on
      a dense corner is easier to type.
- [ ] **The join's 2 s** on the Xenium demo is paid once per dataset in the
      worker; the Python console's `cells.gene` joins again on the main thread.

## Later

- Gates across a collection's sections, from Group by › Datasets.
- Polygon gates on the scatter.
- Zoom and pan on the scatter, with the bins drawn again for the view.
- Colouring the scatter by a third gene or a metadata track.
- Sharing the join between Cell Query and the Python console.
