import type { CSSProperties } from 'react'
import type { DataPoint } from '../data/coords'
import { micrometers, scaleFromZoom } from '../data/coords'
import type { CssViewportSize } from '../rendering/morphologyCanvas'
import { boundaryRings } from '../rendering/boundaryRings'
import type { CellBoundaryDatum, OverviewViewState } from '../rendering/deckLayers'

export const DEFAULT_MICROMETERS_PER_PIXEL = 0.2125

const SCALE_BAR_TARGET_WIDTH_PIXELS = 96
const SCALE_BAR_MIN_WIDTH_PIXELS = 44
const SCALE_BAR_MAX_VIEWPORT_RATIO = 0.5

export type ViewerDistanceUnit = 'um' | 'px'

export interface MeasurementLine {
  readonly start: DataPoint
  readonly end: DataPoint
}

export interface ScreenPoint {
  readonly x: number
  readonly y: number
}

export interface ScaleBarModel {
  readonly label: string
  readonly widthPixels: number
}

export interface MeasurementOverlayModel {
  readonly start: ScreenPoint
  readonly end: ScreenPoint
  readonly label: string
  readonly labelStyle: CSSProperties
  readonly isDraft: boolean
}

export function rawDataPointToScreen(
  point: DataPoint,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): ScreenPoint {
  const scale = scaleFromZoom(viewState.zoom)
  const offsetX = viewport.width / 2 - viewState.target[0] * scale
  const offsetY = viewport.height / 2 + viewState.target[1] * scale

  return {
    x: point.x * scale + offsetX,
    y: point.y * scale + offsetY,
  }
}

export function measurementOverlayModel(
  measurement: MeasurementLine & { readonly isDraft: boolean },
  viewState: OverviewViewState,
  viewport: CssViewportSize,
  unit: ViewerDistanceUnit,
  micrometersPerPixel: number,
  physicalUnitLabel = 'µm',
): MeasurementOverlayModel {
  const start = rawDataPointToScreen(measurement.start, viewState, viewport)
  const end = rawDataPointToScreen(measurement.end, viewState, viewport)

  return {
    start,
    end,
    isDraft: measurement.isDraft,
    label: formatMeasurementDistance(
      measurementDistanceMicrometers(measurement),
      unit,
      micrometersPerPixel,
      physicalUnitLabel,
    ),
    labelStyle: measurementLabelAnchor(start, end, viewport),
  }
}

// Where the distance label's bottom centre sits: a little above the line's
// midpoint, kept inside the frame.
export function measurementLabelAnchor(
  start: ScreenPoint,
  end: ScreenPoint,
  viewport: CssViewportSize,
): { readonly left: number; readonly top: number } {
  const midpoint = {
    x: (start.x + end.x) / 2,
    y: (start.y + end.y) / 2,
  }

  return {
    left: Math.max(8, Math.min(viewport.width - 8, midpoint.x)),
    top: Math.max(24, Math.min(viewport.height - 8, midpoint.y - 8)),
  }
}

// A measurement being placed. A drag draws it from press to release. A click
// places its first end and the line follows the pointer until a second click
// places the other; Enter places an end at the view's centre, and the line
// follows the centre as the view moves (a11y-ui review ISS-104).
export interface MeasurementDraft {
  readonly start: DataPoint
  readonly current: DataPoint
  // How the first end was placed; unset while dragging.
  readonly placedBy?: 'click' | 'key'
}

export interface MeasurementPlacement {
  readonly draft: MeasurementDraft | null
  readonly line: MeasurementLine | null
}

// The point under the keyboard crosshair (data µm, y down).
export function viewCentreDataPoint(viewState: OverviewViewState): DataPoint {
  return {
    x: micrometers(viewState.target[0] ?? 0),
    y: micrometers(-(viewState.target[1] ?? 0)),
  }
}

// A press, or Enter, at `point`: it finishes a line whose first end is
// placed, if the line is long enough, or else starts one (a drag for a
// press, a placed end for Enter).
export function placeMeasurementEnd(
  draft: MeasurementDraft | null,
  point: DataPoint,
  viewState: OverviewViewState,
  placedBy?: 'key',
): MeasurementPlacement {
  if (draft?.placedBy !== undefined) {
    const line = { start: draft.start, end: point }

    return hasMinimumMeasurementDistance(line, viewState)
      ? { draft: null, line }
      : { draft, line: null }
  }

  return {
    draft:
      placedBy === undefined
        ? { start: point, current: point }
        : { start: point, current: point, placedBy },
    line: null,
  }
}

// A release ends a drag. One too short to measure is a click: its first end
// stays placed. Returns null when there is no drag to end.
export function releaseMeasurement(
  draft: MeasurementDraft | null,
  point: DataPoint,
  viewState: OverviewViewState,
): MeasurementPlacement | null {
  if (draft === null || draft.placedBy !== undefined) return null

  const line = { start: draft.start, end: point }

  return hasMinimumMeasurementDistance(line, viewState)
    ? { draft: null, line }
    : { draft: { start: draft.start, current: point, placedBy: 'click' }, line: null }
}

export function hasMinimumMeasurementDistance(
  measurement: MeasurementLine,
  viewState: OverviewViewState,
): boolean {
  return measurementDistanceMicrometers(measurement) * scaleFromZoom(viewState.zoom) >= 3
}

export function measurementDistanceMicrometers(measurement: MeasurementLine): number {
  return Math.hypot(
    measurement.end.x - measurement.start.x,
    measurement.end.y - measurement.start.y,
  )
}

// `physicalUnitLabel` names the data unit: µm, or "units" for datasets whose
// coordinate system has no known physical size.
export function formatMeasurementDistance(
  distanceMicrometers: number,
  unit: ViewerDistanceUnit,
  micrometersPerPixel: number,
  physicalUnitLabel = 'µm',
): string {
  if (unit === 'px') {
    return `${formatScaleDistance(distanceMicrometers / safeMicrometersPerPixel(micrometersPerPixel))} px`
  }

  return `${formatScaleDistance(distanceMicrometers)} ${physicalUnitLabel}`
}

export function scaleBarModel(
  viewState: OverviewViewState,
  viewport: CssViewportSize,
  unit: ViewerDistanceUnit,
  micrometersPerPixel: number,
  physicalUnitLabel = 'µm',
): ScaleBarModel | null {
  const scale = scaleFromZoom(viewState.zoom)
  const targetWidthPixels = Math.max(
    SCALE_BAR_MIN_WIDTH_PIXELS,
    Math.min(
      SCALE_BAR_TARGET_WIDTH_PIXELS,
      viewport.width * SCALE_BAR_MAX_VIEWPORT_RATIO,
    ),
  )

  if (!Number.isFinite(scale) || scale <= 0 || targetWidthPixels <= 0) {
    return null
  }

  const pixelSize = safeMicrometersPerPixel(micrometersPerPixel)
  const unitMicrometers = unit === 'px' ? pixelSize : 1
  const rawUnitDistance = targetWidthPixels / (scale * unitMicrometers)
  const unitDistance = niceScaleDistance(rawUnitDistance)
  const widthPixels = unitDistance * unitMicrometers * scale

  return {
    label: `${formatScaleDistance(unitDistance)} ${unit === 'px' ? 'px' : physicalUnitLabel}`,
    widthPixels,
  }
}

export function safeMicrometersPerPixel(micrometersPerPixel: number): number {
  return Number.isFinite(micrometersPerPixel) && micrometersPerPixel > 0
    ? micrometersPerPixel
    : DEFAULT_MICROMETERS_PER_PIXEL
}

export function formatCoordinateValue(value: number): string {
  return value.toLocaleString(undefined, {
    maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1,
    useGrouping: false,
  })
}

function niceScaleDistance(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) {
    return 1
  }

  const exponent = Math.floor(Math.log10(distance))
  const base = 10 ** exponent
  const normalizedDistance = distance / base
  const multiplier = normalizedDistance >= 5 ? 5 : normalizedDistance >= 2 ? 2 : 1

  return multiplier * base
}

function formatScaleDistance(distance: number): string {
  if (distance >= 100) {
    return Math.round(distance).toLocaleString()
  }

  if (distance >= 10) {
    return formatScaleDistanceWithPrecision(distance, 1)
  }

  if (distance >= 1) {
    return formatScaleDistanceWithPrecision(distance, 2)
  }

  const fractionDigits = Math.min(
    6,
    Math.max(2, Math.ceil(Math.abs(Math.log10(distance))) + 1),
  )

  return formatScaleDistanceWithPrecision(distance, fractionDigits)
}

function formatScaleDistanceWithPrecision(
  distance: number,
  fractionDigits: number,
): string {
  return Number(distance.toFixed(fractionDigits)).toLocaleString()
}

// A ring's corners: a closed ring (GeoJSON, Xenium) repeats its first point
// at the end, which is not a corner of its own (12 sides read 12, not 13).
export function ringVertexCount(polygon: readonly ArrayLike<number>[]): number {
  const first = polygon[0]
  const last = polygon.at(-1)
  return polygon.length > 1 &&
    first !== undefined &&
    last !== undefined &&
    first[0] === last[0] &&
    first[1] === last[1]
    ? polygon.length - 1
    : polygon.length
}

// The corners of an outline: those of every ring, so an outline with holes or
// several parts counts them all.
export function boundaryVertexCount(
  boundary: Pick<CellBoundaryDatum, 'polygon' | 'parts'>,
): number {
  if (boundary.parts === undefined) {
    return ringVertexCount(boundary.polygon)
  }

  return boundaryRings(boundary).reduce((sum, ring) => sum + ringVertexCount(ring), 0)
}
