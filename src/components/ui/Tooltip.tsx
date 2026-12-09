import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { classNames } from './classNames'
import { useEscapeLayer } from './escapeStack'
import { useTooltipPlacement } from './tooltipPlacement'

const SHOW_DELAY_MS = 400

export interface TooltipProps {
  // The tooltip text. It also describes the child (aria-describedby).
  readonly title: string
  // One element. A native control here needs no title of its own: the audit
  // in nativeTitleAudit.test.ts counts this tooltip instead, and a native
  // title would show a second tooltip.
  readonly children: ReactElement<{ 'aria-describedby'?: string | undefined }>
  // The side it goes to, unless only the other has room.
  readonly placement?: 'top' | 'bottom' | undefined
  // Centred on the child, or starting at its left edge, as an InfoTip's does
  // beside its label.
  readonly align?: 'center' | 'start' | undefined
  // Wraps a sentence or two instead of one line (InfoTip).
  readonly wide?: boolean | undefined
  // Extra content after the text, such as a Kbd.
  readonly detail?: ReactNode
  // A click or tap on the child shows the tooltip until a second one, Escape
  // or a press elsewhere (InfoTip). Hover and focus alone miss a tap where
  // the browser does not focus the button, as Safari does not.
  readonly toggle?: boolean | undefined
}

// A styled tooltip, shown after a short hover or at once on keyboard focus,
// and hidden by Escape wherever focus is. It is drawn at the end of the page
// and placed against the window, flipping below the anchor where there is no
// room above, so a scrolling panel cannot cut it off and the top bar cannot
// cover it (a11y-ui review ISS-019, ISS-020). The pointer can move onto it to
// read it, as WCAG 1.4.13 asks (EXP-306): in React's tree it is still part of
// the anchor, and a bridge in the stylesheet spans the gap to it.
export function Tooltip({
  title,
  children,
  placement = 'top',
  align = 'center',
  wide = false,
  detail,
  toggle = false,
}: TooltipProps) {
  const id = useId()
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tooltipRef = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [hovering, setHovering] = useState(false)
  // Shown by a click or tap (toggle), so the pointer leaving does not hide
  // it: a touch leaves as the finger lifts (a11y-ui review ISS-021).
  const [pinned, setPinned] = useState(false)
  // Set by a press on the tooltip until its click: the press can take focus
  // from the child, and that blur is not leaving it.
  const pressedTooltipRef = useRef(false)

  useTooltipPlacement(anchorRef, tooltipRef, visible, placement, align)

  // Escape hides a shown tooltip, however it was shown: a hover leaves focus
  // elsewhere. It goes through the Escape stack, so a tooltip shown in a
  // popover hides before the popover closes (a11y-ui review ISS-022), and
  // the press is marked handled, so it does nothing else, such as leaving
  // the active tool.
  useEscapeLayer(visible, {
    kind: 'tooltip',
    ref: tooltipRef,
    onEscape: hide,
  })

  // A press anywhere but the child or the tooltip hides a pinned tooltip,
  // as blur does where the click focused the child.
  useEffect(() => {
    if (!pinned) return
    function handlePointerDown(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (anchorRef.current?.contains(target) || tooltipRef.current?.contains(target)) {
        return
      }
      setHovering(false)
      setVisible(false)
      setPinned(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [pinned])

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
    setPinned(false)
  }

  return (
    <span
      ref={anchorRef}
      className="ui-tooltip-anchor"
      onPointerEnter={() => {
        setHovering(true)
      }}
      onPointerLeave={() => {
        setHovering(false)
        if (!pinned) setVisible(false)
      }}
      onFocus={() => {
        setVisible(true)
      }}
      onBlur={() => {
        if (pressedTooltipRef.current) {
          pressedTooltipRef.current = false
          return
        }
        hide()
      }}
      onClick={(event) => {
        // A click on the tooltip, drawn elsewhere but part of the anchor in
        // React's tree, is not a click on the child.
        if (tooltipRef.current?.contains(event.target as Node)) {
          pressedTooltipRef.current = false
          return
        }
        if (!toggle) return
        if (pinned) {
          hide()
        } else {
          setPinned(true)
          setVisible(true)
        }
      }}
    >
      {cloneElement(children, { 'aria-describedby': id })}
      {createPortal(
        <span
          ref={tooltipRef}
          role="tooltip"
          id={id}
          className={classNames('ui-tooltip', wide && 'ui-tooltip--wide')}
          data-side={placement}
          hidden={!visible}
          onPointerDown={() => {
            pressedTooltipRef.current = true
          }}
        >
          {title}
          {detail}
        </span>,
        document.body,
      )}
    </span>
  )
}
