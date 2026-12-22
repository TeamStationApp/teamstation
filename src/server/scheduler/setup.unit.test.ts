import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import type { FieldRanks } from '../../common/autoScheduler/fieldRanks'
import { withQueryReplies } from '../../test/queryReplies'
import {
  saveDivisionScheduleSettings,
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
