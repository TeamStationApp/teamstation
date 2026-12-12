// An assessment keeps each definition's identity across renames and setup copies.
// Formulas use its letter in this rubric; stored readings always use its id.
export type RatingType = 'integer' | 'decimal' | 'text' | 'formula'

export interface RatingDefinition {
  id: string
  /** Assigned by the server and inherited only by a copied setup. */
  origin?: string
  letter: string
  name: string
  description: string
  type: RatingType
  minimum?: number | null
  maximum?: number | null
  formula?: string | null
  /** Set by the server when an open station changes before its first saved entry. */
  requiresReviewedDefinition?: true
}

// A legacy rubric has no copy history. Scope its fields to this assessment
// until a real setup copy carries this origin forward.
export function ratingOrigin(
  assessmentId: string,
  row: RatingDefinition
): string {
  return row.origin ?? 'legacy:' + JSON.stringify([assessmentId, row.id])
}

/** Identity of the station the assessor saw when entering a reading. */
export function entryDefinition(row: RatingDefinition): string {
  return JSON.stringify([
    row.id,
    row.name,
    row.description,
    row.type,
    row.minimum ?? null,
    row.maximum ?? null
  ])
}

export interface RubricProblem {
  letter: string
  field: 'letter' | 'name' | 'type' | 'minimum' | 'maximum' | 'formula'
  message: string
  token?: string
}

export interface RatingValue {
  value: number | null
  reason?: 'missing' | 'zero'
}

export function numericRating(row: RatingDefinition): boolean {
  return row.type === 'decimal' || row.type === 'integer'
}

export function validReading(
  row: RatingDefinition,
  value: number | null
): boolean {
  if (!numericRating(row)) return false
  if (value == null) return true
  const { minimum, maximum } = row
  if (
    minimum == null ||
    maximum == null ||
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    !Number.isFinite(value) ||
    !(value >= minimum && value <= maximum)
  )
    return false
  if (row.type === 'integer') return Number.isInteger(value)
  const tenths = (value - minimum) * 10
  // Decimal steps start at the minimum. Allow for binary subtraction and scaling.
  const error =
    16 *
    Number.EPSILON *
    Math.max(1, Math.abs(minimum * 10), Math.abs(value * 10))
  return Math.abs(tenths - Math.round(tenths)) <= Math.min(error, 1e-8)
}

type Operator = '+' | '-' | '*' | '/'
interface Reference {
  letter: string
}
type Instruction = number | Reference | Operator
interface Expression {
  code: Instruction[]
  references: Set<string>
}

class FormulaError extends Error {
  constructor(
    message: string,
    readonly token: string
  ) {
    super(message)
  }
}

function priority(op: Operator): number {
  return op === '*' || op === '/' ? 2 : 1
}

/** Convert infix arithmetic to a small stack program. No host-language evaluation. */
function parseFormula(source: string): Expression {
  if (!source.startsWith('='))
    throw new FormulaError('Start the formula with =.', source[0] ?? '')
  const code: Instruction[] = []
  const references = new Set<string>()
  const operators: Array<Operator | '('> = []
  const tokens = /\s+|(?:\d+(?:\.\d*)?|\.\d+)|[A-Za-z]|./gy
  tokens.lastIndex = 1
  let operand = true
  let last = '='
  let match: RegExpExecArray | null
  while ((match = tokens.exec(source)) != null) {
    const token = match[0]
    if (/^\s+$/.test(token)) continue
    last = token
    if (operand) {
      if (token === '(') {
        operators.push('(')
        continue
      }
      if (/^[A-Za-z]$/.test(token)) {
        const letter = token.toUpperCase()
        references.add(letter)
        code.push({ letter })
      } else {
        // Negative numeric constants are operands. A leading plus is an error.
        let literal = token
        if (token === '-') {
          let next = tokens.exec(source)
          while (next != null && /^\s+$/.test(next[0]))
            next = tokens.exec(source)
          if (next == null || !/^[.\d]/.test(next[0]))
            throw new FormulaError(
              'Expected a number after the minus sign.',
              token
            )
          literal += next[0]
        }
        if (!/^-?[.\d]/.test(literal) || !Number.isFinite(Number(literal)))
          throw new FormulaError(
            'Expected a rating letter, number or opening parenthesis.',
            token
          )
        code.push(Number(literal))
      }
      operand = false
    } else if (token === ')') {
      let op = operators.pop()
      while (op != null && op !== '(') {
        code.push(op)
        op = operators.pop()
      }
      if (op == null)
        throw new FormulaError(
          'Closing parenthesis has no opening parenthesis.',
          token
        )
    } else if (
      token === '+' ||
      token === '-' ||
      token === '*' ||
      token === '/'
    ) {
      let prior = operators[operators.length - 1]
      while (
        prior != null &&
        prior !== '(' &&
        priority(prior) >= priority(token)
      ) {
        code.push(prior)
        operators.pop()
        prior = operators[operators.length - 1]
      }
      operators.push(token)
      operand = true
    } else throw new FormulaError('Expected an arithmetic operator.', token)
  }
  if (operand)
    throw new FormulaError('The formula is missing an operand.', last)
  while (operators.length > 0) {
    const op = operators.pop()!
    if (op === '(')
      throw new FormulaError(
        'Opening parenthesis needs a closing parenthesis.',
        op
      )
    code.push(op)
  }
  return { code, references }
}

interface RubricOptions {
  requireNumeric?: boolean
  previous?: readonly RatingDefinition[]
}

/** Cell locations and messages for the editor, validation review and write API. */
export function validateRubric(
  rows: readonly RatingDefinition[],
  options: RubricOptions = {}
): RubricProblem[] {
  const problems: RubricProblem[] = []
  const byLetter = new Map(rows.map(row => [row.letter, row]))
  const previous = options.previous ?? []
  const priorByLetter = new Map(previous.map(row => [row.letter, row]))
  const usedIds = new Set<string>()
  const letters = new Set<string>()
  const graph = new Map<string, Set<string>>()
  const textOwner =
    rows.find(
      row =>
        row.type === 'text' &&
        previous.some(old => old.id === row.id && old.type === 'text')
    ) ?? rows.find(row => row.type === 'text')
  if (rows.length > 26)
    problems.push({
      letter: 'Z',
      field: 'letter',
      message: 'An assessment can use up to 26 rating letters.'
    })
  if (options.requireNumeric === true && !rows.some(numericRating))
    problems.push({
      letter: rows[0]?.letter ?? 'A',
      field: 'type',
      message: 'Define at least one Integer or Decimal rating before opening.'
    })
  for (const row of rows) {
    const issue = (
      field: RubricProblem['field'],
      message: string,
      token?: string
    ): void => {
      problems.push({
        letter: row.letter,
        field,
        message,
        ...(token == null ? {} : { token })
      })
    }
    if (!/^[A-Z]$/.test(row.letter) || letters.has(row.letter))
      issue('letter', 'Choose a unique letter from A to Z.')
    if (row.id.length === 0 || usedIds.has(row.id))
      issue('letter', 'Each rating needs its own identity.')
    const prior = previous.find(old => old.id === row.id)
    if (prior != null && prior.letter !== row.letter)
      issue('letter', 'A saved rating keeps its original letter.')
    usedIds.add(row.id)
    letters.add(row.letter)
    if (row.name.trim() === '') issue('name', 'Give the rating a name.')
    if (numericRating(row)) {
      for (const field of ['minimum', 'maximum'] as const) {
        if (!Number.isFinite(row[field])) issue(field, 'Enter a finite number.')
        else if (row.type === 'integer' && !Number.isInteger(row[field]))
          issue(field, 'Integer bounds must be whole numbers.')
      }
      if (
        row.minimum != null &&
        row.maximum != null &&
        row.minimum >= row.maximum
      )
        issue('maximum', 'Maximum must be greater than minimum.')
    } else if (row.type === 'text') {
      if (textOwner != null && textOwner !== row)
        issue(
          'type',
          `${textOwner.name} (${textOwner.letter}) already uses Text. Edit that row or change its type first.`
        )
    } else if (row.type === 'formula') {
      try {
        const expression = parseFormula(row.formula ?? '')
        graph.set(row.letter, expression.references)
        for (const letter of expression.references) {
          const target = byLetter.get(letter)
          if (target == null)
            issue('formula', `Unknown rating ${letter}.`, letter)
          else if (target.type === 'text')
            issue(
              'formula',
              `${row.name} references ${letter}, which uses Text.`,
              letter
            )
          else if (
            prior?.type === 'formula' &&
            priorByLetter.has(letter) &&
            priorByLetter.get(letter)?.id !== target.id &&
            parseFormula(prior.formula ?? '').references.has(letter)
          )
            issue(
              'formula',
              `Correct the reference to the former rating ${letter} before replacing it.`,
              letter
            )
        }
      } catch (error) {
        if (!(error instanceof FormulaError)) throw error
        issue('formula', error.message, error.token)
      }
    } else issue('type', 'Choose Integer, Decimal, Text or Formula.')
  }
  const visited = new Set<string>()
  function visit(letter: string, path: string[]): void {
    if (path.includes(letter)) {
      const cycle = [...path.slice(path.indexOf(letter)), letter]
      problems.push({
        letter: path[path.length - 1],
        field: 'formula',
        token: letter,
        message: `Circular rating reference: ${cycle.join(' → ')}.`
      })
      return
    }
    if (visited.has(letter)) return
    visited.add(letter)
    for (const ref of graph.get(letter) ?? []) visit(ref, [...path, letter])
  }
  for (const letter of graph.keys()) visit(letter, [])
  return problems
}

const missing: RatingValue = { value: null, reason: 'missing' }
const zeroDivisor: RatingValue = { value: null, reason: 'zero' }

function compute(
  code: Instruction[],
  read: (letter: string) => RatingValue
): RatingValue {
  const stack: RatingValue[] = []
  for (const item of code) {
    if (typeof item === 'number') stack.push({ value: item })
    else if (typeof item === 'object') stack.push(read(item.letter))
    else {
      const right = stack.pop()!
      const left = stack.pop()!
      if (left.value == null) stack.push(left)
      else if (right.value == null) stack.push(right)
      else if (item === '/' && right.value === 0) stack.push(zeroDivisor)
      else {
        let value: number
        switch (item) {
          case '+':
            value = left.value + right.value
            break
          case '-':
            value = left.value - right.value
            break
          case '*':
            value = left.value * right.value
            break
          case '/':
            value = left.value / right.value
            break
        }
        stack.push(Number.isFinite(value) ? { value } : missing)
      }
    }
  }
  return stack[0]
}

/** Compile once for a results sheet; each invocation evaluates one assessor/player. */
export function makePlayerRater(
  rows: readonly RatingDefinition[]
): (
  readings: Readonly<Record<string, number | null>>
) => Record<string, RatingValue> {
  const byLetter = new Map(rows.map(row => [row.letter, row]))
  const code = new Map<string, Instruction[]>()
  for (const row of rows) {
    if (row.type !== 'formula') continue
    try {
      code.set(row.id, parseFormula(row.formula ?? '').code)
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error
    }
  }
  return readings => {
    const values: Record<string, RatingValue> = Object.create(null)
    function read(letter: string): RatingValue {
      const row = byLetter.get(letter)
      if (row == null) return missing
      if (values[row.id] != null) return values[row.id]
      // Setup previews may reach a cycle or incomplete formula while editing.
      values[row.id] = missing
      const program = code.get(row.id)
      if (program != null) values[row.id] = compute(program, read)
      else if (
        numericRating(row) &&
        readings[row.id] != null &&
        validReading(row, readings[row.id])
      )
        values[row.id] = { value: readings[row.id] }
      return values[row.id]
    }
    for (const row of rows) if (row.type !== 'text') read(row.letter)
    return values
  }
}

export function ratePlayer(
  rows: readonly RatingDefinition[],
  readings: Readonly<Record<string, number | null>>
): Record<string, RatingValue> {
  return makePlayerRater(rows)(readings)
}
