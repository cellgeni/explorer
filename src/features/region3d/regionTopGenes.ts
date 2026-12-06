import type { Color } from '@deck.gl/core'
import {
  assignTranscriptGeneColors,
  hexToTranscriptColor,
} from '../transcripts/transcriptGeneLegendModel'
import type { RoiGeneStatsState } from '../roi/roiModel'

// The selection's most abundant genes, for a 3D view that reads transcripts
// per gene (Atera) with none selected. The Selection card's Genes tab counts
// them from the cell-feature matrix rows of the selection's cells; the view
// offers to show the top few, and never picks them by itself.

export interface RegionRankedGene {
  readonly gene: string
  readonly count: number
}

export type RegionGeneRanking =
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready'
      // Most counts first.
      readonly genes: readonly RegionRankedGene[]
      // Every feature's counts in the cells counted, controls included.
      readonly totalCount: number
      readonly sampledCellCount: number
      readonly cellCount: number
    }
  | { readonly status: 'unavailable'; readonly message: string }

export const REGION_TOP_GENE_COUNTS = [5, 10, 20, 50] as const
export const DEFAULT_REGION_TOP_GENE_COUNT = 10

// The Genes tab's counts, keeping the dataset's genes only: its matrix also
// counts control probes and codewords, which the gene list does not offer.
// An empty gene list keeps every feature.
export function regionGeneRanking(
  state: RoiGeneStatsState,
  geneNames: readonly string[],
): RegionGeneRanking {
  switch (state.status) {
    case 'idle':
    case 'loading':
      return { status: 'loading' }
    case 'error':
      return {
        status: 'unavailable',
        message: `The selection's genes could not be counted: ${state.error.title}.`,
      }
    case 'ready': {
      const { stats } = state
      const genes = new Set(geneNames)

      return {
        status: 'ready',
        genes: stats.genes
          .filter((gene) => gene.count > 0 && (genes.size === 0 || genes.has(gene.gene)))
          .map(({ gene, count }) => ({ gene, count })),
        totalCount: stats.totalCount,
        sampledCellCount: stats.sampledCellCount,
        cellCount: stats.cellCount,
      }
    }
  }
}

export interface RegionTopGenes {
  readonly names: readonly string[]
  // Their share of the counted cells' transcripts, 0 to 100.
  readonly percent: number
  readonly sampledCellCount: number
  readonly cellCount: number
}

export function regionTopGenes(
  ranking: RegionGeneRanking,
  count: number,
): RegionTopGenes | null {
  if (ranking.status !== 'ready' || ranking.genes.length === 0) return null

  const top = ranking.genes.slice(0, Math.max(1, count))
  const counted = top.reduce((total, gene) => total + gene.count, 0)

  return {
    names: top.map((gene) => gene.gene),
    percent: ranking.totalCount > 0 ? (counted / ranking.totalCount) * 100 : 0,
    sampledCellCount: ranking.sampledCellCount,
    cellCount: ranking.cellCount,
  }
}

// Each top gene takes the palette colour of its rank, as selected genes take
// theirs: the 2D view has no colours for them, and colours from their names
// repeat within ten genes.
export function regionTopGeneColors(
  names: readonly string[],
): ReadonlyMap<string, Color> {
  const assigned = assignTranscriptGeneColors({}, names)

  return new Map(
    names.map((name) => [name, hexToTranscriptColor(assigned[name] ?? '')] as const),
  )
}

export function regionTopGenesText(top: RegionTopGenes): string {
  const genes = top.names.length === 1 ? 'gene' : 'genes'
  const cells =
    top.sampledCellCount < top.cellCount
      ? `${top.sampledCellCount.toLocaleString()} of the selection's ${top.cellCount.toLocaleString()} cells`
      : `the selection's ${plural(top.cellCount, 'cell', 'cells')}`

  return `The ${top.names.length.toLocaleString()} ${genes} most abundant in ${cells}, with ${formatShare(top.percent)} of the transcripts assigned to ${top.cellCount === 1 ? 'it' : 'them'}: ${geneNames(top.names)}. Selecting genes shows those instead.`
}

export function regionTopGenesPrompt(ranking: RegionGeneRanking): string {
  const base =
    "No genes are selected. This dataset stores transcripts by gene, so the view reads the genes it shows: select some, or show the selection's most abundant."

  switch (ranking.status) {
    case 'loading':
      return `${base} Counting the selection's genes…`
    case 'unavailable':
      return `No genes are selected. This dataset stores transcripts by gene, so select genes to see their transcripts. ${ranking.message}`
    case 'ready':
      return ranking.genes.length === 0
        ? "No genes are selected, and no gene is counted in the selection's cells. Select genes to see their transcripts."
        : base
  }
}

function formatShare(percent: number): string {
  if (percent > 0 && percent < 1) return 'under 1%'
  return `${Math.round(percent).toLocaleString()}%`
}

export function geneNames(names: readonly string[]): string {
  const shown = names.slice(0, 3).join(', ')
  return names.length > 3 ? `${shown} +${(names.length - 3).toLocaleString()}` : shown
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}
