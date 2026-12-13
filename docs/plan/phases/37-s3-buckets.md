# Phase 37 — S3 Addresses And Private Buckets

Requested 2026-12-03 with a plan ("Explorer implementation plan for public
and private S3 buckets"): open buckets by their S3 addresses
(`s3://bucket/key`), on Amazon S3 or an S3-compatible endpoint such as
Sanger's, and later read private buckets with the reader's own
credentials. The viewer stays client-side: no signing service, proxy or
data conversion. The plan splits the work into two changes that are each
usable alone: public S3 links (M1) and private access (M2).

## Decisions

- **D1. One resolver, at the edges.** `src/utils/s3Address.ts` turns an S3
  address into its unsigned HTTPS address where the address comes in: the
  address form (`startDatasetLoad`), a link (`parseShareableState`), a recent
  dataset, and a manifest or collection entry. The readers, caches and the
  rest of the app see HTTPS addresses only, as before. Each HTTPS address
  built is remembered with the S3 address and settings it came from, so
  links, recent datasets, the address field and collection navigation write
  the S3 address again. An HTTPS address the resolver did not build is never
  taken for an S3 one, however it looks.
- **D2. Settings.** `s3Endpoint=`, `s3Region=` and `s3Style=` (`virtual` or
  `path`) in a link; `Endpoint`, `Region` and `Addressing` beside the address
  field. Left out: Amazon S3 in `us-east-1`, virtual-hosted on Amazon except
  a bucket name with dots or capitals (path style, which the certificate
  covers), path style on another endpoint. A link's settings apply to its S3
  addresses only.
- **D3. One set per link.** A link writes the settings of its first S3
  address (the collection's, else the dataset's), before the addresses; an
  address opened with other settings is written as its HTTPS address. A
  changed setting is another place to read from and applies at the next
  load.
- **D4. Relative paths in a bucket.** A manifest or collection opened by an
  S3 address resolves its relative paths as S3 addresses in its bucket: `..`
  stops at the bucket and `/` starts there, whatever the addressing (path
  style would otherwise climb to the endpoint's root). Its absolute S3
  entries take its settings; absolute HTTPS entries are read as before.
  Detection's folder manifest probe (`joinUrl`) resolves the same way.
- **D5. Key encoding.** The key is written as in a URL (`%20` a space;
  spaces, `+`, capitals, repeated and trailing slashes kept); the HTTPS
  path encodes each byte as SigV4 signs a key, so `+` stays a plus sign and
  M2 can sign the same path. Refused before any request: `?` and `#` (as
  `%3F`, `%23`), `.` or `..` segments (the browser would resolve them), a
  bare `%`, bytes that are not UTF-8, control characters, and bucket names
  outside 3–255 of `[A-Za-z0-9._-]`. Each address is checked to parse back
  unchanged. The viewer's own `#obs.…` fragment (AnnData sections) passes
  through. Since 2026-12-11 one query is taken, `?versionId=<id>` on an
  object (see Closed Open Items).
- **D6. Plain http for this computer.** The plan asks for an https
  endpoint. `http://localhost`, `*.localhost`, `127.0.0.1` and `[::1]` are
  accepted too, for a local test store such as MinIO (M2's browser tests),
  which browsers treat as secure.
- **D7. A grant per destination, in module memory.** `src/data/s3Access.ts`
  holds each grant (bucket, endpoint, addressing, signing region, key ID,
  secret, optional session token and end time) in its module's memory: never
  in storage, the store, a link, a log or an error. A grant reads only its
  bucket's own route: an object under its HTTPS root (only `versionId` in the
  query), or its ListObjectsV2 listing (only the listing's parameters). Giving
  or replacing credentials makes an opaque generation; signed addresses are
  cached by generation, method and address.
- **D8. An injected fetch, not a patched one.** `datasetFetch`
  (`src/data/datasetFetch.ts`) is every reader's default fetch: a granted
  address is presigned (GET or HEAD only), sent with `redirect: 'manual'` and
  `cache: 'no-store'`, and a redirect fails the read; anything else goes to
  the page's fetch unchanged. Readers that read on their own (geotiff's
  `fromUrl`, zarrita's `ZipFileStore.fromUrl`, `new Image()`) were moved onto
  it; a private flat image is fetched into a blob URL. The global fetch is not
  replaced.
- **D9. Presigned in the query, 15 minutes.** SigV4 query presigning
  (`@smithy/signature-v4` with `@aws-crypto/sha256-js`, loaded on first use),
  service `s3`, `UNSIGNED-PAYLOAD`, `host` the only signed header, so Range is
  unsigned and one GET address serves every range. An address lasts 15
  minutes, never past the credentials' end, and is renewed a minute (or half
  its life) before; one renewal per address at a time. smithy's presign needs
  `x-amz-content-sha256` both unhoistable and unsignable to give Amazon's
  published example signature, which a unit test checks.
- **D10. Refusals.** An S3 error body (when CORS lets the page read it) says
  whether a 403 is an expired signature (renewed and sent once more), ended or
  refused credentials or a skewed clock (`S3AccessError`, "Private bucket needs
  credentials" or "Private bucket read failed"), or a plain denial (returned
  as the 403 it is, which readers take for a missing file as before). A HEAD
  or a hidden body whose signature has ended is renewed once too.
- **D11. Workers sign on the page.** `connectS3Access` gives a worker the
  grants' routes (no credentials) and a MessagePort before its first request;
  `acceptS3Access` in each worker that fetches takes them, ahead of the
  worker's own handler. The worker asks the page to sign each address; the
  page signs it only if one of its grants of the same generation reads it, so
  a worker cannot reach another bucket or outlive a replaced grant. Routes
  follow the page's grants while the port is open.
- **D12. h5wasm.** The H5 worker's synchronous XHR reads a private file at the
  current presigned GET address (`signedS3UrlNow`). Before each request the
  handler renews it unless it has 5 minutes left; a request that fails with
  its address ended (or under 30 s left) runs once more. HEAD (the file's size
  when CORS hides `Content-Range`) is signed as a HEAD through `datasetFetch`.
  A synchronous request follows a redirect before it can be seen, so a
  redirected signed read fails afterwards rather than being refused.
- **D13. DuckDB.** DuckDB runs in `duckdbHttp.worker.ts`, a classic worker
  (no imports, so Vite's development server serves it as written) that
  installs an XHR adapter and then `importScripts` DuckDB's own worker. Before
  each prepared query, the page posts the presigned GET address of each
  private object among its parameters on DuckDB's own channel; the adapter
  sends DuckDB's HEAD as `GET Range: bytes=0-0` (size from `Content-Range`)
  and its GETs to that address, while DuckDB sees only the object's own
  address, so its caches hold across renewals and no signed address reaches
  its errors. The same 5-minute margin and one replay as h5wasm. The CSP's
  `worker-src 'self'` rules out a blob-URL wrapper.
- **D14. Caches.** `persistsRangesOf` and the cell-measurement cache keep a
  private bucket's reads out of IndexedDB, reads and writes, so a public copy
  cached earlier is not answered either. Host warming skips private
  addresses.
- **D15. Ending a grant.** Disconnect, Replace and Clear Data end a grant: the
  bucket's root is remembered as ended, and its reads are refused unsent
  (`S3AccessError`) until credentials are given for it again, and still kept
  out of the caches. `forgetEndedS3Access` drops the bucket's datasets from
  the dataset caches (disposed, with their files, once nothing shows them)
  and forgets folder listings; the app closes the dataset on screen and the
  compare panels read from the bucket, the start screen saying why.
- **D16. Listing.** A private bucket's folder listing is its own known route
  (virtual-hosted root, or path-style `host/bucket`), not the two guesses a
  public bucket gets.

## M1. Public S3 Links

- [x] A. `s3Address.ts`: parse, settings, HTTPS address, the remembered
      addresses, relative paths in a bucket, the preview the form shows.
- [x] B. Links: read with the link's settings, written as S3 with one set;
      an S3 address its settings cannot read is kept for the load to say why
      (`S3AddressError`, "S3 address cannot be read").
- [x] C. The form's `S3 endpoint` fields and read address; the settings in
      the viewer store, from a link at start, at once to the resolver.
- [x] D. Manifests and collections: S3 paths, relative paths in the bucket,
      attachments and custom image layers; both JSON schemas.
- [x] E. Recent datasets keep the S3 address and its settings and reopen
      with them; dataset and collection links (`datasetLinkHref`,
      `collectionLinkHref`, the table split) carry them.
- [x] F. Docs: [S3 Addresses](../../host-your-own-data.md#s3-addresses),
      manifest paths, collection entries, the shareable URL and the start
      screen.

### Validation

- Unit: `s3Address.test.ts` (Amazon regions and styles, dotted and legacy
  buckets, Sanger virtual hosting, ports and base paths, escapes and refused
  forms, relative paths, fragments), links, manifests, collections,
  detection, recents, the form and the schema pattern.
- E2E (`opens public S3 addresses…`): the form on Amazon in eu-west-2, a link
  on a path-style endpoint, a collection of a relative manifest, an absolute
  S3 entry and an HTTPS entry, Back and Forward, and the copied link in a new
  browser context. It checks the addresses requested and the link written
  separately, and that no request carries an `Authorization` header or an
  `X-Amz-` query.
- Live, 2026-12-03: `s3://mp33/public/h5ad/pbmc3k.h5ad` with
  `s3Endpoint=https://cog.sanger.ac.uk&s3Style=virtual` read
  `https://mp33.cog.sanger.ac.uk/public/h5ad/pbmc3k.h5ad` and kept the S3
  address in the link and in Recent.

## M2. Private Access

Built on `claude/s3-private-access`, stacked on M1. In dependency order (plan
2A–2D):

- [x] A. Credentials bound to one destination: endpoint, bucket, addressing,
      signing region, key ID, secret and optional session token, in tab memory
      only, with replace and disconnect and an opaque generation per profile. A
      link, redirect, manifest entry or collection switch never carries it to
      another bucket.
- [x] B. A dataset-scoped transport: fetch a resolved request, or give a
      short-lived method-specific URL to a reader that does its own I/O. SigV4
      query presigning (service `s3`, the exact GET or HEAD, Range unsigned),
      no Authorization header, no automatic redirects for signed reads, no
      patched global fetch; external presigned links unchanged.
- [x] C. Every request path inventoried and routed: discovery, manifests,
      collections, Zarr and its listing (the known bucket route), TIFF tiles,
      Parquet and range readers, workers (signing over a MessagePort, no key
      material in messages), H5 (separate GET and HEAD URLs, a replaceable GET
      URL for the synchronous reads, one replay after expiry) and DuckDB (below).
- [x] D. Expiry (15 min, renewed 60 s early, deduplicated), private reads
      kept out of the IndexedDB byte-range cache (reads and writes, and no public
      hit for a private object), clean-up on disconnect, replacement and Clear
      Data, and errors, logs and SQL free of signed URLs.
- [x] E. Browser tests against a private S3-compatible bucket on another
      origin (anonymous refused; collection → manifest → Zarr chunk, H5 gene,
      TIFF tile, DuckDB Parquet result; listing and no-listing identities;
      expiry and leak scans). Not done: the 150 ms RTT comparison with the
      public run, and a check on a private Sanger bucket (no credentials
      here).

### M2 Verification (2026-12-03)

- Unit: the AWS published example signature; GET and HEAD signed apart and
  reused until renewed; one renewal at a time; session token; credentials'
  end; route boundaries (another bucket, endpoint, listing query); replace
  and revoke; no secret in a grant or a worker message; redirects refused;
  expired signatures renewed once; refusals classified; workers signed on the
  page and refused after a replacement; h5wasm renewal before a late request
  and one replay; the DuckDB adapter run as a worker script (`vm`), the URL
  table posted on change, replay, cleared on a grant change; a disconnected
  bucket refused unsent; the known listing route; load error titles.
- Browser (`tests/e2e/privateBucket.spec.ts`, `@private-s3`, MinIO on
  `127.0.0.1:9200`, temporary credentials from STS AssumeRole with session
  policies; fixtures from `tests/e2e/fixtures/private-s3/make_fixtures.py`):
  anonymous refused; a Xenium run's cells through DuckDB (its HEAD as `GET
bytes=0-0`) and its OME-TIFF's tiles; an H5AD's gene read by range past its
  first 1 MiB in h5wasm's worker; a collection, its dataset's manifest and the
  AnnData Zarr store it names. Every request to the store presigned, GET or
  HEAD, with no `Authorization`. No key, secret, token or `X-Amz-` query in
  the address, storage, IndexedDB keys, page text or console; no private range
  in IndexedDB. The copied link opens in a new context without access.
  Disconnect closes the dataset and sends nothing more. A read-only identity
  without `ListBucket` opens the run; one without access is refused. 3 tests,
  7 s.
- Development server: DuckDB starts through the wrapper worker (`SELECT 42`,
  v1.5.4, 1.0 s).

### DuckDB-WASM Spike (2026-12-03)

Measured on the pinned 1.33.1-dev57.0 (DuckDB 1.5.4, `eh` bundle) in
Chromium, configured as `createDuckDbClient` does, against a local server
on another origin with a 110 MB, 24-row-group Parquet file:

- `read_parquet(?)` through httpfs sends one `HEAD` (no Range) per URL, then
  closed-range GETs: the first query is the HEAD and a 131,072-byte footer
  GET. No `open({ filesystem })` option changes that. A refused HEAD fails
  the query, reported as a 404. So one GET-presigned URL is not enough.
- DuckDB's other paths are worse for presigned URLs: its built-in file
  system and `registerFileURL` need HEAD (some with `Range: bytes=0-`) for
  ranged reads, and read the whole file (110 MB) without it;
  `force_download` reads the whole file on every query. A server that ignores
  Range makes httpfs retry four times (about 443 MB) and fail.
- DuckDB's HTTP is synchronous XHR in its own worker. An adapter there that
  turns the HEAD into `GET Range: bytes=0-0` (size from `Content-Range`) and
  swaps a stable key URL for the current presigned GET URL gave the same
  requests plus one byte, kept DuckDB's caches across renewal (keyed on the
  stable URL), and needed no preflight. A new query string instead re-reads
  the HEAD, footer and data (a repeated box read 3.41 MB again).
- So M2 keeps httpfs with its defaults and adds that worker adapter, the
  bucket exposing `Content-Range`. The adapter does not handle a zero-byte
  object. Re-measure on every DuckDB upgrade.

## Known Gaps

- [x] M2's 150 ms RTT comparison with a public run, and a check on a private
      Sanger bucket. **Not pursued.** **DECISION** (2026-12-13, the user):
      neither is planned; private buckets are tested against MinIO
      (`@private-s3`).

## Closed Open Items

- [x] CI did not run the `@private-s3` tests: they need a store. Since
      2026-12-11 the `E2E private S3` job builds MinIO from its
      RELEASE.2025-10-15T17-29-55Z commit (MinIO no longer publishes
      binaries or images), caches the binary, starts it on port 9200 and
      runs them, with `E2E_S3_REQUIRED=1` so a missing store fails rather
      than skips. **DECISION** (2026-12-11, Claude): a job of its own that
      reports without blocking, as the cross-browser job did, until it has
      passed on the runner; then it can join the smoke job. **Superseded.**
      **DECISION** (2026-12-13, the user): CI no longer runs the
      `@private-s3` tests, though the job passes since 2026-12-13: it was
      removed to save compute, as MinIO is deprecated (it no longer
      publishes binaries or images) and may not be supported later. They run
      locally against MinIO ([Development](../../development.md)).
- [x] The `E2E private S3` job failed in about a quarter of its runs from its
      start on 2026-12-11 (8 of about 30 on 2026-12-12 and 13, `main`
      included): "reads a private bucket with credentials kept in the tab"
      and its retry ended in Playwright's "Target crashed" at whatever step
      came next. Chromium's renderer died of a segmentation fault in a DuckDB
      worker's WebAssembly, a read through a pointer that held the bytes
      `tps:`, each time as the second of the Xenium run's two clients (the
      viewer's dataset and its copy for annotations) loaded `parquet` while
      the other started; only DuckDB's own module was fetched one client at
      a time. On the runner a WebAssembly trap kills the renderer rather
      than throwing (a one-line out-of-bounds load did too), and the crash's
      core dump held the page about 50 s, which is why the failing step
      varied. V8's `--no-wasm-native-module-cache`, `--liftoff-only` and
      `--no-wasm-lazy-compilation` did not stop it. Since 2026-12-13 one
      worker loads WebAssembly at a time, a client's start from DuckDB's
      module to `parquet` and a `spatial` load (`duckDbLoadTurn`): with the
      runner logging the renderer's output, the test passed 20 of 20 runs
      where `main`'s code crashed in 5 of 8. **DECISION** (2026-12-13,
      Claude): wait for the whole start, not only the fetches, since the
      crash came with no fetch failing; the second client is ready about 3 s
      later on a laptop (its `parquet` fetch 3.1–3.5 s after the first's, from
      0.5–1.3 s), while a dataset's first picture waits for neither.
- [x] A manifest or collection could not give its own endpoint settings: its
      absolute S3 entries took those of the S3 address it was opened by, or
      the link's. Since 2026-12-11 a top-level `s3` object (`endpoint`,
      `region`, `style`) gives them, checked as a link's are, in both
      schemas. **DECISION** (2026-12-11, Claude): the file's own `s3` comes
      before the settings it was opened by, which come before the link's,
      and applies to absolute S3 addresses only: relative paths in a file
      opened by an S3 address stay in its bucket, read as the file was.
- [x] A public bucket's folder listing guessed virtual or path style from
      the HTTPS address (`zarrFolderLister.ts`), so a path-style endpoint
      was first asked at its root. Since 2026-12-11 a store under an address
      built from an S3 address is listed at its bucket's root as its
      settings build it (`s3BucketRootOf`), as a private bucket's is at its
      grant's; an HTTPS address is still tried both ways.
- [x] `versionId` could not be given, as `?` was refused in an S3 address.
      Since 2026-12-11 `s3://bucket/key?versionId=<id>` reads that version
      of an object, from the address form, a link, a manifest or a
      collection; the HTTPS address carries it, which a grant already signed
      (D7). An `.h5ad` file's `.json` and `.icechunk` companions are asked
      for without it. **DECISION** (2026-12-11, Claude): `versionId` is the
      only query an S3 address takes, on an object, not a folder, since a
      grant reads only that one; any other query is refused with the
      `%3F` hint as before.
- [x] A worker's error lost `S3AccessError.needsCredentials` (only the name
      and message crossed), so such an error was titled "Private bucket read
      failed" though its message asked for credentials. Since 2026-12-11
      every worker reports errors through `workerErrorFields`, which carries
      the flag, and the page rebuilds them with `errorFromWorker`
      (`src/workers/workerError.ts`).
