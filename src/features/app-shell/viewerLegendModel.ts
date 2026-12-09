import type {
  CategoryLegendItem,
  ViewerLegendSection,
} from '../../components/viewerLegendTypes'
import {
  cellAreaScaleGradient,
  metadataScaleGradient,
  type ObservationColorMode,
} from '../../rendering/cellStyling'
import {
  geneExpressionScaleGradient,
  transcriptDensityScaleGradient,
  type GeneExpressionColorScale,
  type GeneExpressionScoreMode,
  type TranscriptDensityColorScale,
  type TranscriptPointColorMode,
} from '../../rendering/deckLayers'
import {
  TRANSCRIPT_QUALITY_SCALE_MAX,
  transcriptQualityGradient,
} from '../../rendering/transcriptColors'
import { MICROMETERS, withMicrometers } from '../../data/units'
import { formatGeneScaleValue } from '../genes/geneControlsModel'
import { transcriptGenesLabel } from '../transcripts/transcriptLabels'
import type { TranscriptGeneLegend } from '../transcripts/transcriptGeneLegendModel'

// The legend section for transcript genes; its eyes hide genes, not classes.
export const TRANSCRIPT_GENE_LEGEND_ID = 'transcript-genes'
import type { TranscriptDensityContent } from '../transcripts/transcriptLayerModel'

const GENE_NAME_LIMIT = 3

const SCORE_MODE_LABELS: Record<GeneExpressionScoreMode, string> = {
  sum: 'Sum',
  mean: 'Mean',
  'z-score': 'Mean z-score',
}

export interface ViewerLegendInput {
  // False while the layer panel hides the cells (15.2-C), so their colour
  // scale leaves the legend. Defaults to true.
  readonly cellsVisible?: boolean
  // What one observation is called: a cell, or a spot on Visium (15.5-E).
  // Defaults to cell.
  readonly cellNoun?: { readonly singular: string; readonly plural: string }
  readonly colorMode: ObservationColorMode
  readonly genes: {
    readonly names: readonly string[]
    readonly scoreMode: GeneExpressionScoreMode
    readonly colorScale: GeneExpressionColorScale
    // The scores at the ends of the scale; the bottom defaults to 0.
    readonly scaleMin?: number
    readonly scaleMax: number
    // The highest score: above the top, the legend ends with "+", as those
    // cells get the top colour (a11y-ui review ISS-138).
    readonly highest?: number
    // Unavailable: the expression failed, or the platform is waiting.
    readonly status: 'loading' | 'ready' | 'unavailable'
    // The cells a z-score compares with (geneExpressionZScoreCells).
    readonly zScoreCells?: 'all' | 'view'
    // Cells whose stored value is NaN or infinite, drawn as no expression
    // and left out of the scale and z-scores.
    readonly nonFiniteCount?: number
    // The AnnData matrix the values are read from, by path, when the table
    // offers a choice of them.
    readonly matrix?: string
  }
  // The loaded annotations with their colours, or null when none are loaded.
  readonly annotations: {
    readonly setLabel: string | null
    readonly items: readonly Omit<CategoryLegendItem, 'visible'>[]
    readonly hiddenIds: ReadonlySet<string>
  } | null
  readonly metadataTrack: {
    readonly label: string
    readonly min: number
    readonly max: number
    // Cells whose value is NaN or infinite, drawn as no value.
    readonly nonFiniteCount?: number
  } | null
  // The largest cell area, in µm², or null without areas.
  readonly cellAreaMax: number | null
  // Whether any cell has a transcript count above 0; false says the default
  // colour mode has nothing to show. Defaults to true.
  readonly hasTranscriptCounts?: boolean
  // Imported GeoJSON shapes by class (a11y-ui review ISS-112).
  readonly shapes?: readonly {
    readonly id: string
    readonly label: string
    readonly color: string
    readonly count: number
    readonly visible: boolean
  }[]
  readonly transcripts: {
    readonly density: {
      readonly colorScale: TranscriptDensityColorScale
      readonly labels: readonly [string, string, string]
      readonly content: TranscriptDensityContent
      // The square side's unit: µm by default, "units" where the data has
      // none (EXP-052).
      readonly lengthUnit?: string
    } | null
    readonly pointColorMode: TranscriptPointColorMode | null
    // Genes coloured on the canvas, with points by gene (15.4-C) or gene
    // markers, when there are no points.
    readonly genes?: TranscriptGeneLegend | null
  }
}

// The legend for what the canvas shows: the cell colour mode, then the
// transcripts when they are drawn as density, coloured by quality, or
// coloured by gene, as points (15.4-C) or gene markers. Lists of categories go last, so they cannot
// push a scale out of view. Transcript count is the plain default and needs
// no legend.
export function viewerLegendSections(input: ViewerLegendInput): ViewerLegendSection[] {
  const sections: ViewerLegendSection[] = []
  const cellSection = input.cellsVisible === false ? null : cellColorLegendSection(input)

  if (cellSection !== null) sections.push(cellSection)

  const { density, pointColorMode } = input.transcripts

  if (density !== null) {
    sections.push({
      kind: 'continuous',
      id: 'transcript-density',
      title: 'Transcript density',
      detail: transcriptDensityDetail(density.content, density.lengthUnit),
      gradient: transcriptDensityScaleGradient(density.colorScale),
      min: density.labels[0],
      max: density.labels[2],
    })
  } else if (pointColorMode === 'quality') {
    sections.push({
      kind: 'continuous',
      id: 'transcript-quality',
      title: 'Transcript quality (QV)',
      gradient: transcriptQualityGradient(),
      min: '0',
      max: `${TRANSCRIPT_QUALITY_SCALE_MAX}+`,
    })
  } else if (input.transcripts.genes != null) {
    const { items, moreCount, bySet = false } = input.transcripts.genes
    sections.push({
      kind: 'categories',
      id: TRANSCRIPT_GENE_LEGEND_ID,
      title: bySet ? 'Transcripts by gene set' : 'Transcripts',
      items: items.map((item) => ({
        id: item.geneSet?.id ?? item.gene,
        label: item.gene,
        color: item.color,
        count: item.count,
        visible: item.visible,
      })),
      noun: { singular: 'transcript', plural: 'transcripts' },
      moreCount,
      moreWhere: 'Transcripts',
    })
  }

  if (input.shapes !== undefined && input.shapes.length > 0) {
    sections.push({
      kind: 'categories',
      id: GEOJSON_SHAPES_LEGEND_ID,
      title: 'GeoJSON shapes',
      items: input.shapes.map(({ id, label, color, count, visible }) => ({
        id,
        label,
        color,
        count,
        visible,
      })),
      // The rest are listed with the clusters, under Loaded GeoJSON shapes.
      noun: { singular: 'shape', plural: 'shapes' },
    })
  }

  return [
    ...sections.filter((section) => section.kind === 'note'),
    ...sections.filter((section) => section.kind === 'continuous'),
    ...sections.filter((section) => section.kind === 'categories'),
  ]
}

export const GEOJSON_SHAPES_LEGEND_ID = 'geojson-shapes'

function cellNoun(input: ViewerLegendInput): {
  readonly singular: string
  readonly plural: string
} {
  return input.cellNoun ?? { singular: 'cell', plural: 'cells' }
}

function cellColorLegendSection(input: ViewerLegendInput): ViewerLegendSection | null {
  switch (input.colorMode) {
    case 'gene-expression': {
      const { names, scoreMode, colorScale, scaleMin = 0, scaleMax, status } = input.genes
      if (names.length === 0) return null
      const { singular, plural } = cellNoun(input)
      const comparedWith =
        scoreMode !== 'z-score' || input.genes.zScoreCells === undefined
          ? ''
          : input.genes.zScoreCells === 'all'
            ? `, relative to all ${plural}`
            : `, relative to ${plural} in view`
      const nonFinite = nonFiniteValuesSkipped(input.genes.nonFiniteCount)
      const skipped = nonFinite === null ? '' : `; ${nonFinite}`
      const source = input.genes.matrix === undefined ? '' : ` from ${input.genes.matrix}`

      return {
        kind: 'continuous',
        id: 'cells',
        title: geneListLabel(names),
        detail:
          status === 'loading'
            ? 'Loading expression'
            : status === 'unavailable'
              ? 'Expression unavailable'
              : names.length === 1
                ? `Expression per ${singular}${source}${skipped}`
                : `${SCORE_MODE_LABELS[scoreMode]} of ${names.length.toLocaleString()} genes per ${singular}${source}${comparedWith}${skipped}`,
        gradient: geneExpressionScaleGradient(colorScale),
        min: formatGeneScaleValue(scaleMin),
        max:
          status === 'ready' &&
          input.genes.highest !== undefined &&
          input.genes.highest > scaleMax
            ? `${formatGeneScaleValue(scaleMax)}+`
            : formatGeneScaleValue(scaleMax),
      }
    }
    case 'annotations': {
      const annotations = input.annotations
      if (annotations === null || annotations.items.length === 0) return null
      const prefix = annotations.setLabel === null ? null : `${annotations.setLabel}: `

      return {
        kind: 'categories',
        id: 'cells',
        title: annotations.setLabel ?? 'Annotations',
        noun: cellNoun(input),
        items: annotations.items.map((item) => ({
          ...item,
          label:
            prefix !== null && item.label.startsWith(prefix)
              ? item.label.slice(prefix.length)
              : item.label,
          visible: !annotations.hiddenIds.has(item.id),
        })),
        showOnly: true,
      }
    }
    case 'metadata': {
      const track = input.metadataTrack
      if (track === null) return null
      const skipped = nonFiniteValuesSkipped(track.nonFiniteCount)

      return {
        kind: 'continuous',
        id: 'cells',
        title: track.label,
        ...(skipped === null ? {} : { detail: skipped }),
        gradient: metadataScaleGradient(),
        min: formatLegendNumber(track.min),
        max: formatLegendNumber(track.max),
      }
    }
    case 'cell-area': {
      if (input.cellAreaMax === null) return null

      return {
        kind: 'continuous',
        id: 'cells',
        title: 'Cell area',
        detail: 'µm², square-root scale',
        gradient: cellAreaScaleGradient(),
        min: '0',
        max: formatLegendNumber(input.cellAreaMax),
      }
    }
    // The plain default needs no legend, unless no cell has a count, as in
    // an AnnData table without one: then the legend says what to choose
    // instead, and picks nothing itself (a11y-ui review ISS-147).
    case 'transcript-count':
      return input.hasTranscriptCounts === false
        ? {
            kind: 'note',
            id: 'cells-no-transcript-counts',
            text: 'This file has no transcript counts. Choose a gene or an annotation set in Cells.',
          }
        : null
    // The colours only tell neighbours apart: there is no scale to read.
    case 'distinct':
      return null
  }
}

// "SNAP25", "SNAP25, GAD1, MBP" or "SNAP25, GAD1, MBP +2".
export function geneListLabel(names: readonly string[]): string {
  const shown = names.slice(0, GENE_NAME_LIMIT).join(', ')
  const rest = names.length - GENE_NAME_LIMIT

  return rest > 0 ? `${shown} +${rest.toLocaleString()}` : shown
}

// "n non-finite values skipped", or null when there are none.
function nonFiniteValuesSkipped(count = 0): string | null {
  return count === 0
    ? null
    : `${count.toLocaleString()} non-finite ${count === 1 ? 'value' : 'values'} skipped`
}

function formatLegendNumber(value: number): string {
  if (!Number.isFinite(value)) return '–'

  return value.toLocaleString(undefined, {
    maximumFractionDigits: Math.abs(value) < 10 ? 2 : Math.abs(value) < 1000 ? 1 : 0,
  })
}

// "SNAP25 transcripts per 40 µm bin", "Transcripts of 8 selected genes per
// 40 µm bin" or "All transcripts per 160 µm bin" (15.1-J); "per 1,024 units
// bin" where the data has no length unit.
export function transcriptDensityDetail(
  content: TranscriptDensityContent,
  lengthUnit: string = MICROMETERS,
): string {
  const side = Math.round(content.binSizeMicrometers ?? 0).toLocaleString()
  const bin =
    content.binSizeMicrometers === undefined
      ? 'per bin'
      : `per ${lengthUnit === MICROMETERS ? withMicrometers(side) : `${side} ${lengthUnit}`} bin`
  const genes = transcriptGenesLabel(content.featureNames)

  if (content.featureNames.length === 0) {
    return content.source === 'cell-summary'
      ? `Transcripts in cells ${bin}`
      : `All transcripts ${bin}`
  }

  return content.featureNames.length > 3
    ? `Transcripts of ${genes} ${bin}`
    : `${genes} transcripts ${bin}`
}
