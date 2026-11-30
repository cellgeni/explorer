import { describe, expect, it } from 'vitest'
import type { FileMetaData } from 'hyparquet'
import {
  readSpatialDataShapes,
  ringArea,
  SHAPE_CIRCLE,
  shapeParts,
  shapeRing,
  shapeRingCount,
  shapesFromRows,
  shapesParquetLayout,
  SpatialDataShapesBuilder,
  spatialDataShapesTransferables,
  type SpatialDataShapes,
  type SpatialDataShapesParquetLayout,
} from './spatialDataShapes'
import { IDENTITY_AFFINE } from './spatialDataTransforms'
import { spatialDataShapesFixture } from '../test/spatialDataShapesFixtures'
import { merscopeFixtureBytes } from '../test/merscopeFixtures'
import { asyncBufferFromBytes, rangeFetcher } from '../test/xeniumCellsFixtures'

const DOUBLE_AFFINE = { a: 2, b: 0, c: 10, d: 0, e: 2, f: 20 }

describe('SpatialData shapes', () => {
  it('reads geometry, radius, and pandas index columns from GeoParquet metadata', () => {
    const layout = shapesParquetLayout(
      parquetMetadata(['geometry', 'radius', 'spot_id'], {
        geo: { primary_column: 'geometry' },
        pandas: { index_columns: ['spot_id'] },
      }),
    )

    expect(layout).toEqual({
      columns: ['geometry', 'radius', 'spot_id'],
      geometryColumn: 'geometry',
      radiusColumn: 'radius',
      index: { kind: 'column', column: 'spot_id' },
    })
  })

  it('falls back to a pandas range index', () => {
    expect(
      shapesParquetLayout(
        parquetMetadata(['geometry'], {
          pandas: { index_columns: [{ kind: 'range', start: 5, stop: 9, step: 2 }] },
        }),
      ).index,
    ).toEqual({ kind: 'range', start: 5, step: 2 })
  })

  it('places circles and polygons in the target coordinate system', () => {
    const layout: SpatialDataShapesParquetLayout = {
      columns: ['geometry', 'radius', 'id'],
      geometryColumn: 'geometry',
      radiusColumn: 'radius',
      index: { kind: 'column', column: 'id' },
    }
    const shapes = shapesFromRows(
      [
        { geometry: { type: 'Point', coordinates: [1, 2] }, radius: 3, id: 7n },
        {
          geometry: {
            type: 'MultiPolygon',
            coordinates: [
              [
                [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                  [0, 0],
                ],
              ],
              [
                [
                  [0, 0],
                  [4, 0],
                  [4, 4],
                  [0, 4],
                  [0, 0],
                ],
              ],
            ],
          },
          radius: null,
          id: 'cell-b',
        },
        { geometry: null, radius: 1, id: 9 },
      ],
      layout,
      DOUBLE_AFFINE,
    )

    const [circle, polygon, ...rest] = listShapes(shapes)
    expect(rest).toEqual([])
    expect(circle).toEqual({
      id: '7',
      kind: 'circle',
      centroid: [12, 24],
      radius: 6,
      area: Number.NaN,
      bounds: [6, 18, 18, 30],
      ring: [],
    })
    // Both parts count: the square (area 64, centred on 14, 24) and the
    // triangle (area 2, centred on 34/3, 62/3).
    expect(polygon).toMatchObject({
      id: 'cell-b',
      kind: 'polygon',
      radius: 0,
      area: 66,
      bounds: [10, 20, 18, 28],
      // The larger part's outer ring first, as interleaved x, y.
      ring: [10, 20, 18, 20, 18, 28, 10, 28, 10, 20],
    })
    expect(polygon?.centroid[0]).toBeCloseTo((64 * 14 + 2 * (34 / 3)) / 66, 6)
    expect(polygon?.centroid[1]).toBeCloseTo((64 * 24 + 2 * (62 / 3)) / 66, 6)
  })

  it('reads WKB points, polygons with their holes, and every part of a MultiPolygon', () => {
    const layout: SpatialDataShapesParquetLayout = {
      columns: ['geometry', 'id'],
      geometryColumn: 'geometry',
      index: { kind: 'column', column: 'id' },
    }
    const shapes = shapesFromRows(
      [
        { geometry: wkbPoint(1.5, -2), id: 'point' },
        { geometry: wkbPolygon([square(2), square(1)]), id: 'polygon' },
        {
          geometry: wkbMultiPolygon([wkbPolygon([square(1)]), wkbPolygon([square(3)])]),
          id: 'multi',
        },
        { geometry: new Uint8Array([1, 2]), id: 'broken' },
      ],
      layout,
      DOUBLE_AFFINE,
    )

    const list = listShapes(shapes)
    expect(list.map((shape) => shape.id)).toEqual(['point', 'polygon', 'multi'])
    expect(list[0]?.centroid).toEqual([13, 16])
    // The first ring is the outer ring; the hole takes its area away.
    expect(list[1]?.ring).toEqual([10, 20, 14, 20, 14, 24, 10, 24, 10, 20])
    expect(list[1]?.area).toBe(12)
    expect(list[1]?.centroid[0]).toBeCloseTo(12 + 1 / 3, 6)
    expect(list[1]?.centroid[1]).toBeCloseTo(22 + 1 / 3, 6)
    // The larger part comes first and the smaller one counts as well.
    expect(list[2]?.ring).toEqual([10, 20, 16, 20, 16, 26, 10, 26, 10, 20])
    expect(list[2]?.area).toBe(40)
    expect(list[2]?.centroid[0]).toBeCloseTo(12.8, 6)
    expect(list[2]?.centroid[1]).toBeCloseTo(22.8, 6)
    expect(ringArea(Float32Array.of(0, 0, 3, 0, 3, 3, 0, 3))).toBe(9)
  })

  it('reads a spatialdata-io shapes.parquet', async () => {
    const polygons = await readSpatialDataShapes({
      url: 'https://example.test/shapes.parquet',
      file: spatialDataShapesFixture('cell_boundaries.parquet'),
      affine: DOUBLE_AFFINE,
    })
    const list = listShapes(polygons)

    expect(list.map((shape) => shape.id)).toEqual([
      'aaaa-1',
      'aaab-1',
      'aaac-1',
      'aaad-1',
    ])
    // The first ring of each (the largest part's outer ring); the z of aaad-1
    // is dropped.
    expect(list.map((shape) => shape.ring)).toEqual([
      [10, 20, 14, 20, 14, 24, 10, 24, 10, 20],
      [18, 20, 26, 20, 26, 28, 18, 28, 18, 20],
      [34, 20, 40, 20, 40, 26, 34, 26, 34, 20],
      [10, 40, 14, 40, 14, 44, 10, 44, 10, 40],
    ])
    // aaab-1 has a 2 by 2 hole in its 8 by 8, and aaac-1 a second part of 2
    // by 2 beside its 6 by 6.
    expect(list.map((shape) => shape.area)).toEqual([16, 60, 40, 16])
    expect(list.map((shape) => shapeRingCount(polygons, list.indexOf(shape)))).toEqual([
      1, 2, 2, 1,
    ])
    expect(list[2]).toMatchObject({ bounds: [30, 20, 40, 26] })
    expect(list[2]?.centroid[0]).toBeCloseTo((36 * 37 + 4 * 31) / 40, 6)
    expect(list[2]?.centroid[1]).toBeCloseTo((36 * 23 + 4 * 21) / 40, 6)
    expect(
      shapeParts(polygons, 2).map((part) => part.map((ring) => ring.length)),
    ).toEqual([[10], [10]])

    const circles = await readSpatialDataShapes({
      url: 'https://example.test/shapes.parquet',
      file: spatialDataShapesFixture('cell_circles.parquet'),
      affine: DOUBLE_AFFINE,
    })

    expect(
      listShapes(circles).map(({ id, kind, centroid, radius }) => [
        id,
        kind,
        centroid,
        radius,
      ]),
    ).toEqual([
      ['7', 'circle', [12, 22], 2],
      ['8', 'circle', [22, 24], 4],
      ['9', 'circle', [37, 23], 3],
    ])
  })

  it('grows the ring buffer and transfers every column', () => {
    const builder = new SpatialDataShapesBuilder()

    for (let index = 0; index < 300; index += 1) {
      builder.addPolygon(
        String(index),
        [index, 0, index + 1, 0, index, 1],
        IDENTITY_AFFINE,
      )
    }

    builder.addCircle('circle', 1, 2, 3)
    builder.addPolygon('too-short', [0, 0, 1, 1])
    const shapes = builder.build()

    expect(shapes.ids).toHaveLength(301)
    expect(Array.from(shapeRing(shapes, 299))).toEqual([299, 0, 300, 0, 299, 1])
    expect(shapeRing(shapes, 300)).toHaveLength(0)
    expect(shapes.kinds[300]).toBe(SHAPE_CIRCLE)
    expect(shapes.coords).toHaveLength(300 * 6)
    expect(shapes.coords.buffer.byteLength).toBe(300 * 6 * 4)

    const buffers = spatialDataShapesTransferables(shapes)
    expect(buffers).toHaveLength(7)
    expect(new Set(buffers).size).toBe(7)
    expect(shapes.parts).toBeUndefined()
  })

  it('transfers the rings of polygons with holes along with the columns', () => {
    const builder = new SpatialDataShapesBuilder()
    builder.addPolygon('holed', flatten(square(4)), IDENTITY_AFFINE, [
      { coords: flatten(square(1, 1, 1)), hole: true },
    ])
    const shapes = builder.build()
    const buffers = spatialDataShapesTransferables(shapes)

    expect(buffers).toHaveLength(11)
    expect(new Set(buffers).size).toBe(11)
  })
})

describe('polygon holes and parts', () => {
  const layout: SpatialDataShapesParquetLayout = {
    columns: ['geometry', 'id'],
    geometryColumn: 'geometry',
    index: { kind: 'column', column: 'id' },
  }
  const hole = square(1, 1, 1)

  function read(...geometries: readonly unknown[]): SpatialDataShapes {
    return shapesFromRows(
      geometries.map((geometry, index) => ({ geometry, id: `g${index.toString()}` })),
      layout,
      IDENTITY_AFFINE,
    )
  }

  function partsOf(shapes: SpatialDataShapes, index: number): number[][][] {
    return shapeParts(shapes, index).map((part) => part.map((ring) => Array.from(ring)))
  }

  it('reads the rings of WKB with Z, M, an SRID, and either byte order', () => {
    const rings = [square(4), hole]
    const expected = [[flatten(square(4)), flatten(hole)]]
    const variants: Record<string, Uint8Array> = {
      'ISO Z': wkbPolygonWith(rings, { typeCode: 1003, extra: [7] }),
      'ISO M': wkbPolygonWith(rings, { typeCode: 2003, extra: [5] }),
      'ISO ZM': wkbPolygonWith(rings, { typeCode: 3003, extra: [7, 5] }),
      'EWKB Z with an SRID': wkbPolygonWith(rings, {
        typeCode: (3 | 0x80000000 | 0x20000000) >>> 0,
        srid: 4326,
        extra: [7],
      }),
      'big endian': wkbPolygonWith(rings, { littleEndian: false }),
      'MultiPolygon Z': wkbMultiPolygon(
        [wkbPolygonWith(rings, { typeCode: 1003, extra: [7] })],
        1006,
      ),
    }

    for (const [name, bytes] of Object.entries(variants)) {
      const shapes = read(bytes)

      expect({ name, parts: partsOf(shapes, 0) }).toEqual({ name, parts: expected })
      expect({ name, area: shapes.areas[0] }).toEqual({ name, area: 15 })
    }
  })

  it('weighs the centroid by area, holes taking theirs away', () => {
    const shapes = read(wkbPolygon([square(4), hole]))

    // The square centres on 2, 2 (area 16), the hole on 1.5, 1.5 (area 1).
    expect(shapes.areas[0]).toBe(15)
    expect(shapes.centroids[0]).toBeCloseTo((16 * 2 - 1.5) / 15, 6)
    expect(shapes.centroids[1]).toBeCloseTo((16 * 2 - 1.5) / 15, 6)
    expect(Array.from(shapes.bounds)).toEqual([0, 0, 4, 4])
  })

  it('keeps each part with its own holes, the largest first', () => {
    const shapes = read(
      wkbMultiPolygon([
        wkbPolygon([square(1, 10, 0)]),
        wkbPolygon([square(6), square(2, 1, 1)]),
      ]),
    )

    expect(partsOf(shapes, 0)).toEqual([
      [flatten(square(6)), flatten(square(2, 1, 1))],
      [flatten(square(1, 10, 0))],
    ])
    expect(Array.from(shapes.parts?.ringHoles ?? [])).toEqual([0, 1, 0])
    expect(shapeRingCount(shapes, 0)).toBe(3)
    // The first ring is the largest part's outer ring.
    expect(Array.from(shapeRing(shapes, 0))).toEqual(flatten(square(6)))
    // 36 less the hole's 4, and the small part's 1.
    expect(shapes.areas[0]).toBe(33)
    expect(shapes.centroids[0]).toBeCloseTo((36 * 3 - 4 * 2 + 10.5) / 33, 6)
    expect(shapes.centroids[1]).toBeCloseTo((36 * 3 - 4 * 2 + 0.5) / 33, 6)
    // Around both parts.
    expect(Array.from(shapes.bounds)).toEqual([0, 0, 11, 6])
  })

  it('leaves out rings of fewer than three points', () => {
    const line: [number, number][] = [
      [0, 0],
      [1, 1],
    ]
    const shapes = read(
      wkbPolygon([square(2), line]),
      wkbMultiPolygon([wkbPolygon([line]), wkbPolygon([square(3)])]),
      wkbMultiPolygon([wkbPolygon([line])]),
      wkbPolygon([line]),
    )

    expect(shapes.ids).toEqual(['g0', 'g1'])
    expect(shapes.parts).toBeUndefined()
    expect(partsOf(shapes, 0)).toEqual([[flatten(square(2))]])
    expect(partsOf(shapes, 1)).toEqual([[flatten(square(3))]])
  })

  it('stores no extra rings for polygons of one ring', () => {
    const single = read(
      wkbPolygon([square(2)]),
      wkbMultiPolygon([wkbPolygon([square(3)])]),
    )

    expect(single.parts).toBeUndefined()
    expect(single.coords).toHaveLength(20)
    expect(shapeRingCount(single, 0)).toBe(1)
    expect(partsOf(single, 1)).toEqual([[flatten(square(3))]])

    // Only the polygons with more are listed, and found among the others.
    const mixed = read(
      wkbPolygon([square(2)]),
      wkbPolygon([square(4), hole]),
      wkbPolygon([square(3)]),
      wkbMultiPolygon([wkbPolygon([square(1)]), wkbPolygon([square(1, 5, 5)])]),
      wkbPolygon([square(5)]),
    )

    expect(Array.from(mixed.parts?.shapes ?? [])).toEqual([1, 3])
    expect(Array.from(mixed.parts?.ringRanges ?? [])).toEqual([0, 2, 4])
    expect(mixed.ids).toHaveLength(5)
    expect([0, 1, 2, 3, 4].map((index) => shapeRingCount(mixed, index))).toEqual([
      1, 2, 1, 2, 1,
    ])
    expect(Array.from(shapeRing(mixed, 4))).toEqual(flatten(square(5)))
    expect(partsOf(mixed, 2)).toEqual([[flatten(square(3))]])
    expect(partsOf(mixed, 3)).toEqual([[flatten(square(1))], [flatten(square(1, 5, 5))]])
  })

  it('reads GeoJSON-shaped geometry the same way', () => {
    const shapes = read({
      type: 'MultiPolygon',
      coordinates: [[square(1, 10, 0)], [square(6), square(2, 1, 1), [[0, 0]]]],
    })

    expect(partsOf(shapes, 0)).toEqual([
      [flatten(square(6)), flatten(square(2, 1, 1))],
      [flatten(square(1, 10, 0))],
    ])
    expect(shapes.areas[0]).toBe(33)
  })

  it('places every ring, whichever way the transform turns it', () => {
    const shapes = shapesFromRows(
      [{ geometry: wkbPolygon([square(4), hole]), id: 'flipped' }],
      layout,
      { a: -2, b: 0, c: 0, d: 0, e: 2, f: 0 },
    )

    expect(shapes.areas[0]).toBe(60)
    expect(Array.from(shapes.bounds)).toEqual([-8, 0, 0, 8])
    expect(shapeParts(shapes, 0)[0]).toHaveLength(2)
  })
})

// The shapes as one record each, for readable expectations.
// src/test/fixtures/merscope: one row per cell per z plane, 8 µm squares at
// plane 3 and 4 µm squares elsewhere.
describe('MERSCOPE boundaries', () => {
  const merscopeLayout = { idColumn: 'EntityID', planeColumn: 'ZIndex' } as const

  it('reads IDs from a named column and keeps the middle plane', async () => {
    const shapes = await readSpatialDataShapes({
      ...merscopeLayout,
      url: 'https://example.test/cell_boundaries.parquet',
      file: asyncBufferFromBytes(merscopeFixtureBytes('cell_boundaries.parquet')),
      affine: IDENTITY_AFFINE,
    })
    const list = listShapes(shapes)

    expect(shapes.plane).toBe(3)
    // int64 IDs above 2^53 stay exact.
    expect(list.map((shape) => shape.id)).toEqual([
      '1577590100000000000',
      '1577590100000000001',
      '1577590100000000002',
      '1577590100000000099',
    ])
    expect(list[0]?.bounds).toEqual([1006, 2006, 1014, 2014])
  })

  it('fetches a gzipped file whole', async () => {
    const shapes = await readSpatialDataShapes({
      ...merscopeLayout,
      url: 'https://example.test/cell_boundaries.parquet.gz',
      wholeFile: true,
      fetcher: rangeFetcher(merscopeFixtureBytes('cell_boundaries.parquet.gz')),
      affine: IDENTITY_AFFINE,
    })

    expect(shapes.ids).toHaveLength(4)
    expect(shapes.plane).toBe(3)
  })

  it('needs the named ID column', () => {
    expect(() =>
      shapesParquetLayout(parquetMetadata(['geometry', 'ZIndex'], {}), merscopeLayout),
    ).toThrow('Shapes parquet does not contain a EntityID column.')
  })
})

function listShapes(shapes: SpatialDataShapes) {
  return shapes.ids.map((id, index) => ({
    id,
    kind: shapes.kinds[index] === SHAPE_CIRCLE ? 'circle' : 'polygon',
    centroid: Array.from(shapes.centroids.subarray(index * 2, index * 2 + 2)),
    radius: shapes.radii[index],
    area: shapes.areas[index],
    bounds: Array.from(shapes.bounds.subarray(index * 4, index * 4 + 4)),
    ring: Array.from(shapeRing(shapes, index)),
  }))
}

// A square of `size` with its corner at x, y, as a closed ring.
function square(size: number, x = 0, y = 0): [number, number][] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y],
  ]
}

function flatten(ring: readonly (readonly [number, number])[]): number[] {
  return ring.flatMap(([x, y]) => [x, y])
}

function parquetMetadata(
  columns: readonly string[],
  keyValues: Readonly<Record<string, unknown>>,
): FileMetaData {
  return {
    schema: [{ name: 'schema' }, ...columns.map((name) => ({ name }))],
    key_value_metadata: Object.entries(keyValues).map(([key, value]) => ({
      key,
      value: JSON.stringify(value),
    })),
  } as unknown as FileMetaData
}

function wkbPoint(x: number, y: number): Uint8Array {
  const view = new DataView(new ArrayBuffer(21))
  view.setUint8(0, 1)
  view.setUint32(1, 1, true)
  view.setFloat64(5, x, true)
  view.setFloat64(13, y, true)
  return new Uint8Array(view.buffer)
}

function wkbPolygon(
  rings: readonly (readonly (readonly [number, number])[])[],
): Uint8Array {
  return wkbPolygonWith(rings, {})
}

// A Polygon whose points carry `extra` values after x and y (z, m, or both),
// under any type code: ISO (1003), or EWKB flags with an SRID.
function wkbPolygonWith(
  rings: readonly (readonly (readonly [number, number])[])[],
  options: {
    readonly typeCode?: number
    readonly littleEndian?: boolean
    readonly srid?: number
    readonly extra?: readonly number[]
  },
): Uint8Array {
  const { typeCode = 3, littleEndian = true, srid, extra = [] } = options
  const pointBytes = 16 + 8 * extra.length
  const headerBytes = 9 + (srid === undefined ? 0 : 4)
  const size =
    headerBytes + rings.reduce((sum, ring) => sum + 4 + ring.length * pointBytes, 0)
  const view = new DataView(new ArrayBuffer(size))
  view.setUint8(0, littleEndian ? 1 : 0)
  view.setUint32(1, typeCode, littleEndian)
  let offset = 5

  if (srid !== undefined) {
    view.setUint32(offset, srid, littleEndian)
    offset += 4
  }

  view.setUint32(offset, rings.length, littleEndian)
  offset += 4

  for (const ring of rings) {
    view.setUint32(offset, ring.length, littleEndian)
    offset += 4

    for (const [x, y] of ring) {
      view.setFloat64(offset, x, littleEndian)
      view.setFloat64(offset + 8, y, littleEndian)
      extra.forEach((value, index) => {
        view.setFloat64(offset + 16 + index * 8, value, littleEndian)
      })
      offset += pointBytes
    }
  }

  return new Uint8Array(view.buffer)
}

function wkbMultiPolygon(polygons: readonly Uint8Array[], typeCode = 6): Uint8Array {
  const bytes = new Uint8Array(
    9 + polygons.reduce((sum, polygon) => sum + polygon.length, 0),
  )
  const view = new DataView(bytes.buffer)
  view.setUint8(0, 1)
  view.setUint32(1, typeCode, true)
  view.setUint32(5, polygons.length, true)
  let offset = 9

  for (const polygon of polygons) {
    bytes.set(polygon, offset)
    offset += polygon.length
  }

  return bytes
}
