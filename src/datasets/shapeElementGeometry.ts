import type { DataPoint, Micrometers } from '../data/coords'
import type { ElementGeometry } from './spatialDataset'
import {
  shapeParts,
  shapeRing,
  shapeRingCount,
  type SpatialDataShapes,
} from './spatialDataShapes'

type PolygonGeometry = Extract<ElementGeometry, { readonly kind: 'polygon' }>

// A polygon shape's outline as an element's geometry, its coordinates
// multiplied by `scale` (to µm). A polygon of one ring, as nearly every cell
// is, is that ring alone, as before holes and parts were read; one with holes
// or several parts also carries every part (`parts`), the largest first.
export function shapePolygonGeometry(
  shapes: SpatialDataShapes,
  index: number,
  scale = 1,
): PolygonGeometry {
  if (shapes.parts === undefined || shapeRingCount(shapes, index) <= 1) {
    return { kind: 'polygon', rings: [ringPoints(shapeRing(shapes, index), scale)] }
  }

  const parts = shapeParts(shapes, index).map((part) =>
    part.map((ring) => ringPoints(ring, scale)),
  )

  return { kind: 'polygon', rings: parts[0] ?? [], parts }
}

// A coordinate that is not a number stays one, as an unplaced shape's does,
// rather than failing the whole read.
function ringPoints(ring: Float32Array, scale: number): DataPoint[] {
  const points: DataPoint[] = []

  for (let offset = 0; offset < ring.length; offset += 2) {
    points.push({
      x: ((ring[offset] ?? 0) * scale) as Micrometers,
      y: ((ring[offset + 1] ?? 0) * scale) as Micrometers,
    })
  }

  return points
}
