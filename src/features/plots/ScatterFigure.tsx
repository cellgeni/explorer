import { memo, useId, useMemo, useState, type PointerEvent } from 'react'
import { PANEL_PLOT_PAINT } from './plotModel'
import type { PlotGate } from './plotScatter'
import { gateFromBox, scatterSvg, type ScatterPlotModel } from './scatterPlot'
import { SvgTree } from './SvgTree'

// Gene against gene in the panel (plan 35-D8): the plot's SVG, with the
// plot area taking a drag as the gate's box. A click without a drag clears
// the gate. The gate's fields under the plot do the same from the keyboard.

interface DragBox {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

// Smaller than this either way, a drag is a click.
const MIN_DRAG_PIXELS = 4

export const ScatterFigure = memo(function ScatterFigure({
  plot,
  onGateChange,
}: {
  readonly plot: ScatterPlotModel
  readonly onGateChange: ((gate: PlotGate | null) => void) | null
}) {
  const idPrefix = useId().replaceAll(':', '')
  // The panel draws the bins from their blob: URL; files keep the data: URL.
  const node = useMemo(
    () =>
      scatterSvg(
        { ...plot, image: plot.screenImage },
        PANEL_PLOT_PAINT,
        `scatter-plot-${idPrefix}`,
      ),
    [idPrefix, plot],
  )
  const [drag, setDrag] = useState<DragBox | null>(null)
  const { left, top, size } = plot.area

  const pointIn = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const clamp = (value: number) => Math.min(size, Math.max(0, value))
    return { x: clamp(event.clientX - rect.left), y: clamp(event.clientY - rect.top) }
  }

  return (
    <div className="plots-figure">
      <div className="plots-scatter">
        <SvgTree node={node} />
        {onGateChange === null ? null : (
          <div
            className="plots-scatter-area"
            title="Drag a box to gate the cells inside it; click to clear the gate"
            style={{ left, top, width: size, height: size }}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.currentTarget.setPointerCapture(event.pointerId)
              const { x, y } = pointIn(event)
              setDrag({ x0: x, y0: y, x1: x, y1: y })
            }}
            onPointerMove={(event) => {
              if (drag === null) return
              const { x, y } = pointIn(event)
              setDrag({ ...drag, x1: x, y1: y })
            }}
            onPointerUp={(event) => {
              if (drag === null) return
              const { x, y } = pointIn(event)
              const box = { ...drag, x1: x, y1: y }
              setDrag(null)
              const dragged =
                Math.abs(box.x1 - box.x0) >= MIN_DRAG_PIXELS ||
                Math.abs(box.y1 - box.y0) >= MIN_DRAG_PIXELS
              onGateChange(dragged ? gateFromBox(plot, box) : null)
            }}
            onPointerCancel={() => {
              setDrag(null)
            }}
          >
            {drag === null ? null : (
              <div
                className="plots-scatter-drag"
                style={{
                  left: Math.min(drag.x0, drag.x1),
                  top: Math.min(drag.y0, drag.y1),
                  width: Math.abs(drag.x1 - drag.x0),
                  height: Math.abs(drag.y1 - drag.y0),
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
})
