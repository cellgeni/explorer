import type { LinkedViewState } from '../../components/linkedView'
import {
  affineScale,
  applyAffine,
  composeAffine,
  type Affine2D,
} from '../../datasets/spatialDataTransforms'
import type { PreviewBounds } from './collectionPreviewData'

// A collection entry's `transform` as the viewer uses it: a 2D affine from
// the section's own coordinates (micrometres, x right and y down as the viewer
// reads them) into its coordinate system's shared frame. Sections of one
// coordinate system are registered in that frame, so the 3D stack places each
// by its transform, and a panel beside the main view draws a registered
// section in the open dataset's coordinates. A dataset opened alone is never
// transformed.

// The affine that undoes `affine`; null when it flattens the plane, which the
// collection parser refuses.
export function inverseAffine(affine: Affine2D): Affine2D | null {
  const determinant = affine.a * affine.e - affine.b * affine.d
  if (!Number.isFinite(determinant) || determinant === 0) return null

  return {
    a: affine.e / determinant,
    b: negated(affine.b / determinant),
    c: (affine.b * affine.f - affine.e * affine.c) / determinant,
    d: negated(affine.d / determinant),
    e: affine.a / determinant,
    f: (affine.d * affine.c - affine.a * affine.f) / determinant,
  }
}

function sameAffine(first: Affine2D, second: Affine2D): boolean {
  return (
    first.a === second.a &&
    first.b === second.b &&
    first.c === second.c &&
    first.d === second.d &&
    first.e === second.e &&
    first.f === second.f
  )
}

// What takes coordinates read in one registered section to those of another:
// `from`'s transform, then the inverse of `to`'s. Null when they come to the
// same place, so a collection without transforms is left exactly as it is.
export function relativeAffine(
  from: Affine2D | undefined,
  to: Affine2D | undefined,
): Affine2D | null {
  if (from === to) return null
  if (from !== undefined && to !== undefined && sameAffine(from, to)) return null

  const inverse = to === undefined ? null : inverseAffine(to)
  if (to !== undefined && inverse === null) return null
  if (from === undefined) return inverse

  return inverse === null ? from : composeAffine(inverse, from)
}

// The box of a section's cells once placed. A turn or shear gives the box of
// the placed rectangle, which holds the cells but can be larger than theirs.
export function placedBounds(
  bounds: PreviewBounds,
  transform: Affine2D | null | undefined,
): PreviewBounds {
  if (transform === null || transform === undefined) return bounds

  const corners = [
    applyAffine(transform, bounds.minX, bounds.minY),
    applyAffine(transform, bounds.maxX, bounds.minY),
    applyAffine(transform, bounds.minX, bounds.maxY),
    applyAffine(transform, bounds.maxX, bounds.maxY),
  ]
  const xs = corners.map((corner) => corner.x)
  const ys = corners.map((corner) => corner.y)

  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  }
}

// A transform of data coordinates as it acts on deck.gl's, where y is the
// data's negated: the 2 by 2 part and the translation of a column-major 4 by
// 4 matrix (z is left alone), with a z scale and shift for the stack.
export function deckMatrix(
  transform: Affine2D | null | undefined,
  options: {
    readonly shiftX?: number
    readonly shiftY?: number
    readonly scaleZ?: number
    readonly shiftZ?: number
  } = {},
): Float32Array {
  const { a, b, c, d, e, f } = transform ?? { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }
  const { shiftX = 0, shiftY = 0, scaleZ = 1, shiftZ = 0 } = options

  // prettier-ignore
  return Float32Array.of(
    a, negated(d), 0, 0,
    negated(b), e, 0, 0,
    0, 0, scaleZ, 0,
    c + shiftX, negated(f) + shiftY, shiftZ, 1,
  )
}

// Without writing -0 where a matrix has 0.
function negated(value: number): number {
  return 0 - value
}

// A linked view, which is in deck.gl's coordinates, as another section's
// coordinates show the same place: its target moved by the affine and its
// zoom changed by the scale, a micrometre of the first being that many of
// the second.
export function convertedView(
  view: LinkedViewState,
  transform: Affine2D | null,
): LinkedViewState {
  if (transform === null) return view

  const target = applyAffine(transform, view.target[0], -view.target[1])
  const scale = affineScale(transform)

  return {
    target: [target.x, -target.y],
    zoom: scale > 0 ? view.zoom - Math.log2(scale) : view.zoom,
  }
}

// A panel's zoom as a placed section's own coordinates take it: a placement
// that draws a micrometre of the section larger zooms its coordinates in by
// as much, the inverse of convertedView's change.
export function sectionZoom(zoom: number, placement: Affine2D | null): number {
  const scale = placement === null ? 1 : affineScale(placement)

  return scale > 0 && Number.isFinite(scale) ? zoom + Math.log2(scale) : zoom
}
