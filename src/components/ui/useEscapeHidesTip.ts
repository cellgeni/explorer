import { useEffect, useEffectEvent } from 'react'

// Escape hides a hover tip, as it does the app's tooltips, and the window or
// view under it stays as it is; the tip comes back on another item (a11y-ui
// review ISS-119 for plot tiles, ISS-081 for the canvas's hover cards).
export function useEscapeHidesTip(shown: boolean, hide: () => void): void {
  const onHide = useEffectEvent(hide)

  useEffect(() => {
    if (!shown) return

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Taken before the window's own Escape, which closes it.
      event.preventDefault()
      onHide()
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [shown])
}
