// An outline detail worker holds the rings of the outline sets drawn and
// answers with them simplified for a zoom (rendering/outlineDetail.ts).
// Rings are copied in once per set; each answer's buffers are transferred.

export type OutlineDetailWorkerRequest =
  | {
      readonly type: 'rings'
      readonly key: number
      readonly positions: Float32Array
      readonly startIndices: Uint32Array
    }
  | {
      readonly type: 'simplify'
      readonly id: number
      readonly key: number
      readonly tolerance: number
    }
  | { readonly type: 'release'; readonly key: number }

export type OutlineDetailWorkerResponse =
  | {
      readonly type: 'simplified'
      readonly id: number
      readonly positions: Float32Array
      readonly startIndices: Uint32Array
      readonly indices: Uint32Array
    }
  | { readonly type: 'error'; readonly id: number; readonly error: string }
