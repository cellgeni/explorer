import { OrbitView, type Layer, type LayerData, type PickingInfo } from '@deck.gl/core'
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers'
import type { RegionOutlinePath, RegionPoints } from './regionTranscriptsModel'

// The layers of a selection's 3D view (plan 36): its cells' outlines, their
// nuclei and its transcripts, each split into what is in front (the focused cell, or every
// one with none focused) and what is faint. The faint ones write no depth,
// so they never hide the front ones, and are drawn first.

export const REGION_VIEW = new OrbitView({ id: 'region', orbitAxis: 'Y', fovy: 50 })
// Every depth at one scale, so from above an outline's bottom and top rings
// line up and a transcript is over the part of the cell it is in.
export const FLAT_REGION_VIEW = new OrbitView({
  id: 'region',
  orbitAxis: 'Y',
  fovy: 50,
  orthographic: true,
})

export const REGION_TRANSCRIPTS_LAYER_ID = 'region-transcripts'
export const REGION_FAINT_TRANSCRIPTS_LAYER_ID = 'region-transcripts-faint'
export const REGION_OUTLINES_LAYER_ID = 'region-outlines'
export const REGION_FAINT_OUTLINES_LAYER_ID = 'region-outlines-faint'
export const REGION_NUCLEI_LAYER_ID = 'region-nuclei'
export const REGION_FAINT_NUCLEI_LAYER_ID = 'region-nuclei-faint'

const FAINT_PARAMETERS = { depthWriteEnabled: false } as const
const OUTLINE_WIDTH_PIXELS = 1.5
const FAINT_OUTLINE_WIDTH_PIXELS = 1
// Narrower than a cell's outline, so a nucleus inside it is told apart.
const NUCLEUS_WIDTH_PIXELS = 1
const TRANSCRIPT_RADIUS_MIN_PIXELS = 1
const TRANSCRIPT_RADIUS_MAX_PIXELS = 8

export interface RegionLayerInput {
  readonly transcripts: { readonly front: RegionPoints; readonly faint: RegionPoints }
  readonly outlines: RegionOutlinePaths | null
  readonly nuclei: RegionOutlinePaths | null
  // The Transcripts section's point size, in pixels.
  readonly pointSize: number
}

export interface RegionOutlinePaths {
  readonly front: readonly RegionOutlinePath[]
  readonly faint: readonly RegionOutlinePath[]
}

// Scales z about the middle of the transcripts' depth, so Depth uploads
// nothing. Column-major, as deck.gl takes it.
const depthMatrices = new Map<number, Float32Array>()

function depthMatrix(depthScale: number): Float32Array {
  let matrix = depthMatrices.get(depthScale)

  if (matrix === undefined) {
    // prettier-ignore
    matrix = Float32Array.of(
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, depthScale, 0,
      0, 0, 0, 1,
    )
    depthMatrices.set(depthScale, matrix)
  }

  return matrix
}

// One data object per set of points, so deck.gl sees unchanged data across
// renders and a camera move uploads nothing.
const pointData = new WeakMap<RegionPoints, LayerData<unknown>>()

function pointLayerData(points: RegionPoints): LayerData<unknown> {
  let data = pointData.get(points)

  if (data === undefined) {
    data = {
      length: points.length,
      attributes: {
        getPosition: { value: points.positions, size: 3 },
        getFillColor: { value: points.colors, size: 4, type: 'unorm8' },
      },
    }
    pointData.set(points, data)
  }

  return data
}

// New layers each call, for the screen and for a screenshot's own.
export function regionLayers(input: RegionLayerInput, depthScale: number): Layer[] {
  const modelMatrix = depthMatrix(depthScale)
  const radius = Math.max(1.5, input.pointSize)
  const layers: Layer[] = []

  if (input.outlines !== null && input.outlines.faint.length > 0) {
    layers.push(
      outlineLayer(
        REGION_FAINT_OUTLINES_LAYER_ID,
        input.outlines.faint,
        modelMatrix,
        FAINT_OUTLINE_WIDTH_PIXELS,
        true,
      ),
    )
  }

  if (input.nuclei !== null && input.nuclei.faint.length > 0) {
    layers.push(
      outlineLayer(
        REGION_FAINT_NUCLEI_LAYER_ID,
        input.nuclei.faint,
        modelMatrix,
        NUCLEUS_WIDTH_PIXELS,
        true,
      ),
    )
  }

  if (input.transcripts.faint.length > 0) {
    layers.push(
      pointLayer(
        REGION_FAINT_TRANSCRIPTS_LAYER_ID,
        input.transcripts.faint,
        modelMatrix,
        radius,
        true,
      ),
    )
  }

  if (input.outlines !== null && input.outlines.front.length > 0) {
    layers.push(
      outlineLayer(
        REGION_OUTLINES_LAYER_ID,
        input.outlines.front,
        modelMatrix,
        OUTLINE_WIDTH_PIXELS,
        false,
      ),
    )
  }

  if (input.nuclei !== null && input.nuclei.front.length > 0) {
    layers.push(
      outlineLayer(
        REGION_NUCLEI_LAYER_ID,
        input.nuclei.front,
        modelMatrix,
        NUCLEUS_WIDTH_PIXELS,
        false,
      ),
    )
  }

  if (input.transcripts.front.length > 0) {
    layers.push(
      pointLayer(
        REGION_TRANSCRIPTS_LAYER_ID,
        input.transcripts.front,
        modelMatrix,
        radius,
        false,
      ),
    )
  }

  return layers
}

function outlineLayer(
  id: string,
  paths: readonly RegionOutlinePath[],
  modelMatrix: Float32Array,
  width: number,
  faint: boolean,
): Layer {
  return new PathLayer<RegionOutlinePath>({
    id,
    data: paths,
    modelMatrix,
    pickable: true,
    positionFormat: 'XYZ',
    getPath: (path) => path.path,
    getColor: (path) => path.color,
    widthUnits: 'pixels',
    getWidth: width,
    ...(faint ? { parameters: FAINT_PARAMETERS } : {}),
  }) as Layer
}

function pointLayer(
  id: string,
  points: RegionPoints,
  modelMatrix: Float32Array,
  radius: number,
  faint: boolean,
): Layer {
  return new ScatterplotLayer({
    id,
    data: pointLayerData(points),
    modelMatrix,
    pickable: true,
    radiusUnits: 'pixels',
    radiusMinPixels: TRANSCRIPT_RADIUS_MIN_PIXELS,
    radiusMaxPixels: TRANSCRIPT_RADIUS_MAX_PIXELS,
    getRadius: radius,
    billboard: true,
    stroked: false,
    filled: true,
    ...(faint ? { parameters: FAINT_PARAMETERS } : {}),
  }) as Layer
}

// What is under the pointer: a transcript (by its index in the transcripts
// read), an outline or a nucleus (by its index in those drawn).
export type RegionPick =
  | { readonly kind: 'transcript'; readonly index: number }
  | { readonly kind: 'outline'; readonly outline: number }
  | { readonly kind: 'nucleus'; readonly nucleus: number }

export function regionPick(
  info: PickingInfo,
  input: RegionLayerInput,
): RegionPick | null {
  if (info.index < 0) return null

  switch (info.layer?.id) {
    case REGION_TRANSCRIPTS_LAYER_ID:
    case REGION_FAINT_TRANSCRIPTS_LAYER_ID: {
      const points =
        info.layer.id === REGION_TRANSCRIPTS_LAYER_ID
          ? input.transcripts.front
          : input.transcripts.faint
      const index = points.index[info.index]
      return index === undefined ? null : { kind: 'transcript', index }
    }
    case REGION_OUTLINES_LAYER_ID:
    case REGION_FAINT_OUTLINES_LAYER_ID: {
      const path = info.object as RegionOutlinePath | undefined
      return path === undefined ? null : { kind: 'outline', outline: path.outline }
    }
    case REGION_NUCLEI_LAYER_ID:
    case REGION_FAINT_NUCLEI_LAYER_ID: {
      const path = info.object as RegionOutlinePath | undefined
      return path === undefined ? null : { kind: 'nucleus', nucleus: path.outline }
    }
    default:
      return null
  }
}
