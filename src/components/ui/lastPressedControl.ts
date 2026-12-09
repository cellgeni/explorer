// The control the pointer last pressed, for a panel that opens on a click
// where the browser does not focus the button, as Safari does not: closing
// returns focus there rather than to the page (a11y-ui review ISS-036).
const CONTROL = 'button, [role="button"], a[href], summary'
// A press this long before the panel opened is not what opened it.
const PRESS_MS = 1000

let lastPress: { readonly control: HTMLElement; readonly at: number } | null = null

if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (event) => {
      const control =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(CONTROL)
          : null
      lastPress = control === null ? null : { control, at: performance.now() }
    },
    true,
  )
}

export function recentlyPressedControl(): HTMLElement | null {
  if (lastPress === null || !lastPress.control.isConnected) return null
  return performance.now() - lastPress.at <= PRESS_MS ? lastPress.control : null
}
