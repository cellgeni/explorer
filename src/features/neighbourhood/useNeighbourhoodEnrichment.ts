import { useCallback, useEffect, useRef, useState } from 'react'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { NeighbourhoodOutcome } from '../../workers/neighbourhoodMessages'
import {
  createNeighbourhoodSession,
  type NeighbourhoodSession,
} from './neighbourhoodSession'

// Runs the Plots panel's neighbourhood enrichment (plan 33-D5, D9): a
// worker per dataset, given the cells once, and a run whenever the classes,
// radius or shuffles change, after edits pause. A run in flight is stopped
// by the next, by Cancel, or by closing the panel.

// Edits wait this long before a run.
export const NEIGHBOURHOOD_RUN_DELAY_MS = 300
// Shuffles are seeded, so a result can be repeated (33-D7).
export const NEIGHBOURHOOD_SEED = 1

export interface NeighbourhoodRequest {
  // Changes whenever the classes' cells do.
  readonly key: string
  readonly classes: readonly (readonly string[])[]
  readonly radius: number
  readonly permutations: number
  readonly pairLimit: number
}

export type NeighbourhoodState =
  | { readonly status: 'idle' }
  | { readonly status: 'pairs'; readonly key: string }
  | {
      readonly status: 'shuffles'
      readonly key: string
      readonly done: number
      readonly total: number
    }
  | {
      readonly status: 'ready'
      readonly key: string
      readonly outcome: NeighbourhoodOutcome
    }
  | { readonly status: 'cancelled'; readonly key: string }
  | { readonly status: 'error'; readonly key: string; readonly message: string }

export interface NeighbourhoodEnrichment {
  // For the request as it stands; idle until its run starts.
  readonly state: NeighbourhoodState
  readonly cancel: () => void
  readonly retry: () => void
}

export interface NeighbourhoodEnrichmentInput {
  readonly enabled: boolean
  readonly datasetUrl: string | null
  readonly cells: readonly OverviewCellDatum[]
  readonly request: NeighbourhoodRequest | null
  readonly appendDebugEvent: AppendDebugEvent
  readonly createSession?: () => NeighbourhoodSession
}

interface SessionEntry {
  readonly url: string
  readonly cells: readonly OverviewCellDatum[]
  readonly session: NeighbourhoodSession
}

const IDLE: NeighbourhoodState = { status: 'idle' }

export function useNeighbourhoodEnrichment({
  enabled,
  datasetUrl,
  cells,
  request,
  appendDebugEvent,
  createSession = createNeighbourhoodSession,
}: NeighbourhoodEnrichmentInput): NeighbourhoodEnrichment {
  const [state, setState] = useState<NeighbourhoodState>(IDLE)
  const [retryCount, setRetryCount] = useState(0)
  const entryRef = useRef<SessionEntry | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const latestRef = useRef({ request, appendDebugEvent, createSession })
  useEffect(() => {
    latestRef.current = { request, appendDebugEvent, createSession }
  })

  // Another dataset, or new cells, frees the worker.
  useEffect(() => {
    const entry = entryRef.current
    if (entry !== null && (entry.url !== datasetUrl || entry.cells !== cells)) {
      entry.session.dispose()
      entryRef.current = null
    }
  }, [cells, datasetUrl])
  useEffect(
    () => () => {
      abortRef.current?.abort()
      entryRef.current?.session.dispose()
      entryRef.current = null
    },
    [],
  )

  const key = request?.key ?? null
  const runKey =
    request === null
      ? null
      : `${datasetUrl ?? ''}|${key ?? ''}|${request.radius.toString()}|${request.permutations.toString()}|${request.pairLimit.toString()}|${retryCount.toString()}`

  useEffect(() => {
    if (!enabled || datasetUrl === null || runKey === null) return
    const current = latestRef.current.request
    if (current === null) return

    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller
    const stateKey = runKey
    const timer = setTimeout(() => {
      const entry = sessionEntry(
        entryRef,
        datasetUrl,
        cells,
        latestRef.current.createSession,
      )
      const startedAt = performance.now()
      setState({ status: 'pairs', key: stateKey })
      entry.session
        .run(
          {
            classes: current.classes,
            radius: current.radius,
            permutations: current.permutations,
            pairLimit: current.pairLimit,
            seed: NEIGHBOURHOOD_SEED,
          },
          (progress) => {
            if (controller.signal.aborted) return
            setState(
              progress.stage === 'pairs'
                ? { status: 'pairs', key: stateKey }
                : {
                    status: 'shuffles',
                    key: stateKey,
                    done: progress.done,
                    total: progress.total,
                  },
            )
          },
          controller.signal,
        )
        .then(
          (outcome) => {
            if (controller.signal.aborted) return
            setState({ status: 'ready', key: stateKey, outcome })
            const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)
            latestRef.current.appendDebugEvent(
              outcome.kind === 'over'
                ? `Plots: ${outcome.pairs.toLocaleString()} neighbour pairs, over the ${outcome.limit.toLocaleString()} held (${seconds} s)`
                : `Plots: neighbourhoods of ${outcome.result.classCount.toLocaleString()} classes, ${outcome.result.pairs.toLocaleString()} pairs, ${outcome.result.permutations.toLocaleString()} shuffles in ${seconds} s`,
            )
          },
          (error: unknown) => {
            if (controller.signal.aborted) return
            setState({
              status: 'error',
              key: stateKey,
              message: error instanceof Error ? error.message : String(error),
            })
          },
        )
    }, NEIGHBOURHOOD_RUN_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [cells, datasetUrl, enabled, runKey])

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    setState((current) =>
      current.status === 'pairs' || current.status === 'shuffles'
        ? { status: 'cancelled', key: current.key }
        : current,
    )
    latestRef.current.appendDebugEvent('Plots: cancelled the neighbourhoods')
  }, [])
  const retry = useCallback(() => {
    setRetryCount((count) => count + 1)
  }, [])

  return {
    state:
      enabled && runKey !== null && 'key' in state && state.key === runKey ? state : IDLE,
    cancel,
    retry,
  }
}

function sessionEntry(
  entryRef: { current: SessionEntry | null },
  url: string,
  cells: readonly OverviewCellDatum[],
  createSession: () => NeighbourhoodSession,
): SessionEntry {
  const current = entryRef.current
  if (current !== null && current.url === url && current.cells === cells) return current

  current?.session.dispose()
  const session = createSession()
  const xs = new Float64Array(cells.length)
  const ys = new Float64Array(cells.length)
  cells.forEach((cell, row) => {
    xs[row] = cell.position[0]
    ys[row] = cell.position[1]
  })
  session.setCells(
    cells.map((cell) => cell.id),
    { xs, ys },
  )
  const entry = { url, cells, session }
  entryRef.current = entry
  return entry
}
