# Phase 13 — QPTIFF Images

Shipped 2026-11-09. Requested to view Akoya PhenoCycler scans, using the
post-Xenium skin scan in BioImage Archive `S-BIAD3788`
(`PostXeniumAkoya/MH_BCN_skin_X0072771_post-Xenium_Scan1.er.qptiff`: 81 GB,
61 channels of 24,960 × 48,960 16-bit LZW, 0.505 µm/px).

## Product Decisions

- **DECISION:** Read QPTIFF in the TIFF loader rather than a new platform.
  It is an image-only source, a custom layer, or a manifest `image` like any
  TIFF; only the IFD layout and metadata differ. See
  [image.md](../../modalities/image/tiff.md#qptiff).
- **DECISION:** Walk the IFD chain once per file through a geotiff block
  cache (1 MiB blocks) and share it between channel loaders. Akoya writes all
  369 IFDs in the first 7.5 MB, so opening takes 8 range requests instead of
  370 sequential ones (about 63 s to EBI).
- **DECISION:** Read a channel's tile offsets on its first tile fetch. All
  channels' offsets as maps would cost about 35 MB here, and several hundred
  MB for whole-slide scans with 100 channels.
- **DECISION:** Images with more than six channels start with the first six
  on and auto-contrast only those; other channels are auto-contrasted when
  first turned on. Enabling and auto-contrasting all 61 would fetch about
  1,500 coarse tiles at load.

## Delivered

- [x] `.qptiff`/`.qptif` detection, plus QPI image descriptions in files
      with a `.tif` name.
- [x] Channels named by biomarker (fluorophore when blank) in scanner
      colours; pyramid from reduced-resolution IFDs; pixel size from
      `XResolution`.
- [x] Unit tests with an in-memory QPTIFF served by range requests.
- [x] Checked in the browser against the scan above: the IFD walk took about
      4.5 s (8 sequential 1 MiB reads); nuclei and Keratin 14 line up at full
      resolution with no tile seams.
- [x] The gallery example is BIA S-BIAD2491's PhenoCycler-Fusion tonsil scan
      since 2026-11-14 (#86): 19 channels, 13 GB, all 117 IFDs in the first
      1.85 MB, CC BY 4.0. `examples/bia/S-BIAD3788.json` was removed.

## Known Gaps

- [x] The stripped smallest pyramid level is not shown. **Not pursued**
      (2026-11-29): Akoya interleaves its strips with other data, so reading
      it costs more requests than the tiled level above saves in bytes. On
      the tonsil scan above (S-BIAD2491) the stripped level is 600 × 1,462,
      92 strips of 16 rows per channel (1.1 MB for DAPI); the strip reader,
      which joins strips up to 4 KiB apart, reads them in 56 requests,
      where the tiled 1,200 × 2,925 level above takes about 6 for 5.4 MB.
      Joining across 64 KiB gaps gives 33 requests and 1.6 MB, across 1 MiB
      9 requests and 8.4 MB. Built and measured in the browser against EBI
      (GPU Chromium, two runs each): the first view read 4.4–4.8 MB in 344
      requests rather than 17.7 MB in 48, and settled after 6.1–10.7 s
      rather than 4.1–6.1 s. The level stays out.
- [x] Auto-contrast reads the coarsest level's tiles one at a time: about
      15 s per channel against EBI. Closed by the optimization pass's O10
      (2026-11-26): see
      [Auto-Contrast Reads Tiles Together](optimization-pass/2026-11-26-auto-contrast-reads-tiles-together.md).
- [x] A QPTIFF can be added over Xenium as a custom image layer, but only
      placed by its own pixel size from the dataset's origin: it is not
      registered (moved, scaled or rotated), and the alignment CSV Xenium
      Explorer writes is not read. **Not pursued.** **DECISION** (2026-12-12,
      the user): registering a QPTIFF over Xenium is not pursued any
      further. Xenium Explorer's alignment CSV needs a matched H&E, most
      likely an NDPI, SVS or OME-TIFF; for now reading it is not followed
      either.
