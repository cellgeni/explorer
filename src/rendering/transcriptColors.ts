import type { Color } from '@deck.gl/core'
import { colorsGradient } from './deckLayerColors'

type ColorStop = readonly [number, number, number, number]

// The first eight of the transcript gene palette (transcriptGeneLegendModel
// .ts), in its order (a11y-ui review ISS-108).
const TRANSCRIPT_FEATURE_PALETTE: readonly Color[] = [
  [76, 211, 194, 235],
  [250, 204, 21, 235],
  [231, 97, 126, 235],
  [167, 139, 250, 235],
  [147, 197, 253, 235],
  [74, 222, 128, 235],
  [251, 146, 60, 235],
  [244, 114, 182, 235],
]

export function transcriptFeatureColor(featureName: string): Color {
  let hash = 0

  for (let index = 0; index < featureName.length; index += 1) {
    hash = (hash * 31 + featureName.charCodeAt(index)) >>> 0
  }

  return (
    TRANSCRIPT_FEATURE_PALETTE[hash % TRANSCRIPT_FEATURE_PALETTE.length] ?? [
      76, 211, 194, 235,
    ]
  )
}

// Points coloured by quality reach their top colour at QV 40.
export const TRANSCRIPT_QUALITY_SCALE_MAX = 40

export function transcriptQualityGradient(): string {
  return colorsGradient([0, 10, 20, 30, 40].map((qv) => transcriptQualityColor(qv)))
}

export function transcriptQualityColor(qv: number): Color {
  const t = Math.max(0, Math.min(1, qv / TRANSCRIPT_QUALITY_SCALE_MAX))
  return interpolateColorStops(
    // The low end reaches 3:1 against the legend (a11y-ui review ISS-079).
    [145, 87, 43, 170],
    [221, 127, 75, 215],
    [58, 176, 145, 245],
    Math.sqrt(t),
  )
}

function interpolateColorStops(
  lowStop: ColorStop,
  middleStop: ColorStop,
  highStop: ColorStop,
  intensity: number,
): Color {
  const normalizedIntensity = Math.min(1, Math.max(0, intensity))
  const startStop = normalizedIntensity <= 0.5 ? lowStop : middleStop
  const endStop = normalizedIntensity <= 0.5 ? middleStop : highStop
  const t =
    normalizedIntensity <= 0.5 ? normalizedIntensity * 2 : (normalizedIntensity - 0.5) * 2

  return [
    interpolateColorChannel(startStop[0], endStop[0], t),
    interpolateColorChannel(startStop[1], endStop[1], t),
    interpolateColorChannel(startStop[2], endStop[2], t),
    interpolateColorChannel(startStop[3], endStop[3], t),
  ]
}

function interpolateColorChannel(start: number, end: number, t: number): number {
  return Math.round(start + (end - start) * t)
}
