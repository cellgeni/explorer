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

const DUCKDB_URLS_MESSAGE = 'explorerDuckDbUrls'

interface DuckDbWorkerScope {
  name: string
  XMLHttpRequest: typeof XMLHttpRequest
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ): void
}

function installPresignedReads(scope: DuckDbWorkerScope): void {
  const Native = scope.XMLHttpRequest
  // The object's address → its current presigned GET address.
  const signed = new Map<string, string>()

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

    for (const [address, url] of Object.entries(urls as Record<string, unknown>)) {
      if (typeof url === 'string') signed.set(address, url)
      else signed.delete(address)
    }
  })

  class PresignedXMLHttpRequest {
    private readonly request = new Native()
    private address = ''
    private sentTo: string | null = null
    private head = false
    private rangeAsked = false

    open(method: string, url: string | URL, async = true): void {
      this.address = String(url)
      this.sentTo = signed.get(this.address) ?? null
      this.head = this.sentTo !== null && method.toUpperCase() === 'HEAD'
      this.request.open(this.head ? 'GET' : method, this.sentTo ?? this.address, async)
    }

    setRequestHeader(name: string, value: string): void {
      if (name.toLowerCase() === 'range') this.rangeAsked = true
      // The HEAD's own Range, if any, gives way to its one byte.
      if (!this.head) this.request.setRequestHeader(name, value)
    }

    send(body?: Document | XMLHttpRequestBodyInit | null): void {
      if (this.head) this.request.setRequestHeader('Range', 'bytes=0-0')
      this.request.send(body)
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

      return this.request.getResponseHeader(name)
    }

    getAllResponseHeaders(): string {
      return this.redirected() ? '' : this.request.getAllResponseHeaders()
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
importScripts(duckDbWorkerUrl)
