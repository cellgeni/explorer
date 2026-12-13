# Phase 20 — Dataset Collections (Recorded From Git)

Shipped from 2026-11-14 to 2026-11-16 (PRs #102, #104, #106, #108, #114,
#127, #128, #137). Not planned in advance. Requested to browse the sections of one
study together, as the [SPCOX WebAtlas page](https://www.sciatlas.org/SPCOX/)
shows one gene across 18 Xenium sections, without a backend.

Current behaviour is documented in
[`docs/dataset-collections.md`](../../dataset-collections.md); the schema is
[`public/schemas/explorer-collection.v1.json`](../../../public/schemas/explorer-collection.v1.json).

## Product Decisions

- **DECISION:** A collection is a JSON file listing entries that `dataset=`
  can open (a folder, file, store or dataset manifest), each with an optional
  `name` and `group`, plus optional `defaults` for the first dataset opened.
  `collection=<url>` opens it. Validation is strict and reuses the manifest's
  field checks, so errors read the same.
- **DECISION:** Previews are drawn in the browser from each dataset's own
  loaders and per-URL caches, so a previewed dataset also opens faster. No
  server renders them.
- **DECISION:** A collection's datasets are expected to share genes and
  annotation columns. Switching datasets keeps the genes, the `Cell color`
  mode, `Combine genes`, the annotation set with its hidden classes and
  colours, and the metadata column.
- **DECISION:** Collections without a published licence and citation go in
  `docs/collections/`, not `examples/`, where both are required.

## Delivered

- [x] Format and address (#102, 2026-11-14): `parseDatasetCollection`
      (`src/datasets/datasetCollection.ts`) and its schema. `collection=` is
      written to the hash and dropped from the query string. Switching uses
      the shared-link restore path. A dataset outside the collection closes
      it. A link's `view=` now applies only to the dataset it names; before,
      every later dataset in the session kept that camera.
- [x] Previews (#102): `rasterizePreview` bins cells into a canvas, taking the
      highest score per pixel on the main view's square-root scale.
      `CollectionPreviewStore` reads only the cards in view and just beyond,
      four datasets at a time, and nothing while the main view loads. Images
      and Visium HD show "No cells to preview"; a plain `.h5ad` over 64 MiB is
      skipped. `Previews` turns them off.
- [x] Annotations across datasets (#104, 2026-11-15): AnnData classes come in
      category order, so a class gets the same colour in every section.
      Colours are carried through a switch (not written into links).
      Previews draw the annotation set, with hidden classes grey, and count
      the shown classes' cells. `Expand` lays the previews out as a grid over
      the canvas.
- [x] Collection bar icon buttons for Expand and Previews; hidden classes
      fade in the view and the previews (#106, 2026-11-15).
- [x] `docs/collections/spcox.json` (18 Xenium sections and the snRNA-seq
      atlas, AnnData Zarr) and `docs/collections/gbm-space.json` (97 Visium
      sections from 12 patients and a 1,025,329-nucleus atlas, #108).
- [x] Images and label boundaries for AnnData entries (#114, 2026-11-15):
      `image`, `labels`, `coordinates` (`micrometers` or `image-pixels`) and
      `labelColumn`. A collection's images are registered before any dataset
      or preview opens, and a link naming a collection and a dataset waits
      for the collection. H5AD manifests take the same fields
      ([Phase 11](11-dataset-manifest.md)).
- [x] `cellPointScale` (#103) and `geneRange` (#128) defaults. On Auto or a
      percentile top, each preview runs to the percentile of its own drawn
      pixels; a typed top is shared to compare levels (#128, 2026-11-16).
- [x] `collectionView=grid` or `names` keeps the bar's Expand and Previews
      state in the link (#127, 2026-11-16).
- [x] Registered sections side by side (#137, 2026-11-16). Entries with the
      same `coordinateSystem` are registered to each other; the viewer
      registers nothing itself. With one open, the bar gives the others a
      `Show {label} beside` toggle, up to three panels beside the main view
      (two viewers side by side, three in a row, four in a 2×2 grid, stacked
      under 860 px). `LinkedViewChannel` (`src/components/linkedView.ts`)
      gives every viewer one view, followed exactly rather than within
      `equivalentViewState`'s tolerance. Panels (`LinkedSections`) draw the
      collection preview data as 10 µm points, coloured as the main view
      colours cells; `Open` swaps a panel with the main view at the same view.
      `compare=` is written once per panel, in order. The preview store moved
      to App so the bar and the panels share one set of reads, and previews
      no longer drop cells.

Measured in the browser:

- SPCOX: the 8 previews in view fill about 5 s after the first dataset opens;
  a gene change takes about 2.7 s and 1.5 MB; a previewed section opens in
  0.5 s against 2.5 s for one not yet previewed. Per-section Aqp4 maxima equal
  the portal's.
- GBM-space: GFAP maxima match the portal for the 11 sections compared; the
  atlas opens in about 25–30 s.

## Large H5AD Previews (2026-11-28)

A preview refused a plain `.h5ad` over 64 MiB (`PREVIEW_MAX_WHOLE_FILE_BYTES`)
because opening one as the main view does reads its `/X` whole into the H5
file worker, whatever the file's size up to 300 MiB. A preview needs only
`obs`, `var` and `obsm` for cells, classes and tracks, and one gene's column
for colours, so it now opens the file as `cachedSpatialDataset` with
`boundedRead: true`: `AnnDataH5adDataset` gets `rangeMatrixMaxBytes: 0`, so
`/X` is sliced per request by range (`csr-lazy`, `csc-lazy` or `dense-h5`),
in a cache entry of its own that the main view does not share.

- `planWholeFileReads` (`collectionPreviewData.ts`) asks the host for the
  file's size, and for a file over 64 MiB, or of unknown size, probes Range
  support (`assertHttpRangeSupport`). A host that ignores Range gets "{size}
  MiB file, read when opened" ("Large file whose host does not answer range
  requests, read when opened" where it says no size): the file would be
  downloaded whole. A plain `.h5ad` up to 64 MiB is still downloaded whole,
  in the main view's cache entry.
- Gene colours read `/X`, which for a CSR matrix means all of it for any
  gene. `estimateGeneValuesRead` says what a read costs before it starts, and
  `plotReadDecision` holds it to the Plots panel's budget (32 MiB): over it,
  the cells draw and the preview says "Genes: {size} MiB to read, read when
  opened" (`PreviewEntry.note`). A CSC `/X` is one slice per gene.
- MERSCOPE CSVs and standard Visium matrices have no read by range, so a
  preview refuses one over 64 MiB with the size, where it had read up to the
  main view's 300 MiB for a thumbnail.
- A preview's read ends when it is no longer wanted: `stop()` aborts its
  detection, size check and reads, and a preview out of view, not beside the
  main view and not read with the rest, is aborted and read again on return.
- Measured in a unit test (`collectionPreviewH5adRange.test.ts`) on a 66 MiB
  `.h5ad` with the groups after a 64 MiB padding dataset: a preview's cells,
  classes and one gene made the requests HEAD, `GET Range: bytes=0-0`, HEAD,
  `GET Range: bytes=0-1048575`, and one range read of 10 KiB at the file's
  end, 1.0 MiB of 66 MiB (1.5%), none without a Range header. A real
  worker would read a few more ranges for a larger file's object headers
  (about 15 to 25 round trips, as the main view's walk takes); no real file
  over 64 MiB was timed.

## Known Gaps

- [x] An embedding docked next to the spatial view (2026-11-30): the
      Embedding window's Dock button makes it a column beside the view,
      which narrows to make room
      ([Phase 30](30-compare-panels.md#follow-up-2026-11-30-nuclei-transcripts-planes-measure)).
- [ ] Side-by-side panels' selections are not saved, renamed or listed in
      Annotations (see
      [Phase 30](30-compare-panels.md#follow-up-2026-11-30-panel-tools)).
      Visium HD datasets have no preview, so a panel of one shows its image
      alone; reading the tissue image's placement reads every bin.
- [ ] Side by side's E2E smoke tests check the drawn pixels of panel images
      only, on local two-channel OME-Zarr fixtures (Phase 30 B6, #490), not
      the cells or boundaries a panel draws, and side by side has been
      checked in the browser only on SPCOX sections marked as one coordinate
      system, which are not truly registered.

## Closed Open Items

- [x] Image previews (2026-12-13): a dataset that is an image shows its
      picture in the bar, where it said "No cells to preview": the image as
      it opens (its channels, colours and windows, auto-contrasted as the
      main view does), drawn once at 512 px on its longer side from the
      level of its pyramid that size needs, or from an SVS thumbnail, as the
      minimap draws the open dataset's (`loadPreviewImage`,
      `collectionPreviewImage.ts`). `CollectionPreviewStore` reads it in the
      cells' place, with the same turns and holds (`PreviewEntry.image`);
      `PreviewEntry.unavailable` still says there are no cells, for the
      panels and the 3D stack. **DECISION** (2026-12-13, Claude): an image
      whose levels would read more than 16 megapixels over its channels
      shown, one without a pyramid, says "Image has no level small enough to
      preview, read when opened" and reads nothing (a limit per channel since,
      below); Visium HD keeps "No cells
      to preview", as its tissue image is placed by reading every bin.
      Checked on the five Orion slides of `sid-osteosarc-orion.json` (20-plex
      OME-TIFFs of 52 to 86 GB, six channels shown): each picture matches the
      main view's colours.
- [x] Image previews follow the main view's channels (2026-12-13): each
      picture shows the channels the main view shows, matched by name, in its
      colours; a channel it lacks is as the image opens with it. Each channel
      is read once, before any window or colour, at the picture's size
      (`readPreviewChannelRaster`, `previewImageRaster.ts`, averaging the
      samples under each pixel through the image's placement), and the card
      colours the picture again as the main view's canvas does
      (`tintPreviewPicture`) whenever the channels change, 150 ms after they
      stop. Only a channel shown for the first time is read, and only for the
      previews in view; past 128 MiB of channels, those of the pictures
      longest out of view are dropped and read again in view.
      **DECISION** (2026-12-13, the user): each image keeps its own windows
      by default, with `Use the main view's contrast`
      (`collectionContrast=main`) to put every picture on the main view's
      windows. **DECISION** (2026-12-13, Claude): the size limit is now per
      channel, a level of 2,048 × 2,048 pixels, in place of 16 megapixels
      over the channels shown, as channels are read one at a time as they
      are shown. On the Orion slides, `Show only` of a channel set whose
      channels were read recoloured all five pictures with no request;
      `Checkpoints`, two channels not read, took about 28 s for the five on
      their shared S3 host, beside the main view's own reads, and the main
      view's contrast switched them with no request.
- [x] A section a transform moves draws no image in a panel. **Not pursued.**
      **DECISION** (2026-12-13, the user): see Phase 30's
      [Nuclei, Transcripts, Planes, Measure](30-compare-panels.md#follow-up-2026-11-30-nuclei-transcripts-planes-measure).
- [x] Panels' selections exported, and a moved section's outlines, nuclei
      and transcripts drawn in its panel (2026-12-11, #663 and #664). See
      Phase 30's
      [Panel Tools](30-compare-panels.md#follow-up-2026-11-30-panel-tools)
      and
      [Nuclei, Transcripts, Planes, Measure](30-compare-panels.md#follow-up-2026-11-30-nuclei-transcripts-planes-measure)
      follow-ups.
- [x] Collections and their panels (2026-11-27 to 2026-11-30). Panels drew
      every cell 10 µm across until 2026-11-27; they size each by its area,
      by its platform's full-view scale since 2026-11-28. Since 2026-11-30
      collections open in place, previews can be ordered by mean expression,
      class colours are in links, `labels` need no `image` when polygons are
      in micrometres or a mask records its pixel size, and an image group
      inside a SpatialData store is placed by the store's transformation.
      Panels draw nucleus boundaries and transcripts (Xenium, Atera), have
      their own Box and Lasso selection, Measure, Magic Lens and cell card,
      and show their image's own z plane, time point and position (all but
      the tools in the link), and the embedding docks beside the view (see
      [Phase 30](30-compare-panels.md#follow-up-2026-11-30-nuclei-transcripts-planes-measure)
      and its
      [Panel Tools](30-compare-panels.md#follow-up-2026-11-30-panel-tools)).

From the Known Gaps above:

- [x] Previews by a metadata column: the 3D views, panels and previews
      colour by a metadata track (#438, 2026-11-25).
- [x] Collections open in place (2026-11-30): a dataset address that is a
      collection (`Load Dataset`, `dataset=`, a folder's `explorer.json`),
      a gallery card and Open N Sections open it without reloading the page
      (`useDatasetCollection` `open`), with a new history entry for its
      `collection=` link. A plain left click is taken; the card stays a link
      for a new tab. Until 2026-11-30 each reloaded the viewer.
- [x] Previews ordered by expression (2026-11-30): the bar orders a group's
      previews by the mean of the genes' summed expression over every cell of
      the section (`previewMeanExpression`), highest first, in the link as
      `collectionOrder=expression`. A section whose read does not cover
      exactly its cells has no mean and is listed after those that have one.
- [x] Class colours in links (2026-11-30): `classColors=` carries the
      colours changed from the ones a set's classes open with; classes made
      in the viewer or imported are left out.
- [x] `labels` without an `image` (2026-11-30): polygons in micrometres are
      drawn with no image, and a mask is placed by the pixel size it records
      (OME-Zarr scale with a length unit, OME-TIFF `PhysicalSizeX`); one that
      records none asks for an `image`. `image-pixels` still needs one.
- [x] An image group inside a SpatialData store (2026-11-30) is placed by
      its transformation into the coordinate system the SpatialData reader
      shows by default, in micrometres only where the store declares a length
      unit (`openAttachedImage`); otherwise it keeps its own pixel size, and
      the activity log says why. A rotated or sheared one is not drawn.

Found by the [2026-11-16 review](../archive/history.md#the-open-items-page-2026-11-13-to-2026-12-02):

- [x] A `compare=` in a link's query string was not removed once the hash
      was written (only `collection=` was), and the hash overrode the query
      string only for the keys it set (`readShareableStateFromLocation`), so
      closing that panel and reloading brought it back. Any value a version
      2 hash leaves out as the default did the same, such as genes removed
      from a `?genes=` link. Since 2026-11-16 a version 2 hash is read as the
      whole link, and once the hash is written the query string keeps only
      keys a link does not set, such as `debug=`
      (`searchWithoutLinkState` in `useShareableUrlHash.ts`). The query
      string's `dataset=` goes too, as the hash names the dataset.
