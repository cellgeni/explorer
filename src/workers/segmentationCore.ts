import { computeMasks } from 'cellpose-js/postprocess'
import { outerRing, traceLabelEdges } from '../datasets/spatialDataLabelTrace'
import {
  fillHolesAndRemoveSmallMasks,
  flowErrors,
  removeBadFlowMasks,
  renumberMasks,
} from '../segmentation/cellposeMasks'
import {
  CELLPOSE_INPUT_COUNT,
  CELLPOSE_MAX_SIZE_FRACTION,
  type CellposeMaskSettings,
  type ChannelNormalisation,
} from '../segmentation/cellposeSettings'
import { pointInRing } from '../segmentation/regionGeometry'
import {
  matchLabelMasks,
  referenceMask,
  type ReferenceOutlines,
} from '../segmentation/segmentAgreement'
import {
  channelNormalisation,
  interleaveInputs,
  mergeInput,
} from '../segmentation/segmentationInputs'
import type { SegmentInputSpec, SegmentMaskSettings } from '../segmentation/segmentModels'
import {
  STARDIST_MODEL,
  type StardistMaskSettings,
} from '../segmentation/stardistSettings'
import { stardistLabels } from '../segmentation/stardistMasks'
import type { StardistCandidates } from '../segmentation/stardistTiling'
import type { KeyedSegmentAgreement, PreviewOutlines } from './segmentationMessages'

// The segmentation worker's work, apart from messaging so it can be tested.

export function normaliseSamples(
  samples: Readonly<Record<string, Float32Array>>,
  low: number,
  high: number,
): Record<string, ChannelNormalisation | null> {
  return Object.fromEntries(
    Object.entries(samples).map(([key, values]) => [
      key,
      channelNormalisation(values, low, high),
    ]),
  )
}

// The model's inputs interleaved, `channelCount` to a pixel: three for
// Cellpose-SAM, one for StarDist.
export function buildInputs(
  channels: Readonly<Record<string, Float32Array>>,
  inputs: readonly SegmentInputSpec[],
  normalisation: Readonly<Record<string, ChannelNormalisation>>,
  pixelCount: number,
  channelCount: number = CELLPOSE_INPUT_COUNT,
): Float32Array {
  const values = new Map(Object.entries(channels))
  return interleaveInputs(
    inputs.map((input) => mergeInput(input, values, normalisation, pixelCount)),
    pixelCount,
    channelCount,
  )
}

interface DynamicsResult {
  readonly masks: Uint32Array
  readonly count: number
  errors?: Float64Array
}

// Masks kept for this many settings, so that moving a threshold back and
// forth does not compute them again.
const KEPT_RESULTS = 2

// The preview's label mask: the model's labels, 0 where a cell was left out.
export interface LabelMask {
  readonly mask: Uint32Array
  readonly width: number
  readonly height: number
}

// A run's network output, kept in the worker, and the masks computed from
// it, with the run's outlines each mask is matched with (plan 45, D21).
export abstract class KeptPrediction<Settings> {
  private lastMask: Uint32Array | null = null
  private reference: { readonly key: string; readonly mask: Uint32Array } | null = null

  constructor(
    protected readonly width: number,
    protected readonly height: number,
  ) {}

  abstract masks(
    settings: Settings,
    shapes: readonly Float64Array[] | null,
  ): PreviewOutlines

  // The masks traced, with the shapes' filter, the agreement and the time
  // each step took.
  protected outlines(
    masks: Uint32Array,
    count: number,
    shapes: readonly Float64Array[] | null,
    timings: Readonly<Record<string, number>>,
  ): PreviewOutlines {
    const start = performance.now()
    const outlines = traceOutlines(masks, this.width, this.height, count, shapes)
    const traceMs = performance.now() - start
    this.lastMask = keepLabels(masks, outlines.labels, count)
    const agreement = this.agreement()

    return {
      ...outlines,
      ...(agreement === null ? {} : { agreement }),
      timings: { ...timings, traceMs },
    }
  }

  // The run's outlines, replacing the last, and how the last mask matches
  // them; null before any masks.
  setReference(
    key: string,
    outlines: ReferenceOutlines,
    shapes: readonly Float64Array[] | null,
  ): KeyedSegmentAgreement | null {
    this.reference = {
      key,
      mask: referenceMask(outlines, this.width, this.height, shapes),
    }
    return this.agreement()
  }

  private agreement(): KeyedSegmentAgreement | null {
    if (this.reference === null || this.lastMask === null) return null

    return {
      key: this.reference.key,
      agreement: matchLabelMasks(this.lastMask, this.reference.mask),
    }
  }

  // The mask behind the last outlines, as they were drawn.
  labelMask(): LabelMask {
    if (this.lastMask === null) {
      throw new Error('Compute masks before asking for them.')
    }

    return { mask: this.lastMask.slice(), width: this.width, height: this.height }
  }
}

// Kept results by key, the most recently used last.
class ResultCache<Value> {
  private readonly values = new Map<string, Value>()

  get(key: string, compute: () => Value): Value {
    const kept = this.values.get(key)

    if (kept !== undefined) {
      this.values.delete(key)
      this.values.set(key, kept)
      return kept
    }

    const computed = compute()
    this.values.set(key, computed)

    while (this.values.size > KEPT_RESULTS) {
      const oldest = this.values.keys().next().value

      if (oldest === undefined) break
      this.values.delete(oldest)
    }

    return computed
  }
}

// Cellpose's flows for the last run (plan 45, D11).
export class KeptFlows extends KeptPrediction<CellposeMaskSettings> {
  // By (cellprob threshold, niter), so that moving the flow threshold or
  // minimum size does not rerun the dynamics.
  private readonly dynamics = new ResultCache<DynamicsResult>()

  constructor(
    private readonly flows: Float32Array,
    width: number,
    height: number,
    private readonly defaultNiter: number,
  ) {
    super(width, height)

    if (flows.length !== 3 * width * height) {
      throw new Error(`Expected ${3 * width * height} flow values, got ${flows.length}.`)
    }
  }

  masks(
    settings: CellposeMaskSettings,
    shapes: readonly Float64Array[] | null,
  ): PreviewOutlines {
    const { width, height } = this
    const plane = width * height
    const niter = settings.niter ?? this.defaultNiter
    const start = performance.now()
    const dynamics = this.dynamicsFor(settings.cellprobThreshold, niter)
    const dynamicsDone = performance.now()
    const masks = dynamics.masks.slice()

    // As Cellpose's compute_masks: only with masks and a positive threshold.
    if (dynamics.count > 0 && settings.flowThreshold > 0) {
      dynamics.errors ??= flowErrors(
        dynamics.masks,
        width,
        height,
        dynamics.count,
        this.flows.subarray(0, 2 * plane),
      )
      removeBadFlowMasks(masks, dynamics.errors, settings.flowThreshold)
    }

    const flowCheckDone = performance.now()
    const count = fillHolesAndRemoveSmallMasks(masks, width, height, settings.minSize)
    const fillDone = performance.now()

    return this.outlines(masks, count, shapes, {
      dynamicsMs: dynamicsDone - start,
      flowCheckMs: flowCheckDone - dynamicsDone,
      fillMs: fillDone - flowCheckDone,
    })
  }

  private dynamicsFor(cellprobThreshold: number, niter: number): DynamicsResult {
    return this.dynamics.get(`${cellprobThreshold}|${niter}`, () => {
      const plane = this.width * this.height
      const result = computeMasks(
        this.flows.subarray(0, 2 * plane),
        this.flows.subarray(2 * plane, 3 * plane),
        this.height,
        this.width,
        { cellprobThreshold, niter, maxSizeFraction: CELLPOSE_MAX_SIZE_FRACTION },
      )
      const masks = result.masks
      const count = renumberMasks(masks)
      return { masks, count }
    })
  }
}

// StarDist's candidates above the floor for the last run (plan 46, D7):
// each pair of thresholds suppresses and draws them again.
export class KeptCandidates extends KeptPrediction<StardistMaskSettings> {
  private readonly labels = new ResultCache<{
    readonly labels: Uint32Array
    readonly count: number
  }>()

  constructor(
    private readonly candidates: StardistCandidates,
    width: number,
    height: number,
  ) {
    super(width, height)

    const count = candidates.prob.length

    if (
      candidates.dist.length !== count * STARDIST_MODEL.nRays ||
      candidates.points.length !== count * 2
    ) {
      throw new Error(`The ${count.toLocaleString()} candidates have the wrong shape.`)
    }
  }

  masks(
    settings: StardistMaskSettings,
    shapes: readonly Float64Array[] | null,
  ): PreviewOutlines {
    const start = performance.now()
    const drawn = this.labels.get(
      `${settings.probThreshold}|${settings.nmsThreshold}`,
      () =>
        stardistLabels(
          this.candidates,
          settings.probThreshold,
          settings.nmsThreshold,
          STARDIST_MODEL.nRays,
          this.height,
          this.width,
        ),
    )

    return this.outlines(drawn.labels.slice(), drawn.count, shapes, {
      nmsMs: performance.now() - start,
    })
  }
}

export type KeptOutput = KeptFlows | KeptCandidates

// The masks for the settings of the model whose output is kept.
export function keptMasks(
  kept: KeptOutput,
  settings: SegmentMaskSettings,
  shapes: readonly Float64Array[] | null,
): PreviewOutlines {
  if (settings.model === 'stardist') {
    if (!(kept instanceof KeptCandidates)) {
      throw new Error("The kept output is Cellpose-SAM's: run StarDist first.")
    }

    return kept.masks(settings, shapes)
  }

  if (!(kept instanceof KeptFlows)) {
    throw new Error("The kept output is StarDist's: run Cellpose-SAM first.")
  }

  return kept.masks(settings, shapes)
}

// The mask with only the labels traced, 0 elsewhere; the mask itself when
// every label was.
function keepLabels(masks: Uint32Array, labels: Uint32Array, count: number): Uint32Array {
  if (labels.length === count) return masks

  const kept = new Uint8Array(count + 1)
  for (const label of labels) kept[label] = 1

  for (let index = 0; index < masks.length; index += 1) {
    if (kept[masks[index] ?? 0] !== 1) masks[index] = 0
  }

  return masks
}

// Each label's outer ring, centroid and pixel count; with shapes, only the
// labels whose centroid lies inside one of them.
export function traceOutlines(
  masks: Uint32Array,
  width: number,
  height: number,
  count: number,
  shapes: readonly Float64Array[] | null,
): Omit<PreviewOutlines, 'timings'> {
  const sumX = new Float64Array(count)
  const sumY = new Float64Array(count)
  const pixels = new Uint32Array(count)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const label = masks[y * width + x] ?? 0

      if (label === 0) continue

      sumX[label - 1] = (sumX[label - 1] ?? 0) + x + 0.5
      sumY[label - 1] = (sumY[label - 1] ?? 0) + y + 0.5
      pixels[label - 1] = (pixels[label - 1] ?? 0) + 1
    }
  }

  const trace = traceLabelEdges(masks, width, height, 0, 0, width)
  const slotOf = new Map<number, number>()
  trace.labels.forEach((label, slot) => {
    slotOf.set(label, slot)
  })

  const labels: number[] = []
  const centroids: number[] = []
  const pixelCounts: number[] = []
  const ringOffsets: number[] = [0]
  const ringParts: Float64Array[] = []
  let ringLength = 0

  for (let label = 1; label <= count; label += 1) {
    const n = pixels[label - 1] ?? 0
    const slot = slotOf.get(label)

    if (n === 0 || slot === undefined) continue

    const cx = (sumX[label - 1] ?? 0) / n
    const cy = (sumY[label - 1] ?? 0) / n

    if (shapes !== null && !shapes.some((ring) => pointInRing(cx, cy, ring))) continue

    const edges = trace.edges.subarray(
      trace.edgeOffsets[slot],
      trace.edgeOffsets[slot + 1],
    )
    const ring = outerRing([edges], width)

    if (ring.length < 6) continue

    labels.push(label)
    centroids.push(cx, cy)
    pixelCounts.push(n)
    ringParts.push(ring)
    ringLength += ring.length
    ringOffsets.push(ringLength)
  }

  const rings = new Float64Array(ringLength)
  let offset = 0

  for (const part of ringParts) {
    rings.set(part, offset)
    offset += part.length
  }

  return {
    count: labels.length,
    labels: Uint32Array.from(labels),
    ringOffsets: Uint32Array.from(ringOffsets),
    rings,
    centroids: Float64Array.from(centroids),
    pixelCounts: Uint32Array.from(pixelCounts),
    maskCount: count,
  }
}
