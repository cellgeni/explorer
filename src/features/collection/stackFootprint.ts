import type { OrbitViewState } from '@deck.gl/core'
import type { PreviewBounds } from './collectionPreviewData'
import { SECTION_STACK_VIEW } from './sectionStackLayers'

// The part of a section the camera sees, for reading its outlines and
// transcripts: the screen's corners cast onto the section's plane, in the
// section's own coordinates (the dataset's, y down). The plane is found
// through the section's model matrix, so a placement that moves or turns the
// section in x and y is followed.

export interface StackViewSize {
  readonly width: number
  readonly height: number
}

// The box of the section in view, within `within` (the section's cells'
// bounds). A view that reaches the plane in front of the camera only in part
// (looking along it, or past its horizon) sees as much of it as could be
// seen: all of `within`. Null when nothing of `within` is in view, as when
// the camera has passed the plane.
export function sectionFootprint(
  viewState: OrbitViewState,
  size: StackViewSize,
  modelMatrix: Float32Array,
  within: PreviewBounds,
): PreviewBounds | null {
  if (!(size.width > 0 && size.height > 0)) return within

  const viewport = SECTION_STACK_VIEW.makeViewport({
    width: size.width,
    height: size.height,
    viewState,
  })
  if (viewport === null) return within
  const planeZ = modelMatrix[14] ?? 0
  const corners = [
    [0, 0],
    [size.width, 0],
    [size.width, size.height],
    [0, size.height],
  ] as const
  const inverse = placementInverse(modelMatrix)
  if (inverse === null) return within

  // The rays through the screen's corners, and where each meets the plane.
  const rays = corners.map(([x, y]) => {
    const near = viewport.unproject([x, y, 0])
    const far = viewport.unproject([x, y, 1])
    const along = (planeZ - (near[2] ?? 0)) / ((far[2] ?? 0) - (near[2] ?? 0))

    return {
      along,
      sceneX: (near[0] ?? 0) + along * ((far[0] ?? 0) - (near[0] ?? 0)),
      sceneY: (near[1] ?? 0) + along * ((far[1] ?? 0) - (near[1] ?? 0)),
    }
  })
  const reached = rays.filter(
    ({ along, sceneX, sceneY }) =>
      along > 0 && Number.isFinite(sceneX) && Number.isFinite(sceneY),
  )

  // A plane behind the camera, as when it is zoomed in between sections, is
  // not in view. One reached by some rays only is seen to its horizon.
  if (reached.length === 0 && rays.every(({ along }) => !(along > 0))) return null
  if (reached.length < rays.length) return within

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  for (const { sceneX, sceneY } of reached) {
    const [deckX, deckY] = inverse(sceneX, sceneY)
    // The dataset's y runs down; deck.gl's is its negative.
    minX = Math.min(minX, deckX)
    maxX = Math.max(maxX, deckX)
    minY = Math.min(minY, -deckY)
    maxY = Math.max(maxY, -deckY)
  }

  const box = {
    minX: Math.max(minX, within.minX),
    maxX: Math.min(maxX, within.maxX),
    minY: Math.max(minY, within.minY),
    maxY: Math.min(maxY, within.maxY),
  }

  return box.minX <= box.maxX && box.minY <= box.maxY ? box : null
}

// The scene's x and y back to the section's deck coordinates, from the x and
// y part of its column-major model matrix; null when that part cannot be
// inverted.
function placementInverse(
  matrix: Float32Array,
): ((x: number, y: number) => readonly [number, number]) | null {
  const [a = 1, b = 0, , , c = 0, d = 1, , , , , , , tx = 0, ty = 0] = matrix
  const determinant = a * d - c * b

  if (!(Math.abs(determinant) > 1e-12)) return null

  return (x, y) => [
    (d * (x - tx) - c * (y - ty)) / determinant,
    (-b * (x - tx) + a * (y - ty)) / determinant,
  ]
}
