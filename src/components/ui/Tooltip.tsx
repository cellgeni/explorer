import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { classNames } from './classNames'
import { useEscapeLayer } from './escapeStack'
import { useKeepOnScreen } from './useKeepOnScreen'

const SHOW_DELAY_MS = 400

export interface TooltipProps {
  // The tooltip text. It also describes the child (aria-describedby).
  readonly title: string
  // One element. A native control here needs no title of its own: the audit
  // in nativeTitleAudit.test.ts counts this tooltip instead, and a native
  // title would show a second tooltip.
  readonly children: ReactElement<{ 'aria-describedby'?: string | undefined }>
  readonly placement?: 'top' | 'bottom' | undefined
  // Centred on the child, or starting at its left edge, which keeps a wide
  // tooltip inside a side panel.
  readonly align?: 'center' | 'start' | undefined
  // Wraps a sentence or two instead of one line (InfoTip).
  readonly wide?: boolean | undefined
  // Extra content after the text, such as a Kbd.
  readonly detail?: ReactNode
}

// A styled tooltip, shown after a short hover or at once on keyboard focus,
// and hidden by Escape wherever focus is. It stays inside the window, and the
// pointer can move onto it to read it, as WCAG 1.4.13 asks (EXP-306): it is
// part of the anchor, and a bridge in the stylesheet spans the gap to it.
export function Tooltip({
  title,
  children,
  placement = 'top',
  align = 'center',
  wide = false,
  detail,
}: TooltipProps) {
  const id = useId()
  const tooltipRef = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [hovering, setHovering] = useState(false)

  useKeepOnScreen(tooltipRef, visible)

  // Escape hides a shown tooltip, however it was shown: a hover leaves focus
  // elsewhere. It goes through the Escape stack, so a tooltip shown in a
  // popover hides before the popover closes (a11y-ui review ISS-022), and
  // the press is marked handled, so it does nothing else, such as leaving
  // the active tool.
  useEscapeLayer(visible, {
    kind: 'tooltip',
    ref: tooltipRef,
    onEscape: () => {
      setHovering(false)
      setVisible(false)
    },
  })

  useEffect(() => {
    if (!hovering) return
    const timer = window.setTimeout(() => {
      setVisible(true)
    }, SHOW_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [hovering])

  function hide() {
    setHovering(false)
    setVisible(false)
  }

  return (
    <span
      className="ui-tooltip-anchor"
      onPointerEnter={() => {
        setHovering(true)
      }}
      onPointerLeave={hide}
      onFocus={() => {
        setVisible(true)
      }}
      onBlur={hide}
    >
      {cloneElement(children, { 'aria-describedby': id })}
      <span
        ref={tooltipRef}
        role="tooltip"
        id={id}
        className={classNames(
          'ui-tooltip',
          `ui-tooltip--${placement}`,
          align === 'start' && 'ui-tooltip--start',
          wide && 'ui-tooltip--wide',
        )}
        hidden={!visible}
      >
        {title}
        {detail}
      </span>
    </span>
  )
}
