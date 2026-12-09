import { afterEach, describe, expect, it } from 'vitest'
import { focusAfterLoadControls } from './spatialViewFocus'

afterEach(() => {
  document.body.replaceChildren()
})

// Focus does not fall to the page when a load's controls go (a11y-ui review
// ISS-037).
describe('focusAfterLoadControls', () => {
  it('focuses the next Cancel, else the address field, else the Spatial View', () => {
    document.body.innerHTML = `
      <section class="viewer-region">
        <h2 id="viewer-heading" tabindex="-1">Spatial View</h2>
        <div class="viewer-main-tile"><div class="viewport-frame" tabindex="0"></div></div>
        <section class="start-screen"><input name="datasetUrl" /></section>
        <button class="loading-task-cancel">Cancel</button>
      </section>`

    focusAfterLoadControls(document)
    expect(document.activeElement).toBe(document.querySelector('.loading-task-cancel'))

    document.querySelector('.loading-task-cancel')?.remove()
    focusAfterLoadControls(document)
    expect(document.activeElement).toBe(document.querySelector('input'))

    document.querySelector('.start-screen')?.remove()
    focusAfterLoadControls(document)
    expect(document.activeElement).toBe(document.querySelector('.viewport-frame'))
  })

  it('leaves focus that is already on a control', () => {
    document.body.innerHTML = `<button>Elsewhere</button><button class="loading-task-cancel">Cancel</button>`
    const elsewhere = document.querySelector('button')
    elsewhere?.focus()

    focusAfterLoadControls(document)
    expect(document.activeElement).toBe(elsewhere)
  })
})
