import type { ScreenshotSnapshot } from './screenshotRun'
import { screenshotFrame, type ScreenshotSize } from './screenshotPlan'

// Every viewer shown, in one screenshot: the main view and the panels beside
// it (plan 30), each a section of the collection or the open image again,
// laid out as the screen lays them out. Each viewer is drawn as the main view
// alone is (plan 27): its image at the PNG's density, its cells, and its
// marks. The 1 px lines between them are kept, at the PNG's scale.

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

export interface ScreenshotSceneView {
  readonly snapshot: ScreenshotSnapshot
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
  // The main view first, then the panels in reading order.
  readonly views: readonly ScreenshotSceneView[]
  // The panels still loading, by name.
  readonly loadingNames: readonly string[]
  // The panels drawn without a scale bar, by name.
  readonly unscaledNames: readonly string[]
  // When any viewer last moved (performance.now() ms).
  readonly viewChangedAt: number
}

// The viewers where they are on screen, moved so the first row and column
// start at 0. Each keeps its own frame: a column 499.33 px wide is drawn
// 499 px wide where it starts, so the lines between them stay whole pixels.
export function screenshotScene(
  main: ScreenshotSnapshot,
  panels: readonly ScreenshotPanelSnapshot[],
  mainName: string | null,
): ScreenshotScene {
  const mainFrame = screenshotFrame(main.viewport)

  if (panels.length === 0) {
    return {
      frame: mainFrame,
      views: [{ snapshot: main, name: null, x: 0, y: 0, frame: mainFrame }],
      loadingNames: [],
      unscaledNames: [],
      viewChangedAt: main.viewChangedAt,
    }
  }

  const ordered = [...panels].sort(
    (a, b) => originOf(a).y - originOf(b).y || originOf(a).x - originOf(b).x,
  )
  const snapshots: readonly ScreenshotSnapshot[] = [main, ...ordered]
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
    loadingNames: ordered.filter((panel) => panel.loading).map((panel) => panel.name),
    unscaledNames: ordered
      .filter((panel) => panel.unitsUnknown)
      .map((panel) => panel.name),
    viewChangedAt: Math.max(...snapshots.map((snapshot) => snapshot.viewChangedAt)),
  }
}

function originOf(snapshot: ScreenshotSnapshot): ScreenshotPoint {
  return snapshot.origin ?? { x: 0, y: 0 }
}

// The main view of a scene.
export function sceneMainView(scene: ScreenshotScene): ScreenshotSceneView {
  const main = scene.views[0]
  if (main === undefined) throw new Error('A screenshot scene has no view.')
  return main
}
