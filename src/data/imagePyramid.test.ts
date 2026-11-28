import { describe, expect, it } from 'vitest'
import { imagePlaneFromKey, imagePlaneKey } from './imagePyramid'

describe('imagePlaneKey', () => {
  it('names a plane by its z plane and time point, and a stage position after them', () => {
    expect(imagePlaneKey({ z: 3 })).toBe('3:')
    expect(imagePlaneKey({ t: 4 })).toBe(':4')
    expect(imagePlaneKey({ t: 4, p: 9 })).toBe(':4:9')
    expect(imagePlaneKey({ z: 0, t: 1, p: 0 })).toBe('0:1:0')
  })

  it('reads the planes it names', () => {
    for (const plane of [{ z: 3 }, { t: 4 }, { t: 4, p: 9 }, { z: 0, t: 1, p: 0 }, {}]) {
      expect(imagePlaneFromKey(imagePlaneKey(plane))).toEqual(plane)
    }
  })
})
