# Phase 19 — NDPI (Hamamatsu) Images

Shipped 2026-11-15. Requested as NDPI support, tried first on a Sanger kidney
section (`mp33.cog.sanger.ac.uk/public/ndpi/STAN-FC34A - BQ11-KID-21-PFPE-1-s1

- 2026-02-12 11.34.23.ndpi`: 604 MB, NanoZoomer C13210, 68,096 × 37,632 and
five 2× levels, 0.2212 µm/px). Before this phase, `.ndpi` URLs went through
  the plain TIFF loader, which refused the level as a 7.7 GB strip, so almost
  no slide opened (Phase 8 documented converting them).

## Product Decisions

- **DECISION:** Read NDPI in the TIFF loader, as for SVS and QPTIFF, rather
  than as a new platform: it is an image-only source, a custom layer, or a
  manifest `image` like any TIFF. See
  [image.md](../../modalities/image/tiff.md#ndpi).
- **DECISION:** Use the McuStarts tag, as OpenSlide does: each level is one
  JPEG, but the scanner lists where each restart interval starts, so a run
  of intervals decodes as a JPEG of its own (the level's header with the
  run's size, the intervals' data, restart markers renumbered). The level's
  JPEG header states a width of 0 when the level is wider than 65,535
  pixels; the run's size is written in instead.
- **DECISION:** Read whole MCU rows in bands of about 2 MiB, one request
  each, rather than each row's intervals in view. A full-resolution view
  reads about 20 times the bytes it shows (31 MB against about 1.5 MB), but
  reading only those intervals costs a request per 8-pixel MCU row (85 to
  170 per view), and the Sanger host answered in about 0.4 s per request on
  the network this was measured from. Bands are shared by every block across
  them.
- **DECISION:** Decode blocks of about 2,048 px of whole intervals (one
  3,584-px interval at full resolution) in the strip-band decode workers and
  cut 512-pixel tiles from them, so neighbouring tiles share a decode.
- **DECISION:** Add a level an eighth the size of the smallest when that
  level is over 2,048 px, decoded from each 8 × 8 block's DC term only (a
  `dcOnly` mode of the built-in sequential decoder). The BioImage Archive
  slide below has no level under 5,704 × 4,880, and its whole-slide view
  needed 120 tiles, past the scheduler's 96, so it drew with its corners
  missing.
- **DECISION:** Mark loaders whose tiles all come from shared reads
  (`tilesFromSharedReads`), so the scheduler stops treating their
  uncompressed 512-pixel tiles as large raw tiles (18 tiles, one request at
  a time).
- **DECISION:** Refuse files over 4 GB with a message to convert them. They
  keep the high bits of their offsets outside the TIFF fields, which geotiff
  does not read; no such file was at hand to test against. The message shows
  only when the reader can tell; on Zenodo it cannot (see
  [64-Bit NDPI Files](#64-bit-ndpi-files-over-4-gb)). Support was asked to be
  recorded, not built (2026-11-15). Superseded by the next decision.
- **DECISION (2026-12-11, Claude, asked to build the readers):** Read every
  NDPI's IFDs with its own directory reader
  (`src/tiff/ndpiDirectory.ts`), with the 8-byte IFD offsets and the arrays
  of upper halves, as tifffile does, rather than with geotiff's. The layout
  is the same below 4 GB, where every upper half is zero (checked on the
  Sanger slide), so one reader serves every NDPI. geotiff still reads the
  header and serves the bytes. The directories are geotiff's own
  `ImageFileDirectory` objects, so the level reader is unchanged.
- **DECISION (2026-12-11, Claude):** Leave out a stripped level whose IFD is
  past 4 GiB and that has more than one strip. The upper halves cover each
  entry's value field, so one strip's offset is whole, but a list of offsets
  keeps only their lower halves. No such level has been seen; the levels of
  Zenodo's slides have McuStarts, and their single-strip macro opens.
- **DECISION (2026-12-11, Claude):** Decode full-size blocks with the
  browser's JPEG decoder (`createImageBitmap`, read back through an
  `OffscreenCanvas` in the decode worker), and with geotiff's where the
  browser cannot. In headless Chromium a 3,584 × 128 block took 4.1 ms
  against 17.4 ms, and a 1,024 × 1,024 one 7.6 ms against 41 ms, with
  samples 0.86 apart on average (chroma upsampling). DC-term blocks keep the
  built-in decoder.

## Delivered

- [x] `.ndpi` URLs, and TIFFs with the NDPI format tag under another name,
      open the NDPI reader; `#ifd=N` still opens one IFD as a plain TIFF
      (the macro image of the Sanger slide is `#ifd=6`).
- [x] Levels from the images with a positive magnification in the focal
      plane nearest the focus, largest first. Levels with McuStarts are read
      by block; a small level without them (the Sanger slide's 2,128 ×
      1,176) is read whole as a stripped level. The IFD walk stops at the
      macro: 8 range requests to open the Sanger slide.
- [x] Pixel size from `XResolution` in centimetres; one RGB channel drawn as
      stored.
- [x] Tiles at every level of the Sanger slide, edge tiles included, within
      3 levels of tifffile's decode (libjpeg-turbo), 0.15 on average.
- [x] Opened in headless Chromium at 1,400 × 900 from a cold cache: the
      Sanger slide's whole-slide view in 0.8 s (12 requests, 1.0 MB) and a
      full-resolution view over tissue in 4.2 s (26 requests, 31 MB); BioImage
      Archive `S-BIAD2323` `component_B_hamamatsu_ndpi/c003_hamamatsu.ndpi`
      (609 MB, CC BY 4.0; 91,264 × 78,080, five levels, all with McuStarts)
      in 3.3 s (22 requests, 3.1 MB) and 2.7 s (30 requests, 17 MB).
- [x] Unit tests with a synthetic NDPI (Pillow JPEGs with restart markers,
      4:2:0 and 4:4:4, `src/test/fixtures/ndpi/make_fixtures.py`) served by
      range requests: every block decodes to the pixels of the whole image,
      at full size and from DC terms.
- [x] 2026-12-11: files over 4 GB open, read with the NDPI's own 64-bit
      layout (see [64-Bit NDPI Files](#64-bit-ndpi-files-over-4-gb)).
- [x] 2026-12-11: full-size blocks decode with the browser's JPEG decoder,
      about four times faster than geotiff's.

## 64-Bit NDPI Files (Over 4 GB)

Recorded 2026-11-15; built 2026-12-11.

**Layout.** Classic TIFF positions are 32-bit, so they cannot point past
4 GiB (4,294,967,296 bytes). Hamamatsu keeps the classic TIFF header and IFD
entries rather than switching to BigTIFF, and stores the upper 32 bits
elsewhere, as tifffile reads them:

- The header's first-IFD offset and each IFD's next-IFD offset are 8 bytes.
- After each IFD's next-IFD offset comes an array of 4-byte values, the upper
  32 bits of each entry's value field: offsets to tag data, and single LONG
  values such as `StripByteCounts`.
- The upper 32 bits of each McuStarts entry are in McuStartsHighBytes
  (65432).

Below 4 GiB every upper half is zero, and the file reads as a classic TIFF,
which is why geotiff opens smaller NDPI files.

**Test files.** Zenodo [10.5281/zenodo.8234093](https://zenodo.org/records/8234093)
("NDPI Bio-Formats artifact examples", CC BY 4.0, copied from images.jax.org):
`Topors_A-2634_OV_03.ndpi` (4,527,833,129 bytes) and
`Dguok_A_6275_Con_OV_01.ndpi` (4,508,030,965 bytes). The second, read with
tifffile over HTTP:

- 234,240 × 81,664 at 40×, then 58,560 × 20,416 (10×) and 14,640 × 5,104
  (2.5×), all with McuStarts, then the macro and the map.
- Every IFD is past 4 GiB; IFD 0 is at 4,300,882,058.
- Level 0's JPEG is 4,295,891,586 bytes, 924,290 past 4 GiB, so its last
  McuStarts entries carry an upper half of 1. Levels 1 and 2 and the macro
  start past 4 GiB.
- Level 0 has 61 restart intervals per MCU row, about 420 KB of JPEG per row
  on average.

**Before 2026-12-11.** geotiff took the lower half of the first-IFD offset
and read IFD 0 at 5,914,762, inside level 0's JPEG, so the open failed. The
file size that would have told the reader comes from `Content-Range`, which
Zenodo does not expose to scripts (its `Access-Control-Expose-Headers` lists
`Content-Type`, `ETag`, `Link`, and rate-limit headers), so from that morning
a failed open read the header's 8-byte offset and gave a message to convert
the file.

**What was built (2026-12-11).**

- `readNdpiDirectory` and `readNdpiDirectoryChain`
  (`src/tiff/ndpiDirectory.ts`) read an IFD's entries, its 8-byte next
  offset and its upper halves, and fetch tag data up to 1 KiB with the IFD
  in one batched read; larger arrays (McuStarts) are read when first used.
  A single LONG with an upper half, such as one strip's offset, becomes the
  whole number. Offsets fit JavaScript numbers.
- `combineNdpiMcuStarts` adds McuStartsHighBytes to McuStarts, and refuses
  a file whose two lists differ in length.
- `.ndpi` addresses, and Zenodo's `.ndpi/content` ones, open the NDPI reader
  from the header's 8-byte offset. An address without a suffix opens as a
  TIFF, where `isWideNdpi` (`src/tiff/loader.ts`) checks first whether the
  4-byte offset leads to no IFD and the 8-byte one to an IFD with the NDPI
  format tag, two small reads, and opens such a file as an NDPI.
- The over-4-GB message and the McuStartsHighBytes refusal are gone.
- Checked in headless Chromium against Zenodo's `Dguok_A_6275_Con_OV_01.ndpi`
  (4.5 GB): the whole-slide view opened in about 0.3 s from IFD reads at
  4.30 to 4.51 GB, and a full-resolution view of the slide's bottom edge
  read bytes 4,294,387,873 to 4,295,900,553, across 4 GiB, and drew as
  tifffile reads it.
- Unit tests build a sparse NDPI that starts 1,000 bytes past 4 GiB
  (`sparseNdpiFixture`, `src/test/ndpiFixtures.ts`), open it by name and
  without one at every level and its macro, and check that nothing between
  64 KiB and 4 GiB is read.

**Open question.** Whole-row bands suit level 0 of this slide poorly. A
1,400 × 900 view at full resolution spans about 85 MCU rows. The
bottom-edge view above read about 36 MB in 24 band requests, for about 1 MB
in the one or two intervals in view. Reading only those intervals would cost
about 85 requests per view, not yet measured; the choice could be made per
level from the number of intervals per row.

## Known Gaps

- [x] Files over 4 GB were not read. Since 2026-12-11 they are (see
      [64-Bit NDPI Files](#64-bit-ndpi-files-over-4-gb)).
- [x] On hosts that hide the file size, such as Zenodo, an NDPI over 4 GB
      failed with a parse error rather than the over-4-GB message. From
      2026-12-11 a failed open checked the header's 8-byte offset and the
      format tag of the IFD it points to; later that day such a file opened
      instead.
- [ ] Level 0 of a slide over 4 GB reads about 36 MB of whole MCU rows for
      a full-resolution view; reading only the intervals in view has not
      been measured (see the open question under
      [64-Bit NDPI Files](#64-bit-ndpi-files-over-4-gb)).
- [ ] A stripped level past 4 GiB with more than one strip is left out, as
      the NDPI keeps only the lower halves of a list of offsets. None has
      been seen.
- [x] Other focal planes had no `Z plane` control, and the macro image and
      map showed only through `#ifd=N`. Since 2026-11-30 planes are grouped by
      Z offset (tag 65424, read as nanometres as Bio-Formats does; a tag-less
      image is 0) and opened as `#z=N`, each read when first shown, and the
      Image section offers the macro image (`#ifd=N`, its own `XResolution`).
      The map is still only `#ifd=N`. Checked on a synthetic five-plane
      fixture only, as no real multi-plane NDPI was at hand.
- [x] An NDPI at an address without `.ndpi` did not open. Since 2026-11-30
      detection reads the file's TIFF header and first IFD by range last,
      once nothing else matched (two requests, as NanoZoomer writes IFD 0
      after level 0's JPEG), and opens one with tag 65420 as NDPI and any
      other TIFF as a TIFF (`sniffImageFile`, `src/tiff/tiffSniff.ts`).
- [x] Blocks decoded with `geotiff`'s JavaScript decoder (about 40 ms for a
      3,584 × 128 block in Node). Since 2026-12-11 full-size blocks decode
      with the browser's decoder, as SVS tiles do (`jpegBrowserDecode`,
      `src/codecs/tiffTile.ts`): 4.1 ms against 17.4 ms for such a block in
      headless Chromium.
- [x] A level whose restart intervals do not divide its MCU rows failed
      when its tiles loaded rather than at open (no such file has been
      seen). Since 2026-11-29 the open reads each level's first 4 KiB,
      usually its whole JPEG header, and checks its components, restart
      interval and MCU rows, so such a level is left out, or fails the open
      when it is the first. The bytes serve the first tile's read; on the
      Sanger slide they lie in the 64 KiB blocks the IFD walk reads, and it
      still opens in 11 requests.
- [ ] Fluorescence NDPI, and a real NDPI with several focal planes, have
      not been tried.
