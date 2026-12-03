import { useState, type Dispatch, type SetStateAction } from 'react'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import type {
  AnnotationGroupState,
  AnnotationState,
  PlacedCellIds,
} from '../annotations/annotationModel'
import type {
  GeoJsonCoordinateUnit,
  GeometricAnnotationFeature,
  GeometricAnnotationImportMessage,
} from '../annotations/geometricAnnotationModel'
import type { SectionSplitLink } from '../collection/sectionSplitModel'
import { formatStructuredError, type StructuredLoadError } from '../errors/loadErrorModel'
import type { SavedSelection } from '../roi/selectionListModel'
import type { SelectionList } from '../roi/useSelectionList'
import type { AnnotationGroupOption } from '../../data/annotation'

// Annotation sets and their labels, metadata tracks, selections and GeoJSON
// shapes (plan 15.2-A). The sets and tracks are in the Cells
// section's Clusters (D4); selections (15.4-A) and shapes are in the
// Annotations section.
export interface AnnotationsSectionModel {
  // The header chip.
  readonly headerCopy: string
  readonly isLoading: boolean
  readonly sets: AnnotationSetsModel
  readonly metadataTracks: MetadataTracksModel
  readonly selections: SelectionListModel
  readonly shapes: GeometricShapesModel
}

// Saved selections (15.4-A): one row each, with colour, visibility, name,
// Go To, rename and delete. Choosing a name shows it in the Selection card.
export interface SelectionListModel {
  // False on an image, where drawing makes shapes.
  readonly available: boolean
  readonly selections: readonly SavedSelection[]
  readonly activeId: string | null
  readonly canActivate: boolean
  readonly onActivate: (id: string) => void
  readonly onRename: (id: string, name: string) => void
  readonly onColorChange: (id: string, color: string) => void
  readonly onVisibilityChange: (id: string, visible: boolean) => void
  readonly onDelete: (id: string) => void
  readonly onGoTo: (id: string) => void
}

export interface AnnotationSetsModel {
  // False only on an image, where shapes are all that can be loaded.
  readonly available: boolean
  readonly loadEnabled: boolean
  readonly selectedGroupId: string
  readonly groupOptions: readonly AnnotationGroupOption[]
  readonly onGroupChange: (groupId: string) => void
  // Opens an AnnData table's sections as a collection, in place.
  readonly sectionSplit: SectionSplitLink | null
  readonly onOpenSections: (collectionUrl: string) => void
  readonly state: AnnotationState
  readonly groupState: AnnotationGroupState
  readonly onLoad: () => void
  // Clearing also removes metadata tracks.
  readonly canClear: boolean
  readonly onClear: () => void
  readonly onExport: () => void
  readonly onImportFile: (file: File | null) => void
  readonly importUrl: string
  readonly onImportUrlChange: (url: string) => void
  readonly isImportingUrl: boolean
  // Keeps the address in the field when the labels were imported.
  readonly onImportUrl: (url: string) => Promise<void>
  // How many imported cells are not on the map, if any.
  readonly importNotice: string | null
  // Why the last import failed; the labels already loaded stay.
  readonly importError: string | null
  readonly colors: Readonly<Record<string, string>>
  readonly hiddenSetIds: readonly string[]
  readonly hiddenIds: readonly string[]
  // Set when some cells are not on the map (Visium spots off the tissue),
  // so label counts leave them out.
  readonly placedCellIds: PlacedCellIds | null
  // What the counts count, plural: cells, spots or bins.
  readonly elementNoun: string
  readonly onColorChange: (annotationId: string, color: string) => void
  readonly onSetVisibilityChange: (setId: string, visible: boolean) => void
  // `only`: show only this class (Alt- or Shift-click, or Enter).
  readonly onVisibilityChange: (
    annotationId: string,
    visible: boolean,
    only?: boolean,
  ) => void
  // Every class of a set at once.
  readonly onManyVisibilityChange: (
    annotationIds: readonly string[],
    visible: boolean,
  ) => void
  readonly onRemove: (annotationId: string) => void
}

export interface MetadataTracksModel {
  readonly tracks: readonly ContinuousCellMetadataTrack[]
  readonly elementNoun: string
  readonly onRemove: (trackId: string) => void
}

export interface GeometricShapesModel {
  readonly enabled: boolean
  readonly shapes: readonly GeometricAnnotationFeature[]
  // Why the last import added no shapes, or what it left out.
  readonly importMessage: GeometricAnnotationImportMessage | null
  // What the share link leaves out of the shapes, such as that they are too
  // large for it; null when it keeps them all.
  readonly linkNotice: string | null
  // Whether shapes can be read and written in the image's pixels, and the
  // units used until others are chosen.
  readonly pixelCoordinatesAvailable: boolean
  readonly defaultCoordinateUnit: GeoJsonCoordinateUnit
  // Saved selections Export GeoJSON writes with the shapes.
  readonly exportedSelectionCount: number
  readonly onImportFile: (file: File | null, unit: GeoJsonCoordinateUnit) => void
  readonly onExport: (unit: GeoJsonCoordinateUnit) => void
  readonly onClear: () => void
  readonly onColorChange: (annotationId: string, color: string) => void
  readonly onVisibilityChange: (annotationId: string, visible: boolean) => void
  readonly onRemove: (annotationId: string) => void
}

export interface AnnotationsSectionModelInput {
  readonly annotationColors: Readonly<Record<string, string>>
  readonly annotationGroupOptions: readonly AnnotationGroupOption[]
  readonly annotationGroupState: AnnotationGroupState
  readonly annotationHeaderCopy: string
  readonly annotationImportError: StructuredLoadError | null
  readonly annotationImportNotice: string | null
  readonly annotationImportUrl: string
  readonly annotationPlacedCellIds: PlacedCellIds | null
  readonly annotationState: AnnotationState
  readonly cellMetadataTracks: readonly ContinuousCellMetadataTrack[]
  readonly elementNoun: string
  readonly geometricAnnotationDefaultUnit: GeoJsonCoordinateUnit
  readonly geometricAnnotationImportMessage: GeometricAnnotationImportMessage | null
  readonly geometricAnnotationLinkNotice: string | null
  readonly geometricAnnotationPixelsAvailable: boolean
  readonly geometricAnnotations: readonly GeometricAnnotationFeature[]
  readonly geometricAnnotationsEnabled: boolean
  readonly handleAnnotationColorChange: (annotationId: string, color: string) => void
  readonly handleAnnotationGroupChange: (groupId: string) => void
  readonly handleAnnotationSetVisibilityChange: (setId: string, visible: boolean) => void
  readonly handleAnnotationVisibilityChange: (
    annotationId: string,
    visible: boolean,
    only?: boolean,
  ) => void
  readonly handleAnnotationsVisibilityChange: (
    annotationIds: readonly string[],
    visible: boolean,
  ) => void
  readonly handleClearAnnotations: () => void
  readonly handleClearGeometricAnnotations: () => void
  readonly handleExportAnnotations: () => void
  readonly handleExportGeometricAnnotations: (
    unit: GeoJsonCoordinateUnit,
    selections: readonly SavedSelection[],
  ) => void
  readonly handleGeometricAnnotationColorChange: (
    annotationId: string,
    color: string,
  ) => void
  readonly handleGeometricAnnotationVisibilityChange: (
    annotationId: string,
    visible: boolean,
  ) => void
  readonly handleImportAnnotationUrl: (url: string) => Promise<boolean>
  readonly handleImportAnnotations: (file: File | null) => Promise<void>
  readonly handleImportGeometricAnnotations: (
    file: File | null,
    unit: GeoJsonCoordinateUnit,
  ) => Promise<void>
  readonly handleLoadAnnotations: () => void
  readonly handleRemoveAnnotation: (annotationId: string) => void
  readonly handleRemoveCellMetadataTrack: (trackId: string) => void
  readonly handleRemoveGeometricAnnotation: (annotationId: string) => void
  readonly hiddenAnnotationIds: readonly string[]
  readonly hiddenAnnotationSetIds: readonly string[]
  readonly loadEnabled: boolean
  readonly onOpenSections: (collectionUrl: string) => void
  readonly sectionSplit: SectionSplitLink | null
  readonly selectedAnnotationGroupId: string
  readonly selectionList: SelectionList
  readonly selectionsAvailable: boolean
  readonly setAnnotationImportUrl: Dispatch<SetStateAction<string>>
}

export function useAnnotationsSectionModel({
  annotationColors,
  annotationGroupOptions,
  annotationGroupState,
  annotationHeaderCopy,
  annotationImportError,
  annotationImportNotice,
  annotationImportUrl,
  annotationPlacedCellIds,
  annotationState,
  cellMetadataTracks,
  elementNoun,
  geometricAnnotationDefaultUnit,
  geometricAnnotationImportMessage,
  geometricAnnotationLinkNotice,
  geometricAnnotationPixelsAvailable,
  geometricAnnotations,
  geometricAnnotationsEnabled,
  handleAnnotationColorChange,
  handleAnnotationGroupChange,
  handleAnnotationSetVisibilityChange,
  handleAnnotationVisibilityChange,
  handleAnnotationsVisibilityChange,
  handleClearAnnotations,
  handleClearGeometricAnnotations,
  handleExportAnnotations,
  handleExportGeometricAnnotations,
  handleGeometricAnnotationColorChange,
  handleGeometricAnnotationVisibilityChange,
  handleImportAnnotationUrl,
  handleImportAnnotations,
  handleImportGeometricAnnotations,
  handleLoadAnnotations,
  handleRemoveAnnotation,
  handleRemoveCellMetadataTrack,
  handleRemoveGeometricAnnotation,
  hiddenAnnotationIds,
  hiddenAnnotationSetIds,
  loadEnabled,
  onOpenSections,
  sectionSplit,
  selectedAnnotationGroupId,
  selectionList,
  selectionsAvailable,
  setAnnotationImportUrl,
}: AnnotationsSectionModelInput): AnnotationsSectionModel {
  const [isImportingUrl, setIsImportingUrl] = useState(false)
  const exportedSelections = selectionsAvailable ? selectionList.selections : []

  return {
    headerCopy: annotationHeaderCopy,
    isLoading:
      annotationState.status === 'loading' || annotationGroupState.status === 'loading',
    sets: {
      available:
        !geometricAnnotationsEnabled ||
        loadEnabled ||
        annotationState.status !== 'idle' ||
        annotationGroupState.status !== 'idle' ||
        cellMetadataTracks.length > 0,
      loadEnabled,
      selectedGroupId: selectedAnnotationGroupId,
      groupOptions: annotationGroupOptions,
      onGroupChange: handleAnnotationGroupChange,
      sectionSplit,
      onOpenSections,
      state: annotationState,
      groupState: annotationGroupState,
      onLoad: handleLoadAnnotations,
      canClear: annotationState.status === 'ready' || cellMetadataTracks.length > 0,
      onClear: handleClearAnnotations,
      onExport: handleExportAnnotations,
      onImportFile: (file) => {
        void handleImportAnnotations(file)
      },
      importUrl: annotationImportUrl,
      onImportUrlChange: setAnnotationImportUrl,
      isImportingUrl,
      onImportUrl: async (url) => {
        setIsImportingUrl(true)
        try {
          const imported = await handleImportAnnotationUrl(url)

          if (imported) {
            setAnnotationImportUrl(url)
          }
        } finally {
          setIsImportingUrl(false)
        }
      },
      importNotice: annotationImportNotice,
      importError:
        annotationImportError === null
          ? null
          : formatStructuredError(annotationImportError),
      colors: annotationColors,
      hiddenSetIds: hiddenAnnotationSetIds,
      hiddenIds: hiddenAnnotationIds,
      placedCellIds: annotationPlacedCellIds,
      elementNoun,
      onColorChange: handleAnnotationColorChange,
      onSetVisibilityChange: handleAnnotationSetVisibilityChange,
      onVisibilityChange: handleAnnotationVisibilityChange,
      onManyVisibilityChange: handleAnnotationsVisibilityChange,
      onRemove: handleRemoveAnnotation,
    },
    metadataTracks: {
      tracks: cellMetadataTracks,
      elementNoun,
      onRemove: handleRemoveCellMetadataTrack,
    },
    selections: {
      available: selectionsAvailable,
      selections: selectionList.selections,
      activeId: selectionList.activeId,
      canActivate: selectionList.canActivate,
      onActivate: selectionList.onActivate,
      onRename: selectionList.onRename,
      onColorChange: selectionList.onColorChange,
      onVisibilityChange: selectionList.onVisibilityChange,
      onDelete: selectionList.onDelete,
      onGoTo: selectionList.onGoTo,
    },
    shapes: {
      enabled: geometricAnnotationsEnabled,
      shapes: geometricAnnotations,
      importMessage: geometricAnnotationImportMessage,
      linkNotice: geometricAnnotationLinkNotice,
      pixelCoordinatesAvailable: geometricAnnotationPixelsAvailable,
      defaultCoordinateUnit: geometricAnnotationDefaultUnit,
      exportedSelectionCount: exportedSelections.length,
      onImportFile: (file, unit) => {
        void handleImportGeometricAnnotations(file, unit)
      },
      onExport: (unit) => {
        handleExportGeometricAnnotations(unit, exportedSelections)
      },
      onClear: handleClearGeometricAnnotations,
      onColorChange: handleGeometricAnnotationColorChange,
      onVisibilityChange: handleGeometricAnnotationVisibilityChange,
      onRemove: handleRemoveGeometricAnnotation,
    },
  }
}
