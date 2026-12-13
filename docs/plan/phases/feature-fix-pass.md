# Feature-Fix Pass (After Phase 5)

- [ ] The pass stays open. Record fixes here as they close.

Fixes recorded:

- [x] ROI summary hung after Magic Lens scans. Transcript scans now use a
      separate DuckDB worker, and drawing an ROI aborts any lens scan.
- [x] Magic Lens hung. Lens scans now reuse the bounded ROI cell query, filter
      the cursor circle by centroid, and summarize genes through the matrix
      path instead of scanning `transcripts.parquet`.
- [x] The first ROI waited 20+ s for genes. Dataset warmup stays metadata-only;
      a separate ROI-gene warmup runs per dataset (first per viewport, then
      changed to once per dataset), and ROI drawing shows a preparing state
      until it is ready.
- [x] The activity log records timings for every ROI step.
- [x] Selected-cell detail loads all nonzero genes through the matrix/H5 path,
      and shows metadata and shape metrics (equivalent diameter, perimeter,
      axes, eccentricity, circularity) when boundary geometry exists.
- [x] Picking no longer depends on visible fill, with a point-in-polygon
      fallback.
- [x] Opacity sliders update immediately (`updateTriggers`).
- [x] Imported labels that collide after slugging keep unique IDs.
- [x] Cell Info lists the selected cell's annotation membership.
- [x] Custom image layers from remote OME-TIFF URLs, with prefixed channel IDs
      and removal. LZW and uncompressed tiles decode through geotiff.js; large
      LZW tiles use a preallocated buffer and lower budgets.
- [x] Exact transcript colours are deterministic per feature, with QV colouring
      as an explicit mode.
- [x] Visium HD ROIs load genes for all selected barcodes and label the panel
      `ROI genes`.
- [x] Transcripts stayed loading after a rerun for the same view. Selecting a
      gene with Feature filter set to All, or ViewerCore reporting the same
      view again as a new object, stopped the read, and the rerun skipped its
      unchanged request key. The effect cleanup now clears the key of a read it
      stops while that read is still running, so the rerun starts it again; a
      cancelled read (15.3-D) keeps its key.
- [x] Images placed at a negative origin (MERSCOPE mosaics, SpatialData
      translations) did not load the tiles left of x = 0 or above y = 0
      (fixed 2026-11-16). The morphology canvas clamped its prefetch bbox to
      x, y ≥ 0, so a view over x −400 to −200 of an image at x −600 requested
      only a tile at x 0–200, and a view whose prefetch bbox still ended left
      of 0 became an inverted bbox with no tiles. The bbox is no longer
      clamped: since the loaders' tile selection clips to the image itself
      (`tilesForBboxOnAxes`), the clamp only hid negative-origin tiles. Large
      raw LZW or uncompressed tiles have no prefetch margin and were not
      affected.
- [x] A failed Visium HD bin-size switch closed the dataset (2026-11-16).
      `useVisiumHdBinWorkflow` set the dataset load state to failed, so the
      start screen covered the tier still drawn. Now the dataset stays open:
      the bin control shows the error, a Fallbacks notice and the activity log
      record it, and selecting the size again retries it. A tissue image that
      fails during the switch is reported as a morphology error, not as a
      failed tier. Only a dataset's first load fails it.

## Code Review (2026-11-19 To 2026-11-24)

A code and documentation review in ten passes read every source file in
full. Each finding was shown by a failing test or browser check, and the
repair tasks were done almost all one PR each, with regression tests. Findings are
numbered EXP-001 to EXP-332 and tasks T01 to T207; each fix PR's description
gives its finding, the change and its tests. The first pass's report is on
branch `claude/review-document-4602a9`
([#199](https://github.com/cellgeni/explorer/pull/199), closed without
merging and kept as the record). The later passes' reports were not
committed.

| Pass | Date       | Scope                                                    | Findings    | P1  | P2  | P3  | Tasks     | Fix PRs      |
| ---- | ---------- | -------------------------------------------------------- | ----------- | --- | --- | --- | --------- | ------------ |
| 1    | 2026-11-19 | The whole repository, and 141 docs claims traced to code | EXP-001–042 | 4   | 9   | 29  | T01–T45   | #203 to #252 |
| 2    | 2026-11-21 | Images and rendering                                     | EXP-043–061 | 0   | 2   | 17  | T46–T57   | #255 to #267 |
| 3    | 2026-11-21 | HTTP, HDF5, archives, workers and Zarr                   | EXP-062–094 | 0   | 3   | 30  | T58–T76   | #269 to #287 |
| 4    | 2026-11-21 | Platform readers                                         | EXP-095–112 | 1   | 5   | 12  | T77–T90   | #289 to #302 |
| 5    | 2026-11-22 | Dataset loading and state                                | EXP-113–141 | 1   | 7   | 21  | T91–T105  | #304 to #318 |
| 6    | 2026-11-22 | Plots, Cell Query and shared scientific code             | EXP-142–172 | 0   | 5   | 26  | T106–T125 | #320 to #339 |
| 7    | 2026-11-22 | User state and exports, data contracts and detection     | EXP-173–220 | 0   | 7   | 41  | T126–T147 | #340 to #361 |
| 8    | 2026-11-23 | Other dataset code, collections and 3D                   | EXP-221–249 | 1   | 4   | 24  | T148–T165 | #363 to #380 |
| 9    | 2026-11-23 | UI shell logic and components, and the HDF5 file browser | EXP-250–294 | 0   | 10  | 35  | T166–T186 | #382 to #402 |
| 10   | 2026-11-24 | Stylesheets, an accessibility sweep, and sampled files   | EXP-295–332 | 0   | 4   | 34  | T187–T207 | #404 to #424 |

The [accessibility and UI review](#accessibility-and-ui-review-2026-12-08-to-2026-12-10)
of 2026-12-08 to 2026-12-10 followed these passes, with its own issue list.

In all, 332 findings (no P0, 7 P1, 56 P2, 269 P3) and 207 tasks, all merged
by 2026-11-24 (`24f0fd2`). The PR ranges hold a few PRs that are not review
fixes.

Not covered: no pass read hosted data or ran a `@live` test, so Xenium,
Atera and Visium HD, which have no offline fixture, were checked in code
and unit tests but not in a browser, nor were the Magic Lens, the
transcript and bin cards or the Transcripts section; no screen reader was
used; and only Chromium was run. Each pass also listed
leads, suspicions with no trigger shown; only the single-key shortcut lead
became an open item, closed below.

### Closed Open Items

- [x] A Settings switch that turns the single-key shortcuts off (the tool
      letters, `F`, `\` and `?`), on by default and remembered in the
      browser: Settings › `Single-key shortcuts`, kept through
      `Clear Saved Data` (`70e86f05`, 2026-11-28; C6 in the
      [review and hardening pass](review-hardening-pass.md)). They had
      worked anywhere but in a text field and could not be turned off,
      remapped or limited to the focused view, as WCAG 2.1.4 asks; 10x
      Explorer's work the same way. The review left this as a lead, decided
      on 2026-11-24.

## Accessibility And UI Review (2026-12-08 To 2026-12-10)

A review of accessibility (WCAG 2.2 AA), of usability for two kinds of
user, and of visual consistency, coordinated by Claude with Sonnet
subagents and approved by the owner at four checkpoints. Its record, with
the scope, decisions, checkpoints, fix PRs, walkthroughs and completion
criteria, is in the archive:
[Accessibility And UI Review](../archive/a11y-ui-review.md).

At close-out it had 184 issues. Of these, 149 were verified by a retest,
28 stay confirmed (7 medium, 21 low), 3 are open (low) and 4 were
rejected. No critical or high issue is left. The fix PRs
were #606, #609 to #620, #624, #626 and #627, each with regression tests.
The issue list is in the untracked review folder. Journey J9 (Phase 45's
Segment Region, 2026-12-13) added 15 issues after close-out, all fixed in
#683 and #685 and verified by a retest (see the archive record). The work
it left open moved here:

- [ ] Legend checkboxes are 13 px at 320 x 568 with Plots or Embedding open
      (ISS-071). A native checkbox ignores padding, and the Embedding window
      ends over the legend. **DECISION** (2026-12-13, the user): a
      custom-drawn legend checkbox with a 24 px target, rather than windows
      that stop above the legend on phones.
- [ ] Left by F16, or found in its retest (2026-12-10):
  - on selection boxes under about 48 x 36 px, the move grip lies partly
    under the corner buttons (ISS-182);
  - in WebKit, typing a column in Cell Query's "Add column" list at the
    position of the one just added fires no change event, so `Add Column`
    stays off (ISS-184, low confidence);
  - a mistyped folder on a host that answers 404 says none of the expected
    files were found, and an unreachable host is told to check CORS
    (ISS-136);
  - default class colours 9 to 12 have close pairs under colour-vision
    deficiency (ISS-105).
- [ ] Found in the J9 retest (2026-12-13): in WebKit, a DuckDB read that
      fails at the network names no file in the Issues card ("Cell
      boundaries … NetworkError: A network error occurred."), as WebKit's
      error text has no address and the caller passes none to
      `createStructuredLoadError` (ISS-200, low, low confidence).
- [ ] Partly fixed, left open at checkpoint 4 (owner, 2026-12-09):
  - contrast at the default opacities: ramp low ends and density squares
    (ISS-079), outlines (ISS-110), one-cell Gene vs gene bins (ISS-123),
    embedding points (ISS-121), and one Distinct pair at 4.7 (ISS-107);
  - ISS-105: a legend row does not highlight its class on the canvas;
  - plot marks take no keyboard focus; Show numbers is the route (ISS-118);
  - imported shapes cannot be hovered or picked (ISS-112), and the
    embedding names no class under the pointer (ISS-121);
  - the 3D stack is not centred beside the open settings card (ISS-173);
  - a tap shows no button name, and text triggers, disabled icon buttons
    and the narrow Tools and Panels menus keep native titles (ISS-030);
  - Enter on Screenshot and then Tab while its form loads leaves the
    popover (ISS-097);
  - Also search offers columns that cannot hold names; leaving them out
    needs a rule from the file (ISS-135);
  - "ROI 1" default names and the "Clusters" heading (ISS-140); panels
    beside are still "panels" in their own controls (ISS-141);
  - no field shows or selects the shared link, and its length is not said
    (ISS-174).
- [ ] Left in fix PRs whose issues passed the retest:
  - the embedding has a CSV but no on-screen table (F10, ISS-120);
  - each key press that moves a selection is its own undo step (F10,
    ISS-061);
  - Cell Query matches have no rings in the 3D views (F10, ISS-144);
  - no glossary in the Help popover (F10, ISS-149);
  - the 2D Legend stays behind a 3D view (F10, ISS-172);
  - `cell_area` names no unit, and the export Background and PNG size are
    not remembered (F12);
  - the collection description is in Dataset info only; no manifest field
    for class colours; position colours can repeat across two sets (F12).
- [ ] Wave 5, design system consolidation (outside this review's fix
      stage, owner 2026-12-09):
  - controls onto the primitives (ISS-009 to ISS-013, ISS-018);
  - tokens for spacing, radius, type and weights, with contrast tests for
    every surface (ISS-014, ISS-017, ISS-164);
  - shared chrome for windows, the legend and the sheet (ISS-032).
- [ ] Deferred features (owner, 2026-12-09): two genes shown apart
      (ISS-132) and a marker-gene ranking for a class (ISS-150).
- [x] Closed since the review (2026-12-11): the Selection GeoJSON names
      `coordinate_unit` only where the dataset's lengths are micrometres; the
      shapes export is `{dataset}-geometric-annotations.geojson`; Escape hides
      the 3D views' hover tooltips until the pointer reaches another item
      (all F12); Cell Query's "Add column" list keeps focus once every column
      is shown, reading `All columns shown` (ISS-183); a pressed toggle
      button (Redraw, Pick Point) is tinted in the accent (F11).
- [x] Closed 2026-12-13, with Phase 33's Known Gaps: the Neighbourhoods
      column labels, written vertically, are no longer clipped: their
      `max-height` is 32 ch, room for the 24 characters a label is cut to
      in the middle, as the labels down the side have (ISS-125).
- [x] A usability round with real users: colleagues, external users and
      users with disabilities, with SUS and a screen reader check. None took
      part in this review (D7, D8). **Not pursued.** **DECISION** (2026-12-13,
      the user): no sessions with users are planned.
