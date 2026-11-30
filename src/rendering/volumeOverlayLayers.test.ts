import { describe, expect, it } from 'vitest'
import { UNCAPPED_RADIUS_PIXELS } from './cellPointRenderer'
import type { VolumeCellPoints, VolumeTranscriptPoints } from './volumeOverlay'
import {
  VOLUME_CELLS_LAYER_ID,
  VOLUME_TRANSCRIPTS_LAYER_ID,
  volumeOverlayLayers,
  type VolumeOverlayStyle,
} from './volumeOverlayLayers'

const STYLE: VolumeOverlayStyle = {
  cellRadiusScale: 2,
  trueSizeCells: false,
  transcriptPointSize: 3,
}

const CELLS: VolumeCellPoints = {
  length: 2,
  positions: Float32Array.of(1, 2, 3, 4, 5, 6),
  radii: Float32Array.of(5, 6),
  colors: Uint8Array.of(255, 0, 0, 128, 0, 255, 0, 128),
  cellIndex: Uint32Array.of(0, 1),
  total: 2,
  eligible: 2,
  ownZ: 0,
}

const TRANSCRIPTS: VolumeTranscriptPoints = {
  length: 1,
  positions: Float32Array.of(7, 8, 9),
  colors: Uint8Array.of(76, 211, 194, 235),
  points: [],
  ownZ: 1,
}

describe('volumeOverlayLayers', () => {
  it('makes a layer for the cells and one for the transcripts when both are on', () => {
    const layers = volumeOverlayLayers(
      { cells: CELLS, transcripts: TRANSCRIPTS, style: STYLE },
      1,
    )

    // The cells first, so a transcript on a cell shows over it.
    expect(layers.map((layer) => layer.id)).toEqual([
      VOLUME_CELLS_LAYER_ID,
      VOLUME_TRANSCRIPTS_LAYER_ID,
    ])
  })

  it('makes no layer for what is off or empty', () => {
    expect(
      volumeOverlayLayers({ cells: null, transcripts: null, style: STYLE }, 1),
    ).toEqual([])
    expect(
      volumeOverlayLayers(
        {
          cells: { ...CELLS, length: 0 },
          transcripts: { ...TRANSCRIPTS, length: 0 },
          style: STYLE,
        },
        1,
      ),
    ).toEqual([])

    const onlyCells = volumeOverlayLayers(
      { cells: CELLS, transcripts: null, style: STYLE },
      1,
    )
    expect(onlyCells.map((layer) => layer.id)).toEqual([VOLUME_CELLS_LAYER_ID])
  })

  it('draws cells as balls in micrometres, sized by the Cell point size', () => {
    const [cells] = volumeOverlayLayers(
      { cells: CELLS, transcripts: null, style: STYLE },
      1,
    )

    expect(cells?.props).toMatchObject({
      radiusUnits: 'common',
      radiusScale: 2,
      radiusMinPixels: 2,
      radiusMaxPixels: 48,
      billboard: true,
      pickable: true,
    })
    const data = cells?.props.data as {
      readonly length: number
      readonly attributes: Record<string, { readonly value: ArrayLike<number> }>
    }
    expect(data.length).toBe(2)
    expect(data.attributes.getPosition?.value).toBe(CELLS.positions)
    expect(data.attributes.getRadius?.value).toBe(CELLS.radii)
    expect(data.attributes.getFillColor?.value).toBe(CELLS.colors)
  })

  it('keeps the physical size of cells at every zoom when they have one', () => {
    const [cells] = volumeOverlayLayers(
      { cells: CELLS, transcripts: null, style: { ...STYLE, trueSizeCells: true } },
      1,
    )

    expect(cells?.props).toMatchObject({ radiusMaxPixels: UNCAPPED_RADIUS_PIXELS })
  })

  it('draws transcripts as in the 2D view: pixel balls of the point size', () => {
    const [transcripts] = volumeOverlayLayers(
      { cells: null, transcripts: TRANSCRIPTS, style: STYLE },
      1,
    )

    expect(transcripts?.props).toMatchObject({
      radiusUnits: 'pixels',
      radiusMinPixels: 1,
      radiusMaxPixels: 8,
      getRadius: 3,
      billboard: true,
    })
  })

  it('stretches z about the volume centre with Depth, uploading no positions', () => {
    const [flat] = volumeOverlayLayers(
      { cells: CELLS, transcripts: null, style: STYLE },
      1,
    )
    const [deep] = volumeOverlayLayers(
      { cells: CELLS, transcripts: null, style: STYLE },
      4,
    )

    expect([...(deep?.props.modelMatrix as number[])]).toEqual([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1,
    ])
    expect([...(flat?.props.modelMatrix as number[])][10]).toBe(1)
    // The same data object, so the stretch re-uploads nothing.
    expect(deep?.props.data).toBe(flat?.props.data)
  })
})
