import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { FieldSize } from '../venues'
import {
  acceptsRank,
  asFieldRanks,
  breakTies,
  effectiveRanks,
  focusOrder,
  MAX_PRIORITY_LEVELS,
  parseRank,
  priorityLevels,
  rankedFields,
  usableFields
} from './fieldRanks'

const field = (
  id: string,
  sizes: FieldSize[] = ['46/60'],
  deleted = false
): { id: string; sizes: FieldSize[]; deleted: boolean } => ({
  id,
  sizes,
  deleted
})
const FIELDS = [
  field('north'),
  field('south', ['46/60', '50/70']),
  field('big', ['60/90']),
  field('practice', []),
  field('gone', ['46/60'], true)
]
const majors = {
  settings: { fieldIds: ['gone', 'south', 'north', 'big'], fieldSize: '46/60' },
  practices: { fieldIds: ['practice', 'south', 'gone'] }
}

describe('field priorities', () => {
  it('takes numbers from 1 to 99 with at most one decimal, by field', () => {
    const ranks = { north: 1, south: 2.5, big: 98.9, far: 99, odd: 4.3 }
    expect(asFieldRanks(ranks)).deep.equals(ranks)
    expect(asFieldRanks({})).deep.equals({})
    for (const rank of [0, 0.9, 99.1, 100, 2.55, NaN, Infinity, '5', null])
      expect(() => asFieldRanks({ north: rank }), String(rank)).throws(
        TypeError,
        'Choose a priority from 1 to 99, with at most one decimal'
      )
    for (const key of ['', ' '])
      expect(() => asFieldRanks({ [key]: 5 })).throws(TypeError, 'the field')
    for (const bad of [null, undefined, 5, 'north', [5]])
      expect(() => asFieldRanks(bad)).throws(TypeError, 'field priorities')
  })

  it('lets a cell hold two digits, one point and one decimal, and reads what it holds', () => {
    for (const text of ['', '9', '99', '2.', '2.5', '.', '.5', '0'])
      expect(acceptsRank(text), text).equals(true)
    for (const text of ['100', '2.55', '2..', '2.5.', '-1', '1e1', 'x', '2,5'])
      expect(acceptsRank(text), text).equals(false)
    for (const [text, rank] of [
      ['5', 5],
      [' 2.5 ', 2.5],
      ['2.', 2],
      ['99', 99],
      ['07', 7]
    ] as const)
      expect(parseRank(text), text).equals(rank)
    for (const text of ['', '0', '.5', '0.9', '99.1', '100', '2.55', 'x'])
      expect(parseRank(text), text).equals(undefined)
  })

  it('uses for games the chosen fields of the division’s size, for practices its practice fields, none deleted', () => {
    const ids = (kind: 'games' | 'practices'): string[] =>
      usableFields(majors, FIELDS, kind).map(({ id }) => id)
    expect(ids('games')).deep.equals(['north', 'south'])
    expect(ids('practices')).deep.equals(['south', 'practice'])
    const bare = { settings: { fieldSize: '46/60' } }
    expect(usableFields(bare, FIELDS, 'games')).deep.equals([])
    expect(usableFields(bare, FIELDS, 'practices')).deep.equals([])
  })

  it('gives a table a column for each field a division chose, with a game size for games', () => {
    const juniors = {
      settings: { fieldIds: ['practice'], fieldSize: '60/90' },
      practices: { fieldIds: ['north'] }
    }
    const ids = (kind: 'games' | 'practices'): string[] =>
      rankedFields([majors, juniors], FIELDS, kind).map(({ id }) => id)
    expect(ids('games')).deep.equals(['north', 'south', 'big'])
    expect(ids('practices')).deep.equals(['north', 'south', 'practice'])
    expect(
      rankedFields([{ settings: { fieldSize: '46/60' } }], FIELDS, 'games')
    ).deep.equals([])
    expect(
      rankedFields([{ settings: { fieldSize: '46/60' } }], FIELDS, 'practices')
    ).deep.equals([])
  })

  it('gives every usable field 1 where nothing is stored, and no other field a number', () => {
    const usable = usableFields(majors, FIELDS, 'games')
    expect(effectiveRanks(undefined, usable)).deep.equals({
      north: 1,
      south: 1
    })
    expect(effectiveRanks({ south: 4.5, big: 9 }, usable)).deep.equals({
      north: 1,
      south: 4.5
    })
  })

  it('makes levels, highest first in tenths, of the numbers that compete on a field or in a division', () => {
    expect(priorityLevels([])).deep.equals([])
    expect(priorityLevels([{ north: 1, south: 1 }, { north: 1 }])).deep.equals(
      []
    )
    // 5 and 1 compete on north; 7 has nothing beside it on its field or in
    // its division.
    expect(
      priorityLevels([{ north: 5 }, { north: 1 }, { far: 7 }])
    ).deep.equals([[50], [10]])
    // One division's own fields compete with each other.
    expect(priorityLevels([{ north: 2.5, south: 2.4 }])).deep.equals([
      [25],
      [24]
    ])
  })

  it('makes at most six levels: the top five numbers, and one for all the lower ones', () => {
    const table = (count: number): Array<Record<string, number>> =>
      Array.from({ length: count }, (_, i) => ({ north: i + 1 }))
    expect(priorityLevels(table(6))).deep.equals([
      [60],
      [50],
      [40],
      [30],
      [20],
      [10]
    ])
    const levels = priorityLevels(table(20))
    expect(levels).length(MAX_PRIORITY_LEVELS)
    expect(levels.slice(0, 5)).deep.equals([[200], [190], [180], [170], [160]])
    expect(levels[5]).deep.equals(
      Array.from({ length: 15 }, (_, i) => 150 - 10 * i)
    )
  })
})

describe('the tie rule', () => {
  const column = (
    ranks: Record<string, number>
  ): Parameters<typeof breakTies>[0] => ({
    fieldName: 'Oak North',
    divisions: Object.entries(ranks).map(([name, rank]) => ({
      id: name.toLowerCase(),
      name,
      rank
    }))
  })
  const placed = (
    ranks: Record<string, number>,
    id: string,
    rank: number
  ): [Record<string, number>, string | undefined] => {
    const result = breakTies(column(ranks), { id, rank })
    return [Object.fromEntries(result.ranks), result.notice]
  }

  it('changes only the typed number when it ties nothing', () => {
    expect(placed({ Majors: 1, Minors: 4 }, 'majors', 5)).deep.equals([
      { majors: 5 },
      undefined
    ])
  })
  it('moves the division it ties 0.1 lower and says so', () => {
    expect(placed({ AA: 1, Majors: 5, Minors: 1 }, 'aa', 5)).deep.equals([
      { aa: 5, majors: 4.9 },
      'Majors moved to 4.9 on Oak North'
    ])
  })
  it('cascades through the numbers just below, naming each move', () => {
    expect(
      placed({ AA: 1, A: 4.8, Majors: 5, Minors: 4.9, AAA: 4.6 }, 'aa', 5)
    ).deep.equals([
      { aa: 5, majors: 4.9, minors: 4.8, a: 4.7 },
      'Majors moved to 4.9, Minors moved to 4.8, A moved to 4.7 on Oak North'
    ])
  })
  it('moves divisions tied with each other together, and leaves other ties alone', () => {
    expect(
      placed({ AA: 9, Majors: 5, Minors: 5, A: 1, AAA: 1 }, 'aa', 5)
    ).deep.equals([
      { aa: 5, majors: 4.9, minors: 4.9 },
      'Majors moved to 4.9, Minors moved to 4.9 on Oak North'
    ])
  })
  it('raises the typed number to the first free one where a move would go below 1', () => {
    expect(placed({ AA: 5, Majors: 1, Minors: 1 }, 'aa', 1)).deep.equals([
      { aa: 1.1 },
      'AA takes 1.1 on Oak North, the first free number'
    ])
    // 1.1 and 1.2 are taken too, and a cascade from 1.1 would reach 1.
    for (const typed of [1, 1.1, 1.2])
      expect(
        placed({ AA: 5, Majors: 1, Minors: 1.1, A: 1.2 }, 'aa', typed)
      ).deep.equals([
        { aa: 1.3 },
        'AA takes 1.3 on Oak North, the first free number'
      ])
  })
  it('stops a cascade at the lowest number, 1', () => {
    expect(placed({ AA: 5, Majors: 1.1 }, 'aa', 1.1)).deep.equals([
      { aa: 1.1, majors: 1 },
      'Majors moved to 1 on Oak North'
    ])
  })
})

it('orders a focused line highest first, equal numbers as they were', () => {
  const items = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  expect(
    focusOrder(items, { b: 4.9, c: 5, d: 4.9 }).map(({ id }) => id)
  ).deep.equals(['c', 'b', 'd', 'a'])
  expect(items[0].id).equals('a')
})
