import type { GeneExpressionScoreMode } from '../../rendering/deckLayerTypes'
import { colorsForAnnotations } from '../annotations/annotationModel'
import { waitForSharedLoad, type SharedLoad } from '../../utils/sharedLoad'
import {
  openPreviewSource,
  previewValues,
  PreviewMatrixUnavailableError,
  PreviewScoresUnavailableError,
  PreviewUnavailableError,
  type CollectionPreviewLoaders,
  type PreviewCells,
  type PreviewCellValue,
  type PreviewClasses,
  type PreviewMetadataTrack,
  type PreviewScores,
  type PreviewSource,
  type PreviewValues,
} from './collectionPreviewData'
import {
  OWN_IMAGE_CHANNELS,
  previewChannelStyles,
  previewChannelsToRead,
  type OpenedPreviewImage,
  type PreviewChannelStyle,
  type PreviewImageChannelsRequest,
  type PreviewPicture,
} from './collectionPreviewImage'
import { previewRasterBytes } from './previewImageRaster'

// The previews of a collection's datasets. Each dataset's cell positions are
// read once; the scores for the selected genes, the classes of the selected
// annotation set, or the values of the selected metadata track, are read
// again when the selection changes. A panel beside the main view can colour
// its cells by an annotation set of its own, read for its dataset alone. The
// datasets shown side by side are read first, then those in view in the bar,
// then, while the bar shows previews, the rest, a few at a time; none start
// while the main view loads a dataset. A dataset that is an image has no
// cells: its picture is read instead, where the store is given a reader, a
// channel at a time as the main view's channels show them.

export interface PreviewEntry {
  readonly cells: PreviewCells | null
  // For the current genes; null without genes, or until read.
  readonly scores: PreviewScores | null
  // For the current annotation set; null without one, or until read.
  readonly classes: PreviewClasses | null
  // For the current metadata track; null without one, or until read.
  readonly values: PreviewValues | null
  readonly loading: boolean
  // Why there are no cells, such as an image without cells.
  readonly unavailable: string | null
  // For a dataset that is an image, its picture, drawn in place of cells;
  // null for any other dataset, or for a store without a picture reader.
  readonly image: PreviewImageState | null
  // Why the cells are drawn without the colours the request asks for, such as
  // genes whose read is too large.
  readonly note: string | null
  readonly error: string | null
}

export type PreviewImageState =
  // Waiting to be opened, or being opened (PreviewEntry.loading).
  | { readonly status: 'pending' }
  // Its channels read so far, and how each shown one is drawn. A shown
  // channel not read yet is read while the entry is loading.
  | {
      readonly status: 'ready'
      readonly picture: PreviewPicture
      readonly styles: readonly PreviewChannelStyle[]
    }
  // No picture, and why: an image with no small level, or with no image. A
  // picture that failed to be read is the entry's error.
  | { readonly status: 'unavailable'; readonly reason: string }

// Opens a dataset's image for its picture (openPreviewImage); null for no
// image.
export type PreviewImageReader = (
  url: string,
  signal: AbortSignal,
) => Promise<OpenedPreviewImage | null>

// The bytes the pictures' channels may hold. Past it, the channels of the
// pictures longest out of view are dropped, and read again when they come
// back into view.
export const PREVIEW_PICTURE_BUDGET_BYTES = 128 * 1024 * 1024

// Cells are coloured by an annotation set when one is given, else by a
// metadata track, otherwise by the genes; with none, the previews show the
// cells only.
export interface PreviewRequest {
  readonly genes: readonly string[]
  // The AnnData matrix the genes are read from, by path; /X without one. A
  // dataset without it shows a note, not the colours of its /X.
  readonly matrix?: string | undefined
  readonly scoreMode: GeneExpressionScoreMode
  readonly annotationGroupId: string | null
  readonly metadataTrackId?: string | null
}

// The values of a track of the open dataset, which the main view has read or
// imported: used for that dataset in place of a read, so an imported track
// colours it too. Null values while the main view reads them.
export interface OpenTrackValues {
  readonly url: string
  readonly trackId: string
  readonly values: readonly PreviewCellValue[] | null
}

// An annotation set a panel colours its dataset's cells by, in place of the
// request's (plan 30-D10).
export interface PanelClassesRequest {
  readonly url: string
  readonly groupId: string
}

export const PREVIEW_CONCURRENCY = 4
// Reads of previews out of view leave the other slots to those that come
// into view, and to the main view's reads.
export const PREVIEW_BACKGROUND_CONCURRENCY = 2

const EMPTY_ENTRY: PreviewEntry = {
  cells: null,
  scores: null,
  classes: null,
  values: null,
  loading: false,
  unavailable: null,
  image: null,
  note: null,
  error: null,
}

const PENDING_IMAGE = { status: 'pending' } as const
const NO_IMAGE = { status: 'unavailable', reason: 'No image to preview' } as const

// What the store knows of a dataset's picture.
type PictureRecord =
  | typeof PENDING_IMAGE
  | { readonly status: 'picture'; readonly picture: PreviewPicture }
  | { readonly status: 'unavailable'; readonly reason: string }

// What aborts a dataset's read. `all` ends everything: hiding the preview or
// stopping the store. `request` ends what the request chose (scores, classes,
// values), as a new request does; the opening and the cell positions go on.
interface PreviewRun {
  readonly all: AbortController
  readonly request: AbortController
}

export class CollectionPreviewStore {
  private readonly urls: readonly string[]
  private readonly loaders: CollectionPreviewLoaders
  private readonly concurrency: number
  private readonly backgroundConcurrency: number
  // The datasets are open in the main view: see openPreviewSource.
  private readonly open: boolean
  private readonly readImage: PreviewImageReader | null
  private readonly pictureBudgetBytes: number
  private readonly sources = new Map<string, SharedLoad<PreviewSource>>()
  private readonly cells = new Map<string, PreviewCells>()
  private readonly unavailable = new Map<string, string>()
  // The pictures of the datasets that are images, how the main view's
  // channels show them, and when each was last in view or read, for the
  // budget.
  private readonly images = new Map<string, PictureRecord>()
  private imageChannels: PreviewImageChannelsRequest = OWN_IMAGE_CHANNELS
  private readonly imageStates = new Map<
    string,
    {
      readonly picture: PreviewPicture
      readonly request: PreviewImageChannelsRequest
      readonly open: boolean
      readonly state: PreviewImageState
    }
  >()
  private readonly imageUse = new Map<string, number>()
  private imageUseCount = 0
  private readonly notes = new Map<string, string>()
  private readonly errors = new Map<string, string>()
  private readonly running = new Map<string, PreviewRun>()
  private readonly visible = new Set<string>()
  // Shown side by side with the main view, so read whether in the bar or not.
  private linked: readonly string[] = []
  // Previews out of view are read too, after those in view.
  private readAll = false
  private readonly listeners = new Set<() => void>()
  // Scores for the genes and score mode in scoresKey, and classes of the set
  // classesGroupId: kept while a request asks for neither.
  private scores = new Map<string, PreviewScores>()
  private scoresKey: string | null = null
  private classesGroupId: string | null = null
  // The classes read of each set kept: the request's, and the panels' own.
  private classSets = new Map<string, Map<string, PreviewClasses>>()
  // The sets panels colour their cells by, and why one could not be read,
  // by set and dataset (panelSetKey).
  private panelSets: readonly PanelClassesRequest[] = []
  private readonly panelSetErrors = new Map<string, string>()
  // Values of the track valuesTrackId, kept the same way.
  private values = new Map<string, PreviewValues>()
  private valuesTrackId: string | null = null
  private openTrack: OpenTrackValues | null = null
  // The dataset the main view has open, read as `open` datasets are.
  private openUrl: string | null = null
  private request: PreviewRequest = {
    genes: [],
    scoreMode: 'sum',
    annotationGroupId: null,
    metadataTrackId: null,
  }
  private paused = false
  // Until start(), and after stop(): nothing is read.
  private stopped = true
  private entries = new Map<string, PreviewEntry>()
  private readonly classColorsRead = new Map<
    string | null,
    {
      readonly version: number
      readonly mainColors: Readonly<Record<string, string>>
      readonly colors: Readonly<Record<string, string>>
    }
  >()
  private valueRangeRead: {
    readonly version: number
    readonly track: PreviewMetadataTrack
    readonly range: PreviewMetadataTrack
  } | null = null
  version = 0

  constructor(
    urls: readonly string[],
    loaders: CollectionPreviewLoaders,
    options: {
      readonly concurrency?: number
      readonly backgroundConcurrency?: number
      readonly open?: boolean
      // Reads the picture of a dataset that is an image; without one, such a
      // dataset has no preview.
      readonly readImage?: PreviewImageReader
      readonly pictureBudgetBytes?: number
    } = {},
  ) {
    this.urls = urls
    this.loaders = loaders
    this.concurrency = options.concurrency ?? PREVIEW_CONCURRENCY
    this.backgroundConcurrency =
      options.backgroundConcurrency ?? PREVIEW_BACKGROUND_CONCURRENCY
    this.open = options.open ?? false
    this.readImage = options.readImage ?? null
    this.pictureBudgetBytes = options.pictureBudgetBytes ?? PREVIEW_PICTURE_BUDGET_BYTES
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getVersion = (): number => this.version

  // The colour of each class of the set in every preview: the main view's,
  // else the colour its dataset stores, else the palette's next unused
  // colour, given in the order the previews' classes were read. A class then
  // has one colour in every section, and two classes never share one.
  classColors(
    mainColors: Readonly<Record<string, string>>,
  ): Readonly<Record<string, string>> {
    return this.setClassColors(this.classesGroupId, mainColors)
  }

  // The same for a set panels colour their cells by: the colour its dataset
  // stores, else the palette's, one per class in every panel showing the set.
  setClassColors(
    groupId: string | null,
    mainColors: Readonly<Record<string, string>>,
  ): Readonly<Record<string, string>> {
    const read = this.classColorsRead.get(groupId)
    if (read?.version === this.version && read.mainColors === mainColors)
      return read.colors

    const colors = colorsForAnnotations(
      [
        ...(groupId === null ? [] : (this.classSets.get(groupId)?.values() ?? [])),
      ].flatMap(({ classes }) => classes),
      mainColors,
    )
    this.classColorsRead.set(groupId, { version: this.version, mainColors, colors })
    return colors
  }

  // A dataset's classes of a set a panel colours its cells by: null until
  // read.
  panelClasses(url: string, groupId: string): PreviewClasses | null {
    return this.classSets.get(groupId)?.get(url) ?? null
  }

  // Why a dataset's classes of a panel's set could not be read; null
  // otherwise.
  panelClassesError(url: string, groupId: string): string | null {
    return this.panelSetErrors.get(panelSetKey(groupId, url)) ?? null
  }

  // The track with the range its colours run over in every preview: the
  // main view's range of it, widened to every value the previews have read.
  // Sections of a block can each hold a narrow part of the range, or one
  // value (a depth), so the open one's range alone would colour the others
  // at its ends. With the open dataset alone, this is the main view's range.
  valueRange(track: PreviewMetadataTrack): PreviewMetadataTrack {
    const read = this.valueRangeRead
    if (read?.version === this.version && read.track === track) return read.range

    let { min, max } = track
    for (const { values } of this.entries.values()) {
      if (values === null || values.count === 0) continue
      min = Math.min(min, values.min)
      max = Math.max(max, values.max)
    }

    const range = min === track.min && max === track.max ? track : { ...track, min, max }
    this.valueRangeRead = { version: this.version, track, range }
    return range
  }

  entry(url: string): PreviewEntry {
    return this.entries.get(url) ?? EMPTY_ENTRY
  }

  setRequest(request: PreviewRequest): void {
    if (requestKey(request) === requestKey(this.request)) return

    this.request = { ...request, genes: [...request.genes] }
    // What was read for a set or for genes stays while a request asks for
    // neither, as one does while a dataset switch loads the next dataset's
    // set, so asking for the same again reads nothing.
    if (
      request.annotationGroupId !== null &&
      request.annotationGroupId !== this.classesGroupId
    ) {
      this.classesGroupId = request.annotationGroupId
      this.keepClassSets()
    }
    const trackId = valuesTrackIdOf(request)
    if (trackId !== null && trackId !== this.valuesTrackId) {
      this.values = new Map()
      this.valuesTrackId = trackId
    }
    const scoresKey = scoresKeyOf(request)
    if (scoresKey !== null && scoresKey !== this.scoresKey) {
      this.scores = new Map()
      this.scoresKey = scoresKey
    }
    this.errors.clear()
    this.notes.clear()

    // Reads for the old selection stop; each dataset's next read starts when its
    // current one ends, so a positions read is never repeated.
    for (const { request } of this.running.values()) request.abort()

    this.changed()
    this.pump()
  }

  // The annotation sets panels colour their datasets' cells by, apart from
  // the request's. Each is read for its panel's dataset, before what the
  // request asks for; one no longer asked for is dropped.
  setPanelSets(sets: readonly PanelClassesRequest[]): void {
    const next = sets.filter(({ url }) => this.urls.includes(url))
    const key = (list: readonly PanelClassesRequest[]) =>
      list.map(({ url, groupId }) => panelSetKey(groupId, url)).join('\n')
    if (key(next) === key(this.panelSets)) return

    this.panelSets = next
    // A set asked for again is read again, even where it failed before.
    const wanted = new Set(next.map(({ url, groupId }) => panelSetKey(groupId, url)))
    for (const errorKey of [...this.panelSetErrors.keys()]) {
      if (!wanted.has(errorKey)) this.panelSetErrors.delete(errorKey)
    }
    this.keepClassSets()
    this.changed()
    this.pump()
  }

  setOpenTrack(openTrack: OpenTrackValues | null): void {
    if (
      openTrack?.url === this.openTrack?.url &&
      openTrack?.trackId === this.openTrack?.trackId &&
      openTrack?.values === this.openTrack?.values
    ) {
      return
    }

    this.openTrack = openTrack
    this.changed()
    // A dataset no longer given its values reads them.
    this.pump()
  }

  // The dataset the main view opens. Its genes are read whatever their size
  // (PreviewSource.scores), so a note that they were too large to read, or a
  // read that may end in one, is dropped and the read made again.
  setOpenDataset(url: string | null): void {
    if (url === this.openUrl) return

    this.openUrl = url
    // The open dataset's picture takes the main view's windows.
    if (this.images.size > 0) this.changed()
    if (url === null) return

    this.running.get(url)?.request.abort()
    if (this.notes.delete(url)) this.changed()
    this.pump()
  }

  // The main view's image channels, which the pictures show (plan:
  // collection-bar image previews). Channels newly shown are read for the
  // pictures in view.
  setImageChannels(request: PreviewImageChannelsRequest): void {
    if (sameImageChannels(request, this.imageChannels)) return

    this.imageChannels = request
    this.changed()
    this.pump()
  }

  setVisible(url: string, visible: boolean): void {
    if (visible === this.visible.has(url)) return

    if (visible) {
      this.visible.add(url)
      if (this.images.has(url)) this.useImage(url)
      // A read that failed (a 503, a dropped connection) is tried again when
      // its preview comes back into view; one that cannot be previewed is not.
      if (this.errors.delete(url)) this.changed()
      this.pump()
    } else {
      this.visible.delete(url)
      // A read nobody waits for stops; it starts again if the preview comes
      // back into view. A preview still shown beside the main view, or read
      // with the rest, goes on.
      if (!this.shown(url) && !this.readAll) this.running.get(url)?.all.abort()
    }
  }

  setLinked(urls: readonly string[]): void {
    const next = urls.filter((url) => this.urls.includes(url))
    if (
      next.length === this.linked.length &&
      next.every((url, i) => url === this.linked[i])
    ) {
      return
    }

    this.linked = next
    this.pump()
  }

  setReadAll(readAll: boolean): void {
    if (readAll === this.readAll) return

    this.readAll = readAll
    this.pump()
  }

  setPaused(paused: boolean): void {
    if (paused === this.paused) return

    this.paused = paused
    this.pump()
  }

  start(): void {
    if (!this.stopped) return

    this.stopped = false
    this.pump()
  }

  // Stops every read. What was read is kept for a later start().
  stop(): void {
    this.stopped = true

    for (const { all } of this.running.values()) all.abort()

    this.running.clear()
    this.changed()
  }

  // Keeps the classes of the request's set and the panels' sets, and drops
  // the rest.
  private keepClassSets(): void {
    const kept = new Set(this.panelSets.map(({ groupId }) => groupId))
    if (this.classesGroupId !== null) kept.add(this.classesGroupId)

    for (const groupId of [...this.classSets.keys()]) {
      if (!kept.has(groupId)) this.classSets.delete(groupId)
    }
    for (const groupId of kept) {
      if (!this.classSets.has(groupId)) this.classSets.set(groupId, new Map())
    }
  }

  private hasClasses(groupId: string, url: string): boolean {
    return this.classSets.get(groupId)?.has(url) === true
  }

  // The panels' sets still to read for a dataset.
  private panelSetsToRead(url: string): readonly string[] {
    return this.panelSets
      .filter(
        (set) =>
          set.url === url &&
          !this.hasClasses(set.groupId, url) &&
          !this.panelSetErrors.has(panelSetKey(set.groupId, url)),
      )
      .map(({ groupId }) => groupId)
  }

  private needsWork(url: string): boolean {
    if (this.errors.has(url)) return false
    if (this.unavailable.has(url)) return this.pictureNeedsWork(url)
    if (!this.cells.has(url)) return true
    if (this.panelSetsToRead(url).length > 0) return true
    if (this.request.annotationGroupId !== null) {
      return !this.hasClasses(this.request.annotationGroupId, url)
    }
    if (valuesTrackIdOf(this.request) !== null) {
      return !this.values.has(url) && this.givenValues(url) === undefined
    }
    return this.request.genes.length > 0 && !this.scores.has(url) && !this.notes.has(url)
  }

  // A picture is opened once; a picture in view also reads the channels the
  // main view's channels show that it has not read, or has dropped.
  private pictureNeedsWork(url: string): boolean {
    if (this.readImage === null) return false

    const record = this.images.get(url)
    if (record === PENDING_IMAGE) return true
    if (record?.status !== 'picture' || !this.shown(url)) return false

    return this.channelsToRead(url, record.picture).length > 0
  }

  private channelsToRead(url: string, picture: PreviewPicture): readonly string[] {
    return previewChannelsToRead(
      picture,
      previewChannelStyles(picture, this.imageChannels, url === this.openUrl),
    )
  }

  private pictureOf(url: string): PreviewPicture | null {
    const record = this.images.get(url)
    return record?.status === 'picture' ? record.picture : null
  }

  // Opens the image, then reads each channel it shows that it lacks, one at a
  // time. Each channel read is shown at once.
  private async readPicture(
    url: string,
    reader: PreviewImageReader,
    signal: AbortSignal,
  ): Promise<void> {
    const opened = await reader(url, signal)
    if (signal.aborted) return

    if (opened === null) {
      this.images.set(url, NO_IMAGE)
      return
    }

    if (this.pictureOf(url) === null) {
      this.setPicture(url, { info: opened.info, rasters: new Map(), windows: new Map() })
    }

    // The channels missing now: the store reads again, after this read, a
    // picture in view whose channels change meanwhile. A picture out of view
    // whose channels are dropped meanwhile is not read again, so two reads
    // out of view never drop each other's channels in turn.
    const picture = this.pictureOf(url)
    for (const id of picture === null ? [] : this.channelsToRead(url, picture)) {
      const read = await opened.readChannel(id, signal)
      if (signal.aborted) return

      const latest = this.pictureOf(url)
      if (latest === null) return
      this.setPicture(url, {
        ...latest,
        rasters: new Map(latest.rasters).set(id, read.raster),
        windows:
          read.window === undefined
            ? latest.windows
            : new Map(latest.windows).set(id, read.window),
      })
    }
  }

  private setPicture(url: string, picture: PreviewPicture): void {
    this.images.set(url, { status: 'picture', picture })
    this.useImage(url)
    this.dropPictureChannels(url)
    this.changed()
  }

  private useImage(url: string): void {
    this.imageUseCount += 1
    this.imageUse.set(url, this.imageUseCount)
  }

  // Past the budget, the channels of the pictures out of view are dropped,
  // those longest out of view first; never those of `kept` or a picture in
  // view.
  private dropPictureChannels(kept: string): void {
    const bytes = new Map<string, number>()
    let total = 0
    for (const [url, record] of this.images) {
      if (record.status !== 'picture') continue
      let held = 0
      for (const raster of record.picture.rasters.values()) {
        held += previewRasterBytes(raster)
      }
      bytes.set(url, held)
      total += held
    }
    if (total <= this.pictureBudgetBytes) return

    const droppable = [...bytes.keys()]
      .filter((url) => url !== kept && !this.shown(url) && (bytes.get(url) ?? 0) > 0)
      .sort((a, b) => (this.imageUse.get(a) ?? 0) - (this.imageUse.get(b) ?? 0))

    for (const url of droppable) {
      if (total <= this.pictureBudgetBytes) return
      const picture = this.pictureOf(url)
      if (picture === null) continue
      this.images.set(url, {
        status: 'picture',
        picture: { ...picture, rasters: new Map() },
      })
      total -= bytes.get(url) ?? 0
    }
  }

  // How the entry shows a picture: the same object while its picture and the
  // way it is drawn stay the same, so its preview is not coloured again.
  private imageState(url: string): PreviewImageState | null {
    const record = this.images.get(url)
    if (record === undefined) return null
    if (record.status !== 'picture') return record

    const open = url === this.openUrl
    const cached = this.imageStates.get(url)
    if (
      cached?.picture === record.picture &&
      cached.request === this.imageChannels &&
      cached.open === open
    ) {
      return cached.state
    }

    const styles = previewChannelStyles(record.picture, this.imageChannels, open)
    const previous = cached?.state
    const state: PreviewImageState =
      previous?.status === 'ready' &&
      previous.picture === record.picture &&
      sameStyles(previous.styles, styles)
        ? previous
        : { status: 'ready', picture: record.picture, styles }
    this.imageStates.set(url, {
      picture: record.picture,
      request: this.imageChannels,
      open,
      state,
    })
    return state
  }

  // The open dataset's values of the requested track, which the main view
  // gives: null while it reads them, undefined for any other dataset or track.
  private givenValues(url: string): readonly PreviewCellValue[] | null | undefined {
    const { openTrack } = this
    return openTrack !== null &&
      openTrack.url === url &&
      openTrack.trackId === valuesTrackIdOf(this.request)
      ? openTrack.values
      : undefined
  }

  // Whether a dataset is read with its obs columns (PreviewSource.cells): for
  // the classes or values asked of it, and when the main view has it open,
  // so the preview reads the table the main view has read.
  private readsObsColumns(url: string): boolean {
    return (
      url === this.openUrl ||
      this.request.annotationGroupId !== null ||
      valuesTrackIdOf(this.request) !== null ||
      this.panelSetsToRead(url).length > 0
    )
  }

  private shown(url: string): boolean {
    return this.visible.has(url) || this.linked.includes(url)
  }

  private pump(): void {
    if (this.stopped || this.paused) return

    const queue = [
      ...this.linked,
      ...this.urls.filter((url) => this.visible.has(url)),
      ...(this.readAll ? this.urls.filter((url) => !this.shown(url)) : []),
    ]
    let background = [...this.running.keys()].filter((url) => !this.shown(url)).length

    for (const url of queue) {
      if (this.running.size >= this.concurrency) return
      if (this.running.has(url) || !this.needsWork(url)) continue
      if (!this.shown(url)) {
        // The rest of the queue is out of view too.
        if (background >= this.backgroundConcurrency) return
        background += 1
      }
      void this.run(url)
    }
  }

  private async run(url: string): Promise<void> {
    const all = new AbortController()
    const requestController = new AbortController()
    all.signal.addEventListener('abort', () => requestController.abort(), { once: true })
    const { signal } = requestController
    // The datasets read stay open until the reads end, however many others
    // are opened meanwhile.
    const release = this.loaders.retainDataset?.(url)
    this.running.set(url, { all, request: requestController })
    this.changed()

    try {
      // An image's picture, once its cells are known to be absent. A new
      // request does not stop it.
      const record = this.images.get(url)
      if (
        this.readImage !== null &&
        (record === PENDING_IMAGE || record?.status === 'picture')
      ) {
        await this.readPicture(url, this.readImage, all.signal)
        return
      }

      const source = await this.source(url, all.signal)
      let cells = this.cells.get(url)

      if (cells === undefined) {
        cells = await source.cells(all.signal, { obsColumns: this.readsObsColumns(url) })
        this.cells.set(url, cells)
        this.changed()
      }

      // The panels' own sets come first: a panel shows its set, not the
      // request's. A new request does not stop them.
      for (const groupId of this.panelSetsToRead(url)) {
        try {
          const classes = await source.classes(cells, groupId, all.signal)
          if (all.signal.aborted) return
          // Kept only while a panel or the request still asks for the set.
          this.classSets.get(groupId)?.set(url, classes)
        } catch (error) {
          if (this.stopped || all.signal.aborted) return
          this.panelSetErrors.set(
            panelSetKey(groupId, url),
            error instanceof Error ? error.message : String(error),
          )
        }
        this.changed()
      }

      const request = this.request

      if (signal.aborted) return

      const trackId = valuesTrackIdOf(request)

      if (request.annotationGroupId !== null) {
        if (!this.hasClasses(request.annotationGroupId, url)) {
          const classes = await source.classes(cells, request.annotationGroupId, signal)
          if (!signal.aborted) {
            this.classSets.get(request.annotationGroupId)?.set(url, classes)
          }
        }
      } else if (trackId !== null) {
        if (!this.values.has(url) && this.givenValues(url) === undefined) {
          const values = await source.values(cells, trackId, signal)
          if (!signal.aborted) this.values.set(url, values)
        }
      } else if (request.genes.length > 0 && !this.scores.has(url)) {
        const scores = await source.scores(
          cells,
          request.genes,
          request.scoreMode,
          signal,
          request.matrix,
          url === this.openUrl,
        )
        if (!signal.aborted) this.scores.set(url, scores)
      }
    } catch (error) {
      if (this.stopped || signal.aborted || all.signal.aborted) return

      if (error instanceof PreviewUnavailableError && this.images.has(url)) {
        // The picture's own reason; the cells' stays.
        this.images.set(url, { status: 'unavailable', reason: error.message })
      } else if (error instanceof PreviewUnavailableError) {
        this.unavailable.set(url, error.message)
        if (
          error.unavailable.reason === 'no-cells' &&
          error.unavailable.image === true &&
          this.readImage !== null
        ) {
          this.images.set(url, PENDING_IMAGE)
        }
      } else if (
        error instanceof PreviewScoresUnavailableError ||
        error instanceof PreviewMatrixUnavailableError
      ) {
        this.notes.set(url, error.message)
      } else {
        this.errors.set(url, error instanceof Error ? error.message : String(error))
      }
    } finally {
      release?.()

      if (this.running.get(url)?.all === all) {
        this.running.delete(url)
        this.changed()
        this.pump()
      }
    }
  }

  // Opening a dataset is shared by the reads that follow, and ends if the read
  // waiting for it does. A dataset that cannot be previewed is not tried
  // again; other failures are.
  private source(url: string, signal: AbortSignal): Promise<PreviewSource> {
    return waitForSharedLoad(
      this.sources,
      url,
      (loadSignal) =>
        openPreviewSource(url, this.loaders, loadSignal, {
          open: this.open,
          obsColumns: this.readsObsColumns(url),
        }),
      signal,
    )
  }

  private changed(): void {
    const entries = new Map<string, PreviewEntry>()
    // Only what the request asks for is shown.
    const showsScores = scoresKeyOf(this.request) !== null
    const showsValues = valuesTrackIdOf(this.request) !== null

    for (const url of this.urls) {
      const previous = this.entries.get(url) ?? EMPTY_ENTRY
      const cells = this.cells.get(url) ?? null
      const given = showsValues ? this.givenValues(url) : undefined
      const next: PreviewEntry = {
        cells,
        scores: showsScores ? (this.scores.get(url) ?? null) : null,
        classes:
          this.request.annotationGroupId === null
            ? null
            : (this.classSets.get(this.request.annotationGroupId)?.get(url) ?? null),
        values: !showsValues
          ? null
          : given === undefined
            ? (this.values.get(url) ?? null)
            : given === null || cells === null
              ? null
              : givenPreviewValues(cells, given),
        // The main view still reading the values it gives counts as loading.
        loading: this.running.has(url) || (given === null && cells !== null),
        unavailable: this.unavailable.get(url) ?? null,
        image: this.imageState(url),
        note: showsScores ? (this.notes.get(url) ?? null) : null,
        error: this.errors.get(url) ?? null,
      }
      entries.set(url, sameEntry(previous, next) ? previous : next)
    }

    this.entries = entries
    this.version += 1

    for (const listener of this.listeners) listener()
  }
}

function sameImageChannels(
  first: PreviewImageChannelsRequest,
  second: PreviewImageChannelsRequest,
): boolean {
  if (first.contrast !== second.contrast) return false
  if (first.main === second.main) return true
  if (first.main === null || second.main === null) return false
  if (first.main.length !== second.main.length) return false

  return first.main.every((channel, index) => {
    const other = second.main?.[index]
    return (
      other !== undefined &&
      channel.name === other.name &&
      channel.enabled === other.enabled &&
      channel.color.every((value, part) => value === other.color[part]) &&
      channel.window.lo === other.window.lo &&
      channel.window.hi === other.window.hi
    )
  })
}

function sameStyles(
  first: readonly PreviewChannelStyle[],
  second: readonly PreviewChannelStyle[],
): boolean {
  return (
    first.length === second.length &&
    first.every((style, index) => {
      const other = second[index]
      return (
        other !== undefined &&
        style.id === other.id &&
        style.trueColor === other.trueColor &&
        style.alphaFromIntensity === other.alphaFromIntensity &&
        style.color.every((value, part) => value === other.color[part]) &&
        style.window?.lo === other.window?.lo &&
        style.window?.hi === other.window?.hi
      )
    })
  )
}

function panelSetKey(groupId: string, url: string): string {
  return `${groupId}\u0000${url}`
}

// The track values are read for; null when an annotation set or no track is
// asked for.
function valuesTrackIdOf(request: PreviewRequest): string | null {
  return request.annotationGroupId === null ? (request.metadataTrackId ?? null) : null
}

// The genes and score mode scores are read for; null when none are asked for.
function scoresKeyOf(request: PreviewRequest): string | null {
  return request.annotationGroupId !== null ||
    valuesTrackIdOf(request) !== null ||
    request.genes.length === 0
    ? null
    : `${request.scoreMode}\u0000${request.matrix ?? ''}\u0000${request.genes.join('\u0000')}`
}

function requestKey(request: PreviewRequest): string {
  const trackId = valuesTrackIdOf(request)
  return request.annotationGroupId !== null
    ? `annotations\u0000${request.annotationGroupId}`
    : trackId !== null
      ? `metadata\u0000${trackId}`
      : `genes\u0000${request.scoreMode}\u0000${request.matrix ?? ''}\u0000${request.genes.join('\u0000')}`
}

// The given values by drawn cell, kept per values array and cells read, so
// each change of the store hands out the same object.
const givenValuesCache = new WeakMap<
  readonly PreviewCellValue[],
  { readonly cells: PreviewCells; readonly values: PreviewValues }
>()

function givenPreviewValues(
  cells: PreviewCells,
  values: readonly PreviewCellValue[],
): PreviewValues {
  const cached = givenValuesCache.get(values)
  if (cached?.cells === cells) return cached.values

  const mapped = previewValues(cells, values)
  givenValuesCache.set(values, { cells, values: mapped })
  return mapped
}

function sameEntry(first: PreviewEntry, second: PreviewEntry): boolean {
  return (
    first.cells === second.cells &&
    first.scores === second.scores &&
    first.classes === second.classes &&
    first.values === second.values &&
    first.loading === second.loading &&
    first.unavailable === second.unavailable &&
    first.image === second.image &&
    first.note === second.note &&
    first.error === second.error
  )
}
