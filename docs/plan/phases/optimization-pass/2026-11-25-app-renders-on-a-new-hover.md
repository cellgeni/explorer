# App Renders On A New Hover (2026-11-25)

Part of the [optimization pass](../optimization-pass.md).

Task O6, [#440](https://github.com/cellgeni/explorer/pull/440). The viewer
reported a transcript hover to App on every pointer move, with the pointer's
position, so App and ViewerCore rendered once per move over one transcript.
Only the Transcripts section and the diagnostics dump read it, and neither
needs the position on every move. `useTranscriptHover` now returns the
current state for a hover over the same transcript or bin, so React skips
the render, and keeps the latest hover in a ref for the dump. App also
keeps its viewport detail when a report has the same box, cell count and
view (`sameViewportDetail`), and no longer stores the viewer's cell count,
which nothing read.

Measured with unminified production builds of main (`4fdf384`) and the
branch, each with a render counter (not in the PR), alternating, three runs
each, with GPU drawing. S5 is the hosted Xenium demo at zoom 5 with
transcripts on, the pointer moving every 40 ms for 5 s:

| Moves                              | Main: App / ViewerCore renders | Branch: App / ViewerCore renders |
| ---------------------------------- | ------------------------------ | -------------------------------- |
| About 100 moves on one transcript  | 100–101 / 100–101              | 1 / 0                            |
| About 100 moves across transcripts | 20 / 20                        | 20 / 20                          |

- **React's work** over one transcript fell from 331 ms to 60 ms per 5 s
  (one profile each). Main-thread totals barely changed, 1.8–2.2 s against
  1.8–2.4 s: about 1 s of the 5 s is deck.gl's picking reading pixels back
  on every move, in both builds.
- **S3** (the synthetic folder coloured by `M03a`, five zoom steps and a
  pan): App renders once less per step (3 → 2 before outlines load, 6 → 5
  on zooms that load more), and ViewerCore too. Main-thread time per step
  is within noise.
- **Memoising ViewerCore** was not done: in every render measured, at least
  one of its props had changed, so `React.memo` would have skipped none.

Leads:

- deck.gl's picking reads pixels back synchronously on each pointer move,
  about 1 s per 5 s of hovering.
- `estimateVisibleTranscriptsFromCells` takes 15–45 ms per settled view,
  even with no transcripts shown.
