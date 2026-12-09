import { useId, type ReactNode } from 'react'
import { IconButton } from './Button'
import { classNames } from './classNames'
import { ChevronDownIcon, CloseIcon } from './icons'

export interface CardProps {
  // The heading, which also names the card's region.
  readonly title: string
  readonly children: ReactNode
  readonly subtitle?: ReactNode
  // Buttons shown in the header, before the close button.
  readonly actions?: ReactNode
  readonly onClose?: (() => void) | undefined
  // Defaults to "Close <title>".
  readonly closeTitle?: string | undefined
  readonly className?: string | undefined
  // Folded to its header: a button after the actions shows or hides the
  // body, which stays mounted so it keeps its tab and scroll.
  readonly collapsed?: boolean | undefined
  readonly onCollapsedChange?: ((collapsed: boolean) => void) | undefined
  // Buttons after the collapse button, before the close button.
  readonly controls?: ReactNode
}

// A floating result card, such as Selection or Cell (plan 15.2-D).
export function Card({
  title,
  children,
  subtitle,
  actions,
  onClose,
  closeTitle,
  className,
  collapsed = false,
  onCollapsedChange,
  controls,
}: CardProps) {
  const headingId = useId()
  const bodyId = useId()
  const isCollapsed = onCollapsedChange !== undefined && collapsed

  return (
    <section
      aria-labelledby={headingId}
      className={classNames('ui-card', isCollapsed && 'is-collapsed', className)}
    >
      <header className="ui-card-header">
        <div className="ui-card-heading">
          <h2 id={headingId}>{title}</h2>
          {subtitle !== undefined ? <p>{subtitle}</p> : null}
        </div>
        {actions}
        {onCollapsedChange === undefined ? null : (
          <IconButton
            className="ui-card-collapse"
            title={isCollapsed ? `Expand ${title}` : `Collapse ${title}`}
            // One name; aria-expanded says the state (a11y-ui review ISS-026).
            aria-label={`${title} details`}
            aria-expanded={!isCollapsed}
            aria-controls={bodyId}
            icon={<ChevronDownIcon />}
            onClick={() => {
              onCollapsedChange(!isCollapsed)
            }}
          />
        )}
        {controls}
        {onClose !== undefined ? (
          <IconButton
            title={closeTitle ?? `Close ${title}`}
            icon={<CloseIcon />}
            onClick={onClose}
          />
        ) : null}
      </header>
      <div id={bodyId} className="ui-card-body" hidden={isCollapsed}>
        {children}
      </div>
    </section>
  )
}
