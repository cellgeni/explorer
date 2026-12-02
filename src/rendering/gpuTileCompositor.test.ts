import { describe, expect, it } from 'vitest'
import { micrometers, type BBox, type ImageFramePlacement } from '../data/coords'
import { bands, gpuTileCompositor, tileAffine } from './gpuTileCompositor'

function bounds(minX: number, minY: number, maxX: number, maxY: number): BBox {
  return {
    minX: micrometers(minX),
    minY: micrometers(minY),
    maxX: micrometers(maxX),
    maxY: micrometers(maxY),
  }
}

// Where the affine puts a tile's corner (u, v).
function at(affine: readonly number[], u: number, v: number): readonly [number, number] {
  const [m00 = 0, m01 = 0, m02 = 0, m10 = 0, m11 = 0, m12 = 0] = affine
  return [m00 * u + m01 * v + m02, m10 * u + m11 * v + m12]
}

describe('gpuTileCompositor', () => {
  it('is not available without WebGL2 on an OffscreenCanvas, as under jsdom', () => {
    expect(gpuTileCompositor()).toBeNull()
  })

  it('puts a tile where the 2D canvas did, its edges on whole CSS pixels', () => {
    // 2.5 CSS px per µm, a 200 x 100 view centred on (100, 200), and two
    // device pixels per CSS pixel.
    const view = {
      scale: 2.5,
      offsetX: 100 - 250,
      offsetY: 50 - 500,
      scaleX: 2,
      scaleY: 2,
    }
    const affine = tileAffine({ bounds: bounds(80.3, 190, 120.1, 210) }, undefined, view)

    // CSS 50.75 → 51 and 150.25 → 150; 25 and 75 stay.
    expect(at(affine, 0, 0)).toEqual([102, 50])
    expect(at(affine, 1, 1)).toEqual([300, 150])
  })

  it('puts neighbouring tiles edge to edge', () => {
    const view = {
      scale: 1.37,
      offsetX: 50 - 10.3 * 1.37,
      offsetY: 50,
      scaleX: 1,
      scaleY: 1,
    }
    const left = tileAffine({ bounds: bounds(0, 0, 10, 10) }, undefined, view)
    const right = tileAffine({ bounds: bounds(10, 0, 20, 10) }, undefined, view)

    expect(at(left, 1, 0)[0]).toBe(at(right, 0, 0)[0])
    expect(Number.isInteger(at(left, 1, 0)[0])).toBe(true)
  })

  it('turns the tile of a flipped image with swapped axes', () => {
    // As the 2D canvas test: the tile's top-left source pixel lands at the
    // bottom-left corner of its target, (100, 70) on a 200 x 100 view.
    const placement: ImageFramePlacement = {
      a: 0,
      b: 1,
      c: micrometers(100),
      d: -1,
      e: 0,
      f: micrometers(220),
    }
    const view = { scale: 1, offsetX: 0, offsetY: -150, scaleX: 1, scaleY: 1 }
    const affine = tileAffine({ bounds: bounds(0, 0, 40, 20) }, placement, view)

    expect(at(affine, 0, 0)).toEqual([100, 70])
    expect(at(affine, 1, 0)).toEqual([100, 30])
    expect(at(affine, 0, 1)).toEqual([120, 70])
  })

  it('does not snap a turned tile', () => {
    const turned: ImageFramePlacement = {
      a: 0.8,
      b: -0.6,
      c: micrometers(100.3),
      d: 0.6,
      e: 0.8,
      f: micrometers(150.2),
    }
    const view = { scale: 1, offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 }
    const affine = tileAffine({ bounds: bounds(0, 0, 40, 20) }, turned, view)

    expect(at(affine, 0, 0)[0]).toBeCloseTo(100.3)
    expect(at(affine, 0, 0)[1]).toBeCloseTo(150.2)
    expect(at(affine, 1, 0)[0]).toBeCloseTo(132.3)
    expect(at(affine, 1, 0)[1]).toBeCloseTo(174.2)
  })

  it('draws a large area in pieces the shared canvas can hold', () => {
    expect(bands({ x: 10, y: 20, width: 5000, height: 3000 }, 4096)).toEqual([
      { x: 10, y: 20, width: 4096, height: 3000 },
      { x: 4106, y: 20, width: 904, height: 3000 },
    ])
    expect(bands({ x: 0, y: 0, width: 300, height: 200 }, 4096)).toEqual([
      { x: 0, y: 0, width: 300, height: 200 },
    ])
  })
})
