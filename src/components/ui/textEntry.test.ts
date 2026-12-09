import { describe, expect, it } from 'vitest'
import { fieldTakesEscape, isTextEntryTarget } from './textEntry'

describe('isTextEntryTarget and fieldTakesEscape', () => {
  it('gives single keys to fields, selects among them, not to buttons and toggles', () => {
    const text = document.createElement('input')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const colour = document.createElement('input')
    colour.type = 'color'

    expect(isTextEntryTarget(text)).toBe(true)
    expect(isTextEntryTarget(document.createElement('textarea'))).toBe(true)
    expect(isTextEntryTarget(document.createElement('select'))).toBe(true)
    expect(isTextEntryTarget(checkbox)).toBe(false)
    expect(isTextEntryTarget(colour)).toBe(false)
    expect(isTextEntryTarget(document.createElement('button'))).toBe(false)
    expect(isTextEntryTarget(null)).toBe(false)
  })

  // One test for Escape in every container (a11y-ui review ISS-031).
  it('gives Escape to text fields, not to a closed select', () => {
    const number = document.createElement('input')
    number.type = 'number'

    expect(fieldTakesEscape(number)).toBe(true)
    expect(fieldTakesEscape(document.createElement('textarea'))).toBe(true)
    expect(fieldTakesEscape(document.createElement('select'))).toBe(false)
    expect(fieldTakesEscape(document.createElement('button'))).toBe(false)
  })
})
