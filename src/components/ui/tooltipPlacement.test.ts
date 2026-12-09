import { describe, expect, it } from 'vitest'
import { TOOLTIP_GAP, tooltipPlacement } from './tooltipPlacement'
import { SCREEN_MARGIN } from './useKeepOnScreen'

const SCREEN = { width: 1024, height: 768 }
const TIP = { width: 260, height: 60 }

describe('tooltipPlacement', () => {
  it('centres a tooltip above its anchor, or starts it at the left edge', () => {
    const anchor = { left: 500, top: 400, width: 24, height: 24 }

    expect(tooltipPlacement(anchor, TIP, SCREEN, 'top', 'center')).toEqual({
      left: 382,
      top: 400 - TOOLTIP_GAP - 60,
      side: 'top',
    })
    expect(tooltipPlacement(anchor, TIP, SCREEN, 'top', 'start').left).toBe(500)
    expect(tooltipPlacement(anchor, TIP, SCREEN, 'bottom', 'start')).toEqual({
      left: 500,
      top: 400 + 24 + TOOLTIP_GAP,
      side: 'bottom',
    })
  })

  // Under the top bar, a tooltip above would be cut off or covered
  // (a11y-ui review ISS-020): it goes below instead.
  it('flips to the other side where the asked side is too short', () => {
    const nearTop = { left: 500, top: 50, width: 24, height: 24 }
    expect(tooltipPlacement(nearTop, TIP, SCREEN, 'top', 'start')).toMatchObject({
      top: 50 + 24 + TOOLTIP_GAP,
      side: 'bottom',
    })

    const nearBottom = { left: 500, top: 720, width: 24, height: 24 }
    expect(tooltipPlacement(nearBottom, TIP, SCREEN, 'bottom', 'start')).toMatchObject({
      top: 720 - TOOLTIP_GAP - 60,
      side: 'top',
    })
  })

  it('stays on the asked side when the other has no more room, inside the margins', () => {
    // 56 px above, 12 px below: neither fits, and above has more room.
    const short = { width: 1024, height: 120 }
    const anchor = { left: 500, top: 70, width: 24, height: 24 }
    expect(tooltipPlacement(anchor, TIP, short, 'top', 'start')).toEqual({
      left: 500,
      top: SCREEN_MARGIN,
      side: 'top',
    })
  })

  // An InfoTip at the right edge of a drawer: the tooltip moves left, back
  // inside the window, instead of running past it (ISS-019).
  it('moves a tooltip back inside the window sideways', () => {
    const atRight = { left: 1000, top: 400, width: 24, height: 24 }
    expect(tooltipPlacement(atRight, TIP, SCREEN, 'top', 'start').left).toBe(
      1024 - SCREEN_MARGIN - 260,
    )
    const atLeft = { left: 2, top: 400, width: 24, height: 24 }
    expect(tooltipPlacement(atLeft, TIP, SCREEN, 'top', 'center').left).toBe(
      SCREEN_MARGIN,
    )
    // Wider than the window: its start stays in view.
    const narrow = { width: 200, height: 768 }
    expect(tooltipPlacement(atLeft, TIP, narrow, 'top', 'start').left).toBe(SCREEN_MARGIN)
  })
})
