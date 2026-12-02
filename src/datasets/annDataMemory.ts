// AnnData held in memory: what the MERSCOPE, CosMx and Space Ranger readers
// and an image's measured segmentation (plan 34) build, and
// AnnDataH5adDataset reads as a `memorySource`.

import type { NumericArrayLike } from '../data/numericArray'

// An AnnData object held as plain arrays. `uns` values become scalar datasets
// (numbers, strings), arrays, or nested groups (records).
export interface AnnDataMemoryTable {
  readonly obsNames: readonly string[]
  readonly obs: readonly AnnDataMemoryColumn[]
  readonly varNames: readonly string[]
  readonly var?: readonly AnnDataMemoryColumn[]
  readonly X:
    | {
        readonly kind: 'csr'
        readonly data: NumericArrayLike
        readonly indices: NumericArrayLike
        readonly indptr: NumericArrayLike
      }
    // Row by row: cell i's values are values[i * vars] up to the next row.
    | { readonly kind: 'dense'; readonly values: NumericArrayLike }
  readonly obsm: Readonly<
    Record<string, { readonly values: NumericArrayLike; readonly columns: number }>
  >
  readonly uns?: AnnDataMemoryUns
}

export type AnnDataMemoryColumn =
  | {
      readonly name: string
      readonly kind: 'numeric'
      readonly values: NumericArrayLike
    }
  | {
      readonly name: string
      readonly kind: 'categorical'
      readonly codes: NumericArrayLike
      readonly categories: readonly string[]
    }
  | { readonly name: string; readonly kind: 'string'; readonly values: readonly string[] }

// String arrays hold lists such as a categorical column's colours
// (`<column>_colors`).
export interface AnnDataMemoryUns {
  readonly [key: string]:
    AnnDataMemoryUns | number | string | NumericArrayLike | readonly string[]
}
