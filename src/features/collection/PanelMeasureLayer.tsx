import { useEffect, useState, type PointerEvent } from 'react'
import { announce } from '../../components/ui/announce'
import { MeasurementOverlay } from '../../components/viewerMeasurementOverlay'
import {
  formatMeasurementDistance,
  measurementDistanceMicrometers,
  measurementOverlayModel,
  placeMeasurementEnd,
  releaseMeasurement,
  type MeasurementLine,
  type MeasurementPlacement,
} from '../../components/viewerMeasurements'
import { pointerEventToDataPoint } from '../../components/viewerNavigation'
import { MICROMETERS } from '../../data/units'
import type { OverviewViewState } from '../../rendering/deckLayers'
import type { PanelSize } from './panelBoundaries'

// A panel's Measure tool, as the main view's: with it on, a drag, or a click
// at each end (a11y-ui review ISS-104), draws a line and its length, in the
// coordinates the panel shows (the open dataset's, for a section a transform
// moves), labelled in their unit. Lines shorter than 3 screen px are
// ignored. The line stays while the tool is on, and goes when it is off.
// The finished line is reported, so screenshots draw it.

const NONE: MeasurementPlacement = { draft: null, line: null }

export function PanelMeasureLayer({
  enabled,
  viewState,
  size,
  unitLabel = MICROMETERS,
  onLineChange,
}: {
  readonly enabled: boolean
  readonly viewState: OverviewViewState
  readonly size: PanelSize | null
  // "units" where the coordinates shown have none (plan 30).
  readonly unitLabel?: string
  // The finished line shown, in the coordinates the panel shows; null
  // without one.
  readonly onLineChange?: (line: MeasurementLine | null) => void
}) {
  const [drawn, setDrawn] = useState<MeasurementPlacement>(NONE)
  const [wasEnabled, setWasEnabled] = useState(enabled)
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled)
    setDrawn(NONE)
  }
  const shownLine = enabled ? drawn.line : null
  useEffect(() => {
    if (onLineChange === undefined) return
    onLineChange(shownLine)
    return () => {
      onLineChange(null)
    }
  }, [onLineChange, shownLine])

  if (!enabled || size === null || size.width <= 0 || size.height <= 0) return null

  const point = (event: PointerEvent<HTMLDivElement>) =>
    pointerEventToDataPoint(event, viewState, size)
  const place = (placement: MeasurementPlacement) => {
    setDrawn(placement)
    if (placement.line === null) return

    const distance = measurementDistanceMicrometers(placement.line)
    announce(`Measured ${formatMeasurementDistance(distance, 'um', 1, unitLabel)}.`)
  }
  const shown =
    drawn.draft === null
      ? drawn.line === null
        ? null
        : { ...drawn.line, isDraft: false }
      : { start: drawn.draft.start, end: drawn.draft.current, isDraft: true }

  return (
    <div
      className="measurement-draw-layer active"
      aria-hidden="true"
      onPointerDown={(event) => {
        if (event.button !== 0) return

        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        place(placeMeasurementEnd(drawn.draft, point(event), viewState))
      }}
      onPointerMove={(event) => {
        if (drawn.draft === null) return

        event.preventDefault()
        const current = point(event)
        setDrawn((previous) =>
          previous.draft === null
            ? previous
            : { ...previous, draft: { ...previous.draft, current } },
        )
      }}
      onPointerUp={(event) => {
        const placement = releaseMeasurement(drawn.draft, point(event), viewState)
        if (placement === null) return

        event.preventDefault()
        place(placement)
      }}
      onPointerCancel={() => {
        setDrawn((previous) => ({ ...previous, draft: null }))
      }}
    >
      {shown === null ? null : (
        <MeasurementOverlay
          model={measurementOverlayModel(shown, viewState, size, 'um', 1, unitLabel)}
        />
      )}
    </div>
  )
}
