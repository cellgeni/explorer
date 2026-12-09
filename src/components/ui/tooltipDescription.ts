// What the tooltip adds to the child's name, for its description: nothing
// where the text is the name, as for "Pan" or "Settings", and the rest where
// it starts with it, as for "Box selection: needs cells" (a11y-ui review
// ISS-029). A shortcut is the child's aria-keyshortcuts.
export function tooltipDescription(
  title: string,
  name: string | undefined,
): string | null {
  if (name === undefined) return title
  if (title === name) return null
  return title.startsWith(`${name}: `) ? title.slice(name.length + 2) : title
}
