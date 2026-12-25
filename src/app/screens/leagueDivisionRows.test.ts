import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import { asSeasonSummary, type SeasonSummary } from '../../common/seasons'
import { divisionTabEntries } from './leagueDivisionRows'

const season = (id: string, startsOn: string): SeasonSummary =>
  asSeasonSummary({
    id,
    name: id,
    startsOn,
    endsOn: startsOn,
    timezone: 'UTC',
    leagueId: 'league_a',
    divisions: []
  })
const division = (
  id: string,
  startsOn: string | null,
  inSeason = false
): PublicGroup =>
  asPublicGroup({
    id,
    kind: 'division',
    name: id,
    imageUrl: null,
    locality: null,
    ...(startsOn == null ? {} : { startsOn, endsOn: startsOn }),
    season: inSeason ? { id: 'szn_a', name: 'Spring' } : null
  })
const team = asPublicGroup({
  id: 'team_a',
  kind: 'team',
  name: 'Tigers',
  imageUrl: null,
  locality: null
})
const ids = (entries: ReturnType<typeof divisionTabEntries>): string[] =>
  entries.map(entry =>
    entry.kind === 'season' ? entry.season.id : entry.division.id
  )

describe('divisionTabEntries', () => {
  it('lists nothing until the seasons are read', () => {
    expect(
      divisionTabEntries(undefined, [division('d', '2027-01-01')], [])
    ).deep.equals([])
  })
  it('lists the seasons alone when no division reports to the league directly', () => {
    expect(
      ids(divisionTabEntries([season('s1', '2026-01-01')], [team], []))
    ).deep.equals(['s1'])
  })
  it('leaves out a division in a season: its season lists it', () => {
    expect(
      ids(
        divisionTabEntries(
          [season('s1', '2026-01-01')],
          [division('in', '2026-02-01', true), division('out', '2025-01-01')],
          []
        )
      )
    ).deep.equals(['s1', 'out'])
  })
  it('puts seasons and seasonless divisions newest start first, a season before a division of its date', () => {
    expect(
      ids(
        divisionTabEntries(
          [season('s2027', '2027-03-08'), season('s2025', '2025-09-01')],
          [
            division('majors', '2027-03-01'),
            division('minors', '2026-09-01'),
            division('tie', '2025-09-01')
          ],
          []
        )
      )
    ).deep.equals(['s2027', 'majors', 'minors', 's2025', 'tie'])
  })
  it('puts divisions that start together after the seasons that do, by name, 8U before 10U', () => {
    expect(
      ids(
        divisionTabEntries(
          [season('s1', '2027-03-01'), season('s0', '2027-03-01')],
          ['Majors', '10U', '8U', '12U'].map(id => division(id, '2027-03-01')),
          []
        )
      )
    ).deep.equals(['s1', 's0', '8U', '10U', '12U', 'Majors'])
  })
  describe('with seasons older than the league’s children', () => {
    const spring = {
      ...season('szn_a', '2027-03-01'),
      divisions: ['14u', 'majors'].map(id => ({
        id,
        name: id,
        logoUrl: null,
        leaguePictureUrl: null,
        teams: 0
      }))
    }
    /** Each season with its divisions, and each division by itself. */
    const listed = (
      children: PublicGroup[],
      stale: Parameters<typeof divisionTabEntries>[3]
    ): unknown[] =>
      divisionTabEntries([spring], children, [], stale).map(entry =>
        entry.kind === 'season'
          ? [entry.season.id, ...entry.season.divisions.map(one => one.id)]
          : entry.division.id
      )
    it('keeps a division the league’s copy does not name, in seasons the phone stored', () => {
      expect(
        listed([division('majors', '2027-03-01', true)], 'stored')
      ).deep.equals([['szn_a', '14u', 'majors']])
    })
    it('keeps none the league no longer has, once the league itself was read', () => {
      expect(
        listed([division('majors', '2027-03-01', true)], true)
      ).deep.equals([['szn_a', 'majors']])
    })
    it('lists one that left its season by itself, whichever they are', () => {
      const children = [
        division('14u', '2027-03-01', true),
        division('majors', '2027-03-01')
      ]
      for (const stale of ['stored', true] as const)
        expect(listed(children, stale)).deep.equals([
          ['szn_a', '14u'],
          'majors'
        ])
    })
  })
  it('puts a division with no start date last', () => {
    const [first, last] = divisionTabEntries(
      [season('s1', '2026-01-01')],
      [division('undated', null)],
      []
    )
    expect(first.kind).equals('season')
    expect(last).deep.include({ kind: 'division', startsOn: '' })
    expect(last.kind === 'division' && last.division.startsOn).equals('')
  })
  it("counts a division's teams from the league's counts", () => {
    const entries = divisionTabEntries(
      [],
      [division('minors', '2026-09-01'), division('majors', '2027-03-01')],
      [
        { divisionId: 'minors', teams: 2 },
        { divisionId: 'other', teams: 1 }
      ]
    )
    expect(
      entries.map(entry =>
        entry.kind === 'division'
          ? [entry.division.id, entry.division.teams]
          : []
      )
    ).deep.equals([
      ['majors', 0],
      ['minors', 2]
    ])
  })
})
