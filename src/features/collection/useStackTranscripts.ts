import { useEffect, useRef, useState } from 'react'
import { micrometers, type BBox } from '../../data/coords'
import type {
  TranscriptGridLevelMetadata,
  TranscriptPoint,
} from '../../data/transcriptOverlay'
import { estimateTranscriptZarrViewportCount } from '../../data/transcriptZarr'
import { isAbortError } from '../../utils/abort'
import type { DatasetRetainer } from '../app-shell/appDependencies'
import { cellsInBox } from './panelBoundaries'
import type { PreviewBounds } from './collectionPreviewData'
import {
  stackTranscripts,
  type StackTranscriptShare,
  type StackTranscripts,
} from './stackTranscriptsModel'

// A section's transcripts for the selected genes while the stack's
// `Transcripts` is on. Once the camera has rested they are read for the part
// of the section in view, but only for a platform that has transcripts, with
// genes selected, and while the tiles in view hold fewer transcripts than the
// section's share of the stack's budget (a read goes through every gene's
// transcripts in them), or, where the tiles' counts are not known, fewer
// cells; the points drawn stay until the next ones come. A read stops at the
// section's share of the stack's point budget.

export type StackTranscriptSupport =
  | {
      readonly available: true
      // How many transcripts each tile of transcripts.zarr.zip holds, which
      // says what a read of the tiles in view goes through.
      readonly gridCounts?: TranscriptGridLevelMetadata
    }
  | { readonly available: false; readonly reason: string }

export interface StackTranscriptLoaders {
  // Whether the section's platform has transcripts to read, and why not.
  readonly transcriptSupport: (
    url: string,
    signal: AbortSignal,
  ) => Promise<StackTranscriptSupport>
  readonly loadTranscripts: (
    url: string,
    bbox: BBox,
    options: {
      readonly signal: AbortSignal
      readonly pointLimit: number
      readonly featureNames: readonly string[]
    },
  ) => Promise<{
    readonly points: readonly TranscriptPoint[]
    readonly hitPointLimit: boolean
  }>
  readonly retainDataset: DatasetRetainer
}

export type StackTranscriptStatus =
  // Off, or not read yet.
  | 'idle'
  // Reading whether the platform has transcripts.
  | 'checking'
  | 'unavailable'
  // No genes are selected.
  | 'genes'
  // Too many cells in view: zoom in.
  | 'zoom'
  | 'loading'
  | 'ready'
  | 'error'

export interface StackTranscriptState {
  readonly status: StackTranscriptStatus
  readonly transcripts: StackTranscripts | null
  // Why there are none to read, or what failed.
  readonly reason: string | null
  // The cells in view, and the transcripts in the tiles in view where their
  // counts are known (null where not), when they were last counted.
  readonly cellsInView: number
  readonly transcriptsInView: number | null
}

// How long the camera rests before transcripts are read: the outlines'.
export const STACK_TRANSCRIPT_DELAY_MS = 180

const IDLE: StackTranscriptState = {
  status: 'idle',
  transcripts: null,
  reason: null,
  cellsInView: 0,
  transcriptsInView: null,
}

interface Support {
  readonly url: string
  readonly support: StackTranscriptSupport | { readonly error: string }
}

export function useStackTranscripts({
  url,
  enabled,
  loaders,
  positions,
  view,
  genes,
  share,
}: {
  readonly url: string
  readonly enabled: boolean
  readonly loaders: StackTranscriptLoaders
  // The section's cells (interleaved x, y), to count those in view; null
  // until its preview is read.
  readonly positions: Float32Array | null
  // The part of the section in view, in its dataset's coordinates; null while
  // it is not known or nothing of the section is in view.
  readonly view: PreviewBounds | null
  readonly genes: readonly string[]
  readonly share: StackTranscriptShare
}): StackTranscriptState {
  const [support, setSupport] = useState<Support | null>(null)
  const supportUrlRef = useRef<string | null>(null)
  const [read, setRead] = useState<{
    readonly url: string
    readonly state: StackTranscriptState
  } | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  // What the last read was for, so the same view is not read again.
  const requestedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!enabled) return undefined

    // The dataset stays open while its transcripts are drawn.
    const release = loaders.retainDataset(url)
    const controller = new AbortController()

    if (supportUrlRef.current !== url) {
      loaders.transcriptSupport(url, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return
          supportUrlRef.current = url
          setSupport({ url, support: result })
        },
        (error: unknown) => {
          if (controller.signal.aborted || isAbortError(error)) return
          setSupport({ url, support: { error: errorMessage(error) } })
        },
      )
    }

    return () => {
      controller.abort()
      controllerRef.current?.abort()
      controllerRef.current = null
      requestedRef.current = null
      release()
    }
  }, [enabled, loaders, url])

  const available =
    enabled &&
    support?.url === url &&
    'available' in support.support &&
    support.support.available
  const gridCounts =
    available && support !== null && 'gridCounts' in support.support
      ? support.support.gridCounts
      : undefined
  const genesKey = genes.join('\u0000')
  const box = view === null ? '' : boxKey(view)
  const viewMinX = view?.minX
  const viewMaxX = view?.maxX
  const viewMinY = view?.minY
  const viewMaxY = view?.maxY
  const pointLimit = share.points
  const cellLimit = share.cells
  const scanLimit = share.scanned

  useEffect(() => {
    if (
      !available ||
      positions === null ||
      genesKey === '' ||
      viewMinX === undefined ||
      viewMaxX === undefined ||
      viewMinY === undefined ||
      viewMaxY === undefined
    ) {
      return undefined
    }

    const bbox: BBox = {
      minX: micrometers(viewMinX),
      maxX: micrometers(viewMaxX),
      minY: micrometers(viewMinY),
      maxY: micrometers(viewMaxY),
    }
    const featureNames = genesKey.split('\u0000')
    const timer = setTimeout(() => {
      const cellsInView = cellsInBox(positions, bbox)
      const transcriptsInView =
        gridCounts === undefined
          ? null
          : estimateTranscriptZarrViewportCount(gridCounts, bbox)

      if (
        transcriptsInView === null
          ? cellsInView > cellLimit
          : transcriptsInView > scanLimit
      ) {
        controllerRef.current?.abort()
        controllerRef.current = null
        requestedRef.current = null
        setRead({
          url,
          state: {
            status: 'zoom',
            transcripts: null,
            reason: null,
            cellsInView,
            transcriptsInView,
          },
        })
        return
      }

      const key = `${box}|${genesKey}|${pointLimit.toString()}`
      if (requestedRef.current === key) return

      requestedRef.current = key
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      setRead((current) => ({
        url,
        state: {
          status: 'loading',
          transcripts: current?.url === url ? current.state.transcripts : null,
          reason: null,
          cellsInView,
          transcriptsInView,
        },
      }))

      loaders
        .loadTranscripts(url, bbox, {
          signal: controller.signal,
          pointLimit,
          featureNames,
        })
        .then((result) => {
          if (controller.signal.aborted) return

          setRead({
            url,
            state: {
              status: 'ready',
              transcripts: stackTranscripts(result.points, result.hitPointLimit),
              reason: null,
              cellsInView,
              transcriptsInView,
            },
          })
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || isAbortError(error)) return

          requestedRef.current = null
          setRead({
            url,
            state: {
              status: 'error',
              transcripts: null,
              reason: errorMessage(error),
              cellsInView,
              transcriptsInView,
            },
          })
        })
    }, STACK_TRANSCRIPT_DELAY_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [
    available,
    box,
    cellLimit,
    genesKey,
    gridCounts,
    loaders,
    pointLimit,
    positions,
    scanLimit,
    url,
    viewMaxX,
    viewMaxY,
    viewMinX,
    viewMinY,
  ])

  if (!enabled) return IDLE
  if (support?.url !== url) return { ...IDLE, status: 'checking' }
  if ('error' in support.support) {
    return { ...IDLE, status: 'error', reason: support.support.error }
  }
  if (!support.support.available) {
    return { ...IDLE, status: 'unavailable', reason: support.support.reason }
  }
  if (genes.length === 0) return { ...IDLE, status: 'genes' }
  // Nothing of the section is in view: nothing is drawn or said of it.
  if (view === null) return IDLE

  return read?.url === url ? read.state : IDLE
}

function boxKey(view: PreviewBounds): string {
  return [view.minX, view.maxX, view.minY, view.maxY]
    .map((value) => Math.round(value))
    .join(',')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
