import { describe, expect, it } from 'vitest'
import { isPlanFile, openItems, shortened } from './open-items.ts'

describe('openItems', () => {
  it('lists unchecked items with their headings and continuation lines', () => {
    const markdown = [
      '# Phase 9',
      '',
      '- [ ] A task at the top.',
      '',
      '## Known Gaps',
      '',
      '- [x] Closed, so not listed.',
      '- [ ] Points are not read; a view',
      '      would read 4.7 million rows.',
      '- Plain note.',
      '',
      '### Later',
      '',
      '```md',
      '- [ ] Not an item: inside a code block.',
      '```',
      '',
      '  - [ ] Nested',
      '        and continued.',
    ].join('\n')
    expect(openItems(markdown)).toEqual([
      { line: 3, headings: [], text: 'A task at the top.' },
      {
        line: 8,
        headings: ['Known Gaps'],
        text: 'Points are not read; a view would read 4.7 million rows.',
      },
      { line: 18, headings: ['Known Gaps', 'Later'], text: 'Nested and continued.' },
    ])
  })
})

describe('isPlanFile', () => {
  it('takes the plan and its records, not the archive or current pages', () => {
    expect(isPlanFile('PLAN.md')).toBe(true)
    expect(isPlanFile('docs/plan/phases/10-spatialdata.md')).toBe(true)
    expect(isPlanFile('docs/plan/archive/history.md')).toBe(false)
    expect(isPlanFile('docs/user-guide.md')).toBe(false)
  })
})

describe('shortened', () => {
  it('cuts at a word and marks the cut', () => {
    expect(shortened('one two three', 9)).toBe('one two…')
    expect(shortened('short', 9)).toBe('short')
  })
})
