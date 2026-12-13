import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import type { ShareableState } from '../../data/shareableState'
import type {
  DatasetCollection,
  DatasetCollectionDefaults,
  DatasetCollectionEntry,
} from '../../datasets/datasetCollection'
import type { ObservationColorMode } from '../../rendering/cellStyling'
import { datasetDisplayName } from '../app-shell/documentTitle'
import { manifestDefaultsToShareableState } from '../dataset/datasetManifestModel'
import type { PreviewContrast } from './collectionPreviewImage'

// The open dataset collection (collection=). One dataset of it is shown at a
// time, through the usual dataset load.
export type CollectionState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly url: string }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly collection: DatasetCollection
    }
  | { readonly status: 'error'; readonly url: string; readonly message: string }

export const IDLE_COLLECTION_STATE: CollectionState = { status: 'idle' }

// How the bar shows the datasets: previews in a row under the view, previews
// in a grid over it (Expand), or names only (Previews off).
export type CollectionView = 'row' | 'grid' | 'names'

const COLLECTION_VIEWS: readonly CollectionView[] = ['row', 'grid', 'names']

export const DEFAULT_COLLECTION_VIEW: CollectionView = 'row'

// The link's collectionView=; the row when it has none.
export function collectionViewFromLink(state: ShareableState): CollectionView {
  return (
    COLLECTION_VIEWS.find((view) => view === state.collectionView) ??
    DEFAULT_COLLECTION_VIEW
  )
}

// Left out for the row, the default.
export function collectionViewForLink(view: CollectionView): string | undefined {
  return view === DEFAULT_COLLECTION_VIEW ? undefined : view
}

// The order of the datasets within each group: as the collection lists them,
// or, where the previews are coloured by genes, by the mean expression of
// those genes in each section, highest first.
export type CollectionOrder = 'collection' | 'expression'

const COLLECTION_ORDERS: readonly CollectionOrder[] = ['collection', 'expression']

// The link's collectionOrder=; the collection's own order when it has none.
export function collectionOrderFromLink(state: ShareableState): CollectionOrder {
  return (
    COLLECTION_ORDERS.find((order) => order === state.collectionOrder) ?? 'collection'
  )
}

// Left out for the collection's order, the default.
export function collectionOrderForLink(order: CollectionOrder): string | undefined {
  return order === 'collection' ? undefined : order
}

// The link's collectionContrast=: whether the previews of images take the
// main view's windows; each image's own when it has none.
export function collectionContrastFromLink(state: ShareableState): PreviewContrast {
  return state.collectionContrast === 'main' ? 'main' : 'own'
}

// Left out for each image's own windows, the default.
export function collectionContrastForLink(contrast: PreviewContrast): string | undefined {
  return contrast === 'own' ? undefined : contrast
}

// The entries with a mean first, the highest first, then those without one in
// the order given: a section not read yet, one with no preview or genes to
// read, or one whose read gives no mean (PreviewScores.meanExpression). Equal
// means keep the order given, so a section never moves for no difference.
export function orderedByMeanExpression<T>(
  entries: readonly T[],
  meanOf: (entry: T) => number | undefined,
): readonly T[] {
  const means = new Map(entries.map((entry) => [entry, meanOf(entry)]))

  return [...entries].sort((first, second) => {
    const firstMean = means.get(first)
    const secondMean = means.get(second)
    if (firstMean === undefined || secondMean === undefined) {
      return Number(firstMean === undefined) - Number(secondMean === undefined)
    }
    return secondMean - firstMean
  })
}

// The width of each preview in the grid, in CSS px, which its Size slider
// sets. A preview never grows wider than the grid.
export const DEFAULT_COLLECTION_PREVIEW_SIZE = 150
export const MIN_COLLECTION_PREVIEW_SIZE = 100
export const MAX_COLLECTION_PREVIEW_SIZE = 600
export const COLLECTION_PREVIEW_SIZE_STEP = 10

// The link's collectionPreviewSize=, within the slider's range; the default
// when it has none.
export function collectionPreviewSizeFromLink(state: ShareableState): number {
  const size = state.collectionPreviewSize
  if (size === undefined) return DEFAULT_COLLECTION_PREVIEW_SIZE

  return Math.min(
    MAX_COLLECTION_PREVIEW_SIZE,
    Math.max(MIN_COLLECTION_PREVIEW_SIZE, size),
  )
}

// Left out at the default.
export function collectionPreviewSizeForLink(size: number): number | undefined {
  return size === DEFAULT_COLLECTION_PREVIEW_SIZE ? undefined : size
}

// Whether the bar reads every preview, those in view first, or only those in
// view (Read every preview). Kept in this browser rather than the link, since
// it suits the connection, not the collection. Storage can be missing or
// refuse, which only means the choice is not remembered.
export const COLLECTION_PREVIEW_READING_KEY = 'explorer.collection.previewReading'

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

// Every preview unless the viewer chose those in view only.
export function readAllCollectionPreviews(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(COLLECTION_PREVIEW_READING_KEY) !== 'in-view'
  } catch {
    return true
  }
}

export function writeReadAllCollectionPreviews(
  readAll: boolean,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(COLLECTION_PREVIEW_READING_KEY, readAll ? 'all' : 'in-view')
  } catch {
    // The choice lasts as long as the page.
  }
}

// Forgets the choice, for Clear Saved Data.
export function clearReadAllCollectionPreviews(
  storage: Pick<Storage, 'removeItem'> | null = defaultStorage(),
): void {
  try {
    storage?.removeItem(COLLECTION_PREVIEW_READING_KEY)
  } catch {
    // Nothing to clear.
  }
}

// How a collection dataset opens: the state its load restores, like a shared
// link's. Version 2, so the colour mode is taken as written.
export interface CollectionDatasetOpening {
  readonly linkState: ShareableState
  // Class colours from the dataset before, so each class keeps its colour.
  // A link carries only those changed from the ones classes open with.
  readonly annotationColors?: Readonly<Record<string, string>>
  // The collection's `defaults.annotationSet`, by the set's ID or name, loaded
  // once the first dataset lists its sets. A link's groups= is an ID, so the
  // set is not in `linkState`.
  readonly annotationSet?: string
  // Defaults the collection sets to values the controls do not have.
  readonly ignored: readonly string[]
}

export function collectionEntryLabel(entry: DatasetCollectionEntry): string {
  return entry.name ?? datasetDisplayName(entry.url, undefined) ?? entry.path
}

// The first dataset opened from a collection starts from its defaults.
export function collectionFirstOpening(
  defaults: DatasetCollectionDefaults | undefined,
): CollectionDatasetOpening {
  const { state, ignored } = manifestDefaultsToShareableState(defaults)
  const { annotationGroupIds, ...linkState } = state
  const annotationSet = annotationGroupIds?.[0]

  return {
    linkState: { ...linkState, linkVersion: 2 },
    ...(annotationSet === undefined ? {} : { annotationSet }),
    ignored,
  }
}

// The datasets of a collection share their genes and annotations, so every
// colour mode means the same in each. Switching to another dataset keeps the
// selected genes and the AnnData expression matrix they are read from, the
// loaded annotation set with its hidden classes and colours and whether the
// set is hidden, the metadata column, and how cells are coloured. The gene
// colour scale stays anyway.
export function collectionSwitchOpening(current: {
  readonly selectedGenes: readonly string[]
  // The matrix the genes are read from, by path; /X by default.
  readonly expressionMatrix?: string
  readonly observationColorMode: ObservationColorMode
  readonly geneExpressionScoreMode: string
  // The loaded annotation set, if any.
  readonly annotationGroupId: string | null
  readonly hiddenAnnotationIds: readonly string[]
  readonly hiddenAnnotationSetIds: readonly string[]
  readonly annotationColors: Readonly<Record<string, string>>
  readonly cellMetadataTrackId: string | null
}): CollectionDatasetOpening {
  return {
    linkState: {
      linkVersion: 2,
      selectedGenes: current.selectedGenes,
      ...(current.expressionMatrix === undefined ||
      current.expressionMatrix === DEFAULT_EXPRESSION_MATRIX
        ? {}
        : { expressionMatrix: current.expressionMatrix }),
      observationColorMode: current.observationColorMode,
      geneExpressionScoreMode: current.geneExpressionScoreMode,
      ...(current.annotationGroupId === null
        ? {}
        : {
            annotationGroupIds: [current.annotationGroupId],
            hiddenAnnotationIds: current.hiddenAnnotationIds,
            hiddenAnnotationSetIds: current.hiddenAnnotationSetIds,
          }),
      ...(current.cellMetadataTrackId === null
        ? {}
        : { cellMetadataTrackId: current.cellMetadataTrackId }),
    },
    annotationColors: current.annotationColors,
    ignored: [],
  }
}
