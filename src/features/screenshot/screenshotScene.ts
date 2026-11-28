import type { LayersList, OrbitViewState, View } from '@deck.gl/core'
import type { CssViewportSize } from '../../rendering/morphologyCanvas'
import type { ScreenshotOverlayModels } from './screenshotOverlay'
import type { ScreenshotSnapshot } from './screenshotRun'
import { screenshotFrame, type ScreenshotSize } from './screenshotPlan'

// Every viewer shown, in one screenshot: the main view and the panels beside
// it (plan 30), each a section of the collection or the open image again,
// laid out as the screen lays them out. Each viewer is drawn as the main view
// alone is (plan 27): its image at the PNG's density, its cells, and its
// marks. The 1 px lines between them are kept, at the PNG's scale.
//
// A 3D view (the z-stack in 3D, the cells in 3D) takes the main view's place,
// as it covers it on screen; the 3D section stack covers every viewer, so it
// is the whole PNG.

export interface ScreenshotPoint {
  readonly x: number
  readonly y: number
}

// A panel beside the main view, as its source gives it to the runner.
export interface ScreenshotPanelSnapshot extends ScreenshotSnapshot {
  // Its name, as its header shows it.
  readonly name: string
  // Its cells, image or outlines are still being read.
  readonly loading: boolean
  // Its length unit is not known (a section not registered to the open
  // dataset), so it has no scale bar.
  readonly unitsUnknown: boolean
}

// A 3D view, drawn by its Deck alone through its own camera. A perspective
// has no one scale, so it has no scale bar, axes or selections.
export interface ScreenshotOrbitSnapshot {
  // The deck.gl View and view state the screen draws it with.
  readonly orbit: { readonly view: View; readonly viewState: OrbitViewState }
  readonly viewport: CssViewportSize
  readonly origin?: ScreenshotPoint
  // New layers, as the view draws them.
  readonly layers: () => LayersList
  // Its legend; the rest of its marks are none.
  readonly overlays: ScreenshotOverlayModels
  // What it is, as its region is named: "3D view", "3D cells".
  readonly label: string
  // What it shows, for the PNG's description.
  readonly description: string
  // Its data is still being read.
  readonly loading: boolean
  // What it covers on screen: the main view, or every viewer.
  readonly covers: 'main' | 'all'
  readonly viewChangedAt: number
}

export type ScreenshotViewSnapshot = ScreenshotSnapshot | ScreenshotOrbitSnapshot

export function isOrbitSnapshot(
  snapshot: ScreenshotViewSnapshot,
): snapshot is ScreenshotOrbitSnapshot {
  return 'orbit' in snapshot
}

export interface ScreenshotSceneView {
  readonly snapshot: ScreenshotViewSnapshot
  // The name drawn at its top, as its header; null for the main view alone,
  // which shows none.
  readonly name: string | null
  // Its top-left corner in the PNG's frame, in whole CSS pixels.
  readonly x: number
  readonly y: number
  readonly frame: ScreenshotSize
}

export interface ScreenshotScene {
  // The whole PNG, in CSS pixels.
  readonly frame: ScreenshotSize
  // The main view (or the 3D view over it) first, then the panels in
  // reading order.
  readonly views: readonly ScreenshotSceneView[]
  // The views still loading, by name.
  readonly loadingNames: readonly string[]
  // The panels drawn without a scale bar, by name.
  readonly unscaledNames: readonly string[]
  // When any viewer last moved (performance.now() ms).
  readonly viewChangedAt: number
}

// The viewers where they are on screen, moved so the first row and column
// start at 0. Each keeps its own frame: a column 499.33 px wide is drawn
// 499 px wide where it starts, so the lines between them stay whole pixels.
// `main` is the main view, or the 3D view over it.
export function screenshotScene(
  main: ScreenshotViewSnapshot,
  panels: readonly ScreenshotPanelSnapshot[],
  mainName: string | null,
): ScreenshotScene {
  const mainFrame = screenshotFrame(main.viewport)
  const mainLoading = isOrbitSnapshot(main) && main.loading ? [main.label] : []

  if (panels.length === 0) {
    return {
      frame: mainFrame,
      views: [{ snapshot: main, name: null, x: 0, y: 0, frame: mainFrame }],
      loadingNames: mainLoading,
      unscaledNames: [],
      viewChangedAt: main.viewChangedAt,
    }
  }

  const ordered = [...panels].sort(
    (a, b) => originOf(a).y - originOf(b).y || originOf(a).x - originOf(b).x,
  )
  const snapshots: readonly ScreenshotViewSnapshot[] = [main, ...ordered]
  const left = Math.min(...snapshots.map((snapshot) => originOf(snapshot).x))
  const top = Math.min(...snapshots.map((snapshot) => originOf(snapshot).y))
  const views = snapshots.map((snapshot, index): ScreenshotSceneView => {
    const origin = originOf(snapshot)

    return {
      snapshot,
      name: index === 0 ? mainName : (ordered[index - 1]?.name ?? null),
      x: Math.max(0, Math.round(origin.x - left)),
      y: Math.max(0, Math.round(origin.y - top)),
      frame: index === 0 ? mainFrame : screenshotFrame(snapshot.viewport),
    }
  })

  return {
    frame: {
      width: Math.max(...views.map((view) => view.x + view.frame.width)),
      height: Math.max(...views.map((view) => view.y + view.frame.height)),
    },
    views,
    loadingNames: [
      ...mainLoading,
      ...ordered.filter((panel) => panel.loading).map((panel) => panel.name),
    ],
    unscaledNames: ordered
      .filter((panel) => panel.unitsUnknown)
      .map((panel) => panel.name),
    viewChangedAt: Math.max(...snapshots.map((snapshot) => snapshot.viewChangedAt)),
  }
}

function originOf(snapshot: ScreenshotViewSnapshot): ScreenshotPoint {
  return snapshot.origin ?? { x: 0, y: 0 }
}

// The main view of a scene, or the 3D view over it.
export function sceneMainView(scene: ScreenshotScene): ScreenshotSceneView {
  const main = scene.views[0]
  if (main === undefined) throw new Error('A screenshot scene has no view.')
  return main
}

// The deck.gl View of one tile of a 3D view's frame: the whole frame's
// camera, moved so the tile's corner is at the canvas's. A perspective cannot
// be cut into tiles by moving its target, as the 2D view's tiles are.
export function orbitTileView(
  view: View,
  frame: ScreenshotSize,
  tile: { readonly x: number; readonly y: number },
): View {
  return view.clone({ x: -tile.x, y: -tile.y, width: frame.width, height: frame.height })
}
