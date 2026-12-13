import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { slug } from '../../utils/slug'
import { lazyIdLookup } from '../../data/lazyIdLookup'
import {
  rowsCellMetadataTrack,
  type ContinuousCellMetadataTrack,
} from '../../data/customAnnotations'
import { annotationSetGrouping } from '../annotations/annotationModel'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import { formatCsv } from '../../utils/csv'
import type { CellMetadataTrackValuesLoader } from '../annotations/useCellMetadataTrackValues'
import type {
  AnnotationLoader,
  CellOutlinesLoader,
  RoiCellsLoader,
} from '../app-shell/appDependencies'
import { downloadTextFile, type AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { UndoOffer } from '../app-shell/useUndoToast'
import { plotFileName } from '../plots/plotExport'
import {
  datasetSetOptionId,
  formatReadSize,
  plotGenesPhrase,
  plotSetOptions,
  SELECTIONS_SET_ID,
  type PlotDatasetSet,
} from '../plots/plotsPanelModel'
import { useSelectionCells } from '../plots/useSelectionCells'
import type { SavedSelection } from '../roi/selectionListModel'
import { selectedCellBoundaryBbox } from '../cells/cellDetailModel'
import { DEFAULT_CELL_IMAGE_RADIUS } from '../../data/cellImageMeasurer'
import {
  CellImageMeasurements,
  type CellImageMeasurementsSnapshot,
} from './cellImageMeasurements'
import { CellOutlineReader } from './cellOutlineReader'
import { defaultCellPictureField, type CellPictureOutline } from './cellPictureModel'
import type { CellQueryPictureImage } from './CellPicture'
import type { GeneSourceOpener } from './cellGeneColumns'
import {
  cellColumnNeeds,
  CellColumnReader,
  cellColumnState,
  objectId,
  type CellColumnState,
  type CellQueryClassOption,
} from './cellColumnReader'
import {
  CELL_QUERY_ID_COLUMN,
  type CellQueryCondition,
  type CellQuerySort,
} from './cellQuery'
import {
  imageChannelOptions,
  imageColumnNeeds,
  imageGroupNote,
  imageLevelOptions,
  measuredRange,
  measurementView,
  type CellQueryConditionImage,
  type CellQueryImageChannel,
  type CellQueryImageProgress,
  type CellQueryMeasurementView,
} from './cellQueryImage'
import {
  cellQueryColumns,
  cellQueryCountCopy,
  savedClassCopy,
  cellQueryImageColumns,
  defaultCellQueryCondition,
  defaultQueryClassName,
  formatCellQueryNumber,
  geneColumn,
  imageColumn,
  isConditionComplete,
  isImageColumnId,
  isNeighbourhoodColumnId,
  neighbourhoodColumn,
  neighbourhoodColumnId,
  overviewCellColumns,
  parseGeneColumnId,
  parseImageColumnId,
  parseNeighbourhoodColumnId,
  setColumnId,
  type CellQueryColumn,
  type CellQueryImageChannelOption,
} from './cellQueryModel'
import {
  createCellQuerySession,
  type CellQuerySession,
  type CellQueryValues,
} from './cellQuerySession'
import type { Annotation } from '../../data/annotation'
import {
  cellRadius,
  type CellPositions,
  type NeighbourMeasure,
} from '../neighbourhood/neighbourSearch'
import { MICROMETERS } from '../../data/units'

// The Cell Query window (plan 23-B to 23-E): conditions on the dataset's
// columns, the cells that match them in a table, and saving them as a class.
// Columns are read the first time a condition or table column uses them
// and handed to a query worker (23-D4), which matches and sorts. The table
// asks it for the values of the rows in view only (23-D5).

// Edits wait this long before matching (23-D4).
export const CELL_QUERY_RUN_DELAY_MS = 250
// Rows per values request when exporting.
const EXPORT_CHUNK = 20_000

export type { CellQueryClassOption } from './cellColumnReader'

export interface CellQueryConditionView {
  readonly index: number
  readonly condition: CellQueryCondition
  // Null when the dataset no longer lists the column.
  readonly column: CellQueryColumn | null
  readonly status: 'loading' | 'ready' | 'error'
  readonly message: string | null
  readonly classes: readonly CellQueryClassOption[]
  readonly complete: boolean
  // For an image column (plan 26): its settings and measurement.
  readonly image: CellQueryConditionImage | null
  // For a distance column (plan 33-D3, D4).
  readonly neighbourhood: CellQueryConditionNeighbourhood | null
  // Why the column waits, in place of "Reading…": a gene read waiting for
  // Read (plan 35-D3).
  readonly pending: string | null
}

export interface CellQueryConditionNeighbourhood {
  readonly setLabel: string
  readonly classIds: readonly string[]
  // The classes measured to: a new column, so the distances are worked out
  // again.
  readonly onClassesChange: (classIds: readonly string[]) => void
  // Adds the distances as a metadata track and colours the cells by it
  // (33-D4); null until they are worked out.
  readonly onColourCells: (() => void) | null
  readonly colouring: boolean
  // From centres, or the edges of discs of the cells' areas (33-D13); edges
  // only where the cells have areas in µm².
  readonly measure: NeighbourMeasure
  readonly edgesAvailable: boolean
  readonly onMeasureChange: (measure: NeighbourMeasure) => void
}

export interface CellQueryTableColumn {
  readonly id: string
  readonly label: string
  readonly kind: 'id' | 'number' | 'category'
  readonly unit?: string | undefined
  // Added with Add column, not by a condition.
  readonly removable: boolean
  readonly sort: CellQuerySort['direction'] | null
}

export interface CellQueryTableModel {
  readonly columns: readonly CellQueryTableColumn[]
  readonly rowCount: number
  // Functions, not arrays: a million rows as props would be walked by
  // React's dev build on every render.
  readonly cellIdAt: (index: number) => string
  // Each column's text for rows start to end, read from the worker.
  readonly readValues: (start: number, end: number) => Promise<CellQueryRowValues>
  // Changes when the rows or columns do, so values read before are dropped.
  readonly valuesKey: string
  readonly selectedCellId: string | null
  readonly onSelectRow: (index: number) => void
  readonly onSort: (columnId: string) => void
  readonly addColumnOptions: readonly CellQueryColumn[]
  readonly onAddColumn: (columnId: string) => void
  readonly onRemoveColumn: (columnId: string) => void
  // Changes when the rows do, so the table scrolls back to the top.
  readonly resultKey: string
  readonly cellAt: (index: number) => OverviewCellDatum | null
  // Null while Picture is Off.
  readonly pictures: CellQueryPictures | null
  // Micrometres across, or null for Off.
  readonly pictureField: number | null
  readonly onPictureFieldChange: (field: number | null) => void
}

// A picture per row (plan 23-D10).
export interface CellQueryPictures {
  // Changes with the dataset, whose tiles and outlines are dropped.
  readonly key: string
  readonly field: number
  // The elements are Visium spots, drawn as their circles.
  readonly spots: boolean
  // Null for a dataset without an image: outlines alone.
  readonly image: CellQueryPictureImage | null
  // Tells the outline of each cell in rows start to end, at once for those
  // read before.
  readonly readOutlines: (
    start: number,
    end: number,
    signal: AbortSignal,
    onOutline: (cellId: string, outline: CellPictureOutline | null) => void,
  ) => Promise<void>
}

export interface CellQueryModel {
  // The window's status line.
  readonly status: string
  readonly loading: boolean
  readonly elementNoun: string
  // Every column, for Add condition.
  readonly columnOptions: readonly CellQueryColumn[]
  readonly conditions: readonly CellQueryConditionView[]
  readonly onAddCondition: (columnId: string) => void
  readonly onConditionChange: (index: number, condition: CellQueryCondition) => void
  readonly onRemoveCondition: (index: number) => void
  // Removes every condition, with Undo; null with none (a11y-ui review
  // ISS-161).
  readonly onClearConditions: (() => void) | null
  // Null until the first match.
  readonly matchCount: number | null
  readonly totalCount: number
  readonly matching: boolean
  readonly notes: readonly string[]
  readonly errors: readonly string[]
  readonly table: CellQueryTableModel
  readonly saveName: string
  readonly saveNamePlaceholder: string
  readonly onSaveNameChange: (name: string) => void
  readonly canSave: boolean
  readonly onSaveClass: () => void
  readonly exporting: boolean
  // A current, successful result with rows, its columns read.
  readonly canExport: boolean
  readonly onExportCsv: () => void
  // Why the image's channels are not listed, or null (plan 26-D1).
  readonly imageNote: string | null
  // Where genes are chosen, while none is (plan 35-D1), or null.
  readonly geneNote: string | null
  // Measurements for table columns no condition shows.
  readonly tableMeasurements: readonly CellQueryMeasurementView[]
  readonly imageProgress: CellQueryImageProgress
  // Genes whose read waits for Read (plan 35-D3), or null.
  readonly geneRead: CellQueryGeneRead | null
  // The matching rows the map rings while the window is open, or null
  // (a11y-ui review ISS-144).
  readonly mapRows: Uint32Array | null
  readonly showOnMap: boolean
  readonly onShowOnMapChange: (show: boolean) => void
}

export interface CellQueryGeneRead {
  // What the read fetches, under the conditions.
  readonly message: string
  // The Read button's title.
  readonly title: string
  readonly onRead: () => void
}

export interface CellQueryModelInput {
  readonly open: boolean
  // The platform's cells can be queried (not images or Visium HD bins).
  readonly available: boolean
  readonly datasetUrl: string | null
  readonly datasetReady: boolean
  readonly cells: readonly OverviewCellDatum[]
  readonly elementNoun: string
  readonly annotations: readonly Annotation<string>[]
  // The dataset's sets Clusters has not loaded, read for the query alone,
  // and every set the dataset lists, for conditions on a set Clusters has
  // since loaded.
  readonly datasetSets: readonly PlotDatasetSet[]
  readonly annotationGroups: readonly { readonly id: string; readonly label: string }[]
  readonly loadSetAnnotations: AnnotationLoader
  readonly savedSelections: readonly SavedSelection[]
  readonly loadSelectionCells: RoiCellsLoader
  readonly metadataTracks: readonly ContinuousCellMetadataTrack[]
  readonly loadMetadataTrackValues: CellMetadataTrackValuesLoader
  // Gene columns (plan 35-D1): the genes chosen in Cells › Genes that the
  // matrix holds, listed under Add condition; every gene the dataset lists,
  // which a condition from a link may name, or null while they load; the
  // expression matrix, and which of its matrices to read.
  readonly genes?: readonly string[]
  readonly geneNames?: readonly string[] | null
  readonly openGeneSource?: GeneSourceOpener | null
  readonly expressionMatrix?: string
  // Kept by App for the link (query=).
  readonly conditions: readonly CellQueryCondition[]
  readonly onConditionsChange: (conditions: readonly CellQueryCondition[]) => void
  readonly selectedCellId: string | null
  readonly onSelectCell: (cellId: string) => void
  readonly onSaveClass: (name: string, cellIds: readonly string[]) => void
  // The canvas's image, for the pictures; null for none.
  readonly pictureImage: CellQueryPictureImage | null
  // The pictures' outlines (plan 23-H).
  readonly loadCellOutlines: CellOutlinesLoader
  // The canvas's image channels, measured for image columns (plan 26).
  readonly imageChannels: readonly CellQueryImageChannel[]
  // The plane the canvas shows of a z-stack, or null.
  readonly imageZPlane: number | null
  // The time point the canvas shows of a time series, or null (plan 28).
  readonly imageTimePoint?: number | null
  // True while Play steps through the time points: the image columns offered
  // keep the time point Play started from, and nothing is measured until it
  // stops (plan 28-D14).
  readonly imagePlaying?: boolean
  // The length unit of the cells' positions, or null when they are not
  // placed in space, which leaves out distances (plan 33).
  readonly neighbourhoodUnit?: string | null
  // Adds a worked-out column as a metadata track and colours by it (33-D4).
  readonly onSaveTrack?: (track: ContinuousCellMetadataTrack) => void
  readonly appendDebugEvent: AppendDebugEvent
  // Offers Undo after Clear conditions, as removals do.
  readonly offerUndo?: (offer: UndoOffer) => void
  readonly createSession?: () => CellQuerySession
  readonly createImageMeasurements?: () => CellImageMeasurements
  // Shared with the Python console (plan 29), which reads the same columns;
  // the model makes its own without one.
  readonly columnReader?: CellColumnReader
}

interface SessionEntry {
  readonly url: string
  readonly cells: readonly OverviewCellDatum[]
  // The render's rowsKey for these rows.
  readonly rowsKey: string
  readonly session: CellQuerySession
  // Each column's key as last sent.
  readonly sent: Map<string, string>
  // The positions go once, before the first distance column (33-D3).
  positionsSent: boolean
  // The matrix's cells go before the first gene column (35-D5).
  matrixRowsSent: object | null
}

interface QueryResult {
  readonly key: string
  readonly rows: Uint32Array
  readonly total: number
  readonly error: string | null
}

// Each row's text by column, for a run of the table's rows.
export type CellQueryRowValues = readonly Readonly<Record<string, string>>[]

const EMPTY_CLASSES: readonly CellQueryClassOption[] = []
const NO_MEASUREMENTS: readonly CellQueryMeasurementView[] = []
const NO_ERRORS: ReadonlyMap<string, string> = new Map()
const NO_COUNTS: ReadonlyMap<string, number> = new Map()
const NO_RANGES: ReadonlyMap<
  string,
  { readonly min: number; readonly max: number } | null
> = new Map()
const NO_TRACK_SAVE = (): void => undefined
const NO_GENES: readonly string[] = []

function createCellImageMeasurements(): CellImageMeasurements {
  return new CellImageMeasurements()
}

// The canvas's image channels at the plane it shows, as Cell Query measures
// them (plan 26, 28).
interface ShownImagePlane {
  readonly imageChannels: readonly CellQueryImageChannel[]
  readonly imageZPlane: number | null
  readonly imageTimePoint: number | null
}

interface PlayedFromPlane extends ShownImagePlane {
  readonly datasetUrl: string | null
  readonly playing: boolean
}

export function useCellQueryModel({
  open,
  available,
  datasetUrl,
  datasetReady,
  cells,
  elementNoun,
  annotations,
  datasetSets,
  annotationGroups,
  loadSetAnnotations,
  savedSelections: savedSelectionList,
  loadSelectionCells,
  metadataTracks,
  loadMetadataTrackValues,
  genes = NO_GENES,
  geneNames = NO_GENES,
  openGeneSource = null,
  expressionMatrix,
  conditions,
  onConditionsChange,
  offerUndo,
  selectedCellId,
  onSelectCell,
  onSaveClass,
  pictureImage,
  loadCellOutlines,
  imageChannels,
  imageZPlane,
  imageTimePoint = null,
  imagePlaying = false,
  neighbourhoodUnit = null,
  onSaveTrack = NO_TRACK_SAVE,
  appendDebugEvent,
  createSession = createCellQuerySession,
  createImageMeasurements = createCellImageMeasurements,
  columnReader: sharedColumnReader,
}: CellQueryModelInput): CellQueryModel {
  const active = open && available && datasetReady && datasetUrl !== null
  const [extraColumnIds, setExtraColumnIds] = useState<readonly string[]>([])
  // 'default' follows the dataset: 40 µm with an image (80 µm for Visium
  // spots), Off without.
  const [pictureChoice, setPictureChoice] = useState<number | null | 'default'>('default')
  const [sort, setSort] = useState<CellQuerySort | null>(null)
  const [saveName, setSaveName] = useState('')
  // The last Save As Class, said in the status line until the conditions
  // change (a11y-ui review ISS-057).
  const [saved, setSaved] = useState<{
    readonly conditions: readonly CellQueryCondition[]
    readonly text: string
  } | null>(null)
  const [exporting, setExporting] = useState(false)
  // A failed export, for the dataset it was of.
  const [exportError, setExportError] = useState<{
    readonly url: string
    readonly message: string
  } | null>(null)

  // The columns (23-D2).
  const cellColumns = useMemo(
    () => overviewCellColumns(active ? cells : []),
    [active, cells],
  )
  const setOptions = useMemo(
    () =>
      plotSetOptions({
        annotations,
        savedSelectionCount: savedSelectionList.length,
        datasetSets,
        datasetSet: null,
      }),
    [annotations, datasetSets, savedSelectionList.length],
  )
  // Image columns (plan 26), measured by a store of the dataset's
  // measurements whose state changes render the window.
  const [measurements] = useState(createImageMeasurements)
  const imageSnapshot = useSyncExternalStore(
    measurements.subscribe,
    measurements.getSnapshot,
    measurements.getSnapshot,
  )
  const imageChannelList = useMemo(
    () => (active ? imageChannelOptions(imageChannels, imageSnapshot) : []),
    [active, imageChannels, imageSnapshot],
  )
  // The plane shown when Play last started (28-D14): its image columns are
  // offered while Play runs, and its channels measure them once Play stops.
  // Kept while rendering, as the menu reads it.
  const [playedFrom, setPlayedFrom] = useState<PlayedFromPlane | null>(null)
  if (
    imagePlaying &&
    (playedFrom?.playing !== true || playedFrom.datasetUrl !== datasetUrl)
  ) {
    setPlayedFrom({
      datasetUrl,
      imageChannels,
      imageZPlane,
      imageTimePoint,
      playing: true,
    })
  } else if (!imagePlaying && playedFrom?.playing === true) {
    setPlayedFrom({ ...playedFrom, playing: false })
  }
  const playedFromHere = playedFrom?.datasetUrl === datasetUrl ? playedFrom : null
  const offeredPlane =
    imagePlaying && playedFromHere !== null
      ? playedFromHere
      : { imageZPlane, imageTimePoint }
  // Values read on demand: dataset sets and metadata tracks by the column
  // reader, kept for the dataset, and the saved selections' cells.
  // A reader of its own is stopped with the model; a shared one is not.
  const [readerHeld] = useState(() => ({
    reader:
      sharedColumnReader ??
      new CellColumnReader({
        loadSetAnnotations,
        loadMetadataTrackValues,
        appendDebugEvent,
        openGeneSource,
        ...(expressionMatrix === undefined ? {} : { geneMatrix: expressionMatrix }),
      }),
    own: sharedColumnReader === undefined,
  }))
  const columnReader = readerHeld.reader
  const columnLoads = useSyncExternalStore(
    columnReader.subscribe,
    columnReader.getSnapshot,
    columnReader.getSnapshot,
  )
  // Cells without an area are discs of a radius set in the condition (26-D4).
  const imageRadius =
    cellColumns.numbers.cellArea === undefined ? DEFAULT_CELL_IMAGE_RADIUS : undefined
  const resolveImageColumn = useCallback(
    (columnId: string): CellQueryColumn | null => {
      const spec = parseImageColumnId(columnId)
      const channel =
        spec === null
          ? undefined
          : imageChannelList.find((candidate) => candidate.id === spec.channelId)
      if (spec === null || channel === undefined) return null
      const state = imageMeasurementState(imageSnapshot, columnId)
      const values =
        state?.status !== 'ready'
          ? undefined
          : spec.stat === 'mean'
            ? state.result.mean
            : state.result.above
      return imageColumn(
        spec,
        channel,
        values === undefined ? undefined : measuredRange(values),
      )
    },
    [imageChannelList, imageSnapshot],
  )
  const nonImageColumns = useMemo(
    () =>
      cellQueryColumns({
        cellColumns,
        setOptions,
        genes,
        tracks: metadataTracks,
        neighbourhoodUnit,
      }),
    [cellColumns, genes, metadataTracks, neighbourhoodUnit, setOptions],
  )
  // The dataset's genes, which a gene condition may name (35-D1).
  const geneNameSet = useMemo(
    () => (geneNames === null ? null : new Set(geneNames)),
    [geneNames],
  )
  // The rows the results are for: the dataset's cells as drawn.
  const rowsKey = `${datasetUrl ?? ''}|${objectId(cells)}`
  // Distance and gene columns (plans 33-D3, 35-D2): the ranges the worker
  // found; and the names of each set's classes for distances' labels.
  const [columnRanges, setColumnRanges] = useState<{
    readonly rowsKey: string
    readonly ranges: ReadonlyMap<
      string,
      { readonly min: number; readonly max: number } | null
    >
  }>({ rowsKey: '', ranges: NO_RANGES })
  const classLabels = useMemo(
    () =>
      setClassLabels(
        annotations,
        columnLoads.url === datasetUrl ? columnLoads.sets : new Map(),
        savedSelectionList,
      ),
    [annotations, columnLoads, datasetUrl, savedSelectionList],
  )
  // Edges are offered where cells have areas in µm² and lie in µm (33-D13).
  const edgesAvailable = useMemo(
    () =>
      neighbourhoodUnit === MICROMETERS &&
      cells.some((cell) => Number.isFinite(cellRadius(cell.cellArea))),
    [cells, neighbourhoodUnit],
  )
  const resolveColumn = useCallback(
    (columnId: string): CellQueryColumn | null => {
      const gene = parseGeneColumnId(columnId)
      if (gene !== null) {
        if (geneNameSet === null || !geneNameSet.has(gene)) return null
        const range =
          (columnRanges.rowsKey === rowsKey
            ? columnRanges.ranges.get(columnId)
            : undefined) ?? undefined
        return geneColumn(gene, range, expressionMatrix)
      }
      const near = parseNeighbourhoodColumnId(columnId)
      if (near !== null) {
        if (neighbourhoodUnit === null) return null
        const setId = setColumnId(near.setId)
        const setColumn =
          nonImageColumns.find((column) => column.id === setId) ??
          unlistedDatasetSetColumn(setId, annotationGroups)
        const range =
          (columnRanges.rowsKey === rowsKey
            ? columnRanges.ranges.get(columnId)
            : undefined) ?? undefined
        const column =
          setColumn === null
            ? null
            : neighbourhoodColumn(
                setColumn,
                near.classIds,
                (classId) => classLabels.get(classId) ?? classId,
                neighbourhoodUnit,
                range,
                near.measure === 'edges' && edgesAvailable ? 'edges' : 'centres',
              )
        // The condition's own ID, kept when its set is read another way.
        return column === null ? null : { ...column, id: columnId }
      }
      return (
        resolveImageColumn(columnId) ??
        nonImageColumns.find((column) => column.id === columnId) ??
        unlistedDatasetSetColumn(columnId, annotationGroups)
      )
    },
    [
      annotationGroups,
      classLabels,
      columnRanges,
      edgesAvailable,
      expressionMatrix,
      geneNameSet,
      neighbourhoodUnit,
      nonImageColumns,
      resolveImageColumn,
      rowsKey,
    ],
  )
  // The sort, while the dataset lists its column: one kept from another
  // dataset is left out until it does, as conditions are, rather than
  // waiting on a column that never comes.
  // Columns the conditions, table and sort use.
  const tableColumnIds = useMemo(
    () =>
      uniqueStrings([
        ...conditions.map((condition) => condition.columnId),
        ...extraColumnIds,
      ]),
    [conditions, extraColumnIds],
  )
  // Only on a column the table shows, so a removed condition's column does
  // not keep ordering the rows with no arrow to say so.
  const activeSort =
    sort === null ||
    sort.columnId === CELL_QUERY_ID_COLUMN ||
    (tableColumnIds.includes(sort.columnId) && resolveColumn(sort.columnId) !== null)
      ? sort
      : null
  const neededColumns = useMemo(
    () =>
      uniqueStrings([
        ...tableColumnIds,
        ...(activeSort === null || activeSort.columnId === CELL_QUERY_ID_COLUMN
          ? []
          : [activeSort.columnId]),
      ]).flatMap((id) => {
        const column = resolveColumn(id)
        return column === null ? [] : [column]
      }),
    [activeSort, resolveColumn, tableColumnIds],
  )
  const imageNeeds = useMemo(
    () => imageColumnNeeds(neededColumns, imageChannelList),
    [imageChannelList, neededColumns],
  )
  const columnOptions = useMemo(
    () => [
      ...nonImageColumns,
      ...cellQueryImageColumns({
        channels: imageChannelList,
        z: offeredPlane.imageZPlane ?? undefined,
        timePoint: offeredPlane.imageTimePoint ?? undefined,
        radius: imageRadius,
        channelsInUse: imageNeeds.channelsInUse,
      }),
    ],
    [
      imageChannelList,
      imageNeeds.channelsInUse,
      imageRadius,
      offeredPlane.imageTimePoint,
      offeredPlane.imageZPlane,
      nonImageColumns,
    ],
  )

  // Measures what the image columns need while the window is open; another
  // dataset, or other cells, start again.
  const imageChannelsRef = useRef<{
    readonly shown: ShownImagePlane
    readonly playedFrom: ShownImagePlane | null
  }>({ shown: { imageChannels, imageZPlane, imageTimePoint }, playedFrom: null })
  useEffect(() => {
    imageChannelsRef.current = {
      shown: { imageChannels, imageZPlane, imageTimePoint },
      playedFrom: playedFromHere,
    }
  })
  useEffect(() => {
    measurements.reset()
  }, [cells, datasetUrl, measurements])
  useEffect(() => {
    measurements.sync(active ? imageNeeds.needs : [], {
      cells,
      paused: imagePlaying,
      loaderFor: (channelId, z, timePoint) => {
        const { shown, playedFrom: started } = imageChannelsRef.current
        const plane = [shown, started].find(
          (candidate) =>
            candidate !== null &&
            candidate.imageZPlane === z &&
            candidate.imageTimePoint === timePoint,
        )
        return (
          plane?.imageChannels.find((channel) => channel.id === channelId)?.loader ?? null
        )
      },
      onMeasured: (spec, ms, bytes) => {
        const name =
          imageChannelsRef.current.shown.imageChannels.find(
            (channel) => channel.id === spec.channelId,
          )?.name ?? spec.channelId
        appendDebugEvent(
          `Cell query: measured ${name} at level ${spec.level.toString()} in ${(ms / 1000).toFixed(1)} s (${formatReadSize(bytes)})`,
        )
      },
    })
  }, [active, appendDebugEvent, cells, imageNeeds.needs, imagePlaying, measurements])
  useEffect(() => {
    if (!active) return
    measurements.findThresholds(
      imageChannels.filter(
        (channel) =>
          channel.histogram?.threshold === undefined &&
          imageChannelList.some((option) => option.id === channel.id),
      ),
    )
  }, [active, imageChannelList, imageChannels, measurements])
  // Each level's size for the Resolution lists of the channels in use.
  useEffect(() => {
    if (!active) return
    measurements.findLevelSizes(
      imageChannels.filter((channel) => imageNeeds.channelsInUse.includes(channel.id)),
    )
  }, [active, imageChannels, imageNeeds.channelsInUse, measurements])
  useEffect(
    () => () => {
      measurements.reset()
    },
    [measurements],
  )

  const columnNeeds = useMemo(
    () => cellColumnNeeds(neededColumns, metadataTracks),
    [metadataTracks, neededColumns],
  )
  useEffect(() => {
    columnReader.setLoaders({
      loadSetAnnotations,
      loadMetadataTrackValues,
      appendDebugEvent,
      openGeneSource,
      ...(expressionMatrix === undefined ? {} : { geneMatrix: expressionMatrix }),
    })
  }, [
    appendDebugEvent,
    columnReader,
    expressionMatrix,
    loadMetadataTrackValues,
    loadSetAnnotations,
    openGeneSource,
  ])
  useEffect(() => {
    columnReader.sync(datasetUrl, columnNeeds, active)
  }, [active, columnNeeds, columnReader, datasetUrl])
  useEffect(
    () => () => {
      if (readerHeld.own) readerHeld.reader.dispose()
    },
    [readerHeld],
  )
  const savedSelections = useSelectionCells({
    enabled:
      active &&
      neededColumns.some(
        (column) =>
          column.source.kind === 'set' && column.source.setKind === 'selections',
      ),
    datasetUrl,
    selections: savedSelectionList,
    loadCells: loadSelectionCells,
    appendDebugEvent,
  })

  // Built when a column first counts its classes, not while Cell Query is
  // closed (optimization pass, O5).
  const placedCellIds = useMemo(
    () =>
      lazyIdLookup(
        cells,
        (cell) => cell.id,
        () => true,
      ),
    [cells],
  )
  const columnInputs = useMemo(() => {
    const inputs = new Map<string, CellColumnState>()
    for (const column of neededColumns) {
      inputs.set(
        column.id,
        cellColumnState(column, {
          datasetUrl,
          cells,
          placedCellIds,
          cellColumns,
          annotations,
          savedSelections,
          metadataTracks,
          loads: columnLoads,
          imageSnapshot,
          imageOverLimit: imageNeeds.overLimit,
        }),
      )
    }
    return inputs
  }, [
    annotations,
    cellColumns,
    cells,
    columnLoads,
    datasetUrl,
    placedCellIds,
    imageNeeds.overLimit,
    imageSnapshot,
    metadataTracks,
    neededColumns,
    savedSelections,
  ])

  // The query sent to the worker: complete conditions on listed columns
  // (23-D3). The others show why they are left out.
  const activeConditions = useMemo(
    () =>
      conditions.filter(
        (condition) =>
          isConditionComplete(condition) && resolveColumn(condition.columnId) !== null,
      ),
    [conditions, resolveColumn],
  )
  const usedColumnIds = [
    ...activeConditions.map((condition) => condition.columnId),
    ...(activeSort === null || activeSort.columnId === CELL_QUERY_ID_COLUMN
      ? []
      : [activeSort.columnId]),
  ]
  const runnable =
    active && usedColumnIds.every((id) => columnInputs.get(id)?.status === 'ready')
  const blocked = usedColumnIds.some((id) => columnInputs.get(id)?.status === 'error')
  const readyKey = [...columnInputs]
    .map(([id, input]) => (input.status === 'ready' ? `${id}=${input.key}` : ''))
    .join('\u0000')
  const runKey = `${rowsKey}|${JSON.stringify(activeConditions, numbersInJson)}|${JSON.stringify(
    activeSort,
  )}|${readyKey}`

  const [result, setResult] = useState<QueryResult | null>(null)
  // Per column, for the rows they were set on.
  const [columnStates, setColumnStates] = useState<{
    readonly rowsKey: string
    readonly errors: ReadonlyMap<string, string>
    readonly unmatched: ReadonlyMap<string, number>
  }>({ rowsKey: '', errors: new Map(), unmatched: new Map() })
  const columnErrors = columnStates.rowsKey === rowsKey ? columnStates.errors : NO_ERRORS
  const unmatched = columnStates.rowsKey === rowsKey ? columnStates.unmatched : NO_COUNTS
  const entryRef = useRef<SessionEntry | null>(null)

  // Another dataset, or new cells, frees the worker even while the window is
  // closed.
  useEffect(() => {
    const entry = entryRef.current
    if (entry !== null && (entry.url !== datasetUrl || entry.cells !== cells)) {
      entry.session.dispose()
      entryRef.current = null
    }
  }, [cells, datasetUrl])

  // The latest inputs, read by the effect below without restarting it.
  const latestRef = useRef({ columnInputs, activeConditions, activeSort, createSession })
  useEffect(() => {
    latestRef.current = { columnInputs, activeConditions, activeSort, createSession }
  })

  // Sends changed columns, then matches once edits pause (23-D4).
  useEffect(() => {
    if (!active || datasetUrl === null) return

    const latest = latestRef.current
    const entry = sessionEntry(entryRef, datasetUrl, cells, rowsKey, latest.createSession)
    const updateColumnStates = (
      update: (errors: Map<string, string>, unmatchedIds: Map<string, number>) => void,
    ) => {
      setColumnStates((current) => {
        const same = current.rowsKey === entry.rowsKey
        const errors = new Map(same ? current.errors : [])
        const unmatchedIds = new Map(same ? current.unmatched : [])
        update(errors, unmatchedIds)
        return { rowsKey: entry.rowsKey, errors, unmatched: unmatchedIds }
      })
    }

    // A distance column per choice of classes, and a gene column per gene:
    // those no longer used go, as each holds a value per cell (33-D3, 35-D5).
    for (const columnId of [...entry.sent.keys()]) {
      if (
        (isNeighbourhoodColumnId(columnId) || parseGeneColumnId(columnId) !== null) &&
        !latest.columnInputs.has(columnId)
      ) {
        entry.sent.delete(columnId)
        entry.session.deleteColumn(columnId)
      }
    }

    for (const [columnId, input] of latest.columnInputs) {
      if (input.status !== 'ready' || entry.sent.get(columnId) === input.key) continue
      if (isNeighbourhoodColumnId(columnId) && !entry.positionsSent) {
        entry.session.setPositions(cellPositions(cells))
        entry.positionsSent = true
      }
      if (input.matrixRows !== undefined && entry.matrixRowsSent !== input.matrixRows) {
        entry.session.setMatrixRows(input.matrixRows)
        entry.matrixRowsSent = input.matrixRows
      }
      entry.sent.set(columnId, input.key)
      const startedAt = performance.now()
      entry.session.setColumn(input.request()).then(
        (summary) => {
          if (entryRef.current !== entry) return
          updateColumnStates((errors, unmatchedIds) => {
            unmatchedIds.set(columnId, summary.unmatchedIds)
            errors.delete(columnId)
          })
          if (summary.range !== undefined) {
            const range = summary.range
            setColumnRanges((current) => {
              const same = current.rowsKey === entry.rowsKey
              const ranges = new Map(same ? current.ranges : [])
              ranges.set(columnId, range)
              return { rowsKey: entry.rowsKey, ranges }
            })
            const elapsed = Math.round(performance.now() - startedAt).toLocaleString()
            const gene = parseGeneColumnId(columnId)
            appendDebugEvent(
              gene === null
                ? `Cell query: distances worked out in ${elapsed} ms`
                : `Cell query: ${gene} placed on the ${elementNoun} in ${elapsed} ms`,
            )
          }
        },
        (error: unknown) => {
          if (entryRef.current !== entry || isAbort(error)) return
          entry.sent.delete(columnId)
          updateColumnStates((errors) => {
            errors.set(columnId, errorMessage(error))
          })
        },
      )
    }

    if (!runnable) return

    const key = runKey
    const timer = setTimeout(() => {
      const startedAt = performance.now()
      entry.session.run(latest.activeConditions, latest.activeSort).then(
        (queryResult) => {
          if (entryRef.current !== entry) return
          setResult({
            key,
            rows: queryResult.rows,
            total: queryResult.total,
            error:
              queryResult.missingColumnIds.length > 0
                ? `Columns not read: ${queryResult.missingColumnIds.join(', ')}`
                : null,
          })
          appendDebugEvent(
            `Cell query: ${queryResult.rows.length.toLocaleString()} of ${queryResult.total.toLocaleString()} match in ${Math.round(performance.now() - startedAt).toLocaleString()} ms`,
            { coalesceKey: 'cell-query' },
          )
        },
        (error: unknown) => {
          if (entryRef.current !== entry || isAbort(error)) return
          setResult({
            key,
            rows: new Uint32Array(0),
            total: cells.length,
            error: errorMessage(error),
          })
        },
      )
    }, CELL_QUERY_RUN_DELAY_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [
    active,
    appendDebugEvent,
    cells,
    datasetUrl,
    elementNoun,
    readyKey,
    rowsKey,
    runKey,
    runnable,
  ])

  // The worker goes with the dataset and the window's owner.
  useEffect(
    () => () => {
      entryRef.current?.session.dispose()
      entryRef.current = null
    },
    [],
  )

  // The table reads the values of the rows in view (23-D5); it keeps them
  // itself, so scrolling renders the table alone.
  const currentResult =
    result !== null && result.key.startsWith(`${rowsKey}|`) ? result : null
  const tableColumnsKey = tableColumnIds
    .map((id) => {
      const input = columnInputs.get(id)
      return input?.status === 'ready' ? `${id}=${input.key}` : `${id}=…`
    })
    .join('\u0000')
  const valuesKey = `${currentResult?.key ?? ''}#${tableColumnsKey}`
  const readyTableColumnIds = useMemo(
    () => tableColumnIds.filter((id) => columnInputs.get(id)?.status === 'ready'),
    [columnInputs, tableColumnIds],
  )
  const columnKinds = useMemo(() => {
    const kinds = new Map<string, CellQueryColumn | null>()
    for (const id of tableColumnIds) kinds.set(id, resolveColumn(id))
    return kinds
  }, [resolveColumn, tableColumnIds])
  const rows = currentResult?.rows ?? null

  const readValues = useCallback(
    async (start: number, end: number): Promise<CellQueryRowValues> => {
      const entry = entryRef.current
      if (entry === null || rows === null) return []
      // A copy: a view would send the whole buffer to the worker.
      const pageRows = rows.slice(start, Math.min(rows.length, end))
      const values = await entry.session.values(pageRows, readyTableColumnIds)
      return pageTexts(pageRows.length, values, columnKinds)
    },
    [columnKinds, readyTableColumnIds, rows],
  )
  const cellIdAt = useCallback(
    (index: number) => {
      const row = rows?.[index]
      return row === undefined ? '' : (cells[row]?.id ?? '')
    },
    [cells, rows],
  )
  const cellAt = useCallback(
    (index: number) => {
      const row = rows?.[index]
      return row === undefined ? null : (cells[row] ?? null)
    },
    [cells, rows],
  )

  // Pictures (23-G, 23-H).
  const pictureField =
    pictureChoice === 'default'
      ? pictureImage === null
        ? null
        : defaultCellPictureField(cells[0])
      : pictureChoice
  const outlineReader = useMemo(
    () =>
      datasetUrl === null
        ? null
        : new CellOutlineReader((requests, signal) =>
            loadCellOutlines(datasetUrl, requests, { signal }),
          ),
    [datasetUrl, loadCellOutlines],
  )
  const pictures = useMemo<CellQueryPictures | null>(
    () =>
      pictureField === null || outlineReader === null || datasetUrl === null
        ? null
        : {
            key: datasetUrl,
            field: pictureField,
            spots: elementNoun === 'spots',
            image: pictureImage,
            readOutlines: async (start, end, signal, onOutline) => {
              const requests = Array.from(rows?.slice(start, end) ?? [], (row) => {
                const cell = cells[row]
                return cell === undefined
                  ? null
                  : {
                      id: cell.id,
                      overviewRow: row,
                      bbox: selectedCellBoundaryBbox(cell),
                    }
              }).filter((request) => request !== null)
              const startedAt = performance.now()
              const read = await outlineReader.read(requests, signal, onOutline)
              if (read > 0 && !signal.aborted) {
                appendDebugEvent(
                  `Cell query: ${read.toLocaleString()} ${read === 1 ? 'outline' : 'outlines'} in ${Math.round(performance.now() - startedAt).toLocaleString()} ms`,
                )
              }
            },
          },
    [
      appendDebugEvent,
      cells,
      datasetUrl,
      elementNoun,
      outlineReader,
      pictureField,
      pictureImage,
      rows,
    ],
  )
  const onPictureFieldChange = useCallback((field: number | null) => {
    setPictureChoice(field)
  }, [])

  const onSelectRow = useCallback(
    (index: number) => {
      const cellId = cellIdAt(index)
      if (cellId !== '') onSelectCell(cellId)
    },
    [cellIdAt, onSelectCell],
  )
  const onSort = useCallback((columnId: string) => {
    setSort((current) =>
      current?.columnId === columnId
        ? {
            columnId,
            direction: current.direction === 'ascending' ? 'descending' : 'ascending',
          }
        : { columnId, direction: 'ascending' },
    )
  }, [])
  const onAddColumn = useCallback((columnId: string) => {
    setExtraColumnIds((current) => uniqueStrings([...current, columnId]))
  }, [])
  const onRemoveColumn = useCallback((columnId: string) => {
    setExtraColumnIds((current) => current.filter((id) => id !== columnId))
    setSort((current) => (current?.columnId === columnId ? null : current))
  }, [])

  const conditionColumnIds = new Set(conditions.map((condition) => condition.columnId))
  const tableColumns: readonly CellQueryTableColumn[] = [
    {
      id: CELL_QUERY_ID_COLUMN,
      label: elementNoun === 'spots' ? 'Spot' : 'Cell',
      kind: 'id',
      removable: false,
      sort: activeSort?.columnId === CELL_QUERY_ID_COLUMN ? activeSort.direction : null,
    },
    ...tableColumnIds.map((id): CellQueryTableColumn => {
      const column = columnKinds.get(id) ?? null
      return {
        id,
        label: column?.label ?? id,
        kind: column?.kind ?? 'category',
        unit: column?.unit,
        removable: !conditionColumnIds.has(id),
        sort: activeSort?.columnId === id ? activeSort.direction : null,
      }
    }),
  ]

  // Conditions (23-B).
  const onAddCondition = useCallback(
    (columnId: string) => {
      const column = resolveColumn(columnId)
      if (column === null) return
      const threshold =
        column.source.kind === 'image'
          ? imageChannelList.find(
              (channel) =>
                column.source.kind === 'image' &&
                channel.id === column.source.spec.channelId,
            )?.threshold
          : undefined
      onConditionsChange([
        ...conditions,
        defaultCellQueryCondition(
          column,
          typeof threshold === 'number' ? threshold : undefined,
        ),
      ])
    },
    [conditions, imageChannelList, onConditionsChange, resolveColumn],
  )
  const onConditionChange = useCallback(
    (index: number, condition: CellQueryCondition) => {
      // An image condition's threshold, level or radius makes it another
      // column; a sort on it follows.
      const previous = conditions[index]?.columnId
      if (previous !== undefined && previous !== condition.columnId) {
        setSort((current) =>
          current?.columnId === previous
            ? { ...current, columnId: condition.columnId }
            : current,
        )
      }
      onConditionsChange(
        conditions.map((current, at) => (at === index ? condition : current)),
      )
    },
    [conditions, onConditionsChange],
  )
  const onRemoveCondition = useCallback(
    (index: number) => {
      const next = conditions.filter((_, at) => at !== index)
      const removed = conditions[index]?.columnId
      if (
        removed !== undefined &&
        !next.some((condition) => condition.columnId === removed) &&
        !extraColumnIds.includes(removed)
      ) {
        setSort((current) => (current?.columnId === removed ? null : current))
      }
      onConditionsChange(next)
    },
    [conditions, extraColumnIds, onConditionsChange],
  )
  const clearConditions = useCallback(() => {
    const cleared = conditions
    setSort((current) =>
      current !== null &&
      cleared.some((condition) => condition.columnId === current.columnId) &&
      !extraColumnIds.includes(current.columnId)
        ? null
        : current,
    )
    onConditionsChange([])
    offerUndo?.({
      message: `Cleared ${cleared.length.toLocaleString()} ${cleared.length === 1 ? 'condition' : 'conditions'}`,
      undo: () => {
        onConditionsChange(cleared)
      },
    })
  }, [conditions, extraColumnIds, offerUndo, onConditionsChange])

  // Colour cells by a distance (33-D4): every cell's value, read from the
  // worker, as a metadata track.
  const [colouringColumnId, setColouringColumnId] = useState<string | null>(null)
  // A failed colouring, for the dataset it was of.
  const [colourError, setColourError] = useState<{
    readonly url: string
    readonly message: string
  } | null>(null)
  const colourByColumn = useCallback(
    (columnId: string) => {
      const entry = entryRef.current
      const column = resolveColumn(columnId)
      if (entry === null || column === null) return
      setColouringColumnId(columnId)
      setColourError(null)
      const allRows = new Uint32Array(cells.length)
      for (let row = 0; row < allRows.length; row += 1) allRows[row] = row
      const unit = column.unit === undefined ? '' : `, ${column.unit}`
      entry.session.values(allRows, [columnId]).then(
        (values) => {
          setColouringColumnId(null)
          const columnValues = values[columnId]
          if (entryRef.current !== entry || columnValues?.kind !== 'number') return
          // By row of the cells, with no object per cell (33-D4).
          const track = rowsCellMetadataTrack({
            id: `neighbourhood:${slug(column.label)}`,
            label: `${column.label}${unit}`,
            rows: { cells, values: columnValues.values },
          })
          onSaveTrack(track)
          appendDebugEvent(
            `Cell query: coloured ${track.cellCount.toLocaleString()} ${elementNoun} by ${column.label}`,
          )
        },
        (error: unknown) => {
          setColouringColumnId(null)
          if (entryRef.current !== entry || isAbort(error)) return
          setColourError({
            url: entry.url,
            message: `The cells could not be coloured by ${column.label}: ${errorMessage(error)}`,
          })
        },
      )
    },
    [appendDebugEvent, cells, elementNoun, onSaveTrack, resolveColumn],
  )

  const conditionNeighbourhood = (
    index: number,
    condition: CellQueryCondition,
    column: CellQueryColumn | null,
  ): CellQueryConditionNeighbourhood | null => {
    if (column?.source.kind !== 'neighbourhood') return null
    const { setId, classIds, measure } = column.source
    const setLabel = resolveColumn(setColumnId(setId))?.label ?? setId
    const computed =
      columnRanges.rowsKey === rowsKey && columnRanges.ranges.has(condition.columnId)
    return {
      setLabel,
      classIds,
      onClassesChange: (next) => {
        onConditionChange(index, {
          ...condition,
          columnId: neighbourhoodColumnId(setId, next, measure),
        })
      },
      measure,
      edgesAvailable,
      onMeasureChange: (next) => {
        onConditionChange(index, {
          ...condition,
          columnId: neighbourhoodColumnId(setId, classIds, next),
        })
      },
      onColourCells:
        computed && classIds.length > 0 && colouringColumnId === null
          ? () => {
              colourByColumn(condition.columnId)
            }
          : null,
      colouring: colouringColumnId === condition.columnId,
    }
  }

  const imageMeasurementView = (
    column: CellQueryColumn,
  ): CellQueryMeasurementView | null => {
    if (column.source.kind !== 'image') return null
    const { spec } = column.source
    const key = imageSnapshot.keyFor(column.id)
    return measurementView(
      column,
      imageChannelList.find((channel) => channel.id === spec.channelId)?.name ??
        spec.channelId,
      key,
      key === undefined ? undefined : imageSnapshot.state(key),
      imageNeeds.overLimit.get(column.id),
      measurements,
    )
  }
  const conditionImage = (
    column: CellQueryColumn | null,
  ): CellQueryConditionImage | null => {
    if (column?.source.kind !== 'image') return null
    const { spec } = column.source
    const channel = imageChannelList.find((candidate) => candidate.id === spec.channelId)
    const measurement = imageMeasurementView(column)
    if (channel === undefined || measurement === null) return null
    return {
      spec,
      channelName: channel.name,
      levels: imageLevelOptions(channel, imageSnapshot.levelSizes(channel.id)),
      histogram:
        imageChannels.find((candidate) => candidate.id === channel.id)?.histogram ?? null,
      measurement,
    }
  }

  const conditionViews = conditions.map((condition, index): CellQueryConditionView => {
    const column = resolveColumn(condition.columnId)
    const input = columnInputs.get(condition.columnId)
    const error = columnErrors.get(condition.columnId) ?? null
    return {
      index,
      condition,
      column,
      status:
        column === null || error !== null || input?.status === 'error'
          ? 'error'
          : input?.status === 'ready'
            ? 'ready'
            : 'loading',
      message:
        column === null
          ? isImageColumnWaiting(condition.columnId, imageChannels)
            ? 'Waiting for the image.'
            : parseGeneColumnId(condition.columnId) !== null
              ? geneNameSet === null
                ? 'Waiting for the gene list.'
                : `The matrix has no gene ${parseGeneColumnId(condition.columnId) ?? ''}.`
              : 'The dataset no longer lists this column.'
          : (error ?? (input?.status === 'error' ? input.message : null)),
      classes: input?.status === 'ready' ? input.classes : EMPTY_CLASSES,
      complete: isConditionComplete(condition),
      image: conditionImage(column),
      neighbourhood: conditionNeighbourhood(index, condition, column),
      pending:
        column?.source.kind === 'gene' && input?.status === 'waiting'
          ? `Waiting for Read: reading ${column.label} is large.`
          : null,
    }
  })
  const tableMeasurements = tableColumnIds.flatMap((id) => {
    if (conditionColumnIds.has(id)) return []
    const column = columnKinds.get(id)
    const view =
      column === undefined || column === null ? null : imageMeasurementView(column)
    return view === null || view.status === 'ready' ? [] : [view]
  })

  // Save as class and export (23-D7, 23-D8), for the query as it stands: an
  // edit's rows stay listed until its own result arrives.
  const resultIsCurrent = currentResult !== null && currentResult.key === runKey
  // The matches ring on the map while the window is open, with a condition
  // that leaves some cells out (a11y-ui review ISS-144).
  const [showOnMap, setShowOnMap] = useState(true)
  const mapRows =
    open &&
    showOnMap &&
    resultIsCurrent &&
    currentResult.error === null &&
    activeConditions.length > 0 &&
    currentResult.rows.length < cells.length
      ? currentResult.rows
      : null
  const saveNamePlaceholder = defaultQueryClassName(annotations)
  const handleSaveClass = useCallback(() => {
    if (rows === null || rows.length === 0) return
    const ids = Array.from(rows, (row) => cells[row]?.id ?? '').filter((id) => id !== '')
    const name = saveName.trim() === '' ? saveNamePlaceholder : saveName.trim()
    onSaveClass(name, ids)
    setSaveName('')
    setSaved({ conditions, text: savedClassCopy(name, ids.length, elementNoun) })
    appendDebugEvent(`Cell query: saved ${ids.length.toLocaleString()} cells as ${name}`)
  }, [
    appendDebugEvent,
    cells,
    conditions,
    elementNoun,
    onSaveClass,
    rows,
    saveName,
    saveNamePlaceholder,
  ])

  const exportColumns = tableColumns.filter(
    (column) => column.kind === 'id' || readyTableColumnIds.includes(column.id),
  )
  // A current, successful result, once no table column is still being read
  // so the file leaves none out.
  const canExport =
    resultIsCurrent &&
    currentResult.error === null &&
    currentResult.rows.length > 0 &&
    !exporting &&
    tableColumnIds.every((id) => columnInputs.get(id)?.status !== 'loading')
  const handleExportCsv = useCallback(() => {
    const entry = entryRef.current
    if (!canExport || entry === null || rows === null || datasetUrl === null) return

    setExporting(true)
    setExportError(null)
    void exportCsv(entry.session, rows, cells, exportColumns, columnKinds).then(
      (csv) => {
        downloadTextFile(plotFileName(datasetUrl, 'cell-query', null, 'csv'), csv)
        setExporting(false)
        appendDebugEvent(`Cell query: exported ${rows.length.toLocaleString()} rows`)
      },
      (error: unknown) => {
        setExporting(false)
        // Closed by a dataset switch or the window: nothing to report.
        if (isAbort(error)) return
        setExportError({
          url: datasetUrl,
          message: `The CSV could not be written: ${errorMessage(error)}`,
        })
      },
    )
  }, [appendDebugEvent, canExport, cells, columnKinds, datasetUrl, exportColumns, rows])

  const matching = runnable && !resultIsCurrent
  const waitingColumns = usedColumnIds.some(
    (id) => columnInputs.get(id)?.status === 'waiting',
  )
  // Genes whose read waits for Read (35-D3): one Read allows them all, and
  // later reads of that size.
  const geneLoads =
    columnLoads.genes.url === datasetUrl ? columnLoads.genes.genes : new Map()
  const neededGenes = columnNeeds.genes ?? []
  const askedGenes = neededGenes.flatMap((gene) => {
    const load = geneLoads.get(gene)
    return load?.status === 'ask'
      ? [{ gene, bytes: load.bytes, detail: load.detail }]
      : []
  })
  const askedBytes = Math.max(0, ...askedGenes.map((asked) => asked.bytes))
  const askedDetail = askedGenes.find((asked) => asked.detail !== null)?.detail ?? null
  const askedPhrase = plotGenesPhrase(askedGenes.map((asked) => asked.gene))
  const geneRead: CellQueryGeneRead | null =
    active && askedGenes.length > 0
      ? {
          message: `Reading ${askedPhrase} reads about ${formatReadSize(askedBytes)} of the matrix, uncompressed.${askedDetail === null ? '' : ` ${askedDetail}`} Read to go ahead.`,
          title: `Read ${askedPhrase}: about ${formatReadSize(askedBytes)} of the matrix, uncompressed`,
          onRead: () => {
            columnReader.approveGeneRead()
            appendDebugEvent('Cell query: read allowed')
          },
        }
      : null
  const waitingForRead = usedColumnIds.some(
    (id) => parseGeneColumnId(id) !== null && columnInputs.get(id)?.status === 'waiting',
  )
  // The count waits for a measurement (plan 26-D3) rather than showing the
  // last one.
  const measuringColumns = usedColumnIds.some(
    (id) => isImageColumnId(id) && columnInputs.get(id)?.status === 'loading',
  )
  // Columns added to the table, which no condition reports on.
  const addedColumnIds = tableColumnIds.filter((id) => !conditionColumnIds.has(id))
  const loadingColumns =
    conditionViews.some(
      (view) =>
        view.status === 'loading' &&
        columnInputs.get(view.condition.columnId)?.status !== 'waiting',
    ) || addedColumnIds.some((id) => columnInputs.get(id)?.status === 'loading')
  const addedColumnErrors = addedColumnIds.flatMap((id) => {
    const input = columnInputs.get(id)
    return input?.status === 'error'
      ? [
          `The ${resolveColumn(id)?.label ?? id} column could not be read, so it is blank and the CSV leaves it out: ${input.message}`,
        ]
      : []
  })
  const matchCount = currentResult === null ? null : currentResult.rows.length
  const totalCount = cells.length
  // Imported sets' cells not on the map; a dataset's own columns also list
  // cells the map leaves out, such as Visium spots off the tissue.
  const notes = [
    ...[...unmatched].flatMap(([columnId, count]) =>
      count > 0 && tableColumnIds.includes(columnId) && isImportedSetColumn(columnId)
        ? [
            `${count.toLocaleString()} cell IDs in ${resolveColumn(columnId)?.label ?? columnId} are not on the map.`,
          ]
        : [],
    ),
    ...(conditions.some((condition) => !isConditionComplete(condition))
      ? ['Conditions with no class chosen are left out until one is.']
      : []),
    ...savedSelections.flatMap((saved) =>
      saved.cells.status === 'ready' &&
      saved.cells.hitCellLimit &&
      tableColumnIds.includes(setColumnId(SELECTIONS_SET_ID))
        ? [`${saved.name} stopped at its cell limit.`]
        : [],
    ),
    ...imageOutsideNotes(
      tableColumnIds,
      columnKinds,
      imageSnapshot,
      imageChannelList,
      elementNoun,
    ),
  ]
  const errors = [
    ...(currentResult?.error === null || currentResult === null
      ? []
      : [currentResult.error]),
    ...addedColumnErrors,
    ...(exportError === null || exportError.url !== datasetUrl
      ? []
      : [exportError.message]),
    ...(colourError === null || colourError.url !== datasetUrl
      ? []
      : [colourError.message]),
  ]

  return {
    status: !active
      ? datasetReady
        ? 'Open a dataset with cells'
        : 'No dataset'
      : blocked
        ? 'A condition could not be read'
        : waitingForRead
          ? 'Waiting for Read'
          : waitingColumns
            ? 'Waiting to measure'
            : measuringColumns
              ? 'Measuring'
              : matching || matchCount === null
                ? // The status line adds "…" while loading.
                  'Matching'
                : activeConditions.length === 0
                  ? `${totalCount.toLocaleString()} ${elementNoun}, no conditions`
                  : saved !== null && saved.conditions === conditions
                    ? `${cellQueryCountCopy(matchCount, totalCount, elementNoun)}. ${saved.text}`
                    : cellQueryCountCopy(matchCount, totalCount, elementNoun),
    loading: matching || loadingColumns || exporting,
    elementNoun,
    mapRows,
    showOnMap,
    onShowOnMapChange: setShowOnMap,
    columnOptions,
    conditions: conditionViews,
    onAddCondition,
    onConditionChange,
    onRemoveCondition,
    onClearConditions: conditions.length === 0 ? null : clearConditions,
    matchCount,
    totalCount,
    matching,
    notes,
    errors,
    table: {
      columns: tableColumns,
      rowCount: rows?.length ?? 0,
      cellIdAt,
      readValues,
      valuesKey,
      selectedCellId,
      onSelectRow,
      onSort,
      // A distance needs its classes chosen, in a condition.
      addColumnOptions: columnOptions.filter(
        (column) =>
          !tableColumnIds.includes(column.id) && column.source.kind !== 'neighbourhood',
      ),
      onAddColumn,
      onRemoveColumn,
      resultKey: currentResult?.key ?? '',
      cellAt,
      pictures,
      pictureField,
      onPictureFieldChange,
    },
    saveName,
    saveNamePlaceholder,
    onSaveNameChange: setSaveName,
    canSave: resultIsCurrent && (rows?.length ?? 0) > 0,
    onSaveClass: handleSaveClass,
    exporting,
    canExport,
    onExportCsv: handleExportCsv,
    imageNote: active ? imageGroupNote(imageChannels) : null,
    geneNote:
      active && genes.length === 0 && geneNames !== null && geneNames.length > 0
        ? 'Choose genes in Cells › Genes to filter on them'
        : null,
    tableMeasurements:
      tableMeasurements.length === 0 ? NO_MEASUREMENTS : tableMeasurements,
    imageProgress: measurements,
    geneRead,
  }
}

function sessionEntry(
  entryRef: { current: SessionEntry | null },
  url: string,
  cells: readonly OverviewCellDatum[],
  rowsKey: string,
  createSession: () => CellQuerySession,
): SessionEntry {
  const current = entryRef.current
  if (current !== null && current.url === url && current.cells === cells) return current

  current?.session.dispose()
  const session = createSession()
  session.setRows(cells.map((cell) => cell.id))
  const entry: SessionEntry = {
    url,
    cells,
    rowsKey,
    session,
    sent: new Map(),
    positionsSent: false,
    matrixRowsSent: null,
  }
  entryRef.current = entry
  return entry
}

// The cells' centres as drawn, by row.
// Each cell's centre, and a disc of its area for distances between edges
// (33-D13).
function cellPositions(cells: readonly OverviewCellDatum[]): CellPositions {
  const xs = new Float64Array(cells.length)
  const ys = new Float64Array(cells.length)
  const radii = new Float64Array(cells.length)
  let withArea = 0
  cells.forEach((cell, row) => {
    xs[row] = cell.position[0]
    ys[row] = cell.position[1]
    const radius = cellRadius(cell.cellArea)
    radii[row] = radius
    if (Number.isFinite(radius)) withArea += 1
  })
  return withArea === 0 ? { xs, ys } : { xs, ys, radii }
}

// Each class's name by its ID, for the sets a distance can be to: loaded,
// read for the query, and the saved selections.
function setClassLabels(
  annotations: readonly Annotation<string>[],
  datasetSets: ReadonlyMap<
    string,
    { readonly status: string; readonly value?: readonly Annotation<string>[] }
  >,
  selections: readonly SavedSelection[],
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>()
  const add = (list: readonly Annotation<string>[]) => {
    for (const annotation of list) {
      labels.set(annotation.id, annotationSetGrouping(annotation).rowLabel)
    }
  }
  add(annotations)
  for (const load of datasetSets.values()) {
    if (load.status === 'ready' && load.value !== undefined) add(load.value)
  }
  for (const selection of selections)
    labels.set(`selection:${selection.id}`, selection.name)
  return labels
}

// A condition's dataset set that Clusters has since loaded keeps reading it
// alone, so the condition and the link stay as they were. So does a
// condition on the set Clusters showed once Clusters shows another: the
// loaded set's ID is `analysis:` and its name (annotationSetGrouping).
function unlistedDatasetSetColumn(
  columnId: string,
  groups: readonly { readonly id: string; readonly label: string }[],
): CellQueryColumn | null {
  const prefix = setColumnId(datasetSetOptionId(''))
  const datasetSet = columnId.startsWith(prefix)
  if (!datasetSet && !columnId.startsWith(setColumnId('analysis:'))) return null
  const setId = columnId.slice(datasetSet ? prefix.length : setColumnId('').length)
  const group = groups.find(
    (candidate) =>
      candidate.id === setId ||
      (!datasetSet && `analysis:${slug(candidate.label)}` === setId),
  )
  return group === undefined
    ? null
    : {
        id: columnId,
        label: group.label,
        kind: 'category',
        group: 'Classes',
        source: { kind: 'set', setKind: 'dataset', setId: datasetSetOptionId(group.id) },
      }
}

function pageTexts(
  count: number,
  values: CellQueryValues,
  columns: ReadonlyMap<string, CellQueryColumn | null>,
): CellQueryRowValues {
  return Array.from({ length: count }, (_, index) => {
    const texts: Record<string, string> = {}
    for (const [columnId, column] of Object.entries(values)) {
      texts[columnId] =
        column.kind === 'number'
          ? formatCellQueryNumber(column.values[index] ?? Number.NaN)
          : (column.labels[index] ?? '')
    }
    // Columns not read yet, or not held, show as empty.
    for (const columnId of columns.keys()) texts[columnId] ??= ''
    return texts
  })
}

async function exportCsv(
  session: CellQuerySession,
  rows: Uint32Array,
  cells: readonly OverviewCellDatum[],
  columns: readonly CellQueryTableColumn[],
  kinds: ReadonlyMap<string, CellQueryColumn | null>,
): Promise<string> {
  const valueColumns = columns.filter((column) => column.kind !== 'id')
  const header = [
    'cell_id',
    ...valueColumns.map((column) => {
      const unit = kinds.get(column.id)?.unit
      return unit === undefined ? column.label : `${column.label} (${unit})`
    }),
  ]
  const lines: string[][] = [header]

  for (let start = 0; start < rows.length; start += EXPORT_CHUNK) {
    const chunk = rows.slice(start, Math.min(rows.length, start + EXPORT_CHUNK))
    const values = await session.values(
      chunk,
      valueColumns.map((column) => column.id),
    )
    chunk.forEach((row, index) => {
      lines.push([
        cells[row]?.id ?? '',
        ...valueColumns.map((column) => {
          const columnValues = values[column.id]
          if (columnValues === undefined) return ''
          if (columnValues.kind === 'category') return columnValues.labels[index] ?? ''
          const value = columnValues.values[index] ?? Number.NaN
          return Number.isFinite(value) ? String(value) : ''
        }),
      ])
    })
  }

  return formatCsv(lines)
}

// The measurement an image column reads, if any.
function imageMeasurementState(
  snapshot: CellImageMeasurementsSnapshot,
  columnId: string,
) {
  const key = snapshot.keyFor(columnId)
  return key === undefined ? undefined : snapshot.state(key)
}

// An image column from a link before the image has loaded.
function isImageColumnWaiting(
  columnId: string,
  imageChannels: readonly CellQueryImageChannel[],
): boolean {
  return parseImageColumnId(columnId) !== null && imageChannels.length === 0
}

// Cells outside the image get no value (26-D3); one note per channel.
function imageOutsideNotes(
  columnIds: readonly string[],
  columns: ReadonlyMap<string, CellQueryColumn | null>,
  snapshot: CellImageMeasurementsSnapshot,
  channels: readonly CellQueryImageChannelOption[],
  noun: string,
): readonly string[] {
  const notes = new Map<string, string>()
  for (const id of columnIds) {
    const source = columns.get(id)?.source
    if (source?.kind !== 'image' || notes.has(source.spec.channelId)) continue
    const state = imageMeasurementState(snapshot, id)
    if (state?.status !== 'ready' || state.result.cellsWithoutValue === 0) continue
    const name =
      channels.find((channel) => channel.id === source.spec.channelId)?.name ??
      source.spec.channelId
    notes.set(
      source.spec.channelId,
      `${state.result.cellsWithoutValue.toLocaleString()} ${noun} have no ${name} value: they are outside the image, or cover no pixel at this resolution.`,
    )
  }
  return [...notes.values()]
}

function isImportedSetColumn(columnId: string): boolean {
  return columnId.startsWith(setColumnId('custom:'))
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)]
}

// JSON drops Infinity; the run key keeps it.
function numbersInJson(_key: string, value: unknown): unknown {
  return typeof value === 'number' && !Number.isFinite(value) ? String(value) : value
}

function isAbort(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
