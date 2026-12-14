import { afterEach, describe, expect, it } from 'vitest'
import { forgetAccessUrls } from '../utils/urlCredentials'
import {
  forgetS3Sources,
  resolveS3Address,
  resolveS3Path,
  s3ParentOf,
} from '../utils/s3Address'
import {
  formatShareableState,
  linkLeavesOutAccess,
  parseShareableState,
  s3SettingsFromLink,
  withShareableAddresses,
  shareableViewStateKey,
  viewStateToShareable,
} from './shareableState'
import { micrometers } from './coords'

describe('shareableState', () => {
  afterEach(() => {
    forgetAccessUrls()
  })

  it('writes every address without its credentials and reads it back with them in this tab (S1)', () => {
    const secret = 'X-Amz-Signature=fake-signature&X-Amz-Credential=fake'
    const state = {
      collectionUrl: `https://example.invalid/collection.json?${secret}`,
      compareUrls: [
        'https://example.invalid/public.h5ad',
        `https://example.invalid/b.h5ad?sig=fake-signature`,
      ],
      datasetUrl: `https://example.invalid/run.h5ad?${secret}`,
      annotationUrl: 'https://user:fake-password@example.invalid/cells.csv',
      customImageUrls: [`https://example.invalid/image.tif?token=fake-signature`],
      segmentationUrl: `https://example.invalid/masks.tif?${secret}`,
    }
    const hash = formatShareableState(state)

    expect(hash).not.toMatch(/fake/)
    expect(hash).toContain(
      `dataset=${encodeURIComponent('https://example.invalid/run.h5ad')}`,
    )
    expect(parseShareableState(hash)).toMatchObject(state)
    expect(linkLeavesOutAccess(hash)).toBe(true)

    // A link opened in another tab, or after Clear Data, has no credentials.
    forgetAccessUrls()
    expect(parseShareableState(hash)).toMatchObject({
      datasetUrl: 'https://example.invalid/run.h5ad',
      compareUrls: [
        'https://example.invalid/public.h5ad',
        'https://example.invalid/b.h5ad',
      ],
      annotationUrl: 'https://example.invalid/cells.csv',
    })
    expect(linkLeavesOutAccess(hash)).toBe(false)
  })

  it('leaves public addresses as they are', () => {
    const state = {
      datasetUrl: 'https://example.invalid/run.h5ad?version=2',
      compareUrls: ['/data/local.zarr'],
    }
    const hash = formatShareableState(state)

    expect(parseShareableState(hash)).toMatchObject(state)
    expect(linkLeavesOutAccess(hash)).toBe(false)
    expect(withShareableAddresses(hash)).toBe(hash)
  })

  it("takes the credentials out of an opening link's addresses only", () => {
    const raw = `#xv=2&dataset=${encodeURIComponent('https://example.invalid/a.h5ad?sig=fake')}&genes=Sig`

    expect(withShareableAddresses(raw)).toBe(
      `#xv=2&dataset=${encodeURIComponent('https://example.invalid/a.h5ad')}&genes=Sig`,
    )
    expect(withShareableAddresses('?dataset=https://example.invalid/a.h5ad')).toBe(
      '?dataset=https://example.invalid/a.h5ad',
    )
  })

  it('round-trips an imported segmentation', () => {
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/slide.ndpi',
      segmentationUrl: 'https://example.test/get?id=3',
      segmentationFormat: 'wkt',
      segmentationUnits: 'micrometers',
    })

    expect(hash).toContain('segmentation=https')
    expect(parseShareableState(hash)).toMatchObject({
      segmentationUrl: 'https://example.test/get?id=3',
      segmentationFormat: 'wkt',
      segmentationUnits: 'micrometers',
    })
    expect(
      parseShareableState(formatShareableState({ segmentationFormat: 'wkt' })),
    ).not.toHaveProperty('segmentationFormat')
  })

  it('round-trips the level a segmentation’s cells were measured at', () => {
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/tonsil.qptiff',
      segmentationUrl: 'https://example.test/cells.geoparquet',
      segmentationCellsLevel: 1,
    })

    expect(hash).toContain('cells=1')
    expect(parseShareableState(hash)).toMatchObject({ segmentationCellsLevel: 1 })
    expect(
      parseShareableState('#segmentation=https://example.test/a.geojson'),
    ).not.toHaveProperty('segmentationCellsLevel')
    // No level, or one that is not a level, measures nothing.
    for (const value of ['', '-1', 'x']) {
      expect(
        parseShareableState(
          `#segmentation=https://example.test/a.geojson&cells=${value}`,
        ),
      ).not.toHaveProperty('segmentationCellsLevel')
    }
    // Without a segmentation there are no cells to measure.
    expect(
      formatShareableState({
        datasetUrl: 'https://example.test/a.tif',
        segmentationCellsLevel: 1,
      }),
    ).not.toContain('cells=')
  })

  it("round-trips the dataset's chosen reader, only with the dataset", () => {
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/records/7/content',
      datasetReader: 'h5ad',
    })

    expect(hash).toContain('&reader=h5ad')
    expect(parseShareableState(hash)).toMatchObject({
      datasetUrl: 'https://example.test/records/7/content',
      datasetReader: 'h5ad',
    })
    expect(parseShareableState('?dataset=x&reader=image')).toMatchObject({
      datasetReader: 'image',
    })
    expect(
      parseShareableState(formatShareableState({ datasetReader: 'h5ad' })),
    ).not.toHaveProperty('datasetReader')
  })

  it('round-trips dataset, genes, view, ROI, and controls', () => {
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/output',
      annotationUrl: 'https://example.test/annotations/manual.csv',
      customImageUrls: [
        'https://example.test/images/he.ome.tif',
        'https://example.test/images/if.ome.tif',
      ],
      customImageOpacities: [0.35, 0.8],
      selectedGenes: ['Actb', 'Gad1'],
      viewState: { target: [12.3456, 78.9123, 0], zoom: 1.23456 },
      roiSelection: {
        kind: 'box',
        bbox: {
          minX: micrometers(1),
          minY: micrometers(2),
          maxX: micrometers(3),
          maxY: micrometers(4),
        },
      },
      activeTab: 'genes',
      geneExpressionColorScale: 'plasma',
      geneExpressionScaleRange: ',12.5',
      geneExpressionScoreMode: 'sum',
      geneExpressionDetailMode: 'auto',
      observationColorMode: 'transcript-count',
      cellMetadataTrackId: 'h5ad:n-genes',
      coordinateUnit: 'px',
      measurementUnit: 'um',
      shouldLoadMorphology: true,
      boundaryCellLimit: 2500,
      simplifyOutlines: false,
      imageOpacity: 0.45,
      cellFillOpacity: 0.7,
      cellPointScale: 1.5,
      showCellBoundaries: false,
      showNucleusBoundaries: true,
      showHoverTooltips: false,
      showMinimap: false,
      showAxes: true,
      showLegend: false,
      showNavigation: false,
      showScaleBar: false,
      cellBoundaryOpacity: 0.35,
      morphologyEnabledChannelIds: ['Channel:1', 'Channel:3'],
      morphologyZPlane: 7,
      transcriptOverlay: true,
      transcriptDetailMode: 'exact',
      transcriptMinQv: 25,
      transcriptGeneOnly: true,
      transcriptFeatureFilterMode: 'selected',
      transcriptDensityColorScale: 'viridis',
      transcriptPointColorMode: 'quality',
      transcriptExactPointLimit: 75_000,
      transcriptOpacity: 0.75,
      transcriptPointSize: 3,
      magicLensScope: 'cursor',
      magicLensActive: true,
      magicLensRadiusMicrometers: 120,
    })

    const state = parseShareableState(hash)

    expect(state.datasetUrl).toBe('https://example.test/output')
    expect(state.annotationUrl).toBe('https://example.test/annotations/manual.csv')
    expect(state.customImageUrls).toEqual([
      'https://example.test/images/he.ome.tif',
      'https://example.test/images/if.ome.tif',
    ])
    expect(state.customImageOpacities).toEqual([0.35, 0.8])
    expect(state.selectedGenes).toEqual(['Actb', 'Gad1'])
    expect(state.viewState).toEqual({ target: [12.346, 78.912, 0], zoom: 1.235 })
    expect(state.roiSelection?.kind).toBe('box')
    expect(state.activeTab).toBe('genes')
    expect(state.geneExpressionColorScale).toBe('plasma')
    expect(state.geneExpressionScaleRange).toBe(',12.5')
    expect(state.cellMetadataTrackId).toBe('h5ad:n-genes')
    expect(state.coordinateUnit).toBe('px')
    expect(state.measurementUnit).toBe('um')
    expect(state.shouldLoadMorphology).toBe(true)
    expect(state.boundaryCellLimit).toBe(2500)
    expect(state.simplifyOutlines).toBe(false)
    expect(hash).toContain('simplifyOutlines=0')
    expect(state.imageOpacity).toBe(0.45)
    expect(state.cellFillOpacity).toBe(0.7)
    expect(state.cellPointScale).toBe(1.5)
    expect(state.showCellBoundaries).toBe(false)
    expect(state.showNucleusBoundaries).toBe(true)
    expect(state.showHoverTooltips).toBe(false)
    expect(state.showMinimap).toBe(false)
    expect(state.showAxes).toBe(true)
    expect(state.showLegend).toBe(false)
    expect(state.showNavigation).toBe(false)
    expect(state.showScaleBar).toBe(false)
    expect(state.cellBoundaryOpacity).toBe(0.35)
    expect(state.morphologyEnabledChannelIds).toEqual(['Channel:1', 'Channel:3'])
    expect(state.morphologyZPlane).toBe(7)
    expect(state.transcriptOverlay).toBe(true)
    expect(state.transcriptDetailMode).toBe('exact')
    expect(state.transcriptMinQv).toBe(25)
    expect(state.transcriptGeneOnly).toBe(true)
    expect(state.transcriptFeatureFilterMode).toBe('selected')
    expect(state.transcriptDensityColorScale).toBe('viridis')
    expect(state.transcriptPointColorMode).toBe('quality')
    expect(state.transcriptExactPointLimit).toBe(75_000)
    expect(state.transcriptOpacity).toBe(0.75)
    expect(state.transcriptPointSize).toBe(3)
    expect(state.magicLensScope).toBe('cursor')
    expect(state.magicLensActive).toBe(true)
    expect(state.magicLensRadiusMicrometers).toBe(120)
  })

  it('round-trips all morphology channels disabled', () => {
    const hash = formatShareableState({
      morphologyEnabledChannelIds: [],
    })

    expect(hash).toContain('channels=')
    expect(parseShareableState(hash).morphologyEnabledChannelIds).toEqual([])
  })

  it('round-trips changed channel colours by channel ID', () => {
    const hash = formatShareableState({
      morphologyChannelColors: { 'Channel:0': [255, 0, 255], 'a,b': [32, 166, 122] },
    })

    expect(new URLSearchParams(hash.slice(1)).get('channelColors')).toBe(
      'Channel:0:ff00ff,a%2Cb:20a67a',
    )
    expect(parseShareableState(hash).morphologyChannelColors).toEqual({
      'Channel:0': [255, 0, 255],
      'a,b': [32, 166, 122],
    })
    expect(formatShareableState({ morphologyChannelColors: {} })).not.toContain(
      'channelColors',
    )
    // Malformed entries are skipped.
    expect(
      parseShareableState('#channelColors=Channel:1:00FF00,ff0000,Channel:2:red,:abcdef')
        .morphologyChannelColors,
    ).toEqual({ 'Channel:1': [0, 255, 0] })
    expect(parseShareableState('#channelColors=red')).not.toHaveProperty(
      'morphologyChannelColors',
    )
  })

  it('round-trips no custom image layers, in place of a manifest’s', () => {
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/output',
      customImageUrls: [],
    })

    expect(new URLSearchParams(hash.slice(1)).getAll('customImageUrl')).toEqual([''])
    expect(parseShareableState(hash).customImageUrls).toEqual([])
    expect(
      parseShareableState('#xv=2&dataset=https%3A%2F%2Fexample.test%2Foutput')
        .customImageUrls,
    ).toBeUndefined()
  })

  it('round-trips each custom image layer’s z plane, empty for a layer at its default', () => {
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/output',
      customImageUrls: [
        'https://example.test/images/he.ome.tif',
        'https://example.test/images/stack.ome.zarr',
        'https://example.test/images/if.ome.tif',
      ],
      customImageZPlanes: [null, 4, null],
    })
    const params = new URLSearchParams(hash.slice(1))

    // The trailing default needs no entry.
    expect(params.getAll('customImageZ')).toEqual(['', '4'])
    expect(parseShareableState(hash).customImageZPlanes).toEqual([null, 4])
    expect(parseShareableState(hash).customImageUrls).toHaveLength(3)

    // Plane 0 is a plane, not a default.
    expect(
      parseShareableState(
        formatShareableState({ customImageUrls: ['x'], customImageZPlanes: [0] }),
      ).customImageZPlanes,
    ).toEqual([0])
  })

  it('round-trips each custom image layer’s time point as its z plane (plan 28)', () => {
    const hash = formatShareableState({
      customImageUrls: ['https://example.test/a.ome.zarr', 'https://example.test/b.nd2'],
      customImageZPlanes: [3, null],
      customImageTimePoints: [null, 0],
    })
    const params = new URLSearchParams(hash.slice(1))

    expect(params.getAll('customImageZ')).toEqual(['3'])
    expect(params.getAll('customImageT')).toEqual(['', '0'])
    expect(parseShareableState(hash)).toMatchObject({
      customImageZPlanes: [3],
      customImageTimePoints: [null, 0],
    })
    expect(
      formatShareableState({ customImageUrls: ['x'], customImageTimePoints: [null] }),
    ).not.toContain('customImageT')
  })

  it('writes no z plane for custom image layers that are all at their defaults', () => {
    const hash = formatShareableState({
      customImageUrls: ['https://example.test/images/he.ome.tif'],
      customImageZPlanes: [null],
    })

    expect(hash).not.toContain('customImageZ')
    expect(parseShareableState(hash).customImageZPlanes).toBeUndefined()
    expect(
      parseShareableState('#customImageUrl=https%3A%2F%2Fexample.test%2Fa.tif')
        .customImageZPlanes,
    ).toBeUndefined()
  })

  it('keeps a custom image layer’s z plane at its position, and skips a malformed one', () => {
    expect(
      parseShareableState('#customImageZ=&customImageZ=-1&customImageZ=x&customImageZ=7')
        .customImageZPlanes,
    ).toEqual([null, null, null, 7])
    expect(parseShareableState('#customImageZ=&customImageZ=1.5')).not.toHaveProperty(
      'customImageZPlanes',
    )
  })

  it('round-trips the Visium image, library, and off-tissue choice', () => {
    const hash = formatShareableState({
      visiumImage: 'lowres',
      visiumLibrary: 'V1_Mouse Brain',
      visiumOffTissue: true,
    })

    expect(hash).toContain('vimg=lowres')
    expect(hash).toContain('vlib=V1_Mouse+Brain')
    expect(hash).toContain('voff=1')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      visiumImage: 'lowres',
      visiumLibrary: 'V1_Mouse Brain',
      visiumOffTissue: true,
    })
    expect(parseShareableState('#voff=0').visiumOffTissue).toBe(false)
  })

  it('round-trips a section of an AnnData table, and the table split', () => {
    const table = 'https://example.test/ef6/aligned.h5ad'
    const hash = formatShareableState({
      collectionUrl: `${table}#obs.section`,
      datasetUrl: `${table}#obs.section=section%2001`,
    })

    expect(hash).not.toMatch(/h5ad#/)
    expect(parseShareableState(hash)).toMatchObject({
      collectionUrl: `${table}#obs.section`,
      datasetUrl: `${table}#obs.section=section%2001`,
    })
  })

  it('round-trips the collection ahead of the dataset', () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/studies/injury/collection.json',
      datasetUrl: 'https://example.test/studies/injury/sham-a.zarr',
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fstudies%2Finjury%2Fcollection.json&dataset=https%3A%2F%2Fexample.test%2Fstudies%2Finjury%2Fsham-a.zarr',
    )
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      collectionUrl: 'https://example.test/studies/injury/collection.json',
      datasetUrl: 'https://example.test/studies/injury/sham-a.zarr',
    })
    expect(parseShareableState('?collection=https://example.test/c.json')).toEqual({
      collectionUrl: 'https://example.test/c.json',
    })
  })

  it("round-trips the collection bar's view after the collection", () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/c.json',
      collectionView: 'grid',
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&collectionView=grid',
    )
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      collectionUrl: 'https://example.test/c.json',
      collectionView: 'grid',
    })
  })

  it("round-trips the collection bar's order of its datasets", () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/c.json',
      collectionOrder: 'expression',
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&collectionOrder=expression',
    )
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      collectionUrl: 'https://example.test/c.json',
      collectionOrder: 'expression',
    })
    // The order follows the view, before the preview width.
    expect(
      formatShareableState({
        collectionUrl: 'https://example.test/c.json',
        collectionView: 'grid',
        collectionOrder: 'expression',
        collectionPreviewSize: 320,
      }),
    ).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&collectionView=grid&collectionOrder=expression&collectionPreviewSize=320',
    )
    expect(
      formatShareableState({ collectionUrl: 'https://example.test/c.json' }),
    ).not.toContain('collectionOrder')
    expect(parseShareableState('#collectionOrder=')).toEqual({})
  })

  it('round-trips whether the previews of images take the main view’s contrast', () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/c.json',
      collectionOrder: 'expression',
      collectionContrast: 'main',
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&collectionOrder=expression&collectionContrast=main',
    )
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      collectionUrl: 'https://example.test/c.json',
      collectionOrder: 'expression',
      collectionContrast: 'main',
    })
    expect(parseShareableState('#collectionContrast=')).toEqual({})
  })

  it("round-trips the collection grid's preview width", () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/c.json',
      collectionView: 'grid',
      collectionPreviewSize: 320,
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&collectionView=grid&collectionPreviewSize=320',
    )
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      collectionUrl: 'https://example.test/c.json',
      collectionView: 'grid',
      collectionPreviewSize: 320,
    })
    expect(parseShareableState('#collectionPreviewSize=big')).toEqual({})
  })

  it('round-trips the sections shown side by side, in order', () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/c.json',
      datasetUrl: 'https://example.test/s1.zarr',
      compareUrls: ['https://example.test/s3.zarr', 'https://example.test/s2.zarr'],
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&compare=https%3A%2F%2Fexample.test%2Fs3.zarr&compare=https%3A%2F%2Fexample.test%2Fs2.zarr&dataset=https%3A%2F%2Fexample.test%2Fs1.zarr',
    )
    expect(parseShareableState(hash).compareUrls).toEqual([
      'https://example.test/s3.zarr',
      'https://example.test/s2.zarr',
    ])
  })

  it('round-trips how each section beside follows the main view', () => {
    const hash = formatShareableState({
      compareUrls: [
        'https://example.test/s2.zarr',
        'https://example.test/s3.zarr',
        'https://example.test/s4.zarr',
        'https://example.test/s5.zarr',
      ],
      compareLinks: [
        { linked: true, values: [10.12345, -20, 0.5] },
        null,
        { linked: false },
        { linked: false, values: [100, -50, 2] },
      ],
    })

    expect(new URLSearchParams(hash.slice(1)).getAll('compareLink')).toEqual([
      '1,10.123,-20,0.5',
      '',
      '0',
      '0,100,-50,2',
    ])
    expect(parseShareableState(hash).compareLinks).toEqual([
      { linked: true, values: [10.123, -20, 0.5] },
      null,
      { linked: false },
      { linked: false, values: [100, -50, 2] },
    ])
    // What is not understood keeps its place, as the section's default.
    expect(
      parseShareableState('#compareLink=2&compareLink=1,x,0,0&compareLink=1')
        .compareLinks,
    ).toEqual([null, null, { linked: true }])
  })

  it('round-trips which sections beside draw their cell boundaries', () => {
    const hash = formatShareableState({
      compareUrls: ['https://example.test/s2.zarr', 'https://example.test/s3.zarr'],
      compareBoundaries: [false, true],
    })

    expect(new URLSearchParams(hash.slice(1)).getAll('compareBoundaries')).toEqual([
      '',
      '1',
    ])
    expect(parseShareableState(hash).compareBoundaries).toEqual([false, true])
    // None drawn writes nothing.
    expect(formatShareableState({ compareBoundaries: [false, false] })).not.toContain(
      'compareBoundaries',
    )
    expect(parseShareableState('#compareBoundaries=0').compareBoundaries).toBeUndefined()
  })

  it("round-trips the panels' nucleus boundaries, transcripts and planes", () => {
    const hash = formatShareableState({
      compareUrls: ['https://example.test/s2.zarr', 'https://example.test/s3.zarr'],
      compareNuclei: [true, false],
      compareTranscripts: [false, true],
      comparePlanes: [null, { z: 3, p: 1 }],
    })
    const params = new URLSearchParams(hash.slice(1))

    expect(params.getAll('compareNuclei')).toEqual(['1', ''])
    expect(params.getAll('compareTranscripts')).toEqual(['', '1'])
    expect(params.getAll('comparePlane')).toEqual(['', '3,,1'])
    expect(parseShareableState(hash)).toMatchObject({
      compareNuclei: [true, false],
      compareTranscripts: [false, true],
      comparePlanes: [null, { z: 3, p: 1 }],
    })
    // None set writes nothing, and a part that is not a plane is the image's.
    expect(
      formatShareableState({
        compareNuclei: [false],
        compareTranscripts: [false],
        comparePlanes: [null],
      }),
    ).not.toMatch(/compare/)
    expect(
      parseShareableState('#comparePlane=x,2&comparePlane=-1').comparePlanes,
    ).toEqual([{ t: 2 }, null])
  })

  it('round-trips the annotation set each panel colours its cells by', () => {
    const hash = formatShareableState({
      compareUrls: ['https://example.test/s2.zarr', 'https://example.test/s3.zarr'],
      compareAnnotationSets: ['analysis:cell-state', null],
    })
    const params = new URLSearchParams(hash.slice(1))

    expect(params.getAll('compareGroups')).toEqual(['analysis:cell-state', ''])
    expect(parseShareableState(hash).compareAnnotationSets).toEqual([
      'analysis:cell-state',
      null,
    ])
    // Every panel coloured as the main view writes nothing.
    expect(formatShareableState({ compareAnnotationSets: [null] })).not.toMatch(/compare/)
    expect(
      parseShareableState('#compareGroups=&compareGroups=').compareAnnotationSets,
    ).toBeUndefined()
  })

  it('round-trips each panel’s tool and the selection in its card (plan 30)', () => {
    const box = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(10),
        minY: micrometers(20),
        maxX: micrometers(30.5),
        maxY: micrometers(40),
      },
    }
    const hash = formatShareableState({
      compareUrls: ['https://example.test/s2.zarr', 'https://example.test/s3.zarr'],
      compareTools: [null, 'lasso'],
      compareRois: [box, null],
    })
    const params = new URLSearchParams(hash.slice(1))

    expect(params.getAll('compareTool')).toEqual(['', 'lasso'])
    expect(params.getAll('compareRoi')).toEqual(['box:10,20,30.5,40', ''])
    const parsed = parseShareableState(hash)
    expect(parsed.compareTools).toEqual([null, 'lasso'])
    expect(parsed.compareRois).toEqual([box, null])
    // Pan and no selection everywhere write nothing; a selection that cannot
    // be read is none.
    expect(
      formatShareableState({ compareTools: [null], compareRois: [null] }),
    ).not.toMatch(/compare/)
    expect(
      parseShareableState(
        '#compareRoi=box:1,2&compareRoi=lasso:0,0;1,0;1,1',
      ).compareRois?.map((selection) => selection?.kind ?? null),
    ).toEqual([null, 'lasso'])
  })

  it('round-trips the serial sections stacked in 3D', () => {
    const hash = formatShareableState({
      collectionUrl: 'https://example.test/c.json',
      sectionView: '3d',
      datasetUrl: 'https://example.test/s1.zarr',
    })

    expect(hash).toBe(
      '#xv=2&collection=https%3A%2F%2Fexample.test%2Fc.json&sectionView=3d&dataset=https%3A%2F%2Fexample.test%2Fs1.zarr',
    )
    expect(parseShareableState(hash).sectionView).toBe('3d')

    const view = {
      sectionCamera: '1.5,-2,0,-3.25,30,-45',
      sectionDepth: '4',
      sectionRange: '10,20',
    }
    expect(
      parseShareableState(formatShareableState({ sectionView: '3d', ...view })),
    ).toMatchObject(view)
  })

  it('round-trips the MERSCOPE stain and plane', () => {
    const hash = formatShareableState({ merscopeImage: 'Cellbound1_z3' })

    expect(hash).toContain('mimg=Cellbound1_z3')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      merscopeImage: 'Cellbound1_z3',
    })
    expect(parseShareableState('#mimg=none').merscopeImage).toBe('none')
  })

  it('round-trips the 3D view of a z-stack image', () => {
    const hash = formatShareableState({ imageView: '3d' })

    expect(hash).toContain('imageView=3d')
    expect(parseShareableState(hash)).toEqual({ linkVersion: 2, imageView: '3d' })
  })

  it('round-trips the camera of the 3D view of a z-stack image (plan 9)', () => {
    const hash = formatShareableState({
      imageView: '3d',
      imageCamera: '1.5,-2,0,-3.25,30,-45',
    })

    expect(hash).toContain('imageCamera=1.5%2C-2%2C0%2C-3.25%2C30%2C-45')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      imageView: '3d',
      imageCamera: '1.5,-2,0,-3.25,30,-45',
    })
  })

  it('round-trips the neighbourhood matrix settings (plan 33)', () => {
    const hash = formatShareableState({
      plot: 'neighbourhood',
      neighbourhood: 'radius:30,value:log2-ratio',
    })

    expect(hash).toContain('nbhd=radius%3A30%2Cvalue%3Alog2-ratio')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      plot: 'neighbourhood',
      neighbourhood: 'radius:30,value:log2-ratio',
    })
  })

  it("round-trips the Plots panel's Group by (plan 33)", () => {
    const hash = formatShareableState({
      plot: 'neighbourhood',
      neighbourhood: 'from:edges,shuffles:0',
      plotGroupBy: 'analysis:graph clust',
    })

    expect(hash).toContain('groupBy=analysis%3Agraph+clust')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      plot: 'neighbourhood',
      neighbourhood: 'from:edges,shuffles:0',
      plotGroupBy: 'analysis:graph clust',
    })
  })

  it('round-trips the camera and settings of a selection in 3D (plan 36)', () => {
    const view = {
      roiView: '3d',
      roiCamera: '1,-2,3,2.5,40,-10',
      roi3d: 'gene,depth:4,flat',
    }

    expect(parseShareableState(formatShareableState(view))).toEqual({
      linkVersion: 2,
      ...view,
    })
  })

  it('round-trips the plane stride of the 3D view, a whole number from 1', () => {
    const hash = formatShareableState({ imageView: '3d', imagePlaneStride: 16 })

    expect(hash).toContain('planeStride=16')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      imageView: '3d',
      imagePlaneStride: 16,
    })

    for (const value of ['0', '-2', '1.5', 'every']) {
      expect(
        parseShareableState(`#planeStride=${value}`).imagePlaneStride,
      ).toBeUndefined()
    }
  })

  it('round-trips the Rendering of the 3D view', () => {
    const hash = formatShareableState({ imageView: '3d', imageRendering: 'translucent' })

    expect(hash).toContain('imageRendering=translucent')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      imageView: '3d',
      imageRendering: 'translucent',
    })
  })

  it('round-trips the 3D view of cells placed in 3D', () => {
    const hash = formatShareableState({ cellView: '3d' })

    expect(hash).toContain('cellView=3d')
    expect(parseShareableState(hash)).toEqual({ linkVersion: 2, cellView: '3d' })
  })

  it('round-trips provisionalContrast', () => {
    const hash = formatShareableState({ provisionalContrast: true })

    expect(hash).toContain('provisionalContrast=1')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      provisionalContrast: true,
    })
    expect(parseShareableState('#provisionalContrast=0')).toMatchObject({
      provisionalContrast: false,
    })
    expect(parseShareableState('#provisionalContrast=maybe')).not.toHaveProperty(
      'provisionalContrast',
    )
  })

  it("round-trips the selection's transcripts in 3D (plan 36)", () => {
    const hash = formatShareableState({ roiView: '3d' })

    expect(hash).toContain('roiView=3d')
    expect(parseShareableState(hash)).toEqual({ linkVersion: 2, roiView: '3d' })
  })

  it('round-trips the Atera image choice', () => {
    const hash = formatShareableState({ ateraImage: '3d' })

    expect(hash).toContain('aimg=3d')
    expect(parseShareableState(hash)).toEqual({ linkVersion: 2, ateraImage: '3d' })
  })

  it('round-trips the SpatialData table, coordinate system, image, scale, and cell shapes', () => {
    const hash = formatShareableState({
      spatialDataTable: 'square_008um',
      spatialDataCoordinateSystem: 'global',
      spatialDataImage: 'hires_image',
      spatialDataMicrometersPerUnit: 0.2737,
      spatialDataCellShapes: 'cell_shapes_expanded',
    })

    expect(hash).toContain('sdTable=square_008um')
    expect(hash).toContain('sdShapes=cell_shapes_expanded')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      spatialDataTable: 'square_008um',
      spatialDataCoordinateSystem: 'global',
      spatialDataImage: 'hires_image',
      spatialDataMicrometersPerUnit: 0.2737,
      spatialDataCellShapes: 'cell_shapes_expanded',
    })
  })

  it('round-trips the first z plane and ignores invalid ones', () => {
    expect(parseShareableState(formatShareableState({ morphologyZPlane: 0 }))).toEqual({
      linkVersion: 2,
      morphologyZPlane: 0,
    })
    expect(parseShareableState('#z=-1').morphologyZPlane).toBeUndefined()
    expect(parseShareableState('#z=1.5').morphologyZPlane).toBeUndefined()
  })

  it('round-trips the time point beside the z plane and ignores invalid ones', () => {
    const hash = formatShareableState({ morphologyZPlane: 15, morphologyTimePoint: 0 })

    expect(hash).toContain('t=0')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      morphologyZPlane: 15,
      morphologyTimePoint: 0,
    })
    expect(parseShareableState('#t=-1').morphologyTimePoint).toBeUndefined()
    expect(parseShareableState('#t=2.5').morphologyTimePoint).toBeUndefined()
  })

  it('round-trips the stage position and ignores invalid ones', () => {
    const hash = formatShareableState({ morphologyTimePoint: 99, morphologyPosition: 9 })

    expect(hash).toContain('p=9')
    expect(parseShareableState(hash)).toEqual({
      linkVersion: 2,
      morphologyTimePoint: 99,
      morphologyPosition: 9,
    })
    expect(parseShareableState('#p=-1').morphologyPosition).toBeUndefined()
    expect(parseShareableState('#p=x').morphologyPosition).toBeUndefined()
  })

  it('keeps a compact key for rounded view state comparisons', () => {
    const state = viewStateToShareable({
      target: [1.12349, 2.56789, 0],
      zoom: -1.22222,
    })

    expect(shareableViewStateKey(state)).toBe('1.123:2.568:0:-1.222')
  })

  it('still reads version 1 links, which wrote every field', () => {
    const state = parseShareableState(
      '#xv=1&dataset=https%3A%2F%2Fexample.test%2Fxenium&genes=SNAP25&cellColor=transcript-count&tab=dataset&nucleusBounds=1&txFilter=selected',
    )

    expect(state).toEqual({
      linkVersion: 1,
      datasetUrl: 'https://example.test/xenium',
      selectedGenes: ['SNAP25'],
      observationColorMode: 'transcript-count',
      activeTab: 'dataset',
      showNucleusBoundaries: true,
      transcriptFeatureFilterMode: 'selected',
    })
  })

  it('writes and reads the annotation sets as groups', () => {
    const hash = formatShareableState({
      annotationGroupIds: ['analysis:0', 'h5ad:leiden'],
    })

    expect(hash).toBe('#xv=2&groups=analysis%3A0%2Ch5ad%3Aleiden')
    expect(parseShareableState(hash).annotationGroupIds).toEqual([
      'analysis:0',
      'h5ad:leiden',
    ])
  })

  it('writes and reads hidden annotation classes, leaving none out', () => {
    const hash = formatShareableState({
      annotationGroupIds: ['h5ad:leiden'],
      hiddenAnnotationIds: ['analysis:leiden:0', 'custom:labels-csv:t-cell'],
    })

    expect(hash).toBe(
      '#xv=2&groups=h5ad%3Aleiden&hiddenClasses=analysis%3Aleiden%3A0%2Ccustom%3Alabels-csv%3At-cell',
    )
    expect(parseShareableState(hash).hiddenAnnotationIds).toEqual([
      'analysis:leiden:0',
      'custom:labels-csv:t-cell',
    ])
    // No hidden classes, no parameter: older links stay the same.
    expect(formatShareableState({ annotationGroupIds: ['h5ad:leiden'] })).toBe(
      formatShareableState({
        annotationGroupIds: ['h5ad:leiden'],
        hiddenAnnotationIds: [],
      }),
    )
    expect(formatShareableState({ hiddenAnnotationIds: [] })).toBe('#xv=2')
    expect(parseShareableState('#xv=2&groups=h5ad%3Aleiden')).not.toHaveProperty(
      'hiddenAnnotationIds',
    )
    expect(parseShareableState('#hiddenClasses=').hiddenAnnotationIds).toBeUndefined()
  })

  it('writes and reads hidden annotation sets after the hidden classes', () => {
    const hash = formatShareableState({
      annotationGroupIds: ['h5ad:leiden'],
      hiddenAnnotationIds: ['analysis:leiden:0'],
      hiddenAnnotationSetIds: ['analysis:leiden', 'custom:labels-csv:CD4+, naive'],
    })

    expect(new URLSearchParams(hash.slice(1)).get('hiddenSets')).toBe(
      'analysis:leiden,custom:labels-csv:CD4+%2C naive',
    )
    expect(hash.indexOf('hiddenSets=')).toBeGreaterThan(hash.indexOf('hiddenClasses='))
    expect(parseShareableState(hash).hiddenAnnotationSetIds).toEqual([
      'analysis:leiden',
      'custom:labels-csv:CD4+, naive',
    ])
    expect(formatShareableState({ hiddenAnnotationSetIds: [' '] })).toBe('#xv=2')
    expect(parseShareableState('#hiddenSets=').hiddenAnnotationSetIds).toBeUndefined()
  })

  it('writes and reads the shapes last, as the compressed value they are kept in', () => {
    // base64url: it passes through a link without escapes.
    const value =
      'tZLNbsIwEIVfBeW7o2Qm_vFPFKigBQHtDvYCF6ZpTMDGQUhPXydQRaQqTeumq9H4nO_MPXOMXpOeLZk'
    const hash = formatShareableState({
      datasetUrl: 'https://example.test/image.ome.tif',
      shapes: value,
      shouldLoadMorphology: true,
    })

    expect(hash.endsWith(`&shapes=${value}`)).toBe(true)
    expect(parseShareableState(hash).shapes).toBe(value)
    expect(parseShareableState(hash).datasetUrl).toBe(
      'https://example.test/image.ome.tif',
    )
    // No shapes, no parameter; an empty one is none.
    expect(formatShareableState({ shapes: ' ' })).toBe('#xv=2')
    expect(parseShareableState('#xv=2').shapes).toBeUndefined()
    expect(parseShareableState('#shapes=').shapes).toBeUndefined()
  })

  it('escapes commas and percent signs in hidden class IDs', () => {
    const ids = ['analysis:CD4+, naive:1', 'custom:100%:a b', 'roi:1:%2C']
    const hash = formatShareableState({ hiddenAnnotationIds: ids })

    expect(new URLSearchParams(hash.slice(1)).get('hiddenClasses')).toBe(
      'analysis:CD4+%2C naive:1,custom:100%25:a b,roi:1:%252C',
    )
    expect(parseShareableState(hash).hiddenAnnotationIds).toEqual(ids)
    // A stray % in a hand-written link is kept.
    expect(
      parseShareableState('#hiddenClasses=a%252Cb,100%').hiddenAnnotationIds,
    ).toEqual(['a,b', '100%'])
  })

  it('writes and reads changed class colours by class ID', () => {
    const colors = { 'analysis:leiden:3': '#ff7f0e', 'analysis:leiden:10': '#00ff00' }
    const hash = formatShareableState({
      annotationGroupIds: ['analysis:leiden'],
      annotationColors: colors,
    })

    expect(new URLSearchParams(hash.slice(1)).get('classColors')).toBe(
      'analysis:leiden:3:ff7f0e,analysis:leiden:10:00ff00',
    )
    expect(parseShareableState(hash).annotationColors).toEqual(colors)
    // None changed, no parameter: untouched links stay as they were.
    expect(formatShareableState({ annotationColors: {} })).toBe('#xv=2')
    expect(parseShareableState('#xv=2')).not.toHaveProperty('annotationColors')
    expect(parseShareableState('#classColors=').annotationColors).toBeUndefined()
  })

  it('escapes commas, percent signs and colons in class IDs of class colours', () => {
    const colors = {
      'analysis:CD4+, naive:1': '#112233',
      'custom:100%:a b': '#abcdef',
      'roi:1:%2C': '#010203',
      'obs:a:b:c:': '#ff0000',
    }
    const hash = formatShareableState({ annotationColors: colors })

    expect(new URLSearchParams(hash.slice(1)).get('classColors')).toBe(
      'analysis:CD4+%2C naive:1:112233,custom:100%25:a b:abcdef,roi:1:%252C:010203,obs:a:b:c::ff0000',
    )
    expect(parseShareableState(hash).annotationColors).toEqual(colors)
  })

  it('skips malformed class colours and reads upper-case hex as lower case', () => {
    expect(
      parseShareableState(
        '#classColors=analysis:leiden:1:FF7F0E,ff0000,analysis:leiden:2:red,' +
          ':abcdef,analysis:leiden:3:12345,analysis:leiden:4:1234567,analysis:leiden:5:#aabbcc',
      ).annotationColors,
    ).toEqual({ 'analysis:leiden:1': '#ff7f0e' })
    expect(parseShareableState('#classColors=red,,:').annotationColors).toBeUndefined()
    // Only a well-formed colour is written, so what is written reads back.
    expect(
      formatShareableState({
        annotationColors: {
          'analysis:leiden:1': '#FF7F0E',
          'analysis:leiden:2': 'red',
          'analysis:leiden:3': '#12345',
          '': '#aabbcc',
        },
      }),
    ).toBe('#xv=2&classColors=analysis%3Aleiden%3A1%3Aff7f0e')
  })

  it('keeps a gene, channel or set ID with a comma in one piece', () => {
    const state = {
      selectedGenes: ['1,3-bisphosphoglycerate', 'ATP', '100%'],
      morphologyEnabledChannelIds: ['Channel:0,1', 'Channel:2'],
      annotationGroupIds: ['analysis:a,b'],
      hiddenLayers: ['image'],
      panels: ['cells', 'plots'],
    }

    expect(parseShareableState(formatShareableState(state))).toMatchObject(state)
    // Links written before keep reading as they did.
    expect(parseShareableState('#genes=Actb,Gad1&channels=0,1')).toMatchObject({
      selectedGenes: ['Actb', 'Gad1'],
      morphologyEnabledChannelIds: ['0', '1'],
    })
  })

  it('writes and reads the classes shown in a mostly hidden set', () => {
    const hash = formatShareableState({
      hiddenAnnotationIds: ['custom:labels-csv:b'],
      shownAnnotationIds: ['analysis:leiden:3'],
    })

    expect(new URLSearchParams(hash.slice(1)).get('shownClasses')).toBe(
      'analysis:leiden:3',
    )
    expect(parseShareableState(hash)).toMatchObject({
      hiddenAnnotationIds: ['custom:labels-csv:b'],
      shownAnnotationIds: ['analysis:leiden:3'],
    })
    expect(formatShareableState({ shownAnnotationIds: [] })).toBe('#xv=2')
  })

  it('writes and reads the Plots panel’s plot', () => {
    const hash = formatShareableState({ panels: ['cells', 'plots'], plot: 'heatmap' })

    expect(hash).toBe('#xv=2&panel=cells%2Cplots&plot=heatmap')
    expect(parseShareableState(hash)).toMatchObject({
      panels: ['cells', 'plots'],
      plot: 'heatmap',
    })
  })

  it('writes and reads the saved gene sets after the genes', () => {
    const geneSets = 'Actb%2C Gad1|mean|Actb,Gad1;T cells|sum|CD3E'
    const hash = formatShareableState({ selectedGenes: ['Actb'], geneSets })

    expect(hash).toBe(
      '#xv=2&genes=Actb&geneSets=Actb%252C+Gad1%7Cmean%7CActb%2CGad1%3BT+cells%7Csum%7CCD3E',
    )
    expect(parseShareableState(hash)).toMatchObject({ selectedGenes: ['Actb'], geneSets })
    expect(formatShareableState({ geneSets: '' })).toBe('#xv=2')
  })

  it('writes and reads the gene set colours after the sets', () => {
    const geneSets = 'T cells%3B CD4|sum|CD3E;B|sum|CD19'
    const geneSetColors = 'T cells%3B CD4:ff0000,:000000'
    const hash = formatShareableState({ geneSets, geneSetColors })

    expect(hash).toBe(
      '#xv=2&geneSets=T+cells%253B+CD4%7Csum%7CCD3E%3BB%7Csum%7CCD19' +
        '&geneSetColors=T+cells%253B+CD4%3Aff0000%2C%3A000000',
    )
    expect(parseShareableState(hash)).toMatchObject({ geneSets, geneSetColors })
    expect(formatShareableState({ geneSetColors: '' })).toBe('#xv=2')
    expect(parseShareableState('#xv=2&geneSetColors=')).not.toHaveProperty(
      'geneSetColors',
    )
  })

  it('writes and reads the channel sets, empty only to drop a manifest’s', () => {
    const channelSets = 'Tissue structure|DAPI,PanCK;Immune|CD3,Channel:4'
    const hash = formatShareableState({ channelSets })

    expect(hash).toBe(
      '#xv=2&channelSets=Tissue+structure%7CDAPI%2CPanCK%3BImmune%7CCD3%2CChannel%3A4',
    )
    expect(parseShareableState(hash).channelSets).toBe(channelSets)
    expect(formatShareableState({ channelSets: '' })).toBe('#xv=2&channelSets=')
    expect(parseShareableState('#xv=2&channelSets=').channelSets).toBe('')
    expect(parseShareableState('#xv=2')).not.toHaveProperty('channelSets')
  })

  it('writes and reads Segment Region’s settings, empty only to drop a manifest’s', () => {
    const segment = 'inputs:DAPI,sum(CD20|CD8+);diameter:30;norm:DAPI~120~3011.5'
    const hash = formatShareableState({ segment })

    expect(hash).toBe(
      '#xv=2&segment=inputs%3ADAPI%2Csum%28CD20%7CCD8%2B%29%3Bdiameter%3A30%3Bnorm%3ADAPI%7E120%7E3011.5',
    )
    expect(parseShareableState(hash).segment).toBe(segment)
    // As typed by hand.
    expect(
      parseShareableState('#xv=2&segment=inputs:DAPI,sum(CD20|CD3);diameter:30').segment,
    ).toBe('inputs:DAPI,sum(CD20|CD3);diameter:30')
    expect(formatShareableState({ segment: '' })).toBe('#xv=2&segment=')
    expect(parseShareableState('#xv=2&segment=').segment).toBe('')
    expect(parseShareableState('#xv=2')).not.toHaveProperty('segment')
  })

  it('writes and reads the expression matrix after the genes, leaving /X out', () => {
    const raw = formatShareableState({
      selectedGenes: ['Sst'],
      expressionMatrix: '/raw/X',
    })
    expect(raw).toBe('#xv=2&genes=Sst&matrix=raw')
    expect(parseShareableState(raw)).toMatchObject({
      selectedGenes: ['Sst'],
      expressionMatrix: '/raw/X',
    })

    const layer = formatShareableState({ expressionMatrix: '/layers/counts' })
    expect(layer).toBe('#xv=2&matrix=layers%2Fcounts')
    expect(parseShareableState(layer)).toMatchObject({
      expressionMatrix: '/layers/counts',
    })

    // /X is the default, so a link does not say it, and a link that says it
    // anyway reads as the default.
    expect(formatShareableState({ expressionMatrix: '/X' })).toBe('#xv=2')
    expect(parseShareableState('#matrix=X')).not.toHaveProperty('expressionMatrix')
  })

  it('keeps a layer name as written, spaces and slashes included', () => {
    const expressionMatrix = '/layers/log norm & scaled '
    const hash = formatShareableState({ expressionMatrix })

    expect(parseShareableState(hash).expressionMatrix).toBe(expressionMatrix)
  })

  it('ignores a matrix that names none', () => {
    for (const value of ['', 'layers/', 'counts', '/raw/X', '/layers/counts']) {
      expect(
        parseShareableState(`#matrix=${encodeURIComponent(value)}`),
      ).not.toHaveProperty('expressionMatrix')
    }
  })
})

describe('shareableState with S3 addresses', () => {
  afterEach(() => {
    forgetS3Sources()
    forgetAccessUrls()
  })

  const SANGER_LINK =
    '#dataset=s3%3A%2F%2Fgbmspace%2Frun%2Fimage.ome.zarr%2F&s3Endpoint=https%3A%2F%2Fcog.sanger.ac.uk&s3Style=virtual'

  it('reads an S3 address at its HTTPS address, with the link’s settings', () => {
    const state = parseShareableState(SANGER_LINK)

    expect(state.datasetUrl).toBe('https://gbmspace.cog.sanger.ac.uk/run/image.ome.zarr/')
    expect(state).toMatchObject({
      s3Endpoint: 'https://cog.sanger.ac.uk',
      s3Style: 'virtual',
    })
    expect(s3SettingsFromLink(state)).toEqual({
      endpoint: 'https://cog.sanger.ac.uk',
      style: 'virtual',
    })
  })

  it('writes the S3 address and its settings back, ahead of the addresses', () => {
    const hash = formatShareableState(parseShareableState(SANGER_LINK))
    const params = new URLSearchParams(hash.slice(1))

    expect(params.get('dataset')).toBe('s3://gbmspace/run/image.ome.zarr/')
    expect(params.get('s3Endpoint')).toBe('https://cog.sanger.ac.uk')
    expect(params.get('s3Style')).toBe('virtual')
    expect(params.has('s3Region')).toBe(false)
    expect([...params.keys()].indexOf('s3Endpoint')).toBeLessThan(
      [...params.keys()].indexOf('dataset'),
    )
    // And reads the same again.
    expect(parseShareableState(hash).datasetUrl).toBe(
      'https://gbmspace.cog.sanger.ac.uk/run/image.ome.zarr/',
    )
  })

  it('round-trips Amazon S3 with a region, and writes no settings left at their defaults', () => {
    const regional = parseShareableState(
      '#dataset=s3%3A%2F%2Fbucket%2Fa%20b%2Bc.h5ad&s3Region=eu-west-2',
    )

    expect(regional.datasetUrl).toBe(
      'https://bucket.s3.eu-west-2.amazonaws.com/a%20b%2Bc.h5ad',
    )
    expect(formatShareableState(regional)).toBe(
      '#xv=2&s3Region=eu-west-2&dataset=s3%3A%2F%2Fbucket%2Fa+b%2Bc.h5ad',
    )

    const plain = parseShareableState('#dataset=s3%3A%2F%2Fbucket%2Fa.h5ad')
    expect(formatShareableState(plain)).toBe('#xv=2&dataset=s3%3A%2F%2Fbucket%2Fa.h5ad')
  })

  it('writes every S3 address of a link as S3, the collection’s settings first', () => {
    const custom = { endpoint: 'https://s3.example.test' }
    const collection = resolveS3Address('s3://study/c/collection.json', custom)
    const folder = s3ParentOf(collection)
    const dataset = resolveS3Path(folder, 'a.zarr')
    const compare = resolveS3Path(folder, 'b.zarr')
    const image = resolveS3Path(folder, 'he.ome.tif')
    const hash = formatShareableState({
      collectionUrl: collection.url,
      datasetUrl: dataset.url,
      compareUrls: [compare.url, 'https://public.example.test/x.h5ad'],
      customImageUrls: [image.url],
    })
    const params = new URLSearchParams(hash.slice(1))

    expect(params.get('s3Endpoint')).toBe('https://s3.example.test')
    expect(params.get('collection')).toBe('s3://study/c/collection.json')
    expect(params.get('dataset')).toBe('s3://study/c/a.zarr')
    expect(params.getAll('compare')).toEqual([
      's3://study/c/b.zarr',
      'https://public.example.test/x.h5ad',
    ])
    expect(params.get('customImageUrl')).toBe('s3://study/c/he.ome.tif')

    // A fresh tab reads the same addresses from the link alone.
    forgetS3Sources()
    const reopened = parseShareableState(hash)
    expect(reopened.collectionUrl).toBe(collection.url)
    expect(reopened.datasetUrl).toBe(dataset.url)
    expect(reopened.compareUrls).toEqual([
      compare.url,
      'https://public.example.test/x.h5ad',
    ])
    expect(reopened.customImageUrls).toEqual([image.url])
  })

  it('writes an S3 address opened with other settings as the HTTPS address it is read at', () => {
    const first = resolveS3Address('s3://bucket/a.zarr', {
      endpoint: 'https://s3.example.test',
    })
    const other = resolveS3Address('s3://bucket/b.zarr', { region: 'eu-west-2' })
    const params = new URLSearchParams(
      formatShareableState({ datasetUrl: first.url, compareUrls: [other.url] }).slice(1),
    )

    expect(params.get('dataset')).toBe('s3://bucket/a.zarr')
    expect(params.get('compare')).toBe('https://bucket.s3.eu-west-2.amazonaws.com/b.zarr')
  })

  it('never writes an HTTPS address it did not build as an S3 one', () => {
    expect(
      formatShareableState({
        datasetUrl: 'https://gbmspace.cog.sanger.ac.uk/run/a.h5ad',
      }),
    ).toBe('#xv=2&dataset=https%3A%2F%2Fgbmspace.cog.sanger.ac.uk%2Frun%2Fa.h5ad')
  })

  it('keeps an S3 address its settings cannot read, for the load to say why', () => {
    expect(
      parseShareableState(
        '#dataset=s3%3A%2F%2Fbucket%2Fa&s3Endpoint=http%3A%2F%2Fevil.example',
      ).datasetUrl,
    ).toBe('s3://bucket/a')
    expect(parseShareableState('#dataset=s3%3A%2F%2Fbucket%2Fa%3Fx%3D1').datasetUrl).toBe(
      's3://bucket/a?x=1',
    )
  })

  it('keeps an AnnData section of an S3 file as the S3 address', () => {
    const state = parseShareableState(
      '#collection=s3%3A%2F%2Fbucket%2Fa.h5ad%23obs.sample',
    )

    expect(state.collectionUrl).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/a.h5ad#obs.sample',
    )
    expect(
      new URLSearchParams(formatShareableState(state).slice(1)).get('collection'),
    ).toBe('s3://bucket/a.h5ad#obs.sample')
  })

  it('rewrites a copied link’s addresses with its own S3 settings', () => {
    resolveS3Address('s3://bucket/a.h5ad', { region: 'eu-west-2' })

    expect(
      withShareableAddresses(
        '#s3Region=eu-west-2&dataset=https%3A%2F%2Fbucket.s3.eu-west-2.amazonaws.com%2Fa.h5ad',
      ),
    ).toBe('#s3Region=eu-west-2&dataset=s3%3A%2F%2Fbucket%2Fa.h5ad')
    expect(withShareableAddresses(SANGER_LINK)).toBe(SANGER_LINK)
  })
})
