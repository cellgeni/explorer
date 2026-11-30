import { afterEach, describe, expect, it, vi } from 'vitest'
import { micrometers, scaledImagePixelFrame } from '../../data/coords'
import {
  decodeShapesLink,
  encodeShapesLink,
  SHAPES_LINK_MAX_CHARS,
  shapesLinkNotice,
  type ShapesLinkEncoding,
} from './geometricAnnotationLink'
import {
  geometricAnnotationFromRoiSelection,
  geometricAnnotationsToGeoJson,
  parseGeometricAnnotationsGeoJson,
  type GeometricAnnotationFeature,
} from './geometricAnnotationModel'

const FRAME = scaledImagePixelFrame(1)
const OBJECT_ID = '0b4f6a52-2a0e-4c53-9d36-6f3e5b0f7c11'

function importShapes(
  features: readonly unknown[],
): readonly GeometricAnnotationFeature[] {
  return parseGeometricAnnotationsGeoJson(
    JSON.stringify({ type: 'FeatureCollection', features }),
    { defaultCoordinateUnit: 'micrometer', pixelFrame: FRAME },
  ).annotations
}

function polygon(coordinates: readonly (readonly [number, number])[]) {
  return { type: 'Polygon', coordinates: [[...coordinates, coordinates[0]]] }
}

// What an export keeps of the shapes, for comparing two sets whose internal
// IDs differ.
function exported(shapes: readonly GeometricAnnotationFeature[]): string {
  return geometricAnnotationsToGeoJson(shapes, {
    coordinateUnit: 'micrometer',
    pixelFrame: FRAME,
  })
}

async function encoded(shapes: readonly GeometricAnnotationFeature[]): Promise<string> {
  const encoding = await encodeShapesLink(shapes)

  if (encoding.status !== 'ready') {
    throw new Error(`Expected the shapes to fit the link, got ${encoding.status}.`)
  }

  return encoding.value
}

// Deflated JSON in a link's form, for values the app would not write.
async function linkOf(json: string): Promise<string> {
  const stream = new Response(new TextEncoder().encode(json)).body?.pipeThrough(
    new CompressionStream('deflate-raw'),
  )
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())

  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

// A deterministic stream of numbers that do not compress, so a shape's size in
// the link follows its number of vertices.
function noisyRing(seed: number, vertices: number) {
  let state = seed

  return Array.from({ length: vertices }, (): readonly [number, number] => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    const x = state % 100_000
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648

    return [x / 10, (state % 100_000) / 10]
  })
}

describe('shapes in the link', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writes nothing for no shapes', async () => {
    await expect(encodeShapesLink([])).resolves.toEqual({ status: 'empty' })
  })

  it('opens with the shapes an export keeps: geometry, name, class, colour, visibility and ID', async () => {
    const shapes = [
      ...importShapes([
        {
          type: 'Feature',
          id: OBJECT_ID,
          properties: {
            name: 'Tumour edge',
            color: '#abcdef',
            classification: { names: ['Tumor', 'Positive'], color: [200, 0, 0] },
            objectType: 'annotation',
            // Kept, and written back, as the importer does.
            measurements: [{ name: 'Area µm^2', value: 1234.5 }],
            isLocked: false,
          },
          geometry: {
            type: 'Polygon',
            // A hole, whose first vertex is near the outline's last.
            coordinates: [
              [
                [10.5, 20.25],
                [110.5, 20.25],
                [110.5, 120.25],
                [10.5, 120.25],
                [10.5, 20.25],
              ],
              [
                [30, 40],
                [60, 40],
                [60, 70],
                [30, 40],
              ],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { label: 'Two parts', visible: false },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [
              [
                [
                  [0, 0],
                  [5, 0],
                  [5, 5],
                  [0, 0],
                ],
              ],
              [
                [
                  [-300, -200],
                  [-250, -200],
                  [-250, -150],
                  [-300, -200],
                ],
              ],
            ],
          },
        },
        // A class without a colour of its own.
        {
          type: 'Feature',
          properties: { classification: 'Stroma' },
          geometry: polygon([
            [1, 1],
            [2, 1],
            [2, 2],
          ]),
        },
      ]),
      geometricAnnotationFromRoiSelection({
        id: 'geometry:1:roi-1',
        label: 'ROI 1',
        color: '#1f77b4',
        selection: {
          kind: 'box',
          bbox: {
            minX: micrometers(100),
            minY: micrometers(200),
            maxX: micrometers(300),
            maxY: micrometers(400),
          },
        },
      }),
    ]

    const { shapes: opened, message } = await decodeShapesLink(await encoded(shapes))

    expect(message).toBeNull()
    expect(opened).toHaveLength(4)
    expect(opened.map((shape) => shape.objectId)).toEqual(
      shapes.map((shape) => shape.objectId),
    )
    expect(opened[0]).toMatchObject({
      objectId: OBJECT_ID,
      label: 'Tumour edge',
      color: '#abcdef',
      visible: true,
      classification: { names: ['Tumor', 'Positive'], color: '#c80000' },
      properties: {
        measurements: [{ name: 'Area µm^2', value: 1234.5 }],
        isLocked: false,
      },
    })
    expect(opened[1]).toMatchObject({ label: 'Two parts', visible: false })
    expect(opened[1]?.geometry.type).toBe('MultiPolygon')
    expect(opened[2]?.classification).toEqual({ names: ['Stroma'], color: null })
    expect(opened[3]?.geometry).toEqual(shapes[3]?.geometry)
    // The link says all that an export does, so a shape saved from it
    // exports as the one it came from.
    expect(exported(opened)).toBe(exported(shapes))
    // Each has an ID of its own for the list, other than the draws' and imports'.
    expect(new Set(opened.map((shape) => shape.id)).size).toBe(4)
    expect(opened.every((shape) => shape.id.startsWith('link:'))).toBe(true)
  })

  it('writes micrometres to the nearest nanometre, negative and far from the origin', async () => {
    const [shape] = importShapes([
      {
        type: 'Feature',
        properties: { name: 'Far' },
        geometry: polygon([
          [9_876_543.2109, -1_234_567.8912],
          [9_876_600.00049, -1_234_567.8912],
          [-0.0004, 0.0016],
        ]),
      },
    ])
    const { shapes } = await decodeShapesLink(
      await encoded(shape === undefined ? [] : [shape]),
    )

    expect(shapes[0]?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          { x: 9_876_543.211, y: -1_234_567.891 },
          { x: 9_876_600, y: -1_234_567.891 },
          { x: 0, y: 0.002 },
        ],
      ],
    })
  })

  it('writes only what a link can carry: base64url, with no padding, and far under the GeoJSON', async () => {
    const shapes = importShapes([
      {
        type: 'Feature',
        properties: { name: 'Region' },
        geometry: polygon(noisyRing(7, 200)),
      },
    ])
    const value = await encoded(shapes)

    expect(value).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(value.length).toBeLessThan(exported(shapes).length / 3)
  })

  it('leaves out every shape that would take the link past its limit, and says so', async () => {
    const shapeOf = (seed: number) =>
      importShapes([
        {
          type: 'Feature',
          properties: { name: `Region ${seed}` },
          geometry: polygon(noisyRing(seed, 150)),
        },
      ])
    const shapes: GeometricAnnotationFeature[] = []
    let encoding: ShapesLinkEncoding = { status: 'empty' }
    let largestValue = 0

    while (encoding.status !== 'too-large') {
      shapes.push(...shapeOf(shapes.length + 1))
      encoding = await encodeShapesLink(shapes)

      if (encoding.status === 'ready') {
        largestValue = encoding.value.length
        expect(largestValue).toBeLessThanOrEqual(SHAPES_LINK_MAX_CHARS)
      }
    }

    // The shape that tipped it over, not one that fit, took them all out.
    expect(largestValue).toBeGreaterThan(SHAPES_LINK_MAX_CHARS * 0.8)
    expect(encoding).toEqual({ status: 'too-large', count: shapes.length })
    expect(shapesLinkNotice(encoding)).toBe(
      `${shapes.length} shapes are too large for the link; export them as GeoJSON.`,
    )
  })

  it('names a single shape, and a browser that cannot compress', async () => {
    expect(shapesLinkNotice({ status: 'too-large', count: 1 })).toBe(
      'The shape is too large for the link; export it as GeoJSON.',
    )
    expect(shapesLinkNotice({ status: 'ready', value: 'x' })).toBeNull()
    expect(shapesLinkNotice({ status: 'empty' })).toBeNull()

    vi.stubGlobal('CompressionStream', undefined)
    const encoding = await encodeShapesLink(
      importShapes([
        {
          type: 'Feature',
          properties: {},
          geometry: polygon([
            [0, 0],
            [1, 0],
            [1, 1],
          ]),
        },
      ]),
    )

    expect(encoding).toEqual({ status: 'unsupported', count: 1 })
    expect(shapesLinkNotice(encoding)).toBe(
      'This browser cannot compress shapes into the link; export them as GeoJSON.',
    )
  })

  describe('a value that is not shapes', () => {
    const unreadable = {
      shapes: [],
      message: {
        tone: 'error',
        text: 'The shapes in this link could not be read, so none were added.',
      },
    }

    it('adds none and says so, without throwing', async () => {
      const values = [
        // Not base64url.
        'not base64!',
        'abc+def/ghi=',
        // Base64url, but not a deflate stream.
        'AAAAAAAAAAAAAAAA',
        // One character too short to be base64.
        'A',
        // A deflate stream of text that is not JSON, then JSON that is not shapes.
        await linkOf('{"v":1,"s":[{'),
        await linkOf('[]'),
        await linkOf('{"v":1}'),
        await linkOf('{"v":2,"s":[]}'),
        await linkOf('{"v":1,"s":"shapes"}'),
      ]

      for (const value of values) {
        await expect(decodeShapesLink(value)).resolves.toEqual(unreadable)
      }
    })

    it('stops inflating a small value that grows past a link’s share', async () => {
      // About 10 KB of padding in the link: far more than 4 MiB once inflated.
      const value = await linkOf(`{"v":1,"s":[],"pad":"${'0'.repeat(8 * 1024 * 1024)}"}`)

      expect(value.length).toBeLessThan(20_000)
      await expect(decodeShapesLink(value)).resolves.toEqual(unreadable)
    })

    it('says a browser that cannot inflate cannot read them', async () => {
      const value = await encoded(
        importShapes([
          {
            type: 'Feature',
            properties: {},
            geometry: polygon([
              [0, 0],
              [1, 0],
              [1, 1],
            ]),
          },
        ]),
      )
      vi.stubGlobal('DecompressionStream', undefined)

      await expect(decodeShapesLink(value)).resolves.toEqual({
        shapes: [],
        message: {
          tone: 'error',
          text: 'This browser cannot read the shapes in this link, so none were added.',
        },
      })
    })
  })

  describe('a shape that is not one', () => {
    const good = {
      i: OBJECT_ID,
      n: 'Good',
      c: 'ff0000',
      g: [[0, 0, 1000, 0, 0, 1000]],
    }
    const bad: Readonly<Record<string, unknown>> = {
      'a colour that is not rrggbb': { ...good, c: 'red' },
      'no name': { ...good, n: '' },
      'no object ID': { ...good, i: 3 },
      'a ring of two vertices': { ...good, g: [[0, 0, 1000, 0]] },
      'a half vertex': { ...good, g: [[0, 0, 1000, 0, 0, 1000, 5]] },
      'a fraction of a nanometre': { ...good, g: [[0, 0, 1000.5, 0, 0, 1000]] },
      'no rings': { ...good, g: [] },
      'a MultiPolygon without polygons': { ...good, m: 1, g: [] },
      'a MultiPolygon of rings': { ...good, m: 1, g: [[0, 0, 1000, 0, 0, 1000]] },
      'a class without names': { ...good, k: [[]] },
      'a class colour that is not rrggbb': { ...good, k: [['Tumor'], 'red'] },
      'properties that are a list': { ...good, p: [] },
      'not an object': 'shape',
    }

    it.each(Object.entries(bad))('leaves out a shape with %s', async (_, shape) => {
      const value = await linkOf(JSON.stringify({ v: 1, s: [good, shape, good] }))
      const { shapes, message } = await decodeShapesLink(value)

      // The shapes around it are read, and the link says one was not.
      expect(shapes.map((read) => read.label)).toEqual(['Good', 'Good'])
      expect(shapes[0]?.id).not.toBe(shapes[1]?.id)
      expect(message).toEqual({
        tone: 'notice',
        text: '1 of 3 shapes in this link could not be read and were left out.',
      })
    })

    it('is an error when no shape could be read', async () => {
      const value = await linkOf(JSON.stringify({ v: 1, s: [bad['no name']] }))

      await expect(decodeShapesLink(value)).resolves.toMatchObject({
        shapes: [],
        message: { tone: 'error' },
      })
    })

    it('reads a link of no shapes as none, without a message', async () => {
      await expect(decodeShapesLink(await linkOf('{"v":1,"s":[]}'))).resolves.toEqual({
        shapes: [],
        message: null,
      })
    })
  })
})
