import { describe, expect, it } from 'vitest'
import type { PreviewClasses } from './collectionPreviewData'
import {
  annotationSetLabel,
  panelClassesLegend,
  panelHiddenClasses,
  panelOwnSet,
} from './panelAnnotationSet'

const CLASSES: PreviewClasses = {
  classes: [
    { id: 'state:T', label: 'Cell state: T', color: '#ff0000', cellCount: 3 },
    { id: 'state:B', label: 'B', cellCount: 1 },
    { id: 'state:NK', label: 'NK', cellCount: 0 },
  ],
  classOf: new Int32Array([0, 1]),
  members: [new Uint32Array([0]), new Uint32Array([1]), new Uint32Array([])],
}

describe('a panel’s own annotation set', () => {
  it('is its own only while the main view colours by another', () => {
    expect(panelOwnSet(null, null)).toBe(null)
    expect(panelOwnSet('state', null)).toBe('state')
    expect(panelOwnSet('state', { groupId: 'niche' })).toBe('state')
    expect(panelOwnSet('state', { groupId: 'state' })).toBe(null)
  })

  it('is named as the main view lists it, else by its ID', () => {
    const sets = [{ id: 'analysis:cell-state', label: 'Cell state' }]
    expect(annotationSetLabel(sets, 'analysis:cell-state')).toBe('Cell state')
    expect(annotationSetLabel(sets, 'analysis:niche')).toBe('analysis:niche')
  })

  it('lists its classes in their colours, the stored one or grey without', () => {
    const [section] = panelClassesLegend(
      {
        groupId: 'state',
        label: 'Cell state',
        colors: { 'state:B': '#0000ff' },
        hiddenIds: new Set(['state:B']),
      },
      CLASSES,
    )

    expect(section).toMatchObject({ kind: 'categories', title: 'Cell state' })
    expect(section?.kind === 'categories' ? section.items : []).toEqual([
      { id: 'state:T', label: 'T', color: '#ff0000', count: 3, visible: true },
      { id: 'state:B', label: 'B', color: '#0000ff', count: 1, visible: false },
      { id: 'state:NK', label: 'NK', color: '#8a867c', count: 0, visible: true },
    ])
    expect(panelClassesLegend(null, CLASSES)).toEqual([])
  })

  // a11y-ui review ISS-142: largest first, then by name, as Cells › Clusters
  // and the main legend list them.
  it('lists its classes largest first', () => {
    const [section] = panelClassesLegend(
      { groupId: 'state', label: 'Cell state', colors: {}, hiddenIds: new Set() },
      {
        ...CLASSES,
        classes: [
          { id: 'state:A', label: 'A', cellCount: 1 },
          { id: 'state:C', label: 'C', cellCount: 5 },
          { id: 'state:B', label: 'B', cellCount: 5 },
        ],
      },
    )
    expect(
      section?.kind === 'categories' ? section.items.map((item) => item.label) : [],
    ).toEqual(['B', 'C', 'A'])
  })

  it('hides a class, or shows one alone and then all again', () => {
    const none = new Set<string>()
    const hidden = panelHiddenClasses(none, CLASSES, 'state:B', false)
    expect([...hidden]).toEqual(['state:B'])
    expect([...panelHiddenClasses(hidden, CLASSES, 'state:B', true)]).toEqual([])

    const only = panelHiddenClasses(hidden, CLASSES, 'state:T', true, true)
    expect([...only].sort()).toEqual(['state:B', 'state:NK'])
    expect([...panelHiddenClasses(only, CLASSES, 'state:T', true, true)]).toEqual([])
  })
})
