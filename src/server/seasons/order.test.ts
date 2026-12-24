import { expect } from 'chai'
import { describe, it } from 'mocha'

import { umpireRowOrder, type UmpireSortRow } from '../../common/umpireSort'
import { orderDivisions, reorderSlots } from './order'

describe('the league division order', function () {
  it('keeps the slots a season’s divisions held and leaves the other positions', function () {
    // The league: an ended season's two divisions at 1 and 4, this season's
    // at 2 and 6, another at 3.
    const held = new Map([
      ['ended1', 1],
      ['spring1', 2],
      ['other', 3],
      ['ended2', 4],
      ['spring2', 6]
    ])
    expect(reorderSlots(held, ['spring2', 'spring1'], 6)).deep.equals([
      { divisionId: 'spring2', position: 2 },
      { divisionId: 'spring1', position: 6 }
    ])
    // Sent in the order they already hold, nothing moves.
    expect(reorderSlots(held, ['spring1', 'spring2'], 6)).deep.equals([
      { divisionId: 'spring1', position: 2 },
      { divisionId: 'spring2', position: 6 }
    ])
  })

  it('gives a positionless division sent first the first slot, and one sent last the appended slot', function () {
    const held = new Map([
      ['a', 2],
      ['b', 5],
      ['elsewhere', 7]
    ])
    expect(reorderSlots(held, ['new', 'a', 'b'], 7)).deep.equals([
      { divisionId: 'new', position: 2 },
      { divisionId: 'a', position: 5 },
      { divisionId: 'b', position: 8 }
    ])
    expect(reorderSlots(held, ['a', 'b', 'new'], 7)).deep.equals([
      { divisionId: 'a', position: 2 },
      { divisionId: 'b', position: 5 },
      { divisionId: 'new', position: 8 }
    ])
    // None held anywhere: 1…N after an empty league.
    expect(reorderSlots(new Map(), ['x', 'y'], 0)).deep.equals([
      { divisionId: 'x', position: 1 },
      { divisionId: 'y', position: 2 }
    ])
    expect(reorderSlots(held, [], 7)).deep.equals([])
  })

  it('orders by position, then name, then id', function () {
    const rows = [
      { id: 'sea_c', name: 'Majors', position: null },
      { id: 'sea_b', name: 'Minors', position: 2 },
      { id: 'sea_a', name: 'Majors', position: null },
      { id: 'sea_d', name: 'Coach Pitch', position: null },
      { id: 'sea_e', name: 'T-Ball', position: 1 },
      { id: 'sea_f', name: 'Juniors', position: 2 }
    ]
    expect(orderDivisions(rows).map(row => row.id)).deep.equals([
      'sea_e',
      // The same position: by name.
      'sea_f',
      'sea_b',
      // Those with none after, by name, then id.
      'sea_d',
      'sea_a',
      'sea_c'
    ])
    // The rows passed in are left in their order.
    expect(rows[0].id).equals('sea_c')
  })

  it('orders divisions that start together as the umpire schedule’s Division priority sort does, 8U before 10U', function () {
    const names = ['Majors', '10U', '8U', '12U']
    const ordered = ['8U', '10U', '12U', 'Majors']
    expect(
      orderDivisions(
        names.map(name => ({ id: name, name, starts_on: '2027-03-01' }))
      ).map(row => row.name)
    ).deep.equals(ordered)
    expect(
      names
        .map((name): UmpireSortRow => ({
          id: name,
          start: 0,
          day: '2027-04-03',
          divisionId: name,
          divisionName: name,
          divisionPriority: null,
          divisionStartsOn: '2027-03-01',
          levelName: 'majors'
        }))
        .toSorted(umpireRowOrder(['divisionPriority']))
        .map(row => row.divisionName)
    ).deep.equals(ordered)
  })

  it('orders those with no position by start date, newest first, a Date and a string alike, none last', function () {
    const rows = [
      { id: 'sea_none', name: 'Alpha', position: null, starts_on: null },
      {
        id: 'sea_old',
        name: 'Alpha',
        position: null,
        starts_on: '2025-03-01'
      },
      {
        id: 'sea_new',
        name: 'Zulu',
        position: null,
        starts_on: new Date(2027, 2, 1)
      },
      {
        id: 'sea_mid_b',
        name: 'Minors',
        position: null,
        starts_on: '2026-03-01'
      },
      {
        id: 'sea_mid_a',
        name: 'Majors',
        position: null,
        starts_on: new Date(2026, 2, 1)
      },
      {
        id: 'sea_pinned',
        name: 'Pinned',
        position: 1,
        starts_on: '2020-01-01'
      }
    ]
    expect(orderDivisions(rows).map(row => row.id)).deep.equals([
      // A position first, however old.
      'sea_pinned',
      'sea_new',
      // One start date, a Date and a string: by name.
      'sea_mid_a',
      'sea_mid_b',
      'sea_old',
      // No start date last.
      'sea_none'
    ])
  })
})
