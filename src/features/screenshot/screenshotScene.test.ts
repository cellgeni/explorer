import { describe, expect, it } from 'vitest'
import type { ScreenshotSnapshot } from './screenshotRun'
import { OrbitView } from '@deck.gl/core'
import {
  orbitTileView,
  screenshotScene,
  type ScreenshotOrbitSnapshot,
  type ScreenshotPanelSnapshot,
} from './screenshotScene'

function snapshot(overrides: Partial<ScreenshotSnapshot> = {}): ScreenshotSnapshot {
  return {
    viewState: { target: [0, 0, 0], zoom: 0, minZoom: -10, maxZoom: 10 },
    viewport: { width: 499.33, height: 899.5 },
    image: { channels: [], flatImage: null, opacity: 1 },
    layers: null,
    overlays: { scaleBar: null, axes: null, legend: [], selections: [] },
    cells: null,
    unitLabel: 'µm',
    maxConcurrentTileRequests: 4,
    viewChangedAt: 0,
    ...overrides,
  }
}

function panel(
  name: string,
  x: number,
  y: number,
  overrides: Partial<ScreenshotPanelSnapshot> = {},
): ScreenshotPanelSnapshot {
  return {
    ...snapshot({ origin: { x, y } }),
    name,
    loading: false,
    unitsUnknown: false,
    ...overrides,
  }
}

describe('screenshot scenes', () => {
  it('is the main view alone, unnamed, where there are no panels', () => {
    const main = snapshot({ origin: { x: 320, y: 48 }, viewChangedAt: 12 })

    expect(screenshotScene(main, [], 'Section 1')).toEqual({
      frame: { width: 499, height: 900 },
      views: [
        { snapshot: main, name: null, x: 0, y: 0, frame: { width: 499, height: 900 } },
      ],
      loadingNames: [],
      unscaledNames: [],
      viewChangedAt: 12,
    })
  })

  it('lays the panels out as on screen, on whole pixels, in reading order', () => {
    // Three columns of 499.33 px with 1 px between them, the page's
    // left drawer 320 px wide.
    const scene = screenshotScene(
      snapshot({ origin: { x: 320, y: 48 } }),
      [panel('C', 1320.67, 48), panel('B', 820.33, 48)],
      'A',
    )

    expect(
      scene.views.map(({ name, x, y, frame }) => ({ name, x, y, ...frame })),
    ).toEqual([
      { name: 'A', x: 0, y: 0, width: 499, height: 900 },
      { name: 'B', x: 500, y: 0, width: 499, height: 900 },
      { name: 'C', x: 1001, y: 0, width: 499, height: 900 },
    ])
    expect(scene.frame).toEqual({ width: 1500, height: 900 })
  })

  it('stacks them in a 2 by 2 grid, or a column, as the screen does', () => {
    const grid = screenshotScene(
      snapshot({ origin: { x: 0, y: 0 } }),
      [panel('D', 500.5, 900.5), panel('C', 0, 900.5), panel('B', 500.5, 0)],
      'A',
    )

    expect(
      grid.views.map(({ name, x, y }) => `${name ?? ''} ${x.toString()},${y.toString()}`),
    ).toEqual(['A 0,0', 'B 501,0', 'C 0,901', 'D 501,901'])
    expect(grid.frame).toEqual({ width: 1000, height: 1801 })
  })

  it('lists the panels still loading and those without a scale bar', () => {
    const scene = screenshotScene(
      snapshot({ origin: { x: 0, y: 0 }, viewChangedAt: 5 }),
      [
        panel('B', 500, 0, { loading: true, viewChangedAt: 40 }),
        panel('C', 1000, 0, { unitsUnknown: true }),
      ],
      null,
    )

    expect(scene.loadingNames).toEqual(['B'])
    expect(scene.unscaledNames).toEqual(['C'])
    expect(scene.viewChangedAt).toBe(40)
    expect(scene.views[0]?.name).toBeNull()
  })

  it('puts a 3D view in the main view’s place, and names it while it loads', () => {
    const volume: ScreenshotOrbitSnapshot = {
      orbit: {
        view: new OrbitView({ id: 'volume' }),
        viewState: { target: [0, 0, 0], zoom: 0 },
      },
      viewport: { width: 499.33, height: 899.5 },
      origin: { x: 0, y: 0 },
      layers: () => [],
      overlays: { scaleBar: null, axes: null, legend: [], selections: [] },
      label: '3D view',
      description: '3D view of the z-stack',
      loading: true,
      covers: 'main',
      viewChangedAt: 9,
    }

    expect(screenshotScene(volume, [], null)).toMatchObject({
      frame: { width: 499, height: 900 },
      views: [{ snapshot: volume, name: null }],
      loadingNames: ['3D view'],
    })
    expect(
      screenshotScene(volume, [panel('B', 500.33, 0)], 'A').views.map(
        (view) => view.name,
      ),
    ).toEqual(['A', 'B'])
  })

  it('cuts a 3D view into tiles by moving the whole frame’s camera', () => {
    const view = new OrbitView({ id: 'volume', orbitAxis: 'Y', fovy: 50 })
    const tile = orbitTileView(view, { width: 3000, height: 1800 }, { x: 2048, y: 1024 })

    expect(tile).toBeInstanceOf(OrbitView)
    expect(tile.id).toBe('volume')
    expect(tile.props).toMatchObject({
      orbitAxis: 'Y',
      fovy: 50,
      x: -2048,
      y: -1024,
      width: 3000,
      height: 1800,
    })
  })
})
