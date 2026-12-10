import { expect } from 'chai'
import { it } from 'mocha'
import type { Pool } from 'pg'

import { migrations } from './migrations'
import { migrateDown, migrateUp } from './runner'

it('applies and rolls back the practice scheduling migrations from an existing database', async () => {
  const expected = ['134timedBlackouts', '135leagueFieldWindows']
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
  expect(appliedSql).includes('primary key (league_id, field_id)')
  expect(appliedSql).includes('drop table league_field_windows')
  for (const table of ['venues', 'venue_fields', 'season_schedule_settings']) {
    const column =
      table === 'venues' ? 'default_timed_blackouts' : 'timed_blackouts'
    expect(appliedSql).includes(
      `alter table ${table} add column ${column} jsonb not null default '[]'`
    )
    expect(appliedSql).includes(`alter table ${table} drop column ${column}`)
  }
})
