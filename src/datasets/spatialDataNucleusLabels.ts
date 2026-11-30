import { micrometers, type BBox, type DataPoint } from '../data/coords'
import type { PackedLabelIds } from './spatialDataLabelIds'
import type { SpatialDataLabelsReader } from './spatialDataLabels'
import { LABEL_OUTLINE_MAX_PIXELS } from './spatialDataLabelTrace'
import type { SpatialElement } from './spatialDataset'

// A labels element named like nucleus masks (spatialdata-io's Xenium
// `nucleus_labels`) drawn as nucleus outlines, traced from its raster like the
// cells' are. SpatialData has no standard link between a nucleus and its cell,
// and spatialdata-io's nucleus labels are not numbered like its cell labels
// (a Xenium cell with two nuclei shifts every later nucleus), so a nucleus is
// linked to the cell its pixels lie in: both rasters are read on the same
// pixel grid, and the cell label under a nucleus's pixels names its table
// cell. Labels on different grids cannot be compared pixel by pixel, so they
// are drawn without a cell link.

// Whether two labels elements have the same pixels: the same levels, sizes,
// chunking, and placement.
export function sameLabelGrid(
  left: SpatialDataLabelsReader,
  right: SpatialDataLabelsReader,
): boolean {
  const a = left.toTarget
  const b = right.toTarget

  return (
    left.levels.length === right.levels.length &&
    left.levels.every((level, index) => {
      const other = right.levels[index]

      return (
        other !== undefined &&
        level.width === other.width &&
        level.height === other.height &&
        level.chunkWidth === other.chunkWidth &&
        level.chunkHeight === other.chunkHeight &&
        level.scaleX === other.scaleX &&
        level.scaleY === other.scaleY
      )
    }) &&
    a.a === b.a &&
    a.b === b.b &&
    a.c === b.c &&
    a.d === b.d &&
    a.e === b.e &&
    a.f === b.f
  )
}

// The cell label under each nucleus label of a window of two rasters on the
// same grid: the one under most of the nucleus's pixels, 0 for a nucleus
// mostly over no cell.
export function tallyNucleusCells(
  nuclei: PackedLabelIds,
  cells: PackedLabelIds,
): ReadonlyMap<number, number> {
  // Pixels by nucleus slot and cell slot.
  const tallies = new Map<number, Map<number, number>>()
  const pixels = Math.min(nuclei.slots.length, cells.slots.length)
  let runNucleus = 0
  let runCell = 0
  let runLength = 0
  const flush = () => {
    if (runNucleus === 0 || runLength === 0) {
      return
    }

    let tally = tallies.get(runNucleus)

    if (tally === undefined) {
      tally = new Map()
      tallies.set(runNucleus, tally)
    }

    tally.set(runCell, (tally.get(runCell) ?? 0) + runLength)
  }

  // Neighbouring pixels mostly repeat the pair, so a run is counted at once.
  for (let index = 0; index < pixels; index += 1) {
    const nucleus = nuclei.slots[index] ?? 0
    const cell = cells.slots[index] ?? 0

    if (nucleus === runNucleus && cell === runCell) {
      runLength += 1
      continue
    }

    flush()
    runNucleus = nucleus
    runCell = cell
    runLength = 1
  }

  flush()
  const links = new Map<number, number>()

  for (const [nucleusSlot, tally] of tallies) {
    let bestSlot = 0
    let bestPixels = 0

    for (const [cellSlot, count] of tally) {
      if (count > bestPixels) {
        bestSlot = cellSlot
        bestPixels = count
      }
    }

    links.set(
      nuclei.labels[nucleusSlot - 1] ?? 0,
      bestSlot === 0 ? 0 : (cells.labels[bestSlot - 1] ?? 0),
    )
  }

  return links
}

// The table's cell labels on the nuclei's pixel grid, and the table cell each
// label is.
export interface NucleusLabelCells {
  readonly reader: SpatialDataLabelsReader
  readonly cellIds: ReadonlyMap<number, string>
}

export interface NucleusLabelsOptions {
  readonly name: string
  readonly reader: SpatialDataLabelsReader
  // µm per coordinate-system unit.
  readonly micrometersPerUnit: number
  // Without cells, nuclei are drawn with no cell link.
  readonly cells?: NucleusLabelCells | undefined
  readonly onProgress?: ((message: string) => void) | undefined
}

// Chunks whose nuclei's cells are remembered.
const MAX_CACHED_LINKS = 2_000

export class NucleusLabelsLayer {
  private cells: NucleusLabelCells | undefined
  // Whether a view with nuclei has shown they are in the table's cells.
  private checkedLinks = false
  private readonly links = new Map<string, Promise<ReadonlyMap<number, number>>>()
  // Elements by traced ring, so nuclei still in view keep their objects.
  private readonly elementsByRing = new WeakMap<Float64Array, SpatialElement>()

  constructor(private readonly options: NucleusLabelsOptions) {
    this.cells = options.cells
  }

  // The nuclei over `bbox` (µm). Linked nuclei name their cell
  // (`<cell>#nucleus-<label>`); a nucleus in no cell the table lists is left
  // out. Without links, every nucleus is drawn as `<element>#<label>`.
  async outlines(
    bbox: BBox,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly SpatialElement[]> {
    const { name, reader, micrometersPerUnit: scale } = this.options
    const bounds = {
      minX: bbox.minX / scale,
      maxX: bbox.maxX / scale,
      minY: bbox.minY / scale,
      maxY: bbox.maxY / scale,
    }
    const outlines = await reader.outlines(bounds, {
      maxPixels: LABEL_OUTLINE_MAX_PIXELS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const unlinked = () =>
      outlines.map((outline) => this.element(outline.ring, `${name}#${outline.label}`))

    if (outlines.length === 0 || this.cells === undefined) {
      return unlinked()
    }

    const { cells } = this
    const cellLabels = await this.cellLabels(bounds, cells, options.signal)
    const linked = outlines.flatMap((outline) => {
      const cellLabel = cellLabels.get(outline.label)
      const cellId = cellLabel === undefined ? undefined : cells.cellIds.get(cellLabel)

      return cellId === undefined ? [] : [{ outline, cellId }]
    })

    if (!this.checkedLinks) {
      this.checkedLinks = true
      this.options.onProgress?.(
        `SpatialData labels ${name}: ${linked.length.toLocaleString()} of ${outlines.length.toLocaleString()} nuclei in the first view lie in a cell the table lists`,
      )

      // Like nucleus shapes that match no row: draw them all.
      if (linked.length === 0) {
        this.cells = undefined
        this.options.onProgress?.(
          `SpatialData labels ${name}: no nucleus lies in a cell the table lists; drawing every nucleus without a cell link`,
        )
        return unlinked()
      }
    }

    return linked.map(({ outline, cellId }) =>
      this.element(outline.ring, `${cellId}#nucleus-${outline.label.toString()}`, cellId),
    )
  }

  // The cell label under each nucleus label of the chunks over `bounds`.
  private async cellLabels(
    bounds: { minX: number; maxX: number; minY: number; maxY: number },
    cells: NucleusLabelCells,
    signal: AbortSignal | undefined,
  ): Promise<ReadonlyMap<number, number>> {
    const { reader } = this.options
    const level = reader.levelForBounds(bounds, LABEL_OUTLINE_MAX_PIXELS)
    const perChunk = await Promise.all(
      reader
        .chunksForBounds(level, bounds)
        .map(({ col, row }) => this.chunkLinks(level, col, row, cells, signal)),
    )
    const merged = new Map<number, number>()

    // A nucleus cut by a chunk edge is under the same cell on both sides.
    for (const links of perChunk) {
      for (const [nucleus, cell] of links) {
        if (!merged.has(nucleus)) {
          merged.set(nucleus, cell)
        }
      }
    }

    return merged
  }

  private chunkLinks(
    level: number,
    col: number,
    row: number,
    cells: NucleusLabelCells,
    signal: AbortSignal | undefined,
  ): Promise<ReadonlyMap<number, number>> {
    const key = `${level.toString()}/${col.toString()}/${row.toString()}`
    const known = this.links.get(key)

    if (known !== undefined) {
      this.links.delete(key)
      this.links.set(key, known)
      return known
    }

    const read = { ...(signal === undefined ? {} : { signal }) }
    const promise = Promise.all([
      this.options.reader.ids(level, col, row, read),
      cells.reader.ids(level, col, row, read),
    ]).then(
      ([nuclei, cellIds]) => tallyNucleusCells(nuclei, cellIds),
      (error: unknown) => {
        this.links.delete(key)
        throw error
      },
    )
    this.links.set(key, promise)

    for (const oldest of this.links.keys()) {
      if (this.links.size <= MAX_CACHED_LINKS) {
        break
      }

      this.links.delete(oldest)
    }

    return promise
  }

  private element(ring: Float64Array, id: string, cellId?: string): SpatialElement {
    const cached = this.elementsByRing.get(ring)

    if (cached !== undefined) {
      return cached
    }

    const scale = this.options.micrometersPerUnit
    const points: DataPoint[] = []

    for (let index = 0; index < ring.length; index += 2) {
      points.push({
        x: micrometers((ring[index] ?? 0) * scale),
        y: micrometers((ring[index + 1] ?? 0) * scale),
      })
    }

    const element: SpatialElement = {
      id,
      geometry: { kind: 'polygon', rings: [points] },
      metadata: {
        segmentation: { kind: 'nucleus', ...(cellId === undefined ? {} : { cellId }) },
      },
    }
    this.elementsByRing.set(ring, element)
    return element
  }
}
