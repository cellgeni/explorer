# Cell ID Maps Built On First Use (2026-11-25)

Part of the [optimization pass](../optimization-pass.md).

Task O5, first part, [#437](https://github.com/cellgeni/explorer/pull/437).
A CPU profile of S2's longest stretch, the Xenium load, found three
structures over every cell that the load itself reads none of:

| Structure                                 | Where                                  | Time   |
| ----------------------------------------- | -------------------------------------- | ------ |
| Map of overview cells by ID               | `App.tsx` `overviewCellById`           | 359 ms |
| Map of cell indices by ID                 | `ViewerCore.tsx` `cellIndexById`       | 108 ms |
| Set of placed IDs, with Cell Query closed | `useCellQueryModel.ts` `placedCellIds` | 74 ms  |

Each is first read later: on a hover or click, when outlines arrive, by an
annotation import, an embedding, or a Cell Query column. `lazyIdLookup`
(`src/data/lazyIdLookup.ts`) has `get`, `has` and `size`, builds its `Map`
on first use, and answers as `new Map(items.map(...))` did, the last of a
repeated ID winning. The three places use it.

Measured on the synthetic 1.4M-cell folder with outlines off, unminified
production builds of main (`3b7e942`) and the branch, alternating, three
runs each, with GPU drawing:

| Phase                     | Main: busy / longest         | Branch: busy / longest   |
| ------------------------- | ---------------------------- | ------------------------ |
| Load                      | 1,602–1,709 / 1,096–1,182 ms | 1,200–1,265 / 630–735 ms |
| First colouring by `M03a` | 337–344 / 166–171 ms         | 432–533 / 280–285 ms     |

- **The load's longest stretch** is about 0.45 s shorter, and every load
  gets that.
- **The first colouring by a gene** is about 0.11 s longer, all of it in
  `geneExpressionElementForCell`, which looks up each cell in the batch's
  style index by its ID. V8 hashes a string the first time it is a `Map`
  key and keeps the hash; the load's maps used to do that for every cell
  ID, and the first colour pass now does. Later colourings are unchanged.
  O3 would take the per-cell lookup out of the colour pass.
- **Same results:** both builds gave "Expression overview: 50,291 positive
  cells across 1,400,000 slide cells".

The rest of O5 is under
[Overview Cells In Fewer Passes](2026-11-26-overview-cells-in-fewer-passes.md).
