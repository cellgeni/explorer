// Whether a key press belongs to the field it is in: text, number and search
// fields, text areas, selects (which pick an option by its letters) and
// editable text. Single-key shortcuts skip these.
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true
  if (target instanceof HTMLSelectElement) return true
  return (
    target instanceof HTMLInputElement &&
    !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color'].includes(
      target.type,
    )
  )
}

// Whether Escape belongs to the field it is pressed in, which it then leaves
// first (a number field puts back what was typed), before a second Escape
// closes the popover, drawer or window or leaves the active tool. Not a
// select: closed, it has no use for Escape (open, its list takes it), so
// Escape there acts at once. The one test for all of them (a11y-ui review
// ISS-031).
export function fieldTakesEscape(target: EventTarget | null): boolean {
  return isTextEntryTarget(target) && !(target instanceof HTMLSelectElement)
}
