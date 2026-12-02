# Tiles Decoded Once, Windowed On The GPU (2026-12-02)

Part of the [optimization pass](../optimization-pass.md).

Not one of the O tasks: B1 of the 2026-12-02 feature and optimization
review. A channel's tile cache was keyed by its window, colour and alpha mode
(`channelCacheKey`), and the decode workers baked the window and colour into
each tile's bitmap, so every edit of a window or colour made a new cache and
decoded the tiles in view again (a 1024 px JPEG 2000 tile is 91–112 ms of
worker time), while the channel was left out of the view until they came.
Each style kept a cache of its own.

- **Tiles as decoded.** The TIFF and Zarr decode workers return a
  `TileRaster` (`src/data/tileRaster.ts`): one channel's samples as stored
  (8- or 16-bit; other types as 32-bit floats) with the tile's 2nd–98th
  percentile, or an RGB tile as a bitmap. `TileCache` keeps them, one cache
  for each channel and plane; a channel with no window is drawn in the first
  decoded tile's (`autoWindow`), and tiles no longer wait for that one to
  decode. Released tiles tell what was made from them.
- **On the GPU.** `GpuTileCompositor` (`src/rendering/gpuTileCompositor.ts`)
  draws for every image canvas from one WebGL2 context on an
  `OffscreenCanvas`, and copies the result onto the canvas's 2D context: a
  page can show more image canvases (Cell Query pictures, collection panels)
  than a browser allows contexts, and what reads those canvases stays as it
  was. Samples are uploaded once; a window pass renders v and v² into an
  `RG8` texture when the window changes; tiles are then drawn with their
  colour and opacity and added. A new colour, opacity or alpha mode only
  draws again.
- **Same pixels.** The 2D canvas drew unpremultiplied tiles, (colour × v, v)
  or (colour × v, 1), with `lighter`: that adds colour × v² with alpha v, and
  filters v². The shader draws the same, tiles not turned keep their edges on
  whole CSS pixels, and a tile shrunk more than 2× is filtered bilinearly on
  the nearest mipmap level, which is what Chrome's `imageSmoothingQuality
'high'` turned out to do (trilinear was visibly softer). A turned image's
  tiles are drawn without anti-aliased edges, so they meet without seams and
  its outer edge is not smoothed.
- **Fallback.** Without WebGL2 on an `OffscreenCanvas`, or while the context
  is lost, the 2D canvas draws as before, each tile windowed into a canvas
  on the main thread (`tileRasterImage`) and kept for its style.
- **Everywhere.** The main view, minimap, compare panels, slide images, Cell
  Query pictures, screenshots and the 3D stack's textures all draw through
  `addMorphologyTileChannels`.

Measured with production builds of main (`9911d456`) and this branch in
headless Chromium on the M3 GPU (Metal) at 1728 × 1000 and DPR 1, each image
loaded with four channels on and left until 3–4 s passed with no decode or
draw. Each run edits the first channel (DAPI): its maximum to 80, 60 and 90 %
of its value, then its colour. Decodes are tile decode requests posted to the
workers (auto-contrast samples left out); the time runs from the edit to the
last `drawImage` onto an image canvas (main view and minimap) before 2 s with
neither.

| Image, view                                    | Build | Decodes an edit | Edit to last draw (ms) | `drawImage` calls an edit |
| ---------------------------------------------- | ----- | --------------- | ---------------------- | ------------------------- |
| Xenium demo, focus channels, zoom 0.5          | Main  | 7               | 475–498                | 487                       |
|                                                | This  | 0               | 7–17                   | 2                         |
| Xenium demo, zoom 1.5                          | Main  | 7               | 632–654                | 177                       |
|                                                | This  | 0               | 6–18                   | 2                         |
| Xenium demo, zoom 3                            | Main  | 5               | 409–419                | 230                       |
|                                                | This  | 0               | 6–14                   | 2                         |
| 19-plex tonsil QPTIFF, whole slide (zoom −4.5) | Main  | 36              | 210–231                | 19,962                    |
|                                                | This  | 0               | 9–15                   | 2                         |
| 19-plex tonsil QPTIFF, zoom −2                 | Main  | 27              | 195–206                | 12,501                    |
|                                                | This  | 0               | 8–15                   | 2                         |

The Xenium views are centred on (1303, 1920) µm and the QPTIFF's on the
slide's middle. The branch's time is the main thread's; the GPU's work
follows in the next frame. On the Xenium demo the decodes saved are about
0.5–0.8 s of worker time an edit.

Panning is no slower. The main-thread time of each image redraw during a
240 px drag there and back (60 moves), four channels on, is 0.1 ms at the
median and 0.2–0.5 ms at the 90th percentile on both builds, on the Xenium
demo (zoom 1.5) and the QPTIFF (zoom −2). The branch's slowest redraw of a
drag was 5–20 ms, against 0.6–1.8 ms on main, in one or two redraws out of
60–350, with no time in WebGL calls. Checking that the window pass's
framebuffer was complete for each new tile had made 7–103 ms redraws while
the GPU was busy (the answer is a round trip to the GPU process); it is now
checked once, when the compositor starts.

Pixels, from the main view's canvas (920 × 752) of each build at the same
view: on the Xenium demo at zoom 1.5 the mean difference is 0.1–0.2 of 255 a
channel (99th percentile 2, largest 7), alpha the same; on the QPTIFF's whole
slide, where tiles shrink about 2.8× through mipmaps, 0.1–0.3 (99th
percentile 2–5, largest 64 at a few pixels), and the branch about 1 %
brighter on average (alpha 31.0 against 30.7), as WebGL's mipmaps round
where Chrome's 2D canvas's appear to truncate. Two runs of main differ by
0.06–0.09.

Memory: a tile's samples (2 bytes a pixel for 16-bit) where each style kept
an RGBA bitmap (4 bytes a pixel), and, for tiles drawn, a texture of the
samples and one of v and v² (2 bytes a pixel, and a third more with
mipmaps), up to 512 MiB of textures for tiles not drawn lately (`Image tile
textures` in the memory table).

Tests: `src/tiff/tileCache.test.ts` (rasters as decoded, no style passed to
the decoder, decodes not waiting for a window, the first tile's window,
rasters released), `src/components/MorphologyCanvas.test.tsx` (a new colour,
window or alpha mode drawn from the one cache with no read),
`src/rendering/gpuTileCompositor.test.ts` (tile placement and snapping,
bands), `src/rendering/tileRasterImage.test.ts` (the fallback's windowing and
its kept images), the worker and loader tests, and the e2e test `draws
contrast edits from tiles decoded once, with one set of workers`, which
counts decode requests across ten edits (26 against 6 on main, none on this
branch) in Chromium, Firefox and WebKit.
