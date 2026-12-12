import { fillRingOwners } from '../data/tileCellMeasure'
import { pointInRing } from './regionGeometry'

// A preview matched with a run's own segmentation (plan 45, D21): the run's
// outlines filled onto the region's pixels, and the two label masks matched
// as `scripts/cellpose-fidelity/compare.py` matches the browser's with
// Python's.

// Cells pair when their IoU is at least this (compare.py's MATCH_IOU).
export const AGREEMENT_MATCH_IOU = 0.5
// A cell holds another when at least this share of the other's pixels lie in
// it, for counting splits and merges.
export const AGREEMENT_HOLD_SHARE = 0.5

// The run's outlines in the region's level pixels (vertex coordinates from
// the region's corner): ring i is coords[ringOffsets[i] .. ringOffsets[i +
// 1]], x and y interleaved, and belongs to outline ringCells[i] (a cell of
// several parts has several rings).
export interface ReferenceOutlines {
  readonly ringOffsets: Uint32Array
  readonly ringCells: Uint32Array
  readonly coords: Float64Array
}

export interface SegmentAgreement {
  readonly previewCells: number
  readonly referenceCells: number
  // Pairs whose IoU is at least AGREEMENT_MATCH_IOU; above 0.5 a cell pairs
  // with one cell at most.
  readonly matched: number
  readonly f1: number
  // The median IoU of the pairs; 0 without any.
  readonly medianIou: number
  // The run's cells holding half or more of each of two preview cells or
  // more.
  readonly split: number
  // Preview cells holding half or more of each of two of the run's cells or
  // more.
  readonly merged: number
}

// A label mask of the outlines: outline i is label i + 1, and a pixel inside
// several goes to the first (plan 34-D3). With shapes (rings in the same
// pixels), an outline whose filled pixels centre outside every shape is left
// out, as the preview's cells are.
export function referenceMask(
  outlines: ReferenceOutlines,
  width: number,
  height: number,
  shapes: readonly Float64Array[] | null,
): Uint32Array {
  const size = width * height
  const owner = new Int32Array(size).fill(-1)
  const { ringOffsets, ringCells, coords } = outlines

  for (let ring = 0; ring + 1 < ringOffsets.length; ring += 1) {
    fillRingOwners(
      owner,
      width,
      height,
      coords,
      ringOffsets[ring] ?? 0,
      ringOffsets[ring + 1] ?? 0,
      ringCells[ring] ?? 0,
    )
  }

  const mask = new Uint32Array(size)

  for (let index = 0; index < size; index += 1) {
    mask[index] = (owner[index] ?? -1) + 1
  }

  return shapes === null ? mask : keepInsideShapes(mask, width, height, shapes)
}

// The mask with only the labels whose pixels centre inside a shape.
function keepInsideShapes(
  mask: Uint32Array,
  width: number,
  height: number,
  shapes: readonly Float64Array[],
): Uint32Array {
  let labels = 0
  for (const label of mask) if (label > labels) labels = label

  const sumX = new Float64Array(labels + 1)
  const sumY = new Float64Array(labels + 1)
  const pixels = new Uint32Array(labels + 1)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const label = mask[y * width + x] ?? 0

      if (label === 0) continue

      sumX[label] = (sumX[label] ?? 0) + x + 0.5
      sumY[label] = (sumY[label] ?? 0) + y + 0.5
      pixels[label] = (pixels[label] ?? 0) + 1
    }
  }

  const kept = new Uint8Array(labels + 1)

  for (let label = 1; label <= labels; label += 1) {
    const n = pixels[label] ?? 0

    if (n === 0) continue

    const cx = (sumX[label] ?? 0) / n
    const cy = (sumY[label] ?? 0) / n

    if (shapes.some((ring) => pointInRing(cx, cy, ring))) kept[label] = 1
  }

  for (let index = 0; index < mask.length; index += 1) {
    if (kept[mask[index] ?? 0] !== 1) mask[index] = 0
  }

  return mask
}

// The two masks' cells (0 is background) matched by overlap.
export function matchLabelMasks(
  preview: Uint32Array,
  reference: Uint32Array,
): SegmentAgreement {
  if (preview.length !== reference.length) {
    throw new Error(
      `The masks differ in size: ${preview.length.toLocaleString()} and ${reference.length.toLocaleString()} pixels.`,
    )
  }

  let previewLabels = 0
  let referenceLabels = 0

  for (let index = 0; index < preview.length; index += 1) {
    const p = preview[index] ?? 0
    const r = reference[index] ?? 0
    if (p > previewLabels) previewLabels = p
    if (r > referenceLabels) referenceLabels = r
  }

  const previewSizes = new Uint32Array(previewLabels + 1)
  const referenceSizes = new Uint32Array(referenceLabels + 1)
  const stride = referenceLabels + 1
  const overlaps = new Map<number, number>()
  // Neighbouring pixels mostly share a pair, so a run of them is added at
  // once.
  let runKey = -1
  let runLength = 0

  for (let index = 0; index < preview.length; index += 1) {
    const p = preview[index] ?? 0
    const r = reference[index] ?? 0
    previewSizes[p] = (previewSizes[p] ?? 0) + 1
    referenceSizes[r] = (referenceSizes[r] ?? 0) + 1

    const key = p === 0 || r === 0 ? -1 : p * stride + r

    if (key === runKey) {
      runLength += 1
      continue
    }

    if (runKey >= 0) overlaps.set(runKey, (overlaps.get(runKey) ?? 0) + runLength)
    runKey = key
    runLength = 1
  }

  if (runKey >= 0) overlaps.set(runKey, (overlaps.get(runKey) ?? 0) + runLength)

  const ious: number[] = []
  const previewHeld = new Uint32Array(referenceLabels + 1)
  const referenceHeld = new Uint32Array(previewLabels + 1)

  for (const [key, overlap] of overlaps) {
    const p = Math.floor(key / stride)
    const r = key % stride
    const previewSize = previewSizes[p] ?? 0
    const referenceSize = referenceSizes[r] ?? 0
    const iou = overlap / (previewSize + referenceSize - overlap)

    if (iou >= AGREEMENT_MATCH_IOU) ious.push(iou)
    if (overlap >= AGREEMENT_HOLD_SHARE * previewSize) {
      previewHeld[r] = (previewHeld[r] ?? 0) + 1
    }
    if (overlap >= AGREEMENT_HOLD_SHARE * referenceSize) {
      referenceHeld[p] = (referenceHeld[p] ?? 0) + 1
    }
  }

  const previewCells = countPresent(previewSizes)
  const referenceCells = countPresent(referenceSizes)
  const matched = ious.length

  return {
    previewCells,
    referenceCells,
    matched,
    f1:
      previewCells + referenceCells === 0
        ? 0
        : (2 * matched) / (previewCells + referenceCells),
    medianIou: median(ious),
    split: countAtLeast(previewHeld, 2),
    merged: countAtLeast(referenceHeld, 2),
  }
}

// Labels from 1 with any pixels.
function countPresent(sizes: Uint32Array): number {
  let count = 0
  for (let label = 1; label < sizes.length; label += 1)
    if ((sizes[label] ?? 0) > 0) count += 1
  return count
}

function countAtLeast(values: Uint32Array, minimum: number): number {
  let count = 0
  for (const value of values) if (value >= minimum) count += 1
  return count
}

// As NumPy's median: the mean of the middle two of an even count.
function median(values: number[]): number {
  if (values.length === 0) return 0

  const sorted = values.sort((a, b) => a - b)
  const middle = sorted.length >> 1

  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}
