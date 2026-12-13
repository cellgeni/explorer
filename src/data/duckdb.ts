import * as duckdb from '@duckdb/duckdb-wasm'
import duckdbEhWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import duckdbMvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url'
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url'
import {
  LiveInstances,
  registerMemoryReporter,
  sumReportedBytes,
} from './memoryTelemetry'
import {
  isPrivateS3Address,
  presignS3Url,
  signedS3UrlNow,
  subscribeS3Access,
} from './s3Access'
import { zipFolderStoredRange } from './zipFolder'

export interface DuckDbQueryConnection {
  query(sql: string): Promise<unknown>
}

export interface DuckDbClient {
  readonly db: duckdb.AsyncDuckDB
  readonly conn: duckdb.AsyncDuckDBConnection
  readonly bundle: duckdb.DuckDBBundle
  readonly version: string
  // Loads the spatial extension, which polygon selections need.
  loadSpatial(): Promise<void>
  close(): Promise<void>
}

// DuckDB-WASM downloads its extensions from extensions.duckdb.org the first
// time they are loaded; they are not in package-lock.json.
export class DuckDbExtensionLoadError extends Error {
  readonly extension: string

  constructor(extension: string, purpose: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    const message = `${purpose} need DuckDB's ${extension} extension, which did not load: ${reason}`
    super(message, { cause })
    this.name = 'DuckDbExtensionLoadError'
    this.extension = extension
  }
}

export interface ConfigureDuckDbOptions {
  readonly requireHttpfs?: boolean
  readonly onHttpfsLoadError?: (error: Error) => void
}

export interface CreateDuckDbClientOptions {
  readonly logger?: duckdb.Logger
  readonly onInstantiationProgress?: duckdb.InstantiationProgressHandler
}

// Every open client, for the memory table (O20): each is a worker, and
// reports the memory DuckDB's buffer manager holds (`duckdb_memory()`), not
// its whole WebAssembly heap.
const liveClients = new LiveInstances<DuckDbMemoryReader>()
registerMemoryReporter('DuckDB', () => {
  const clients = [...liveClients]

  return {
    entries: clients.length,
    workers: clients.length,
    bytes:
      clients.length === 0 ? 0 : sumReportedBytes(clients.map((client) => client.read())),
  }
})

// Asks on a connection of its own, one question at a time, so the dataset's
// queries are not disturbed; it waits for a query already running.
class DuckDbMemoryReader {
  private pending: Promise<number | null> | null = null

  constructor(private readonly db: duckdb.AsyncDuckDB) {}

  read(): Promise<number | null> {
    this.pending ??= this.query().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  private async query(): Promise<number | null> {
    try {
      const conn = await this.db.connect()

      try {
        // A sum of BIGINTs is a HUGEINT, which Arrow returns as neither a
        // number nor a bigint.
        const table = await conn.query(
          'SELECT CAST(coalesce(sum(memory_usage_bytes), 0) AS DOUBLE) AS bytes FROM duckdb_memory()',
        )
        const value: unknown = table.getChildAt(0)?.get(0)

        return typeof value === 'number' || typeof value === 'bigint'
          ? Number(value)
          : null
      } finally {
        await conn.close()
      }
    } catch {
      return null
    }
  }
}

export function getDuckDbBundles(): duckdb.DuckDBBundles {
  return {
    mvp: {
      mainModule: duckdbMvpWasm,
      mainWorker: mvpWorker,
    },
    eh: {
      mainModule: duckdbEhWasm,
      mainWorker: ehWorker,
    },
  }
}

export async function configureDuckDb(
  conn: DuckDbQueryConnection,
  options: ConfigureDuckDbOptions = {},
): Promise<void> {
  try {
    await conn.query('LOAD httpfs')
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause))

    if (options.requireHttpfs === true) {
      throw error
    }

    options.onHttpfsLoadError?.(error)
  }

  await conn.query('SET enable_http_metadata_cache=true')

  // DuckDB would load parquet on the first read_parquet, but when that load
  // fails it reports only "function signature mismatch", for that query and
  // every later one.
  try {
    await conn.query('LOAD parquet')
  } catch (cause) {
    throw new DuckDbExtensionLoadError('parquet', 'Parquet queries', cause)
  }
}

const spatialLoads = new WeakMap<DuckDbQueryConnection, Promise<void>>()

// ST_Within, for polygon selections, comes from the spatial extension: 4.4 MB
// from DuckDB's extension repository, compiled into 23.5 MB of WASM. Loading
// it when DuckDB started added about 1.4 s to every client, though only the
// lasso uses it, so it loads on the first polygon query. A failed load is not
// kept, so the next polygon query tries again. It waits for its turn, as a
// client's start does (duckDbLoadTurn).
export function loadDuckDbSpatial(conn: DuckDbQueryConnection): Promise<void> {
  let load = spatialLoads.get(conn)

  if (load === undefined) {
    load = duckDbLoadTurn()
      .then(async (endTurn) => {
        try {
          await conn.query('LOAD spatial')
        } finally {
          endTurn()
        }
      })
      .then(
        () => undefined,
        (cause: unknown) => {
          spatialLoads.delete(conn)
          throw new DuckDbExtensionLoadError('spatial', 'Lasso selections', cause)
        },
      )
    spatialLoads.set(conn, load)
  }

  return load
}

// Private buckets (plan 37, M2). DuckDB runs in a wrapper worker
// (duckdbHttp.worker.ts) that reads a private object at the presigned GET
// address the page posts it before each query that reads it, while DuckDB
// itself only ever sees the object's own address. The address is renewed
// before a query unless it has five minutes left; a query that fails with an
// address all but ended runs once more. A file of a registered zip folder
// (zipFolder.ts) is posted the same way, as the zip's address and where the
// file lies in it, so the worker reads it from the zip.
const DUCKDB_URLS_MESSAGE = 'explorerDuckDbUrls'
const SIGNED_QUERY_MARGIN_MS = 5 * 60_000
const SIGNED_QUERY_ENDING_MS = 30_000

// Where the worker reads an address: a presigned address, or a range of a
// zip.
export type DuckDbRoute =
  string | { readonly url: string; readonly offset: number; readonly size: number }

export class DuckDbPresignedUrls {
  // The route last posted for each object, as JSON.
  private readonly posted = new Map<string, string>()

  constructor(private readonly worker: Pick<Worker, 'postMessage'>) {}

  // Posts the route of each private object or zip folder file among a
  // query's parameters that has changed, and returns the private objects
  // read, a zip folder's zip among them.
  async prepare(params: readonly unknown[]): Promise<readonly string[]> {
    const strings = [
      ...new Set(params.filter((param): param is string => typeof param === 'string')),
    ]
    const addresses: string[] = []
    const changed: Record<string, DuckDbRoute> = {}
    const signed = async (address: string) => {
      if (!isPrivateS3Address(address)) return address

      addresses.push(address)
      return presignS3Url('GET', address, { atLeastMs: SIGNED_QUERY_MARGIN_MS })
    }

    for (const address of strings) {
      const zipped = await zipFolderStoredRange(address)
      const route: DuckDbRoute | undefined =
        zipped !== undefined
          ? { url: await signed(zipped.zipUrl), offset: zipped.start, size: zipped.size }
          : isPrivateS3Address(address)
            ? await signed(address)
            : undefined

      if (route === undefined) continue

      const key = JSON.stringify(route)

      if (this.posted.get(address) !== key) {
        changed[address] = route
        this.posted.set(address, key)
      }
    }

    if (Object.keys(changed).length > 0) {
      this.worker.postMessage({ [DUCKDB_URLS_MESSAGE]: changed })
    }

    return addresses
  }

  // Whether any of the objects' addresses has ended, or all but.
  ended(addresses: readonly string[]): boolean {
    return addresses.some(
      (address) => signedS3UrlNow('GET', address, SIGNED_QUERY_ENDING_MS) === undefined,
    )
  }

  // Drops every address: credentials were given, replaced or disconnected.
  clear(): void {
    if (this.posted.size === 0) return
    this.posted.clear()
    this.worker.postMessage({ [DUCKDB_URLS_MESSAGE]: null })
  }
}

interface PreparingConnection {
  prepare(sql: string): Promise<{ query(...params: unknown[]): Promise<unknown> }>
}

// Has every statement the connection prepares post its private objects'
// addresses before it runs, and run once more if one ended part way.
export function presignPreparedQueries(
  conn: PreparingConnection,
  urls: DuckDbPresignedUrls,
): void {
  const prepare = conn.prepare.bind(conn)

  conn.prepare = async (sql) => {
    const statement = await prepare(sql)
    const query = statement.query.bind(statement)

    statement.query = async (...params) => {
      const addresses = await urls.prepare(params)

      try {
        return await query(...params)
      } catch (error) {
        if (addresses.length === 0 || !urls.ended(addresses)) throw error
        await urls.prepare(params)
        return query(...params)
      }
    }

    return statement
  }
}

// The DuckDB worker, wrapped (duckdbHttp.worker.ts). Its classic script loads
// DuckDB's from the address in its name.
function createDuckDbWorker(mainWorker: string): Worker {
  return new Worker(new URL('../workers/duckdbHttp.worker.ts', import.meta.url), {
    type: 'classic',
    name: JSON.stringify({ duckdb: new URL(mainWorker, globalThis.location.href).href }),
  })
}

// One DuckDB worker loads WebAssembly at a time: a client's start, from
// DuckDB's own module to its httpfs and parquet extensions, and a spatial
// load. Two workers fetching DuckDB's module at once can have Chromium abort
// one fetch (ERR_CACHE_WRITE_FAILURE, while the other writes the file's cache
// entry), and that client never started (the 3D selection view waited for its
// transcripts for ever). With only that fetch one at a time, a worker loading
// parquet while another client started crashed Chromium's renderer on CI's
// Linux runner, a wild read in its WebAssembly (plan 37): the viewer's Xenium
// dataset and its copy for annotations start a client each, together.
let duckDbLoading: Promise<void> = Promise.resolve()

// Waits for the turn before, ended or failed, and returns the function that
// ends this one.
async function duckDbLoadTurn(): Promise<() => void> {
  const before = duckDbLoading
  let end = () => {}
  duckDbLoading = new Promise<void>((resolve) => {
    end = resolve
  })
  await before
  return end
}

export async function createDuckDbClient(
  options: CreateDuckDbClientOptions = {},
): Promise<DuckDbClient> {
  const bundle = await duckdb.selectBundle(getDuckDbBundles())

  if (bundle.mainWorker === null) {
    throw new Error('Selected DuckDB-WASM bundle does not include a browser worker.')
  }

  const worker = createDuckDbWorker(bundle.mainWorker)
  const presignedUrls = new DuckDbPresignedUrls(worker)
  const unsubscribe = subscribeS3Access(() => {
    presignedUrls.clear()
  })
  let db: duckdb.AsyncDuckDB | null = null
  let conn: duckdb.AsyncDuckDBConnection | null = null

  // A step that fails leaves the caller no client to close, so what was
  // started is shut down here, and the step's error is the one thrown.
  try {
    const logger = options.logger ?? new duckdb.ConsoleLogger()
    db = new duckdb.AsyncDuckDB(logger, worker)

    const endTurn = await duckDbLoadTurn()

    try {
      await db.instantiate(
        bundle.mainModule,
        bundle.pthreadWorker,
        options.onInstantiationProgress,
      )

      conn = await db.connect()

      if (typeof conn.prepare === 'function') {
        presignPreparedQueries(conn as unknown as PreparingConnection, presignedUrls)
      }

      await configureDuckDb(conn, {
        // Remote reads still work through DuckDB-WASM's own HTTP file system,
        // but counting cells.parquet that way took 3.7 s instead of 0.5 s.
        onHttpfsLoadError(error) {
          console.warn(
            'DuckDB could not load the httpfs extension, so remote Parquet reads will be slower.',
            error,
          )
        },
      })
    } finally {
      endTurn()
    }

    const version = await db.getVersion()
    const client = { db, conn, worker }
    const memory = new DuckDbMemoryReader(db)
    liveClients.add(memory)

    return {
      db,
      conn,
      bundle,
      version,
      loadSpatial: () => loadDuckDbSpatial(client.conn),
      close: () => {
        liveClients.delete(memory)
        unsubscribe()
        return shutDownDuckDb(client)
      },
    }
  } catch (error) {
    unsubscribe()
    await shutDownDuckDb({ db, conn, worker }).catch(() => undefined)
    throw error
  }
}

// Closes the connection, then terminates the database, and with it the
// worker, even when the connection does not close.
async function shutDownDuckDb(client: {
  readonly db: duckdb.AsyncDuckDB | null
  readonly conn: duckdb.AsyncDuckDBConnection | null
  readonly worker: Worker
}): Promise<void> {
  try {
    await client.conn?.close()
  } finally {
    try {
      await client.db?.terminate()
    } finally {
      client.worker.terminate()
    }
  }
}
