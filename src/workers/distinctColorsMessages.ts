import type { DistinctColoring } from '../features/neighbourhood/distinctColors'

// A distinct colours worker (plan 43) colours one set of cells and exits.

export interface DistinctColorsWorkerRequest {
  readonly type: 'colour'
  readonly xs: Float64Array
  readonly ys: Float64Array
}

export type DistinctColorsWorkerResponse =
  | { readonly type: 'done'; readonly coloring: DistinctColoring }
  | { readonly type: 'error'; readonly error: string }
