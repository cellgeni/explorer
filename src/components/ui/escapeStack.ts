import { useEffect, useEffectEvent, type RefObject } from 'react'
import { focusFromKeyboard } from './focusFromKeyboard'
import { fieldTakesEscape } from './textEntry'

// Shown tooltips and open popovers, oldest first. One capture-phase listener
// on document gives Escape to the newest, so a tooltip shown inside Settings
// hides before Settings closes, and the popover opened last closes first
// (a11y-ui review ISS-022, ISS-025).
interface Layer {
  readonly kind: 'tooltip' | 'popover'
  readonly element: () => HTMLElement | null
  readonly escape: () => void
  readonly replace: () => void
}

const layers: Layer[] = []

function handleKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  const top = layers.at(-1)
  if (top === undefined) return
  // Handled, so the press does nothing else, such as leaving the active tool
  // or closing the drawer or window the layer is in.
  event.preventDefault()

  // In a popover, a field takes the first press, as in the drawer and the
  // windows: its own Escape runs (a number field puts back what was typed),
  // then focus leaves it for the popover, and the next press closes that
  // (ISS-005, ISS-023).
  const element = top.element()
  const field = event.target
  if (
    top.kind === 'popover' &&
    element !== null &&
    field instanceof Node &&
    element.contains(field) &&
    fieldTakesEscape(field)
  ) {
    document.addEventListener(
      'keydown',
      (next) => {
        if (next === event && document.activeElement === field) {
          focusFromKeyboard(element)
        }
      },
      { once: true },
    )
    return
  }
  top.escape()
}

export interface EscapeLayerOptions {
  readonly kind: 'tooltip' | 'popover'
  // The tooltip, or the popover's panel.
  readonly ref: RefObject<HTMLElement | null>
  readonly onEscape: () => void
  // A popover closes, without moving focus, when another opens outside it.
  readonly onReplaced?: (() => void) | undefined
}

// While active, the element takes Escape when it is the newest layer.
export function useEscapeLayer(active: boolean, options: EscapeLayerOptions): void {
  const { kind, ref } = options
  const escape = useEffectEvent(options.onEscape)
  const replace = useEffectEvent(() => {
    options.onReplaced?.()
  })

  useEffect(() => {
    if (!active) return
    const layer: Layer = {
      kind,
      element: () => ref.current,
      escape: () => {
        escape()
      },
      replace: () => {
        replace()
      },
    }
    // One popover at a time, except one opened from inside another.
    if (kind === 'popover') {
      for (const other of layers) {
        if (other.kind !== 'popover') continue
        const panel = other.element()
        if (panel === null || ref.current === null || !panel.contains(ref.current)) {
          other.replace()
        }
      }
    }
    layers.push(layer)
    if (layers.length === 1) document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      const index = layers.indexOf(layer)
      if (index !== -1) layers.splice(index, 1)
      if (layers.length === 0)
        document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [active, kind, ref])
}
