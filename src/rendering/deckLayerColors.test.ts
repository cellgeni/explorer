import { describe, expect, it } from 'vitest'
import {
  GENE_EXPRESSION_COLOR_SCALE_OPTIONS,
  TRANSCRIPT_DENSITY_COLOR_SCALE_OPTIONS,
  geneExpressionColor,
  geneExpressionScaleGradient,
  transcriptDensityColor,
  transcriptDensityScaleGradient,
} from './deckLayerColors'
import type { Color } from '@deck.gl/core'

function cssStop(color: Color, position: string): string {
  const [red, green, blue] = color
  return `rgb(${red}, ${green}, ${blue}) ${position}`
}

// WCAG relative luminance and contrast ratio.
function luminance([red = 0, green = 0, blue = 0]: Color): number {
  const linear = (value: number) => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

function contrast(first: Color, second: Color): number {
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b)
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05)
}

describe('colour scale gradients', () => {
  it('writes the stops as a left-to-right CSS gradient', () => {
    expect(geneExpressionScaleGradient('plasma')).toBe(
      'linear-gradient(90deg, rgb(169, 60, 122) 0%, ' +
        'rgb(218, 144, 84) 50%, rgb(240, 249, 33) 100%)',
    )
  })

  // a11y-ui review ISS-079, ISS-115, ISS-116: the low end of every map is
  // 3:1 against the legend (#161614), and lightness rises along it.
  const maps: [string, (intensity: number) => Color][] = [
    ...GENE_EXPRESSION_COLOR_SCALE_OPTIONS.map(
      (option): [string, (intensity: number) => Color] => [
        `gene ${option.id}`,
        (intensity) => geneExpressionColor(option.id, intensity),
      ],
    ),
    ...TRANSCRIPT_DENSITY_COLOR_SCALE_OPTIONS.map(
      (option): [string, (intensity: number) => Color] => [
        `density ${option.id}`,
        (intensity) => transcriptDensityColor(option.id, intensity),
      ],
    ),
  ]
  it.each(maps)('keeps the low end of %s 3:1 against the legend', (_name, colour) => {
    expect(contrast(colour(0), [22, 22, 20])).toBeGreaterThanOrEqual(3)
    const lightness = [0, 0.25, 0.5, 0.75, 1].map((step) => luminance(colour(step)))
    expect(lightness).toEqual([...lightness].sort((a, b) => a - b))
  })

  it.each(GENE_EXPRESSION_COLOR_SCALE_OPTIONS.map((option) => option.id))(
    'matches the map colours of the %s gene expression scale',
    (scale) => {
      expect(geneExpressionScaleGradient(scale)).toBe(
        `linear-gradient(90deg, ${cssStop(geneExpressionColor(scale, 0), '0%')}, ` +
          `${cssStop(geneExpressionColor(scale, 0.5), '50%')}, ` +
          `${cssStop(geneExpressionColor(scale, 1), '100%')})`,
      )
    },
  )

  it.each(TRANSCRIPT_DENSITY_COLOR_SCALE_OPTIONS.map((option) => option.id))(
    'matches the map colours of the %s transcript density scale',
    (scale) => {
      expect(transcriptDensityScaleGradient(scale)).toBe(
        `linear-gradient(90deg, ${cssStop(transcriptDensityColor(scale, 0), '0%')}, ` +
          `${cssStop(transcriptDensityColor(scale, 0.5), '50%')}, ` +
          `${cssStop(transcriptDensityColor(scale, 1), '100%')})`,
      )
    },
  )
})
