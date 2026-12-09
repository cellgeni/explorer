import type { KeyboardEvent, PointerEvent } from 'react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/ui'
import { announce } from '../../components/ui/announce'
import type {
  AnalysisEmbedding,
  AnalysisEmbeddingElementLabel,
  AnalysisEmbeddingPoint,
} from '../../data/analysisEmbeddings'
import type { AnnotationColorStyle } from '../../rendering/cellStyling'
import { downloadBlob, downloadTextFile } from '../app-shell/appRuntimeModel'
import { plotFileName } from '../plots/plotExport'
import { embeddingCsv } from './embeddingExport'

const EMBEDDING_RENDER_POINT_LIMIT = 120_000
const EMBEDDING_PLOT_FALLBACK_WIDTH = 320
const EMBEDDING_PLOT_FALLBACK_HEIGHT = 190
const EMBEDDING_PLOT_PADDING = 12
const EMPTY_ANNOTATION_STYLES: readonly AnnotationColorStyle[] = []
const UNANNOTATED_EMBEDDING_COLOR = 'rgba(72, 68, 58, 0.34)'
// Points with no class colouring: about 6:1 against the plot's background
// (a11y-ui review ISS-121; it was 0.28 opacity, about 2:1).
const BASE_POINT_COLOR = 'rgba(246, 242, 232, 0.6)'
// The grey of points in no shown class, as it shows on the plot's background.
const UNANNOTATED_LEGEND_COLOR = 'rgb(40, 37, 31)'
// A click picks the point within 9 px; the keyboard's crosshair, which moves
// in steps of 2.5 % of the plot (10 % with Shift), within 16 px, so that
// every point can be reached (a11y-ui review ISS-060).
const POINTER_REACH_PIXELS = 9
const KEYBOARD_REACH_PIXELS = 16
const KEYBOARD_STEP = 0.025
const KEYBOARD_SHIFT_STEP = 0.1
const ELEMENT_SINGULAR = { cells: 'cell', bins: 'bin', spots: 'spot' } as const

interface EmbeddingBounds {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

interface EmbeddingPanelProps {
  readonly embedding: AnalysisEmbedding | null
  readonly annotationStyles?: readonly AnnotationColorStyle[]
  readonly roiElementIds: readonly string[]
  readonly selectedElementId: string | null
  readonly elementLabel?: AnalysisEmbeddingElementLabel
  readonly onSelectElement: (elementId: string) => void
  // Names the exports, as the Plots exports are named.
  readonly datasetUrl?: string | null
}

export function EmbeddingPanel({
  embedding,
  annotationStyles = EMPTY_ANNOTATION_STYLES,
  roiElementIds,
  selectedElementId,
  elementLabel = 'cells',
  onSelectElement,
  datasetUrl = null,
}: EmbeddingPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sampledPoints = useMemo(
    () =>
      embedding === null
        ? []
        : sampleEmbeddingPoints(embedding.points, EMBEDDING_RENDER_POINT_LIMIT),
    [embedding],
  )
  const bounds = useMemo(
    () => (embedding === null ? null : embeddingBounds(embedding.points)),
    [embedding],
  )
  const pointByCellId = useMemo(
    () =>
      embedding === null
        ? new Map<string, AnalysisEmbeddingPoint>()
        : mapEmbeddingPoints(embedding.points),
    [embedding],
  )
  const roiPoints = useMemo(
    () =>
      roiElementIds.flatMap((elementId) => {
        const point = pointByCellId.get(elementId)

        return point === undefined ? [] : [point]
      }),
    [pointByCellId, roiElementIds],
  )
  const annotationPointGroups = useMemo(
    () =>
      annotationStyles.length === 0
        ? []
        : groupEmbeddingPointsByAnnotationColor(sampledPoints, annotationStyles),
    [annotationStyles, sampledPoints],
  )
  const selectedPoint =
    selectedElementId === null ? undefined : pointByCellId.get(selectedElementId)
  // The keyboard's crosshair, as a share of the plot's width and height.
  const [crosshair, setCrosshair] = useState({ x: 0.5, y: 0.5 })
  const keysId = useId()
  // The Embedding panel can be resized (15.2-G), so the plot
  // redraws at its new size.
  const [plotSize, setPlotSize] = useState<string | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return
      const { width, height } = entry.contentRect
      setPlotSize(`${Math.round(width)}x${Math.round(height)}`)
    })
    observer.observe(canvas)
    return () => {
      observer.disconnect()
    }
  }, [embedding])

  useEffect(() => {
    if (embedding === null || bounds === null) {
      return
    }

    const canvas = canvasRef.current

    if (canvas === null) {
      return
    }

    const context = canvas.getContext('2d')

    if (context === null) {
      return
    }

    const rect = canvas.getBoundingClientRect()
    const width = Math.max(
      1,
      Math.round(rect.width || canvas.clientWidth || EMBEDDING_PLOT_FALLBACK_WIDTH),
    )
    const height = Math.max(
      1,
      Math.round(rect.height || canvas.clientHeight || EMBEDDING_PLOT_FALLBACK_HEIGHT),
    )
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1)

    canvas.width = Math.round(width * pixelRatio)
    canvas.height = Math.round(height * pixelRatio)
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    drawEmbeddingPlot(context, width, height, bounds, {
      basePoints: sampledPoints,
      annotationPointGroups,
      hasAnnotationStyles: annotationStyles.length > 0,
      roiPoints,
      selectedPoint,
    })
  }, [
    annotationPointGroups,
    annotationStyles.length,
    bounds,
    embedding,
    plotSize,
    roiPoints,
    sampledPoints,
    selectedPoint,
  ])

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLCanvasElement>) => {
      if (embedding === null || bounds === null) {
        return
      }

      const canvas = canvasRef.current

      if (canvas === null) {
        return
      }

      const rect = canvas.getBoundingClientRect()
      const width = rect.width || canvas.clientWidth || EMBEDDING_PLOT_FALLBACK_WIDTH
      const height = rect.height || canvas.clientHeight || EMBEDDING_PLOT_FALLBACK_HEIGHT
      const point = nearestEmbeddingPoint(
        embedding.points,
        bounds,
        event.clientX - rect.left,
        event.clientY - rect.top,
        width,
        height,
        POINTER_REACH_PIXELS,
      )

      if (point !== null) {
        onSelectElement(point.id)
      }
    },
    [bounds, embedding, onSelectElement],
  )

  // The arrow keys move the crosshair; Enter or Space picks the point nearest
  // it, as a click does (a11y-ui review ISS-060).
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLCanvasElement>) => {
      const step = event.shiftKey ? KEYBOARD_SHIFT_STEP : KEYBOARD_STEP
      const move = (
        {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, -step],
          ArrowDown: [0, step],
        } as const
      )[event.key as 'ArrowLeft']
      if (move !== undefined) {
        event.preventDefault()
        setCrosshair((current) => ({
          x: Math.min(1, Math.max(0, current.x + move[0])),
          y: Math.min(1, Math.max(0, current.y + move[1])),
        }))
        return
      }

      const canvas = canvasRef.current
      if (
        (event.key !== 'Enter' && event.key !== ' ') ||
        embedding === null ||
        bounds === null ||
        canvas === null
      ) {
        return
      }

      event.preventDefault()
      const width = canvas.clientWidth || EMBEDDING_PLOT_FALLBACK_WIDTH
      const height = canvas.clientHeight || EMBEDDING_PLOT_FALLBACK_HEIGHT
      const point = nearestEmbeddingPoint(
        embedding.points,
        bounds,
        crosshair.x * width,
        crosshair.y * height,
        width,
        height,
        KEYBOARD_REACH_PIXELS,
      )
      const noun = ELEMENT_SINGULAR[elementLabel]
      if (point === null) {
        announce(`No ${noun} at the crosshair. Move it with the arrow keys.`)
        return
      }

      onSelectElement(point.id)
      announce(`Selected ${noun} ${point.id}.`)
    },
    [bounds, crosshair, elementLabel, embedding, onSelectElement],
  )

  if (embedding === null) {
    return <p className="embedding-empty">No embedding loaded</p>
  }

  // The classes the points are coloured by, and grey for the others.
  const legendEntries: readonly EmbeddingLegendEntry[] =
    annotationStyles.length === 0
      ? []
      : [
          ...annotationStyles.map((style) => ({
            label: style.label ?? style.id,
            color: style.color,
          })),
          ...(annotationPointGroups.some(
            (group) => group.color === UNANNOTATED_EMBEDDING_COLOR,
          )
            ? [{ label: 'In no shown class', color: UNANNOTATED_LEGEND_COLOR }]
            : []),
        ]

  // The plot's numbers and a picture of it, with its axes and classes
  // (a11y-ui review ISS-120).
  const fileName = (extension: string) =>
    plotFileName(datasetUrl ?? '', embedding.label, null, extension)
  const exportCsv = () => {
    downloadTextFile(
      fileName('csv'),
      embeddingCsv(embedding, annotationStyles, ELEMENT_SINGULAR[elementLabel]),
    )
  }
  const exportPng = () => {
    const canvas = canvasRef.current
    if (bounds === null || canvas === null) return
    const picture = embeddingPicture({
      embedding,
      bounds,
      width: Math.max(canvas.clientWidth, 480),
      height: Math.max(canvas.clientHeight, 360),
      count: `${embedding.points.length.toLocaleString()} ${elementLabel}`,
      layers: {
        basePoints: sampledPoints,
        annotationPointGroups,
        hasAnnotationStyles: annotationStyles.length > 0,
        roiPoints,
        selectedPoint,
      },
      legend: legendEntries,
    })
    picture?.toBlob((blob) => {
      if (blob !== null) downloadBlob(fileName('png'), blob)
    }, 'image/png')
  }

  return (
    <div className="embedding-panel">
      <div className="embedding-plot-frame">
        <span className="embedding-axis embedding-axis-y" aria-hidden="true">
          {embedding.label} 2
        </span>
        <div className="embedding-plot-shell">
          <canvas
            ref={canvasRef}
            className="embedding-plot"
            role="img"
            aria-label={`${embedding.label} embedding, ${embedding.points.length.toLocaleString()} ${elementLabel}`}
            title={`Click a ${ELEMENT_SINGULAR[elementLabel]} to select it; with focus, the arrow keys move a crosshair and Enter selects`}
            aria-describedby={keysId}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Enter Space"
            tabIndex={0}
            onPointerDown={handlePointerDown}
            onKeyDown={handleKeyDown}
          />
          <span
            className="embedding-crosshair"
            style={{ left: `${crosshair.x * 100}%`, top: `${crosshair.y * 100}%` }}
            aria-hidden="true"
          />
          <p id={keysId} className="visually-hidden">
            Arrow keys move the crosshair, further with Shift; Enter selects the{' '}
            {ELEMENT_SINGULAR[elementLabel]} nearest it and centres the spatial view on
            it.
          </p>
        </div>
        <span className="embedding-axis embedding-axis-x" aria-hidden="true">
          {embedding.label} 1
        </span>
      </div>
      <dl className="embedding-summary" aria-label="Embedding link summary">
        <div>
          <dt>
            {elementLabel === 'bins'
              ? 'Bins'
              : elementLabel === 'spots'
                ? 'Spots'
                : 'Cells'}
          </dt>
          <dd>{embedding.points.length.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Shown</dt>
          <dd>{sampledPoints.length.toLocaleString()}</dd>
        </div>
        <div>
          <dt>ROI</dt>
          <dd>{roiPoints.length.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Selected</dt>
          <dd>{selectedPoint === undefined ? '0' : '1'}</dd>
        </div>
      </dl>
      {legendEntries.length === 0 ? null : (
        <ul className="embedding-legend" aria-label="Embedding classes">
          {legendEntries.map((entry) => (
            <li key={entry.label}>
              <span
                className="embedding-legend-swatch"
                style={{ background: entry.color }}
                aria-hidden="true"
              />
              {entry.label}
            </li>
          ))}
        </ul>
      )}
      <div className="embedding-exports">
        <Button
          title={`Save each ${ELEMENT_SINGULAR[elementLabel]}'s ID, ${embedding.label} coordinates and class as CSV`}
          onClick={exportCsv}
        >
          Export CSV
        </Button>
        <Button
          title="Save the plot as a PNG, with its axes and classes"
          onClick={exportPng}
        >
          Export PNG
        </Button>
      </div>
    </div>
  )
}

interface EmbeddingLegendEntry {
  readonly label: string
  readonly color: string
}

const PICTURE_SCALE = 2
const PICTURE_MARGIN = 16
const PICTURE_TITLE_HEIGHT = 24
const PICTURE_AXIS_ROOM = 24
const PICTURE_LEGEND_ROW = 18
const PICTURE_LEGEND_WIDTH = 200

// The plot as the panel draws it, with a title, axis names and its classes,
// on a canvas at twice its size.
function embeddingPicture({
  embedding,
  bounds,
  width,
  height,
  count,
  layers,
  legend,
}: {
  readonly embedding: AnalysisEmbedding
  readonly bounds: EmbeddingBounds
  readonly width: number
  readonly height: number
  readonly count: string
  readonly layers: Parameters<typeof drawEmbeddingPlot>[4]
  readonly legend: readonly EmbeddingLegendEntry[]
}): HTMLCanvasElement | null {
  const legendWidth = legend.length === 0 ? 0 : PICTURE_LEGEND_WIDTH
  const plotLeft = PICTURE_MARGIN + PICTURE_AXIS_ROOM
  const plotTop = PICTURE_MARGIN + PICTURE_TITLE_HEIGHT
  const pictureWidth = plotLeft + width + PICTURE_MARGIN + legendWidth
  const pictureHeight = Math.max(
    plotTop + height + PICTURE_AXIS_ROOM + PICTURE_MARGIN,
    plotTop + legend.length * PICTURE_LEGEND_ROW + PICTURE_MARGIN,
  )
  const canvas = document.createElement('canvas')
  canvas.width = pictureWidth * PICTURE_SCALE
  canvas.height = pictureHeight * PICTURE_SCALE
  const context = canvas.getContext('2d')
  if (context === null) return null

  context.scale(PICTURE_SCALE, PICTURE_SCALE)
  context.fillStyle = '#171511'
  context.fillRect(0, 0, pictureWidth, pictureHeight)
  context.fillStyle = '#f6f2e8'
  context.font = '600 14px system-ui, sans-serif'
  context.textBaseline = 'middle'
  context.fillText(
    `${embedding.label} embedding, ${count}`,
    PICTURE_MARGIN,
    PICTURE_MARGIN + PICTURE_TITLE_HEIGHT / 2,
  )

  context.save()
  context.translate(plotLeft, plotTop)
  drawEmbeddingPlot(context, width, height, bounds, layers)
  context.restore()

  context.fillStyle = '#d9d4c7'
  context.font = '12px system-ui, sans-serif'
  context.textAlign = 'center'
  context.fillText(
    `${embedding.label} 1`,
    plotLeft + width / 2,
    plotTop + height + PICTURE_AXIS_ROOM / 2,
  )
  context.save()
  context.translate(PICTURE_MARGIN + PICTURE_AXIS_ROOM / 2, plotTop + height / 2)
  context.rotate(-Math.PI / 2)
  context.fillText(`${embedding.label} 2`, 0, 0)
  context.restore()

  context.textAlign = 'left'
  const legendLeft = plotLeft + width + PICTURE_MARGIN
  legend.forEach((entry, index) => {
    const y = plotTop + index * PICTURE_LEGEND_ROW + PICTURE_LEGEND_ROW / 2
    context.fillStyle = entry.color
    context.fillRect(legendLeft, y - 5, 10, 10)
    context.fillStyle = '#f6f2e8'
    context.fillText(entry.label, legendLeft + 16, y, PICTURE_LEGEND_WIDTH - 16)
  })

  return canvas
}

function sampleEmbeddingPoints(
  points: readonly AnalysisEmbeddingPoint[],
  limit: number,
): readonly AnalysisEmbeddingPoint[] {
  if (points.length <= limit) {
    return points
  }

  const sampledPoints: AnalysisEmbeddingPoint[] = []
  const step = points.length / limit

  for (let index = 0; index < limit; index += 1) {
    const point = points[Math.floor((index + 0.5) * step)]

    if (point !== undefined) {
      sampledPoints.push(point)
    }
  }

  return sampledPoints
}

function mapEmbeddingPoints(
  points: readonly AnalysisEmbeddingPoint[],
): ReadonlyMap<string, AnalysisEmbeddingPoint> {
  const pointByCellId = new Map<string, AnalysisEmbeddingPoint>()

  for (const point of points) {
    pointByCellId.set(point.id, point)
  }

  return pointByCellId
}

interface EmbeddingPointColorGroup {
  readonly color: string
  readonly points: readonly AnalysisEmbeddingPoint[]
}

function groupEmbeddingPointsByAnnotationColor(
  points: readonly AnalysisEmbeddingPoint[],
  annotations: readonly AnnotationColorStyle[],
): readonly EmbeddingPointColorGroup[] {
  if (points.length === 0 || annotations.length === 0) {
    return []
  }

  const unstyledPointIds = new Set(points.map((point) => point.id))
  const colorByCellId = new Map<string, string>()

  for (const annotation of annotations) {
    const color = hexToCanvasRgba(annotation.color, 0.82)

    for (const cellId of annotation.cellIds) {
      if (unstyledPointIds.has(cellId)) {
        colorByCellId.set(cellId, color)
        unstyledPointIds.delete(cellId)
      }

      if (unstyledPointIds.size === 0) {
        break
      }
    }

    if (unstyledPointIds.size === 0) {
      break
    }
  }

  const pointsByColor = new Map<string, AnalysisEmbeddingPoint[]>()

  for (const point of points) {
    const color = colorByCellId.get(point.id) ?? UNANNOTATED_EMBEDDING_COLOR
    const colorPoints = pointsByColor.get(color)

    if (colorPoints === undefined) {
      pointsByColor.set(color, [point])
    } else {
      colorPoints.push(point)
    }
  }

  return Array.from(pointsByColor, ([color, colorPoints]) => ({
    color,
    points: colorPoints,
  }))
}

function embeddingBounds(points: readonly AnalysisEmbeddingPoint[]): EmbeddingBounds {
  if (points.length === 0) {
    return { minX: 0, maxX: 1, minY: 0, maxY: 1 }
  }

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const point of points) {
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }

  if (minX === maxX) {
    minX -= 0.5
    maxX += 0.5
  }

  if (minY === maxY) {
    minY -= 0.5
    maxY += 0.5
  }

  return { minX, maxX, minY, maxY }
}

function drawEmbeddingPlot(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  bounds: EmbeddingBounds,
  layers: {
    readonly basePoints: readonly AnalysisEmbeddingPoint[]
    readonly annotationPointGroups: readonly EmbeddingPointColorGroup[]
    readonly hasAnnotationStyles: boolean
    readonly roiPoints: readonly AnalysisEmbeddingPoint[]
    readonly selectedPoint: AnalysisEmbeddingPoint | undefined
  },
) {
  context.clearRect(0, 0, width, height)
  context.fillStyle = '#171511'
  context.fillRect(0, 0, width, height)
  // Larger where there are fewer points, so a point stands out from the
  // background (a11y-ui review ISS-121).
  const size = embeddingPointSize(
    layers.hasAnnotationStyles
      ? layers.annotationPointGroups.reduce((sum, group) => sum + group.points.length, 0)
      : layers.basePoints.length,
  )
  const offset = size / 2

  if (layers.hasAnnotationStyles) {
    for (const group of layers.annotationPointGroups) {
      context.fillStyle = group.color

      for (const point of group.points) {
        const [x, y] = embeddingPointToScreen(point, bounds, width, height)
        context.fillRect(x - offset, y - offset, size, size)
      }
    }
  } else {
    context.fillStyle = BASE_POINT_COLOR

    for (const point of layers.basePoints) {
      const [x, y] = embeddingPointToScreen(point, bounds, width, height)
      context.fillRect(x - offset, y - offset, size, size)
    }
  }

  // ROI members are ringed, so their class colour stays and no class colour
  // can be taken for the ROI's (ISS-121).
  context.lineWidth = 1.2
  context.strokeStyle = 'rgba(255, 253, 247, 0.95)'
  for (const point of layers.roiPoints) {
    const [x, y] = embeddingPointToScreen(point, bounds, width, height)
    context.beginPath()
    context.arc(x, y, size / 2 + 2, 0, Math.PI * 2)
    context.stroke()
  }

  if (layers.selectedPoint !== undefined) {
    const [x, y] = embeddingPointToScreen(layers.selectedPoint, bounds, width, height)
    context.beginPath()
    context.arc(x, y, 4.4, 0, Math.PI * 2)
    context.fillStyle = 'rgba(215, 63, 124, 0.98)'
    context.fill()
    context.lineWidth = 1.5
    context.strokeStyle = 'rgba(255, 253, 247, 0.92)'
    context.stroke()
  }
}

// 2 px up to 20,000 points, 1.5 px up to 60,000, 1.2 px beyond, where
// larger marks would merge into one blot.
function embeddingPointSize(count: number): number {
  return count <= 20_000 ? 2 : count <= 60_000 ? 1.5 : 1.2
}

function nearestEmbeddingPoint(
  points: readonly AnalysisEmbeddingPoint[],
  bounds: EmbeddingBounds,
  screenX: number,
  screenY: number,
  width: number,
  height: number,
  reach: number,
): AnalysisEmbeddingPoint | null {
  let nearestPoint: AnalysisEmbeddingPoint | null = null
  let nearestDistanceSquared = reach * reach

  for (const point of points) {
    const [x, y] = embeddingPointToScreen(point, bounds, width, height)
    const dx = x - screenX
    const dy = y - screenY
    const distanceSquared = dx * dx + dy * dy

    if (distanceSquared < nearestDistanceSquared) {
      nearestDistanceSquared = distanceSquared
      nearestPoint = point
    }
  }

  return nearestPoint
}

function embeddingPointToScreen(
  point: AnalysisEmbeddingPoint,
  bounds: EmbeddingBounds,
  width: number,
  height: number,
): readonly [number, number] {
  const plotWidth = Math.max(1, width - EMBEDDING_PLOT_PADDING * 2)
  const plotHeight = Math.max(1, height - EMBEDDING_PLOT_PADDING * 2)
  const xRatio = (point.x - bounds.minX) / Math.max(1e-9, bounds.maxX - bounds.minX)
  const yRatio = (point.y - bounds.minY) / Math.max(1e-9, bounds.maxY - bounds.minY)

  return [
    EMBEDDING_PLOT_PADDING + xRatio * plotWidth,
    EMBEDDING_PLOT_PADDING + (1 - yRatio) * plotHeight,
  ]
}

function hexToCanvasRgba(hexColor: string, alpha: number): string {
  const normalized = hexColor.trim().replace(/^#/, '')

  if (!/^[\da-f]{6}$/i.test(normalized)) {
    return `rgba(215, 63, 124, ${alpha})`
  }

  return `rgba(${Number.parseInt(normalized.slice(0, 2), 16)}, ${Number.parseInt(
    normalized.slice(2, 4),
    16,
  )}, ${Number.parseInt(normalized.slice(4, 6), 16)}, ${alpha})`
}
