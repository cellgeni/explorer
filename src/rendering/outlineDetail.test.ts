import { describe, expect, it } from 'vitest'
import {
  outlineDetailLevel,
  outlineDetailTolerance,
  outlineRingVertexCount,
  ringTriangleIndices,
  simplifiedOutlineRings,
  simplifyClosedRings,
  type OutlineRings,
} from './outlineDetail'

// Closed rings packed as x, y, z, as closedBoundaryRings packs outlines.
function packRings(rings: readonly (readonly [number, number][])[]): OutlineRings {
  const positions: number[] = []
  const startIndices = [0]

  for (const ring of rings) {
    for (const [x, y] of [...ring, ring[0]!]) positions.push(x, y, 0)
    startIndices.push(positions.length / 3)
  }

  return {
    positions: Float32Array.from(positions),
    startIndices: Uint32Array.from(startIndices),
  }
}

function ringPoints(rings: OutlineRings, ring: number): [number, number][] {
  const points: [number, number][] = []
  for (
    let vertex = rings.startIndices[ring]!;
    vertex < rings.startIndices[ring + 1]!;
    vertex += 1
  ) {
    points.push([rings.positions[vertex * 3]!, rings.positions[vertex * 3 + 1]!])
  }
  return points
}

function circle(cx: number, cy: number, radius: number, corners: number) {
  return Array.from({ length: corners }, (_, corner): [number, number] => {
    const angle = (corner / corners) * Math.PI * 2
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]
  })
}

function distanceToSegment(
  [px, py]: [number, number],
  [ax, ay]: [number, number],
  [bx, by]: [number, number],
) {
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function distanceToRing(point: [number, number], ring: [number, number][]) {
  let nearest = Infinity
  for (let index = 1; index < ring.length; index += 1) {
    nearest = Math.min(nearest, distanceToSegment(point, ring[index - 1]!, ring[index]!))
  }
  return nearest
}

describe('outline detail levels', () => {
  it('buckets zooms by half levels', () => {
    expect(outlineDetailLevel(-0.754)).toBe(-1)
    expect(outlineDetailLevel(-0.5)).toBe(-0.5)
    expect(outlineDetailLevel(-0.25)).toBe(-0.5)
    expect(outlineDetailLevel(1.99)).toBe(1.5)
  })

  it('keeps every zoom of a level within half a pixel', () => {
    for (const zoom of [-2, -1.6, -0.754, 0, 0.49, 3.3]) {
      const tolerance = outlineDetailTolerance(outlineDetailLevel(zoom))
      // World units times pixels per unit.
      expect(tolerance * 2 ** zoom).toBeLessThanOrEqual(0.5)
      expect(tolerance * 2 ** zoom).toBeGreaterThan(0.25)
    }
    expect(outlineDetailTolerance(0, 4)).toBeCloseTo(outlineDetailTolerance(0) / 4)
  })
})

describe('simplifyClosedRings', () => {
  it('keeps every vertex within the tolerance of the simplified ring', () => {
    const rings = packRings([circle(0, 0, 10, 24), circle(50, 20, 4, 48)])
    const simplified = simplifyClosedRings(rings, 0.5)

    expect(simplified.startIndices).toHaveLength(3)
    expect(outlineRingVertexCount(simplified)).toBeLessThan(outlineRingVertexCount(rings))

    for (const ring of [0, 1]) {
      const kept = ringPoints(simplified, ring)
      // Closed, starting at the ring's first vertex.
      expect(kept[0]).toEqual(kept.at(-1))
      expect(kept[0]).toEqual(ringPoints(rings, ring)[0])
      for (const point of ringPoints(rings, ring)) {
        expect(distanceToRing(point, kept)).toBeLessThanOrEqual(0.5 + 1e-5)
      }
    }
  })

  it('leaves rings within the tolerance alone at zero tolerance', () => {
    const rings = packRings([circle(0, 0, 10, 24)])
    const simplified = simplifyClosedRings(rings, 0)

    expect([...simplified.positions]).toEqual([...rings.positions])
    expect([...simplified.startIndices]).toEqual([...rings.startIndices])
  })

  it('keeps at least a triangle of a ring smaller than the tolerance', () => {
    const rings = packRings([
      circle(0, 0, 1, 24),
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    ])
    const simplified = simplifyClosedRings(rings, 5)

    // Three corners and the closing vertex.
    expect(ringPoints(simplified, 0)).toHaveLength(4)
    expect(ringPoints(simplified, 1)).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ])
    expect(ringTriangleIndices(simplified)).toHaveLength(6)
  })

  it('keeps each vertex z', () => {
    const rings = packRings([circle(0, 0, 10, 12)])
    const positions = rings.positions.slice()
    for (let vertex = 0; vertex < positions.length / 3; vertex += 1)
      positions[vertex * 3 + 2] = 7
    const simplified = simplifyClosedRings({ ...rings, positions }, 2)

    for (let vertex = 0; vertex < simplified.positions.length / 3; vertex += 1) {
      expect(simplified.positions[vertex * 3 + 2]).toBe(7)
    }
  })
})

describe('simplifiedOutlineRings', () => {
  it('cuts each simplified ring into triangles that index its own vertices', () => {
    const rings = packRings([circle(0, 0, 10, 24), circle(30, 0, 10, 24)])
    const simplified = simplifiedOutlineRings(rings, 0.5)
    const secondStart = simplified.startIndices[1]!

    expect(simplified.indices.length % 3).toBe(0)
    // n corners make n - 2 triangles.
    const corners = (ring: number) =>
      simplified.startIndices[ring + 1]! - simplified.startIndices[ring]! - 1
    expect(simplified.indices.length).toBe((corners(0) - 2 + (corners(1) - 2)) * 3)
    expect(Math.max(...simplified.indices.slice(0, (corners(0) - 2) * 3))).toBeLessThan(
      secondStart,
    )
    expect(
      Math.min(...simplified.indices.slice((corners(0) - 2) * 3)),
    ).toBeGreaterThanOrEqual(secondStart)
  })
})
