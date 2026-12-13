import {
  EnrichmentShuffler,
  enrichmentResult,
  mergeShuffleStats,
  shuffleBlocks,
  type EnrichmentCounts,
  type EnrichmentLabels,
  type ShuffleBlock,
  type ShuffleStats,
} from '../features/neighbourhood/neighbourhoodEnrichment'
import { exactEnrichment } from '../features/neighbourhood/neighbourhoodExact'
import {
  neighbourGraph,
  type CellPositions,
  type GraphArrayAllocator,
  type NeighbourGraph,
} from '../features/neighbourhood/neighbourSearch'
import type {
  NeighbourhoodWorkerRequest,
  NeighbourhoodWorkerResponse,
} from './neighbourhoodMessages'
import type {
  ShuffleHelperResponse,
  ShufflePortLike,
} from './neighbourhoodShuffleMessages'

// Shuffles run for this long between progress reports, so a cancel or a
// new run is taken within about this long once the pairs are found.
const STEP_MS = 100

export interface NeighbourhoodHandlerOptions {
  // Runs the next step later, after messages waiting: setTimeout in a
  // worker.
  readonly schedule?: (next: () => void) => void
  readonly now?: () => number
  readonly stepMs?: number
  // Whether the graph can be shared with the shuffle workers (a
  // SharedArrayBuffer, where the page is cross-origin isolated) rather than
  // copied to each.
  readonly sharedMemory?: boolean
}

interface Helper {
  readonly index: number
  readonly port: ShufflePortLike
  alive: boolean
  // The pairs it holds.
  graph: NeighbourGraph | null
}

// Who shuffles a block: a shuffle worker, or this worker.
type Shuffler = Helper | 'local'

interface Run {
  readonly id: number
  cancelled: boolean
  readonly seed: number
  readonly blocks: readonly ShuffleBlock[]
  readonly total: number
  readonly waiting: ShuffleBlock[]
  // Each block's statistics once shuffled, and the shuffles done in those
  // under way.
  readonly stats: Map<number, ShuffleStats>
  readonly partial: Map<number, number>
  // Who shuffles for this run, and the block each is on.
  readonly shufflers: Shuffler[]
  readonly busy: Map<Shuffler, ShuffleBlock>
  readonly counts: EnrichmentCounts
  readonly graph: NeighbourGraph
  readonly unmatchedIds: number
  readonly local: EnrichmentShuffler
}

// Handles one neighbourhood worker's messages (plan 33-D9, D11, D12).
export function neighbourhoodHandler(
  respond: (response: NeighbourhoodWorkerResponse) => void,
  {
    schedule = (next) => {
      setTimeout(next, 0)
    },
    now = () => performance.now(),
    stepMs = STEP_MS,
    sharedMemory = false,
  }: NeighbourhoodHandlerOptions = {},
): (request: NeighbourhoodWorkerRequest) => void {
  let ids: readonly string[] = []
  let rowById: Map<string, number> | null = null
  let positions: CellPositions | null = null
  // The pairs for the last radius and measure, kept while the cells stay.
  let graph: NeighbourGraph | null = null
  let current: Run | null = null
  const helpers: Helper[] = []
  const allocate: GraphArrayAllocator = sharedMemory
    ? (length) => new Uint32Array(new SharedArrayBuffer(length * 4))
    : (length) => new Uint32Array(length)

  const rowsById = (): Map<string, number> => {
    if (rowById !== null) return rowById
    const map = new Map<string, number>()
    ids.forEach((id, row) => {
      if (!map.has(id)) map.set(id, row)
    })
    rowById = map
    return map
  }

  // Frees the pairs a shuffle worker holds when they are not the current
  // ones.
  const dropStaleGraphs = () => {
    for (const helper of helpers) {
      if (helper.alive && helper.graph !== null && helper.graph !== graph) {
        helper.port.postMessage({ type: 'graph', graph: null })
        helper.graph = null
      }
    }
  }

  const stop = (run: Run) => {
    run.cancelled = true
    for (const shuffler of run.shufflers) {
      if (shuffler !== 'local' && shuffler.alive) {
        shuffler.port.postMessage({ type: 'cancel', run: run.id })
      }
    }
  }

  const fail = (run: Run, cause: unknown) => {
    if (run.cancelled) return
    stop(run)
    if (current === run) current = null
    respond({
      type: 'error',
      id: run.id,
      error: cause instanceof Error ? cause.message : String(cause),
    })
  }

  const reportProgress = (run: Run) => {
    let done = 0
    for (const stats of run.stats.values()) done += stats.permutations
    for (const partial of run.partial.values()) done += partial
    respond({
      type: 'progress',
      id: run.id,
      progress: {
        stage: 'shuffles',
        done,
        total: run.total,
        workers: run.shufflers.length,
      },
    })
  }

  const finish = (run: Run) => {
    let merged: ShuffleStats | null = null
    for (const block of run.blocks) {
      const stats = run.stats.get(block.index)
      if (stats === undefined) return
      merged = mergeShuffleStats(merged, stats)
    }
    if (current === run) current = null
    respond({
      type: 'done',
      id: run.id,
      outcome: {
        kind: 'result',
        result: enrichmentResult(run.counts, run.graph, {
          kind: 'shuffles',
          stats: merged,
        }),
        unmatchedIds: run.unmatchedIds,
      },
    })
  }

  const blockDone = (
    run: Run,
    shuffler: Shuffler,
    index: number,
    stats: ShuffleStats,
  ) => {
    if (run.cancelled) return
    run.busy.delete(shuffler)
    run.partial.delete(index)
    run.stats.set(index, stats)
    if (run.stats.size === run.blocks.length) {
      finish(run)
      return
    }
    reportProgress(run)
    dispatch(run, shuffler)
  }

  // Gives a shuffler the next block waiting, if any.
  const dispatch = (run: Run, shuffler: Shuffler) => {
    if (run.cancelled) return
    const block = run.waiting.shift()
    if (block === undefined) return
    run.busy.set(shuffler, block)
    if (shuffler !== 'local') {
      shuffler.port.postMessage({ type: 'block', run: run.id, block, seed: run.seed })
      return
    }
    run.local.startBlock(block, run.seed)
    const step = () => {
      if (run.cancelled) return
      try {
        run.local.stepUntil(now() + stepMs, now)
        if (run.local.blockFinished) {
          blockDone(run, 'local', block.index, run.local.blockStats())
          return
        }
        run.partial.set(block.index, run.local.blockDone)
        reportProgress(run)
        schedule(step)
      } catch (cause) {
        fail(run, cause)
      }
    }
    schedule(step)
  }

  // A shuffle worker that failed or reported an error: its block goes back
  // to the others, or to this worker when none is left.
  const loseShuffler = (run: Run, helper: Helper) => {
    const at = run.shufflers.indexOf(helper)
    if (at < 0) return
    run.shufflers.splice(at, 1)
    const block = run.busy.get(helper)
    run.busy.delete(helper)
    if (block !== undefined) {
      run.partial.delete(block.index)
      run.waiting.unshift(block)
    }
    if (run.shufflers.length === 0) {
      run.shufflers.push('local')
      dispatch(run, 'local')
    } else if (block !== undefined) {
      const idle = run.shufflers.find((shuffler) => !run.busy.has(shuffler))
      if (idle !== undefined) dispatch(run, idle)
    }
  }

  const helperMessage = (helper: Helper, response: ShuffleHelperResponse) => {
    const run = current
    if (run === null || run.cancelled || response.run !== run.id) return
    switch (response.type) {
      case 'progress':
        run.partial.set(response.block, response.done)
        reportProgress(run)
        return
      case 'block':
        blockDone(run, helper, response.block, response.stats)
        return
      case 'error':
        loseShuffler(run, helper)
    }
  }

  return (request) => {
    switch (request.type) {
      case 'cells':
        if (current !== null) stop(current)
        current = null
        ids = request.ids
        rowById = null
        positions = {
          xs: request.xs,
          ys: request.ys,
          ...(request.radii === null ? {} : { radii: request.radii }),
        }
        graph = null
        dropStaleGraphs()
        return
      case 'helpers':
        for (const port of request.ports) {
          const helper: Helper = { index: helpers.length, port, alive: true, graph: null }
          port.onmessage = (event) => {
            helperMessage(helper, event.data)
          }
          helpers.push(helper)
        }
        return
      case 'helper-failed': {
        const helper = helpers[request.helper]
        if (helper === undefined || !helper.alive) return
        helper.alive = false
        helper.graph = null
        if (current !== null) loseShuffler(current, helper)
        return
      }
      case 'cancel':
        if (current?.id === request.id) {
          stop(current)
          current = null
        }
        return
      case 'run':
        break
    }

    if (current !== null) stop(current)
    current = null
    const id = request.id
    const failRun = (cause: unknown) => {
      respond({
        type: 'error',
        id,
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

      if (
        graph === null ||
        graph.radius !== request.radius ||
        graph.measure !== request.measure
      ) {
        respond({ type: 'progress', id, progress: { stage: 'pairs' } })
        graph = null
        const built = neighbourGraph(
          positions,
          request.radius,
          request.pairLimit,
          request.measure,
          allocate,
        )
        if ('over' in built) {
          dropStaleGraphs()
          respond({
            type: 'done',
            id,
            outcome: { kind: 'over', pairs: built.pairs, limit: request.pairLimit },
          })
          return
        }
        graph = built
        dropStaleGraphs()
      } else if (graph.pairs > request.pairLimit) {
        respond({
          type: 'done',
          id,
          outcome: { kind: 'over', pairs: graph.pairs, limit: request.pairLimit },
        })
        return
      }

      const local = new EnrichmentShuffler(graph, labels)
      const counts = local.counts()
      // The exact values, where each cell is in one class (33-D12): the
      // result itself without shuffles, a first look with them.
      const exact = exactEnrichment(graph, labels)
      const blocks = shuffleBlocks(request.permutations)
      if (blocks.length === 0) {
        respond({
          type: 'done',
          id,
          outcome: {
            kind: 'result',
            result: enrichmentResult(
              counts,
              graph,
              exact === null
                ? { kind: 'shuffles', stats: null }
                : { kind: 'exact', exact },
            ),
            unmatchedIds,
          },
        })
        return
      }
      if (exact !== null) {
        respond({
          type: 'preview',
          id,
          outcome: {
            kind: 'result',
            result: enrichmentResult(counts, graph, { kind: 'exact', exact }),
            unmatchedIds,
          },
        })
      }

      // Shuffle workers while their copies of the pairs fit the budget
      // (shared pairs need none); one alone gains nothing over this worker.
      const alive = helpers.filter((helper) => helper.alive)
      const pairsHeld = graph.pairs + graph.offsets.length
      const copies = sharedMemory
        ? alive.length
        : Math.floor(request.shufflePairBudget / Math.max(1, pairsHeld))
      const use = Math.min(alive.length, Math.max(1, request.shuffleWorkers), copies)
      const shufflers: Shuffler[] = use >= 2 ? alive.slice(0, use) : ['local']

      const run: Run = {
        id,
        cancelled: false,
        seed: request.seed,
        blocks,
        total: blocks.reduce((sum, block) => sum + block.permutations, 0),
        waiting: [...blocks],
        stats: new Map(),
        partial: new Map(),
        shufflers,
        busy: new Map(),
        counts,
        graph,
        unmatchedIds,
        local,
      }
      current = run
      for (const shuffler of shufflers) {
        if (shuffler === 'local') continue
        if (shuffler.graph !== graph) {
          shuffler.port.postMessage({ type: 'graph', graph })
          shuffler.graph = graph
        }
        shuffler.port.postMessage({ type: 'labels', run: id, labels })
      }
      reportProgress(run)
      for (const shuffler of [...shufflers]) dispatch(run, shuffler)
    } catch (cause) {
      if (current !== null && current.id === id) fail(current, cause)
      else failRun(cause)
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
