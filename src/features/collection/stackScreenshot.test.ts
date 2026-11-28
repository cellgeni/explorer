import { describe, expect, it } from 'vitest'
import type { PreviewClasses } from './collectionPreviewData'
import { stackLegendSections } from './stackScreenshot'

function classes(
  list: readonly { id: string; label: string; cellCount: number; color?: string }[],
): { readonly classes: PreviewClasses } {
  return {
    classes: {
      classes: list,
      classOf: new Int32Array(0),
      members: list.map(() => new Uint32Array(0)),
    },
  }
}

const BASE = {
  cellsMode: false,
  genes: [],
  colorScale: 'plasma',
  scaleRange: { min: null, max: null },
  metadata: null,
  annotations: null,
  classColors: {},
  previews: [],
  pythonDrawn: false,
} as const

describe('the 3D stack’s legend in a screenshot', () => {
  it('lists the classes across the sections, in their colours', () => {
    expect(
      stackLegendSections({
        ...BASE,
        annotations: {
          groupId: 'cluster',
          label: 'Cluster',
          colors: {},
          hiddenIds: new Set(['b']),
        },
        classColors: { a: '#ff0000' },
        previews: [
          classes([
            { id: 'a', label: 'Astro', cellCount: 4 },
            { id: 'b', label: 'Neuron', cellCount: 2, color: '#00ff00' },
          ]),
          classes([{ id: 'a', label: 'Astro', cellCount: 3 }]),
          null,
        ],
      }),
    ).toEqual([
      {
        kind: 'categories',
        id: 'stack:cluster',
        title: 'Cluster',
        items: [
          { id: 'a', label: 'Astro', color: '#ff0000', count: 7, visible: true },
          { id: 'b', label: 'Neuron', color: '#00ff00', count: 2, visible: false },
        ],
      },
    ])
  })

  it('gives a metadata track’s range', () => {
    expect(
      stackLegendSections({
        ...BASE,
        metadata: { id: 'age', label: 'Age', min: 2, max: 9.5 },
      }),
    ).toEqual([
      expect.objectContaining({ kind: 'continuous', title: 'Age', min: '2', max: '9.5' }),
    ])
  })

  it('tops the genes’ scale at each section’s percentile, or at a typed top', () => {
    const [own] = stackLegendSections({ ...BASE, genes: ['SNAP25'] })
    expect(own).toMatchObject({
      title: 'SNAP25',
      detail: 'Each section up to its own 99th percentile of the scores above 0',
      max: 'p99',
    })

    const [cells] = stackLegendSections({ ...BASE, cellsMode: true, genes: ['A', 'B'] })
    expect(cells).toMatchObject({
      title: '2 genes',
      detail: 'Up to the 99th percentile of the scores above 0',
    })

    const [typed] = stackLegendSections({
      ...BASE,
      genes: ['SNAP25'],
      scaleRange: { min: null, max: 12 },
    })
    expect(typed).toMatchObject({ detail: undefined, max: '12' })
  })

  it('has none while Python colours the cells, or nothing colours them', () => {
    expect(stackLegendSections({ ...BASE, genes: ['A'], pythonDrawn: true })).toEqual([])
    expect(stackLegendSections(BASE)).toEqual([])
  })
})
