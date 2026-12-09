# Start Screen

Part of the [UI reference](../ui-reference.md).

Until a dataset opens, the canvas shows the start screen
(`src/features/start/StartScreen.tsx`, 15.3-A), "Open a dataset". A dataset
opens from an address (web, site path or `s3://`); a file on this computer
cannot be opened (`Browse Local File`, which browses an HDF5 file's
structure, is hidden; a11y-ui review ISS-043). Meanwhile the
[Layers panel](layer-panel.md) is inert, out of the tab order and dimmed,
as its controls act on nothing (ISS-049). The start screen's first Tab
stop, after the top bar, is `Skip To Examples`. Shown at the top left of the
start screen while focused (ISS-177), it moves focus to the Examples
heading, past the form and the recent datasets (ISS-088).

- The `Dataset or image URL` field, `Morphology image` and `Load Dataset`,
  with `Browse Store` beside it for a Zarr store or zip address (or a web
  address whose host serves a root `zarr.json` or `.zgroup`), else
  `Browse File` for a Parquet or HDF5 file, and `Browse Folder` for any web
  or S3 address ([Folder listing](info-drawer.md#folder-listing-view)). Both
  Browse buttons are always there, off where the address cannot be browsed
  (their titles say what to type), so `Load Dataset` keeps its width while
  typing (a11y-ui review ISS-155). Where `Load Dataset` would be narrower
  than 8rem (the info drawer, larger text), they wrap under it. The field starts
  empty. The boundary limit is in Settings.
- For an [S3 address](../host-your-own-data.md#s3-addresses) in the field
  (`s3://bucket/key`), or once a setting is changed, `S3 endpoint`:
  `Endpoint` (placeholder "Amazon S3"), `Region` (placeholder `us-east-1`,
  with Amazon's regions offered), `Addressing` (`Automatic`,
  `Virtual-hosted`, `Path-style`), and the HTTPS address the field reads, or
  why it cannot be read. The settings are kept in the viewer store
  (`src/store/viewerStore.ts`), start from a link's `s3Endpoint=`,
  `s3Region=` and `s3Style=`, and apply at the next `Load Dataset`. Below
  them, `Credentials for a private bucket` (closed at first): `Bucket`,
  `Access key ID`, `Secret access key`, `Session token (optional)` and
  `Credentials expire (optional)`, with no `name` so `Load Dataset` never
  sends them, and `Use for s3://bucket on host (region)`; Enter in a field
  applies them. Applied credentials empty the key fields and list the bucket
  under `Buckets with credentials`, with `Replace` and `Disconnect`. They are
  kept in the tab's memory only ([Private
  Buckets](../host-your-own-data.md#private-buckets),
  `src/data/s3Access.ts`). The same fields are in the dataset menu's form.
- "What can I open?", a link to [Loading data](../user-guide.md#loading-data)
  in the user guide.
- **Recent**: the last eight datasets opened in this browser, newest first,
  each with its name, platform and address, and a × button (`Remove {name}
from recent datasets`), which moves focus to the next entry's ×, or to the
  address field once the list is empty. Kept in `localStorage`
  (`explorer.recentDatasets`); without storage the list lasts until the
  page closes. An address that
  carries a signature or token (S3 or Google Cloud presigned, CloudFront or
  Azure SAS signatures, `token=`) is kept without its query string and listed
  without a link, marked "signed address not kept": open it again from its
  full address. This holds for addresses on the viewer's own site
  (`/data/run.h5ad?token=…`) too. Opening a listed dataset again by a signed
  address keeps its entry openable. A list saved before signatures were left
  out is cleaned the same way when the app first runs. A dataset opened by an
  S3 address is listed by it, with the endpoint, and reopens with the
  settings it was read with. The list follows other
  tabs when it changes here: × on an entry another tab removed takes it off.
- **Examples**: a card per entry of `examples/index.json` with name,
  platform (a grey tag, as it does nothing), description, and source and licence (the source links to the
  repository). A collection's card says `Collection of {n} datasets` in place
  of the platform, and its name is a `collection=` link: a plain click opens
  the collection in place, and a middle or modified click opens the link in a
  new tab. The index is read when the start screen or the dataset menu
  first opens, from `EXAMPLES_INDEX_URL`
  (`src/features/start/examplesIndex.ts`): GitHub's raw `main` unless the
  build sets `VITE_EXAMPLES_INDEX_URL`. The request gives up after 5 s, and
  the result is kept in `sessionStorage` for the session. Entries without an
  id, a name or an http(s) manifest or collection URL are skipped, and all
  text is shown as text.
- If the index cannot be read: "Examples couldn't be loaded from GitHub."
  with `Retry`, and the Xenium demo dataset as a card. `Retry` moves focus to
  "Loading examples…", and then to the first example, or to `Retry` if the
  index still cannot be read. An empty index also shows the demo. One status
  line, there from the start, says "Loading examples…" and then the error, so
  the change is announced.

Each example and recent dataset is a link to `?dataset=<url>` on this
deployment, never the index's `viewerUrl`; a recent dataset opened with a
[chosen reader](info-drawer.md#open-another-dataset) adds `&reader=` and opens with it
again, and one opened by an S3 address adds its `s3Endpoint=`, `s3Region=` and
`s3Style=`. A plain click opens it in place,
as `Load Dataset` would; a middle or modified click opens a new tab. A link
that names a dataset skips the start screen. If a load fails with no other
dataset open, the start screen comes back with the error above the form
(`role="alert"`). Until the address is changed, the address field is marked
invalid (`aria-invalid`) and described by the error (`aria-describedby`).
