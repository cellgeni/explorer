import { useEffect, useEffectEvent } from 'react'

// Escape hides a tile's tip, as it does the app's tooltips, and the window
// stays open; the tip comes back on another tile (a11y-ui review ISS-119).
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
