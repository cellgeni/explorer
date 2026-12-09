import { useEffect, useEffectEvent, type RefObject } from 'react'
import { useEscapeLayer } from './escapeStack'
import { tooltipAnchorOf } from './tooltipPlacement'

// 'replaced': another popover opened, outside this one. 'focus': focus moved
// to a control outside, as Tab past the last control does.
export type DismissReason = 'escape' | 'outside' | 'replaced' | 'focus'

// While active, calls onDismiss when Escape is pressed, the pointer goes
// down outside the panel and every element in refs, focus moves to a control
// outside them (a11y-ui review ISS-034), or another popover opens. Escape goes through the Escape stack (escapeStack.ts): a tooltip
// shown inside the panel, or a field focused in it, takes it first, and the
// press is marked handled (defaultPrevented), so it does not also leave the
// active tool.
export function useDismiss(
  active: boolean,
  panelRef: RefObject<HTMLElement | null>,
  refs: readonly RefObject<HTMLElement | null>[],
  onDismiss: (reason: DismissReason) => void,
): void {
  const dismiss = useEffectEvent(onDismiss)
  // A tooltip counts as its anchor: it is drawn at the end of the page.
  const isInside = useEffectEvent((target: EventTarget | null) => {
    if (!(target instanceof Node)) return false
    const node = tooltipAnchorOf(target)
    return [panelRef, ...refs].some((ref) => ref.current?.contains(node))
  })

  useEscapeLayer(active, {
    kind: 'popover',
    ref: panelRef,
    onEscape: () => {
      onDismiss('escape')
    },
    onReplaced: () => {
      onDismiss('replaced')
    },
  })

  useEffect(() => {
    if (!active) return

    function handlePointerDown(event: PointerEvent) {
      if (!isInside(event.target)) dismiss('outside')
    }

    // A popover is not modal, but one left open behind the focus covers the
    // page and takes a later Escape.
    function handleFocusIn(event: FocusEvent) {
      if (!isInside(event.target)) dismiss('focus')
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('focusin', handleFocusIn)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('focusin', handleFocusIn)
    }
  }, [active])
}

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

// Moves focus to the first focusable element inside container, or to the
// container itself.
export function focusFirst(container: HTMLElement): void {
  const target = container.querySelector<HTMLElement>(FOCUSABLE) ?? container
  target.focus()
}
