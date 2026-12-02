# Overview Cells In Fewer Passes (2026-11-26)

Part of the [optimization pass](../optimization-pass.md).

Task O5, second part, [#468](https://github.com/cellgeni/explorer/pull/468).
After the ID maps
([Cell ID Maps Built On First Use](2026-11-25-cell-id-maps-built-on-first-use.md)),
a CPU profile of the 1.4M-cell Xenium load (S2) put its longest main-thread
stretch at 0.67–0.80 s, on a machine running other work. Most of it was the
overview's cells built as objects twice, once from the worker's columns
(`cellsOverviewFromColumns`, 46–67 ms) and once for the layers
(`overviewCellsToLayerData`, 170–186 ms), and 192–207 ms of garbage
collection.

- **The layer objects** (`src/rendering/cellPointRenderer.ts`). Each of a
  cell's optional fields was spread into its literal as
  `...(x === undefined ? {} : { x })`, which made up to six objects a cell.
  They are now assigned when the cell has them, so no key is set to
  `undefined`, as before. The fill
  colour, which depends only on the cell's share of the largest transcript
  count, is one of 91 shared arrays rather than an array per cell. They are
  not frozen: a frozen array is another kind of array to V8, and with both
  kinds `packCellPointColors` took 52–67 ms against 12–34 ms.
- **One extent.** The viewer (`overviewCellsExtentBbox`) and the layer data
  (`overviewCellsToBbox`) each worked out the cells' extent, 12–29 ms a
  pass. `overviewCellsExtentBbox` keeps its result per cell array, and
  `overviewCellsToBbox` reads it.

Measured with unminified production builds of main (`9bd96a0`) and the
branch, alternating, three runs each, with GPU drawing. S2 is the synthetic
1.4M-cell folder served locally, outlines off, then coloured by `M03a`; S9
is the demo, coloured by `SNAP25`:

| Load                     | Main: longest | Branch: longest | Main: cell objects | Branch: cell objects | Main: GC   | Branch: GC |
| ------------------------ | ------------- | --------------- | ------------------ | -------------------- | ---------- | ---------- |
| S2, the synthetic folder | 766–796 ms    | 562–579 ms      | 170–186 ms         | 71–86 ms             | 192–207 ms | 142–148 ms |
| S9, the demo             | 463–735 ms    | 314–541 ms      | 172–193 ms         | 59–71 ms             | 154–174 ms | 108–126 ms |

- **Busy time** in S2's load fell by 145–243 ms, paired run for run. The
  demo's loads vary with the host, which the longest stretches show.
- **The first colouring by a gene** is unchanged: its longest stretch was
  314–345 ms on main and 307–357 ms on the branch in S2, and both builds
  gave the same expression line ("50,291 positive cells across 1,400,000
  slide cells"; on the demo, 231,404 across 1,414,155).
- **The first 30 s on the demo.** Profiled from the load until 28 s after
  the gene search is ready, two runs each, the longest stretch was 640–725
  ms on main and 569–597 ms on the branch, the first overview draw. The
  open item's stalls of up to 4 s are gone.
- **Left as they are:** the ranks (`cellPointRanks`, 26–28 ms) and colours
  (`packCellPointColors`, 12–34 ms, then `cellPointLayerColors`, 11–16 ms)
  take a pass each, too little to merge. Packing the points from the
  worker's columns, rather than building objects at all, would remove both
  object passes, but the overview's cell objects are read in 36 files.

Tests: `src/rendering/deckLayers.test.ts` checks that a cell's datum has
only the fields the cell has and that cells share their fill colour, and
`src/rendering/cellAggregation.test.ts` that an array's extent is worked
out once. Both fail on main.
