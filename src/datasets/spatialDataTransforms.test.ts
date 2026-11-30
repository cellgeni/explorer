import { describe, expect, it } from 'vitest'
import {
  affineTurn,
  applyAffine,
  axisPermutingAffine,
  describeAffineTurn,
  isInvertibleAffine,
  planarTransformFromAffine,
  readElementCoordinateTransforms,
  scaleAffine,
  transformationToAffine,
} from './spatialDataTransforms'

const XY = { name: 'xy', axes: [{ name: 'x' }, { name: 'y' }] }
const CYX = { name: 'cyx', axes: [{ name: 'c' }, { name: 'y' }, { name: 'x' }] }

describe('SpatialData coordinate transformations', () => {
  it('maps scale and translation vectors by declared input axes', () => {
    expect(
      transformationToAffine({ type: 'scale', scale: [1, 0.5, 0.25], input: CYX }, []),
    ).toEqual({ a: 0.25, b: 0, c: 0, d: 0, e: 0.5, f: 0 })
    expect(
      transformationToAffine({ type: 'translation', translation: [3, 4], input: XY }, []),
    ).toEqual({ a: 1, b: 0, c: 3, d: 0, e: 1, f: 4 })
  })

  it('composes sequences in order and reads affine matrices by axis name', () => {
    const sequence = transformationToAffine(
      {
        type: 'sequence',
        input: XY,
        output: { name: 'global', axes: XY.axes },
        transformations: [
          { type: 'scale', scale: [2, 2], input: XY, output: XY },
          { type: 'translation', translation: [10, 20], input: XY, output: XY },
        ],
      },
      [],
    )

    expect(applyAffine(sequence, 1, 1)).toEqual({ x: 12, y: 22 })

    const affine = transformationToAffine(
      {
        type: 'affine',
        input: CYX,
        output: { name: 'global', axes: CYX.axes },
        affine: [
          [1, 0, 0, 0],
          [0, 2, 0, 5],
          [0, 0, 3, 7],
          [0, 0, 0, 1],
        ],
      },
      [],
    )

    expect(affine).toEqual({ a: 3, b: 0, c: 7, d: 0, e: 2, f: 5 })
  })

  it('swaps axes for mapAxis transformations', () => {
    const affine = transformationToAffine(
      { type: 'mapAxis', mapAxis: { x: 'y', y: 'x' }, input: XY },
      [],
    )

    expect(applyAffine(affine, 1, 2)).toEqual({ x: 2, y: 1 })
  })

  it('reads per-coordinate-system transforms from images and shapes', () => {
    expect(
      readElementCoordinateTransforms({
        multiscales: [
          {
            coordinateTransformations: [
              { type: 'identity', input: CYX, output: { name: 'global' } },
              {
                type: 'scale',
                scale: [1, 0.1, 0.1],
                input: CYX,
                output: { name: 'downscaled' },
              },
            ],
          },
        ],
      }),
    ).toEqual([
      { coordinateSystem: 'global', affine: { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 } },
      {
        coordinateSystem: 'downscaled',
        affine: { a: 0.1, b: 0, c: 0, d: 0, e: 0.1, f: 0 },
      },
    ])

    expect(
      readElementCoordinateTransforms({
        coordinateTransformations: [
          { type: 'scale', scale: [2, 3], input: XY, output: { name: 'global' } },
        ],
      }),
    ).toEqual([
      { coordinateSystem: 'global', affine: { a: 2, b: 0, c: 0, d: 0, e: 3, f: 0 } },
    ])
  })

  it('skips coordinate systems whose transformation is not planar', () => {
    expect(
      readElementCoordinateTransforms({
        coordinateTransformations: [
          { type: 'byDimension', input: XY, output: { name: 'unsupported' } },
          { type: 'identity', input: XY, output: { name: 'global' } },
        ],
      }).map((transform) => transform.coordinateSystem),
    ).toEqual(['global'])
  })

  it('keeps flips and axis swaps, and drops negligible turns', () => {
    // STHELAR bone marrow `he`: input (c, y, x), output (c, x, y), an x/y swap
    // and flip with a 1.9e-5 rad registration turn.
    const he = transformationToAffine(
      {
        type: 'affine',
        input: CYX,
        output: { name: 'global', axes: [{ name: 'c' }, { name: 'x' }, { name: 'y' }] },
        affine: [
          [1, 0, 0, 0],
          [0, 1.288078013016111, -2.44257565353962e-5, -71.74741989665199],
          [0, -2.44257565353962e-5, -1.288078013016111, 15558.932913935298],
        ],
      },
      [],
    )

    expect(axisPermutingAffine(he)).toEqual({
      a: 0,
      b: 1.288078013016111,
      c: -71.74741989665199,
      d: -1.288078013016111,
      e: 0,
      f: 15558.932913935298,
    })
    expect(axisPermutingAffine({ a: -2, b: 0, c: 5, d: 0, e: 3, f: 0 })).toEqual({
      a: -2,
      b: 0,
      c: 5,
      d: 0,
      e: 3,
      f: 0,
    })
    // 45° and a shear are not axis-aligned, so they are drawn turned.
    expect(
      axisPermutingAffine({
        a: Math.SQRT1_2,
        b: -Math.SQRT1_2,
        c: 0,
        d: Math.SQRT1_2,
        e: Math.SQRT1_2,
        f: 0,
      }),
    ).toBeNull()
    expect(axisPermutingAffine({ a: 1, b: 0.01, c: 0, d: 0, e: 1, f: 0 })).toBeNull()
  })

  describe('turned and sheared affines', () => {
    const rotation = (degrees: number, scale = 1) => {
      const angle = (degrees * Math.PI) / 180

      return {
        a: scale * Math.cos(angle),
        b: -scale * Math.sin(angle),
        c: 10,
        d: scale * Math.sin(angle),
        e: scale * Math.cos(angle),
        f: 20,
      }
    }

    it('reads a rotation matrix of an element in a coordinate system', () => {
      // spatialdata's Rotate(30) on a 2 µm/px image, input (c, y, x).
      const affine = transformationToAffine(
        {
          type: 'affine',
          input: CYX,
          output: { name: 'global', axes: [{ name: 'c' }, { name: 'x' }, { name: 'y' }] },
          affine: [
            [1, 0, 0, 0],
            [0, -1, 1.7320508075688772, 10],
            [0, 1.7320508075688772, 1, 20],
          ],
        },
        [],
      )

      expect(affine).toEqual({
        a: 1.7320508075688772,
        b: -1,
        c: 10,
        d: 1,
        e: 1.7320508075688772,
        f: 20,
      })
      expect(affineTurn(affine)?.rotationDegrees).toBeCloseTo(30)
    })

    it('says how far an affine turns and shears, and whether it flips', () => {
      expect(affineTurn(rotation(30, 2))).toEqual({
        rotationDegrees: expect.closeTo(30, 9) as number,
        shearDegrees: expect.closeTo(0, 9) as number,
        mirrored: false,
      })
      expect(affineTurn(rotation(-120))?.rotationDegrees).toBeCloseTo(-120)
      // The y axis tilted 20° toward x: a shear, with no turn of the x axis.
      const angle = (20 * Math.PI) / 180
      const sheared = affineTurn({
        a: 1,
        b: Math.sin(angle),
        c: 0,
        d: 0,
        e: Math.cos(angle),
        f: 0,
      })

      expect(sheared?.rotationDegrees).toBeCloseTo(0)
      expect(sheared?.shearDegrees).toBeCloseTo(-20)
      // Flipped about the x axis: y runs the other way.
      const flipped = affineTurn({ a: 0.8, b: 0.6, c: 0, d: 0.6, e: -0.8, f: 0 })

      expect(flipped?.mirrored).toBe(true)
      expect(flipped?.rotationDegrees).toBeCloseTo(36.87, 2)
      expect(flipped?.shearDegrees).toBeCloseTo(0)
    })

    it('has no turn for what axis-aligned drawing covers', () => {
      expect(affineTurn({ a: 2, b: 0, c: 5, d: 0, e: -3, f: 0 })).toBeNull()
      // A swap and flip, with the 1.9e-5 rad registration turn of STHELAR.
      expect(
        affineTurn({
          a: -2.4e-5,
          b: 1.288,
          c: 0,
          d: -1.288,
          e: -2.4e-5,
          f: 0,
        }),
      ).toBeNull()
    })

    it('describes the turn for the activity log', () => {
      expect(describeAffineTurn(affineTurn(rotation(30)) ?? missingTurn())).toBe(
        'rotated 30° clockwise',
      )
      expect(describeAffineTurn(affineTurn(rotation(-12.34)) ?? missingTurn())).toBe(
        'rotated 12.3° counter-clockwise',
      )
      expect(
        describeAffineTurn({ rotationDegrees: 0, shearDegrees: -20, mirrored: false }),
      ).toBe('sheared 20°')
      expect(
        describeAffineTurn({ rotationDegrees: 90.04, shearDegrees: 2.5, mirrored: true }),
      ).toBe('rotated 90° clockwise, sheared 2.5°, mirrored')
    })

    it('tells an affine that can be undone from one that cannot', () => {
      expect(isInvertibleAffine(rotation(30, 0.5))).toBe(true)
      expect(isInvertibleAffine({ a: 1, b: 2, c: 0, d: 2, e: 4, f: 0 })).toBe(false)
      expect(isInvertibleAffine({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 })).toBe(false)
      expect(isInvertibleAffine({ a: 1, b: 0, c: Number.NaN, d: 0, e: 1, f: 0 })).toBe(
        false,
      )
    })
  })
})

function missingTurn(): never {
  throw new Error('Expected a turn.')
}

describe('placing an image by an affine', () => {
  it('scales an affine into micrometres, translation included', () => {
    const affine = { a: 0.5, b: 0, c: 20, d: 0, e: 0.5, f: 10 }

    expect(scaleAffine(affine, 1)).toBe(affine)
    expect(scaleAffine(affine, 1000)).toEqual({
      a: 500,
      b: 0,
      c: 20_000,
      d: 0,
      e: 500,
      f: 10_000,
    })
  })

  it('gives the loader a scale and translation, or a frame placement for a flip or swap', () => {
    expect(
      planarTransformFromAffine({ a: 0.5, b: 0, c: 20, d: 0, e: 0.25, f: 10 }),
    ).toEqual({
      scaleX: 0.5,
      scaleY: 0.25,
      translateX: 20,
      translateY: 10,
    })
    // x = 0.5 * y_px + 10, y = -0.5 * x_px + 60: the scale stays in the loader.
    expect(
      planarTransformFromAffine({ a: 0, b: 0.5, c: 10, d: -0.5, e: 0, f: 60 }),
    ).toEqual({
      scaleX: 0.5,
      scaleY: 0.5,
      translateX: 0,
      translateY: 0,
      placement: { a: 0, b: 1, c: 10, d: -1, e: 0, f: 60 },
    })
  })
})
