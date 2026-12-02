import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  cellImageLevelReadSize,
  cellImageLevels,
  cellImagePieces,
  defaultCellImageLevel,
  defaultOutlineLevel,
  type CellImageReadSize,
} from '../../data/cellImageMeasurer'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { ImportedSegmentation } from '../../datasets/importedSegmentation'
import {
  cellsReadDecision,
  isMeasurableChannel,
  labelRasterBytes,
  LABEL_RASTER_MAX_BYTES,
  median,
  type CellsReadDecision,
  type SegmentedImageSummary,
  type SegmentedImageView,
} from '../../datasets/segmentedImageModel'
import type { AppPlatformKind } from '../app-shell/platformAdapter'
import { formatMicrometersPerPixel } from '../query/cellQueryModel'
import { formatCellImageReadSize } from '../query/cellQueryImage'
import { imageCellsLoadingDetail, type ImageCellsState } from './imageCellsState'

// The Segmentation section's Cells block (plan 34): on an image, measuring
// its segmentation's outlines or a mask's labels into cells; in the cells
// view, what was measured and the way back.

export interface SegmentationCellsLevelOption {
  readonly value: number
  readonly label: string
}

export type SegmentationCellsModel =
  | { readonly kind: 'unavailable'; readonly reason: string }
  | {
      readonly kind: 'measure'
      // What becomes the cells.
      readonly cellsFrom: 'outlines' | 'labels'
      readonly levels: readonly SegmentationCellsLevelOption[]
      readonly level: number
      readonly onLevelChange: (level: number) => void
      readonly channelCount: number
      // RGB channels, which are not measured.
      readonly skippedChannels: number
      // Every channel's read at the level; null while it is worked out.
      readonly read: CellImageReadSize | null
      readonly decision: CellsReadDecision
      // Why the level is not measured, when it is refused.
      readonly refusal: string | null
      // The question before a large read is showing.
      readonly confirming: boolean
      // Measures, or asks first above the budget.
      readonly onMeasure: () => void
      readonly onConfirm: () => void
      readonly onCancelConfirm: () => void
      readonly measuring: { readonly detail: string; readonly progress?: number } | null
      readonly onCancelMeasuring: () => void
    }
  | {
      readonly kind: 'cells'
      readonly summary: SegmentedImageSummary | null
      readonly onImageOnly: () => void
    }

export interface UseImageCellsModelInput {
  readonly platformKind: AppPlatformKind
  // The image view's ready segmentation.
  readonly segmentation: ImportedSegmentation | null
  // The image's loader, null while it opens, and its channels: none for an
  // image without channel metadata, such as a plain grayscale TIFF.
  readonly imageLoader: ImagePyramidLoader | null
  readonly channels: readonly MorphologyImageChannel[]
  readonly state: ImageCellsState
  readonly onMeasure: (view: SegmentedImageView) => void
  readonly onCancelMeasuring: () => void
  readonly onImageOnly: () => void
  // A link's `cells=` level, measured once the segmentation is ready (34-D9).
  readonly linkLevel: number | null
  readonly onLinkLevelUsed: () => void
}

export function useImageCellsModel({
  platformKind,
  segmentation,
  imageLoader,
  channels,
  state,
  onMeasure,
  onCancelMeasuring,
  onImageOnly,
  linkLevel,
  onLinkLevelUsed,
}: UseImageCellsModelInput): SegmentationCellsModel | null {
  const polygons = segmentation?.polygons
  const isMask = polygons === undefined && segmentation?.typicalCellArea !== undefined
  // Worked out only for an image with polygons or a mask to measure.
  const active = platformKind === 'image' && (polygons !== undefined || isMask)
  const measurable = useMemo(
    () => (active ? channels.filter(isMeasurableChannel) : []),
    [active, channels],
  )
  // A mask is read at a level even when no channel is measured.
  const levelLoader = measurable[0]?.loader ?? (active && isMask ? imageLoader : null)
  const maskArea = useTypicalCellArea(active && isMask ? segmentation : null)
  const defaultLevel = useMemo(() => {
    if (levelLoader === null) return 0
    if (polygons !== undefined) {
      return defaultOutlineLevel(levelLoader, median(polygons.areas))
    }
    return maskArea === null
      ? defaultCellImageLevel(levelLoader)
      : defaultOutlineLevel(levelLoader, maskArea)
  }, [levelLoader, maskArea, polygons])
  // The levels too large for a mask's raster (34-D12).
  const rasterRefused = useMemo(
    () =>
      levelLoader === null || !isMask
        ? []
        : cellImageLevels(levelLoader).map(({ level: value }) => {
            const pieces = cellImagePieces(levelLoader, value)
            return labelRasterBytes(pieces.width, pieces.height) > LABEL_RASTER_MAX_BYTES
          }),
    [isMask, levelLoader],
  )
  const [chosen, setChosen] = useState<{
    readonly segmentation: ImportedSegmentation
    readonly level: number
  } | null>(null)
  // A link's level stands until the user picks another or measures.
  const linked =
    linkLevel === null || levelLoader === null
      ? null
      : Math.max(0, Math.min(levelLoader.numLevels - 1, linkLevel))
  const level =
    chosen !== null && chosen.segmentation === segmentation
      ? chosen.level
      : (linked ?? defaultLevel)
  const [confirmingFor, setConfirmingFor] = useState<ImportedSegmentation | null>(null)
  const sizes = useLevelReadSizes(measurable, levelLoader)
  const read = sizes?.[level] ?? null
  const levelDecision = (value: number, bytes: number) =>
    rasterRefused[value] === true ? 'refuse' : cellsReadDecision(bytes)
  const decision =
    rasterRefused[level] === true
      ? 'refuse'
      : read === null
        ? 'measure'
        : cellsReadDecision(read.bytes)
  // A link above the budget asks, as the button would (34-D9).
  const confirming =
    (segmentation !== null && confirmingFor === segmentation) ||
    (linked !== null && level === linked && sizes !== null && decision === 'ask')

  const measure = useCallback(
    (atLevel: number) => {
      if (segmentation === null) return
      onLinkLevelUsed()
      onMeasure({
        segmentation: segmentation.source,
        level: atLevel,
        opened: segmentation,
      })
    },
    [onLinkLevelUsed, onMeasure, segmentation],
  )

  // A link's level within the budget is measured without asking, once the
  // read is known.
  const linkedDecision =
    linked === null || sizes === null
      ? null
      : levelDecision(linked, sizes[linked]?.bytes ?? 0)
  useEffect(() => {
    if (
      linked !== null &&
      active &&
      state.status === 'idle' &&
      linkedDecision === 'measure'
    ) {
      measure(linked)
    }
  }, [active, linked, linkedDecision, measure, state.status])

  const levelOptions = useMemo(
    () =>
      levelLoader === null
        ? []
        : cellImageLevels(levelLoader).map(({ level: value, micrometersPerPixel }) => {
            const size = sizes?.[value] ?? null
            return {
              value,
              label: `Level ${value.toString()} · ${formatMicrometersPerPixel(micrometersPerPixel)} µm/px${
                size === null ? '' : ` · ${formatCellImageReadSize(size)}`
              }${value === defaultLevel ? ' (default)' : ''}`,
            }
          }),
    [defaultLevel, levelLoader, sizes],
  )

  if (platformKind === 'image-cells') {
    return {
      kind: 'cells',
      summary: state.status === 'ready' ? state.summary : null,
      onImageOnly,
    }
  }

  if (platformKind !== 'image' || segmentation === null) return null

  if (!active) {
    return {
      kind: 'unavailable',
      reason: 'This segmentation’s outlines cannot become cells.',
    }
  }

  if (imageLoader === null) {
    return { kind: 'unavailable', reason: 'The image is still opening.' }
  }

  // An RGB image's outlines become cells without means: nothing is read.
  const nothingToRead = measurable.length === 0

  return {
    kind: 'measure',
    cellsFrom: isMask ? 'labels' : 'outlines',
    levels: nothingToRead && !isMask ? [] : levelOptions,
    level,
    onLevelChange: (value) => {
      onLinkLevelUsed()
      setChosen({ segmentation, level: value })
      setConfirmingFor(null)
    },
    channelCount: measurable.length,
    skippedChannels: channels.length - measurable.length,
    read: nothingToRead ? { bytes: 0, exact: true } : read,
    decision: nothingToRead && !isMask ? 'measure' : decision,
    refusal:
      rasterRefused[level] === true
        ? 'At this level the mask’s cells take more memory than the browser can spare. Choose a coarser level.'
        : null,
    confirming: !nothingToRead && confirming,
    onMeasure: () => {
      if (decision === 'refuse') return
      if (decision === 'ask') {
        setConfirmingFor(segmentation)
        return
      }
      setConfirmingFor(null)
      measure(level)
    },
    onConfirm: () => {
      setConfirmingFor(null)
      measure(level)
    },
    onCancelConfirm: () => {
      onLinkLevelUsed()
      setConfirmingFor(null)
    },
    measuring: imageCellsLoadingDetail(state) ?? null,
    onCancelMeasuring,
  }
}

// A mask's median cell area in µm², from a sample of its labels; null while
// it is worked out or when the sample holds none.
function useTypicalCellArea(segmentation: ImportedSegmentation | null): number | null {
  const [area, setArea] = useState<{
    readonly segmentation: ImportedSegmentation
    readonly area: number | null
  } | null>(null)

  useEffect(() => {
    if (segmentation?.typicalCellArea === undefined) return
    const controller = new AbortController()

    segmentation.typicalCellArea(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setArea({ segmentation, area: value })
      },
      () => undefined,
    )

    return () => {
      controller.abort()
    }
  }, [segmentation])

  return area !== null && area.segmentation === segmentation ? area.area : null
}

// Each level's read for every measurable channel, once the tile indexes have
// told it; a level a loader cannot size is left out (null).
function useLevelReadSizes(
  channels: readonly MorphologyImageChannel[],
  levelLoader: MorphologyImageChannel['loader'] | null,
): readonly (CellImageReadSize | null)[] | null {
  const [sizes, setSizes] = useState<{
    readonly channels: readonly MorphologyImageChannel[]
    readonly sizes: readonly (CellImageReadSize | null)[]
  } | null>(null)

  useEffect(() => {
    if (levelLoader === null) return
    const controller = new AbortController()
    const levels = Array.from({ length: levelLoader.numLevels }, (_, level) => level)

    void Promise.all(
      levels.map(async (level) => {
        const perChannel = await Promise.all(
          channels.map((channel) =>
            cellImageLevelReadSize(channel.loader, level, controller.signal),
          ),
        )
        if (perChannel.some((size) => size === null)) return null
        return {
          bytes: perChannel.reduce((total, size) => total + (size?.bytes ?? 0), 0),
          exact: perChannel.every((size) => size?.exact === true),
        }
      }),
    ).then(
      (levelSizes) => {
        if (!controller.signal.aborted) setSizes({ channels, sizes: levelSizes })
      },
      () => undefined,
    )

    return () => {
      controller.abort()
    }
  }, [channels, levelLoader])

  return sizes?.channels === channels ? sizes.sizes : null
}
