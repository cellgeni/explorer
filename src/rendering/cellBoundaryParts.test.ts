import type { GetPickingInfoParams, PickingInfo } from '@deck.gl/core'
import type { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import { describe, expect, it } from 'vitest'
import { micrometers, type DataPoint } from '../data/coords'
import type { SpatialElement } from '../datasets/spatialDataset'
import { boundaryArea, boundaryContains, boundaryRings } from './boundaryRings'
import {
  boundaryElementsToLayerData,
  cellBoundaryRings,
  createCellBoundaryLayerGeometry,
  simplifyCellBoundaryLayerGeometry,
} from './cellBoundaryRenderer'
import { createOverviewLayers, type CellBoundaryDatum } from './deckLayers'
import { ringTriangleIndices } from './outlineDetail'

type Ring = readonly (readonly [number, number, number])[]

// A closed square ring in deck coordinates.
function square(size: number, x = 0, y = 0): Ring {
  return [
    [x, y, 0],
    [x + size, y, 0],
    [x + size, y - size, 0],
    [x, y - size, 0],
    [x, y, 0],
  ]
}

function circle(radius: number, corners: number, cx = 0, cy = 0): Ring {
  return Array.from({ length: corners + 1 }, (_, corner) => {
    const angle = ((corner % corners) / corners) * Math.PI * 2
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), 0] as const
  })
}

const FILL = [32, 102, 83, 34] as const
const LINE = [246, 242, 232, 210] as const

function datum(
  id: string,
  parts: readonly (readonly Ring[])[],
  colors: { readonly fill?: readonly number[] } = {},
): CellBoundaryDatum {
  const [polygon] = parts[0] ?? [[]]
  const withParts = parts.length > 1 || (parts[0]?.length ?? 0) > 1

  return {
    id,
    polygon: polygon ?? [],
    ...(withParts ? { parts } : {}),
    fillColor: [...(colors.fill ?? FILL)] as [number, number, number, number],
    lineColor: [...LINE],
  }
}

// A triangle, a square with a hole, and a square with a hole beside a smaller
// square: 1, 2 and 3 rings.
const plain = datum('plain', [[square(5, 100, 0)]])
const holed = datum('holed', [[square(10), square(3, 3, -3)]], { fill: [200, 0, 0, 100] })
const multi = datum(
  'multi',
  [[square(10, 20, 0), square(3, 23, -3)], [square(2, 40, 0)]],
  { fill: [0, 0, 200, 100] },
)
const BOUNDARIES = [plain, holed, multi]

function triangleArea(positions: Float32Array, indices: Uint32Array): number {
  let area = 0

  for (let corner = 0; corner < indices.length; corner += 3) {
    const [a, b, c] = [0, 1, 2].map((offset) => indices[corner + offset]! * 3)
    area +=
      Math.abs(
        (positions[b!]! - positions[a!]!) * (positions[c! + 1]! - positions[a! + 1]!) -
          (positions[c!]! - positions[a!]!) * (positions[b! + 1]! - positions[a! + 1]!),
      ) / 2
  }

  return area
}

function layersOf(
  geometry: ReturnType<typeof createCellBoundaryLayerGeometry>,
  boundaries: readonly CellBoundaryDatum[] = BOUNDARIES,
) {
  const layers = createOverviewLayers([], boundaries, {
    cellBoundaryGeometry: geometry,
    cellBoundaryPickable: true,
    cellBoundaryFillEnabled: true,
  })
  const byId = (id: string) =>
    layers.find((layer) => (layer as { readonly id?: string } | null)?.id === id)

  return {
    fill: byId('cell-boundary-fills') as SolidPolygonLayer,
    path: byId('cell-boundary-paths') as PathLayer,
    hit: byId('cell-boundary-hit-areas') as SolidPolygonLayer,
  }
}

interface PackedData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly attributes: {
    readonly indices: { readonly value: Uint32Array }
    readonly getFillColor: { readonly value: Uint8Array }
    readonly getColor: { readonly value: Uint8Array }
  }
}

const dataOf = (layer: PathLayer | SolidPolygonLayer): PackedData =>
  layer.props.data as unknown as PackedData

describe('outlines with holes and several parts', () => {
  it('draws a path for every ring and fills each outline as one polygon', () => {
    const geometry = createCellBoundaryLayerGeometry(BOUNDARIES)

    // Rings: 1 + 2 + 3; outlines: 3. Vertices: 5 each.
    expect(geometry.pathLayerData.length).toBe(6)
    expect(Array.from(geometry.pathLayerData.startIndices)).toEqual([
      0, 5, 10, 15, 20, 25, 30,
    ])
    expect(geometry.fillLayerData.length).toBe(3)
    expect(Array.from(geometry.fillLayerData.startIndices)).toEqual([0, 5, 15, 30])
    expect(Array.from(geometry.groups?.ringStarts ?? [])).toEqual([0, 1, 3, 6])
    expect(Array.from(geometry.groups?.holes ?? [])).toEqual([0, 0, 1, 0, 1, 0])
    expect(geometry.boundaries).toBe(BOUNDARIES)
    // The paths and fills share the vertices.
    expect(geometry.pathLayerData.attributes.getPath).toBe(
      geometry.fillLayerData.attributes.getPolygon,
    )
  })

  it('fills with the holes cut out', () => {
    const geometry = createCellBoundaryLayerGeometry(BOUNDARIES)
    const rings = cellBoundaryRings(geometry)
    const positions = rings.positions

    // 25, then 100 less 9, then 100 less 9 and 4.
    expect(triangleArea(positions, ringTriangleIndices(rings))).toBeCloseTo(
      25 + 91 + 91 + 4,
      3,
    )
    const { fill } = layersOf(geometry)
    const indices = dataOf(fill).attributes.indices.value
    expect(triangleArea(positions, indices)).toBeCloseTo(25 + 91 + 91 + 4, 3)
  })

  it('colours every ring of an outline as the outline, and picks it by index', () => {
    const geometry = createCellBoundaryLayerGeometry(BOUNDARIES)
    const { fill, path, hit } = layersOf(geometry)
    const colors = dataOf(fill).attributes.getFillColor.value
    const lineColors = dataOf(path).attributes.getColor.value

    expect(dataOf(path).length).toBe(6)
    expect(dataOf(fill).length).toBe(3)
    expect(colors).toHaveLength(30 * 4)
    // The first vertex of each ring of 'holed' (10 to 19) and 'multi' (15 on).
    for (const vertex of [5, 14, 15, 24, 29]) {
      const outline = vertex < 15 ? holed : multi
      const rgba = Array.from(colors.subarray(vertex * 4, vertex * 4 + 4))
      expect(rgba.slice(0, 3)).toEqual(outline.fillColor.slice(0, 3))
    }
    expect(lineColors).toHaveLength(30 * 4)
    expect(dataOf(hit).length).toBe(3)

    for (const [index, boundary] of BOUNDARIES.entries()) {
      expect(
        hit.getPickingInfo({
          info: { index } as PickingInfo,
          mode: 'hover',
          sourceLayer: hit,
        } as GetPickingInfoParams).object,
      ).toBe(boundary)
    }
  })

  it('leaves out rings of fewer than three vertices, and a part with no outer ring', () => {
    const two: Ring = [
      [0, 0, 0],
      [1, 0, 0],
    ]
    const geometry = createCellBoundaryLayerGeometry([
      // A hole of two vertices is not drawn, nor is the part whose outer
      // ring has two (with its hole).
      datum('thin-hole', [[square(10), two]]),
      datum('thin-part', [[square(10, 20, 0)], [two, square(1, 1, -1)]]),
      datum('nothing', [[two, square(1, 1, -1)], [two]]),
    ])

    expect(geometry.boundaries.map((boundary) => boundary.id)).toEqual([
      'thin-hole',
      'thin-part',
    ])
    expect(Array.from(geometry.pathLayerData.startIndices)).toEqual([0, 5, 10])
    // Every outline is one ring, so nothing groups them.
    expect(geometry.groups).toBeUndefined()
  })

  it('keeps one ring per outline, and the very arrays, for single-ring outlines', () => {
    const boundaries = [plain, datum('other', [[square(4, 10, 0)]])]
    const geometry = createCellBoundaryLayerGeometry(boundaries)

    expect(geometry.groups).toBeUndefined()
    expect(geometry.boundaries).toBe(boundaries)
    expect(geometry.fillLayerData.startIndices).toBe(geometry.pathLayerData.startIndices)
    expect(geometry.pathLayerData.length).toBe(2)
    expect(geometry.fillLayerData.length).toBe(2)
    expect(Array.from(geometry.fillLayerData.startIndices)).toEqual([0, 5, 10])
  })

  it('simplifies every ring, keeping the rings an outline has and its fill cut', () => {
    const rich = datum('rich', [[circle(10, 96), circle(4, 48)], [circle(2, 24, 30, 0)]])
    const read = createCellBoundaryLayerGeometry([plain, rich])
    const simplified = simplifyCellBoundaryLayerGeometry(read, 0.3)
    const rings = cellBoundaryRings(simplified)

    expect(simplified.groups).toBe(read.groups)
    expect(simplified.boundaries).toBe(read.boundaries)
    expect(simplified.pathLayerData.length).toBe(read.pathLayerData.length)
    expect(simplified.fillLayerData.length).toBe(2)
    expect(Array.from(simplified.groups?.ringStarts ?? [])).toEqual([0, 1, 4])
    // Fewer vertices in each ring, the first ring of each outline unchanged
    // in order, and the outlines still start where their first ring does.
    for (let ring = 1; ring < 4; ring += 1) {
      const before =
        read.pathLayerData.startIndices[ring + 1]! -
        read.pathLayerData.startIndices[ring]!
      const after = rings.startIndices[ring + 1]! - rings.startIndices[ring]!
      expect(after).toBeLessThan(before)
    }
    expect(Array.from(simplified.fillLayerData.startIndices)).toEqual([
      0,
      5,
      rings.startIndices[4],
    ])

    // The fill is the simplified outer ring less the simplified hole, plus
    // the other part.
    const { fill } = layersOf(simplified, [plain, rich])
    const indices = dataOf(fill).attributes.indices.value
    const ringArea = (ring: number) => {
      let twice = 0
      for (
        let vertex = rings.startIndices[ring]!;
        vertex < rings.startIndices[ring + 1]! - 1;
        vertex += 1
      ) {
        twice +=
          rings.positions[vertex * 3]! * rings.positions[vertex * 3 + 4]! -
          rings.positions[vertex * 3 + 3]! * rings.positions[vertex * 3 + 1]!
      }
      return Math.abs(twice) / 2
    }
    expect(triangleArea(rings.positions, indices)).toBeCloseTo(
      ringArea(0) + ringArea(1) - ringArea(2) + ringArea(3),
      2,
    )
  })

  it('converts an element with parts, and none without', () => {
    const point = (x: number, y: number): DataPoint => ({
      x: micrometers(x),
      y: micrometers(y),
    })
    const outer = [point(0, 0), point(10, 0), point(10, 10), point(0, 10), point(0, 0)]
    const hole = [point(3, 3), point(6, 3), point(6, 6), point(3, 6), point(3, 3)]
    const other = [point(20, 0), point(22, 0), point(22, 2), point(20, 2), point(20, 0)]
    const elements: SpatialElement[] = [
      {
        id: 'multi',
        geometry: {
          kind: 'polygon',
          rings: [outer, hole],
          parts: [[outer, hole], [other]],
        },
      },
      { id: 'single', geometry: { kind: 'polygon', rings: [outer] } },
    ]
    const [first, second] = boundaryElementsToLayerData(elements)

    expect(first?.polygon[1]?.[0]).toBe(10)
    expect(first?.polygon[1]?.[1]).toBeCloseTo(0)
    expect(first?.polygon[2]).toEqual([10, -10, 0])
    expect(first?.parts?.map((part) => part.map((ring) => ring.length))).toEqual([
      [5, 5],
      [5],
    ])
    // The outline's ring is the first ring of the first part, not a copy.
    expect(first?.parts?.[0]?.[0]).toBe(first?.polygon)
    expect(first?.parts?.[1]?.[0]?.[2]).toEqual([22, -2, 0])
    expect(second).toBeDefined()
    expect(second).not.toHaveProperty('parts')
  })
})

describe('reading an outline as geometry', () => {
  it('lists every ring, and the one ring of a plain outline', () => {
    expect(boundaryRings(plain)).toEqual([plain.polygon])
    expect(boundaryRings(multi)).toHaveLength(3)
    expect(boundaryRings(multi)[2]).toBe(multi.parts?.[1]?.[0])
  })

  it('takes holes out of the area and sums the parts', () => {
    expect(boundaryArea(plain)).toBe(25)
    expect(boundaryArea(holed)).toBe(91)
    expect(boundaryArea(multi)).toBe(91 + 4)
  })

  it('finds a point in a part, not in a hole, and in a part inside a hole', () => {
    expect(boundaryContains(holed, 1, -1)).toBe(true)
    expect(boundaryContains(holed, 4.5, -4.5)).toBe(false)
    expect(boundaryContains(holed, 11, -5)).toBe(false)
    expect(boundaryContains(multi, 41, -1)).toBe(true)
    expect(boundaryContains(multi, 24.5, -4.5)).toBe(false)
    expect(boundaryContains(multi, 31, -1)).toBe(false)

    const island = datum('island', [[square(20), square(10, 5, -5)], [square(2, 9, -9)]])
    expect(boundaryContains(island, 10, -10)).toBe(true)
    expect(boundaryContains(island, 7, -7)).toBe(false)
    expect(boundaryContains(island, 2, -2)).toBe(true)
  })
})
