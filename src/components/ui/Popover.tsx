import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { classNames } from './classNames'
import { Tooltip } from './Tooltip'
import { focusFirst, useDismiss } from './useDismiss'
import { useKeepOnScreen } from './useKeepOnScreen'

export interface PopoverProps {
  // The trigger's tooltip, and the popover's accessible name unless label
  // gives one.
  readonly title: string
  // The popover's accessible name, where the trigger's tooltip says more
  // than a name, as Screenshot's does (a11y-ui review ISS-035).
  readonly label?: string | undefined
  // The trigger shows only an icon: it is named by triggerLabel or title,
  // and title shows as the styled Tooltip on hover and focus (ISS-030).
  readonly iconTrigger?: boolean | undefined
  readonly trigger: ReactNode
  readonly children: ReactNode
  // Controlled when set.
  readonly open?: boolean | undefined
  readonly onOpenChange?: ((open: boolean) => void) | undefined
  // Which edge of the trigger the popover lines up with.
  readonly align?: 'start' | 'end' | undefined
  readonly triggerClassName?: string | undefined
  // The trigger's accessible name, where its tooltip says more than its name.
  readonly triggerLabel?: string | undefined
  readonly disabled?: boolean | undefined
  readonly className?: string | undefined
}

// A panel that opens below its trigger button, moved back inside the window
// where it would run off it, and scrolling where it is taller than the room
// below. Focus moves into it; Escape, or closing from inside, returns focus
// to the trigger. A click outside, focus moving out, as Tab past its last
// control does, or opening another popover, also closes it, without moving
// focus. In a field inside it, the first Escape is the
// field's and leaves it; the next closes the popover.
export function Popover({
  title,
  label,
  iconTrigger = false,
  trigger,
  children,
  open,
  onOpenChange,
  align = 'start',
  triggerClassName,
  triggerLabel,
  disabled = false,
  className,
}: PopoverProps) {
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isOpen = open ?? uncontrolledOpen

  function setOpen(nextOpen: boolean) {
    if (open === undefined) setUncontrolledOpen(nextOpen)
    onOpenChange?.(nextOpen)
  }

  const wasOpenRef = useRef(isOpen)
  const dismissedOutsideRef = useRef(false)

  useKeepOnScreen(panelRef, isOpen)

  // Another popover opening closes this one (a11y-ui review ISS-025), and
  // leaves focus in the new one, as a click outside does.
  useDismiss(isOpen, panelRef, [triggerRef], (reason) => {
    dismissedOutsideRef.current = reason !== 'escape'
    setOpen(false)
    // Escape returns focus to the trigger from inside the popover only, not
    // from wherever focus went (a11y-ui review ISS-034).
    const active = document.activeElement
    const inside =
      active === null ||
      active === document.body ||
      active === triggerRef.current ||
      panelRef.current?.contains(active) === true
    if (reason === 'escape' && inside) triggerRef.current?.focus()
  })

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen

    if (isOpen) {
      dismissedOutsideRef.current = false
      const panel = panelRef.current
      if (panel !== null) {
        focusFirst(panel)
        // In a popover that scrolls, a first control further down would
        // scroll its start out of view, as Help's links do in a short
        // window: the popover takes focus instead, and Tab goes on to it.
        if (panel.scrollTop > 0) {
          panel.scrollTop = 0
          panel.focus({ preventScroll: true })
        }
      }
      return
    }

    // Closed from inside, such as by picking a menu item: the focused
    // element went with the panel, so focus returns to the trigger
    // (15.5-D). A click outside leaves focus where it went.
    const lost =
      document.activeElement === null || document.activeElement === document.body
    if (wasOpen && lost && !dismissedOutsideRef.current) triggerRef.current?.focus()
  }, [isOpen])

  const button = (
    <button
      ref={triggerRef}
      type="button"
      title={iconTrigger ? undefined : title}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-controls={isOpen ? id : undefined}
      aria-label={iconTrigger ? (triggerLabel ?? title) : triggerLabel}
      disabled={disabled}
      className={classNames('ui-button', 'ui-button--ghost', triggerClassName)}
      onClick={() => {
        setOpen(!isOpen)
      }}
    >
      {trigger}
    </button>
  )

  return (
    <span className="ui-popover-anchor">
      {iconTrigger ? (
        // Below, as the top bar's tools are, and not over its own popover.
        <Tooltip title={title} placement="bottom" contents suppressed={isOpen}>
          {button}
        </Tooltip>
      ) : (
        button
      )}
      {isOpen ? (
        <div
          ref={panelRef}
          id={id}
          role="dialog"
          aria-label={label ?? title}
          tabIndex={-1}
          className={classNames('ui-popover', `ui-popover--${align}`, className)}
        >
          {children}
        </div>
      ) : null}
    </span>
  )
}
