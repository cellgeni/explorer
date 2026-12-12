import { describe, expect, it } from 'vitest'
import {
  applyAffine,
  composeAffine,
  IDENTITY_AFFINE,
  type Affine2D,
} from '../../datasets/spatialDataTransforms'
import {
  convertedView,
  deckMatrix,
  inverseAffine,
  placedBounds,
  relativeAffine,
  sectionZoom,
} from './sectionTransform'

// A quarter of a turn, x' = -y and y' = x, then a shift of (500, 100).
const TURNED: Affine2D = { a: 0, b: -1, c: 500, d: 1, e: 0, f: 100 }
// Twice the size, then a shift of (10, 20).
const DOUBLED: Affine2D = { a: 2, b: 0, c: 10, d: 0, e: 2, f: 20 }

function point(affine: Affine2D, x: number, y: number): [number, number] {
  const { x: placedX, y: placedY } = applyAffine(affine, x, y)
  return [placedX, placedY]
}

describe('section transform', () => {
  it('inverts an affine, and not one that flattens the plane', () => {
    const inverse = inverseAffine(TURNED)

    expect(inverse).not.toBeNull()
    expect(point(inverse!, ...point(TURNED, 30, 70))).toEqual([30, 70])
    expect(composeAffine(inverse!, TURNED)).toEqual(IDENTITY_AFFINE)
    expect(inverseAffine({ a: 1, b: 2, c: 0, d: 2, e: 4, f: 0 })).toBeNull()
    expect(inverseAffine({ ...IDENTITY_AFFINE, a: Number.NaN })).toBeNull()
  })

  it('takes coordinates from one registered section to another', () => {
    const change = relativeAffine(TURNED, DOUBLED)

    // (30, 70) of the turned section lies at (430, 130) in the frame; in the
    // doubled one's coordinates that is half of it, after its own shift.
    expect(point(TURNED, 30, 70)).toEqual([430, 130])
    expect(point(change!, 30, 70)).toEqual([210, 55])
    // Going back undoes it.
    expect(point(relativeAffine(DOUBLED, TURNED)!, 210, 55)).toEqual([30, 70])
    // A section without a transform is already in the frame.
    expect(relativeAffine(undefined, TURNED)).toEqual(inverseAffine(TURNED))
    expect(relativeAffine(TURNED, undefined)).toBe(TURNED)
  })

  it('leaves sections that come to the same place exactly as they are', () => {
    expect(relativeAffine(undefined, undefined)).toBeNull()
    expect(relativeAffine(TURNED, TURNED)).toBeNull()
    // Two entries that spell one transform.
    expect(relativeAffine(TURNED, { ...TURNED })).toBeNull()
  })

  it('boxes a placed section by its corners', () => {
    const box = { minX: 0, maxX: 80, minY: 0, maxY: 100 }

    expect(placedBounds(box, null)).toBe(box)
    expect(placedBounds(box, undefined)).toBe(box)
    expect(placedBounds(box, TURNED)).toEqual({
      minX: 400,
      maxX: 500,
      minY: 100,
      maxY: 180,
    })
    // A flip about x = 40 puts the box where it was.
    expect(placedBounds(box, { a: -1, b: 0, c: 80, d: 0, e: 1, f: 0 })).toEqual(box)
    // A turn by a tilt gives the box of the turned rectangle.
    const tilted = placedBounds(box, {
      a: Math.SQRT1_2,
      b: -Math.SQRT1_2,
      c: 0,
      d: Math.SQRT1_2,
      e: Math.SQRT1_2,
      f: 0,
    })
    expect(tilted.minX).toBeCloseTo(-100 * Math.SQRT1_2)
    expect(tilted.maxX).toBeCloseTo(80 * Math.SQRT1_2)
    expect(tilted.maxY).toBeCloseTo(180 * Math.SQRT1_2)
  })

  describe('as a deck.gl matrix', () => {
    // Points are drawn at (x, -y), so the matrix acts on that.
    const draw = (matrix: Float32Array, x: number, y: number) => [
      matrix[0]! * x + matrix[4]! * -y + matrix[12]!,
      matrix[1]! * x + matrix[5]! * -y + matrix[13]!,
    ]

    it('is the identity without a transform, with no negative zeros', () => {
      expect([...deckMatrix(null)]).toEqual([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
      ])
      expect(Object.is(deckMatrix(undefined)[1], 0)).toBe(true)
      expect(Object.is(deckMatrix(IDENTITY_AFFINE)[13], 0)).toBe(true)
    })

    it('places a drawn point where the transform puts the data point', () => {
      for (const affine of [TURNED, DOUBLED, { a: -1, b: 0, c: 80, d: 0, e: 1, f: 0 }]) {
        const [x, y] = point(affine, 30, 70)

        // The data's y is negated on the way in and out of deck.gl.
        expect(draw(deckMatrix(affine), 30, 70)).toEqual([x, -y])
      }
    })

    it('centres and stretches the stack by what it is given', () => {
      const matrix = deckMatrix(TURNED, {
        shiftX: -100,
        shiftY: 20,
        scaleZ: 4,
        shiftZ: -8,
      })

      expect(draw(matrix, 30, 70)).toEqual([330, -110])
      expect([...matrix.slice(8, 12)]).toEqual([0, 0, 4, 0])
      expect(matrix[14]).toBe(-8)
    })
  })

  it('shows the same place in another section’s coordinates', () => {
    // Deck.gl's y is the data's negated, and 2^zoom pixels cover a micrometre.
    const view = { target: [30, -70] as const, zoom: 1 }

    expect(convertedView(view, null)).toBe(view)
    expect(convertedView(view, TURNED)).toEqual({ target: [430, -130], zoom: 1 })
    // Each micrometre is two of the other section's, so the same pixels cover
    // twice the micrometres, one zoom level less.
    expect(convertedView(view, DOUBLED)).toEqual({ target: [70, -160], zoom: 0 })
    // Flipping and back is the same place.
    const flip: Affine2D = { a: -1, b: 0, c: 0, d: 0, e: 1, f: 0 }
    expect(convertedView(convertedView(view, flip), flip)).toEqual(view)
  })

  it('takes a panel’s zoom into a placed section’s own coordinates', () => {
    expect(sectionZoom(1, null)).toBe(1)
    // A micrometre of the section drawn as two of the panel's: a zoom level
    // further in, as convertedView's change undone.
    expect(sectionZoom(1, DOUBLED)).toBe(2)
    expect(sectionZoom(1, TURNED)).toBe(1)
    expect(
      sectionZoom(convertedView({ target: [0, 0], zoom: 3 }, DOUBLED).zoom, DOUBLED),
    ).toBe(3)
  })
})
