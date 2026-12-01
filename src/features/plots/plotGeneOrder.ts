import type { PlotGene, PlotGeneOrder, PlotInput } from './plotModel'
import { plotGroupMean, type PlotGeneStats, type PlotScale } from './plotStats'

// Gene order › Diagonal (plan 22-D-O1 to 22-D-O3): each gene moves to the
// group where its mean, on the plot's scale, is highest, so a marker panel
// reads as a diagonal while the groups keep the legend's order. Genes that
// peak in the same group keep the chips' order. The selection overlaps the
// classes, so it is no gene's peak. A gene with no peak yet (still read, or
// failed) or none at all (the same mean in every group) goes last, in the
// chips' order.
export function orderPlotGenes(
  order: PlotGeneOrder,
  groups: PlotInput['groups'],
  genes: readonly PlotGene[],
  scale: PlotScale,
): readonly PlotGene[] {
  if (order === 'listed') return genes

  const ranked = genes.map((gene, index) => ({
    gene,
    index,
    peak: gene.stats === null ? null : peakGroup(groups, gene.stats, scale),
  }))
  ranked.sort(
    (a, b) => (a.peak ?? groups.length) - (b.peak ?? groups.length) || a.index - b.index,
  )
  return ranked.map(({ gene }) => gene)
}

// The first group with the gene's highest mean, or null when no group's
// mean is above another's.
function peakGroup(
  groups: PlotInput['groups'],
  stats: PlotGeneStats,
  scale: PlotScale,
): number | null {
  let peak: number | null = null
  let high = Number.NEGATIVE_INFINITY
  let low = Number.POSITIVE_INFINITY

  groups.forEach((group, groupIndex) => {
    const groupStats = stats.groups[groupIndex]
    if (group.kind === 'selection' || groupStats === undefined) return
    const mean = plotGroupMean(groupStats, scale)
    if (mean === null) return
    if (mean > high) {
      high = mean
      peak = groupIndex
    }
    low = Math.min(low, mean)
  })

  return high > low ? peak : null
}
