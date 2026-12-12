import { describe, expect, it, vi } from 'vitest'
import { micrometers } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import {
  panelScreenshotSnapshot,
  panelScreenshotUnits,
  type PanelScreenshotInput,
  type ScreenshotUnits,
} from './panelScreenshot'

const units: ScreenshotUnits = { unit: 'px', micrometersPerPixel: 0.5, label: 'µm' }
const screenshot = { units, coordinateSystem: 'serial' }
const loader = { url: 'https://example.test/b.ome.zarr' } as ImagePyramidLoader

function input(overrides: Partial<PanelScreenshotInput> = {}): PanelScreenshotInput {
  return {
    name: 'Section 2',
    origin: { x: 640.5, y: 48 },
    viewport: { width: 639.5, height: 800 },
    viewState: { target: [100, -50, 0], zoom: 1, minZoom: -10, maxZoom: 10 },
    image: {
      loader,
      channels: [
        { id: 'dapi', loader, enabled: true, color: [0, 0, 255] },
        { id: 'cd3', loader, enabled: false, color: [255, 0, 0] },
      ],
      flatImage: null,
    },
    layers: vi.fn(() => []),
    units: { ...units, unit: 'um' },
    loading: false,
    maxConcurrentTileRequests: 4,
    viewChangedAt: 7,
    ...overrides,
  }
}

describe('panels in a screenshot', () => {
  it('gives the open dataset’s own panels the main view’s units', () => {
    expect(panelScreenshotUnits(screenshot, {}, true)).toBe(units)
  })

  it('measures a registered section in µm, its image pixels being its own', () => {
    expect(
      panelScreenshotUnits(screenshot, { coordinateSystem: 'serial' }, false),
    ).toEqual({ unit: 'um', micrometersPerPixel: 0.5, label: 'µm' })
  })

  it('knows no unit for a section in another coordinate system, or none', () => {
    expect(panelScreenshotUnits(screenshot, { coordinateSystem: 'other' }, false)).toBe(
      null,
    )
    expect(panelScreenshotUnits(screenshot, {}, false)).toBe(null)
    expect(panelScreenshotUnits({ units, coordinateSystem: null }, {}, false)).toBeNull()
  })

  it('draws the panel’s shown channels, its cells and a scale bar', () => {
    const snapshot = panelScreenshotSnapshot(input())

    expect(snapshot).toMatchObject({
      name: 'Section 2',
      origin: { x: 640.5, y: 48 },
      viewport: { width: 640, height: 800 },
      unitsUnknown: false,
      unitLabel: 'µm',
      cells: null,
      viewChangedAt: 7,
    })
    expect(snapshot.image.channels.map((channel) => channel.id)).toEqual(['dapi'])
    expect(snapshot.layers).not.toBeNull()
    expect(snapshot.overlays.scaleBar?.label).toMatch(/ µm$/)
    expect(snapshot.overlays).toMatchObject({ axes: null, legend: [], selections: [] })
  })

  it('draws a flat image at the opacity the panel does', () => {
    const flat = {
      url: 'https://example.test/t.png',
      scaleFactor: 1,
      micrometersPerPixel: 1,
    }
    const image = (opacity?: number) =>
      panelScreenshotSnapshot(
        input({
          image: {
            loader: null,
            channels: [],
            flatImage: flat,
            ...(opacity === undefined ? {} : { opacity }),
          },
        }),
      ).image.opacity

    expect(image(0.4)).toBe(0.4)
    expect(image()).toBe(1)
  })

  it('draws its finished Measure line, labelled in the unit it shows', () => {
    const line = {
      start: { x: micrometers(90), y: micrometers(50) },
      end: { x: micrometers(110), y: micrometers(50) },
    }
    const measured = (viewState: PanelScreenshotInput['viewState']) =>
      panelScreenshotSnapshot(
        input({ viewState, measurement: { line, unitLabel: 'units' } }),
      ).overlays.measurement

    // In the coordinates shown, whatever the main view's pixel size.
    expect(measured(input().viewState)).toMatchObject({
      start: { x: 300, y: 400 },
      end: { x: 340, y: 400 },
      label: '20 units',
    })
    expect(measured(null)).toBeNull()
    expect(panelScreenshotSnapshot(input()).overlays.measurement).toBeNull()
  })

  it('has no scale bar where its unit is not known', () => {
    const snapshot = panelScreenshotSnapshot(input({ units: null }))

    expect(snapshot.overlays.scaleBar).toBeNull()
    expect(snapshot.unitsUnknown).toBe(true)
    expect(snapshot.unitLabel).toBe('units')
  })

  it('draws the legend of an annotation set of its own', () => {
    const legend = [
      {
        kind: 'categories' as const,
        id: 'cells',
        title: 'Cell state',
        items: [{ id: 'T', label: 'T', color: '#ff0000', count: 3, visible: true }],
      },
    ]

    expect(panelScreenshotSnapshot(input({ legend })).overlays.legend).toBe(legend)
    expect(
      panelScreenshotSnapshot(input({ legend, viewState: null })).overlays.legend,
    ).toEqual([])
  })

  it('outlines the selection drawn in it, as the main view’s selection', () => {
    // 20 µm square around the view's centre (100, 50), at 2 px per µm on a
    // 640 × 800 frame.
    const selection = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(90),
        maxX: micrometers(110),
        minY: micrometers(40),
        maxY: micrometers(60),
      },
    }
    const [path, ...rest] = panelScreenshotSnapshot(input({ selection })).overlays
      .selections

    expect(rest).toEqual([])
    expect(path).toMatchObject({ color: null, saved: false })
    for (const value of ['300', '340', '380', '420']) {
      expect(path?.d).toContain(value)
    }
    // Without a view, nothing is outlined.
    expect(
      panelScreenshotSnapshot(input({ selection, viewState: null })).overlays.selections,
    ).toEqual([])
  })

  it('draws nothing but its place before it has a view', () => {
    const snapshot = panelScreenshotSnapshot(input({ viewState: null, loading: true }))

    expect(snapshot.image).toEqual({ channels: [], flatImage: null, opacity: 1 })
    expect(snapshot.layers).toBeNull()
    expect(snapshot.overlays.scaleBar).toBeNull()
    expect(snapshot.loading).toBe(true)
    expect(snapshot.viewport).toEqual({ width: 640, height: 800 })
  })
})
