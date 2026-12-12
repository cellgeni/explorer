import { micrometers, type BBox, type DataPoint } from '../../data/coords'
import type { RoiSelection, RoiSelectionInput } from '../../data/roiSelection'
import type { CellId } from '../../data/cellid'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import { bboxFromCircle } from '../../components/viewerNavigation'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import { applyAffine, type Affine2D } from '../../datasets/spatialDataTransforms'
import type { DatasetCell } from '../../datasets/spatialDataset'
import type { Platform } from '../../datasets/spatialDataset'
import type { SpatialDataUnits } from '../../datasets/spatialDataUnits'
import { MICROMETERS } from '../../data/units'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import type {
  CellRowLoader,
  CellTranscriptDistributionLoader,
  RoiCellsLoader,
  RoiGeneStatsLoader,
  SpatialDatasetLoader,
} from '../app-shell/appDependencies'
import {
  isAnnDataPlatform,
  loadPlatformCellTranscriptDistribution,
  platformAdapterForPlatform,
} from '../app-shell/platformAdapter'
import {
  loadPlatformRoiCells,
  loadPlatformRoiGeneStats,
} from '../app-shell/platformRoiLoaders'
import type { MagicLensCircleFilter } from '../roi/magicLensModel'
import { referenceSampleIndices } from '../roi/roiEnrichmentModel'
import {
  previewDatasetOptions,
  type CollectionPreviewLoaders,
} from './collectionPreviewData'
import type { PreviewCells } from './collectionPreviewData'
import { inverseAffine } from './sectionTransform'

// A panel's tools (plan 30): Box and Lasso selection, Measure and the Magic
// Lens, as the main view's, over the panel's section. A selection, the lens
// and a clicked cell are read from the section's own dataset, opened as its
// preview opens it, by the reads the main view makes of its own, and shown in
// a card inside the panel. A section a collection transform places is drawn
// in the open dataset's coordinates: what is drawn over it is taken back into
// the section's before it is read.

export type PanelTool = 'pan' | 'box' | 'lasso' | 'measure' | 'magic-lens'

export interface PanelToolOption {
  readonly value: PanelTool
  readonly label: string
  readonly title: string
}

export const PANEL_TOOLS: readonly PanelToolOption[] = [
  { value: 'pan', label: 'Pan', title: 'Drag to pan; click a cell for its card' },
  {
    value: 'box',
    label: 'Box selection',
    title: 'Drag a box to select the cells inside it',
  },
  {
    value: 'lasso',
    label: 'Lasso selection',
    title: 'Drag around the cells to select',
  },
  {
    value: 'measure',
    label: 'Measure',
    title: 'Click each end, or drag, to measure a distance',
  },
  {
    value: 'magic-lens',
    label: 'Magic Lens',
    title: 'Summarise the cells under the cursor',
  },
]

// Why a section's panel offers no Magic Lens: the main view offers it only
// where the section's platform does, once its dataset is open (every
// platform with cells but Visium HD, whose sections show no cells beside the
// main view). Its reason is the main view's.
export function panelLensUnavailable(
  url: string,
  platform: Platform | null,
): string | null {
  if (platform === null) return 'Reading the section…'

  const availability = platformAdapterForPlatform(platform).magicLensAvailability(
    { status: 'ready', url, cellCount: 0 },
    0,
  )
  return availability.loadEnabled
    ? null
    : (availability.unavailableReason ?? 'Unavailable for this section')
}

// What the panel's tools read: the section's cells, the genes of some of its
// cells, and one cell as the main view's cell card shows it.
export interface PanelToolLoaders {
  // The section's platform, once its dataset is open.
  readonly platform: (url: string, signal?: AbortSignal) => Promise<Platform>
  // The unit of the section's own lengths and areas, as the main view's
  // (plan 30): "units" for cells placed by a UMAP, t-SNE or PCA, or for a
  // SpatialData store whose units are unknown, else µm.
  readonly unitLabel: (url: string, signal?: AbortSignal) => Promise<string>
  readonly loadRoiCells: RoiCellsLoader
  readonly loadRoiGeneStats: RoiGeneStatsLoader
  readonly loadCell: (
    url: string,
    cell: PanelCellPick,
    signal?: AbortSignal,
  ) => Promise<OverviewCellDatum | null>
  // A cell's transcripts by depth, inside its outline, as the main view's
  // cell card reads them (its z-axis histogram), for a platform that has
  // them (Xenium, Atera; Atera's of the given genes).
  readonly loadCellTranscriptDistribution?: (
    url: string,
    cellId: CellId,
    genes: readonly string[],
    options: Parameters<CellTranscriptDistributionLoader>[2],
  ) => ReturnType<CellTranscriptDistributionLoader>
}

// A SpatialData store's micrometres per unit and where they come from.
interface SpatialDataUnitsReader {
  readonly units: (options?: {
    readonly signal?: AbortSignal
  }) => Promise<Pick<SpatialDataUnits, 'source'>>
}

// A cell clicked in a panel: its index among the section's cells, its ID, and
// where it lies in the section's own coordinates.
export interface PanelCellPick {
  readonly index: number
  readonly id: string
  readonly position: DataPoint
}

// The section's dataset is opened as its preview opens it (never downloading
// a file its preview would not), the open dataset's as the main view does.
// Genes are read from the matrix the main view colours by, as the panels'
// gene colours are.
export function panelToolLoaders(
  previewLoaders: CollectionPreviewLoaders,
  dependencies: {
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly loadRoiCells: RoiCellsLoader
    readonly loadRoiGeneStats: RoiGeneStatsLoader
    // A Xenium cell's whole row, for the columns a selection's read leaves
    // out.
    readonly loadCellRow: CellRowLoader
    readonly loadCellTranscriptDistribution?: CellTranscriptDistributionLoader
    readonly matrix?: string
    // The open dataset's URL.
    readonly openUrl: string | null
  },
): PanelToolLoaders {
  const options = new Map<string, Awaited<ReturnType<typeof previewDatasetOptions>>>()
  const getSpatialDataset: SpatialDatasetLoader = async (url, readOptions = {}) => {
    const { signal } = readOptions
    let opened = options.get(url)

    if (opened === undefined) {
      opened = await previewDatasetOptions(url, previewLoaders, signal, {
        open: url === dependencies.openUrl,
      })
      options.set(url, opened)
    }

    return dependencies.getSpatialDataset(url, {
      ...opened,
      ...(signal === undefined ? {} : { signal }),
    })
  }
  const platformOf = async (url: string, signal?: AbortSignal) =>
    (await (await getSpatialDataset(url, signal === undefined ? {} : { signal })).meta())
      .platform
  const unitLabelOf = async (url: string, signal?: AbortSignal) => {
    const readOptions = signal === undefined ? {} : { signal }
    const dataset = await getSpatialDataset(url, readOptions)
    const meta = await dataset.meta()
    if (meta.coordinateEmbedding !== undefined) return 'units'
    const { units } = dataset as Partial<SpatialDataUnitsReader>
    if (meta.platform !== 'spatialdata' || units === undefined) return MICROMETERS
    return (await units.call(dataset, readOptions)).source === 'unknown'
      ? 'units'
      : MICROMETERS
  }
  const adapterFor = async (url: string, signal?: AbortSignal) =>
    platformAdapterForPlatform(await platformOf(url, signal))
  const loadRoiCells: RoiCellsLoader = async (url, selection, readOptions) =>
    loadPlatformRoiCells(
      await adapterFor(url, readOptions?.signal),
      { getSpatialDataset, loadRoiCells: dependencies.loadRoiCells },
      url,
      selection,
      readOptions,
    )
  const loadRoiGeneStats: RoiGeneStatsLoader = async (url, cells, readOptions) =>
    loadPlatformRoiGeneStats(
      await adapterFor(url, readOptions?.signal),
      {
        getSpatialDataset,
        loadRoiGeneStats: dependencies.loadRoiGeneStats,
        matrix: dependencies.matrix ?? DEFAULT_EXPRESSION_MATRIX,
      },
      url,
      cells,
      readOptions,
    )

  const { loadCellTranscriptDistribution } = dependencies

  return {
    platform: platformOf,
    unitLabel: unitLabelOf,
    loadRoiCells,
    loadRoiGeneStats,
    ...(loadCellTranscriptDistribution === undefined
      ? {}
      : {
          loadCellTranscriptDistribution: async (url, cellId, genes, readOptions) =>
            loadPlatformCellTranscriptDistribution(
              await adapterFor(url, readOptions?.signal),
              { getSpatialDataset, loadCellTranscriptDistribution, selectedGenes: genes },
              url,
              cellId,
              readOptions,
            ),
        }),
    loadCell: async (url, cell, signal) => {
      const adapter = await adapterFor(url, signal)
      const near = bboxFromCircle(cell.position, 1)
      const readOptions = signal === undefined ? {} : { signal }

      // Xenium's whole row, as its overview has it.
      if (!isAnnDataPlatform(adapter)) {
        const row = await dependencies.loadCellRow(url, cell.id, near, readOptions)
        return row === null ? null : datasetCellDatum(row)
      }

      // An AnnData table's cells are its overview's, in the preview's order,
      // with their observations.
      const dataset = await getSpatialDataset(url, readOptions)
      const overview = (dataset as Partial<OverviewReader>).overview
      if (overview !== undefined) {
        const points = await overview.call(dataset, readOptions)
        const point = points[cell.index]
        if (point !== undefined && (point.cellId ?? '') === cell.id) {
          return overviewPointCellDatum(cell.id, point)
        }
      }

      // Otherwise the cell as the selection reads it, from where it lies.
      const read = (
        await loadRoiCells(url, near, { ...readOptions, limit: PICK_READ_LIMIT })
      ).find((candidate) => candidate.id === cell.id)

      return read === undefined ? null : datasetCellDatum(read)
    },
  }
}

interface OverviewReader {
  overview(options?: {
    readonly signal?: AbortSignal
  }): Promise<readonly CellOverviewPoint[]>
}

// Cells read around a clicked one, to find it among.
const PICK_READ_LIMIT = 64

function overviewPointCellDatum(id: string, point: CellOverviewPoint): OverviewCellDatum {
  return {
    ...cellDatum(id, point.position),
    transcriptCount: point.transcriptCount,
    ...(point.cellArea === undefined ? {} : { cellArea: point.cellArea }),
    ...(point.nucleusCount === undefined ? {} : { nucleusCount: point.nucleusCount }),
    ...(point.segmentationMethod === undefined
      ? {}
      : { segmentationMethod: point.segmentationMethod }),
    ...(point.metadata === undefined ? {} : { metadata: point.metadata }),
    ...(point.readMetadata === undefined ? {} : { readMetadata: point.readMetadata }),
  }
}

function datasetCellDatum(cell: DatasetCell): OverviewCellDatum {
  return {
    ...cellDatum(cell.id, cell.position),
    ...(cell.transcriptCount === undefined
      ? {}
      : { transcriptCount: cell.transcriptCount }),
    ...(cell.cellArea === undefined ? {} : { cellArea: cell.cellArea }),
    ...(cell.nucleusCount === undefined ? {} : { nucleusCount: cell.nucleusCount }),
    ...(cell.segmentationMethod === undefined
      ? {}
      : { segmentationMethod: cell.segmentationMethod }),
  }
}

// A card's cell is drawn by the panel, not by this datum: it has no size or
// colour of its own. Its position is y up, as the main view's cells are.
function cellDatum(id: string, position: DataPoint): OverviewCellDatum {
  return {
    id,
    position: [position.x, -position.y],
    radiusPixels: 0,
    fillColor: [0, 0, 0, 0],
  }
}

// Where a point the panel shows lies in the section: the placement undone.
export function sectionPoint(point: DataPoint, placement: Affine2D | null): DataPoint {
  if (placement === null) return point

  const inverse = inverseAffine(placement)
  return inverse === null ? point : placedPoint(point, inverse)
}

// Where a point of the section is drawn.
export function shownPoint(point: DataPoint, placement: Affine2D | null): DataPoint {
  return placement === null ? point : placedPoint(point, placement)
}

// A selection drawn in a panel, in the section's coordinates. A box stays a
// box where the placement only scales and moves; turned or sheared, its
// corners make a lasso.
export function sectionSelection(
  selection: RoiSelection,
  placement: Affine2D | null,
): RoiSelection {
  if (placement === null) return selection

  const inverse = inverseAffine(placement)
  return inverse === null ? selection : placedSelection(selection, inverse)
}

// A selection in the section's coordinates, as the panel draws it, such as
// one the link names (plan 30): sectionSelection undone.
export function shownSelection(
  selection: RoiSelection,
  placement: Affine2D | null,
): RoiSelection {
  return placement === null ? selection : placedSelection(selection, placement)
}

function placedSelection(selection: RoiSelection, affine: Affine2D): RoiSelection {
  if (selection.kind === 'box' && affine.b === 0 && affine.d === 0) {
    const first = placedPoint({ x: selection.bbox.minX, y: selection.bbox.minY }, affine)
    const second = placedPoint({ x: selection.bbox.maxX, y: selection.bbox.maxY }, affine)
    return { kind: 'box', bbox: pointsBbox([first, second]) }
  }

  const corners =
    selection.kind === 'lasso'
      ? selection.points
      : [
          { x: selection.bbox.minX, y: selection.bbox.minY },
          { x: selection.bbox.maxX, y: selection.bbox.minY },
          { x: selection.bbox.maxX, y: selection.bbox.maxY },
          { x: selection.bbox.minX, y: selection.bbox.maxY },
        ]
  const points = corners.map((point) => placedPoint(point, affine))

  return { kind: 'lasso', bbox: pointsBbox(points), points }
}

// What the lens reads in the section: the box around its circle and the
// circle the cells must lie in, as the main view's lens reads. A placement
// that turns or scales evenly keeps the circle a circle; one that shears or
// stretches makes it an ellipse, read as a lasso of LENS_SIDES sides.
export interface PanelLensQuery {
  readonly selection: RoiSelectionInput
  readonly filter: MagicLensCircleFilter | null
}

export const LENS_SIDES = 48

export function panelLensQuery(
  center: DataPoint,
  radiusMicrometers: number,
  placement: Affine2D | null,
): PanelLensQuery {
  const inverse = placement === null ? null : inverseAffine(placement)

  if (inverse === null) {
    return {
      selection: bboxFromCircle(center, radiusMicrometers),
      filter: { center, radiusMicrometers },
    }
  }

  const scale = evenScale(inverse)
  const sectionCenter = placedPoint(center, inverse)

  if (scale !== null) {
    const radius = radiusMicrometers * scale
    return {
      selection: bboxFromCircle(sectionCenter, radius),
      filter: { center: sectionCenter, radiusMicrometers: radius },
    }
  }

  const points = Array.from({ length: LENS_SIDES }, (_, side) => {
    const angle = (side / LENS_SIDES) * 2 * Math.PI
    return placedPoint(
      {
        x: micrometers(center.x + radiusMicrometers * Math.cos(angle)),
        y: micrometers(center.y + radiusMicrometers * Math.sin(angle)),
      },
      inverse,
    )
  })

  return {
    selection: { kind: 'lasso', bbox: pointsBbox(points), points },
    filter: null,
  }
}

// The reference sample for a selection's enriched genes, as the main view
// takes its own (referenceSampleIndices): cells spread through the section,
// in its coordinates. Cells without an ID are left out.
export function panelReferenceCells(cells: PreviewCells): readonly DatasetCell[] {
  return referenceSampleIndices(cells.cellIds.length).flatMap((index) => {
    const id = cells.cellIds[index]
    if (id === undefined || id === '') return []

    return [
      {
        id: id as CellId,
        position: {
          x: micrometers(cells.positions[index * 2] ?? 0),
          y: micrometers(cells.positions[index * 2 + 1] ?? 0),
        },
      },
    ]
  })
}

function placedPoint(point: DataPoint, affine: Affine2D): DataPoint {
  const placed = applyAffine(affine, point.x, point.y)
  return { x: micrometers(placed.x), y: micrometers(placed.y) }
}

function pointsBbox(points: readonly DataPoint[]): BBox {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)

  return {
    minX: micrometers(Math.min(...xs)),
    maxX: micrometers(Math.max(...xs)),
    minY: micrometers(Math.min(...ys)),
    maxY: micrometers(Math.max(...ys)),
  }
}

// The scale of an affine that turns, flips and scales evenly; null for one
// that shears or stretches.
function evenScale(affine: Affine2D): number | null {
  const { a, b, d, e } = affine
  const tolerance = 1e-9 * Math.max(Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e))
  const turns = Math.abs(a - e) <= tolerance && Math.abs(b + d) <= tolerance
  const flips = Math.abs(a + e) <= tolerance && Math.abs(b - d) <= tolerance

  return turns || flips ? Math.hypot(a, d) : null
}
