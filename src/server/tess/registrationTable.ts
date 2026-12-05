/** Read registration data for Tess without interpreting any cell as an instruction. */
export type RegistrationFormat = 'csv' | 'tsv' | 'json' | 'markdown' | 'text'
interface SourceRow {
  /** Starting source line, or the one-based index in a JSON array. */
  position: number
  cells: string[]
}

const MAX_COLUMNS = 64
const MAX_CELL = 2000
const MAX_ROWS = 10000
const MAX_PAGE_CHARS = 16000

function checked(row: SourceRow): SourceRow {
  if (
    row.cells.length > MAX_COLUMNS ||
    row.cells.some(cell => cell.length > MAX_CELL)
  )
    throw new Error(`Row ${row.position} exceeds the column or cell size limit`)
  return row
}

function jsonTable(input: string): SourceRow[] {
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch (error) {
    throw new Error(
      `Invalid JSON: ${error instanceof Error ? error.message : 'check the input'}`
    )
  }
  if (value != null && typeof value === 'object' && !Array.isArray(value)) {
    const arrays = Object.values(value).filter(Array.isArray)
    if (arrays.length === 1) value = arrays[0]
  }
  if (!Array.isArray(value) || value.length > MAX_ROWS)
    throw new Error(
      `Use a JSON array of at most ${MAX_ROWS} records, optionally inside an object`
    )
  const columns = new Set<string>()
  const records = value.map((entry: unknown, index) => {
    if (entry == null || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error(`Expected a JSON record at row ${index + 1}`)
    for (const key of Object.keys(entry)) {
      columns.add(key)
      if (columns.size > MAX_COLUMNS)
        throw new Error(`Too many columns at row ${index + 1}`)
    }
    return entry as Record<string, unknown>
  })
  const names = [...columns]
  return [
    { position: 0, cells: names },
    ...records.map((record, index) => {
      const position = index + 1
      const cells = names.map(name => {
        const cell = Object.hasOwn(record, name) ? record[name] : null
        if (cell == null) return ''
        return typeof cell === 'string' ? cell : JSON.stringify(cell)
      })
      return checked({ position, cells })
    })
  ]
}

function delimitedTable(input: string, delimiter: string): SourceRow[] {
  const records: SourceRow[] = []
  let cells: string[] = []
  let cell = ''
  let line = 1
  let position = 1
  let quoted = false
  let closed = false
  const endCell = (): void => {
    cells.push(cell)
    cell = ''
    closed = false
  }
  const endRow = (): void => {
    endCell()
    if (cells.some(value => value.trim() !== ''))
      records.push(checked({ position, cells }))
    if (records.length > MAX_ROWS + 1)
      throw new Error(`Too many rows at line ${position}`)
    cells = []
    position = line + 1
  }
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else {
        cell += ch
        if (ch === '\n' || (ch === '\r' && input[i + 1] !== '\n')) line++
      }
    } else if (ch === delimiter) endCell()
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++
      endRow()
      line++
    } else if (ch === '"' && cell === '' && !closed) quoted = true
    else if (closed || ch === '"')
      throw new Error(`Unexpected character at line ${line}`)
    else cell += ch
  }
  if (quoted)
    throw new Error(`Unclosed quoted field starting in row ${position}`)
  endRow()
  return records
}

function lineTable(input: string, markdown: boolean): SourceRow[] {
  const result: SourceRow[] = []
  for (const [index, line] of input.split(/\r\n|\r|\n/).entries()) {
    if (line.trim() === '') continue
    const cells = markdown
      ? line
          .trim()
          .replace(/^\|/, '')
          .replace(/(?<!\\)\|$/, '')
          .split(/(?<!\\)\|/)
          .map(cell => cell.replace(/\\\|/g, '|').trim())
      : [line.trim()]
    if (
      markdown &&
      result.length === 1 &&
      cells.every(value => /^:?-{3,}:?$/.test(value))
    )
      continue
    result.push(checked({ position: index + 1, cells }))
    if (result.length > MAX_ROWS + Number(markdown))
      throw new Error(`Too many rows at line ${index + 1}`)
  }
  return result
}

export function registrationPage(
  input: string,
  offset = 0,
  limit = 30,
  format?: RegistrationFormat
): {
  format: RegistrationFormat
  columns: string[]
  rows: SourceRow[]
  total: number
  nextOffset: number | null
} {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    throw new Error('Use a nonnegative row offset and a page size from 1 to 50')
  if (Buffer.byteLength(input) > 1024 * 1024)
    throw new Error('Registration text exceeds 1 MB')
  const content = input.replace(/^\uFEFF/, '')
  const first = content.trimStart().split(/[\r\n]/, 1)[0]
  const detected =
    format ??
    (/^[[{]/.test(first)
      ? 'json'
      : first.includes('\t')
        ? 'tsv'
        : first.includes('|')
          ? 'markdown'
          : first.includes(',')
            ? 'csv'
            : 'text')
  const table =
    detected === 'json'
      ? jsonTable(content)
      : detected === 'csv' || detected === 'tsv'
        ? delimitedTable(content, detected === 'csv' ? ',' : '\t')
        : lineTable(content, detected === 'markdown')
  const columns =
    detected === 'text'
      ? ['Text']
      : checked(table.shift() ?? { position: 0, cells: [] }).cells
  if (
    (detected === 'text' && table.length === 0) ||
    columns.join('').trim() === ''
  )
    throw new Error('No column names found')
  const rows: SourceRow[] = []
  // Reserve the larger possible cursor before adding rows, including separators.
  const envelope = {
    format: detected,
    columns,
    rows,
    total: table.length,
    nextOffset: null
  }
  const emptyChars =
    JSON.stringify(envelope).length +
    Math.max(0, String(table.length).length - 4)
  if (emptyChars > MAX_PAGE_CHARS)
    throw new Error('Column headers are too large to preview')
  let chars = emptyChars
  for (const row of table.slice(offset, offset + limit)) {
    if (row.cells.length !== columns.length)
      throw new Error(
        `Expected ${columns.length} columns at row ${row.position}, received ${row.cells.length}`
      )
    const length = JSON.stringify(row).length
    if (emptyChars + length > MAX_PAGE_CHARS)
      throw new Error(`Row ${row.position} is too large to preview`)
    const added = length + (rows.length === 0 ? 0 : 1)
    if (chars + added > MAX_PAGE_CHARS) break
    chars += added
    rows.push(row)
  }
  const next = offset + rows.length
  return {
    format: detected,
    columns,
    rows,
    total: table.length,
    nextOffset: next < table.length ? next : null
  }
}
