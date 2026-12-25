import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { SeasonPlayer } from '../../../common/seasons'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { seasonPlayerPage } from '../../seasons/players'
import { nameCursors } from '../../users/namePages'
import { seasonCandidates } from '../../users/seasonCandidates'
import type { FixtureManifest } from './accounts'
import { refuseRealAddresses } from './baseline'
import {
  ADDED_NAMES,
  MERGED_NAMES,
  PAST_PLAYERS,
  personKey,
  runSeasonPlayers,
  SPRING_TEAMS
} from './seasonPlayers'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_season_players_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('season-players world', function () {
  this.timeout(240000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    adminPool = new Pool({ connectionString: adminUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    await adminPool.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('seeds a season of 59, each once, and six to add, twice without a collision', async function () {
    const worlds: FixtureManifest[] = []
    for (const nonce of ['a1a1a1a1', 'b2b2b2b2'])
      worlds.push(
        await runSeasonPlayers({ db: the(), mailbox: MAILBOX, nonce })
      )
    for (const { ids, accounts, nonce, world } of worlds) {
      expect(world).equals('season-players')
      const actor = {
        userId: accounts.leagueAdmin.userId,
        isAdmin: false,
        scopes: []
      }
      const people: SeasonPlayer[] = []
      const cursors = nameCursors()
      let cursor: string | null = null
      let total: number | undefined
      let pages = 0
      do {
        const page = await seasonPlayerPage(
          the(),
          actor,
          null,
          ids.spring2027,
          {
            q: '',
            limit: 50,
            after: cursor == null ? undefined : cursors.open(cursor),
            cursors
          }
        )
        people.push(...page.items)
        total ??= page.total
        cursor = page.nextCursor
        pages++
      } while (cursor != null)
      expect([pages, total, people.length]).deep.equals([2, 59, 59])
      const byName = new Map(people.map(one => [one.name, one]))
      // On none of the league's teams, its admin still reads them in full.
      const added = ADDED_NAMES
      const expected = [
        ...Object.values(SPRING_TEAMS).flatMap(team => team.players),
        ...added
      ]
      expect([...byName.keys()].sort()).deep.equals([...expected].sort())
      // Whoever had two accounts is one person, on his team and added.
      for (const name of MERGED_NAMES) {
        const one = byName.get(name)!
        expect([one.userId, one.added, one.teams.length], name).deep.equals([
          ids[personKey(name)],
          true,
          1
        ])
      }
      expect(byName.get('Mookie Betts')).include({ added: false })
      expect(byName.get('Mookie Betts')!.teams).deep.equals([
        {
          id: ids.hawks,
          name: `Hawks ${nonce}`,
          division: `Majors ${nonce}`
        }
      ])
      for (const name of added)
        expect(byName.get(name)).deep.include({ added: true, teams: [] })
      // Fall's players are the league's, and not in Spring.
      const offered = await seasonCandidates(the(), actor, ids.harbor, {
        seasonId: ids.spring2027,
        q: '',
        limit: 50,
        cursors: nameCursors()
      })
      expect(offered.items.map(one => one.userId).sort()).deep.equals(
        PAST_PLAYERS.map(name => ids[personKey(name)]).sort()
      )
    }
    const [first, second] = worlds.map(one => new Set(Object.values(one.ids)))
    expect([...first].filter(id => second.has(id))).deep.equals([])
    await refuseRealAddresses(the(), MAILBOX)
  })
})
