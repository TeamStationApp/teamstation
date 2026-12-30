import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  division as makeDivision,
  field
} from '../../common/autoScheduler/fixtures.test'
import type {
  EngineBooking,
  PlannedGame
} from '../../common/autoScheduler/types'
import { addDays } from '../../common/calendarDates'
import type { PreviewRun } from '../../common/schedulePreviews'
import { TEAM_TINTS } from '../../common/teamTints'
import { withQueryReplies } from '../../test/queryReplies'
import * as setup from '../scheduler/setup'
import * as facts from '../venues/fieldWarnings'
import * as leagueWindows from '../venues/leagueFieldWindows'
import * as calendar from '../venues/occupancy'
import * as ownership from '../venues/ownership'
import { deviceInput, runGroups, type Snapshot, snapshot } from './snapshot'

const clock = { now: () => new Date('2027-01-01') }
const venue = field()
const division = makeDivision()
const [home, away] = division.participants
const start = Date.parse('2027-03-06T16:00:00Z')
const end = Date.parse('2027-03-06T17:30:00Z')

/** A game of `leagueId` on the run's field, between two outside teams. */
const booked = (
  key: string,
  leagueId: string | undefined,
  homeTeamId = `${key}-home`
): calendar.Booking => ({
  key,
  pending: false,
  fieldId: venue.id,
  size: '50/70',
  homeTeamId,
  awayTeamId: `${key}-away`,
  divisionId: null,
  ...(leagueId != null && { leagueId }),
  start,
  end
})

/** League `leagueId`'s snapshot, its field's venue owned by `owners`. */
async function build(
  leagueId: string,
  owners: string[],
  bookings: calendar.Booking[],
  practiceLeague?: string
): Promise<Map<string, EngineBooking>> {
  mock.method(setup, 'scheduleSetup', async () => ({
    divisionIds: [division.id],
    fieldIds: [venue.id],
    divisions: [
      {
        ...division,
        teams: division.participants.map(id => ({
          id,
          name: id,
          exhibition: false
        }))
      }
    ]
  }))
  mock.method(
    facts,
    'fieldFacts',
    async () => new Map([[venue.id, { ...venue, venueId: 'ven', switchMs: 0 }]])
  )
  mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
  mock.method(
    ownership,
    'venueRoles',
    async () => new Map([['ven', { owners, keepers: new Set(owners) }]])
  )
  mock.method(calendar, 'occupancy', async () => bookings)
  mock.method(calendar, 'teamEventHolds', async () => ({
    fieldHolds:
      practiceLeague === undefined
        ? []
        : [
            {
              key: 'practice',
              fieldId: venue.id,
              start,
              end,
              practice: true,
              leagueId: practiceLeague
            }
          ],
    teamHolds: [],
    practiceDays: []
  }))
  let engine: EngineBooking[] = []
  await withQueryReplies(
    query => (query.sql.includes('from "teams"') ? [{ id: home }] : []),
    async db => {
      const snap = await snapshot(
        db,
        {
          leagueId,
          existing: 'workAround',
          teamIds: null,
          required: [],
          requireReplaced: false,
          keep: [],
          reschedules: []
        },
        clock
      )
      engine = snap.engine.bookings
      // What the device gets: each booking's soft time, no league.
      const sent = JSON.stringify(deviceInput(snap.engine).bookings)
      expect(sent).not.includes('leagueId')
      for (const other of ['lea_own', 'lea_co', 'lea_x', 'lea_y'])
        expect(sent).not.includes(other)
      expect(sent.includes('"soft":true')).equals(
        engine.some(booking => booking.soft === true)
      )
    }
  )
  return new Map(engine.map(booking => [booking.key, booking]))
}

describe('the scheduler input around other leagues’ bookings', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('marks another league’s booking soft on a field of a venue the run’s league does not own', async () => {
    const bookings = await build(
      'lea_x',
      ['lea_own'],
      [
        booked('owners', 'lea_own'),
        booked('others', 'lea_y'),
        booked('ours', 'lea_x'),
        booked('none', undefined)
      ],
      'lea_own'
    )
    expect(bookings.get('owners')).deep.include({
      fieldId: venue.id,
      soft: true,
      leagueId: 'lea_own'
    })
    expect(bookings.get('others')).deep.include({ soft: true })
    expect(bookings.get('practice-field:practice')).deep.include({
      fieldId: venue.id,
      soft: true,
      leagueId: 'lea_own'
    })
    // Its own league's booking and one of no league hold the field.
    for (const key of ['ours', 'none']) {
      expect(bookings.get(key)?.fieldId).equals(venue.id)
      expect(bookings.get(key)).not.have.property('soft')
    }
  })

  it('leaves the field holds of leagues that do not own the venue out of an owner’s run and keeps their teams held', async () => {
    const bookings = await build(
      'lea_own',
      ['lea_own', 'lea_co'],
      [
        booked('visitors', 'lea_x', home),
        booked('stranger', 'lea_y'),
        booked('co', 'lea_co')
      ],
      'lea_x'
    )
    // The run's team still plays then; the field is the owner's.
    expect(bookings.get('visitors')).deep.include({
      fieldId: null,
      teamIds: [home]
    })
    expect(bookings.get('visitors')).not.have.property('soft')
    // Holding neither the field nor a team of the run, it goes.
    expect(bookings.has('stranger')).equals(false)
    expect(bookings.has('practice-field:practice')).equals(false)
    // A co-owner's booking holds the field.
    expect(bookings.get('co')?.fieldId).equals(venue.id)
    expect(bookings.get('co')).not.have.property('soft')
  })

  it('sends no soft booking for a run with no other league’s booking on its fields', async () => {
    const bookings = await build(
      'lea_x',
      ['lea_own'],
      [booked('ours', 'lea_x'), booked('none', undefined, away)]
    )
    expect(
      [...bookings.values()].some(booking => booking.soft === true)
    ).equals(false)
  })
})

describe('the scheduler input’s divisions', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('sends a flagged team as a participant, no exhibition games to place, and a fixed exhibition game as fixed', async () => {
    const flagged = 'tem_otters'
    mock.method(setup, 'scheduleSetup', async () => ({
      divisionIds: [division.id],
      fieldIds: [venue.id],
      divisions: [
        {
          ...division,
          settings: { ...division.settings, exhibitionGames: 2 },
          teams: [...division.participants, flagged].map(id => ({
            id,
            name: id,
            exhibition: id === flagged
          }))
        }
      ]
    }))
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map([[venue.id, { ...venue, venueId: 'ven', switchMs: 0 }]])
    )
    mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
    mock.method(
      ownership,
      'venueRoles',
      async () => new Map([['ven', { owners: ['lea_x'], keepers: new Set() }]])
    )
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    const played = {
      id: 'gam_exhibition',
      home_team_id: home,
      away_team_id: flagged,
      division_id: division.id,
      start_at: new Date(start),
      end_at: new Date(end),
      status: 'scheduled',
      exhibition: true,
      field_id: venue.id,
      field_size: '50/70'
    }
    await withQueryReplies(
      query =>
        query.sql.includes('from "games"')
          ? [played]
          : query.sql.includes('from "teams"')
            ? [{ id: home }]
            : [],
      async db => {
        const snap = await snapshot(
          db,
          {
            leagueId: 'lea_x',
            existing: 'workAround',
            teamIds: null,
            required: [],
            requireReplaced: false,
            keep: [],
            reschedules: []
          },
          clock
        )
        const [sent] = snap.engine.divisions
        expect(sent.participants).deep.equals([
          ...division.participants,
          flagged
        ])
        expect(sent).not.have.property('exhibitionTeams')
        expect(sent.settings).not.have.property('exhibitionGames')
        expect(sent.settings.regularGames).equals(
          division.settings.regularGames
        )
        expect(snap.engine.fixed).deep.equals([
          {
            key: 'gam_exhibition',
            divisionId: division.id,
            homeTeamId: home,
            awayTeamId: flagged,
            exhibition: true,
            fieldId: venue.id,
            size: '50/70',
            start,
            end
          }
        ])
        // The device's copy keeps the flagged team's own id.
        expect(deviceInput(snap.engine).divisions[0].participants).includes(
          flagged
        )
      }
    )
  })

  it('sends each division’s number on every run field it can use, in tenths, and the device those alone', async () => {
    const small = field({ id: 'fld_small', sizes: ['46/60'] })
    const plain = field({ id: 'fld_plain' })
    const settings = {
      ...division.settings,
      exhibitionGames: 0,
      fieldIds: [venue.id, plain.id, small.id],
      // fld_gone has left the run since it was numbered.
      fieldRanks: { [venue.id]: 4.9, fld_small: 7, fld_gone: 9 }
    }
    mock.method(setup, 'scheduleSetup', async () => ({
      divisionIds: [division.id],
      fieldIds: [],
      divisions: [{ ...division, settings, teams: [] }]
    }))
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map(
          [venue, plain, small].map(each => [
            each.id,
            { ...each, venueId: 'ven', switchMs: 0 }
          ])
        )
    )
    mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
    mock.method(
      ownership,
      'venueRoles',
      async () => new Map([['ven', { owners: ['lea_x'], keepers: new Set() }]])
    )
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    await withQueryReplies(
      () => [],
      async db => {
        const { engine } = await snapshot(
          db,
          {
            leagueId: 'lea_x',
            existing: 'workAround',
            teamIds: null,
            reschedules: []
          },
          clock
        )
        const ranks = { [venue.id]: 49, [plain.id]: 10 }
        expect(engine.divisions[0].settings.fieldRanks).deep.equals(ranks)
        const device = deviceInput(engine)
        expect(device.divisions[0].settings.fieldRanks).deep.equals(ranks)
        const { fieldRanks: _none, ...older } = engine.divisions[0].settings
        const [first] = engine.divisions
        for (const [sent, wanted] of [
          [{ ...older, fieldRanks: { ...ranks, fld_gone: 90 } }, ranks],
          // A preview stored before the numbers has none.
          [older, undefined]
        ] as const)
          expect(
            deviceInput({
              ...engine,
              divisions: [{ ...first, settings: sent }]
            }).divisions[0].settings.fieldRanks
          ).deep.equals(wanted)
      }
    )
  })
})

describe('the scheduler input of several leagues', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  const shared = field({ id: 'fld_shared' })
  const eastern = field({ id: 'fld_east' })
  const WEST = ['tem_hawks', 'tem_owls']
  const EAST = ['tem_rays', 'tem_jays']
  /** A league's division, on the fields it chose. */
  const divisionOf = (
    id: string,
    teams: string[],
    fieldIds: string[],
    blackouts: string[] = []
  ): Record<string, unknown> => ({
    ...makeDivision({ fieldIds, blackouts }, { id, name: id }),
    teams: teams.map(team => ({ id: team, name: team, exhibition: false }))
  })
  const SETUPS: Record<string, unknown> = {
    lea_west: {
      divisionIds: [],
      divisions: [
        divisionOf('sea_west', WEST, ['fld_shared']),
        divisionOf('sea_unchosen', ['tem_foxes'], ['fld_shared'])
      ]
    },
    lea_east: {
      divisionIds: [],
      avoidHeadCoachConflicts: true,
      divisions: [divisionOf('sea_east', EAST, ['fld_shared', 'fld_east'])]
    }
  }
  /** Divisions of leagues out of the run: their saved closed days. */
  const OUTSIDE: Record<string, string[]> = {}
  const RUN: PreviewRun = {
    leagues: [
      { leagueId: 'lea_west', seasonId: 'szn_w', divisionIds: ['sea_west'] },
      { leagueId: 'lea_east', seasonId: 'szn_e', divisionIds: ['sea_east'] }
    ],
    groups: [
      {
        id: 'grp_majors',
        name: 'Majors',
        tint: TEAM_TINTS[0],
        // Westside's other division is not in this run.
        divisionIds: ['sea_west', 'sea_east', 'sea_unchosen'],
        interleagueGames: { sea_west: 2, sea_east: 0, sea_unchosen: 1 },
        exhibition: true
      },
      {
        id: 'grp_alone',
        name: 'Alone',
        tint: TEAM_TINTS[1],
        divisionIds: ['sea_east', 'sea_unchosen'],
        interleagueGames: { sea_east: 1, sea_unchosen: 1 },
        exhibition: false
      }
    ],
    countInBoth: true
  }
  /** Saturdays only: the hours Eastside keeps on the shared field. */
  const saturdays = {
    fieldId: 'fld_shared',
    windows: [
      {
        from: '2026-10-01',
        hours: [{ weekday: 6, start: '09:00', end: '12:00' }]
      }
    ],
    blackouts: [],
    timedBlackouts: [{ date: '2027-03-13', start: '09:00', end: '10:00' }]
  }
  const gameOf = (
    id: string,
    divisionId: string,
    teams: [string, string],
    exhibition = false
  ): Record<string, unknown> => ({
    id,
    home_team_id: teams[0],
    away_team_id: teams[1],
    division_id: divisionId,
    start_at: new Date(start),
    end_at: new Date(end),
    status: 'scheduled',
    exhibition,
    field_id: 'fld_shared',
    field_size: '50/70'
  })
  async function multi(
    changes: Partial<Parameters<typeof snapshot>[1]> = {},
    games: Array<Record<string, unknown>> = [],
    bookings: calendar.Booking[] = [],
    proposals: Array<Record<string, unknown>> = []
  ): Promise<{ snap: Snapshot; asked: unknown[]; sql: string[] }> {
    const asked: unknown[] = []
    const sql: string[] = []
    mock.method(
      setup,
      'scheduleSetup',
      async (
        _db: unknown,
        leagueId: string,
        { seasonId }: { seasonId?: string }
      ) => {
        asked.push([leagueId, seasonId])
        return SETUPS[leagueId]
      }
    )
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map(
          [shared, eastern].map(each => [
            each.id,
            { ...each, venueId: 'ven', switchMs: 0 }
          ])
        )
    )
    mock.method(
      leagueWindows,
      'leagueRowsOf',
      async () =>
        new Map([[leagueWindows.rowKey('lea_east', 'fld_shared'), saturdays]])
    )
    mock.method(
      ownership,
      'venueRoles',
      async () =>
        new Map([['ven', { owners: ['lea_west'], keepers: new Set() }]])
    )
    mock.method(calendar, 'occupancy', async () => bookings)
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    let snap: Snapshot | undefined
    await withQueryReplies(
      query => {
        sql.push(query.sql)
        if (query.sql.includes('from "games"')) return games
        if (query.sql.includes('from "group_requests"')) return proposals
        if (query.sql.includes('from "divisions" where "id" in'))
          return ['sea_west', 'sea_east', ...Object.keys(OUTSIDE)]
            .filter(id => query.parameters.includes(id))
            .map(id => ({ id, name: `${id} name` }))
        if (query.sql.includes('from "division_schedule_settings"'))
          return Object.entries(OUTSIDE)
            .filter(([id]) => query.parameters.includes(id))
            .map(([id, blackouts]) => ({
              division_id: id,
              starts_on: '2027-03-01',
              ends_on: '2027-07-31',
              windows: [{ from: '2027-03-01', hours: [] }],
              blackouts
            }))
        if (query.sql.includes('from "leagues"'))
          return [{ name: 'Westside League' }]
        if (query.sql.includes('from "division_team_parents"')) return []
        if (
          query.sql.includes('from "teams"') &&
          query.sql.includes('league_id')
        )
          return [...WEST, ...EAST].map(id => ({ id }))
        return []
      },
      async db => {
        snap = await snapshot(
          db,
          {
            leagueId: 'lea_west',
            run: RUN,
            existing: 'workAround',
            teamIds: null,
            reschedules: [],
            ...changes
          },
          clock
        )
      }
    )
    return { snap: snap!, asked, sql }
  }

  it('has every league’s divisions, each on its own field times, and the groups that are left', async () => {
    const { snap, asked } = await multi()
    const { engine } = snap
    expect(asked).deep.equals([
      ['lea_west', 'szn_w'],
      ['lea_east', 'szn_e']
    ])
    expect(engine.leagues).deep.equals(['lea_west', 'lea_east'])
    expect(engine.divisions.map(({ id, league }) => [id, league])).deep.equals([
      ['sea_west', 0],
      ['sea_east', 1]
    ])
    // The group without Westside's other division, and not the one it leaves
    // with a single division.
    expect(engine.groups).deep.equals([
      {
        id: 'grp_majors',
        name: 'Majors',
        divisionIds: ['sea_west', 'sea_east'],
        interleagueGames: { sea_west: 2, sea_east: 0 }
      }
    ])
    expect(snap.run?.groups.map(group => group.id)).deep.equals(['grp_majors'])
    const [ours, theirs] = engine.fields
    expect([ours.id, theirs.id]).deep.equals(['fld_shared', 'fld_east'])
    // Westside plays the field's whole hours, and Eastside its Saturdays.
    const [west, east] = ours.availabilityByLeague!
    expect(west).deep.equals(ours.availability)
    expect(east).not.deep.equals(west)
    expect(theirs.availabilityByLeague![0]).equals(null)
    expect(theirs.availabilityByLeague![1]).not.equals(null)
    // Eastside's own closure holds the field.
    expect(
      engine.bookings.filter(({ key }) => key.startsWith('blackout:'))
    ).length(1)
  })

  it('tells the device nothing of the leagues but how many there are', async () => {
    const { snap } = await multi()
    const device = deviceInput(snap.engine)
    expect(device.leagues).deep.equals(['league:1', 'league:2'])
    expect(JSON.stringify(device)).not.includes('lea_')
    expect(JSON.stringify(device.fields)).not.includes('timedBlackouts')
    expect(device.groups).deep.equals(snap.engine.groups)
    expect(device.fields[1].availabilityByLeague![0]).equals(null)
  })

  it('keeps a published crossover as a fixed game that counts, though its group makes it an exhibition, and books none of the run’s own', async () => {
    const games = [
      gameOf('gam_cross', 'sea_west', ['tem_hawks', 'tem_rays'], true),
      gameOf('gam_friendly', 'sea_west', ['tem_hawks', 'tem_owls'], true)
    ]
    const { snap } = await multi({}, games, [
      { ...booked('gam_cross', 'lea_west'), fieldId: 'fld_shared' },
      { ...booked('gam_other', 'lea_x'), fieldId: 'fld_shared' }
    ])
    expect(
      snap.engine.fixed.map(({ key, exhibition }) => [key, exhibition])
    ).deep.equals([
      ['gam_cross', false],
      ['gam_friendly', true]
    ])
    const other = snap.engine.bookings.filter(
      ({ key }) => !key.startsWith('blackout:')
    )
    expect(other.map(({ key }) => key)).deep.equals(['gam_other'])
    // Westside owns the venue and would pass over it; Eastside, which also
    // plays there, may only book over it.
    expect(other[0]).deep.include({ fieldId: 'fld_shared', soft: true })
    // Replaced, both leagues' games are the run's to place again.
    mock.restoreAll()
    const replaced = await multi({ existing: 'replace' }, games)
    expect(replaced.snap.replaceGameIds).deep.equals([
      'gam_cross',
      'gam_friendly'
    ])
    expect(replaced.snap.engine.fixed).deep.equals([])
  })

  /** A game between the two leagues, filed in one's division or the other's. */
  const crossover = (
    id: string,
    filed: 'sea_west' | 'sea_east'
  ): Record<string, unknown> => ({
    ...gameOf(
      id,
      filed,
      filed === 'sea_west'
        ? ['tem_hawks', 'tem_rays']
        : ['tem_jays', 'tem_owls'],
      true
    ),
    cross_division_id: filed === 'sea_west' ? 'sea_east' : 'sea_west'
  })
  const ALONE: PreviewRun = {
    leagues: [RUN.leagues[1]],
    groups: [],
    countInBoth: true
  }

  it('counts, in one league’s own build, its games with another league, whichever of the two they are filed in', async () => {
    const games = [
      crossover('gam_away', 'sea_west'),
      crossover('gam_home', 'sea_east'),
      gameOf('gam_own', 'sea_east', ['tem_rays', 'tem_jays'])
    ]
    for (const existing of ['workAround', 'replace'] as const) {
      const { snap, sql } = await multi(
        { leagueId: 'lea_east', run: ALONE, existing },
        games,
        [
          {
            ...booked('gam_away', 'lea_west'),
            divisionId: 'sea_west',
            crossDivisionId: 'sea_east',
            fieldId: 'fld_shared'
          }
        ]
      )
      expect(
        sql.filter(
          each =>
            each.includes('from "games"') && each.includes('cross_division_id')
        )
      ).length(1)
      // The other league's half of them is not this build's to replace.
      expect(snap.replaceGameIds).deep.equals(
        existing === 'replace' ? ['gam_own'] : []
      )
      expect(
        snap.engine.fixed.map(({ key, divisionId, exhibition }) => [
          key,
          divisionId,
          exhibition
        ])
      ).deep.equals([
        ['gam_away', 'sea_east', false],
        ['gam_home', 'sea_east', false],
        ...(existing === 'workAround' ? [['gam_own', 'sea_east', false]] : [])
      ])
      // Its day and week limits count it as its own division's.
      expect(
        snap.engine.weeklyGames?.map(({ divisionId }) => divisionId)
      ).deep.equals(['sea_east'])
      mock.restoreAll()
    }
  })

  it('remembers how the games between divisions it places again were filed, and tells the device nothing of it', async () => {
    const moved = {
      ...crossover('gam_cross', 'sea_west'),
      counts_in_both: true
    }
    const filing = { crossDivisionId: 'sea_east', countsInBoth: true }
    const partial = {
      existing: 'replace' as const,
      teamIds: ['tem_hawks', 'tem_rays'],
      required: [],
      requireReplaced: true,
      run: { ...RUN, groups: [] },
      crossings: {
        'listed:prv:one': { ...filing, countsInBoth: false },
        // Its other division has been deleted since.
        'listed:prv:gone': { ...filing, crossDivisionId: 'sea_gone' }
      }
    }
    const { snap } = await multi(partial, [moved])
    expect(snap.engine.required?.map(({ key }) => key)).deep.equals([
      'replaced:gam_cross'
    ])
    expect(snap.crossings).deep.equals({
      'listed:prv:one': { ...filing, countsInBoth: false },
      'replaced:gam_cross': filing
    })
    expect(deviceInput(snap.engine).required).deep.equals(snap.engine.required)
    expect(JSON.stringify(snap.engine.required)).not.includes('sea_east')
    mock.restoreAll()
    expect((await multi()).snap).not.property('crossings')
  })

  /** The input that places the Westside and Eastside game again. */
  const placedAgain = async (
    groups: PreviewRun['groups']
  ): Promise<Snapshot['engine']> => {
    const { snap } = await multi(
      {
        existing: 'replace',
        teamIds: ['tem_hawks', 'tem_rays'],
        required: [],
        requireReplaced: true,
        run: { ...RUN, groups }
      },
      [crossover('gam_cross', 'sea_west')]
    )
    mock.restoreAll()
    return snap.engine
  }

  it('closes to a game it places again, and to it alone, the days of the visitors’ division that no group joins', async () => {
    const [east] = (
      SETUPS.lea_east as {
        divisions: Array<{ settings: { blackouts: string[] } }>
      }
    ).divisions
    east.settings.blackouts = ['2027-03-06']
    try {
      const engine = await placedAgain([])
      expect(engine.closedDays).deep.equals([['2027-03-06']])
      expect(engine.required?.map(({ closed }) => closed)).deep.equals([0])
      expect(
        engine.bookings.some(({ key }) => key.startsWith('closed:'))
      ).equals(false)
      // The device gets dates, by game, and no division of theirs.
      const device = deviceInput(engine)
      expect(device.closedDays).deep.equals([['2027-03-06']])
      expect(JSON.stringify([device.closedDays, device.required])).not.includes(
        'sea_east'
      )
      // The engine knows a group's visitors, and their days, itself.
      const grouped = await placedAgain(RUN.groups)
      expect(grouped).not.property('closedDays')
      expect(grouped.required?.[0]).not.property('closed')
    } finally {
      east.settings.blackouts = []
    }
  })

  it('reads the divisions out of the run that games were filed with in one query, and holds each pair’s days once', async () => {
    const ids = ['sea_out_a', 'sea_out_b', 'sea_out_c']
    const days = Array.from({ length: 130 }, (_, n) => addDays('2027-03-02', n))
    const build = async (
      count: number,
      filedWith: string[],
      changes: Partial<Parameters<typeof snapshot>[1]> = {}
    ): Promise<{ snap: Snapshot; reads: number; queries: number }> => {
      const games = Array.from({ length: count }, (_, n) => ({
        key: `listed:prv:${n}`,
        divisionId: 'sea_west',
        homeTeamId: 'tem_hawks',
        awayTeamId: 'tem_rays',
        exhibition: false
      }))
      const { snap, sql } = await multi({
        existing: 'replace',
        run: { ...RUN, groups: [] },
        required: games,
        crossings: Object.fromEntries(
          games.map(({ key }, n) => [
            key,
            {
              crossDivisionId: filedWith[n % filedWith.length],
              countsInBoth: true
            }
          ])
        ),
        ...changes
      })
      mock.restoreAll()
      return {
        snap,
        queries: sql.length,
        reads: sql.filter(each =>
          each.includes('from "division_schedule_settings"')
        ).length
      }
    }
    for (const id of ids) OUTSIDE[id] = days
    try {
      const { snap, reads, queries } = await build(300, ids)
      expect(reads).equals(1)
      expect((await build(3, ids.slice(0, 1))).queries).equals(queries)
      expect(Object.keys(snap.filedDivisions ?? {})).deep.equals(ids)
      expect(snap.filedDivisions?.sea_out_a).deep.equals({
        name: 'sea_out_a name',
        startsOn: '2027-03-01',
        endsOn: '2027-07-31',
        windows: [{ from: '2027-03-01', until: '2027-07-31', hours: [] }],
        blackouts: days
      })
      const { closedDays, required } = snap.engine
      expect(closedDays).deep.equals([days, days, days])
      const without = required!.map(({ closed: _closed, ...each }) => each)
      expect(required!.every(({ closed }) => closed != null)).equals(true)
      const grown =
        JSON.stringify(required).length - JSON.stringify(without).length
      expect(grown / 300).lessThan(20)
      expect(JSON.stringify(deviceInput(snap.engine))).not.includes('sea_out')

      // Those of a standing group: nothing to read, and nothing to send.
      const standing = await build(300, ['sea_east'], { run: RUN })
      expect(standing.reads).equals(0)
      expect(standing.snap).not.property('filedDivisions')
      expect(standing.snap.engine).not.property('closedDays')
      expect(
        standing.snap.engine.required!.some(({ closed }) => closed != null)
      ).equals(false)
    } finally {
      for (const id of ids) Reflect.deleteProperty(OUTSIDE, id)
    }
  })

  it('refuses to keep a game on a closed day of the division it was filed with, out of the run', async () => {
    const kept: PlannedGame = {
      key: 'kept_filed',
      divisionId: 'sea_west',
      homeTeamId: 'tem_hawks',
      awayTeamId: 'tem_rays',
      exhibition: false,
      fieldId: 'fld_shared',
      size: '50/70',
      startAt: new Date(start).toISOString(),
      endAt: new Date(end).toISOString()
    }
    const keep = async (days: string[]): Promise<unknown> => {
      OUTSIDE.sea_out = days
      const refused = await multi({
        keep: [kept],
        crossings: {
          kept_filed: { crossDivisionId: 'sea_out', countsInBoth: true }
        }
      }).then(
        () => null,
        (error: unknown) => String(error)
      )
      mock.restoreAll()
      return refused
    }
    try {
      expect(await keep(['2027-03-13'])).equals(null)
      expect(await keep(['2027-03-06'])).includes(
        'sea_out name, the visiting team’s division, is closed on this date.'
      )
    } finally {
      Reflect.deleteProperty(OUTSIDE, 'sea_out')
    }
  })

  it('counts a game between two divisions of the run that no group joins under each of them, and once under a group', async () => {
    const games = [crossover('gam_cross', 'sea_west')]
    const filedIn = async (groups: PreviewRun['groups']): Promise<unknown> => {
      const { snap } = await multi({ run: { ...RUN, groups } }, games)
      mock.restoreAll()
      return snap.engine.fixed.map(({ key, divisionId, exhibition }) => [
        key,
        divisionId,
        exhibition
      ])
    }
    expect(await filedIn([])).deep.equals([
      ['gam_cross', 'sea_west', false],
      ['gam_cross', 'sea_east', false]
    ])
    expect(await filedIn(RUN.groups)).deep.equals([
      ['gam_cross', 'sea_west', false]
    ])
  })

  it('counts a published crossover of a group under each division once one of its teams has left', async () => {
    const between = (home: string, away: string): Record<string, unknown> => ({
      ...gameOf('gam_cross', 'sea_west', [home, away]),
      cross_division_id: 'sea_east'
    })
    for (const teams of [
      ['tem_hawks', 'tem_gone'],
      ['tem_gone', 'tem_rays'],
      // Moved into the other team's own division.
      ['tem_hawks', 'tem_owls']
    ]) {
      const { snap } = await multi({}, [between(teams[0], teams[1])])
      mock.restoreAll()
      expect(
        snap.engine.fixed.map(({ key, divisionId }) => [key, divisionId])
      ).deep.equals([
        ['gam_cross', 'sea_west'],
        ['gam_cross', 'sea_east']
      ])
    }
  })

  it('counts a waiting game with another league for the visitors’ division too', async () => {
    const proposal = (id: string): Record<string, unknown> => ({
      terms: {
        schedulePreviewId: 'prv',
        proposedGameId: id,
        crossDivisionId: 'sea_east',
        game: {
          divisionId: 'sea_west',
          homeTeamId: 'tem_hawks',
          awayTeamId: 'tem_rays',
          exhibition: true,
          fieldId: 'fld_shared',
          fieldSize: '50/70',
          startAt: new Date(start).toISOString(),
          endAt: new Date(end).toISOString()
        }
      }
    })
    const { snap } = await multi(
      { leagueId: 'lea_east', run: ALONE },
      [],
      [],
      [proposal('gam_waiting')]
    )
    expect(snap.engine.fixed).length(1)
    expect(snap.engine.fixed[0]).deep.include({
      key: 'gam_waiting',
      divisionId: 'sea_east',
      exhibition: false
    })
    expect(snap.engine.fixed[0]).not.property('crossDivisionId')
    expect(snap.knownGameIds).includes('gam_waiting')
  })

  it('holds each kept game to its own league’s times on the field', async () => {
    const kept = (
      divisionId: string,
      teams: [string, string]
    ): PlannedGame => ({
      key: `kept_${divisionId}`,
      divisionId,
      homeTeamId: teams[0],
      awayTeamId: teams[1],
      exhibition: false,
      fieldId: 'fld_shared',
      size: '50/70' as const,
      // A Monday evening: outside Eastside's Saturdays.
      startAt: '2027-03-09T00:00:00.000Z',
      endAt: '2027-03-09T01:30:00.000Z'
    })
    await multi({ keep: [kept('sea_west', ['tem_hawks', 'tem_owls'])] })
    mock.restoreAll()
    let refused: unknown
    await multi({
      keep: [kept('sea_east', ['tem_rays', 'tem_jays'])]
    }).catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).includes('is not open for all of this game')

    // A crossover of Westside's stays too, unless Eastside closed its day.
    const crossing = { keep: [kept('sea_west', ['tem_hawks', 'tem_rays'])] }
    mock.restoreAll()
    await multi(crossing)
    const open = SETUPS.lea_east
    try {
      SETUPS.lea_east = {
        divisionIds: [],
        divisions: [
          divisionOf(
            'sea_east',
            EAST,
            ['fld_shared', 'fld_east'],
            ['2027-03-08']
          )
        ]
      }
      mock.restoreAll()
      await multi(crossing).catch((error: unknown) => {
        refused = error
      })
    } finally {
      SETUPS.lea_east = open
    }
    expect(String(refused)).includes(
      'sea_east, the visiting team’s division, is closed on this date.'
    )
  })

  it('refuses a group with more interleague games than one of its divisions plays', async () => {
    let refused: unknown
    await multi({
      run: {
        ...RUN,
        groups: [
          {
            ...RUN.groups[0],
            interleagueGames: { sea_west: 5, sea_east: 1, sea_unchosen: 1 }
          }
        ]
      }
    }).catch((error: unknown) => {
      refused = error
    })
    expect(refused).includes({ status: 400 })
    expect(String(refused)).includes(
      'sea_west · Westside League plays 4 games in all, fewer than the 5 interleague games of Majors.'
    )
    // One that places only its required games is held back by no number.
    mock.restoreAll()
    const { snap } = await multi({
      existing: 'replace',
      teamIds: WEST,
      required: [],
      requireReplaced: true,
      run: {
        ...RUN,
        groups: [
          {
            ...RUN.groups[0],
            interleagueGames: { sea_west: 5, sea_east: 1, sea_unchosen: 1 }
          }
        ]
      }
    })
    expect(snap.engine.required).deep.equals([])
  })

  it('sends no group whose divisions all ask for no interleague game', async () => {
    const [majors] = RUN.groups
    const { snap } = await multi({
      run: {
        ...RUN,
        groups: [
          {
            ...majors,
            interleagueGames: { sea_west: 0, sea_east: 0, sea_unchosen: 4 }
          }
        ]
      }
    })
    expect(snap.engine).not.have.property('groups')
    expect(snap.run?.groups[0].interleagueGames).deep.equals({
      sea_west: 0,
      sea_east: 0
    })
  })

  it('drops from the groups what its league does not schedule', () => {
    expect(
      runGroups(RUN).map(({ id, divisionIds, interleagueGames }) => [
        id,
        divisionIds,
        interleagueGames
      ])
    ).deep.equals([
      ['grp_majors', ['sea_west', 'sea_east'], { sea_west: 2, sea_east: 0 }]
    ])
  })
})
