# Deploy The React App To S3-Compatible Object Storage

This project builds to a static Vite app. There is no server-side application to
deploy: the browser downloads the React bundle, workers, and WASM assets from
`dist/`, then reads Xenium, Visium HD, H5AD, SpatialData, or image-only sources
directly from the URLs entered in the UI or restored from the shareable URL hash.

Use this guide for the app bucket or object-store prefix. It applies to AWS S3
and S3-compatible services such as Ceph RADOS Gateway (RGW). Dataset buckets
still need the byte-range and CORS rules in
[S3/CORS Hosting Playbook](./s3-cors-playbook.md).

## Recommended Shape

- Host the app build from an S3 or S3-compatible bucket.
- Put a CDN or HTTPS reverse proxy in front of that bucket for TLS, custom
  headers, and caching. On AWS this is usually CloudFront; for Ceph RGW this may
  be an institutional CDN, nginx, HAProxy, or another edge service.
- Keep spatial data and image sources in a separate bucket or prefix so deploys
  cannot delete large dataset objects by accident.
- A release zip works at the distribution root or any subpath. A local build
  works at the distribution root unless you build it with a Vite `base` path.

An edge layer is recommended because the production app should send the same
cross-origin isolation headers used by the Vite dev and preview servers, so
production behaves like the setup that was tested:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

The current build does not depend on cross-origin isolation (DuckDB-WASM uses
its non-threaded bundles, and the only `SharedArrayBuffer` is the one that lets
the Python console's `Stop` interrupt Python instead of restarting it), so the
app still works without these headers. Sending them keeps production identical
to the dev and preview servers and keeps the option open for threaded WASM
later.

AWS S3 static website hosting alone cannot attach those arbitrary response
headers. Some S3-compatible gateways can add headers directly, but the edge
layer is still the most portable place to manage them.

## Use A Release Build

Each [GitHub release](https://github.com/cellgeni/explorer/releases) has the
built app attached as `explorer-<tag>.zip`. It was type-checked, unit-tested,
and smoke-tested before upload, and its asset paths are relative, so it can be
served from the distribution root or any subpath without rebuilding:

```sh
TAG=v0.1.0
curl -LO "https://github.com/cellgeni/explorer/releases/download/$TAG/explorer-$TAG.zip"
unzip "explorer-$TAG.zip"
```

`explorer-$TAG/version.json` records the tag and commit, and so do the
app's `index.html` (`build-release` and `build-commit` meta tags) and the foot
of `Help` ("Release v0.1.0, build 0123456"). Use the `explorer-$TAG/` folder
wherever the steps below use `dist/`, and skip [Build Locally](#build-locally).

A release build's `Help` links and its start screen's example gallery are not
pinned to its tag: they read the documentation and `examples/index.json` on
`main`, as the hosted app does, so fixes to the docs and examples reach copies
already deployed. To serve your own gallery instead, build locally with
`VITE_EXAMPLES_INDEX_URL` set.

## Build Locally

Use Node.js 26, the version CI uses, as in the
[README's Quick Start](../README.md#quick-start). From the repository root,
install dependencies and run the normal verification pass:

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

The deployable output is written to `dist/`.

Smoke test the production build before uploading:

```sh
npm run preview
```

The preview server sends the cross-origin isolation headers recommended for
production (see [Recommended Shape](#recommended-shape)). Load the app, run
`Diagnose Dataset`, and load a known dataset before publishing.

If a local build will be served from a subpath such as
`https://viewer.example.org/xenium/`, build with a matching Vite base:

```sh
npm run build -- --base /xenium/
```

For root hosting such as `https://viewer.example.org/`, use the default build.

The start screen's example gallery is read at runtime from
`https://raw.githubusercontent.com/cellgeni/explorer/main/examples/index.json`,
so a deployment's users fetch it from GitHub. To serve your own list, or to
keep a deployment off GitHub, build with another address in the same format:

```sh
VITE_EXAMPLES_INDEX_URL=https://viewer.example.org/examples/index.json npm run build
```

The host must send `Access-Control-Allow-Origin`. If the list cannot be
read, the start screen says so and offers the demo dataset instead. Example
links open on the deployment itself (`?dataset=<manifest>`), whatever host
the list comes from.

## Prepare The App Bucket Or Prefix

Create a dedicated bucket or prefix for the app build. For AWS S3:

```sh
APP_BUCKET=webatlas-viewer-prod
AWS_REGION=eu-west-2

aws s3 mb "s3://$APP_BUCKET" --region "$AWS_REGION"
aws s3api put-public-access-block \
  --bucket "$APP_BUCKET" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

For an S3-compatible service such as Ceph RGW, use the same AWS CLI with the
gateway endpoint:

```sh
APP_BUCKET=webatlas-viewer-prod
S3_ENDPOINT_URL=https://rgw.example.org

aws --endpoint-url "$S3_ENDPOINT_URL" s3 mb "s3://$APP_BUCKET"
```

Use a private-origin setup where your platform supports it. On AWS this is
usually CloudFront origin access control (OAC). On Ceph RGW, access is normally
controlled with RGW users, bucket policies, gateway configuration, or the
fronting CDN/proxy. Avoid making the app bucket public unless that is the
intentional serving model for your environment.

## Upload `dist/`

Upload hashed Vite assets with a long immutable cache lifetime first, then
upload the HTML and any non-hashed root files with no-cache headers:

```sh
aws s3 sync dist/assets "s3://$APP_BUCKET/assets" \
  --cache-control "public,max-age=31536000,immutable"

aws s3 sync dist "s3://$APP_BUCKET" \
  --delete \
  --exclude "assets/*" \
  --cache-control "no-cache,max-age=0,must-revalidate"
```

For S3-compatible storage, add the endpoint URL to the same commands:

```sh
aws --endpoint-url "$S3_ENDPOINT_URL" s3 sync dist/assets "s3://$APP_BUCKET/assets" \
  --cache-control "public,max-age=31536000,immutable"

aws --endpoint-url "$S3_ENDPOINT_URL" s3 sync dist "s3://$APP_BUCKET" \
  --delete \
  --exclude "assets/*" \
  --cache-control "no-cache,max-age=0,must-revalidate"
```

The assets upload leaves out `--delete` on purpose. The app loads most of its
code when it is first needed: each platform's reader, for example, is loaded
when a dataset of that platform is opened. A tab opened before the deploy
still asks for the previous build's files, so deleting them would break that
tab the next time it opens another kind of dataset. Order matters for the
same reason: the new `index.html` must not be served before its assets are
there. Excluded files are never deleted, so the second command's `--delete`
removes only root files that the new build no longer has.

To remove old assets, run the assets command again from the same build with
`--delete` some time after the deploy (days, not minutes), when tabs opened
before it are unlikely to still be in use. That deletes the assets of every
earlier build.

Do not run `aws s3 sync dist s3://bucket --delete` at the root of a bucket that
also contains spatial datasets or image sources. Use a dedicated app bucket, or
deploy the app to a scoped prefix. A release zip works there as is; a local
build needs the matching Vite `base`.

## Configure The Edge Layer

Create or update the CDN or HTTPS reverse proxy with:

- Origin: the private app S3 or S3-compatible bucket.
- Default root object: `index.html`.
- HTTP policy: redirect HTTP to HTTPS.
- Response headers policy:
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`
  - `Content-Security-Policy`, as in
    [Content Security Policy](#content-security-policy) (recommended)
- Cache policy: respect origin `Cache-Control` headers.
- Optional custom error responses: map `403` and `404` to `/index.html` with
  status `200` if you later add non-hash client routes. The current app uses
  hash-based share URLs, so this is not required for normal operation.

On AWS, the edge layer is usually CloudFront. For Ceph RGW, use whatever service
terminates public HTTPS for the gateway and can attach those response headers.

After each deploy, invalidate only the mutable entry points:

```sh
DISTRIBUTION_ID=E1234567890ABC

aws cloudfront create-invalidation \
  --distribution-id "$DISTRIBUTION_ID" \
  --paths "/" "/index.html"
```

Hashed files under `/assets/` do not need invalidation when uploaded with
immutable caching.

If your S3-compatible edge service does not have CloudFront-style invalidations,
purge `/` and `/index.html` with that service's cache-purge mechanism, or keep
the no-cache `Cache-Control` headers above so clients revalidate them.

## Content Security Policy

A Content Security Policy (CSP) tells the browser which scripts, workers, images
and connections the page may use, so that a script injected into the page cannot
run and cannot load more code. The viewer needs no inline scripts, no code from
a CDN and no `<iframe>`, and its own code has no HTML sinks (`innerHTML`,
`eval` of data), so a strict policy is possible. The one that follows was tested
with Chromium (Playwright 1.65.1, 28 November 2026) against the built app: the
34 `@smoke` end-to-end tests, a DuckDB-WASM start that loads its `httpfs`,
`parquet` and `spatial` extensions and runs a spatial query, and a Pyodide start
that imports NumPy and answers a `cells` query. All ran with no violation
reports, with and without the cross-origin isolation headers. Firefox and Safari
were not tested.

Send it as a response header on every file of the app (the pages and the
scripts), not only on `index.html`, because a worker's policy comes from the
response that served its script:

```text
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: https: http://localhost:* http://127.0.0.1:*; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

On CloudFront, put it in the response headers policy as a custom
`Content-Security-Policy` header with _Override origin_ on. With nginx, use
`add_header Content-Security-Policy "…" always;`. Try it with
`Content-Security-Policy-Report-Only` first and watch the browser console, as
datasets and platforms the tests did not cover may need more.

| Directive                          | What it is for                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default-src 'none'`               | Everything not listed below is refused (fonts, media, frames, manifests): the viewer uses system fonts and loads none.                                                                                                                                                                    |
| `script-src 'self'`                | Only the app's own bundles run: no inline scripts, no CDN. Pyodide and its NumPy wheel are served from the same origin (`pyodide/`), not a CDN.                                                                                                                                           |
| `'wasm-unsafe-eval'`               | WebAssembly compiles: h5wasm (inlined in its chunk), DuckDB-WASM, OpenJPEG and Pyodide. It does not allow `eval`.                                                                                                                                                                         |
| `'unsafe-eval'`                    | Needed by the Blosc, LZ4 and Zstandard Zarr codecs (`numcodecs`, built with Emscripten's embind, which makes functions with `new Function`), on the main thread and in the Zarr decode workers. Without it those chunks do not decode (see below). It is the weakest directive here.      |
| `worker-src 'self'`                | The app's workers and DuckDB's are files under `assets/` on the same origin. No `blob:` workers are made.                                                                                                                                                                                 |
| `style-src 'self' 'unsafe-inline'` | The Python console's editor (CodeMirror) adds `<style>` elements when it starts. React's inline styles are set through the style object, which the policy allows. Without `'unsafe-inline'` the editor loses its own styles.                                                              |
| `img-src … blob: https:`           | Screenshots, plot exports and some H5AD images are shown from `blob:` URLs, and a flat image dataset is an `<img>` from the address typed. `http://localhost:*` and `http://127.0.0.1:*` are for [data served from your computer](./host-your-own-data.md#serve-data-from-your-computer). |
| `connect-src 'self' https: …`      | Datasets are read from any address the user enters, so any `https:` host must be reachable, including `raw.githubusercontent.com` (the examples list) and `extensions.duckdb.org` (DuckDB's extensions, below).                                                                           |
| `object-src`, `base-uri`           | No plug-ins, and no `<base>` tag can redirect relative addresses.                                                                                                                                                                                                                         |
| `form-action 'self'`               | The viewer's forms never submit anywhere else.                                                                                                                                                                                                                                            |
| `frame-ancestors 'none'`           | No other site can frame the viewer (clickjacking). Header only.                                                                                                                                                                                                                           |

Drop `localhost` and `127.0.0.1` where nobody serves data from a computer. A
deployment that reads only a few known hosts can replace `https:` in
`connect-src` and `img-src` with them, plus `https://extensions.duckdb.org` and
the host of its examples list (`VITE_EXAMPLES_INDEX_URL`), and so also limits
where a script could send what it reads.

What went wrong without each part, in the same tests:

- Without `'unsafe-eval'`, two smoke tests failed: AnnData in an Icechunk
  repository, and SpatialData cells measured under image channels, which read
  Zstandard-compressed Zarr chunks (Blosc and LZ4 are built the same way).
  Datasets with gzip or zlib chunks do not need it. Removing the need means
  replacing those codecs with ones that do not build functions at run time.
- With `style-src 'self'` alone, the Python console's editor was refused its
  `<style>` elements (`style-src-elem`); one smoke test of the collection bar,
  which adds a `<style>` tag itself to force a font, also failed.
- With `img-src` lacking `blob:`, `blob:` image URLs were refused (three
  reports in the smoke run).
- `data:` URLs and `blob:` in `connect-src` were not needed.

**Every build carries a meta policy.** GitHub Pages cannot send headers, so
the build puts a `<meta http-equiv="Content-Security-Policy">` tag at the top
of `index.html` (`contentSecurityPolicyMeta` in `vite.config.ts`; the
development server has none, as Vite's client needs an inline script and a
websocket). It is the header above without `frame-ancestors`, which a meta tag
cannot carry, and with `http:` in place of the two local hosts in `img-src` and
`connect-src`, so a viewer served over plain http on an internal network can
still read http hosts; an https page cannot reach them anyway, bar the local
ones. The end-to-end tests run against the build, so all of them run under it:
on 29 November 2026 the whole Chromium suite and the `@cross-browser` set in
Firefox and WebKit passed (bar one `@live` test that fails the same way without
the policy), with no violation reported in a test that listens for them, and a
DuckDB query ran in all three. But a meta policy applies to the page only:
workers do not inherit it, so the Zarr decode workers, DuckDB and Python run
without a policy, and framing cannot be stopped. A header at an edge layer, as
above, is the complete form; sent as well, it can only narrow the meta policy.

**What a CSP here does not protect.**

- Reads and uploads. `connect-src` has to allow any `https:` host, so a script
  that did run could still send what it reads to any host. The policy limits
  what can run, not where data can go.
- Code the user runs. The Python console runs the user's code in a same-origin
  worker with network access; see
  [Trust and Saved Data](./python-api.md#trust-and-saved-data).
- Shared origins. A policy on this app does not stop another page on the same
  origin, such as other project pages on `cellgeni.github.io`, from reading what
  the viewer saves; see
  [Shared Origins On github.io](./host-your-own-data.md#shared-origins-on-githubio).
- Code the viewer loads at run time. DuckDB-WASM downloads its `httpfs`, `parquet`
  and `spatial` extensions from `https://extensions.duckdb.org/` on first use,
  signed by DuckDB (unsigned ones are refused), and they are not in
  `package-lock.json`; `connect-src` has to allow that host. Pyodide and NumPy
  are not fetched at run time from a CDN: the build copies them into `pyodide/`
  after checking the NumPy wheel's SHA-256 against Pyodide's lock file, and the
  browser checks that hash again when Python starts (a wheel changed by one byte
  stopped Python from starting).

## Dataset Bucket Requirements

The app can point at Xenium output folders, Visium HD output folders, direct
H5AD files, SpatialData Zarr stores, and image-only URLs, but the browser must
be able to range-read large binary assets. For S3 or S3-compatible datasets,
configure the dataset bucket, gateway, CDN, or reverse proxy with this policy,
saved as `cors.json`:

```json
{
  "CORSRules": [
    {
      "AllowedOrigins": ["https://viewer.example.org"],
      "AllowedMethods": ["GET", "HEAD"],
      "AllowedHeaders": ["Range"],
      "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag"],
      "MaxAgeSeconds": 3000
    }
  ]
}
```

The AWS S3 console's CORS editor takes only the list inside `CORSRules`.

Apply it with:

```sh
aws s3api put-bucket-cors \
  --bucket "$DATA_BUCKET" \
  --cors-configuration file://cors.json
```

For Ceph RGW or another S3-compatible endpoint:

```sh
aws --endpoint-url "$S3_ENDPOINT_URL" s3api put-bucket-cors \
  --bucket "$DATA_BUCKET" \
  --cors-configuration file://cors.json
```

Do not serve Parquet, TIFF, Zarr zip, OME-Zarr chunks, or HDF5 files with
transfer `Content-Encoding`. These formats are read by byte offset.

## Verify Production

Check the app headers:

```sh
curl -I https://viewer.example.org/
```

Expected response headers include:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Content-Security-Policy: default-src 'none'; …
```

Check the policy reaches the scripts too, which the workers read it from:

```sh
curl -sI https://viewer.example.org/assets/app-<hash>.js | grep -i content-security-policy
```

Check a required dataset file:

```sh
curl -r 0-0 -i https://data.example.org/path/to/output/cells.parquet
```

Expected result:

- `206 Partial Content`
- `Content-Range: bytes 0-0/...`
- no `Content-Encoding`

Finally, open the deployed app, paste a hosted source URL, run
`Diagnose Dataset`, and load the dataset or image.
