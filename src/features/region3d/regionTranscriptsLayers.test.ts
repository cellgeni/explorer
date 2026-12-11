import type { Layer, PickingInfo } from '@deck.gl/core'
import { describe, expect, it } from 'vitest'
import {
  REGION_FAINT_NUCLEI_LAYER_ID,
  REGION_FAINT_OUTLINES_LAYER_ID,
  REGION_FAINT_TRANSCRIPTS_LAYER_ID,
  REGION_NUCLEI_LAYER_ID,
  REGION_OUTLINES_LAYER_ID,
  REGION_TRANSCRIPTS_LAYER_ID,
  regionLayers,
  regionPick,
  type RegionLayerInput,
} from './regionTranscriptsLayers'
import type { RegionOutlinePath, RegionPoints } from './regionTranscriptsModel'

function points(index: number[]): RegionPoints {
  return {
    length: index.length,
    positions: new Float32Array(index.length * 3),
    colors: new Uint8Array(index.length * 4),
    index: Uint32Array.from(index),
  }
}

function path(outline: number): RegionOutlinePath {
  return { outline, path: new Float32Array(12), color: [1, 2, 3, 4] }
}

const INPUT: RegionLayerInput = {
  transcripts: { front: points([4, 7]), faint: points([1]) },
  outlines: { front: [path(2)], faint: [path(0), path(0)] },
  nuclei: null,
  pointSize: 2,
}

describe('regionLayers', () => {
  it('draws the faint outlines and transcripts first, writing no depth', () => {
    const layers = regionLayers(INPUT, 2)

    expect(layers.map((layer) => layer.id)).toEqual([
      REGION_FAINT_OUTLINES_LAYER_ID,
      REGION_FAINT_TRANSCRIPTS_LAYER_ID,
      REGION_OUTLINES_LAYER_ID,
      REGION_TRANSCRIPTS_LAYER_ID,
    ])
    expect(layers[0]?.props.parameters).toEqual({ depthWriteEnabled: false })
    expect(layers[1]?.props.parameters).toEqual({ depthWriteEnabled: false })
    expect(layers[3]?.props.parameters).toEqual({})
  })

  it('stretches z with Depth through the model matrix', () => {
    const [layer] = regionLayers(INPUT, 4)

    expect(Array.from(layer?.props.modelMatrix as Float32Array)[10]).toBe(4)
  })

  it('keeps the same point data across calls, so a camera move uploads nothing', () => {
    const first = regionLayers(INPUT, 1).find(
      (layer) => layer.id === REGION_TRANSCRIPTS_LAYER_ID,
    )
    const second = regionLayers(INPUT, 2).find(
      (layer) => layer.id === REGION_TRANSCRIPTS_LAYER_ID,
    )

    expect(first?.props.data).toBe(second?.props.data)
  })

  it('draws no outline layers when boundaries are off, and nothing empty', () => {
    const layers = regionLayers(
      {
        transcripts: { front: points([0]), faint: points([]) },
        outlines: null,
        nuclei: null,
        pointSize: 1,
      },
      1,
    )

    expect(layers.map((layer) => layer.id)).toEqual([REGION_TRANSCRIPTS_LAYER_ID])
  })

  it('draws the nuclei over their outlines, narrower, faint ones first', () => {
    const layers = regionLayers(
      { ...INPUT, nuclei: { front: [path(1)], faint: [path(0)] } },
      1,
    )

    expect(layers.map((layer) => layer.id)).toEqual([
      REGION_FAINT_OUTLINES_LAYER_ID,
      REGION_FAINT_NUCLEI_LAYER_ID,
      REGION_FAINT_TRANSCRIPTS_LAYER_ID,
      REGION_OUTLINES_LAYER_ID,
      REGION_NUCLEI_LAYER_ID,
      REGION_TRANSCRIPTS_LAYER_ID,
    ])
    expect(layers[1]?.props.parameters).toEqual({ depthWriteEnabled: false })
    expect(layers[4]?.props).toMatchObject({ getWidth: 1, pickable: true })
    expect(layers[3]?.props).toMatchObject({ getWidth: 1.5 })
  })
})

describe('regionPick', () => {
  const pick = (layerId: string, index: number, object?: unknown) =>
    regionPick({ layer: { id: layerId } as Layer, index, object } as PickingInfo, INPUT)

  it('finds a transcript by its index in what was read, front or faint', () => {
    expect(pick(REGION_TRANSCRIPTS_LAYER_ID, 1)).toEqual({ kind: 'transcript', index: 7 })
    expect(pick(REGION_FAINT_TRANSCRIPTS_LAYER_ID, 0)).toEqual({
      kind: 'transcript',
      index: 1,
    })
  })

  it('finds an outline by its path', () => {
    expect(pick(REGION_OUTLINES_LAYER_ID, 0, path(2))).toEqual({
      kind: 'outline',
      outline: 2,
    })
  })

  it('finds a nucleus by its path, front or faint', () => {
    expect(pick(REGION_NUCLEI_LAYER_ID, 0, path(3))).toEqual({
      kind: 'nucleus',
      nucleus: 3,
    })
    expect(pick(REGION_FAINT_NUCLEI_LAYER_ID, 0, path(0))).toEqual({
      kind: 'nucleus',
      nucleus: 0,
    })
  })

  it('finds nothing off the points', () => {
    expect(pick(REGION_TRANSCRIPTS_LAYER_ID, -1)).toBeNull()
    expect(pick('other', 0)).toBeNull()
  })
})
