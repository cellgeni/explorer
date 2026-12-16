# Spatial Omics Explorer — Plan

The build plan: scope and where each phase stands; the working rules are in
[CLAUDE.md](CLAUDE.md). The records are in [`docs/plan/`](docs/plan/):

- [Architecture decisions](docs/plan/decisions.md): Decisions 4.1–4.12: stack,
  state, rendering, data sources, stores, units, credentials; and what was not
  pursued
- [Data contracts](docs/plan/data-contracts.md): 5.1–5.8: what each input format
  must provide
- [Phases](docs/plan/phases/): One file per phase or track: tasks, product
  decisions, execution notes, known gaps
- [Engineering record](docs/plan/engineering.md): Refactor record, dataset
  hosting, testing and CI, tech stack, risks
- [Archive](docs/plan/archive/): Finished records: how the plan was assembled,
  the reconciliation notes, the open items page (retired 2026-12-02), and the
  2026-11-08 comparison of the plan with `docs/`

Where records disagree, the later decision is kept and the earlier one is marked
**Superseded**. The [reconciliation notes](docs/plan/archive/history.md#reconciliation-notes)
list every conflict and how it was resolved. For current behaviour, the pages in
`docs/` are authoritative; this plan records intent, decisions, and history.

Open work is an unchecked item (`- [ ]`) in the phase or track file it
belongs to, most under Known Gaps. `npm run open-items` lists every one.

Until 2026-11-13 the plan was one file, `UNIFIED_PLAN.md`. Decisions and
data contracts keep the section numbers they had there (4.5, 5.3).

Legend: `[x]` done · `[ ]` open · **Deferred** · **Dropped** · **Superseded** ·
**Reopened**

## Status At A Glance

- [Phase 1](docs/plan/phases/01-foundation.md)
  - Scope: Foundation and migration
  - Status: Done; zipped Xenium runs read by their workers 2026-12-11 (#642)
- [Phase 2](docs/plan/phases/02-robust-io-caching.md)
  - Scope: Robust I/O, caching, S3 hardening
  - Status: Done; image-path fallback fixed 2026-11-12
- [Phase 3](docs/plan/phases/03-multi-channel-imaging.md)
  - Scope: Multi-channel imaging
  - Status: Done. JPEG XR **Dropped**; Z-stack done 2026-11-09
- [Analysis slice (before Phase 4)](docs/plan/phases/analysis-slice.md)
  - Scope: Gene selection, expression highlighting, cell info
  - Status: Done
- [Phase 4](docs/plan/phases/04-genes-annotations.md)
  - Scope: Genes, gene sets, annotations, ROI, embeddings, HDF5
  - Status: Done; expression LOD redesigned in November
- [Phase 5](docs/plan/phases/05-production-polish.md)
  - Scope: Production polish
  - Status: Done; reopened diagnostics fixed 2026-11-12
- [Feature-fix pass](docs/plan/phases/feature-fix-pass.md)
  - Scope: Correctness before optimization
  - Status: Ongoing; ten-pass code review fixed by 2026-11-24
- [Optimization pass](docs/plan/phases/optimization-pass.md)
  - Scope: Interaction, memory, fetch/decode concurrency, rendering
  - Status: O1–O22 by 2026-11-27 (#433–#489); O20's ceiling not pursued;
    outline LOD 2026-11-29; Zarr row and column copies 2026-12-12 (#680)
- [Review and hardening pass](docs/plan/phases/review-hardening-pass.md)
  - Scope: Credentials, bounded reads, feature contract, request rounds,
    deployment
  - Status: Done 2026-11-28; open items under its Remaining; Visium HD tiers
    probed a round sooner 2026-12-12 (#676)
- [Accessibility and UI review](docs/plan/archive/a11y-ui-review.md)
  - Scope: WCAG 2.2 AA, usability for two user types, visual consistency
  - Status: Done 2026-12-10 (fix PRs #606–#627, 149 of 184 issues
    verified, no high left); journey J9 2026-12-13 (#683, #685, 15 issues
    verified); open items in the
    [feature-fix pass](docs/plan/phases/feature-fix-pass.md#accessibility-and-ui-review-2026-12-08-to-2026-12-10)
- [Phase 5.1](docs/plan/phases/05.1-transcripts.md)
  - Scope: Transcript visualization with LOD
  - Status: Done; gene set colours in links 2026-12-09; Zarr `Gene-only calls`
    by `gene_category` 2026-12-11 (#661); edge tiles weighted by their cells
    in the estimate 2026-12-12 (#677)
- [Phase 6](docs/plan/phases/06-visium-hd.md)
  - Scope: Visium HD
  - Status: MVP done; open items and 2 µm memory closed 2026-11-17
- [Structural
  refactor](docs/plan/engineering.md#application-structure-and-refactor-record)
  - Scope: 14 recommendations from `OPTIMIZATIONS.md`
  - Status: All closed by 2026-06-28; platform load steps out of
    `startDatasetLoad` 2026-12-12 (#678)
- [Phase 7](docs/plan/phases/07-h5ad.md)
  - Scope: AnnData H5AD
  - Status: MVP done; range reads 2026-11-17; hardening open
- [Phase 8](docs/plan/phases/08-image-only-geojson.md)
  - Scope: Image-only viewer and GeoJSON annotations
  - Status: Done (2026-07-09)
- [Phase 9](docs/plan/phases/09-ome-zarr.md)
  - Scope: OME-Zarr image pyramids
  - Status: Done (2026-07-10); z planes and bioformats2raw 2026-11-14; 3D
    `Rendering` from links, manifests and collections 2026-12-13
- [Phase 10](docs/plan/phases/10-spatialdata.md)
  - Scope: SpatialData stores
  - Status: Done (2026-11-06); image no longer waits for shapes 2026-11-18;
    points shown as transcripts 2026-12-03; points over 5 million rows by row
    group, other images as layers, image shown before estimated units,
    diagnostics by folder listing 2026-12-11 (#652–#654, #656)
- [Phase 11](docs/plan/phases/11-dataset-manifest.md)
  - Scope: Dataset manifest (`explorer.json`)
  - Status: Done (2026-11-09)
- [Phase 12](docs/plan/phases/12-atera.md)
  - Scope: 10x Atera output
  - Status: Done (2026-11-09); zipped runs 2026-11-18
- [Phase 13](docs/plan/phases/13-qptiff.md)
  - Scope: QPTIFF images
  - Status: Done (2026-11-09); registering over Xenium not pursued 2026-12-12
    (#673)
- [Phase 14](docs/plan/phases/14-standard-visium.md)
  - Scope: Standard Visium spots (original Phase 6 `VisiumDataset`)
  - Status: Done (2026-11-10); full-resolution image named by a manifest
    2026-12-11 (#649)
- [Phase 15](docs/plan/phases/15-interface-redesign.md)
  - Scope: Interface redesign: layout, dark theme, legend, colours
  - Status: Done: M1–M5 (2026-11-11) and the 15.5 close-out (2026-11-12)
- [Phase 16](docs/plan/phases/16-svs.md)
  - Scope: SVS (Aperio) images
  - Status: Done (2026-11-13); slide images and tile runs 2026-11-17
- [Phase 17](docs/plan/phases/17-xenium-nucleus-boundaries.md)
  - Scope: Xenium nucleus boundaries
  - Status: Done (2026-11-13); known gaps closed 2026-11-17; nuclei by row
    windows tried and not adopted 2026-12-12
- [Phase 18](docs/plan/phases/18-merscope.md)
  - Scope: Vizgen MERSCOPE output
  - Status: Done: 18-A tables and boundaries, 18-B `.vzg` image (2026-11-14);
    18-C transcripts read whole 2026-12-11 (#650)
- [Phase 19](docs/plan/phases/19-ndpi.md)
  - Scope: NDPI (Hamamatsu) images
  - Status: Done (2026-11-15); files over 4 GB and blocks decoded by the
    browser 2026-12-11 (#638)
- [Phase 20](docs/plan/phases/20-dataset-collections.md)
  - Scope: Dataset collections: previews, sections side by side
  - Status: Done (2026-11-14 to 2026-11-16)
- [Phase 21](docs/plan/phases/21-structure-browser.md)
  - Scope: Browse Store and Browse File (Zarr and Parquet)
  - Status: Done (2026-11-15 to 2026-11-16); HDF5 plugin filters 2026-12-11
    (#637)
- [Phase 22](docs/plan/phases/22-plots-panel.md)
  - Scope: Plots panel: dot plot, violin, group-mean heatmap
  - Status: M1–M3 done (2026-11-17); datasets as groups, diagonal order
    2026-12-01
- [Phase 23](docs/plan/phases/23-cell-query.md)
  - Scope: Cell query: filter cells, a table with cell pictures
  - Status: M1 and M2 done (2026-11-18)
- [Phase 24](docs/plan/phases/24-section-stack.md)
  - Scope: 3D section stack: registered serial sections in 3D
  - Status: Done (2026-11-18); one file's z and sections 2026-11-20; a store's
    registering coordinate system, MERSCOPE and SpatialData transcripts,
    images blended farthest first 2026-12-11 (#655, #665, #671)
- [Phase 25](docs/plan/phases/25-imported-segmentations.md)
  - Scope: Segmentations imported onto images (masks, polygons)
  - Status: Done (2026-11-19); stripped label TIFFs traced from reduced levels
    2026-12-11 (#641)
- [Phase 26](docs/plan/phases/26-image-channel-conditions.md)
  - Scope: Cell query on image channels: mean and % above per cell
  - Status: M1 and M2 done (2026-11-19): TIFF and OME-Zarr images
- [Phase 27](docs/plan/phases/27-screenshot.md)
  - Scope: Screenshot: the spatial view as a high-resolution PNG
  - Status: Done (2026-11-24)
- [Phase 28](docs/plan/phases/28-time-points.md)
  - Scope: Time points: a `t` slider and Play for OME-Zarr images
  - Status: M1–M3 built (2026-11-25), PR 431; M4's J and K done
    (2026-12-11), L (the E2E fixture) open
- [Phase 29](docs/plan/phases/29-python-terminal.md)
  - Scope: Python terminal: filter and colour cells with Pyodide
  - Status: M0–M2 built (2026-11-26): M1 PRs #450–#455, M2 PR #456; docs
    written; H's E2E and user-guide walkthrough open
- [Phase 30](docs/plan/phases/30-compare-panels.md)
  - Scope: Compare panels: links and offsets, images, same image
  - Status: M1–M4 built 2026-11-27: links, offsets, images, same image,
    boundaries; panel selections exported, the card's tabs, a cell's shape
    and z histogram, tool and selection in links and screenshots, moved
    sections' outlines and transcripts, MERSCOPE and SpatialData transcripts
    2026-12-11 (#663–#670); Measure line in screenshots 2026-12-12 (#672)
- [Phase 31](docs/plan/phases/31-nd2.md)
  - Scope: ND2 (Nikon) images: versions 2 and 3, lossless frames, channels,
    time, z, positions
  - Status: M1 and M2 built 2026-11-28; M3 reduced levels and 3D 2026-12-11
    (#648), its other items open
- [Phase 32](docs/plan/phases/32-cosmx.md)
  - Scope: CosMx flat files: cells, genes, metadata, outlines
  - Status: M1 built 2026-11-30; M2 (transcripts) not built
- [Phase 33](docs/plan/phases/33-neighbourhood-analysis.md)
  - Scope: Neighbourhoods: distances to classes in Cell Query, an enrichment
    matrix in Plots
  - Status: M1 and M2 built 2026-12-02; checked against squidpy. Exact
    values, shuffle workers, edges and `groupBy=` 2026-12-13
- [Phase 34](docs/plan/phases/34-cells-from-segmentations.md)
  - Scope: Cells from an imported segmentation: outlines or mask labels measured
    into a table
  - Status: M1–M3 built 2026-12-02; checked against Python on the 24-plex and
    the tonsil
- [Phase 35](docs/plan/phases/35-expression-gating.md)
  - Scope: Expression gating: gene conditions in Cell Query, gene vs gene with a
    gate in Plots
  - Status: M1 and M2 built 2026-12-02; checked against NumPy on the Xenium
    demo
- [Phase 36](docs/plan/phases/36-region-transcripts-3d.md)
  - Scope: A selection's transcripts in 3D: z, cell outlines, colours by cell
  - Status: Built 2026-12-02; checked against DuckDB on the Xenium demo;
    nuclei, Atera scans kept, Zarr-only Xenium runs, an even sample over the
    budget 2026-12-11 (#657, #659, #660, #662)
- [Phase 37](docs/plan/phases/37-s3-buckets.md)
  - Scope: S3 addresses (`s3://bucket/key`) on Amazon and S3-compatible
    endpoints; private buckets with the reader's own credentials
  - Status: M1 (public S3 links) and M2 (private access) built 2026-12-03;
    M2 checked against a private MinIO bucket (in CI from 2026-12-11 to 13);
    `versionId`, listing at the bucket root and manifest `s3` settings
    2026-12-11
- [Phase 38](docs/plan/phases/38-bdv.md)
  - Scope: BigDataViewer / BigStitcher datasets (XML and HDF5): channels,
    tiles and other views, time, z, partitions
  - Status: M1 built 2026-12-03; M2 (tiles placed by their registrations,
    #645) and M3 (N5 #646, OME-Zarr #647 loaders) 2026-12-11
- [Phase 39](docs/plan/phases/39-czi.md)
  - Scope: CZI (Zeiss ZEN) images: one image per plane (stacks, stitched tile
    scans), uncompressed, JPEG, LZW or Zstandard, channels, z, time, scenes,
    3D
  - Status: M1, M2 (JPEG, LZW, 3D) and M4 (JPEG XR) built 2026-12-04; M3
    (mosaics) 2026-12-11 (#644)
- [Phase 40](docs/plan/phases/40-lif.md)
  - Scope: LIF (Leica LAS X) images: a project's images one at a time,
    channels planar or interleaved, RGB, z, time, tiles, 3D
  - Status: M1 built 2026-12-06; M2 (tile scans stitched, reduced levels)
    2026-12-11 (#643)
- [Phase 41](docs/plan/phases/41-numpy-masks.md)
  - Scope: NumPy label masks for imported segmentations: `.npy`, Cellpose's
    `_seg.npy`, `.npz`
  - Status: Built 2026-12-06; whole masks traced from reduced levels
    2026-12-11 (#640)
- [Phase 42](docs/plan/phases/42-png-jpeg.md)
  - Scope: PNG and JPEG images: read whole in a worker, 16-bit PNG, Exif
    orientation, halved levels, 1 µm per pixel
  - Status: Built 2026-12-06; JPEGs too large to decode whole shown at an
    eighth 2026-12-11 (#639)
- [Phase 43](docs/plan/phases/43-distinct-cell-colours.md)
  - Scope: `Cell color` › Distinct: cells near each other in different
    colours, from 12, found in a worker
  - Status: Built 2026-12-07; checked against the Xenium demo's touching
    outlines
- [Phase 44](docs/plan/phases/44-channel-sets.md)
  - Scope: Image `Channel sets`: named groups of channels turned on and off
    together, overlapping sets, `Only`, in panels, the link and manifests
  - Status: Built 2026-12-08
- [Phase 45](docs/plan/phases/45-browser-cellpose.md)
  - Scope: Cellpose-SAM in the browser on a region of an image, to find
    settings: `cellpose-js` (patched) on WebGPU, channels the user picks, a
    preview beside an imported segmentation, exported as a Python script
  - Status: M1 and M2 built 2026-12-12 (PR #675): the preview matches
    Python Cellpose on the reference crops; the link, manifests and
    collections keep its settings. M3 built 2026-12-12 (PR #679): on Xenium and Atera
    images, the preview matched with the run's cells or nuclei
- [Phase 46](docs/plan/phases/46-browser-stardist.md)
  - Scope: StarDist (`2D_versatile_fluo`, fluorescent nuclei) beside
    Cellpose-SAM in Segment Region: Neurodesk's ONNX conversion, pinned, on
    ONNX Runtime Web's WebAssembly backend; StarDist's post-processing in
    TypeScript; its thresholds, link, manifests and Python script
  - Status: M1 built 2026-12-16: the preview gives Python StarDist 0.9.1's
    nuclei on the reference crops

**Done** means a phase's tasks shipped. Most phase files also keep a Known
Gaps list whose items stay open; `npm run open-items` lists them with every
other open item.

## Purpose And Scope

A client-side, browser-based viewer for spatial-omics output. It reads data **as
it comes off the instrument** directly from S3-compatible storage, with no
application server in the data path. deck.gl renders the data, and the browser
parses everything: DuckDB-WASM and hyparquet for Parquet, zarrita for Zarr and
OME-Zarr, h5wasm for HDF5, and geotiff.js plus OpenJPEG-WASM for OME-TIFF and
JPEG-2000 tiles.

The brief started as Xenium-only, with seams for Visium. Scope grew by user
request:

| Platform       | Input                                                          | Planned in                   | Status                          |
| -------------- | -------------------------------------------------------------- | ---------------------------- | ------------------------------- |
| Xenium         | XOA output folder                                              | Phases 1–5.1                 | Done                            |
| Atera          | 10x Atera Onboard Analysis output folder                       | Phase 12                     | Done (2026-11-09)               |
| Visium HD      | Space Ranger `outs/` folder                                    | Phase 6                      | MVP done; hardening open        |
| AnnData H5AD   | Direct `.h5ad` file URL, or an AnnData Zarr store              | Phase 7                      | MVP done; hardening open        |
| Image-only     | Direct OME-TIFF/TIFF/NDPI URL, plus GeoJSON annotations        | Phase 8                      | Done (2026-07-09)               |
| QPTIFF image   | Direct Akoya `.qptiff` URL; also custom layers and manifests   | Phase 13                     | Done (2026-11-09)               |
| SVS image      | Direct Aperio `.svs` URL; also custom layers and manifests     | Phase 16                     | Done (2026-11-13)               |
| NDPI image     | Direct Hamamatsu `.ndpi` URL; also custom layers and manifests | Phase 19                     | Done; over 4 GB 2026-12-11      |
| OME-Zarr image | Direct OME-Zarr URL; also custom layers and SpatialData images | Phase 9 (recorded from git)  | Done (2026-07-10)               |
| SpatialData    | Zarr store root with `spatialdata_attrs`                       | Phase 10 (recorded from git) | Done (2026-10-13 to 2026-11-06) |
| Visium (spots) | Space Ranger `outs/` folder, or `.h5ad` with `uns/spatial`     | Phase 14 (original Phase 6)  | Done; full-res image 2026-12-11 |
| MERSCOPE       | Vizgen region folder (CSV tables, boundary GeoParquet, `.vzg`) | Phase 18                     | Done; transcripts 2026-12-11    |
| CosMx          | AtoMx flat files of one run (CSV tables, polygons)             | Phase 32                     | M1 built (2026-11-30)           |
| ND2 image      | Direct Nikon `.nd2` URL                                        | Phase 31                     | M1, M2; M3 part (2026-12-11)    |
| BigDataViewer  | BigDataViewer / BigStitcher `.xml` URL (HDF5, N5, OME-Zarr)    | Phase 38                     | M1–M3 built (2026-12-11)        |
| CZI image      | Direct Zeiss `.czi` URL                                        | Phase 39                     | M1–M4 built (2026-12-11)        |
| LIF image      | Direct Leica `.lif` URL                                        | Phase 40                     | M1 and M2 built (2026-12-11)    |
| PNG/JPEG image | Direct `.png`, `.jpg` or `.jpeg` URL                           | Phase 42                     | Built; large JPEGs 2026-12-11   |
| Collections    | A JSON list of datasets, opened with `collection=`             | Phase 20 (recorded from git) | Done (2026-11-14 to 2026-11-16) |

### Reference Datasets

- Xenium
  - URL:
    `https://mp33.cog.sanger.ac.uk/public/xenium/output-XETG00155__0033412__Sob23-BRA-0-FFPE-2-s30__20240829__110328`
  - Notes: Demo dataset; 1,414,155 cells
- Visium HD
  - URL:
    `https://mp33.cog.sanger.ac.uk/public/visiumhd/spaceranger401_count_50314_48d90238006ebffe73177a68c2b4f48f`
  - Notes: Space Ranger 4.0.1; 54,504 bins at 16 µm
- H5AD
  - URL: `https://mp33.cog.sanger.ac.uk/public/h5ad/pbmc3k.h5ad`
  - Notes: 32,080,465 bytes; Range and CORS enabled
- SpatialData (shapes)
  - URL:
    `https://webatlasdataprod.cog.sanger.ac.uk/public/visium_associated_xenium_io/a5652917-ebb4-4d4c-ba90-6e8845c6f370.sdata.zarr`
  - Notes: Visium CytAssist, Zarr v2; 4,992 circle spots; H&E images;
    consolidated metadata at `zmetadata`
- SpatialData (labels)
  - URL:
    `https://cellgeni.cog.sanger.ac.uk/vento/reproductivecellatlas/ovaries/spatialdata_xenium/AU14_S14_final.zarr`
  - Notes: spatialdata-io Xenium; table annotates `labels/xenium_segmentations`;
    73,579 cells × 480 genes; true scale 0.2125 µm per unit
- Atera
  - URL:
    `https://mp33.cog.sanger.ac.uk/public/test/50170325_WSI_KID_04_region1/50170325_WSI_KID_04_region1`
  - Notes: Human WTA kidney; 93,864 cells × 24,674 features (18,050 genes); 4
    morphology channels; 667 M transcripts
- Visium (H5AD)
  - URL:
    `https://cellxgene-census-public-us-west-2.s3.us-west-2.amazonaws.com/cell-census/2025-11-08/h5ads/60d5175f-f477-48b2-8396-ad76be2c3310.h5ad`
  - Notes: CELLxGENE Census copy of GEO GSM6592057 (Visium v1); 8.9 MB; 370
    spots under tissue of 4,992; 0.3236 µm/px from the spot grid
- Visium (Space Ranger)
  - URL: `https://ftp.ncbi.nlm.nih.gov/geo/samples/GSM6592nnn/GSM6592057/suppl/`
    through a manifest ([example](docs/dataset-manifest.md#standard-visium))
  - Notes: The same sample's GEO files, gzipped; same spots and scale as the
    H5AD
- MERSCOPE (vpt Baysor)
  - URL: `examples/bia/S-BIAD2376.json` (BIA S-BIAD2376 D082 region 0)
  - Notes: 3,003 cells × 499 genes; boundaries 0.8 MB; CC BY 4.0
- CosMx (legacy)
  - URL: `examples/biostudies/S-BSST1483.json` (BioStudies S-BSST1483 Run5654)
  - Notes: 27,427 cells × 960 genes in 19 FOVs; 54 MB count matrix, 31 MB
    polygons; 0.168 µm/px from the manifest; CC0
- AnnData Zarr
  - URL:
    `https://hindlimb.cog.sanger.ac.uk/datasets/20230412_multimodal/integrated/0.0.1/hindlimb-scrnaseq-integrated-anndata.zarr`
  - Notes: Zarr v2 without consolidated metadata; 125,955 cells; dense `/X`
    chunked by gene, so cell profiles are refused
- Collection
  - URL: `docs/collections/spcox.json`
  - Notes: 18 SPCOX Xenium sections (AnnData Zarr, each with an OME-Zarr image
    and label mask) and their snRNA-seq atlas; no licence

The nightly examples run loads the SpatialData (shapes) store through its
gallery manifest. The labels store, and the two zipped stores on the BioImage
Archive below, are tested by hand, and no smoke test covers SpatialData:

- `https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/898/S-BIAD2898/Files/460-plex/output-XETG00055__0027377__AT6-BRA-3-FO-4-S52-ii__20241031__140902_coarse.zarr.zip`:
  Xenium 460-plex, Zarr v3; 598,222 cells × 460 genes; `cell_boundaries`
  polygons (97 MB, stored); true scale 0.2125 µm per unit.
- `https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/146/S-BIAD2146/Files/STHELAR/sdata_slides/sdata_bone_marrow_s0.zarr.zip`:
  STHELAR bone marrow, Zarr v2 with no root `.zattrs`; 225,906 cells × 477
  genes; scanpy `rank_genes_groups` record arrays in `uns`; a flipped H&E
  image.

## Working Rules

The working rules are in [CLAUDE.md](CLAUDE.md), which Claude Code reads at
the start of every session: how the plan and the docs are kept, the
conventions for every task, the refactor rules, the definition of done, and
the gotchas that recur in this repository.
