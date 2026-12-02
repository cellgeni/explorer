# Start Screen

Part of the [UI reference](../ui-reference.md).

Until a dataset opens, the canvas shows the start screen
(`src/features/start/StartScreen.tsx`, 15.3-A), "Open a dataset":

- The `Dataset or image URL` field, `Morphology image` and `Load Dataset`,
  with `Browse Store` beside it for a Zarr store or zip address, or
  `Browse File` for a Parquet or HDF5 file. The field starts
  empty. The boundary limit is in Settings.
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
  out is cleaned the same way when the app first runs. The list follows other
  tabs when it changes here: × on an entry another tab removed takes it off.
- **Examples**: a card per entry of `examples/index.json` with name,
  platform, description, and source and licence (the source links to the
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
  index still cannot be read. An empty index also shows the demo.

Each example and recent dataset is a link to `?dataset=<url>` on this
deployment, never the index's `viewerUrl`; a recent dataset opened with a
[chosen reader](info-drawer.md#open-another-dataset) adds `&reader=` and opens with it
again. A plain click opens it in place,
as `Load Dataset` would; a middle or modified click opens a new tab. A link
that names a dataset skips the start screen. If a load fails with no other
dataset open, the start screen comes back with the error above the form
(`role="alert"`).
