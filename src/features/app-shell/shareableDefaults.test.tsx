import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { parseVolumeRenderMode } from '../../components/volumeViewerModel'
import { detectPerformanceBudget } from '../../data/performanceBudget'
import {
  formatShareableState,
  parseShareableState,
  type ShareableState,
} from '../../data/shareableState'
import { manifestDefaultsToShareableState } from '../dataset/datasetManifestModel'
import { formatGeneScaleRange } from '../genes/geneScaleRange'
import { formatChannelSetsLink } from '../morphology/channelSets'
import { parsePlotKind } from '../plots/plotsPanelModel'
import { parseCellView } from '../sections/cellsSectionModel'
import { parseImageView } from '../sections/imageSectionModel'
import { DEFAULT_SHAREABLE_STATE, withoutShareableDefaults } from './shareableDefaults'
import { useAppDomainState } from './useAppDomainState'

function initialSettings(initialShareableState: ShareableState = {}) {
  const { result } = renderHook(() =>
    useAppDomainState({
      initialShareableState,
      performanceBudget: detectPerformanceBudget(),
    }),
  )
  const { genes, layers, magicLens, morphology, tools, transcripts } = result.current

  return {
    tool: tools.activeTool,
    // App keeps the plot, as it reads it here.
    plot: parsePlotKind(initialShareableState.plot),
    // App keeps the image view too, and the load applies the link's.
    imageView: parseImageView(initialShareableState.imageView) ?? '2d',
    // So does the 3D view's plane stride.
    imagePlaneStride: initialShareableState.imagePlaneStride ?? 1,
    // And the 3D view's Rendering.
    imageRendering: parseVolumeRenderMode(initialShareableState.imageRendering) ?? 'mip',
    cellView: parseCellView(initialShareableState.cellView) ?? '2d',
    hiddenLayers: (['image', 'cells', 'annotations'] as const).filter(
      (layer) => !layers.layerVisibility[layer],
    ),
    selectedGenes: genes.selectedGenes,
    channelSets: formatChannelSetsLink(morphology.savedChannelSets),
    // Segment Region applies them once the image opens.
    segment: morphology.linkedSegmentSettings ?? '',
    geneExpressionColorScale: genes.geneExpressionColorScale,
    geneExpressionScaleRange: formatGeneScaleRange(genes.geneExpressionScaleRange),
    geneExpressionScoreMode: genes.geneExpressionScoreMode,
    geneExpressionDetailMode: genes.geneExpressionDetailMode,
    observationColorMode: layers.observationColorMode,
    coordinateUnit: layers.coordinateUnit,
    measurementUnit: layers.measurementUnit,
    shouldLoadMorphology: morphology.shouldLoadMorphology,
    provisionalContrast: morphology.provisionalContrast,
    imageOpacity: layers.imageLayerOpacity,
    cellFillOpacity: layers.cellFillOpacity,
    cellPointScale: layers.cellPointScale,
    showCellBoundaries: layers.showCellBoundaries,
    showNucleusBoundaries: layers.showNucleusBoundaries,
    showHoverTooltips: layers.showHoverTooltips,
    showMinimap: layers.showMinimap,
    showAxes: layers.showAxes,
    showLegend: layers.showLegend,
    showNavigation: layers.showNavigation,
    showScaleBar: layers.showScaleBar,
    cellBoundaryOpacity: layers.cellBoundaryOpacity,
    transcriptOverlay: transcripts.showTranscriptOverlay,
    transcriptDetailMode: transcripts.transcriptDetailMode,
    transcriptMinQv: transcripts.transcriptMinQv,
    transcriptGeneOnly: transcripts.transcriptGeneOnly,
    transcriptFeatureFilterMode: transcripts.transcriptFeatureFilterMode,
    transcriptDensityColorScale: transcripts.transcriptDensityColorScale,
    transcriptPointColorMode: transcripts.transcriptPointColorMode,
    transcriptExactPointLimit: transcripts.transcriptExactPointLimit,
    transcriptOpacity: transcripts.transcriptOpacity,
    transcriptPointSize: transcripts.transcriptPointSize,
    magicLensScope: magicLens.magicLensScope,
    magicLensActive: magicLens.magicLensActive,
    magicLensRadiusMicrometers: magicLens.magicLensRadiusMicrometers,
  }
}

describe('DEFAULT_SHAREABLE_STATE', () => {
  it('matches the settings the app starts with when the link sets nothing', () => {
    expect(initialSettings()).toEqual(DEFAULT_SHAREABLE_STATE)
  })

  it('survives the app normalising it when a link spells every default out', () => {
    expect(initialSettings(DEFAULT_SHAREABLE_STATE)).toEqual(DEFAULT_SHAREABLE_STATE)
  })

  it('leaves defaults out of a link, which then opens with the same settings', () => {
    const settings = { ...DEFAULT_SHAREABLE_STATE, cellFillOpacity: 0.7 }
    const trimmed = withoutShareableDefaults(settings)

    expect(trimmed).toEqual({
      cellFillOpacity: 0.7,
      showCellBoundaries: true,
      showNucleusBoundaries: true,
    })
    expect(formatShareableState(trimmed)).toBe(
      '#xv=2&cellFill=0.7&cellBounds=1&nucleusBounds=1',
    )
    expect(initialSettings(parseShareableState(formatShareableState(trimmed)))).toEqual({
      ...DEFAULT_SHAREABLE_STATE,
      cellFillOpacity: 0.7,
    })
  })

  it('opens a link with the canvas overlays it turned off or on', () => {
    const settings = {
      ...DEFAULT_SHAREABLE_STATE,
      showMinimap: false,
      showAxes: true,
      showLegend: false,
      showNavigation: false,
      showScaleBar: false,
    }
    const link = formatShareableState(withoutShareableDefaults(settings))

    expect(link).toBe(
      '#xv=2&cellBounds=1&nucleusBounds=1&minimap=0&axes=1&legend=0&navButtons=0&scaleBar=0',
    )
    expect(initialSettings(parseShareableState(link))).toEqual(settings)
  })

  it('opens a hand-edited link inside the transcript controls’ ranges', () => {
    // Min QV runs 0–40 and Point size 1–6.
    expect(initialSettings(parseShareableState('#xv=2&txQv=1000&txSize=60'))).toEqual({
      ...DEFAULT_SHAREABLE_STATE,
      transcriptMinQv: 40,
      transcriptPointSize: 6,
    })
  })

  it('keeps the boundary toggles, whose default depends on the platform', () => {
    // Xenium opens with nucleus outlines off unless the link turns them on.
    expect(
      withoutShareableDefaults({ showCellBoundaries: true, showNucleusBoundaries: true }),
    ).toEqual({ showCellBoundaries: true, showNucleusBoundaries: true })
  })

  it('keeps a measure unit that differs from the mouse coordinate unit', () => {
    expect(
      withoutShareableDefaults({ coordinateUnit: 'px', measurementUnit: 'um' }),
    ).toEqual({ coordinateUnit: 'px', measurementUnit: 'um' })
    expect(
      withoutShareableDefaults({ coordinateUnit: 'px', measurementUnit: 'px' }),
    ).toEqual({ coordinateUnit: 'px' })
  })

  it('leaves out the manifest’s defaults and keeps an app default the user went back to', () => {
    const manifest = { imageOpacity: 0.5, selectedGenes: ['Snap25'] }

    // The user kept the manifest's image opacity and removed its gene.
    expect(
      withoutShareableDefaults(
        { imageOpacity: 0.5, selectedGenes: [], cellFillOpacity: 0.7 },
        manifest,
      ),
    ).toEqual({ selectedGenes: [], cellFillOpacity: 0.7 })
    // Back at the app's opacity: written, or the manifest's 0.5 would return.
    expect(withoutShareableDefaults({ imageOpacity: 1 }, manifest)).toEqual({
      imageOpacity: 1,
    })
  })

  it('leaves out the manifest’s custom image layers and writes a list that differs', () => {
    const he = 'https://example.test/he.ome.tif'
    const fluorescence = 'https://example.test/if.zarr'
    const manifest = manifestDefaultsToShareableState({
      customImages: [
        { path: he, url: he },
        { path: fluorescence, url: fluorescence, opacity: 0.6 },
      ],
    }).state

    expect(
      withoutShareableDefaults(
        { customImageUrls: [he, fluorescence], customImageOpacities: [1, 0.6] },
        manifest,
      ),
    ).toEqual({})
    // The same layers at other opacities: each written, 1 included, as the
    // manifest's would otherwise return.
    expect(
      withoutShareableDefaults({ customImageUrls: [he, fluorescence] }, manifest),
    ).toEqual({ customImageOpacities: [1, 1] })
    // Another list replaces the manifest's whole; none is written empty.
    expect(withoutShareableDefaults({ customImageUrls: [he] }, manifest)).toEqual({
      customImageUrls: [he],
    })
    expect(
      parseShareableState(
        formatShareableState(withoutShareableDefaults({ customImageUrls: [] }, manifest)),
      ).customImageUrls,
    ).toEqual([])
    // Without a manifest list, no layers leave the link silent.
    expect(withoutShareableDefaults({ customImageUrls: [] })).toEqual({})
  })

  it('leaves out the manifest’s channel sets and writes none only to drop them', () => {
    const manifest = manifestDefaultsToShareableState({
      channelSets: [
        { name: 'Tissue', channels: ['DAPI', 'PanCK'] },
        { name: 'Immune', channels: ['CD3'] },
      ],
    }).state

    expect(manifest.channelSets).toBe('Tissue|DAPI,PanCK;Immune|CD3')
    expect(
      withoutShareableDefaults({ channelSets: 'Tissue|DAPI,PanCK;Immune|CD3' }, manifest),
    ).toEqual({})
    expect(withoutShareableDefaults({ channelSets: 'Immune|CD3' }, manifest)).toEqual({
      channelSets: 'Immune|CD3',
    })
    expect(
      formatShareableState(withoutShareableDefaults({ channelSets: '' }, manifest)),
    ).toBe('#xv=2&channelSets=')
    // Without a manifest's sets, none leave the link silent.
    expect(withoutShareableDefaults({ channelSets: '' })).toEqual({})
  })

  it('leaves out the manifest’s Segment Region settings and writes none to drop them', () => {
    const manifest = manifestDefaultsToShareableState({
      segment: {
        inputs: [{ channels: ['DAPI'] }, { channels: ['CD20', 'CD3'], merge: 'sum' }],
        diameter: 30,
      },
    }).state

    const segment = 'inputs:DAPI,sum(CD20|CD3);diameter:30'

    expect(manifest.segment).toBe(segment)
    expect(withoutShareableDefaults({ segment }, manifest)).toEqual({})
    expect(withoutShareableDefaults({ segment: 'diameter:20' }, manifest)).toEqual({
      segment: 'diameter:20',
    })
    expect(
      formatShareableState(withoutShareableDefaults({ segment: '' }, manifest)),
    ).toBe('#xv=2&segment=')
    expect(withoutShareableDefaults({ segment: '' })).toEqual({})
  })

  it('compares the colour mode with the one a manifest’s genes open in', () => {
    // As examples/bia/S-BIAD2376.json: genes without colorCellsBy open in
    // Gene expression.
    const manifest = manifestDefaultsToShareableState({ genes: ['COL1A1'] }).state

    expect(
      withoutShareableDefaults(
        { selectedGenes: ['COL1A1'], observationColorMode: 'gene-expression' },
        manifest,
      ),
    ).toEqual({})
    // Transcript count is written, or the manifest's genes would bring Gene
    // expression back.
    expect(
      withoutShareableDefaults(
        { selectedGenes: ['COL1A1'], observationColorMode: 'transcript-count' },
        manifest,
      ),
    ).toEqual({ observationColorMode: 'transcript-count' })
  })

  it('writes the 2D view only to undo a manifest’s 3D view', () => {
    expect(withoutShareableDefaults({ cellView: '2d' })).toEqual({})
    expect(withoutShareableDefaults({ cellView: '2d' }, { cellView: '3d' })).toEqual({
      cellView: '2d',
    })
    expect(withoutShareableDefaults({ imageView: '2d' })).toEqual({})
    expect(withoutShareableDefaults({ imageView: '3d' })).toEqual({ imageView: '3d' })
    expect(withoutShareableDefaults({ imageView: '3d' }, { imageView: '3d' })).toEqual({})
    expect(withoutShareableDefaults({ imageView: '2d' }, { imageView: '3d' })).toEqual({
      imageView: '2d',
    })
  })

  it('writes the 3D view’s plane stride only when it is not every plane', () => {
    expect(withoutShareableDefaults({ imagePlaneStride: 1 })).toEqual({})
    expect(withoutShareableDefaults({ imagePlaneStride: 8 })).toEqual({
      imagePlaneStride: 8,
    })
  })

  it('writes Max intensity rendering only to undo the manifest’s Translucent', () => {
    expect(withoutShareableDefaults({ imageRendering: 'mip' })).toEqual({})
    expect(withoutShareableDefaults({ imageRendering: 'translucent' })).toEqual({
      imageRendering: 'translucent',
    })
    expect(
      withoutShareableDefaults(
        { imageRendering: 'translucent' },
        { imageRendering: 'translucent' },
      ),
    ).toEqual({})
    expect(
      withoutShareableDefaults(
        { imageRendering: 'mip' },
        { imageRendering: 'translucent' },
      ),
    ).toEqual({ imageRendering: 'mip' })
  })

  it('writes an Auto gene range only to undo the manifest’s range', () => {
    const manifest = { geneExpressionScaleRange: '0,40' }

    expect(withoutShareableDefaults({ geneExpressionScaleRange: ',' })).toEqual({})
    expect(
      withoutShareableDefaults({ geneExpressionScaleRange: '0,40' }, manifest),
    ).toEqual({})
    expect(withoutShareableDefaults({ geneExpressionScaleRange: ',' }, manifest)).toEqual(
      {
        geneExpressionScaleRange: ',',
      },
    )
    expect(
      formatShareableState(
        withoutShareableDefaults({ geneExpressionScaleRange: ',' }, manifest),
      ),
    ).toBe('#xv=2&geneRange=%2C')
  })
})
