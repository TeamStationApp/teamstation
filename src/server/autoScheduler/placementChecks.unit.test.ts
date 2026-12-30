import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  division,
  field,
  hoursOn,
  leagueField,
  twoLeagues
} from '../../common/autoScheduler/fixtures.test'
import type { PlannedGame } from '../../common/autoScheduler/types'
import { TEAM_TINTS } from '../../common/teamTints'
import { withQueryReplies } from '../../test/queryReplies'
import * as warnings from '../venues/fieldWarnings'
import * as ownership from '../venues/ownership'
import {
  crossoversOf,
  holdingOf,
  refreshPlacementFields,
  requireKeepsRules,
  ruleContext,
  runLeagueIds,
  visitorsDivisionsOf,
  withClosedDays
} from './placementChecks'
import type { Holding } from './rules'
import type { Snapshot } from './snapshot'

const WEST = 'sea_Westside_Majors'
const EAST = 'sea_Eastside_Majors'
const now = new Date('2027-01-01T00:00:00Z')

/** Westside and Eastside with their Majors in one group. */
const run = (): Snapshot => {
  const engine = twoLeagues()
  return {
    engine,
    run: {
      leagues: [
        {
          leagueId: 'lea_west',
          seasonId: 'szn_w',
          divisionIds: [WEST, 'sea_Westside_Minors']
        },
        {
          leagueId: 'lea_east',
          seasonId: 'szn_e',
          divisionIds: [EAST, 'sea_Eastside_Minors']
        }
      ],
      groups: [
        {
          id: 'grp_majors',
          name: 'Majors',
          tint: TEAM_TINTS[0],
          divisionIds: [WEST, EAST],
          interleagueGames: { [WEST]: 3, [EAST]: 3 },
          exhibition: false
        }
      ],
      countInBoth: true
    },
    existing: 'workAround',
    teamIds: null,
    replaceGameIds: [],
    knownGameIds: [],
    reschedules: [],
    divisions: [],
    fields: [],
    teams: []
  }
}

/** Westside's first Majors team at home on a Saturday morning. */
const game = (changes: Partial<PlannedGame> = {}): PlannedGame => ({
  key: 'added',
  divisionId: WEST,
  homeTeamId: 'tem_Westside_Majors_1',
  awayTeamId: 'tem_Eastside_Majors_1',
  exhibition: false,
  fieldId: 'fld_Westside_Majors',
  size: '50/70',
  startAt: '2027-03-06T16:00:00.000Z',
  endAt: '2027-03-06T17:30:00.000Z',
  ...changes
})

const refusal = (
  added: PlannedGame,
  others: Holding[] = [],
  snap = run()
): string | null => {
  try {
    requireKeepsRules(snap, added, others, now)
    return null
  } catch (error) {
    expect(error).property('status', 400)
    return (error as Error).message
  }
}

describe('the checks of a run of several leagues', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('knows a run’s leagues, or the one its preview is for', () => {
    expect(runLeagueIds(run(), 'lea_west')).deep.equals([
      'lea_west',
      'lea_east'
    ])
    const alone = run()
    delete alone.engine.leagues
    expect(runLeagueIds(alone, 'lea_west')).deep.equals(['lea_west'])
  })

  it('finds a crossover by its visitors’ division in the group', () => {
    const snap = run()
    const of = crossoversOf(snap)
    expect(of(game())).deep.equals({
      divisionId: EAST,
      group: snap.run?.groups[0]
    })
    // A division's own game, a division in no group, and a team of none.
    expect(of(game({ awayTeamId: 'tem_Westside_Majors_2' }))).equals(null)
    expect(of(game({ divisionId: 'sea_Westside_Minors' }))).equals(null)
    expect(of(game({ awayTeamId: 'tem_Eastside_Minors_1' }))).equals(null)
    expect(of(game({ awayTeamId: 'tem_nobody' }))).equals(null)

    // A team of both divisions plays the division's own game, unless the
    // engine placed it for the group.
    snap.engine.divisions[0] = {
      ...snap.engine.divisions[0],
      participants: [
        ...snap.engine.divisions[0].participants,
        'tem_Eastside_Majors_1'
      ]
    }
    const both = crossoversOf(snap)
    expect(both(game())).equals(null)
    expect(both(game({ groupId: 'grp_majors' }))?.divisionId).equals(EAST)

    snap.run = undefined
    expect(crossoversOf(snap)(game())).equals(null)
  })

  it('takes a visitor of two divisions of the group for the one that asks for more', () => {
    const NORTH = 'sea_Northside_Majors'
    const visitor = 'tem_Eastside_Majors_1'
    const from = (east: number, north: number): string | undefined => {
      const snap = run()
      const [group] = snap.run!.groups
      group.divisionIds.push(NORTH)
      group.interleagueGames = { [WEST]: 3, [EAST]: east, [NORTH]: north }
      snap.engine.divisions.push({
        ...snap.engine.divisions[0],
        id: NORTH,
        participants: [visitor, 'tem_Northside_Majors_1']
      })
      return crossoversOf(snap)(game())?.divisionId
    }
    expect(from(0, 4)).equals(NORTH)
    expect(from(4, 2)).equals(EAST)
    expect(from(3, 3)).equals(EAST)
  })

  it('accepts a crossover added by hand, and refuses a visitor from outside the group', () => {
    expect(refusal(game())).equals(null)
    const notTheirs = 'Choose two of Westside_Majors’s teams'
    expect(refusal(game({ awayTeamId: 'tem_Eastside_Minors_1' }))).equals(
      notTheirs
    )
    // The home team is the division's own, whoever visits.
    expect(
      refusal(
        game({
          homeTeamId: 'tem_Eastside_Majors_1',
          awayTeamId: 'tem_Westside_Majors_1'
        })
      )
    ).equals(notTheirs)
  })

  it('adds a crossover only on a day both divisions play, by each one’s dates and closed days', () => {
    const changed = (
      index: number,
      settings: Partial<Snapshot['engine']['divisions'][number]['settings']>
    ): Snapshot => {
      const snap = run()
      Object.assign(snap.engine.divisions[index].settings, settings)
      return snap
    }
    // The Majors of Westside, at home, and of Eastside, visiting.
    for (const [index, closed] of [
      [0, 'Westside_Majors is closed on this date.'],
      [
        2,
        'Eastside_Majors, the visiting team’s division, is closed on this date.'
      ]
    ] as const) {
      const { name } = run().engine.divisions[index]
      const outside = `Choose a day within ${name}’s dates`
      expect(
        refusal(game(), [], changed(index, { startsOn: '2027-03-07' }))
      ).equals(outside)
      expect(
        refusal(game(), [], changed(index, { endsOn: '2027-03-05' }))
      ).equals(outside)
      expect(
        refusal(game(), [], changed(index, { blackouts: ['2027-03-06'] }))
      ).equals(closed)
      // A day between two of its date windows, and any day once it has none.
      const [{ hours }] = run().engine.divisions[index].settings.windows
      for (const windows of [
        [
          { from: '2027-03-01', until: '2027-03-05', hours },
          { from: '2027-03-07', until: '2027-06-13', hours }
        ],
        []
      ])
        expect(refusal(game(), [], changed(index, { windows }))).equals(closed)
      // Stored without windows, its first and last dates alone are its days.
      const older = run()
      Reflect.deleteProperty(older.engine.divisions[index].settings, 'windows')
      expect(refusal(game(), [], older)).equals(null)
    }
    // Another division's days are not theirs.
    expect(
      refusal(
        game(),
        [],
        changed(3, { startsOn: '2027-03-07', blackouts: ['2027-03-06'] })
      )
    ).equals(null)
    // Nor are the visitors' days a game's of the home division alone.
    expect(
      refusal(
        game({ awayTeamId: 'tem_Westside_Majors_2' }),
        [],
        changed(2, { blackouts: ['2027-03-06'] })
      )
    ).equals(null)
  })

  /** The run once its Majors have left their group, a crossover filed. */
  const ungrouped = (): Snapshot => {
    const snap = run()
    snap.run!.groups = []
    delete snap.engine.groups
    snap.crossings = { filed: { crossDivisionId: EAST, countsInBoth: true } }
    return snap
  }

  it('knows a game’s visitors by its filing once no group joins its divisions', () => {
    const filed = game({ key: 'filed' })
    expect(visitorsDivisionsOf(ungrouped())(filed)).deep.equals([EAST])
    expect(visitorsDivisionsOf(ungrouped())(game())).deep.equals([])
    // Its visiting team’s own division in the group, then the one it was
    // filed with.
    const grouped = run()
    grouped.crossings = {
      filed: { crossDivisionId: 'sea_Eastside_Minors', countsInBoth: true }
    }
    expect(visitorsDivisionsOf(grouped)(filed)).deep.equals([
      EAST,
      'sea_Eastside_Minors'
    ])
    for (const index of [2, 3]) {
      const either = { ...grouped, engine: run().engine }
      either.engine.divisions[index].settings.blackouts = ['2027-03-06']
      expect(refusal(filed, [], either)).equals(
        `${either.engine.divisions[index].name}, the visiting team’s division, is closed on this date.`
      )
      expect(refusal(game(), [], either) == null).equals(index === 3)
    }

    expect(refusal(filed, [], ungrouped())).equals(null)
    const closed = ungrouped()
    closed.engine.divisions[2].settings.blackouts = ['2027-03-06']
    expect(refusal(filed, [], closed)).equals(
      'Eastside_Majors, the visiting team’s division, is closed on this date.'
    )
    const later = ungrouped()
    later.engine.divisions[2].settings.startsOn = '2027-03-07'
    expect(refusal(filed, [], later)).equals(
      'Choose a day within Eastside_Majors’s dates'
    )
  })

  it('holds a game to the days of the division it was filed with, out of the run, and nothing else of that division’s', () => {
    const filed = game({ key: 'filed' })
    const snap = run()
    snap.crossings = {
      filed: { crossDivisionId: 'sea_out', countsInBoth: true }
    }
    const north = (days: object): void => {
      snap.filedDivisions = { sea_out: { name: 'Northside Majors', ...days } }
    }
    // One that has saved no days closes none.
    north({})
    expect(refusal(filed, [], snap)).equals(null)
    north({ blackouts: ['2027-03-06'] })
    expect(refusal(filed, [], snap)).equals(
      'Northside Majors, the visiting team’s division, is closed on this date.'
    )
    // The same teams' other game may be on that day.
    expect(refusal(game(), [], snap)).equals(null)
    north({ startsOn: '2027-03-07', endsOn: '2027-06-13' })
    expect(refusal(filed, [], snap)).equals(
      'Choose a day within Northside Majors’s dates'
    )
    // Its own games are no game of the run: they fill no team's weekend.
    north({})
    const theirs = holdingOf(
      game({
        key: 'theirs',
        divisionId: 'sea_out',
        startAt: '2027-03-06T13:00:00.000Z',
        endAt: '2027-03-06T14:30:00.000Z',
        fieldId: 'fld_elsewhere'
      })
    )
    expect(refusal(filed, [theirs], snap)).equals(null)
    expect(ruleContext(snap, []).divisions.has('sea_out')).equals(false)
  })

  it('names, for the engine, the days a game it places again can’t be on, once for each pair of divisions', () => {
    const matchup = (
      key: string,
      changes: Partial<PlannedGame> = {}
    ): NonNullable<Snapshot['engine']['required']>[number] => {
      const { homeTeamId, awayTeamId, divisionId, exhibition } = game(changes)
      return { key, divisionId, homeTeamId, awayTeamId, exhibition }
    }
    const filing = { crossDivisionId: EAST, countsInBoth: true }
    const snap = ungrouped()
    snap.crossings = { filed: filing, second: filing }
    snap.engine.required = [
      matchup('filed'),
      matchup('own', { awayTeamId: 'tem_Westside_Majors_2' }),
      matchup('second', { awayTeamId: 'tem_Eastside_Majors_2' })
    ]
    const { settings } = snap.engine.divisions[2]
    settings.startsOn = '2027-03-04'
    settings.blackouts = ['2027-03-13']
    const { closedDays, required } = withClosedDays(snap)
    expect(closedDays).deep.equals([
      ['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-13']
    ])
    expect(required?.map(each => each.closed)).deep.equals([0, undefined, 0])
    expect(
      snap.engine.bookings.some(({ key }) => key.startsWith('closed:'))
    ).equals(false)

    // The engine works out a sent group's visitors' days, and no other's.
    const grouped = run()
    grouped.crossings = { filed: filing }
    grouped.engine.required = [matchup('filed')]
    grouped.engine.divisions[2].settings.blackouts = ['2027-03-13']
    expect(withClosedDays(grouped)).deep.equals({
      required: grouped.engine.required
    })
    delete grouped.engine.groups
    expect(withClosedDays(grouped).closedDays).deep.equals([['2027-03-13']])

    // Filed with another division than its team is in now: that one's days,
    // and both's where the group is not sent.
    const moved = run()
    moved.crossings = { filed: { ...filing, crossDivisionId: 'sea_out' } }
    moved.filedDivisions = {
      sea_out: { name: 'Northside Majors', blackouts: ['2027-03-20'] }
    }
    moved.engine.required = [matchup('filed')]
    moved.engine.divisions[2].settings.blackouts = ['2027-03-13']
    expect(withClosedDays(moved).closedDays).deep.equals([['2027-03-20']])
    delete moved.engine.groups
    expect(withClosedDays(moved).closedDays).deep.equals([
      ['2027-03-13', '2027-03-20']
    ])

    // A run that pairs teams by need names no game.
    expect(withClosedDays(run())).deep.equals({})
  })

  it('holds a crossover’s visitors to their own division’s weekly maximum', () => {
    const early = {
      startAt: '2027-03-06T13:00:00.000Z',
      endAt: '2027-03-06T14:30:00.000Z'
    }
    // The visitors' own game that Saturday, on their own field.
    const own = holdingOf(
      game({
        ...early,
        key: 'own',
        divisionId: EAST,
        homeTeamId: 'tem_Eastside_Majors_1',
        awayTeamId: 'tem_Eastside_Majors_2',
        fieldId: 'fld_Eastside_Majors'
      })
    )
    expect(refusal(game(), [own])).equals(
      'A team has reached its division’s maximum of 1 games on weekend in this week.'
    )
    const roomier = run()
    roomier.engine.divisions[2].settings.maxGamesOnWeekend = 2
    expect(refusal(game(), [own], roomier)).equals(null)
  })

  it('keeps a team of several divisions to the strictest of them', () => {
    const snap = run()
    const [first, second] = snap.engine.divisions
    snap.engine.divisions = [
      division(
        {
          doubleheaders: 'ifNecessary',
          maxGamesOnWeekdays: 1,
          maxGamesOnWeekend: 5
        },
        { id: first.id, participants: ['tem_a', 'tem_b'] }
      ),
      division(
        {
          doubleheaders: 'never',
          maxGamesOnWeekdays: 3,
          maxGamesOnWeekend: 2
        },
        { id: second.id, participants: ['tem_b'] }
      )
    ]
    const { limits } = ruleContext(snap, [])
    expect(limits?.get('tem_a')).deep.equals({
      divisionId: first.id,
      oneADay: false,
      weekdays: 1,
      weekend: 5
    })
    expect(limits?.get('tem_b')).deep.equals({
      divisionId: first.id,
      oneADay: true,
      weekdays: 1,
      weekend: 2
    })
  })

  it('names each division’s league in the context only once who owns the fields is read', () => {
    const snap = run()
    const role = {
      leagueId: 'lea_west',
      owners: new Map([['fld_Westside_Majors', ['lea_west']]])
    }
    const divisions = ruleContext(snap, [], undefined, role).divisions
    expect(divisions.get(WEST)).includes({ leagueId: 'lea_west', league: 0 })
    expect(divisions.get(EAST)).includes({ leagueId: 'lea_east', league: 1 })
    expect(ruleContext(snap, []).divisions.get(EAST)?.leagueId).equals(
      undefined
    )
  })
})

describe('refreshing the fields a run places on', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  const hours = (start: string, end: string): ReturnType<typeof hoursOn> =>
    hoursOn([6], start, end)
  /** The fields' facts and roles as read now: Westside keeps the venue. */
  const venue = (): void => {
    mock.method(
      warnings,
      'fieldFacts',
      async (_db: unknown, ids: string[]) =>
        new Map(
          ids.map(id => [
            id,
            { venueId: 'ven_park', availability: { timedBlackouts: [] } }
          ])
        )
    )
    mock.method(
      ownership,
      'venueRoles',
      async () =>
        new Map([
          ['ven_park', { owners: ['lea_west'], keepers: new Set(['lea_west']) }]
        ])
    )
  }

  it('reads three leagues’ times in one read, and gives each its own', async () => {
    venue()
    const snap = run()
    snap.engine.leagues = ['lea_west', 'lea_east', 'lea_north']
    // One field all three use, and one that is Westside's alone.
    const shared = field({
      id: 'fld_shared',
      availability: { ...field().availability, hours: hours('08:00', '18:00') }
    })
    snap.engine.fields = [
      {
        ...shared,
        availabilityByLeague: [
          shared.availability,
          shared.availability,
          shared.availability
        ]
      },
      leagueField('Westside_Majors', 0, 3, hours('08:00', '18:00'))
    ]
    await withQueryReplies(
      [
        [
          'league_id = any($1::text[])',
          [
            {
              league_id: 'lea_east',
              field_id: 'fld_shared',
              windows: [{ from: '2027-03-01', hours: hours('12:00', '16:00') }],
              blackouts: [],
              timed_blackouts: []
            }
          ],
          query => {
            expect(query.parameters).deep.equals([
              ['lea_west', 'lea_east', 'lea_north'],
              'fld_shared',
              'fld_Westside_Majors'
            ])
          }
        ]
      ],
      async db => {
        const owners = await refreshPlacementFields(
          db,
          ['lea_west', 'lea_east', 'lea_north'],
          snap,
          { now: () => now }
        )
        expect([...(owners ?? [])]).deep.equals([
          ['fld_shared', ['lea_west']],
          ['fld_Westside_Majors', ['lea_west']]
        ])
      }
    )
    const [one, two] = snap.engine.fields
    const [west, east, north] = one.availabilityByLeague ?? []
    // The times of the run's league, and each league's as it schedules.
    expect(one.availability).deep.equals(west)
    expect(west?.hours).deep.equals(hours('08:00', '18:00'))
    expect(west?.windows).equals(undefined)
    expect(east?.windows).deep.equals([
      { from: '2027-03-01', hours: hours('12:00', '16:00') }
    ])
    expect(north).deep.equals(west)
    // A league that does not use the field still does not.
    expect(two.availabilityByLeague?.slice(1)).deep.equals([null, null])
  })

  it('reads one league’s times by its id alone', async () => {
    venue()
    const snap = run()
    delete snap.engine.leagues
    snap.engine.fields = [field()]
    await withQueryReplies(
      [
        [
          '"league_id" = $1',
          [
            {
              league_id: 'lea_west',
              field_id: 'fld_one',
              windows: null,
              blackouts: ['2027-03-06'],
              timed_blackouts: []
            }
          ]
        ]
      ],
      async db => {
        await refreshPlacementFields(db, ['lea_west'], snap, {
          now: () => now
        })
      }
    )
    expect(snap.engine.fields[0].availability.blackouts).includes('2027-03-06')
    expect(snap.engine.fields[0]).not.property('availabilityByLeague')
  })
})
