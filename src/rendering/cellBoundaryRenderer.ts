import type {
  Color,
  GetPickingInfoParams,
  LayersList,
  PickingInfo,
  Position,
} from '@deck.gl/core'
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers'
import type { DataPoint } from '../data/coords'
import type { SpatialElement } from '../datasets/spatialDataset'
import { annotationPaletteColor, normalizeAnnotationColor } from './annotationPalette'
import {
  boundaryFillColor,
  boundaryLineColor,
  CELL_BOUNDARY_CASING_COLOR,
  CELL_BOUNDARY_CASING_WIDTH_PIXELS,
  CELL_BOUNDARY_HIT_AREA_OPACITY,
  CELL_BOUNDARY_LINE_WIDTH_PIXELS,
  colorWithFillOpacity,
  colorWithOpacity,
  DEFAULT_CELL_BOUNDARY_FILL_COLOR,
  DEFAULT_CELL_BOUNDARY_LINE_COLOR,
} from './deckLayerColors'
import type {
  BoundaryElementsToLayerDataOptions,
  CellBoundaryDatum,
  CellBoundaryFillGeometryData,
  CellBoundaryFillLayerData,
  CellBoundaryLayerGeometry,
  CellBoundaryLayerStyle,
  CellBoundaryPathGeometryData,
  CellBoundaryPathLayerData,
  OverviewCellDatum,
} from './deckLayerTypes'
import { DEFAULT_LAYER_OPACITY, normalizeLayerOpacity } from './layerOpacity'
import {
  outlineStartIndices,
  ringTriangleIndices,
  simplifiedOutlineRings,
  type OutlineGroups,
  type OutlineRings,
  type OutlineRingsWithTriangles,
} from './outlineDetail'

const EMPTY_CELL_BOUNDARY_PATH_GEOMETRY: CellBoundaryPathGeometryData = {
  length: 0,
  startIndices: new Uint32Array(1),
  attributes: {
    getPath: { value: new Float32Array(0), size: 3 },
  },
}
const EMPTY_CELL_BOUNDARY_FILL_GEOMETRY: CellBoundaryFillGeometryData = {
  length: 0,
  startIndices: new Uint32Array(1),
  attributes: {
    getPolygon: { value: new Float32Array(0), size: 3 },
  },
}
export const EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY: CellBoundaryLayerGeometry = {
  pathLayerData: EMPTY_CELL_BOUNDARY_PATH_GEOMETRY,
  fillLayerData: EMPTY_CELL_BOUNDARY_FILL_GEOMETRY,
  boundaries: [],
  boundaryCellIds: new Set<string>(),
}
export const EMPTY_CELL_BOUNDARY_LAYER_STYLE: CellBoundaryLayerStyle = {
  fillColorByCellId: new Map<string, Color>(),
  lineColorByCellId: new Map<string, Color>(),
}

interface CellBoundaryLayerDataCache {
  fillData?: CellBoundaryFillLayerData
  fillOpacity?: number
  fillStyle?: CellBoundaryLayerStyle
  fillIndices?: CellBoundaryFillIndices
  hitAreaData?: CellBoundaryFillLayerData
  pathData?: CellBoundaryPathLayerData
  pathOpacity?: number
  pathStyle?: CellBoundaryLayerStyle
}

interface CellBoundaryLayerOptions {
  readonly geometry: CellBoundaryLayerGeometry
  readonly style: CellBoundaryLayerStyle
  readonly fillEnabled: boolean
  readonly cellFillOpacity: number
  readonly cellBoundaryOpacity: number
  readonly pickable: boolean
  // False draws neither lines nor fills, leaving the outlines to be picked.
  readonly drawn?: boolean
  // A dark line under the outlines (CELL_BOUNDARY_CASING_COLOR).
  readonly casing?: boolean
}

// The layer a hovered or picked outline is found on.
export const CELL_BOUNDARY_HIT_AREA_LAYER_ID = 'cell-boundary-hit-areas'
export const CELL_BOUNDARY_CASING_LAYER_ID = 'cell-boundary-casing'
export const CELL_BOUNDARY_FILL_LAYER_ID = 'cell-boundary-fills'

const cellBoundaryLayerDataCache = new WeakMap<
  CellBoundaryLayerGeometry,
  CellBoundaryLayerDataCache
>()

export function createCellBoundaryLayers(options: CellBoundaryLayerOptions): LayersList {
  const layers: LayersList = []

  if (options.geometry.pathLayerData.length === 0) {
    return layers
  }

  const drawn = options.drawn !== false

  if (drawn && options.fillEnabled) {
    const boundaryFillData = cellBoundaryFillLayerDataWithColors(
      options.geometry,
      options.style,
      options.cellFillOpacity,
    )

    if (boundaryFillData.length > 0) {
      layers.push(
        new SolidPolygonLayer<unknown>({
          id: CELL_BOUNDARY_FILL_LAYER_ID,
          data: boundaryFillData,
          dataComparator: hasSameCellBoundaryLayerGeometry,
          pickable: false,
          filled: true,
          extruded: false,
          // The rings are closed and their triangles given (fillIndices).
          _normalize: false,
          opacity: 1,
          getPolygon: () => [],
          getFillColor: DEFAULT_CELL_BOUNDARY_FILL_COLOR,
          updateTriggers: {
            getFillColor: [options.cellFillOpacity, options.style],
          },
        }),
      )
    }
  }

  const boundaryPathData = drawn
    ? cellBoundaryPathLayerDataWithColors(
        options.geometry,
        options.style,
        options.cellBoundaryOpacity,
      )
    : EMPTY_CELL_BOUNDARY_PATH_GEOMETRY

  if (boundaryPathData.length > 0 && options.casing === true) {
    layers.push(
      new PathLayer<unknown>({
        id: CELL_BOUNDARY_CASING_LAYER_ID,
        // The outlines' own geometry, uploaded once with them; one colour.
        data: options.geometry.pathLayerData,
        dataComparator: hasSameCellBoundaryLayerGeometry,
        pickable: false,
        _pathType: 'open',
        opacity: 1,
        widthUnits: 'pixels',
        widthMinPixels: CELL_BOUNDARY_CASING_WIDTH_PIXELS,
        getPath: () => [],
        getColor: colorWithOpacity(
          CELL_BOUNDARY_CASING_COLOR,
          options.cellBoundaryOpacity,
        ),
        getWidth: CELL_BOUNDARY_CASING_WIDTH_PIXELS,
        // Under the outlines, never in front of them.
        parameters: { depthWriteEnabled: false },
        updateTriggers: {
          getColor: [options.cellBoundaryOpacity],
        },
      }),
    )
  }

  if (boundaryPathData.length > 0) {
    layers.push(
      new PathLayer<unknown>({
        id: 'cell-boundary-paths',
        data: boundaryPathData,
        dataComparator: hasSameCellBoundaryLayerGeometry,
        pickable: false,
        // deck.gl draws binary paths open even with 'loop', so the geometry
        // repeats each ring's first vertex to draw the closing edge.
        _pathType: 'open',
        opacity: 1,
        widthUnits: 'pixels',
        widthMinPixels: CELL_BOUNDARY_LINE_WIDTH_PIXELS,
        getPath: () => [],
        getColor: DEFAULT_CELL_BOUNDARY_LINE_COLOR,
        getWidth: CELL_BOUNDARY_LINE_WIDTH_PIXELS,
        updateTriggers: {
          getColor: [options.cellBoundaryOpacity, options.style],
        },
      }),
    )
  }

  if (options.pickable) {
    layers.push(
      new CellBoundaryHitAreaLayer({
        id: CELL_BOUNDARY_HIT_AREA_LAYER_ID,
        data: cellBoundaryHitAreaLayerData(options.geometry),
        dataComparator: hasSameCellBoundaryLayerGeometry,
        cells: options.geometry.boundaries,
        pickable: true,
        filled: true,
        extruded: false,
        _normalize: false,
        opacity: CELL_BOUNDARY_HIT_AREA_OPACITY,
        getPolygon: () => [],
        getFillColor: [0, 0, 0, 1],
      }),
    )
  }

  return layers
}

// The outlines a pointer can hover or click, drawn from the fills' rings and
// triangles. The data is packed, so a pick is matched to its outline by index.
class CellBoundaryHitAreaLayer extends SolidPolygonLayer<
  unknown,
  { readonly cells: readonly CellBoundaryDatum[] }
> {
  static override layerName = 'CellBoundaryHitAreaLayer'
  // deck.gl merges these with the SolidPolygonLayer defaults.
  static override defaultProps = {
    cells: { type: 'object', value: [], compare: false },
  } as unknown as typeof SolidPolygonLayer.defaultProps

  override getPickingInfo(params: GetPickingInfoParams): PickingInfo {
    const info = super.getPickingInfo(params)

    if (info.index >= 0) {
      info.object = this.props.cells[info.index]
    }

    return info
  }
}

export const NUCLEUS_BOUNDARY_LAYER_ID = 'nucleus-segmentation-polygons'
export const NUCLEUS_BOUNDARY_PATH_LAYER_ID = 'nucleus-segmentation-paths'

// Nuclei can be hovered and picked; a click selects the nucleus's cell.
// Outlines are as wide as cell outlines; their colour tells them apart. They
// are drawn from packed rings, as cells' are, so they can be simplified the
// same way: the fills pick, by index, and the outlines draw over them.
export function createNucleusBoundaryLayers(
  geometry: CellBoundaryLayerGeometry,
  opacity: number | undefined,
): LayersList {
  return createOwnColourOutlineLayers(geometry, opacity, {
    polygons: NUCLEUS_BOUNDARY_LAYER_ID,
    paths: NUCLEUS_BOUNDARY_PATH_LAYER_ID,
  })
}

export const SEGMENTATION_PREVIEW_LAYER_ID = 'segmentation-preview-polygons'
export const SEGMENTATION_PREVIEW_PATH_LAYER_ID = 'segmentation-preview-paths'

// A segmentation preview's outlines (plan 45, D12), beside an imported
// segmentation's: hovered by their fills, drawn in their own colour.
export function createSegmentationPreviewLayers(
  geometry: CellBoundaryLayerGeometry,
  opacity: number | undefined,
): LayersList {
  return createOwnColourOutlineLayers(geometry, opacity, {
    polygons: SEGMENTATION_PREVIEW_LAYER_ID,
    paths: SEGMENTATION_PREVIEW_PATH_LAYER_ID,
  })
}

// Outlines each in their own colours at the layer's opacity: fills that pick
// by index, and paths drawn over them.
function createOwnColourOutlineLayers(
  geometry: CellBoundaryLayerGeometry,
  opacity: number | undefined,
  ids: { readonly polygons: string; readonly paths: string },
): LayersList {
  if (geometry.pathLayerData.length === 0) {
    return []
  }

  const layerOpacity = normalizeLayerOpacity(opacity ?? DEFAULT_LAYER_OPACITY)
  const data = nucleusBoundaryLayerData(geometry, layerOpacity)

  return [
    new CellBoundaryHitAreaLayer({
      id: ids.polygons,
      data: data.fill,
      dataComparator: hasSameCellBoundaryLayerGeometry,
      cells: geometry.boundaries,
      pickable: true,
      filled: true,
      extruded: false,
      _normalize: false,
      opacity: 1,
      getPolygon: () => [],
      getFillColor: DEFAULT_CELL_BOUNDARY_FILL_COLOR,
      updateTriggers: {
        getFillColor: [layerOpacity],
      },
    }),
    new PathLayer<unknown>({
      id: ids.paths,
      data: data.path,
      dataComparator: hasSameCellBoundaryLayerGeometry,
      pickable: false,
      _pathType: 'open',
      opacity: 1,
      widthUnits: 'pixels',
      widthMinPixels: CELL_BOUNDARY_LINE_WIDTH_PIXELS,
      getPath: () => [],
      getColor: DEFAULT_CELL_BOUNDARY_LINE_COLOR,
      getWidth: CELL_BOUNDARY_LINE_WIDTH_PIXELS,
      updateTriggers: {
        getColor: [layerOpacity],
      },
    }),
  ]
}

const nucleusBoundaryLayerDataCache = new WeakMap<
  CellBoundaryLayerGeometry,
  {
    readonly opacity: number
    readonly fill: CellBoundaryFillLayerData
    readonly path: CellBoundaryPathLayerData
  }
>()

// Each outline (a nucleus, or a preview's cell) in its own colours at the
// layer's opacity.
function nucleusBoundaryLayerData(
  geometry: CellBoundaryLayerGeometry,
  opacity: number,
): {
  readonly fill: CellBoundaryFillLayerData
  readonly path: CellBoundaryPathLayerData
} {
  const cached = nucleusBoundaryLayerDataCache.get(geometry)

  if (cached?.opacity === opacity) {
    return cached
  }

  const fillColors = cellBoundaryColorBuffer(
    geometry,
    (boundary) => boundary.fillColor,
    EMPTY_CELL_BOUNDARY_LAYER_STYLE.fillColorByCellId,
    opacity,
  )
  const lineColors = cellBoundaryColorBuffer(
    geometry,
    (boundary) => boundary.lineColor,
    EMPTY_CELL_BOUNDARY_LAYER_STYLE.lineColorByCellId,
    opacity,
  )
  const data = {
    opacity,
    fill: {
      length: geometry.fillLayerData.length,
      startIndices: geometry.fillLayerData.startIndices,
      geometryKey: geometry.fillLayerData,
      attributes: {
        ...geometry.fillLayerData.attributes,
        indices: cellBoundaryFillIndices(geometry),
        getFillColor: { value: fillColors, size: 4 },
      },
    },
    path: {
      length: geometry.pathLayerData.length,
      startIndices: geometry.pathLayerData.startIndices,
      geometryKey: geometry.pathLayerData,
      attributes: {
        ...geometry.pathLayerData.attributes,
        getColor: { value: lineColors, size: 4 },
      },
    },
  }

  nucleusBoundaryLayerDataCache.set(geometry, data)
  return data
}

// The paths, fills and hit areas share one set of rings, built when the
// outlines change; colours and the fill being on or off rebuild none of it
// (optimization pass, O4).
export function createCellBoundaryLayerGeometry(
  boundaries: readonly CellBoundaryDatum[],
): CellBoundaryLayerGeometry {
  if (boundaries.length === 0) {
    return EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY
  }

  const rings = closedBoundaryRings(boundaries)

  if (rings.boundaries.length === 0) {
    return EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY
  }

  const positions = { value: rings.positions, size: 3 }

  return {
    pathLayerData: {
      length: rings.startIndices.length - 1,
      startIndices: rings.startIndices,
      attributes: { getPath: positions },
    },
    fillLayerData: {
      length: rings.boundaries.length,
      startIndices: outlineStartIndices(rings),
      attributes: { getPolygon: positions },
    },
    boundaries: rings.boundaries,
    boundaryCellIds: new Set(rings.boundaries.map((boundary) => boundary.id)),
    ...(rings.groups === undefined ? {} : { groups: rings.groups }),
  }
}

// The vertices a set of outlines draws.
export function cellBoundaryVertexCount(geometry: CellBoundaryLayerGeometry): number {
  const { startIndices } = geometry.pathLayerData
  return startIndices[startIndices.length - 1] ?? 0
}

// The same outlines drawn from other rings, one per outline in the same
// order: simplified ones (outlineDetail.ts). They keep the outlines' IDs, so
// their colours, styles and picks are those of the outlines; the triangles
// come with the rings.
export function cellBoundaryLayerGeometryWithRings(
  geometry: CellBoundaryLayerGeometry,
  rings: OutlineRingsWithTriangles,
): CellBoundaryLayerGeometry {
  if (rings.startIndices.length !== geometry.pathLayerData.startIndices.length) {
    throw new Error('Simplified outlines do not match the outlines drawn.')
  }

  const positions = { value: rings.positions, size: 3 }
  const simplified: CellBoundaryLayerGeometry = {
    pathLayerData: {
      length: geometry.pathLayerData.length,
      startIndices: rings.startIndices,
      attributes: { getPath: positions },
    },
    fillLayerData: {
      length: geometry.fillLayerData.length,
      // The rings keep their groups: simplifying changes no ring's place.
      startIndices: outlineStartIndices({
        positions: rings.positions,
        startIndices: rings.startIndices,
        ...(geometry.groups === undefined ? {} : { groups: geometry.groups }),
      }),
      attributes: { getPolygon: positions },
    },
    boundaries: geometry.boundaries,
    boundaryCellIds: geometry.boundaryCellIds,
    ...(geometry.groups === undefined ? {} : { groups: geometry.groups }),
  }

  cellBoundaryLayerDataCacheForGeometry(simplified).fillIndices = {
    value: rings.indices,
    size: 1,
  }
  return simplified
}

// The outlines simplified on this thread, for a screenshot or where there is
// no worker.
export function simplifyCellBoundaryLayerGeometry(
  geometry: CellBoundaryLayerGeometry,
  tolerance: number,
): CellBoundaryLayerGeometry {
  if (geometry.pathLayerData.length === 0) {
    return geometry
  }

  return cellBoundaryLayerGeometryWithRings(
    geometry,
    simplifiedOutlineRings(cellBoundaryRings(geometry), tolerance),
  )
}

// The closed rings an outline set draws.
export function cellBoundaryRings(geometry: CellBoundaryLayerGeometry): OutlineRings {
  return {
    positions: geometry.pathLayerData.attributes.getPath.value as Float32Array,
    startIndices: geometry.pathLayerData.startIndices,
    ...(geometry.groups === undefined ? {} : { groups: geometry.groups }),
  }
}

export interface CellBoundaryStyleSource {
  // The colour of an outlined cell's point (its observation colour, then gene
  // expression), which fills the outline. Left out, outlines keep their own.
  readonly cellColor?: (cellId: string) => Color | undefined
  // Gene expression by element ID: an outline with a matching ID takes its
  // colour, fill on or off.
  readonly expressionByElementId?: ReadonlyMap<string, OverviewCellDatum>
  // Before both: a colour that wins over them, or 'hidden' for an outline
  // not drawn (the Python console's layers, plan 29-D7).
  readonly cellOverride?: (cellId: string) => Color | 'hidden' | undefined
}

const HIDDEN_BOUNDARY_COLOR: Color = [0, 0, 0, 0]

// Colours by outline, read by ID for the outlines drawn, so they cost the
// same however many cells express a gene or which part of the slide is in
// view.
export function createCellBoundaryLayerStyle(
  geometry: Pick<CellBoundaryLayerGeometry, 'boundaryCellIds'>,
  source: CellBoundaryStyleSource,
): CellBoundaryLayerStyle {
  const { cellColor, expressionByElementId, cellOverride } = source

  if (
    geometry.boundaryCellIds.size === 0 ||
    (cellColor === undefined &&
      cellOverride === undefined &&
      (expressionByElementId?.size ?? 0) === 0)
  ) {
    return EMPTY_CELL_BOUNDARY_LAYER_STYLE
  }

  const fillColorByCellId = new Map<string, Color>()
  const lineColorByCellId = new Map<string, Color>()

  for (const cellId of geometry.boundaryCellIds) {
    const override = cellOverride?.(cellId)

    if (override === 'hidden') {
      fillColorByCellId.set(cellId, HIDDEN_BOUNDARY_COLOR)
      lineColorByCellId.set(cellId, HIDDEN_BOUNDARY_COLOR)
      continue
    }

    if (override !== undefined) {
      fillColorByCellId.set(cellId, boundaryFillColor(override))
      lineColorByCellId.set(cellId, boundaryLineColor(override))
      continue
    }

    const expressionElement = expressionByElementId?.get(cellId)

    if (expressionElement !== undefined) {
      fillColorByCellId.set(cellId, expressionElement.fillColor)
      lineColorByCellId.set(cellId, boundaryLineColor(expressionElement.fillColor))
      continue
    }

    const color = cellColor?.(cellId)

    if (color !== undefined) {
      fillColorByCellId.set(cellId, boundaryFillColor(color))
      lineColorByCellId.set(cellId, boundaryLineColor(color))
    }
  }

  if (fillColorByCellId.size === 0) {
    return EMPTY_CELL_BOUNDARY_LAYER_STYLE
  }

  return { fillColorByCellId, lineColorByCellId }
}

export function boundaryElementsToLayerData(
  elements: readonly SpatialElement[],
  options: BoundaryElementsToLayerDataOptions = {},
): readonly CellBoundaryDatum[] {
  const cells: CellBoundaryDatum[] = []
  const defaultFillColor = options.fillColor ?? DEFAULT_CELL_BOUNDARY_FILL_COLOR
  const defaultLineColor = options.lineColor ?? DEFAULT_CELL_BOUNDARY_LINE_COLOR

  for (const element of elements) {
    if (element.geometry.kind !== 'polygon') {
      continue
    }

    const ring = element.geometry.rings[0]

    if (ring === undefined || ring.length < 3) {
      continue
    }

    const polygon = ring.map(deckPosition)

    const style = boundaryStyleFromElementMetadata(
      element,
      defaultFillColor,
      defaultLineColor,
    )

    const cellId = element.metadata?.segmentation?.cellId

    cells.push({
      id: element.id,
      ...(cellId === undefined ? {} : { cellId }),
      polygon,
      ...(element.geometry.parts === undefined
        ? {}
        : { parts: partsToDeckPositions(element.geometry.parts, ring, polygon) }),
      fillColor: style.fillColor,
      lineColor: style.lineColor,
      ...(style.annotationLabel === undefined
        ? {}
        : { annotationLabel: style.annotationLabel }),
    })
  }

  return cells
}

function deckPosition(point: DataPoint): Position {
  return [point.x, -point.y, 0]
}

// An outline's parts in deck coordinates (y negated); the first ring is the
// `polygon` already made.
function partsToDeckPositions(
  parts: readonly (readonly (readonly DataPoint[])[])[],
  firstRing: readonly DataPoint[],
  firstPolygon: readonly Position[],
): readonly (readonly (readonly Position[])[])[] {
  return parts.map((part) =>
    part.map((ring) => (ring === firstRing ? firstPolygon : ring.map(deckPosition))),
  )
}

export function styleCellBoundariesByCells(
  boundaries: readonly CellBoundaryDatum[],
  cells: readonly OverviewCellDatum[],
): readonly CellBoundaryDatum[] {
  if (boundaries.length === 0 || cells.length === 0) {
    return boundaries
  }

  const cellById = new Map<string, OverviewCellDatum>()

  for (const cell of cells) {
    cellById.set(cell.id, cell)
  }

  return boundaries.map((boundary) => {
    const cell = cellById.get(boundary.id)

    if (cell === undefined) {
      return boundary
    }

    return {
      ...boundary,
      fillColor: boundaryFillColor(cell.fillColor),
      lineColor: boundaryLineColor(cell.fillColor),
    }
  })
}

export function styleCellBoundariesByGeneExpression(
  boundaries: readonly CellBoundaryDatum[],
  expressionElements: readonly OverviewCellDatum[],
): readonly CellBoundaryDatum[] {
  if (boundaries.length === 0 || expressionElements.length === 0) {
    return boundaries
  }

  const expressionByElementId = new Map<string, OverviewCellDatum>()

  for (const cell of expressionElements) {
    expressionByElementId.set(cell.id, cell)
  }

  let hasExpressionMatch = false
  const styledBoundaries = boundaries.map((boundary) => {
    const styledBoundary = styleCellBoundaryByGeneExpression(
      boundary,
      expressionByElementId,
    )

    hasExpressionMatch ||= styledBoundary !== boundary
    return styledBoundary
  })

  return hasExpressionMatch ? styledBoundaries : boundaries
}

// One outline as styleCellBoundariesByGeneExpression styles it, for the
// outline a card shows rather than every outline drawn.
export function styleCellBoundaryByGeneExpression(
  boundary: CellBoundaryDatum,
  expressionByElementId: ReadonlyMap<string, OverviewCellDatum>,
): CellBoundaryDatum {
  const expressionElement = expressionByElementId.get(boundary.id)

  if (expressionElement === undefined) {
    return boundary
  }

  return {
    ...boundary,
    fillColor: expressionElement.fillColor,
    lineColor: boundaryLineColor(expressionElement.fillColor),
    ...(expressionElement.expressionCount === undefined
      ? {}
      : { expressionCount: expressionElement.expressionCount }),
    ...(expressionElement.expressionGenes === undefined
      ? {}
      : { expressionGenes: expressionElement.expressionGenes }),
  }
}

interface ClosedBoundaryRings {
  // One entry per ring, and one past the last vertex.
  readonly startIndices: Uint32Array
  readonly positions: Float32Array
  // The outlines packed: those with a ring of three or more vertices.
  readonly boundaries: readonly CellBoundaryDatum[]
  // Left out when every outline is one ring, as nearly every cell is.
  readonly groups?: OutlineGroups
}

// A ring drawn, and whether it is a hole in the part before it.
interface DrawnRing {
  readonly points: readonly Position[]
  readonly hole: boolean
}

// Packs boundaries with 3+ vertices into one position buffer, a ring after
// another; an outline with holes or several parts contributes a ring for each
// and the packed rings say which outline each belongs to. A ring that does not
// end on its first vertex (Atera cells, imported segmentations) gets it
// repeated, so fills and outlines both draw the closing edge.
function closedBoundaryRings(
  boundaries: readonly CellBoundaryDatum[],
): ClosedBoundaryRings {
  let outlineCount = 0
  let ringCount = 0
  let vertexCount = 0
  let grouped = false

  for (const boundary of boundaries) {
    if (boundary.parts === undefined) {
      if (boundary.polygon.length < 3) {
        continue
      }

      outlineCount += 1
      ringCount += 1
      vertexCount += closedRingLength(boundary.polygon)
      continue
    }

    const rings = drawnRings(boundary.parts)

    if (rings.length === 0) {
      continue
    }

    outlineCount += 1
    ringCount += rings.length
    grouped ||= rings.length !== 1

    for (const ring of rings) {
      vertexCount += closedRingLength(ring.points)
    }
  }

  const startIndices = new Uint32Array(ringCount + 1)
  const positions = new Float32Array(vertexCount * 3)
  const ringStarts = grouped ? new Uint32Array(outlineCount + 1) : null
  const holes = grouped ? new Uint8Array(ringCount) : null
  // The input itself when every boundary makes a ring, as is usual.
  const ringBoundaries: CellBoundaryDatum[] | null =
    outlineCount === boundaries.length ? null : []

  let ringIndex = 0
  let outlineIndex = 0
  let vertexIndex = 0
  let positionIndex = 0

  for (const boundary of boundaries) {
    // The rings of an outline with parts; an outline of one ring is its own.
    const rings = boundary.parts === undefined ? null : drawnRings(boundary.parts)
    const outlineRingCount =
      rings === null ? (boundary.polygon.length >= 3 ? 1 : 0) : rings.length

    if (outlineRingCount === 0) {
      continue
    }

    if (ringStarts !== null) {
      ringStarts[outlineIndex] = ringIndex
    }

    ringBoundaries?.push(boundary)

    for (let ring = 0; ring < outlineRingCount; ring += 1) {
      const points = rings === null ? boundary.polygon : rings[ring]!.points

      startIndices[ringIndex] = vertexIndex

      if (holes !== null && rings?.[ring]?.hole === true) {
        holes[ringIndex] = 1
      }

      for (const point of points) {
        positions[positionIndex] = point[0] ?? 0
        positions[positionIndex + 1] = point[1] ?? 0
        positions[positionIndex + 2] = point[2] ?? 0
        positionIndex += 3
        vertexIndex += 1
      }

      if (!isClosedBoundaryPolygon(points)) {
        const firstPoint = points[0]!
        positions[positionIndex] = firstPoint[0] ?? 0
        positions[positionIndex + 1] = firstPoint[1] ?? 0
        positions[positionIndex + 2] = firstPoint[2] ?? 0
        positionIndex += 3
        vertexIndex += 1
      }

      ringIndex += 1
    }

    outlineIndex += 1
  }

  startIndices[ringIndex] = vertexIndex

  if (ringStarts !== null) {
    ringStarts[outlineIndex] = ringIndex
  }

  return {
    startIndices,
    positions,
    boundaries: ringBoundaries ?? boundaries,
    ...(ringStarts === null || holes === null ? {} : { groups: { ringStarts, holes } }),
  }
}

// The rings an outline with parts draws: each part's outer ring and holes of
// three or more vertices. A part without such an outer ring is left out with
// its holes.
function drawnRings(parts: readonly (readonly (readonly Position[])[])[]): DrawnRing[] {
  const drawn: DrawnRing[] = []

  for (const part of parts) {
    const [outer, ...holes] = part

    if (outer === undefined || outer.length < 3) {
      continue
    }

    drawn.push({ points: outer, hole: false })

    for (const hole of holes) {
      if (hole.length >= 3) {
        drawn.push({ points: hole, hole: true })
      }
    }
  }

  return drawn
}

function closedRingLength(points: readonly Position[]): number {
  return isClosedBoundaryPolygon(points) ? points.length : points.length + 1
}

function cellBoundaryFillLayerDataWithColors(
  geometry: CellBoundaryLayerGeometry,
  style: CellBoundaryLayerStyle,
  cellFillOpacity: number,
): CellBoundaryFillLayerData {
  const cache = cellBoundaryLayerDataCacheForGeometry(geometry)

  if (
    cache.fillData !== undefined &&
    cache.fillStyle === style &&
    cache.fillOpacity === cellFillOpacity
  ) {
    return cache.fillData
  }

  const colors = cellBoundaryColorBuffer(
    geometry,
    (boundary) => boundary.fillColor,
    style.fillColorByCellId,
    cellFillOpacity,
    { finalAlpha: true },
  )
  const data = {
    length: geometry.fillLayerData.length,
    startIndices: geometry.fillLayerData.startIndices,
    geometryKey: geometry.fillLayerData,
    attributes: {
      ...geometry.fillLayerData.attributes,
      indices: cellBoundaryFillIndices(geometry),
      getFillColor: { value: colors, size: 4 },
    },
  }

  cache.fillData = data
  cache.fillStyle = style
  cache.fillOpacity = cellFillOpacity

  return data
}

function cellBoundaryPathLayerDataWithColors(
  geometry: CellBoundaryLayerGeometry,
  style: CellBoundaryLayerStyle,
  cellBoundaryOpacity: number,
): CellBoundaryPathLayerData {
  const cache = cellBoundaryLayerDataCacheForGeometry(geometry)

  if (
    cache.pathData !== undefined &&
    cache.pathStyle === style &&
    cache.pathOpacity === cellBoundaryOpacity
  ) {
    return cache.pathData
  }

  const colors = cellBoundaryColorBuffer(
    geometry,
    (boundary) => boundary.lineColor,
    style.lineColorByCellId,
    cellBoundaryOpacity,
  )
  const data = {
    length: geometry.pathLayerData.length,
    startIndices: geometry.pathLayerData.startIndices,
    geometryKey: geometry.pathLayerData,
    attributes: {
      ...geometry.pathLayerData.attributes,
      getColor: { value: colors, size: 4 },
    },
  }

  cache.pathData = data
  cache.pathStyle = style
  cache.pathOpacity = cellBoundaryOpacity

  return data
}

function cellBoundaryHitAreaLayerData(
  geometry: CellBoundaryLayerGeometry,
): CellBoundaryFillLayerData {
  const cache = cellBoundaryLayerDataCacheForGeometry(geometry)

  if (cache.hitAreaData === undefined) {
    cache.hitAreaData = {
      length: geometry.fillLayerData.length,
      startIndices: geometry.fillLayerData.startIndices,
      geometryKey: geometry.fillLayerData,
      attributes: {
        ...geometry.fillLayerData.attributes,
        indices: cellBoundaryFillIndices(geometry),
      },
    }
  }

  return cache.hitAreaData
}

// deck.gl takes `attributes.indices` as the triangles of binary polygons
// drawn with `_normalize: false`; one descriptor per array, so it is uploaded
// once.
interface CellBoundaryFillIndices {
  readonly value: Uint32Array
  readonly size: 1
}

// The fills' triangles, cut once per set of outlines and shared by the fill
// and hit area layers, which would otherwise each cut their own whenever they
// are created (deck.gl's own earcut call, on the same closed rings).
function cellBoundaryFillIndices(
  geometry: CellBoundaryLayerGeometry,
): CellBoundaryFillIndices {
  const cache = cellBoundaryLayerDataCacheForGeometry(geometry)

  cache.fillIndices ??= {
    value: ringTriangleIndices(cellBoundaryRings(geometry)),
    size: 1,
  }

  return cache.fillIndices
}

function cellBoundaryLayerDataCacheForGeometry(
  geometry: CellBoundaryLayerGeometry,
): CellBoundaryLayerDataCache {
  let cache = cellBoundaryLayerDataCache.get(geometry)

  if (cache === undefined) {
    cache = {}
    cellBoundaryLayerDataCache.set(geometry, cache)
  }

  return cache
}

function cellBoundaryColorBuffer(
  geometry: CellBoundaryLayerGeometry,
  baseColorOf: (boundary: CellBoundaryDatum) => Color,
  styleColorByCellId: ReadonlyMap<string, Color>,
  opacity: number,
  options: { readonly finalAlpha?: boolean } = {},
): Uint8Array {
  // By outline: all the rings of one have its colour.
  const { startIndices } = geometry.fillLayerData
  const vertexCount = startIndices[startIndices.length - 1] ?? 0
  const colors = new Uint8Array(vertexCount * 4)

  for (let cellIndex = 0; cellIndex < geometry.boundaries.length; cellIndex += 1) {
    const startIndex = startIndices[cellIndex] ?? 0
    const endIndex = startIndices[cellIndex + 1] ?? startIndex
    const boundary = geometry.boundaries[cellIndex]!
    const styleColor = styleColorByCellId.get(boundary.id) ?? baseColorOf(boundary)
    // A hidden outline stays transparent; a faded fill would keep a share.
    const color =
      styleColor === HIDDEN_BOUNDARY_COLOR
        ? HIDDEN_BOUNDARY_COLOR
        : options.finalAlpha === true
          ? colorWithFillOpacity(styleColor, opacity)
          : colorWithOpacity(styleColor, opacity)

    for (let vertexIndex = startIndex; vertexIndex < endIndex; vertexIndex += 1) {
      const colorIndex = vertexIndex * 4
      colors[colorIndex] = color[0] ?? 0
      colors[colorIndex + 1] = color[1] ?? 0
      colors[colorIndex + 2] = color[2] ?? 0
      colors[colorIndex + 3] = color[3] ?? 255
    }
  }

  return colors
}

function hasSameCellBoundaryLayerGeometry(data: unknown, oldData?: unknown): boolean {
  return (
    cellBoundaryLayerGeometryKey(data) !== undefined &&
    cellBoundaryLayerGeometryKey(data) === cellBoundaryLayerGeometryKey(oldData)
  )
}

function cellBoundaryLayerGeometryKey(
  data: unknown,
): CellBoundaryPathGeometryData | CellBoundaryFillGeometryData | undefined {
  if (data === null || typeof data !== 'object') {
    return undefined
  }

  return (data as Partial<CellBoundaryPathLayerData | CellBoundaryFillLayerData>)
    .geometryKey
}

function isClosedBoundaryPolygon(polygon: readonly Position[]): boolean {
  const firstPoint = polygon[0]
  const lastPoint = polygon.at(-1)

  if (firstPoint === undefined || lastPoint === undefined) {
    return false
  }

  return (
    (firstPoint[0] ?? 0) === (lastPoint[0] ?? 0) &&
    (firstPoint[1] ?? 0) === (lastPoint[1] ?? 0) &&
    (firstPoint[2] ?? 0) === (lastPoint[2] ?? 0)
  )
}

const ANNOTATED_SEGMENTATION_FILL_ALPHA = 82
const ANNOTATED_SEGMENTATION_LINE_ALPHA = 210

function boundaryStyleFromElementMetadata(
  element: SpatialElement,
  defaultFillColor: Color,
  defaultLineColor: Color,
): {
  readonly fillColor: Color
  readonly lineColor: Color
  readonly annotationLabel?: string
} {
  const annotation = element.metadata?.segmentation?.annotation

  if (annotation === undefined) {
    return { fillColor: defaultFillColor, lineColor: defaultLineColor }
  }

  const annotationLabel = annotation.label
  const paletteColor =
    annotation.color ??
    (annotationLabel === undefined ? undefined : labelHashColor(annotationLabel))
  const fillColor = hexToBoundaryColor(
    annotation.fillColor ?? paletteColor,
    ANNOTATED_SEGMENTATION_FILL_ALPHA,
  )
  const lineColor = hexToBoundaryColor(
    annotation.lineColor ?? paletteColor,
    ANNOTATED_SEGMENTATION_LINE_ALPHA,
  )

  return {
    fillColor: fillColor ?? defaultFillColor,
    lineColor: lineColor ?? defaultLineColor,
    ...(annotationLabel === undefined ? {} : { annotationLabel }),
  }
}

// A label's palette colour from a hash of the label (FNV-1a), the same in
// every view whatever other labels it shows (EXP-048). Readers that know a
// file's labels, such as Visium HD segmentations, give each its own colour.
function labelHashColor(label: string): string {
  let hash = 0x811c9dc5

  for (let index = 0; index < label.length; index += 1) {
    hash = Math.imul(hash ^ label.charCodeAt(index), 0x01000193)
  }

  return annotationPaletteColor(hash >>> 0)
}

function hexToBoundaryColor(hexColor: string | undefined, alpha: number): Color | null {
  if (hexColor === undefined) {
    return null
  }

  const normalized = normalizeAnnotationColor(hexColor)

  if (normalized === null) {
    return null
  }

  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
    alpha,
  ]
}
