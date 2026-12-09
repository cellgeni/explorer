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
import { tooltipDescription } from './tooltipDescription'
import { useTooltipPlacement } from './tooltipPlacement'

const SHOW_DELAY_MS = 400

// Focus from the keyboard, or a script's after it, not a click's or a
// script's after a click.
function isFocusVisible(target: EventTarget): boolean {
  if (!(target instanceof Element)) return true
  try {
    return target.matches(':focus-visible')
  } catch {
    return true
  }
}

export interface TooltipProps {
  // The tooltip text. It also describes the child (aria-describedby).
  readonly title: string
  // One element. A native control here needs no title of its own: the audit
  // in nativeTitleAudit.test.ts counts this tooltip instead, and a native
  // title would show a second tooltip. Its aria-label, where it has one, is
  // not said again in its description.
  readonly children: ReactElement<{
    'aria-describedby'?: string | undefined
    'aria-label'?: string | undefined
  }>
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
  // No box of its own, so the child keeps its place in the layout, such as
  // an icon button placed by its own class; placed from the child.
  readonly contents?: boolean | undefined
  // Not shown, as while the popover its child opens is open.
  readonly suppressed?: boolean | undefined
}

// A styled tooltip, shown after a short hover or at once on focus (keyboard
// focus alone where it is only the child's name), and hidden by Escape
// wherever focus is. It is drawn at the end of the page and placed against
// the window, flipping below the anchor where there is no room above, so a
// scrolling panel cannot cut it off and the top bar cannot cover it (a11y-ui
// review ISS-019, ISS-020). The pointer can move onto it to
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
  contents = false,
  suppressed = false,
}: TooltipProps) {
  const id = useId()
  const descriptionId = useId()
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tooltipRef = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [focused, setFocused] = useState(false)
  // Shown by a click or tap (toggle), so the pointer leaving does not hide
  // it: a touch leaves as the finger lifts (a11y-ui review ISS-021).
  const [pinned, setPinned] = useState(false)
  // Set by a press on the tooltip until its click: the press can take focus
  // from the child, and that blur is not leaving it.
  const pressedTooltipRef = useRef(false)
  const shown = visible && !suppressed
  const description = tooltipDescription(title, children.props['aria-label'])
  // The tooltip itself describes the child where its text is the
  // description; otherwise it is drawn only while shown.
  const describedBy =
    description === null || children.props['aria-describedby'] !== undefined
      ? undefined
      : description === title
        ? id
        : descriptionId

  useTooltipPlacement(anchorRef, tooltipRef, shown, placement, align)

  // Escape hides a shown tooltip, however it was shown: a hover leaves focus
  // elsewhere. It goes through the Escape stack, so a tooltip shown in a
  // popover hides before the popover closes (a11y-ui review ISS-022), and
  // the press is marked handled, so it does nothing else, such as leaving
  // the active tool.
  // A tooltip that is only the focused child's name, such as a window's
  // Close button's as the window opens, is no content of its own: Escape
  // hides it and goes on to close the window or leave the tool, so it costs
  // no extra press (a11y-ui review ISS-030). One shown by hovering, or that
  // says more, takes the press first.
  const passesEscape = description === null && focused && !hovering
  useEscapeLayer(shown && !passesEscape, {
    kind: 'tooltip',
    ref: tooltipRef,
    onEscape: hide,
  })
  useEffect(() => {
    if (!shown || !passesEscape) return
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setVisible(false)
        setPinned(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [shown, passesEscape])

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
      className={classNames(
        'ui-tooltip-anchor',
        contents && 'ui-tooltip-anchor--contents',
      )}
      onPointerEnter={() => {
        setHovering(true)
      }}
      onPointerLeave={() => {
        setHovering(false)
        if (!pinned) setVisible(false)
      }}
      onFocus={(event) => {
        setFocused(true)
        // One that is only the child's name shows on keyboard focus alone:
        // after a click, or as a window opened by one focuses its Close
        // button, it would only cover what is next to it (a11y-ui review
        // ISS-030). One that says more shows on any focus.
        if (description === null && !isFocusVisible(event.target)) return
        setVisible(true)
      }}
      onBlur={() => {
        setFocused(false)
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
      {/* A child with a description of its own, such as a grip saying
          where it is, keeps it. */}
      {cloneElement(children, {
        'aria-describedby': children.props['aria-describedby'] ?? describedBy,
      })}
      {describedBy === descriptionId ? (
        <span id={descriptionId} className="visually-hidden">
          {description}
        </span>
      ) : null}
      {describedBy === id || shown
        ? createPortal(
            <span
              ref={tooltipRef}
              role="tooltip"
              id={id}
              className={classNames('ui-tooltip', wide && 'ui-tooltip--wide')}
              data-side={placement}
              hidden={!shown}
              onPointerDown={() => {
                pressedTooltipRef.current = true
              }}
            >
              {title}
              {detail}
            </span>,
            document.body,
          )
        : null}
    </span>
  )
}
