import { useMemo } from 'react'
import type { BBox } from '../../data/coords'
import type { ImportedSegmentation } from '../../datasets/importedSegmentation'
import {
  segmentationFormatFromFileName,
  segmentationFormatFromName,
  type SegmentationCoordinates,
  type SegmentationFormat,
  type SegmentationSource,
} from '../../datasets/segmentationSource'
import { shouldLoadBoundaryPolygons } from '../../rendering/boundaryViewport'
import { localFolderFromFiles } from '../../zarr/localFolderStore'
import type { OverviewViewState } from '../../rendering/deckLayers'
import { percentToOpacity } from '../../rendering/layerOpacity'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { BoundaryLoadState } from '../dataset/datasetLoadModel'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import type {
  ImportedSegmentationController,
  ImportedSegmentationState,
} from '../segmentation/useImportedSegmentation'
import type { SegmentationCellsModel } from '../segmentation/useImageCellsModel'
import type { SegmentRegionModel } from '../segmentation/useSegmentRegion'

// The Segmentation section (plan 25): import a label mask or polygon outlines
// onto a plain image, and how its outlines are drawn.
export interface SegmentationSectionModel {
  readonly state: ImportedSegmentationState
  // Outlines are drawn (the header checkbox).
  readonly show: boolean
  readonly onShowChange: (show: boolean) => void
  readonly outlineColor: string
  readonly onOutlineColorChange: (color: string) => void
  // 0–1; the control shows percent.
  readonly opacity: number
  readonly onOpacityPercentChange: (percent: number) => void
  readonly view: SegmentationViewStatus
  // Each returns an error to show, or null once the load has started.
  readonly onLoadUrl: (url: string, options: SegmentationImportOptions) => string | null
  readonly onLoadFile: (file: File, options: SegmentationImportOptions) => string | null
  // A picked folder's files, for an OME-Zarr label image.
  readonly onLoadFolder: (files: ArrayLike<File>) => string | null
  readonly onRemove: () => void
  // Turning the outlines into cells, or the cells view's summary (plan 34).
  readonly cells: SegmentationCellsModel | null
  // Cellpose-SAM on a region of the image (plan 45); null where it is not
  // offered.
  readonly segmentRegion: SegmentRegionModel | null
}

export interface SegmentationImportOptions {
  // Null takes the format from the name.
  readonly format: SegmentationFormat | null
  readonly coordinates: SegmentationCoordinates
}

// What the view shows of a ready segmentation.
export type SegmentationViewStatus =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'drawn'; readonly count: number }
  // Too many outlines in view to draw; `count` is how many, when known, and
  // an estimate for a mask.
  | {
      readonly kind: 'over-limit'
      readonly count?: number
      readonly estimated: boolean
      readonly limit: number
    }
  // The mask has no level fine enough to trace this view.
  | { readonly kind: 'zoom-in' }
  | { readonly kind: 'error'; readonly message: string }

export const DEFAULT_SEGMENTATION_OUTLINE_COLOR = '#4ade80'

export interface SegmentationSectionModelInput {
  readonly appendDebugEvent: AppendDebugEvent
  readonly boundaryCellLimit: number
  readonly boundaryState: BoundaryLoadState<StructuredLoadError>
  readonly controller: ImportedSegmentationController
  readonly currentViewport: {
    readonly bbox: BBox
    readonly viewState: OverviewViewState
  } | null
  readonly outlineColor: string
  readonly outlineOpacity: number
  readonly setOutlineColor: (color: string) => void
  readonly setOutlineOpacity: (opacity: number) => void
  readonly setShowOutlines: (show: boolean) => void
  readonly showOutlines: boolean
  readonly cells?: SegmentationCellsModel | null
  readonly segmentRegion?: SegmentRegionModel | null
}

export function useSegmentationSectionModel({
  appendDebugEvent,
  boundaryCellLimit,
  boundaryState,
  controller,
  currentViewport,
  outlineColor,
  outlineOpacity,
  setOutlineColor,
  setOutlineOpacity,
  setShowOutlines,
  showOutlines,
  cells = null,
  segmentRegion = null,
}: SegmentationSectionModelInput): SegmentationSectionModel {
  // Counting a million polygons in view takes milliseconds, so the count is
  // kept until the view or the segmentation changes.
  const { segmentation } = controller
  const view = useMemo(
    () =>
      segmentationViewStatus({
        boundaryCellLimit,
        boundaryState,
        currentViewport,
        segmentation,
        showOutlines,
      }),
    [boundaryCellLimit, boundaryState, currentViewport, segmentation, showOutlines],
  )
  const load = (
    url: string,
    file: File | undefined,
    options: SegmentationImportOptions,
  ): string | null => {
    const format =
      options.format ??
      (file === undefined
        ? segmentationFormatFromName(url)
        : segmentationFormatFromFileName(file.name))

    if (format === null) {
      return 'The format cannot be told from the name. Choose one under Format.'
    }

    if (file === undefined && !/^https?:\/\//i.test(url)) {
      return 'Enter an http or https URL.'
    }

    const source: SegmentationSource = {
      url,
      ...(file === undefined ? {} : { file }),
      format,
      coordinates: options.coordinates,
    }
    controller.load(source)
    return null
  }

  return {
    state: controller.state,
    show: showOutlines,
    onShowChange: (show) => {
      setShowOutlines(show)
      appendDebugEvent(`Segmentation outlines ${show ? 'shown' : 'hidden'}`, {
        coalesceKey: 'segmentation-outlines',
      })
    },
    outlineColor,
    onOutlineColorChange: (color) => {
      setOutlineColor(color)
    },
    opacity: outlineOpacity,
    onOpacityPercentChange: (percent) => {
      setOutlineOpacity(percentToOpacity(percent))
      appendDebugEvent(`Segmentation outline opacity: ${percent.toString()}%`, {
        coalesceKey: 'segmentation-opacity',
      })
    },
    view,
    onLoadUrl: (url, options) => load(url.trim(), undefined, options),
    onLoadFile: (file, options) => load(file.name, file, options),
    onLoadFolder: (files) => {
      const folder = localFolderFromFiles(files)

      if (folder === null) {
        return 'Choose the folder of an OME-Zarr label image.'
      }

      if (!folder.files.has('.zattrs') && !folder.files.has('zarr.json')) {
        return `${folder.name} is not a Zarr group: it has no .zattrs or zarr.json. Choose the label image's own folder.`
      }

      controller.load({
        url: folder.name,
        folder,
        format: 'label-zarr',
        coordinates: 'pixels',
      })
      return null
    },
    onRemove: () => {
      controller.clear()
      appendDebugEvent('Segmentation removed', { coalesceKey: 'segmentation' })
    },
    cells,
    segmentRegion,
  }
}

export function segmentationViewStatus({
  boundaryCellLimit,
  boundaryState,
  currentViewport,
  segmentation,
  showOutlines,
}: Pick<
  SegmentationSectionModelInput,
  'boundaryCellLimit' | 'boundaryState' | 'currentViewport' | 'showOutlines'
> & {
  readonly segmentation: ImportedSegmentation | null
}): SegmentationViewStatus {
  if (segmentation === null || !showOutlines) {
    return { kind: 'none' }
  }

  switch (boundaryState.status) {
    case 'loading':
      return { kind: 'loading' }
    case 'error':
      return { kind: 'error', message: boundaryState.error.message }
    case 'ready':
      if (boundaryState.overLimit !== undefined) {
        return boundaryState.overLimit.count === undefined
          ? { kind: 'zoom-in' }
          : {
              kind: 'over-limit',
              count: boundaryState.overLimit.count,
              estimated: false,
              limit: boundaryCellLimit,
            }
      }

      return { kind: 'drawn', count: boundaryState.cellCount }
    case 'idle':
      break
  }

  // Nothing requested: the view holds more than the boundary limit, or none.
  if (currentViewport === null) {
    return { kind: 'none' }
  }

  const count = segmentation.estimateCount(currentViewport.bbox)

  return count > 0 &&
    !shouldLoadBoundaryPolygons(
      { ...currentViewport, visibleCellCount: count },
      { cellLimit: boundaryCellLimit },
    )
    ? {
        kind: 'over-limit',
        count,
        estimated: segmentation.shapeCount === undefined,
        limit: boundaryCellLimit,
      }
    : { kind: 'drawn', count: 0 }
}

// The header's one line: "312,456 outlines", "Label mask", "Reading 40%",
// with a Segment Region preview "Preview · 25 cells" or "312,456 outlines ·
// preview 25 cells". The header's checkbox is the imported segmentation's;
// the preview, drawn too, has its own (a11y-ui review ISS-192).
export function segmentationSummary(model: SegmentationSectionModel): string {
  const imported = importedSummary(model)
  const region = model.cells?.kind === 'cells' ? null : model.segmentRegion
  const result = region?.result ?? null

  if (region === null || result === null) return imported

  const preview = region.previewShown
    ? `${result.cellCount.toLocaleString()} ${result.cellCount === 1 ? 'cell' : 'cells'}`
    : 'hidden'

  return imported === 'None'
    ? `Preview · ${preview.charAt(0).toUpperCase()}${preview.slice(1)}`
    : `${imported} · preview ${preview}`
}

function importedSummary(model: SegmentationSectionModel): string {
  const { state, cells } = model

  if (cells?.kind === 'cells') {
    return cells.summary === null
      ? 'Cells'
      : `${cells.summary.cellCount.toLocaleString()} cells`
  }

  if (cells?.kind === 'measure' && cells.measuring !== null) {
    return cells.measuring.progress === undefined
      ? 'Measuring'
      : `Measuring · ${Math.round(cells.measuring.progress * 100).toString()}%`
  }

  switch (state.status) {
    case 'idle':
      return 'None'
    case 'loading':
      return state.shapeCount === undefined
        ? 'Reading'
        : `Reading · ${state.shapeCount.toLocaleString()}`
    case 'error':
      return 'Failed'
    case 'ready':
      if (!model.show) {
        return 'Hidden'
      }

      return state.segmentation.shapeCount === undefined
        ? 'Label mask'
        : `${state.segmentation.shapeCount.toLocaleString()} outlines`
  }
}
