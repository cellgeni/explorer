# Documentation

## Using The Viewer

- [Examples](../examples/README.md): public datasets from BioImage Archive,
  CELLxGENE, IDR, and other repositories, each a manifest that opens in the
  viewer.
- [User guide](./user-guide.md): loading data, navigation, genes, transcripts,
  annotations, ROI, embeddings, diagnostics, and shareable URLs.
- [UI reference](./ui-reference.md): every panel, control, default, interaction,
  and shareable URL parameter, with the component that renders it and the
  platforms that show it, one page per part of the interface.

## Hosting Data And Deploying

- [Host your own data](./host-your-own-data.md): which files to host for each
  source type, and how to serve data from your own computer.
- [Dataset manifest](./dataset-manifest.md): an optional `explorer.json` that
  declares the platform, points to renamed or moved files, and sets what the
  viewer shows on first load.
- [Dataset collections](./dataset-collections.md): a JSON file listing
  datasets to browse together, such as a study's sections, opened with
  `?collection=`.
- [S3/CORS hosting playbook](./s3-cors-playbook.md): CORS, byte-range, and
  caching rules for dataset buckets.
- [Image-only and GeoJSON](./image-only-and-geojson.md): direct image URLs and
  GeoJSON shape import/export.
- [TIFF tile-offset sidecars](./zchunkstore.md): the optional `.zchunkstore`,
  when it helps, and how to generate one with `scripts/make_zchunkstore.py`.
- [Large H5AD files](./h5ad-reference.md): how the viewer reads large H5AD
  files by range, and the optional `.h5ad.json` kerchunk reference or
  `.h5ad.icechunk` Icechunk repository: what they hold, how the viewer reads
  through them, and how to generate one with `scripts/make_h5ad_reference.py`.
- [Deploy to S3](./deploy-to-s3.md): getting the app from a release zip or a
  local build, and hosting it.

## How It Works

- [Architecture](./architecture.md): source layout, detection order, load
  pipeline, platform gating, coordinates, caching, and errors;
  [Workers](./architecture/workers.md) has every worker and the decode pools.
- Modalities, one page each with detection, every file read, the libraries
  used, the read path for each feature, source files, and known limitations:

  - Xenium
    - Input: XOA output folder
    - Detected by: `experiment.xenium`
    - Doc: [xenium.md](./modalities/xenium.md)
  - Atera
    - Input: Atera Onboard Analysis output folder
    - Detected by: `experiment.spatial`
    - Doc: [atera.md](./modalities/atera.md)
  - Visium
    - Input: Space Ranger `outs/` folder, or Visium `.h5ad`
    - Detected by: Positions, scale factors, and matrix; or `uns/spatial`
    - Doc: [visium.md](./modalities/visium.md)
  - Visium HD
    - Input: Space Ranger `outs/` folder
    - Detected by: `binned_outputs/square_*um` tiers
    - Doc: [visium-hd.md](./modalities/visium-hd.md)
  - MERSCOPE
    - Input: Vizgen MERSCOPE region folder
    - Detected by: `cell_by_gene.csv` and `cell_metadata.csv`
    - Doc: [merscope.md](./modalities/merscope.md)
  - CosMx
    - Input: AtoMx flat files of one run
    - Detected by: A flat file's name (`<run>_exprMat_file.csv` …), or a folder
      index listing one run
    - Doc: [cosmx.md](./modalities/cosmx.md)
  - H5AD
    - Input: `.h5ad` file URL, AnnData Zarr store, or Icechunk repository
      holding AnnData
    - Detected by: `.h5ad` suffix; `encoding-type: anndata` in the store's root
      metadata; AnnData at the repository's root
    - Doc: [h5ad.md](./modalities/h5ad.md)
  - SpatialData
    - Input: Zarr store root
    - Detected by: `spatialdata_attrs` in root metadata, or element groups in
      the consolidated metadata of a store without root attributes
    - Doc: [spatialdata.md](./modalities/spatialdata.md)
  - Image
    - Input: OME-TIFF, TIFF, QPTIFF, SVS, NDPI, ND2, CZI, LIF, BigDataViewer
      XML, PNG, JPEG, or OME-Zarr URL
    - Detected by: URL suffix or Zarr metadata
    - Doc: [image.md](./modalities/image.md), with a page per format's reader
      in [`modalities/image/`](./modalities/image/)

  Any of these can instead be described by a
  [dataset manifest](./dataset-manifest.md), which names the platform and
  files.

## Developing

- [Development](./development.md): setup, the checks CI runs, unit,
  end-to-end and accessibility tests, the Python console's package, and
  releases.
- [Profiling](./profiling.md): CPU profiles of the built app loading a
  dataset (`scripts/profile-load.mjs`), comparing two builds, and serving
  data locally with byte ranges, including a sparse mirror of a remote file
  (`scripts/range-server.mjs`).

## Design Decisions

- [Cell-feature matrix compatibility](./cell-feature-matrix-compatibility.md):
  native CSC Zarr first, `cell_feature_matrix.h5` as the fallback for older
  Xenium output.
- [Visium HD 2 µm strategy](./visium-hd-2um-strategy.md): building the 2 µm
  grid from filtered barcodes instead of the full positions file.

## Planning Records

[`PLAN.md`](../PLAN.md) in the repository root is the build plan: scope and
each phase's status. The working rules, commands and recurring gotchas are in
[`CLAUDE.md`](../CLAUDE.md). The plan's records are in [`plan/`](./plan/):
a file per phase or track with its tasks, decisions, results and open work,
plus architecture decisions, data contracts, and the engineering record. They
describe intent and history; the pages above describe current behaviour.
Finished records, such as the 2026-11-08 comparison of the plan with these
pages, are in [`plan/archive/`](./plan/archive/).

## Writing These Docs

- **Where things go.** The pages above say how the viewer works now, without
  dates, PR numbers or review issue IDs (the accessibility review's `ISS-`
  numbers). Intent, decisions and dated progress go in [`plan/`](./plan/). A
  current page that needs a decision's reason gives it in the text, or cites
  it as the code does, `plan 15, D14`, never a bare `D14`. Open work is an
  unchecked item (`- [ ]`) in the phase or track file it belongs to, most
  under Known Gaps; `npm run open-items` lists every one. A record that is
  finished goes in [`plan/archive/`](./plan/archive/).
- **An open item says what is left.** When part of it ships, cut that part
  from the item and record it, dated, as a ticked item under Closed Open Items
  (or, for a task, a `Done:` line under it); do not add "Since <date> …" to
  the open item. One gap is one item: before adding one, search the file for
  it, and extend that item instead. When an item closes, tick it and move it
  under Closed Open Items in the same file.
- **Large pages are split.** The [UI reference](./ui-reference.md) has a page
  per part of the interface, [Image sources](./modalities/image.md) a page per
  format, [Architecture](./architecture.md) a page for its
  [Workers](./architecture/workers.md), and the
  [optimization pass](./plan/phases/optimization-pass.md) a page per change.
  A new part, format or change gets a page of its own and a line in its index.
  A page over about 1,000 lines is a candidate for splitting: an agent reads
  the whole page to change one part of it.
- **Tables only for short cells.** Prettier pads every column of a table to
  its widest cell, so a longer cell rewrites every row and clashes with any
  other branch that touched the table. Use a table only when every cell is 80
  characters or fewer, such as a grid of names, numbers or ✓. Otherwise write
  a list with an item per row: ``- `name`: text`` for two columns, or the
  first column as the item and a nested `- Column: value` for each of the
  others.
- **Wrap prose by hand** at about 80 characters: Prettier keeps Markdown line
  breaks as written. Do not break a line inside a code span in a list item;
  Prettier never settles on it, and `npm run format:check` fails after
  `npm run format`.
- **Checks.** `npm run check:docs`, which CI runs, fails on a relative link to
  a missing file, a link to a heading that does not exist, and a table cell
  over 80 characters, in every Markdown file in the repository. On a current
  page (outside `plan/` and `PLAN.md`) it also fails on a repository path in
  backticks that does not exist, a code name in backticks (`useFoo`,
  `readTiff()`, `ImagePyramidLoader`, `loader.ts`) that is not in the source,
  and a review issue ID. A name from another program, such as a file format's
  element, goes in `EXTERNAL_NAMES` in `scripts/check-docs.ts`. Generated
  tables, such as the examples list, are left alone.
