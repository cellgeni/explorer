import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { classNames } from './classNames'
import { Tooltip } from './Tooltip'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

type NativeButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'title' | 'type' | 'className' | 'children'
>

export interface ButtonProps extends NativeButtonProps {
  // Every control shows a native tooltip (see nativeTitleAudit.test.ts).
  readonly title: string
  readonly children: ReactNode
  readonly variant?: ButtonVariant | undefined
  readonly type?: 'button' | 'submit' | 'reset' | undefined
  readonly className?: string | undefined
  readonly ref?: Ref<HTMLButtonElement> | undefined
}

// A text button. Names stay in Title Case (plan 15, D5).
export function Button({
  title,
  children,
  variant = 'secondary',
  type = 'button',
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      title={title}
      className={classNames('ui-button', `ui-button--${variant}`, className)}
    >
      {children}
    </button>
  )
}

export interface IconButtonProps extends NativeButtonProps {
  // Also the accessible name, unless aria-label is given.
  readonly title: string
  readonly icon: ReactNode
  readonly variant?: ButtonVariant | undefined
  readonly className?: string | undefined
  readonly ref?: Ref<HTMLButtonElement> | undefined
  // No tooltip shown, as while the grid or window the button opens is open:
  // a hover tooltip would take the first Escape from it (a11y-ui review
  // ISS-101), as a popover's trigger's does not.
  readonly tooltipSuppressed?: boolean | undefined
}

// A square button that shows only an icon.
export function IconButton({
  title,
  icon,
  variant = 'ghost',
  className,
  'aria-label': ariaLabel,
  tooltipSuppressed = false,
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      {...rest}
      type="button"
      title={rest.disabled === true ? title : undefined}
      aria-label={ariaLabel ?? title}
      className={classNames(
        'ui-button',
        'ui-icon-button',
        `ui-button--${variant}`,
        className,
      )}
    >
      {icon}
    </button>
  )
  // The styled Tooltip, shown on keyboard focus and hover, in place of a
  // native title, which keyboard and touch never see (a11y-ui review
  // ISS-030). A disabled button gets no pointer events, so it keeps the
  // native title, which says why it is off; the tree stays the same either
  // way, so turning it on or off keeps the button and its focus.
  return (
    <Tooltip
      title={title}
      contents
      suppressed={rest.disabled === true || tooltipSuppressed}
    >
      {button}
    </Tooltip>
  )
}
