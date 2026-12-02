import type {
  CellMeasurementProgress,
  SegmentedImageSummary,
  SegmentedImageView,
} from '../../datasets/segmentedImageModel'

// An image's cells view (plan 34): measuring while its load is pending, then
// what was measured once it is on screen.
export type ImageCellsState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'measuring'
      readonly url: string
      readonly view: SegmentedImageView
      // Null until the measurement reports.
      readonly progress: CellMeasurementProgress | null
    }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly view: SegmentedImageView
      readonly summary: SegmentedImageSummary
    }

export const IDLE_IMAGE_CELLS_STATE: ImageCellsState = { status: 'idle' }

export function imageCellsMeasuring(
  url: string,
  view: SegmentedImageView,
): ImageCellsState {
  return { status: 'measuring', url, view, progress: null }
}

// Progress for the measurement under way, and none for another.
export function imageCellsProgress(
  state: ImageCellsState,
  url: string,
  progress: CellMeasurementProgress,
): ImageCellsState {
  return state.status === 'measuring' && state.url === url
    ? { ...state, progress }
    : state
}

// The loading list's line for a measurement (34-D8).
export function imageCellsLoadingDetail(
  state: ImageCellsState,
): { readonly detail: string; readonly progress?: number } | undefined {
  if (state.status !== 'measuring') return undefined
  const { progress } = state

  if (progress === null || progress.stage === 'outlines') {
    return { detail: 'Reading the outlines' }
  }

  if (progress.stage === 'mask') {
    return { detail: 'Finding the mask’s cells', progress: progress.fraction }
  }

  return {
    detail:
      progress.channel === undefined
        ? `${progress.channelCount.toLocaleString()} channels`
        : `${progress.channel}, ${(progress.channelsDone + 1).toLocaleString()} of ${progress.channelCount.toLocaleString()} channels`,
    progress: progress.fraction,
  }
}

// The link's segmentation with the level its cells were measured at.
export function withCellsLevel<Link extends { readonly url: string }>(
  link: Link | undefined,
  level: number,
): (Link & { readonly cellsLevel: number }) | undefined {
  return link === undefined ? undefined : { ...link, cellsLevel: level }
}
