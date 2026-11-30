import { imagePixelFrame, type ImagePyramidVolumeLevel } from '../data/imagePyramid'
import { volumeExtent } from '../data/imageVolume'
import type { MorphologyImage } from '../data/morphologyImage'
import { cellPointRanks } from './cellPointStyle'
import { FADED_CELL_ALPHA } from './deckLayerColors'
import type { OverviewCellDatum, TranscriptPointDatum } from './deckLayerTypes'
import { normalizeLayerOpacity } from './layerOpacity'

// Cells and transcripts drawn with the 3D volume (plan: 3D view). They are
// placed in the volume's own frame (rendering/volumeLayer.ts): a box centred
// on the origin, in micrometres, x along the image's columns, y rising as its
// rows go up the screen (the data's y is negated, as in the 2D view's deck
// frame), and z growing with the planes.
//
// Where a point is, along each axis:
// - x and y are the dataset's micrometres. The image's corner and size in
//   them give the share of the way across the image, which scales to the box,
//   so the box's edges are the image's edges at any level.
// - z is micrometres from the first plane's near face, as x and y are from
//   the image's corner, when the image gives its plane spacing. A cell or
//   transcript with no z (or any, when the spacing is unknown) is drawn on the
//   plane the 2D view shows. Nothing guesses a z.
// - The Depth control scales z about the centre, which the layers do with a
//   model matrix, so positions here are at Depth ×1.

export interface VolumeFrame {
  // The box at Depth ×1: x by y by z, in the image's micrometres.
  readonly size: readonly [number, number, number]
  // The share of the way across the image of a dataset point (x, y): the
  // column is column[0] * x + column[1] * y + column[2], the row likewise.
  // They carry the image's corner, size and any flip or axis swap the dataset
  // places it with, which the volume itself does not apply.
  readonly column: readonly [number, number, number]
  readonly row: readonly [number, number, number]
  // Whether the image gives the plane spacing, so that a z in micrometres has
  // a place along the box.
  readonly zMicrometers: boolean
  // The z plane the 2D view shows: its index, how many planes there are, and
  // its centre along the box.
  readonly plane: {
    readonly index: number
    readonly count: number
    readonly worldZ: number
  }
}

// The frame the dataset's points are placed in, or null when the image has
// none (no volume level, or a placement that cannot be undone).
export function volumeOverlayFrame(
  level: ImagePyramidVolumeLevel | null,
  image: Pick<MorphologyImage, 'loader' | 'zStack'> | null,
): VolumeFrame | null {
  if (level === null || image === null) {
    return null
  }

  const { loader } = image
  const pixels = imagePixelFrame(loader)
  const spanX = loader.imageWidth * pixels.micrometersPerPixelX
  const spanY = loader.imageHeight * pixels.micrometersPerPixelY

  if (!(spanX > 0) || !(spanY > 0)) {
    return null
  }

  // The loader's frame from a dataset point: the identity, or the inverse of
  // the placement that maps the frame into the dataset (coords.ts).
  let frameX: readonly [number, number, number] = [1, 0, 0]
  let frameY: readonly [number, number, number] = [0, 1, 0]

  if (pixels.placement !== undefined) {
    const { a, b, c, d, e, f } = pixels.placement
    const determinant = a * e - b * d

    if (!Number.isFinite(determinant) || determinant === 0) {
      return null
    }

    frameX = [e / determinant, -b / determinant, (b * f - e * c) / determinant]
    frameY = [-d / determinant, a / determinant, (d * c - a * f) / determinant]
  }

  const size = volumeExtent(level)
  const count = image.zStack?.sizeZ ?? level.depth
  const index = image.zStack?.zPlane ?? Math.floor((count - 1) / 2)

  return {
    size,
    column: [frameX[0] / spanX, frameX[1] / spanX, (frameX[2] - pixels.originX) / spanX],
    row: [frameY[0] / spanY, frameY[1] / spanY, (frameY[2] - pixels.originY) / spanY],
    zMicrometers: level.voxelSize.z !== undefined,
    plane: { index, count, worldZ: (index + 0.5 - count / 2) * (size[2] / count) },
  }
}

// A dataset point in the volume's frame at Depth ×1. `z` is micrometres from
// the first plane's near face; without one, or when the image gives no plane
// spacing, the point is on the plane the 2D view shows.
export function volumeWorldPoint(
  frame: VolumeFrame,
  x: number,
  y: number,
  z?: number,
): readonly [number, number, number] {
  const [width, height, depth] = frame.size
  const column = frame.column[0] * x + frame.column[1] * y + frame.column[2]
  const row = frame.row[0] * x + frame.row[1] * y + frame.row[2]

  return [
    (column - 0.5) * width,
    (0.5 - row) * height,
    placesByOwnZ(frame, z) ? z - depth / 2 : frame.plane.worldZ,
  ]
}

// Whether a point's own z places it, rather than the plane shown.
function placesByOwnZ(frame: VolumeFrame, z: number | undefined): z is number {
  return z !== undefined && Number.isFinite(z) && frame.zMicrometers
}

// Points as binary layer data, at the volume's Depth ×1.
export interface VolumeCellPoints {
  readonly length: number
  // x, y and z of each point.
  readonly positions: Float32Array
  // Radii in micrometres, as the 2D view draws them.
  readonly radii: Float32Array
  // RGBA; the alpha is the Cells fill opacity.
  readonly colors: Uint8Array
  // The cell, in the cells packed, that each point draws.
  readonly cellIndex: Uint32Array
  // Every cell given, those the colours leave drawn, and those at their own z.
  readonly total: number
  readonly eligible: number
  readonly ownZ: number
}

export interface PackVolumeCellsOptions {
  readonly cells: readonly OverviewCellDatum[]
  // RGBA per cell, as the main view colours them (useCellPointColors).
  readonly colors: Uint8Array
  // 1 per cell the Python console hides.
  readonly hidden: Uint8Array | null
  readonly frame: VolumeFrame
  // The Cells fill opacity, 0 to 1.
  readonly fillOpacity: number
  // The most cells drawn, as in the 2D view; null draws every one.
  readonly limit: number | null
}

// The cells to draw. A cell the colouring fades back (a hidden class, which
// 2D draws at a sliver of its opacity) or the Python console hides is left
// out: faint cells all through a volume would only hide what is in it. When
// there are more than the limit, an even sample is drawn, the same cells as
// 2D's by rank, so the sample does not change as the colouring does.
export function packVolumeCells({
  cells,
  colors,
  hidden,
  frame,
  fillOpacity,
  limit,
}: PackVolumeCellsOptions): VolumeCellPoints {
  const total = cells.length
  const eligibleCells = new Uint32Array(total)
  let eligible = 0

  for (let index = 0; index < total; index += 1) {
    if (hidden?.[index] === 1 || (colors[index * 4 + 3] ?? 0) <= FADED_CELL_ALPHA) {
      continue
    }

    eligibleCells[eligible] = index
    eligible += 1
  }

  let drawn = eligibleCells.slice(0, eligible)

  if (limit !== null && eligible > limit) {
    const fraction = Math.max(1, Math.round(limit)) / eligible
    const ranks = cellPointRanks(total)

    drawn = drawn.filter((index) => (ranks[index] ?? 1) < fraction)
  }

  const length = drawn.length
  const positions = new Float32Array(length * 3)
  const radii = new Float32Array(length)
  const fill = new Uint8Array(length * 4)
  const alpha = Math.round(255 * normalizeLayerOpacity(fillOpacity))
  const [width, height, depth] = frame.size
  const [columnX, columnY, columnOffset] = frame.column
  const [rowX, rowY, rowOffset] = frame.row
  let ownZ = 0

  for (let point = 0; point < length; point += 1) {
    const index = drawn[point] ?? 0
    const cell = cells[index]

    if (cell === undefined) {
      continue
    }

    const x = cell.position[0] ?? 0
    const y = -(cell.position[1] ?? 0)
    const z = cell.z

    positions[point * 3] = (columnX * x + columnY * y + columnOffset - 0.5) * width
    positions[point * 3 + 1] = (0.5 - (rowX * x + rowY * y + rowOffset)) * height

    if (placesByOwnZ(frame, z)) {
      positions[point * 3 + 2] = z - depth / 2
      ownZ += 1
    } else {
      positions[point * 3 + 2] = frame.plane.worldZ
    }

    radii[point] = cell.radiusMicrometers ?? cell.radiusPixels
    fill[point * 4] = colors[index * 4] ?? 0
    fill[point * 4 + 1] = colors[index * 4 + 1] ?? 0
    fill[point * 4 + 2] = colors[index * 4 + 2] ?? 0
    fill[point * 4 + 3] = alpha
  }

  return {
    length,
    positions,
    radii,
    colors: fill,
    cellIndex: drawn,
    total,
    eligible,
    ownZ,
  }
}

export interface VolumeTranscriptPoints {
  readonly length: number
  readonly positions: Float32Array
  // RGBA, with the transcript opacity applied.
  readonly colors: Uint8Array
  // The transcripts given, in the order drawn, for picking.
  readonly points: readonly TranscriptPointDatum[]
  readonly ownZ: number
}

// The transcripts the 2D view has read for its region, each at its own z.
// The 2D view's read already applies the Min QV, the selected and hidden
// genes and the exact point limit, so this adds no read and no limit of its
// own: more than the limit are never given.
export function packVolumeTranscripts({
  points,
  frame,
  opacity,
}: {
  readonly points: readonly TranscriptPointDatum[]
  readonly frame: VolumeFrame
  readonly opacity: number
}): VolumeTranscriptPoints {
  const length = points.length
  const positions = new Float32Array(length * 3)
  const colors = new Uint8Array(length * 4)
  const layerOpacity = normalizeLayerOpacity(opacity)
  let ownZ = 0

  for (let index = 0; index < length; index += 1) {
    const point = points[index]

    if (point === undefined) {
      continue
    }

    const world = volumeWorldPoint(
      frame,
      point.position[0] ?? 0,
      -(point.position[1] ?? 0),
      point.zLocation,
    )
    const color = point.fillColor

    positions[index * 3] = world[0]
    positions[index * 3 + 1] = world[1]
    positions[index * 3 + 2] = world[2]
    colors[index * 4] = color[0] ?? 0
    colors[index * 4 + 1] = color[1] ?? 0
    colors[index * 4 + 2] = color[2] ?? 0
    colors[index * 4 + 3] = Math.round((color[3] ?? 255) * layerOpacity)

    if (placesByOwnZ(frame, point.zLocation)) {
      ownZ += 1
    }
  }

  return { length, positions, colors, points, ownZ }
}

// Where the 2D view's transcript layer stands, for the 3D view's note.
export type VolumeTranscriptStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'points'; readonly hitLimit: boolean }
  // The 2D view shows density squares, which have no z.
  | { readonly kind: 'density' }
  // Waiting for a choice, or unavailable, with the transcript section's words.
  | { readonly kind: 'message'; readonly message: string }

function planeText(frame: VolumeFrame): string {
  return `z plane ${(frame.plane.index + 1).toLocaleString()} of ${frame.plane.count.toLocaleString()}`
}

// The plane points without a z are drawn on, and why they have none.
function onPlaneText(frame: VolumeFrame, noZ: string): string {
  return `${planeText(frame)} (${frame.zMicrometers ? noZ : 'the image gives no z spacing'})`
}

// What the 3D view says about the cells it draws, or null when the dataset
// has none.
export function volumeCellsNote(
  cells: VolumeCellPoints,
  frame: VolumeFrame,
): string | null {
  if (cells.total === 0) {
    return null
  }

  const drawn = cells.length.toLocaleString()
  const clauses: string[] = []

  if (cells.eligible < cells.total) {
    clauses.push('faded or hidden cells are left out')
  }

  if (cells.length < cells.eligible) {
    clauses.push("sampled to the 2D view's cell limit")
  }

  const of =
    clauses.length === 0
      ? ''
      : ` of ${cells.total.toLocaleString()} (${clauses.join('; ')})`
  const onPlane = cells.length - cells.ownZ
  const where =
    cells.ownZ === cells.length
      ? 'at their own z'
      : cells.ownZ === 0
        ? `on ${onPlaneText(frame, 'the cells have no z')}`
        : `${cells.ownZ.toLocaleString()} at their own z and ${onPlane.toLocaleString()} on ${planeText(frame)}`

  return `Cells: ${drawn}${of}, ${where}.`
}

// What the 3D view says about the transcripts it draws, or why it draws none.
export function volumeTranscriptsNote(
  transcripts: VolumeTranscriptPoints,
  status: VolumeTranscriptStatus,
  frame: VolumeFrame,
  minQv: number,
): string {
  switch (status.kind) {
    case 'loading':
      return transcripts.length === 0
        ? 'Transcripts: loading.'
        : `Transcripts: ${transcripts.length.toLocaleString()} (loading others).`
    case 'density':
      return 'Transcripts: the 2D view shows density squares for its region, which have no z, so none are drawn in 3D. Return to the 2D view, zoom in or select genes until it draws points, and open 3D again.'
    case 'message':
      return `Transcripts: ${status.message}`
    case 'points': {
      const count = transcripts.length.toLocaleString()
      const filter = `Min QV ${minQv.toLocaleString()}`
      const onPlane = transcripts.length - transcripts.ownZ
      const where =
        transcripts.ownZ === transcripts.length
          ? 'at their own z'
          : transcripts.ownZ === 0
            ? `on ${onPlaneText(frame, 'the transcripts have no z')}`
            : `${transcripts.ownZ.toLocaleString()} at their own z and ${onPlane.toLocaleString()} on ${planeText(frame)}`

      if (transcripts.length === 0) {
        return `Transcripts: none in the 2D view's region (${filter}).`
      }

      return status.hitLimit
        ? `Transcripts: ${count}, stopped at the exact point limit; the 2D view's region has more (${filter}), ${where}.`
        : `Transcripts: ${count} in the 2D view's region (${filter}), ${where}.`
    }
  }
}
