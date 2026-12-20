import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  answeredUmpireSort,
  DEFAULT_UMPIRE_SORT,
  isUmpireSortKey,
  parseUmpireSort,
  parseUmpireSortArray,
  routeUmpireSort,
  sameUmpireSort,
  storedUmpireSort,
  UMPIRE_SORT_KEYS,
  umpireRowOrder,
  umpireSortDescending,
  umpireSortError,
  umpireSortField,
  umpireSortGlyph,
  type UmpireSortKey,
  type UmpireSortRow,
  umpireSortText
} from './umpireSort'
import { localDate } from './umpireTime'

function row(
  id: string,
  startAt: string,
  fields: Partial<UmpireSortRow> = {}
): UmpireSortRow {
  return {
    id,
    start: Date.parse(startAt),
    day: startAt.slice(0, 10),
    divisionId: 'sea_regular',
    divisionName: 'Demo Regular',
    divisionPriority: null,
    divisionStartsOn: null,
    levelName: 'majors',
    ...fields
  }
}
const sorted = (
  sort: readonly UmpireSortKey[],
  rows: UmpireSortRow[]
): string[] => rows.toSorted(umpireRowOrder(sort)).map(one => one.id)

// Two divisions over two days: Fall Minors (minors, priority 1) and Demo
// Regular (majors, priority 2), a game of each on each day, Demo Regular's
// first in the day.
const fall = {
  divisionId: 'sea_fall',
  divisionName: 'Fall Minors',
  divisionPriority: 1,
  levelName: 'minors'
}
const regular = { divisionPriority: 2 }
const rows = [
  row('r1', '2027-04-03T15:00:00.000Z', regular),
  row('f1', '2027-04-03T18:00:00.000Z', fall),
  row('r2', '2027-04-04T15:00:00.000Z', regular),
  row('f2', '2027-04-04T18:00:00.000Z', fall)
]

describe('umpire sort keys', () => {
  it('names each key’s field, direction and glyphs', () => {
    expect(UMPIRE_SORT_KEYS.map(umpireSortField)).deep.equals([
      'date',
      'date',
      'division',
      'division',
      'division',
      'division',
      'certification',
      'certification'
    ])
    expect(UMPIRE_SORT_KEYS.map(umpireSortGlyph)).deep.equals([
      '19',
      '91',
      'AZ',
      'ZA',
      '19',
      '91',
      'AZ',
      'ZA'
    ])
    expect(UMPIRE_SORT_KEYS.filter(umpireSortDescending)).deep.equals([
      '-date',
      '-division',
      '-divisionPriority',
      '-certification'
    ])
    expect(isUmpireSortKey('date')).equals(true)
    expect(isUmpireSortKey('none')).equals(false)
    expect(isUmpireSortKey(7)).equals(false)
    expect(DEFAULT_UMPIRE_SORT).deep.equals(['date', 'division'])
  })

  it('reads a query’s sort strictly', () => {
    expect(parseUmpireSort('none')).deep.equals([])
    expect(parseUmpireSort('date')).deep.equals(['date'])
    expect(parseUmpireSort('-certification,divisionPriority')).deep.equals([
      '-certification',
      'divisionPriority'
    ])
    for (const bad of [
      '',
      'bogus',
      'date,bogus',
      'date,division,certification',
      'division,-divisionPriority',
      'date,-date',
      'none,date',
      'Date'
    ])
      expect(parseUmpireSort(bad), bad).equals(null)
  })

  it('reads a body’s sort strictly', () => {
    expect(parseUmpireSortArray([])).deep.equals([])
    expect(parseUmpireSortArray(['-date'])).deep.equals(['-date'])
    expect(parseUmpireSortArray(['division', 'certification'])).deep.equals([
      'division',
      'certification'
    ])
    for (const bad of [
      'none',
      ['none'],
      ['date', 'division', 'certification'],
      ['divisionPriority', 'division'],
      [7],
      null,
      { 0: 'date' }
    ])
      expect(parseUmpireSortArray(bad), JSON.stringify(bad)).equals(null)
  })

  it('reads a route’s sort leniently, keeping what is valid', () => {
    expect(routeUmpireSort(undefined)).equals(undefined)
    expect(routeUmpireSort('')).equals(undefined)
    expect(routeUmpireSort('bogus')).equals(undefined)
    expect(routeUmpireSort('none')).deep.equals([])
    expect(
      routeUmpireSort('bogus,division,-division,certification')
    ).deep.equals(['division', 'certification'])
    expect(routeUmpireSort('date,-divisionPriority,certification')).deep.equals(
      ['date', '-divisionPriority']
    )
  })

  it('spells a sort and compares two', () => {
    expect(umpireSortText([])).equals('none')
    expect(umpireSortText(['-date', 'division'])).equals('-date,division')
    for (const sort of [[], ['date'], ['division', '-certification']] as const)
      expect(parseUmpireSort(umpireSortText(sort))).deep.equals(sort)
    expect(sameUmpireSort(['date'], ['date'])).equals(true)
    expect(sameUmpireSort(['date'], ['-date'])).equals(false)
    expect(sameUmpireSort(['date'], ['date', 'division'])).equals(false)
    expect(sameUmpireSort([], [])).equals(true)
  })

  it('dates a game by its calendar day in a zone', () => {
    // 23:30 in Los Angeles is the next day in New York.
    const late = Date.parse('2027-04-04T06:30:00.000Z')
    expect(localDate(late, 'America/Los_Angeles')).equals('2027-04-03')
    expect(localDate(late, 'America/New_York')).equals('2027-04-04')
    expect(localDate(new Date(late), 'America/Los_Angeles')).equals(
      '2027-04-03'
    )
  })

  it('reads an answered sort leniently, dropping keys this build lacks', () => {
    expect(answeredUmpireSort(['-date', 'divisionPriority'])).deep.equals([
      '-date',
      'divisionPriority'
    ])
    expect(answeredUmpireSort([])).deep.equals([])
    expect(answeredUmpireSort(['venue', 'division'])).deep.equals(['division'])
    expect(
      answeredUmpireSort(['division', '-divisionPriority', 7])
    ).deep.equals(['division'])
    expect(answeredUmpireSort(['venue'])).equals(undefined)
    expect(answeredUmpireSort(['none'])).equals(undefined)
  })

  it('reads a saved default as the app does: unknown keys dropped, none known or none saved is null', () => {
    expect(storedUmpireSort(['venue', 'date'])).deep.equals(['date'])
    expect(storedUmpireSort(['-certification', 'date'])).deep.equals([
      '-certification',
      'date'
    ])
    expect(storedUmpireSort([])).deep.equals([])
    expect(storedUmpireSort(['venue'])).equals(null)
    expect(storedUmpireSort(null)).equals(null)
    expect(storedUmpireSort('date')).equals(null)
  })

  it('tells a refused sort its fields, with none for a query', () => {
    expect(umpireSortError('body')).equals(
      'Choose up to two sorts of different fields: date, division, divisionPriority or certification, each with an optional leading -'
    )
    expect(umpireSortError('query')).equals(
      `${umpireSortError('body')}, or none`
    )
  })
})

describe('umpire row order', () => {
  it('sorts by each key alone, either way', () => {
    expect(sorted(['date'], rows)).deep.equals(['r1', 'f1', 'r2', 'f2'])
    expect(sorted(['-date'], rows)).deep.equals(['f2', 'r2', 'f1', 'r1'])
    expect(sorted(['division'], rows)).deep.equals(['r1', 'r2', 'f1', 'f2'])
    expect(sorted(['-division'], rows)).deep.equals(['f1', 'f2', 'r1', 'r2'])
    expect(sorted(['divisionPriority'], rows)).deep.equals([
      'f1',
      'f2',
      'r1',
      'r2'
    ])
    expect(sorted(['-divisionPriority'], rows)).deep.equals([
      'r1',
      'r2',
      'f1',
      'f2'
    ])
    expect(sorted(['certification'], rows)).deep.equals([
      'r1',
      'r2',
      'f1',
      'f2'
    ])
    expect(sorted(['-certification'], rows)).deep.equals([
      'f1',
      'f2',
      'r1',
      'r2'
    ])
    // The empty sort: date, start time and id.
    expect(sorted([], rows)).deep.equals(['r1', 'f1', 'r2', 'f2'])
  })

  it('falls back to the second field within a day, then to the time', () => {
    expect(sorted(['date', 'division'], rows)).deep.equals([
      'r1',
      'f1',
      'r2',
      'f2'
    ])
    expect(sorted(['date', '-division'], rows)).deep.equals([
      'f1',
      'r1',
      'f2',
      'r2'
    ])
    expect(sorted(['-date', 'divisionPriority'], rows)).deep.equals([
      'f2',
      'r2',
      'f1',
      'r1'
    ])
  })

  it('takes Division first with an unrelated second field, then date and time', () => {
    const third = row('r0', '2027-04-02T15:00:00.000Z', {
      ...regular,
      levelName: 'AAA'
    })
    expect(sorted(['division', 'certification'], [...rows, third])).deep.equals(
      ['r0', 'r1', 'r2', 'f1', 'f2']
    )
    expect(
      sorted(['-division', '-certification'], [...rows, third])
    ).deep.equals(['f1', 'f2', 'r1', 'r2', 'r0'])
  })

  it('reads the day in the schedule’s zone, not the instant’s UTC date', () => {
    const late = '2027-04-04T06:30:00.000Z'
    const early = '2027-04-03T20:00:00.000Z'
    const inZone = (zone: string): UmpireSortRow[] => [
      row('late', late, { ...fall, day: localDate(Date.parse(late), zone) }),
      row('early', early, {
        ...regular,
        day: localDate(Date.parse(early), zone)
      })
    ]
    // One day in Los Angeles, so Division A→Z puts Demo Regular first; two in
    // New York, so the date decides.
    expect(
      sorted(['date', 'division'], inZone('America/Los_Angeles'))
    ).deep.equals(['early', 'late'])
    expect(
      sorted(['date', '-division'], inZone('America/Los_Angeles'))
    ).deep.equals(['late', 'early'])
    expect(
      sorted(['date', '-division'], inZone('America/New_York'))
    ).deep.equals(['early', 'late'])
  })

  it('runs times newest first under Date 9→1, oldest first otherwise', () => {
    const day = [
      row('a', '2027-04-03T15:00:00.000Z'),
      row('b', '2027-04-03T18:00:00.000Z'),
      row('c', '2027-04-03T18:00:00.000Z')
    ]
    expect(sorted(['-date'], day)).deep.equals(['c', 'b', 'a'])
    expect(sorted(['division'], day)).deep.equals(['a', 'b', 'c'])
    expect(sorted(['-division'], day)).deep.equals(['a', 'b', 'c'])
  })

  it('puts divisions with no priority last both ways, by name', () => {
    const none = [
      row('z', '2027-04-03T15:00:00.000Z', {
        divisionId: 'sea_z',
        divisionName: 'Zed League',
        divisionPriority: null
      }),
      row('a', '2027-04-03T15:00:00.000Z', {
        divisionId: 'sea_a',
        divisionName: 'Alpha League',
        divisionPriority: null
      })
    ]
    expect(sorted(['divisionPriority'], [...rows, ...none])).deep.equals([
      'f1',
      'f2',
      'r1',
      'r2',
      'a',
      'z'
    ])
    expect(sorted(['-divisionPriority'], [...rows, ...none])).deep.equals([
      'r1',
      'r2',
      'f1',
      'f2',
      'a',
      'z'
    ])
    // Equal priorities fall back to the name too.
    const tied = rows.map(one => ({ ...one, divisionPriority: 1 }))
    expect(sorted(['-divisionPriority'], tied)).deep.equals([
      'r1',
      'r2',
      'f1',
      'f2'
    ])
  })

  it('orders divisions with no priority by start date, newest first, oldest first the other way', () => {
    const dated = (
      id: string,
      divisionName: string,
      divisionStartsOn: string | null,
      divisionPriority: number | null = null
    ): UmpireSortRow =>
      row(id, '2027-04-03T15:00:00.000Z', {
        divisionId: `sea_${id}`,
        divisionName,
        divisionStartsOn,
        divisionPriority
      })
    const league = [
      dated('old', 'Alpha', '2025-03-01'),
      dated('none', 'Aardvark', null),
      dated('new', 'Zulu', '2027-03-01'),
      dated('tie_b', 'Minors', '2026-03-01'),
      dated('tie_a', 'Majors', '2026-03-01'),
      dated('pinned', 'Pinned', '2020-01-01', 1)
    ]
    expect(sorted(['divisionPriority'], league)).deep.equals([
      // A position first both ways.
      'pinned',
      'new',
      // One start date: by name, then id.
      'tie_a',
      'tie_b',
      'old',
      // No start date after a dated one both ways.
      'none'
    ])
    expect(sorted(['-divisionPriority'], league)).deep.equals([
      'pinned',
      'old',
      'tie_a',
      'tie_b',
      'new',
      'none'
    ])
    // Equal dates and names fall to the id.
    const twins = [
      dated('b', 'Twins', '2026-03-01'),
      dated('a', 'Twins', '2026-03-01')
    ]
    expect(sorted(['divisionPriority'], twins)).deep.equals(['a', 'b'])
    expect(sorted(['-divisionPriority'], twins)).deep.equals(['a', 'b'])
  })

  it('orders names naturally and without case', () => {
    const named = (id: string, divisionName: string): UmpireSortRow =>
      row(id, '2027-04-03T15:00:00.000Z', {
        divisionId: `sea_${id}`,
        divisionName
      })
    expect(
      sorted(
        ['division'],
        [named('u10', 'U10'), named('u8', 'u8'), named('u9', 'U9 ')]
      )
    ).deep.equals(['u8', 'u9', 'u10'])
    // Equal but for case: code points decide, so the order is total.
    expect(
      sorted(['division'], [named('b', 'demo'), named('a', 'Demo')])
    ).deep.equals(['a', 'b'])
    const level = (id: string, levelName: string): UmpireSortRow =>
      row(id, '2027-04-03T15:00:00.000Z', { levelName })
    expect(
      sorted(['certification'], [level('x', 'Level 10'), level('y', 'level 2')])
    ).deep.equals(['y', 'x'])
  })

  it('keeps two divisions of one name grouped', () => {
    const twin = (
      id: string,
      divisionId: string,
      startAt: string
    ): UmpireSortRow =>
      row(id, startAt, { divisionId, divisionName: 'Demo Twins' })
    const twins = [
      twin('a1', 'sea_a', '2027-04-03T15:00:00.000Z'),
      twin('b1', 'sea_b', '2027-04-03T16:00:00.000Z'),
      twin('a2', 'sea_a', '2027-04-03T17:00:00.000Z'),
      twin('b2', 'sea_b', '2027-04-03T18:00:00.000Z')
    ]
    expect(sorted(['division'], twins)).deep.equals(['a1', 'a2', 'b1', 'b2'])
    expect(sorted(['-division'], twins)).deep.equals(['b1', 'b2', 'a1', 'a2'])
    expect(sorted(['divisionPriority'], twins)).deep.equals([
      'a1',
      'a2',
      'b1',
      'b2'
    ])
  })

  it('breaks the last tie by id', () => {
    const same = [
      row('b', '2027-04-03T15:00:00.000Z'),
      row('a', '2027-04-03T15:00:00.000Z')
    ]
    expect(sorted(['division'], same)).deep.equals(['a', 'b'])
    expect(sorted(['-date'], same)).deep.equals(['b', 'a'])
    expect(umpireRowOrder([])(same[0], same[0])).equals(0)
  })
})
