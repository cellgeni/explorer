# Million-Cell Embeddings (2026-11-24)

Part of the [optimization pass](../optimization-pass.md).

Large H5AD and AnnData Zarr embeddings pan and zoom quickly since
[#403](https://github.com/cellgeni/explorer/pull/403). The main thread was
idle during pans; the GPU was not. AnnData has no render cap, so each frame
drew every point, and at the full view of the 1,025,329-cell GBM atlas
every point sat at the 5 px cap. Cells now sample down to the budget's cap
while the view moves and draw in full 200 ms after it stops. Above 20,000
points the full-view size cap shrinks by √(20,000 ÷ count), and doubles per
zoom level up to the usual cap, so close views do not change. GPU time per
draw at the full view (M3, Metal, 2× pixel ratio, 1400 × 900, timed with a
1-pixel `readPixels` before and after each draw):

| Build            | Panning | 200 ms after stopping | Redraw at rest |
| ---------------- | ------- | --------------------- | -------------- |
| Before           | ~170 ms | —                     | 170–210 ms     |
| Sampling alone   | 46 ms   | 173 ms                | 212 ms         |
| Point size alone | 48 ms   | —                     | 59 ms          |
| Both (#403)      | 18 ms   | 43 ms                 | 46 ms          |
