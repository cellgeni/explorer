import type { DatasetCollection } from '../../datasets/datasetCollection'
import { collectionEntryLabel } from '../collection/collectionModel'
import type {
  CollectionPlotsDatasetState,
  CollectionPlotsSnapshot,
} from './collectionPlots'
import {
  formatReadSize,
  PLOT_READ_MAX_BYTES,
  plotGenesPhrase,
  type PlotCollectionDataset,
  type PlotGroup,
} from './plotsPanelModel'

// What the Plots panel says while it plots the datasets of a collection
// (Group by › Datasets): how far the reads are, the datasets waiting for
// Read, and those left out and why.

// The collection's datasets as Group by › Datasets lists them, in its order,
// each named as the bar names it.
export function collectionPlotDatasets(
  collection: DatasetCollection,
): readonly PlotCollectionDataset[] {
  return collection.datasets.map((entry) => ({
    url: entry.url,
    label: collectionEntryLabel(entry),
  }))
}

export interface CollectionPlotsView {
  // The datasets read, in the collection's order: the plot's groups.
  readonly groups: readonly PlotGroup[]
  readonly reading: boolean
  // Datasets read or done with, of those asked for.
  readonly settled: number
  readonly total: number
  // The reads waiting for Read, together.
  readonly confirm: { readonly datasets: number; readonly bytes: number } | null
  readonly cancelled: boolean
  readonly canRetry: boolean
  // What a read waiting for Read fetches, and what is left out.
  readonly notes: readonly string[]
}

export function collectionPlotsView(
  snapshot: CollectionPlotsSnapshot,
  // The datasets asked for, as Group by › Datasets lists them.
  datasets: readonly PlotGroup[],
  genes: readonly string[],
): CollectionPlotsView {
  const byUrl = new Map(datasets.map((group) => [group.id, group]))
  const labelOf = (url: string) => byUrl.get(url)?.label ?? url
  const states = datasets.map(
    (group): readonly [PlotGroup, CollectionPlotsDatasetState] => [
      group,
      snapshot.datasets.get(group.id) ?? { status: 'waiting' },
    ],
  )
  const withStatus = <Status extends CollectionPlotsDatasetState['status']>(
    status: Status,
  ) =>
    states.flatMap(([group, state]) =>
      state.status === status
        ? [
            {
              label: group.label,
              state: state as Extract<typeof state, { status: Status }>,
            },
          ]
        : [],
    )

  const waitingRead = withStatus('confirm')
  const tooLarge = withStatus('too-large')
  const unavailable = withStatus('unavailable')
  const failed = withStatus('error')
  const cancelled = withStatus('cancelled')
  const reading = states.some(
    ([, state]) => state.status === 'reading' || state.status === 'waiting',
  )
  const confirmBytes = waitingRead.reduce((total, { state }) => total + state.bytes, 0)
  const notes: string[] = []

  if (waitingRead.length > 0) {
    const details = new Set(waitingRead.map(({ state }) => state.detail))
    const detail = details.size === 1 ? ([...details][0] ?? null) : null
    const matrices = waitingRead.length === 1 ? 'its matrix' : 'their matrices'
    notes.push(
      `Waiting for Read: ${labelList(waitingRead.map(({ label }) => label))}. Reading ${plotGenesPhrase(genes)} there reads about ${formatReadSize(confirmBytes)} of ${matrices}, uncompressed.${detail === null ? '' : ` ${detail}`}`,
    )
  }
  if (tooLarge.length > 0) {
    notes.push(
      `Not read: ${labelList(
        tooLarge.map(({ label, state }) => `${label} (${formatReadSize(state.bytes)})`),
      )}. Each is over the ${formatReadSize(PLOT_READ_MAX_BYTES)} the panel reads from a dataset.`,
    )
  }
  for (const [reason, labels] of grouped(
    unavailable.map(({ label, state }) => [state.reason, label] as const),
  )) {
    notes.push(`Not plotted: ${labelList(labels)}. ${reason}`)
  }
  for (const [message, labels] of grouped(
    failed.map(({ label, state }) => [state.message, label] as const),
  )) {
    notes.push(`Could not be read: ${labelList(labels)}. ${message}`)
  }
  if (cancelled.length > 0) {
    notes.push(
      `Reading cancelled: ${labelList(cancelled.map(({ label }) => label))} not read.`,
    )
  }
  for (const [error, labels] of grouped(
    [...snapshot.geneErrors].flatMap(([url, errors]) =>
      [...errors.values()].map((error) => [error, labelOf(url)] as const),
    ),
  )) {
    notes.push(`${labelList(labels)}: ${error}`)
  }

  return {
    groups: snapshot.plotted.flatMap((url) => {
      const group = byUrl.get(url)
      return group === undefined ? [] : [group]
    }),
    reading,
    settled: states.filter(
      ([, state]) => state.status !== 'reading' && state.status !== 'waiting',
    ).length,
    total: states.length,
    confirm:
      waitingRead.length === 0
        ? null
        : { datasets: waitingRead.length, bytes: confirmBytes },
    cancelled: cancelled.length > 0,
    canRetry: failed.length > 0 || cancelled.length > 0 || snapshot.geneErrors.size > 0,
    notes,
  }
}

// "Reading 3 of 12 datasets", "Waiting for Read", "2 genes across 12 datasets".
export function collectionPlotsStatus(
  view: CollectionPlotsView,
  geneCount: number,
): string {
  if (view.reading) {
    return `Reading ${view.settled.toLocaleString()} of ${datasetCount(view.total)}`
  }
  if (view.confirm !== null && view.groups.length === 0) return 'Waiting for Read'
  if (geneCount === 0 || view.groups.length === 0) return 'Nothing to plot'

  return `${geneCount.toLocaleString()} ${geneCount === 1 ? 'gene' : 'genes'} across ${datasetCount(view.groups.length)}`
}

// In place of the plot while no dataset is read.
export function collectionPlotsMessage(view: CollectionPlotsView): string {
  if (view.reading) return 'Reading the selected genes in each dataset…'
  if (view.confirm !== null) return 'Read to plot the datasets waiting for it.'
  if (view.cancelled) return 'Reading cancelled.'
  return 'No dataset could be read.'
}

export function collectionReadTitle(
  confirm: NonNullable<CollectionPlotsView['confirm']>,
  genes: readonly string[],
): string {
  return `Read ${plotGenesPhrase(genes)} in ${datasetCount(confirm.datasets)}: about ${formatReadSize(confirm.bytes)} of ${confirm.datasets === 1 ? 'its matrix' : 'their matrices'}, uncompressed`
}

// The stem of an exported plot's file name: the collection's name, else its
// file's, or its folder's for a file named collection.json.
export function collectionFileStem(url: string, name: string | undefined): string {
  if (name !== undefined && name.trim() !== '') return name

  let segments: string[]
  try {
    segments = new URL(url).pathname.split('/').filter(Boolean)
  } catch {
    segments = url.split('/').filter(Boolean)
  }
  const file = segments.at(-1) ?? 'collection'
  const stem = file.replace(/\.json$/i, '')
  const named = stem.toLowerCase() === 'collection' ? (segments.at(-2) ?? stem) : stem

  try {
    return decodeURIComponent(named)
  } catch {
    return named
  }
}

function datasetCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'dataset' : 'datasets'}`
}

// "A", "A and B", "A, B and C", or the first four "and 5 more".
const LABEL_LIST_MAX = 4

export function labelList(labels: readonly string[]): string {
  if (labels.length > LABEL_LIST_MAX + 1) {
    return `${labels.slice(0, LABEL_LIST_MAX).join(', ')} and ${(labels.length - LABEL_LIST_MAX).toLocaleString()} more`
  }
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1) ?? ''}`
}

// Labels by the reason they share, in first-seen order.
function grouped(
  pairs: readonly (readonly [string, string])[],
): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>()
  for (const [key, label] of pairs) {
    const labels = groups.get(key) ?? []
    labels.push(label)
    groups.set(key, labels)
  }
  return groups
}
