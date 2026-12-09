// CSV for the exports, and the parser for the imports. Cell IDs, labels and gene names come from remote
// datasets and `annotationUrl=` imports, and a field that starts with `=`, `+`,
// `-`, `@`, a tab or a line break can run as a formula when the file is opened
// in a spreadsheet. Such a field gets a leading `'`, which spreadsheets read as
// text (OWASP's advice on CSV injection). Numbers are left as they are, so
// negative coordinates stay numbers. A field that already starts with `'`s
// before one of those characters gets one more, so `withoutCsvFormulaGuard`
// gives back exactly what was exported.
const FORMULA_START = /^'*[=+\-@\t\r\n]/
const GUARDED_FORMULA_START = /^'+[=+\-@\t\r\n]/
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i

// Each row ends with a line break, the last one too, as RFC 4180 allows and
// tools that read line by line expect (a11y-ui review ISS-096).
export function formatCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => `${row.map(csvField).join(',')}\n`).join('')
}

export function withCsvFormulaGuard(value: string): string {
  return FORMULA_START.test(value) && !NUMBER.test(value) ? `'${value}` : value
}

// For CSV imports: drops the `'` an export added.
export function withoutCsvFormulaGuard(field: string): string {
  return GUARDED_FORMULA_START.test(field) ? field.slice(1) : field
}

function csvField(value: string): string {
  const guarded = withCsvFormulaGuard(value)

  return /[",\n\r]/.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded
}

// RFC 4180: a `"` opens a quoted field only at its start, so `5" slide` is
// read as written, and `""` in a quoted field is one `"`. Rows of blank
// fields are dropped. Fields come back as written; an import of our own
// exports drops their formula guard with `withoutCsvFormulaGuard`.
export function parseCsvRows(
  text: string,
  delimiter = ',',
): readonly (readonly string[])[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const nextChar = text[index + 1]

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        inQuotes = false
      } else {
        field += char
      }
      continue
    }

    if (char === '"' && field.length === 0) {
      inQuotes = true
      continue
    }

    if (char === delimiter) {
      row.push(field)
      field = ''
      continue
    }

    if (char === '\n' || char === '\r') {
      if (char === '\r' && nextChar === '\n') {
        index += 1
      }

      row.push(field)
      rows.push(row)
      row = []
      field = ''
      continue
    }

    field += char
  }

  row.push(field)
  rows.push(row)

  return rows.filter((candidate) => candidate.some((value) => value.trim().length > 0))
}
