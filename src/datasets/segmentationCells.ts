import type { CellOutlines } from '../data/cellImageMeasurer'
import { shapeRing } from './spatialDataShapes'
import type { SegmentationClass } from './importedSegmentation'
import type { VectorSegmentationShapes } from './vectorSegmentation'

// The cells of an image's polygon segmentation (plan 34-D2): one a polygon,
// named by its ID, placed at its area-weighted centroid, with its area and
// its classes. Polygons whose centroid is off the image are left out.

export interface SegmentationCellColumn {
  // The obs column's name.
  readonly name: string
  readonly categories: readonly string[]
  // Each category's colour, in their order; the viewer's palette without.
  readonly colors?: readonly string[]
  // Each cell's category, or -1 for none.
  readonly codes: Int32Array
}

export interface SegmentationCells {
  // The polygons the cells are from.
  readonly shapes: VectorSegmentationShapes
  // Unique: a repeated ID gets a suffix (`-2`, `-3`, ...).
  readonly ids: readonly string[]
  // Each cell's polygon in the file.
  readonly shapeIndexes: Uint32Array
  // x, y per cell, in micrometres with y down.
  readonly centroids: Float64Array
  // µm² per cell.
  readonly areas: Float64Array
  readonly outlines: CellOutlines
  // Class sets: a GeoJSON's QuPath classes, and a table's text columns of
  // few values.
  readonly classColumns: readonly SegmentationCellColumn[]
  // Polygons left out, their centroid off the image or not a number.
  readonly outside: number
  // Cells whose ID was taken by an earlier cell.
  readonly renamed: number
  // Each polygon's cell ID, or its own ID where it is no cell: the outlines
  // drawn for the cells.
  readonly shapeIds: readonly string[]
}

export interface SegmentationCellsOptions {
  // The image's size in micrometres.
  readonly width: number
  readonly height: number
  // The segmentation's classes with their colours, as its section lists
  // them.
  readonly classes?: readonly SegmentationClass[]
}

export const SEGMENTATION_CLASS_COLUMN = 'class'

export function segmentationCells(
  shapes: VectorSegmentationShapes,
  options: SegmentationCellsOptions,
): SegmentationCells {
  const shapeCount = shapes.ids.length
  const kept: number[] = []

  for (let shape = 0; shape < shapeCount; shape += 1) {
    const x = shapes.centroids[shape * 2] ?? Number.NaN
    const y = shapes.centroids[shape * 2 + 1] ?? Number.NaN

    if (x >= 0 && x <= options.width && y >= 0 && y <= options.height) {
      kept.push(shape)
    }
  }

  const cellCount = kept.length
  const shapeIndexes = Uint32Array.from(kept)
  const centroids = new Float64Array(cellCount * 2)
  const areas = new Float64Array(cellCount)
  const bounds = new Float64Array(cellCount * 4)
  const ids: string[] = []
  const shapeIds = [...shapes.ids]
  const used = new Set<string>()
  let renamed = 0

  for (let cell = 0; cell < cellCount; cell += 1) {
    const shape = kept[cell] ?? 0
    centroids[cell * 2] = shapes.centroids[shape * 2] ?? 0
    centroids[cell * 2 + 1] = shapes.centroids[shape * 2 + 1] ?? 0
    areas[cell] = Math.abs(shapes.areas[shape] ?? 0)
    bounds.set(shapes.bounds.subarray(shape * 4, shape * 4 + 4), cell * 4)

    const id = shapes.ids[shape] ?? String(shape)
    let unique = id

    for (let copy = 2; used.has(unique); copy += 1) {
      unique = `${id}-${copy}`
    }

    if (unique !== id) renamed += 1
    used.add(unique)
    ids.push(unique)
    shapeIds[shape] = unique
  }

  const classColumns: SegmentationCellColumn[] = []

  if (shapes.classes !== undefined && options.classes !== undefined) {
    classColumns.push({
      name: SEGMENTATION_CLASS_COLUMN,
      categories: options.classes.map((shapeClass) => shapeClass.name),
      colors: options.classes.map((shapeClass) => shapeClass.color),
      codes: Int32Array.from(kept, (shape) => shapes.classes?.classOf[shape] ?? -1),
    })
  }

  for (const column of shapes.textColumns ?? []) {
    // A column named as the QuPath class column is kept apart from it.
    const name =
      column.name === SEGMENTATION_CLASS_COLUMN && classColumns.length > 0
        ? `${column.name} (table)`
        : column.name
    classColumns.push({
      name,
      categories: column.categories,
      codes: Int32Array.from(kept, (shape) => column.codes[shape] ?? -1),
    })
  }

  return {
    shapes,
    ids,
    shapeIndexes,
    centroids,
    areas,
    outlines: {
      count: cellCount,
      bounds,
      centroids,
      ring: (cell) => shapeRing(shapes, shapeIndexes[cell] ?? 0),
    },
    classColumns,
    outside: shapeCount - cellCount,
    renamed,
    shapeIds,
  }
}
