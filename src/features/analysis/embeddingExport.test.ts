import { describe, expect, it } from 'vitest'
import { asCellId } from '../../data/cellid'
import { embeddingCsv } from './embeddingExport'

const embedding = {
  kind: 'umap',
  label: 'UMAP',
  sourcePath: 'obsm/X_umap',
  points: [
    { id: asCellId('aaaaaaaa-1'), x: 1.5, y: -2 },
    { id: asCellId('bbbbbbbb-1'), x: 3, y: 4 },
    { id: asCellId('cccccccc-1'), x: 0, y: 0 },
  ],
} as const

// a11y-ui review ISS-120: the plot's numbers, with each point's class.
describe('embeddingCsv', () => {
  it('writes each point with its coordinates', () => {
    expect(embeddingCsv(embedding, [], 'cell')).toBe(
      'cell,UMAP_1,UMAP_2\naaaaaaaa-1,1.5,-2\nbbbbbbbb-1,3,4\ncccccccc-1,0,0\n',
    )
  })

  it('adds the first shown class that holds each point', () => {
    expect(
      embeddingCsv(
        embedding,
        [
          {
            id: 'tumour',
            label: 'Tumour',
            cellIds: [asCellId('aaaaaaaa-1')],
            color: '#0072b2',
          },
          {
            id: 'immune',
            cellIds: [asCellId('aaaaaaaa-1'), asCellId('bbbbbbbb-1')],
            color: '#e69f00',
          },
        ],
        'cell',
      ),
    ).toBe(
      'cell,UMAP_1,UMAP_2,class\naaaaaaaa-1,1.5,-2,Tumour\nbbbbbbbb-1,3,4,immune\ncccccccc-1,0,0,\n',
    )
  })
})
