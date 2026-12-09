import type { AnalysisEmbedding } from '../../data/analysisEmbeddings'
import type { AnnotationColorStyle } from '../../rendering/cellStyling'
import { formatCsv } from '../../utils/csv'

// Each point's ID, coordinates and class: the first shown class that holds
// it, as the plot colours it.
export function embeddingCsv(
  embedding: AnalysisEmbedding,
  annotationStyles: readonly AnnotationColorStyle[],
  noun: string,
): string {
  const classOf = new Map<string, string>()
  for (const style of annotationStyles) {
    for (const cellId of style.cellIds) {
      if (!classOf.has(cellId)) classOf.set(cellId, style.label ?? style.id)
    }
  }
  const annotated = annotationStyles.length > 0
  const header = [
    noun,
    `${embedding.label}_1`,
    `${embedding.label}_2`,
    ...(annotated ? ['class'] : []),
  ]

  return formatCsv([
    header,
    ...embedding.points.map((point) => [
      point.id,
      String(point.x),
      String(point.y),
      ...(annotated ? [classOf.get(point.id) ?? ''] : []),
    ]),
  ])
}
