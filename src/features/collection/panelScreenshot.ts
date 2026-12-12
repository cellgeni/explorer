import type { LayersList } from '@deck.gl/core'
import type {
  FlatMorphologyCanvasImage,
  MorphologyCanvasChannel,
} from '../../components/MorphologyCanvas'
import { visibleMorphologyChannels } from '../../components/morphologyCanvasChannels'
import {
  scaleBarModel,
  type MeasurementLine,
  type ViewerDistanceUnit,
} from '../../components/viewerMeasurements'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { OverviewViewState } from '../../rendering/deckLayerTypes'
import type { RoiSelection } from '../../data/roiSelection'
import {
  screenshotMeasurement,
  screenshotSelectionPaths,
} from '../screenshot/screenshotOverlay'
import { screenshotFrame } from '../screenshot/screenshotPlan'
import type { ScreenshotRunner } from '../screenshot/screenshotRunner'
import type {
  ScreenshotPanelSnapshot,
  ScreenshotPoint,
} from '../screenshot/screenshotScene'
import type { DatasetCollectionEntry } from '../../datasets/datasetCollection'
import type { ViewerLegendSection } from '../../components/viewerLegendTypes'

// A panel beside the main view in a screenshot: its image in its own
// channels, its cells and outlines as it draws them, its name, the legend
// of an annotation set of its own (plan 30-D10), the selection drawn in it,
// outlined as the main view's selection is, and its Measure line. It has a
// scale bar where its length unit is known: the open dataset's own panels
// have the main view's, and a section registered to the open dataset (one
// coordinate system) is in µm, as the main view's coordinates are. Another
// section's unit is known only once it is opened (a SpatialData dataset can
// have none), so it has no scale bar.

// The main view's units, as its scale bar shows them.
export interface ScreenshotUnits {
  readonly unit: ViewerDistanceUnit
  readonly micrometersPerPixel: number
  // µm, or "units" without a known physical size.
  readonly label: string
}

// What panels need to be drawn in the main view's screenshots.
export interface LinkedSectionsScreenshot {
  readonly runner: ScreenshotRunner
  readonly units: ScreenshotUnits
  // The open dataset's coordinate system; a section in it shares its units.
  readonly coordinateSystem: string | null
  // Image requests in flight: the budget's limit, as the main view's.
  readonly maxConcurrentTileRequests: number
}

// The units of a panel's scale bar, or null where they are not known.
export function panelScreenshotUnits(
  screenshot: Pick<LinkedSectionsScreenshot, 'units' | 'coordinateSystem'>,
  entry: Pick<DatasetCollectionEntry, 'coordinateSystem'>,
  isOwn: boolean,
): ScreenshotUnits | null {
  if (isOwn) return screenshot.units
  if (
    screenshot.coordinateSystem === null ||
    entry.coordinateSystem !== screenshot.coordinateSystem
  ) {
    return null
  }

  // Another dataset's image has pixels of its own size, so lengths are in
  // the coordinates' unit.
  return { ...screenshot.units, unit: 'um' }
}

// Before a panel has a view (its cells and image still loading).
const NO_VIEW: OverviewViewState = {
  target: [0, 0, 0],
  zoom: 0,
  minZoom: -10,
  maxZoom: 10,
}

export interface PanelScreenshotInput {
  readonly name: string
  readonly origin: ScreenshotPoint
  readonly viewport: { readonly width: number; readonly height: number }
  // Null before the panel has a view.
  readonly viewState: OverviewViewState | null
  // The image's loader and channels while it is drawn, as MorphologyCanvas
  // takes them.
  readonly image: {
    readonly loader: ImagePyramidLoader | null
    readonly channels: readonly MorphologyCanvasChannel[]
    readonly flatImage: FlatMorphologyCanvasImage | null
    // The canvas's opacity (a flat image's); 1 without one.
    readonly opacity?: number
  } | null
  // New layers, as the panel draws them, for pixels `scale` times a CSS
  // pixel's density; null without cells to draw.
  readonly layers: ((scale: number) => LayersList) | null
  // Its own legend; none while it colours its cells as the main view does,
  // whose legend covers them.
  readonly legend?: readonly ViewerLegendSection[]
  // The selection drawn in it, in the coordinates it shows; null or left
  // out without one.
  readonly selection?: RoiSelection | null
  readonly units: ScreenshotUnits | null
  // The finished Measure line, in the coordinates the panel shows, labelled
  // in their unit as on screen.
  readonly measurement?: {
    readonly line: MeasurementLine
    readonly unitLabel: string
  } | null
  readonly loading: boolean
  readonly maxConcurrentTileRequests: number
  readonly viewChangedAt: number
}

export function panelScreenshotSnapshot(
  input: PanelScreenshotInput,
): ScreenshotPanelSnapshot {
  const frame = screenshotFrame(input.viewport)
  const viewState = input.viewState ?? NO_VIEW
  const shown = input.viewState !== null
  const { units, image } = input

  return {
    name: input.name,
    loading: input.loading,
    unitsUnknown: units === null,
    origin: input.origin,
    viewState,
    viewport: frame,
    image: {
      channels:
        shown && image !== null
          ? visibleMorphologyChannels(image.loader, image.channels)
          : [],
      flatImage: shown ? (image?.flatImage ?? null) : null,
      opacity: image?.opacity ?? 1,
    },
    layers: shown ? input.layers : null,
    overlays: {
      scaleBar:
        !shown || units === null
          ? null
          : scaleBarModel(
              viewState,
              frame,
              units.unit,
              units.micrometersPerPixel,
              units.label,
            ),
      axes: null,
      legend: shown ? (input.legend ?? []) : [],
      selections: shown
        ? screenshotSelectionPaths([], input.selection ?? null, null, viewState, frame)
        : [],
      // In the coordinates shown, whatever their image's pixel size, as the
      // panel's Measure tool reads them.
      measurement:
        !shown || input.measurement == null
          ? null
          : screenshotMeasurement(
              input.measurement.line,
              viewState,
              frame,
              'um',
              1,
              input.measurement.unitLabel,
            ),
    },
    cells: null,
    unitLabel: units?.label ?? 'units',
    maxConcurrentTileRequests: input.maxConcurrentTileRequests,
    viewChangedAt: input.viewChangedAt,
  }
}
