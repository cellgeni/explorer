import { useId, useRef, useState, useSyncExternalStore } from 'react'
import {
  Button,
  Checkbox,
  CloseIcon,
  IconButton,
  InfoTip,
  NumberField,
  Select,
  Switch,
  type SelectOption,
} from '../../components/ui'
import { channelHistogramSummary } from '../../data/channelHistogramSummary'
import type { ChannelHistogram } from '../../data/morphologyContrast'
import type { NeighbourMeasure } from '../neighbourhood/neighbourSearch'
import type {
  CellQueryCategoryOperator,
  CellQueryCondition,
  CellQueryNumberOperator,
} from './cellQuery'
import {
  formatCellImageReadSize,
  type CellQueryConditionImage,
  type CellQueryImageProgress,
  type CellQueryMeasurementView,
} from './cellQueryImage'
import {
  CATEGORY_OPERATOR_LABELS,
  conditionRange,
  formatCellQueryNumber,
  imageColumnId,
  isNeighbourhoodColumnId,
  NUMBER_OPERATOR_LABELS,
  parseGeneColumnId,
  storedBoundsText,
  withNumberOperator,
  withNumberScale,
  type CellQueryColumn,
  type CellQueryImageColumnSpec,
} from './cellQueryModel'
import { CellQueryTable } from './CellQueryTable'
import { CELL_PICTURE_FIELDS } from './cellPictureModel'
import type {
  CellQueryClassOption,
  CellQueryConditionNeighbourhood,
  CellQueryConditionView,
  CellQueryModel,
} from './useCellQueryModel'

// The Cell Query window's body (plan 23-B to 23-E): the conditions, notes
// and actions, then the table of matching cells.
export function CellQueryPanel({ query }: { readonly query: CellQueryModel }) {
  return (
    <>
      <CellQueryConditions query={query} />
      <CellQueryActions query={query} />
      <CellQueryTable table={query.table} noun={query.elementNoun} />
    </>
  )
}

const PICTURE_OPTIONS: readonly SelectOption<string>[] = [
  { value: 'off', label: 'No pictures' },
  ...CELL_PICTURE_FIELDS.map((field) => ({
    value: field.toString(),
    label: `Pictures, ${field.toString()} µm`,
  })),
]

// More classes than this, and the list can be searched.
const CLASS_SEARCH_THRESHOLD = 12
// Classes listed at once; a search finds the others.
const CLASS_LIST_LIMIT = 200

// The image's note (plan 26-D1) stands in for its channels, and the genes'
// (plan 35-D1) for the genes while none is chosen.
const IMAGE_NOTE_OPTION = 'image-note'
const GENE_NOTE_OPTION = 'gene-note'
const NOTE_OPTIONS = new Set(['', IMAGE_NOTE_OPTION, GENE_NOTE_OPTION])

function columnSelectOptions(
  columns: readonly CellQueryColumn[],
  placeholder: string,
  imageNote: string | null,
  geneNote: string | null,
): readonly SelectOption<string>[] {
  return [
    { value: '', label: placeholder },
    ...columns.map((column) => ({
      value: column.id,
      label:
        column.classCount !== undefined
          ? `${column.label} (${column.classCount.toLocaleString()})`
          : column.disabled === 'Finding a threshold…'
            ? `${column.label} (finding a threshold…)`
            : column.label,
      group: column.group,
      disabled: column.disabled !== undefined,
    })),
    ...(geneNote === null
      ? []
      : [{ value: GENE_NOTE_OPTION, label: geneNote, group: 'Genes', disabled: true }]),
    ...(imageNote === null
      ? []
      : [{ value: IMAGE_NOTE_OPTION, label: imageNote, group: 'Image', disabled: true }]),
  ]
}

// The column picked, shown only by Add Column: moving through the list with
// the keyboard no longer adds a column at every step (WCAG 3.2.2, a11y-ui
// review ISS-180), as for Add condition (ISS-068).
function CellQueryAddColumn({ query }: { readonly query: CellQueryModel }) {
  const [picked, setPicked] = useState('')
  const pickedId = query.table.addColumnOptions.some(
    (column) => column.id === picked && column.disabled === undefined,
  )
    ? picked
    : ''
  const rowRef = useRef<HTMLDivElement>(null)

  return (
    <div ref={rowRef} className="cell-query-add-column">
      <Select
        title="Pick another column to show in the table"
        label="Add column"
        hideLabel
        className="cell-query-add-column-list"
        value={pickedId}
        // Not disabled once every column is shown, so the focus Add Column
        // gives back stays on it rather than falling to the page (a11y-ui
        // review ISS-183).
        options={columnSelectOptions(
          query.table.addColumnOptions,
          query.table.addColumnOptions.length === 0 ? 'All columns shown' : 'Add column…',
          query.imageNote,
          query.geneNote,
        )}
        onChange={(columnId) => {
          setPicked(NOTE_OPTIONS.has(columnId) ? '' : columnId)
        }}
      />
      <Button
        title="Show the column picked in the table"
        disabled={pickedId === ''}
        onClick={() => {
          query.table.onAddColumn(pickedId)
          setPicked('')
          // Back to the list, ready for the next column.
          rowRef.current?.querySelector('select')?.focus()
        }}
      >
        Add Column
      </Button>
    </div>
  )
}

function CellQueryConditions({ query }: { readonly query: CellQueryModel }) {
  // The column picked, added only by Add: moving through the list with the
  // keyboard, or typing a name into it, no longer adds a condition at every
  // step (WCAG 3.2.2, a11y-ui review ISS-068).
  const [picked, setPicked] = useState('')
  const pickedId = query.columnOptions.some(
    (column) => column.id === picked && column.disabled === undefined,
  )
    ? picked
    : ''
  const addRef = useRef<HTMLDivElement>(null)

  return (
    <div className="cell-query-conditions" role="group" aria-label="Conditions">
      {query.conditions.length === 0 ? (
        <p className="cell-query-empty">
          Add a condition to find {query.elementNoun} by their classes or values.
        </p>
      ) : (
        <ol className="cell-query-condition-list">
          {query.conditions.map((view) => (
            <li key={`${view.index}:${view.condition.columnId}`}>
              <ConditionEditor
                view={view}
                noun={query.elementNoun}
                progress={query.imageProgress}
                onChange={(condition) => {
                  query.onConditionChange(view.index, condition)
                }}
                onRemove={() => {
                  query.onRemoveCondition(view.index)
                }}
              />
            </li>
          ))}
        </ol>
      )}
      <div ref={addRef} className="cell-query-add-row">
        <Select
          title="Filter on a column: the cells' own values, a class set, a gene, a metadata track, the distance to a class or an image channel"
          label="Add condition"
          hideLabel
          className="cell-query-add"
          value={pickedId}
          options={columnSelectOptions(
            query.columnOptions,
            'Add condition…',
            query.imageNote,
            query.geneNote,
          )}
          disabled={query.columnOptions.length === 0}
          onChange={(columnId) => {
            setPicked(NOTE_OPTIONS.has(columnId) ? '' : columnId)
          }}
        />
        <Button
          title="Add a condition on the column picked"
          disabled={pickedId === ''}
          onClick={() => {
            query.onAddCondition(pickedId)
            setPicked('')
            // Add is off again; focus goes back to the list, ready for the
            // next condition.
            addRef.current?.querySelector('select')?.focus()
          }}
        >
          Add
        </Button>
      </div>
      {/* Every condition at once, with Undo (a11y-ui review ISS-161). */}
      {query.onClearConditions === null ? null : (
        <Button
          title="Remove every condition; Undo in the toast brings them back"
          variant="ghost"
          className="cell-query-clear"
          onClick={query.onClearConditions}
        >
          Clear conditions
        </Button>
      )}
    </div>
  )
}

function ConditionEditor({
  view,
  noun,
  progress,
  onChange,
  onRemove,
}: {
  readonly view: CellQueryConditionView
  readonly noun: string
  readonly progress: CellQueryImageProgress
  readonly onChange: (condition: CellQueryCondition) => void
  readonly onRemove: () => void
}) {
  const { condition, column } = view
  const label = column?.label ?? condition.columnId

  return (
    <div className="cell-query-condition">
      <div className="cell-query-condition-head">
        {isNeighbourhoodColumnId(condition.columnId) ? (
          <div className="ui-label-row">
            <span className="cell-query-condition-column" title={label}>
              {label}
            </span>
            <InfoTip title="Distance to a class">
              {distanceInfo(
                noun,
                column?.source.kind === 'neighbourhood'
                  ? column.source.measure
                  : 'centres',
              )}
            </InfoTip>
          </div>
        ) : (
          <span className="cell-query-condition-column" title={label}>
            {label}
          </span>
        )}
        {condition.kind === 'category' ? (
          <Select<CellQueryCategoryOperator>
            title={`Keep ${noun} in a chosen class, or in none of them`}
            label={`${label}: comparison`}
            hideLabel
            value={condition.operator}
            options={(['in', 'not-in'] as const).map((value) => ({
              value,
              label: CATEGORY_OPERATOR_LABELS[value],
            }))}
            onChange={(operator) => {
              onChange({ ...condition, operator })
            }}
          />
        ) : (
          <Select<CellQueryNumberOperator>
            title={`Compare each of the ${noun}' values with one bound or two`}
            label={`${label}: comparison`}
            hideLabel
            value={condition.operator}
            options={(['between', 'at-least', 'at-most'] as const).map((value) => ({
              value,
              label: NUMBER_OPERATOR_LABELS[value],
            }))}
            onChange={(operator) => {
              onChange(
                withNumberOperator(
                  condition,
                  operator,
                  conditionRange(condition, column?.range),
                ),
              )
            }}
          />
        )}
        <IconButton
          title={`Remove the condition on ${label}`}
          icon={<CloseIcon />}
          variant="ghost"
          onClick={onRemove}
        />
      </div>
      {view.image === null ? null : (
        <ImageSettings
          image={view.image}
          label={label}
          onChange={(spec) => {
            onChange({ ...condition, columnId: imageColumnId(spec) })
          }}
        />
      )}
      {view.image !== null ? (
        <MeasurementStatus measurement={view.image.measurement} progress={progress} />
      ) : view.pending !== null ? (
        <p className="cell-query-condition-note" role="status">
          {view.pending}
        </p>
      ) : view.status === 'loading' ? (
        <p className="cell-query-condition-note" role="status">
          Reading {label}…
        </p>
      ) : null}
      {view.message === null || view.image !== null ? null : (
        <p className="cell-query-error" role="alert">
          {view.message}
        </p>
      )}
      {view.neighbourhood !== null && view.status === 'ready' ? (
        <NeighbourhoodSettings
          neighbourhood={view.neighbourhood}
          label={label}
          noun={noun}
          classes={view.classes}
        />
      ) : null}
      {condition.kind === 'category' && view.status === 'ready' ? (
        <ClassPicker
          label={label}
          noun={noun}
          classes={view.classes}
          chosen={condition.classIds}
          onChange={(classIds) => {
            onChange({ ...condition, classIds })
          }}
        />
      ) : null}
      {condition.kind === 'number' ? (
        <NumberBounds
          label={label}
          condition={condition}
          column={column}
          onChange={onChange}
        />
      ) : null}
    </div>
  )
}

// What a distance condition measures, from cell-query-panel.md (a11y-ui
// review ISS-149).
function distanceInfo(noun: string, measure: NeighbourMeasure): string {
  const one = noun.replace(/s$/, '')
  const what =
    measure === 'edges'
      ? `from the edge of a disc of its area to the edge of the nearest other ${one}'s disc in the ticked classes, 0 where they overlap`
      : `from its centre to the centre of the nearest other ${one} in the ticked classes`
  return `Each ${one}'s distance ${what}. A ${one} in those classes measures to the next one, never to itself.`
}

const MEASURE_OPTIONS = [
  { value: 'centres', label: 'Centres' },
  { value: 'edges', label: 'Edges' },
] as const

// A distance condition's classes, where it is measured from, and colouring
// the cells by the distance (plan 33-D3, D4, D13).
function NeighbourhoodSettings({
  neighbourhood,
  label,
  noun,
  classes,
}: {
  readonly neighbourhood: CellQueryConditionNeighbourhood
  readonly label: string
  readonly noun: string
  readonly classes: readonly CellQueryClassOption[]
}) {
  const { setLabel } = neighbourhood
  return (
    <div
      className="cell-query-neighbourhood"
      role="group"
      aria-label={`${label} classes`}
    >
      <ClassPicker
        label={setLabel}
        noun={noun}
        classes={classes}
        chosen={neighbourhood.classIds}
        onChange={neighbourhood.onClassesChange}
      />
      {neighbourhood.edgesAvailable ? (
        <Select<NeighbourMeasure>
          title={`Measure from each ${noun.replace(/s$/, '')}'s centre, or from the edge of a disc of its area`}
          label="Measure from"
          value={neighbourhood.measure}
          options={MEASURE_OPTIONS}
          onChange={neighbourhood.onMeasureChange}
        />
      ) : null}
      <Button
        title={`Add each ${noun.replace(/s$/, '')}'s distance as a metadata track and colour the ${noun} by it`}
        disabled={neighbourhood.onColourCells === null}
        onClick={() => {
          neighbourhood.onColourCells?.()
        }}
      >
        {neighbourhood.colouring ? 'Colouring…' : 'Colour Cells'}
      </Button>
    </div>
  )
}

function ClassPicker({
  label,
  noun,
  classes,
  chosen,
  onChange,
}: {
  readonly label: string
  readonly noun: string
  readonly classes: readonly CellQueryClassOption[]
  readonly chosen: readonly string[]
  readonly onChange: (classIds: readonly string[]) => void
}) {
  const [search, setSearch] = useState('')
  const chosenSet = new Set(chosen)
  const term = search.trim().toLowerCase()
  const matching =
    term === ''
      ? classes
      : classes.filter((option) => option.label.toLowerCase().includes(term))
  const listed = matching.slice(0, CLASS_LIST_LIMIT)

  if (classes.length === 0) {
    return <p className="cell-query-condition-note">The set has no classes.</p>
  }

  return (
    <div className="cell-query-classes">
      {classes.length > CLASS_SEARCH_THRESHOLD ? (
        <input
          type="search"
          autoComplete="off"
          spellCheck={false}
          value={search}
          placeholder={`Search ${classes.length.toLocaleString()} classes`}
          aria-label={`Search ${label} classes`}
          title={`Show the ${label} classes whose name contains this text (Escape clears)`}
          onChange={(event) => {
            setSearch(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && search !== '') {
              event.stopPropagation()
              setSearch('')
            }
          }}
        />
      ) : null}
      <ul className="cell-query-class-list" aria-label={`${label} classes`}>
        {listed.map((option) => (
          <li key={option.id}>
            <Checkbox
              title={
                option.count === null
                  ? option.label
                  : `${option.label}: ${option.count.toLocaleString()} ${noun}`
              }
              label={
                <>
                  <span className="cell-query-class-label">{option.label}</span>
                  {option.count === null ? null : (
                    <small>{option.count.toLocaleString()}</small>
                  )}
                </>
              }
              checked={chosenSet.has(option.id)}
              onChange={(checked) => {
                onChange(
                  checked
                    ? [...chosen, option.id]
                    : chosen.filter((classId) => classId !== option.id),
                )
              }}
            />
          </li>
        ))}
      </ul>
      <small className="cell-query-condition-note" role="status">
        {matching.length > listed.length
          ? `${listed.length.toLocaleString()} of ${matching.length.toLocaleString()} classes shown; search for the others. `
          : term !== '' && matching.length === 0
            ? 'No classes match. '
            : ''}
        {`${chosen.length.toLocaleString()} of ${classes.length.toLocaleString()} chosen`}
      </small>
    </div>
  )
}

function NumberBounds({
  label,
  condition,
  column,
  onChange,
}: {
  readonly label: string
  readonly condition: Extract<CellQueryCondition, { kind: 'number' }>
  readonly column: CellQueryColumn | null
  readonly onChange: (condition: CellQueryCondition) => void
}) {
  const rangeId = useId()
  const noteId = useId()
  const storedId = useId()
  const crossedId = useId()
  // A gene's bounds can be in log1p of its stored values (plan 35).
  const gene = parseGeneColumnId(condition.columnId) !== null
  const range = conditionRange(condition, column?.range)
  const unit = column?.unit
  const note = column?.note
  const stored = storedBoundsText(condition)
  const describedBy = [
    ...(range === undefined ? [] : [rangeId]),
    ...(note === undefined ? [] : [noteId]),
    ...(stored === null ? [] : [storedId]),
  ].join(' ')
  // Accepted, so the bounds can be set in either order, but said once under
  // both fields, which it marks invalid (a11y-ui review ISS-069).
  const crossed = condition.operator === 'between' && condition.min > condition.max

  return (
    <div
      className="cell-query-bounds"
      role="group"
      aria-label={`${label} bounds`}
      aria-describedby={describedBy === '' ? undefined : describedBy}
    >
      {gene ? (
        <Select<'stored' | 'log1p'>
          title={`Compare the bounds with ${label}'s values as stored, or with log1p of them`}
          label="Values"
          className="cell-query-scale"
          value={condition.scale ?? 'stored'}
          options={[
            { value: 'stored', label: 'Stored' },
            { value: 'log1p', label: 'log1p' },
          ]}
          onChange={(scale) => {
            onChange(withNumberScale(condition, scale))
          }}
        />
      ) : null}
      {condition.operator === 'at-most' ? null : (
        <NumberField
          title={`The lowest ${label} kept`}
          label="From"
          value={condition.min}
          unit={unit}
          invalid={crossed}
          describedBy={crossed ? crossedId : undefined}
          onChange={(min) => {
            onChange({ ...condition, min })
          }}
        />
      )}
      {condition.operator === 'at-least' ? null : (
        <NumberField
          title={`The highest ${label} kept`}
          label="To"
          value={condition.max}
          unit={unit}
          invalid={crossed}
          describedBy={crossed ? crossedId : undefined}
          onChange={(max) => {
            onChange({ ...condition, max })
          }}
        />
      )}
      {range === undefined ? null : (
        <small id={rangeId} className="cell-query-condition-note">
          {`Range ${formatCellQueryNumber(range.min)} to ${formatCellQueryNumber(range.max)}`}
        </small>
      )}
      {note === undefined ? null : (
        <small id={noteId} className="cell-query-condition-note">
          {note}
        </small>
      )}
      {stored === null ? null : (
        <small id={storedId} className="cell-query-condition-note">
          {stored}
        </small>
      )}
      <small id={crossedId} className="ui-field-message is-error" aria-live="polite">
        {crossed ? 'From is above To, so nothing can match' : ''}
      </small>
    </div>
  )
}

// An image condition's level, threshold and radius (plan 26-D4 to D6).
// Each is part of the column, so changing one measures again.
function ImageSettings({
  image,
  label,
  onChange,
}: {
  readonly image: CellQueryConditionImage
  readonly label: string
  readonly onChange: (spec: CellQueryImageColumnSpec) => void
}) {
  const { spec, channelName } = image

  return (
    <div className="cell-query-image" role="group" aria-label={`${label} measurement`}>
      <Select
        title={`The image resolution ${channelName} is measured at: finer reads more and takes longer`}
        label="Resolution"
        className="cell-query-image-level"
        value={spec.level.toString()}
        options={image.levels.map((level) => ({
          value: level.level.toString(),
          label: level.label,
        }))}
        onChange={(value) => {
          onChange({ ...spec, level: Number(value) })
        }}
      />
      {spec.stat === 'above' ? (
        <NumberField
          title={`Pixels at or above this ${channelName} value count as above; changing it measures again`}
          label="Threshold"
          value={spec.threshold ?? Number.NaN}
          onChange={(threshold) => {
            onChange({ ...spec, threshold })
          }}
        />
      ) : null}
      {spec.radius === undefined ? null : (
        <NumberField
          title="Each cell is a disc this wide around its centre, as the cells have no area; changing it measures again"
          label="Radius"
          value={spec.radius}
          min={0.1}
          unit="µm"
          onChange={(radius) => {
            onChange({ ...spec, radius })
          }}
        />
      )}
      {spec.stat === 'above' && image.histogram !== null ? (
        <ThresholdHistogram
          histogram={image.histogram}
          threshold={spec.threshold}
          label={channelName}
        />
      ) : null}
    </div>
  )
}

// Auto-contrast's histogram of the channel with the threshold over it.
function ThresholdHistogram({
  histogram,
  threshold,
  label,
}: {
  readonly histogram: ChannelHistogram
  readonly threshold: number | undefined
  readonly label: string
}) {
  // As the histogram's bars span it: a float window can be narrower than 1.
  const range = histogram.max > histogram.min ? histogram.max - histogram.min : 1
  const at =
    threshold === undefined
      ? null
      : Math.max(0, Math.min(1, (threshold - histogram.min) / range))

  return (
    <div
      className="channel-histogram cell-query-threshold-histogram"
      role="img"
      aria-label={`${label} histogram, ${channelHistogramSummary(histogram, formatCellQueryNumber)}${threshold === undefined ? '' : `; threshold ${formatCellQueryNumber(threshold)}`}`}
      title={`${label} histogram from ${formatCellQueryNumber(histogram.min)} to ${formatCellQueryNumber(histogram.max)}${threshold === undefined ? '' : `; the line is the threshold, ${formatCellQueryNumber(threshold)}`}`}
    >
      {histogram.bins.map((count, index) => (
        <span
          className="channel-histogram-bar"
          key={index}
          style={{ transform: `scaleY(${Math.max(0.04, count / histogram.maxCount)})` }}
        />
      ))}
      {at === null ? null : (
        <span className="cell-query-threshold-line" style={{ left: `${at * 100}%` }} />
      )}
    </div>
  )
}

// A measurement's progress, question or failure (plan 26-D3, D7).
function MeasurementStatus({
  measurement,
  progress,
}: {
  readonly measurement: CellQueryMeasurementView
  readonly progress: CellQueryImageProgress
}) {
  const fraction = useSyncExternalStore(
    progress.subscribeProgress,
    () => progress.progress(measurement.key),
    () => progress.progress(measurement.key),
  )
  const name = measurement.channelName
  const canMeasure = measurement.key !== ''

  switch (measurement.status) {
    case 'ready':
      return null
    case 'measuring':
      return (
        <div className="cell-query-measurement">
          <p className="cell-query-condition-note" role="status">
            {fraction === null
              ? `Measuring ${name}…`
              : `Measuring ${name}… ${Math.floor(fraction * 100).toString()}%`}
          </p>
          <Button
            title={`Stop measuring ${name} under every cell`}
            onClick={measurement.onCancel}
          >
            Cancel
          </Button>
        </div>
      )
    case 'paused':
      return (
        <p className="cell-query-condition-note" role="status">
          {`${name} is measured when Play stops.`}
        </p>
      )
    case 'asking':
      return (
        <div className="cell-query-measurement">
          <p className="cell-query-condition-note" role="status">
            {`Measuring ${name} reads ${formatCellImageReadSize(measurement.size ?? { bytes: 0, exact: true })}.`}
          </p>
          <Button
            title={`Read ${name} under every cell at this resolution`}
            onClick={measurement.onMeasure}
          >
            Measure
          </Button>
        </div>
      )
    case 'cancelled':
      return (
        <div className="cell-query-measurement">
          <p className="cell-query-condition-note" role="status">
            {`Measuring ${name} was cancelled.`}
          </p>
          <Button
            title={`Measure ${name} under every cell again`}
            onClick={measurement.onMeasure}
          >
            Measure
          </Button>
        </div>
      )
    case 'refused':
    case 'error':
      return (
        <div className="cell-query-measurement">
          <p className="cell-query-error" role="alert">
            {measurement.message}
          </p>
          {measurement.status === 'error' && canMeasure ? (
            <Button
              title={`Measure ${name} under every cell again`}
              onClick={measurement.onMeasure}
            >
              Measure
            </Button>
          ) : null}
        </div>
      )
  }
}

function CellQueryActions({ query }: { readonly query: CellQueryModel }) {
  const nameId = useId()

  return (
    <div className="cell-query-footer">
      {query.tableMeasurements.map((measurement) => (
        <div key={measurement.label} className="cell-query-table-measurement">
          <span className="cell-query-condition-note">{measurement.label}</span>
          <MeasurementStatus measurement={measurement} progress={query.imageProgress} />
        </div>
      ))}
      {query.notes.length === 0 ? null : (
        <ul className="plots-notes">
          {query.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {query.errors.map((error) => (
        <p key={error} className="cell-query-error" role="alert">
          {error}
        </p>
      ))}
      {query.geneRead === null ? null : (
        <div className="cell-query-measurement">
          <p className="cell-query-condition-note" role="status">
            {query.geneRead.message}
          </p>
          <Button
            variant="primary"
            title={query.geneRead.title}
            onClick={query.geneRead.onRead}
          >
            Read
          </Button>
        </div>
      )}
      <div className="cell-query-actions">
        <Switch
          title={`Ring the matching ${query.elementNoun} on the map while this window is open`}
          label="Show on map"
          checked={query.showOnMap}
          onChange={query.onShowOnMapChange}
        />
        <div className="cell-query-name">
          <label htmlFor={nameId} className="visually-hidden">
            Class name
          </label>
          <input
            id={nameId}
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={query.saveName}
            placeholder={query.saveNamePlaceholder}
            title="The name of the class Save As Class adds"
            onChange={(event) => {
              query.onSaveNameChange(event.currentTarget.value)
            }}
          />
        </div>
        <Button
          title={`Add the matching ${query.elementNoun} as a class and colour them on the canvas`}
          disabled={!query.canSave}
          onClick={query.onSaveClass}
        >
          Save As Class
        </Button>
        <Button
          title={`Download the table's columns for every matching ${query.elementNoun.replace(/s$/, '')} as CSV`}
          disabled={!query.canExport}
          onClick={query.onExportCsv}
        >
          {query.exporting ? 'Exporting…' : 'Export CSV'}
        </Button>
        <CellQueryAddColumn query={query} />
        <Select
          title={`Start each row with a picture of the ${query.elementNoun.replace(/s$/, '')} from the image, this wide`}
          label="Picture"
          hideLabel
          className="cell-query-picture-field"
          value={query.table.pictureField?.toString() ?? 'off'}
          options={PICTURE_OPTIONS}
          onChange={(value) => {
            query.table.onPictureFieldChange(value === 'off' ? null : Number(value))
          }}
        />
      </div>
    </div>
  )
}
