import { describe, expect, it } from 'vitest'
import { asCellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import {
  planTranscriptLod,
  type TranscriptAggregateBin,
  type TranscriptCapabilities,
  type TranscriptPoint,
  type TranscriptGridLevelMetadata,
} from '../../data/transcriptOverlay'
import type { OverviewCellDatum } from '../../rendering/deckLayers'
import {
  IDLE_TRANSCRIPT_CAPABILITY_STATE,
  IDLE_TRANSCRIPT_LAYER_STATE,
  TRANSCRIPT_EXACT_SLOW_QUERY_MESSAGE,
  buildCellSummaryTranscriptBins,
  estimateVisibleTranscripts,
  estimateVisibleTranscriptsFromCells,
  isTranscriptExactManualLoadRequired,
  maxTranscriptAggregateCount,
  normalizeTranscriptMinQv,
  normalizeTranscriptPointSize,
  parseTranscriptDensityColorScale,
  parseTranscriptDetailMode,
  parseTranscriptFeatureFilterMode,
  parseTranscriptPointColorMode,
  retainedTranscriptLayerState,
  transcriptBudgetEstimate,
  transcriptCapabilityFailed,
  transcriptCapabilityReady,
  transcriptCapabilityStarted,
  transcriptLayerAggregate,
  transcriptLayerCancelled,
  transcriptLayerFailed,
  transcriptLayerLoading,
  transcriptLayerReady,
  transcriptLayerSlow,
  transcriptLayerUnavailable,
  transcriptLayerWaiting,
  transcriptAggregateBinsForRendering,
  transcriptAggregateFallbackMessage,
  transcriptAggregateScaleMaxForRendering,
  transcriptDensityContentForRendering,
  transcriptDensityScaleAriaLabel,
  transcriptDensityScaleValueLabels,
  transcriptExactManualLoadMessage,
  transcriptGeneDensityMissingMessage,
  transcriptGeneDensityOverBudgetMessage,
  transcriptNativeAggregateMessage,
  transcriptPointsForRendering,
  transcriptStatusCopy,
} from './transcriptLayerModel'

// The transcript filters' defaults.
const DEFAULT_FILTERS = { minQv: 20, geneOnly: true }

const point: TranscriptPoint = {
  id: 'tx-1',
  cellId: asCellId('aaaaaaaa-1'),
  featureName: 'Actb',
  fovName: null,
  position: { x: micrometers(1), y: micrometers(2) },
  qv: 40,
}

const bin: TranscriptAggregateBin = {
  id: 'bin-1',
  source: 'native-zarr',
  level: 0,
  binX: 1,
  binY: 2,
  position: { x: micrometers(12), y: micrometers(24) },
  radiusMicrometers: 5,
  count: 9,
}

const cells: readonly OverviewCellDatum[] = [
  {
    id: 'aaaaaaaa-1',
    position: [10, -10, 0],
    radiusPixels: 1,
    fillColor: [0, 0, 0],
    transcriptCount: 10,
  },
  {
    id: 'bbbbbbbb-2',
    position: [20, -20, 0],
    radiusPixels: 1,
    fillColor: [0, 0, 0],
    transcriptCount: 5,
  },
]

describe('transcriptLayerModel', () => {
  it('formats transcript status across capability and layer states', () => {
    expect(transcriptStatusCopy({ status: 'idle' }, { status: 'idle' }, false)).toBe(
      'Off',
    )
    expect(
      transcriptStatusCopy(
        { status: 'loading', url: 'https://example.test/output' },
        { status: 'idle' },
        true,
      ),
    ).toBe('Checking')
    expect(
      transcriptStatusCopy(
        {
          status: 'ready',
          url: 'https://example.test/output',
          capabilities: { rawParquet: true, nativeZarr: false },
        },
        {
          status: 'ready',
          url: 'https://example.test/output',
          points: [point],
          groups: [],
          visibleTranscriptEstimate: 1,
          hitPointLimit: false,
          durationMs: 3,
        },
        true,
      ),
    ).toBe('1 points')
    expect(
      transcriptStatusCopy(
        {
          status: 'ready',
          url: 'https://example.test/output',
          capabilities: { rawParquet: false, nativeZarr: true },
        },
        {
          status: 'aggregate',
          message: 'density',
          source: 'native-zarr',
          mode: 'density',
          bins: [bin],
          featureNames: [],
          visibleTranscriptEstimate: 10,
        },
        true,
      ),
    ).toBe('1 squares')
  })

  it('retains renderable exact and aggregate layer data during loading', () => {
    expect(
      transcriptPointsForRendering({
        status: 'loading',
        url: 'https://example.test/output',
        visibleTranscriptEstimate: 10,
        previousLayer: { kind: 'exact', points: [point] },
      }),
    ).toEqual([point])
    expect(
      transcriptAggregateBinsForRendering({
        status: 'loading',
        url: 'https://example.test/output',
        visibleTranscriptEstimate: 10,
        previousLayer: {
          kind: 'aggregate',
          source: 'native-zarr',
          bins: [bin],
          featureNames: [],
          scaleMax: 9,
        },
      }),
    ).toEqual([bin])
    expect(
      transcriptAggregateScaleMaxForRendering({
        status: 'loading',
        url: 'https://example.test/output',
        visibleTranscriptEstimate: 10,
        previousLayer: {
          kind: 'aggregate',
          source: 'native-zarr',
          bins: [bin],
          featureNames: [],
          scaleMax: 9,
        },
      }),
    ).toBe(9)
    expect(
      retainedTranscriptLayerState({
        status: 'aggregate',
        message: 'density',
        source: 'native-zarr',
        mode: 'density',
        bins: [bin],
        featureNames: ['SNAP25'],
        visibleTranscriptEstimate: 10,
        scaleMax: 9,
      }),
    ).toEqual({
      kind: 'aggregate',
      source: 'native-zarr',
      bins: [bin],
      featureNames: ['SNAP25'],
      scaleMax: 9,
    })
  })

  it('cancels a load back to what showed before it (15.3-D)', () => {
    const url = 'https://example.test/output'
    const ready = transcriptLayerReady({
      url,
      points: [point],
      groups: [],
      visibleTranscriptEstimate: 1,
      hitPointLimit: false,
      durationMs: 3,
    })
    const waiting = transcriptLayerWaiting({
      message: 'Load exact viewport',
      visibleTranscriptEstimate: 90_000,
      exactLoadRequestKey: 'request-key',
      exactLoadEstimate: 90_000,
    })

    // Through two loads in a row, back to the points shown before the first.
    expect(
      transcriptLayerCancelled(
        transcriptLayerLoading(transcriptLayerLoading(ready, url, 10), url, 20),
      ),
    ).toBe(ready)
    expect(transcriptLayerCancelled(transcriptLayerLoading(waiting, url, 10))).toBe(
      waiting,
    )
    expect(
      transcriptLayerCancelled(
        transcriptLayerLoading(IDLE_TRANSCRIPT_LAYER_STATE, url, 10),
      ),
    ).toEqual(IDLE_TRANSCRIPT_LAYER_STATE)
    expect(
      transcriptLayerCancelled(
        transcriptLayerLoading(
          transcriptLayerFailed(url, { message: 'failed' }),
          url,
          10,
        ),
      ),
    ).toEqual(IDLE_TRANSCRIPT_LAYER_STATE)
    expect(transcriptLayerCancelled(ready)).toBe(ready)
  })

  it('estimates exact points from the selected genes only for per-gene outputs', () => {
    const layer = transcriptLayerWaiting({
      message: 'zoom',
      visibleTranscriptEstimate: 1_031,
    })

    expect(
      transcriptBudgetEstimate(
        transcriptCapabilityReady('https://example.test/output', {
          rawParquet: false,
          nativeZarr: true,
          geneRanges: true,
        }),
        layer,
        5_000_000,
      ),
    ).toBe(1_031)
    expect(
      transcriptBudgetEstimate(
        transcriptCapabilityReady('https://example.test/output', {
          rawParquet: true,
          nativeZarr: true,
        }),
        layer,
        5_000_000,
      ),
    ).toBe(5_000_000)
    expect(transcriptBudgetEstimate(IDLE_TRANSCRIPT_CAPABILITY_STATE, layer, 7)).toBe(7)
  })

  it('says what the density on screen counts, also while the next view loads', () => {
    const geneBin = { ...bin, binSizeMicrometers: 40 }
    const aggregate = transcriptLayerAggregate({
      source: 'native-zarr',
      mode: 'density',
      bins: [geneBin],
      featureNames: ['SNAP25'],
      message: 'density',
      visibleTranscriptEstimate: 10,
    })
    const content = {
      source: 'native-zarr',
      featureNames: ['SNAP25'],
      binSizeMicrometers: 40,
    }

    expect(transcriptDensityContentForRendering(aggregate)).toEqual(content)
    expect(
      transcriptDensityContentForRendering(
        transcriptLayerLoading(aggregate, 'https://example.test/output', 10),
      ),
    ).toEqual(content)
    expect(
      transcriptDensityContentForRendering(
        transcriptLayerAggregate({
          source: 'native-zarr',
          mode: 'density',
          bins: [],
          featureNames: ['SNAP25'],
          message: 'density',
          visibleTranscriptEstimate: 0,
        }),
      ),
    ).toBeNull()
    expect(transcriptDensityContentForRendering(IDLE_TRANSCRIPT_LAYER_STATE)).toBeNull()
  })

  it('says why density for too many new genes is not read', () => {
    expect(
      transcriptGeneDensityOverBudgetMessage(['A', 'B', 'C', 'D'], {
        chunkCount: 52,
        chunkLimit: 32,
      }),
    ).toBe(
      'Transcript density for 4 selected genes needs 52 density/gene data chunks, and the app reads up to 32 at a time. Select fewer genes, or zoom in until exact points load.',
    )
    expect(transcriptGeneDensityMissingMessage(12)).toBe(
      'This output has no per-gene density (density/gene), so the 12 squares count all transcripts. Exact points still show the selected genes.',
    )
  })

  it('constructs transcript capability and layer transitions', () => {
    const error = { message: 'failed' }

    expect(IDLE_TRANSCRIPT_CAPABILITY_STATE).toEqual({ status: 'idle' })
    expect(transcriptCapabilityStarted('https://example.test/output')).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
    })
    expect(
      transcriptCapabilityReady('https://example.test/output', {
        rawParquet: true,
        nativeZarr: false,
      }),
    ).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      capabilities: { rawParquet: true, nativeZarr: false },
    })
    expect(transcriptCapabilityFailed('https://example.test/output', error)).toEqual({
      status: 'error',
      url: 'https://example.test/output',
      error,
    })

    expect(IDLE_TRANSCRIPT_LAYER_STATE).toEqual({ status: 'idle' })
    expect(
      transcriptLayerWaiting({
        message: 'Zoom in',
        visibleTranscriptEstimate: 80,
        exactLoadRequestKey: 'request-key',
        exactLoadEstimate: 80,
      }),
    ).toEqual({
      status: 'waiting',
      message: 'Zoom in',
      visibleTranscriptEstimate: 80,
      exactLoadRequestKey: 'request-key',
      exactLoadEstimate: 80,
    })
    expect(transcriptLayerUnavailable('Missing output', 12)).toEqual({
      status: 'unavailable',
      message: 'Missing output',
      visibleTranscriptEstimate: 12,
    })
    expect(
      transcriptLayerLoading(
        {
          status: 'ready',
          url: 'https://example.test/output',
          points: [point],
          groups: [],
          visibleTranscriptEstimate: 1,
          hitPointLimit: false,
          durationMs: 3,
        },
        'https://example.test/output',
        10,
      ),
    ).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
      visibleTranscriptEstimate: 10,
      previousLayer: { kind: 'exact', points: [point] },
      previousState: {
        status: 'ready',
        url: 'https://example.test/output',
        points: [point],
        groups: [],
        visibleTranscriptEstimate: 1,
        hitPointLimit: false,
        durationMs: 3,
      },
    })
    expect(
      transcriptLayerAggregate({
        source: 'native-zarr',
        mode: 'density',
        bins: [bin],
        featureNames: ['SNAP25'],
        message: 'density',
        visibleTranscriptEstimate: 10,
        scaleMax: 9,
        durationMs: 4,
      }),
    ).toEqual({
      status: 'aggregate',
      source: 'native-zarr',
      mode: 'density',
      bins: [bin],
      featureNames: ['SNAP25'],
      message: 'density',
      visibleTranscriptEstimate: 10,
      scaleMax: 9,
      durationMs: 4,
    })
    expect(
      transcriptLayerReady({
        url: 'https://example.test/output',
        points: [point],
        groups: [],
        visibleTranscriptEstimate: 1,
        hitPointLimit: false,
        durationMs: 3,
      }),
    ).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      points: [point],
      groups: [],
      visibleTranscriptEstimate: 1,
      hitPointLimit: false,
      durationMs: 3,
    })
    expect(transcriptLayerFailed('https://example.test/output', error)).toEqual({
      status: 'error',
      url: 'https://example.test/output',
      error,
    })
  })

  it('notes a slow load without dropping it or the layer shown meanwhile', () => {
    const ready = transcriptLayerReady({
      url: 'https://example.test/output',
      points: [point],
      groups: [],
      visibleTranscriptEstimate: 1,
      hitPointLimit: false,
      durationMs: 3,
    })
    const loading = transcriptLayerLoading(ready, 'https://example.test/output', 10)
    const slow = transcriptLayerSlow(loading, TRANSCRIPT_EXACT_SLOW_QUERY_MESSAGE)

    expect(slow).toEqual({ ...loading, message: TRANSCRIPT_EXACT_SLOW_QUERY_MESSAGE })
    expect(
      transcriptStatusCopy(
        transcriptCapabilityReady('https://example.test/output', {
          rawParquet: false,
          nativeZarr: false,
        }),
        slow,
        true,
      ),
    ).toBe('Loading')
    expect(transcriptPointsForRendering(slow)).toEqual([point])
    // Cancel goes back to the points shown before the slow load.
    expect(transcriptLayerCancelled(slow)).toBe(ready)
    // The next load starts without the note.
    expect(transcriptLayerLoading(slow, 'https://example.test/output', 5)).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
      visibleTranscriptEstimate: 5,
      previousLayer: { kind: 'exact', points: [point] },
      previousState: ready,
    })
    // A load that has finished is left alone.
    expect(transcriptLayerSlow(ready, TRANSCRIPT_EXACT_SLOW_QUERY_MESSAGE)).toBe(ready)
  })

  it('parses and normalizes transcript controls', () => {
    expect(parseTranscriptDetailMode('bins')).toBe('density')
    expect(parseTranscriptDetailMode('exact')).toBe('exact')
    expect(parseTranscriptDetailMode('bad')).toBeUndefined()
    expect(parseTranscriptFeatureFilterMode('selected')).toBe('selected')
    expect(parseTranscriptDensityColorScale('thermal')).toBe('thermal')
    expect(parseTranscriptPointColorMode('quality')).toBe('quality')
    expect(normalizeTranscriptMinQv(Number.NaN)).toBe(20)
    expect(normalizeTranscriptMinQv(45)).toBe(40)
    expect(normalizeTranscriptPointSize(0)).toBe(1)
    expect(normalizeTranscriptPointSize(8)).toBe(6)
  })

  it('formats density labels, manual-load copy, and aggregate messages', () => {
    expect(transcriptDensityScaleValueLabels(undefined)).toEqual(['0', '-', '-'])
    // The middle of the gradient is the colour of a quarter of the top count.
    expect(transcriptDensityScaleValueLabels(1000)).toEqual(['0', '250', '1,000'])
    expect(transcriptDensityScaleValueLabels(50)).toEqual(['0', '13', '50'])
    expect(transcriptDensityScaleAriaLabel(50)).toBe(
      'Transcript density color scale from 0 to 50 transcripts per square.',
    )
    expect(isTranscriptExactManualLoadRequired(80, 100)).toBe(true)
    expect(transcriptExactManualLoadMessage(80, 100)).toContain('100 point budget')
    expect(
      transcriptNativeAggregateMessage({
        mode: 'density',
        selectedFeatureCount: 2,
        binCount: 1234,
      }),
    ).toBe(
      'Showing native 2 selected-feature density squares from transcripts.zarr.zip (1,234 squares).',
    )
    expect(
      transcriptNativeAggregateMessage({
        mode: 'density',
        selectedFeatureCount: 1,
        binCount: 12,
        sourceFile: 'binned_transcripts.zarr.zip',
        minQv: 20,
        qvOverBudget: { minQv: 30, rowCount: 3_000_000, rowLimit: 2_000_000 },
      }),
    ).toBe(
      'Showing native 1 selected-feature density squares at QV 20+ from binned_transcripts.zarr.zip (12 squares). Min QV 30 needs 3,000,000 transcript rows here, more than the 2,000,000 one view reads; zoom in or select fewer genes to apply it.',
    )
    expect(
      transcriptNativeAggregateMessage({
        mode: 'density',
        selectedFeatureCount: 1,
        binCount: 12,
        sourceFile: 'binned_transcripts.zarr.zip',
        minQv: 20,
        qvUnavailable: { minQv: 30, reason: 'HTTP 404 for transcripts.zarr.zip' },
      }),
    ).toBe(
      'Showing native 1 selected-feature density squares at QV 20+ from binned_transcripts.zarr.zip (12 squares). Min QV 30 needs the transcript rows, which could not be read: HTTP 404 for transcripts.zarr.zip.',
    )
    expect(
      transcriptAggregateFallbackMessage({
        mode: 'density',
        featureFilterMode: 'selected',
        selectedFeatureCount: 1,
      }),
    ).toContain('Selected-gene filtering is applied by Exact.')
  })

  it('estimates and bins visible transcripts from overview cells', () => {
    const bbox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(15),
      maxY: micrometers(15),
    }

    expect(estimateVisibleTranscriptsFromCells(cells, bbox)).toBe(10)

    const bins = buildCellSummaryTranscriptBins(cells, bbox, 'density')

    expect(bins).toHaveLength(1)
    expect(bins[0]).toMatchObject({
      id: 'cell-summary:density:1:0:0',
      source: 'cell-summary',
      count: 10,
    })
    expect(maxTranscriptAggregateCount([bin, { ...bin, id: 'bin-2', count: 3 }])).toBe(9)
    expect(maxTranscriptAggregateCount([])).toBe(1)
  })

  describe('visible transcript estimate', () => {
    const url = 'https://example.test/output'
    const bbox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(15),
      maxY: micrometers(15),
    }
    // One 30 µm tile around both cells; the view is a quarter of it, with the
    // cell holding 10 of the cells' 15 transcripts.
    function gridCounts(count: number): TranscriptGridLevelMetadata {
      return {
        level: 0,
        tileSizeMicrometers: 30,
        gridKeys: ['0,0'],
        transcriptCounts: [count],
      }
    }
    function ready(capabilities: Partial<TranscriptCapabilities> = {}) {
      return transcriptCapabilityReady(url, {
        rawParquet: true,
        nativeZarr: true,
        ...capabilities,
      })
    }

    it('counts the transcripts.zarr.zip grid tiles in view once they are read', () => {
      // Two thirds of the tile's transcripts, by its cells' counts.
      expect(
        estimateVisibleTranscripts(
          ready({ nativeZarrGridCounts: gridCounts(400) }),
          cells,
          bbox,
          DEFAULT_FILTERS,
        ),
      ).toBe(267)
      // A quarter, by area, for a tile without cells.
      expect(
        estimateVisibleTranscripts(
          ready({ nativeZarrGridCounts: gridCounts(400) }),
          [],
          bbox,
          DEFAULT_FILTERS,
        ),
      ).toBe(100)
    })

    it("weights an edge tile by its cells' transcript counts, placed with y negated", () => {
      const lower = {
        minX: micrometers(0),
        minY: micrometers(15),
        maxX: micrometers(30),
        maxY: micrometers(30),
      }

      // The cell at y 20 holds 5 of the 15.
      expect(
        estimateVisibleTranscripts(
          ready({ nativeZarrGridCounts: gridCounts(300) }),
          cells,
          lower,
          DEFAULT_FILTERS,
        ),
      ).toBe(100)
      // Cells without transcript counts leave the share by area.
      expect(
        estimateVisibleTranscripts(
          ready({ nativeZarrGridCounts: gridCounts(300) }),
          cells.map(({ id, position, radiusPixels, fillColor }) => ({
            id,
            position,
            radiusPixels,
            fillColor,
          })),
          lower,
          DEFAULT_FILTERS,
        ),
      ).toBe(150)
    })

    it('sums the cells in view without grid counts or before the check ends', () => {
      for (const capabilityState of [
        IDLE_TRANSCRIPT_CAPABILITY_STATE,
        transcriptCapabilityStarted(url),
        ready({ nativeZarr: false }),
        ready({ nativeZarrGridCountsError: 'no counts' }),
        ready({ rawParquet: false, geneRanges: true }),
      ]) {
        expect(
          estimateVisibleTranscripts(capabilityState, cells, bbox, DEFAULT_FILTERS),
        ).toBe(10)
      }
    })

    it('switches Auto between density and exact points on the Zarr estimate', () => {
      function autoPlan(capabilityState: ReturnType<typeof ready>) {
        return planTranscriptLod(
          { viewState: { zoom: 0 } },
          {
            detailMode: 'auto',
            visibleTranscriptEstimate: estimateVisibleTranscripts(
              capabilityState,
              cells,
              bbox,
              DEFAULT_FILTERS,
            ),
            exactLimit: 100_000,
            hasRawParquet: true,
            hasNativeZarr: true,
          },
        )
      }

      // The cells in view hold 10 transcripts, which fits the budget.
      expect(autoPlan(ready())).toMatchObject({
        kind: 'exact',
        visibleTranscriptEstimate: 10,
      })
      expect(
        autoPlan(ready({ nativeZarrGridCounts: gridCounts(300_000) })),
      ).toMatchObject({ kind: 'native-zarr', visibleTranscriptEstimate: 200_000 })
      expect(
        autoPlan(ready({ nativeZarrGridCounts: gridCounts(135_000) })),
      ).toMatchObject({ kind: 'exact', visibleTranscriptEstimate: 90_000 })
    })
  })
})
