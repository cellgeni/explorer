import {
  EnrichmentRun,
  type EnrichmentLabels,
} from '../features/neighbourhood/neighbourhoodEnrichment'
import {
  neighbourGraph,
  type CellPositions,
  type NeighbourGraph,
} from '../features/neighbourhood/neighbourSearch'
import type {
  NeighbourhoodWorkerRequest,
  NeighbourhoodWorkerResponse,
} from './neighbourhoodMessages'

// Shuffles run for this long between progress reports, so a cancel or a
// new run is taken within about this long once the pairs are found.
const STEP_MS = 100

export interface NeighbourhoodHandlerOptions {
  // Runs the next step later, after messages waiting: setTimeout in a
  // worker.
  readonly schedule?: (next: () => void) => void
  readonly now?: () => number
  readonly stepMs?: number
}

// Handles one neighbourhood worker's messages (plan 33-D9).
export function neighbourhoodHandler(
  respond: (response: NeighbourhoodWorkerResponse) => void,
  {
    schedule = (next) => {
      setTimeout(next, 0)
    },
    now = () => performance.now(),
    stepMs = STEP_MS,
  }: NeighbourhoodHandlerOptions = {},
): (request: NeighbourhoodWorkerRequest) => void {
  let ids: readonly string[] = []
  let rowById: Map<string, number> | null = null
  let positions: CellPositions | null = null
  // The pairs for the last radius, kept while the cells stay.
  let graph: NeighbourGraph | null = null
  let current: { readonly id: number; cancelled: boolean } | null = null

  const rowsById = (): Map<string, number> => {
    if (rowById !== null) return rowById
    const map = new Map<string, number>()
    ids.forEach((id, row) => {
      if (!map.has(id)) map.set(id, row)
    })
    rowById = map
    return map
  }

  return (request) => {
    switch (request.type) {
      case 'cells':
        if (current !== null) current.cancelled = true
        current = null
        ids = request.ids
        rowById = null
        positions = { xs: request.xs, ys: request.ys }
        graph = null
        return
      case 'cancel':
        if (current?.id === request.id) {
          current.cancelled = true
          current = null
        }
        return
      case 'run':
        break
    }

    if (current !== null) current.cancelled = true
    const run = { id: request.id, cancelled: false }
    current = run
    const fail = (cause: unknown) => {
      if (current === run) current = null
      respond({
        type: 'error',
        id: run.id,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }

    try {
      if (positions === null) throw new Error('The cells have not been given.')
      const { labels, unmatchedIds } = classLabels(
        request.classes,
        ids.length,
        rowsById(),
      )

      if (graph === null || graph.radius !== request.radius) {
        respond({ type: 'progress', id: run.id, progress: { stage: 'pairs' } })
        graph = null
        const built = neighbourGraph(positions, request.radius, request.pairLimit)
        if ('over' in built) {
          current = null
          respond({
            type: 'done',
            id: run.id,
            outcome: { kind: 'over', pairs: built.pairs, limit: request.pairLimit },
          })
          return
        }
        graph = built
      } else if (graph.pairs > request.pairLimit) {
        current = null
        respond({
          type: 'done',
          id: run.id,
          outcome: { kind: 'over', pairs: graph.pairs, limit: request.pairLimit },
        })
        return
      }

      const enrichment = new EnrichmentRun(graph, labels, {
        permutations: request.permutations,
        seed: request.seed,
      })
      const step = () => {
        if (run.cancelled) return
        try {
          enrichment.step(stepMs, now)
          if (enrichment.finished) {
            current = null
            respond({
              type: 'done',
              id: run.id,
              outcome: { kind: 'result', result: enrichment.result(), unmatchedIds },
            })
            return
          }
          respond({
            type: 'progress',
            id: run.id,
            progress: {
              stage: 'shuffles',
              done: enrichment.done,
              total: enrichment.permutations,
            },
          })
          schedule(step)
        } catch (cause) {
          fail(cause)
        }
      }
      schedule(step)
    } catch (cause) {
      fail(cause)
    }
  }
}

// Each row's classes from the classes' cell IDs: the first class listing
// it, and any further ones.
function classLabels(
  classes: readonly (readonly string[])[],
  rowCount: number,
  rowById: ReadonlyMap<string, number>,
): { readonly labels: EnrichmentLabels; readonly unmatchedIds: number } {
  const first = new Int32Array(rowCount).fill(-1)
  const extra = new Map<number, number[]>()
  let unmatchedIds = 0

  classes.forEach((cellIds, classIndex) => {
    for (const cellId of cellIds) {
      const row = rowById.get(cellId)
      if (row === undefined) {
        unmatchedIds += 1
        continue
      }
      const current = first[row] ?? -1
      if (current === -1) {
        first[row] = classIndex
      } else if (current !== classIndex) {
        const more = extra.get(row) ?? []
        if (!more.includes(classIndex)) more.push(classIndex)
        extra.set(row, more)
      }
    }
  })

  return { labels: { classCount: classes.length, first, extra }, unmatchedIds }
}
