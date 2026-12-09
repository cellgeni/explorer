import type { Color } from '@deck.gl/core'
import { escapeLinkPart, unescapeLinkPart } from '../../data/shareableState'
import type {
  TranscriptAggregateBin,
  TranscriptFeatureFilterMode,
  TranscriptPoint,
} from '../../data/transcriptOverlay'
import { savedGeneSetId, type SavedGeneSet } from '../genes/geneControlsModel'

// The transcript gene legend (plan 15.4-C): with points coloured
// by gene, each gene shown gets a swatch, an eye and its count, in the
// Transcripts section and the canvas legend. Colours can be edited.

// Selected genes take these in order, so each has its own colour. The order
// keeps the first seven picks at least CIEDE2000 9 apart under protanopia
// and deuteranopia (it was 1.2 for the 6th and 7th, lime and orange; a11y-ui
// review ISS-108). The first eight are the feature palette of
// transcriptColors.ts, in the same order, so a gene's colour from its name
// is the same in 2D and 3D.
export const TRANSCRIPT_GENE_PALETTE = [
  '#4cd3c2',
  '#facc15',
  '#e7617e',
  '#a78bfa',
  '#93c5fd',
  '#4ade80',
  '#fb923c',
  '#f472b6',
  '#f8c550',
  '#38bdf8',
  '#84cc16',
  '#c084fc',
] as const

// Points are drawn a little see-through, as before.
export const TRANSCRIPT_GENE_ALPHA = 235

// With All features, the genes with most points in view are listed.
export const TRANSCRIPT_GENE_LIST_LIMIT = 24

// Other genes keep a colour from their name, so it does not change as the
// view moves.
export function hashedTranscriptGeneColor(gene: string): string {
  let hash = 0

  for (let index = 0; index < gene.length; index += 1) {
    hash = (hash * 31 + gene.charCodeAt(index)) >>> 0
  }

  return TRANSCRIPT_GENE_PALETTE[hash % 8] ?? TRANSCRIPT_GENE_PALETTE[0]
}

// Each selected gene keeps the colour it was given when it was selected; a
// new one takes the first colour no other selected gene has. (The list is
// sorted, so colours by position would move when a gene is added.)
export function assignTranscriptGeneColors(
  previous: Readonly<Record<string, string>>,
  selectedGenes: readonly string[],
): Readonly<Record<string, string>> {
  const assigned: Record<string, string> = {}

  for (const gene of selectedGenes) {
    const color = previous[gene]
    if (color !== undefined) assigned[gene] = color
  }

  for (const gene of selectedGenes) {
    if (assigned[gene] !== undefined) continue
    const used = new Set(Object.values(assigned))
    const free = TRANSCRIPT_GENE_PALETTE.find((color) => !used.has(color))
    assigned[gene] =
      free ??
      TRANSCRIPT_GENE_PALETTE[
        Object.keys(assigned).length % TRANSCRIPT_GENE_PALETTE.length
      ] ??
      TRANSCRIPT_GENE_PALETTE[0]
  }

  return assigned
}

// An edited colour, else the selected gene's, else the one from the name.
export function transcriptGeneColor(
  gene: string,
  assigned: Readonly<Record<string, string>>,
  overrides: Readonly<Record<string, string>>,
): string {
  return overrides[gene] ?? assigned[gene] ?? hashedTranscriptGeneColor(gene)
}

// "#4cd3c2" to a deck.gl colour; anything else to the first colour.
export function hexToTranscriptColor(hex: string): Color {
  const match = /^#([0-9a-f]{6})$/i.exec(hex)
  const value = Number.parseInt(match?.[1] ?? '4cd3c2', 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, TRANSCRIPT_GENE_ALPHA]
}

export function countTranscriptsByGene(
  points: readonly Pick<TranscriptPoint, 'featureName'>[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()

  for (const point of points) {
    counts.set(point.featureName, (counts.get(point.featureName) ?? 0) + 1)
  }

  return counts
}

// Each gene's transcripts in the density squares, for gene markers.
export function countTranscriptsByGeneInBins(
  bins: readonly Pick<TranscriptAggregateBin, 'featureGroups'>[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()

  for (const bin of bins) {
    for (const group of bin.featureGroups ?? []) {
      counts.set(group.featureName, (counts.get(group.featureName) ?? 0) + group.count)
    }
  }

  return counts
}

export interface TranscriptGeneLegendItem {
  // The gene, or the gene set's name.
  readonly gene: string
  // CSS hex.
  readonly color: string
  readonly visible: boolean
  // Points loaded in view, hidden ones included.
  readonly count: number
  // A gene set's row: its ID, for the swatch and the eye, and its genes.
  readonly geneSet?: { readonly id: string; readonly geneCount: number }
}

export interface TranscriptGeneLegend {
  readonly items: readonly TranscriptGeneLegendItem[]
  // Genes with points that the list leaves out (All features).
  readonly moreCount: number
  // The rows are gene sets (Point color: Gene set).
  readonly bySet?: boolean
}

export const EMPTY_TRANSCRIPT_GENE_LEGEND: TranscriptGeneLegend = {
  items: [],
  moreCount: 0,
}

// Colouring by gene set, like 10x Explorer's gene groups: each saved set is
// one colour and one row. A gene in several sets takes the first one listed;
// genes in no set are Other genes, whose ID no saved set can have (theirs
// start with `gene-set:`).
export const OTHER_TRANSCRIPT_GENES_ID = 'other-genes'
export const OTHER_TRANSCRIPT_GENES_LABEL = 'Other genes'
export const OTHER_TRANSCRIPT_GENES_COLOR = '#9ca3af'

export interface TranscriptGeneSetGroup {
  readonly id: string
  readonly label: string
  // CSS hex.
  readonly color: string
  readonly geneCount: number
}

export interface TranscriptGeneSetGrouping {
  // The sets in their listed order, then Other genes.
  readonly groups: readonly TranscriptGeneSetGroup[]
  readonly groupOf: (gene: string) => TranscriptGeneSetGroup
}

// A set's colour until it is edited: the palette's, by its place in the list.
function defaultTranscriptGeneSetColor(index: number): string {
  return (
    TRANSCRIPT_GENE_PALETTE[index % TRANSCRIPT_GENE_PALETTE.length] ??
    TRANSCRIPT_GENE_PALETTE[0]
  )
}

// Set colours go round the palette in the sets' order; an edited one is kept
// by the set's ID.
export function transcriptGeneSetGrouping(
  sets: readonly {
    readonly id: string
    readonly name: string
    readonly genes: readonly string[]
  }[],
  overrides: Readonly<Record<string, string>>,
): TranscriptGeneSetGrouping {
  const other: TranscriptGeneSetGroup = {
    id: OTHER_TRANSCRIPT_GENES_ID,
    label: OTHER_TRANSCRIPT_GENES_LABEL,
    color: overrides[OTHER_TRANSCRIPT_GENES_ID] ?? OTHER_TRANSCRIPT_GENES_COLOR,
    geneCount: 0,
  }
  const byGene = new Map<string, TranscriptGeneSetGroup>()
  const groups = sets.map((set, index): TranscriptGeneSetGroup => {
    const group = {
      id: set.id,
      label: set.name,
      color: overrides[set.id] ?? defaultTranscriptGeneSetColor(index),
      geneCount: set.genes.length,
    }

    for (const gene of set.genes) {
      if (!byGene.has(gene)) byGene.set(gene, group)
    }

    return group
  })

  return {
    groups: [...groups, other],
    groupOf: (gene) => byGene.get(gene) ?? other,
  }
}

const HEX_COLOR_PATTERN = /^#([\da-f]{6})$/i

// `geneSetColors=` (plan 5.1, D1–D2): the saved sets' colours that differ
// from those their places give, and Other genes' when it is not grey, in the
// list's order, as `name:rrggbb` entries joined by `,`. A name is written as
// `geneSets=` writes it (`%`, `;`, `|` and `,` as `%25`, `%3B`, `%7C` and
// `%2C`) and the colour follows the last `:`, so a name may hold colons.
// Other genes is written with no name, which no saved set can have.
export function formatGeneSetColorsLink(
  sets: readonly Pick<SavedGeneSet, 'id' | 'name'>[],
  colors: Readonly<Record<string, string>>,
): string | undefined {
  const rows = [
    ...sets.map((set, index) => ({
      id: set.id,
      name: escapeLinkPart(set.name),
      color: defaultTranscriptGeneSetColor(index),
    })),
    { id: OTHER_TRANSCRIPT_GENES_ID, name: '', color: OTHER_TRANSCRIPT_GENES_COLOR },
  ]
  const entries = rows.flatMap((row) => {
    const hex = HEX_COLOR_PATTERN.exec(colors[row.id] ?? '')?.[1]?.toLowerCase()

    return hex === undefined || `#${hex}` === row.color ? [] : [`${row.name}:${hex}`]
  })

  return entries.length === 0 ? undefined : entries.join(',')
}

// The colours a link gives the sets it saves, by set ID (plan 5.1, D3). A
// name matches its set in any case, as saving does. An entry naming no
// saved set, or without six hex digits, is skipped, as is a later entry for
// a set already read.
export function parseGeneSetColorsLink(
  value: string | undefined,
  sets: readonly Pick<SavedGeneSet, 'id'>[],
): Readonly<Record<string, string>> {
  const ids = new Set([...sets.map((set) => set.id), OTHER_TRANSCRIPT_GENES_ID])
  const colors: Record<string, string> = {}

  for (const entry of value?.split(',') ?? []) {
    const separator = entry.lastIndexOf(':')
    if (separator < 0) continue

    const hex = /^[\da-f]{6}$/i.exec(entry.slice(separator + 1).trim())?.[0]
    const name = unescapeLinkPart(entry.slice(0, separator)).trim()
    const id = name === '' ? OTHER_TRANSCRIPT_GENES_ID : savedGeneSetId(name)

    if (hex !== undefined && ids.has(id) && !Object.hasOwn(colors, id)) {
      colors[id] = `#${hex.toLowerCase()}`
    }
  }

  return colors
}

// One row per set, every set listed, then Other genes when it has points.
// Counts add up the set's genes' counts.
export function transcriptGeneSetLegend({
  counts,
  grouping,
  hiddenSets,
}: {
  readonly counts: ReadonlyMap<string, number>
  readonly grouping: TranscriptGeneSetGrouping
  readonly hiddenSets: ReadonlySet<string>
}): TranscriptGeneLegend {
  const groupCounts = new Map<string, number>()

  for (const [gene, count] of counts) {
    const { id } = grouping.groupOf(gene)
    groupCounts.set(id, (groupCounts.get(id) ?? 0) + count)
  }

  return {
    items: grouping.groups
      .filter(
        (group) =>
          group.id !== OTHER_TRANSCRIPT_GENES_ID || (groupCounts.get(group.id) ?? 0) > 0,
      )
      .map((group) => ({
        gene: group.label,
        color: group.color,
        visible: !hiddenSets.has(group.id),
        count: groupCounts.get(group.id) ?? 0,
        geneSet: { id: group.id, geneCount: group.geneCount },
      })),
    moreCount: 0,
    bySet: true,
  }
}

// The loaded genes whose set is hidden, for the layers, which hide by gene.
export function genesInHiddenSets(
  counts: ReadonlyMap<string, number>,
  grouping: TranscriptGeneSetGrouping,
  hiddenSets: ReadonlySet<string>,
): ReadonlySet<string> {
  const hidden = new Set<string>()

  if (hiddenSets.size === 0) return hidden

  for (const gene of counts.keys()) {
    if (hiddenSets.has(grouping.groupOf(gene).id)) hidden.add(gene)
  }

  return hidden
}

// Selected genes, in order, when the filter is Selected genes; otherwise
// the genes with most points loaded.
export function transcriptGeneLegend({
  assigned,
  counts,
  filterMode,
  hiddenGenes,
  overrides,
  selectedGenes,
  limit = TRANSCRIPT_GENE_LIST_LIMIT,
}: {
  readonly assigned: Readonly<Record<string, string>>
  readonly counts: ReadonlyMap<string, number>
  readonly filterMode: TranscriptFeatureFilterMode
  readonly hiddenGenes: ReadonlySet<string>
  readonly overrides: Readonly<Record<string, string>>
  readonly selectedGenes: readonly string[]
  readonly limit?: number
}): TranscriptGeneLegend {
  const item = (gene: string): TranscriptGeneLegendItem => ({
    gene,
    color: transcriptGeneColor(gene, assigned, overrides),
    visible: !hiddenGenes.has(gene),
    count: counts.get(gene) ?? 0,
  })

  if (filterMode === 'selected' && selectedGenes.length > 0) {
    return { items: selectedGenes.map(item), moreCount: 0 }
  }

  const genes = [...counts.entries()]
    .sort(
      ([geneA, countA], [geneB, countB]) => countB - countA || geneA.localeCompare(geneB),
    )
    .map(([gene]) => gene)

  return {
    items: genes.slice(0, limit).map(item),
    moreCount: Math.max(0, genes.length - limit),
  }
}
