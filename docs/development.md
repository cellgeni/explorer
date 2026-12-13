# Development

How to build and test the viewer, and how releases are cut. The
[README](../README.md#quick-start) has the short version;
[Profiling](./profiling.md) covers measuring loads and serving data locally.

## Setup And Checks

Use Node.js 26, the version CI uses, with the npm it comes with, and run the
commands from the repository root:

```sh
npm ci
npm run dev
```

The checks CI runs, in its order, and the preview the E2E tests use:

```sh
npm run format:check
npm run check:docs
npm run lint
npm run typecheck
npm run test
npm run build
npm run preview
```

`npm run format` and `npm run lint:fix` fix what they can. `npm run check:docs`
checks the Markdown (see
[Writing These Docs](./README.md#writing-these-docs)). `npm run examples`
rewrites `examples/index.json` and the table in `examples/README.md` after a
change to `examples/`, and `npm run open-items` lists the plan's open work.

`npm run test:coverage` runs the unit tests with V8 coverage, writes an HTML
report to `coverage/`, and fails below the thresholds in `vitest.config.ts`. CI
runs it on every pull request in a separate job that reports a drop without
failing the run. `main` has no branch protection, so no check blocks a merge;
by convention a pull request is merged once the format, lint, typecheck, unit
test and build job and the E2E smoke job pass. GitHub Pages deploys a push to
`main` only after its CI run succeeds.

## Python Console

The build includes the Python console's runtime under `pyodide/`: Pyodide and
NumPy, 16.5 MB (9.3 MB gzipped), loaded only when the console first opens.
The first build fetches NumPy's wheel from Pyodide's release, checks it
against Pyodide's lock file and keeps it in `node_modules/.cache`. The
console's Python package has its own tests:

```sh
uv run --project src/python pytest src/python/tests
```

## End-To-End Tests

End-to-end tests use the built app through Vite preview, in Playwright's
Chromium. Install it once, and again after Playwright is updated (on Linux,
`npx playwright install --with-deps chromium` also installs the system
packages it needs):

```sh
npx playwright install chromium
```

The `@smoke` tests answer data requests from fixtures and need no network;
they are the ones CI runs on every pull request:

```sh
npm run build
npm run test:e2e -- --grep @smoke
```

`npm run test:e2e` on its own runs the full suite, which adds the `@live`
tests: they load hosted datasets and every example in `examples/`, so they
need the network and take much longer.

The tests tagged `@cross-browser`, the essential reading, navigation,
selection and link flows, also run in Firefox and WebKit. Install those
browsers to run them, or pass `--project chromium` to leave them out:

```sh
npx playwright install firefox webkit
npm run test:e2e -- --project firefox --project webkit
```

The tests tagged `@private-s3` read a private bucket on an S3-compatible
store, [MinIO](https://github.com/minio/minio), with temporary credentials.
MinIO no longer publishes binaries, so build it from its release commit,
start it on port 9200, and give the tests its root user and password. Without
them the tests are skipped and say why:

```sh
GOBIN="$HOME/minio-bin" go install github.com/minio/minio@9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a
MINIO_ROOT_USER=explorer-root MINIO_ROOT_PASSWORD=explorer-root-secret-1 "$HOME/minio-bin/minio" server /tmp/minio-data --address 127.0.0.1:9200
E2E_S3_ROOT_USER=explorer-root E2E_S3_ROOT_PASSWORD=explorer-root-secret-1 npm run test:e2e -- --grep @private-s3 --project chromium
```

CI's `E2E private S3` job does the same, with the binary cached by the
commit, and sets `E2E_S3_REQUIRED=1` so a store that is not there fails the
tests instead of skipping them. It reports without blocking, and stays so:
MinIO is deprecated and may not be supported later.

On CI's Linux runner a WebAssembly trap, such as a read out of bounds, kills
Chromium's renderer instead of throwing, so a failure inside DuckDB, h5wasm
or a codec shows as Playwright's "Target crashed", up to a minute after the
step that caused it while the renderer dumps core. `DEBUG=pw:browser`
prints the renderer's output, with its stack and registers.

One smoke test runs the axe accessibility rules (WCAG 2.2 A and AA) on the
layer sections, the info drawer, the dataset menu, Help, Settings and the
Embedding panel, empty and with a fixture loaded. Known violations are
listed in `tests/e2e/axe-baseline.json`, and any other violation fails the
test. When you fix one, the test fails until you remove it from the list; to
rewrite the list, run:

```sh
UPDATE_AXE_BASELINE=1 npx playwright test --grep "axe baseline"
```

## Dev Server Headers

The Vite dev and preview servers send cross-origin isolation headers
(`Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`), which
[Deploy to S3](./deploy-to-s3.md) recommends for production too. The current
build works without them: nothing needs `SharedArrayBuffer`.

To measure main-thread work and load times, or to serve datasets locally with
byte ranges, see [Profiling](./profiling.md).

## Releases

To cut a release, open Releases > Draft a new release, create a new `vX.Y.Z`
tag on `main`, generate the release notes, and publish. The
[Release workflow](../.github/workflows/release.yml) then type-checks the tag,
runs the unit and E2E smoke tests, builds the app, and attaches it to the
release as `explorer-<tag>.zip`. Only its two `gh` steps receive the
repository token, which can write releases; installing dependencies, the
tests and the build run without it. Pre-releases get a zip too. To retry, or to
attach a zip to an older release, run the workflow manually with the tag.

The zip holds one `explorer-<tag>/` folder with `index.html`, `assets/`,
`LICENSE`, and a `version.json` that records the tag and commit. Asset paths are relative, so
the folder works when served from a domain root or any subpath. It has to be
served over HTTP; opening `index.html` from disk does not work. See
[Deploy to S3](./deploy-to-s3.md) for hosting it.
