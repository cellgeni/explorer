import type { GetPickingInfoParams, PickingInfo } from '@deck.gl/core'
import {
  PathLayer,
  PolygonLayer,
  ScatterplotLayer,
  SolidPolygonLayer,
} from '@deck.gl/layers'
import { describe, expect, it, vi } from 'vitest'
import { intToCellId } from '../data/cellid'
import { micrometers } from '../data/coords'
import {
  bundledDeckVersion,
  boundaryElementsToLayerData,
  createCellBoundaryLayerGeometry,
  createCellBoundaryLayerStyle,
  createGeneExpressionElementStyleIndex,
  createOverviewLayers as createOverviewLayersWithCasing,
  expressingElementsByScore,
  geneExpressionElementsToLayerData,
  geneExpressionScoreSpread,
  overviewCellsToLayerData,
  spatialOverviewView,
  styleCellBoundariesByCells,
  styleCellBoundariesByGeneExpression,
  styleCellsByGeneExpression,
  styleGridCellByGeneExpression,
  styleGeneExpressionElementsByScale,
  unscoredGridCell,
  transcriptAggregateBinsToLayerData,
  transcriptPointsToLayerData,
} from './deckLayers'
import {
  geneExpressionRadiusMaxPixels,
  overviewCellRadiusMaxPixels,
} from './cellPointRenderer'
import {
  CELL_BOUNDARY_CASING_LAYER_ID,
  cellBoundaryLayerGeometryWithRings,
  simplifyCellBoundaryLayerGeometry,
} from './cellBoundaryRenderer'
import { geneExpressionColor } from './deckLayerColors'
import { geneExpressionScores, nonFiniteScoreCount } from './geneExpressionRenderer'
import type { CellBoundaryDatum, OverviewCellDatum } from './deckLayers'
import { GridBinLayer } from './gridBinLayer'
import { gridCellAt, gridCellColumnsFromBatch } from './gridCellColumns'
import {
  createGridCellStyler,
  gridCellRenderSelection,
  packGridCellCenters,
  packGridCellColors,
  packGridCells,
  type GridCellPacking,
  type GridCellStyler,
} from './gridCellRenderer'
import type {
  GridCellBatch,
  SpatialElement,
  SpatialGrid,
} from '../datasets/spatialDataset'

const fixtureCells: readonly OverviewCellDatum[] = [
  {
    id: 'cell-1',
    position: [10, -20],
    radiusPixels: 4,
    fillColor: [215, 63, 124, 220],
  },
]

interface BoundaryPathLayerData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly attributes: {
    readonly getPath: {
      readonly value: Float32Array
      readonly size: number
    }
    readonly getColor: {
      readonly value: Uint8Array
      readonly size: number
    }
  }
}

interface BoundaryFillLayerData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly attributes: {
    readonly getPolygon: {
      readonly value: Float32Array
      readonly size: number
    }
    readonly indices: {
      readonly value: Uint32Array
      readonly size: number
    }
    readonly getFillColor: {
      readonly value: Uint8Array
      readonly size: number
    }
  }
}

function getBoundaryPathData(layer: PathLayer): BoundaryPathLayerData {
  return layer.props.data as unknown as BoundaryPathLayerData
}

function getBoundaryFillData(layer: SolidPolygonLayer): BoundaryFillLayerData {
  return layer.props.data as unknown as BoundaryFillLayerData
}

// The main view's layers without the dark line under the outlines, which
// its own test covers, so the others can address layers by position.
function createOverviewLayers(
  ...args: Parameters<typeof createOverviewLayersWithCasing>
): ReturnType<typeof createOverviewLayersWithCasing> {
  return createOverviewLayersWithCasing(...args).filter(
    (layer) =>
      !(layer instanceof PathLayer && layer.id === CELL_BOUNDARY_CASING_LAYER_ID),
  )
}
describe('deck layer factory', () => {
  it('creates the scaffolded cell overview layer', () => {
    const layers = createOverviewLayers(fixtureCells, [], { cellBoundaryOpacity: 1 })

    expect(spatialOverviewView.id).toBe('spatial-overview')
    expect(bundledDeckVersion).toMatch(/^9\./)
    expect(layers).toHaveLength(1)

    const [layer] = layers

    expect(layer).toBeInstanceOf(ScatterplotLayer)

    if (!(layer instanceof ScatterplotLayer)) {
      throw new Error('Expected first overview layer to be a ScatterplotLayer.')
    }

    expect(layer.id).toBe('cells-overview-scatter')
    expect(layer.props.filled).toBe(false)
    expect(layer.props.stroked).toBe(true)
    expect(layer.props.lineWidthUnits).toBe('pixels')
    expect(layer.props.lineWidthMinPixels).toBe(1)
    expect(layer.props.radiusMinPixels).toBe(0.5)
    expect(layer.props.radiusMaxPixels).toBe(24)
    expect(layer.props.opacity).toBe(1)
    expect(layer.props.updateTriggers).toMatchObject({
      getFillColor: [0.5],
      getLineColor: [1],
    })

    const getFillColor = layer.props.getFillColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]
    const getLineColor = layer.props.getLineColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]

    expect(getFillColor(fixtureCells[0]!)).toEqual([215, 63, 124, 128])
    expect(getLineColor(fixtureCells[0]!)).toEqual([215, 63, 124, 220])
  })

  it('fills overview point proxies when outlines are disabled', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      cellBoundaryOpacity: 0,
    })
    const [layer] = layers

    expect(layer).toBeInstanceOf(ScatterplotLayer)

    if (!(layer instanceof ScatterplotLayer)) {
      throw new Error('Expected first overview layer to be a ScatterplotLayer.')
    }

    expect(layer.props.filled).toBe(true)
    expect(layer.props.stroked).toBe(false)
  })

  it('shrinks overview point caps at the fitted dataset zoom', () => {
    const fullViewLayers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 0,
    })
    const closeViewLayers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 10,
    })
    const fullViewLayer = fullViewLayers[0]
    const closeViewLayer = closeViewLayers[0]

    if (
      !(fullViewLayer instanceof ScatterplotLayer) ||
      !(closeViewLayer instanceof ScatterplotLayer)
    ) {
      throw new Error('Expected overview cell layers to be ScatterplotLayer instances.')
    }

    expect(fullViewLayer.props.radiusMaxPixels).toBe(10)
    expect(closeViewLayer.props.radiusMaxPixels).toBe(24)
  })

  it('reduces overview point caps by 30% at intermediate zoom', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 8,
    })
    const layer = layers[0]

    if (!(layer instanceof ScatterplotLayer)) {
      throw new Error('Expected overview cell layer to be a ScatterplotLayer.')
    }

    expect(layer.props.radiusMaxPixels).toBe(16.8)
  })

  it('keeps overview point caps compact through intermediate zooms', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 3,
      pointSizeFullViewScale: 0.5,
    })
    const layer = layers[0]

    if (!(layer instanceof ScatterplotLayer)) {
      throw new Error('Expected overview cell layer to be a ScatterplotLayer.')
    }

    expect(layer.props.radiusMaxPixels).toBe(7.3)
  })

  it('applies a full-view point-size scale without changing close zoom caps', () => {
    const fullViewLayers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 0,
      pointSizeFullViewScale: 0.5,
    })
    const closeViewLayers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 10,
      pointSizeFullViewScale: 0.5,
    })
    const fullViewLayer = fullViewLayers[0]
    const closeViewLayer = closeViewLayers[0]

    if (
      !(fullViewLayer instanceof ScatterplotLayer) ||
      !(closeViewLayer instanceof ScatterplotLayer)
    ) {
      throw new Error('Expected overview cell layers to be ScatterplotLayer instances.')
    }

    expect(fullViewLayer.props.radiusMaxPixels).toBe(5)
    expect(closeViewLayer.props.radiusMaxPixels).toBe(24)
  })

  it('shrinks the full-view point caps of a crowded dataset by the root of its count', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 0,
      pointSizeFullViewScale: 0.5,
      pointSizeCellCount: 1_000_000,
      geneExpressionOverlayElements: [
        { ...fixtureCells[0]!, id: 'expression-cell', expressionCount: 2 },
      ],
    })
    const cellLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'cells-overview-scatter',
    )
    const expressionLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter',
    )

    if (
      !(cellLayer instanceof ScatterplotLayer) ||
      !(expressionLayer instanceof ScatterplotLayer)
    ) {
      throw new Error('Expected cell and expression ScatterplotLayer instances.')
    }

    // 5 and 6 px by √(20,000 / 1,000,000); expression points keep their 1 px
    // smallest radius.
    expect(cellLayer.props.radiusMaxPixels).toBe(0.7)
    expect(expressionLayer.props.radiusMaxPixels).toBe(1)
  })

  it('grows crowded point caps twice per zoom level up to the usual caps', () => {
    expect(overviewCellRadiusMaxPixels(0, 0.5, 20_000)).toBe(5)
    expect(overviewCellRadiusMaxPixels(2, 0.5, 1_000_000)).toBe(2.8)
    expect(overviewCellRadiusMaxPixels(2, 0.5, 20_000)).toBe(5.7)
    expect(overviewCellRadiusMaxPixels(5, 0.5, 1_000_000)).toBe(
      overviewCellRadiusMaxPixels(5, 0.5),
    )
    expect(overviewCellRadiusMaxPixels(10, 0.5, 1_000_000)).toBe(24)
    expect(overviewCellRadiusMaxPixels(-2, 0.5, 1_000_000)).toBe(0.7)
    expect(overviewCellRadiusMaxPixels(0, 0.5, 1_000_000_000)).toBe(0.5)
    expect(geneExpressionRadiusMaxPixels(2, 0.5, 1_000_000)).toBe(3.4)
  })

  it('scales cell point radii and their pixel limits by the cell point scale', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      pointSizeZoomDelta: 0,
      cellPointScale: 3,
      geneExpressionOverlayElements: [
        { ...fixtureCells[0]!, id: 'expression-cell', expressionCount: 2 },
      ],
    })
    const cellLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'cells-overview-scatter',
    )
    const expressionLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter',
    )

    if (
      !(cellLayer instanceof ScatterplotLayer) ||
      !(expressionLayer instanceof ScatterplotLayer)
    ) {
      throw new Error('Expected cell and expression ScatterplotLayer instances.')
    }

    expect(cellLayer.props.radiusScale).toBe(3)
    expect(cellLayer.props.radiusMinPixels).toBe(1.5)
    expect(cellLayer.props.radiusMaxPixels).toBe(30)
    expect(expressionLayer.props.radiusScale).toBe(3)
    expect(expressionLayer.props.radiusMinPixels).toBe(3)
    expect(expressionLayer.props.radiusMaxPixels).toBe(36)
  })

  it('fills fallback overview cell proxies when boundary fill is enabled without boundary data', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      cellFillOpacity: 0.5,
      cellBoundaryFillEnabled: true,
    })
    const [layer] = layers

    if (!(layer instanceof ScatterplotLayer)) {
      throw new Error('Expected first overview layer to be a ScatterplotLayer.')
    }

    expect(layer.props.filled).toBe(true)

    const getFillColor = layer.props.getFillColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]

    expect(getFillColor(fixtureCells[0]!)).toEqual([215, 63, 124, 128])
  })

  it('renders cell fills as fully opaque when cell fill opacity is 100%', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      cellFillOpacity: 1,
      cellBoundaryFillEnabled: true,
    })
    const [layer] = layers

    if (!(layer instanceof ScatterplotLayer)) {
      throw new Error('Expected first overview layer to be a ScatterplotLayer.')
    }

    const getFillColor = layer.props.getFillColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]

    expect(getFillColor(fixtureCells[0]!)).toEqual([215, 63, 124, 255])
  })

  it('adds a binary path layer when boundary data is available', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, boundaries, {
      cellBoundaryOpacity: 1,
    })

    expect(layers).toHaveLength(2)
    expect(layers[0]).toBeInstanceOf(PathLayer)
    expect(layers[1]).toBeInstanceOf(ScatterplotLayer)

    const [boundaryLayer, pointLayer] = layers

    if (!(boundaryLayer instanceof PathLayer)) {
      throw new Error('Expected first overview layer to be a PathLayer.')
    }

    if (!(pointLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected second overview layer to be a ScatterplotLayer.')
    }

    expect(boundaryLayer.id).toBe('cell-boundary-paths')
    expect(boundaryLayer.props.pickable).toBe(false)
    expect(boundaryLayer.props._pathType).toBe('open')
    expect(boundaryLayer.props.widthUnits).toBe('pixels')
    expect(boundaryLayer.props.widthMinPixels).toBe(1.35)

    const boundaryData = getBoundaryPathData(boundaryLayer)

    // deck.gl leaves binary paths open, so the first vertex is repeated.
    expect(boundaryData.length).toBe(1)
    expect(Array.from(boundaryData.startIndices)).toEqual([0, 4])
    expect(boundaryData.attributes.getPath.size).toBe(3)
    expect(Array.from(boundaryData.attributes.getPath.value)).toEqual([
      0, 0, 0, 10, 0, 0, 10, -10, 0, 0, 0, 0,
    ])
    expect(boundaryData.attributes.getColor.size).toBe(4)
    expect(Array.from(boundaryData.attributes.getColor.value)).toEqual([
      246, 242, 232, 210, 246, 242, 232, 210, 246, 242, 232, 210, 246, 242, 232, 210,
    ])
    expect(pointLayer.props.data).toEqual([])
  })

  it('keeps boundary paths that already repeat their first vertex as they are', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
          [0, 0, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const [boundaryLayer] = createOverviewLayers(fixtureCells, boundaries, {
      cellBoundaryOpacity: 1,
    })

    if (!(boundaryLayer instanceof PathLayer)) {
      throw new Error('Expected first overview layer to be a PathLayer.')
    }

    const boundaryData = getBoundaryPathData(boundaryLayer)

    expect(Array.from(boundaryData.startIndices)).toEqual([0, 4])
    expect(Array.from(boundaryData.attributes.getPath.value)).toEqual([
      0, 0, 0, 10, 0, 0, 10, -10, 0, 0, 0, 0,
    ])
  })

  // Under each outline a dark line, so the light outline reads over a bright
  // image channel (a11y-ui review ISS-110); it fades with the outlines.
  it('draws a dark line under the outlines, from their own geometry', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const layers = createOverviewLayersWithCasing(fixtureCells, boundaries, {
      cellBoundaryOpacity: 0.5,
    })
    const ids = layers.map((layer) => (layer instanceof PathLayer ? layer.id : null))
    const casing = layers[ids.indexOf(CELL_BOUNDARY_CASING_LAYER_ID)]
    const outline = layers[ids.indexOf('cell-boundary-paths')]

    expect(ids.indexOf(CELL_BOUNDARY_CASING_LAYER_ID)).toBeLessThan(
      ids.indexOf('cell-boundary-paths'),
    )
    if (!(casing instanceof PathLayer) || !(outline instanceof PathLayer)) {
      throw new Error('Expected the casing and the outlines as PathLayers.')
    }
    expect(casing.props.getColor).toEqual([0, 0, 0, 90])
    expect(casing.props.widthMinPixels).toBeGreaterThan(
      Number(outline.props.widthMinPixels) + 1,
    )
    expect(getBoundaryPathData(casing).attributes.getPath).toBe(
      getBoundaryPathData(outline).attributes.getPath,
    )
  })

  it('adds pickable boundary hit polygons when boundary picking is enabled', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, boundaries, {
      cellBoundaryPickable: true,
    })

    expect(layers).toHaveLength(3)
    expect(layers[0]).toBeInstanceOf(PathLayer)
    expect(layers[1]).toBeInstanceOf(SolidPolygonLayer)
    expect(layers[2]).toBeInstanceOf(ScatterplotLayer)

    const [pathLayer, hitLayer] = layers

    if (!(pathLayer instanceof PathLayer) || !(hitLayer instanceof SolidPolygonLayer)) {
      throw new Error('Expected outline paths, then hit areas.')
    }

    expect(hitLayer.id).toBe('cell-boundary-hit-areas')
    expect(hitLayer.props.pickable).toBe(true)
    expect(hitLayer.props.filled).toBe(true)
    expect(hitLayer.props.extruded).toBe(false)
    expect(hitLayer.props._normalize).toBe(false)
    expect(hitLayer.props.opacity).toBe(0.01)

    // The paths' closed ring, cut into one triangle.
    const hitData = getBoundaryFillData(hitLayer)

    expect(hitData.length).toBe(1)
    expect(hitData.attributes.getPolygon.value).toBe(
      getBoundaryPathData(pathLayer).attributes.getPath.value,
    )
    expect(Array.from(hitData.attributes.indices.value)).toEqual([1, 3, 2])

    // A pick is the outline at its index.
    const info = hitLayer.getPickingInfo({
      info: { index: 0 } as PickingInfo,
      mode: 'hover',
      sourceLayer: hitLayer,
    } as GetPickingInfoParams)

    expect(info.object).toBe(boundaries[0])
  })

  it('cuts the outlines into rings and triangles once, whatever colours or fills them (O4)', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
          [0, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
      {
        id: 'too-short',
        polygon: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
      {
        id: 'cell-2',
        polygon: [
          [20, 0, 0],
          [30, 0, 0],
          [25, -8, 0],
          [20, 0, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const geometry = createCellBoundaryLayerGeometry(boundaries)
    const expression = (fillColor: [number, number, number, number]) =>
      createCellBoundaryLayerStyle(geometry, {
        expressionByElementId: new Map([
          ['cell-2', { id: 'cell-2', position: [25, -3], radiusPixels: 4, fillColor }],
        ]),
      })
    const layersFor = (
      style: ReturnType<typeof createCellBoundaryLayerStyle>,
      fillEnabled: boolean,
    ) => {
      const layers = createOverviewLayers([], boundaries, {
        cellBoundaryGeometry: geometry,
        cellBoundaryStyle: style,
        cellBoundaryFillEnabled: fillEnabled,
        cellBoundaryPickable: true,
      })
      const byId = (id: string) =>
        layers.find((layer) => (layer as { readonly id?: string } | null)?.id === id)

      return {
        fill: byId('cell-boundary-fills') as SolidPolygonLayer | undefined,
        path: byId('cell-boundary-paths') as PathLayer,
        hit: byId('cell-boundary-hit-areas') as SolidPolygonLayer,
      }
    }
    const first = layersFor(expression([240, 128, 120, 220]), true)
    const nextBatch = layersFor(expression([63, 165, 91, 220]), true)
    const fillOff = layersFor(expression([63, 165, 91, 220]), false)

    // The outline with two vertices draws no ring; the open one is closed.
    expect(geometry.boundaries.map((boundary) => boundary.id)).toEqual([
      'cell-1',
      'cell-2',
    ])
    expect(Array.from(geometry.pathLayerData.startIndices)).toEqual([0, 5, 9])

    const positions = getBoundaryPathData(first.path).attributes.getPath.value

    for (const layers of [first, nextBatch, fillOff]) {
      expect(getBoundaryPathData(layers.path).attributes.getPath.value).toBe(positions)
      expect(getBoundaryFillData(layers.hit).attributes.getPolygon.value).toBe(positions)
      expect(getBoundaryFillData(layers.hit).attributes.indices).toBe(
        getBoundaryFillData(first.hit).attributes.indices,
      )
    }

    expect(getBoundaryFillData(first.fill!).attributes.indices).toBe(
      getBoundaryFillData(first.hit).attributes.indices,
    )
    expect(fillOff.fill).toBeUndefined()
    // Two triangles for the square, one for the triangle, offset to its ring.
    expect(Array.from(getBoundaryFillData(first.hit).attributes.indices.value)).toEqual([
      1, 4, 3, 3, 2, 1, 6, 8, 7,
    ])
    // Only the colours follow the batch.
    expect(
      Array.from(getBoundaryPathData(first.path).attributes.getColor.value.slice(20, 24)),
    ).toEqual([240, 128, 120, 110])
    expect(
      Array.from(
        getBoundaryPathData(nextBatch.path).attributes.getColor.value.slice(20, 24),
      ),
    ).toEqual([63, 165, 91, 110])
  })

  it('leaves out cell and nucleus layers while cells are hidden (15.2-C)', () => {
    const nucleusBoundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'nucleus-1',
        polygon: [
          [1, -1, 0],
          [4, -1, 0],
          [4, -4, 0],
        ],
        fillColor: [63, 118, 190, 38],
        lineColor: [128, 188, 255, 170],
      },
    ]

    // Nucleus fills and outlines, then cell points.
    expect(createOverviewLayers(fixtureCells, [], { nucleusBoundaries })).toHaveLength(3)
    expect(
      createOverviewLayers(fixtureCells, [], { nucleusBoundaries, cellsVisible: false }),
    ).toEqual([])
  })

  it('adds pickable nucleus fills and outlines from packed rings', () => {
    const nucleusBoundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'nucleus-1',
        polygon: [
          [1, -1, 0],
          [4, -1, 0],
          [4, -4, 0],
        ],
        fillColor: [63, 118, 190, 38],
        lineColor: [128, 188, 255, 170],
      },
    ]
    const layers = createOverviewLayers([], [], {
      nucleusBoundaries,
      nucleusBoundaryOpacity: 0.5,
    })

    expect(layers).toHaveLength(3)
    expect(layers[0]).toBeInstanceOf(SolidPolygonLayer)
    expect(layers[1]).toBeInstanceOf(PathLayer)
    expect(layers[2]).toBeInstanceOf(ScatterplotLayer)

    const [fillLayer, pathLayer] = layers

    if (!(fillLayer instanceof SolidPolygonLayer) || !(pathLayer instanceof PathLayer)) {
      throw new Error('Expected nucleus fills, then outlines.')
    }

    expect(fillLayer.id).toBe('nucleus-segmentation-polygons')
    expect(fillLayer.props.pickable).toBe(true)
    expect(fillLayer.props._normalize).toBe(false)
    expect(pathLayer.id).toBe('nucleus-segmentation-paths')
    expect(pathLayer.props.pickable).toBe(false)
    expect(pathLayer.props.widthUnits).toBe('pixels')
    expect(pathLayer.props.widthMinPixels).toBe(1.35)
    expect(pathLayer.props.getWidth).toBe(1.35)

    // One closed ring of four vertices, coloured at half opacity.
    const fillData = getBoundaryFillData(fillLayer)
    const pathData = getBoundaryPathData(pathLayer)

    expect(fillData.attributes.getPolygon.value).toBe(pathData.attributes.getPath.value)
    expect(Array.from(fillData.attributes.indices.value)).toHaveLength(3)
    expect(Array.from(fillData.attributes.getFillColor.value.slice(0, 4))).toEqual([
      63, 118, 190, 19,
    ])
    expect(Array.from(pathData.attributes.getColor.value.slice(12, 16))).toEqual([
      128, 188, 255, 85,
    ])

    // A pick is the nucleus at its index.
    const info = fillLayer.getPickingInfo({
      info: { index: 0 } as PickingInfo,
      mode: 'hover',
      sourceLayer: fillLayer,
    } as GetPickingInfoParams)

    expect(info.object).toBe(nucleusBoundaries[0])
  })

  it('draws outlines from simplified rings with the outlines own IDs, colours and picks', () => {
    const boundaries: readonly CellBoundaryDatum[] = Array.from(
      { length: 2 },
      (_, index) => ({
        id: `cell-${index.toString()}`,
        polygon: Array.from({ length: 24 }, (_, corner): [number, number, number] => {
          const angle = (corner / 24) * Math.PI * 2
          return [index * 30 + 10 * Math.cos(angle), 10 * Math.sin(angle), 0]
        }),
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      }),
    )
    const read = createCellBoundaryLayerGeometry(boundaries)
    const simplified = simplifyCellBoundaryLayerGeometry(read, 1)
    const layers = createOverviewLayers([], boundaries, {
      cellBoundaryGeometry: simplified,
      cellBoundaryPickable: true,
      cellBoundaryFillEnabled: true,
    })
    const byId = (id: string) =>
      layers.find((layer) => (layer as { readonly id?: string } | null)?.id === id)
    const path = byId('cell-boundary-paths') as PathLayer
    const hit = byId('cell-boundary-hit-areas') as SolidPolygonLayer

    expect(simplified.boundaries).toBe(read.boundaries)
    expect(simplified.boundaryCellIds).toBe(read.boundaryCellIds)
    expect(getBoundaryPathData(path).startIndices[2]).toBeLessThan(
      read.pathLayerData.startIndices[2]!,
    )
    // The rings' own triangles: n corners make n - 2.
    const corners = simplified.pathLayerData.startIndices[1]! - 1
    expect(
      getBoundaryFillData(hit).attributes.indices.value.length,
    ).toBeGreaterThanOrEqual((corners - 2) * 3)
    expect(
      hit.getPickingInfo({
        info: { index: 1 } as PickingInfo,
        mode: 'hover',
        sourceLayer: hit,
      } as GetPickingInfoParams).object,
    ).toBe(boundaries[1])
    expect(() =>
      cellBoundaryLayerGeometryWithRings(read, {
        positions: new Float32Array(0),
        startIndices: new Uint32Array(1),
        indices: new Uint32Array(0),
      }),
    ).toThrow('Simplified outlines do not match')
  })

  it('applies separate cell fill and boundary opacity to points and boundaries', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, boundaries, {
      cellFillOpacity: 0.35,
      cellBoundaryOpacity: 0.6,
      cellBoundaryFillEnabled: true,
    })
    const [fillLayer, boundaryLayer, pointLayer] = layers

    if (!(fillLayer instanceof SolidPolygonLayer)) {
      throw new Error('Expected first overview layer to be a SolidPolygonLayer.')
    }

    if (!(boundaryLayer instanceof PathLayer)) {
      throw new Error('Expected second overview layer to be a PathLayer.')
    }

    if (!(pointLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected third overview layer to be a ScatterplotLayer.')
    }

    expect(fillLayer.id).toBe('cell-boundary-fills')
    expect(fillLayer.props.pickable).toBe(false)
    expect(fillLayer.props._normalize).toBe(false)
    expect(fillLayer.props.updateTriggers?.getFillColor).toEqual([
      0.35,
      expect.any(Object),
    ])
    expect(boundaryLayer.props.opacity).toBe(1)
    expect(pointLayer.props.opacity).toBe(1)
    expect(boundaryLayer.props.updateTriggers?.getColor).toEqual([
      0.6,
      expect.any(Object),
    ])
    expect(pointLayer.props.updateTriggers).toMatchObject({
      getFillColor: [0.35],
      getLineColor: [0.6],
    })
    expect(pointLayer.props.filled).toBe(true)
    expect(pointLayer.props.data).toEqual([])

    const fillData = getBoundaryFillData(fillLayer)
    const boundaryData = getBoundaryPathData(boundaryLayer)
    const getPointFillColor = pointLayer.props.getFillColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]
    const getPointLineColor = pointLayer.props.getLineColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]

    expect(fillData.length).toBe(1)
    expect(Array.from(fillData.startIndices)).toEqual([0, 4])
    expect(fillData.attributes.getPolygon.size).toBe(3)
    expect(Array.from(fillData.attributes.getPolygon.value)).toEqual([
      0, 0, 0, 10, 0, 0, 10, -10, 0, 0, 0, 0,
    ])
    expect(Array.from(fillData.attributes.getFillColor.value.slice(0, 4))).toEqual([
      32, 102, 83, 89,
    ])
    expect(Array.from(boundaryData.attributes.getColor.value.slice(0, 4))).toEqual([
      246, 242, 232, 126,
    ])
    expect(getPointFillColor(fixtureCells[0]!)).toEqual([215, 63, 124, 89])
    expect(getPointLineColor(fixtureCells[0]!)).toEqual([215, 63, 124, 132])
  })

  it('keeps boundary path outlines visible when cell fill opacity is zero', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, boundaries, {
      cellFillOpacity: 0,
      cellBoundaryOpacity: 0.5,
    })
    const [boundaryLayer] = layers

    if (!(boundaryLayer instanceof PathLayer)) {
      throw new Error('Expected first overview layer to be a PathLayer.')
    }

    const boundaryData = getBoundaryPathData(boundaryLayer)

    expect(boundaryLayer.props.pickable).toBe(false)
    expect(Array.from(boundaryData.attributes.getColor.value.slice(0, 4))).toEqual([
      246, 242, 232, 105,
    ])
  })

  it('keeps overview points for cells without visible boundaries', () => {
    const cells: readonly OverviewCellDatum[] = [
      ...fixtureCells,
      {
        id: 'cell-2',
        position: [20, -30],
        radiusPixels: 5,
        fillColor: [44, 132, 168, 210],
      },
    ]
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const layers = createOverviewLayers(cells, boundaries)
    const [, pointLayer] = layers

    if (!(pointLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected second overview layer to be a ScatterplotLayer.')
    }

    expect(pointLayer.props.data).toEqual([cells[1]])
  })

  it('merges gene expression color into the existing point layer', () => {
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'cell-1',
        position: [10, -20, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
        expressionGenes: ['A2ML1'],
      },
    ]
    const expressionStyledCells = styleCellsByGeneExpression(
      fixtureCells,
      expressionElements,
    )
    const layers = createOverviewLayers(expressionStyledCells, [], {
      cellFillOpacity: 0.45,
      cellBoundaryOpacity: 0.4,
      cellBoundaryFillEnabled: true,
    })

    expect(layers).toHaveLength(1)
    expect(layers[0]).toBeInstanceOf(ScatterplotLayer)

    const cellLayer = layers[0]

    if (!(cellLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected overview cell layer to be a ScatterplotLayer.')
    }

    expect(expressionStyledCells[0]).toMatchObject({
      fillColor: [240, 128, 120, 220],
      expressionCount: 5,
      expressionGenes: ['A2ML1'],
    })
    expect(cellLayer.id).toBe('cells-overview-scatter')
    expect(cellLayer.props.pickable).toBe(true)
    expect(cellLayer.props.filled).toBe(true)
    expect(cellLayer.props.lineWidthMinPixels).toBe(1)
    expect(cellLayer.props.updateTriggers).toMatchObject({
      getFillColor: [0.5],
      getLineColor: [0.4],
    })

    const getFillColor = cellLayer.props.getFillColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]
    const getLineColor = cellLayer.props.getLineColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]

    expect(getFillColor(expressionStyledCells[0]!)).toEqual([240, 128, 120, 128])
    expect(getLineColor(expressionStyledCells[0]!)).toEqual([240, 128, 120, 88])
  })

  it('can render overview points without GPU picking', () => {
    const layers = createOverviewLayers(fixtureCells, [], {
      cellPointPickable: false,
    })
    const cellLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'cells-overview-scatter',
    )

    expect(cellLayer).toBeInstanceOf(ScatterplotLayer)
    expect((cellLayer as ScatterplotLayer<OverviewCellDatum>).props.pickable).toBe(false)
  })

  it('styles unmatched visible cells as expression-zero cells while expression is active', () => {
    const cells: readonly OverviewCellDatum[] = [
      {
        id: 'cell-without-expression',
        position: [10, -20, 0],
        radiusPixels: 4,
        fillColor: [215, 63, 124, 220],
      },
    ]
    const expressionStyledCells = styleCellsByGeneExpression(cells, [], {
      styleUnmatchedCells: true,
    })
    const layers = createOverviewLayers(expressionStyledCells, [], {
      cellFillOpacity: 0.45,
      cellBoundaryOpacity: 0.4,
      geneExpressionActive: true,
    })

    expect(expressionStyledCells[0]).toMatchObject({
      id: 'cell-without-expression',
      fillColor: [72, 68, 58, 84],
      expressionCount: 0,
    })

    const cellLayer = layers[0]

    if (!(cellLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected overview cell layer to be a ScatterplotLayer.')
    }

    const getFillColor = cellLayer.props.getFillColor as (
      cell: OverviewCellDatum,
    ) => readonly number[]

    expect(cellLayer.props.filled).toBe(true)
    expect(getFillColor(expressionStyledCells[0]!)).toEqual([72, 68, 58, 128])
  })

  it('adds a non-pickable gene expression overlay when expression cells need direct drawing', () => {
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'expression-cell-1',
        position: [120, -140, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
        expressionGenes: ['A2ML1'],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, [], {
      cellFillOpacity: 0.45,
      cellBoundaryOpacity: 0.4,
      geneExpressionOverlayElements: expressionElements,
    })

    expect(layers).toHaveLength(2)
    expect(layers[0]).toBeInstanceOf(ScatterplotLayer)
    expect(layers[1]).toBeInstanceOf(ScatterplotLayer)

    const expressionLayer = layers[1]

    if (!(expressionLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected expression overlay to be a ScatterplotLayer.')
    }

    expect(expressionLayer.id).toBe('gene-expression-scatter')
    expect(expressionLayer.props.data).toBe(expressionElements)
    expect(expressionLayer.props.pickable).toBe(false)
    expect(expressionLayer.props.filled).toBe(true)
    expect(expressionLayer.props.radiusMinPixels).toBe(1)
    expect(expressionLayer.props.radiusMaxPixels).toBe(28)
    expect(expressionLayer.props.updateTriggers).toMatchObject({
      getFillColor: [0.5],
      getLineColor: [0.4],
    })
  })

  it('shrinks gene expression point caps at the fitted dataset zoom', () => {
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'expression-cell-1',
        position: [120, -140, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
        expressionGenes: ['A2ML1'],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, [], {
      geneExpressionOverlayElements: expressionElements,
      pointSizeZoomDelta: 0,
    })
    const expressionLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter',
    )

    if (!(expressionLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected expression overlay to be a ScatterplotLayer.')
    }

    expect(expressionLayer.props.radiusMaxPixels).toBe(12)
  })

  it('reduces gene expression point caps by 30% at intermediate zoom', () => {
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'expression-cell-1',
        position: [120, -140, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
        expressionGenes: ['A2ML1'],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, [], {
      geneExpressionOverlayElements: expressionElements,
      pointSizeZoomDelta: 8,
    })
    const expressionLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter',
    )

    if (!(expressionLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected expression overlay to be a ScatterplotLayer.')
    }

    expect(expressionLayer.props.radiusMaxPixels).toBe(19.6)
  })

  it('applies the full-view point-size scale to gene expression point caps', () => {
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'expression-cell-1',
        position: [120, -140, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
        expressionGenes: ['A2ML1'],
      },
    ]
    const layers = createOverviewLayers(fixtureCells, [], {
      geneExpressionOverlayElements: expressionElements,
      pointSizeZoomDelta: 0,
      pointSizeFullViewScale: 0.5,
    })
    const expressionLayer = layers.find(
      (layer) =>
        layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter',
    )

    if (!(expressionLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected expression overlay to be a ScatterplotLayer.')
    }

    expect(expressionLayer.props.radiusMaxPixels).toBe(6)
  })

  it('paints expression-matched boundary polygons instead of overlaying points', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'cell-1',
        position: [10, -20, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
      },
      {
        id: 'expression-cell-2',
        position: [120, -140, 0],
        radiusPixels: 6,
        fillColor: [63, 165, 91, 220],
        expressionCount: 3,
      },
    ]
    const geometry = createCellBoundaryLayerGeometry(boundaries)
    const style = createCellBoundaryLayerStyle(geometry, {
      expressionByElementId:
        createGeneExpressionElementStyleIndex(expressionElements).expressionByElementId,
    })
    const layers = createOverviewLayers(fixtureCells, boundaries, {
      cellFillOpacity: 0.45,
      cellBoundaryOpacity: 0.4,
      cellBoundaryGeometry: geometry,
      cellBoundaryStyle: style,
      geneExpressionActive: true,
      geneExpressionOverlayElements: expressionElements,
    })
    const fillLayer = layers.find((layer) => {
      return layer instanceof SolidPolygonLayer && layer.id === 'cell-boundary-fills'
    })
    const expressionLayer = layers.find((layer) => {
      return layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter'
    })

    if (!(fillLayer instanceof SolidPolygonLayer)) {
      throw new Error('Expected expression boundary fill layer.')
    }

    if (!(expressionLayer instanceof ScatterplotLayer)) {
      throw new Error('Expected remaining expression overlay layer.')
    }

    const fillData = getBoundaryFillData(fillLayer)

    expect(Array.from(fillData.attributes.getFillColor.value.slice(0, 4))).toEqual([
      240, 128, 120, 115,
    ])
    expect(expressionLayer.props.data).toEqual([expressionElements[1]])
  })

  it('merges gene expression color into sampled overview points by spatial bin', () => {
    const cells: readonly OverviewCellDatum[] = [
      {
        id: 'sampled-cell-1',
        position: [65, -70, 0],
        radiusPixels: 4,
        fillColor: [215, 63, 124, 220],
      },
      {
        id: 'sampled-cell-2',
        position: [230, -230, 0],
        radiusPixels: 4,
        fillColor: [215, 63, 124, 220],
      },
    ]
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'cell-42',
        position: [40, -45, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 7,
        expressionGenes: ['A2ML1'],
      },
    ]

    const expressionStyleIndex = createGeneExpressionElementStyleIndex(
      expressionElements,
      {
        binMicrometers: 100,
      },
    )
    const expressionStyledCells = styleCellsByGeneExpression(cells, expressionStyleIndex)

    expect(expressionStyledCells[0]).toMatchObject({
      id: 'sampled-cell-1',
      fillColor: [240, 128, 120, 222],
      expressionCount: 7,
      expressionGenes: ['A2ML1'],
    })
    expect(expressionStyledCells[1]).toBe(cells[1])
  })

  it('prefers exact gene expression matches over spatial-bin fallback colors', () => {
    const cells: readonly OverviewCellDatum[] = [
      {
        id: 'cell-1',
        position: [65, -70, 0],
        radiusPixels: 4,
        fillColor: [215, 63, 124, 220],
      },
    ]
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'cell-1',
        position: [65, -70, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 7,
      },
      {
        id: 'cell-2',
        position: [40, -45, 0],
        radiusPixels: 6,
        fillColor: [30, 180, 150, 220],
        expressionCount: 3,
      },
    ]

    const expressionStyledCells = styleCellsByGeneExpression(cells, expressionElements, {
      binMicrometers: 100,
    })

    expect(expressionStyledCells[0]).toMatchObject({
      fillColor: [240, 128, 120, 220],
      expressionCount: 7,
    })
  })

  it('merges gene expression color into the existing boundary layer', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-2',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'cell-2',
        position: [12, -24, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
      },
    ]
    const expressionStyledBoundaries = styleCellBoundariesByGeneExpression(
      boundaries,
      expressionElements,
    )
    const layers = createOverviewLayers(fixtureCells, expressionStyledBoundaries, {
      cellFillOpacity: 0.5,
      cellBoundaryOpacity: 0.25,
    })

    expect(expressionStyledBoundaries).toMatchObject([
      {
        id: 'cell-2',
        fillColor: [240, 128, 120, 220],
        lineColor: [240, 128, 120, 220],
      },
    ])
    expect(
      layers.some(
        (layer) =>
          layer instanceof ScatterplotLayer && layer.id === 'gene-expression-scatter',
      ),
    ).toBe(false)
    expect(
      layers.some(
        (layer) => layer instanceof PathLayer && layer.id === 'gene-expression-paths',
      ),
    ).toBe(false)

    const boundaryLayer = layers[0]

    if (!(boundaryLayer instanceof PathLayer)) {
      throw new Error('Expected boundary layer to be a PathLayer.')
    }

    expect(boundaryLayer.id).toBe('cell-boundary-paths')
    expect(boundaryLayer.props.opacity).toBe(1)
    expect(boundaryLayer.props.pickable).toBe(false)
    expect(boundaryLayer.props.updateTriggers?.getColor).toEqual([
      0.25,
      expect.any(Object),
    ])

    const boundaryData = getBoundaryPathData(boundaryLayer)

    expect(Array.from(boundaryData.attributes.getColor.value.slice(0, 4))).toEqual([
      240, 128, 120, 55,
    ])
  })

  it('keeps expression-styled boundary outlines visible when cell fill opacity is zero', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-2',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const expressionElements: readonly OverviewCellDatum[] = [
      {
        id: 'cell-2',
        position: [12, -24, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 5,
      },
    ]
    const expressionStyledBoundaries = styleCellBoundariesByGeneExpression(
      boundaries,
      expressionElements,
    )
    const layers = createOverviewLayers(fixtureCells, expressionStyledBoundaries, {
      cellFillOpacity: 0,
      cellBoundaryOpacity: 0.5,
    })
    const boundaryLayer = layers[0]

    if (!(boundaryLayer instanceof PathLayer)) {
      throw new Error('Expected boundary layer to be a PathLayer.')
    }

    const boundaryData = getBoundaryPathData(boundaryLayer)

    expect(boundaryLayer.props.pickable).toBe(false)
    expect(boundaryLayer.props._pathType).toBe('open')
    expect(Array.from(boundaryData.attributes.getColor.value.slice(0, 4))).toEqual([
      240, 128, 120, 110,
    ])
  })

  it('reuses boundary geometry buffers when expression boundary style changes', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const geometry = createCellBoundaryLayerGeometry(boundaries)
    const styleA = createCellBoundaryLayerStyle(geometry, {
      expressionByElementId: new Map([
        [
          'cell-1',
          {
            id: 'cell-1',
            position: [10, -20, 0],
            radiusPixels: 6,
            fillColor: [240, 128, 120, 220],
          },
        ],
      ]),
    })
    const styleB = createCellBoundaryLayerStyle(geometry, {
      expressionByElementId: new Map([
        [
          'cell-1',
          {
            id: 'cell-1',
            position: [10, -20, 0],
            radiusPixels: 6,
            fillColor: [63, 165, 91, 220],
          },
        ],
      ]),
    })
    const layersA = createOverviewLayers(fixtureCells, boundaries, {
      cellBoundaryGeometry: geometry,
      cellBoundaryStyle: styleA,
      cellBoundaryFillEnabled: true,
      cellFillOpacity: 0.5,
      cellBoundaryOpacity: 0.75,
    })
    const layersARepeat = createOverviewLayers(fixtureCells, boundaries, {
      cellBoundaryGeometry: geometry,
      cellBoundaryStyle: styleA,
      cellBoundaryFillEnabled: true,
      cellFillOpacity: 0.5,
      cellBoundaryOpacity: 0.75,
    })
    const layersB = createOverviewLayers(fixtureCells, boundaries, {
      cellBoundaryGeometry: geometry,
      cellBoundaryStyle: styleB,
      cellBoundaryFillEnabled: true,
      cellFillOpacity: 0.5,
      cellBoundaryOpacity: 0.75,
    })
    const [fillLayerA, pathLayerA] = layersA
    const [fillLayerARepeat, pathLayerARepeat] = layersARepeat
    const [fillLayerB, pathLayerB] = layersB

    if (
      !(fillLayerA instanceof SolidPolygonLayer) ||
      !(fillLayerARepeat instanceof SolidPolygonLayer) ||
      !(fillLayerB instanceof SolidPolygonLayer)
    ) {
      throw new Error('Expected boundary fill layers.')
    }

    if (
      !(pathLayerA instanceof PathLayer) ||
      !(pathLayerARepeat instanceof PathLayer) ||
      !(pathLayerB instanceof PathLayer)
    ) {
      throw new Error('Expected boundary path layers.')
    }

    const fillDataA = getBoundaryFillData(fillLayerA)
    const fillDataARepeat = getBoundaryFillData(fillLayerARepeat)
    const fillDataB = getBoundaryFillData(fillLayerB)
    const pathDataA = getBoundaryPathData(pathLayerA)
    const pathDataARepeat = getBoundaryPathData(pathLayerARepeat)
    const pathDataB = getBoundaryPathData(pathLayerB)
    const fillDataComparator = fillLayerA.props.dataComparator as (
      data: unknown,
      oldData?: unknown,
    ) => boolean
    const pathDataComparator = pathLayerA.props.dataComparator as (
      data: unknown,
      oldData?: unknown,
    ) => boolean

    expect(fillDataARepeat).toBe(fillDataA)
    expect(pathDataARepeat).toBe(pathDataA)
    expect(fillDataA.startIndices).toBe(fillDataB.startIndices)
    expect(fillDataA.attributes.getPolygon.value).toBe(
      fillDataB.attributes.getPolygon.value,
    )
    expect(pathDataA.startIndices).toBe(pathDataB.startIndices)
    expect(pathDataA.attributes.getPath.value).toBe(pathDataB.attributes.getPath.value)
    expect(fillDataA.attributes.getFillColor.value).not.toBe(
      fillDataB.attributes.getFillColor.value,
    )
    expect(pathDataA.attributes.getColor.value).not.toBe(
      pathDataB.attributes.getColor.value,
    )
    expect(Array.from(fillDataA.attributes.getFillColor.value.slice(0, 4))).toEqual([
      240, 128, 120, 128,
    ])
    expect(Array.from(fillDataB.attributes.getFillColor.value.slice(0, 4))).toEqual([
      63, 165, 91, 128,
    ])
    expect(Array.from(pathDataA.attributes.getColor.value.slice(0, 4))).toEqual([
      240, 128, 120, 165,
    ])
    expect(Array.from(pathDataB.attributes.getColor.value.slice(0, 4))).toEqual([
      63, 165, 91, 165,
    ])
    expect(fillDataComparator(fillDataB, fillDataA)).toBe(true)
    expect(pathDataComparator(pathDataB, pathDataA)).toBe(true)
  })

  it('styles true boundaries from matching visible cell colors', () => {
    const [boundary] = styleCellBoundariesByCells(
      [
        {
          id: 'cell-1',
          polygon: [
            [0, 0, 0],
            [10, 0, 0],
            [10, -10, 0],
          ],
          fillColor: [32, 102, 83, 34],
          lineColor: [246, 242, 232, 210],
        },
      ],
      fixtureCells,
    )

    expect(boundary?.fillColor).toEqual([215, 63, 124, 88])
    expect(boundary?.lineColor).toEqual([215, 63, 124, 220])
  })

  it('converts Xenium overview cells into deck.gl coordinates', () => {
    const [datum] = overviewCellsToLayerData([
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 25,
        cellArea: Math.PI * 16,
        nucleusCount: 2,
        segmentationMethod: 'nucleus_expansion',
      },
    ])

    if (datum === undefined) {
      throw new Error('Expected overview layer datum.')
    }

    expect(datum.position).toEqual([10, -20, 0])
    expect(datum.radiusPixels).toBe(10)
    expect(datum.radiusMicrometers).toBe(4)
    expect(datum.fillColor).toEqual([72, 68, 58, 240])
    expect(datum.nucleusCount).toBe(2)
    expect(datum.segmentationMethod).toBe('nucleus_expansion')
  })

  it('passes metadata built on demand through to the cell datum unread', () => {
    const readMetadata = vi.fn(() => ({ cell_type: 'Astrocyte' }))
    const [datum] = overviewCellsToLayerData([
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 0,
        readMetadata,
      },
    ])

    expect(datum?.readMetadata).toBe(readMetadata)
    expect(datum?.metadata).toBeUndefined()
    // No area: a 10 µm cell, the smallest fallback size.
    expect(datum?.radiusPixels).toBe(5)
    expect(readMetadata).not.toHaveBeenCalled()
  })

  it('sets only the fields a cell has, and shares fill colours', () => {
    const readMetadata = () => ({ cell_type: 'Astrocyte' })
    const data = overviewCellsToLayerData([
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(1), y: micrometers(2) },
        transcriptCount: 100,
      },
      {
        cellId: intToCellId(2, 1),
        position: { x: micrometers(3), y: micrometers(4) },
        z: 5,
        transcriptCount: 100,
        cellArea: Math.PI * 4,
        nucleusCount: 1,
        segmentationMethod: 'cellpose',
        metadata: { cell_type: 'Neuron' },
        readMetadata,
      },
      { position: { x: micrometers(5), y: micrometers(6) }, transcriptCount: 25 },
    ])

    // No key is set to undefined, as when the optional fields were spread in.
    expect(data.map((datum) => Object.keys(datum).sort())).toEqual([
      ['fillColor', 'id', 'position', 'radiusPixels', 'transcriptCount'],
      [
        'cellArea',
        'fillColor',
        'id',
        'metadata',
        'nucleusCount',
        'position',
        'radiusMicrometers',
        'radiusPixels',
        'readMetadata',
        'segmentationMethod',
        'transcriptCount',
        'z',
      ],
      ['fillColor', 'id', 'position', 'radiusPixels', 'transcriptCount'],
    ])
    expect(data[1]).toMatchObject({ z: 5, radiusMicrometers: 2, nucleusCount: 1 })
    expect(data[2]?.id).toBe('overview-cell-2')
    // Cells with the same transcript count share one colour.
    expect(data[0]?.fillColor).toEqual([72, 68, 58, 240])
    expect(data[1]?.fillColor).toBe(data[0]?.fillColor)
    expect(data[2]?.fillColor).toEqual([72, 68, 58, 195])
  })

  it('converts expression cells into deck.gl overlay coordinates', () => {
    const [datum] = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 4,
          transcriptCount: 11,
          cellArea: Math.PI * 9,
          nucleusCount: 1,
          segmentationMethod: 'cellpose',
        },
      ],
      ['Gad1'],
    )

    expect(datum).toMatchObject({
      position: [10, -20, 0],
      radiusMicrometers: 3,
      expressionCount: 4,
      expressionGenes: ['Gad1'],
      transcriptCount: 11,
      nucleusCount: 1,
      segmentationMethod: 'cellpose',
    })
  })

  it('renders transcript aggregate bins as pickable density squares', () => {
    const bins = transcriptAggregateBinsToLayerData([
      {
        id: 'bin-1',
        level: 2,
        binX: 3,
        binY: 4,
        position: { x: micrometers(10), y: micrometers(20) },
        radiusMicrometers: 12,
        binSizeMicrometers: 20,
        count: 25,
      },
    ])
    const layers = createOverviewLayers(fixtureCells, [], {
      transcriptAggregateBins: bins,
      transcriptOpacity: 0.5,
    })
    const aggregateLayer = layers.find(
      (layer) => layer instanceof PolygonLayer && layer.id === 'transcript-density-bins',
    )

    expect(aggregateLayer).toBeInstanceOf(PolygonLayer)

    if (!(aggregateLayer instanceof PolygonLayer)) {
      throw new Error('Expected transcript aggregate bins to render as PolygonLayer.')
    }

    expect(aggregateLayer.props.pickable).toBe(true)

    const getPolygon = aggregateLayer.props.getPolygon as (
      bin: (typeof bins)[number],
    ) => readonly (readonly number[])[]

    expect(getPolygon(bins[0]!)).toEqual([
      [0, -10, 0],
      [20, -10, 0],
      [20, -30, 0],
      [0, -30, 0],
    ])
  })

  it('draws Visium HD bins over cell fills and under their outlines and hit areas (plan 17)', () => {
    const boundaries: readonly CellBoundaryDatum[] = [
      {
        id: 'cell-1',
        polygon: [
          [0, 0, 0],
          [10, 0, 0],
          [10, -10, 0],
        ],
        fillColor: [32, 102, 83, 34],
        lineColor: [246, 242, 232, 210],
      },
    ]
    const ids = createOverviewLayers([], boundaries, {
      gridCells: fixtureGridPacking(),
      cellBoundaryPickable: true,
      geneExpressionActive: true,
    }).map((layer) => (layer as { readonly id: string }).id)

    expect(ids.indexOf('cell-boundary-fills')).toBeLessThan(
      ids.indexOf('spatial-grid-cells'),
    )
    expect(ids.indexOf('spatial-grid-cells')).toBeLessThan(
      ids.indexOf('cell-boundary-paths'),
    )
    expect(ids.indexOf('spatial-grid-cells')).toBeLessThan(
      ids.indexOf('cell-boundary-hit-areas'),
    )
    expect(ids.indexOf('cell-boundary-fills')).toBeGreaterThanOrEqual(0)
  })

  it('renders affine grid cells as packed, pickable bins using cell opacities', () => {
    const packing = fixtureGridPacking()
    const gridLayer = fixtureGridLayer(
      createOverviewLayers([], [], {
        gridCells: packing,
        cellFillOpacity: 0.25,
        cellBoundaryOpacity: 0.4,
      }),
    )

    expect(gridLayer.props.pickable).toBe(true)
    expect(gridLayer.props.data).toMatchObject({ length: 2 })
    // BC-1 is centred at (10, 20) and BC-2 at (22, 10), y negated for deck.gl.
    expect(Array.from(packedAttribute(gridLayer, 'getCenter'))).toEqual([
      10, -20, 22, -10,
    ])
    expect(gridLayer.props.getColumnVector).toEqual([12, 0])
    expect(gridLayer.props.getRowVector).toEqual([0, -10])
    expect(Array.from(packedAttribute(gridLayer, 'getFillColor').slice(0, 4))).toEqual([
      34, 120, 108, 7,
    ])
    expect(Array.from(packedAttribute(gridLayer, 'getLineColor').slice(0, 4))).toEqual([
      22, 90, 82, 60,
    ])
    // Picking gives the bin as an object.
    expect(gridLayer.props.pickObject?.(1)).toMatchObject({ id: 'BC-2', row: 0, col: 1 })
  })

  it('merges gene expression color into affine grid cells', () => {
    const packing = fixtureGridPacking(
      createGridCellStyler({
        observationColor: null,
        expressionIndex: createGeneExpressionElementStyleIndex([
          {
            id: 'BC-1',
            position: [10, -20, 0],
            radiusPixels: 6,
            fillColor: [240, 128, 120, 220],
            expressionCount: 7,
            expressionGenes: ['Actb'],
          },
        ]),
        styleUnmatchedCells: true,
      }),
    )

    expect(Array.from(packing.colors.fill)).toEqual([240, 128, 120, 220, 72, 68, 58, 84])
    expect(Array.from(packing.colors.line.slice(0, 4))).toEqual([240, 128, 120, 220])
    expect(packing.cellAt(0)).toMatchObject({
      id: 'BC-1',
      fillColor: [240, 128, 120, 220],
      lineColor: [240, 128, 120, 220],
      expressionCount: 7,
      expressionGenes: ['Actb'],
    })
    expect(packing.cellAt(1)).toMatchObject({
      id: 'BC-2',
      fillColor: [72, 68, 58, 84],
      expressionCount: 0,
    })

    const gridLayer = fixtureGridLayer(
      createOverviewLayers([], [], { gridCells: packing, cellFillOpacity: 0.5 }),
    )

    expect(Array.from(packedAttribute(gridLayer, 'getFillColor').slice(0, 4))).toEqual([
      240, 128, 120, 110,
    ])
  })

  it('colours bins by annotation, with gene expression over it', () => {
    const packing = fixtureGridPacking(
      createGridCellStyler({
        observationColor: (bin) =>
          bin.id === 'BC-2' ? [255, 0, 0, 230] : [10, 10, 10, 100],
        expressionIndex: createGeneExpressionElementStyleIndex([
          {
            id: 'BC-1',
            position: [10, -20, 0],
            radiusPixels: 6,
            fillColor: [240, 128, 120, 220],
          },
        ]),
        styleUnmatchedCells: false,
      }),
    )

    expect(Array.from(packing.colors.fill)).toEqual([240, 128, 120, 220, 255, 0, 0, 230])
    expect(Array.from(packing.colors.line.slice(4))).not.toEqual([22, 90, 82, 150])
    expect(
      createGridCellStyler({
        observationColor: null,
        expressionIndex: createGeneExpressionElementStyleIndex([]),
        styleUnmatchedCells: false,
      }),
    ).toBeNull()
  })

  it('styles one grid cell as the whole grid is styled, and drops a stale score', () => {
    const cell = gridCellAt(
      gridCellColumnsFromBatch(fixtureGrid, fixtureGridCellBatch),
      0,
    )
    const index = createGeneExpressionElementStyleIndex([
      {
        id: cell.id,
        position: [10, -20, 0],
        radiusPixels: 6,
        fillColor: [240, 128, 120, 220],
        expressionCount: 7,
        expressionGenes: ['Actb'],
      },
    ])
    const styled = styleGridCellByGeneExpression(cell, index, false)

    expect(styled).toEqual(
      fixtureGridPacking(
        createGridCellStyler({
          observationColor: null,
          expressionIndex: index,
          styleUnmatchedCells: false,
        }),
      ).cellAt(0),
    )
    expect(styled).toMatchObject({ expressionCount: 7, expressionGenes: ['Actb'] })
    expect(
      styleGridCellByGeneExpression(
        cell,
        createGeneExpressionElementStyleIndex([]),
        false,
      ),
    ).toBe(cell)
    expect(
      styleGridCellByGeneExpression(
        cell,
        createGeneExpressionElementStyleIndex([]),
        true,
      ),
    ).toMatchObject({ expressionCount: 0 })

    const unscored = unscoredGridCell(styled)

    expect(unscored).not.toHaveProperty('expressionCount')
    expect(unscored).not.toHaveProperty('expressionGenes')
    expect(unscoredGridCell(cell)).toBe(cell)
  })

  it('maps coarser binned gene expression colors onto affine grid cells by position', () => {
    const packing = fixtureGridPacking(
      createGridCellStyler({
        observationColor: null,
        expressionIndex: createGeneExpressionElementStyleIndex([
          {
            id: 's_016um_0_1',
            position: [10, -20, 0],
            radiusPixels: 6,
            fillColor: [240, 128, 120, 220],
            expressionCount: 7,
            expressionGenes: ['Actb'],
            binSizeMicrometers: 16,
          },
        ]),
        styleUnmatchedCells: true,
      }),
    )

    expect(packing.cellAt(0)).toMatchObject({
      id: 'BC-1',
      fillColor: [240, 128, 120, 222],
      lineColor: [240, 128, 120, 222],
      expressionCount: 7,
      expressionGenes: ['Actb'],
    })
    expect(packing.cellAt(1)).toMatchObject({
      id: 'BC-2',
      fillColor: [72, 68, 58, 84],
      expressionCount: 0,
    })
    expect(Array.from(packing.colors.fill.slice(0, 4))).toEqual([240, 128, 120, 222])
  })

  it('keeps active affine-grid gene expression visible at low cell fill opacity', () => {
    const packing = fixtureGridPacking(
      createGridCellStyler({
        observationColor: null,
        expressionIndex: createGeneExpressionElementStyleIndex([
          {
            id: 'BC-1',
            position: [10, -20, 0],
            radiusPixels: 6,
            fillColor: [240, 128, 120, 220],
            expressionCount: 7,
            expressionGenes: ['Actb'],
          },
        ]),
        styleUnmatchedCells: true,
      }),
    )
    const gridLayer = fixtureGridLayer(
      createOverviewLayers([], [], {
        geneExpressionActive: true,
        gridCells: packing,
        cellFillOpacity: 0.1,
      }),
    )

    expect(Array.from(packedAttribute(gridLayer, 'getFillColor').slice(0, 4))).toEqual([
      240, 128, 120, 110,
    ])
  })

  it('draws only the selected bins', () => {
    const columns = gridCellColumnsFromBatch(fixtureGrid, fixtureGridCellBatch)
    const selection = gridCellRenderSelection(columns, Uint32Array.from([1]))
    const packing = packGridCells(
      selection,
      packGridCellCenters(selection),
      packGridCellColors(selection, null),
      null,
    )

    expect(Array.from(packing.centers)).toEqual([22, -10])
    expect(packing.cellAt(0).id).toBe('BC-2')
    expect(createOverviewLayers([], [], { gridCells: packing })).toContainEqual(
      expect.any(GridBinLayer),
    )
    expect(
      createOverviewLayers([], [], {
        gridCells: packGridCells(
          gridCellRenderSelection(columns, new Uint32Array(0)),
          new Float64Array(0),
          { fill: new Uint8Array(0), line: new Uint8Array(0) },
          null,
        ),
      }).some((layer) => layer instanceof GridBinLayer),
    ).toBe(false)
  })

  it('colors transcript aggregate bins with the selected density scale', () => {
    const thermalBins = transcriptAggregateBinsToLayerData(
      [
        {
          id: 'bin-1',
          level: 2,
          binX: 3,
          binY: 4,
          position: { x: micrometers(10), y: micrometers(20) },
          radiusMicrometers: 12,
          count: 25,
        },
      ],
      'thermal',
    )
    const viridisBins = transcriptAggregateBinsToLayerData(
      [
        {
          id: 'bin-1',
          level: 2,
          binX: 3,
          binY: 4,
          position: { x: micrometers(10), y: micrometers(20) },
          radiusMicrometers: 12,
          count: 25,
        },
      ],
      'viridis',
    )

    expect(thermalBins[0]?.fillColor).toEqual([255, 223, 91, 246])
    expect(viridisBins[0]?.fillColor).toEqual([253, 231, 37, 246])
  })

  it('keeps transcript density colors on a provided global scale', () => {
    const [viewportBin] = transcriptAggregateBinsToLayerData(
      [
        {
          id: 'bin-1',
          glyphType: 'density',
          level: 2,
          binX: 3,
          binY: 4,
          position: { x: micrometers(10), y: micrometers(20) },
          radiusMicrometers: 12,
          count: 25,
        },
      ],
      'thermal',
      { scaleMax: 100 },
    )
    const [globalBin] = transcriptAggregateBinsToLayerData(
      [
        {
          id: 'bin-2',
          glyphType: 'density',
          level: 2,
          binX: 3,
          binY: 4,
          position: { x: micrometers(10), y: micrometers(20) },
          radiusMicrometers: 12,
          count: 100,
        },
      ],
      'thermal',
      { scaleMax: 100 },
    )

    expect(viewportBin?.fillColor).not.toEqual([255, 223, 91, 246])
    expect(globalBin?.fillColor).toEqual([255, 223, 91, 246])
  })

  it('draws gene markers per gene in each square, larger ones first', () => {
    const allTranscriptsSquare = {
      id: 'sq-1',
      glyphType: 'density' as const,
      level: 1,
      binX: 0,
      binY: 0,
      position: { x: micrometers(10), y: micrometers(10) },
      radiusMicrometers: 8.4,
      binSizeMicrometers: 20,
      count: 104,
    }
    const square = {
      ...allTranscriptsSquare,
      featureGroups: [
        {
          featureName: 'GENEA',
          count: 100,
          position: { x: micrometers(4), y: micrometers(6) },
        },
        {
          featureName: 'GENEB',
          count: 4,
          position: { x: micrometers(15), y: micrometers(12) },
        },
      ],
    }
    const genes = { GENEA: [1, 2, 3, 255], GENEB: [4, 5, 6, 255] } as const
    const markers = transcriptAggregateBinsToLayerData([square], 'gene', {
      scaleMax: 100,
      featureColor: (gene) => [...genes[gene as keyof typeof genes]],
    })

    expect(markers.map((marker) => [marker.featureName, marker.count])).toEqual([
      ['GENEA', 100],
      ['GENEB', 4],
    ])
    expect(markers[0]).toMatchObject({
      id: 'sq-1:GENEA',
      glyphType: 'gene',
      position: [4, -6, 0],
      // The square's largest count fills it.
      radiusMicrometers: 10,
      fillColor: [1, 2, 3, 255],
    })
    // Area follows the count: 4 of 100 is a fifth of the radius.
    expect(markers[1]?.radiusMicrometers).toBeCloseTo(2)

    const layer = createOverviewLayers(fixtureCells, [], {
      transcriptAggregateBins: markers,
    }).find(
      (candidate) =>
        candidate instanceof ScatterplotLayer &&
        candidate.id === 'transcript-gene-markers',
    )

    expect(layer).toBeInstanceOf(ScatterplotLayer)
    expect(layer instanceof ScatterplotLayer && layer.props.pickable).toBe(true)

    const hidden = transcriptAggregateBinsToLayerData([square], 'gene', {
      hiddenFeatures: new Set(['GENEA']),
    })
    expect(hidden.map((marker) => marker.featureName)).toEqual(['GENEB'])

    // Without genes in the squares (All features), squares keep a ramp.
    const [allTranscripts] = transcriptAggregateBinsToLayerData(
      [allTranscriptsSquare],
      'gene',
      { scaleMax: 104 },
    )
    expect(allTranscripts?.glyphType).toBe('density')
    expect(allTranscripts?.fillColor).toEqual([255, 223, 91, 246])
  })

  it('merges gene markers by gene set, at the count-weighted centre', () => {
    const square = {
      id: 'sq-1',
      glyphType: 'density' as const,
      level: 1,
      binX: 0,
      binY: 0,
      position: { x: micrometers(10), y: micrometers(10) },
      radiusMicrometers: 8.4,
      binSizeMicrometers: 20,
      count: 10,
      featureGroups: [
        {
          featureName: 'GFAP',
          count: 6,
          position: { x: micrometers(2), y: micrometers(4) },
        },
        {
          featureName: 'AQP4',
          count: 2,
          position: { x: micrometers(10), y: micrometers(12) },
        },
        {
          featureName: 'SNAP25',
          count: 2,
          position: { x: micrometers(18), y: micrometers(18) },
        },
      ],
    }
    const astrocytes = { id: 'gene-set:astrocytes', label: 'Astrocytes' }
    const other = { id: 'other-genes', label: 'Other genes' }
    const markers = transcriptAggregateBinsToLayerData([square], 'gene', {
      scaleMax: 10,
      featureColor: (gene) => (gene === 'SNAP25' ? [9, 9, 9, 255] : [1, 2, 3, 255]),
      featureGroup: (gene) => (gene === 'SNAP25' ? other : astrocytes),
    })

    expect(markers).toHaveLength(2)
    expect(markers[0]).toMatchObject({
      id: 'sq-1:gene-set:astrocytes',
      featureName: 'Astrocytes',
      count: 8,
      // (6 × 2 + 2 × 10) / 8 and (6 × 4 + 2 × 12) / 8.
      position: [4, -6, 0],
      fillColor: [1, 2, 3, 255],
      selectedGeneCount: 2,
      topFeatures: [
        { featureName: 'GFAP', count: 6 },
        { featureName: 'AQP4', count: 2 },
      ],
    })
    // One gene: no gene list.
    expect(markers[1]).toMatchObject({ featureName: 'Other genes', count: 2 })
    expect(markers[1]?.topFeatures).toBeUndefined()

    // Hidden genes leave their set's marker.
    const hidden = transcriptAggregateBinsToLayerData([square], 'gene', {
      scaleMax: 10,
      hiddenFeatures: new Set(['GFAP']),
      featureGroup: (gene) => (gene === 'SNAP25' ? other : astrocytes),
    })
    expect(hidden.map((marker) => [marker.featureName, marker.count])).toEqual([
      ['Astrocytes', 2],
      ['Other genes', 2],
    ])
  })

  it('can color exact transcript points by QV instead of feature', () => {
    const transcript = {
      id: 'tx-1',
      cellId: null,
      featureName: 'Actb',
      fovName: 'FOV-1',
      position: { x: micrometers(10), y: micrometers(20) },
      qv: 10,
    }
    const [featureDatum] = transcriptPointsToLayerData([transcript], 'feature')
    const [qualityDatum] = transcriptPointsToLayerData([transcript], 'quality')

    expect(qualityDatum?.fillColor).toEqual([221, 127, 75, 215])
    expect(qualityDatum?.fillColor).not.toEqual(featureDatum?.fillColor)
  })

  it('colours points by a given gene colour and leaves out hidden genes (15.4-C)', () => {
    const transcript = (id: string, featureName: string) => ({
      id,
      cellId: null,
      featureName,
      fovName: 'FOV-1',
      position: { x: micrometers(10), y: micrometers(20) },
      qv: 30,
    })
    const featureColor = vi.fn((): [number, number, number, number] => [1, 2, 3, 235])
    const data = transcriptPointsToLayerData(
      [
        transcript('tx-1', 'Actb'),
        transcript('tx-2', 'Gad1'),
        transcript('tx-3', 'Actb'),
      ],
      'feature',
      { featureColor, hiddenFeatures: new Set(['Gad1']) },
    )

    expect(data.map((datum) => datum.id)).toEqual(['tx-1', 'tx-3'])
    expect(data[0]?.fillColor).toEqual([1, 2, 3, 235])
    // One colour lookup per gene.
    expect(featureColor).toHaveBeenCalledTimes(1)
  })

  it('uses stable feature colors for exact transcript points from the same gene', () => {
    const transcripts = [
      {
        id: 'tx-1',
        cellId: null,
        featureName: 'Actb',
        fovName: 'FOV-1',
        position: { x: micrometers(10), y: micrometers(20) },
        qv: 10,
      },
      {
        id: 'tx-2',
        cellId: null,
        featureName: 'Gad1',
        fovName: 'FOV-1',
        position: { x: micrometers(11), y: micrometers(21) },
        qv: 40,
      },
      {
        id: 'tx-3',
        cellId: null,
        featureName: 'Actb',
        fovName: 'FOV-2',
        position: { x: micrometers(12), y: micrometers(22) },
        qv: 35,
      },
    ]

    const featureData = transcriptPointsToLayerData(transcripts, 'feature')
    const qualityData = transcriptPointsToLayerData(transcripts, 'quality')

    expect(featureData[0]?.fillColor).toEqual(featureData[2]?.fillColor)
    expect(featureData[0]?.fillColor).not.toEqual(featureData[1]?.fillColor)
    expect(qualityData[0]?.fillColor).not.toEqual(qualityData[2]?.fillColor)
  })

  it('scores multi-gene expression by mean count', () => {
    const [datum] = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 6,
        },
      ],
      ['Gad1', 'Actb', 'Slc17a7'],
      'gold',
      'mean',
    )

    expect(datum?.expressionCount).toBe(2)
    expect(datum?.fillColor).toEqual([255, 221, 99, 245])
  })

  it('scores expression signatures as z-scores across visible cells', () => {
    const data = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 2,
        },
        {
          id: intToCellId(1, 2),
          position: { x: micrometers(20), y: micrometers(20) },
          count: 4,
        },
        {
          id: intToCellId(1, 3),
          position: { x: micrometers(30), y: micrometers(20) },
          count: 8,
        },
      ],
      ['Gad1', 'Sst'],
      'gold',
      'z-score',
    )

    expect(data[0]?.expressionCount).toBeLessThan(0)
    expect(data[1]?.expressionCount).toBeLessThan(0)
    expect(data[2]?.expressionCount).toBeCloseTo(1.34, 2)
    expect(data[2]?.fillColor).toEqual([255, 221, 99, 245])
  })

  it.each(['mean', 'z-score'] as const)(
    'scores one gene by its expression under Combine genes %s',
    (scoreMode) => {
      const counts = [0, 1, 2, 3, 4, 40]
      const elements = counts.map((count, index) => ({
        id: intToCellId(1, index + 1),
        position: { x: micrometers(index), y: micrometers(0) },
        count,
      }))

      expect(geneExpressionScores(elements, ['Snap25'], scoreMode)).toEqual(counts)
      expect(
        geneExpressionElementsToLayerData(elements, ['Snap25'], 'gold', scoreMode).map(
          (cell) => cell.expressionCount,
        ),
      ).toEqual(counts)
      expect(geneExpressionScoreSpread(elements, ['Snap25'], scoreMode).highest).toBe(40)
    },
  )

  it('leaves a stored NaN or infinity out of z-scores and the scale', () => {
    const counts = [0, 1, 1, Number.NaN, 0, 2, Number.POSITIVE_INFINITY]
    const elements = counts.map((count, index) => ({
      id: intToCellId(1, index + 1),
      position: { x: micrometers(index), y: micrometers(0) },
      count,
    }))
    // By hand over the five finite cells: 0, 1, 1, 0 and 2 have mean 0.8 and
    // SD 0.748, so the cell with 2 is +1.604.
    const zScores = geneExpressionScores(elements, ['Nan', 'Inf'], 'z-score')
    expect(zScores[5]).toBeCloseTo(1.604, 3)
    expect(zScores.filter(Number.isFinite)).toHaveLength(5)
    expect(zScores[3]).toBeNaN()
    expect(nonFiniteScoreCount(zScores)).toBe(2)

    const layerData = geneExpressionElementsToLayerData(elements, ['Nan'], 'gold', 'sum')
    // The scale tops out at 2, and the non-finite cells draw as a 0.
    expect(layerData[5]?.fillColor).toEqual(geneExpressionColor('gold', 1))
    expect(layerData[3]?.fillColor).toEqual(layerData[0]?.fillColor)
    expect(layerData[6]?.fillColor).toEqual(layerData[0]?.fillColor)
    expect(layerData[5]?.radiusPixels).toBe(10)
    expect(geneExpressionScoreSpread(elements, ['Nan'], 'sum', 100)).toEqual({
      top: 2,
      highest: 2,
    })
    expect(expressingElementsByScore(layerData).map((cell) => cell.id)).toEqual(
      [1, 2, 5].map((index) => intToCellId(1, index + 1)),
    )
  })

  it('counts the cells a batch left out as 0 in z-scores', () => {
    // Two genes summed per cell; cells 6 to 9 express neither.
    const counts = [8, 6, 4, 3, 2, 2, 0, 0, 0, 0]
    const element = (index: number) => ({
      id: intToCellId(1, index + 1),
      position: { x: micrometers(index), y: micrometers(0) },
      count: counts[index] ?? 0,
    })
    // By hand over all ten cells: means 4, 3, 2, 1.5, 1, 1, 0, 0, 0, 0 have
    // mean 1.25 and SD 1.328, so cell 3 is +0.188.
    const allCells = geneExpressionScores(
      counts.map((_count, index) => element(index)),
      ['A', 'B'],
      'z-score',
    )
    expect(allCells[3]).toBeCloseTo(0.188, 3)

    // As Xenium returns them, expressing cells only.
    const expressing = [0, 1, 2, 3, 4, 5].map(element)
    expect(geneExpressionScores(expressing, ['A', 'B'], 'z-score', 10)[3]).toBeCloseTo(
      allCells[3] ?? Number.NaN,
      9,
    )
    // As a sample with stride 2 returns them: every expressing cell and every
    // second one without.
    const sampled = [0, 1, 2, 3, 4, 5, 6, 8].map(element)
    expect(geneExpressionScores(sampled, ['A', 'B'], 'z-score', 10)[3]).toBeCloseTo(
      allCells[3] ?? Number.NaN,
      9,
    )
    expect(
      geneExpressionElementsToLayerData(expressing, ['A', 'B'], 'gold', 'z-score', {
        cellCount: 10,
      })[3]?.expressionCount,
    ).toBeCloseTo(allCells[3] ?? Number.NaN, 9)
    expect(
      geneExpressionScoreSpread(expressing, ['A', 'B'], 'z-score', 100, 10).highest,
    ).toBeCloseTo(Math.max(...allCells), 9)
  })

  it('colors expression cells with the selected scale', () => {
    const [goldDatum] = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 4,
        },
      ],
      ['Gad1'],
      'gold',
    )
    const [viridisDatum] = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 4,
        },
      ],
      ['Gad1'],
      'viridis',
    )

    expect(goldDatum?.fillColor).toEqual([255, 221, 99, 245])
    expect(viridisDatum?.fillColor).toEqual([253, 231, 37, 245])
    expect(goldDatum?.fillColor).not.toEqual(viridisDatum?.fillColor)
  })

  it('uses a supplied global expression scale maximum when coloring cells', () => {
    const [datum] = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 4,
        },
      ],
      ['Gad1'],
      'gold',
      'sum',
      { scaleMax: 16 },
    )

    expect(datum?.expressionCount).toBe(4)
    expect(datum?.fillColor).toEqual([227, 143, 79, 196])
    expect(
      geneExpressionScoreSpread(
        [
          {
            id: intToCellId(1, 2),
            position: { x: micrometers(0), y: micrometers(0) },
            count: 6,
          },
        ],
        ['Gad1', 'Actb'],
        'mean',
      ),
    ).toEqual({ top: 3, highest: 3 })
  })

  it('restyles existing expression layer data without changing positions', () => {
    const [datum] = geneExpressionElementsToLayerData(
      [
        {
          id: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          count: 4,
        },
      ],
      ['Gad1'],
      'gold',
    )

    if (datum === undefined) {
      throw new Error('Expected expression layer datum.')
    }

    const [restyled] = styleGeneExpressionElementsByScale([datum], 'magma')

    expect(restyled).toMatchObject({
      id: datum.id,
      position: datum.position,
      fillColor: [252, 223, 116, 245],
    })
  })

  it('colours expression on a set range, clamping scores outside it', () => {
    const elements = [3, 6, 20].map((count, index) => ({
      id: intToCellId(index + 1, 1),
      position: { x: micrometers(index), y: micrometers(0) },
      count,
    }))
    const colors = geneExpressionElementsToLayerData(elements, ['Gad1'], 'magma', 'sum', {
      scaleMin: 6,
      scaleMax: 10,
    }).map((datum) => datum.fillColor)

    expect(colors[0]).toEqual(geneExpressionColor('magma', 0))
    expect(colors[1]).toEqual(geneExpressionColor('magma', 0))
    expect(colors[2]).toEqual(geneExpressionColor('magma', 1))
    expect(
      styleGeneExpressionElementsByScale(
        [
          {
            id: 'a',
            position: [0, 0, 0],
            radiusPixels: 4,
            fillColor: [0, 0, 0],
            expressionCount: 7,
          },
        ],
        'magma',
        { scaleMin: 6, scaleMax: 10 },
      )[0]?.fillColor,
    ).toEqual(geneExpressionColor('magma', 0.5))
  })

  it('draws a typed top of 0 or below against a lower bottom (z-scores)', () => {
    const elements = [-3, -2, -1, 4].map((count, index) => ({
      id: intToCellId(index + 1, 1),
      position: { x: micrometers(index), y: micrometers(0) },
      count,
    }))
    const range = { scaleMin: -3, scaleMax: -1 }
    const colors = geneExpressionElementsToLayerData(
      elements,
      ['Gad1'],
      'magma',
      'sum',
      range,
    ).map((datum) => datum.fillColor)

    // The intensity is the square root of the share of the range.
    expect(colors[1]).toEqual(geneExpressionColor('magma', Math.sqrt(0.5)))
    expect(colors[2]).toEqual(geneExpressionColor('magma', 1))
    expect(colors[3]).toEqual(geneExpressionColor('magma', 1))
    expect(
      styleGeneExpressionElementsByScale(
        [
          {
            id: 'a',
            position: [0, 0, 0],
            radiusPixels: 4,
            fillColor: [0, 0, 0],
            expressionCount: -2,
          },
        ],
        'magma',
        range,
      )[0]?.fillColor,
    ).toEqual(geneExpressionColor('magma', Math.sqrt(0.5)))
  })

  it('converts polygon elements into deck.gl boundary coordinates', () => {
    expect(
      boundaryElementsToLayerData([
        {
          id: 'cell-1',
          geometry: {
            kind: 'polygon',
            rings: [
              [
                { x: micrometers(1), y: micrometers(2) },
                { x: micrometers(3), y: micrometers(4) },
                { x: micrometers(5), y: micrometers(6) },
              ],
            ],
          },
        },
      ]),
    ).toMatchObject([
      {
        id: 'cell-1',
        fillColor: [96, 96, 96, 34],
        lineColor: [176, 176, 176, 200],
        polygon: [
          [1, -2, 0],
          [3, -4, 0],
          [5, -6, 0],
        ],
      },
    ])
  })

  it('applies custom colors while converting boundary elements', () => {
    expect(
      boundaryElementsToLayerData(
        [
          {
            id: 'nucleus-1',
            geometry: {
              kind: 'polygon',
              rings: [
                [
                  { x: micrometers(1), y: micrometers(2) },
                  { x: micrometers(3), y: micrometers(4) },
                  { x: micrometers(5), y: micrometers(6) },
                ],
              ],
            },
          },
        ],
        {
          fillColor: [63, 118, 190, 38],
          lineColor: [128, 188, 255, 170],
        },
      ),
    ).toMatchObject([
      {
        id: 'nucleus-1',
        fillColor: [63, 118, 190, 38],
        lineColor: [128, 188, 255, 170],
      },
    ])
  })

  it('applies annotated segmentation labels and colors while converting boundary elements', () => {
    expect(
      boundaryElementsToLayerData([
        {
          id: 'clustered-cell-1',
          metadata: {
            segmentation: {
              kind: 'cell',
              annotation: { label: 'Cluster 1', color: '#1f77b4' },
            },
          },
          geometry: {
            kind: 'polygon',
            rings: [
              [
                { x: micrometers(1), y: micrometers(2) },
                { x: micrometers(3), y: micrometers(4) },
                { x: micrometers(5), y: micrometers(6) },
              ],
            ],
          },
        },
        {
          id: 'clustered-cell-2',
          metadata: {
            segmentation: {
              kind: 'cell',
              annotation: {
                label: 'Cluster 2',
                fillColor: '#ff8800',
                lineColor: '#004080',
              },
            },
          },
          geometry: {
            kind: 'polygon',
            rings: [
              [
                { x: micrometers(10), y: micrometers(20) },
                { x: micrometers(30), y: micrometers(40) },
                { x: micrometers(50), y: micrometers(60) },
              ],
            ],
          },
        },
      ]),
    ).toMatchObject([
      {
        id: 'clustered-cell-1',
        annotationLabel: 'Cluster 1',
        fillColor: [31, 119, 180, 82],
        lineColor: [31, 119, 180, 210],
      },
      {
        id: 'clustered-cell-2',
        annotationLabel: 'Cluster 2',
        fillColor: [255, 136, 0, 82],
        lineColor: [0, 64, 128, 210],
      },
    ])
  })

  // Boundaries are read per view; a colour taken from the order labels
  // appeared in view changed as the view panned (EXP-048).
  it('gives a label without a colour the same colour whatever else is in view', () => {
    const labelled = (id: string, label: string): SpatialElement => ({
      id,
      metadata: { segmentation: { kind: 'cell', annotation: { label } } },
      geometry: {
        kind: 'polygon',
        rings: [
          [
            { x: micrometers(0), y: micrometers(0) },
            { x: micrometers(1), y: micrometers(0) },
            { x: micrometers(1), y: micrometers(1) },
          ],
        ],
      },
    })
    const lineColors = (elements: readonly SpatialElement[]) =>
      Object.fromEntries(
        boundaryElementsToLayerData(elements).map((cell) => [
          cell.annotationLabel,
          cell.lineColor,
        ]),
      )
    const firstView = lineColors([labelled('a', 'Tumour'), labelled('b', 'Stroma')])
    const nextView = lineColors([labelled('c', 'Stroma'), labelled('d', 'Tumour')])
    const tumourOnly = lineColors([labelled('e', 'Tumour')])

    expect(nextView).toEqual(firstView)
    expect(tumourOnly.Tumour).toEqual(firstView.Tumour)
  })

  it('builds a bin of a columnar affine grid as a deck.gl polygon', () => {
    const columns = gridCellColumnsFromBatch(fixtureGrid, fixtureGridCellBatch)

    expect([gridCellAt(columns, 0), gridCellAt(columns, 1)]).toEqual([
      {
        id: 'BC-1',
        gridId: 'grid-16um',
        row: 1,
        col: 0,
        fillColor: [34, 120, 108, 28],
        lineColor: [22, 90, 82, 150],
        bbox: {
          minX: micrometers(4),
          maxX: micrometers(16),
          minY: micrometers(15),
          maxY: micrometers(25),
        },
        polygon: [
          [4, -15, 0],
          [16, -15, 0],
          [16, -25, 0],
          [4, -25, 0],
        ],
      },
      {
        id: 'BC-2',
        gridId: 'grid-16um',
        row: 0,
        col: 1,
        fillColor: [34, 120, 108, 28],
        lineColor: [22, 90, 82, 150],
        bbox: {
          minX: micrometers(16),
          maxX: micrometers(28),
          minY: micrometers(5),
          maxY: micrometers(15),
        },
        polygon: [
          [16, -5, 0],
          [28, -5, 0],
          [28, -15, 0],
          [16, -15, 0],
        ],
      },
    ])
  })

  it('reads Visium HD grid-cell metadata into a bin', () => {
    const columns = gridCellColumnsFromBatch(fixtureGrid, fixtureGridCellBatch, {
      binSizeMicrometers: 16,
      inTissue: new Uint8Array([1, 0]),
      fullresRows: new Float64Array([128, 144]),
      fullresCols: new Float64Array([256, 272]),
    })

    expect([gridCellAt(columns, 0), gridCellAt(columns, 1)]).toEqual([
      expect.objectContaining({
        id: 'BC-1',
        binSizeMicrometers: 16,
        inTissue: true,
        fullresRow: 128,
        fullresCol: 256,
      }),
      expect.objectContaining({
        id: 'BC-2',
        binSizeMicrometers: 16,
        inTissue: false,
        fullresRow: 144,
        fullresCol: 272,
      }),
    ])
  })
})

function fixtureGridPacking(styler: GridCellStyler | null = null): GridCellPacking {
  const selection = gridCellRenderSelection(
    gridCellColumnsFromBatch(fixtureGrid, fixtureGridCellBatch),
  )

  return packGridCells(
    selection,
    packGridCellCenters(selection),
    packGridCellColors(selection, styler),
    styler,
  )
}

function fixtureGridLayer(layers: ReturnType<typeof createOverviewLayers>) {
  const gridLayer = layers.find(
    (layer) => layer instanceof GridBinLayer && layer.id === 'spatial-grid-cells',
  )

  if (!(gridLayer instanceof GridBinLayer)) {
    throw new Error('Expected grid cells to render as GridBinLayer.')
  }

  return gridLayer
}

function packedAttribute(layer: GridBinLayer, name: string): Uint8Array | Float64Array {
  const data = layer.props.data as unknown as {
    readonly attributes: Readonly<Record<string, { readonly value: Uint8Array }>>
  }
  const attribute = data.attributes[name]

  if (attribute === undefined) {
    throw new Error(`Expected a packed ${name} attribute.`)
  }

  return attribute.value
}

const fixtureGrid: SpatialGrid = {
  id: 'grid-16um',
  binSizeMicrometers: micrometers(16),
  basis: {
    origin: { x: micrometers(10), y: micrometers(10) },
    rowStep: { x: micrometers(0), y: micrometers(10) },
    colStep: { x: micrometers(12), y: micrometers(0) },
  },
}

const fixtureGridCellBatch: GridCellBatch = {
  kind: 'grid-cells',
  gridId: 'grid-16um',
  ids: ['BC-1', 'BC-2'],
  rows: new Int32Array([1, 0]),
  cols: new Int32Array([0, 1]),
}
