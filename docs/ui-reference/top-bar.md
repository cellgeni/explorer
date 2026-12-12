# Top Bar

Part of the [UI reference](../ui-reference.md).

- `Explorer`: The app name, a link to the hosted app
  (`https://cellgeni.github.io/explorer/`) or to the build's `VITE_HOME_URL`
  ([Deploy to S3](../deploy-to-s3.md#build-locally)). Not a link on narrow
  screens, where it is hidden
- Dataset name ▾: The loaded dataset's name (manifest name or folder), or "Open
  a dataset". Where the bar is tight the name is cut short first, down to a few
  letters, and then the summary, so its counts stay whole; hovering the name
  shows it whole. On narrow screens, with no summary, the name gives way down to
  its chevron, so Dataset info stays clear of the tools menu; under 360 px the
  bar's gaps halve, so it does with a tool's options button showing too. Opens a
  menu with the [open-dataset form](info-drawer.md#open-another-dataset), Recent
  and Examples ([start screen](start-screen.md)). An example's name wraps to
  show it whole; a recent dataset's name is drawn as an example's is
- Summary: Platform and counts, e.g. "Xenium · 1.41 M cells · 5,001 genes";
  "Opening {name}…" while one loads; "Stopped opening {name}" when a load is
  cancelled or fails with nothing open. A `status` region
- `Dataset info`: ⓘ: opens the [info drawer](info-drawer.md). A badge counts
  load issues, and the name says so: "Dataset info (2 issues)"
- Tools: Pan `P`, Box selection `R`, Lasso selection `L`, Measure `M`, Magic
  Lens `O`; the active one is pressed. A tool that cannot be used says why
- Measure ▾: While measuring: `Measure unit` (µm or px, starting at the mouse
  coordinate unit) and `Clear Measurement`
- Magic Lens ▾: `Radius` (10–500 µm, step 10; 80 µm; over a UMAP, t-SNE or PCA,
  thousandths of its longer side, in units) and `Summarise View`, which scans
  the whole view into the Magic Lens card
- Panels: `Embedding`, `Plots`, `Query` and `Python` open and close the
  [Embedding](embedding-panel.md), [Plots](plots-panel.md), [Cell
  Query](cell-query-panel.md) and [Python](python-panel.md) panels; an open one
  is pressed
- `Screenshot`: A camera: saves the spatial view as a PNG at 1×, 2×, 4× or 8×
  its size; see [Screenshot](#screenshot)
- `Share`: Copies the link (the address, which holds the view) and says what it
  holds, until the next click or key press: "Link copied: view, genes, colouring
  and 1 panel beside. Contrast windows are not in links". See [Shareable
  URL](shareable-url.md)
- `Help`: `?` opens and closes it. Lists the keyboard shortcuts, from
  `SHORTCUTS` (`src/features/shell/shortcuts.ts`), the table the key handlers
  read, and links to the guides on GitHub (`HELP_LINKS`)
- `Settings`: See [Settings](#settings)

**Panels** (the `Panels` group, `PanelToggles` in `TopBar.tsx`): the windows'
toggles sit at the right of the bar, above where the windows open. A dataset
shows only the ones it has: none on images, no `Plots` or `Query` on Visium HD,
whose bins are not cells the panels can read. Each shows its icon and name where
the bar has room for them, judged by the bar's own width in rem so the text size
counts: from 76rem of bar (about 1240 px of window at the default text size;
none at 200 % text on a 1440 px screen). With less room only the icon shows,
with the name still read and in the tooltip. `Screenshot` shows its name from
86rem (about 1400 px), and its camera alone below that. The right side of the
bar is never narrower than its buttons, so in a wide font they push the tools
left and the dataset name gives way rather than running under the tools (until
2026-12-09 window breakpoints at 1180 and 1340 px let them overlap up to 1230
and 1380 px, and at any width at 200 % text). Under 860 px they fold into a menu
(see [Narrow Screens](narrow-screens.md)). Until 2026-11-19 they were Cells ›
Panels › `Show Embedding`, `Show Plots` and `Show Query`, below the genes and
clusters. A window the open dataset lacks closes, so a dataset opened later does
not open it.

A tool that cannot be used says why in its tooltip: "Open a dataset", "The
dataset is still opening" while the first dataset opens, or for Box and Lasso
"The dataset is still preparing". Help lists the keys in three groups: Tools,
View (`F`, `\`, `?`, anywhere but in a text field), and In the view (arrows,
`+` `-`, `Home`, `Enter`), which need the view focused.

The tool letters, `F`, `\` and `?` work anywhere except in a text field, and
leave keys with Ctrl, Alt or Cmd alone (`useToolShortcuts`; `\` in
`ShellLayout`, `?` in `TopBar`). A letter is the one typed, or, where the
layout types another script (Cyrillic, Greek) or an input method has the key,
the letter at that place on a US keyboard (`event.code`). `\` also works typed
with AltGr (German, French, Spanish, Nordic layouts) or Option on a Mac.

Settings › `Single-key shortcuts` turns these keys off, for people whose speech
input or assistive technology sends letters as commands (WCAG 2.1.4,
Character Key Shortcuts). It is on by default and remembered in this browser
(`explorer.singleKeyShortcuts` in `localStorage`, `singleKeyShortcuts.ts`).
While it is off the key tests in `shortcuts.ts` match nothing, so the keys keep
their usual effect, the tool buttons stop advertising a key
(`aria-keyshortcuts`, and the letter in their tooltip and in the narrow tool
menu), and Help says that they are off. Keys with Ctrl or Cmd (`Cmd+Z` undo),
`Esc`, and the keys the focused view takes (arrows, `+`, `-`, `Home`, `Enter`)
are not single-key shortcuts and keep working. `Clear Saved Data` keeps the
choice.

Help's guides are the [User guide](../user-guide.md), "What can I open?"
([Loading data](../user-guide.md#loading-data)),
[Host your own data](../host-your-own-data.md) and this page, each opening in a
new tab (`src/features/shell/docLinks.ts`).

**Info tips** (`InfoTip`, `src/components/ui/InfoTip.tsx`, 15.3-B): a small ⓘ
after some labels explains the term on hover or keyboard focus, and a click or
tap shows it until a second one, Escape or a press elsewhere, also where a tap
does not focus the button, as in Safari. It describes its button
(`About {term}`) for screen readers. Like every tooltip (`Tooltip`), it is drawn
at the end of the page and placed against the window (`tooltipPlacement.ts`):
above its anchor, or below it where there is no room above, and moved back
inside the window where it would run past an edge. So a scrolling panel, such as
the info drawer, a popover or the Layers sheet, does not cut it off, and the top
bar does not cover it. It stays while the pointer moves onto it to read it, a
click on it does not close the popover it was shown in, and Escape hides it
wherever focus is (WCAG 1.4.13). The texts are in
`src/features/shell/helpText.ts`:

| Beside                                   | Explains                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Cells › Advanced › `Expression detail`   | Level of detail (LOD): Auto LOD's samples, Exact region and All cells    |
| Cells › `Combine genes`                  | Sum, Mean and Z-score                                                    |
| Transcripts › `Detail`                   | Level of detail: when Auto shows points or density                       |
| Transcripts › `Min QV`                   | The Phred-scaled quality value, and which density follows it             |
| Settings and Advanced › `Boundary limit` | When outlines are drawn instead of points, and what a higher limit costs |
| Advanced › `Simplify outlines`           | What simplifying does, how close the outlines stay, and turning it off   |

One tool is on at a time (`activeTool`,
`src/features/app-shell/activeToolModel.ts`, plan 15, D8). Turning one on turns
the others off. While a tool other than Pan is on, the top of the canvas says
what to do, such as "Drag to draw a box. Esc cancels." (under the main view's
name, with sections shown beside it). The tools are one tab stop, on the active
tool; the arrow keys, `Home` and `End` move between them (the ARIA toolbar
pattern). Esc, anywhere except a text field, returns to Pan and drops a
half-drawn shape or measurement; finishing a box or lasso also returns to Pan. A
tool draws with the primary button only, not a right or middle press. An Esc
that closes a popover, the info drawer, the Embedding or Plots panel or a shown
tooltip does only that, and the tool stays.

Esc goes to the newest of what is showing (`src/components/ui/escapeStack.ts`):

- A shown tooltip hides first, even one shown inside a popover such as
  Settings; the next Esc closes the popover.
- In a text field inside a popover, the info drawer or a window, the first Esc
  is the field's: a number field puts back what was typed, and focus leaves the
  field for the panel, which shows an inset focus ring (`focusFromKeyboard`).
  The next Esc closes the panel. Esc in a text field also leaves the active tool
  alone. A text field is a text, number or search field or a text area
  (`fieldTakesEscape`, `src/components/ui/textEntry.ts`), alike in every panel.
  A closed select has no use for Esc, so there Esc closes the panel at once;
  single-key shortcuts still skip selects, which pick an option by its letters
  (`isTextEntryTarget`).
- One popover is open at a time: opening one, by its button or as Help opens
  with `?`, closes the others, except a popover opened from inside one. Of a
  popover and one opened from inside it, Esc closes the newer first.
- Focus moving out of a popover, as Tab past its last control does, closes it
  without moving focus, as a click outside does; Esc returns focus to the
  trigger only from inside the popover.

- **Box selection** and **Lasso selection** draw a selection (see
  [ROI drawing](canvas.md#roi-drawing)); its results open in the Selection card. On an
  image they draw a GeoJSON shape instead.
- **Measure**: drag in the view, click at each end, or press `Enter` at each
  end on the focused view to measure; see
  [Distance measurement](canvas.md#distance-measurement).
- **Magic Lens** is the cursor lens (plan 15, D14): a circle follows the mouse
  (a light rim with a dark line inside it, for bright and dark images) and the
  Magic Lens card summarises the transcripts (Xenium, Atera) or expression
  (Visium HD, and the other AnnData platforms) under it; queries are debounced
  by 320 ms. It is not offered on images. It has no QV filter: the `Min QV`
  setting changed nothing (F21) and was removed in 15.5-C. Any other tool (Pan,
  Box selection, Lasso selection, Measure) leaves it: a pending or running scan
  stops and its card closes.

## Settings

- `Hover tooltips`
  - Type: Checkbox
  - Default: On
  - Notes: Also the panels beside and the 3D views; transcript tooltips ignore
    it; `hoverTips`
- `Show legend`
  - Type: Checkbox
  - Default: On
  - Notes: The [legend](canvas.md#legend); the loading list stays; `legend`
- `Show minimap`
  - Type: Checkbox
  - Default: On
  - Notes: The [minimap](canvas.md#minimap) at the bottom right; `minimap`
- `Show navigation buttons`
  - Type: Checkbox
  - Default: On
  - Notes: Zoom out, Zoom in, Fit to view; the keys still work; `navButtons`
- `Show scale bar`
  - Type: Checkbox
  - Default: On
  - Notes: The scale bar at the bottom right; `scaleBar`
- `Show axes`
  - Type: Checkbox
  - Default: Off
  - Notes: [Axes](canvas.md#axes) along the top and left edges; `axes`
- `Mouse coordinates`
  - Type: Segmented µm / px
  - Default: µm
  - Notes: Also sets the scale-bar unit
- `Boundary limit`
  - Type: Number
  - Default: 1–250,000; 2,500 (compact) or 100,000
  - Notes: Most visible cells before boundary polygons are deferred. Disabled
    for Visium HD
- `Simplify outlines`
  - Type: Switch
  - Default: On
  - Notes: Large outline sets drawn with fewer vertices while zoomed out, within
    half a screen pixel; off draws every vertex; `simplifyOutlines`
- `Show debug info`
  - Type: Switch
  - Default: Off, or on with `?debug=1` (or `#debug=1`)
  - Notes: Shows the zoom number, and the deck.gl layer and budget lines in
    Diagnostics (plan 15, D6)
- `Single-key shortcuts`
  - Type: Switch
  - Default: On
  - Notes: The tool letters, `F`, `\` and `?`; see [Top Bar](top-bar.md)
- `Keep Python history`
  - Type: Switch
  - Default: On
  - Notes: Whether the [Python console](python-panel.md) keeps its inputs for
    the next visit
- `Clear Saved Data`
  - Type: Button
  - Notes: Asks `Clear` or `Cancel`; deletes what the viewer saved in this
    browser

`Boundary limit` is a number field like the others: typed text applies on Enter
or when the field is left, a step applies at once, and the range is 1 to the
device's maximum, clamped with a note. Escape puts the limit back and leaves the
field, and a second Escape closes Settings; a field left empty keeps the limit
and says so.

`Keep Python history` off deletes the saved inputs and keeps none; `Up` and
`Down` in the console still walk the inputs of the current page. `Clear Saved
Data` first asks (`Clear` or `Cancel`), then deletes the recent datasets, the
Python input history and the height of its input, the choice of `Read every
preview` for collections, the cached examples list, the signed addresses the
tab remembers, the IndexedDB cache of file ranges, and the planes the 3D
view kept for CZI and LIF stacks, puts `Single-key
shortcuts` back on, and says so in a status line. It deletes these keys one by
one and never clears all of `localStorage`, which other pages on
`cellgeni.github.io` share. The choice to stop keeping the Python history
stays.

## Screenshot

`Screenshot` (`ScreenshotButton`, `src/features/screenshot/`, plan 27) saves the
spatial view as a PNG for a figure: the main 2D view, with the panels beside it
when there are any (sections side by side, or the image `Show beside` itself),
or the 3D view shown over it. It is off until a dataset is open, and says so
when the view has not drawn yet. Its button's tooltip says what it does; its
popover is named "Screenshot", as the button is. Its popover:

- `Scale`
  - Type: Segmented 1× / 2× / 4× / 8×
  - Default: 2×, or the largest under the limit below it
  - Notes: A scale over 16,384 px on a side or 128 megapixels is off, and its
    tooltip says which
- Size line
  - Type: Text
  - Notes: "3,000 × 1,800 px · 0.25 µm per pixel · 254 × 152 mm at 300 dpi"
- `DPI`
  - Type: Number, 30–2400
  - Default: 300
  - Notes: Written into the PNG; changes only the mm figure, not the pixels
- `Include`
  - Type: Checkboxes
  - Default: `Scale bar`, `Legend`, `Axes` from Settings; `Selections` on
  - Notes: The scale bar bottom right, the legend bottom left, the rulers, and
    the saved and active selections. The PNG's legend names every class shown on
    the map, not the first 12 as the screen does: a list too long for the
    frame's height runs on in more columns, and only what the frame's width
    cannot hold either is "+n more". A caption that is too long wraps. A 3D
    stack's or 3D cells' legend starts with what the view shows: "7 sections, z
    0 to 35 µm; depth ×32 (×1 is their true spacing)"
- `Measurement`
  - Type: Checkbox, where the main view or a panel has a finished Measure line
  - Default: On
  - Notes: The line, its dark line under it, its ends and its length in a box
    over its midpoint, moved along to stay inside the frame, as on screen. A
    line still being drawn is left out. The link does not keep the line
- `Names`
  - Type: Checkbox, with panels beside
  - Default: On
  - Notes: Each viewer's name at its top centre, as its header shows it, without
    the header's buttons: the open dataset's too is its collection label
- `Background`
  - Type: Segmented Canvas / White / Transparent
  - Default: Canvas
  - Notes: Each segment is as wide as its label, and the group wraps where the
    popover is too narrow, as with larger text (every `Segmented` does). On
    White the scale bar's and legend's boxes turn white with dark text
- Read line
  - Type: Text
  - Notes: "Reads 480 image tiles (96 MB)": the tiles at the PNG's scale, and
    their size where the TIFF index says
- Notes
  - Type: List
  - Notes: What the view holds that the PNG shows differently, or still loads;
    see below
- `Save PNG`
  - Type: Button
  - Notes: Above 512 MiB of tiles it asks first: `Read {size} and save` or
    `Back`

While it runs the popover shows its progress with `Cancel`, and so does the
loading list, as `Screenshot`; closing the popover does not stop it. One runs at
a time, and opening another dataset cancels it. A tile that cannot be read after
the canvas's retries (1, 2 and 4 s) fails it with `Retry`, which reads again
with new caches; a figure with a hole in it is worse than none. A slow tile is
waited for: the tiles read around it do not push it out of the screenshot's
cache (8x of the LYNX example failed so with "Tile 2:9:0 was evicted before
decode completed"). It ends with "Saved {file}". Save PNG hands focus to
`Cancel` as it starts, and `Cancel` back to Save PNG as the run ends. The form's
code loads as the pointer or focus comes to `Screenshot`, or on the first open,
when it takes focus as it arrives.

The PNG is the canvas's frame, the part under the layer panel and the cards
included, drawn again off screen rather than copied (the live view is never
resized or read):

- The image at the pyramid level the PNG's pixel size needs: a 4× PNG reads
  the level a window four times larger would. Its tiles go through caches of
  the screenshot's own, and reads leave the byte-range cache as it is.
- Every loaded cell, not the render cap's sample. The notes say so when the
  screen samples ("Draws all 1,414,155 cells in view; the screen shows about
  250,000."), when expression is a sample at this zoom, when transcripts are
  density squares, and what is still loading. The PNG shows what has loaded;
  `All cells` and `Exact` make the view complete.
- Points, outlines and text keep their size against the frame, so the PNG
  looks as the screen does, only sharper.
- The marks are drawn from their models at the PNG's scale. The legend leaves
  out its controls and the classes hidden on the map, and is drawn at the
  bottom left wherever it was moved to on screen. Tooltips, the
  crosshair, the readouts, tool hints, a shape or measurement being drawn,
  the minimap and the zoom buttons are left out.

With panels beside the main view, the PNG holds every viewer where it lies
on screen (side by side, 2 by 2, or stacked on a narrow screen), with the
1 px lines between them in the border colour (clear on Transparent). Each
panel is drawn as the main view is, from what it shows: its image at the
PNG's density in its own channels, its cells and outlines, its name, the
selection drawn in it, outlined as the main view's (`panelScreenshot.ts`),
and its finished Measure line, labelled as it shows it. The legend and axes
stay the main view's; a panel coloured by an annotation set of its own has
that set's legend, of its shown classes. A
panel has a scale
bar of its own where its unit is known: the open dataset's own panels in
the main view's unit, a section registered to it in µm. A section in
another coordinate system has none, and a note says its unit is known once
it is opened. The size line is the whole PNG's, its µm per pixel the main
view's ("in the main view" when a panel is at another zoom); the read line
counts every viewer's tiles; a panel still loading is named in the notes.
The views are taken once every viewer has kept still for 200 ms.

A 3D view is drawn in the PNG where it is shown: the z-stack in 3D and the
cells in 3D in the main view's place (beside any panels), the section stack
as the whole PNG. It is drawn again off screen at the PNG's scale, through
the same camera, in tiles of one projection for large sizes. A perspective
has no one scale, so a 3D view has no scale bar, axes or selections, and the
popover offers only the marks its viewers can draw (`Scale bar` with a 2D
viewer, `Axes` and `Selections` with the 2D main view, `Measurement` with a
2D viewer's Measure line). The 3D cells and the
section stack have a legend of their colouring as their settings show it:
the genes' scale (to each section's percentile, `p99`, or the typed top),
the metadata track's range, or the annotation set's classes across the
sections. Under a 3D view the size line has no µm per pixel and the 2D
view's notes are left out. The z-stack's cells and transcripts are drawn in it.

The file is `{dataset}-screenshot.png`, named as plot exports are; a screenshot
of the 3D section stack, which shows the whole collection, is
`{collection}-screenshot.png`, as Plots names its plots across the datasets. It
records its dpi (`pHYs`) and, in `tEXt` chunks, `Software` (the app, its release
and commit), `Source` (the dataset address without a presigned URL's signature),
`Description` (the view's x and y ranges, µm per pixel, the scale and, for a
z-stack, the plane; for a time series, in 2D and in 3D, the time point, such as
"time point 22 of 40, 63 min" when the time axis has a unit; with panels, each viewer's ranges and µm per pixel after its
name; for a 3D view, what it shows, such as "3D section stack, 7 sections, z 0
to 30 µm, depth ×1") and `Creation Time` (UTC, ISO 8601).
