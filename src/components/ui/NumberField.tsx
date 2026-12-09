import { useId, useRef, useState, type ReactNode } from 'react'
import { classNames } from './classNames'

export interface NumberFieldProps {
  readonly title: string
  readonly label: ReactNode
  readonly value: number
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  // Shown after the field, such as "µm".
  readonly unit?: string | undefined
  // Called on Enter or blur with a finite number clamped to min and max.
  readonly onChange: (value: number) => void
  // With this, the field may be left empty: a value that is not finite
  // shows as empty, and clearing the field commits this value.
  readonly emptyValue?: number | undefined
  readonly placeholder?: string | undefined
  readonly disabled?: boolean | undefined
  readonly className?: string | undefined
  // Refuses a committed value with the reason, said under the field; the
  // typed text stays until edited or Escape (a11y-ui review ISS-076).
  readonly validate?: ((value: number) => string | null) | undefined
  // Marks the field invalid for a problem it shares with another, such as
  // From above To, which the parent says once in the element describedBy
  // names (ISS-069).
  readonly invalid?: boolean | undefined
  readonly describedBy?: string | undefined
}

// What the last commit did that the field's value alone does not say.
interface FieldNotice {
  readonly text: string
  // A refused value: the draft stays, marked invalid.
  readonly refused: boolean
  // A clamp is said while the value it set stays.
  readonly value: number
}

// A number input that commits on Enter or blur, so typing "1" on the way to
// "100" does not apply 1. Escape puts the last committed value back. A value
// clamped to min or max, or refused by validate, is said under the field in
// a polite live region, and the range is in its description, so the change
// is not silent (a11y-ui review ISS-004).
export function NumberField({
  title,
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  disabled = false,
  className,
  emptyValue,
  placeholder,
  validate,
  invalid = false,
  describedBy,
}: NumberFieldProps) {
  const id = useId()
  const rangeId = useId()
  const messageId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  // Set by Escape until the next edit: a blur in the same key press, as when
  // a popover, the drawer or a window moves focus out of the field, must not
  // commit the draft the press put back (a11y-ui review ISS-005, ISS-023).
  const escapedRef = useRef(false)
  const [notice, setNotice] = useState<FieldNotice | null>(null)
  const range = rangeCopy(min, max, unit)

  function commit() {
    if (draft === null || escapedRef.current) {
      escapedRef.current = false
      return
    }
    const parsed = Number(draft)
    if (draft.trim() === '' && emptyValue !== undefined) {
      setDraft(null)
      setNotice(null)
      if (!Object.is(emptyValue, value)) onChange(emptyValue)
      return
    }
    // An empty field, or text the browser cannot read as a number such as
    // "1e" (which it reports as empty), puts the value back and says so.
    if (draft.trim() === '' || !Number.isFinite(parsed)) {
      setDraft(null)
      setNotice(
        Number.isFinite(value)
          ? { text: `Not a number; kept ${withUnit(value, unit)}`, refused: false, value }
          : null,
      )
      return
    }
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed))
    const refusal = validate?.(clamped) ?? null
    if (refusal !== null) {
      setNotice({ text: refusal, refused: true, value: clamped })
      return
    }
    setDraft(null)
    setNotice(
      clamped === parsed
        ? null
        : {
            text: `Set to ${withUnit(clamped, unit)}, the ${clamped === max ? 'highest' : 'lowest'} allowed`,
            refused: false,
            value: clamped,
          },
    )
    if (clamped !== value) onChange(clamped)
  }

  const refused = notice?.refused === true && draft !== null
  const message =
    notice !== null && (refused || notice.value === value) ? notice.text : null
  const description = [
    range === null ? null : rangeId,
    message === null ? null : messageId,
    describedBy ?? null,
  ]
    .filter((part) => part !== null)
    .join(' ')

  return (
    <div className={classNames('ui-field', 'ui-number-field', className)}>
      <label htmlFor={id} className="ui-field-label">
        {label}
      </label>
      <span className="ui-number-field-input">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          title={title}
          value={
            draft ??
            (emptyValue !== undefined && !Number.isFinite(value) ? '' : String(value))
          }
          placeholder={placeholder}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-invalid={refused || invalid ? true : undefined}
          aria-describedby={description === '' ? undefined : description}
          onChange={(event) => {
            escapedRef.current = false
            setDraft(event.currentTarget.value)
            setNotice(null)
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
            if (event.key === 'Escape') {
              escapedRef.current = true
              setDraft(null)
              setNotice(null)
            }
          }}
        />
        {unit !== undefined ? <span className="ui-field-unit">{unit}</span> : null}
      </span>
      {range === null ? null : (
        <span id={rangeId} className="visually-hidden">
          {range}
        </span>
      )}
      {/* Always there, so a new message is read. */}
      <span
        id={messageId}
        className={classNames('ui-field-message', refused && 'is-error')}
        aria-live="polite"
      >
        {message}
      </span>
    </div>
  )
}

// "Range 1 to 1,000 µm", "At least 0", "At most 8", or nothing.
function rangeCopy(
  min: number | undefined,
  max: number | undefined,
  unit: string | undefined,
): string | null {
  const low = min !== undefined && Number.isFinite(min) ? min : null
  const high = max !== undefined && Number.isFinite(max) ? max : null
  if (low !== null && high !== null) {
    return `Range ${low.toLocaleString()} to ${withUnit(high, unit)}`
  }
  if (low !== null) return `At least ${withUnit(low, unit)}`
  if (high !== null) return `At most ${withUnit(high, unit)}`
  return null
}

function withUnit(value: number, unit: string | undefined): string {
  return unit === undefined ? value.toLocaleString() : `${value.toLocaleString()} ${unit}`
}
