import { useState, type PointerEvent } from 'react'
import { MeasurementOverlay } from '../../components/viewerMeasurementOverlay'
import {
  hasMinimumMeasurementDistance,
  measurementOverlayModel,
  type MeasurementLine,
} from '../../components/viewerMeasurements'
import { pointerEventToDataPoint } from '../../components/viewerNavigation'
import type { DataPoint } from '../../data/coords'
import type { OverviewViewState } from '../../rendering/deckLayers'
import type { PanelSize } from './panelBoundaries'

// A panel's Measure tool, as the main view's: with it on, a drag draws a line
// and its length, in the coordinates the panel shows (the open dataset's,
// for a section a transform moves). Lines shorter than 3 screen px are
// ignored. The line stays while the tool is on, and goes when it is off.

interface Drawn {
  readonly draft: { readonly start: DataPoint; readonly current: DataPoint } | null
  readonly line: MeasurementLine | null
}

const NONE: Drawn = { draft: null, line: null }

export function PanelMeasureLayer({
  enabled,
  viewState,
  size,
}: {
  readonly enabled: boolean
  readonly viewState: OverviewViewState
  readonly size: PanelSize | null
}) {
  const [drawn, setDrawn] = useState<Drawn>(NONE)
  const [wasEnabled, setWasEnabled] = useState(enabled)
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled)
    setDrawn(NONE)
  }

  if (!enabled || size === null || size.width <= 0 || size.height <= 0) return null

  const point = (event: PointerEvent<HTMLDivElement>) =>
    pointerEventToDataPoint(event, viewState, size)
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
        const start = point(event)
        setDrawn({ draft: { start, current: start }, line: null })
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
        if (drawn.draft === null) return

        event.preventDefault()
        const line = { start: drawn.draft.start, end: point(event) }
        setDrawn({
          draft: null,
          line: hasMinimumMeasurementDistance(line, viewState) ? line : null,
        })
      }}
      onPointerCancel={() => {
        setDrawn((previous) => ({ ...previous, draft: null }))
      }}
    >
      {shown === null ? null : (
        <MeasurementOverlay
          model={measurementOverlayModel(shown, viewState, size, 'um', 1)}
        />
      )}
    </div>
  )
}
