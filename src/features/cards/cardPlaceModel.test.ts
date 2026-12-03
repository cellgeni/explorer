import { describe, expect, it } from 'vitest'
import {
  cardKeyStep,
  cardPlaceDescription,
  cardWidth,
  clampCardPlace,
} from './cardPlaceModel'

describe('clampCardPlace', () => {
  const canvas = { width: 1000, height: 800 }
  const size = { width: 360, height: 300 }

  it('keeps a place with room unchanged, rounded', () => {
    expect(clampCardPlace({ left: 200.4, top: 100.6 }, size, canvas)).toEqual({
      left: 200,
      top: 101,
    })
  })

  it('keeps the card inside the canvas, clear of its edges', () => {
    expect(clampCardPlace({ left: -50, top: -50 }, size, canvas)).toEqual({
      left: 12,
      top: 12,
    })
    expect(clampCardPlace({ left: 900, top: 700 }, size, canvas)).toEqual({
      left: 1000 - 360 - 12,
      top: 800 - 300 - 12,
    })
  })

  it('puts a card taller than the canvas at the top', () => {
    expect(
      clampCardPlace({ left: 100, top: 400 }, { width: 360, height: 900 }, canvas),
    ).toEqual({ left: 100, top: 12 })
  })

  it('leaves the place alone before the canvas is measured', () => {
    expect(clampCardPlace({ left: 2000, top: 40 }, size, null)).toEqual({
      left: 2000,
      top: 40,
    })
  })
})

describe('cardWidth', () => {
  it('is the stack width, or the canvas less its insets', () => {
    expect(cardWidth(null)).toBe(360)
    expect(cardWidth({ width: 1000, height: 800 })).toBe(360)
    expect(cardWidth({ width: 300, height: 800 })).toBe(276)
  })
})

describe('cardKeyStep', () => {
  it('moves 20 px per arrow key and ignores other keys', () => {
    expect(cardKeyStep('ArrowLeft')).toEqual({ left: -20, top: 0 })
    expect(cardKeyStep('ArrowRight')).toEqual({ left: 20, top: 0 })
    expect(cardKeyStep('ArrowUp')).toEqual({ left: 0, top: -20 })
    expect(cardKeyStep('ArrowDown')).toEqual({ left: 0, top: 20 })
    expect(cardKeyStep('Enter')).toBeUndefined()
  })
})

describe('cardPlaceDescription', () => {
  it('says where the card is, or that it is in the stack', () => {
    expect(cardPlaceDescription(null)).toBe('In the card stack')
    expect(cardPlaceDescription({ left: 40, top: 60 })).toBe(
      '60 px from the top, 40 px from the left',
    )
  })
})
