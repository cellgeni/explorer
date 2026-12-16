import type { ChannelNormalisation } from '../segmentation/cellposeSettings'
import type {
  ReferenceOutlines,
  SegmentAgreement,
} from '../segmentation/segmentAgreement'
import type { SegmentInputSpec, SegmentMaskSettings } from '../segmentation/segmentModels'

// The segmentation worker (plan 45, D9, D11; plan 46, D7): builds the
// model's inputs from a region's channels, keeps the network's output for the
// last run (Cellpose's flows or StarDist's candidates), and computes and
// traces masks from it for each change of settings.

// A preview's cells, traced in the region's level pixels (vertex
// coordinates from the region's corner).
export interface PreviewOutlines {
  readonly count: number
  // Label of each cell in the mask, from 1.
  readonly labels: Uint32Array
  // Ring of cell i: rings[ringOffsets[i] .. ringOffsets[i + 1]], [x, y, …].
  readonly ringOffsets: Uint32Array
  readonly rings: Float64Array
  // Mean of each cell's pixel centres, x then y.
  readonly centroids: Float64Array
  readonly pixelCounts: Uint32Array
  // Cells the mask had before those outside the shape were left out.
  readonly maskCount: number
  // How the cells match the run's own outlines, once the worker has them
  // (plan 45, D21).
  readonly agreement?: KeyedSegmentAgreement
  // Milliseconds each step took, by step.
  readonly timings: Readonly<Record<string, number>>
}

// How a preview's cells match the run's outlines sent under `key`.
export interface KeyedSegmentAgreement {
  readonly key: string
  readonly agreement: SegmentAgreement
}

export type SegmentationWorkerRequest =
  | {
      readonly type: 'normalise'
      readonly id: number
      readonly samples: Readonly<Record<string, Float32Array>>
      readonly low: number
      readonly high: number
    }
  | {
      readonly type: 'inputs'
      readonly id: number
      readonly channels: Readonly<Record<string, Float32Array>>
      readonly inputs: readonly SegmentInputSpec[]
      readonly normalisation: Readonly<Record<string, ChannelNormalisation>>
      readonly pixelCount: number
      // Inputs to a pixel: three for Cellpose-SAM, one for StarDist.
      readonly channelCount: number
    }
  | {
      readonly type: 'keep-flows'
      readonly id: number
      // dy, dx and cell probability planes, each width * height.
      readonly flows: Float32Array
      readonly width: number
      readonly height: number
      // Cellpose's default iterations for the run's diameter.
      readonly niter: number
    }
  | {
      readonly type: 'keep-candidates'
      readonly id: number
      // StarDist's candidates above the floor (plan 46, D7).
      readonly prob: Float32Array
      readonly dist: Float32Array
      readonly points: Int32Array
      readonly width: number
      readonly height: number
    }
  | {
      readonly type: 'masks'
      readonly id: number
      // For the model whose output is kept.
      readonly settings: SegmentMaskSettings
      // A shape's rings in the region's level pixels: only cells whose
      // centroid lies inside one are kept.
      readonly shapes: readonly Float64Array[] | null
    }
  // The label mask behind the last masks' outlines.
  | { readonly type: 'label-mask'; readonly id: number }
  // The run's outlines in the region's level pixels, which each later mask is
  // matched with (plan 45, D21), until the next run or outlines.
  | {
      readonly type: 'reference'
      readonly id: number
      readonly key: string
      readonly outlines: ReferenceOutlines
      // As for masks: only outlines whose centre lies inside one are kept.
      readonly shapes: readonly Float64Array[] | null
    }

export type SegmentationWorkerResponse =
  | {
      readonly type: 'normalised'
      readonly id: number
      readonly normalisation: Readonly<Record<string, ChannelNormalisation | null>>
    }
  | { readonly type: 'inputs'; readonly id: number; readonly input: Float32Array }
  | { readonly type: 'kept'; readonly id: number }
  | { readonly type: 'masks'; readonly id: number; readonly outlines: PreviewOutlines }
  | {
      readonly type: 'label-mask'
      readonly id: number
      readonly mask: Uint32Array
      readonly width: number
      readonly height: number
    }
  // How the last masks match the outlines; null before any masks.
  | {
      readonly type: 'agreement'
      readonly id: number
      readonly agreement: KeyedSegmentAgreement | null
    }
  | { readonly type: 'error'; readonly id: number; readonly message: string }
