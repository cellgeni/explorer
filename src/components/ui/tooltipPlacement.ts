import { useLayoutEffect, type RefObject } from 'react'
import { SCREEN_MARGIN } from './useKeepOnScreen'

// The gap between the anchor and the tooltip; the tooltip's ::before bridge
// spans it.
export const TOOLTIP_GAP = 6

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

interface Size {
  readonly width: number
  readonly height: number
}

export type TooltipSide = 'top' | 'bottom'

export interface TooltipPlacement {
  readonly left: number
  readonly top: number
  // The side asked for, or the other where only that one has room.
  readonly side: TooltipSide
}

// Where a tooltip goes in the window, from its anchor's box: on the side
// asked for, or on the other where the asked side is too short and the other
// has more room; centred on the anchor or from its left edge; and inside the
// window's margins. It is placed against the window, not the panel it is in,
// so a scrolling panel cannot cut it off and the top bar cannot cover it
// (a11y-ui review ISS-019, ISS-020).
export function tooltipPlacement(
  anchor: Box,
  tooltip: Size,
  screen: Size,
  side: TooltipSide,
  align: 'center' | 'start',
): TooltipPlacement {
  const roomAbove = anchor.top - TOOLTIP_GAP - SCREEN_MARGIN
  const below = anchor.top + anchor.height + TOOLTIP_GAP
  const roomBelow = screen.height - SCREEN_MARGIN - below
  const fits = side === 'top' ? roomAbove : roomBelow
  const other = side === 'top' ? roomBelow : roomAbove
  const placed: TooltipSide =
    fits >= tooltip.height || other <= fits ? side : side === 'top' ? 'bottom' : 'top'

  const left = clamp(
    align === 'start' ? anchor.left : anchor.left + (anchor.width - tooltip.width) / 2,
    SCREEN_MARGIN,
    screen.width - SCREEN_MARGIN - tooltip.width,
  )
  const top = clamp(
    placed === 'top' ? anchor.top - TOOLTIP_GAP - tooltip.height : below,
    SCREEN_MARGIN,
    screen.height - SCREEN_MARGIN - tooltip.height,
  )

  return { left: Math.round(left), top: Math.round(top), side: placed }
}

// The low bound wins, so a box wider or taller than the room keeps its start
// in view.
function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high))
}

// Each shown tooltip's anchor. The tooltip is drawn at the end of the page,
// outside the panel its anchor is in, so a click on it is not taken for a
// click outside that panel (useDismiss).
const anchors = new WeakMap<Element, Element>()

// The anchor of the tooltip node is in, or node itself.
export function tooltipAnchorOf(node: Node): Node {
  const tooltip = node instanceof Element ? node.closest('.ui-tooltip') : null
  return (tooltip === null ? undefined : anchors.get(tooltip)) ?? node
}

// While active, places the tooltip from its anchor (tooltipPlacement), and
// again when the window resizes, anything scrolls or the tooltip's size
// changes. The side it went to is its data-side, which points its bridge.
export function useTooltipPlacement(
  anchorRef: RefObject<HTMLElement | null>,
  tooltipRef: RefObject<HTMLElement | null>,
  active: boolean,
  side: TooltipSide,
  align: 'center' | 'start',
): void {
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const tooltip = tooltipRef.current
    if (!active || anchor === null || tooltip === null) return
    anchors.set(tooltip, anchor)

    const place = () => {
      // Measured at the corner, so its width is its own, not what is left
      // of the window from where it was.
      tooltip.style.setProperty('left', '0px')
      tooltip.style.setProperty('top', '0px')
      const box = tooltip.getBoundingClientRect()
      // Not laid out (jsdom).
      if (box.width === 0 && box.height === 0) return
      // An anchor drawn as its child alone has no box of its own.
      const measured =
        getComputedStyle(anchor).display === 'contents'
          ? (anchor.firstElementChild ?? anchor)
          : anchor
      const placement = tooltipPlacement(
        measured.getBoundingClientRect(),
        box,
        {
          width: document.documentElement.clientWidth,
          height: document.documentElement.clientHeight,
        },
        side,
        align,
      )
      tooltip.style.setProperty('left', `${placement.left}px`)
      tooltip.style.setProperty('top', `${placement.top}px`)
      tooltip.dataset.side = placement.side
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, { capture: true, passive: true })
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(tooltip)

    return () => {
      anchors.delete(tooltip)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, { capture: true })
      observer?.disconnect()
    }
  }, [active, align, anchorRef, side, tooltipRef])
}
