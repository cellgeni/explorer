# Phase 10 — SpatialData Stores (Recorded From Git)

Shipped from 2026-10-13 to 2026-11-06 (`66d44de`, `10e3470`, `92defed`). Not
planned in advance.

## Delivered

- [x] Detect SpatialData from `spatialdata_attrs` in root metadata, both for
      Zarr-looking URLs (before the Xenium probe) and for plain folder URLs
      (after it).
- [x] Read the element catalog from consolidated metadata and place images,
      shapes, labels, and tables in a shared coordinate system through their
      transforms (see [5.6](../data-contracts.md#56-spatialdata-stores-phase-10)).
- [x] Read the table through the AnnData reader, so genes, annotation sets,
      embeddings, selected-cell profiles, and ROI summaries work as for H5AD.
- [x] Place table rows on their annotated shapes (centroids) or, for labels
      regions, from `obsm` through the labels transform. Rows that match
      nothing are hidden; the load fails if no row is placed.
- [x] Shapes from GeoParquet or WKB (`shapes.parquet`). Circles and polygons
      appear as cell boundaries. When the region is circles (for example
      Xenium `cell_circles`), a `cell_boundaries`-style shapes element is drawn
      instead, matched through instance IDs.
- [x] spatialdata-io Xenium stores whose table annotates a labels element: map
      label IDs from the instance key or a `cell_labels`-style column, and trace
      outlines from the label raster on demand, joining cells that span chunks
      (`10e3470`).
- [x] Units: µm-per-unit from an override, declared axis units, or an estimate;
      unknown scales are labelled as units (see
      [4.11](../decisions.md#411-units-for-stores-without-declared-scale-phase-10)).
- [x] Dataset tab controls: `Coordinate system`, `Image`, and `µm per unit`
      (`Set`/`Auto`), saved in the shareable URL as `sdCs`, `sdImage`, and
      `sdUm`. Changing them reloads the store and releases the previous dataset
      instance.
- [x] Incomplete stores are reported: chunks read as fill values are tracked,
      missing string chunks fail fast, `403` chunk errors are typed, optional
      obs columns that cannot be read are skipped, and Diagnose Dataset sends a
      `HEAD` for each table chunk (2,000 spread over the arrays over HTTP
      since 2026-11-29, the first 2,000 before; every chunk in a zip since
      2026-11-17) and checks one image chunk.
- [x] Panning performance: label tracing and OME-Zarr decoding in workers,
      outlines cached per label and simplified, and padded boundary requests
      (`92defed`; see [4.9](../decisions.md#49-cell-boundaries)).
- [x] Platform gating (`SPATIALDATA_PLATFORM_ADAPTER`): boundaries from
      `elements(bbox)`; transcripts and Magic Lens off. Nucleus boundaries
      were off until 2026-11-17.
- [x] Zipped stores (2026-11-13): `.zarr.zip` URLs such as the BioImage
      Archive exports in [1](../../../PLAN.md#reference-datasets) are read by range (see
      [4.10](../decisions.md#410-zarr-store-access-phases-910)). Found on the way:
  - Numeric `obs` columns over about 120,000 rows overflowed the stack
    (`Math.min(...values)`); min and max are now a loop. This affected H5AD
    too.
  - Arrays under `uns/` that zarrita cannot open (scanpy `rank_genes_groups`
    record dtypes) are left out instead of failing the table.
  - Shapes held as GeoJSON ran the browser to 3.7 GB on 598,222 polygons.
    Outer rings are now `Float32Array`s with bounds in typed arrays, and
    `elements(bbox)` builds elements only for cells in view: 2.3 GB peak,
    1.4 GB settled.
- [x] Points as transcripts (2026-12-03): the first points element in the
      coordinate system is read whole, up to 5,000,000 points, in a worker,
      and drives the Transcripts section through the dataset, as Atera's
      transcripts do: exact points, density squares and the visible-point
      estimate from a grid of the points, export and the selection's 3D view.
      Only the columns spatialdata defines are read (x, y, z from `axes`, and
      `feature_key` and `instance_key`), so there is no QV filter or colour.
      Parts are found by the zip's directory, a folder listing, or probing
      Dask's `part.N.parquet` names. Checked on the SE_ISS mouse store
      (541,355 points in one part): read in 1.9 s; the app's points in a box
      matched pyarrow's.

## Known Gaps

Checked against the code on 2026-11-17. Ordered roughly by how soon they
matter on real stores.

- [x] A `points` element over 5,000,000 rows is read by the row groups each
      view meets (Closed Open Items, 2026-12-11), so a zoomed-out view of it
      shows no points, only a message to zoom in, and an element whose row
      groups record no x and y range is not read. Both need a companion file:
      spatially sorted row groups with an overview level. On the 460-plex
      store a view reads whole row groups (no page index): a 100 µm view about
      6 of its 569 (4.7 million rows, 23 MB of x, y and `feature_name`).
      STHELAR's `points/st` is one deflated zip entry whose row groups are
      1,250-wide x strips over the full y range, so the entry is inflated
      whole and each view meets every strip it crosses. **Not pursued.**
      **DECISION** (2026-12-13, the user): no spatially sorted companion file
      is made, for points, shapes or MERSCOPE's transcripts and boundaries;
      they stay read whole or by row group, and their pages say so.
- [ ] One table and one coordinate system are shown at a time; the info
      drawer's View options choose which (a Visium HD store opens on its
      coarsest bins). Images of another coordinate system cannot be shown,
      not even as layers; those of the system shown can (Closed Open
      Items, 2026-12-11).
- [x] Images whose affine rotates or shears were skipped. Since 2026-11-30
      any invertible affine is carried to the tiles (`ImageFramePlacement`),
      tiles are chosen through its inverse and drawn turned
      (`drawTurnedTile`), and the extent, pixel mapping, Cell Query, minimap,
      compare panels and screenshots follow; the 1e-4 rad threshold only
      picks the axis-aligned path. Checked on the LYNX liver sections in
      their `aligned` frame, whose images turn up to about 95°: nuclei sit in
      their cells. The 3D view still ignores the placement.
- [x] Magic Lens (2026-12-01). `magicLensAvailability` said "Unavailable
      for SpatialData", although the capability was on and, since
      [Phase 12](12-atera.md#closed-open-items) (PR #157), the lens reads
      cells and expression through the AnnData ROI loaders on every AnnData
      platform. It is now on for SpatialData, H5AD, Visium, MERSCOPE and
      CosMx. Lens cells without a transcript count (H5AD, Visium,
      SpatialData) leave the transcript total out, and Visium counts
      spots.
- [x] Shapes are read whole, not by viewport: spatialdata-io writes one row
      group with no per-shape bounding boxes, so a viewport-scoped read needs
      a spatially sorted companion file. Parsing moved to a worker on
      2026-11-13 (see
      [4.5](../decisions.md#45-rendering--decision-two-canvases-decode-off-the-main-thread)).
      Nucleus shapes are read the same way, the first time nuclei are shown.
      **Not pursued.** **DECISION** (2026-12-13, the user): no companion file,
      as for points above.
- [x] Labels were drawn only as traced outlines, and nucleus labels were
      not traced. Since 2026-11-30 `Draw as` (Outlines, Raster, Both) paints
      the labels the table annotates in their cells' colours, recoloured
      without rereading tiles; and a labels element named as nuclei is
      outlined as nucleus boundaries, each nucleus linked to the cell label
      under most of its pixels (Xenium numbers nuclei apart from cells).
      Not done: a nucleus raster, the raster in panels, screenshots or the
      link, and a raster of labels the table does not annotate.
- [x] Labels show only their first z plane, and neither images nor labels
      have a `t` choice (shared with the OME-Zarr `t` item in
      [Phase 28](28-time-points.md#known-gaps)). Since 2026-11-14 images open on
      `omero.rdefs.defaultZ`, else the middle plane (`omeZarrLoader.ts`), as
      other z-stacks do. Since 2026-11-25 images have `Time point` and
      labels follow the image's z plane and time point
      ([Phase 28](28-time-points.md), PR 431).
- [x] Polygons kept only the outer ring of their largest part. Since
      2026-11-30 every ring of every part is read, drawn (holes cut out,
      each ring simplified) and used for area, centroid, picking and the
      cell card; a single-ring polygon is stored as before (100k cells: same
      memory, packing about 2 ms slower). Imported segmentations and Visium
      HD cells still keep one ring.
- [ ] Over HTTP, on a host that does not list its folders, diagnostics send
      a `HEAD` for at most 2,000 table chunks
      (`SPATIALDATA_MAX_CHECKED_CHUNKS`), so beyond that a missing chunk
      between two probed ones can pass, and they check only the first chunk
      of the coarsest level of the image and of each labels region. Zipped
      stores have every chunk checked since 2026-11-17, and listing hosts
      since 2026-12-11 (Closed Open Items).

## Closed Open Items

- [x] One image at a time (2026-12-11). The coordinate system's other
      images are listed under `Store images` in the Layers panel's Image
      section, and `Add <name>` opens one as a custom layer placed by the
      store's transformation (`SpatialDataDataset.imageLayer`). A link, a
      manifest or a collection that names the element's URL reopens it
      placed. Checked on the AU14 ovary Xenium store: its morphology image
      over the non-rigid H&E puts nuclei inside the segmentation's cell
      outlines. See
      [Other Images As Layers](../../modalities/spatialdata.md#other-images-as-layers).
      **DECISION** (2026-12-11, Claude): the other images become custom
      layers rather than a second dataset image. Custom layers already have
      their own channels, opacity, z plane and time point, and their place
      in the link; what they lacked was the store's placement, which the
      custom layer loader now asks the open store for by URL. A store image
      is not added on its own: which images to show over which is the
      user's choice, and each costs its own tile reads. Tables and
      coordinate systems stay one at a time, since a table's rows are
      placed in one coordinate system and the cells come from one table.
- [x] With estimated units the image waited for the region shapes
      (2026-12-11). It is now shown at 1 µm per unit while the units are
      estimated (`provisionalImage`), with lengths labelled as units, then
      replaced by the placed image, which keeps its channel settings. The
      canvas's tile caches are keyed by the loader's frame, so the placed
      image does not reuse the provisional tiles' bounds. On the AU14 ovary
      Xenium store the H&E shows at 1.5 s and is placed under the cells at
      3.2 s; on the CytAssist breast Visium store at 0.5 s and 2.2 s. See
      [Units And Extent](../../modalities/spatialdata.md#units-and-extent).
      **DECISION** (2026-12-11, Claude): the provisional image is shown at
      the coordinate system's own units and swapped, rather than held until
      the estimate. The view fits it while the cells load, so it fills the
      screen whatever the scale, and the swap refits it with the cells.
- [x] The cells wait for the region shapes even when `obsm/spatial` could
      place them (2026-12-11): closed without a change. **DECISION**
      (2026-12-11, Claude): rows that annotate shapes are placed only by
      those shapes, under the rule that only what the specification names is
      read. The specification does not say which frame `obsm` is in, and the
      LYNX liver sections keep it registered to section 04, not to their own
      shapes, so placing rows from it first would draw cells in the wrong
      place until the shapes arrived.
- [x] Diagnostics on a host that lists its folders (2026-12-11). A bucket
      that allows ListObjectsV2, or a server with index pages, has every
      table chunk checked against the listing of its array's folder, and
      every chunk of every level of the image and of each labels region (the
      coarsest level alone past 400 folders); the 2,000 sampled table chunks
      and the first image chunk are still requested, because a listed chunk
      can be refused (403 for one uploaded but not public). See
      [Known Limitations](../../modalities/spatialdata.md#known-limitations).
      **DECISION** (2026-12-11, Claude): listings check presence and the
      sample checks readability, rather than raising the `HEAD` limit, which
      would cost a request per chunk: a listing names up to 1,000 keys a
      request.
- [x] `points` (transcripts) were not read (2026-12-03): a points element
      of up to 5,000,000 rows is read whole as transcripts
      ([Delivered](#delivered)); larger ones are the open item under Known
      Gaps.
- [x] A `points` element over 5,000,000 rows was not read at all
      (2026-12-11). Every part's footer is now read (a 64 KiB tail each),
      and each view reads the row groups whose recorded x and y range it
      meets, when they hold at most 5,000,000 rows, kept in a cache of the
      same size; past that the layer says how many points the view touches
      and to zoom in, and the export and 3D view fail with that message. The
      visible-point estimate spreads each row group's rows over its range.
      **DECISION (2026-12-11, Claude):** read by the row groups' own
      statistics rather than wait for a companion file. The statistics are
      in the file, and every row group of the 460-plex store has them, so
      zoomed-in views of it work now; the per-view limit is the whole-read
      limit, so a view never holds more than a whole read would. Spreading
      rows over a range is used only for the estimate that chooses between
      density and exact points, as the Xenium estimate assumes even density
      within a tile.
      Checked on the 460-plex store from EBI: the footers named 569 row
      groups and 503,517,304 points, as pyarrow counts them; views down to
      about 300 µm across say to zoom in, at about 150 µm the view draws
      density from its row groups, and at about 70 µm 37,024 exact points
      that sit over the cells.
- [x] HTTP diagnostics of a table with more than 2,000 chunks (2026-11-29)
      had probed the first 2,000, string arrays first, so an upload cut off
      in a later array passed. `sampleTableChunks` now probes every array's
      first and last chunk, then the string arrays' other chunks, then the
      rest spread at even steps over the numeric arrays' chunks, in
      proportion to their counts. The message says how many were sampled.
      The Icechunk path samples its 200 the same way.
- [x] The image no longer waits for the cell shapes (2026-11-18). On the
      460-plex zip the image opened only after the cells, for three reasons:
      the lifecycle loaded it after the overview; the units it is scaled by
      were estimated from the 101 MB `cell_boundaries` polygons; and
      Chromium's HTTP cache let one Range request to the zip's URL through at
      a time. Now the lifecycle starts the image alongside the table, shown
      once the load replaces an open dataset (on a first load the view fits
      it until the cells arrive). spatialdata-io Xenium stores take their
      units from the table's `uns/xenium/pixel_size`: 0.2125 µm per unit on
      the 460-plex, where the `cell_area` estimate gave 0.2175 (2.4% off).
      Zip Range requests are sent with `cache: 'no-store'`. Measured on a
      local mirror throttled to 32 Mbit/s and 100 ms (Metal GPU, two runs
      each, within 1.2 s): main opened the image with the cells at 58 s and
      had its coarsest tiles at 70 s. With all three changes the image opens
      at 2.5 s, its tiles are in at 17.5 s, and the cells are ready at 57 s.
      `no-store` alone brings the cells to 47 s, since the table's 246 chunk
      reads stop waiting for each other. The coarsest level is one
      3,619 × 3,371 chunk per channel (44 MB), and sharing the bandwidth with
      it costs the cells about 10 s of that gain. Unthrottled, the load takes
      about 5 s either way. Stores with estimated units still open the image
      after the table's rows are placed (see
      [Known Gaps](#known-gaps)).
- [x] `nucleus_boundaries` shapes are drawn (2026-11-17). A non-region
      shapes element named like `nucleus_boundaries` is the nucleus layer
      (`nucleusCandidates` in the view); a table that annotates the nuclei
      itself, such as STHELAR's `table_nuclei`, still draws them as cells.
      `SpatialDataDataset.segmentationElements('nucleus', bbox)` reads the
      whole `shapes.parquet` in the shapes worker the first time nuclei are
      shown and filters it by bounds, keeping element objects for nuclei
      still in view. `meta().segmentations` lists cell and nucleus outlines,
      and diagnostics range-check the nucleus file (optional).
      **DECISION:** nuclei are matched to table rows through the region
      shapes that share their index (spatialdata-io indexes
      `cell_boundaries` and `nucleus_boundaries` by cell id), or by the
      table's cell ids when the table annotates labels. A cell's first
      nucleus keeps its id and later ones get `<id>#nucleus-N`, as on Xenium
      ([Phase 17](17-xenium-nucleus-boundaries.md)). Unmatched nuclei are
      left out; when none match, every nucleus is drawn and the log says so.
      **DECISION:** the `Nucleus boundaries` checkbox shows only for a store
      with a nucleus element (`summary().nuclei`,
      `nucleusBoundaryControlsVisibleFor`); cell outlines are read only while
      `Cell boundaries` is on, so nuclei alone do not wait for them; a link's
      `nucleusBounds=1` turns them on. Each matched nucleus names its cell
      (segmentation metadata `cellId`), so with
      [Phase 17](17-xenium-nucleus-boundaries.md#closed-open-items)'s nucleus
      hover (PR #161) hovering a nucleus shows its cell, a click selects the
      cell, and the Cell card lists the cell's nuclei in view with area and
      circularity; nuclei drawn because none matched name no cell. Since
      PR #161 cell and nucleus outlines are also separate viewport requests,
      so cell outlines no longer wait for the nuclei. On STHELAR bone marrow
      all 225,906 nuclei matched. The first view with nuclei (1,912 in view)
      took 17-21 s, most of it the 19.4 MB compressed zip entry from the
      BioImage Archive, and the cell outlines waited for it. Rechecked after
      PR #161 (2026-11-17, one run): cell outlines were drawn 0.1 s after the
      view opened and 1,909 nuclei 6.8 s later; hovering a nucleus showed
      `1 of 1` and its cell, and a click opened that cell's card with one
      `Nucleus` row (26.5 µm², against the table's `nucleus_area` of 27.4).
      The 460-plex store has no nucleus shapes.
- [x] Flipped and axis-swapped images are shown (2026-11-17). STHELAR's
      `he` (an x/y swap and flip) opens from the `Image` select and lies over
      the DAPI `morpho` image, with cell and nucleus outlines on the
      hematoxylin. **DECISION:** support affines whose linear part is a
      signed axis permutation with scales (flips, swaps, and turns by
      multiples of 90°), not arbitrary rotation: each tile is then still an
      axis-aligned rectangle on screen, so its edges keep snapping to whole
      pixels and neighbouring tiles meet without seams. The loader keeps the
      absolute scales, and an `ImageFramePlacement` (`coords.ts`) maps its
      frame to the coordinate system; the morphology canvas and minimap
      select tiles for the viewport mapped into the frame and draw each tile
      turned into place. **DECISION:** off-axis terms under 1e-4 of the scale
      are dropped (`axisPermutingAffine`): STHELAR's affine also turns by
      1.9e-5 rad, which moves pixels of the 37,252-pixel image by under one
      pixel. Images are ranked by pixel size instead of x scale, so STHELAR
      still opens on `morpho` (pixel 1 unit against 1.288).
- [x] Zipped stores have every table, image, and labels chunk checked
      against the zip directory (2026-11-17), with no request per chunk.
      Diagnosing STHELAR with `he` (8,591 image chunks) took about 3 s.
      Image and labels chunks absent only from finer levels pass with a
      note, since zarr-python 3 does not write chunks that hold only the
      fill value: 304 of the 460-plex image's 1,148 chunk files are absent,
      none in its coarsest level (the first listed are the top-left corner
      of `s0`). Absent chunks of the coarsest level still warn.
- [x] The table can be chosen (2026-11-14). The first table, by name, that
      annotated a shapes element won, else one that annotated labels, else
      the first (`primaryTable`); there was no `sdTable`. spatialdata-io
      names Visium HD tables `square_002um`, `square_008um`, and
      `square_016um`, so a Visium HD store opened on the 2 µm bins and read
      all their shapes (found by reading the code; no Visium HD store was
      tried). In STHELAR only `table_cells` was reachable, not
      `table_nuclei`, `table_scvi`, or `table_combined`. A `Table` select in
      View options now picks the table (`sdTable`, manifest
      `options.table`), unselected tables are listed as skipped elements,
      and among Visium HD bin tables only the coarsest is a default.
      Switching was checked on STHELAR bone marrow (`table_nuclei`: 541
      genes on `nucleus_boundaries`, reloaded in 15 s); the Visium HD default
      is covered by a unit test only.
- [x] `meta()` no longer waits for the image (2026-11-14), so a broken image
      no longer blocks boundaries: `meta()` treats an image that fails to
      open as no image, and the error still reaches the morphology layer
      through `image()`.
- [x] Imported CSV/JSON annotations accept any cell ID (2026-11-12; shared
      with [Phase 7](07-h5ad.md)). Boolean `obs` columns were fixed on
      2026-11-09.
- [x] Diagnostics check the view the dataset loads with (2026-11-14). They
      checked the default view, not the `sdCs` / `sdImage` selection, and
      skipped labels and the polygon shapes drawn in place of region circles
      (`cell_boundaries` for `cell_circles`). They now use
      `spatialDataSelectionFor`, check one chunk of each labels region
      (optional), and range-check the outline companion's `shapes.parquet`
      (optional, since region polygons are drawn themselves).
- [x] E2E coverage of a SpatialData store (2026-11-14). `examples/index.json`
      had no SpatialData entry, so the nightly examples test never loaded
      one. The gallery now has the SpatialData sandbox's
      `visium_associated_xenium_io` (Visium CytAssist breast cancer, mirrored
      on the WebAtlas bucket), which the nightly run loads (2.6 s locally).
      It covers a Zarr v2 store with circle shapes only: zipped, Zarr v3,
      Icechunk, and labels-annotated stores are still tested by hand (see
      [Testing And CI](../engineering.md#open)).
