import type { Layer, LayerData } from '@deck.gl/core'
import { ScatterplotLayer } from '@deck.gl/layers'
import { UNCAPPED_RADIUS_PIXELS } from './cellPointRenderer'
import type { VolumeCellPoints, VolumeTranscriptPoints } from './volumeOverlay'

// The cells and transcripts drawn with the volume (rendering/volumeOverlay.ts
// places them). Both are balls that face the camera, drawn after the volume.
// The volume writes no depth: it is rays marched through a texture, with no
// surface to hide a point behind. So its brightness never hides a point, a
// point blends over the volume by its own alpha, and points hide each other
// by depth, nearer in front, which keeps the cells and transcripts of a
// crowded region legible as the view turns.

export const VOLUME_CELLS_LAYER_ID = 'volume-cells'
export const VOLUME_TRANSCRIPTS_LAYER_ID = 'volume-transcripts'

// A cell is at least a pixel across, so a sparse region stays visible from
// far away; and no larger than the main view's closest zoom allows.
const CELL_RADIUS_MIN_PIXELS = 1
const CELL_RADIUS_MAX_PIXELS = 24
// As the main view's transcript points.
const TRANSCRIPT_RADIUS_MIN_PIXELS = 1
const TRANSCRIPT_RADIUS_MAX_PIXELS = 8

export interface VolumeOverlayStyle {
  // The Cells section's Cell point size multiplier, which scales the cells'
  // radii in micrometres and their pixel limits, as in the main view.
  readonly cellRadiusScale: number
  // Cells keep their physical size at every zoom (Visium spots).
  readonly trueSizeCells: boolean
  // Transcripts' radius in pixels, as the main view draws them.
  readonly transcriptPointSize: number
}

export interface VolumeOverlayLayerInput {
  readonly cells: VolumeCellPoints | null
  readonly transcripts: VolumeTranscriptPoints | null
  readonly style: VolumeOverlayStyle
}

// Scales z about the volume's centre, so the Depth control moves the points
// with the volume and uploads nothing. Column-major, as deck.gl takes it.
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
const cellData = new WeakMap<VolumeCellPoints, LayerData<unknown>>()
const transcriptData = new WeakMap<VolumeTranscriptPoints, LayerData<unknown>>()

function cellLayerData(cells: VolumeCellPoints): LayerData<unknown> {
  let data = cellData.get(cells)

  if (data === undefined) {
    data = {
      length: cells.length,
      attributes: {
        getPosition: { value: cells.positions, size: 3 },
        getRadius: { value: cells.radii, size: 1 },
        getFillColor: { value: cells.colors, size: 4, type: 'unorm8' },
      },
    }
    cellData.set(cells, data)
  }

  return data
}

function transcriptLayerData(transcripts: VolumeTranscriptPoints): LayerData<unknown> {
  let data = transcriptData.get(transcripts)

  if (data === undefined) {
    data = {
      length: transcripts.length,
      attributes: {
        getPosition: { value: transcripts.positions, size: 3 },
        getFillColor: { value: transcripts.colors, size: 4, type: 'unorm8' },
      },
    }
    transcriptData.set(transcripts, data)
  }

  return data
}

// New layers each call, as VolumeViewer makes them for the screen and for a
// screenshot's own. The cells are under the transcripts, so a transcript on
// a cell shows over it where they are at the same depth.
export function volumeOverlayLayers(
  { cells, transcripts, style }: VolumeOverlayLayerInput,
  depthScale: number,
): Layer[] {
  const layers: Layer[] = []
  const modelMatrix = depthMatrix(depthScale)

  if (cells !== null && cells.length > 0) {
    layers.push(
      new ScatterplotLayer({
        id: VOLUME_CELLS_LAYER_ID,
        data: cellLayerData(cells),
        modelMatrix,
        pickable: true,
        radiusUnits: 'common',
        radiusScale: style.cellRadiusScale,
        radiusMinPixels: CELL_RADIUS_MIN_PIXELS * style.cellRadiusScale,
        radiusMaxPixels: style.trueSizeCells
          ? UNCAPPED_RADIUS_PIXELS
          : CELL_RADIUS_MAX_PIXELS * style.cellRadiusScale,
        billboard: true,
        stroked: false,
        filled: true,
      }) as Layer,
    )
  }

  if (transcripts !== null && transcripts.length > 0) {
    layers.push(
      new ScatterplotLayer({
        id: VOLUME_TRANSCRIPTS_LAYER_ID,
        data: transcriptLayerData(transcripts),
        modelMatrix,
        pickable: true,
        radiusUnits: 'pixels',
        radiusMinPixels: TRANSCRIPT_RADIUS_MIN_PIXELS,
        radiusMaxPixels: TRANSCRIPT_RADIUS_MAX_PIXELS,
        getRadius: Math.max(1, style.transcriptPointSize),
        billboard: true,
        stroked: false,
        filled: true,
      }) as Layer,
    )
  }

  return layers
}
