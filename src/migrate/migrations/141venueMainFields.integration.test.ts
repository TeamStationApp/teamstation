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
import { migration141VenueMainFields as migration } from './141venueMainFields'
import { migrations } from './index'

/** The venues the rollback reads, each with its Main field put to one use. */
const kept = [
  'ven_game',
  'ven_practice',
  'ven_practice_list',
  'ven_setup',
  'ven_added',
  'ven_season'
]
const removed = ['ven_empty', 'ven_deleted', 'ven_windows']

describe('venue Main fields migration', function () {
  this.timeout(120000)
  const name = `teamstation_venue_main_fields_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const liveFields = async (
    venueId: string
  ): Promise<Array<{ name: string; sizes: string[] }>> =>
    (
      await pool.query<{ name: string; sizes: string[] }>(
        'select name, sizes from venue_fields where venue_id = $1 and deleted_at is null order by name',
        [venueId]
      )
    ).rows
  const mainFieldOf = async (venueId: string): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      "select id from venue_fields where venue_id = $1 and name = 'Main field' and deleted_at is null",
      [venueId]
    )
    expect(rows, venueId).length(1)
    return rows[0].id
  }
  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    const venues = [
      ...kept,
      ...removed,
      'ven_live',
      'ven_sized',
      'ven_renamed',
      'ven_sibling',
      'ven_before'
    ]
    await pool.query(
      `insert into venues (id, google_place_id, name, latitude, longitude, timezone)
        select id, id, 'Park', 0, 0, 'UTC' from unnest($1::text[]) id`,
      [venues]
    )
    await pool.query(`
      insert into venue_fields (id, venue_id, name, sizes, deleted_at)
        values ('fld_gone', 'ven_deleted', 'Old diamond', '{50/70}', now());
      insert into venue_fields (id, venue_id, name, sizes)
        values ('fld_live', 'ven_live', 'Diamond', '{50/70}');
      insert into venue_fields (id, venue_id, name, sizes)
        values ('fld_before', 'ven_before', 'Main field', '{}');
      insert into teams (id, name) values ('tem_home', 'Hosts'), ('tem_away', 'Visitors');
      insert into leagues (id, name) values ('lea_one', 'Demo League');
      insert into seasons (id, name, year, league_id, starts_on, ends_on)
        values ('sea_one', 'Demo Season', 2027, 'lea_one', '2027-03-01', '2027-05-31');
    `)
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('gives a sizeless Main field to each venue with no live field, and none to a venue with one', async () => {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await liveFields('ven_empty')).deep.equals([
      { name: 'Main field', sizes: [] }
    ])
    expect(await liveFields('ven_deleted')).deep.equals([
      { name: 'Main field', sizes: [] }
    ])
    expect(
      (
        await pool.query(
          "select deleted_at is not null as gone from venue_fields where id = 'fld_gone'"
        )
      ).rows
    ).deep.equals([{ gone: true }])
    expect(await liveFields('ven_live')).deep.equals([
      { name: 'Diamond', sizes: ['50/70'] }
    ])
    expect(await mainFieldOf('ven_before')).equals('fld_before')
    expect(await mainFieldOf('ven_empty')).match(/^fld_[A-Za-z0-9_-]{16}$/)
  })

  it('rolls back only the Main fields it made that nothing points at', async () => {
    const ids = Object.fromEntries(
      await Promise.all(
        [...kept, ...removed, 'ven_sized', 'ven_renamed', 'ven_sibling'].map(
          async venueId => [venueId, await mainFieldOf(venueId)] as const
        )
      )
    )
    await pool.query(
      `insert into games (id, home_team_id, away_team_id, season_id, start_at, field_id, field_size)
         values ('gam_one', 'tem_home', 'tem_away', 'sea_one', '2027-03-13T14:00Z', $1, '50/70')`,
      [ids.ven_game]
    )
    await pool.query(
      `insert into team_events (id, team_id, title, start_at, field_id, season_id)
         values ('evt_one', 'tem_home', 'Practice', '2027-03-02T17:00Z', $1, 'sea_one')`,
      [ids.ven_practice]
    )
    await pool.query(
      'insert into season_practice_settings (season_id, field_ids) values ($1, $2)',
      ['sea_one', [ids.ven_practice_list]]
    )
    await pool.query(
      'insert into league_schedule_setups (league_id, field_ids, added_field_ids) values ($1, $2, $3)',
      ['lea_one', [ids.ven_setup], [ids.ven_added]]
    )
    await pool.query(
      `insert into season_schedule_settings (season_id, field_size, game_minutes, buffer_minutes, regular_games, exhibition_games, doubleheaders, starts_on, ends_on, field_ids)
         values ('sea_one', '50/70', 90, 10, 4, 0, 'never', '2027-03-01', '2027-05-31', $1)`,
      [[ids.ven_season]]
    )
    // League hours cascade with their field, so they keep nothing.
    await pool.query(
      'insert into league_field_windows (league_id, field_id) values ($1, $2)',
      ['lea_one', ids.ven_windows]
    )
    await pool.query(
      "update venue_fields set sizes = '{50/70}' where id = $1",
      [ids.ven_sized]
    )
    await pool.query(
      "update venue_fields set name = 'North diamond' where id = $1",
      [ids.ven_renamed]
    )
    await pool.query(
      "insert into venue_fields (id, venue_id, name, sizes) values ('fld_beside', 'ven_sibling', 'South diamond', '{}')"
    )
    // A venue made since, given its Main field as the app gives one.
    await pool.query(`
      insert into venues (id, google_place_id, name, latitude, longitude, timezone)
        values ('ven_later', 'ven_later', 'Park', 0, 0, 'UTC');
      insert into venue_fields (id, venue_id, name, sizes)
        values ('fld_later', 'ven_later', 'Main field', '{}');
    `)

    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])

    const remaining = new Set(
      (
        await pool.query<{ id: string }>(
          'select id from venue_fields where id = any($1)',
          [Object.values(ids)]
        )
      ).rows.map(row => row.id)
    )
    for (const venueId of [...kept, 'ven_sized', 'ven_renamed', 'ven_sibling'])
      expect(remaining.has(ids[venueId]), venueId).equals(true)
    for (const venueId of removed)
      expect(remaining.has(ids[venueId]), venueId).equals(false)
    // Main fields it did not make stay, though nothing points at them.
    for (const venueId of ['ven_before', 'ven_later'])
      expect(await liveFields(venueId), venueId).deep.equals([
        { name: 'Main field', sizes: [] }
      ])
    expect(
      (await pool.query('select count(*)::int as n from league_field_windows'))
        .rows
    ).deep.equals([{ n: 0 }])
    expect(await liveFields('ven_live')).deep.equals([
      { name: 'Diamond', sizes: ['50/70'] }
    ])
    expect(
      (
        await pool.query(
          "select id from venue_fields where venue_id = 'ven_deleted'"
        )
      ).rows
    ).deep.equals([{ id: 'fld_gone' }])

    // Applied again, it gives a field only to the venues left without one.
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    for (const venueId of removed)
      expect(await liveFields(venueId), venueId).deep.equals([
        { name: 'Main field', sizes: [] }
      ])
    expect(await liveFields('ven_sibling')).deep.equals([
      { name: 'Main field', sizes: [] },
      { name: 'South diamond', sizes: [] }
    ])
  })
})
