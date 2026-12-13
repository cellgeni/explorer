import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DuckDbExtensionLoadError,
  DuckDbPresignedUrls,
  configureDuckDb,
  createDuckDbClient,
  getDuckDbBundles,
  loadDuckDbSpatial,
  presignPreparedQueries,
} from './duckdb'
import {
  grantS3Access,
  resetS3Access,
  revokeS3Access,
  setS3AccessClock,
} from './s3Access'
import type { DuckDbQueryConnection } from './duckdb'
import { byteRangeFetcher, zipArchive } from '../test/zipFixtures'
import { readZipDirectory } from './zipArchive'
import { clearZipFolders, registerZipFolder } from './zipFolder'

const duckDbWasm = vi.hoisted(() => ({
  connect: vi.fn<() => Promise<unknown>>(),
  terminate: vi.fn<() => Promise<void>>(),
  // The AsyncDuckDB step that throws, if any.
  failing: null as 'construct' | 'instantiate' | 'getVersion' | null,
  // Runs in each instantiate(), when set.
  onInstantiate: null as (() => Promise<void>) | null,
}))

vi.mock('@duckdb/duckdb-wasm', () => ({
  ConsoleLogger: class {},
  selectBundle: async () => ({
    mainModule: 'duckdb-eh.wasm',
    mainWorker: 'duckdb-browser-eh.worker.js',
    pthreadWorker: null,
  }),
  AsyncDuckDB: class {
    constructor() {
      if (duckDbWasm.failing === 'construct') throw new Error('construct failed')
    }
    async instantiate() {
      await duckDbWasm.onInstantiate?.()
      if (duckDbWasm.failing === 'instantiate') throw new Error('instantiate failed')
    }
    connect() {
      return duckDbWasm.connect()
    }
    async getVersion() {
      if (duckDbWasm.failing === 'getVersion') throw new Error('getVersion failed')
      return 'v1.5.1'
    }
    terminate() {
      return duckDbWasm.terminate()
    }
  },
}))

class RecordingConnection implements DuckDbQueryConnection {
  readonly queries: string[] = []

  constructor(
    private readonly errors: {
      readonly httpfs?: Error
      readonly parquet?: Error
      readonly spatial?: Error[]
    } = {},
  ) {}

  async query(sql: string): Promise<unknown> {
    this.queries.push(sql)

    if (sql === 'LOAD httpfs' && this.errors.httpfs !== undefined) {
      throw this.errors.httpfs
    }

    if (sql === 'LOAD parquet' && this.errors.parquet !== undefined) {
      throw this.errors.parquet
    }

    const spatialError = sql === 'LOAD spatial' ? this.errors.spatial?.shift() : undefined

    if (spatialError !== undefined) {
      throw spatialError
    }

    return null
  }
}

class ClosableConnection extends RecordingConnection {
  closes = 0

  constructor(
    errors: ConstructorParameters<typeof RecordingConnection>[0] = {},
    private readonly closeFails = false,
  ) {
    super(errors)
  }

  async close(): Promise<void> {
    this.closes += 1
    if (this.closeFails) throw new Error('close failed')
  }
}

describe('DuckDB-WASM bootstrap', () => {
  it('loads httpfs, configures metadata caching, loads parquet, and leaves spatial for later', async () => {
    const conn = new RecordingConnection()

    await configureDuckDb(conn)

    expect(conn.queries).toEqual([
      'LOAD httpfs',
      'SET enable_http_metadata_cache=true',
      'LOAD parquet',
    ])
  })

  it('allows range queries when httpfs cannot load in older bundles', async () => {
    const httpfsError = new Error('httpfs unavailable')
    const onHttpfsLoadError = vi.fn()
    const conn = new RecordingConnection({ httpfs: httpfsError })

    await configureDuckDb(conn, { onHttpfsLoadError })

    expect(conn.queries).toEqual([
      'LOAD httpfs',
      'SET enable_http_metadata_cache=true',
      'LOAD parquet',
    ])
    expect(onHttpfsLoadError).toHaveBeenCalledWith(httpfsError)
  })

  it('names the parquet extension when it cannot load', async () => {
    const parquetError = new Error('IO Error: Failed to fetch parquet')

    const error: unknown = await configureDuckDb(
      new RecordingConnection({ parquet: parquetError }),
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(DuckDbExtensionLoadError)
    expect(error).toMatchObject({
      extension: 'parquet',
      message:
        "Parquet queries need DuckDB's parquet extension, which did not load: IO Error: Failed to fetch parquet",
      cause: parquetError,
    })
  })

  it('can require httpfs extension loading for remote parquet query paths', async () => {
    await expect(
      configureDuckDb(
        new RecordingConnection({ httpfs: new Error('httpfs unavailable') }),
        {
          requireHttpfs: true,
        },
      ),
    ).rejects.toThrow('httpfs unavailable')
  })

  it('loads the spatial extension once per connection', async () => {
    const conn = new RecordingConnection()

    await Promise.all([loadDuckDbSpatial(conn), loadDuckDbSpatial(conn)])
    await loadDuckDbSpatial(conn)

    expect(conn.queries).toEqual(['LOAD spatial'])
  })

  it('names the spatial extension when it cannot load, and tries again next time', async () => {
    const spatialError = new Error('IO Error: Failed to fetch spatial')
    const conn = new RecordingConnection({ spatial: [spatialError] })

    const error: unknown = await loadDuckDbSpatial(conn).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(DuckDbExtensionLoadError)
    expect(error).toMatchObject({
      extension: 'spatial',
      message:
        "Lasso selections need DuckDB's spatial extension, which did not load: IO Error: Failed to fetch spatial",
      cause: spatialError,
    })

    await expect(loadDuckDbSpatial(conn)).resolves.toBeUndefined()
    expect(conn.queries).toEqual(['LOAD spatial', 'LOAD spatial'])
  })

  it('warns when a new client cannot load httpfs, and loads spatial only when asked', async () => {
    const httpfsError = new Error('httpfs unavailable')
    const conn = new RecordingConnection({ httpfs: httpfsError })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    duckDbWasm.connect.mockResolvedValue(conn)
    vi.stubGlobal('Worker', class {})

    try {
      const client = await createDuckDbClient()

      expect(warn).toHaveBeenCalledWith(
        'DuckDB could not load the httpfs extension, so remote Parquet reads will be slower.',
        httpfsError,
      )
      expect(conn.queries).toEqual([
        'LOAD httpfs',
        'SET enable_http_metadata_cache=true',
        'LOAD parquet',
      ])

      await client.loadSpatial()

      expect(conn.queries).toEqual([
        'LOAD httpfs',
        'SET enable_http_metadata_cache=true',
        'LOAD parquet',
        'LOAD spatial',
      ])
    } finally {
      warn.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('starts one client at a time, after the one before it, failed or not', async () => {
    duckDbWasm.connect.mockResolvedValue(
      Object.assign(new RecordingConnection(), { close: async () => {} }),
    )
    duckDbWasm.terminate.mockResolvedValue(undefined)
    vi.stubGlobal(
      'Worker',
      class {
        terminate() {}
      },
    )
    const events: string[] = []
    const releases: (() => void)[] = []
    let calls = 0
    duckDbWasm.onInstantiate = async () => {
      const call = (calls += 1)
      events.push(`start ${call.toString()}`)
      await new Promise<void>((resolve) => releases.push(resolve))
      events.push(`end ${call.toString()}`)
      if (call === 1) throw new Error('fetch aborted')
    }

    try {
      const first = createDuckDbClient()
      const second = createDuckDbClient()
      await vi.waitFor(() => {
        expect(releases).toHaveLength(1)
      })
      // The second waits while the first fetches.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(events).toEqual(['start 1'])

      releases[0]?.()
      await expect(first).rejects.toThrow('fetch aborted')
      await vi.waitFor(() => {
        expect(releases).toHaveLength(2)
      })
      releases[1]?.()
      await (await second).close()

      expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2'])
    } finally {
      duckDbWasm.onInstantiate = null
      vi.unstubAllGlobals()
    }
  })

  it('starts the next client once the one before has loaded its extensions', async () => {
    const events: string[] = []
    const parquetLoaded: (() => void)[] = []
    let instantiated = 0
    let connected = 0

    class GatedConnection extends RecordingConnection {
      constructor(private readonly client: number) {
        super()
      }

      override async query(sql: string): Promise<unknown> {
        events.push(`${this.client.toString()}: ${sql}`)

        if (sql === 'LOAD parquet') {
          await new Promise<void>((resolve) => parquetLoaded.push(resolve))
        }

        return super.query(sql)
      }

      async close(): Promise<void> {}
    }

    duckDbWasm.connect.mockImplementation(async () => {
      connected += 1
      return new GatedConnection(connected)
    })
    duckDbWasm.terminate.mockResolvedValue(undefined)
    duckDbWasm.onInstantiate = async () => {
      instantiated += 1
      events.push(`${instantiated.toString()}: instantiate`)
    }
    vi.stubGlobal(
      'Worker',
      class {
        terminate() {}
      },
    )

    try {
      const first = createDuckDbClient()
      const second = createDuckDbClient()
      await vi.waitFor(() => {
        expect(parquetLoaded).toHaveLength(1)
      })
      // The second neither starts nor fetches while the first loads parquet.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(events).toEqual([
        '1: instantiate',
        '1: LOAD httpfs',
        '1: SET enable_http_metadata_cache=true',
        '1: LOAD parquet',
      ])

      parquetLoaded[0]?.()
      await (await first).close()
      await vi.waitFor(() => {
        expect(parquetLoaded).toHaveLength(2)
      })
      parquetLoaded[1]?.()
      const client = await second

      // Nor does a client's spatial extension while another client starts.
      const next = createDuckDbClient()
      await vi.waitFor(() => {
        expect(parquetLoaded).toHaveLength(3)
      })
      const spatial = client.loadSpatial()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(events).not.toContain('2: LOAD spatial')

      parquetLoaded[2]?.()
      await spatial
      await (await next).close()
      await client.close()

      expect(events.slice(4)).toEqual([
        '2: instantiate',
        '2: LOAD httpfs',
        '2: SET enable_http_metadata_cache=true',
        '2: LOAD parquet',
        '3: instantiate',
        '3: LOAD httpfs',
        '3: SET enable_http_metadata_cache=true',
        '3: LOAD parquet',
        '2: LOAD spatial',
      ])
    } finally {
      // A failure part way leaves no turn held for the tests after.
      for (const release of parquetLoaded) release()
      duckDbWasm.onInstantiate = null
      duckDbWasm.connect.mockReset()
      vi.unstubAllGlobals()
    }
  })

  describe('when a client fails to start', () => {
    const workers: { terminated: number }[] = []

    beforeEach(() => {
      workers.length = 0
      duckDbWasm.failing = null
      duckDbWasm.connect.mockReset()
      duckDbWasm.terminate.mockReset().mockResolvedValue(undefined)
      vi.stubGlobal(
        'Worker',
        class {
          readonly record = { terminated: 0 }

          constructor() {
            workers.push(this.record)
          }

          terminate() {
            this.record.terminated += 1
          }
        },
      )
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it.each(['construct', 'instantiate'] as const)(
      'ends the worker when the database cannot %s',
      async (step) => {
        duckDbWasm.failing = step

        await expect(createDuckDbClient()).rejects.toThrow(`${step} failed`)
        expect(workers).toHaveLength(1)
        expect(workers[0]?.terminated).toBeGreaterThan(0)
        expect(duckDbWasm.connect).not.toHaveBeenCalled()
      },
    )

    it('terminates the database when it cannot connect', async () => {
      duckDbWasm.connect.mockRejectedValue(new Error('connect failed'))

      await expect(createDuckDbClient()).rejects.toThrow('connect failed')
      expect(duckDbWasm.terminate).toHaveBeenCalledTimes(1)
      expect(workers[0]?.terminated).toBeGreaterThan(0)
    })

    it.each([
      {
        step: 'an extension does not load',
        conn: () => new ClosableConnection({ parquet: new Error('no parquet') }),
        failing: null,
        message: 'parquet extension',
      },
      {
        step: 'the version cannot be read',
        conn: () => new ClosableConnection(),
        failing: 'getVersion',
        message: 'getVersion failed',
      },
    ] as const)(
      'closes the connection and terminates the database when $step',
      async ({ conn: createConn, failing, message }) => {
        const conn = createConn()
        duckDbWasm.connect.mockResolvedValue(conn)
        duckDbWasm.failing = failing

        await expect(createDuckDbClient()).rejects.toThrow(message)
        expect(conn.closes).toBe(1)
        expect(duckDbWasm.terminate).toHaveBeenCalledTimes(1)
        expect(workers[0]?.terminated).toBeGreaterThan(0)
      },
    )

    it('keeps the step error when shutting down fails too', async () => {
      duckDbWasm.connect.mockResolvedValue(new ClosableConnection({}, true))
      duckDbWasm.failing = 'getVersion'
      duckDbWasm.terminate.mockRejectedValue(new Error('terminate failed'))

      await expect(createDuckDbClient()).rejects.toThrow('getVersion failed')
      expect(workers[0]?.terminated).toBeGreaterThan(0)
    })

    it('terminates the database on close even when the connection does not close', async () => {
      const conn = new ClosableConnection({}, true)
      duckDbWasm.connect.mockResolvedValue(conn)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      try {
        const client = await createDuckDbClient()

        await expect(client.close()).rejects.toThrow('close failed')
        expect(conn.closes).toBe(1)
        expect(duckDbWasm.terminate).toHaveBeenCalledTimes(1)
        expect(workers[0]?.terminated).toBeGreaterThan(0)
      } finally {
        warn.mockRestore()
      }
    })
  })

  it('declares non-threaded browser bundles for extension compatibility', () => {
    const bundles = getDuckDbBundles()

    expect(bundles.mvp.mainModule).toMatch(/duckdb-mvp\.wasm/)
    expect(bundles.eh?.mainWorker).toMatch(/duckdb-browser-eh\.worker\.js/)
    expect(bundles.coi).toBeUndefined()
  })
})

describe('private buckets in DuckDB queries', () => {
  const OBJECT = 'https://s3.example.test/private/run/cells.parquet'
  const PUBLIC = 'https://public.example.test/run/cells.parquet'
  let now = Date.UTC(2026, 11, 3, 12)

  beforeEach(() => {
    now = Date.UTC(2026, 11, 3, 12)
    setS3AccessClock(() => now)
    grantS3Access(
      { bucket: 'private', settings: { endpoint: 'https://s3.example.test' } },
      { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret-key' },
    )
  })

  afterEach(() => {
    resetS3Access()
  })

  // A connection whose statements run `run` with their parameters.
  function preparedConnection(run: (params: unknown[]) => Promise<unknown>) {
    const worker = { postMessage: vi.fn() }
    const urls = new DuckDbPresignedUrls(worker)
    const conn: Parameters<typeof presignPreparedQueries>[0] = {
      prepare: async () => ({
        query: (...params: unknown[]) => run(params),
      }),
    }
    presignPreparedQueries(conn, urls)
    return { worker, urls, conn }
  }

  const posted = (worker: { postMessage: ReturnType<typeof vi.fn> }) =>
    worker.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>)

  it('posts a private object’s presigned address before its query, and only when it changes', async () => {
    const { worker, conn } = preparedConnection(async () => 'rows')
    const statement = await conn.prepare('SELECT count(*) FROM read_parquet( ? )')

    await expect(statement.query(OBJECT, 5)).resolves.toBe('rows')
    await statement.query(OBJECT, 6)
    await statement.query(PUBLIC)

    const messages = posted(worker)
    expect(messages).toHaveLength(1)
    const urls = messages[0]?.explorerDuckDbUrls as Record<string, string>
    expect(Object.keys(urls)).toEqual([OBJECT])
    expect(new URL(urls[OBJECT] ?? '').searchParams.has('X-Amz-Signature')).toBe(true)

    // With four minutes left, the next query is given a new one first.
    now += 11 * 60_000
    await statement.query(OBJECT)
    expect(posted(worker)).toHaveLength(2)
  })

  it('posts where a zip folder file lies in its zip before its query (plan 1)', async () => {
    const zipUrl = 'https://example.test/runs/run_outs.zip'
    const cells = new Uint8Array(700)
    const fetcher = byteRangeFetcher(
      new Map([
        [
          zipUrl,
          zipArchive([
            { name: 'experiment.xenium', data: Uint8Array.of(1) },
            { name: 'cells.parquet', data: cells },
          ]),
        ],
      ]),
    )
    registerZipFolder(
      { url: zipUrl, root: '', directory: await readZipDirectory(zipUrl, { fetcher }) },
      fetcher,
    )

    try {
      const { worker, conn } = preparedConnection(async () => 'rows')
      const statement = await conn.prepare('SELECT count(*) FROM read_parquet( ? )')
      await statement.query(`${zipUrl}/cells.parquet`)
      await statement.query(`${zipUrl}/cells.parquet`)

      const messages = posted(worker)
      expect(messages).toHaveLength(1)
      expect(messages[0]?.explorerDuckDbUrls).toEqual({
        [`${zipUrl}/cells.parquet`]: {
          url: zipUrl,
          offset: expect.any(Number) as unknown,
          size: 700,
        },
      })
    } finally {
      clearZipFolders()
    }
  })

  it('runs a query once more when its address ended part way', async () => {
    let runs = 0
    const { worker, conn } = preparedConnection(async () => {
      runs += 1
      if (runs === 1) {
        now += 16 * 60_000
        throw new Error('HTTP 403')
      }
      return 'rows'
    })
    const statement = await conn.prepare('SELECT * FROM read_parquet( ? )')

    await expect(statement.query(OBJECT)).resolves.toBe('rows')
    expect(runs).toBe(2)
    expect(posted(worker)).toHaveLength(2)
  })

  it('passes other failures on as they are', async () => {
    const { conn } = preparedConnection(async () => {
      throw new Error('Binder Error')
    })
    const statement = await conn.prepare('SELECT nothing FROM read_parquet( ? )')

    await expect(statement.query(OBJECT)).rejects.toThrow('Binder Error')
  })

  it('clears the worker’s addresses when the credentials change', async () => {
    duckDbWasm.connect.mockResolvedValue(
      Object.assign(new ClosableConnection(), {
        prepare: async () => ({ query: async () => 'rows' }),
      }),
    )
    const workers: { posted: unknown[] }[] = []
    vi.stubGlobal(
      'Worker',
      class {
        readonly record = { posted: [] as unknown[] }
        constructor(
          readonly url: URL,
          readonly options: WorkerOptions,
        ) {
          workers.push(this.record)
        }
        postMessage(message: unknown) {
          this.record.posted.push(message)
        }
        terminate() {}
      },
    )

    try {
      const client = await createDuckDbClient()
      const statement = await client.conn.prepare('SELECT * FROM read_parquet( ? )')
      await statement.query(OBJECT)
      revokeS3Access()
      expect(workers[0]?.posted).toEqual([
        { explorerDuckDbUrls: { [OBJECT]: expect.stringContaining('X-Amz-Signature=') } },
        { explorerDuckDbUrls: null },
      ])
      await client.close()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
