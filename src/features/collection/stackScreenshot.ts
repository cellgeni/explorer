import type { GeneExpressionColorScale } from '../../rendering/deckLayerTypes'
import { metadataScaleGradient } from '../../rendering/cellStyling'
import { geneExpressionScaleGradient } from '../../rendering/deckLayerColors'
import type {
  CategoryLegendItem,
  ViewerLegendSection,
} from '../../components/viewerLegendTypes'
import { metadataValueText } from '../annotations/annotationModel'
import { formatGeneScaleValue } from '../genes/geneControlsModel'
import {
  formatPercentile,
  geneScaleBounds,
  geneScalePercentile,
  type GeneScaleRange,
} from '../genes/geneScaleRange'
import type { CollectionBarAnnotations } from './CollectionBar'
import type { PreviewMetadataTrack } from './collectionPreviewData'
import type { PreviewEntry } from './collectionPreviewStore'

// The legend of the cells in 3D or the section stack in a screenshot: the
// colour scale its settings show, the genes' or the metadata track's, or the
// annotation set's classes across the sections, as the stack colours them.
// The stack has no legend of its own on screen, and covers the main view's.

// Grey, as a class without a colour is drawn.
const NO_CLASS_COLOR = '#8a867c'

export function stackLegendSections({
  cellsMode,
  genes,
  colorScale,
  scaleRange,
  metadata,
  annotations,
  classColors,
  previews,
  pythonDrawn,
}: {
  // The open dataset's cells in 3D, rather than a stack of sections.
  readonly cellsMode: boolean
  // The genes the cells are coloured by: none while a class or a track
  // colours them.
  readonly genes: readonly string[]
  readonly colorScale: GeneExpressionColorScale
  readonly scaleRange: GeneScaleRange
  readonly metadata: PreviewMetadataTrack | null
  readonly annotations: CollectionBarAnnotations | null
  readonly classColors: Readonly<Record<string, string>>
  readonly previews: readonly (Pick<PreviewEntry, 'classes'> | null)[]
  // The Python console's layers colour or hide the cells, over the rest.
  readonly pythonDrawn: boolean
}): readonly ViewerLegendSection[] {
  if (pythonDrawn) return []

  if (annotations !== null) {
    const items = new Map<string, CategoryLegendItem>()
    for (const preview of previews) {
      for (const { id, label, color, cellCount } of preview?.classes?.classes ?? []) {
        const seen = items.get(id)
        items.set(id, {
          id,
          label: seen?.label ?? label,
          color: classColors[id] ?? color ?? NO_CLASS_COLOR,
          count: (seen?.count ?? 0) + cellCount,
          visible: !annotations.hiddenIds.has(id),
        })
      }
    }

    return items.size === 0
      ? []
      : [
          {
            kind: 'categories',
            id: `stack:${annotations.groupId}`,
            title: annotations.label,
            items: [...items.values()],
          },
        ]
  }

  if (metadata !== null) {
    return [
      {
        kind: 'continuous',
        id: `stack:${metadata.id}`,
        title: metadata.label,
        gradient: metadataScaleGradient(),
        min: metadataValueText(metadata.min),
        max: metadataValueText(metadata.max),
      },
    ]
  }

  if (genes.length === 0) return []

  // A typed top is every section's; on Auto or a percentile, each runs up to
  // that percentile of its own scores, as the stack's scale says.
  const shared = typeof scaleRange.max === 'number'
  const percentile = geneScalePercentile(scaleRange)
  const bounds = geneScaleBounds(scaleRange, 0)

  return [
    {
      kind: 'continuous',
      id: 'stack:genes',
      title: genes.length === 1 ? (genes[0] ?? '') : `${genes.length.toString()} genes`,
      detail: shared
        ? undefined
        : cellsMode
          ? `Up to the ${formatPercentile(percentile)} percentile of the scores above 0`
          : `Each section up to its own ${formatPercentile(percentile)} percentile of the scores above 0`,
      gradient: geneExpressionScaleGradient(colorScale),
      min: formatGeneScaleValue(bounds.min),
      max: shared ? formatGeneScaleValue(bounds.max) : `p${percentile.toString()}`,
    },
  ]
}
