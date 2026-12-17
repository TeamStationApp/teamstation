import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  makePlayerRater,
  ratePlayer,
  type RatingDefinition,
  validateRubric,
  validReading
} from './assessmentRubric'

function numeric(
  letter: string,
  type: 'integer' | 'decimal' = 'integer'
): RatingDefinition {
  return {
    id: 'skill-' + letter,
    letter,
    type,
    name: 'Skill ' + letter,
    description: '',
    minimum: -5,
    maximum: 5
  }
}
function formula(letter: string, expression: string): RatingDefinition {
  return { ...numeric(letter), type: 'formula', formula: expression }
}
const A = numeric('A')
const B = numeric('B', 'decimal')
const C = formula('C', '=(A+b)/2')
const note: RatingDefinition = {
  ...numeric('D'),
  type: 'text',
  name: 'Field note'
}
const scores = (
  a: number | null,
  b: number | null
): Record<string, number | null> => ({ [A.id]: a, [B.id]: b })
describe('league assessment rubric', function () {
  it('calculates each assessor separately; keeps zero distinct from an absent score', function () {
    const rate = makePlayerRater([C, B, A, note])
    expect(rate(scores(4, 3))[C.id]).deep.equals({ value: 3.5 })
    expect(rate(scores(5, 3))[C.id].value).equals(4)
    expect(rate(scores(3, 3))[C.id].value).equals(3)
    expect(rate(scores(0, 0))[C.id].value).equals(0)
    expect(rate(scores(1, null))[C.id].reason).equals('missing')
    expect(rate({})[A.id].value).equals(null)
    expect(rate({})).not.to.have.property(note.id)
  })
  it('evaluates nested formulas, left associativity, constants and operator precedence', function () {
    const expr = formula('E', '=( C * 4 - - 2 ) / 2 + .5')
    expect(validateRubric([A, B, C, expr])).deep.equals([])
    expect(ratePlayer([expr, C, B, A], scores(4, 3))[expr.id].value).equals(8.5)
    const arithmetic = formula('E', '=16/4/2 + 2*3 - 1 - .5')
    expect(ratePlayer([arithmetic], {})[arithmetic.id].value).equals(6.5)
    const huge = formula('E', '=' + '9'.repeat(200) + '*' + '9'.repeat(200))
    expect(ratePlayer([huge], {})[huge.id].value).equals(null)
  })
  it('allows absent readings to clear a station and preserves the decimal grid from its minimum', function () {
    expect(validReading(A, null)).equals(true)
    expect(validReading(A, 1.1)).equals(false)
    expect(validReading(A, 6)).equals(false)
    expect(validReading(B, NaN)).equals(false)
    expect(validReading(C, 1)).equals(false)
    expect(validReading(note, null)).equals(false)
    expect(validReading({ ...B, minimum: 0.05 }, 0.15)).equals(true)
    expect(validReading({ ...B, minimum: 0.05 }, 0.1)).equals(false)
    expect(validReading(B, -1.3)).equals(true)
    expect(validReading(B, 1.333)).equals(false)
    expect(validReading({ ...B, maximum: null }, 0)).equals(false)
  })
  it('propagates a zero divisor and keeps a missing right operand missing', function () {
    const d = formula('C', '=A/b')
    const e = formula('E', '=1+C')
    expect(ratePlayer([e, d, A, B], scores(3, 0))[e.id]).deep.equals({
      value: null,
      reason: 'zero'
    })
    expect(ratePlayer([e, d, A, B], scores(3, null))[e.id].reason).equals(
      'missing'
    )
  })
  for (const [input, token] of [
    ['a+b', 'a'],
    ['=(A+B', '('],
    ['=+A', '+'],
    ['=A+', '+'],
    ['=A+Z', 'Z'],
    ['=A+D', 'D'],
    ['=A)', ')'],
    ['=() ', ')'],
    ['=4A', 'A'],
    ['=A(B)', '('],
    ['=A%2', '%'],
    ['=.-1', '.'],
    ['=-A', '-'],
    ['=', '='],
    ['=3..1', '.1'],
    ['=1+*2', '*']
  ]) {
    it(`locates the offending token in ${input}`, function () {
      const bad = formula('E', input)
      const problems = validateRubric([A, B, note, bad])
      expect(problems).to.have.length(1)
      expect(problems[0]).to.include({ letter: 'E', field: 'formula', token })
      expect(ratePlayer([A, B, note, bad], {})[bad.id].value).equals(null)
    })
  }
  it('identifies self and indirect cycles without looping in an editing preview', function () {
    const dep = formula('E', '=C')
    for (const cyclic of [formula('C', '=C'), formula('C', '=E')]) {
      expect(
        validateRubric([A, dep, cyclic]).some(p =>
          p.message.includes('Circular')
        )
      ).equals(true)
      expect(ratePlayer([A, dep, cyclic], {})[dep.id].value).equals(null)
    }
  })
  it('identifies a referenced deleted row, type conversion or replacement and permits renaming', function () {
    const before = [A, B, C]
    expect(
      validateRubric([{ ...A, name: 'Infield' }, B, C], { previous: before })
    ).deep.equals([])
    expect(validateRubric([A, C], { previous: before })[0].token).equals('B')
    expect(
      validateRubric([A, { ...B, type: 'text' }, C], { previous: before })[0]
        .message
    ).includes('Text')
    expect(
      validateRubric([A, { ...B, id: 'other' }, C], { previous: before })[0]
        .message
    ).includes('former')
    expect(
      validateRubric([A, { ...B, letter: 'F' }], { previous: before })[0].field
    ).equals('letter')
  })
  it('preserves the existing Text row when an earlier numeric row is converted or a row is appended', function () {
    for (const candidate of [
      { ...A, type: 'text' as const },
      { ...note, letter: 'Z', id: 'new-note' }
    ]) {
      const problems = validateRubric([candidate, note], {
        previous: [A, note]
      })
      expect(problems).to.deep.equal([
        {
          letter: candidate.letter,
          field: 'type',
          message:
            'Field note (D) already uses Text. Edit that row or change its type first.'
        }
      ])
    }
    expect(validateRubric([note], { requireNumeric: true })[0].field).equals(
      'type'
    )
    expect(validateRubric([], { requireNumeric: true })[0].letter).equals('A')
    expect(validateRubric([note])).deep.equals([])
  })
  it('validates both bounds, identities, letters, names, types and the 26-row limit', function () {
    const invalid = { ...A, name: ' ', minimum: 1.2, maximum: Infinity }
    expect(validateRubric([invalid]).map(p => p.field)).deep.equals([
      'name',
      'minimum',
      'maximum'
    ])
    expect(validateRubric([{ ...A, maximum: 0, minimum: 0 }])[0].field).equals(
      'maximum'
    )
    expect(validateRubric([{ ...B, minimum: NaN }])[0].field).equals('minimum')
    expect(
      validateRubric([
        { ...A, type: 'other' } as unknown as RatingDefinition
      ])[0].field
    ).equals('type')
    expect(validateRubric([A, A]).map(p => p.field)).deep.equals([
      'letter',
      'letter'
    ])
    expect(validateRubric([{ ...A, letter: 'AA', id: '' }])).to.have.length(2)
    const rows = Array.from({ length: 26 }, (_, i) =>
      numeric(String.fromCharCode(65 + i))
    )
    expect(validateRubric(rows, { requireNumeric: true })).deep.equals([])
    expect(validateRubric([...rows, numeric('AA')])[0].message).includes('26')
  })
})
