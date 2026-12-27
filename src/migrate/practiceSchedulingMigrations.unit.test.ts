import assert from 'node:assert/strict'

import { expect } from 'chai'
import { it } from 'mocha'
import type { Pool } from 'pg'

import { migrations } from './migrations'
import { migrateDown, migrateUp } from './runner'
import { withSeasonNames } from './testDatabase'

it('applies and rolls back the practice scheduling migrations from an existing database', async () => {
  const expected = [
    '134timedBlackouts',
    '135leagueFieldWindows',
    '136practiceOnlyFields',
    '137practiceSettings',
    '138practiceRuns',
    '139scheduleSends',
    '140scheduleSummaryTeams',
    '141venueMainFields',
    '142openByDefault'
  ]
  const start = migrations.findIndex(step => step.name === expected[0])
  expect(start).greaterThan(0)
  const catalog = migrations.slice(0, start + expected.length)
  const deployed = migrations.slice(0, start).map(step => step.name)
  const history = [...deployed]
  const ddl: string[] = []
  const pool = {
    query: async (sql: string) => {
      if (sql === 'show server_version_num')
        return { rows: [{ server_version_num: '180000' }] }
      if (sql.includes('to_regclass'))
        return { rows: [{ name: 'schema_migrations' }] }
      const names = sql.includes('order by name desc')
        ? history.slice(-expected.length).reverse()
        : history
      return { rows: names.map(name => ({ name })) }
    },
    connect: async () => ({
      release: () => undefined,
      query: async (sql: string, values: string[]) => {
        if (sql.startsWith('insert into schema_migrations'))
          history.push(values[0])
        if (sql.startsWith('delete from schema_migrations'))
          expect(history.pop()).equals(values[0])
        ddl.push(sql)
      }
    })
  } as unknown as Pool
  expect((await migrateUp(pool, catalog)).applied).deep.equals(expected)
  expect((await migrateUp(pool, catalog)).applied).deep.equals([])
  expect(await migrateDown(pool, catalog, expected.length)).deep.equals(
    [...expected].reverse()
  )
  expect(history).deep.equals(deployed)
  const appliedSql = ddl.join('\n')
  expect(appliedSql).includes('add column held boolean not null default false')
  expect(appliedSql).includes('drop table season_schedule_sends')
  expect(appliedSql).includes('create table practice_previews')
  // The kinds owners' priority adds go with practice conflicts, and the
  // order two games came in with them.
  expect(appliedSql).includes(
    "check(kind in ('conflict','outsideAvailability','fieldDeleted','sizeRemoved','practiceConflict','bookedOver','outsideOwnerTimes'))"
  )
  expect(appliedSql).includes(
    'add column other_later boolean not null default false'
  )
  expect(appliedSql).includes(
    "delete from game_field_warnings where kind in ('practiceConflict','bookedOver','outsideOwnerTimes')"
  )
  expect(appliedSql).includes(
    'alter table game_field_warnings drop column other_later'
  )
  expect(appliedSql).includes('drop table practice_previews')
  // A season's practice blackouts are its own, beside its date windows.
  const practiceSettings = ddl.find(sql =>
    sql.includes('create table season_practice_settings')
  )
  // Up to four other teams of the season may share a practice slot.
  expect(practiceSettings).includes(
    'share_teams smallint not null default 0 check (share_teams between 0 and 4)'
  )
  expect(practiceSettings).includes("blocks jsonb not null default '[]'")
  expect(practiceSettings).includes("blackouts date[] not null default '{}'")
  expect(practiceSettings).includes(
    "timed_blackouts jsonb not null default '[]'"
  )
  expect(appliedSql).includes('drop table season_practice_settings')
  expect(appliedSql).includes('primary key (league_id, field_id)')
  expect(appliedSql).includes('drop table league_field_windows')
  expect(appliedSql).includes('check (sizes <@ array[')
  expect(appliedSql).includes('check (cardinality(sizes) > 0 and sizes <@')
  expect(appliedSql).includes('Practice-only fields exist')
  // A venue with no live field gets a Main field, and the rollback removes
  // only the ones nothing points at.
  expect(appliedSql).includes(
    "select ts_make_id('fld'), v.id, 'Main field', '{}' from venues v"
  )
  expect(appliedSql).includes(
    'select 1 from season_practice_settings s where f.id = any(s.field_ids)'
  )
  // No date windows is an empty list, which a new venue starts with, and
  // the rollback puts the window with every day off back.
  expect(appliedSql).includes(
    "alter table venues alter column default_windows set default '[]'"
  )
  expect(appliedSql).includes(
    `alter table venues alter column default_windows set default '[{"from":"0001-01-01","hours":[]}]'`
  )
  for (const table of ['venues', 'venue_fields', 'season_schedule_settings']) {
    const column =
      table === 'venues' ? 'default_timed_blackouts' : 'timed_blackouts'
    expect(appliedSql).includes(
      `alter table ${table} add column ${column} jsonb not null default '[]'`
    )
    expect(appliedSql).includes(`alter table ${table} drop column ${column}`)
  }
})

it('keeps migration 136 applied when a practice-only field prevents restoring the size constraint', async () => {
  const statements: string[] = []
  const name = '136practiceOnlyFields'
  const migration = migrations.find(step => step.name === name)!
  const pool = {
    query: async () => ({ rows: [{ name }] }),
    connect: async () => ({
      release: () => undefined,
      query: async (sql: string) => {
        statements.push(sql)
        if (sql === migration.down) {
          expect(sql).includes(
            'exists (select 1 from venue_fields where cardinality(sizes) = 0)'
          )
          throw new Error(
            'Practice-only fields exist. Give them a game size before rolling back.'
          )
        }
      }
    })
  } as unknown as Pool
  await assert.rejects(
    migrateDown(pool, [migration]),
    /Practice-only fields exist/
  )
  expect(statements).deep.equals(['begin', migration.down, 'rollback'])
})

it('undoes 166 and 164 to 156 newest first around SQL written for the season tables, and applies them again though it throws', async () => {
  const undone = [
    '156seasonsToDivisions',
    '157thinSeasons',
    '158seasonPlayers',
    '159seasonDraftsAssessments',
    '160practiceWindows',
    '161fieldRanks',
    '162crossSchedule',
    '163crossDivisionGames',
    '164scheduleIndexes',
    '166slugs'
  ].map(name => migrations.find(step => step.name === name)!)
  const ran: string[] = []
  const run = async (sql: string): Promise<{ rows: unknown[] }> => {
    ran.push(sql)
    return { rows: [{ left: 0 }] }
  }
  await assert.rejects(
    withSeasonNames(run, async () => {
      ran.push('older SQL')
      throw new Error('refused')
    }),
    /refused/
  )
  const steps = [
    ...undone.map(step => step.down).reverse(),
    'older SQL',
    ...undone.map(step => step.up)
  ]
  expect(ran.slice(0, steps.length)).deep.equals(steps)
  // Then every row gets its slug again, and the triggers that mint the next.
  const slugs = ran.slice(steps.length).join('\n')
  expect(slugs).includes('insert into slugs').and.includes('create trigger')
})
