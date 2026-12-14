import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { DatasetCollection } from '../../datasets/datasetCollection'
import type { GeneExpressionScoreMode } from '../../rendering/deckLayerTypes'
import type { CollectionPreviewLoaders } from './collectionPreviewData'
import {
  OWN_IMAGE_CHANNELS,
  type PreviewImageChannelsRequest,
} from './collectionPreviewImage'
import {
  CollectionPreviewStore,
  type OpenTrackValues,
  type PreviewImageReader,
} from './collectionPreviewStore'

interface PreviewStoreRequestOptions {
  readonly loaders: CollectionPreviewLoaders
  readonly genes: readonly string[]
  // The AnnData matrix the genes are read from, by path; /X without one.
  readonly matrix?: string | undefined
  readonly scoreMode: GeneExpressionScoreMode
  // The annotation set the cells are coloured by, in place of the genes.
  readonly annotationGroupId: string | null
  // The metadata track the cells are coloured by, in place of the genes.
  readonly metadataTrackId: string | null
  // The open dataset's values of that track, as the main view has them.
  readonly openTrack: OpenTrackValues | null
  readonly paused: boolean
}

interface UseCollectionPreviewStoreOptions extends PreviewStoreRequestOptions {
  // Null while there is nothing to preview.
  readonly collection: DatasetCollection | null
  // The dataset of the collection the main view has open, if any.
  readonly openUrl: string | null
  // Reads the picture of a dataset that is an image, for the bar.
  readonly readImage?: PreviewImageReader
  // The main view's image channels, which the pictures show.
  readonly imageChannels?: PreviewImageChannelsRequest
}

// How long the main view's channels must stay the same before the pictures
// take them: dragging a window colours them again once, not at every step.
export const PREVIEW_IMAGE_CHANNELS_SETTLE_MS = 150

// The previews of a collection's datasets, which the bar and the panels of
// sections shown side by side read from. Each marks the datasets it shows,
// which are read first; the bar asks for the rest after them. The caller is
// not re-rendered as previews arrive: what draws them subscribes with
// useCollectionPreviewUpdates.
export function useCollectionPreviewStore({
  collection,
  openUrl,
  readImage,
  imageChannels = OWN_IMAGE_CHANNELS,
  loaders,
  genes,
  matrix,
  scoreMode,
  annotationGroupId,
  metadataTrackId,
  openTrack,
  paused,
}: UseCollectionPreviewStoreOptions): CollectionPreviewStore | null {
  const store = useMemo(
    () =>
      collection === null
        ? null
        : new CollectionPreviewStore(
            collection.datasets.map((entry) => entry.url),
            loaders,
            readImage === undefined ? {} : { readImage },
          ),
    [collection, loaders, readImage],
  )

  // Before the start, so the open dataset is never read as any other is.
  useEffect(() => {
    store?.setOpenDataset(openUrl)
  }, [openUrl, store])
  // A new store takes the channels at once, before it starts, so it reads
  // the channels shown; later changes once they settle.
  const imageChannelsStoreRef = useRef<CollectionPreviewStore | null>(null)
  useEffect(() => {
    if (store === null) return

    if (imageChannelsStoreRef.current !== store) {
      imageChannelsStoreRef.current = store
      store.setImageChannels(imageChannels)
      return
    }

    const timer = window.setTimeout(() => {
      store.setImageChannels(imageChannels)
    }, PREVIEW_IMAGE_CHANNELS_SETTLE_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [imageChannels, store])
  usePreviewStoreRequest(store, {
    genes,
    matrix,
    scoreMode,
    annotationGroupId,
    metadataTrackId,
    openTrack,
    paused,
  })
  return store
}

// The open dataset read as a collection preview is, for the 3D view of its
// cells: every cell, and the scores, classes or values that colour them.
// Null reads nothing.
export function useOpenDatasetPreviewStore({
  url,
  loaders,
  genes,
  matrix,
  scoreMode,
  annotationGroupId,
  metadataTrackId,
  openTrack,
  paused,
}: PreviewStoreRequestOptions & {
  readonly url: string | null
}): CollectionPreviewStore | null {
  const store = useMemo(
    () =>
      url === null ? null : new CollectionPreviewStore([url], loaders, { open: true }),
    [loaders, url],
  )

  useEffect(() => {
    if (url !== null) store?.setLinked([url])
  }, [store, url])
  usePreviewStoreRequest(store, {
    genes,
    matrix,
    scoreMode,
    annotationGroupId,
    metadataTrackId,
    openTrack,
    paused,
  })
  return store
}

function usePreviewStoreRequest(
  store: CollectionPreviewStore | null,
  {
    genes,
    matrix,
    scoreMode,
    annotationGroupId,
    metadataTrackId,
    openTrack,
    paused,
  }: Omit<PreviewStoreRequestOptions, 'loaders'>,
): void {
  const genesKey = genes.join('\u0000')

  // The request and pause come first, so the start reads nothing before
  // them. What shows the previews is a child, whose effects run before these
  // and mark the datasets it shows.
  useEffect(() => {
    store?.setPaused(paused)
  }, [paused, store])

  useEffect(() => {
    store?.setRequest({
      genes: genesKey === '' ? [] : genesKey.split('\u0000'),
      matrix,
      scoreMode,
      annotationGroupId,
      metadataTrackId,
    })
  }, [annotationGroupId, genesKey, matrix, metadataTrackId, scoreMode, store])

  useEffect(() => {
    store?.setOpenTrack(openTrack)
  }, [openTrack, store])

  useEffect(() => {
    if (store === null) return

    store.start()
    return () => {
      store.stop()
    }
  }, [store])
}

// The loading list's tasks of the open dataset's first view: the dataset,
// its genes, image and boundaries.
const OPEN_DATASET_LOAD_TASKS: ReadonlySet<string> = new Set([
  'dataset',
  'gene-panel',
  'morphology',
  'custom-morphology-layer',
  'auto-contrast',
  'annotation-sets',
  'boundaries',
  'nucleus-boundaries',
  'gene-expression',
])

// How long the open dataset's first view must have loaded nothing before
// previews read. Its loads start one after another, the genes and boundaries
// once the dataset is ready, so a pause ends between them without it.
export const PREVIEW_RESUME_DELAY_MS = 500

// Whether previews wait for the main view: while it loads the open dataset's
// first view (`tasks`, the loading list), and until it has loaded nothing
// for PREVIEW_RESUME_DELAY_MS. Until then, previews start no reads, so they
// do not queue ahead of the main view's on the host's six connections; on a
// 3–5 MB/s link they held the open section back by 3 s (2026-12-08). Reads
// already running go on.
export function usePreviewHold(tasks: readonly { readonly id: string }[]): boolean {
  const busy = tasks.some(({ id }) => OPEN_DATASET_LOAD_TASKS.has(id))
  const [held, setHeld] = useState(true)

  if (busy && !held) setHeld(true)

  useEffect(() => {
    if (busy || !held) return

    const timer = window.setTimeout(() => {
      setHeld(false)
    }, PREVIEW_RESUME_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [busy, held])

  return held
}

// Re-renders the caller whenever a preview changes.
export function useCollectionPreviewUpdates(store: CollectionPreviewStore | null): void {
  useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getVersion ?? noVersion)
}

function noSubscription(): () => void {
  return () => {}
}

function noVersion(): number {
  return 0
}
