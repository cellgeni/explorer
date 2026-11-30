import { earcut } from '@math.gl/polygon'

// Outlines drawn zoomed out are simplified to the screen: a vertex closer than
// this many CSS pixels to the line its neighbours make is left out. On the
// Xenium demo, 50,000 outlines of 25 vertices keep about 6 each and draw in a
// quarter of the time; the shapes differ by less than the outline's width.
export const OUTLINE_DETAIL_PIXELS = 0.5

// Sets with fewer vertices than this draw as read: they cost little either way,
// and they keep appearing in the frame they arrive in, with no worker.
export const OUTLINE_DETAIL_MIN_VERTICES = 250_000

// Rings simplified once per half zoom level, not per frame of a zoom.
export function outlineDetailLevel(zoom: number): number {
  return Math.floor(zoom * 2) / 2
}

// The tolerance in world units for a level: OUTLINE_DETAIL_PIXELS at the
// level's closest zoom, so no zoom within it shows more. `pixelRatio` is how
// many pixels a CSS pixel becomes (a screenshot's scale).
export function outlineDetailTolerance(level: number, pixelRatio = 1): number {
  return OUTLINE_DETAIL_PIXELS / (2 ** (level + 0.5) * pixelRatio)
}

export interface OutlineRings {
  // x, y, z per vertex; each ring ends on its first vertex.
  readonly positions: Float32Array
  // Where each ring starts, and one past the last vertex.
  readonly startIndices: Uint32Array
  // Which rings make up each outline, when some outline has more than one:
  // holes, or several parts. Left out, ring i is outline i.
  readonly groups?: OutlineGroups
}

export interface OutlineGroups {
  // Outline i's rings are rings ringStarts[i] up to ringStarts[i + 1]; one
  // more entry than outlines.
  readonly ringStarts: Uint32Array
  // Per ring: 1 for a hole in the part before it, 0 for the outer ring of a
  // part. An outline's parts follow one another, each as its outer ring and
  // then its holes.
  readonly holes: Uint8Array
}

// Where each outline's vertices start, and one past the last vertex: the
// rings' own starts when every outline is one ring.
export function outlineStartIndices(rings: OutlineRings): Uint32Array {
  const { startIndices, groups } = rings

  if (groups === undefined) {
    return startIndices
  }

  const starts = new Uint32Array(groups.ringStarts.length)

  for (let outline = 0; outline < starts.length; outline += 1) {
    starts[outline] = startIndices[groups.ringStarts[outline] ?? 0] ?? 0
  }

  return starts
}

export interface OutlineRingsWithTriangles extends OutlineRings {
  // The fills' triangles, as vertex indices into `positions`.
  readonly indices: Uint32Array
}

export function outlineRingVertexCount(rings: OutlineRings): number {
  return rings.startIndices[rings.startIndices.length - 1] ?? 0
}

// Douglas–Peucker on each closed ring. A ring keeps its first vertex and the
// one farthest from it, then each vertex farther than `tolerance` from the
// line between the vertices kept either side. A ring left with fewer than
// three corners keeps the vertex farthest from the line between its two, so
// every outline stays a polygon that can be filled and picked.
export function simplifyClosedRings(
  rings: OutlineRings,
  tolerance: number,
): OutlineRings {
  const { positions, startIndices } = rings
  const ringCount = startIndices.length - 1
  const output = new Float32Array(positions.length)
  const outputStarts = new Uint32Array(startIndices.length)
  const toleranceSquared = tolerance * tolerance
  let maxRing = 0

  for (let ring = 0; ring < ringCount; ring += 1) {
    maxRing = Math.max(maxRing, startIndices[ring + 1]! - startIndices[ring]!)
  }

  const keep = new Uint8Array(maxRing)
  const stack = new Int32Array(maxRing * 2 + 2)
  let written = 0

  for (let ring = 0; ring < ringCount; ring += 1) {
    const start = startIndices[ring]!
    const end = startIndices[ring + 1]!
    // The ring's corners, without the closing vertex.
    const corners = end - start - 1
    outputStarts[ring] = written

    if (corners <= 3) {
      output.set(positions.subarray(start * 3, end * 3), written * 3)
      written += end - start
      continue
    }

    const x0 = positions[start * 3]!
    const y0 = positions[start * 3 + 1]!
    let far = 1
    let farDistance = -1

    for (let corner = 1; corner < corners; corner += 1) {
      const dx = positions[(start + corner) * 3]! - x0
      const dy = positions[(start + corner) * 3 + 1]! - y0
      const distance = dx * dx + dy * dy

      if (distance > farDistance) {
        far = corner
        farDistance = distance
      }
    }

    keep.fill(0, 0, corners + 1)
    keep[0] = 1
    keep[far] = 1
    let kept = 2
    let top = 0
    // The closing vertex, `corners`, is the first vertex again.
    stack[top++] = 0
    stack[top++] = far
    stack[top++] = far
    stack[top++] = corners

    while (top > 0) {
      const last = stack[--top]!
      const first = stack[--top]!
      const ax = positions[(start + first) * 3]!
      const ay = positions[(start + first) * 3 + 1]!
      const bx = positions[(start + last) * 3]!
      const by = positions[(start + last) * 3 + 1]!
      let farthest = -1
      let farthestDistance = toleranceSquared

      for (let corner = first + 1; corner < last; corner += 1) {
        const distance = segmentDistanceSquared(
          positions[(start + corner) * 3]!,
          positions[(start + corner) * 3 + 1]!,
          ax,
          ay,
          bx,
          by,
        )

        if (distance > farthestDistance) {
          farthest = corner
          farthestDistance = distance
        }
      }

      if (farthest >= 0) {
        keep[farthest] = 1
        kept += 1
        stack[top++] = first
        stack[top++] = farthest
        stack[top++] = farthest
        stack[top++] = last
      }
    }

    if (kept < 3) {
      keep[thirdCorner(positions, start, corners, far)] = 1
    }

    for (let corner = 0; corner < corners; corner += 1) {
      if (keep[corner] === 1) {
        output[written * 3] = positions[(start + corner) * 3]!
        output[written * 3 + 1] = positions[(start + corner) * 3 + 1]!
        output[written * 3 + 2] = positions[(start + corner) * 3 + 2]!
        written += 1
      }
    }

    output[written * 3] = x0
    output[written * 3 + 1] = y0
    output[written * 3 + 2] = positions[start * 3 + 2]!
    written += 1
  }

  outputStarts[ringCount] = written

  return { positions: output.slice(0, written * 3), startIndices: outputStarts }
}

// The corner farthest from the line through the first corner and `far`.
function thirdCorner(
  positions: Float32Array,
  start: number,
  corners: number,
  far: number,
): number {
  const ax = positions[start * 3]!
  const ay = positions[start * 3 + 1]!
  const bx = positions[(start + far) * 3]!
  const by = positions[(start + far) * 3 + 1]!
  let third = far === 1 ? 2 : 1
  let thirdDistance = -1

  for (let corner = 1; corner < corners; corner += 1) {
    if (corner === far) continue
    const distance = segmentDistanceSquared(
      positions[(start + corner) * 3]!,
      positions[(start + corner) * 3 + 1]!,
      ax,
      ay,
      bx,
      by,
    )

    if (distance > thirdDistance) {
      third = corner
      thirdDistance = distance
    }
  }

  return third
}

function segmentDistanceSquared(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
  const ex = px - (ax + t * dx)
  const ey = py - (ay + t * dy)

  return ex * ex + ey * ey
}

// The fills' triangles: each ring cut by earcut, its indices offset to where
// the ring starts. A part with holes is cut as one polygon, so the holes are
// left clear.
export function ringTriangleIndices(rings: OutlineRings): Uint32Array {
  const { positions, startIndices } = rings

  if (rings.groups !== undefined) {
    return groupedTriangleIndices(positions, startIndices, rings.groups)
  }

  const ringCount = startIndices.length - 1
  const ringTriangles: number[][] = []
  let indexCount = 0

  for (let ring = 0; ring < ringCount; ring += 1) {
    const triangles = earcut(
      positions.subarray(startIndices[ring]! * 3, startIndices[ring + 1]! * 3),
      undefined,
      3,
    )

    ringTriangles.push(triangles)
    indexCount += triangles.length
  }

  const indices = new Uint32Array(indexCount)
  let offset = 0

  ringTriangles.forEach((triangles, ring) => {
    const start = startIndices[ring]!

    for (const index of triangles) {
      indices[offset] = start + index
      offset += 1
    }
  })

  return indices
}

// Each part (an outer ring and the holes after it) cut by earcut as one
// polygon, its indices offset to where the part starts.
function groupedTriangleIndices(
  positions: Float32Array,
  startIndices: Uint32Array,
  groups: OutlineGroups,
): Uint32Array {
  const { ringStarts, holes } = groups
  const partTriangles: { readonly start: number; readonly triangles: number[] }[] = []
  let indexCount = 0

  for (let outline = 0; outline < ringStarts.length - 1; outline += 1) {
    const outlineEnd = ringStarts[outline + 1]!

    for (let ring = ringStarts[outline]!; ring < outlineEnd; ring += 1) {
      if (holes[ring] === 1) {
        continue
      }

      // The part runs to the next outer ring, or the end of the outline.
      const start = startIndices[ring]!
      const holeVertices: number[] = []
      let end = ring + 1

      for (; end < outlineEnd && holes[end] === 1; end += 1) {
        holeVertices.push(startIndices[end]! - start)
      }

      const triangles = earcut(
        positions.subarray(start * 3, startIndices[end]! * 3),
        holeVertices.length === 0 ? undefined : holeVertices,
        3,
      )

      partTriangles.push({ start, triangles })
      indexCount += triangles.length
    }
  }

  const indices = new Uint32Array(indexCount)
  let offset = 0

  for (const { start, triangles } of partTriangles) {
    for (const index of triangles) {
      indices[offset] = start + index
      offset += 1
    }
  }

  return indices
}

// Simplified rings and their triangles, as the worker answers. The rings
// keep their count and order, so their groups still hold.
export function simplifiedOutlineRings(
  rings: OutlineRings,
  tolerance: number,
): OutlineRingsWithTriangles {
  const simplified = simplifyClosedRings(rings, tolerance)

  return {
    ...simplified,
    indices: ringTriangleIndices(
      rings.groups === undefined ? simplified : { ...simplified, groups: rings.groups },
    ),
  }
}
