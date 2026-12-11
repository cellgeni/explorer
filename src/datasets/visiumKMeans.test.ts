import { describe, expect, it } from 'vitest'
import {
  parseVisiumKMeansGroupId,
  visiumKMeansAnnotations,
  visiumKMeansGroupId,
  visiumKMeansUrl,
} from './visiumKMeans'

const ROOT = 'https://example.test/run/outs'

describe('Visium k-means clusterings (plan 14)', () => {
  it('finds each beside graphclust, in its layout', () => {
    expect(
      visiumKMeansUrl(
        `${ROOT}/analysis/clustering/gene_expression_graphclust/clusters.csv`,
        4,
      ),
    ).toBe(`${ROOT}/analysis/clustering/gene_expression_kmeans_4_clusters/clusters.csv`)
    expect(
      visiumKMeansUrl(`${ROOT}/analysis/clustering/graphclust/clusters.csv`, 10),
    ).toBe(`${ROOT}/analysis/clustering/kmeans_10_clusters/clusters.csv`)
    // A clusters file a manifest names elsewhere has none beside it.
    expect(visiumKMeansUrl(`${ROOT}/my-clusters.csv`, 2)).toBeNull()
  })

  it('names each set by k, and reads only those Space Ranger writes', () => {
    expect(visiumKMeansGroupId(7)).toBe('analysis:kmeans-7')
    expect(parseVisiumKMeansGroupId('analysis:kmeans-7')).toBe(7)
    expect(parseVisiumKMeansGroupId('analysis:kmeans-11')).toBeNull()
    expect(parseVisiumKMeansGroupId('analysis:graphclust')).toBeNull()
    expect(parseVisiumKMeansGroupId(undefined)).toBeNull()
  })

  it('makes a class per cluster, in cluster order', () => {
    const annotations = visiumKMeansAnnotations(
      new Map([
        ['AAAC-1', '10'],
        ['AAAG-1', '2'],
        ['AAAT-1', '2'],
      ]),
      10,
    )

    expect(annotations).toEqual([
      {
        id: 'analysis:kmeans-10:2',
        label: 'kmeans 10: 2',
        cellIds: ['AAAG-1', 'AAAT-1'],
      },
      { id: 'analysis:kmeans-10:10', label: 'kmeans 10: 10', cellIds: ['AAAC-1'] },
    ])
  })
})
