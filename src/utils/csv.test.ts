import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  formatCsv,
  parseCsvRows,
  withCsvFormulaGuard,
  withoutCsvFormulaGuard,
} from './csv'

describe('formatCsv', () => {
  it('quotes fields with commas, quotes and line breaks', () => {
    expect(formatCsv([['a,b', 'say "hi"', 'one\ntwo', 'plain']])).toBe(
      '"a,b","say ""hi""","one\ntwo",plain\n',
    )
  })

  // a11y-ui review ISS-096: every row, the last too, ends with a line break.
  it('ends every row with a line break', () => {
    expect(formatCsv([['a'], ['b']])).toBe('a\nb\n')
    expect(formatCsv([])).toBe('')
  })

  it('makes fields that a spreadsheet would run as formulas text', () => {
    expect(
      formatCsv([
        ['=HYPERLINK("https://example.org","x")', '+1+1', '-2+3', '@SUM(A1)', '\tx'],
      ]),
    ).toBe(`"'=HYPERLINK(""https://example.org"",""x"")",'+1+1,'-2+3,'@SUM(A1),'\tx\n`)
    expect(formatCsv([['\r=1', '\n=1']])).toBe(`"'\r=1","'\n=1"\n`)
  })

  it('leaves numbers, including negative ones, as numbers', () => {
    expect(formatCsv([['-12.5', '+3', '-1e-7', '-.5', '4.', '0']])).toBe(
      '-12.5,+3,-1e-7,-.5,4.,0\n',
    )
  })

  it('marks a lone sign or a value already starting with a quote', () => {
    expect(formatCsv([['-', "'=1", "'x", 'a=b']])).toBe(`'-,''=1,'x,a=b\n`)
  })
})

describe('withoutCsvFormulaGuard', () => {
  it('drops the quote an export adds and nothing else', () => {
    expect(withoutCsvFormulaGuard("'=1+1")).toBe('=1+1')
    expect(withoutCsvFormulaGuard("''=1")).toBe("'=1")
    expect(withoutCsvFormulaGuard("'x")).toBe("'x")
    expect(withoutCsvFormulaGuard('-12.5')).toBe('-12.5')
  })

  it('gives back any exported value (property)', () => {
    fc.assert(
      fc.property(
        fc.string({
          unit: fc.constantFrom("'", '=', '+', '-', '@', '\t', '1', '.', 'e', 'x'),
        }),
        (value) => withoutCsvFormulaGuard(withCsvFormulaGuard(value)) === value,
      ),
    )
    fc.assert(
      fc.property(
        fc.string(),
        (value) => withoutCsvFormulaGuard(withCsvFormulaGuard(value)) === value,
      ),
    )
  })
})

describe('parseCsvRows', () => {
  it('reads quoted fields with delimiters, quotes and line breaks', () => {
    expect(parseCsvRows('id,label\r\na,"b, ""c""\nd"\n')).toEqual([
      ['id', 'label'],
      ['a', 'b, "c"\nd'],
    ])
  })

  // RFC 4180: only a quote at a field's start opens a quoted field.
  it('reads a quote inside an unquoted field as written', () => {
    expect(parseCsvRows('label,count\n5" slide,2')).toEqual([
      ['label', 'count'],
      ['5" slide', '2'],
    ])
  })

  it('splits on the delimiter given, and drops rows of blank fields', () => {
    expect(parseCsvRows('id\tlabel\n\n \t \na\tb,c\n', '\t')).toEqual([
      ['id', 'label'],
      ['a', 'b,c'],
    ])
  })

  it('reads back what formatCsv writes (property)', () => {
    const field = fc.string({
      unit: fc.constantFrom('a', ',', '"', '\n', '\r', ' ', '='),
    })

    fc.assert(
      fc.property(
        fc.array(fc.array(field, { minLength: 2, maxLength: 4 }), { maxLength: 5 }),
        (rows) => {
          // Blank rows go; an exported `'\r` is not blank until its guard goes.
          const blank = (row: readonly string[]) =>
            row.every((value) => value.trim() === '')
          const read = parseCsvRows(formatCsv(rows)).map((row) =>
            row.map(withoutCsvFormulaGuard),
          )

          expect(read.filter((row) => !blank(row))).toEqual(
            rows.filter((row) => !blank(row)),
          )
        },
      ),
    )
  })
})
