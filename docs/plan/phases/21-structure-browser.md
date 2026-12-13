# Phase 21 — Store And File Browser (Recorded From Git)

Shipped from 2026-11-15 to 2026-11-16 (PRs #120, #124, #125). Not planned in
advance. There was no way to see what a Zarr store or Parquet file holds from
the UI: the address field only loads a dataset, and Diagnose Dataset checks
only the arrays the viewer needs.

Current behaviour is documented in [`docs/user-guide.md`](../../user-guide.md)
and [`docs/ui-reference.md`](../../ui-reference.md) (Store Structure Drawer).

## Product Decisions

- **DECISION:** Browse without opening the dataset, so it also works for
  stores and files the viewer cannot load.
- **DECISION:** One non-modal drawer (560 px, over the canvas) shared by the
  Zarr and Parquet views (`StructureBrowser.tsx`, `structureTree.ts`). It
  keeps its tree while closed, and closing it during a read stops the read.

## Delivered

- [x] **Browse Store** (#120, 2026-11-15) beside `Load Dataset` when the
      address is a Zarr store: a `.zarr` or `.ome.zarr` folder or a group
      inside one, `zarr.json`/`.zattrs`/`.zgroup`/`.zmetadata`, a `.zip`, or
      an `.icechunk` repository. `readZarrStructure`
      (`src/zarr/zarrStructure.ts`) takes nodes from consolidated metadata,
      the zip directory, or Icechunk's `main` snapshot; otherwise it walks
      from the root using the host's listing (S3 ListObjectsV2 or index
      pages, `src/zarr/zarrFolderLister.ts`) or the groups' attributes
      (AnnData encodings, OME-NGFF, plates, bioformats2raw, SpatialData),
      stopping at 5,000 nodes. The tree shows role badges, and the details
      show shape, dtype, chunks or shards, codecs, sizes, attributes and the
      metadata document.
- [x] **Browse File** (#124, 2026-11-16) for `.parquet`, `.parq` and `.pq`
      addresses, and from a Parquet file in a zip, a listed folder, or a
      SpatialData shapes group (`Back to Store` returns to the tree).
      `readParquetStructure` (`src/data/parquetStructure.ts`) reads only the
      footer: schema with reader types, column codecs, sizes and statistics,
      GeoParquet geometry, the row-group table and key-value metadata.
- [x] **Rows** (#125, 2026-11-16): the first 20 rows of the first row group
      that holds rows. `readParquetRows` (`src/data/parquetRows.ts`) walks
      flat columns' page headers and fetches only the first pages, in
      parallel with `cache: 'no-store'`; nested columns use the offset index.
      A row group over 8 MB waits for `Read Rows`.

- [x] **Browse File for HDF5** (2026-11-23) for `.h5`, `.h5ad`, `.hdf5`,
      `.loom` and `.he5` addresses, shown as "HDF5 file".
      `readH5Structure` (`src/data/h5Structure.ts`) opens the file by range
      in an H5 file worker, which walks every group, dataset, committed
      datatype and link with attributes (`src/workers/h5StructureCore.ts`,
      5,000 objects, 32 levels) and reports progress. Details show numpy-style
      dtypes, chunks, filters and AnnData, 10x and Loom roles. `Values` reads
      a 100 × 20 block from the origin, at once when it costs 4 MB or less;
      variable-length strings are read by hyperslab without h5wasm 0.10's
      whole-dataspace reclaim, which aborts its module after a slice.
- [x] **Clear of the open-dataset form** (2026-11-29). On the start screen
      the drawer had covered the address form, `Load Dataset` and
      `Browse Store` in any window under about 1,500 px. It now narrows to
      the room beside the form's 380 px, down to 280 px, and the start screen
      keeps to its left. Where the canvas is under 660 px wide (a window
      under 1,020 px beside the layer panel, or a narrow window under
      660 px), the start screen keeps the top, up to 320 px or half the
      canvas, and the drawer takes the rest. With a dataset open, a narrow
      window from 660 px also puts the drawer beside the info drawer
      (`store-structure.css`).
- [x] **Browse Folder** (2026-12-03) beside `Load Dataset` for any web or
      S3 address: the folder the address is in, as the host lists it, with
      its path up to the bucket, `Load` and `Browse` per entry and
      `Back to Folder`. `openStorageFolder` (`src/data/storageListing.ts`)
      asks the bucket an `s3://` address names, or for HTTPS tries
      virtual-hosted, then path-style ListObjectsV2, then an index page. An
      S3 `AccessDenied` answer is reported as a bucket that does not allow
      listing (`requestS3Listing`, `src/data/s3Listing.ts`, now shared with
      `zarrFolderLister.ts`). Checked live: webatlasdata1 (refuses: "does not
      allow listing"), sciatlas (28 folders and 13 files beside the Burnside
      Xenium stores, a store browsed and one loaded), the Census bucket by
      `s3://` with region `us-west-2` (1,845 files over 2 pages) and EBI FTP
      index pages.

Measured live:

- The hindlimb AnnData store (no consolidated metadata) walks to 33 groups
  and 130 arrays in about 10 s with the bucket's S3 listing.
- The Xenium demo's `cells.parquet` footer: a `HEAD` and one 512 KB range,
  about 0.4 s.
- HDF5 structure: the CELLxGENE Visium heart H5AD (333 MB, 55 groups,
  254 datasets) in 6.5 s, reading 10 MB in 18 requests; the Xenium demo's
  `cell_feature_matrix.h5` (433 MB) in 2.1 s, 3.2 MB in 4 requests.
- Rows of the AU14 ovary `shapes.parquet` (pyarrow, 14.1 MB row group):
  1.34 MB in 0.8 s. The Xenium `cells.parquet` (fastparquet, one page per
  column chunk) asks first, then reads its 18.9 MB row group in about 3 s.

## Known Gaps

- [x] For consolidated stores read over HTTP, non-Zarr files were not
      listed. Since 2026-11-30 a folder is listed from the host's listing (S3
      or an index page) when it is selected or opened, once, up to 5,000
      entries (`listStoreFolder`, `src/zarr/zarrStoreFiles.ts`); a host with
      none keeps the pointers at `shapes.parquet` and `points.parquet`.
- [x] SpatialData points were browsed one Parquet part at a time. Since
      2026-11-30 a points folder opens as one table: up to 256 footers read,
      six at a time, rows summed, schemas compared, and Rows paged across
      parts, each page reading only its part.
- [x] Min and max were left out for binary columns, because hyparquet
      decodes every `BYTE_ARRAY` statistic as UTF-8. Since 2026-11-29 the
      footer is read with a parser that keeps a statistic's bytes: text
      columns are decoded as before, and plain binary columns show their
      size and first 8 bytes in hex, compared byte by byte, unsigned, as
      Parquet orders them.
- [x] Writers that store each column chunk as one page (fastparquet) cost a
      whole row group for each Rows page. Since 2026-11-30 a chunk decoded
      whole is kept, up to 64 MiB a tab (`parquetChunkCache.ts`): three pages
      of the one-page fixture took 12 requests and 9.8 KB, now 4 and 3.3 KB.
- [x] On a canvas under 660 px the info drawer was as wide as the canvas or
      nearly, so the drawer covered its open-dataset form until one was
      closed or pressed to the front. Since 2026-12-11 the info drawer keeps
      the top 320 px or half there and the drawer takes the rest, as on the
      start screen (`store-structure.css`); a smoke test checks the form's
      address and buttons at four widths.
- [x] The drawer covered the start screen's address form on a narrow canvas
      (2026-11-29): it now sits clear of it, which a smoke test checks at
      four widths.
- [x] HDF5 files were browsed from the dataset field only. Since 2026-11-30
      a listed `.h5`, `.h5ad`, `.hdf5`, `.loom` or `.he5` file has Browse
      File, a zip without a Zarr store is listed as a folder, a stored zip
      entry is read by range and a deflated one whole up to 300 MiB, and
      Browse Local File reads a picked file in place, uploading nothing.
- [x] HDF5 plugin filters (LZF, Blosc, bitshuffle, Zstandard) had no
      decoder here, so those datasets showed no values, and an H5AD written
      with anndata's `compression="lzf"` was read as zeros: h5wasm reads a
      chunk under a filter it has no plugin for as zeros, logging to the
      console only. Since 2026-12-11 the H5 file worker checks a dataset's
      filters before a read by path, Keep CSR or a preview, installs the
      plugin from h5wasm-plugins 0.3.0 (built for h5wasm 0.10), and refuses a
      plugin filter with none (`h5FilterPlugins.ts`); a smoke test reads
      LZF, Blosc, bitshuffle and Zstandard datasets in Browse File.
      **DECISION** (2026-12-11, Claude): each plugin is a build asset
      fetched the first time a dataset needs it (6 KB to 826 KB each, 3.9 MB
      in all), not part of the worker.
- [x] The 10x matrix and Visium HD `feature_slice.h5` readers in the H5 file
      worker do not check filters, so a plugin-filtered dataset there would
      read as zeros; 10x writes them with gzip. **Not pursued.**
      **DECISION** (2026-12-13, the user): 10x's own files need no plugin.
      Checked that day: a Xenium `cell_feature_matrix.h5`, a Space Ranger
      4.0.1 `segmented_outputs/filtered_feature_cell_matrix.h5` and a
      `feature_slice.h5` (55,902 datasets) use only shuffle and gzip; only a
      file compressed again by another tool would have a plugin filter.
