import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { type DatabaseError, Pool } from 'pg'

import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import { schemaSnapshot } from '../schemaSnapshot'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration158SeasonPlayers as migration } from './158seasonPlayers'
import { migrations as all } from './index'

const at = all.findIndex(m => m.name === migration.name)
const through157 = all.slice(0, at)
const through158 = all.slice(0, at + 1)

describe('158: people added straight to a season', function () {
  this.timeout(120000)
  const name = `teamstation_season_players_158_${process.pid}_${Date.now()}`
  const [mookie, aaron] = [userIdOfGumbo(901581), userIdOfGumbo(901582)]
  let admin: Pool
  let pool: Pool

  const held = async (): Promise<string[]> =>
    (
      await pool.query<{ user_id: string }>(
        'select user_id from season_players order by user_id'
      )
    ).rows.map(row => row.user_id)
  const put = async (userId: string): Promise<void> => {
    await pool.query(
      `insert into season_players (season_id, user_id) values ('szn_158', $1)`,
      [userId]
    )
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, through157)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into leagues (id, name, created_at, updated_at)
         values ('lea_158', 'Demo League', now(), now())`
    )
    await pool.query(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
         values ('szn_158', 'lea_158', 'Demo Spring', '2027-03-01', '2027-05-31', 'UTC')`
    )
    await pool.query(
      `insert into users (id, display_name, login_enabled, created_at, updated_at)
         values ($1, 'Mookie Betts', false, now(), now()),
           ($2, 'Aaron Judge', false, now(), now())`,
      [mookie, aaron]
    )
  })
  after(async () => {
    await pool?.end()
    await dropScratchDatabase(admin, name)
    await admin.end()
  })

  it('goes up, down and up again', async function () {
    const before = await schemaSnapshot(pool)
    expect((await migrateUp(pool, through158)).applied).deep.equals([
      migration.name
    ])
    const after = await schemaSnapshot(pool)
    expect(await migrateDown(pool, through158)).deep.equals([migration.name])
    expect(await schemaSnapshot(pool)).deep.equals(before)
    await migrateUp(pool, through158)
    expect(await schemaSnapshot(pool)).deep.equals(after)
  })

  it('holds a person once, and goes with them and with the season', async function () {
    await put(mookie)
    await put(aaron)
    const refused = await put(mookie).catch((error: unknown) => error)
    expect((refused as DatabaseError).code).equals('23505')
    await pool.query('delete from users where id = $1', [aaron])
    expect(await held()).deep.equals([mookie])
    await pool.query(`delete from seasons where id = 'szn_158'`)
    expect(await held()).deep.equals([])
  })
})
