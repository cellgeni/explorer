import type { PickingInfo } from '@deck.gl/core'
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { volumePick } from '../../components/volumeOverlayPicking'
import { asAnyCellId } from '../../data/cellid'
import { imagePixels, micrometers, type BBox } from '../../data/coords'
import type { ImagePyramidLoader, ImagePyramidVolumeLevel } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import { metadataColor } from '../../rendering/cellStyling'
import type {
  OverviewCellDatum,
  TranscriptPointDatum,
} from '../../rendering/deckLayerTypes'
import { EMPTY_PYTHON_OVERLAY } from '../../rendering/pythonOverlay'
import {
  VOLUME_CELLS_LAYER_ID,
  VOLUME_TRANSCRIPTS_LAYER_ID,
} from '../../rendering/volumeOverlayLayers'
import type { TranscriptLayerState } from '../transcripts/transcriptLayerModel'
import { useVolumeOverlay } from './useVolumeOverlay'
import { volumeTranscriptStatus, type VolumeOverlaySources } from './volumeOverlaySources'

// A 200 × 100 µm image of 100 × 50 pixels, 10 planes 3 µm apart, shown at
// plane index 4.
const LEVEL: ImagePyramidVolumeLevel = {
  level: 0,
  width: 100,
  height: 50,
  depth: 10,
  voxelSize: { x: 2, y: 2, z: 3 },
}

function imageAt(zPlane: number, placement?: object): MorphologyImage {
  const loader = {
    imageWidth: imagePixels(100),
    imageHeight: imagePixels(50),
    units: {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(2),
      origin: 'top-left',
      imageYAxis: 'down',
    },
    tileBounds: (): BBox => ({
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(4),
      maxY: micrometers(4),
    }),
    ...(placement === undefined ? {} : { placement }),
  } as unknown as ImagePyramidLoader

  return {
    url: 'https://example.test/image.ome.zarr',
    loader,
    channels: [],
    channelLoaders: [],
    zStack: { sizeZ: 10, zPlane },
  }
}

function cell(index: number, overrides: Partial<OverviewCellDatum> = {}) {
  return {
    id: `cell-${index.toString()}`,
    position: [50 + index, -(25 + index), 0],
    radiusPixels: 6,
    fillColor: [72, 68, 58, 200],
    ...overrides,
  } as OverviewCellDatum
}

function transcript(id: string, zLocation?: number): TranscriptPointDatum {
  return {
    id,
    position: [100, -50, 0],
    featureName: 'EPCAM',
    fovName: null,
    cellId: null,
    qv: 30,
    ...(zLocation === undefined ? {} : { zLocation }),
    fillColor: [76, 211, 194, 235],
  }
}

const READY: TranscriptLayerState = {
  status: 'ready',
  url: 'https://example.test/xenium',
  points: [],
  groups: [],
  visibleTranscriptEstimate: 2,
  hitPointLimit: false,
  durationMs: 1,
}

function sources(overrides: Partial<VolumeOverlaySources> = {}): VolumeOverlaySources {
  return {
    cellsVisible: true,
    cells: [cell(0), cell(1), cell(2)],
    observationColorMode: 'transcript-count',
    annotationStyleColors: [],
    cellMetadataTrack: null,
    expressionElements: [],
    geneExpressionActive: false,
    pythonOverlay: EMPTY_PYTHON_OVERLAY,
    cellFillOpacity: 1,
    cellPointScale: 1,
    trueSizePoints: false,
    cellRenderLimit: null,
    sourceLabel: 'Xenium',
    transcriptsVisible: false,
    transcriptPoints: [],
    transcriptLayerState: { status: 'idle' },
    transcriptMinQv: 20,
    transcriptOpacity: 1,
    transcriptPointSize: 2,
    hoverTooltips: true,
    unitLabel: 'µm',
    onCellClick: vi.fn(),
    onTranscriptHover: vi.fn(),
    onTranscriptClick: vi.fn(),
    ...overrides,
  }
}

function overlayFor(
  props: Partial<VolumeOverlaySources> = {},
  image: MorphologyImage | null = imageAt(4),
  level: ImagePyramidVolumeLevel | null = LEVEL,
) {
  return renderHook(() => useVolumeOverlay({ image, level, sources: sources(props) }))
    .result.current
}

describe('useVolumeOverlay', () => {
  describe('cells', () => {
    it('draws the main view cells, on the plane the 2D view shows when they have no z', () => {
      const overlay = overlayFor()
      const cells = overlay?.layers.cells

      expect(cells?.length).toBe(3)
      // Plane index 4 of 10, 3 µm thick, in a 30 µm box.
      expect([...(cells?.positions.filter((_, i) => i % 3 === 2) ?? [])]).toEqual([
        -1.5, -1.5, -1.5,
      ])
      expect(overlay?.notes).toEqual([
        'Cells: 3, on z plane 5 of 10 (the cells have no z).',
      ])
    })

    it("follows the 2D view's z plane, and draws a cell with a z at it", () => {
      const overlay = overlayFor({ cells: [cell(0, { z: 6 }), cell(1)] }, imageAt(9))

      expect([
        ...(overlay?.layers.cells?.positions.filter((_, i) => i % 3 === 2) ?? []),
      ]).toEqual([-9, 13.5])
      expect(overlay?.notes[0]).toBe(
        'Cells: 2, 1 at their own z and 1 on z plane 10 of 10.',
      )
    })

    it('draws none when the Cells checkbox is off', () => {
      const overlay = overlayFor({ cellsVisible: false })

      expect(overlay).toBeNull()
    })

    it('uses the colours of the main view: classes, with hidden classes left out', () => {
      const overlay = overlayFor({
        observationColorMode: 'annotations',
        annotationStyleColors: [
          {
            id: 'tumour',
            label: 'Tumour',
            cellIds: [asAnyCellId('cell-0')],
            color: '#ff0000',
          },
          {
            id: 'stroma',
            label: 'Stroma',
            cellIds: [asAnyCellId('cell-1')],
            color: '#0000ff',
          },
        ],
      })
      const cells = overlay?.layers.cells

      // Cell 2 is in no shown class, so the main view fades it back.
      expect([...(cells?.cellIndex ?? [])]).toEqual([0, 1])
      expect([...(cells?.colors ?? [])]).toEqual([255, 0, 0, 255, 0, 0, 255, 255])
      expect(overlay?.notes[0]).toContain('faded or hidden cells are left out')
    })

    it('uses the colours of the main view: gene expression', () => {
      const overlay = overlayFor({
        observationColorMode: 'gene-expression',
        geneExpressionActive: true,
        expressionElements: [
          cell(1, { fillColor: [250, 200, 20, 240], expressionCount: 4 }),
        ],
      })

      // Cells without the gene are drawn in the main view's colour for them.
      expect([...(overlay?.layers.cells?.colors ?? [])]).toEqual([
        72, 68, 58, 255, 250, 200, 20, 255, 72, 68, 58, 255,
      ])
    })

    it('uses the colours of the main view: metadata', () => {
      const overlay = overlayFor({
        observationColorMode: 'metadata',
        cellMetadataTrack: {
          id: 'depth',
          min: 0,
          max: 10,
          values: [
            { cellId: asAnyCellId('cell-0'), value: 0 },
            { cellId: asAnyCellId('cell-1'), value: 10 },
          ],
        },
      })
      const low = metadataColor(0, 0, 10)
      const high = metadataColor(10, 0, 10)

      expect([...(overlay?.layers.cells?.colors ?? [])].slice(0, 8)).toEqual([
        low[0],
        low[1],
        low[2],
        255,
        high[0],
        high[1],
        high[2],
        255,
      ])
    })

    it('applies the Cells fill opacity and the Cell point size', () => {
      const overlay = overlayFor({ cellFillOpacity: 0.25, cellPointScale: 3 })

      expect(overlay?.layers.cells?.colors[3]).toBe(64)
      expect(overlay?.layers.style.cellRadiusScale).toBe(3)
    })

    it('leaves out the cells the Python console hides', () => {
      const overlay = overlayFor({
        pythonOverlay: {
          version: 1,
          cellCount: 3,
          layers: [],
          shown: Uint32Array.of(0, 2),
          others: 'fade',
        },
      })

      expect([...(overlay?.layers.cells?.cellIndex ?? [])]).toEqual([0, 2])
    })

    it("keeps to the main view's limit, and says so", () => {
      const cells = Array.from({ length: 1000 }, (_, index) => cell(index))
      const overlay = overlayFor({ cells, cellRenderLimit: 100 })

      expect(overlay?.layers.cells?.length).toBeLessThanOrEqual(102)
      expect(overlay?.notes[0]).toContain("sampled to the 2D view's cell limit")
    })
  })

  describe('transcripts', () => {
    const points = [transcript('a', 6), transcript('b')]

    it('draws the transcripts the 2D view read, each at its own z', () => {
      const overlay = overlayFor({
        cellsVisible: false,
        transcriptsVisible: true,
        transcriptPoints: points,
        transcriptLayerState: READY,
      })
      const transcripts = overlay?.layers.transcripts

      expect(transcripts?.length).toBe(2)
      expect([...(transcripts?.positions.filter((_, i) => i % 3 === 2) ?? [])]).toEqual([
        -9, -1.5,
      ])
      expect(overlay?.notes).toEqual([
        "Transcripts: 2 in the 2D view's region (Min QV 20), 1 at their own z and 1 on z plane 5 of 10.",
      ])
    })

    it('draws none when the Transcripts overlay is off', () => {
      const overlay = overlayFor({
        cellsVisible: false,
        transcriptsVisible: false,
        transcriptPoints: points,
        transcriptLayerState: READY,
      })

      expect(overlay).toBeNull()
    })

    it("says so when the read stopped at the 2D view's limit", () => {
      const overlay = overlayFor({
        cellsVisible: false,
        transcriptsVisible: true,
        transcriptPoints: points,
        transcriptLayerState: { ...READY, hitPointLimit: true },
      })

      expect(overlay?.notes[0]).toContain('stopped at the exact point limit')
    })

    it('draws nothing, and says why, while the 2D view shows density squares', () => {
      const overlay = overlayFor({
        cellsVisible: false,
        transcriptsVisible: true,
        transcriptLayerState: {
          status: 'aggregate',
          message: 'density',
          source: 'native-zarr',
          mode: 'density',
          bins: [],
          featureNames: [],
          visibleTranscriptEstimate: 5_000_000,
        },
      })

      expect(overlay?.layers.transcripts?.length).toBe(0)
      expect(overlay?.notes[0]).toContain('density squares')
    })

    it('keeps the transcripts drawn while others load', () => {
      const overlay = overlayFor({
        cellsVisible: false,
        transcriptsVisible: true,
        transcriptPoints: points,
        transcriptLayerState: {
          status: 'loading',
          url: 'https://example.test/xenium',
          visibleTranscriptEstimate: 2,
        },
      })

      expect(overlay?.layers.transcripts?.length).toBe(2)
      expect(overlay?.notes[0]).toBe('Transcripts: 2 (loading others).')
    })
  })

  describe('frame', () => {
    it('draws nothing without a level, which the 3D view says itself', () => {
      expect(overlayFor({}, imageAt(4), null)).toBeNull()
    })

    it('says so when the image is placed in a way that cannot be undone', () => {
      const overlay = overlayFor({}, imageAt(4, { a: 1, b: 1, c: 0, d: 1, e: 1, f: 0 }))

      expect(overlay?.layers.cells).toBeNull()
      expect(overlay?.notes).toEqual([
        "Cells and transcripts are not drawn: this image's placement in the dataset cannot be undone.",
      ])
    })
  })

  describe('picking', () => {
    function pick(layerId: string, index: number): PickingInfo {
      return { layer: { id: layerId }, index } as unknown as PickingInfo
    }

    it("finds the main view's cell for a drawn point, and clicks open its card", () => {
      const onCellClick = vi.fn()
      const cells = [cell(0), cell(1), cell(2)]
      const overlay = overlayFor({
        cells,
        onCellClick,
        observationColorMode: 'annotations',
        annotationStyleColors: [
          {
            id: 'tumour',
            label: 'Tumour',
            cellIds: [asAnyCellId('cell-0'), asAnyCellId('cell-2')],
            color: '#ff0000',
          },
        ],
      })

      // Cell 1 is faded out, so the second drawn point is cell 2.
      const picked =
        overlay === null ? null : volumePick(pick(VOLUME_CELLS_LAYER_ID, 1), overlay)

      expect(picked).toEqual({ kind: 'cell', cell: cells[2] })
      overlay?.interaction.onCellClick?.(cells[2] as OverviewCellDatum)
      expect(onCellClick).toHaveBeenCalledWith(cells[2])
      expect(overlay?.interaction.annotationLabels('cell-2')).toEqual(['Tumour'])
      expect(
        overlay?.interaction.styledCell(cells[2] as OverviewCellDatum).fillColor,
      ).toEqual([255, 0, 0, 230])
    })

    it('finds the transcript for a drawn point', () => {
      const points = [transcript('a', 6), transcript('b')]
      const overlay = overlayFor({
        cellsVisible: false,
        transcriptsVisible: true,
        transcriptPoints: points,
        transcriptLayerState: READY,
      })

      expect(
        overlay === null
          ? null
          : volumePick(pick(VOLUME_TRANSCRIPTS_LAYER_ID, 1), overlay),
      ).toEqual({ kind: 'transcript', transcript: points[1] })
      expect(
        overlay === null
          ? null
          : volumePick(pick(VOLUME_TRANSCRIPTS_LAYER_ID, -1), overlay),
      ).toBeNull()
    })
  })
})

describe('volumeTranscriptStatus', () => {
  it("is the 2D view's transcript layer, in words the 3D view's note can use", () => {
    expect(volumeTranscriptStatus({ status: 'idle' })).toBeNull()
    expect(volumeTranscriptStatus(READY)).toEqual({ kind: 'points', hitLimit: false })
    expect(volumeTranscriptStatus({ ...READY, hitPointLimit: true })).toEqual({
      kind: 'points',
      hitLimit: true,
    })
    expect(
      volumeTranscriptStatus({
        status: 'waiting',
        message: 'Select genes.',
        visibleTranscriptEstimate: 0,
      }),
    ).toEqual({ kind: 'message', message: 'Select genes.' })
    expect(
      volumeTranscriptStatus({
        status: 'error',
        url: 'https://example.test/xenium',
        error: { message: 'Range reads are blocked.' },
      }),
    ).toEqual({ kind: 'message', message: 'Range reads are blocked.' })
  })
})
