import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  measureTileCellShapes,
  measureTilePolygons,
  tileCellBuffers,
  type TileCellPolygons,
} from './tileCellMeasure'

type Ring = readonly (readonly [number, number])[]

function polygons(rings: readonly Ring[], centres?: readonly [number, number][]) {
  const offsets = new Uint32Array(rings.length + 1)
  rings.forEach((ring, index) => {
    offsets[index + 1] = (offsets[index] ?? 0) + ring.length * 2
  })
  const coords = new Float32Array(offsets[rings.length] ?? 0)
  rings.forEach((ring, index) => {
    ring.forEach(([x, y], vertex) => {
      coords[(offsets[index] ?? 0) + vertex * 2] = x
      coords[(offsets[index] ?? 0) + vertex * 2 + 1] = y
    })
  })
  const centre = (index: number) => centres?.[index] ?? ringCentre(rings[index] ?? [])

  return {
    kind: 'polygons',
    offsets,
    coords,
    centreX: Float32Array.from(rings, (_, index) => centre(index)[0]),
    centreY: Float32Array.from(rings, (_, index) => centre(index)[1]),
  } satisfies TileCellPolygons
}

function ringCentre(ring: Ring): [number, number] {
  const x = ring.reduce((total, [vx]) => total + vx, 0) / Math.max(1, ring.length)
  const y = ring.reduce((total, [, vy]) => total + vy, 0) / Math.max(1, ring.length)
  return [x, y]
}

// Even-odd ray casting from the point, with the ring as Float32 stores it.
function inside(ring: Ring, x: number, y: number): boolean {
  let result = false
  const points = ring.map(([vx, vy]) => [Math.fround(vx), Math.fround(vy)] as const)

  for (let index = 0, previous = points.length - 1; index < points.length; index += 1) {
    const [x1, y1] = points[index] ?? [0, 0]
    const [x0, y0] = points[previous] ?? [0, 0]
    if (y0 <= y !== y1 <= y && x < x0 + ((y - y0) * (x1 - x0)) / (y1 - y0)) {
      result = !result
    }
    previous = index
  }

  return result
}

const options = (width: number, height: number) => ({
  width,
  height,
  threshold: Infinity,
  yScale: 1,
})

describe('measureTilePolygons', () => {
  it('counts the pixels whose centres lie inside a square', () => {
    // Centres 1.5 and 2.5 across, 1.5 to 3.5 down: six pixels.
    const pixels = Float32Array.from({ length: 25 }, (_, index) => index)
    const sums = measureTilePolygons(
      pixels,
      5,
      5,
      polygons([
        [
          [1.2, 1.1],
          [2.9, 1.1],
          [2.9, 3.9],
          [1.2, 3.9],
        ],
      ]),
      options(5, 5),
    )

    expect(sums.count[0]).toBe(6)
    expect(sums.sum[0]).toBe(6 + 7 + 11 + 12 + 16 + 17)
  })

  it('gives a pixel inside two outlines to the first', () => {
    const square = (x: number): Ring => [
      [x, 0],
      [x + 3, 0],
      [x + 3, 2],
      [x, 2],
    ]
    const sums = measureTilePolygons(
      new Float32Array(16).fill(1),
      4,
      4,
      polygons([square(0), square(1)]),
      options(4, 4),
    )

    expect(Array.from(sums.count)).toEqual([6, 2])
  })

  it('takes the pixel under the centroid of a cell holding no pixel centre', () => {
    const pixels = Float32Array.from({ length: 16 }, (_, index) => index * 10)
    const tiny: Ring = [
      [2.1, 1.1],
      [2.4, 1.1],
      [2.4, 1.4],
    ]
    const sums = measureTilePolygons(pixels, 4, 4, polygons([tiny]), options(4, 4))

    expect(sums.count[0]).toBe(0)
    expect(sums.centre?.[0]).toBe(60)
  })

  it('has no centre value for a centroid off the tile', () => {
    const sums = measureTilePolygons(
      new Float32Array(4),
      2,
      2,
      polygons(
        [
          [
            [-1, -1],
            [1, -1],
            [1, 1],
          ],
        ],
        [[-0.5, -0.5]],
      ),
      options(2, 2),
    )

    expect(Number.isNaN(sums.centre?.[0])).toBe(true)
  })

  it('reads a missing tile as zeros', () => {
    const sums = measureTileCellShapes(
      null,
      0,
      0,
      polygons([
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ],
      ]),
      options(4, 4),
    )

    expect(sums.count[0]).toBe(4)
    expect(sums.sum[0]).toBe(0)
  })

  it('leaves NaN pixels out and stops at the visible size', () => {
    const pixels = Float32Array.from([1, Number.NaN, 3, 4, 5, 6])
    const sums = measureTilePolygons(
      pixels,
      3,
      2,
      polygons([
        [
          [0, 0],
          [3, 0],
          [3, 2],
          [0, 2],
        ],
      ]),
      options(2, 2),
    )

    expect(sums.count[0]).toBe(3)
    expect(sums.sum[0]).toBe(1 + 4 + 5)
  })

  it('matches pixel-centre ray casting on random outlines', () => {
    const point = fc.tuple(
      fc.float({ min: -2, max: 14, noNaN: true }),
      fc.float({ min: -2, max: 14, noNaN: true }),
    )
    const ring = fc.array(point, { minLength: 3, maxLength: 9 })

    fc.assert(
      fc.property(fc.array(ring, { minLength: 1, maxLength: 6 }), (rings) => {
        const width = 12
        const height = 10
        const pixels = Float32Array.from(
          { length: width * height },
          (_, index) => (index * 7) % 13,
        )
        const sums = measureTilePolygons(
          pixels,
          width,
          height,
          polygons(rings),
          options(width, height),
        )
        const count = new Array<number>(rings.length).fill(0)
        const sum = new Array<number>(rings.length).fill(0)

        for (let py = 0; py < height; py += 1) {
          for (let px = 0; px < width; px += 1) {
            const owner = rings.findIndex((cellRing) =>
              inside(cellRing, px + 0.5, py + 0.5),
            )
            if (owner < 0) continue
            count[owner] = (count[owner] ?? 0) + 1
            sum[owner] = (sum[owner] ?? 0) + (pixels[py * width + px] ?? 0)
          }
        }

        expect(Array.from(sums.count)).toEqual(count)
        expect(Array.from(sums.sum)).toEqual(sum)
      }),
      { numRuns: 300 },
    )
  })
})

describe('tileCellBuffers', () => {
  it('lists the outline arrays to move to a worker', () => {
    const cells = polygons([
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    ])

    expect(tileCellBuffers(cells)).toEqual([
      cells.offsets.buffer,
      cells.coords.buffer,
      cells.centreX.buffer,
      cells.centreY.buffer,
    ])
  })
})

describe('label rasters (plan 34-D12)', () => {
  it('sums each pixel into the cell its slot names', () => {
    // A 3 x 2 visible tile decoded 4 wide: slots 1, 2 and background.
    const pixels = Float64Array.from([1, 2, 3, 99, 4, Number.NaN, 6, 99])
    const sums = measureTileCellShapes(
      pixels,
      4,
      2,
      { kind: 'raster', slots: Uint16Array.from([1, 1, 2, 0, 2, 2]), cellCount: 2 },
      { width: 3, height: 2, threshold: 3, yScale: 1 },
    )

    // Cell 0: 1 and 2. Cell 1: 3 and 6; the NaN pixel counts for none.
    expect(Array.from(sums.sum)).toEqual([3, 9])
    expect(Array.from(sums.count)).toEqual([2, 2])
    expect(Array.from(sums.above)).toEqual([0, 2])
    expect(sums.centre).toBeUndefined()
  })

  it('copies a raster to a worker rather than moving it, as each channel reuses it', () => {
    expect(
      tileCellBuffers({ kind: 'raster', slots: new Uint16Array(4), cellCount: 1 }),
    ).toEqual([])
  })
})
