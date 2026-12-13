import {
  dataToImagePixel,
  imagePixelToData,
  micrometers,
  type BBox,
  type ImagePixelFrame,
} from '../../data/coords'
import type { ElementBatch, SpatialElement } from '../../datasets/spatialDataset'
import { createStructuredLoadError } from '../errors/loadErrorModel'
import type { PixelRect, RegionLevel } from '../../segmentation/regionGeometry'
import {
  AGREEMENT_MATCH_IOU,
  type ReferenceOutlines,
  type SegmentAgreement,
} from '../../segmentation/segmentAgreement'

// A Segment Region preview compared with the run's own segmentation (plan
// 45, D21): which of the run's outlines, read where, placed on the region's
// pixels, and the line that gives the numbers.

export type RunOutlineKind = 'cells' | 'nuclei'

export const RUN_OUTLINE_LABELS: Readonly<Record<RunOutlineKind, string>> = {
  cells: 'Cells',
  nuclei: 'Nuclei',
}

// The open run's segmentation, for matching a preview with; null where the
// dataset has none of its own (an image source).
export interface RunSegmentation {
  // What a preview can be matched with, the default first.
  readonly kinds: readonly RunOutlineKind[]
  // More outlines than this in a region are not read (the boundary limit).
  readonly limit: number
  // The run's outlines meeting a box of the dataset, or none and `overLimit`
  // when it holds more than `limit`.
  readonly load: (
    kind: RunOutlineKind,
    bbox: BBox,
    signal: AbortSignal,
  ) => Promise<ElementBatch>
}

// What the group shows of the match for the current preview.
export type SegmentComparison =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly agreement: SegmentAgreement }
  | { readonly kind: 'over-limit'; readonly count?: number }
  | { readonly kind: 'error'; readonly message: string; readonly action: string }

// The box of the dataset a region at a level covers: its corners through the
// image's placement, which may turn it.
export function regionDataBox(
  rect: PixelRect,
  level: RegionLevel,
  frame: ImagePixelFrame,
): BBox {
  const corners = [
    [rect.x0, rect.y0],
    [rect.x1, rect.y0],
    [rect.x1, rect.y1],
    [rect.x0, rect.y1],
  ].map(([x = 0, y = 0]) => imagePixelToData(frame, x * level.scaleX, y * level.scaleY))

  return {
    minX: micrometers(Math.min(...corners.map((point) => point.x))),
    maxX: micrometers(Math.max(...corners.map((point) => point.x))),
    minY: micrometers(Math.min(...corners.map((point) => point.y))),
    maxY: micrometers(Math.max(...corners.map((point) => point.y))),
  }
}

// The outlines' rings in the region's level pixels (vertex coordinates from
// its corner), each polygon's outer rings under one cell. Outlines other
// than polygons (spots, grid bins) have no pixels to match and are left out.
export function referenceOutlinesFor(
  elements: readonly SpatialElement[],
  rect: PixelRect,
  level: RegionLevel,
  frame: ImagePixelFrame,
): ReferenceOutlines {
  const coords: number[] = []
  const ringOffsets = [0]
  const ringCells: number[] = []
  let cell = 0

  for (const element of elements) {
    const { geometry } = element

    if (geometry.kind !== 'polygon') continue

    const rings =
      geometry.parts === undefined
        ? geometry.rings.slice(0, 1)
        : geometry.parts.flatMap((part) => part.slice(0, 1))
    let added = false

    for (const ring of rings) {
      if (ring.length < 3) continue

      for (const point of ring) {
        const pixel = dataToImagePixel(frame, point)
        coords.push(pixel.x / level.scaleX - rect.x0, pixel.y / level.scaleY - rect.y0)
      }

      ringOffsets.push(coords.length)
      ringCells.push(cell)
      added = true
    }

    if (added) cell += 1
  }

  return {
    ringOffsets: Uint32Array.from(ringOffsets),
    ringCells: Uint32Array.from(ringCells),
    coords: Float64Array.from(coords),
  }
}

// "298 run cells · 271 matched at IoU ≥ 0.5 · F1 0.89 · median IoU 0.81 ·
// 6 split, 4 merged".
export function agreementSummary(
  agreement: SegmentAgreement,
  kind: RunOutlineKind,
): string {
  const noun =
    kind === 'cells'
      ? agreement.referenceCells === 1
        ? 'run cell'
        : 'run cells'
      : agreement.referenceCells === 1
        ? 'run nucleus'
        : 'run nuclei'

  return [
    `${agreement.referenceCells.toLocaleString()} ${noun}`,
    `${agreement.matched.toLocaleString()} matched at IoU ≥ ${AGREEMENT_MATCH_IOU.toString()}`,
    `F1 ${agreement.f1.toFixed(2)}`,
    `median IoU ${agreement.medianIou.toFixed(2)}`,
    `${agreement.split.toLocaleString()} split, ${agreement.merged.toLocaleString()} merged`,
  ].join(' · ')
}

// Why the run's outlines could not be read, with what to check, as the
// view's own outline reads say it (a11y-ui review ISS-189).
export function comparisonError(
  kind: RunOutlineKind,
  cause: unknown,
): { readonly message: string; readonly action: string } {
  const error = createStructuredLoadError(
    kind === 'cells' ? 'Cell boundaries' : 'Nucleus boundaries',
    cause,
  )

  return {
    message: `${error.title}: ${error.message.replace(/\.$/, '')}`,
    action: error.action,
  }
}

// Why the run's outlines were not matched, for a region holding too many.
export function overLimitMessage(
  count: number | undefined,
  limit: number,
  kind: RunOutlineKind,
): string {
  const noun = kind === 'cells' ? 'cells' : 'nuclei'
  const held =
    count === undefined
      ? `more of the run's ${noun} than`
      : `${count.toLocaleString()} of the run's ${noun}, over`

  return `The region holds ${held} the boundary limit of ${limit.toLocaleString()}, so they are not matched. Choose a smaller region, or raise Boundary limit in Settings.`
}
