import type {
  EnrichmentLabels,
  ShuffleBlock,
  ShuffleStats,
} from '../features/neighbourhood/neighbourhoodEnrichment'
import type { NeighbourGraph } from '../features/neighbourhood/neighbourSearch'

// A shuffle worker of a neighbourhood worker's pool (plan 33-D11). The
// neighbourhood worker sends it the pairs whenever they change, the classes
// for each run, then one block of shuffles at a time; it answers through a
// MessagePort of its own, so the pairs never pass the page's thread.

export type ShuffleHelperRequest =
  // null frees the pairs it holds.
  | { readonly type: 'graph'; readonly graph: NeighbourGraph | null }
  | { readonly type: 'labels'; readonly run: number; readonly labels: EnrichmentLabels }
  | {
      readonly type: 'block'
      readonly run: number
      readonly block: ShuffleBlock
      readonly seed: number
    }
  | { readonly type: 'cancel'; readonly run: number }

export type ShuffleHelperResponse =
  // Shuffles of the block done so far.
  | {
      readonly type: 'progress'
      readonly run: number
      readonly block: number
      readonly done: number
    }
  | {
      readonly type: 'block'
      readonly run: number
      readonly block: number
      readonly stats: ShuffleStats
    }
  | { readonly type: 'error'; readonly run: number; readonly error: string }

// A port to a shuffle worker: a MessagePort, or a stand-in in tests.
export interface ShufflePortLike {
  onmessage: ((event: MessageEvent<ShuffleHelperResponse>) => void) | null
  postMessage(message: ShuffleHelperRequest, transfer?: Transferable[]): void
}

// What the shuffle worker itself listens on before its port arrives.
export interface ShuffleWorkerStart {
  readonly type: 'port'
  readonly port: MessagePort
}
