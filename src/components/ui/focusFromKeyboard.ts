// Moves focus to a container for a key, as Escape in a field moves it to the
// drawer, window or popover the field is in, and marks it until it loses
// focus, so its ring shows in every browser: Firefox does not carry
// :focus-visible over from a field that was clicked (a11y-ui review ISS-033).
export function focusFromKeyboard(element: HTMLElement): void {
  element.focus()
  if (document.activeElement !== element) return
  element.setAttribute('data-key-focus', '')
  element.addEventListener(
    'blur',
    () => {
      element.removeAttribute('data-key-focus')
    },
    { once: true },
  )
}
