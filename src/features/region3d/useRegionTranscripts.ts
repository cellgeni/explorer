import { useEffect, useState } from 'react'
import { micrometers, type BBox } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import type { TranscriptRegionResult } from '../../data/transcriptOverlay'
import type { ElementBatch, SpatialElement } from '../../datasets/spatialDataset'
import { isAbortError } from '../../utils/abort'
import type { RegionScanOpener } from './useRegionScan'

// Reads a selection's transcripts, its cells' outlines and, when asked, their
// nuclei for its 3D view
// (plan 36), again whenever the selection or the Transcripts section's
// settings change, cancelling the read before.

export interface RegionTranscriptLoaders {
  readonly loadTranscripts: (
    url: string,
    selection: RoiSelection,
    options: {
      readonly signal: AbortSignal
      readonly pointLimit: number
      readonly minQv: number
      readonly geneOnly: boolean
      readonly featureNames: readonly string[]
    },
  ) => Promise<TranscriptRegionResult>
  // Opens the scan of every gene in a selection, where transcripts are read
  // per gene (Atera); left out elsewhere.
  readonly openScan?: RegionScanOpener | null | undefined
  // Null where the platform has no cell outlines; resolves to null where the
  // dataset has none.
  readonly loadOutlines:
    | ((
        url: string,
        bbox: BBox,
        options: { readonly signal: AbortSignal; readonly cellLimit: number },
      ) => Promise<ElementBatch | null>)
    | null
  // The nuclei read for a box, as the 2D view reads them. Left out where the
  // platform has none; resolves to null where the dataset has none.
  readonly loadNucleusOutlines?:
    | ((
        url: string,
        bbox: BBox,
        options: { readonly signal: AbortSignal },
      ) => Promise<readonly SpatialElement[] | null>)
    | null
    | undefined
}

export interface RegionReadRequest {
  readonly url: string
  readonly selection: RoiSelection
  readonly pointLimit: number
  readonly minQv: number
  readonly geneOnly: boolean
  // The genes to read; empty reads every gene where the dataset can.
  readonly featureNames: readonly string[]
  // Settings › Boundary limit, and how many cells the selection holds (null
  // while it is not known).
  readonly boundaryCellLimit: number
  readonly selectionCellCount: number | null
}

export type RegionTranscriptsState =
  // Nothing to read yet: a per-gene dataset with no genes chosen.
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly result: TranscriptRegionResult }

export type RegionOutlinesState =
  | { readonly status: 'none' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'over-limit'
      readonly count: number | null
      readonly limit: number
    }
  | { readonly status: 'ready'; readonly elements: readonly SpatialElement[] }

export interface RegionReadState {
  // The transcripts' request, so a view never shows one selection's
  // transcripts with another's frame, nor a focus chosen in another read.
  readonly key: string
  readonly transcripts: RegionTranscriptsState
  readonly outlines: RegionOutlinesState
  // 'none' until the view asks for them, and where there are none.
  readonly nuclei: RegionOutlinesState
}

// Outlines are read for the selection's box and this much around it, so the
// cells at its edge are whole.
const OUTLINE_PADDING_MICROMETERS = 10

export function regionReadKey(request: RegionReadRequest): string {
  return JSON.stringify([
    request.url,
    request.selection,
    request.pointLimit,
    request.minQv,
    request.geneOnly,
    request.featureNames,
  ])
}

interface Keyed<State> {
  readonly key: string
  readonly state: State
}

// The transcripts and the outlines are read apart: the selection's cell count
// arrives after its selection does, and only refuses the outlines. With
// `readTranscripts` false only the outlines are read. The nuclei are read
// with `readNuclei`, under the outlines' Boundary limit.
export function useRegionTranscripts(
  loaders: RegionTranscriptLoaders,
  request: RegionReadRequest,
  readTranscripts = true,
  readNuclei = false,
): RegionReadState {
  const { selectionCellCount, boundaryCellLimit } = request
  const overLimit = selectionCellCount !== null && selectionCellCount > boundaryCellLimit
  const transcriptKey = regionReadKey(request)
  const outlineKey = JSON.stringify([
    request.url,
    request.selection,
    boundaryCellLimit,
    overLimit,
  ])
  const [transcripts, setTranscripts] = useState<Keyed<RegionTranscriptsState> | null>(
    null,
  )
  const [outlines, setOutlines] = useState<Keyed<RegionOutlinesState> | null>(null)
  const [nuclei, setNuclei] = useState<Keyed<RegionOutlinesState> | null>(null)
  const loadNuclei = readNuclei ? (loaders.loadNucleusOutlines ?? null) : null

  useEffect(() => {
    if (!readTranscripts) return undefined

    const controller = new AbortController()
    const { signal } = controller

    loaders
      .loadTranscripts(request.url, request.selection, {
        signal,
        pointLimit: request.pointLimit,
        minQv: request.minQv,
        geneOnly: request.geneOnly,
        featureNames: request.featureNames,
      })
      .then(
        (result) => {
          if (signal.aborted) return
          setTranscripts({ key: transcriptKey, state: { status: 'ready', result } })
        },
        (error: unknown) => {
          if (signal.aborted || isAbortError(error)) return
          setTranscripts({
            key: transcriptKey,
            state: { status: 'error', message: errorMessage(error) },
          })
        },
      )

    return () => {
      controller.abort()
    }
    // The key holds every input of the read but the loaders, which App keeps
    // for the dataset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcriptKey, loaders, readTranscripts])

  useEffect(() => {
    const { loadOutlines } = loaders
    if (loadOutlines === null || overLimit) return undefined

    const controller = new AbortController()
    const { signal } = controller

    loadOutlines(request.url, paddedBox(request.selection.bbox), {
      signal,
      cellLimit: boundaryCellLimit,
    }).then(
      (batch) => {
        if (signal.aborted) return
        setOutlines({
          key: outlineKey,
          state:
            batch === null
              ? { status: 'none' }
              : batch.overLimit === undefined
                ? { status: 'ready', elements: batch.elements }
                : {
                    status: 'over-limit',
                    count: batch.overLimit.count ?? null,
                    limit: boundaryCellLimit,
                  },
        })
      },
      (error: unknown) => {
        if (signal.aborted || isAbortError(error)) return
        setOutlines({
          key: outlineKey,
          state: { status: 'error', message: errorMessage(error) },
        })
      },
    )

    return () => {
      controller.abort()
    }
    // As above: the key holds the read's inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outlineKey, loaders])

  useEffect(() => {
    if (loadNuclei === null || overLimit) return undefined

    const controller = new AbortController()
    const { signal } = controller

    loadNuclei(request.url, paddedBox(request.selection.bbox), { signal }).then(
      (elements) => {
        if (signal.aborted) return
        setNuclei({
          key: outlineKey,
          state: elements === null ? { status: 'none' } : { status: 'ready', elements },
        })
      },
      (error: unknown) => {
        if (signal.aborted || isAbortError(error)) return
        setNuclei({
          key: outlineKey,
          state: { status: 'error', message: errorMessage(error) },
        })
      },
    )

    return () => {
      controller.abort()
    }
    // As above: the key holds the read's inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outlineKey, loadNuclei])

  return {
    key: transcriptKey,
    transcripts: !readTranscripts
      ? { status: 'idle' }
      : transcripts?.key === transcriptKey
        ? transcripts.state
        : { status: 'loading' },
    outlines:
      loaders.loadOutlines === null
        ? { status: 'none' }
        : overLimit
          ? { status: 'over-limit', count: selectionCellCount, limit: boundaryCellLimit }
          : outlines?.key === outlineKey
            ? outlines.state
            : { status: 'loading' },
    nuclei:
      loadNuclei === null
        ? { status: 'none' }
        : overLimit
          ? { status: 'over-limit', count: selectionCellCount, limit: boundaryCellLimit }
          : nuclei?.key === outlineKey
            ? nuclei.state
            : { status: 'loading' },
  }
}

function paddedBox(bbox: BBox): BBox {
  return {
    minX: micrometers(bbox.minX - OUTLINE_PADDING_MICROMETERS),
    maxX: micrometers(bbox.maxX + OUTLINE_PADDING_MICROMETERS),
    minY: micrometers(bbox.minY - OUTLINE_PADDING_MICROMETERS),
    maxY: micrometers(bbox.maxY + OUTLINE_PADDING_MICROMETERS),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
