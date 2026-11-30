// Streams a CSV's rows from a response body without holding its text as one
// string: a browser string holds about 512 MB, and CosMx count matrices
// inflate to several GB. The body is gunzipped when its first bytes are the
// gzip magic number, decoded in chunks, and split into rows; a row's fields
// are read in place, so a dense matrix's zeros make no strings.
//
// Gzip is inflated with fflate rather than DecompressionStream: R's
// data.table writes a gzip member per chunk of rows (2,409 in BIA
// S-BIAD4174's count matrix), and Chromium's DecompressionStream stops after
// the first member ("Junk found after end of compressed data").

import { Gunzip } from 'fflate'
//
// Fields follow RFC 4180 quoting, except that a quoted field may not hold a
// line break: every row ends at the first line break, as in the exports this
// reads.

export class CsvStreamError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CsvStreamError'
  }
}

export interface CsvFields {
  // How many fields the row has: the header's count.
  readonly count: number
  // The field as written, without surrounding quotes.
  text(column: number): string
  // The field as a number; empty fields are 0. Throws when it is not one.
  number(column: number): number
  // The field as a number, NaN when empty or R's `NA`, or null when it is
  // not a number.
  optionalNumber(column: number): number | null
}

export interface CsvStreamOptions {
  // The file's name in messages.
  readonly label: string
  readonly signal?: AbortSignal
  // Stops the read once this much text has been read; `tooLarge` makes the
  // error.
  readonly maxBytes?: number
  readonly tooLarge?: (bytesRead: number) => Error
  // Text bytes read so far, after inflating, each time a chunk arrives.
  readonly onBytes?: (bytesRead: number) => void
}

export interface CsvStreamResult {
  readonly rows: number
  // Text bytes read, after inflating.
  readonly bytes: number
}

const COMMA = 0x2c
const QUOTE = 0x22
const CARRIAGE_RETURN = 0x0d
const BYTE_ORDER_MARK = 0xfeff
const DIGIT_ZERO = 0x30
const DIGIT_NINE = 0x39

// Calls `onHeader` with the header's names (trimmed, unquoted), then `onRow`
// for each data row. Blank lines are skipped; a row whose field count differs
// from the header's is an error.
export async function streamCsvRows(
  body: ReadableStream<Uint8Array>,
  onHeader: (names: readonly string[]) => void,
  onRow: (fields: CsvFields, row: number) => void,
  options: CsvStreamOptions,
): Promise<CsvStreamResult> {
  const { label, signal } = options
  const reader = (await gunzipWhenGzip(body)).getReader()
  const decoder = new TextDecoder()
  const parser = new CsvLineParser(label, onHeader, onRow)
  let carry = ''
  let bytes = 0

  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()

      if (done) {
        break
      }

      bytes += value.byteLength

      if (options.maxBytes !== undefined && bytes > options.maxBytes) {
        throw (
          options.tooLarge?.(bytes) ??
          new CsvStreamError(`${label} is larger than the browser load limit.`)
        )
      }

      options.onBytes?.(bytes)
      const text = carry + decoder.decode(value, { stream: true })
      const lastBreak = text.lastIndexOf('\n')

      if (lastBreak < 0) {
        carry = text
        continue
      }

      parser.lines(text, lastBreak + 1)
      carry = text.slice(lastBreak + 1)
    }

    const rest = carry + decoder.decode()
    parser.lines(rest, rest.length)
  } catch (error) {
    await reader.cancel(error).catch(() => undefined)
    throw error
  }

  if (!parser.hasHeader) {
    throw new CsvStreamError(`${label} is empty.`)
  }

  return { rows: parser.rows, bytes }
}

// The body, inflated when its first bytes are gzip's, whatever the URL says.
export async function gunzipWhenGzip(
  body: ReadableStream<Uint8Array>,
): Promise<ReadableStream<Uint8Array>> {
  const reader = body.getReader()
  let head: Uint8Array = new Uint8Array(0)

  // Two bytes tell gzip; a first chunk may hold fewer.
  while (head.byteLength < 2) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    head = head.byteLength === 0 ? value : concatBytes(head, value)
  }

  const replayed = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.byteLength > 0) {
        controller.enqueue(head)
      }
    },
    async pull(controller) {
      const { done, value } = await reader.read()

      if (done) {
        controller.close()
      } else {
        controller.enqueue(value)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })

  return head[0] === 0x1f && head[1] === 0x8b
    ? replayed.pipeThrough(gunzipStream())
    : replayed
}

// Inflates every gzip member, one after another.
function gunzipStream(): TransformStream<Uint8Array, Uint8Array> {
  let gunzip: Gunzip | null = null

  return new TransformStream({
    start(controller) {
      gunzip = new Gunzip((chunk) => {
        controller.enqueue(chunk)
      })
    },
    transform(chunk) {
      gunzip?.push(chunk)
    },
    flush() {
      gunzip?.push(new Uint8Array(0), true)
    },
  })
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const joined = new Uint8Array(left.byteLength + right.byteLength)
  joined.set(left)
  joined.set(right, left.byteLength)
  return joined
}

class CsvLineParser {
  rows = 0
  private header: readonly string[] | null = null
  private starts = new Int32Array(0)
  private ends = new Int32Array(0)
  // The text the current row's field offsets point into.
  private text = ''
  private readonly fields: CsvFields

  constructor(
    private readonly label: string,
    private readonly onHeader: (names: readonly string[]) => void,
    private readonly onRow: (fields: CsvFields, row: number) => void,
  ) {
    const count = () => this.starts.length
    this.fields = {
      get count() {
        return count()
      },
      text: (column) => this.fieldText(column),
      number: (column) => this.fieldNumber(column),
      optionalNumber: (column) => this.fieldOptionalNumber(column),
    }
  }

  get hasHeader(): boolean {
    return this.header !== null
  }

  // Parses the rows in `text` before `end`, which is at a row's start.
  lines(text: string, end: number): void {
    this.text = text
    let position = 0
    // The first quote at or after `position`, or `end`: rows before it are
    // split at every comma.
    let nextQuote = -1

    while (position < end) {
      let lineEnd = text.indexOf('\n', position)

      if (lineEnd < 0 || lineEnd > end) {
        lineEnd = end
      }

      const next = lineEnd + 1
      const contentEnd =
        lineEnd > position && text.charCodeAt(lineEnd - 1) === CARRIAGE_RETURN
          ? lineEnd - 1
          : lineEnd

      if (contentEnd === position) {
        position = next
        continue
      }

      if (this.header === null) {
        this.readHeader(text, position, contentEnd)
        position = next
        continue
      }

      if (nextQuote < position) {
        const quote = text.indexOf('"', position)
        nextQuote = quote < 0 || quote > end ? end : quote
      }

      const count =
        nextQuote >= contentEnd
          ? this.splitPlain(text, position, contentEnd)
          : this.splitQuoted(text, position, contentEnd)

      if (count !== this.starts.length) {
        throw new CsvStreamError(
          `${this.label} row ${(this.rows + 1).toLocaleString()} has ${count.toLocaleString()} fields; the header has ${this.starts.length.toLocaleString()}.`,
        )
      }

      this.onRow(this.fields, this.rows)
      this.rows += 1
      position = next
    }
  }

  private readHeader(text: string, start: number, end: number): void {
    const from = text.charCodeAt(start) === BYTE_ORDER_MARK ? start + 1 : start
    const columns = this.splitQuoted(text, from, end, true)
    const names: string[] = []

    for (let column = 0; column < columns; column += 1) {
      const name = this.fieldText(column).trim()
      // A quoted name after a space.
      names.push(
        name.length >= 2 && name.startsWith('"') && name.endsWith('"')
          ? name.slice(1, -1).replaceAll('""', '"')
          : name,
      )
    }

    this.header = names
    this.onHeader(names)
  }

  // Fields of a row with no quotes; returns how many there are.
  private splitPlain(text: string, start: number, end: number): number {
    const { starts, ends } = this
    const capacity = starts.length
    let column = 0
    let fieldStart = start

    for (let index = start; index < end; index += 1) {
      if (text.charCodeAt(index) !== COMMA) {
        continue
      }

      if (column < capacity) {
        starts[column] = fieldStart
        ends[column] = index
      }

      column += 1
      fieldStart = index + 1
    }

    if (column < capacity) {
      starts[column] = fieldStart
      ends[column] = end
    }

    return column + 1
  }

  // Fields of a row with quotes; a quoted field's offsets include its quotes.
  // `grow` sizes the offsets to the row (the header).
  private splitQuoted(text: string, start: number, end: number, grow = false): number {
    if (grow) {
      // The header sets the row width: count its fields, then size the
      // offsets to them.
      const count = this.splitQuoted(text, start, end)
      this.starts = new Int32Array(count)
      this.ends = new Int32Array(count)
      this.splitQuoted(text, start, end)
      return count
    }

    const { starts, ends } = this
    const capacity = starts.length
    let column = 0
    let index = start

    for (;;) {
      const fieldStart = index
      let fieldEnd = -1

      if (text.charCodeAt(index) === QUOTE) {
        index = this.closingQuote(text, index + 1, end) + 1
        fieldEnd = index
      }

      while (index < end && text.charCodeAt(index) !== COMMA) {
        index += 1
      }

      if (column < capacity) {
        starts[column] = fieldStart
        ends[column] = fieldEnd < 0 ? index : fieldEnd
      }

      column += 1

      if (index >= end) {
        return column
      }

      index += 1
    }
  }

  private closingQuote(text: string, from: number, end: number): number {
    let index = from

    for (;;) {
      const quote = text.indexOf('"', index)

      if (quote < 0 || quote >= end) {
        throw new CsvStreamError(
          `${this.label} ${this.header === null ? 'header' : `row ${(this.rows + 1).toLocaleString()}`} has a quoted field with no closing quote on its line.`,
        )
      }

      if (text.charCodeAt(quote + 1) !== QUOTE) {
        return quote
      }

      index = quote + 2
    }
  }

  private fieldText(column: number): string {
    const start = this.starts[column] ?? 0
    const end = this.ends[column] ?? start
    const { text } = this

    if (end - start >= 2 && text.charCodeAt(start) === QUOTE) {
      const inner = text.slice(start + 1, end - 1)
      return inner.includes('""') ? inner.replaceAll('""', '"') : inner
    }

    return text.slice(start, end)
  }

  private fieldNumber(column: number): number {
    const start = this.starts[column] ?? 0
    const end = this.ends[column] ?? start
    const { text } = this

    if (end === start) {
      return 0
    }

    // Most fields of a dense count matrix are a few digits.
    if (end - start <= 9) {
      let value = 0
      let index = start

      for (; index < end; index += 1) {
        const code = text.charCodeAt(index)

        if (code < DIGIT_ZERO || code > DIGIT_NINE) {
          break
        }

        value = value * 10 + (code - DIGIT_ZERO)
      }

      if (index === end) {
        return value
      }
    }

    const written = this.fieldText(column)
    const value = Number(written)

    if (!Number.isFinite(value) || written.trim().length === 0) {
      throw new CsvStreamError(
        `${this.label} row ${(this.rows + 1).toLocaleString()} has a value that is not a number (${JSON.stringify(written)}).`,
      )
    }

    return value
  }

  private fieldOptionalNumber(column: number): number | null {
    const written = this.fieldText(column).trim()

    if (written.length === 0 || isMissing(written)) {
      return Number.NaN
    }

    const value = Number(written)
    return Number.isNaN(value) ? null : value
  }
}

// R writes a missing value as NA; pandas as an empty field or NaN.
export function isMissing(written: string): boolean {
  return written === 'NA' || written === 'NaN' || written === 'nan'
}
