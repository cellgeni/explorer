import { describe, expect, it } from 'vitest'
import { SECTION_STACK_VIEW } from './sectionStackLayers'
import { deckMatrix } from './sectionTransform'
import { stackImageOrder } from './stackImageOrder'

const SIZE = { width: 800, height: 600 }
// Three sections' planes at depths 0, 10 and 20, and one without a plane.
const PLANES = [
  deckMatrix(null, { shiftZ: 0 }),
  deckMatrix(null, { shiftZ: 10 }),
  null,
  deckMatrix(null, { shiftZ: 20 }),
]
const view = (rotationOrbit: number, rotationX = 30) => ({
  target: [0, 0, 10] as [number, number, number],
  zoom: 2,
  rotationX,
  rotationOrbit,
})

describe('the order the stack draws its images in', () => {
  it('draws the plane farthest from the camera first, from either side of the stack', () => {
    // Seen from the side of the deepest section, the shallowest is farthest.
    const front = stackImageOrder(view(0), SIZE, PLANES)
    // Turned half a turn about the stack, the other way round.
    const back = stackImageOrder(view(180), SIZE, PLANES)

    expect(new Set([front.join(), back.join()])).toEqual(new Set(['0,1,3', '3,1,0']))
    expect(back).toEqual([...front].reverse())

    // Each plane's middle as the screen's depth buffer has it: the order goes
    // from the farthest to the nearest.
    for (const [rotationOrbit, order] of [
      [0, front],
      [180, back],
    ] as const) {
      const viewport = SECTION_STACK_VIEW.makeViewport({
        ...SIZE,
        viewState: view(rotationOrbit),
      })
      const depths = order.map(
        (index) => viewport?.project([0, 0, PLANES[index]?.[14] ?? 0])[2] ?? Number.NaN,
      )
      expect(depths).toEqual([...depths].sort((first, second) => second - first))
    }
  })

  it('keeps section order without a size to place the camera', () => {
    expect(stackImageOrder(view(180), { width: 0, height: 0 }, PLANES)).toEqual([0, 1, 3])
  })
})
