import { describe, expect, it } from 'vitest'
import type { AnalysisEmbedding } from '../../data/analysisEmbeddings'
import { asCellId } from '../../data/cellid'
import {
  IDLE_ANALYSIS_EMBEDDING_STATE,
  analysisEmbeddingCleared,
  analysisEmbeddingLoadCancelled,
  analysisEmbeddingLoadFailed,
  analysisEmbeddingLoadReady,
  analysisEmbeddingLoadStarted,
  analysisEmbeddingOptionsForState,
  analysisEmbeddingOptionsReady,
  analysisEmbeddingStatusCopy,
} from './analysisEmbeddingModel'

const embedding: AnalysisEmbedding = {
  kind: 'umap',
  label: 'UMAP',
  sourcePath: 'analysis/umap/projection.csv',
  points: [
    { id: asCellId('aaaaaaaa-1'), x: 1, y: 2 },
    { id: asCellId('bbbbbbbb-2'), x: 3, y: 4 },
  ],
}

describe('analysisEmbeddingStatusCopy', () => {
  it('cancels a load back to the options, or idle without them (15.3-D)', () => {
    const options = [{ kind: 'umap' as const, label: 'UMAP', sourcePath: 'obsm/X_umap' }]

    expect(
      analysisEmbeddingLoadCancelled(
        analysisEmbeddingLoadStarted('https://example.test/output', options),
      ),
    ).toEqual(analysisEmbeddingOptionsReady('https://example.test/output', options))
    expect(
      analysisEmbeddingLoadCancelled(
        analysisEmbeddingLoadStarted('https://example.test/output'),
      ),
    ).toEqual(IDLE_ANALYSIS_EMBEDDING_STATE)
    const ready = analysisEmbeddingLoadReady('https://example.test/output', [embedding])
    expect(analysisEmbeddingLoadCancelled(ready)).toBe(ready)
  })

  it('constructs analysis embedding transitions', () => {
    const error = new Error('failed')

    expect(IDLE_ANALYSIS_EMBEDDING_STATE).toEqual({ status: 'idle' })
    expect(
      analysisEmbeddingOptionsReady('https://example.test/output', [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath: 'analysis/umap/projection.csv',
        },
      ]),
    ).toEqual({
      status: 'available',
      url: 'https://example.test/output',
      options: [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath: 'analysis/umap/projection.csv',
        },
      ],
    })
    expect(analysisEmbeddingLoadStarted('https://example.test/output')).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
    })
    expect(
      analysisEmbeddingLoadReady('https://example.test/output', [embedding]),
    ).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      embeddings: [embedding],
    })
    expect(analysisEmbeddingLoadFailed('https://example.test/output', error)).toEqual({
      status: 'error',
      url: 'https://example.test/output',
      error,
    })
  })

  // One view failing leaves the others to pick and load.
  it('keeps the listed views when a load fails', () => {
    const options = [
      { kind: 'X_prop', label: 'Prop', sourcePath: '/obsm/X_prop' },
      { kind: 'spatial', label: 'Spatial', sourcePath: '/obsm/spatial' },
    ]
    const state = analysisEmbeddingLoadFailed(
      'https://example.test/output',
      new Error('failed'),
      options,
    )

    expect(state).toMatchObject({ status: 'error', options })
    expect(analysisEmbeddingOptionsForState(state)).toEqual(options)
    expect(analysisEmbeddingStatusCopy(state, null, [], null)).toBe('Unavailable')
  })

  it('formats non-ready states', () => {
    expect(
      analysisEmbeddingStatusCopy(
        { status: 'loading', url: 'https://example.test/output' },
        null,
        [],
        null,
      ),
    ).toBe('Loading')
    expect(
      analysisEmbeddingStatusCopy(
        {
          status: 'available',
          url: 'https://example.test/output',
          options: [
            {
              kind: 'umap',
              label: 'UMAP',
              sourcePath: 'analysis/umap/projection.csv',
            },
          ],
        },
        null,
        [],
        null,
      ),
    ).toBe('1 view available')
    expect(
      analysisEmbeddingStatusCopy(
        {
          status: 'error',
          url: 'https://example.test/output',
          error: new Error('failed'),
        },
        null,
        [],
        null,
      ),
    ).toBe('Unavailable')
    expect(analysisEmbeddingStatusCopy({ status: 'idle' }, null, [], null)).toBe('Idle')
  })

  it('formats ready embeddings by active view and linked cells', () => {
    const state = {
      status: 'ready' as const,
      url: 'https://example.test/output',
      embeddings: [embedding],
    }

    expect(analysisEmbeddingStatusCopy(state, null, [], null)).toBe('No projection')
    expect(analysisEmbeddingStatusCopy(state, embedding, [], null)).toBe('UMAP: 2 cells')
    expect(
      analysisEmbeddingStatusCopy(state, embedding, ['aaaaaaaa-1'], 'bbbbbbbb-2'),
    ).toBe('UMAP: 2 linked')
    expect(analysisEmbeddingStatusCopy(state, embedding, [], null, 'bins')).toBe(
      'UMAP: 2 bins',
    )
    // An ROI cell the projection leaves out lights nothing, and the selected
    // cell in the ROI lights one point (EXP-289).
    expect(
      analysisEmbeddingStatusCopy(
        state,
        embedding,
        ['aaaaaaaa-1', 'not-plotted-1', 'not-plotted-2'],
        'aaaaaaaa-1',
      ),
    ).toBe('UMAP: 1 linked')
    expect(
      analysisEmbeddingStatusCopy(state, embedding, ['not-plotted-1'], 'not-plotted-2'),
    ).toBe('UMAP: 2 cells')
    expect(analysisEmbeddingOptionsForState(state)).toEqual([
      {
        kind: 'umap',
        label: 'UMAP',
        sourcePath: 'analysis/umap/projection.csv',
      },
    ])
  })
})

describe('analysisEmbeddingCleared', () => {
  // A Visium HD bin-size switch drops the last tier's projection (EXP-253).
  it('goes back to the listed options, or idle when the dataset listed none', () => {
    const url = 'https://example.test/output'
    const options = [{ kind: 'umap' as const, label: 'UMAP', sourcePath: 'obsm/X_umap' }]

    expect(analysisEmbeddingCleared(analysisEmbeddingLoadReady(url, [embedding]))).toBe(
      IDLE_ANALYSIS_EMBEDDING_STATE,
    )
    expect(
      analysisEmbeddingCleared(analysisEmbeddingLoadReady(url, [embedding], options)),
    ).toEqual(analysisEmbeddingOptionsReady(url, options))
    expect(analysisEmbeddingCleared(analysisEmbeddingLoadStarted(url))).toBe(
      IDLE_ANALYSIS_EMBEDDING_STATE,
    )
    expect(
      analysisEmbeddingCleared(analysisEmbeddingLoadFailed(url, new Error('failed'))),
    ).toBe(IDLE_ANALYSIS_EMBEDDING_STATE)
    expect(
      analysisEmbeddingCleared(
        analysisEmbeddingLoadFailed(url, new Error('failed'), options),
      ),
    ).toEqual(analysisEmbeddingOptionsReady(url, options))
    const available = analysisEmbeddingOptionsReady(url, options)
    expect(analysisEmbeddingCleared(available)).toBe(available)
  })
})
