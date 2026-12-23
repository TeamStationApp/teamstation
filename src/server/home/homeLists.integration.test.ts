import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { HomeSeason } from '../../common/api'
import { makeId } from '../../common/ids'
import type { Role } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { hashToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import type { SpaceSettings } from '../media/spacesHls'
import { withAudit } from '../middleware/withAudit'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { divisionRoutes } from '../routes/divisions'
import { groupRoutes } from '../routes/groups'
import { meRoutes } from '../routes/me'
import { teamRoutes } from '../routes/teams'
import { homeLists } from './homeLists'

/**
 * `GET /me/home`: direct ties first, then inherited or admin-only rows,
 * each group by latest game start. A site administrator's home is the
 * same set they would have without that flag.
 */

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_home_lists_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)
const taken = new Set<number>()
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

interface Row {
  id: string
  name: string
  direct: boolean
  source: string
  kind?: string
  games?: number
  teams?: number
  videos?: number
  externalIds?: string[]
  record?: {
    w: number
    l: number
    t: number
    divisionName: string | null
  } | null
}

interface Lists {
  teams: Row[]
  seasons: HomeSeason[]
  divisions: Row[]
  leagues: Row[]
}

describe('GET /me/home', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const fx: Record<string, string> = {}

  const database = (): Kysely<Database> => {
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

    const foes = await team('Foes')
    const ball = await team('Ball')
    fx.foes = foes

    const order = await user('Alex Lee')
    fx.order = order.token
    fx.future = await team('Future')
    fx.later = await team('Later')
    fx.alpha = await team('Alpha')
    fx.sameA = await team('Same')
    fx.sameB = await team('Same')
    fx.zebra = await team('Zebra')
    fx.early = await team('Early')
    fx.aaa = await team('Aaa')
    fx.late = await team('Late')
    for (const id of [
      fx.future,
      fx.later,
      fx.alpha,
      fx.sameA,
      fx.sameB,
      fx.zebra,
      fx.early,
      fx.aaa
    ])
      await member(order.id, id)
    await flag(order.id, 'team', fx.late, 'admin')
    await play(fx.future, '2027-06-01T15:00:00Z')
    await play(fx.later, '2026-08-01T15:00:00Z')
    await play(fx.alpha, '2026-06-01T15:00:00Z')
    await play(fx.sameA, '2026-06-01T15:00:00Z')
    await play(fx.sameB, '2026-06-01T15:00:00Z')
    await play(fx.zebra, '2026-06-01T15:00:00Z')
    await play(fx.early, '2020-01-01T15:00:00Z')
    await play(fx.late, '2030-01-01T15:00:00Z')

    const clocks = await user('Jordan Blake')
    fx.clocks = clocks.token
    fx.clocksId = clocks.id
    fx.zuluLeague = await league('Zulu League')
    fx.alphaLeague = await league('Alpha League')
    fx.zuluDivision = await division('Zulu Division', {
      leagueId: fx.zuluLeague
    })
    fx.alphaDivision = await division('Alpha Division', {
      leagueId: fx.alphaLeague
    })
    await leagueMember(clocks.id, fx.zuluLeague)
    await leagueMember(clocks.id, fx.alphaLeague)
    await play(ball, '2028-04-01T15:00:00Z', fx.zuluDivision)
    await play(ball, '2020-04-01T15:00:00Z', fx.alphaDivision)

    const flags = await user('Sam Rivera')
    fx.flags = flags.token
    fx.coachT = await team('Coach')
    fx.asstT = await team('Assistant')
    fx.scoreT = await team('Score')
    fx.songT = await team('Song')
    fx.videoT = await team('Video')
    await flag(flags.id, 'team', fx.coachT, 'coach')
    await flag(flags.id, 'team', fx.asstT, 'assistant')
    await flag(flags.id, 'team', fx.scoreT, 'scorekeeper')
    await flag(flags.id, 'team', fx.songT, 'songkeeper')
    await flag(flags.id, 'team', fx.videoT, 'videographer')
    fx.divisionCoach = await division('Coached Division')
    fx.teamInDivision = await team('Inherited Team')
    await flag(flags.id, 'division', fx.divisionCoach, 'coach')
    await inDivision(fx.divisionCoach, fx.teamInDivision)
    fx.leagueCoach = await league('Coached League')
    fx.divisionUnderLeague = await division('Under League', {
      leagueId: fx.leagueCoach
    })
    fx.teamUnderLeague = await team('Under League Team')
    await flag(flags.id, 'league', fx.leagueCoach, 'coach')
    await inDivision(fx.divisionUnderLeague, fx.teamUnderLeague)
    fx.divisionAdmin = await division('Admin Division')
    await flag(flags.id, 'division', fx.divisionAdmin, 'admin')
    fx.leagueAdmin = await league('Admin League')
    await flag(flags.id, 'league', fx.leagueAdmin, 'admin')
    fx.divisionMember = await division('Member Division')
    await divisionMember(flags.id, fx.divisionMember)
    await play(ball, '2026-05-01T15:00:00Z', fx.divisionMember)
    await database()
      .insertInto('games')
      .values({
        id: makeId('game'),
        home_team_id: ball,
        away_team_id: fx.foes,
        division_id: fx.divisionMember,
        start_at: new Date('2026-05-01T17:00:00Z'),
        status: 'cancelled',
        cancellation_reason: 'cleared'
      })
      .execute()
    fx.leagueMember = await league('Member League')
    await leagueMember(flags.id, fx.leagueMember)
    fx.divisionFollow = await division('Followed Division')
    await follow(flags.id, 'division', fx.divisionFollow)
    fx.leagueFollow = await league('Followed League')
    await follow(flags.id, 'league', fx.leagueFollow)

    const ties = await user('Riley Chen')
    fx.ties = ties.token
    fx.memberT = await team('Member')
    fx.playerT = await team('Player')
    fx.ownerT = await team('Owner')
    fx.managerT = await team('Manager')
    fx.adminT = await team('Admin Only')
    fx.followT = await team('Followed')
    fx.bothT = await team('Both')
    fx.survivor = await team('Survivor')
    const oldA = await team('Old A', { mergedInto: fx.survivor })
    const oldB = await team('Old B', { mergedInto: fx.survivor })
    fx.survivorMem = await team('Survivor Mem')
    const oldMem = await team('Old Mem', { mergedInto: fx.survivorMem })
    fx.externalT = await team('External', { kind: 'external' })
    fx.externalFollow = await team('External Follow', { kind: 'external' })
    await member(ties.id, fx.memberT)
    await member(ties.id, fx.playerT, 'member', true)
    await member(ties.id, fx.ownerT, 'owner')
    await member(ties.id, fx.managerT, 'manager')
    await flag(ties.id, 'team', fx.adminT, 'admin')
    await follow(ties.id, 'team', fx.followT)
    await member(ties.id, fx.bothT)
    await follow(ties.id, 'team', fx.bothT)
    await follow(ties.id, 'team', oldA)
    await follow(ties.id, 'team', oldB)
    await member(ties.id, oldMem)
    await member(ties.id, fx.externalT)
    await follow(ties.id, 'team', fx.externalFollow)
    await follow(ties.id, 'team', makeId('team'))
    await follow(ties.id, 'division', makeId('division'))
    await follow(ties.id, 'league', makeId('league'))
    const spring2024 = await division('Spring 2024', { year: 2024 })
    const spring2025 = await division('Spring 2025', { year: 2025 })
    await play(fx.memberT, '2024-06-01T15:00:00Z', spring2024, {
      home: 1,
      away: 3
    })
    await play(fx.memberT, '2025-06-01T15:00:00Z', spring2025, {
      home: 4,
      away: 2
    })
    await database()
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'team',
        entity_id: fx.memberT,
        system: 'otherLeague',
        kind: 'team',
        external_id: 'ext-member',
        created_at: new Date()
      })
      .execute()

    const parent = await user('Casey Morgan')
    const child1 = await user('Avery Quinn')
    const child2 = await user('Drew Parker')
    fx.parent = parent.token
    fx.guardTeam = await team('Guard')
    fx.familyTeam = await team('Family')
    await member(child1.id, fx.guardTeam, 'member', true)
    await member(child2.id, fx.familyTeam, 'member', true)
    await link(parent.id, child1.id, 'guardian')
    await link(parent.id, child2.id, 'family')

    const keeper = await user('Eden Brooks')
    const closed = await user('Finn Cole', { mergedInto: keeper.id })
    fx.keeper = keeper.token
    fx.closedDivision = await division('Closed Division')
    fx.closedTeam = await team('Closed Team')
    await divisionMember(closed.id, fx.closedDivision)
    await flag(closed.id, 'team', fx.closedTeam, 'coach')

    const empty = await user('Gray Diaz')
    fx.empty = empty.token

    const disabled = await user('Harper Ellis', { disabled: true })
    fx.disabled = disabled.id
    const disabledTeam = await team('Disabled Team')
    await member(disabled.id, disabledTeam)
    await follow(disabled.id, 'team', await team('Disabled Follow'))

    const mergedKeeper = await user('Indigo Frost')
    const merged = await user('Jules Hart', { mergedInto: mergedKeeper.id })
    fx.merged = merged.id
    await member(merged.id, await team('Merged Team'))

    const site = await user('Kai Nguyen', { admin: true })
    fx.site = site.token
    fx.adminTeam = await team('Direct Team')
    fx.unrelatedTeam = await team('Unrelated Team')
    fx.adminDivision = await division('Direct Division')
    fx.unrelatedDivision = await division('Unrelated Division')
    fx.adminLeague = await league('Direct League')
    fx.unrelatedLeague = await league('Unrelated League')
    await member(site.id, fx.adminTeam)
    await divisionMember(site.id, fx.adminDivision)
    await leagueMember(site.id, fx.adminLeague)

    const app = express()
    app.use(withActor(db))
    app.use(jsonBody)
    app.use(withAudit(db))
    app.use('/api/v1', meRoutes(db, undefined, media))
    app.use('/api/v1', teamRoutes(db, media))
    app.use('/api/v1', divisionRoutes(db, media))
    app.use('/api/v1', groupRoutes(db, media))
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

  async function user(
    name: string,
    opts: { admin?: boolean; disabled?: boolean; mergedInto?: string } = {}
  ): Promise<{ id: string; token: string }> {
    const made = mintUserId(id => taken.has(id))
    taken.add(made.userId)
    const id = userIdOfGumbo(made.userId)
    const now = new Date()
    await insertFixtureUsers(database(), {
      id: made.userId,
      legacyId: made.legacyId,
      display_name: name,
      login_enabled: true,
      is_admin: opts.admin === true,
      ...(opts.disabled === true ? { disabled_at: now } : {}),
      ...(opts.mergedInto != null ? { merged_into: opts.mergedInto } : {}),
      created_at: now,
      updated_at: now
    })
    const token = `tok_home_${made.userId}`
    await database()
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: id,
        token_hash: hashToken(token),
        created_at: now,
        expires_at: new Date(now.getTime() + 3_600_000)
      })
      .execute()
    return { id, token }
  }

  async function team(
    name: string,
    opts: { kind?: 'external'; mergedInto?: string } = {}
  ): Promise<string> {
    const id = makeId('team')
    await database()
      .insertInto('teams')
      .values({
        id,
        name,
        ...(opts.kind != null ? { kind: opts.kind } : {}),
        ...(opts.mergedInto != null ? { merged_into: opts.mergedInto } : {})
      })
      .execute()
    return id
  }

  async function division(
    name: string,
    opts: { leagueId?: string; year?: number; endsOn?: string } = {}
  ): Promise<string> {
    const id = makeId('division')
    await database()
      .insertInto('divisions')
      .values({
        id,
        name,
        year: opts.year ?? 2026,
        starts_on: '2026-03-01',
        ends_on: opts.endsOn ?? '2026-06-30',
        league_id: opts.leagueId ?? null
      })
      .execute()
    return id
  }

  async function league(name: string): Promise<string> {
    const id = makeId('league')
    await database().insertInto('leagues').values({ id, name }).execute()
    return id
  }

  async function play(
    homeId: string,
    start: string,
    divisionId?: string,
    score?: { home: number; away: number }
  ): Promise<void> {
    await database()
      .insertInto('games')
      .values({
        id: makeId('game'),
        home_team_id: homeId,
        away_team_id: fx.foes,
        start_at: new Date(start),
        division_id: divisionId ?? null,
        ...(score == null
          ? {}
          : {
              status: 'final' as const,
              home_score: score.home,
              away_score: score.away
            })
      })
      .execute()
  }

  async function member(
    userId: string,
    teamId: string,
    role: 'owner' | 'manager' | 'member' = 'member',
    isPlayer = false
  ): Promise<void> {
    await database()
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: teamId,
        role,
        is_player: isPlayer,
        joined_at: new Date()
      })
      .execute()
  }

  async function flag(
    userId: string,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string,
    role: Role
  ): Promise<void> {
    await database()
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: scopeType,
        scope_id: scopeId,
        role,
        granted_at: new Date()
      })
      .execute()
  }

  async function divisionMember(
    userId: string,
    divisionId: string
  ): Promise<void> {
    await database()
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        user_id: userId,
        division_id: divisionId,
        joined_at: new Date()
      })
      .execute()
  }

  async function leagueMember(userId: string, leagueId: string): Promise<void> {
    await database()
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: userId,
        league_id: leagueId,
        joined_at: new Date()
      })
      .execute()
  }

  async function follow(
    userId: string,
    kind: 'league' | 'division' | 'team',
    groupId: string
  ): Promise<void> {
    await database()
      .insertInto('follows')
      .values({ user_id: userId, group_type: kind, group_id: groupId })
      .execute()
  }

  async function link(
    parentId: string,
    childId: string,
    kind: 'guardian' | 'family'
  ): Promise<void> {
    await database()
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: parentId,
        related_user_id: childId,
        kind,
        created_at: new Date()
      })
      .execute()
  }

  async function inDivision(divisionId: string, teamId: string): Promise<void> {
    await database()
      .insertInto('division_teams')
      .values({
        division_id: divisionId,
        team_id: teamId,
        joined_at: new Date()
      })
      .execute()
  }

  async function lists(token: string): Promise<Lists> {
    const response = await fetch(`${base}/me/home`, {
      headers: { authorization: `Bearer ${token}` }
    })
    expect(response.status).equals(200)
    return (await response.json()) as Lists
  }

  function ids(rows: Row[]): string[] {
    return rows.map(row => row.id)
  }

  function partition(rows: Row[], direct: string[], indirect: string[]): void {
    let seenIndirect = false
    for (const row of rows) {
      if (row.direct) expect(seenIndirect, row.name).equals(false)
      else seenIndirect = true
    }
    expect(
      rows
        .filter(row => row.direct)
        .map(row => row.id)
        .sort()
    ).deep.equals([...direct].sort())
    expect(
      rows
        .filter(row => !row.direct)
        .map(row => row.id)
        .sort()
    ).deep.equals([...indirect].sort())
  }

  it('puts a direct team ahead of a later indirect one, then sorts inside the group', async () => {
    const home = await lists(fx.order)
    console.log(
      home.teams
        .map(row => `${row.name} ${row.direct ? 'direct' : 'indirect'}`)
        .join(', ')
    )
    const same = [fx.sameA, fx.sameB].sort((a, b) => a.localeCompare(b))
    expect(ids(home.teams)).deep.equals([
      fx.future,
      fx.later,
      fx.alpha,
      same[0],
      same[1],
      fx.zebra,
      fx.early,
      fx.aaa,
      fx.late
    ])
    expect(home.teams.map(row => row.direct)).deep.equals([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false
    ])
    expect(home.divisions).deep.equals([])
    expect(home.leagues).deep.equals([])
  })

  it('orders a league by the latest game in any of its divisions', async () => {
    const home = await lists(fx.clocks)
    expect(ids(home.leagues)).deep.equals([fx.zuluLeague, fx.alphaLeague])
    expect(
      home.leagues.every(row => row.direct && row.source === 'member')
    ).equals(true)
    // A division by its end, not its games: these end together, so by name.
    expect(ids(home.divisions)).deep.equals([fx.alphaDivision, fx.zuluDivision])
    expect(
      home.divisions.every(row => !row.direct && row.source === 'member')
    ).equals(true)
    expect(home.teams).deep.equals([])
  })

  it('orders divisions direct first, then by the end that applies to them, then by name, each with its season', async () => {
    const reader = await user('Casey Season')
    const harbor = await league('Harbor League')
    const bravo = await division('Bravo', {
      leagueId: harbor,
      endsOn: '2027-05-31'
    })
    const alpha = await division('Alpha', { leagueId: harbor })
    const charlie = await division('Charlie', {
      leagueId: harbor,
      endsOn: '2027-05-31'
    })
    const zed = await division('Zed', { endsOn: '2026-04-30' })
    const followed = await division('Followed Cup', { endsOn: '2030-01-31' })
    await leagueMember(reader.id, harbor)
    await divisionMember(reader.id, zed)
    await follow(reader.id, 'division', followed)
    // Harbor's administrators put Bravo in Spring 2027, on Bravo's dates;
    // Alpha and Charlie stay in no season, as they were made.
    const spring = makeId('season')
    await database()
      .insertInto('seasons')
      .values({
        id: spring,
        league_id: harbor,
        name: 'Spring 2027',
        starts_on: '2026-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await database()
      .updateTable('divisions')
      .set({ season_id: spring })
      .where('id', '=', bravo)
      .execute()
    const home = await lists(reader.token)
    expect(ids(home.divisions)).deep.equals([
      followed,
      zed,
      bravo,
      charlie,
      alpha
    ])
    const row = (id: string): Row => home.divisions.find(one => one.id === id)!
    expect(row(bravo)).deep.include({
      source: 'member',
      leagueName: 'Harbor League',
      season: { id: spring, name: 'Spring 2027' },
      endsOn: '2027-05-31'
    })
    expect(row(alpha)).deep.include({
      endsOn: '2026-06-30',
      season: null,
      leagueName: 'Harbor League'
    })
    expect(row(charlie)).deep.include({ season: null })
    // A member division with no league carries no league's name.
    expect(row(zed)).deep.include({
      source: 'member',
      leagueId: null,
      leagueName: null,
      season: null,
      endsOn: '2026-04-30'
    })
    expect(row(followed)).deep.include({
      source: 'follow',
      season: null,
      datesOverridden: false,
      endsOn: '2030-01-31'
    })
  })

  it('lists the seasons of the divisions one is in, newest first, each once with its count', async () => {
    const reader = await user('Mookie Betts')
    const harbor = await league('Harbor Nine')
    await leagueMember(reader.id, harbor)
    const made = new Map<string, string>()
    /** A season of Harbor Nine from its first day, with this many divisions. */
    const season = async (
      name: string,
      startsOn: string,
      divisions: number,
      leagueId = harbor
    ): Promise<string[]> => {
      const id = makeId('season')
      made.set(name, id)
      await database()
        .insertInto('seasons')
        .values({
          id,
          league_id: leagueId,
          name,
          starts_on: startsOn,
          ends_on: '2028-12-31',
          timezone: 'UTC'
        })
        .execute()
      const held: string[] = []
      for (let one = 0; one < divisions; one++)
        held.push(await division(`${name} ${one}`, { leagueId }))
      if (held.length > 0)
        await database()
          .updateTable('divisions')
          .set({ season_id: id })
          .where('id', 'in', held)
          .execute()
      return held
    }
    await season('Spring 2026', '2026-01-01', 1)
    await season('Spring 2027', '2027-01-01', 2)
    // Starts with Spring 2027: by name.
    await season('Autumn League 2027', '2027-01-01', 1)
    await season('Fall 2026', '2026-09-01', 1)
    // Their numbers read as numbers.
    await season('Session 10', '2025-06-01', 1)
    await season('Session 2', '2025-06-01', 1)
    // With no division of the reader's, or one only followed: not listed.
    await season('Fall 2027', '2027-09-01', 0)
    const other = await league('Lakeside Nine')
    const [followed] = await season('Winter 2028', '2028-01-01', 1, other)
    await follow(reader.id, 'division', followed)
    const home = await lists(reader.token)
    expect(ids(home.divisions)).includes(followed)
    expect(home.seasons).deep.equals(
      (
        [
          ['Autumn League 2027', 1],
          ['Spring 2027', 2],
          ['Fall 2026', 1],
          ['Spring 2026', 1],
          ['Session 2', 1],
          ['Session 10', 1]
        ] as const
      ).map(([name, divisions]) => ({
        id: made.get(name),
        name,
        leagueId: harbor,
        leagueName: 'Harbor Nine',
        leaguePictureUrl: null,
        divisions
      }))
    )
    // In one division of a season and only following its other, one counts.
    const player = await user('Freddie Freeman')
    const [inOne, followedToo] = await season('Summer 2028', '2028-06-01', 2)
    await divisionMember(player.id, inOne)
    await follow(player.id, 'division', followedToo)
    const theirs = await lists(player.token)
    expect(ids(theirs.divisions).sort()).deep.equals(
      [inOne, followedToo].sort()
    )
    expect(
      theirs.seasons.map(held => `${held.name} ${held.divisions}`)
    ).deep.equals(['Summer 2028 1'])
  })

  it("gives a member division and its season their league's id and signed picture, for their tiles", async () => {
    const signed: SpaceSettings = {
      endpoint: 'https://media.example.test',
      region: 'test',
      bucket: 'synthetic-images',
      accessKeyId: '00000000000000000000',
      secretAccessKey: '0000000000000000000000000000000000000000',
      pathStyle: true
    }
    await database()
      .updateTable('leagues')
      .set({ logo_path: 'fixtures/zulu-league' })
      .where('id', '=', fx.zuluLeague)
      .execute()
    try {
      const home = await homeLists(database(), fx.clocksId, signed)
      const zulu = home.divisions.find(row => row.id === fx.zuluDivision)!
      expect(zulu.leagueId).equals(fx.zuluLeague)
      const picture = new URL(String(zulu.leaguePictureUrl))
      expect(picture.hostname).equals('media.example.test')
      expect(picture.pathname.endsWith('/fixtures/zulu-league-96.png')).equals(
        true
      )
      expect(picture.searchParams.has('X-Amz-Signature')).equals(true)
      // A league with no picture gives its division none.
      const alpha = home.divisions.find(row => row.id === fx.alphaDivision)!
      expect(alpha.leagueId).equals(fx.alphaLeague)
      expect(alpha.leaguePictureUrl).equals(null)
      // A season's row has its league's picture too.
      const reader = await user('Mookie Betts')
      const harbor = await league('Harbor Nine')
      await leagueMember(reader.id, harbor)
      await database()
        .updateTable('leagues')
        .set({ logo_path: 'fixtures/harbor-league' })
        .where('id', '=', harbor)
        .execute()
      const seasonId = makeId('season')
      await database()
        .insertInto('seasons')
        .values({
          id: seasonId,
          league_id: harbor,
          name: 'Spring 2029',
          starts_on: '2029-01-01',
          ends_on: '2029-12-31',
          timezone: 'UTC'
        })
        .execute()
      await database()
        .updateTable('divisions')
        .set({ season_id: seasonId })
        .where('id', '=', await division('Majors', { leagueId: harbor }))
        .execute()
      const { seasons } = await homeLists(database(), reader.id, signed)
      expect(seasons.map(row => [row.id, row.leagueId])).deep.equals([
        [seasonId, harbor]
      ])
      const badge = new URL(String(seasons[0].leaguePictureUrl))
      expect(badge.pathname.endsWith('/fixtures/harbor-league-96.png')).equals(
        true
      )
      expect(badge.searchParams.has('X-Amz-Signature')).equals(true)
    } finally {
      await database()
        .updateTable('leagues')
        .set({ logo_path: null })
        .where('id', '=', fx.zuluLeague)
        .execute()
    }
  })

  it('treats staff flags, memberships and follows as direct, and inheritance or admin as indirect', async () => {
    const home = await lists(fx.flags)
    partition(
      home.teams,
      [fx.coachT, fx.asstT, fx.scoreT, fx.songT, fx.videoT],
      [fx.teamInDivision, fx.teamUnderLeague]
    )
    expect(home.teams.every(row => row.source === 'member')).equals(true)
    partition(
      home.divisions,
      [fx.divisionCoach, fx.divisionMember, fx.divisionFollow],
      [fx.divisionUnderLeague, fx.divisionAdmin]
    )
    const followedDivision = home.divisions.find(
      row => row.id === fx.divisionFollow
    )
    expect(followedDivision?.source).equals('follow')
    expect(followedDivision?.kind).equals('division')
    const memberDivision = home.divisions.find(
      row => row.id === fx.divisionMember
    )
    expect(memberDivision?.source).equals('member')
    expect(memberDivision?.games).equals(1)
    expect(memberDivision?.videos).equals(0)
    expect(memberDivision?.teams).equals(2)
    // A crossover against another division's team leaves the card's count.
    const played = await database()
      .selectFrom('games')
      .select(['id', 'home_team_id'])
      .where('division_id', '=', fx.divisionMember)
      .executeTakeFirstOrThrow()
    await database()
      .insertInto('games')
      .values({
        id: 'gam_home_crossover',
        home_team_id: played.home_team_id,
        away_team_id: fx.coachT,
        division_id: fx.divisionMember,
        cross_division_id: fx.divisionCoach,
        counts_in_both: true,
        start_at: new Date('2025-04-01T17:00:00Z')
      })
      .execute()
    try {
      const cards = (await lists(fx.flags)).divisions
      const crossed = cards.find(row => row.id === fx.divisionMember)
      expect(crossed?.teams).equals(2)
      expect(crossed?.games).equals(2)
      // It counts in both, so the visitors' division counts it too.
      const gamesOf = (rows: typeof cards): number | undefined =>
        rows.find(row => row.id === fx.divisionCoach)?.games
      expect(gamesOf(cards)).equals(gamesOf(home.divisions)! + 1)
    } finally {
      await database()
        .deleteFrom('games')
        .where('id', '=', 'gam_home_crossover')
        .execute()
    }
    partition(
      home.leagues,
      [fx.leagueCoach, fx.leagueMember, fx.leagueFollow],
      [fx.leagueAdmin]
    )
    expect(home.leagues.find(row => row.id === fx.leagueFollow)?.source).equals(
      'follow'
    )
    expect(home.leagues.find(row => row.id === fx.leagueFollow)?.kind).equals(
      'league'
    )
    expect(home.leagues.find(row => row.id === fx.leagueAdmin)?.source).equals(
      'member'
    )
  })

  it('keeps one member row when a follow is also a tie, and drops gone, merged and external rows', async () => {
    const home = await lists(fx.ties)
    partition(
      home.teams,
      [fx.memberT, fx.playerT, fx.followT, fx.bothT, fx.survivor],
      [fx.ownerT, fx.managerT, fx.adminT]
    )
    expect(home.teams.filter(row => row.id === fx.bothT)).length(1)
    expect(home.teams.find(row => row.id === fx.bothT)?.source).equals('member')
    expect(home.teams.find(row => row.id === fx.followT)?.source).equals(
      'follow'
    )
    expect(home.teams.find(row => row.id === fx.followT)?.kind).equals('team')
    expect(home.teams.filter(row => row.id === fx.survivor)).length(1)
    expect(home.teams.find(row => row.id === fx.survivor)?.source).equals(
      'follow'
    )
    expect(home.teams.find(row => row.id === fx.memberT)?.record).deep.equals({
      w: 1,
      l: 0,
      t: 0,
      divisionName: 'Spring 2025'
    })
    expect(
      home.teams.find(row => row.id === fx.memberT)?.externalIds
    ).deep.equals(['ext-member'])
    expect(home.teams.find(row => row.id === fx.playerT)?.record).equals(null)
    expect(home.teams.find(row => row.id === fx.ownerT)?.direct).equals(false)
    expect(home.divisions).deep.equals([])
    expect(home.leagues).deep.equals([])
  })

  it('counts a guardian or family link to a current player as a direct team', async () => {
    const home = await lists(fx.parent)
    partition(home.teams, [fx.guardTeam, fx.familyTeam], [])
    expect(
      home.teams.every(row => row.source === 'member' && row.direct)
    ).equals(true)
  })

  it('reads a division membership on a closed id onePerson still includes', async () => {
    const home = await lists(fx.keeper)
    expect(ids(home.divisions)).deep.equals([fx.closedDivision])
    expect(home.divisions[0].direct).equals(true)
    expect(home.divisions[0].source).equals('member')
    expect(ids(home.teams)).deep.equals([])
    expect(home.leagues).deep.equals([])
  })

  it('gives an empty account four empty arrays', async () => {
    expect(await lists(fx.empty)).deep.equals({
      teams: [],
      seasons: [],
      divisions: [],
      leagues: []
    })
  })

  it('gives a disabled, merged or missing account nothing', async () => {
    const none = { teams: [], seasons: [], divisions: [], leagues: [] }
    expect(await homeLists(database(), fx.disabled, media.space)).deep.equals(
      none
    )
    expect(await homeLists(database(), fx.merged, media.space)).deep.equals(
      none
    )
    const made = mintUserId(id => taken.has(id))
    expect(
      await homeLists(database(), userIdOfGumbo(made.userId), media.space)
    ).deep.equals(none)
  })

  it('omits rows a site administrator can open only because of that flag', async () => {
    const home = await lists(fx.site)
    console.log(`home teams ${home.teams.map(row => row.name).join(', ')}`)
    expect(ids(home.teams)).deep.equals([fx.adminTeam])
    expect(home.teams[0].direct).equals(true)
    expect(ids(home.divisions)).deep.equals([fx.adminDivision])
    expect(ids(home.leagues)).deep.equals([fx.adminLeague])
    const teams = await fetch(`${base}/teams`, {
      headers: { authorization: `Bearer ${fx.site}` }
    })
    expect(teams.status).equals(200)
    const teamBody = (await teams.json()) as Row[]
    expect(teamBody.some(row => row.id === fx.unrelatedTeam)).equals(true)
    expect(teamBody.some(row => row.id === fx.adminTeam)).equals(true)
    console.log(`GET /teams ${teamBody.map(row => row.name).join(', ')}`)
    const divisions = await fetch(`${base}/divisions`, {
      headers: { authorization: `Bearer ${fx.site}` }
    })
    expect(divisions.status).equals(200)
    const divisionBody = (await divisions.json()) as Row[]
    expect(divisionBody.some(row => row.id === fx.unrelatedDivision)).equals(
      true
    )
    const groups = await fetch(`${base}/me/groups`, {
      headers: { authorization: `Bearer ${fx.site}` }
    })
    expect(groups.status).equals(200)
    const groupBody = (await groups.json()) as Row[]
    expect(groupBody.some(row => row.id === fx.unrelatedLeague)).equals(true)
  })
})
