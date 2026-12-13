import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { formatPlotNumber, SCREEN_LABEL_MAX_CHARS, truncateLabel } from './plotModel'
import {
  divergingColour,
  isDarkColour,
  NEIGHBOURHOOD_VALUE_LABELS,
  neighbourhoodCellTitle,
  neighbourhoodTileSize,
  type NeighbourhoodCell,
  type NeighbourhoodPlotModel,
} from './neighbourhoodPlot'
import { useEscapeHidesTip } from '../../components/ui/useEscapeHidesTip'

// The neighbourhood matrix in the panel (plan 33-D5, D10), drawn as the
// heatmap is: tiles on a canvas, class labels as text down the side and
// along the top, a tip for the tile under the pointer. The table under Show
// numbers is its text alternative.
export function NeighbourhoodFigure({ plot }: { readonly plot: NeighbourhoodPlotModel }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tipRef = useRef<HTMLParagraphElement>(null)
  const [hovered, setHovered] = useState<NeighbourhoodCell | null>(null)
  // The tile whose tip Escape hid, until the pointer leaves it.
  const dismissedRef = useRef<NeighbourhoodCell | null>(null)
  const descriptionId = useId()
  useEscapeHidesTip(hovered !== null, () => {
    dismissedRef.current = hovered
    setHovered(null)
  })
  const count = plot.groups.length
  const tile = neighbourhoodTileSize(count)
  const size = count * tile

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d') ?? null
    if (canvas === null || context === null) return
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1)
    canvas.width = Math.round(size * pixelRatio)
    canvas.height = Math.round(size * pixelRatio)
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    context.clearRect(0, 0, size, size)
    const dark = isDarkColour(
      getComputedStyle(canvas).getPropertyValue('--surface-1').trim() || '#161614',
    )
    for (const cell of plot.cells) {
      if (cell.position === null) continue
      context.fillStyle = divergingColour(cell.position, dark)
      context.fillRect(cell.columnIndex * tile, cell.rowIndex * tile, tile, tile)
    }
  }, [plot, size, tile])

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const columnIndex = Math.floor((event.clientX - rect.left) / tile)
    const rowIndex = Math.floor((event.clientY - rect.top) / tile)
    const cell =
      rowIndex >= 0 && rowIndex < count && columnIndex >= 0 && columnIndex < count
        ? (plot.cells[rowIndex * count + columnIndex] ?? null)
        : null
    if (cell !== null && cell === dismissedRef.current) return
    dismissedRef.current = null
    if (cell !== hovered) setHovered(cell)
  }

  const range = formatPlotNumber(plot.range)

  return (
    <div
      className={`plots-heatmap${tile < 16 ? ' plots-heatmap--compact' : ''}`}
      style={
        {
          '--heatmap-row': `${tile}px`,
          '--heatmap-column': `${tile}px`,
        } as CSSProperties
      }
    >
      {/* Classes across, cut in the middle as down the side, with room for
          the whole of what is kept (a11y-ui review ISS-125). */}
      <ol className="plots-heatmap-genes plots-heatmap-classes" aria-hidden="true">
        {plot.groups.map((group) => (
          <li key={group.id} title={group.label}>
            {truncateLabel(group.label, SCREEN_LABEL_MAX_CHARS)}
          </li>
        ))}
      </ol>
      <ol className="plots-heatmap-groups" aria-hidden="true">
        {plot.groups.map((group) => (
          <li key={group.id} title={group.label}>
            {/* Cut in the middle, so "… T cell 1" and "… T cell 2" differ
                (a11y-ui review ISS-125); the title has it whole. */}
            <span className="plots-heatmap-label">
              {truncateLabel(group.label, SCREEN_LABEL_MAX_CHARS)}
            </span>
            <span className="plots-heatmap-swatch" style={{ background: group.color }} />
          </li>
        ))}
      </ol>
      <div
        className="plots-heatmap-grid"
        role="img"
        aria-label={plot.summary}
        aria-describedby={descriptionId}
      >
        {/* What the colours mean (a11y-ui review ISS-128). */}
        <p id={descriptionId} className="visually-hidden">
          {`Colour: ${NEIGHBOURHOOD_VALUE_LABELS[plot.value]}; blue below 0, fewer pairs than expected by chance, and red above 0, more${plot.range > 0 ? `, from −${range} to ${range}` : ''}.`}
        </p>
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          style={{ width: size, height: size }}
          onPointerMove={handlePointerMove}
          onPointerLeave={(event) => {
            // The tip stays while the pointer is on it (WCAG 1.4.13, a11y-ui
            // review ISS-119).
            if (event.relatedTarget === tipRef.current) return
            dismissedRef.current = null
            setHovered(null)
          }}
        />
        {hovered === null ? null : (
          <p
            ref={tipRef}
            className="plots-heatmap-tip"
            aria-hidden="true"
            onPointerLeave={(event) => {
              if (event.relatedTarget === canvasRef.current) return
              dismissedRef.current = null
              setHovered(null)
            }}
            style={
              hovered.columnIndex < count / 2
                ? {
                    top: hovered.rowIndex * tile,
                    left: (hovered.columnIndex + 1) * tile,
                  }
                : {
                    top: hovered.rowIndex * tile,
                    right: (count - hovered.columnIndex) * tile,
                  }
            }
          >
            {neighbourhoodCellTitle(plot, hovered)}
          </p>
        )}
      </div>
      <div className="plots-heatmap-legend">
        <span>{NEIGHBOURHOOD_VALUE_LABELS[plot.value]}</span>
        <span
          className="plots-heatmap-bar plots-heatmap-bar--diverging"
          ref={(bar) => {
            if (bar === null) return
            const dark = isDarkColour(
              getComputedStyle(bar).getPropertyValue('--surface-1').trim() || '#161614',
            )
            bar.style.background = `linear-gradient(to right, ${[-1, -0.5, 0, 0.5, 1]
              .map((position) => divergingColour(position, dark))
              .join(', ')})`
          }}
        />
        <span className="plots-heatmap-ends plots-heatmap-ends--diverging">
          <span>{plot.range > 0 ? `−${range}` : ''}</span>
          <span>0</span>
          <span>{plot.range > 0 ? range : ''}</span>
        </span>
        {/* What the ends mean, in view (a11y-ui review ISS-149). */}
        <span className="plots-heatmap-meaning">
          Blue: fewer pairs than by chance. Red: more.
        </span>
      </div>
    </div>
  )
}
