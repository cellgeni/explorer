# OME-Zarr

Part of [Image sources](../image.md).

`openOmeZarrImage` (`src/zarr/omeZarrLoader.ts`):

- Opens Zarr v2 or v3 with `zarrita`, using consolidated metadata when present
  (`src/zarr/zarrStores.ts`). Metadata-key `403`s are treated as missing. An
  Icechunk repository is read with `icechunk-js`, its snapshot serving as the
  consolidated metadata (see
  [AnnData in Icechunk](../h5ad.md#anndata-in-icechunk)). A zipped store
  (`.zip`) is read from the zip's directory by byte range
  (`src/zarr/zarrZipStore.ts`); its root may sit in a folder inside the zip,
  and macOS `__MACOSX/` entries are ignored. Deflated entries are fetched and
  inflated whole, so each chunk costs its compressed size.
- Reads `multiscales[0]` from `attrs.ome` (OME-Zarr 0.5) or `attrs`. Each
  `datasets[].path` is a level.
- Axes come from `axes`, else array dimension names, else by position. A 5D
  array (OME-Zarr 0.1 and 0.2) is `t, c, z, y, x`; other ranks end
  `…, c, y, x`. `x` and `y` are required. `z` starts at `omero.rdefs.defaultZ`,
  else the middle plane, and other planes open as `#z=N` loaders. The time
  axis is the first named `t` or typed `time`; `t` starts at `#t=N`, else
  `defaultT`, else 0, and `Time point` shows another. Other planes and time
  points are made from the opened loaders without requests (`atPlane`); a
  loader keeps the last 16 it made, so a plane asked for again gets the same
  loader and its tile reads carry on.
- The canvas keeps the plane it shows until the visible tiles of a new z
  plane or time point have loaded, then draws it whole; a slider step draws
  tile by tile after 2 s. `Play time points` reads the next 1, 2 or 3 time
  points (by performance budget) one tile at a time per channel, and keeps
  played ones for replay up to 4 × the tile cache limit in 256-pixel tiles.
- µm/px is the product of multiscale and dataset `scale` values for x, and
  for y when the pixels are not square (`units.yMicrometersPerPixel`, used for
  the image's extent and fit). Units are converted from any length the
  specification names, from angstrom to kilometre, inch and foot
  (`src/data/lengthUnits.ts`, shared with OME-TIFF). Unknown units count as
  µm; a missing scale gives level 0 1 µm/px. A later level without a `scale`
  (OME-Zarr 0.1 to 0.3) takes level 0's pixel size scaled by its shape, so a
  level half as wide has pixels twice as wide. `translation` is ignored except
  for SpatialData placement.
- Tile size is the x/y chunk shape (default 256). Chunks larger than 512 pixels
  are served as several virtual tiles of at most 512 pixels that share one
  decoded chunk. Pixels may be `uint8`, `uint16`, `uint32`, `int8`, `int16`,
  `int32`, `float32` or `float64`; an image of another data type, such as
  numpy's default `int64`, fails to open with its type named.
- `omero.channels` gives names, `RRGGBB` colours, and windows (`start`/`end`,
  else `min`/`max`). Channels after the first open as `#c=N` loaders. An
  image without a `c` axis is one channel, white unless omero gives a colour,
  so a `z, y, x` volume gets the `Z plane` control.
- Three `uint8` channels with no omero data, or labelled/coloured R, G, B, are
  treated as native RGB. They keep their omero labels, except R, G, B and
  channel indices, which become Red, Green and Blue. Other dtypes are always
  fluorescence channels.
- Chunk bytes are fetched on the main thread. Decoding, and cutting a tile's
  samples out of its chunk, run in the Zarr decode worker pool (`src/workers/zarrDecodePool.ts`, up to
  `min(3, hardwareConcurrency − 1)` workers). Each chunk is routed to one
  worker, which keeps it for all of its virtual tiles. If a worker fails, the
  tile is decoded on the main thread with `zarr.get`, through a 256 MiB
  decoded-chunk cache, and so is every later tile: the pool starts no more
  workers until the page is reloaded. Store errors (for example a `403` chunk) are not retried.
  A chunk that fails to decode in a worker stays there with its error until it
  is placed again, so its tiles get that error without the chunk being loaded
  again.
- Range reads (a sharded array's chunks and shard indexes) are sent with
  `cache: 'no-store'`, like TIFF tiles. Chromium's HTTP cache gave a
  truncated body to one of two Range requests for the same bytes at once:
  opening the 3D view while the 2D view was loading the same chunks of the
  SciVis `engine.ome.zarr` failed to decode in 5 of 6 runs (2026-11-18). A
  `200` answer to a Range read is refused as blocked Range requests
  (`createZarrFetchStore`), since zarrita would take the whole shard for the
  bytes it asked for.
- Those range reads are kept in the IndexedDB byte-range cache
  (`zarr-range`) instead, versioned by the `HEAD` zarrita sends for each
  shard's size (`src/zarr/zarrRangeCache.ts`). Whole chunk files are not: on
  a host that sends validators, Chromium's HTTP cache already serves them on
  a second load, and a zipped store's ranges are cached as `zarr-zip`.

## Source Files

- `src/zarr/omeZarrLoader.ts`, `zarrStores.ts`: OME-Zarr loading
