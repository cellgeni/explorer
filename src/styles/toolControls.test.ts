import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(
  join(process.cwd(), 'src', 'styles', 'tool-controls.css'),
  'utf8',
)

// The body of the first rule for a selector, as written.
function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`No rule for ${selector}`)
  return css.slice(start, css.indexOf('}', start))
}

describe('tool control styles', () => {
  // `.analysis-section input` stretched the preview's checkbox to 179 px and
  // cut its label to "Cellpose-SA…" at every width (a11y-ui review ISS-190).
  it("keep Segment Region's preview checkbox at its size and its label whole", () => {
    const input = ruleBody('.segment-region-preview-toggle input')
    const label = ruleBody('.segment-region-preview-toggle span')

    expect(input).toContain('flex: none;')
    expect(input).toContain('width: 13px;')
    expect(label).toContain('white-space: normal;')
    expect(label).not.toContain('text-overflow: ellipsis;')
  })
})
