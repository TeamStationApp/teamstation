import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { homeLists } from '../../home/homeLists'
import type { SpaceSettings } from '../../media/spacesHls'
import { teamRecords } from '../../stats/records'
import type { FixtureManifest } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runHomeCards } from './homeCards'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_home_cards_${Date.now()}`
/** No picture in the world needs signing; Home asks for the settings anyway. */
const SPACE: SpaceSettings = {
  endpoint: 'https://media.example.test',
  region: 'test',
  bucket: 'synthetic-images',
  accessKeyId: '00000000000000000000',
  secretAccessKey: '0000000000000000000000000000000000000000',
  pathStyle: true
}

describe('the home-cards world', function () {
  this.timeout(120000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const seeds: FixtureManifest[] = []
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, scratchName, migrations)
    db = makeDatabase(testDatabaseUrlOf(scratchName))
    for (const nonce of ['aa11bb22', 'cc33dd44'])
      seeds.push(await runHomeCards({ db, mailbox: MAILBOX, nonce }))
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, scratchName)
      await admin.end()
    }
  })

  it('makes a reader, a coach and a member who can sign in', function () {
    for (const seed of seeds) {
      expect(seed.world).equals('home-cards')
      expect(Object.keys(seed.accounts).sort()).deep.equals([
        'coach',
        'member',
        'reader'
      ])
      for (const account of Object.values(seed.accounts))
        expect(account.email).matches(/^testmailbox\+home-cards-/)
    }
  })

  it('gives the reader six member teams and a followed one, the Comets first with a 3–2 record', async function () {
    for (const { accounts, ids } of seeds) {
      const lists = await homeLists(the(), accounts.reader.userId, SPACE)
      const direct = lists.teams.filter(row => row.direct)
      const names = direct.map(row => row.name)
      expect(names[0]).equals(ids.cometsName)
      for (const name of ids.teamNames.split(','))
        expect(names).to.include(name)
      expect(names).to.include(ids.followedName)
      expect(direct.length).greaterThan(5)
      // Home shows five before More: the hidden one is past them.
      expect(names.indexOf(ids.hiddenName)).greaterThan(4)
      expect(names.indexOf(ids.followedName)).greaterThan(4)
      const followed = direct.find(row => row.id === ids.followed)
      expect(followed?.source).equals('follow')
      const comets = direct.find(row => row.id === ids.comets) as
        { record?: { w: number; l: number; divisionName?: string } } | undefined
      expect(comets?.record).to.deep.include({
        w: 3,
        l: 2,
        divisionName: ids.divisionName
      })
      const [record] = await teamRecords(the(), { teamIds: [ids.comets] })
      expect([record.w, record.l, record.t]).deep.equals([3, 2, 0])
    }
  })

  it('makes the reader the Comets’ administrator and Babe Ruth’s guardian', async function () {
    for (const { accounts, ids } of seeds) {
      const admins = await the()
        .selectFrom('scope_roles')
        .select('user_id')
        .where('scope_type', '=', 'team')
        .where('scope_id', '=', ids.comets)
        .where('role', '=', 'admin')
        .execute()
      expect(admins.map(row => row.user_id)).deep.equals([
        accounts.reader.userId
      ])
      const link = await the()
        .selectFrom('user_links')
        .select(['related_user_id', 'kind'])
        .where('user_id', '=', accounts.reader.userId)
        .executeTakeFirstOrThrow()
      expect(link).deep.equals({ related_user_id: ids.child, kind: 'guardian' })
      const child = await the()
        .selectFrom('users')
        .select('display_name')
        .where('id', '=', ids.child)
        .executeTakeFirstOrThrow()
      expect(child.display_name).equals(ids.playerName)
      const onComets = await the()
        .selectFrom('memberships')
        .select(['user_id', 'is_player'])
        .where('team_id', '=', ids.comets)
        .where('user_id', 'in', [ids.child, accounts.member.userId])
        .execute()
      expect(onComets).has.length(2)
      const recent = await the()
        .selectFrom('games')
        .select(['status', 'start_at'])
        .where('id', '=', ids.recentGame)
        .executeTakeFirstOrThrow()
      expect(recent.status).equals('final')
      expect(Date.now() - new Date(recent.start_at).getTime()).lessThan(
        3 * 86_400_000
      )
      expect(ids.games.split(',')).has.length(5)
      expect(ids.memberTeams.split(',')).has.length(5)
    }
  })

  it('shares no person or group between two seeds, and holds only test addresses', async function () {
    const [first, second] = seeds
    const users = (seed: FixtureManifest): string[] => [
      ...Object.values(seed.accounts).map(account => account.userId),
      seed.ids.child
    ]
    const groups = (seed: FixtureManifest): string[] => [
      seed.ids.comets,
      seed.ids.rivals,
      seed.ids.followed,
      seed.ids.league,
      seed.ids.division,
      ...seed.ids.memberTeams.split(',')
    ]
    expect(users(first)).to.not.include.any.members(users(second))
    expect(groups(first)).to.not.include.any.members(groups(second))
    await refuseRealAddresses(the(), MAILBOX)
  })
})
