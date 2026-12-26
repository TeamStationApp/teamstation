import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { asHomeLists, asMyRoles } from '../../common/api'
import { makeId } from '../../common/ids'
import { ROLES } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { hashToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { meRoutes } from './me'

/**
 * `GET /me/roles`: the roles the signed-in person holds, team by team, which
 * the app reads for the buttons no other answer carries.
 */
const scratchName = `teamstation_me_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const PEOPLE = [
  'keeper',
  'assistant',
  'manager',
  'site',
  'nobody',
  'parent',
  'child'
] as const
type Person = (typeof PEOPLE)[number]
const token = (person: Person): string => `tok_me_${person}`.padEnd(35, '0')

describe('what the signed-in person may do', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const users = new Map<Person, number>()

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
    await admin.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
    const now = new Date()
    for (const person of PEOPLE) {
      const made = mintUserId(id => [...users.values()].includes(id))
      users.set(person, made.userId)
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(made.userId),
        legacyId: made.legacyId,
        display_name: person,
        is_admin: person === 'site'
      })
      await db
        .insertInto('auth_sessions')
        .values({
          id: makeId('authSession'),
          user_id: userIdOfGumbo(made.userId),
          token_hash: hashToken(token(person)),
          created_at: now,
          expires_at: new Date(now.getTime() + 3_600_000)
        })
        .execute()
    }
    const user = (person: Person): number => users.get(person) ?? 0

    // League `lea_me` holds division `sea_me`, which holds `tem_a` and `tem_b`;
    // `tem_c` is in no division at all.
    await db.insertInto('leagues').values({ id: 'lea_me', name: 'L' }).execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: 'sea_me',
        name: 'S',
        year: 2026,
        league_id: 'lea_me'
      })
      .execute()
    await db
      .insertInto('teams')
      .values(['tem_a', 'tem_b', 'tem_c'].map(id => ({ id, name: id })))
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: 'sea_me', team_id: 'tem_a' },
        { division_id: 'sea_me', team_id: 'tem_b' }
      ])
      .execute()
    // This fixture explicitly models management in addition to competition.
    await db
      .updateTable('teams')
      .set({ league_id: 'lea_me' })
      .where('id', 'in', ['tem_a', 'tem_b'])
      .execute()
    await db
      .insertInto('division_team_parents')
      .values([
        { division_id: 'sea_me', team_id: 'tem_a' },
        { division_id: 'sea_me', team_id: 'tem_b' }
      ])
      .execute()
    await db
      .insertInto('scope_roles')
      .values([
        {
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(user('keeper')),
          scope_type: 'league',
          scope_id: 'lea_me',
          role: 'scorekeeper'
        },
        {
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(user('keeper')),
          scope_type: 'team',
          scope_id: 'tem_b',
          role: 'coach'
        },
        {
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(user('assistant')),
          scope_type: 'division',
          scope_id: 'sea_me',
          role: 'assistant'
        }
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(user('manager')),
        team_id: 'tem_c',
        role: 'manager'
      })
      .execute()
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(user('parent')),
        related_user_id: userIdOfGumbo(user('child')),
        kind: 'family'
      })
      .execute()

    const media: MediaContext = {
      mediaRoot: '/tmp',
      ffmpegPath: 'ffmpeg',
      mediaSecret: 'secret',
      publicUrl: 'http://127.0.0.1',
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: '',
        pathStyle: true
      }
    }
    const app = express()
    app.use(withActor(db))
    app.use('/api/v1', meRoutes(db, undefined, media))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    const address = server.address() as AddressInfo
    base = `http://127.0.0.1:${address.port}/api/v1`
  })

  after(async function () {
    server?.close()
    if (db != null) await db.destroy()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  const rolesOf = async (person: Person): Promise<Record<string, string[]>> => {
    const response = await fetch(`${base}/me/roles`, {
      headers: { authorization: `Bearer ${token(person)}` }
    })
    expect(response.status).equals(200)
    return asMyRoles(await response.json()).teams
  }

  it('lists the roles each team inherits, and what is set on the team itself', async function () {
    if (db == null) this.skip()
    // A scorekeeper holds everything a songkeeper does, and is told so.
    expect(await rolesOf('keeper')).deep.equals({
      tem_a: ['scorekeeper', 'songkeeper'],
      tem_b: ['coach', 'scorekeeper', 'songkeeper']
    })
  })

  it('lists an assistant as assistant, carried down from the division', async function () {
    if (db == null) this.skip()
    expect(await rolesOf('assistant')).deep.equals({
      tem_a: ['assistant'],
      tem_b: ['assistant']
    })
  })

  it('gives an administrator every role on the team they run', async function () {
    if (db == null) this.skip()
    expect(await rolesOf('manager')).deep.equals({ tem_c: [...ROLES] })
    expect((await rolesOf('manager')).tem_c).includes('assistant')
  })

  it('gives a site administrator every role on every team', async function () {
    if (db == null) this.skip()
    expect(await rolesOf('site')).deep.equals({
      tem_a: [...ROLES],
      tem_b: [...ROLES],
      tem_c: [...ROLES]
    })
  })

  it('lists the players somebody is a guardian of, and nobody for anybody else', async function () {
    if (db == null) this.skip()
    const guardianOf = async (person: Person): Promise<unknown> => {
      const response = await fetch(`${base}/me/roles`, {
        headers: { authorization: `Bearer ${token(person)}` }
      })
      return ((await response.json()) as { guardianOf: unknown }).guardianOf
    }
    expect(await guardianOf('parent')).deep.equals([
      userIdOfGumbo(users.get('child')!)
    ])
    for (const person of ['child', 'keeper', 'site', 'nobody'] as const) {
      expect(await guardianOf(person), person).deep.equals([])
    }
    // An answer from before the list existed reads as guarding nobody.
    expect(asMyRoles({ teams: {} }).guardianOf).deep.equals([])
  })

  it('lists nothing for somebody with no role, and needs a session', async function () {
    if (db == null) this.skip()
    expect(await rolesOf('nobody')).deep.equals({})
    const response = await fetch(`${base}/me/roles`)
    expect(response.status).equals(401)
  })

  it("lists a division on Home with its league's name, its season and the end that applies to it, as the app reads them", async function () {
    // Made in no season, as every league division is.
    const read = async (): Promise<ReturnType<typeof asHomeLists>> => {
      const answer = await fetch(`${base}/me/home`, {
        headers: { authorization: `Bearer ${token('assistant')}` }
      })
      expect(answer.status).equals(200)
      return asHomeLists(await answer.json())
    }
    expect((await read()).divisions[0]).deep.include({
      id: 'sea_me',
      leagueName: 'L',
      season: null
    })
    // Its league's administrators put it in a season, named S as it is.
    const season = 'szn_me'
    await db!
      .insertInto('seasons')
      .values({
        id: season,
        league_id: 'lea_me',
        name: 'S',
        starts_on: '2026-03-01',
        ends_on: '2026-05-31',
        timezone: 'UTC'
      })
      .execute()
    await db!
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', '=', 'sea_me')
      .execute()
    const response = await fetch(`${base}/me/home`, {
      headers: { authorization: `Bearer ${token('assistant')}` }
    })
    expect(response.status).equals(200)
    const home = asHomeLists(await response.json())
    expect(home.divisions).length(1)
    expect(home.divisions[0]).deep.include({
      id: 'sea_me',
      direct: true,
      source: 'member',
      leagueName: 'L',
      season: { id: season, name: 'S' },
      endsOn: '2026-05-31'
    })
  })
})
