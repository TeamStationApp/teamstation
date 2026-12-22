import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import type { FieldRanks } from '../../common/autoScheduler/fieldRanks'
import type { CrossSchedule } from '../../common/divisionScheduling'
import { TEAM_TINTS } from '../../common/teamTints'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import {
  readableCrossSchedule,
  saveCrossSchedule,
  saveDivisionScheduleSettings,
  saveScheduleSetup,
  scheduleSetup,
  schedulingTeams
} from './setup'

/** Replies by the table each query reads: one division, one flagged team. */
function replies(query: CompiledQuery): unknown[] {
  const { sql } = query
  if (sql.includes('from "divisions"'))
    return [
      {
        id: 'div_a',
        name: 'Majors',
        year: 2027,
        timezone: 'America/Los_Angeles',
        league_id: 'lg_a',
        starts_on: '2027-03-01',
        ends_on: '2027-06-30'
      }
    ]
  if (sql.includes('from "division_teams"'))
    return ['tem_a', 'tem_b', 'tem_x'].map(id => ({
      division_id: 'div_a',
      team_id: id
    }))
  if (sql.includes('from "division_team_flags"'))
    return [{ division_id: 'div_a', team_id: 'tem_x' }]
  if (sql.includes('from "teams"'))
    return [
      { id: 'tem_a', name: 'Aces', kind: 'team' },
      { id: 'tem_b', name: 'Bears', kind: 'team' },
      { id: 'tem_x', name: 'Visitors', kind: 'team' }
    ]
  return []
}

describe('schedule setup participants', () => {
  it('lists a flagged team among the teams the scheduler gives games', async () => {
    await withQueryReplies(replies, async db => {
      expect(await schedulingTeams(db, 'div_a')).deep.equals([
        { id: 'tem_a', name: 'Aces', exhibition: false },
        { id: 'tem_b', name: 'Bears', exhibition: false },
        { id: 'tem_x', name: 'Visitors', exhibition: true }
      ])
    })
  })

  it('counts a flagged team as a participant and still counts the flag', async () => {
    await withQueryReplies(replies, async db => {
      const setup = await scheduleSetup(db, 'lg_a')
      expect(setup.divisions).has.length(1)
      const [division] = setup.divisions
      expect(division.participants).equals(3)
      expect(division.exhibitionTeams).equals(1)
      expect(division.teams.map(team => team.id)).deep.equals([
        'tem_a',
        'tem_b',
        'tem_x'
      ])
      expect(division.settings.fieldSize).equals('46/60')
    })
  })
})

describe('a division’s field priorities', () => {
  const stored = {
    division_id: 'div_a',
    field_ids: ['fld_a'],
    field_size: '46/60',
    game_minutes: 90,
    buffer_minutes: 15,
    regular_games: 8,
    exhibition_games: 0,
    doubleheaders: 'never',
    max_games_on_weekdays: 1,
    max_games_on_weekend: 1,
    prefer_game_on: 'weekend',
    starts_on: '2027-03-01',
    ends_on: '2027-06-30',
    blackouts: [],
    timed_blackouts: [],
    windows: [],
    field_ranks: { fld_a: 4.5 }
  }

  it('are in the setup, for games and for practices, the practices’ from one read of every division', async () => {
    const reads: unknown[][] = []
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "division_schedule_settings"'))
          return [stored]
        if (query.sql.includes('from "division_practice_settings"')) {
          reads.push([...query.parameters])
          return [
            {
              division_id: 'div_b',
              field_ids: ['fld_b'],
              field_ranks: { fld_b: 9 }
            }
          ]
        }
        const rows = replies(query)
        return query.sql.includes('from "divisions"')
          ? [...rows, { ...(rows[0] as object), id: 'div_b', name: 'Minors' }]
          : rows
      },
      async db => {
        const setup = await scheduleSetup(db, 'lg_a')
        expect(
          setup.divisions.map(({ settings, practices }) => [
            settings.fieldRanks,
            practices
          ])
        ).deep.equals([
          [{ fld_a: 4.5 }, { fieldIds: [], fieldRanks: {} }],
          [{}, { fieldIds: ['fld_b'], fieldRanks: { fld_b: 9 } }]
        ])
      }
    )
    expect(reads).deep.equals([['div_a', 'div_b']])
  })

  it('are written only when the save has them', async () => {
    const sent: Array<FieldRanks | undefined> = [undefined, { fld_a: 2.5 }, {}]
    for (const fieldRanks of sent) {
      let written: string | undefined
      await withQueryReplies(
        query => {
          if (query.sql.startsWith('insert into "division_schedule_settings"'))
            written = `${query.sql} ${JSON.stringify(query.parameters)}`
          return query.sql.includes('from "division_schedule_settings"')
            ? [stored]
            : replies(query)
        },
        async db => {
          const saved = await saveDivisionScheduleSettings(db, 'div_a', {
            fieldIds: [],
            fieldSize: '46/60',
            gameMinutes: 90,
            bufferMinutes: 15,
            regularGames: 8,
            exhibitionGames: 0,
            doubleheaders: 'never',
            startsOn: '2027-03-01',
            endsOn: '2027-06-30',
            blackouts: [],
            windows: [],
            fieldRanks
          })
          expect(saved.settings.fieldRanks).deep.equals({ fld_a: 4.5 })
        }
      )
      if (fieldRanks == null) expect(written).not.includes('field_ranks')
      else {
        expect(written).includes('"field_ranks"')
        expect(written).includes(JSON.stringify(JSON.stringify(fieldRanks)))
      }
    }
  })
})

it('reads a league’s setup in 15 statements, however many divisions it has had', async () => {
  const counts: number[] = []
  for (const past of [0, 1, 60]) {
    let statements = 0
    await withQueryReplies(
      query => {
        statements++
        const { sql } = query
        if (sql.includes('from "league_schedule_setups"'))
          return [
            {
              league_id: 'lg_a',
              division_ids: ['div_a'],
              field_ids: ['fld_a'],
              added_field_ids: ['fld_a'],
              avoid_head_coach_conflicts: true
            }
          ]
        // A league with a field reads who owns its venue as well.
        if (sql.includes('from "venue_fields" inner join "venues"'))
          return [
            {
              id: 'fld_a',
              name: 'Field 1',
              venue_id: 'ven_a',
              venue_name: 'Example Park',
              sizes: ['46/60'],
              starts_on: null,
              ends_on: null,
              deleted_at: null,
              by_venue: false
            }
          ]
        const rows = replies(query)
        return sql.includes('from "divisions"')
          ? [
              ...rows,
              ...Array.from({ length: past }, (_, index) => ({
                ...(rows[0] as object),
                id: `div_${index}`,
                year: 2026 - index
              }))
            ]
          : rows
      },
      async db => {
        expect((await scheduleSetup(db, 'lg_a')).divisions).length(past + 1)
      }
    )
    counts.push(statements)
  }
  expect(counts).deep.equals([15, 15, 15])
})

describe('one season of a league’s setup', () => {
  /** The statement that reads the divisions, for this season. */
  const divisionsRead = async (
    seasonId: string | null | undefined
  ): Promise<{
    sql: string
    parameters: readonly unknown[]
    count: number
  }> => {
    const queries: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        queries.push(query)
        return replies(query)
      },
      async db => {
        await scheduleSetup(db, 'lg_a', { seasonId })
      }
    )
    const { sql, parameters } = queries.find(query =>
      query.sql.includes('from "divisions"')
    )!
    return { sql, parameters, count: queries.length }
  }

  it('is read by its own statement, for a season or for none, in as many as the whole', async () => {
    const whole = await divisionsRead(undefined)
    expect(whole.sql).not.includes('"season_id" =')
    expect(whole.sql).not.includes('"season_id" is')
    const season = await divisionsRead('szn_a')
    expect(season.sql).includes('"league_id" = $1 and "season_id" = $2')
    expect(season.parameters).deep.equals(['lg_a', 'szn_a'])
    const none = await divisionsRead(null)
    expect(none.sql).includes('"league_id" = $1 and "season_id" is null')
    expect(none.parameters).deep.equals(['lg_a'])
    expect([season.count, none.count]).deep.equals([whole.count, whole.count])
  })
})

describe('what a run takes in', () => {
  const run: CrossSchedule = {
    leagues: [
      { leagueId: 'lg_b', seasonId: 'szn_b' },
      { leagueId: 'lg_c', seasonId: 'szn_c' }
    ],
    groups: [
      {
        id: 'grp_a',
        name: 'Majors',
        tint: TEAM_TINTS[0],
        divisionIds: ['div_a', 'div_b', 'div_c'],
        interleagueGames: 2,
        exhibition: false
      }
    ],
    countInBoth: false
  }
  const actor = { userId: 'reader', scopes: [], isAdmin: false }
  afterEach(() => {
    mock.restoreAll()
  })

  it('is saved in one statement of its own column, with no lock and no read', async () => {
    await withQueryReplies(
      [
        [
          'insert into "league_schedule_setups" ("league_id", "cross_schedule")',
          [{ cross_schedule: run }],
          query => {
            expect(query.sql).includes('do update set "cross_schedule" = ')
            expect(query.sql).not.includes('updated_at')
            expect(query.parameters).includes(JSON.stringify(run))
          }
        ]
      ],
      async db => {
        expect(await saveCrossSchedule(db, 'lg_a', run)).deep.equals(run)
      }
    )
  })

  /** What a reader who administers these leagues is shown. */
  const shown = async (
    leagueIds: string[],
    divisions: Array<[string, string, string | null]>,
    seasonId?: string | null,
    isAdmin = false
  ): Promise<CrossSchedule> => {
    mock.method(access, 'adminScopes', async () => ({
      leagueIds: new Set(leagueIds),
      isAdmin
    }))
    let answer = run
    await withQueryReplies(
      [
        [
          'from "divisions"',
          divisions.map(([id, league, season]) => ({
            id,
            league_id: league,
            season_id: season
          }))
        ]
      ],
      async db => {
        answer = await readableCrossSchedule(db, actor, 'lg_a', run, seasonId)
      }
    )
    mock.restoreAll()
    return answer
  }
  const ALL: Array<[string, string, string | null]> = [
    ['div_a', 'lg_a', 'szn_a'],
    ['div_b', 'lg_b', 'szn_b'],
    ['div_c', 'lg_c', 'szn_c']
  ]
  const members = (answer: CrossSchedule): string[][] =>
    answer.groups.map(group => group.divisionIds)

  it('is shown whole to somebody who administers its leagues, in the season it was opened on or any', async () => {
    for (const seasonId of ['szn_a', undefined])
      expect(await shown(['lg_b', 'lg_c'], ALL, seasonId)).deep.equals(run)
    expect(await shown([], ALL, 'szn_a', true)).deep.equals(run)
  })

  it('leaves out a league they do not administer, a division gone or of another season, and a group left with one', async () => {
    const without = await shown(['lg_b'], ALL, 'szn_a')
    expect(without.leagues).deep.equals([run.leagues[0]])
    expect(members(without)).deep.equals([['div_a', 'div_b']])
    // The run's own division is of last season.
    expect(members(await shown(['lg_b', 'lg_c'], ALL, 'szn_now'))).deep.equals([
      ['div_b', 'div_c']
    ])
    expect(
      members(await shown(['lg_b', 'lg_c'], ALL.slice(1, 2), 'szn_a'))
    ).deep.equals([])
  })

  it('reads nothing when it takes in nothing', async () => {
    const nothing = { leagues: [], groups: [], countInBoth: true }
    await withQueryReplies([], async db => {
      expect(
        await readableCrossSchedule(db, actor, 'lg_a', nothing, null)
      ).equals(nothing)
    })
  })
})

it('keeps the divisions chosen in the league’s other seasons when one season’s are chosen', async () => {
  let written: readonly unknown[] = []
  await withQueryReplies(
    query => {
      const { sql } = query
      if (sql.startsWith('insert into "league_schedule_setups"')) {
        written = query.parameters
        return []
      }
      // The chosen divisions of any other season.
      if (sql.includes('season_id is distinct from')) {
        expect(query.parameters).deep.equals(['lg_a', 'lg_a', 'szn_a'])
        return [{ id: 'div_past' }]
      }
      return sql.includes('pg_advisory') ? [] : replies(query)
    },
    async db => {
      await saveScheduleSetup(db, 'lg_a', {
        seasonId: 'szn_a',
        divisionIds: ['div_a'],
        fieldIds: []
      })
    }
  )
  expect(written).deep.include(['div_past', 'div_a'])
})
