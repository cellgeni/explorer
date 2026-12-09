import { describe, expect, it } from 'vitest'
import { listPhrase, shareLinkContents } from './shareLinkContents'

describe('shareLinkContents', () => {
  it('names the parts of the view a link holds, in a fixed order (ISS-174)', () => {
    expect(
      shareLinkContents(
        'https://example.test/?collection=c#xv=2&dataset=a&channels=DAPI&genes=Actb' +
          '&cellColor=gene&view=1,2,0,3&compare=b&compare=c&panel=plots',
      ),
    ).toEqual([
      'view',
      'genes',
      'colouring',
      'channels',
      'open panels',
      '2 panels beside',
    ])
  })

  it('names nothing a link leaves at its default', () => {
    expect(shareLinkContents('https://example.test/#xv=2&dataset=a&genes=')).toEqual([])
    expect(shareLinkContents('not a link')).toEqual([])
  })

  it('counts one panel beside', () => {
    expect(shareLinkContents('https://example.test/#dataset=a&compare=b')).toEqual([
      '1 panel beside',
    ])
  })
})

describe('listPhrase', () => {
  it('joins with commas and a last "and"', () => {
    expect(listPhrase([])).toBe('')
    expect(listPhrase(['view'])).toBe('view')
    expect(listPhrase(['view', 'genes'])).toBe('view and genes')
    expect(listPhrase(['view', 'genes', 'colouring'])).toBe('view, genes and colouring')
  })
})
