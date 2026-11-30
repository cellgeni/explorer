import { useEffect, useRef, useState } from 'react'
import { imagePlaneKey, type ImagePyramidPlane } from '../data/imagePyramid'
import type { LabelRasterSource } from '../datasets/labelRaster'
import { normalizeLayerOpacity } from '../rendering/layerOpacity'
import type { OverviewViewState } from '../rendering/deckLayerTypes'
import type { LabelRasterColorizer } from '../rendering/labelRasterColors'
import {
  LabelRasterRenderer,
  type LabelRasterStatus,
} from '../rendering/labelRasterRenderer'
import type { CssViewportSize } from '../rendering/morphologyCanvas'

export interface LabelRasterCanvasProps {
  readonly source: LabelRasterSource
  // Paints each label; a new one paints the chunks already read again.
  readonly colorizer: LabelRasterColorizer
  readonly opacity: number
  readonly viewState: OverviewViewState
  // The image's plane, for labels that follow it.
  readonly plane?: ImagePyramidPlane
  readonly onStatus?: (status: LabelRasterStatus) => void
  readonly onError?: (error: Error) => void
}

const NO_PLANE: ImagePyramidPlane = {}

// A labels element drawn as a raster over the image and under the cells (see
// LabelRasterRenderer).
export function LabelRasterCanvas({
  source,
  colorizer,
  opacity,
  viewState,
  plane = NO_PLANE,
  onStatus,
  onError,
}: LabelRasterCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<LabelRasterRenderer | null>(null)
  const [viewport, setViewport] = useState<CssViewportSize>({ width: 0, height: 0 })
  // Counts chunks read, which draw the canvas again.
  const [revision, setRevision] = useState(0)
  const colorizerRef = useRef(colorizer)
  const planeRef = useRef(plane)
  const onStatusRef = useRef(onStatus)
  const onErrorRef = useRef(onError)
  const planeKey = imagePlaneKey(plane)

  useEffect(() => {
    colorizerRef.current = colorizer
    planeRef.current = plane
    onStatusRef.current = onStatus
    onErrorRef.current = onError
  }, [colorizer, onError, onStatus, plane])

  useEffect(() => {
    const renderer = new LabelRasterRenderer({
      source,
      colorizer: colorizerRef.current,
      plane: planeRef.current,
      onChange: () => {
        setRevision((current) => current + 1)
      },
      onStatus: (status) => {
        onStatusRef.current?.(status)
      },
      onError: (error) => {
        onErrorRef.current?.(error)
      },
    })
    rendererRef.current = renderer

    return () => {
      renderer.dispose()
      rendererRef.current = null
    }
  }, [source])

  useEffect(() => {
    const canvas = canvasRef.current

    if (canvas === null) {
      return
    }

    const updateViewport = () => {
      const rect = canvas.getBoundingClientRect()
      setViewport({
        width: rect.width || canvas.clientWidth,
        height: rect.height || canvas.clientHeight,
      })
    }

    updateViewport()
    window.addEventListener('resize', updateViewport)

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateViewport)
    observer?.observe(canvas)

    return () => {
      window.removeEventListener('resize', updateViewport)
      observer?.disconnect()
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const renderer = rendererRef.current

    if (canvas === null || renderer === null || viewport.width <= 0) {
      return
    }

    const context = canvas.getContext('2d')

    if (context === null) {
      return
    }

    const pixelRatio = window.devicePixelRatio || 1
    const width = Math.max(1, Math.round(viewport.width * pixelRatio))
    const height = Math.max(1, Math.round(viewport.height * pixelRatio))

    if (canvas.width !== width) {
      canvas.width = width
    }

    if (canvas.height !== height) {
      canvas.height = height
    }

    renderer.setColorizer(colorizer)
    renderer.setPlane(planeRef.current)
    renderer.plan(viewState, viewport, pixelRatio)
    renderer.draw(context, viewState, viewport, pixelRatio)
  }, [colorizer, planeKey, revision, source, viewState, viewport])

  return (
    <canvas
      ref={canvasRef}
      className="label-raster-canvas"
      style={{ opacity: normalizeLayerOpacity(opacity) }}
      aria-hidden="true"
    />
  )
}
