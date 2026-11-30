import type { OrbitViewState } from '@deck.gl/core'
import { describe, expect, it } from 'vitest'
import { deckMatrix } from './sectionTransform'
import { sectionFootprint } from './stackFootprint'

const SIZE = { width: 100, height: 80 }
const WHOLE = { minX: -1e6, maxX: 1e6, minY: -1e6, maxY: 1e6 }
// Column-major: a section's x and y as they are, its plane at scene z.
function placed(z = 0, offsetX = 0, offsetY = 0): Float32Array {
  // prettier-ignore
  return Float32Array.of(
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    offsetX, offsetY, z, 1,
  )
}
// Looking straight along the stack, as the 2D view does, zoom 0: a pixel is a
// micrometre at the target.
const ALONG: OrbitViewState = {
  target: [0, 0, 0],
  zoom: 0,
  rotationX: 0,
  rotationOrbit: 0,
}

function rounded(box: ReturnType<typeof sectionFootprint>) {
  return box === null
    ? null
    : [box.minX, box.maxX, box.minY, box.maxY].map((value) => Math.round(value))
}

describe('sectionFootprint', () => {
  it('is the part of the plane the screen shows, in the dataset’s y, which runs down', () => {
    // 100 × 80 µm around the target.
    expect(rounded(sectionFootprint(ALONG, SIZE, placed(), WHOLE))).toEqual([
      -50, 50, -40, 40,
    ])
    // Panned up the screen, the part in view moves up it: to smaller y.
    const panned = { ...ALONG, target: [10, 30, 0] as [number, number, number] }
    expect(rounded(sectionFootprint(panned, SIZE, placed(), WHOLE))).toEqual([
      -40, 60, -70, 10,
    ])
  })

  it('halves as the camera zooms in by a step', () => {
    expect(
      rounded(sectionFootprint({ ...ALONG, zoom: 1 }, SIZE, placed(), WHOLE)),
    ).toEqual([-25, 25, -20, 20])
  })

  it('sees more of a section the farther it lies, as a camera in perspective does', () => {
    const near = sectionFootprint(ALONG, SIZE, placed(0), WHOLE)
    const far = sectionFootprint(ALONG, SIZE, placed(-100), WHOLE)

    expect(far?.maxX).toBeGreaterThan((near?.maxX ?? 0) * 2)
    expect(far?.maxY).toBeGreaterThan((near?.maxY ?? 0) * 2)
  })

  it('follows where the section is placed in the stack', () => {
    // The section is drawn 200 µm to the right of the stack's centre and 30
    // above it (deck y is up), so the centre of the view is at x −200 and y
    // 30 down in the section's own coordinates.
    const box = sectionFootprint(ALONG, SIZE, placed(0, 200, 30), WHOLE)

    expect(rounded(box)).toEqual([-250, -150, -10, 70])
  })

  it('follows a transform that turns the section, in its own coordinates', () => {
    // A quarter turn, x' = −y and y' = x in the data's coordinates, as a
    // collection `transform` gives the placement.
    const turned = deckMatrix({ a: 0, b: -1, c: 0, d: 1, e: 0, f: 0 })

    // The 100 × 80 µm the screen shows is 80 wide and 100 tall in the section.
    expect(rounded(sectionFootprint(ALONG, SIZE, turned, WHOLE))).toEqual([
      -40, 40, -50, 50,
    ])
    // Shifted by the transform and then by the stack's centring. The
    // section's point (46, 120) is at (10, 4) in the frame, which the
    // centring (−10 along x, +4 along deck y) puts at the camera's target:
    // the centre of the part in view.
    const moved = deckMatrix(
      { a: 0, b: -1, c: 130, d: 1, e: 0, f: -42 },
      { shiftX: -10, shiftY: 4 },
    )

    expect(rounded(sectionFootprint(ALONG, SIZE, moved, WHOLE))).toEqual([6, 86, 70, 170])
  })

  it('stays within the section’s cells, and is null where none is in view', () => {
    const cells = { minX: 0, maxX: 20, minY: -10, maxY: 100 }

    expect(rounded(sectionFootprint(ALONG, SIZE, placed(), cells))).toEqual([
      0, 20, -10, 40,
    ])
    expect(
      sectionFootprint(ALONG, SIZE, placed(), { ...cells, minX: 500, maxX: 600 }),
    ).toBeNull()
  })

  it('is empty for a section the camera has passed, behind it', () => {
    // The camera sits about 70 µm in front of the target at this zoom: a
    // section 100 µm nearer than the target is behind it.
    expect(sectionFootprint(ALONG, SIZE, placed(100), WHOLE)).toBeNull()
  })

  it('sees all of a plane it reaches only in part, looking past its horizon', () => {
    // Tilted this far, the screen's upper corners look beyond the plane.
    const tilted = { ...ALONG, rotationX: 60, rotationOrbit: 30 }

    expect(sectionFootprint(tilted, SIZE, placed(), WHOLE)).toBe(WHOLE)
  })

  it('has no view to cast before the window is measured', () => {
    expect(sectionFootprint(ALONG, { width: 0, height: 0 }, placed(), WHOLE)).toBe(WHOLE)
  })
})
