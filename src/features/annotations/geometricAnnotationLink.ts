// GeoJSON shapes in the share link (`shapes=`). The shapes go as compact JSON
// of what an export keeps (object ID, name, colour, class, visibility,
// geometry and other properties), deflated and written as base64url, so a
// link opens with the shapes it was copied with. Reading it is asynchronous:
// the browser's DecompressionStream has no synchronous form.

import { micrometers, type DataPoint } from '../../data/coords'
import type { QuPathClass } from '../../data/qupathClassification'
import { slug } from '../../utils/slug'
import type {
  GeometricAnnotationFeature,
  GeometricAnnotationGeometry,
  GeometricAnnotationImportMessage,
  GeometricAnnotationRing,
} from './geometricAnnotationModel'

// The most characters a `shapes=` value may have. A link goes through chat and
// email, which cut or break long addresses, so it stays near 16 KiB (about
// 12 KB of compressed shapes) beside the dataset address and the other
// settings. The hash is not sent to a server, so no server limit applies. Over
// it, the link leaves out every shape, and the app says so (shapesLinkNotice).
export const SHAPES_LINK_MAX_CHARS = 16_384

// What a link may inflate to, far above any value within the limit: shapes
// are numbers, which deflate about 3 to 1, and even regular outlines no more
// than about 10 to 1. A smaller value that inflates past this is not shapes.
const MAX_INFLATED_BYTES = 4 * 1024 * 1024

const LINK_VERSION = 1

// Coordinates are micrometres, written in whole nanometres, so a vertex moves
// by at most 0.0005 µm. The finest pixel size the docs measure is 0.0645 µm
// (a 100x ND2 time-lapse): a vertex moves by under 1/100 of such a pixel, and
// by about half a screen pixel at the greatest zoom (10, 1,024 screen pixels
// to the µm). An outline's length or area changes by the same small fraction.
// `roi=` and `view=` round to the same 0.001 µm.
const UNITS_PER_MICROMETER = 1000

export type ShapesLinkEncoding =
  | { readonly status: 'empty' }
  | { readonly status: 'ready'; readonly value: string }
  // Every shape is left out, since a link with only some of them would open
  // other than the view it was copied from.
  | { readonly status: 'too-large'; readonly count: number }
  | { readonly status: 'unsupported'; readonly count: number }

export interface ShapesLinkDecoding {
  readonly shapes: readonly GeometricAnnotationFeature[]
  // Set when the link's shapes were not all read: an error when none were.
  readonly message: GeometricAnnotationImportMessage | null
}

// One shape in the link's JSON, with short keys: `i` object ID, `n` name,
// `c` colour (rrggbb), `h` 1 when hidden, `g` geometry, `m` 1 for a
// MultiPolygon, `k` class (its name parts, then its colour when it has one),
// `p` other properties.
interface LinkShape {
  readonly i: string
  readonly n: string
  readonly c: string
  readonly h?: 1
  readonly g: readonly (readonly number[])[] | readonly (readonly (readonly number[])[])[]
  readonly m?: 1
  readonly k?: readonly [readonly string[]] | readonly [readonly string[], string]
  readonly p?: Readonly<Record<string, unknown>>
}

// Where the last vertex written or read was, in nanometres. A shape's
// vertices go as offsets from the one before, running on from ring to ring,
// so only its first vertex is written whole and a hole's first is close to
// the outline's last.
interface Position {
  x: number
  y: number
}

export async function encodeShapesLink(
  shapes: readonly GeometricAnnotationFeature[],
): Promise<ShapesLinkEncoding> {
  if (shapes.length === 0) {
    return { status: 'empty' }
  }

  if (typeof CompressionStream !== 'function') {
    return { status: 'unsupported', count: shapes.length }
  }

  const json = JSON.stringify({ v: LINK_VERSION, s: shapes.map(shapeToLink) })
  let value: string

  try {
    value = toBase64Url(await deflate(new TextEncoder().encode(json)))
  } catch {
    return { status: 'unsupported', count: shapes.length }
  }

  return value.length > SHAPES_LINK_MAX_CHARS
    ? { status: 'too-large', count: shapes.length }
    : { status: 'ready', value }
}

// What the link leaves out, for the shapes panel and Share; null when it
// keeps every shape.
export function shapesLinkNotice(encoding: ShapesLinkEncoding): string | null {
  if (encoding.status === 'too-large') {
    return encoding.count === 1
      ? 'The shape is too large for the link; export it as GeoJSON.'
      : `${encoding.count.toLocaleString()} shapes are too large for the link; export them as GeoJSON.`
  }

  if (encoding.status === 'unsupported') {
    return 'This browser cannot compress shapes into the link; export them as GeoJSON.'
  }

  return null
}

// The shapes of a `shapes=` value. It never rejects: a value that is not
// shapes gives none and an error message, and a shape that is not one is left
// out and counted in a notice.
export async function decodeShapesLink(value: string): Promise<ShapesLinkDecoding> {
  if (typeof DecompressionStream !== 'function') {
    return failed('This browser cannot read the shapes in this link, so none were added.')
  }

  let record: unknown

  try {
    const inflated = await inflate(fromBase64Url(value), MAX_INFLATED_BYTES)
    record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(inflated))
  } catch {
    return failed(UNREADABLE)
  }

  if (!isRecord(record) || record.v !== LINK_VERSION || !Array.isArray(record.s)) {
    return failed(UNREADABLE)
  }

  const entries: readonly unknown[] = record.s
  const shapes = entries.flatMap((entry, index) => shapeFromLink(entry, index) ?? [])
  const unread = entries.length - shapes.length

  if (unread === 0) {
    return { shapes, message: null }
  }

  if (shapes.length === 0) {
    return failed(UNREADABLE)
  }

  return {
    shapes,
    message: {
      tone: 'notice',
      text: `${unread.toLocaleString()} of ${entries.length.toLocaleString()} shapes in this link could not be read and were left out.`,
    },
  }
}

const UNREADABLE = 'The shapes in this link could not be read, so none were added.'

function failed(text: string): ShapesLinkDecoding {
  return { shapes: [], message: { tone: 'error', text } }
}

function shapeToLink(shape: GeometricAnnotationFeature): LinkShape {
  const position: Position = { x: 0, y: 0 }
  const { classification, geometry, properties } = shape

  return {
    i: shape.objectId,
    n: shape.label,
    c: shape.color.slice(1),
    ...(shape.visible ? {} : { h: 1 as const }),
    ...(geometry.type === 'MultiPolygon'
      ? {
          g: geometry.coordinates.map((polygon) => polygonToLink(polygon, position)),
          m: 1 as const,
        }
      : { g: polygonToLink(geometry.coordinates, position) }),
    ...(classification === undefined ? {} : { k: classToLink(classification) }),
    ...(properties === undefined ? {} : { p: properties }),
  }
}

function classToLink(classification: QuPathClass): NonNullable<LinkShape['k']> {
  return classification.color === null
    ? [classification.names]
    : [classification.names, classification.color.slice(1)]
}

function polygonToLink(
  rings: readonly GeometricAnnotationRing[],
  position: Position,
): readonly (readonly number[])[] {
  return rings.map((ring) => {
    const offsets: number[] = []

    for (const point of ring) {
      const x = toUnits(point.x)
      const y = toUnits(point.y)
      offsets.push(x - position.x, y - position.y)
      position.x = x
      position.y = y
    }

    return offsets
  })
}

function toUnits(coordinate: number): number {
  return Math.round(coordinate * UNITS_PER_MICROMETER)
}

// A shape of the link, or null when it is not one: every field it needs is
// checked, as the value may have been cut, edited or made by another tool.
function shapeFromLink(entry: unknown, index: number): GeometricAnnotationFeature | null {
  if (!isRecord(entry)) {
    return null
  }

  const { c, g, h, i, k, m, n, p } = entry
  const color = typeof c === 'string' && HEX_COLOR.test(c) ? `#${c.toLowerCase()}` : null
  const position: Position = { x: 0, y: 0 }
  const geometry = geometryFromLink(g, m === 1, position)
  const classification = k === undefined ? undefined : classFromLink(k)
  const objectId = typeof i === 'string' && i.length > 0 ? i : null
  const label = typeof n === 'string' && n.length > 0 ? n : null

  if (
    color === null ||
    geometry === null ||
    classification === null ||
    objectId === null ||
    label === null ||
    (p !== undefined && !isRecord(p))
  ) {
    return null
  }

  return {
    // Numbered by place in the link, so none repeats another's; draws and
    // imports number theirs apart.
    id: `link:${index}:${slug(label)}`,
    objectId,
    label,
    color,
    visible: h !== 1,
    geometry,
    ...(classification === undefined ? {} : { classification }),
    ...(p === undefined ? {} : { properties: p }),
  }
}

const HEX_COLOR = /^[0-9a-f]{6}$/i

function classFromLink(value: unknown): QuPathClass | null {
  if (!Array.isArray(value)) {
    return null
  }

  const [names, color]: readonly unknown[] = value

  if (
    !Array.isArray(names) ||
    names.length === 0 ||
    !names.every((name): name is string => typeof name === 'string' && name.length > 0)
  ) {
    return null
  }

  if (color === undefined) {
    return { names, color: null }
  }

  return typeof color === 'string' && HEX_COLOR.test(color)
    ? { names, color: `#${color.toLowerCase()}` }
    : null
}

function geometryFromLink(
  value: unknown,
  multi: boolean,
  position: Position,
): GeometricAnnotationGeometry | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null
  }

  if (!multi) {
    const rings = polygonFromLink(value, position)
    return rings === null ? null : { type: 'Polygon', coordinates: rings }
  }

  const polygons: (readonly GeometricAnnotationRing[])[] = []

  for (const polygon of value as readonly unknown[]) {
    const rings = Array.isArray(polygon) ? polygonFromLink(polygon, position) : null

    if (rings === null) {
      return null
    }

    polygons.push(rings)
  }

  return { type: 'MultiPolygon', coordinates: polygons }
}

function polygonFromLink(
  value: readonly unknown[],
  position: Position,
): readonly GeometricAnnotationRing[] | null {
  const rings: GeometricAnnotationRing[] = []

  for (const offsets of value) {
    const ring = Array.isArray(offsets) ? ringFromLink(offsets, position) : null

    if (ring === null) {
      return null
    }

    rings.push(ring)
  }

  return rings.length === 0 ? null : rings
}

// A ring needs three vertices, as the importer requires, and whole numbers
// (the offsets are in nanometres).
function ringFromLink(
  offsets: readonly unknown[],
  position: Position,
): GeometricAnnotationRing | null {
  if (offsets.length < 6 || offsets.length % 2 !== 0) {
    return null
  }

  const ring: DataPoint[] = []

  for (let index = 0; index < offsets.length; index += 2) {
    const dx: unknown = offsets[index]
    const dy: unknown = offsets[index + 1]

    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
      return null
    }

    position.x += dx as number
    position.y += dy as number
    ring.push({
      x: micrometers(position.x / UNITS_PER_MICROMETER),
      y: micrometers(position.y / UNITS_PER_MICROMETER),
    })
  }

  return ring
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const body = new Response(bytes.slice()).body

  if (body === null) {
    return new Uint8Array()
  }

  return new Uint8Array(
    await new Response(
      body.pipeThrough(new CompressionStream('deflate-raw')),
    ).arrayBuffer(),
  )
}

// Inflates to at most `maxBytes`, so a value that claims to be small cannot
// grow without end; past that it stops and throws.
async function inflate(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const body = new Response(bytes.slice()).body

  if (body === null) {
    return new Uint8Array()
  }

  const reader = body.pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  for (;;) {
    const { done, value } = (await reader.read()) as ReadableStreamReadResult<Uint8Array>

    if (done) {
      break
    }

    total += value.byteLength

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('The shapes inflate to more than a link may hold.')
    }

    chunks.push(value)
  }

  const inflated = new Uint8Array(total)
  let offset = 0

  for (const chunk of chunks) {
    inflated.set(chunk, offset)
    offset += chunk.byteLength
  }

  return inflated
}

// base64url, without padding, so the value passes through a link as it is.
function toBase64Url(bytes: Uint8Array): string {
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new Error('Not base64url.')
  }

  const padded = `${text.replaceAll('-', '+').replaceAll('_', '/')}${'='.repeat((4 - (text.length % 4)) % 4)}`

  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
