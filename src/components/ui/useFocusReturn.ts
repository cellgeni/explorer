import { useEffect, useRef, type RefObject } from 'react'
import { recentlyPressedControl } from './lastPressedControl'
import { focusFirst } from './useDismiss'

// For a panel that opens over the page without being modal, such as the info
// drawer or the Embedding panel: opening moves focus into it (to
// initialFocusRef when given, else its first control), and closing returns
// focus to where it was, when focus was inside or went with it (plan 15.5-D).
// Focus that moved elsewhere stays there.
// `skipFirstFocus` leaves focus where it is the first time it opens, for a
// window a shared link opens with the page (a11y-ui review ISS-047).
export function useFocusReturn(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  returnFocusRef: RefObject<HTMLElement | null>,
  initialFocusRef?: RefObject<HTMLElement | null>,
  skipFirstFocus = false,
): void {
  const skipFocusRef = useRef(skipFirstFocus)
  useEffect(() => {
    const container = containerRef.current
    if (container === null) return

    if (open) {
      // A click that left focus on the page, as Safari's does, opened it
      // from the control pressed (a11y-ui review ISS-036).
      const active = document.activeElement
      returnFocusRef.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : recentlyPressedControl()
      if (skipFocusRef.current) {
        skipFocusRef.current = false
        return
      }
      const initial = initialFocusRef?.current ?? null
      if (initial === null) focusFirst(container)
      else initial.focus()
      return
    }

    const active = document.activeElement
    const lost = active === null || active === document.body || container.contains(active)
    if (lost) returnFocusRef.current?.focus()
  }, [containerRef, initialFocusRef, open, returnFocusRef])
}
