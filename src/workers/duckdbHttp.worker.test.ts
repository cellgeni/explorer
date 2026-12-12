import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

// The wrapper is a classic worker script, so it is run here as a worker runs
// it: in a scope of its own, with DuckDB's script loaded by importScripts.

const KEY = 'https://s3.example.test/private/run/cells.parquet'
const SIGNED = `${KEY}?X-Amz-Signature=abc`

interface Sent {
  method: string
  url: string
  headers: Record<string, string>
}

// A host answering with a 206 for a Range and the object's size in
// Content-Range, as a bucket that exposes it does.
function nativeXhr(sent: Sent[], options: { redirectTo?: string } = {}) {
  return class {
    status = 0
    statusText = ''
    readyState = 0
    responseType = ''
    responseURL = ''
    response: unknown = null
    responseText = ''
    timeout = 0
    withCredentials = false
    private request: Sent = { method: '', url: '', headers: {} }
    open(method: string, url: string) {
      this.request = { method, url, headers: {} }
    }
    setRequestHeader(name: string, value: string) {
      this.request.headers[name] = value
    }
    send() {
      sent.push(this.request)
      this.responseURL = options.redirectTo ?? this.request.url
      this.status = this.request.headers.Range === undefined ? 200 : 206
      this.response = new ArrayBuffer(this.status === 206 ? 1 : 10)
    }
    getResponseHeader(name: string) {
      return name === 'Content-Range' && this.status === 206 ? 'bytes 0-0/4242' : null
    }
    getAllResponseHeaders() {
      return ''
    }
    overrideMimeType() {}
    abort() {}
    addEventListener() {}
    removeEventListener() {}
  }
}

function runWrapper(options: { redirectTo?: string } = {}) {
  const source = ts.transpileModule(
    readFileSync(join('src', 'workers', 'duckdbHttp.worker.ts'), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
  ).outputText
  const sent: Sent[] = []
  // What the worker posts to the page.
  const posted: unknown[] = []
  const scope = Object.assign(new EventTarget(), {
    name: JSON.stringify({ duckdb: 'https://app.test/duckdb-browser-eh.worker.js' }),
    XMLHttpRequest: nativeXhr(sent, options) as unknown as typeof XMLHttpRequest,
    postMessage: (message: unknown, transfer: Transferable[]) => {
      expect(transfer).toEqual([])
      posted.push(message)
    },
  })
  const importScripts = vi.fn()

  runInNewContext(source, { self: scope, importScripts, JSON, Map, Object, ArrayBuffer })

  // What DuckDB's own handler, set up after the wrapper's, is given.
  const duckDbSaw: unknown[] = []
  scope.addEventListener('message', (event) => {
    duckDbSaw.push((event as MessageEvent).data)
  })
  const post = (data: unknown) => {
    scope.dispatchEvent(Object.assign(new Event('message'), { data }))
  }

  // A promise DuckDB's code left without a catch.
  const reject = (reason: unknown) => {
    const event = Object.assign(new Event('unhandledrejection', { cancelable: true }), {
      reason,
    })
    scope.dispatchEvent(event)
    return event
  }

  return { scope, sent, importScripts, duckDbSaw, post, posted, reject }
}

describe('the DuckDB worker wrapper', () => {
  it('answers a start whose WebAssembly fetch failed with the failure', () => {
    const { scope, post, posted, reject } = runWrapper()
    post({ messageId: 7, type: 'INSTANTIATE', data: [] })
    // Progress is not an answer.
    scope.postMessage({ requestId: 7, type: 'INSTANTIATE_PROGRESS', data: {} }, [])

    const event = reject(
      new TypeError(
        'WebAssembly compilation aborted: Network error: Failed to read from a ReadableStream.',
      ),
    )

    expect(posted.at(-1)).toMatchObject({
      requestId: 7,
      type: 'ERROR',
      data: {
        name: 'TypeError',
        message:
          'WebAssembly compilation aborted: Network error: Failed to read from a ReadableStream.',
      },
    })
    expect(event.defaultPrevented).toBe(true)

    // Answered once.
    reject(new Error('later'))
    expect(posted).toHaveLength(2)
  })

  it('leaves rejections alone once DuckDB has answered its start', () => {
    const { scope, post, posted, reject } = runWrapper()
    post({ messageId: 3, type: 'INSTANTIATE', data: [] })
    scope.postMessage({ messageId: 0, requestId: 3, type: 'OK', data: null }, [])

    const event = reject(new Error('unrelated'))

    expect(posted).toEqual([{ messageId: 0, requestId: 3, type: 'OK', data: null }])
    expect(event.defaultPrevented).toBe(false)
  })

  it('loads DuckDB’s worker script from the address in its name', () => {
    const { importScripts } = runWrapper()
    expect(importScripts).toHaveBeenCalledWith(
      'https://app.test/duckdb-browser-eh.worker.js',
    )
  })

  it('reads a zip folder file from its range of the zip (plan 1)', () => {
    const { scope, sent, post } = runWrapper()
    const file = 'https://data.test/run_outs.zip/cells.parquet'
    const zip = 'https://data.test/run_outs.zip'
    post({ explorerDuckDbUrls: { [file]: { url: zip, offset: 1000, size: 500 } } })

    // The HEAD gives the file's size.
    const head = new scope.XMLHttpRequest()
    head.open('HEAD', file, false)
    head.send()
    expect(sent.at(-1)).toEqual({
      method: 'GET',
      url: zip,
      headers: { Range: 'bytes=1000-1000' },
    })
    expect(head.status).toBe(200)
    expect(head.getResponseHeader('Content-Length')).toBe('500')
    expect(head.responseURL).toBe(file)

    // A range of the file, moved to its place in the zip, answered as the
    // file's.
    const get = new scope.XMLHttpRequest()
    get.open('GET', file, false)
    get.setRequestHeader('Range', 'bytes=100-199')
    get.send()
    expect(sent.at(-1)).toEqual({
      method: 'GET',
      url: zip,
      headers: { Range: 'bytes=1100-1199' },
    })
    expect(get.status).toBe(206)
    expect(get.getResponseHeader('Content-Range')).toBe('bytes 100-199/500')
    expect(get.getAllResponseHeaders()).toBe('content-range: bytes 100-199/500\r\n')

    // A read past the end stops at the file's last byte, and a whole read is
    // the file's range, answered as a whole file.
    const tail = new scope.XMLHttpRequest()
    tail.open('GET', file, false)
    tail.setRequestHeader('Range', 'bytes=400-')
    tail.send()
    expect(sent.at(-1)?.headers).toEqual({ Range: 'bytes=1400-1499' })
    const whole = new scope.XMLHttpRequest()
    whole.open('GET', file, false)
    whole.send()
    expect(sent.at(-1)?.headers).toEqual({ Range: 'bytes=1000-1499' })
    expect(whole.status).toBe(200)
    expect(whole.getResponseHeader('Content-Range')).toBeNull()
  })

  it('sends DuckDB’s reads of a private object to its presigned address', () => {
    const { scope, sent, duckDbSaw, post } = runWrapper()
    post({ explorerDuckDbUrls: { [KEY]: SIGNED } })
    expect(duckDbSaw).toEqual([])

    // The HEAD, as a GET of the first byte that DuckDB sees as a HEAD.
    const head = new scope.XMLHttpRequest()
    head.open('HEAD', KEY, false)
    head.send()
    expect(sent.at(-1)).toEqual({
      method: 'GET',
      url: SIGNED,
      headers: { Range: 'bytes=0-0' },
    })
    expect(head.status).toBe(200)
    expect(head.getResponseHeader('Content-Length')).toBe('4242')
    expect(head.getResponseHeader('Content-Range')).toBeNull()
    expect(head.responseURL).toBe(KEY)

    // A ranged GET as it is.
    const get = new scope.XMLHttpRequest()
    get.open('GET', KEY, false)
    get.setRequestHeader('Range', 'bytes=100-199')
    get.send()
    expect(sent.at(-1)).toEqual({
      method: 'GET',
      url: SIGNED,
      headers: { Range: 'bytes=100-199' },
    })
    expect(get.status).toBe(206)
    expect(get.responseURL).toBe(KEY)
  })

  it('sends other reads unchanged, and forgets the addresses when told', () => {
    const { scope, sent, post } = runWrapper()
    const other = new scope.XMLHttpRequest()
    other.open('HEAD', 'https://public.example.test/cells.parquet', false)
    other.send()
    expect(sent.at(-1)).toEqual({
      method: 'HEAD',
      url: 'https://public.example.test/cells.parquet',
      headers: {},
    })

    post({ explorerDuckDbUrls: { [KEY]: SIGNED } })
    post({ explorerDuckDbUrls: null })
    const unsigned = new scope.XMLHttpRequest()
    unsigned.open('GET', KEY, false)
    unsigned.send()
    expect(sent.at(-1)?.url).toBe(KEY)
  })

  it('fails a signed read that was redirected', () => {
    const { scope, post } = runWrapper({ redirectTo: 'https://elsewhere.test/x' })
    post({ explorerDuckDbUrls: { [KEY]: SIGNED } })
    const get = new scope.XMLHttpRequest()
    get.open('GET', KEY, false)
    get.send()
    expect(get.status).toBe(0)
    expect(get.response).toBeNull()
  })
})
