import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  testAnnotationsSectionModel,
  testCellsSectionModel,
  testImageSectionModel,
  testSegmentRegionModel,
  testTranscriptsSectionModel,
} from '../../test/sectionModels'
import {
  cellsSummary,
  imageSummary,
  annotationsSummary,
  transcriptsSummary,
  useLayerPanelModel,
  type LayerPanelModelInput,
} from './layerPanelModel'

function input(overrides: Partial<LayerPanelModelInput> = {}): LayerPanelModelInput {
  return {
    annotations: testAnnotationsSectionModel(),
    appendDebugEvent: vi.fn(),
    capabilities: { cells: true, geometricAnnotations: true, transcripts: true },
    cells: testCellsSectionModel(),
    elementNoun: 'cells',
    image: testImageSectionModel(),
    imageAvailable: true,
    layerVisibility: { image: true, cells: true, annotations: true },
    loadingAreas: new Set(),
    setLayerVisibility: vi.fn(),
    transcripts: testTranscriptsSectionModel(),
    ...overrides,
  }
}

describe('layer section summaries', () => {
  it('describes the image by channels, z plane and custom layers', () => {
    expect(imageSummary(testImageSectionModel(), false)).toBe('No image')
    expect(imageSummary(testImageSectionModel({ opacity: 0.8 }), true)).toBe('80%')
    expect(
      imageSummary(
        testImageSectionModel({
          channelSettings: [
            {
              id: 'a',
              enabled: true,
              color: [0, 0, 255],
              contrastMin: 0,
              contrastMax: 1,
            },
            {
              id: 'b',
              enabled: false,
              color: [0, 255, 0],
              contrastMin: 0,
              contrastMax: 1,
            },
          ],
          zStack: { sizeZ: 15, zPlane: 7, micrometersPerPlane: 3 },
          customLayers: { layers: [{ id: 'x' } as never] },
        }),
        true,
      ),
    ).toBe('1 of 2 channels · z 8 of 15 · +1 layer')
    // The time point being opened, as for z.
    expect(
      imageSummary(
        testImageSectionModel({
          timeSeries: { sizeT: 40, timePoint: 21 },
          requestedTimePoint: 22,
        }),
        true,
      ),
    ).toBe('t 23 of 40')
    expect(
      imageSummary(
        testImageSectionModel({
          positions: { sizeP: 25, position: 9 },
          timeSeries: { sizeT: 107, timePoint: 99 },
        }),
        true,
      ),
    ).toBe('position 10 of 25 · t 100 of 107')
    expect(
      imageSummary(
        testImageSectionModel({
          positions: {
            sizeP: 15,
            position: 0,
            noun: { singular: 'tile', plural: 'tiles' },
          },
          zStack: { sizeZ: 5, zPlane: 2 },
        }),
        true,
      ),
    ).toBe('tile 1 of 15 · z 3 of 5')
  })

  it('says what colours the cells', () => {
    const annotations = testAnnotationsSectionModel({
      sets: {
        selectedGroupId: 'analysis:0',
        groupOptions: [{ id: 'analysis:0', label: 'graphclust' } as never],
      },
    })

    expect(cellsSummary(testCellsSectionModel(), annotations)).toBe('Transcript count')
    expect(
      cellsSummary(
        testCellsSectionModel({
          colour: { mode: 'gene-expression' },
          genes: { selected: ['SNAP25'] },
        }),
        annotations,
      ),
    ).toBe('SNAP25')
    expect(
      cellsSummary(
        testCellsSectionModel({
          colour: { mode: 'gene-expression' },
          genes: { selected: ['A', 'B', 'C', 'D'] },
        }),
        annotations,
      ),
    ).toBe('4 genes')
    expect(
      cellsSummary(
        testCellsSectionModel({ colour: { mode: 'annotations' } }),
        annotations,
      ),
    ).toBe('graphclust')
    expect(
      cellsSummary(
        testCellsSectionModel({
          colour: {
            mode: 'metadata',
            metadataTracks: [
              {
                id: 'metadata:confidence',
                label: 'confidence',
                values: [],
                cellCount: 0,
                min: 0,
                max: 1,
              },
            ],
          },
        }),
        annotations,
      ),
    ).toBe('confidence')
  })

  it('names the transcript genes and whether points or density show', () => {
    expect(transcriptsSummary(testTranscriptsSectionModel())).toBe('Off')
    expect(
      transcriptsSummary(
        testTranscriptsSectionModel({
          show: true,
          features: { filterMode: 'selected', selected: ['SNAP25'] },
          layerState: {
            status: 'aggregate',
            message: '',
            source: 'native-zarr',
            mode: 'density',
            bins: [],
            featureNames: ['SNAP25'],
            visibleTranscriptEstimate: 0,
          },
        }),
      ),
    ).toBe('SNAP25 · density')
    expect(
      transcriptsSummary(
        testTranscriptsSectionModel({
          show: true,
          layerState: {
            status: 'ready',
            url: 'https://example.test/output',
            points: [],
            groups: [],
            visibleTranscriptEstimate: 0,
            hitPointLimit: false,
          } as never,
        }),
      ),
    ).toBe('All features · points')
  })

  it('counts selections and shapes', () => {
    function summary(model: ReturnType<typeof testAnnotationsSectionModel>): string {
      return annotationsSummary(model.selections, model.shapes)
    }

    expect(summary(testAnnotationsSectionModel())).toBe('No selections')
    expect(
      summary(testAnnotationsSectionModel({ selections: { available: false } })),
    ).toBe('No shapes')
    expect(
      summary(
        testAnnotationsSectionModel({ shapes: { shapes: [{ id: 'a' } as never] } }),
      ),
    ).toBe('1 shape')
    expect(
      summary(
        testAnnotationsSectionModel({
          selections: { selections: [{ id: 'a' }, { id: 'b' }] as never },
          shapes: { shapes: [{ id: 'a' } as never] },
        }),
      ),
    ).toBe('2 selections · 1 shape')
  })
})

describe('useLayerPanelModel', () => {
  it('lists the sections the platform has, titled for its elements', () => {
    const xenium = renderHook(() => useLayerPanelModel(input()))
    const visiumHd = renderHook(() =>
      useLayerPanelModel(
        input({
          elementNoun: 'bins',
          capabilities: { cells: true, geometricAnnotations: true, transcripts: false },
        }),
      ),
    )
    const image = renderHook(() =>
      useLayerPanelModel(
        input({
          capabilities: { cells: false, geometricAnnotations: true, transcripts: false },
        }),
      ),
    )

    expect(xenium.result.current.sections.map((section) => section.title)).toEqual([
      'Image',
      'Cells',
      'Transcripts',
      'Annotations',
    ])
    expect(visiumHd.result.current.sections.map((section) => section.title)).toEqual([
      'Image',
      'Bins',
      'Annotations',
    ])
    expect(image.result.current.sections.map((section) => section.id)).toEqual([
      'image',
      'annotations',
    ])
  })

  it('hides and shows layers, and logs it', () => {
    const options = input()
    const { result } = renderHook(() => useLayerPanelModel(options))
    const cells = result.current.sections.find((section) => section.id === 'cells')

    cells?.onVisibleChange(false)

    const update = vi.mocked(options.setLayerVisibility).mock.calls[0]?.[0]
    expect(typeof update === 'function' && update(options.layerVisibility)).toEqual({
      image: true,
      cells: false,
      annotations: true,
    })
    expect(options.appendDebugEvent).toHaveBeenCalledWith('Cells hidden', {
      coalesceKey: 'layer-visible:cells',
    })
  })

  it('ties the transcripts checkbox to Show transcripts', () => {
    const transcripts = testTranscriptsSectionModel({ show: true, loadEnabled: false })
    const { result } = renderHook(() =>
      useLayerPanelModel(input({ transcripts, loadingAreas: new Set(['transcripts']) })),
    )
    const header = result.current.sections.find((section) => section.id === 'transcripts')

    header?.onVisibleChange(false)

    expect(header).toMatchObject({
      visible: true,
      visibilityDisabled: true,
      loading: true,
    })
    expect(transcripts.onShowChange).toHaveBeenCalledWith(false)
  })

  // A run's header was ticked with no preview to show (a11y-ui review
  // ISS-192).
  it("ticks a run's Segmentation header only while its preview shows", () => {
    const header = (segmentRegion: ReturnType<typeof testSegmentRegionModel>) =>
      renderHook(() =>
        useLayerPanelModel(
          input({
            capabilities: {
              cells: true,
              geometricAnnotations: true,
              transcripts: true,
              segmentRegion: true,
            },
            segmentRegion,
          }),
        ),
      ).result.current.sections.find((section) => section.id === 'segmentation')
    const result = {
      cellCount: 25,
      previewLabel: 'Cellpose-SAM preview',
      summary: '',
      stale: false,
      updating: false,
    }

    expect(header(testSegmentRegionModel())).toMatchObject({
      visible: false,
      visibilityDisabled: true,
      summary: 'No preview',
    })
    expect(header(testSegmentRegionModel({ result }))).toMatchObject({
      visible: true,
      visibilityDisabled: false,
      summary: '25 cells',
    })
    expect(header(testSegmentRegionModel({ result, previewShown: false }))).toMatchObject(
      { visible: false, summary: 'Hidden' },
    )
  })
})
