import { ALL_ANNOTATION_GROUP_ID } from '../../data/datasetAnnotations'
import {
  annotationPaletteColor,
  normalizeAnnotationColor,
  unusedAnnotationPaletteColors,
} from '../../rendering/annotationPalette'
import { formatCsv } from '../../utils/csv'
import { slug } from '../../utils/slug'
import type { Annotation, AnnotationGroupOption } from '../../data/annotation'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'

export type AnnotationState<ErrorType = unknown> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly url: string }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly annotations: readonly Annotation[]
      // The dataset's own annotation set that was loaded, which share links
      // carry as groups= (15.1-L). Imported annotations add to it.
      readonly groupId?: string
    }
  | { readonly status: 'error'; readonly url: string; readonly error: ErrorType }

export type AnnotationGroupState<ErrorType = unknown> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly url: string }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly groups: readonly AnnotationGroupOption[]
    }
  | { readonly status: 'error'; readonly url: string; readonly error: ErrorType }

export const IDLE_ANNOTATION_STATE: AnnotationState<never> = { status: 'idle' }
export const IDLE_ANNOTATION_GROUP_STATE: AnnotationGroupState<never> = {
  status: 'idle',
}

export function annotationLoadStarted(url: string): AnnotationState<never> {
  return { status: 'loading', url }
}

export function annotationLoadReady(
  url: string,
  annotations: readonly Annotation[],
  groupId?: string,
): AnnotationState<never> {
  return groupId === undefined
    ? { status: 'ready', url, annotations }
    : { status: 'ready', url, annotations, groupId }
}

export function annotationLoadFailed<ErrorType>(
  url: string,
  error: ErrorType,
): AnnotationState<ErrorType> {
  return { status: 'error', url, error }
}

export function annotationGroupLoadStarted(url: string): AnnotationGroupState<never> {
  return { status: 'loading', url }
}

export function annotationGroupLoadReady(
  url: string,
  groups: readonly AnnotationGroupOption[],
): AnnotationGroupState<never> {
  return { status: 'ready', url, groups }
}

export function annotationGroupLoadFailed<ErrorType>(
  url: string,
  error: ErrorType,
): AnnotationGroupState<ErrorType> {
  return { status: 'error', url, error }
}

export interface AnnotationSizeRow {
  readonly id: string
  readonly label: string
  readonly cellCount: number
  readonly fraction: number
}

export interface AnnotationSizePlot {
  readonly id: string
  readonly label: string
  readonly totalCellAssignments: number
  // Cells in any class of the set, each once: classes can overlap (Cell
  // Query's Queries, Save Selection classes, JSON imports).
  readonly cellCount: number
  readonly maxCellCount: number
  readonly rows: readonly AnnotationSizeRow[]
}

export function annotationStatusCopy<ErrorType>(
  annotationState: AnnotationState<ErrorType>,
): string {
  if (annotationState.status === 'loading') {
    return 'Loading'
  }

  if (annotationState.status === 'ready') {
    const noun = annotationState.annotations.length === 1 ? 'label' : 'labels'
    return `${annotationState.annotations.length.toLocaleString()} ${noun}`
  }

  if (annotationState.status === 'error') {
    return 'Unavailable'
  }

  return 'Idle'
}

export function annotationLabelsForCell<ErrorType>(
  annotationState: AnnotationState<ErrorType>,
  cellId: string,
): readonly string[] {
  if (annotationState.status !== 'ready') {
    return []
  }

  const labels: string[] = []

  for (const annotation of annotationState.annotations) {
    if (annotation.cellIds.some((candidateCellId) => candidateCellId === cellId)) {
      labels.push(annotation.label)
    }
  }

  return labels
}

export function annotationsToCsv(annotations: readonly Annotation[]): string {
  const rows = [
    ['annotation_id', 'label', 'cell_id'],
    ...annotations.flatMap((annotation) =>
      annotation.cellIds.map((cellId) => [annotation.id, annotation.label, cellId]),
    ),
  ]

  return formatCsv(rows)
}

export function filterAnnotationsByVisibleSets(
  annotations: readonly Annotation[],
  hiddenSetIds: ReadonlySet<string>,
): readonly Annotation[] {
  if (hiddenSetIds.size === 0) {
    return annotations
  }

  return annotations.filter(
    (annotation) => !hiddenSetIds.has(annotationSetIdForAnnotation(annotation)),
  )
}

export function filterAnnotationsByVisibleClasses(
  annotations: readonly Annotation[],
  hiddenAnnotationIds: ReadonlySet<string>,
): readonly Annotation[] {
  if (hiddenAnnotationIds.size === 0) {
    return annotations
  }

  return annotations.filter((annotation) => !hiddenAnnotationIds.has(annotation.id))
}

export function annotationSetIdForAnnotation(annotation: Annotation): string {
  return annotationSizeGrouping(annotation).id
}

// A link's hidden classes, written the short way per set: a set with more
// classes hidden than shown lists the shown ones (`shownClasses=`) instead,
// so "only this class" in a 150-class set is one ID, not 149. Hidden IDs that
// are not loaded, such as a link's own before its set loads, are kept.
export function compactHiddenAnnotationIds(
  annotations: readonly Annotation[],
  hiddenIds: readonly string[],
): { readonly hidden: readonly string[]; readonly shown: readonly string[] } {
  if (hiddenIds.length === 0) {
    return { hidden: hiddenIds, shown: [] }
  }

  const hiddenSet = new Set(hiddenIds)
  const classesBySet = new Map<string, Annotation[]>()

  for (const annotation of annotations) {
    const setId = annotationSetIdForAnnotation(annotation)
    const classes = classesBySet.get(setId)

    if (classes === undefined) {
      classesBySet.set(setId, [annotation])
    } else {
      classes.push(annotation)
    }
  }

  const listedByShown = new Set<string>()
  const shown: string[] = []

  for (const classes of classesBySet.values()) {
    const shownClasses = classes.filter((annotation) => !hiddenSet.has(annotation.id))

    if (
      shownClasses.length > 0 &&
      shownClasses.length < classes.length - shownClasses.length
    ) {
      shown.push(...shownClasses.map((annotation) => annotation.id))
      for (const annotation of classes) {
        listedByShown.add(annotation.id)
      }
    }
  }

  return {
    hidden: hiddenIds.filter((id) => !listedByShown.has(id)),
    shown,
  }
}

// The loaded classes a link hides: those `hiddenIds` names, and every other
// class of a set `shownIds` lists classes of.
export function annotationIdsHiddenByLink(
  annotations: readonly Annotation[],
  hiddenIds: readonly string[],
  shownIds: readonly string[],
): readonly string[] {
  if (hiddenIds.length === 0 && shownIds.length === 0) {
    return []
  }

  const hiddenSet = new Set(hiddenIds)
  const shownSet = new Set(shownIds)
  const shownSetIds = new Set(
    annotations
      .filter((annotation) => shownSet.has(annotation.id))
      .map(annotationSetIdForAnnotation),
  )

  return annotations
    .filter(
      (annotation) =>
        hiddenSet.has(annotation.id) ||
        (!shownSet.has(annotation.id) &&
          shownSetIds.has(annotationSetIdForAnnotation(annotation))),
    )
    .map((annotation) => annotation.id)
}

// The set a class belongs to, as the Clusters lists show it: its id and
// name, and the class's name within it.
export function annotationSetGrouping(annotation: Pick<Annotation, 'id' | 'label'>): {
  readonly id: string
  readonly label: string
  readonly rowLabel: string
} {
  return annotationSizeGrouping(annotation)
}

// Cells that are on the map. Visium hides spots off the tissue, which then
// should not count towards a label's size.
export interface PlacedCellIds {
  has(cellId: string): boolean
}

export function placedAnnotationCellCount(
  annotation: Annotation,
  placedCellIds: PlacedCellIds | null,
): number {
  return placedCellIds === null
    ? annotation.cellIds.length
    : annotation.cellIds.reduce(
        (count, cellId) => (placedCellIds.has(cellId) ? count + 1 : count),
        0,
      )
}

export function annotationSizePlots(
  annotations: readonly Annotation[],
  placedCellIds: PlacedCellIds | null = null,
): readonly AnnotationSizePlot[] {
  const groups = new Map<
    string,
    {
      readonly label: string
      rows: AnnotationSizeRow[]
      totalCellAssignments: number
      maxCellCount: number
      // The set's placed cells, each once; built for a set whose classes can
      // overlap, once it has a second class.
      cells: Set<string> | null
      firstCellIds: readonly string[]
    }
  >()

  for (const annotation of annotations) {
    const grouping = annotationSizeGrouping(annotation)
    const current = groups.get(grouping.id) ?? {
      label: grouping.label,
      rows: [],
      totalCellAssignments: 0,
      maxCellCount: 0,
      cells: null,
      firstCellIds: annotation.cellIds,
    }
    const cellCount = placedAnnotationCellCount(annotation, placedCellIds)

    if (current.rows.length > 0 && canOverlap(grouping.id)) {
      current.cells ??= placedCellSet(current.firstCellIds, placedCellIds)
      for (const cellId of annotation.cellIds) {
        if (placedCellIds === null || placedCellIds.has(cellId)) current.cells.add(cellId)
      }
    }

    current.rows.push({
      id: annotation.id,
      label: grouping.rowLabel,
      cellCount,
      fraction: 0,
    })
    current.totalCellAssignments += cellCount
    current.maxCellCount = Math.max(current.maxCellCount, cellCount)
    groups.set(grouping.id, current)
  }

  return [...groups.entries()].map(([id, group]) => {
    const cellCount = group.cells?.size ?? group.totalCellAssignments

    return {
      id,
      label: group.label,
      totalCellAssignments: group.totalCellAssignments,
      cellCount,
      maxCellCount: group.maxCellCount,
      rows: group.rows
        .map((row) => ({
          ...row,
          // Of the set's cells, so a class holding every cell is 100% even
          // where classes overlap.
          fraction: cellCount === 0 ? 0 : row.cellCount / cellCount,
        }))
        .sort((left, right) => {
          const countDelta = right.cellCount - left.cellCount
          return countDelta === 0 ? left.label.localeCompare(right.label) : countDelta
        }),
    }
  })
}

// A dataset's sets come from one value per cell (a column, a clustering), so
// their classes do not overlap; counting their cells once each would cost a
// set of every cell (about 0.3 s for 1.4 million). Sets made in the viewer
// or imported can overlap.
function canOverlap(setId: string): boolean {
  return !setId.startsWith('analysis:')
}

function placedCellSet(
  cellIds: readonly string[],
  placedCellIds: PlacedCellIds | null,
): Set<string> {
  return new Set(
    placedCellIds === null
      ? cellIds
      : cellIds.filter((cellId) => placedCellIds.has(cellId)),
  )
}

export function hasReadyAnnotationsAfterRemove(
  annotationState: AnnotationState,
  annotationId: string,
): boolean {
  return (
    annotationState.status === 'ready' &&
    annotationState.annotations.some((annotation) => annotation.id !== annotationId)
  )
}

export function mergeImportedAnnotations(
  currentAnnotations: readonly Annotation[],
  importedAnnotations: readonly Annotation[],
  importedPrefix: string,
): readonly Annotation[] {
  return [
    ...currentAnnotations.filter(
      (annotation) => !annotation.id.startsWith(importedPrefix),
    ),
    ...importedAnnotations,
  ]
}

// New annotations take the colour their dataset stores, else the first
// palette colour no other class has; colours already set, including the
// user's, are kept.
// A class keeps a colour it has (picked, or from a link), else takes the
// one its dataset stores. Else a dataset's class takes the palette colour of
// its place in its set, as the file lists the classes, so a class has one
// colour in every section, panel and entry point that lists its set alike
// (a11y-ui review ISS-133); two sets shown at once can then share colours.
// A class made in the viewer or imported takes the first colour no other
// class has.
export function colorsForAnnotations(
  annotations: readonly Pick<Annotation, 'id' | 'label' | 'color'>[],
  currentColors: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const nextColors: Record<string, string> = { ...currentColors }
  const storedColor = (annotation: Pick<Annotation, 'color'>) =>
    annotation.color === undefined ? null : normalizeAnnotationColor(annotation.color)
  const nextPaletteColor = unusedAnnotationPaletteColors(
    [
      ...Object.values(currentColors),
      ...annotations.flatMap((annotation) => storedColor(annotation) ?? []),
    ],
    Object.keys(currentColors).length,
  )
  // Each dataset set's classes counted in order, coloured or not.
  const positions = new Map<string, number>()

  for (const annotation of annotations) {
    const dataset = isDatasetAnnotation(annotation)
    let position = 0
    if (dataset) {
      const setId = annotationSizeGrouping(annotation).id
      position = positions.get(setId) ?? 0
      positions.set(setId, position + 1)
    }
    if (nextColors[annotation.id] !== undefined) {
      continue
    }

    nextColors[annotation.id] =
      storedColor(annotation) ??
      (dataset ? annotationPaletteColor(position) : nextPaletteColor())
  }

  return nextColors
}

// Classes made in the viewer (Save Selection, Save As Class) or imported from a
// file or URL are not the dataset's, so a link cannot bring them back.
function isDatasetAnnotation(annotation: Pick<Annotation, 'id'>): boolean {
  return !/^(roi|query|custom):/.test(annotation.id)
}

// The colours a link carries: those of the dataset's loaded classes that
// differ from the ones they open with (`colorsForAnnotations` from none), so
// a link of an untouched set carries none.
export function changedAnnotationColors(
  annotations: readonly Annotation[],
  colors: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  const datasetClasses = annotations.filter(isDatasetAnnotation)
  const opening = colorsForAnnotations(datasetClasses, {})
  const changed: Record<string, string> = {}

  for (const { id } of datasetClasses) {
    const color = normalizeAnnotationColor(colors[id] ?? '')

    if (color !== null && color !== opening[id]) {
      changed[id] = color
    }
  }

  return Object.keys(changed).length === 0 ? undefined : changed
}

// The colours of newly loaded classes when a link carries some. A class the
// link names has its colour; the others open as they would without the link,
// so a colour the link gives one class does not move another class off the
// palette colour it would have.
export function colorsForLinkedAnnotations(
  annotations: readonly Annotation[],
  currentColors: Readonly<Record<string, string>>,
  linkColors: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  if (linkColors === undefined) {
    return colorsForAnnotations(annotations, currentColors)
  }

  const ownColors: Record<string, string> = {}

  for (const [id, color] of Object.entries(currentColors)) {
    if (linkColors[id] === undefined) {
      ownColors[id] = color
    }
  }

  return { ...colorsForAnnotations(annotations, ownColors), ...linkColors }
}

// One new class's colour (Save Selection, Save As Class).
export function nextAnnotationColor(colors: Readonly<Record<string, string>>): string {
  return unusedAnnotationPaletteColors(
    Object.values(colors),
    Object.keys(colors).length,
  )()
}

export function removeAnnotationColor(
  colors: Readonly<Record<string, string>>,
  annotationId: string,
): Readonly<Record<string, string>> {
  const remainingColors: Record<string, string> = {}

  for (const [candidateId, color] of Object.entries(colors)) {
    if (candidateId !== annotationId) {
      remainingColors[candidateId] = color
    }
  }

  return remainingColors
}

export function removeAnnotationColorsByPrefix(
  colors: Readonly<Record<string, string>>,
  prefix: string,
): Readonly<Record<string, string>> {
  const remainingColors: Record<string, string> = {}

  for (const [annotationId, color] of Object.entries(colors)) {
    if (!annotationId.startsWith(prefix)) {
      remainingColors[annotationId] = color
    }
  }

  return remainingColors
}

export function removeHiddenAnnotationIdsByPrefix(
  annotationIds: readonly string[],
  prefix: string,
): readonly string[] {
  return annotationIds.filter((annotationId) => !annotationId.startsWith(prefix))
}

export function customAnnotationFilePrefix(fileName: string): string {
  return `custom:${slug(fileName)}:`
}

// The name an imported file's class and track IDs are made from. Names that
// slug alike, such as `My Labels.csv` and `my_labels.csv` or names in another
// script, would share a prefix, and an import replaces the labels under its
// prefix; a later name is numbered instead (`my_labels.csv 2`). A name
// imported before keeps its prefix, so importing it again replaces its
// labels. `imported` maps each prefix's slug to the file name that has it.
export function importedFileIdName(
  fileName: string,
  imported: ReadonlyMap<string, string>,
): string {
  for (let number = 1; ; number += 1) {
    const idName = number === 1 ? fileName : `${fileName} ${number.toString()}`
    const owner = imported.get(slug(idName))

    if (owner === undefined || owner === fileName) return idName
  }
}

function annotationSizeGrouping(annotation: Pick<Annotation, 'id' | 'label'>): {
  readonly id: string
  readonly label: string
  readonly rowLabel: string
} {
  if (annotation.id.startsWith('analysis:')) {
    const match = /^([^:]+):\s*(.+)$/.exec(annotation.label)

    if (match !== null) {
      const label = match[1]?.trim() ?? ''
      const rowLabel = match[2]?.trim() ?? ''

      if (label !== '' && rowLabel !== '') {
        return {
          id: `analysis:${slug(label)}`,
          label,
          rowLabel,
        }
      }
    }
  }

  if (annotation.id.startsWith('custom:')) {
    const idMatch = /^custom:([^:]+):([^:]+):/.exec(annotation.id)
    const labelMatch = /^([^:]+):\s*(.+)$/.exec(annotation.label)

    if (idMatch !== null && labelMatch !== null) {
      const fileSlug = idMatch[1]?.trim() ?? ''
      const setSlug = idMatch[2]?.trim() ?? ''
      const label = labelMatch[1]?.trim() ?? ''
      const rowLabel = labelMatch[2]?.trim() ?? ''

      if (fileSlug !== '' && setSlug !== '' && label !== '' && rowLabel !== '') {
        return {
          id: `custom:${fileSlug}:${setSlug}`,
          label,
          rowLabel,
        }
      }
    }
  }

  // Cell Query's saved classes (plan 23-D7) are a set of their own.
  if (annotation.id.startsWith('query:')) {
    return { id: QUERY_ANNOTATION_SET_ID, label: 'Queries', rowLabel: annotation.label }
  }

  return {
    id: 'loaded-annotations',
    label: 'Loaded annotations',
    rowLabel: annotation.label,
  }
}

export const QUERY_ANNOTATION_SET_ID = 'queries'

export { isIdLikeAnnotationGroup } from '../../data/annotation'

// The set chosen when a dataset's sets are listed: Xenium's graphclust, or
// the first set. "All" stacked every clustering and was a poor default.
export function defaultAnnotationGroupId(
  groups: readonly AnnotationGroupOption[],
): string | undefined {
  return (groups.find((group) => group.label === 'graphclust') ?? groups[0])?.id
}

// The first set a link's groups= names that the dataset lists (15.1-L).
export function linkAnnotationGroupId(
  groupIds: readonly string[],
  groups: readonly AnnotationGroupOption[],
): string | undefined {
  return groupIds.find(
    (id) => id === ALL_ANNOTATION_GROUP_ID || groups.some((group) => group.id === id),
  )
}

// The first set named by its ID or, ignoring case, its label: a dataset
// manifest's `annotationSet` may name either.
export function annotationGroupIdNamed(
  names: readonly string[],
  groups: readonly AnnotationGroupOption[],
): string | undefined {
  for (const name of names) {
    const wanted = name.trim().toLowerCase()
    const group =
      groups.find((candidate) => candidate.id === name) ??
      groups.find((candidate) => candidate.label.trim().toLowerCase() === wanted)
    if (group !== undefined) return group.id
  }

  return undefined
}

// A metadata track's range, as "503-12,346": three significant digits below
// 1,000, whole numbers above, grouped, and never in exponent notation (which
// toPrecision(3) gave from 1,000 up: "1.23e+4").
export function metadataTrackRange(
  track: Pick<ContinuousCellMetadataTrack, 'min' | 'max'>,
): string {
  return `${metadataValueText(track.min)}-${metadataValueText(track.max)}`
}

export function metadataValueText(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString()

  return value.toLocaleString(
    undefined,
    Math.abs(value) >= 1000
      ? { maximumFractionDigits: 0 }
      : { maximumSignificantDigits: 3 },
  )
}
