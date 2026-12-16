import { vi } from 'vitest'
import type {
  AnnotationSetsModel,
  AnnotationsSectionModel,
  GeometricShapesModel,
  MetadataTracksModel,
  SelectionListModel,
} from '../features/sections/annotationsSectionModel'
import type {
  CellAppearanceModel,
  CellColourModel,
  CellsSectionModel,
  GeneSelectionModel,
} from '../features/sections/cellsSectionModel'
import type {
  DatasetDiagnosticsModel,
  DatasetInfoModel,
  DatasetViewOptionsModel,
  OpenDatasetModel,
  ShareLinkModel,
} from '../features/sections/datasetInfoModel'
import type {
  CustomImageLayersModel,
  ImageSectionModel,
} from '../features/sections/imageSectionModel'
import type {
  TranscriptFeatureModel,
  TranscriptsSectionModel,
} from '../features/sections/transcriptsSectionModel'
import { ShownMorphologyFrame } from '../features/morphology/morphologyFrame'
import type {
  MeasureToolModel,
  ViewSettingsModel,
} from '../features/sections/viewSettingsModel'
import type { EmbeddingModel } from '../features/sections/embeddingModel'
import type { PlotsModel } from '../features/plots/usePlotsModel'
import type { CellQueryModel } from '../features/query/useCellQueryModel'
import type { DatasetLibraryModel } from '../features/start/datasetLibraryModel'
import { DEFAULT_EXAMPLES_INDEX_URL } from '../features/start/examplesIndex'
import type { SegmentRegionModel } from '../features/segmentation/useSegmentRegion'
import { DEFAULT_CELLPOSE_MASK_SETTINGS } from '../segmentation/cellposeSettings'
import { DEFAULT_STARDIST_MASK_SETTINGS } from '../segmentation/stardistSettings'
import { SEGMENT_MODEL_OPTIONS } from '../features/segmentation/segmentRegionModel'
import type { ToolGroupModel, TopBarModel } from '../features/shell/topBarModel'
import { toolOptions } from '../features/shell/topBarModel'

// Section models for block and panel tests (plan 15.2-A):
// an idle dataset with every callback a mock, plus the given overrides.

export function testImageSectionModel(
  overrides: Partial<Omit<ImageSectionModel, 'customLayers'>> & {
    readonly customLayers?: Partial<CustomImageLayersModel>
  } = {},
): ImageSectionModel {
  const { customLayers, ...rest } = overrides

  return {
    beside: null,
    opacity: 1,
    onOpacityPercentChange: vi.fn(),
    zStack: undefined,
    requestedZPlane: null,
    onZPlaneChange: vi.fn(),
    timeSeries: undefined,
    requestedTimePoint: null,
    onTimePointChange: vi.fn(),
    positions: undefined,
    requestedPosition: null,
    onPositionChange: vi.fn(),
    imageChoices: null,
    playback: null,
    frame: undefined,
    shownFrame: new ShownMorphologyFrame(),
    volumeView: null,
    channels: [],
    channelSettings: [],
    autoContrastChannelIds: [],
    onAutoContrast: vi.fn(),
    onUpdateChannel: vi.fn(),
    channelSets: null,
    ...rest,
    customLayers: {
      loadEnabled: true,
      layers: [],
      datasetImages: [],
      loadState: { status: 'idle' },
      opacities: {},
      onLoad: vi.fn(async () => true),
      onRemove: vi.fn(),
      onOpacityPercentChange: vi.fn(),
      requestedZPlanes: {},
      onZPlaneChange: vi.fn(),
      requestedTimePoints: {},
      onTimePointChange: vi.fn(),
      ...customLayers,
    },
  }
}

export function testCellsSectionModel(
  overrides: {
    readonly appearance?: Partial<CellAppearanceModel>
    readonly genes?: Partial<GeneSelectionModel>
    readonly colour?: Partial<CellColourModel>
  } = {},
): CellsSectionModel {
  return {
    appearance: {
      available: true,
      nucleusBoundariesAvailable: true,
      showCellBoundaries: true,
      onShowCellBoundariesChange: vi.fn(),
      showNucleusBoundaries: true,
      onShowNucleusBoundariesChange: vi.fn(),
      fillOpacity: 1,
      onFillOpacityPercentChange: vi.fn(),
      boundaryOpacity: 1,
      onBoundaryOpacityPercentChange: vi.fn(),
      pointScale: 1,
      onPointScaleChange: vi.fn(),
      view: null,
      ...overrides.appearance,
    },
    genes: {
      panelState: { status: 'idle' },
      options: [],
      selected: [],
      scoreMode: 'sum',
      onToggle: vi.fn(),
      onSearchColumnChange: vi.fn(),
      onMatrixChange: vi.fn(),
      onApply: vi.fn(),
      savedSets: [],
      onSavedSetsChange: vi.fn(),
      log: vi.fn(),
      onOfferUndo: vi.fn(),
      ...overrides.genes,
    },
    colour: {
      headerCopy: 'Idle',
      statusCopy: '',
      isLoading: false,
      mode: 'transcript-count',
      onModeChange: vi.fn(),
      hasAnnotationColors: false,
      offersDistinct: false,
      distinctCopy: '',
      metadataTracks: [],
      selectedMetadataTrackId: null,
      onMetadataTrackChange: vi.fn(),
      selectedGeneCount: 0,
      scoreMode: 'sum',
      onScoreModeChange: vi.fn(),
      colorScale: 'viridis',
      onColorScaleChange: vi.fn(),
      scaleMin: 0,
      scaleMax: 1,
      autoScaleMax: 1,
      highestScore: 1,
      scaleRange: { min: null, max: null },
      onScaleRangeChange: vi.fn(),
      detailMode: 'auto',
      onDetailModeChange: vi.fn(),
      ...overrides.colour,
    },
  }
}

export function testViewSettingsModel(
  overrides: Partial<Omit<ViewSettingsModel, 'measure'>> & {
    readonly measure?: Partial<MeasureToolModel>
  } = {},
): ViewSettingsModel {
  const { measure, ...rest } = overrides

  return {
    showHoverTooltips: true,
    onShowHoverTooltipsChange: vi.fn(),
    showMinimap: true,
    onShowMinimapChange: vi.fn(),
    showAxes: false,
    onShowAxesChange: vi.fn(),
    showNavigation: true,
    onShowNavigationChange: vi.fn(),
    showLegend: true,
    onShowLegendChange: vi.fn(),
    showScaleBar: true,
    onShowScaleBarChange: vi.fn(),
    coordinateUnit: 'um',
    onCoordinateUnitChange: vi.fn(),
    ...rest,
    measure: {
      enabled: false,
      onEnabledChange: vi.fn(),
      unit: 'um',
      onUnitChange: vi.fn(),
      onClear: vi.fn(),
      ...measure,
    },
  }
}

export function testDatasetInfoModel(
  overrides: {
    readonly open?: Partial<OpenDatasetModel>
    readonly share?: Partial<ShareLinkModel>
    readonly about?: DatasetInfoModel['about']
    readonly collectionAbout?: DatasetInfoModel['collectionAbout']
    readonly viewOptions?: {
      readonly [Key in keyof DatasetViewOptionsModel]?: Partial<
        DatasetViewOptionsModel[Key]
      >
    }
    readonly diagnostics?: Partial<DatasetDiagnosticsModel>
    readonly facts?: DatasetInfoModel['facts']
    readonly slideImages?: DatasetInfoModel['slideImages']
    readonly runMetrics?: DatasetInfoModel['runMetrics']
  } = {},
): DatasetInfoModel {
  return {
    facts: overrides.facts ?? [],
    slideImages: overrides.slideImages ?? null,
    runMetrics: overrides.runMetrics ?? null,
    open: {
      datasetUrl: '',
      onDatasetUrlChange: vi.fn(),
      datasetReader: null,
      onDatasetReaderChange: vi.fn(),
      s3Settings: {},
      onS3SettingsChange: vi.fn(),
      s3Access: { grants: [], onGrant: vi.fn(), onRevoke: vi.fn() },
      shouldLoadMorphology: true,
      onShouldLoadMorphologyChange: vi.fn(),
      morphologyLabel: 'Morphology image',
      boundaryCellLimit: 50_000,
      maxBoundaryCellLimit: 100_000,
      boundaryLimitDisabled: false,
      onBoundaryCellLimitChange: vi.fn(),
      simplifyOutlines: true,
      onSimplifyOutlinesChange: vi.fn(),
      isLoading: false,
      onSubmit: vi.fn((event: { preventDefault: () => void }) => {
        event.preventDefault()
      }),
      onBrowseStructure: vi.fn(),
      zarrStoreAtAddress: false,
      onBrowseFolder: vi.fn(),
      onBrowseLocalFile: vi.fn(),
      ...overrides.open,
    },
    share: {
      canCopyLink: false,
      onCopyLink: vi.fn(async () => 'copied' as const),
      shapesNotice: null,
      contents: () => [],
      leavesOutContrast: false,
      ...overrides.share,
    },
    about: overrides.about ?? null,
    collectionAbout: overrides.collectionAbout ?? null,
    viewOptions: {
      visiumHd: {
        state: { status: 'idle' },
        onBinSizeChange: vi.fn(),
        ...overrides.viewOptions?.visiumHd,
      },
      visium: {
        state: { status: 'idle' },
        disabled: false,
        onImageChange: vi.fn(),
        onViewChange: vi.fn(),
        ...overrides.viewOptions?.visium,
      },
      spatialData: {
        state: { status: 'idle' },
        disabled: false,
        onSelectionChange: vi.fn(),
        ...overrides.viewOptions?.spatialData,
      },
      merscope: {
        state: { status: 'idle' },
        disabled: false,
        onImageChange: vi.fn(),
        ...overrides.viewOptions?.merscope,
      },
      atera: {
        state: { status: 'idle' },
        disabled: false,
        onImageChange: vi.fn(),
        ...overrides.viewOptions?.atera,
      },
    },
    diagnostics: {
      state: { status: 'idle' },
      canRun: false,
      onRun: vi.fn(),
      onDownload: vi.fn(),
      matrixState: { status: 'idle' },
      fallbackNotices: [],
      errors: [],
      log: [],
      onClearLog: vi.fn(),
      layerStack: null,
      ...overrides.diagnostics,
    },
  }
}

export function testTranscriptsSectionModel(
  overrides: Partial<Omit<TranscriptsSectionModel, 'features'>> & {
    readonly features?: Partial<TranscriptFeatureModel>
  } = {},
): TranscriptsSectionModel {
  const { features, ...rest } = overrides

  return {
    loadEnabled: true,
    headerCopy: 'Idle',
    isLoading: false,
    capabilityState: { status: 'idle' },
    layerState: { status: 'idle' },
    visibleEstimate: 0,
    show: false,
    onShowChange: vi.fn(),
    detailMode: 'auto',
    onDetailModeChange: vi.fn(),
    exactPointLimit: 100_000,
    onExactPointLimitChange: vi.fn(),
    onLoadExactViewport: vi.fn(),
    geneLegend: {
      active: false,
      bySet: false,
      note: null,
      items: [],
      moreCount: 0,
      hiddenCount: 0,
      countTitle: 'Points loaded in view',
      onColorChange: vi.fn(),
      onVisibilityChange: vi.fn(),
      onShowAll: vi.fn(),
    },
    densityColorScale: 'magma',
    onDensityColorScaleChange: vi.fn(),
    densityScaleMax: undefined,
    densityScaleLabels: ['0', '', ''],
    pointColorMode: 'feature',
    onPointColorModeChange: vi.fn(),
    minQv: 20,
    onMinQvChange: vi.fn(),
    geneOnly: true,
    geneOnlyFilterEnabled: true,
    qualityScores: true,
    onGeneOnlyChange: vi.fn(),
    opacity: 1,
    onOpacityPercentChange: vi.fn(),
    pointSize: 2,
    onPointSizeChange: vi.fn(),
    hoveredTranscript: null,
    pinnedTranscript: null,
    onPinTranscript: vi.fn(),
    onClearPinnedTranscript: vi.fn(),
    ...rest,
    features: {
      filterMode: 'all',
      onFilterModeChange: vi.fn(),
      panelState: { status: 'idle' },
      options: [],
      selected: [],
      onToggle: vi.fn(),
      onPick: vi.fn(() => true),
      ...features,
    },
  }
}

export function testAnnotationsSectionModel(
  overrides: {
    readonly headerCopy?: string
    readonly isLoading?: boolean
    readonly sets?: Partial<AnnotationSetsModel>
    readonly metadataTracks?: Partial<MetadataTracksModel>
    readonly selections?: Partial<SelectionListModel>
    readonly shapes?: Partial<GeometricShapesModel>
  } = {},
): AnnotationsSectionModel {
  return {
    headerCopy: overrides.headerCopy ?? 'Idle',
    isLoading: overrides.isLoading ?? false,
    sets: {
      available: true,
      loadEnabled: true,
      selectedGroupId: '',
      groupOptions: [],
      onGroupChange: vi.fn(),
      sectionSplit: null,
      onOpenSections: vi.fn(),
      state: { status: 'idle' },
      groupState: { status: 'idle' },
      onLoad: vi.fn(),
      canClear: false,
      onClear: vi.fn(),
      onExport: vi.fn(),
      onImportFile: vi.fn(),
      importUrl: '',
      onImportUrlChange: vi.fn(),
      isImportingUrl: false,
      onImportUrl: vi.fn(async () => {}),
      importNotice: null,
      importError: null,
      colors: {},
      hiddenSetIds: [],
      hiddenIds: [],
      placedCellIds: null,
      elementNoun: 'cells',
      onColorChange: vi.fn(),
      onSetVisibilityChange: vi.fn(),
      onVisibilityChange: vi.fn(),
      onManyVisibilityChange: vi.fn(),
      onRemove: vi.fn(),
      ...overrides.sets,
    },
    metadataTracks: {
      tracks: [],
      elementNoun: 'cells',
      onRemove: vi.fn(),
      ...overrides.metadataTracks,
    },
    selections: {
      available: true,
      selections: [],
      activeId: null,
      canActivate: true,
      onActivate: vi.fn(),
      onRename: vi.fn(),
      onColorChange: vi.fn(),
      onVisibilityChange: vi.fn(),
      onDelete: vi.fn(),
      onGoTo: vi.fn(),
      ...overrides.selections,
    },
    shapes: {
      enabled: true,
      shapes: [],
      importMessage: null,
      linkNotice: null,
      pixelCoordinatesAvailable: false,
      defaultCoordinateUnit: 'micrometer',
      exportedSelectionCount: 0,
      onImportFile: vi.fn(),
      onExport: vi.fn(),
      onClear: vi.fn(),
      onColorChange: vi.fn(),
      onVisibilityChange: vi.fn(),
      onRemove: vi.fn(),
      ...overrides.shapes,
    },
  }
}

export function testTopBarModel(
  overrides: Partial<Omit<TopBarModel, 'tools'>> & {
    readonly tools?: Partial<ToolGroupModel>
  } = {},
): TopBarModel {
  const { tools, ...rest } = overrides

  return {
    datasetName: 'Sob23 brain',
    summary: { status: 'ready', text: 'Xenium · 1.41 M cells · 5,001 genes' },
    screenshot: null,
    magicLens: {
      radiusMicrometers: 80,
      onRadiusChange: vi.fn(),
      canSummariseView: true,
      onSummariseView: vi.fn(),
    },
    debugMode: false,
    onDebugModeChange: vi.fn(),
    ...rest,
    tools: {
      active: 'pan',
      options: toolOptions({
        datasetReady: true,
        canDrawRoi: true,
        magicLens: { enabled: true },
      }),
      onSelect: vi.fn(),
      ...tools,
    },
  }
}

export function testEmbeddingModel(
  overrides: Partial<EmbeddingModel> = {},
): EmbeddingModel {
  return {
    copy: 'Idle',
    loading: false,
    options: [],
    selectedKind: 'umap',
    onKindChange: vi.fn(),
    canLoad: true,
    onLoad: vi.fn(),
    loadOnOpen: false,
    embedding: null,
    annotationStyles: [],
    roiElementIds: [],
    selectedElementId: null,
    elementLabel: 'cells',
    onSelectElement: vi.fn(),
    datasetUrl: null,
    ...overrides,
  }
}

export function testPlotsModel(overrides: Partial<PlotsModel> = {}): PlotsModel {
  return {
    status: 'Nothing to plot',
    loading: false,
    plotKind: 'dot',
    onPlotKindChange: vi.fn(),
    setOptions: [],
    setId: null,
    onSetChange: vi.fn(),
    scale: 'log1p',
    log1pAvailable: true,
    onScaleChange: vi.fn(),
    colour: 'shared',
    onColourChange: vi.fn(),
    geneOrder: 'listed',
    onGeneOrderChange: vi.fn(),
    includeZeros: true,
    onIncludeZerosChange: vi.fn(),
    showNumbers: false,
    onShowNumbersChange: vi.fn(),
    message: 'Select genes in Cells › Genes to plot them.',
    plot: null,
    notes: [],
    geneErrors: [],
    reading: false,
    onCancel: vi.fn(),
    confirmReadTitle: null,
    onConfirmRead: vi.fn(),
    canRetry: false,
    onRetry: vi.fn(),
    onExportSvg: vi.fn(),
    onExportPng: vi.fn(),
    onExportCsv: vi.fn(),
    exportBackground: 'dark',
    onExportBackgroundChange: vi.fn(),
    pngScale: 2,
    onPngScaleChange: vi.fn(),
    neighbourhood: null,
    scatter: null,
    ...overrides,
  }
}

// A Cell Query window listing `rowCount` cells, c0, c1 and so on, with a
// transcript count of ten times the row.
export function testCellQueryModel(
  overrides: Partial<CellQueryModel> & { readonly rowCount?: number } = {},
): CellQueryModel {
  const { rowCount = 0, ...rest } = overrides
  return {
    status: `${rowCount.toLocaleString()} cells, no conditions`,
    loading: false,
    elementNoun: 'cells',
    mapRows: null,
    showOnMap: true,
    onShowOnMapChange: vi.fn(),
    columnOptions: [],
    conditions: [],
    onAddCondition: vi.fn(),
    onConditionChange: vi.fn(),
    onRemoveCondition: vi.fn(),
    onClearConditions: null,
    matchCount: rowCount,
    totalCount: rowCount,
    matching: false,
    notes: [],
    errors: [],
    table: {
      columns: [
        { id: 'cell:id', label: 'Cell', kind: 'id', removable: false, sort: null },
        {
          id: 'cell:transcripts',
          label: 'Transcript count',
          kind: 'number',
          removable: true,
          sort: null,
        },
      ],
      rowCount,
      cellIdAt: (index) => `c${index}`,
      readValues: async (start, end) =>
        Array.from(
          { length: Math.max(0, Math.min(end, rowCount) - start) },
          (_, offset) => ({
            'cell:transcripts': String((start + offset) * 10),
          }),
        ),
      valuesKey: 'test',
      selectedCellId: null,
      onSelectRow: vi.fn(),
      onSort: vi.fn(),
      addColumnOptions: [],
      onAddColumn: vi.fn(),
      onRemoveColumn: vi.fn(),
      resultKey: 'test',
      cellAt: () => null,
      pictures: null,
      pictureField: null,
      onPictureFieldChange: vi.fn(),
    },
    saveName: '',
    saveNamePlaceholder: 'Query 1',
    onSaveNameChange: vi.fn(),
    canSave: rowCount > 0,
    onSaveClass: vi.fn(),
    exporting: false,
    canExport: rowCount > 0,
    onExportCsv: vi.fn(),
    imageNote: null,
    geneNote: null,
    tableMeasurements: [],
    imageProgress: {
      subscribeProgress: () => () => undefined,
      getProgressVersion: () => 0,
      progress: () => null,
    },
    geneRead: null,
    ...rest,
  }
}

export function testDatasetLibraryModel(
  overrides: Partial<DatasetLibraryModel> = {},
): DatasetLibraryModel {
  return {
    examples: { status: 'idle' },
    examplesIndexUrl: DEFAULT_EXAMPLES_INDEX_URL,
    onLoadExamples: vi.fn(),
    onRetryExamples: vi.fn(),
    recent: [],
    onRemoveRecent: vi.fn(),
    onOpen: vi.fn(),
    onOpenCollection: vi.fn(),
    ...overrides,
  }
}

// Segment Region (plan 45; plan 46): an image's group with one channel
// picked, ready to run Cellpose-SAM.
export function testSegmentRegionModel(
  changes: Partial<SegmentRegionModel> = {},
): SegmentRegionModel {
  return {
    modelOptions: SEGMENT_MODEL_OPTIONS,
    modelId: 'cellpose-sam',
    onModelChange: vi.fn(),
    unsupported: null,
    channelOptions: [
      { key: 'dapi', label: 'DAPI' },
      { key: 'cd45', label: 'CD45' },
    ],
    inputs: [{ channels: ['dapi'], merge: 'max' }],
    onAddInputChannel: vi.fn(),
    onRemoveInputChannel: vi.fn(),
    onInputMergeChange: vi.fn(),
    onAddInput: vi.fn(),
    regionOptions: [{ value: 'viewport', label: 'Viewport' }],
    region: 'viewport',
    onRegionChange: vi.fn(),
    levelOptions: [{ value: 0, label: 'Full (0.21 µm/px)' }],
    level: 0,
    onLevelChange: vi.fn(),
    regionSize: { width: 800, height: 600 },
    sizeDecision: 'run',
    normalisation: [],
    onNormalisationChange: vi.fn(),
    diameter: null,
    onDiameterChange: vi.fn(),
    masks: DEFAULT_CELLPOSE_MASK_SETTINGS,
    onMasksChange: vi.fn(),
    stardistMasks: DEFAULT_STARDIST_MASK_SETTINGS,
    onStardistMasksChange: vi.fn(),
    status: { kind: 'idle' },
    onRun: vi.fn(),
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    result: null,
    previewShown: true,
    onPreviewShownChange: vi.fn(),
    previewColor: '#22d3ee',
    onPreviewColorChange: vi.fn(),
    onClearPreview: vi.fn(),
    onUseAsSegmentation: vi.fn(),
    confirmingReplace: false,
    onConfirmReplace: vi.fn(),
    onCancelReplace: vi.fn(),
    modelKept: true,
    onRemoveModel: vi.fn(),
    compareOptions: [],
    compare: null,
    onCompareChange: vi.fn(),
    comparison: null,
    compareLimit: 100_000,
    onCopyScript: vi.fn(),
    onDownloadScript: vi.fn(),
    onDownloadSettings: vi.fn(),
    onDownloadMask: vi.fn(),
    notice: null,
    linkNotice: null,
    ...changes,
  }
}
