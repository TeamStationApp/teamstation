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
import { migration119DeviceScheduling } from './119deviceScheduling'
import { migration142OpenByDefault as migration } from './142openByDefault'
import { migrations } from './index'

const SATURDAY = [{ weekday: 6, start: '08:00', end: '18:00' }]
/** One undated window of these hours. */
const week = (hours: unknown[]): unknown[] => [{ from: '0001-01-01', hours }]
/** The window with every day off that a venue saved with no hours held. */
const OFF = week([])
/** Windows with every day off that are not that one: they close their dates. */
const DATED_OFF = [{ from: '2027-03-01', until: '2027-05-31', hours: [] }]

/** 119's rollback refuses windows that weekly hours cannot say. */
const check119 = migration119DeviceScheduling.down.slice(
  0,
  migration119DeviceScheduling.down.indexOf('end $refuse$;') +
    'end $refuse$;'.length
)

describe('open by default migration', function () {
  this.timeout(120000)
  const name = `teamstation_open_by_default_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const venueWindows = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries(
      (
        await pool.query<{ id: string; default_windows: unknown }>(
          'select id, default_windows from venues order by id'
        )
      ).rows.map(row => [row.id, row.default_windows])
    )
  const fieldWindows = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries(
      (
        await pool.query<{ id: string; windows: unknown; hours: unknown }>(
          'select id, windows, hours from venue_fields order by id'
        )
      ).rows.map(row => [row.id, [row.windows, row.hours]])
    )
  const insertVenue = async (id: string): Promise<void> => {
    await pool.query(
      `insert into venues (id, google_place_id, name, latitude, longitude, timezone)
         values ($1, $1, 'Park', 0, 0, 'UTC')`,
      [id]
    )
  }

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    // A venue nobody gave hours takes the old default.
    await insertVenue('ven_off')
    await insertVenue('ven_hours')
    await insertVenue('ven_dated')
    await pool.query(
      `update venues set default_hours = $1, default_windows = $2 where id = 'ven_hours'`,
      [JSON.stringify(SATURDAY), JSON.stringify(week(SATURDAY))]
    )
    await pool.query(
      `update venues set default_windows = $1 where id = 'ven_dated'`,
      [JSON.stringify(DATED_OFF)]
    )
    await pool.query(
      `insert into venue_fields (id, venue_id, name, sizes, hours, windows) values
         ('fld_off', 'ven_hours', 'Field 1', '{50/70}', '[]', $1),
         ('fld_hours', 'ven_hours', 'Field 2', '{50/70}', $2, $3),
         ('fld_venue', 'ven_off', 'Field 3', '{50/70}', null, null),
         ('fld_dated', 'ven_hours', 'Field 4', '{50/70}', '[]', $4)`,
      [
        JSON.stringify(OFF),
        JSON.stringify(SATURDAY),
        JSON.stringify(week(SATURDAY)),
        JSON.stringify(DATED_OFF)
      ]
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('stores no date windows where a venue or field held the window with every day off, and starts a new venue with none', async () => {
    expect(await venueWindows()).deep.equals({
      ven_dated: DATED_OFF,
      ven_hours: week(SATURDAY),
      ven_off: OFF
    })
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await venueWindows()).deep.equals({
      ven_dated: DATED_OFF,
      ven_hours: week(SATURDAY),
      ven_off: []
    })
    // The hours stay as they are.
    expect(await fieldWindows()).deep.equals({
      fld_dated: [DATED_OFF, []],
      fld_hours: [week(SATURDAY), SATURDAY],
      fld_off: [[], []],
      fld_venue: [null, null]
    })
    await insertVenue('ven_new')
    expect((await venueWindows()).ven_new).deep.equals([])
  })

  it('writes the window back on rollback, built from the weekly hours, with the old default, so 119’s rollback still accepts them', async () => {
    // A field saved after the up with no windows of its own and no hours.
    await pool.query(
      `insert into venue_fields (id, venue_id, name, sizes, hours, windows)
         values ('fld_none', 'ven_new', 'Field 5', '{50/70}', null, '[]')`
    )
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await venueWindows()).deep.equals({
      ven_dated: DATED_OFF,
      ven_hours: week(SATURDAY),
      ven_new: OFF,
      ven_off: OFF
    })
    // A field with no hours has no window to build, as 119 builds them.
    expect(await fieldWindows()).deep.equals({
      fld_dated: [DATED_OFF, []],
      fld_hours: [week(SATURDAY), SATURDAY],
      fld_none: [null, null],
      fld_off: [OFF, []],
      fld_venue: [null, null]
    })
    await insertVenue('ven_old')
    expect((await venueWindows()).ven_old).deep.equals(OFF)
    // Dated windows are refused by 119 on their own: without them, 119's
    // check passes over what this rollback wrote back.
    await pool.query("delete from venue_fields where id = 'fld_dated'")
    await pool.query("delete from venues where id = 'ven_dated'")
    await pool.query(check119)

    // Applied again, it rewrites the rows it wrote back.
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await venueWindows()).deep.equals({
      ven_hours: week(SATURDAY),
      ven_new: [],
      ven_off: [],
      ven_old: []
    })
    expect((await fieldWindows()).fld_off).deep.equals([[], []])
  })
})
