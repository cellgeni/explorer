import { describe, expect, it } from 'vitest'
import {
  expressionMatrixFromLink,
  expressionMatrixLayerName,
  expressionMatrixToLink,
  isExpressionMatrixPath,
  layerExpressionMatrix,
} from './expressionMatrix'

describe('expressionMatrix', () => {
  it('names a matrix by its path in the file', () => {
    expect(layerExpressionMatrix('counts')).toBe('/layers/counts')
    expect(expressionMatrixLayerName('/layers/counts')).toBe('counts')
    expect(expressionMatrixLayerName('/layers/')).toBeNull()
    expect(expressionMatrixLayerName('/raw/X')).toBeNull()
    expect(isExpressionMatrixPath('/X')).toBe(true)
    expect(isExpressionMatrixPath('/raw/X')).toBe(true)
    expect(isExpressionMatrixPath('/layers/counts')).toBe(true)
    expect(isExpressionMatrixPath('/layers/')).toBe(false)
    expect(isExpressionMatrixPath('counts')).toBe(false)
  })

  it('writes /X as no link value, and reads the others back', () => {
    expect(expressionMatrixToLink('/X')).toBeUndefined()
    expect(expressionMatrixToLink('/raw/X')).toBe('raw')
    expect(expressionMatrixToLink('/layers/counts')).toBe('layers/counts')

    for (const path of ['/raw/X', '/layers/counts', '/layers/a/b', '/layers/ spaced ']) {
      const link = expressionMatrixToLink(path)
      expect(link === undefined ? undefined : expressionMatrixFromLink(link)).toBe(path)
    }
  })

  it('reads no matrix from a value that names none', () => {
    for (const value of ['', 'X', 'layers', 'layers/', 'Raw', '/raw/X']) {
      expect(expressionMatrixFromLink(value)).toBeUndefined()
    }
  })
})
