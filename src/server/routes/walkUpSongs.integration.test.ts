import type { Server } from 'node:http'

import { expect } from 'chai'
import express from 'express'
import { type Insertable, Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { GameChange } from '../../common/gameSocket'
import { makeId } from '../../common/ids'
import type { Role } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import type { WalkUpSong } from '../../common/walkUpSong'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import type { GameScope } from '../access'
import { PostgresFeed } from '../changeFeed/postgresFeed'
import type { Database, ScopeRolesTable } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { withAudit } from '../middleware/withAudit'
import { errorHandler } from '../middleware/withErrors'
import { GameFanout } from '../socket/fanout'
import { readWalkUpSong, walkUpSongRoutes } from './walkUpSongs'

/**
 * Who may set a player's walk-up song on a team, what a song must be, and
 * that every change reaches the games the team plays in.
 */
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_walkup_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const taken = new Set<number>()
const legacyOf = new Map<number, string>()
function mintUser(): number {
  const made = mintUserId(id => taken.has(id))
  taken.add(made.userId)
  legacyOf.set(made.userId, made.legacyId)
  return made.userId
}

const centerfield: WalkUpSong = {
  provider: 'appleMusic',
  providerId: '1440857781',
  isrc: 'USFI86900049',
  title: 'Centerfield',
  artist: 'John Fogerty',
  album: 'Centerfield',
  artworkUrl: null,
  durationMs: 230000,
  startMs: 10000,
  endMs: 25000
}
const fixture: WalkUpSong = {
  provider: 'localFile',
  providerId: 'lf:0123456789abcdef',
  isrc: null,
  title: 'Walkup Fixture',
  artist: 'TeamStation',
  album: null,
  artworkUrl: null,
  durationMs: 90000,
  startMs: 5000,
  endMs: 20000
}

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3000
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await wait(10)
  }
}

describe('walk-up songs', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database>
  let server: Server | undefined
  let fanout: GameFanout | undefined
  let feed: PostgresFeed | undefined
  let base = ''

  const leagueId = makeId('league')
  const divisionId = makeId('division')
  const teamId = makeId('team')
  const rivalId = makeId('team')
  const otherId = makeId('team')
  const finalGame = makeId('game')
  const laterGame = makeId('game')
  const elsewhereGame = makeId('game')

  // Players: two on the team, one on the rival, one who leaves.
  const batterId = mintUser()
  const secondId = mintUser()
  const rivalPlayerId = mintUser()
  const leaverId = mintUser()
  // People: one per flag on the team, songkeepers at each level, admins.
  const songkeeperId = mintUser()
  const divisionSongkeeperId = mintUser()
  const leagueSongkeeperId = mintUser()
  const teamAdminId = mintUser()
  const managerId = mintUser()
  const siteAdminId = mintUser()
  const scorekeeperId = mintUser()
  const coachId = mintUser()
  const videographerId = mintUser()
  const memberId = mintUser()
  // The batter's guardian, who belongs to no team.
  const parentId = mintUser()

  const songOf = (team: string, player: number): string =>
    `/teams/${team}/players/${userIdOfGumbo(player)}/walk-up-song`

  const send = async (
    method: 'PUT' | 'DELETE',
    path: string,
    viewer: number,
    body?: unknown
  ): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(base + path, {
      method,
      headers: {
        'x-test-user': String(viewer),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : JSON.parse(text)
    }
  }

  const subscriber = (): {
    sent: GameChange[]
    send: (message: GameChange) => void
    token: string
    userId: string
    signedOut: () => void
    resync: () => void
  } => {
    const sent: GameChange[] = []
    return {
      sent,
      send: message => {
        sent.push(message)
      },
      token: 'token',
      userId: 'usr',
      signedOut: () => undefined,
      resync: () => undefined
    }
  }
  const scopeOf = (gameId: string, home: string, away: string): GameScope => ({
    gameId,
    homeTeamId: home,
    awayTeamId: away,
    divisionId
  })

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${scratchName}`)
    pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })

    await db
      .insertInto('leagues')
      .values({ id: leagueId, name: 'Spring league' })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: divisionId,
        name: 'Spring 2026',
        year: 2026,
        league_id: leagueId
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: teamId, name: 'Badgers' },
        { id: rivalId, name: 'Legends' },
        { id: otherId, name: 'Owls' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: divisionId, team_id: teamId },
        { division_id: divisionId, team_id: rivalId }
      ])
      .execute()
    // This fixture explicitly models management in addition to competition.
    await db
      .updateTable('teams')
      .set({ league_id: leagueId })
      .where('id', 'in', [teamId, rivalId])
      .execute()
    await db
      .insertInto('division_team_parents')
      .values([
        { division_id: divisionId, team_id: teamId },
        { division_id: divisionId, team_id: rivalId }
      ])
      .execute()
    await insertFixtureUsers(
      db,
      [...taken].map(id => ({
        id,
        legacyId: legacyOf.get(id) ?? '',
        display_name: `Person ${id}`,
        is_admin: id === siteAdminId
      }))
    )
    const member = (
      userId: number,
      team: string,
      extra: { is_player?: boolean; role?: 'manager' } = {}
    ): {
      id: string
      user_id: string
      team_id: string
      is_player?: boolean
      role?: 'manager'
    } => ({
      id: makeId('membership'),
      user_id: userIdOfGumbo(userId),
      team_id: team,
      ...extra
    })
    await db
      .insertInto('memberships')
      .values([
        member(batterId, teamId, { is_player: true }),
        member(secondId, teamId, { is_player: true }),
        member(leaverId, teamId, { is_player: true }),
        member(rivalPlayerId, rivalId, { is_player: true }),
        member(managerId, teamId, { role: 'manager' }),
        member(memberId, teamId),
        member(songkeeperId, teamId),
        member(scorekeeperId, teamId),
        member(coachId, teamId),
        member(videographerId, teamId)
      ])
      .execute()
    const flag = (
      userId: number,
      scopeType: 'league' | 'division' | 'team',
      scopeId: string,
      role: Role
    ): Insertable<ScopeRolesTable> => ({
      id: makeId('scopeRole'),
      user_id: userIdOfGumbo(userId),
      scope_type: scopeType,
      scope_id: scopeId,
      role,
      granted_by: null,
      granted_at: new Date()
    })
    await db
      .insertInto('scope_roles')
      .values([
        flag(songkeeperId, 'team', teamId, 'songkeeper'),
        flag(divisionSongkeeperId, 'division', divisionId, 'songkeeper'),
        flag(leagueSongkeeperId, 'league', leagueId, 'songkeeper'),
        flag(teamAdminId, 'team', teamId, 'admin'),
        flag(scorekeeperId, 'team', teamId, 'scorekeeper'),
        flag(coachId, 'team', teamId, 'coach'),
        flag(videographerId, 'team', teamId, 'videographer')
      ])
      .execute()
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(parentId),
        related_user_id: userIdOfGumbo(batterId),
        kind: 'guardian'
      })
      .execute()
    const now = Date.now()
    await db
      .insertInto('games')
      .values([
        {
          id: finalGame,
          home_team_id: teamId,
          away_team_id: rivalId,
          division_id: divisionId,
          start_at: new Date(now - 30 * 86_400_000),
          status: 'final'
        },
        {
          id: laterGame,
          home_team_id: rivalId,
          away_team_id: teamId,
          division_id: divisionId,
          start_at: new Date(now + 21 * 86_400_000)
        },
        {
          id: elsewhereGame,
          home_team_id: otherId,
          away_team_id: rivalId,
          division_id: divisionId,
          start_at: new Date(now)
        }
      ])
      .execute()

    const app = express()
    app.use((req, _res, next) => {
      const id = req.header('x-test-user')
      if (id != null) {
        req.actor = {
          userId: userIdOfGumbo(Number(id)),
          isAdmin: Number(id) === siteAdminId,
          scopes: []
        }
      }
      next()
    })
    app.use(express.json())
    app.use(withAudit(db))
    app.use(walkUpSongRoutes(db))
    app.use(errorHandler)
    server = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => {
        resolve(listening)
      })
    })
    const bound = server.address()
    if (bound == null || typeof bound === 'string') throw new Error('no port')
    base = `http://127.0.0.1:${bound.port}`
  })

  after(async function () {
    await fanout?.close()
    await feed?.close()
    await new Promise<void>(resolve => {
      if (server == null) resolve()
      else
        server.close(() => {
          resolve()
        })
    })
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, scratchName)
      await admin.end()
    }
  })

  it('lets songkeepers of the team, division and league, scorekeepers, and admins, set a song', async function () {
    for (const viewer of [
      songkeeperId,
      divisionSongkeeperId,
      leagueSongkeeperId,
      scorekeeperId,
      teamAdminId,
      managerId,
      siteAdminId
    ]) {
      const song = { ...centerfield, startMs: 1000 + (viewer % 1000) }
      const answer = await send('PUT', songOf(teamId, batterId), viewer, song)
      expect(answer.status, String(viewer)).equals(200)
      expect(answer.body).deep.equals(song)
      expect(
        await readWalkUpSong(db, teamId, userIdOfGumbo(batterId))
      ).deep.equals(song)
    }
    const row = await db
      .selectFrom('walk_up_songs')
      .select(['set_by'])
      .where('team_id', '=', teamId)
      .where('user_id', '=', userIdOfGumbo(batterId))
      .executeTakeFirstOrThrow()
    expect(row.set_by).equals(userIdOfGumbo(siteAdminId))
  })

  it('answers 404 to anybody else, and for anybody who is not a player on the team', async function () {
    for (const viewer of [coachId, videographerId, memberId]) {
      for (const method of ['PUT', 'DELETE'] as const) {
        const answer = await send(
          method,
          songOf(teamId, secondId),
          viewer,
          method === 'PUT' ? centerfield : undefined
        )
        expect(answer.status, `${method} ${viewer}`).equals(404)
      }
    }
    // Rights come first: a bad body from somebody with none is still 404.
    expect(
      (await send('PUT', songOf(teamId, secondId), coachId, {})).status
    ).equals(404)
    // A member who does not play, a player on another team, and teams and
    // players that do not exist.
    for (const path of [
      songOf(teamId, memberId),
      songOf(teamId, rivalPlayerId),
      songOf(rivalId, rivalPlayerId),
      songOf('tem_none', batterId),
      `/teams/${teamId}/players/${userIdOfGumbo(1)}/walk-up-song`
    ]) {
      const answer = await send('PUT', path, songkeeperId, centerfield)
      expect(answer.status, path).equals(404)
    }
    // A site admin may set a song on any team, the rival's included.
    expect(
      (await send('PUT', songOf(rivalId, rivalPlayerId), siteAdminId, fixture))
        .status
    ).equals(200)
    expect(await readWalkUpSong(db, teamId, userIdOfGumbo(secondId))).equals(
      null
    )
  })

  it('lets a guardian set and remove their own child’s song, and nobody else’s', async function () {
    const before = await readWalkUpSong(db, teamId, userIdOfGumbo(batterId))
    const mine = await send('PUT', songOf(teamId, batterId), parentId, fixture)
    expect(mine.status).equals(200)
    expect(
      await readWalkUpSong(db, teamId, userIdOfGumbo(batterId))
    ).deep.equals(fixture)
    expect(
      (await send('DELETE', songOf(teamId, batterId), parentId)).status
    ).equals(204)
    expect(await readWalkUpSong(db, teamId, userIdOfGumbo(batterId))).equals(
      null
    )
    for (const method of ['PUT', 'DELETE'] as const) {
      const answer = await send(
        method,
        songOf(teamId, secondId),
        parentId,
        method === 'PUT' ? fixture : undefined
      )
      expect(answer.status, method).equals(404)
    }
    expect(await readWalkUpSong(db, teamId, userIdOfGumbo(secondId))).equals(
      null
    )
    if (before != null)
      await send('PUT', songOf(teamId, batterId), siteAdminId, before)
  })

  it('refuses a bad body with 400', async function () {
    for (const body of [
      {},
      [],
      'song',
      { ...centerfield, provider: 'spotify' },
      { ...centerfield, providerId: '' },
      { ...fixture, providerId: 'lf:nothex' },
      { ...centerfield, title: '' },
      { ...centerfield, durationMs: 0 },
      { ...centerfield, startMs: -1 },
      { ...centerfield, endMs: centerfield.startMs + 999 },
      { ...centerfield, endMs: centerfield.startMs + 60001 },
      { ...centerfield, startMs: 229000, endMs: 231000 }
    ]) {
      const answer = await send(
        'PUT',
        songOf(teamId, secondId),
        songkeeperId,
        body
      )
      expect(answer.status, JSON.stringify(body)).equals(400)
    }
    expect(await readWalkUpSong(db, teamId, userIdOfGumbo(secondId))).equals(
      null
    )
  })

  it('removes a song, and answers 204 again when there is none', async function () {
    await send('PUT', songOf(teamId, secondId), songkeeperId, fixture)
    expect(
      (await send('DELETE', songOf(teamId, secondId), songkeeperId)).status
    ).equals(204)
    expect(await readWalkUpSong(db, teamId, userIdOfGumbo(secondId))).equals(
      null
    )
    expect(
      (await send('DELETE', songOf(teamId, secondId), songkeeperId)).status
    ).equals(204)
  })

  it('audits each change', async function () {
    await send('PUT', songOf(teamId, leaverId), songkeeperId, centerfield)
    await send('PUT', songOf(teamId, leaverId), songkeeperId, fixture)
    await send('DELETE', songOf(teamId, leaverId), songkeeperId)
    let audited: Array<{ method: string; before: unknown; after: unknown }> = []
    for (let tries = 0; tries < 100 && audited.length < 3; tries++) {
      await wait(10)
      audited = await db
        .selectFrom('audit_log')
        .select(['method', 'before', 'after', 'at'])
        .where('entity_type', '=', 'walkUpSong')
        .where('entity_id', '=', userIdOfGumbo(leaverId))
        .orderBy('at')
        .execute()
        .then(rows => rows.map(({ at: _, ...row }) => row))
    }
    expect(audited).deep.equals([
      {
        method: 'PUT',
        before: { teamId, song: null },
        after: { teamId, song: centerfield }
      },
      {
        method: 'PUT',
        before: { teamId, song: centerfield },
        after: { teamId, song: fixture }
      },
      {
        method: 'DELETE',
        before: { teamId, song: fixture },
        after: { teamId, song: null }
      }
    ])
  })

  it('goes with its player, and with its team', async function () {
    await send('PUT', songOf(teamId, leaverId), songkeeperId, centerfield)
    await db
      .deleteFrom('users')
      .where('id', '=', userIdOfGumbo(leaverId))
      .execute()
    expect(await readWalkUpSong(db, teamId, userIdOfGumbo(leaverId))).equals(
      null
    )

    const gone = makeId('team')
    await db.insertInto('teams').values({ id: gone, name: 'Gone' }).execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(secondId),
        team_id: gone,
        is_player: true
      })
      .execute()
    await send('PUT', songOf(gone, secondId), siteAdminId, fixture)
    expect(await readWalkUpSong(db, gone, userIdOfGumbo(secondId))).deep.equals(
      fixture
    )
    await db.deleteFrom('teams').where('id', '=', gone).execute()
    expect(await readWalkUpSong(db, gone, userIdOfGumbo(secondId))).equals(null)
  })

  it('refuses a clip the table does not allow, whoever writes it', async function () {
    const row = {
      team_id: teamId,
      user_id: userIdOfGumbo(secondId),
      provider: 'appleMusic' as const,
      provider_id: '1',
      title: 'T',
      artist: 'A',
      duration_ms: 60000,
      start_ms: 0,
      end_ms: 30000,
      set_by: userIdOfGumbo(siteAdminId)
    }
    for (const bad of [
      { provider: 'spotify' as 'appleMusic' },
      { duration_ms: 0, end_ms: 0 },
      { start_ms: -1 },
      { end_ms: 500 },
      { end_ms: 61000 },
      { duration_ms: 20000 }
    ]) {
      let refused = false
      try {
        await db
          .insertInto('walk_up_songs')
          .values({ ...row, ...bad })
          .execute()
      } catch {
        refused = true
      }
      expect(refused, JSON.stringify(bad)).equals(true)
    }
  })

  it('announces a change to every game of the team, final or weeks away', async function () {
    feed = new PostgresFeed({
      databaseUrl: scratchUrl,
      log: () => undefined
    })
    fanout = new GameFanout({
      db,
      feed,
      authorize: async subscribers => subscribers.map(() => true),
      log: () => undefined
    })
    await fanout.listening
    const onFinal = subscriber()
    const onLater = subscriber()
    const onElsewhere = subscriber()
    fanout.watch(finalGame, scopeOf(finalGame, teamId, rivalId), onFinal)
    fanout.watch(laterGame, scopeOf(laterGame, rivalId, teamId), onLater)
    fanout.watch(
      elsewhereGame,
      scopeOf(elsewhereGame, otherId, rivalId),
      onElsewhere
    )

    expect(
      (await send('PUT', songOf(teamId, secondId), songkeeperId, fixture))
        .status
    ).equals(200)
    await until(
      () => onFinal.sent.length === 1 && onLater.sent.length === 1,
      'the song on both games'
    )
    for (const [heard, gameId] of [
      [onFinal, finalGame],
      [onLater, laterGame]
    ] as const) {
      expect(heard.sent[0]).to.include({
        type: 'change',
        gameId,
        kind: 'walkUpSong'
      })
      expect(heard.sent[0].data).deep.equals({
        teamId,
        userId: userIdOfGumbo(secondId),
        song: fixture
      })
    }

    // Two players at once are two changes, both sent.
    await Promise.all([
      send('PUT', songOf(teamId, batterId), songkeeperId, centerfield),
      send('DELETE', songOf(teamId, secondId), songkeeperId)
    ])
    await until(() => onFinal.sent.length === 3, 'both players')
    const byPlayer = new Map(
      onFinal.sent.slice(1).map(message => {
        const data = message.data as Extract<
          GameChange,
          { kind: 'walkUpSong' }
        >['data']
        return [data.userId, data.song]
      })
    )
    expect(byPlayer.get(userIdOfGumbo(batterId))).deep.equals(centerfield)
    expect(byPlayer.get(userIdOfGumbo(secondId))).equals(null)

    // A removal with nothing to remove announces nothing.
    await send('DELETE', songOf(teamId, secondId), songkeeperId)
    await wait(300)
    expect(onFinal.sent).length(3)
    expect(onLater.sent).length(3)
    expect(onElsewhere.sent).length(0)
  })
})
