import { describe, expect, it } from 'vitest'
import { cie76 } from '../test/colorDifference'
import {
  ANNOTATION_DEFAULT_PALETTE,
  annotationPaletteColor,
  normalizeAnnotationColor,
} from './annotationPalette'

describe('annotation palette', () => {
  it('cycles through a deterministic categorical palette', () => {
    expect(ANNOTATION_DEFAULT_PALETTE).toHaveLength(102)
    expect(annotationPaletteColor(0)).toBe('#0072b2')
    expect(annotationPaletteColor(102)).toBe('#0072b2')
    expect(annotationPaletteColor(-1)).toBe('#06d6a0')
  })

  // Classes 1 and 23 were #ff7f0e and #ff7f00, ΔE 2 (EXP-049).
  it('has no two colours within CIE76 ΔE 5 of each other', () => {
    const close: string[] = []

    ANNOTATION_DEFAULT_PALETTE.forEach((first, i) => {
      ANNOTATION_DEFAULT_PALETTE.slice(i + 1).forEach((second, offset) => {
        const distance = cie76(first, second)
        if (distance < 5) {
          close.push(
            `${i}:${first} ${i + 1 + offset}:${second} ΔE ${distance.toFixed(1)}`,
          )
        }
      })
    })

    expect(close).toEqual([])
  })

  it('normalizes valid color input and rejects invalid colors', () => {
    expect(normalizeAnnotationColor('#AABBCC')).toBe('#aabbcc')
    expect(normalizeAnnotationColor('red')).toBeNull()
  })
})
