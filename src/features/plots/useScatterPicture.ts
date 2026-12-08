import { useEffect, useState } from 'react'
import type { PlotScatterResult } from './plotScatter'
import { scatterCanvas, type ScatterPicture } from './scatterPlot'

// Gene against gene's bins as a PNG, drawn once per answer: a data URL for
// the exports, as an SVG file holds its image, and a blob: URL of the same
// PNG for the panel. The build's Content Security Policy refuses data:
// images (img-src has blob: but not data:), so a data: URL on screen drew
// an empty plot. The blob: URL is revoked when the answer changes or the
// panel closes; until the PNG is written the plot shows no bins.

interface HeldPicture {
  readonly result: PlotScatterResult
  readonly picture: ScatterPicture
}

export function useScatterPicture(
  result: PlotScatterResult | null,
): ScatterPicture | null {
  const [held, setHeld] = useState<HeldPicture | null>(null)

  useEffect(() => {
    if (result === null) return
    const canvas = scatterCanvas(result)
    if (canvas === null) return
    let image: string
    try {
      image = canvas.toDataURL('image/png')
    } catch {
      return
    }
    let stopped = false
    let screenImage: string | null = null
    canvas.toBlob((blob) => {
      if (stopped || blob === null) return
      screenImage = URL.createObjectURL(blob)
      setHeld({ result, picture: { image, screenImage } })
    }, 'image/png')
    return () => {
      stopped = true
      if (screenImage !== null) URL.revokeObjectURL(screenImage)
    }
  }, [result])

  return held !== null && held.result === result ? held.picture : null
}
