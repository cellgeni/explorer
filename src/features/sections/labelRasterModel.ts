import type { LabelRasterStatus } from '../../rendering/labelRasterRenderer'

// How the cells' segmentation is drawn where it is a labels raster: as
// outlines, as pixels painted in each cell's colour, or both.
export type CellBoundaryDraw = 'outlines' | 'raster' | 'both'

export const CELL_BOUNDARY_DRAW_OPTIONS: readonly {
  readonly value: CellBoundaryDraw
  readonly label: string
  readonly title: string
}[] = [
  {
    value: 'outlines',
    label: 'Outlines',
    title: 'Trace each cell as an outline',
  },
  {
    value: 'raster',
    label: 'Raster',
    title: "Paint each cell's label pixels in the cell's colour",
  },
  {
    value: 'both',
    label: 'Both',
    title: 'Paint the label pixels and trace the outlines over them',
  },
]

export function rasterDrawn(draw: CellBoundaryDraw): boolean {
  return draw !== 'outlines'
}

export function outlinesDrawn(draw: CellBoundaryDraw): boolean {
  return draw !== 'raster'
}

// The Cells section's choice between outlines and raster, offered for cells
// outlined from a labels element.
export interface LabelRasterControlModel {
  readonly draw: CellBoundaryDraw
  readonly onDrawChange: (draw: CellBoundaryDraw) => void
  // What the raster is doing, once it is drawn.
  readonly status: LabelRasterStatus | null
}

// What the raster's status tells the person, when it is not drawing.
export function labelRasterStatusCopy(
  status: LabelRasterStatus | null,
): string | undefined {
  return status === 'zoom-in'
    ? 'Zoom in to draw the label raster: this view covers more label pixels than can be read, and the labels have no coarser level.'
    : undefined
}
