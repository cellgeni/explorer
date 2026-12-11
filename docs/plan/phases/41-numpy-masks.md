# Phase 41 — NumPy Label Masks

Requested 2026-12-06, after LIF (Phase 40), as NumPy files (`.npy` and
`.npz`) for imported segmentations. Built 2026-12-06. The survey that set
Phase 40 found 1,927 Zenodo records with `.npy` files and 1,689 with `.npz`,
mostly machine-learning arrays with no axes or pixel size; as a dataset
format NumPy says too little, but a label mask needs no more than its shape.
Cellpose saves `_seg.npy` (a pickled dict whose `masks` is the label mask)
by default, beside or in place of `_cp_masks.tif`.

Current behaviour is documented in
[`docs/image-only-and-geojson.md`](../../image-only-and-geojson.md#imported-segmentations).

## Product Decisions

- **DECISION:** One format, `label-npy` (`Label NumPy`), for `.npy` and
  `.npz` alike, beside `label-tiff` and `label-zarr`: in the Segmentation
  section, `segmentation=` links, `files.segmentation` and AnnData `labels`
  in manifests and collections, and Measure Cells. Which a file is comes
  from its first bytes (`PK` for an archive, `\x93NUMPY` for an array), not
  its name.
- **DECISION:** Read a mask as an OME-Zarr label image: the array is an
  uncompressed Zarr v2 array in a store of its own (`npyZarrStore.ts`), of
  512-pixel tiles cut from bands of whole rows read once for every tile
  across them, as stripped TIFF masks are. Outlines, label ids for Measure
  Cells, the decode workers, z planes and the trace caches are the Zarr
  labels reader's, unchanged. A 2D array in Fortran order is read in bands of
  whole columns and its tiles turned; a Fortran-order z-stack is refused,
  since its planes are not stored one after another.
- **DECISION:** Read Cellpose's `_seg.npy` with a pickle reader of the app's
  own that runs nothing (`npyPickle.ts`): it follows the opcodes that build
  tuples, lists, dicts, strings and numbers, recognises NumPy's arrays and
  dtypes (`_reconstruct` and its `BUILD`, `_frombuffer` at protocol 5,
  `numpy.core` and `numpy._core`), and makes anything else an opaque value.
  An array's bytes are kept as their place in the file, not read, so a dict
  with flows several times the mask's size opens in about a request per
  array: with its first tile, 8 requests for a NumPy 2 dict of five arrays
  (17 MB) and 10 for Cellpose 4.2's own (15 MB).
- **DECISION:** Take a dict's `masks` (Cellpose's key). Otherwise, and in an
  `.npz`, take the only integer or bool array of two or three dimensions
  (float arrays are more often images), and refuse with the arrays' names
  when there are none or several; `#array=<name>` after the URL names one,
  and stays in `segmentation=` links. A picked `.npz` cannot name one, so it
  must hold one candidate.
- **DECISION:** Axes of length one are dropped, then two axes are (y, x)
  and three (z, y, x), NumPy's and Cellpose's order. A z-stack follows the
  image's z plane, stretched over its planes as an OME-Zarr mask is. Bools
  are one label. 64-bit labels are read as the Zarr reader reads them.
- **DECISION:** No pixel size: NumPy records none, so a mask covers the
  image, as other imported masks do, and AnnData `labels` in NumPy need an
  `image` to be placed on.
- **DECISION (2026-12-11, Claude, asked to build the readers' open
  items):** Give a mask of more than 16 million pixels (what the label
  tracer reads from one level) levels 2 and 4 times smaller, the coarsest
  the tracer reads, made by taking every other or fourth label of every
  other or fourth row, as `mask[::2, ::2]` does and as the docs advise for
  a tiled TIFF mask, so labels stay whole. They are cut from the bands of
  whole rows level 0 reads, since the rows a level samples lie apart in the
  file and would each cost a request; a view of the whole mask then reads
  all of it. So only a plane of at most 256 MiB, the band cache's size,
  gets them (8,192 pixels square at 32 bits); a larger mask is traced only
  in views of up to 16 million pixels, as before. The levels are listed in
  the store's `multiscales` with their scales, so the labels reader, the
  tracer and Measure Cells take them as an OME-Zarr label pyramid's.
- **DECISION:** An `.npz` member saved compressed (`np.savez_compressed`) is
  inflated whole (up to 1 GiB), since a deflate stream cannot be read from
  the middle; to choose among members, each one's header is read from its
  first 4 KiB (inflated for a compressed member), one request a member.

## Delivered

- [x] `src/numpy/`: `.npy` headers (versions 1 to 3, the header's Python
      literal), the pickle reader, byte sources for URLs (one first read,
      with a HEAD for hosts that hide `Content-Range`), picked files (slices)
      and inflated members, the mask's choice, and the Zarr store.
- [x] `label-npy` in `segmentationSource.ts`, the import form (`.npy`, `.npz`
      in the file picker), `importedSegmentation.ts`, `segmentationMask.ts`
      (Measure Cells), AnnData `labels` (`h5adDataset.ts`), and the manifest
      and collection schemas.
- [x] Unit tests on files written by `src/test/npyFixtures.ts` (arrays as
      `np.save` writes them, dicts pickled opcode for opcode as NumPy 1 and 2
      pickle them, at protocols 3, 4 and 5): headers, dtypes, shapes,
      refusals, Fortran order, request counts, skipped arrays, `#array=`,
      stored and compressed `.npz` members, picked archives, tiles through
      zarrita, z planes followed, label ids.
- [x] Checked against files NumPy 1.26 and 2.5 wrote (every dtype and
      order above, dicts, `np.savez`, `np.savez_compressed`) and a
      `_seg.npy` Cellpose 4.2.1 wrote with `io.masks_flows_to_seg`: sample
      values matched, and in the app 467 and 599 outlines drew where the
      masks have 467 and 599 labels, and Measure Cells made 467 cells. On a
      6,000-pixel slide with 81,796 cells, see
      [Drawing](../../image-only-and-geojson.md#drawing).

## Known Gaps

- [x] A `.npy` mask of a whole slide had no pyramid, so only views up to
      16 million mask pixels were traced. Since 2026-12-11 a mask of up to
      256 MiB a plane gets levels 2 and 4 times smaller
      (`npyReducedLevelCount`, `cutSampledLines`,
      `src/numpy/npyZarrStore.ts`). A 6,000 × 6,000 32-bit `.npy` with
      81,796 cells (144 MB), served with 100 ms of latency, drew all 81,796
      outlines of the whole slide in headless Chromium about 1.4 s after the
      dataset opened, reading the whole mask in 21 requests; a 1,400 × 900
      view at full resolution still traced from level 0 (4,712 outlines,
      56 MB of rows).
- [ ] A `.npy` mask whose plane takes more than 256 MiB has no reduced
      levels, so only its views of up to 16 million mask pixels are traced.
- A `.npy` has no tiles, so each view reads whole rows of the mask, as a
  stripped TIFF does (40 to 56 MB for a 1,400 × 900 view of a
  6,000-pixel-wide 32-bit mask).
- Mask bands are not kept in the persistent byte-range cache: a reload reads
  them again.
- A picked `.npz` with several candidate arrays cannot name one.
- Pickles that keep arrays out of band (protocol 5 buffers), Python 2's
  text protocols, and object arrays other than dicts of arrays are refused.
- No real Cellpose `_seg.npy` of a hosted slide was tried: the one public
  `_seg.npy` found on Zenodo is not Cellpose's.
