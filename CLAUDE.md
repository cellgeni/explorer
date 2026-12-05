# Spatial Omics Explorer

A viewer for spatial-omics output that runs entirely in the browser and reads
data as it comes off the instrument, from S3-compatible storage or a local
server. React and TypeScript on Vite; deck.gl draws; DuckDB-WASM, hyparquet,
zarrita, h5wasm and geotiff.js read the files, mostly in Web Workers.
[README.md](README.md) is the overview and [PLAN.md](PLAN.md) the plan, with
each phase's status.

## Where Things Are Written

- [`docs/`](docs/README.md) says how the viewer works now. Start at its index.
  Every control is in [`docs/ui-reference/`](docs/ui-reference.md), a page per
  part of the interface; each platform's files and read paths are in
  `docs/modalities/`; the code layout and load pipeline are in
  [`docs/architecture.md`](docs/architecture.md).
- `docs/plan/` holds intent, decisions and dated progress: a file per phase
  or track in `docs/plan/phases/`, decisions 4.x in `decisions.md`, data
  contracts 5.x in `data-contracts.md`, and testing, CI and the refactor
  record in `engineering.md`.
- `docs/plan/archive/` is finished history. Its values may have been
  superseded since; check the current pages before relying on one.
- The reference datasets are in
  [PLAN.md](PLAN.md#reference-datasets); the gallery's manifests are in
  `examples/`.

## Commands

- `npm ci` installs, and its `postinstall` applies `patches/` with
  patch-package.
- `npm run dev` serves the app at `http://localhost:5173`.
- `npm test` (Vitest), `npm run typecheck`, `npm run lint`,
  `npm run format` (Prettier) and `npm run check:docs` (links, anchors, paths
  and table cells in the Markdown).
- `npm run test:e2e` runs Playwright against `npm run preview` on port 4173;
  `--grep @smoke --project chromium` is what CI runs on every PR.
- `npm run examples` rewrites `examples/index.json` and the table in
  `examples/README.md` after a change to `examples/`.
- `npm run open-items` lists the plan's open work.
- `uv run --project src/python pytest src/python/tests` tests the Python
  console's package.

CI runs Prettier, the docs check, ESLint, the typecheck, the unit tests and the
build, each even if an earlier one failed, then the Python package's tests and
the Chromium smoke tests.

## The Plan And The Docs

- The plan, [PLAN.md](PLAN.md) and the records in `docs/plan/`, is the source
  of truth for scope and sequencing. Work phase by phase. Do not start a phase
  until the previous phase's definition of done is met, unless the user
  explicitly changes the order. The user did this twice: to pull the first
  gene-expression slice ahead of Phase 4, and to start Phase 3 without JPEG XR
  and Z-stack.
- Each task is a checkbox and a small, reviewable PR.
- **DECISION** marks a default that has already been chosen. Deviate only on a
  concrete blocker, and record why in the PR.
- Where the POC already solves something, port and harden it. Do not
  reimplement it.
- Prefer small, pure, unit-tested modules over large stateful files.
- **Current sequence (2026-06-07):** fix existing functionality first, then
  optimize. The correctness pass needed before Phase 5.1 is closed. The broader
  optimization pass is still open.
- Phases 9 and 10 and the November 2026 rendering work were not planned in
  advance. They are recorded from commits, and their task lists describe what
  shipped.
- When a feature ships, update its phase file, its entry in
  [Status At A Glance](PLAN.md#status-at-a-glance), and the matching page in
  `docs/`, in the same PR.
- A new phase gets a file in `docs/plan/phases/`, named `NN-slug.md`, and an
  entry in the status list. It takes the next free number when its PR merges,
  not when the branch starts. Two branches that both add Phase N clash on that
  entry, and the one that merges second renumbers.
- Open work is an unchecked item in the phase or track file it belongs to,
  most under Known Gaps; `npm run open-items` lists them all, so there is no
  separate list to keep in step. When an item closes, tick it and move it
  under Closed Open Items in the same file. A finished one-off record, such
  as a review that has been acted on, goes in
  [`docs/plan/archive/`](docs/plan/archive/).
- How the docs are laid out, when to use a table, and the checks they must
  pass are in [Writing These Docs](docs/README.md#writing-these-docs).
- Working rules say what to do. Dated progress goes in the phase or track file.
- Code comments cite the plan by ID, not by file: `plan 15.2-A` is task A of
  15.2 in Phase 15's file, and `plan 15, D5` is decision D5 in that file.

## Conventions For Every Task

- **TypeScript in strict mode, with zero `any` in the data layer.** Model Arrow
  `bigint` vs `number`, cell-ID string vs integer pair, and µm vs px as distinct
  (branded) types, so the compiler catches conversions.
- **One coordinate module.** All screen↔data, µm↔px, and tile-bounds maths lives
  in `coords.ts`. It reads a `units` descriptor from the dataset.
- **Heavy data stays out of the global store.** The store holds descriptors,
  selection geometry, gene picks, view state, and UI flags. Arrow tables, typed
  arrays, and `ImageBitmap`s live in modules or caches, referenced by ID.
- **Decode and bulk parsing run in Web Workers.** The main thread schedules and
  draws. Transfer `ArrayBuffer`s and `ImageBitmap`s instead of copying them.
  The known exceptions are an
  [open item](docs/plan/phases/optimization-pass.md#known-gaps), and the
  moves so far are recorded in the
  [optimization pass](docs/plan/phases/optimization-pass/2026-11-13-worker-moves.md).
- **Every error reaches the UI.** No silent `console.warn`. A failed fetch, a
  403, a decode error, or a corrupt Zarr must be shown to the user.
- **Tests go in the same PR as the code.** A module without tests is not done.
- **Pin dependency versions.** No CDN `<script>` tags in the app bundle.

## Refactor Rules (2026-06-07)

- Shrink `App.tsx` by extracting coherent feature or domain boundaries, not by
  line count. `App.tsx` stays the orchestration root.
- Do not move state into Zustand just to make `App.tsx` shorter.
- Do not combine a refactor with behaviour changes. Keep product behaviour and UI
  copy unless a task explicitly asks for a change.
- No generic catch-all hooks such as `useAppState`.
- Avoid components with very large prop bags. Extract a view/model boundary
  together with the component, or leave the section in `App.tsx`.

## Definition Of Done

A task or phase is done when the code is typed and lint-clean, its unit and
integration tests pass in CI, it works against the demo dataset, and the phase's
exit criteria have not regressed. In practice, each phase closed after
`npm test`, `npm run build`, `npm run typecheck`, `npm run lint`, and
`npm run test:e2e` passed. Since 2026-12-02 `npm run check:docs` checks the
docs as well.

## Gotchas

- In a new worktree, run `npm ci`. If LZ4 or AnnData Zarr tests fail in an
  older one, its `node_modules` predates a patch: run `npx patch-package`.
- Never commit a `node_modules` symlink: `.gitignore` has `node_modules/`,
  which matches only a folder.
- Outside CI, `npm run test:e2e` reuses whatever already listens on port 4173,
  such as another worktree's `vite preview`, and tests that build instead.
  Stop it first, or point a temporary Playwright config at another port.
- Unit tests must not reach the network. App tests answer every `fetch` with
  `offlineFetch` (`src/test/appTestHarness.ts`), between tests too: loaders a
  test left running used to read the demo dataset and slow later tests.
- `src/App.test.tsx` waits on real timers, so its checks time out when the
  machine is busy, as in a full `npm test` beside a build. Run the file on its
  own before suspecting a change.
- jsdom's `window.localStorage` does not work under Vitest on Node 25 and
  later; give the code `memoryStorage()` (`src/test/memoryStorage.ts`).
- The Sanger buckets (`*.cog.sanger.ac.uk`) answer a missing key with 403,
  not 404, so a probe for an optional file has to treat 403 as absent.
- In zsh, `npx eslint $files` passes the list as one argument and lints
  nothing; pipe the names through `xargs`.

## Commits And Pull Requests

- No `Co-Authored-By` trailer in commits or PR descriptions.
- No absolute local paths (`/Users/…`) in committed files, review notes or PR
  text; use paths from the repository root.
- Leave auto-merge off: the user merges.
