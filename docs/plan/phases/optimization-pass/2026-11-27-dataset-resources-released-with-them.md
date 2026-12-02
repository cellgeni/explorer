# Dataset Resources Released With Them (2026-11-27)

Part of the [optimization pass](../optimization-pass.md).

Task O19. On the base of this task's PR (#486):

- **S8 as defined** opens Xenium folders and H5AD files without colouring
  them, and ended with 9 workers on both builds. Those datasets' own
  workers were already bounded: a disposed Xenium dataset closes its
  DuckDB client and an H5AD its file worker, and the decode pools are
  shared.
- **What stayed open** were the caches kept by file URL outside the
  dataset objects. In a variant of S8, ten datasets in turn (four copies of
  the synthetic Visium HD folder, four Xenium folders and two H5AD files),
  each coloured by `M03a`, every Visium HD copy kept its `feature_slice.h5`
  open in an H5 worker for the session: four at the end, 151 MB on a 20 MB
  synthetic file. On a real run each holds up to 128 MiB of blocks and its
  barcode index.

What changed:

- **A registry** in `datasetCache.ts` tells listeners when a dataset URL
  stops being held: no viewer or preview retains it, and no dataset cache
  has it. The per-file caches register with `releaseWithDatasets`
  (`src/data/datasetResources.ts`): `gex.ts`'s H5 matrix workers, Zarr
  matrices and cell-ID arrays, the Feature Slice workers, transcript Zarr
  metadata, and the TIFF loader's open files, pyramids and NDPI files.
  When a dataset is released, its entries for the files it could read go,
  and their workers close, unless a dataset still held reads them too.
- **A dataset reads** the files under its folder or its manifest's root,
  the files its manifest names, and the image a collection pairs with it.
  Files no dataset reads, such as an imported segmentation's image, stay
  until their cache's own limit drops them.
- **`dispose()`** for Visium HD (overviews, bin tables, segmentation
  indexes), SpatialData (its table and element caches), MERSCOPE and Atera
  (their tables). A standard Visium dataset is an H5AD one, which had it.
- **The full-file Feature Slice read goes**, with its byte budget and its
  load error message: only tests used it.
- The synthetic data script writes `feature_slice.h5`, so Visium HD can be
  coloured, and `profile-load.mjs` gains `--then-gene`.

Measured with unminified production builds of the base and the branch,
alternating, three runs each, with GPU drawing. At the end of the Visium HD
variant:

| After ten datasets, each coloured | Base           | Branch         |
| --------------------------------- | -------------- | -------------- |
| H5 file workers                   | 4, 151 MB      | 2, 83–89 MB    |
| All workers                       | 12, 373–378 MB | 10, 315–363 MB |
| Page                              | 274–327 MB     | 278–402 MB     |

- **The two left** are those of the two Visium HD datasets the dataset
  cache keeps besides the one shown (`heldDatasetUrls()` on a dev build),
  which reopen without reading their files again.
- **Loads and colouring take as long** at every step, within the runs'
  spread: a Visium HD load 188–220 ms busy against 203–215 ms.
- **S8 as defined** is unchanged: 9 workers, 663–693 MB of them, and a page
  of 1.25–1.33 GB after the tenth dataset, against 678–693 MB and
  1.25–1.35 GB. The page's memory varies with when it was last collected.

Tests: `src/data/datasetResources.test.ts` checks that the Feature Slice
worker ends when the last of two holders releases its dataset and opens
again on the next read, that a file stays while a cached dataset or a
parent folder's dataset can read it, and that a manifest's root and files
count as the dataset's.
