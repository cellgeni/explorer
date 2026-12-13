import { useCallback, useMemo, useState } from 'react'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import type { AnnotationColorStyle } from '../../rendering/cellStyling'
import type { SavedSelection } from '../roi/selectionListModel'
import type { GeneExpressionColorScale } from '../../rendering/deckLayerTypes'
import type {
  AnnotationLoader,
  RoiCellsLoader,
  SpatialDatasetLoader,
} from '../app-shell/appDependencies'
import {
  downloadBlob,
  downloadTextFile,
  type AppendDebugEvent,
} from '../app-shell/appRuntimeModel'
import type { CollectionPreviewLoaders } from '../collection/collectionPreviewData'
import {
  collectionPlotsMessage,
  collectionPlotsStatus,
  collectionPlotsView,
  collectionReadTitle,
  type CollectionPlotsView,
} from './collectionPlotsModel'
import { dotPlotModel } from './dotPlot'
import { heatmapModel } from './heatmap'
import {
  documentPlotPaint,
  plotFileName,
  plotFileNameForName,
  plotPngBlob,
  plotStatsCsv,
  type PlotExportBackground,
  type PlotPngScale,
} from './plotExport'
import { orderPlotGenes } from './plotGeneOrder'
import type { PlotColourMode, PlotGene, PlotGeneOrder, PlotKind } from './plotModel'
import type { PlotGroupsSummary, PlotScale } from './plotStats'
import {
  formatReadSize,
  PLOT_MAX_GENES,
  PLOT_READ_MAX_BYTES,
  plotGenesPhrase,
  plotGroupsInput,
  plotKindInfo,
  datasetSetGroupId,
  plotNonFiniteNotes,
  plotsPanelGroups,
  resolvePlotSetId,
  SELECTIONS_SET_ID,
  type PlotCollectionDataset,
  type PlotDatasetSet,
  type PlotSetOption,
  type PlotsSelectionInput,
} from './plotsPanelModel'
import { plotViewSvg, svgSize, type PlotView } from './plotViews'
import { svgDocument } from './svgMarkup'
import { useCollectionPlots } from './useCollectionPlots'
import { useDatasetSetAnnotations } from './useDatasetSetAnnotations'
import { useSelectionCells } from './useSelectionCells'
import { openPlotsSource, usePlotsWorkflow, type PlotsData } from './usePlotsWorkflow'
import { violinPlotModel } from './violinPlot'
import type { Annotation } from '../../data/annotation'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import { geneColumnId, queryClassId, savedClassCopy } from '../query/cellQueryModel'
import type { CellQueryCondition } from '../query/cellQuery'
import type { PlotGate } from './plotScatter'
import {
  gateConditions,
  gateSentence,
  isOpenGate,
  scatterCsv,
  scatterPlotModel,
} from './scatterPlot'
import { useScatterPicture } from './useScatterPicture'
import { useScatterPlot } from './useScatterPlot'
import {
  useNeighbourhoodEnrichment,
  type NeighbourhoodState,
} from '../neighbourhood/useNeighbourhoodEnrichment'
import type { NeighbourhoodOutcome } from '../../workers/neighbourhoodMessages'
import { MICROMETERS } from '../../data/units'
import type { NeighbourMeasure } from '../neighbourhood/neighbourhoodEnrichment'
import { cellRadius } from '../neighbourhood/neighbourSearch'
import {
  neighbourhoodCsv,
  neighbourhoodPlotModel,
  type NeighbourhoodValue,
} from './neighbourhoodPlot'
import {
  DEFAULT_NEIGHBOURHOOD_SETTINGS,
  NEIGHBOURHOOD_PERMUTATIONS,
  type NeighbourhoodSettings,
} from './neighbourhoodSettings'

// The Plots panel (plan 22-D): what it shows and what its controls do.

export interface PlotsModel {
  // The line under the heading.
  readonly status: string
  readonly loading: boolean
  readonly plotKind: PlotKind
  readonly onPlotKindChange: (kind: PlotKind) => void
  readonly setOptions: readonly PlotSetOption[]
  readonly setId: string | null
  readonly onSetChange: (setId: string) => void
  readonly scale: PlotScale
  // log1p is off for a matrix with negative values (22-D4).
  readonly log1pAvailable: boolean
  readonly onScaleChange: (scale: PlotScale) => void
  readonly colour: PlotColourMode
  readonly onColourChange: (colour: PlotColourMode) => void
  // The chips' order, or each gene under its highest group (22-D-O1).
  readonly geneOrder: PlotGeneOrder
  readonly onGeneOrderChange: (order: PlotGeneOrder) => void
  // The violin shows every cell, or the expressing cells only (22-F).
  readonly includeZeros: boolean
  readonly onIncludeZerosChange: (include: boolean) => void
  readonly showNumbers: boolean
  readonly onShowNumbersChange: (show: boolean) => void
  // A message in place of the plot, or the plot.
  readonly message: string | null
  readonly plot: PlotView | null
  // What the plot leaves out, and genes that failed.
  readonly notes: readonly string[]
  readonly geneErrors: readonly string[]
  readonly reading: boolean
  readonly onCancel: () => void
  // A large read waiting for Read (22-D7): what it fetches, for the button.
  readonly confirmReadTitle: string | null
  readonly onConfirmRead: () => void
  // After an error or a cancelled read.
  readonly canRetry: boolean
  readonly onRetry: () => void
  readonly onExportSvg: () => void
  readonly onExportPng: () => void
  readonly onExportCsv: () => void
  // The SVG and PNG's background, and the PNG's scale (a11y-ui review
  // ISS-094, ISS-129).
  readonly exportBackground: PlotExportBackground
  readonly onExportBackgroundChange: (background: PlotExportBackground) => void
  readonly pngScale: PlotPngScale
  readonly onPngScaleChange: (scale: PlotPngScale) => void
  // The neighbourhood matrix's controls (plan 33-D6, D7); null for the
  // other plots.
  readonly neighbourhood: PlotsNeighbourhoodControls | null
  // Gene against gene's genes and gate (plan 35); null for the other plots.
  readonly scatter: PlotsScatterControls | null
}

export interface PlotsScatterControls {
  // "cells", or "spots" on Visium.
  readonly noun: string
  // The selected genes, to choose X and Y from.
  readonly genes: readonly string[]
  readonly xGene: string | null
  readonly yGene: string | null
  readonly onXGeneChange: (gene: string) => void
  readonly onYGeneChange: (gene: string) => void
  // What the gate's bounds are in: the stored values ("counts").
  readonly storedLabel: string
  // What the axes are in: the plot's scale ("log1p(counts)").
  readonly axisLabel: string
  readonly gate: PlotGate | null
  readonly onGateChange: (gate: PlotGate | null) => void
  // "1,234 of 56,789 cells in the gate (2.2%).", or null without a gate.
  readonly gateSummary: string | null
  readonly gateName: string
  readonly gatePlaceholder: string
  readonly onGateNameChange: (name: string) => void
  readonly canSaveGate: boolean
  readonly savingGate: boolean
  readonly onSaveGate: () => void
  // Adds the gate to Cell Query as conditions; null where it cannot.
  readonly onQueryGate: (() => void) | null
}

export interface PlotsNeighbourhoodControls {
  readonly unit: string
  readonly radius: number
  readonly onRadiusChange: (radius: number) => void
  readonly permutations: number
  readonly permutationOptions: readonly number[]
  readonly onPermutationsChange: (permutations: number) => void
  readonly value: NeighbourhoodValue
  readonly onValueChange: (value: NeighbourhoodValue) => void
  // Centres, or the edges of a disc of each cell's area (33-D13); edges
  // only where the cells have areas.
  readonly measure: NeighbourMeasure
  readonly edgesAvailable: boolean
  readonly onMeasureChange: (measure: NeighbourMeasure) => void
}

export interface PlotsNeighbourhoodLimits {
  readonly pairLimit: number
  readonly maxPermutations: number
  // Shuffle workers at most, and the pairs their copies may hold (33-D11).
  readonly shuffleWorkers: number
  readonly shufflePairBudget: number
}

const DEFAULT_NEIGHBOURHOOD_LIMITS: PlotsNeighbourhoodLimits = {
  pairLimit: 40_000_000,
  maxPermutations: 1_000,
  shuffleWorkers: 1,
  shufflePairBudget: 0,
}
const NO_CELLS: readonly OverviewCellDatum[] = []

export interface PlotsModelInput {
  readonly open: boolean
  // The plot shown, kept in the link as `plot=` (22-D8).
  readonly plotKind: PlotKind
  readonly onPlotKindChange: (kind: PlotKind) => void
  // The neighbourhood matrix's Radius, Shuffles and Value, kept in the link
  // as `nbhd=` (plan 33).
  readonly neighbourhoodSettings?: NeighbourhoodSettings
  readonly onNeighbourhoodSettingsChange?: (settings: NeighbourhoodSettings) => void
  // Group by's set, kept in the link as `groupBy=` once one is chosen (plan
  // 33); null for the default.
  readonly groupBy?: string | null
  readonly onGroupByChange?: (setId: string | null) => void
  // The platform's cells have annotation sets (Visium HD bins do not).
  readonly available: boolean
  readonly datasetUrl: string | null
  readonly datasetReady: boolean
  readonly platformLabel: string
  readonly getSpatialDataset: SpatialDatasetLoader
  readonly annotations: readonly Annotation<string>[]
  readonly visibleClasses: readonly Pick<AnnotationColorStyle, 'id' | 'color'>[]
  readonly selection: PlotsSelectionInput | null
  // Saved selections, each a group under Group by › Selections, and how
  // their cells are looked up.
  readonly savedSelections: readonly SavedSelection[]
  readonly loadSelectionCells: RoiCellsLoader
  // The dataset's sets Clusters has not loaded, which Plots reads itself.
  readonly datasetSets: readonly PlotDatasetSet[]
  readonly loadSetAnnotations: AnnotationLoader
  readonly selectedGenes: readonly string[]
  // The AnnData matrix the genes are read from, by path (/X by default). Its
  // path also names the values in the plots when the table offers a choice
  // (`matrixLabel`), as files differ in what their layers hold.
  readonly expressionMatrix?: string
  readonly matrixLabel?: string | undefined
  readonly colorScale: GeneExpressionColorScale
  readonly elementNoun: string
  readonly appendDebugEvent: AppendDebugEvent
  // The open collection's datasets, for Group by › Datasets, and how they
  // are opened: as their previews are. None without a collection.
  readonly collectionDatasets?: readonly PlotCollectionDataset[]
  readonly collectionLoaders?: CollectionPreviewLoaders | null
  // The collection's name, which names exported files in place of the
  // dataset's while the plot is of its datasets.
  readonly collectionFileStem?: string | null
  // The open dataset's cells, for the neighbourhood matrix (plan 33), the
  // length unit of their positions, or null when they are not placed in
  // space, and the device's limits.
  readonly cells?: readonly OverviewCellDatum[]
  readonly neighbourhoodUnit?: string | null
  readonly neighbourhoodLimits?: PlotsNeighbourhoodLimits
  // The gate's cells as a class (plan 35-D9), and its bounds as Cell Query
  // conditions in place of any on the columns `replacing` names; neither
  // offered without.
  readonly onSaveClass?: (name: string, cellIds: readonly string[]) => void
  readonly onQueryConditions?: (
    conditions: readonly CellQueryCondition[],
    replacing: readonly string[],
  ) => void
}

const NO_COLLECTION_DATASETS: readonly PlotCollectionDataset[] = []
// Gene against gene needs no classes: without any, every cell is grey.
const NO_GROUPS_REQUEST = {
  key: 'no-groups',
  input: { classes: [], selection: null },
} as const

// Ids for objects, so a key changes when a class's or the selection's cell
// list is replaced.
const objectIds = new WeakMap<object, number>()
let nextObjectId = 0

function objectId(value: object): number {
  let id = objectIds.get(value)
  if (id === undefined) {
    nextObjectId += 1
    id = nextObjectId
    objectIds.set(value, id)
  }
  return id
}

export function usePlotsModel({
  open,
  plotKind,
  onPlotKindChange,
  neighbourhoodSettings: givenNeighbourhoodSettings,
  onNeighbourhoodSettingsChange,
  groupBy,
  onGroupByChange,
  available,
  datasetUrl,
  datasetReady,
  platformLabel,
  getSpatialDataset,
  annotations,
  visibleClasses,
  selection,
  savedSelections: savedSelectionList,
  loadSelectionCells,
  datasetSets,
  loadSetAnnotations,
  selectedGenes,
  expressionMatrix,
  matrixLabel,
  colorScale,
  elementNoun,
  appendDebugEvent,
  collectionDatasets = NO_COLLECTION_DATASETS,
  collectionLoaders = null,
  collectionFileStem = null,
  cells = NO_CELLS,
  neighbourhoodUnit = null,
  neighbourhoodLimits = DEFAULT_NEIGHBOURHOOD_LIMITS,
  onSaveClass,
  onQueryConditions,
}: PlotsModelInput): PlotsModel {
  // App's, when it keeps Group by for the link; the model's own otherwise.
  const [ownSetId, setOwnSetId] = useState<string | null>(null)
  const chosenSetId = groupBy === undefined ? ownSetId : groupBy
  const setChosenSetId = onGroupByChange ?? setOwnSetId
  const [chosenScale, setChosenScale] = useState<PlotScale | null>(null)
  const [colour, setColour] = useState<PlotColourMode>('shared')
  const [geneOrder, setGeneOrder] = useState<PlotGeneOrder>('listed')
  const [includeZeros, setIncludeZeros] = useState(true)
  const [showNumbers, setShowNumbers] = useState(false)
  // App's, when it keeps them for the link; the model's own otherwise.
  const [ownNeighbourhoodSettings, setOwnNeighbourhoodSettings] = useState(
    DEFAULT_NEIGHBOURHOOD_SETTINGS,
  )
  const neighbourhoodSettings = givenNeighbourhoodSettings ?? ownNeighbourhoodSettings
  const changeNeighbourhoodSettings =
    onNeighbourhoodSettingsChange ?? setOwnNeighbourhoodSettings
  const {
    radius,
    measure: chosenMeasure,
    permutations: chosenPermutations,
    value: neighbourhoodValue,
  } = neighbourhoodSettings
  const kindInfo = plotKindInfo(plotKind)
  const active = open && available && datasetReady
  const neighbourhoodMode = plotKind === 'neighbourhood'
  const scatterMode = plotKind === 'scatter'
  const [chosenX, setChosenX] = useState<string | null>(null)
  const [chosenY, setChosenY] = useState<string | null>(null)
  const [gateState, setGateState] = useState<{
    readonly genesKey: string
    readonly gate: PlotGate
  } | null>(null)
  const [gateName, setGateName] = useState('')
  const [savingGate, setSavingGate] = useState(false)
  // The last gate saved as a class, said in the gate line while that gate
  // stays (a11y-ui review ISS-057).
  const [savedGate, setSavedGate] = useState<{
    readonly gate: PlotGate
    readonly text: string
  } | null>(null)
  const permutations = Math.min(chosenPermutations, neighbourhoodLimits.maxPermutations)
  // The set Group by shows before a dataset set's classes are known; a set
  // Plots reads alone is the one chosen, or the default.
  const baseSources = {
    annotations,
    savedSelectionCount: savedSelectionList.length,
    datasetSets,
    datasetSet: null,
    collectionDatasetCount: collectionDatasets.length,
  }
  const baseSetId = resolvePlotSetId(baseSources, chosenSetId)
  const datasetSet = useDatasetSetAnnotations({
    enabled: active && datasetSetGroupId(baseSetId) !== null,
    datasetUrl,
    groupId: datasetSetGroupId(chosenSetId) ?? datasetSetGroupId(baseSetId),
    loadAnnotations: loadSetAnnotations,
    appendDebugEvent,
  })
  const [selectionRetryCount, setSelectionRetryCount] = useState(0)
  const savedSelections = useSelectionCells({
    enabled:
      active &&
      resolvePlotSetId({ ...baseSources, datasetSet }, chosenSetId) === SELECTIONS_SET_ID,
    datasetUrl,
    selections: savedSelectionList,
    loadCells: loadSelectionCells,
    appendDebugEvent,
    retryCount: selectionRetryCount,
  })

  const panel = useMemo(
    () =>
      plotsPanelGroups({
        annotations,
        visibleClasses,
        setId: chosenSetId,
        selection,
        savedSelections,
        datasetSets,
        datasetSet,
        collectionDatasets,
        selectedGenes,
        maxClasses: kindInfo.maxClasses,
      }),
    [
      annotations,
      chosenSetId,
      collectionDatasets,
      datasetSet,
      datasetSets,
      kindInfo.maxClasses,
      savedSelections,
      selectedGenes,
      selection,
      visibleClasses,
    ],
  )
  // Group by › Datasets reads each dataset of the collection, not the open
  // dataset's groups.
  const collectionMode = panel.setKind === 'collection'
  const groupsRequest = useMemo(
    () =>
      panel.groups.length === 0 || collectionMode
        ? null
        : {
            key: panel.groups
              .map((group) => `${group.id}#${objectId(group.cellIds)}`)
              .join('|'),
            input: plotGroupsInput(panel.groups),
          },
    [collectionMode, panel.groups],
  )
  // Gene against gene (plan 35-D6): X and Y from the selected genes, the
  // first two unless chosen; only they are read.
  const xGene =
    chosenX !== null && panel.genes.includes(chosenX) ? chosenX : (panel.genes[0] ?? null)
  const yGene =
    chosenY !== null && panel.genes.includes(chosenY)
      ? chosenY
      : (panel.genes.find((gene) => gene !== xGene) ?? null)
  const scatterGenes = useMemo(
    () => (xGene === null || yGene === null ? [] : [...new Set([xGene, yGene])]),
    [xGene, yGene],
  )
  const plottedGenes = scatterMode ? scatterGenes : panel.genes
  const workflowGroups = scatterMode
    ? (groupsRequest ?? NO_GROUPS_REQUEST)
    : groupsRequest
  const openSource = useCallback(
    (url: string) => openPlotsSource(getSpatialDataset, url, platformLabel),
    [getSpatialDataset, platformLabel],
  )
  const data = usePlotsWorkflow({
    enabled: active && !collectionMode && !neighbourhoodMode,
    datasetUrl,
    openSource,
    ...(expressionMatrix === undefined ? {} : { matrix: expressionMatrix }),
    genes: plottedGenes,
    groups: workflowGroups,
    appendDebugEvent,
  })
  const collectionUrls = useMemo(
    () => (collectionMode ? panel.groups.map((group) => group.id) : []),
    [collectionMode, panel.groups],
  )
  const collectionPlots = useCollectionPlots({
    enabled: active && collectionMode && !neighbourhoodMode,
    loaders: collectionLoaders,
    urls: collectionUrls,
    genes: panel.genes,
    matrix: expressionMatrix ?? DEFAULT_EXPRESSION_MATRIX,
    openUrl: datasetUrl,
    appendDebugEvent,
  })
  const collectionView = useMemo(
    (): CollectionPlotsView | null =>
      collectionMode
        ? collectionPlotsView(collectionPlots.snapshot, panel.groups, panel.genes)
        : null,
    [collectionMode, collectionPlots.snapshot, panel.genes, panel.groups],
  )
  // The neighbourhood matrix (plan 33-D5): the set's classes, without the
  // selection, which overlaps them.
  const neighbourhoodGroups = useMemo(
    () => panel.groups.filter((group) => group.kind === 'class'),
    [panel.groups],
  )
  // Edges are offered where cells have areas in µm² and lie in µm (33-D13).
  const edgesAvailable = useMemo(
    () =>
      neighbourhoodMode &&
      neighbourhoodUnit === MICROMETERS &&
      cells.some((cell) => Number.isFinite(cellRadius(cell.cellArea))),
    [cells, neighbourhoodMode, neighbourhoodUnit],
  )
  const measure: NeighbourMeasure = edgesAvailable ? chosenMeasure : 'centres'
  const neighbourhoodRequest = useMemo(
    () =>
      !neighbourhoodMode || collectionMode || neighbourhoodGroups.length === 0
        ? null
        : {
            key: neighbourhoodGroups
              .map((group) => `${group.id}#${objectId(group.cellIds)}`)
              .join('|'),
            classes: neighbourhoodGroups.map((group) => group.cellIds),
            radius,
            measure,
            permutations,
            pairLimit: neighbourhoodLimits.pairLimit,
            shuffleWorkers: neighbourhoodLimits.shuffleWorkers,
            shufflePairBudget: neighbourhoodLimits.shufflePairBudget,
          },
    [
      collectionMode,
      measure,
      neighbourhoodGroups,
      neighbourhoodLimits.pairLimit,
      neighbourhoodLimits.shufflePairBudget,
      neighbourhoodLimits.shuffleWorkers,
      neighbourhoodMode,
      permutations,
      radius,
    ],
  )
  const enrichment = useNeighbourhoodEnrichment({
    enabled: active && neighbourhoodMode && neighbourhoodUnit !== null,
    datasetUrl,
    cells,
    request: neighbourhoodRequest,
    appendDebugEvent,
  })
  // The result, or the exact values while the shuffles run (33-D12).
  const enrichmentOutcome =
    enrichment.state.status === 'ready'
      ? enrichment.state.outcome
      : enrichment.state.status === 'shuffles'
        ? enrichment.state.preview
        : null
  const neighbourhoodPlot = useMemo((): PlotView | null => {
    if (enrichmentOutcome?.kind !== 'result' || neighbourhoodUnit === null) return null
    if (enrichmentOutcome.result.classCount !== neighbourhoodGroups.length) return null
    return {
      kind: 'neighbourhood',
      model: neighbourhoodPlotModel({
        groups: neighbourhoodGroups,
        setLabel: panel.setLabel,
        value: neighbourhoodValue,
        unit: neighbourhoodUnit,
        result: enrichmentOutcome.result,
      }),
    }
  }, [
    enrichmentOutcome,
    neighbourhoodGroups,
    neighbourhoodUnit,
    neighbourhoodValue,
    panel.setLabel,
  ])

  // The groups plotted: the datasets read so far, or the set's.
  const plotGroups = collectionView?.groups ?? panel.groups
  const statsByGene = collectionMode ? collectionPlots.snapshot.stats : data.stats

  // Stats for these groups, in the genes' order.
  const current =
    collectionMode || (data.groupsKey !== null && data.groupsKey === workflowGroups?.key)
  const genes = useMemo<readonly PlotGene[]>(
    () =>
      plottedGenes.map((gene) => ({
        gene,
        stats: current ? (statsByGene.get(gene) ?? null) : null,
      })),
    [current, plottedGenes, statsByGene],
  )
  const loadedStats = genes.flatMap(({ stats }) => (stats === null ? [] : [stats]))
  // While new groups are sent to the worker, the genes' last statistics
  // still say how their values look, which no group changes.
  const knownStats = plottedGenes.flatMap((gene) => {
    const stats = statsByGene.get(gene)
    return stats === undefined ? [] : [stats]
  })
  const regrouping =
    workflowGroups !== null &&
    !current &&
    data.status === 'ready' &&
    knownStats.length > 0
  const log1pAvailable = knownStats.every((stats) => !stats.negative)
  const wholeNumbers = knownStats.every((stats) => stats.wholeNumbers)
  const scale: PlotScale = !log1pAvailable
    ? 'stored'
    : (chosenScale ?? (wholeNumbers ? 'log1p' : 'stored'))
  // A matrix is named by its path where there is a choice of them: whole
  // numbers do not say what a layer holds.
  const storedLabel =
    matrixLabel ?? (wholeNumbers && knownStats.length > 0 ? 'counts' : 'X')
  const valueLabel = scale === 'log1p' ? `log1p(${storedLabel})` : storedLabel
  // The genes in the plot's order, which its table and CSV follow.
  const orderedGenes = useMemo(
    () => orderPlotGenes(geneOrder, plotGroups, genes, scale),
    [geneOrder, genes, plotGroups, scale],
  )

  // Gene against gene's classes and colours (35-D6): the set's classes, not
  // the selection, which overlaps them.
  const scatterClasses = useMemo(
    () => panel.groups.filter((group) => group.kind === 'class'),
    [panel.groups],
  )
  const scatterColours = useMemo(
    () => scatterClasses.map((group) => group.color),
    [scatterClasses],
  )
  const xyKey = `${xGene ?? ''}\u0000${yGene ?? ''}`
  const gate = gateState !== null && gateState.genesKey === xyKey ? gateState.gate : null
  const onGateChange = useCallback(
    (next: PlotGate | null) => {
      setGateState(
        next === null || isOpenGate(next) ? null : { genesKey: xyKey, gate: next },
      )
    },
    [xyKey],
  )
  const scatterReady =
    scatterMode &&
    current &&
    workflowGroups !== null &&
    scatterGenes.length > 0 &&
    scatterGenes.every((gene) => statsByGene.has(gene))
  const scatterState = useScatterPlot({
    workflow: data,
    x: xGene,
    y: yGene,
    scale,
    groupsKey: scatterReady ? (workflowGroups?.key ?? null) : null,
    classColours: scatterColours,
    gate,
    appendDebugEvent,
  })
  const scatterResult = scatterState.result
  const scatterPicture = useScatterPicture(scatterResult)
  const scatterPlot = useMemo((): PlotView | null => {
    if (!scatterMode || scatterResult === null) return null
    return {
      kind: 'scatter',
      model: scatterPlotModel({
        result: scatterResult,
        classes: scatterClasses,
        storedLabel,
        setLabel: scatterClasses.length === 0 ? null : panel.setLabel,
        gate,
        gateCount: gate === null ? null : scatterState.gateCount,
        picture: scatterPicture,
      }),
    }
  }, [
    gate,
    panel.setLabel,
    scatterClasses,
    scatterMode,
    scatterPicture,
    scatterResult,
    scatterState.gateCount,
    storedLabel,
  ])

  const genePlot = useMemo((): PlotView | null => {
    if (neighbourhoodMode || scatterMode) return null
    if (genes.every(({ stats }) => stats === null)) return null

    const input = {
      groups: plotGroups,
      genes: orderedGenes,
      scale,
      valueLabel,
      setLabel: panel.setLabel,
      geneOrder,
    }
    switch (plotKind) {
      case 'dot':
        return { kind: 'dot', model: dotPlotModel({ ...input, colour, colorScale }) }
      case 'violin':
        return { kind: 'violin', model: violinPlotModel({ ...input, includeZeros }) }
      case 'heatmap':
        return { kind: 'heatmap', model: heatmapModel({ ...input, colour, colorScale }) }
    }
  }, [
    colorScale,
    colour,
    geneOrder,
    genes,
    includeZeros,
    neighbourhoodMode,
    orderedGenes,
    panel.setLabel,
    plotGroups,
    plotKind,
    scale,
    scatterMode,
    valueLabel,
  ])
  const plot = neighbourhoodMode
    ? neighbourhoodPlot
    : scatterMode
      ? scatterPlot
      : genePlot
  const fileName = (extension: string) =>
    collectionMode && collectionFileStem !== null
      ? plotFileNameForName(
          collectionFileStem,
          kindInfo.fileName,
          panel.setLabel,
          extension,
        )
      : datasetUrl === null
        ? null
        : plotFileName(datasetUrl, kindInfo.fileName, panel.setLabel, extension)
  const plotName = kindInfo.label.toLowerCase()
  // Gates save as Cell Query's classes do, numbered with them (35-D9).
  const gatePlaceholder = `Gate ${queryClassId(annotations, '').number.toLocaleString()}`

  // A PNG that could not be drawn, until the next export.
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportBackground, setExportBackground] = useState<PlotExportBackground>('dark')
  const [pngScale, setPngScale] = useState<PlotPngScale>(2)
  const largeRead = collectionMode || neighbourhoodMode ? null : largeReadNotice(data)
  const message = scatterMode
    ? scatterMessage({
        available,
        datasetReady,
        collectionMode,
        data,
        geneCount: panel.genes.length,
        pendingSelectionCount: panel.pendingSelectionCount,
        pendingSetLabel: panel.pendingDatasetSet ? panel.setLabel : null,
        datasetSetError:
          panel.datasetSetError === null
            ? null
            : `${panel.setLabel ?? 'The set'} could not be read: ${panel.datasetSetError}`,
        scatterError: scatterState.error,
        failedGenes: scatterGenes.filter((gene) => data.geneErrors.has(gene)),
        hasPlot: plot !== null,
        platformLabel,
        elementNoun,
        largeRead,
      })
    : neighbourhoodMode
      ? neighbourhoodMessage({
          available,
          datasetReady,
          unit: neighbourhoodUnit,
          collectionMode,
          panel,
          hasClasses: neighbourhoodGroups.length > 0,
          state: enrichment.state,
          radius,
          hasPlot: plot !== null,
          platformLabel,
          elementNoun,
        })
      : plotsMessage({
          available,
          datasetReady,
          collection: collectionView,
          data,
          hasGenes: panel.genes.length > 0,
          hasGroups: panel.groups.length > 0,
          pendingSelectionCount: panel.pendingSelectionCount,
          pendingSetLabel: panel.pendingDatasetSet ? panel.setLabel : null,
          datasetSetError:
            panel.datasetSetError === null
              ? null
              : `${panel.setLabel ?? 'The set'} could not be read: ${panel.datasetSetError}`,
          hasPlot: plot !== null,
          regrouping,
          platformLabel,
          elementNoun,
          largeRead,
        })
  // With genes already plotted, the large read is a note under the plot.
  const notes = scatterMode
    ? [
        ...(plot !== null && largeRead !== null ? [largeRead] : []),
        ...scatterNotes({
          panel,
          summary: data.summary,
          nonFinite: scatterResult?.nonFinite ?? 0,
          elementNoun,
          log1pAvailable,
        }),
        ...(exportError === null ? [] : [exportError]),
      ]
    : neighbourhoodMode
      ? [
          ...neighbourhoodNotes(
            panel,
            enrichmentOutcome,
            cells.length,
            selection !== null,
            elementNoun,
          ),
          ...(exportError === null ? [] : [exportError]),
        ]
      : [
          ...(plot !== null && largeRead !== null ? [largeRead] : []),
          ...plotsNotes(
            panel,
            collectionMode ? null : data.summary,
            elementNoun,
            log1pAvailable,
            plotKind,
          ),
          ...(collectionView?.notes ?? []),
          ...plotNonFiniteNotes(loadedStats, elementNoun),
          ...(exportError === null ? [] : [exportError]),
        ]
  // A dataset of the collection that could not read a gene says so in the
  // notes, by dataset.
  const geneErrors =
    collectionMode || neighbourhoodMode
      ? []
      : plottedGenes.flatMap((gene) => {
          const error = data.geneErrors.get(gene)
          return error === undefined ? [] : [error]
        })
  const enrichmentRunning =
    enrichment.state.status === 'pairs' || enrichment.state.status === 'shuffles'
  const reading = neighbourhoodMode
    ? enrichmentRunning
    : (collectionView?.reading ??
      (data.status === 'reading' || data.status === 'preparing'))

  return {
    status: scatterMode
      ? scatterStatus(panel, data, xGene, yGene, scatterClasses.length > 0)
      : neighbourhoodMode
        ? neighbourhoodStatus(panel, neighbourhoodGroups.length, enrichment.state)
        : collectionView === null
          ? plotsStatus(panel, data)
          : collectionPlotsStatus(collectionView, panel.genes.length),
    loading:
      reading ||
      (!neighbourhoodMode && regrouping) ||
      panel.pendingSelectionCount > 0 ||
      panel.pendingDatasetSet,
    plotKind,
    onPlotKindChange: (kind) => {
      onPlotKindChange(kind)
      appendDebugEvent(`Plots: showing the ${plotKindInfo(kind).label.toLowerCase()}`)
    },
    setOptions: panel.setOptions,
    setId: panel.setId,
    onSetChange: (setId) => {
      setChosenSetId(setId)
      appendDebugEvent(`Plots: group by ${setId}`)
    },
    scale,
    log1pAvailable,
    onScaleChange: setChosenScale,
    colour,
    onColourChange: setColour,
    geneOrder,
    onGeneOrderChange: setGeneOrder,
    includeZeros,
    onIncludeZerosChange: setIncludeZeros,
    showNumbers,
    onShowNumbersChange: setShowNumbers,
    message,
    plot: message === null ? plot : null,
    notes,
    geneErrors,
    reading,
    onCancel: neighbourhoodMode
      ? enrichment.cancel
      : collectionMode
        ? collectionPlots.cancel
        : data.cancel,
    confirmReadTitle: neighbourhoodMode
      ? null
      : collectionView !== null
        ? collectionView.confirm === null
          ? null
          : collectionReadTitle(collectionView.confirm, panel.genes)
        : data.status === 'confirm' && data.largeRead !== null
          ? `Read ${plotGenesPhrase(data.largeRead.genes)}: about ${formatReadSize(data.largeRead.bytes)} of the matrix, uncompressed`
          : null,
    onConfirmRead: () => {
      if (collectionMode) collectionPlots.confirmRead()
      else data.confirmRead()
      appendDebugEvent('Plots: read allowed')
    },
    canRetry: neighbourhoodMode
      ? enrichment.state.status === 'cancelled' || enrichment.state.status === 'error'
      : (collectionView?.canRetry ??
        (data.status === 'cancelled' ||
          data.status === 'error' ||
          geneErrors.length > 0 ||
          savedSelections.some((saved) => saved.cells.status === 'error'))),
    onRetry: () => {
      if (neighbourhoodMode) {
        enrichment.retry()
        setSelectionRetryCount((count) => count + 1)
        return
      }
      if (collectionMode) {
        collectionPlots.retry()
        return
      }
      data.retry()
      setSelectionRetryCount((count) => count + 1)
    },
    onExportSvg: () => {
      const name = fileName('svg')
      if (plot === null || name === null) return
      setExportError(null)
      downloadTextFile(
        name,
        svgDocument(plotViewSvg(plot, documentPlotPaint(exportBackground), plot.kind)),
        'image/svg+xml;charset=utf-8',
      )
      appendDebugEvent(`Plots: exported the ${plotName} as SVG`)
    },
    onExportPng: () => {
      const name = fileName('png')
      if (plot === null || name === null) return
      const svg = plotViewSvg(plot, documentPlotPaint(exportBackground), plot.kind)
      const { width, height } = svgSize(svg)
      setExportError(null)
      plotPngBlob(svgDocument(svg), width, height, pngScale).then(
        (blob) => {
          downloadBlob(name, blob)
          appendDebugEvent(`Plots: exported the ${plotName} as PNG`)
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          setExportError(`The PNG could not be drawn: ${message}`)
          appendDebugEvent(`Plots: PNG export failed: ${message}`)
        },
      )
    },
    onExportCsv: () => {
      const name = fileName('csv')
      if (plot === null || name === null) return
      setExportError(null)
      if (plot.kind === 'neighbourhood') {
        downloadTextFile(name, neighbourhoodCsv(plot.model))
        appendDebugEvent(`Plots: exported the ${plotName} numbers as CSV`)
        return
      }
      if (plot.kind === 'scatter') {
        downloadTextFile(name, scatterCsv(plot.model))
        appendDebugEvent(`Plots: exported the ${plotName} numbers as CSV`)
        return
      }
      downloadTextFile(
        name,
        plotStatsCsv({
          setLabel: panel.setLabel,
          groups: plotGroups,
          genes: orderedGenes,
          scale,
          valueLabel,
        }),
      )
      appendDebugEvent(`Plots: exported the ${plotName} numbers as CSV`)
    },
    exportBackground,
    onExportBackgroundChange: setExportBackground,
    pngScale,
    onPngScaleChange: setPngScale,
    neighbourhood:
      neighbourhoodMode && neighbourhoodUnit !== null
        ? {
            unit: neighbourhoodUnit,
            radius,
            onRadiusChange: (next) => {
              if (Number.isFinite(next) && next > 0) {
                changeNeighbourhoodSettings({ ...neighbourhoodSettings, radius: next })
              }
            },
            measure,
            edgesAvailable,
            onMeasureChange: (next) => {
              changeNeighbourhoodSettings({ ...neighbourhoodSettings, measure: next })
            },
            permutations,
            permutationOptions: NEIGHBOURHOOD_PERMUTATIONS.filter(
              (count) => count <= neighbourhoodLimits.maxPermutations,
            ),
            onPermutationsChange: (next) => {
              changeNeighbourhoodSettings({
                ...neighbourhoodSettings,
                permutations: next,
              })
            },
            value: neighbourhoodValue,
            onValueChange: (next) => {
              changeNeighbourhoodSettings({ ...neighbourhoodSettings, value: next })
            },
          }
        : null,
    scatter: scatterMode
      ? {
          noun: elementNoun,
          genes: panel.genes,
          xGene,
          yGene,
          onXGeneChange: setChosenX,
          onYGeneChange: setChosenY,
          storedLabel,
          axisLabel: valueLabel,
          gate,
          onGateChange,
          gateSummary:
            gate === null
              ? null
              : scatterState.gateCount === null || scatterResult === null
                ? `Counting the ${elementNoun} in the gate…`
                : `${gateSentence(
                    scatterState.gateCount.cells,
                    scatterResult.cells,
                    elementNoun,
                  )}${savedGate !== null && savedGate.gate === gate ? ` ${savedGate.text}` : ''}`,
          gateName,
          gatePlaceholder,
          onGateNameChange: setGateName,
          canSaveGate:
            onSaveClass !== undefined &&
            gate !== null &&
            !savingGate &&
            (scatterState.gateCount?.cells ?? 0) > 0,
          savingGate,
          onSaveGate: () => {
            if (onSaveClass === undefined || gate === null) return
            if (xGene === null || yGene === null) return
            const name = gateName.trim() === '' ? gatePlaceholder : gateName.trim()
            // The saved class joins the loaded sets; the plot keeps its
            // colours rather than following a default that may now be it.
            if (chosenSetId === null && panel.setId !== null) setChosenSetId(panel.setId)
            setSavingGate(true)
            setExportError(null)
            data.gateCellIds({ x: xGene, y: yGene, gate }).then(
              (outcome) => {
                setSavingGate(false)
                if (outcome.kind === 'missing') {
                  data.reread(outcome.genes)
                  return
                }
                onSaveClass(name, outcome.cellIds)
                setGateName('')
                setSavedGate({
                  gate,
                  text: savedClassCopy(name, outcome.cellIds.length, elementNoun),
                })
                appendDebugEvent(
                  `Plots: saved ${outcome.cellIds.length.toLocaleString()} ${elementNoun} in the gate as ${name}`,
                )
              },
              (error: unknown) => {
                setSavingGate(false)
                const reason = error instanceof Error ? error.message : String(error)
                setExportError(`The gate could not be saved: ${reason}`)
              },
            )
          },
          onQueryGate:
            onQueryConditions === undefined ||
            gate === null ||
            xGene === null ||
            yGene === null
              ? null
              : () => {
                  onQueryConditions(gateConditions(gate, xGene, yGene), [
                    geneColumnId(xGene),
                    geneColumnId(yGene),
                  ])
                  appendDebugEvent('Plots: added the gate to Cell Query')
                },
        }
      : null,
  }
}

// What gene against gene shows in place of a plot (35-D6).
function scatterMessage({
  available,
  datasetReady,
  collectionMode,
  data,
  geneCount,
  pendingSelectionCount,
  pendingSetLabel,
  datasetSetError,
  scatterError,
  failedGenes,
  hasPlot,
  platformLabel,
  elementNoun,
  largeRead,
}: {
  readonly available: boolean
  readonly datasetReady: boolean
  readonly collectionMode: boolean
  readonly data: PlotsData
  readonly geneCount: number
  readonly pendingSelectionCount: number
  readonly pendingSetLabel: string | null
  readonly datasetSetError: string | null
  readonly scatterError: string | null
  // X or Y genes whose read failed.
  readonly failedGenes: readonly string[]
  readonly hasPlot: boolean
  readonly platformLabel: string
  readonly elementNoun: string
  readonly largeRead: string | null
}): string | null {
  if (!available) {
    return `${platformLabel} ${elementNoun} have no annotation sets to group by.`
  }
  if (!datasetReady) return 'Plots show once the dataset has loaded.'
  if (collectionMode) {
    return `Gene against gene is of one dataset's ${elementNoun}: choose a class set in Group by.`
  }
  if (data.status === 'unavailable') return data.message
  if (geneCount === 0) return 'Select genes in Cells › Genes to plot them.'
  if (geneCount === 1) {
    return 'Select a second gene in Cells › Genes to plot one against the other.'
  }
  if (pendingSetLabel !== null) return `Reading the classes of ${pendingSetLabel}…`
  if (datasetSetError !== null) return datasetSetError
  if (pendingSelectionCount > 0) return `Finding the ${elementNoun} in each selection…`
  if (data.status === 'error') return `Plots failed: ${data.message ?? 'unknown error'}`
  if (scatterError !== null) return `Gene against gene failed: ${scatterError}`
  if (failedGenes.length > 0) {
    return `${plotGenesPhrase(failedGenes)} could not be read: choose another gene.`
  }
  if (hasPlot) return null
  if (largeRead !== null) return largeRead
  if (data.status === 'cancelled') return 'Reading cancelled.'
  return data.status === 'ready'
    ? `Plotting the ${elementNoun}…`
    : 'Reading the selected genes…'
}

function scatterStatus(
  panel: ReturnType<typeof plotsPanelGroups>,
  data: PlotsData,
  xGene: string | null,
  yGene: string | null,
  coloured: boolean,
): string {
  if (panel.pendingDatasetSet) return `Reading ${panel.setLabel ?? 'the set'}`
  if (data.status === 'reading') {
    const count = data.readingGenes.length
    return `Reading ${count.toLocaleString()} ${count === 1 ? 'gene' : 'genes'}`
  }
  if (data.status === 'preparing') return 'Preparing'
  if (data.status === 'confirm') return 'Waiting for Read'
  if (data.status === 'too-large') return 'Too large to read'
  if (xGene === null || yGene === null) return 'Nothing to plot'
  const against = `${yGene} against ${xGene}`
  return coloured && panel.setLabel !== null ? `${against} by ${panel.setLabel}` : against
}

function scatterNotes({
  panel,
  summary,
  nonFinite,
  elementNoun,
  log1pAvailable,
}: {
  readonly panel: ReturnType<typeof plotsPanelGroups>
  readonly summary: PlotGroupsSummary | null
  readonly nonFinite: number
  readonly elementNoun: string
  readonly log1pAvailable: boolean
}): readonly string[] {
  const notes: string[] = []
  const classNouns = (count: number) => (count === 1 ? 'class' : 'classes')

  if (panel.hiddenClassCount > 0) {
    notes.push(
      `${panel.hiddenClassCount.toLocaleString()} hidden ${classNouns(panel.hiddenClassCount)} left out; their ${elementNoun} are grey.`,
    )
  }
  if (panel.omittedClassCount > 0) {
    const shown = panel.groups.filter((group) => group.kind === 'class').length
    notes.push(
      `Colouring the first ${shown.toLocaleString()} of ${(shown + panel.omittedClassCount).toLocaleString()} classes; the others' ${elementNoun} are grey.`,
    )
  }
  if (panel.groups.some((group) => group.kind === 'selection')) {
    notes.push('The selection is not coloured: it overlaps the classes.')
  }
  for (const name of panel.limitedSelections) {
    notes.push(
      `${name} holds its first ${elementNoun} only: the query stopped at its limit.`,
    )
  }
  for (const error of panel.selectionErrors) {
    notes.push(`Left out, as its ${elementNoun} could not be found: ${error}`)
  }
  if (summary !== null && summary.unmatchedIds > 0) {
    notes.push(
      `${summary.unmatchedIds.toLocaleString()} listed ${elementNoun} match no ${elementNoun.replace(/s$/, '')} in the matrix and are left out.`,
    )
  }
  if (summary !== null && summary.repeatedCells > 0) {
    notes.push(
      `${summary.repeatedCells.toLocaleString()} ${elementNoun} are in more than one class: each takes its first class's colour and counts in every class.`,
    )
  }
  if (nonFinite > 0) {
    notes.push(
      `${nonFinite.toLocaleString()} ${elementNoun} hold a value that cannot be plotted and are left out.`,
    )
  }
  if (!log1pAvailable) {
    notes.push('The matrix holds negative values, so it looks scaled: log1p is off.')
  }
  return notes
}

// What the neighbourhood matrix shows in place of a plot (33-D5, D8).
function neighbourhoodMessage({
  available,
  datasetReady,
  unit,
  collectionMode,
  panel,
  hasClasses,
  state,
  radius,
  hasPlot,
  platformLabel,
  elementNoun,
}: {
  readonly available: boolean
  readonly datasetReady: boolean
  readonly unit: string | null
  readonly collectionMode: boolean
  readonly panel: ReturnType<typeof plotsPanelGroups>
  readonly hasClasses: boolean
  readonly state: NeighbourhoodState
  readonly radius: number
  readonly hasPlot: boolean
  readonly platformLabel: string
  readonly elementNoun: string
}): string | null {
  if (!available) {
    return `${platformLabel} ${elementNoun} have no annotation sets to group by.`
  }
  if (!datasetReady) return 'Plots show once the dataset has loaded.'
  if (unit === null) {
    return `Neighbourhoods need ${elementNoun} placed in space; these are placed by an embedding.`
  }
  if (collectionMode) {
    return `Neighbourhoods are of one dataset's classes: choose a class set in Group by.`
  }
  if (panel.pendingDatasetSet)
    return `Reading the classes of ${panel.setLabel ?? 'the set'}…`
  if (panel.datasetSetError !== null) {
    return `${panel.setLabel ?? 'The set'} could not be read: ${panel.datasetSetError}`
  }
  if (panel.pendingSelectionCount > 0)
    return `Finding the ${elementNoun} in each selection…`
  if (!hasClasses) {
    return `Load an annotation set in Cells › Clusters, or choose one in Group by, to find which classes sit together.`
  }
  const within = `${radius.toLocaleString()} ${unit}`
  switch (state.status) {
    case 'pairs':
      return `Finding the ${elementNoun} within ${within} of each other…`
    case 'shuffles':
      return state.preview !== null && hasPlot
        ? null
        : `Shuffling the classes: ${state.done.toLocaleString()} of ${state.total.toLocaleString()}…`
    case 'cancelled':
      return 'Cancelled.'
    case 'error':
      return `Neighbourhoods failed: ${state.message}`
    case 'ready':
      if (state.outcome.kind === 'over') {
        return `Within ${within} the ${elementNoun} make ${state.outcome.pairs.toLocaleString()} neighbour pairs, over the ${state.outcome.limit.toLocaleString()} this device holds. Use a smaller radius.`
      }
      if (
        state.outcome.result.basis === 'shuffles' &&
        state.outcome.result.permutations === 0
      ) {
        return `Exact values need each ${elementNoun.replace(/s$/, '')} in one class, and ${state.outcome.result.repeatedCells.toLocaleString()} ${elementNoun} are in more than one: choose a number of shuffles.`
      }
      return hasPlot ? null : `Finding the ${elementNoun} within ${within} of each other…`
    case 'idle':
      return `Finding the ${elementNoun} within ${within} of each other…`
  }
}

function neighbourhoodStatus(
  panel: ReturnType<typeof plotsPanelGroups>,
  classCount: number,
  state: NeighbourhoodState,
): string {
  if (panel.pendingDatasetSet) return `Reading ${panel.setLabel ?? 'the set'}`
  if (state.status === 'pairs') return 'Finding neighbours'
  if (state.status === 'shuffles') {
    const shuffling = `Shuffling ${state.done.toLocaleString()} of ${state.total.toLocaleString()}${state.workers > 1 ? ` on ${state.workers.toLocaleString()} workers` : ''}`
    return state.preview === null
      ? shuffling
      : `Exact values shown; ${shuffling.toLowerCase()}`
  }
  if (classCount === 0) return 'Nothing to plot'
  const classes = `${classCount.toLocaleString()} ${classCount === 1 ? 'class' : 'classes'}`
  return panel.setLabel === null
    ? `Neighbourhoods of ${classes}`
    : `Neighbourhoods of ${classes} of ${panel.setLabel}`
}

function neighbourhoodNotes(
  panel: ReturnType<typeof plotsPanelGroups>,
  outcome: NeighbourhoodOutcome | null,
  cellCount: number,
  hasSelection: boolean,
  elementNoun: string,
): readonly string[] {
  const notes: string[] = []
  const classNouns = (count: number) => (count === 1 ? 'class' : 'classes')

  if (panel.hiddenClassCount > 0) {
    notes.push(
      `${panel.hiddenClassCount.toLocaleString()} hidden ${classNouns(panel.hiddenClassCount)} left out; their ${elementNoun} take no part.`,
    )
  }
  if (panel.omittedClassCount > 0) {
    const shown = panel.groups.filter((group) => group.kind === 'class').length
    notes.push(
      `Showing the first ${shown.toLocaleString()} of ${(shown + panel.omittedClassCount).toLocaleString()} classes; the others' ${elementNoun} take no part.`,
    )
  }
  if (hasSelection && panel.groupNoun === 'class') {
    notes.push('The selection is left out: it overlaps the classes.')
  }
  if (outcome?.kind === 'result') {
    const { result } = outcome
    const unplaced = cellCount - result.labelledCells
    if (unplaced > 0) {
      notes.push(
        `${unplaced.toLocaleString()} ${elementNoun} in no class shown take no part.`,
      )
    }
    if (result.repeatedCells > 0) {
      notes.push(
        `${result.repeatedCells.toLocaleString()} ${elementNoun} are in more than one class and count in each.`,
      )
    }
    if (outcome.unmatchedIds > 0) {
      notes.push(
        `${outcome.unmatchedIds.toLocaleString()} listed ${elementNoun} are not on the map and are left out.`,
      )
    }
  }
  for (const name of panel.limitedSelections) {
    notes.push(
      `${name} holds its first ${elementNoun} only: the query stopped at its limit.`,
    )
  }
  for (const error of panel.selectionErrors) {
    notes.push(`Left out, as its ${elementNoun} could not be found: ${error}`)
  }
  return notes
}

function plotsStatus(
  panel: ReturnType<typeof plotsPanelGroups>,
  data: PlotsData,
): string {
  const geneCount = panel.genes.length
  const groupCount = panel.groups.length
  const setLabel = panel.setLabel

  if (panel.pendingDatasetSet) return `Reading ${panel.setLabel ?? 'the set'}`
  if (panel.pendingSelectionCount > 0) {
    const count = panel.pendingSelectionCount
    return `Finding the cells in ${count.toLocaleString()} ${count === 1 ? 'selection' : 'selections'}`
  }
  if (data.status === 'reading') {
    const count = data.readingGenes.length
    return `Reading ${count.toLocaleString()} ${count === 1 ? 'gene' : 'genes'}`
  }
  if (data.status === 'preparing') return 'Preparing'
  if (data.status === 'confirm') return 'Waiting for Read'
  if (data.status === 'too-large') return 'Too large to read'
  if (geneCount === 0 || groupCount === 0) return 'Nothing to plot'

  const genes = `${geneCount.toLocaleString()} ${geneCount === 1 ? 'gene' : 'genes'}`
  return setLabel === null ? `${genes} in the selection` : `${genes} by ${setLabel}`
}

function plotsMessage({
  available,
  datasetReady,
  collection,
  data,
  hasGenes,
  hasGroups,
  pendingSelectionCount,
  pendingSetLabel,
  datasetSetError,
  hasPlot,
  regrouping,
  platformLabel,
  elementNoun,
  largeRead,
}: {
  readonly available: boolean
  readonly datasetReady: boolean
  // Group by › Datasets: how far the reads of the collection are.
  readonly collection: CollectionPlotsView | null
  readonly data: PlotsData
  readonly hasGenes: boolean
  readonly hasGroups: boolean
  readonly pendingSelectionCount: number
  // A dataset set Plots is reading, and why one could not be read.
  readonly pendingSetLabel: string | null
  readonly datasetSetError: string | null
  readonly hasPlot: boolean
  // Genes are read, and the worker is grouping them anew.
  readonly regrouping: boolean
  readonly platformLabel: string
  readonly elementNoun: string
  readonly largeRead: string | null
}): string | null {
  if (!available) {
    return `${platformLabel} ${elementNoun} have no annotation sets to group by.`
  }
  if (!datasetReady) return 'Plots show once the dataset has loaded.'
  if (collection !== null) {
    if (!hasGenes) return 'Select genes in Cells › Genes to plot them.'
    return hasPlot ? null : collectionPlotsMessage(collection)
  }
  if (data.status === 'unavailable') return data.message
  if (!hasGenes) return 'Select genes in Cells › Genes to plot them.'
  if (pendingSetLabel !== null) return `Reading the classes of ${pendingSetLabel}…`
  if (datasetSetError !== null) return datasetSetError
  if (pendingSelectionCount > 0) return `Finding the ${elementNoun} in each selection…`
  if (!hasGroups) {
    return `Load an annotation set in Cells › Clusters, or draw a selection, to group the ${elementNoun}.`
  }
  if (data.status === 'error') return `Plots failed: ${data.message ?? 'unknown error'}`
  if (hasPlot) return null
  if (regrouping) return `Grouping the ${elementNoun}…`
  if (largeRead !== null) return largeRead
  if (data.status === 'cancelled') return 'Reading cancelled.'
  return data.status === 'ready'
    ? 'No gene could be read.'
    : 'Reading the selected genes…'
}

// What a large read fetches, and why (22-D7).
function largeReadNotice(data: PlotsData): string | null {
  const read = data.largeRead
  if (read === null) return null

  const genes = plotGenesPhrase(read.genes)
  const size = formatReadSize(read.bytes)
  const detail = read.detail === null ? '' : ` ${read.detail}`

  if (data.status === 'confirm') {
    return `Reading ${genes} reads about ${size} of the matrix, uncompressed.${detail} Read to go ahead.`
  }
  if (data.status === 'too-large') {
    return `Reading ${genes} would read about ${size} of the matrix, uncompressed: over the ${formatReadSize(PLOT_READ_MAX_BYTES)} the panel reads.${detail}`
  }
  return null
}

function plotsNotes(
  panel: ReturnType<typeof plotsPanelGroups>,
  summary: PlotGroupsSummary | null,
  elementNoun: string,
  log1pAvailable: boolean,
  plotKind: PlotKind,
): readonly string[] {
  const notes: string[] = []

  if (panel.omittedGeneCount > 0) {
    notes.push(
      `Plotting the first ${PLOT_MAX_GENES} of ${(PLOT_MAX_GENES + panel.omittedGeneCount).toLocaleString()} selected genes.`,
    )
  }
  const groupNouns = (count: number) =>
    panel.groupNoun === 'selection'
      ? count === 1
        ? 'selection'
        : 'selections'
      : panel.groupNoun === 'dataset'
        ? count === 1
          ? 'dataset'
          : 'datasets'
        : count === 1
          ? 'class'
          : 'classes'

  if (panel.hiddenClassCount > 0) {
    notes.push(
      `${panel.hiddenClassCount.toLocaleString()} hidden ${groupNouns(panel.hiddenClassCount)} left out.`,
    )
  }
  if (panel.omittedClassCount > 0) {
    const shown = panel.groups.filter((group) => group.kind !== 'selection').length
    const showing = `Showing the first ${shown.toLocaleString()} of ${(shown + panel.omittedClassCount).toLocaleString()} ${groupNouns(2)}`
    // A set read for the plot alone has no legend to hide classes in.
    notes.push(
      panel.setKind === 'collection'
        ? `${showing}${plotKind === 'heatmap' ? '.' : '; the heatmap plots more.'}`
        : panel.setKind === 'dataset'
          ? `${showing}; load ${panel.setLabel ?? 'the set'} in Cells › Clusters to choose classes${plotKind === 'heatmap' ? '' : ', or use the heatmap'}.`
          : `${showing}; hide ${groupNouns(2)} to choose others.`,
    )
  }
  for (const name of panel.limitedSelections) {
    notes.push(
      `${name} holds its first ${elementNoun} only: the query stopped at its limit.`,
    )
  }
  for (const error of panel.selectionErrors) {
    notes.push(`Left out, as its ${elementNoun} could not be found: ${error}`)
  }
  if (panel.selectionHitCellLimit) {
    const name = panel.groups.find((group) => group.kind === 'selection')?.label
    notes.push(
      `${name ?? 'The selection'} holds its first ${elementNoun} only: the query stopped at its limit.`,
    )
  }
  if (summary !== null && summary.unmatchedIds > 0) {
    notes.push(
      `${summary.unmatchedIds.toLocaleString()} listed ${elementNoun} match no ${elementNoun.replace(/s$/, '')} in the matrix and are left out.`,
    )
  }
  if (summary !== null && summary.repeatedCells > 0) {
    notes.push(
      `${summary.repeatedCells.toLocaleString()} ${elementNoun} are in more than one ${groupNouns(1)} and count in each.`,
    )
  }
  if (!log1pAvailable) {
    notes.push('The matrix holds negative values, so it looks scaled: log1p is off.')
  }

  return notes
}
