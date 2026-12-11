import { describe, expect, it } from 'vitest'
import {
  DEFAULT_NEIGHBOURHOOD_SETTINGS,
  neighbourhoodSettingsFromLink,
  neighbourhoodSettingsLink,
} from './neighbourhoodSettings'

describe('neighbourhood settings in the link', () => {
  it('writes nothing at the defaults', () => {
    expect(neighbourhoodSettingsLink(DEFAULT_NEIGHBOURHOOD_SETTINGS)).toBeUndefined()
    expect(neighbourhoodSettingsFromLink(undefined)).toEqual(
      DEFAULT_NEIGHBOURHOOD_SETTINGS,
    )
  })

  it('writes each changed setting as a word, and reads them back', () => {
    const settings = { radius: 32.5, permutations: 500, value: 'log2-ratio' } as const
    const link = neighbourhoodSettingsLink(settings)

    expect(link).toBe('radius:32.5,shuffles:500,value:log2-ratio')
    expect(neighbourhoodSettingsFromLink(link)).toEqual(settings)
  })

  it('leaves a setting at its default where its word cannot be read', () => {
    expect(
      neighbourhoodSettingsFromLink('radius:0,shuffles:300,value:ratio,radius:,other:1'),
    ).toEqual(DEFAULT_NEIGHBOURHOOD_SETTINGS)
    expect(neighbourhoodSettingsFromLink(' shuffles:1000 ')).toEqual({
      ...DEFAULT_NEIGHBOURHOOD_SETTINGS,
      permutations: 1_000,
    })
  })
})
