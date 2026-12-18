import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { type Insertable, type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { asGameDetail } from '../../common/api'
import { makeId } from '../../common/ids'
import type { RoleFlag } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { hashToken } from '../auth/tokens'
import type { Database, ScopeRolesTable } from '../db/database'
import { makeDatabase } from '../db/database'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { eventListRoutes } from './eventList'
import { teamRoutes } from './teams'

/**
 * Every game somebody can see, in one query, and the one another service
 * knows by an id.
 */

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_games_route_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const ADMIN = 'tok_games_admin_00000000000000000000'
const MEMBER = 'tok_games_member_0000000000000000000'
const LONER = 'tok_games_loner_00000000000000000000'
const TEAMMATE = 'tok_games_teammate_0000000000000000'

const admin = mintUserId(() => false)
const member = mintUserId(id => id === admin.userId)
const loner = mintUserId(id => id === admin.userId || id === member.userId)
const teammate = mintUserId(
  id => id === admin.userId || id === member.userId || id === loner.userId
)

describe('every game somebody can see', function () {
  this.timeout(60000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const spring = makeId('division')
  const fall = makeId('division')
  const hawks = makeId('team')
  const gulls = makeId('team')
  const rivals = makeId('team')
  const springGame = makeId('game')
  const olderGame = makeId('game')
  const fallGame = makeId('game')
  const looseGame = makeId('game')
  const summer = makeId('division')
  const owls = makeId('team')
  const crows = makeId('team')
  const owlsGame = makeId('game')
  const crowsGame = makeId('game')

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
    const now = new Date()
    await insertFixtureUsers(
      db,
      [
        { made: admin, name: 'Adam Dunn', isAdmin: true },
        { made: member, name: 'Cam Bedrosian', isAdmin: false },
        { made: loner, name: 'Lou Gehrig', isAdmin: false },
        { made: teammate, name: 'Tom Seaver', isAdmin: false }
      ].map(person => ({
        id: person.made.userId,
        legacyId: person.made.legacyId,
        display_name: person.name,
        is_admin: person.isAdmin,
        created_at: now,
        updated_at: now
      }))
    )
    await db
      .insertInto('auth_sessions')
      .values(
        (
          [
            [ADMIN, admin.userId],
            [MEMBER, member.userId],
            [LONER, loner.userId],
            [TEAMMATE, teammate.userId]
          ] as Array<[string, number]>
        ).map(([token, userId]) => ({
          id: makeId('authSession'),
          user_id: userIdOfGumbo(userId),
          token_hash: hashToken(token),
          created_at: now,
          expires_at: new Date(now.getTime() + 3_600_000)
        }))
      )
      .execute()
    await db
      .insertInto('divisions')
      .values([
        // Open to everybody on its teams, as a schedule needs.
        {
          starts_on: `2026-03-01`,
          ends_on: `2026-05-31`,
          id: spring,
          name: 'Spring 2026',
          year: 2026,
          spectator_access: 'division'
        },
        {
          starts_on: `2026-03-01`,
          ends_on: `2026-05-31`,
          id: fall,
          name: 'Fall 2026',
          year: 2026
        },
        // Left at `team`: each team's people see only their own games.
        {
          starts_on: `2026-03-01`,
          ends_on: `2026-05-31`,
          id: summer,
          name: 'Summer 2026',
          year: 2026
        }
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: hawks, name: 'Hawks' },
        { id: gulls, name: 'Gulls' },
        { id: rivals, name: 'Rivals', kind: 'external' },
        { id: owls, name: 'Owls' },
        { id: crows, name: 'Crows' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: spring, team_id: hawks },
        { division_id: fall, team_id: gulls },
        { division_id: summer, team_id: owls },
        { division_id: summer, team_id: crows }
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values([
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(member.userId),
          team_id: hawks
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(teammate.userId),
          team_id: owls
        }
      ])
      .execute()
    await db
      .insertInto('games')
      .values([
        {
          id: springGame,
          division_id: spring,
          home_team_id: hawks,
          away_team_id: rivals,
          start_at: new Date('2026-05-02T17:00:00Z')
        },
        {
          id: olderGame,
          division_id: spring,
          home_team_id: rivals,
          away_team_id: hawks,
          start_at: new Date('2026-04-11T17:00:00Z'),
          home_score: 2,
          away_score: 5
        },
        {
          id: fallGame,
          division_id: fall,
          home_team_id: gulls,
          away_team_id: rivals,
          start_at: new Date('2026-09-19T17:00:00Z')
        },
        {
          id: looseGame,
          home_team_id: hawks,
          away_team_id: gulls,
          start_at: new Date('2026-06-01T17:00:00Z')
        },
        {
          id: owlsGame,
          division_id: summer,
          home_team_id: owls,
          away_team_id: rivals,
          start_at: new Date('2026-07-04T17:00:00Z'),
          home_score: 1,
          away_score: 0
        },
        {
          id: crowsGame,
          division_id: summer,
          home_team_id: crows,
          away_team_id: rivals,
          start_at: new Date('2026-07-05T17:00:00Z'),
          home_score: 3,
          away_score: 3
        }
      ])
      .execute()
    await db
      .insertInto('external_ids')
      .values([
        {
          id: makeId('externalId'),
          entity_type: 'game',
          entity_id: springGame,
          system: 'peertube',
          kind: 'event',
          external_id: 'ext-spring'
        },
        {
          id: makeId('externalId'),
          entity_type: 'game',
          entity_id: fallGame,
          system: 'peertube',
          kind: 'event',
          external_id: 'ext-fall'
        },
        {
          id: makeId('externalId'),
          entity_type: 'team',
          entity_id: hawks,
          system: 'peertube',
          kind: 'team',
          external_id: 'ext-spring-team'
        }
      ])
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
    app.use(jsonBody)
    app.use(withActor(db))
    app.use('/api/v1', eventListRoutes(db, media))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    server?.close()
    if (db != null) await db.destroy()
    if (adminPool != null) {
      await adminPool.query(
        `drop database if exists ${scratchName} with (force)`
      )
      await adminPool.end()
    }
  })

  async function games(
    token: string | null,
    query = ''
  ): Promise<{ status: number; ids: string[]; body: unknown }> {
    const response = await fetch(`${base}/events${query}`, {
      headers: token == null ? {} : { authorization: `Bearer ${token}` }
    })
    const body = await response.json().catch(() => null)
    return {
      status: response.status,
      ids: Array.isArray(body)
        ? body.map(game => (game as { id: string }).id)
        : [],
      body
    }
  }

  it('lists every game a member can see, newest first, in one answer', async function () {
    const seen = await games(MEMBER)
    expect(seen.status).equals(200)
    // The game in no division is the member's team's, so it is theirs to see.
    expect(seen.ids).deep.equals([looseGame, springGame, olderGame])
    const [, first] = seen.body as Array<Record<string, unknown>>
    expect(first).deep.include({
      homeTeamName: 'Hawks',
      awayTeamName: 'Rivals',
      awayTeamExternal: true,
      divisionId: spring,
      videoCount: 0,
      isLive: false
    })
  })

  it('lists a team’s games in a division not opened to spectators', async function () {
    // Summer is left at `team`: the Owls' people see the Owls' game, and not
    // the Crows' game in the same division.
    expect((await games(TEAMMATE)).ids).deep.equals([owlsGame])
    expect((await games(LONER)).ids).deep.equals([])
    expect((await games(MEMBER)).ids).not.include(owlsGame)
  })

  it('keeps a participating team member out of the private division schedule', async function () {
    const response = await fetch(`${base}/events?division=${spring}`, {
      headers: { authorization: `Bearer ${MEMBER}` }
    })
    expect(response.status).equals(404)
  })

  it('gives an administrator every game, in a division or not', async function () {
    expect((await games(ADMIN)).ids).deep.equals([
      fallGame,
      crowsGame,
      owlsGame,
      looseGame,
      springGame,
      olderGame
    ])
  })

  it('narrows to the game another service knows by an id, if it can be seen', async function () {
    expect((await games(MEMBER, '?externalId=ext-spring')).ids).deep.equals([
      springGame
    ])
    expect((await games(MEMBER, '?externalId=ext-fall')).ids).deep.equals([])
    expect((await games(ADMIN, '?externalId=ext-fall')).ids).deep.equals([
      fallGame
    ])
    // A team's external id is not a game's.
    expect((await games(ADMIN, '?externalId=ext-spring-team')).ids).deep.equals(
      []
    )
  })

  it('refuses an externalId with no usable value, rather than every game', async function () {
    for (const query of [
      '?externalId=',
      '?externalId=ext-spring&externalId='
    ]) {
      const refused = await games(ADMIN, query)
      expect(refused.status, query).equals(400)
      expect(refused.body, query).deep.include({
        message: 'externalId must be a non-empty string'
      })
    }
  })

  it('asks after several ids at once, and says which each game has', async function () {
    const both = await games(
      ADMIN,
      '?externalId=ext-spring&externalId=ext-fall&externalId=ext-none'
    )
    expect(both.ids).deep.equals([fallGame, springGame])
    expect(
      (both.body as Array<{ externalIds: string[] }>).map(
        game => game.externalIds
      )
    ).deep.equals([['ext-fall'], ['ext-spring']])
    const all = (await games(ADMIN)).body as Array<{
      id: string
      externalIds: string[]
    }>
    expect(all.find(game => game.id === olderGame)?.externalIds).deep.equals([])
  })

  it('marks each game whose opponent a schedule can never change', async function () {
    const fixed = async (query = ''): Promise<Record<string, boolean>> =>
      Object.fromEntries(
        (
          (await games(ADMIN, query)).body as Array<{
            id: string
            opponentFixed: boolean
          }>
        ).map(game => [game.id, game.opponentFixed])
      )
    // Nothing scored yet: only the game between two full teams is fixed.
    expect(await fixed()).deep.equals({
      [fallGame]: false,
      [crowsGame]: false,
      [owlsGame]: false,
      [looseGame]: true,
      [springGame]: false,
      [olderGame]: false
    })

    // Scored in TeamStation, three ways.
    await db!
      .updateTable('games')
      .set({ scoringOwner: 'teamstation' })
      .where('id', '=', olderGame)
      .execute()
    await sql`update games set "currentPlay" = '{}'::jsonb where id = ${owlsGame}`.execute(
      db!
    )
    const play = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'stolen_base', awayScore: null, homeScore: null },
      teamStation: { version: 1 }
    }
    const playId = makeId('event')
    await sql`insert into events (id, "gameId", "battingTeamId", gumbo)
      values (${playId}, ${fallGame}, ${rivals}, ${JSON.stringify(play)}::jsonb)`.execute(
      db!
    )
    try {
      expect(await fixed()).deep.equals({
        [fallGame]: true,
        [crowsGame]: false,
        [owlsGame]: true,
        [looseGame]: true,
        [springGame]: false,
        [olderGame]: true
      })
      expect(await fixed('?externalId=ext-fall')).deep.equals({
        [fallGame]: true
      })
      expect(await fixed('?externalId=ext-spring')).deep.equals({
        [springGame]: false
      })
    } finally {
      await db!.deleteFrom('events').where('id', '=', playId).execute()
      await db!
        .updateTable('games')
        .set({ scoringOwner: null, currentPlay: null })
        .where('id', 'in', [olderGame, owlsGame])
        .execute()
    }
  })

  it('answers an empty list to somebody who can see nothing, and 401 to nobody', async function () {
    expect((await games(LONER)).body).deep.equals([])
    expect((await games(null)).status).equals(401)
  })

  it('finds the newest played game each person can see', async function () {
    const recent = async (
      token: string
    ): Promise<Array<{ id: string; homeScore?: number | null }>> =>
      (await (
        await fetch(`${base}/events?played=1&limit=1`, {
          headers: { authorization: `Bearer ${token}` }
        })
      ).json()) as Array<{ id: string; homeScore?: number | null }>
    expect((await recent(ADMIN))[0]).deep.include({
      id: crowsGame,
      homeScore: 3
    })
    // The newer spring and loose games have no score.
    expect((await recent(MEMBER))[0]).deep.include({
      id: olderGame,
      homeTeamName: 'Rivals',
      awayScore: 5
    })
    expect((await recent(TEAMMATE))[0]).deep.include({ id: owlsGame })
    expect(await recent(LONER)).deep.equals([])
  })
})

/**
 * `canScore` on one game: whether this viewer may post its plays, which is
 * what decides whether the app offers Score Game at all.
 *
 * A scorekeeper of either team may, set on the team, its division or its
 * league, and so may every administrator of either. Every other flag reads
 * as a plain member.
 */
describe('whether a viewer may score a game', function () {
  this.timeout(60000)

  const scratch = `teamstation_can_score_${Date.now()}`
  const url = adminUrl.replace(/\/[^/]*$/, `/${scratch}`)
  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const league = makeId('league')
  const division = makeId('division')
  const home = makeId('team')
  const away = makeId('team')
  const game = makeId('game')

  const taken = new Set<number>()
  const viewers = new Map<string, number>()
  const NAMES = [
    'homeScorekeeper',
    'awayScorekeeper',
    'divisionScorekeeper',
    'leagueScorekeeper',
    'awayManager',
    'siteAdmin',
    'coach',
    'songkeeper',
    'awaySongkeeper',
    'videographer',
    'member',
    'assistant',
    'bothCoach',
    'outsider'
  ]
  const idOf = (name: string): number => viewers.get(name) ?? -1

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
    await adminPool.query(`create database ${scratch}`)
    const pool = new Pool({ connectionString: url })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(url)
    for (const name of NAMES) {
      const made = mintUserId(id => taken.has(id))
      taken.add(made.userId)
      viewers.set(name, made.userId)
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(made.userId),
        legacyId: made.legacyId,
        display_name: name,
        is_admin: name === 'siteAdmin'
      })
    }
    await db.insertInto('leagues').values({ id: league, name: 'L' }).execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: division,
        name: 'S',
        year: 2026,
        league_id: league
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: home, name: 'Home' },
        { id: away, name: 'Away' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: division, team_id: home },
        { division_id: division, team_id: away }
      ])
      .execute()
    // This fixture explicitly models management in addition to competition.
    await db
      .updateTable('teams')
      .set({ league_id: league })
      .where('id', 'in', [home, away])
      .execute()
    await db
      .insertInto('division_team_parents')
      .values([
        { division_id: division, team_id: home },
        { division_id: division, team_id: away }
      ])
      .execute()
    await db
      .insertInto('games')
      .values({
        id: game,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: new Date()
      })
      .execute()
    // Everybody can see the game: a member of one of its teams.
    await db
      .insertInto('memberships')
      .values(
        NAMES.filter(name => name !== 'siteAdmin' && name !== 'outsider').map(
          name => ({
            id: makeId('membership'),
            user_id: userIdOfGumbo(idOf(name)),
            team_id: name.startsWith('away') ? away : home,
            role:
              name === 'awayManager'
                ? ('manager' as const)
                : ('member' as const)
          })
        )
      )
      .execute()
    const role = (
      name: string,
      scopeType: 'league' | 'division' | 'team',
      scopeId: string,
      flag: RoleFlag
    ): Insertable<ScopeRolesTable> => ({
      id: makeId('scopeRole'),
      user_id: userIdOfGumbo(idOf(name)),
      scope_type: scopeType,
      scope_id: scopeId,
      role: flag
    })
    await db
      .insertInto('scope_roles')
      .values([
        role('homeScorekeeper', 'team', home, 'scorekeeper'),
        role('awayScorekeeper', 'team', away, 'scorekeeper'),
        role('divisionScorekeeper', 'division', division, 'scorekeeper'),
        role('leagueScorekeeper', 'league', league, 'scorekeeper'),
        role('coach', 'team', home, 'coach'),
        role('assistant', 'team', home, 'assistant'),
        role('bothCoach', 'team', home, 'coach'),
        role('bothCoach', 'team', away, 'coach'),
        role('songkeeper', 'league', league, 'songkeeper'),
        role('awaySongkeeper', 'team', away, 'songkeeper'),
        role('videographer', 'division', division, 'videographer')
      ])
      .execute()

    const media = {
      ffmpegPath: '',
      mediaRoot: '',
      mediaSecret: 'test',
      publicUrl: 'http://localhost',
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: ''
      }
    } satisfies MediaContext
    const app = express()
    app.use(jsonBody)
    app.use((req, _res, next) => {
      const id = Number(req.header('x-test-user'))
      req.actor = {
        userId: userIdOfGumbo(id),
        isAdmin: id === idOf('siteAdmin'),
        scopes: []
      }
      next()
    })
    app.use('/api/v1', teamRoutes(db, media))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    const address = server.address() as AddressInfo
    base = `http://127.0.0.1:${address.port}/api/v1`
  })

  after(async function () {
    server?.close()
    if (db != null) await db.destroy()
    if (adminPool != null) {
      await adminPool.query(`drop database if exists ${scratch}`)
      await adminPool.end()
    }
  })

  const canScoreFor = async (name: string): Promise<boolean> => {
    const response = await fetch(`${base}/games/${game}`, {
      headers: { 'x-test-user': String(idOf(name)) }
    })
    expect(response.status, name).equals(200)
    return asGameDetail(await response.json()).canScore
  }

  it('returns assigned and inherited roles without expanding admin or scorekeeper privileges', async () => {
    for (const [name, awayRoles, homeRoles] of [
      ['siteAdmin', [], []],
      ['awayManager', ['admin'], []],
      ['coach', [], ['coach']],
      ['assistant', [], ['assistant']],
      ['homeScorekeeper', [], ['scorekeeper']],
      ['awayScorekeeper', ['scorekeeper'], []],
      ['divisionScorekeeper', ['scorekeeper'], ['scorekeeper']],
      ['leagueScorekeeper', ['scorekeeper'], ['scorekeeper']],
      ['songkeeper', ['songkeeper'], ['songkeeper']],
      ['awaySongkeeper', ['songkeeper'], []],
      ['videographer', ['videographer'], ['videographer']],
      ['bothCoach', ['coach'], ['coach']],
      ['member', [], []],
      ['outsider', [], []]
    ] as Array<[string, string[], string[]]>) {
      const response = await fetch(`${base}/games/${game}`, {
        headers: { 'x-test-user': String(idOf(name)) }
      })
      expect(response.status, name).equals(200)
      expect(
        asGameDetail(await response.json()).assignedRoles,
        name
      ).deep.equals({
        away: awayRoles,
        home: homeRoles
      })
    }
  })

  it('says yes to a scorekeeper or an admin of either team, from any height', async function () {
    for (const name of [
      'homeScorekeeper',
      'awayScorekeeper',
      'divisionScorekeeper',
      'leagueScorekeeper',
      'awayManager',
      'siteAdmin'
    ]) {
      expect(await canScoreFor(name), name).equals(true)
    }
  })

  it('says no to a coach, a songkeeper, a videographer and a member', async function () {
    for (const name of [
      'coach',
      'songkeeper',
      'awaySongkeeper',
      'videographer',
      'member'
    ]) {
      expect(await canScoreFor(name), name).equals(false)
    }
  })

  // U10: the sides whose lineup this viewer saves as its coach or assistant.
  it('lists the sides whose team the viewer coaches or assists, and none for a scorekeeper or a non-member', async function () {
    const sidesFor = async (name: string): Promise<string[]> => {
      const response = await fetch(`${base}/games/${game}`, {
        headers: { 'x-test-user': String(idOf(name)) }
      })
      expect(response.status, name).equals(200)
      return asGameDetail(await response.json()).coachSides
    }
    expect(await sidesFor('coach')).deep.equals(['home'])
    expect(await sidesFor('awayManager')).deep.equals(['away'])
    expect(await sidesFor('bothCoach')).deep.equals(['away', 'home'])
    expect(await sidesFor('siteAdmin')).deep.equals(['away', 'home'])
    expect(await sidesFor('assistant')).deep.equals(['home'])
    for (const name of ['homeScorekeeper', 'member', 'outsider'])
      expect(await sidesFor(name), name).deep.equals([])
  })

  const canDjFor = async (name: string): Promise<boolean> => {
    const response = await fetch(`${base}/games/${game}`, {
      headers: { 'x-test-user': String(idOf(name)) }
    })
    expect(response.status, name).equals(200)
    return asGameDetail(await response.json()).canDj
  }

  // U27: DJ Game is for whoever keeps either team's walk-up songs, which
  // every scorekeeper does.
  it('offers DJ Game to a songkeeper, a scorekeeper or an admin of either team', async function () {
    for (const name of [
      'songkeeper',
      'awaySongkeeper',
      'homeScorekeeper',
      'leagueScorekeeper',
      'awayManager',
      'siteAdmin'
    ]) {
      expect(await canDjFor(name), name).equals(true)
    }
    for (const name of ['coach', 'videographer', 'member']) {
      expect(await canDjFor(name), name).equals(false)
    }
  })
})
