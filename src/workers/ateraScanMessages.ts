import type { RoiSelection } from '../data/roiSelection'

// Messages of the Atera transcript scan worker (ateraScan.worker.ts): a run
// of a transcripts.zarr.zip array's chunk files, read in one range of the
// zip, decoded and kept only where the selection needs them.

// A chunk file in the run's bytes: its local header's offset from the start
// of the run, and its size in the zip.
export interface AteraScanEntry {
  readonly chunk: number
  readonly offset: number
  readonly compressedSize: number
}

// A tile array's .zarray, as the scan reads it.
export interface AteraScanArray {
  readonly name: string
  readonly rowCount: number
  readonly columns: number
  readonly chunkRows: number
  // NumPy dtype, such as '<f4'.
  readonly dtype: string
  readonly order: 'C' | 'F'
  // The Zarr v2 compressor, or null for none.
  readonly compressor: { readonly id: string; readonly [key: string]: unknown } | null
}

export type AteraScanColumn = Float32Array | Uint32Array | Uint8Array

// Keeps the rows of `location` inside the selection.
export interface AteraScanPositionsRequest {
  readonly id: number
  readonly kind: 'positions'
  readonly bytes: ArrayBuffer
  readonly entries: readonly AteraScanEntry[]
  readonly array: AteraScanArray
  readonly selection: RoiSelection
}

// Reads another array at rows kept from `location`, in ascending order.
export interface AteraScanValuesRequest {
  readonly id: number
  readonly kind: 'values'
  readonly bytes: ArrayBuffer
  readonly entries: readonly AteraScanEntry[]
  readonly array: AteraScanArray
  readonly rows: Uint32Array
}

export type AteraScanRequest = AteraScanPositionsRequest | AteraScanValuesRequest

export interface AteraScanPositions {
  readonly rows: Uint32Array
  readonly x: Float32Array
  readonly y: Float32Array
  readonly z: Float32Array
}

export type AteraScanResponse =
  | ({
      readonly id: number
      readonly ok: true
      readonly kind: 'positions'
    } & AteraScanPositions)
  | {
      readonly id: number
      readonly ok: true
      readonly kind: 'values'
      // One per column of the array, a value for each row asked for.
      readonly columns: readonly AteraScanColumn[]
    }
  | { readonly id: number; readonly ok: false; readonly error: string }
