import { EnrichmentShuffler } from '../features/neighbourhood/neighbourhoodEnrichment'
import type { NeighbourGraph } from '../features/neighbourhood/neighbourSearch'
import type {
  ShuffleHelperRequest,
  ShuffleHelperResponse,
} from './neighbourhoodShuffleMessages'

// A shuffle worker's handler (plan 33-D11): runs the blocks it is given in
// steps of about `stepMs`, reporting progress between them, so a cancel or
// the next run is taken within a step.

export interface ShuffleHelperOptions {
  readonly schedule?: (next: () => void) => void
  readonly now?: () => number
  readonly stepMs?: number
}

export function shuffleHelperHandler(
  respond: (response: ShuffleHelperResponse, transfer?: Transferable[]) => void,
  {
    schedule = (next) => {
      setTimeout(next, 0)
    },
    now = () => performance.now(),
    stepMs = 100,
  }: ShuffleHelperOptions = {},
): (request: ShuffleHelperRequest) => void {
  let graph: NeighbourGraph | null = null
  let current: { readonly run: number; readonly shuffler: EnrichmentShuffler } | null =
    null
  // The block under way, stopped by a cancel or the next run.
  let block: { readonly run: number; cancelled: boolean } | null = null

  return (request) => {
    switch (request.type) {
      case 'graph':
        graph = request.graph
        current = null
        if (block !== null) block.cancelled = true
        return
      case 'labels':
        if (block !== null) block.cancelled = true
        if (graph === null) {
          respond({ type: 'error', run: request.run, error: 'No pairs were given.' })
          return
        }
        try {
          current = {
            run: request.run,
            shuffler: new EnrichmentShuffler(graph, request.labels),
          }
        } catch (cause) {
          current = null
          respond({ type: 'error', run: request.run, error: messageOf(cause) })
        }
        return
      case 'cancel':
        if (block?.run === request.run) block.cancelled = true
        if (current?.run === request.run) current = null
        return
      case 'block':
        break
    }

    const run = current
    if (run?.run !== request.run) return
    const running = { run: request.run, cancelled: false }
    block = running
    const { shuffler } = run
    shuffler.startBlock(request.block, request.seed)
    const step = () => {
      if (running.cancelled) return
      try {
        shuffler.stepUntil(now() + stepMs, now)
        if (shuffler.blockFinished) {
          if (block === running) block = null
          const stats = shuffler.blockStats()
          respond(
            { type: 'block', run: running.run, block: request.block.index, stats },
            [stats.mean.buffer, stats.squares.buffer],
          )
          return
        }
        respond({
          type: 'progress',
          run: running.run,
          block: request.block.index,
          done: shuffler.blockDone,
        })
        schedule(step)
      } catch (cause) {
        if (block === running) block = null
        respond({ type: 'error', run: running.run, error: messageOf(cause) })
      }
    }
    schedule(step)
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
