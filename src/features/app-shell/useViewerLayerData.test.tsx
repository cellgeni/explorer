import { render, renderHook } from '@testing-library/react'
import * as React from 'react'
import { describe, expect, it } from 'vitest'
import { asCellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import type { GeneExpressionBatch, SpatialElement } from '../../datasets/spatialDataset'
import type { OverviewCellDatum } from '../../rendering/deckLayers'
import {
  gridCellColumnsFixture,
  squareGridBasis,
} from '../../test/gridCellColumnsFixture'
import {
  geneExpressionBatchScaleKey,
  geneExpressionScaleKeyFor,
} from '../genes/geneControlsModel'
import { useViewerLayerData } from './useViewerLayerData'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { MorphologyChannelSetting } from '../morphology/morphologyChannels'
import type { TiffPyramidLoader } from '../../tiff/loader'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import type { TranscriptCapabilityState } from '../transcripts/transcriptLayerModel'

const overviewCells: readonly OverviewCellDatum[] = [
  {
    id: 'aaaaaaaa-1',
    position: [5, -5, 0],
    radiusPixels: 1,
    fillColor: [0, 0, 0],
    transcriptCount: 4,
  },
]

const expressionBatch: GeneExpressionBatch = {
  elements: [
    {
      id: asCellId('aaaaaaaa-1'),
      position: { x: micrometers(5), y: micrometers(5) },
      count: 3,
    },
  ],
  genes: ['Actb'],
  population: 'all',
  maxCount: 3,
}

const ZARR_GRID_CAPABILITY_STATE: TranscriptCapabilityState<StructuredLoadError> = {
  status: 'ready',
  url: 'https://example.test/output',
  capabilities: {
    rawParquet: true,
    nativeZarr: true,
    nativeZarrGridCounts: {
      level: 0,
      tileSizeMicrometers: 50,
      gridKeys: ['0,0'],
      transcriptCounts: [25_000],
    },
  },
}

type Result = ReturnType<typeof useViewerLayerData>
type ViewerLayerOptions = Parameters<typeof useViewerLayerData>[0]
let result: Result

function Probe({ onReady }: { readonly onReady: (nextResult: Result) => void }) {
  const nextResult = useViewerLayerData(viewerLayerOptions())

  React.useEffect(() => {
    onReady(nextResult)
  })

  return null
}

describe('useViewerLayerData', () => {
  it('derives annotation, expression, extent, and transcript view data', () => {
    render(
      <Probe
        onReady={(nextResult) => {
          result = nextResult
        }}
      />,
    )

    expect(result.activeAnnotationStyleColors).toHaveLength(1)
    expect(result.annotationStyleColors[0]).toMatchObject({
      id: 'a',
      label: 'Astrocytes',
    })
    expect(result.viewerObservationColorMode).toBe('annotations')
    expect(result.styledGeneExpressionElements).toHaveLength(1)
    expect(result.geneExpressionScaleMax).toBeGreaterThan(0)
    expect(result.overviewExtent).not.toBeNull()
    expect(result.visibleTranscriptEstimate).toBe(4)
  })

  it.each([
    [true, 'annotations'],
    [false, 'transcript-count'],
  ] as const)(
    'with every class unchecked and the set shown %s, colours by %s',
    (annotationSetShown, mode) => {
      function HiddenClassesProbe({
        onReady,
      }: {
        readonly onReady: (nextResult: Result) => void
      }) {
        const nextResult = useViewerLayerData(
          viewerLayerOptions({
            annotations: {
              annotationState: {
                status: 'ready',
                url: 'https://example.test/output',
                annotations: [],
              },
              annotationSetShown,
            },
          }),
        )

        React.useEffect(() => {
          onReady(nextResult)
        })

        return null
      }

      render(
        <HiddenClassesProbe
          onReady={(nextResult) => {
            result = nextResult
          }}
        />,
      )

      expect(result.viewerObservationColorMode).toBe(mode)
    },
  )

  it('tops the Gene scale at the range percentile, keeping a higher top seen at it', () => {
    // 100 cells scoring 1 to 100.
    const batch: GeneExpressionBatch = {
      elements: Array.from({ length: 100 }, (_value, index) => ({
        id: asCellId(`aaaaaaaa-${index + 1}`),
        position: { x: micrometers(index), y: micrometers(0) },
        count: index + 1,
      })),
      genes: ['Actb'],
      population: 'all',
      maxCount: 100,
    }
    const key = geneExpressionScaleKeyFor('https://example.test/output', 'sum', ['Actb'])
    const p95 = { min: null, max: { percentile: 95 } }
    const scale = (geneExpression: Partial<ViewerLayerOptions['geneExpression']>) => {
      const { result } = renderHook(() =>
        useViewerLayerData(
          viewerLayerOptions({
            geneExpression: { geneExpressionBatch: batch, ...geneExpression },
          }),
        ),
      )
      const {
        geneExpressionAutoScaleMax,
        geneExpressionHighestScore,
        geneExpressionScaleMax,
      } = result.current
      return {
        geneExpressionAutoScaleMax,
        geneExpressionHighestScore,
        geneExpressionScaleMax,
      }
    }

    expect(scale({})).toEqual({
      geneExpressionAutoScaleMax: 99,
      geneExpressionHighestScore: 100,
      geneExpressionScaleMax: 99,
    })
    expect(scale({ geneExpressionScaleRange: p95 })).toEqual({
      geneExpressionAutoScaleMax: 95,
      geneExpressionHighestScore: 100,
      geneExpressionScaleMax: 95,
    })
    // A higher top seen before at the 95th counts; one seen at the 99th does not.
    expect(
      scale({
        geneExpressionScaleRange: p95,
        geneExpressionScaleDomain: { key, percentile: 95, top: 120, highest: 130 },
      }),
    ).toMatchObject({ geneExpressionScaleMax: 120, geneExpressionHighestScore: 130 })
    expect(
      scale({
        geneExpressionScaleRange: p95,
        geneExpressionScaleDomain: { key, percentile: 99, top: 120, highest: 130 },
      }),
    ).toMatchObject({ geneExpressionScaleMax: 95, geneExpressionHighestScore: 100 })

    // Visium HD: a top seen for 16 µm bins does not carry over to 2 µm bins,
    // and comes back with them.
    const binned = (binSizeMicrometers: number) => ({
      ...batch,
      elements: batch.elements.map((element) => ({ ...element, binSizeMicrometers })),
    })
    const seen16 = {
      key: geneExpressionBatchScaleKey(key, binned(16)),
      percentile: 99,
      top: 6_400,
      highest: 6_400,
    }
    expect(
      scale({ geneExpressionBatch: binned(2), geneExpressionScaleDomain: seen16 }),
    ).toMatchObject({ geneExpressionScaleMax: 99, geneExpressionHighestScore: 100 })
    expect(
      scale({ geneExpressionBatch: binned(16), geneExpressionScaleDomain: seen16 }),
    ).toMatchObject({ geneExpressionScaleMax: 6_400 })
  })

  it('estimates visible transcripts from transcripts.zarr.zip grid counts once read', () => {
    function EstimateProbe({
      onReady,
    }: {
      readonly onReady: (nextResult: Result) => void
    }) {
      const nextResult = useViewerLayerData(
        viewerLayerOptions({
          transcripts: { transcriptCapabilityState: ZARR_GRID_CAPABILITY_STATE },
        }),
      )

      React.useEffect(() => {
        onReady(nextResult)
      })

      return null
    }

    render(
      <EstimateProbe
        onReady={(nextResult) => {
          result = nextResult
        }}
      />,
    )

    // The 10 µm view is 4% of the 50 µm tile, but holds the tile's only cell,
    // so the tile's transcripts count as in view.
    expect(result.visibleTranscriptEstimate).toBe(25_000)
  })

  it('activates metadata coloring when a selected metadata track exists', () => {
    function MetadataProbe({
      onReady,
    }: {
      readonly onReady: (nextResult: Result) => void
    }) {
      const nextResult = useViewerLayerData(
        viewerLayerOptions({
          annotations: { annotationState: { status: 'idle' } },
          cells: {
            cellMetadataTrack: {
              id: 'metadata:confidence',
              values: [{ cellId: asCellId('aaaaaaaa-1'), value: 0.5 }],
              min: 0,
              max: 1,
            },
            currentViewportBbox: null,
            observationColorMode: 'metadata',
          },
          geneExpression: {
            geneExpressionBatch: null,
            selectedGenes: [],
          },
        }),
      )

      React.useEffect(() => {
        onReady(nextResult)
      })

      return null
    }

    render(
      <MetadataProbe
        onReady={(nextResult) => {
          result = nextResult
        }}
      />,
    )

    expect(result.viewerObservationColorMode).toBe('metadata')
    expect(result.activeCellMetadataTrack?.id).toBe('metadata:confidence')
  })

  it('colours the cells by their Distinct colours once they are found (plan 43)', () => {
    const styledCells = (distinctColorIndices: Uint8Array | null) =>
      renderHook(() =>
        useViewerLayerData(
          viewerLayerOptions({
            annotations: { annotationState: { status: 'idle' } },
            cells: { observationColorMode: 'distinct', distinctColorIndices },
          }),
        ),
      ).result.current

    const found = styledCells(Uint8Array.from([3]))
    expect(found.styledOverviewCells[0]?.fillColor).toEqual([67, 99, 216, 230])
    expect(found.viewerObservationColorMode).toBe('distinct')
    // Until then, or with the colours of other cells, they keep theirs.
    for (const indices of [null, Uint8Array.from([3, 4])]) {
      const waiting = styledCells(indices)
      expect(waiting.styledOverviewCells).toBe(overviewCells)
      expect(waiting.viewerObservationColorMode).toBe('transcript-count')
    }
  })

  it('derives extent from Visium HD grid cells when overview cells are absent', () => {
    // One 16 µm bin from (10, 20) to (26, 36).
    const gridCells = gridCellColumnsFixture([{ id: 'BC-1', row: 0, col: 0 }], {
      basis: squareGridBasis(16, { x: 10, y: 20 }),
    })

    function GridProbe({ onReady }: { readonly onReady: (nextResult: Result) => void }) {
      const nextResult = useViewerLayerData(
        viewerLayerOptions({
          annotations: { annotationState: { status: 'idle' } },
          cells: {
            currentViewportBbox: null,
            gridCells,
            overviewCells: [],
          },
          geneExpression: {
            geneExpressionBatch: null,
            geneExpressionScaleDatasetUrl: 'https://example.test/visium',
            selectedGenes: [],
          },
        }),
      )

      React.useEffect(() => {
        onReady(nextResult)
      })

      return null
    }

    render(
      <GridProbe
        onReady={(nextResult) => {
          result = nextResult
        }}
      />,
    )

    expect(result.overviewExtent).toEqual({
      minX: micrometers(10),
      maxX: micrometers(26),
      minY: micrometers(20),
      maxY: micrometers(36),
    })
  })

  it('preserves annotated nucleus boundary styling in layer data', () => {
    const nucleusBoundaryElements: readonly SpatialElement[] = [
      {
        id: 'nucleus-7',
        geometry: {
          kind: 'polygon',
          rings: [
            [
              { x: micrometers(0), y: micrometers(0) },
              { x: micrometers(4), y: micrometers(0) },
              { x: micrometers(4), y: micrometers(4) },
              { x: micrometers(0), y: micrometers(0) },
            ],
          ],
        },
        metadata: {
          segmentation: {
            kind: 'nucleus',
            annotation: {
              label: 'Nucleus Cluster 4',
              fillColor: '#248f8f',
              lineColor: '#ff8800',
            },
          },
        },
      },
    ]

    function NucleusProbe({
      onReady,
    }: {
      readonly onReady: (nextResult: Result) => void
    }) {
      const nextResult = useViewerLayerData(
        viewerLayerOptions({
          annotations: { annotationState: { status: 'idle' } },
          boundaries: { nucleusBoundaryElements },
          cells: { currentViewportBbox: null },
          geneExpression: {
            geneExpressionBatch: null,
            selectedGenes: [],
          },
        }),
      )

      React.useEffect(() => {
        onReady(nextResult)
      })

      return null
    }

    render(
      <NucleusProbe
        onReady={(nextResult) => {
          result = nextResult
        }}
      />,
    )

    expect(result.nucleusBoundaryLayerData).toEqual([
      expect.objectContaining({
        id: 'nucleus-7',
        annotationLabel: 'Nucleus Cluster 4',
        fillColor: [36, 143, 143, 82],
        lineColor: [255, 136, 0, 210],
      }),
    ])
  })

  it('passes morphology channel alpha rendering metadata to the canvas model', () => {
    const loader = {} as TiffPyramidLoader
    const morphologyChannels: readonly MorphologyImageChannel[] = [
      {
        info: {
          id: 'custom-layer:1:Channel:0:0',
          index: 0,
          name: 'rgb.ome.tif / Red',
          color: [255, 0, 0],
          contrast: { min: 0, max: 255 },
          alphaFromIntensity: false,
        },
        loader,
      },
    ]
    const morphologyChannelSettings: readonly MorphologyChannelSetting[] = [
      {
        id: 'custom-layer:1:Channel:0:0',
        enabled: true,
        color: [255, 0, 0],
        contrastMin: 0,
        contrastMax: 255,
      },
    ]

    function MorphologyProbe({
      onReady,
    }: {
      readonly onReady: (nextResult: Result) => void
    }) {
      const nextResult = useViewerLayerData(
        viewerLayerOptions({
          annotations: { annotationState: { status: 'idle' } },
          cells: { currentViewportBbox: null },
          geneExpression: {
            geneExpressionBatch: null,
            selectedGenes: [],
          },
          morphology: {
            morphologyChannelOpacities: new Map([['custom-layer:1:Channel:0:0', 0.35]]),
            morphologyChannelSettings,
            morphologyChannels,
          },
        }),
      )

      React.useEffect(() => {
        onReady(nextResult)
      })

      return null
    }

    render(
      <MorphologyProbe
        onReady={(nextResult) => {
          result = nextResult
        }}
      />,
    )

    expect(result.morphologyCanvasChannels[0]).toMatchObject({
      id: 'custom-layer:1:Channel:0:0',
      enabled: true,
      opacity: 0.35,
      alphaFromIntensity: false,
    })
  })
})

function viewerLayerOptions({
  annotations = {},
  boundaries = {},
  cells = {},
  geneExpression = {},
  morphology = {},
  transcripts = {},
}: {
  readonly annotations?: Partial<ViewerLayerOptions['annotations']>
  readonly boundaries?: Partial<ViewerLayerOptions['boundaries']>
  readonly cells?: Partial<ViewerLayerOptions['cells']>
  readonly geneExpression?: Partial<ViewerLayerOptions['geneExpression']>
  readonly morphology?: Partial<ViewerLayerOptions['morphology']>
  readonly transcripts?: Partial<ViewerLayerOptions['transcripts']>
} = {}): ViewerLayerOptions {
  return {
    annotations: {
      annotationColors: {},
      annotationState: {
        status: 'ready',
        url: 'https://example.test/output',
        annotations: [
          { id: 'a', label: 'Astrocytes', cellIds: [asCellId('aaaaaaaa-1')] },
        ],
      },
      annotationSetShown: true,
      ...annotations,
    },
    boundaries: {
      boundaryElements: [],
      ...boundaries,
    },
    cells: {
      cellMetadataTrack: null,
      currentViewportBbox: {
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(10),
        maxY: micrometers(10),
      },
      observationColorMode: 'annotations',
      overviewCells,
      ...cells,
    },
    geneExpression: {
      geneExpressionBatch: expressionBatch,
      geneExpressionColorScale: 'plasma',
      geneExpressionScaleDatasetUrl: 'https://example.test/output',
      geneExpressionScaleDomain: { key: '', percentile: 99, top: 0, highest: 0 },
      geneExpressionScoreMode: 'sum',
      selectedGenes: ['Actb'],
      ...geneExpression,
    },
    morphology: {
      morphologyChannelSettings: [],
      morphologyChannels: [],
      morphologyImage: null,
      ...morphology,
    },
    transcripts: {
      transcriptCapabilityState: { status: 'idle' },
      transcriptDensityColorScale: 'thermal',
      transcriptGeneOnly: true,
      transcriptLayerState: { status: 'idle' },
      transcriptMinQv: 20,
      transcriptPointColorMode: 'feature',
      ...transcripts,
    },
  }
}
