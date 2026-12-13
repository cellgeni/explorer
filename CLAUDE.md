# Spatial Omics Explorer

A viewer for spatial-omics output that runs entirely in the browser and reads
data as it comes off the instrument, from S3-compatible storage or a local
server, with no data server. React and TypeScript on Vite; deck.gl draws;
DuckDB-WASM, hyparquet, zarrita, h5wasm and geotiff.js read the files, mostly
in Web Workers. [README.md](README.md) is the overview and [PLAN.md](PLAN.md)
the plan, with each phase's status and the reference datasets.

## Where Things Are Written

- [`docs/`](docs/README.md) says how the viewer works now. Start at its
  index. Where to look for a part of the code:
  - A platform's reader (`src/datasets/`, `src/data/`): its page in
    `docs/modalities/`, which lists the files read, the read path for each
    feature and its source files.
  - An image format's reader (`src/tiff/`, `src/nd2/`, `src/czi/`,
    `src/lif/`, `src/bdv/`, `src/raster/`, `src/zarr/`): its page under
    [Image sources](docs/modalities/image.md#formats).
  - The interface (`src/features/`, `src/components/`): its page in
    [`docs/ui-reference/`](docs/ui-reference.md), which names the
    component behind each control and the platforms that show it.
  - Link parameters (`src/data/shareableState.ts`):
    [Shareable URL](docs/ui-reference/shareable-url.md).
  - Workers (`src/workers/`): [Workers](docs/architecture/workers.md).
  - Detection, the load pipeline, caching, coordinates and errors:
    [Architecture](docs/architecture.md).
  - Manifests and collections (`public/schemas/`):
    [Dataset manifest](docs/dataset-manifest.md) and
    [Dataset collections](docs/dataset-collections.md).
  - The Python console (`src/features/python/`, `src/python/`):
    [Python API](docs/python-api.md).
- `docs/plan/` holds intent, decisions and dated progress: a file per phase
  or track in `docs/plan/phases/`, decisions 4.x in `decisions.md`, data
  contracts 5.x in `data-contracts.md`, and testing, CI and the refactor
  record in `engineering.md`.
- `docs/plan/archive/` is finished history. Its values may have been
  superseded since; check the current pages before relying on one.
- How the docs are laid out and the checks they pass:
  [Writing These Docs](docs/README.md#writing-these-docs).

## Commands

- `npm ci` installs, and its `postinstall` applies `patches/` with
  patch-package.
- `npm run dev` serves the app at `http://localhost:5173`.
- `npm test` (Vitest), `npm run typecheck`, `npm run lint`,
  `npm run format` (Prettier) and `npm run check:docs` (links, anchors,
  paths, code names and table cells in the Markdown).
- `npm run build`, then `npm run test:e2e -- --grep @smoke --project chromium`
  runs the smoke tests CI runs, offline on fixtures, against
  `npm run preview` on port 4173. Without `--grep` it adds the `@live` tests,
  which load hosted datasets and every example.
- `npm run examples` rewrites `examples/index.json` and the table in
  `examples/README.md` after a change to `examples/`.
- `npm run open-items` lists the plan's open work.
- `uv run --project src/python pytest src/python/tests` tests the Python
  console's package.
- [Development](docs/development.md) has the rest: installing the E2E
  browsers, the cross-browser run, the axe baseline and releases.

## Definition Of Done

A task is done when CI passes on its PR: Prettier, the docs check, ESLint, the
typecheck, the unit tests and the build in one job, the Python package's
tests, and the Chromium smoke tests. The coverage job and the Firefox and
WebKit `@cross-browser` job also run, and report without blocking. CI does not
run the `@private-s3` tests: for a change to S3 reads, run them locally against
MinIO ([Development](docs/development.md)). The change works against its
reference dataset ([PLAN.md](PLAN.md#reference-datasets)), has tests, and its
docs say what it now does.

## The Plan And The Docs

- The plan, [PLAN.md](PLAN.md) and the records in `docs/plan/`, holds scope,
  decisions and history; the pages in `docs/` hold current behaviour. A
  phase starts when the user asks for it; earlier phases' open items do not
  hold it back. Within a phase, work milestone by milestone.
- Each task is a checkbox in its phase file. A PR carries one task or one
  milestone, small enough to review, or a short stack of them.
- **DECISION** marks a default already chosen. Deviate only on a concrete
  blocker, and say why in the PR. Record a decision in its phase or track file
  the day it is made, as **DECISION** with the date, who made it (the user or
  Claude) and why. One that sets a rule for the whole architecture also goes
  in `docs/plan/decisions.md`.
- Fix what is broken before making it faster.
- Prefer small, pure, unit-tested modules over large stateful files.
- When a feature ships, update its phase file, its entry in
  [Status At A Glance](PLAN.md#status-at-a-glance) and the matching page in
  `docs/`, in the same PR.
- A new phase gets a file in `docs/plan/phases/`, named `NN-slug.md`, and an
  entry in the status list. It takes the next free number when its PR merges,
  not when the branch starts; of two branches that add Phase N, the one that
  merges second renumbers.
- Open work is an unchecked item in the phase or track file it belongs to,
  most under Known Gaps; `npm run open-items` lists them all. An item says
  only what is left: when part of it ships, move that part, dated, under
  Closed Open Items. Search for an item before adding one.
- A finished one-off record, such as a review that has been acted on, goes in
  [`docs/plan/archive/`](docs/plan/archive/). An untracked working folder
  (`docs/review/…`) gets a status file to resume from, and its lasting facts
  go in tracked docs.
- In a review or a stack of parallel PRs, leave a list every PR would edit
  (the track file, the status list) to one records PR.
- Working rules say what to do; dated progress goes in the phase or track
  file. Code comments cite the plan by ID, not by file: `plan 15.2-A` is task
  A of 15.2 in Phase 15's file, and `plan 15, D5` is decision D5 in that file.

## Adding A Platform Or Image Format

Besides the code, its tests and its phase file:

- Its page: `docs/modalities/<platform>.md`, or a page under
  `docs/modalities/image/` with a line in Image sources › Formats.
- Detection in [Architecture](docs/architecture.md#1-detection), and a new
  source folder in its Source Layout.
- The modality list in `docs/README.md`, the README's What It Opens table,
  and [Host your own data](docs/host-your-own-data.md).
- [Platform Availability](docs/ui-reference/platform-availability.md), for a
  platform.
- PLAN.md's platform table and Status At A Glance.
- The manifest schema and [Dataset manifest](docs/dataset-manifest.md), if a
  manifest can name it; a gallery example in `examples/`, then
  `npm run examples`.

## Conventions For Every Task

- **TypeScript in strict mode, with no `any` in the data layer.** Model
  `bigint` vs `number`, cell-ID string vs integer pair, and µm vs px as
  distinct types, so the compiler catches conversions.
- **Coordinate maths in one module.** Screen↔data, µm↔px and image placement
  go through `src/data/coords.ts`, driven by the dataset's units descriptor.
- **Heavy data stays out of the global store.** The store
  (`src/store/viewerStore.ts`) holds the address, its reader and S3 settings,
  and the view; typed arrays, tables and bitmaps live in modules or caches.
- **Decode and bulk parsing run in Web Workers.** The main thread schedules
  and draws. Transfer buffers instead of copying them.
- **Every error reaches the UI.** No silent `console.warn`: a failed fetch, a
  403, a decode error or a corrupt store is shown to the user.
- **Tests go in the same PR as the code.** A fix ships with a test that fails
  without it, and with its docs page updated.
- **Pin dependency versions** exactly. No CDN `<script>` tags in the bundle.
- **Read what the file says; do not guess.** Never override a file's own
  metadata with a heuristic, and read only the columns a format's
  specification names (SpatialData's `axes`, `feature_key` and
  `instance_key`), not columns found by their names. Where that falls short,
  offer an explicit setting (manifest, collection or link). A store that
  breaks the specification is fixed at its writer, not worked around here.
- **Keep a PR to its task.** Propose extras separately.

## Refactor Rules (2026-06-07)

- Shrink `App.tsx` by extracting coherent feature or domain boundaries, not by
  line count. `App.tsx` stays the orchestration root.
- Do not move state into Zustand just to make `App.tsx` shorter.
- Do not combine a refactor with behaviour changes. Keep product behaviour and
  UI copy unless a task explicitly asks for a change.
- No generic catch-all hook that returns the app's state.
- Avoid components with very large prop bags. Extract a view/model boundary
  together with the component, or leave the section in `App.tsx`.

## Gotchas

Setup and tools:

- In a new worktree, run `npm ci`. An older worktree's `node_modules` can miss
  a patch (LZ4 or AnnData Zarr tests fail: run `npx patch-package`) or carry
  an older tool, such as a Prettier that flags files CI passes; compare
  `npx prettier --version` with `package.json`.
- Never commit a `node_modules` symlink: `.gitignore` has `node_modules/`,
  which matches only a folder.
- In zsh, `npx eslint $files` passes the list as one argument and lints
  nothing; pipe the names through `xargs`.
- Never delete with a glob (`rm -rf dir/*`); name what you delete.

Unit tests:

- Unit tests must not reach the network. App tests answer every `fetch` with
  `offlineFetch` (`src/test/appTestHarness.ts`), between tests too.
- `src/App.test.tsx` waits on real timers, so its checks time out when the
  machine is busy. Run the file on its own before suspecting a change. CI's
  required job keeps Vitest's 5 s limit and runs several times slower than a
  laptop: a test near 500 ms locally is at risk.
- To reproduce a timing flake, add `{ repeats: N }` to the test and run the
  whole suite with `npx vitest run`; load from other processes alone does not
  reproduce it.
- jsdom's `window.localStorage` does not work under Vitest on Node 25 and
  later; give the code `memoryStorage()` (`src/test/memoryStorage.ts`).
- The start screen reads the gallery from `examples/index.json` on `main` at
  runtime. App tests pass it through App's `loadExamplesIndex` dependency, and
  E2E answers it with `routeLocalExamplesIndex` (`tests/e2e/examples.ts`).

End-to-end tests:

- Outside CI, `npm run test:e2e` reuses whatever already listens on port
  4173, such as another worktree's `vite preview`, and tests that build
  instead. Stop it first, or point a temporary Playwright config at another
  port.
- CI's Linux runner falls back to DejaVu Sans, about 10% wider than macOS
  fonts, so a layout that fits locally can overflow there and block clicks.
  The smoke test "keeps the collection bar buttons clear of its datasets"
  shows how to check with Verdana.
- Before changing a status or label string, search `tests/e2e/` for each
  form of it (cells, spots, bins).
- WebKit has no scroll anchoring: content that appears above a control after
  a dataset opens moves it from under a test's click.
- On CI's Linux runner a WebAssembly trap kills Chromium's renderer rather
  than throwing: "Target crashed", up to a minute late. `DEBUG=pw:browser`
  shows the renderer's stack.

Data hosts and the browser:

- The Sanger buckets (`*.cog.sanger.ac.uk`) answer a missing key with 403,
  not 404, so a probe for an optional file has to treat 403 as absent.
- Chromium lets one request at a time use a URL's HTTP cache entry, so
  parallel Range requests to one file run one after another, and two for the
  same bytes can get a wrong body. Range reads use `cache: 'no-store'`.
- deck.gl keeps a prop that is left out: to turn off a callback or layer
  prop, pass `null`. Every new `<DeckGL>` takes `Deck={ReleasingDeck}`
  (`src/components/releasingDeck.ts`); Chromium keeps 16 WebGL contexts and
  drops the oldest, the main view's.

## Commits And Pull Requests

- No `Co-Authored-By` trailer in commits or PR descriptions.
- No absolute local paths (`/Users/…`) in committed files, review notes or PR
  text; use paths from the repository root.
- Auto-merge is off for the repository: the user merges, or asks Claude to,
  with a merge commit. A PR stacked on another cannot use `gh pr merge`
  until the one below has merged; then retarget it with
  `gh pr edit <n> --base main`.
