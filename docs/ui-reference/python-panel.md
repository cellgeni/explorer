# Python Panel

Part of the [UI reference](../ui-reference.md).

The Python panel is a console that reads the open dataset's cells as NumPy
arrays ([plan 29](../plan/phases/29-python-terminal.md), [Python
API](../python-api.md); `src/features/python/`,
`src/features/shell/PythonWindow.tsx`). It opens from `Python` in the top bar
and closes with `Close the Python console` or Esc. It sits at the top right of
the canvas, 560 × 420 px at first, to the left of the Embedding, Plots and
Cell Query panels when they are open; its grip resizes it from 360 × 260 px.
It is offered where Cell Query is. Its status line gives the Python version,
or what start-up is doing.

Python (Pyodide, with NumPy only) starts the first time the panel opens, from
the app's own `pyodide/` folder: about 9 MB the first time, then from the
browser's cache. It runs in a worker and stays for the tab. The console
needs WebAssembly JSPI, so Python can wait for the data it asks for; Chrome
and Edge have it. In a browser without it the panel says the console needs
Chrome or Edge and runs nothing.

- Output: Inputs (`>>>`, `...`), what they print, the last expression's value
  and tracebacks, newest at the bottom. A polite live region that keeps the last
  2,000 entries; a mask prints its count ("mask: 81,394 of 1,414,155 cells")
- Input height: A bar between the output and the input, which share the height
  evenly at first: drag it, or press `Up` and `Down` on it (24 px a step), to
  make the input taller for functions and loops, leaving the output 120 px, or
  shorter; double-click it, or press `Home` or `Enter`, to share the height
  evenly again. The height is kept across visits
- Python input: CodeMirror with Python highlighting. `Enter` runs an input that
  is complete and adds a line to one that is not; `Shift+Enter` always adds a
  line; `Up` on the first line and `Down` on the last walk the history (200
  inputs, kept across visits); `Tab` completes names, attributes, column labels
  inside `cells["…"]` and gene names inside `cells.gene("…")`, or indents at the
  start of a line. A click in the input but on no line, as below the last, puts
  the cursor at the end of the last line
- `Run`: Runs the input, as `Enter` does
- `Stop`: Stops the input running. Where the page is cross-origin isolated
  (development and preview servers) it raises `KeyboardInterrupt` and keeps the
  variables; elsewhere, as on GitHub Pages, it starts a new Python and the
  output says the variables were lost
- `Pick Point`: Arms one click on the canvas, which writes that point's `(x, y)`
  in µm into the input at the cursor; the canvas says so at its top. Pressed
  while armed; press again to cancel
- `Open File…`: Puts a `.py` or text file's code in the input at the cursor;
  dropping a file on the console does the same. Nothing runs until `Enter` or
  `Run`; the output notes the file and its lines. Up to 1 MB
- `Clear`: Clears the output; the variables stay
- `Try Again`: After start-up failed, starts Python again
- Python API: Opens the [Python API](../python-api.md) guide on GitHub in a new
  tab: what `cells`, `rois`, `view` and the drawing functions do

- Columns, genes and positions are read the first time code uses them,
  through the readers Cell Query and Plots use, and kept in Python until the
  dataset or its cells change. Gene reads keep Plots' budget: above 32 MiB
  `cells.gene` raises `ReadTooLarge` until called with `allow_large=True`, and
  above 256 MiB it refuses.
- `color`, `highlight`, `show` and `others` draw layers on the canvas
  ([Python API](../python-api.md#drawing)), once per input when it ends. The
  legend lists them first, under _Python_, each with a swatch or ramp, its
  count and a `Clear` button (`×`, 24 px); `show()` adds a "Shown: n of m"
  row whose button shows every cell again. A line under the list says whether
  other cells are faded or hidden. Hidden cells and their outlines are not
  drawn, hovered or picked, by pointer or `Enter`.
- Nothing about Python is in the link but `panel=python`.
