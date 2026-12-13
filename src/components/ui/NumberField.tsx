import { useId, useRef, useState, type ReactNode } from 'react'
import { classNames } from './classNames'
import { InfoTip } from './InfoTip'

export interface NumberFieldProps {
  readonly title: string
  readonly label: ReactNode
  readonly value: number
  readonly min?: number | undefined
  readonly max?: number | undefined
  // 'any' takes any value; the arrow keys still step by 1.
  readonly step?: number | 'any' | undefined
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
  // A definition of the term, in an InfoTip beside the label, as Select has.
  readonly info?: string | undefined
}

// What the last commit did that the field's value alone does not say.
interface FieldNotice {
  readonly text: string
  // A refused value: the draft stays, marked invalid.
  readonly refused: boolean
  // A clamp is said while the value it set stays.
  readonly value: number
}

// The keys that step a number input, which apply at once.
const STEP_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'])

// A number input that commits typed text on Enter or blur, so typing "1" on
// the way to "100" does not apply 1, and says "Press Enter to apply" while
// typed text waits (a11y-ui review ISS-145). A step, by the arrow keys or the
// stepper buttons, applies at once (ISS-003). Escape puts the last committed
// value back. A value clamped to min or max, or refused by validate, is said
// under the field in a polite live region, and the range is in its
// description, so the change is not silent (ISS-004).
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
  info,
}: NumberFieldProps) {
  const id = useId()
  const rangeId = useId()
  const messageId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  // Set by Escape until the next edit: a blur in the same key press, as when
  // a popover, the drawer or a window moves focus out of the field, must not
  // commit the draft the press put back (a11y-ui review ISS-005, ISS-023).
  const escapedRef = useRef(false)
  // A step key or a press on the stepper buttons, whose change applies at once.
  const steppingRef = useRef<'key' | 'pointer' | null>(null)
  // The draft is text the browser cannot read as a number, such as "1e",
  // which it reports as an empty value (a11y-ui review ISS-196).
  const unreadableRef = useRef(false)
  const [notice, setNotice] = useState<FieldNotice | null>(null)
  const range = rangeCopy(min, max, unit)
  // The browser counts steps from min: 0.1 would make 20 a step mismatch and
  // ArrowUp give 20.1, 21.1 (ISS-070). A min that is not a whole number of
  // steps is left to the clamp below, so steps count from 0.
  const nativeMin = min !== undefined && isWholeSteps(min, step ?? 1) ? min : undefined

  function commit() {
    if (draft === null || escapedRef.current) {
      escapedRef.current = false
      return
    }
    commitText(draft)
  }

  function commitText(text: string) {
    const parsed = Number(text)
    const unreadable = unreadableRef.current
    unreadableRef.current = false
    if (text.trim() === '' && emptyValue !== undefined && !unreadable) {
      setDraft(null)
      setNotice(null)
      if (!Object.is(emptyValue, value)) onChange(emptyValue)
      return
    }
    // An empty field, or text the browser cannot read as a number such as
    // "1e" (which it reports as empty), puts the value back and says so.
    if (text.trim() === '' || !Number.isFinite(parsed)) {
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
  const committedText =
    emptyValue !== undefined && !Number.isFinite(value) ? '' : String(value)
  const pending = draft !== null && !refused && draft !== committedText
  const message =
    notice !== null && (refused || notice.value === value)
      ? notice.text
      : pending
        ? 'Press Enter to apply'
        : null
  const description = [
    range === null ? null : rangeId,
    message === null ? null : messageId,
    describedBy ?? null,
  ]
    .filter((part) => part !== null)
    .join(' ')

  return (
    <div className={classNames('ui-field', 'ui-number-field', className)}>
      {info === undefined ? (
        <label htmlFor={id} className="ui-field-label">
          {label}
        </label>
      ) : (
        <div className="ui-label-row">
          <label htmlFor={id} className="ui-field-label">
            {label}
          </label>
          <InfoTip title={typeof label === 'string' ? label : title}>{info}</InfoTip>
        </div>
      )}
      <span className="ui-number-field-input">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          title={title}
          value={draft ?? committedText}
          placeholder={placeholder}
          min={nativeMin}
          max={max}
          step={step}
          disabled={disabled}
          aria-invalid={refused || invalid ? true : undefined}
          aria-describedby={description === '' ? undefined : description}
          onChange={(event) => {
            escapedRef.current = false
            const text = event.currentTarget.value
            // Typing, pasting or deleting while the pointer is down is text,
            // not the stepper.
            const typed =
              event.nativeEvent instanceof InputEvent &&
              /^(insert(Text|FromPaste|FromDrop|CompositionText)|delete)/.test(
                event.nativeEvent.inputType,
              )
            const stepped =
              steppingRef.current === 'key' ||
              (steppingRef.current === 'pointer' && !typed)
            if (steppingRef.current === 'key') steppingRef.current = null
            if (stepped && text.trim() !== '') {
              unreadableRef.current = false
              setDraft(text)
              commitText(text)
              return
            }
            unreadableRef.current = text === '' && event.currentTarget.validity.badInput
            setDraft(text)
            setNotice(null)
          }}
          onBlur={() => {
            steppingRef.current = null
            commit()
          }}
          onPointerDown={() => {
            steppingRef.current = 'pointer'
          }}
          onPointerUp={() => {
            steppingRef.current = null
          }}
          onPointerCancel={() => {
            steppingRef.current = null
          }}
          onKeyDown={(event) => {
            steppingRef.current = STEP_KEYS.has(event.key) ? 'key' : null
            if (event.key === 'Enter') {
              // Applies the field, and does not also submit a form it is in,
              // such as the dataset form's Boundary limit (ISS-024).
              event.preventDefault()
              commit()
            }
            if (event.key === 'Escape') {
              escapedRef.current = true
              unreadableRef.current = false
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

function isWholeSteps(value: number, step: number | 'any'): boolean {
  if (step === 'any') return true
  const steps = value / step
  return Math.abs(steps - Math.round(steps)) < 1e-9
}

function withUnit(value: number, unit: string | undefined): string {
  return unit === undefined ? value.toLocaleString() : `${value.toLocaleString()} ${unit}`
}
