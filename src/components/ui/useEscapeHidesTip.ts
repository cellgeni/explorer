import { useEffect, useEffectEvent, useState } from 'react'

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

// The same for a view's hover tip, whose item `key` names (null when the
// pointer is over none): Escape hides it until the pointer reaches another
// item, as the 2D canvas's hover cards (a11y-ui review F12, the 3D views).
// Returns whether the tip is hidden.
export function useEscapeHiddenTip(key: string | null): boolean {
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)

  if (dismissedKey !== null && dismissedKey !== key) {
    setDismissedKey(null)
  }

  const hidden = key !== null && key === dismissedKey
  useEscapeHidesTip(key !== null && !hidden, () => {
    setDismissedKey(key)
  })

  return hidden
}
