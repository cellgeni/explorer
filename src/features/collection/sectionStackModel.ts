import {
  collectionEntryFor,
  type DatasetCollection,
  type DatasetCollectionEntry,
} from '../../datasets/datasetCollection'
import type { PreviewBounds } from './collectionPreviewData'
import type { PreviewEntry } from './collectionPreviewStore'
import { collectionEntryLabel } from './collectionModel'
import { deckMatrix, placedBounds } from './sectionTransform'

// Serial sections stacked in 3D: every section of the open dataset's
// coordinate system, at the depth (z) the collection gives it. Their cells
// are registered in x and y, by the coordinates as read or by the section's
// `transform` into the coordinate system's frame, so each section is its
// cells placed and lifted to its depth. The link names the stack with
// sectionView=3d.

export interface StackSection {
  readonly entry: DatasetCollectionEntry
  readonly z: number
}

// Serial sections are a few micrometres apart across millimetres of tissue,
// so at true depth a stack is flat; the Depth control stretches it.
export const MIN_STACK_DEPTH_SCALE_LOG2 = -2
export const MAX_STACK_DEPTH_SCALE_LOG2 = 7
// A stack opens stretched to about this fraction of its width deep.
const OPENING_DEPTH_FRACTION = 0.25

// The sections stacked with the open dataset, shallowest first, entries at
// one depth in collection order. None unless its coordinate system gives
// depths, for at least two sections.
export function stackSections(
  collection: DatasetCollection | null,
  openUrl: string | null,
): readonly StackSection[] {
  if (collection === null) return []

  const openEntry = collectionEntryFor(collection, openUrl)
  const system = openEntry?.coordinateSystem
  if (system === undefined || openEntry?.z === undefined) return []

  const sections = collection.datasets.flatMap((entry) =>
    entry.coordinateSystem === system && entry.z !== undefined
      ? [{ entry, z: entry.z }]
      : [],
  )

  return sections.length < 2 ? [] : sections.sort((first, second) => first.z - second.z)
}

// Where the stack is: the middle of the read sections' cells as placed, which
// the camera orbits, and how far they spread. Depths are every section's, read
// or not, so the stack does not move as sections arrive.
export interface StackFrame {
  readonly centerX: number
  readonly centerY: number
  readonly centerZ: number
  readonly width: number
  readonly height: number
  readonly depth: number
}

export function stackFrame(
  depths: readonly number[],
  bounds: readonly (PreviewBounds | null)[],
): StackFrame | null {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  for (const box of bounds) {
    if (box === null) continue

    minX = Math.min(minX, box.minX)
    maxX = Math.max(maxX, box.maxX)
    minY = Math.min(minY, box.minY)
    maxY = Math.max(maxY, box.maxY)
  }

  if (!Number.isFinite(minX) || depths.length === 0) return null

  const minZ = Math.min(...depths)
  const maxZ = Math.max(...depths)

  return {
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    centerZ: (minZ + maxZ) / 2,
    width: maxX - minX,
    height: maxY - minY,
    depth: maxZ - minZ,
  }
}

// The stretch a stack opens with: the power of two that makes it about a
// quarter as deep as it is wide, never flattened.
export function openingStackDepthScaleLog2(frame: StackFrame | null): number {
  if (frame === null || frame.depth <= 0) return 0

  const wanted =
    (Math.max(frame.width, frame.height) * OPENING_DEPTH_FRACTION) / frame.depth
  if (!(wanted > 1)) return 0

  return Math.min(MAX_STACK_DEPTH_SCALE_LOG2, Math.round(Math.log2(wanted)))
}

// Each section's box of cells in the stack's x and y, the frame its transform
// places them in; null for a section not read.
export function stackBounds(
  sections: readonly StackSection[],
  previews: readonly (PreviewEntry | null)[],
): readonly (PreviewBounds | null)[] {
  return sections.map((section, index) => {
    const bounds = previews[index]?.cells?.bounds
    return bounds === undefined ? null : placedBounds(bounds, section.entry.transform)
  })
}

// The depths a stack spans: each section's, and for a section whose cells
// have their own depths, its cells' range above it.
export function stackDepths(
  sections: readonly StackSection[],
  previews: readonly (PreviewEntry | null)[],
): readonly number[] {
  return sections.flatMap((section, index) => {
    const depths = previews[index]?.cells?.depths
    return depths === undefined
      ? [section.z]
      : [section.z + depths.min, section.z + depths.max]
  })
}

// Where a section lies in the stack: the model matrix of every layer drawn
// for it, so whatever is added beside its cells (an image, outlines) lands
// with them. Layers give points as deck.gl takes them, at (x, -y, z) in the
// section's own coordinates; the matrix places them by the section's
// transform into the frame (none leaves them as read), centred on the
// stack's frame, at the section's depth stretched by depthScale.
// Column-major, as deck.gl takes it.
export function sectionModelMatrix(
  frame: StackFrame,
  section: StackSection,
  depthScale: number,
): Float32Array {
  return deckMatrix(section.entry.transform, {
    shiftX: -frame.centerX,
    shiftY: frame.centerY,
    scaleZ: depthScale,
    shiftZ: (section.z - frame.centerZ) * depthScale,
  })
}

// The stack's camera, its Depth and the sections it shows, which the link
// keeps with sectionCamera=, sectionDepth= and sectionRange=.
export interface StackCamera {
  // In the stack, centred on its frame, at its stretched depth.
  readonly target: readonly [number, number, number]
  readonly zoom: number
  readonly rotationX: number
  readonly rotationOrbit: number
}

// The depths of the shallowest and deepest section shown.
export interface StackDepthRange {
  readonly minZ: number
  readonly maxZ: number
}

export interface StackView {
  // Null for the view the stack opens with, fitted to the window.
  readonly camera: StackCamera | null
  // Null for the stretch the stack opens with.
  readonly depthScaleLog2: number | null
  // Null while every section is shown.
  readonly range: StackDepthRange | null
}

export interface StackViewLink {
  readonly sectionCamera?: string
  readonly sectionDepth?: string
  readonly sectionRange?: string
}

export const OPENING_STACK_VIEW: StackView = {
  camera: null,
  depthScaleLog2: null,
  range: null,
}

// The Depth control's step, in powers of two.
export const STACK_DEPTH_SCALE_STEP_LOG2 = 0.25

// A link's camera (target x, y, z, zoom, rotation about x, orbit), Depth (×
// the true spacing) and range (the shallowest and deepest depths shown).
// Values that cannot be read are left out.
export function stackViewFromLink(link: StackViewLink): StackView {
  const camera = linkNumbers(link.sectionCamera, 6)
  const depth = linkNumbers(link.sectionDepth, 1)?.[0]
  const range = linkNumbers(link.sectionRange, 2)

  return {
    camera:
      camera === null
        ? null
        : {
            target: [camera[0] ?? 0, camera[1] ?? 0, camera[2] ?? 0],
            zoom: camera[3] ?? 0,
            rotationX: camera[4] ?? 0,
            rotationOrbit: camera[5] ?? 0,
          },
    depthScaleLog2:
      depth === undefined || !(depth > 0)
        ? null
        : Math.min(
            MAX_STACK_DEPTH_SCALE_LOG2,
            Math.max(
              MIN_STACK_DEPTH_SCALE_LOG2,
              Math.round(Math.log2(depth) / STACK_DEPTH_SCALE_STEP_LOG2) *
                STACK_DEPTH_SCALE_STEP_LOG2,
            ),
          ),
    range:
      range === null
        ? null
        : {
            minZ: Math.min(range[0] ?? 0, range[1] ?? 0),
            maxZ: Math.max(range[0] ?? 0, range[1] ?? 0),
          },
  }
}

export function stackViewLink(view: StackView): StackViewLink {
  const { camera, depthScaleLog2, range } = view

  return {
    ...(camera === null
      ? {}
      : {
          sectionCamera: [
            ...camera.target.map((value) => linkNumber(value, 1)),
            linkNumber(camera.zoom, 3),
            linkNumber(camera.rotationX, 1),
            linkNumber(camera.rotationOrbit, 1),
          ].join(','),
        }),
    ...(depthScaleLog2 === null
      ? {}
      : { sectionDepth: linkNumber(2 ** depthScaleLog2, 4) }),
    ...(range === null
      ? {}
      : { sectionRange: `${linkNumber(range.minZ, 3)},${linkNumber(range.maxZ, 3)}` }),
  }
}

// The first and last section shown, as indices into the stack: those within
// the range, or every section when it has none or holds none of them.
export function shownSections(
  sections: readonly StackSection[],
  range: StackDepthRange | null,
): { readonly first: number; readonly last: number } {
  const whole = { first: 0, last: Math.max(0, sections.length - 1) }
  if (range === null) return whole

  const inside = (z: number) =>
    z >= range.minZ - DEPTH_EPSILON && z <= range.maxZ + DEPTH_EPSILON
  const first = sections.findIndex((section) => inside(section.z))
  const last = sections.findLastIndex((section) => inside(section.z))

  return first < 0 || last < 0 ? whole : { first, last }
}

// The range that shows sections first to last, or null for all of them.
export function sectionDepthRange(
  sections: readonly StackSection[],
  first: number,
  last: number,
): StackDepthRange | null {
  const shallow = sections[Math.min(first, last)]
  const deep = sections[Math.max(first, last)]
  if (shallow === undefined || deep === undefined) return null

  return shallow === sections[0] && deep === sections.at(-1)
    ? null
    : { minZ: shallow.z, maxZ: deep.z }
}

// Depths written to the link are rounded to 0.001 µm.
const DEPTH_EPSILON = 0.0005

function linkNumbers(value: string | undefined, count: number): number[] | null {
  if (value === undefined) return null

  const numbers = value
    .split(',')
    .map((part) => (part.trim() === '' ? NaN : Number(part)))
  return numbers.length === count && numbers.every(Number.isFinite) ? numbers : null
}

function linkNumber(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits))
  // -0.04 rounds to -0, which would be written "-0".
  return (rounded === 0 ? 0 : rounded).toString()
}

// What the stack says under it: sections still being read, those it cannot
// show, and those it shows without the colours that could not be read, by
// name.
export interface StackStatus {
  readonly reading: string | null
  readonly missing: string | null
  readonly uncolored: string | null
}

export function stackStatus(
  sections: readonly StackSection[],
  previews: readonly (PreviewEntry | null)[],
  colored: boolean,
): StackStatus {
  let done = 0
  const missing: string[] = []
  const uncolored: string[] = []

  sections.forEach((section, index) => {
    const preview = previews[index] ?? null
    const label = collectionEntryLabel(section.entry)

    if (preview?.unavailable != null) {
      missing.push(`${label} (${lowerFirst(preview.unavailable)})`)
      done += 1
    } else if (preview?.error != null) {
      // Cells read, then the scores or classes failed: drawn, uncoloured.
      ;(preview.cells === null ? missing : uncolored).push(
        preview.cells === null ? `${label} (could not be read)` : label,
      )
      done += 1
    } else if (
      preview !== null &&
      preview.cells !== null &&
      !(colored && preview.loading)
    ) {
      done += 1
    }
  })

  return {
    reading:
      done < sections.length
        ? `Reading sections: ${done.toLocaleString()} of ${sections.length.toLocaleString()}`
        : null,
    missing: missing.length === 0 ? null : `Not shown: ${missing.join(', ')}`,
    uncolored:
      uncolored.length === 0
        ? null
        : `Colours could not be read: ${uncolored.join(', ')}`,
  }
}

// What the 3D view of one dataset's cells says under it: while its cells,
// or what colours them, are read, and why it cannot show them.
export function cellViewStatus(
  preview: PreviewEntry | null,
  colored: boolean,
): StackStatus {
  const missing =
    preview?.unavailable != null
      ? preview.unavailable.replace(/\.$/, '')
      : preview?.error != null
        ? 'The cells could not be read'
        : null

  return {
    uncolored: null,
    reading:
      missing !== null
        ? null
        : preview?.cells == null
          ? 'Reading cells'
          : colored && preview.loading
            ? 'Reading colours'
            : null,
    missing: missing === null ? null : `Not shown: ${lowerFirst(missing)}`,
  }
}

function lowerFirst(text: string): string {
  return text
    .replace(/\.$/, '')
    .replace(/^[A-Z](?![A-Z])/, (letter) => letter.toLowerCase())
}
