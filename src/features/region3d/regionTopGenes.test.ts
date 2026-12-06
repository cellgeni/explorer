import { describe, expect, it } from 'vitest'
import type { RoiGeneStat, RoiGeneStats } from '../../data/roiGeneStats'
import {
  regionGeneRanking,
  regionTopGeneColors,
  regionTopGenes,
  regionTopGenesPrompt,
  regionTopGenesText,
  type RegionGeneRanking,
} from './regionTopGenes'

function stat(gene: string, count: number): RoiGeneStat {
  return {
    gene,
    count,
    detectedCells: 1,
    percentCells: 50,
    meanPerCell: count / 2,
    percentTotal: 0,
  }
}

function stats(overrides: Partial<RoiGeneStats> = {}): RoiGeneStats {
  return {
    genes: [
      stat('EPCAM', 400),
      stat('NegControlProbe_1', 300),
      stat('KRT19', 200),
      stat('ACTB', 100),
      stat('VIM', 0),
    ],
    cellCount: 40,
    sampledCellCount: 40,
    totalCount: 1_000,
    hitCellLimit: false,
    ...overrides,
  }
}

const GENES = ['ACTB', 'EPCAM', 'KRT19', 'VIM']

describe('regionGeneRanking', () => {
  it("keeps the dataset's counted genes, most first, and leaves out control probes", () => {
    expect(
      regionGeneRanking({ status: 'ready', url: 'run', stats: stats() }, GENES),
    ).toEqual({
      status: 'ready',
      genes: [
        { gene: 'EPCAM', count: 400 },
        { gene: 'KRT19', count: 200 },
        { gene: 'ACTB', count: 100 },
      ],
      totalCount: 1_000,
      sampledCellCount: 40,
      cellCount: 40,
    })
  })

  it('keeps every feature without a gene list', () => {
    const ranking = regionGeneRanking({ status: 'ready', url: 'run', stats: stats() }, [])

    expect(
      ranking.status === 'ready' ? ranking.genes.map((gene) => gene.gene) : [],
    ).toEqual(['EPCAM', 'NegControlProbe_1', 'KRT19', 'ACTB'])
  })

  it('waits while the genes are counted, and names a failure', () => {
    expect(regionGeneRanking({ status: 'idle' }, GENES)).toEqual({ status: 'loading' })
    expect(
      regionGeneRanking({ status: 'loading', url: 'run', cellCount: 40 }, GENES),
    ).toEqual({ status: 'loading' })
    expect(
      regionGeneRanking(
        {
          status: 'error',
          url: 'run',
          error: { title: 'Network error' },
        },
        GENES,
      ),
    ).toEqual({
      status: 'unavailable',
      message: "The selection's genes could not be counted: Network error.",
    })
  })
})

describe('regionTopGenes', () => {
  const ranking = regionGeneRanking(
    { status: 'ready', url: 'run', stats: stats() },
    GENES,
  )

  it("takes the first genes and their share of the cells' counts", () => {
    expect(regionTopGenes(ranking, 2)).toEqual({
      names: ['EPCAM', 'KRT19'],
      percent: 60,
      sampledCellCount: 40,
      cellCount: 40,
    })
    expect(regionTopGenes(ranking, 10)?.names).toEqual(['EPCAM', 'KRT19', 'ACTB'])
  })

  it('has none to offer while counting or with no gene counted', () => {
    expect(regionTopGenes({ status: 'loading' }, 10)).toBeNull()
    expect(
      regionTopGenes(
        regionGeneRanking(
          { status: 'ready', url: 'run', stats: stats({ genes: [stat('VIM', 0)] }) },
          GENES,
        ),
        10,
      ),
    ).toBeNull()
  })

  it('says which genes it shows, from how many cells, and their share', () => {
    expect(
      regionTopGenesText({
        names: ['EPCAM', 'KRT19', 'ACTB', 'VIM'],
        percent: 41.6,
        sampledCellCount: 10_000,
        cellCount: 24_310,
      }),
    ).toBe(
      "The 4 genes most abundant in 10,000 of the selection's 24,310 cells, with 42% of the transcripts assigned to them: EPCAM, KRT19, ACTB +1. Selecting genes shows those instead.",
    )
    expect(
      regionTopGenesText({
        names: ['EPCAM'],
        percent: 0.4,
        sampledCellCount: 1,
        cellCount: 1,
      }),
    ).toBe(
      "The 1 gene most abundant in the selection's 1 cell, with under 1% of the transcripts assigned to it: EPCAM. Selecting genes shows those instead.",
    )
  })

  it('gives each top gene its own colour, by rank', () => {
    const names = Array.from({ length: 10 }, (_value, index) => `G${index}`)
    const colors = regionTopGeneColors(names)

    expect(new Set([...colors.values()].map((color) => color.join())).size).toBe(10)
  })
})

describe('regionTopGenesPrompt', () => {
  it('asks for genes, and says why none can be offered', () => {
    const ready: RegionGeneRanking = {
      status: 'ready',
      genes: [{ gene: 'EPCAM', count: 1 }],
      totalCount: 1,
      sampledCellCount: 1,
      cellCount: 1,
    }

    expect(regionTopGenesPrompt(ready)).toBe(
      "No genes are selected. This dataset stores transcripts by gene, so the view reads the genes it shows: select some, or show the selection's most abundant.",
    )
    expect(regionTopGenesPrompt({ status: 'loading' })).toMatch(
      /Counting the selection's genes…$/,
    )
    expect(regionTopGenesPrompt({ ...ready, genes: [] })).toBe(
      "No genes are selected, and no gene is counted in the selection's cells. Select genes to see their transcripts.",
    )
  })
})
