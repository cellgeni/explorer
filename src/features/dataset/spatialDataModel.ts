import type {
  SpatialDataImageLayer,
  SpatialDataSelection,
  SpatialDataSummary,
} from '../../datasets/spatialDataDataset'
import { describeAffineTurn } from '../../datasets/spatialDataTransforms'
import type { SpatialDataUnits } from '../../datasets/spatialDataUnits'

export type SpatialDataControlState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'ready' | 'loading'
      readonly table?: string
      readonly tables: readonly string[]
      readonly coordinateSystem: string
      readonly coordinateSystems: readonly string[]
      readonly image?: string
      readonly images: readonly string[]
      // The coordinate system's other images, offered as image layers.
      readonly imageLayers: readonly SpatialDataImageLayer[]
      // The nucleus shapes element, when the store has one.
      readonly nuclei?: string
      // The points element shown as transcripts, when the store has one.
      readonly points?: string
      // The labels the table annotates, the shapes elements that can place
      // its rows instead, and the one that does.
      readonly cellLabels: readonly string[]
      readonly cellShapesOptions: readonly string[]
      readonly cellShapes?: string
      readonly units: SpatialDataUnits
      readonly selection: SpatialDataSelection
    }

export const IDLE_SPATIALDATA_CONTROL_STATE: SpatialDataControlState = { status: 'idle' }

// The activity log's line for the view a store opened with. An image whose
// affine rotates or shears it says by how much, since it is drawn turned.
export function spatialDataViewLogLine(summary: SpatialDataSummary): string {
  const image =
    summary.image === undefined
      ? 'none'
      : summary.imageTurn === undefined
        ? summary.image
        : `${summary.image} (${describeAffineTurn(summary.imageTurn)}, drawn in place)`

  return `SpatialData view: coordinate system ${summary.coordinateSystem}; image ${image}; table ${
    summary.table ?? 'none'
  }${summary.cellShapes === undefined ? '' : `; cells from shapes ${summary.cellShapes}`}${
    summary.points === undefined ? '' : `; transcripts from points ${summary.points}`
  }${
    summary.skippedElements.length > 0
      ? `; not shown ${summary.skippedElements.join(', ')}`
      : ''
  }`
}

export function spatialDataControlReady(
  summary: SpatialDataSummary,
  selection: SpatialDataSelection,
): SpatialDataControlState {
  return {
    status: 'ready',
    ...(summary.table === undefined ? {} : { table: summary.table }),
    tables: summary.tables,
    coordinateSystem: summary.coordinateSystem,
    coordinateSystems: summary.coordinateSystems,
    ...(summary.image === undefined ? {} : { image: summary.image }),
    images: summary.images,
    imageLayers: summary.imageLayers,
    ...(summary.nuclei === undefined ? {} : { nuclei: summary.nuclei }),
    ...(summary.points === undefined ? {} : { points: summary.points }),
    cellLabels: summary.cellLabels,
    cellShapesOptions: summary.cellShapesOptions,
    ...(summary.cellShapes === undefined ? {} : { cellShapes: summary.cellShapes }),
    units: summary.units,
    selection,
  }
}

export function spatialDataControlLoading(
  state: SpatialDataControlState,
  selection: SpatialDataSelection,
): SpatialDataControlState {
  return state.status === 'idle' ? state : { ...state, status: 'loading', selection }
}

// The view on screen again, shown with `selection`, once a change's reload
// is cancelled or fails.
export function spatialDataControlRestored(
  state: SpatialDataControlState,
  selection: SpatialDataSelection,
): SpatialDataControlState {
  return state.status === 'idle' ? state : { ...state, status: 'ready', selection }
}

// Selection fields restored from or written to the shareable URL hash.
export function spatialDataSelectionFromShareable(state: {
  readonly spatialDataTable?: string
  readonly spatialDataCoordinateSystem?: string
  readonly spatialDataImage?: string
  readonly spatialDataMicrometersPerUnit?: number
  readonly spatialDataCellShapes?: string
}): SpatialDataSelection {
  return {
    ...(state.spatialDataTable === undefined ? {} : { table: state.spatialDataTable }),
    ...(state.spatialDataCoordinateSystem === undefined
      ? {}
      : { coordinateSystem: state.spatialDataCoordinateSystem }),
    ...(state.spatialDataImage === undefined ? {} : { image: state.spatialDataImage }),
    ...(state.spatialDataMicrometersPerUnit === undefined
      ? {}
      : { micrometersPerUnit: state.spatialDataMicrometersPerUnit }),
    ...(state.spatialDataCellShapes === undefined
      ? {}
      : { cellShapes: state.spatialDataCellShapes }),
  }
}

export function spatialDataSelectionToShareable(state: SpatialDataControlState): {
  readonly spatialDataTable?: string
  readonly spatialDataCoordinateSystem?: string
  readonly spatialDataImage?: string
  readonly spatialDataMicrometersPerUnit?: number
  readonly spatialDataCellShapes?: string
} {
  if (state.status === 'idle') {
    return {}
  }

  const { table, coordinateSystem, image, micrometersPerUnit, cellShapes } =
    state.selection

  return {
    ...(table === undefined ? {} : { spatialDataTable: table }),
    ...(coordinateSystem === undefined
      ? {}
      : { spatialDataCoordinateSystem: coordinateSystem }),
    ...(image === undefined ? {} : { spatialDataImage: image }),
    ...(micrometersPerUnit === undefined
      ? {}
      : { spatialDataMicrometersPerUnit: micrometersPerUnit }),
    ...(cellShapes === undefined ? {} : { spatialDataCellShapes: cellShapes }),
  }
}
