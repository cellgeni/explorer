# Phase 18 — Vizgen MERSCOPE Output

Planned 2026-11-14. 18-A (basic support) and 18-B (image from the `.vzg`)
implemented 2026-11-14; 18-C (transcripts read whole) 2026-12-11. Requested: basic support for MERFISH and MERSCOPE data, with
public datasets to test and show. This file records the output layout as
checked against public deposits, the test datasets, and the scope. How the
viewer reads it is in [MERSCOPE](../../modalities/merscope.md).

## Output Folder

A MERSCOPE region folder, as written by the instrument or the Vizgen
Postprocessing Tool (vpt). Checked on BIA S-BIAD3359 `Ctrl173` (2024 run),
S-BIAD2957, S-BIAD4011, S-BIAD2376, S-BIAD1093, S-BIAD3825, Zenodo 13835782
and 11160289, and GEO GSM9427137.

- `cell_by_gene.csv`
  - Size seen: 3–131 MB
  - Format: Dense counts. Header `cell,<genes…>,Blank-*`; one row per cell
- `cell_metadata.csv`
  - Size seen: 0.6–76 MB
  - Format:
    `EntityID,fov,volume,center_x,center_y,min_x,min_y,max_x,max_y,anisotropy,transcript_count,perimeter_area_ratio,solidity`,
    then `<stain>_raw,<stain>_high_pass` per stain. µm (volume µm³)
- `cell_boundaries.parquet`
  - Size seen: 0.8–535 MB
  - Format: GeoParquet 0.4.0, WKB MultiPolygon in µm (usually one ring of 8–156
    points).
    `ID, EntityID, ZIndex, Geometry, Type, ZLevel, Name, ParentID, ParentType`.
    One row per cell per z plane (7×). One row group
- `detected_transcripts.csv`
  - Size seen: 9.5 MB–35 GB
  - Format: Unnamed index column,
    `barcode_id, global_x, global_y, global_z, x, y, fov, gene, transcript_id, cell_id`.
    µm; `global_z` is the plane 0–6; `cell_id` −1 when unassigned. Ordered by
    FOV, no spatial index
- `images/mosaic_<stain>_z<k>.tif`
  - Size seen: 1.1–24 GB each (63 files in Ctrl173)
  - Format: BigTIFF, uint16, uncompressed, one strip, no tiles, no pyramid, no
    OME-XML. 0.108 µm/px
- `images/micron_to_mosaic_pixel_transform.csv`
  - Size seen: < 1 KB
  - Format: 3×3 affine, space-separated, no header: µm → mosaic pixels (Ctrl173:
    scale 9.2595, translation −30,747.5, −67,805.0)
- `images/manifest.json`
  - Size seen: < 16 KB
  - Format: `microns_per_pixel`, `mosaic_width_pixels`, `mosaic_height_pixels`,
    `bbox_microns`, `mosaic_files` and `mosaic_pyramid_files` (`stain`, `z`,
    `file_name`)
- `*.vzg`
  - Size seen: 11–23 GB
  - Format: Zip for the MERSCOPE Vizualizer; every entry deflated. Holds
    `pictures/pyrmosaic_<stain>_z<k>.tif`, `pictures/manifest.json`, the
    transform, and Vizgen binary cell and gene arrays
- `summary.png`
  - Size seen: < 1 MB
  - Format: Run summary

Facts that shape the readers:

- **Cell IDs do not fit a JavaScript number.** `EntityID` and `cell` are
  19-digit int64 values such as `1556416100000100001`, above 2^53; the 2022
  release has 38–39-digit IDs. They must be parsed as strings.
- **The CSVs are dense.** `cell_by_gene.csv` writes every zero: Zenodo region 0
  is 101.9 MB for 91,004 cells × 550 columns.
- **Instrument boundaries cannot be read in part.** One row group holds every
  row and Geometry is most of the file, so a viewport read still downloads it
  all (523 MB of Geometry in Ctrl173). Each cell appears once per z plane.
- **Mosaics open, but only zoomed in.** Since the stripped-TIFF reader
  (cellgeni/explorer#94) they open as 256 px tiles cut from bands of whole
  rows, about 84 rows per 8 MiB band at Ctrl173's width of 49,469. With no
  pyramid, a zoomed-out view needs every band, which is the whole 3.76 GB per
  stain and plane, so the edges stay empty until zoomed in.
- **The `.vzg` holds a usable pyramid.** `pyrmosaic_<stain>_z<k>.tif` is a
  BigTIFF whose top-level IFDs are the levels, from full resolution down (8
  levels, 384 px tiles, 32 px at the two smallest). Level 0 is the full
  mosaic: 20,728 × 20,765 in S-BIAD3825 (30–46 MB per stain and plane), and
  49,469 × 37,959 in Ctrl173, where an entry is 61–317 MB (DAPI 317 MB, BFP
  63 MB; level 0's tiles are the first 254 MB of the DAPI entry, the small
  levels come last). Two obstacles: the zip entry is deflated (Huffman blocks
  that save about 1.5 %, so not seekable), so it must be fetched and inflated
  whole; and the tiles are 12-bit JPEG (SOF1, 8-bit quantization tables, no
  restart markers, no JPEGTables), which browsers cannot decode and geotiff's
  JPEG decoder clips to 8 bits. EBI served the Ctrl173 `.vzg` at about
  3 MB/s on 2026-11-14.
- **Image placement.** The mosaic origin is at `bbox_microns[0..1]`
  (= −translation / scale), not at 0 µm; cell coordinates are stage µm.

Variants:

- GEO prefixes each file (`GSM9427137_EFE_r1_cell_by_gene.csv.gz`) and gzips
  all of them, including `cell_boundaries.parquet.gz`. GEO samples have no
  images.
- Zenodo serves files only through `/api/records/<id>/files/<name>/content`,
  so URLs have no suffix; `/records/<id>/files/<name>` sends no CORS.
- BIA path forms differ per study: S-BIAD3825 and S-BIAD4011 are only under
  `/pub/databases/biostudies/`, the others only under `/biostudies/fire/`.
- The 2022 Vizgen release (Zenodo 11160289): unnamed ID column, counts
  written as `0.0`, `cell_metadata.csv` as
  `,fov,volume,center_x,center_y,min_x,max_x,min_y,max_y`, and transcripts
  without `cell_id`.
- Runs without on-instrument segmentation (S-BIAD1093) have no cell files at
  the region root and 10-column transcripts.
- vpt re-segmentation writes `cellpose_cell_by_gene.csv`,
  `cellpose_micron_space.parquet`, `*_mosaic_space.parquet`,
  `baysor_cell_by_gene.csv`, `baysor_cell_metadata.csv`,
  `baysor_micron_space.parquet`. These Parquet files have 17,500-row groups,
  and newer ones are GeoParquet 1.0.0; the re-segmented metadata has an empty
  `fov` and no stain columns. In S-BIAD2376 the Baysor cell IDs do not match
  `detected_transcripts.csv` `cell_id`; Baysor's assignment is in
  `baysor_segmentation.csv` (`cell`).
- Stains and planes vary: S-BIAD3359 adds protein stains, 2025 S-BIAD2957 runs
  have DAPI and PolyT only, S-BIAD3825 has 8 planes, and S-BIAD2376 has z3
  only and no `images/manifest.json`. Blank columns start at `Blank-0` or
  `Blank-1`.

## Test Datasets

All checked 2026-11-14 with `Origin` + `Range`: CORS `*` and `206`. BIA and
Zenodo hide `Content-Range`; BIA 404s carry no CORS headers.

- BIA S-BIAD3359 `Ctrl173` (SpatialBench)
  - Tissue: Mouse spleen, with protein
  - Cells × genes: ~158k × 91 (+89 Blank)
  - Files: Full layout: 63 mosaics, 11.6 GB `.vzg`; boundaries 535 MB
  - Base URL:
    `https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/359/S-BIAD3359/Files/MERSCOPE/Ctrl173/`
    (8 more regions beside it)
  - Licence: CC0
- BIA S-BIAD4011 `Pt08_PRE`
  - Tissue: Human head and neck cancer
  - Cells × genes: ~139k × 300 (+15 Blank)
  - Files: Standard four files; boundaries 430 MB; no images
  - Base URL:
    `https://ftp.ebi.ac.uk/pub/databases/biostudies/S-BIAD/011/S-BIAD4011/Files/MERFISH/Pt08_PRE/`
  - Licence: CC0
- Zenodo 13835782 hSO/hStrO assembloid, region 0
  - Tissue: Human organoid
  - Cells × genes: 91,004 × 500 (+50 Blank)
  - Files: Standard four files with a prefix; boundaries 229 MB
  - Base URL:
    `https://zenodo.org/api/records/13835782/files/hSO.hStrO_assembloid_region_0_<kind>/content`
  - Licence: CC BY 4.0
- BIA S-BIAD2376 `D082` region 0
  - Tissue: Human skin
  - Cells × genes: ~3k × 499
  - Files: Baysor and Cellpose variants; 9.5 MB transcripts; z3 mosaics
  - Base URL:
    `https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/376/S-BIAD2376/Files/nsatlas/merfish/202311011251_D082--5-8--11012023_VMSC02301/region_0/`
  - Licence: CC BY 4.0
- BIA S-BIAD3825 (unpacked `.vzg`)
  - Tissue: Human skeletal organoids
  - Cells × genes: No cell tables
  - Files: `pictures/pyrmosaic_*.tif` served unzipped (38 MB for DAPI z3)
  - Base URL:
    `https://ftp.ebi.ac.uk/pub/databases/biostudies/S-BIAD/825/S-BIAD3825/Files/StemCell%20All/<region>/pictures/`
  - Licence: CC BY 4.0
- GEO GSM9427137 (GSE315408)
  - Tissue: Human heart
  - Cells × genes: 12,270 × 479 (+71 Blank)
  - Files: All gzipped; 3.8 MB transcripts; no images
  - Base URL:
    `https://ftp.ncbi.nlm.nih.gov/geo/samples/GSM9427nnn/GSM9427137/suppl/GSM9427137_EFE_r1_`
  - Licence: None stated

Other readable deposits: BIA S-BIAD2957 (mouse somatosensory cortex, CC BY,
several hundred thousand cells × 721 genes per region, 35 GB transcripts,
21–24 GB mosaics), S-BIAD1093 region 2 (medulloblastoma, CC BY, ~29k × 140
from Cellpose, 1.7 GB mosaics), Zenodo 7852005 (a 129 MB zip of a 400 µm
crop) and 11160289 (the 2022 release), and GEO GSE282127 (an `.h5ad` with
`obsm/spatial`, which already opens as H5AD).

Not readable: Vizgen's own Google Cloud buckets (`public-datasets-vizgen-merfish`,
`vz-ffpe-showcase`, `vz-liver-showcase`, `vz-merfish2-showcase`: anonymous
reads get 403 and preflights no CORS), figshare (the presigned download host
sends no CORS), Dryad (401/403), the scverse example data (no CORS), the Brain
Image Library (connections refused), CELLxGENE MERFISH datasets (not in the
Census buckets), the Salk aging brain on AWS Open Data (one `.tar.gz` of up to
2.2 TB per run), and GEO series that deposit `.vzg.gz` or large deflated zips.
EBI range requests took 7–10 s each on 2026-11-14.

## Decisions

- **D1.** One `merscope` platform, read through the AnnData reader as Phase 14
  reads Space Ranger output: `cell_by_gene.csv` and `cell_metadata.csv` become
  an in-memory AnnData table (`memorySource`). Cells, genes, annotations,
  metadata tracks, ROI, the cell card and selected-gene overlays then use the
  H5AD paths unchanged. `MerscopeDataset` wraps that `AnnDataH5adDataset` as
  `AteraDataset` wraps its matrix, adding boundaries, the image, and the
  overview's transcript counts.
- **D2.** Coordinates are `center_x`, `center_y` as given (stage µm, y down),
  written to `obsm/spatial`. They are not shifted to the mosaic origin, so
  coordinates match Vizgen's tools; the image is placed instead (D9).
- **D3.** Cell IDs stay strings end to end; the two CSVs are joined by ID
  string, not by row order. An empty first header names the ID column (2022
  release). Cells missing from either file are left out and counted in a
  notice.
- **D4.** Both CSVs are fetched whole (gzip detected from the bytes, not the
  suffix) and parsed in a worker straight into CSR arrays and typed obs
  columns, without a row object per cell. Counts may be written as `0.0`.
  Limit: 300 MiB per file, as for the Visium matrix.
- **D5.** `Blank-*` columns are left out of `X` and summed into an obs
  `blank_count` track. The AnnData gene list does not filter controls.
- **D6.** `fov` becomes a categorical obs column; `volume`, `transcript_count`,
  `anisotropy`, `perimeter_area_ratio`, `solidity`, and the stain
  intensities become numeric tracks; columns that are empty throughout (vpt's
  `fov`) are dropped. The wrapper's `overview()` maps `transcript_count` into
  each cell's transcript count, as `AteraDataset` maps `transcript_counts`.
  There is no cell area (`volume` is µm³), so the area colour mode stays off.
- **D7.** Boundaries come from `cell_boundaries.parquet` through the
  SpatialData shapes reader (worker, WKB, largest ring of each
  MultiPolygon), extended with an ID column (`EntityID`) and a row filter
  that keeps one `ZIndex` (the middle plane present). Files up to 100 MiB load
  with the dataset with cell boundaries on; larger ones start with boundaries
  off and are read whole when turned on, with the size shown. A size the host
  does not send counts as small; BIA and Zenodo send `Content-Length` on
  `HEAD`. Outlines of cells not in the tables are left out. The file is
  fetched in one request (`wholeFile`), not by range: its single row group is
  read whole anyway, and one request beats three on EBI. That also reads
  GEO's `.parquet.gz`.
- **D8.** Detection: `HEAD cell_by_gene.csv` and `cell_metadata.csv`, with
  `cell_boundaries.parquet` for its size, alongside the standard Visium
  probes rather than the first batch: Xenium and Atera folders then make no
  extra requests (the factory tests count them), and on BIA the folder
  listing answers the earlier probes without requests. Both must answer. A
  manifest (`platform: "merscope"`) can relocate every file, which GEO
  prefixes, Zenodo URLs and vpt names need.
- **D9.** The image comes from the `.vzg` pyramid, not the raw mosaics, in a
  second stage (18-B). Read the zip's central directory from its tail, fetch
  one `pictures/pyrmosaic_<stain>_z<k>.tif` entry and inflate it in a worker
  (`DecompressionStream('deflate-raw')`), then open it from memory as a page
  pyramid (the top-level-IFD code QPTIFF and SVS use). Tiles decode with a
  built-in 12-bit JPEG decoder that keeps 16-bit samples. The image is placed
  at the transform's origin. One stain and plane at a time, chosen in the
  Image section and kept in the link (`mimg`); a change reloads the dataset,
  as a Visium library change does. As entries reach 317 MB, the default
  (DAPI at the middle plane) loads with the dataset only up to 100 MiB, as for
  boundaries; a larger one waits to be chosen, with a notice. The `.vzg` is
  found in the folder listing or named by the manifest (`files.vzg`). An
  unzipped `pyrmosaic` file, as in S-BIAD3825, opens by URL as a page
  pyramid at the data origin. Raw mosaics named in a manifest `image` are
  not wired up (see Later).
- **D10.** No transcripts in this phase: `detected_transcripts.csv` has no
  spatial order and reaches 35 GB. The `.vzg` binary gene arrays are not
  read. Superseded for small regions by D11.
- **D11. DECISION (2026-12-11, Claude).** Transcripts are read whole from
  `detected_transcripts.csv`, when the Transcripts section first asks for
  them, up to 300 MiB of text (D4's limit) and 5,000,000 transcripts
  (SpatialData's points limit). They are streamed in a worker and kept as
  columns sorted into a grid, the SpatialData points structure, so exact
  points, density and `Auto` reuse its box queries. Why: the file has no
  spatial order, so nothing smaller than the whole file shows a view, and
  the test deposits' files are under 10 MB (S-BIAD2376 9.9 MB, GEO 3.8 MB
  gzipped); a converter to sorted Parquet is left for larger regions.
  - Only `global_x`, `global_y`, `gene` and `cell_id` are read, the columns
    Vizgen's output specification names. `global_z` is a plane index and
    the region's files give no plane spacing, so transcripts carry no z
    rather than one in planes drawn as µm.
  - The Transcripts section shows only for a run with the file, as for a
    SpatialData store with points: detection probes it with the other
    files, `null` in a manifest declares it absent, and the load passes its
    name to `appPlatformAdapterFor`.

## Tasks

### 18-A Basic Support

- [x] A. `merscopeFormat.ts`: file roles and defaults, CSV parsers (named or
      unnamed ID column, `Blank-*`, text columns), the join. Unit tests from
      trimmed real headers. The transform and `images/manifest.json` parsing
      moved to 18-B, which is their only reader.
- [x] B. CSV worker (`merscopeTable.worker.ts`): both CSVs fetched, gunzipped
      by magic bytes, parsed straight to CSR and columns, joined; progress
      messages; abort terminates it. Falls back to the main thread without a
      Worker or with a custom fetcher.
- [x] C. `merscopeDataset.ts`: `MerscopeDataset` over an `AnnDataH5adDataset`
      with a `memorySource`; join, `obsm/spatial`, obs columns, units 1 µm
      per unit, overview transcript counts (`transcript_count`, else
      `total_counts`), `summary()`.
- [x] D. Detection, manifest platform `merscope` with its file roles, JSON
      Schema, `docs/dataset-manifest.md`.
- [x] E. Platform adapter: cells, annotations, metadata tracks, cell
      boundaries; no transcripts, no nucleus boundaries.
- [x] F. Boundaries (D7): `idColumn`, `planeColumn` and `wholeFile` in the
      shapes reader and worker; `elements(bbox)` from the shapes; size rule
      and notice.
- [x] G. Diagnostics: both CSVs required (`HEAD`, 300 MiB limit); boundaries
      optional; `detected_transcripts.csv` and `images/manifest.json` listed
      when present. The `.vzg` name varies per run, so it is not checked.
- [x] H. Docs: `docs/modalities/merscope.md`, the architecture tables, the user
      guide, the UI reference, and hosting notes.
- [x] I. Tests: unit tests on synthetic fixtures (19- and 38-digit IDs, gzip,
      unnamed ID column, `0.0` counts, Blank columns;
      `src/test/fixtures/merscope/make_fixtures.py`), a routed Playwright
      smoke test, and the nightly `@live` example test against BIA.
- [x] J. Example manifest `examples/bia/S-BIAD2376.json` (D082 region 0,
      Baysor, 3,003 cells × 499 genes, CC BY 4.0). Loads in about 2 s.

### 18-B Image From The `.vzg`

- [x] K. 12-bit JPEG tile decoding: `src/codecs/jpegSequential.ts`, a
      baseline and extended sequential Huffman decoder (8 and 12 bit,
      JPEGTables, restart markers) with a floating-point IDCT, used for JPEG
      tiles over 8 bits in the tile decode workers. Within one level of
      libjpeg-turbo on a Ctrl173 DAPI tile (mean 0.03); about 5 ms per 384 px
      tile. No WASM build was needed.
- [x] L. Zip entry reader: `src/data/zipArchive.ts` (ZIP64 central
      directory from the tail, one ranged request per entry streamed through
      `DecompressionStream`) and `zipEntry.worker.ts` (progress, abort). The
      TIFF loader opens a file in memory (`bytes`: geotiff
      `fromArrayBuffer`, tiles sliced by `memoryRangeFetcher`, no byte-range
      cache). unzipit, which the zipped-Zarr reader uses, inflates on the
      main thread and caches ranges in IndexedDB, so it was not reused.
- [x] M. Page pyramids: a non-OME TIFF without SubIFDs whose IFD 1 is tiled
      like IFD 0 but smaller is read as levels (`isPagePyramid`,
      `readPagePyramidFile`, `svsLayout`), without relying on `Software`.
      The channel is named after the stain; µm/px comes from the transform.
      The two 32 px-tile levels are left out (one tile size per loader).
- [x] N. Image origin in the TIFF loader (`origin`, as OME-Zarr has), from
      the transform; Stain and Plane selects in the Image section with each
      plane's size, the `mimg` link value, and `.vzg` diagnostics. Checked
      on Ctrl173 with BFP z3 (63 MB): tables in 27 s, image 22 s later.

### 18-C Transcripts

- [x] O. `merscopeTranscripts.ts`: stream `detected_transcripts.csv` with
      `streamCsvRows` (gzip, 300 MiB, row limit), read the specification's
      columns into the SpatialData points structure (`sortIntoGrid`
      exported), `cell_id` −1 as no cell; worker and client. Unit tests on a
      fixture with the instrument's columns, gzip, the 2022 columns, size
      and row limits.
- [x] P. Detection, the manifest role `detectedTranscripts` (absentable), its
      size passed through, JSON Schema and diagnostics (optional, warns above
      the limit).
- [x] Q. `MerscopeDataset` transcript methods and
      `MERSCOPE_TRANSCRIPTS_PLATFORM_ADAPTER`, chosen from the file name the
      load notes; selection export and 3D view as SpatialData's. A routed
      smoke test, and a check on S-BIAD2376 (below).

Checked 2026-12-11 on the S-BIAD2376 example, built app, headless Chromium:
the 9.9 MB file is read when Transcripts is turned on (EBI refused several
connections that day and the retries took the read to 35-46 s); COL1A1
draws as 130 density squares at the fitted view and, zoomed to a 20 µm scale
bar, as 222 exact points inside the cells Baysor colours by COL1A1.

## Later

- [x] Transcripts over the whole-read limits (300 MiB, 5,000,000): a script
      that writes a spatially sorted Parquet the viewer reads by viewport.
      **Not pursued.** **DECISION** (2026-12-13, the user): no spatially
      sorted companion files ([Phase 10](10-spatialdata.md#known-gaps)).
- [x] Transcript z: `global_z` is a plane index; the plane spacing is not in
      the region's files, so transcripts have no z. **Not pursued.**
      **DECISION** (2026-12-13, the user): MERSCOPE transcripts stay in 2D,
      with no manifest setting for the spacing.
- [x] Boundaries: a script that keeps one z plane and writes spatially sorted row
      groups, so the viewer can read by viewport. **Not pursued.**
      **DECISION** (2026-12-13, the user): as for transcripts above.
- [x] Raw mosaics for deposits without a `.vzg`: a conversion script to a
      pyramidal OME-TIFF or OME-Zarr, used through a manifest `image`; or the
      stripped-TIFF reader for detail views, now that the loader takes an origin.
      **Not pursued.** **DECISION** (2026-12-13, the user): only a deposit
      with a `.vzg` shows its images.
- [ ] Images: keep inflated pyramids in the Cache API so a reload does not
      download them again; several stains at once as channels, opened lazily.
- [x] vpt variants found from the folder listing (`cellpose_*`, `baysor_*`)
      without a manifest; older per-FOV HDF5 boundaries
      (`cell_boundaries/feature_data_<fov>.hdf5`). **Not pursued.**
      **DECISION** (2026-12-13, the user): finding variants by their folder
      names would be a guess, and a manifest names them; no per-FOV HDF5
      deposit has been found.

## Closed Open Items

- [x] Transcripts read whole below a size limit (2026-12-11, 18-C): up to
      300 MiB and 5,000,000 transcripts, which covers S-BIAD2376 and the
      GEO samples.
