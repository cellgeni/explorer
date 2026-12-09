import { useId, type ReactNode } from 'react'
import { classNames } from './classNames'
import { ChevronDownIcon } from './icons'
import { InfoTip } from './InfoTip'

export interface SelectOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly disabled?: boolean | undefined
  // Consecutive options with the same group sit under it as an optgroup.
  readonly group?: string | undefined
}

export interface SelectProps<T extends string> {
  readonly title: string
  readonly label: ReactNode
  readonly value: T
  readonly options: readonly SelectOption<T>[]
  readonly onChange: (value: T) => void
  readonly disabled?: boolean | undefined
  // Keeps the label for screen readers only.
  readonly hideLabel?: boolean | undefined
  // A definition of the term, in an InfoTip beside the label.
  readonly info?: string | undefined
  readonly className?: string | undefined
}

// A labelled native select, styled to match the other fields.
export function Select<T extends string>({
  title,
  label,
  value,
  options,
  onChange,
  disabled = false,
  hideLabel = false,
  info,
  className,
}: SelectProps<T>) {
  const id = useId()
  const labelElement = (
    <label htmlFor={id} className={hideLabel ? 'visually-hidden' : 'ui-field-label'}>
      {label}
    </label>
  )

  return (
    <div className={classNames('ui-field', className)}>
      {info === undefined ? (
        labelElement
      ) : (
        <div className="ui-label-row">
          {labelElement}
          <InfoTip title={typeof label === 'string' ? label : title}>{info}</InfoTip>
        </div>
      )}
      <span className="ui-select">
        <select
          id={id}
          title={title}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = options.find(
              (option) => option.value === event.currentTarget.value,
            )
            if (next !== undefined) onChange(next.value)
          }}
        >
          {optionRuns(options).map((run) =>
            run.group === undefined ? (
              run.options.map(renderOption)
            ) : (
              <optgroup key={`group:${run.group}`} label={run.group}>
                {run.options.map(renderOption)}
              </optgroup>
            ),
          )}
        </select>
        <ChevronDownIcon />
      </span>
    </div>
  )
}

function renderOption<T extends string>(option: SelectOption<T>) {
  return (
    <option key={option.value} value={option.value} disabled={option.disabled}>
      {option.label}
    </option>
  )
}

// Options split where their group changes.
function optionRuns<T extends string>(
  options: readonly SelectOption<T>[],
): readonly {
  readonly group: string | undefined
  readonly options: SelectOption<T>[]
}[] {
  const runs: { group: string | undefined; options: SelectOption<T>[] }[] = []

  for (const option of options) {
    const last = runs.at(-1)
    if (last !== undefined && last.group === option.group) {
      last.options.push(option)
    } else {
      runs.push({ group: option.group, options: [option] })
    }
  }

  return runs
}
