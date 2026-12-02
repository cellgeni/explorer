# Outlines Coloured By ID (2026-11-25)

Part of the [optimization pass](../optimization-pass.md).

Task O4, [#439](https://github.com/cellgeni/explorer/pull/439). Every
expression batch rebuilt the outlines from scratch:

- App restyled every outline, so ViewerCore got a new outline array for each
  batch, and rebuilt its geometry, packing the rings once for the paths and
  once for the fills. Turning the fill on or off rebuilt them too.
- deck.gl cut the fills into triangles twice, for the fill layer and for the
  hover hit-area layer, which also normalised every ring first.
- Every pan stop restyled the outlines 160 ms later, since ViewerCore
  coloured them only from the expression inside the last settled view.

Now each outline set has one set of rings and one set of triangles, shared
by the paths, the fills and the hit areas. The triangles are computed once
(`earcut` from `@math.gl/polygon`, which deck.gl already installs) and given
to deck.gl as `attributes.indices` with `_normalize: false`. The hit area
is a packed `SolidPolygonLayer` that maps a pick back to its outline by
index. Colours are looked up by outline ID in the expression index
ViewerCore already builds (`createCellBoundaryLayerStyle`), so their cost
depends on the number of outlines, and App passes the outlines as read.

Measured on the synthetic 1.4M-cell folder, unminified production builds
of main with O22 and O5's first part (`3b7e942` + #436 + #437) and the
branch, alternating, three runs each, with GPU drawing. The slide is
coloured by `M03a`, zoomed until outlines show, then `M05a` is added and
the view zoomed once more, each step profiled for 7 s:

| Step                          | Base: busy / longest         | Branch: busy / longest     | Page memory                  |
| ----------------------------- | ---------------------------- | -------------------------- | ---------------------------- |
| 3: outlines first show        | 1,564–2,002 / 1,040–1,264 ms | 1,323–1,569 / 868–1,005 ms | 1,609–1,648 → 1,268–1,283 MB |
| 4: a second gene, outlines on | 1,026–1,187 / 410–527 ms     | 479–537 / 112–260 ms       | 2,091–2,093 → 1,441–1,457 MB |
| 5: next zoom                  | 1,404–2,112 / 815–1,504 ms   | 719–812 / 174–226 ms       | 2,079–2,130 → 1,735–1,752 MB |

- **Same results.** Screenshots with the image off were byte-identical,
  except 22 minimap pixels that flip between two states from run to run in
  both builds. The same 12-point pointer path gave the same tooltips. A
  property test (`cellBoundaryStyle.property.test.ts`, 500 cases) checks
  the colour buffers against the old two passes.
- **Changed behaviour:** outlines outside the last settled view take their
  expression colour at once, rather than 160 ms after the view settles over
  them.
