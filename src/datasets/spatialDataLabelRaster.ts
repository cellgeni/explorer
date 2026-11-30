import type { BBox } from '../data/coords'
import type { ImagePyramidPlane } from '../data/imagePyramid'
import type { LabelRasterChunk, LabelRasterRegion } from './labelRaster'
import type { SpatialDataLabelBounds, SpatialDataLabelsReader } from './spatialDataLabels'
import { composeAffine, type Affine2D } from './spatialDataTransforms'

// A SpatialData labels element drawn as a raster: its reader's levels and
// chunks, in µm, with the cells its ids name.
export class SpatialDataLabelRasterRegion implements LabelRasterRegion {
  constructor(
    readonly name: string,
    private readonly reader: SpatialDataLabelsReader,
    // µm per coordinate-system unit, which the reader's coordinates are in.
    private readonly micrometersPerUnit: number,
    // Table cell ids by label.
    private readonly cellIds: ReadonlyMap<number, string>,
  ) {}

  levelForBbox(bbox: BBox, maxPixels: number): number {
    return this.reader.levelForBounds(this.unitBounds(bbox), maxPixels)
  }

  pixelsInBbox(level: number, bbox: BBox): number {
    return this.reader.windowPixels(level, this.unitBounds(bbox))
  }

  chunksForBbox(
    level: number,
    bbox: BBox,
  ): readonly { readonly col: number; readonly row: number }[] {
    return this.reader.chunksForBounds(level, this.unitBounds(bbox))
  }

  chunkWindow(
    level: number,
    col: number,
    row: number,
  ): {
    readonly x0: number
    readonly y0: number
    readonly width: number
    readonly height: number
  } {
    return this.reader.chunkWindow(level, col, row)
  }

  levelToMicrometres(level: number): Affine2D {
    const scale = this.micrometersPerUnit

    return composeAffine(
      { a: scale, b: 0, c: 0, d: 0, e: scale, f: 0 },
      this.reader.levelToTarget(level),
    )
  }

  async chunk(
    level: number,
    col: number,
    row: number,
    options: { readonly signal?: AbortSignal; readonly plane?: ImagePyramidPlane } = {},
  ): Promise<LabelRasterChunk> {
    return this.reader.ids(level, col, row, options)
  }

  cellIdOf(label: number): string | undefined {
    return this.cellIds.get(label)
  }

  private unitBounds(bbox: BBox): SpatialDataLabelBounds {
    const scale = this.micrometersPerUnit

    return {
      minX: bbox.minX / scale,
      maxX: bbox.maxX / scale,
      minY: bbox.minY / scale,
      maxY: bbox.maxY / scale,
    }
  }
}
