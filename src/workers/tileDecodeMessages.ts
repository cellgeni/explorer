import type { TiffStripBandDecodeOptions } from '../codecs/tiffStrips'
import type { TiffTileDecodeMetadata } from '../codecs/tiffTile'
import type { TileCellMeasureOptions, TileCells } from '../data/tileCellMeasure'
import type { TileRaster } from '../data/tileRaster'
import type { TileSampling } from '../data/tileSamples'
import type { PackedLabelIds } from '../datasets/spatialDataLabelIds'
import type { PackedLabelTrace } from '../datasets/spatialDataLabelTrace'
import type { TiffLabelTraceOptions } from './tiffLabelTraceCore'

// Decodes a tile and returns its raster: samples to window and colour as it
// is drawn, or an RGB bitmap.
export interface TileDecodeRequest extends TiffTileDecodeMetadata {
  readonly id: number
  readonly bytes: ArrayBuffer
}

// Decodes a tile and returns auto-contrast samples instead of a raster.
export interface TileSamplesRequest extends TiffTileDecodeMetadata {
  readonly id: number
  readonly bytes: ArrayBuffer
  readonly sampling: TileSampling
}

// The cells whose discs touch a tile and what to measure under them.
export interface TileMeasure extends TileCellMeasureOptions {
  readonly cells: TileCells
}

// Decodes a tile and returns per-cell sums instead of a raster (plan 26).
export interface TileMeasureRequest extends TiffTileDecodeMetadata {
  readonly id: number
  readonly bytes: ArrayBuffer
  readonly measure: TileMeasure
}

// Decodes a band of TIFF strips and returns its sample bytes.
export interface TileStripBandRequest extends TiffStripBandDecodeOptions {
  readonly id: number
  readonly bytes: ArrayBuffer
}

// Decodes a tile of a label image and traces its labels.
export interface TileLabelTraceRequest extends TiffLabelTraceOptions {
  readonly id: number
  readonly bytes: ArrayBuffer
  readonly labelTrace: true
}

// Decodes a tile of a label image into label ids (plan 34-D12).
export interface TileLabelIdsRequest extends TiffLabelTraceOptions {
  readonly id: number
  readonly bytes: ArrayBuffer
  readonly labelIds: true
}

// Decodes a tile and returns its pixels as stored, for a volume (3D view).
export interface TilePixelsRequest extends TiffTileDecodeMetadata {
  readonly id: number
  readonly bytes: ArrayBuffer
  readonly pixels: true
}

export type TileDecodeWorkerRequest =
  | TileDecodeRequest
  | TileSamplesRequest
  | TileMeasureRequest
  | TileStripBandRequest
  | TileLabelTraceRequest
  | TileLabelIdsRequest
  | TilePixelsRequest

export type TileDecodeResponse =
  | TileDecodeSuccess
  | TileSamplesSuccess
  | TileMeasureSuccess
  | TileStripBandSuccess
  | TileLabelTraceSuccess
  | TileLabelIdsSuccess
  | TilePixelsSuccess
  | TileDecodeFailure

export interface TileDecodeSuccess {
  readonly id: number
  readonly ok: true
  readonly raster: TileRaster
}

export interface TileSamplesSuccess {
  readonly id: number
  readonly ok: true
  readonly samples: Float64Array
  readonly pixelCount: number
}

export interface TileMeasureSuccess {
  readonly id: number
  readonly ok: true
  readonly sum: Float64Array
  readonly count: Uint32Array
  readonly above: Uint32Array
  readonly centre?: Float64Array
}

export interface TileStripBandSuccess {
  readonly id: number
  readonly ok: true
  readonly band: ArrayBuffer
}

export interface TileLabelTraceSuccess {
  readonly id: number
  readonly ok: true
  readonly trace: PackedLabelTrace
}

export interface TileLabelIdsSuccess {
  readonly id: number
  readonly ok: true
  readonly ids: PackedLabelIds
}

export interface TilePixelsSuccess {
  readonly id: number
  readonly ok: true
  // 8- or 16-bit samples, `samplesPerPixel` of them per pixel.
  readonly pixels: Uint8Array | Uint16Array
  readonly width: number
  readonly height: number
  readonly samplesPerPixel: number
}

export interface TileDecodeFailure {
  readonly id: number
  readonly ok: false
  readonly error: string
}
