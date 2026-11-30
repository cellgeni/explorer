import { useState, type PointerEvent } from 'react'
import {
  dataPointsToPathOverlay,
  hasMinimumPointStep,
  roiBboxToScreenRect,
  roiSelectionFromBox,
  roiSelectionFromLasso,
  roiSelectionToScreenPath,
  type RoiDraft,
} from '../../components/viewerRoiInteraction'
import { pointerEventToDataPoint } from '../../components/viewerNavigation'
import { scaleFromZoom } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import type { OverviewViewState } from '../../rendering/deckLayers'
import type { PanelSize } from './panelBoundaries'

// Box and Lasso selection in a panel, drawn as the main view draws them
// (ViewerCore): a box from where the drag starts to where it ends, a lasso
// through a point every 4 screen px, simplified to 1 px when it closes.
// What it draws is in the coordinates the panel shows.
export function PanelSelectLayer({
  mode,
  viewState,
  size,
  onSelect,
}: {
  readonly mode: 'box' | 'lasso'
  readonly viewState: OverviewViewState
  readonly size: PanelSize | null
  readonly onSelect: (selection: RoiSelection) => void
}) {
  const [draft, setDraft] = useState<RoiDraft | null>(null)

  if (size === null || size.width <= 0 || size.height <= 0) return null

  const point = (event: PointerEvent<HTMLDivElement>) =>
    pointerEventToDataPoint(event, viewState, size)
  const scale = scaleFromZoom(viewState.zoom)
  const path =
    draft?.kind === 'lasso'
      ? dataPointsToPathOverlay([...draft.points, draft.current], viewState, size, true)
      : null
  const rect =
    draft?.kind === 'box'
      ? roiBboxToScreenRect(
          roiSelectionFromBox(draft.start, draft.current)?.bbox ?? null,
          viewState,
          size,
        )
      : null

  return (
    <div
      className="roi-draw-layer active"
      aria-hidden="true"
      onPointerDown={(event) => {
        if (event.button !== 0) return

        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        const start = point(event)
        setDraft(
          mode === 'box'
            ? { kind: 'box', start, current: start }
            : { kind: 'lasso', points: [start], current: start },
        )
      }}
      onPointerMove={(event) => {
        if (draft === null) return

        event.preventDefault()
        const current = point(event)
        setDraft((previous) => {
          if (previous === null) return null
          if (previous.kind === 'box') return { ...previous, current }

          const last = previous.points[previous.points.length - 1] ?? previous.current
          return {
            ...previous,
            points: hasMinimumPointStep(last, current, 4 / scale)
              ? [...previous.points, current]
              : previous.points,
            current,
          }
        })
      }}
      onPointerUp={(event) => {
        if (draft === null) return

        event.preventDefault()
        const end = point(event)
        const selection =
          draft.kind === 'box'
            ? roiSelectionFromBox(draft.start, end)
            : roiSelectionFromLasso([...draft.points, end], 1 / scale)
        setDraft(null)
        if (selection !== null) onSelect(selection)
      }}
      onPointerCancel={() => {
        setDraft(null)
      }}
    >
      {path === null ? null : (
        <svg className="roi-path-svg" focusable="false" aria-hidden="true">
          <path className="roi-path-casing" d={path.d} />
          <path className="roi-lasso-path is-draft" d={path.d} />
        </svg>
      )}
      {rect === null ? null : (
        <span
          className="roi-rectangle"
          style={{
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          }}
        />
      )}
    </div>
  )
}

// The panel's selection, outlined as the main view outlines its own.
export function PanelSelectionOutline({
  selection,
  viewState,
  size,
}: {
  readonly selection: RoiSelection
  readonly viewState: OverviewViewState
  readonly size: PanelSize | null
}) {
  if (size === null || size.width <= 0 || size.height <= 0) return null

  const d = roiSelectionToScreenPath(selection, viewState, size)
  if (d === null) return null

  return (
    <svg
      className="roi-path-svg linked-section-selection"
      focusable="false"
      aria-hidden="true"
    >
      <path className="roi-path-casing" d={d} />
      <path className="roi-lasso-path" d={d} />
    </svg>
  )
}
