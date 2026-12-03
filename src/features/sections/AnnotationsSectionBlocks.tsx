import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react'
import { EyeIcon, EyeOffIcon, IconButton, Select } from '../../components/ui'
import {
  focusedIndexAmong,
  nthOrLast,
  useKeepFocus,
} from '../../components/ui/useKeepFocus'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import {
  ALL_ANNOTATION_GROUP_ID,
  NO_ANNOTATION_GROUP_ID,
} from '../../data/datasetAnnotations'
import { annotationPaletteColor } from '../../rendering/annotationPalette'
import { SHOW_ONLY_HINT, showOnlyClick } from '../../utils/altClick'
import {
  annotationSizePlots,
  isIdLikeAnnotationGroup,
  metadataTrackRange,
  type AnnotationSizePlot,
  type PlacedCellIds,
} from '../annotations/annotationModel'
import {
  classificationName,
  type GeoJsonCoordinateUnit,
  type GeometricAnnotationFeature,
} from '../annotations/geometricAnnotationModel'
import type {
  AnnotationSetsModel,
  GeometricShapesModel,
  MetadataTracksModel,
} from './annotationsSectionModel'
import { CollectionLink } from '../start/CollectionLink'
import type { Annotation } from '../../data/annotation'

// Sets with more classes than this get a search box.
const ANNOTATION_SET_SEARCH_MIN_ROWS = 8
const SHAPE_COORDINATE_OPTIONS: readonly {
  readonly value: GeoJsonCoordinateUnit
  readonly label: string
}[] = [
  { value: 'pixel', label: 'Image pixels' },
  { value: 'micrometer', label: 'Micrometres' },
]

// The annotation set choice, Load, Clear and Export, and label import from
// a file or URL.
export function AnnotationSetControls({ sets }: { readonly sets: AnnotationSetsModel }) {
  const groupInputId = useId()
  const importInputId = useId()
  const importUrlInputId = useId()
  const groupSelectRef = useRef<HTMLSelectElement>(null)
  // Load and Clear turn themselves off; focus goes to the set choice.
  const keepFocus = useKeepFocus(() => groupSelectRef.current)

  if (!sets.available) {
    return null
  }

  const { isImportingUrl, loadEnabled, state } = sets
  const loadDisabled =
    !loadEnabled ||
    state.status === 'loading' ||
    sets.selectedGroupId === NO_ANNOTATION_GROUP_ID
  const trimmedImportUrl = sets.importUrl.trim()

  function handleUrlSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (!loadEnabled || trimmedImportUrl.length === 0) {
      return
    }

    void sets.onImportUrl(trimmedImportUrl)
  }

  return (
    <>
      <label htmlFor={groupInputId}>Annotation set</label>
      <select
        ref={groupSelectRef}
        id={groupInputId}
        value={sets.selectedGroupId}
        disabled={!loadEnabled}
        title="Annotation set"
        onChange={(event) => {
          sets.onGroupChange(event.currentTarget.value)
        }}
      >
        <option value={NO_ANNOTATION_GROUP_ID}>None</option>
        <option value={ALL_ANNOTATION_GROUP_ID}>All</option>
        {sets.groupOptions
          .filter((group) => !isIdLikeAnnotationGroup(group))
          .map((group) => (
            <option key={group.id} value={group.id}>
              {group.label}
            </option>
          ))}
        {sets.groupOptions.some(isIdLikeAnnotationGroup) ? (
          <optgroup label="More columns">
            {sets.groupOptions.filter(isIdLikeAnnotationGroup).map((group) => (
              <option key={group.id} value={group.id}>
                {group.label}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      {sets.sectionSplit === null ? null : (
        <CollectionLink
          className="secondary-action"
          url={sets.sectionSplit.collectionUrl}
          onOpen={sets.onOpenSections}
          title={`Open each ${sets.sectionSplit.column} of this table as a dataset of its own, in a collection: side by side, or stacked in 3D`}
        >
          Open {sets.sectionSplit.sectionCount.toLocaleString()} Sections
        </CollectionLink>
      )}
      <button
        type="button"
        className="secondary-action"
        disabled={loadDisabled}
        title="Load annotations"
        onClick={() => {
          keepFocus()
          sets.onLoad()
        }}
      >
        {state.status === 'loading' ? 'Loading…' : 'Load Annotations'}
      </button>
      <button
        type="button"
        className="secondary-action"
        disabled={!sets.canClear}
        title="Clear annotations"
        onClick={() => {
          keepFocus()
          sets.onClear()
        }}
      >
        Clear Annotations
      </button>
      <button
        type="button"
        className="secondary-action"
        disabled={state.status !== 'ready' || state.annotations.length === 0}
        title="Export annotations"
        onClick={sets.onExport}
      >
        Export Annotations
      </button>
      <span className="file-action">
        <label
          className="secondary-file-action"
          htmlFor={importInputId}
          title="Import annotation file"
        >
          Import File
        </label>
        <input
          id={importInputId}
          className="visually-hidden-file"
          type="file"
          accept=".csv,.tsv,.txt,.json,application/json,text/csv,text/tab-separated-values"
          disabled={!loadEnabled}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0] ?? null
            sets.onImportFile(file)
            event.currentTarget.value = ''
          }}
        />
      </span>
      <form
        className="annotation-url-import"
        aria-label="Import annotation URL"
        onSubmit={handleUrlSubmit}
      >
        <label htmlFor={importUrlInputId}>Annotation URL</label>
        <div className="annotation-url-row">
          <input
            id={importUrlInputId}
            type="url"
            name="annotation-url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.org/labels.csv…"
            title="Annotation URL"
            value={sets.importUrl}
            disabled={!loadEnabled || isImportingUrl}
            onChange={(event) => {
              sets.onImportUrlChange(event.currentTarget.value)
            }}
          />
          <button
            type="submit"
            className="secondary-action"
            disabled={!loadEnabled || isImportingUrl || trimmedImportUrl.length === 0}
            title="Import annotation URL"
          >
            {isImportingUrl ? 'Importing…' : 'Import URL'}
          </button>
        </div>
      </form>
      {sets.importError === null ? null : (
        <p className="annotation-import-error" role="alert">
          {sets.importError}
        </p>
      )}
      {sets.importNotice === null ? null : (
        <p className="annotation-import-notice" role="status">
          {sets.importNotice}
        </p>
      )}
    </>
  )
}

// The loaded labels, one list per annotation set.
export function AnnotationLabelLists({ sets }: { readonly sets: AnnotationSetsModel }) {
  // A class's Remove hands focus to the next class's, or the Clusters
  // heading once none is left.
  const keepFocus = useKeepFocus(
    (index) =>
      nthOrLast(document.querySelectorAll<HTMLElement>(CLASS_REMOVE), index) ??
      clustersHeading(),
  )

  if (sets.state.status !== 'ready' || sets.state.annotations.length === 0) {
    return null
  }

  return (
    <AnnotationSetLists
      annotations={sets.state.annotations}
      annotationColors={sets.colors}
      hiddenAnnotationIds={sets.hiddenIds}
      hiddenAnnotationSetIds={sets.hiddenSetIds}
      placedCellIds={sets.placedCellIds}
      elementNoun={sets.elementNoun}
      onAnnotationColorChange={sets.onColorChange}
      onAnnotationSetVisibilityChange={sets.onSetVisibilityChange}
      onAnnotationVisibilityChange={sets.onVisibilityChange}
      onAnnotationsVisibilityChange={sets.onManyVisibilityChange}
      onRemoveAnnotation={(annotationId) => {
        keepFocus(focusedIndexAmong(document.querySelectorAll(CLASS_REMOVE)))
        sets.onRemove(annotationId)
      }}
    />
  )
}

const CLASS_REMOVE = '.annotation-sets .annotation-remove'
const TRACK_REMOVE = '.metadata-track-list .annotation-remove'

function clustersHeading(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-layer-anchor="clusters"]')
}

export function MetadataTracksPanel({
  metadataTracks: { elementNoun, onRemove, tracks },
}: {
  readonly metadataTracks: MetadataTracksModel
}) {
  // A track's Remove hands focus to the next track's, or the Clusters
  // heading once none is left.
  const keepFocus = useKeepFocus(
    (index) =>
      nthOrLast(document.querySelectorAll<HTMLElement>(TRACK_REMOVE), index) ??
      clustersHeading(),
  )

  if (tracks.length === 0) {
    return null
  }

  return (
    <section className="annotation-size-panel" aria-labelledby="metadata-track-heading">
      <div className="annotation-size-heading">
        <h5 id="metadata-track-heading">Metadata tracks</h5>
        <small>{tracks.length.toLocaleString()} loaded</small>
      </div>
      <MetadataTrackList
        tracks={tracks}
        elementNoun={elementNoun}
        onRemoveCellMetadataTrack={(trackId) => {
          keepFocus(focusedIndexAmong(document.querySelectorAll(TRACK_REMOVE)))
          onRemove(trackId)
        }}
      />
    </section>
  )
}

export function GeometricShapesPanel({
  shapes: model,
}: {
  readonly shapes: GeometricShapesModel
}) {
  const importInputId = useId()
  const [chosenUnit, setChosenUnit] = useState<GeoJsonCoordinateUnit | null>(null)
  const { shapes } = model
  // Without an image, coordinates are micrometres.
  const unit = model.pixelCoordinatesAvailable
    ? (chosenUnit ?? model.defaultCoordinateUnit)
    : 'micrometer'

  return (
    <section
      className="annotation-size-panel"
      aria-labelledby="geometric-annotation-heading"
    >
      <div className="annotation-size-heading">
        <h4 id="geometric-annotation-heading">GeoJSON shapes</h4>
        <small>{shapes.length.toLocaleString()} loaded</small>
      </div>
      <div className="roi-action-row">
        <span className="file-action">
          <label
            className="secondary-file-action"
            htmlFor={importInputId}
            title="Import GeoJSON"
          >
            Import GeoJSON
          </label>
          <input
            id={importInputId}
            className="visually-hidden-file"
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            disabled={!model.enabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0] ?? null
              model.onImportFile(file, unit)
              event.currentTarget.value = ''
            }}
          />
        </span>
        <button
          type="button"
          className="secondary-action"
          disabled={shapes.length === 0 && model.exportedSelectionCount === 0}
          title={
            model.exportedSelectionCount > 0
              ? 'Export saved selections and shapes as GeoJSON'
              : 'Export GeoJSON'
          }
          onClick={() => {
            model.onExport(unit)
          }}
        >
          Export GeoJSON
        </button>
        <button
          type="button"
          className="secondary-action"
          disabled={shapes.length === 0}
          title="Clear GeoJSON"
          onClick={model.onClear}
        >
          Clear GeoJSON
        </button>
      </div>
      {model.pixelCoordinatesAvailable ? (
        <Select<GeoJsonCoordinateUnit>
          className="ui-field--inline"
          label="Shape coordinates"
          title="Units of exported shapes, and of imported ones whose file does not say; QuPath uses image pixels"
          value={unit}
          options={SHAPE_COORDINATE_OPTIONS}
          onChange={setChosenUnit}
        />
      ) : null}
      {model.importMessage === null ? null : model.importMessage.tone === 'error' ? (
        <p className="annotation-import-error" role="alert">
          {model.importMessage.text}
        </p>
      ) : (
        <p className="annotation-import-notice" role="status">
          {model.importMessage.text}
        </p>
      )}
      {model.linkNotice === null ? null : (
        <p className="annotation-import-notice" role="status">
          {model.linkNotice}
        </p>
      )}
      {shapes.length > 0 ? (
        <GeometricAnnotationList
          annotations={shapes}
          onColorChange={model.onColorChange}
          onVisibilityChange={model.onVisibilityChange}
          onRemove={model.onRemove}
        />
      ) : null}
    </section>
  )
}

function GeometricAnnotationList({
  annotations,
  onColorChange,
  onVisibilityChange,
  onRemove,
}: {
  readonly annotations: readonly GeometricAnnotationFeature[]
  readonly onColorChange: (annotationId: string, color: string) => void
  readonly onVisibilityChange: (annotationId: string, visible: boolean) => void
  readonly onRemove: (annotationId: string) => void
}) {
  return (
    <ul className="annotation-list" aria-label="Loaded GeoJSON shapes">
      {annotations.map((annotation) => (
        <li key={annotation.id} className={annotation.visible ? undefined : 'is-hidden'}>
          <label
            className="annotation-color-picker"
            style={{ '--annotation-color': annotation.color } as CSSProperties}
          >
            <input
              className="annotation-color-input"
              type="color"
              aria-label={`${annotation.label} color`}
              value={annotation.color}
              title={`${annotation.label} color`}
              onChange={(event) => {
                onColorChange(annotation.id, event.currentTarget.value)
              }}
            />
            <span className="annotation-color-swatch" aria-hidden="true" />
          </label>
          <label className="annotation-visibility-toggle">
            <input
              type="checkbox"
              checked={annotation.visible}
              aria-label={`${annotation.label} visible`}
              title={`${annotation.label} visible`}
              onChange={(event) => {
                onVisibilityChange(annotation.id, event.currentTarget.checked)
              }}
            />
          </label>
          <span>{annotation.label}</span>
          <small>{geometryTypeLabel(annotation)}</small>
          <button
            type="button"
            className="annotation-remove"
            aria-label={`Remove ${annotation.label}`}
            title={`Remove ${annotation.label}`}
            onClick={() => {
              onRemove(annotation.id)
            }}
          >
            x
          </button>
        </li>
      ))}
    </ul>
  )
}

// The shape's class, when it has one, and its geometry.
function geometryTypeLabel(annotation: GeometricAnnotationFeature): string {
  const geometry =
    annotation.geometry.type === 'Polygon'
      ? 'Polygon'
      : `${annotation.geometry.coordinates.length.toLocaleString()} polygons`

  return annotation.classification === undefined
    ? geometry
    : `${classificationName(annotation.classification)} · ${geometry}`
}

// One list per annotation set (15.1-I): each label's swatch, visibility, name
// without the set prefix, a bar of its size, its count and share of the set.
// Every label is listed; the layer panel scrolls.
function AnnotationSetLists({
  annotations,
  annotationColors,
  hiddenAnnotationIds,
  hiddenAnnotationSetIds,
  placedCellIds,
  elementNoun,
  onAnnotationColorChange,
  onAnnotationSetVisibilityChange,
  onAnnotationVisibilityChange,
  onAnnotationsVisibilityChange,
  onRemoveAnnotation,
}: {
  readonly annotations: readonly Annotation[]
  readonly annotationColors: Readonly<Record<string, string>>
  readonly hiddenAnnotationIds: readonly string[]
  readonly hiddenAnnotationSetIds: readonly string[]
  readonly placedCellIds: PlacedCellIds | null
  readonly elementNoun: string
  readonly onAnnotationColorChange: (annotationId: string, color: string) => void
  readonly onAnnotationSetVisibilityChange: (setId: string, visible: boolean) => void
  readonly onAnnotationVisibilityChange: (
    annotationId: string,
    visible: boolean,
    only?: boolean,
  ) => void
  readonly onAnnotationsVisibilityChange: (
    annotationIds: readonly string[],
    visible: boolean,
  ) => void
  readonly onRemoveAnnotation: (annotationId: string) => void
}) {
  const plots = useMemo(
    () => annotationSizePlots(annotations, placedCellIds),
    [annotations, placedCellIds],
  )
  const annotationById = useMemo(() => {
    const byId = new Map<string, { readonly label: string; readonly index: number }>()
    annotations.forEach((annotation, index) => {
      byId.set(annotation.id, { label: annotation.label, index })
    })
    return byId
  }, [annotations])
  const hiddenAnnotationIdSet = useMemo(
    () => new Set(hiddenAnnotationIds),
    [hiddenAnnotationIds],
  )
  const hiddenAnnotationSetIdSet = useMemo(
    () => new Set(hiddenAnnotationSetIds),
    [hiddenAnnotationSetIds],
  )

  return (
    <div className="annotation-sets" role="group" aria-label="Loaded annotations">
      {plots.map((plot) => (
        <AnnotationSetList
          key={plot.id}
          plot={plot}
          annotationById={annotationById}
          annotationColors={annotationColors}
          hiddenAnnotationIdSet={hiddenAnnotationIdSet}
          visible={!hiddenAnnotationSetIdSet.has(plot.id)}
          elementNoun={elementNoun}
          onAnnotationColorChange={onAnnotationColorChange}
          onAnnotationSetVisibilityChange={onAnnotationSetVisibilityChange}
          onAnnotationVisibilityChange={onAnnotationVisibilityChange}
          onAnnotationsVisibilityChange={onAnnotationsVisibilityChange}
          onRemoveAnnotation={onRemoveAnnotation}
        />
      ))}
    </div>
  )
}

function AnnotationSetList({
  plot,
  annotationById,
  annotationColors,
  hiddenAnnotationIdSet,
  visible,
  elementNoun,
  onAnnotationColorChange,
  onAnnotationSetVisibilityChange,
  onAnnotationVisibilityChange,
  onAnnotationsVisibilityChange,
  onRemoveAnnotation,
}: {
  readonly plot: AnnotationSizePlot
  readonly annotationById: ReadonlyMap<
    string,
    { readonly label: string; readonly index: number }
  >
  readonly annotationColors: Readonly<Record<string, string>>
  readonly hiddenAnnotationIdSet: ReadonlySet<string>
  readonly visible: boolean
  readonly elementNoun: string
  readonly onAnnotationColorChange: (annotationId: string, color: string) => void
  readonly onAnnotationSetVisibilityChange: (setId: string, visible: boolean) => void
  readonly onAnnotationVisibilityChange: (
    annotationId: string,
    visible: boolean,
    only?: boolean,
  ) => void
  readonly onAnnotationsVisibilityChange: (
    annotationIds: readonly string[],
    visible: boolean,
  ) => void
  readonly onRemoveAnnotation: (annotationId: string) => void
}) {
  const [search, setSearch] = useState('')
  const searchable = plot.rows.length > ANNOTATION_SET_SEARCH_MIN_ROWS
  const query = searchable ? search.trim().toLowerCase() : ''
  // Rows with their place in the set, which picks the default colour.
  const matchingRows = plot.rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => query === '' || row.label.toLowerCase().includes(query))
  // With a search, the all-classes checkbox acts on the matching classes.
  const rowIds = matchingRows.map(({ row }) => row.id)
  const rowsNoun =
    query === ''
      ? `all ${rowIds.length.toLocaleString()} classes`
      : `the ${rowIds.length.toLocaleString()} matching classes`
  const hiddenRowCount = rowIds.filter((id) => hiddenAnnotationIdSet.has(id)).length
  const allRowsShown = rowIds.length > 0 && hiddenRowCount === 0
  const someRowsShown = hiddenRowCount < rowIds.length
  const allRowsRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (allRowsRef.current !== null) {
      allRowsRef.current.indeterminate = someRowsShown && !allRowsShown
    }
  }, [allRowsShown, someRowsShown])

  return (
    <section
      className={visible ? 'annotation-set' : 'annotation-set is-hidden'}
      aria-label={`${plot.label} labels`}
    >
      <div className="annotation-set-heading">
        <IconButton
          title={
            visible
              ? `Hide ${plot.label}: draw the ${elementNoun} without its colours, keeping the classes checked below`
              : `Show ${plot.label}: colour the ${elementNoun} by its classes again`
          }
          aria-label={`${plot.label} visible`}
          aria-pressed={visible}
          icon={visible ? <EyeIcon /> : <EyeOffIcon />}
          className="annotation-set-visibility"
          onClick={() => {
            onAnnotationSetVisibilityChange(plot.id, !visible)
          }}
        />
        <input
          ref={allRowsRef}
          type="checkbox"
          className="annotation-set-all"
          checked={allRowsShown}
          disabled={rowIds.length === 0}
          aria-label={`All ${plot.label} classes`}
          title={
            allRowsShown
              ? `Uncheck ${rowsNoun}`
              : `Check ${rowsNoun} (${hiddenRowCount.toLocaleString()} unchecked)`
          }
          onChange={() => {
            onAnnotationsVisibilityChange(rowIds, !allRowsShown)
          }}
        />
        <h5>{plot.label}</h5>
        <small>{countOf(plot.cellCount, elementNoun)}</small>
      </div>
      {searchable ? (
        <div className="annotation-set-search">
          <input
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={search}
            placeholder={`Search ${plot.rows.length.toLocaleString()} classes`}
            aria-label={`Search ${plot.label} classes`}
            title={`Show the ${plot.label} classes whose name contains this text; the checkbox above then checks or unchecks only those (Escape clears)`}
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
          {query === '' ? null : (
            <small role="status">
              {matchingRows.length === 0
                ? 'No classes match'
                : `${matchingRows.length.toLocaleString()} of ${plot.rows.length.toLocaleString()}`}
            </small>
          )}
        </div>
      ) : null}
      <ol className="annotation-set-rows">
        {matchingRows.map(({ row, index: rowIndex }) => {
          const annotation = annotationById.get(row.id)
          const fullLabel = annotation?.label ?? row.label
          const color =
            annotationColors[row.id] ??
            annotationPaletteColor(annotation?.index ?? rowIndex)
          const rowVisible = !hiddenAnnotationIdSet.has(row.id)
          const width =
            plot.maxCellCount === 0 ? 0 : (row.cellCount / plot.maxCellCount) * 100

          return (
            <li
              key={row.id}
              className={
                rowVisible ? 'annotation-set-row' : 'annotation-set-row is-hidden'
              }
              style={
                {
                  '--annotation-color': color,
                  '--annotation-size-width': `${width}%`,
                } as CSSProperties
              }
            >
              <label className="annotation-color-picker">
                <input
                  className="annotation-color-input"
                  type="color"
                  aria-label={`${fullLabel} color`}
                  value={color}
                  title={`${fullLabel} color`}
                  onChange={(event) => {
                    onAnnotationColorChange(row.id, event.currentTarget.value)
                  }}
                />
                <span className="annotation-color-swatch" aria-hidden="true" />
              </label>
              <label className="annotation-visibility-toggle">
                <input
                  type="checkbox"
                  checked={rowVisible}
                  aria-label={`${fullLabel} visible`}
                  title={`${fullLabel} visible (${SHOW_ONLY_HINT})`}
                  onChange={(event) => {
                    if (showOnlyClick(event.nativeEvent)) {
                      onAnnotationVisibilityChange(row.id, true, true)
                    } else {
                      onAnnotationVisibilityChange(row.id, event.currentTarget.checked)
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    onAnnotationVisibilityChange(row.id, true, true)
                  }}
                />
              </label>
              <span className="annotation-set-label" title={fullLabel}>
                {row.label}
              </span>
              <span className="annotation-size-track" aria-hidden="true">
                <span className="annotation-size-bar" />
              </span>
              <strong>{row.cellCount.toLocaleString()}</strong>
              <small>{formatAnnotationFraction(row.fraction)}</small>
              <button
                type="button"
                className="annotation-remove"
                aria-label={`Remove ${fullLabel}`}
                title={`Remove ${fullLabel}`}
                onClick={() => {
                  onRemoveAnnotation(row.id)
                }}
              >
                ×
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// Every track is listed; the layer panel scrolls.
function MetadataTrackList({
  tracks,
  elementNoun,
  onRemoveCellMetadataTrack,
}: {
  readonly tracks: readonly ContinuousCellMetadataTrack[]
  readonly elementNoun: string
  readonly onRemoveCellMetadataTrack: (trackId: string) => void
}) {
  return (
    <ul className="metadata-track-list" aria-label="Loaded metadata tracks">
      {tracks.map((track) => (
        <li key={track.id}>
          <span>{track.label}</span>
          <small>
            {countOf(track.cellCount, elementNoun)} | {metadataTrackRange(track)}
          </small>
          <button
            type="button"
            className="annotation-remove"
            aria-label={`Remove ${track.label}`}
            title={`Remove ${track.label}`}
            onClick={() => {
              onRemoveCellMetadataTrack(track.id)
            }}
          >
            x
          </button>
        </li>
      ))}
    </ul>
  )
}

// `noun` is plural: cells, spots or bins.
function countOf(count: number, noun: string): string {
  return `${count.toLocaleString()} ${count === 1 ? noun.replace(/s$/, '') : noun}`
}

function formatAnnotationFraction(fraction: number): string {
  return `${(fraction * 100).toFixed(fraction >= 0.1 ? 0 : 1)}%`
}
