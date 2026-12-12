import { intToCellId } from '../data/cellid'
import { micrometers } from '../data/coords'
import { datasetFetch } from '../data/datasetFetch'
import { fetchWithRetry } from '../data/fetchRetry'
import { readRangeReply } from '../data/hostResponses'
import { registerMemoryReporter } from '../data/memoryTelemetry'
import { packArrays, unpackArrays, type PackedArray } from '../data/packedArrays'
import type { RoiSelection } from '../data/roiSelection'
import type { TranscriptPoint } from '../data/transcriptOverlay'
import type {
  TranscriptScan,
  TranscriptScanPhase,
  TranscriptScanPointOptions,
  TranscriptScanState,
} from '../data/transcriptScan'
import type { ZipEntryPlace } from '../zarr/cachedZipStore'
import { isAbortError, throwIfAborted } from '../utils/abort'
import { mapWithConcurrency } from '../utils/mapWithConcurrency'
import { AteraScanPool } from '../workers/ateraScanPool'
import type {
  AteraScanArray,
  AteraScanColumn,
  AteraScanEntry,
  AteraScanPositions,
} from '../workers/ateraScanMessages'
import { isAteraUnassignedCell } from './ateraFormat'

// Every gene's transcripts in a selection, from Atera's transcripts.zarr.zip
// (option B of plan 36's follow-up). The store keeps each 2,000 µm tile's
// rows sorted by gene, and within a gene in a few runs each sorted by x, so a
// selection's rows are spread over the whole tile: every chunk of the tiles
// the selection touches is read. The zip's directory says where each chunk
// file is, so files lying together are read in one range of up to 8 MB; the
// breast run's writer alternated two tiles' files, so there most ranges are
// one file of about 0.5 MB. Files are decoded and filtered in workers
// (ateraScan.worker.ts), and only the selection's rows are kept, in columns.
//
// `location` comes first: with gene_offset it gives each row's x, y, z and
// gene, so the view can draw every gene about halfway through. Then
// `quality_score`, `cell_id` and `overlaps_nucleus`, read only where a kept
// row is. Ranges are fetched with no-store and around the byte-range cache,
// which a scan of gigabytes would empty; the kept rows are what a scan keeps.
// When a scan stops, done or not, what it read can be packed (`snapshot`) and
// kept between visits (transcriptScanCache.ts), then taken up again by the
// same scan planned the same way (`restore`).

export type AteraScanArrayName =
  'location' | 'quality_score' | 'cell_id' | 'overlaps_nucleus'

const PHASE_ARRAYS: readonly (readonly [TranscriptScanPhase, AteraScanArrayName])[] = [
  ['positions', 'location'],
  ['quality', 'quality_score'],
  ['cells', 'cell_id'],
  ['nuclei', 'overlaps_nucleus'],
]

// The most rows a scan keeps: the Exact budget's maximum, which the 3D view
// draws.
export const ATERA_SCAN_ROW_LIMIT = 1_000_000
// Bytes of one range: a few dozen chunk files.
const RUN_BYTES = 8 * 1024 * 1024
// Chunk files further apart than this start a new range: reading through
// another tile's files would double the bytes.
const RUN_GAP_BYTES = 64 * 1024
// Room read past the last file's name for its local extra field.
const LOCAL_HEADER_BYTES = 30
const LOCAL_EXTRA_ALLOWANCE_BYTES = 1024
// Ranges in flight: Chromium's six per host. Most ranges are one chunk file,
// so the time to each first byte counts as much as the bytes on a fast link;
// the view's other reads wait between them.
const FETCH_CONCURRENCY = 6
const NO_GENE = 0xffffffff
const UNKNOWN_NUCLEUS = 255
// What a snapshot holds; a scan kept in another format is read again.
const SNAPSHOT_FORMAT = 1

export interface AteraScanTileInput {
  readonly key: string
  readonly rowCount: number
  // gene_offset: each gene's [start, end) rows in the tile.
  readonly geneOffsets: ArrayLike<number>
  readonly arrays: Partial<Readonly<Record<AteraScanArrayName, AteraScanArray>>>
  // The chunk files' names in the zip, `grid/<tile>/<array>/<chunk>.0`.
  readonly dimensionSeparators: Partial<Readonly<Record<AteraScanArrayName, string>>>
}

export interface AteraScanRun {
  readonly key: string
  readonly tile: number
  readonly phase: TranscriptScanPhase
  readonly array: AteraScanArray
  // Bytes of the zip, `end` exclusive.
  readonly start: number
  readonly end: number
  readonly entries: readonly AteraScanEntry[]
  readonly firstRow: number
  readonly endRow: number
}

export interface AteraScanPoolLike {
  positions(request: {
    readonly bytes: ArrayBuffer
    readonly entries: readonly AteraScanEntry[]
    readonly array: AteraScanArray
    readonly selection: RoiSelection
  }): Promise<AteraScanPositions>
  values(request: {
    readonly bytes: ArrayBuffer
    readonly entries: readonly AteraScanEntry[]
    readonly array: AteraScanArray
    readonly rows: Uint32Array
  }): Promise<readonly AteraScanColumn[]>
  terminate(): void
}

export interface AteraTranscriptScanOptions {
  readonly url: string
  readonly label: string
  readonly selection: RoiSelection
  readonly tiles: readonly AteraScanTileInput[]
  readonly entryPlace: (name: string) => ZipEntryPlace | undefined
  // transcripts.zarr.zip's gene_names, and which of them are genes rather
  // than control probes or codewords.
  readonly geneNames: readonly string[]
  readonly isGene: (name: string) => boolean
  readonly fetcher?: typeof fetch
  readonly createPool?: () => AteraScanPoolLike
  readonly rowLimit?: number
  readonly now?: () => number
  // Called each time a run of the scan stops: done, stopped, over its row
  // limit or failed.
  readonly onStopped?: (scan: AteraTranscriptScan) => void
}

// Each array's chunk files, in ranges of the zip. A chunk file the directory
// does not list, or one the zip compresses, cannot be read this way.
export function planAteraScanRuns(
  tiles: readonly AteraScanTileInput[],
  entryPlace: (name: string) => ZipEntryPlace | undefined,
  label: string,
): AteraScanRun[] {
  const runs: AteraScanRun[] = []

  for (const [phase, name] of PHASE_ARRAYS) {
    tiles.forEach((tile, tileIndex) => {
      const array = tile.arrays[name]
      if (array === undefined) return

      const separator = tile.dimensionSeparators[name] ?? '.'
      const chunkCount = Math.ceil(array.rowCount / array.chunkRows)
      let current: {
        start: number
        end: number
        entries: AteraScanEntry[]
        first: number
      } | null = null

      const close = (lastChunk: number) => {
        const open = current
        if (open === null) return
        runs.push({
          key: `${tile.key}/${name}/${open.first.toString()}`,
          tile: tileIndex,
          phase,
          array,
          start: open.start,
          end: open.end,
          entries: open.entries.map((entry) => ({
            ...entry,
            offset: entry.offset - open.start,
          })),
          firstRow: open.first * array.chunkRows,
          endRow: Math.min(array.rowCount, (lastChunk + 1) * array.chunkRows),
        })
        current = null
      }

      for (let chunk = 0; chunk < chunkCount; chunk += 1) {
        const entryName = `grid/${tile.key}/${name}/${chunk.toString()}${separator}0`
        const place = entryPlace(entryName)

        if (place === undefined) {
          throw new Error(
            `${label} does not list ${entryName}, so its tile cannot be scanned.`,
          )
        }

        if (!place.stored) {
          throw new Error(
            `${label} compresses ${entryName} in the zip; the scan reads stored chunk files only.`,
          )
        }

        const end =
          place.offset +
          LOCAL_HEADER_BYTES +
          place.nameLength +
          LOCAL_EXTRA_ALLOWANCE_BYTES +
          place.compressedSize
        const entry = {
          chunk,
          offset: place.offset,
          compressedSize: place.compressedSize,
        }

        if (
          current !== null &&
          place.offset >= current.start &&
          place.offset - current.end <= RUN_GAP_BYTES &&
          end - current.start <= RUN_BYTES
        ) {
          current.end = Math.max(current.end, end)
          current.entries.push(entry)
          continue
        }

        close(chunk - 1)
        current = { start: place.offset, end, entries: [entry], first: chunk }
      }

      close(chunkCount - 1)
    })
  }

  return runs
}

interface PositionBatch extends AteraScanPositions {
  readonly gene: Uint32Array
}

interface TileColumns {
  readonly rows: Uint32Array
  readonly x: Float32Array
  readonly y: Float32Array
  readonly z: Float32Array
  readonly gene: Uint32Array
  // NaN until read.
  readonly qv: Float32Array
  readonly cellPrefix: Uint32Array
  readonly cellSuffix: Uint32Array
  readonly cellRead: Uint8Array
  // 0 or 1; UNKNOWN_NUCLEUS until read.
  readonly nucleus: Uint8Array
}

interface TileState {
  readonly input: AteraScanTileInput
  // Gene ranges by start, for each row's gene.
  readonly geneStarts: Uint32Array
  readonly geneEnds: Uint32Array
  readonly geneIndexes: Uint32Array
  batches: PositionBatch[]
  columns: TileColumns | null
}

const liveScans = new Set<AteraTranscriptScan>()

registerMemoryReporter('Atera transcript scans', () => {
  let bytes = 0
  for (const scan of liveScans) bytes += scan.heldBytes()
  return { entries: liveScans.size, workers: 0, bytes }
})

export class AteraTranscriptScan implements TranscriptScan {
  readonly bytesTotal: number
  readonly tileCount: number
  private readonly options: AteraTranscriptScanOptions
  private readonly runs: readonly AteraScanRun[]
  private readonly tiles: TileState[]
  private readonly done = new Set<string>()
  private readonly geneIndexByName = new Map<string, number>()
  private readonly geneFeature: Uint8Array
  private bytesDone = 0
  private keptCount = 0
  private overLimit = false
  private running = false
  private error: string | null = null
  private elapsedMs = 0
  private version = 0
  private shown: {
    readonly version: number
    readonly key: string
    readonly points: readonly TranscriptPoint[]
  } | null = null

  constructor(options: AteraTranscriptScanOptions) {
    this.options = options
    this.runs = planAteraScanRuns(options.tiles, options.entryPlace, options.label)
    this.bytesTotal = this.runs.reduce((total, run) => total + run.end - run.start, 0)
    this.tileCount = options.tiles.length
    this.tiles = options.tiles.map(tileState)
    options.geneNames.forEach((name, index) => {
      this.geneIndexByName.set(name, index)
    })
    this.geneFeature = Uint8Array.from(options.geneNames, (name) =>
      options.isGene(name) ? 1 : 0,
    )
    liveScans.add(this)
  }

  state(): TranscriptScanState {
    const next = PHASE_ARRAYS.find(([phase]) => !this.phaseDone(phase))

    return {
      version: this.version,
      running: this.running,
      phase: next?.[0] ?? null,
      complete: next === undefined && !this.overLimit,
      bytesDone: this.bytesDone,
      bytesTotal: this.bytesTotal,
      tileCount: this.tileCount,
      keptCount: this.keptCount,
      overLimit: this.overLimit,
      rowLimit: this.rowLimit(),
      elapsedMs: this.elapsedMs,
      error: this.error,
    }
  }

  points(options: TranscriptScanPointOptions): readonly TranscriptPoint[] {
    const key = JSON.stringify([
      options.minQv,
      options.geneOnly,
      options.includeGenes === undefined ? null : [...options.includeGenes],
      options.excludeGenes === undefined ? null : [...options.excludeGenes],
    ])

    if (this.shown?.version === this.version && this.shown.key === key) {
      return this.shown.points
    }

    const points = this.buildPoints(options)
    this.shown = { version: this.version, key, points }
    return points
  }

  async run(signal: AbortSignal, onChange: () => void): Promise<void> {
    if (this.running) throw new Error('The transcript scan is already running.')
    if (this.overLimit) return

    const now = this.options.now ?? (() => performance.now())
    const startedAt = now()
    const stop = new AbortController()
    const stopped = AbortSignal.any([signal, stop.signal])
    const pool = (this.options.createPool ?? (() => new AteraScanPool()))()
    let lastTick = startedAt
    const changed = () => {
      this.version += 1
      this.elapsedMs += now() - lastTick
      lastTick = now()
      onChange()
    }

    this.running = true
    this.error = null
    changed()

    try {
      for (const [phase] of PHASE_ARRAYS) {
        const runs = this.runs.filter(
          (run) => run.phase === phase && !this.done.has(run.key),
        )

        await mapWithConcurrency(runs, FETCH_CONCURRENCY, async (run) => {
          throwIfAborted(stopped)
          if (phase === 'positions') {
            await this.readPositions(run, pool, stopped)
            if (this.keptCount > this.rowLimit()) {
              this.overLimit = true
              stop.abort()
            }
          } else {
            await this.readValues(run, pool, stopped)
          }
          this.done.add(run.key)
          this.bytesDone += run.end - run.start
          changed()
        })

        if (phase === 'positions') {
          this.joinBatches()
          changed()
        }
      }
    } catch (error) {
      if (!(isAbortError(error) || stopped.aborted)) {
        this.error = error instanceof Error ? error.message : String(error)
      }
    } finally {
      pool.terminate()
      this.running = false
      changed()
      this.options.onStopped?.(this)
    }
  }

  // What the scan has read, packed: the runs done, its counts and the rows
  // kept in each tile. Null while it runs or before it has read anything.
  snapshot(): Uint8Array | null {
    if (this.running || this.done.size === 0) return null

    const arrays: PackedArray[] = []
    const tiles = this.tiles.map((tile) => {
      for (const batch of tile.batches) {
        arrays.push(batch.rows, batch.x, batch.y, batch.z, batch.gene)
      }
      const { columns } = tile
      if (columns !== null) {
        arrays.push(
          columns.rows,
          columns.x,
          columns.y,
          columns.z,
          columns.gene,
          columns.qv,
          columns.cellPrefix,
          columns.cellSuffix,
          columns.cellRead,
          columns.nucleus,
        )
      }
      return { batches: tile.batches.length, columns: columns !== null }
    })

    return packArrays(
      {
        format: SNAPSHOT_FORMAT,
        plan: this.plan(),
        done: [...this.done],
        bytesDone: this.bytesDone,
        keptCount: this.keptCount,
        overLimit: this.overLimit,
        elapsedMs: this.elapsedMs,
        tiles,
      } satisfies ScanSnapshotMeta,
      arrays,
    )
  }

  // Takes up what a snapshot of the same scan read. False, changing nothing,
  // when the scan is running or has read anything, or the snapshot is of a
  // scan planned otherwise (another version of the reader or of the file).
  restore(buffer: ArrayBuffer): boolean {
    if (this.running || this.done.size > 0) return false

    const unpacked = unpackArrays(buffer)
    const meta = unpacked === null ? null : scanSnapshotMeta(unpacked.meta)
    if (unpacked === null || meta === null) return false
    if (JSON.stringify(meta.plan) !== JSON.stringify(this.plan())) return false

    const runKeys = new Set(this.runs.map((run) => run.key))
    if (!meta.done.every((key) => runKeys.has(key))) return false
    if (meta.tiles.length !== this.tiles.length) return false

    const restored = restoredTiles(meta.tiles, unpacked.arrays)
    if (restored === null) return false

    restored.forEach((tile, index) => {
      const state = this.tiles[index]
      if (state === undefined) return
      state.batches = tile.batches
      state.columns = tile.columns
    })
    for (const key of meta.done) this.done.add(key)
    this.bytesDone = meta.bytesDone
    this.keptCount = meta.keptCount
    this.overLimit = meta.overLimit
    this.elapsedMs = meta.elapsedMs
    this.version += 1
    return true
  }

  // The bytes the kept rows hold, for the memory table.
  heldBytes(): number {
    let bytes = 0
    for (const tile of this.tiles) {
      for (const batch of tile.batches) bytes += batch.rows.length * 20
      bytes += (tile.columns?.rows.length ?? 0) * 34
    }
    return bytes
  }

  // Forgets the kept rows; the scan is not used again.
  dispose(): void {
    liveScans.delete(this)
  }

  private rowLimit(): number {
    return this.options.rowLimit ?? ATERA_SCAN_ROW_LIMIT
  }

  // What a snapshot must match to be taken up: the tiles and the runs.
  private plan(): ScanSnapshotMeta['plan'] {
    return {
      bytesTotal: this.bytesTotal,
      runs: this.runs.length,
      rowLimit: this.rowLimit(),
      tiles: this.tiles.map((tile) => [tile.input.key, tile.input.rowCount]),
    }
  }

  private phaseDone(phase: TranscriptScanPhase): boolean {
    return this.runs.every((run) => run.phase !== phase || this.done.has(run.key))
  }

  private async fetchRun(run: AteraScanRun, signal: AbortSignal): Promise<ArrayBuffer> {
    const { url } = this.options
    const response = await fetchWithRetry(
      url,
      {
        cache: 'no-store',
        headers: { Range: `bytes=${run.start.toString()}-${(run.end - 1).toString()}` },
        signal,
      },
      { fetcher: this.options.fetcher ?? datasetFetch },
    )
    // The last file's extra field may be shorter than the room left for it.
    const bytes = await readRangeReply(response, {
      url,
      start: run.start,
      end: run.end,
      mayEndEarly: true,
    })

    return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.slice().buffer
  }

  private async readPositions(
    run: AteraScanRun,
    pool: AteraScanPoolLike,
    signal: AbortSignal,
  ): Promise<void> {
    const bytes = await this.fetchRun(run, signal)
    throwIfAborted(signal)
    const positions = await pool.positions({
      bytes,
      entries: run.entries,
      array: run.array,
      selection: this.options.selection,
    })
    throwIfAborted(signal)
    const tile = this.tiles[run.tile]
    if (tile === undefined) return

    const gene = new Uint32Array(positions.rows.length)
    positions.rows.forEach((row, index) => {
      gene[index] = geneOfRow(tile, row)
    })
    tile.batches.push({ ...positions, gene })
    this.keptCount += positions.rows.length
  }

  private async readValues(
    run: AteraScanRun,
    pool: AteraScanPoolLike,
    signal: AbortSignal,
  ): Promise<void> {
    const columns = this.tiles[run.tile]?.columns
    if (columns === undefined || columns === null) return

    const from = lowerBound(columns.rows, run.firstRow)
    const to = lowerBound(columns.rows, run.endRow)
    // No kept row is in these chunks.
    if (to <= from) return

    const bytes = await this.fetchRun(run, signal)
    throwIfAborted(signal)
    const values = await pool.values({
      bytes,
      entries: run.entries,
      array: run.array,
      rows: columns.rows.subarray(from, to),
    })
    throwIfAborted(signal)

    if (run.phase === 'quality') {
      columns.qv.set(values[0] ?? [], from)
    } else if (run.phase === 'cells') {
      columns.cellPrefix.set(values[0] ?? [], from)
      columns.cellSuffix.set(values[1] ?? [], from)
      columns.cellRead.fill(1, from, to)
    } else {
      columns.nucleus.set(values[0] ?? [], from)
    }
  }

  // Once every position is read, each tile's batches become columns in row
  // order, which the later phases fill.
  private joinBatches(): void {
    for (const tile of this.tiles) {
      if (tile.columns !== null || !this.phaseDone('positions')) continue

      const batches = [...tile.batches].sort(
        (a, b) => (a.rows[0] ?? 0) - (b.rows[0] ?? 0),
      )
      const length = batches.reduce((total, batch) => total + batch.rows.length, 0)
      const columns: TileColumns = {
        rows: new Uint32Array(length),
        x: new Float32Array(length),
        y: new Float32Array(length),
        z: new Float32Array(length),
        gene: new Uint32Array(length),
        qv: new Float32Array(length).fill(Number.NaN),
        cellPrefix: new Uint32Array(length),
        cellSuffix: new Uint32Array(length),
        cellRead: new Uint8Array(length),
        nucleus: new Uint8Array(length).fill(UNKNOWN_NUCLEUS),
      }
      let offset = 0

      for (const batch of batches) {
        columns.rows.set(batch.rows, offset)
        columns.x.set(batch.x, offset)
        columns.y.set(batch.y, offset)
        columns.z.set(batch.z, offset)
        columns.gene.set(batch.gene, offset)
        offset += batch.rows.length
      }

      tile.columns = columns
      tile.batches = []
    }
  }

  private buildPoints(options: TranscriptScanPointOptions): TranscriptPoint[] {
    const { geneNames } = this.options
    const include = geneIndexSet(options.includeGenes, this.geneIndexByName)
    const exclude = geneIndexSet(options.excludeGenes, this.geneIndexByName)
    const points: TranscriptPoint[] = []

    for (const tile of this.tiles) {
      const key = tile.input.key
      const sources: readonly (PositionBatch | TileColumns)[] =
        tile.columns === null ? tile.batches : [tile.columns]

      for (const source of sources) {
        const columns = 'qv' in source ? source : null

        for (let index = 0; index < source.rows.length; index += 1) {
          const gene = source.gene[index] ?? NO_GENE
          const name = geneNames[gene]
          if (name === undefined) continue
          if (options.geneOnly && this.geneFeature[gene] !== 1) continue
          if (include !== null && !include.has(gene)) continue
          if (exclude?.has(gene) === true) continue

          const qv = columns?.qv[index] ?? Number.NaN
          if (qv < options.minQv) continue

          const cellRead = columns?.cellRead[index] === 1
          const prefix = columns?.cellPrefix[index] ?? 0
          const suffix = columns?.cellSuffix[index] ?? 0
          const unassigned = isAteraUnassignedCell(prefix, suffix)
          const nucleus = columns?.nucleus[index] ?? UNKNOWN_NUCLEUS

          points.push({
            id: `${key}:${(source.rows[index] ?? 0).toString()}`,
            cellId: cellRead && !unassigned ? intToCellId(prefix, suffix) : null,
            cellAssignment: !cellRead
              ? 'unavailable'
              : unassigned
                ? 'unassigned'
                : 'known',
            featureName: name,
            fovName: null,
            position: {
              x: micrometers(source.x[index] ?? 0),
              y: micrometers(source.y[index] ?? 0),
            },
            zLocation: source.z[index] ?? Number.NaN,
            qv,
            ...(nucleus === UNKNOWN_NUCLEUS ? {} : { overlapsNucleus: nucleus !== 0 }),
            isGene: this.geneFeature[gene] === 1,
          })
        }
      }
    }

    return points
  }
}

interface ScanSnapshotMeta {
  readonly format: number
  readonly plan: {
    readonly bytesTotal: number
    readonly runs: number
    readonly rowLimit: number
    readonly tiles: readonly (readonly [string, number])[]
  }
  readonly done: readonly string[]
  readonly bytesDone: number
  readonly keptCount: number
  readonly overLimit: boolean
  readonly elapsedMs: number
  readonly tiles: readonly { readonly batches: number; readonly columns: boolean }[]
}

function scanSnapshotMeta(value: unknown): ScanSnapshotMeta | null {
  if (typeof value !== 'object' || value === null) return null
  const meta = value as Partial<Record<keyof ScanSnapshotMeta, unknown>>

  return meta.format === SNAPSHOT_FORMAT &&
    typeof meta.plan === 'object' &&
    meta.plan !== null &&
    Array.isArray(meta.done) &&
    meta.done.every((key) => typeof key === 'string') &&
    typeof meta.bytesDone === 'number' &&
    typeof meta.keptCount === 'number' &&
    typeof meta.overLimit === 'boolean' &&
    typeof meta.elapsedMs === 'number' &&
    Array.isArray(meta.tiles) &&
    meta.tiles.every(
      (tile: unknown) =>
        typeof tile === 'object' &&
        tile !== null &&
        Number.isSafeInteger((tile as { batches?: unknown }).batches) &&
        typeof (tile as { columns?: unknown }).columns === 'boolean',
    )
    ? (value as ScanSnapshotMeta)
    : null
}

// Each tile's batches and columns from the arrays a snapshot packed in
// order, checked for kind and length; null when any is not as packed.
function restoredTiles(
  tiles: ScanSnapshotMeta['tiles'],
  arrays: readonly PackedArray[],
): { batches: PositionBatch[]; columns: TileColumns | null }[] | null {
  let next = 0
  const take = <Kind extends PackedArray>(
    kind: new (length: number) => Kind,
    length: number | null,
  ): Kind | null => {
    const array = arrays[next]
    next += 1
    return array instanceof kind && (length === null || array.length === length)
      ? (array as Kind)
      : null
  }
  const restored: { batches: PositionBatch[]; columns: TileColumns | null }[] = []

  for (const tile of tiles) {
    const batches: PositionBatch[] = []

    for (let batch = 0; batch < tile.batches; batch += 1) {
      const rows = take(Uint32Array, null)
      if (rows === null) return null
      const x = take(Float32Array, rows.length)
      const y = take(Float32Array, rows.length)
      const z = take(Float32Array, rows.length)
      const gene = take(Uint32Array, rows.length)
      if (x === null || y === null || z === null || gene === null) return null
      batches.push({ rows, x, y, z, gene })
    }

    let columns: TileColumns | null = null
    if (tile.columns) {
      const rows = take(Uint32Array, null)
      if (rows === null) return null
      const length = rows.length
      const read = {
        rows,
        x: take(Float32Array, length),
        y: take(Float32Array, length),
        z: take(Float32Array, length),
        gene: take(Uint32Array, length),
        qv: take(Float32Array, length),
        cellPrefix: take(Uint32Array, length),
        cellSuffix: take(Uint32Array, length),
        cellRead: take(Uint8Array, length),
        nucleus: take(Uint8Array, length),
      }
      if (Object.values(read).some((array) => array === null)) return null
      columns = read as TileColumns
    }

    restored.push({ batches, columns })
  }

  return next === arrays.length ? restored : null
}

function tileState(input: AteraScanTileInput): TileState {
  const ranges: { start: number; end: number; gene: number }[] = []
  const genes = Math.floor(input.geneOffsets.length / 2)

  for (let gene = 0; gene < genes; gene += 1) {
    const start = input.geneOffsets[gene * 2] ?? 0
    const end = input.geneOffsets[gene * 2 + 1] ?? 0
    if (end > start) ranges.push({ start, end, gene })
  }

  ranges.sort((a, b) => a.start - b.start)

  return {
    input,
    geneStarts: Uint32Array.from(ranges, (range) => range.start),
    geneEnds: Uint32Array.from(ranges, (range) => range.end),
    geneIndexes: Uint32Array.from(ranges, (range) => range.gene),
    batches: [],
    columns: null,
  }
}

function geneOfRow(tile: TileState, row: number): number {
  // The last range starting at or before the row.
  const index = upperBound(tile.geneStarts, row) - 1
  return index >= 0 && row < (tile.geneEnds[index] ?? 0)
    ? (tile.geneIndexes[index] ?? NO_GENE)
    : NO_GENE
}

function geneIndexSet(
  names: ReadonlySet<string> | undefined,
  indexByName: ReadonlyMap<string, number>,
): ReadonlySet<number> | null {
  if (names === undefined) return null
  const indexes = new Set<number>()
  for (const name of names) {
    const index = indexByName.get(name)
    if (index !== undefined) indexes.add(index)
  }
  return indexes
}

function lowerBound(values: Uint32Array, value: number): number {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((values[middle] ?? 0) < value) low = middle + 1
    else high = middle
  }
  return low
}

function upperBound(values: Uint32Array, value: number): number {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((values[middle] ?? 0) <= value) low = middle + 1
    else high = middle
  }
  return low
}
