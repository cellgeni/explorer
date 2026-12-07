import { micrometers, type BBox, type DataPoint } from '../data/coords'
import { noteExpectedFile } from '../data/hostResponses'
import { imagePlaneKey, type ImagePyramidPlane } from '../data/imagePyramid'
import { annotationPaletteColor } from '../rendering/annotationPalette'
import { MAX_BOUNDARY_VIEWPORT_CELL_LIMIT } from '../rendering/boundaryViewport'
import { LABEL_OUTLINE_MAX_PIXELS } from './spatialDataLabelTrace'
import type { LabelLevelGeometry, LabelOutlineReader } from './spatialDataLabels'
import { shapeRing, type SpatialDataShapes } from './spatialDataShapes'
import type { Affine2D } from './spatialDataTransforms'
import type { ElementBatch, SpatialElement } from './spatialDataset'
import {
  isLabelSegmentationFormat,
  segmentationDisplayName,
  type SegmentationSource,
} from './segmentationSource'
import type { VectorSegmentationShapes } from './vectorSegmentation'
import type { VectorSegmentationReader } from './vectorSegmentationWorker'

// A segmentation imported onto an image-only source: its outlines, read for
// the view as the viewer's cell boundaries are. It has no table, so it is
// outlines only: each shape's ID is its label value or the file's ID.

// The image the segmentation was drawn on, which places it.
export interface SegmentationPlacement {
  readonly micrometersPerPixel: number
  // The pixel height, when it differs from the width (OME-Zarr can declare
  // non-square pixels).
  readonly yMicrometersPerPixel?: number
  // Full-resolution size in pixels.
  readonly imageWidth: number
  readonly imageHeight: number
  // Z planes, for a z-stack: a Zarr mask's z planes are stretched over them.
  readonly imageZPlanes?: number
}

export interface ImportedSegmentation {
  readonly source: SegmentationSource
  // The file name.
  readonly name: string
  // Polygons in the file; unknown for a label mask, whose labels are only
  // seen as they are traced.
  readonly shapeCount?: number
  // The mask's full-resolution size, for a label mask.
  readonly maskSize?: { readonly width: number; readonly height: number }
  // Something about the placement worth checking, such as outlines reaching
  // beyond the image.
  readonly warning?: string
  // The classes of a GeoJSON's outlines (QuPath's `classification`), each in
  // the file's colour or, without one, a palette colour; outlines of a class
  // are drawn in its colour and named by it on hover.
  readonly classes?: readonly SegmentationClass[]
  // The polygons read, for a polygon file: the cells of the image's cells
  // view (plan 34).
  readonly polygons?: VectorSegmentationShapes
  // A label mask's median cell area in µm², from the whole labels of a few
  // windows traced for it (an outline cuts each corner, so a little under
  // the pixels'); null when they hold none (plan 34-D12).
  typicalCellArea?(signal?: AbortSignal): Promise<number | null>
  // About how many outlines meet `bbox`: exact for polygons; for a mask,
  // from the density of the labels traced so far, or 1 before any are.
  estimateCount(bbox: BBox): number
  // The outlines meeting `bbox`, or none and `overLimit` when there are more
  // than can be drawn, or the mask cannot be traced finely enough there. A
  // mask, whose count is only known once traced, also stops at `cellLimit`.
  outlines(bbox: BBox, options?: ImportedSegmentationReadOptions): Promise<ElementBatch>
}

export interface SegmentationClass {
  readonly name: string
  readonly color: string
  // Its outlines in the file.
  readonly count: number
}

export interface ImportedSegmentationReadOptions {
  readonly signal?: AbortSignal
  readonly cellLimit?: number
  // The image's plane, for a Zarr mask with z or t axes (plan 28-D9).
  readonly plane?: ImagePyramidPlane
}

// The parts of a label outline reader a mask segmentation uses, whatever
// reads its chunks.
type LabelOutlines = Pick<
  LabelOutlineReader<LabelLevelGeometry>,
  | 'levels'
  | 'levelForBounds'
  | 'windowPixels'
  | 'outlines'
  | 'followsPlanes'
  | 'planeNotice'
>

// A mask is traced only from pyramid levels at most this much coarser than
// its full resolution; coarser, cells are a few pixels and not worth
// outlining.
export const MAX_LABEL_TRACE_DOWNSAMPLE = 4

export interface OpenImportedSegmentationOptions {
  readonly signal?: AbortSignal
  // Polygons read so far, while a polygon file is read.
  readonly onProgress?: (shapeCount: number) => void
  readonly readVector?: VectorSegmentationReader
}

export async function openImportedSegmentation(
  source: SegmentationSource,
  placement: SegmentationPlacement,
  options: OpenImportedSegmentationOptions = {},
): Promise<ImportedSegmentation> {
  // The user or a manifest named the file, so it should be there.
  if (source.file === undefined && source.folder === undefined) {
    noteExpectedFile(source.url)
  }

  if (isLabelSegmentationFormat(source.format)) {
    return openLabelSegmentation(source, placement, options)
  }

  if (source.folder !== undefined) {
    throw new Error('Only an OME-Zarr label image is opened as a folder.')
  }

  const readVector =
    options.readVector ??
    (await import('./vectorSegmentationWorker')).readVectorSegmentationInWorker
  const shapes = await readVector({
    file:
      source.file === undefined
        ? { kind: 'url', url: source.url }
        : { kind: 'file', file: source.file },
    format: source.format as 'geojson' | 'wkt' | 'parquet',
    micrometersPerUnit:
      source.coordinates === 'micrometers' ? 1 : placement.micrometersPerPixel,
    ...(source.coordinates === 'micrometers' ||
    placement.yMicrometersPerPixel === undefined
      ? {}
      : { yMicrometersPerUnit: placement.yMicrometersPerPixel }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
  })

  return new VectorSegmentation(source, shapes, placement)
}

async function openLabelSegmentation(
  source: SegmentationSource,
  placement: SegmentationPlacement,
  options: OpenImportedSegmentationOptions,
): Promise<ImportedSegmentation> {
  const signalOptions = options.signal === undefined ? {} : { signal: options.signal }
  let reader: LabelOutlines

  if (source.format === 'label-tiff') {
    if (source.folder !== undefined) {
      throw new Error('A label TIFF is opened as a file, not a folder.')
    }

    const { openTiffLabelLoader, tiffLabelOutlineReader } = await import('./tiffLabels')
    const loader = await openTiffLabelLoader(tiffLabelUrl(source), {
      ...signalOptions,
      ...(source.file === undefined
        ? {}
        : { bytes: new Uint8Array(await source.file.arrayBuffer()) }),
    })
    reader = tiffLabelOutlineReader(
      loader,
      maskToMicrometers(placement, loader.imageWidth, loader.imageHeight),
    )
  } else {
    const { SpatialDataLabelsReader } = await import('./spatialDataLabels')
    let opened: InstanceType<typeof SpatialDataLabelsReader>

    if (source.format === 'label-npy') {
      if (source.folder !== undefined) {
        throw new Error('A NumPy mask is opened as a file, not a folder.')
      }

      const { openNpyLabels } = await import('./npyLabels')
      opened = await openNpyLabels(
        source.file === undefined
          ? { url: source.url }
          : { url: source.url, file: source.file },
        signalOptions,
      )
    } else {
      if (source.file !== undefined) {
        throw new Error(
          'A Zarr label image is opened from its URL or as a folder, not as a file.',
        )
      }

      const { openOmeZarrLabels } = await import('./spatialDataLabels')
      const { localFolderStore } = await import('../zarr/localFolderStore')
      opened = await openOmeZarrLabels(source.url, {
        ...signalOptions,
        ...(source.folder === undefined
          ? {}
          : { store: localFolderStore(source.folder) }),
      })
    }

    const base = opened.levels[0]

    if (base === undefined) {
      throw new Error('The label image has no readable levels.')
    }

    reader = new SpatialDataLabelsReader(
      opened.levels,
      maskToMicrometers(placement, base.width, base.height),
      placement.imageZPlanes === undefined
        ? {}
        : { imageZPlanes: placement.imageZPlanes },
    )
  }

  return new LabelSegmentation(source, reader, placement)
}

let pickedFileCount = 0

// The TIFF reader keys files and their strip bands by URL, so a picked file
// gets one of its own, even when another picked file had the same name.
export function tiffLabelUrl(source: SegmentationSource): string {
  if (source.file === undefined) {
    return source.url
  }

  pickedFileCount += 1
  return `picked-file://${pickedFileCount.toString()}/${encodeURIComponent(source.url)}`
}

function placementPixelHeight(placement: SegmentationPlacement): number {
  return placement.yMicrometersPerPixel ?? placement.micrometersPerPixel
}

// Mask pixels -> µm: the mask covers the image, so a mask on the image's own
// pixel grid lines up pixel for pixel and a downsampled one is stretched.
function maskToMicrometers(
  placement: SegmentationPlacement,
  maskWidth: number,
  maskHeight: number,
): Affine2D {
  return {
    a: (placement.micrometersPerPixel * placement.imageWidth) / maskWidth,
    b: 0,
    c: 0,
    d: 0,
    e: (placementPixelHeight(placement) * placement.imageHeight) / maskHeight,
    f: 0,
  }
}

class VectorSegmentation implements ImportedSegmentation {
  readonly source: SegmentationSource
  readonly name: string
  readonly shapeCount: number
  readonly warning?: string
  readonly classes?: readonly SegmentationClass[]
  readonly polygons: VectorSegmentationShapes
  // The last request's elements by shape, reused while they stay in view.
  private elements = new Map<number, SpatialElement>()

  constructor(
    source: SegmentationSource,
    shapes: VectorSegmentationShapes,
    placement: SegmentationPlacement,
  ) {
    this.source = source
    this.name = segmentationDisplayName(source)
    this.polygons = shapes
    this.shapeCount = shapes.ids.length
    const warning = vectorPlacementWarning(shapes, placement, source)

    if (warning !== undefined) {
      this.warning = warning
    }

    if (shapes.classes !== undefined) {
      this.classes = segmentationClasses(shapes.classes)
    }
  }

  estimateCount(bbox: BBox): number {
    const { bounds } = this.polygons
    let count = 0

    for (let offset = 0; offset < bounds.length; offset += 4) {
      if (boundsMeet(bounds, offset, bbox)) {
        count += 1
      }
    }

    return count
  }

  async outlines(bbox: BBox): Promise<ElementBatch> {
    const { bounds } = this.polygons
    const selected: number[] = []
    let count = 0

    for (let shape = 0, offset = 0; offset < bounds.length; shape += 1, offset += 4) {
      if (!boundsMeet(bounds, offset, bbox)) {
        continue
      }

      count += 1

      if (count <= MAX_BOUNDARY_VIEWPORT_CELL_LIMIT) {
        selected.push(shape)
      }
    }

    if (count > MAX_BOUNDARY_VIEWPORT_CELL_LIMIT) {
      return { elements: [], overLimit: { count } }
    }

    const elements = new Map<number, SpatialElement>()

    for (const shape of selected) {
      elements.set(shape, this.elements.get(shape) ?? this.element(shape))
    }

    this.elements = elements
    return { elements: Array.from(elements.values()) }
  }

  private element(shape: number): SpatialElement {
    const ring = shapeRing(this.polygons, shape)
    const points: DataPoint[] = []

    for (let offset = 0; offset < ring.length; offset += 2) {
      points.push({
        x: micrometers(ring[offset] ?? 0),
        y: micrometers(ring[offset + 1] ?? 0),
      })
    }

    const shapeClass = this.classes?.[this.polygons.classes?.classOf[shape] ?? -1]

    return {
      id: this.polygons.ids[shape] ?? shape.toString(),
      geometry: { kind: 'polygon', rings: [points] },
      ...(shapeClass === undefined
        ? {}
        : {
            metadata: {
              segmentation: {
                kind: 'cell' as const,
                annotation: { label: shapeClass.name, color: shapeClass.color },
              },
            },
          }),
    }
  }
}

// Each class with its colour, else the palette's for its place, and its
// outline count.
function segmentationClasses(
  classes: NonNullable<VectorSegmentationShapes['classes']>,
): readonly SegmentationClass[] {
  const counts = new Array<number>(classes.names.length).fill(0)

  for (const index of classes.classOf) {
    if (index >= 0) counts[index] = (counts[index] ?? 0) + 1
  }

  return classes.names.map((name, index) => ({
    name,
    color: classes.colors[index] ?? annotationPaletteColor(index),
    count: counts[index] ?? 0,
  }))
}

class LabelSegmentation implements ImportedSegmentation {
  readonly source: SegmentationSource
  readonly name: string
  readonly maskSize: { readonly width: number; readonly height: number }
  readonly warning?: string
  private readonly reader: LabelOutlines
  private readonly extent: BBox
  // Labels per µm² in the last area traced; null before any.
  private density: number | null = null
  private readonly elementsByRing = new WeakMap<Float64Array, SpatialElement>()

  constructor(
    source: SegmentationSource,
    reader: LabelOutlines,
    placement: SegmentationPlacement,
  ) {
    this.source = source
    this.name = segmentationDisplayName(source)
    this.reader = reader
    const base = reader.levels[0]
    this.maskSize = { width: base?.width ?? 0, height: base?.height ?? 0 }
    this.extent = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(placement.imageWidth * placement.micrometersPerPixel),
      maxY: micrometers(placement.imageHeight * placementPixelHeight(placement)),
    }
    const warning = maskPlacementWarning(this.maskSize, placement)

    if (warning !== undefined) {
      this.warning = warning
    }
  }

  async typicalCellArea(signal?: AbortSignal): Promise<number | null> {
    const base = this.reader.levels[0]
    if (base === undefined || base.width === 0) return null
    const side =
      (CELL_AREA_WINDOW_PIXELS * (this.extent.maxX - this.extent.minX)) / base.width
    const areas: number[] = []

    for (const [fx, fy] of CELL_AREA_WINDOW_CENTRES) {
      const x = this.extent.minX + fx * (this.extent.maxX - this.extent.minX)
      const y = this.extent.minY + fy * (this.extent.maxY - this.extent.minY)
      const window = {
        minX: micrometers(x - side / 2),
        minY: micrometers(y - side / 2),
        maxX: micrometers(x + side / 2),
        maxY: micrometers(y + side / 2),
      }
      const outlines = await this.reader.outlines(window, {
        maxPixels: LABEL_OUTLINE_MAX_PIXELS,
        ...(signal === undefined ? {} : { signal }),
      })

      // Labels cut by the window's edge are not whole.
      for (const { ring } of outlines) {
        let inside = true
        for (let offset = 0; offset < ring.length && inside; offset += 2) {
          const px = ring[offset] ?? 0
          const py = ring[offset + 1] ?? 0
          inside =
            px > window.minX && px < window.maxX && py > window.minY && py < window.maxY
        }
        if (inside) areas.push(ringArea(ring))
      }

      if (areas.length >= CELL_AREA_MIN_LABELS) break
    }

    if (areas.length === 0) return null
    areas.sort((left, right) => left - right)
    return areas[Math.floor(areas.length / 2)] ?? null
  }

  estimateCount(bbox: BBox): number {
    return this.density === null
      ? 1
      : Math.max(1, Math.round(this.density * overlapArea(bbox, this.extent)))
  }

  async outlines(
    bbox: BBox,
    options: ImportedSegmentationReadOptions = {},
  ): Promise<ElementBatch> {
    const level = this.reader.levelForBounds(bbox, LABEL_OUTLINE_MAX_PIXELS)
    const plane = options.plane ?? {}
    const notice = this.reader.followsPlanes ? this.reader.planeNotice(plane) : undefined
    const planeFields = {
      ...(this.reader.followsPlanes ? { plane: imagePlaneKey(plane) } : {}),
      ...(notice === undefined ? {} : { planeNotice: notice }),
    }

    if (
      this.reader.windowPixels(level, bbox) > LABEL_OUTLINE_MAX_PIXELS ||
      (this.reader.levels[level]?.scaleX ?? 1) > MAX_LABEL_TRACE_DOWNSAMPLE
    ) {
      return { elements: [], overLimit: {} }
    }

    const outlines = await this.reader.outlines(bbox, {
      maxPixels: LABEL_OUTLINE_MAX_PIXELS,
      plane,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const area = overlapArea(bbox, this.extent)

    if (area > 0) {
      this.density = outlines.length / area
    }

    if (
      outlines.length >
      Math.min(options.cellLimit ?? Infinity, MAX_BOUNDARY_VIEWPORT_CELL_LIMIT)
    ) {
      return { elements: [], overLimit: { count: outlines.length } }
    }

    return {
      ...planeFields,
      elements: outlines.map((outline) => {
        const cached = this.elementsByRing.get(outline.ring)

        if (cached !== undefined) {
          return cached
        }

        const points: DataPoint[] = []

        for (let offset = 0; offset < outline.ring.length; offset += 2) {
          points.push({
            x: micrometers(outline.ring[offset] ?? 0),
            y: micrometers(outline.ring[offset + 1] ?? 0),
          })
        }

        const element: SpatialElement = {
          id: outline.label.toString(),
          geometry: { kind: 'polygon', rings: [points] },
        }
        this.elementsByRing.set(outline.ring, element)
        return element
      }),
    }
  }
}

// Windows traced for a mask's typical cell, in mask level-0 pixels a side,
// and the whole labels that are enough.
const CELL_AREA_WINDOW_PIXELS = 512
const CELL_AREA_MIN_LABELS = 10

// The centre first, then the middles of the quarters.
const CELL_AREA_WINDOW_CENTRES = [
  [0.5, 0.5],
  [0.25, 0.25],
  [0.75, 0.75],
  [0.25, 0.75],
  [0.75, 0.25],
] as const

// The area inside a ring, x and y interleaved.
export function ringArea(ring: ArrayLike<number>): number {
  let twice = 0
  const count = ring.length >> 1

  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count
    twice +=
      (ring[index * 2] ?? 0) * (ring[next * 2 + 1] ?? 0) -
      (ring[next * 2] ?? 0) * (ring[index * 2 + 1] ?? 0)
  }

  return Math.abs(twice) / 2
}

function boundsMeet(bounds: Float64Array, offset: number, bbox: BBox): boolean {
  return (
    (bounds[offset] ?? 0) <= bbox.maxX &&
    (bounds[offset + 1] ?? 0) <= bbox.maxY &&
    (bounds[offset + 2] ?? 0) >= bbox.minX &&
    (bounds[offset + 3] ?? 0) >= bbox.minY
  )
}

function overlapArea(left: BBox, right: BBox): number {
  const width = Math.min(left.maxX, right.maxX) - Math.max(left.minX, right.minX)
  const height = Math.min(left.maxY, right.maxY) - Math.max(left.minY, right.minY)
  return width > 0 && height > 0 ? width * height : 0
}

// Outlines far outside the image, or squeezed into its corner, usually mean
// the wrong coordinate units.
function vectorPlacementWarning(
  shapes: SpatialDataShapes,
  placement: SegmentationPlacement,
  source: SegmentationSource,
): string | undefined {
  const { bounds } = shapes
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (let offset = 0; offset < bounds.length; offset += 4) {
    maxX = Math.max(maxX, bounds[offset + 2] ?? 0)
    maxY = Math.max(maxY, bounds[offset + 3] ?? 0)
  }

  const width = placement.imageWidth * placement.micrometersPerPixel
  const height = placement.imageHeight * placementPixelHeight(placement)
  const other = source.coordinates === 'pixels' ? 'Micrometres' : 'Pixels'

  if (maxX > width * 1.05 || maxY > height * 1.05) {
    return `The outlines reach beyond the image. If they look too large, their coordinates may be in other units: choose ${other}.`
  }

  if (source.coordinates === 'pixels' && maxX < width / 2 && maxY < height / 2) {
    return 'The outlines cover only the top-left part of the image. If they look shrunk, their coordinates may be micrometres: choose Micrometres.'
  }

  return undefined
}

function maskPlacementWarning(
  maskSize: { readonly width: number; readonly height: number },
  placement: SegmentationPlacement,
): string | undefined {
  const maskAspect = maskSize.width / maskSize.height
  const imageAspect = placement.imageWidth / placement.imageHeight

  return Math.abs(maskAspect / imageAspect - 1) > 0.01
    ? `The mask is ${maskSize.width.toLocaleString()} × ${maskSize.height.toLocaleString()} pixels, not the image's shape (${placement.imageWidth.toLocaleString()} × ${placement.imageHeight.toLocaleString()}); it is stretched to cover the image.`
    : undefined
}
