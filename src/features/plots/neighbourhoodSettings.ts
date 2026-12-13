import type { NeighbourMeasure } from '../neighbourhood/neighbourhoodEnrichment'
import { DEFAULT_NEIGHBOURHOOD_DISTANCE } from '../query/cellQueryModel'
import type { NeighbourhoodValue } from './neighbourhoodPlot'

// The neighbourhood matrix's Radius, Measure from, Shuffles and Value (plan
// 33-D6, D7, D12, D13), which the link keeps as `nbhd=` while the matrix is
// the plot: words joined by `,`, each left out at its default, such as
// `radius:30,from:edges,shuffles:500,value:log2-ratio`. Group by is the
// Plots panel's, shared by every plot, in `groupBy=`.
export interface NeighbourhoodSettings {
  // In the dataset's length unit.
  readonly radius: number
  // Centres, or the edges of a disc of each cell's area.
  readonly measure: NeighbourMeasure
  // 0 for the exact values alone.
  readonly permutations: number
  readonly value: NeighbourhoodValue
}

// Shuffles offered (33-D7, D12), up to the device's limit; 0 is None (exact).
export const NEIGHBOURHOOD_PERMUTATIONS = [0, 100, 200, 500, 1_000] as const

export const DEFAULT_NEIGHBOURHOOD_SETTINGS: NeighbourhoodSettings = {
  radius: DEFAULT_NEIGHBOURHOOD_DISTANCE,
  measure: 'centres',
  permutations: 100,
  value: 'z-score',
}

export function neighbourhoodSettingsLink(
  settings: NeighbourhoodSettings,
): string | undefined {
  const words = [
    ...(settings.radius === DEFAULT_NEIGHBOURHOOD_SETTINGS.radius
      ? []
      : [`radius:${String(Number(settings.radius.toPrecision(6)))}`]),
    ...(settings.measure === DEFAULT_NEIGHBOURHOOD_SETTINGS.measure
      ? []
      : [`from:${settings.measure}`]),
    ...(settings.permutations === DEFAULT_NEIGHBOURHOOD_SETTINGS.permutations
      ? []
      : [`shuffles:${settings.permutations.toString()}`]),
    ...(settings.value === DEFAULT_NEIGHBOURHOOD_SETTINGS.value
      ? []
      : [`value:${settings.value}`]),
  ]

  return words.length === 0 ? undefined : words.join(',')
}

// What a link's `nbhd=` gives; a word that cannot be read leaves its setting
// at its default.
export function neighbourhoodSettingsFromLink(
  value: string | undefined,
): NeighbourhoodSettings {
  let settings = DEFAULT_NEIGHBOURHOOD_SETTINGS

  for (const word of (value ?? '').split(',')) {
    const [name = '', text = ''] = word.trim().split(':')
    const number = Number(text)

    if (name === 'radius' && text !== '' && Number.isFinite(number) && number > 0) {
      settings = { ...settings, radius: number }
    } else if (name === 'from' && (text === 'centres' || text === 'edges')) {
      settings = { ...settings, measure: text }
    } else if (
      name === 'shuffles' &&
      text !== '' &&
      (NEIGHBOURHOOD_PERMUTATIONS as readonly number[]).includes(number)
    ) {
      settings = { ...settings, permutations: number }
    } else if (name === 'value' && (text === 'z-score' || text === 'log2-ratio')) {
      settings = { ...settings, value: text }
    }
  }

  return settings
}
