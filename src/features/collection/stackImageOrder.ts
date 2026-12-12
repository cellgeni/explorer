import type { OrbitViewState } from '@deck.gl/core'
import { SECTION_STACK_VIEW } from './sectionStackLayers'
import type { StackViewSize } from './stackFootprint'

// The order the stack draws its sections' image planes in (plan 24): the
// farthest from the camera first. Each plane is translucent and writes no
// depth, so it is blended over whatever was drawn before it; drawn in section
// order, the planes looked right from one side of the stack only. The planes
// are parallel, each at its model matrix's depth, so the farthest is the one
// whose depth is furthest from the camera's.

// Section indices, farthest plane first; sections without a plane are left
// out. Equal distances keep section order.
export function stackImageOrder(
  viewState: OrbitViewState,
  size: StackViewSize,
  modelMatrices: readonly (Float32Array | null)[],
): readonly number[] {
  const cameraZ = stackCameraZ(viewState, size)
  const planes = modelMatrices.flatMap((matrix, index) =>
    matrix === null ? [] : [{ index, z: matrix[14] ?? 0 }],
  )
  if (cameraZ === null) return planes.map(({ index }) => index)

  return planes
    .map(({ index, z }) => ({ index, distance: Math.abs(cameraZ - z) }))
    .sort(
      (first, second) => second.distance - first.distance || first.index - second.index,
    )
    .map(({ index }) => index)
}

// The camera's depth: where the ray through the middle of the screen starts,
// on the near plane, a hair in front of the camera. Null without a size to
// make the viewport.
function stackCameraZ(viewState: OrbitViewState, size: StackViewSize): number | null {
  if (!(size.width > 0 && size.height > 0)) return null

  const viewport = SECTION_STACK_VIEW.makeViewport({
    width: size.width,
    height: size.height,
    viewState,
  })
  const z = viewport?.unproject([size.width / 2, size.height / 2, 0])[2]

  return z === undefined || !Number.isFinite(z) ? null : z
}
