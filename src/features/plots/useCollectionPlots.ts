import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { CollectionPreviewLoaders } from '../collection/collectionPreviewData'
import {
  CollectionPlotsReader,
  EMPTY_COLLECTION_PLOTS,
  type CollectionPlotsSnapshot,
} from './collectionPlots'

// Reads the selected genes in each dataset of the open collection while the
// Plots panel groups by Datasets. Turned off, it stops reading and keeps
// what it read, so coming back reads only what changed.

export interface CollectionPlots {
  readonly snapshot: CollectionPlotsSnapshot
  readonly cancel: () => void
  readonly retry: () => void
  readonly confirmRead: () => void
}

export interface CollectionPlotsInput {
  readonly enabled: boolean
  readonly loaders: CollectionPreviewLoaders | null
  readonly urls: readonly string[]
  readonly genes: readonly string[]
  readonly matrix: string
  readonly openUrl: string | null
  readonly appendDebugEvent?: AppendDebugEvent
}

export function useCollectionPlots({
  enabled,
  loaders,
  urls,
  genes,
  matrix,
  openUrl,
  appendDebugEvent,
}: CollectionPlotsInput): CollectionPlots {
  const reader = useMemo(
    () => (loaders === null ? null : new CollectionPlotsReader(loaders)),
    [loaders],
  )
  useEffect(() => {
    reader?.setLog(appendDebugEvent)
  }, [appendDebugEvent, reader])
  const urlsKey = urls.join('\u0000')
  const genesKey = genes.join('\u0000')

  useEffect(() => {
    if (reader === null) return
    reader.setRequest(
      enabled
        ? {
            urls: urlsKey === '' ? [] : urlsKey.split('\u0000'),
            genes: genesKey === '' ? [] : genesKey.split('\u0000'),
            matrix,
            openUrl,
          }
        : null,
    )
  }, [enabled, genesKey, matrix, openUrl, reader, urlsKey])

  // Stops the reads with the panel or another collection. The request is
  // dropped too, so the effect above starts them again when it runs again.
  useEffect(
    () => () => {
      reader?.stop()
    },
    [reader],
  )

  const snapshot = useSyncExternalStore(
    reader?.subscribe ?? noSubscription,
    reader?.getSnapshot ?? emptySnapshot,
  )

  return useMemo(
    () => ({
      snapshot,
      cancel: () => reader?.cancel(),
      retry: () => reader?.retry(),
      confirmRead: () => reader?.confirm(),
    }),
    [reader, snapshot],
  )
}

function noSubscription(): () => void {
  return () => {}
}

function emptySnapshot(): CollectionPlotsSnapshot {
  return EMPTY_COLLECTION_PLOTS
}
