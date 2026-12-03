# Cold TIFF Hosts Warmed While The Header Reads (2026-12-03)

Part of the [optimization pass](../optimization-pass.md).

Not one of the O tasks. From a cold start, the gallery's tonsil QPTIFF
(BioImage Archive S-BIAD2491, 19 channels, 13 GB) opened on four channels
with the whole slide in view took 4 s to auto-contrast when
`ftp.ebi.ac.uk` was quiet and 13–26 s when it was busy. The image stays dark
until then, in the 0–65,535 window.

## Where The Time Went

Traced in headless Chromium (Metal) on the published site, 1,728 × 1,000:

- **The tiles.** Auto-contrast and the canvas both read the coarsest tiled
  level, 18 tiles of 512 px per channel: 13.3 MB in 26 requests for four
  channels, each tile read once. Auto-contrast finishes last because it
  needs every tile.
- **New connections.** The host speaks HTTP/1.1 only, and Chromium opens up
  to six connections to it, each when a request needs one. The header's
  read opened the first; the tile reads, sent together, asked for five
  more. New TLS handshakes took 0.04–0.3 s at quiet times and 2–12 s at busy
  ones, so at busy times the tiles waited about as long again as the header
  had, while the one open connection served them one at a time. In the
  worst trace the header's handshake took 11.9 s, the others did not open
  in time, and all 26 tile reads went through one connection: 26 s.
- **An idle half second.** After the header's 2 MiB arrived, no request was
  sent for 0.5–0.6 s, with the main thread idle. geotiff's block source
  waited a timer turn before every read, to gather others with it, even a
  read its cache answered. Browsers hold a timer set from a timer for at
  least 4 ms, and the walk over 117 IFDs made about 90 such waits in a row.
- **Bandwidth.** About 4.4 MB/s on one connection and 8 MB/s over six, so
  the 13.3 MB take about 2 s even when every connection is open.

## Changes

- **geotiff** (`patches/geotiff+3.0.5.patch`). The block source waits and
  fetches only when the read adds blocks to fetch; a read its cache or a
  pending request answers goes straight on.
  `src/tiff/geotiffBlockReads.test.ts` walks 40 IFDs in one cached block:
  40 timers before the patch, none after.
- **Host warming** (`src/data/hostConnections.ts`). With a remote TIFF's
  first read, five one-byte reads (`Range: bytes=0-0`, `no-store`, low
  priority) go to the same URL, so their handshakes run while the header's
  does. A host is warmed at most once in 10 s; the BioImage Archive kept
  idle connections for 10–15 s.
  - They go 50 ms after the header's read. That read goes through the HTTP
    cache and they do not, so when an idle connection was open (after the
    `HEAD` a direct image URL is probed with) a warming read sent at once
    took it in 2 of 3 runs, and the header waited for a handshake of its
    own; at 20 ms it did in none of 3.
  - Unit tests turn warming off in `src/test/setup.ts`.
- **`scripts/range-server.mjs --connect-delay <ms>`** answers the first
  request on each connection that much later, as a slow handshake would.

## Results

The tonsil link's view and channels, through a copy of the example manifest
pointing at a `--mirror` of the file with 30 ms a request, until the four
channels have histograms. Production builds alternating: main, main with
the geotiff patch, and both changes. Three runs each, six without a
connection delay:

| Connection delay | Main        | geotiff patch | Both        |
| ---------------- | ----------- | ------------- | ----------- |
| 3,000 ms         | 7.53–7.67 s | 7.09–7.11 s   | 4.04–4.05 s |
| none             | 1.49–1.67 s | 0.96–1.00 s   | 0.96–1.14 s |

- With 3 s handshakes, warming saves one handshake: the tiles find six open
  connections when the header arrives.
- Without a delay, the patch starts the first tile read at 0.35–0.47 s
  rather than 0.89–1.06 s. An earlier batch of three had one run of 2.86 s
  with both changes, not repeated in the six above.

Against the BioImage Archive on a busy night (2026-12-03, 00:00–00:20),
whole loads took 3–58 s and varied with the host more than with the build:
header reads of 5–19 s (the handshakes traced took 4.6–7.0 s), 5 s before
the first byte of some tile reads, a truncated header. From the first tile
read to the histograms:

- Main: 2.3, 7.2, 10.2 and 31.3 s (4 runs)
- geotiff patch: 2.1–21.2 s, median 6.9 s (8 runs)
- Both: 2.0–2.5 s in 6 of 8 runs; 7.2 s in one where tile reads waited 5 s
  for their first byte, and 31.5 s in one that waited out a stalled
  request (see
  [Hosts That Stall Range Requests](../../../s3-cors-playbook.md#hosts-that-stall-range-requests))

In the traced runs with both changes, the header's read and the five
warming reads opened their connections together (7.0 s each in one) and the
header kept a connection of its own.

Leads:

- The image is drawn in the 0–65,535 window until auto-contrast finishes:
  at a busy host, a dark slide for seconds after its tiles have arrived.
  `provisionalContrast` (a manifest default or link value, added the same
  day) draws it in its loaded tiles' window meanwhile, when a dataset asks;
  the tonsil example does.
- The IFD walk reads its second 1 MiB block only after parsing the first;
  read together, they would save one round trip (0.2–0.8 s here) and 7 on
  the 61-channel scan, for 1 MiB too many on a QPTIFF whose IFDs fit one
  block.
- Warming covers TIFF files only. Other readers that open a file and then
  read many ranges from an HTTP/1.1 host (zipped SpatialData on the
  BioImage Archive, for one) wait for handshakes the same way.
