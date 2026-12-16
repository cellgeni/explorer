# Layer Panel

Part of the [UI reference](../ui-reference.md).

The layer panel is an accordion with a section per layer. Each header has a
checkbox that hides the layer (`Show {layer}`), the name, its state (two lines
at most, so larger text does not cut a short one) and a dot while the section's
data loads; the header button opens and closes the section. Cells is open at
first, or the first section on an image. Sections stay mounted while closed, so
a gene search survives. `Layers panel` (titled "Hide layers (\)", "Show layers"
while collapsed; `aria-expanded` gives the state), or `\`, collapses the panel
to a 40 px strip and gives the canvas the space.

A control that takes itself away or turns itself off hands keyboard focus on
rather than dropping it to the page (`useKeepFocus`): a selected gene's,
class's or metadata track's Remove to the next one's, or the last one's, then
to the gene search or the Clusters heading once none is left;
`Load Annotations` while it loads and `Clear Annotations` to
`Annotation set`; and `Load Dataset` while the dataset loads to the address
field.

| Section             | Shown for     | Header state                                                        | The checkbox hides                                      |
| ------------------- | ------------- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| Image               | All           | "3 of 27 channels · z 8 of 15 · +1 layer", or "80%"                 | The image and custom layers                             |
| Cells (Spots, Bins) | All but Image | What colours them: "graphclust", "SNAP25", "4 genes"                | Cells, boundaries, bins, legend and 3D-view cells       |
| Segmentation        | Image         | "312,456 outlines", "Label mask", "10,000 cells", "Reading", "None" | The imported outlines (disabled until one is imported)  |
| Transcripts         | Xenium, Atera | "SNAP25 · density", "All features · points", "Off"                  | The transcript overlay (the same as `Show transcripts`) |
| Annotations         | All           | "2 shapes"                                                          | GeoJSON shapes                                          |

Hidden layers leave the deck.gl layer list (`cellsVisible` in
`createOverviewLayers`), so they cannot be hovered or picked; with Cells
hidden, neither Enter nor a click on a cell's place opens it. The link keeps
them (`hidden=`) and the open sections (`panel=`). Hidden annotation classes
are kept as `hiddenClasses=`, and sets hidden with their eye as `hiddenSets=`.
Alt-click on a class's checkbox shows only that class, as do Shift-click
(where the desktop takes Alt-click to move windows, as KDE and XFCE do) and
Enter on the checkbox, the keyboard's route.

## Image

- `Dataset image opacity`
  - Type: Slider 0–100%, step 5
  - Range / default: 100%
  - Notes: With channel controls present, opacity is applied per channel
- `Position`
  - Type: Select of the stage positions, by name or number; shows "position /
    count"
  - Range / default: The first, or `#p=N` on the image URL
  - Notes: When the dataset image is an ND2 taken at several stage positions;
    keeps the time point and z plane. A BigDataViewer dataset's views have it
    as `Tile` (tiles its registrations do not place), `Angle` or
    `Illumination` where only that varies, else `View`;
    a CZI's scenes as `Scene`; a LIF tile scan's tiles as `Tile` when the
    image URL names one (`#p=N`), the tile scan being stitched otherwise
- `Slide image`
  - Type: Select: Slide, Macro
  - Range / default: Slide, or the `#ifd=N` the address names
  - Notes: An NDPI opened from its file. Opens the choice as a dataset (the
    macro as `#ifd=N`); disabled while one opens. A BigDataViewer dataset whose
    setups differ in size has it as `Image`, listing each image's channels
    (`#image=N`); a LIF file of more than one image has it as `Image`, listing
    the images by their place in the project (`#image=N`)
- `Z plane`
  - Type: Slider over the planes; shows "plane / count · depth"
  - Range / default: Middle plane or `defaultZ`; NDPI: the plane at 0
  - Notes: OME-TIFF, OME-Zarr, ND2, CZI, LIF or BigDataViewer z-stack, or NDPI focal
    planes (depth is the Z offset, `0 µm (slide centre)`)
- `Time point`
  - Type: Slider over the time points; shows "point / count · time"
  - Range / default: `defaultT`, else the first
  - Notes: When the dataset image is an OME-Zarr with a `t` axis, or an ND2,
    CZI, LIF or BigDataViewer time-lapse; the time when `t` has a unit, the
    ND2 loop a period or the LIF time axis a length in seconds
- `Play time points`
  - Type: Icon button left of `Time point`; `Pause time points` while playing
  - Range / default: Paused
  - Notes: 2D only. Each time point shows once whole; stops on a slider move, 3D
    or a screenshot
- `Speed`
  - Type: Select: 1, 2, 5, 10 or 20 per second
  - Range / default: 5 per second
  - Notes: Under `Time point` in 2D; a slow time point waits, and none is
    skipped
- `Loop`
  - Type: Checkbox
  - Range / default: On
  - Notes: Under `Time point` in 2D; off stops at the last time point
- `View`
  - Type: Segmented: 2D, 3D
  - Range / default: 2D
  - Notes: OME-Zarr, OME-TIFF, BigDataViewer, CZI, LIF and ND2 z-stacks. 3D
    shows the [3D view](canvas.md#3d-view) over the canvas; `imageView`
- `Show beside`
  - Type: Button (two columns); `Show beside again` once shown
  - Notes: 2D with an image. A [panel](collection-bar.md#sections-side-by-side)
    of this image, linked, with its own channels; disabled with three panels
- `Tissue image`
  - Type: Select: High-res, Low-res, Full resolution, None
  - Range / default: High-res if present, else Low-res, else Full resolution
  - Notes: Visium. Lists the images the dataset can place (Full resolution
    when a manifest names it); switches in place, or reloads the view to or
    from Full resolution; `vimg`
- `Stain`, `Plane`
  - Type: Selects: the `.vzg` stains and None; the stain's z planes with their
    sizes
  - Range / default: DAPI at the middle plane when at most 100 MiB, else None
  - Notes: MERSCOPE with a `.vzg`. Each image is read whole; a change reloads
    the dataset; `mimg`
- `Morphology`
  - Type: Select: 2D (all stains), 3D DAPI stack
  - Range / default: 2D
  - Notes: Atera with both images. A change reloads the dataset; the stack gets
    `Z plane`; `aimg`
- Image channels
  - Type: `MorphologyChannelControls`
  - Range / default: See below
  - Notes: When the image has channels
- `Store images`: `Add <name>`
  - Type: A button per image
  - Notes: SpatialData, for the other images of the coordinate system shown.
    Adds the image as a custom layer placed by the store's transformations;
    reads `<name> added` once it is a layer, and waits while a layer opens.
    See [Other Images As Layers](../modalities/spatialdata.md#other-images-as-layers)
- `Custom image URL` + `Load Layer`
  - Type: URL form
  - Notes: Once a dataset is ready. An image group of the open SpatialData
    store, in the coordinate system shown, is placed by the store
- Custom layer rows
  - Type: Name, channel count, `x` remove (a drawn cross), opacity slider
    (100%), `Z plane` and `Time point` sliders
  - Range / default: Middle plane or `defaultZ`; the time point the image
    opens on
  - Notes: Per loaded custom layer; `Z plane` only for an OME-TIFF, OME-Zarr or
    ND2 z-stack, `Time point` only for an image with time points, and each
    moves that layer alone

A custom layer's `Z plane` works as the dataset image's does, on that
layer's image alone. It shows "plane / count", with the depth from the first
plane where the file gives a plane spacing, and opens on the middle plane,
or the `defaultZ` an OME-Zarr names. The dataset image and the other layers
keep their planes. A screen reader names the slider for its layer
("he.ome.tif Z plane"), because several can be open. The new plane fills in
tile by tile, where the dataset image's waits until the view is whole.
A layer's `Time point` works the same way, without `Play`, on an image
with time points (OME-Zarr, ND2, CZI, LIF, BigDataViewer); it opens at the
image's own time point and is named for its layer ("cells.ome.zarr time
point"). A plane and a time point asked for together open together.
`Position` has no custom layer control: a layer opens at its image's own
position. The share link records the plane as `customImageZ` and the time
point as `customImageT`; a manifest or collection entry cannot name
either.

### Image Channel Controls

`src/features/morphology/MorphologyChannelControls.tsx`, one row per channel
(custom layer channels are named "Layer / Channel").

With 2 or more channels (`CHANNEL_SETS_MIN_COUNT`), `Channel sets`
(`src/features/morphology/ChannelSetControls.tsx`, plan 44) heads the list:
named groups of channels turned on and off together, such as tissue
structure, immune and macrophage markers. A channel can be in several sets.
A panel's `Channels` popover lists the same sets and applies them to the
panel's own channels.

- Set row checkbox (set name)
  - Notes: Ticked when every channel of the set that the image has is on, a
    dash when some are. Ticking turns them on, auto-contrasting those that
    still have their first window. Unticking turns them off, except channels
    another ticked set holds (a set with a dash holds none). Disabled when the
    image has none of them
- Count
  - Notes: "3 channels"; "2 of 3" when the image lacks some, which the row's
    tooltip names; "None here"
- `Only` (`Show only {set}`)
  - Notes: Turns the set's channels on and every other channel off; disabled
    when only they are on, or the image has none of them
- Pencil (`Edit {set}: its name, place and channels`)
  - Notes: Opens the set's Edit strip under its row, or closes it
- Edit strip: `Name`, `Move Up`, `Move Down`, `Use Channels On`, `Done`
  - Notes: `Move Up` and `Move Down` move the set a place in the list;
    `Use Channels On` makes it the channels that are on, disabled when none
    are or it already is. `Done` or Enter keeps the name typed, refused (and
    said) when empty or another set's in any case; Esc closes the strip
    without it
- `x` (`Remove {set}`)
  - Notes: Removes the set and offers Undo, which puts it back in its place
- `Channel set name` + `Save Set`
  - Notes: Saves the channels that are on, under the typed name or, without
    one, the first three channel names ("CD3, CD8, CD45 +2"), numbered where
    a set of other channels has that name. A typed name replaces the set of
    that name (any case). New sets go first. Disabled with no channel on

A set lists its channels by name, or by ID where another channel of the image
has the same name, and matches channels by ID or by name in any case, so a set
saved on one section matches the same stains on another. A set holds no
colours or windows. The sets come from the link (`channelSets`), else the
[dataset manifest's](../dataset-manifest.md#defaults) and
[collection's](../dataset-collections.md#defaults) `channelSets`, and are
kept until another dataset opens. Another section of the open collection
keeps them as they are, with the sets saved or removed by hand, as a link's
sets open.

With 8 or more channels (`CHANNEL_FILTER_MIN_COUNT`), a filter sits above the
rows and stays at the top of the panel while they scroll:

| Control           | Notes                                                                        |
| ----------------- | ---------------------------------------------------------------------------- |
| `Search channels` | Case-insensitive match on any part of the channel name                       |
| `Active only (N)` | Shows only the channels that are on; N counts them. Combines with the search |
| Count             | "61 channels", or "3 of 61" while a filter hides some                        |

The filter is not saved in the share link.

With 2 or more channels, an `All channels on` checkbox heads the rows, as the
annotations' all-classes checkbox heads a set's classes: ticked when every
listed channel is on, a dash when some are. Ticking turns on the ones that are
off, auto-contrasting those that still have their default window; unticking
turns them all off. While the filter hides some channels it reads
`All matching channels on` and acts only on the channels listed, and with
none listed it is disabled. Turning every `Active only` channel off empties
the list, so focus moves to `Active only`.

Each row has:

- Visibility checkbox (channel name): First channel on for Xenium; first six on
  for Image and SpatialData. Turning on a channel that still has its default
  window auto-contrasts it
- Colour picker: Hidden for native RGB images
- `Auto`: Recomputes the contrast window from the coarsest level. Runs on load
  for every channel, or only the channels that are on when there are more than
  six. A compact secondary button: warning yellow is kept for warnings, and the
  loading list's spinner and bullets take the accent
- Min / Max: Contrast window. A Min or Max set while auto-contrast runs is kept;
  the result then updates only the histogram. A Min at or above the Max is
  kept while the other is changed, but both are marked invalid with "The
  minimum must be below the maximum, 3000" under them
- Histogram: 32 bins from the last auto-contrast, an image named
  `{channel} histogram` with its range, samples and fullest bin ("DAPI
  histogram, from 0 to 4,095, 26,214 samples; most from 128 to 256")

## Segmentation

On image sources (`src/features/sections/SegmentationSectionBlocks.tsx`):
a segmentation imported onto the image and drawn as outlines, which
`Measure Cells` turns into the image's cells. On Xenium and Atera the
section holds the Segment Region group alone (see
[On A Xenium Or Atera Run](#on-a-xenium-or-atera-run)). See
[Imported Segmentations](../image-only-and-geojson.md#imported-segmentations)
and [Cells From A Segmentation](../image-only-and-geojson.md#cells-from-a-segmentation).
With none imported, the section is the import form:

- `Segmentation URL` + `Load`
  - Type: URL form
  - Notes: An http(s) URL
- `Format`
  - Type: Select: From the name, Label TIFF, Label OME-Zarr, Label NumPy,
    GeoJSON, WKT, Parquet
  - Default: From the name
  - Notes: Needed when the name has no recognised extension
- `Coordinates`
  - Type: Select: Image pixels, Micrometres
  - Default: Image pixels
  - Notes: Polygon formats; disabled for a label format, which is placed over
    the image
- `Open File`
  - Type: File picker
  - Notes: A local file, read in place; not kept in the link. An OME-Zarr mask
    is opened as a folder
- `Open Folder`
  - Type: Folder picker
  - Notes: An OME-Zarr label image's own folder (with its `.zattrs` or
    `zarr.json`), read in place; not kept in the link

While a file is read the form shows how many outlines it has so far; a file
that cannot be read shows why under the form. Once imported, the section
shows:

- Segmentation row
  - Type: File name; format and size or count; `x`
  - Notes: `x`, a drawn cross named "Remove {file}", removes it, back to the
    form
- Placement notice
  - Type: Text
  - Notes: When polygons reach beyond the image or crowd its top-left corner
    (wrong units), or a mask is not the image's shape
- Classes
  - Type: List: colour, name, outline count
  - Notes: A GeoJSON's QuPath classes; their outlines are drawn in these colours
- `Outline colour`
  - Type: Colour picker, labelled on screen
  - Default: Green
  - Notes: Outlines without a class; not in the link
- `Outline opacity`
  - Type: Slider 0–100%, step 5
  - Default: 100%
  - Notes: Not in the link
- View line
  - Type: Text
  - Notes: "2,576 outlines drawn.", "Zoom in to draw outlines: 81,900 in view,
    over the boundary limit of 50,000.", or "Zoom in to trace the mask's
    outlines."

The header checkbox shows and hides the outlines; they are shown each time
one is imported. With a Segment Region preview the header's summary counts
it too: "Preview · 25 cells" with none imported, "2,576 outlines · preview
25 cells" with one; the preview has its own checkbox. Hovering an outline shows its ID (the label value, or the file's ID), its
vertices and area, with Cell "Segmented".

Under them, the Cells group (`src/features/segmentation/useImageCellsModel.ts`,
plan 34):

- `Resolution`
  - Type: Select: each pyramid level, its µm/px and read
  - Default: The coarsest whose median cell holds 25 pixels
  - Notes: The read is every measured channel's, for the whole level: exact for
    a TIFF, "up to" for OME-Zarr. A mask's median cell comes from the whole
    labels of a few traced windows; without one, the image's default level (plan
    26, D5). Hidden for an image with no channels to measure and polygons
- `Measure Cells`
  - Type: Button
  - Notes: Opens the cells view. Disabled while measuring and for a refused
    level: over 32 GiB read, or, for a mask, a level whose cell raster would
    take over 1 GiB
- Question
  - Type: Text, `Measure`, `Cancel`
  - Notes: "Measuring reads 9.5 GiB. Measure?" over 4 GiB
- Progress
  - Type: Text, `Cancel`
  - Notes: "Measuring: CD3, 2 of 19 channels · 8%", or "Finding the mask's cells
    · 40%"; `Cancel` keeps the image view

The group's note says what becomes a cell (each outline, or each label of
the mask) and how many channels are measured, and that an RGB image's are
not. In the cells view (platform "Image with cells") the section shows
instead:

- Segmentation row
  - Type: Text
  - Notes: File name, "10,000 cells · 24 channels"
- Measurement
  - Type: Text
  - Notes: "Measured at level 1 (2 µm/px): 110 MiB read in 1.7 s."; "Every
    channel came from the measurements this browser kept from an earlier visit."
    when kept
- Notices
  - Type: Text
  - Notes: Outlines off the image left out; repeated IDs given a suffix
- `Image Only`
  - Type: Button
  - Notes: Back to the image and its outlines, without cells

Under them, outside the cells view, the Segment Region group
(`src/features/sections/SegmentRegionBlock.tsx`,
`src/features/segmentation/useSegmentRegion.ts`, plans 45 and 46) runs
Cellpose-SAM or StarDist on a region of the image in the browser, to find
the settings for segmenting the whole image with Cellpose or StarDist
elsewhere. Cellpose-SAM needs WebGPU with a graphics adapter and
`Float16Array`; elsewhere it says so and `Run` is disabled, and nothing is
downloaded. StarDist runs on the CPU in every browser. Channels or a level
that a link or manifest names and the image lacks are named in a notice
under the group's hint, above the inputs.

- `Model`
  - Type: Select: "Cellpose-SAM · cells", "StarDist · fluorescent nuclei"
  - Default: Cellpose-SAM, unless a link or manifest names StarDist
  - Notes: StarDist is `2D_versatile_fluo`, for nuclei in one fluorescence
    channel. Each model keeps its own inputs, normalisation and thresholds
    while the image is open; the region and level are shared. Off while a
    run is under way
- Inputs
  - Type: Up to three for Cellpose-SAM and one for StarDist, each a list of
    channel chips with `x` (a drawn cross named "Remove DAPI from input
    1"), `Add to input N` and, with two channels or more, `Merge input N`:
    Maximum or Sum
  - Default: The channels shown, one to an input; an RGB image's red, green
    and blue. StarDist takes the first of them
  - Notes: `Add Input` adds one, up to three; StarDist has none. Each
    channel is normalised before an input merges them
- `Region`
  - Type: Select: Current view, then each selection (on a run) and drawn
    shape, newest first
  - Default: The newest selection or shape, or the view
  - Notes: A shape's box is segmented; only cells whose centre lies inside
    the shape are kept
- `Resolution`
  - Type: Select: each pyramid level and its µm/px
  - Default: Level 0
  - Notes: The size line under it gives the region at that level
- Size line
  - Type: Text
  - Notes: "1,096 × 1,188 px"; over 2,048 × 2,048 px `Run` asks first, and
    over 4,096 × 4,096 px it refuses and says to pick a coarser level
- `Diameter and normalisation`
  - Type: Closed part, its summary naming what it holds: "Defaults",
    "Diameter 24 px · normalisation of 1 channel"
  - Notes: Holds Normalisation and `Diameter`. Named `Normalisation` for
    StarDist, which has no diameter
- Normalisation
  - Type: Two numbers per channel, low and high
  - Notes: Each channel's 1st and 99th percentiles over the whole image
    (StarDist: 1st and 99.8th), read when `Run` first starts; editable after
- `Diameter`
  - Type: Number, px, blank for none
  - Default: Blank (no resize, as Cellpose 4)
  - Notes: Cellpose-SAM only
- `Run`
  - Type: Button, then a question, progress and `Cancel`
  - Notes: The first run of each model asks "Cellpose-SAM downloads 617 MB
    once…" or "StarDist downloads 6 MB once…", "…Download?"; progress names
    the step and the tile. Screen readers hear the step, and its progress
    every 10%. With no channel in any input,
    "Add a channel to an input to run." under it says why it is off. A
    download or read that gets no answer says what to check: for the
    weights, the network and that huggingface.co and hf.co can be reached
- Result
  - Type: Checkbox, count and `x`; `Preview colour`, labelled on screen; a
    summary
  - Notes: "324 cells · 1,536 × 512 px at level 0 · Cellpose-SAM 14.5 s, 24
    tiles", "1,240 cells · 1,270 × 1,377 px at level 1 · StarDist 1.7 s, 4
    tiles"; a notice, announced, when the inputs, region, level,
    normalisation or diameter changed since the run. The preview is cyan
    until `Preview colour` changes it, which shows on H&E and fluorescence
    and apart from the imported segmentation's green
- `Compare with`
  - Type: Select: Cells, Nuclei
  - Default: Cells for Cellpose-SAM; Nuclei for StarDist where the run has
    them
  - Notes: On a Xenium or Atera run; Nuclei where the run has them. Shown
    with two choices
- Agreement line
  - Type: Text
  - Notes: On a run: "2,049 run cells · 1,439 matched at IoU ≥ 0.5 · F1
    0.72 · median IoU 0.71 · 127 split, 109 merged"; "Reading the run's
    cells in the region..." first; over the boundary limit it says so
    instead. Each is announced as it replaces the last. Outlines that cannot
    be read are named with what to check, as the view's own reads are
- `Use as Segmentation`
  - Type: Button
  - Notes: Image sources only. Makes the preview the image's imported
    segmentation, after a question when one is open, so `Measure Cells`
    measures it
- `Download Mask`
  - Type: Button
  - Notes: The preview's label mask at its level as `cellpose_masks.npy` or
    `stardist_masks.npy` (uint32, the region's rows and columns)
- `Thresholds`
  - Type: Part, its summary naming the thresholds changed: "Defaults",
    "Flow 0.6 · minimum size 30 px", "Probability 0.6 · overlap 0.4"
  - Notes: Closed until there is a preview to tune, then open, unless opened
    or closed by hand
- `Flow threshold`, `Cell probability threshold`, `Minimum size`,
  `Iterations`
  - Type: Numbers
  - Default: 0.4, 0, 15 px, blank (Cellpose's default for the diameter)
  - Notes: Cellpose-SAM's. A change recomputes the masks from the last
    run's network output without running the network again
- `Probability threshold`, `Overlap threshold`
  - Type: Numbers, 0.1 to 0.99 and 0.01 to 0.99
  - Default: StarDist's own for the model, 0.479 and 0.3
  - Notes: StarDist's. A nucleus less probable than the first is dropped,
    and one that overlaps a more probable one by more than the second share
    of the smaller's area. A change reruns only that choice and the drawing,
    from the nuclei the last run kept above 0.1
- `Export`
  - Type: Closed part, with a preview
  - Notes: Holds `Copy Script`, `Download Script` and `Download Settings`
- `Copy Script`, `Download Script`, `Download Settings`
  - Type: Buttons
  - Notes: A Python script, saved as "segment_cellpose.py", that segments the whole
    image at the level with the same inputs, fixed normalisation and
    thresholds, and the same as JSON (`cellpose_settings.json`). For
    StarDist, "segment_stardist.py" and `stardist_settings.json`: StarDist
    0.9.1 on TensorFlow, its tiles cut as the preview's (one per 1,024
    pixels each way)
- Model line
  - Type: Text and `Remove Model`
  - Notes: "Cellpose-SAM (617 MB) is kept in this browser.", "StarDist (6
    MB) is kept in this browser."; `Remove Model` deletes the model chosen,
    and Clear Saved Data both

The preview is drawn as its own outline layer beside an imported
segmentation; hovering an outline names its label. The link keeps the
model, inputs, level, normalisation, diameter and thresholds
([`segment`](shareable-url.md)), not the region or the preview, and a
dataset manifest or collection can set them
([`defaults.segment`](../dataset-manifest.md#defaults)). They fill the group
when the image opens; nothing is downloaded or run until `Run`. Another
image starts the group again from them.

A control that takes itself away or turns itself off hands focus on: `Run`
to the question or the progress, `Download` to `Cancel`, the end of a run to
the preview's checkbox (or back to `Run` after an error), `Cancel` and the
removals to `Run`, a channel's `x` to the next `x`, the `x` of an input's
only channel (which removes the input) to the next input's first `x`, else
the one before's last, else `Add Input`, the last channel added to its `x`,
the last `Add Input` to the new input, and the replace question's `Cancel`
to `Use as Segmentation`.

### On A Xenium Or Atera Run

A run's segmentation comes with it, so its Segmentation section imports
none: it holds the Segment Region group alone, run on the run's morphology
image (plan 45, D20). The header's checkbox shows and hides the preview, and
is ticked only while one shows; its summary is the preview's cell count,
"Running · 40%", "Hidden" or "No preview". `Region` lists the run's selections as well as drawn shapes.

After a run the group reads the run's cell outlines in the region, through
the reads the view uses, and matches them with the preview (plan 45, D21):
each outline is filled through the pixel centres at the run's level, and
cells pair when their intersection over union (IoU) is at least 0.5, as
`scripts/cellpose-fidelity/compare.py` pairs them. A run's cell holding half
or more of each of two preview cells or more counts as split; a preview cell
holding half or more of each of two run cells or more, as merged. A
threshold change matches the new masks without reading the outlines again.
A region holding more of the run's cells than the boundary limit is not
matched. The export's script stops over HTTP when a picked stain is in
another file of the image, which `tifffile` reads only from a local copy.

## Cells, Spots or Bins

Titled Spots on Visium and Bins on Visium HD. Its parts, top to bottom:

**Appearance**

The boundary checkboxes sit in columns at least 8rem wide, so larger text gives
one column, and their labels wrap rather than being cut.

- `Cell boundaries`
  - Type: Checkbox
  - Default: On for Xenium and SpatialData, and AnnData with attached labels;
    off for Visium HD
  - Notes: For AnnData other than Visium, outlines come from a label mask or
    polygons attached by a
    [manifest](../dataset-manifest.md#anndata-with-an-image) or
    [collection](../dataset-collections.md#labels); without them there are none.
    In the main view each light outline has a dark 3 px line under it, so it
    reads over a bright image channel; `Cell boundary opacity` fades both
- `Nucleus boundaries`
  - Type: Checkbox
  - Default: Off
  - Notes: Xenium, Visium HD, Atera, and SpatialData stores with a nucleus
    shapes (`nucleus_boundaries`) or labels (`nucleus_labels`) element
- `Show off-tissue spots`
  - Type: Checkbox
  - Default: Off
  - Notes: Visium, when obs `in_tissue` marks spots off the tissue. Reloads the
    dataset without reading the file again; genes, colours and the ROI are kept.
    `voff`
- `Cell fill opacity`
  - Type: Slider 0–100%, step 5
  - Default: 50%
  - Notes: Also the opacity of the labels raster (`Draw as` below)
- `Cell boundary opacity`
  - Type: Slider 0–100%, step 5
  - Default: 50%
- `Cell point size`
  - Type: Slider 0.5×–32×
  - Default: 1×
  - Notes: Multiplies the size of cells drawn as points and their on-screen
    limits. Steps 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32. Cells
    without an area are 10–20 µm across at 1×. Above 20,000 cells, the on-screen
    limit is smaller at the full view, by the square root of the count, and
    doubles per zoom level. `cellSize`
- `View`
  - Type: Segmented: 2D, 3D
  - Default: 2D
  - Notes: H5AD and AnnData Zarr whose obsm `spatial` has a third column,
    placing cells in 3D. 3D shows the [3D cell view](canvas.md#3d-cell-view)
    over the canvas; `cellView`
- `Bin size`
  - Type: Segmented: 16 µm, 8 µm, 2 µm
  - Default: 16 µm if present, else 8 µm
  - Notes: Visium HD, in the "Visium HD dataset" panel with "Dataset type" and
    "Active bins" rows. Undetected tiers are disabled

For SpatialData cells outlined from a labels element (a table that annotates
labels), `Draw as` (Segmented: `Outlines`, `Raster`, `Both`; default `Outlines`)
shows under `Cell boundaries` while it is on. `Raster` paints each label's
pixels in the colour of its cell's point, at the `Cell fill opacity`: the class,
gene expression, or metadata colour, the default fill with no colouring, and
nothing for a cell in a hidden class; a label with no table row has a colour of
its own. Chunks are read once and recoloured without reading again. Outlines
are still read in `Raster`, drawn without lines or fills, so cells can be
hovered and clicked; `Both` draws them over the raster. A labels element with no
coarser level shows "Zoom in to draw the label raster" under the control until
the view covers 16 million label pixels or fewer. The choice is not in the link;
screenshots draw the outlines, and compare panels draw no raster. See
[Labels As A Raster](../modalities/spatialdata.md#labels-as-a-raster).

**Colour by**

- `Cell color`
  - Type: Select
  - Values / default: Gene expression, **Transcript count**, Cell area,
    Annotations, Metadata, Distinct
  - Notes: Gene expression colours cells by the selected genes, and is offered
    once a gene is picked; the other modes ignore them. Annotations appears once
    annotations are loaded; Metadata once a metadata track is loaded
    (H5AD/SpatialData numeric obs, or imported). Transcript count and Cell area
    are listed only when some cell has a value for them (an AnnData table's
    cells have a transcript count of 0 and no area); the mode in use stays
    listed, and both are listed until the overview is read and for Visium HD
    bins. Distinct appears once there are two cells or more (not for Visium HD
    bins); see below
- Distinct line
  - Type: Text
  - Notes: When `Cell color` is Distinct. "Finding each cell’s neighbours…"
    while the cells are coloured, then "Cells within 13.8 µm of each other have
    different colours.", adding "Where every colour is that near, n cells take
    the one farthest away." for crowded cells, or that neighbours may share
    colours over the pair limit
- `Metadata track`
  - Type: Select
  - Values / default: "{label} ({min}-{max})"
  - Notes: When `Cell color` is Metadata. H5AD/SpatialData tracks read their
    values on first selection; a failed read is logged in the activity log and
    tried again when the track, or Metadata, is chosen again

Distinct (`src/features/neighbourhood/distinctColors.ts`, plan 43) colours each
cell in one of 12 colours that no cell within the reach has (Trubetskoy's, with
olive and beige for magenta and lime, which looked like teal and yellow under
colour-vision deficiency). The reach is 1.25 times the median distance from a
cell to its sixth nearest (over 4,096 cells spread through the table; with fewer
than seven cells, the farthest other cell), so it takes in a cell's touching
neighbours. Each cell prefers a colour its row picks, so the colours look
varied; a cell whose neighbours hold every colour takes the one whose nearest
holder is farthest. Points, outlines (filled, as for classes), the labels
raster, screenshots, the image's 3D view and the 3D cell view take the
colours; the legend shows none. The colours are found in a worker, once for each set of cells, and kept
when another mode is chosen. `cellColor=distinct` in the
[link](shareable-url.md).

**Clusters** (Xenium, Atera, Visium, H5AD, SpatialData; plan 15, D4)

Under `Cell color`, before the genes, so both ways of colouring cells are on the
first screen; the metadata tracks list stays under the genes.

- `Annotation set`
  - Type: Select
  - Values / default: None, All, dataset groups; **graphclust** or the first
    group (Xenium, Atera, Visium HD), **None** (H5AD/SpatialData)
  - Notes: Groups come from `analysis.zarr.zip`, categorical `obs` columns, or a
    Visium HD bin size's `analysis/clustering/*/clusters.csv`. Columns that
    identify cells (`*_ontology_term_id`, `observation_joinid`, or more than 500
    categories) are listed under "More columns", and All leaves them out
- `Open N Sections`
  - Type: Link
  - Notes: H5AD with an obs column named like a section column (`section`,
    `sample`, `library_id`, …) of 2 to 500 labels or numbers, or a Visium H5AD
    with several libraries and an obs column naming each spot's library, opened
    whole outside a collection. A plain click opens the table split into one
    dataset per section as a collection, in place; a middle or modified click
    opens the link in a new tab. See [Sections Of One
    Table](../dataset-collections.md#sections-of-one-table)
- `Load Annotations`
  - Type: Button
  - Notes: Loads the selected set and switches `Cell color` to Annotations
- `Clear Annotations`
  - Type: Button
- `Export Annotations`
  - Type: Button
  - Notes: Downloads `{dataset}-annotations.csv`, named after the dataset as the
    other exports are; a field a spreadsheet would run as a formula starts with
    `'` (see [Selection](cards.md#selection))
- `Import File`
  - Type: File input (`.csv`, `.tsv`, `.txt`, `.json`)
  - Notes: CSV, separated by commas, tabs or semicolons: a
    `cell_id`/`cellid`/`cell` column and a
    `label`/`annotation`/`group`/`cluster` column; the other columns are read as
    in a file without one, as sets of classes or metadata tracks, leaving out an
    export's `annotation_id`. Without a label column each column is a set of
    classes, or a metadata track when at least 95% of its values are numbers and
    some are fractional or there are more than 12; empty cells, `NA` and `NaN`
    have no value, and so do `#N/A`, `-` and `inf` in a numeric column. A column
    of more than 500 classes names cells rather than grouping them, so it is
    left out and the notice under the import controls says so. JSON: rows (a
    number reads as text) or `{label: [ids]}` (`src/data/customAnnotations.ts`).
    A file it cannot read is named as such, with its columns. Cell IDs are any
    non-empty text matching the dataset's own (Xenium IDs, obs names, barcodes,
    SpatialData instance IDs). None on the map is an error; some missing gives a
    notice under the import controls while that import's labels or tracks are
    loaded, and only the cells on the map are kept, so classes, a track's range
    and exports are the open dataset's. A failed import (a file it cannot read,
    an address that fails) leaves the labels and tracks already loaded and says
    why under the import controls and in Issues. A `'` that an export put before
    a formula is dropped, so exported files import unchanged
- `Annotation URL` + `Import URL`
  - Type: URL form
  - Notes: Same formats from a URL, up to 100 MiB: a larger file is refused,
    before it is read when the host sends its size, and is shown under Issues;
    saved in the share URL

An imported file replaces the labels and tracks it imported before, found by
its name. Names that differ but would make the same IDs (`My Labels.csv` and
`my_labels.csv`, or names in another script, whose IDs keep only `a-z0-9`)
are told apart: the later one's IDs are numbered (`custom:my-labels-csv-2:`),
so it does not replace the other's labels.

`Import File`, like `Import GeoJSON` and the segmentation's `Open File`, is the
label of a hidden file input that sits on it: Tab focuses the input, and the
label shows the focus ring.

Loaded state:

- **Loaded annotations**: one list per set, largest class first, listing every
  class (the panel scrolls, not the list). The heading has the set's eye
  (`{set} visible`), which turns its colours off and on and keeps the classes'
  checkboxes; a checkbox for all its classes (`All {set} classes`), checked when
  every class shows, a dash when some do, that checks or unchecks them all; the
  set name and its cell total, each cell once where classes overlap (Cell
  Query's Queries, `Save Selection` classes, imports), and each class's share is
  of that total. A set of more than 8 classes has a search box under its heading
  (`Search {set} classes`) that lists only the classes whose name contains the
  text, with "N of M" beside it; the all-classes checkbox then checks or
  unchecks only those, so unchecking all and searching shows one family of
  classes. Escape clears it. Each row has a colour picker (the colour the
  dataset stores for the class, such as Atera's Azimuth colours or an AnnData
  column's scanpy colours in `uns/<column>_colors`, else the palette colour of
  the class's place in its set as the file lists the classes, so a class has one
  colour in every section, panel and entry point (two sets shown at once can
  share colours); a class made in the viewer or imported takes the first palette
  colour no other class has, so a removed class's colour is used again; the
  palette starts with Okabe-Ito's seven colours, which stay apart under
  colour-vision deficiency, then tab10's brown, which keeps the first eight as
  far apart, then the rest of tab10 and tab20), a visibility checkbox, the label
  without the set prefix, a bar of its size, its cell count and share of the set
  (whose column grows with the text, so the two never overlap), and `×`. When
  `×` removes the last class shown, `Cell color` goes back to the mode used
  before Annotations (gene expression for genes still selected, the metadata
  track shown), or to Metadata or Transcript count where that mode has nothing
  left to show. A colour picked is kept in the link (`classColors`) until it is
  set back to the one the class opens with. An unchecked class's name turns grey
  (`--text-3`, which keeps 4.5:1) and its size bar dims. With the eye shut,
  cells, previews and the legend go back to the default colouring, the set's
  names turn grey and its swatches and size bars dim; with every class
  unchecked, all cells fade. Visium spots hidden off the tissue are not counted,
  here or in the legend.

**Genes**

- `Matrix`
  - Type: Select
  - Values / default: `/X`, each `/layers/<name>`, `/raw/X`
  - Notes: AnnData tables with more than one matrix. The [expression
    matrix](../modalities/h5ad.md#other-expression-matrices) the gene colours,
    the cell card's and the selection's gene numbers, Plots and collection
    previews are read from, each named by its path, as files differ in what
    their layers hold. It is opened and its genes read first ("Reading
    {matrix}"), and one that cannot be read is named under the picker; until
    then the last stays. `/raw/X` lists its own genes (`/raw/var`'s) and has no
    `Also search`. A selected gene the matrix lacks is named under the chips
    ("Not in {matrix}, so not read") and left out of the reads. Where numbers
    are shown, the path names them. Kept in the [link](shareable-url.md)
    (`matrix`); resets when a dataset opens, but another dataset of a collection
    keeps it
- `Gene selection`
  - Type: Search
  - Notes: Case-insensitive match on the name or
    [alias](../modalities/h5ad.md#index-and-gene-names): exact matches first,
    then name prefixes, alias prefixes and substrings. Leaves out selected
    genes, and says "{gene} is already selected" when a search finds only those.
    An option found by its alias alone shows the alias after the name
    (`MYH7 ENSG00000092054`). With nothing to list it says "All genes are
    selected", or "No gene named {search}." and, with `Also search` at
    `None`, that other names are found only through a column chosen there;
    before a gene panel loads it says nothing. Half a second after typing
    stops, a polite status says how many genes the search found, or the empty
    text. Picking a gene clears the search. The options grow with a larger font
    size or text spacing, and the list's rows follow
- `Also search`
  - Type: Select
  - Values / default: `None`, `Index`, then var text columns
  - Notes: AnnData tables with var text columns. Which [var
    column](../modalities/h5ad.md#index-and-gene-names) the search and
    `Gene set symbols` match as the alias; the index when a column names the
    genes, else `None`. A picked column is read first ("Reading {column} from
    the gene table"), and one that cannot be read is named under the picker.
    Resets when a dataset opens
- Gene list
  - Type: Virtualized buttons (`GeneOptionList.tsx`)
  - Notes: Click toggles a gene. Adding a gene switches `Cell color` to Gene
    expression. A gene picked with Enter or Space leaves the list, and focus
    goes to the gene now in its place, or back to the search box, cleared, when
    the gene was found by searching. The list is one Tab stop, the gene last
    focused: the arrow keys, Home, End, Page Up and Page Down move between
    genes, rows not drawn included, and typing a gene's first letters moves to
    the next gene starting with them
- Selected-gene chips
  - Type: Chips with ×
  - Notes: × (`Remove {gene}`) removes. Removing the last gene puts `Cell color`
    back to the mode used before
- `Gene set symbols`
  - Type: Textarea
  - Values / default: e.g. `Actb, Gad1, Slc17a7`
  - Notes: Split on whitespace, comma, semicolon; matches names, then aliases
- `Apply Symbols`
  - Type: Button
  - Notes: Replaces the selection with matching genes. Symbols that match no
    gene are named under the buttons (the first five, then "and N more"); with
    none matching, the selection stays. Editing the symbols clears the notice
- `Set name` / `Save Set`
  - Type: Text + button
  - Notes: The name field comes before its button, on a row of their own under
    `Apply Symbols` (WCAG 2.4.3). Saves the selection and score mode, kept in
    the [link](shareable-url.md) (`geneSets`) until another dataset opens. A
    typed name replaces a saved set of that name. Unnamed, it is named after its
    genes (the first three, then "+N"), numbered "(2)", "(3)" where a set of
    other genes has that name; the field shows the name it will take. A hidden
    live region tells screen readers "Saved set {name}: N genes"
- Saved sets
  - Type: Apply / `Add` / `x` buttons
  - Notes: Apply restores genes and score mode; it shows the set's name and mode
    and is named "Apply {set} {mode}" (WCAG 2.5.3). Add (`Add {set}`) adds the
    set's genes to the selection, sorted, keeping the score mode; disabled when
    they are all selected, so several sets show at once for `Point color` Gene
    set
- `Combine genes`
  - Type: Select
  - Values / default: **Sum**, Mean, Z-score
  - Notes: Shown with 2 or more genes: how they combine into one score per cell
- `Gene scale`
  - Type: Select + gradient preview; the ends under it as fields; `Reset` after
    the label while a range is set
  - Values / default: Gold, Magma, Viridis, **Plasma**, Cividis, Teal, Rose.
    Each grows lighter from end to end; Glasbey, a class palette with no order
    of lightness, was dropped, and a link or manifest that names it gets the
    default. Each map starts where it reaches 3:1 against the legend, the Plots
    panel and the canvas (its darker part is left out); the `Density color` maps
    and the metadata, `Cell area` and QV colours do too. The preview, the legend
    and the Plots figures draw the map opaque, so all show the same colours; the
    canvas draws them at the fill opacity
  - Notes: The gene colour bar. Under the gradient, its ends and the score at
    its middle, a quarter of the way up the range, as colours follow the square
    root of each score's share. On Auto, the ends are 0 and the 99th percentile
    of the selected genes' scores above 0, so a few outlier cells do not squeeze
    the rest into the bottom colours; it keeps the highest percentile seen for
    the dataset, genes and `Combine genes` mode, so it does not shrink as the
    view moves; Visium HD keeps one per bin size, since zoomed out a 2 µm or 8
    µm selection reads 16 µm bins, which sum 64 or 4 of them, and the top end's
    title gives the highest score too. A link or manifest can set the top to
    another percentile (`geneRange=,p95`); the top end is then marked set, and
    its title names the percentile. Each end, `Gene scale minimum` and
    `Gene scale maximum`, is a field that reads as a label, underlined dashed,
    until pointed at: type a value and press Enter to fix one. A bottom not
    below the top, or a top not above the bottom, is refused: the typed value
    stays, marked invalid, with "The minimum must be below the maximum, 20"
    under the row until edited or Escape. Scores outside
    clamp to the end colours, so cells above the 99th percentile get the top
    colour. A set end is in the accent colour. `Reset` puts both ends back to
    Auto and hands focus to the `Gene scale` select as it goes. A set range applies to the view, the legend and the collection
    previews, and is kept across genes and datasets; `geneRange=`, or
    `defaults.geneRange` in a dataset manifest or collection
- Status line
  - Type: Text
  - Values / default: e.g. "600 of 600 cells have Actb", "25 of 1,000 cells
    in view have Actb or Cd3e (sample)", "3 cells in view have one of 4 genes"
  - Notes: How many cells (spots or bins) have the genes, of all of them, or of
    those in view; the read is named only when it is not every cell:
    `(overview)` or `(sample)`. An exact read, which takes a margin around the
    view, gives no total

`Gene scale` ends: a bottom kept from another gene or dataset that is not
below this gene's top, on Auto or a percentile, is left out here and the
scale runs from 0; the bottom end's title says so, and the bottom applies
again where it fits. The ends and the labels under the gradient, in the
legend and in the collection bar write two significant digits below 1
(0.0042), two decimals below 10 and one above.

**Metadata tracks**, under the genes: every track, with its label, cell count,
range, and `x` (the panel scrolls, not the list). A range, here and in
`Metadata track`, has three significant digits below 1,000 and whole numbers
above ("503-12,346"). Its tracks load as a dataset opens, so it stays under the
genes rather than moving them down as the page settles.

**Advanced**: `Expression detail`, a select of **Auto LOD**, Exact region and
All cells.

`Expression detail` (`src/data/geneExpressionLod.ts`):

- **Auto LOD**: every cell on the slide for datasets of up to 500,000 cells.
  Larger datasets: a whole-slide sample when zoomed far out or more than
  100,000 cells are visible, every cell of the padded viewport when ≤ 50,000
  are visible, otherwise a sample of the padded viewport. Samples keep every
  cell expressing the selected genes and thin only the cells without. Visium
  HD, whatever its number of bins, reads every bin on the slide at zoom −1.25
  or lower and every bin of the padded viewport above that, with no sample.
- **Exact region**: every cell of the padded viewport when ≤ 50,000 cells are
  visible, sampled the same way above that.
- **All cells**: every cell on the slide.

The padded viewport adds a margin on each side: a quarter of the view's width
and height for exact reads, less as the view nears 50,000 cells (so the read
stays near 50,000 cells), and a fifth for samples. Expression is read again
when the zoom changes (by a quarter level for samples), and when a pan or a
wider viewer takes the view outside the area read, so every cell in view has
its score.

`Combine genes` applies to two or more genes. With one gene, cells show its
expression whatever the control was set to, so removing a gene from a Z-score
pair shows the other's expression, and adding one back brings Z-score back.

`Combine genes` Z-score compares each cell's mean with the mean and standard
deviation of the cells read: all cells when the whole slide is read (Auto LOD
up to 500,000 cells or, on Visium HD, zoomed out; its whole-slide sample; or
All cells), otherwise the cells read for the padded viewport. Cells without
expression count as 0 on
every platform, including those a sample thins. Zoomed out, Visium HD reads
16 µm bins in place of finer ones, in every Expression detail mode, and
compares those. The legend says which:
"Mean z-score of n genes per cell, relative to all cells" or "… relative to
cells in view". A cell's z-score can therefore change as the view moves on a
large dataset, but not between platforms.

A stored NaN or infinite value colours its cell as no expression. It is left
out of the z-score's mean and standard deviation and of the Gene scale's top,
so the other cells keep their colours, and the legend adds "; n non-finite
values skipped".

For Visium HD, gene overlays colour bins (see
[Visium HD](../modalities/visium-hd.md#feature-read-paths)).

## Transcripts

Xenium, Atera, SpatialData stores with a points element, and MERSCOPE
regions with `detected_transcripts.csv`. The header says what is shown
("SNAP25 · density", "All features · points", "Off").

Atera stores transcripts per gene (see
[Atera](../modalities/atera.md#transcripts)), so on Atera:

- With Selected genes, density squares sum the selected genes, and Auto
  switches to exact points when the selected genes' count in view fits the
  budget. The `Exact points` meter shows that count, not the all-transcript
  cell estimate.
- With All features, or no genes selected, the layer is cell-summary squares
  from cell transcript counts, and Exact waits for genes. The `Exact points`
  meter shows 0, since an exact read would read no genes.
- When `binned_transcripts.zarr.zip` cannot be read, the source is "Per-gene,
  LOD unreadable" and the layer is unavailable: exact points need the
  density's count of the selected genes to stay within the budget.
- `Gene-only calls` is disabled, and transcripts have no FOV.
- Density follows `Min QV`: at 20 it is the binned store's counts; at another
  value it bins the selected genes' rows from `transcripts.zarr.zip`, unless
  that is over 2,000,000 rows, when the squares count QV ≥ 20 and the message
  says so.
- `Export Transcripts` and the Cell card's z histogram cover the selected
  genes, and ask for genes when none are selected.

On SpatialData (see [SpatialData](../modalities/spatialdata.md#points)):

- The section shows only for a store whose view has a points element. The
  points are read whole the first time the section opens or the layer is
  shown. Over 5,000,000 points, each view reads the row groups it touches
  when they hold at most 5,000,000; past that the layer says how many points
  the view touches and to zoom in.
- Genes are the values of the element's feature column.
- `Point color` offers Feature and Gene set, and there is no Filters block:
  SpatialData defines no QV and no gene-only calls. Transcripts have no FOV,
  and the Source is the element, as "points/transcripts".
- Density squares count the points, with a power-of-two side in the data's
  unit ("units" where it has none).
- `Export Transcripts` covers the selected genes, or every point when none is
  selected. There is no Cell card z histogram.

On MERSCOPE (see [MERSCOPE](../modalities/merscope.md#transcripts)):

- The section shows only for a region with `detected_transcripts.csv`. The
  file is read whole the first time the section opens or the layer is shown;
  over 300 MiB or 5,000,000 transcripts the layer says so instead.
- Genes are the file's `gene` values, `Blank-*` barcodes included.
- As on SpatialData, `Point color` offers Feature and Gene set and there is
  no Filters block: the file has no QV and no gene-only calls. Transcripts
  have no FOV and no z, and the Source is `detected_transcripts.csv`.
- `Export Transcripts` covers the selected genes, or every transcript when
  none is selected. There is no Cell card z histogram.

- `Show transcripts`
  - Type: Checkbox
  - Range / default: Off
  - Notes: Enables the overlay, and exact points in the 3D view
- `Detail`
  - Type: Select
  - Range / default: **Auto**, Density, Exact
  - Notes: Auto shows exact points when the visible estimate fits the budget,
    else density
- `Exact points`
  - Type: Meter
  - Range / default: "{estimate} of {budget} points"
  - Notes: Fills with the view's transcripts; warning colour over the budget
- `Edit Max`
  - Type: Button
  - Range / default: Shows `Exact budget`
  - Notes: `Exact budget`: number, 1–1,000,000, step 1,000; 100,000; commits on
    Enter or blur
- `Feature filter`
  - Type: Select
  - Range / default: **Selected genes**, All features
  - Notes: Selected genes needs at least one selected gene; applies to density
    and exact points
- Feature chips
  - Type: Chips with ×
  - Notes: × (`Remove {gene} from transcript features`) removes it from the
    shared gene selection
- `Feature search`
  - Type: Search
  - Range / default: Up to 24 results, ranked like `Gene selection`
  - Notes: Adds the gene and switches the filter to Selected genes
- Gene list
  - Type: Rows
  - Range / default: See below
  - Notes: With exact points coloured by Feature (Phase 15.4-C), or gene markers
- `Density color`
  - Type: Select + preview
  - Range / default: **Thermal**, Magma, Viridis, Cividis, Teal, Gene markers
  - Notes: Relative to the largest square on the slide, or in view for some
    squares. Gene markers: see below
- `Point color`
  - Type: Select
  - Range / default: **Feature**, Gene set, QV (not on SpatialData)
  - Notes: Exact points. Gene set colours by saved gene set (see below), gene
    markers too
- `Min QV`
  - Type: Number
  - Range / default: 0–40; 20
  - Notes: Exact points; Atera density too. Applies on Enter or when left; Esc
    puts it back. Not on SpatialData
- `Gene-only calls`
  - Type: Checkbox
  - Range / default: On
  - Notes: Excludes control probes
- `Transcript opacity`
  - Type: Slider 0–100%
  - Range / default: 85%
- `Point size`
  - Type: Slider 1–6 px
  - Range / default: 2 px

The gene list (`src/features/sections/TranscriptGeneListBlock.tsx`,
`src/features/transcripts/useTranscriptGeneLegend.ts`) shows, while exact
points are coloured by Feature or density is drawn as gene markers, the genes
coloured on the canvas: the
selected genes in order with Selected genes, or the 24 genes with most points
in view with All features ("+n more genes in view"). Each row has:

- a swatch (`{gene} transcript color`). A selected gene gets the first of 12
  colours no other selected gene has, and keeps it while others are added or
  removed; other genes keep the colour from their name. The colours are in an
  order that keeps the first seven genes apart under colour-vision deficiency. A
  colour chosen here is kept for that gene, also in other datasets, for the
  session; the link does not keep it.
- an eye (`{gene} transcripts visible`), which hides that gene's points or
  markers. `Show All` shows them again; it is there while a gene that can
  still show is hidden. A gene taken out of the selected genes is no longer
  hidden, so picked again it shows. Hidden genes reset when another
  dataset opens, and QV colours show every point.
- the number of its points loaded in view, hidden ones included; with gene
  markers, its transcripts in the squares drawn (titled "Transcripts in
  view, from the gene marker bins").

The canvas legend lists the same genes under "Transcripts" (the first 12,
then "+n more in Transcripts", a link that opens this section), and its checkboxes are the same eyes; it
stays while every gene in view is hidden. With density squares or QV colours
there is no list; the section says why.

**Gene set colours** (`Point color` Gene set, `txColor=gene-set`), like 10x
Explorer's gene groups: each [saved gene set](#cells-spots-or-bins) is one colour, and a
gene in several sets takes the first one listed. The list (and the canvas
legend, titled "Transcripts by gene set") has a row per saved set, in their
order, with its gene count and its points in view (or transcripts in the
squares), then `Other genes` (grey) when genes in no set have any. A set
takes the next of the 12 colours by its place in the list; its swatch
changes it, and the [link](shareable-url.md) keeps the colours changed
(`geneSetColors`) by set name. A changed colour belongs to the set's name
(any case): it stays when a new set is saved before it, when the set is
saved again, and through `x` and `Undo`, though a removed set's colour
leaves the link. Saving the genes under another name makes a new set, with
the colour of its place. Set colours reset with the sets when another
dataset opens. Its eye (`{set} transcripts visible`) hides its genes;
`Show All` shows every set again, a deleted set is no longer hidden, and
hidden sets reset when another dataset opens. Gene markers merge each set's
genes in a square into one circle at their count-weighted centre, whose hover
card lists the genes' counts (top 4). With no saved sets the section says so
and every gene is in `Other genes`. Only loaded genes are coloured: on Atera,
or with Selected genes, a set's genes show only when they are selected, so
`Add` the sets to show under Cells › Genes.

**Gene markers** (`Density color`, `txDensity=gene`) group nearby
transcripts of one gene (or, with `Point color` Gene set, one gene set) into
one marker, like 10x Explorer's bins coloured by gene, but without mixing
colours. Each density square of the Selected
genes filter gets a circle per gene, in the gene list's colour, at the
count-weighted centre of that gene's transcripts in the square (of its native
bins, or of the transcripts themselves for Atera density at a `Min QV` other
than 20). Circle area follows the count, so a count equal to the scale's
largest square fills the square; circles are at least 18% of the square's
half-width and 1.5 px, and smaller ones are drawn on top. The preview shows
three sizes with the counts they stand for. The hover card names the gene and
its count. Squares that count all transcripts (All features, cell-summary
squares, Xenium outputs without `density/gene`) keep Thermal squares.
`transcriptGeneMarkers` (`src/rendering/transcriptRenderer.ts`) builds them
from each square's `featureGroups`.

At ≥ 80% of the budget, `Load exact viewport` must be pressed.

On Xenium (Phase 15.1-J), density follows `Feature filter` too: with Selected
genes the squares count only those genes (see
[Xenium](../modalities/xenium.md#transcripts)). If the newly selected genes
need more than 32 `density/gene` data chunks, nothing is drawn and the panel
says to select fewer genes. Auto's switch to exact points still uses the
all-transcript estimate, which is what an exact read scans.

The canvas legend names what the squares count and their size: "SNAP25
transcripts per 40 µm bin", "SNAP25 and AQP4 transcripts per …", "Transcripts
of 8 selected genes per …", "All transcripts per …", or "Transcripts in cells
per …" for cell-summary squares. The hover card's title says the same, and
for several genes it lists each gene's count in the square (top 4).
All-transcript squares coarser than Xenium's level-0 grid count a sample of
the transcripts, so the hover card and the selected square in the
Transcripts section say `Sampled count`, with a `Sample` row giving the
share of the slide's transcripts the level keeps ("0.95% of transcripts" at
the demo's level 7). Level-0 squares say `Count`.

Square colours, and gene marker sizes, are scaled to the largest square on
the whole slide at the current square size, so they stay stable while
panning. Two kinds of square are scaled to the largest square read for the
view instead, so their colours change as the view moves: cell-summary
squares, and Atera's per-gene density. Colours follow the square root of each
square's share of the top count, so the middle of the `Density color` preview
is labelled with a quarter of it, and the middle gene marker in the preview is
half the width of the largest.

The section ends with the overlay status
(`src/features/transcripts/TranscriptStatusPanel.tsx`): source, rendered
count and query time; `Load exact viewport` when waiting; and the top groups
(gene, FOV, count; gene and count on Atera). Clicking a transcript or density
bin pins it in the [Transcript card](cards.md). An exact load still running
after 12 s keeps going: it stays in the loading list as `Loading transcripts`,
with `Cancel`, and the panel says it is slow, that `Cancel` stops it, and how
to get a faster view.

## Annotations

Selections (Phase 15.4-A), on every platform with cells, spots or bins
(`src/features/sections/SelectionListBlock.tsx`,
`src/features/roi/useSelectionList.ts`). Each box or lasso drawn with the
selection tools is kept here, in drawing order, and the newest shows in the
[Selection card](cards.md#selection). They belong to the dataset and its frame (the
Visium library, or the SpatialData coordinate system and scale): another
dataset or frame, or coming back to one, starts with none, while a reload of
the same view (a Visium off-tissue toggle) keeps them.

- Swatch: `{name} color`. New selections take the first of 8 bright colours no
  other selection has, repeating once all 8 are taken; the outline on the canvas
  uses it
- Checkbox: `{name} visible`. Hidden selections are not outlined; the one in the
  card always is
- Name: `Show {name}`: shows it in the Selection card and runs its queries again
  (pressed while it is the card's)
- Area: µm², from the box or lasso; a lasso that crosses itself counts each lobe
  it selects
- `Go to {name}`: Fits the view to it
- `Rename {name}`: Swaps the name for a field: Enter or leaving it keeps the new
  name, Esc the old one; after Enter or Esc, focus is back on Rename. The card's
  `Selection name` too
- `Delete {name}` (x): Removes it, with [Undo](canvas.md#undo). Focus moves to
  the next row's Delete, or the last one's, or the heading

On the canvas, the card's selection is drawn solid with a light fill in its
colour; the other visible selections are dashed outlines. Hiding the
Annotations layer hides those outlines, not the card's. The section header
counts them: "2 selections · 1 shape".

GeoJSON shapes, on all platforms (`src/features/annotations/geometricAnnotationModel.ts`):

- `Import GeoJSON`: `.geojson` / `.json` FeatureCollection, Feature or bare
  array of features (QuPath's export); Polygon and MultiPolygon features, other
  features skipped
- `Export GeoJSON`: Downloads `{dataset}-geometric-annotations.geojson` in the
  `Shape coordinates` units, as QuPath reads annotations: the saved
  selections (name, colour, visibility) and then the shapes. Enabled when
  there is either
- `Clear GeoJSON`: Removes all shapes
- `Shape coordinates`: Image pixels or Micrometres, for export and for imported
  features without `coordinate_unit`. Shown with an image; Image pixels on
  Image, Micrometres otherwise
- Shape rows: Colour, visible, label, class (QuPath's classification) and
  polygon count, `x`. The [legend](canvas.md#legend) lists the shapes by name
  and colour
- Import message: When an import adds no shapes, the file name and the reason
  (not JSON, no polygons); when it skips features, how many of each (points,
  lines, QuPath detections)
- Link notice: When the share link leaves the shapes out
  ([`shapes`](shareable-url.md): too large for the link), how many, and to
  export them as GeoJSON

Import rules are in [Image-only and GeoJSON](../image-only-and-geojson.md).
