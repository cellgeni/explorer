# Narrow Screens

Part of the [UI reference](../ui-reference.md).

Under 860 px wide (`useNarrowScreen`, `max-width: 859.98px`, the query every
stylesheet's narrow rules use too) the shell folds up:

- The tools fold into a menu: its button shows the active tool ("Tools:
  Pan"), and it lists each tool with its key and, when off, why. Picking one
  closes the menu and returns focus to its button. The brand is
  hidden, the summary chip is read out but not shown, and Screenshot and
  Share show only their icons. The Magic Lens options appear only while the lens is on. The dataset
  name gives way to the buttons, ending in "…", down to its chevron on the
  narrowest screens, so Dataset info stays clear of the tools menu (a11y-ui
  review ISS-176). Under 360 px the bar's gaps and ends are halved, so this
  holds at 320 px with a tool's options button showing too (ISS-181).
- The window toggles fold into a `Panels` menu beside Share, listing
  `Embedding`, `Plots` and `Query` with the open one pressed. Picking one
  closes the menu.
- The layer panel becomes a bottom sheet whose 56 px handle says "Layers" and
  what colours the cells ("Cells: graphclust"). Tapping it, or `\`, opens it
  to at most 65% of the screen. It is the same panel as on wide screens, so a
  gene search or other half-done entry survives a resize across 860 px.
- Cards dock at the bottom of the canvas as full-width sheets, above the
  layer sheet's handle, and the zoom buttons, scale bar, legend and toasts
  rise above them. The Embedding, Plots, Cell Query and Python panels take
  the canvas's width, one at a time: opening one closes the others and the
  Dataset info drawer. Opening a window or a card folds the layer sheet. Where a link
  or a wider screen left several open, the one in front shows (else the first
  in the top bar's order), its button alone pressed; the others show again
  once the screen is 860 px or wider.
- A full-width panel's grip changes only its height (up and down arrow
  keys), so the width it has on a wider screen stays.
- The legend stays at the bottom left and cannot be moved; one moved on a
  wider screen goes back to its place there.

On any screen, a popover from the top bar (the menus, Help, Settings and the
tools' options) opens under its button but stays 8 px inside the window
(`useKeepOnScreen`, `src/components/ui/useKeepOnScreen.ts`): one that would
run off a side moves back onto the screen, and one taller than the room below
the bar scrolls inside itself. Where that scrolling would hide its start, as
Help's in a landscape phone, the popover itself takes focus and opens at the
top; Tab goes on to its first control. The Embedding, Plots, Cell Query and
Python panels scroll their body when the window is too short for it, and in a
window under 600 px high, as at 200% to 400% zoom, keep 120 px (160 px for
the embedding) for their plot or table. The store structure drawer scrolls
when the header, the tree's least height and the details do not fit.
