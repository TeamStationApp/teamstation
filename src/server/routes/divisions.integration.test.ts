import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import {
  addCrossover,
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { visibleScopes } from '../access'
import { hashToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { publicGames } from '../groups/publicSummary'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { listedIn } from '../seasons/crossDivision'
import {
  divisionRoutes,
  inSchedule,
  scheduleOf,
  schedulePage
} from './divisions'
import { eventListRoutes } from './eventList'

/**
 * `GET /divisions`: the divisions a caller may see, with what is in each, and
 * the divisions some teams play in (`?team=`).
 */

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_divisions_route_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const ADMIN = 'tok_divisions_admin_000000000000000000'
const MEMBER = 'tok_divisions_member_00000000000000000'
const DIVISION_ADMIN = 'tok_divisions_divisionadmin_000000000000'
const TEAM_ADMIN = 'tok_divisions_teamadmin_00000000000000'
const OUTSIDER = 'tok_divisions_outsider_000000000000000'

const people = (() => {
  const made: Array<ReturnType<typeof mintUserId>> = []
  const next = (): ReturnType<typeof mintUserId> => {
    const one = mintUserId(id => made.some(other => other.userId === id))
    made.push(one)
    return one
  }
  return {
    admin: next(),
    member: next(),
    divisionAdmin: next(),
    teamAdmin: next(),
    outsider: next()
  }
})()

interface Answer {
  status: number
  body: any
}

describe('GET /divisions', function () {
  this.timeout(60000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  let media: MediaContext | undefined
  // Harbor League is opened to its teams' members; Bayside is not; Inland
  // has nobody this test signs in as.
  const harbor = makeId('division')
  const bayside = makeId('division')
  const inland = makeId('division')
  const herons = makeId('team')
  const sealions = makeId('team')
  const bobcats = makeId('team')
  const coyotes = makeId('team')
  const gulls = makeId('team')
  // Inland's league has a picture, which Inland, with none of its own, is
  // drawn with.
  const inlandLeague = makeId('league')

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
      (
        [
          [people.admin, 'Ty Cobb', true],
          [people.member, 'Mel Ott', false],
          [people.divisionAdmin, 'Cy Young', false],
          [people.teamAdmin, 'Al Kaline', false],
          [people.outsider, 'Rod Carew', false]
        ] as const
      ).map(([made, name, isAdmin]) => ({
        id: made.userId,
        legacyId: made.legacyId,
        display_name: name,
        is_admin: isAdmin,
        created_at: now,
        updated_at: now
      }))
    )
    await db
      .insertInto('auth_sessions')
      .values(
        (
          [
            [ADMIN, people.admin],
            [MEMBER, people.member],
            [DIVISION_ADMIN, people.divisionAdmin],
            [TEAM_ADMIN, people.teamAdmin],
            [OUTSIDER, people.outsider]
          ] as const
        ).map(([token, made]) => ({
          id: makeId('authSession'),
          user_id: userIdOfGumbo(made.userId),
          token_hash: hashToken(token),
          created_at: now,
          expires_at: new Date(now.getTime() + 3_600_000)
        }))
      )
      .execute()
    await db
      .insertInto('leagues')
      .values({
        id: inlandLeague,
        name: 'Inland League',
        logo_path: 'fixtures/inland-league'
      })
      .execute()
    await db
      .insertInto('divisions')
      .values([
        {
          id: harbor,
          name: 'Harbor League 2026',
          year: 2026,
          term: 'spring',
          age_group: '12U',
          starts_on: '2026-03-01',
          ends_on: '2026-06-30',
          spectator_access: 'division'
        },
        {
          starts_on: `2026-03-01`,
          ends_on: `2026-05-31`,
          id: bayside,
          name: 'Bayside League 2026',
          year: 2026
        },
        {
          starts_on: `2025-03-01`,
          ends_on: `2025-05-31`,
          id: inland,
          league_id: inlandLeague,
          name: 'Inland League 2025',
          year: 2025
        }
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: herons, name: 'Harbor Herons' },
        { id: sealions, name: 'Sea Lions' },
        { id: bobcats, name: 'Bayside Bobcats' },
        { id: coyotes, name: 'Inland Coyotes' },
        { id: gulls, name: 'Gulls', kind: 'external' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: harbor, team_id: herons },
        { division_id: harbor, team_id: sealions },
        { division_id: bayside, team_id: herons },
        { division_id: bayside, team_id: bobcats },
        { division_id: inland, team_id: coyotes }
      ])
      .execute()
    await db
      .insertInto('games')
      .values([
        {
          id: makeId('game'),
          division_id: harbor,
          home_team_id: herons,
          away_team_id: sealions,
          start_at: new Date('2026-05-02T17:00:00Z')
        },
        {
          id: makeId('game'),
          division_id: harbor,
          home_team_id: herons,
          away_team_id: sealions,
          start_at: new Date('2026-05-03T17:00:00Z'),
          status: 'cancelled',
          cancellation_reason: 'cleared'
        },
        {
          id: makeId('game'),
          division_id: harbor,
          home_team_id: herons,
          away_team_id: gulls,
          start_at: new Date('2026-05-09T17:00:00Z')
        },
        {
          id: makeId('game'),
          division_id: bayside,
          home_team_id: bobcats,
          away_team_id: herons,
          start_at: new Date('2026-06-06T17:00:00Z')
        }
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(people.member.userId),
        team_id: herons
      })
      .execute()
    await db
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        division_id: harbor,
        user_id: userIdOfGumbo(people.member.userId)
      })
      .execute()
    // An administrator of Bayside, and one of Inland Coyotes, neither of
    // whom belongs to anything.
    await db
      .insertInto('scope_roles')
      .values([
        {
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(people.divisionAdmin.userId),
          scope_type: 'division',
          scope_id: bayside,
          role: 'admin',
          granted_at: now
        },
        {
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(people.teamAdmin.userId),
          scope_type: 'team',
          scope_id: coyotes,
          role: 'admin',
          granted_at: now
        }
      ])
      .execute()

    media = {
      mediaRoot: '/tmp',
      ffmpegPath: 'ffmpeg',
      mediaSecret: 'secret',
      publicUrl: 'http://127.0.0.1',
      space: {
        endpoint: 'https://media.example.test',
        region: 'test',
        bucket: 'synthetic-images',
        accessKeyId: '00000000000000000000',
        secretAccessKey: '0000000000000000000000000000000000000000',
        pathStyle: true
      }
    }
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use('/api/v1', divisionRoutes(db, media))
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

  async function list(token: string | null, query = ''): Promise<Answer> {
    const response = await fetch(`${base}/divisions${query}`, {
      headers: token == null ? {} : { authorization: `Bearer ${token}` }
    })
    return {
      status: response.status,
      body: await response.json().catch(() => null)
    }
  }

  /** Inland's season, which its league gave it. */
  /** The signed league picture the list gives Inland. */
  const inlandPicture = (body: unknown): string =>
    String(
      (body as Array<{ id: string; leaguePictureUrl: unknown }>).find(
        division => division.id === inland
      )?.leaguePictureUrl
    )

  const names = (answer: Answer): string[] =>
    (answer.body as Array<{ name: string }>).map(division => division.name)

  const harborItem = (): Record<string, unknown> => ({
    id: harbor,
    leagueId: null,
    name: 'Harbor League 2026',
    year: 2026,
    term: 'spring',
    ageGroup: '12U',
    startsOn: '2026-03-01',
    endsOn: '2026-06-30',
    logoUrl: null,
    leaguePictureUrl: null,
    season: null,
    teams: 3,
    games: 2,
    videos: 0
  })

  it('lists the divisions a caller may see, with what is in each', async function () {
    const member = await list(MEMBER)
    expect(member.status).equals(200)
    expect(member.body).deep.equals([harborItem()])

    const admin = await list(ADMIN)
    expect(admin.status).equals(200)
    // The league's own picture, signed, for a division with none of its own.
    const picture = new URL(inlandPicture(admin.body))
    expect(picture.hostname).equals('media.example.test')
    expect(picture.pathname.endsWith('/fixtures/inland-league-96.png')).equals(
      true
    )
    expect(picture.searchParams.has('X-Amz-Signature')).equals(true)
    expect(admin.body).deep.equals(
      [
        harborItem(),
        {
          id: bayside,
          leagueId: null,
          name: 'Bayside League 2026',
          year: 2026,
          term: null,
          ageGroup: null,
          startsOn: '2026-03-01',
          endsOn: '2026-05-31',
          logoUrl: null,
          leaguePictureUrl: null,
          season: null,
          teams: 2,
          games: 1,
          videos: 0
        },
        {
          id: inland,
          leagueId: inlandLeague,
          name: 'Inland League 2025',
          year: 2025,
          term: null,
          ageGroup: null,
          startsOn: '2025-03-01',
          endsOn: '2025-05-31',
          logoUrl: null,
          leaguePictureUrl: inlandPicture(admin.body),
          // A league division in no season, as it was made.
          season: null,
          teams: 1,
          games: 0,
          videos: 0
        }
      ].sort((a, b) => {
        const dateA = typeof a.startsOn === 'string' ? a.startsOn : ''
        const dateB = typeof b.startsOn === 'string' ? b.startsOn : ''
        const startOrder = dateB.localeCompare(dateA)
        const dateOrder =
          startOrder !== 0
            ? startOrder
            : String(b.endsOn).localeCompare(String(a.endsOn))
        return dateOrder !== 0
          ? dateOrder
          : String(a.id).localeCompare(String(b.id))
      })
    )

    // True division roles grant its own scope; team roles never widen upwards.
    expect(names(await list(DIVISION_ADMIN))).deep.equals([
      'Bayside League 2026'
    ])
    expect((await list(TEAM_ADMIN)).body).deep.equals([])
    expect((await list(OUTSIDER)).body).deep.equals([])
    expect((await list(null)).status).equals(401)
  })

  it("carries each division's season, and the end that applies to it", async function () {
    // The league's administrators put Inland in a season, whose end it takes.
    const season = 'szn_inland_spring'
    await db!
      .insertInto('seasons')
      .values({
        id: season,
        league_id: inlandLeague,
        name: 'Inland Spring',
        starts_on: '2025-03-01',
        ends_on: '2025-06-15',
        timezone: 'UTC'
      })
      .execute()
    await db!
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', '=', inland)
      .execute()
    try {
      const inlandRow = (await list(ADMIN)).body.find(
        (division: { id: string }) => division.id === inland
      )
      expect(inlandRow).deep.include({
        season: { id: season, name: 'Inland Spring' },
        endsOn: '2025-06-15'
      })
    } finally {
      // Out of it again, the season's dates stay as its own.
      await db!
        .updateTable('divisions')
        .set({ season_id: null, ends_on: '2025-05-31' })
        .where('id', '=', inland)
        .execute()
      await db!.deleteFrom('seasons').where('id', '=', season).execute()
    }
  })

  it('narrows to the divisions the teams asked for play in', async function () {
    // Either team's divisions, once each, in the same shape and order.
    expect(
      (await list(ADMIN, `?team=${sealions}&team=${bobcats}`)).body
    ).deep.equals(
      (await list(ADMIN)).body.filter(
        (division: { id: string }) => division.id !== inland
      )
    )
    expect(names(await list(ADMIN, `?team=${herons}`))).deep.equals([
      'Harbor League 2026',
      'Bayside League 2026'
    ])
    // An external team plays in no division of its own.
    expect(names(await list(ADMIN, `?team=${gulls}`))).deep.equals([])
    expect(names(await list(ADMIN, '?team=tem_nobody'))).deep.equals([])
  })

  it('counts a division the caller may schedule in as one they may see, asked by team', async function () {
    // The member sees the division opened to them, and not Bayside, which
    // their team plays in too.
    expect((await list(MEMBER, `?team=${herons}`)).body).deep.equals([
      harborItem()
    ])
    // A division's administrator, and a team's, see the divisions they
    // schedule in, and only when asked by team.
    expect(names(await list(DIVISION_ADMIN, `?team=${herons}`))).deep.equals([
      'Bayside League 2026'
    ])
    expect(names(await list(TEAM_ADMIN, `?team=${coyotes}`))).deep.equals([
      'Inland League 2025'
    ])
    expect(names(await list(TEAM_ADMIN, `?team=${herons}`))).deep.equals([])
    expect(names(await list(OUTSIDER, `?team=${herons}`))).deep.equals([])
  })

  it('refuses a team with no usable value, and nobody at all', async function () {
    for (const query of ['?team=', `?team=${herons}&team=`]) {
      const refused = await list(ADMIN, query)
      expect(refused.status, query).equals(400)
      expect(refused.body, query).deep.include({
        message: 'team must be a non-empty string'
      })
    }
    expect((await list(null, `?team=${herons}`)).status).equals(401)
  })

  describe('the schedule of a division whose teams play another division of its season', function () {
    let world: CrossDivisionWorld
    const cMember = mintUserId(id =>
      Object.values(people).some(person => person.userId === id)
    )
    const media: MediaContext = {
      mediaRoot: '/tmp',
      ffmpegPath: 'ffmpeg',
      mediaSecret: 'secret',
      publicUrl: 'http://127.0.0.1',
      space: {
        endpoint: 'https://media.example.test',
        region: 'test',
        bucket: 'synthetic-images',
        accessKeyId: '00000000000000000000',
        secretAccessKey: '0000000000000000000000000000000000000000',
        pathStyle: true
      }
    }
    const the = (): Kysely<Database> => {
      if (db == null) throw new Error('no database')
      return db
    }
    /** The ids `scheduleOf` lists for `divisionIds`, of the world's games. */
    const listed = async (
      divisionIds: string[],
      more: Parameters<typeof scheduleOf>[2] = {}
    ): Promise<string[]> =>
      (await scheduleOf(the(), media, { ...more, divisionIds }))
        .map(row => row.id)
        .filter(id => Object.values(world.games).includes(id))

    before(async function () {
      world = await crossDivisionWorld(the(), 'schedule')
      await insertFixtureUsers(the(), {
        id: cMember.userId,
        legacyId: cMember.legacyId,
        display_name: 'C Member'
      })
      await the()
        .insertInto('division_members')
        .values({
          id: makeId('divisionMember'),
          user_id: userIdOfGumbo(cMember.userId),
          division_id: world.c,
          joined_at: new Date()
        })
        .execute()
    })

    it('lists its teams’ games filed in another division of its season, and not another season’s', async function () {
      const { games } = world
      expect(await listed([world.c])).to.have.members([
        games.cbInB,
        games.bcInC,
        games.cxInC
      ])
      expect(await listed([world.b])).to.have.members([
        games.cbInB,
        games.bcInC,
        games.bbInB
      ])
      expect(await listed([world.l])).deep.equals([games.lInL])
      const page = await schedulePage(
        the(),
        media,
        { divisionIds: [world.c] },
        {
          limit: 20,
          around: false,
          whole: {
            untilInclusive: false,
            order: 'desc',
            upcoming: false,
            past: false,
            future: false,
            omitCancelled: false,
            played: false
          }
        }
      )
      expect(page.counts?.total).equals(3)
    })

    it('is on both schedules as a crossover, whose away team’s newest division is its own while it counts there', async function () {
      for (const countsInBoth of [true, false]) {
        const game = await addCrossover(the(), world, {
          home: 'c1',
          away: 'd1',
          countsInBoth
        })
        const newest = async (teamId: string): Promise<unknown> => {
          const { counts } = await schedulePage(
            the(),
            media,
            { teamId },
            {
              limit: 20,
              around: false,
              whole: {
                untilInclusive: false,
                order: 'desc',
                upcoming: false,
                past: false,
                future: false,
                omitCancelled: false,
                played: false
              }
            }
          )
          expect(counts).not.have.property('newestGameId')
          return counts?.newestDivisionId
        }
        try {
          expect(await newest(world.teams.c1)).equals(world.c)
          expect(await newest(world.teams.d1)).equals(
            countsInBoth ? world.d : world.c
          )
          const ids = async (divisionId: string): Promise<string[]> =>
            (
              await the()
                .selectFrom('games')
                .select('id')
                .where(listedIn([divisionId]))
                .execute()
            ).map(({ id }) => id)
          expect(await ids(world.c)).include(game)
          expect((await ids(world.d)).includes(game)).equals(countsInBoth)
        } finally {
          await the().deleteFrom('games').where('id', '=', game).execute()
        }
      }
    })

    it('stops listing a game of a team that left the division', async function () {
      const { games, teams } = world
      await the()
        .updateTable('division_teams')
        .set({ active: false })
        .where('division_id', '=', world.c)
        .where('team_id', '=', teams.c1)
        .execute()
      try {
        expect(await listed([world.c])).not.include(games.cbInB)
      } finally {
        await the()
          .updateTable('division_teams')
          .set({ active: true })
          .where('division_id', '=', world.c)
          .where('team_id', '=', teams.c1)
          .execute()
      }
    })

    it('shows it to a member of the division after the ownership cutover only through a team the division is parent of', async function () {
      const { games, teams } = world
      const held = await the()
        .selectFrom('system_settings')
        .select('value')
        .where('key', '=', 'creation.hierarchyReady')
        .executeTakeFirst()
      await the()
        .insertInto('system_settings')
        .values({ key: 'creation.hierarchyReady', value: true })
        .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
        .execute()
      const asMember = async (): Promise<string[]> =>
        await listed([world.c], {
          visible: await visibleScopes(
            the(),
            userIdOfGumbo(cMember.userId),
            false
          )
        })
      try {
        expect(await asMember()).include(games.cbInB)
        // c1 only competes in C now: its game filed in B is no longer the
        // member's to see, though the signed-out page lists it.
        await the()
          .deleteFrom('division_team_parents')
          .where('division_id', '=', world.c)
          .where('team_id', '=', teams.c1)
          .execute()
        expect(await asMember()).to.have.members([games.bcInC, games.cxInC])
        expect(
          (await publicGames(the(), { kind: 'division', id: world.c })).map(
            game => game.id
          )
        ).include(games.cbInB)
      } finally {
        await the()
          .insertInto('division_team_parents')
          .values({ division_id: world.c, team_id: teams.c1 })
          .onConflict(oc => oc.doNothing())
          .execute()
        if (held == null)
          await the()
            .deleteFrom('system_settings')
            .where('key', '=', 'creation.hierarchyReady')
            .execute()
        else
          await the()
            .updateTable('system_settings')
            .set({ value: held.value })
            .where('key', '=', 'creation.hierarchyReady')
            .execute()
      }
    })
  })

  // Last: it adds a division and games the lists above do not expect.
  it('lists a forfeit with no plays among the played games with its official scores, and one entered ahead of its start only once that start has passed', async function () {
    const DAY = 86_400_000
    const now = Date.now()
    const coast = makeId('division')
    const [pelicans, terns] = [makeId('team'), makeId('team')]
    await db!
      .insertInto('divisions')
      .values({
        id: coast,
        name: 'Coast League',
        year: 2026,
        starts_on: '2026-01-01',
        ends_on: '2027-12-31'
      })
      .execute()
    await db!
      .insertInto('teams')
      .values([
        { id: pelicans, name: 'Coast Pelicans' },
        { id: terns, name: 'Coast Terns' }
      ])
      .execute()
    const baseball = JSON.stringify(BASEBALL_GAME_RULES)
    const [forfeited, played, ahead] = [
      makeId('game'),
      makeId('game'),
      makeId('game')
    ]
    await db!
      .insertInto('games')
      .values([
        {
          id: forfeited,
          division_id: coast,
          home_team_id: pelicans,
          away_team_id: terns,
          start_at: new Date(now - 2 * DAY),
          status: 'final',
          official_result: 'forfeit',
          forfeiting_team_id: terns,
          official_home_score: 9,
          official_away_score: 0,
          locked_rules: baseball
        },
        {
          id: played,
          division_id: coast,
          home_team_id: terns,
          away_team_id: pelicans,
          start_at: new Date(now - DAY),
          status: 'final',
          home_score: 6,
          away_score: 2
        },
        {
          id: ahead,
          division_id: coast,
          home_team_id: pelicans,
          away_team_id: terns,
          start_at: new Date(now + 7 * DAY),
          status: 'final',
          official_result: 'forfeit',
          forfeiting_team_id: pelicans,
          official_home_score: 0,
          official_away_score: 9,
          locked_rules: baseball
        }
      ])
      .execute()

    const listed = await scheduleOf(db!, media!, {
      divisionIds: [coast],
      gamesOnly: true,
      played: true
    })
    expect(listed.map(row => row.id).sort()).deep.equals(
      [forfeited, played].sort()
    )
    const of = (id: string): (typeof listed)[number] =>
      listed.find(row => row.id === id)!
    expect(of(forfeited)).deep.include({
      status: 'final',
      homeScore: 9,
      awayScore: 0
    })
    expect(of(forfeited).officialResult).deep.equals({
      kind: 'forfeit',
      forfeitingTeamId: terns,
      homeScore: 9,
      awayScore: 0,
      doubleForfeit: null
    })
    expect(of(played)).deep.include({
      homeScore: 6,
      awayScore: 2,
      officialResult: null
    })

    // The newest played game is yesterday's, not the forfeit of next week.
    const response = await fetch(`${base}/events?played=1&limit=1`, {
      headers: { authorization: `Bearer ${ADMIN}` }
    })
    expect(response.status).equals(200)
    const recent = (await response.json()) as Array<{ id: string }>
    expect(recent.map(row => row.id)).deep.equals([played])

    // Once its start has passed, the forfeit entered ahead of it is played.
    const later = new Date(now + 8 * DAY)
    const afterStart = await scheduleOf(db!, media!, {
      divisionIds: [coast],
      gamesOnly: true,
      played: true,
      now: later
    })
    expect(afterStart.map(row => row.id).sort()).deep.equals(
      [forfeited, played, ahead].sort()
    )
    expect(
      afterStart.find(row => row.id === ahead)?.officialResult
    ).deep.include({ forfeitingTeamId: pelicans, homeScore: 0, awayScore: 9 })

    // inSchedule, which proposals and public lists answer to, says the same.
    const row = afterStart.find(each => each.id === ahead)!
    const filter = { played: true }
    expect(inSchedule(row, filter, now)).equals(false)
    expect(inSchedule(row, filter, later.getTime())).equals(true)
    expect(inSchedule(of(forfeited), filter, now)).equals(true)
  })
})
