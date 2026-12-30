import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asCrossSchedule } from '../divisionScheduling'
import { TEAM_TINTS } from '../teamTints'
import {
  division,
  field,
  hoursOn,
  input,
  manyLeagues,
  twoLeagues
} from './fixtures.test'
import {
  type AskingDivision,
  autoCalculate,
  balanceMessage,
  type ColumnSpec,
  columnSpecsSteps,
  groupShortfall,
  MAX_RUN_COLUMNS,
  runColumns,
  totalColumns
} from './groups'
import { finishSteps } from './steps'
import type { EngineDivision, EngineInput } from './types'

/** Divisions as `[name, teams, # Games, # Interleague]`, each its own id. */
const asking = (
  ...divisions: Array<[string, number, number, number]>
): AskingDivision[] =>
  divisions.map(([name, teams, games, interleague]) => ({
    id: name,
    name,
    teams,
    games,
    interleague
  }))
const said = (...divisions: Parameters<typeof asking>): string | undefined =>
  balanceMessage(asking(...divisions))?.text
/** The same, marked where it is a warning. */
const marked = (...divisions: Parameters<typeof asking>): string => {
  const message = balanceMessage(asking(...divisions))
  if (message == null) return 'nothing'
  return `${message.warning ? 'Warning' : 'Note'}: ${message.text}`
}

describe('division groups: which division falls short', function () {
  it('names the one that asks for more than the others give, with the nearest number that works', function () {
    // Nine teams of 5 ask for 45, and the other five have 25.
    const short = groupShortfall(asking(['West', 9, 10, 5], ['East', 5, 10, 5]))
    expect(short?.division.id).equals('West')
    expect(short).includes({ short: 20, given: 25, nearest: 3 })
    // 50 for six teams: 8 a team comes nearest.
    expect(
      groupShortfall(asking(['West', 6, 20, 10], ['East', 5, 20, 10]))?.nearest
    ).equals(8)
  })

  it('names the largest that asks for any when the total is odd, the first on a tie', function () {
    const odd = (...divisions: Parameters<typeof asking>): unknown => {
      const found = groupShortfall(asking(...divisions))
      return [found?.division.id, found?.short]
    }
    expect(odd(['A', 3, 9, 3], ['B', 3, 9, 3], ['C', 3, 9, 3])).deep.equals([
      'A',
      1
    ])
    // 0 + 3 + 6 + 4 is odd, and the largest asks for none.
    expect(
      odd(['A', 9, 9, 0], ['B', 3, 9, 1], ['C', 3, 9, 2], ['D', 2, 9, 2])
    ).deep.equals(['B', 1])
  })

  it('names none where every game has an opponent, or none is asked for', function () {
    expect(groupShortfall(asking(['West', 4, 9, 5], ['East', 5, 9, 4]))).equals(
      null
    )
    expect(groupShortfall(asking(['West', 4, 9, 0], ['East', 5, 9, 0]))).equals(
      null
    )
  })
})

describe('division groups: what is said of the numbers', function () {
  it('says first that a division has more interleague games than games', function () {
    expect(marked(['West', 9, 4, 5], ['East', 5, 1, 2])).equals(
      'Warning: West: 5 interleague games are more than its 4 games. Raise its # Games, or lower its # Interleague.'
    )
    expect(marked(['West', 9, 0, 1], ['East', 9, 9, 1])).equals(
      'Warning: West: 1 interleague game is more than its 0 games. Raise its # Games, or lower its # Interleague.'
    )
  })

  it('asks for numbers where the others ask for none', function () {
    expect(marked(['West', 9, 9, 5], ['East', 5, 9, 0])).equals(
      'Warning: West asks for 45 interleague games, but East has none yet. Give it interleague games too.'
    )
    expect(
      marked(['West', 9, 9, 5], ['East', 5, 9, 0], ['North', 0, 9, 5])
    ).equals(
      'Warning: West asks for 45 interleague games, but the other divisions have none yet. Give them interleague games too.'
    )
  })

  it('advises nothing where the others have no teams', function () {
    expect(marked(['West', 1, 9, 1], ['East', 0, 9, 5])).equals(
      'Warning: West asks for 1 interleague game, but East has no teams yet.'
    )
    expect(
      marked(['West', 9, 9, 5], ['East', 0, 9, 5], ['North', 0, 9, 5])
    ).equals(
      'Warning: West asks for 45 interleague games, but the other divisions have no teams yet.'
    )
  })

  it('names the nearest number, and the other’s that would do instead', function () {
    expect(marked(['West', 9, 10, 5], ['East', 5, 10, 5])).equals(
      'Warning: West asks for 45 interleague games, but East has only 25 to give. Its teams would average about 3. Set West to 3, or raise East to 9.'
    )
    expect(
      marked(['West', 9, 10, 5], ['East', 2, 10, 5], ['North', 3, 10, 5])
    ).equals(
      'Warning: West asks for 45 interleague games, but the other divisions have only 25 to give. Its teams would average about 3. Set West to 3, or raise the others.'
    )
  })

  it('names no number the other can’t have', function () {
    expect(marked(['West', 9, 10, 5], ['East', 5, 8, 5])).equals(
      'Warning: West asks for 45 interleague games, but East has only 25 to give. Its teams would average about 3. Set West to 3.'
    )
  })

  it('never says to set a division to 0', function () {
    expect(marked(['West', 9, 10, 5], ['East', 2, 30, 2])).equals(
      'Warning: West asks for 45 interleague games, but East has only 4 to give. Raise East to 22.'
    )
    expect(marked(['West', 9, 10, 5], ['East', 2, 10, 2])).equals(
      'Warning: West asks for 45 interleague games, but East has only 4 to give. Raise East.'
    )
    expect(
      marked(['West', 9, 10, 5], ['East', 1, 10, 2], ['North', 1, 10, 2])
    ).equals(
      'Warning: West asks for 45 interleague games, but the other divisions have only 4 to give. Raise the others.'
    )
  })

  it('counts the teams that play one less, a warning past half of them', function () {
    // 24 against 21, then 20: three and four of six teams.
    expect(marked(['West', 6, 9, 4], ['East', 7, 9, 3])).equals(
      'Note: West: 3 of its 6 teams will play 3 interleague games instead of 4.'
    )
    expect(marked(['West', 6, 9, 4], ['East', 5, 9, 4])).equals(
      'Warning: West: 4 of its 6 teams will play 3 interleague games instead of 4.'
    )
    // One short because the total is odd.
    expect(
      marked(['West', 5, 9, 1], ['East', 4, 9, 1], ['North', 4, 9, 1])
    ).equals(
      'Note: West: 1 of its 5 teams will play 0 interleague games instead of 1.'
    )
    expect(marked(['West', 5, 9, 2], ['East', 3, 9, 3])).equals(
      'Note: West: 1 of its 5 teams will play 1 interleague game instead of 2.'
    )
  })

  it('says nothing where every team has its number', function () {
    expect(said(['West', 9, 10, 5], ['East', 5, 10, 9])).equals(undefined)
    expect(said(['West', 0, 10, 5], ['East', 0, 10, 9])).equals(undefined)
  })
})

describe('division groups: an equal share of interleague games', function () {
  it('gives each other division what comes nearest to as many games', function () {
    expect(
      autoCalculate(
        asking(['West', 9, 20, 4], ['East', 6, 20, 1], ['North', 5, 20, 1]),
        'West'
      )
    ).deep.equals({ East: 6, North: 8 })
  })

  it('takes the lower number where both leave as few games missed', function () {
    // 9 for two teams: 4 and 5 leave one game missed.
    expect(
      autoCalculate(asking(['West', 9, 20, 1], ['East', 2, 20, 1]), 'West')
    ).deep.equals({ East: 4 })
  })

  it('never passes a division’s # Games, or what a division can have', function () {
    expect(
      autoCalculate(asking(['West', 9, 20, 5], ['East', 5, 8, 5]), 'West')
    ).deep.equals({ East: 8 })
    const numbers = autoCalculate(
      asking(['West', 12, 60, 20], ['East', 4, 60, 1]),
      'West'
    )
    expect(numbers).deep.equals({ East: 40 })
    expect(
      asCrossSchedule({
        leagues: [],
        groups: [
          {
            id: 'grp_majors',
            name: 'Majors',
            tint: TEAM_TINTS[0],
            divisionIds: ['West', 'East'],
            interleagueGames: { West: 20, ...numbers },
            exhibition: false
          }
        ],
        countInterdivision: false,
        avoidCoachConflicts: false
      }).groups[0].interleagueGames
    ).deep.equals({ West: 20, East: 40 })
  })

  it('leaves out a division with no teams, and gives none from one', function () {
    const divisions = asking(['West', 9, 20, 4], ['East', 0, 20, 5])
    expect(autoCalculate(divisions, 'West')).deep.equals({})
    expect(autoCalculate(divisions, 'East')).deep.equals({})
    expect(autoCalculate(divisions, 'gone')).deep.equals({})
  })

  it('rounds each of more than ten to its nearest', function () {
    const many = asking(
      ['West', 9, 20, 4],
      ...Array.from(
        { length: 10 },
        (_, n): [string, number, number, number] => [
          `East ${n}`,
          8,
          n === 0 ? 3 : 20,
          1
        ]
      )
    )
    // 36 for 8 teams is 4.5.
    expect(Object.values(autoCalculate(many, 'West'))).deep.equals([
      3, 5, 5, 5, 5, 5, 5, 5, 5, 5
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
