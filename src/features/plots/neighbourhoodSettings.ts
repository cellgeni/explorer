import { DEFAULT_NEIGHBOURHOOD_DISTANCE } from '../query/cellQueryModel'
import type { NeighbourhoodValue } from './neighbourhoodPlot'

// The neighbourhood matrix's Radius, Shuffles and Value (plan 33-D6, D7),
// which the link keeps as `nbhd=` while the matrix is the plot: words joined
// by `,`, each left out at its default, such as `radius:30,shuffles:500,
// value:log2-ratio`. Group by is the Plots panel's, shared by every plot.
export interface NeighbourhoodSettings {
  // In the dataset's length unit.
  readonly radius: number
  readonly permutations: number
  readonly value: NeighbourhoodValue
}

// Shuffles offered (33-D7), up to the device's limit.
export const NEIGHBOURHOOD_PERMUTATIONS = [100, 200, 500, 1_000] as const

export const DEFAULT_NEIGHBOURHOOD_SETTINGS: NeighbourhoodSettings = {
  radius: DEFAULT_NEIGHBOURHOOD_DISTANCE,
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
    } else if (
      name === 'shuffles' &&
      (NEIGHBOURHOOD_PERMUTATIONS as readonly number[]).includes(number)
    ) {
      settings = { ...settings, permutations: number }
    } else if (name === 'value' && (text === 'z-score' || text === 'log2-ratio')) {
      settings = { ...settings, value: text }
    }
  }

  return settings
}
