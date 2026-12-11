import type { OrbitViewState } from '@deck.gl/core'

// A 3D view's camera as its link keeps it: the target, the zoom, the
// rotation about x and the orbit, written "x,y,z,zoom,rotationX,orbit" as
// the section stack's sectionCamera= is. The image's 3D view keeps it as
// imageCamera= (plan 9) and a selection's transcripts as roiCamera= (plan 36).
export interface OrbitCamera {
  readonly target: readonly [number, number, number]
  readonly zoom: number
  readonly rotationX: number
  readonly rotationOrbit: number
}

export function orbitCameraOf(viewState: OrbitViewState): OrbitCamera {
  const [x = 0, y = 0, z = 0] = viewState.target ?? []

  return {
    target: [x, y, z],
    zoom: typeof viewState.zoom === 'number' ? viewState.zoom : 0,
    rotationX: viewState.rotationX ?? 0,
    rotationOrbit: viewState.rotationOrbit ?? 0,
  }
}

export function orbitViewStateOf(camera: OrbitCamera): OrbitViewState {
  return {
    target: [...camera.target],
    zoom: camera.zoom,
    rotationX: camera.rotationX,
    rotationOrbit: camera.rotationOrbit,
  }
}

// The camera a link gives, or null for none or one that cannot be read.
export function orbitCameraFromLink(value: string | undefined): OrbitCamera | null {
  if (value === undefined) return null

  const numbers = value
    .split(',')
    .map((part) => (part.trim() === '' ? NaN : Number(part)))
  if (numbers.length !== 6 || !numbers.every(Number.isFinite)) return null

  const [x = 0, y = 0, z = 0, zoom = 0, rotationX = 0, rotationOrbit = 0] = numbers
  return { target: [x, y, z], zoom, rotationX, rotationOrbit }
}

// Lengths to 0.1, the zoom to 0.001 and angles to 0.1°, which no one sees
// apart.
export function orbitCameraLink(camera: OrbitCamera): string {
  return [
    ...camera.target.map((value) => linkNumber(value, 1)),
    linkNumber(camera.zoom, 3),
    linkNumber(camera.rotationX, 1),
    linkNumber(camera.rotationOrbit, 1),
  ].join(',')
}

function linkNumber(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits))
  // -0.04 rounds to -0, which would be written "-0".
  return (rounded === 0 ? 0 : rounded).toString()
}
