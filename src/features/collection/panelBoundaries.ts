import type { LinkedViewState } from '../../components/linkedView'
import { micrometers, type BBox } from '../../data/coords'
import type { Affine2D } from '../../datasets/spatialDataTransforms'
import type { BoundaryViewportCandidate } from '../../rendering/boundaryViewport'
import type {
  BoundaryElementsLoader,
  DatasetRetainer,
} from '../app-shell/appDependencies'
import { inverseAffine, placedBounds, sectionZoom } from './sectionTransform'

// A panel's cell boundaries (plan 30-D9): read for the panel's own view as
// the main view reads its own, once fewer cells than the Boundary limit are
// in it, from the dataset the panel's preview opened.

export interface PanelBoundaryLoaders {
  // Whether the dataset has cell outlines to draw.
  readonly hasCellBoundaries: (url: string, signal: AbortSignal) => Promise<boolean>
  readonly loadBoundaryElements: BoundaryElementsLoader
  readonly retainDataset: DatasetRetainer
  // Whether it has nucleus outlines, and reads them, as the main view's
  // Nucleus boundaries does; without them, panels offer none.
  readonly hasNucleusBoundaries?: (url: string, signal: AbortSignal) => Promise<boolean>
  readonly loadNucleusBoundaryElements?: BoundaryElementsLoader
}

// The loaders a panel reads its nucleus outlines with, as the hook for cell
// outlines takes them; null when there are none.
export function nucleusBoundaryLoaders(
  loaders: PanelBoundaryLoaders,
): PanelBoundaryLoaders | null {
  const { hasNucleusBoundaries, loadNucleusBoundaryElements } = loaders

  return hasNucleusBoundaries === undefined || loadNucleusBoundaryElements === undefined
    ? null
    : {
        hasCellBoundaries: hasNucleusBoundaries,
        loadBoundaryElements: loadNucleusBoundaryElements,
        retainDataset: loaders.retainDataset,
      }
}

// A panel's size on screen, in CSS pixels.
export interface PanelSize {
  readonly width: number
  readonly height: number
}

// The part of the section a panel shows, in the dataset's coordinates.
export function panelViewBbox(view: LinkedViewState, size: PanelSize): BBox {
  const scale = 2 ** view.zoom
  const halfWidth = size.width / 2 / scale
  const halfHeight = size.height / 2 / scale
  const [x, deckY] = view.target

  return {
    minX: micrometers(x - halfWidth),
    maxX: micrometers(x + halfWidth),
    minY: micrometers(-deckY - halfHeight),
    maxY: micrometers(-deckY + halfHeight),
  }
}

// How many of the cells (interleaved x, y) lie in the box.
export function cellsInBox(positions: Float32Array, bbox: BBox): number {
  let count = 0

  for (let index = 0; index < positions.length; index += 2) {
    const x = positions[index] ?? Number.NaN
    const y = positions[index + 1] ?? Number.NaN

    if (x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY) {
      count += 1
    }
  }

  return count
}

// The part of a section a panel shows, in the section's own coordinates: a
// section the collection's transforms place is read through the placement
// undone, for the box around the part of it in view, which a turn makes
// larger than the view.
export function panelSectionBbox(
  view: LinkedViewState,
  size: PanelSize,
  placement: Affine2D | null,
): BBox {
  const bbox = panelViewBbox(view, size)
  const inverse = placement === null ? null : inverseAffine(placement)
  if (inverse === null) return bbox

  const section = placedBounds(bbox, inverse)

  return {
    minX: micrometers(section.minX),
    maxX: micrometers(section.maxX),
    minY: micrometers(section.minY),
    maxY: micrometers(section.maxY),
  }
}

// A panel's view as the main view's boundary rules take it, in the section's
// own coordinates.
export function panelBoundaryCandidate(
  view: LinkedViewState,
  size: PanelSize,
  positions: Float32Array,
  placement: Affine2D | null = null,
): BoundaryViewportCandidate {
  const bbox = panelSectionBbox(view, size, placement)
  const zoom = sectionZoom(view.zoom, placement)

  return {
    bbox,
    visibleCellCount: cellsInBox(positions, bbox),
    viewState: {
      target:
        placement === null
          ? [view.target[0], view.target[1], 0]
          : [(bbox.minX + bbox.maxX) / 2, -(bbox.minY + bbox.maxY) / 2, 0],
      zoom,
      minZoom: zoom,
      maxZoom: zoom,
    },
  }
}
