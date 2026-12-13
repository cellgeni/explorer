import type {
  EnrichmentResult,
  NeighbourMeasure,
} from '../features/neighbourhood/neighbourhoodEnrichment'
import type { ShufflePortLike } from './neighbourhoodShuffleMessages'

// A neighbourhood worker holds one dataset's cells (IDs, positions and
// radii) and the pairs within the last radius asked for (plan 33-D9). A run
// maps each class's cells to rows, sends the exact values where there are
// any, then shuffles in blocks, on its shuffle workers or itself, reporting
// progress; a later run or a cancel stops it.

export interface NeighbourhoodRunRequest {
  // Each class's cells by ID, in the plot's order.
  readonly classes: readonly (readonly string[])[]
  readonly radius: number
  // Centres, or the edges of each cell's disc (33-D13).
  readonly measure: NeighbourMeasure
  // 0 for the exact values alone (33-D12).
  readonly permutations: number
  // Pairs held at most (33-D8).
  readonly pairLimit: number
  readonly seed: number
  // The shuffle workers to use at most, and the pairs their copies of the
  // graph may hold between them (33-D11).
  readonly shuffleWorkers: number
  readonly shufflePairBudget: number
}

export type NeighbourhoodProgress =
  | { readonly stage: 'pairs' }
  | {
      readonly stage: 'shuffles'
      readonly done: number
      readonly total: number
      // Workers shuffling: 1 when the neighbourhood worker shuffles alone.
      readonly workers: number
    }

export type NeighbourhoodOutcome =
  | {
      readonly kind: 'result'
      readonly result: EnrichmentResult
      // Listed IDs that name no cell.
      readonly unmatchedIds: number
    }
  | { readonly kind: 'over'; readonly pairs: number; readonly limit: number }

export type NeighbourhoodWorkerRequest =
  | {
      readonly type: 'cells'
      readonly ids: readonly string[]
      readonly xs: Float64Array
      readonly ys: Float64Array
      // NaN where a cell has no area; null where no cell has one.
      readonly radii: Float64Array | null
    }
  | ({ readonly type: 'run'; readonly id: number } & NeighbourhoodRunRequest)
  | { readonly type: 'cancel'; readonly id: number }
  // Ports to the shuffle workers the page started (33-D11).
  | { readonly type: 'helpers'; readonly ports: readonly ShufflePortLike[] }
  // The page saw one of them fail.
  | { readonly type: 'helper-failed'; readonly helper: number }

export type NeighbourhoodWorkerResponse =
  | {
      readonly type: 'progress'
      readonly id: number
      readonly progress: NeighbourhoodProgress
    }
  // The exact values, while the shuffles run (33-D12).
  | {
      readonly type: 'preview'
      readonly id: number
      readonly outcome: Extract<NeighbourhoodOutcome, { kind: 'result' }>
    }
  | { readonly type: 'done'; readonly id: number; readonly outcome: NeighbourhoodOutcome }
  | { readonly type: 'error'; readonly id: number; readonly error: string }
