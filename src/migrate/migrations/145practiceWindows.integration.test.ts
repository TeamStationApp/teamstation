import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration145PracticeWindows as migration } from './145practiceWindows'
import { migrations } from './index'

const window = (from: string, until: string): Record<string, unknown> => ({
  from,
  until,
  hours: [{ weekday: 1, start: '16:00', end: '19:00' }],
  weekdayPractices: 1,
  weekendPractices: 0
})
const SPRING = window('2027-03-01', '2027-05-31')
const SUMMER = window('2027-06-01', '2027-07-31')

describe('practice windows migration', function () {
  this.timeout(120000)
  const name = `teamstation_practice_windows_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const columns = async (): Promise<string[]> =>
    (
      await pool.query<{ column_name: string }>(
        `select column_name from information_schema.columns
           where table_name = 'division_practice_settings'
             and column_name in ('practice_minutes', 'same_slot', 'share_teams', 'team_preferences')
           order by column_name`
      )
    ).rows.map(row => row.column_name)
  const blocks = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries(
      (
        await pool.query<{ division_id: string; blocks: unknown }>(
          'select division_id, blocks from division_practice_settings'
        )
      ).rows.map(row => [row.division_id, row.blocks])
    )

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into divisions (id, name, year, starts_on, ends_on, timezone) values
         ('div_two', 'Majors', 2027, '2027-03-01', '2027-07-31', 'UTC'),
         ('div_none', 'Minors', 2027, '2027-03-01', '2027-07-31', 'UTC'),
         ('div_plain', 'Juniors', 2027, '2027-03-01', '2027-07-31', 'UTC')`
    )
    await pool.query(
      `insert into division_practice_settings
         (division_id, practice_minutes, same_slot, share_teams, blocks) values
         ('div_two', 120, false, 2, $1),
         ('div_none', 60, false, 1, '[]')`,
      [JSON.stringify([SPRING, SUMMER])]
    )
    await pool.query(
      `insert into division_practice_settings (division_id, blocks)
         values ('div_plain', $1)`,
      [JSON.stringify([SPRING])]
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('copies the division’s length, same day and sharing into each window, in order, and drops the columns', async () => {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    const own = { practiceMinutes: 120, sameSlot: false, shareTeams: 2 }
    expect(await blocks()).deep.equals({
      div_two: [
        { ...SPRING, ...own },
        { ...SUMMER, ...own }
      ],
      div_none: [],
      div_plain: [
        { ...SPRING, practiceMinutes: 90, sameSlot: true, shareTeams: 0 }
      ]
    })
    expect(await columns()).deep.equals(['team_preferences'])
    const { rows } = await pool.query<{ team_preferences: unknown }>(
      'select distinct team_preferences from division_practice_settings'
    )
    expect(rows).deep.equals([{ team_preferences: {} }])
  })

  it('restores the columns from the first window, or their defaults without one, with their checks', async () => {
    await pool.query(
      `update division_practice_settings
         set blocks = jsonb_set(blocks, '{1,practiceMinutes}', '30')
         where division_id = 'div_two'`
    )
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await columns()).deep.equals([
      'practice_minutes',
      'same_slot',
      'share_teams'
    ])
    const { rows } = await pool.query(
      `select division_id, practice_minutes, same_slot, share_teams
         from division_practice_settings order by division_id`
    )
    expect(rows).deep.equals([
      {
        division_id: 'div_none',
        practice_minutes: 90,
        same_slot: true,
        share_teams: 0
      },
      {
        division_id: 'div_plain',
        practice_minutes: 90,
        same_slot: true,
        share_teams: 0
      },
      {
        division_id: 'div_two',
        practice_minutes: 120,
        same_slot: false,
        share_teams: 2
      }
    ])
    expect(await blocks()).deep.equals({
      div_two: [SPRING, SUMMER],
      div_none: [],
      div_plain: [SPRING]
    })
    for (const change of ['practice_minutes = 45', 'share_teams = 5']) {
      let refused = ''
      await pool
        .query(`update division_practice_settings set ${change}`)
        .catch((error: unknown) => {
          refused = String(error)
        })
      expect(refused, change).includes('check constraint')
    }
  })
})
