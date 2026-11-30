import type { Position } from '@deck.gl/core'
import type { CellBoundaryDatum } from './deckLayerTypes'

// The rings of an outline, in deck coordinates, for what reads an outline as
// geometry (picking, areas, the selection's outline) rather than draws it.
// An outline is one ring unless it has holes or several parts (`parts`).

type OutlineShape = Pick<CellBoundaryDatum, 'polygon' | 'parts'>

// Every ring: for each part, its outer ring and then its holes.
export function boundaryRings(boundary: OutlineShape): readonly (readonly Position[])[] {
  return boundary.parts === undefined ? [boundary.polygon] : boundary.parts.flat()
}

// The area the outline covers, in the squared units of its coordinates: each
// part's outer ring less its holes, summed over the parts.
export function boundaryArea(boundary: OutlineShape): number {
  if (boundary.parts === undefined) {
    return ringArea(boundary.polygon)
  }

  let area = 0

  for (const part of boundary.parts) {
    part.forEach((ring, index) => {
      area += index === 0 ? ringArea(ring) : -ringArea(ring)
    })
  }

  return Math.max(0, area)
}

// Whether a point is inside the outline: inside an odd number of its rings,
// so a hole is outside and a part inside a hole is inside again.
export function boundaryContains(boundary: OutlineShape, x: number, y: number): boolean {
  // A click tests every outline in view, nearly all of them one ring.
  if (boundary.parts === undefined) {
    return ringContains(boundary.polygon, x, y)
  }

  let inside = false

  for (const ring of boundary.parts.flat()) {
    if (ringContains(ring, x, y)) {
      inside = !inside
    }
  }

  return inside
}

// Whether a point is inside one ring (even-odd).
export function ringContains(ring: readonly Position[], x: number, y: number): boolean {
  if (ring.length < 3) {
    return false
  }

  let inside = false

  for (
    let currentIndex = 0, previousIndex = ring.length - 1;
    currentIndex < ring.length;
    previousIndex = currentIndex, currentIndex += 1
  ) {
    const current = ring[currentIndex]
    const previous = ring[previousIndex]

    if (current === undefined || previous === undefined) {
      continue
    }

    const currentX = current[0] ?? 0
    const currentY = current[1] ?? 0
    const previousX = previous[0] ?? 0
    const previousY = previous[1] ?? 0
    const crossesY = currentY > y !== previousY > y

    if (
      crossesY &&
      x < ((previousX - currentX) * (y - currentY)) / (previousY - currentY) + currentX
    ) {
      inside = !inside
    }
  }

  return inside
}

// The area one ring encloses.
export function ringArea(ring: readonly Position[]): number {
  if (ring.length < 3) {
    return 0
  }

  let area = 0

  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index]!
    const next = ring[(index + 1) % ring.length]!

    area += (current[0] ?? 0) * (next[1] ?? 0) - (next[0] ?? 0) * (current[1] ?? 0)
  }

  return Math.abs(area) / 2
}
