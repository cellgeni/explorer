import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { CsvStreamError, streamCsvRows, type CsvFields } from './csvRowStream'

// A body that delivers `bytes` in chunks of `size`, so rows and multi-byte
// characters fall across chunk boundaries.
function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let offset = 0

  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close()
        return
      }

      controller.enqueue(bytes.slice(offset, offset + size))
      offset += size
    },
  })
}

async function readAll(
  text: string | Uint8Array,
  read: (fields: CsvFields) => unknown,
  chunkSize = 7,
): Promise<{ header: readonly string[]; rows: unknown[] }> {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text
  let header: readonly string[] = []
  const rows: unknown[] = []
  await streamCsvRows(
    chunked(bytes, chunkSize),
    (names) => {
      header = names
    },
    (fields) => {
      rows.push(read(fields))
    },
    { label: 'test.csv' },
  )

  return { header, rows }
}

describe('streamCsvRows', () => {
  it('reads rows across chunk boundaries, with quotes, CRLF and a BOM', async () => {
    const byteOrderMark = String.fromCharCode(0xfeff)
    const text = `${byteOrderMark}"fov", "name" ,value\r\n"1","a, ""b""",2.5\r\n\r\n2,é,0\r\n3,c,17`
    const { header, rows } = await readAll(text, (fields) => [
      fields.number(0),
      fields.text(1),
      fields.number(2),
    ])

    expect(header).toEqual(['fov', 'name', 'value'])
    expect(rows).toEqual([
      [1, 'a, "b"', 2.5],
      [2, 'é', 0],
      [3, 'c', 17],
    ])
  })

  it('reads every chunk size alike', async () => {
    const lines = ['a,b,c']

    for (let row = 0; row < 50; row += 1) {
      lines.push(`${row},"${row % 3 === 0 ? 'x,y' : 'z'}",${row * 1.5}`)
    }

    const text = lines.join('\n')
    const expected = await readAll(text, (fields) => fields.text(1), text.length)

    for (const size of [1, 2, 3, 64]) {
      expect(await readAll(text, (fields) => fields.text(1), size)).toEqual(expected)
    }
  })

  it('reads empty and missing values', async () => {
    const { rows } = await readAll('a,b,c,d\n,NA,x,1e3\n', (fields) => [
      fields.number(0),
      fields.optionalNumber(1),
      fields.optionalNumber(2),
      fields.optionalNumber(3),
    ])

    expect(rows).toEqual([[0, Number.NaN, null, 1000]])
  })

  it('inflates a gzipped body, whatever its name', async () => {
    const { rows } = await readAll(gzipSync('n\n1\n2\n'), (fields) => fields.number(0), 5)

    expect(rows).toEqual([1, 2])
  })

  it('inflates every member of a gzip written in parts, as data.table writes it', async () => {
    const lines = Array.from({ length: 400 }, (_, row) => `${row},${'x'.repeat(row % 7)}`)
    const members = [
      gzipSync('n,s\n'),
      gzipSync(`${lines.slice(0, 150).join('\n')}\n`),
      gzipSync(`${lines.slice(150).join('\n')}\n`),
    ]
    const bytes = new Uint8Array(members.reduce((sum, member) => sum + member.length, 0))
    let offset = 0

    for (const member of members) {
      bytes.set(member, offset)
      offset += member.length
    }

    for (const size of [3, 1000]) {
      const { rows } = await readAll(bytes, (fields) => fields.number(0), size)
      expect(rows).toEqual(Array.from({ length: 400 }, (_, row) => row))
    }

    await expect(
      readAll(bytes.subarray(0, bytes.length - 20), () => null),
    ).rejects.toThrow()
  })

  it('reports rows of the wrong width and values that are not numbers', async () => {
    await expect(readAll('a,b\n1,2\n3\n', () => null)).rejects.toThrow(
      'test.csv row 2 has 1 fields; the header has 2.',
    )
    await expect(readAll('a,b\n1,x\n', (fields) => fields.number(1))).rejects.toThrow(
      'test.csv row 1 has a value that is not a number ("x").',
    )
    await expect(readAll('a\n"open\n', () => null)).rejects.toBeInstanceOf(CsvStreamError)
    await expect(readAll('', () => null)).rejects.toThrow('test.csv is empty.')
  })

  it('stops past its byte limit', async () => {
    const tooLarge = new Error('too large')
    const body = chunked(new TextEncoder().encode('a\n1\n2\n3\n4\n'), 4)

    await expect(
      streamCsvRows(
        body,
        () => undefined,
        () => undefined,
        { label: 'test.csv', maxBytes: 6, tooLarge: () => tooLarge },
      ),
    ).rejects.toBe(tooLarge)
  })
})
