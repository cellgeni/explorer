import type { BBox } from '../data/coords'
import type { ImagePyramidPlane } from '../data/imagePyramid'
import type { PackedLabelIds } from './spatialDataLabelIds'
import type { Affine2D } from './spatialDataTransforms'

// What the viewer needs to draw a labels element as a raster: its levels cut
// into chunks of label ids, placed in µm, and which cell each id belongs to.
// The viewer colours the ids itself, so a new colouring reads no chunk again.

// One chunk of a level, as ids.
export interface LabelRasterChunk extends PackedLabelIds {
  readonly col: number
  readonly row: number
  // The chunk's first pixel in its level.
  readonly x0: number
  readonly y0: number
}

export interface LabelRasterRegion {
  // The labels element's name.
  readonly name: string
  // Finest level whose pixels over `bbox` (in µm) fit `maxPixels`, or the
  // coarsest.
  levelForBbox(bbox: BBox, maxPixels: number): number
  // Pixels of a level over `bbox`.
  pixelsInBbox(level: number, bbox: BBox): number
  chunksForBbox(
    level: number,
    bbox: BBox,
  ): readonly { readonly col: number; readonly row: number }[]
  // The pixels of a level a chunk covers; chunks at the edges are cut to the
  // level.
  chunkWindow(
    level: number,
    col: number,
    row: number,
  ): {
    readonly x0: number
    readonly y0: number
    readonly width: number
    readonly height: number
  }
  // A level's pixel corner coordinates in µm.
  levelToMicrometres(level: number): Affine2D
  // At the image's plane, for labels that follow it. Chunks come back the same
  // objects while the reader keeps them.
  chunk(
    level: number,
    col: number,
    row: number,
    options?: { readonly signal?: AbortSignal; readonly plane?: ImagePyramidPlane },
  ): Promise<LabelRasterChunk>
  // The table cell a label is, or undefined for an id the table has no row for.
  cellIdOf(label: number): string | undefined
}

export interface LabelRasterSource {
  readonly regions: readonly LabelRasterRegion[]
}

// A dataset that can draw its cell labels as a raster. It resolves null when
// it has none: no table, or cells outlined from shapes.
export interface LabelRasterDataset {
  labelRaster(): Promise<LabelRasterSource | null>
}

export function isLabelRasterDataset(dataset: unknown): dataset is LabelRasterDataset {
  return (
    typeof dataset === 'object' &&
    dataset !== null &&
    typeof (dataset as Partial<LabelRasterDataset>).labelRaster === 'function'
  )
}
