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
}

// A number input that commits on Enter or blur, so typing "1" on the way to
// "100" does not apply 1. Escape puts the last committed value back.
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
}: NumberFieldProps) {
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  // Set by Escape until the next edit: a blur in the same key press, as when
  // a popover, the drawer or a window moves focus out of the field, must not
  // commit the draft the press put back (a11y-ui review ISS-005, ISS-023).
  const escapedRef = useRef(false)

  function commit() {
    if (draft === null || escapedRef.current) {
      escapedRef.current = false
      return
    }
    const parsed = Number(draft)
    setDraft(null)
    if (draft.trim() === '' && emptyValue !== undefined) {
      if (!Object.is(emptyValue, value)) onChange(emptyValue)
      return
    }
    if (draft.trim() === '' || !Number.isFinite(parsed)) return
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed))
    if (clamped !== value) onChange(clamped)
  }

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
          onChange={(event) => {
            escapedRef.current = false
            setDraft(event.currentTarget.value)
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
            if (event.key === 'Escape') {
              escapedRef.current = true
              setDraft(null)
            }
          }}
        />
        {unit !== undefined ? <span className="ui-field-unit">{unit}</span> : null}
      </span>
    </div>
  )
}
