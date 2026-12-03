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
  through.
- **D6. Plain http for this computer.** The plan asks for an https
  endpoint. `http://localhost`, `*.localhost`, `127.0.0.1` and `[::1]` are
  accepted too, for a local test store such as MinIO (M2's browser tests),
  which browsers treat as secure.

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

Not built. In dependency order (plan 2A–2D):

- [ ] A. Credentials bound to one destination: endpoint, bucket, addressing,
      signing region, key ID, secret and optional session token, in tab memory
      only, with replace and disconnect and an opaque generation per profile. A
      link, redirect, manifest entry or collection switch never carries it to
      another bucket.
- [ ] B. A dataset-scoped transport: fetch a resolved request, or give a
      short-lived method-specific URL to a reader that does its own I/O. SigV4
      query presigning (service `s3`, the exact GET or HEAD, Range unsigned),
      no Authorization header, no automatic redirects for signed reads, no
      patched global fetch; external presigned links unchanged.
- [ ] C. Every request path inventoried and routed: discovery, manifests,
      collections, Zarr and its listing (the known bucket route), TIFF tiles,
      Parquet and range readers, workers (signing over a MessagePort, no key
      material in messages), H5 (separate GET and HEAD URLs, a replaceable GET
      URL for the synchronous reads, one replay after expiry) and DuckDB (below).
- [ ] D. Expiry (15 min, renewed 60 s early, deduplicated), private reads
      kept out of the IndexedDB byte-range cache (reads and writes, and no public
      hit for a private object), clean-up on disconnect, replacement and Clear
      Data, and errors, logs and SQL free of signed URLs.
- [ ] E. Browser tests against a private S3-compatible bucket on another
      origin (anonymous refused; collection → manifest → Zarr chunk, H5 gene,
      TIFF tile, DuckDB Parquet result; listing and no-listing identities;
      expiry and leak scans), a 150 ms RTT comparison with the public run, and a
      check on a private Sanger bucket.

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

- [ ] Private buckets (M2 above).
- [ ] A manifest or collection cannot give its own endpoint settings: its
      absolute S3 entries take those of the S3 address it was opened by, or the
      link's.
- [ ] The bucket folder listing still guesses virtual or path style from the
      HTTPS address (`zarrFolderLister.ts`); M2's signed listing uses the known
      route.
- [ ] `versionId` and other S3 queries cannot be given: `?` is refused in an
      S3 address.
