# Shareable URL

Part of the [UI reference](../ui-reference.md).

`src/data/shareableState.ts` writes the state to the URL hash (debounced
160 ms, with `xv=2`). Numbers are rounded to three decimals. Version 2 links
leave out every value that is at its default (`DEFAULT_SHAREABLE_STATE`), so a
missing parameter means the default. For a dataset with a
[manifest](../dataset-manifest.md#defaults), the manifest's `defaults` take the
place of the app's: a value equal to the manifest's is left out, and one set
back to the app default is written, so the manifest does not bring its value
back. A manifest's `genes` without `colorCellsBy` open in Gene expression, so
that is its colour mode here. `cellBounds` and `nucleusBounds` are always
written, because a load picks their default by platform when a link is silent,
and `boundaryLimit` only when it differs from the device's own limit, so each
reader keeps theirs. Version 1 links, which wrote every value, still open as
before. `Share` in the top bar copies the link for the current state, which
the address shows up to 160 ms later, and says "Link copied" with the parts
of the view the link holds (`shareLinkContents`: view, genes, colouring,
channels, image plane, selection, shapes, Cell Query conditions, open panels
and panels beside), that contrast windows are not in links when an image is
open, and, when the link leaves out GeoJSON shapes that are too large for it,
that too. The message stays until the next click or key press.
Until the dataset a link names has opened, failed or been cancelled, or
another dataset is opening, the address and the copied link stay the link it
was opened with: the load applies its `card`, `roi`, `channels`,
`channelColors`, `z`, `t`, `p` and `shapes` later. After that the link keeps
those until they apply: `channels`, `channelColors`, `z`, `t` and `p` while
the image opens, a bin or outline `card` until it loads in view, `roi` until
ROI queries can run, and `shapes` until the dataset is ready. Another
selection or dataset drops them. A link names the dataset's full address, so
the link to a presigned dataset carries its signature or token: anyone with
the link can read the dataset until the signature expires.

The query string is read on startup too, except under a version 2 hash,
which is the whole link; under any other hash, the hash's values win. Once the
hash is written, the query string keeps only keys a link does not set, such as
`debug=`, so a value the view no longer has, such as a closed compare panel,
does not come back on reload.

Opening another dataset adds a browser history entry; every other change
replaces the current one (15.3-C). The dataset a collection link (`collection=`
without `dataset=`) opens is that link's, so it replaces the link's entry too.
Back returns to the previous dataset, or to the start screen (or the page
before a collection link): when Back or Forward reaches an entry for another
dataset, the page reloads that entry's link, with its view and settings. A
link typed or pasted into the address bar for the open dataset reloads the
page with that link too. A hash with no link values in it, such as an in-page
anchor, reloads nothing: the address the page wrote is put back.

- `s3Endpoint`, `s3Region`, `s3Style`: How the link's [S3
  addresses](../host-your-own-data.md#s3-addresses) (`s3://bucket/key`) are
  read: an S3-compatible endpoint in place of Amazon S3, the bucket's region
  (`us-east-1` when left out), and `virtual` or `path` addressing. Written
  before the addresses, as the first S3 address of the link (the collection's,
  else the dataset's) was opened with them; each left out at its default.
  They apply to S3 addresses only. An address opened with other settings is
  written as the HTTPS address it is read at. An S3 address the settings
  cannot read is kept, and the load says why
- `collection`: The open [dataset collection](../dataset-collections.md)'s URL
- `collectionView`: How the collection bar shows its datasets: `grid` (`Expand collection`)
  or `names` (`Previews` off). Left out for the previews in a row. Written only
  with `collection`
- `collectionOrder`: How the collection bar orders each group's datasets:
  `expression` (`Order by mean expression`, by the mean of the selected genes
  per cell, highest first). Left out for the collection's own order. Written
  only with `collection`
- `collectionContrast`: Whether the collection bar's pictures of images take
  the main view's windows: `main` (`Use the main view's contrast`). Left out
  for each image's own windows. Written only with `collection`
- `collectionPreviewSize`: The width of each preview in the collection grid, in
  CSS px, from its `Size` slider: 100 to 600. Left out at 150. Written only with
  `collection`
- `compare`: A section shown [side by
  side](collection-bar.md#sections-side-by-side) with the open dataset, by its
  URL as in `dataset`; repeatable, in the panels' order. Once the collection is
  read and its dataset open, only the first three other sections in the open
  dataset's `coordinateSystem` stay. Written only with `collection`. Each
  panel's tool and the selection in its card follow as `compareTool=` and
  `compareRoi=`, one each per panel when any panel has one; [Dataset
  collections](../dataset-collections.md#the-address) lists every `compare…`
  parameter
- `sectionView`: `3d` while the collection's serial sections are stacked in 3D
  (the collection bar's `Stack in 3D`; see [3D
  Stack](../dataset-collections.md#3d-stack))
- `sectionCamera`: The stack's camera once it is moved: target x, y and z, zoom,
  rotation about x and orbit. Written only with `sectionView=3d`
- `sectionDepth`: The stack's `Depth`, × the true spacing, once it is changed.
  Written only with `sectionView=3d`
- `sectionRange`: The depths, in µm, of the first and last section the stack
  shows (`First section`, `Last section`) while not all are. Written only with
  `sectionView=3d`
- `dataset`: The loaded dataset's URL (loaded automatically), or the S3
  address it was opened by. Typing in the address box does not change it
  until that dataset loads
- `reader`: The reader the loaded dataset was opened with in place of detection
  (the address field's cog): `xenium`, `atera`, `visium`, `visium-hd`,
  `merscope`, `h5ad`, `spatialdata` or `image`. Written only with `dataset`, and
  left out when the dataset was detected; any other value detects
- `annotationUrl`: The URL of labels imported by URL into the open dataset,
  while they are shown; imported automatically into the link's dataset (with
  `groups`, after the set loads, whose labels it adds to), keeping the link's
  `cellColor`
- `groups`: The dataset's own annotation set that was loaded, such as
  `analysis:0` (loaded automatically, keeping the link's `cellColor`; a
  hand-written link without `xv` or `cellColor` colours cells by it). Until it
  loads, a link for the same dataset keeps the opening link's `groups`; another
  dataset's link leaves it out
- `customImageUrl`, `customImageOpacity`: Custom image layers (repeatable, in
  order). Left out while they are the ones the dataset's
  [manifest](../dataset-manifest.md#custom-image-layers) or [collection
  entry](../dataset-collections.md#custom-image-layers) opens,
  `customImageOpacity` then giving their opacities if changed; `customImageUrl=`
  alone when the user removed those
- `customImageZ`: A z-stack custom image layer's zero-based z plane (repeatable,
  in the order of `customImageUrl`): empty for a layer on the plane its image
  opens on, and left out when every layer is. Without `customImageUrl` it sets
  the planes of the manifest's or collection entry's layers, by position
- `customImageT`: A custom image layer's zero-based time point, as
  `customImageZ` is: empty for a layer at the time point its image opens on
  ([plan 28](../plan/phases/28-time-points.md))
- `segmentation`, `segmentationFormat`, `segmentationUnits`: An image's
  [imported segmentation](../image-only-and-geojson.md#imported-segmentations),
  by URL (a picked file is not written), including an `.npz` or pickled
  dict's `#array=`. `segmentationFormat` (`label-tiff`, `label-zarr`,
  `label-npy`, `geojson`, `wkt`, `parquet`) only when the name does not tell
  it; `segmentationUnits=micrometers` for polygons in micrometres. Opened over
  the link's dataset in place of a manifest's segmentation
- `cells`: The pyramid level the segmentation's
  [cells](../image-only-and-geojson.md#cells-from-a-segmentation) were measured
  at; the link opens the cells view, measuring without asking up to 4 GiB read.
  Written with `segmentation` once cells are measured
- `genes`: Selected genes (comma-separated; `%` and `,` inside a name are
  written `%25` and `%2C`, as for `hiddenClasses`). Empty (`genes=`) when the
  user removed a manifest's default genes
- `matrix`: The AnnData expression matrix gene numbers are read from, when not
  `/X`: `raw` for `/raw/X`, `layers/<name>` for `/layers/<name>`. A link that
  names a matrix the table lacks, or cannot read, says so and reads `/X`.
  Collection previews read it too
- `geneSets`: Saved gene sets in their listed order, `;`-separated: name, score
  and genes joined by `|`, the genes by `,`. `%`, `;`, `|`, `,` in a name or
  gene are written `%25`, `%3B`, `%7C`, `%2C`. Restored with the dataset the
  link names
- `geneSetColors`: [Gene set colours](layer-panel.md#transcripts)
  (`Point color` Gene set) changed from those the sets' places in the list
  give: `name:rrggbb` entries by set name, in the sets' order,
  comma-separated, such as `T cells:ff7f0e`. A name is written as in `geneSets` (`%`, `;`, `|`, `,`
  as `%25`, `%3B`, `%7C`, `%2C`), and the colour follows its last `:`.
  `Other genes` has no name (`:000000`). A colour set back to its default, and
  a deleted set's, are left out. Restored with the dataset the link names, for
  the sets its `geneSets` saves, matching names in any case; an entry naming
  no such set is ignored. Per-gene colours (`Point color` Feature) are not in
  the link
- `view`: Target x, y, z, zoom, for the dataset the link names, when it first
  opens. A dataset opened after it, or the same one loaded again, starts fitted
  to its extent
- `roi`: The selection in the Selection card: `box:minX,minY,maxX,maxY` or
  `lasso:x,y;x,y;…`. Other selections are not in the link
- `tab`: Read from older links, which named a control tab, and mapped: `dataset`
  → info drawer (not in a version 1 link, where every link said `dataset`),
  `layers` → Image, `genes` and `annotations` → Cells, `transcripts` →
  Transcripts, `roi` → `tool=box`, `cell` → the Embedding panel and `card=cell`,
  `magic-lens` → `tool=magic-lens`
- `panel`: Exactly what is open: layer sections (`image`, `cells`,
  `segmentation`, `transcripts`, `annotations`), `info` (the info drawer),
  `embedding` (with `embedding-docked` while it is docked beside the view),
  `plots`, `query` and `python`, comma-separated. Left out while only the
  default section is open, even after others were opened and closed; only what
  the dataset has; `panel=info` is the drawer with every section closed
- `tool`: The active tool: `box`, `lasso`, `measure` or `magic-lens`; left out
  for Pan. Replaces `lens=1`, which version 1 links still use
- `plot`: The Plots panel's plot: `violin`, `heatmap`, `neighbourhood` or
  `scatter` (Gene vs gene); left out for the dot plot
- `groupBy`: The Plots panel's `Group by`, once a set is chosen, for every
  plot: the set's ID, such as `analysis:leiden`, `dataset-set:analysis:4` (a
  set read for the plot alone), `saved-selections` or `collection-datasets`.
  A set the dataset does not offer gives the default
- `nbhd`: The neighbourhood matrix's settings changed from their defaults,
  while it is the plot: `radius:30`, `from:edges`, `shuffles:500` (or
  `shuffles:0`, None (exact)), `value:log2-ratio`, joined by `,`. A word that
  cannot be read leaves its setting at the default
- `query`: Cell Query's conditions, `;`-separated: column, operator and values
  joined by `|`; class IDs joined by `,`, or the bounds. `%`, `;`, `|`, `,` in a
  part are `%25`, `%3B`, `%7C`, `%2C`. Image columns are
  `image:{mean or above}:{level}:[z{plane}:][t{threshold}:][r{radius}:]{channel}`,
  such as `image:above:2:t2188:Channel:0|at-least|40`, and are measured as the
  link opens. Distance columns are `near:{set}:{class},{class}`, or
  `nearEdges:` between edges, with `%`, `:` and `,` in the set and classes
  written `%25`, `%3A`, `%2C`. A gene
  condition whose `Values` is log1p adds `|log1p`, such as
  `gene:EPCAM|at-least|0.5|log1p`
- `card`: `cell:<id>`, `bin:<id>` (Visium HD) or `boundary:<id>` (an outline
  without a cell): the selection, made again once it is loaded in the link's
  view
- `hidden`: Hidden layers: `image`, `cells`, `annotations`
- `hiddenClasses`: Hidden annotation classes: comma-separated class IDs such as
  `analysis:leiden:3`; `%` and `,` inside an ID are written `%25` and `%2C`.
  Applied once the set loads. A set with more classes hidden than shown is
  written by its shown classes in `shownClasses` instead
- `shownClasses`: For a set with more classes hidden than shown, such as after
  "only this class": the shown class IDs, written as `hiddenClasses` is; the
  set's other classes are hidden once it loads
- `hiddenSets`: Hidden annotation sets, as the set's eye hides them:
  comma-separated set IDs such as `analysis:leiden`, written as in
  `hiddenClasses`. Applied once the set loads
- `classColors`: Annotation class colours changed from those the set's classes
  open with (the dataset's own, else the palette): `id:rrggbb` entries by class
  ID, comma-separated and written as `hiddenClasses` is, such as
  `analysis:leiden:3:ff7f0e`. A colour set back is left out. Applied once the
  set loads. Only the dataset's classes, not ROI, query or imported ones
- `shapes`: The GeoJSON shapes, drawn or imported: compact JSON of what
  `Export GeoJSON` keeps, deflated and written as base64url, in micrometres.
  Written last, and left out above 16,384 characters, with a notice. Restored
  once the dataset is ready; a bad value is ignored with a message. See [Shapes
  in the share link](../image-only-and-geojson.md#shapes-in-the-share-link)
- `scale`, `score`, `detail`, `cellColor`: Gene scale, signature score,
  expression detail, cell colour mode. A version 1 link with `genes` opens in
  Gene expression whatever `cellColor` says, as such links looked before that
  mode existed
- `geneRange`: The Gene scale's range when set: `min,max`, an end left empty for
  Auto, such as `,10`. The max may be a percentile of each dataset's scores
  above 0, such as `,p95`, which follows the data like Auto at that percentile.
  `,` is Auto, written only to undo a dataset manifest's `geneRange`
- `cellTrack`: Selected `Metadata` track id; written only when
  `cellColor=metadata`
- `coord`, `measureUnit`: `um` or `px`
- `morphology`, `cellBounds`, `nucleusBounds`, `hoverTips`: Booleans
- `legend`, `minimap`, `navButtons`, `scaleBar`, `axes`:
  [Settings](top-bar.md#settings) overlay toggles: `1` shows, `0` hides
- `boundaryLimit`: Boundary limit; left out at the device's own limit (2,500
  compact, 100,000 otherwise)
- `simplifyOutlines`: `0` draws every vertex of large outline sets
  (`Simplify outlines` off); left out while on
- `imgOpacity`, `cellFill`, `cellBoundary`: Opacities (0–1)
- `cellSize`: Cell point size multiplier; snapped to the nearest slider step
- `channels`: Enabled image channel IDs, comma-separated and written as `genes`
  is
- `channelColors`: Image channel colours changed from those the channels open
  with (the image's own, or a [manifest's or
  collection's](../dataset-manifest.md#defaults) `channelSettings`): `id:rrggbb`
  entries by channel ID, comma-separated and written as `genes` is, such as
  `Channel:0:ff00ff`. A colour set back is left out. Contrast windows are not in
  the link
- `channelSets`: The Image section's channel sets in their listed order,
  `;`-separated: the name, `|`, and the channels by name or ID joined by `,`.
  `%`, `;`, `|`, `,` in a name or channel are written `%25`, `%3B`, `%7C`,
  `%2C`. Left out while the sets are those the [manifest or
  collection](../dataset-manifest.md#defaults) names; empty (`channelSets=`)
  when the user removed them all. Restored with the dataset the link names
- `segment`: Segment Region's settings (plan 45, M2; plan 46, D13),
  `;`-separated `key:value` entries in this order: `model`, `inputs`,
  `level`, `diameter`, `flow`, `cellprob`, `minsize`, `niter`, `prob`,
  `nms` and `norm`, such as
  `inputs:DAPI,sum(CD20|CD3);diameter:30;norm:DAPI~120~3011.5` or
  `model:stardist;inputs:DAPI;prob:0.6;norm:DAPI~10~200`. `model:stardist`
  picks StarDist; Cellpose-SAM is not named. A link carries only the model's
  own settings: Cellpose-SAM's `diameter`, `flow`, `cellprob`, `minsize`
  and `niter`, or StarDist's probability (`prob`, 0.1 to 0.99) and overlap
  (`nms`, 0.01 to 0.99) thresholds and one input. Inputs are
  joined by `,`; an input's channels, by name (any case) or ID, are joined
  by `|` and merged by maximum, or added in `sum(…)`. An RGB channel's red,
  green or blue is `HE@red`. `norm` gives each channel's low and high,
  `name~low~high`, joined by `,`. `%`, `;`, `,`, `|`, `(`, `)`, `@`, `~` in
  a channel are written `%25`, `%3B`, `%2C`, `%7C`, `%28`, `%29`, `%40`,
  `%7E`. Only what differs from where the group starts is written, with
  every picked channel's normalisation once a run computed it; the region
  and the preview are not. Left out while they are those the [manifest or
  collection](../dataset-manifest.md#defaults) names; empty (`segment=`)
  when the group is back at its defaults over them. Opening the link fills
  the group and downloads or runs nothing. A value it cannot read is left
  out, and channels or a level the image lacks are said in the group
- `provisionalContrast`: `1` draws image channels in a window from their
  loaded tiles while they are auto-contrasted (see
  [Auto-Contrast](../modalities/image.md#auto-contrast)); `0` only to undo a
  manifest's `true`. For that dataset only: one opened next without it has it
  off
- `z`: Zero-based z plane of an OME-TIFF, OME-Zarr, ND2, CZI, LIF, BigDataViewer or
  NDPI (focal plane) z-stack dataset image
- `t`: Zero-based time point of an OME-Zarr dataset image with a `t` axis, or of
  an ND2, CZI, LIF or BigDataViewer time-lapse; while Play runs, the time point it
  started from until it stops
- `p`: Zero-based stage position of an ND2 dataset image taken at several
  stage positions, scene of a CZI dataset image, tile of a LIF tile scan
  (which opens stitched without it), or view (tile, angle, illumination) of
  a BigDataViewer dataset image
- `imageView`: `3d` while the [3D view](canvas.md#3d-view) is open; `2d` only to
  undo a manifest's `3d`
- `imageCamera`: The 3D view's camera once it is moved: target x, y and z, zoom,
  rotation about x and orbit, as `sectionCamera` writes them. Written only
  with `imageView=3d`; `Fit` (Home) leaves it out again. Kept for the dataset
  across 2D and 3D; another dataset opens fitted
- `planeStride`: The 3D view's `Planes` for the dataset image's stack: `4`
  reads every 4th plane. Left out at every plane; a stride the stack is too
  shallow for reads every plane
- `imageRendering`: The 3D view's `Rendering`: `translucent`, or `mip` (Max
  intensity) only to undo a [manifest's or
  collection's](../dataset-manifest.md#defaults) `translucent`. Kept for the
  dataset across 2D and 3D, and written while its image can be shown in 3D;
  another dataset opens with its own. A value that is neither is ignored
- `cellView`: `3d` while the [3D cell view](canvas.md#3d-cell-view) is open;
  `2d` only to undo a manifest's `3d`
- `roiView`: `3d` while the [3D selection view](canvas.md#3d-selection-view) of
  the `roi` selection is open
- `roiCamera`: That view's camera once it is moved, as `sectionCamera` writes
  it. Written only with `roiView=3d`
- `roi3d`: That view's settings changed from how it opens, as words joined by
  `,`: `gene` (Colour by › Gene), `depth:4` (Depth, × the true spacing),
  `top:20` (Top genes), `outlines:0` (Boundaries off), `nuclei` (Nuclei
  on), `unassigned:0` (Unassigned off), `flat` (Perspective off). Written only with `roiView=3d`;
  a word that cannot be read leaves its setting as the view opens it
- `tx`, `txDetail`, `txFilter`, `txGene`, `txBudget`, `txQv`, `txSize`,
  `txOpacity`, `txDensity`, `txColor`: Transcript controls. `txFilter` is the
  chosen `Feature filter`, not the All features shown while no gene is selected,
  so such a link leaves it out. `txQv` and `txSize` outside the controls' 0–40
  and 1–6 are brought within them
- `lensScope`, `lensRadius`: Magic Lens controls (`lens=1` in older links turns
  the lens on; their `lensQv` is ignored)
- `sdTable`, `sdCs`, `sdImage`, `sdUm`, `sdShapes`: SpatialData table,
  coordinate system, image, µm-per-unit override, and the shapes element that
  places a labels table's cells (`Cells from`)
- `mimg`: MERSCOPE `.vzg` image as `<stain>_z<plane>`, or `none`
- `aimg`: Atera: `3d` while the 3D DAPI stack is shown instead of the 2D image
  (`Morphology`)
- `vimg`, `vlib`, `voff`: Visium tissue image (`hires`, `lowres`, `fullres`,
  `none`),
  library (only with several), and `1` when off-tissue spots are shown
- `debug`: `1` turns on `Show debug info` in [Settings](top-bar.md#settings)
  when the page opens. Read from the query string or the hash, never written:
  `?debug=1` stays in the address and copied links; `#debug=1` goes when the
  hash is next written

A `geneRange` whose top is not above its bottom, 0 when the bottom is
empty (`,0`, `,-3`), is ignored.

A link with `dataset` skips the [start screen](start-screen.md).
Dataset-specific values (genes, saved gene sets, ROI, GeoJSON shapes, channels,
channel sets,
z plane, boundaries, colour modes, lens, SpatialData view)
are restored only when the loaded URL matches the shared `dataset`. A restored
ROI is added to the selections as "Shared ROI" once ROI queries can run (after
dataset preparation, or once Visium HD bins load); a saved selection with the
same outline is shown instead, as after a Visium off-tissue toggle.

Hidden annotation classes and sets are saved (`hiddenClasses`, `hiddenSets`)
and applied when the link loads those annotations. So are the colours of the
set's classes changed from the ones they open with (`classColors`): the other
classes open with their usual colours. GeoJSON shapes are saved as `shapes`,
unless they are too large for the link. Not saved: the layer panel collapse,
the measurement line, a pinned transcript, annotation labels made or imported
in the viewer and their colours, and selections other than the card's.
