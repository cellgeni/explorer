import type { EnrichmentResult } from '../features/neighbourhood/neighbourhoodEnrichment'

// A neighbourhood worker holds one dataset's cells (IDs and positions) and
// the pairs within the last radius asked for (plan 33-D9). A run maps each
// class's cells to rows, then shuffles in steps, reporting progress between
// them; a later run or a cancel stops it.

export interface NeighbourhoodRunRequest {
  // Each class's cells by ID, in the plot's order.
  readonly classes: readonly (readonly string[])[]
  readonly radius: number
  readonly permutations: number
  // Pairs held at most (33-D8).
  readonly pairLimit: number
  readonly seed: number
}

export type NeighbourhoodProgress =
  | { readonly stage: 'pairs' }
  | { readonly stage: 'shuffles'; readonly done: number; readonly total: number }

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
    }
  | ({ readonly type: 'run'; readonly id: number } & NeighbourhoodRunRequest)
  | { readonly type: 'cancel'; readonly id: number }

export type NeighbourhoodWorkerResponse =
  | {
      readonly type: 'progress'
      readonly id: number
      readonly progress: NeighbourhoodProgress
    }
  | { readonly type: 'done'; readonly id: number; readonly outcome: NeighbourhoodOutcome }
  | { readonly type: 'error'; readonly id: number; readonly error: string }
