import type {
  AnalysisEmbedding,
  AnalysisEmbeddingElementLabel,
  AnalysisEmbeddingOption,
} from '../../data/analysisEmbeddings'

export type AnalysisEmbeddingState<ErrorType = unknown> =
  | { readonly status: 'idle' }
  | {
      readonly status: 'available'
      readonly url: string
      readonly options: readonly AnalysisEmbeddingOption[]
    }
  | {
      readonly status: 'loading'
      readonly url: string
      readonly options?: readonly AnalysisEmbeddingOption[]
    }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly embeddings: readonly AnalysisEmbedding[]
      readonly options?: readonly AnalysisEmbeddingOption[]
    }
  // The views stay listed, so another can be loaded after one fails.
  | {
      readonly status: 'error'
      readonly url: string
      readonly error: ErrorType
      readonly options?: readonly AnalysisEmbeddingOption[]
    }

export const IDLE_ANALYSIS_EMBEDDING_STATE: AnalysisEmbeddingState<never> = {
  status: 'idle',
}

export function analysisEmbeddingOptionsReady(
  url: string,
  options: readonly AnalysisEmbeddingOption[],
): AnalysisEmbeddingState<never> {
  return { status: 'available', url, options }
}

export function analysisEmbeddingLoadStarted(
  url: string,
  options?: readonly AnalysisEmbeddingOption[],
): AnalysisEmbeddingState<never> {
  return {
    status: 'loading',
    url,
    ...(options === undefined ? {} : { options }),
  }
}

export function analysisEmbeddingLoadReady(
  url: string,
  embeddings: readonly AnalysisEmbedding[],
  options?: readonly AnalysisEmbeddingOption[],
): AnalysisEmbeddingState<never> {
  return {
    status: 'ready',
    url,
    embeddings,
    ...(options === undefined ? {} : { options }),
  }
}

// Cancel (15.3-D): back to the list of embeddings to load, or idle when the
// dataset listed none.
export function analysisEmbeddingLoadCancelled<ErrorType>(
  state: AnalysisEmbeddingState<ErrorType>,
): AnalysisEmbeddingState<ErrorType> {
  if (state.status !== 'loading') {
    return state
  }

  return state.options === undefined || state.options.length === 0
    ? IDLE_ANALYSIS_EMBEDDING_STATE
    : analysisEmbeddingOptionsReady(state.url, state.options)
}

// Back to the list of embeddings to load, or idle when the dataset listed
// none, from any state: a Visium HD bin-size switch drops the last tier's
// projection, which names that tier's bins.
export function analysisEmbeddingCleared<ErrorType>(
  state: AnalysisEmbeddingState<ErrorType>,
): AnalysisEmbeddingState<ErrorType> {
  if (state.status === 'idle' || state.status === 'available') {
    return state
  }

  const { options } = state
  return options === undefined || options.length === 0
    ? IDLE_ANALYSIS_EMBEDDING_STATE
    : analysisEmbeddingOptionsReady(state.url, options)
}

export function analysisEmbeddingLoadFailed<ErrorType>(
  url: string,
  error: ErrorType,
  options?: readonly AnalysisEmbeddingOption[],
): AnalysisEmbeddingState<ErrorType> {
  return {
    status: 'error',
    url,
    error,
    ...(options === undefined ? {} : { options }),
  }
}

const pointIdsByEmbedding = new WeakMap<AnalysisEmbedding, ReadonlySet<string>>()

function embeddingPointIds(embedding: AnalysisEmbedding): ReadonlySet<string> {
  let ids = pointIdsByEmbedding.get(embedding)
  if (ids === undefined) {
    ids = new Set(embedding.points.map((point) => point.id))
    pointIdsByEmbedding.set(embedding, ids)
  }
  return ids
}

export function analysisEmbeddingStatusCopy<ErrorType>(
  state: AnalysisEmbeddingState<ErrorType>,
  activeEmbedding: AnalysisEmbedding | null,
  roiElementIds: readonly string[],
  selectedElementId: string | null,
  elementLabel: AnalysisEmbeddingElementLabel = 'cells',
): string {
  if (state.status === 'loading') {
    return 'Loading'
  }

  if (state.status === 'available') {
    const noun = state.options.length === 1 ? 'view' : 'views'
    return `${state.options.length.toLocaleString()} ${noun} available`
  }

  if (state.status === 'ready') {
    if (activeEmbedding === null) {
      return 'No projection'
    }

    // The plotted points the ROI and selection light, each once: an ROI can
    // hold cells the projection leaves out, and the selected cell can be in
    // the ROI.
    const plotted = embeddingPointIds(activeEmbedding)
    const linked = new Set<string>()
    for (const elementId of roiElementIds) {
      if (plotted.has(elementId)) linked.add(elementId)
    }
    if (selectedElementId !== null && plotted.has(selectedElementId)) {
      linked.add(selectedElementId)
    }
    const linkedCount = linked.size

    return linkedCount === 0
      ? `${activeEmbedding.label}: ${activeEmbedding.points.length.toLocaleString()} ${elementLabel}`
      : `${activeEmbedding.label}: ${linkedCount.toLocaleString()} linked`
  }

  if (state.status === 'error') {
    return 'Unavailable'
  }

  return 'Idle'
}

export function analysisEmbeddingOptionsForState(
  state: AnalysisEmbeddingState,
): readonly AnalysisEmbeddingOption[] {
  if (
    state.status === 'available' ||
    state.status === 'loading' ||
    state.status === 'error'
  ) {
    return state.options ?? []
  }

  if (state.status === 'ready') {
    return (
      state.options ??
      state.embeddings.map((embedding) => ({
        kind: embedding.kind,
        label: embedding.label,
        sourcePath: embedding.sourcePath,
      }))
    )
  }

  return []
}
