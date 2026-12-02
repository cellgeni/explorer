# Outlines Simplified For The Zoom (2026-11-29)

Part of the [optimization pass](../optimization-pass.md).

Not one of the O tasks: asked for after a measurement showed that drawing,
not reading, is what grows with the outlines in view
([decision 4.9](../../decisions.md#49-cell-boundaries), which this revisits).
On the demo, the rows of `cell_boundaries.parquet` a view needs lie in its
large row groups, so a view of 5,000 cells reads about 19 MB of the file's
cell ID and vertex columns and one of 100,000 about 28 MB; each frame of a
pan, though, draws every vertex of every outline loaded.

- **Simplified rings.** `simplifyClosedRings` (`src/rendering/outlineDetail.ts`)
  runs Douglas–Peucker on each closed ring: its first vertex and the one
  farthest from it, then each vertex farther than the tolerance from the line
  between its kept neighbours, and a third corner when only two are left. The
  tolerance is half a CSS pixel at the closest zoom of the view's half level
  (`outlineDetailTolerance`), so the drawn outline is never more than half a
  pixel from the one read. Demo outlines have 25 vertices, the first repeated
  at the end; at the 50,000-cell view (1.7 µm a pixel) they keep about 6.
- **In a worker.** `outlineDetail.worker.ts`, one per page
  (`createOutlineDetailSession`), keeps each set's rings, copied in once, and
  answers a level with the simplified rings and the fills' triangles,
  transferred. `useOutlineDetail` (`src/components/useOutlineDetail.ts`)
  asks for one level at a time, the last one wanted, keeps four levels a set,
  and shows the outlines drawn before until the worker answers. Sets under
  250,000 vertices (about 10,000 demo cells) draw as read, in the frame they
  arrive in. Simplified rings keep the set's outline list and ID set, so the
  colours, the styles keyed by ID, the points hidden under outlines and picks
  are those of the set, and a new level recomputes none of them.
- **Nuclei** are drawn from packed rings, as cells are: a pickable fill
  layer (`nucleus-segmentation-polygons`, picked by index) and an outline
  layer (`nucleus-segmentation-paths`), where deck.gl's `PolygonLayer`
  triangulated them from objects.
- **Elsewhere.** Compare panels simplify at their own zoom; a screenshot
  simplifies on the main thread for its scale (`outlineGeometryForPixels`).
  `Simplify outlines` (Dataset info › Advanced and Settings,
  `simplifyOutlines=0`) draws every vertex.
- **Limit.** `Boundary limit` goes up to 250,000 (from 100,000), and its
  default is 100,000 on desktop-class devices (from 50,000). Compact devices
  keep 2,500: sets that small are under the 250,000 vertices from which
  outlines are simplified, so nothing here changes what they draw.

Measured on the demo with production builds of main (`973ca3b`, its limit
cap raised to 300,000 so it could load 250,000) and this branch,
alternating, two runs each, in headless Chromium on the M3 GPU (Metal) at
1440 × 900 and DPR 2, with `morphology=0`. Each run opens one centre
(6000, 9500 µm) at the zoom that puts 50,000, 100,000 or 245,000 cells in the
1080 × 852 px view, with `Boundary limit` at that number, so the request is
the view's own box (plus the query's margins). Ready is the app's Log line.
Frames are timed in `requestAnimationFrame` with a 1-pixel `readPixels`
after each, so a frame includes its GPU work: a 240 px drag there and back
(60 moves), then four wheel steps in and four out. The longest task is the
longest main-thread task from the outlines being ready to them being drawn.

| Outlines in view | Build | Pan, ms a frame (p50) | Zoom, ms a frame (p50, max) | Longest task, cells / nuclei (ms) | Page heap (GB) |
| ---------------- | ----- | --------------------- | --------------------------- | --------------------------------- | -------------- |
| 50,000           | Main  | 39–40                 | 27–34, 39–100               | 369–547                           | 0.8            |
|                  | This  | 16–17                 | 23–24, 34–36                | 217–391                           | 0.8            |
| 50,000 + nuclei  | Main  | 75–78                 | 45–48, 444–454              | 467–470 / 348–386                 | 1.5–1.6        |
|                  | This  | 23–24                 | 32–33, 38–42                | 240–257 / 83–126                  | 1.0            |
| 100,000          | Main  | 77–82                 | 45–47, 77–83                | 603–725                           | 1.2            |
|                  | This  | 24–25                 | 20–23, 44–46                | 261–323                           | 0.9            |
| 100,000 + nuclei | Main  | (see below)           | (see below)                 | 643–702 / 666–709                 | 2.5            |
|                  | This  | 39–40                 | 53, 67–71                   | 237–313 / 185–210                 | 1.3–1.5        |
| 250,000          | Main  | 180–185               | 113–118, 184–192            | 835–1,062                         | 2.5            |
|                  | This  | 52–54                 | 34–38, 99–108               | 291–405                           | 1.8            |
| 250,000 + nuclei | Main  | 369–370               | 243–245, 382–431            | 996–1,183 / 1,938–2,463           | 5.2            |
|                  | This  | 102                   | 53–58, 120–131              | 311–316 / 466–473                 | 2.7            |

- **Loaded.** Both builds load the same outlines (59,615, 111,833 and
  261,601 cells; as many nuclei) in the same time: the cells' Log lines say
  12.8–19.1 s and the nuclei's 19.6–32.1 s, network and DuckDB alike. From
  ready to drawn, the branch takes about as long for cells (its worker's
  time replaces earcut on the main thread) and less for nuclei (941–962 ms
  against 2,334–2,740 at 250,000).
- **`Simplify outlines` off** (one run each, nuclei on): 72 ms a pan frame
  at 50,000 and 338 at 250,000, near main's 75–78 and 369–370, so the frames
  saved are the simplification's. The packed nuclei alone already cut the
  longest task at 250,000 to 855 ms and the heap to 4.1 GB.
- **Defaults.** At 100,000 the branch pans faster than main does at its
  50,000 default, with or without nuclei. At 250,000 it still takes 52 ms a
  frame, 102 with nuclei, so 250,000 is the ceiling a user can choose, not
  the default.
- **Main at 100,000 + nuclei** dropped its outlines when a drag started:
  after the first frame of the drag only the cell points drew (1,414,155 ×
  4 vertices a frame), and the outlines stayed gone until the next outline
  request. Those runs' pan and zoom frames time the points alone, so they
  are left out above. The view holds 99,989 cells, 11 under the limit, and
  a frame that slow let the view be reported mid-drag, over the limit,
  which cleared both outline sets (`Boundaries deferred` in the Log); the
  faster builds were reported only once the drag was back under it. A pan
  over the limit now keeps the outlines read
  ([Phase 17](../17-xenium-nucleus-boundaries.md#closed-open-items),
  2026-11-29).
- **What is left.** A CPU profile of the branch at 250,000 cells, from the
  request to the outlines drawn: turning DuckDB's rows into outline objects
  (`parseBoundaryRingRow`, before the Log's ready line) 434 ms; the first
  outlines building the overview's lazy cell ID map (O5) 253 ms; garbage
  collection 264–285 ms; `boundaryElementsToLayerData` 63 ms and packing the
  rings 71–73 ms. Handing the rings to the worker took 82 ms structured-cloned
  and 41 ms as a transferred copy, which the session now sends. The per-vertex
  outline objects also hold most of the heap; this change leaves them as they
  were.

Tests: `src/rendering/outlineDetail.test.ts` (tolerance per level, every
vertex within the tolerance, a triangle kept, triangles per ring),
`src/rendering/outlineDetailSession.test.ts` (a set sent once, release,
fallback on a failed worker or none), `src/components/useOutlineDetail.test.tsx`
(small and disabled sets as read, the previous outlines kept, one request in
flight, levels reused, release), and the layer, viewer, link and form tests
for nuclei, the switch and the cap.
