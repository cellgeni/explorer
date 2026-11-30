import { describe, expect, it } from 'vitest'
import {
  outlineDetailLevel,
  outlineDetailTolerance,
  outlineRingVertexCount,
  outlineStartIndices,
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

type Point = [number, number]
type Ring = Point[]

function square(size: number, x = 0, y = 0): Ring {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ]
}

// Outlines packed with their groups, as closedBoundaryRings packs them: each
// outline is parts, and each part its outer ring and then its holes.
function packOutlines(outlines: readonly (readonly (readonly Ring[])[])[]): OutlineRings {
  const positions: number[] = []
  const startIndices = [0]
  const ringStarts = [0]
  const holes: number[] = []

  for (const outline of outlines) {
    for (const part of outline) {
      part.forEach((ring, index) => {
        for (const [x, y] of [...ring, ring[0]!]) positions.push(x, y, 0)
        startIndices.push(positions.length / 3)
        holes.push(index === 0 ? 0 : 1)
      })
    }
    ringStarts.push(holes.length)
  }

  return {
    positions: Float32Array.from(positions),
    startIndices: Uint32Array.from(startIndices),
    groups: { ringStarts: Uint32Array.from(ringStarts), holes: Uint8Array.from(holes) },
  }
}

// What the triangles cover, and whether any covers a point.
function triangleCoverage(rings: Pick<OutlineRings, 'positions'>, indices: Uint32Array) {
  let area = 0
  const triangles: [Point, Point, Point][] = []

  for (let corner = 0; corner < indices.length; corner += 3) {
    const [a, b, c] = [0, 1, 2].map((offset): Point => {
      const vertex = indices[corner + offset]!
      return [rings.positions[vertex * 3]!, rings.positions[vertex * 3 + 1]!]
    }) as [Point, Point, Point]
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2
    triangles.push([a, b, c])
  }

  const covers = ([px, py]: Point) =>
    triangles.some(([a, b, c]) => {
      const side = (p: Point, q: Point) =>
        (q[0] - p[0]) * (py - p[1]) - (q[1] - p[1]) * (px - p[0])
      const signs = [side(a, b), side(b, c), side(c, a)]
      return signs.every((value) => value >= 0) || signs.every((value) => value <= 0)
    })

  return { area, covers }
}

function packedRingArea(rings: OutlineRings, ring: number): number {
  const points = ringPoints(rings, ring)
  let twice = 0

  for (let index = 1; index < points.length; index += 1) {
    const [x0, y0] = points[index - 1]!
    const [x1, y1] = points[index]!
    twice += x0 * y1 - x1 * y0
  }

  return Math.abs(twice) / 2
}

describe('outlines of several rings', () => {
  it('starts each outline at its first ring', () => {
    const plain = packRings([square(2), square(3)])
    expect(outlineStartIndices(plain)).toBe(plain.startIndices)

    const grouped = packOutlines([
      [[square(10), square(3, 3, 3)]],
      [[square(2)], [square(4, 20, 0)]],
    ])
    // 5 + 5 vertices, then 5 + 5.
    expect([...outlineStartIndices(grouped)]).toEqual([0, 10, 20])
    expect([...grouped.startIndices]).toEqual([0, 5, 10, 15, 20])
  })

  it('cuts a part with holes as one polygon, leaving the holes clear', () => {
    const rings = packOutlines([
      [[square(2, 30, 0)]],
      [[square(10), square(3, 3, 3), square(2, 7, 7)]],
    ])
    const indices = ringTriangleIndices(rings)
    const { area, covers } = triangleCoverage(rings, indices)

    // 4, and 100 less the holes' 9 and 4.
    expect(area).toBeCloseTo(4 + 87, 4)
    expect(covers([4.5, 4.5])).toBe(false)
    expect(covers([8, 8])).toBe(false)
    expect(covers([1, 1])).toBe(true)
    expect(covers([6.5, 6.5])).toBe(true)
    expect(Math.max(...indices)).toBeLessThan(rings.positions.length / 3)
  })

  it('cuts every part of an outline, each with its own holes', () => {
    const rings = packOutlines([
      [
        [square(10), square(3, 3, 3)],
        [square(4, 20, 0), square(1, 21, 1)],
      ],
    ])
    const { area, covers } = triangleCoverage(rings, ringTriangleIndices(rings))

    expect(area).toBeCloseTo(100 - 9 + 16 - 1, 4)
    expect(covers([4.5, 4.5])).toBe(false)
    expect(covers([21.5, 1.5])).toBe(false)
    expect(covers([22.5, 3])).toBe(true)
    expect(covers([1, 5])).toBe(true)
  })

  it('cuts a hole whichever way it winds', () => {
    const hole = square(3, 3, 3)
    const rings = packOutlines([
      // The same way as the outer ring, and the other way.
      [[square(10), hole]],
      [
        [
          square(10, 30, 0),
          [...hole].reverse().map(([x, y]): [number, number] => [x + 30, y]),
        ],
      ],
    ])
    const { area, covers } = triangleCoverage(rings, ringTriangleIndices(rings))

    expect(area).toBeCloseTo(2 * (100 - 9), 4)
    expect(covers([4.5, 4.5])).toBe(false)
    expect(covers([34.5, 4.5])).toBe(false)
  })

  it('simplifies each ring and cuts the simplified rings', () => {
    const rings = packOutlines([
      [[circle(0, 0, 10, 48), circle(0, 0, 4, 24)]],
      [[circle(40, 0, 3, 24)]],
    ])
    const simplified = simplifiedOutlineRings(rings, 0.4)

    // Every ring stays, in the same order, with fewer vertices.
    expect(simplified.startIndices).toHaveLength(rings.startIndices.length)
    expect(outlineRingVertexCount(simplified)).toBeLessThan(outlineRingVertexCount(rings))
    for (const ring of [0, 1, 2]) {
      expect(ringPoints(simplified, ring).length).toBeLessThan(
        ringPoints(rings, ring).length,
      )
    }

    // The triangles cover the simplified outer ring less the simplified hole.
    const { area, covers } = triangleCoverage(simplified, simplified.indices)
    expect(area).toBeCloseTo(
      packedRingArea(simplified, 0) -
        packedRingArea(simplified, 1) +
        packedRingArea(simplified, 2),
      3,
    )
    expect(covers([0, 0])).toBe(false)
    expect(covers([7, 0])).toBe(true)
    expect(covers([40, 0])).toBe(true)
  })

  it('keeps a hole smaller than the tolerance as a triangle, still a hole', () => {
    const rings = packOutlines([[[square(10), circle(5, 5, 0.1, 12)]]])
    const simplified = simplifiedOutlineRings(rings, 1)

    expect(ringPoints(simplified, 1)).toHaveLength(4)
    expect(triangleCoverage(simplified, simplified.indices).area).toBeLessThan(100)
  })
})
