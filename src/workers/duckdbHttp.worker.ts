/// <reference lib="webworker" />

// DuckDB-WASM's worker, with an adapter for private buckets' presigned reads
// (plan 37, M2; see docs/plan/phases/37-s3-buckets.md, DuckDB-WASM spike).
// It is a classic worker, as DuckDB's is: it installs the adapter, then loads
// DuckDB's own worker script, whose address is in the worker's name
// (duckdb.ts). Vite serves a classic worker's imports as written in
// development, so this file imports nothing.
//
// DuckDB's httpfs reads a remote file with synchronous XMLHttpRequests: a HEAD
// for its size, then ranged GETs. A presigned address is signed for one
// method, and each renewal is a new address, which DuckDB would take for a
// new file and read again. So DuckDB is given the object's own address, which
// stays the same, and the adapter sends each request for it to the address
// the page signed for it (DUCKDB_URLS_MESSAGE, posted before each query that
// reads it): the HEAD as a GET of its first byte, whose Content-Range gives
// the size, and the GETs as they are. A request for any other address is sent
// unchanged. The adapter keeps no credentials and DuckDB never sees a signed
// address, so none reaches its errors or logs.
//
// A file of a zip folder (zipFolder.ts) comes the same way, as the zip's
// address with where the file starts in it and its size: each range is sent
// moved by that start, a whole read as the file's range, and DuckDB is told
// the file's size and ranges, never the zip's.
//
// DuckDB's worker compiles its WebAssembly with instantiateStreaming and no
// catch, so a fetch of it that fails left the page's instantiate() waiting
// for ever (Chromium aborts one of two workers fetching the file at once with
// ERR_CACHE_WRITE_FAILURE). The wrapper answers that INSTANTIATE request with
// the failure, as DuckDB answers a request that fails.

const DUCKDB_URLS_MESSAGE = 'explorerDuckDbUrls'

interface DuckDbWorkerScope {
  name: string
  XMLHttpRequest: typeof XMLHttpRequest
  postMessage(message: unknown, transfer: Transferable[]): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ): void
  addEventListener(
    type: 'unhandledrejection',
    listener: (event: PromiseRejectionEvent) => void,
  ): void
}

// DuckDB's messages: a request has a messageId and type, an answer the
// requestId of the request it answers.
function messageField(data: unknown, field: string): unknown {
  return typeof data === 'object' && data !== null
    ? (data as Record<string, unknown>)[field]
    : undefined
}

function failStalledStartup(scope: DuckDbWorkerScope): void {
  // The INSTANTIATE request DuckDB has not answered.
  let starting: number | null = null
  const post = scope.postMessage.bind(scope)

  scope.addEventListener('message', (event) => {
    const messageId = messageField(event.data, 'messageId')

    if (
      messageField(event.data, 'type') === 'INSTANTIATE' &&
      typeof messageId === 'number'
    ) {
      starting = messageId
    }
  })
  scope.postMessage = (message, transfer) => {
    if (
      starting !== null &&
      messageField(message, 'requestId') === starting &&
      messageField(message, 'type') !== 'INSTANTIATE_PROGRESS'
    ) {
      starting = null
    }
    post(message, transfer)
  }
  scope.addEventListener('unhandledrejection', (event) => {
    if (starting === null) return

    const reason: unknown = event.reason
    const name = messageField(reason, 'name')
    const message = messageField(reason, 'message')
    const requestId = starting
    starting = null
    event.preventDefault()
    post(
      {
        messageId: -1,
        requestId,
        type: 'ERROR',
        data: {
          name: typeof name === 'string' ? name : 'Error',
          message: typeof message === 'string' ? message : String(reason),
          stack: messageField(reason, 'stack'),
        },
      },
      [],
    )
  })
}

interface Route {
  readonly url: string
  // A zip folder file's start in the zip, and its size.
  readonly offset?: number
  readonly size?: number
}

function installPresignedReads(scope: DuckDbWorkerScope): void {
  const Native = scope.XMLHttpRequest
  // The object's address → where to read it.
  const signed = new Map<string, Route>()

  // The page's addresses come on DuckDB's own channel, just before the query
  // that reads them, so they are in place when it runs. DuckDB never sees
  // them.
  scope.addEventListener('message', (event) => {
    const data = event.data

    if (typeof data !== 'object' || data === null || !(DUCKDB_URLS_MESSAGE in data)) {
      return
    }

    event.stopImmediatePropagation()
    const urls = (data as Record<string, unknown>)[DUCKDB_URLS_MESSAGE]

    if (urls === null) {
      signed.clear()
      return
    }

    if (typeof urls !== 'object') return

    for (const [address, route] of Object.entries(urls as Record<string, unknown>)) {
      if (typeof route === 'string') {
        signed.set(address, { url: route })
      } else if (
        typeof route === 'object' &&
        route !== null &&
        typeof (route as Route).url === 'string' &&
        typeof (route as Route).offset === 'number' &&
        typeof (route as Route).size === 'number'
      ) {
        signed.set(address, route as Route)
      } else {
        signed.delete(address)
      }
    }
  })

  class PresignedXMLHttpRequest {
    private readonly request = new Native()
    private address = ''
    private sentTo: string | null = null
    private route: Route | undefined
    private head = false
    private rangeAsked = false
    // The range DuckDB asked for of a zip folder file, in the file's bytes.
    private fileRange: { readonly start: number; readonly end: number } | null = null

    open(method: string, url: string | URL, async = true): void {
      this.address = String(url)
      this.route = signed.get(this.address)
      this.sentTo = this.route?.url ?? null
      this.head = this.sentTo !== null && method.toUpperCase() === 'HEAD'
      this.request.open(this.head ? 'GET' : method, this.sentTo ?? this.address, async)
    }

    setRequestHeader(name: string, value: string): void {
      const range = name.toLowerCase() === 'range'
      if (range) this.rangeAsked = true
      // The HEAD's own Range, if any, gives way to its one byte; a zip folder
      // file's is moved to the file's place in the zip, in send.
      if (this.head) return

      if (range && this.zipped()) {
        const asked = /^bytes=(\d+)-(\d*)$/.exec(value.trim())
        const size = this.route?.size ?? 0
        const start = Number(asked?.[1] ?? 0)
        const end =
          asked?.[2] === undefined || asked[2] === '' ? size - 1 : Number(asked[2])
        this.fileRange = { start, end: Math.min(end, size - 1) }
        return
      }

      this.request.setRequestHeader(name, value)
    }

    send(body?: Document | XMLHttpRequestBodyInit | null): void {
      const offset = this.route?.offset ?? 0

      if (this.head) {
        this.request.setRequestHeader('Range', `bytes=${offset}-${offset}`)
      } else if (this.zipped()) {
        const { start, end } = this.fileRange ?? {
          start: 0,
          end: (this.route?.size ?? 0) - 1,
        }
        this.request.setRequestHeader('Range', `bytes=${offset + start}-${offset + end}`)
      }

      this.request.send(body)
    }

    private zipped(): boolean {
      return this.route?.offset !== undefined
    }

    // A signed read is not followed to another address. A synchronous request
    // follows a redirect before it can be seen, so the read fails instead.
    private redirected(): boolean {
      return (
        this.sentTo !== null &&
        this.request.responseURL !== '' &&
        this.request.responseURL !== this.sentTo
      )
    }

    get status(): number {
      if (this.redirected()) return 0
      const status = this.request.status

      if (this.head && (status === 206 || status === 200)) {
        return this.rangeAsked ? 206 : 200
      }

      // A zip folder file read whole is answered as a whole file.
      if (this.zipped() && status === 206) {
        return this.fileRange === null ? 200 : 206
      }

      return status
    }

    get statusText(): string {
      return this.head && this.status === 200 ? 'OK' : this.request.statusText
    }

    get readyState(): number {
      return this.request.readyState
    }

    // DuckDB sees the object's own address, never the signed one.
    get responseURL(): string {
      return this.sentTo === null ? this.request.responseURL : this.address
    }

    get response(): unknown {
      if (this.redirected()) return null
      return this.head ? new ArrayBuffer(0) : this.request.response
    }

    get responseText(): string {
      return this.head || this.redirected() ? '' : this.request.responseText
    }

    get responseType(): XMLHttpRequestResponseType {
      return this.request.responseType
    }

    set responseType(type: XMLHttpRequestResponseType) {
      this.request.responseType = type
    }

    get timeout(): number {
      return this.request.timeout
    }

    set timeout(milliseconds: number) {
      this.request.timeout = milliseconds
    }

    get withCredentials(): boolean {
      return this.request.withCredentials
    }

    set withCredentials(value: boolean) {
      this.request.withCredentials = value
    }

    getResponseHeader(name: string): string | null {
      if (this.redirected()) return null

      if (this.head) {
        switch (name.toLowerCase()) {
          case 'content-length':
            return this.size()
          case 'content-range':
            return null
          case 'accept-ranges':
            return this.request.getResponseHeader(name) ?? 'bytes'
        }
      }

      if (this.zipped() && name.toLowerCase() === 'content-range') {
        return this.fileContentRange()
      }

      return this.request.getResponseHeader(name)
    }

    getAllResponseHeaders(): string {
      if (this.redirected()) return ''

      const headers = this.request.getAllResponseHeaders()

      if (!this.zipped()) return headers

      // The zip's Content-Range gives way to the file's.
      const range = this.fileContentRange()
      const others = headers
        .split('\r\n')
        .filter((line) => line !== '' && !/^content-range:/i.test(line))

      return [...others, ...(range === null ? [] : [`content-range: ${range}`])]
        .map((line) => `${line}\r\n`)
        .join('')
    }

    // A zip folder file's range as DuckDB asked for it, of the file's size.
    private fileContentRange(): string | null {
      if (this.fileRange === null) return null
      return `bytes ${this.fileRange.start}-${this.fileRange.end}/${this.route?.size ?? 0}`
    }

    overrideMimeType(type: string): void {
      this.request.overrideMimeType(type)
    }

    abort(): void {
      this.request.abort()
    }

    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void {
      this.request.addEventListener(type, listener, options)
    }

    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ): void {
      this.request.removeEventListener(type, listener, options)
    }

    // The object's size, from the Content-Range of its first byte (which the
    // bucket's CORS rules must expose), or a whole reply's length.
    private size(): string | null {
      if (this.route?.size !== undefined) return String(this.route.size)

      const range = this.request.getResponseHeader('Content-Range')
      const total = range === null ? null : /\/(\d+)\s*$/.exec(range)?.[1]

      if (total !== undefined && total !== null) return total
      return this.request.status === 200
        ? this.request.getResponseHeader('Content-Length')
        : null
    }
  }

  scope.XMLHttpRequest = PresignedXMLHttpRequest as unknown as typeof XMLHttpRequest
}

const duckDbScope = self as unknown as DuckDbWorkerScope
const duckDbWorkerUrl = (JSON.parse(duckDbScope.name) as { readonly duckdb: string })
  .duckdb

installPresignedReads(duckDbScope)
failStalledStartup(duckDbScope)
importScripts(duckDbWorkerUrl)
