import { describe, expect, it } from 'vitest'
import { micrometers } from '../data/coords'
import {
  formatCoordinateValue,
  hasMinimumMeasurementDistance,
  measurementOverlayModel,
  placeMeasurementEnd,
  rawDataPointToScreen,
  releaseMeasurement,
  safeMicrometersPerPixel,
  scaleBarModel,
  viewCentreDataPoint,
} from './viewerMeasurements'

const viewState = {
  target: [50, -25, 0] as [number, number, number],
  zoom: 0,
  minZoom: -8,
  maxZoom: 8,
}

const viewport = { width: 200, height: 100 }

describe('viewerMeasurements', () => {
  it('projects raw data points to screen space', () => {
    expect(
      rawDataPointToScreen(
        { x: micrometers(50), y: micrometers(-25) },
        viewState,
        viewport,
      ),
    ).toEqual({
      x: 100,
      y: 0,
    })
  })

  it('builds measurement overlay models with formatted labels', () => {
    const model = measurementOverlayModel(
      {
        start: { x: micrometers(0), y: micrometers(0) },
        end: { x: micrometers(3), y: micrometers(4) },
        isDraft: false,
      },
      viewState,
      viewport,
      'um',
      0.5,
    )

    expect(model.label).toBe('5 µm')
    expect(model.isDraft).toBe(false)
    expect(model.labelStyle.left).toBeGreaterThanOrEqual(8)
  })

  it('models scale bars and measurement thresholds', () => {
    expect(scaleBarModel(viewState, viewport, 'um', 0.5)).toMatchObject({
      label: '50 µm',
      widthPixels: 50,
    })
    expect(
      hasMinimumMeasurementDistance(
        {
          start: { x: micrometers(0), y: micrometers(0) },
          end: { x: micrometers(2), y: micrometers(0) },
        },
        viewState,
      ),
    ).toBe(false)
  })

  // a11y-ui review ISS-104: a click at each end, or Enter at each end, as
  // well as a drag.
  it('places a line by a drag, by two clicks and by Enter at each end', () => {
    const at = (x: number, y: number) => ({ x: micrometers(x), y: micrometers(y) })

    // A drag: press, then release 10 µm away (10 px at zoom 0).
    const pressed = placeMeasurementEnd(null, at(0, 0), viewState)
    expect(pressed).toEqual({ draft: { start: at(0, 0), current: at(0, 0) }, line: null })
    expect(releaseMeasurement(pressed.draft, at(10, 0), viewState)).toEqual({
      draft: null,
      line: { start: at(0, 0), end: at(10, 0) },
    })

    // A click leaves the first end placed; a second press finishes the line,
    // and its release does nothing.
    const clicked = releaseMeasurement(pressed.draft, at(1, 0), viewState)
    expect(clicked).toEqual({
      draft: { start: at(0, 0), current: at(1, 0), placedBy: 'click' },
      line: null,
    })
    expect(placeMeasurementEnd(clicked?.draft ?? null, at(0, 20), viewState)).toEqual({
      draft: null,
      line: { start: at(0, 0), end: at(0, 20) },
    })
    expect(releaseMeasurement(clicked?.draft ?? null, at(0, 20), viewState)).toBeNull()
    expect(releaseMeasurement(null, at(0, 20), viewState)).toBeNull()

    // A second press too near the first end keeps it placed.
    expect(placeMeasurementEnd(clicked?.draft ?? null, at(1, 1), viewState)).toEqual({
      draft: clicked?.draft,
      line: null,
    })

    // Enter places an end at the view's centre, then the other end.
    const centre = viewCentreDataPoint(viewState)
    expect(centre).toEqual(at(50, 25))
    const keyed = placeMeasurementEnd(null, centre, viewState, 'key')
    expect(keyed.draft).toEqual({ start: centre, current: centre, placedBy: 'key' })
    expect(placeMeasurementEnd(keyed.draft, at(50, 45), viewState, 'key')).toEqual({
      draft: null,
      line: { start: centre, end: at(50, 45) },
    })
  })

  it('normalizes pixel size and coordinate formatting', () => {
    expect(safeMicrometersPerPixel(0)).toBe(0.2125)
    expect(formatCoordinateValue(1.234)).toBe('1.23')
    expect(formatCoordinateValue(12.34)).toBe('12.3')
  })
})
