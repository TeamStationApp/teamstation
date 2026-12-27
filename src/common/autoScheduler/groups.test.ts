import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  division,
  field,
  hoursOn,
  input,
  leagueTeams,
  manyLeagues,
  twoLeagues
} from './fixtures.test'
import {
  type ColumnSpec,
  columnSpecsSteps,
  groupBalance,
  MAX_RUN_COLUMNS,
  runColumns,
  totalColumns
} from './groups'
import { finishSteps } from './steps'
import type { EngineDivision, EngineGroup, EngineInput } from './types'

/** A group of these divisions at one number, or at one for each. */
const group = (
  divisionIds: string[],
  games: number | number[]
): EngineGroup => ({
  id: 'grp_majors',
  divisionIds,
  interleagueGames: Object.fromEntries(
    divisionIds.map((id, i) => [
      id,
      typeof games === 'number' ? games : games[i]
    ])
  )
})

describe('division groups: how the crossovers add up', function () {
  it('names the team that plays one fewer when the total is odd', function () {
    const { odd, short } = groupBalance(group(['west', 'east'], 3), {
      west: leagueTeams('west', 2),
      east: leagueTeams('east', 3)
    })
    expect(odd).deep.equals({ divisionId: 'east', teamId: 'tem_east_3' })
    // Three teams of 3 need 9 crossovers; the other two teams play 6.
    expect(short).deep.equals([{ divisionId: 'east', wanted: 9, available: 6 }])
  })

  it('names the first of equally large divisions’ last team', function () {
    const { odd, short } = groupBalance(group(['a', 'b', 'c'], 3), {
      a: leagueTeams('a', 3),
      b: leagueTeams('b', 3),
      c: leagueTeams('c', 3)
    })
    expect(odd).deep.equals({ divisionId: 'a', teamId: 'tem_a_3' })
    expect(short).deep.equals([])
  })

  it('finds a division whose crossovers the others cannot supply', function () {
    const { odd, short } = groupBalance(group(['west', 'east'], 4), {
      west: leagueTeams('west', 6),
      east: leagueTeams('east', 2)
    })
    expect(odd).equals(null)
    expect(short).deep.equals([
      { divisionId: 'west', wanted: 24, available: 8 }
    ])
  })

  it('counts each division by its own number', function () {
    const teams = {
      west: leagueTeams('west', 9),
      east: leagueTeams('east', 5)
    }
    // Nine teams of 5 ask for 45, and the other five have 25.
    expect(groupBalance(group(['west', 'east'], 5), teams)).deep.equals({
      odd: null,
      short: [{ divisionId: 'west', wanted: 45, available: 25 }]
    })
    expect(
      groupBalance(group(['west', 'east'], [3, 5]), teams).short
    ).deep.equals([{ divisionId: 'west', wanted: 27, available: 25 }])
    // Four teams of 5 and five of 4 come out even.
    expect(
      groupBalance(group(['west', 'east'], [5, 4]), {
        west: leagueTeams('west', 4),
        east: leagueTeams('east', 5)
      })
    ).deep.equals({ odd: null, short: [] })
  })

  it('never names the team of a division that asks for no crossover', function () {
    const teams = {
      a: leagueTeams('a', 9),
      b: leagueTeams('b', 3),
      c: leagueTeams('c', 3),
      d: leagueTeams('d', 2)
    }
    // 0 + 3 + 6 + 4 is odd.
    expect(
      groupBalance(group(['a', 'b', 'c', 'd'], [0, 1, 2, 2]), teams)
    ).deep.equals({ odd: { divisionId: 'b', teamId: 'tem_b_3' }, short: [] })
    expect(groupBalance(group(['a', 'b'], [0, 1]), teams).short).deep.equals([
      { divisionId: 'b', wanted: 3, available: 0 }
    ])
    expect(groupBalance(group(['a', 'b'], 0), teams)).deep.equals({
      odd: null,
      short: []
    })
  })

  it('finds nothing wrong with even divisions, and only shortage alone', function () {
    const even = groupBalance(group(['west', 'east'], 3), {
      west: leagueTeams('west', 4),
      east: leagueTeams('east', 4)
    })
    expect(even).deep.equals({ odd: null, short: [] })
    const alone = groupBalance(group(['west', 'gone'], 2), {
      west: leagueTeams('west', 4)
    })
    expect(alone.short).deep.equals([
      { divisionId: 'west', wanted: 8, available: 0 }
    ])
  })
})

describe('division groups: the size of a run’s model', function () {
  this.timeout(60_000)

  it('counts three 10-team divisions on 300 slots: 40,500 and the group’s 180,000', function () {
    expect(runColumns(manyLeagues([10, 10, 10], 12, 0))).equals(40_500)
    expect(runColumns(manyLeagues([10, 10, 10], 12, 4))).equals(
      40_500 + 180_000
    )
  })

  it('counts the largest supported run under the limit, and a league more over it', function () {
    expect(runColumns(manyLeagues([10, 10, 10], 12, 4, 8))).equals(245_700)
    expect(runColumns(manyLeagues([10, 10, 10, 10], 12, 4, 8))).equals(447_600)
  })

  it('counts no crossover of a division that asks for none', function () {
    const pairs = (games: number[]): number =>
      runColumns(manyLeagues([10, 10, 10], 12, games)) - 40_500
    expect(pairs([4, 2, 6])).equals(180_000)
    // Two divisions of 10 teams, each visiting the other in 300 slots.
    expect(pairs([4, 0, 6])).equals(2 * 10 * 10 * 300)
    expect(pairs([4, 0, 0])).equals(0)
    expect(pairs([0, 0, 0])).equals(0)
  })

  it('counts a visitor only on days its own division plays', function () {
    const run = manyLeagues([2, 2], 4, 2)
    // One pair of each division's in 300 slots, and 2 × 2 crossovers each way.
    expect(runColumns(run)).equals(2 * 300 + 2 * 4 * 300)
    run.divisions[1].settings.startsOn = '2027-03-11'
    run.divisions[1].settings.blackouts = ['2027-04-01']
    // Eastward and westward alike, 11 days of 4 slots fewer.
    expect(runColumns(run)).equals(300 + 256 + 2 * 4 * 256)
  })

  it('counts no visitor between its own division’s date windows', function () {
    const run = manyLeagues([2, 2], 4, 2)
    const { settings } = run.divisions[1]
    const [{ hours }] = settings.windows
    // March, then May on: 45 of the 75 days of 4 slots.
    settings.windows = [
      { from: '2027-05-01', hours },
      { from: '2027-03-01', until: '2027-03-31', hours }
    ]
    expect(runColumns(run)).equals(300 + 180 + 2 * 4 * 180)
    // With no windows it plays on no day: Westside's own games alone.
    settings.windows = []
    expect(runColumns(run)).equals(300)
  })

  it('counts only the teams of a partial run, and a field no league’s times open as nothing', function () {
    const run = twoLeagues()
    const all = runColumns(run)
    const partial = runColumns({
      ...run,
      teamIds: run.divisions[0].participants
    })
    expect(partial).greaterThan(0).and.lessThan(all)
    const [first, ...others] = run.fields
    const closed = {
      ...run,
      fields: [{ ...first, availabilityByLeague: [null, null] }, ...others]
    }
    expect(runColumns(closed)).lessThan(all)
  })

  it('counts the starts that pack against another division’s games, and a shared head coach’s', function () {
    const hours = hoursOn([6], '08:00', '18:00')
    const own = (
      id: string,
      teams: string[],
      gameMinutes: number
    ): EngineDivision =>
      division(
        {
          gameMinutes,
          startsOn: '2027-03-06',
          endsOn: '2027-03-06',
          windows: [{ from: '2027-03-06', hours }]
        },
        { id, participants: teams }
      )
    const divisions = [
      own('sea_long', ['tem_hawks', 'tem_owls'], 90),
      own('sea_short', ['tem_foxes', 'tem_bears'], 60)
    ]
    const onGrid = runColumns(input({ divisions: [divisions[0]] }))
    const short = runColumns(input({ divisions: [divisions[1]] }))
    const together = runColumns(input({ divisions }))
    expect(onGrid).equals(6)
    expect(short).equals(8)
    expect(together).greaterThan(onGrid + short)
    // On fields of their own, only the shared coach's starts are added.
    const apart = {
      divisions: [
        divisions[0],
        {
          ...divisions[1],
          settings: { ...divisions[1].settings, fieldIds: ['fld_two'] }
        }
      ],
      fields: [field(), field({ id: 'fld_two' })]
    }
    expect(runColumns(input(apart))).equals(onGrid + short)
    expect(
      runColumns(
        input({
          ...apart,
          headCoaches: { tem_hawks: 'usr_one', tem_foxes: 'usr_one' }
        })
      )
    ).greaterThan(onGrid + short)
    // Games of another size also need the field's switch time.
    const sizes = {
      divisions: [
        divisions[0],
        {
          ...divisions[1],
          settings: { ...divisions[1].settings, fieldSize: '46/60' as const }
        }
      ]
    }
    expect(runColumns(input(sizes))).greaterThan(onGrid + short)
  })

  /** The columns told under a limit, and in how many steps. */
  const under = (
    run: EngineInput,
    limit: number
  ): { specs: ColumnSpec[]; steps: number } => {
    const counted = columnSpecsSteps(run, limit)
    for (let steps = 0; ; steps++) {
      const step = counted.next()
      if (step.done === true) return { specs: step.value, steps }
    }
  }
  /** Runs of every kind of start: packed, shared, closed, partial, late. */
  const kinds = (): Record<string, EngineInput> => {
    const leagues = twoLeagues()
    const [west, , east] = leagues.divisions
    const shared = (gameMinutes: number, id: string): EngineDivision =>
      division({ gameMinutes, fieldIds: ['fld_one', 'fld_two'] }, { id })
    const divisions = [90, 75, 60].map(each => shared(each, `sea_${each}`))
    const fields = [field(), field({ id: 'fld_two' })]
    return {
      'fields of their own': leagues,
      'days one division is closed': {
        ...leagues,
        divisions: leagues.divisions.map(each =>
          each === east
            ? {
                ...each,
                settings: {
                  ...each.settings,
                  startsOn: '2027-03-11',
                  blackouts: ['2027-04-01', '2027-04-03']
                }
              }
            : each
        )
      },
      'some of the teams': {
        ...leagues,
        teamIds: [...west.participants.slice(1), ...east.participants]
      },
      'a shared head coach': {
        ...leagues,
        divisions: leagues.divisions.map(each =>
          each === west
            ? { ...each, settings: { ...each.settings, gameMinutes: 60 } }
            : each
        ),
        headCoaches: {
          [west.participants[0]]: 'usr_one',
          [east.participants[0]]: 'usr_one'
        }
      },
      'shared fields': input({ divisions, fields }),
      'a run under way': input({
        divisions,
        fields,
        notBefore: Date.parse('2027-04-03T15:22:00Z')
      }),
      'a game of no whole step': input({
        divisions: [shared(62, 'sea_odd'), divisions[0]],
        fields
      })
    }
  }

  it('never refuses, by the starts on the grid alone, a run that fits', function () {
    for (const [name, run] of Object.entries(kinds())) {
      const full = finishSteps(columnSpecsSteps(run))
      const columns = totalColumns(full)
      const least = under(run, 0).specs
      expect(totalColumns(least), name).greaterThan(0).and.at.most(columns)
      // It is told part by part, and no part is too high.
      expect(
        least.map(({ kind, id }) => [kind, id]),
        name
      ).deep.equals(full.map(({ kind, id }) => [kind, id]))
      least.forEach((spec, i) => {
        expect(spec.columns, `${name}: ${spec.id}`).at.most(full[i].columns)
      })
      // At a limit it just fits, it is counted whole.
      expect(under(run, columns).specs, name).deep.equals(full)
    }
    // The starts that pack are more than the grid's, so these two differ.
    const packed = kinds()['shared fields']
    expect(totalColumns(under(packed, 0).specs)).lessThan(runColumns(packed))
  })

  it('counts a run just under the engine’s limit whole, and one just over it by its grid', function () {
    const near = (minors: number): EngineInput =>
      manyLeagues([10, 10, 10, 9], 12, 4, minors)
    const fits = under(near(3), MAX_RUN_COLUMNS)
    expect(totalColumns(fits.specs)).equals(396_900)
    expect(fits.specs).deep.equals(finishSteps(columnSpecsSteps(near(3))))
    const over = under(near(4), MAX_RUN_COLUMNS)
    expect(totalColumns(over.specs)).equals(400_500)
    expect(runColumns(near(4))).equals(400_500)
    // The one refused is never counted slot by slot.
    expect(over.steps).lessThan(fits.steps / 1.5)
  })
})
