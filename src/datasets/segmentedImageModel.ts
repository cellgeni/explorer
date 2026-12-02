// What an image's cells view (plan 34) is made of and reports, apart from the
// dataset that measures it, so the interface can name it without loading
// the AnnData reader.

import { canMeasureCellImage } from '../data/cellImageMeasurer'
import type { MorphologyImageChannel } from '../data/morphologyImage'
import type { ImportedSegmentation } from './importedSegmentation'
import type { SegmentationSource } from './segmentationSource'

// The read budget for every channel together (34-D5): Measure Cells asks
// above the first and refuses above the second.
export const CELLS_ASK_BYTES = 4 * 1024 ** 3
export const CELLS_REFUSE_BYTES = 32 * 1024 ** 3

export type CellsReadDecision = 'measure' | 'ask' | 'refuse'

export function cellsReadDecision(bytes: number): CellsReadDecision {
  if (bytes > CELLS_REFUSE_BYTES) return 'refuse'
  return bytes > CELLS_ASK_BYTES ? 'ask' : 'measure'
}

// What the cells view of an image is made from (34-D1).
export interface SegmentedImageView {
  readonly segmentation: SegmentationSource
  // The pyramid level measured; the default (34-D4) when left out.
  readonly level?: number
  // The segmentation as the image view read it, so it is not read again.
  // Not part of the view's identity.
  readonly opened?: ImportedSegmentation
}

// How far a measurement has got, for the loading list (34-D8).
export interface CellMeasurementProgress {
  // Reading the outlines, or finding a mask's cells, then measuring the
  // channels. While a mask is read, `fraction` is of its chunks.
  readonly stage: 'outlines' | 'mask' | 'measuring'
  // The channel being measured.
  readonly channel?: string
  readonly channelsDone: number
  readonly channelCount: number
  // The whole measurement, 0 to 1.
  readonly fraction: number
}

// What was measured, for the Segmentation section and the Log.
export interface SegmentedImageSummary {
  readonly segmentationName: string
  readonly cellCount: number
  // Outlines left out, their centroid off the image.
  readonly outside: number
  // Cells whose repeated ID took a suffix.
  readonly renamed: number
  readonly level: number
  readonly micrometersPerPixel: number
  readonly channels: readonly string[]
  // RGB channels, which are not measured.
  readonly skippedChannels: number
  // Channels read from the measurements kept from an earlier visit.
  readonly channelsKept: number
  readonly bytes: number
  readonly milliseconds: number
}

// A mask's cells are kept as a raster of the measured level, two bytes a
// pixel of the pieces holding cells (34-D12); a level whose every pixel
// would take more is not measured.
export const LABEL_RASTER_MAX_BYTES = 1024 ** 3

export function labelRasterBytes(width: number, height: number): number {
  return width * height * 2
}

// Fluorescence channels: not RGB (26-D1), and readable tile by tile.
export function isMeasurableChannel(channel: MorphologyImageChannel): boolean {
  return (
    (channel.info.samplesPerPixel ?? 1) <= 1 &&
    channel.info.alphaFromIntensity !== false &&
    canMeasureCellImage(channel.loader)
  )
}

export function median(values: Float64Array): number {
  if (values.length === 0) return 0
  const sorted = Float64Array.from(values).sort()
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}
