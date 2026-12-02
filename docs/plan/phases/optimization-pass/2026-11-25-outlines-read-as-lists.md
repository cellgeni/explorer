# Outlines Read As Lists (2026-11-25)

Part of the [optimization pass](../optimization-pass.md).

Task O22, [#436](https://github.com/cellgeni/explorer/pull/436). The cell and
nucleus outline queries returned a row per vertex, about a million for a
view of 40,000 cells, and each row became an object on the main thread
through Arrow's row proxies (`result.toArray()`), then was parsed
(`parseBoundaryRow`) and gathered by cell. At S4's outline step, a CPU
profile put about 1 s in Arrow's per-row accessors and 0.23 s in
`parseBoundaryRow`, in one 1.6 s stretch. DuckDB now gathers each outline's
vertices into lists in its worker, and the main thread reads one row per
outline (`parseBoundaryRingRow`), taking each list's typed array from its
Arrow vector
([Viewport Cell Boundaries](../../../modalities/xenium.md#viewport-cell-boundaries)).
How the lists are gathered changed again in
[Xenium Outline Queries In Less Memory](2026-11-26-xenium-outline-queries-in-less-memory.md).

Measured on the synthetic 1.4M-cell folder (O2), served locally, with
unminified production builds of main (`3b7e942`) and the branch,
alternating, three runs each, with GPU drawing and the profiler from O1, a
7 s profile per zoom step:

| Step                   | Main: busy / longest         | Branch: busy / longest     | Page memory                  |
| ---------------------- | ---------------------------- | -------------------------- | ---------------------------- |
| 3: outlines first show | 2,452–2,736 / 1,947–2,501 ms | 1,127–1,434 / 848–1,086 ms | 1,756–1,789 → 1,552–1,638 MB |
| 4: next zoom           | 1,146–1,186 / 882–902 ms     | 730–872 / 410–484 ms       | 1,977–2,005 → 1,735–1,818 MB |

- **Same results.** Run through DuckDB-WASM in Node on the folder's outline
  files for a 700 µm box, the old and new queries gave the same 7,235
  outlines and 180,875 vertices in the same order. Screenshots of both
  builds at the two zooms where outlines show were byte-identical.
  Requests were the same: 56 and 3.
- **The first test to run DuckDB itself**,
  `src/datasets/xeniumBoundaryQueries.test.ts`, checks the grouping,
  vertex order and nucleus numbering against the real SQL.
- **What remained** of step 3's stretch was mostly deck.gl cutting the new
  outlines into triangles and building their geometry (O4).

Lead: reading each row's lists still takes about 200 ms at the outline
step, in Arrow's per-row `get`; reading the list columns whole would avoid
it.
