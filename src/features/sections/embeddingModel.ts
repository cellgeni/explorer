import type {
  AnalysisEmbedding,
  AnalysisEmbeddingElementLabel,
  AnalysisEmbeddingKind,
  AnalysisEmbeddingOption,
} from '../../data/analysisEmbeddings'
import type { AnnotationColorStyle } from '../../rendering/cellStyling'
import {
  analysisEmbeddingOptionsForState,
  type AnalysisEmbeddingState,
} from '../analysis/analysisEmbeddingModel'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'

// UMAP or t-SNE beside the tissue (plan 15.2-G): the floating
// Embedding panel.
export interface EmbeddingModel {
  // "Idle", "Loading", "2 embeddings".
  readonly copy: string
  readonly loading: boolean
  readonly options: readonly AnalysisEmbeddingOption[]
  readonly selectedKind: AnalysisEmbeddingKind
  readonly onKindChange: (kind: AnalysisEmbeddingKind) => void
  readonly canLoad: boolean
  readonly onLoad: () => void
  // The dataset lists embeddings and none is loaded or loading: the window
  // loads the first the first time it opens on the dataset (a11y-ui review
  // ISS-160).
  readonly loadOnOpen: boolean
  readonly embedding: AnalysisEmbedding | null
  readonly annotationStyles: readonly AnnotationColorStyle[]
  // Selection sync both ways: the ROI's and the selected cell's points light
  // up, and picking a point selects that cell or bin.
  readonly roiElementIds: readonly string[]
  readonly selectedElementId: string | null
  readonly elementLabel: AnalysisEmbeddingElementLabel
  readonly onSelectElement: (elementId: string) => void
  // Names the plot's exports.
  readonly datasetUrl: string | null
}

export interface EmbeddingModelInput {
  readonly activeEmbedding: AnalysisEmbedding | null
  readonly analysisEmbeddingState: AnalysisEmbeddingState
  readonly annotationStyles: readonly AnnotationColorStyle[]
  readonly appendDebugEvent: AppendDebugEvent
  readonly copy: string
  readonly datasetReady: boolean
  readonly datasetUrl: string | null
  readonly elementLabel: AnalysisEmbeddingElementLabel
  readonly onLoad: () => void
  readonly onSelectElement: (elementId: string) => void
  readonly roiElementIds: readonly string[]
  readonly selectedElementId: string | null
  readonly selectedKind: AnalysisEmbeddingKind
  readonly setSelectedKind: (kind: AnalysisEmbeddingKind) => void
}

export function useEmbeddingModel({
  activeEmbedding,
  analysisEmbeddingState,
  annotationStyles,
  appendDebugEvent,
  copy,
  datasetReady,
  datasetUrl,
  elementLabel,
  onLoad,
  onSelectElement,
  roiElementIds,
  selectedElementId,
  selectedKind,
  setSelectedKind,
}: EmbeddingModelInput): EmbeddingModel {
  const loading = analysisEmbeddingState.status === 'loading'
  const options = analysisEmbeddingOptionsForState(analysisEmbeddingState)

  return {
    copy,
    loading,
    options,
    // The view the user picked while it is one to pick, which the next Load
    // reads (an AnnData file loads one obsm key at a time), else the one
    // shown.
    selectedKind: options.some((option) => option.kind === selectedKind)
      ? selectedKind
      : (activeEmbedding?.kind ?? selectedKind),
    onKindChange: (kind) => {
      setSelectedKind(kind)
      appendDebugEvent(`Embedding view: ${kind}`)
    },
    canLoad: datasetReady && !loading,
    onLoad,
    loadOnOpen:
      datasetReady && analysisEmbeddingState.status === 'available' && options.length > 0,
    embedding: activeEmbedding,
    annotationStyles,
    roiElementIds,
    selectedElementId,
    elementLabel,
    onSelectElement,
    datasetUrl,
  }
}
