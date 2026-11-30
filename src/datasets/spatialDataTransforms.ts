// SpatialData stores NGFF-style coordinate transformations per element. The
// viewer only needs the planar x/y part, so every supported transformation is
// reduced to a 2D affine that maps element-intrinsic coordinates into a named
// coordinate system.

import { micrometers } from '../data/coords'
import type { OmeZarrPlanarTransform } from '../zarr/omeZarrLoader'

export interface Affine2D {
  // x' = a * x + b * y + c
  // y' = d * x + e * y + f
  readonly a: number
  readonly b: number
  readonly c: number
  readonly d: number
  readonly e: number
  readonly f: number
}

export interface SpatialDataCoordinateTransform {
  readonly coordinateSystem: string
  readonly affine: Affine2D
}

export const IDENTITY_AFFINE: Affine2D = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }

export class SpatialDataTransformUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SpatialDataTransformUnsupportedError'
  }
}

export function applyAffine(
  affine: Affine2D,
  x: number,
  y: number,
): { readonly x: number; readonly y: number } {
  return {
    x: affine.a * x + affine.b * y + affine.c,
    y: affine.d * x + affine.e * y + affine.f,
  }
}

// Returns `outer ∘ inner`: apply `inner` first, then `outer`.
export function composeAffine(outer: Affine2D, inner: Affine2D): Affine2D {
  return {
    a: outer.a * inner.a + outer.b * inner.d,
    b: outer.a * inner.b + outer.b * inner.e,
    c: outer.a * inner.c + outer.b * inner.f + outer.c,
    d: outer.d * inner.a + outer.e * inner.d,
    e: outer.d * inner.b + outer.e * inner.e,
    f: outer.d * inner.c + outer.e * inner.f + outer.f,
  }
}

// Off-axis terms smaller than this, relative to the scale, are dropped: a
// turn or shear of under 1e-4 rad (0.006°). STHELAR's H&E registration turns
// by 1.9e-5 rad on top of its x/y swap and flip; dropping it moves pixels of
// the 37,252-pixel image by under one pixel.
const AXIS_PERMUTATION_TOLERANCE = 1e-4

// The affine with only its scales, flips, and axis swaps (turns by multiples
// of 90°), so an image placed by it stays axis-aligned and is drawn as snapped
// rectangles; null when it turns or shears by more than
// AXIS_PERMUTATION_TOLERANCE, and the image is drawn through its full affine.
export function axisPermutingAffine(affine: Affine2D): Affine2D | null {
  const { a, b, d, e } = affine
  const negligible = (minor: number, major: number, otherMajor: number) =>
    Math.abs(minor) <=
    AXIS_PERMUTATION_TOLERANCE * Math.min(Math.abs(major), Math.abs(otherMajor))

  if (a !== 0 && e !== 0 && negligible(b, a, e) && negligible(d, a, e)) {
    return { ...affine, b: 0, d: 0 }
  }

  if (b !== 0 && d !== 0 && negligible(a, b, d) && negligible(e, b, d)) {
    return { ...affine, a: 0, e: 0 }
  }

  return null
}

// `affine`, followed by a uniform scale: coordinate-system units to
// micrometres, for an affine into those units.
export function scaleAffine(affine: Affine2D, scale: number): Affine2D {
  return scale === 1
    ? affine
    : composeAffine({ a: scale, b: 0, c: 0, d: 0, e: scale, f: 0 }, affine)
}

// The image loader's scale and translation. An image that only scales and
// moves keeps them in the loader; anything else (a flip, an axis swap, a turn
// or a shear) becomes the loader's frame placement. The loader keeps the
// pixel size along each image axis, the length of the affine's columns, and
// the placement is the affine without it: columns of length 1, a signed
// permutation for flips and swaps, a rotation for a turn.
export function planarTransformFromAffine(affine: Affine2D): OmeZarrPlanarTransform {
  const { a, b, c, d, e, f } = affine

  if (b === 0 && d === 0 && a > 0 && e > 0) {
    return { scaleX: a, scaleY: e, translateX: c, translateY: f }
  }

  const scaleX = Math.hypot(a, d)
  const scaleY = Math.hypot(b, e)
  // `|| 0` turns a negative zero into zero.
  const unit = (value: number, scale: number) => value / scale || 0

  return {
    scaleX,
    scaleY,
    translateX: 0,
    translateY: 0,
    placement: {
      a: unit(a, scaleX),
      b: unit(b, scaleY),
      c: micrometers(c),
      d: unit(d, scaleX),
      e: unit(e, scaleY),
      f: micrometers(f),
    },
  }
}

// Uniform scale factor of an affine, used to scale circle radii.
export function affineScale(affine: Affine2D): number {
  return Math.sqrt(Math.abs(affine.a * affine.e - affine.b * affine.d))
}

// Whether the affine maps the plane onto the plane, one point to one: finite,
// and neither axis collapsed onto the other or to a point.
export function isInvertibleAffine(affine: Affine2D): boolean {
  const determinant = affine.a * affine.e - affine.b * affine.d

  return (
    [affine.a, affine.b, affine.c, affine.d, affine.e, affine.f].every(Number.isFinite) &&
    Number.isFinite(determinant) &&
    determinant !== 0
  )
}

// How an affine turns and shears the plane, for an affine that axis-aligned
// drawing cannot represent (see axisPermutingAffine).
export interface AffineTurn {
  // The angle the x axis is turned to, in degrees from -180 (excluded) to 180,
  // positive clockwise as the image is drawn (y runs down the screen).
  readonly rotationDegrees: number
  // How far the y axis has moved from perpendicular to the x axis, in degrees.
  readonly shearDegrees: number
  // Whether the image is flipped (a negative determinant).
  readonly mirrored: boolean
}

// Null for an affine that only scales, flips and swaps (within the tolerance
// axisPermutingAffine allows).
export function affineTurn(affine: Affine2D): AffineTurn | null {
  if (axisPermutingAffine(affine) !== null) {
    return null
  }

  const mirrored = affine.a * affine.e - affine.b * affine.d < 0
  const xAngle = Math.atan2(affine.d, affine.a)
  const yAngle = Math.atan2(affine.e, affine.b)
  // The y axis is a quarter turn on from the x axis, the other way if flipped.
  const shear = wrapAngle(yAngle - xAngle - (mirrored ? -Math.PI / 2 : Math.PI / 2))

  return {
    rotationDegrees: (xAngle * 180) / Math.PI,
    shearDegrees: (shear * 180) / Math.PI,
    mirrored,
  }
}

// "rotated 30° clockwise, sheared 4.5°, mirrored", for the activity log.
export function describeAffineTurn(turn: AffineTurn): string {
  const degrees = (value: number) => Number(Math.abs(value).toFixed(1)).toString()
  const parts: string[] = []

  if (degrees(turn.rotationDegrees) !== '0') {
    parts.push(
      `rotated ${degrees(turn.rotationDegrees)}° ${
        turn.rotationDegrees > 0 ? 'clockwise' : 'counter-clockwise'
      }`,
    )
  }

  if (degrees(turn.shearDegrees) !== '0') {
    parts.push(`sheared ${degrees(turn.shearDegrees)}°`)
  }

  if (turn.mirrored) {
    parts.push('mirrored')
  }

  return parts.join(', ')
}

// An angle in radians as the equivalent one from -π (excluded) to π.
function wrapAngle(angle: number): number {
  const turns = Math.round(angle / (2 * Math.PI))
  const wrapped = angle - turns * 2 * Math.PI

  return wrapped <= -Math.PI ? wrapped + 2 * Math.PI : wrapped
}

export function readElementCoordinateTransforms(
  attrs: Readonly<Record<string, unknown>>,
): readonly SpatialDataCoordinateTransform[] {
  const metadataRoot = recordOrNull(attrs.ome) ?? attrs
  const multiscales = metadataRoot.multiscales
  const multiscale = Array.isArray(multiscales) ? recordOrNull(multiscales[0]) : null
  const transformations = Array.isArray(multiscale?.coordinateTransformations)
    ? multiscale.coordinateTransformations
    : Array.isArray(attrs.coordinateTransformations)
      ? attrs.coordinateTransformations
      : []
  const transforms: SpatialDataCoordinateTransform[] = []

  for (const transformation of transformations) {
    const record = recordOrNull(transformation)
    const coordinateSystem = transformationSystemName(record?.output)

    if (record === null || coordinateSystem === undefined) {
      continue
    }

    try {
      transforms.push({
        coordinateSystem,
        affine: transformationToAffine(record, transformationAxes(record.input) ?? []),
      })
    } catch (error) {
      // An element stays usable in its other coordinate systems when one of
      // its transformations cannot be represented as a planar affine.
      if (!(error instanceof SpatialDataTransformUnsupportedError)) {
        throw error
      }
    }
  }

  return transforms
}

export function transformationToAffine(
  transformation: unknown,
  inheritedInputAxes: readonly string[],
): Affine2D {
  const record = recordOrNull(transformation)

  if (record === null) {
    throw new SpatialDataTransformUnsupportedError(
      'SpatialData coordinate transformation is not an object.',
    )
  }

  const inputAxes = transformationAxes(record.input) ?? inheritedInputAxes
  const type = record.type

  if (type === 'identity') {
    return IDENTITY_AFFINE
  }

  if (type === 'scale') {
    const values = numberArray(record.scale, 'scale')
    return {
      ...IDENTITY_AFFINE,
      a: axisValue(values, inputAxes, 'x', 1),
      e: axisValue(values, inputAxes, 'y', 1),
    }
  }

  if (type === 'translation') {
    const values = numberArray(record.translation, 'translation')
    return {
      ...IDENTITY_AFFINE,
      c: axisValue(values, inputAxes, 'x', 0),
      f: axisValue(values, inputAxes, 'y', 0),
    }
  }

  if (type === 'affine') {
    return affineMatrixToAffine(
      record.affine,
      inputAxes,
      transformationAxes(record.output) ?? inputAxes,
    )
  }

  if (type === 'mapAxis') {
    return mapAxisToAffine(record.mapAxis, inputAxes)
  }

  if (type === 'sequence') {
    if (!Array.isArray(record.transformations)) {
      throw new SpatialDataTransformUnsupportedError(
        'SpatialData sequence transformation is missing its transformations.',
      )
    }

    let affine = IDENTITY_AFFINE
    let axes = inputAxes

    for (const step of record.transformations) {
      affine = composeAffine(transformationToAffine(step, axes), affine)
      axes = transformationAxes(recordOrNull(step)?.output) ?? axes
    }

    return affine
  }

  throw new SpatialDataTransformUnsupportedError(
    `SpatialData coordinate transformation type ${String(type)} is not supported.`,
  )
}

function affineMatrixToAffine(
  value: unknown,
  inputAxes: readonly string[],
  outputAxes: readonly string[],
): Affine2D {
  if (!Array.isArray(value)) {
    throw new SpatialDataTransformUnsupportedError(
      'SpatialData affine transformation is missing its matrix.',
    )
  }

  const rows = value.map((row) => numberArray(row, 'affine row'))
  const inputX = inputAxes.indexOf('x')
  const inputY = inputAxes.indexOf('y')
  const outputX = outputAxes.indexOf('x')
  const outputY = outputAxes.indexOf('y')
  const rowX = rows[outputX]
  const rowY = rows[outputY]

  if (inputX < 0 || inputY < 0 || rowX === undefined || rowY === undefined) {
    throw new SpatialDataTransformUnsupportedError(
      'SpatialData affine transformation does not map x and y axes.',
    )
  }

  const translationColumn = inputAxes.length

  return {
    a: rowX[inputX] ?? 0,
    b: rowX[inputY] ?? 0,
    c: rowX[translationColumn] ?? 0,
    d: rowY[inputX] ?? 0,
    e: rowY[inputY] ?? 0,
    f: rowY[translationColumn] ?? 0,
  }
}

function mapAxisToAffine(value: unknown, inputAxes: readonly string[]): Affine2D {
  const mapping = recordOrNull(value)

  if (mapping === null) {
    throw new SpatialDataTransformUnsupportedError(
      'SpatialData mapAxis transformation is missing its axis mapping.',
    )
  }

  const sourceForX = typeof mapping.x === 'string' ? mapping.x : 'x'
  const sourceForY = typeof mapping.y === 'string' ? mapping.y : 'y'

  if (
    !['x', 'y'].includes(sourceForX) ||
    !['x', 'y'].includes(sourceForY) ||
    (inputAxes.length > 0 &&
      (!inputAxes.includes(sourceForX) || !inputAxes.includes(sourceForY)))
  ) {
    throw new SpatialDataTransformUnsupportedError(
      'SpatialData mapAxis transformation must map between x and y axes.',
    )
  }

  return {
    a: sourceForX === 'x' ? 1 : 0,
    b: sourceForX === 'y' ? 1 : 0,
    c: 0,
    d: sourceForY === 'x' ? 1 : 0,
    e: sourceForY === 'y' ? 1 : 0,
    f: 0,
  }
}

function axisValue(
  values: readonly number[],
  axes: readonly string[],
  axis: 'x' | 'y',
  fallback: number,
): number {
  const index = axes.indexOf(axis)

  if (index >= 0) {
    return values[index] ?? fallback
  }

  // Without declared axes, assume the trailing values are (..., y, x) for
  // images and (x, y) for two-value vectors such as shapes.
  if (values.length === 2) {
    return values[axis === 'x' ? 0 : 1] ?? fallback
  }

  return values[values.length - (axis === 'x' ? 1 : 2)] ?? fallback
}

function transformationSystemName(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }

  const name = recordOrNull(value)?.name
  return typeof name === 'string' && name.length > 0 ? name : undefined
}

function transformationAxes(value: unknown): readonly string[] | undefined {
  const axes = recordOrNull(value)?.axes

  if (!Array.isArray(axes)) {
    return undefined
  }

  return axes.map((axis) =>
    typeof axis === 'string' ? axis : String(recordOrNull(axis)?.name ?? ''),
  )
}

function numberArray(value: unknown, label: string): readonly number[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === 'number' && Number.isFinite(item))
  ) {
    throw new SpatialDataTransformUnsupportedError(
      `SpatialData ${label} must be an array of finite numbers.`,
    )
  }

  return value
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
