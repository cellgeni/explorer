# Host Your Own Data

The viewer reads data directly from browser-accessible URLs. It supports Xenium
and Atera output folders, standard Visium and Visium HD Space Ranger output
folders, direct H5AD files (including Visium AnnData with `uns/spatial`),
SpatialData Zarr stores, and direct image URLs.

This page lists what to host. For exactly how each file is read, see the
modality docs: [Xenium](./modalities/xenium.md), [Atera](./modalities/atera.md),
[Standard Visium](./modalities/visium.md),
[Visium HD](./modalities/visium-hd.md), [H5AD](./modalities/h5ad.md),
[SpatialData](./modalities/spatialdata.md), and
[Image sources](./modalities/image.md).

Files can be renamed or moved: add a [dataset manifest](./dataset-manifest.md)
(`explorer.json`) that says where they are.

## HTTP Requirements

Large assets must support byte-range `GET` requests and CORS for the app origin.
AWS S3 and S3-compatible services such as Ceph RADOS Gateway (RGW) can work when
configured this way. See
[`docs/s3-cors-playbook.md`](./s3-cors-playbook.md) for the exact headers.

Important rules:

- Return `206 Partial Content` for `Range: bytes=0-0`.
- Send CORS headers on `403` and `404` responses too, or serve a folder index
  page, so missing files are reported as missing ("Dataset not found") rather
  than as network failures ("Request blocked"). See
  [Hosts that hide error responses](./s3-cors-playbook.md#hosts-that-hide-error-responses).
- Do not serve Parquet, TIFF, Zarr zip, OME-Zarr chunks, or HDF5 with transfer
  `Content-Encoding`.
- Keep object paths immutable when possible so browser/CDN caches stay useful.
- Allow `HEAD` requests. Platform detection, H5AD size checks, and the Parquet
  reader use them. A `HEAD` that gets no response (CORS rules that allow only
  `GET`) is sent again as a one-byte `GET`, but one refused with an error
  status, such as 405, makes detection skip that platform.

## Dataset Addresses

Enter the full address, starting with `https://` (or `http://`), a path on
the viewer's own server starting with `/`, or an [S3 address](#s3-addresses)
(`s3://bucket/key`). An address without its scheme, such as
`data.example.org/run-1`, is refused as "Not a web address" before anything
is requested.

A folder's address can end in a query string, such as a token or an Azure SAS
signature that grants the whole folder. Each file is then read at its own path
with that query after it: `…/run-1?token=abc` reads
`…/run-1/cells.parquet?token=abc`. A fragment (`#…`) is dropped. A presigned
URL signs a single object, so it opens a single file (an `.h5ad`, an image or a
zip), not a folder.

## S3 Addresses

A bucket's objects can be given as S3 addresses, `s3://bucket/key`, in the
address field, a link, a [manifest](./dataset-manifest.md#paths) or a
[collection](./dataset-collections.md#datasets). The viewer reads each at its
unsigned HTTPS address, so the bucket must allow public reads and browser
reads ([CORS](./s3-cors-playbook.md)) as for an HTTPS address, unless this
tab has [credentials for it](#private-buckets). Links, recent
datasets and the collection bar keep the S3 address and the settings it was
read with, never the HTTPS address in its place; an HTTPS address is never
taken for an S3 one, however it looks.

Beside the address field, an S3 address shows `S3 endpoint` with three
settings and the HTTPS address it reads:

- `Endpoint`: an S3-compatible endpoint, such as `https://cog.sanger.ac.uk`.
  Empty for Amazon S3. It must be `https://` (plain `http://` only for this
  computer, for a test store), with no user name, password, query or
  fragment. A path after the host is kept.
- `Region`: the bucket's region, `us-east-1` when empty. On Amazon it names
  the host, so a bucket in another region needs its own (the list offers
  Amazon's); another endpoint's region is only used to sign requests.
- `Addressing`: `Virtual-hosted` puts the bucket in the host
  (`bucket.host/key`), `Path-style` in the path (`host/bucket/key`).
  `Automatic` is virtual-hosted on Amazon and path style elsewhere. A bucket
  name with dots or capitals is read path style on Amazon, as its certificate
  covers one host label, and is refused virtual-hosted.

Examples:

- `s3://bucket/run/` with no settings reads
  `https://bucket.s3.us-east-1.amazonaws.com/run/`.
- `s3://bucket/a.h5ad` with `Region` `eu-west-2` reads
  `https://bucket.s3.eu-west-2.amazonaws.com/a.h5ad`.
- `s3://gbmspace/run/image.ome.zarr/` with `Endpoint`
  `https://cog.sanger.ac.uk` and `Virtual-hosted`, as Sanger names its
  buckets, reads `https://gbmspace.cog.sanger.ac.uk/run/image.ome.zarr/`. Its
  link is
  `#dataset=s3%3A%2F%2Fgbmspace%2Frun%2Fimage.ome.zarr%2F&s3Endpoint=https%3A%2F%2Fcog.sanger.ac.uk&s3Style=virtual`.

The key is written as in a URL: `%20` stands for a space, and a space, a plus
sign, capitals, repeated slashes and a trailing slash are kept as written;
the HTTPS address encodes each byte as S3 signs keys, so `+` is read as a
plus sign, not a space. Refused before any request, as the browser would read
another key or none: a `?` or `#` (write `%3F` and `%23`), `.` or `..` as a
folder name, a `%` that starts no escape, control characters, and bucket
names outside 3 to 255 letters, digits, dots, hyphens and underscores.

One query is taken: `?versionId=<id>` after an object's key reads that version
of the object, in a bucket with versioning, as
`s3://bucket/a.h5ad?versionId=3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY` does. The id
is written as in a URL (`%2F` for a slash). Any other query, or a version of a
folder, is refused. The version is the object's alone: an `.h5ad` file's
`.json` reference beside it is read at its current version, while the chunks
it names are read from the version given.

A dataset manifest or a collection can give its own settings for the S3
addresses it names, in an `s3` object
([Paths](./dataset-manifest.md#paths)), so a manifest on another host can
name a bucket on Sanger's endpoint without the link carrying it.

A changed setting is another place to read from: it applies when the address
is loaded again, and the settings a link carries apply to its S3 addresses
only. A link writes one set of settings; an address opened with others is
written as its HTTPS address.

### Private Buckets

A bucket that does not allow public reads can be read with your own
credentials. They are used in this browser tab only: the viewer has no server,
and nothing is sent anywhere but the bucket.

1. Put the S3 address in the field, with its `Endpoint`, `Region` and
   `Addressing`.
2. Open `Credentials for a private bucket` under `S3 endpoint`. Give the
   `Bucket` (filled in from the address), the `Access key ID` and the
   `Secret access key`, and for temporary credentials the `Session token`
   and, if you know it, when they end (`Credentials expire`).
3. Press `Use for s3://bucket on host (region)`, which names the one bucket,
   endpoint, addressing and region the credentials are used for, then
   `Load Dataset`.

How they are used:

- **One bucket.** The credentials sign reads of that bucket's objects, and its
  listing, at that endpoint and region only. A link, a manifest entry, a
  collection or a redirect never takes them to another bucket or host; a
  second bucket needs its own.
- **Signed one read at a time.** Each read is a presigned GET or HEAD
  (Signature Version 4, signed in the address's query, so no `Authorization`
  header), made in the tab just before it is sent. A presigned address lasts
  15 minutes, and never past `Credentials expire`, and is renewed a minute
  before it ends. Reads that a presigned address cannot serve are not tried
  another way: nothing is downloaded whole instead, and a redirect (a wrong
  region or endpoint) stops the read.
- **Kept in the tab only.** The credentials and the presigned addresses are in
  the tab's memory: never in storage, a link, Recent, the history, the log or
  an error. Reloading, another tab, or a copied link needs them again. The
  viewer's workers are given the bucket's address and ask the tab to sign each
  read; they never hold the keys.
- **Not cached.** A private bucket's reads are not kept in the file-range cache
  (IndexedDB), nor answered from a copy cached before without credentials.
- **Replace and Disconnect.** Each bucket with credentials is listed with
  `Replace` and `Disconnect`. Either closes the dataset, and any panel beside
  it, read with the old credentials, and the bucket's reads are refused,
  without being sent, until credentials are given for it again. A load that
  failed left nothing open, so replacing credentials after it closes nothing
  and says nothing; load the dataset again. `Clear Saved
Data` in Settings disconnects every bucket.

What the bucket and the credentials need:

- **CORS.** The bucket must allow the viewer's origin to `GET` and `HEAD` with
  the `Range` header, and expose `Content-Range`, `Content-Length` and `ETag`:
  DuckDB reads a Parquet file's size from `Content-Range`. For example, on
  Amazon S3:

  ```json
  [
    {
      "AllowedOrigins": ["https://viewer.example.org"],
      "AllowedMethods": ["GET", "HEAD"],
      "AllowedHeaders": ["Range"],
      "ExposeHeaders": ["Content-Range", "Content-Length", "ETag"],
      "MaxAgeSeconds": 3600
    }
  ]
  ```

- **Read-only, short-lived credentials.** `s3:GetObject` on the bucket, or on
  the prefix the datasets are under, is enough. `s3:ListBucket` is optional:
  with it a missing file answers 404, without it 403, which the viewer also
  takes for missing; folder listings (Browse Folder, Browse Store, Zarr groups
  without consolidated metadata) need it. Prefer temporary credentials (an AWS STS
  session, or your store's equivalent) limited to reading; never give keys
  that can write or delete.
- **The computer's clock.** Reads are dated by it; a store refuses a clock
  more than a few minutes out, and the viewer says so.
- **An origin of its own.** Give credentials only to a viewer served from an
  origin no other site shares: another page on a shared origin can script the
  viewer's tab (see [Shared Origins On github.io](#shared-origins-on-githubio)).

Not supported: a zero-byte Parquet file in a private bucket (DuckDB's size
check reads its first byte), and buckets that need `Authorization` headers
rather than presigned addresses.

## Shared Origins On github.io

Browsers keep `localStorage`, `sessionStorage`, IndexedDB and cookies per
origin, not per path. The hosted viewer at <https://cellgeni.github.io/explorer/>
shares the origin `https://cellgeni.github.io` with every other project page
under `cellgeni.github.io`. Any script on one of those pages can read what the
viewer keeps there, and the viewer can read what they keep:

- **What the viewer keeps.** Recent datasets (addresses with signatures and
  passwords left out), the Python console's input history, display choices, the
  IndexedDB cache of file ranges, and, in `sessionStorage` for the open tab, the
  signed addresses it opened ([Access Credentials In
  Addresses](./plan/decisions.md#412-access-credentials-in-addresses-review-2026-11-28)).
- **What follows.** Do not open datasets with signed addresses, give
  [private bucket](#private-buckets) credentials, or store anything else that
  is sensitive, from an origin that other pages share. A page
  on the same origin can also open the viewer in a window and script it. For
  private data, serve the viewer from an origin of its own: a custom domain for
  GitHub Pages, or a bucket and CDN as in
  [Deploy The React App To S3-Compatible Object Storage](./deploy-to-s3.md),
  ideally with the [Content Security Policy](./deploy-to-s3.md#content-security-policy)
  there.
- **Clearing.** Settings > Clear Saved Data deletes the viewer's own keys and
  cache, one by one. It never clears all of `localStorage`, so other pages'
  data on the origin is left alone.

## Serve Data From Your Computer

A small file server such as rclone or `npx http-server` can serve data from your
own computer over plain `http://`. Whether the viewer can read it depends on
where the viewer itself is loaded from. This section was checked with Chrome 157
and WebKit, Safari's engine, in November 2026. Other browsers were not tested.

### Serve The Viewer With The Data

This setup works in every browser. Serve a
[release zip](./deploy-to-s3.md#use-a-release-build) and your data from the same server. The
viewer and the data then share an origin, so no CORS headers or browser
permissions are needed:

```sh
unzip explorer-vX.Y.Z.zip -d /path/to/data
npx http-server /path/to/data -a 127.0.0.1 -c-1
```

Then open
`http://127.0.0.1:8080/explorer-vX.Y.Z/?dataset=http://127.0.0.1:8080/sample.h5ad`,
or open `http://127.0.0.1:8080/explorer-vX.Y.Z/` and paste the dataset address.
The server still has to answer byte-range requests (see
[File servers](#file-servers)).

### Use The Hosted Viewer With Local Data

The hosted viewer at <https://cellgeni.github.io/explorer/> is served over
HTTPS, and browsers restrict what an HTTPS page can read from `http://`
addresses:

- This computer: `http://localhost`, `http://127.0.0.1`
  - Chrome: Asks to let the site access other apps and services on this device.
    Allow it and the data loads. If you blocked it, allow **Apps on device** in
    the site settings next to the address bar, then reload.
  - Safari: Blocked
- The local network, such as `http://192.168.1.20`
  - Chrome: Asks for **Local network** access. Even with it, reads made by the
    viewer's background workers fail, so a dataset may load only partly or not
    at all.
  - Safari: Blocked
- Any other `http://` address
  - Chrome: Blocked as mixed content
  - Safari: Blocked

When a read is blocked, usually reported as "Request blocked", the error says
which of these cases applies. The server must also send CORS headers (see
[File servers](#file-servers)), or Chrome reports the same error after the
permission is allowed.

For data on another machine, such as a cluster node, forward its port over SSH.
The data is then on this computer as far as the browser can tell, so Chrome
can read it after asking:

```sh
ssh -L 8080:localhost:8080 user@node
```

Then use `http://localhost:8080/...` as the dataset address. On Safari, serve
the viewer with the data instead, or serve the data over HTTPS.

### File Servers

The server must answer `Range` requests with `206 Partial Content` and allow
`HEAD`. Unless it also serves the viewer, it must send
`Access-Control-Allow-Origin`.

- rclone
  - Command: `rclone serve http /path/to/data --allow-origin '*' -L`
  - Notes: Without `-L` it skips symbolic links. It caches folder listings for 5
    minutes, so files added after it starts answer 404 until then: restart it or
    lower `--dir-cache-time`. It can also serve a remote, such as
    `remote:bucket/path`.
- http-server
  - Command: `npx http-server /path/to/data --cors -c-1 -a 127.0.0.1`
  - Notes: By default it tells the browser to cache files for an hour, so a
    rewritten file keeps its old bytes; `-c-1` turns that off.
- serve
  - Command: `npx serve /path/to/data --cors --symlinks -l tcp://127.0.0.1:3000`
  - Notes: Without `--symlinks` it answers 404 for symbolic links.
- Python `http.server`
  - Command: Does not work
  - Notes: It ignores `Range` and always sends the whole file, and has no option
    for CORS headers. This includes running it through `uv` or `uvx`.
- `scripts/range-server.mjs`
  - Command: `node scripts/range-server.mjs /path/to/data --port 4199`
  - Notes: This repository's test server. See [Serve data
    locally](./profiling.md#serve-data-locally).

With these flags, all of them send CORS headers on `404` responses too, so a
missing file is reported as missing. None of them expose `Content-Range` to the
browser, and the viewer does not need it.

`--cors` and `--allow-origin '*'` let any website open in your browser read the
served folder while the server runs. Serve only the data folder, and stop the
server when you are done. rclone listens only on this computer by default; the
`-a` and `-l` options above do the same for http-server and serve, which
otherwise listen on every network interface.

## Host Your Own Xenium Data

At minimum, host a Xenium output folder with:

- `experiment.xenium`, or an `explorer.json` dataset manifest with
  `"platform": "xenium"`
- `cells.parquet`
- `cell_feature_matrix.zarr.zip` or `cell_feature_matrix.h5` for gene expression

For interactive ROI gene statistics, prefer `cell_feature_matrix.zarr.zip` files
with `cell_features/csc/*` arrays. Older XOA output falls back to
`cell_feature_matrix.h5`; see
[`docs/cell-feature-matrix-compatibility.md`](./cell-feature-matrix-compatibility.md).
A run with `cell_feature_matrix.h5` alone opens with a dataset manifest that
declares the Zarr matrix absent; its first gene then reads the whole H5 (see
[Runs without the Zarr matrix](./modalities/xenium.md#runs-without-the-zarr-matrix)).

Optional but supported Xenium files include:

- `cell_boundaries.parquet`
- `nucleus_boundaries.parquet` for the `Nucleus boundaries` overlay
- `transcripts.parquet` for exact transcript metadata such as transcript ID,
  cell ID, QV, nucleus overlap, gene/control status, exact fallback reads, ROI
  transcript export, and selected-cell transcript z-axis distributions
- `transcripts.zarr.zip` for native low/medium zoom transcript density,
  aggregate count squares, and preferred exact transcript grid reads
- `analysis.zarr.zip`
- `analysis/umap/gene_expression_2_components/projection.csv`
- `analysis/tsne/gene_expression_2_components/projection.csv`
- `gene_panel.json` for the gene list (otherwise gene names come from
  `transcripts.zarr.zip`)
- `morphology.ome.tif`, `morphology_mip.ome.tif`, or morphology focus TIFFs,
  as listed in `experiment.xenium`. The app prefers MIP, then focus, then
  morphology, and opens the first that is in the folder listing and opens
  without error; a notice in Diagnostics names any it passed over
- Optional `.zchunkstore` tile-offset sidecars next to the morphology TIFFs,
  which save a few requests when opening them. XOA does not write them and
  they are not needed; see [TIFF tile-offset sidecars](./zchunkstore.md)

`metrics_summary.csv` is optional: the info drawer's Run metrics shows it.
Not read: `analysis/clustering/*` CSVs and `cells.zarr.zip`.

Expect Range validation for optional workflows too, including
`transcripts.parquet`, `transcripts.zarr.zip`, `cell_feature_matrix.zarr.zip`,
`cell_feature_matrix.h5`, OME-TIFFs, and analysis files when those workflows are
used.

## Host Your Own Atera Data

Host the Atera Onboard Analysis output folder as written by the instrument.
The viewer needs:

- `experiment.spatial`, or an `explorer.json` dataset manifest with
  `"platform": "atera"`
- `cell_feature_matrix.zarr.zip` (cells, clusters, cell types, UMAP, and cell
  and ROI expression profiles)
- `csc_cell_feature_matrix.zarr.zip` (selected-gene overlays)
- `cells.zarr.zip` (cell and nucleus boundaries)
- the `morphology_2d/` folder with every `ch000N_*.ome.tif`: each file's
  OME-XML names the others, and the viewer opens them as one multichannel
  image
- for the Transcripts section, `binned_transcripts.zarr.zip` (selected-gene
  density) and `transcripts.zarr.zip` (exact points); without them the
  section reports transcripts as unavailable

Paths listed in `experiment.spatial` (`explorer_files`,
`images.morphology_2d_filepath`) are followed, so files can stay where the
instrument put them. A dataset manifest can relocate any of them; see
[Dataset manifest](./dataset-manifest.md#atera).

Not read, so they can be left out of a hosted copy: `diffexp_genes/`, the
HTML summaries, and `overview_scan.png`. `morphology_3d/` is read only when
the 3D DAPI stack is chosen under Image › `Morphology`; it is the largest file
in the bundle, and leaving it out removes that choice.

All the zips and OME-TIFFs need byte-range support. Keep the zips stored as
written; do not recompress them.

The whole output folder can also be hosted as one zip, such as
`<run>_outs.zip`, and opened by its URL. The zip must store its files without
compression, since the viewer reads them in place by byte range:

```bash
zip -0 -r run_outs.zip outs
```

`experiment.spatial` can be at the top of the zip or in a folder inside it.
The zip needs byte-range support like the files above. See
[Zipped runs](./modalities/atera.md#zipped-runs). A Xenium output folder
zipped the same way (`zip -0 -r`) opens too, its `explorer.json` read if it
has one.

## Host Your Own Standard Visium Data

Standard Visium means Visium v1 or v2 (CytAssist) with 55 µm spots, processed
by `spaceranger count`. Host the `outs/` folder with:

- `spatial/tissue_positions.csv` (Space Ranger 2.0+), or
  `spatial/tissue_positions_list.csv` (1.x, no header row)
- `spatial/scalefactors_json.json`
- `filtered_feature_bc_matrix.h5` (up to 300 MiB; it is read whole), or the
  MEX folder `filtered_feature_bc_matrix/` with `matrix.mtx.gz`,
  `barcodes.tsv.gz`, and `features.tsv.gz`

Detection needs all three to answer `HEAD`. Recommended:

- `spatial/tissue_hires_image.png` and `spatial/tissue_lowres_image.png` for the
  tissue image. Each needs its `tissue_*_scalef` in the scale factors.
- The full-resolution microscope image Space Ranger was given, as a TIFF
  (pyramidal for a large one), named in a manifest's `fullresImage`, for
  `Full resolution` under `Tissue image`.
- `analysis/clustering/gene_expression_graphclust/clusters.csv` (or the 1.x
  `analysis/clustering/graphclust/clusters.csv`) for the `graphclust`
  annotation set.
- `analysis/umap/…/projection.csv`, `analysis/tsne/…/projection.csv`, and
  `analysis/pca/…/projection.csv` for embedding views.

Nothing else in `outs/` is read: leave out the BAM files, `molecule_info.h5`,
the raw matrices, the filtered MEX folder when the `.h5` is there, and the
`.cloupe` file. Every file is read
with a plain `GET`, so byte-range support is not required, and `.gz` copies of
any file work when a [dataset manifest](./dataset-manifest.md#standard-visium)
names them. That is how a GEO sample's supplementary files load in place.

An AnnData `.h5ad` with `uns/spatial/<library>`, as written by scanpy
`read_visium`, squidpy, or CELLxGENE, loads as standard Visium too; host it as
described in [Host your own H5AD data](#host-your-own-h5ad-data). Keep
`obsm/spatial` in full-resolution pixels, `uns/spatial/<library>/scalefactors`,
and the `hires` or `lowres` image under `uns/spatial/<library>/images`. Include
`obs/array_row` and `obs/array_col` so the scale can be fitted from the spot
grid; without them it is estimated from spot spacing. With several libraries,
add an obs column holding each spot's library name (`library_id`, or any label
column such as `spaceranger_id` whose values are the `uns/spatial` keys): the
viewer shows one library at a time and can split the file into a collection of
its libraries.

See [Standard Visium](./modalities/visium.md) for how each file is read.

## Host Your Own MERSCOPE Data

Host one MERSCOPE region folder (`region_0/` and so on) with:

- `cell_by_gene.csv` (up to 300 MiB; it is read whole)
- `cell_metadata.csv` (up to 300 MiB), with `center_x` and `center_y` in
  micrometres

Detection needs both to answer `HEAD`. Recommended:

- `cell_boundaries.parquet` for cell outlines. It is read whole: files up to
  100 MiB load with the dataset, larger ones when `Cell boundaries` is turned
  on.
- The run's `.vzg` for the image. It is read by byte range (central
  directory, then one stain and plane's pyramid, read whole), so the host
  must answer `Range` with `206`. Name it in the manifest (`files.vzg`) unless
  the folder's index page lists it.
- `detected_transcripts.csv` for the Transcripts section. It is read whole
  the first time the section asks for it, up to 300 MiB and 5,000,000
  transcripts; a larger file shows none.

The viewer does not read the `images/` mosaics, so they can be left out. The
tables, boundaries and transcripts are read with a plain `GET`. A vpt re-segmentation
(`cellpose_*` or `baysor_*` files) or a GEO deposit (prefixed, gzipped files)
needs a [dataset manifest](./dataset-manifest.md#merscope) that names its
files.

See [MERSCOPE](./modalities/merscope.md) for how each file is read.

## Host Your Own CosMx Data

Host one run's AtoMx flat files together, under their exported names
(`<run>` is the run or slide name), plain or gzipped:

- `<run>_exprMat_file.csv` and `<run>_metadata_file.csv` (required; each is
  streamed whole, up to 1 GiB of text)
- `<run>-polygons.csv` for cell outlines. It is read whole: files up to
  100 MiB load with the dataset, larger ones when `Cell boundaries` is turned
  on.
- `<run>_fov_positions_file.csv`, whose millimetre columns (AtoMx 1.3+) give
  the pixel size.

Open the run by the address of its count matrix (or any of its files): the
others are found beside it. A folder whose index page lists one run opens
from the folder's address. Legacy exports record no pixel size; add a
[dataset manifest](./dataset-manifest.md#cosmx) with
`options.micronsPerPixel` (the run's ReadMe gives it) to show micrometres.
The files are read with a plain `GET`, so no byte-range support is needed.
The transcripts (`<run>_tx_file.csv`) are not read, so they can be left out.

See [CosMx](./modalities/cosmx.md) for how each file is read.

## Host Your Own Visium HD Data

Host the Space Ranger output directory, usually the `outs/` folder. The app
detects Visium HD from binned output tiers under `binned_outputs/square_*um`.

For each binned tier you want selectable, include all three of:

- `binned_outputs/square_016um/spatial/tissue_positions.parquet`
- `binned_outputs/square_016um/spatial/scalefactors_json.json`
- `binned_outputs/square_016um/filtered_feature_bc_matrix.h5`

Use the matching `square_008um` path for 8 µm. For 2 µm, host
`binned_outputs/square_002um/filtered_feature_bc_matrix/barcodes.tsv.gz` in
place of its `tissue_positions.parquet`, which is not read: at 171 MB on the
reference dataset it can be left out. A tier is offered only when its three
files answer a `HEAD` request. The app reads 16 µm and 8 µm positions directly;
when 8 µm is present, loading 16 µm also reads the 8 µm positions to derive
the grid. The 2 µm grid comes from the 8 µm (or 16 µm) tier, or, with only a
2 µm tier, from the spot transform in `feature_slice.h5`, which that dataset
then needs.

Strongly recommended:

- Root `feature_slice.h5`. Selected-gene overlays require it; there is no
  fallback to the filtered matrix.
- `filtered_feature_bc_matrix/features.tsv.gz` in the default tier for the
  gene list.

Optional but supported Visium HD files include:

- Root `barcode_mappings.parquet` for bin-to-cell assignment and
  segmented-cell expression profiles.
- `spatial/tissue_hires_image.png` in each tier for the tissue underlay;
  `tissue_lowres_image.png` is drawn instead when the high-res PNG is missing.
- Binned `analysis/umap/gene_expression_2_components/projection.csv` (or root
  `analysis/…`) for embedding views.
- Binned `analysis/clustering/<clustering>/clusters.csv` in the 8 µm and
  16 µm tiers, as Space Ranger writes them, for annotation sets
  (`gene_expression_graphclust` and `gene_expression_kmeans_{2..10}_clusters`).
- Segmented outputs under `segmented_outputs/`:
  `cell_segmentations.geojson`, `nucleus_segmentations.geojson`,
  `nucleus_instance_mask.tiff`,
  `graphclust_annotated_cell_segmentations.geojson`, and
  `graphclust_annotated_nucleus_segmentations.geojson`. The graphclust files
  are used only when the plain GeoJSON is missing; the nucleus mask only when
  neither nucleus GeoJSON exists.

Visium HD does not provide Xenium-style transcript records, so there is no
Transcripts section.

## Host Your Own H5AD Data

The app can load a direct AnnData `.h5ad` file URL. Enter the full file URL in
`Dataset or image URL`, for example:

```text
https://bucket.example/path/to/sample.h5ad
```

The H5AD reader requires:

- `/obs` with a readable dataframe index for cell IDs.
- `/var` with a readable dataframe index. A `gene_symbols`, `gene_symbol`,
  `feature_name`, or `name` column, plain or categorical, replaces the index as
  the gene name, and the index stays searchable as an alias.
- `/obsm` with an `n_obs x 2+` coordinate matrix. The first of `X_spatial`,
  `spatial`, `X_umap`, `umap`, `X_tsne`, `X_tSNE`, `tsne`, `X_pca` is used for
  positions, and every value must be finite. A third column of `X_spatial`
  or `spatial` places cells in 3D: write it as each cell's z in micrometres,
  such as its section's depth in a block of registered serial sections
  (`adata.obsm["spatial"] = np.column_stack([xy, z])`).
- Sections combined in one table open one at a time, side by side or
  stacked in 3D when an obs column names each row's section (`section`,
  `sample`, `library_id`, ...) and, for the stack, a numeric `z_um` column
  holds each section's depth: open the table with `collection=` (see
  [Sections Of One Table](./dataset-collections.md#sections-of-one-table)).
- `/X` as either a dense `n_obs x n_vars` dataset or a sparse group with
  `data`, `indices`, `indptr`, and a `shape` attribute. Groups with
  `encoding-type = csc_matrix` are read as CSC; all others as CSR.

`/varm` and `/obsp` are not read, `/layers` and `/raw` only when an
expression matrix in them is chosen (see
[Other Expression Matrices](./modalities/h5ad.md#other-expression-matrices)),
and `/uns` only for the Visium layout in `uns/spatial` (see
[Host your own standard Visium data](#host-your-own-standard-visium-data)).
See [H5AD](./modalities/h5ad.md) for details.

Supported H5AD views:

- Cell rendering as pickable points from spatial or embedding coordinates.
- Embedding view options from numeric 2D `/obsm/*` matrices such as
  `/obsm/X_umap`, `/obsm/X_tsne`, and `/obsm/X_pca`.
- Categorical and string `obs` columns as annotation labels.
- Numeric `obs` columns as per-cell values in the Cell card and as `Metadata`
  colour tracks.
- Selected-gene expression coloring, selected-cell gene profile, and ROI gene
  summaries from `/X`.

H5AD files do not provide Xenium transcript records, morphology images, or cell
boundary polygons by default, so those controls are disabled or unavailable for
H5AD datasets. A Visium H5AD is the exception: it shows its tissue image and
spot outlines.

For hosted H5AD files, use the same CORS and byte-range rules listed above.
Files up to 64 MiB are downloaded whole (no byte ranges) and opened
client-side with `h5wasm`; larger ones are read by range, so only the groups
the viewer shows are fetched, whatever their size. A host without byte-range
support gets files up to 300 MiB downloaded whole, and `Diagnose Dataset`
gives such a file a warning rather than a failure. Over 300 MiB, when the file
cannot be read by range (for example the host hides its size), the viewer uses
a sibling kerchunk reference JSON at the H5AD URL plus `.json`, or an Icechunk
repository at the H5AD URL plus `.icechunk`; for example:

```text
https://bucket.example/path/to/sample.h5ad
https://bucket.example/path/to/sample.h5ad.json
https://bucket.example/path/to/sample.h5ad.icechunk/   (instead of the .json)
```

Generate either with `scripts/make_h5ad_reference.py` (VirtualiZarr; see
[Large H5AD files](./h5ad-reference.md)), then host them with CORS and
byte-range support.
The app probes the H5AD size first and reads the file by range; only when
that fails and the file exceeds 300 MiB does it open the JSON with Zarrita
`ReferenceStore`, or the repository with `icechunk-js`, and lazily read the
referenced HDF5 chunks. Chunk references are always
redirected to the H5AD URL, so the URL stored inside the reference does not
matter. AnnData written straight into an Icechunk repository opens from its
`.icechunk` URL; see [AnnData in Icechunk](./modalities/h5ad.md#anndata-in-icechunk).
All-gene reads (selected-cell profile, ROI gene stats) depend on the layout
of `/X` when it is read per request, through a reference or by range in a
file over 300 MiB whose `/X` decodes to more than 300 MiB. A CSR `/X` reads
the selected cells' rows, and a dense one the chunks that hold them (refused
when one cell's chunks hold over 256 MiB of values). A CSC `/X` cannot: every
gene's column would be read. See
[How The Viewer Uses It](./h5ad-reference.md#how-the-viewer-uses-it) and
[Choosing CSR Or CSC](./h5ad-reference.md#choosing-csr-or-csc).

Reference hosted fixture:

```text
https://mp33.cog.sanger.ac.uk/public/h5ad/pbmc3k.h5ad
```

## Host Your Own SpatialData Data

The app can load a [SpatialData](https://spatialdata.scverse.org/) Zarr store
written by `spatialdata` (Zarr v2 or v3). Enter the store root URL in
`Dataset or image URL`, for example:

```text
https://bucket.example/path/to/sample.sdata.zarr
```

A store zipped into one file (`sample.zarr.zip`, with the store at the top of
the zip or in one folder inside it) can be entered the same way. Zip entries
are read by byte range, so storing them uncompressed (`zip -0`, or
`zipfile.ZIP_STORED`) lets the app read GeoParquet shapes in parts; deflated
entries are downloaded whole.

The store is detected from `spatialdata_attrs` in the root `.zattrs` or
`zarr.json`, or, for a store from an early spatialdata version that wrote no
root attributes, from the element groups its consolidated metadata lists. It
must be written with consolidated metadata (`zmetadata`,
`.zmetadata`, or `consolidated_metadata` in the root `zarr.json`), which
`spatialdata` does by default. The browser cannot list object-store prefixes,
so the consolidated metadata is how the app finds elements. Re-consolidate with
`sdata.write(path, consolidate_metadata=True)` or
`zarr.consolidate_metadata(path)` if the store was edited in place.

What the app reads:

- One coordinate system. Systems are ranked by how many of the table's
  annotated elements they hold, then whether they hold an image, then their
  total element count, then whether they are named `global`. The choice appears
  in the activity log; pick another one in the info drawer's View options.
- One AnnData table: the first annotating a shapes element through `region`,
  `region_key`, and `instance_key`, else one annotating labels, else the first
  table. `X`, `obs`, `var`, and `obsm` are read the same way as H5AD: dense,
  CSR, or CSC matrices, categorical annotations, and `obsm` embeddings.
- Shapes from GeoParquet `shapes/<name>/shapes.parquet`. Table rows are placed
  at the centroid of their annotated circle or polygon, and those shapes are
  drawn as cell boundaries. When the annotated shapes are circles (for example
  Xenium `cell_circles`), a polygon element named like `cell_boundaries` that
  shares the same index is drawn instead.
- Labels (segmentation masks) annotated by the table. Rows are placed at their
  `obsm` spatial coordinates, read as label-pixel positions and mapped through
  the labels transform. A table without them has its rows placed at the
  centroids of their labels, read from a level of at most 32 million pixels
  when the store opens. The View options' `Cells from` can instead place and
  outline them by a shapes element in the same coordinate system, matching the
  table's instance ids to the shapes' index. Cell outlines are traced from the label pixels of the
  visible area when you zoom in below `Boundary limit`. Label ids come from the
  `instance_key` column when it holds integers, otherwise from an integer `obs`
  column named like `cell_labels`.
- Shapes named like `nucleus_boundaries` that no table annotates, drawn
  behind the `Nucleus boundaries` checkbox and matched to cells through the
  instance ids they share with the cell shapes (or the table's cell ids).
  The file is read whole the first time nuclei are shown.
- One image element, as an OME-Zarr pyramid. The finest image is shown by
  default; pick another one in View options. Scale, translation, flips,
  x/y swaps, rotation, and shear are applied, and the image is drawn turned
  in place; only an affine that collapses the plane is skipped.
  Native RGB (H&E) images, including three-channel 8-bit images with
  SpatialData's default channel labels `0`, `1`, `2`, keep their full 0-255
  display window instead of per-channel auto contrast. Chunks larger than 512
  pixels are split into smaller tiles.

Units: the viewer works in micrometers. The app uses the axis units the store
declares for the coordinate system. spatialdata-io stores usually declare none
(`unit`), so the app estimates the scale from Xenium-style `cell_area` against
segmentation areas, from the Visium 100 µm spot pitch (tables with `array_row`
and `array_col`), or from Visium HD `square_NNNum` bin names. When nothing
applies, distances are labelled as units. The `µm per unit` field in the
View options overrides the scale, for example `0.2125` for Xenium morphology
pixels. The coordinate system, image, and scale are kept in the shareable URL
(`sdCs`, `sdImage`, `sdUm`).

Not yet shown: `points` (transcripts) and more than one image at a time.

Large shapes elements are read whole through the browser Parquet reader, and
Zarr chunks (matrix, obs, and image) are cached in memory (up to 256 MiB) so
switching genes does not refetch them. Serve the store with the same CORS and
byte-range rules listed above. Object stores that answer missing keys with
`403` are supported. At the first data chunk that answers `403`, the viewer
asks the host for a key that cannot exist; when that answers `403` too, chunks
that answer `403` are read as missing, like `404`s, and a notice over the view
says so. When it answers `404`, a chunk's `403` means the object is not
public, and the load fails.

Missing chunks: zarr-python 3 does not write chunks that hold only the fill
value (`write_empty_chunks=False`), and Zarr reads a missing chunk as the
array fill value. A partly uploaded store reads the same way, with fill
values in place of the missing data, so `Data access notes` under ⓘ list
every chunk read as missing. To write every chunk, wrap the write in
`zarr.config.set({"array.write_empty_chunks": True})`. The app fails with
`Store objects missing or unreadable` when a string array or a required array
cannot be read, and skips optional `obs` columns whose chunks are refused. `Diagnose Dataset` checks up to 2,000 table chunks:
all of them in a smaller table; in a larger one each array's first and last,
then string arrays, then the rest spread evenly (200, read through the
repository, for an Icechunk store), one chunk of the image and of each labels
region in the view the app loads, and the `shapes.parquet` files drawn as
cells or nuclei. In a zipped store it checks every table, image, and labels
chunk against the zip's directory. A bucket that lets the browser list it
(S3 ListObjectsV2), or a server with index pages, has every table chunk and
every image and labels chunk checked against its folder listings as well,
since a listing shows which chunks are there; the sampled chunks are still
requested, because a listed chunk can be refused (a Sanger bucket answers
403 for one uploaded but not yet public).

## Host Your Own Image-Only Data

Enter a direct image URL in `Dataset or image URL`. Supported URL forms are:

- `.ome.tif`, `.ome.tiff`, `.tif`, and `.tiff`
- `.qptiff` and `.qptif`, as written by Akoya scanners
- `.svs`, as written by Aperio and Leica scanners
- `.ome.zarr`, `.zarr`, `zarr.json`, and `.zattrs`
- `.ndpi`, as written by Hamamatsu NanoZoomer scanners
- `.nd2`, as written by Nikon NIS-Elements
- `.czi`, as written by Zeiss ZEN
- `.lif`, as written by Leica LAS X and LAS AF
- `.png`, `.jpg`, `.jpeg` and `.jfif`
- `.xml`, a BigDataViewer or BigStitcher dataset, with the HDF5 file (or
  partition files), N5 folder or OME-Zarr images it names on the same host; or the `.h5`, with its `.xml`
  of the same name beside it (without it, the voxel size is unknown)

TIFF includes ImageJ hyperstacks, whose description gives their channels and
slices.

OME-TIFF and TIFF assets should be tiled, with pyramid levels stored as
`SubIFDs`. Stripped TIFFs open too, but they are read in bands of whole rows,
and without a pyramid every band is read to show the whole image. QPTIFF,
SVS, NDPI, and ND2 files can be hosted unchanged, except ND2 files saved with lossy compression (or with lossless compression and
frames over 128 MB), which need converting to pyramidal OME-TIFF. CZI files
can be hosted unchanged, uncompressed or JPEG, JPEG XR, LZW or Zstandard,
stacks and mosaics (Axioscan slides among them) alike; a mosaic saved with
ZEN's pyramid opens zoomed out from it. A large stack converted to OME-Zarr
with `bioformats2raw` gets the reduced levels its 3D view reads instead of
every plane. LIF files can be hosted as LAS X saves
them; images of floating-point or 32-bit samples (FLIM results) are left
out. A slide-sized LIF image opens, but its file has no reduced levels and
the viewer makes them from every row, so the whole image is read before it
is shown whole; as pyramidal OME-TIFF or OME-Zarr it is shown at once. PNG and JPEG files can be
hosted as saved, without `Range` support, since they are read whole; one
that decodes to more than 256 MiB (about 9,400 pixels square in RGB) needs
converting to pyramidal OME-TIFF to be seen at full resolution (a baseline
JPEG that large is shown at an eighth of its size; a PNG is refused), and
the scale bar shows 1 µm per pixel.
BigDataViewer datasets can be hosted as saved, the `.xml` beside its `.h5`;
an XML that names its HDF5 file by a path on the writing computer is read
with the file of that name beside it. Datasets stored as N5 (`bdv.n5`,
`bdv.n5.cloud`) can be hosted as saved too, the folder beside the XML, raw,
gzip or Zstandard, and so can BigStitcher's OME-Zarr (`bdv.multimg.zarr`) in
Zarr v2; MoBIE's `bdv.ome.zarr` datasets are not read. OME-Zarr sources must expose
OME multiscales metadata. See
[Image-only and GeoJSON](./image-only-and-geojson.md#supported-image-urls).

Image-only sources do not need transcriptomics files. The app disables genes,
transcripts, cell details, and Magic Lens, but keeps image channels, ROI drawing,
and GeoJSON shape annotation import/export available.

## Quick Validation

Use the app's `Diagnose Dataset` button against the hosted source before sharing
the link. For an image-only dataset it reads a TIFF, QPTIFF, SVS, NDPI, ND2, CZI or LIF file
by a one-byte Range request, as its tiles are read, a BigDataViewer dataset's
XML and then its HDF5 file (an N5 folder's `attributes.json`, an OME-Zarr
view's `.zattrs`) the same way, an OME-Zarr image's multiscale
metadata, and checks that a PNG or JPEG file answers `HEAD`. For command-line validation, run a one-byte Range check against a key
large file. This example checks Xenium `cells.parquet`; substitute a Visium HD
positions Parquet, H5AD file, SpatialData `shapes.parquet`, image TIFF, or
other large asset for other source types:

```sh
curl -r 0-0 -i https://bucket.example/path/to/output/cells.parquet
```

The response should be `206 Partial Content` and include `Content-Range`.
